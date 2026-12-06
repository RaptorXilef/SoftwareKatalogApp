import { normalizeMsiProductCode } from './msi-parser.ts';
import {
  DEFAULT_MULTI_PROVIDER_STRATEGY,
  DEFAULT_STRICT_ORIGIN_LOCK,
  isIsolatedProvider,
  type MultiProviderStrategy,
  normalizeMultiProviderStrategy,
  normalizeProviderId,
  normalizeProviderPriority,
  normalizeStrictOriginLock,
} from './provider-lifecycle-logic.ts';
import { compareVersions, extractVersion } from './version.ts';

type ProviderBindingOrigin = 'manual' | 'installed' | 'auto' | 'suggested';

export interface ProviderBinding {
  provider: string;
  packageId: string;
  latestVersion: string | null;
  installedViaThisProvider: boolean;
  confidence: number;
  origin: ProviderBindingOrigin;
  checkedAt: number;
}

interface ProviderBindingInput {
  provider?: unknown;
  packageManager?: unknown;
  packageId?: unknown;
  latestVersion?: unknown;
  availableVersion?: unknown;
  installedViaThisProvider?: unknown;
  confidence?: unknown;
  origin?: unknown;
  checkedAt?: unknown;
}

export type ProviderBindingLike = ProviderBindingInput | Record<string, unknown>;

export interface RejectedBinding {
  provider: string;
  packageId: string;
  rejectedAt: number;
}

interface RejectedBindingInput {
  provider?: unknown;
  packageManager?: unknown;
  packageId?: unknown;
  rejectedAt?: unknown;
}

export type RejectedBindingLike = RejectedBindingInput | Record<string, unknown>;

export interface ManualBindingSourceItem {
  packageManager?: unknown;
  wingetId?: unknown;
  packageId?: unknown;
  webVersion?: unknown;
}

export interface MergeProviderBindingsOptions {
  rejectedBindings?: readonly (RejectedBindingLike | null | undefined)[] | null;
}

interface CustomWebSource {
  type?: string | null;
  url?: string | null;
  latestVersion?: string | null;
}

type ActiveUpdateProviderReason =
  | 'pinned-custom-web'
  | 'pinned-provider'
  | 'custom-web-fallback'
  | 'no-eligible-provider'
  | 'strict-origin-lock'
  | 'newest-version'
  | 'priority-first';

export interface ResolveActiveUpdateProviderParams {
  bindings?: readonly (ProviderBindingLike | null | undefined)[] | null;
  installedVersion?: string | null;
  pinnedProvider?: string | null;
  customWebSource?: CustomWebSource | null;
  providerPriority?: readonly string[] | null;
  multiProviderStrategy?: MultiProviderStrategy | string | null;
  strictOriginLock?: boolean;
  enabledProviders?: readonly string[] | null;
  rejectedBindings?: readonly (RejectedBindingLike | null | undefined)[] | null;
  versionCompareDepth?: number;
}

export interface ActiveUpdateProviderResolution {
  activeBinding: ProviderBinding | null;
  activeProvider: string | null;
  availableVersion: string | null;
  hasUpdate: boolean;
  lockedToOriginProvider: string | null;
  reason: ActiveUpdateProviderReason;
  candidates: ProviderBinding[];
}

export type PackageArchitecture = 'x64' | 'x86' | 'arm64';

export interface InstalledProgramInput {
  name?: string | null;
  publisher?: string | null;
  installedVersion?: string | null;
  availableVersion?: string | null;
  hasUpdate?: boolean;
  packageManager?: string | null;
  packageId?: string | null;
  arch?: string | null;
  pinnedProvider?: string | null;
  homepage?: string | null;
  cachedIconPath?: string | null;
  uninstallString?: string | null;
  quietUninstallString?: string | null;
  displayIcon?: string | null;
  installLocation?: string | null;
  canUninstall?: boolean;
  inArchive?: boolean;
  archiveItemId?: string | null;
  archivePath?: string | null;
  archiveIcon?: string | null;
  productCode?: string | null;
  upgradeCode?: string | null;
  appxPackageFamilyName?: string | null;
  providerBindings?: readonly (ProviderBindingLike | null | undefined)[] | null;
}

export interface ClusterInstalledPackagesOptions {
  providerPriority?: readonly string[] | null;
  multiProviderStrategy?: MultiProviderStrategy | string | null;
  strictOriginLock?: boolean;
  enabledProviders?: readonly string[] | null;
  versionCompareDepth?: number;
}

export interface ActiveProviderResolutionSummary {
  provider: string | null;
  lockedToOriginProvider: string | null;
  reason: ActiveUpdateProviderReason;
}

interface ClusteredInstalledPackageFields {
  name: string | null | undefined;
  publisher: string;
  installedVersion: string | null;
  availableVersion: string | null;
  hasUpdate: boolean;
  packageManager: string | null;
  packageId: string | null;
  homepage: string;
  cachedIconPath: string | null;
  uninstallString: string;
  quietUninstallString: string;
  displayIcon: string;
  installLocation: string;
  canUninstall: boolean;
  inArchive: boolean;
  archiveItemId: string | null;
  archivePath: string | null;
  archiveIcon: string | null;
  productCode: string | null;
  upgradeCode: string | null;
  providerBindings: ProviderBinding[];
  activeProviderResolution: ActiveProviderResolutionSummary;
}

export type ClusteredInstalledPackage<T extends InstalledProgramInput = InstalledProgramInput> = Omit<
  T,
  keyof ClusteredInstalledPackageFields
> &
  Omit<ClusteredInstalledPackageFields, 'name'> & {
    name: T['name'] extends string ? string : string | null | undefined;
  };

export interface BinaryFingerprint {
  productName?: string | null;
  fileDescription?: string | null;
  productCode?: string | null;
  upgradeCode?: string | null;
  companyName?: string | null;
  manufacturer?: string | null;
  originalFilename?: string | null;
}

export interface ArchiveCandidateTarget {
  name?: string | null;
  detectedName?: string | null;
  matchAliases?: readonly (string | null | undefined)[] | null;
  publisher?: string | null;
  searchNames?: readonly (string | null | undefined)[] | null;
  binaryFingerprint?: BinaryFingerprint | null;
}

export interface ArchiveCandidateInput {
  provider?: string | null;
  packageId?: string | null;
  name?: string | null;
  productCode?: string | null;
  upgradeCode?: string | null;
  moniker?: string | null;
  publisher?: string | null;
}

type ArchiveCandidateMatchOrigin = 'auto' | 'suggested' | 'reject';

export interface ArchiveCandidateMatchScore {
  score: number;
  origin: ArchiveCandidateMatchOrigin;
  reasons: string[];
}

interface UpdateExecutionEntryInput {
  id?: string | null;
  name?: string | null;
  rejectedBindings?: readonly (RejectedBindingLike | null | undefined)[] | null;
  providerBindings?: readonly (ProviderBindingLike | null | undefined)[] | null;
  packageManager?: string | null;
  wingetId?: string | null;
  packageId?: string | null;
  toVersion?: string | null;
  isInstalled?: boolean;
  inArchive?: boolean;
  pinnedProvider?: string | null;
  fromVersion?: string | null;
  installedVersion?: string | null;
  lockedToOriginProvider?: string | null;
}

interface UpdateExecutionCatalogItemInput extends ManualBindingSourceItem {
  rejectedBindings?: readonly (RejectedBindingLike | null | undefined)[] | null;
  providerBindings?: readonly (ProviderBindingLike | null | undefined)[] | null;
  pinnedProvider?: string | null;
  installedVersion?: string | null;
}

export interface ResolveUpdateExecutionTargetParams {
  entry?: UpdateExecutionEntryInput | null;
  catalogItem?: UpdateExecutionCatalogItemInput | null;
  requestedProvider?: string | null;
  strictRequestedProvider?: boolean;
  providerPriority?: readonly string[] | null;
  multiProviderStrategy?: MultiProviderStrategy | string | null;
  strictOriginLock?: boolean;
  enabledProviders?: readonly string[] | null;
  versionCompareDepth?: number;
}

type UpdateExecutionTargetReason = ActiveUpdateProviderReason | 'strict-origin-lock-blocked';

export interface UpdateExecutionTargetResult {
  allowed: boolean;
  originLockBlocked: boolean;
  provider: string;
  packageId: string;
  targetVersion: string;
  lockedToOriginProvider: string | null;
  reason: UpdateExecutionTargetReason;
  error: string | null;
  resolution: ActiveUpdateProviderResolution;
}

interface SideBySideTrackPattern {
  readonly key: string;
  readonly re: RegExp;
}

interface AnnotatedCandidate {
  binding: ProviderBinding;
  priorityRank: number;
  originRank: number;
  hasUpdate: boolean;
}

interface ProgramHardSignals {
  packageKeys: Set<string>;
  productCodes: Set<string>;
  upgradeCodes: Set<string>;
  appxFamilies: Set<string>;
  installDirs: Set<string>;
  archiveItemId: string;
}

interface PreparedProgram<T extends InstalledProgramInput> {
  raw: T;
  pm: string;
  pkgIdLower: string;
  arch: PackageArchitecture | null;
  isIsolated: boolean;
  signals: ProgramHardSignals;
  normName: string;
  normPublisher: string;
}

interface PackageCluster<T extends InstalledProgramInput> {
  order: number;
  primaryName: string;
  normName: string;
  arch: PackageArchitecture | null;
  publisher: string;
  normPublisher: string;
  providers: Set<string>;
  providerPackageIds: Map<string, Set<string>>;
  hasIsolatedProvider: boolean;
  signals: ProgramHardSignals;
  members: T[];
}

const VALID_BINDING_ORIGINS: ReadonlySet<string> = new Set<ProviderBindingOrigin>([
  'manual',
  'installed',
  'auto',
  'suggested',
]);

const ORIGIN_RANK: Readonly<Record<ProviderBindingOrigin, number>> = Object.freeze({
  manual: 4,
  installed: 3,
  auto: 2,
  suggested: 1,
});

/**
 * Editions- und Kanal-Diskriminatoren, die getrennte Produkte/Kanaele kennzeichnen.
 * Zwei Pakete mit unterschiedlichen Diskriminatoren duerfen niemals gemergt oder auto-zugeordnet werden.
 */
const EDITION_DISCRIMINATORS: ReadonlySet<string> = new Set([
  'insiders',
  'insider',
  'canary',
  'beta',
  'alpha',
  'nightly',
  'dev',
  'developer',
  'preview',
  'esr',
  'lts',
  'portable',
  'server',
  'sdk',
  'runtime',
  'community',
  'professional',
  'enterprise',
  'pro',
  'lite',
  'ultimate',
  'education',
  'classic',
  'legacy',
  'express',
  'business',
  'workstation',
  'free',
  'zs',
  'streamlabs',
]);

/**
 * Parallel installierbare Runtimes/Plattformen, bei denen Major/Minor-Versionen getrennte Produkte sind
 * (z. B. Python 3.11 vs. Python 3.12, .NET 6 vs. .NET 8, Java 8 vs. Java 21, Visual Studio 2022 vs. 2026).
 */
const SIDE_BY_SIDE_TRACK_PATTERNS: readonly SideBySideTrackPattern[] = [
  { key: 'python', re: /\bpython\s+(?:launcher\s+)?(\d+\.\d+)\b/i },
  {
    key: 'dotnet',
    re: /(?:^|[\s(/_-])(?:\.net|dotnet)\s+(?:(?:core|desktop|asp\.net|windows\s+desktop)\s+)*(?:sdk|runtime)?\s*(\d+)(?:\.\d+)?\b/i,
  },
  { key: 'java', re: /\b(?:java|jdk|jre|openjdk|temurin|corretto|zulu)\s+(?:se\s+)?(\d+)\b/i },
  { key: 'php', re: /\bphp\s+(\d+\.\d+)\b/i },
  { key: 'ruby', re: /\bruby\s+(\d+\.\d+)\b/i },
  { key: 'postgres', re: /\bpostgresql\s+(\d+)\b/i },
  { key: 'visualstudio', re: /\bvisual\s+studio\s+(?:build\s+tools\s+)?(20\d{2})\b/i },
  { key: 'vcredist', re: /\bvisual\s+c\+\+\s+(20\d{2})\b/i },
  { key: 'office', re: /\bmicrosoft\s+office\s+(20\d{2}|365)\b/i },
];

const GENERIC_INSTALLER_LABELS: ReadonlySet<string> = new Set([
  'setup',
  'installer',
  'install',
  'bootstrap',
  'bootstrapper',
  'setup wizard',
  'install wizard',
  'windows installer',
  'nsis',
  'inno setup',
  'nullsoft install system',
  'squirrel',
  'application',
  'program',
  'programm',
  'software',
  'launcher',
  'updater',
  'update',
  'unknown',
  'unbekannt',
  'n a',
]);

const PURE_VERSION_RE = /^\s*v?\d+(?:[._\s-]\d+)*\s*$/i;

const PUBLISHER_NOISE_TOKENS: ReadonlySet<string> = new Set([
  'inc',
  'incorporated',
  'llc',
  'ltd',
  'limited',
  'corp',
  'corporation',
  'gmbh',
  'ag',
  'co',
  'company',
  'foundation',
  'project',
  'technologies',
  'technology',
  'software',
  'systems',
  'labs',
  'org',
  'sa',
  'bv',
  'pty',
  'the',
  'team',
  'developers',
  'community',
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

const UNKNOWN_VER_RE = /^(?:unknown|unbekannt|n\/a|-|\?|none)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isBindingOrigin(value: string): value is ProviderBindingOrigin {
  return VALID_BINDING_ORIGINS.has(value);
}

function isValidVersionStr(raw: unknown): boolean {
  const s = String(raw || '').trim();
  return Boolean(s && !UNKNOWN_VER_RE.test(s));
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

function isGenericDir(dir: string): boolean {
  if (!dir) return true;
  if (GENERIC_INSTALL_DIRS.has(dir)) return true;
  if (/^[a-z]:$/.test(dir)) return true;
  if (/\\appdata\\(local|roaming|local\\programs)$/.test(dir)) return true;
  return false;
}

/**
 * Extrahiert eine parallele Versions-Spur fuer Side-by-Side-Runtimes (z. B. "python:3.11").
 */
export function extractMajorVersionTrack(rawName: unknown): string | null {
  const text = String(rawName || '').trim();
  if (!text) return null;
  for (const { key, re } of SIDE_BY_SIDE_TRACK_PATTERNS) {
    const match = text.match(re);
    if (match?.[1]) {
      return `${key}:${match[1].toLowerCase()}`;
    }
  }
  return null;
}

/**
 * Extrahiert Editions- und Kanal-Token (z. B. "insiders", "esr", "pro", "community").
 */
export function extractEditionTokens(rawName: unknown): Set<string> {
  const tokens = String(rawName || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const found = new Set<string>();
  for (const tok of tokens) {
    if (EDITION_DISCRIMINATORS.has(tok)) {
      found.add(tok === 'insider' ? 'insiders' : tok);
    }
  }
  return found;
}

/**
 * Prueft, ob ein Produkt-/Metadatenname generisch (z. B. "Setup", "Installer", "Bootstrap"),
 * leer oder nur eine reine Versionsnummer ist und daher niemals ein zuverlaessiger Match sein darf.
 */
export function isGenericInstallerLabel(rawName: unknown): boolean {
  const raw = String(rawName || '').trim();
  if (!raw) return true;
  if (PURE_VERSION_RE.test(raw)) return true;

  const withoutExt = raw.replace(/\.(?:exe|msi|msix|zip|7z|rar)$/i, '').trim();
  if (!withoutExt || PURE_VERSION_RE.test(withoutExt)) return true;

  const compact = withoutExt
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!compact || PURE_VERSION_RE.test(compact)) return true;
  if (GENERIC_INSTALLER_LABELS.has(compact)) return true;

  const normalized = normalizeProductNameForMatch(raw);
  if (!normalized || PURE_VERSION_RE.test(normalized) || GENERIC_INSTALLER_LABELS.has(normalized)) {
    return true;
  }
  return false;
}

/**
 * Normalisiert einen Produktnamen fuer Matching (entfernt Architektur-, Installer- und Versions-Suffixe,
 * normalisiert Unterstriche/Trennzeichen wie Leerzeichen, behaelt aber Editions-Diskriminatoren).
 */
export function normalizeProductNameForMatch(rawName: unknown): string {
  let s = String(rawName || '').trim();
  if (!s) return '';

  // Dateiendungen entfernen, falls Dateiname uebergeben wurde
  s = s.replace(/\.(?:exe|msi|msix|zip|7z|rar)$/i, '');
  // Unterstriche und Punkte ausserhalb von Versionszahlen (.NET / 3.11) fuer saubere Wortgrenzen in Leerzeichen wandeln
  s = s.replace(/_+/g, ' ').replace(/(?<!\d)\.(?!\d|net\b)/gi, ' ');
  // Architektur- & Installations-Suffixe entfernen
  s = s
    .replace(
      /\(?(?:\b(?:x64|x86|amd64|arm64|win64|win32|64-?bit|32-?bit|current\s+user|all\s+users|machine-?wide|user\s+installer|system\s+installer|installer|setup|bootstrapper|bootstrap)\b)\)?/gi,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();
  // Fuehrende/nachgestellte Versionsnummern entfernen (ausser bei Side-by-Side-Runtimes)
  if (!extractMajorVersionTrack(s)) {
    s = s.replace(/(?:[-_\s]+)v?\d+(?:\.\d+){1,4}(?:[-_a-z0-9]*)?$/i, '').trim();
    s = s.replace(/\s+\(v?\d+(?:\.\d+)*\)$/i, '').trim();
  }

  return s
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalisiert einen Herausgeber-Namen fuer Vergleiche (entfernt Rechtsformen & Fuellwoerter).
 */
export function normalizePublisherForMatch(rawPublisher: unknown): string {
  const tokens = String(rawPublisher || '')
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((tok) => tok && !PUBLISHER_NOISE_TOKENS.has(tok));
  return tokens.join(' ');
}

const ARCH_ARM64_RE = /(?:^|[\s._(/\\-])(?:arm64|aarch64)(?:$|[\s._)/\\-])/i;
const ARCH_X64_RE = /(?:^|[\s._(/\\-])(?:x64|amd64|x86[_-]64|win64|64-?bit)(?:$|[\s._)/\\-])/i;
const ARCH_X86_RE = /(?:^|[\s._(/\\-])(?:x86|ia32|i386|i686|win32|32-?bit)(?:$|[\s._)/\\-])/i;

function extractSingleValueArchitecture(raw: unknown): PackageArchitecture | null {
  const text = String(raw || '').trim();
  if (!text) return null;
  const hasArm64 = ARCH_ARM64_RE.test(text);
  const hasX64 = ARCH_X64_RE.test(text);
  // `x86_64` / `x86-64` enthaelt "x86" nur als Teilstring -> fuer x86-Pruefung entfernen
  const withoutX8664 = text.replace(/x86[_-]64/gi, ' ');
  const hasX86 = ARCH_X86_RE.test(withoutX8664);

  const count = Number(hasArm64) + Number(hasX64) + Number(hasX86);
  if (count !== 1) return null;
  if (hasArm64) return 'arm64';
  if (hasX64) return 'x64';
  return 'x86';
}

/**
 * Extrahiert eine explizite Paket-Architektur ('x64' | 'x86' | 'arm64') aus Paket-ID, Name oder Arch-Feld.
 * Gibt `null` zurueck, wenn keine eindeutige Architektur erkennbar ist (oder mehrere Architekturen genannt werden).
 */
export function extractPackageArchitecture(...values: unknown[]): PackageArchitecture | null {
  for (const val of values) {
    const arch = extractSingleValueArchitecture(val);
    if (arch) return arch;
  }
  return null;
}

/**
 * Prueft, ob zwei explizite Architekturen im harten Konflikt stehen (z. B. x64 vs. x86).
 * Wenn mindestens eine Seite keine explizite Architektur traegt (`null`), liegt kein Konflikt vor.
 */
export function hasPackageArchitectureConflict(
  archA: PackageArchitecture | null | undefined,
  archB: PackageArchitecture | null | undefined
): boolean {
  return Boolean(archA && archB && archA !== archB);
}

/**
 * Prueft, ob zwei Produktnamen einen harten Editions-, Architektur- oder Versions-Spur-Konflikt aufweisen
 * (z. B. Python 3.11 vs. Python 3.12, VS Code vs. VS Code Insiders, VC++ Redist x64 vs. x86).
 */
export function hasProductEditionOrTrackConflict(nameA: unknown, nameB: unknown): boolean {
  if (hasPackageArchitectureConflict(extractPackageArchitecture(nameA), extractPackageArchitecture(nameB))) {
    return true;
  }
  const trackA = extractMajorVersionTrack(nameA);
  const trackB = extractMajorVersionTrack(nameB);
  if (trackA && trackB && trackA !== trackB) return true;
  if ((trackA && !trackB) || (!trackA && trackB)) {
    // Ein Paket traegt einen Side-by-Side-Track (z. B. Python 3.11) und das andere nicht (z. B. generisches Python)
    const normA = normalizeProductNameForMatch(nameA);
    const normB = normalizeProductNameForMatch(nameB);
    if (normA !== normB) return true;
  }

  const edA = extractEditionTokens(nameA);
  const edB = extractEditionTokens(nameB);
  if (edA.size !== edB.size) return true;
  for (const tok of edA) {
    if (!edB.has(tok)) return true;
  }
  return false;
}

/**
 * Normalisiert ein einzelnes Provider-Binding auf das kanonische Schema.
 */
export function normalizeProviderBinding(raw: unknown): ProviderBinding | null {
  if (!isRecord(raw) || Array.isArray(raw)) return null;
  const provider = normalizeProviderId(raw.provider || raw.packageManager);
  const packageId = String(raw.packageId || '').trim();
  if (!provider || !packageId) return null;

  const rawOrigin = String(raw.origin || 'auto')
    .trim()
    .toLowerCase();
  const origin: ProviderBindingOrigin = isBindingOrigin(rawOrigin) ? rawOrigin : 'auto';

  const rawConf = Number(raw.confidence);
  const defaultConf = origin === 'manual' || origin === 'installed' ? 1 : origin === 'auto' ? 0.9 : 0.7;
  const confidence = Number.isFinite(rawConf) ? Math.max(0, Math.min(1, Number(rawConf.toFixed(2)))) : defaultConf;

  const rawLatest = raw.latestVersion ?? raw.availableVersion ?? null;
  const latestVersion = isValidVersionStr(rawLatest) ? String(rawLatest).trim() : null;
  const rawChecked = Number(raw.checkedAt);
  const checkedAt = Number.isFinite(rawChecked) && rawChecked > 0 ? Math.trunc(rawChecked) : 0;

  return {
    provider,
    packageId,
    latestVersion,
    installedViaThisProvider: Boolean(raw.installedViaThisProvider),
    confidence,
    origin,
    checkedAt,
  };
}

/**
 * Normalisiert abgelehnte Provider-Vorschlaege.
 */
export function normalizeRejectedBindings(raw: unknown): RejectedBinding[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: RejectedBinding[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const provider = normalizeProviderId(entry.provider || entry.packageManager);
    const packageId = String(entry.packageId || '').trim();
    if (!provider || !packageId) continue;
    const key = `${provider}:${packageId.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ts = Number(entry.rejectedAt);
    out.push({
      provider,
      packageId,
      rejectedAt: Number.isFinite(ts) && ts > 0 ? Math.trunc(ts) : 0,
    });
  }
  return out;
}

/**
 * Prueft, ob eine (provider, packageId)-Kombination vom Nutzer abgelehnt wurde.
 */
export function isBindingRejected(
  provider: unknown,
  packageId: unknown,
  rejectedBindings: readonly (RejectedBindingLike | null | undefined)[] | null | undefined = []
): boolean {
  const cleanPm = normalizeProviderId(provider);
  const cleanPid = String(packageId || '')
    .trim()
    .toLowerCase();
  if (!cleanPm || !cleanPid || !Array.isArray(rejectedBindings) || rejectedBindings.length === 0) {
    return false;
  }
  return rejectedBindings.some(
    (entry) =>
      normalizeProviderId(entry?.provider || entry?.packageManager) === cleanPm &&
      String(entry?.packageId || '')
        .trim()
        .toLowerCase() === cleanPid
  );
}

/**
 * Leitet aus bestehenden Legacy-Katalogfeldern (`wingetId`, `packageManager`, `packageId`, `webVersionUrl`)
 * abwaertskompatible `origin: 'manual'`-Bindings ab.
 */
export function deriveManualBindingsFromItem(
  item: ManualBindingSourceItem | Record<string, unknown> | null | undefined
): ProviderBinding[] {
  if (!item || typeof item !== 'object') return [];
  const out: ProviderBinding[] = [];

  const pm = normalizeProviderId(item.packageManager || (item.wingetId ? 'winget' : ''));
  const pid = String(item.packageId || item.wingetId || '').trim();
  const latestVersion = isValidVersionStr(item.webVersion) ? String(item.webVersion).trim() : null;

  if (pm && pm !== 'archive' && pid) {
    const binding = normalizeProviderBinding({
      provider: pm,
      packageId: pid,
      latestVersion,
      installedViaThisProvider: false,
      confidence: 1,
      origin: 'manual',
      checkedAt: 0,
    });
    if (binding) out.push(binding);
  }

  if (item.wingetId) {
    const cleanWinget = String(item.wingetId).trim();
    if (cleanWinget && (pm !== 'winget' || pid.toLowerCase() !== cleanWinget.toLowerCase())) {
      const binding = normalizeProviderBinding({
        provider: 'winget',
        packageId: cleanWinget,
        latestVersion,
        installedViaThisProvider: false,
        confidence: 1,
        origin: 'manual',
        checkedAt: 0,
      });
      if (binding) out.push(binding);
    }
  }

  return out;
}

/**
 * Fuehrt bestehende und neue Bindings sicher zusammen:
 * - Respektiert `rejectedBindings` (blockiert nicht-manuelle Wiederaufnahme)
 * - Schuetzt `origin: 'manual'` vor Ueberschreiben durch `auto`/`suggested`
 * - Erhaelt `installedViaThisProvider`, neueste `latestVersion` und `checkedAt`
 */
export function mergeProviderBindings(
  existingBindings: readonly (ProviderBindingLike | null | undefined)[] | null | undefined = [],
  incomingBindings: readonly (ProviderBindingLike | null | undefined)[] | null | undefined = [],
  { rejectedBindings = [] }: MergeProviderBindingsOptions = {}
): ProviderBinding[] {
  const rejected = normalizeRejectedBindings(rejectedBindings);
  const byKey = new Map<string, ProviderBinding>();

  const applyOne = (raw: unknown, isIncoming: boolean): void => {
    const b = normalizeProviderBinding(raw);
    if (!b) return;
    if (isIncoming && b.origin !== 'manual' && isBindingRejected(b.provider, b.packageId, rejected)) {
      return;
    }
    const key = `${b.provider}:${b.packageId.toLowerCase()}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, b);
      return;
    }

    const prevRank = ORIGIN_RANK[prev.origin] || 0;
    const nextRank = ORIGIN_RANK[b.origin] || 0;
    const keepOrigin: ProviderBindingOrigin = prevRank >= nextRank ? prev.origin : b.origin;
    const keepConfidence =
      keepOrigin === 'manual' || keepOrigin === 'installed' ? 1 : Math.max(prev.confidence, b.confidence);

    let latestVersion = prev.latestVersion;
    let checkedAt = prev.checkedAt;
    if (b.latestVersion && (!prev.latestVersion || b.checkedAt >= prev.checkedAt)) {
      latestVersion = b.latestVersion;
      checkedAt = Math.max(prev.checkedAt, b.checkedAt);
    } else if (b.checkedAt > prev.checkedAt) {
      checkedAt = b.checkedAt;
    }

    byKey.set(key, {
      provider: prev.provider,
      packageId: prevRank >= nextRank ? prev.packageId : b.packageId,
      latestVersion,
      installedViaThisProvider: Boolean(prev.installedViaThisProvider || b.installedViaThisProvider),
      confidence: keepConfidence,
      origin: keepOrigin,
      checkedAt,
    });
  };

  for (const item of Array.isArray(existingBindings) ? existingBindings : []) {
    applyOne(item, false);
  }
  for (const item of Array.isArray(incomingBindings) ? incomingBindings : []) {
    applyOne(item, true);
  }

  return [...byKey.values()];
}

function getPriorityRank(providerId: unknown, providerPriority: readonly string[]): number {
  const clean = normalizeProviderId(providerId);
  const idx = providerPriority.indexOf(clean);
  return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
}

function isVersionNewer(candidateVersion: unknown, installedVersion: unknown, depth = 3): boolean {
  if (!isValidVersionStr(candidateVersion)) return false;
  if (!isValidVersionStr(installedVersion)) return false;
  const parsedCand = extractVersion(candidateVersion) || String(candidateVersion).trim();
  const parsedInst = extractVersion(installedVersion) || String(installedVersion).trim();
  return compareVersions(parsedCand, parsedInst, depth) > 0;
}

/**
 * Ermittelt den aktiven Update-Provider fuer ein logisches Programm unter Beruecksichtigung von:
 * 1. Explizitem User-Override (`pinnedProvider` / Custom-Web-URL)
 * 2. `strictOriginLock` fuer isolierte Provider (Scoop, MS Store, npm, pip, cargo, dotnet, ...)
 * 3. `providerPriority` + `multiProviderStrategy` ('priority-first' vs. 'newest-version')
 */
export function resolveActiveUpdateProvider({
  bindings = [],
  installedVersion = null,
  pinnedProvider = null,
  customWebSource = null,
  providerPriority = [],
  multiProviderStrategy = DEFAULT_MULTI_PROVIDER_STRATEGY,
  strictOriginLock = DEFAULT_STRICT_ORIGIN_LOCK,
  enabledProviders = null,
  rejectedBindings = [],
  versionCompareDepth = 3,
}: ResolveActiveUpdateProviderParams = {}): ActiveUpdateProviderResolution {
  const strategy = normalizeMultiProviderStrategy(multiProviderStrategy);
  const strictLock = normalizeStrictOriginLock(strictOriginLock);
  const enabledSet = Array.isArray(enabledProviders)
    ? new Set(enabledProviders.map((p) => normalizeProviderId(p)).filter(Boolean))
    : null;
  const priority = normalizeProviderPriority(providerPriority, enabledProviders);
  const rejected = normalizeRejectedBindings(rejectedBindings);
  const cleanPin = normalizeProviderId(pinnedProvider);

  const normalizedBindings = mergeProviderBindings(bindings, [], { rejectedBindings: rejected });

  // Nur bestaetigte/vertrauenswuerdige Bindings nehmen an der aktiven Update-Aufloesung teil ('suggested' wartet auf User-Klick)
  const eligible = normalizedBindings.filter((b) => {
    if (b.origin === 'suggested') return false;
    if (b.origin !== 'manual' && isBindingRejected(b.provider, b.packageId, rejected)) return false;
    if (enabledSet && !enabledSet.has(b.provider)) return false;
    return true;
  });

  const hasCustomWeb = Boolean(customWebSource?.url && ['web', 'github'].includes(String(customWebSource.type || '')));

  // 1. Expliziter User-Override (pinnedProvider)
  if (cleanPin === 'custom-web' && hasCustomWeb) {
    const customVer = isValidVersionStr(customWebSource?.latestVersion)
      ? String(customWebSource?.latestVersion).trim()
      : null;
    return {
      activeBinding: null,
      activeProvider: 'custom-web',
      availableVersion: customVer,
      hasUpdate: isVersionNewer(customVer, installedVersion, versionCompareDepth),
      lockedToOriginProvider: null,
      reason: 'pinned-custom-web',
      candidates: eligible,
    };
  }

  if (cleanPin) {
    const pinnedMatch = eligible.find((b) => b.provider === cleanPin);
    if (pinnedMatch) {
      return {
        activeBinding: pinnedMatch,
        activeProvider: pinnedMatch.provider,
        availableVersion: pinnedMatch.latestVersion,
        hasUpdate: isVersionNewer(pinnedMatch.latestVersion, installedVersion, versionCompareDepth),
        lockedToOriginProvider: null,
        reason: 'pinned-provider',
        candidates: eligible,
      };
    }
  }

  // 2. strictOriginLock fuer isolierte Oekosysteme (z. B. Scoop, MS Store, npm, pip, cargo, dotnet)
  const installedIsolated = eligible.filter((b) => b.installedViaThisProvider && isIsolatedProvider(b.provider));
  let lockedToOriginProvider: string | null = null;
  let candidates = eligible;

  if (strictLock && installedIsolated.length > 0) {
    candidates = installedIsolated;
    lockedToOriginProvider = installedIsolated[0].provider;
  }

  // Falls kein Binding aktiv ist, aber eine manuelle Custom-Web-URL konfiguriert ist
  if (candidates.length === 0) {
    if (hasCustomWeb) {
      const customVer = isValidVersionStr(customWebSource?.latestVersion)
        ? String(customWebSource?.latestVersion).trim()
        : null;
      return {
        activeBinding: null,
        activeProvider: 'custom-web',
        availableVersion: customVer,
        hasUpdate: isVersionNewer(customVer, installedVersion, versionCompareDepth),
        lockedToOriginProvider,
        reason: 'custom-web-fallback',
        candidates: [],
      };
    }
    return {
      activeBinding: null,
      activeProvider: null,
      availableVersion: null,
      hasUpdate: false,
      lockedToOriginProvider,
      reason: 'no-eligible-provider',
      candidates: [],
    };
  }

  const annotated: AnnotatedCandidate[] = candidates.map((b) => ({
    binding: b,
    priorityRank: getPriorityRank(b.provider, priority),
    originRank: ORIGIN_RANK[b.origin] || 0,
    hasUpdate: isVersionNewer(b.latestVersion, installedVersion, versionCompareDepth),
  }));

  const compareByPriority = (a: AnnotatedCandidate, b: AnnotatedCandidate): number => {
    if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
    if (a.originRank !== b.originRank) return b.originRank - a.originRank;
    if (a.binding.installedViaThisProvider !== b.binding.installedViaThisProvider) {
      return a.binding.installedViaThisProvider ? -1 : 1;
    }
    if (a.binding.latestVersion && b.binding.latestVersion) {
      return compareVersions(b.binding.latestVersion, a.binding.latestVersion, versionCompareDepth);
    }
    return a.binding.latestVersion ? -1 : b.binding.latestVersion ? 1 : 0;
  };

  let winner: AnnotatedCandidate;
  if (strategy === 'newest-version') {
    const withVersion = annotated.filter((entry) => isValidVersionStr(entry.binding.latestVersion));
    if (withVersion.length > 0) {
      withVersion.sort((a, b) => {
        const verCmp = compareVersions(b.binding.latestVersion, a.binding.latestVersion, versionCompareDepth);
        if (verCmp !== 0) return verCmp;
        return compareByPriority(a, b);
      });
      winner = withVersion[0];
    } else {
      annotated.sort(compareByPriority);
      winner = annotated[0];
    }
  } else {
    // 'priority-first': Hoechstpriorisierter kompatibler Provider mit Update gewinnt; sonst hoechste Prioritaet
    const withUpdate = annotated.filter((entry) => entry.hasUpdate);
    if (withUpdate.length > 0) {
      withUpdate.sort(compareByPriority);
      winner = withUpdate[0];
    } else {
      annotated.sort(compareByPriority);
      winner = annotated[0];
    }
  }

  return {
    activeBinding: winner.binding,
    activeProvider: winner.binding.provider,
    availableVersion: winner.binding.latestVersion,
    hasUpdate: winner.hasUpdate,
    lockedToOriginProvider,
    reason: lockedToOriginProvider
      ? 'strict-origin-lock'
      : strategy === 'newest-version'
        ? 'newest-version'
        : 'priority-first',
    candidates,
  };
}

function getProgramHardSignals(prog: InstalledProgramInput | null | undefined): ProgramHardSignals {
  const signals: ProgramHardSignals = {
    packageKeys: new Set<string>(),
    productCodes: new Set<string>(),
    upgradeCodes: new Set<string>(),
    appxFamilies: new Set<string>(),
    installDirs: new Set<string>(),
    archiveItemId: prog?.archiveItemId ? String(prog.archiveItemId).trim() : '',
  };

  const pm = normalizeProviderId(prog?.packageManager);
  const pid = String(prog?.packageId || '')
    .trim()
    .toLowerCase();
  if (pm && pid) {
    signals.packageKeys.add(`${pm}:${pid}`);
  }
  if (Array.isArray(prog?.providerBindings)) {
    for (const rawBinding of prog.providerBindings) {
      const b = normalizeProviderBinding(rawBinding);
      if (!b || b.origin === 'suggested') continue;
      signals.packageKeys.add(`${b.provider}:${b.packageId.toLowerCase()}`);
    }
  }

  const pc = normalizeMsiProductCode(prog?.productCode || (prog?.packageManager === 'msi' ? prog?.packageId : ''));
  if (pc) signals.productCodes.add(pc);
  const uc = normalizeMsiProductCode(prog?.upgradeCode || '');
  if (uc) signals.upgradeCodes.add(uc);
  const appx = String(prog?.appxPackageFamilyName || '')
    .trim()
    .toLowerCase();
  if (appx) signals.appxFamilies.add(appx);

  for (const p of [prog?.installLocation, prog?.displayIcon]) {
    const dir = extractInstallDir(p);
    if (dir && !isGenericDir(dir)) signals.installDirs.add(dir);
  }
  return signals;
}

function setsIntersect<T>(setA: ReadonlySet<T>, setB: ReadonlySet<T>): boolean {
  for (const val of setA) {
    if (setB.has(val)) return true;
  }
  return false;
}

function areNormalizedPublishersCompatible(normA: string, normB: string): boolean {
  if (!normA || !normB) return true;
  if (normA === normB) return true;
  if (normA.includes(normB) || normB.includes(normA)) return true;
  const tokA = new Set(normA.split(' '));
  const tokB = normB.split(' ');
  return tokB.some((t) => t.length >= 3 && tokA.has(t));
}

function arePublishersCompatible(pubA: unknown, pubB: unknown): boolean {
  return areNormalizedPublishersCompatible(normalizePublisherForMatch(pubA), normalizePublisherForMatch(pubB));
}

function canClusterMergePrepared<T extends InstalledProgramInput>(
  cluster: PackageCluster<T>,
  cand: PreparedProgram<T>,
  { strictOriginLock }: { strictOriginLock: boolean }
): boolean {
  const {
    pm: candPm,
    pkgIdLower: candPkgIdLower,
    arch: candArch,
    isIsolated: candIsIsolated,
    signals: candSignals,
    normName: candNormName,
    normPublisher: candNormPub,
    raw: candidate,
  } = cand;

  // Isolierte Oekosysteme (Scoop, MS Store, npm, pip, cargo, ...) niemals mit anderen Oekosystemen verschmelzen
  if (strictOriginLock) {
    if (candIsIsolated && cluster.providers.size > 0) {
      let hasOtherProvider = false;
      for (const p of cluster.providers) {
        if (p !== candPm) {
          hasOtherProvider = true;
          break;
        }
      }
      if (hasOtherProvider) return false;
    }
    if (!candIsIsolated && cluster.hasIsolatedProvider) {
      return false;
    }
  }

  // Gegensaetzliche explizite Architekturen (z. B. x64 vs. x86) sind IMMER getrennte Side-by-Side-Pakete
  if (hasPackageArchitectureConflict(cluster.arch, candArch)) {
    return false;
  }

  // Editions- oder Versions-Spur-Konflikte verhindern Merging immer
  if (hasProductEditionOrTrackConflict(cluster.primaryName, candidate.name)) {
    return false;
  }

  // Exakt identisches (provider, packageId) -> immer dasselbe Paket (z. B. winget list + winget upgrade)
  if (setsIntersect(cluster.signals.packageKeys, candSignals.packageKeys)) {
    return true;
  }

  // Derselbe Provider mit zwei unterschiedlichen expliziten Paket-IDs -> niemals zusammenlegen
  if (candPm && candPkgIdLower) {
    const existingIdsForPm = cluster.providerPackageIds.get(candPm);
    if (existingIdsForPm && existingIdsForPm.size > 0 && !existingIdsForPm.has(candPkgIdLower)) {
      return false;
    }
  }

  // Harte Signale: ProductCode, UpgradeCode, PackageFamilyName, ArchiveItemId, Installationsordner
  if (candSignals.archiveItemId && cluster.signals.archiveItemId === candSignals.archiveItemId) return true;
  if (setsIntersect(cluster.signals.productCodes, candSignals.productCodes)) return true;
  if (setsIntersect(cluster.signals.upgradeCodes, candSignals.upgradeCodes)) return true;
  if (setsIntersect(cluster.signals.appxFamilies, candSignals.appxFamilies)) return true;
  if (setsIntersect(cluster.signals.installDirs, candSignals.installDirs)) return true;

  // Weiche Signale: normalisierter Produktname + kompatibler Publisher
  if (!candNormName || candNormName.length < 3 || candNormName !== cluster.normName) {
    return false;
  }

  if (!areNormalizedPublishersCompatible(cluster.normPublisher, candNormPub)) {
    return false;
  }

  // Beide haben denselben Provider aber unterschiedliche packageIds -> nicht ueber Namen verschmelzen
  if (candPm && cluster.providers.has(candPm)) {
    return false;
  }

  return true;
}

/**
 * Clustert und dedupliziert installierte Programme aus Registry und allen aktiven Providern.
 * Nutzt O(1)-Index-Maps ueber harte Signale und vorab normalisierte Produktnamen (statt O(N^2)-Scans).
 * Jedes resultierende logische Programm enthaelt alle zugehoerigen Quellen in `providerBindings[]`
 * und den gemaess Prioritaet/Strategie/strictOriginLock aufgeloesten aktiven Update-Provider.
 */
export function clusterInstalledPackages<T extends InstalledProgramInput = InstalledProgramInput>(
  programs: readonly (T | null | undefined)[] | null | undefined = [],
  {
    providerPriority = [],
    multiProviderStrategy = DEFAULT_MULTI_PROVIDER_STRATEGY,
    strictOriginLock = DEFAULT_STRICT_ORIGIN_LOCK,
    enabledProviders = null,
    versionCompareDepth = 3,
  }: ClusterInstalledPackagesOptions = {}
): ClusteredInstalledPackage<T>[] {
  const strictLock = normalizeStrictOriginLock(strictOriginLock);
  const priority = normalizeProviderPriority(providerPriority, enabledProviders);
  const priorityRankMap = new Map<string, number>(priority.map((p, idx) => [p, idx]));
  const getRank = (pm: string): number =>
    pm ? (priorityRankMap.get(pm) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;

  const clusters: PackageCluster<T>[] = [];
  const byPackageKey = new Map<string, PackageCluster<T>[]>();
  const byArchiveId = new Map<string, PackageCluster<T>[]>();
  const byProductCode = new Map<string, PackageCluster<T>[]>();
  const byUpgradeCode = new Map<string, PackageCluster<T>[]>();
  const byAppxFamily = new Map<string, PackageCluster<T>[]>();
  const byInstallDir = new Map<string, PackageCluster<T>[]>();
  const byNormName = new Map<string, PackageCluster<T>[]>();

  const indexPush = (map: Map<string, PackageCluster<T>[]>, key: string, cluster: PackageCluster<T>): void => {
    if (!key) return;
    let bucket = map.get(key);
    if (!bucket) {
      bucket = [];
      map.set(key, bucket);
    }
    if (!bucket.includes(cluster)) {
      bucket.push(cluster);
    }
  };

  const addProviderPackageId = (map: Map<string, Set<string>>, pm: string, pidLower: string): void => {
    if (!pm || !pidLower) return;
    let set = map.get(pm);
    if (!set) {
      set = new Set<string>();
      map.set(pm, set);
    }
    set.add(pidLower);
  };

  const indexClusterSignals = (cluster: PackageCluster<T>, sig: ProgramHardSignals, normName: string): void => {
    for (const v of sig.packageKeys) indexPush(byPackageKey, v, cluster);
    if (sig.archiveItemId) indexPush(byArchiveId, sig.archiveItemId, cluster);
    for (const v of sig.productCodes) indexPush(byProductCode, v, cluster);
    for (const v of sig.upgradeCodes) indexPush(byUpgradeCode, v, cluster);
    for (const v of sig.appxFamilies) indexPush(byAppxFamily, v, cluster);
    for (const v of sig.installDirs) indexPush(byInstallDir, v, cluster);
    if (normName && normName.length >= 3) indexPush(byNormName, normName, cluster);
  };

  for (const prog of Array.isArray(programs) ? programs : []) {
    if (!prog || typeof prog !== 'object') continue;
    const normPm = normalizeProviderId(prog.packageManager);
    const pkgIdLower = String(prog.packageId || '')
      .trim()
      .toLowerCase();
    const progArch = extractPackageArchitecture(prog.packageId, prog.name, prog.arch);
    const sig = getProgramHardSignals(prog);
    const candNormName = normalizeProductNameForMatch(prog.name || '');
    const candNormPub = normalizePublisherForMatch(prog.publisher || '');
    const prepared: PreparedProgram<T> = {
      raw: prog,
      pm: normPm,
      pkgIdLower,
      arch: progArch,
      isIsolated: Boolean(normPm && isIsolatedProvider(normPm)),
      signals: sig,
      normName: candNormName,
      normPublisher: candNormPub,
    };

    // Nur relevante Kandidaten-Cluster aus den O(1)-Indizes in Einfuegereihenfolge pruefen
    const candidateClusters = new Set<PackageCluster<T>>();
    const collectFrom = (map: Map<string, PackageCluster<T>[]>, key: string): void => {
      if (!key) return;
      const list = map.get(key);
      if (list) {
        for (const cl of list) candidateClusters.add(cl);
      }
    };

    for (const v of sig.packageKeys) collectFrom(byPackageKey, v);
    if (sig.archiveItemId) collectFrom(byArchiveId, sig.archiveItemId);
    for (const v of sig.productCodes) collectFrom(byProductCode, v);
    for (const v of sig.upgradeCodes) collectFrom(byUpgradeCode, v);
    for (const v of sig.appxFamilies) collectFrom(byAppxFamily, v);
    for (const v of sig.installDirs) collectFrom(byInstallDir, v);
    if (candNormName.length >= 3) collectFrom(byNormName, candNormName);

    let matchedCluster: PackageCluster<T> | null = null;
    if (candidateClusters.size === 1) {
      const only = candidateClusters.values().next().value;
      if (only && canClusterMergePrepared(only, prepared, { strictOriginLock: strictLock })) {
        matchedCluster = only;
      }
    } else if (candidateClusters.size > 1) {
      const ordered = [...candidateClusters].sort((a, b) => a.order - b.order);
      for (const cl of ordered) {
        if (canClusterMergePrepared(cl, prepared, { strictOriginLock: strictLock })) {
          matchedCluster = cl;
          break;
        }
      }
    }

    if (matchedCluster) {
      matchedCluster.members.push(prog);
      if (!matchedCluster.arch && progArch) {
        matchedCluster.arch = progArch;
      }
      if (normPm) {
        matchedCluster.providers.add(normPm);
        addProviderPackageId(matchedCluster.providerPackageIds, normPm, pkgIdLower);
        if (prepared.isIsolated) matchedCluster.hasIsolatedProvider = true;
      }
      for (const v of sig.packageKeys) {
        matchedCluster.signals.packageKeys.add(v);
        const sep = v.indexOf(':');
        if (sep > 0) addProviderPackageId(matchedCluster.providerPackageIds, v.slice(0, sep), v.slice(sep + 1));
      }
      for (const v of sig.productCodes) matchedCluster.signals.productCodes.add(v);
      for (const v of sig.upgradeCodes) matchedCluster.signals.upgradeCodes.add(v);
      for (const v of sig.appxFamilies) matchedCluster.signals.appxFamilies.add(v);
      for (const v of sig.installDirs) matchedCluster.signals.installDirs.add(v);
      if (!matchedCluster.signals.archiveItemId && sig.archiveItemId) {
        matchedCluster.signals.archiveItemId = sig.archiveItemId;
      }
      if (!matchedCluster.publisher && prog.publisher) {
        matchedCluster.publisher = prog.publisher;
        matchedCluster.normPublisher = candNormPub;
      }
      indexClusterSignals(matchedCluster, sig, '');
    } else {
      const providers = new Set<string>();
      const providerPackageIds = new Map<string, Set<string>>();
      if (normPm) {
        providers.add(normPm);
        addProviderPackageId(providerPackageIds, normPm, pkgIdLower);
      }
      for (const v of sig.packageKeys) {
        const sep = v.indexOf(':');
        if (sep > 0) addProviderPackageId(providerPackageIds, v.slice(0, sep), v.slice(sep + 1));
      }
      const newCluster: PackageCluster<T> = {
        order: clusters.length,
        primaryName: prog.name || prog.packageId || '',
        normName: candNormName,
        arch: progArch,
        publisher: prog.publisher || '',
        normPublisher: candNormPub,
        providers,
        providerPackageIds,
        hasIsolatedProvider: prepared.isIsolated,
        signals: sig,
        members: [prog],
      };
      clusters.push(newCluster);
      indexClusterSignals(newCluster, sig, candNormName);
    }
  }

  const now = Date.now();
  return clusters.map((cluster): ClusteredInstalledPackage<T> => {
    const collectedBindings: (ProviderBindingLike | null | undefined)[] = [];

    for (const member of cluster.members) {
      if (Array.isArray(member.providerBindings)) {
        collectedBindings.push(...member.providerBindings);
      }
      const pm = normalizeProviderId(member.packageManager);
      const pid = String(member.packageId || '').trim();
      if (pm && pid) {
        collectedBindings.push({
          provider: pm,
          packageId: pid,
          latestVersion: isValidVersionStr(member.availableVersion) ? String(member.availableVersion).trim() : null,
          installedViaThisProvider: true,
          confidence: 1,
          origin: 'installed',
          checkedAt: now,
        });
      }
    }

    const providerBindings = mergeProviderBindings([], collectedBindings);

    // Bestes Basis-Objekt (bevorzugt Eintrag mit Archiv-Verknuepfung, Uninstall-Infos, Versionsnummer)
    const sortedMembers = [...cluster.members].sort((a, b) => {
      const pmA = normalizeProviderId(a.packageManager);
      const pmB = normalizeProviderId(b.packageManager);
      const rankA = getRank(pmA);
      const rankB = getRank(pmB);
      if (Boolean(a.inArchive) !== Boolean(b.inArchive)) return a.inArchive ? -1 : 1;
      if (rankA !== rankB) return rankA - rankB;
      return 0;
    });
    const base = sortedMembers[0];

    const bestInstalledVersion =
      sortedMembers.find((m) => isValidVersionStr(m.installedVersion))?.installedVersion ||
      base.installedVersion ||
      null;

    const resolution = resolveActiveUpdateProvider({
      bindings: providerBindings,
      installedVersion: bestInstalledVersion,
      pinnedProvider: base.pinnedProvider || null,
      providerPriority: priority,
      multiProviderStrategy,
      strictOriginLock: strictLock,
      enabledProviders,
      versionCompareDepth,
    });

    const activeBinding = resolution.activeBinding;
    const winnerMember =
      activeBinding &&
      cluster.members.find(
        (m) =>
          normalizeProviderId(m.packageManager) === activeBinding.provider &&
          String(m.packageId || '')
            .trim()
            .toLowerCase() === activeBinding.packageId.toLowerCase()
      );

    const primary = winnerMember || base;
    const resolvedName =
      sortedMembers.find((m) => m.name && !/^[a-z0-9._+-]+\.[a-z0-9._+-]+$/i.test(m.name))?.name ||
      primary.name ||
      base.name;

    const result: ClusteredInstalledPackage<T> = {
      ...base,
      ...primary,
      name: resolvedName as ClusteredInstalledPackage<T>['name'],
      publisher: sortedMembers.find((m) => m.publisher)?.publisher || '',
      installedVersion: bestInstalledVersion,
      availableVersion: resolution.availableVersion ?? primary.availableVersion ?? null,
      hasUpdate: Boolean(resolution.hasUpdate || winnerMember?.hasUpdate),
      packageManager: activeBinding?.provider || primary.packageManager || null,
      packageId: activeBinding?.packageId || primary.packageId || null,
      homepage: sortedMembers.find((m) => m.homepage)?.homepage || '',
      cachedIconPath: sortedMembers.find((m) => m.cachedIconPath)?.cachedIconPath || null,
      uninstallString: sortedMembers.find((m) => m.uninstallString)?.uninstallString || '',
      quietUninstallString: sortedMembers.find((m) => m.quietUninstallString)?.quietUninstallString || '',
      displayIcon: sortedMembers.find((m) => m.displayIcon)?.displayIcon || '',
      installLocation: sortedMembers.find((m) => m.installLocation)?.installLocation || '',
      canUninstall: cluster.members.some((m) => Boolean(m.canUninstall)),
      inArchive: cluster.members.some((m) => Boolean(m.inArchive)),
      archiveItemId: cluster.signals.archiveItemId || null,
      archivePath: sortedMembers.find((m) => m.archivePath)?.archivePath || null,
      archiveIcon: sortedMembers.find((m) => m.archiveIcon)?.archiveIcon || null,
      productCode: [...cluster.signals.productCodes][0] || base.productCode || null,
      upgradeCode: [...cluster.signals.upgradeCodes][0] || base.upgradeCode || null,
      providerBindings,
      activeProviderResolution: {
        provider: resolution.activeProvider,
        lockedToOriginProvider: resolution.lockedToOriginProvider,
        reason: resolution.reason,
      },
    };
    return result;
  });
}

function tokenJaccard(strA: unknown, strB: unknown): number {
  const setA = new Set(
    String(strA || '')
      .split(/\s+/)
      .filter(Boolean)
  );
  const setB = new Set(
    String(strB || '')
      .split(/\s+/)
      .filter(Boolean)
  );
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function extractIdSegments(packageId: unknown): { pubSegment: string; prodSegment: string } {
  const raw = String(packageId || '').trim();
  if (!raw) return { pubSegment: '', prodSegment: '' };
  const parts = raw.split(/[./:]/).filter(Boolean);
  if (parts.length >= 2) {
    return {
      pubSegment: normalizePublisherForMatch(parts[0]),
      prodSegment: normalizeProductNameForMatch(parts.slice(1).join(' ')),
    };
  }
  return {
    pubSegment: '',
    prodSegment: normalizeProductNameForMatch(raw),
  };
}

/**
 * Bewertet einen Provider-Suchkandidaten gegen ein Archiv-Programm inkl. Binary-Fingerprint.
 * Schwellwerte:
 * - >= 0.85 -> origin: 'auto'
 * - 0.60 .. 0.84 -> origin: 'suggested'
 * - < 0.60 -> origin: 'reject'
 */
export function scoreArchiveCandidateMatch(
  archiveItem: ArchiveCandidateTarget | null | undefined,
  candidate: ArchiveCandidateInput | null | undefined
): ArchiveCandidateMatchScore {
  if (!archiveItem || !candidate?.packageId) {
    return { score: 0, origin: 'reject', reasons: ['invalid-input'] };
  }

  const fp =
    archiveItem.binaryFingerprint && typeof archiveItem.binaryFingerprint === 'object'
      ? archiveItem.binaryFingerprint
      : null;
  const reasons: string[] = [];

  const archPrimaryName =
    (fp?.productName && !isGenericInstallerLabel(fp.productName) ? fp.productName : '') ||
    (archiveItem.detectedName && !isGenericInstallerLabel(archiveItem.detectedName) ? archiveItem.detectedName : '') ||
    (archiveItem.name && !isGenericInstallerLabel(archiveItem.name) ? archiveItem.name : '');
  const candName = candidate.name || candidate.packageId || '';

  if (!archPrimaryName || isGenericInstallerLabel(candName)) {
    return { score: 0, origin: 'reject', reasons: ['generic-installer-metadata'] };
  }

  // Harter Editions-/Major-Track-Konflikt -> sofort verwerfen (z. B. Python 3.11 vs 3.12, VS Code vs Insiders)
  if (
    hasProductEditionOrTrackConflict(archPrimaryName, candName) ||
    (archiveItem.name &&
      !isGenericInstallerLabel(archiveItem.name) &&
      hasProductEditionOrTrackConflict(archiveItem.name, candName)) ||
    hasProductEditionOrTrackConflict(archPrimaryName, candidate.packageId)
  ) {
    return { score: 0, origin: 'reject', reasons: ['edition-or-track-conflict'] };
  }

  // 1. Harter MSI-ID-Match (ProductCode / UpgradeCode)
  const fpProductCode = normalizeMsiProductCode(fp?.productCode || '');
  const fpUpgradeCode = normalizeMsiProductCode(fp?.upgradeCode || '');
  const candProductCode = normalizeMsiProductCode(candidate.productCode || '');
  const candUpgradeCode = normalizeMsiProductCode(candidate.upgradeCode || '');

  if (
    (fpProductCode && candProductCode && fpProductCode === candProductCode) ||
    (fpUpgradeCode && candUpgradeCode && fpUpgradeCode === candUpgradeCode)
  ) {
    return { score: 0.98, origin: 'auto', reasons: ['msi-code-match'] };
  }

  // Normalisierte Namens-Kandidaten des Archiv-Eintrags (ohne generische Setup-/Installer-Platzhalter)
  const archiveNames = new Set(
    [
      fp?.productName,
      fp?.fileDescription,
      archiveItem.detectedName,
      archiveItem.name,
      ...(archiveItem.matchAliases || []),
      ...(archiveItem.searchNames || []),
    ]
      .filter((n) => n && !isGenericInstallerLabel(n))
      .map((n) => normalizeProductNameForMatch(n))
      .filter((n) => n.length >= 2 && !isGenericInstallerLabel(n))
  );
  if (archiveNames.size === 0) {
    return { score: 0, origin: 'reject', reasons: ['generic-installer-metadata'] };
  }
  const { pubSegment, prodSegment } = extractIdSegments(candidate.packageId);
  const candNormName = normalizeProductNameForMatch(candName);
  const candMoniker = normalizeProductNameForMatch(candidate.moniker || '');

  let score = 0;

  // 2. Namens-Abgleich
  if (candNormName && archiveNames.has(candNormName)) {
    score = 0.74;
    reasons.push('exact-name');
  } else if (prodSegment && prodSegment.length >= 3 && archiveNames.has(prodSegment)) {
    score = 0.72;
    reasons.push('exact-id-product');
  } else if (candMoniker && candMoniker.length >= 3 && archiveNames.has(candMoniker)) {
    score = 0.7;
    reasons.push('exact-moniker');
  } else {
    let bestJaccard = 0;
    for (const aName of archiveNames) {
      const sim = Math.max(tokenJaccard(aName, candNormName), tokenJaccard(aName, prodSegment));
      if (sim > bestJaccard) bestJaccard = sim;
    }
    if (bestJaccard >= 0.8) {
      score = 0.64;
      reasons.push('high-token-overlap');
    } else if (bestJaccard >= 0.6) {
      score = 0.48;
      reasons.push('moderate-token-overlap');
    }
  }

  // 3. Publisher-Abgleich (CompanyName / Manufacturer vs. candidate.publisher oder ID-Publisher-Segment)
  const archPub = normalizePublisherForMatch(fp?.companyName || fp?.manufacturer || archiveItem.publisher || '');
  const candPub = normalizePublisherForMatch(candidate.publisher || pubSegment || '');

  if (archPub && candPub) {
    if (arePublishersCompatible(archPub, candPub)) {
      score += 0.18;
      reasons.push('publisher-match');
    } else {
      score -= 0.35;
      reasons.push('publisher-conflict');
    }
  } else if (archPub && pubSegment && arePublishersCompatible(archPub, pubSegment)) {
    score += 0.16;
    reasons.push('id-publisher-match');
  }

  // 4. OriginalFilename-Bonus (z. B. 7z.exe -> 7zip.7zip)
  const origStem = normalizeProductNameForMatch(fp?.originalFilename || '');
  if (origStem && origStem.length >= 2 && (origStem === prodSegment || origStem === candMoniker)) {
    score += 0.1;
    reasons.push('original-filename-match');
  }

  // 5. Sehr kurze Namen (< 4 Zeichen) ohne Publisher-Bestaetigung nie automatisch uebernehmen
  const bestNameLen = Math.max(candNormName.length, prodSegment.length);
  if (bestNameLen < 4 && !reasons.includes('publisher-match') && !reasons.includes('id-publisher-match')) {
    score = Math.min(score, 0.55);
    reasons.push('short-name-guard');
  }

  const finalScore = Math.max(0, Math.min(1, Number(score.toFixed(2))));
  const origin: ArchiveCandidateMatchOrigin = finalScore >= 0.85 ? 'auto' : finalScore >= 0.6 ? 'suggested' : 'reject';

  return { score: finalScore, origin, reasons };
}

/**
 * Loest den tatsaechlich auszufuehrenden Update-Provider fuer Queue, Batch-Updates und Direkt-Installationen auf
 * und setzt `strictOriginLock`, `pinnedProvider` sowie `providerPriority` durchgaengig bis zur Ausfuehrung durch.
 */
export function resolveUpdateExecutionTarget({
  entry = null,
  catalogItem = null,
  requestedProvider = null,
  strictRequestedProvider = false,
  providerPriority = [],
  multiProviderStrategy = DEFAULT_MULTI_PROVIDER_STRATEGY,
  strictOriginLock = DEFAULT_STRICT_ORIGIN_LOCK,
  enabledProviders = null,
  versionCompareDepth = 3,
}: ResolveUpdateExecutionTargetParams = {}): UpdateExecutionTargetResult {
  const strictLock = normalizeStrictOriginLock(strictOriginLock);
  const rejectedBindings = normalizeRejectedBindings([
    ...(Array.isArray(catalogItem?.rejectedBindings) ? catalogItem.rejectedBindings : []),
    ...(Array.isArray(entry?.rejectedBindings) ? entry.rejectedBindings : []),
  ]);

  const entryBindings = Array.isArray(entry?.providerBindings) ? entry.providerBindings : [];
  const catalogBindings: (ProviderBindingLike | null | undefined)[] = [
    ...deriveManualBindingsFromItem(catalogItem),
    ...(Array.isArray(catalogItem?.providerBindings) ? catalogItem.providerBindings : []),
  ];

  const fallbackEntryPm = normalizeProviderId(entry?.packageManager || (entry?.wingetId ? 'winget' : ''));
  const fallbackEntryPid = String(entry?.packageId || entry?.wingetId || '').trim();
  const syntheticEntryBinding: ProviderBindingInput[] =
    fallbackEntryPm && fallbackEntryPm !== 'archive' && fallbackEntryPid
      ? [
          {
            provider: fallbackEntryPm,
            packageId: fallbackEntryPid,
            latestVersion: isValidVersionStr(entry?.toVersion) ? String(entry?.toVersion).trim() : null,
            installedViaThisProvider: Boolean(entry?.isInstalled && !entry?.inArchive),
            confidence: 1,
            origin: 'installed',
            checkedAt: 0,
          },
        ]
      : [];

  const mergedBindings = mergeProviderBindings(
    mergeProviderBindings(catalogBindings, entryBindings, { rejectedBindings }),
    syntheticEntryBinding,
    { rejectedBindings }
  );

  const pinnedProvider = normalizeProviderId(entry?.pinnedProvider || catalogItem?.pinnedProvider || '') || null;
  const installedVersion = entry?.fromVersion || entry?.installedVersion || catalogItem?.installedVersion || null;

  const resolution = resolveActiveUpdateProvider({
    bindings: mergedBindings,
    installedVersion,
    pinnedProvider,
    providerPriority,
    multiProviderStrategy,
    strictOriginLock: strictLock,
    enabledProviders,
    rejectedBindings,
    versionCompareDepth,
  });

  const installedIsolatedBinding =
    mergedBindings.find(
      (b) => b.origin !== 'suggested' && b.installedViaThisProvider && isIsolatedProvider(b.provider)
    ) || null;
  const lockedOriginProvider =
    strictLock && !pinnedProvider
      ? resolution.lockedToOriginProvider ||
        installedIsolatedBinding?.provider ||
        (entry?.lockedToOriginProvider && isIsolatedProvider(entry.lockedToOriginProvider)
          ? normalizeProviderId(entry.lockedToOriginProvider)
          : null)
      : null;

  const cleanRequested = normalizeProviderId(requestedProvider || '');

  // Harte strictOriginLock-Sperre: Ein explizit angeforderter fremder Provider darf kein isoliertes Paket ueberschreiben
  if (
    strictLock &&
    lockedOriginProvider &&
    cleanRequested &&
    cleanRequested !== lockedOriginProvider &&
    pinnedProvider !== cleanRequested &&
    strictRequestedProvider
  ) {
    return {
      allowed: false,
      originLockBlocked: true,
      provider: lockedOriginProvider,
      packageId:
        mergedBindings.find((b) => b.provider === lockedOriginProvider)?.packageId ||
        (fallbackEntryPm === lockedOriginProvider ? fallbackEntryPid : ''),
      targetVersion: resolution.availableVersion || entry?.toVersion || '',
      lockedToOriginProvider: lockedOriginProvider,
      reason: 'strict-origin-lock-blocked',
      error: `Origin-Lock aktiv: Paket wurde ueber ${lockedOriginProvider} installiert und darf nicht ueber ${cleanRequested} ueberschrieben werden.`,
      resolution,
    };
  }

  const winningProvider = resolution.activeBinding?.provider || fallbackEntryPm || '';
  const winningPackageId = resolution.activeBinding?.packageId || fallbackEntryPid || '';
  const targetVersion = resolution.availableVersion || entry?.toVersion || '';

  return {
    allowed: true,
    originLockBlocked: false,
    provider: winningProvider,
    packageId: winningPackageId,
    targetVersion,
    lockedToOriginProvider: lockedOriginProvider,
    reason: resolution.reason,
    error: null,
    resolution,
  };
}
