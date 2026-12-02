import fs from 'node:fs';
import path from 'node:path';
import { dialog } from 'electron';
import { buildPersistentIconIndexKeys, createIconCacheIndex } from '../shared/icon-cache-store.js';
import {
  deriveManualBindingsFromItem,
  isBindingRejected,
  mergeProviderBindings,
  normalizeProviderBinding,
  normalizeRejectedBindings,
} from '../shared/multi-provider-logic.js';
import { normalizeProviderId } from '../shared/provider-lifecycle-logic.js';
import { invalidateArchiveIcon, lookupCachedArchiveIcon, queueArchiveIconWarm } from './archive-icon-cache.js';
import { getConfig, getIconCacheDir, isInsideTargetDir, saveConfig } from './config.js';
import { scanSingleFolder } from './scanner-bridge.js';

export function loadCatalogWithLiveStatus() {
  const { absJsonPath, appFolder, installedVersions } = getConfig();
  if (!fs.existsSync(absJsonPath)) return [];

  try {
    const data = JSON.parse(fs.readFileSync(absJsonPath, 'utf-8'));
    const iconIndex = createIconCacheIndex({ cacheDir: getIconCacheDir() });

    return data.map((item) => {
      const absPath = item.path ? path.resolve(appFolder, item.path) : '';
      const resolvedIcon = item.icon ? path.resolve(appFolder, item.icon) : null;

      let effectiveArchiveIcon = null;
      if (item.icon && resolvedIcon) {
        // Zuerst rein lokal im verkleinerten 128x128 Archiv-Icon-Cache nachschlagen (0 NAS-IO!)
        const localArchiveThumb = lookupCachedArchiveIcon({
          itemId: item.id,
          relIcon: item.icon,
          scanMtime: item.scanMtime || 0,
        });
        if (localArchiveThumb) {
          effectiveArchiveIcon = localArchiveThumb;
        } else {
          // Erstmaliges Laden oder geaendertes Icon: Pfad direkt durchreichen und im Hintergrund lokal verkleinert cachen
          effectiveArchiveIcon = resolvedIcon;
          queueArchiveIconWarm({
            itemId: item.id,
            relIcon: item.icon,
            absSourcePath: resolvedIcon,
            scanMtime: item.scanMtime || 0,
          });
        }
      }

      let cachedIconPath = null;
      if (!effectiveArchiveIcon) {
        const keys = buildPersistentIconIndexKeys({
          id: item.id || '',
          packageManager: item.packageManager || (item.wingetId ? 'winget' : ''),
          packageId: item.packageId || item.wingetId || '',
          homepage: item.homepage || '',
          webVersionUrl: item.webVersionUrl || '',
          links: Array.isArray(item.links) ? item.links : [],
        });
        const primaryKeys = keys.filter((k) => !k.startsWith('url:'));
        const lookupRes = iconIndex.lookup(primaryKeys.length > 0 ? primaryKeys : keys);
        if ((lookupRes.status === 'hit' || lookupRes.status === 'stale') && lookupRes.filePath) {
          cachedIconPath = lookupRes.filePath;
        }
      }

      const rawSources = item.lastFileSources && typeof item.lastFileSources === 'object' ? item.lastFileSources : {};
      /** @type {Record<string, any>} */
      const resolvedLastFileSources = {};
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
        ? item.alternatePaths.map((alt) => ({
            ...alt,
            path: alt?.path ? path.resolve(appFolder, alt.path) : '',
          }))
        : [];

      const enriched = {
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
        installedVersion: installedVersions?.[item.id] ?? null,
      };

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
  } catch (e) {
    console.error('Fehler beim Laden des Katalogs:', e);
    return [];
  }
}

export function writeCatalogAtomic(catData) {
  const { absJsonPath } = getConfig();
  const tmpFile = `${absJsonPath}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(catData, null, 2), 'utf-8');
  fs.renameSync(tmpFile, absJsonPath);
}

/**
 * Speichert eine erkannte Web-Version konsistent in meta.json UND catalog.json.
 */
export function persistWebVersion(itemId, webVersion) {
  const { absJsonPath, appFolder } = getConfig();
  if (!fs.existsSync(absJsonPath)) return false;

  const catData = JSON.parse(fs.readFileSync(absJsonPath, 'utf-8'));
  const item = catData.find((i) => i.id === itemId);
  if (!item) return false;

  item.webVersion = webVersion;
  const absItemDir = item.path ? path.resolve(appFolder, item.path) : '';
  const metaPath = absItemDir ? path.join(absItemDir, '_metadata', 'meta.json') : '';
  if (metaPath && fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      meta.webVersion = webVersion;
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf-8');
    } catch (e) {
      console.warn(`Konnte meta.json für ${item.name} nicht aktualisieren:`, e);
    }
  }

  writeCatalogAtomic(catData);
  return true;
}

function writeMetaJsonFields(appFolder, itemPath, patch) {
  if (!itemPath) return;
  const absItemDir = path.resolve(appFolder, itemPath);
  const metaPath = path.join(absItemDir, '_metadata', 'meta.json');
  if (!fs.existsSync(metaPath)) return;
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    Object.assign(meta, patch);
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf-8');
  } catch (e) {
    console.warn(`Konnte meta.json unter ${metaPath} nicht aktualisieren:`, e);
  }
}

/**
 * Aktualisiert `providerBindings`, `rejectedBindings`, `pinnedProvider` und optional `webVersion`
 * eines Archiv-Eintrags atomar in `catalog.json` und `_metadata/meta.json`.
 */
export function updateItemProviderBindings(
  itemId,
  { incomingBindings = [], rejectedBindings = null, pinnedProvider = undefined, webVersion = undefined } = {}
) {
  const { absJsonPath, appFolder } = getConfig();
  if (!fs.existsSync(absJsonPath)) return { success: false, error: 'Katalog nicht gefunden.' };

  const catData = JSON.parse(fs.readFileSync(absJsonPath, 'utf-8'));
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
export function setItemPinnedProvider(itemId, providerId) {
  const cleanPin = providerId ? normalizeProviderId(providerId) : null;
  return updateItemProviderBindings(itemId, { pinnedProvider: cleanPin });
}

/**
 * Bestaetigt einen vorgeschlagenen oder automatischen Provider-Treffer (1-Klick-Aktion -> origin: 'manual').
 */
export function confirmItemProviderBinding(itemId, providerId, packageId) {
  const cleanPm = normalizeProviderId(providerId);
  const cleanPid = String(packageId || '').trim();
  if (!cleanPm || !cleanPid) {
    return { success: false, error: 'Ungueltige Provider-Angabe.' };
  }

  const { absJsonPath, appFolder } = getConfig();
  if (!fs.existsSync(absJsonPath)) return { success: false, error: 'Katalog nicht gefunden.' };
  const catData = JSON.parse(fs.readFileSync(absJsonPath, 'utf-8'));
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
export function rejectItemProviderBinding(itemId, providerId, packageId) {
  const cleanPm = normalizeProviderId(providerId);
  const cleanPid = String(packageId || '').trim();
  if (!cleanPm || !cleanPid) {
    return { success: false, error: 'Ungueltige Provider-Angabe.' };
  }

  const { absJsonPath, appFolder } = getConfig();
  if (!fs.existsSync(absJsonPath)) return { success: false, error: 'Katalog nicht gefunden.' };
  const catData = JSON.parse(fs.readFileSync(absJsonPath, 'utf-8'));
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

/**
 * Stufe C (Cross-Learning): Hinterlegt verifizierte Provider-IDs lokal erkannter Programme
 * automatisch mit confidence: 1.0 und origin: 'installed' am zugehoerigen Archiv-Eintrag.
 * Manuelle Overrides und abgelehnte Bindings werden strikt geschuetzt.
 * @param {Array<Record<string, any>>} installedPrograms
 */
export function crossLearnArchiveBindings(installedPrograms = []) {
  const { absJsonPath, appFolder } = getConfig();
  if (!fs.existsSync(absJsonPath) || !Array.isArray(installedPrograms) || installedPrograms.length === 0) {
    return { learnedCount: 0 };
  }

  let catData;
  try {
    catData = JSON.parse(fs.readFileSync(absJsonPath, 'utf-8'));
  } catch {
    return { learnedCount: 0 };
  }

  const byId = new Map(catData.map((item) => [item.id, item]));
  let learnedCount = 0;
  let dirty = false;
  const now = Date.now();

  for (const prog of installedPrograms) {
    const archiveId = prog?.archiveItemId;
    if (!archiveId || !byId.has(archiveId)) continue;
    const item = byId.get(archiveId);
    const rejected = normalizeRejectedBindings(item.rejectedBindings);

    const rawInstalledBindings = Array.isArray(prog.providerBindings)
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
    const manualByProvider = new Map();
    for (const b of prevBindings) {
      if (b.origin === 'manual') {
        manualByProvider.set(b.provider, b.packageId.toLowerCase());
      }
    }

    const verifiable = rawInstalledBindings
      .map((b) => {
        const pm = normalizeProviderId(b?.provider);
        const pid = String(b?.packageId || '').trim();
        if (!pm || !pid || pm === 'archive' || pm === 'registry' || pm === 'msi') return null;
        if (isBindingRejected(pm, pid, rejected)) return null;
        // Manuelles Override fuer denselben Provider mit abweichender Paket-ID niemals ueberschreiben/duplizieren
        if (manualByProvider.has(pm) && manualByProvider.get(pm) !== pid.toLowerCase()) {
          return null;
        }
        return normalizeProviderBinding({
          provider: pm,
          packageId: pid,
          latestVersion: b?.latestVersion || null,
          installedViaThisProvider: true,
          confidence: 1,
          origin: 'installed',
          checkedAt: b?.checkedAt || now,
        });
      })
      .filter(Boolean);

    if (verifiable.length === 0) continue;

    const nextBindings = mergeProviderBindings(prevBindings, verifiable, { rejectedBindings: rejected });

    if (JSON.stringify(prevBindings) !== JSON.stringify(nextBindings)) {
      item.providerBindings = nextBindings;
      item.rejectedBindings = rejected;
      writeMetaJsonFields(appFolder, item.path, {
        providerBindings: nextBindings,
        rejectedBindings: rejected,
      });
      learnedCount++;
      dirty = true;
    }
  }

  if (dirty) {
    try {
      writeCatalogAtomic(catData);
    } catch (e) {
      console.warn('Cross-Learning konnte catalog.json nicht schreiben:', e?.message || e);
    }
  }
  return { learnedCount };
}

export async function saveMetaJson(targetPath, data) {
  try {
    const resolvedTarget = path.normalize(targetPath);
    if (!isInsideTargetDir(resolvedTarget)) {
      throw new Error('Sicherheitsverletzung: Speicherpfad liegt außerhalb des Software-Verzeichnisses.');
    }

    const metaDir = path.join(resolvedTarget, '_metadata');
    if (!fs.existsSync(metaDir)) fs.mkdirSync(metaDir, { recursive: true });

    const metaFile = path.join(metaDir, 'meta.json');
    fs.writeFileSync(metaFile, JSON.stringify(data, null, 2), 'utf-8');

    // Einzelordner-Rescan hält catalog.json (inkl. scanMtime) sofort synchron
    const res = await scanSingleFolder(resolvedTarget);
    if (!res.success) {
      throw new Error(res.error || 'Katalog konnte nicht aktualisiert werden.');
    }
    return { success: true };
  } catch (e) {
    console.error('Fehler beim Speichern der meta.json:', e);
    return { success: false, error: e.message };
  }
}

export async function createSoftwareEntry(targetDir) {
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
      fs.writeFileSync(metaFile, JSON.stringify(template, null, 2), 'utf-8');
    }

    await scanSingleFolder(targetDir);
    return { success: true, path: targetDir };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

export async function addMediaFiles(targetPath, filePaths) {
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
  } catch (e) {
    return { success: false, error: e.message };
  }
}

export async function addIconFile(targetPath, filePath) {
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
  } catch (e) {
    return { success: false, error: e.message };
  }
}

export async function deleteMediaFile(targetPath, mediaFilePath) {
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
  } catch (e) {
    return { success: false, error: e.message };
  }
}

export async function resetAllPaths(type) {
  try {
    const { absJsonPath, appFolder } = getConfig();
    if (!fs.existsSync(absJsonPath)) return { success: false, error: 'Katalog nicht gefunden.' };

    const catData = JSON.parse(fs.readFileSync(absJsonPath, 'utf-8'));
    let modified = 0;

    for (const item of catData) {
      const absItemDir = item.path ? path.resolve(appFolder, item.path) : '';
      const metaPath = absItemDir ? path.join(absItemDir, '_metadata', 'meta.json') : '';
      if (metaPath && fs.existsSync(metaPath)) {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
        if (type === 'auto') {
          meta.autoPaths = [];
          item.autoPaths = [];
        } else if (type === 'manual') {
          meta.installPaths = [];
          item.installPaths = [];
        }
        fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf-8');
        modified++;
      }
    }

    writeCatalogAtomic(catData);
    return { success: true, count: modified };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

export async function createBackup() {
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: 'Backup speichern',
    defaultPath: 'SoftwareKatalog_Backup.json',
    filters: [{ name: 'JSON Backup', extensions: ['json'] }],
  });
  if (canceled || !filePath) return { success: false, canceled: true };

  try {
    const cfg = { ...getConfig() };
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
  } catch (e) {
    return { success: false, error: e.message };
  }
}

export async function restoreBackup() {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Backup wiederherstellen',
    filters: [{ name: 'JSON Backup', extensions: ['json'] }],
  });
  if (canceled || filePaths.length === 0) return { success: false, canceled: true };

  try {
    const data = JSON.parse(fs.readFileSync(filePaths[0], 'utf-8'));
    saveConfig(data);
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}
