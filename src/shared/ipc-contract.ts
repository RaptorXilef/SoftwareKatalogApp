/**
 * Zentraler, typsicherer IPC-Vertrag zwischen Main, Preload und Renderer.
 * Reine TypeScript-Definitionen & leichte Runtime-Konstanten (0 Node-/Electron-Imports,
 * voll kompatibel mit Browser/Renderer-Bundle und nativem Node-Type-Stripping).
 */

import type { AppUpdateHandoverAction } from './app-update-logic.ts';
import type { Bundle } from './bundles-logic.ts';
import type { DevBackupReason, DevBackupSnapshot } from './dev-backup-logic.ts';
import type { DevBundle } from './dev-bundles-logic.ts';
import type { DevConsoleEvent } from './dev-console-logic.ts';
import type { DevDryRunAuditHint, DevDryRunPreviewResult, DevStagedUpdateItem } from './dev-dryrun-logic.ts';
import type {
  DevJsPackageManager,
  DevManifestEcosystem,
  DevManifestScriptEntry,
  DevManifestToolsSnapshot,
  DevOverrideEntry,
  DevOverrideField,
  DevPackageOverridesSnapshot,
} from './dev-manifest-logic.ts';
import type { DevProjectActionType, DevProjectIcon, DevProjectRecord } from './dev-projects-logic.ts';
import type {
  OnboardingCandidate,
  OnboardingCompletenessReport,
  OnboardingSecondaryBinding,
} from './folder-onboarding-logic.ts';
import type { AvailableLocaleInfo, MessageDictionary } from './i18n.ts';
import type { IgnoreEntry } from './ignore-logic.ts';
import type { AccessPolicy } from './policy-logic.ts';
import type { MultiProviderStrategy } from './provider-lifecycle-logic.ts';
import type { CheckWebVersionsOptions, ScanLocalVersionsOptions, ScanMode } from './scan-orchestrator-logic.ts';
import type { ScanProgressState } from './scan-progress-logic.ts';
import type { SettingsSavePayload } from './settings-draft-logic.ts';
import type { CatalogViewMode, DefaultSortModes } from './unified-packages.ts';
import type {
  CancelAllQueueResult,
  CancelQueueItemResult,
  ConfirmQueueInstallerResult,
  EnqueueUpdatesOptions,
  ReorderQueueResult,
  UpdateQueueEntry,
  UpdateQueueItemInput,
  UpdateQueueState,
} from './update-queue-core.ts';

export type { CatalogViewMode, MultiProviderStrategy, ScanMode };

export type MainTabId = 'updates' | 'installed' | 'archive' | 'discover' | 'bundles' | 'dev';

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
  detectedName?: string;
  matchAliases?: string[];
  path?: string;
  primaryPath?: string;
  icon?: string | null;
  cachedIconPath?: string | null;
  description?: string;
  mainCategory?: string;
  subCategories?: string[];
  hiddenCategory?: string;
  tags?: string[];
  formats?: string[];
  os?: string[];
  softwareType?: string;
  publisher?: string;
  links?: Array<{ label: string; url: string }>;
  searchNames?: string[];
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
  installMode?: string;
  innoInfFile?: string;
  innoInfExists?: boolean;
  adwareProtected?: boolean;
  isInstalled?: boolean;
  validInstallPath?: string | null;
  installedVersion?: string | null;
  archiveOffline?: boolean;
  addedAt?: number;
  updatedAt?: number;
  [key: string]: unknown;
}

export interface InstalledApp {
  id: string;
  name: string;
  publisher?: string;
  packageManager?: string | null;
  packageId?: string | null;
  installedVersion?: string | null;
  registryDisplayVersion?: string | null;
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

export interface LastKnownAppUpdateInfo {
  latestVersion: string;
  releaseUrl: string;
  updateAssetUrl: string | null;
  updateAssetName?: string | null;
  updateAssetSize?: number | null;
  expectedSha256?: string | null;
  checksumAssetUrl?: string | null;
  installKind: string;
  isPortable: boolean;
  checkedAt?: number;
}

export interface AppConfig {
  schemaVersion?: number;
  appFolder?: string;
  dataDir?: string;
  statePath?: string;
  archivePaths?: string[];
  absArchivePaths?: string[];
  targetPath?: string;
  absTargetPath?: string;
  jsonPath?: string;
  language?: string;
  theme?: string;
  catalogViewMode?: CatalogViewMode;
  startTab?: string;
  showDevTab?: boolean;
  visibleHiddenCats?: string[];
  newBadgeDays?: number;
  defaultSortModes?: Partial<DefaultSortModes>;
  archiveSaveMode?: string;
  autoEnrichArchiveMeta?: boolean;
  lastKnownAppUpdate?: LastKnownAppUpdateInfo | null;
  updateInterval?: number;
  lastUpdateCheck?: number;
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
  waitingForInstaller?: boolean;
  canVerifyManually?: boolean;
  stalledHint?: boolean;
  installerWaitingSince?: number | null;
  action: { label: string; type: string; itemId?: string } | null;
}

export type QueueItem = UpdateQueueEntry;

export type QueueState = UpdateQueueState;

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

export type InstalledScanProgress = ScanProgressState;

export interface I18nState {
  configuredLanguage: string;
  activeLocale: string;
  messages: MessageDictionary;
  fallbackMessages: MessageDictionary;
  availableLocales: AvailableLocaleInfo[];
  userLocalesDir: string;
  [key: string]: unknown;
}

export interface IpcResultBase {
  success: boolean;
  error?: string;
  canceled?: boolean;
  alreadyRunning?: boolean;
  authRequired?: boolean;
  notFound?: boolean;
  unavailable?: boolean;
  code?: string;
  [key: string]: unknown;
}

/**
 * Discriminated-Union-Basis fuer typische `{ success: true, ... } | { success: false, error?: string }` IPC-Antworten.
 * Kompatibel mit striktem TypeScript (`if (res.success)` narrowed auf die Nutzdaten) und Legacy-JS-Aufrufern.
 */
export type IpcActionResult<TData extends object = object> =
  | ({
      success: true;
      error?: undefined;
      canceled?: undefined;
      alreadyRunning?: undefined;
      authRequired?: undefined;
      notFound?: undefined;
      unavailable?: undefined;
      code?: undefined;
    } & TData)
  | ({
      success: false;
      error?: string;
      canceled?: boolean;
      alreadyRunning?: boolean;
      authRequired?: boolean;
      notFound?: boolean;
      unavailable?: boolean;
      code?: string;
    } & Partial<TData>);

export type DynamicPayload = Record<string, unknown>;
export type DynamicResponse = Record<string, unknown> & {
  success?: boolean;
  error?: string;
  canceled?: boolean;
  authRequired?: boolean;
  code?: string;
};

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
  completed?: number;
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

export type AuthPolicyPathSource = 'hklm' | 'config' | 'default';

export interface AuthStatus {
  enabled?: boolean;
  isAdmin?: boolean;
  authenticated?: boolean;
  isAuthenticated?: boolean;
  username?: string;
  authenticatedUser?: string;
  sessionTimeoutMinutes?: number;
  lastActivityAt?: number | null;
  policyPath?: string;
  configuredPolicyPath?: string;
  defaultPolicyPath?: string;
  pathSource?: AuthPolicyPathSource;
  isHklmLocked?: boolean;
  hklmPolicyPath?: string;
  isReadOnlyPolicy?: boolean;
  policyExists?: boolean;
  integrityValid?: boolean;
  integrityWarning?: string;
  integrityChecksum?: string;
  platformSupportedForHklm?: boolean;
  accessPolicy?: AccessPolicy | Record<string, unknown>;
  [key: string]: unknown;
}

export interface DevProjectListEntry extends DevProjectRecord {
  isAvailable?: boolean;
  iconPath?: string | null;
}

export interface DevScanDependencyEntry {
  manager?: string;
  name?: string;
  version?: string;
  isDirect?: boolean;
  isDev?: boolean;
  requiredBy?: string[];
  [key: string]: unknown;
}

export interface DevScanResult extends IpcResultBase {
  unavailable?: boolean;
  project?: DevProjectListEntry | (Partial<DevProjectListEntry> & Record<string, unknown>) | null;
  installed?: unknown[];
  updates?: unknown[];
  dependencies?: DevScanDependencyEntry[];
}

export interface AppUpdateCheckResult extends DynamicResponse {
  updateAvailable?: boolean;
  latestVersion?: string;
  currentVersion?: string;
  releaseUrl?: string;
  updateAssetUrl?: string | null;
  updateAssetName?: string | null;
  updateAssetSize?: number | null;
  expectedSha256?: string | null;
  checksumAssetUrl?: string | null;
  installKind?: string;
  isPortable?: boolean;
}

export interface AppUpdateInstallOptions {
  version?: string | null;
  assetName?: string | null;
  expectedSize?: number | null;
  expectedSha256?: string | null;
  checksumAssetUrl?: string | null;
}

export interface AppUpdateInstallResult extends IpcResultBase {
  action?: AppUpdateHandoverAction;
  filePath?: string;
  appFolder?: string;
  sha256?: string;
  sha256Verified?: boolean;
  reused?: boolean;
  fileLocked?: boolean;
}

export interface QuitAppForUpdateOptions {
  revealFilePath?: string;
  openFolderPath?: string;
}

export type EnqueueUpdatesItem = UpdateQueueItemInput;

export interface EnqueueUpdatesIpcOptions extends EnqueueUpdatesOptions {
  skipAutoAdminPrompt?: boolean;
}

export interface EnqueueUpdatesResult extends IpcResultBase {
  added?: number;
  skippedDuplicates?: number;
  state?: QueueState;
  blockedCount?: number;
  blockedItems?: Array<{ error?: string } & Record<string, unknown>>;
  adminPrompt?: { attempted?: boolean; canceled?: boolean; [key: string]: unknown };
}

export interface ExtractCachedAppIconPayload {
  id: string;
  name?: string;
  packageManager?: string;
  packageId?: string;
  executablePath?: string;
  installLocation?: string;
  displayIcon?: string;
  uninstallString?: string;
  homepage?: string;
  webVersionUrl?: string;
  links?: unknown[];
  appxPackageFamilyName?: string;
  allowOnlineFallback?: boolean;
  [key: string]: unknown;
}

export interface ExecuteInstallerPayload {
  itemId: string;
  itemName: string;
  itemPath?: string;
  sourcePath: string;
  action?: string;
  installMode?: string;
  silent?: boolean;
  allowSilent?: boolean;
  silentArgs?: string;
  innoInfFile?: string;
  targetVersion?: string | null;
  useJob?: boolean;
  [key: string]: unknown;
}

export interface ExecuteInstallerResult extends IpcResultBase {
  verified?: boolean;
  newVersion?: string | null;
  status?: string;
  adwareProtected?: boolean;
  effectiveSilent?: boolean;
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
  itemId?: string;
  itemName: string;
  itemPath?: string | null;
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
  matchedSignature?: string | null;
  hint?: string;
  adwareWarning?: { flagged?: boolean; reason?: string };
}

export interface SelectDirOptions {
  defaultPath?: string;
  defaultToArchive?: boolean;
  title?: string;
  [key: string]: unknown;
}

export interface FileDialogFilter {
  name: string;
  extensions: string[];
}

export interface AppInfo {
  version: string;
  installKind: string;
  arch: string;
  isAllUsersInstall: boolean;
  isPackaged: boolean;
  dataDir: string;
}

export interface IgnoredUpdatesResult extends IpcResultBase {
  entry?: IgnoreEntry | ({ id?: string } & Record<string, unknown>);
  entries?: IgnoreEntry[];
  userEntries?: IgnoreEntry[];
  adminEntries?: IgnoreEntry[];
}

export interface ProviderShowResult extends DynamicResponse {
  package?:
    | ({
        name?: string;
        version?: string;
        installerType?: string;
        releaseDate?: string;
        sha256?: string;
        homepage?: string;
        publisherUrl?: string;
        repositoryUrl?: string;
      } & Record<string, unknown>)
    | null;
  fromCache?: boolean;
  isStale?: boolean;
  updatedAt?: number;
}

export interface ProviderSearchResponse extends DynamicResponse {
  results?: ProviderSearchResult[];
  byProvider?: Record<
    string,
    {
      providerId?: string;
      providerName?: string;
      success?: boolean;
      error?: string | null;
      hint?: string;
      results?: ProviderSearchResult[];
    }
  >;
}

export interface ProviderSourcesResponse extends DynamicResponse {
  sources?: unknown[];
  templates?: unknown[];
  requiresAdmin?: boolean;
  mode?: string;
  hint?: string;
}

export interface ArchiveCollisionResult extends DynamicResponse {
  valid?: boolean;
  targetDir?: string;
  hasMetadata?: boolean;
  existingMeta?: Record<string, unknown> | null;
}

export interface WingetMatcherScanResult extends DynamicResponse {
  entries?: WingetMatcherEntry[];
  stats?: { stage1: number; stage2: number; unmatched: number };
  totalArchive?: number;
  alreadyLinked?: number;
  partial?: boolean;
}

export interface BundleMutationResult extends DynamicResponse {
  bundle?: Bundle | (Partial<Bundle> & Record<string, unknown>);
  bundles?: Bundle[];
  importedCount?: number;
}

export interface DevBundleMutationResult extends DynamicResponse {
  bundle?: DevBundle | (Partial<DevBundle> & Record<string, unknown>);
  bundles?: DevBundle[];
  importedCount?: number;
}

export interface DevProjectMutationResult extends DynamicResponse {
  project?: DevProjectListEntry | (Partial<DevProjectListEntry> & Record<string, unknown>);
  projects?: DevProjectListEntry[];
  projectTypes?: string[];
}

export interface DevProjectTypesManagePayload {
  action: 'add' | 'rename' | 'remove';
  name: string;
  newName?: string;
  updateProjects?: boolean;
}

export interface DevProjectTypesManageResult extends IpcResultBase {
  projectTypes?: string[];
  projects?: DevProjectListEntry[];
  updatedProjectsCount?: number;
}

export interface DevProjectPickIconPayload {
  projectId?: string;
  applyImmediately?: boolean;
  title?: string;
}

export interface DevProjectPickIconResult extends IpcResultBase {
  icon?: DevProjectIcon | null;
  iconPath?: string | null;
  project?: DevProjectListEntry;
  projects?: DevProjectListEntry[];
  projectTypes?: string[];
}

export interface DevRunProjectActionPayload {
  manager: string;
  action: DevProjectActionType | string;
  force?: boolean;
}

export interface DevActionResult extends DynamicResponse {
  unsupported?: boolean;
  runId?: string;
  command?: string;
  backupId?: string | null;
  backupSnapshot?: DevBackupSnapshot | null;
  installDirSync?: {
    dir: 'vendor' | 'node_modules';
    exists: boolean;
    packageVersion?: string;
  } | null;
  scan?: DevScanResult | null;
  audit?: DynamicResponse | null;
}

export interface DevCreateBackupPayload {
  reason?: DevBackupReason | string;
  manager?: string;
  label?: string;
}

export interface DevBackupListResult extends IpcResultBase {
  snapshots: DevBackupSnapshot[];
  backupDir?: string;
}

export interface DevBackupMutationResult extends IpcResultBase {
  snapshot?: DevBackupSnapshot | null;
  snapshots?: DevBackupSnapshot[];
  prunedCount?: number;
}

export interface DevRestoreBackupOptions {
  runSync?: boolean;
  useJob?: boolean;
  checkUpdates?: boolean;
}

export interface DevRestoreBackupResult extends IpcResultBase {
  restoredSnapshot?: DevBackupSnapshot | null;
  preRollbackBackup?: DevBackupSnapshot | null;
  restoredFiles?: string[];
  untouchedExtraManifests?: string[];
  syncRan?: boolean;
  syncResults?: Array<{
    manager: string;
    command: string;
    usedFallback: boolean;
    success: boolean;
    exitCode?: number;
    error?: string;
  }>;
  scan?: DevScanResult | null;
}

export interface DevUpdatesPreviewPayload {
  items?: readonly Partial<DevStagedUpdateItem>[];
  auditHints?: readonly DevDryRunAuditHint[];
}

export interface DevUpdatesApplyPayload {
  items?: readonly Partial<DevStagedUpdateItem>[];
  createBackup?: boolean;
}

export interface DevUpdatesApplyResult extends IpcResultBase {
  backupId?: string | null;
  backupSnapshot?: DevBackupSnapshot | null;
  appliedCount?: number;
  failedCount?: number;
  managerResults?: Array<{
    manager: string;
    packageCount: number;
    command: string;
    success: boolean;
    exitCode?: number;
    runId?: string;
    error?: string;
  }>;
  scan?: DevScanResult | null;
}

export interface DevManifestToolsResult extends IpcResultBase {
  projectId?: string;
  jsManager?: DevJsPackageManager | null;
  hasPackageJson?: boolean;
  hasComposerJson?: boolean;
  scripts?: DevManifestScriptEntry[];
  quickCheckScripts?: DevManifestScriptEntry[];
  overrides?: DevPackageOverridesSnapshot | null;
  warnings?: string[];
}

export interface DevSaveProjectScriptIpcPayload {
  ecosystem: DevManifestEcosystem | string;
  name: string;
  previousName?: string;
  command: string;
}

export interface DevDeleteProjectScriptIpcPayload {
  ecosystem: DevManifestEcosystem | string;
  name: string;
}

export interface DevRunProjectScriptIpcPayload {
  ecosystem: DevManifestEcosystem | string;
  name: string;
}

export interface DevManifestScriptMutationResult extends IpcResultBase {
  backupId?: string | null;
  backupSnapshot?: DevBackupSnapshot | null;
  tools?: DevManifestToolsSnapshot | null;
}

export interface DevManifestScriptRunResult extends IpcResultBase {
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  runId?: string;
  command?: string;
}

export interface DevSavePackageOverridesIpcPayload {
  field: DevOverrideField | string;
  entries: readonly DevOverrideEntry[];
}

export interface DevPackageOverridesSaveResult extends IpcResultBase {
  field?: DevOverrideField;
  syncManager?: DevJsPackageManager;
  syncSuggested?: boolean;
  dryRunSupported?: boolean;
  dryRunCommand?: string;
  backupId?: string | null;
  backupSnapshot?: DevBackupSnapshot | null;
  tools?: DevManifestToolsSnapshot | null;
}

export interface ChangelogEntry {
  version?: string;
  title?: string;
  date?: string;
  url?: string;
  body?: string;
}

export interface ChangelogResult extends DynamicResponse {
  entries?: ChangelogEntry[];
  externalUrl?: string;
}

export interface SoftwareMetadataResult extends DynamicResponse {
  metadata?: {
    name?: string;
    description?: string;
    tags?: string[];
    links?: Record<string, string>;
    version?: string;
  };
}

export interface AddSoftwareFolderResult extends IpcResultBase {
  path?: string;
  hadExistingMeta?: boolean;
  displayName?: string;
}

export interface PrepareFolderOnboardingPayload {
  targetDir: string;
  itemId?: string;
  hadExistingMeta?: boolean;
}

export type PrepareFolderOnboardingStatus = 'skipped-existing' | 'auto-completed' | 'needs-selection' | 'not-found';

export interface PrepareFolderOnboardingResult extends IpcResultBase {
  status?: PrepareFolderOnboardingStatus;
  targetDir?: string;
  itemId?: string;
  displayName?: string;
  item?: CatalogItem | null;
  winner?: OnboardingCandidate | null;
  candidates?: OnboardingCandidate[];
  primaryProvider?: string | null;
  primaryProviderName?: string | null;
  secondaryBindings?: OnboardingSecondaryBinding[];
  enrichedFields?: string[];
  pcDetected?: boolean;
  missingInfo?: OnboardingCompletenessReport;
  archiveFallbackUsed?: boolean;
}

export interface ApplyFolderOnboardingPayload {
  targetDir: string;
  itemId?: string;
  candidate?: OnboardingCandidate | null;
  origin?: 'auto' | 'manual';
  skipProvider?: boolean;
}

export interface ApplyFolderOnboardingResult extends IpcResultBase {
  targetDir?: string;
  itemId?: string;
  displayName?: string;
  item?: CatalogItem | null;
  primaryProvider?: string | null;
  primaryProviderName?: string | null;
  secondaryBindings?: OnboardingSecondaryBinding[];
  enrichedFields?: string[];
  pcDetected?: boolean;
  missingInfo?: OnboardingCompletenessReport;
  archiveFallbackUsed?: boolean;
}

/**
 * Vollstaendige, lueckenlose Zuordnung aller 170 `ipcMain.handle` / `ipcRenderer.invoke` Channels.
 */
export interface IpcInvokeMap {
  // Multi-Job-Manager (4)
  'get-jobs': { args: []; return: JobSnapshot[] };
  'cancel-job': { args: [jobId: string]; return: boolean };
  'dismiss-job': { args: [jobId: string]; return: undefined };
  'confirm-job-installer-finished': { args: [jobId: string]; return: IpcResultBase };

  // Sequentielle Update-Warteschlange (6)
  'queue-enqueue': {
    args: [items: EnqueueUpdatesItem[], opts?: EnqueueUpdatesIpcOptions];
    return: EnqueueUpdatesResult;
  };
  'queue-reorder': {
    args: [fromIndex: number, toIndex: number];
    return: ReorderQueueResult | (IpcResultBase & { state?: QueueState });
  };
  'queue-cancel-item': { args: [queueId: string]; return: CancelQueueItemResult | IpcResultBase };
  'queue-cancel-all': { args: []; return: CancelAllQueueResult | IpcResultBase };
  'queue-confirm-installer-finished': {
    args: [queueId?: string];
    return: ConfirmQueueInstallerResult | (IpcResultBase & { state?: QueueState });
  };
  'queue-get-state': { args: []; return: QueueState };

  // Ignorierliste fuer Updates (7)
  'ignore-load': { args: []; return: IgnoredUpdatesResult };
  'ignore-add': { args: [entry: DynamicPayload]; return: IgnoredUpdatesResult };
  'ignore-remove': { args: [entryId: string, opts?: DynamicPayload]; return: IgnoredUpdatesResult };
  'ignore-set-scope': { args: [entryId: string, scope: string]; return: IgnoredUpdatesResult };
  'ignore-clear': { args: [opts?: DynamicPayload]; return: IgnoredUpdatesResult };
  'ignore-export': { args: [opts?: DynamicPayload]; return: IpcResultBase };
  'ignore-import': { args: [opts?: DynamicPayload]; return: IgnoredUpdatesResult };

  // Katalog & Scanner (8)
  'load-catalog': { args: []; return: CatalogItem[] };
  'run-scan': { args: [mode?: string]; return: IpcResultBase };
  'scan-single': { args: [folderPath: string]; return: IpcResultBase };
  'save-meta-json': { args: [targetPath: string, data: DynamicPayload]; return: IpcResultBase };
  'add-software': { args: []; return: AddSoftwareFolderResult };
  'add-software-from-path': { args: [targetDir: string]; return: AddSoftwareFolderResult };
  'folder-onboarding-prepare': {
    args: [payload: PrepareFolderOnboardingPayload];
    return: PrepareFolderOnboardingResult;
  };
  'folder-onboarding-apply': {
    args: [payload: ApplyFolderOnboardingPayload];
    return: ApplyFolderOnboardingResult;
  };

  // Medien (4)
  'add-media': { args: [targetPath: string, filePaths: string[]]; return: IpcResultBase };
  'add-icon': { args: [targetPath: string, filePath: string]; return: IpcResultBase };
  'delete-media': { args: [targetPath: string, mediaPath: string]; return: IpcResultBase };
  'extract-exe-icon': { args: [exePath: string, targetDir: string]; return: IpcResultBase };

  // PC-Versionen & Installation (15)
  'scan-local-versions': {
    args: [opts?: ScanLocalVersionsOptions | DynamicPayload];
    return: IpcResultBase & { count?: number; versions?: Record<string, string> };
  };
  'scan-installed-software': {
    args: [opts?: { silent?: boolean; online?: boolean; includeSystemComponents?: boolean }];
    return: InstalledScanResult;
  };
  'check-online-provider-upgrades': { args: [opts?: { silent?: boolean }]; return: InstalledScanResult };
  'load-installed-snapshot': { args: []; return: InstalledSnapshotResult };
  'extract-cached-app-icon': {
    args: [payload: ExtractCachedAppIconPayload];
    return: IpcResultBase & { iconPath?: string; fromCache?: boolean };
  };
  'icon-cache-stats': { args: []; return: DynamicResponse };
  'icon-cache-clear': { args: []; return: IpcResultBase };
  'uninstall-software': { args: [payload: DynamicPayload]; return: IpcResultBase };
  'auto-detect-path': { args: [names: string[]]; return: IpcResultBase & { path?: string } };
  'auto-detect-all': { args: []; return: IpcResultBase & { found?: number; total?: number } };
  'get-installed-apps': { args: []; return: unknown[] };
  'detect-installer': { args: [payload?: DetectInstallerPayload]; return: DetectInstallerResult };
  'record-inno-inf': { args: [payload: DynamicPayload]; return: IpcResultBase & { infFile?: string } };
  'execute-installer': { args: [payload: ExecuteInstallerPayload]; return: ExecuteInstallerResult };
  'copy-files-to-pc': { args: [sourceFiles: string[]]; return: IpcActionResult<{ dest: string }> };

  // Paket-Provider, MSI, NVM & Archiv-Verknuepfung (23)
  'providers-list': {
    args: [];
    return: { providers: ProviderInfo[]; planned: Array<{ id?: string; name?: string } & Record<string, unknown>> };
  };
  'providers-set-enabled': { args: [id: string, enabled: boolean]; return: IpcResultBase };
  'providers-check-availability': {
    args: [id: string];
    return: {
      available: boolean;
      version: string | null;
      binaryPath?: string | null;
      error: string | null;
      checkedAt?: number;
      [key: string]: unknown;
    };
  };
  'providers-check-all-availability': { args: []; return: IpcResultBase & { providers?: ProviderInfo[] } };
  'providers-install-manager': { args: [providerId: string]; return: IpcResultBase };
  'providers-uninstall-manager': { args: [providerId: string]; return: IpcResultBase };
  'providers-search': { args: [query: string, opts?: DynamicPayload]; return: ProviderSearchResponse };
  'providers-show': {
    args: [providerId: string, packageId: string, opts?: DynamicPayload];
    return: ProviderShowResult;
  };
  'providers-list-versions': {
    args: [providerId: string, packageId: string, opts?: DynamicPayload];
    return: DynamicResponse;
  };
  'providers-list-upgrades': { args: [opts?: DynamicPayload]; return: DynamicResponse };
  'providers-install': { args: [providerId: string, packageId: string, opts?: DynamicPayload]; return: IpcResultBase };
  'providers-uninstall': {
    args: [providerId: string, packageId: string, opts?: DynamicPayload];
    return: IpcResultBase;
  };
  'providers-list-sources': { args: [providerId: string]; return: ProviderSourcesResponse };
  'providers-add-source': { args: [providerId: string, sourceSpec: DynamicPayload]; return: IpcResultBase };
  'providers-remove-source': { args: [providerId: string, sourceName: string]; return: IpcResultBase };
  'providers-cache-stats': { args: []; return: DynamicResponse };
  'providers-cache-clear': { args: []; return: IpcResultBase };
  'msi-inspect-file': {
    args: [filePath: string];
    return: DynamicResponse & { name?: string; version?: string; publisher?: string; productCode?: string };
  };
  'msi-install-local': { args: [payload: DynamicPayload]; return: IpcResultBase };
  'nvm-use-version': { args: [version: string]; return: IpcResultBase };
  'archive-check-collision': { args: [targetDir: string]; return: ArchiveCollisionResult };
  'archive-find-link': { args: [packageManager: string, packageId: string]; return: CatalogItem | null };
  'archive-link-package': {
    args: [payload: DynamicPayload];
    return: DynamicResponse & { item?: ({ id?: string } & Record<string, unknown>) | null };
  };

  // Power-Werkzeuge (7)
  'winget-matcher-scan': { args: [opts?: DynamicPayload]; return: WingetMatcherScanResult };
  'winget-matcher-apply': { args: [assignments: unknown[]]; return: DynamicResponse };
  'batch-download-archive-updates': { args: [itemIds: string[]]; return: BatchDownloadResult };
  'batch-update-packages': { args: [tasks: unknown[], opts?: DynamicPayload]; return: DynamicResponse };
  'archive-cleanup-preview': { args: [opts?: DynamicPayload]; return: DynamicResponse };
  'archive-cleanup-set-keep': { args: [itemPath: string, keepAllVersions: boolean]; return: IpcResultBase };
  'archive-cleanup-execute': {
    args: [opts?: DynamicPayload];
    return: DynamicResponse & { processedFiles?: number; freedBytes?: number; errors?: unknown[] };
  };

  // Paketbuendel (8)
  'bundles-load': { args: []; return: IpcResultBase & { bundles?: Bundle[] } };
  'bundles-save': { args: [bundle: DynamicPayload]; return: BundleMutationResult };
  'bundles-delete': { args: [bundleId: string]; return: IpcResultBase };
  'bundles-duplicate': { args: [bundleId: string]; return: BundleMutationResult };
  'bundles-export': { args: [bundleId: string]; return: IpcResultBase };
  'bundles-export-all': { args: []; return: IpcResultBase & { count?: number } };
  'bundles-import': { args: []; return: BundleMutationResult };
  'bundles-run-install': {
    args: [bundleId: string, selectedItemIds: string[], opts?: DynamicPayload];
    return: DynamicResponse & { completed?: number; skipped?: number; failed?: number };
  };

  // DEV-Projekte & DEV-Buendel (35)
  'dev-projects-list': {
    args: [];
    return: IpcResultBase & { projects?: DevProjectListEntry[]; projectTypes?: string[] };
  };
  'dev-projects-add': { args: [payload?: DynamicPayload]; return: DevProjectMutationResult };
  'dev-projects-update': { args: [projectId: string, patch?: DynamicPayload]; return: DevProjectMutationResult };
  'dev-projects-remove': { args: [projectId: string]; return: IpcResultBase };
  'dev-projects-manage-types': {
    args: [payload: DevProjectTypesManagePayload];
    return: DevProjectTypesManageResult;
  };
  'dev-projects-pick-icon': {
    args: [opts?: DevProjectPickIconPayload];
    return: DevProjectPickIconResult;
  };
  'dev-projects-scan': { args: [projectId: string, opts?: DynamicPayload]; return: DevScanResult };
  'dev-projects-install-package': {
    args: [projectId: string, payload: DynamicPayload, opts?: DynamicPayload];
    return: DevActionResult;
  };
  'dev-projects-update-package': {
    args: [projectId: string, payload: DynamicPayload, opts?: DynamicPayload];
    return: DevActionResult;
  };
  'dev-projects-uninstall-package': {
    args: [projectId: string, payload: DynamicPayload, opts?: DynamicPayload];
    return: DevActionResult;
  };
  'dev-projects-toggle-scope': {
    args: [projectId: string, payload: DynamicPayload, opts?: DynamicPayload];
    return: DevActionResult;
  };
  'dev-projects-sync': {
    args: [projectId: string, manager: string, opts?: DynamicPayload];
    return: DevActionResult;
  };
  'dev-projects-run-action': {
    args: [projectId: string, payload: DevRunProjectActionPayload, opts?: DynamicPayload];
    return: DevActionResult;
  };
  'dev-projects-search-packages': {
    args: [manager: string, query: string, opts?: DynamicPayload];
    return: DynamicResponse;
  };
  'dev-projects-audit': { args: [projectId: string, opts?: DynamicPayload]; return: DynamicResponse };
  'dev-projects-audit-fix': {
    args: [projectId: string, payload: DynamicPayload, opts?: DynamicPayload];
    return: DevActionResult;
  };
  'dev-backups-list': { args: [projectId: string]; return: DevBackupListResult };
  'dev-backups-create': {
    args: [projectId: string, payload?: DevCreateBackupPayload];
    return: DevBackupMutationResult;
  };
  'dev-backups-restore': {
    args: [projectId: string, snapshotId: string, opts?: DevRestoreBackupOptions];
    return: DevRestoreBackupResult;
  };
  'dev-backups-delete': { args: [projectId: string, snapshotId: string]; return: DevBackupMutationResult };
  'dev-backups-open-folder': { args: [projectId: string]; return: IpcResultBase & { dir?: string } };
  'dev-updates-preview': {
    args: [projectId: string, payload: DevUpdatesPreviewPayload, opts?: DynamicPayload];
    return: DevDryRunPreviewResult;
  };
  'dev-updates-apply': {
    args: [projectId: string, payload: DevUpdatesApplyPayload, opts?: DynamicPayload];
    return: DevUpdatesApplyResult;
  };
  'dev-manifest-read': {
    args: [projectId: string];
    return: DevManifestToolsResult;
  };
  'dev-manifest-save-script': {
    args: [projectId: string, payload: DevSaveProjectScriptIpcPayload];
    return: DevManifestScriptMutationResult;
  };
  'dev-manifest-delete-script': {
    args: [projectId: string, payload: DevDeleteProjectScriptIpcPayload];
    return: DevManifestScriptMutationResult;
  };
  'dev-manifest-run-script': {
    args: [projectId: string, payload: DevRunProjectScriptIpcPayload, opts?: DynamicPayload];
    return: DevManifestScriptRunResult;
  };
  'dev-manifest-save-overrides': {
    args: [projectId: string, payload: DevSavePackageOverridesIpcPayload];
    return: DevPackageOverridesSaveResult;
  };
  'dev-bundles-load': { args: []; return: IpcResultBase & { bundles?: DevBundle[] } };
  'dev-bundles-save': { args: [bundle: DynamicPayload]; return: DevBundleMutationResult };
  'dev-bundles-delete': { args: [bundleId: string]; return: IpcResultBase };
  'dev-bundles-duplicate': { args: [bundleId: string]; return: DevBundleMutationResult };
  'dev-bundles-export': { args: [bundleId: string]; return: IpcResultBase };
  'dev-bundles-import': { args: []; return: DevBundleMutationResult };
  'dev-bundles-install': {
    args: [projectId: string, bundleId: string, selectedPackages: string[], opts?: DynamicPayload];
    return: DevActionResult;
  };

  // Online-Updates & Metadaten (12)
  'check-web-versions': {
    args: [opts?: CheckWebVersionsOptions | DynamicPayload];
    return: IpcResultBase & { count?: number };
  };
  'resolve-archive-providers': {
    args: [opts?: DynamicPayload];
    return: IpcResultBase & { autoMatched?: number; suggested?: number };
  };
  'set-pinned-provider': { args: [itemId: string, providerId: string | null]; return: IpcResultBase };
  'confirm-provider-binding': {
    args: [itemId: string, providerId: string, packageId: string];
    return: IpcResultBase;
  };
  'reject-provider-binding': {
    args: [itemId: string, providerId: string, packageId: string];
    return: IpcResultBase;
  };
  'check-single-web': {
    args: [payload: DynamicPayload];
    return: DynamicResponse & { version?: string; downloadUrl?: string };
  };
  'search-winget': { args: [query: string, opts?: DynamicPayload]; return: DynamicResponse };
  'download-web-update': { args: [item: DynamicPayload, opts?: DynamicPayload]; return: DynamicResponse };
  'open-visual-scraper': {
    args: [url: string];
    return: DynamicResponse & { prefix?: string; suffix?: string; version?: string };
  };
  'open-visual-link-picker': {
    args: [url: string, knownVer?: string];
    return: DynamicResponse & { url?: string; prefix?: string; suffix?: string; mode?: string };
  };
  'fetch-software-metadata': { args: [payload: DynamicPayload]; return: SoftwareMetadataResult };
  'fetch-changelog': { args: [item: DynamicPayload]; return: ChangelogResult };

  // Einstellungen, Dialoge, Backup & Diagnose (14)
  'get-app-info': { args: []; return: AppInfo };
  'get-settings': { args: []; return: AppConfig };
  'check-archive-path': {
    args: [rawPath: string, index?: number];
    return: DynamicResponse & { absPath?: string; label?: string; online?: boolean };
  };
  'save-settings': { args: [settings: Partial<AppConfig> | SettingsSavePayload]; return: IpcActionResult };
  'save-favorites': { args: [favorites: string[]]; return: IpcActionResult<{ favorites: string[] }> };
  'save-catalog-view-mode': {
    args: [viewMode: CatalogViewMode];
    return: IpcActionResult<{ catalogViewMode: CatalogViewMode }>;
  };
  'select-dir': { args: [opts?: SelectDirOptions]; return: string | null };
  'select-file': { args: [filters?: FileDialogFilter[] | unknown[], returnAbsolute?: boolean]; return: string | null };
  'reset-paths': { args: [type: string]; return: IpcResultBase & { count?: number } };
  'reset-local-versions': { args: []; return: IpcActionResult };
  'create-backup': { args: []; return: IpcResultBase };
  'restore-backup': { args: []; return: IpcResultBase };
  'export-diagnostic-bundle': { args: []; return: DiagnosticExportResult };
  'open-logs-folder': { args: []; return: IpcResultBase & { dir?: string } };

  // App Self-Update & Admin-Sitzung (8)
  'check-app-update': { args: []; return: AppUpdateCheckResult };
  'install-app-update': {
    args: [url: string, installKindOrIsPortable?: unknown, opts?: AppUpdateInstallOptions];
    return: AppUpdateInstallResult;
  };
  'reveal-app-update-file': { args: [filePath: string]; return: IpcResultBase };
  'launch-app-update-file': { args: [filePath: string, quitAfterLaunch?: boolean]; return: IpcResultBase };
  'quit-app-for-update': { args: [opts?: QuitAppForUpdateOptions]; return: IpcResultBase };
  'admin-session-status': { args: []; return: AdminSessionStatus };
  'admin-session-start': { args: []; return: DynamicResponse & { status?: AdminSessionStatus } };
  'admin-session-stop': { args: []; return: DynamicResponse & { status?: AdminSessionStatus } };

  // Admin-Authentifizierung & Zugriffsrichtlinien (11)
  'auth-get-status': { args: []; return: AuthStatus };
  'auth-login': { args: [username: string, password: string]; return: DynamicResponse & { status?: AuthStatus } };
  'auth-logout': { args: []; return: DynamicResponse & { status?: AuthStatus } };
  'auth-update-config': { args: [payload: DynamicPayload]; return: DynamicResponse & { status?: AuthStatus } };
  'auth-set-policy-path': {
    args: [policyPath: string, opts?: DynamicPayload];
    return: DynamicResponse & { status?: AuthStatus };
  };
  'auth-lock-hklm': { args: [policyPath: string]; return: DynamicResponse & { status?: AuthStatus } };
  'auth-unlock-hklm': { args: []; return: DynamicResponse & { status?: AuthStatus } };
  'policy-get': { args: []; return: DynamicResponse & { accessPolicy?: AccessPolicy | Record<string, unknown> } };
  'policy-update': {
    args: [policy: AccessPolicy | DynamicPayload];
    return: DynamicResponse & { status?: AuthStatus };
  };
  'policy-export': { args: []; return: IpcActionResult<{ filePath: string }> };
  'policy-import': { args: []; return: DynamicResponse & { status?: AuthStatus } };

  // Autostart, Tray & Hintergrund-Updater (6)
  'autostart-get-status': { args: []; return: AutostartStatus };
  'autostart-apply': { args: [payload: DynamicPayload]; return: DynamicResponse & { status?: AutostartStatus } };
  'background-get-status': { args: []; return: BackgroundStatus };
  'background-check-now': {
    args: [];
    return: IpcResultBase & { status?: BackgroundStatus; updateCount?: number };
  };
  'background-set-auto-update-paused': { args: [paused: boolean]; return: BackgroundStatus };
  'tray-sync-update-count': { args: [count: number]; return: IpcActionResult<{ updateCount: number }> };

  // Mehrsprachigkeit (i18n) (2)
  'i18n-get-state': { args: []; return: I18nState };
  'i18n-set-language': { args: [code: string]; return: I18nState & IpcResultBase };
}

/**
 * Typisierte Main -> Renderer Push-Events (`webContents.send`).
 */
export interface IpcEventMap {
  'jobs-updated': JobSnapshot[];
  'queue-updated': QueueState;
  'installed-scan-progress': InstalledScanProgress;
  'background-status-updated': BackgroundStatus;
  'admin-session-updated': AdminSessionStatus;
  'auth-status-updated': AuthStatus;
  'language-changed': I18nState;
  'navigate-tab': MainTabId;
  'open-settings': string;
  'dev-console-event': DevConsoleEvent;
}

/**
 * Typisierte Renderer -> Main Fire-and-Forget Send-Channels (`ipcRenderer.send`).
 */
export interface IpcSendMap {
  'open-path': [folderPath: string];
  'open-url': [url: string];
  'ui-active-tab-changed': [tab: string];
}

export type IpcInvokeChannel = keyof IpcInvokeMap;
export type IpcEventChannel = keyof IpcEventMap;
export type IpcSendChannel = keyof IpcSendMap;

/**
 * Abgeleitete Methodentypen fuer `window.electronAPI` direkt aus den IPC-Vertrags-Maps.
 */
export type IpcInvokeFn<C extends IpcInvokeChannel> = (
  ...args: IpcInvokeMap[C]['args']
) => Promise<IpcInvokeMap[C]['return']>;

export type IpcSendFn<C extends IpcSendChannel> = (...args: IpcSendMap[C]) => void;

export type IpcEventSubscribeFn<C extends IpcEventChannel> = (cb: (payload: IpcEventMap[C]) => void) => () => void;

const ALL_IPC_INVOKE_CHANNEL_MAP: Record<IpcInvokeChannel, true> = {
  'get-jobs': true,
  'cancel-job': true,
  'dismiss-job': true,
  'confirm-job-installer-finished': true,
  'queue-enqueue': true,
  'queue-reorder': true,
  'queue-cancel-item': true,
  'queue-cancel-all': true,
  'queue-confirm-installer-finished': true,
  'queue-get-state': true,
  'ignore-load': true,
  'ignore-add': true,
  'ignore-remove': true,
  'ignore-set-scope': true,
  'ignore-clear': true,
  'ignore-export': true,
  'ignore-import': true,
  'load-catalog': true,
  'run-scan': true,
  'scan-single': true,
  'save-meta-json': true,
  'add-software': true,
  'add-software-from-path': true,
  'folder-onboarding-prepare': true,
  'folder-onboarding-apply': true,
  'add-media': true,
  'add-icon': true,
  'delete-media': true,
  'extract-exe-icon': true,
  'scan-local-versions': true,
  'scan-installed-software': true,
  'check-online-provider-upgrades': true,
  'load-installed-snapshot': true,
  'extract-cached-app-icon': true,
  'icon-cache-stats': true,
  'icon-cache-clear': true,
  'uninstall-software': true,
  'auto-detect-path': true,
  'auto-detect-all': true,
  'get-installed-apps': true,
  'detect-installer': true,
  'record-inno-inf': true,
  'execute-installer': true,
  'copy-files-to-pc': true,
  'providers-list': true,
  'providers-set-enabled': true,
  'providers-check-availability': true,
  'providers-check-all-availability': true,
  'providers-install-manager': true,
  'providers-uninstall-manager': true,
  'providers-search': true,
  'providers-show': true,
  'providers-list-versions': true,
  'providers-list-upgrades': true,
  'providers-install': true,
  'providers-uninstall': true,
  'providers-list-sources': true,
  'providers-add-source': true,
  'providers-remove-source': true,
  'providers-cache-stats': true,
  'providers-cache-clear': true,
  'msi-inspect-file': true,
  'msi-install-local': true,
  'nvm-use-version': true,
  'archive-check-collision': true,
  'archive-find-link': true,
  'archive-link-package': true,
  'winget-matcher-scan': true,
  'winget-matcher-apply': true,
  'batch-download-archive-updates': true,
  'batch-update-packages': true,
  'archive-cleanup-preview': true,
  'archive-cleanup-set-keep': true,
  'archive-cleanup-execute': true,
  'bundles-load': true,
  'bundles-save': true,
  'bundles-delete': true,
  'bundles-duplicate': true,
  'bundles-export': true,
  'bundles-export-all': true,
  'bundles-import': true,
  'bundles-run-install': true,
  'dev-projects-list': true,
  'dev-projects-add': true,
  'dev-projects-update': true,
  'dev-projects-remove': true,
  'dev-projects-manage-types': true,
  'dev-projects-pick-icon': true,
  'dev-projects-scan': true,
  'dev-projects-install-package': true,
  'dev-projects-update-package': true,
  'dev-projects-uninstall-package': true,
  'dev-projects-toggle-scope': true,
  'dev-projects-sync': true,
  'dev-projects-run-action': true,
  'dev-projects-search-packages': true,
  'dev-projects-audit': true,
  'dev-projects-audit-fix': true,
  'dev-backups-list': true,
  'dev-backups-create': true,
  'dev-backups-restore': true,
  'dev-backups-delete': true,
  'dev-backups-open-folder': true,
  'dev-updates-preview': true,
  'dev-updates-apply': true,
  'dev-manifest-read': true,
  'dev-manifest-save-script': true,
  'dev-manifest-delete-script': true,
  'dev-manifest-run-script': true,
  'dev-manifest-save-overrides': true,
  'dev-bundles-load': true,
  'dev-bundles-save': true,
  'dev-bundles-delete': true,
  'dev-bundles-duplicate': true,
  'dev-bundles-export': true,
  'dev-bundles-import': true,
  'dev-bundles-install': true,
  'check-web-versions': true,
  'resolve-archive-providers': true,
  'set-pinned-provider': true,
  'confirm-provider-binding': true,
  'reject-provider-binding': true,
  'check-single-web': true,
  'search-winget': true,
  'download-web-update': true,
  'open-visual-scraper': true,
  'open-visual-link-picker': true,
  'fetch-software-metadata': true,
  'fetch-changelog': true,
  'get-app-info': true,
  'get-settings': true,
  'check-archive-path': true,
  'save-settings': true,
  'save-favorites': true,
  'save-catalog-view-mode': true,
  'select-dir': true,
  'select-file': true,
  'reset-paths': true,
  'reset-local-versions': true,
  'create-backup': true,
  'restore-backup': true,
  'export-diagnostic-bundle': true,
  'open-logs-folder': true,
  'check-app-update': true,
  'install-app-update': true,
  'reveal-app-update-file': true,
  'launch-app-update-file': true,
  'quit-app-for-update': true,
  'admin-session-status': true,
  'admin-session-start': true,
  'admin-session-stop': true,
  'auth-get-status': true,
  'auth-login': true,
  'auth-logout': true,
  'auth-update-config': true,
  'auth-set-policy-path': true,
  'auth-lock-hklm': true,
  'auth-unlock-hklm': true,
  'policy-get': true,
  'policy-update': true,
  'policy-export': true,
  'policy-import': true,
  'autostart-get-status': true,
  'autostart-apply': true,
  'background-get-status': true,
  'background-check-now': true,
  'background-set-auto-update-paused': true,
  'tray-sync-update-count': true,
  'i18n-get-state': true,
  'i18n-set-language': true,
};

const ALL_IPC_EVENT_CHANNEL_MAP: Record<IpcEventChannel, true> = {
  'jobs-updated': true,
  'queue-updated': true,
  'installed-scan-progress': true,
  'background-status-updated': true,
  'admin-session-updated': true,
  'auth-status-updated': true,
  'language-changed': true,
  'navigate-tab': true,
  'open-settings': true,
  'dev-console-event': true,
};

const ALL_IPC_SEND_CHANNEL_MAP: Record<IpcSendChannel, true> = {
  'open-path': true,
  'open-url': true,
  'ui-active-tab-changed': true,
};

export const ALL_IPC_INVOKE_CHANNELS: readonly IpcInvokeChannel[] = Object.freeze(
  Object.keys(ALL_IPC_INVOKE_CHANNEL_MAP) as IpcInvokeChannel[]
);

export const ALL_IPC_EVENT_CHANNELS: readonly IpcEventChannel[] = Object.freeze(
  Object.keys(ALL_IPC_EVENT_CHANNEL_MAP) as IpcEventChannel[]
);

export const ALL_IPC_SEND_CHANNELS: readonly IpcSendChannel[] = Object.freeze(
  Object.keys(ALL_IPC_SEND_CHANNEL_MAP) as IpcSendChannel[]
);

const ALL_IPC_INVOKE_CHANNEL_SET = new Set<string>(ALL_IPC_INVOKE_CHANNELS);
const ALL_IPC_EVENT_CHANNEL_SET = new Set<string>(ALL_IPC_EVENT_CHANNELS);
const ALL_IPC_SEND_CHANNEL_SET = new Set<string>(ALL_IPC_SEND_CHANNELS);

export function isKnownIpcInvokeChannel(channel: string): channel is IpcInvokeChannel {
  return ALL_IPC_INVOKE_CHANNEL_SET.has(channel);
}

export function isKnownIpcEventChannel(channel: string): channel is IpcEventChannel {
  return ALL_IPC_EVENT_CHANNEL_SET.has(channel);
}

export function isKnownIpcSendChannel(channel: string): channel is IpcSendChannel {
  return ALL_IPC_SEND_CHANNEL_SET.has(channel);
}

export const CORE_IPC_INVOKE_CHANNELS = Object.freeze([
  'get-jobs',
  'cancel-job',
  'dismiss-job',
  'confirm-job-installer-finished',
  'queue-enqueue',
  'queue-reorder',
  'queue-cancel-item',
  'queue-cancel-all',
  'queue-confirm-installer-finished',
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
] as const satisfies readonly IpcInvokeChannel[]);

const CORE_IPC_CHANNEL_SET = new Set<string>(CORE_IPC_INVOKE_CHANNELS);

export function isCoreIpcInvokeChannel(channel: string): boolean {
  return CORE_IPC_CHANNEL_SET.has(channel);
}

/**
 * Vollstaendig aus `IpcInvokeMap`, `IpcEventMap` und `IpcSendMap` abgeleitete
 * `window.electronAPI`-Schnittstelle (exponiert durch `src/preload/index.ts`).
 */
export interface ElectronAPI {
  // Drag & Drop Dateipfad-Aufloesung
  getFilePath: (file: File) => string;

  // Navigation (ipcRenderer.send)
  openPath: IpcSendFn<'open-path'>;
  openUrl: IpcSendFn<'open-url'>;
  notifyActiveTab: IpcSendFn<'ui-active-tab-changed'>;

  // Multi-Job-Manager
  getJobs: IpcInvokeFn<'get-jobs'>;
  cancelJob: IpcInvokeFn<'cancel-job'>;
  dismissJob: IpcInvokeFn<'dismiss-job'>;
  confirmJobInstallerFinished: IpcInvokeFn<'confirm-job-installer-finished'>;
  onJobsUpdated: IpcEventSubscribeFn<'jobs-updated'>;

  // Sequentielle Update-Warteschlange
  enqueueUpdates: IpcInvokeFn<'queue-enqueue'>;
  reorderQueue: IpcInvokeFn<'queue-reorder'>;
  cancelQueueItem: IpcInvokeFn<'queue-cancel-item'>;
  cancelAllQueue: IpcInvokeFn<'queue-cancel-all'>;
  confirmQueueInstallerFinished: IpcInvokeFn<'queue-confirm-installer-finished'>;
  getQueueState: IpcInvokeFn<'queue-get-state'>;
  onQueueUpdated: IpcEventSubscribeFn<'queue-updated'>;

  // Ignorierliste fuer Updates
  loadIgnoredUpdates: IpcInvokeFn<'ignore-load'>;
  addIgnoredUpdate: IpcInvokeFn<'ignore-add'>;
  removeIgnoredUpdate: IpcInvokeFn<'ignore-remove'>;
  setIgnoredUpdateScope: IpcInvokeFn<'ignore-set-scope'>;
  clearIgnoredUpdates: IpcInvokeFn<'ignore-clear'>;
  exportIgnoredUpdates: IpcInvokeFn<'ignore-export'>;
  importIgnoredUpdates: IpcInvokeFn<'ignore-import'>;

  // Katalog & Scanner
  loadCatalog: IpcInvokeFn<'load-catalog'>;
  runScan: IpcInvokeFn<'run-scan'>;
  scanSingle: IpcInvokeFn<'scan-single'>;
  saveMetaJson: IpcInvokeFn<'save-meta-json'>;
  addSoftware: IpcInvokeFn<'add-software'>;
  addSoftwareFromPath: IpcInvokeFn<'add-software-from-path'>;
  prepareFolderOnboarding: IpcInvokeFn<'folder-onboarding-prepare'>;
  applyFolderOnboarding: IpcInvokeFn<'folder-onboarding-apply'>;

  // Medien
  addMedia: IpcInvokeFn<'add-media'>;
  addIcon: IpcInvokeFn<'add-icon'>;
  deleteMedia: IpcInvokeFn<'delete-media'>;
  extractExeIcon: IpcInvokeFn<'extract-exe-icon'>;

  // PC-Versionen & Installation
  scanLocalVersions: IpcInvokeFn<'scan-local-versions'>;
  scanInstalledSoftware: IpcInvokeFn<'scan-installed-software'>;
  checkOnlineProviderUpgrades: IpcInvokeFn<'check-online-provider-upgrades'>;
  loadInstalledSnapshot: IpcInvokeFn<'load-installed-snapshot'>;
  onInstalledScanProgress: IpcEventSubscribeFn<'installed-scan-progress'>;
  extractCachedAppIcon: IpcInvokeFn<'extract-cached-app-icon'>;
  getIconCacheStats: IpcInvokeFn<'icon-cache-stats'>;
  clearIconCache: IpcInvokeFn<'icon-cache-clear'>;
  uninstallSoftware: IpcInvokeFn<'uninstall-software'>;
  autoDetectPath: IpcInvokeFn<'auto-detect-path'>;
  autoDetectAll: IpcInvokeFn<'auto-detect-all'>;
  getInstalledApps: IpcInvokeFn<'get-installed-apps'>;
  detectInstaller: IpcInvokeFn<'detect-installer'>;
  recordInnoInf: IpcInvokeFn<'record-inno-inf'>;
  executeInstaller: IpcInvokeFn<'execute-installer'>;
  copyFilesToPc: IpcInvokeFn<'copy-files-to-pc'>;

  // Paket-Provider & Archiv-Verknuepfung
  listProviders: IpcInvokeFn<'providers-list'>;
  setProviderEnabled: IpcInvokeFn<'providers-set-enabled'>;
  checkProviderAvailability: IpcInvokeFn<'providers-check-availability'>;
  checkAllProvidersAvailability: IpcInvokeFn<'providers-check-all-availability'>;
  installProviderManager: IpcInvokeFn<'providers-install-manager'>;
  uninstallProviderManager: IpcInvokeFn<'providers-uninstall-manager'>;
  searchProviders: IpcInvokeFn<'providers-search'>;
  showPackage: IpcInvokeFn<'providers-show'>;
  listPackageVersions: IpcInvokeFn<'providers-list-versions'>;
  listProviderUpgrades: IpcInvokeFn<'providers-list-upgrades'>;
  installPackage: IpcInvokeFn<'providers-install'>;
  uninstallPackage: IpcInvokeFn<'providers-uninstall'>;
  listProviderSources: IpcInvokeFn<'providers-list-sources'>;
  addProviderSource: IpcInvokeFn<'providers-add-source'>;
  removeProviderSource: IpcInvokeFn<'providers-remove-source'>;
  getProviderCacheStats: IpcInvokeFn<'providers-cache-stats'>;
  clearProviderCache: IpcInvokeFn<'providers-cache-clear'>;
  inspectMsiFile: IpcInvokeFn<'msi-inspect-file'>;
  installLocalMsi: IpcInvokeFn<'msi-install-local'>;
  useNvmVersion: IpcInvokeFn<'nvm-use-version'>;
  checkArchiveCollision: IpcInvokeFn<'archive-check-collision'>;
  findArchiveLink: IpcInvokeFn<'archive-find-link'>;
  linkPackageToArchive: IpcInvokeFn<'archive-link-package'>;

  // Power-Werkzeuge
  scanWingetMatches: IpcInvokeFn<'winget-matcher-scan'>;
  applyWingetMatches: IpcInvokeFn<'winget-matcher-apply'>;
  batchDownloadArchiveUpdates: IpcInvokeFn<'batch-download-archive-updates'>;
  batchUpdatePackages: IpcInvokeFn<'batch-update-packages'>;
  previewArchiveCleanup: IpcInvokeFn<'archive-cleanup-preview'>;
  setKeepAllVersions: IpcInvokeFn<'archive-cleanup-set-keep'>;
  executeArchiveCleanup: IpcInvokeFn<'archive-cleanup-execute'>;

  // Paketbuendel
  loadBundles: IpcInvokeFn<'bundles-load'>;
  saveBundle: IpcInvokeFn<'bundles-save'>;
  deleteBundle: IpcInvokeFn<'bundles-delete'>;
  duplicateBundle: IpcInvokeFn<'bundles-duplicate'>;
  exportBundle: IpcInvokeFn<'bundles-export'>;
  exportAllBundles: IpcInvokeFn<'bundles-export-all'>;
  importBundle: IpcInvokeFn<'bundles-import'>;
  runBundleInstall: IpcInvokeFn<'bundles-run-install'>;

  // DEV-Projekte & DEV-Buendel
  listDevProjects: IpcInvokeFn<'dev-projects-list'>;
  addDevProject: IpcInvokeFn<'dev-projects-add'>;
  updateDevProject: IpcInvokeFn<'dev-projects-update'>;
  removeDevProject: IpcInvokeFn<'dev-projects-remove'>;
  manageDevProjectTypes: IpcInvokeFn<'dev-projects-manage-types'>;
  pickDevProjectIcon: IpcInvokeFn<'dev-projects-pick-icon'>;
  scanDevProject: IpcInvokeFn<'dev-projects-scan'>;
  devInstallPackage: IpcInvokeFn<'dev-projects-install-package'>;
  devUpdatePackage: IpcInvokeFn<'dev-projects-update-package'>;
  devUninstallPackage: IpcInvokeFn<'dev-projects-uninstall-package'>;
  devToggleScope: IpcInvokeFn<'dev-projects-toggle-scope'>;
  devSyncProject: IpcInvokeFn<'dev-projects-sync'>;
  devRunProjectAction: IpcInvokeFn<'dev-projects-run-action'>;
  onDevConsoleEvent: IpcEventSubscribeFn<'dev-console-event'>;
  devSearchPackages: IpcInvokeFn<'dev-projects-search-packages'>;
  devAuditProject: IpcInvokeFn<'dev-projects-audit'>;
  devAuditFixProject: IpcInvokeFn<'dev-projects-audit-fix'>;
  listDevBackups: IpcInvokeFn<'dev-backups-list'>;
  createDevBackup: IpcInvokeFn<'dev-backups-create'>;
  restoreDevBackup: IpcInvokeFn<'dev-backups-restore'>;
  deleteDevBackup: IpcInvokeFn<'dev-backups-delete'>;
  openDevBackupsFolder: IpcInvokeFn<'dev-backups-open-folder'>;
  devPreviewStagedUpdates: IpcInvokeFn<'dev-updates-preview'>;
  devApplyStagedUpdates: IpcInvokeFn<'dev-updates-apply'>;
  devReadManifestTools: IpcInvokeFn<'dev-manifest-read'>;
  devSaveProjectScript: IpcInvokeFn<'dev-manifest-save-script'>;
  devDeleteProjectScript: IpcInvokeFn<'dev-manifest-delete-script'>;
  devRunProjectScript: IpcInvokeFn<'dev-manifest-run-script'>;
  devSavePackageOverrides: IpcInvokeFn<'dev-manifest-save-overrides'>;
  loadDevBundles: IpcInvokeFn<'dev-bundles-load'>;
  saveDevBundle: IpcInvokeFn<'dev-bundles-save'>;
  deleteDevBundle: IpcInvokeFn<'dev-bundles-delete'>;
  duplicateDevBundle: IpcInvokeFn<'dev-bundles-duplicate'>;
  exportDevBundle: IpcInvokeFn<'dev-bundles-export'>;
  importDevBundle: IpcInvokeFn<'dev-bundles-import'>;
  installDevBundle: IpcInvokeFn<'dev-bundles-install'>;

  // Online-Updates & Metadaten
  checkWebVersions: IpcInvokeFn<'check-web-versions'>;
  resolveArchiveProviders: IpcInvokeFn<'resolve-archive-providers'>;
  setPinnedProvider: IpcInvokeFn<'set-pinned-provider'>;
  confirmProviderBinding: IpcInvokeFn<'confirm-provider-binding'>;
  rejectProviderBinding: IpcInvokeFn<'reject-provider-binding'>;
  checkSingleWeb: IpcInvokeFn<'check-single-web'>;
  searchWinget: IpcInvokeFn<'search-winget'>;
  downloadWebUpdate: IpcInvokeFn<'download-web-update'>;
  openVisualScraper: IpcInvokeFn<'open-visual-scraper'>;
  openVisualLinkPicker: IpcInvokeFn<'open-visual-link-picker'>;
  fetchSoftwareMetadata: IpcInvokeFn<'fetch-software-metadata'>;
  fetchChangelog: IpcInvokeFn<'fetch-changelog'>;

  // Einstellungen, Backup & Diagnose
  getAppInfo: IpcInvokeFn<'get-app-info'>;
  getSettings: IpcInvokeFn<'get-settings'>;
  checkArchivePath: IpcInvokeFn<'check-archive-path'>;
  saveSettings: IpcInvokeFn<'save-settings'>;
  saveFavorites: IpcInvokeFn<'save-favorites'>;
  saveCatalogViewMode: IpcInvokeFn<'save-catalog-view-mode'>;
  selectDir: IpcInvokeFn<'select-dir'>;
  selectFile: IpcInvokeFn<'select-file'>;
  resetPaths: IpcInvokeFn<'reset-paths'>;
  resetLocalVersions: IpcInvokeFn<'reset-local-versions'>;
  createBackup: IpcInvokeFn<'create-backup'>;
  restoreBackup: IpcInvokeFn<'restore-backup'>;
  exportDiagnosticBundle: IpcInvokeFn<'export-diagnostic-bundle'>;
  openLogsFolder: IpcInvokeFn<'open-logs-folder'>;

  // App Self-Update & Admin-Sitzung
  checkAppUpdate: IpcInvokeFn<'check-app-update'>;
  installAppUpdate: IpcInvokeFn<'install-app-update'>;
  revealAppUpdateFile: IpcInvokeFn<'reveal-app-update-file'>;
  launchAppUpdateFile: IpcInvokeFn<'launch-app-update-file'>;
  quitAppForUpdate: IpcInvokeFn<'quit-app-for-update'>;
  getAdminSessionStatus: IpcInvokeFn<'admin-session-status'>;
  startAdminSession: IpcInvokeFn<'admin-session-start'>;
  stopAdminSession: IpcInvokeFn<'admin-session-stop'>;
  onAdminSessionUpdated: IpcEventSubscribeFn<'admin-session-updated'>;

  // Admin-Authentifizierung & Zugriffsrichtlinien
  getAuthStatus: IpcInvokeFn<'auth-get-status'>;
  loginAuth: IpcInvokeFn<'auth-login'>;
  logoutAuth: IpcInvokeFn<'auth-logout'>;
  updateAuthConfig: IpcInvokeFn<'auth-update-config'>;
  setAuthPolicyPath: IpcInvokeFn<'auth-set-policy-path'>;
  lockAuthPolicyInHklm: IpcInvokeFn<'auth-lock-hklm'>;
  unlockAuthPolicyInHklm: IpcInvokeFn<'auth-unlock-hklm'>;
  getAccessPolicy: IpcInvokeFn<'policy-get'>;
  updateAccessPolicy: IpcInvokeFn<'policy-update'>;
  exportAccessPolicy: IpcInvokeFn<'policy-export'>;
  importAccessPolicy: IpcInvokeFn<'policy-import'>;
  onAuthStatusUpdated: IpcEventSubscribeFn<'auth-status-updated'>;

  // System-Tray, Autostart & Hintergrund-Updater
  getAutostartStatus: IpcInvokeFn<'autostart-get-status'>;
  applyAutostart: IpcInvokeFn<'autostart-apply'>;
  getBackgroundStatus: IpcInvokeFn<'background-get-status'>;
  runBackgroundCheckNow: IpcInvokeFn<'background-check-now'>;
  setAutoUpdatePaused: IpcInvokeFn<'background-set-auto-update-paused'>;
  syncTrayUpdateCount: IpcInvokeFn<'tray-sync-update-count'>;

  // Mehrsprachigkeit (i18n) & UI-Events
  getI18nState: IpcInvokeFn<'i18n-get-state'>;
  setLanguage: IpcInvokeFn<'i18n-set-language'>;
  onLanguageChanged: IpcEventSubscribeFn<'language-changed'>;
  onNavigateTab: IpcEventSubscribeFn<'navigate-tab'>;
  onOpenSettings: IpcEventSubscribeFn<'open-settings'>;
  onBackgroundStatusUpdated: IpcEventSubscribeFn<'background-status-updated'>;
}
