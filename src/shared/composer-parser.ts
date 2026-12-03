import { compareVersions } from './version.ts';
import { cleanCliLines } from './winget-parser.ts';

const COMPOSER_PACKAGE_RE = /^[a-z0-9](?:[_.-]?[a-z0-9]+)*\/[a-z0-9](?:(?:[_.]|-{1,2})?[a-z0-9]+)*$/i;

export interface ComposerInstalledPackage {
  packageManager: 'composer';
  packageId: string;
  id: string;
  name: string;
  version: string;
  shortDescription: string;
  source: 'composer';
}

export interface ComposerOutdatedPackage {
  packageManager: 'composer';
  packageId: string;
  id: string;
  name: string;
  installedVersion: string;
  availableVersion: string;
  latestStatus: string;
  description: string;
  source: 'composer';
}

export interface PackagistSearchResult {
  packageManager: 'composer';
  packageId: string;
  id: string;
  name: string;
  version: string;
  shortDescription: string;
  description: string;
  homepage: string;
  repositoryUrl: string;
  source: 'composer';
}

export interface PackagistShowResult {
  name: string;
  packageManager: 'composer';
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

interface SelectedPackagistVersion {
  version: string;
  meta: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function cleanComposerVersion(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  const trimmed = String(raw).trim();
  if (!trimmed) return '';
  return trimmed.replace(/^v(?=\d)/i, '').trim();
}

/**
 * Validiert Composer-Paketnamen im Format `vendor/package`.
 */
export function isValidComposerPackageName(pkgName: unknown): boolean {
  const clean = String(pkgName || '').trim();
  if (!clean || clean.length > 200 || /\s/.test(clean)) return false;
  return COMPOSER_PACKAGE_RE.test(clean);
}

/**
 * Bereinigt BOM/ANSI und Windows-Vorlaufzeilen (z. B. `Changed current directory to ...`) vor Composer-JSON.
 */
export function extractComposerJson(rawText: string | null | undefined): unknown {
  if (!rawText || typeof rawText !== 'string') return null;
  const cleaned = cleanCliLines(rawText.replace(/^\uFEFF/, ''))
    .join('\n')
    .trim();
  if (!cleaned) return null;

  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace === -1 || lastBrace <= firstBrace) return null;
    try {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    } catch {
      return null;
    }
  }
}

/**
 * Parst `composer global show --format=json`.
 */
export function parseComposerShowJson(rawText: string | null | undefined): ComposerInstalledPackage[] {
  const parsed = extractComposerJson(rawText);
  if (!isRecord(parsed)) return [];

  const installed: unknown[] = Array.isArray(parsed.installed) ? parsed.installed : [];
  const results: ComposerInstalledPackage[] = [];
  const seen = new Set<string>();

  for (const entry of installed) {
    if (!isRecord(entry)) continue;
    const name = String(entry.name || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    results.push({
      packageManager: 'composer',
      packageId: name,
      id: name,
      name,
      version: cleanComposerVersion(entry.version),
      shortDescription: String(entry.description || '').trim(),
      source: 'composer',
    });
  }

  return results;
}

/**
 * Parst `composer global outdated --format=json`.
 */
export function parseComposerOutdatedJson(rawText: string | null | undefined): ComposerOutdatedPackage[] {
  const parsed = extractComposerJson(rawText);
  if (!isRecord(parsed)) return [];

  const installed: unknown[] = Array.isArray(parsed.installed) ? parsed.installed : [];
  const upgrades: ComposerOutdatedPackage[] = [];
  const seen = new Set<string>();

  for (const entry of installed) {
    if (!isRecord(entry)) continue;
    const name = String(entry.name || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;

    const current = cleanComposerVersion(entry.version);
    const latest = cleanComposerVersion(entry.latest);
    const latestStatus = String(entry['latest-status'] || '')
      .trim()
      .toLowerCase();
    if (!latest || latestStatus === 'up-to-date' || (current && current === latest)) continue;

    seen.add(key);
    upgrades.push({
      packageManager: 'composer',
      packageId: name,
      id: name,
      name,
      installedVersion: current,
      availableVersion: latest,
      latestStatus,
      description: String(entry.description || '').trim(),
      source: 'composer',
    });
  }

  return upgrades;
}

/**
 * Parst Suchergebnisse von `https://packagist.org/search.json?q=<query>`.
 */
export function parsePackagistSearchJson(rawJsonOrObj: unknown, limit = 25): PackagistSearchResult[] {
  const parsed = typeof rawJsonOrObj === 'string' ? extractComposerJson(rawJsonOrObj) : rawJsonOrObj;
  if (!isRecord(parsed)) return [];

  const rawResults: unknown[] = Array.isArray(parsed.results) ? parsed.results : [];
  const maxResults = Number.isFinite(limit) && limit > 0 ? limit : Number.POSITIVE_INFINITY;
  const results: PackagistSearchResult[] = [];
  const seen = new Set<string>();

  for (const entry of rawResults) {
    if (results.length >= maxResults) break;
    if (!isRecord(entry)) continue;
    const name = String(entry.name || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const desc = String(entry.description || '').trim();
    results.push({
      packageManager: 'composer',
      packageId: name,
      id: name,
      name,
      version: '',
      shortDescription: desc,
      description: desc,
      homepage: String(entry.url || '').trim(),
      repositoryUrl: String(entry.repository || '').trim(),
      source: 'composer',
    });
  }

  return results;
}

function selectLatestStablePackagistVersion(versionsObj: unknown): SelectedPackagistVersion | null {
  if (!isRecord(versionsObj)) return null;

  const candidates: SelectedPackagistVersion[] = [];
  for (const [verKey, meta] of Object.entries(versionsObj)) {
    if (!isRecord(meta)) continue;
    const cleanVer = cleanComposerVersion(meta.version || verKey);
    if (!cleanVer) continue;
    if (/^(?:dev-|.*-dev$)/i.test(cleanVer) || /-(?:alpha|beta|rc)\d*$/i.test(cleanVer)) continue;
    if (!/^\d+(?:\.\d+)+/.test(cleanVer)) continue;
    candidates.push({ version: cleanVer, meta });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => compareVersions(b.version, a.version, 4));
  return candidates[0];
}

/**
 * Parst Details von `https://packagist.org/packages/<vendor>/<pkg>.json`.
 */
export function parsePackagistShowJson(rawJsonOrObj: unknown, fallbackPackageId = ''): PackagistShowResult | null {
  const parsed = typeof rawJsonOrObj === 'string' ? extractComposerJson(rawJsonOrObj) : rawJsonOrObj;
  if (!isRecord(parsed)) return null;

  const pkg = isRecord(parsed.package) ? parsed.package : parsed;
  const name = String(pkg.name || fallbackPackageId || '').trim();
  if (!name) return null;

  const selected = selectLatestStablePackagistVersion(pkg.versions);
  const meta: Record<string, unknown> = selected?.meta || {};
  const version = selected?.version || '';
  const description = String(meta.description || pkg.description || '').trim();
  const shortDescription = description.length <= 200 ? description : `${description.slice(0, 197).trim()}...`;

  const authors = Array.isArray(meta.authors)
    ? meta.authors
        .map((a: unknown) => String(isRecord(a) ? a.name || '' : '').trim())
        .filter(Boolean)
        .join(', ')
    : '';
  const license = Array.isArray(meta.license)
    ? meta.license.filter(Boolean).join(', ')
    : String(meta.license || '').trim();
  const keywords = Array.isArray(meta.keywords)
    ? [...new Set(meta.keywords.map((k: unknown) => String(k || '').trim()).filter(Boolean))].slice(0, 15)
    : [];

  const sourceUrl = isRecord(meta.source) ? meta.source.url : undefined;
  const repositoryUrl = String(pkg.repository || sourceUrl || '').trim();
  const homepage = String(meta.homepage || '').trim() || repositoryUrl || `https://packagist.org/packages/${name}`;
  const vendor = name.includes('/') ? name.split('/')[0] : '';

  return {
    name,
    packageManager: 'composer',
    packageId: name,
    version,
    publisher: vendor || authors,
    author: authors,
    shortDescription,
    description,
    homepage,
    repositoryUrl,
    license,
    licenseUrl: '',
    tags: keywords,
  };
}
