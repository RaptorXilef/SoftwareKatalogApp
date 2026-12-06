/**
 * Asynchrone, read-only- und offline-resiliente Persistierung fuer `_metadata/meta.json`
 * sowie lokaler PC-Cache unter `%APPDATA%\SoftwareKatalog\archive-enrichment-cache.json`.
 *
 * - Nutzt ausschliesslich `readJsonWithBackupAsync` und `writeJsonAtomicAsync` fuer Schreibvorgaenge.
 * - Bei `EACCES`/`EROFS`/`EPERM` (schreibgeschuetztes Archiv) oder `ENOENT`/`ENETUNREACH` (NAS offline)
 *   schlaegt der Vorgang niemals mit UI-Fehler fehl, sondern loggt ueber `logger.ts` und faellt
 *   nahtlos auf den lokalen PC-Cache zurueck.
 * - Unsichere Vorschlaege (`origin: 'suggested'`) werden ausschliesslich lokal gecacht.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import type { CatalogItem } from '../shared/ipc-contract.ts';
import {
  type ArchiveWriteErrorKind,
  classifyArchiveWriteError,
  formatFolderNameAsDisplayName,
  type MetaEnrichmentInput,
  mergeEnrichedMetaJson,
  normalizeDetectedName,
  normalizeMatchAliases,
  type ReconcileEditedMetaResult,
} from '../shared/meta-enrichment-logic.ts';
import {
  isBindingRejected,
  mergeProviderBindings,
  normalizeProductNameForMatch,
  normalizeProviderBinding,
  normalizeRejectedBindings,
  type ProviderBinding,
  type ProviderBindingLike,
  type RejectedBinding,
  type RejectedBindingLike,
} from '../shared/multi-provider-logic.ts';
import { normalizeProviderId } from '../shared/provider-lifecycle-logic.ts';
import { SCHEMA_VERSIONS, validateMetaJson } from '../shared/schema-validator.ts';
import { readJsonWithBackupAsync, readJsonWithBackupSync, writeJsonAtomicAsync } from './safe-json-store.ts';

const LOCAL_ENRICHMENT_CACHE_FILE = 'archive-enrichment-cache.json';
const LOCAL_ENRICHMENT_CACHE_SCHEMA_VERSION = 1;

interface EnrichmentLoggerLike {
  debug: (
    scope: string,
    message: string,
    context?: { jobId?: string | null; meta?: Record<string, unknown> | null }
  ) => unknown;
  warn: (
    scope: string,
    message: string,
    context?: { jobId?: string | null; meta?: Record<string, unknown> | null }
  ) => unknown;
}

export interface LocalArchiveEnrichmentEntry {
  detectedName?: string;
  matchAliases?: string[];
  providerBindings?: ProviderBinding[];
  rejectedBindings?: RejectedBinding[];
  pinnedProvider?: string | null;
  hasPinnedProvider?: boolean;
  updatedAt: number;
}

export interface LocalArchiveEnrichmentStore {
  schemaVersion: number;
  entries: Record<string, LocalArchiveEnrichmentEntry>;
}

interface LocalArchiveEnrichmentPatch {
  detectedName?: string | null;
  clearDetectedName?: boolean;
  matchAliases?: readonly (string | null | undefined)[] | null;
  removeMatchAliases?: readonly (string | null | undefined)[] | null;
  providerBindings?: readonly (ProviderBindingLike | null | undefined)[] | null;
  replaceProviderBindings?: boolean;
  removeBinding?: { provider: string; packageId: string } | null;
  rejectedBindings?: readonly (RejectedBindingLike | null | undefined)[] | null;
  replaceRejectedBindings?: boolean;
  pinnedProvider?: string | null | undefined;
  clearPinnedProvider?: boolean;
}

export interface PersistArchiveMetaEnrichmentOptions {
  absItemDir: string;
  itemId?: string;
  enrichment: MetaEnrichmentInput;
  writeToArchive?: boolean;
  userDataFolder?: string;
  logger?: EnrichmentLoggerLike | null;
  nowFn?: () => number;
  fileExistsFn?: (filePath: string) => Promise<boolean>;
  readJsonFn?: typeof readJsonWithBackupAsync;
  writeJsonFn?: typeof writeJsonAtomicAsync;
}

export interface PersistArchiveMetaEnrichmentResult {
  ok: true;
  archiveWritten: boolean;
  archiveSkippedNoOp: boolean;
  archiveFallbackUsed: boolean;
  errorKind: ArchiveWriteErrorKind | null;
  localCached: boolean;
  changedFields: string[];
  localOnlyBindings: ProviderBinding[];
  meta: Record<string, unknown> | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (isPlainObject(err) && typeof err.message === 'string' && err.message) return err.message;
  return String(err);
}

function getErrorCode(err: unknown): string {
  if (isPlainObject(err) && typeof err.code === 'string') return err.code;
  return '';
}

async function defaultFileExistsAsync(filePath: string): Promise<boolean> {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function sanitizeLocalEntry(raw: unknown): LocalArchiveEnrichmentEntry | null {
  if (!isPlainObject(raw)) return null;
  const detectedName = normalizeDetectedName(raw.detectedName);
  const matchAliases = normalizeMatchAliases(raw.matchAliases, []);
  const providerBindings = (Array.isArray(raw.providerBindings) ? raw.providerBindings : [])
    .map((b) => normalizeProviderBinding(b))
    .filter((b): b is ProviderBinding => b !== null);
  const rejectedBindings = normalizeRejectedBindings(raw.rejectedBindings);
  const hasPinnedProvider = Boolean(raw.hasPinnedProvider || Object.hasOwn(raw, 'pinnedProvider'));
  const pinnedProvider =
    typeof raw.pinnedProvider === 'string' && raw.pinnedProvider.trim()
      ? normalizeProviderId(raw.pinnedProvider)
      : null;
  const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? Math.trunc(raw.updatedAt) : 0;

  if (
    !detectedName &&
    matchAliases.length === 0 &&
    providerBindings.length === 0 &&
    rejectedBindings.length === 0 &&
    !hasPinnedProvider
  ) {
    return null;
  }

  return {
    ...(detectedName ? { detectedName } : {}),
    ...(matchAliases.length > 0 ? { matchAliases } : {}),
    ...(providerBindings.length > 0 ? { providerBindings } : {}),
    ...(rejectedBindings.length > 0 ? { rejectedBindings } : {}),
    ...(hasPinnedProvider ? { pinnedProvider, hasPinnedProvider: true } : {}),
    updatedAt,
  };
}

function validateLocalStore(raw: unknown): {
  valid: boolean;
  data: LocalArchiveEnrichmentStore;
  warnings: string[];
  migrated: boolean;
} {
  if (!isPlainObject(raw) || !isPlainObject(raw.entries)) {
    return {
      valid: false,
      data: { schemaVersion: LOCAL_ENRICHMENT_CACHE_SCHEMA_VERSION, entries: {} },
      warnings: ['archive-enrichment-cache.json: invalid structure'],
      migrated: true,
    };
  }
  const entries: Record<string, LocalArchiveEnrichmentEntry> = {};
  for (const [id, entryRaw] of Object.entries(raw.entries)) {
    if (!id.trim()) continue;
    const clean = sanitizeLocalEntry(entryRaw);
    if (clean) entries[id] = clean;
  }
  return {
    valid: true,
    data: { schemaVersion: LOCAL_ENRICHMENT_CACHE_SCHEMA_VERSION, entries },
    warnings: [],
    migrated: false,
  };
}

export function getLocalEnrichmentCachePath(userDataFolder: string): string {
  return userDataFolder ? path.join(userDataFolder, LOCAL_ENRICHMENT_CACHE_FILE) : '';
}

export async function readLocalEnrichmentCacheAsync(
  userDataFolder: string,
  readJsonFn: typeof readJsonWithBackupAsync = readJsonWithBackupAsync
): Promise<LocalArchiveEnrichmentStore> {
  const filePath = getLocalEnrichmentCachePath(userDataFolder);
  const empty: LocalArchiveEnrichmentStore = { schemaVersion: LOCAL_ENRICHMENT_CACHE_SCHEMA_VERSION, entries: {} };
  if (!filePath) return empty;
  const res = await readJsonFn<LocalArchiveEnrichmentStore>(filePath, {
    fallback: empty,
    validator: validateLocalStore,
  });
  return res.data && isPlainObject(res.data.entries) ? res.data : empty;
}

export function readLocalEnrichmentCacheSync(userDataFolder: string): LocalArchiveEnrichmentStore {
  const filePath = getLocalEnrichmentCachePath(userDataFolder);
  const empty: LocalArchiveEnrichmentStore = { schemaVersion: LOCAL_ENRICHMENT_CACHE_SCHEMA_VERSION, entries: {} };
  if (!filePath) return empty;
  const res = readJsonWithBackupSync<LocalArchiveEnrichmentStore>(filePath, {
    fallback: empty,
    validator: validateLocalStore,
  });
  return res.data && isPlainObject(res.data.entries) ? res.data : empty;
}

/**
 * Aktualisiert einen einzelnen Eintrag im lokalen PC-Cache (`%APPDATA%\SoftwareKatalog\archive-enrichment-cache.json`)
 * atomar und nicht-blockierend.
 */
async function upsertLocalEnrichmentEntryAsync(
  userDataFolder: string,
  itemId: string,
  patch: LocalArchiveEnrichmentPatch,
  {
    nowFn = Date.now,
    readJsonFn = readJsonWithBackupAsync,
    writeJsonFn = writeJsonAtomicAsync,
    logger = null,
  }: {
    nowFn?: () => number;
    readJsonFn?: typeof readJsonWithBackupAsync;
    writeJsonFn?: typeof writeJsonAtomicAsync;
    logger?: EnrichmentLoggerLike | null;
  } = {}
): Promise<boolean> {
  const filePath = getLocalEnrichmentCachePath(userDataFolder);
  if (!filePath || !itemId) return false;

  try {
    const store = await readLocalEnrichmentCacheAsync(userDataFolder, readJsonFn);
    const prev = store.entries[itemId];

    const prevRejected = normalizeRejectedBindings(prev?.rejectedBindings);
    const incomingRejected = normalizeRejectedBindings(patch.rejectedBindings);
    const nextRejected = patch.replaceRejectedBindings
      ? incomingRejected
      : normalizeRejectedBindings([...prevRejected, ...incomingRejected]);

    const removePm = patch.removeBinding ? normalizeProviderId(patch.removeBinding.provider) : '';
    const removePid = patch.removeBinding
      ? String(patch.removeBinding.packageId || '')
          .trim()
          .toLowerCase()
      : '';

    const prevBindings = (Array.isArray(prev?.providerBindings) ? prev.providerBindings : []).filter((b) => {
      if (removePm && removePid && b.provider === removePm && b.packageId.toLowerCase() === removePid) {
        return false;
      }
      return b.origin === 'manual' || !isBindingRejected(b.provider, b.packageId, nextRejected);
    });
    const incomingBindings = Array.isArray(patch.providerBindings) ? patch.providerBindings : [];
    const nextBindings = patch.replaceProviderBindings
      ? mergeProviderBindings([], incomingBindings, { rejectedBindings: nextRejected })
      : mergeProviderBindings(prevBindings, incomingBindings, { rejectedBindings: nextRejected });

    const prevDetected = normalizeDetectedName(prev?.detectedName);
    const nextDetected = patch.clearDetectedName ? '' : normalizeDetectedName(patch.detectedName) || prevDetected;

    const removedAliasLower = new Set<string>();
    const removedAliasKeys = new Set<string>();
    const aliasesToRemove = [
      ...(Array.isArray(patch.removeMatchAliases) ? patch.removeMatchAliases : []),
      ...(patch.clearDetectedName && prevDetected ? [prevDetected] : []),
    ];
    for (const rawAlias of aliasesToRemove) {
      const clean = String(rawAlias || '').trim();
      if (!clean) continue;
      removedAliasLower.add(clean.toLowerCase());
      const normKey = normalizeProductNameForMatch(clean);
      if (normKey) removedAliasKeys.add(normKey);
    }
    const prevAliases = (Array.isArray(prev?.matchAliases) ? prev.matchAliases : []).filter((alias) => {
      if (removedAliasLower.has(alias.toLowerCase())) return false;
      const normKey = normalizeProductNameForMatch(alias);
      return !normKey || !removedAliasKeys.has(normKey);
    });
    const nextAliases = normalizeMatchAliases(prevAliases, [
      ...(Array.isArray(patch.matchAliases) ? patch.matchAliases : []),
      ...(nextDetected ? [nextDetected] : []),
    ]);

    const hasPinned = patch.clearPinnedProvider
      ? false
      : patch.pinnedProvider !== undefined
        ? true
        : Boolean(prev?.hasPinnedProvider);
    const nextPinned = patch.clearPinnedProvider
      ? null
      : patch.pinnedProvider !== undefined
        ? patch.pinnedProvider
          ? normalizeProviderId(patch.pinnedProvider)
          : null
        : (prev?.pinnedProvider ?? null);

    const nextEntry = sanitizeLocalEntry({
      ...(nextDetected ? { detectedName: nextDetected } : {}),
      ...(nextAliases.length > 0 ? { matchAliases: nextAliases } : {}),
      ...(nextBindings.length > 0 ? { providerBindings: nextBindings } : {}),
      ...(nextRejected.length > 0 ? { rejectedBindings: nextRejected } : {}),
      ...(hasPinned ? { pinnedProvider: nextPinned, hasPinnedProvider: true } : {}),
      updatedAt: nowFn(),
    });

    const prevComparable = prev ? { ...prev, updatedAt: 0 } : null;
    const nextComparable = nextEntry ? { ...nextEntry, updatedAt: 0 } : null;
    if (JSON.stringify(prevComparable) === JSON.stringify(nextComparable)) {
      return false;
    }

    if (nextEntry) {
      store.entries[itemId] = nextEntry;
    } else {
      delete store.entries[itemId];
    }

    await writeJsonFn(filePath, store);
    return true;
  } catch (err: unknown) {
    logger?.warn('meta-enrichment', `Lokaler Anreicherungs-Cache konnte nicht geschrieben werden (${filePath})`, {
      meta: { code: getErrorCode(err), error: getErrorMessage(err) },
    });
    return false;
  }
}

/**
 * Bereinigt nach einem manuellen Speichern (`saveMetaJson`) veraltete Eintraege im lokalen PC-Cache,
 * damit entfernte oder ersetzte automatische Bindings nicht ueber das lokale Overlay zurueckkehren.
 */
export async function syncLocalEnrichmentAfterEditAsync(
  userDataFolder: string,
  itemId: string,
  localSync: ReconcileEditedMetaResult['localSync'],
  opts: {
    nowFn?: () => number;
    readJsonFn?: typeof readJsonWithBackupAsync;
    writeJsonFn?: typeof writeJsonAtomicAsync;
    logger?: EnrichmentLoggerLike | null;
  } = {}
): Promise<boolean> {
  if (!localSync.hasChanges || !userDataFolder || !itemId) return false;
  const existingStore = await readLocalEnrichmentCacheAsync(userDataFolder, opts.readJsonFn);
  if (!existingStore.entries[itemId]) return false;
  return upsertLocalEnrichmentEntryAsync(
    userDataFolder,
    itemId,
    {
      providerBindings: localSync.keepProviderBindings,
      replaceProviderBindings: localSync.clearProviderBindings,
      rejectedBindings: [],
      replaceRejectedBindings: true,
      clearDetectedName: localSync.clearDetectedName,
      removeMatchAliases: localSync.removeMatchAliases,
      clearPinnedProvider: true,
    },
    opts
  );
}

/**
 * Blendet lokale PC-Cache-Eintraege (`suggested`-Vorschlaege oder Read-Only-Fallbacks)
 * nicht-destruktiv ueber einen geladenen Katalog-Eintrag.
 */
export function overlayLocalEnrichmentOnCatalogItem(
  item: CatalogItem,
  localEntry: LocalArchiveEnrichmentEntry | undefined
): CatalogItem {
  if (!localEntry) return item;

  const rejectedBindings = normalizeRejectedBindings([
    ...(Array.isArray(item.rejectedBindings) ? item.rejectedBindings : []),
    ...(Array.isArray(localEntry.rejectedBindings) ? localEntry.rejectedBindings : []),
  ]);

  const filteredItemBindings = (Array.isArray(item.providerBindings) ? item.providerBindings : []).filter((b) => {
    if (b.origin === 'manual') return true;
    return !isBindingRejected(b.provider, b.packageId, rejectedBindings);
  });

  const filteredLocalBindings = (Array.isArray(localEntry.providerBindings) ? localEntry.providerBindings : []).filter(
    (b) => {
      if (b.origin === 'manual') return true;
      return !isBindingRejected(b.provider, b.packageId, rejectedBindings);
    }
  );

  const providerBindings = mergeProviderBindings(filteredItemBindings, filteredLocalBindings, {
    rejectedBindings,
  });

  const detectedName = normalizeDetectedName(item.detectedName) || normalizeDetectedName(localEntry.detectedName);
  const matchAliases = normalizeMatchAliases(item.matchAliases, localEntry.matchAliases || [], {
    excludeNames: item.name ? [item.name] : [],
    referenceName: item.name || '',
  });
  const pinnedProvider =
    item.pinnedProvider !== undefined && item.pinnedProvider !== null
      ? item.pinnedProvider
      : localEntry.hasPinnedProvider
        ? (localEntry.pinnedProvider ?? null)
        : (item.pinnedProvider ?? null);

  return {
    ...item,
    ...(detectedName ? { detectedName } : {}),
    ...(matchAliases.length > 0 ? { matchAliases } : {}),
    providerBindings,
    rejectedBindings,
    pinnedProvider,
  };
}

/**
 * Schreibt sicher verifizierte Anreicherungen asynchron, atomar und non-destruktiv in `_metadata/meta.json`.
 *
 * - `suggested`-Bindings und Auto-Treffer unter 0,90 gelangen niemals in `meta.json`, sondern landen im lokalen Cache.
 * - Bei `writeToArchive: false` oder Read-Only-/Offline-Fehlern (`EACCES`, `EROFS`, `EPERM`, `ENOENT`, `ENETUNREACH`)
 *   wird sauber ueber `logger` protokolliert und nahtlos in den lokalen Cache unter `%APPDATA%\SoftwareKatalog` geschrieben.
 */
export async function persistArchiveMetaEnrichmentAsync({
  absItemDir,
  itemId = '',
  enrichment,
  writeToArchive = true,
  userDataFolder = '',
  logger = null,
  nowFn = Date.now,
  fileExistsFn = defaultFileExistsAsync,
  readJsonFn = readJsonWithBackupAsync,
  writeJsonFn = writeJsonAtomicAsync,
}: PersistArchiveMetaEnrichmentOptions): Promise<PersistArchiveMetaEnrichmentResult> {
  const metaPath = absItemDir ? path.join(absItemDir, '_metadata', 'meta.json') : '';
  let archiveWritten = false;
  let archiveSkippedNoOp = false;
  let archiveFallbackUsed = false;
  let errorKind: ArchiveWriteErrorKind | null = null;
  let mergedMeta: Record<string, unknown> | null = null;
  let changedFields: string[] = [];
  let localOnlyBindings: ProviderBinding[] = [];

  if (writeToArchive && metaPath) {
    const metaExists = (await fileExistsFn(metaPath)) || (await fileExistsFn(`${metaPath}.bak`));
    if (!metaExists) {
      errorKind = 'offline';
      archiveFallbackUsed = true;
      logger?.debug('meta-enrichment', `meta.json nicht erreichbar, nutze lokalen PC-Cache (${metaPath})`, {
        meta: { itemId, source: enrichment.source || 'auto-resolver' },
      });
    } else {
      const rawFolderName = path.basename(absItemDir);
      const fallbackDisplayName = formatFolderNameAsDisplayName(rawFolderName) || rawFolderName;
      const readRes = await readJsonFn<Record<string, unknown>>(metaPath, {
        fallback: { schemaVersion: SCHEMA_VERSIONS.meta, name: fallbackDisplayName },
        validator: (parsed) => validateMetaJson(parsed, fallbackDisplayName),
      });
      const existingMeta = isPlainObject(readRes.data)
        ? readRes.data
        : { schemaVersion: SCHEMA_VERSIONS.meta, name: fallbackDisplayName };

      const merged = mergeEnrichedMetaJson(existingMeta, {
        ...enrichment,
        ...(enrichment.fallbackDisplayName === undefined ? { fallbackDisplayName } : {}),
      });
      mergedMeta = merged.meta;
      changedFields = merged.changedFields;
      localOnlyBindings = merged.localOnlyBindings;

      if (!merged.changed) {
        archiveSkippedNoOp = true;
      } else {
        try {
          await writeJsonFn(metaPath, merged.meta);
          archiveWritten = true;
          logger?.debug('meta-enrichment', `meta.json erfolgreich angereichert (${changedFields.join(', ')})`, {
            meta: { itemId, metaPath, source: enrichment.source || 'auto-resolver', changedFields },
          });
        } catch (err: unknown) {
          errorKind = classifyArchiveWriteError(err);
          archiveFallbackUsed = true;
          const code = getErrorCode(err);
          const msg = getErrorMessage(err);
          if (errorKind === 'readonly') {
            logger?.warn(
              'meta-enrichment',
              `Archiv-Ordner ist schreibgeschuetzt (${code || 'readonly'}) - weiche auf lokalen PC-Cache aus`,
              { meta: { itemId, metaPath, code, error: msg } }
            );
          } else if (errorKind === 'offline') {
            logger?.debug(
              'meta-enrichment',
              `Archiv temporaer nicht erreichbar (${code || 'offline'}) - weiche auf lokalen PC-Cache aus`,
              { meta: { itemId, metaPath, code, error: msg } }
            );
          } else {
            logger?.warn(
              'meta-enrichment',
              `Konnte meta.json nicht schreiben - weiche auf lokalen PC-Cache aus (${msg})`,
              { meta: { itemId, metaPath, code, error: msg } }
            );
          }
        }
      }
    }
  } else {
    // Archiv-Schreiben bewusst deaktiviert (`autoEnrichArchiveMeta === false`) -> nur lokal cachen
    const dryRun = mergeEnrichedMetaJson({}, enrichment);
    localOnlyBindings = dryRun.localOnlyBindings;
    changedFields = dryRun.changedFields;
  }

  let localCached = false;
  if (userDataFolder && itemId) {
    const needFullLocalFallback = !writeToArchive || archiveFallbackUsed;
    if (needFullLocalFallback) {
      localCached = await upsertLocalEnrichmentEntryAsync(
        userDataFolder,
        itemId,
        {
          detectedName: enrichment.detectedName,
          clearDetectedName: Boolean(enrichment.clearDetectedName),
          matchAliases: enrichment.matchAliases,
          removeMatchAliases: enrichment.removeMatchAliases,
          providerBindings: enrichment.providerBindings,
          replaceProviderBindings: Boolean(enrichment.replaceProviderBindings),
          removeBinding: enrichment.removeBinding ?? null,
          rejectedBindings: enrichment.rejectedBindings,
          replaceRejectedBindings: Boolean(enrichment.replaceRejectedBindings),
          pinnedProvider: enrichment.pinnedProvider,
        },
        { nowFn, readJsonFn, writeJsonFn, logger }
      );
    } else if (localOnlyBindings.length > 0) {
      localCached = await upsertLocalEnrichmentEntryAsync(
        userDataFolder,
        itemId,
        {
          providerBindings: localOnlyBindings,
        },
        { nowFn, readJsonFn, writeJsonFn, logger }
      );
    } else if (enrichment.source === 'detail-modal') {
      // Nach erfolgreicher Detail-Modal-Aktion im Archiv lokale Cache-Vorschlaege & Fallbacks bereinigen
      const existingStore = await readLocalEnrichmentCacheAsync(userDataFolder, readJsonFn);
      const prevLocal = existingStore.entries[itemId];
      if (prevLocal) {
        const nextRejected = normalizeRejectedBindings(enrichment.rejectedBindings);
        const removePm = enrichment.removeBinding ? normalizeProviderId(enrichment.removeBinding.provider) : '';
        const removePid = enrichment.removeBinding
          ? String(enrichment.removeBinding.packageId || '')
              .trim()
              .toLowerCase()
          : '';
        const confirmedKeys = new Set(
          (Array.isArray(enrichment.providerBindings) ? enrichment.providerBindings : [])
            .map((b) => normalizeProviderBinding(b))
            .filter((b): b is ProviderBinding => Boolean(b && b.origin === 'manual'))
            .map((b) => `${b.provider}:${b.packageId.toLowerCase()}`)
        );
        const remainingSuggestions = (prevLocal.providerBindings || []).filter((b) => {
          if (b.origin !== 'suggested') return false;
          const k = `${b.provider}:${b.packageId.toLowerCase()}`;
          if (confirmedKeys.has(k)) return false;
          if (removePm && removePid && b.provider === removePm && b.packageId.toLowerCase() === removePid) {
            return false;
          }
          return !isBindingRejected(b.provider, b.packageId, nextRejected);
        });
        localCached = await upsertLocalEnrichmentEntryAsync(
          userDataFolder,
          itemId,
          {
            providerBindings: remainingSuggestions,
            replaceProviderBindings: true,
            rejectedBindings: [],
            replaceRejectedBindings: true,
            clearDetectedName: Boolean(enrichment.clearDetectedName),
            removeMatchAliases: enrichment.removeMatchAliases,
            ...(enrichment.pinnedProvider !== undefined ? { clearPinnedProvider: true } : {}),
          },
          { nowFn, readJsonFn, writeJsonFn, logger }
        );
      }
    }
  }

  return {
    ok: true,
    archiveWritten,
    archiveSkippedNoOp,
    archiveFallbackUsed,
    errorKind,
    localCached,
    changedFields,
    localOnlyBindings,
    meta: mergedMeta,
  };
}
