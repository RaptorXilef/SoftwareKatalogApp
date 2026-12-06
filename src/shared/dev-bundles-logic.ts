import { extractComposerJson } from './composer-parser.ts';
import { isValidDevPackageName, isValidDevVersionSpec } from './dev-projects-logic.ts';
import { normalizePythonPackageName } from './python-parser.ts';
import { compareVersions, extractVersion } from './version.ts';
import { cleanCliLines } from './winget-parser.ts';

type DevBundleManager = 'npm' | 'pnpm' | 'bun' | 'composer' | 'pip' | 'uv' | 'cargo' | 'dotnet';

export const DEV_BUNDLE_MANAGERS: readonly string[] = Object.freeze([
  'npm',
  'pnpm',
  'bun',
  'composer',
  'pip',
  'uv',
  'cargo',
  'dotnet',
]);

export const DEFAULT_DEV_BUNDLE_ICON = '🧺';
export const DEV_BUNDLE_ICON_PRESETS = Object.freeze([
  '🧺',
  '🛠️',
  '⚡',
  '🧪',
  '🐘',
  '🐍',
  '🦀',
  '📦',
  '🚀',
  '🔒',
] as const);
const DEV_BUNDLE_EXPORT_FORMAT = 'software-katalog-dev-bundle';
const DEV_BUNDLES_EXPORT_FORMAT = 'software-katalog-dev-bundles';
export const AUDIT_SUPPORTED_MANAGERS: readonly string[] = Object.freeze(['npm', 'pnpm', 'yarn', 'composer']);
type AuditSeverity = 'critical' | 'high' | 'moderate' | 'low';
export type DevBundleRegistryLabel = 'Packagist' | 'PyPI' | 'crates.io' | 'NuGet' | 'npm';
type DevBundlePackageStatus = 'missing' | 'outdated' | 'installed';
type DevBundlePackageAction = 'install' | 'update' | 'skip';
type DevBundleTranslateFn = (key: string, params?: Record<string, unknown>) => string;

export interface DevBundlePackage {
  name: string;
  version: string;
  isDev: boolean;
  optional: boolean;
}

export interface DevBundle {
  id: string;
  name: string;
  description: string;
  icon: string;
  manager: DevBundleManager;
  createdAt: number;
  updatedAt: number;
  packages: DevBundlePackage[];
}

export interface NormalizeDevBundleOptions {
  now?: number;
  fallbackId?: string;
}

export interface DevBundleExportPayload {
  format: typeof DEV_BUNDLE_EXPORT_FORMAT;
  version: 1;
  exportedAt: string;
  bundle: DevBundle;
}

export type DevBundleImportValidationResult = { valid: true; bundle: DevBundle } | { valid: false; error: string };

export type DevBundlesImportValidationResult = { valid: true; bundles: DevBundle[] } | { valid: false; error: string };

interface DevProjectScanInstalledLike {
  name?: string;
  manager?: string;
  installedVersion?: string;
  declaredRange?: string;
  scope?: string;
}

interface DevProjectScanUpdateLike {
  name?: string;
  manager?: string;
  wanted?: string;
  latest?: string;
  isMajor?: boolean;
}

export interface DevProjectScanLike {
  installed?: readonly DevProjectScanInstalledLike[];
  updates?: readonly DevProjectScanUpdateLike[];
  managers?: readonly string[];
}

export interface EvaluateDevBundleOptions {
  t?: DevBundleTranslateFn;
}

interface EvaluatedDevBundlePackage extends DevBundlePackage {
  order: number;
  key: string;
  status: DevBundlePackageStatus;
  action: DevBundlePackageAction;
  statusLabel: string;
  installedVersion: string;
  declaredRange: string;
  installedScope: string;
  targetVersion: string;
  wantedVersion: string;
  latestVersion: string;
  isMajor: boolean;
  defaultSelected: boolean;
}

interface DevBundleEvaluationSummary {
  total: number;
  presentCount: number;
  installedCount: number;
  outdatedCount: number;
  missingCount: number;
  actionableCount: number;
  statusText: string;
}

export interface DevBundleEvaluationResult {
  bundleId: string;
  manager: DevBundleManager;
  packages: EvaluatedDevBundlePackage[];
  summary: DevBundleEvaluationSummary;
}

export interface FilterableDevBundleLike {
  manager?: unknown;
  name?: unknown;
  description?: unknown;
  packages?: unknown;
}

export interface FilterDevBundlesOptions {
  detectedManagers?: readonly string[];
  showAllManagers?: boolean;
  query?: string;
}

interface DevProjectNameLike {
  name?: string;
}

export interface BuildDevBundleDraftOptions {
  project?: DevProjectNameLike | null;
  scan?: DevProjectScanLike | null;
  manager?: string;
  includeProd?: boolean;
  includeDev?: boolean;
  includeOptional?: boolean;
  pinVersions?: boolean;
  name?: string;
  description?: string;
  icon?: string;
  t?: DevBundleTranslateFn;
}

interface DevBundleDraft {
  id: string;
  name: string;
  description: string;
  icon: string;
  manager: DevBundleManager;
  packages: DevBundlePackage[];
}

export interface DevBundleDraftResult {
  draft: DevBundleDraft;
  manager: DevBundleManager;
  totalCount: number;
  prodCount: number;
  devCount: number;
  optionalCount: number;
  availableManagers: DevBundleManager[];
}

interface DevAuditCounts {
  critical: number;
  high: number;
  moderate: number;
  low: number;
  total: number;
}

interface DevAuditVulnerability {
  manager: string;
  packageName: string;
  severity: AuditSeverity;
  title: string;
  url: string;
  cve: string;
  affectedVersions: string;
  isDirect: boolean;
  fixAvailable: boolean;
  fixIsMajor: boolean;
  via: string[];
}

interface DevAuditAbandonedPackage {
  packageName: string;
  replacement: string;
}

export interface DevAuditReport {
  valid: boolean;
  manager: string;
  counts: DevAuditCounts;
  vulnerabilities: DevAuditVulnerability[];
  abandoned: DevAuditAbandonedPackage[];
  canAutoFix: boolean;
}

export interface ParseNpmAuditOptions {
  manager?: string;
}

export interface MergedDevAuditReport {
  managers: string[];
  counts: DevAuditCounts;
  vulnerabilities: DevAuditVulnerability[];
  abandoned: DevAuditAbandonedPackage[];
  fixableManagers: string[];
  canAutoFix: boolean;
}

const DEV_BUNDLE_MANAGER_SET: ReadonlySet<string> = new Set(DEV_BUNDLE_MANAGERS);
const SEVERITY_ORDER: Readonly<Record<AuditSeverity, number>> = Object.freeze({
  critical: 0,
  high: 1,
  moderate: 2,
  low: 3,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isDevBundleManager(value: string): value is DevBundleManager {
  return DEV_BUNDLE_MANAGER_SET.has(value);
}

function tr(
  translateFn: DevBundleTranslateFn | undefined,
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
 * Liefert das Oekosystem eines Paketmanagers (`node`, `php`, `python`, `rust`, `dotnet`, `cpp`).
 */
export function getDevManagerEcosystem(manager: unknown): string {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();
  if (mgr === 'npm' || mgr === 'pnpm' || mgr === 'bun' || mgr === 'yarn') return 'node';
  if (mgr === 'composer') return 'php';
  if (mgr === 'pip' || mgr === 'uv') return 'python';
  if (mgr === 'cargo') return 'rust';
  if (mgr === 'dotnet') return 'dotnet';
  if (mgr === 'vcpkg') return 'cpp';
  return mgr;
}

/**
 * Normalisiert den Vergleichsschluessel eines Pakets innerhalb eines Managers.
 */
export function normalizeDevBundlePkgKey(manager: unknown, name: unknown): string {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();
  const cleanName = String(name || '').trim();
  if (!cleanName) return '';
  if (mgr === 'pip' || mgr === 'uv') {
    return normalizePythonPackageName(cleanName);
  }
  return cleanName.toLowerCase();
}

/**
 * Liefert den Anzeigenamen der zugehoerigen Paket-Registry.
 */
export function getDevBundleRegistryLabel(manager: unknown): DevBundleRegistryLabel {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();
  if (mgr === 'composer') return 'Packagist';
  if (mgr === 'pip' || mgr === 'uv') return 'PyPI';
  if (mgr === 'cargo') return 'crates.io';
  if (mgr === 'dotnet') return 'NuGet';
  return 'npm';
}

/**
 * Normalisiert einen einzelnen Paketeintrag in einem Dev-Buendel.
 */
function normalizeDevBundlePackage(raw: unknown, manager: string): DevBundlePackage | null {
  if (!isPlainObject(raw)) return null;
  const name = String(raw.name || raw.packageName || '').trim();
  if (!name || !isValidDevPackageName(manager, name)) return null;

  const rawVer = String(raw.version ?? '').trim();
  const version = rawVer && isValidDevVersionSpec(rawVer) ? rawVer : '';

  return {
    name,
    version,
    isDev: Boolean(raw.isDev),
    optional: Boolean(raw.optional),
  };
}

/**
 * Normalisiert und dedupliziert die Paketliste eines Dev-Buendels unter Beibehaltung der Reihenfolge.
 */
export function dedupeDevBundlePackages(packages: unknown = [], manager = 'npm'): DevBundlePackage[] {
  if (!Array.isArray(packages)) return [];
  const rawList: readonly unknown[] = packages;
  const seen = new Set<string>();
  const result: DevBundlePackage[] = [];
  for (const raw of rawList) {
    const normalized = normalizeDevBundlePackage(raw, manager);
    if (!normalized) continue;
    const key = normalizeDevBundlePkgKey(manager, normalized.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
  }
  return result;
}

/**
 * Verschiebt ein Paket innerhalb der Liste (z. B. Drag & Drop oder Pfeiltasten).
 */
export function moveDevBundlePackage<T>(packages: readonly T[] = [], fromIndex: number, toIndex: number): T[] {
  const list = Array.isArray(packages) ? [...packages] : [];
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
  const [moved] = list.splice(fromIndex, 1);
  list.splice(toIndex, 0, moved);
  return list;
}

/**
 * Normalisiert ein Dev-Buendel auf das feste Schema in `data/dev-bundles.json`.
 */
export function normalizeDevBundle(
  raw: unknown,
  { now = Date.now(), fallbackId = '' }: NormalizeDevBundleOptions = {}
): DevBundle {
  const src: Record<string, unknown> = isPlainObject(raw) ? raw : {};
  const id = String(src.id || fallbackId || '').trim();
  const rawMgr = String(src.manager || '')
    .trim()
    .toLowerCase();
  const manager: DevBundleManager = isDevBundleManager(rawMgr) ? rawMgr : 'npm';
  const name =
    typeof src.name === 'string' && src.name.replace(/[\r\n\0]/g, '').trim()
      ? src.name.replace(/[\r\n\0]/g, '').trim()
      : 'Unnamed Dev Bundle';
  const description = typeof src.description === 'string' ? src.description.replace(/\0/g, '').trim() : '';
  const icon =
    typeof src.icon === 'string' && src.icon.trim()
      ? src.icon.replace(/[\r\n\0]/g, '').trim()
      : DEFAULT_DEV_BUNDLE_ICON;

  const createdRaw = Number(src.createdAt);
  const updatedRaw = Number(src.updatedAt);
  const createdAt = Number.isFinite(createdRaw) && createdRaw > 0 ? createdRaw : now;
  const updatedAt = Number.isFinite(updatedRaw) && updatedRaw > 0 ? updatedRaw : createdAt;

  return {
    id,
    name,
    description,
    icon,
    manager,
    createdAt,
    updatedAt,
    packages: dedupeDevBundlePackages(src.packages || [], manager),
  };
}

/**
 * Erstellt die Export-Nutzlast fuer ein einzelnes Dev-Buendel.
 */
export function buildExportDevBundlePayload(bundle: unknown): DevBundleExportPayload {
  return {
    format: DEV_BUNDLE_EXPORT_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    bundle: normalizeDevBundle(bundle),
  };
}

/**
 * Validiert ein importiertes Einzel-Dev-Buendel-JSON.
 */
export function validateImportDevBundlePayload(raw: unknown): DevBundleImportValidationResult {
  if (!isPlainObject(raw)) {
    return { valid: false, error: 'Invalid JSON format: Dev bundle object expected.' };
  }

  if (raw.format !== undefined && raw.format !== DEV_BUNDLE_EXPORT_FORMAT) {
    return { valid: false, error: 'Unknown dev bundle export format.' };
  }

  const candidate: Record<string, unknown> = isPlainObject(raw.bundle) ? raw.bundle : raw;

  const name = typeof candidate.name === 'string' ? candidate.name.replace(/[\r\n\0]/g, '').trim() : '';
  if (!name) {
    return { valid: false, error: 'Dev bundle name is missing or empty.' };
  }

  const manager = String(candidate.manager || '')
    .trim()
    .toLowerCase();
  if (!isDevBundleManager(manager)) {
    return { valid: false, error: `Unsupported dev bundle manager: "${String(candidate.manager || '')}".` };
  }

  if (!Array.isArray(candidate.packages)) {
    return { valid: false, error: 'Dev bundle does not contain a valid packages array.' };
  }

  const rawPackages: readonly unknown[] = candidate.packages;
  for (let i = 0; i < rawPackages.length; i++) {
    const rawPkg = rawPackages[i];
    if (!normalizeDevBundlePackage(rawPkg, manager)) {
      return {
        valid: false,
        error: `Package #${i + 1} has an invalid name for ${manager}.`,
      };
    }
  }

  const normalizedPackages = dedupeDevBundlePackages(rawPackages, manager);
  if (rawPackages.length > 0 && normalizedPackages.length === 0) {
    return { valid: false, error: 'No valid packages found in the imported dev bundle.' };
  }

  return {
    valid: true,
    bundle: normalizeDevBundle({
      ...candidate,
      name,
      manager,
      packages: normalizedPackages,
    }),
  };
}

/**
 * Validiert Einzel- und Mehrfach-Dev-Buendel-Exporte beim JSON-Import.
 */
export function validateImportDevBundlesPayload(raw: unknown): DevBundlesImportValidationResult {
  if (Array.isArray(raw)) {
    const rawList: readonly unknown[] = raw;
    if (rawList.length === 0) {
      return { valid: false, error: 'JSON file does not contain any dev bundles.' };
    }
    const bundles: DevBundle[] = [];
    for (let i = 0; i < rawList.length; i++) {
      const check = validateImportDevBundlePayload(rawList[i]);
      if (!check.valid) {
        return {
          valid: false,
          error: `Dev bundle #${i + 1}: ${'error' in check ? check.error : 'Invalid dev bundle.'}`,
        };
      }
      bundles.push(check.bundle);
    }
    return { valid: true, bundles };
  }

  if (!isRecord(raw)) {
    return { valid: false, error: 'Invalid JSON format: Dev bundle object expected.' };
  }

  if (raw.format !== undefined && raw.format !== DEV_BUNDLE_EXPORT_FORMAT && raw.format !== DEV_BUNDLES_EXPORT_FORMAT) {
    return { valid: false, error: 'Unknown dev bundle export format.' };
  }

  if (raw.format === DEV_BUNDLES_EXPORT_FORMAT || Array.isArray(raw.bundles)) {
    if (!Array.isArray(raw.bundles) || raw.bundles.length === 0) {
      return { valid: false, error: 'JSON file does not contain a valid dev bundles list.' };
    }
    const rawBundles: readonly unknown[] = raw.bundles;
    const bundles: DevBundle[] = [];
    for (let i = 0; i < rawBundles.length; i++) {
      const check = validateImportDevBundlePayload(rawBundles[i]);
      if (!check.valid) {
        return {
          valid: false,
          error: `Dev bundle #${i + 1}: ${'error' in check ? check.error : 'Invalid dev bundle.'}`,
        };
      }
      bundles.push(check.bundle);
    }
    return { valid: true, bundles };
  }

  const single = validateImportDevBundlePayload(raw);
  if (!single.valid) {
    return { valid: false, error: 'error' in single ? single.error : 'Invalid dev bundle.' };
  }
  return { valid: true, bundles: [single.bundle] };
}

/**
 * Loest ID-Kollisionen beim Import eines Dev-Buendels auf.
 */
export function resolveImportedDevBundleId(
  importedId: unknown,
  existingIds: ReadonlySet<string> | Iterable<string> | null | undefined,
  generateId: () => string
): string {
  const used = existingIds instanceof Set ? existingIds : new Set(existingIds || []);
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

/**
 * Vergleicht jedes Paket eines Dev-Buendels mit dem Scan des geoeffneten Projekts.
 */
export function evaluateDevBundleForProject(
  bundle: unknown,
  projectScan: DevProjectScanLike | null | undefined = null,
  { t = undefined }: EvaluateDevBundleOptions = {}
): DevBundleEvaluationResult {
  const normalized = normalizeDevBundle(bundle);
  const targetEco = getDevManagerEcosystem(normalized.manager);
  const installedList = Array.isArray(projectScan?.installed) ? projectScan.installed : [];
  const updatesList = Array.isArray(projectScan?.updates) ? projectScan.updates : [];

  const installedExact = new Map<string, DevProjectScanInstalledLike>();
  const installedEco = new Map<string, DevProjectScanInstalledLike>();
  for (const pkg of installedList) {
    if (!pkg?.name) continue;
    const mgr = String(pkg.manager || '')
      .trim()
      .toLowerCase();
    const key = normalizeDevBundlePkgKey(normalized.manager, pkg.name);
    if (!key) continue;
    if (mgr === normalized.manager) {
      if (!installedExact.has(key)) installedExact.set(key, pkg);
    } else if (getDevManagerEcosystem(mgr) === targetEco) {
      if (!installedEco.has(key)) installedEco.set(key, pkg);
    }
  }

  const updateExact = new Map<string, DevProjectScanUpdateLike>();
  const updateEco = new Map<string, DevProjectScanUpdateLike>();
  for (const upd of updatesList) {
    if (!upd?.name) continue;
    const mgr = String(upd.manager || '')
      .trim()
      .toLowerCase();
    const key = normalizeDevBundlePkgKey(normalized.manager, upd.name);
    if (!key) continue;
    if (mgr === normalized.manager) {
      if (!updateExact.has(key)) updateExact.set(key, upd);
    } else if (getDevManagerEcosystem(mgr) === targetEco) {
      if (!updateEco.has(key)) updateEco.set(key, upd);
    }
  }

  let installedCount = 0;
  let outdatedCount = 0;
  let missingCount = 0;

  const evaluatedPackages: EvaluatedDevBundlePackage[] = normalized.packages.map((pkg, idx) => {
    const key = normalizeDevBundlePkgKey(normalized.manager, pkg.name);
    const matchedInstalled = installedExact.get(key) || installedEco.get(key) || null;
    const matchedUpdate = updateExact.get(key) || updateEco.get(key) || null;

    const installedVersion = String(matchedInstalled?.installedVersion || '').trim();
    const declaredRange = String(matchedInstalled?.declaredRange || '').trim();
    const installedScope = String(matchedInstalled?.scope || '').trim();

    let status: DevBundlePackageStatus = 'missing';
    let action: DevBundlePackageAction = 'install';
    let targetVersion = pkg.version || '';
    let wantedVersion = '';
    let latestVersion = '';
    let isMajor = false;

    if (matchedInstalled) {
      const requestedSemver = pkg.version ? extractVersion(pkg.version) : null;
      const installedSemver = installedVersion ? extractVersion(installedVersion) : null;
      const requestedNewerThanInstalled = Boolean(
        requestedSemver && installedSemver && compareVersions(requestedSemver, installedSemver, 3) > 0
      );

      if (matchedUpdate || requestedNewerThanInstalled) {
        status = 'outdated';
        action = 'update';
        wantedVersion = String(matchedUpdate?.wanted || '').trim();
        latestVersion = String(matchedUpdate?.latest || '').trim();
        targetVersion = pkg.version || latestVersion || wantedVersion || '';
        isMajor = Boolean(matchedUpdate?.isMajor);
        outdatedCount++;
      } else {
        status = 'installed';
        action = 'skip';
        targetVersion = '';
        installedCount++;
      }
    } else {
      missingCount++;
    }

    let statusLabel = `⬇️ ${tr(t, 'dev.bundles.statusMissing', {}, 'Missing')}`;
    if (status === 'installed') {
      statusLabel = `✅ ${tr(t, 'dev.bundles.statusInstalled', {}, 'Installed')}`;
    } else if (status === 'outdated') {
      statusLabel = `⬆️ ${tr(t, 'dev.bundles.statusOutdated', {}, 'Outdated')}`;
    }

    return {
      ...pkg,
      order: idx + 1,
      key,
      status,
      action,
      statusLabel,
      installedVersion,
      declaredRange,
      installedScope,
      targetVersion,
      wantedVersion,
      latestVersion,
      isMajor,
      defaultSelected: status !== 'installed' && !pkg.optional,
    };
  });

  const total = evaluatedPackages.length;
  const presentCount = installedCount + outdatedCount;
  const actionableCount = outdatedCount + missingCount;

  const statusText =
    total === 0
      ? tr(t, 'dev.bundles.noPackagesYet', {}, 'No packages yet')
      : tr(
          t,
          'dev.bundles.presentOfTotal',
          { present: presentCount, total },
          `${presentCount} of ${total} packages present in project`
        );

  return {
    bundleId: normalized.id,
    manager: normalized.manager,
    packages: evaluatedPackages,
    summary: {
      total,
      presentCount,
      installedCount,
      outdatedCount,
      missingCount,
      actionableCount,
      statusText,
    },
  };
}

/**
 * Prueft, ob ein Dev-Buendel zu den erkannten Managern des Projekts passt.
 */
function isDevBundleCompatibleWithManagers(bundleManager: unknown, detectedManagers: readonly string[] = []): boolean {
  const cleanBundleMgr = String(bundleManager || '')
    .trim()
    .toLowerCase();
  const detected = (Array.isArray(detectedManagers) ? detectedManagers : [])
    .map((m) =>
      String(m || '')
        .trim()
        .toLowerCase()
    )
    .filter(Boolean);
  if (detected.length === 0) return true;
  if (detected.includes(cleanBundleMgr)) return true;
  if (detected.includes('yarn') && cleanBundleMgr === 'npm') return true;
  return false;
}

/**
 * Filtert Dev-Buendel fuer die Anzeige im DEV-Workspace-Subtab.
 */
export function filterDevBundlesForProject<T extends FilterableDevBundleLike>(
  bundles: readonly (T | null | undefined)[] = [],
  { detectedManagers = [], showAllManagers = false, query = '' }: FilterDevBundlesOptions = {}
): T[] {
  const terms = String(query || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  return (Array.isArray(bundles) ? bundles : []).filter((b): b is T => {
    if (!b) return false;
    if (!showAllManagers && !isDevBundleCompatibleWithManagers(b.manager, detectedManagers)) {
      return false;
    }
    if (terms.length === 0) return true;
    const rawPackages: readonly unknown[] = Array.isArray(b.packages) ? b.packages : [];
    const pkgNames = rawPackages.map((p) => (isRecord(p) ? String(p.name || '') : '')).join(' ');
    const hay =
      `${String(b.name || '')} ${String(b.description || '')} ${String(b.manager || '')} ${pkgNames}`.toLowerCase();
    return terms.every((term) => hay.includes(term));
  });
}

/**
 * Erstellt aus den direkten Paketen eines Projekts einen vorausgefuellten Dev-Buendel-Entwurf.
 */
export function buildDevBundleDraftFromProject({
  project = null,
  scan = null,
  manager = '',
  includeProd = true,
  includeDev = true,
  includeOptional = false,
  pinVersions = false,
  name = '',
  description = '',
  icon = '📸',
  t = undefined,
}: BuildDevBundleDraftOptions = {}): DevBundleDraftResult {
  const rawInstalled = Array.isArray(scan?.installed) ? scan.installed : [];
  const rawManagers = Array.isArray(scan?.managers) ? scan.managers : [];

  const availableSet = new Set<DevBundleManager>();
  for (const m of rawManagers) {
    const clean = String(m || '')
      .trim()
      .toLowerCase();
    const mapped = clean === 'yarn' ? 'npm' : clean;
    if (isDevBundleManager(mapped)) availableSet.add(mapped);
  }
  for (const pkg of rawInstalled) {
    const clean = String(pkg?.manager || '')
      .trim()
      .toLowerCase();
    const mapped = clean === 'yarn' ? 'npm' : clean;
    if (isDevBundleManager(mapped)) availableSet.add(mapped);
  }

  const availableManagers: DevBundleManager[] = [...availableSet];
  const requestedMgr = String(manager || '')
    .trim()
    .toLowerCase();
  const mappedRequested = requestedMgr === 'yarn' ? 'npm' : requestedMgr;
  const effectiveManager: DevBundleManager = isDevBundleManager(mappedRequested)
    ? mappedRequested
    : availableManagers[0] || 'npm';
  const effectiveEco = getDevManagerEcosystem(effectiveManager);

  const matchingInstalled = rawInstalled.filter((pkg) => {
    const mgr = String(pkg?.manager || '')
      .trim()
      .toLowerCase();
    if (mgr === effectiveManager) return true;
    return getDevManagerEcosystem(mgr) === effectiveEco;
  });

  const packages: DevBundlePackage[] = [];
  const seen = new Set<string>();
  let prodCount = 0;
  let devCount = 0;
  let optionalCount = 0;

  for (const pkg of matchingInstalled) {
    const scope = String(pkg?.scope || 'prod')
      .trim()
      .toLowerCase();
    const isDev = scope === 'dev';
    const isOptional = scope === 'optional';
    if (isDev && !includeDev) continue;
    if (isOptional && !includeOptional) continue;
    if (!isDev && !isOptional && !includeProd) continue;

    const cleanName = String(pkg?.name || '').trim();
    if (!cleanName || !isValidDevPackageName(effectiveManager, cleanName)) continue;
    const key = normalizeDevBundlePkgKey(effectiveManager, cleanName);
    if (!key || seen.has(key)) continue;
    seen.add(key);

    let version = '';
    if (pinVersions) {
      const candidateVer = String(pkg?.installedVersion || pkg?.declaredRange || '').trim();
      if (candidateVer && isValidDevVersionSpec(candidateVer)) {
        version = candidateVer;
      }
    }

    if (isDev) devCount++;
    else if (isOptional) optionalCount++;
    else prodCount++;

    packages.push({
      name: cleanName,
      version,
      isDev,
      optional: isOptional,
    });
  }

  packages.sort((a, b) => Number(a.isDev) - Number(b.isDev) || a.name.localeCompare(b.name));

  const projectName = String(project?.name || '').trim() || 'Project';
  const resolvedName =
    String(name || '').trim() ||
    tr(t, 'dev.bundleEditor.snapshotDefaultName', { project: projectName }, `${projectName} Stack`);
  const resolvedDesc =
    String(description || '').trim() ||
    tr(
      t,
      'dev.bundleEditor.snapshotDefaultDesc',
      { project: projectName, manager: effectiveManager },
      `Snapshot created from project ${projectName} (${effectiveManager}).`
    );

  return {
    draft: {
      id: '',
      name: resolvedName,
      description: resolvedDesc,
      icon: String(icon || '').trim() || '📸',
      manager: effectiveManager,
      packages,
    },
    manager: effectiveManager,
    totalCount: packages.length,
    prodCount,
    devCount,
    optionalCount,
    availableManagers,
  };
}

/**
 * Normalisiert Schweregrade aus npm/pnpm/Composer Audits auf `critical | high | moderate | low`.
 */
function normalizeAuditSeverity(raw: unknown): AuditSeverity {
  const low = String(raw || '')
    .trim()
    .toLowerCase();
  if (low === 'critical') return 'critical';
  if (low === 'high') return 'high';
  if (low === 'moderate' || low === 'medium') return 'moderate';
  if (low === 'low' || low === 'info') return 'low';
  return 'moderate';
}

function extractAuditJsonObject(rawText: string | null | undefined): unknown {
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

function buildEmptyAuditCounts(): DevAuditCounts {
  return { critical: 0, high: 0, moderate: 0, low: 0, total: 0 };
}

function tallyAuditCounts(vulnerabilities: readonly { severity: unknown }[]): DevAuditCounts {
  const counts = buildEmptyAuditCounts();
  for (const v of vulnerabilities) {
    const sev = normalizeAuditSeverity(v.severity);
    counts[sev] += 1;
    counts.total += 1;
  }
  return counts;
}

/**
 * Parst `npm audit --json` (v7+ `vulnerabilities` & v6/pnpm `advisories`).
 */
export function parseNpmAuditJson(
  rawText: string | null | undefined,
  { manager = 'npm' }: ParseNpmAuditOptions = {}
): DevAuditReport {
  const canAutoFix = manager === 'npm';
  if (manager === 'yarn' && typeof rawText === 'string' && rawText.trim()) {
    const lines = cleanCliLines(rawText.replace(/^\uFEFF/, ''));
    const yarnVulns: DevAuditVulnerability[] = [];
    const seenYarn = new Set<string>();
    let recognizedYarnAudit = false;

    for (const line of lines) {
      let item: unknown;
      try {
        item = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isRecord(item)) continue;
      if (item.type === 'auditSummary') {
        recognizedYarnAudit = true;
      } else if (item.type === 'auditAdvisory' && isRecord(item.data) && isRecord(item.data.advisory)) {
        recognizedYarnAudit = true;
        const adv = item.data.advisory;
        const packageName = String(adv.module_name || '').trim();
        if (!packageName) continue;
        const dedupeKey = `${packageName}:${String(adv.id || adv.title || '')}`;
        if (seenYarn.has(dedupeKey)) continue;
        seenYarn.add(dedupeKey);
        const cves: readonly unknown[] = Array.isArray(adv.cves) ? adv.cves.filter(Boolean) : [];
        const patched = String(adv.patched_versions || '').trim();
        yarnVulns.push({
          manager: 'yarn',
          packageName,
          severity: normalizeAuditSeverity(adv.severity),
          title: String(adv.title || adv.overview || `Vulnerability in ${packageName}`).trim(),
          url: String(adv.url || '').trim(),
          cve: cves[0] ? String(cves[0]).trim() : '',
          affectedVersions: String(adv.vulnerable_versions || '').trim(),
          isDirect: true,
          fixAvailable: Boolean(patched && patched !== '<0.0.0'),
          fixIsMajor: false,
          via: [],
        });
      }
    }

    if (recognizedYarnAudit) {
      yarnVulns.sort(
        (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.packageName.localeCompare(b.packageName)
      );
      return {
        valid: true,
        manager: 'yarn',
        counts: tallyAuditCounts(yarnVulns),
        vulnerabilities: yarnVulns,
        abandoned: [],
        canAutoFix: false,
      };
    }
  }

  const parsed = extractAuditJsonObject(rawText);
  if (!isPlainObject(parsed)) {
    return {
      valid: false,
      manager,
      counts: buildEmptyAuditCounts(),
      vulnerabilities: [],
      abandoned: [],
      canAutoFix,
    };
  }

  const vulnerabilities: DevAuditVulnerability[] = [];

  if (isPlainObject(parsed.vulnerabilities)) {
    for (const [pkgKey, entry] of Object.entries(parsed.vulnerabilities)) {
      if (!isRecord(entry)) continue;
      const packageName = String(entry.name || pkgKey || '').trim();
      if (!packageName) continue;

      const severity = normalizeAuditSeverity(entry.severity);
      const viaList: readonly unknown[] = Array.isArray(entry.via) ? entry.via : [];
      const advisoryObjs = viaList.filter((v): v is Record<string, unknown> => isRecord(v));
      const viaNames = viaList.filter((v): v is string => typeof v === 'string').map((v) => v.trim());

      const primaryAdv = advisoryObjs[0] || null;
      const title =
        advisoryObjs
          .map((a) => String(a.title || '').trim())
          .filter(Boolean)
          .join(' / ') ||
        (viaNames.length > 0 ? `Transitive via ${viaNames.join(', ')}` : `Vulnerability in ${packageName}`);
      const url = String(primaryAdv?.url || '').trim();
      const range = String(primaryAdv?.range || entry.range || '').trim();
      const fixRaw = entry.fixAvailable;
      const fixAvailable = Boolean(fixRaw);
      const fixIsMajor = Boolean(isRecord(fixRaw) && fixRaw.isSemVerMajor);

      vulnerabilities.push({
        manager,
        packageName,
        severity,
        title,
        url,
        cve: '',
        affectedVersions: range,
        isDirect: Boolean(entry.isDirect),
        fixAvailable,
        fixIsMajor,
        via: viaNames,
      });
    }
  } else if (isRecord(parsed.advisories)) {
    for (const adv of Object.values(parsed.advisories)) {
      if (!isRecord(adv)) continue;
      const packageName = String(adv.module_name || adv.name || '').trim();
      if (!packageName) continue;
      const cves: readonly unknown[] = Array.isArray(adv.cves) ? adv.cves.filter(Boolean) : [];
      const patched = String(adv.patched_versions || '').trim();
      vulnerabilities.push({
        manager,
        packageName,
        severity: normalizeAuditSeverity(adv.severity),
        title: String(adv.title || adv.overview || `Vulnerability in ${packageName}`).trim(),
        url: String(adv.url || '').trim(),
        cve: cves[0] ? String(cves[0]).trim() : '',
        affectedVersions: String(adv.vulnerable_versions || '').trim(),
        isDirect: true,
        fixAvailable: Boolean(patched && patched !== '<0.0.0'),
        fixIsMajor: false,
        via: [],
      });
    }
  } else if (!parsed.metadata && !parsed.auditReportVersion) {
    return {
      valid: false,
      manager,
      counts: buildEmptyAuditCounts(),
      vulnerabilities: [],
      abandoned: [],
      canAutoFix,
    };
  }

  vulnerabilities.sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.packageName.localeCompare(b.packageName)
  );

  return {
    valid: true,
    manager,
    counts: tallyAuditCounts(vulnerabilities),
    vulnerabilities,
    abandoned: [],
    canAutoFix,
  };
}

/**
 * Parst `composer audit --format=json` inkl. Advisories & verlassener Pakete (`abandoned`).
 */
export function parseComposerAuditJson(rawText: string | null | undefined): DevAuditReport {
  const parsed = extractComposerJson(rawText);
  if (!isPlainObject(parsed)) {
    return {
      valid: false,
      manager: 'composer',
      counts: buildEmptyAuditCounts(),
      vulnerabilities: [],
      abandoned: [],
      canAutoFix: true,
    };
  }

  const vulnerabilities: DevAuditVulnerability[] = [];
  const rawAdvisories = parsed.advisories;

  if (isRecord(rawAdvisories)) {
    let groups: Array<[string, unknown]>;
    if (Array.isArray(rawAdvisories)) {
      const advisoryList: readonly unknown[] = rawAdvisories;
      groups = advisoryList.map((adv): [string, unknown] => [
        String(isRecord(adv) ? adv.packageName || '' : '').trim(),
        [adv],
      ]);
    } else {
      groups = Object.entries(rawAdvisories);
    }

    for (const [pkgKey, listOrObj] of groups) {
      const items: readonly unknown[] = Array.isArray(listOrObj) ? listOrObj : isRecord(listOrObj) ? [listOrObj] : [];
      for (const adv of items) {
        if (!isRecord(adv)) continue;
        const packageName = String(adv.packageName || pkgKey || '').trim();
        if (!packageName) continue;
        vulnerabilities.push({
          manager: 'composer',
          packageName,
          severity: normalizeAuditSeverity(adv.severity),
          title: String(adv.title || `Advisory ${String(adv.advisoryId || '')}`).trim(),
          url: String(adv.link || adv.url || '').trim(),
          cve: String(adv.cve || adv.advisoryId || '').trim(),
          affectedVersions: String(adv.affectedVersions || '').trim(),
          isDirect: true,
          fixAvailable: true,
          fixIsMajor: false,
          via: [],
        });
      }
    }
  }

  const abandoned: DevAuditAbandonedPackage[] = [];
  if (isPlainObject(parsed.abandoned)) {
    for (const [pkgName, replacement] of Object.entries(parsed.abandoned)) {
      const cleanName = String(pkgName || '').trim();
      if (!cleanName) continue;
      abandoned.push({
        packageName: cleanName,
        replacement: typeof replacement === 'string' ? replacement.trim() : '',
      });
    }
  }

  vulnerabilities.sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.packageName.localeCompare(b.packageName)
  );

  return {
    valid: true,
    manager: 'composer',
    counts: tallyAuditCounts(vulnerabilities),
    vulnerabilities,
    abandoned,
    canAutoFix: true,
  };
}

/**
 * Fuehrt Audit-Berichte mehrerer Paketmanager eines Projekts zusammen.
 */
export function mergeDevAuditReports(
  reports: readonly (DevAuditReport | null | undefined)[] = []
): MergedDevAuditReport {
  const managers: string[] = [];
  const vulnerabilities: DevAuditVulnerability[] = [];
  const abandoned: DevAuditAbandonedPackage[] = [];
  const fixableManagers: string[] = [];

  for (const rep of Array.isArray(reports) ? reports : []) {
    if (!rep?.valid) continue;
    managers.push(rep.manager);
    vulnerabilities.push(...(rep.vulnerabilities || []));
    abandoned.push(...(rep.abandoned || []));
    if (rep.canAutoFix && (rep.counts?.total || 0) > 0) {
      fixableManagers.push(rep.manager);
    }
  }

  vulnerabilities.sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.packageName.localeCompare(b.packageName)
  );

  return {
    managers,
    counts: tallyAuditCounts(vulnerabilities),
    vulnerabilities,
    abandoned,
    fixableManagers,
    canAutoFix: fixableManagers.length > 0,
  };
}
