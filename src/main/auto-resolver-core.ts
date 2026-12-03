import fs from 'node:fs';
import path from 'node:path';
import type { CatalogItem, ProviderBinding } from '../shared/ipc-contract.ts';
import { AUTO_ENRICH_MIN_CONFIDENCE, normalizeDetectedName } from '../shared/meta-enrichment-logic.ts';
import {
  deriveManualBindingsFromItem,
  isBindingRejected,
  isGenericInstallerLabel,
  mergeProviderBindings,
  normalizeProductNameForMatch,
  normalizeProviderBinding,
  normalizeRejectedBindings,
  scoreArchiveCandidateMatch,
} from '../shared/multi-provider-logic.ts';
import { normalizeProviderId, normalizeProviderPriority } from '../shared/provider-lifecycle-logic.ts';
import type { CreateJobOptions, JobHandle } from './jobs.ts';

const AUTO_RESOLVER_CACHE_FILE = 'auto-resolver-cache.json';
export const AUTO_RESOLVER_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const AUTO_RESOLVABLE_SYSTEM_PROVIDERS = new Set(['winget', 'chocolatey', 'scoop', 'msstore']);

let cacheWriteSeq = 0;

interface BinaryFingerprintLike {
  fileName?: string;
  productName?: string;
  companyName?: string;
  productCode?: string;
}

interface ResolverCandidateItem {
  id?: string;
  packageId?: string;
  name?: string;
  version?: string;
  publisher?: string;
}

interface AutoResolverProviderLike {
  id: string;
  capabilities?: { search?: boolean };
  search?: (
    query: string,
    opts?: { limit?: number; signal?: AbortSignal | null }
  ) => Promise<{ success?: boolean; results?: ResolverCandidateItem[] }>;
}

export interface ResolveArchiveProvidersOptions {
  itemIds?: readonly string[] | null;
  forceRefresh?: boolean;
  silent?: boolean;
  signal?: AbortSignal | null;
}

export type ResolveArchiveProvidersResult = {
  success: boolean;
  alreadyRunning?: boolean;
  canceled?: boolean;
  checked?: number;
  autoMatched?: number;
  suggested?: number;
  skippedCached?: number;
  error?: string;
};

interface AutoResolverBindingUpdatePayload {
  incomingBindings: ProviderBinding[];
  source: 'auto-resolver';
  detectedName?: string;
  matchAliases?: string[];
  exactMsiMatch?: boolean;
  writeToArchive?: boolean;
}

export interface CreateArchiveAutoResolverDeps {
  getConfigFn?: () => Record<string, unknown>;
  getUserDataFolderFn?: () => string;
  loadCatalogFn?: () => CatalogItem[] | Promise<CatalogItem[]>;
  updateBindingsFn?: (itemId: string, opts: AutoResolverBindingUpdatePayload) => unknown | Promise<unknown>;
  createJobFn?: (opts: CreateJobOptions) => JobHandle | null;
  getEnabledProvidersFn?: () => AutoResolverProviderLike[];
  getProviderFn?: (id: string) => AutoResolverProviderLike | null;
  getCachedAvailabilityFn?: (id: string) => { available?: boolean } | null;
  nowFn?: () => number;
  fsModule?: typeof fs;
}

interface ResolverCacheEntry {
  checkedAt: number;
  matchedCount: number;
}

interface BestProviderHit {
  score: number;
  origin: 'auto' | 'suggested';
  binding: ProviderBinding | null;
  candidateName: string;
  exactMsiMatch: boolean;
}

function getErrorMessage(err: unknown, fallback = 'Unbekannter Fehler'): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function getBinaryFingerprint(item: CatalogItem): BinaryFingerprintLike | null {
  const fp = item.binaryFingerprint;
  if (!fp || typeof fp !== 'object' || Array.isArray(fp)) return null;
  return fp as BinaryFingerprintLike;
}

function buildSearchQueriesForItem(item: CatalogItem): string[] {
  const fp = getBinaryFingerprint(item);
  const matchAliases = Array.isArray(item.matchAliases)
    ? item.matchAliases.filter((s): s is string => typeof s === 'string')
    : [];
  const searchNames = Array.isArray(item.searchNames)
    ? item.searchNames.filter((s): s is string => typeof s === 'string')
    : [];
  const rawList = [fp?.productName, item?.detectedName, item?.name, ...matchAliases, ...searchNames];
  const seen = new Set<string>();
  const queries: string[] = [];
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

function buildCacheSignature(item: CatalogItem, providerIds: readonly string[]): string {
  const fp = getBinaryFingerprint(item);
  const fpKey = fp
    ? `${fp.fileName || ''}|${fp.productName || ''}|${fp.companyName || ''}|${fp.productCode || ''}`
    : '';
  const detectedKey = normalizeProductNameForMatch(item.detectedName || '');
  return `${item.id || ''}::${normalizeProductNameForMatch(item.name)}::${detectedKey}::${fpKey}::${providerIds.join(',')}`;
}

function hasManualMappingOrCustomUrl(item: CatalogItem): boolean {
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
 * mit injizierbaren Abhaengigkeiten (analog zu `background-updater-core.ts`).
 */
export function createArchiveAutoResolver(deps: CreateArchiveAutoResolverDeps = {}): {
  resolveArchiveProviders: (options?: ResolveArchiveProvidersOptions) => Promise<ResolveArchiveProvidersResult>;
} {
  const getConfigFn: () => Record<string, unknown> =
    typeof deps.getConfigFn === 'function' ? deps.getConfigFn : () => ({});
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

  function getResolverCachePath(): string {
    const dir = getUserDataFolderFn();
    return dir ? path.join(dir, AUTO_RESOLVER_CACHE_FILE) : '';
  }

  function loadResolverCache(): Record<string, ResolverCacheEntry> {
    const filePath = getResolverCachePath();
    if (!filePath || !fsModule.existsSync(filePath)) return {};
    try {
      const parsed: unknown = JSON.parse(fsModule.readFileSync(filePath, 'utf-8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, ResolverCacheEntry>)
        : {};
    } catch {
      return {};
    }
  }

  function saveResolverCache(cacheObj: Record<string, ResolverCacheEntry>): void {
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
   */
  async function resolveArchiveProviders({
    itemIds = null,
    forceRefresh = false,
    silent = false,
    signal = null,
  }: ResolveArchiveProvidersOptions = {}): Promise<ResolveArchiveProvidersResult> {
    let job: JobHandle | null = null;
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
      const cfg: Record<string, unknown> = getConfigFn() ?? {};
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
        .filter((p): p is AutoResolverProviderLike => Boolean(p && enabled.some((e) => e.id === p.id)));

      if (providers.length === 0) {
        job?.finish('done', 'Keine suchbaren System-Paketmanager aktiv.');
        return { success: true, checked: 0, autoMatched: 0, suggested: 0, skippedCached: 0 };
      }

      const catalog = (await loadCatalogFn()) || [];
      const allowArchiveEnrich = cfg.autoEnrichArchiveMeta !== false;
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

      const evaluateProviderResults = (
        item: CatalogItem,
        providerId: string,
        results: readonly ResolverCandidateItem[],
        existingBindings: readonly ProviderBinding[],
        rejected: ReturnType<typeof normalizeRejectedBindings>,
        bestByProvider: Map<string, BestProviderHit>
      ): number => {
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
              candidateName: normalizeDetectedName(cand.name),
              exactMsiMatch: scored.reasons.includes('msi-code-match'),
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

      const processItem = async (item: CatalogItem): Promise<void> => {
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

        const bestByProvider = new Map<string, BestProviderHit>();
        const searchResults = await Promise.allSettled(
          providers.map(async (provider) => {
            if (typeof provider.search !== 'function') return { providerId: provider.id };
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

        const incoming: ProviderBinding[] = [];
        const verifiedAliases: string[] = [];
        let bestVerifiedName = '';
        let bestVerifiedScore = 0;
        let hasExactMsiMatch = false;
        for (const hit of bestByProvider.values()) {
          if (!hit.binding) continue;
          incoming.push(hit.binding);
          if (hit.origin === 'auto') {
            autoMatched++;
            if (hit.score >= AUTO_ENRICH_MIN_CONFIDENCE || hit.exactMsiMatch) {
              if (hit.exactMsiMatch) hasExactMsiMatch = true;
              if (hit.candidateName) {
                verifiedAliases.push(hit.candidateName);
                if (hit.score > bestVerifiedScore) {
                  bestVerifiedScore = hit.score;
                  bestVerifiedName = hit.candidateName;
                }
              }
            }
          } else if (hit.origin === 'suggested') {
            suggested++;
          }
        }

        if (incoming.length > 0 && item.id) {
          await updateBindingsFn(item.id, {
            incomingBindings: incoming,
            source: 'auto-resolver',
            ...(bestVerifiedName ? { detectedName: bestVerifiedName } : {}),
            ...(verifiedAliases.length > 0 ? { matchAliases: verifiedAliases } : {}),
            ...(hasExactMsiMatch ? { exactMsiMatch: true } : {}),
            writeToArchive: allowArchiveEnrich,
          });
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
      const executing = new Set<Promise<void>>();
      for (const item of targets) {
        if (effectiveSignal?.aborted) break;
        const p = Promise.resolve().then(() => processItem(item));
        executing.add(p);
        void p.then(() => {
          executing.delete(p);
        });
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
    } catch (e: unknown) {
      const message = getErrorMessage(e);
      job?.finish('error', message, { autoRemoveMs: 5000 });
      return { success: false, error: message };
    }
  }

  return { resolveArchiveProviders };
}
