const ARCH_OR_NOISE_RE =
  /(?:^|[\s._(\-[/<>"':;,\\])(?:x86[_-]?64|x86[_-]?32|win-?x64|win-?x86|win-?arm64|x64|x86|amd64|arm64|aarch64|win64|win32|win10|win11|ia32|i386|i586|i686|64-?bit|32-?bit|sha256|sha512|sha1|md5|utf-?8|utf-?16|mp3|mp4|h264|h265|x264|x265|2d|3d|4k|8k|7z)(?=$|[\s._)\-\]/<>"':;,(\\])/gi;

const KNOWN_FILE_EXT_RE =
  /\.(?:tar\.gz|tar\.xz|tar\.bz2|tar\.zst|exe|msi|msix|msixbundle|appx|zip|7z|rar|gz|xz|bz2|zst|cab|iso|dmg|pkg|deb|rpm|appimage)$/i;

const COMMA_VERSION_RE = /^\s*v?\d+(?:\s*,\s*\d+){1,3}\s*$/i;

const PRERELEASE_RANKS: Readonly<Record<string, number>> = Object.freeze({
  dev: 1,
  nightly: 1,
  canary: 1,
  snapshot: 1,
  alpha: 2,
  beta: 3,
  pre: 4,
  preview: 4,
  rc: 5,
});

const PLAIN_DOTTED_VERSION_RE = /^\d+(?:\.\d+)+$/;
const PLAIN_NUMERIC_VERSION_RE = /^\d+(?:\.\d+)*$/;
const PRERELEASE_SUFFIX_RE = /[-._]?(alpha|beta|rc|pre|preview|dev|nightly|canary|snapshot)(?:[._-]?(\d+))?$/i;
const REVISION_LETTER_RE = /^(.+?\d)([a-z])$/i;
const DASH_BUILD_RE = /^(\d+)-(\d+)$/;
const LEADING_DIGITS_RE = /^(\d+)/;

const DOTTED_VERSION_RE =
  /(\d+(?:\.\d+)+(?:-(?:alpha|beta|rc|pre|preview|dev|nightly|canary|snapshot)(?:[._-]?\d+)?|[a-z])?(?=$|[\s._)\-\]/<>"':;,(\\]))/i;

const EXACT_SINGLE_VERSION_RE =
  /^v?(\d+(?:-\d+)?(?:-(?:alpha|beta|rc|pre|preview|dev|nightly|canary|snapshot)(?:[._-]?\d+)?|[a-z])?)$/i;

const MARKED_SINGLE_VERSION_RE =
  /(?:^|[\s._(\-[/<>"':;,\\])(?:v(?:er(?:sion)?)?|release|rev|build)[\s._:-]*(\d+(?:-\d+)?(?:-(?:alpha|beta|rc|pre|preview|dev|nightly|canary|snapshot)(?:[._-]?\d+)?|[a-z])?)(?=$|[\s._)\-\]/<>"':;,(\\])/i;

const LEADING_SINGLE_VERSION_RE =
  /^v?(\d{2,}(?:-\d+)?(?:-(?:alpha|beta|rc|pre|preview|dev|nightly|canary|snapshot)(?:[._-]?\d+)?|[a-z])?)(?!\.\d)(?=$|[\s._)\-\]/<>"':;,(\\])/i;

const DELIMITED_SINGLE_VERSION_RE =
  /(?:[\s._(\-[/<>"':;,\\])(\d+(?:-\d+)?(?:-(?:alpha|beta|rc|pre|preview|dev|nightly|canary|snapshot)(?:[._-]?\d+)?|[a-z])?)(?=$|[\s._)\-\]/<>"':;,(\\])/i;

export type VersionComparison = -1 | 0 | 1;

export interface ArchiveFilenameOptions {
  softwareName: string;
  version?: string | null;
  originalFilename?: string;
  pattern?: string;
  keepIfVersionPresent?: boolean;
}

interface ParsedPrerelease {
  rank: number;
  num: number;
}

interface ParsedVersion {
  numeric: number[];
  revisionRank: number;
  prerelease: ParsedPrerelease | null;
}

/**
 * Extrahiert die erste gueltige Versionsnummer aus einem String oder Dateinamen:
 * - klassische Punkt-Versionen (1.3, 1.3.5, 1.3.4.21, 1.34a, 24.08b, 1.0-rc1)
 * - Ganzzahl-Versionen / Build-IDs (1805, 1805b, 2412, 2412-123, 1805-beta)
 * Ignoriert Architektur- und Plattform-Tokens (x64, x86, arm64, win32, 64bit, i386, ...).
 */
export function extractVersion(text: unknown): string | null {
  if (!text || typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (PLAIN_DOTTED_VERSION_RE.test(trimmed)) return trimmed;

  const cleaned = COMMA_VERSION_RE.test(trimmed) ? trimmed.replace(/\s*,\s*/g, '.') : trimmed;
  if (PLAIN_DOTTED_VERSION_RE.test(cleaned)) return cleaned;

  const withoutExt = cleaned.replace(KNOWN_FILE_EXT_RE, '').trim();
  if (!withoutExt) return null;

  const strippedNoise = withoutExt.replace(ARCH_OR_NOISE_RE, ' ');
  const trimmedNoise = strippedNoise.trim();
  if (!trimmedNoise) return null;

  // 1. Mehrteilige Versionsnummern (2, 3, 4+ Stellen inkl. Revisionsbuchstabe oder Pre-Release)
  const multiMatch = strippedNoise.match(DOTTED_VERSION_RE);
  if (multiMatch?.[1]) return multiMatch[1];

  // 2. Reiner Versions-String (z. B. "1", "v2", "1805", "1805b", "2609b", "2412-123", "1805-beta")
  const exactSingle = trimmedNoise.match(EXACT_SINGLE_VERSION_RE);
  if (exactSingle?.[1]) return exactSingle[1];

  // 3. Version mit explizitem Marker (z. B. "App_v1.exe", "Version 2", "Build 2412-123")
  const markedSingle = strippedNoise.match(MARKED_SINGLE_VERSION_RE);
  if (markedSingle?.[1]) return markedSingle[1];

  // 4. Fuehrende Ganzzahl-/Revisions-Version am String-Anfang (z. B. "2609b - Windows", "2609b (released)")
  const leadingSingle = trimmedNoise.match(LEADING_SINGLE_VERSION_RE);
  if (leadingSingle?.[1]) return leadingSingle[1];

  // 5. Freistehende Ganzzahl-/Build-/Revision-Version nach Trennzeichen (z. B. "dolphin_2609b-x64.7z", "HP_BIOS_1805.rar")
  const delimitedSingle = strippedNoise.match(DELIMITED_SINGLE_VERSION_RE);
  if (delimitedSingle?.[1]) return delimitedSingle[1];

  return null;
}

function parseVersion(version: string | number): ParsedVersion {
  const raw = typeof version === 'string' ? version.trim() : String(version).trim();
  if (PLAIN_NUMERIC_VERSION_RE.test(raw)) {
    const parts = raw.split('.');
    const numeric: number[] = new Array(parts.length);
    for (let i = 0; i < parts.length; i++) {
      numeric[i] = Number(parts[i]);
    }
    return { numeric, revisionRank: 0, prerelease: null };
  }

  let working = raw.replace(/^v(?=\d)/i, '').replace(/,\s*/g, '.');
  let prerelease: ParsedPrerelease | null = null;
  let revisionRank = 0;

  // Ausgeschriebene Pre-Release-Marker (z. B. -beta, -alpha, -rc1, -beta.2) zaehlen niedriger als Final
  const preMatch = working.match(PRERELEASE_SUFFIX_RE);
  if (preMatch?.[1]) {
    const tag = preMatch[1].toLowerCase();
    const num = preMatch[2] ? Number(preMatch[2]) : 0;
    prerelease = {
      rank: PRERELEASE_RANKS[tag] ?? 1,
      num: Number.isFinite(num) ? num : 0,
    };
    working = working.slice(0, working.length - preMatch[0].length);
  }

  // Direkt angehaengter einzelner Revisions-Buchstabe (z. B. 1805a, 1805b, 2.0a) zaehlt als hoehere Nachfolge-Revision
  const revMatch = working.match(REVISION_LETTER_RE);
  if (revMatch?.[1] && revMatch?.[2]) {
    revisionRank = revMatch[2].toLowerCase().charCodeAt(0) - 96;
    working = revMatch[1];
  }

  const numeric: number[] = [];
  for (const rawSeg of working.split('.')) {
    const seg = rawSeg.trim();
    if (!seg) continue;
    const dashBuild = seg.match(DASH_BUILD_RE);
    if (dashBuild?.[1] && dashBuild?.[2]) {
      numeric.push(Number(dashBuild[1]), Number(dashBuild[2]));
      continue;
    }
    const numMatch = seg.match(LEADING_DIGITS_RE);
    numeric.push(numMatch?.[1] ? Number(numMatch[1]) : 0);
  }

  return { numeric, revisionRank, prerelease };
}

/**
 * Vergleicht zwei Versionsnummern bis zur konfigurierten Stellentiefe.
 * Rueckgabe: 1 (v1 > v2), -1 (v1 < v2), 0 (gleich).
 * Reihenfolge bei gleichem numerischem Kern: Pre-Release (-alpha < -beta < -rc1) < Final < Revisions-Buchstabe (a < b < c).
 */
export function compareVersions(
  v1: string | number | null | undefined,
  v2: string | number | null | undefined,
  maxDepth = 3
): VersionComparison {
  if (!v1 || !v2) return 0;
  const p1 = parseVersion(v1);
  const p2 = parseVersion(v2);
  const depth = maxDepth > 0 ? maxDepth : Math.max(p1.numeric.length, p2.numeric.length);

  for (let i = 0; i < depth; i++) {
    const n1 = p1.numeric[i] || 0;
    const n2 = p2.numeric[i] || 0;
    if (n1 > n2) return 1;
    if (n1 < n2) return -1;
  }

  const withinDepth1 = maxDepth <= 0 || p1.numeric.length <= maxDepth;
  const withinDepth2 = maxDepth <= 0 || p2.numeric.length <= maxDepth;

  const r1 = withinDepth1 ? p1.revisionRank : 0;
  const r2 = withinDepth2 ? p2.revisionRank : 0;
  if (r1 !== r2) return r1 > r2 ? 1 : -1;

  const pre1 = withinDepth1 ? p1.prerelease : null;
  const pre2 = withinDepth2 ? p2.prerelease : null;
  if (pre1 === null && pre2 !== null) return 1;
  if (pre1 !== null && pre2 === null) return -1;
  if (pre1 !== null && pre2 !== null) {
    if (pre1.rank !== pre2.rank) return pre1.rank > pre2.rank ? 1 : -1;
    if (pre1.num !== pre2.num) return pre1.num > pre2.num ? 1 : -1;
  }

  return 0;
}

/**
 * Bereinigt einen Namen fuer Windows/Archiv-Dateisysteme.
 */
export function sanitizeFileName(name: string | null | undefined): string {
  return String(name || 'Software')
    .replace(/[<>:"/\\|?*]+/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}

/**
 * Erzeugt einen sauberen Archiv-Dateinamen mit garantierter Versionsnummer.
 * Beispiel: buildArchiveFilename({ softwareName: 'VLC Media Player', version: '3.0.21', originalFilename: 'setup-x64.exe' })
 * -> 'VLC_Media_Player_v3.0.21_x64.exe'
 */
export function buildArchiveFilename({
  softwareName,
  version,
  originalFilename = 'setup.exe',
  pattern = '{Name}_v{Version}{Arch}{Ext}',
  keepIfVersionPresent = true,
}: ArchiveFilenameOptions): string {
  const safeOriginal = originalFilename.split(/[\\/]/).pop() || 'setup.exe';
  const extMatch = safeOriginal.match(/(\.(?:tar\.gz|tar\.xz|[a-z0-9]{2,5}))$/i);
  const ext = extMatch?.[1] ? extMatch[1].toLowerCase() : '.exe';

  // Wenn die erkannte Version bereits sauber im Originalnamen steckt, optional uebernehmen
  if (keepIfVersionPresent && version && safeOriginal.includes(version)) {
    return safeOriginal.replace(/[<>:"/\\|?*]+/g, '_');
  }

  // Architektur-Hinweis aus Originalnamen retten (x64, arm64, win64, x86)
  const archMatch = safeOriginal.match(/(?:^|[._\-(\s])(x64|amd64|win64|arm64|x86|win32)(?:$|[._\-)\s])/i);
  const arch = archMatch?.[1] ? `_${archMatch[1].toLowerCase()}` : '';

  if (!version) {
    return `${sanitizeFileName(softwareName)}${arch}${ext}`;
  }

  const cleanName = sanitizeFileName(softwareName);
  return pattern
    .replace('{Name}', cleanName)
    .replace('{Version}', version)
    .replace('{Arch}', arch)
    .replace('{Ext}', ext);
}
