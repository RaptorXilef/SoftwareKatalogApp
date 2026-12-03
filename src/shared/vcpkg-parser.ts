import { normalizeProviderVersion } from './provider-lifecycle-logic.ts';
import { cleanCliLines } from './winget-parser.ts';

export interface VcpkgInstalledPackage {
  packageManager: 'vcpkg';
  packageId: string;
  id: string;
  name: string;
  port: string;
  triplet: string;
  version: string;
  shortDescription: string;
  source: 'vcpkg';
}

export interface VcpkgSearchResult {
  packageManager: 'vcpkg';
  packageId: string;
  id: string;
  name: string;
  version: string;
  shortDescription: string;
  description: string;
  homepage: string;
  source: 'vcpkg';
}

export interface VcpkgUpgradePackage {
  packageManager: 'vcpkg';
  packageId: string;
  id: string;
  name: string;
  installedVersion: string;
  availableVersion: string;
  source: 'vcpkg';
}

export interface VcpkgManifestDetails {
  name: string;
  packageManager: 'vcpkg';
  packageId: string;
  version: string;
  publisher: string;
  author: string;
  shortDescription: string;
  description: string;
  homepage: string;
  repositoryUrl: string;
  license: string;
  licenseUrl: string;
  tags: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizeWin32Path(rawPath: unknown): string {
  const value = String(rawPath || '').replace(/\//g, '\\');
  if (!value) return '.';

  let root = '';
  let rest = value;

  if (value.startsWith('\\\\')) {
    const uncMatch = value.match(/^\\\\([^\\]+)\\([^\\]+)(?:\\(.*))?$/);
    if (uncMatch) {
      root = `\\\\${uncMatch[1]}\\${uncMatch[2]}\\`;
      rest = uncMatch[3] || '';
    } else {
      root = '\\\\';
      rest = value.replace(/^\\+/, '');
    }
  } else if (/^[A-Za-z]:/.test(value)) {
    const drive = value.slice(0, 2);
    if (value[2] === '\\') {
      root = `${drive}\\`;
      rest = value.slice(3);
    } else {
      root = drive;
      rest = value.slice(2);
    }
  } else if (value.startsWith('\\')) {
    root = '\\';
    rest = value.replace(/^\\+/, '');
  }

  const isAbsolute = root.endsWith('\\');
  const stack: string[] = [];
  for (const part of rest.split('\\')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!isAbsolute) {
        stack.push('..');
      }
    } else {
      stack.push(part);
    }
  }

  const joined = stack.join('\\');
  if (!root && !joined) return '.';
  return `${root}${joined}`;
}

const VCPKG_PORT_SPEC_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\[[A-Za-z0-9._,-]+\])?(?::[A-Za-z0-9._-]+)?$/;

/**
 * Validiert vcpkg-Port-Namen (optional mit `[features]` und `:triplet`, z. B. `zlib:x64-windows` oder `curl[ssl]:x64-windows`).
 */
export function isValidVcpkgPortName(portName: unknown): boolean {
  const clean = String(portName || '').trim();
  if (!clean || clean.length > 200 || /\s/.test(clean)) return false;
  return VCPKG_PORT_SPEC_RE.test(clean);
}

/**
 * Extrahiert den reinen Port-Namen ohne `[features]` und `:triplet`.
 */
export function extractVcpkgBasePort(packageId: unknown): string {
  const clean = String(packageId || '').trim();
  if (!clean) return '';
  return clean.split(':')[0].split('[')[0].trim();
}

/**
 * Extrahiert das vcpkg-Datum/Version aus `vcpkg --version`.
 */
export function parseVcpkgVersionOutput(stdout: string | null | undefined): string | null {
  const clean = cleanCliLines(String(stdout || '').replace(/^\uFEFF/, '')).join(' ');
  if (!clean) return null;
  const dateMatch = clean.match(/version\s+(\d{4}-\d{2}-\d{2})/i);
  if (dateMatch) return normalizeProviderVersion(dateMatch[1]);
  const semverMatch = clean.match(/\bv?(\d+\.\d+(?:\.\d+)*)/);
  return semverMatch ? normalizeProviderVersion(semverMatch[1]) : null;
}

/**
 * Parst `vcpkg list` Ausgabe (`<port>:<triplet>  <version>  <description>`).
 * Feature-Unterzeilen (`port[feature]:triplet`) werden uebersprungen.
 */
export function parseVcpkgListOutput(rawText: string | null | undefined): VcpkgInstalledPackage[] {
  if (!rawText || typeof rawText !== 'string') return [];
  const lines = cleanCliLines(rawText.replace(/^\uFEFF/, ''));
  const results: VcpkgInstalledPackage[] = [];
  const seen = new Set<string>();

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^no packages are installed\.?$/i.test(trimmed)) return [];
    if (/^(?:warning|error|note):/i.test(trimmed)) continue;

    const match = trimmed.match(/^([^\s]+)\s{2,}([^\s]+)(?:\s{2,}(.*))?$/);
    if (!match) continue;

    const spec = match[1].trim();
    if (spec.includes('[')) continue; // Feature-Zeile nicht als eigenes Paket doppelt zaehlen

    const colonIdx = spec.indexOf(':');
    const port = colonIdx > 0 ? spec.slice(0, colonIdx).trim() : spec;
    const triplet = colonIdx > 0 ? spec.slice(colonIdx + 1).trim() : '';
    if (!port || !isValidVcpkgPortName(spec)) continue;

    const key = spec.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const rawVer = match[2].trim();
    const version = rawVer.replace(/#\d+$/, '').trim();
    const shortDescription = String(match[3] || '').trim();

    results.push({
      packageManager: 'vcpkg',
      packageId: spec,
      id: spec,
      name: triplet ? `${port} (${triplet})` : port,
      port,
      triplet,
      version,
      shortDescription,
      source: 'vcpkg',
    });
  }

  return results;
}

/**
 * Parst `vcpkg search <query>` Ausgabe (`<port>  <version>  <description>`).
 */
export function parseVcpkgSearchOutput(rawText: string | null | undefined, limit = 25): VcpkgSearchResult[] {
  if (!rawText || typeof rawText !== 'string') return [];
  const lines = cleanCliLines(rawText.replace(/^\uFEFF/, ''));
  const maxResults = Number.isFinite(limit) && limit > 0 ? limit : Number.POSITIVE_INFINITY;
  const results: VcpkgSearchResult[] = [];
  const seen = new Set<string>();

  for (const rawLine of lines) {
    if (results.length >= maxResults) break;
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (
      /^(?:the result may be outdated|if your port is not listed|no packages matching|warning:|error:|note:)/i.test(
        trimmed
      )
    ) {
      continue;
    }

    const match = trimmed.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s{2,}([^\s]+)(?:\s{2,}(.*))?$/);
    if (!match) continue;

    const port = match[1].trim();
    const rawVer = match[2].trim();
    if (!/\d/.test(rawVer)) continue;

    const key = port.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const version = rawVer.replace(/#\d+$/, '').trim();
    const desc = String(match[3] || '').trim();

    results.push({
      packageManager: 'vcpkg',
      packageId: port,
      id: port,
      name: port,
      version,
      shortDescription: desc,
      description: desc,
      homepage: `https://vcpkg.io/en/package/${encodeURIComponent(port)}`,
      source: 'vcpkg',
    });
  }

  return results;
}

/**
 * Parst die Dry-Run-Ausgabe von `vcpkg upgrade`.
 * Beispiel: `* zlib:x64-windows  1.3.0 -> 1.3.1`
 */
export function parseVcpkgUpgradeOutput(rawText: string | null | undefined): VcpkgUpgradePackage[] {
  if (!rawText || typeof rawText !== 'string') return [];
  const lines = cleanCliLines(rawText.replace(/^\uFEFF/, ''));
  const upgrades: VcpkgUpgradePackage[] = [];
  const seen = new Set<string>();

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^all installed packages are up-to-date/i.test(trimmed)) return [];

    const match = trimmed.match(/^\*?\s*([^\s]+)\s+([^\s]+)\s*->\s*([^\s]+)/);
    if (!match) continue;

    const spec = match[1].trim();
    if (!isValidVcpkgPortName(spec) || spec.includes('[')) continue;

    const key = spec.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const port = extractVcpkgBasePort(spec);
    const installedVersion = match[2].trim().replace(/#\d+$/, '');
    const availableVersion = match[3].trim().replace(/#\d+$/, '');
    if (!availableVersion || installedVersion === availableVersion) continue;

    upgrades.push({
      packageManager: 'vcpkg',
      packageId: spec,
      id: spec,
      name: spec.includes(':') ? `${port} (${spec.split(':')[1]})` : port,
      installedVersion,
      availableVersion,
      source: 'vcpkg',
    });
  }

  return upgrades;
}

/**
 * Parst eine lokale `ports/<port>/vcpkg.json` Manifest-Datei fuer `show()`.
 */
export function parseVcpkgManifestJson(rawJsonOrObj: unknown, fallbackPort = ''): VcpkgManifestDetails | null {
  let parsed: unknown = rawJsonOrObj;
  if (typeof rawJsonOrObj === 'string') {
    try {
      parsed = JSON.parse(rawJsonOrObj.replace(/^\uFEFF/, ''));
    } catch {
      return null;
    }
  }
  if (!isRecord(parsed) || Array.isArray(parsed)) return null;

  const manifest: Record<string, unknown> = parsed;
  const name = String(manifest.name || extractVcpkgBasePort(fallbackPort) || '').trim();
  if (!name) return null;

  const rawVersion =
    manifest.version ?? manifest['version-semver'] ?? manifest['version-date'] ?? manifest['version-string'];
  const version = String(rawVersion || '').trim();

  const rawDesc = manifest.description;
  const description = Array.isArray(rawDesc)
    ? rawDesc
        .map((d) => String(d || '').trim())
        .filter(Boolean)
        .join('\n')
    : String(rawDesc || '').trim();
  const shortDescription = description.length <= 200 ? description : `${description.slice(0, 197).trim()}...`;

  const homepage = String(manifest.homepage || '').trim() || `https://vcpkg.io/en/package/${encodeURIComponent(name)}`;
  const license = String(manifest.license || '').trim();

  return {
    name,
    packageManager: 'vcpkg',
    packageId: fallbackPort || name,
    version,
    publisher: 'Microsoft vcpkg',
    author: '',
    shortDescription,
    description,
    homepage,
    repositoryUrl: 'https://github.com/microsoft/vcpkg',
    license,
    licenseUrl: '',
    tags: [],
  };
}

/**
 * Prueft vor dem Loeschen eines vcpkg-Ordners, ob kein kritisches System- oder Wurzelverzeichnis getroffen wird.
 */
export function isSafeVcpkgUninstallDir(dirPath: unknown): boolean {
  if (typeof dirPath !== 'string') return false;
  const trimmed = dirPath.trim();
  if (!trimmed) return false;

  const normalized = normalizeWin32Path(trimmed).replace(/[\\/]+$/, '');
  const lower = normalized.toLowerCase();

  // Laufwerkswurzeln, Windows-, Programme-, Benutzer- und AppData-Wurzeln strikt sperren
  if (/^[a-z]:$/i.test(lower) || lower === '\\' || lower === '/') return false;
  const parts = lower.split(/[\\/]+/).filter(Boolean);
  if (parts.length < 2) return false;

  const forbidden = new Set([
    'c:\\windows',
    'c:\\program files',
    'c:\\program files (x86)',
    'c:\\programdata',
    'c:\\users',
  ]);
  if (forbidden.has(lower)) return false;
  if (/^[a-z]:\\users\\[^\\]+$/.test(lower)) return false;
  if (/^[a-z]:\\users\\[^\\]+\\appdata(?:\\(?:local|roaming))?$/.test(lower)) return false;

  return true;
}
