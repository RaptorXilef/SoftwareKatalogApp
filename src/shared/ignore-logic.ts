import { compareVersions } from './version.ts';

export const IGNORE_EXPORT_FORMAT = 'software-katalog-ignored-updates';
const IGNORE_EXPORT_VERSION = 1;

export type IgnoreScope = 'user' | 'admin';
type IgnoreMode = 'version' | 'all';
type IgnoreMergeMode = 'merge' | 'replace';

export interface IgnorePackageLike {
  id?: string | null;
  name?: string | null;
  packageManager?: string | null;
  packageId?: string | null;
  wingetId?: string | null;
  archiveItemId?: string | null;
  inArchive?: boolean | null;
  packageKey?: string | null;
}

export interface IgnoreEntry {
  id: string;
  packageKey: string;
  name: string;
  packageManager: string;
  packageId: string;
  mode: IgnoreMode;
  ignoredVersion: string;
  createdAt: number;
  scope: IgnoreScope;
}

export type IgnoreEntryDraft = Omit<IgnoreEntry, 'id'>;

export interface IgnoreRuleLike {
  id?: string | null;
  packageKey?: string | null;
  name?: string | null;
  packageManager?: string | null;
  packageId?: string | null;
  mode?: string | null;
  ignoredVersion?: string | null;
  createdAt?: number | null;
  scope?: string | null;
}

export interface NormalizeIgnoreEntryOptions {
  now?: number;
  fallbackId?: string;
  defaultScope?: IgnoreScope;
}

export interface BuildIgnoreEntryOptions {
  mode?: IgnoreMode;
  ignoredVersion?: string;
  now?: number;
  scope?: IgnoreScope;
}

export interface UpsertIgnoreOptions {
  now?: number;
  generateId?: () => string;
  defaultScope?: IgnoreScope;
}

export type UpsertIgnoredUpdateResult =
  | { success: true; entry: IgnoreEntry; entries: IgnoreEntry[] }
  | { success: false; error: string; entries: IgnoreEntry[] };

export interface RemoveIgnoredUpdateResult<T extends IgnoreRuleLike = IgnoreEntry> {
  removed: boolean;
  entries: T[];
}

export interface IgnoredUpdatesExportPayload {
  format: typeof IGNORE_EXPORT_FORMAT;
  version: number;
  exportedAt: string;
  entries: IgnoreEntry[];
}

export type ValidateImportIgnoredUpdatesResult =
  | { valid: true; entries: IgnoreEntry[] }
  | { valid: false; error: string };

export interface MergeIgnoredUpdatesOptions {
  mode?: IgnoreMergeMode;
  now?: number;
  generateId?: () => string;
  defaultScope?: IgnoreScope;
}

export interface MergeIgnoredUpdatesResult {
  entries: IgnoreEntry[];
  added: number;
  updated: number;
  skipped: number;
  total: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Normalisiert den Geltungsbereich eines Ignorier-Eintrags auf 'user' oder 'admin'.
 */
export function normalizeIgnoreScope(scope: unknown): IgnoreScope {
  return String(scope || '')
    .trim()
    .toLowerCase() === 'admin'
    ? 'admin'
    : 'user';
}

/**
 * Normalisiert den Ignorier-Modus auf 'version' oder 'all'.
 */
function normalizeIgnoreMode(mode: unknown): IgnoreMode {
  return String(mode || '')
    .trim()
    .toLowerCase() === 'all'
    ? 'all'
    : 'version';
}

/**
 * Normalisiert eine Versionsnummer fuer Vergleiche (entfernt fuehrendes 'v' vor Ziffern).
 */
function normalizeIgnoreVersion(version: unknown): string {
  return String(version || '')
    .trim()
    .replace(/^v(?=\d)/i, '');
}

/**
 * Ermittelt den eindeutigen Paket-Schluessel eines Katalog- oder PC-Pakets.
 */
export function getIgnorePackageKey(item: IgnorePackageLike | null | undefined): string {
  if (!item || typeof item !== 'object') return '';
  const pm = String(item.packageManager || (item.wingetId ? 'winget' : ''))
    .trim()
    .toLowerCase();
  const pid = String(item.packageId || item.wingetId || '')
    .trim()
    .toLowerCase();
  if (pm && pid) return `${pm}:${pid}`;

  const archiveRef = String(item.archiveItemId || (item.inArchive && item.id ? item.id : ''))
    .trim()
    .toLowerCase();
  if (archiveRef) return `archive:${archiveRef}`;

  const directId = String(item.id || '')
    .trim()
    .toLowerCase();
  return directId || '';
}

/**
 * Liefert alle fuer ein Paket zutreffenden Schluessel fuer den Abgleich mit Ignorier-Regeln.
 */
function getIgnoreMatchKeys(item: IgnorePackageLike | null | undefined): Set<string> {
  const keys = new Set<string>();
  if (!item || typeof item !== 'object') return keys;

  const pm = String(item.packageManager || (item.wingetId ? 'winget' : ''))
    .trim()
    .toLowerCase();
  const pid = String(item.packageId || item.wingetId || '')
    .trim()
    .toLowerCase();
  if (pm && pid) keys.add(`${pm}:${pid}`);

  const archiveRef = String(item.archiveItemId || (item.inArchive && item.id ? item.id : ''))
    .trim()
    .toLowerCase();
  if (archiveRef) keys.add(`archive:${archiveRef}`);

  const directId = String(item.id || '')
    .trim()
    .toLowerCase();
  if (directId) keys.add(directId);

  const pkgKey = String(item.packageKey || '')
    .trim()
    .toLowerCase();
  if (pkgKey) keys.add(pkgKey);

  return keys;
}

/**
 * Normalisiert einen einzelnen Ignorier-Eintrag gemaess Schema.
 */
export function normalizeIgnoreEntry(
  raw: unknown,
  { now = Date.now(), fallbackId = '', defaultScope = 'user' }: NormalizeIgnoreEntryOptions = {}
): IgnoreEntry | null {
  if (!isRecord(raw)) return null;
  const src = raw;

  const packageManager = String(src.packageManager || '')
    .trim()
    .toLowerCase();
  const packageId = String(src.packageId || '').trim();
  const rawKey = String(src.packageKey || '')
    .trim()
    .toLowerCase();
  const packageKey = rawKey || (packageManager && packageId ? `${packageManager}:${packageId.toLowerCase()}` : '');
  if (!packageKey) return null;

  const mode: IgnoreMode = src.mode === 'all' ? 'all' : 'version';
  const ignoredVersion = normalizeIgnoreVersion(src.ignoredVersion || '');
  if (mode === 'version' && !ignoredVersion) return null;

  const id = String(src.id || fallbackId || packageKey).trim();
  const name = String(src.name || packageId || packageKey).trim();
  const createdRaw = Number(src.createdAt);
  const createdAt = Number.isFinite(createdRaw) && createdRaw > 0 ? createdRaw : now;
  const scope = normalizeIgnoreScope(src.scope !== undefined ? src.scope : defaultScope);

  return {
    id,
    packageKey,
    name,
    packageManager,
    packageId,
    mode,
    ignoredVersion,
    createdAt,
    scope,
  };
}

/**
 * Erstellt einen Ignorier-Eintrag aus einem Paket-Objekt.
 */
export function buildIgnoreEntryFromPackage(
  item: IgnorePackageLike | null | undefined,
  { mode = 'version', ignoredVersion = '', now = Date.now(), scope = 'user' }: BuildIgnoreEntryOptions = {}
): IgnoreEntryDraft {
  const packageManager = String(item?.packageManager || (item?.wingetId ? 'winget' : item?.inArchive ? 'archive' : ''))
    .trim()
    .toLowerCase();
  const packageId = String(
    item?.packageId || item?.wingetId || (item?.inArchive ? item?.archiveItemId || item?.id : '') || ''
  ).trim();
  const packageKey = getIgnorePackageKey(item);
  const resolvedMode = normalizeIgnoreMode(mode);

  return {
    packageKey,
    name: String(item?.name || packageId || packageKey).trim(),
    packageManager,
    packageId,
    mode: resolvedMode,
    ignoredVersion: normalizeIgnoreVersion(ignoredVersion),
    createdAt: now,
    scope: normalizeIgnoreScope(scope),
  };
}

/**
 * Fuehrt globale Admin-Regeln (`data/ignored-updates.json`) und nutzerspezifische Regeln
 * (`%APPDATA%\SoftwareKatalog\ignored-updates.json`) zusammen. Admin-Regeln stehen zuerst
 * und haben Vorrang bei identischem Paket.
 */
export function mergeScopedIgnoredUpdates(
  adminEntries: readonly unknown[] = [],
  userEntries: readonly unknown[] = []
): IgnoreEntry[] {
  const normalizedAdmin = (Array.isArray(adminEntries) ? adminEntries : [])
    .map((e) => normalizeIgnoreEntry(isRecord(e) ? { ...e, scope: 'admin' } : e, { defaultScope: 'admin' }))
    .filter((e): e is IgnoreEntry => e !== null);
  const normalizedUser = (Array.isArray(userEntries) ? userEntries : [])
    .map((e) => normalizeIgnoreEntry(isRecord(e) ? { ...e, scope: 'user' } : e, { defaultScope: 'user' }))
    .filter((e): e is IgnoreEntry => e !== null);

  return [...normalizedAdmin, ...normalizedUser];
}

/**
 * Prueft, ob zwei Versionen exakt gleichwertig sind.
 * Numerische Versionen werden ohne Stellenlimit verglichen (z. B. 2.0 == 2.0.0, aber 2.0.1 != 2.0.0).
 */
export function versionsMatchExact(targetVersion: unknown, ignoredVersion: unknown): boolean {
  const t = normalizeIgnoreVersion(targetVersion);
  const ig = normalizeIgnoreVersion(ignoredVersion);
  if (!t || !ig) return false;
  if (t.toLowerCase() === ig.toLowerCase()) return true;

  if (/^\d+(?:\.\d+)*$/.test(t) && /^\d+(?:\.\d+)*$/.test(ig)) {
    return compareVersions(t, ig, 0) === 0;
  }

  return false;
}

/**
 * Findet das zugehoerige Paket aus der Paketliste fuer einen Eintrag der Ignorierliste.
 */
export function findMatchingPackageForIgnoreEntry<T extends IgnorePackageLike>(
  entry: IgnoreRuleLike | null | undefined,
  packages: readonly T[] = []
): T | null {
  if (!entry || typeof entry !== 'object' || !Array.isArray(packages) || packages.length === 0) {
    return null;
  }

  const ruleKeys = new Set<string>();
  const rk = String(entry.packageKey || '')
    .trim()
    .toLowerCase();
  if (rk) ruleKeys.add(rk);

  const rpm = String(entry.packageManager || '')
    .trim()
    .toLowerCase();
  const rpid = String(entry.packageId || '')
    .trim()
    .toLowerCase();
  if (rpm && rpid) ruleKeys.add(`${rpm}:${rpid}`);
  if (rpid && rpm === 'archive') ruleKeys.add(`archive:${rpid}`);

  if (ruleKeys.size === 0) return null;

  for (const pkg of packages) {
    if (!pkg || typeof pkg !== 'object') continue;
    const pkgKeys = getIgnoreMatchKeys(pkg);
    for (const key of ruleKeys) {
      if (pkgKeys.has(key)) {
        return pkg;
      }
    }
  }
  return null;
}

/**
 * Findet eine passende Ignorier-Regel fuer das Paket und die angebotene Zielversion.
 */
export function findMatchingIgnoreRule<T extends IgnoreRuleLike = IgnoreEntry>(
  item: IgnorePackageLike | null | undefined,
  targetVersion: unknown,
  ignoreList: readonly T[] = []
): T | null {
  if (!item || !Array.isArray(ignoreList) || ignoreList.length === 0) return null;
  const itemKeys = getIgnoreMatchKeys(item);
  if (itemKeys.size === 0) return null;

  for (const rule of ignoreList) {
    if (!rule || typeof rule !== 'object') continue;
    const ruleKeys: string[] = [];
    const rk = String(rule.packageKey || '')
      .trim()
      .toLowerCase();
    if (rk) ruleKeys.push(rk);

    const rpm = String(rule.packageManager || '')
      .trim()
      .toLowerCase();
    const rpid = String(rule.packageId || '')
      .trim()
      .toLowerCase();
    if (rpm && rpid) ruleKeys.push(`${rpm}:${rpid}`);

    if (!ruleKeys.some((k) => itemKeys.has(k))) continue;

    if (rule.mode === 'all') return rule;
    if (rule.mode === 'version' && versionsMatchExact(targetVersion, rule.ignoredVersion)) {
      return rule;
    }
  }

  return null;
}

/**
 * Gibt true zurueck, wenn das Update durch eine Regel in der Ignorierliste unterdrueckt wird.
 */
export function isUpdateIgnored(
  item: IgnorePackageLike | null | undefined,
  targetVersion: unknown,
  ignoreList: readonly IgnoreRuleLike[] = []
): boolean {
  return Boolean(findMatchingIgnoreRule(item, targetVersion, ignoreList));
}

function defaultGenerateId(): string {
  return String(globalThis.crypto.randomUUID());
}

/**
 * Fuegt einen Ignorier-Eintrag hinzu oder aktualisiert eine bestehende Regel fuer dasselbe packageKey.
 */
export function upsertIgnoredUpdate(
  entries: readonly unknown[] = [],
  entryInput?: unknown,
  { now = Date.now(), generateId = defaultGenerateId, defaultScope = 'user' }: UpsertIgnoreOptions = {}
): UpsertIgnoredUpdateResult {
  const list = Array.isArray(entries)
    ? entries.map((e) => normalizeIgnoreEntry(e, { now, defaultScope })).filter((e): e is IgnoreEntry => e !== null)
    : [];
  const normalized = normalizeIgnoreEntry(entryInput, { now, fallbackId: generateId(), defaultScope });
  if (!normalized) {
    return { success: false, error: 'Ungueltiger Ignorier-Eintrag.', entries: list };
  }

  const existingIdx = list.findIndex((e) => e.packageKey === normalized.packageKey);
  if (existingIdx !== -1) {
    const existing = list[existingIdx];
    const updated: IgnoreEntry = {
      ...normalized,
      id: existing.id,
      createdAt: now,
    };
    const nextList = [...list];
    nextList[existingIdx] = updated;
    return { success: true, entry: updated, entries: nextList };
  }

  return { success: true, entry: normalized, entries: [...list, normalized] };
}

/**
 * Entfernt einen Eintrag anhand seiner id oder packageKey.
 */
export function removeIgnoredUpdateEntry<T extends IgnoreRuleLike = IgnoreEntry>(
  entries: readonly T[] = [],
  idOrKey?: unknown
): RemoveIgnoredUpdateResult<T> {
  const list: readonly T[] = Array.isArray(entries) ? entries : [];
  const clean = String(idOrKey || '').trim();
  if (!clean) {
    return { removed: false, entries: [...list] };
  }
  const cleanLower = clean.toLowerCase();
  const next = list.filter((e) => {
    const eid = String(e?.id || '').trim();
    const ekey = String(e?.packageKey || '')
      .trim()
      .toLowerCase();
    return eid !== clean && ekey !== cleanLower;
  });

  return { removed: next.length !== list.length, entries: next };
}

/**
 * Filtert Ignorier-Eintraege anhand eines Suchbegriffs.
 */
export function filterIgnoredEntries<T extends IgnoreRuleLike = IgnoreEntry>(
  entries: T[] = [],
  query: unknown = ''
): T[] {
  const list: T[] = Array.isArray(entries) ? entries : [];
  const words = String(query || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return list;

  return list.filter((entry) => {
    if (!entry) return false;
    const ruleLabel = entry.mode === 'all' ? 'alle updates' : `nur version v${entry.ignoredVersion || ''}`;
    const scopeLabel = entry.scope === 'admin' ? 'admin global alle nutzer' : 'user persoenlich personal';
    const hay = [
      entry.name,
      entry.packageId,
      entry.packageManager,
      entry.packageKey,
      entry.ignoredVersion,
      ruleLabel,
      scopeLabel,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/**
 * Erstellt das Export-JSON-Objekt fuer die Ignorierliste.
 */
export function buildExportIgnoredUpdatesPayload(entries: readonly unknown[] = []): IgnoredUpdatesExportPayload {
  const normalized = (Array.isArray(entries) ? entries : [])
    .map((e) => normalizeIgnoreEntry(e))
    .filter((e): e is IgnoreEntry => e !== null);

  return {
    format: IGNORE_EXPORT_FORMAT,
    version: IGNORE_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    entries: normalized,
  };
}

/**
 * Validiert ein importiertes JSON-Dokument (Export-Objekt oder direktes Array).
 */
export function validateImportIgnoredUpdatesPayload(raw: unknown): ValidateImportIgnoredUpdatesResult {
  let rawEntries: unknown[];

  if (Array.isArray(raw)) {
    rawEntries = raw;
  } else if (isRecord(raw)) {
    if (raw.format !== undefined && raw.format !== IGNORE_EXPORT_FORMAT) {
      return { valid: false, error: 'Unbekanntes Exportformat fuer ignorierte Updates.' };
    }
    if (!Array.isArray(raw.entries)) {
      return { valid: false, error: 'Die JSON-Datei enthaelt keine gueltige Eintragsliste (entries).' };
    }
    rawEntries = raw.entries;
  } else {
    return { valid: false, error: 'Ungueltiges JSON-Format: Objekt oder Array erwartet.' };
  }

  if (rawEntries.length === 0) {
    return { valid: false, error: 'Die JSON-Datei enthaelt keine Ignorier-Eintraege.' };
  }

  const validated: IgnoreEntry[] = [];
  for (let i = 0; i < rawEntries.length; i++) {
    const item = rawEntries[i];
    if (!isRecord(item)) {
      return { valid: false, error: `Eintrag #${i + 1}: Ungueltiges Eintragsformat.` };
    }
    if (item.mode !== 'version' && item.mode !== 'all') {
      return { valid: false, error: `Eintrag #${i + 1}: Ungueltiger Modus (erwartet "version" oder "all").` };
    }
    const normalized = normalizeIgnoreEntry(item);
    if (!normalized) {
      return {
        valid: false,
        error: `Eintrag #${i + 1}: Pflichtfelder fehlen (packageKey/packageId oder ignoredVersion bei mode "version").`,
      };
    }
    validated.push(normalized);
  }

  return { valid: true, entries: validated };
}

/**
 * Fuehrt bestehende und importierte Ignorier-Eintraege zusammen oder ersetzt die bestehende Liste.
 */
export function mergeIgnoredUpdates(
  existingEntries: readonly unknown[] = [],
  importedEntries: readonly unknown[] = [],
  {
    mode = 'merge',
    now = Date.now(),
    generateId = defaultGenerateId,
    defaultScope = 'user',
  }: MergeIgnoredUpdatesOptions = {}
): MergeIgnoredUpdatesResult {
  const cleanExisting = (Array.isArray(existingEntries) ? existingEntries : [])
    .map((e) => normalizeIgnoreEntry(isRecord(e) ? { ...e, scope: defaultScope } : e, { now, defaultScope }))
    .filter((e): e is IgnoreEntry => e !== null);

  // Import-Eintraege nach packageKey deduplizieren (letzter gewinnt)
  const dedupedImportMap = new Map<string, IgnoreEntry>();
  for (const raw of Array.isArray(importedEntries) ? importedEntries : []) {
    const norm = normalizeIgnoreEntry(isRecord(raw) ? { ...raw, scope: defaultScope } : raw, { now, defaultScope });
    if (norm) {
      dedupedImportMap.set(norm.packageKey, norm);
    }
  }
  const cleanImported = [...dedupedImportMap.values()];

  if (mode === 'replace') {
    const usedIds = new Set<string>();
    const replaced = cleanImported.map((item) => {
      let id = item.id;
      while (!id || usedIds.has(id)) {
        id = String(generateId() || '').trim();
      }
      usedIds.add(id);
      return { ...item, id };
    });
    return {
      entries: replaced,
      added: replaced.length,
      updated: 0,
      skipped: 0,
      total: replaced.length,
    };
  }

  const result = cleanExisting.map((e) => ({ ...e }));
  const byKey = new Map<string, number>();
  const usedIds = new Set<string>();
  for (let i = 0; i < result.length; i++) {
    byKey.set(result[i].packageKey, i);
    usedIds.add(result[i].id);
  }

  let added = 0;
  let updated = 0;
  let skipped = 0;

  for (const imp of cleanImported) {
    const existingIdx = byKey.get(imp.packageKey);
    if (existingIdx !== undefined) {
      const cur = result[existingIdx];
      const unchanged =
        cur.mode === imp.mode &&
        cur.ignoredVersion === imp.ignoredVersion &&
        cur.name === imp.name &&
        cur.packageManager === imp.packageManager &&
        cur.packageId === imp.packageId;
      if (unchanged) {
        skipped++;
        continue;
      }
      result[existingIdx] = {
        ...imp,
        id: cur.id,
      };
      updated++;
    } else {
      let id = imp.id;
      while (!id || usedIds.has(id)) {
        id = String(generateId() || '').trim();
      }
      usedIds.add(id);
      byKey.set(imp.packageKey, result.length);
      result.push({ ...imp, id });
      added++;
    }
  }

  return {
    entries: result,
    added,
    updated,
    skipped,
    total: result.length,
  };
}
