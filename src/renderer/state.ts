import type { Bundle, BundleItem } from '../shared/bundles-logic.ts';
import { type CatalogFilterMode, normalizeCatalogFilterMode } from '../shared/catalog-filter-logic.ts';
import type { DevBackupSnapshot } from '../shared/dev-backup-logic.ts';
import type { DevBundle } from '../shared/dev-bundles-logic.ts';
import { applyDevConsoleEvent, type DevConsoleEvent, type DevConsoleRun } from '../shared/dev-console-logic.ts';
import {
  type DevDryRunAuditHint,
  type DevStagedUpdateItem,
  normalizeStagedUpdates,
} from '../shared/dev-dryrun-logic.ts';
import type { DevGraphTransform } from '../shared/dev-graph-viewport-logic.ts';
import type { DevManifestToolsSnapshot, DevOverrideEntry, DevOverrideField } from '../shared/dev-manifest-logic.ts';
import { DEFAULT_DEV_PROJECT_TYPES } from '../shared/dev-projects-logic.ts';
import {
  DEFAULT_DEV_PROJECT_SORT_MODE,
  DEV_PROJECT_TYPE_FILTER_ALL,
  type DevProjectSortMode,
  normalizeDevProjectSortMode,
  normalizeDevProjectTypeFilter,
} from '../shared/dev-ui-logic.ts';
import type { IgnoreEntry } from '../shared/ignore-logic.ts';
import type {
  AppConfig,
  AuthPolicyPathSource,
  AuthStatus,
  CatalogItem,
  DevProjectListEntry,
  DevScanDependencyEntry,
  DevScanResult,
  InstalledApp,
  InstalledScanProgress,
  MainTabId,
  ProviderInfo,
  ProviderSearchResult,
} from '../shared/ipc-contract.ts';
import { hasConfiguredArchive } from '../shared/multi-archive-logic.ts';
import {
  type AccessPolicy,
  createDefaultAccessPolicy,
  evaluatePackagePolicy,
  normalizeAccessPolicy,
  type PolicyAction,
  type PolicyEvaluationResult,
  type PolicyPackageSubject,
} from '../shared/policy-logic.ts';
import {
  type FilterUsableProvidersOptions,
  filterUsableProviders,
  isProviderUsableInUi,
} from '../shared/provider-lifecycle-logic.ts';
import {
  buildUnifiedPackages,
  type CatalogViewMode,
  computeTabCounts,
  DEFAULT_UPDATE_SCOPE,
  getBaseName,
  getPackageStatus,
  normalizeCatalogViewMode,
  normalizeDefaultSortModes,
  normalizeUpdateScope,
  type PackageStatus,
  type PackageStatusInput,
  type TabCounts,
  type UnifiedPackage,
  type UpdateScope,
} from '../shared/unified-packages.ts';
import { t } from './utils/i18n.ts';

export { getBaseName };

type CatalogTabId = 'updates' | 'installed' | 'archive';
type OriginFilterTabId = 'updates' | 'installed';

interface OriginFilters {
  updates: string;
  installed: string;
}

interface SortModesByTab {
  updates: string;
  installed: string;
  archive: string;
}

interface CatalogFilterModes {
  updates: CatalogFilterMode;
  installed: CatalogFilterMode;
  archive: CatalogFilterMode;
}

interface CatalogActiveTags {
  updates: string | null;
  installed: string | null;
  archive: string | null;
}

interface DiscoverProviderResultBucket {
  providerId?: string;
  providerName?: string;
  success?: boolean;
  error?: string | null;
  hint?: string;
  results?: ProviderSearchResult[];
}

interface ScanFailedProvider {
  id: string;
  name?: string;
  error?: string;
}

interface AvailableAppUpdate {
  latestVersion: string;
  currentVersion: string;
  releaseUrl: string;
  updateAssetUrl: string | null;
  updateAssetName?: string | null;
  updateAssetSize?: number | null;
  expectedSha256?: string | null;
  checksumAssetUrl?: string | null;
  installKind: string;
  isPortable: boolean;
}

type DevConsoleViewMode = 'formatted' | 'raw';

export interface DevConsoleUiState {
  open: boolean;
  viewMode: DevConsoleViewMode;
  autoScroll: boolean;
  selectedRunId: string | null;
}

export interface DevOverridesDraftState {
  field: DevOverrideField;
  entries: DevOverrideEntry[];
  dirty: boolean;
  syncHintPending: boolean;
}

interface DevWorkspaceState {
  activeSubTab: string;
  managerFilter: string;
  updatesQuery: string;
  selectedUpdateKeys: Set<string>;
  selectedUpdateTierByKey: Record<string, string>;
  installedScopeFilter: string;
  installedQuery: string;
  depsDirectFilter: string;
  depsQuery: string;
  depsRenderLimit: number;
  depsViewMode: string;
  depsTreeExpanded: Set<string>;
  depsTreeExpandAll: boolean;
  depsHighlightPkg: string;
  depsGraphFocusKey: string;
  depsGraphSelectedId: string;
  depsGraphTransform: DevGraphTransform;
  depsGraphNeedsAutoFit: boolean;
  depsGraphFullscreen: boolean;
  depsGraphLegendInlineOpen: boolean;
  depsGraphLegendFullscreenOpen: boolean;
  bundlesShowAllManagers: boolean;
  bundlesQuery: string;
  scriptsQuery: string;
  discoverManager: string;
  discoverQuery: string;
  discoverIsDev: boolean;
  discoverResults: Record<string, unknown>[];
  discoverLoading: boolean;
  discoverHasSearched: boolean;
  discoverError: string;
}

interface DevProjectScanState extends DevScanResult {
  updates: unknown[];
  hasCheckedUpdates: boolean;
  managers?: string[];
  dependencies?: DevScanDependencyEntry[];
  warnings?: string[];
}

interface RendererAdminSessionState {
  mode: string;
  isProcessElevated: boolean;
  isSessionActive: boolean;
  canUseAdmin: boolean;
  workerPid: number | null;
  startedAt: number | null;
  supported: boolean;
}

export interface RendererAuthStatusState {
  enabled: boolean;
  isAuthenticated: boolean;
  username: string;
  authenticatedUser: string;
  sessionTimeoutMinutes: number;
  lastActivityAt: number | null;
  policyPath: string;
  configuredPolicyPath: string;
  defaultPolicyPath: string;
  pathSource: AuthPolicyPathSource;
  isHklmLocked: boolean;
  hklmPolicyPath: string;
  isReadOnlyPolicy: boolean;
  policyExists: boolean;
  integrityValid: boolean;
  integrityWarning: string;
  integrityChecksum: string;
  platformSupportedForHklm: boolean;
  accessPolicy: AccessPolicy;
}

export interface RendererTabCounts extends TabCounts {
  dev: number;
}

export interface BundlePolicyEntryInput {
  source?: string | null;
  refId?: string | null;
  packageId?: string | null;
  key?: string | null;
  name?: string | null;
  installMode?: string | null;
  adwareProtected?: boolean | null;
  matchedPackage?: UnifiedPackage | null;
}

export interface BundlePolicyPackage {
  id: string;
  archiveItemId: string | null;
  inArchive: boolean;
  source: string;
  packageManager: string;
  packageId: string;
  wingetId: string;
  name: string;
  installMode: string;
  adwareProtected: boolean;
}

export interface SetDevScanResultOptions {
  checkedUpdates?: boolean;
}

export interface RefreshProvidersOptions {
  checkAvailability?: boolean;
}

export interface RendererState {
  appVersion: string;
  catalog: CatalogItem[];
  installedApps: InstalledApp[];
  packages: UnifiedPackage[];
  bundles: Bundle[];
  ignoredUpdates: IgnoreEntry[];
  providers: ProviderInfo[];
  settings: AppConfig;
  favorites: string[];
  availableHiddenCats: string[];
  activeTab: MainTabId;
  updateScope: UpdateScope;
  originFilters: OriginFilters;
  sortModes: SortModesByTab;
  filterModes: CatalogFilterModes;
  activeTags: CatalogActiveTags;
  searchQuery: string;
  bundleSearchQuery: string;
  bundleProviderFilter: string;
  discoverQuery: string;
  discoverSelectedProviders: string[];
  discoverResults: ProviderSearchResult[];
  discoverByProvider: Record<string, DiscoverProviderResultBucket>;
  discoverHasSearched: boolean;
  discoverLoading: boolean;
  isCheckingProviders: boolean;
  isScanningInstalled: boolean;
  hasScannedInstalled: boolean;
  installedScanProgress: InstalledScanProgress | null;
  lastScanFailedProviders: ScanFailedProvider[];
  pcIconCache: Map<string, string | null>;
  pcIconTried: Set<string>;
  currentModalId: string | null;
  currentModalKind: string | null;
  isEditModalOpen: boolean;
  hasCheckedAppUpdate: boolean;
  availableAppUpdateVersion: string | null;
  availableAppUpdate: AvailableAppUpdate | null;
  dismissedAppUpdateVersion: string | null;
  selectedUpdateIds: Set<string>;
  selectedInstalledIds: Set<string>;
  selectedArchiveIds: Set<string>;
  isBatchActionRunning: boolean;
  isBundleInstallRunning: boolean;
  bundlesIpcUnavailable: boolean;
  devProjects: DevProjectListEntry[];
  devProjectTypes: string[];
  devProjectsIpcUnavailable: boolean;
  devBundles: DevBundle[];
  devBundlesIpcUnavailable: boolean;
  isDevBundleInstallRunning: boolean;
  devSelectedProjectId: string | null;
  devProjectSearchQuery: string;
  devProjectSortMode: DevProjectSortMode;
  devProjectTypeFilter: string;
  devScanByProjectId: Record<string, DevProjectScanState>;
  devManagerFilterByProjectId: Record<string, string>;
  devActionManagerByProjectId: Record<string, string>;
  devConsoleRunsByProjectId: Record<string, DevConsoleRun[]>;
  devConsoleUiByProjectId: Record<string, DevConsoleUiState>;
  devStagedUpdatesByProjectId: Record<string, DevStagedUpdateItem[]>;
  devBackupsByProjectId: Record<string, DevBackupSnapshot[]>;
  devBackupDirByProjectId: Record<string, string>;
  devAuditHintsByProjectId: Record<string, DevDryRunAuditHint[]>;
  devManifestToolsByProjectId: Record<string, DevManifestToolsSnapshot>;
  devManifestToolsLoadingIds: Set<string>;
  devOverridesDraftByProjectId: Record<string, DevOverridesDraftState>;
  devScanningProjectIds: Set<string>;
  devScanningAll: boolean;
  devBusyActionKeys: Set<string>;
  devWorkspace: DevWorkspaceState;
  adminSession: RendererAdminSessionState;
  adminSessionBusy: boolean;
  authStatus: RendererAuthStatusState;
}

let providersInitialized = false;
const knownUsableSearchProviders = new Set<string>();
const DEV_PROJECT_SORT_STORAGE_KEY = 'sk.dev.projectSortMode';

function loadPersistedDevProjectSortMode(): DevProjectSortMode {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(DEV_PROJECT_SORT_STORAGE_KEY);
      if (saved) return normalizeDevProjectSortMode(saved);
    }
  } catch {
    // localStorage nicht verfuegbar -> Standard nutzen
  }
  return DEFAULT_DEV_PROJECT_SORT_MODE;
}

function createInitialDevWorkspace(): DevWorkspaceState {
  return {
    activeSubTab: 'updates',
    managerFilter: 'all',
    updatesQuery: '',
    selectedUpdateKeys: new Set<string>(),
    selectedUpdateTierByKey: {},
    installedScopeFilter: 'all',
    installedQuery: '',
    depsDirectFilter: 'all',
    depsQuery: '',
    depsRenderLimit: 150,
    depsViewMode: 'list',
    depsTreeExpanded: new Set<string>(),
    depsTreeExpandAll: false,
    depsHighlightPkg: '',
    depsGraphFocusKey: '',
    depsGraphSelectedId: '',
    depsGraphTransform: { x: 0, y: 0, scale: 1 },
    depsGraphNeedsAutoFit: true,
    depsGraphFullscreen: false,
    depsGraphLegendInlineOpen: false,
    depsGraphLegendFullscreenOpen: true,
    bundlesShowAllManagers: false,
    bundlesQuery: '',
    scriptsQuery: '',
    discoverManager: '',
    discoverQuery: '',
    discoverIsDev: false,
    discoverResults: [],
    discoverLoading: false,
    discoverHasSearched: false,
    discoverError: '',
  };
}

export const state: RendererState = {
  appVersion: '',
  catalog: [],
  installedApps: [],
  packages: [],
  bundles: [],
  ignoredUpdates: [],
  providers: [],
  settings: {},
  favorites: [],
  availableHiddenCats: [],
  activeTab: 'updates',
  updateScope: DEFAULT_UPDATE_SCOPE,
  originFilters: {
    updates: 'all',
    installed: 'all',
  },
  sortModes: {
    updates: 'az',
    installed: 'az',
    archive: 'az',
  },
  filterModes: {
    updates: 'all',
    installed: 'all',
    archive: 'all',
  },
  activeTags: {
    updates: null,
    installed: null,
    archive: null,
  },
  searchQuery: '',
  bundleSearchQuery: '',
  bundleProviderFilter: 'all',
  discoverQuery: '',
  discoverSelectedProviders: [],
  discoverResults: [],
  discoverByProvider: {},
  discoverHasSearched: false,
  discoverLoading: false,
  isCheckingProviders: false,
  isScanningInstalled: false,
  hasScannedInstalled: false,
  installedScanProgress: null,
  lastScanFailedProviders: [],
  pcIconCache: new Map<string, string | null>(),
  pcIconTried: new Set<string>(),
  currentModalId: null,
  currentModalKind: null,
  isEditModalOpen: false,
  hasCheckedAppUpdate: false,
  availableAppUpdateVersion: null,
  availableAppUpdate: null,
  dismissedAppUpdateVersion: null,
  selectedUpdateIds: new Set<string>(),
  selectedInstalledIds: new Set<string>(),
  selectedArchiveIds: new Set<string>(),
  isBatchActionRunning: false,
  isBundleInstallRunning: false,
  bundlesIpcUnavailable: false,
  devProjects: [],
  devProjectTypes: [...DEFAULT_DEV_PROJECT_TYPES],
  devProjectsIpcUnavailable: false,
  devBundles: [],
  devBundlesIpcUnavailable: false,
  isDevBundleInstallRunning: false,
  devSelectedProjectId: null,
  devProjectSearchQuery: '',
  devProjectSortMode: loadPersistedDevProjectSortMode(),
  devProjectTypeFilter: DEV_PROJECT_TYPE_FILTER_ALL,
  devScanByProjectId: {},
  devManagerFilterByProjectId: {},
  devActionManagerByProjectId: {},
  devConsoleRunsByProjectId: {},
  devConsoleUiByProjectId: {},
  devStagedUpdatesByProjectId: {},
  devBackupsByProjectId: {},
  devBackupDirByProjectId: {},
  devAuditHintsByProjectId: {},
  devManifestToolsByProjectId: {},
  devManifestToolsLoadingIds: new Set<string>(),
  devOverridesDraftByProjectId: {},
  devScanningProjectIds: new Set<string>(),
  devScanningAll: false,
  devBusyActionKeys: new Set<string>(),
  devWorkspace: createInitialDevWorkspace(),
  adminSession: {
    mode: 'off',
    isProcessElevated: false,
    isSessionActive: false,
    canUseAdmin: false,
    workerPid: null,
    startedAt: null,
    supported: true,
  },
  adminSessionBusy: false,
  authStatus: {
    enabled: false,
    isAuthenticated: false,
    username: '',
    authenticatedUser: '',
    sessionTimeoutMinutes: 0,
    lastActivityAt: null,
    policyPath: '',
    configuredPolicyPath: '',
    defaultPolicyPath: '',
    pathSource: 'default',
    isHklmLocked: false,
    hklmPolicyPath: '',
    isReadOnlyPolicy: false,
    policyExists: false,
    integrityValid: true,
    integrityWarning: '',
    integrityChecksum: '',
    platformSupportedForHklm: true,
    accessPolicy: createDefaultAccessPolicy(),
  },
};

function isCatalogTab(tab: string): tab is CatalogTabId {
  return tab === 'updates' || tab === 'installed' || tab === 'archive';
}

function isOriginFilterTab(tab: string): tab is OriginFilterTabId {
  return tab === 'updates' || tab === 'installed';
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message?: unknown }).message || '');
  }
  return String(err || '');
}

function rebuildUnifiedPackages(): void {
  state.packages = buildUnifiedPackages({
    catalogItems: state.catalog,
    installedApps: state.installedApps,
    pcIconCache: state.pcIconCache,
    providerPriority: state.settings?.providerPriority || [],
    multiProviderStrategy: state.settings?.multiProviderStrategy,
    strictOriginLock: state.settings?.strictOriginLock,
    enabledProviders: Array.isArray(state.settings?.enabledProviders) ? state.settings.enabledProviders : null,
    versionCompareDepth: state.settings?.versionCompareDepth ?? 3,
  });
}

export function getItemById(id: string | null | undefined): UnifiedPackage | CatalogItem | null {
  if (!id) return null;
  return state.packages.find((i) => i.id === id) || state.catalog.find((i) => i.id === id) || null;
}

export function getCatalogItemById(id: string | null | undefined): CatalogItem | null {
  if (!id) return null;
  return state.catalog.find((i) => i.id === id) || null;
}

/**
 * Ermittelt Status & Versionen fuer Karte und Detailansicht.
 * Prioritaet: webupdate (Lila) > update / Archiv-Update (Orange) > newer / PC neuer (Blau) > installed (Gruen) > none
 */
export function getItemStatus(item: PackageStatusInput | null | undefined): PackageStatus<IgnoreEntry> {
  return getPackageStatus(item || {}, {
    versionCompareDepth: state.settings.versionCompareDepth ?? 3,
    ignoredUpdates: state.ignoredUpdates,
  });
}

export function isProviderUsable(providerId: string | null | undefined): boolean {
  if (!providerId) return true;
  if (!Array.isArray(state.providers) || state.providers.length === 0) return true;
  const cleanId = String(providerId).trim().toLowerCase();
  const provider = state.providers.find((p) => p.id === cleanId);
  if (!provider) return true;
  return isProviderUsableInUi(provider);
}

export function getUsableProviders({
  capability = null,
  excludeIds = [],
}: FilterUsableProvidersOptions = {}): ProviderInfo[] {
  return filterUsableProviders(state.providers, { capability, excludeIds });
}

function getVisibleTabPackages(): UnifiedPackage[] {
  return state.packages.filter((item) => {
    if (item.inArchive) return true;
    if (item.origin === 'pc' && item.pcSource !== 'registry' && item.packageManager) {
      return isProviderUsable(item.packageManager);
    }
    return true;
  });
}

function isAdminAuthenticated(): boolean {
  return Boolean(state.authStatus?.enabled && state.authStatus?.isAuthenticated);
}

function getAccessPolicy(): AccessPolicy {
  return state.authStatus?.accessPolicy || createDefaultAccessPolicy();
}

export function evaluateItemPolicy(
  item: PolicyPackageSubject | null | undefined,
  action: PolicyAction = 'view'
): PolicyEvaluationResult {
  return evaluatePackagePolicy(item, action, getAccessPolicy(), isAdminAuthenticated(), { t });
}

export function isItemVisibleForTab(
  item: PolicyPackageSubject | null | undefined,
  tab: string = state.activeTab
): boolean {
  if (!item) return false;
  if (tab === 'updates') return evaluateItemPolicy(item, 'update').visible;
  if (tab === 'discover') return evaluateItemPolicy(item, 'install').visible;
  return evaluateItemPolicy(item, 'view').visible;
}

export function buildBundleItemPolicyPkg(
  entry: BundlePolicyEntryInput | null | undefined,
  matchedPkg: UnifiedPackage | null = null
): BundlePolicyPackage {
  const src = String(entry?.source || 'archive')
    .trim()
    .toLowerCase();
  const matched = matchedPkg || entry?.matchedPackage || null;
  return {
    id: matched?.id || entry?.refId || entry?.packageId || entry?.key || '',
    archiveItemId: matched?.archiveItemId || (src === 'archive' ? entry?.refId || null : null),
    inArchive: Boolean(src === 'archive' || matched?.inArchive),
    source: src,
    packageManager: matched?.packageManager || (src === 'archive' ? 'archive' : src),
    packageId: entry?.packageId || matched?.packageId || matched?.wingetId || '',
    wingetId: matched?.wingetId || '',
    name: entry?.name || matched?.name || entry?.packageId || entry?.refId || '',
    installMode: entry?.installMode || matched?.installMode || 'interactive',
    adwareProtected: Boolean(entry?.adwareProtected),
  };
}

function findMatchedPackageForBundlePolicy(entry: BundlePolicyEntryInput | null | undefined): UnifiedPackage | null {
  const refId = String(entry?.refId || '').trim();
  const pkgIdLower = String(entry?.packageId || '')
    .trim()
    .toLowerCase();
  const src = String(entry?.source || 'archive')
    .trim()
    .toLowerCase();
  if (src === 'archive') {
    if (refId) {
      const direct = state.packages.find((p) => p.inArchive && (p.id === refId || p.archiveItemId === refId));
      if (direct) return direct;
    }
    if (pkgIdLower) {
      return (
        state.packages.find(
          (p) =>
            p.inArchive &&
            String(p.packageId || p.wingetId || '')
              .trim()
              .toLowerCase() === pkgIdLower
        ) || null
      );
    }
    return null;
  }
  if (!pkgIdLower) return null;
  return (
    state.packages.find((p) => {
      const pId = String(p.packageId || p.wingetId || '')
        .trim()
        .toLowerCase();
      const pPm = String(p.packageManager || (p.wingetId ? 'winget' : ''))
        .trim()
        .toLowerCase();
      return pId === pkgIdLower && (!pPm || pPm === src);
    }) || null
  );
}

export function getVisibleBundleItems(bundle: Pick<Bundle, 'items'> | null | undefined): BundleItem[] {
  const rawItems = Array.isArray(bundle?.items) ? bundle.items : [];
  return rawItems.filter((entry) => {
    const matched = findMatchedPackageForBundlePolicy(entry);
    return evaluateItemPolicy(buildBundleItemPolicyPkg(entry, matched), 'view').visible;
  });
}

export function getVisibleBundles(): Bundle[] {
  return (state.bundles || []).filter((b) => {
    const items = Array.isArray(b?.items) ? b.items : [];
    if (items.length === 0) return true;
    return getVisibleBundleItems(b).length > 0;
  });
}

export function getTabCounts(): RendererTabCounts {
  return {
    ...computeTabCounts(getVisibleTabPackages(), {
      visibleHiddenCats: state.settings.visibleHiddenCats || [],
      versionCompareDepth: state.settings.versionCompareDepth ?? 3,
      bundlesCount: getVisibleBundles().length,
      ignoredUpdates: state.ignoredUpdates,
      accessPolicy: getAccessPolicy(),
      isAdmin: isAdminAuthenticated(),
      updateScope: state.updateScope,
      isProviderUsableFn: isProviderUsable,
    }),
    dev: Array.isArray(state.devProjects) ? state.devProjects.length : 0,
  };
}

export function getUpdateScope(): UpdateScope {
  return normalizeUpdateScope(state.updateScope);
}

export function setUpdateScope(scope: unknown): void {
  state.updateScope = normalizeUpdateScope(scope);
}

export function isDevTabEnabled(): boolean {
  return state.settings.showDevTab !== false;
}

export function hasConfiguredArchivePath(): boolean {
  return hasConfiguredArchive(state.settings);
}

export function getCatalogViewMode(): CatalogViewMode {
  return normalizeCatalogViewMode(state.settings?.catalogViewMode);
}

/**
 * Schaltet den Ansichtsmodus ('cards' | 'table') um und speichert ihn dauerhaft.
 */
export async function setCatalogViewMode(mode: unknown): Promise<CatalogViewMode> {
  const cleanMode = normalizeCatalogViewMode(mode);
  state.settings = {
    ...(state.settings || {}),
    catalogViewMode: cleanMode,
  };
  try {
    if (typeof window.electronAPI?.saveCatalogViewMode === 'function') {
      await window.electronAPI.saveCatalogViewMode(cleanMode);
    } else if (typeof window.electronAPI?.saveSettings === 'function') {
      await window.electronAPI.saveSettings({ catalogViewMode: cleanMode });
    }
  } catch {
    // UI-Wechsel bleibt lokal aktiv, auch wenn Speichern fehlschlaegt
  }
  return cleanMode;
}

/**
 * Liefert das Auswahl-Set fuer den jeweiligen Katalog-Tab ('updates' | 'installed' | 'archive').
 */
export function getSelectedIdsForTab(tab: string = state.activeTab): Set<string> {
  if (tab === 'installed') return state.selectedInstalledIds;
  if (tab === 'archive') return state.selectedArchiveIds;
  return state.selectedUpdateIds;
}

export function getSelectedDevProject(): DevProjectListEntry | null {
  if (!state.devSelectedProjectId) return null;
  return state.devProjects.find((p) => p.id === state.devSelectedProjectId) || null;
}

export function getTotalDevPendingUpdates(): number {
  let total = 0;
  for (const proj of state.devProjects || []) {
    const scan = state.devScanByProjectId?.[proj.id];
    if (Array.isArray(scan?.updates)) {
      total += scan.updates.length;
    }
  }
  return total;
}

export function setDevScanResult(
  projectId: string | null | undefined,
  scanRes: DevScanResult | null | undefined,
  { checkedUpdates = true }: SetDevScanResultOptions = {}
): void {
  const cleanId = String(projectId || '').trim();
  if (!cleanId || !scanRes || typeof scanRes !== 'object') return;
  const prev = state.devScanByProjectId[cleanId];
  const preservedUpdates =
    !checkedUpdates && Array.isArray(prev?.updates) && prev.hasCheckedUpdates
      ? prev.updates
      : Array.isArray(scanRes.updates)
        ? scanRes.updates
        : [];

  state.devScanByProjectId[cleanId] = {
    ...scanRes,
    updates: preservedUpdates,
    hasCheckedUpdates: Boolean(checkedUpdates || prev?.hasCheckedUpdates),
  };

  if (scanRes.project && typeof scanRes.project === 'object') {
    const idx = state.devProjects.findIndex((p) => p.id === cleanId);
    if (idx !== -1) {
      state.devProjects[idx] = { ...state.devProjects[idx], ...(scanRes.project as Partial<DevProjectListEntry>) };
    }
  }
}

export function resetDevWorkspaceForProject(projectId: string | null | undefined): void {
  const cleanId = projectId || null;
  state.devSelectedProjectId = cleanId;
  const nextWs = createInitialDevWorkspace();
  if (cleanId && state.devManagerFilterByProjectId[cleanId]) {
    nextWs.managerFilter = state.devManagerFilterByProjectId[cleanId];
  }
  state.devWorkspace = nextWs;
}

export function setDevManagerFilter(projectId: string | null | undefined, managerFilter: string): void {
  const cleanFilter = String(managerFilter || 'all')
    .trim()
    .toLowerCase();
  state.devWorkspace.managerFilter = cleanFilter || 'all';
  const cleanId = String(projectId || '').trim();
  if (cleanId) {
    state.devManagerFilterByProjectId[cleanId] = state.devWorkspace.managerFilter;
  }
}

export function getDevConsoleUiState(projectId: string | null | undefined): DevConsoleUiState {
  const cleanId = String(projectId || '').trim();
  if (!cleanId) {
    return { open: false, viewMode: 'formatted', autoScroll: true, selectedRunId: null };
  }
  if (!state.devConsoleUiByProjectId[cleanId]) {
    state.devConsoleUiByProjectId[cleanId] = {
      open: false,
      viewMode: 'formatted',
      autoScroll: true,
      selectedRunId: null,
    };
  }
  return state.devConsoleUiByProjectId[cleanId];
}

export function getDevConsoleRuns(projectId: string | null | undefined): DevConsoleRun[] {
  const cleanId = String(projectId || '').trim();
  if (!cleanId) return [];
  return state.devConsoleRunsByProjectId[cleanId] || [];
}

export function handleIncomingDevConsoleEvent(event: DevConsoleEvent): DevConsoleRun[] {
  const projectId = String(event?.projectId || '').trim();
  if (!projectId) return [];
  const prevRuns = state.devConsoleRunsByProjectId[projectId] || [];
  const nextRuns = applyDevConsoleEvent(prevRuns, event);
  state.devConsoleRunsByProjectId[projectId] = nextRuns;

  const ui = getDevConsoleUiState(projectId);
  if (event.phase === 'start') {
    ui.selectedRunId = event.runId;
    ui.open = true;
  } else if (event.phase === 'end') {
    const finished = nextRuns.find((r) => r.runId === event.runId);
    if (finished && (finished.status === 'error' || finished.summary.issues.length > 0)) {
      ui.open = true;
    }
    if (!ui.selectedRunId) {
      ui.selectedRunId = event.runId;
    }
  }
  return nextRuns;
}

export function clearDevConsoleRuns(projectId: string | null | undefined): void {
  const cleanId = String(projectId || '').trim();
  if (!cleanId) return;
  const current = state.devConsoleRunsByProjectId[cleanId] || [];
  const stillRunning = current.filter((r) => r.status === 'running');
  state.devConsoleRunsByProjectId[cleanId] = stillRunning;
  const ui = getDevConsoleUiState(cleanId);
  ui.selectedRunId = stillRunning[0]?.runId ?? null;
}

export function getDevStagedUpdates(projectId: string | null | undefined): DevStagedUpdateItem[] {
  const cleanId = String(projectId || '').trim();
  if (!cleanId) return [];
  return state.devStagedUpdatesByProjectId[cleanId] || [];
}

export function setDevStagedUpdates(
  projectId: string | null | undefined,
  items: readonly Partial<DevStagedUpdateItem>[]
): DevStagedUpdateItem[] {
  const cleanId = String(projectId || '').trim();
  if (!cleanId) return [];
  const normalized = normalizeStagedUpdates(items);
  state.devStagedUpdatesByProjectId[cleanId] = normalized;
  return normalized;
}

export function stageDevUpdate(
  projectId: string | null | undefined,
  item: Partial<DevStagedUpdateItem>
): DevStagedUpdateItem[] {
  const cleanId = String(projectId || '').trim();
  if (!cleanId) return [];
  const current = getDevStagedUpdates(cleanId);
  return setDevStagedUpdates(cleanId, [...current, item]);
}

export function unstageDevUpdate(
  projectId: string | null | undefined,
  manager: string,
  name: string
): DevStagedUpdateItem[] {
  const cleanId = String(projectId || '').trim();
  if (!cleanId) return [];
  const targetMgr = String(manager || '')
    .trim()
    .toLowerCase();
  const targetName = String(name || '')
    .trim()
    .toLowerCase();
  const next = getDevStagedUpdates(cleanId).filter(
    (entry) => !(entry.manager === targetMgr && entry.name.toLowerCase() === targetName)
  );
  state.devStagedUpdatesByProjectId[cleanId] = next;
  return next;
}

export function clearDevStagedUpdates(projectId: string | null | undefined): void {
  const cleanId = String(projectId || '').trim();
  if (!cleanId) return;
  state.devStagedUpdatesByProjectId[cleanId] = [];
}

export function getDevProjectBackups(projectId: string | null | undefined): DevBackupSnapshot[] {
  const cleanId = String(projectId || '').trim();
  if (!cleanId) return [];
  return state.devBackupsByProjectId[cleanId] || [];
}

export function getDevProjectBackupDir(projectId: string | null | undefined): string {
  const cleanId = String(projectId || '').trim();
  if (!cleanId) return '';
  return state.devBackupDirByProjectId[cleanId] || '';
}

export function setDevProjectBackups(
  projectId: string | null | undefined,
  snapshots: readonly DevBackupSnapshot[] | null | undefined
): DevBackupSnapshot[] {
  const cleanId = String(projectId || '').trim();
  if (!cleanId) return [];
  const next = Array.isArray(snapshots) ? [...snapshots] : [];
  state.devBackupsByProjectId[cleanId] = next;
  return next;
}

export async function refreshDevProjectBackups(projectId: string | null | undefined): Promise<DevBackupSnapshot[]> {
  const cleanId = String(projectId || '').trim();
  if (!cleanId || typeof window.electronAPI?.listDevBackups !== 'function') return [];
  try {
    const res = await window.electronAPI.listDevBackups(cleanId);
    if (res?.success) {
      if (typeof res.backupDir === 'string' && res.backupDir.trim()) {
        state.devBackupDirByProjectId[cleanId] = res.backupDir.trim();
      }
      if (Array.isArray(res.snapshots)) {
        return setDevProjectBackups(cleanId, res.snapshots);
      }
    }
  } catch {
    // Backup-Ladefehler nicht fatal
  }
  return getDevProjectBackups(cleanId);
}

export function setDevProjectSortMode(mode: unknown): DevProjectSortMode {
  const normalized = normalizeDevProjectSortMode(mode);
  state.devProjectSortMode = normalized;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(DEV_PROJECT_SORT_STORAGE_KEY, normalized);
    }
  } catch {
    // Persistenzfehler ignorieren
  }
  return normalized;
}

export function setDevProjectTypeFilter(filter: unknown): string {
  const normalized = normalizeDevProjectTypeFilter(filter);
  state.devProjectTypeFilter = normalized;
  return normalized;
}

export function setDevAuditHints(projectId: string | null | undefined, hints: readonly DevDryRunAuditHint[]): void {
  const cleanId = String(projectId || '').trim();
  if (!cleanId) return;
  state.devAuditHintsByProjectId[cleanId] = Array.isArray(hints) ? [...hints] : [];
}

export function getDevAuditHints(projectId: string | null | undefined): DevDryRunAuditHint[] {
  const cleanId = String(projectId || '').trim();
  if (!cleanId) return [];
  return state.devAuditHintsByProjectId[cleanId] || [];
}

export function getDevManifestTools(projectId: string | null | undefined): DevManifestToolsSnapshot | null {
  const cleanId = String(projectId || '').trim();
  if (!cleanId) return null;
  return state.devManifestToolsByProjectId[cleanId] || null;
}

export function setDevManifestTools(
  projectId: string | null | undefined,
  snapshot: DevManifestToolsSnapshot | null | undefined,
  { resetDraft = false, syncHintPending = false }: { resetDraft?: boolean; syncHintPending?: boolean } = {}
): DevManifestToolsSnapshot | null {
  const cleanId = String(projectId || '').trim();
  if (!cleanId || !snapshot) return null;
  state.devManifestToolsByProjectId[cleanId] = snapshot;

  const prevDraft = state.devOverridesDraftByProjectId[cleanId];
  if (snapshot.overrides) {
    if (resetDraft || !prevDraft || !prevDraft.dirty || prevDraft.field !== snapshot.overrides.field) {
      state.devOverridesDraftByProjectId[cleanId] = {
        field: snapshot.overrides.field,
        entries: snapshot.overrides.entries.map((e) => ({ ...e })),
        dirty: false,
        syncHintPending: syncHintPending || Boolean(prevDraft?.syncHintPending),
      };
    }
  } else {
    delete state.devOverridesDraftByProjectId[cleanId];
  }
  return snapshot;
}

export function getDevOverridesDraft(projectId: string | null | undefined): DevOverridesDraftState | null {
  const cleanId = String(projectId || '').trim();
  if (!cleanId) return null;
  const existing = state.devOverridesDraftByProjectId[cleanId];
  if (existing) return existing;
  const tools = getDevManifestTools(cleanId);
  if (!tools?.overrides) return null;
  const created: DevOverridesDraftState = {
    field: tools.overrides.field,
    entries: tools.overrides.entries.map((e) => ({ ...e })),
    dirty: false,
    syncHintPending: false,
  };
  state.devOverridesDraftByProjectId[cleanId] = created;
  return created;
}

export async function refreshDevProjectManifestTools(
  projectId: string | null | undefined,
  { resetDraft = false }: { resetDraft?: boolean } = {}
): Promise<DevManifestToolsSnapshot | null> {
  const cleanId = String(projectId || '').trim();
  if (!cleanId || typeof window.electronAPI?.devReadManifestTools !== 'function') return null;
  state.devManifestToolsLoadingIds.add(cleanId);
  try {
    const res = await window.electronAPI.devReadManifestTools(cleanId);
    if (res?.success) {
      const snap: DevManifestToolsSnapshot = {
        jsManager: res.jsManager ?? null,
        hasPackageJson: Boolean(res.hasPackageJson),
        hasComposerJson: Boolean(res.hasComposerJson),
        scripts: Array.isArray(res.scripts) ? res.scripts : [],
        quickCheckScripts: Array.isArray(res.quickCheckScripts) ? res.quickCheckScripts : [],
        overrides: res.overrides ?? null,
        warnings: Array.isArray(res.warnings) ? res.warnings : [],
      };
      return setDevManifestTools(cleanId, snap, { resetDraft });
    }
  } catch {
    // Manifest-Ladefehler nicht fatal
  } finally {
    state.devManifestToolsLoadingIds.delete(cleanId);
  }
  return getDevManifestTools(cleanId);
}

export function getActiveSortMode(): string {
  return isCatalogTab(state.activeTab) ? state.sortModes[state.activeTab] || 'az' : 'az';
}

export function setActiveSortMode(mode: string): void {
  if (isCatalogTab(state.activeTab)) {
    state.sortModes[state.activeTab] = mode;
  }
}

export function applyDefaultSortModesFromSettings(settings: AppConfig | null | undefined): void {
  state.sortModes = normalizeDefaultSortModes(settings?.defaultSortModes);
}

export function getActiveOriginFilter(): string {
  return isOriginFilterTab(state.activeTab) ? state.originFilters[state.activeTab] || 'all' : 'all';
}

export function setActiveOriginFilter(filter: string): void {
  if (isOriginFilterTab(state.activeTab)) {
    state.originFilters[state.activeTab] = filter;
  }
}

export function getActiveFilterMode(tab: string = state.activeTab): CatalogFilterMode {
  const current = isCatalogTab(tab) ? state.filterModes[tab] : 'all';
  return normalizeCatalogFilterMode(tab, current || 'all');
}

export function setActiveFilterMode(mode: unknown, tab: string = state.activeTab): void {
  if (isCatalogTab(tab)) {
    state.filterModes[tab] = normalizeCatalogFilterMode(tab, mode);
  }
}

export function getActiveTag(tab: string = state.activeTab): string | null {
  return isCatalogTab(tab) ? state.activeTags[tab] || null : null;
}

export function setActiveTag(tag: string | null | undefined, tab: string = state.activeTab): void {
  if (isCatalogTab(tab)) {
    state.activeTags[tab] = tag || null;
  }
}

export function isItemNew(
  item: { updatedAt?: number | string | null; addedAt?: number | string | null } | null | undefined
): boolean {
  const days = state.settings.newBadgeDays ?? 14;
  if (days <= 0 || !item) return false;
  const rawTs = item.updatedAt || item.addedAt || 0;
  const ts = typeof rawTs === 'number' ? rawTs : Number(rawTs) || 0;
  return ts > 0 && Date.now() - ts < days * 24 * 60 * 60 * 1000;
}

export async function refreshCatalogData(): Promise<void> {
  const [catalogData, settingsData] = await Promise.all([
    window.electronAPI.loadCatalog(),
    window.electronAPI.getSettings(),
  ]);

  state.settings = settingsData || {};
  state.favorites = Array.isArray(state.settings.favorites) ? [...state.settings.favorites] : [];

  state.catalog = (catalogData || []).map((item) => {
    const tags: string[] = [];
    if (item.mainCategory) tags.push(item.mainCategory);
    if (item.subCategories?.length) tags.push(...item.subCategories);
    return { ...item, tags };
  });

  state.availableHiddenCats = [
    ...new Set(state.catalog.map((i) => i.hiddenCategory).filter((cat): cat is string => Boolean(cat))),
  ];
  rebuildUnifiedPackages();
}

export async function refreshProviders({ checkAvailability = false }: RefreshProvidersOptions = {}): Promise<void> {
  const res =
    checkAvailability && typeof window.electronAPI?.checkAllProvidersAvailability === 'function'
      ? await window.electronAPI.checkAllProvidersAvailability()
      : await window.electronAPI.listProviders();

  state.providers = Array.isArray(res?.providers) ? res.providers : [];
  const searchableUsable = filterUsableProviders(state.providers, { capability: 'search' }).map((p) => p.id);
  const usableSet = new Set(searchableUsable);

  if (!providersInitialized) {
    providersInitialized = true;
    state.discoverSelectedProviders = searchableUsable;
    for (const id of searchableUsable) knownUsableSearchProviders.add(id);
  } else {
    state.discoverSelectedProviders = state.discoverSelectedProviders.filter((id) => usableSet.has(id));
    for (const id of searchableUsable) {
      if (!knownUsableSearchProviders.has(id)) {
        knownUsableSearchProviders.add(id);
        if (!state.discoverSelectedProviders.includes(id)) {
          state.discoverSelectedProviders.push(id);
        }
      }
    }
    if (state.discoverSelectedProviders.length === 0 && searchableUsable.length > 0) {
      state.discoverSelectedProviders = searchableUsable;
    }
  }

  if (Array.isArray(state.discoverResults) && state.discoverResults.length > 0) {
    state.discoverResults = state.discoverResults.filter((pkg) => {
      const pid = String(pkg.providerId || pkg.packageManager || '').toLowerCase();
      return !pid || usableSet.has(pid);
    });
  }
  if (state.discoverByProvider && typeof state.discoverByProvider === 'object') {
    const nextByProvider: Record<string, DiscoverProviderResultBucket> = {};
    for (const [id, entry] of Object.entries(state.discoverByProvider)) {
      if (usableSet.has(id.toLowerCase())) {
        nextByProvider[id] = entry;
      }
    }
    state.discoverByProvider = nextByProvider;
  }
}

export function setInstalledApps(programs: readonly InstalledApp[] | null | undefined): void {
  state.installedApps = Array.isArray(programs) ? [...programs] : [];
  state.hasScannedInstalled = true;
  state.isScanningInstalled = false;
  state.pcIconTried.clear();
  rebuildUnifiedPackages();
}

export async function toggleFavorite(id: string): Promise<void> {
  const idx = state.favorites.indexOf(id);
  if (idx > -1) state.favorites.splice(idx, 1);
  else state.favorites.push(id);

  if (typeof window.electronAPI?.saveFavorites === 'function') {
    await window.electronAPI.saveFavorites(state.favorites);
  } else {
    await window.electronAPI.saveSettings({ favorites: state.favorites });
  }
}

export function applyAuthStatus(
  status: AuthStatus | Partial<RendererAuthStatusState> | null | undefined
): RendererAuthStatusState {
  if (!status || typeof status !== 'object') return state.authStatus;
  const nextPathSource: AuthPolicyPathSource =
    status.pathSource === 'hklm' || status.pathSource === 'config' || status.pathSource === 'default'
      ? status.pathSource
      : state.authStatus.pathSource;
  state.authStatus = {
    ...state.authStatus,
    enabled: Boolean(status.enabled),
    isAuthenticated: Boolean(status.isAuthenticated),
    username: typeof status.username === 'string' ? status.username : state.authStatus.username,
    authenticatedUser:
      typeof status.authenticatedUser === 'string' ? status.authenticatedUser : state.authStatus.authenticatedUser,
    sessionTimeoutMinutes:
      typeof status.sessionTimeoutMinutes === 'number'
        ? status.sessionTimeoutMinutes
        : state.authStatus.sessionTimeoutMinutes,
    lastActivityAt:
      typeof status.lastActivityAt === 'number' || status.lastActivityAt === null
        ? status.lastActivityAt
        : state.authStatus.lastActivityAt,
    policyPath: typeof status.policyPath === 'string' ? status.policyPath : state.authStatus.policyPath,
    configuredPolicyPath:
      typeof status.configuredPolicyPath === 'string'
        ? status.configuredPolicyPath
        : state.authStatus.configuredPolicyPath,
    defaultPolicyPath:
      typeof status.defaultPolicyPath === 'string' ? status.defaultPolicyPath : state.authStatus.defaultPolicyPath,
    pathSource: nextPathSource,
    isHklmLocked: Boolean(status.isHklmLocked),
    hklmPolicyPath: typeof status.hklmPolicyPath === 'string' ? status.hklmPolicyPath : state.authStatus.hklmPolicyPath,
    isReadOnlyPolicy: Boolean(status.isReadOnlyPolicy),
    policyExists: Boolean(status.policyExists),
    integrityValid: status.integrityValid !== false,
    integrityWarning:
      typeof status.integrityWarning === 'string' ? status.integrityWarning : state.authStatus.integrityWarning,
    integrityChecksum:
      typeof status.integrityChecksum === 'string' ? status.integrityChecksum : state.authStatus.integrityChecksum,
    platformSupportedForHklm: status.platformSupportedForHklm !== false,
    accessPolicy: normalizeAccessPolicy(status.accessPolicy),
  };
  return state.authStatus;
}

export async function refreshAuthStatus(): Promise<RendererAuthStatusState> {
  if (typeof window.electronAPI?.getAuthStatus !== 'function') {
    return state.authStatus;
  }
  try {
    const status = await window.electronAPI.getAuthStatus();
    return applyAuthStatus(status);
  } catch {
    return state.authStatus;
  }
}

export async function refreshBundles(): Promise<void> {
  if (typeof window.electronAPI?.loadBundles !== 'function') {
    state.bundlesIpcUnavailable = true;
    state.bundles = [];
    console.warn('Buendel-API nicht verfuegbar - bitte Electron-App bzw. Dev-Server einmal neu starten.');
    return;
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await window.electronAPI.loadBundles();
      state.bundlesIpcUnavailable = false;
      if (res?.success === false && res.error) {
        console.error('Fehler beim Laden der Buendel:', res.error);
      }
      state.bundles = Array.isArray(res?.bundles) ? res.bundles : [];
      return;
    } catch (err: unknown) {
      const msg = getErrorMessage(err);
      if (/No handler registered/i.test(msg)) {
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          continue;
        }
        state.bundlesIpcUnavailable = true;
        console.warn('Buendel-IPC-Handler noch nicht geladen - bitte Electron-App / npm run dev einmal neu starten.');
      } else {
        state.bundlesIpcUnavailable = false;
        console.error('Fehler beim Laden der Buendel:', err);
      }
      state.bundles = [];
      return;
    }
  }
}

export async function refreshIgnoredUpdates(): Promise<void> {
  if (typeof window.electronAPI?.loadIgnoredUpdates !== 'function') {
    state.ignoredUpdates = [];
    return;
  }
  try {
    const res = await window.electronAPI.loadIgnoredUpdates();
    if (res?.success === false && res.error) {
      console.error('Fehler beim Laden der Ignorierliste:', res.error);
    }
    state.ignoredUpdates = Array.isArray(res?.entries) ? res.entries : [];
  } catch (err: unknown) {
    console.error('Fehler beim Laden der Ignorierliste:', err);
    state.ignoredUpdates = [];
  }
}

export async function refreshDevProjects(): Promise<void> {
  if (typeof window.electronAPI?.listDevProjects !== 'function') {
    state.devProjectsIpcUnavailable = true;
    state.devProjects = [];
    return;
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await window.electronAPI.listDevProjects();
      state.devProjectsIpcUnavailable = false;
      if (res?.success === false && res.error) {
        console.error('Fehler beim Laden der DEV-Projekte:', res.error);
      }
      state.devProjects = Array.isArray(res?.projects) ? res.projects : [];
      if (Array.isArray(res?.projectTypes)) {
        state.devProjectTypes = [...res.projectTypes];
      }
      const activeIds = new Set(state.devProjects.map((p) => p.id));
      for (const cachedId of Object.keys(state.devScanByProjectId)) {
        if (!activeIds.has(cachedId)) {
          delete state.devScanByProjectId[cachedId];
        }
      }
      if (state.devSelectedProjectId && !activeIds.has(state.devSelectedProjectId)) {
        state.devSelectedProjectId = null;
      }
      return;
    } catch (err: unknown) {
      const msg = getErrorMessage(err);
      if (/No handler registered/i.test(msg)) {
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          continue;
        }
        state.devProjectsIpcUnavailable = true;
      } else {
        state.devProjectsIpcUnavailable = false;
        console.error('Fehler beim Laden der DEV-Projekte:', err);
      }
      state.devProjects = [];
      return;
    }
  }
}

export async function refreshDevBundles(): Promise<void> {
  if (typeof window.electronAPI?.loadDevBundles !== 'function') {
    state.devBundlesIpcUnavailable = true;
    state.devBundles = [];
    return;
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await window.electronAPI.loadDevBundles();
      state.devBundlesIpcUnavailable = false;
      if (res?.success === false && res.error) {
        console.error('Fehler beim Laden der Dev-Buendel:', res.error);
      }
      state.devBundles = Array.isArray(res?.bundles) ? res.bundles : [];
      return;
    } catch (err: unknown) {
      const msg = getErrorMessage(err);
      if (/No handler registered/i.test(msg)) {
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          continue;
        }
        state.devBundlesIpcUnavailable = true;
      } else {
        state.devBundlesIpcUnavailable = false;
        console.error('Fehler beim Laden der Dev-Buendel:', err);
      }
      state.devBundles = [];
      return;
    }
  }
}
