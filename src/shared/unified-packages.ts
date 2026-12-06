import { type PackageIconSource, resolvePackageIcon } from './icon-logic.ts';
import {
  findMatchingIgnoreRule,
  type IgnoreEntry,
  type IgnorePackageLike,
  type IgnoreRuleLike,
} from './ignore-logic.ts';
import { isIdLikeDisplayName } from './installed-merger.ts';
import {
  type ActiveProviderResolutionSummary,
  type BinaryFingerprint,
  deriveManualBindingsFromItem,
  hasProductEditionOrTrackConflict,
  isBindingRejected,
  mergeProviderBindings,
  normalizeRejectedBindings,
  type ProviderBinding,
  type ProviderBindingLike,
  type RejectedBinding,
  type RejectedBindingLike,
  resolveActiveUpdateProvider,
} from './multi-provider-logic.ts';
import { evaluatePackagePolicy } from './policy-logic.ts';
import {
  DEFAULT_MULTI_PROVIDER_STRATEGY,
  DEFAULT_STRICT_ORIGIN_LOCK,
  type MultiProviderStrategy,
  normalizeProviderId,
} from './provider-lifecycle-logic.ts';
import { compareVersions, extractVersion } from './version.ts';
import { isZeroPaddedPeVersionMatch, pickMorePreciseInstalledVersion } from './version-refinement-logic.ts';

export type KnownProviderDisplayId =
  | 'archive'
  | 'winget'
  | 'scoop'
  | 'chocolatey'
  | 'msstore'
  | 'msi'
  | 'npm'
  | 'bun'
  | 'nvm'
  | 'pnpm'
  | 'yarn'
  | 'composer'
  | 'pip'
  | 'uv'
  | 'cargo'
  | 'vcpkg'
  | 'dotnet'
  | 'pwsh7'
  | 'pwsh5';

export interface ProviderDisplayMeta {
  readonly id: string;
  readonly label: string;
  readonly badgeClass: string;
}

export interface ProviderBadgeInfo {
  id: string;
  label: string;
  badgeClass: string;
}

export interface ProviderDescriptorLike {
  id?: string | null;
  name?: string | null;
}

type LocalPackageOrigin = 'both' | 'archive' | 'pc';
type PackageOrigin = LocalPackageOrigin | 'remote';
type PackageStatusKind = 'none' | 'installed' | 'newer' | 'update' | 'webupdate';
export type UpdateScope = 'installed' | 'archive' | 'both';
export type StartTab = 'updates' | 'installed' | 'archive' | 'bundles' | 'discover' | 'dev';
export type CatalogViewMode = 'cards' | 'table';
type CommonSortMode = 'az' | 'updates' | 'webarchive' | 'update';
type ArchiveSortMode = CommonSortMode | 'installed' | 'newest' | 'updated';

export interface DefaultSortModes {
  updates: CommonSortMode;
  installed: CommonSortMode;
  archive: ArchiveSortMode;
}

export interface ProviderFilterSubject {
  inArchive?: boolean | null;
  origin?: PackageOrigin | string | null;
  packageManager?: string | null;
  wingetId?: string | null;
}

type PcIconCache =
  | Map<string, string | null | undefined>
  | Record<string, string | null | undefined>
  | null
  | undefined;

interface CatalogItemInput {
  id?: string;
  name?: string;
  path?: string | null;
  folder?: string | null;
  softwareType?: string | null;
  mainCategory?: string;
  subCategories?: string[];
  hiddenCategory?: string;
  tags?: string[];
  formats?: string[];
  os?: string[];
  description?: string;
  shortDescription?: string;
  searchNames?: string[] | null;
  links?: unknown[];
  lastFiles?: string[] | null;
  screenshots?: string[];
  autoPaths?: string[] | null;
  installPaths?: string[] | null;
  validInstallPath?: string | null;
  icon?: string | null;
  cachedIconPath?: string | null;
  isInstalled?: boolean;
  installedVersion?: string | null;
  webVersion?: string | null;
  webVersionUrl?: string | null;
  webSourceType?: string | null;
  downloadUrl?: string | null;
  packageManager?: string | null;
  packageId?: string | null;
  wingetId?: string | null;
  pinnedProvider?: string | null;
  providerBindings?: readonly (ProviderBindingLike | null | undefined)[] | null;
  rejectedBindings?: readonly (RejectedBindingLike | null | undefined)[] | null;
  binaryFingerprint?: BinaryFingerprint | null;
  bucket?: string | null;
  publisher?: string | null;
  homepage?: string | null;
  registryKey?: string;
  installMode?: string | null;
  silentArgs?: string | null;
  innoInfFile?: string | null;
  innoInfExists?: boolean;
  keepAllVersions?: boolean;
  interactiveRequired?: boolean;
  adwareProtected?: boolean;
  addedAt?: number | string | null;
  dateAdded?: number | string | null;
  dateModified?: number | string | null;
  createdAt?: number | string | null;
  updatedAt?: number | string | null;
}

interface InstalledPcAppInput {
  id?: string;
  name?: string;
  publisher?: string | null;
  installedVersion?: string | null;
  installedVersionIsLowerBound?: boolean;
  availableVersion?: string | null;
  hasUpdate?: boolean;
  packageManager?: string | null;
  packageId?: string | null;
  bucket?: string | null;
  isActive?: boolean;
  arch?: string | null;
  homepage?: string | null;
  cachedIconPath?: string | null;
  appxPackageFamilyName?: string | null;
  source?: string | null;
  uninstallString?: string | null;
  quietUninstallString?: string | null;
  displayIcon?: string | null;
  installLocation?: string | null;
  registryKey?: string | null;
  canUninstall?: boolean;
  inArchive?: boolean;
  archiveItemId?: string | null;
  archivePath?: string | null;
  archiveIcon?: string | null;
  pinnedProvider?: string | null;
  providerBindings?: ProviderBinding[] | null;
  activeProviderResolution?: ActiveProviderResolutionSummary | null;
}

export interface BuildUnifiedPackagesOptions {
  catalogItems?: readonly CatalogItemInput[] | null;
  installedApps?: readonly InstalledPcAppInput[] | null;
  pcIconCache?: PcIconCache;
  providerPriority?: readonly string[] | null;
  multiProviderStrategy?: MultiProviderStrategy | string | null;
  strictOriginLock?: boolean;
  enabledProviders?: readonly string[] | null;
  versionCompareDepth?: number;
}

export interface UnifiedPackage {
  id?: string;
  name?: string;
  path?: string | null;
  folder?: string | null;
  softwareType?: string | null;
  origin: LocalPackageOrigin;
  inArchive: boolean;
  archiveItemId: string | null | undefined;
  archiveIcon: string | null;
  icon: string | null;
  iconSource: PackageIconSource;
  cachedIconPath?: string | null;
  isInstalled: boolean;
  installedVersion: string | null;
  installedVersionIsLowerBound: boolean;
  webVersion: string | null;
  webVersionUrl?: string | null;
  webSourceType?: string | null;
  downloadUrl?: string | null;
  packageManager: string | null;
  packageId: string | null;
  wingetId: string;
  providerName: string;
  bucket: string;
  isActive: boolean;
  publisher: string;
  homepage: string;
  appxPackageFamilyName: string;
  tags?: string[];
  mainCategory?: string;
  subCategories?: string[];
  hiddenCategory?: string;
  formats?: string[];
  os?: string[];
  description?: string;
  shortDescription?: string;
  searchNames?: string[] | null;
  links?: unknown[];
  lastFiles?: string[] | null;
  screenshots?: string[];
  autoPaths?: string[] | null;
  installPaths?: string[] | null;
  validInstallPath?: string | null;
  pcApp: InstalledPcAppInput | null;
  canUninstall: boolean;
  uninstallString: string;
  quietUninstallString: string;
  installLocation: string;
  displayIcon: string;
  registryKey?: string;
  pcSource: string | null;
  hasWingetUpgrade: boolean;
  hasProviderUpgrade: boolean;
  pinnedProvider: string | null;
  providerBindings: ProviderBinding[];
  rejectedBindings: RejectedBinding[];
  binaryFingerprint: BinaryFingerprint | null;
  activeProviderResolution: ActiveProviderResolutionSummary | null;
  installMode: string;
  silentArgs: string;
  innoInfFile: string;
  innoInfExists: boolean;
  keepAllVersions?: boolean;
  interactiveRequired?: boolean;
  adwareProtected?: boolean;
  addedAt?: number | string | null;
  dateAdded?: number | string | null;
  dateModified?: number | string | null;
  createdAt?: number | string | null;
  updatedAt?: number | string | null;
}

interface RemotePackageSummary {
  id?: string | null;
  packageId?: string | null;
  name?: string | null;
  version?: string | null;
  isInstalled?: boolean;
  installedVersion?: string | null;
  bucket?: string | null;
  isActive?: boolean;
  publisher?: string | null;
  homepage?: string | null;
  shortDescription?: string | null;
  description?: string | null;
  tags?: string[] | null;
}

export interface ExistingPackageLike {
  id?: string;
  name?: string;
  packageManager?: string | null;
  packageId?: string | null;
  wingetId?: string | null;
  inArchive?: boolean;
  isInstalled?: boolean;
  installedVersion?: string | null;
  webVersion?: string | null;
  isActive?: boolean;
  publisher?: string;
  homepage?: string;
  lastFiles?: string[] | null;
  validInstallPath?: string | null;
  icon?: string | null;
  canUninstall?: boolean;
  uninstallString?: string;
  quietUninstallString?: string;
  installLocation?: string;
  displayIcon?: string;
  registryKey?: string;
  pcSource?: string | null;
  hasWingetUpgrade?: boolean;
  hasProviderUpgrade?: boolean;
  installMode?: string;
  silentArgs?: string;
  innoInfFile?: string;
  innoInfExists?: boolean;
}

export interface BuildRemotePackageItemOptions<TExisting extends ExistingPackageLike = ExistingPackageLike> {
  providerId?: string | null;
  packageId?: string | null;
  summary?: RemotePackageSummary | null;
  providerName?: string | null;
  existingPackages?: readonly TExisting[] | null;
}

export interface RemotePackageItem<TExisting extends ExistingPackageLike = ExistingPackageLike> {
  id: string;
  name: string;
  origin: 'remote';
  inArchive: false;
  archiveItemId: string | null;
  matchedArchiveItem: TExisting | null;
  isInstalled: boolean;
  installedVersion: string | null;
  webVersion: string | null;
  packageManager: string;
  packageId: string;
  wingetId: string;
  webSourceType: 'winget' | 'none';
  providerName: string;
  bucket: string;
  isActive: boolean;
  publisher: string;
  homepage: string;
  shortDescription: string;
  description: string;
  tags: string[];
  mainCategory: string;
  subCategories: string[];
  hiddenCategory: string;
  formats: string[];
  os: string[];
  searchNames: string[];
  links: unknown[];
  lastFiles: string[];
  screenshots: string[];
  autoPaths: string[];
  installPaths: string[];
  validInstallPath: string | null;
  icon: string | null;
  canUninstall: boolean;
  uninstallString: string;
  quietUninstallString: string;
  installLocation: string;
  displayIcon: string;
  registryKey: string;
  pcSource: string | null;
  hasWingetUpgrade: boolean;
  hasProviderUpgrade: boolean;
  installMode: string;
  silentArgs: string;
  innoInfFile: string;
  innoInfExists: boolean;
}

export interface PackageStatusInput extends IgnorePackageLike {
  origin?: PackageOrigin | string | null;
  isInstalled?: boolean | null;
  installedVersion?: string | null;
  installedVersionIsLowerBound?: boolean | null;
  webVersion?: string | null;
  lastFiles?: readonly (string | null | undefined)[] | null;
  hasWingetUpgrade?: boolean | null;
  hasProviderUpgrade?: boolean | null;
}

export interface PackageStatusOptions<TRule extends IgnoreRuleLike = IgnoreEntry> {
  versionCompareDepth?: number;
  ignoredUpdates?: readonly TRule[];
}

export interface PackageStatus<TRule extends IgnoreRuleLike = IgnoreEntry> {
  status: PackageStatusKind;
  archiveVersion: string | null;
  nasVersion: string | null;
  localVersion: string | null;
  webVersion: string | null;
  hasWebUpdate: boolean;
  hasInstalledWebUpdate: boolean;
  hasArchiveWebUpdate: boolean;
  hasArchiveUpdate: boolean;
  hasNasUpdate: boolean;
  hasInstalledUpdate: boolean;
  hasAnyUpdate: boolean;
  targetUpdateVersion: string | null;
  ignoreRule: TRule | null;
  isIgnoredUpdate: boolean;
  hasVisibleUpdate: boolean;
  hasVisibleInstalledUpdate: boolean;
  hasVisibleArchiveWebUpdate: boolean;
  isPcNewer: boolean;
}

export interface PackageVisibilityInput {
  hiddenCategory?: string | null;
}

export interface OnlineDownloadSubject {
  inArchive?: boolean | null;
  packageManager?: string | null;
  packageId?: string | null;
  wingetId?: string | null;
  webSourceType?: string | null;
  webVersionUrl?: string | null;
  downloadUrl?: string | null;
  pinnedProvider?: string | null;
  providerBindings?: readonly (ProviderBindingLike | null | undefined)[] | null;
}

export interface NormalizeStartTabOptions {
  showDevTab?: boolean;
}

export interface TabCountPackageInput extends PackageStatusInput {
  hiddenCategory?: string | null;
  installMode?: string | null;
  interactiveRequired?: boolean | null;
  adwareProtected?: boolean | null;
  matchedArchiveItem?: unknown;
  pcSource?: string | null;
}

export interface ComputeTabCountsOptions<TRule extends IgnoreRuleLike = IgnoreEntry> {
  visibleHiddenCats?: readonly string[];
  versionCompareDepth?: number;
  bundlesCount?: number;
  ignoredUpdates?: readonly TRule[];
  accessPolicy?: unknown;
  isAdmin?: boolean;
  updateScope?: UpdateScope | string | null;
  isProviderUsableFn?: ((providerId: string) => boolean) | null;
}

export interface TabCounts {
  updates: number;
  installed: number;
  archive: number;
  bundles: number;
}

interface NormalizedPathSet {
  files: Set<string>;
  dirs: Set<string>;
}

interface PcAppIndex {
  byArchiveId: Map<string, number[]>;
  byKey: Map<string, number>;
  byFile: Map<string, number[]>;
  byName: Map<string, number[]>;
  pathsByIdx: NormalizedPathSet[];
  indicesWithDirs: number[];
}

const GENERIC_DIRS: ReadonlySet<string> = new Set([
  'c:',
  'c:\\program files',
  'c:\\program files (x86)',
  'c:\\program files\\common files',
  'c:\\program files (x86)\\common files',
  'c:\\windows',
  'c:\\windows\\system32',
  'c:\\windows\\syswow64',
  'c:\\programdata',
]);

export const PROVIDER_DISPLAY_META: Readonly<Record<KnownProviderDisplayId, ProviderDisplayMeta>> = Object.freeze({
  archive: { id: 'archive', label: 'Archiv', badgeClass: 'is-archive' },
  winget: { id: 'winget', label: 'Winget', badgeClass: 'is-winget' },
  scoop: { id: 'scoop', label: 'Scoop', badgeClass: 'is-scoop' },
  chocolatey: { id: 'chocolatey', label: 'Chocolatey', badgeClass: 'is-chocolatey' },
  msstore: { id: 'msstore', label: 'MS Store', badgeClass: 'is-msstore' },
  msi: { id: 'msi', label: 'MSI', badgeClass: 'is-msi' },
  npm: { id: 'npm', label: 'npm', badgeClass: 'is-npm' },
  bun: { id: 'bun', label: 'Bun', badgeClass: 'is-bun' },
  nvm: { id: 'nvm', label: 'NVM', badgeClass: 'is-nvm' },
  pnpm: { id: 'pnpm', label: 'pnpm', badgeClass: 'is-pnpm' },
  yarn: { id: 'yarn', label: 'Yarn', badgeClass: 'is-yarn' },
  composer: { id: 'composer', label: 'Composer', badgeClass: 'is-composer' },
  pip: { id: 'pip', label: 'pip', badgeClass: 'is-pip' },
  uv: { id: 'uv', label: 'uv tool', badgeClass: 'is-uv' },
  cargo: { id: 'cargo', label: 'Cargo', badgeClass: 'is-cargo' },
  vcpkg: { id: 'vcpkg', label: 'vcpkg', badgeClass: 'is-vcpkg' },
  dotnet: { id: 'dotnet', label: '.NET Tools', badgeClass: 'is-dotnet' },
  pwsh7: { id: 'pwsh7', label: 'PowerShell 7', badgeClass: 'is-pwsh7' },
  pwsh5: { id: 'pwsh5', label: 'PowerShell 5.1', badgeClass: 'is-pwsh5' },
});

function getKnownProviderDisplayMeta(cleanId: string): ProviderDisplayMeta | undefined {
  if (Object.hasOwn(PROVIDER_DISPLAY_META, cleanId)) {
    return PROVIDER_DISPLAY_META[cleanId as KnownProviderDisplayId];
  }
  return undefined;
}

/**
 * Liefert Anzeigelabel und CSS-Modifier-Klasse fuer einen Paket-Provider.
 */
export function getProviderBadgeInfo(
  providerId: unknown,
  providersList: readonly (ProviderDescriptorLike | null | undefined)[] = []
): ProviderBadgeInfo | null {
  const cleanId = String(providerId || '')
    .trim()
    .toLowerCase();
  if (!cleanId) return null;

  const meta = getKnownProviderDisplayMeta(cleanId);
  const dynamicProvider = Array.isArray(providersList)
    ? providersList.find((p) => String(p?.id || '').toLowerCase() === cleanId)
    : null;

  return {
    id: cleanId,
    label: dynamicProvider?.name || meta?.label || cleanId,
    badgeClass: meta?.badgeClass || `is-${cleanId}`,
  };
}

/**
 * Prueft, ob ein vereinheitlichtes Paket dem gewaehlten Herkunfts-/Provider-Filter entspricht.
 */
export function matchesProviderFilter(item: ProviderFilterSubject | null | undefined, filterId: unknown): boolean {
  if (!item) return false;
  const cleanFilter = String(filterId || 'all')
    .trim()
    .toLowerCase();
  if (!cleanFilter || cleanFilter === 'all') return true;
  if (cleanFilter === 'in-archive') return Boolean(item.inArchive);
  if (cleanFilter === 'not-in-archive') return item.origin === 'pc';

  const targetPm = cleanFilter.startsWith('provider:') ? cleanFilter.slice(9) : cleanFilter;
  if (!targetPm) return true;
  if (targetPm === 'archive') return Boolean(item.inArchive);

  const itemPm = String(item.packageManager || (item.wingetId ? 'winget' : ''))
    .trim()
    .toLowerCase();
  return itemPm === targetPm;
}

export function getBaseName(filePath: unknown): string {
  if (!filePath) return '';
  const tail = String(filePath).split('\\').pop() || '';
  return tail.split('/').pop() || '';
}

function normalizeText(value: unknown): string {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]+/g, ' ')
    .trim();
}

function stripVersionSuffix(name: unknown): string {
  return String(name || '')
    .replace(/\s+\(?(?:x64|x86|64-bit|32-bit|current user|user)\)?/gi, '')
    .replace(/\s+v?\d+(?:\.\d+)+.*$/i, '')
    .trim();
}

function normalizeWinPath(rawPath: unknown): string {
  if (!rawPath) return '';
  return String(rawPath)
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/,-?\d+$/, '')
    .trim()
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase();
}

function extractInstallDir(rawPath: unknown): string {
  const norm = normalizeWinPath(rawPath);
  if (!norm) return '';
  if (/\.(exe|ico|dll|bat|cmd|lnk|ps1|msi)$/i.test(norm)) {
    const idx = norm.lastIndexOf('\\');
    return idx > 0 ? norm.slice(0, idx) : '';
  }
  return norm;
}

function isGenericSystemDir(dir: string): boolean {
  if (!dir) return true;
  if (GENERIC_DIRS.has(dir)) return true;
  if (/^[a-z]:$/.test(dir)) return true;
  if (/\\appdata\\(local|roaming|local\\programs)$/.test(dir)) return true;
  return false;
}

function extractExeFromCommand(cmd: unknown): string {
  const raw = String(cmd || '').trim();
  if (!raw) return '';
  const quotedMatch = raw.match(/^"([^"]+\.exe)"/i);
  if (quotedMatch) return quotedMatch[1];
  const exeMatch = raw.match(/^([a-z]:\\[^"]*?\.exe)\b/i);
  return exeMatch ? exeMatch[1] : '';
}

function collectPaths(rawEntries: readonly unknown[]): NormalizedPathSet {
  const files = new Set<string>();
  const dirs = new Set<string>();

  for (const raw of rawEntries) {
    const norm = normalizeWinPath(raw);
    if (!norm) continue;
    if (/\.(exe|bat|cmd|ps1)$/i.test(norm)) {
      files.add(norm);
    }
    const dir = extractInstallDir(norm);
    if (dir && !isGenericSystemDir(dir)) {
      dirs.add(dir);
    }
  }

  return { files, dirs };
}

function collectArchivePaths(item: CatalogItemInput): NormalizedPathSet {
  return collectPaths([item.validInstallPath, ...(item.autoPaths || []), ...(item.installPaths || [])]);
}

function collectPcAppPaths(pcApp: InstalledPcAppInput): NormalizedPathSet {
  return collectPaths([pcApp.displayIcon, pcApp.installLocation, extractExeFromCommand(pcApp.uninstallString)]);
}

function pathsMatch(archivePaths: NormalizedPathSet, pcPaths: NormalizedPathSet): boolean {
  for (const file of archivePaths.files) {
    if (pcPaths.files.has(file)) return true;
  }
  for (const dirA of archivePaths.dirs) {
    for (const dirB of pcPaths.dirs) {
      if (dirA === dirB || dirA.startsWith(`${dirB}\\`) || dirB.startsWith(`${dirA}\\`)) {
        return true;
      }
    }
  }
  return false;
}

function getArchivePackageKey(item: CatalogItemInput): string {
  const pm = String(item.packageManager || (item.wingetId ? 'winget' : ''))
    .trim()
    .toLowerCase();
  const pid = String(item.packageId || item.wingetId || '')
    .trim()
    .toLowerCase();
  return pm && pid ? `${pm}:${pid}` : '';
}

function getPcPackageKey(pcApp: InstalledPcAppInput): string {
  const pm = String(pcApp.packageManager || '')
    .trim()
    .toLowerCase();
  const pid = String(pcApp.packageId || '')
    .trim()
    .toLowerCase();
  return pm && pid ? `${pm}:${pid}` : '';
}

function getArchiveNameSet(item: CatalogItemInput): Set<string> {
  const names = new Set<string>();
  for (const candidate of [item.name, ...(item.searchNames || [])]) {
    const full = normalizeText(candidate);
    const base = normalizeText(stripVersionSuffix(candidate));
    if (full) names.add(full);
    if (base) names.add(base);
  }
  return names;
}

function pickHigherWebVersion(archiveWebVer: unknown, pcAvailableVer: unknown): string | null {
  const aVer = archiveWebVer ? String(archiveWebVer).trim() : '';
  const pVer = pcAvailableVer ? extractVersion(String(pcAvailableVer)) || String(pcAvailableVer).trim() : '';
  if (aVer && !pVer) return aVer;
  if (!aVer && pVer) return pVer;
  if (!aVer && !pVer) return null;

  const cmp = compareVersions(pVer, aVer, 0);
  return cmp > 0 ? pVer : aVer;
}

function buildPcAppIndex(installedApps: readonly InstalledPcAppInput[]): PcAppIndex {
  const byArchiveId = new Map<string, number[]>();
  const byKey = new Map<string, number>();
  const byFile = new Map<string, number[]>();
  const byName = new Map<string, number[]>();
  const pathsByIdx: NormalizedPathSet[] = new Array(installedApps.length);
  const indicesWithDirs: number[] = [];

  const pushIdx = (map: Map<string, number[]>, key: string, idx: number): void => {
    if (!key) return;
    let arr = map.get(key);
    if (!arr) {
      arr = [];
      map.set(key, arr);
    }
    arr.push(idx);
  };

  for (let i = 0; i < installedApps.length; i++) {
    const pcApp = installedApps[i];
    if (!pcApp || typeof pcApp !== 'object') {
      pathsByIdx[i] = { files: new Set(), dirs: new Set() };
      continue;
    }

    if (pcApp.archiveItemId) {
      pushIdx(byArchiveId, pcApp.archiveItemId, i);
    }

    const key = getPcPackageKey(pcApp);
    if (key && !byKey.has(key)) {
      byKey.set(key, i);
    }
    if (Array.isArray(pcApp.providerBindings)) {
      for (const b of pcApp.providerBindings) {
        const bKey =
          b?.provider && b?.packageId ? `${normalizeProviderId(b.provider)}:${String(b.packageId).toLowerCase()}` : '';
        if (bKey && !byKey.has(bKey)) {
          byKey.set(bKey, i);
        }
      }
    }

    const pcPaths = collectPcAppPaths(pcApp);
    pathsByIdx[i] = pcPaths;
    for (const file of pcPaths.files) {
      pushIdx(byFile, file, i);
    }
    if (pcPaths.dirs.size > 0) {
      indicesWithDirs.push(i);
    }

    const pcFull = normalizeText(pcApp.name);
    const pcBase = normalizeText(stripVersionSuffix(pcApp.name));
    if (pcBase) pushIdx(byName, pcBase, i);
    if (pcFull && pcFull !== pcBase) pushIdx(byName, pcFull, i);
  }

  return { byArchiveId, byKey, byFile, byName, pathsByIdx, indicesWithDirs };
}

function isPcAppRejectedByArchive(
  pcApp: InstalledPcAppInput | null | undefined,
  rejectedBindings: readonly RejectedBinding[]
): boolean {
  if (!pcApp || rejectedBindings.length === 0) return false;
  if (
    pcApp.packageManager &&
    pcApp.packageId &&
    isBindingRejected(pcApp.packageManager, pcApp.packageId, rejectedBindings)
  ) {
    return true;
  }
  if (
    Array.isArray(pcApp.providerBindings) &&
    pcApp.providerBindings.some((b) =>
      Boolean(b?.provider && b?.packageId && isBindingRejected(b.provider, b.packageId, rejectedBindings))
    )
  ) {
    return true;
  }
  return false;
}

function findMatchingPcApp(
  item: CatalogItemInput,
  itemPaths: NormalizedPathSet,
  installedApps: readonly InstalledPcAppInput[],
  usedIndices: ReadonlySet<number>,
  pcIndex: PcAppIndex,
  rejectedBindings: readonly RejectedBinding[] = []
): number {
  const isAllowed = (idx: number): boolean =>
    !usedIndices.has(idx) && !isPcAppRejectedByArchive(installedApps[idx], rejectedBindings);

  // 1. Explizite archiveItemId (O(1))
  const byArch = item.id ? pcIndex.byArchiveId.get(item.id) : null;
  if (byArch) {
    for (const idx of byArch) {
      if (isAllowed(idx)) return idx;
    }
  }

  // 2. packageId / wingetId (O(1))
  const itemKey = getArchivePackageKey(item);
  if (itemKey) {
    const idx = pcIndex.byKey.get(itemKey);
    if (idx !== undefined && isAllowed(idx)) return idx;
  }

  // 3. Installationspfad (exakte Datei O(1), Verzeichnis-Praefix nur ueber vor-normalisierte dirs)
  if (itemPaths.files.size > 0) {
    for (const file of itemPaths.files) {
      const candidates = pcIndex.byFile.get(file);
      if (!candidates) continue;
      for (const idx of candidates) {
        if (isAllowed(idx)) return idx;
      }
    }
  }
  if (itemPaths.dirs.size > 0) {
    for (const idx of pcIndex.indicesWithDirs) {
      if (!isAllowed(idx)) continue;
      if (pathsMatch(itemPaths, pcIndex.pathsByIdx[idx])) return idx;
    }
  }

  // 4. Normalisierter Name / searchNames (O(1) Lookup + Schutz vor Editions-/Major-Track-Konflikten)
  const archiveNames = getArchiveNameSet(item);
  if (archiveNames.size > 0) {
    let bestIdx = -1;
    for (const nameKey of archiveNames) {
      const candidates = pcIndex.byName.get(nameKey);
      if (!candidates) continue;
      for (const idx of candidates) {
        if (!isAllowed(idx)) continue;
        if (bestIdx !== -1 && idx >= bestIdx) continue;
        const pcApp = installedApps[idx];
        if (hasProductEditionOrTrackConflict(item.name, pcApp?.name)) continue;
        bestIdx = idx;
      }
    }
    if (bestIdx !== -1) return bestIdx;
  }

  return -1;
}

function lookupIconInCache(key: string | null | undefined, pcIconCache: PcIconCache): string | null {
  if (!key || !pcIconCache) return null;
  if (pcIconCache instanceof Map) {
    if (pcIconCache.has(key)) {
      return pcIconCache.get(key) || null;
    }
    return null;
  }
  if (typeof pcIconCache === 'object') {
    const cached = pcIconCache[key];
    if (cached) {
      return cached;
    }
  }
  return null;
}

function resolvePcIcon(pcApp: InstalledPcAppInput | null | undefined, pcIconCache: PcIconCache): string | null {
  return lookupIconInCache(pcApp?.id, pcIconCache) || pcApp?.cachedIconPath || null;
}

/**
 * Fuehrt Archiv-Eintraege (`catalogItems`) und erkannte PC-Programme (`installedApps`)
 * zu einer einheitlichen Paketliste mit `origin` ('both' | 'archive' | 'pc') zusammen.
 */
export function buildUnifiedPackages({
  catalogItems = [],
  installedApps = [],
  pcIconCache = null,
  providerPriority = [],
  multiProviderStrategy = DEFAULT_MULTI_PROVIDER_STRATEGY,
  strictOriginLock = DEFAULT_STRICT_ORIGIN_LOCK,
  enabledProviders = null,
  versionCompareDepth = 3,
}: BuildUnifiedPackagesOptions = {}): UnifiedPackage[] {
  const safeInstalledApps = installedApps || [];
  const usedPcIndices = new Set<number>();
  const pcIndex = buildPcAppIndex(safeInstalledApps);

  const unified: UnifiedPackage[] = [];

  for (const item of catalogItems || []) {
    const rejectedBindings = normalizeRejectedBindings(item.rejectedBindings);
    const itemPaths = collectArchivePaths(item);
    const matchIdx = findMatchingPcApp(item, itemPaths, safeInstalledApps, usedPcIndices, pcIndex, rejectedBindings);
    const matchedPc = matchIdx !== -1 ? safeInstalledApps[matchIdx] : null;
    if (matchIdx !== -1) usedPcIndices.add(matchIdx);

    const isInstalled = Boolean(matchedPc || item.isInstalled);
    const origin: LocalPackageOrigin = isInstalled ? 'both' : 'archive';

    const pcVer = matchedPc?.installedVersion
      ? extractVersion(matchedPc.installedVersion) || matchedPc.installedVersion
      : null;
    const itemVer = item.installedVersion ? extractVersion(item.installedVersion) || item.installedVersion : null;
    const installedVersion = pickMorePreciseInstalledVersion(pcVer, itemVer);

    const manualBindings = deriveManualBindingsFromItem(item);
    const filteredItemBindings = (Array.isArray(item.providerBindings) ? item.providerBindings : []).filter((b) => {
      if (!b || typeof b !== 'object') return false;
      const originVal = String(b.origin || '')
        .trim()
        .toLowerCase();
      if (originVal === 'manual') return true;
      return !isBindingRejected(b.provider || b.packageManager, b.packageId, rejectedBindings);
    });
    const pcBindings: readonly (ProviderBindingLike | null | undefined)[] = Array.isArray(matchedPc?.providerBindings)
      ? matchedPc.providerBindings
      : matchedPc?.packageManager && matchedPc?.packageId
        ? [
            {
              provider: matchedPc.packageManager,
              packageId: matchedPc.packageId,
              latestVersion: matchedPc.availableVersion || null,
              installedViaThisProvider: true,
              confidence: 1,
              origin: 'installed',
              checkedAt: 0,
            },
          ]
        : [];
    const providerBindings = mergeProviderBindings(
      mergeProviderBindings(manualBindings, filteredItemBindings, { rejectedBindings }),
      pcBindings,
      { rejectedBindings }
    );

    const customWebSource =
      item.webVersionUrl && (item.webSourceType === 'web' || item.webSourceType === 'github')
        ? { type: item.webSourceType, url: item.webVersionUrl, latestVersion: item.webVersion || null }
        : null;

    const resolution = resolveActiveUpdateProvider({
      bindings: providerBindings,
      installedVersion,
      pinnedProvider: item.pinnedProvider || matchedPc?.pinnedProvider || null,
      customWebSource,
      providerPriority,
      multiProviderStrategy,
      strictOriginLock,
      enabledProviders,
      rejectedBindings,
      versionCompareDepth,
    });

    const resolvedBinding = resolution.activeBinding;
    const resolvedWebVersion =
      resolution.availableVersion || pickHigherWebVersion(item.webVersion, matchedPc?.availableVersion);
    const webVersion =
      multiProviderStrategy === 'newest-version'
        ? pickHigherWebVersion(resolvedWebVersion, pickHigherWebVersion(item.webVersion, matchedPc?.availableVersion))
        : resolution.availableVersion || pickHigherWebVersion(item.webVersion, matchedPc?.availableVersion);

    const pcFallbackAllowed = Boolean(
      matchedPc?.packageManager &&
        matchedPc?.packageId &&
        !isBindingRejected(matchedPc.packageManager, matchedPc.packageId, rejectedBindings)
    );
    const packageManager =
      resolvedBinding?.provider ||
      item.packageManager ||
      (pcFallbackAllowed ? matchedPc?.packageManager : null) ||
      (item.wingetId ? 'winget' : null);
    const packageId =
      resolvedBinding?.packageId ||
      item.packageId ||
      item.wingetId ||
      (pcFallbackAllowed ? matchedPc?.packageId : null) ||
      null;
    const wingetId = item.wingetId || (packageManager === 'winget' ? packageId : '') || '';

    const archiveIcon = item.icon || null;
    const matchedPcIcon = matchedPc ? resolvePcIcon(matchedPc, pcIconCache) : null;
    const directCachedIcon = lookupIconInCache(item.id, pcIconCache) || item.cachedIconPath || null;
    const resolvedIcon = resolvePackageIcon({
      archiveIcon,
      pcIcon: matchedPcIcon,
      cachedIcon: directCachedIcon,
      origin,
    });

    const preferredArchiveName =
      isIdLikeDisplayName(item.name, packageId) && matchedPc?.name && !isIdLikeDisplayName(matchedPc.name, packageId)
        ? matchedPc.name
        : item.name;

    unified.push({
      ...item,
      name: preferredArchiveName,
      origin,
      inArchive: true,
      archiveItemId: item.id,
      archiveIcon,
      icon: resolvedIcon.icon,
      iconSource: resolvedIcon.source,
      isInstalled,
      installedVersion,
      installedVersionIsLowerBound: Boolean(matchedPc?.installedVersionIsLowerBound),
      webVersion,
      packageManager,
      packageId,
      wingetId,
      providerName: getProviderBadgeInfo(packageManager)?.label || '',
      bucket: matchedPc?.bucket || item.bucket || '',
      isActive: Boolean(matchedPc?.isActive),
      publisher: matchedPc?.publisher || item.publisher || '',
      homepage: matchedPc?.homepage || item.homepage || '',
      appxPackageFamilyName: matchedPc?.appxPackageFamilyName || '',
      pcApp: matchedPc || null,
      canUninstall: Boolean(matchedPc?.canUninstall),
      uninstallString: matchedPc?.uninstallString || '',
      quietUninstallString: matchedPc?.quietUninstallString || '',
      installLocation: matchedPc?.installLocation || '',
      displayIcon: matchedPc?.displayIcon || '',
      pcSource: matchedPc?.source || null,
      hasWingetUpgrade: Boolean(matchedPc?.hasUpdate || resolution.hasUpdate),
      hasProviderUpgrade: Boolean(matchedPc?.hasUpdate || resolution.hasUpdate),
      pinnedProvider: item.pinnedProvider || matchedPc?.pinnedProvider || null,
      providerBindings,
      rejectedBindings,
      binaryFingerprint: item.binaryFingerprint || null,
      activeProviderResolution: {
        provider: resolution.activeProvider,
        lockedToOriginProvider: resolution.lockedToOriginProvider,
        reason: resolution.reason,
      },
      installMode: item.installMode || 'interactive',
      silentArgs: item.silentArgs || '',
      innoInfFile: item.innoInfFile || '',
      innoInfExists: Boolean(item.innoInfExists),
    });
  }

  for (let i = 0; i < safeInstalledApps.length; i++) {
    if (usedPcIndices.has(i)) continue;
    const pcApp = safeInstalledApps[i];
    const pkgManager = pcApp.packageManager || null;
    const pkgId = pcApp.packageId || null;
    const installedVersion = pcApp.installedVersion
      ? extractVersion(pcApp.installedVersion) || pcApp.installedVersion
      : null;
    const webVersion = pcApp.availableVersion ? extractVersion(pcApp.availableVersion) || pcApp.availableVersion : null;
    const resolvedPcIcon = resolvePackageIcon({
      pcIcon: resolvePcIcon(pcApp, pcIconCache),
      origin: 'pc',
    });

    unified.push({
      id: pcApp.id,
      name: pcApp.name,
      publisher: pcApp.publisher || '',
      origin: 'pc',
      inArchive: false,
      archiveItemId: null,
      archiveIcon: null,
      isInstalled: true,
      installedVersion,
      installedVersionIsLowerBound: Boolean(pcApp.installedVersionIsLowerBound),
      webVersion,
      packageManager: pkgManager,
      packageId: pkgId,
      wingetId: pkgManager === 'winget' ? pkgId || '' : '',
      providerName: getProviderBadgeInfo(pkgManager)?.label || '',
      bucket: pcApp.bucket || '',
      isActive: Boolean(pcApp.isActive),
      homepage: pcApp.homepage || '',
      appxPackageFamilyName: pcApp.appxPackageFamilyName || '',
      webSourceType: pkgManager === 'winget' ? 'winget' : 'none',
      tags: pcApp.publisher ? [pcApp.publisher] : [],
      mainCategory: '',
      subCategories: [],
      hiddenCategory: '',
      formats: [],
      os: [],
      description: '',
      searchNames: [],
      links: [],
      lastFiles: [],
      screenshots: [],
      autoPaths: [],
      installPaths: [],
      validInstallPath: null,
      icon: resolvedPcIcon.icon,
      iconSource: resolvedPcIcon.source,
      pcApp,
      canUninstall: Boolean(pcApp.canUninstall),
      uninstallString: pcApp.uninstallString || '',
      quietUninstallString: pcApp.quietUninstallString || '',
      installLocation: pcApp.installLocation || '',
      displayIcon: pcApp.displayIcon || '',
      registryKey: pcApp.registryKey || '',
      pcSource: pcApp.source || 'registry',
      hasWingetUpgrade: Boolean(pcApp.hasUpdate),
      hasProviderUpgrade: Boolean(pcApp.hasUpdate),
      pinnedProvider: pcApp.pinnedProvider || null,
      providerBindings: Array.isArray(pcApp.providerBindings)
        ? pcApp.providerBindings
        : pkgManager && pkgId
          ? [
              {
                provider: normalizeProviderId(pkgManager),
                packageId: pkgId,
                latestVersion: webVersion,
                installedViaThisProvider: true,
                confidence: 1,
                origin: 'installed',
                checkedAt: 0,
              },
            ]
          : [],
      rejectedBindings: [],
      binaryFingerprint: null,
      activeProviderResolution: pcApp.activeProviderResolution || null,
      installMode: 'interactive',
      silentArgs: '',
      innoInfFile: '',
      innoInfExists: false,
    });
  }

  return unified;
}

/**
 * Erstellt ein vereinheitlichtes Paket-Objekt fuer Remote-Suchergebnisse (`origin: 'remote'`),
 * verknuepft es optional mit bereits vorhandenen Archiv- oder PC-Eintraegen.
 */
export function buildRemotePackageItem<TExisting extends ExistingPackageLike = ExistingPackageLike>({
  providerId = 'winget',
  packageId = '',
  summary = {},
  providerName = '',
  existingPackages = [],
}: BuildRemotePackageItemOptions<TExisting> = {}): RemotePackageItem<TExisting> {
  const safeSummary = summary || {};
  const cleanProviderId = String(providerId || 'winget')
    .trim()
    .toLowerCase();
  const cleanPkgId = String(packageId || safeSummary.packageId || safeSummary.id || '').trim();
  const cleanPidLower = cleanPkgId.toLowerCase();

  let matchedArchiveItem: TExisting | null = null;
  let matchedPcItem: TExisting | null = null;

  if (cleanPidLower && Array.isArray(existingPackages)) {
    for (const entry of existingPackages) {
      const entryPid = String(entry.packageId || entry.wingetId || '')
        .trim()
        .toLowerCase();
      const entryPm = String(entry.packageManager || (entry.wingetId ? 'winget' : ''))
        .trim()
        .toLowerCase();

      if (!entryPid || entryPid !== cleanPidLower) continue;
      if (entryPm && entryPm !== cleanProviderId) continue;

      if (entry.inArchive && !matchedArchiveItem) {
        matchedArchiveItem = entry;
      }
      if (entry.isInstalled && !matchedPcItem) {
        matchedPcItem = entry;
      }
    }
  }

  const pcOrArchiveInstalled = Boolean(
    matchedPcItem?.isInstalled || matchedArchiveItem?.isInstalled || safeSummary.isInstalled
  );
  const installedVersion =
    matchedPcItem?.installedVersion || matchedArchiveItem?.installedVersion || safeSummary.installedVersion || null;
  const rawWebVersion = safeSummary.version || matchedPcItem?.webVersion || matchedArchiveItem?.webVersion || null;
  const webVersion = rawWebVersion ? extractVersion(String(rawWebVersion)) || String(rawWebVersion).trim() : null;

  return {
    id: `remote:${cleanProviderId}:${cleanPkgId}`,
    name: safeSummary.name || matchedArchiveItem?.name || matchedPcItem?.name || cleanPkgId,
    origin: 'remote',
    inArchive: false,
    archiveItemId: matchedArchiveItem?.id || null,
    matchedArchiveItem: matchedArchiveItem || null,
    isInstalled: pcOrArchiveInstalled,
    installedVersion,
    webVersion,
    packageManager: cleanProviderId,
    packageId: cleanPkgId,
    wingetId: cleanProviderId === 'winget' ? cleanPkgId : '',
    webSourceType: cleanProviderId === 'winget' ? 'winget' : 'none',
    providerName: providerName || getProviderBadgeInfo(cleanProviderId)?.label || cleanProviderId,
    bucket: safeSummary.bucket || '',
    isActive: Boolean(matchedPcItem?.isActive || safeSummary.isActive),
    publisher: safeSummary.publisher || matchedPcItem?.publisher || '',
    homepage: safeSummary.homepage || matchedPcItem?.homepage || matchedArchiveItem?.homepage || '',
    shortDescription: safeSummary.shortDescription || '',
    description: safeSummary.description || '',
    tags: Array.isArray(safeSummary.tags) ? safeSummary.tags : [],
    mainCategory: '',
    subCategories: [],
    hiddenCategory: '',
    formats: [],
    os: [],
    searchNames: [],
    links: [],
    lastFiles: matchedArchiveItem?.lastFiles || [],
    screenshots: [],
    autoPaths: [],
    installPaths: [],
    validInstallPath: matchedPcItem?.validInstallPath || matchedArchiveItem?.validInstallPath || null,
    icon: matchedArchiveItem?.icon || matchedPcItem?.icon || null,
    canUninstall: Boolean(matchedPcItem?.canUninstall || matchedArchiveItem?.canUninstall),
    uninstallString: matchedPcItem?.uninstallString || matchedArchiveItem?.uninstallString || '',
    quietUninstallString: matchedPcItem?.quietUninstallString || matchedArchiveItem?.quietUninstallString || '',
    installLocation: matchedPcItem?.installLocation || matchedArchiveItem?.installLocation || '',
    displayIcon: matchedPcItem?.displayIcon || matchedArchiveItem?.displayIcon || '',
    registryKey: matchedPcItem?.registryKey || '',
    pcSource: matchedPcItem?.pcSource || null,
    hasWingetUpgrade: Boolean(matchedPcItem?.hasWingetUpgrade),
    hasProviderUpgrade: Boolean(matchedPcItem?.hasProviderUpgrade || matchedPcItem?.hasWingetUpgrade),
    installMode: matchedArchiveItem?.installMode || 'interactive',
    silentArgs: matchedArchiveItem?.silentArgs || '',
    innoInfFile: matchedArchiveItem?.innoInfFile || '',
    innoInfExists: Boolean(matchedArchiveItem?.innoInfExists),
  };
}

function isUnknownVersion(ver: unknown): boolean {
  const clean = String(ver || '').trim();
  return !clean || /^(?:unknown|unbekannt|-)$/i.test(clean);
}

/**
 * Ermittelt Status & Versionen fuer Karte und Detailansicht.
 * Prioritaet fuer Kartenfarbe: webupdate (Lila) > update (Orange) > newer (Blau) > installed (Gruen) > none
 */
export function getPackageStatus<TRule extends IgnoreRuleLike = IgnoreEntry>(
  item: PackageStatusInput,
  { versionCompareDepth = 3, ignoredUpdates = [] }: PackageStatusOptions<TRule> = {}
): PackageStatus<TRule> {
  const archiveVersion =
    item.lastFiles && item.lastFiles.length > 0 ? extractVersion(getBaseName(item.lastFiles[0])) : null;
  const rawLocalVersion = item.installedVersion || null;
  const localIsUnknown = isUnknownVersion(rawLocalVersion);
  const localVersion = localIsUnknown ? null : String(rawLocalVersion).trim();
  const rawWebVersion = item.webVersion || null;
  const webVersion = isUnknownVersion(rawWebVersion) ? null : String(rawWebVersion).trim();
  const depth = versionCompareDepth;

  const isArchiveItem = Boolean(item.inArchive || item.origin === 'archive' || item.origin === 'both');

  const archiveMatchesZeroPaddedPe = Boolean(
    archiveVersion && localVersion && isZeroPaddedPeVersionMatch(archiveVersion, localVersion)
  );
  const hasArchiveUpdate = Boolean(
    item.isInstalled &&
      archiveVersion &&
      localVersion &&
      !archiveMatchesZeroPaddedPe &&
      compareVersions(archiveVersion, localVersion, depth) > 0
  );
  const isPcNewer = Boolean(
    item.isInstalled &&
      archiveVersion &&
      localVersion &&
      !archiveMatchesZeroPaddedPe &&
      compareVersions(archiveVersion, localVersion, depth) < 0
  );

  const hasKnownUpgradeFlag = Boolean(item.hasWingetUpgrade || item.hasProviderUpgrade);
  let hasInstalledWebUpdate = false;
  if (item.isInstalled && webVersion) {
    if (localIsUnknown || !localVersion) {
      hasInstalledWebUpdate = hasKnownUpgradeFlag;
    } else {
      const parsedWeb = extractVersion(webVersion);
      const parsedLocal = extractVersion(localVersion);
      if (parsedWeb && parsedLocal) {
        const cmp = isZeroPaddedPeVersionMatch(parsedWeb, parsedLocal)
          ? 0
          : compareVersions(parsedWeb, parsedLocal, depth);
        if (cmp > 0) {
          hasInstalledWebUpdate = true;
        } else if (cmp === 0) {
          hasInstalledWebUpdate = Boolean(hasKnownUpgradeFlag && item.installedVersionIsLowerBound);
        } else {
          hasInstalledWebUpdate = false;
        }
      } else if (webVersion.toLowerCase() === localVersion.toLowerCase()) {
        hasInstalledWebUpdate = Boolean(hasKnownUpgradeFlag && item.installedVersionIsLowerBound);
      } else {
        hasInstalledWebUpdate = hasKnownUpgradeFlag;
      }
    }
  }

  const hasArchiveWebUpdate = Boolean(
    isArchiveItem &&
      webVersion &&
      (!archiveVersion ||
        (!isZeroPaddedPeVersionMatch(webVersion, archiveVersion) &&
          compareVersions(webVersion, archiveVersion, depth) > 0))
  );

  let hasWebUpdate = false;
  if (item.origin === 'remote') {
    hasWebUpdate = Boolean(
      item.isInstalled &&
        webVersion &&
        localVersion &&
        !isZeroPaddedPeVersionMatch(webVersion, localVersion) &&
        compareVersions(webVersion, localVersion, depth) > 0
    );
  } else if (item.origin === 'pc') {
    hasWebUpdate = hasInstalledWebUpdate;
  } else {
    hasWebUpdate = hasArchiveWebUpdate;
  }

  let status: PackageStatusKind = 'none';
  if (hasWebUpdate) {
    status = 'webupdate';
  } else if (hasArchiveUpdate) {
    status = 'update';
  } else if (isPcNewer) {
    status = 'newer';
  } else if (item.isInstalled) {
    status = 'installed';
  }

  const hasInstalledUpdate = Boolean(item.isInstalled && (hasInstalledWebUpdate || hasArchiveUpdate));
  const hasAnyUpdate = hasWebUpdate || hasArchiveUpdate;
  const targetUpdateVersion = hasWebUpdate ? webVersion : hasArchiveUpdate ? archiveVersion : null;
  const ignoreRule = hasAnyUpdate ? findMatchingIgnoreRule(item, targetUpdateVersion, ignoredUpdates) : null;
  const isIgnoredUpdate = Boolean(ignoreRule);
  const hasVisibleUpdate = Boolean(hasAnyUpdate && !isIgnoredUpdate);
  const hasVisibleInstalledUpdate = Boolean(hasInstalledUpdate && !isIgnoredUpdate);
  const hasVisibleArchiveWebUpdate = Boolean(hasArchiveWebUpdate && !isIgnoredUpdate);

  return {
    status,
    archiveVersion,
    nasVersion: archiveVersion,
    localVersion,
    webVersion,
    hasWebUpdate,
    hasInstalledWebUpdate,
    hasArchiveWebUpdate,
    hasArchiveUpdate,
    hasNasUpdate: hasArchiveUpdate,
    hasInstalledUpdate,
    hasAnyUpdate,
    targetUpdateVersion,
    ignoreRule,
    isIgnoredUpdate,
    hasVisibleUpdate,
    hasVisibleInstalledUpdate,
    hasVisibleArchiveWebUpdate,
    isPcNewer,
  };
}

const VALID_UPDATE_SCOPES: ReadonlySet<string> = new Set<UpdateScope>(['installed', 'archive', 'both']);
export const DEFAULT_UPDATE_SCOPE: UpdateScope = 'installed';

function isUpdateScope(value: string): value is UpdateScope {
  return VALID_UPDATE_SCOPES.has(value);
}

/**
 * Normalisiert den Update-Scope im Tab "Updates" ('installed' | 'archive' | 'both').
 */
export function normalizeUpdateScope(scope: unknown): UpdateScope {
  const clean = String(scope || '')
    .trim()
    .toLowerCase();
  return isUpdateScope(clean) ? clean : DEFAULT_UPDATE_SCOPE;
}

export type UpdateScopeStatusLike = Pick<
  PackageStatus,
  'isIgnoredUpdate' | 'hasVisibleInstalledUpdate' | 'hasVisibleArchiveWebUpdate'
>;

/**
 * Prueft, ob ein Paket mit dem berechneten Status im gewaehlten Update-Scope sichtbar sein soll.
 */
export function matchesUpdateScope(
  item: object | null | undefined,
  st: UpdateScopeStatusLike | null | undefined,
  updateScope: unknown = DEFAULT_UPDATE_SCOPE
): boolean {
  if (!item || !st || st.isIgnoredUpdate) return false;
  const scope = normalizeUpdateScope(updateScope);
  if (scope === 'installed') return Boolean(st.hasVisibleInstalledUpdate);
  if (scope === 'archive') return Boolean(st.hasVisibleArchiveWebUpdate);
  return Boolean(st.hasVisibleInstalledUpdate || st.hasVisibleArchiveWebUpdate);
}

export function isPackageVisible(item: PackageVisibilityInput, visibleHiddenCats: readonly string[] = []): boolean {
  const hiddenCategory = item.hiddenCategory;
  const isHidden = Boolean(hiddenCategory?.trim());
  if (!isHidden || !hiddenCategory) return true;
  return visibleHiddenCats.includes(hiddenCategory);
}

/**
 * Prueft, ob fuer ein Paket eine direkt aufloesbare Online-Downloadquelle konfiguriert ist.
 */
export function canDownloadOnline(item: OnlineDownloadSubject | null | undefined): boolean {
  if (!item) return false;
  const pm = String(item.packageManager || (item.wingetId ? 'winget' : ''))
    .trim()
    .toLowerCase();
  const pid = String(item.packageId || item.wingetId || '').trim();

  if ((item.webSourceType === 'winget' || (item.inArchive && pm === 'winget')) && pid) {
    return true;
  }
  if (item.inArchive && Array.isArray(item.providerBindings)) {
    const pinnedPm = normalizeProviderId(item.pinnedProvider || '');
    const wingetOk = !pinnedPm || pinnedPm === 'winget';
    if (
      wingetOk &&
      item.providerBindings.some(
        (b) =>
          normalizeProviderId(b?.provider) === 'winget' &&
          b?.origin !== 'suggested' &&
          Boolean(String(b?.packageId || '').trim())
      )
    ) {
      return true;
    }
  }
  if (item.webSourceType === 'github' && item.webVersionUrl) {
    return true;
  }
  return Boolean(item.downloadUrl);
}

const VALID_START_TABS: ReadonlySet<string> = new Set<StartTab>([
  'updates',
  'installed',
  'archive',
  'bundles',
  'discover',
  'dev',
]);
export const DEFAULT_START_TAB: StartTab = 'updates';

const VALID_CATALOG_VIEW_MODES: ReadonlySet<string> = new Set<CatalogViewMode>(['cards', 'table']);
export const DEFAULT_CATALOG_VIEW_MODE: CatalogViewMode = 'cards';

function isStartTab(value: string): value is StartTab {
  return VALID_START_TABS.has(value);
}

function isCatalogViewMode(value: string): value is CatalogViewMode {
  return VALID_CATALOG_VIEW_MODES.has(value);
}

/**
 * Normalisiert den Ansichtsmodus fuer die Katalog-Tabs ('cards' | 'table', Standard: 'cards').
 */
export function normalizeCatalogViewMode(mode: unknown): CatalogViewMode {
  const clean = String(mode || '')
    .trim()
    .toLowerCase();
  return isCatalogViewMode(clean) ? clean : DEFAULT_CATALOG_VIEW_MODE;
}

const VALID_COMMON_SORT_MODES: ReadonlySet<string> = new Set<CommonSortMode>(['az', 'updates', 'webarchive', 'update']);
const VALID_ARCHIVE_SORT_MODES: ReadonlySet<string> = new Set<ArchiveSortMode>([
  'az',
  'updates',
  'webarchive',
  'update',
  'installed',
  'newest',
  'updated',
]);

export const DEFAULT_SORT_MODES: Readonly<DefaultSortModes> = Object.freeze({
  updates: 'az',
  installed: 'az',
  archive: 'az',
});

function isCommonSortMode(value: string): value is CommonSortMode {
  return VALID_COMMON_SORT_MODES.has(value);
}

function isArchiveSortMode(value: string): value is ArchiveSortMode {
  return VALID_ARCHIVE_SORT_MODES.has(value);
}

/**
 * Normalisiert den konfigurierten Start-Tab auf einen gueltigen Tab-Namen (Fallback: 'updates').
 */
export function normalizeStartTab(tab: unknown, { showDevTab = true }: NormalizeStartTabOptions = {}): StartTab {
  const clean = String(tab || '')
    .trim()
    .toLowerCase();
  if (!showDevTab && clean === 'dev') {
    return DEFAULT_START_TAB;
  }
  return isStartTab(clean) ? clean : DEFAULT_START_TAB;
}

/**
 * Normalisiert den Sortiermodus fuer einen Katalog-Tab ('updates' | 'installed' | 'archive').
 */
function normalizeSortModeForTab(tab: 'archive', mode: unknown): ArchiveSortMode;
function normalizeSortModeForTab(tab: 'updates' | 'installed', mode: unknown): CommonSortMode;
function normalizeSortModeForTab(tab: string, mode: unknown): ArchiveSortMode {
  const cleanTab = String(tab || '')
    .trim()
    .toLowerCase();
  const cleanMode = String(mode || '')
    .trim()
    .toLowerCase();
  if (cleanTab === 'archive') {
    return isArchiveSortMode(cleanMode) ? cleanMode : 'az';
  }
  return isCommonSortMode(cleanMode) ? cleanMode : 'az';
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/**
 * Normalisiert die Standard-Sortierungen pro Tab (Standard: ueberall 'az').
 */
export function normalizeDefaultSortModes(raw: unknown = {}): DefaultSortModes {
  const src: Record<string, unknown> = isPlainRecord(raw) ? raw : {};
  return {
    updates: normalizeSortModeForTab('updates', src.updates),
    installed: normalizeSortModeForTab('installed', src.installed),
    archive: normalizeSortModeForTab('archive', src.archive),
  };
}

export function computeTabCounts<TRule extends IgnoreRuleLike = IgnoreEntry>(
  packages: readonly TabCountPackageInput[] | null | undefined,
  {
    visibleHiddenCats = [],
    versionCompareDepth = 3,
    bundlesCount = 0,
    ignoredUpdates = [],
    accessPolicy = null,
    isAdmin = false,
    updateScope = DEFAULT_UPDATE_SCOPE,
    isProviderUsableFn = null,
  }: ComputeTabCountsOptions<TRule> = {}
): TabCounts {
  let updates = 0;
  let installed = 0;
  let archive = 0;

  for (const item of packages || []) {
    if (!isPackageVisible(item, visibleHiddenCats)) continue;

    const st = getPackageStatus(item, { versionCompareDepth, ignoredUpdates });
    const viewDecision = evaluatePackagePolicy(item, 'view', accessPolicy, isAdmin);
    const updateProviderAllowed =
      typeof isProviderUsableFn !== 'function' ||
      Boolean(item.inArchive) ||
      !(item.origin === 'pc' && item.packageManager && !isProviderUsableFn(item.packageManager));
    if (
      updateProviderAllowed &&
      matchesUpdateScope(item, st, updateScope) &&
      evaluatePackagePolicy(item, 'update', accessPolicy, isAdmin).visible
    ) {
      updates++;
    }
    if (item.isInstalled && viewDecision.visible) installed++;
    if (item.inArchive && viewDecision.visible) archive++;
  }

  return {
    updates,
    installed,
    archive,
    bundles: bundlesCount,
  };
}
