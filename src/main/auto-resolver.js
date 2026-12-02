import fs from 'node:fs';
import path from 'node:path';
import {
  deriveManualBindingsFromItem,
  isBindingRejected,
  mergeProviderBindings,
  normalizeProductNameForMatch,
  normalizeProviderBinding,
  normalizeRejectedBindings,
  scoreArchiveCandidateMatch,
} from '../shared/multi-provider-logic.js';
import { normalizeProviderId, normalizeProviderPriority } from '../shared/provider-lifecycle-logic.js';
import { loadCatalogWithLiveStatus, updateItemProviderBindings } from './catalog-service.js';
import { getConfig, getUserDataFolder } from './config.js';
import { createJob } from './jobs.js';
import { getCachedProviderAvailability, getEnabledProviders, getProvider } from './providers/registry.js';

const AUTO_RESOLVER_CACHE_FILE = 'auto-resolver-cache.json';
const AUTO_RESOLVER_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const AUTO_RESOLVABLE_SYSTEM_PROVIDERS = new Set(['winget', 'chocolatey', 'scoop', 'msstore']);

function getResolverCachePath() {
  return path.join(getUserDataFolder(), AUTO_RESOLVER_CACHE_FILE);
}

function loadResolverCache() {
  const filePath = getResolverCachePath();
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveResolverCache(cacheObj) {
  try {
    const filePath = getResolverCachePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cacheObj, null, 2), 'utf-8');
    fs.renameSync(tmp, filePath);
  } catch {
    // Cache-Schreibfehler blockieren den Resolver nicht
  }
}

function buildSearchQueriesForItem(item) {
  const fp = item?.binaryFingerprint;
  const rawList = [fp?.productName, item?.name, ...(Array.isArray(item?.searchNames) ? item.searchNames : [])];
  const seen = new Set();
  const queries = [];
  for (const raw of rawList) {
    const cleaned = normalizeProductNameForMatch(raw);
    if (!cleaned || cleaned.length < 3 || seen.has(cleaned)) continue;
    seen.add(cleaned);
    queries.push(String(raw).trim().length <= 60 ? cleaned : cleaned.slice(0, 60).trim());
    if (queries.length >= 2) break;
  }
  return queries;
}

function buildCacheSignature(item, providerIds) {
  const fp = item?.binaryFingerprint;
  const fpKey = fp
    ? `${fp.fileName || ''}|${fp.productName || ''}|${fp.companyName || ''}|${fp.productCode || ''}`
    : '';
  return `${item.id}::${normalizeProductNameForMatch(item.name)}::${fpKey}::${providerIds.join(',')}`;
}

function hasManualMappingOrCustomUrl(item) {
  const manualBindings = deriveManualBindingsFromItem(item);
  if (manualBindings.length > 0) return true;
  if (Array.isArray(item.providerBindings) && item.providerBindings.some((b) => b?.origin === 'manual')) {
    return true;
  }
  if (item.webVersionUrl && (item.webSourceType === 'web' || item.webSourceType === 'github')) {
    return true;
  }
  return false;
}

/**
 * Stufe B: Gedrosselter Hintergrund-Auto-Resolver fuer Archiv-Eintraege ohne manuelles Mapping.
 * Sucht parallel ueber aktivierte System-Provider (in `providerPriority`-Reihenfolge),
 * bewertet Kandidaten per Confidence-Scoring und speichert `auto` (>= 0.85) sowie `suggested` (0.60..0.84).
 *
 * @param {{ itemIds?: string[] | null, forceRefresh?: boolean, silent?: boolean }} [options]
 */
export async function resolveArchiveProviders({ itemIds = null, forceRefresh = false, silent = false } = {}) {
  let job = null;
  if (!silent) {
    job = createJob({
      type: 'auto-resolver',
      title: 'Archiv-Quellen automatisch erkennen',
      dedupeKey: 'auto-resolver',
      cancelable: true,
    });
    if (!job) {
      return { success: false, alreadyRunning: true, error: 'Automatische Quellenerkennung läuft bereits.' };
    }
  }

  const signal = job?.signal || null;

  try {
    const cfg = getConfig();
    const enabled = getEnabledProviders().filter((p) => {
      if (!AUTO_RESOLVABLE_SYSTEM_PROVIDERS.has(p.id) || !p.capabilities?.search) return false;
      const avail = getCachedProviderAvailability(p.id);
      if (avail && avail.available === false) return false;
      return true;
    });
    const priorityOrder = normalizeProviderPriority(
      cfg.providerPriority,
      enabled.map((p) => p.id)
    );
    const providers = priorityOrder.map((id) => getProvider(id)).filter((p) => p && enabled.some((e) => e.id === p.id));

    if (providers.length === 0) {
      job?.finish('done', 'Keine suchbaren System-Paketmanager aktiv.');
      return { success: true, checked: 0, autoMatched: 0, suggested: 0, skippedCached: 0 };
    }

    const catalog = loadCatalogWithLiveStatus();
    const targetIdSet = Array.isArray(itemIds) && itemIds.length > 0 ? new Set(itemIds) : null;
    const targets = catalog.filter((item) => {
      if (targetIdSet && !targetIdSet.has(item.id)) return false;
      if (!targetIdSet && hasManualMappingOrCustomUrl(item)) return false;
      return true;
    });

    if (targets.length === 0) {
      job?.finish('done', 'Alle Archiv-Programme sind bereits zugeordnet.');
      return { success: true, checked: 0, autoMatched: 0, suggested: 0, skippedCached: 0 };
    }

    const cache = loadResolverCache();
    const now = Date.now();
    const providerIds = providers.map((p) => p.id);

    let checked = 0;
    let autoMatched = 0;
    let suggested = 0;
    let skippedCached = 0;
    let cacheDirty = false;

    const processItem = async (item) => {
      if (signal?.aborted) return;

      const cacheKey = buildCacheSignature(item, providerIds);
      const cachedEntry = cache[cacheKey];
      if (!forceRefresh && cachedEntry && now - Number(cachedEntry.checkedAt || 0) < AUTO_RESOLVER_TTL_MS) {
        skippedCached++;
        checked++;
        job?.update((checked / targets.length) * 100, `Prüfe ${item.name} (${checked}/${targets.length})...`);
        return;
      }

      const queries = buildSearchQueriesForItem(item);
      if (queries.length === 0) {
        checked++;
        return;
      }

      const rejected = normalizeRejectedBindings(item.rejectedBindings);
      const existingBindings = mergeProviderBindings(deriveManualBindingsFromItem(item), item.providerBindings || [], {
        rejectedBindings: rejected,
      });

      const bestByProvider = new Map();
      const searchResults = await Promise.allSettled(
        providers.map(async (provider) => {
          const query = queries[0];
          const res = await provider.search(query, { limit: 8, signal });
          return { providerId: provider.id, results: Array.isArray(res?.results) ? res.results : [] };
        })
      );

      if (signal?.aborted) return;

      for (const outcome of searchResults) {
        if (outcome.status !== 'fulfilled') continue;
        const { providerId, results } = outcome.value;
        for (const cand of results) {
          const pid = String(cand?.packageId || cand?.id || '').trim();
          if (!pid) continue;
          if (isBindingRejected(providerId, pid, rejected)) continue;

          // Manuelle Bindings dieses Providers niemals antasten
          const hasManualForProvider = existingBindings.some(
            (b) => normalizeProviderId(b.provider) === providerId && b.origin === 'manual'
          );
          if (hasManualForProvider) continue;

          const scored = scoreArchiveCandidateMatch(item, { ...cand, provider: providerId, packageId: pid });
          if (scored.origin === 'reject') continue;

          const prevBest = bestByProvider.get(providerId);
          if (!prevBest || scored.score > prevBest.score) {
            bestByProvider.set(providerId, {
              score: scored.score,
              origin: scored.origin,
              binding: normalizeProviderBinding({
                provider: providerId,
                packageId: pid,
                latestVersion: cand.version || null,
                installedViaThisProvider: false,
                confidence: scored.score,
                origin: scored.origin,
                checkedAt: now,
              }),
            });
          }
        }
      }

      const incoming = [];
      for (const hit of bestByProvider.values()) {
        if (!hit.binding) continue;
        incoming.push(hit.binding);
        if (hit.origin === 'auto') autoMatched++;
        else if (hit.origin === 'suggested') suggested++;
      }

      if (incoming.length > 0) {
        updateItemProviderBindings(item.id, { incomingBindings: incoming });
      }

      cache[cacheKey] = {
        checkedAt: now,
        matchedCount: incoming.length,
      };
      cacheDirty = true;

      checked++;
      job?.update((checked / targets.length) * 100, `Erkenne ${item.name} (${checked}/${targets.length})...`);
    };

    // Gedrosselte Parallelitaet (2 gleichzeitig), damit Paketmanager-CLIs nicht ueberlastet werden
    const executing = new Set();
    for (const item of targets) {
      if (signal?.aborted) break;
      const p = Promise.resolve().then(() => processItem(item));
      executing.add(p);
      p.then(() => executing.delete(p));
      if (executing.size >= 2) {
        await Promise.race(executing);
      }
    }
    await Promise.all(executing);

    if (cacheDirty) {
      saveResolverCache(cache);
    }

    if (signal?.aborted) {
      return { success: false, canceled: true, checked, autoMatched, suggested, skippedCached };
    }

    job?.finish('done', `${autoMatched} automatisch erkannt, ${suggested} Vorschläge gefunden.`, {
      autoRemoveMs: 4500,
    });
    return { success: true, checked, autoMatched, suggested, skippedCached };
  } catch (e) {
    job?.finish('error', e.message, { autoRemoveMs: 5000 });
    return { success: false, error: e.message };
  }
}
