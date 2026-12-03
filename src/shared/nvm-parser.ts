import { compareVersions } from './version.ts';
import { cleanCliLines } from './winget-parser.ts';

const NVM_VERSION_RE = /^v?(\d+(?:\.\d+){0,2})$/i;
const NVM_ALIASES = new Set(['lts', 'latest', 'newest', 'current']);

type NvmChannel = 'LTS' | 'Current' | 'Old Stable' | 'Old Unstable';

export interface NvmVersionValidationOptions {
  allowAliases?: boolean;
}

export interface NvmInstalledPackage {
  packageManager: 'nvm';
  packageId: string;
  id: string;
  name: string;
  version: string;
  isActive: boolean;
  arch: string;
  source: 'nvm';
}

export interface NvmAvailableOptions {
  query?: string;
  limit?: number;
}

export interface NvmAvailablePackage {
  packageManager: 'nvm';
  packageId: string;
  id: string;
  name: string;
  version: string;
  channel: NvmChannel;
  shortDescription: string;
  tags: string[];
  source: 'nvm';
}

export interface NodeDistIndexOptions {
  limit?: number;
}

export interface NvmDistRelease {
  packageManager: 'nvm';
  packageId: string;
  id: string;
  name: string;
  version: string;
  major: number;
  lts: string | boolean;
  channel: NvmChannel;
  date: string;
  source: 'nvm';
}

export interface NvmInstalledInput {
  version?: unknown;
  packageId?: unknown;
  id?: unknown;
  name?: unknown;
  isActive?: unknown;
  arch?: unknown;
}

export interface NvmAvailableInput {
  version?: unknown;
  packageId?: unknown;
  id?: unknown;
  major?: unknown;
  channel?: unknown;
  lts?: unknown;
}

export interface NvmUpgradeOptions {
  includeLatestLts?: boolean;
  includeLatestCurrent?: boolean;
}

export interface NvmUpgradeCandidate {
  packageManager: 'nvm';
  packageId: string;
  id: string;
  name: string;
  installedVersion: string;
  availableVersion: string;
  isActive: boolean;
  arch: string;
  channel: string;
  source: 'nvm';
}

interface ParsedAvailableVersion {
  version: string;
  channel: NvmChannel;
}

interface ParsedDistVersion {
  version: string;
  major: number;
  lts: string | boolean;
  date: string;
}

interface NormalizedAvailableRelease {
  version: string;
  major: number;
  channel: string;
  isLts: boolean;
  isCurrent: boolean;
}

interface NormalizedInstalledRelease {
  version: string;
  major: number;
  name: string;
  isActive: boolean;
  arch: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Normalisiert eine Node.js-Versionsnummer (entfernt fuehrendes "v").
 */
export function normalizeNodeVersion(raw: unknown): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/^v(?=\d)/i, '').trim();
}

/**
 * Validiert sichere Node.js-Versionsangaben fuer `nvm install/uninstall/use`.
 */
export function isValidNvmVersion(
  version: unknown,
  { allowAliases = false }: NvmVersionValidationOptions = {}
): boolean {
  const clean = String(version || '').trim();
  if (!clean || /\s/.test(clean)) return false;
  if (allowAliases && NVM_ALIASES.has(clean.toLowerCase())) return true;
  return NVM_VERSION_RE.test(clean);
}

/**
 * Parst die Ausgabe von `nvm list` (inkl. `*`-Markierung fuer die aktive Version)
 * und sortiert numerisch nach SemVer absteigend.
 */
export function parseNvmListOutput(stdout: string | null | undefined): NvmInstalledPackage[] {
  const lines = cleanCliLines(String(stdout || '').replace(/^\uFEFF/, ''));
  const results: NvmInstalledPackage[] = [];
  const seen = new Set<string>();

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || /no installations recognized/i.test(trimmed)) continue;

    const match = trimmed.match(/^(\*)?\s*v?(\d+\.\d+\.\d+)(?:\s*\(([^)]+)\))?/i);
    if (!match) continue;

    const isActive = Boolean(match[1]);
    const version = normalizeNodeVersion(match[2]);
    const note = String(match[3] || '').trim();
    const archMatch = note.match(/\b(64-bit|32-bit)\b/i);
    const arch = archMatch ? archMatch[1].toLowerCase() : '';

    if (!version || seen.has(version)) continue;
    seen.add(version);

    results.push({
      packageManager: 'nvm',
      packageId: version,
      id: version,
      name: `Node.js v${version}`,
      version,
      isActive,
      arch,
      source: 'nvm',
    });
  }

  results.sort((a, b) => compareVersions(b.version, a.version, 0));
  return results;
}

const CHANNEL_PRIORITY = new Map<NvmChannel, number>([
  ['LTS', 1],
  ['Current', 2],
  ['Old Stable', 3],
  ['Old Unstable', 4],
]);

function normalizeChannelName(rawHeader: string, fallbackIndex: number): NvmChannel {
  const h = String(rawHeader || '')
    .trim()
    .toLowerCase();
  if (h.includes('lts')) return 'LTS';
  if (h.includes('current')) return 'Current';
  if (h.includes('unstable')) return 'Old Unstable';
  if (h.includes('stable') || h.includes('old')) return 'Old Stable';
  if (fallbackIndex === 0) return 'Current';
  if (fallbackIndex === 1) return 'LTS';
  if (fallbackIndex === 2) return 'Old Stable';
  return 'Old Unstable';
}

/**
 * Parst die 4-spaltige ASCII-Tabelle von `nvm list available` und filtert nach Channel oder Version.
 */
export function parseNvmListAvailableOutput(
  stdout: string | null | undefined,
  { query = '', limit = 30 }: NvmAvailableOptions = {}
): NvmAvailablePackage[] {
  const lines = cleanCliLines(String(stdout || '').replace(/^\uFEFF/, ''));
  const maxResults = Number.isFinite(limit) && limit > 0 ? limit : Number.POSITIVE_INFINITY;

  let columnChannels: NvmChannel[] = ['Current', 'LTS', 'Old Stable', 'Old Unstable'];
  const byVersion = new Map<string, ParsedAvailableVersion>();

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed.includes('|')) continue;
    if (/^[\s|+-]+$/.test(trimmed)) continue;

    const cells = trimmed
      .split('|')
      .map((c) => c.trim())
      .filter((_, idx, arr) => {
        if (idx === 0 && trimmed.startsWith('|')) return false;
        if (idx === arr.length - 1 && trimmed.endsWith('|')) return false;
        return true;
      });

    if (cells.length === 0) continue;

    const hasHeaderWords = cells.some((c) => /\b(current|lts|old stable|old unstable)\b/i.test(c));
    if (hasHeaderWords) {
      columnChannels = cells.map((cell, idx) => normalizeChannelName(cell, idx));
      continue;
    }

    for (let colIdx = 0; colIdx < cells.length; colIdx++) {
      const verMatch = cells[colIdx].match(/^v?(\d+\.\d+\.\d+)$/i);
      if (!verMatch) continue;
      const version = normalizeNodeVersion(verMatch[1]);
      const channel: NvmChannel = columnChannels[colIdx] || 'Current';

      const existing = byVersion.get(version);
      if (!existing || (CHANNEL_PRIORITY.get(channel) ?? 99) < (CHANNEL_PRIORITY.get(existing.channel) ?? 99)) {
        byVersion.set(version, { version, channel });
      }
    }
  }

  const queryWords = String(query || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const filtered = [...byVersion.values()].filter(({ version, channel }) => {
    if (queryWords.length === 0) return true;
    const channelLower = channel.toLowerCase();
    const hay = `node nodejs v${version} ${version} ${channelLower}`;
    return queryWords.every((word) => {
      const cleanWord = word.replace(/^v(?=\d)/i, '');
      return hay.includes(word) || (Boolean(cleanWord) && version.includes(cleanWord));
    });
  });

  filtered.sort((a, b) => {
    const prioA = CHANNEL_PRIORITY.get(a.channel) ?? 99;
    const prioB = CHANNEL_PRIORITY.get(b.channel) ?? 99;
    if (prioA !== prioB) return prioA - prioB;
    return compareVersions(b.version, a.version, 3);
  });

  return filtered.slice(0, maxResults).map(({ version, channel }) => ({
    packageManager: 'nvm',
    packageId: version,
    id: version,
    name: channel === 'LTS' ? `Node.js v${version} (LTS)` : `Node.js v${version}`,
    version,
    channel,
    shortDescription: `Node.js ${channel} Release (${version})`,
    tags: [channel.toLowerCase()],
    source: 'nvm',
  }));
}

function getMajorVersion(version: string): number {
  const clean = normalizeNodeVersion(version);
  if (!clean) return Number.NaN;
  const first = clean.split('.')[0];
  const parsed = Number.parseInt(first, 10);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

/**
 * Parst die offizielle Node.js-Release-Liste (`https://nodejs.org/dist/index.json`)
 * in einheitliche NVM-Release-Eintraege.
 */
export function parseNodeDistIndexJson(raw: unknown, { limit = 0 }: NodeDistIndexOptions = {}): NvmDistRelease[] {
  let entries: readonly unknown[] = [];
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/^\uFEFF/, '').trim();
    if (!cleaned) return [];
    try {
      const parsed: unknown = JSON.parse(cleaned);
      if (Array.isArray(parsed)) entries = parsed;
    } catch {
      return [];
    }
  } else if (Array.isArray(raw)) {
    entries = raw;
  }

  if (entries.length === 0) return [];

  const byVersion = new Map<string, ParsedDistVersion>();
  let highestNonLtsMajor = -1;

  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const version = normalizeNodeVersion(entry.version);
    if (!isValidNvmVersion(version) || !/^\d+\.\d+\.\d+$/.test(version)) continue;
    if (byVersion.has(version)) continue;

    const major = getMajorVersion(version);
    if (!Number.isFinite(major)) continue;

    const lts: string | boolean = entry.lts && typeof entry.lts === 'string' ? entry.lts.trim() : Boolean(entry.lts);
    if (!lts && major > highestNonLtsMajor) {
      highestNonLtsMajor = major;
    }

    byVersion.set(version, {
      version,
      major,
      lts,
      date: typeof entry.date === 'string' ? entry.date.trim() : '',
    });
  }

  const maxResults = Number.isFinite(limit) && limit > 0 ? limit : Number.POSITIVE_INFINITY;
  const list: NvmDistRelease[] = [...byVersion.values()].map((item) => {
    const channel: NvmChannel = item.lts ? 'LTS' : item.major === highestNonLtsMajor ? 'Current' : 'Old Stable';
    return {
      packageManager: 'nvm',
      packageId: item.version,
      id: item.version,
      name: channel === 'LTS' ? `Node.js v${item.version} (LTS)` : `Node.js v${item.version}`,
      version: item.version,
      major: item.major,
      lts: item.lts,
      channel,
      date: item.date,
      source: 'nvm',
    };
  });

  list.sort((a, b) => compareVersions(b.version, a.version, 3));
  return list.slice(0, maxResults);
}

/**
 * Vergleicht ueber `nvm list` installierte Node.js-Versionen mit verfuegbaren Releases
 * (primaer innerhalb derselben Major-Reihe, z. B. 26.12.1 -> 26.13.1, sowie optional neuester LTS/Current).
 */
export function computeNvmUpgrades(
  installedPackages: readonly (NvmInstalledInput | null | undefined)[] = [],
  availableVersions: readonly (string | NvmAvailableInput | null | undefined)[] = [],
  { includeLatestLts = true, includeLatestCurrent = false }: NvmUpgradeOptions = {}
): NvmUpgradeCandidate[] {
  if (!Array.isArray(installedPackages) || installedPackages.length === 0) return [];
  if (!Array.isArray(availableVersions) || availableVersions.length === 0) return [];

  const highestByMajor = new Map<number, NormalizedAvailableRelease>();
  let latestLts: NormalizedAvailableRelease | null = null;
  let latestCurrent: NormalizedAvailableRelease | null = null;
  let overallHighest: NormalizedAvailableRelease | null = null;

  for (const raw of availableVersions) {
    const rawObj = isRecord(raw) ? raw : null;
    const rawVer = typeof raw === 'string' ? raw : rawObj?.version || rawObj?.packageId || rawObj?.id;
    const version = normalizeNodeVersion(rawVer);
    if (!isValidNvmVersion(version) || !/^\d+\.\d+\.\d+$/.test(version)) continue;

    const rawMajor = rawObj?.major;
    const major = Number.isFinite(Number(rawMajor)) ? Number(rawMajor) : getMajorVersion(version);
    if (!Number.isFinite(major)) continue;

    const channel = rawObj?.channel ? String(rawObj.channel).trim() : '';
    const isLts = channel.toLowerCase() === 'lts' || Boolean(rawObj?.lts);
    const isCurrent = channel.toLowerCase() === 'current';
    const entry: NormalizedAvailableRelease = {
      version,
      major,
      channel: channel || (isLts ? 'LTS' : ''),
      isLts,
      isCurrent,
    };

    const prevMajor = highestByMajor.get(major);
    if (!prevMajor || compareVersions(entry.version, prevMajor.version, 3) > 0) {
      highestByMajor.set(major, entry);
    }

    if (isLts && (!latestLts || compareVersions(entry.version, latestLts.version, 3) > 0)) {
      latestLts = entry;
    }
    if (isCurrent && (!latestCurrent || compareVersions(entry.version, latestCurrent.version, 3) > 0)) {
      latestCurrent = entry;
    }
    if (!overallHighest || compareVersions(entry.version, overallHighest.version, 3) > 0) {
      overallHighest = entry;
    }
  }

  if (!latestCurrent) {
    latestCurrent = overallHighest;
  }

  const normalizedInstalled: NormalizedInstalledRelease[] = [];
  const installedSet = new Set<string>();
  let highestInstalledMajor = -1;

  for (const inst of installedPackages) {
    const version = normalizeNodeVersion(inst?.version || inst?.packageId || inst?.id);
    if (!isValidNvmVersion(version) || !/^\d+\.\d+\.\d+$/.test(version)) continue;
    const major = getMajorVersion(version);
    if (!Number.isFinite(major)) continue;

    installedSet.add(version);
    if (major > highestInstalledMajor) {
      highestInstalledMajor = major;
    }
    normalizedInstalled.push({
      version,
      major,
      name: String(inst?.name || `Node.js v${version}`).trim(),
      isActive: Boolean(inst?.isActive),
      arch: String(inst?.arch || '').trim(),
    });
  }

  const upgrades: NvmUpgradeCandidate[] = [];
  const seenInstalled = new Set<string>();

  for (const inst of normalizedInstalled) {
    if (seenInstalled.has(inst.version)) continue;
    seenInstalled.add(inst.version);

    let target: NormalizedAvailableRelease | null = null;
    const bestSameMajor = highestByMajor.get(inst.major);
    if (
      bestSameMajor &&
      compareVersions(bestSameMajor.version, inst.version, 3) > 0 &&
      !installedSet.has(bestSameMajor.version)
    ) {
      target = bestSameMajor;
    } else if (inst.major === highestInstalledMajor) {
      if (
        includeLatestLts &&
        latestLts &&
        latestLts.major > highestInstalledMajor &&
        compareVersions(latestLts.version, inst.version, 3) > 0 &&
        !installedSet.has(latestLts.version)
      ) {
        target = latestLts;
      } else if (
        includeLatestCurrent &&
        latestCurrent &&
        latestCurrent.major > highestInstalledMajor &&
        compareVersions(latestCurrent.version, inst.version, 3) > 0 &&
        !installedSet.has(latestCurrent.version)
      ) {
        target = latestCurrent;
      }
    }

    if (!target) continue;

    upgrades.push({
      packageManager: 'nvm',
      packageId: inst.version,
      id: inst.version,
      name: inst.name || `Node.js v${inst.version}`,
      installedVersion: inst.version,
      availableVersion: target.version,
      isActive: inst.isActive,
      arch: inst.arch,
      channel: target.channel || '',
      source: 'nvm',
    });
  }

  return upgrades;
}
