import { parseDisplayIcon } from './icon-logic.ts';
import { extractMsiProductCodeFromEntry, type MsiRegistryEntryInput, normalizeMsiProductCode } from './msi-parser.ts';
import {
  type BinaryFingerprint,
  type ClusteredInstalledPackage,
  type ClusterInstalledPackagesOptions,
  clusterInstalledPackages,
  extractPackageArchitecture,
  hasPackageArchitectureConflict,
  hasProductEditionOrTrackConflict,
  isBindingRejected,
  isGenericInstallerLabel,
  normalizeRejectedBindings,
  type PackageArchitecture,
  type ProviderBindingLike,
  type RejectedBindingLike,
} from './multi-provider-logic.ts';
import { compareVersions, extractVersion } from './version.ts';
import { isZeroPaddedPeVersionMatch } from './version-refinement-logic.ts';

type RegistryEntryInput = MsiRegistryEntryInput & {
  registryDisplayVersion?: string | null;
};

interface CleanRegistryEntry {
  displayName: string;
  displayVersion: string;
  registryDisplayVersion?: string;
  publisher: string;
  uninstallString: string;
  quietUninstallString: string;
  displayIcon: string;
  installLocation: string;
  registryKey: string;
  windowsInstaller: number;
}

export interface PickBestDisplayNameOptions {
  candidates?: readonly unknown[] | null;
  packageId?: unknown;
  packageManager?: unknown;
}

export interface AppxEntryInput {
  packageFamilyName?: string | null;
  name?: string | null;
  displayName?: string | null;
  publisherDisplayName?: string | null;
  version?: string | null;
  installLocation?: string | null;
  logoCandidates?: string[];
}

export interface AppxMatchPackageInput {
  packageId?: string | null;
  appxPackageFamilyName?: string | null;
  version?: string | null;
  installedVersion?: string | null;
  publisher?: string | null;
  name?: string | null;
}

interface WingetExportEntry {
  packageManager?: string | null;
  packageId?: string | null;
  name?: string | null;
  version?: string | null;
  availableVersion?: string | null;
  installedVersionIsLowerBound?: boolean;
  source?: string | null;
}

interface WingetUpgradeEntry {
  packageManager?: string | null;
  packageId?: string | null;
  id?: string | null;
  name?: string | null;
  installedVersion?: string | null;
  availableVersion?: string | null;
  installedVersionIsLowerBound?: boolean;
  source?: string | null;
}

interface ProviderInstalledEntry {
  packageManager?: string | null;
  packageId?: string | null;
  id?: string | null;
  name?: string | null;
  version?: string | null;
  installedVersion?: string | null;
  availableVersion?: string | null;
  installedVersionIsLowerBound?: boolean;
  bucket?: string | null;
  isActive?: boolean;
  arch?: string | null;
  source?: string | null;
}

interface ProviderUpgradeEntry {
  packageManager?: string | null;
  packageId?: string | null;
  id?: string | null;
  name?: string | null;
  installedVersion?: string | null;
  availableVersion?: string | null;
  installedVersionIsLowerBound?: boolean;
  bucket?: string | null;
  isActive?: boolean;
  arch?: string | null;
  source?: string | null;
}

interface CachedPackageMetadata {
  name?: string | null;
  publisher?: string | null;
  author?: string | null;
  homepage?: string | null;
  repositoryUrl?: string | null;
}

type CachedMetadataLookupFn = (pm: string, pkgId: string, key: string) => CachedPackageMetadata | null | undefined;

type CachedMetadataSource =
  | CachedMetadataLookupFn
  | Map<string, CachedPackageMetadata | null | undefined>
  | Record<string, CachedPackageMetadata | null | undefined>
  | null
  | undefined;

interface ArchiveCatalogItemInput {
  id?: string | null;
  name?: string | null;
  detectedName?: string | null;
  matchAliases?: readonly (string | null | undefined)[] | null;
  path?: string | null;
  icon?: string | null;
  packageManager?: string | null;
  packageId?: string | null;
  wingetId?: string | null;
  providerBindings?: readonly (ProviderBindingLike | null | undefined)[] | null;
  rejectedBindings?: readonly (RejectedBindingLike | null | undefined)[] | null;
  binaryFingerprint?: BinaryFingerprint | null;
  searchNames?: readonly (string | null | undefined)[] | null;
  validInstallPath?: string | null;
  autoPaths?: readonly (string | null | undefined)[] | null;
  installPaths?: readonly (string | null | undefined)[] | null;
}

export interface MergeInstalledSoftwareOptions {
  wingetExports?: readonly (WingetExportEntry | null | undefined)[] | null;
  wingetUpgrades?: readonly (WingetUpgradeEntry | null | undefined)[] | null;
  providerInstalled?: readonly (ProviderInstalledEntry | null | undefined)[] | null;
  providerUpgrades?: readonly (ProviderUpgradeEntry | null | undefined)[] | null;
  registryEntries?: readonly (RegistryEntryInput | null | undefined)[] | null;
  appxEntries?: readonly (AppxEntryInput | null | undefined)[] | null;
  cachedMetadata?: CachedMetadataSource;
  catalogItems?: readonly (ArchiveCatalogItemInput | null | undefined)[] | null;
  includeSystemComponents?: boolean;
  msiEnabled?: boolean;
  providerPriority?: readonly string[] | null;
  multiProviderStrategy?: ClusterInstalledPackagesOptions['multiProviderStrategy'];
  strictOriginLock?: boolean;
  enabledProviders?: readonly string[] | null;
  versionCompareDepth?: number;
}

interface RawMergedInstalledProgram {
  id: string;
  name: string;
  publisher: string;
  installedVersion: string;
  registryDisplayVersion?: string;
  installedVersionIsLowerBound?: boolean;
  availableVersion: string;
  hasUpdate: boolean;
  packageManager: string | null;
  packageId: string | null;
  bucket?: string;
  isActive?: boolean;
  arch?: string;
  homepage: string;
  cachedIconPath: string | null;
  appxPackageFamilyName?: string;
  source: string;
  uninstallString: string;
  quietUninstallString: string;
  displayIcon: string;
  installLocation: string;
  registryKey: string;
  windowsInstaller?: number;
  canUninstall: boolean;
  inArchive: boolean;
  archiveItemId: string | null;
  archivePath: string | null;
  archiveIcon: string | null;
}

export type MergedInstalledProgram = ClusteredInstalledPackage<RawMergedInstalledProgram>;

interface StrictPathSet {
  files: Set<string>;
  dirs: Set<string>;
}

interface ComputeProviderHasUpdateParams {
  installedVersion?: string;
  availableVersion?: string;
  installedVersionIsLowerBound?: boolean;
}

interface PreparedRegistryEntry {
  idx: number;
  reg: CleanRegistryEntry;
  regKeyLower: string;
  regNameFull: string;
  regNameBase: string;
  regCompact: string;
  regPubCompact: string;
  arch: PackageArchitecture | null;
  richness: number;
  verLower: string;
}

interface RegistryIndex {
  prepared: PreparedRegistryEntry[];
  byKey: Map<string, number[]>;
  byName: Map<string, number[]>;
  byCompact: Map<string, number[]>;
}

interface ArchiveLookup {
  byPackageKey: Map<string, ArchiveCatalogItemInput[]>;
  byProductCode: Map<string, ArchiveCatalogItemInput[]>;
  byName: Map<string, ArchiveCatalogItemInput[]>;
}

interface FindArchiveMatchParams {
  packageManager?: string | null;
  packageId?: string | null;
  name?: string | null;
  productCode?: string;
}

interface RegistryMatchPackageInput {
  packageManager?: string | null;
  packageId?: string | null;
  name?: string | null;
  version?: string | null;
}

interface RegistryMatchUpgradeInput {
  name?: string | null;
  installedVersion?: string | null;
}

interface NormalizedWingetPackage {
  packageManager: 'winget';
  packageId: string;
  name: string;
  version: string;
  availableVersion: string;
  installedVersionIsLowerBound: boolean;
  source: string;
}

interface NormalizedWingetUpgrade extends WingetUpgradeEntry {
  packageId: string;
}

interface NormalizedGenericPackage {
  packageManager: string;
  packageId: string;
  name: string;
  version: string;
  installedVersionIsLowerBound: boolean;
  bucket: string;
  isActive: boolean;
  arch: string;
  source: string;
}

interface NormalizedGenericUpgrade extends ProviderUpgradeEntry {
  packageManager: string;
  packageId: string;
}

const GENERIC_ID_TAILS: ReadonlySet<string> = new Set([
  'app',
  'cli',
  'desktop',
  'client',
  'studio',
  'pro',
  'viewer',
  'player',
  'editor',
  'tool',
  'tools',
  'manager',
  'launcher',
  'installer',
  'setup',
  'updater',
  'runtime',
  'sdk',
  'core',
  'windows',
  'win',
  'x64',
  'x86',
  'stable',
  'beta',
  'nightly',
  'canary',
  'dev',
  'insiders',
  'community',
  'enterprise',
  'free',
  'lite',
  'plus',
  'home',
  'standard',
]);

const GENERIC_INSTALL_DIRS: ReadonlySet<string> = new Set([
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

function normalizeText(value: unknown): string {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]+/g, ' ')
    .trim();
}

function normalizeCompact(value: unknown): string {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]/g, '');
}

function splitCamelCaseWords(value: unknown): string {
  return String(value || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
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
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase();
}

function isGenericInstallDir(dir: string): boolean {
  if (!dir) return true;
  if (GENERIC_INSTALL_DIRS.has(dir)) return true;
  if (/^[a-z]:$/.test(dir)) return true;
  if (/\\appdata\\(local|roaming|local\\programs)$/.test(dir)) return true;
  return false;
}

function extractDirFromExePath(normPath: string): string {
  if (!normPath || !/\.(exe|ico|dll|bat|cmd|ps1|msi)$/i.test(normPath)) return normPath;
  const idx = normPath.lastIndexOf('\\');
  return idx > 0 ? normPath.slice(0, idx) : '';
}

function extractExeFromUninstall(cmd: unknown): string {
  const raw = String(cmd || '').trim();
  if (!raw) return '';
  const quotedMatch = raw.match(/^"([^"]+\.exe)"/i);
  if (quotedMatch) return quotedMatch[1];
  const exeMatch = raw.match(/^([a-z]:\\[^"]*?\.exe)\b/i);
  return exeMatch ? exeMatch[1] : '';
}

function collectStrictPaths(rawEntries: readonly unknown[]): StrictPathSet {
  const files = new Set<string>();
  const dirs = new Set<string>();
  for (const raw of rawEntries) {
    const norm = normalizeWinPath(raw);
    if (!norm) continue;
    if (/\.(exe|bat|cmd|ps1)$/i.test(norm)) {
      files.add(norm);
    }
    const dir = extractDirFromExePath(norm);
    if (dir && !isGenericInstallDir(dir)) {
      dirs.add(dir);
    }
  }
  return { files, dirs };
}

function hasExactPathMatch(archivePaths: StrictPathSet | null, reg: CleanRegistryEntry): boolean {
  if (!archivePaths || (archivePaths.files.size === 0 && archivePaths.dirs.size === 0)) return false;
  const parsedIcon = parseDisplayIcon(reg.displayIcon);
  const regPaths = collectStrictPaths([
    parsedIcon.path,
    reg.installLocation,
    extractExeFromUninstall(reg.uninstallString),
  ]);

  for (const file of archivePaths.files) {
    if (regPaths.files.has(file)) return true;
  }
  for (const dir of archivePaths.dirs) {
    if (regPaths.dirs.has(dir)) return true;
  }
  return false;
}

function resolveTruncatedWingetId(
  truncatedId: string | null | undefined,
  exportsList: readonly (WingetExportEntry | null | undefined)[],
  contextName = ''
): string {
  const cleanId = String(truncatedId || '').trim();
  if (!cleanId) return '';
  if (!cleanId.endsWith('…') && !cleanId.endsWith('...')) return cleanId;

  const prefix = cleanId.replace(/(?:…|\.\.\.)$/, '').toLowerCase();
  if (!prefix) return cleanId;

  const matches = exportsList.filter((e): e is WingetExportEntry =>
    Boolean(e?.packageId?.trim().toLowerCase().startsWith(prefix))
  );
  if (matches.length === 0) return cleanId;
  if (matches.length === 1) return String(matches[0].packageId || cleanId).trim();

  const contextArch = extractPackageArchitecture(contextName);
  const compatMatches = matches.filter((e) => {
    const expArch = extractPackageArchitecture(e.packageId, e.name);
    return !hasPackageArchitectureConflict(contextArch, expArch);
  });
  const pool = compatMatches.length > 0 ? compatMatches : matches;
  if (contextArch) {
    const exactArch = pool.find((e) => extractPackageArchitecture(e.packageId, e.name) === contextArch);
    if (exactArch?.packageId) return exactArch.packageId.trim();
  }
  const contextNorm = normalizeText(contextName);
  if (contextNorm) {
    const exactName = pool.find((e) => normalizeText(e.name) === contextNorm);
    if (exactName?.packageId) return exactName.packageId.trim();
  }
  return String(pool[0]?.packageId || cleanId).trim();
}

function registryRichnessScore(entry: CleanRegistryEntry): number {
  let score = 0;
  if (entry.quietUninstallString) score += 4;
  if (entry.uninstallString) score += 3;
  if (entry.displayIcon) score += 2;
  if (entry.installLocation) score += 2;
  if (entry.publisher) score += 1;
  return score;
}

function cleanRegistryEntries(
  entries: readonly (RegistryEntryInput | null | undefined)[] | null | undefined,
  includeSystemComponents: boolean
): CleanRegistryEntry[] {
  const deduped = new Map<string, CleanRegistryEntry>();

  for (const raw of entries || []) {
    const displayName = String(raw?.displayName || raw?.DisplayName || '').trim();
    if (!displayName) continue;

    const systemComponent = Number(raw?.systemComponent ?? raw?.SystemComponent ?? 0);
    const parentKeyName = String(raw?.parentKeyName || raw?.ParentKeyName || '').trim();
    if (!includeSystemComponents && (systemComponent === 1 || parentKeyName)) {
      continue;
    }

    const registryDisplayVersion = String(raw?.registryDisplayVersion || '').trim();
    const entry: CleanRegistryEntry = {
      displayName,
      displayVersion: String(raw?.displayVersion || raw?.DisplayVersion || '').trim(),
      ...(registryDisplayVersion ? { registryDisplayVersion } : {}),
      publisher: String(raw?.publisher || raw?.Publisher || '').trim(),
      uninstallString: String(raw?.uninstallString || raw?.UninstallString || '').trim(),
      quietUninstallString: String(raw?.quietUninstallString || raw?.QuietUninstallString || '').trim(),
      displayIcon: String(raw?.displayIcon || raw?.DisplayIcon || '').trim(),
      installLocation: String(raw?.installLocation || raw?.InstallLocation || '').trim(),
      registryKey: String(raw?.registryKey || raw?.PSChildName || '').trim(),
      windowsInstaller: Number(raw?.windowsInstaller ?? raw?.WindowsInstaller ?? 0),
    };

    const dedupeKey = `${normalizeText(displayName)}|${entry.displayVersion.toLowerCase()}`;
    const existing = deduped.get(dedupeKey);
    if (!existing || registryRichnessScore(entry) > registryRichnessScore(existing)) {
      deduped.set(dedupeKey, entry);
    }
  }

  return [...deduped.values()];
}

const REGISTRY_MATCHABLE_PMS: ReadonlySet<string> = new Set(['winget', 'msstore', 'scoop', 'chocolatey']);

const CRYPTIC_STORE_ID_RE = /^(?:9[A-Z0-9]{11}|XP[A-Z0-9]{10,})$/i;
const RAW_GUID_RE = /^\{?[A-F0-9]{8}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{12}\}?$/i;
const UNKNOWN_VERSION_RE = /^(?:-|unknown|unbekannt)$/i;
const TRIVIAL_APPX_VERSIONS: ReadonlySet<string> = new Set(['0.0.0.0', '1.0.0.0', '0.0.0', '1.0.0']);

/**
 * Erkennt kryptische MS-Store-Produkt-IDs (z. B. `9N9PHDT62W94`, `XP...`) oder rohe GUIDs.
 */
export function isCrypticStoreId(value: unknown): boolean {
  const clean = String(value || '').trim();
  if (!clean) return false;
  return CRYPTIC_STORE_ID_RE.test(clean) || RAW_GUID_RE.test(clean);
}

/**
 * Prueft, ob ein Anzeigename leer, kryptisch oder nur eine technische Paket-ID ist.
 */
export function isIdLikeDisplayName(name: unknown, packageId: unknown = ''): boolean {
  const cleanName = String(name || '').trim();
  if (!cleanName) return true;
  if (isCrypticStoreId(cleanName)) return true;

  const cleanPkgId = String(packageId || '').trim();
  if (cleanPkgId && cleanName.toLowerCase() === cleanPkgId.toLowerCase()) {
    if (
      isCrypticStoreId(cleanPkgId) ||
      cleanPkgId.includes('.') ||
      cleanPkgId.includes('/') ||
      cleanPkgId.includes(':')
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Prueft, ob eine Versionsangabe fehlt oder "Unknown"/"Unbekannt"/"-" lautet.
 */
export function isUnknownVersionString(value: unknown): boolean {
  const clean = String(value || '').trim();
  return !clean || UNKNOWN_VERSION_RE.test(clean);
}

/**
 * Bewertet anhand numerischem Versionsvergleich, ob eine angebotene Zielversion
 * wirklich neuer ist als die tatsaechlich aufgeloesete lokale Version.
 */
function computeProviderHasUpdate({
  installedVersion = '',
  availableVersion = '',
  installedVersionIsLowerBound = false,
}: ComputeProviderHasUpdateParams): boolean {
  const cleanAvail = String(availableVersion || '').trim();
  if (!cleanAvail || isUnknownVersionString(cleanAvail)) return false;

  const cleanInst = String(installedVersion || '').trim();
  if (!cleanInst || isUnknownVersionString(cleanInst)) return true;

  const parsedAvail = extractVersion(cleanAvail);
  const parsedInst = extractVersion(cleanInst);
  if (parsedAvail && parsedInst) {
    if (isZeroPaddedPeVersionMatch(parsedAvail, parsedInst)) {
      return Boolean(installedVersionIsLowerBound);
    }
    const cmp = compareVersions(parsedAvail, parsedInst, 0);
    if (cmp > 0) return true;
    if (cmp < 0) return false;
    return Boolean(installedVersionIsLowerBound);
  }

  if (cleanAvail.toLowerCase() === cleanInst.toLowerCase()) {
    return Boolean(installedVersionIsLowerBound);
  }
  return true;
}

/**
 * Waehlt aus einer priorisierten Kandidatenliste den besten menschenlesbaren Anzeigenamen
 * und vermeidet kryptische Store-IDs oder abgeschnittene Namen.
 */
export function pickBestDisplayName({ candidates = [], packageId = '' }: PickBestDisplayNameOptions = {}): string {
  const cleanList: string[] = [];
  for (const raw of candidates || []) {
    const s = String(raw || '').trim();
    if (s) cleanList.push(s);
  }
  const cleanPkgId = String(packageId || '').trim();

  // Pass 1: Echter, nicht abgeschnittener Name, der weder kryptisch noch reine ID ist
  for (const cand of cleanList) {
    if (/(?:…|\.\.\.)$/.test(cand)) continue;
    if (!isIdLikeDisplayName(cand, cleanPkgId)) return cand;
  }

  // Pass 2: Nicht-kryptischer Kandidat (z. B. falls Paket-ID selbst der einzige Name ist)
  for (const cand of cleanList) {
    if (!isCrypticStoreId(cand)) return cand;
  }

  return cleanList[0] || cleanPkgId;
}

function getAppxPkgNameWithoutPublisher(packageName: unknown): string {
  const raw = String(packageName || '').trim();
  if (!raw) return '';
  // Bei AppX-Namen wie "AD2F1837.HPPrinterControl" den sprechenden Teil nach dem Punkt beruecksichtigen
  const dotIdx = raw.indexOf('.');
  return dotIdx !== -1 && dotIdx < raw.length - 1 ? raw.slice(dotIdx + 1) : raw;
}

/**
 * Ordnet einem MS-Store-/Provider-Paket das am besten passende lokale AppX-Manifest/StartApps-Objekt zu.
 */
export function matchAppxEntryForPackage<T extends AppxEntryInput = AppxEntryInput>(
  pkg: AppxMatchPackageInput | null | undefined,
  appxEntries: readonly (T | null | undefined)[] | null | undefined = []
): T | null {
  if (!pkg || !Array.isArray(appxEntries) || appxEntries.length === 0) return null;

  const pkgId = String(pkg.packageId || '').trim();
  const pkgIdLower = pkgId.toLowerCase();
  const familyHint = String(pkg.appxPackageFamilyName || '')
    .trim()
    .toLowerCase();
  const pkgVer = String(pkg.version || pkg.installedVersion || '')
    .trim()
    .toLowerCase();
  const pkgPubCompact = normalizeCompact(pkg.publisher || '');

  const rawName = String(pkg.name || '').trim();
  const hasReadableName = Boolean(rawName && !isCrypticStoreId(rawName) && !/(?:…|\.\.\.)$/.test(rawName));
  const pkgNameNorm = hasReadableName ? normalizeText(stripVersionSuffix(rawName)) : '';
  const pkgNameCompact = hasReadableName ? normalizeCompact(stripVersionSuffix(rawName)) : '';

  // Eindeutigkeit einer Versionsnummer vorab bestimmen (nur bei 3+ Teilen ohne triviale 1.0.0.0)
  const versionCounts = new Map<string, number>();
  for (const entry of appxEntries) {
    const v = String(entry?.version || '')
      .trim()
      .toLowerCase();
    if (v) versionCounts.set(v, (versionCounts.get(v) || 0) + 1);
  }

  let bestEntry: T | null = null;
  let bestScore = 0;

  for (const appx of appxEntries) {
    if (!appx || typeof appx !== 'object') continue;
    let score = 0;

    const appxFamily = String(appx.packageFamilyName || '')
      .trim()
      .toLowerCase();
    const appxName = String(appx.name || '')
      .trim()
      .toLowerCase();
    const appxDisp = String(appx.displayName || '').trim();
    const appxDispNorm = normalizeText(stripVersionSuffix(appxDisp));
    const appxDispCompact = normalizeCompact(stripVersionSuffix(appxDisp));
    const appxTailCompact = normalizeCompact(getAppxPkgNameWithoutPublisher(appx.name));
    const appxFullCompact = normalizeCompact(appx.name);
    const appxPubCompact = normalizeCompact(appx.publisherDisplayName || '');
    const appxVer = String(appx.version || '')
      .trim()
      .toLowerCase();

    if (familyHint && appxFamily && familyHint === appxFamily) {
      score = Math.max(score, 1100);
    }

    if (pkgIdLower && ((appxFamily && appxFamily === pkgIdLower) || (appxName && appxName === pkgIdLower))) {
      score = Math.max(score, 1000);
    }

    if (pkgNameNorm && appxDispNorm) {
      if (pkgNameNorm === appxDispNorm || (pkgNameCompact && pkgNameCompact === appxDispCompact)) {
        score = Math.max(score, 900);
      } else if (pkgNameCompact.length >= 3 && appxDispCompact.length >= 3) {
        if (appxDispCompact.startsWith(pkgNameCompact) || pkgNameCompact.startsWith(appxDispCompact)) {
          score = Math.max(score, 820);
        } else if (
          (pkgNameCompact.length >= 5 && appxDispCompact.includes(pkgNameCompact)) ||
          (appxDispCompact.length >= 5 && pkgNameCompact.includes(appxDispCompact))
        ) {
          score = Math.max(score, 720);
        }
      }
    }

    if (pkgNameCompact.length >= 3 && (appxTailCompact || appxFullCompact)) {
      if (pkgNameCompact === appxTailCompact || pkgNameCompact === appxFullCompact) {
        score = Math.max(score, 850);
      } else if (
        (appxTailCompact.length >= 4 &&
          (appxTailCompact.includes(pkgNameCompact) || pkgNameCompact.includes(appxTailCompact))) ||
        (appxFullCompact.length >= 5 && pkgNameCompact.includes(appxFullCompact))
      ) {
        score = Math.max(score, 680);
      }
    }

    // Eindeutige nicht-triviale Version (z. B. 159.1.1160.0) als Fallback fuer kryptische Store-IDs ohne lesbaren Namen
    if (
      score === 0 &&
      !hasReadableName &&
      pkgVer &&
      !isUnknownVersionString(pkgVer) &&
      !TRIVIAL_APPX_VERSIONS.has(pkgVer) &&
      pkgVer.split('.').length >= 3 &&
      appxVer === pkgVer &&
      versionCounts.get(pkgVer) === 1
    ) {
      score = 600;
    }

    if (score === 0) continue;

    if (pkgVer && appxVer && !isUnknownVersionString(pkgVer)) {
      if (appxVer === pkgVer) score += 120;
      else if (appxVer.startsWith(pkgVer) || pkgVer.startsWith(appxVer)) score += 60;
    }

    if (
      pkgPubCompact &&
      appxPubCompact &&
      (pkgPubCompact === appxPubCompact ||
        appxPubCompact.includes(pkgPubCompact) ||
        pkgPubCompact.includes(appxPubCompact))
    ) {
      score += 80;
    }

    if (score > bestScore) {
      bestScore = score;
      bestEntry = appx;
    }
  }

  return bestEntry;
}

function prepareRegistryIndex(registryEntries: readonly CleanRegistryEntry[]): RegistryIndex {
  const prepared: PreparedRegistryEntry[] = registryEntries.map((reg, idx) => {
    const stripped = stripVersionSuffix(reg.displayName);
    return {
      idx,
      reg,
      regKeyLower: reg.registryKey ? reg.registryKey.toLowerCase() : '',
      regNameFull: normalizeText(reg.displayName),
      regNameBase: normalizeText(stripped),
      regCompact: normalizeCompact(stripped),
      regPubCompact: normalizeCompact(reg.publisher),
      arch: extractPackageArchitecture(reg.displayName),
      richness: registryRichnessScore(reg),
      verLower: reg.displayVersion ? reg.displayVersion.toLowerCase() : '',
    };
  });

  const byKey = new Map<string, number[]>();
  const byName = new Map<string, number[]>();
  const byCompact = new Map<string, number[]>();

  const push = (map: Map<string, number[]>, key: string, idx: number): void => {
    if (!key) return;
    let arr = map.get(key);
    if (!arr) {
      arr = [];
      map.set(key, arr);
    }
    arr.push(idx);
  };

  for (const p of prepared) {
    push(byKey, p.regKeyLower, p.idx);
    push(byName, p.regNameFull, p.idx);
    if (p.regNameBase && p.regNameBase !== p.regNameFull) push(byName, p.regNameBase, p.idx);
    push(byCompact, p.regCompact, p.idx);
  }

  return { prepared, byKey, byName, byCompact };
}

function findMatchingRegistryIndex(
  pkgItem: RegistryMatchPackageInput,
  upgradeInfo: RegistryMatchUpgradeInput | null,
  registryEntries: readonly CleanRegistryEntry[],
  usedRegIndices: ReadonlySet<number>,
  archiveLookup: ArchiveLookup | null = null,
  cachedMeta: CachedPackageMetadata | null = null,
  regIndex: RegistryIndex | null = null
): number {
  const pkgPm = String(pkgItem.packageManager || 'winget')
    .trim()
    .toLowerCase();
  if (!REGISTRY_MATCHABLE_PMS.has(pkgPm)) {
    return -1;
  }
  const pkgId = String(pkgItem.packageId || '').trim();
  const pkgIdLower = pkgId.toLowerCase();
  const idSegments = pkgId
    .split('.')
    .map((p) => p.trim())
    .filter(Boolean);
  const idPartsCompact = idSegments.map((p) => normalizeCompact(p)).filter((p) => p.length >= 2);
  const rawTail = idSegments[idSegments.length - 1] || '';
  const idTailCompact = normalizeCompact(rawTail);
  const idTailSpaced = normalizeText(splitCamelCaseWords(rawTail));
  const idPublisherCompact = idPartsCompact[0] || '';
  const idFullCompact = normalizeCompact(idSegments.join(''));

  const pkgVer = (pkgItem.version || upgradeInfo?.installedVersion || '').toLowerCase();
  const archiveCandidates = archiveLookup?.byPackageKey?.get(`${pkgPm}:${pkgIdLower}`) || [];
  const archiveItem =
    archiveCandidates.find((cand) => !isArchiveMatchRejected(cand, pkgPm, pkgId)) || archiveCandidates[0] || null;
  const pkgArch = extractPackageArchitecture(
    pkgId,
    pkgItem.name,
    upgradeInfo?.name,
    cachedMeta?.name,
    archiveItem?.name
  );
  const archivePaths = archiveItem
    ? collectStrictPaths([
        archiveItem.validInstallPath,
        ...(archiveItem.autoPaths || []),
        ...(archiveItem.installPaths || []),
      ])
    : null;

  const exactNameCandidates = new Set<string>();
  const addNameCandidate = (raw: unknown): void => {
    if (!raw) return;
    const full = normalizeText(raw);
    const base = normalizeText(stripVersionSuffix(raw));
    if (full) exactNameCandidates.add(full);
    if (base) exactNameCandidates.add(base);
  };
  addNameCandidate(upgradeInfo?.name);
  if (pkgItem?.name && !isIdLikeDisplayName(pkgItem.name, pkgId)) {
    addNameCandidate(pkgItem.name);
  }
  if (cachedMeta?.name && !isIdLikeDisplayName(cachedMeta.name, pkgId)) {
    addNameCandidate(cachedMeta.name);
  }
  if (archiveItem) {
    addNameCandidate(archiveItem.name);
    addNameCandidate(archiveItem.detectedName);
    for (const a of archiveItem.matchAliases || []) addNameCandidate(a);
    for (const s of archiveItem.searchNames || []) addNameCandidate(s);
  }

  let bestIdx = -1;
  let bestScore = 0;

  let candidateIndices: number[] | null = null;
  if (regIndex && !archivePaths) {
    const candSet = new Set<number>();
    const collect = (map: Map<string, number[]>, key: string): void => {
      if (!key) return;
      const arr = map.get(key);
      if (arr) {
        for (const i of arr) {
          if (!usedRegIndices.has(i)) candSet.add(i);
        }
      }
    };
    collect(regIndex.byKey, pkgIdLower);
    for (const nameCand of exactNameCandidates) collect(regIndex.byName, nameCand);
    if (idFullCompact) collect(regIndex.byCompact, idFullCompact);
    if (idTailCompact && idTailCompact.length >= 2 && !GENERIC_ID_TAILS.has(idTailCompact)) {
      collect(regIndex.byCompact, idTailCompact);
      if (idTailSpaced) collect(regIndex.byName, idTailSpaced);
    }
    if (candSet.size === 0) return -1;
    candidateIndices = [...candSet];
  }

  const totalCount = candidateIndices ? candidateIndices.length : registryEntries.length;
  for (let pos = 0; pos < totalCount; pos++) {
    const i = candidateIndices ? candidateIndices[pos] : pos;
    if (usedRegIndices.has(i)) continue;
    const prep = regIndex ? regIndex.prepared[i] : null;
    const reg = prep ? prep.reg : registryEntries[i];
    const regArch = prep ? prep.arch : extractPackageArchitecture(reg.displayName);
    if (hasPackageArchitectureConflict(pkgArch, regArch)) continue;
    let tierScore = 0;

    // Tier 1: Exakter Registry-Schluessel == Winget-Paket-ID
    const regKeyLower = prep ? prep.regKeyLower : reg.registryKey ? reg.registryKey.toLowerCase() : '';
    if (regKeyLower && regKeyLower === pkgIdLower) {
      tierScore = Math.max(tierScore, 1000);
    }

    // Tier 2: Exakter Installations-/Executable-Pfad eines mit dieser Winget-ID verknuepften Archiv-Eintrags
    if (archivePaths && hasExactPathMatch(archivePaths, reg)) {
      tierScore = Math.max(tierScore, 900);
    }

    const regNameFull = prep ? prep.regNameFull : normalizeText(reg.displayName);
    const regNameBase = prep ? prep.regNameBase : normalizeText(stripVersionSuffix(reg.displayName));
    const regCompact = prep ? prep.regCompact : normalizeCompact(stripVersionSuffix(reg.displayName));
    const regPubCompact = prep ? prep.regPubCompact : normalizeCompact(reg.publisher);

    // Tier 3: Exakter normalisierter Name (aus Winget-Upgrade-Liste oder verknuepftem Archiv-Eintrag)
    if (
      (regNameFull && exactNameCandidates.has(regNameFull)) ||
      (regNameBase && exactNameCandidates.has(regNameBase))
    ) {
      tierScore = Math.max(tierScore, 800);
    }

    // Tier 4: Exakter kompakter Match auf Publisher+Name oder eindeutigen Paket-ID-Tail (ohne Substring-Raten!)
    if (idFullCompact && regCompact === idFullCompact) {
      tierScore = Math.max(tierScore, 750);
    } else if (
      idTailCompact &&
      idTailCompact.length >= 2 &&
      !GENERIC_ID_TAILS.has(idTailCompact) &&
      (regCompact === idTailCompact || (idTailSpaced && regNameBase === idTailSpaced))
    ) {
      tierScore = Math.max(tierScore, 700);
    }

    // Kein strikter Treffer -> niemals per Substring zuordnen!
    if (tierScore === 0) continue;

    let tieScore = tierScore + (prep ? prep.richness : registryRichnessScore(reg));
    if (pkgArch && regArch && pkgArch === regArch) {
      tieScore += 30;
    }
    if (idPublisherCompact && regPubCompact && regPubCompact === idPublisherCompact) {
      tieScore += 15;
    }
    if (pkgVer && (prep ? prep.verLower : reg.displayVersion)) {
      const regVer = prep ? prep.verLower : reg.displayVersion.toLowerCase();
      const origRegVer = reg.registryDisplayVersion ? reg.registryDisplayVersion.toLowerCase() : '';
      if (regVer === pkgVer || (origRegVer && origRegVer === pkgVer)) tieScore += 20;
      else if (regVer.startsWith(pkgVer) || pkgVer.startsWith(regVer)) tieScore += 10;
    }

    if (tieScore > bestScore) {
      bestScore = tieScore;
      bestIdx = i;
    }
  }

  return bestIdx;
}

function buildArchiveLookup(
  catalogItems: readonly (ArchiveCatalogItemInput | null | undefined)[] | null | undefined
): ArchiveLookup {
  const byPackageKey = new Map<string, ArchiveCatalogItemInput[]>();
  const byProductCode = new Map<string, ArchiveCatalogItemInput[]>();
  const byName = new Map<string, ArchiveCatalogItemInput[]>();

  const pushArchive = (
    map: Map<string, ArchiveCatalogItemInput[]>,
    key: string,
    item: ArchiveCatalogItemInput
  ): void => {
    if (!key) return;
    let bucket = map.get(key);
    if (!bucket) {
      bucket = [];
      map.set(key, bucket);
    }
    if (!bucket.includes(item)) {
      bucket.push(item);
    }
  };

  for (const item of catalogItems || []) {
    if (!item) continue;
    const rejected = normalizeRejectedBindings(item.rejectedBindings);
    const pm = (item.packageManager || (item.wingetId ? 'winget' : '')).trim().toLowerCase();
    const pid = (item.packageId || item.wingetId || '').trim().toLowerCase();
    if (pm && pid) {
      pushArchive(byPackageKey, `${pm}:${pid}`, item);
    }
    if (item.wingetId) {
      const cleanWinget = item.wingetId.trim().toLowerCase();
      if (cleanWinget) {
        pushArchive(byPackageKey, `winget:${cleanWinget}`, item);
      }
    }
    if (Array.isArray(item.providerBindings)) {
      for (const b of item.providerBindings) {
        if (!b || b.origin === 'suggested') continue;
        const bPm = String(b.provider || '')
          .trim()
          .toLowerCase();
        const bPid = String(b.packageId || '')
          .trim()
          .toLowerCase();
        if (!bPm || !bPid) continue;
        if (b.origin !== 'manual' && isBindingRejected(bPm, bPid, rejected)) continue;
        pushArchive(byPackageKey, `${bPm}:${bPid}`, item);
      }
    }
    const fpCode = normalizeMsiProductCode(item.binaryFingerprint?.productCode || '');
    if (fpCode) {
      pushArchive(byProductCode, fpCode, item);
    }
    const fpName =
      item.binaryFingerprint?.productName && !isGenericInstallerLabel(item.binaryFingerprint.productName)
        ? item.binaryFingerprint.productName
        : '';
    const candidates = [
      item.name,
      item.detectedName,
      ...(item.matchAliases || []),
      fpName,
      ...(item.searchNames || []),
    ].filter((c): c is string => Boolean(c) && !isGenericInstallerLabel(c));
    for (const c of candidates) {
      const norm = normalizeText(c);
      if (norm) {
        pushArchive(byName, norm, item);
      }
      const strippedNorm = normalizeText(stripVersionSuffix(c));
      if (strippedNorm && strippedNorm !== norm) {
        pushArchive(byName, strippedNorm, item);
      }
    }
  }

  return { byPackageKey, byProductCode, byName };
}

function isArchiveMatchRejected(
  candidate: ArchiveCatalogItemInput | null | undefined,
  packageManager: string | null | undefined,
  packageId: string | null | undefined
): boolean {
  if (!candidate || !packageManager || !packageId) return false;
  return isBindingRejected(packageManager, packageId, candidate.rejectedBindings);
}

function getArchiveExplicitProviderIds(item: ArchiveCatalogItemInput, pm: string): Set<string> {
  const ids = new Set<string>();
  const cleanPm = pm.trim().toLowerCase();
  if (!cleanPm) return ids;
  const legacyPm = (item.packageManager || (item.wingetId ? 'winget' : '')).trim().toLowerCase();
  const legacyPid = (item.packageId || item.wingetId || '').trim().toLowerCase();
  if (legacyPm === cleanPm && legacyPid) ids.add(legacyPid);
  if (cleanPm === 'winget' && item.wingetId?.trim()) ids.add(item.wingetId.trim().toLowerCase());
  const rejected = normalizeRejectedBindings(item.rejectedBindings);
  if (Array.isArray(item.providerBindings)) {
    for (const b of item.providerBindings) {
      if (!b || b.origin === 'suggested') continue;
      const bPm = String(b.provider || '')
        .trim()
        .toLowerCase();
      const bPid = String(b.packageId || '')
        .trim()
        .toLowerCase();
      if (bPm !== cleanPm || !bPid) continue;
      if (b.origin !== 'manual' && isBindingRejected(bPm, bPid, rejected)) continue;
      ids.add(bPid);
    }
  }
  return ids;
}

function findArchiveMatch(
  lookup: ArchiveLookup,
  { packageManager, packageId, name, productCode = '' }: FindArchiveMatchParams
): ArchiveCatalogItemInput | null {
  const cleanPm = String(packageManager || '')
    .trim()
    .toLowerCase();
  const cleanPid = String(packageId || '').trim();
  const cleanPidLower = cleanPid.toLowerCase();
  const targetArch = extractPackageArchitecture(cleanPid, name);

  const pickCompatible = (
    candidates: readonly ArchiveCatalogItemInput[] | undefined,
    { isNameFallback = false }: { isNameFallback?: boolean } = {}
  ): ArchiveCatalogItemInput | null => {
    if (!candidates || candidates.length === 0) return null;
    let fallbackHit: ArchiveCatalogItemInput | null = null;
    for (const hit of candidates) {
      if (!hit) continue;
      if (isArchiveMatchRejected(hit, cleanPm, cleanPid)) continue;
      const itemArch = extractPackageArchitecture(hit.packageId || hit.wingetId, hit.name, hit.detectedName);
      if (hasPackageArchitectureConflict(targetArch, itemArch)) continue;
      if (isNameFallback) {
        if (hasProductEditionOrTrackConflict(hit.name, name)) continue;
        if (cleanPm && cleanPidLower) {
          const explicitIds = getArchiveExplicitProviderIds(hit, cleanPm);
          if (explicitIds.size > 0 && !explicitIds.has(cleanPidLower)) continue;
        }
      }
      if (targetArch && itemArch === targetArch) return hit;
      if (!fallbackHit) fallbackHit = hit;
    }
    return fallbackHit;
  };

  if (cleanPm && cleanPidLower) {
    const direct = pickCompatible(lookup.byPackageKey.get(`${cleanPm}:${cleanPidLower}`));
    if (direct) return direct;
  }
  const cleanCode = normalizeMsiProductCode(productCode || (cleanPm === 'msi' ? cleanPid : ''));
  if (cleanCode) {
    const byCode = pickCompatible(lookup.byProductCode.get(cleanCode));
    if (byCode) return byCode;
  }
  if (!name || isGenericInstallerLabel(name)) return null;
  // Vollen Namen (inkl. Architektur-Token wie x64/x86) vor gekuerztem Basisnamen pruefen
  const fullName = normalizeText(name);
  if (fullName) {
    const hit = pickCompatible(lookup.byName.get(fullName), { isNameFallback: true });
    if (hit) return hit;
  }
  const baseName = normalizeText(stripVersionSuffix(name));
  if (baseName && baseName !== fullName) {
    const hit = pickCompatible(lookup.byName.get(baseName), { isNameFallback: true });
    if (hit) return hit;
  }
  return null;
}

function lookupCachedMeta(
  cachedMetadata: CachedMetadataSource,
  pm: string,
  pkgId: string
): CachedPackageMetadata | null {
  if (!cachedMetadata || !pm || !pkgId) return null;
  const key = `${pm}:${pkgId.toLowerCase()}`;
  if (typeof cachedMetadata === 'function') {
    return cachedMetadata(pm, pkgId, key) || null;
  }
  if (cachedMetadata instanceof Map) {
    return cachedMetadata.get(key) || cachedMetadata.get(pkgId.toLowerCase()) || null;
  }
  if (typeof cachedMetadata === 'object') {
    return cachedMetadata[key] || cachedMetadata[pkgId.toLowerCase()] || null;
  }
  return null;
}

function resolveTruncatedGenericId(truncatedId: string, candidateIds: readonly string[]): string {
  if (!truncatedId) return '';
  if (!truncatedId.endsWith('…') && !truncatedId.endsWith('...')) return truncatedId;
  const prefix = truncatedId.replace(/(?:…|\.\.\.)$/, '').toLowerCase();
  if (!prefix) return truncatedId;
  const match = candidateIds.find((id) => id.toLowerCase().startsWith(prefix));
  return match || truncatedId;
}

/**
 * Fuehrt `winget export`, `winget upgrade`, zusaetzliche System-Provider (`scoop`, `chocolatey`, `msstore`, `msi`),
 * Windows-Registry-Uninstall-Daten, AppX-Inventar, gecachte `show()`-Metadaten und den Archiv-Katalog zusammen.
 */
export function mergeInstalledSoftware({
  wingetExports = [],
  wingetUpgrades = [],
  providerInstalled = [],
  providerUpgrades = [],
  registryEntries = [],
  appxEntries = [],
  cachedMetadata = null,
  catalogItems = [],
  includeSystemComponents = false,
  msiEnabled = false,
  providerPriority = [],
  multiProviderStrategy = 'priority-first',
  strictOriginLock = true,
  enabledProviders = null,
  versionCompareDepth = 3,
}: MergeInstalledSoftwareOptions = {}): MergedInstalledProgram[] {
  const cleanRegistry = cleanRegistryEntries(registryEntries, includeSystemComponents);
  const archiveLookup = buildArchiveLookup(catalogItems);

  const hasSeparateMsStore =
    (providerInstalled || []).some((p) => String(p?.packageManager || '').toLowerCase() === 'msstore') ||
    (providerUpgrades || []).some((u) => String(u?.packageManager || '').toLowerCase() === 'msstore');

  const filteredWingetExports = hasSeparateMsStore
    ? (wingetExports || []).filter((e) => String(e?.source || '').toLowerCase() !== 'msstore')
    : wingetExports || [];
  const filteredWingetUpgrades = hasSeparateMsStore
    ? (wingetUpgrades || []).filter((u) => String(u?.source || '').toLowerCase() !== 'msstore')
    : wingetUpgrades || [];

  const upgradeById = new Map<string, NormalizedWingetUpgrade>();
  for (const up of filteredWingetUpgrades) {
    if (!up) continue;
    const resolvedId = resolveTruncatedWingetId(up.packageId || up.id, filteredWingetExports, up.name || '');
    if (resolvedId) {
      upgradeById.set(resolvedId.toLowerCase(), { ...up, packageId: resolvedId });
    }
  }

  const wingetMap = new Map<string, NormalizedWingetPackage>();
  for (const exp of filteredWingetExports) {
    const cleanExpId = String(exp?.packageId || '').trim();
    if (!cleanExpId) continue;
    const key = cleanExpId.toLowerCase();
    wingetMap.set(key, {
      packageManager: 'winget',
      packageId: cleanExpId,
      name: String(exp?.name || '').trim(),
      version: exp?.version || '',
      availableVersion: String(exp?.availableVersion || '').trim(),
      installedVersionIsLowerBound: Boolean(exp?.installedVersionIsLowerBound),
      source: exp?.source || 'winget',
    });
    if (exp?.availableVersion && !upgradeById.has(key)) {
      upgradeById.set(key, {
        packageManager: 'winget',
        packageId: cleanExpId,
        name: String(exp.name || '').trim(),
        installedVersion: exp.version || '',
        availableVersion: String(exp.availableVersion).trim(),
        installedVersionIsLowerBound: Boolean(exp.installedVersionIsLowerBound),
        source: exp.source || 'winget',
      });
    }
  }
  for (const [key, up] of upgradeById.entries()) {
    const existingWinget = wingetMap.get(key);
    if (!existingWinget) {
      wingetMap.set(key, {
        packageManager: 'winget',
        packageId: up.packageId,
        name: String(up.name || '').trim(),
        version: up.installedVersion || '',
        availableVersion: up.availableVersion || '',
        installedVersionIsLowerBound: Boolean(up.installedVersionIsLowerBound),
        source: up.source || 'winget',
      });
    } else if (up.name && !existingWinget.name) {
      existingWinget.name = String(up.name).trim();
    }
  }

  const knownMsStoreIds: string[] = [];
  for (const exp of wingetExports || []) {
    if (String(exp?.source || '').toLowerCase() === 'msstore' && exp?.packageId) {
      knownMsStoreIds.push(String(exp.packageId).trim());
    }
  }
  for (const pkg of providerInstalled || []) {
    if (String(pkg?.packageManager || '').toLowerCase() === 'msstore' && (pkg?.packageId || pkg?.id)) {
      const pid = String(pkg.packageId || pkg.id).trim();
      if (!pid.endsWith('…') && !pid.endsWith('...')) {
        knownMsStoreIds.push(pid);
      }
    }
  }

  const genericUpgradeByKey = new Map<string, NormalizedGenericUpgrade>();
  const upsertGenericUpgrade = (up: ProviderUpgradeEntry | null | undefined, forcedPm = ''): void => {
    if (!up) return;
    const pm =
      forcedPm ||
      String(up.packageManager || '')
        .trim()
        .toLowerCase();
    let pkgId = String(up.packageId || up.id || '').trim();
    if (!pm || !pkgId || pm === 'winget' || pm === 'archive') return;
    if (pm === 'msstore') {
      pkgId = resolveTruncatedGenericId(pkgId, knownMsStoreIds);
    }
    const key = `${pm}:${pkgId.toLowerCase()}`;
    const existing = genericUpgradeByKey.get(key);
    if (!existing) {
      genericUpgradeByKey.set(key, { ...up, packageManager: pm, packageId: pkgId });
      return;
    }
    genericUpgradeByKey.set(key, {
      ...existing,
      ...up,
      packageManager: pm,
      packageId: pkgId,
      name: pickBestDisplayName({ candidates: [existing.name, up.name], packageId: pkgId, packageManager: pm }),
      availableVersion: existing.availableVersion || up.availableVersion || '',
      installedVersion: !isUnknownVersionString(existing.installedVersion)
        ? existing.installedVersion
        : up.installedVersion || existing.installedVersion || '',
      installedVersionIsLowerBound: Boolean(existing.installedVersionIsLowerBound || up.installedVersionIsLowerBound),
    });
  };

  for (const up of providerUpgrades || []) {
    upsertGenericUpgrade(up);
  }

  // Fallback: Falls `winget upgrade` (allgemein) MS-Store-Upgrades enthaelt, fuer `msstore` retten
  if (hasSeparateMsStore) {
    for (const up of wingetUpgrades || []) {
      if (up && String(up.source || '').toLowerCase() === 'msstore') {
        upsertGenericUpgrade({ ...up, source: 'msstore' }, 'msstore');
      }
    }
  }

  const genericPkgMap = new Map<string, NormalizedGenericPackage>();
  for (const pkg of providerInstalled || []) {
    if (!pkg) continue;
    const pm = String(pkg.packageManager || '')
      .trim()
      .toLowerCase();
    const pkgId = String(pkg.packageId || pkg.id || '').trim();
    if (!pm || !pkgId || pm === 'winget' || pm === 'archive' || pm === 'msi') continue;

    if (pkg.availableVersion) {
      upsertGenericUpgrade(
        {
          packageManager: pm,
          packageId: pkgId,
          name: pkg.name || '',
          installedVersion: pkg.version || pkg.installedVersion || '',
          availableVersion: pkg.availableVersion,
          installedVersionIsLowerBound: Boolean(pkg.installedVersionIsLowerBound),
          source: pkg.source || pm,
        },
        pm
      );
    }

    const key = `${pm}:${pkgId.toLowerCase()}`;
    const existing = genericPkgMap.get(key);
    if (!existing) {
      genericPkgMap.set(key, {
        packageManager: pm,
        packageId: pkgId,
        name: String(pkg.name || '').trim(),
        version: String(pkg.version || pkg.installedVersion || '').trim(),
        installedVersionIsLowerBound: Boolean(pkg.installedVersionIsLowerBound),
        bucket: String(pkg.bucket || '').trim(),
        isActive: Boolean(pkg.isActive),
        arch: String(pkg.arch || '').trim(),
        source: String(pkg.source || pm).trim(),
      });
    } else {
      existing.name = pickBestDisplayName({
        candidates: [existing.name, pkg.name],
        packageId: pkgId,
        packageManager: pm,
      });
      if (isUnknownVersionString(existing.version) && !isUnknownVersionString(pkg.version || pkg.installedVersion)) {
        existing.version = String(pkg.version || pkg.installedVersion || '').trim();
      }
    }
  }
  for (const [key, up] of genericUpgradeByKey.entries()) {
    if (!genericPkgMap.has(key)) {
      const pm = String(up.packageManager).trim().toLowerCase();
      const pkgId = String(up.packageId || up.id).trim();
      genericPkgMap.set(key, {
        packageManager: pm,
        packageId: pkgId,
        name: String(up.name || '').trim(),
        version: String(up.installedVersion || '').trim(),
        installedVersionIsLowerBound: Boolean(up.installedVersionIsLowerBound),
        bucket: String(up.bucket || '').trim(),
        isActive: Boolean(up.isActive),
        arch: String(up.arch || '').trim(),
        source: String(up.source || pm).trim(),
      });
    }
  }

  const usedRegIndices = new Set<number>();
  const regIndex = prepareRegistryIndex(cleanRegistry);
  const programs: RawMergedInstalledProgram[] = [];

  for (const wg of wingetMap.values()) {
    const up = upgradeById.get(wg.packageId.toLowerCase()) || null;
    const cachedMeta = lookupCachedMeta(cachedMetadata, 'winget', wg.packageId);
    const regIdx = findMatchingRegistryIndex(
      wg,
      up,
      cleanRegistry,
      usedRegIndices,
      archiveLookup,
      cachedMeta,
      regIndex
    );
    const reg = regIdx !== -1 ? cleanRegistry[regIdx] : null;
    if (regIdx !== -1) usedRegIndices.add(regIdx);

    const archiveMatch = findArchiveMatch(archiveLookup, {
      packageManager: 'winget',
      packageId: wg.packageId,
      name: reg?.displayName || wg.name || up?.name || cachedMeta?.name || wg.packageId,
    });
    const displayName = pickBestDisplayName({
      candidates: [reg?.displayName, wg.name, up?.name, cachedMeta?.name, archiveMatch?.name],
      packageId: wg.packageId,
      packageManager: 'winget',
    });

    const regVersion = reg && !isUnknownVersionString(reg.displayVersion) ? String(reg.displayVersion).trim() : '';
    const rawWgVersion = !isUnknownVersionString(wg.version) ? String(wg.version).trim() : '';
    const rawUpVersion = up && !isUnknownVersionString(up.installedVersion) ? String(up.installedVersion).trim() : '';
    const rawLowerBound = Boolean(up?.installedVersionIsLowerBound || wg.installedVersionIsLowerBound);

    const installedVersion = regVersion || rawWgVersion || rawUpVersion || '';
    const hasExactLocalVersion = Boolean(regVersion || (rawWgVersion && !wg.installedVersionIsLowerBound));
    const installedVersionIsLowerBound = Boolean(rawLowerBound && !hasExactLocalVersion);
    const availableVersion = up?.availableVersion || wg.availableVersion || '';
    const hasUpdate = computeProviderHasUpdate({
      installedVersion,
      availableVersion,
      installedVersionIsLowerBound,
    });

    programs.push({
      id: `winget:${wg.packageId.toLowerCase()}`,
      name: displayName,
      publisher: reg?.publisher || cachedMeta?.publisher || cachedMeta?.author || '',
      installedVersion,
      ...(reg?.registryDisplayVersion ? { registryDisplayVersion: reg.registryDisplayVersion } : {}),
      installedVersionIsLowerBound,
      availableVersion: hasUpdate ? availableVersion : '',
      hasUpdate,
      packageManager: 'winget',
      packageId: wg.packageId,
      homepage: cachedMeta?.homepage || cachedMeta?.repositoryUrl || '',
      cachedIconPath: null,
      source: wg.source || up?.source || 'winget',
      uninstallString: reg?.uninstallString || '',
      quietUninstallString: reg?.quietUninstallString || '',
      displayIcon: reg?.displayIcon || '',
      installLocation: reg?.installLocation || '',
      registryKey: reg?.registryKey || '',
      canUninstall: true,
      inArchive: Boolean(archiveMatch),
      archiveItemId: archiveMatch?.id || null,
      archivePath: archiveMatch?.path || null,
      archiveIcon: archiveMatch?.icon || null,
    });
  }

  for (const [key, provPkg] of genericPkgMap.entries()) {
    const up = genericUpgradeByKey.get(key) || null;
    const cachedMeta = lookupCachedMeta(cachedMetadata, provPkg.packageManager, provPkg.packageId);
    const regIdx = findMatchingRegistryIndex(
      provPkg,
      up,
      cleanRegistry,
      usedRegIndices,
      archiveLookup,
      cachedMeta,
      regIndex
    );
    const reg = regIdx !== -1 ? cleanRegistry[regIdx] : null;
    if (regIdx !== -1) usedRegIndices.add(regIdx);

    const appx =
      provPkg.packageManager === 'msstore'
        ? matchAppxEntryForPackage(
            {
              ...provPkg,
              name: pickBestDisplayName({
                candidates: [provPkg.name, up?.name, cachedMeta?.name, reg?.displayName],
                packageId: provPkg.packageId,
                packageManager: 'msstore',
              }),
              publisher: reg?.publisher || cachedMeta?.publisher || '',
            },
            appxEntries
          )
        : null;

    const candidateNames =
      provPkg.packageManager === 'msstore'
        ? [appx?.displayName, cachedMeta?.name, provPkg.name, up?.name, reg?.displayName]
        : [reg?.displayName, cachedMeta?.name, up?.name, provPkg.name];

    const prelimName = pickBestDisplayName({
      candidates: candidateNames,
      packageId: provPkg.packageId,
      packageManager: provPkg.packageManager,
    });
    const archiveMatch = findArchiveMatch(archiveLookup, {
      packageManager: provPkg.packageManager,
      packageId: provPkg.packageId,
      name: prelimName,
    });
    const displayName = pickBestDisplayName({
      candidates: [...candidateNames, archiveMatch?.name],
      packageId: provPkg.packageId,
      packageManager: provPkg.packageManager,
    });

    const regVersion = reg && !isUnknownVersionString(reg.displayVersion) ? String(reg.displayVersion).trim() : '';
    const appxVersion = appx && !isUnknownVersionString(appx.version) ? String(appx.version).trim() : '';
    const provVersion = !isUnknownVersionString(provPkg.version) ? String(provPkg.version).trim() : '';
    const upInstVersion = up && !isUnknownVersionString(up.installedVersion) ? String(up.installedVersion).trim() : '';
    const rawLowerBound = Boolean(up?.installedVersionIsLowerBound || provPkg.installedVersionIsLowerBound);

    let installedVersion = '';
    let resolvedFromExactSource = false;
    if (provPkg.packageManager === 'msstore' && appxVersion) {
      installedVersion = appxVersion;
      resolvedFromExactSource = true;
    } else if (rawLowerBound && (regVersion || appxVersion)) {
      installedVersion = regVersion || appxVersion;
      resolvedFromExactSource = true;
    } else if (provVersion && !provPkg.installedVersionIsLowerBound) {
      installedVersion = provVersion;
      resolvedFromExactSource = true;
    } else if (regVersion) {
      installedVersion = regVersion;
      resolvedFromExactSource = true;
    } else if (appxVersion) {
      installedVersion = appxVersion;
      resolvedFromExactSource = true;
    } else {
      installedVersion = provVersion || upInstVersion || '';
    }

    const installedVersionIsLowerBound = Boolean(rawLowerBound && !resolvedFromExactSource);
    const availableVersion = up?.availableVersion || '';
    const hasUpdate = computeProviderHasUpdate({
      installedVersion,
      availableVersion,
      installedVersionIsLowerBound,
    });

    programs.push({
      id: `${provPkg.packageManager}:${provPkg.packageId.toLowerCase()}`,
      name: displayName,
      publisher: reg?.publisher || appx?.publisherDisplayName || cachedMeta?.publisher || cachedMeta?.author || '',
      installedVersion,
      ...(reg?.registryDisplayVersion ? { registryDisplayVersion: reg.registryDisplayVersion } : {}),
      installedVersionIsLowerBound,
      availableVersion: hasUpdate ? availableVersion : '',
      hasUpdate,
      packageManager: provPkg.packageManager,
      packageId: provPkg.packageId,
      bucket: provPkg.bucket || '',
      isActive: Boolean(provPkg.isActive),
      arch: provPkg.arch || '',
      homepage: cachedMeta?.homepage || cachedMeta?.repositoryUrl || '',
      cachedIconPath: null,
      appxPackageFamilyName: appx?.packageFamilyName || '',
      source: provPkg.source || up?.source || provPkg.packageManager,
      uninstallString: reg?.uninstallString || '',
      quietUninstallString: reg?.quietUninstallString || '',
      displayIcon: reg?.displayIcon || '',
      installLocation: reg?.installLocation || appx?.installLocation || '',
      registryKey: reg?.registryKey || '',
      canUninstall: true,
      inArchive: Boolean(archiveMatch),
      archiveItemId: archiveMatch?.id || null,
      archivePath: archiveMatch?.path || null,
      archiveIcon: archiveMatch?.icon || null,
    });
  }

  for (let i = 0; i < cleanRegistry.length; i++) {
    if (usedRegIndices.has(i)) continue;
    const reg = cleanRegistry[i];
    const msiCode = msiEnabled && reg.windowsInstaller === 1 ? extractMsiProductCodeFromEntry(reg) : '';

    if (msiCode) {
      const archiveMatch = findArchiveMatch(archiveLookup, {
        packageManager: 'msi',
        packageId: msiCode,
        name: reg.displayName,
      });

      programs.push({
        id: `msi:${msiCode.toLowerCase()}`,
        name: reg.displayName,
        publisher: reg.publisher || '',
        installedVersion: reg.displayVersion || '',
        ...(reg.registryDisplayVersion ? { registryDisplayVersion: reg.registryDisplayVersion } : {}),
        availableVersion: '',
        hasUpdate: false,
        packageManager: 'msi',
        packageId: msiCode,
        homepage: '',
        cachedIconPath: null,
        source: 'msi',
        uninstallString: reg.uninstallString || `msiexec.exe /X${msiCode}`,
        quietUninstallString: reg.quietUninstallString || `msiexec.exe /X${msiCode} /qn /norestart`,
        displayIcon: reg.displayIcon || '',
        installLocation: reg.installLocation || '',
        registryKey: reg.registryKey || msiCode,
        windowsInstaller: 1,
        canUninstall: true,
        inArchive: Boolean(archiveMatch),
        archiveItemId: archiveMatch?.id || null,
        archivePath: archiveMatch?.path || null,
        archiveIcon: archiveMatch?.icon || null,
      });
      continue;
    }

    const archiveMatch = findArchiveMatch(archiveLookup, {
      packageManager: '',
      packageId: '',
      name: reg.displayName,
    });

    const regSlug = reg.registryKey || `${normalizeCompact(reg.displayName)}:${reg.displayVersion}`;
    programs.push({
      id: `registry:${regSlug.toLowerCase()}`,
      name: reg.displayName,
      publisher: reg.publisher || '',
      installedVersion: reg.displayVersion || '',
      ...(reg.registryDisplayVersion ? { registryDisplayVersion: reg.registryDisplayVersion } : {}),
      availableVersion: '',
      hasUpdate: false,
      packageManager: null,
      packageId: null,
      homepage: '',
      cachedIconPath: null,
      source: 'registry',
      uninstallString: reg.uninstallString || '',
      quietUninstallString: reg.quietUninstallString || '',
      displayIcon: reg.displayIcon || '',
      installLocation: reg.installLocation || '',
      registryKey: reg.registryKey || '',
      canUninstall: Boolean(reg.uninstallString || reg.quietUninstallString),
      inArchive: Boolean(archiveMatch),
      archiveItemId: archiveMatch?.id || null,
      archivePath: archiveMatch?.path || null,
      archiveIcon: archiveMatch?.icon || null,
    });
  }

  const clustered = clusterInstalledPackages(programs, {
    providerPriority,
    multiProviderStrategy,
    strictOriginLock,
    enabledProviders,
    versionCompareDepth,
  });

  clustered.sort((a, b) => a.name.localeCompare(b.name, 'de', { sensitivity: 'base', numeric: true }));
  return clustered;
}
