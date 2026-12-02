import fs from 'node:fs';
import path from 'node:path';
import {
  deriveManualBindingsFromItem,
  isBindingRejected,
  isGenericInstallerLabel,
  mergeProviderBindings,
  normalizeProductNameForMatch,
  normalizeProviderBinding,
  normalizeRejectedBindings,
  scoreArchiveCandidateMatch,
} from '../shared/multi-provider-logic.js';
import { normalizeProviderId, normalizeProviderPriority } from '../shared/provider-lifecycle-logic.js';

const AUTO_RESOLVER_CACHE_FILE = 'auto-resolver-cache.json';
export const AUTO_RESOLVER_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const AUTO_RESOLVABLE_SYSTEM_PROVIDERS = new Set(['winget', 'chocolatey', 'scoop', 'msstore']);

let cacheWriteSeq = 0;

function buildSearchQueriesForItem(item) {
  const fp = item?.binaryFingerprint;
  const rawList = [fp?.productName, item?.name, ...(Array.isArray(item?.searchNames) ? item.searchNames : [])];
  const seen = new Set();
  const queries = [];
  for (const raw of rawList) {
    if (!raw || isGenericInstallerLabel(raw)) continue;
    const cleaned = normalizeProductNameForMatch(raw);
    if (!cleaned || cleaned.length < 3 || isGenericInstallerLabel(cleaned) || seen.has(cleaned)) continue;
    seen.add(cleaned);
    queries.push(cleaned.length <= 60 ? cleaned : cleaned.slice(0, 60).trim());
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
 * Erzeugt eine Electron-freie, voll testbare Instanz des Stufe-B-Auto-Resolvers
 * mit injizierbaren Abhaengigkeiten (analog zu `background-updater-core.js`).
 * @param {Record<string, any>} [deps]
 */
export function createArchiveAutoResolver(deps = {}) {
  const getConfigFn = typeof deps.getConfigFn === 'function' ? deps.getConfigFn : () => ({});
  const getUserDataFolderFn = typeof deps.getUserDataFolderFn === 'function' ? deps.getUserDataFolderFn : () => '';
  const loadCatalogFn = typeof deps.loadCatalogFn === 'function' ? deps.loadCatalogFn : () => [];
  const updateBindingsFn = typeof deps.updateBindingsFn === 'function' ? deps.updateBindingsFn : () => {};
  const createJobFn = typeof deps.createJobFn === 'function' ? deps.createJobFn : () => null;
  const getEnabledProvidersFn =
    typeof deps.getEnabledProvidersFn === 'function' ? deps.getEnabledProvidersFn : () => [];
  const getProviderFn = typeof deps.getProviderFn === 'function' ? deps.getProviderFn : () => null;
  const getCachedAvailabilityFn =
    typeof deps.getCachedAvailabilityFn === 'function' ? deps.getCachedAvailabilityFn : () => null;
  const nowFn = typeof deps.nowFn === 'function' ? deps.nowFn : () => Date.now();
  const fsModule = deps.fsModule || fs;

  function getResolverCachePath() {
    const dir = getUserDataFolderFn();
    return dir ? path.join(dir, AUTO_RESOLVER_CACHE_FILE) : '';
  }

  function loadResolverCache() {
    const filePath = getResolverCachePath();
    if (!filePath || !fsModule.existsSync(filePath)) return {};
    try {
      const parsed = JSON.parse(fsModule.readFileSync(filePath, 'utf-8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  function saveResolverCache(cacheObj) {
    const filePath = getResolverCachePath();
    if (!filePath) return;
    const tmp = `${filePath}.${process.pid}.${nowFn()}.${++cacheWriteSeq}.tmp`;
    try {
      fsModule.mkdirSync(path.dirname(filePath), { recursive: true });
      const payload = JSON.stringify(cacheObj, null, 2);
      fsModule.writeFileSync(tmp, payload, 'utf-8');
      try {
        fsModule.renameSync(tmp, filePath);
      } catch {
        fsModule.writeFileSync(filePath, payload, 'utf-8');
      }
    } catch {
      // Cache-Schreibfehler blockieren den Resolver nicht
    } finally {
      try {
        if (fsModule.existsSync(tmp)) fsModule.unlinkSync(tmp);
      } catch {
        // Ignorieren
      }
    }
  }

  /**
   * Stufe B: Gedrosselter Hintergrund-Auto-Resolver fuer Archiv-Eintraege ohne manuelles Mapping.
   * @param {{ itemIds?: string[] | null, forceRefresh?: boolean, silent?: boolean, signal?: AbortSignal | null }} [options]
   */
  async function resolveArchiveProviders({ itemIds = null, forceRefresh = false, silent = false, signal = null } = {}) {
    let job = null;
    if (!silent) {
      job = createJobFn({
        type: 'auto-resolver',
        title: 'Archiv-Quellen automatisch erkennen',
        dedupeKey: 'auto-resolver',
        cancelable: true,
      });
      if (!job) {
        return { success: false, alreadyRunning: true, error: 'Automatische Quellenerkennung läuft bereits.' };
      }
    }

    const effectiveSignal = signal || job?.signal || null;

    try {
      const cfg = getConfigFn() || {};
      const enabled = (getEnabledProvidersFn() || []).filter((p) => {
        if (!p || !AUTO_RESOLVABLE_SYSTEM_PROVIDERS.has(p.id) || !p.capabilities?.search) return false;
        const avail = getCachedAvailabilityFn(p.id);
        if (avail && avail.available === false) return false;
        return true;
      });
      const priorityOrder = normalizeProviderPriority(
        cfg.providerPriority,
        enabled.map((p) => p.id)
      );
      const providers = priorityOrder
        .map((id) => getProviderFn(id))
        .filter((p) => p && enabled.some((e) => e.id === p.id));

      if (providers.length === 0) {
        job?.finish('done', 'Keine suchbaren System-Paketmanager aktiv.');
        return { success: true, checked: 0, autoMatched: 0, suggested: 0, skippedCached: 0 };
      }

      const catalog = loadCatalogFn() || [];
      const targetIdSet = Array.isArray(itemIds) && itemIds.length > 0 ? new Set(itemIds) : null;
      const targets = catalog.filter((item) => {
        if (!item?.id) return false;
        if (targetIdSet && !targetIdSet.has(item.id)) return false;
        if (!targetIdSet && hasManualMappingOrCustomUrl(item)) return false;
        return true;
      });

      if (targets.length === 0) {
        job?.finish('done', 'Alle Archiv-Programme sind bereits zugeordnet.');
        return { success: true, checked: 0, autoMatched: 0, suggested: 0, skippedCached: 0 };
      }

      const cache = loadResolverCache();
      const now = nowFn();
      const providerIds = providers.map((p) => p.id);

      let checked = 0;
      let autoMatched = 0;
      let suggested = 0;
      let skippedCached = 0;
      let cacheDirty = false;

      const evaluateProviderResults = (item, providerId, results, existingBindings, rejected, bestByProvider) => {
        // Manuelle Bindings dieses Providers niemals antasten
        const hasManualForProvider = existingBindings.some(
          (b) => normalizeProviderId(b.provider) === providerId && b.origin === 'manual'
        );
        if (hasManualForProvider) return 0;

        let matchedHere = 0;
        for (const cand of results) {
          const pid = String(cand?.packageId || cand?.id || '').trim();
          if (!pid) continue;
          if (isBindingRejected(providerId, pid, rejected)) continue;

          const scored = scoreArchiveCandidateMatch(item, { ...cand, provider: providerId, packageId: pid });
          if (scored.origin === 'reject') continue;

          matchedHere++;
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
        return matchedHere;
      };

      const processItem = async (item) => {
        if (effectiveSignal?.aborted) return;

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
        const existingBindings = mergeProviderBindings(
          deriveManualBindingsFromItem(item),
          item.providerBindings || [],
          { rejectedBindings: rejected }
        );

        const bestByProvider = new Map();
        const searchResults = await Promise.allSettled(
          providers.map(async (provider) => {
            const firstRes = await provider.search(queries[0], { limit: 8, signal: effectiveSignal });
            const firstList = Array.isArray(firstRes?.results) ? firstRes.results : [];
            const matchedFirst = evaluateProviderResults(
              item,
              provider.id,
              firstList,
              existingBindings,
              rejected,
              bestByProvider
            );
            if (matchedFirst === 0 && queries.length > 1 && !effectiveSignal?.aborted) {
              const secondRes = await provider.search(queries[1], { limit: 8, signal: effectiveSignal });
              const secondList = Array.isArray(secondRes?.results) ? secondRes.results : [];
              evaluateProviderResults(item, provider.id, secondList, existingBindings, rejected, bestByProvider);
            }
            return { providerId: provider.id };
          })
        );

        // Fehler einzelner Provider bewusst isolieren (Promise.allSettled)
        void searchResults;
        if (effectiveSignal?.aborted) return;

        const incoming = [];
        for (const hit of bestByProvider.values()) {
          if (!hit.binding) continue;
          incoming.push(hit.binding);
          if (hit.origin === 'auto') autoMatched++;
          else if (hit.origin === 'suggested') suggested++;
        }

        if (incoming.length > 0) {
          updateBindingsFn(item.id, { incomingBindings: incoming });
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
        if (effectiveSignal?.aborted) break;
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

      if (effectiveSignal?.aborted) {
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

  return { resolveArchiveProviders };
}
