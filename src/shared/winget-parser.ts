import { compareVersions, extractVersion } from './version.ts';

const ANSI_REGEX = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[a-zA-Z]`, 'g');

export interface WingetShowResult {
  name: string;
  packageManager: string;
  packageId: string;
  publisher: string;
  publisherUrl: string;
  author: string;
  moniker: string;
  version: string;
  shortDescription: string;
  description: string;
  homepage: string;
  license: string;
  licenseUrl: string;
  tags: string[];
  installerType: string;
  downloadUrl: string;
  sha256: string;
  releaseNotes: string;
  releaseNotesUrl: string;
  releaseDate: string;
}

export interface WingetShowOptions {
  packageManager?: string;
}

export interface WingetSearchOptions {
  packageManager?: string;
  defaultSource?: string;
  requireDotInId?: boolean;
}

export interface WingetSearchResult {
  packageManager: string;
  packageId: string;
  id: string;
  name: string;
  version: string;
  source: string;
}

export interface WingetUpgradeOptions {
  packageManager?: string;
  defaultSource?: string;
}

export interface WingetUpgradeResult {
  packageManager: string;
  packageId: string;
  id: string;
  name: string;
  installedVersion: string;
  rawInstalledVersion: string;
  installedVersionIsLowerBound: boolean;
  availableVersion: string;
  source: string;
  idTruncated: boolean;
}

export interface WingetListOptions {
  packageManager?: string;
  defaultSource?: string;
  requireDotInId?: boolean;
}

export interface WingetListResult {
  packageManager: string;
  packageId: string;
  id: string;
  name: string;
  version: string;
  rawVersion: string;
  installedVersionIsLowerBound: boolean;
  availableVersion: string;
  source: string;
  idTruncated: boolean;
}

export interface WingetExportPackage {
  packageManager: string;
  packageId: string;
  version: string;
  source: string;
}

export interface WingetMergeOptions {
  packageManager?: string;
  defaultSource?: string;
}

export interface WingetPackageLike {
  packageManager?: string;
  packageId?: string;
  id?: string;
  name?: string;
  version?: string;
  rawVersion?: string;
  availableVersion?: string;
  installedVersionIsLowerBound?: boolean;
  source?: string;
  idTruncated?: boolean;
}

export interface WingetMergedPackage {
  packageManager: string;
  packageId: string;
  id: string;
  name?: string;
  version?: string;
  rawVersion?: string;
  availableVersion?: string;
  installedVersionIsLowerBound?: boolean;
  source: string;
  idTruncated?: boolean;
}

type InstallerSubKey = 'installerType' | 'downloadUrl' | 'sha256' | 'releaseDate';

type ShowMultiLineField = 'shortDescription' | 'description' | 'releaseNotes';

type ShowScalarField =
  | 'name'
  | 'packageId'
  | 'version'
  | 'publisher'
  | 'publisherUrl'
  | 'author'
  | 'moniker'
  | 'homepage'
  | 'license'
  | 'licenseUrl'
  | 'releaseNotesUrl'
  | InstallerSubKey;

type TopLevelMappedKey = ShowScalarField | ShowMultiLineField | 'tags' | '__installerSection';

interface ParsedUpgradeRow {
  name: string;
  packageId: string;
  rawInstalledVersion: string;
  availableVersion: string;
  source: string;
}

interface WingetListColumnMap {
  name: number;
  id: number;
  version: number;
  available: number;
  source: number;
}

interface ParsedListRow {
  name: string;
  packageId: string;
  rawVersion: string;
  availableVersion: string;
  source: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Bereinigt CLI-Ausgaben von ANSI-Steuerzeichen und \r-Spinner-Fragmenten.
 */
export function cleanCliLines(stdout: unknown): string[] {
  if (!stdout || typeof stdout !== 'string') return [];
  return stdout
    .replace(ANSI_REGEX, '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((rawLine) => {
      const lastCr = rawLine.lastIndexOf('\r');
      const cleaned = lastCr !== -1 ? rawLine.slice(lastCr + 1) : rawLine;
      return cleaned.trimEnd();
    });
}

const TOP_LEVEL_KEYS = new Map<string, TopLevelMappedKey>([
  ['name', 'name'],
  ['paket-id', 'packageId'],
  ['package id', 'packageId'],
  ['id', 'packageId'],
  ['version', 'version'],
  ['herausgeber', 'publisher'],
  ['publisher', 'publisher'],
  ['herausgeber-url', 'publisherUrl'],
  ['publisher url', 'publisherUrl'],
  ['autor', 'author'],
  ['author', 'author'],
  ['moniker', 'moniker'],
  ['kurzbeschreibung', 'shortDescription'],
  ['short description', 'shortDescription'],
  ['beschreibung', 'description'],
  ['description', 'description'],
  ['startseite', 'homepage'],
  ['homepage', 'homepage'],
  ['lizenz', 'license'],
  ['license', 'license'],
  ['lizenz-url', 'licenseUrl'],
  ['license url', 'licenseUrl'],
  ['versionshinweise', 'releaseNotes'],
  ['release notes', 'releaseNotes'],
  ['url der versionshinweise', 'releaseNotesUrl'],
  ['versionshinweis-url', 'releaseNotesUrl'],
  ['release notes url', 'releaseNotesUrl'],
  ['markierungen', 'tags'],
  ['schlagworte', 'tags'],
  ['tags', 'tags'],
  ['installationsprogramm', '__installerSection'],
  ['installer', '__installerSection'],
  // Ältere Winget-Versionen geben Installer-Felder teils auf Top-Level aus
  ['installertyp', 'installerType'],
  ['installationsprogrammtyp', 'installerType'],
  ['installer type', 'installerType'],
  ['installer-url', 'downloadUrl'],
  ['installationsprogramm-url', 'downloadUrl'],
  ['installer url', 'downloadUrl'],
  ['download-url', 'downloadUrl'],
  ['download url', 'downloadUrl'],
  ['sha256-installer', 'sha256'],
  ['installer-sha256', 'sha256'],
  ['installer sha256', 'sha256'],
  ['installationsprogramm-sha256', 'sha256'],
  ['installationsprogramm sha256', 'sha256'],
  ['sha256', 'sha256'],
  ['freigabedatum', 'releaseDate'],
  ['release date', 'releaseDate'],
]);

const INSTALLER_SUB_KEYS = new Map<string, InstallerSubKey>([
  ['installertyp', 'installerType'],
  ['installationsprogrammtyp', 'installerType'],
  ['installer type', 'installerType'],
  ['installer-url', 'downloadUrl'],
  ['installationsprogramm-url', 'downloadUrl'],
  ['installer url', 'downloadUrl'],
  ['download-url', 'downloadUrl'],
  ['download url', 'downloadUrl'],
  ['sha256-installer', 'sha256'],
  ['installer-sha256', 'sha256'],
  ['installer sha256', 'sha256'],
  ['installationsprogramm-sha256', 'sha256'],
  ['installationsprogramm sha256', 'sha256'],
  ['sha256', 'sha256'],
  ['freigabedatum', 'releaseDate'],
  ['release date', 'releaseDate'],
]);

function deriveShortDescription(description: string): string {
  if (!description) return '';
  const firstPara = description
    .split(/\n{2,}/)[0]
    .replace(/\s+/g, ' ')
    .trim();
  if (firstPara.length <= 200) return firstPara;
  const sentenceMatch = firstPara.match(/^(.{20,200}?[.!?])(?:\s|$)/);
  if (sentenceMatch) return sentenceMatch[1].trim();
  return `${firstPara.slice(0, 197).trim()}...`;
}

/**
 * Parst die Ausgabe von `winget show` (Deutsch & Englisch, inkl. eingerücktem Installer-Block).
 */
export function parseWingetShowOutput(
  stdout: string | null | undefined,
  fallbackPackageId = '',
  { packageManager = 'winget' }: WingetShowOptions = {}
): WingetShowResult {
  const lines = cleanCliLines(stdout);
  const result: WingetShowResult = {
    name: '',
    packageManager: packageManager || 'winget',
    packageId: fallbackPackageId ? String(fallbackPackageId).trim() : '',
    publisher: '',
    publisherUrl: '',
    author: '',
    moniker: '',
    version: '',
    shortDescription: '',
    description: '',
    homepage: '',
    license: '',
    licenseUrl: '',
    tags: [],
    installerType: '',
    downloadUrl: '',
    sha256: '',
    releaseNotes: '',
    releaseNotesUrl: '',
    releaseDate: '',
  };

  const headerLine = lines.find((l) => /^(?:Gefunden|Found)\s+.+\[[^\]]+\]\s*$/i.test(l.trim()));
  if (headerLine) {
    const headerMatch = headerLine.trim().match(/^(?:Gefunden|Found)\s+(.+?)\s+\[([^\]]+)\]\s*$/i);
    if (headerMatch) {
      if (headerMatch[1]) result.name = headerMatch[1].trim();
      if (headerMatch[2]) result.packageId = headerMatch[2].trim();
    }
  }

  let activeField: Exclude<TopLevelMappedKey, '__installerSection'> | null = null;
  let inInstallerSection = false;
  const multiLines: Record<ShowMultiLineField | 'tags', string[]> = {
    shortDescription: [],
    description: [],
    releaseNotes: [],
    tags: [],
  };

  for (const rawLine of lines) {
    const isIndented = /^\s{2,}\S/.test(rawLine);
    const trimmed = rawLine.trim();

    if (!trimmed) {
      if ((activeField === 'description' || activeField === 'releaseNotes') && multiLines[activeField].length > 0) {
        multiLines[activeField].push('');
      }
      continue;
    }

    if (!isIndented) {
      const kvMatch = trimmed.match(/^([^:]+):(.*)$/);
      if (kvMatch) {
        const normalizedKey = kvMatch[1].trim().toLowerCase();
        const val = kvMatch[2].trim();
        const mapped = TOP_LEVEL_KEYS.get(normalizedKey) || null;

        if (mapped === '__installerSection') {
          inInstallerSection = true;
          activeField = null;
          continue;
        }

        inInstallerSection = false;
        activeField = mapped;

        if (!mapped) continue;

        if (mapped === 'tags') {
          if (val) {
            multiLines.tags.push(
              ...val
                .split(',')
                .map((t) => t.trim())
                .filter(Boolean)
            );
          }
        } else if (mapped === 'shortDescription' || mapped === 'description' || mapped === 'releaseNotes') {
          if (val) multiLines[mapped].push(val);
        } else if (val) {
          result[mapped] = val;
        }
        continue;
      }
    }

    if (inInstallerSection && isIndented) {
      const subMatch = trimmed.match(/^([^:]+):(.*)$/);
      if (subMatch) {
        const subKey = subMatch[1].trim().toLowerCase();
        const subVal = subMatch[2].trim();
        const subMapped = INSTALLER_SUB_KEYS.get(subKey);
        if (subMapped && subVal) {
          result[subMapped] = subVal;
        }
      }
      continue;
    }

    if (activeField && isIndented) {
      if (activeField === 'tags') {
        multiLines.tags.push(
          ...trimmed
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)
        );
      } else if (
        activeField === 'shortDescription' ||
        activeField === 'description' ||
        activeField === 'releaseNotes'
      ) {
        multiLines[activeField].push(trimmed);
      }
    }
  }

  result.shortDescription = multiLines.shortDescription.join(' ').replace(/\s+/g, ' ').trim();
  result.description = multiLines.description
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  result.releaseNotes = multiLines.releaseNotes
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  result.tags = [...new Set(multiLines.tags.filter(Boolean))];

  if (!result.shortDescription && result.description) {
    result.shortDescription = deriveShortDescription(result.description);
  } else if (!result.description && result.shortDescription) {
    result.description = result.shortDescription;
  }

  if (result.version) {
    result.version = extractVersion(result.version) || result.version.trim();
  }
  if (result.sha256) {
    result.sha256 = result.sha256.trim().toLowerCase();
  }
  if (result.installerType) {
    result.installerType = result.installerType.trim().toLowerCase();
  }

  return result;
}

/**
 * Führt eine lokalisierte `winget show`-Ausgabe (z. B. de-DE) mit dem Standard-Fallback zusammen,
 * sodass deutsche Texte erhalten bleiben, aber fehlende Installer-Daten ergänzt werden.
 */
export function mergeWingetShowResults(
  localized: WingetShowResult,
  fallback: WingetShowResult | null | undefined,
  options?: WingetShowOptions
): WingetShowResult;
export function mergeWingetShowResults(
  localized: WingetShowResult | null | undefined,
  fallback: WingetShowResult,
  options?: WingetShowOptions
): WingetShowResult;
export function mergeWingetShowResults(
  localized: Partial<WingetShowResult>,
  fallback: Partial<WingetShowResult>,
  options?: WingetShowOptions
): WingetShowResult;
export function mergeWingetShowResults(
  localized: WingetShowResult | null | undefined,
  fallback: WingetShowResult | null | undefined,
  options?: WingetShowOptions
): WingetShowResult | null;
export function mergeWingetShowResults(
  localized: Partial<WingetShowResult> | null | undefined,
  fallback: Partial<WingetShowResult> | null | undefined,
  options?: WingetShowOptions
): Partial<WingetShowResult> | null;
export function mergeWingetShowResults(
  localized: Partial<WingetShowResult> | null | undefined,
  fallback: Partial<WingetShowResult> | null | undefined,
  { packageManager = 'winget' }: WingetShowOptions = {}
): Partial<WingetShowResult> | null {
  if (!localized) return fallback || null;
  if (!fallback) return localized;

  const merged: WingetShowResult = {
    name: localized.name || fallback.name || '',
    packageManager: localized.packageManager || fallback.packageManager || packageManager || 'winget',
    packageId: localized.packageId || fallback.packageId || '',
    publisher: localized.publisher || fallback.publisher || '',
    publisherUrl: localized.publisherUrl || fallback.publisherUrl || '',
    author: localized.author || fallback.author || '',
    moniker: localized.moniker || fallback.moniker || '',
    version: localized.version || fallback.version || '',
    shortDescription: localized.shortDescription || fallback.shortDescription || '',
    description: localized.description || fallback.description || '',
    homepage: localized.homepage || fallback.homepage || '',
    license: localized.license || fallback.license || '',
    licenseUrl: localized.licenseUrl || fallback.licenseUrl || '',
    tags: localized.tags?.length ? localized.tags : fallback.tags || [],
    installerType: localized.installerType || fallback.installerType || '',
    downloadUrl: localized.downloadUrl || fallback.downloadUrl || '',
    sha256: localized.sha256 || fallback.sha256 || '',
    releaseNotes: localized.releaseNotes || fallback.releaseNotes || '',
    releaseNotesUrl: localized.releaseNotesUrl || fallback.releaseNotesUrl || '',
    releaseDate: localized.releaseDate || fallback.releaseDate || '',
  };

  if (!merged.shortDescription && merged.description) {
    merged.shortDescription = deriveShortDescription(merged.description);
  }
  return merged;
}

function getColumnOffsets(headerLine: string): number[] {
  if (!headerLine) return [];
  return [...headerLine.matchAll(/\S+/g)].map((m) => m.index);
}

function sliceByOffsets(line: string, offsets: readonly number[]): string[] {
  if (!offsets || offsets.length < 2) return [];
  const cells: string[] = [];
  for (let i = 0; i < offsets.length; i++) {
    const start = offsets[i];
    const end = i + 1 < offsets.length ? offsets[i + 1] : line.length;
    cells.push(start < line.length ? line.slice(start, end).trim() : '');
  }
  return cells;
}

const WINGET_ID_SAFE_RE = /^[A-Za-z0-9_][A-Za-z0-9._+-]*$/;

/**
 * Prueft, ob eine vollstaendige (nicht abgeschnittene) Winget-Paket-ID syntaktisch gueltig und sicher ist.
 * Erlaubt valide Winget-ID-Zeichen inkl. `+` (z. B. `Microsoft.VCRedist.2015+.x64`, `Notepad++.Notepad++`),
 * blockiert aber Whitespaces, Steuerzeichen, Shell-Metazeichen und Path-Traversal (`..`).
 */
export function isValidWingetPackageId(id: unknown): boolean {
  if (typeof id !== 'string') return false;
  const trimmed = id.trim();
  if (trimmed.length < 2 || trimmed !== id) return false;
  if (trimmed.startsWith('-') || trimmed.startsWith('<') || trimmed.startsWith('.') || trimmed.endsWith('.')) {
    return false;
  }
  if (trimmed.includes('..')) return false;
  return WINGET_ID_SAFE_RE.test(trimmed);
}

/**
 * Erkennt, ob ein Suchbegriff wie eine vollqualifizierte Winget-Paket-ID aussieht
 * (z. B. `Microsoft.VCRedist.2015+.x64`, `Notepad++.Notepad++`, `7zip.7zip`).
 */
export function looksLikeWingetPackageId(query: unknown): boolean {
  if (typeof query !== 'string') return false;
  const trimmed = query.trim();
  return trimmed.includes('.') && isValidWingetPackageId(trimmed);
}

function isValidPackageId(id: string): boolean {
  if (!id || /\s/.test(id)) return false;
  if (id.startsWith('-') || id.startsWith('<')) return false;
  return id.includes('.') || id.length >= 2;
}

interface WingetSearchColumnMap {
  name: number;
  id: number;
  version: number;
  match: number;
  source: number;
}

function mapWingetSearchHeaderColumns(headerLine: string): { offsets: number[]; colMap: WingetSearchColumnMap } {
  const matches = [...String(headerLine || '').matchAll(/\S+/g)];
  const offsets = matches.map((m) => m.index);
  const colMap: WingetSearchColumnMap = {
    name: 0,
    id: 1,
    version: 2,
    match: -1,
    source: -1,
  };

  for (let i = 0; i < matches.length; i++) {
    const token = matches[i][0].toLowerCase();
    if (token === 'name') colMap.name = i;
    else if (token === 'id') colMap.id = i;
    else if (token === 'version') colMap.version = i;
    else if (token === 'match' || token === 'übereinstimmung' || token === 'uebereinstimmung' || token === 'treffer') {
      colMap.match = i;
    } else if (token === 'quelle' || token === 'source') {
      colMap.source = i;
    }
  }

  return { offsets, colMap };
}

function isSearchTokenVersionLike(token: string): boolean {
  if (!token) return false;
  if (/^(?:unbekannt|unknown)$/i.test(token)) return true;
  return /^v?\d+(?:[._+-][0-9A-Za-z._+-]+)*$/i.test(token);
}

function parseSearchLineFallback(
  trimmed: string,
  colMap: WingetSearchColumnMap,
  requireDotInId: boolean
): { name: string; packageId: string; version: string; source: string } | null {
  const cols = trimmed.split(/\s{2,}/);
  if (cols.length >= 2) {
    const name = (cols[colMap.name] || cols[0] || '').trim();
    const packageId = (cols[colMap.id] || cols[1] || '').trim();
    if (isValidWingetPackageId(packageId) && (!requireDotInId || packageId.includes('.'))) {
      const version = (cols[colMap.version] || cols[2] || '').trim();
      let source = '';
      if (colMap.source !== -1 && cols[colMap.source]) {
        source = cols[colMap.source].trim();
      } else if (colMap.match === -1 && cols[3] && /^(?:winget|msstore)$/i.test(cols[3].trim())) {
        source = cols[3].trim();
      }
      return { name, packageId, version, source };
    }
  }

  // Einzel-Leerzeichen-Fallback (z. B. langer Anzeigename beruehrt ID-Spalte)
  const tokens = trimmed.split(/\s+/);
  if (tokens.length < 3) return null;

  let end = tokens.length;
  let source = '';
  if (/^(?:winget|msstore)$/i.test(tokens[end - 1])) {
    source = tokens[--end];
  }

  // Optionales Match-Spalten-Suffix (z. B. "Tag: vcredist" oder "Moniker: vcredist") abtrennen
  for (let idx = end - 1; idx >= 2; idx--) {
    if (/^(?:tag|moniker|command|befehl|produktcode|productcode):$/i.test(tokens[idx])) {
      end = idx;
      break;
    }
  }

  if (end < 3) return null;

  // Von rechts nach dem Paar (packageId, version) suchen
  for (let vIdx = end - 1; vIdx >= 2; vIdx--) {
    const verTok = tokens[vIdx];
    const idTok = tokens[vIdx - 1];
    if (!isSearchTokenVersionLike(verTok)) continue;
    if (!isValidWingetPackageId(idTok)) continue;
    if (requireDotInId && !idTok.includes('.')) continue;
    const name = tokens
      .slice(0, vIdx - 1)
      .join(' ')
      .trim();
    if (!name) continue;
    return { name, packageId: idTok, version: verTok, source };
  }

  return null;
}

/**
 * Parst die Ausgabe von `winget search`.
 */
export function parseWingetSearchOutput(
  stdout: string | null | undefined,
  limit = 25,
  { packageManager = 'winget', defaultSource = 'winget', requireDotInId = true }: WingetSearchOptions = {}
): WingetSearchResult[] {
  const lines = cleanCliLines(stdout).filter((l) => l.trim().length > 0);
  const sepIdx = lines.findIndex((l) => /^-{5,}/.test(l.trim()));
  if (sepIdx === -1) return [];

  const headerLine = sepIdx > 0 ? lines[sepIdx - 1] : '';
  const { offsets, colMap } = mapWingetSearchHeaderColumns(headerLine);
  const maxResults = Number.isFinite(limit) && limit > 0 ? limit : Number.POSITIVE_INFINITY;
  const results: WingetSearchResult[] = [];
  const seenIds = new Set<string>();

  for (let i = sepIdx + 1; i < lines.length && results.length < maxResults; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || /^</.test(trimmed)) continue;

    let name = '';
    let packageId = '';
    let version = '';
    let source = '';

    if (offsets.length >= 3) {
      const cells = sliceByOffsets(line, offsets);
      name = cells[colMap.name] || '';
      packageId = cells[colMap.id] || '';
      version = cells[colMap.version] || '';
      if (colMap.source !== -1) {
        source = cells[colMap.source] || '';
      } else if (colMap.match === -1 && cells[3] && /^(?:winget|msstore)$/i.test(cells[3])) {
        source = cells[3];
      }
    }

    const offsetParsedValid =
      isValidWingetPackageId(packageId) &&
      (!requireDotInId || packageId.includes('.')) &&
      (!version || !/\s/.test(version));

    if (!offsetParsedValid) {
      const fb = parseSearchLineFallback(trimmed, colMap, requireDotInId);
      if (fb) {
        name = fb.name;
        packageId = fb.packageId;
        version = fb.version;
        source = fb.source;
      }
    }

    if (isTableHeaderRow(name, packageId)) continue;
    if (!isValidWingetPackageId(packageId)) continue;
    if (requireDotInId && !packageId.includes('.')) continue;

    const dedupeKey = packageId.toLowerCase();
    if (seenIds.has(dedupeKey)) continue;
    seenIds.add(dedupeKey);

    results.push({
      packageManager: packageManager || 'winget',
      packageId,
      id: packageId,
      name: name.trim(),
      version: version.trim(),
      source: source.trim() || defaultSource || 'winget',
    });
  }

  return results;
}

function isUpgradeFooterLine(trimmed: string): boolean {
  return (
    /^\d+\s+(?:Aktualisierung|upgrade)/i.test(trimmed) ||
    /^(?:Mindestens|At least)\s+\d+/i.test(trimmed) ||
    /^Die folgenden Pakete/i.test(trimmed) ||
    /^The following packages/i.test(trimmed)
  );
}

function normalizeUpgradeVersion(raw: string): string {
  if (!raw) return '';
  return raw.replace(/^[<>]\s*/, '').trim();
}

function parseUpgradeLineFallback(trimmed: string): ParsedUpgradeRow | null {
  const tokens = trimmed.split(/\s+/);
  if (tokens.length < 4) return null;

  let end = tokens.length;
  let source = '';

  const last = tokens[end - 1];
  if (/^(?:winget|msstore)$/i.test(last)) {
    source = last;
    end--;
  }

  if (end < 3) return null;
  const availableVersion = tokens[--end];

  let rawInstalledVersion = tokens[--end];
  if (end > 1 && (tokens[end - 1] === '<' || tokens[end - 1] === '>')) {
    rawInstalledVersion = `${tokens[--end]} ${rawInstalledVersion}`;
  }

  if (end < 2) return null;
  const packageId = tokens[--end];
  const name = tokens.slice(0, end).join(' ');

  return { name, packageId, rawInstalledVersion, availableVersion, source };
}

function isTableHeaderRow(name: string, packageId: string): boolean {
  return (
    /^name$/i.test(String(name || '').trim()) && /^(?:id|paket-id|package\s*id)$/i.test(String(packageId || '').trim())
  );
}

function isListFooterLine(trimmed: string): boolean {
  return (
    isUpgradeFooterLine(trimmed) ||
    /^\d+\s+(?:Paket|package)/i.test(trimmed) ||
    /^(?:Keine|No)\s+(?:installierten|installed)/i.test(trimmed)
  );
}

function mapWingetListHeaderColumns(headerLine: string): { offsets: number[]; colMap: WingetListColumnMap } {
  const matches = [...String(headerLine || '').matchAll(/\S+/g)];
  const offsets = matches.map((m) => m.index);
  const colMap: WingetListColumnMap = {
    name: 0,
    id: 1,
    version: 2,
    available: -1,
    source: -1,
  };

  for (let i = 0; i < matches.length; i++) {
    const token = matches[i][0].toLowerCase();
    if (token === 'name') colMap.name = i;
    else if (token === 'id') colMap.id = i;
    else if (token === 'version') colMap.version = i;
    else if (token === 'verfügbar' || token === 'verfuegbar' || token === 'available') colMap.available = i;
    else if (token === 'quelle' || token === 'source') colMap.source = i;
  }

  return { offsets, colMap };
}

function parseListLineFallback(
  trimmed: string,
  colMap: WingetListColumnMap,
  defaultSource: string
): ParsedListRow | null {
  const cols = trimmed.split(/\s{2,}/);
  if (cols.length >= 3) {
    const name = (cols[colMap.name] || cols[0] || '').trim();
    const packageId = (cols[colMap.id] || cols[1] || '').trim();
    if (isValidPackageId(packageId)) {
      const rawVersion = (cols[colMap.version] || cols[2] || '').trim();
      let availableVersion = '';
      let source = '';

      if (colMap.available !== -1 && colMap.source !== -1) {
        if (cols.length >= 5) {
          availableVersion = (cols[colMap.available] || '').trim();
          source = (cols[colMap.source] || '').trim();
        } else if (cols.length === 4) {
          const fourth = (cols[3] || '').trim();
          if (/^(?:winget|msstore)$/i.test(fourth)) {
            source = fourth;
          } else {
            availableVersion = fourth;
          }
        }
      } else if (colMap.available !== -1) {
        availableVersion = (cols[colMap.available] || '').trim();
      } else if (colMap.source !== -1) {
        source = (cols[colMap.source] || '').trim();
      }

      return { name, packageId, rawVersion, availableVersion, source: source || defaultSource };
    }
  }

  const tokens = trimmed.split(/\s+/);
  if (tokens.length < 3) return null;

  let end = tokens.length;
  let source = '';
  const last = tokens[end - 1];
  if (colMap.source !== -1 && /^(?:winget|msstore)$/i.test(last)) {
    source = last;
    end--;
  }

  if (end < 3) return null;
  let availableVersion = '';
  let rawVersion = tokens[--end];
  if (end > 1 && (tokens[end - 1] === '<' || tokens[end - 1] === '>')) {
    rawVersion = `${tokens[--end]} ${rawVersion}`;
  } else if (
    colMap.available !== -1 &&
    end >= 3 &&
    /^\d+(?:\.\d+)*[a-z]?$/i.test(rawVersion) &&
    (/^[\d.<>a-z-]+$/i.test(tokens[end - 1]) || /^(?:unbekannt|unknown)$/i.test(tokens[end - 1]))
  ) {
    availableVersion = rawVersion;
    rawVersion = tokens[--end];
    if (end > 1 && (tokens[end - 1] === '<' || tokens[end - 1] === '>')) {
      rawVersion = `${tokens[--end]} ${rawVersion}`;
    }
  }

  if (end < 2) return null;
  const packageId = tokens[--end];
  const name = tokens.slice(0, end).join(' ');
  return { name, packageId, rawVersion, availableVersion, source: source || defaultSource };
}

/**
 * Parst die Ausgabe von `winget upgrade` (inkl. abgeschnittener `...`-IDs, `< Version`-Angaben und Multi-Tabellen).
 */
export function parseWingetUpgradeOutput(
  stdout: string | null | undefined,
  { packageManager = 'winget', defaultSource = 'winget' }: WingetUpgradeOptions = {}
): WingetUpgradeResult[] {
  const lines = cleanCliLines(stdout).filter((l) => l.trim().length > 0);
  const sepIdx = lines.findIndex((l) => /^-{5,}/.test(l.trim()));
  if (sepIdx === -1) return [];

  let headerLine = sepIdx > 0 ? lines[sepIdx - 1] : '';
  let offsets = getColumnOffsets(headerLine);
  const results: WingetUpgradeResult[] = [];

  for (let i = sepIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (/^-{5,}/.test(trimmed)) {
      headerLine = i > 0 ? lines[i - 1] : '';
      offsets = getColumnOffsets(headerLine);
      continue;
    }
    if (i + 1 < lines.length && /^-{5,}/.test(lines[i + 1].trim())) {
      continue;
    }
    if (isUpgradeFooterLine(trimmed)) continue;

    let name = '';
    let packageId = '';
    let rawInstalledVersion = '';
    let availableVersion = '';
    let source = '';

    if (offsets.length >= 4) {
      const cells = sliceByOffsets(line, offsets);
      name = cells[0] || '';
      packageId = cells[1] || '';
      rawInstalledVersion = cells[2] || '';
      availableVersion = cells[3] || '';
      source = cells[4] || '';
    }

    const offsetParsedLooksBroken =
      !isValidPackageId(packageId) ||
      !availableVersion ||
      /\s/.test(availableVersion) ||
      (rawInstalledVersion && /\s/.test(normalizeUpgradeVersion(rawInstalledVersion)));

    if (offsetParsedLooksBroken) {
      const fb = parseUpgradeLineFallback(trimmed);
      if (fb) {
        name = fb.name;
        packageId = fb.packageId;
        rawInstalledVersion = fb.rawInstalledVersion;
        availableVersion = fb.availableVersion;
        source = fb.source;
      }
    }

    if (isTableHeaderRow(name, packageId)) continue;
    if (!isValidPackageId(packageId) || !availableVersion) continue;

    const idTruncated = packageId.endsWith('…') || packageId.endsWith('...');
    const installedVersionIsLowerBound = /^\s*</.test(rawInstalledVersion);

    results.push({
      packageManager: packageManager || 'winget',
      packageId,
      id: packageId,
      name: name.trim(),
      installedVersion: normalizeUpgradeVersion(rawInstalledVersion),
      rawInstalledVersion: rawInstalledVersion.trim(),
      installedVersionIsLowerBound,
      availableVersion: availableVersion.trim(),
      source: source.trim() || defaultSource || 'winget',
      idTruncated,
    });
  }

  return results;
}

/**
 * Parst die Tabellenausgabe von `winget list` (3, 4 oder 5 Spalten sowie Multi-Tabellen).
 */
export function parseWingetListOutput(
  stdout: string | null | undefined,
  { packageManager = 'winget', defaultSource = 'winget', requireDotInId = false }: WingetListOptions = {}
): WingetListResult[] {
  const lines = cleanCliLines(stdout).filter((l) => l.trim().length > 0);
  const sepIdx = lines.findIndex((l) => /^-{5,}/.test(l.trim()));
  if (sepIdx === -1) return [];

  let headerLine = sepIdx > 0 ? lines[sepIdx - 1] : '';
  let { offsets, colMap } = mapWingetListHeaderColumns(headerLine);
  const results: WingetListResult[] = [];
  const seenIds = new Set<string>();

  for (let i = sepIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (/^-{5,}/.test(trimmed)) {
      headerLine = i > 0 ? lines[i - 1] : '';
      ({ offsets, colMap } = mapWingetListHeaderColumns(headerLine));
      continue;
    }
    if (i + 1 < lines.length && /^-{5,}/.test(lines[i + 1].trim())) {
      continue;
    }
    if (isListFooterLine(trimmed)) continue;

    let name = '';
    let packageId = '';
    let rawVersion = '';
    let availableVersion = '';
    let source = '';

    if (offsets.length >= 3) {
      const cells = sliceByOffsets(line, offsets);
      name = cells[colMap.name] || '';
      packageId = cells[colMap.id] || '';
      rawVersion = cells[colMap.version] || '';
      availableVersion = colMap.available !== -1 ? cells[colMap.available] || '' : '';
      source = colMap.source !== -1 ? cells[colMap.source] || '' : '';
    }

    const offsetParsedLooksBroken =
      !isValidPackageId(packageId) ||
      !rawVersion ||
      /\s/.test(normalizeUpgradeVersion(rawVersion)) ||
      (availableVersion && /\s/.test(availableVersion));

    if (offsetParsedLooksBroken) {
      const fb = parseListLineFallback(trimmed, colMap, defaultSource);
      if (fb) {
        name = fb.name;
        packageId = fb.packageId;
        rawVersion = fb.rawVersion;
        availableVersion = fb.availableVersion;
        source = fb.source;
      }
    }

    if (isTableHeaderRow(name, packageId)) continue;
    if (!isValidPackageId(packageId)) continue;
    if (requireDotInId && !packageId.includes('.')) continue;

    const key = packageId.toLowerCase();
    if (seenIds.has(key)) continue;
    seenIds.add(key);

    const idTruncated = packageId.endsWith('…') || packageId.endsWith('...');
    const installedVersionIsLowerBound = /^\s*</.test(rawVersion);

    results.push({
      packageManager: packageManager || 'winget',
      packageId,
      id: packageId,
      name: name.trim(),
      version: normalizeUpgradeVersion(rawVersion),
      rawVersion: rawVersion.trim(),
      installedVersionIsLowerBound,
      availableVersion: availableVersion.trim(),
      source: source.trim() || defaultSource || 'winget',
      idTruncated,
    });
  }

  return results;
}

/**
 * Ergaenzt `winget export`-Eintraege (volle IDs, ohne Name) mit lesbaren Namen und optionalen
 * Update-Spalten aus `winget list` (inkl. Aufloesung abgeschnittener `...`-IDs).
 */
export function mergeWingetExportWithList(
  exportPackages: readonly WingetPackageLike[] | null | undefined = [],
  listPackages: readonly WingetPackageLike[] | null | undefined = [],
  { packageManager = 'winget', defaultSource = 'winget' }: WingetMergeOptions = {}
): WingetMergedPackage[] {
  const listByExactId = new Map<string, WingetPackageLike>();
  const truncatedList: WingetPackageLike[] = [];

  for (const item of listPackages || []) {
    const pid = String(item?.packageId || item?.id || '').trim();
    if (!pid) continue;
    if (item.idTruncated || pid.endsWith('…') || pid.endsWith('...')) {
      truncatedList.push(item);
    } else {
      listByExactId.set(pid.toLowerCase(), item);
    }
  }

  const matchedListKeys = new Set<string>();
  const merged: WingetMergedPackage[] = [];

  for (const exp of exportPackages || []) {
    const pid = String(exp?.packageId || exp?.id || '').trim();
    if (!pid) continue;
    const key = pid.toLowerCase();

    let match = listByExactId.get(key) || null;
    if (match) {
      matchedListKeys.add(key);
    } else {
      match =
        truncatedList.find((t) => {
          const prefix = String(t.packageId || '')
            .replace(/(?:…|\.\.\.)$/, '')
            .toLowerCase();
          return prefix.length >= 4 && key.startsWith(prefix);
        }) || null;
    }

    const version = String(exp?.version || '').trim() || String(match?.version || '').trim();
    merged.push({
      ...exp,
      packageManager: exp?.packageManager || packageManager || 'winget',
      packageId: pid,
      id: pid,
      name: String(match?.name || exp?.name || '').trim(),
      version,
      availableVersion: String(match?.availableVersion || exp?.availableVersion || '').trim(),
      installedVersionIsLowerBound: Boolean(match?.installedVersionIsLowerBound || exp?.installedVersionIsLowerBound),
      source: String(exp?.source || match?.source || defaultSource || 'winget').trim(),
    });
  }

  const seenMerged = new Set(merged.map((m) => String(m.packageId || '').toLowerCase()));
  for (const item of listPackages || []) {
    const pid = String(item?.packageId || item?.id || '').trim();
    if (!pid || item.idTruncated || pid.endsWith('…') || pid.endsWith('...')) continue;
    const key = pid.toLowerCase();
    if (matchedListKeys.has(key) || seenMerged.has(key)) continue;
    seenMerged.add(key);
    merged.push({
      ...item,
      packageManager: item?.packageManager || packageManager || 'winget',
      packageId: pid,
      id: pid,
      source: String(item?.source || defaultSource || 'winget').trim(),
    });
  }

  return merged;
}

/**
 * Parst die JSON-Ausgabe von `winget export -o <file> --include-versions`.
 */
export function parseWingetExportJson(rawText: unknown): WingetExportPackage[] {
  if (!rawText || typeof rawText !== 'string') return [];
  const cleaned = rawText.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return [];

  const parsed: unknown = JSON.parse(cleaned);
  const sources = isRecord(parsed) && Array.isArray(parsed.Sources) ? parsed.Sources : [];
  const byId = new Map<string, WingetExportPackage>();

  for (const src of sources) {
    const sourceDetails = isRecord(src) && isRecord(src.SourceDetails) ? src.SourceDetails : null;
    const rawSourceName = sourceDetails?.Name;
    const sourceName = rawSourceName ? String(rawSourceName) : 'winget';
    const pkgs = isRecord(src) && Array.isArray(src.Packages) ? src.Packages : [];
    for (const pkg of pkgs) {
      if (!isRecord(pkg)) continue;
      const packageId = String(pkg.PackageIdentifier || '').trim();
      if (!packageId) continue;
      const key = packageId.toLowerCase();
      if (!byId.has(key)) {
        byId.set(key, {
          packageManager: 'winget',
          packageId,
          version: pkg.Version ? String(pkg.Version).trim() : '',
          source: sourceName,
        });
      }
    }
  }

  return [...byId.values()];
}

function compareSemverDesc(a: string, b: string): number {
  const cmp = compareVersions(b, a, 0);
  if (cmp !== 0) return cmp;
  return String(b || '').localeCompare(String(a || ''), 'en', { numeric: true, sensitivity: 'base' });
}

/**
 * Parst die Ausgabe von `winget show --id <id> --exact --versions` und sortiert absteigend nach SemVer.
 */
export function parseWingetVersionsOutput(stdout: string | null | undefined): string[] {
  const lines = cleanCliLines(stdout);
  if (lines.length === 0) return [];

  let sepIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^-{3,}$/.test(lines[i])) {
      sepIdx = i;
      break;
    }
  }

  const startIdx = sepIdx !== -1 ? sepIdx + 1 : 0;
  const seen = new Set<string>();
  const versions: string[] = [];

  for (let i = startIdx; i < lines.length; i++) {
    const rawLine = String(lines[i] || '').trim();
    if (!rawLine || /^-{3,}$/.test(rawLine)) continue;
    const token = rawLine.split(/\s+/)[0] || '';
    if (!/^v?\d+[a-z]?(?:[._+-][0-9A-Za-z._-]+)*$/i.test(token)) continue;
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    versions.push(token);
  }

  versions.sort(compareSemverDesc);
  return versions;
}
