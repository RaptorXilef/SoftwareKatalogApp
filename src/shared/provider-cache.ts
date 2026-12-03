import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 Tage
const DEFAULT_MAX_CACHE_ENTRIES = 1000;

export interface ProviderCacheOptions {
  filePath?: string | null;
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

interface ProviderCacheEntry<T = unknown> {
  data: T;
  updatedAt: number;
  ageMs: number;
  isExpired: boolean;
}

interface ProviderCacheStats {
  totalEntries: number;
  expiredEntries: number;
  filePath: string | null | undefined;
  ttlMs: number;
}

interface ProviderCacheFetchOptions {
  forceRefresh?: boolean;
}

interface ProviderCacheFetchResult<T = unknown> {
  data: T | null;
  fromCache: boolean;
  isStale: boolean;
  updatedAt: number | null;
  error: string | null;
}

export interface ProviderCache<TData = Record<string, unknown>> {
  get: <T = TData>(cacheKey: string) => ProviderCacheEntry<T> | null;
  set: <T = TData>(cacheKey: string, data: T, meta?: Record<string, unknown>) => number;
  delete: (cacheKey: string) => boolean;
  clear: () => void;
  getStats: () => ProviderCacheStats;
  getOrFetch: <T = TData>(
    cacheKey: string,
    fetcher: () => Promise<T | null | undefined> | T | null | undefined,
    options?: ProviderCacheFetchOptions
  ) => Promise<ProviderCacheFetchResult<[T] extends [never] ? TData : T>>;
}

interface StoredCacheEntry {
  data: unknown;
  updatedAt: number;
  [metaKey: string]: unknown;
}

interface ProviderCacheStore {
  version: number;
  entries: Record<string, StoredCacheEntry>;
}

function toErrorMessage(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg) return msg;
    if (msg) return String(msg);
  }
  return String(err);
}

/**
 * Erstellt einen persistenten Offline-first-JSON-Cache mit Groessenbegrenzung (maxEntries).
 * Laeuft ein Eintrag ab (> ttlMs) und schlaegt der Online-Abruf fehl, bleibt der bestehende
 * Cache dauerhaft gueltig und wird mit `isStale: true` sowie seinem Zeitstempel ausgeliefert.
 */
export function createProviderCache<TData = Record<string, unknown>>({
  filePath,
  ttlMs = DEFAULT_CACHE_TTL_MS,
  maxEntries = DEFAULT_MAX_CACHE_ENTRIES,
  now = () => Date.now(),
}: ProviderCacheOptions): ProviderCache<TData> {
  const safeMaxEntries = Math.max(50, Math.trunc(Number(maxEntries) || DEFAULT_MAX_CACHE_ENTRIES));
  let loaded = false;
  let store: ProviderCacheStore = { version: 1, entries: {} };

  function pruneToLimit(): void {
    const keys = Object.keys(store.entries);
    if (keys.length <= safeMaxEntries) return;
    keys.sort((a, b) => (Number(store.entries[a]?.updatedAt) || 0) - (Number(store.entries[b]?.updatedAt) || 0));
    const excess = keys.length - safeMaxEntries;
    for (let i = 0; i < excess; i++) {
      delete store.entries[keys[i]];
    }
  }

  function ensureLoaded(): void {
    if (loaded) return;
    loaded = true;
    if (!filePath || !fs.existsSync(filePath)) return;

    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      if (parsed && typeof parsed === 'object' && 'entries' in parsed) {
        const entries = (parsed as { entries?: unknown }).entries;
        if (entries && typeof entries === 'object') {
          store = { version: 1, entries: entries as Record<string, StoredCacheEntry> };
        }
      }
    } catch {
      store = { version: 1, entries: {} };
    }
  }

  function persist(): void {
    if (!filePath) return;
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpFile = `${filePath}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(store, null, 2), 'utf-8');
    fs.renameSync(tmpFile, filePath);
  }

  function get<T = TData>(cacheKey: string): ProviderCacheEntry<T> | null {
    ensureLoaded();
    const entry = store.entries[cacheKey];
    if (!entry || entry.data === undefined) return null;
    const updatedAt = Number(entry.updatedAt) || 0;
    const ageMs = Math.max(0, now() - updatedAt);
    return {
      data: entry.data as T,
      updatedAt,
      ageMs,
      isExpired: ageMs > ttlMs,
    };
  }

  function set<T = TData>(cacheKey: string, data: T, meta: Record<string, unknown> = {}): number {
    ensureLoaded();
    const updatedAt = now();
    store.entries[cacheKey] = {
      ...meta,
      data,
      updatedAt,
    };
    pruneToLimit();
    persist();
    return updatedAt;
  }

  function del(cacheKey: string): boolean {
    ensureLoaded();
    if (Object.hasOwn(store.entries, cacheKey)) {
      delete store.entries[cacheKey];
      persist();
      return true;
    }
    return false;
  }

  function clear(): void {
    loaded = true;
    store = { version: 1, entries: {} };
    persist();
  }

  function getStats(): ProviderCacheStats {
    ensureLoaded();
    const keys = Object.keys(store.entries);
    let expiredCount = 0;
    const current = now();
    for (const k of keys) {
      const ts = Number(store.entries[k]?.updatedAt) || 0;
      if (current - ts > ttlMs) expiredCount++;
    }
    return {
      totalEntries: keys.length,
      expiredEntries: expiredCount,
      filePath,
      ttlMs,
    };
  }

  async function getOrFetch<T = TData>(
    cacheKey: string,
    fetcher: () => Promise<T | null | undefined> | T | null | undefined,
    { forceRefresh = false }: ProviderCacheFetchOptions = {}
  ): Promise<ProviderCacheFetchResult<[T] extends [never] ? TData : T>> {
    type Resolved = [T] extends [never] ? TData : T;
    const cached = get<Resolved>(cacheKey);
    if (cached && !forceRefresh && !cached.isExpired) {
      return {
        data: cached.data,
        fromCache: true,
        isStale: false,
        updatedAt: cached.updatedAt,
        error: null,
      };
    }

    try {
      const fresh = await fetcher();
      if (fresh === null || fresh === undefined) {
        throw new Error('Abruf lieferte kein Ergebnis.');
      }
      const updatedAt = set(cacheKey, fresh);
      return {
        data: fresh as Resolved,
        fromCache: false,
        isStale: false,
        updatedAt,
        error: null,
      };
    } catch (err: unknown) {
      const errorMsg = toErrorMessage(err);
      if (cached) {
        return {
          data: cached.data,
          fromCache: true,
          isStale: true,
          updatedAt: cached.updatedAt,
          error: errorMsg,
        };
      }
      return {
        data: null,
        fromCache: false,
        isStale: false,
        updatedAt: null,
        error: errorMsg,
      };
    }
  }

  return {
    get,
    set,
    delete: del,
    clear,
    getStats,
    getOrFetch,
  };
}
