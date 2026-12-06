import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { dialog } from 'electron';
import { t } from '../shared/i18n.ts';
import { buildPersistentIconIndexKeys, createIconCacheIndex, type IconCacheIndex } from '../shared/icon-cache-store.ts';
import type { CatalogItem, InstalledApp, ProviderBinding, RejectedProviderBinding } from '../shared/ipc-contract.ts';
import {
  formatFolderNameAsDisplayName,
  type MetaEnrichmentInput,
  type MetaEnrichmentSource,
  mergeEnrichedMetaJson,
  normalizeDetectedName,
  normalizeMatchAliases,
  reconcileEditedMetaJson,
} from '../shared/meta-enrichment-logic.ts';
import { hasConfiguredArchive } from '../shared/multi-archive-logic.ts';
import {
  deriveManualBindingsFromItem,
  isBindingRejected,
  mergeProviderBindings,
  normalizeProductNameForMatch,
  normalizeProviderBinding,
  normalizeRejectedBindings,
  type ProviderBindingLike,
  type RejectedBindingLike,
} from '../shared/multi-provider-logic.ts';
import { normalizeProviderId } from '../shared/provider-lifecycle-logic.ts';
import {
  type CatalogValidationResult,
  SCHEMA_VERSIONS,
  validateCatalogJson,
  validateMetaJson,
  wrapCatalogEnvelope,
} from '../shared/schema-validator.ts';
import {
  buildVerifiedVersionKeys,
  resolveEffectiveInstalledVersion,
  type VerifiedUpdateVersionMap,
} from '../shared/version-refinement-logic.ts';
import {
  overlayLocalEnrichmentOnCatalogItem,
  persistArchiveMetaEnrichmentAsync,
  readLocalEnrichmentCacheAsync,
  readLocalEnrichmentCacheSync,
  syncLocalEnrichmentAfterEditAsync,
} from './archive-enrichment-store.ts';
import { invalidateArchiveIcon, lookupCachedArchiveIcon, queueArchiveIconWarm } from './archive-icon-cache.ts';
import { getConfig, getIconCacheDir, getUserDataFolder, isInsideTargetDir, saveConfig } from './config.ts';
import { appLog } from './logger.ts';
import {
  readJsonWithBackupAsync,
  readJsonWithBackupSync,
  writeJsonAtomicAsync,
  writeJsonAtomicSync,
} from './safe-json-store.ts';
import { scanSingleFolder } from './scanner-bridge.ts';

export interface UpdateProviderBindingsOptions {
  incomingBindings?: readonly (ProviderBindingLike | null | undefined)[];
  rejectedBindings?: readonly unknown[] | null;
  pinnedProvider?: string | null | undefined;
  webVersion?: string | undefined;
  source?: MetaEnrichmentSource;
  detectedName?: string | null;
  matchAliases?: readonly (string | null | undefined)[] | null;
  exactMsiMatch?: boolean;
  writeToArchive?: boolean;
}

export type UpdateProviderBindingsResult = {
  success: boolean;
  error?: string;
  providerBindings?: ProviderBinding[];
  rejectedBindings?: RejectedProviderBinding[];
  pinnedProvider?: string | null;
};

export type SimpleServiceResult = {
  success: boolean;
  error?: string;
  canceled?: boolean;
  path?: string;
  hadExistingMeta?: boolean;
  displayName?: string;
  count?: number;
};

function getErrorMessage(err: unknown, fallback = 'Unbekannter Fehler'): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

async function fileExistsAsync(filePath: string): Promise<boolean> {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await mapper(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Liest alle Katalog-Eintraege asynchron, validiert und mit automatischem `.bak`-Fallback.
 * Unterstuetzt sowohl das versionierte Envelope-Format als auch Legacy-Arrays.
 */
export async function readCatalogItemsAsync(): Promise<CatalogItem[]> {
  const { absJsonPath } = getConfig();
  const res = await readJsonWithBackupAsync<unknown, CatalogValidationResult>(absJsonPath, {
    fallback: { items: [] },
    validator: validateCatalogJson,
    onRecover: ({ reason }) => {
      console.warn(`catalog.json aus .bak-Backup wiederhergestellt (${reason})`);
    },
  });
  return Array.isArray(res.result?.items) ? (res.result.items as CatalogItem[]) : [];
}

/**
 * Liest alle Katalog-Eintraege validiert und mit automatischem `.bak`-Fallback.
 * Unterstuetzt sowohl das versionierte Envelope-Format als auch Legacy-Arrays.
 */
export function readCatalogItemsSync(): CatalogItem[] {
  const { absJsonPath } = getConfig();
  if (!fs.existsSync(absJsonPath) && !fs.existsSync(`${absJsonPath}.bak`)) return [];
  const res = readJsonWithBackupSync<unknown, CatalogValidationResult>(absJsonPath, {
    fallback: { items: [] },
    validator: validateCatalogJson,
    onRecover: ({ reason }) => {
      console.warn(`catalog.json aus .bak-Backup wiederhergestellt (${reason})`);
    },
  });
  return Array.isArray(res.result?.items) ? (res.result.items as CatalogItem[]) : [];
}

function enrichCatalogItemBase(
  item: CatalogItem,
  {
    appFolder,
    installedVersions,
    verifiedUpdateVersions,
    iconIndex,
  }: {
    appFolder: string;
    installedVersions: Record<string, string>;
    verifiedUpdateVersions: VerifiedUpdateVersionMap;
    iconIndex: IconCacheIndex;
  }
): CatalogItem {
  const itemId = typeof item.id === 'string' ? item.id : '';
  const absPath = item.path ? path.resolve(appFolder, item.path) : '';
  const resolvedIcon = item.icon ? path.resolve(appFolder, item.icon) : null;
  const scanMtime = typeof item.scanMtime === 'number' ? item.scanMtime : 0;

  let effectiveArchiveIcon: string | null = null;
  if (item.icon && resolvedIcon) {
    // Zuerst rein lokal im verkleinerten 128x128 Archiv-Icon-Cache nachschlagen (0 NAS-IO!)
    const localArchiveThumb = lookupCachedArchiveIcon({
      itemId,
      relIcon: item.icon,
      scanMtime,
    });
    if (localArchiveThumb) {
      effectiveArchiveIcon = localArchiveThumb;
    } else {
      // Erstmaliges Laden oder geaendertes Icon: Pfad direkt durchreichen und im Hintergrund lokal verkleinert cachen
      effectiveArchiveIcon = resolvedIcon;
      queueArchiveIconWarm({
        itemId,
        relIcon: item.icon,
        absSourcePath: resolvedIcon,
        scanMtime,
      });
    }
  }

  let cachedIconPath: string | null = null;
  if (!effectiveArchiveIcon) {
    const keys = buildPersistentIconIndexKeys({
      id: itemId,
      packageManager: item.packageManager || (item.wingetId ? 'winget' : ''),
      packageId: item.packageId || item.wingetId || '',
      homepage: typeof item.homepage === 'string' ? item.homepage : '',
      webVersionUrl: item.webVersionUrl || '',
      links: Array.isArray(item.links) ? item.links : [],
    });
    const primaryKeys = keys.filter((k) => !k.startsWith('url:'));
    const lookupRes = iconIndex.lookup(primaryKeys.length > 0 ? primaryKeys : keys);
    if ((lookupRes.status === 'hit' || lookupRes.status === 'stale') && lookupRes.filePath) {
      cachedIconPath = lookupRes.filePath;
    }
  }

  const rawSources: Record<string, unknown> =
    item.lastFileSources && typeof item.lastFileSources === 'object' && !Array.isArray(item.lastFileSources)
      ? (item.lastFileSources as Record<string, unknown>)
      : {};
  const resolvedLastFileSources: Record<string, unknown> = {};
  const resolvedLastFiles = (item.lastFiles || []).map((f) => {
    const absFile = path.resolve(appFolder, f);
    if (rawSources[f]) {
      resolvedLastFileSources[absFile] = rawSources[f];
    } else if (rawSources[absFile]) {
      resolvedLastFileSources[absFile] = rawSources[absFile];
    }
    return absFile;
  });

  const resolvedAlternatePaths = Array.isArray(item.alternatePaths)
    ? item.alternatePaths.map((alt) => {
        const altObj = alt && typeof alt === 'object' ? (alt as Record<string, unknown>) : {};
        return {
          ...altObj,
          path: typeof altObj.path === 'string' && altObj.path ? path.resolve(appFolder, altObj.path) : '',
        };
      })
    : [];

  const rawInstalledVersion = itemId ? (installedVersions?.[itemId] ?? null) : null;
  let effectiveInstalledVersion = rawInstalledVersion;
  if (rawInstalledVersion && verifiedUpdateVersions && Object.keys(verifiedUpdateVersions).length > 0) {
    const keys = buildVerifiedVersionKeys({
      id: itemId,
      archiveItemId: itemId,
      name: item.name,
      packageManager: item.packageManager,
      packageId: item.packageId,
      wingetId: item.wingetId,
      providerBindings: item.providerBindings,
    });
    const resolved = resolveEffectiveInstalledVersion({
      reportedVersion: rawInstalledVersion,
      keys,
      verifiedMap: verifiedUpdateVersions,
    });
    if (resolved.fromVerifiedFallback && resolved.version) {
      effectiveInstalledVersion = resolved.version;
    }
  }

  return {
    ...item,
    path: absPath,
    primaryPath: item.primaryPath ? path.resolve(appFolder, item.primaryPath) : absPath,
    alternatePaths: resolvedAlternatePaths,
    icon: effectiveArchiveIcon,
    cachedIconPath,
    screenshots: (item.screenshots || []).map((s) => path.resolve(appFolder, s)),
    lastFiles: resolvedLastFiles,
    lastFileSources: resolvedLastFileSources,
    archiveOffline: Boolean(item.archiveOffline),
    hasMultipleArchiveRoots: Boolean(item.hasMultipleArchiveRoots),
    isInstalled: false,
    validInstallPath: null,
    installedVersion: effectiveInstalledVersion,
  };
}

/**
 * Vollstaendig asynchrone, nicht-blockierende Variante von `loadCatalogWithLiveStatus`
 * fuer IPC-Handler (`load-catalog`) und Scans (`scanInstalledSoftware`).
 */
export async function loadCatalogWithLiveStatusAsync(): Promise<CatalogItem[]> {
  const cfg = getConfig();
  if (!hasConfiguredArchive(cfg)) return [];
  const { appFolder, installedVersions, verifiedUpdateVersions } = cfg;
  const userDataFolder = getUserDataFolder();

  try {
    const [data, localCache] = await Promise.all([
      readCatalogItemsAsync(),
      readLocalEnrichmentCacheAsync(userDataFolder),
    ]);
    if (data.length === 0) return [];
    const iconIndex = createIconCacheIndex({ cacheDir: getIconCacheDir() });

    return await mapWithConcurrency(data, 16, async (rawItem) => {
      const itemId = typeof rawItem.id === 'string' ? rawItem.id : '';
      const item = itemId ? overlayLocalEnrichmentOnCatalogItem(rawItem, localCache.entries[itemId]) : rawItem;
      const enriched = enrichCatalogItemBase(item, { appFolder, installedVersions, verifiedUpdateVersions, iconIndex });
      const allPaths = [...(item.autoPaths || []), ...(item.installPaths || [])];
      for (const p of allPaths) {
        if (await fileExistsAsync(p)) {
          enriched.isInstalled = true;
          enriched.validInstallPath = p;
          break;
        }
      }
      return enriched;
    });
  } catch (e: unknown) {
    console.error('Fehler beim Laden des Katalogs:', e);
    return [];
  }
}

export function loadCatalogWithLiveStatus(): CatalogItem[] {
  const cfg = getConfig();
  if (!hasConfiguredArchive(cfg)) return [];
  const { appFolder, installedVersions, verifiedUpdateVersions } = cfg;
  const userDataFolder = getUserDataFolder();

  try {
    const data = readCatalogItemsSync();
    if (data.length === 0) return [];
    const localCache = readLocalEnrichmentCacheSync(userDataFolder);
    const iconIndex = createIconCacheIndex({ cacheDir: getIconCacheDir() });

    return data.map((rawItem) => {
      const itemId = typeof rawItem.id === 'string' ? rawItem.id : '';
      const item = itemId ? overlayLocalEnrichmentOnCatalogItem(rawItem, localCache.entries[itemId]) : rawItem;
      const enriched = enrichCatalogItemBase(item, { appFolder, installedVersions, verifiedUpdateVersions, iconIndex });
      const allPaths = [...(item.autoPaths || []), ...(item.installPaths || [])];
      for (const p of allPaths) {
        if (fs.existsSync(p)) {
          enriched.isInstalled = true;
          enriched.validInstallPath = p;
          break;
        }
      }
      return enriched;
    });
  } catch (e: unknown) {
    console.error('Fehler beim Laden des Katalogs:', e);
    return [];
  }
}

async function writeCatalogAtomicAsync(catData: readonly CatalogItem[]): Promise<void> {
  const { absJsonPath } = getConfig();
  const payload = wrapCatalogEnvelope(Array.isArray(catData) ? catData : []);
  await writeJsonAtomicAsync(absJsonPath, payload);
}

export function writeCatalogAtomic(catData: readonly CatalogItem[]): void {
  const { absJsonPath } = getConfig();
  const payload = wrapCatalogEnvelope(Array.isArray(catData) ? catData : []);
  writeJsonAtomicSync(absJsonPath, payload);
}

function writeMetaJsonFields(appFolder: string, itemPath: string | undefined, patch: Record<string, unknown>): void {
  if (!itemPath) return;
  const absItemDir = path.resolve(appFolder, itemPath);
  const metaPath = path.join(absItemDir, '_metadata', 'meta.json');
  if (!fs.existsSync(metaPath) && !fs.existsSync(`${metaPath}.bak`)) return;
  try {
    const fallbackDisplayName = formatFolderNameAsDisplayName(path.basename(absItemDir)) || path.basename(absItemDir);
    const readRes = readJsonWithBackupSync<Record<string, unknown>>(metaPath, {
      fallback: { schemaVersion: SCHEMA_VERSIONS.meta, name: fallbackDisplayName },
      validator: (parsed) => validateMetaJson(parsed, fallbackDisplayName),
    });
    const meta = { ...(readRes.data || {}), ...patch, schemaVersion: SCHEMA_VERSIONS.meta };
    writeJsonAtomicSync(metaPath, meta);
  } catch (e: unknown) {
    console.warn(`Konnte meta.json unter ${metaPath} nicht aktualisieren:`, e);
  }
}

/**
 * Speichert eine erkannte Web-Version konsistent in meta.json UND catalog.json.
 */
export function persistWebVersion(itemId: string, webVersion: string | null): boolean {
  const { appFolder } = getConfig();
  const catData = readCatalogItemsSync();
  if (catData.length === 0) return false;

  const item = catData.find((i) => i.id === itemId);
  if (!item) return false;

  item.webVersion = webVersion;
  writeMetaJsonFields(appFolder, item.path, { webVersion });

  writeCatalogAtomic(catData);
  return true;
}

function applyEnrichedMetaToCatalogItem(item: CatalogItem, meta: Record<string, unknown>): void {
  if (typeof meta.detectedName === 'string' && meta.detectedName.trim()) {
    item.detectedName = meta.detectedName.trim();
  } else if (!meta.detectedName) {
    delete item.detectedName;
  }
  if (Array.isArray(meta.matchAliases)) {
    item.matchAliases = normalizeMatchAliases(meta.matchAliases, []);
  }
  if (Array.isArray(meta.providerBindings)) {
    item.providerBindings = meta.providerBindings as ProviderBinding[];
  }
  if (Array.isArray(meta.rejectedBindings)) {
    item.rejectedBindings = meta.rejectedBindings as RejectedProviderBinding[];
  }
  if (Object.hasOwn(meta, 'pinnedProvider')) {
    item.pinnedProvider = typeof meta.pinnedProvider === 'string' && meta.pinnedProvider ? meta.pinnedProvider : null;
  }
  if (Object.hasOwn(meta, 'packageManager') && typeof meta.packageManager === 'string') {
    item.packageManager = meta.packageManager;
  }
  if (Object.hasOwn(meta, 'packageId') && typeof meta.packageId === 'string') {
    item.packageId = meta.packageId;
  }
  if (Object.hasOwn(meta, 'wingetId') && typeof meta.wingetId === 'string') {
    item.wingetId = meta.wingetId;
  }
  if (Object.hasOwn(meta, 'webSourceType') && typeof meta.webSourceType === 'string') {
    item.webSourceType = meta.webSourceType;
  }
  if (Object.hasOwn(meta, 'webVersion') && typeof meta.webVersion === 'string') {
    item.webVersion = meta.webVersion || null;
  }
}

/**
 * Aktualisiert `providerBindings`, `rejectedBindings`, `pinnedProvider`, `detectedName`, `matchAliases`
 * und optional `webVersion` eines Archiv-Eintrags vollstaendig asynchron, atomar und read-only-resilient.
 *
 * - Unsichere Vorschlaege (`suggested`) und Treffer unterhalb der Archiv-Schwelle bleiben strikt im lokalen PC-Cache.
 * - Bei deaktiviertem `autoEnrichArchiveMeta` oder schreibgeschuetztem/offline Archiv faellt der Schreibvorgang
 *   nahtlos auf `%APPDATA%\SoftwareKatalog` zurueck.
 */
export async function updateItemProviderBindings(
  itemId: string,
  {
    incomingBindings = [],
    rejectedBindings = null,
    pinnedProvider = undefined,
    webVersion = undefined,
    source = 'auto-resolver',
    detectedName = null,
    matchAliases = null,
    exactMsiMatch = false,
    writeToArchive = undefined,
  }: UpdateProviderBindingsOptions = {}
): Promise<UpdateProviderBindingsResult> {
  const { appFolder, autoEnrichArchiveMeta } = getConfig();
  const userDataFolder = getUserDataFolder();
  const catData = await readCatalogItemsAsync();
  if (catData.length === 0) return { success: false, error: 'Katalog nicht gefunden.' };
  const item = catData.find((i) => i.id === itemId);
  if (!item) return { success: false, error: 'Archiv-Eintrag nicht gefunden.' };

  const shouldWriteToArchive =
    writeToArchive !== undefined ? Boolean(writeToArchive) : source === 'detail-modal' ? true : autoEnrichArchiveMeta;

  const enrichment: MetaEnrichmentInput = {
    source,
    ...(detectedName ? { detectedName } : {}),
    ...(Array.isArray(matchAliases) && matchAliases.length > 0 ? { matchAliases } : {}),
    providerBindings: incomingBindings,
    ...(rejectedBindings !== null ? { rejectedBindings: rejectedBindings as RejectedBindingLike[] } : {}),
    ...(pinnedProvider !== undefined ? { pinnedProvider } : {}),
    ...(exactMsiMatch ? { exactMsiMatch: true } : {}),
  };

  const absItemDir = item.path ? path.resolve(appFolder, item.path) : '';
  const persistRes = await persistArchiveMetaEnrichmentAsync({
    absItemDir,
    itemId,
    enrichment,
    writeToArchive: shouldWriteToArchive,
    userDataFolder,
    logger: appLog,
  });

  const mergedForCatalog = mergeEnrichedMetaJson(item, enrichment);
  let catalogChanged = mergedForCatalog.changed;
  if (mergedForCatalog.changed) {
    applyEnrichedMetaToCatalogItem(item, mergedForCatalog.meta);
  }
  if (typeof webVersion === 'string' && webVersion.trim()) {
    const cleanWebVer = webVersion.trim();
    if (item.webVersion !== cleanWebVer) {
      item.webVersion = cleanWebVer;
      catalogChanged = true;
    }
    if (shouldWriteToArchive && item.path) {
      await writeMetaJsonFieldsAsync(appFolder, item.path, { webVersion: cleanWebVer });
    }
  }

  if (catalogChanged) {
    try {
      await writeCatalogAtomicAsync(catData);
    } catch (e: unknown) {
      appLog.warn('meta-enrichment', `catalog.json konnte nach Binding-Update nicht geschrieben werden`, {
        meta: { itemId, error: getErrorMessage(e, String(e)) },
      });
    }
  }

  const localCache = await readLocalEnrichmentCacheAsync(userDataFolder);
  const effectiveItem = overlayLocalEnrichmentOnCatalogItem(item, localCache.entries[itemId]);

  void persistRes;
  return {
    success: true,
    providerBindings: effectiveItem.providerBindings || [],
    rejectedBindings: effectiveItem.rejectedBindings || [],
    pinnedProvider: effectiveItem.pinnedProvider || null,
  };
}

/**
 * Pinnt (oder loest) den bevorzugten Update-Provider fuer ein Archiv-Programm (asynchron & read-only-resilient).
 */
export async function setItemPinnedProvider(
  itemId: string,
  providerId: string | null
): Promise<UpdateProviderBindingsResult> {
  const cleanPin = providerId ? normalizeProviderId(providerId) : null;
  return updateItemProviderBindings(itemId, {
    pinnedProvider: cleanPin,
    source: 'detail-modal',
    writeToArchive: true,
  });
}

/**
 * Bestaetigt einen vorgeschlagenen oder automatischen Provider-Treffer (1-Klick-Aktion -> origin: 'manual').
 */
export async function confirmItemProviderBinding(
  itemId: string,
  providerId: string,
  packageId: string
): Promise<UpdateProviderBindingsResult> {
  const cleanPm = normalizeProviderId(providerId);
  const cleanPid = String(packageId || '').trim();
  if (!cleanPm || !cleanPid) {
    return { success: false, error: 'Ungueltige Provider-Angabe.' };
  }

  const { appFolder } = getConfig();
  const userDataFolder = getUserDataFolder();
  const [catData, localCache] = await Promise.all([
    readCatalogItemsAsync(),
    readLocalEnrichmentCacheAsync(userDataFolder),
  ]);
  if (catData.length === 0) return { success: false, error: 'Katalog nicht gefunden.' };
  const item = catData.find((i) => i.id === itemId);
  if (!item) return { success: false, error: 'Archiv-Eintrag nicht gefunden.' };

  const overlaid = overlayLocalEnrichmentOnCatalogItem(item, localCache.entries[itemId]);
  const nextRejected = normalizeRejectedBindings(overlaid.rejectedBindings).filter(
    (r) => !(r.provider === cleanPm && r.packageId.toLowerCase() === cleanPid.toLowerCase())
  );
  const existing = mergeProviderBindings(deriveManualBindingsFromItem(overlaid), overlaid.providerBindings || [], {
    rejectedBindings: nextRejected,
  });
  const prevMatch = existing.find(
    (b) => b.provider === cleanPm && b.packageId.toLowerCase() === cleanPid.toLowerCase()
  );
  const confirmed = normalizeProviderBinding({
    provider: cleanPm,
    packageId: cleanPid,
    latestVersion: prevMatch?.latestVersion || null,
    installedViaThisProvider: Boolean(prevMatch?.installedViaThisProvider),
    confidence: 1,
    origin: 'manual',
    checkedAt: prevMatch?.checkedAt || Date.now(),
  });

  const enrichment: MetaEnrichmentInput = {
    source: 'detail-modal',
    providerBindings: confirmed ? [confirmed] : [],
    rejectedBindings: nextRejected,
    replaceRejectedBindings: true,
    legacyFallback: {
      packageManager: cleanPm,
      packageId: cleanPid,
    },
  };

  const absItemDir = item.path ? path.resolve(appFolder, item.path) : '';
  await persistArchiveMetaEnrichmentAsync({
    absItemDir,
    itemId,
    enrichment,
    writeToArchive: true,
    userDataFolder,
    logger: appLog,
  });

  const mergedForCatalog = mergeEnrichedMetaJson(item, enrichment);
  if (mergedForCatalog.changed) {
    applyEnrichedMetaToCatalogItem(item, mergedForCatalog.meta);
    try {
      await writeCatalogAtomicAsync(catData);
    } catch (e: unknown) {
      appLog.warn('meta-enrichment', 'catalog.json konnte nach Bestaetigung nicht geschrieben werden', {
        meta: { itemId, error: getErrorMessage(e, String(e)) },
      });
    }
  }

  const freshCache = await readLocalEnrichmentCacheAsync(userDataFolder);
  const effectiveItem = overlayLocalEnrichmentOnCatalogItem(item, freshCache.entries[itemId]);
  return {
    success: true,
    providerBindings: effectiveItem.providerBindings || [],
    rejectedBindings: effectiveItem.rejectedBindings || [],
  };
}

/**
 * Entfernt eine Provider-Zuordnung (Vorschlag, automatisch erkannt, aus PC-Scan gelernt oder manuell)
 * dauerhaft aus `meta.json`, lokalem Cache und `catalog.json` und merkt das Paar in `rejectedBindings`,
 * damit Auto-Resolver, Cross-Learning und Laufzeit-Matching es nicht erneut zuordnen.
 */
export async function rejectItemProviderBinding(
  itemId: string,
  providerId: string,
  packageId: string
): Promise<UpdateProviderBindingsResult> {
  const cleanPm = normalizeProviderId(providerId);
  const cleanPid = String(packageId || '').trim();
  if (!cleanPm || !cleanPid) {
    return { success: false, error: 'Ungueltige Provider-Angabe.' };
  }

  const { appFolder } = getConfig();
  const userDataFolder = getUserDataFolder();
  const [catData, localCache] = await Promise.all([
    readCatalogItemsAsync(),
    readLocalEnrichmentCacheAsync(userDataFolder),
  ]);
  if (catData.length === 0) return { success: false, error: 'Katalog nicht gefunden.' };
  const item = catData.find((i) => i.id === itemId);
  if (!item) return { success: false, error: 'Archiv-Eintrag nicht gefunden.' };

  const overlaid = overlayLocalEnrichmentOnCatalogItem(item, localCache.entries[itemId]);
  const nextRejected = normalizeRejectedBindings([
    ...(Array.isArray(overlaid.rejectedBindings) ? overlaid.rejectedBindings : []),
    { provider: cleanPm, packageId: cleanPid, rejectedAt: Date.now() },
  ]);
  const remainingBindings = (Array.isArray(overlaid.providerBindings) ? overlaid.providerBindings : []).filter(
    (b) =>
      !(
        normalizeProviderId(b?.provider) === cleanPm &&
        String(b?.packageId || '')
          .trim()
          .toLowerCase() === cleanPid.toLowerCase()
      )
  );
  const remainingActiveBindings = remainingBindings.filter((b) => b?.origin !== 'suggested');
  const shouldClearPin =
    normalizeProviderId(overlaid.pinnedProvider) === cleanPm &&
    !remainingBindings.some((b) => normalizeProviderId(b.provider) === cleanPm);

  const detectedName = normalizeDetectedName(overlaid.detectedName);
  const detectedDivergesFromName = Boolean(
    detectedName &&
      overlaid.name &&
      normalizeProductNameForMatch(detectedName) !== normalizeProductNameForMatch(overlaid.name)
  );
  const shouldClearDetectedName = detectedDivergesFromName && remainingActiveBindings.length === 0;

  const enrichment: MetaEnrichmentInput = {
    source: 'detail-modal',
    removeBinding: { provider: cleanPm, packageId: cleanPid },
    clearMatchingLegacyBinding: { provider: cleanPm, packageId: cleanPid },
    rejectedBindings: nextRejected,
    replaceRejectedBindings: true,
    ...(shouldClearPin ? { pinnedProvider: null } : {}),
    ...(shouldClearDetectedName ? { clearDetectedName: true, removeMatchAliases: [detectedName] } : {}),
  };

  const absItemDir = item.path ? path.resolve(appFolder, item.path) : '';
  await persistArchiveMetaEnrichmentAsync({
    absItemDir,
    itemId,
    enrichment,
    writeToArchive: true,
    userDataFolder,
    logger: appLog,
  });

  const mergedForCatalog = mergeEnrichedMetaJson(item, enrichment);
  if (mergedForCatalog.changed) {
    applyEnrichedMetaToCatalogItem(item, mergedForCatalog.meta);
    try {
      await writeCatalogAtomicAsync(catData);
    } catch (e: unknown) {
      appLog.warn('meta-enrichment', 'catalog.json konnte nach Ablehnung nicht geschrieben werden', {
        meta: { itemId, error: getErrorMessage(e, String(e)) },
      });
    }
  }

  const freshCache = await readLocalEnrichmentCacheAsync(userDataFolder);
  const effectiveItem = overlayLocalEnrichmentOnCatalogItem(item, freshCache.entries[itemId]);
  return {
    success: true,
    providerBindings: effectiveItem.providerBindings || [],
    rejectedBindings: effectiveItem.rejectedBindings || [],
    pinnedProvider: effectiveItem.pinnedProvider || null,
  };
}

async function writeMetaJsonFieldsAsync(
  appFolder: string,
  itemPath: string,
  patch: Record<string, unknown>
): Promise<void> {
  if (!itemPath) return;
  const absItemDir = path.resolve(appFolder, itemPath);
  const metaPath = path.join(absItemDir, '_metadata', 'meta.json');
  if (!(await fileExistsAsync(metaPath)) && !(await fileExistsAsync(`${metaPath}.bak`))) return;
  try {
    const fallbackDisplayName = formatFolderNameAsDisplayName(path.basename(absItemDir)) || path.basename(absItemDir);
    const readRes = await readJsonWithBackupAsync<Record<string, unknown>>(metaPath, {
      fallback: { schemaVersion: SCHEMA_VERSIONS.meta, name: fallbackDisplayName },
      validator: (parsed) => validateMetaJson(parsed, fallbackDisplayName),
    });
    const meta = { ...(readRes.data || {}), ...patch, schemaVersion: SCHEMA_VERSIONS.meta };
    await writeJsonAtomicAsync(metaPath, meta);
  } catch (e: unknown) {
    appLog.warn('meta-enrichment', `Konnte meta.json unter ${metaPath} nicht aktualisieren`, {
      meta: { error: getErrorMessage(e, String(e)) },
    });
  }
}

/**
 * Nicht-blockierende, asynchrone Variante von Stufe C (Cross-Learning):
 * Schreibt sicher verifizierte Bindings, `detectedName` und `matchAliases`
 * ueber `persistArchiveMetaEnrichmentAsync` (mit No-Op-Erkennung und Read-Only-/Offline-Fallback
 * auf `%APPDATA%\SoftwareKatalog`), sodass der Main-Event-Loop niemals blockiert.
 */
export async function crossLearnArchiveBindingsAsync(
  installedPrograms: readonly InstalledApp[] = []
): Promise<{ learnedCount: number }> {
  const { appFolder, autoEnrichArchiveMeta } = getConfig();
  const userDataFolder = getUserDataFolder();
  if (!Array.isArray(installedPrograms) || installedPrograms.length === 0) {
    return { learnedCount: 0 };
  }

  const [catData, localCache] = await Promise.all([
    readCatalogItemsAsync(),
    readLocalEnrichmentCacheAsync(userDataFolder),
  ]);
  if (catData.length === 0) {
    return { learnedCount: 0 };
  }

  const byId = new Map<string, CatalogItem>();
  for (const item of catData) {
    if (typeof item.id === 'string' && item.id) {
      byId.set(item.id, item);
    }
  }
  let learnedCount = 0;
  const pendingEnrichments: Array<{ itemId: string; absItemDir: string; enrichment: MetaEnrichmentInput }> = [];
  const now = Date.now();

  for (const prog of installedPrograms) {
    const archiveId = prog?.archiveItemId;
    if (!archiveId) continue;
    const item = byId.get(archiveId);
    if (!item) continue;
    const effectiveItem = overlayLocalEnrichmentOnCatalogItem(item, localCache.entries[archiveId]);
    const rejected = normalizeRejectedBindings(effectiveItem.rejectedBindings);

    const rawInstalledBindings: Array<Partial<ProviderBinding>> = Array.isArray(prog.providerBindings)
      ? prog.providerBindings
      : prog.packageManager && prog.packageId
        ? [
            {
              provider: prog.packageManager,
              packageId: prog.packageId,
              latestVersion: prog.availableVersion || null,
              installedViaThisProvider: true,
              confidence: 1,
              origin: 'installed',
              checkedAt: now,
            },
          ]
        : [];

    const prevBindings = mergeProviderBindings(
      deriveManualBindingsFromItem(effectiveItem),
      effectiveItem.providerBindings || [],
      {
        rejectedBindings: rejected,
      }
    );
    const manualByProvider = new Map<string, string>();
    for (const b of prevBindings) {
      if (b.origin === 'manual') {
        manualByProvider.set(b.provider, b.packageId.toLowerCase());
      }
    }

    const verifiable: ProviderBinding[] = [];
    for (const b of rawInstalledBindings) {
      const pm = normalizeProviderId(b?.provider);
      const pid = String(b?.packageId || '').trim();
      if (!pm || !pid || pm === 'archive' || pm === 'registry' || pm === 'msi') continue;
      if (isBindingRejected(pm, pid, rejected)) continue;
      if (manualByProvider.has(pm) && manualByProvider.get(pm) !== pid.toLowerCase()) {
        continue;
      }
      const normalized = normalizeProviderBinding({
        provider: pm,
        packageId: pid,
        latestVersion: b?.latestVersion || null,
        installedViaThisProvider: true,
        confidence: 1,
        origin: 'installed',
        checkedAt: b?.checkedAt || now,
      });
      if (normalized) verifiable.push(normalized);
    }

    const detectedName = normalizeDetectedName(prog.name);
    if (verifiable.length === 0 && !detectedName) continue;

    const enrichment: MetaEnrichmentInput = {
      source: 'cross-learn',
      ...(detectedName ? { detectedName, matchAliases: [detectedName] } : {}),
      providerBindings: verifiable,
    };

    const merged = mergeEnrichedMetaJson(item, enrichment);
    if (!merged.changed) continue;

    applyEnrichedMetaToCatalogItem(item, merged.meta);
    if (item.path) {
      pendingEnrichments.push({
        itemId: archiveId,
        absItemDir: path.resolve(appFolder, item.path),
        enrichment,
      });
    }
    learnedCount++;
  }

  if (pendingEnrichments.length > 0) {
    await mapWithConcurrency(pendingEnrichments, 4, async ({ itemId, absItemDir, enrichment }) => {
      await persistArchiveMetaEnrichmentAsync({
        absItemDir,
        itemId,
        enrichment,
        writeToArchive: autoEnrichArchiveMeta,
        userDataFolder,
        logger: appLog,
      });
    });
  }

  if (learnedCount > 0) {
    try {
      await writeCatalogAtomicAsync(catData);
    } catch (e: unknown) {
      appLog.warn('meta-enrichment', 'Cross-Learning konnte catalog.json nicht schreiben', {
        meta: { error: getErrorMessage(e, String(e)) },
      });
    }
  }
  return { learnedCount };
}

export async function saveMetaJson(targetPath: string, data: unknown): Promise<SimpleServiceResult> {
  try {
    const resolvedTarget = path.normalize(targetPath);
    if (!isInsideTargetDir(resolvedTarget)) {
      throw new Error('Sicherheitsverletzung: Speicherpfad liegt außerhalb des Software-Verzeichnisses.');
    }

    const { appFolder } = getConfig();
    const userDataFolder = getUserDataFolder();
    const metaDir = path.join(resolvedTarget, '_metadata');
    await fsp.mkdir(metaDir, { recursive: true });

    const metaFile = path.join(metaDir, 'meta.json');
    const incomingObj =
      data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {};

    const fallbackDisplayName =
      formatFolderNameAsDisplayName(path.basename(resolvedTarget)) || path.basename(resolvedTarget);

    let existingMeta: Record<string, unknown> = {};
    if ((await fileExistsAsync(metaFile)) || (await fileExistsAsync(`${metaFile}.bak`))) {
      const existingRes = await readJsonWithBackupAsync<Record<string, unknown>>(metaFile, {
        fallback: {},
        validator: (parsed) => validateMetaJson(parsed, fallbackDisplayName),
      });
      if (existingRes.data && typeof existingRes.data === 'object' && !Array.isArray(existingRes.data)) {
        existingMeta = existingRes.data;
      }
    }

    const [catData, localCache] = await Promise.all([
      readCatalogItemsAsync(),
      readLocalEnrichmentCacheAsync(userDataFolder),
    ]);
    const matchedItem = catData.find(
      (i) => i.path && path.normalize(path.resolve(appFolder, i.path)) === resolvedTarget
    );
    const itemId = matchedItem?.id || Buffer.from(path.relative(appFolder, resolvedTarget)).toString('base64url');
    const localEntry = itemId ? localCache.entries[itemId] : undefined;

    const reconciled = reconcileEditedMetaJson(existingMeta, incomingObj, { localEntry });
    const validated = validateMetaJson(reconciled.meta, fallbackDisplayName);
    await writeJsonAtomicAsync(metaFile, { ...validated.data, schemaVersion: SCHEMA_VERSIONS.meta });

    if (reconciled.localSync.hasChanges && itemId) {
      await syncLocalEnrichmentAfterEditAsync(userDataFolder, itemId, reconciled.localSync, { logger: appLog });
    }

    // Einzelordner-Rescan haelt catalog.json (inkl. scanMtime) sofort synchron
    const res = await scanSingleFolder(resolvedTarget);
    if (!res.success) {
      throw new Error(res.error || 'Katalog konnte nicht aktualisiert werden.');
    }
    return { success: true };
  } catch (e: unknown) {
    console.error('Fehler beim Speichern der meta.json:', e);
    return { success: false, error: getErrorMessage(e) };
  }
}

export async function createSoftwareEntry(targetDir: string): Promise<SimpleServiceResult> {
  if (!hasConfiguredArchive(getConfig())) {
    return {
      success: false,
      error: t('toasts.noArchiveConfigured'),
    };
  }
  if (!isInsideTargetDir(targetDir)) {
    return {
      success: false,
      error: 'Sicherheitsverletzung: Ordner liegt außerhalb des konfigurierten Software-Verzeichnisses.',
    };
  }

  const metaDir = path.join(targetDir, '_metadata');
  const metaFile = path.join(metaDir, 'meta.json');
  const rawFolderName = path.basename(targetDir);
  const displayName = formatFolderNameAsDisplayName(rawFolderName) || rawFolderName;
  const hadExistingMeta = fs.existsSync(metaFile) || fs.existsSync(`${metaFile}.bak`);

  try {
    if (!fs.existsSync(metaDir)) fs.mkdirSync(metaDir, { recursive: true });
    if (!hadExistingMeta) {
      const template = {
        schemaVersion: SCHEMA_VERSIONS.meta,
        name: displayName,
        softwareType: 'default',
        category: '',
        hiddenCategory: '',
        tags: [],
        formats: [],
        os: ['Windows 10', 'Windows 11'],
        description: '',
        installPaths: [],
        autoPaths: [],
        installMode: 'interactive',
        silentArgs: '',
        innoInfFile: '',
        webSourceType: 'none',
        links: {},
      };
      writeJsonAtomicSync(metaFile, template, { createBackup: false });
    }

    await scanSingleFolder(targetDir);
    return { success: true, path: targetDir, hadExistingMeta, displayName };
  } catch (e: unknown) {
    return { success: false, error: getErrorMessage(e) };
  }
}

export async function addMediaFiles(targetPath: string, filePaths: readonly string[]): Promise<SimpleServiceResult> {
  try {
    if (!isInsideTargetDir(targetPath)) {
      throw new Error('Zielpfad liegt außerhalb des Software-Verzeichnisses.');
    }
    const metaDir = path.join(targetPath, '_metadata');
    if (!fs.existsSync(metaDir)) fs.mkdirSync(metaDir, { recursive: true });

    for (const file of filePaths) {
      await fs.promises.copyFile(file, path.join(metaDir, path.basename(file)));
    }
    await scanSingleFolder(targetPath);
    return { success: true };
  } catch (e: unknown) {
    return { success: false, error: getErrorMessage(e) };
  }
}

export async function addIconFile(targetPath: string, filePath: string): Promise<SimpleServiceResult> {
  try {
    if (!isInsideTargetDir(targetPath)) {
      throw new Error('Zielpfad liegt außerhalb des Software-Verzeichnisses.');
    }
    const metaDir = path.join(targetPath, '_metadata');
    if (!fs.existsSync(metaDir)) fs.mkdirSync(metaDir, { recursive: true });

    const existing = await fs.promises.readdir(metaDir);
    for (const f of existing) {
      if (f.toLowerCase().startsWith('icon.')) {
        await fs.promises.unlink(path.join(metaDir, f));
      }
    }

    const ext = path.extname(filePath);
    await fs.promises.copyFile(filePath, path.join(metaDir, `icon${ext}`));
    invalidateArchiveIcon(targetPath);
    await scanSingleFolder(targetPath);
    return { success: true };
  } catch (e: unknown) {
    return { success: false, error: getErrorMessage(e) };
  }
}

export async function deleteMediaFile(targetPath: string, mediaFilePath: string): Promise<SimpleServiceResult> {
  try {
    const metaDir = path.normalize(path.join(targetPath, '_metadata')) + path.sep;
    const normalizedFile = path.normalize(mediaFilePath);
    if (!isInsideTargetDir(targetPath) || !normalizedFile.startsWith(metaDir)) {
      throw new Error('Ungültiger Dateipfad.');
    }
    if (fs.existsSync(normalizedFile)) {
      await fs.promises.unlink(normalizedFile);
    }
    await scanSingleFolder(targetPath);
    return { success: true };
  } catch (e: unknown) {
    return { success: false, error: getErrorMessage(e) };
  }
}

export async function resetAllPaths(type: 'auto' | 'manual' | string): Promise<SimpleServiceResult> {
  try {
    const cfg = getConfig();
    if (!hasConfiguredArchive(cfg)) {
      return { success: false, error: t('toasts.noArchiveConfigured') };
    }
    const { appFolder } = cfg;
    const catData = readCatalogItemsSync();
    if (catData.length === 0) return { success: false, error: 'Katalog nicht gefunden.' };
    let modified = 0;

    for (const item of catData) {
      const absItemDir = item.path ? path.resolve(appFolder, item.path) : '';
      const metaPath = absItemDir ? path.join(absItemDir, '_metadata', 'meta.json') : '';
      if (metaPath && (fs.existsSync(metaPath) || fs.existsSync(`${metaPath}.bak`))) {
        const readRes = readJsonWithBackupSync<Record<string, unknown>>(metaPath, {
          fallback: { schemaVersion: SCHEMA_VERSIONS.meta, name: item.name || path.basename(absItemDir) },
          validator: (parsed) => validateMetaJson(parsed, item.name || path.basename(absItemDir)),
        });
        const meta: Record<string, unknown> = { ...(readRes.data || {}), schemaVersion: SCHEMA_VERSIONS.meta };
        if (type === 'auto') {
          meta.autoPaths = [];
          item.autoPaths = [];
        } else if (type === 'manual') {
          meta.installPaths = [];
          item.installPaths = [];
        }
        writeJsonAtomicSync(metaPath, meta);
        modified++;
      }
    }

    writeCatalogAtomic(catData);
    return { success: true, count: modified };
  } catch (e: unknown) {
    return { success: false, error: getErrorMessage(e) };
  }
}

export async function createBackup(): Promise<SimpleServiceResult> {
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: 'Backup speichern',
    defaultPath: 'SoftwareKatalog_Backup.json',
    filters: [{ name: 'JSON Backup', extensions: ['json'] }],
  });
  if (canceled || !filePath) return { success: false, canceled: true };

  try {
    const cfg: Record<string, unknown> = { ...getConfig() };
    delete cfg.appFolder;
    delete cfg.dataDir;
    delete cfg.statePath;
    delete cfg.absTargetPath;
    delete cfg.primaryAbsTargetPath;
    delete cfg.absArchivePaths;
    delete cfg.archiveRootsStatus;
    delete cfg.absJsonPath;
    delete cfg.absScriptPath;
    fs.writeFileSync(filePath, JSON.stringify(cfg, null, 2), 'utf-8');
    return { success: true };
  } catch (e: unknown) {
    return { success: false, error: getErrorMessage(e) };
  }
}

export async function restoreBackup(): Promise<SimpleServiceResult> {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Backup wiederherstellen',
    filters: [{ name: 'JSON Backup', extensions: ['json'] }],
  });
  if (canceled || filePaths.length === 0) return { success: false, canceled: true };

  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePaths[0], 'utf-8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { success: false, error: 'Ungueltige Backup-Datei.' };
    }
    saveConfig(parsed as Record<string, unknown>);
    return { success: true };
  } catch (e: unknown) {
    return { success: false, error: getErrorMessage(e) };
  }
}
