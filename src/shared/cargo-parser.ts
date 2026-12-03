import { normalizeProviderVersion } from './provider-lifecycle-logic.ts';
import { cleanCliLines } from './winget-parser.ts';

const CARGO_CRATE_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

export interface CargoInstalledCrate {
  packageManager: 'cargo';
  packageId: string;
  id: string;
  name: string;
  version: string;
  binaries: string[];
  source: 'cargo';
}

export interface CargoSearchResult {
  packageManager: 'cargo';
  packageId: string;
  id: string;
  name: string;
  version: string;
  shortDescription: string;
  description: string;
  homepage: string;
  repositoryUrl: string;
  source: 'cargo';
}

export interface CargoShowResult {
  name: string;
  packageManager: 'cargo';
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
  cratesUrl: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function stripBomAndAnsi(text: unknown): string {
  if (!text || typeof text !== 'string') return '';
  return cleanCliLines(text.replace(/^\uFEFF/, ''))
    .join('\n')
    .trim();
}

function parseJsonSafe(raw: unknown): unknown {
  if (raw && typeof raw === 'object') return raw;
  const clean = stripBomAndAnsi(String(raw || ''));
  if (!clean) return null;
  try {
    return JSON.parse(clean);
  } catch {
    return null;
  }
}

function normalizeHttpUrl(rawUrl: unknown): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href.replace(/\/+$/, '');
    }
  } catch {
    return '';
  }
  return '';
}

/**
 * Validiert Cargo-Crate-Namen (Buchstabe am Anfang, Buchstaben/Ziffern/`_`/`-`, max. 64 Zeichen).
 */
export function isValidCargoCrateName(crateName: unknown): boolean {
  const clean = String(crateName || '').trim();
  if (!clean || clean.length > 64 || /\s/.test(clean)) return false;
  return CARGO_CRATE_NAME_RE.test(clean);
}

/**
 * Extrahiert die Cargo-Version aus `cargo --version`.
 */
export function parseCargoVersionOutput(stdout: string | null | undefined): string | null {
  const clean = stripBomAndAnsi(stdout);
  if (!clean) return null;
  const match = clean.match(/\bcargo\s+v?(\d+\.\d+\.\d+(?:[-+._a-z0-9]*)?)/i);
  if (match) return normalizeProviderVersion(match[1]);
  const fallback = clean.match(/\bv?(\d+\.\d+(?:\.\d+)*)/);
  return fallback ? normalizeProviderVersion(fallback[1]) : null;
}

/**
 * Parst die Ausgabe von `cargo install --list`.
 * Beispiel:
 *   ripgrep v14.1.1:
 *       rg.exe
 *   bat v0.24.0 (C:\src\bat):
 *       bat.exe
 */
export function parseCargoInstallListOutput(rawText: string | null | undefined): CargoInstalledCrate[] {
  if (!rawText || typeof rawText !== 'string') return [];
  const lines = cleanCliLines(rawText.replace(/^\uFEFF/, ''));
  const results: CargoInstalledCrate[] = [];
  const seen = new Set<string>();
  let current: CargoInstalledCrate | null = null;

  for (const rawLine of lines) {
    if (!rawLine?.trim()) continue;
    const isIndented = /^\s+/.test(rawLine);
    const trimmed = rawLine.trim();

    if (isIndented && current) {
      const binName = trimmed.replace(/:$/, '').trim();
      if (binName && !current.binaries.includes(binName)) {
        current.binaries.push(binName);
      }
      continue;
    }

    const crateMatch = trimmed.match(
      /^([A-Za-z][A-Za-z0-9_-]*)\s+v?(\d+\.\d+\.\d+(?:[-+._A-Za-z0-9]*)?)(?:\s+\([^)]+\))?:\s*$/
    );
    if (!crateMatch) {
      current = null;
      continue;
    }

    const name = crateMatch[1].trim();
    const key = name.toLowerCase();
    if (seen.has(key)) {
      current = null;
      continue;
    }
    seen.add(key);

    const version = normalizeProviderVersion(crateMatch[2]) || '';
    current = {
      packageManager: 'cargo',
      packageId: name,
      id: name,
      name,
      version,
      binaries: [],
      source: 'cargo',
    };
    results.push(current);
  }

  return results;
}

/**
 * Parst Suchergebnisse von `https://crates.io/api/v1/crates?q=<query>&per_page=20`.
 */
export function parseCratesIoSearchJson(rawJsonOrObj: unknown, limit = 20): CargoSearchResult[] {
  const parsed = parseJsonSafe(rawJsonOrObj);
  if (!isRecord(parsed)) return [];

  const crates: unknown[] = Array.isArray(parsed.crates) ? parsed.crates : [];
  const maxResults = Number.isFinite(limit) && limit > 0 ? limit : Number.POSITIVE_INFINITY;
  const results: CargoSearchResult[] = [];
  const seen = new Set<string>();

  for (const entry of crates) {
    if (results.length >= maxResults) break;
    if (!isRecord(entry)) continue;
    const name = String(entry.id || entry.name || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const version =
      normalizeProviderVersion(entry.max_stable_version || entry.max_version || entry.newest_version) || '';
    const desc = String(entry.description || '').trim();
    const homepage = normalizeHttpUrl(entry.homepage) || `https://crates.io/crates/${encodeURIComponent(name)}`;
    const repositoryUrl = normalizeHttpUrl(entry.repository);

    results.push({
      packageManager: 'cargo',
      packageId: name,
      id: name,
      name,
      version,
      shortDescription: desc,
      description: desc,
      homepage,
      repositoryUrl,
      source: 'cargo',
    });
  }

  return results;
}

/**
 * Parst Details von `https://crates.io/api/v1/crates/<name>`.
 */
export function parseCratesIoShowJson(rawJsonOrObj: unknown, fallbackCrateName = ''): CargoShowResult | null {
  const parsed = parseJsonSafe(rawJsonOrObj);
  if (!isRecord(parsed) || Array.isArray(parsed)) return null;

  const crate: Record<string, unknown> = isRecord(parsed.crate) ? parsed.crate : parsed;
  const name = String(crate.id || crate.name || fallbackCrateName || '').trim();
  if (!name) return null;

  const versions: unknown[] = Array.isArray(parsed.versions) ? parsed.versions : [];
  const activeVersions = versions.filter((v): v is Record<string, unknown> => isRecord(v) && !v.yanked);
  const targetVer =
    normalizeProviderVersion(crate.max_stable_version || crate.max_version || crate.newest_version) || '';
  const matchedVerRaw: unknown =
    activeVersions.find((v) => normalizeProviderVersion(v.num) === targetVer) ||
    activeVersions[0] ||
    versions[0] ||
    null;
  const matchedVer = isRecord(matchedVerRaw) ? matchedVerRaw : null;

  const version = normalizeProviderVersion(matchedVer?.num) || targetVer;
  const description = String(crate.description || '').trim();
  const shortDescription = description.length <= 200 ? description : `${description.slice(0, 197).trim()}...`;
  const license = String(matchedVer?.license || '').trim();
  const cratesUrl = `https://crates.io/crates/${encodeURIComponent(name)}`;
  const repositoryUrl = normalizeHttpUrl(crate.repository);
  const homepage =
    normalizeHttpUrl(crate.homepage) || normalizeHttpUrl(crate.documentation) || repositoryUrl || cratesUrl;

  const keywordsRaw: string[] = Array.isArray(parsed.keywords)
    ? parsed.keywords.map((k: unknown) => {
        if (isRecord(k)) {
          return String(k.keyword || k.id || k || '').trim();
        }
        return String(k || '').trim();
      })
    : Array.isArray(crate.keywords)
      ? crate.keywords.map((k: unknown) => String(k || '').trim())
      : [];
  const tags = [...new Set(keywordsRaw.filter(Boolean))].slice(0, 15);

  const publishedBy = isRecord(matchedVer?.published_by) ? matchedVer.published_by : null;
  const publisher = String(publishedBy?.name || publishedBy?.login || '').trim();

  return {
    name,
    packageManager: 'cargo',
    packageId: name,
    version,
    publisher,
    author: publisher,
    shortDescription,
    description,
    homepage,
    repositoryUrl,
    license,
    licenseUrl: '',
    tags,
    cratesUrl,
  };
}
