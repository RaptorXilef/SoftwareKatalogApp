/**
 * Reine Hilfsfunktionen fuer das Multi-Root-Archiv-System
 * (ohne Node/Electron-Abhaengigkeiten, fuer Main, Scanner, Renderer & Tests nutzbar).
 */

import {
  type BinaryFingerprint,
  mergeProviderBindings,
  normalizeRejectedBindings,
  type ProviderBindingLike,
  type RejectedBindingLike,
} from './multi-provider-logic.ts';
import { compareVersions, extractVersion } from './version.ts';

const STANDARD_ARCHIVE_FILE_EXTENSIONS: readonly string[] = Object.freeze(['.zip', '.7z', '.rar']);
export const DEFAULT_AUTO_EXTENSIONS: readonly string[] = Object.freeze(['.exe', '.msi', '.zip', '.7z', '.rar']);

/**
 * Prueft, ob ein Dateiname eine unterstuetzte Standard-Archivendung (.zip, .7z, .rar) besitzt.
 */
export function isStandardArchiveFile(fileNameOrPath: string | null | undefined): boolean {
  const clean = String(fileNameOrPath || '')
    .trim()
    .toLowerCase();
  if (!clean) return false;
  return STANDARD_ARCHIVE_FILE_EXTENSIONS.some((ext) => clean.endsWith(ext));
}

export interface PathNormalizationOptions {
  platform?: string;
}

export interface ArchivePathsConfigInput {
  archivePaths?: unknown;
  targetPath?: unknown;
}

export interface SoftwareMergeKeyInput {
  packageId?: string | null;
  wingetId?: string | null;
  name?: string | null;
}

export interface SoftwareMergeKeys {
  packageKey: string;
  nameKey: string;
}

interface ArchiveLinkInput {
  label?: unknown;
  url?: unknown;
}

interface ArchiveLink {
  label: string;
  url: string;
}

interface ArchiveRootMeta {
  index: number;
  rawPath: string;
  absPath?: string;
  label?: string;
}

interface ArchiveFileSource {
  rootIndex: number;
  rootLabel: string;
  rootPath: string;
  offline: boolean;
}

interface ArchiveFileSourceInput {
  rootIndex?: number;
  rootLabel?: string;
  rootPath?: string;
  offline?: boolean;
}

interface ArchiveAlternatePath {
  rootIndex: number;
  rootLabel: string;
  rootPath: string;
  rootAbsPath: string;
  path: string;
  offline: boolean;
  hasPinnedLast: boolean;
}

interface ArchiveAlternatePathInput {
  rootIndex?: number;
  rootLabel?: string;
  rootPath?: string;
  rootAbsPath?: string;
  path?: string;
  offline?: boolean;
  hasPinnedLast?: boolean;
}

export interface MultiRootCatalogEntryInput {
  id?: string;
  name?: string;
  detectedName?: string | null;
  matchAliases?: string[];
  path?: string;
  primaryPath?: string;
  archiveRootIndex?: number;
  archiveRootLabel?: string;
  archiveRootPath?: string;
  archiveRootAbsPath?: string;
  archiveOffline?: boolean;
  hasMultipleArchiveRoots?: boolean;
  lastFiles?: string[];
  lastFileSources?: Record<string, ArchiveFileSourceInput | undefined>;
  alternatePaths?: ArchiveAlternatePathInput[];
  description?: string | null;
  icon?: string | null;
  screenshots?: string[];
  os?: string[];
  mainCategory?: string | null;
  subCategories?: string[];
  hasPinnedLast?: boolean;
  searchNames?: string[];
  installPaths?: string[];
  autoPaths?: string[];
  softwareType?: string;
  installMode?: string;
  silentArgs?: string | null;
  innoInfFile?: string | null;
  innoInfExists?: boolean;
  webSourceType?: string;
  packageManager?: string | null;
  packageId?: string | null;
  wingetId?: string | null;
  keepAllVersions?: boolean;
  links?: readonly (ArchiveLinkInput | null | undefined)[];
  formats?: string[];
  hiddenCategory?: string | null;
  addedAt?: number;
  updatedAt?: number;
  scanMtime?: number;
  binaryFingerprint?: BinaryFingerprint | Record<string, unknown> | null;
  pinnedProvider?: string | null;
  rejectedBindings?: readonly (RejectedBindingLike | null | undefined)[] | null;
  providerBindings?: readonly (ProviderBindingLike | null | undefined)[] | null;
  githubAssetPattern?: string | null;
  webVersionUrl?: string | null;
  webVersionPrefix?: string | null;
  webVersionSuffix?: string | null;
  downloadUrl?: string | null;
  dlPrefix?: string | null;
  dlSuffix?: string | null;
  webVersion?: string | null;
}

export interface MergedMultiRootCatalogEntry extends MultiRootCatalogEntryInput {
  primaryPath: string;
  archiveRootIndex: number;
  archiveRootLabel: string;
  archiveRootPath: string;
  archiveRootAbsPath: string;
  archiveOffline: boolean;
  hasMultipleArchiveRoots: boolean;
  lastFiles: string[];
  lastFileSources: Record<string, ArchiveFileSource>;
  screenshots: string[];
  links: ArchiveLink[];
  alternatePaths: ArchiveAlternatePath[];
}

export type ScannedCatalogByRoot<T extends MultiRootCatalogEntryInput = MultiRootCatalogEntryInput> =
  | Pick<ReadonlyMap<number, readonly T[]>, 'get' | 'keys'>
  | Record<number, readonly T[] | undefined>
  | readonly (readonly T[] | undefined)[];

export interface MergeMultiRootOptions<TExisting extends MultiRootCatalogEntryInput = MultiRootCatalogEntryInput> {
  existingEntries?: readonly TExisting[];
  offlineRootIndices?: readonly number[];
  roots?: readonly ArchiveRootMeta[];
}

export interface SortableArchiveFileSource {
  offline?: boolean;
}

export interface ArchivePathCandidateItem {
  primaryPath?: string | null;
  path?: string | null;
  archiveRootIndex?: number | null;
  archiveRootAbsPath?: string | null;
  archiveOffline?: boolean;
  alternatePaths?: readonly (ArchiveAlternatePathInput | null | undefined)[] | null;
}

export interface ResolveBestArchivePathOptions {
  archiveRoots?: readonly string[];
  pathExists?: (p: string) => boolean;
}

export interface MultiRootFileLabelSource {
  rootIndex?: number;
  rootLabel?: string;
  offline?: boolean;
}

type StringFallbackField =
  | 'detectedName'
  | 'description'
  | 'icon'
  | 'packageManager'
  | 'packageId'
  | 'wingetId'
  | 'mainCategory'
  | 'hiddenCategory'
  | 'silentArgs'
  | 'innoInfFile'
  | 'githubAssetPattern'
  | 'webVersionUrl'
  | 'webVersionPrefix'
  | 'webVersionSuffix'
  | 'downloadUrl'
  | 'dlPrefix'
  | 'dlSuffix'
  | 'webVersion';

type ArrayMergeField =
  | 'subCategories'
  | 'formats'
  | 'os'
  | 'searchNames'
  | 'matchAliases'
  | 'installPaths'
  | 'autoPaths';

interface WorkingMultiRootCatalogEntry extends Omit<MergedMultiRootCatalogEntry, 'hasMultipleArchiveRoots'> {
  hasMultipleArchiveRoots?: boolean;
}

interface MergedEntryGroup {
  primary: WorkingMultiRootCatalogEntry;
  sources: ArchiveAlternatePath[];
}

function isReadonlyArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function getDefaultPlatform(): string {
  const proc = (globalThis as { process?: { platform?: string } }).process;
  return typeof proc?.platform === 'string' ? proc.platform : 'win32';
}

/**
 * Normalisiert einen Pfad fuer Vergleiche (Separatoren, Trim, Windows-Case).
 */
export function normalizePathKey(
  rawPath: string | null | undefined,
  { platform = getDefaultPlatform() }: PathNormalizationOptions = {}
): string {
  let cleaned = String(rawPath || '').trim();
  if (!cleaned) return '';

  const isWin = platform === 'win32';
  const hasUncPrefix = isWin && cleaned.startsWith('\\\\');

  if (isWin) {
    cleaned = cleaned.replace(/\/+/g, '\\');
    cleaned = hasUncPrefix ? `\\\\${cleaned.slice(2).replace(/\\+/g, '\\')}` : cleaned.replace(/\\+/g, '\\');
    // Trailing Backslash entfernen, ausser bei "C:\"
    if (cleaned.length > 3 || (cleaned.length > 1 && cleaned[1] !== ':')) {
      cleaned = cleaned.replace(/\\+$/, '');
    }
    return cleaned.toLowerCase();
  }

  cleaned = cleaned.replace(/\/+/g, '/');
  if (cleaned.length > 1) {
    cleaned = cleaned.replace(/\/+$/, '');
  }
  return cleaned;
}

/**
 * Migriert und normalisiert `archivePaths` aus beliebigen Config-Objekten.
 * Behaelt Prioritaetsreihenfolge bei, entfernt Leer- und Duplikat-Eintraege.
 * Eine leere Liste (`[]`) ist explizit gueltig (Betrieb ohne Software-Archiv).
 * Abwaertskompatibilitaet: `{ targetPath: '...' }` -> `['...']`.
 */
export function normalizeArchivePaths(
  rawConfig: ArchivePathsConfigInput | null | undefined,
  opts: PathNormalizationOptions = {}
): string[] {
  const candidates: string[] = [];

  if (isReadonlyArray(rawConfig?.archivePaths)) {
    for (const entry of rawConfig.archivePaths) {
      if (typeof entry === 'string' && entry.trim()) {
        candidates.push(entry.trim());
      }
    }
  } else if (typeof rawConfig?.targetPath === 'string' && rawConfig.targetPath.trim()) {
    candidates.push(rawConfig.targetPath.trim());
  }

  if (candidates.length === 0) {
    return [];
  }

  const seen = new Set<string>();
  const result: string[] = [];
  for (const p of candidates) {
    const key = normalizePathKey(p, opts);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(p);
  }

  return result;
}

/**
 * Prueft, ob mindestens ein Archiv-Pfad in der Konfiguration hinterlegt ist.
 */
export function hasConfiguredArchive(
  rawConfig: ArchivePathsConfigInput | null | undefined,
  opts: PathNormalizationOptions = {}
): boolean {
  return normalizeArchivePaths(rawConfig, opts).length > 0;
}

/**
 * Erzeugt ein kompaktes, sprechendes Label fuer einen Archiv-Wurzelpfad.
 */
export function getArchiveRootLabel(rootPath: string | null | undefined, index = 0): string {
  const raw = String(rootPath || '').trim();
  if (!raw) return `Archiv ${index + 1}`;

  // UNC-Pfad: \\Server\Freigabe\...
  if (raw.startsWith('\\\\') || raw.startsWith('//')) {
    const parts = raw
      .replace(/^[\\/]+/, '')
      .split(/[\\/]+/)
      .filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0]}/${parts[1]}`.slice(0, 28);
    }
    if (parts.length === 1) return parts[0].slice(0, 28);
  }

  const parts = raw.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) return `Archiv ${index + 1}`;

  // Laufwerkspfad unter Windows (z. B. D:\SoftwareArchiv -> D:\SoftwareArchiv)
  if (/^[a-z]:$/i.test(parts[0])) {
    if (parts.length === 1) return parts[0].toUpperCase();
    return `${parts[0].toUpperCase()}\\${parts[parts.length - 1]}`.slice(0, 28);
  }

  return parts[parts.length - 1].slice(0, 28);
}

/**
 * Pure Pfad-Containment-Pruefung (erwartet idealerweise bereits aufgeloeste Pfade).
 */
export function isNormalizedPathInsideDir(
  targetPath: string | null | undefined,
  baseDir: string | null | undefined,
  opts: PathNormalizationOptions = {}
): boolean {
  const normTarget = normalizePathKey(targetPath, opts);
  const normBase = normalizePathKey(baseDir, opts);
  if (!normTarget || !normBase) return false;

  const isWin = (opts.platform || getDefaultPlatform()) === 'win32';
  const sep = isWin ? '\\' : '/';
  const targetWithSep = normTarget.endsWith(sep) ? normTarget : `${normTarget}${sep}`;
  const baseWithSep = normBase.endsWith(sep) ? normBase : `${normBase}${sep}`;
  return targetWithSep.startsWith(baseWithSep);
}

/**
 * Normalisiert einen Softwarenamen fuer robusten Duplikat-Abgleich ueber mehrere Archiv-Wurzeln.
 */
function normalizeSoftwareNameKey(name: string | null | undefined): string {
  return String(name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Liefert eindeutige Schluessel fuer das Matching derselben Software ueber Archiv-Orte hinweg.
 */
export function buildSoftwareMergeKeys(entry: SoftwareMergeKeyInput | null | undefined): SoftwareMergeKeys {
  const rawPid = String(entry?.packageId || entry?.wingetId || '')
    .trim()
    .toLowerCase();
  const normName = normalizeSoftwareNameKey(entry?.name || '');
  return {
    packageKey: rawPid ? `pid:${rawPid}` : '',
    nameKey: normName ? `name:${normName}` : '',
  };
}

function mergeUniqueStrings(
  baseArr: readonly unknown[] | null | undefined,
  extraArr: readonly unknown[] | null | undefined,
  normalizeFn: (value: string) => string = (x) => String(x || '')
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const list of [baseArr, extraArr]) {
    if (!isReadonlyArray(list)) continue;
    for (const item of list) {
      if (typeof item !== 'string' || !item.trim()) continue;
      const key = normalizeFn(item);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      result.push(item);
    }
  }
  return result;
}

function mergeUniqueLinks(
  baseLinks: readonly (ArchiveLinkInput | null | undefined)[] | null | undefined,
  extraLinks: readonly (ArchiveLinkInput | null | undefined)[] | null | undefined
): ArchiveLink[] {
  const result: ArchiveLink[] = [];
  const seen = new Set<string>();
  for (const list of [baseLinks, extraLinks]) {
    if (!isReadonlyArray(list)) continue;
    for (const link of list) {
      if (!link || typeof link !== 'object') continue;
      const url = String(link.url || '').trim();
      if (!url) continue;
      const key = url.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ label: String(link.label || url), url });
    }
  }
  return result;
}

function extractCachedSlicesFromExisting(
  existingEntries: readonly MultiRootCatalogEntryInput[],
  offlineSet: ReadonlySet<number>,
  roots: readonly ArchiveRootMeta[]
): Map<number, MultiRootCatalogEntryInput[]> {
  const offlineSlices = new Map<number, MultiRootCatalogEntryInput[]>();
  if (!isReadonlyArray(existingEntries) || offlineSet.size === 0) return offlineSlices;

  const pushSlice = (rootIdx: number, slice: MultiRootCatalogEntryInput): void => {
    let list = offlineSlices.get(rootIdx);
    if (!list) {
      list = [];
      offlineSlices.set(rootIdx, list);
    }
    list.push(slice);
  };

  for (const entry of existingEntries) {
    if (!entry || typeof entry !== 'object') continue;
    const sourcesMap: Record<string, ArchiveFileSourceInput | undefined> =
      entry.lastFileSources && typeof entry.lastFileSources === 'object' ? entry.lastFileSources : {};

    const entryPrimaryRoot =
      typeof entry.archiveRootIndex === 'number' && Number.isInteger(entry.archiveRootIndex)
        ? entry.archiveRootIndex
        : 0;
    if (offlineSet.has(entryPrimaryRoot)) {
      const rootMeta = roots[entryPrimaryRoot];
      const primaryPath = entry.primaryPath || entry.path || '';
      const hasExplicitSources = Object.keys(sourcesMap).length > 0;
      const primaryFiles = (entry.lastFiles || []).filter((f) => {
        if (!hasExplicitSources) return true;
        const meta = sourcesMap[f];
        return !meta || meta.rootIndex === entryPrimaryRoot;
      });
      const primaryFileSources: Record<string, ArchiveFileSource> = {};
      for (const f of primaryFiles) {
        const src = sourcesMap[f];
        primaryFileSources[f] = {
          rootIndex: entryPrimaryRoot,
          rootLabel:
            src?.rootLabel ||
            entry.archiveRootLabel ||
            rootMeta?.label ||
            getArchiveRootLabel(rootMeta?.rawPath || '', entryPrimaryRoot),
          rootPath: src?.rootPath || entry.archiveRootPath || rootMeta?.rawPath || '',
          offline: true,
        };
      }

      pushSlice(entryPrimaryRoot, {
        ...entry,
        path: primaryPath,
        primaryPath,
        archiveRootIndex: entryPrimaryRoot,
        archiveRootLabel:
          entry.archiveRootLabel || rootMeta?.label || getArchiveRootLabel(rootMeta?.rawPath || '', entryPrimaryRoot),
        archiveRootPath: entry.archiveRootPath || rootMeta?.rawPath || '',
        archiveRootAbsPath: entry.archiveRootAbsPath || rootMeta?.absPath || '',
        lastFiles: primaryFiles,
        lastFileSources: primaryFileSources,
        alternatePaths: [],
        archiveOffline: true,
      });
    }

    // Auch sekundaere Archiv-Orte bewahren, die in einem Offline-Root liegen
    if (isReadonlyArray(entry.alternatePaths)) {
      for (const alt of entry.alternatePaths) {
        if (!alt || typeof alt.rootIndex !== 'number' || !offlineSet.has(alt.rootIndex)) continue;
        const rootMeta = roots[alt.rootIndex];
        const altFiles = (entry.lastFiles || []).filter((f) => sourcesMap[f]?.rootIndex === alt.rootIndex);
        const altFileSources: Record<string, ArchiveFileSource> = {};
        for (const f of altFiles) {
          const src = sourcesMap[f];
          altFileSources[f] = {
            rootIndex: alt.rootIndex,
            rootLabel:
              src?.rootLabel ||
              alt.rootLabel ||
              rootMeta?.label ||
              getArchiveRootLabel(alt.rootPath || '', alt.rootIndex),
            rootPath: src?.rootPath || alt.rootPath || rootMeta?.rawPath || '',
            offline: true,
          };
        }

        pushSlice(alt.rootIndex, {
          id: entry.id,
          name: entry.name,
          path: alt.path,
          primaryPath: alt.path,
          archiveRootIndex: alt.rootIndex,
          archiveRootLabel: alt.rootLabel || rootMeta?.label || getArchiveRootLabel(alt.rootPath || '', alt.rootIndex),
          archiveRootPath: alt.rootPath || rootMeta?.rawPath || '',
          archiveRootAbsPath: alt.rootAbsPath || rootMeta?.absPath || '',
          description: '',
          icon: null,
          screenshots: [],
          os: entry.os || [],
          mainCategory: entry.mainCategory || '',
          subCategories: entry.subCategories || [],
          lastFiles: altFiles,
          lastFileSources: altFileSources,
          hasPinnedLast: Boolean(alt.hasPinnedLast),
          searchNames: entry.searchNames || [],
          ...(entry.detectedName ? { detectedName: entry.detectedName } : {}),
          matchAliases: entry.matchAliases || [],
          installPaths: entry.installPaths || [],
          autoPaths: entry.autoPaths || [],
          softwareType: entry.softwareType || 'default',
          installMode: entry.installMode || 'interactive',
          silentArgs: entry.silentArgs || '',
          innoInfFile: entry.innoInfFile || '',
          innoInfExists: Boolean(entry.innoInfExists),
          webSourceType: entry.webSourceType || 'none',
          packageManager: entry.packageManager || '',
          packageId: entry.packageId || '',
          wingetId: entry.wingetId || '',
          keepAllVersions: Boolean(entry.keepAllVersions),
          links: [],
          formats: entry.formats || [],
          hiddenCategory: entry.hiddenCategory || '',
          addedAt: entry.addedAt || 0,
          updatedAt: entry.updatedAt || 0,
          scanMtime: 0,
          archiveOffline: true,
        });
      }
    }
  }

  return offlineSlices;
}

const STRING_FALLBACK_FIELDS: readonly StringFallbackField[] = [
  'detectedName',
  'description',
  'icon',
  'packageManager',
  'packageId',
  'wingetId',
  'mainCategory',
  'hiddenCategory',
  'silentArgs',
  'innoInfFile',
  'githubAssetPattern',
  'webVersionUrl',
  'webVersionPrefix',
  'webVersionSuffix',
  'downloadUrl',
  'dlPrefix',
  'dlSuffix',
  'webVersion',
];

const ARRAY_MERGE_FIELDS: readonly ArrayMergeField[] = [
  'subCategories',
  'formats',
  'os',
  'searchNames',
  'matchAliases',
  'installPaths',
  'autoPaths',
];

function isMapLikeCatalog(
  value: ScannedCatalogByRoot<MultiRootCatalogEntryInput> | null | undefined
): value is Pick<ReadonlyMap<number, readonly MultiRootCatalogEntryInput[]>, 'get' | 'keys'> {
  return Boolean(value && typeof value === 'object' && 'get' in value && typeof value.get === 'function');
}

/**
 * Fuehrt gescannte Software-Eintraege aus mehreren Archiv-Wurzeln in Prioritaetsreihenfolge zusammen.
 */
export function mergeMultiRootCatalogEntries<TExisting extends MultiRootCatalogEntryInput = MultiRootCatalogEntryInput>(
  scannedByRoot: ScannedCatalogByRoot<MultiRootCatalogEntryInput> | null | undefined,
  { existingEntries = [], offlineRootIndices = [], roots = [] }: MergeMultiRootOptions<TExisting> = {}
): MergedMultiRootCatalogEntry[] {
  const offlineSet = new Set<number>(isReadonlyArray(offlineRootIndices) ? offlineRootIndices : []);
  const offlineSlices = extractCachedSlicesFromExisting(existingEntries, offlineSet, roots);

  const getRootEntries = (idx: number): readonly MultiRootCatalogEntryInput[] => {
    if (offlineSet.has(idx)) return offlineSlices.get(idx) || [];
    if (isMapLikeCatalog(scannedByRoot)) {
      return scannedByRoot.get(idx) || [];
    }
    if (isReadonlyArray(scannedByRoot)) return scannedByRoot[idx] || [];
    if (scannedByRoot && typeof scannedByRoot === 'object') return scannedByRoot[idx] || [];
    return [];
  };

  let maxRootIndex = roots.length - 1;
  if (isMapLikeCatalog(scannedByRoot)) {
    for (const k of scannedByRoot.keys()) maxRootIndex = Math.max(maxRootIndex, Number(k));
  } else if (isReadonlyArray(scannedByRoot)) {
    maxRootIndex = Math.max(maxRootIndex, scannedByRoot.length - 1);
  } else if (scannedByRoot && typeof scannedByRoot === 'object') {
    for (const k of Object.keys(scannedByRoot)) maxRootIndex = Math.max(maxRootIndex, Number(k));
  }
  for (const idx of offlineSet) {
    maxRootIndex = Math.max(maxRootIndex, Number(idx));
  }

  const groups: MergedEntryGroup[] = [];
  const byPackageKey = new Map<string, number>();
  const byNameKey = new Map<string, number>();

  for (let rootIdx = 0; rootIdx <= maxRootIndex; rootIdx++) {
    const entries = getRootEntries(rootIdx);
    const rootMeta: ArchiveRootMeta = roots[rootIdx] || {
      index: rootIdx,
      rawPath: '',
      absPath: '',
      label: `Archiv ${rootIdx + 1}`,
    };
    const isRootOffline = offlineSet.has(rootIdx);

    for (const rawEntry of entries) {
      if (!rawEntry || typeof rawEntry !== 'object') continue;

      const rootLabel =
        rawEntry.archiveRootLabel || rootMeta.label || getArchiveRootLabel(rootMeta.rawPath || '', rootIdx);
      const rootPath = rawEntry.archiveRootPath || rootMeta.rawPath || '';
      const rootAbsPath = rawEntry.archiveRootAbsPath || rootMeta.absPath || '';
      const entryOffline = Boolean(isRootOffline || rawEntry.archiveOffline);

      const { packageKey, nameKey } = buildSoftwareMergeKeys(rawEntry);
      let groupIdx = -1;
      const pkgMatch = packageKey ? byPackageKey.get(packageKey) : undefined;
      const nameMatch = pkgMatch === undefined && nameKey ? byNameKey.get(nameKey) : undefined;
      if (pkgMatch !== undefined) {
        groupIdx = pkgMatch;
      } else if (nameMatch !== undefined) {
        groupIdx = nameMatch;
      }

      const sourceInfo: ArchiveAlternatePath = {
        rootIndex: rootIdx,
        rootLabel,
        rootPath,
        rootAbsPath,
        path: rawEntry.primaryPath || rawEntry.path || '',
        offline: entryOffline,
        hasPinnedLast: Boolean(rawEntry.hasPinnedLast),
      };

      const rawFiles = isReadonlyArray(rawEntry.lastFiles) ? rawEntry.lastFiles : [];
      const rawFileSources: Record<string, ArchiveFileSourceInput | undefined> =
        rawEntry.lastFileSources && typeof rawEntry.lastFileSources === 'object' ? rawEntry.lastFileSources : {};

      if (groupIdx === -1) {
        const cloned: WorkingMultiRootCatalogEntry = {
          ...rawEntry,
          primaryPath: rawEntry.primaryPath || rawEntry.path || '',
          archiveRootIndex: rootIdx,
          archiveRootLabel: rootLabel,
          archiveRootPath: rootPath,
          archiveRootAbsPath: rootAbsPath,
          archiveOffline: entryOffline,
          lastFiles: [...rawFiles],
          lastFileSources: {},
          screenshots: [...(rawEntry.screenshots || [])],
          links: mergeUniqueLinks(rawEntry.links || [], []),
          alternatePaths: [],
        };

        for (const f of cloned.lastFiles) {
          const existingSrc = rawFileSources[f];
          cloned.lastFileSources[f] = {
            rootIndex: existingSrc?.rootIndex ?? rootIdx,
            rootLabel: existingSrc?.rootLabel || rootLabel,
            rootPath: existingSrc?.rootPath || rootPath,
            offline: Boolean(entryOffline || existingSrc?.offline),
          };
        }

        const newIdx = groups.length;
        groups.push({ primary: cloned, sources: [sourceInfo] });
        if (packageKey && !byPackageKey.has(packageKey)) byPackageKey.set(packageKey, newIdx);
        if (nameKey && !byNameKey.has(nameKey)) byNameKey.set(nameKey, newIdx);
      } else {
        const group = groups[groupIdx];
        const primary = group.primary;

        // Duplikate im selben Root nicht als alternatePath doppeln, sondern nur zusammenfuehren
        const alreadyHasSource = group.sources.some(
          (s) => s.rootIndex === rootIdx && normalizePathKey(s.path) === normalizePathKey(sourceInfo.path)
        );
        if (!alreadyHasSource) {
          group.sources.push(sourceInfo);
          primary.alternatePaths.push(sourceInfo);
        }

        // Dateien zusammenfuehren mit Herkunfts-Kennzeichnung
        const seenFileKeys = new Set(primary.lastFiles.map((f) => normalizePathKey(f)));
        for (const f of rawFiles) {
          const fKey = normalizePathKey(f);
          if (!fKey) continue;
          const existingSrc = rawFileSources[f];
          if (!seenFileKeys.has(fKey)) {
            seenFileKeys.add(fKey);
            primary.lastFiles.push(f);
          }
          if (!primary.lastFileSources[f]) {
            primary.lastFileSources[f] = {
              rootIndex: existingSrc?.rootIndex ?? rootIdx,
              rootLabel: existingSrc?.rootLabel || rootLabel,
              rootPath: existingSrc?.rootPath || rootPath,
              offline: Boolean(entryOffline || existingSrc?.offline),
            };
          }
        }

        // Screenshots, Links & fehlende Metadaten aus nachrangigem Archiv-Ort ergaenzen
        primary.screenshots = mergeUniqueStrings(primary.screenshots, rawEntry.screenshots, (p) => normalizePathKey(p));
        primary.links = mergeUniqueLinks(primary.links, rawEntry.links);
        primary.hasPinnedLast = Boolean(primary.hasPinnedLast || rawEntry.hasPinnedLast);
        primary.keepAllVersions = Boolean(primary.keepAllVersions || rawEntry.keepAllVersions);
        primary.innoInfExists = Boolean(primary.innoInfExists || rawEntry.innoInfExists);
        if ((!primary.webSourceType || primary.webSourceType === 'none') && rawEntry.webSourceType) {
          primary.webSourceType = rawEntry.webSourceType;
        }
        if (!primary.binaryFingerprint && rawEntry.binaryFingerprint) {
          primary.binaryFingerprint = rawEntry.binaryFingerprint;
        }
        if (!primary.pinnedProvider && rawEntry.pinnedProvider) {
          primary.pinnedProvider = rawEntry.pinnedProvider;
        }
        if (isReadonlyArray(rawEntry.rejectedBindings) && rawEntry.rejectedBindings.length > 0) {
          primary.rejectedBindings = normalizeRejectedBindings([
            ...(isReadonlyArray(primary.rejectedBindings) ? primary.rejectedBindings : []),
            ...rawEntry.rejectedBindings,
          ]);
        }
        if (isReadonlyArray(rawEntry.providerBindings) && rawEntry.providerBindings.length > 0) {
          primary.providerBindings = mergeProviderBindings(primary.providerBindings || [], rawEntry.providerBindings, {
            rejectedBindings: primary.rejectedBindings || [],
          });
        }

        for (const field of STRING_FALLBACK_FIELDS) {
          const fallbackValue = rawEntry[field];
          if (!primary[field] && fallbackValue) {
            primary[field] = fallbackValue;
          }
        }
        for (const field of ARRAY_MERGE_FIELDS) {
          primary[field] = mergeUniqueStrings(primary[field], rawEntry[field], (v) => v.trim().toLowerCase());
        }

        if (!primary.addedAt || (rawEntry.addedAt && rawEntry.addedAt < primary.addedAt)) {
          primary.addedAt = rawEntry.addedAt || primary.addedAt;
        }
        if (rawEntry.updatedAt && rawEntry.updatedAt > (primary.updatedAt || 0)) {
          primary.updatedAt = rawEntry.updatedAt;
        }

        const mergedKeys = buildSoftwareMergeKeys(primary);
        if (mergedKeys.packageKey && !byPackageKey.has(mergedKeys.packageKey)) {
          byPackageKey.set(mergedKeys.packageKey, groupIdx);
        }
        if (mergedKeys.nameKey && !byNameKey.has(mergedKeys.nameKey)) {
          byNameKey.set(mergedKeys.nameKey, groupIdx);
        }
      }
    }
  }

  return groups.map(({ primary, sources }): MergedMultiRootCatalogEntry => {
    const anyOnline = sources.some((s) => !s.offline);
    const rootIndicesInFiles = new Set(
      Object.values(primary.lastFileSources || {}).map((s) => Number(s?.rootIndex ?? 0))
    );

    // Hoechste Versionsnummer absteigend sortieren (bei Multi-Archiv erreichbare Dateien vor Offline)
    const sortedLastFiles =
      primary.lastFiles.length > 1
        ? sortArchiveSetupFiles(primary.lastFiles, primary.lastFileSources)
        : primary.lastFiles;

    return Object.assign(primary, {
      archiveOffline: !anyOnline,
      hasMultipleArchiveRoots: sources.length > 1 || rootIndicesInFiles.size > 1,
      lastFiles: sortedLastFiles,
    });
  });
}

/**
 * Sortiert Setup-Dateien absteigend nach hoechster erkannter Versionsnummer
 * (und bevorzugt erreichbare Multi-Archiv-Dateien gegenueber Offline-Quellen).
 */
export function sortArchiveSetupFiles(
  files: readonly string[] = [],
  fileSources: Readonly<Record<string, SortableArchiveFileSource | undefined>> = {}
): string[] {
  const list = isReadonlyArray(files) ? files.filter(Boolean) : [];
  if (list.length <= 1) return [...list];

  const getBaseName = (p: string): string =>
    String(p || '')
      .split(/[\\/]/)
      .pop() || '';
  const hasAnyOnline =
    fileSources && Object.keys(fileSources).length > 0 ? list.some((f) => !fileSources[f]?.offline) : true;

  return [...list].sort((a, b) => {
    if (hasAnyOnline && fileSources && Object.keys(fileSources).length > 0) {
      const aOffline = Boolean(fileSources[a]?.offline);
      const bOffline = Boolean(fileSources[b]?.offline);
      if (aOffline !== bOffline) return aOffline ? 1 : -1;
    }

    const baseA = getBaseName(a);
    const baseB = getBaseName(b);
    const verA = extractVersion(baseA);
    const verB = extractVersion(baseB);

    if (verA && verB) {
      const cmp = compareVersions(verB, verA, 0);
      if (cmp !== 0) return cmp;
    } else if (verA && !verB) {
      return -1;
    } else if (!verA && verB) {
      return 1;
    }

    return baseB.localeCompare(baseA, 'en', { numeric: true, sensitivity: 'base' });
  });
}

/**
 * Ermittelt fuer bestehende Software den hoechstpriorisierten erreichbaren Archiv-Ordner
 * (z. B. fuer Downloads/Updates). Gibt `null` zurueck, wenn alle Quellen offline sind.
 */
export function resolveBestArchivePath(
  item: ArchivePathCandidateItem | null | undefined,
  { archiveRoots = [], pathExists = () => false }: ResolveBestArchivePathOptions = {}
): string | null {
  const candidates: Array<{
    path: string;
    rootIndex: number;
    rootAbsPath: string;
    offline: boolean;
  }> = [];

  const primaryPath = item?.primaryPath || item?.path;
  if (primaryPath) {
    const primaryRootIndex =
      typeof item?.archiveRootIndex === 'number' && Number.isInteger(item.archiveRootIndex) ? item.archiveRootIndex : 0;
    candidates.push({
      path: primaryPath,
      rootIndex: primaryRootIndex,
      rootAbsPath: item?.archiveRootAbsPath || archiveRoots[item?.archiveRootIndex ?? 0] || '',
      offline: Boolean(item?.archiveOffline),
    });
  }

  if (isReadonlyArray(item?.alternatePaths)) {
    for (const alt of item.alternatePaths) {
      if (!alt?.path) continue;
      const altRootIndex = typeof alt.rootIndex === 'number' && Number.isInteger(alt.rootIndex) ? alt.rootIndex : 999;
      const fallbackRoot = typeof alt.rootIndex === 'number' ? archiveRoots[alt.rootIndex] : undefined;
      candidates.push({
        path: alt.path,
        rootIndex: altRootIndex,
        rootAbsPath: alt.rootAbsPath || fallbackRoot || '',
        offline: Boolean(alt.offline),
      });
    }
  }

  candidates.sort((a, b) => a.rootIndex - b.rootIndex);

  for (const cand of candidates) {
    if (cand.path && pathExists(cand.path)) {
      return cand.path;
    }
    const matchingRoot = cand.rootAbsPath || archiveRoots.find((r) => isNormalizedPathInsideDir(cand.path, r));
    if (matchingRoot && pathExists(matchingRoot)) {
      return cand.path;
    }
  }

  return null;
}

/**
 * Gibt den hoechstpriorisierten erreichbaren Archiv-Stammordner zurueck.
 */
export function resolvePrimaryReachableRoot(
  archiveRoots: readonly string[] | null | undefined,
  pathExists: (p: string) => boolean
): string | null {
  if (!isReadonlyArray(archiveRoots) || archiveRoots.length === 0) return null;
  for (const root of archiveRoots) {
    if (root && pathExists(root)) return root;
  }
  return archiveRoots[0] || null;
}

/**
 * Formatiert den Dateinamen im Detail-Modal inkl. Herkunftskennzeichnung bei Multi-Root-Eintraegen.
 */
export function formatMultiRootFileLabel(
  filePath: string | null | undefined,
  lastFileSources: Readonly<Record<string, MultiRootFileLabelSource | undefined>> | null | undefined,
  showRootPrefix = false
): string {
  const filename = String(filePath || '')
    .split(/[/\\]/)
    .pop();
  if (!showRootPrefix || !lastFileSources || typeof lastFileSources !== 'object') {
    return filename || '';
  }
  const src = filePath != null ? lastFileSources[filePath] : undefined;
  if (!src) return filename || '';
  const idx = typeof src.rootIndex === 'number' && Number.isInteger(src.rootIndex) ? src.rootIndex + 1 : 1;
  const label = src.rootLabel || `Archiv ${idx}`;
  const offlineSuffix = src.offline ? ' (offline)' : '';
  return `[#${idx} ${label}${offlineSuffix}] ${filename}`;
}
