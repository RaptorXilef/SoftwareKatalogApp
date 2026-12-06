import { existsSync, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonWithBackupAsync, writeJsonAtomicAsync } from '../main/safe-json-store.ts';
import {
  formatFolderNameAsDisplayName,
  normalizeDetectedName,
  normalizeMatchAliases,
} from '../shared/meta-enrichment-logic.ts';
import {
  buildSoftwareMergeKeys,
  DEFAULT_AUTO_EXTENSIONS,
  getArchiveRootLabel,
  isNormalizedPathInsideDir,
  type MergedMultiRootCatalogEntry,
  type MultiRootCatalogEntryInput,
  mergeMultiRootCatalogEntries,
  normalizeArchivePaths,
  normalizePathKey,
  sortArchiveSetupFiles,
} from '../shared/multi-archive-logic.ts';
import {
  type BinaryFingerprint,
  deriveManualBindingsFromItem,
  isBindingRejected,
  mergeProviderBindings,
  normalizeRejectedBindings,
  type ProviderBindingLike,
  type RejectedBindingLike,
} from '../shared/multi-provider-logic.ts';
import { normalizeProviderId } from '../shared/provider-lifecycle-logic.ts';
import { resolveScannerAppDir } from '../shared/scanner-path-logic.ts';
import {
  validateCatalogJson,
  validateConfigJson,
  validateMetaJson,
  wrapCatalogEnvelope,
} from '../shared/schema-validator.ts';
import {
  type BinaryFingerprintRecord,
  extractExeFingerprint,
  extractMsiFingerprintsBatch,
  isFingerprintCacheValid,
  type MsiFingerprintTarget,
} from './binary-metadata-reader.ts';

interface ScannerArchiveRoot {
  index: number;
  rawPath: string;
  absPath: string;
  label: string;
}

interface ScannerBaseConfig {
  archivePaths: string[];
  targetPath: string;
  jsonPath: string;
  scanNested: boolean;
  nestedDepth: number;
  autoExtensions: string[];
}

interface ScannerResolvedConfig extends ScannerBaseConfig {
  ROOTS: ScannerArchiveRoot[];
  ROOT_DIR: string;
  OUTPUT_FILE: string;
}

interface ScannerLinkEntry {
  label: string;
  url: string;
}

interface ScannerFileSourceEntry {
  rootIndex: number;
  rootLabel: string;
  rootPath: string;
  offline: boolean;
}

type ScannerCatalogEntry = MultiRootCatalogEntryInput & {
  id: string;
  name: string;
  detectedName?: string;
  matchAliases: string[];
  path: string;
  primaryPath: string;
  archiveRootIndex: number;
  archiveRootPath: string;
  archiveRootAbsPath: string;
  archiveRootLabel: string;
  archiveOffline: boolean;
  description: string;
  icon: string | null;
  screenshots: string[];
  os: string[];
  mainCategory: string;
  subCategories: string[];
  lastFiles: string[];
  lastFileSources: Record<string, ScannerFileSourceEntry>;
  hasPinnedLast: boolean;
  searchNames: string[];
  installPaths: string[];
  autoPaths: string[];
  softwareType: string;
  installMode: string;
  silentArgs: string;
  innoInfFile: string;
  innoInfExists: boolean;
  webSourceType: string;
  packageManager: string;
  packageId: string;
  wingetId: string;
  pinnedProvider: string | null;
  providerBindings: ReturnType<typeof mergeProviderBindings>;
  rejectedBindings: ReturnType<typeof normalizeRejectedBindings>;
  binaryFingerprint: BinaryFingerprintRecord | BinaryFingerprint | Record<string, unknown> | null;
  _pendingMsiTarget?: MsiFingerprintTarget;
  keepAllVersions: boolean;
  fileHashes?: Record<string, string>;
  githubAssetPattern: string;
  webVersionUrl: string;
  webVersionPrefix: string;
  webVersionSuffix: string;
  downloadUrl: string;
  dlPrefix: string;
  dlSuffix: string;
  webVersion: string;
  links: ScannerLinkEntry[];
  formats: string[];
  hiddenCategory: string;
  addedAt: number;
  updatedAt: number;
  scanMtime: number;
};

type CatalogEntryWithPendingMsi = (MultiRootCatalogEntryInput | MergedMultiRootCatalogEntry) & {
  _pendingMsiTarget?: MsiFingerprintTarget;
  [key: string]: unknown;
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolveScannerAppDir(__dirname, process.env);
const DATA_DIR = process.env.SK_DATA_DIR ? path.resolve(process.env.SK_DATA_DIR) : path.join(APP_DIR, 'data');

const META_FOLDER_NAME = '_metadata';
const IS_FULL_RESCAN = process.argv.includes('--full');
const IS_UPDATE = process.argv.includes('--update');
const SINGLE_IDX = process.argv.indexOf('--single');
const SINGLE_TARGET = SINGLE_IDX !== -1 ? path.resolve(process.argv[SINGLE_IDX + 1] || '') : null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (isRecord(err) && typeof err.message === 'string' && err.message) return err.message;
  return String(err);
}

function asStringArrayFromCsvOrList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item ?? '').trim()).filter(Boolean);
  }
  return String(value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function asStringArrayFromSingleOrList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
  }
  return typeof value === 'string' && value.length > 0 ? [value] : [];
}

function asStringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(value)) {
    if (typeof val === 'string') {
      out[key] = val;
    }
  }
  return out;
}

function asLinksArray(value: unknown): ScannerLinkEntry[] {
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) {
    const out: ScannerLinkEntry[] = [];
    for (const item of value) {
      if (!isRecord(item)) continue;
      out.push({
        label: String(item.label ?? ''),
        url: String(item.url ?? ''),
      });
    }
    return out;
  }
  return Object.entries(value as Record<string, unknown>).map(([label, url]) => ({
    label,
    url: String(url ?? ''),
  }));
}

async function asyncPool<T>(limit: number, tasks: ReadonlyArray<() => Promise<T>>): Promise<T[]> {
  const results: Array<Promise<T>> = [];
  const executing = new Set<Promise<T>>();
  for (const task of tasks) {
    const p = Promise.resolve().then(() => task());
    results.push(p);
    executing.add(p);
    void p.then(() => executing.delete(p));
    if (executing.size >= limit) {
      await Promise.race(executing);
    }
  }
  return Promise.all(results);
}

function isDirReachable(absPath: string): boolean {
  if (!absPath) return false;
  try {
    return existsSync(absPath) && statSync(absPath).isDirectory();
  } catch {
    return false;
  }
}

async function loadConfig(): Promise<ScannerResolvedConfig> {
  const configPath = path.join(DATA_DIR, 'config.json');
  const config: ScannerBaseConfig = {
    archivePaths: [],
    targetPath: '',
    jsonPath: 'catalog.json',
    scanNested: false,
    nestedDepth: 1,
    autoExtensions: [...DEFAULT_AUTO_EXTENSIONS],
  };

  if (existsSync(configPath) || existsSync(`${configPath}.bak`)) {
    const readRes = await readJsonWithBackupAsync<Record<string, unknown>>(configPath, {
      fallback: { ...config },
      validator: (parsed) => validateConfigJson(parsed, { ...config }),
      onRecover: ({ reason }) => {
        console.warn(`scanner: config.json aus .bak wiederhergestellt (${reason})`);
      },
    });
    if (readRes.ok && isRecord(readRes.data)) {
      if (Array.isArray(readRes.data.archivePaths)) {
        config.archivePaths = readRes.data.archivePaths.filter((p): p is string => typeof p === 'string');
      }
      if (typeof readRes.data.targetPath === 'string') {
        config.targetPath = readRes.data.targetPath;
      }
      if (typeof readRes.data.jsonPath === 'string' && readRes.data.jsonPath) {
        config.jsonPath = readRes.data.jsonPath;
      }
      if (typeof readRes.data.scanNested === 'boolean') {
        config.scanNested = readRes.data.scanNested;
      }
      if (typeof readRes.data.nestedDepth === 'number' && Number.isFinite(readRes.data.nestedDepth)) {
        config.nestedDepth = readRes.data.nestedDepth;
      }
      if (Array.isArray(readRes.data.autoExtensions)) {
        config.autoExtensions = readRes.data.autoExtensions.filter((e): e is string => typeof e === 'string');
      }
    } else if (readRes.error) {
      console.error(`Fehler beim Lesen der config.json: ${readRes.error}`);
    }
  }

  const normalizedPaths = normalizeArchivePaths(config);
  const roots: ScannerArchiveRoot[] = normalizedPaths.map((rawPath, index) => ({
    index,
    rawPath,
    absPath: path.isAbsolute(rawPath) ? path.normalize(rawPath) : path.resolve(APP_DIR, rawPath),
    label: getArchiveRootLabel(rawPath, index),
  }));

  const resolvedJson = path.isAbsolute(config.jsonPath) ? config.jsonPath : path.resolve(DATA_DIR, config.jsonPath);

  return {
    ...config,
    ROOTS: roots,
    ROOT_DIR: roots[0]?.absPath || '',
    OUTPUT_FILE: resolvedJson,
  };
}

/**
 * Berechnet den juengsten Aenderungszeitstempel eines Software-Ordners
 * (Ordner selbst, _last, _metadata, meta.json), um im Smart-Scan
 * neue Setup-Dateien oder geaenderte Metadaten ohne Voll-Parse zu erkennen.
 */
async function getFolderSignature(softwareDir: string): Promise<number> {
  let maxMtime = 0;
  const probePaths = [
    softwareDir,
    path.join(softwareDir, '_last'),
    path.join(softwareDir, META_FOLDER_NAME),
    path.join(softwareDir, META_FOLDER_NAME, 'meta.json'),
  ];

  for (const p of probePaths) {
    try {
      const st = await fs.stat(p);
      if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
    } catch {
      // Optionaler Unterordner existiert nicht
    }
  }
  return Math.floor(maxMtime);
}

async function parseSoftwareMetadata(
  softwareDir: string,
  metaDir: string,
  config: ScannerResolvedConfig,
  rootInfo: ScannerArchiveRoot | null,
  existingItem: MultiRootCatalogEntryInput | null = null
): Promise<ScannerCatalogEntry> {
  const rawFolderName = path.basename(softwareDir);
  const cleanedFolderName = formatFolderNameAsDisplayName(rawFolderName) || rawFolderName;
  let customName = '';
  let detectedName = '';
  let matchAliases: string[] = [];
  let description = '';
  let iconPath: string | null = null;
  const screenshots: string[] = [];
  let os: string[] = [];
  let mainCategory = '';
  let subCategories: string[] = [];
  let links: ScannerLinkEntry[] = [];
  let formats: string[] = [];
  let searchNames: string[] = [];
  let installPaths: string[] = [];
  let autoPaths: string[] = [];
  let softwareType = 'default';
  let installMode = 'interactive';
  let silentArgs = '';
  let innoInfFile = '';
  let innoInfExists = false;
  let webSourceType = '';
  let packageManager = '';
  let packageId = '';
  let wingetId = '';
  let hasExplicitPinnedProvider = false;
  let pinnedProvider: string | null = null;
  let hasExplicitProviderBindings = false;
  let metaProviderBindings: ProviderBindingLike[] = [];
  let hasExplicitRejectedBindings = false;
  let rejectedBindings: ReturnType<typeof normalizeRejectedBindings> = [];
  let keepAllVersions = false;
  let fileHashes: Record<string, string> = {};
  let githubAssetPattern = '';
  let webVersionUrl = '';
  let webVersionPrefix = '';
  let webVersionSuffix = '';
  let downloadUrl = '';
  let dlPrefix = '';
  let dlSuffix = '';
  let webVersion = '';
  let hiddenCategory = '';

  let addedAt = 0;
  let updatedAt = 0;

  try {
    const swStat = await fs.stat(softwareDir);
    addedAt = swStat.birthtimeMs || swStat.mtimeMs;
    updatedAt = swStat.mtimeMs;

    const metaEntries = await fs.readdir(metaDir, { withFileTypes: true });

    for (const entry of metaEntries) {
      if (!entry.isFile()) continue;
      const fullPath = path.join(metaDir, entry.name);
      const lowerName = entry.name.toLowerCase();
      if (lowerName.startsWith('icon.') && /\.(png|gif|jpg|jpeg|svg|webp|ico|avif)$/i.test(lowerName)) {
        iconPath = fullPath;
      } else if (/\.(png|gif|jpg|jpeg|svg|webp|ico|avif|mp4|webm|ogg|mov|avi)$/i.test(lowerName)) {
        screenshots.push(fullPath);
      }
    }

    screenshots.sort((a, b) => {
      const isVidA = /\.(mp4|webm|ogg|mov|avi)$/i.test(a);
      const isVidB = /\.(mp4|webm|ogg|mov|avi)$/i.test(b);
      if (isVidA !== isVidB) return isVidA ? 1 : -1;
      return a.localeCompare(b, 'de', { sensitivity: 'base' });
    });

    const jsonPath = path.join(metaDir, 'meta.json');
    if (existsSync(jsonPath) || existsSync(`${jsonPath}.bak`)) {
      try {
        if (existsSync(jsonPath)) {
          const metaStat = await fs.stat(jsonPath);
          if (metaStat.mtimeMs > updatedAt) updatedAt = metaStat.mtimeMs;
        }

        const metaRes = await readJsonWithBackupAsync<Record<string, unknown>>(jsonPath, {
          fallback: {},
          validator: (parsed) => validateMetaJson(parsed, cleanedFolderName),
        });
        const data: Record<string, unknown> = isRecord(metaRes.data) ? metaRes.data : {};

        if (typeof data.name === 'string' && data.name) customName = data.name;
        if (typeof data.detectedName === 'string' && data.detectedName) {
          detectedName = normalizeDetectedName(data.detectedName);
        }
        if (Array.isArray(data.matchAliases)) {
          matchAliases = normalizeMatchAliases(data.matchAliases, []);
        }
        if (data.description) {
          description = Array.isArray(data.description)
            ? data.description.map((d) => String(d ?? '')).join('<br>')
            : String(data.description);
        }
        if (typeof data.hiddenCategory === 'string' && data.hiddenCategory) {
          hiddenCategory = data.hiddenCategory.trim();
        }
        if (data.os) {
          os = asStringArrayFromCsvOrList(data.os);
        }
        if (typeof data.category === 'string' && data.category) mainCategory = data.category;
        if (typeof data.softwareType === 'string' && data.softwareType) softwareType = data.softwareType;
        if (data.tags) {
          subCategories = asStringArrayFromCsvOrList(data.tags);
        }
        if (data.formats) {
          formats = asStringArrayFromCsvOrList(data.formats);
        }
        if (data.searchNames) {
          searchNames = asStringArrayFromCsvOrList(data.searchNames);
        }
        if (data.installPaths) {
          installPaths = asStringArrayFromSingleOrList(data.installPaths);
        }
        if (data.autoPaths) {
          autoPaths = asStringArrayFromSingleOrList(data.autoPaths);
        }

        // Online-Update & Paketmanager-Felder (inkl. Abwaertskompatibilitaet auf wingetId)
        if (data.webSourceType) webSourceType = String(data.webSourceType).trim();
        if (typeof data.packageManager === 'string' && data.packageManager) {
          packageManager = normalizeProviderId(data.packageManager);
        }
        if (data.packageId) packageId = String(data.packageId).trim();
        if (data.wingetId) wingetId = String(data.wingetId).trim();
        if (Object.hasOwn(data, 'pinnedProvider')) {
          hasExplicitPinnedProvider = true;
          pinnedProvider =
            typeof data.pinnedProvider === 'string' && data.pinnedProvider.trim()
              ? normalizeProviderId(data.pinnedProvider)
              : null;
        }
        if (Array.isArray(data.providerBindings)) {
          hasExplicitProviderBindings = true;
          metaProviderBindings = data.providerBindings.filter(
            (entry): entry is ProviderBindingLike =>
              isRecord(entry) &&
              String(entry.origin || '')
                .trim()
                .toLowerCase() !== 'suggested'
          );
        }
        if (Array.isArray(data.rejectedBindings)) {
          hasExplicitRejectedBindings = true;
          rejectedBindings = normalizeRejectedBindings(
            data.rejectedBindings.filter((entry): entry is RejectedBindingLike => isRecord(entry))
          );
        }
        if (typeof data.keepAllVersions === 'boolean') keepAllVersions = data.keepAllVersions;
        if (isRecord(data.fileHashes)) {
          fileHashes = asStringRecord(data.fileHashes);
        }
        if (data.installMode === 'silent' || data.installMode === 'interactive-required') {
          installMode = data.installMode;
        }
        if (typeof data.silentArgs === 'string') {
          silentArgs = data.silentArgs
            .replace(/[\r\n]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        }
        if (typeof data.innoInfFile === 'string') {
          const rawInf = data.innoInfFile.trim();
          const lastWin = rawInf.split('\\').pop() ?? '';
          const baseInf = (lastWin.split('/').pop() ?? '').trim();
          if (baseInf && !rawInf.includes('..') && /\.inf$/i.test(baseInf)) {
            innoInfFile = baseInf;
          }
        }

        if (!packageId && wingetId) {
          packageId = wingetId;
          if (!packageManager) packageManager = 'winget';
        } else if (packageManager === 'winget' && packageId && !wingetId) {
          wingetId = packageId;
        }

        if (typeof data.githubAssetPattern === 'string' && data.githubAssetPattern) {
          githubAssetPattern = data.githubAssetPattern.trim();
        }
        if (typeof data.webVersionUrl === 'string' && data.webVersionUrl) {
          webVersionUrl = data.webVersionUrl.trim();
        }
        if (typeof data.webVersionPrefix === 'string' && data.webVersionPrefix) {
          webVersionPrefix = data.webVersionPrefix;
        }
        if (typeof data.webVersionSuffix === 'string' && data.webVersionSuffix) {
          webVersionSuffix = data.webVersionSuffix;
        }
        if (typeof data.downloadUrl === 'string' && data.downloadUrl) {
          downloadUrl = data.downloadUrl.trim();
        }
        if (typeof data.dlPrefix === 'string' && data.dlPrefix) dlPrefix = data.dlPrefix;
        if (typeof data.dlSuffix === 'string' && data.dlSuffix) dlSuffix = data.dlSuffix;
        if (typeof data.webVersion === 'string' && data.webVersion) webVersion = data.webVersion.trim();

        // Automatische Ableitung fuer bestehende Eintraege ohne webSourceType
        if (!webSourceType) {
          if (wingetId || packageManager === 'winget') webSourceType = 'winget';
          else if (packageManager && packageManager !== 'archive' && packageId) webSourceType = 'provider';
          else if (webVersionUrl.toLowerCase().includes('github.com')) webSourceType = 'github';
          else if (webVersionUrl) webSourceType = 'web';
          else webSourceType = 'none';
        }

        if (data.links && typeof data.links === 'object') {
          links = asLinksArray(data.links);
        }
      } catch (e: unknown) {
        console.warn(`Fehler beim Parsen der meta.json in ${metaDir}: ${getErrorMessage(e)}`);
      }
    }
  } catch (err: unknown) {
    console.error(`Fehler beim Lesen des _metadata Ordners ${metaDir}: ${getErrorMessage(err)}`);
  }

  // _last Ordner (bewusstes Pinning fuer Sonderfaelle)
  let lastFiles: string[] = [];
  let hasPinnedLast = false;
  const lastDir = path.join(softwareDir, '_last');
  if (existsSync(lastDir)) {
    try {
      const lEntries = await fs.readdir(lastDir, { withFileTypes: true });
      const names = lEntries.filter((e) => e.isFile() && !e.name.endsWith('.part')).map((e) => e.name);
      if (names.length > 0) {
        hasPinnedLast = true;
        const sortedNames = sortArchiveSetupFiles(names);
        lastFiles = sortedNames.map((e) => path.join(lastDir, e));
      }
    } catch (e: unknown) {
      console.error(`Fehler beim Lesen des _last Ordners in ${softwareDir}: ${getErrorMessage(e)}`);
    }
  }

  // Standardfall: Setup-Dateien direkt im Hauptordner der Software
  if (lastFiles.length === 0 && config.autoExtensions.length > 0) {
    try {
      const rootEntries = await fs.readdir(softwareDir, { withFileTypes: true });
      const files = rootEntries.filter((e) => e.isFile() && !e.name.endsWith('.part')).map((e) => e.name);
      const allowedExts = config.autoExtensions
        .map((ext) => {
          const clean = String(ext || '')
            .toLowerCase()
            .trim();
          return clean ? (clean.startsWith('.') ? clean : `.${clean}`) : '';
        })
        .filter(Boolean);
      const matchingFiles = files.filter((f) => {
        const lower = f.toLowerCase();
        return allowedExts.some((extLower) => lower.endsWith(extLower));
      });
      if (matchingFiles.length > 0) {
        const sortedFiles = sortArchiveSetupFiles(matchingFiles);
        lastFiles.push(...sortedFiles.map((f) => path.join(softwareDir, f)));
      }
    } catch (e: unknown) {
      console.error(`Fehler beim Suchen nach Setup-Dateien in ${softwareDir}: ${getErrorMessage(e)}`);
    }
  }

  innoInfExists = Boolean(innoInfFile && existsSync(path.join(metaDir, innoInfFile)));
  const scanMtime = await getFolderSignature(softwareDir);
  const toRel = (p: string): string => path.relative(APP_DIR, p);

  const relSoftwarePath = toRel(softwareDir);
  const relLastFiles = lastFiles.map(toRel);
  const effectiveRoot: ScannerArchiveRoot = rootInfo || {
    index: 0,
    rawPath: config.targetPath || '',
    absPath: config.ROOT_DIR,
    label: getArchiveRootLabel(config.targetPath || '', 0),
  };
  const lastFileSources: Record<string, ScannerFileSourceEntry> = {};
  for (const relF of relLastFiles) {
    lastFileSources[relF] = {
      rootIndex: effectiveRoot.index,
      rootLabel: effectiveRoot.label,
      rootPath: effectiveRoot.rawPath,
      offline: false,
    };
  }

  const mergedRejectedBindings = hasExplicitRejectedBindings
    ? rejectedBindings
    : normalizeRejectedBindings(existingItem?.rejectedBindings);
  const legacyManualBindings = deriveManualBindingsFromItem({
    packageManager,
    packageId,
    wingetId,
    webVersion,
  });
  const existingNonSuggested = hasExplicitProviderBindings
    ? []
    : (Array.isArray(existingItem?.providerBindings) ? existingItem.providerBindings : []).filter(
        (entry) =>
          isRecord(entry) &&
          String(entry.origin || '')
            .trim()
            .toLowerCase() !== 'suggested' &&
          (String(entry.origin || '')
            .trim()
            .toLowerCase() === 'manual' ||
            !isBindingRejected(String(entry.provider || ''), String(entry.packageId || ''), mergedRejectedBindings))
      );
  const mergedProviderBindings = mergeProviderBindings(
    hasExplicitProviderBindings
      ? metaProviderBindings
      : mergeProviderBindings(existingNonSuggested, metaProviderBindings, {
          rejectedBindings: mergedRejectedBindings,
        }),
    legacyManualBindings,
    { rejectedBindings: mergedRejectedBindings }
  );

  // Stufe A: Binary-Fingerprint fuer primaere Setup-Datei (.exe in Node.js, .msi gesammelt als Batch)
  let binaryFingerprint: BinaryFingerprintRecord | BinaryFingerprint | Record<string, unknown> | null = null;
  let pendingMsiTarget: MsiFingerprintTarget | null = null;
  const primarySetupAbs = lastFiles[0] || '';
  if (primarySetupAbs) {
    const lowerSetup = primarySetupAbs.toLowerCase();
    if (lowerSetup.endsWith('.exe') || lowerSetup.endsWith('.msi')) {
      try {
        const setupStat = await fs.stat(primarySetupAbs);
        const statMeta = {
          fileName: path.basename(primarySetupAbs),
          fileSize: setupStat.size,
          fileMtimeMs: Math.floor(setupStat.mtimeMs),
        };
        if (existingItem?.binaryFingerprint && isFingerprintCacheValid(existingItem.binaryFingerprint, statMeta)) {
          binaryFingerprint = existingItem.binaryFingerprint;
        } else if (lowerSetup.endsWith('.exe')) {
          binaryFingerprint = await extractExeFingerprint(primarySetupAbs, statMeta);
        } else if (lowerSetup.endsWith('.msi')) {
          pendingMsiTarget = { absFilePath: primarySetupAbs, ...statMeta };
        }
      } catch {
        // Datei nicht lesbar -> Fingerprint bleibt null
      }
    }
  }

  return {
    id: Buffer.from(relSoftwarePath).toString('base64url'),
    name: customName || cleanedFolderName,
    ...(detectedName ? { detectedName } : {}),
    matchAliases,
    path: relSoftwarePath,
    primaryPath: relSoftwarePath,
    archiveRootIndex: effectiveRoot.index,
    archiveRootPath: effectiveRoot.rawPath,
    archiveRootAbsPath: effectiveRoot.absPath,
    archiveRootLabel: effectiveRoot.label,
    archiveOffline: false,
    description,
    icon: iconPath ? toRel(iconPath) : null,
    screenshots: screenshots.map(toRel),
    os,
    mainCategory,
    subCategories,
    lastFiles: relLastFiles,
    lastFileSources,
    hasPinnedLast,
    searchNames,
    installPaths,
    autoPaths,
    softwareType,
    installMode,
    silentArgs,
    innoInfFile,
    innoInfExists,
    webSourceType: webSourceType || 'none',
    packageManager,
    packageId,
    wingetId,
    pinnedProvider: hasExplicitPinnedProvider ? pinnedProvider : existingItem?.pinnedProvider || null,
    providerBindings: mergedProviderBindings,
    rejectedBindings: mergedRejectedBindings,
    binaryFingerprint,
    ...(pendingMsiTarget ? { _pendingMsiTarget: pendingMsiTarget } : {}),
    keepAllVersions,
    ...(Object.keys(fileHashes).length > 0 ? { fileHashes } : {}),
    githubAssetPattern,
    webVersionUrl,
    webVersionPrefix,
    webVersionSuffix,
    downloadUrl,
    dlPrefix,
    dlSuffix,
    webVersion,
    links,
    formats,
    hiddenCategory,
    addedAt,
    updatedAt,
    scanMtime,
  };
}

async function resolvePendingMsiFingerprints(entries: CatalogEntryWithPendingMsi[]): Promise<void> {
  const list = Array.isArray(entries) ? entries : [];
  const targets: MsiFingerprintTarget[] = [];
  for (const item of list) {
    if (item?._pendingMsiTarget) {
      targets.push(item._pendingMsiTarget);
    }
  }
  if (targets.length > 0) {
    const msiMap = await extractMsiFingerprintsBatch(targets);
    for (const item of list) {
      if (item?._pendingMsiTarget) {
        const fp = msiMap.get(item._pendingMsiTarget.absFilePath) || null;
        if (fp) item.binaryFingerprint = fp;
        delete item._pendingMsiTarget;
      }
    }
  } else {
    for (const item of list) {
      if (item && '_pendingMsiTarget' in item) delete item._pendingMsiTarget;
    }
  }
}

async function scanDirectory(
  currentDir: string,
  cacheMap: ReadonlyMap<string, MultiRootCatalogEntryInput>,
  config: ScannerResolvedConfig,
  rootInfo: ScannerArchiveRoot,
  currentDepth = 0,
  maxDepth = 6,
  nestedDepth = 0
): Promise<MultiRootCatalogEntryInput[]> {
  if (currentDepth > maxDepth) return [];

  process.stdout.write(`SCAN_DIR:${currentDir}\n`);

  try {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    const subDirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.'));
    const metaEntry = subDirs.find((d) => d.name.toLowerCase() === META_FOLDER_NAME);

    if (metaEntry) {
      let currentItem: MultiRootCatalogEntryInput;
      const cacheKey = normalizePathKey(currentDir);
      const cached = cacheMap.get(cacheKey);

      if (!IS_FULL_RESCAN && cached) {
        // Smart-Check: Nur neu parsen, wenn sich Ordner, _last, meta.json oder primaere Setup-Datei veraendert haben
        const currentSig = await getFolderSignature(currentDir);
        let hasValidCachedFingerprint = true;
        const cachedPrimaryRel = cached.lastFiles?.[0] || '';
        if (cachedPrimaryRel && /\.(exe|msi)$/i.test(String(cachedPrimaryRel))) {
          try {
            const primaryAbs = path.resolve(APP_DIR, cachedPrimaryRel);
            const st = await fs.stat(primaryAbs);
            hasValidCachedFingerprint = isFingerprintCacheValid(cached.binaryFingerprint, {
              fileName: path.basename(primaryAbs),
              fileSize: st.size,
              fileMtimeMs: Math.floor(st.mtimeMs),
            });
          } catch {
            hasValidCachedFingerprint = false;
          }
        }
        currentItem =
          cached.scanMtime && cached.scanMtime === currentSig && hasValidCachedFingerprint
            ? {
                ...cached,
                archiveRootIndex: rootInfo.index,
                archiveRootPath: rootInfo.rawPath,
                archiveRootAbsPath: rootInfo.absPath,
                archiveRootLabel: rootInfo.label,
                archiveOffline: false,
              }
            : await parseSoftwareMetadata(currentDir, path.join(currentDir, metaEntry.name), config, rootInfo, cached);
      } else {
        currentItem = await parseSoftwareMetadata(
          currentDir,
          path.join(currentDir, metaEntry.name),
          config,
          rootInfo,
          cached || null
        );
      }

      let results: MultiRootCatalogEntryInput[] = [currentItem];

      if (config.scanNested && nestedDepth < config.nestedDepth) {
        const tasks = subDirs.map(
          (dir) => () =>
            scanDirectory(
              path.join(currentDir, dir.name),
              cacheMap,
              config,
              rootInfo,
              currentDepth + 1,
              maxDepth,
              nestedDepth + 1
            )
        );
        const nestedResults = await asyncPool(8, tasks);
        results = results.concat(nestedResults.flat());
      }
      return results;
    }

    const tasks = subDirs.map(
      (dir) => () =>
        scanDirectory(
          path.join(currentDir, dir.name),
          cacheMap,
          config,
          rootInfo,
          currentDepth + 1,
          maxDepth,
          nestedDepth
        )
    );
    const results = await asyncPool(8, tasks);
    return results.flat();
  } catch (err: unknown) {
    console.error(`Fehler beim Scannen von ${currentDir}: ${getErrorMessage(err)}`);
    return [];
  }
}

async function writeCatalogAtomic(outputFile: string, list: MultiRootCatalogEntryInput[]): Promise<void> {
  list.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'de', { sensitivity: 'base' }));
  await writeJsonAtomicAsync(outputFile, wrapCatalogEnvelope(list as unknown as Array<Record<string, unknown>>));
}

function resolveRootForDir(absDir: string, roots: readonly ScannerArchiveRoot[]): ScannerArchiveRoot {
  const matched = roots.find((r) => isNormalizedPathInsideDir(absDir, r.absPath));
  return matched || roots[0];
}

function buildCacheMapFromCatalog(
  oldData: readonly MultiRootCatalogEntryInput[]
): Map<string, MultiRootCatalogEntryInput> {
  const cacheMap = new Map<string, MultiRootCatalogEntryInput>();
  for (const item of oldData) {
    if (!item?.path) continue;
    const primaryAbs = path.resolve(APP_DIR, item.primaryPath || item.path);
    if (!item.hasMultipleArchiveRoots && !item.archiveOffline) {
      cacheMap.set(normalizePathKey(primaryAbs), item);
    }
  }
  return cacheMap;
}

async function runSingleScan(config: ScannerResolvedConfig, singleTarget: string): Promise<void> {
  const metaDir = path.join(singleTarget, META_FOLDER_NAME);
  let existingList: MultiRootCatalogEntryInput[] = [];
  if (existsSync(config.OUTPUT_FILE) || existsSync(`${config.OUTPUT_FILE}.bak`)) {
    const readRes = await readJsonWithBackupAsync(config.OUTPUT_FILE, {
      fallback: { items: [] },
      validator: validateCatalogJson,
    });
    existingList = Array.isArray(readRes.result?.items) ? (readRes.result.items as MultiRootCatalogEntryInput[]) : [];
  }

  if (!existsSync(metaDir)) {
    return;
  }

  const targetRoot = resolveRootForDir(singleTarget, config.ROOTS);
  const targetKey = normalizePathKey(singleTarget);
  const existingForTarget =
    existingList.find((i) => normalizePathKey(path.resolve(APP_DIR, i.primaryPath || i.path || '')) === targetKey) ||
    null;
  const parsed = await parseSoftwareMetadata(singleTarget, metaDir, config, targetRoot, existingForTarget);
  await resolvePendingMsiFingerprints([parsed as unknown as CatalogEntryWithPendingMsi]);
  const parsedKeys = buildSoftwareMergeKeys(parsed);

  const unrelatedEntries: MultiRootCatalogEntryInput[] = [];
  const relatedExisting: MultiRootCatalogEntryInput[] = [];

  for (const item of existingList) {
    const itemPrimaryKey = normalizePathKey(path.resolve(APP_DIR, item.primaryPath || item.path || ''));
    const hasAltMatch = Array.isArray(item.alternatePaths)
      ? item.alternatePaths.some((a) => normalizePathKey(path.resolve(APP_DIR, a.path || '')) === targetKey)
      : false;
    const itemKeys = buildSoftwareMergeKeys(item);
    const pkgMatch = Boolean(
      parsedKeys.packageKey && itemKeys.packageKey && parsedKeys.packageKey === itemKeys.packageKey
    );
    const nameMatch = Boolean(parsedKeys.nameKey && itemKeys.nameKey && parsedKeys.nameKey === itemKeys.nameKey);

    if (itemPrimaryKey === targetKey || hasAltMatch || pkgMatch || nameMatch) {
      relatedExisting.push(item);
    } else {
      unrelatedEntries.push(item);
    }
  }

  // Bei Multi-Root-Kollisionen: andere erreichbare Wurzeln dieses Programms neu parsen, Offline-Wurzeln aus Cache bewahren
  const scannedByRoot = new Map<number, MultiRootCatalogEntryInput[]>([[targetRoot.index, [parsed]]]);
  const offlineIndices = new Set<number>();

  for (const oldItem of relatedExisting) {
    const candidateSources = [
      { path: oldItem.primaryPath || oldItem.path, rootIndex: oldItem.archiveRootIndex ?? 0 },
      ...(Array.isArray(oldItem.alternatePaths) ? oldItem.alternatePaths : []),
    ];

    for (const src of candidateSources) {
      if (!src?.path) continue;
      const absOther = path.resolve(APP_DIR, src.path);
      if (normalizePathKey(absOther) === targetKey) continue;

      const rootIdx = typeof src.rootIndex === 'number' ? src.rootIndex : 0;
      const rInfo = config.ROOTS[rootIdx] || resolveRootForDir(absOther, config.ROOTS);
      if (!isDirReachable(rInfo.absPath)) {
        offlineIndices.add(rInfo.index);
        continue;
      }

      const otherMeta = path.join(absOther, META_FOLDER_NAME);
      if (existsSync(otherMeta)) {
        const otherParsed = await parseSoftwareMetadata(absOther, otherMeta, config, rInfo, oldItem);
        const bucket = scannedByRoot.get(rInfo.index);
        if (bucket) {
          bucket.push(otherParsed);
        } else {
          scannedByRoot.set(rInfo.index, [otherParsed]);
        }
      }
    }
  }

  const mergedGroup = mergeMultiRootCatalogEntries(scannedByRoot, {
    existingEntries: relatedExisting,
    offlineRootIndices: Array.from(offlineIndices),
    roots: config.ROOTS,
  });
  await resolvePendingMsiFingerprints(mergedGroup as unknown as CatalogEntryWithPendingMsi[]);

  const nextList: MultiRootCatalogEntryInput[] = [...unrelatedEntries, ...mergedGroup];
  await writeCatalogAtomic(config.OUTPUT_FILE, nextList);
  console.log(`SINGLE_OK:${mergedGroup[0]?.id || parsed.id}`);
}

async function run(): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const config = await loadConfig();

  if (config.ROOTS.length === 0) {
    if (!SINGLE_TARGET) {
      await writeCatalogAtomic(config.OUTPUT_FILE, []);
    }
    console.log('Kein Archiv-Pfad konfiguriert - Archiv-Scan uebersprungen.');
    return;
  }

  // Blitzschneller Einzelordner-Rescan (z. B. direkt nach Web-Download)
  if (SINGLE_TARGET) {
    await runSingleScan(config, SINGLE_TARGET);
    return;
  }

  const LOCK_FILE = path.join(DATA_DIR, 'scan.lock');

  if (existsSync(LOCK_FILE)) {
    try {
      const lockTime = Number.parseInt(await fs.readFile(LOCK_FILE, 'utf-8'), 10);
      if (Date.now() - lockTime > 10 * 60 * 1000) {
        await fs.unlink(LOCK_FILE);
      } else {
        console.error('LOCKED: Ein Scan laeuft bereits!');
        process.exit(1);
      }
    } catch (e: unknown) {
      console.error(`LOCKED: Fehler beim Lesen der Lock-Datei! Details: ${getErrorMessage(e)}`);
      process.exit(1);
    }
  }

  try {
    await fs.writeFile(LOCK_FILE, Date.now().toString(), 'utf-8');
    process.stdout.write(`SCAN_START:${config.ROOTS.map((r) => r.label).join(', ')}\n`);

    const startTime = Date.now();
    let oldData: MultiRootCatalogEntryInput[] = [];
    if (existsSync(config.OUTPUT_FILE) || existsSync(`${config.OUTPUT_FILE}.bak`)) {
      const readRes = await readJsonWithBackupAsync(config.OUTPUT_FILE, {
        fallback: { items: [] },
        validator: validateCatalogJson,
        onRecover: ({ reason }) => {
          console.warn(`scanner: catalog.json aus .bak wiederhergestellt (${reason})`);
        },
      });
      oldData = Array.isArray(readRes.result?.items) ? (readRes.result.items as MultiRootCatalogEntryInput[]) : [];
      if (!readRes.ok && readRes.error) {
        console.error(`Fehler beim Laden des alten Katalogs: ${readRes.error}`);
      }
    }

    const cacheMap = buildCacheMapFromCatalog(oldData);
    const scannedByRoot = new Map<number, MultiRootCatalogEntryInput[]>();
    const offlineRootIndices: number[] = [];

    if (IS_UPDATE) {
      // Nur bekannte Eintraege aus erreichbaren Wurzeln aktualisieren
      for (const root of config.ROOTS) {
        if (!isDirReachable(root.absPath)) {
          console.log(`SCAN_OFFLINE:${JSON.stringify({ index: root.index, path: root.rawPath, label: root.label })}`);
          offlineRootIndices.push(root.index);
          continue;
        }
        scannedByRoot.set(root.index, []);
      }

      const seenDirs = new Set<string>();
      for (const item of oldData) {
        const candidates = [
          { path: item.primaryPath || item.path, rootIndex: item.archiveRootIndex ?? 0 },
          ...(Array.isArray(item.alternatePaths) ? item.alternatePaths : []),
        ];
        for (const cand of candidates) {
          if (!cand?.path) continue;
          const absDir = path.resolve(APP_DIR, cand.path);
          const dKey = normalizePathKey(absDir);
          if (seenDirs.has(dKey)) continue;
          seenDirs.add(dKey);

          const rootIdx = typeof cand.rootIndex === 'number' ? cand.rootIndex : 0;
          const root = config.ROOTS[rootIdx] || resolveRootForDir(absDir, config.ROOTS);
          if (offlineRootIndices.includes(root.index)) continue;
          if (!existsSync(absDir)) continue;

          process.stdout.write(`SCAN_DIR:${absDir}\n`);
          const metaPath = path.join(absDir, META_FOLDER_NAME);
          if (existsSync(metaPath)) {
            const parsed = await parseSoftwareMetadata(absDir, metaPath, config, root, cacheMap.get(dKey) || item);
            const bucket = scannedByRoot.get(root.index);
            if (bucket) {
              bucket.push(parsed);
            } else {
              scannedByRoot.set(root.index, [parsed]);
            }
          }
        }
      }
    } else {
      for (const root of config.ROOTS) {
        if (!isDirReachable(root.absPath)) {
          console.log(`SCAN_OFFLINE:${JSON.stringify({ index: root.index, path: root.rawPath, label: root.label })}`);
          offlineRootIndices.push(root.index);
          continue;
        }
        process.stdout.write(`SCAN_ROOT:${root.rawPath}\n`);
        const entries = await scanDirectory(root.absPath, cacheMap, config, root);
        scannedByRoot.set(root.index, entries);
      }
    }

    const softwareList = mergeMultiRootCatalogEntries(scannedByRoot, {
      existingEntries: oldData,
      offlineRootIndices,
      roots: config.ROOTS,
    });
    await resolvePendingMsiFingerprints(softwareList as unknown as CatalogEntryWithPendingMsi[]);

    await writeCatalogAtomic(config.OUTPUT_FILE, softwareList);
    const duration = ((Date.now() - startTime) / 1000).toFixed(2);
    console.log(`Fertig! ${softwareList.length} Programme erfasst in ${duration}s.`);
  } finally {
    if (existsSync(LOCK_FILE)) {
      await fs
        .unlink(LOCK_FILE)
        .catch((e: unknown) => console.error(`Konnte Lock-Datei nicht loeschen: ${getErrorMessage(e)}`));
    }
  }
}

void run();
