import { contextBridge, type IpcRendererEvent, ipcRenderer, webUtils } from 'electron';
import type {
  ElectronAPI,
  IpcEventChannel,
  IpcEventMap,
  IpcInvokeChannel,
  IpcInvokeMap,
  IpcSendChannel,
  IpcSendMap,
} from '../shared/ipc-contract.ts';

function invoke<C extends IpcInvokeChannel>(
  channel: C,
  ...args: IpcInvokeMap[C]['args']
): Promise<IpcInvokeMap[C]['return']> {
  return ipcRenderer.invoke(channel, ...args) as Promise<IpcInvokeMap[C]['return']>;
}

function send<C extends IpcSendChannel>(channel: C, ...args: IpcSendMap[C]): void {
  ipcRenderer.send(channel, ...args);
}

function onEvent<C extends IpcEventChannel>(channel: C, cb: (payload: IpcEventMap[C]) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: IpcEventMap[C]): void => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.off(channel, listener);
  };
}

const electronAPI: ElectronAPI = {
  // Drag & Drop Dateipfad-Aufloesung (Pflicht in modernen Electron-Versionen)
  getFilePath: (file) => webUtils.getPathForFile(file),

  // Navigation
  openPath: (p) => send('open-path', p),
  openUrl: (url) => send('open-url', url),
  notifyActiveTab: (tab) => send('ui-active-tab-changed', tab),

  // Multi-Job-Manager
  getJobs: () => invoke('get-jobs'),
  cancelJob: (jobId) => invoke('cancel-job', jobId),
  dismissJob: (jobId) => invoke('dismiss-job', jobId),
  confirmJobInstallerFinished: (jobId) => invoke('confirm-job-installer-finished', jobId),
  onJobsUpdated: (cb) => onEvent('jobs-updated', cb),

  // Sequentielle Update-Warteschlange
  enqueueUpdates: (items, opts) => invoke('queue-enqueue', items, opts),
  reorderQueue: (fromIndex, toIndex) => invoke('queue-reorder', fromIndex, toIndex),
  cancelQueueItem: (queueId) => invoke('queue-cancel-item', queueId),
  cancelAllQueue: () => invoke('queue-cancel-all'),
  confirmQueueInstallerFinished: (queueId) => invoke('queue-confirm-installer-finished', queueId),
  getQueueState: () => invoke('queue-get-state'),
  onQueueUpdated: (cb) => onEvent('queue-updated', cb),

  // Ignorierliste fuer Updates (Persoenlich in %APPDATA% + Admin in data/)
  loadIgnoredUpdates: () => invoke('ignore-load'),
  addIgnoredUpdate: (entry) => invoke('ignore-add', entry),
  removeIgnoredUpdate: (entryId, opts) => invoke('ignore-remove', entryId, opts),
  setIgnoredUpdateScope: (entryId, scope) => invoke('ignore-set-scope', entryId, scope),
  clearIgnoredUpdates: (opts) => invoke('ignore-clear', opts),
  exportIgnoredUpdates: (opts) => invoke('ignore-export', opts),
  importIgnoredUpdates: (opts) => invoke('ignore-import', opts),

  // Katalog & Scanner
  loadCatalog: () => invoke('load-catalog'),
  runScan: (mode) => invoke('run-scan', mode),
  scanSingle: (folderPath) => invoke('scan-single', folderPath),
  saveMetaJson: (targetPath, data) => invoke('save-meta-json', targetPath, data),
  addSoftware: () => invoke('add-software'),
  addSoftwareFromPath: (p) => invoke('add-software-from-path', p),
  prepareFolderOnboarding: (payload) => invoke('folder-onboarding-prepare', payload),
  applyFolderOnboarding: (payload) => invoke('folder-onboarding-apply', payload),

  // Medien
  addMedia: (targetPath, filePaths) => invoke('add-media', targetPath, filePaths),
  addIcon: (targetPath, filePath) => invoke('add-icon', targetPath, filePath),
  deleteMedia: (targetPath, mediaPath) => invoke('delete-media', targetPath, mediaPath),
  extractExeIcon: (exePath, targetDir) => invoke('extract-exe-icon', exePath, targetDir),

  // PC-Versionen & Installation
  scanLocalVersions: (opts) => invoke('scan-local-versions', opts),
  scanInstalledSoftware: (opts) => invoke('scan-installed-software', opts),
  checkOnlineProviderUpgrades: (opts) => invoke('check-online-provider-upgrades', opts),
  loadInstalledSnapshot: () => invoke('load-installed-snapshot'),
  onInstalledScanProgress: (cb) => onEvent('installed-scan-progress', cb),
  extractCachedAppIcon: (payload) => invoke('extract-cached-app-icon', payload),
  getIconCacheStats: () => invoke('icon-cache-stats'),
  clearIconCache: () => invoke('icon-cache-clear'),
  uninstallSoftware: (payload) => invoke('uninstall-software', payload),
  autoDetectPath: (names) => invoke('auto-detect-path', names),
  autoDetectAll: () => invoke('auto-detect-all'),
  getInstalledApps: () => invoke('get-installed-apps'),
  detectInstaller: (payload) => invoke('detect-installer', payload),
  recordInnoInf: (payload) => invoke('record-inno-inf', payload),
  executeInstaller: (payload) => invoke('execute-installer', payload),
  copyFilesToPc: (files) => invoke('copy-files-to-pc', files),

  // Paket-Provider & Archiv-Verknuepfung
  listProviders: () => invoke('providers-list'),
  setProviderEnabled: (id, enabled) => invoke('providers-set-enabled', id, enabled),
  checkProviderAvailability: (id) => invoke('providers-check-availability', id),
  checkAllProvidersAvailability: () => invoke('providers-check-all-availability'),
  installProviderManager: (providerId) => invoke('providers-install-manager', providerId),
  uninstallProviderManager: (providerId) => invoke('providers-uninstall-manager', providerId),
  searchProviders: (query, opts) => invoke('providers-search', query, opts),
  showPackage: (providerId, packageId, opts) => invoke('providers-show', providerId, packageId, opts),
  listPackageVersions: (providerId, packageId, opts) => invoke('providers-list-versions', providerId, packageId, opts),
  listProviderUpgrades: (opts) => invoke('providers-list-upgrades', opts),
  installPackage: (providerId, packageId, opts) => invoke('providers-install', providerId, packageId, opts),
  uninstallPackage: (providerId, packageId, opts) => invoke('providers-uninstall', providerId, packageId, opts),
  listProviderSources: (providerId) => invoke('providers-list-sources', providerId),
  addProviderSource: (providerId, sourceSpec) => invoke('providers-add-source', providerId, sourceSpec),
  removeProviderSource: (providerId, sourceName) => invoke('providers-remove-source', providerId, sourceName),
  getProviderCacheStats: () => invoke('providers-cache-stats'),
  clearProviderCache: () => invoke('providers-cache-clear'),
  inspectMsiFile: (filePath) => invoke('msi-inspect-file', filePath),
  installLocalMsi: (payload) => invoke('msi-install-local', payload),
  useNvmVersion: (version) => invoke('nvm-use-version', version),
  checkArchiveCollision: (targetDir) => invoke('archive-check-collision', targetDir),
  findArchiveLink: (packageManager, packageId) => invoke('archive-find-link', packageManager, packageId),
  linkPackageToArchive: (payload) => invoke('archive-link-package', payload),

  // Power-Werkzeuge (Winget-Zuordnung, Massenaktionen, Archiv-Aufraeumer)
  scanWingetMatches: (opts) => invoke('winget-matcher-scan', opts),
  applyWingetMatches: (assignments) => invoke('winget-matcher-apply', assignments),
  batchDownloadArchiveUpdates: (itemIds) => invoke('batch-download-archive-updates', itemIds),
  batchUpdatePackages: (tasks, opts) => invoke('batch-update-packages', tasks, opts),
  previewArchiveCleanup: (opts) => invoke('archive-cleanup-preview', opts),
  setKeepAllVersions: (itemPath, keepAllVersions) => invoke('archive-cleanup-set-keep', itemPath, keepAllVersions),
  executeArchiveCleanup: (opts) => invoke('archive-cleanup-execute', opts),

  // Paketbuendel
  loadBundles: () => invoke('bundles-load'),
  saveBundle: (bundle) => invoke('bundles-save', bundle),
  deleteBundle: (bundleId) => invoke('bundles-delete', bundleId),
  duplicateBundle: (bundleId) => invoke('bundles-duplicate', bundleId),
  exportBundle: (bundleId) => invoke('bundles-export', bundleId),
  exportAllBundles: () => invoke('bundles-export-all'),
  importBundle: () => invoke('bundles-import'),
  runBundleInstall: (bundleId, selectedItemIds, opts) => invoke('bundles-run-install', bundleId, selectedItemIds, opts),

  // DEV-Projekte (lokale Entwicklungsprojekte & Projekt-Pakete)
  listDevProjects: () => invoke('dev-projects-list'),
  addDevProject: (payload) => invoke('dev-projects-add', payload),
  updateDevProject: (projectId, patch) => invoke('dev-projects-update', projectId, patch),
  removeDevProject: (projectId) => invoke('dev-projects-remove', projectId),
  manageDevProjectTypes: (payload) => invoke('dev-projects-manage-types', payload),
  pickDevProjectIcon: (opts) => invoke('dev-projects-pick-icon', opts),
  scanDevProject: (projectId, opts) => invoke('dev-projects-scan', projectId, opts),
  devInstallPackage: (projectId, payload, opts) => invoke('dev-projects-install-package', projectId, payload, opts),
  devUpdatePackage: (projectId, payload, opts) => invoke('dev-projects-update-package', projectId, payload, opts),
  devUninstallPackage: (projectId, payload, opts) => invoke('dev-projects-uninstall-package', projectId, payload, opts),
  devToggleScope: (projectId, payload, opts) => invoke('dev-projects-toggle-scope', projectId, payload, opts),
  devSyncProject: (projectId, manager, opts) => invoke('dev-projects-sync', projectId, manager, opts),
  devRunProjectAction: (projectId, payload, opts) => invoke('dev-projects-run-action', projectId, payload, opts),
  onDevConsoleEvent: (cb) => onEvent('dev-console-event', cb),
  devSearchPackages: (manager, query, opts) => invoke('dev-projects-search-packages', manager, query, opts),
  devAuditProject: (projectId, opts) => invoke('dev-projects-audit', projectId, opts),
  devAuditFixProject: (projectId, payload, opts) => invoke('dev-projects-audit-fix', projectId, payload, opts),
  listDevBackups: (projectId) => invoke('dev-backups-list', projectId),
  createDevBackup: (projectId, payload) => invoke('dev-backups-create', projectId, payload),
  restoreDevBackup: (projectId, snapshotId, opts) => invoke('dev-backups-restore', projectId, snapshotId, opts),
  deleteDevBackup: (projectId, snapshotId) => invoke('dev-backups-delete', projectId, snapshotId),
  openDevBackupsFolder: (projectId) => invoke('dev-backups-open-folder', projectId),
  devPreviewStagedUpdates: (projectId, payload, opts) => invoke('dev-updates-preview', projectId, payload, opts),
  devApplyStagedUpdates: (projectId, payload, opts) => invoke('dev-updates-apply', projectId, payload, opts),
  devReadManifestTools: (projectId) => invoke('dev-manifest-read', projectId),
  devSaveProjectScript: (projectId, payload) => invoke('dev-manifest-save-script', projectId, payload),
  devDeleteProjectScript: (projectId, payload) => invoke('dev-manifest-delete-script', projectId, payload),
  devRunProjectScript: (projectId, payload, opts) => invoke('dev-manifest-run-script', projectId, payload, opts),
  devSavePackageOverrides: (projectId, payload) => invoke('dev-manifest-save-overrides', projectId, payload),
  loadDevBundles: () => invoke('dev-bundles-load'),
  saveDevBundle: (bundle) => invoke('dev-bundles-save', bundle),
  deleteDevBundle: (bundleId) => invoke('dev-bundles-delete', bundleId),
  duplicateDevBundle: (bundleId) => invoke('dev-bundles-duplicate', bundleId),
  exportDevBundle: (bundleId) => invoke('dev-bundles-export', bundleId),
  importDevBundle: () => invoke('dev-bundles-import'),
  installDevBundle: (projectId, bundleId, selectedPackages, opts) =>
    invoke('dev-bundles-install', projectId, bundleId, selectedPackages, opts),

  // Online-Updates (GitHub, Winget, Web-Scraper)
  checkWebVersions: (opts) => invoke('check-web-versions', opts),
  resolveArchiveProviders: (opts) => invoke('resolve-archive-providers', opts),
  setPinnedProvider: (itemId, providerId) => invoke('set-pinned-provider', itemId, providerId),
  confirmProviderBinding: (itemId, providerId, packageId) =>
    invoke('confirm-provider-binding', itemId, providerId, packageId),
  rejectProviderBinding: (itemId, providerId, packageId) =>
    invoke('reject-provider-binding', itemId, providerId, packageId),
  checkSingleWeb: (payload) => invoke('check-single-web', payload),
  searchWinget: (query, opts) => invoke('search-winget', query, opts),
  downloadWebUpdate: (item, opts) => invoke('download-web-update', item, opts),
  openVisualScraper: (url) => invoke('open-visual-scraper', url),
  openVisualLinkPicker: (url, knownVer) => invoke('open-visual-link-picker', url, knownVer),
  fetchSoftwareMetadata: (payload) => invoke('fetch-software-metadata', payload),
  fetchChangelog: (item) => invoke('fetch-changelog', item),

  // Einstellungen, Backup & Self-Update
  getAppInfo: () => invoke('get-app-info'),
  getSettings: () => invoke('get-settings'),
  checkArchivePath: (rawPath, index) => invoke('check-archive-path', rawPath, index),
  saveSettings: (settings) => invoke('save-settings', settings),
  saveFavorites: (favorites) => invoke('save-favorites', favorites),
  saveCatalogViewMode: (viewMode) => invoke('save-catalog-view-mode', viewMode),
  selectDir: (opts) => invoke('select-dir', opts),
  selectFile: (filters, returnAbsolute = false) => invoke('select-file', filters, returnAbsolute),
  resetPaths: (type) => invoke('reset-paths', type),
  resetLocalVersions: () => invoke('reset-local-versions'),
  createBackup: () => invoke('create-backup'),
  restoreBackup: () => invoke('restore-backup'),
  exportDiagnosticBundle: () => invoke('export-diagnostic-bundle'),
  openLogsFolder: () => invoke('open-logs-folder'),

  // App Self-Update & Admin-Sitzung
  checkAppUpdate: () => invoke('check-app-update'),
  installAppUpdate: (url, installKindOrIsPortable, opts) =>
    invoke('install-app-update', url, installKindOrIsPortable, opts),
  revealAppUpdateFile: (filePath) => invoke('reveal-app-update-file', filePath),
  launchAppUpdateFile: (filePath, quitAfterLaunch) => invoke('launch-app-update-file', filePath, quitAfterLaunch),
  quitAppForUpdate: (opts) => invoke('quit-app-for-update', opts),
  getAdminSessionStatus: () => invoke('admin-session-status'),
  startAdminSession: () => invoke('admin-session-start'),
  stopAdminSession: () => invoke('admin-session-stop'),
  onAdminSessionUpdated: (cb) => onEvent('admin-session-updated', cb),

  // Admin-Authentifizierung & Policy-Schutz
  getAuthStatus: () => invoke('auth-get-status'),
  loginAuth: (username, password) => invoke('auth-login', username, password),
  logoutAuth: () => invoke('auth-logout'),
  updateAuthConfig: (payload) => invoke('auth-update-config', payload),
  setAuthPolicyPath: (policyPath, opts) => invoke('auth-set-policy-path', policyPath, opts),
  lockAuthPolicyInHklm: (policyPath) => invoke('auth-lock-hklm', policyPath),
  unlockAuthPolicyInHklm: () => invoke('auth-unlock-hklm'),
  getAccessPolicy: () => invoke('policy-get'),
  updateAccessPolicy: (policy) => invoke('policy-update', policy),
  exportAccessPolicy: () => invoke('policy-export'),
  importAccessPolicy: () => invoke('policy-import'),
  onAuthStatusUpdated: (cb) => onEvent('auth-status-updated', cb),

  // System-Tray, Autostart & Hintergrund-Updater
  getAutostartStatus: () => invoke('autostart-get-status'),
  applyAutostart: (payload) => invoke('autostart-apply', payload),
  getBackgroundStatus: () => invoke('background-get-status'),
  runBackgroundCheckNow: () => invoke('background-check-now'),
  setAutoUpdatePaused: (paused) => invoke('background-set-auto-update-paused', paused),
  syncTrayUpdateCount: (count) => invoke('tray-sync-update-count', count),

  // Mehrsprachigkeit (i18n) & UI-Events
  getI18nState: () => invoke('i18n-get-state'),
  setLanguage: (code) => invoke('i18n-set-language', code),
  onLanguageChanged: (cb) => onEvent('language-changed', cb),
  onNavigateTab: (cb) => onEvent('navigate-tab', cb),
  onOpenSettings: (cb) => onEvent('open-settings', cb),
  onBackgroundStatusUpdated: (cb) => onEvent('background-status-updated', cb),
};

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
