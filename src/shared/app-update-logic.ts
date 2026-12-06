type InstallKind = 'installed' | 'portable-exe' | 'portable-dir';
export type NormalizedArch = 'x64' | 'ia32' | 'arm64';
export type AppUpdateHandoverAction = 'open-installer-and-quit' | 'download-and-handover' | 'download-and-reveal';
type DataDirSource = 'app-folder' | 'program-data' | 'app-data';
type TranslateFn = (key: string, params?: Record<string, unknown>) => string;

export interface DetectInstallKindOptions {
  isPackaged?: boolean;
  execPath?: string;
  env?: Record<string, string | undefined>;
  platform?: string;
  existsSync?: (p: string) => boolean;
  readdirSync?: ((p: string) => string[]) | null;
}

export interface DetectInstallKindResult {
  installKind: InstallKind;
  isAllUsersInstall: boolean;
}

export interface ResolveDataDirOptions {
  installKind: InstallKind;
  isAllUsersInstall?: boolean;
  appFolder: string;
  appDataPath?: string;
  programDataPath?: string;
  platform?: string;
  isWritableDir?: (dirPath: string) => boolean;
  appDirName?: string;
}

export interface ResolveDataDirResult {
  dataDir: string;
  source: DataDirSource;
}

export interface GitHubReleaseAssetInput {
  name?: string;
  browser_download_url?: string;
  digest?: string | null;
  size?: number | null;
}

export interface ValidGitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  digest?: string | null;
  size?: number | null;
}

export interface SelectReleaseAssetOptions {
  installKind?: InstallKind;
  arch?: string;
  platform?: string;
}

export interface SelectedReleaseAsset<T extends ValidGitHubReleaseAsset = ValidGitHubReleaseAsset> {
  name: string;
  url: string;
  size: number | null;
  asset: T;
}

export interface FormatInstallModeOptions {
  isPackaged?: boolean;
  isAllUsersInstall?: boolean;
  t?: TranslateFn;
}

export interface FormattedInstallModeInfo {
  label: string;
  detail: string;
  shortBadge: string;
  updateActionHint: string;
  installKind: InstallKind;
  arch: NormalizedArch;
}

export interface ExtractExpectedSha256Options {
  assetName?: string | null;
  assetDigest?: string | null;
  checksumText?: string | null;
  checksumFileName?: string | null;
}

export interface VerifySha256Result {
  valid: boolean;
  expected: string | null;
  actual: string;
  reason?: 'missing-expected' | 'invalid-format' | 'mismatch';
}

export interface CanReuseDownloadedUpdateFileOptions {
  exists: boolean;
  filePath: string;
  fileSize?: number | null;
  expectedSha256?: string | null;
  actualSha256?: string | null;
  expectedSize?: number | null;
  headerMagic?: string | null;
}

type ReuseUpdateFileReason =
  | 'ok-sha256'
  | 'ok-size-and-header'
  | 'not-found'
  | 'part-file'
  | 'empty-file'
  | 'sha256-mismatch'
  | 'missing-actual-sha256'
  | 'size-mismatch'
  | 'invalid-header'
  | 'no-verification-criteria';

export interface CanReuseDownloadedUpdateFileResult {
  reusable: boolean;
  verifiedBy: 'sha256' | 'size-and-header' | 'none';
  reason: ReuseUpdateFileReason;
}

export interface BuildUpdateDownloadFileNameOptions {
  installKind: InstallKind;
  assetName?: string | null;
  version?: string | null;
  url?: string | null;
  currentPortableFileName?: string | null;
}

export interface ResolveUpdateDownloadDirOptions {
  installKind: InstallKind;
  downloadsDir?: string | null;
  tempDir: string;
  portableDir?: string | null;
  isWritableDir?: (dirPath: string) => boolean;
}

export interface ResolveUpdateDownloadDirResult {
  dir: string;
  source: 'portable-dir' | 'downloads' | 'temp';
}

export interface PlanAppUpdateHandoverOptions {
  installKind: InstallKind;
  isAllUsersInstall?: boolean;
  filePath: string;
  appFolder?: string;
}

export interface AppUpdateHandoverPlan {
  action: AppUpdateHandoverAction;
  installKind: InstallKind;
  isAllUsersInstall: boolean;
  filePath: string;
  appFolder: string;
  usesPowerShell: false;
  shouldLaunchInstaller: boolean;
  shouldRevealInExplorer: boolean;
  shouldAutoQuit: boolean;
}

interface ArchPreferenceOptions {
  allowNeutralFallback?: boolean;
  allowX64FallbackForArm64?: boolean;
}

const NON_WINDOWS_ASSET_RE = /(?:^|[-_.])(mac|darwin|osx|linux)(?:[-_.]|$)|\.(?:dmg|pkg|appimage|deb|rpm|snap)$/i;
const ARCH_X64_RE = /(?:^|[-_.])(x64|amd64|win64)(?:[-_.]|$)/i;
const ARCH_IA32_RE = /(?:^|[-_.])(ia32|x86|32bit|win32-ia32)(?:[-_.]|$)/i;
const ARCH_ARM64_RE = /(?:^|[-_.])(arm64|aarch64)(?:[-_.]|$)/i;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const SHA256_DIGEST_RE = /^(?:sha256:)?([0-9a-f]{64})$/i;
const CHECKSUM_ASSET_RE =
  /^(?:sha256sums(?:\.txt)?|checksums(?:\.txt)?|latest\.yml)$|\.(?:sha256|sha256sum|sha256\.txt)$/i;

function normalizeWinSlashes(rawPath: unknown): string {
  const trimmed = String(rawPath || '').trim();
  if (!trimmed) return '';
  const hasUnc = trimmed.startsWith('\\\\') || trimmed.startsWith('//');
  const collapsed = trimmed.replace(/[\\/]+/g, '\\');
  return hasUnc && !collapsed.startsWith('\\\\') ? `\\${collapsed}` : collapsed;
}

function joinSegments(platform: string, ...parts: unknown[]): string {
  const sep = platform === 'win32' ? '\\' : '/';
  const filtered = parts.map((p) => String(p || '').trim()).filter(Boolean);
  if (filtered.length === 0) return '';
  return filtered
    .map((part, idx) => {
      const normalized = platform === 'win32' ? normalizeWinSlashes(part) : part.replace(/\/+/g, '/');
      if (idx === 0) {
        return (
          normalized.replace(/[\\/]+$/, '') || (platform !== 'win32' && normalized.startsWith('/') ? '/' : normalized)
        );
      }
      return normalized.replace(/^[\\/]+|[\\/]+$/g, '');
    })
    .filter(Boolean)
    .join(sep)
    .replace(/^\/\//, '/');
}

function dirnameWin(filePath: unknown): string {
  const norm = normalizeWinSlashes(filePath).replace(/\\+$/, '');
  const idx = norm.lastIndexOf('\\');
  if (idx <= 0) return norm;
  const parent = norm.slice(0, idx);
  return /^[a-z]:$/i.test(parent) ? `${parent}\\` : parent;
}

/**
 * Normalisiert eine Node-/Electron-Architekturkennung auf 'x64', 'ia32' oder 'arm64'.
 */
export function normalizeArch(arch: unknown): NormalizedArch {
  const clean = String(arch || '')
    .trim()
    .toLowerCase();
  if (clean === 'ia32' || clean === 'x86') return 'ia32';
  if (clean === 'arm64' || clean === 'aarch64') return 'arm64';
  if (clean === 'x64' || clean === 'amd64') return 'x64';
  return 'x64';
}

function normalizeWinPathForCompare(rawPath: unknown): string {
  return normalizeWinSlashes(rawPath)
    .replace(/[\\/]+$/, '')
    .toLowerCase();
}

function isInsideWinDir(candidateDir: string, rootDir: string): boolean {
  const cleanCandidate = normalizeWinPathForCompare(candidateDir);
  const cleanRoot = normalizeWinPathForCompare(rootDir);
  if (!cleanCandidate || !cleanRoot) return false;
  return cleanCandidate === cleanRoot || cleanCandidate.startsWith(`${cleanRoot}\\`);
}

/**
 * Prueft, ob ein Windows-Verzeichnis unter Program Files oder Program Files (x86) liegt.
 */
function isWindowsProgramFilesPath(dirPath: string, env: Record<string, string | undefined> = {}): boolean {
  const clean = String(dirPath || '').trim();
  if (!clean) return false;

  const envRoots = [env?.ProgramFiles, env?.['ProgramFiles(x86)'], env?.ProgramW6432].filter((root): root is string =>
    Boolean(root)
  );
  for (const root of envRoots) {
    if (isInsideWinDir(clean, root)) return true;
  }

  return /^[a-z]:\\program files(?: \(x86\))?(?:\\|$)/i.test(normalizeWinSlashes(clean));
}

/**
 * Prueft, ob ein Windows-Verzeichnis unter AppData\Local\Programs liegt (NSIS Per-User-Standard).
 */
function isWindowsLocalProgramsPath(dirPath: string, env: Record<string, string | undefined> = {}): boolean {
  const clean = String(dirPath || '').trim();
  if (!clean) return false;

  if (env?.LOCALAPPDATA) {
    const localPrograms = joinSegments('win32', env.LOCALAPPDATA, 'Programs');
    if (isInsideWinDir(clean, localPrograms)) return true;
  }

  return /\\appdata\\local\\programs(?:\\|$)/i.test(normalizeWinSlashes(clean));
}

/**
 * Erkennt den Start-/Installationsmodus der App:
 * - 'portable-exe': PORTABLE_EXECUTABLE_DIR ist gesetzt
 * - 'installed': liegt in Program Files, AppData\Local\Programs oder enthaelt NSIS-Uninstaller
 * - 'portable-dir': entpackter ZIP-Ordner oder Dev-Modus
 */
export function detectInstallKind({
  isPackaged = false,
  execPath = '',
  env = {},
  platform = 'win32',
  existsSync = () => false,
  readdirSync = null,
}: DetectInstallKindOptions = {}): DetectInstallKindResult {
  if (String(env?.PORTABLE_EXECUTABLE_DIR || '').trim()) {
    return { installKind: 'portable-exe', isAllUsersInstall: false };
  }

  if (!isPackaged) {
    return { installKind: 'portable-dir', isAllUsersInstall: false };
  }

  if (platform === 'win32' && execPath) {
    const execDir = dirnameWin(execPath);
    const inProgramFiles = isWindowsProgramFilesPath(execDir, env);
    const inLocalPrograms = isWindowsLocalProgramsPath(execDir, env);

    let hasUninstaller = false;
    try {
      hasUninstaller = Boolean(existsSync(joinSegments('win32', execDir, 'Uninstall Software Katalog.exe')));
    } catch {
      hasUninstaller = false;
    }

    if (!hasUninstaller && typeof readdirSync === 'function') {
      try {
        const entries = readdirSync(execDir);
        if (Array.isArray(entries)) {
          hasUninstaller = entries.some((entry) => /^uninstall.*\.exe$/i.test(String(entry || '')));
        }
      } catch {
        // Ignorieren, falls Verzeichnis nicht gelistet werden kann
      }
    }

    if (inProgramFiles || inLocalPrograms || hasUninstaller) {
      return {
        installKind: 'installed',
        isAllUsersInstall: inProgramFiles,
      };
    }
  }

  return { installKind: 'portable-dir', isAllUsersInstall: false };
}

/**
 * Ermittelt den beschreibbaren data/-Ordner abhaengig vom Installationsmodus.
 * Bei installierter App in schreibgeschuetztem Program Files wird automatisch auf
 * ProgramData oder AppData ausgewichen.
 */
export function resolveDataDir({
  installKind,
  isAllUsersInstall = false,
  appFolder,
  appDataPath = '',
  programDataPath = '',
  platform = 'win32',
  isWritableDir = () => true,
  appDirName = 'SoftwareKatalog',
}: ResolveDataDirOptions): ResolveDataDirResult {
  const appDataDir = joinSegments(platform, appFolder, 'data');

  if (installKind !== 'installed') {
    return { dataDir: appDataDir, source: 'app-folder' };
  }

  if (isAllUsersInstall) {
    if (programDataPath) {
      const programDataTarget = joinSegments(platform, programDataPath, appDirName, 'data');
      if (isWritableDir(programDataTarget)) {
        return { dataDir: programDataTarget, source: 'program-data' };
      }
    }
    if (appDataPath) {
      return { dataDir: joinSegments(platform, appDataPath, appDirName, 'data'), source: 'app-data' };
    }
    return { dataDir: appDataDir, source: 'app-folder' };
  }

  if (isWritableDir(appDataDir)) {
    return { dataDir: appDataDir, source: 'app-folder' };
  }

  if (appDataPath) {
    return { dataDir: joinSegments(platform, appDataPath, appDirName, 'data'), source: 'app-data' };
  }

  return { dataDir: appDataDir, source: 'app-folder' };
}

function getAssetArchTag(name: string): NormalizedArch | null {
  if (ARCH_ARM64_RE.test(name)) return 'arm64';
  if (ARCH_IA32_RE.test(name)) return 'ia32';
  if (ARCH_X64_RE.test(name)) return 'x64';
  return null;
}

function pickByArchPreference<T extends { name: string }>(
  candidates: readonly T[],
  targetArch: NormalizedArch,
  { allowNeutralFallback = true, allowX64FallbackForArm64 = false }: ArchPreferenceOptions = {}
): T | null {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;

  const exact = candidates.find((c) => getAssetArchTag(c.name) === targetArch);
  if (exact) return exact;

  if (allowX64FallbackForArm64 && targetArch === 'arm64') {
    const x64Match = candidates.find((c) => getAssetArchTag(c.name) === 'x64');
    if (x64Match) return x64Match;
  }

  if (allowNeutralFallback) {
    const neutral = candidates.find((c) => getAssetArchTag(c.name) === null);
    if (neutral) return neutral;
  }

  return null;
}

function isValidReleaseAsset<T extends GitHubReleaseAssetInput>(
  asset: T | null | undefined,
  platform: string
): asset is T & ValidGitHubReleaseAsset {
  const name = String(asset?.name || '').trim();
  const url = String(asset?.browser_download_url || '').trim();
  if (!name || !url) return false;
  if (name.toLowerCase().endsWith('.blockmap')) return false;
  if (platform === 'win32' && NON_WINDOWS_ASSET_RE.test(name)) return false;
  return true;
}

function normalizeAssetSize(raw: unknown): number | null {
  const num = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(num) && num > 0 ? Math.trunc(num) : null;
}

/**
 * Waehlt aus GitHub-Release-Assets das exakt passende Windows-Asset fuer installKind & Architektur.
 */
export function selectReleaseAsset<T extends GitHubReleaseAssetInput>(
  assets: ReadonlyArray<T | null | undefined> | null | undefined,
  { installKind = 'portable-dir', arch = 'x64', platform = 'win32' }: SelectReleaseAssetOptions = {}
): SelectedReleaseAsset<T & ValidGitHubReleaseAsset> | null {
  if (!Array.isArray(assets) || assets.length === 0) return null;

  const targetArch = normalizeArch(arch);
  const validAssets = assets.filter((asset): asset is T & ValidGitHubReleaseAsset =>
    isValidReleaseAsset(asset, platform)
  );

  if (validAssets.length === 0) return null;

  let chosen: (T & ValidGitHubReleaseAsset) | null = null;

  if (installKind === 'installed') {
    const setupCandidates = validAssets.filter((asset) => {
      const lower = asset.name.toLowerCase();
      return (
        lower.endsWith('.exe') &&
        !lower.includes('portable') &&
        (lower.includes('setup') || lower.includes('installer'))
      );
    });

    chosen = pickByArchPreference(setupCandidates, targetArch, {
      allowNeutralFallback: true,
      allowX64FallbackForArm64: true,
    });
  } else if (installKind === 'portable-exe') {
    const portableCandidates = validAssets.filter((asset) => {
      const lower = asset.name.toLowerCase();
      return lower.endsWith('.exe') && lower.includes('portable');
    });

    chosen = pickByArchPreference(portableCandidates, targetArch, {
      allowNeutralFallback: true,
      allowX64FallbackForArm64: true,
    });
  } else {
    const zipCandidates = validAssets.filter((asset) => asset.name.toLowerCase().endsWith('.zip'));

    chosen = pickByArchPreference(zipCandidates, targetArch, {
      allowNeutralFallback: true,
      allowX64FallbackForArm64: true,
    });
  }

  if (!chosen) return null;
  return {
    name: chosen.name,
    url: chosen.browser_download_url,
    size: normalizeAssetSize(chosen.size),
    asset: chosen,
  };
}

/**
 * Waehlt eine Checksummen-Datei (SHA256SUMS.txt, *.sha256, latest.yml) aus Release-Assets aus.
 */
export function selectChecksumAsset<T extends GitHubReleaseAssetInput>(
  assets: ReadonlyArray<T | null | undefined> | null | undefined,
  targetAssetName?: string | null
): SelectedReleaseAsset<T & ValidGitHubReleaseAsset> | null {
  if (!Array.isArray(assets) || assets.length === 0) return null;

  const valid = assets.filter((asset): asset is T & ValidGitHubReleaseAsset => {
    const name = String(asset?.name || '').trim();
    const url = String(asset?.browser_download_url || '').trim();
    return Boolean(name && url && CHECKSUM_ASSET_RE.test(name));
  });
  if (valid.length === 0) return null;

  const cleanTarget = String(targetAssetName || '')
    .trim()
    .toLowerCase();
  if (cleanTarget) {
    const exactPerFile = valid.find((asset) => {
      const lower = asset.name.toLowerCase();
      return (
        lower === `${cleanTarget}.sha256` ||
        lower === `${cleanTarget}.sha256sum` ||
        lower === `${cleanTarget}.sha256.txt`
      );
    });
    if (exactPerFile) {
      return {
        name: exactPerFile.name,
        url: exactPerFile.browser_download_url,
        size: normalizeAssetSize(exactPerFile.size),
        asset: exactPerFile,
      };
    }
  }

  const shaSums = valid.find((asset) => /^(?:sha256sums(?:\.txt)?|checksums(?:\.txt)?)$/i.test(asset.name));
  if (shaSums) {
    return {
      name: shaSums.name,
      url: shaSums.browser_download_url,
      size: normalizeAssetSize(shaSums.size),
      asset: shaSums,
    };
  }

  const anyShaFile = valid.find((asset) => /\.(?:sha256|sha256sum|sha256\.txt)$/i.test(asset.name));
  if (anyShaFile) {
    return {
      name: anyShaFile.name,
      url: anyShaFile.browser_download_url,
      size: normalizeAssetSize(anyShaFile.size),
      asset: anyShaFile,
    };
  }

  const latestYml = valid.find((asset) => asset.name.toLowerCase() === 'latest.yml');
  if (latestYml) {
    return {
      name: latestYml.name,
      url: latestYml.browser_download_url,
      size: normalizeAssetSize(latestYml.size),
      asset: latestYml,
    };
  }

  return null;
}

function normalizeSha256Hex(raw: unknown): string | null {
  const clean = String(raw || '').trim();
  if (!clean) return null;
  const match = SHA256_DIGEST_RE.exec(clean);
  return match ? match[1].toLowerCase() : null;
}

function getBaseFileNameLower(rawPath: string): string {
  const norm = rawPath.trim().replace(/^[*./\\]+/, '');
  const idx = Math.max(norm.lastIndexOf('/'), norm.lastIndexOf('\\'));
  return (idx >= 0 ? norm.slice(idx + 1) : norm).trim().toLowerCase();
}

/**
 * Extrahiert einen erwarteten SHA-256-Hash aus GitHub-Asset-Digest oder Checksummen-Datei.
 */
export function extractExpectedSha256({
  assetName = '',
  assetDigest = null,
  checksumText = null,
  checksumFileName = null,
}: ExtractExpectedSha256Options = {}): string | null {
  const fromDigest = normalizeSha256Hex(assetDigest);
  if (fromDigest) return fromDigest;

  const text = String(checksumText || '').trim();
  if (!text) return null;

  const targetBase = getBaseFileNameLower(String(assetName || ''));
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => Boolean(line) && !line.startsWith('#'));

  // Fall 1: Einzeldatei (<asset>.sha256) enthaelt direkt nur den 64-Zeichen-Hash
  if (lines.length === 1) {
    const bare = normalizeSha256Hex(lines[0]);
    if (bare) {
      const checkName = String(checksumFileName || '')
        .trim()
        .toLowerCase();
      if (!targetBase || !checkName || checkName.startsWith(targetBase)) {
        return bare;
      }
    }
  }

  // Fall 2: Standard-Checksummenlisten ("<hash>  <filename>", "<hash> *<filename>", "SHA256 (<filename>) = <hash>", "<filename>: <hash>")
  for (const line of lines) {
    const gnuMatch = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line);
    if (gnuMatch) {
      const hash = gnuMatch[1].toLowerCase();
      const listedBase = getBaseFileNameLower(gnuMatch[2]);
      if (!targetBase || listedBase === targetBase) {
        return hash;
      }
      continue;
    }

    const bsdMatch = /^SHA256\s*\(([^)]+)\)\s*=\s*([0-9a-f]{64})$/i.exec(line);
    if (bsdMatch) {
      const listedBase = getBaseFileNameLower(bsdMatch[1]);
      if (!targetBase || listedBase === targetBase) {
        return bsdMatch[2].toLowerCase();
      }
      continue;
    }

    const colonMatch = /^([^:\s]+)\s*:\s*(?:sha256:)?([0-9a-f]{64})$/i.exec(line);
    if (colonMatch) {
      const key = colonMatch[1].trim().toLowerCase();
      if (key === 'sha256') {
        return colonMatch[2].toLowerCase();
      }
      const listedBase = getBaseFileNameLower(colonMatch[1]);
      if (!targetBase || listedBase === targetBase) {
        return colonMatch[2].toLowerCase();
      }
    }
  }

  return null;
}

/**
 * Vergleicht den berechneten SHA-256-Hash mit dem erwarteten Hash.
 */
export function verifySha256Match(expectedSha256: string | null | undefined, actualSha256: string): VerifySha256Result {
  const cleanActual = String(actualSha256 || '')
    .trim()
    .toLowerCase();
  const cleanExpected = normalizeSha256Hex(expectedSha256);

  if (!cleanExpected) {
    return { valid: false, expected: null, actual: cleanActual, reason: 'missing-expected' };
  }
  if (!SHA256_HEX_RE.test(cleanActual)) {
    return { valid: false, expected: cleanExpected, actual: cleanActual, reason: 'invalid-format' };
  }
  if (cleanActual !== cleanExpected) {
    return { valid: false, expected: cleanExpected, actual: cleanActual, reason: 'mismatch' };
  }
  return { valid: true, expected: cleanExpected, actual: cleanActual };
}

/**
 * Prueft rein funktional, ob eine bereits heruntergeladene Update-Datei sicher wiederverwendet werden darf.
 * - Niemals .part-Dateien oder 0-Byte-Dateien wiederverwenden.
 * - Fall A (expectedSha256 vorhanden): exakter SHA-256-Abgleich erforderlich.
 * - Fall B (kein expectedSha256, aber expectedSize > 0): exakte Dateigroesse + Magic-Header ('MZ' fuer .exe, 'PK' fuer .zip).
 */
export function canReuseDownloadedUpdateFile({
  exists,
  filePath,
  fileSize = 0,
  expectedSha256 = null,
  actualSha256 = null,
  expectedSize = null,
  headerMagic = null,
}: CanReuseDownloadedUpdateFileOptions): CanReuseDownloadedUpdateFileResult {
  if (!exists) {
    return { reusable: false, verifiedBy: 'none', reason: 'not-found' };
  }

  const lowerPath = String(filePath || '')
    .trim()
    .toLowerCase();
  if (!lowerPath || lowerPath.endsWith('.part')) {
    return { reusable: false, verifiedBy: 'none', reason: 'part-file' };
  }

  const cleanFileSize = typeof fileSize === 'number' && Number.isFinite(fileSize) ? fileSize : 0;
  if (cleanFileSize <= 0) {
    return { reusable: false, verifiedBy: 'none', reason: 'empty-file' };
  }

  const cleanExpectedSha = normalizeSha256Hex(expectedSha256);
  if (cleanExpectedSha) {
    if (!actualSha256) {
      return { reusable: false, verifiedBy: 'none', reason: 'missing-actual-sha256' };
    }
    const shaCheck = verifySha256Match(cleanExpectedSha, actualSha256);
    if (!shaCheck.valid) {
      return { reusable: false, verifiedBy: 'none', reason: 'sha256-mismatch' };
    }
    return { reusable: true, verifiedBy: 'sha256', reason: 'ok-sha256' };
  }

  const cleanExpectedSize = normalizeAssetSize(expectedSize);
  if (cleanExpectedSize !== null) {
    if (cleanFileSize !== cleanExpectedSize) {
      return { reusable: false, verifiedBy: 'none', reason: 'size-mismatch' };
    }

    const cleanMagic = String(headerMagic || '');
    if (lowerPath.endsWith('.exe') && cleanMagic !== 'MZ') {
      return { reusable: false, verifiedBy: 'none', reason: 'invalid-header' };
    }
    if (lowerPath.endsWith('.zip') && cleanMagic !== 'PK') {
      return { reusable: false, verifiedBy: 'none', reason: 'invalid-header' };
    }

    return { reusable: true, verifiedBy: 'size-and-header', reason: 'ok-size-and-header' };
  }

  return { reusable: false, verifiedBy: 'none', reason: 'no-verification-criteria' };
}

function sanitizeUpdateFileName(rawName: unknown, fallback: string): string {
  const base = String(rawName || '')
    .trim()
    .replace(/^.*[\\/]/, '')
    .replace(/[<>:"/\\|?*]/g, '-')
    .replace(/\.+$/, '')
    .trim();
  if (!base || base === '.' || base === '..') {
    return fallback;
  }
  return base;
}

function injectVersionIntoFileName(fileName: string, cleanVersion: string, fallbackExt: string): string {
  if (!cleanVersion || fileName.toLowerCase().includes(cleanVersion.toLowerCase())) {
    return fileName;
  }
  const extMatch = /(\.[^.]+)$/.exec(fileName);
  const ext = extMatch ? extMatch[1] : fallbackExt;
  const stem = extMatch ? fileName.slice(0, -ext.length) : fileName;
  const suffixMatch = /(-(win(?:-(?:x64|ia32|arm64))?|x64|ia32|arm64))$/i.exec(stem);
  if (suffixMatch) {
    const prefix = stem.slice(0, -suffixMatch[1].length);
    return `${prefix}-${cleanVersion}${suffixMatch[1]}${ext}`;
  }
  return `${stem}-${cleanVersion}${ext}`;
}

/**
 * Ermittelt einen sauberen, nachvollziehbaren Dateinamen fuer heruntergeladene App-Updates.
 * Stellt fuer alle Modi (installed, portable-exe, portable-dir) sicher, dass die konkrete Release-Version
 * im Dateinamen enthalten ist und bei Portable-EXE nie die laufende EXE ueberschrieben wird.
 */
export function buildUpdateDownloadFileName({
  installKind,
  assetName = '',
  version = '',
  url = '',
  currentPortableFileName = '',
}: BuildUpdateDownloadFileNameOptions): string {
  const cleanVersion = String(version || '')
    .replace(/^v/i, '')
    .trim()
    .replace(/[^0-9A-Za-z._-]/g, '');

  let urlBase = '';
  if (url) {
    try {
      const parsed = new URL(url);
      urlBase = decodeURIComponent(parsed.pathname.split('/').pop() || '');
    } catch {
      urlBase = '';
    }
  }

  const defaultName =
    installKind === 'installed'
      ? cleanVersion
        ? `SoftwareKatalog-Setup-${cleanVersion}.exe`
        : 'SoftwareKatalog-Setup.exe'
      : installKind === 'portable-exe'
        ? cleanVersion
          ? `Software-Katalog-${cleanVersion}-portable.exe`
          : 'Software-Katalog-portable.exe'
        : cleanVersion
          ? `Software-Katalog-${cleanVersion}-win.zip`
          : 'Software-Katalog-win.zip';

  let candidate = sanitizeUpdateFileName(assetName || urlBase, defaultName);

  if (installKind === 'portable-exe') {
    const extMatch = /(\.[^.]+)$/.exec(candidate);
    const ext = extMatch ? extMatch[1] : '.exe';
    const stem = extMatch ? candidate.slice(0, -ext.length) : candidate;
    if (cleanVersion && !stem.toLowerCase().includes(cleanVersion.toLowerCase())) {
      candidate = `Software-Katalog-${cleanVersion}-portable${ext}`;
    }
    const cleanCurrent = sanitizeUpdateFileName(currentPortableFileName, '').toLowerCase();
    if (cleanCurrent && candidate.toLowerCase() === cleanCurrent) {
      const suffix = cleanVersion ? `-${cleanVersion}-new` : '-new';
      candidate = `${stem}${suffix}${ext}`;
    }
  } else if (installKind === 'installed') {
    candidate = injectVersionIntoFileName(candidate, cleanVersion, '.exe');
  } else {
    candidate = injectVersionIntoFileName(candidate, cleanVersion, '.zip');
  }

  return candidate;
}

/**
 * Waehlt einen regulaeren, nachvollziehbaren Download-Ordner ohne versteckte PowerShell-Temp-Konstrukte.
 * - installed / portable-dir: bevorzugt Downloads, Fallback auf Temp.
 * - portable-exe: bevorzugt Ordner neben bestehender Portable-EXE (falls beschreibbar), sonst Downloads, Fallback Temp.
 */
export function resolveUpdateDownloadDir({
  installKind,
  downloadsDir = '',
  tempDir,
  portableDir = '',
  isWritableDir = () => true,
}: ResolveUpdateDownloadDirOptions): ResolveUpdateDownloadDirResult {
  const cleanPortable = String(portableDir || '').trim();
  const cleanDownloads = String(downloadsDir || '').trim();
  const cleanTemp = String(tempDir || '').trim();

  if (installKind === 'portable-exe' && cleanPortable && isWritableDir(cleanPortable)) {
    return { dir: cleanPortable, source: 'portable-dir' };
  }
  if (cleanDownloads && isWritableDir(cleanDownloads)) {
    return { dir: cleanDownloads, source: 'downloads' };
  }
  return { dir: cleanTemp, source: 'temp' };
}

/**
 * Bestimmt den PowerShell-freien Handover-Plan fuer das heruntergeladene App-Update.
 */
export function planAppUpdateHandover({
  installKind,
  isAllUsersInstall = false,
  filePath,
  appFolder = '',
}: PlanAppUpdateHandoverOptions): AppUpdateHandoverPlan {
  if (installKind === 'installed') {
    return {
      action: 'open-installer-and-quit',
      installKind,
      isAllUsersInstall: Boolean(isAllUsersInstall),
      filePath,
      appFolder,
      usesPowerShell: false,
      shouldLaunchInstaller: true,
      shouldRevealInExplorer: false,
      shouldAutoQuit: true,
    };
  }

  if (installKind === 'portable-exe') {
    return {
      action: 'download-and-handover',
      installKind,
      isAllUsersInstall: false,
      filePath,
      appFolder,
      usesPowerShell: false,
      shouldLaunchInstaller: false,
      shouldRevealInExplorer: false,
      shouldAutoQuit: false,
    };
  }

  return {
    action: 'download-and-reveal',
    installKind: 'portable-dir',
    isAllUsersInstall: false,
    filePath,
    appFolder,
    usesPowerShell: false,
    shouldLaunchInstaller: false,
    shouldRevealInExplorer: true,
    shouldAutoQuit: false,
  };
}

function tr(
  translateFn: TranslateFn | undefined,
  key: string,
  params: Record<string, unknown>,
  fallback: string
): string {
  if (typeof translateFn === 'function') {
    const translated = translateFn(key, params);
    if (typeof translated === 'string' && translated && translated !== key) {
      return translated;
    }
  }
  return fallback;
}

/**
 * Formatiert Installationsmodus und Architektur fuer die Anzeige in den Einstellungen.
 */
export function formatInstallModeInfo(
  installKind = 'portable-dir',
  arch = 'x64',
  { isPackaged = true, isAllUsersInstall = false, t = undefined }: FormatInstallModeOptions = {}
): FormattedInstallModeInfo {
  const normalizedKind: InstallKind =
    installKind === 'installed' || installKind === 'portable-exe' || installKind === 'portable-dir'
      ? installKind
      : 'portable-dir';
  const normalizedArch = normalizeArch(arch);
  const bitLabel =
    normalizedArch === 'ia32'
      ? tr(t, 'appUpdate.mode.arch32', {}, '32-Bit')
      : normalizedArch === 'arm64'
        ? 'ARM64'
        : tr(t, 'appUpdate.mode.arch64', {}, '64-Bit');

  if (normalizedKind === 'installed') {
    return {
      label: tr(t, 'appUpdate.mode.installedLabel', { arch: bitLabel }, `Installiert (${bitLabel})`),
      detail: isAllUsersInstall
        ? tr(t, 'appUpdate.mode.installedAllUsersDetail', {}, 'Systemweite Installation (Alle Benutzer)')
        : tr(t, 'appUpdate.mode.installedUserDetail', {}, 'Benutzer-Installation'),
      shortBadge: tr(t, 'appUpdate.mode.installedShort', { arch: bitLabel }, `Installiert - ${bitLabel}`),
      updateActionHint: tr(
        t,
        'appUpdate.mode.updateHintInstalled',
        {},
        'Laedt den Setup-Assistenten herunter, prueft ihn und startet die Aktualisierung.'
      ),
      installKind: normalizedKind,
      arch: normalizedArch,
    };
  }

  if (normalizedKind === 'portable-exe') {
    return {
      label: tr(t, 'appUpdate.mode.portableExeLabel', { arch: bitLabel }, `Portabel (${bitLabel})`),
      detail: tr(t, 'appUpdate.mode.portableExeDetail', {}, 'Portable Einzel-EXE'),
      shortBadge: tr(t, 'appUpdate.mode.portableExeShort', { arch: bitLabel }, `Portabel - ${bitLabel}`),
      updateActionHint: tr(
        t,
        'appUpdate.mode.updateHintPortableExe',
        {},
        'Laedt die neue Portable-EXE mit Versionsname herunter und bietet direkten Start oder Explorer-Anzeige.'
      ),
      installKind: normalizedKind,
      arch: normalizedArch,
    };
  }

  return {
    label: tr(t, 'appUpdate.mode.portableDirLabel', { arch: bitLabel }, `Portabel (Ordner, ${bitLabel})`),
    detail: isPackaged
      ? tr(t, 'appUpdate.mode.portableDirPackagedDetail', {}, 'Entpacktes ZIP-Archiv')
      : tr(t, 'appUpdate.mode.portableDirDevDetail', {}, 'Entwicklungsmodus'),
    shortBadge: isPackaged
      ? tr(t, 'appUpdate.mode.portableDirPackagedShort', { arch: bitLabel }, `Portabel (ZIP) - ${bitLabel}`)
      : tr(t, 'appUpdate.mode.portableDirDevShort', { arch: bitLabel }, `Entwicklung - ${bitLabel}`),
    updateActionHint: tr(
      t,
      'appUpdate.mode.updateHintPortableDir',
      {},
      'Laedt das Update-ZIP herunter und zeigt die Datei im Explorer zum sicheren Entpacken an.'
    ),
    installKind: normalizedKind,
    arch: normalizedArch,
  };
}
