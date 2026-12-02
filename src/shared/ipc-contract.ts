/**
 * Zentraler, typsicherer IPC-Vertrag zwischen Main, Preload und Renderer.
 * Reine TypeScript-Definitionen & leichte Runtime-Konstanten (0 Node-/Electron-Imports,
 * voll kompatibel mit Browser/Renderer-Bundle und nativem Node-Type-Stripping).
 */

export type ScanMode = 'all' | 'online-only' | 'archive-only' | 'pc-only';
export type CatalogViewMode = 'cards' | 'table';
export type MainTabId = 'updates' | 'installed' | 'archive' | 'discover' | 'bundles' | 'dev';
export type MultiProviderStrategy = 'priority-first' | 'newest-version';

export interface ProviderBinding {
  provider: string;
  packageId: string;
  latestVersion: string | null;
  installedViaThisProvider: boolean;
  confidence: number;
  origin: 'manual' | 'installed' | 'auto' | 'suggested';
  checkedAt: number;
}

export interface RejectedProviderBinding {
  provider: string;
  packageId: string;
  rejectedAt: number;
}

export interface CatalogItem {
  id?: string;
  name?: string;
  path?: string;
  primaryPath?: string;
  icon?: string | null;
  cachedIconPath?: string | null;
  description?: string;
  mainCategory?: string;
  subCategories?: string[];
  tags?: string[];
  os?: string[];
  installPaths?: string[];
  autoPaths?: string[];
  lastFiles?: string[];
  screenshots?: string[];
  packageManager?: string;
  packageId?: string;
  wingetId?: string;
  webVersion?: string | null;
  webSourceType?: string;
  webVersionUrl?: string;
  pinnedProvider?: string | null;
  providerBindings?: ProviderBinding[];
  rejectedBindings?: RejectedProviderBinding[];
  fileHashes?: Record<string, string>;
  keepAllVersions?: boolean;
  isInstalled?: boolean;
  validInstallPath?: string | null;
  installedVersion?: string | null;
  archiveOffline?: boolean;
  [key: string]: unknown;
}

export interface InstalledApp {
  id: string;
  name: string;
  publisher?: string;
  packageManager?: string | null;
  packageId?: string | null;
  installedVersion?: string | null;
  availableVersion?: string | null;
  hasUpdate?: boolean;
  inArchive?: boolean;
  archiveItemId?: string | null;
  archivePath?: string | null;
  archiveIcon?: string | null;
  cachedIconPath?: string | null;
  installLocation?: string;
  uninstallString?: string;
  quietUninstallString?: string;
  canUninstall?: boolean;
  providerBindings?: ProviderBinding[];
  [key: string]: unknown;
}

export interface ProviderInfo {
  id: string;
  name: string;
  category?: string;
  description?: string;
  uninstallWarning?: string;
  requiresAdminForBootstrap?: boolean;
  canInstallManager?: boolean;
  canUninstallManager?: boolean;
  isSystemComponent?: boolean;
  enabled?: boolean;
  availability?: {
    available: boolean;
    version: string | null;
    binaryPath?: string | null;
    error: string | null;
    checkedAt?: number;
  } | null;
  capabilities?: Record<string, boolean>;
  [key: string]: unknown;
}

export interface AppConfig {
  schemaVersion?: number;
  appFolder?: string;
  dataDir?: string;
  statePath?: string;
  archivePaths?: string[];
  targetPath?: string;
  jsonPath?: string;
  language?: string;
  theme?: string;
  catalogViewMode?: CatalogViewMode;
  startTab?: string;
  showDevTab?: boolean;
  enabledProviders?: string[];
  providerPriority?: string[];
  multiProviderStrategy?: MultiProviderStrategy;
  strictOriginLock?: boolean;
  providerSettings?: { vcpkgRoot?: string } & Record<string, unknown>;
  silentInstall?: boolean;
  versionCompareDepth?: number;
  minimizeToTrayOnClose?: boolean;
  backgroundCheckEnabled?: boolean;
  backgroundCheckIntervalMinutes?: number;
  autoUpdateEnabled?: boolean;
  scanOnStartup?: boolean;
  favorites?: string[];
  installedVersions?: Record<string, string>;
  [key: string]: unknown;
}

export interface JobSnapshot {
  id: string;
  type: string;
  title: string;
  detail: string;
  progress: number | null;
  status: 'running' | 'done' | 'error' | 'canceled';
  cancelable: boolean;
  action: { label: string; type: string; itemId?: string } | null;
}

export interface QueueItem {
  queueId: string;
  itemId?: string;
  name: string;
  status: string;
  progress?: number | null;
  detail?: string;
  error?: string;
  [key: string]: unknown;
}

export interface QueueState {
  isRunning: boolean;
  queue: QueueItem[];
  history?: QueueItem[];
  activeCount?: number;
  pendingCount?: number;
  completedCount?: number;
  failedCount?: number;
  canceledCount?: number;
  currentQueueId?: string | null;
  [key: string]: unknown;
}

export interface BackgroundStatus {
  isChecking: boolean;
  availableUpdateCount: number;
  lastCheckAt: number | null;
  nextCheckAt?: number | null;
  autoUpdateEnabled?: boolean;
  autoUpdatePaused: boolean;
  isElevated: boolean;
  [key: string]: unknown;
}

export interface AutostartStatus {
  supported: boolean;
  enabled: boolean;
  mode: string;
  adminTaskExists?: boolean;
  normalEnabled?: boolean;
  [key: string]: unknown;
}

export interface InstalledScanProgress {
  active: boolean;
  percent: number;
  completed: number;
  total: number;
  phase?: string;
  sources?: Array<{ id: string; label: string; status: string; error?: string }>;
}

export interface IpcResultBase {
  success: boolean;
  error?: string;
  canceled?: boolean;
  alreadyRunning?: boolean;
  authRequired?: boolean;
  code?: string;
  [key: string]: unknown;
}

export interface InstalledScanResult extends IpcResultBase {
  online?: boolean;
  programs?: InstalledApp[];
  stats?: {
    total: number;
    updatesAvailable: number;
    wingetManaged: number;
    inArchive: number;
  };
  failedProviders?: Array<{ id: string; name: string; error: string }>;
  wingetAvailable?: boolean;
  scannedAt?: number;
}

export interface InstalledSnapshotResult extends IpcResultBase {
  hasSnapshot: boolean;
  programs: InstalledApp[];
  scannedAt: number | null;
}

export interface BatchDownloadResult extends IpcResultBase {
  downloaded?: number;
  failed?: number;
  skipped?: number;
}

export interface DiagnosticExportResult extends IpcResultBase {
  filePath?: string;
  logCount?: number;
}

export interface AdminSessionStatus {
  mode: string;
  isProcessElevated: boolean;
  isSessionActive: boolean;
  canUseAdmin: boolean;
  workerPid?: number | null;
  startedAt?: number | null;
  supported?: boolean;
  [key: string]: unknown;
}

export interface AuthStatus {
  enabled?: boolean;
  isAdmin?: boolean;
  authenticated?: boolean;
  accessPolicy?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface DevScanResult extends IpcResultBase {
  unavailable?: boolean;
  project?: { id?: string; name?: string } & Record<string, unknown>;
  installed?: unknown[];
  updates?: unknown[];
}

export interface EnqueueUpdatesResult extends IpcResultBase {
  added?: number;
  blockedCount?: number;
  blockedItems?: Array<{ error?: string } & Record<string, unknown>>;
  adminPrompt?: { canceled?: boolean };
}

export interface DetectInstallerPayload {
  filePath?: string;
  name?: string;
  packageId?: string;
  publisher?: string;
  [key: string]: unknown;
}

export interface ProviderSearchResult {
  id?: string;
  packageId?: string;
  providerId?: string;
  packageManager?: string;
  name?: string;
  version?: string;
  bucket?: string;
  icon?: string;
  homepage?: string;
  [key: string]: unknown;
}

export interface WingetMatcherCandidate {
  name: string;
  packageId: string;
  version?: string;
  [key: string]: unknown;
}

export interface WingetMatcherEntry {
  itemId: string;
  itemName: string;
  itemPath: string;
  folderName?: string;
  stage: string;
  preselected?: boolean;
  selectedPackageId: string;
  candidates: WingetMatcherCandidate[];
  matchReason?: string;
  matchReasonKey?: string;
  matchReasonParams?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface DetectInstallerResult extends IpcResultBase {
  type?: string;
  label?: string;
  suggestedArgs?: string;
  matchedSignature?: string;
  hint?: string;
  adwareWarning?: { flagged?: boolean; reason?: string };
}

export interface SelectDirOptions {
  defaultPath?: string;
  defaultToArchive?: boolean;
  title?: string;
  [key: string]: unknown;
}

export interface AppInfo {
  version: string;
  installKind: string;
  arch: string;
  isAllUsersInstall: boolean;
  isPackaged: boolean;
  dataDir: string;
}

/**
 * Typisierte Zuordnung aller zentralen `ipcMain.handle` / `ipcRenderer.invoke` Channels.
 */
export interface IpcInvokeMap {
  'get-jobs': { args: []; return: JobSnapshot[] };
  'cancel-job': { args: [jobId: string]; return: boolean };
  'dismiss-job': { args: [jobId: string]; return: undefined };
  'queue-enqueue': { args: [items: unknown[], opts?: Record<string, unknown>]; return: EnqueueUpdatesResult };
  'queue-reorder': { args: [fromIndex: number, toIndex: number]; return: IpcResultBase & { state?: QueueState } };
  'queue-cancel-item': { args: [queueId: string]; return: IpcResultBase };
  'queue-cancel-all': { args: []; return: IpcResultBase };
  'queue-get-state': { args: []; return: QueueState };
  'load-catalog': { args: []; return: CatalogItem[] };
  'run-scan': { args: [mode?: string]; return: IpcResultBase };
  'scan-single': { args: [folderPath: string]; return: IpcResultBase };
  'save-meta-json': { args: [targetPath: string, data: Record<string, unknown>]; return: IpcResultBase };
  'scan-local-versions': { args: [opts?: Record<string, unknown>]; return: IpcResultBase };
  'scan-installed-software': {
    args: [opts?: { silent?: boolean; online?: boolean; includeSystemComponents?: boolean }];
    return: InstalledScanResult;
  };
  'check-online-provider-upgrades': { args: [opts?: { silent?: boolean }]; return: InstalledScanResult };
  'load-installed-snapshot': { args: []; return: InstalledSnapshotResult };
  'detect-installer': { args: [payload?: DetectInstallerPayload]; return: DetectInstallerResult };
  'copy-files-to-pc': { args: [sourceFiles: string[]]; return: IpcResultBase & { dest?: string } };
  'select-dir': { args: [opts?: SelectDirOptions]; return: string | null };
  'providers-list': {
    args: [];
    return: { providers: ProviderInfo[]; planned: Array<{ id?: string; name?: string } & Record<string, unknown>> };
  };
  'providers-set-enabled': { args: [id: string, enabled: boolean]; return: IpcResultBase };
  'providers-check-availability': { args: [id: string]; return: Record<string, unknown> };
  'providers-check-all-availability': { args: []; return: IpcResultBase };
  'check-web-versions': { args: [opts?: Record<string, unknown>]; return: IpcResultBase };
  'resolve-archive-providers': { args: [opts?: Record<string, unknown>]; return: IpcResultBase };
  'set-pinned-provider': { args: [itemId: string, providerId: string | null]; return: IpcResultBase };
  'confirm-provider-binding': {
    args: [itemId: string, providerId: string, packageId: string];
    return: IpcResultBase;
  };
  'reject-provider-binding': {
    args: [itemId: string, providerId: string, packageId: string];
    return: IpcResultBase;
  };
  'get-app-info': { args: []; return: AppInfo };
  'get-settings': { args: []; return: AppConfig };
  'save-settings': { args: [settings: Partial<AppConfig>]; return: IpcResultBase };
  'save-favorites': { args: [favorites: string[]]; return: IpcResultBase };
  'save-catalog-view-mode': { args: [viewMode: CatalogViewMode]; return: IpcResultBase };
  'tray-sync-update-count': { args: [count: number]; return: IpcResultBase & { updateCount?: number } };
  'background-get-status': { args: []; return: BackgroundStatus };
  'background-check-now': { args: []; return: IpcResultBase };
  'background-set-auto-update-paused': { args: [paused: boolean]; return: BackgroundStatus };
  'export-diagnostic-bundle': { args: []; return: DiagnosticExportResult };
  'open-logs-folder': { args: []; return: IpcResultBase & { dir?: string } };
  'create-backup': { args: []; return: IpcResultBase };
  'restore-backup': { args: []; return: IpcResultBase };
}

/**
 * Typisierte Main -> Renderer Push-Events (`webContents.send`).
 */
export interface IpcEventMap {
  'jobs-updated': JobSnapshot[];
  'queue-updated': QueueState;
  'installed-scan-progress': InstalledScanProgress;
  'background-status-updated': BackgroundStatus;
  'admin-session-updated': Record<string, unknown>;
  'auth-status-updated': Record<string, unknown>;
  'language-changed': Record<string, unknown>;
  'navigate-tab': MainTabId;
  'open-settings': string;
}

/**
 * Typisierte Renderer -> Main Fire-and-Forget Send-Channels (`ipcRenderer.send`).
 */
export interface IpcSendMap {
  'open-path': [folderPath: string];
  'open-url': [url: string];
  'ui-active-tab-changed': [tab: string];
}

export const CORE_IPC_INVOKE_CHANNELS = Object.freeze([
  'get-jobs',
  'cancel-job',
  'dismiss-job',
  'queue-enqueue',
  'queue-reorder',
  'queue-cancel-item',
  'queue-cancel-all',
  'queue-get-state',
  'load-catalog',
  'run-scan',
  'scan-single',
  'save-meta-json',
  'scan-local-versions',
  'scan-installed-software',
  'check-online-provider-upgrades',
  'load-installed-snapshot',
  'providers-list',
  'providers-set-enabled',
  'providers-check-availability',
  'providers-check-all-availability',
  'check-web-versions',
  'resolve-archive-providers',
  'set-pinned-provider',
  'confirm-provider-binding',
  'reject-provider-binding',
  'get-app-info',
  'get-settings',
  'save-settings',
  'save-favorites',
  'save-catalog-view-mode',
  'tray-sync-update-count',
  'background-get-status',
  'background-check-now',
  'background-set-auto-update-paused',
  'export-diagnostic-bundle',
  'open-logs-folder',
  'create-backup',
  'restore-backup',
] as const);

const CORE_IPC_CHANNEL_SET = new Set<string>(CORE_IPC_INVOKE_CHANNELS);

export function isCoreIpcInvokeChannel(channel: string): boolean {
  return CORE_IPC_CHANNEL_SET.has(channel);
}

type DynamicPayload = Record<string, unknown>;
type DynamicResponse = Record<string, unknown> & {
  success?: boolean;
  error?: string;
  canceled?: boolean;
};

/**
 * Typsichere `window.electronAPI`-Schnittstelle (exponiert durch `src/preload/index.js`).
 */
export interface ElectronAPI {
  getFilePath: (file: File) => string;
  openPath: (p: string) => void;
  openUrl: (url: string) => void;
  notifyActiveTab: (tab: string) => void;

  getJobs: () => Promise<JobSnapshot[]>;
  cancelJob: (jobId: string) => Promise<boolean>;
  dismissJob: (jobId: string) => Promise<undefined>;
  onJobsUpdated: (cb: (jobs: JobSnapshot[]) => void) => () => void;

  enqueueUpdates: (items: unknown[], opts?: DynamicPayload) => Promise<EnqueueUpdatesResult>;
  reorderQueue: (fromIndex: number, toIndex: number) => Promise<IpcResultBase & { state?: QueueState }>;
  cancelQueueItem: (queueId: string) => Promise<IpcResultBase>;
  cancelAllQueue: () => Promise<IpcResultBase>;
  getQueueState: () => Promise<QueueState>;
  onQueueUpdated: (cb: (queueState: QueueState) => void) => () => void;

  loadIgnoredUpdates: () => Promise<IpcResultBase & { entries?: unknown[] }>;
  addIgnoredUpdate: (
    entry: DynamicPayload
  ) => Promise<IpcResultBase & { entry?: { id?: string }; entries?: unknown[] }>;
  removeIgnoredUpdate: (entryId: string, opts?: DynamicPayload) => Promise<IpcResultBase & { entries?: unknown[] }>;
  setIgnoredUpdateScope: (entryId: string, scope: string) => Promise<IpcResultBase & { entries?: unknown[] }>;
  clearIgnoredUpdates: (opts?: DynamicPayload) => Promise<IpcResultBase & { entries?: unknown[] }>;
  exportIgnoredUpdates: (opts?: DynamicPayload) => Promise<IpcResultBase>;
  importIgnoredUpdates: (opts?: DynamicPayload) => Promise<IpcResultBase & { entries?: unknown[] }>;

  loadCatalog: () => Promise<CatalogItem[]>;
  runScan: (mode?: string) => Promise<IpcResultBase>;
  scanSingle: (folderPath: string) => Promise<IpcResultBase>;
  saveMetaJson: (targetPath: string, data: DynamicPayload) => Promise<IpcResultBase>;
  addSoftware: () => Promise<IpcResultBase>;
  addSoftwareFromPath: (p: string) => Promise<IpcResultBase>;

  addMedia: (targetPath: string, filePaths: string[]) => Promise<IpcResultBase>;
  addIcon: (targetPath: string, filePath: string) => Promise<IpcResultBase>;
  deleteMedia: (targetPath: string, mediaPath: string) => Promise<IpcResultBase>;
  extractExeIcon: (exePath: string, targetDir: string) => Promise<IpcResultBase>;

  scanLocalVersions: (
    opts?: DynamicPayload
  ) => Promise<IpcResultBase & { count?: number; versions?: Record<string, string> }>;
  scanInstalledSoftware: (opts?: {
    silent?: boolean;
    online?: boolean;
    includeSystemComponents?: boolean;
  }) => Promise<InstalledScanResult>;
  checkOnlineProviderUpgrades: (opts?: { silent?: boolean }) => Promise<InstalledScanResult>;
  loadInstalledSnapshot: () => Promise<InstalledSnapshotResult>;
  onInstalledScanProgress: (cb: (progress: InstalledScanProgress) => void) => () => void;
  extractCachedAppIcon: (
    payload: DynamicPayload
  ) => Promise<IpcResultBase & { iconPath?: string; fromCache?: boolean }>;
  getIconCacheStats: () => Promise<DynamicResponse>;
  clearIconCache: () => Promise<IpcResultBase>;
  uninstallSoftware: (payload: DynamicPayload) => Promise<IpcResultBase>;
  autoDetectPath: (names: string[]) => Promise<IpcResultBase & { path?: string }>;
  autoDetectAll: () => Promise<IpcResultBase & { found?: number; total?: number }>;
  getInstalledApps: () => Promise<unknown[]>;
  detectInstaller: (payload: DetectInstallerPayload) => Promise<DetectInstallerResult>;
  recordInnoInf: (payload: DynamicPayload) => Promise<IpcResultBase & { infFile?: string }>;
  executeInstaller: (payload: DynamicPayload) => Promise<IpcResultBase>;
  copyFilesToPc: (files: string[]) => Promise<IpcResultBase & { dest?: string }>;

  listProviders: () => Promise<{
    providers: ProviderInfo[];
    planned: Array<{ id?: string; name?: string } & Record<string, unknown>>;
  }>;
  setProviderEnabled: (id: string, enabled: boolean) => Promise<IpcResultBase>;
  checkProviderAvailability: (id: string) => Promise<DynamicResponse>;
  checkAllProvidersAvailability: () => Promise<IpcResultBase & { providers?: ProviderInfo[] }>;
  installProviderManager: (providerId: string) => Promise<IpcResultBase>;
  uninstallProviderManager: (providerId: string) => Promise<IpcResultBase>;
  searchProviders: (
    query: string,
    opts?: DynamicPayload
  ) => Promise<
    DynamicResponse & {
      results?: ProviderSearchResult[];
      byProvider?: Record<
        string,
        { success?: boolean; error?: string; hint?: string; results?: ProviderSearchResult[] }
      >;
    }
  >;
  showPackage: (
    providerId: string,
    packageId: string,
    opts?: DynamicPayload
  ) => Promise<
    DynamicResponse & {
      package?: {
        name?: string;
        version?: string;
        installerType?: string;
        releaseDate?: string;
        sha256?: string;
        homepage?: string;
        publisherUrl?: string;
        repositoryUrl?: string;
      } & Record<string, unknown>;
      fromCache?: boolean;
      isStale?: boolean;
      updatedAt?: number;
    }
  >;
  listPackageVersions: (providerId: string, packageId: string, opts?: DynamicPayload) => Promise<DynamicResponse>;
  listProviderUpgrades: (opts?: DynamicPayload) => Promise<DynamicResponse>;
  installPackage: (providerId: string, packageId: string, opts?: DynamicPayload) => Promise<IpcResultBase>;
  uninstallPackage: (providerId: string, packageId: string, opts?: DynamicPayload) => Promise<IpcResultBase>;
  listProviderSources: (providerId: string) => Promise<
    DynamicResponse & {
      sources?: unknown[];
      templates?: unknown[];
      requiresAdmin?: boolean;
      mode?: string;
      hint?: string;
    }
  >;
  addProviderSource: (providerId: string, sourceSpec: DynamicPayload) => Promise<IpcResultBase>;
  removeProviderSource: (providerId: string, sourceName: string) => Promise<IpcResultBase>;
  getProviderCacheStats: () => Promise<DynamicResponse>;
  clearProviderCache: () => Promise<IpcResultBase>;
  inspectMsiFile: (
    filePath: string
  ) => Promise<DynamicResponse & { name?: string; version?: string; publisher?: string; productCode?: string }>;
  installLocalMsi: (payload: DynamicPayload) => Promise<IpcResultBase>;
  useNvmVersion: (version: string) => Promise<IpcResultBase>;
  checkArchiveCollision: (targetDir: string) => Promise<
    DynamicResponse & {
      valid?: boolean;
      targetDir?: string;
      hasMetadata?: boolean;
      existingMeta?: Record<string, unknown>;
    }
  >;
  findArchiveLink: (packageManager: string, packageId: string) => Promise<CatalogItem | null>;
  linkPackageToArchive: (
    payload: DynamicPayload
  ) => Promise<DynamicResponse & { item?: { id?: string } & Record<string, unknown> }>;

  scanWingetMatches: (opts?: DynamicPayload) => Promise<
    DynamicResponse & {
      entries?: WingetMatcherEntry[];
      stats?: { stage1: number; stage2: number; unmatched: number };
      totalArchive?: number;
      alreadyLinked?: number;
      partial?: boolean;
    }
  >;
  applyWingetMatches: (assignments: unknown[]) => Promise<DynamicResponse>;
  batchDownloadArchiveUpdates: (itemIds: string[]) => Promise<BatchDownloadResult>;
  batchUpdatePackages: (tasks: unknown[], opts?: DynamicPayload) => Promise<DynamicResponse>;
  previewArchiveCleanup: (opts?: DynamicPayload) => Promise<DynamicResponse>;
  setKeepAllVersions: (itemPath: string, keepAllVersions: boolean) => Promise<IpcResultBase>;
  executeArchiveCleanup: (
    opts?: DynamicPayload
  ) => Promise<DynamicResponse & { processedFiles?: number; freedBytes?: number; errors?: unknown[] }>;

  loadBundles: () => Promise<IpcResultBase & { bundles?: unknown[] }>;
  saveBundle: (
    bundle: DynamicPayload
  ) => Promise<DynamicResponse & { bundle?: { id?: string; name?: string } & Record<string, unknown> }>;
  deleteBundle: (bundleId: string) => Promise<IpcResultBase>;
  duplicateBundle: (
    bundleId: string
  ) => Promise<DynamicResponse & { bundle?: { id?: string; name?: string } & Record<string, unknown> }>;
  exportBundle: (bundleId: string) => Promise<IpcResultBase>;
  exportAllBundles: () => Promise<IpcResultBase & { count?: number }>;
  importBundle: () => Promise<
    DynamicResponse & { importedCount?: number; bundle?: { id?: string; name?: string } & Record<string, unknown> }
  >;
  runBundleInstall: (
    bundleId: string,
    selectedItemIds: string[],
    opts?: DynamicPayload
  ) => Promise<DynamicResponse & { completed?: number; skipped?: number; failed?: number }>;

  listDevProjects: () => Promise<IpcResultBase & { projects?: unknown[] }>;
  addDevProject: (
    payload?: DynamicPayload
  ) => Promise<DynamicResponse & { project?: { id?: string; name?: string } & Record<string, unknown> }>;
  updateDevProject: (
    projectId: string,
    patch?: DynamicPayload
  ) => Promise<DynamicResponse & { project?: { id?: string; name?: string } & Record<string, unknown> }>;
  removeDevProject: (projectId: string) => Promise<IpcResultBase>;
  scanDevProject: (projectId: string, opts?: DynamicPayload) => Promise<DevScanResult>;
  devInstallPackage: (
    projectId: string,
    payload: DynamicPayload,
    opts?: DynamicPayload
  ) => Promise<DynamicResponse & { scan?: DevScanResult }>;
  devUpdatePackage: (
    projectId: string,
    payload: DynamicPayload,
    opts?: DynamicPayload
  ) => Promise<DynamicResponse & { scan?: DevScanResult }>;
  devUninstallPackage: (
    projectId: string,
    payload: DynamicPayload,
    opts?: DynamicPayload
  ) => Promise<DynamicResponse & { scan?: DevScanResult }>;
  devToggleScope: (
    projectId: string,
    payload: DynamicPayload,
    opts?: DynamicPayload
  ) => Promise<DynamicResponse & { scan?: DevScanResult }>;
  devSyncProject: (
    projectId: string,
    manager: string,
    opts?: DynamicPayload
  ) => Promise<DynamicResponse & { scan?: DevScanResult }>;
  devSearchPackages: (manager: string, query: string, opts?: DynamicPayload) => Promise<DynamicResponse>;
  devAuditProject: (projectId: string, opts?: DynamicPayload) => Promise<DynamicResponse>;
  devAuditFixProject: (
    projectId: string,
    payload: DynamicPayload,
    opts?: DynamicPayload
  ) => Promise<DynamicResponse & { scan?: DevScanResult }>;
  loadDevBundles: () => Promise<IpcResultBase & { bundles?: unknown[] }>;
  saveDevBundle: (
    bundle: DynamicPayload
  ) => Promise<DynamicResponse & { bundle?: { id?: string; name?: string } & Record<string, unknown> }>;
  deleteDevBundle: (bundleId: string) => Promise<IpcResultBase>;
  duplicateDevBundle: (
    bundleId: string
  ) => Promise<DynamicResponse & { bundle?: { id?: string; name?: string } & Record<string, unknown> }>;
  exportDevBundle: (bundleId: string) => Promise<IpcResultBase>;
  importDevBundle: () => Promise<
    DynamicResponse & { importedCount?: number; bundle?: { id?: string; name?: string } & Record<string, unknown> }
  >;
  installDevBundle: (
    projectId: string,
    bundleId: string,
    selectedPackages: string[],
    opts?: DynamicPayload
  ) => Promise<DynamicResponse & { scan?: DevScanResult }>;

  checkWebVersions: (opts?: DynamicPayload) => Promise<IpcResultBase & { count?: number }>;
  resolveArchiveProviders: (
    opts?: DynamicPayload
  ) => Promise<IpcResultBase & { autoMatched?: number; suggested?: number }>;
  setPinnedProvider: (itemId: string, providerId: string | null) => Promise<IpcResultBase>;
  confirmProviderBinding: (itemId: string, providerId: string, packageId: string) => Promise<IpcResultBase>;
  rejectProviderBinding: (itemId: string, providerId: string, packageId: string) => Promise<IpcResultBase>;
  checkSingleWeb: (payload: DynamicPayload) => Promise<DynamicResponse & { version?: string; downloadUrl?: string }>;
  searchWinget: (query: string, opts?: DynamicPayload) => Promise<DynamicResponse>;
  downloadWebUpdate: (item: DynamicPayload, opts?: DynamicPayload) => Promise<DynamicResponse>;
  openVisualScraper: (url: string) => Promise<DynamicResponse & { prefix?: string; suffix?: string; version?: string }>;
  openVisualLinkPicker: (
    url: string,
    knownVer?: string
  ) => Promise<DynamicResponse & { url?: string; prefix?: string; suffix?: string; mode?: string }>;
  fetchSoftwareMetadata: (
    payload: DynamicPayload
  ) => Promise<
    DynamicResponse & { metadata?: { description?: string; tags?: string[]; links?: Record<string, string> } }
  >;
  fetchChangelog: (item: DynamicPayload) => Promise<
    DynamicResponse & {
      entries?: Array<{ version?: string; title?: string; date?: string; url?: string; body?: string }>;
      externalUrl?: string;
    }
  >;

  getAppInfo: () => Promise<AppInfo>;
  getSettings: () => Promise<AppConfig>;
  checkArchivePath: (
    rawPath: string,
    index?: number
  ) => Promise<DynamicResponse & { absPath?: string; label?: string; online?: boolean }>;
  saveSettings: (settings: Partial<AppConfig>) => Promise<IpcResultBase>;
  saveFavorites: (favorites: string[]) => Promise<IpcResultBase>;
  saveCatalogViewMode: (viewMode: CatalogViewMode) => Promise<IpcResultBase>;
  selectDir: (opts?: SelectDirOptions) => Promise<string | null>;
  selectFile: (filters?: unknown[], returnAbsolute?: boolean) => Promise<string | null>;
  resetPaths: (type: string) => Promise<IpcResultBase & { count?: number }>;
  resetLocalVersions: () => Promise<IpcResultBase>;
  createBackup: () => Promise<IpcResultBase>;
  restoreBackup: () => Promise<IpcResultBase>;
  exportDiagnosticBundle: () => Promise<DiagnosticExportResult>;
  openLogsFolder: () => Promise<IpcResultBase & { dir?: string }>;

  checkAppUpdate: () => Promise<DynamicResponse>;
  installAppUpdate: (url: string, installKindOrIsPortable?: unknown) => Promise<IpcResultBase>;
  getAdminSessionStatus: () => Promise<AdminSessionStatus>;
  startAdminSession: () => Promise<DynamicResponse & { status?: AdminSessionStatus }>;
  stopAdminSession: () => Promise<DynamicResponse & { status?: AdminSessionStatus }>;
  onAdminSessionUpdated: (cb: (status: AdminSessionStatus) => void) => () => void;

  getAuthStatus: () => Promise<AuthStatus>;
  loginAuth: (username: string, password: string) => Promise<DynamicResponse & { status?: AuthStatus }>;
  logoutAuth: () => Promise<DynamicResponse & { status?: AuthStatus }>;
  updateAuthConfig: (payload: DynamicPayload) => Promise<DynamicResponse & { status?: AuthStatus }>;
  setAuthPolicyPath: (policyPath: string, opts?: DynamicPayload) => Promise<DynamicResponse & { status?: AuthStatus }>;
  lockAuthPolicyInHklm: (policyPath: string) => Promise<DynamicResponse & { status?: AuthStatus }>;
  unlockAuthPolicyInHklm: () => Promise<DynamicResponse & { status?: AuthStatus }>;
  getAccessPolicy: () => Promise<DynamicResponse & { accessPolicy?: Record<string, unknown> }>;
  updateAccessPolicy: (policy: DynamicPayload) => Promise<DynamicResponse & { status?: AuthStatus }>;
  exportAccessPolicy: () => Promise<IpcResultBase>;
  importAccessPolicy: () => Promise<DynamicResponse & { status?: AuthStatus }>;
  onAuthStatusUpdated: (cb: (status: AuthStatus) => void) => () => void;

  getAutostartStatus: () => Promise<AutostartStatus>;
  applyAutostart: (payload: DynamicPayload) => Promise<DynamicResponse & { status?: AutostartStatus }>;
  getBackgroundStatus: () => Promise<BackgroundStatus>;
  runBackgroundCheckNow: () => Promise<IpcResultBase & { status?: BackgroundStatus; updateCount?: number }>;
  setAutoUpdatePaused: (paused: boolean) => Promise<BackgroundStatus>;
  syncTrayUpdateCount: (count: number) => Promise<IpcResultBase & { updateCount?: number }>;

  getI18nState: () => Promise<DynamicResponse>;
  setLanguage: (code: string) => Promise<DynamicResponse>;
  onLanguageChanged: (cb: (state: DynamicResponse) => void) => () => void;
  onNavigateTab: (cb: (tab: MainTabId) => void) => () => void;
  onOpenSettings: (cb: (tab: string) => void) => () => void;
  onBackgroundStatusUpdated: (cb: (status: BackgroundStatus) => void) => () => void;
}
