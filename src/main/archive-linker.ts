import fs from 'node:fs';
import path from 'node:path';
import { t } from '../shared/i18n.ts';
import type { CatalogItem } from '../shared/ipc-contract.ts';
import { hasConfiguredArchive } from '../shared/multi-archive-logic.ts';
import { SCHEMA_VERSIONS } from '../shared/schema-validator.ts';
import {
  type ArchiveCollisionCheckResult,
  type ArchiveCollisionMode,
  buildLinkedMetaObject,
  type ExistingMetaInfo,
  inspectArchiveTargetCollision,
  readExistingMetaSummary,
  resolveAutoIdTargetDir,
} from './archive-linker-core.ts';
import { loadCatalogWithLiveStatus } from './catalog-service.ts';
import { getConfig } from './config.ts';
import { getProvider } from './providers/registry.ts';
import { writeJsonAtomicSync } from './safe-json-store.ts';
import { scanSingleFolder } from './scanner-bridge.ts';
import { downloadWebUpdate } from './web-updater.ts';
import { extractCachedAppIcon } from './windows-icon-extractor.ts';

const ICON_EXTS = new Set(['.png', '.ico', '.svg', '.webp', '.jpg', '.jpeg', '.gif', '.avif']);

export interface LinkPackageToArchiveParams {
  packageManager?: string;
  packageId?: string;
  softwareName?: string;
  targetDir?: string;
  saveMode?: string | null;
  collisionMode?: ArchiveCollisionMode | string;
  metadata?: Record<string, unknown> | null;
  downloadSetup?: boolean;
  saveIntoLastFolder?: boolean;
  keepAllVersions?: boolean;
  downloadUseJob?: boolean;
  version?: string;
  signal?: AbortSignal | null;
}

export type LinkPackageToArchiveResult = {
  success: boolean;
  needsTargetDir?: boolean;
  skipped?: boolean;
  collision?: boolean;
  mode?: ArchiveCollisionMode;
  targetDir?: string;
  existingMeta?: ExistingMetaInfo | null;
  item?: CatalogItem | null;
  downloadResult?: unknown;
  error?: string;
};

async function ensureArchiveIcon({
  resolvedTargetDir,
  metaDir,
  nextMeta,
  fetchedPkg,
  metadata,
  cleanPm,
  cleanPid,
}: {
  resolvedTargetDir: string;
  metaDir: string;
  nextMeta: Record<string, unknown>;
  fetchedPkg: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  cleanPm: string;
  cleanPid: string;
}): Promise<void> {
  try {
    const existingFiles = await fs.promises.readdir(metaDir);
    if (existingFiles.some((f) => f.toLowerCase().startsWith('icon.'))) {
      return;
    }

    const directIcon = typeof metadata?.icon === 'string' ? metadata.icon.trim() : '';
    if (directIcon && fs.existsSync(directIcon)) {
      const ext = path.extname(directIcon).toLowerCase();
      if (ICON_EXTS.has(ext)) {
        await fs.promises.copyFile(directIcon, path.join(metaDir, `icon${ext}`));
        return;
      }
    }

    const metaLinks =
      nextMeta.links && typeof nextMeta.links === 'object' && !Array.isArray(nextMeta.links)
        ? Object.entries(nextMeta.links as Record<string, unknown>).map(([label, url]) => ({
            label,
            url: typeof url === 'string' ? url : '',
          }))
        : [];

    const installPaths = Array.isArray(metadata?.installPaths) ? metadata.installPaths : [];
    const firstInstallPath = typeof installPaths[0] === 'string' ? installPaths[0] : '';

    const iconRes = await extractCachedAppIcon({
      id:
        (typeof metadata?.id === 'string' ? metadata.id : '') ||
        `${cleanPm || 'archive'}:${cleanPid || path.basename(resolvedTargetDir)}`,
      name: typeof nextMeta.name === 'string' ? nextMeta.name : '',
      displayIcon: typeof metadata?.displayIcon === 'string' ? metadata.displayIcon : '',
      installLocation: typeof metadata?.installLocation === 'string' ? metadata.installLocation : '',
      executablePath:
        (typeof metadata?.validInstallPath === 'string' ? metadata.validInstallPath : '') ||
        (typeof metadata?.executablePath === 'string' ? metadata.executablePath : '') ||
        firstInstallPath,
      uninstallString: typeof metadata?.uninstallString === 'string' ? metadata.uninstallString : '',
      packageManager: cleanPm,
      packageId: cleanPid,
      appxPackageFamilyName: typeof metadata?.appxPackageFamilyName === 'string' ? metadata.appxPackageFamilyName : '',
      homepage:
        (typeof fetchedPkg?.homepage === 'string' ? fetchedPkg.homepage : '') ||
        (typeof metadata?.homepage === 'string' ? metadata.homepage : ''),
      webVersionUrl: typeof nextMeta.webVersionUrl === 'string' ? nextMeta.webVersionUrl : '',
      links: metaLinks,
      allowOnlineFallback: true,
    });

    if (iconRes?.success && iconRes.iconPath && fs.existsSync(iconRes.iconPath)) {
      const ext = path.extname(iconRes.iconPath).toLowerCase() || '.png';
      if (ICON_EXTS.has(ext)) {
        await fs.promises.copyFile(iconRes.iconPath, path.join(metaDir, `icon${ext}`));
      }
    }
  } catch {
    // Fehlgeschlagenes Icon darf die Archiv-Aufnahme nicht abbrechen
  }
}

/**
 * Prueft vor dem Schreiben, ob der Zielordner in einem konfigurierten Archiv liegt und ob bereits `_metadata/` existiert.
 */
export function checkArchiveTargetCollision(targetDir: string): ArchiveCollisionCheckResult {
  const cfg = getConfig();
  if (!hasConfiguredArchive(cfg)) {
    return { valid: false, error: t('toasts.noArchiveConfigured') };
  }
  return inspectArchiveTargetCollision(targetDir, cfg.absArchivePaths);
}

/**
 * Sucht im geladenen Archiv-Katalog nach einem bereits verknuepften Eintrag fuer `packageManager` + `packageId`.
 */
export function findExistingArchiveLink(packageManager: string, packageId: string): CatalogItem | null {
  const cleanPm = String(packageManager || '')
    .trim()
    .toLowerCase();
  const cleanId = String(packageId || '')
    .trim()
    .toLowerCase();
  if (!cleanId) return null;

  const items = loadCatalogWithLiveStatus();
  return (
    items.find((item) => {
      const itemPm = (item.packageManager || (item.wingetId ? 'winget' : '')).toLowerCase();
      const itemPid = (item.packageId || item.wingetId || '').toLowerCase();
      if (!itemPid) return false;
      if (cleanPm) return itemPm === cleanPm && itemPid === cleanId;
      return itemPid === cleanId;
    }) || null
  );
}

/**
 * Nimmt ein Paket im Archiv auf oder verknuepft es mit einem bestehenden Archiv-Ordner.
 * Unterstuetzt `auto-id` (`<Archiv>/<packageId>` mit echtem Softwarenamen in meta.json) sowie
 * Kollisionsaufloesung (`create`, `link`, `overwrite`) und optionalen Direkt-Download.
 */
export async function linkPackageToArchive({
  packageManager = '',
  packageId = '',
  softwareName = '',
  targetDir = '',
  saveMode = null,
  collisionMode = 'create',
  metadata = null,
  downloadSetup = false,
  saveIntoLastFolder = false,
  keepAllVersions = false,
  downloadUseJob = true,
  version = '',
  signal = null,
}: LinkPackageToArchiveParams = {}): Promise<LinkPackageToArchiveResult> {
  const cleanPid = String(packageId || '').trim();
  const cleanPm = cleanPid
    ? String(packageManager || 'winget')
        .trim()
        .toLowerCase()
    : '';
  const effectiveDownloadSetup = Boolean(downloadSetup && cleanPid);

  if (!cleanPid && !targetDir) {
    return {
      success: false,
      needsTargetDir: true,
      error: 'Bitte einen Zielordner im Archiv auswählen.',
    };
  }

  const cfg = getConfig();
  if (!hasConfiguredArchive(cfg)) {
    return {
      success: false,
      error: t('toasts.noArchiveConfigured'),
    };
  }
  const effectiveSaveMode = saveMode || cfg.archiveSaveMode || 'ask';

  if (effectiveSaveMode === 'none' && !targetDir) {
    return {
      success: false,
      skipped: true,
      error: 'Archiv-Speicherung ist in den Einstellungen deaktiviert (Modus: none).',
    };
  }

  let resolvedTargetDir = '';
  if (targetDir) {
    resolvedTargetDir = path.resolve(targetDir);
  } else if (effectiveSaveMode === 'auto-id') {
    resolvedTargetDir = resolveAutoIdTargetDir(cfg.absTargetPath, cleanPid);
  } else {
    return {
      success: false,
      needsTargetDir: true,
      error: 'Bitte einen Zielordner im Archiv auswählen.',
    };
  }

  const collision = checkArchiveTargetCollision(resolvedTargetDir);
  if (!collision.valid) {
    return { success: false, error: collision.error };
  }

  const normalizedMode: ArchiveCollisionMode =
    collisionMode === 'link' || collisionMode === 'overwrite' ? collisionMode : 'create';
  if (collision.hasMetadata && normalizedMode === 'create') {
    return {
      success: false,
      collision: true,
      targetDir: resolvedTargetDir,
      existingMeta: collision.existingMeta,
    };
  }

  let fetchedPkg: Record<string, unknown> | null = metadata || null;
  if (cleanPid && cleanPm) {
    if ((!fetchedPkg || !softwareName) && normalizedMode !== 'link') {
      const provider = getProvider(cleanPm);
      if (provider?.capabilities.show && typeof provider.show === 'function') {
        const showRes = await provider.show(cleanPid, { preferGerman: true });
        if (showRes?.success && showRes.package) {
          fetchedPkg = { ...showRes.package, ...(fetchedPkg || {}) };
        }
      }
    } else if (!fetchedPkg && normalizedMode === 'link') {
      const provider = getProvider(cleanPm);
      if (provider?.capabilities.show && typeof provider.show === 'function') {
        const showRes = await provider.show(cleanPid, { preferGerman: true });
        if (showRes?.success && showRes.package) {
          fetchedPkg = showRes.package;
        }
      }
    }
  }

  const metaDir = path.join(resolvedTargetDir, '_metadata');
  const metaFile = path.join(metaDir, 'meta.json');
  if (!fs.existsSync(metaDir)) {
    fs.mkdirSync(metaDir, { recursive: true });
  }

  const existingSummary = readExistingMetaSummary(metaFile);
  const nextMeta = buildLinkedMetaObject({
    collisionMode: normalizedMode,
    existingSummary,
    packageManager: cleanPm,
    packageId: cleanPid,
    softwareName,
    fetchedPkg,
    metadata,
    keepAllVersions,
    resolvedTargetDir,
  });

  writeJsonAtomicSync(metaFile, { schemaVersion: SCHEMA_VERSIONS.meta, ...nextMeta });

  await ensureArchiveIcon({
    resolvedTargetDir,
    metaDir,
    nextMeta,
    fetchedPkg,
    metadata,
    cleanPm,
    cleanPid,
  });

  const scanRes = await scanSingleFolder(resolvedTargetDir);
  if (!scanRes.success) {
    return { success: false, error: scanRes.error || 'Einzelordner-Rescan fehlgeschlagen.' };
  }

  const catalogItems = loadCatalogWithLiveStatus();
  let linkedItem = catalogItems.find((i) => i.path && path.resolve(i.path) === resolvedTargetDir) || null;
  let downloadResult: unknown = null;

  const provider = cleanPm ? getProvider(cleanPm) : null;
  const supportsArchiveDownload = Boolean(provider?.capabilities?.supportsArchiveDownload);
  if (effectiveDownloadSetup && supportsArchiveDownload && linkedItem) {
    downloadResult = await downloadWebUpdate(linkedItem, {
      saveIntoLastFolder,
      useJob: downloadUseJob,
      version: String(version || '').trim(),
      signal,
    });
    const refreshedItems = loadCatalogWithLiveStatus();
    linkedItem = refreshedItems.find((i) => i.path && path.resolve(i.path) === resolvedTargetDir) || linkedItem;
  }

  return {
    success: true,
    mode: normalizedMode,
    targetDir: resolvedTargetDir,
    item: linkedItem,
    downloadResult,
  };
}
