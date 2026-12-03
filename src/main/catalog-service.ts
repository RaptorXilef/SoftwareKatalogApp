import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { dialog } from 'electron';
import { buildPersistentIconIndexKeys, createIconCacheIndex, type IconCacheIndex } from '../shared/icon-cache-store.ts';
import type { CatalogItem, InstalledApp, ProviderBinding, RejectedProviderBinding } from '../shared/ipc-contract.ts';
import {
  deriveManualBindingsFromItem,
  isBindingRejected,
  mergeProviderBindings,
  normalizeProviderBinding,
  normalizeRejectedBindings,
  type ProviderBindingLike,
} from '../shared/multi-provider-logic.ts';
import { normalizeProviderId } from '../shared/provider-lifecycle-logic.ts';
import {
  type CatalogValidationResult,
  SCHEMA_VERSIONS,
  validateCatalogJson,
  validateMetaJson,
  wrapCatalogEnvelope,
} from '../shared/schema-validator.ts';
import { invalidateArchiveIcon, lookupCachedArchiveIcon, queueArchiveIconWarm } from './archive-icon-cache.ts';
import { getConfig, getIconCacheDir, isInsideTargetDir, saveConfig } from './config.ts';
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
    iconIndex,
  }: {
    appFolder: string;
    installedVersions: Record<string, string>;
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
    installedVersion: itemId ? (installedVersions?.[itemId] ?? null) : null,
  };
}

/**
 * Vollstaendig asynchrone, nicht-blockierende Variante von `loadCatalogWithLiveStatus`
 * fuer IPC-Handler (`load-catalog`) und Scans (`scanInstalledSoftware`).
 */
export async function loadCatalogWithLiveStatusAsync(): Promise<CatalogItem[]> {
  const { appFolder, installedVersions } = getConfig();

  try {
    const data = await readCatalogItemsAsync();
    if (data.length === 0) return [];
    const iconIndex = createIconCacheIndex({ cacheDir: getIconCacheDir() });

    return await mapWithConcurrency(data, 16, async (item) => {
      const enriched = enrichCatalogItemBase(item, { appFolder, installedVersions, iconIndex });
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
  const { appFolder, installedVersions } = getConfig();

  try {
    const data = readCatalogItemsSync();
    if (data.length === 0) return [];
    const iconIndex = createIconCacheIndex({ cacheDir: getIconCacheDir() });

    return data.map((item) => {
      const enriched = enrichCatalogItemBase(item, { appFolder, installedVersions, iconIndex });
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
    const readRes = readJsonWithBackupSync<Record<string, unknown>>(metaPath, {
      fallback: { schemaVersion: SCHEMA_VERSIONS.meta, name: path.basename(absItemDir) },
      validator: (parsed) => validateMetaJson(parsed, path.basename(absItemDir)),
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

/**
 * Aktualisiert `providerBindings`, `rejectedBindings`, `pinnedProvider` und optional `webVersion`
 * eines Archiv-Eintrags atomar in `catalog.json` und `_metadata/meta.json`.
 */
export function updateItemProviderBindings(
  itemId: string,
  {
    incomingBindings = [],
    rejectedBindings = null,
    pinnedProvider = undefined,
    webVersion = undefined,
  }: UpdateProviderBindingsOptions = {}
): UpdateProviderBindingsResult {
  const { appFolder } = getConfig();
  const catData = readCatalogItemsSync();
  if (catData.length === 0) return { success: false, error: 'Katalog nicht gefunden.' };
  const item = catData.find((i) => i.id === itemId);
  if (!item) return { success: false, error: 'Archiv-Eintrag nicht gefunden.' };

  const nextRejected =
    rejectedBindings !== null
      ? normalizeRejectedBindings(rejectedBindings)
      : normalizeRejectedBindings(item.rejectedBindings);
  const existingBase = mergeProviderBindings(deriveManualBindingsFromItem(item), item.providerBindings || [], {
    rejectedBindings: nextRejected,
  });
  const nextBindings = mergeProviderBindings(existingBase, incomingBindings, {
    rejectedBindings: nextRejected,
  });

  item.providerBindings = nextBindings;
  item.rejectedBindings = nextRejected;
  if (pinnedProvider !== undefined) {
    item.pinnedProvider = pinnedProvider ? normalizeProviderId(pinnedProvider) : null;
  }
  if (typeof webVersion === 'string' && webVersion.trim()) {
    item.webVersion = webVersion.trim();
  }

  writeMetaJsonFields(appFolder, item.path, {
    providerBindings: item.providerBindings,
    rejectedBindings: item.rejectedBindings,
    ...(pinnedProvider !== undefined ? { pinnedProvider: item.pinnedProvider } : {}),
    ...(typeof webVersion === 'string' && webVersion.trim() ? { webVersion: item.webVersion } : {}),
  });
  writeCatalogAtomic(catData);
  return {
    success: true,
    providerBindings: item.providerBindings,
    rejectedBindings: item.rejectedBindings,
    pinnedProvider: item.pinnedProvider || null,
  };
}

/**
 * Pinnt (oder loest) den bevorzugten Update-Provider fuer ein Archiv-Programm.
 */
export function setItemPinnedProvider(itemId: string, providerId: string | null): UpdateProviderBindingsResult {
  const cleanPin = providerId ? normalizeProviderId(providerId) : null;
  return updateItemProviderBindings(itemId, { pinnedProvider: cleanPin });
}

/**
 * Bestaetigt einen vorgeschlagenen oder automatischen Provider-Treffer (1-Klick-Aktion -> origin: 'manual').
 */
export function confirmItemProviderBinding(
  itemId: string,
  providerId: string,
  packageId: string
): UpdateProviderBindingsResult {
  const cleanPm = normalizeProviderId(providerId);
  const cleanPid = String(packageId || '').trim();
  if (!cleanPm || !cleanPid) {
    return { success: false, error: 'Ungueltige Provider-Angabe.' };
  }

  const { appFolder } = getConfig();
  const catData = readCatalogItemsSync();
  if (catData.length === 0) return { success: false, error: 'Katalog nicht gefunden.' };
  const item = catData.find((i) => i.id === itemId);
  if (!item) return { success: false, error: 'Archiv-Eintrag nicht gefunden.' };

  const nextRejected = normalizeRejectedBindings(item.rejectedBindings).filter(
    (r) => !(r.provider === cleanPm && r.packageId.toLowerCase() === cleanPid.toLowerCase())
  );
  const existing = mergeProviderBindings(deriveManualBindingsFromItem(item), item.providerBindings || [], {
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
  const nextBindings = mergeProviderBindings(existing, confirmed ? [confirmed] : [], {
    rejectedBindings: nextRejected,
  });

  item.providerBindings = nextBindings;
  item.rejectedBindings = nextRejected;
  // Legacy-Felder synchron halten, falls noch kein manuelles Hauptmapping existierte
  if (!item.packageId && !item.wingetId) {
    item.packageManager = cleanPm;
    item.packageId = cleanPid;
    if (cleanPm === 'winget') {
      item.wingetId = cleanPid;
      item.webSourceType = 'winget';
    } else if (!item.webSourceType || item.webSourceType === 'none') {
      item.webSourceType = 'provider';
    }
  }

  writeMetaJsonFields(appFolder, item.path, {
    providerBindings: item.providerBindings,
    rejectedBindings: item.rejectedBindings,
    packageManager: item.packageManager || '',
    packageId: item.packageId || '',
    wingetId: item.wingetId || '',
    webSourceType: item.webSourceType || 'none',
  });
  writeCatalogAtomic(catData);
  return { success: true, providerBindings: item.providerBindings, rejectedBindings: item.rejectedBindings };
}

/**
 * Lehnt einen Provider-Vorschlag dauerhaft ab (`rejectedBindings`), sodass der Auto-Resolver ihn nicht mehr vorschlaegt.
 */
export function rejectItemProviderBinding(
  itemId: string,
  providerId: string,
  packageId: string
): UpdateProviderBindingsResult {
  const cleanPm = normalizeProviderId(providerId);
  const cleanPid = String(packageId || '').trim();
  if (!cleanPm || !cleanPid) {
    return { success: false, error: 'Ungueltige Provider-Angabe.' };
  }

  const { appFolder } = getConfig();
  const catData = readCatalogItemsSync();
  if (catData.length === 0) return { success: false, error: 'Katalog nicht gefunden.' };
  const item = catData.find((i) => i.id === itemId);
  if (!item) return { success: false, error: 'Archiv-Eintrag nicht gefunden.' };

  const nextRejected = normalizeRejectedBindings([
    ...(Array.isArray(item.rejectedBindings) ? item.rejectedBindings : []),
    { provider: cleanPm, packageId: cleanPid, rejectedAt: Date.now() },
  ]);
  const nextBindings = (Array.isArray(item.providerBindings) ? item.providerBindings : []).filter(
    (b) =>
      !(
        normalizeProviderId(b?.provider) === cleanPm &&
        String(b?.packageId || '')
          .trim()
          .toLowerCase() === cleanPid.toLowerCase() &&
        b?.origin !== 'manual'
      )
  );

  item.providerBindings = nextBindings;
  item.rejectedBindings = nextRejected;
  if (normalizeProviderId(item.pinnedProvider) === cleanPm && !nextBindings.some((b) => b.provider === cleanPm)) {
    item.pinnedProvider = null;
  }

  writeMetaJsonFields(appFolder, item.path, {
    providerBindings: item.providerBindings,
    rejectedBindings: item.rejectedBindings,
    pinnedProvider: item.pinnedProvider || null,
  });
  writeCatalogAtomic(catData);
  return { success: true, providerBindings: item.providerBindings, rejectedBindings: item.rejectedBindings };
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
    const readRes = await readJsonWithBackupAsync<Record<string, unknown>>(metaPath, {
      fallback: { schemaVersion: SCHEMA_VERSIONS.meta, name: path.basename(absItemDir) },
      validator: (parsed) => validateMetaJson(parsed, path.basename(absItemDir)),
    });
    const meta = { ...(readRes.data || {}), ...patch, schemaVersion: SCHEMA_VERSIONS.meta };
    await writeJsonAtomicAsync(metaPath, meta);
  } catch (e: unknown) {
    console.warn(`Konnte meta.json unter ${metaPath} nicht aktualisieren:`, e);
  }
}

/**
 * Nicht-blockierende, asynchrone Variante von Stufe C (Cross-Learning):
 * Schreibt geaenderte `_metadata/meta.json`-Dateien (auch auf SMB/NAS) und `catalog.json`
 * ueber `writeJsonAtomicAsync`, sodass der Main-Event-Loop waehrend PC-Scans niemals einfriert.
 */
export async function crossLearnArchiveBindingsAsync(
  installedPrograms: readonly InstalledApp[] = []
): Promise<{ learnedCount: number }> {
  const { appFolder } = getConfig();
  if (!Array.isArray(installedPrograms) || installedPrograms.length === 0) {
    return { learnedCount: 0 };
  }

  const catData = await readCatalogItemsAsync();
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
  const pendingMetaWrites: Array<{ itemPath: string; patch: Record<string, unknown> }> = [];
  const now = Date.now();

  for (const prog of installedPrograms) {
    const archiveId = prog?.archiveItemId;
    if (!archiveId) continue;
    const item = byId.get(archiveId);
    if (!item) continue;
    const rejected = normalizeRejectedBindings(item.rejectedBindings);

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

    const prevBindings = mergeProviderBindings(deriveManualBindingsFromItem(item), item.providerBindings || [], {
      rejectedBindings: rejected,
    });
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

    if (verifiable.length === 0) continue;

    const nextBindings = mergeProviderBindings(prevBindings, verifiable, { rejectedBindings: rejected });

    if (JSON.stringify(prevBindings) !== JSON.stringify(nextBindings)) {
      item.providerBindings = nextBindings;
      item.rejectedBindings = rejected;
      if (item.path) {
        pendingMetaWrites.push({
          itemPath: item.path,
          patch: {
            providerBindings: nextBindings,
            rejectedBindings: rejected,
          },
        });
      }
      learnedCount++;
    }
  }

  if (pendingMetaWrites.length > 0) {
    await mapWithConcurrency(pendingMetaWrites, 4, async ({ itemPath, patch }) => {
      await writeMetaJsonFieldsAsync(appFolder, itemPath, patch);
    });
  }

  if (learnedCount > 0) {
    try {
      await writeCatalogAtomicAsync(catData);
    } catch (e: unknown) {
      console.warn('Cross-Learning konnte catalog.json nicht schreiben:', getErrorMessage(e, String(e)));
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

    const metaDir = path.join(resolvedTarget, '_metadata');
    if (!fs.existsSync(metaDir)) fs.mkdirSync(metaDir, { recursive: true });

    const metaFile = path.join(metaDir, 'meta.json');
    const validated = validateMetaJson(data, path.basename(resolvedTarget));
    writeJsonAtomicSync(metaFile, { ...validated.data, schemaVersion: SCHEMA_VERSIONS.meta });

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
  if (!isInsideTargetDir(targetDir)) {
    return {
      success: false,
      error: 'Sicherheitsverletzung: Ordner liegt außerhalb des konfigurierten Software-Verzeichnisses.',
    };
  }

  const metaDir = path.join(targetDir, '_metadata');
  const metaFile = path.join(metaDir, 'meta.json');

  try {
    if (!fs.existsSync(metaDir)) fs.mkdirSync(metaDir, { recursive: true });
    if (!fs.existsSync(metaFile)) {
      const template = {
        schemaVersion: SCHEMA_VERSIONS.meta,
        name: path.basename(targetDir),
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
    return { success: true, path: targetDir };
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
    const { appFolder } = getConfig();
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
