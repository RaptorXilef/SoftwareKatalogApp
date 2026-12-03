import {
  isValidNpmPackageName,
  type NpmShowResult,
  parseNpmSearchJson,
  parseNpmShowJson,
} from '../../shared/npm-parser.ts';
import { normalizeSourceUrl } from '../../shared/provider-sources-parser.ts';
import { compareVersions } from '../../shared/version.ts';
import type {
  ProviderInstalledPackage,
  ProviderListVersionsResponse,
  ProviderSearchItem,
  ProviderShowPackage,
  ProviderShowResponse,
  ProviderUpgradeEntry,
} from './registry.ts';
import { getWingetCache } from './winget-provider.ts';

const REGISTRY_BASE_URL = 'https://registry.npmjs.org';
const DEFAULT_FETCH_TIMEOUT_MS = 15000;

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function resolveRegistryBaseUrl(registryUrl?: string): string {
  const clean = normalizeSourceUrl(registryUrl || '');
  return clean || REGISTRY_BASE_URL;
}

/**
 * Laedt JSON mit AbortSignal-Unterstuetzung und festem Timeout.
 */
export async function fetchRegistryJson(
  url: string,
  { signal = null, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS }: { signal?: AbortSignal | null; timeoutMs?: number } = {}
): Promise<unknown> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const controller = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
  const onExternalAbort = (): void => controller.abort();
  if (signal) {
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'SoftwareKatalogApp',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Registry-HTTP-Fehler ${res.status} (${url})`);
    }
    return await res.json();
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Durchsucht die npm-Registry (`/-/v1/search`).
 */
export async function searchNpmRegistry(
  query: string,
  {
    limit = 25,
    signal = null,
    packageManager = 'npm',
    registryUrl = '',
  }: { limit?: number; signal?: AbortSignal | null; packageManager?: string; registryUrl?: string } = {}
): Promise<{ success: boolean; results: ProviderSearchItem[]; hint?: string; error?: string }> {
  const cleanQuery = String(query || '').trim();
  if (cleanQuery.length < 2) {
    return { success: false, results: [], error: 'Bitte mindestens 2 Zeichen eingeben.' };
  }

  const base = resolveRegistryBaseUrl(registryUrl);
  const size = Number.isFinite(limit) && limit > 0 ? Math.min(Math.max(Math.round(limit), 1), 50) : 25;
  const url = `${base}/-/v1/search?text=${encodeURIComponent(cleanQuery)}&size=${size}`;

  const data = await fetchRegistryJson(url, { signal });
  const results = parseNpmSearchJson(data, limit, { packageManager });
  return {
    success: true,
    results,
    hint: results.length === 0 ? `Keine ${packageManager}-Treffer in der Registry gefunden.` : '',
  };
}

/**
 * Ruft aktuelle Paketmetadaten direkt von `registry.npmjs.org` (oder Custom-Registry) ab.
 * Fuer Scoped-Pakete (`@scope/pkg`) wird das volle Packument geladen, da `/latest` dort oft HTTP 405 liefert.
 */
async function fetchNpmPackageLatest(
  packageId: string,
  {
    signal = null,
    packageManager = 'npm',
    registryUrl = '',
  }: { signal?: AbortSignal | null; packageManager?: string; registryUrl?: string } = {}
): Promise<NpmShowResult> {
  const cleanId = String(packageId || '').trim();
  if (!isValidNpmPackageName(cleanId)) {
    throw new Error(`Ungültiger Paketname: "${cleanId}".`);
  }

  const base = resolveRegistryBaseUrl(registryUrl);
  const encoded = encodeURIComponent(cleanId);
  const url = cleanId.startsWith('@') ? `${base}/${encoded}` : `${base}/${encoded}/latest`;

  const payload = await fetchRegistryJson(url, { signal });
  const parsed = parseNpmShowJson(payload, cleanId, { packageManager });
  if (!parsed) {
    throw new Error(`Paket "${cleanId}" konnte nicht geparst werden.`);
  }
  return parsed;
}

/**
 * Laedt verfuegbare Versionen eines Pakets aus der npm-Registry (absteigend sortiert).
 */
export async function listNpmRegistryVersions(
  packageId: string,
  {
    registryUrl = '',
    forceRefresh = false,
    signal = null,
  }: { registryUrl?: string; forceRefresh?: boolean; signal?: AbortSignal | null } = {}
): Promise<ProviderListVersionsResponse> {
  const cleanId = String(packageId || '').trim();
  if (!isValidNpmPackageName(cleanId)) {
    return { success: false, versions: [], error: `Ungültiger Paketname: "${cleanId}".` };
  }

  const base = resolveRegistryBaseUrl(registryUrl);
  const cacheKey = `npm-registry:versions:${base.toLowerCase()}:${cleanId.toLowerCase()}`;
  const cache = getWingetCache();
  if (!forceRefresh) {
    const cached = cache.get<string[]>(cacheKey);
    if (cached?.data && Array.isArray(cached.data) && Date.now() - Number(cached.updatedAt || 0) < 15 * 60 * 1000) {
      return { success: true, versions: cached.data, fromCache: true };
    }
  }

  try {
    const encoded = encodeURIComponent(cleanId);
    const payload = await fetchRegistryJson(`${base}/${encoded}`, { signal });
    const rawVersions =
      payload &&
      typeof payload === 'object' &&
      'versions' in payload &&
      payload.versions &&
      typeof payload.versions === 'object'
        ? Object.keys(payload.versions as Record<string, unknown>)
        : [];
    const stable: string[] = [];
    const pre: string[] = [];
    for (const v of rawVersions) {
      if (v.includes('-')) pre.push(v);
      else stable.push(v);
    }
    stable.sort((a, b) => compareVersions(b, a, 0) || b.localeCompare(a, 'en', { numeric: true }));
    pre.sort((a, b) => compareVersions(b, a, 0) || b.localeCompare(a, 'en', { numeric: true }));
    const versions = [...stable, ...pre];
    if (versions.length > 0) cache.set(cacheKey, versions);
    return { success: true, versions, fromCache: false };
  } catch (err: unknown) {
    return { success: false, versions: [], error: getErrorMessage(err, 'Versionen konnten nicht abgerufen werden.') };
  }
}

/**
 * Liefert Paketdetails ueber den 7-Tage-Offline-Cache (`userData/provider-cache.json`).
 */
export async function showNpmRegistryPackage(
  packageId: string,
  {
    packageManager = 'npm',
    forceRefresh = false,
    signal = null,
    registryUrl = '',
  }: { packageManager?: string; forceRefresh?: boolean; signal?: AbortSignal | null; registryUrl?: string } = {}
): Promise<ProviderShowResponse> {
  const cleanId = String(packageId || '').trim();
  if (!cleanId) {
    return {
      success: false,
      package: null,
      fromCache: false,
      isStale: false,
      updatedAt: undefined,
      error: 'Keine Paket-ID angegeben.',
    };
  }

  const base = resolveRegistryBaseUrl(registryUrl);
  const cacheKey =
    base === REGISTRY_BASE_URL
      ? `npm-registry:show:${cleanId.toLowerCase()}`
      : `npm-registry:show:${base.toLowerCase()}:${cleanId.toLowerCase()}`;
  const cache = getWingetCache();
  const res = await cache.getOrFetch<NpmShowResult>(
    cacheKey,
    () => fetchNpmPackageLatest(cleanId, { signal, packageManager: 'npm', registryUrl: base }),
    { forceRefresh }
  );

  if (!res.data) {
    return {
      success: false,
      package: null,
      fromCache: false,
      isStale: false,
      updatedAt: undefined,
      error: res.error || `Paket "${cleanId}" nicht gefunden.`,
    };
  }

  const pkg: ProviderShowPackage = { ...res.data, packageManager };
  return {
    success: true,
    package: pkg,
    fromCache: res.fromCache,
    isStale: res.isStale,
    updatedAt: res.updatedAt ?? undefined,
    error: res.error || undefined,
  };
}

/**
 * Prueft installierte globale Pakete parallel (mit begrenzter Nebenlaeufigkeit) gegen die npm-Registry.
 */
export async function checkNpmRegistryUpdates(
  installedPackages: ReadonlyArray<ProviderInstalledPackage> = [],
  {
    packageManager = 'bun',
    signal = null,
    concurrency = 6,
    registryUrl = '',
  }: { packageManager?: string; signal?: AbortSignal | null; concurrency?: number; registryUrl?: string } = {}
): Promise<ProviderUpgradeEntry[]> {
  const list = Array.isArray(installedPackages) ? installedPackages.filter((p) => p?.packageId || p?.name) : [];
  if (list.length === 0) return [];

  const base = resolveRegistryBaseUrl(registryUrl);
  const upgrades: ProviderUpgradeEntry[] = [];
  const executing = new Set<Promise<void>>();

  for (const pkg of list) {
    if (signal?.aborted) break;
    const pkgId = String(pkg.packageId || pkg.name || '').trim();
    const installedVer = String(pkg.version || '').trim();
    if (!pkgId || !isValidNpmPackageName(pkgId)) continue;

    const task = (async (): Promise<void> => {
      try {
        const latest = await fetchNpmPackageLatest(pkgId, { signal, packageManager, registryUrl: base });
        if (!latest?.version) return;
        const isOutdated = installedVer ? compareVersions(latest.version, installedVer, 3) > 0 : false;
        if (isOutdated) {
          upgrades.push({
            packageManager,
            packageId: pkgId,
            id: pkgId,
            name: pkg.name || pkgId,
            installedVersion: installedVer,
            availableVersion: latest.version,
            source: packageManager,
          });
        }
      } catch {
        // Einzelne Registry-Fehler blockieren keine weiteren Paket-Checks
      }
    })();

    executing.add(task);
    task.finally(() => executing.delete(task));
    if (executing.size >= concurrency) {
      await Promise.race(executing);
    }
  }

  await Promise.all(executing);
  return upgrades;
}
