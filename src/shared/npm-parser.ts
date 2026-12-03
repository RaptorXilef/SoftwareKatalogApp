import { cleanCliLines } from './winget-parser.ts';

const NPM_PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;

export interface NpmParserOptions {
  packageManager?: string;
}

export interface NpmPackageItem {
  packageManager: string;
  packageId: string;
  id: string;
  name: string;
  version: string;
  source: string;
}

export interface NpmOutdatedItem {
  packageManager: string;
  packageId: string;
  id: string;
  name: string;
  installedVersion: string;
  wantedVersion: string;
  availableVersion: string;
  source: string;
}

export interface NpmSearchResult {
  packageManager: string;
  packageId: string;
  id: string;
  name: string;
  version: string;
  shortDescription: string;
  description: string;
  publisher: string;
  homepage: string;
  repositoryUrl: string;
  tags: string[];
  source: string;
}

export interface NpmShowResult {
  name: string;
  packageManager: string;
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
  npmUrl: string;
}

export interface BunPackageLike {
  packageId?: string | null;
  name?: string | null;
  version?: string | number | null;
}

interface NormalizedLicense {
  license: string;
  licenseUrl: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stripBomAndAnsi(text: unknown): string {
  if (!text || typeof text !== 'string') return '';
  return cleanCliLines(text.replace(/^\uFEFF/, ''))
    .join('\n')
    .trim();
}

function extractJsonPayload(rawText: unknown): unknown {
  const cleaned = stripBomAndAnsi(rawText);
  if (!cleaned) return null;

  try {
    return JSON.parse(cleaned);
  } catch {
    const firstObj = cleaned.indexOf('{');
    const firstArr = cleaned.indexOf('[');
    let start = -1;
    let end = -1;
    if (firstArr !== -1 && (firstObj === -1 || firstArr < firstObj)) {
      start = firstArr;
      end = cleaned.lastIndexOf(']');
    } else if (firstObj !== -1) {
      start = firstObj;
      end = cleaned.lastIndexOf('}');
    }
    if (start === -1 || end <= start) return null;
    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

function cleanNpmVersion(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  const trimmed = String(raw).trim();
  if (!trimmed) return '';
  return trimmed.replace(/^v(?=\d)/i, '').trim();
}

/**
 * Validiert regulaere (`foo`, `foo-bar`) und Scoped-npm-Paketnamen (`@scope/pkg`).
 */
export function isValidNpmPackageName(pkgName: unknown): boolean {
  const clean = String(pkgName || '').trim();
  if (!clean || clean.length > 214) return false;
  if (/\s/.test(clean) || clean.includes('..') || clean.startsWith('.') || clean.startsWith('-')) return false;
  return NPM_PACKAGE_NAME_RE.test(clean);
}

/**
 * Normalisiert Repository-Angaben (`git+https://...git`, `git://...`, `github:user/repo`, Objekt) auf HTTPS-URLs.
 */
export function normalizeRepositoryUrl(rawRepo: unknown): string {
  let rawUrl = '';
  if (typeof rawRepo === 'string') {
    rawUrl = rawRepo.trim();
  } else if (isRecord(rawRepo) && 'url' in rawRepo) {
    rawUrl = String(rawRepo.url || '').trim();
  }
  if (!rawUrl) return '';

  let url = rawUrl.replace(/^git\+/i, '').trim();
  if (/^git:\/\//i.test(url)) {
    url = `https://${url.slice(6)}`;
  } else if (/^ssh:\/\/git@([^/]+)\/(.+)$/i.test(url)) {
    url = url.replace(/^ssh:\/\/git@([^/]+)\/(.+)$/i, 'https://$1/$2');
  } else if (/^git@([^:]+):(.+)$/i.test(url)) {
    url = url.replace(/^git@([^:]+):(.+)$/i, 'https://$1/$2');
  } else if (/^github:([^/\s]+\/[^/\s]+)$/i.test(url)) {
    url = `https://github.com/${url.slice(7)}`;
  } else if (/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(url)) {
    url = `https://github.com/${url}`;
  }

  url = url.replace(/\.git$/i, '').replace(/\/+$/, '');
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href.replace(/\/+$/, '');
    }
  } catch {
    return '';
  }
  return '';
}

function normalizeNpmAuthor(rawAuthor: unknown): string {
  if (!rawAuthor) return '';
  if (typeof rawAuthor === 'string') {
    return rawAuthor
      .replace(/\s*<[^>]*>/g, '')
      .replace(/\s*\([^)]*\)/g, '')
      .trim();
  }
  if (isRecord(rawAuthor) && 'name' in rawAuthor) {
    return String(rawAuthor.name || '').trim();
  }
  return '';
}

function normalizeNpmLicense(rawLicense: unknown): NormalizedLicense {
  if (!rawLicense) return { license: '', licenseUrl: '' };
  if (typeof rawLicense === 'string') {
    return { license: rawLicense.trim(), licenseUrl: '' };
  }
  if (isRecord(rawLicense)) {
    const type = 'type' in rawLicense ? String(rawLicense.type || '').trim() : '';
    const url = 'url' in rawLicense ? String(rawLicense.url || '').trim() : '';
    return { license: type, licenseUrl: /^https?:\/\//i.test(url) ? url : '' };
  }
  return { license: '', licenseUrl: '' };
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

function normalizeKeywords(rawKeywords: unknown): string[] {
  if (!Array.isArray(rawKeywords)) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const kw of rawKeywords) {
    const clean = String(kw || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(clean);
  }
  return tags.slice(0, 15);
}

/**
 * Parst `npm list -g --depth=0 --json`.
 */
export function parseNpmListJson(
  rawText: string | null | undefined,
  { packageManager = 'npm' }: NpmParserOptions = {}
): NpmPackageItem[] {
  const parsed = extractJsonPayload(rawText);
  if (!isPlainObject(parsed)) return [];

  const deps: Record<string, unknown> = isRecord(parsed.dependencies) ? parsed.dependencies : {};
  const results: NpmPackageItem[] = [];
  const seen = new Set<string>();

  for (const [pkgName, info] of Object.entries(deps)) {
    const cleanName = String(pkgName || '').trim();
    if (!cleanName) continue;
    if (isRecord(info) && info.missing === true && !info.version) continue;

    const key = cleanName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const version = isRecord(info) ? cleanNpmVersion(info.version) : '';
    results.push({
      packageManager,
      packageId: cleanName,
      id: cleanName,
      name: cleanName,
      version,
      source: packageManager,
    });
  }

  return results;
}

/**
 * Parst `npm outdated -g --json` (beachtet auch Exit-Code 1 mit gueltigem JSON).
 */
export function parseNpmOutdatedJson(
  rawText: string | null | undefined,
  { packageManager = 'npm' }: NpmParserOptions = {}
): NpmOutdatedItem[] {
  const parsed = extractJsonPayload(rawText);
  if (!isPlainObject(parsed)) return [];

  const upgrades: NpmOutdatedItem[] = [];
  const seen = new Set<string>();

  for (const [pkgName, info] of Object.entries(parsed)) {
    const cleanName = String(pkgName || '').trim();
    if (!cleanName || !isRecord(info)) continue;
    const key = cleanName.toLowerCase();
    if (seen.has(key)) continue;

    const current = cleanNpmVersion(info.current);
    const wanted = cleanNpmVersion(info.wanted);
    const latest = cleanNpmVersion(info.latest);
    if (!latest || (current && current === latest)) continue;

    seen.add(key);
    upgrades.push({
      packageManager,
      packageId: cleanName,
      id: cleanName,
      name: cleanName,
      installedVersion: current,
      wantedVersion: wanted,
      availableVersion: latest,
      source: packageManager,
    });
  }

  return upgrades;
}

/**
 * Parst Suchergebnisse von `https://registry.npmjs.org/-/v1/search` oder `npm search --json`.
 */
export function parseNpmSearchJson(
  rawTextOrObj: unknown,
  limit = 25,
  { packageManager = 'npm' }: NpmParserOptions = {}
): NpmSearchResult[] {
  const parsed = typeof rawTextOrObj === 'string' ? extractJsonPayload(rawTextOrObj) : rawTextOrObj;
  if (!isRecord(parsed)) return [];

  const rawEntries: unknown[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.objects)
      ? parsed.objects.map((o: unknown) => (isRecord(o) && o.package ? o.package : o))
      : [];

  const maxResults = Number.isFinite(limit) && limit > 0 ? limit : Number.POSITIVE_INFINITY;
  const results: NpmSearchResult[] = [];
  const seen = new Set<string>();

  for (const entry of rawEntries) {
    if (results.length >= maxResults) break;
    if (!isRecord(entry)) continue;

    const name = String(entry.name || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const version = cleanNpmVersion(entry.version);
    const description = String(entry.description || '').trim();
    const links: Record<string, unknown> = isRecord(entry.links) ? entry.links : {};
    const homepage = normalizeHttpUrl(links.homepage || entry.homepage) || normalizeHttpUrl(links.npm);
    const repositoryUrl = normalizeRepositoryUrl(links.repository || entry.repository);
    const rawPublisher =
      isRecord(entry.publisher) && entry.publisher.username ? entry.publisher.username : entry.publisher;
    const firstMaintainer: unknown = Array.isArray(entry.maintainers) ? entry.maintainers[0] : '';
    const rawMaintainer =
      isRecord(firstMaintainer) && firstMaintainer.username ? firstMaintainer.username : firstMaintainer;
    const publisher =
      normalizeNpmAuthor(rawPublisher) || normalizeNpmAuthor(entry.author) || normalizeNpmAuthor(rawMaintainer);

    results.push({
      packageManager,
      packageId: name,
      id: name,
      name,
      version,
      shortDescription: description,
      description,
      publisher,
      homepage,
      repositoryUrl,
      tags: normalizeKeywords(entry.keywords),
      source: packageManager,
    });
  }

  return results;
}

/**
 * Normalisiert Details aus `/<pkg>/latest` oder einem vollen npm-Packument (fuer Scoped-Pakete).
 */
export function parseNpmShowJson(
  rawJsonOrObj: unknown,
  fallbackPackageId = '',
  { packageManager = 'npm' }: NpmParserOptions = {}
): NpmShowResult | null {
  const parsed = typeof rawJsonOrObj === 'string' ? extractJsonPayload(rawJsonOrObj) : rawJsonOrObj;
  if (!isPlainObject(parsed)) return null;

  let manifest: Record<string, unknown> = parsed;
  const distTags = parsed['dist-tags'];
  if (!parsed.version && isRecord(distTags) && isRecord(parsed.versions)) {
    const latestTag = String(distTags.latest || '').trim();
    const versionManifest = latestTag && parsed.versions[latestTag] ? parsed.versions[latestTag] : null;
    if (isRecord(versionManifest)) {
      manifest = { ...parsed, ...versionManifest };
    }
  }

  const name = String(manifest.name || parsed.name || fallbackPackageId || '').trim();
  if (!name) return null;

  const latestDistTag = isRecord(distTags) ? distTags.latest : undefined;
  const version = cleanNpmVersion(manifest.version || latestDistTag);
  const description = String(manifest.description || parsed.description || '').trim();
  const shortDescription = description.length <= 200 ? description : `${description.slice(0, 197).trim()}...`;
  const author = normalizeNpmAuthor(manifest.author || parsed.author);
  const npmUser = normalizeNpmAuthor(
    manifest._npmUser || (Array.isArray(manifest.maintainers) ? manifest.maintainers[0] : '')
  );
  const publisher = npmUser || author;
  const { license, licenseUrl } = normalizeNpmLicense(manifest.license || parsed.license);
  const repositoryUrl = normalizeRepositoryUrl(manifest.repository || parsed.repository);
  const npmUrl = `https://www.npmjs.com/package/${name}`;
  const homepage = normalizeHttpUrl(manifest.homepage || parsed.homepage) || repositoryUrl || npmUrl;
  const tags = normalizeKeywords(manifest.keywords || parsed.keywords);

  return {
    name,
    packageManager,
    packageId: name,
    version,
    publisher,
    author,
    shortDescription,
    description,
    homepage,
    repositoryUrl,
    license,
    licenseUrl,
    tags,
    npmUrl,
  };
}

function cleanBunRangeVersion(spec: unknown): string {
  const clean = String(spec || '').trim();
  if (!clean) return '';
  if (/^(?:latest|next|canary|beta|alpha|workspace:|file:|link:|git\+|https?:)/i.test(clean)) return '';
  const extracted = clean.replace(/^[~^=v<> ]+/, '').trim();
  const semver = extracted.match(/^(\d+\.\d+(?:\.\d+)*(?:-[A-Za-z0-9.-]+)?)/);
  return semver ? semver[1] : '';
}

/**
 * Parst `~/.bun/install/global/package.json`.
 */
export function parseBunGlobalPackageJson(rawText: string | null | undefined): NpmPackageItem[] {
  const parsed = extractJsonPayload(rawText);
  if (!isPlainObject(parsed)) return [];

  const combined: Record<string, unknown> = {
    ...(isRecord(parsed.optionalDependencies) ? parsed.optionalDependencies : {}),
    ...(isRecord(parsed.dependencies) ? parsed.dependencies : {}),
  };

  const results: NpmPackageItem[] = [];
  const seen = new Set<string>();

  for (const [pkgName, spec] of Object.entries(combined)) {
    const cleanName = String(pkgName || '').trim();
    if (!cleanName) continue;
    const key = cleanName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    results.push({
      packageManager: 'bun',
      packageId: cleanName,
      id: cleanName,
      name: cleanName,
      version: cleanBunRangeVersion(spec),
      source: 'bun',
    });
  }

  return results;
}

/**
 * Parst die Baum-Ausgabe von `bun pm ls -g`.
 */
export function parseBunPmLsOutput(rawText: string | null | undefined): NpmPackageItem[] {
  const lines = cleanCliLines(String(rawText || '').replace(/^\uFEFF/, ''));
  const results: NpmPackageItem[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Entferne Baum-Praefixe wie ├──, └──, │, +-, `-- sowie optionale Bulletpoints
    const cleaned = trimmed.replace(/^(?:[│├└─|+`\-\\\s]+)+/, '').trim();
    if (!cleaned || /^node_modules\b/i.test(cleaned)) continue;

    const atIdx = cleaned.lastIndexOf('@');
    if (atIdx <= 0) continue;

    const pkgName = cleaned.slice(0, atIdx).trim();
    const rawVer =
      cleaned
        .slice(atIdx + 1)
        .trim()
        .split(/\s+/)[0] || '';
    if (!isValidNpmPackageName(pkgName)) continue;

    const key = pkgName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    results.push({
      packageManager: 'bun',
      packageId: pkgName,
      id: pkgName,
      name: pkgName,
      version: cleanNpmVersion(rawVer),
      source: 'bun',
    });
  }

  return results;
}

/**
 * Fuehrt `~/.bun/install/global/package.json` und `bun pm ls -g` zusammen.
 * Exakte Versionen aus `bun pm ls -g` haben Vorrang vor Range-Specs.
 */
export function mergeBunGlobalPackages(
  pkgJsonEntries: readonly (BunPackageLike | null | undefined)[] | null | undefined = [],
  pmLsEntries: readonly (BunPackageLike | null | undefined)[] | null | undefined = []
): NpmPackageItem[] {
  const merged = new Map<string, NpmPackageItem>();

  for (const entry of pkgJsonEntries || []) {
    const pkgId = String(entry?.packageId || entry?.name || '').trim();
    if (!pkgId) continue;
    merged.set(pkgId.toLowerCase(), {
      packageManager: 'bun',
      packageId: pkgId,
      id: pkgId,
      name: String(entry?.name || pkgId).trim(),
      version: cleanNpmVersion(entry?.version),
      source: 'bun',
    });
  }

  for (const entry of pmLsEntries || []) {
    const pkgId = String(entry?.packageId || entry?.name || '').trim();
    if (!pkgId) continue;
    const key = pkgId.toLowerCase();
    const existing = merged.get(key);
    const exactVer = cleanNpmVersion(entry?.version);
    merged.set(key, {
      packageManager: 'bun',
      packageId: pkgId,
      id: pkgId,
      name: String(entry?.name || existing?.name || pkgId).trim(),
      version: exactVer || existing?.version || '',
      source: 'bun',
    });
  }

  return [...merged.values()];
}

/**
 * Parst `pnpm list -g --depth=0 --json` (Array oder Einzelobjekt).
 */
export function parsePnpmListJson(rawText: string | null | undefined): NpmPackageItem[] {
  const parsed = extractJsonPayload(rawText);
  if (!isRecord(parsed)) return [];

  const blocks: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  const results: NpmPackageItem[] = [];
  const seen = new Set<string>();

  for (const block of blocks) {
    if (!isRecord(block)) continue;
    const deps: Record<string, unknown> = {
      ...(isRecord(block.optionalDependencies) ? block.optionalDependencies : {}),
      ...(isRecord(block.dependencies) ? block.dependencies : {}),
    };

    for (const [pkgName, info] of Object.entries(deps)) {
      const cleanName = String(pkgName || '').trim();
      if (!cleanName) continue;
      const key = cleanName.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      const version = isRecord(info) ? cleanNpmVersion(info.version) : '';
      results.push({
        packageManager: 'pnpm',
        packageId: cleanName,
        id: cleanName,
        name: cleanName,
        version,
        source: 'pnpm',
      });
    }
  }

  return results;
}
