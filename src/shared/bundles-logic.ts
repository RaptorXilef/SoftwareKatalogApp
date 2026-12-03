import { isIdLikeDisplayName } from './installed-merger.ts';
import {
  detectAdwareSignals,
  type InstallMode,
  normalizeInstallMode,
  sanitizeSilentArgs,
  type TranslateFn,
} from './installer-logic.ts';
import { type SearchableCatalogItem, scoreCatalogItem } from './search.ts';
import {
  canDownloadOnline,
  getBaseName,
  getPackageStatus,
  isPackageVisible,
  type OnlineDownloadSubject,
  type PackageStatusInput,
  type PackageVisibilityInput,
} from './unified-packages.ts';
import { compareVersions, extractVersion } from './version.ts';

const BUNDLE_SOURCES = Object.freeze([
  'archive',
  'winget',
  'scoop',
  'chocolatey',
  'msstore',
  'msi',
  'npm',
  'bun',
  'nvm',
  'pnpm',
  'composer',
  'pip',
  'uv',
  'cargo',
  'vcpkg',
  'dotnet',
  'pwsh7',
  'pwsh5',
] as const);

const BUNDLE_REMOTE_SOURCES = Object.freeze([
  'winget',
  'scoop',
  'chocolatey',
  'msstore',
  'npm',
  'bun',
  'nvm',
  'pnpm',
  'composer',
  'pip',
  'uv',
  'cargo',
  'vcpkg',
  'dotnet',
  'pwsh7',
  'pwsh5',
] as const);

type BundleSource = (typeof BUNDLE_SOURCES)[number];
type BundleRemoteSource = (typeof BUNDLE_REMOTE_SOURCES)[number];

export const DEFAULT_BUNDLE_ICON = '📦';
export const BUNDLE_ICON_PRESETS: readonly string[] = Object.freeze([
  '📦',
  '💻',
  '🛠️',
  '🎮',
  '🎬',
  '🚀',
  '🏢',
  '🧰',
  '🎨',
  '🔒',
]);

export interface BundleItemInput {
  order?: unknown;
  source?: unknown;
  refId?: unknown;
  packageId?: unknown;
  name?: unknown;
  optional?: unknown;
}

export interface BundleItem {
  order: number;
  source: BundleSource;
  refId: string;
  packageId: string;
  name: string;
  optional: boolean;
}

export interface BundleInput {
  id?: unknown;
  name?: unknown;
  description?: unknown;
  icon?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  items?: unknown;
}

export interface NormalizeBundleOptions {
  now?: number;
  fallbackId?: string;
}

export interface Bundle {
  id: string;
  name: string;
  description: string;
  icon: string;
  createdAt: number;
  updatedAt: number;
  items: BundleItem[];
}

export interface ExportBundlePayload {
  format: 'software-katalog-bundle';
  version: 1;
  exportedAt: string;
  bundle: Bundle;
}

export interface ExportAllBundlesPayload {
  format: 'software-katalog-bundles';
  version: 1;
  exportedAt: string;
  bundles: Bundle[];
}

export type ImportBundleValidationResult = { valid: true; bundle: Bundle } | { valid: false; error: string };

export type ImportBundlesValidationResult = { valid: true; bundles: Bundle[] } | { valid: false; error: string };

export interface BundleArchiveCandidateInput extends SearchableCatalogItem, PackageVisibilityInput {
  id?: string;
  lastFiles?: readonly (string | null | undefined)[] | null;
  webVersion?: string | null;
  isInstalled?: boolean | null;
  homepage?: string | null;
}

export interface BundleEditorArchiveCandidatesOptions {
  query?: string;
  visibleHiddenCats?: readonly string[];
  locale?: string;
}

interface BundleEditorItemDraft {
  source: string;
  refId: string;
  packageId: string;
  name: string;
  optional: boolean;
}

export interface BundleEditorCandidate {
  providerId: string;
  packageId: string;
  linkedPackageId: string;
  name: string;
  version: string;
  isInstalled: boolean;
  inArchive: boolean;
  homepage?: string | null;
  shortDescription: string;
  editorItem: BundleEditorItemDraft;
}

export interface BundlePackageInput extends PackageStatusInput, OnlineDownloadSubject {
  publisher?: string | null;
  homepage?: string | null;
  installMode?: unknown;
  silentArgs?: unknown;
}

export interface KnownProviderPackagesOptions {
  providerId?: string;
  query?: string;
  t?: TranslateFn;
  locale?: string;
}

interface RemoteProviderSearchResult {
  id?: string | null;
  packageId?: string | null;
  name?: string | null;
  version?: string | null;
  homepage?: string | null;
  shortDescription?: string | null;
}

export interface MergeProviderEditorResultsOptions {
  knownPackages?: readonly (BundleEditorCandidate | null | undefined)[] | null;
  remoteResults?: readonly (RemoteProviderSearchResult | null | undefined)[] | null;
  providerId?: string;
}

type BundleItemStatusKind = 'missing' | 'outdated' | 'up-to-date';
type BundleItemActionKind = 'install' | 'update' | 'skip';

export interface EvaluateBundleItemStatusOptions {
  versionCompareDepth?: number;
  t?: TranslateFn;
}

export interface EvaluatedBundleItem<TPackage extends BundlePackageInput = BundlePackageInput> extends BundleItem {
  key: string;
  status: BundleItemStatusKind;
  action: BundleItemActionKind;
  statusLabel: string;
  installedVersion: string | null;
  availableVersion: string | null;
  archiveVersion: string | null;
  webVersion: string | null;
  hasWebUpdate: boolean;
  hasArchiveUpdate: boolean;
  isInstalled: boolean;
  inArchive: boolean;
  archiveMissing: boolean;
  installMode: InstallMode;
  silentArgs: string;
  adwareProtected: boolean;
  adwareReason: string;
  canRunArchiveSilent: boolean;
  canRunWingetSilent: boolean;
  canRunProviderSilent: boolean;
  defaultSelected: boolean;
  matchedPackage: TPackage | null;
}

export interface EvaluateBundleStatusOptions<TPackage extends BundlePackageInput = BundlePackageInput> {
  packages?: readonly (TPackage | null | undefined)[] | null;
  versionCompareDepth?: number;
  t?: TranslateFn;
}

interface BundleStatusSummary {
  total: number;
  installedCount: number;
  upToDateCount: number;
  outdatedCount: number;
  missingCount: number;
  adwareProtectedCount: number;
  silentReadyCount: number;
  statusText: string;
}

export interface EvaluatedBundleStatus<TPackage extends BundlePackageInput = BundlePackageInput> {
  items: EvaluatedBundleItem<TPackage>[];
  summary: BundleStatusSummary;
}

export interface BundleExecutionItemInput {
  order?: unknown;
  source?: string | null;
  installMode?: string | null;
  adwareProtected?: boolean | null;
  policySilentOnly?: boolean | null;
  canRunArchiveSilent?: boolean | null;
  canRunWingetSilent?: boolean | null;
  canRunProviderSilent?: boolean | null;
}

type BundleExecutionPhase = 'silent' | 'interactive';

type PlannedBundleExecutionItem<TItem extends BundleExecutionItemInput = BundleExecutionItemInput> = TItem & {
  willRunSilent: boolean;
  executionPhase: BundleExecutionPhase;
};

export interface PlanBundleExecutionOptions {
  allowSilent?: boolean;
  silentWinget?: boolean;
  t?: TranslateFn;
}

interface BundleExecutionPlanStats {
  total: number;
  silentCount: number;
  interactiveCount: number;
  adwareProtectedCount: number;
}

export interface BundleExecutionPlan<TItem extends BundleExecutionItemInput = BundleExecutionItemInput> {
  silentItems: PlannedBundleExecutionItem<TItem>[];
  interactiveItems: PlannedBundleExecutionItem<TItem>[];
  orderedQueue: PlannedBundleExecutionItem<TItem>[];
  stats: BundleExecutionPlanStats;
  interactiveNotice: string;
}

export interface BuildBundleDraftOptions {
  name?: string;
  description?: string;
  icon?: string;
  t?: TranslateFn;
  locale?: string;
}

interface BundleDraft {
  id: string;
  name: string;
  description: string;
  icon: string;
  items: BundleItem[];
}

export interface BuildBundleDraftFromInstalledResult {
  draft: BundleDraft;
  includedCount: number;
  archiveCount: number;
  wingetCount: number;
  providerCounts: Record<string, number>;
  excludedCount: number;
}

interface DecoratedBundleItem {
  item: BundleItem;
  hasFiniteOrder: boolean;
  sortOrder: number;
  idx: number;
}

interface KnownProviderEntry {
  packageId: string;
  name: string;
  version: string;
  isInstalled: boolean;
  inArchive: boolean;
  publisher: string;
  homepage: string;
}

interface RawSnapshotItem {
  source: BundleSource;
  refId: string;
  packageId: string;
  name: string;
  optional: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && !Array.isArray(value);
}

function isBundleSource(value: string): value is BundleSource {
  return (BUNDLE_SOURCES as readonly string[]).includes(value);
}

function isBundleRemoteSource(value: string): value is BundleRemoteSource {
  return (BUNDLE_REMOTE_SOURCES as readonly string[]).includes(value);
}

export function getBundleItemKey(item: BundleItemInput | null | undefined): string {
  if (!item) return '';
  const rawSource = String(item.source || '')
    .trim()
    .toLowerCase();
  const source: BundleSource = isBundleSource(rawSource) ? rawSource : 'archive';
  const refId = String(item.refId || '').trim();
  const packageId = String(item.packageId || '').trim();

  if (source === 'archive' && refId) {
    return `archive:${refId}`;
  }
  if (source !== 'archive' && packageId) {
    return `${source}:${packageId.toLowerCase()}`;
  }
  const fallback = String(refId || packageId || item.name || '')
    .trim()
    .toLowerCase();
  return fallback ? `${source}:${fallback}` : '';
}

export function matchesSelectedItemId(
  item: BundleItemInput | null | undefined,
  selectedIds: ReadonlySet<unknown> | Iterable<unknown> | null | undefined
): boolean {
  if (!item || !selectedIds) return false;
  const rawSet: ReadonlySet<unknown> =
    selectedIds instanceof Set ? (selectedIds as ReadonlySet<unknown>) : new Set(selectedIds);
  if (rawSet.size === 0) return false;

  const lowerSet = new Set(
    [...rawSet]
      .map((v) =>
        String(v || '')
          .trim()
          .toLowerCase()
      )
      .filter(Boolean)
  );
  const key = getBundleItemKey(item);
  if (key && (rawSet.has(key) || lowerSet.has(key.toLowerCase()))) return true;

  const refId = String(item.refId || '').trim();
  if (refId && (rawSet.has(refId) || lowerSet.has(refId.toLowerCase()))) return true;

  const pkgId = String(item.packageId || '').trim();
  if (pkgId && (rawSet.has(pkgId) || lowerSet.has(pkgId.toLowerCase()))) return true;

  return false;
}

function normalizeBundleItem(raw: unknown, fallbackOrder = 1): BundleItem | null {
  if (!isRecord(raw)) return null;

  const rawSource = String(raw.source || '')
    .trim()
    .toLowerCase();
  const refId = String(raw.refId || '').trim();
  const packageId = String(raw.packageId || '').trim();

  let source: BundleSource;
  if (isBundleSource(rawSource)) {
    source = rawSource;
  } else if (refId) {
    source = 'archive';
  } else if (packageId) {
    source = 'winget';
  } else {
    return null;
  }

  if (source === 'archive' && !refId) return null;
  if (source !== 'archive' && !packageId) return null;

  const parsedOrder = Number(raw.order);
  const order = Number.isFinite(parsedOrder) && parsedOrder > 0 ? Math.round(parsedOrder) : fallbackOrder;
  const name = String(raw.name || packageId || refId).trim();

  return {
    order,
    source,
    refId: source === 'archive' ? refId : '',
    packageId,
    name,
    optional: Boolean(raw.optional),
  };
}

export function sortBundleItems(items: unknown = []): BundleItem[] {
  if (!Array.isArray(items)) return [];

  const decorated: DecoratedBundleItem[] = [];
  for (let idx = 0; idx < items.length; idx++) {
    const raw: unknown = items[idx];
    const parsedOrder = isRecord(raw) ? Number(raw.order) : Number.NaN;
    const hasFiniteOrder = Number.isFinite(parsedOrder) && parsedOrder > 0;
    const normalized = normalizeBundleItem(raw, idx + 1);
    if (!normalized) continue;
    decorated.push({
      item: normalized,
      hasFiniteOrder,
      sortOrder: hasFiniteOrder ? parsedOrder : Number.POSITIVE_INFINITY,
      idx,
    });
  }

  decorated.sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) {
      return a.sortOrder - b.sortOrder;
    }
    return a.idx - b.idx;
  });

  const seenKeys = new Set<string>();
  const result: BundleItem[] = [];
  for (const entry of decorated) {
    const key = getBundleItemKey(entry.item);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    result.push({
      ...entry.item,
      order: result.length + 1,
    });
  }

  return result;
}

export function moveBundleItem(
  items: readonly BundleItemInput[] | null | undefined = [],
  fromIndex: number,
  toIndex: number
): BundleItem[] {
  const list = sortBundleItems(items);
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= list.length ||
    toIndex >= list.length ||
    fromIndex === toIndex
  ) {
    return list;
  }

  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);

  return next.map((item, idx) => ({
    ...item,
    order: idx + 1,
  }));
}

export function normalizeBundle(
  raw: BundleInput | null | undefined,
  { now = Date.now(), fallbackId = '' }: NormalizeBundleOptions = {}
): Bundle {
  const src: BundleInput = raw && typeof raw === 'object' ? raw : {};
  const id = String(src.id || fallbackId || '').trim();
  const name = String(src.name || '').trim() || 'Unbenanntes Bündel';
  const description = String(src.description || '').trim();
  const icon = String(src.icon || '').trim() || DEFAULT_BUNDLE_ICON;

  const createdRaw = Number(src.createdAt);
  const updatedRaw = Number(src.updatedAt);
  const createdAt = Number.isFinite(createdRaw) && createdRaw > 0 ? createdRaw : now;
  const updatedAt = Number.isFinite(updatedRaw) && updatedRaw > 0 ? updatedRaw : createdAt;

  return {
    id,
    name,
    description,
    icon,
    createdAt,
    updatedAt,
    items: sortBundleItems(src.items || []),
  };
}

export function buildExportBundlePayload(bundle: BundleInput | null | undefined): ExportBundlePayload {
  return {
    format: 'software-katalog-bundle',
    version: 1,
    exportedAt: new Date().toISOString(),
    bundle: normalizeBundle(bundle),
  };
}

/**
 * Erstellt das Export-JSON-Objekt für alle Bündel.
 */
export function buildExportAllBundlesPayload(
  bundles: readonly (BundleInput | null | undefined)[] | null | undefined = []
): ExportAllBundlesPayload {
  return {
    format: 'software-katalog-bundles',
    version: 1,
    exportedAt: new Date().toISOString(),
    bundles: (Array.isArray(bundles) ? bundles : []).map((b) => normalizeBundle(b)),
  };
}

export function validateImportBundlePayload(raw: unknown): ImportBundleValidationResult {
  if (!isPlainRecord(raw)) {
    return { valid: false, error: 'Ungültiges JSON-Format: Bündel-Objekt erwartet.' };
  }

  if (raw.format !== undefined && raw.format !== 'software-katalog-bundle') {
    return { valid: false, error: 'Unbekanntes Bündel-Exportformat.' };
  }

  const candidate: Record<string, unknown> = isPlainRecord(raw.bundle) ? raw.bundle : raw;
  const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
  if (!name) {
    return { valid: false, error: 'Bündel-Name fehlt oder ist leer.' };
  }

  if (!Array.isArray(candidate.items)) {
    return { valid: false, error: 'Bündel enthält keine gültige Paketliste (items).' };
  }

  const normalizedItems = sortBundleItems(candidate.items);
  if (candidate.items.length > 0 && normalizedItems.length === 0) {
    return { valid: false, error: 'Keine gültigen Pakete im importierten Bündel gefunden.' };
  }

  return {
    valid: true,
    bundle: normalizeBundle({
      ...candidate,
      name,
      items: normalizedItems,
    }),
  };
}

/**
 * Validiert sowohl Einzel- als auch Mehrfach-Bündel-Exporte beim JSON-Import.
 */
export function validateImportBundlesPayload(raw: unknown): ImportBundlesValidationResult {
  if (Array.isArray(raw)) {
    if (raw.length === 0) {
      return { valid: false, error: 'Die JSON-Datei enthält keine Bündel.' };
    }
    const bundles: Bundle[] = [];
    for (let i = 0; i < raw.length; i++) {
      const check = validateImportBundlePayload(raw[i]);
      if (!check.valid) {
        return { valid: false, error: `Bündel #${i + 1}: ${'error' in check ? check.error : 'Ungültiges Bündel.'}` };
      }
      bundles.push(check.bundle);
    }
    return { valid: true, bundles };
  }

  if (!isPlainRecord(raw)) {
    return { valid: false, error: 'Ungültiges JSON-Format: Bündel-Objekt erwartet.' };
  }

  if (
    raw.format !== undefined &&
    raw.format !== 'software-katalog-bundle' &&
    raw.format !== 'software-katalog-bundles'
  ) {
    return { valid: false, error: 'Unbekanntes Bündel-Exportformat.' };
  }

  if (raw.format === 'software-katalog-bundles' || Array.isArray(raw.bundles)) {
    if (!Array.isArray(raw.bundles) || raw.bundles.length === 0) {
      return { valid: false, error: 'Die JSON-Datei enthält keine gültige Bündel-Liste.' };
    }
    const bundles: Bundle[] = [];
    for (let i = 0; i < raw.bundles.length; i++) {
      const check = validateImportBundlePayload(raw.bundles[i]);
      if (!check.valid) {
        return { valid: false, error: `Bündel #${i + 1}: ${'error' in check ? check.error : 'Ungültiges Bündel.'}` };
      }
      bundles.push(check.bundle);
    }
    return { valid: true, bundles };
  }

  const single = validateImportBundlePayload(raw);
  if (!single.valid) {
    return { valid: false, error: 'error' in single ? single.error : 'Ungültiges Bündel.' };
  }
  return { valid: true, bundles: [single.bundle] };
}

/**
 * Vergibt beim Import eine kollisionsfreie Bündel-ID.
 */
export function resolveImportedBundleId(
  importedId: unknown,
  existingIds: ReadonlySet<string> | Iterable<string> | null | undefined,
  generateId: () => unknown
): string {
  const used: ReadonlySet<string> =
    existingIds instanceof Set ? (existingIds as ReadonlySet<string>) : new Set(existingIds || []);
  const cleanId = String(importedId || '').trim();
  if (cleanId && !used.has(cleanId)) {
    return cleanId;
  }

  let candidate = String(generateId() || '').trim();
  while (!candidate || used.has(candidate)) {
    candidate = String(generateId() || '').trim();
  }
  return candidate;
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
 * Liefert alle sichtbaren Archiv-Programme für den Bündel-Editor (ohne 20er-Limit).
 */
export function getBundleEditorArchiveCandidates(
  catalog: readonly (BundleArchiveCandidateInput | null | undefined)[] | null | undefined = [],
  { query = '', visibleHiddenCats = [], locale = 'de' }: BundleEditorArchiveCandidatesOptions = {}
): BundleEditorCandidate[] {
  const effectiveLocale = locale || 'de';
  const q = String(query || '').trim();
  const scored: Array<{ score: number; item: BundleArchiveCandidateInput }> = [];

  for (const item of catalog || []) {
    if (!item || !isPackageVisible(item, visibleHiddenCats)) continue;
    const res = scoreCatalogItem(item, q);
    if (res.matched) {
      scored.push({ score: res.score, item });
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      String(a.item.name || '').localeCompare(String(b.item.name || ''), effectiveLocale, { sensitivity: 'base' })
  );

  return scored.map(({ item }) => {
    const linkedPkgId = String(item.packageId || item.wingetId || '').trim();
    const archiveVer = item.lastFiles?.[0] ? extractVersion(getBaseName(item.lastFiles[0])) : '';
    const itemId = item.id ?? '';
    const itemName = item.name ?? '';
    return {
      providerId: 'archive',
      packageId: itemId,
      linkedPackageId: linkedPkgId,
      name: itemName,
      version: archiveVer || item.webVersion || '',
      isInstalled: Boolean(item.isInstalled),
      inArchive: true,
      homepage: String(item.homepage || '').trim(),
      shortDescription: item.mainCategory || '',
      editorItem: {
        source: 'archive',
        refId: itemId,
        packageId: linkedPkgId,
        name: itemName,
        optional: false,
      },
    };
  });
}

/**
 * Liefert bekannte & installierte Pakete eines Paketmanagers (z. B. Winget) zur Sofortauswahl.
 */
export function getKnownProviderPackages(
  packages: readonly (BundlePackageInput | null | undefined)[] | null | undefined = [],
  { providerId = 'winget', query = '', t = undefined, locale = 'de' }: KnownProviderPackagesOptions = {}
): BundleEditorCandidate[] {
  const effectiveLocale = locale || 'de';
  const targetPm = String(providerId || 'winget')
    .trim()
    .toLowerCase();
  const byPkgId = new Map<string, KnownProviderEntry>();

  for (const pkg of packages || []) {
    if (!pkg) continue;
    const pkgPm = String(pkg.packageManager || (pkg.wingetId ? 'winget' : ''))
      .trim()
      .toLowerCase();
    const pkgId = String(pkg.packageId || (targetPm === 'winget' ? pkg.wingetId : '') || '').trim();
    if (!pkgId || pkgPm !== targetPm) continue;

    const key = pkgId.toLowerCase();
    const existing = byPkgId.get(key);
    if (!existing) {
      byPkgId.set(key, {
        packageId: pkgId,
        name: String(pkg.name || pkgId).trim(),
        version: pkg.installedVersion || pkg.webVersion || '',
        isInstalled: Boolean(pkg.isInstalled),
        inArchive: Boolean(pkg.inArchive),
        publisher: String(pkg.publisher || '').trim(),
        homepage: String(pkg.homepage || '').trim(),
      });
    } else {
      const preferNew = Boolean(pkg.isInstalled) && !existing.isInstalled;
      byPkgId.set(key, {
        packageId: preferNew ? pkgId : existing.packageId,
        name: preferNew ? String(pkg.name || pkgId).trim() : existing.name,
        version: pkg.installedVersion || existing.version || pkg.webVersion || '',
        isInstalled: existing.isInstalled || Boolean(pkg.isInstalled),
        inArchive: existing.inArchive || Boolean(pkg.inArchive),
        publisher: existing.publisher || String(pkg.publisher || '').trim(),
        homepage: existing.homepage || String(pkg.homepage || '').trim(),
      });
    }
  }

  const queryWords = String(query || '')
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const filtered = [...byPkgId.values()].filter((entry) => {
    if (queryWords.length === 0) return true;
    const hay = `${entry.name} ${entry.packageId} ${entry.publisher}`.toLowerCase();
    return queryWords.every((w) => hay.includes(w));
  });

  filtered.sort((a, b) => {
    if (a.isInstalled !== b.isInstalled) return Number(b.isInstalled) - Number(a.isInstalled);
    return a.name.localeCompare(b.name, effectiveLocale, { sensitivity: 'base' });
  });

  return filtered.map((entry) => ({
    providerId: targetPm,
    packageId: entry.packageId,
    linkedPackageId: '',
    name: entry.name,
    version: entry.version,
    isInstalled: entry.isInstalled,
    inArchive: entry.inArchive,
    homepage: entry.homepage,
    shortDescription:
      entry.publisher ||
      (entry.isInstalled
        ? tr(t, 'bundleEditor.knownInstalled', {}, 'Auf diesem PC installiert')
        : tr(t, 'bundleEditor.knownArchive', {}, 'Aus Archiv bekannt')),
    editorItem: {
      source: targetPm,
      refId: '',
      packageId: entry.packageId,
      name: entry.name,
      optional: false,
    },
  }));
}

/**
 * Kombiniert Remote-Suchergebnisse mit bekannten lokalen Provider-Paketen ohne Duplikate.
 */
export function mergeProviderEditorResults({
  knownPackages = [],
  remoteResults = [],
  providerId = 'winget',
}: MergeProviderEditorResultsOptions = {}): BundleEditorCandidate[] {
  const targetPm = String(providerId || 'winget')
    .trim()
    .toLowerCase();
  const knownByKey = new Map<string, BundleEditorCandidate>();
  for (const kp of knownPackages || []) {
    if (!kp) continue;
    const key = String(kp.packageId || '')
      .trim()
      .toLowerCase();
    if (key) knownByKey.set(key, kp);
  }

  const merged: BundleEditorCandidate[] = [];
  const seenKeys = new Set<string>();

  for (const pkg of remoteResults || []) {
    const pkgId = String(pkg?.packageId || pkg?.id || '').trim();
    if (!pkgId) continue;
    const key = pkgId.toLowerCase();
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const known = knownByKey.get(key);
    const name = String(pkg?.name || known?.name || pkgId).trim();
    merged.push({
      providerId: targetPm,
      packageId: pkgId,
      linkedPackageId: '',
      name,
      version: pkg?.version || known?.version || '',
      isInstalled: Boolean(known?.isInstalled),
      inArchive: Boolean(known?.inArchive),
      homepage: String(pkg?.homepage || known?.homepage || '').trim(),
      shortDescription: pkg?.shortDescription || known?.shortDescription || '',
      editorItem: {
        source: targetPm,
        refId: '',
        packageId: pkgId,
        name,
        optional: false,
      },
    });
  }

  for (const kp of knownPackages || []) {
    if (!kp) continue;
    const key = String(kp.packageId || '')
      .trim()
      .toLowerCase();
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    merged.push(kp);
  }

  return merged;
}

function findMatchingPackageForBundleItem<TPackage extends BundlePackageInput>(
  item: BundleItem,
  packages: readonly (TPackage | null | undefined)[] | null | undefined = []
): TPackage | null {
  if (!item || !Array.isArray(packages) || packages.length === 0) return null;

  const refId = String(item.refId || '').trim();
  const pkgIdLower = String(item.packageId || '')
    .trim()
    .toLowerCase();

  if (item.source === 'archive') {
    if (refId) {
      const direct = packages.find((p): p is TPackage =>
        Boolean(p?.inArchive && (p.id === refId || p.archiveItemId === refId))
      );
      if (direct) return direct;
    }
    if (pkgIdLower) {
      const archiveFallback = packages.find((p): p is TPackage => {
        if (!p?.inArchive) return false;
        const pId = String(p.packageId || p.wingetId || '')
          .trim()
          .toLowerCase();
        return Boolean(pId && pId === pkgIdLower);
      });
      if (archiveFallback) return archiveFallback;
    }
    return null;
  }

  if (!pkgIdLower) return null;

  const targetPm = String(item.source || 'winget')
    .trim()
    .toLowerCase();
  const matches = packages.filter((p): p is TPackage => {
    if (!p) return false;
    const pId = String(p.packageId || p.wingetId || '')
      .trim()
      .toLowerCase();
    if (!pId || pId !== pkgIdLower) return false;
    const pPm = String(p.packageManager || (p.wingetId ? 'winget' : ''))
      .trim()
      .toLowerCase();
    if (targetPm === 'winget') {
      return !pPm || pPm === 'winget';
    }
    return pPm === targetPm;
  });

  if (matches.length === 0) return null;
  return matches.find((p) => p.inArchive && p.isInstalled) || matches.find((p) => p.isInstalled) || matches[0];
}

export function evaluateBundleItemStatus<TPackage extends BundlePackageInput = BundlePackageInput>(
  item: BundleItemInput | null | undefined,
  packages: readonly (TPackage | null | undefined)[] | null | undefined = [],
  { versionCompareDepth = 3, t = undefined }: EvaluateBundleItemStatusOptions = {}
): EvaluatedBundleItem<TPackage> {
  const rawSrc = String(item?.source || '')
    .trim()
    .toLowerCase();
  const normalizedItem: BundleItem = normalizeBundleItem(item) || {
    order: Number(item?.order) || 1,
    source: isBundleSource(rawSrc) ? rawSrc : 'archive',
    refId: String(item?.refId || '').trim(),
    packageId: String(item?.packageId || '').trim(),
    name: String(item?.name || '').trim(),
    optional: Boolean(item?.optional),
  };

  const key = getBundleItemKey(normalizedItem);
  const matchedPackage = findMatchingPackageForBundleItem(normalizedItem, packages);
  const pkgStatus = matchedPackage ? getPackageStatus(matchedPackage, { versionCompareDepth }) : null;

  const isInstalled = Boolean(matchedPackage?.isInstalled);
  const inArchive = Boolean(matchedPackage?.inArchive);
  const archiveMissing = normalizedItem.source === 'archive' && !inArchive;

  let isOutdated = false;
  if (isInstalled && pkgStatus && matchedPackage) {
    if (normalizedItem.source === 'archive') {
      const webNewerThanPc = Boolean(
        pkgStatus.hasWebUpdate &&
          canDownloadOnline(matchedPackage) &&
          pkgStatus.localVersion &&
          pkgStatus.webVersion &&
          compareVersions(pkgStatus.webVersion, pkgStatus.localVersion, versionCompareDepth) > 0
      );
      isOutdated = Boolean(pkgStatus.hasArchiveUpdate || matchedPackage.hasWingetUpgrade || webNewerThanPc);
    } else {
      const webNewerThanPc = Boolean(
        pkgStatus.webVersion &&
          pkgStatus.localVersion &&
          compareVersions(pkgStatus.webVersion, pkgStatus.localVersion, versionCompareDepth) > 0
      );
      isOutdated = Boolean(
        pkgStatus.hasWebUpdate || matchedPackage.hasWingetUpgrade || matchedPackage.hasProviderUpgrade || webNewerThanPc
      );
    }
  }

  let status: BundleItemStatusKind = 'missing';
  let action: BundleItemActionKind = 'install';
  let statusLabel = `⬇️ ${tr(t, 'bundles.statusMissing', {}, 'Fehlt - installieren')}`;
  if (isInstalled && isOutdated) {
    status = 'outdated';
    action = 'update';
    statusLabel = `⬆️ ${tr(t, 'bundles.statusOutdated', {}, 'Veraltet - aktualisieren')}`;
  } else if (isInstalled) {
    status = 'up-to-date';
    action = 'skip';
    statusLabel = `✅ ${tr(t, 'bundles.statusUpToDate', {}, 'Bereits aktuell - überspringen')}`;
  }

  const installMode = normalizeInstallMode(matchedPackage?.installMode);
  const silentArgs = sanitizeSilentArgs(matchedPackage?.silentArgs || '');
  const primaryFileName = matchedPackage?.lastFiles?.[0] ? getBaseName(matchedPackage.lastFiles[0]) : '';
  const adwareSignal = detectAdwareSignals({
    name: normalizedItem.name || matchedPackage?.name || '',
    fileName: primaryFileName,
    packageId: normalizedItem.packageId || matchedPackage?.packageId || matchedPackage?.wingetId || '',
    publisher: matchedPackage?.publisher || '',
    t,
  });

  const adwareProtected = installMode === 'interactive-required' || adwareSignal.flagged;
  const adwareReason =
    adwareSignal.reason ||
    (installMode === 'interactive-required'
      ? tr(t, 'bundles.adwareMarkedReason', {}, 'Als Immer Interaktiv (Adware-Schutz) markiert.')
      : '');

  const canRunArchiveSilent =
    normalizedItem.source === 'archive' && !adwareProtected && installMode === 'silent' && silentArgs.length > 0;
  const canRunWingetSilent = normalizedItem.source === 'winget' && !adwareProtected;
  const canRunProviderSilent = normalizedItem.source !== 'archive' && !adwareProtected;

  const installedVersion = pkgStatus?.localVersion || matchedPackage?.installedVersion || null;
  const archiveVersion = pkgStatus?.archiveVersion || null;
  const webVersion = pkgStatus?.webVersion || matchedPackage?.webVersion || null;
  const availableVersion =
    normalizedItem.source === 'archive' ? archiveVersion || webVersion || null : webVersion || archiveVersion || null;

  const defaultSelected = !archiveMissing && (status === 'missing' || status === 'outdated');
  const resolvedDisplayName =
    isIdLikeDisplayName(normalizedItem.name, normalizedItem.packageId) &&
    matchedPackage?.name &&
    !isIdLikeDisplayName(matchedPackage.name, normalizedItem.packageId)
      ? matchedPackage.name
      : normalizedItem.name || matchedPackage?.name || normalizedItem.packageId || normalizedItem.refId;

  return {
    ...normalizedItem,
    key,
    name: resolvedDisplayName,
    status,
    action,
    statusLabel,
    installedVersion,
    availableVersion,
    archiveVersion,
    webVersion,
    hasWebUpdate: Boolean(pkgStatus?.hasWebUpdate),
    hasArchiveUpdate: Boolean(pkgStatus?.hasArchiveUpdate),
    isInstalled,
    inArchive,
    archiveMissing,
    installMode,
    silentArgs,
    adwareProtected,
    adwareReason,
    canRunArchiveSilent,
    canRunWingetSilent,
    canRunProviderSilent,
    defaultSelected,
    matchedPackage: matchedPackage || null,
  };
}

export function evaluateBundleStatus<TPackage extends BundlePackageInput = BundlePackageInput>(
  bundle: BundleInput | null | undefined,
  { packages = [], versionCompareDepth = 3, t = undefined }: EvaluateBundleStatusOptions<TPackage> = {}
): EvaluatedBundleStatus<TPackage> {
  const items = sortBundleItems(bundle?.items || []).map((item) =>
    evaluateBundleItemStatus(item, packages, { versionCompareDepth, t })
  );

  let installedCount = 0;
  let upToDateCount = 0;
  let outdatedCount = 0;
  let missingCount = 0;
  let adwareProtectedCount = 0;
  let silentReadyCount = 0;

  for (const entry of items) {
    if (entry.isInstalled) installedCount++;
    if (entry.status === 'up-to-date') upToDateCount++;
    else if (entry.status === 'outdated') outdatedCount++;
    else missingCount++;

    if (entry.adwareProtected) adwareProtectedCount++;
    if (entry.canRunArchiveSilent) silentReadyCount++;
  }

  const total = items.length;
  const statusText =
    total === 0
      ? tr(t, 'bundles.noPackagesYet', {}, 'Noch keine Pakete')
      : tr(
          t,
          'bundles.installedOfTotal',
          { installed: installedCount, total },
          `${installedCount} von ${total} bereits installiert`
        );

  return {
    items,
    summary: {
      total,
      installedCount,
      upToDateCount,
      outdatedCount,
      missingCount,
      adwareProtectedCount,
      silentReadyCount,
      statusText,
    },
  };
}

export function planBundleExecution<TItem extends BundleExecutionItemInput = BundleExecutionItemInput>(
  evaluatedItems: readonly (TItem | null | undefined)[] | null | undefined = [],
  { allowSilent = true, silentWinget = false, t = undefined }: PlanBundleExecutionOptions = {}
): BundleExecutionPlan<TItem> {
  const ordered = [...(evaluatedItems || [])].sort((a, b) => (Number(a?.order) || 0) - (Number(b?.order) || 0));

  const silentItems: PlannedBundleExecutionItem<TItem>[] = [];
  const interactiveItems: PlannedBundleExecutionItem<TItem>[] = [];
  let adwareProtectedCount = 0;

  for (const item of ordered) {
    if (!item) continue;
    const isProtected = Boolean(item.adwareProtected || item.installMode === 'interactive-required');
    if (isProtected) adwareProtectedCount++;

    let willRunSilent = false;
    if (!isProtected) {
      if (item.policySilentOnly) {
        willRunSilent = true;
      } else if (item.source === 'archive') {
        willRunSilent = Boolean(allowSilent && item.canRunArchiveSilent);
      } else if (item.source === 'winget') {
        willRunSilent = Boolean(silentWinget && item.canRunWingetSilent);
      } else if (item.source !== 'archive') {
        willRunSilent = Boolean(silentWinget && (item.canRunProviderSilent ?? item.canRunWingetSilent));
      }
    }

    if (willRunSilent) {
      silentItems.push({ ...item, willRunSilent: true, executionPhase: 'silent' });
    } else {
      interactiveItems.push({ ...item, willRunSilent: false, executionPhase: 'interactive' });
    }
  }

  const orderedQueue = [...silentItems, ...interactiveItems];
  const interactiveCount = interactiveItems.length;
  const silentCount = silentItems.length;

  let interactiveNotice = '';
  if (interactiveCount > 0) {
    const protectedSuffix =
      adwareProtectedCount > 0
        ? tr(
            t,
            'bundleRunner.noticeProtectedSuffix',
            { count: adwareProtectedCount },
            ` (davon ${adwareProtectedCount} mit 🛡️ Adware-Schutz - Silent-Parameter werden ignoriert)`
          )
        : '';
    interactiveNotice =
      silentCount > 0
        ? tr(
            t,
            'bundleRunner.noticeMixed',
            { silentCount, interactiveCount, suffix: protectedSuffix },
            `Nach ${silentCount} stillen Paket(en) folgen am Ende ${interactiveCount} interaktive Setup(s)${protectedSuffix}.`
          )
        : tr(
            t,
            'bundleRunner.noticeInteractiveOnly',
            { interactiveCount, suffix: protectedSuffix },
            `${interactiveCount} Paket(e) werden interaktiv installiert${protectedSuffix}.`
          );
  }

  return {
    silentItems,
    interactiveItems,
    orderedQueue,
    stats: {
      total: orderedQueue.length,
      silentCount,
      interactiveCount,
      adwareProtectedCount,
    },
    interactiveNotice,
  };
}

export function buildBundleDraftFromInstalled(
  packages: readonly (BundlePackageInput | null | undefined)[] | null | undefined = [],
  { name = '', description = '', icon = '💻', t = undefined, locale = 'de-DE' }: BuildBundleDraftOptions = {}
): BuildBundleDraftFromInstalledResult {
  const seenKeys = new Set<string>();
  const seenProviderKeys = new Set<string>();
  const rawItems: RawSnapshotItem[] = [];
  let archiveCount = 0;
  let wingetCount = 0;
  let excludedCount = 0;
  const providerCounts: Record<string, number> = {};

  const installedPackages = (packages || []).filter((p): p is BundlePackageInput => Boolean(p?.isInstalled));
  // Archiv-Einträge zuerst verarbeiten, damit sie Vorrang vor reinen Provider-Duplikaten haben
  installedPackages.sort((a, b) => Number(Boolean(b.inArchive)) - Number(Boolean(a.inArchive)));

  for (const pkg of installedPackages) {
    const pkgPm = String(pkg.packageManager || (pkg.wingetId ? 'winget' : ''))
      .trim()
      .toLowerCase();
    const pkgId = String(pkg.packageId || pkg.wingetId || '').trim();
    const pkgIdLower = pkgId.toLowerCase();

    if (pkg.inArchive) {
      const refId = String(pkg.archiveItemId || pkg.id || '').trim();
      if (!refId) {
        excludedCount++;
        continue;
      }
      const key = `archive:${refId}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      if (pkgIdLower && pkgPm) {
        seenProviderKeys.add(`${pkgPm}:${pkgIdLower}`);
      }
      archiveCount++;
      rawItems.push({
        source: 'archive',
        refId,
        packageId: pkgId,
        name: pkg.name || refId,
        optional: false,
      });
      continue;
    }

    if (isBundleRemoteSource(pkgPm) && pkgId) {
      const key = `${pkgPm}:${pkgIdLower}`;
      if (seenProviderKeys.has(key) || seenKeys.has(key)) continue;
      seenKeys.add(key);
      seenProviderKeys.add(key);
      if (pkgPm === 'winget') wingetCount++;
      providerCounts[pkgPm] = (providerCounts[pkgPm] || 0) + 1;
      rawItems.push({
        source: pkgPm,
        refId: '',
        packageId: pkgId,
        name: pkg.name || pkgId,
        optional: false,
      });
      continue;
    }

    excludedCount++;
  }

  const effectiveLocale = locale || 'de-DE';
  rawItems.sort((a, b) => a.name.localeCompare(b.name, effectiveLocale, { sensitivity: 'base' }));
  const items: BundleItem[] = rawItems.map((item, idx) => ({ ...item, order: idx + 1 }));

  const dateStr = new Date().toLocaleDateString(effectiveLocale);
  const resolvedName =
    String(name || '').trim() ||
    tr(t, 'bundleEditor.snapshotDefaultName', { date: dateStr }, `PC-Snapshot (${dateStr})`);
  const resolvedDesc =
    String(description || '').trim() ||
    tr(
      t,
      'bundleEditor.snapshotDefaultDesc',
      {},
      'Automatischer Snapshot der installierten Programme dieses PCs (Archiv & Paketmanager).'
    );

  return {
    draft: {
      id: '',
      name: resolvedName,
      description: resolvedDesc,
      icon: String(icon || '').trim() || '💻',
      items,
    },
    includedCount: items.length,
    archiveCount,
    wingetCount,
    providerCounts,
    excludedCount,
  };
}
