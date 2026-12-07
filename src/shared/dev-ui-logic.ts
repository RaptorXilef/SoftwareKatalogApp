export type DevSearchManagerId =
  | 'npm'
  | 'pnpm'
  | 'bun'
  | 'yarn'
  | 'composer'
  | 'uv'
  | 'pip'
  | 'cargo'
  | 'dotnet'
  | 'vcpkg';

export interface DevManagerMeta {
  readonly id: string;
  readonly label: string;
  readonly badgeClass: string;
  readonly supportsDevScope: boolean;
  readonly supportsToggleScope: boolean;
  readonly supportsUninstall: boolean;
}

export interface OrderedSearchManager extends DevManagerMeta {
  detected: boolean;
}

export interface DevManagerFilterOption {
  id: string;
  label: string;
  badgeClass: string;
  isAll: boolean;
  installedCount: number;
  updatesCount: number;
  depsCount: number;
  totalCount: number;
}

export interface DevUpdateKeyInput {
  manager?: unknown;
  name?: unknown;
}

export interface DevUpdateEntry {
  manager?: string;
  name?: string;
  scope?: string;
  current?: string;
  wanted?: string;
  latest?: string;
  description?: string;
  hasWantedUpdate?: boolean;
  isMajor?: boolean;
  semverOptions?: {
    patch?: string;
    minor?: string;
    major?: string;
  };
}

export interface DevInstalledPackage {
  manager?: string;
  name?: string;
  scope?: string;
  declaredRange?: string;
  installedVersion?: string;
  description?: string;
}

export interface DevDependencyEntry {
  manager?: string;
  name?: string;
  version?: string;
  scope?: string;
  direct?: boolean;
  license?: string;
  homepage?: string;
  requiredBy?: string[];
  requires?: string[];
}

export interface DevProjectScan {
  success?: boolean;
  hasCheckedUpdates?: boolean;
  managers?: string[];
  installed?: DevInstalledPackage[];
  dependencies?: DevDependencyEntry[];
  updates?: DevUpdateEntry[];
  unavailable?: boolean;
  error?: string;
}

export interface DevProjectScanSummary {
  hasScan: boolean;
  hasCheckedUpdates: boolean;
  managers: string[];
  directCount: number;
  depsCount: number;
  updatesCount: number;
  compatibleUpdatesCount: number;
  majorUpdatesCount: number;
  unavailable: boolean;
  error: string;
}

export interface DevProjectItem {
  id?: string;
  name?: string;
  path?: string;
  projectType?: string;
  notes?: string;
  createdAt?: number;
}

export type DevProjectSortMode = 'name-asc' | 'name-desc' | 'updates-desc' | 'recent';

export const DEFAULT_DEV_PROJECT_SORT_MODE: DevProjectSortMode = 'name-asc';
export const DEV_PROJECT_TYPE_FILTER_ALL = 'all';
export const DEV_PROJECT_TYPE_FILTER_NONE = '__none__';

export interface FilterAndSortDevProjectsOptions {
  query?: string;
  projectTypeFilter?: string;
  sortMode?: DevProjectSortMode | string;
  scanByProjectId?: Record<string, DevProjectScan | null | undefined>;
  locale?: string;
}

export interface FilterDevUpdatesOptions {
  managerFilter?: string;
  query?: string;
}

export interface FilterDevInstalledOptions {
  managerFilter?: string;
  scopeFilter?: string;
  query?: string;
}

export interface FilterDevDependenciesOptions {
  managerFilter?: string;
  directFilter?: string;
  query?: string;
}

export interface BuildDevDependencyTreeOptions extends FilterDevDependenciesOptions {
  maxNodes?: number;
}

interface DevDependencyTreeNode {
  nodeKey: string;
  pathKey: string;
  manager: string;
  name: string;
  version: string;
  scope: string;
  direct: boolean;
  license: string;
  homepage: string;
  cyclic: boolean;
  missing: boolean;
  matched: boolean;
  children: DevDependencyTreeNode[];
}

export interface DevDependencyTreeResult {
  roots: DevDependencyTreeNode[];
  truncated: boolean;
  totalVisited: number;
}

export interface BuildDevDependencyGraphOptions extends FilterDevDependenciesOptions {
  projectName?: string;
  focusNodeKey?: string;
  maxNodes?: number;
}

export interface DevDependencyGraphNode {
  id: string;
  kind: 'project' | 'package';
  name: string;
  manager: string;
  version: string;
  license: string;
  direct: boolean;
  scope: string;
  level: number;
  x: number;
  y: number;
  w: number;
  h: number;
  requiredBy: string[];
  requires: string[];
}

export interface DevDependencyGraphEdge {
  from: string;
  to: string;
  cyclic: boolean;
}

interface DevDependencyGraphFocusOption {
  nodeKey: string;
  name: string;
  manager: string;
  version: string;
}

export interface DevDependencyGraphResult {
  nodes: DevDependencyGraphNode[];
  edges: DevDependencyGraphEdge[];
  width: number;
  height: number;
  maxLevel: number;
  totalFilteredCount: number;
  truncated: boolean;
  exceedsLimit: boolean;
  focusOptions: DevDependencyGraphFocusOption[];
  focusNodeKey: string;
}

interface TreeVisitResult {
  node: DevDependencyTreeNode;
  hasMatchInSubtree: boolean;
}

interface GraphColumnItem {
  id: string;
  kind: 'project' | 'package';
  dep?: DevDependencyEntry;
}

export const DEV_SEARCH_MANAGERS: readonly DevSearchManagerId[] = Object.freeze([
  'npm',
  'pnpm',
  'bun',
  'yarn',
  'composer',
  'uv',
  'pip',
  'cargo',
  'dotnet',
  'vcpkg',
] as const);

const DEV_MANAGER_META: Readonly<Record<DevSearchManagerId, DevManagerMeta>> = Object.freeze({
  npm: {
    id: 'npm',
    label: 'npm',
    badgeClass: 'is-npm',
    supportsDevScope: true,
    supportsToggleScope: true,
    supportsUninstall: true,
  },
  pnpm: {
    id: 'pnpm',
    label: 'pnpm',
    badgeClass: 'is-pnpm',
    supportsDevScope: true,
    supportsToggleScope: true,
    supportsUninstall: true,
  },
  bun: {
    id: 'bun',
    label: 'Bun',
    badgeClass: 'is-bun',
    supportsDevScope: true,
    supportsToggleScope: true,
    supportsUninstall: true,
  },
  yarn: {
    id: 'yarn',
    label: 'Yarn',
    badgeClass: 'is-yarn',
    supportsDevScope: true,
    supportsToggleScope: true,
    supportsUninstall: true,
  },
  composer: {
    id: 'composer',
    label: 'Composer',
    badgeClass: 'is-composer',
    supportsDevScope: true,
    supportsToggleScope: true,
    supportsUninstall: true,
  },
  uv: {
    id: 'uv',
    label: 'uv',
    badgeClass: 'is-uv',
    supportsDevScope: true,
    supportsToggleScope: true,
    supportsUninstall: true,
  },
  pip: {
    id: 'pip',
    label: 'Python (pip)',
    badgeClass: 'is-pip',
    supportsDevScope: false,
    supportsToggleScope: false,
    supportsUninstall: true,
  },
  cargo: {
    id: 'cargo',
    label: 'Cargo',
    badgeClass: 'is-cargo',
    supportsDevScope: true,
    supportsToggleScope: true,
    supportsUninstall: true,
  },
  dotnet: {
    id: 'dotnet',
    label: 'NuGet (.NET)',
    badgeClass: 'is-dotnet',
    supportsDevScope: false,
    supportsToggleScope: false,
    supportsUninstall: true,
  },
  vcpkg: {
    id: 'vcpkg',
    label: 'vcpkg',
    badgeClass: 'is-vcpkg',
    supportsDevScope: false,
    supportsToggleScope: false,
    supportsUninstall: false,
  },
});

function isDevSearchManagerId(id: string): id is DevSearchManagerId {
  return Object.hasOwn(DEV_MANAGER_META, id);
}

/**
 * Extracts the final folder name from a Windows or POSIX directory path without Node builtins.
 */
export function getProjectFolderBaseName(rawPath: unknown): string {
  const clean = String(rawPath || '')
    .trim()
    .replace(/[\\/]+$/, '');
  if (!clean) return '';
  if (/^[A-Za-z]:$/.test(clean)) return clean;
  const parts = clean.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? clean;
}

/**
 * Shortens long project paths in the middle while preserving root and final segments.
 */
export function shortenProjectPath(rawPath: unknown, maxLen = 46): string {
  const clean = String(rawPath || '').trim();
  if (!clean || clean.length <= maxLen) return clean;

  const sep = clean.includes('\\') && !clean.includes('/') ? '\\' : '/';
  const isUnc = clean.startsWith('\\\\');
  const isPosixRoot = clean.startsWith('/');
  const segments = clean.split(/[\\/]+/).filter(Boolean);
  if (segments.length <= 2) {
    const keepHead = Math.max(8, Math.floor((maxLen - 3) / 2));
    const keepTail = Math.max(8, maxLen - 3 - keepHead);
    return `${clean.slice(0, keepHead)}...${clean.slice(-keepTail)}`;
  }

  const firstSegment = segments[0] ?? '';
  const prefix = isUnc ? `\\\\${firstSegment}` : isPosixRoot ? `/${firstSegment}` : firstSegment;
  const lastTwo = segments.slice(-2).join(sep);
  const candidateTwo = `${prefix}${sep}...${sep}${lastTwo}`;
  if (candidateTwo.length <= maxLen) return candidateTwo;

  const lastOne = segments[segments.length - 1] ?? '';
  const candidateOne = `${prefix}${sep}...${sep}${lastOne}`;
  if (candidateOne.length <= maxLen) return candidateOne;

  const availableTail = Math.max(8, maxLen - prefix.length - 5);
  return `${prefix}${sep}...${lastOne.slice(-availableTail)}`;
}

/**
 * Returns display and capability metadata for a dev package manager.
 */
export function getDevManagerMeta(manager: unknown): DevManagerMeta {
  const id = String(manager || '')
    .trim()
    .toLowerCase();
  if (id && isDevSearchManagerId(id)) {
    return DEV_MANAGER_META[id];
  }
  return {
    id: id || 'unknown',
    label: id || 'unknown',
    badgeClass: id ? `is-${id}` : '',
    supportsDevScope: false,
    supportsToggleScope: false,
    supportsUninstall: true,
  };
}

/**
 * Orders detected project managers first, followed by all other supported dev package managers.
 */
export function getOrderedSearchManagers(detectedManagers: readonly string[] = []): OrderedSearchManager[] {
  const detectedClean: OrderedSearchManager[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(detectedManagers) ? detectedManagers : []) {
    const id = String(raw || '')
      .trim()
      .toLowerCase();
    if (!id || seen.has(id) || !isDevSearchManagerId(id)) continue;
    seen.add(id);
    const meta = getDevManagerMeta(id);
    detectedClean.push({ ...meta, detected: true });
  }

  const remaining: OrderedSearchManager[] = [];
  for (const id of DEV_SEARCH_MANAGERS) {
    if (seen.has(id)) continue;
    seen.add(id);
    const meta = getDevManagerMeta(id);
    remaining.push({ ...meta, detected: false });
  }

  return [...detectedClean, ...remaining];
}

/**
 * Normalisiert den aktiven Paketmanager-Filter gegen die im Projekt erkannten Manager.
 */
export function normalizeDevManagerFilter(requestedFilter: unknown, detectedManagers: readonly string[] = []): string {
  const clean = String(requestedFilter || 'all')
    .trim()
    .toLowerCase();
  if (!clean || clean === 'all') return 'all';
  const normalizedDetected = (Array.isArray(detectedManagers) ? detectedManagers : [])
    .map((m) =>
      String(m || '')
        .trim()
        .toLowerCase()
    )
    .filter(Boolean);
  return normalizedDetected.includes(clean) ? clean : 'all';
}

/**
 * Erzeugt Filter-Optionen ("Alle" + erkannte Projekt-Manager) inkl. konsistenter Treffer-Zaehler.
 */
export function buildDevManagerFilterOptions(scan: DevProjectScan | null | undefined): DevManagerFilterOption[] {
  const installed = Array.isArray(scan?.installed) ? scan.installed : [];
  const updates = Array.isArray(scan?.updates) ? scan.updates : [];
  const dependencies = Array.isArray(scan?.dependencies) ? scan.dependencies : [];

  const managerOrder: string[] = [];
  const seen = new Set<string>();
  const addMgr = (raw: unknown): void => {
    const id = String(raw || '')
      .trim()
      .toLowerCase();
    if (!id || seen.has(id)) return;
    seen.add(id);
    managerOrder.push(id);
  };

  for (const m of Array.isArray(scan?.managers) ? scan.managers : []) addMgr(m);
  for (const p of installed) addMgr(p?.manager);
  for (const u of updates) addMgr(u?.manager);
  for (const d of dependencies) addMgr(d?.manager);

  const countByMgr = (list: readonly { manager?: string }[], mgr: string): number =>
    list.filter(
      (item) =>
        String(item?.manager || '')
          .trim()
          .toLowerCase() === mgr
    ).length;

  const allInstalled = installed.length;
  const allUpdates = updates.length;
  const allDeps = dependencies.length;

  const options: DevManagerFilterOption[] = [
    {
      id: 'all',
      label: 'All',
      badgeClass: '',
      isAll: true,
      installedCount: allInstalled,
      updatesCount: allUpdates,
      depsCount: allDeps,
      totalCount: allInstalled,
    },
  ];

  for (const mgr of managerOrder) {
    const meta = getDevManagerMeta(mgr);
    const mgrInstalled = countByMgr(installed, mgr);
    const mgrUpdates = countByMgr(updates, mgr);
    const mgrDeps = countByMgr(dependencies, mgr);
    options.push({
      id: mgr,
      label: meta.label,
      badgeClass: meta.badgeClass,
      isAll: false,
      installedCount: mgrInstalled,
      updatesCount: mgrUpdates,
      depsCount: mgrDeps,
      totalCount: mgrInstalled,
    });
  }

  return options;
}

/**
 * Builds a unique key for a dev update item.
 */
export function buildDevUpdateKey(upd: DevUpdateKeyInput | null | undefined): string {
  const mgr = String(upd?.manager || '')
    .trim()
    .toLowerCase();
  const name = String(upd?.name || '')
    .trim()
    .toLowerCase();
  return `${mgr}:${name}`;
}

/**
 * Returns true if the update entry has a non-major compatible target version (`wanted`).
 */
export function isCompatibleDevUpdate(upd: DevUpdateEntry | null | undefined): boolean {
  if (!upd || typeof upd !== 'object') return false;
  const current = String(upd.current || '').trim();
  const wanted = String(upd.wanted || '').trim();
  return Boolean(upd.hasWantedUpdate && wanted && wanted !== current);
}

/**
 * Filters a list of updates down to compatible (`wanted`) updates.
 */
export function getCompatibleDevUpdates<T extends DevUpdateEntry>(updates: readonly T[] = []): T[] {
  return (Array.isArray(updates) ? updates : []).filter((upd) => isCompatibleDevUpdate(upd));
}

/**
 * Summarizes cached scan data for project overview cards and workspace headers.
 */
export function summarizeDevProjectScan(scan: DevProjectScan | null | undefined): DevProjectScanSummary {
  if (!scan || typeof scan !== 'object') {
    return {
      hasScan: false,
      hasCheckedUpdates: false,
      managers: [],
      directCount: 0,
      depsCount: 0,
      updatesCount: 0,
      compatibleUpdatesCount: 0,
      majorUpdatesCount: 0,
      unavailable: false,
      error: '',
    };
  }

  const managers = Array.isArray(scan.managers) ? scan.managers : [];
  const installed = Array.isArray(scan.installed) ? scan.installed : [];
  const dependencies = Array.isArray(scan.dependencies) ? scan.dependencies : [];
  const updates = Array.isArray(scan.updates) ? scan.updates : [];
  const compatibleUpdatesCount = getCompatibleDevUpdates(updates).length;
  const majorUpdatesCount = updates.filter((u) => Boolean(u?.isMajor)).length;

  return {
    hasScan: Boolean(scan.success || managers.length > 0 || installed.length > 0 || dependencies.length > 0),
    hasCheckedUpdates: Boolean(scan.hasCheckedUpdates),
    managers,
    directCount: installed.length,
    depsCount: dependencies.length,
    updatesCount: updates.length,
    compatibleUpdatesCount,
    majorUpdatesCount,
    unavailable: Boolean(scan.unavailable),
    error: String(scan.error || ''),
  };
}

function splitQueryTerms(query: unknown): string[] {
  return String(query || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

function matchesAllTerms(haystack: unknown, terms: readonly string[]): boolean {
  if (terms.length === 0) return true;
  const lower = String(haystack || '').toLowerCase();
  return terms.every((term) => lower.includes(term));
}

const VALID_DEV_PROJECT_SORT_MODES: ReadonlySet<string> = new Set(['name-asc', 'name-desc', 'updates-desc', 'recent']);

/**
 * Normalisiert den Sortiermodus der DEV-Projektliste.
 */
export function normalizeDevProjectSortMode(raw: unknown): DevProjectSortMode {
  const clean = String(raw || '')
    .trim()
    .toLowerCase();
  return VALID_DEV_PROJECT_SORT_MODES.has(clean) ? (clean as DevProjectSortMode) : DEFAULT_DEV_PROJECT_SORT_MODE;
}

/**
 * Normalisiert den Projektart-Filter ('all', '__none__' oder konkrete Projektart).
 */
export function normalizeDevProjectTypeFilter(raw: unknown): string {
  const clean = String(raw || '').trim();
  if (!clean || clean.toLowerCase() === DEV_PROJECT_TYPE_FILTER_ALL) return DEV_PROJECT_TYPE_FILTER_ALL;
  if (clean === DEV_PROJECT_TYPE_FILTER_NONE) return DEV_PROJECT_TYPE_FILTER_NONE;
  return clean;
}

/**
 * Sammelt alle verfuegbaren Projektarten (gespeicherte Vorlagen + auf Projekten verwendete Arten),
 * case-insensitiv dedupliziert und natuerlich A-Z sortiert.
 */
export function collectDevProjectTypeOptions(
  projects: readonly DevProjectItem[] = [],
  storedTypes: readonly string[] = [],
  locale?: string
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  const pushType = (raw: unknown): void => {
    if (typeof raw !== 'string') return;
    const clean = raw
      .replace(/[\r\n\0]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  for (const t of Array.isArray(storedTypes) ? storedTypes : []) pushType(t);
  for (const p of Array.isArray(projects) ? projects : []) pushType(p?.projectType);

  return out.sort((a, b) => a.localeCompare(b, locale, { numeric: true, sensitivity: 'base' }));
}

/**
 * Filters linked dev projects by name, path, projectType, notes, or detected managers.
 */
export function filterDevProjects<T extends DevProjectItem>(
  projects: T[] = [],
  query = '',
  scanByProjectId: Record<string, DevProjectScan | null | undefined> = {}
): T[] {
  const list = Array.isArray(projects) ? projects : [];
  const terms = splitQueryTerms(query);
  if (terms.length === 0) return list;

  return list.filter((proj) => {
    const scan = proj?.id ? scanByProjectId?.[proj.id] : null;
    const mgrs = Array.isArray(scan?.managers) ? scan.managers.join(' ') : '';
    const hay = `${proj?.name || ''} ${proj?.path || ''} ${proj?.projectType || ''} ${proj?.notes || ''} ${mgrs}`;
    return matchesAllTerms(hay, terms);
  });
}

/**
 * Sortiert DEV-Projekte deterministisch nach dem gewaehlten Sortiermodus.
 */
function sortDevProjects<T extends DevProjectItem>(
  projects: readonly T[] = [],
  sortMode: DevProjectSortMode | string = DEFAULT_DEV_PROJECT_SORT_MODE,
  scanByProjectId: Record<string, DevProjectScan | null | undefined> = {},
  locale?: string
): T[] {
  const list = Array.isArray(projects) ? [...projects] : [];
  const mode = normalizeDevProjectSortMode(sortMode);
  const cmpName = (a: T, b: T): number =>
    String(a?.name || '').localeCompare(String(b?.name || ''), locale, {
      numeric: true,
      sensitivity: 'base',
    });

  if (mode === 'name-asc') {
    return list.sort(cmpName);
  }
  if (mode === 'name-desc') {
    return list.sort((a, b) => cmpName(b, a));
  }
  if (mode === 'updates-desc') {
    const getUpdatesCount = (proj: T): number => {
      const scan = proj?.id ? scanByProjectId?.[proj.id] : null;
      return Array.isArray(scan?.updates) ? scan.updates.length : 0;
    };
    return list.sort((a, b) => {
      const diff = getUpdatesCount(b) - getUpdatesCount(a);
      if (diff !== 0) return diff;
      return cmpName(a, b);
    });
  }

  // 'recent': neueste zuerst (absteigend nach createdAt), stabile Reihenfolge bei gleichem Zeitstempel
  return list
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const aTs = typeof a.item?.createdAt === 'number' && Number.isFinite(a.item.createdAt) ? a.item.createdAt : 0;
      const bTs = typeof b.item?.createdAt === 'number' && Number.isFinite(b.item.createdAt) ? b.item.createdAt : 0;
      if (bTs !== aTs) return bTs - aTs;
      return a.idx - b.idx;
    })
    .map((entry) => entry.item);
}

/**
 * Filtert DEV-Projekte nach Suchbegriff & Projektart und sortiert sie im Anschluss.
 */
export function filterAndSortDevProjects<T extends DevProjectItem>(
  projects: readonly T[] = [],
  {
    query = '',
    projectTypeFilter = DEV_PROJECT_TYPE_FILTER_ALL,
    sortMode = DEFAULT_DEV_PROJECT_SORT_MODE,
    scanByProjectId = {},
    locale,
  }: FilterAndSortDevProjectsOptions = {}
): T[] {
  const list = Array.isArray(projects) ? [...projects] : [];
  const cleanTypeFilter = normalizeDevProjectTypeFilter(projectTypeFilter);

  const byType =
    cleanTypeFilter === DEV_PROJECT_TYPE_FILTER_ALL
      ? list
      : cleanTypeFilter === DEV_PROJECT_TYPE_FILTER_NONE
        ? list.filter((proj) => !String(proj?.projectType || '').trim())
        : list.filter(
            (proj) =>
              String(proj?.projectType || '')
                .trim()
                .toLowerCase() === cleanTypeFilter.toLowerCase()
          );

  const byQuery = filterDevProjects(byType, query, scanByProjectId);
  return sortDevProjects(byQuery, sortMode, scanByProjectId, locale);
}

/**
 * Filters outdated project packages by manager chip and search query.
 */
export function filterDevUpdates<T extends DevUpdateEntry>(
  updates: readonly T[] = [],
  { managerFilter = 'all', query = '' }: FilterDevUpdatesOptions = {}
): T[] {
  const mgrFilter = String(managerFilter || 'all')
    .trim()
    .toLowerCase();
  const terms = splitQueryTerms(query);

  return (Array.isArray(updates) ? updates : []).filter((upd) => {
    if (!upd) return false;
    if (
      mgrFilter !== 'all' &&
      String(upd.manager || '')
        .trim()
        .toLowerCase() !== mgrFilter
    ) {
      return false;
    }
    return matchesAllTerms(
      `${upd.name || ''} ${upd.manager || ''} ${upd.current || ''} ${upd.wanted || ''} ${upd.latest || ''} ${upd.description || ''}`,
      terms
    );
  });
}

/**
 * Filters direct project packages by manager chip, scope (`all` | `prod` | `dev`), and query.
 */
export function filterDevInstalled<T extends DevInstalledPackage>(
  installed: readonly T[] = [],
  { managerFilter = 'all', scopeFilter = 'all', query = '' }: FilterDevInstalledOptions = {}
): T[] {
  const mgrFilter = String(managerFilter || 'all')
    .trim()
    .toLowerCase();
  const scope = String(scopeFilter || 'all')
    .trim()
    .toLowerCase();
  const terms = splitQueryTerms(query);

  return (Array.isArray(installed) ? installed : []).filter((pkg) => {
    if (!pkg) return false;
    if (
      mgrFilter !== 'all' &&
      String(pkg.manager || '')
        .trim()
        .toLowerCase() !== mgrFilter
    ) {
      return false;
    }
    const pkgScope = String(pkg.scope || 'prod').toLowerCase();
    if (scope === 'prod' && pkgScope === 'dev') return false;
    if (scope === 'dev' && pkgScope !== 'dev') return false;

    return matchesAllTerms(
      `${pkg.name || ''} ${pkg.manager || ''} ${pkg.declaredRange || ''} ${pkg.installedVersion || ''} ${pkg.description || ''}`,
      terms
    );
  });
}

/**
 * Filters lockfile dependencies by manager chip, direct/transitive filter, and query (incl. requiredBy & license).
 */
export function filterDevDependencies<T extends DevDependencyEntry>(
  dependencies: readonly T[] = [],
  { managerFilter = 'all', directFilter = 'all', query = '' }: FilterDevDependenciesOptions = {}
): T[] {
  const mgrFilter = String(managerFilter || 'all')
    .trim()
    .toLowerCase();
  const dirMode = String(directFilter || 'all')
    .trim()
    .toLowerCase();
  const terms = splitQueryTerms(query);

  return (Array.isArray(dependencies) ? dependencies : []).filter((dep) => {
    if (!dep) return false;
    if (
      mgrFilter !== 'all' &&
      String(dep.manager || '')
        .trim()
        .toLowerCase() !== mgrFilter
    ) {
      return false;
    }
    if (dirMode === 'direct' && !dep.direct) return false;
    if (dirMode === 'transitive' && dep.direct) return false;

    const reqBy = Array.isArray(dep.requiredBy) ? dep.requiredBy.join(' ') : '';
    const reqs = Array.isArray(dep.requires) ? dep.requires.join(' ') : '';
    return matchesAllTerms(
      `${dep.name || ''} ${dep.manager || ''} ${dep.version || ''} ${dep.license || ''} ${reqBy} ${reqs}`,
      terms
    );
  });
}

function buildDepNodeKey(manager: unknown, name: unknown): string {
  return `${String(manager || '')
    .trim()
    .toLowerCase()}:${String(name || '')
    .trim()
    .toLowerCase()}`;
}

/**
 * Erzeugt einen aufklappbaren Abhaengigkeitsbaum (CMD-/tree-Stil) mit sicherem Zyklus-Schutz (`visited`-Set).
 */
export function buildDevDependencyTree(
  dependencies: readonly DevDependencyEntry[] = [],
  { managerFilter = 'all', directFilter = 'all', query = '', maxNodes = 2500 }: BuildDevDependencyTreeOptions = {}
): DevDependencyTreeResult {
  const allList = Array.isArray(dependencies) ? dependencies.filter(Boolean) : [];
  const mgrFilter = String(managerFilter || 'all')
    .trim()
    .toLowerCase();
  const dirMode = String(directFilter || 'all')
    .trim()
    .toLowerCase();
  const hasSearch = Boolean(String(query || '').trim());

  const mgrScoped =
    mgrFilter === 'all'
      ? allList
      : allList.filter(
          (d) =>
            String(d.manager || '')
              .trim()
              .toLowerCase() === mgrFilter
        );

  const byNodeKey = new Map<string, DevDependencyEntry>();
  for (const dep of mgrScoped) {
    const key = buildDepNodeKey(dep.manager, dep.name);
    if (!byNodeKey.has(key)) byNodeKey.set(key, dep);
  }

  const matchedKeys = new Set(
    filterDevDependencies(mgrScoped, { managerFilter: 'all', directFilter, query }).map((d) =>
      buildDepNodeKey(d.manager, d.name)
    )
  );

  let roots = mgrScoped.filter((d) => d.direct);
  if (roots.length === 0) {
    roots = mgrScoped.filter((d) => !Array.isArray(d.requiredBy) || d.requiredBy.length === 0);
  }
  if (dirMode === 'transitive' && !hasSearch) {
    // Auch im Transitive-Filter ueber direkte Roots starten, sofern mindestens ein Transitiv-Knoten passt
    const withTransitive = roots.filter((r) => Array.isArray(r.requires) && r.requires.length > 0);
    if (withTransitive.length > 0) roots = withTransitive;
  }
  roots = [...roots].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

  let nodeCounter = 0;
  let truncated = false;

  const visit = (
    dep: DevDependencyEntry,
    parentPathKey: string,
    pathVisited: Set<string>,
    depth: number
  ): TreeVisitResult | null => {
    const depManager = dep.manager || '';
    const depName = dep.name || '';
    const nodeKey = buildDepNodeKey(depManager, depName);
    const pathKey = parentPathKey ? `${parentPathKey}>${nodeKey}` : nodeKey;
    const isMatched = matchedKeys.has(nodeKey);

    if (pathVisited.has(nodeKey)) {
      return {
        node: {
          nodeKey,
          pathKey: `${pathKey}#cycle`,
          manager: depManager,
          name: depName,
          version: dep.version || '',
          scope: dep.scope || 'prod',
          direct: Boolean(dep.direct),
          license: dep.license || '',
          homepage: dep.homepage || '',
          cyclic: true,
          missing: false,
          matched: isMatched,
          children: [],
        },
        hasMatchInSubtree: isMatched,
      };
    }

    if (nodeCounter >= maxNodes || depth > 24) {
      truncated = true;
      return null;
    }
    nodeCounter += 1;

    const nextVisited = new Set(pathVisited);
    nextVisited.add(nodeKey);

    const rawReqs = Array.isArray(dep.requires) ? [...dep.requires].sort((a, b) => a.localeCompare(b)) : [];
    const children: DevDependencyTreeNode[] = [];
    let childSubtreeMatched = false;

    for (const reqName of rawReqs) {
      const childKey = buildDepNodeKey(depManager, reqName);
      const targetDep = byNodeKey.get(childKey);
      if (!targetDep) {
        const missingMatched = !hasSearch && dirMode === 'all';
        if (missingMatched || isMatched) {
          children.push({
            nodeKey: childKey,
            pathKey: `${pathKey}>${childKey}`,
            manager: depManager,
            name: reqName,
            version: '',
            scope: 'prod',
            direct: false,
            license: '',
            homepage: '',
            cyclic: false,
            missing: true,
            matched: false,
            children: [],
          });
        }
        continue;
      }
      const built = visit(targetDep, pathKey, nextVisited, depth + 1);
      if (!built) continue;
      if (built.hasMatchInSubtree) childSubtreeMatched = true;
      if (!hasSearch && dirMode === 'all') {
        children.push(built.node);
      } else if (built.hasMatchInSubtree) {
        children.push(built.node);
      }
    }

    const hasMatchInSubtree = isMatched || childSubtreeMatched;
    return {
      node: {
        nodeKey,
        pathKey,
        manager: depManager,
        name: depName,
        version: dep.version || '',
        scope: dep.scope || 'prod',
        direct: Boolean(dep.direct),
        license: dep.license || '',
        homepage: dep.homepage || '',
        cyclic: false,
        missing: false,
        matched: isMatched,
        children,
      },
      hasMatchInSubtree,
    };
  };

  const treeRoots: DevDependencyTreeNode[] = [];
  for (const rootDep of roots) {
    const built = visit(rootDep, '', new Set<string>(), 0);
    if (!built) break;
    if (!hasSearch && dirMode === 'all') {
      treeRoots.push(built.node);
    } else if (built.hasMatchInSubtree) {
      treeRoots.push(built.node);
    }
  }

  return {
    roots: treeRoots,
    truncated,
    totalVisited: nodeCounter,
  };
}

/**
 * Erzeugt ein ebenenbasiertes Flussdiagramm (Projekt -> Direkte Pakete -> Ebene 2..N) fuer den nativen SVG-Graph.
 * Begrenzt grosse Graphen auf `maxNodes` und unterstuetzt Fokus-Filter auf ein direktes Paket.
 */
export function buildDevDependencyGraph(
  dependencies: readonly DevDependencyEntry[] = [],
  {
    projectName = 'Projekt',
    managerFilter = 'all',
    directFilter = 'all',
    query = '',
    focusNodeKey = '',
    maxNodes = 80,
  }: BuildDevDependencyGraphOptions = {}
): DevDependencyGraphResult {
  const allList = Array.isArray(dependencies) ? dependencies.filter(Boolean) : [];
  const mgrFilter = String(managerFilter || 'all')
    .trim()
    .toLowerCase();
  const mgrScoped =
    mgrFilter === 'all'
      ? allList
      : allList.filter(
          (d) =>
            String(d.manager || '')
              .trim()
              .toLowerCase() === mgrFilter
        );

  const byKey = new Map<string, DevDependencyEntry>();
  for (const dep of mgrScoped) {
    const key = buildDepNodeKey(dep.manager, dep.name);
    if (!byKey.has(key)) byKey.set(key, dep);
  }

  const directCandidates: DevDependencyGraphFocusOption[] = mgrScoped
    .filter((d) => d.direct)
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
    .map((d) => ({
      nodeKey: buildDepNodeKey(d.manager, d.name),
      name: d.name || '',
      manager: d.manager || '',
      version: d.version || '',
    }));

  const filtered = filterDevDependencies(mgrScoped, { managerFilter: 'all', directFilter, query });
  const totalFilteredCount = filtered.length;
  const normalizedFocus = String(focusNodeKey || '')
    .trim()
    .toLowerCase();

  const includedKeys = new Set<string>();

  if (normalizedFocus && byKey.has(normalizedFocus)) {
    const queue: string[] = [normalizedFocus];
    includedKeys.add(normalizedFocus);
    const focusDep = byKey.get(normalizedFocus);
    // Direkte Eltern (requiredBy) des Fokusknotens mit einbeziehen
    for (const parentName of Array.isArray(focusDep?.requiredBy) ? focusDep.requiredBy : []) {
      const pKey = buildDepNodeKey(focusDep?.manager, parentName);
      if (byKey.has(pKey) && includedKeys.size < maxNodes) {
        includedKeys.add(pKey);
      }
    }
    while (queue.length > 0 && includedKeys.size < maxNodes) {
      const currKey = queue.shift();
      const currDep = currKey ? byKey.get(currKey) : null;
      if (!currDep) continue;
      for (const reqName of Array.isArray(currDep.requires) ? currDep.requires : []) {
        const nextKey = buildDepNodeKey(currDep.manager, reqName);
        if (byKey.has(nextKey) && !includedKeys.has(nextKey) && includedKeys.size < maxNodes) {
          includedKeys.add(nextKey);
          queue.push(nextKey);
        }
      }
    }
  } else {
    const sortedFiltered = [...filtered].sort(
      (a, b) =>
        Number(Boolean(b.direct)) - Number(Boolean(a.direct)) ||
        String(a.name || '').localeCompare(String(b.name || ''))
    );
    for (const dep of sortedFiltered) {
      if (includedKeys.size >= maxNodes) break;
      includedKeys.add(buildDepNodeKey(dep.manager, dep.name));
    }
  }

  // BFS fuer saubere Ebenen ab Projekt-Wurzel (0 -> 1 Direkte -> 2..N Transitiv)
  const ROOT_ID = '__project__';
  const levelMap = new Map<string, number>();
  const bfsQueue: string[] = [];

  for (const key of includedKeys) {
    const dep = byKey.get(key);
    if (dep?.direct || key === normalizedFocus) {
      levelMap.set(key, 1);
      bfsQueue.push(key);
    }
  }
  if (bfsQueue.length === 0) {
    for (const key of includedKeys) {
      const dep = byKey.get(key);
      const hasParentInSet = (Array.isArray(dep?.requiredBy) ? dep.requiredBy : []).some((p) =>
        includedKeys.has(buildDepNodeKey(dep?.manager, p))
      );
      if (!hasParentInSet) {
        levelMap.set(key, 1);
        bfsQueue.push(key);
      }
    }
  }

  while (bfsQueue.length > 0) {
    const currKey = bfsQueue.shift();
    if (!currKey) continue;
    const currLevel = levelMap.get(currKey) || 1;
    const dep = byKey.get(currKey);
    if (!dep) continue;
    for (const reqName of Array.isArray(dep.requires) ? dep.requires : []) {
      const nextKey = buildDepNodeKey(dep.manager, reqName);
      if (!includedKeys.has(nextKey) || levelMap.has(nextKey)) continue;
      levelMap.set(nextKey, currLevel + 1);
      bfsQueue.push(nextKey);
    }
  }

  // Verbleibende isolierte Knoten auf Ebene 2 (oder 1) platzieren
  for (const key of includedKeys) {
    if (!levelMap.has(key)) {
      const dep = byKey.get(key);
      levelMap.set(key, dep?.direct ? 1 : 2);
    }
  }

  const columns = new Map<number, GraphColumnItem[]>();
  columns.set(0, [{ id: ROOT_ID, kind: 'project' }]);
  let maxLevel = 0;

  for (const key of includedKeys) {
    const lvl = levelMap.get(key) || 1;
    if (lvl > maxLevel) maxLevel = lvl;
    let colItems = columns.get(lvl);
    if (!colItems) {
      colItems = [];
      columns.set(lvl, colItems);
    }
    colItems.push({ id: key, kind: 'package', dep: byKey.get(key) });
  }

  for (const [lvl, colItems] of columns.entries()) {
    if (lvl === 0) continue;
    colItems.sort((a, b) => String(a.dep?.name || '').localeCompare(String(b.dep?.name || '')));
  }

  const NODE_W = 192;
  const NODE_H = 48;
  const COL_GAP = 250;
  const ROW_GAP = 64;
  const PAD_X = 36;
  const PAD_Y = 36;

  let maxColSize = 1;
  for (const colItems of columns.values()) {
    if (colItems.length > maxColSize) maxColSize = colItems.length;
  }

  const totalHeight = Math.max(260, PAD_Y * 2 + maxColSize * ROW_GAP);
  const totalWidth = Math.max(540, PAD_X * 2 + (maxLevel + 1) * NODE_W + maxLevel * (COL_GAP - NODE_W));

  const nodes: DevDependencyGraphNode[] = [];
  const nodeById = new Map<string, DevDependencyGraphNode>();

  for (const [lvl, colItems] of [...columns.entries()].sort((a, b) => a[0] - b[0])) {
    const colHeight = colItems.length * ROW_GAP - (ROW_GAP - NODE_H);
    const startY = Math.max(PAD_Y, Math.round((totalHeight - colHeight) / 2));
    const x = PAD_X + lvl * COL_GAP;

    colItems.forEach((item, idx) => {
      const y = startY + idx * ROW_GAP;
      const dep = item.dep;
      const nodeObj: DevDependencyGraphNode =
        item.kind === 'project'
          ? {
              id: ROOT_ID,
              kind: 'project',
              name: projectName || 'Projekt',
              manager: '',
              version: '',
              license: '',
              direct: false,
              scope: 'root',
              level: 0,
              x,
              y,
              w: NODE_W,
              h: NODE_H,
              requiredBy: [],
              requires: [],
            }
          : {
              id: item.id,
              kind: 'package',
              name: dep?.name || item.id,
              manager: dep?.manager || '',
              version: dep?.version || '',
              license: dep?.license || '',
              direct: Boolean(dep?.direct),
              scope: dep?.scope || 'prod',
              level: lvl,
              x,
              y,
              w: NODE_W,
              h: NODE_H,
              requiredBy: Array.isArray(dep?.requiredBy) ? dep.requiredBy : [],
              requires: Array.isArray(dep?.requires) ? dep.requires : [],
            };
      nodes.push(nodeObj);
      nodeById.set(nodeObj.id, nodeObj);
    });
  }

  const edges: DevDependencyGraphEdge[] = [];
  const edgeSet = new Set<string>();

  for (const node of nodes) {
    if (node.kind !== 'package') continue;
    if (node.level === 1) {
      const eKey = `${ROOT_ID}->${node.id}`;
      if (!edgeSet.has(eKey)) {
        edgeSet.add(eKey);
        edges.push({ from: ROOT_ID, to: node.id, cyclic: false });
      }
    }
    for (const reqName of node.requires) {
      const targetId = buildDepNodeKey(node.manager, reqName);
      const targetNode = nodeById.get(targetId);
      if (!targetNode) continue;
      const eKey = `${node.id}->${targetId}`;
      if (edgeSet.has(eKey)) continue;
      edgeSet.add(eKey);
      edges.push({
        from: node.id,
        to: targetId,
        cyclic: targetNode.level <= node.level,
      });
    }
  }

  return {
    nodes,
    edges,
    width: totalWidth,
    height: totalHeight,
    maxLevel,
    totalFilteredCount,
    truncated: totalFilteredCount > includedKeys.size && !normalizedFocus,
    exceedsLimit: totalFilteredCount > maxNodes,
    focusOptions: directCandidates,
    focusNodeKey: normalizedFocus,
  };
}
