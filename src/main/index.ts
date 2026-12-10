import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { hasQuitArg, hasTrayStartupArg } from '../shared/background-update-logic.ts';
import { t } from '../shared/i18n.ts';
import type { InstalledApp, MainTabId } from '../shared/ipc-contract.ts';
import { hasConfiguredArchive } from '../shared/multi-archive-logic.ts';
import { buildExportPolicyPayload, validateImportPolicyPayload } from '../shared/policy-logic.ts';
import { normalizeCatalogViewMode } from '../shared/unified-packages.ts';
import { createWindowHibernateController, DEFAULT_TRAY_HIBERNATE_GRACE_MS } from '../shared/window-hibernate-logic.ts';
import {
  checkAppUpdate,
  configureAppUpdater,
  downloadAndInstallAppUpdate,
  launchAppUpdateFile,
  quitAppForUpdate,
  revealAppUpdateFile,
} from './app-updater.ts';
import { executeArchiveCleanup, previewArchiveCleanup, setKeepAllVersions } from './archive-cleaner.ts';
import { checkArchiveTargetCollision, findExistingArchiveLink, linkPackageToArchive } from './archive-linker.ts';
import { applyWingetMatches, runWingetMatcherScan } from './archive-matcher.ts';
import {
  type AuthPublicStatus,
  checkAdminIpcAccess,
  configureAuthService,
  getAccessPolicy,
  getAuthStatus,
  initAuthService,
  lockAuthPolicyInHklm,
  loginAuth,
  logoutAuth,
  setAuthPolicyPath,
  unlockAuthPolicyInHklm,
  updateAccessPolicy,
  updateAuthConfig,
} from './auth-service.ts';
import { resolveArchiveProviders } from './auto-resolver.ts';
import { applyAutostartSettings, getAutostartStatus } from './autostart-service.ts';
import {
  configureBackgroundUpdater,
  getBackgroundUpdaterStatus,
  initBackgroundUpdater,
  reloadBackgroundUpdaterSchedule,
  runBackgroundUpdateCheck,
  setAutoUpdatePaused,
  setBackgroundUpdateCount,
  stopBackgroundUpdater,
  toggleAutoUpdatePaused,
} from './background-updater.ts';
import { batchDownloadArchiveUpdates, batchUpdatePackages } from './batch-updater.ts';
import {
  deleteBundle,
  duplicateBundle,
  exportAllBundles,
  exportBundle,
  importBundle,
  loadBundles,
  runBundleInstall,
  saveBundle,
} from './bundles-service.ts';
import {
  addIconFile,
  addMediaFiles,
  confirmItemProviderBinding,
  createBackup,
  createSoftwareEntry,
  deleteMediaFile,
  loadCatalogWithLiveStatus,
  loadCatalogWithLiveStatusAsync,
  rejectItemProviderBinding,
  resetAllPaths,
  restoreBackup,
  saveMetaJson,
  setItemPinnedProvider,
} from './catalog-service.ts';
import {
  getAppFolder,
  getConfig,
  getDataFolder,
  getInstallInfo,
  getUserDataFolder,
  inspectArchiveRootPath,
  isInsideTargetDir,
  migrateUserFileFromLegacy,
  saveConfig,
  trimConfigCaches,
} from './config.ts';
import {
  configureDevActions,
  devApplyStagedUpdates,
  devAuditFixProject,
  devAuditProject,
  devInstallPackage,
  devInstallPackagesBatch,
  devPreviewStagedUpdates,
  devRunProjectAction,
  devSearchPackages,
  devSyncProject,
  devToggleScope,
  devUninstallPackage,
  devUpdatePackage,
} from './dev-projects/dev-actions.ts';
import {
  configureDevBackupService,
  createProjectBackup,
  deleteProjectBackup,
  listProjectBackups,
  openProjectBackupsFolder,
  restoreProjectBackup,
} from './dev-projects/dev-backup-service.ts';
import {
  configureDevBundlesService,
  deleteDevBundle,
  duplicateDevBundle,
  exportDevBundle,
  importDevBundle,
  installDevBundleInProject,
  loadDevBundles,
  saveDevBundle,
} from './dev-projects/dev-bundles-service.ts';
import { configureDevCli } from './dev-projects/dev-cli.ts';
import {
  configureDevManifestService,
  devDeleteProjectScript,
  devReadProjectManifestTools,
  devRunProjectScript,
  devSavePackageOverrides,
  devSaveProjectScript,
} from './dev-projects/dev-manifest-service.ts';
import {
  addDevProject,
  configureDevProjectsService,
  getDevProject,
  listDevProjects,
  manageDevProjectTypes,
  markDevProjectScanned,
  pickDevProjectIcon,
  removeDevProject,
  updateDevProject,
} from './dev-projects/dev-projects-service.ts';
import { configureDevScanner, scanDevProject } from './dev-projects/dev-scanner.ts';
import { exportDiagnosticBundle, openLogsFolder } from './diagnostics.ts';
import {
  configureElevatedHelper,
  getAdminSessionStatus,
  isAdminSessionActive,
  isProcessElevated,
  resolveDefaultWorkerPath,
  startAdminSession,
  stopAdminSession,
} from './elevated-helper.ts';
import {
  applyFolderOnboarding,
  configureFolderOnboardingService,
  prepareFolderOnboarding,
} from './folder-onboarding-service.ts';
import { configureI18nService, getI18nState, initI18nService, setLanguage } from './i18n-service.ts';
import {
  addIgnoredUpdate,
  clearIgnoredUpdates,
  exportIgnoredUpdates,
  importIgnoredUpdates,
  loadIgnoredUpdates,
  removeIgnoredUpdate,
  setIgnoredUpdateScope,
} from './ignore-service.ts';
import { loadInstalledSnapshotAsync, saveInstalledSnapshotAsync } from './installed-snapshot.ts';
import { detectInstallerFile } from './installer-detector.ts';
import {
  broadcastIpcEvent,
  createTypedIpcListenerRegistrar,
  createTypedIpcRegistrar,
  sendIpcEvent,
} from './ipc-typed.ts';
import { cancelJob, confirmJobInstallerFinished, createJob, dismissJob, getJobsSnapshot, onJobsIdle } from './jobs.ts';
import { appLog, flushAppLogsSync } from './logger.ts';
import { registerMediaScheme, setupMediaProtocolHandler } from './media-protocol.ts';
import { clearPeVersionCache } from './pe-version-refiner.ts';
import { installProviderManager, uninstallProviderManager } from './providers/manager-bootstrap.ts';
import { installLocalMsi, readMsiFileMetadata } from './providers/msi-provider.ts';
import { useNvmVersion } from './providers/nvm-provider.ts';
import {
  addProviderSource,
  checkAllProvidersAvailability,
  checkProviderAvailability,
  clearProviderCache,
  getEnabledProviders,
  getProvider,
  getProviderCacheStats,
  initDefaultProviders,
  installPackage,
  listPackageVersions,
  listProviderSources,
  listProvidersInfo,
  listUpgradesAcrossProviders,
  removeProviderSource,
  searchAcrossProviders,
  setProviderEnabled,
  showPackage,
  uninstallPackage,
} from './providers/registry.ts';
import { runArchiveScan, scanSingleFolder } from './scanner-bridge.ts';
import {
  destroyTrayService,
  initTrayService,
  isTrayActive,
  loadAppWindowIcon,
  resolveAppIconPath,
  updateTrayState,
} from './tray-service.ts';
import {
  cancelAllQueue,
  cancelQueueItem,
  confirmQueueInstallerFinished,
  enqueueUpdates,
  getQueueState,
  onQueueIdle,
  reorderQueue,
} from './update-queue.ts';
import {
  checkAllWebVersions,
  checkSingleWebSource,
  downloadWebUpdate,
  fetchChangelog,
  fetchSoftwareMetadata,
  openVisualLinkPicker,
  openVisualScraper,
  searchWinget,
} from './web-updater.ts';
import {
  clearIconCache,
  extractCachedAppIcon,
  extractExeIcon,
  getIconCacheStats,
  releaseIdleMemoryCaches,
} from './windows-icon-extractor.ts';
import { executeAndVerifyInstaller, recordInnoInfFile, uninstallSoftware } from './windows-installer-runner.ts';
import {
  autoDetectAllMissingPaths,
  autoDetectPath,
  checkOnlineProviderUpgrades,
  getInstalledApps,
  scanInstalledSoftware,
  scanLocalVersions,
} from './windows-registry-scanner.ts';

function getErrorMessage(err: unknown, fallback = 'Unbekannter Fehler'): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

// SMB/NAS-Kompatibilitaets-Flags
app.setPath('userData', path.join(app.getPath('temp'), 'SoftwareKatalog_Data'));
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine.appendSwitch('disable-dawn-features', 'use_dxc');
app.commandLine.appendSwitch('disable-features', 'DawnGraphiteCache');
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-direct-composition');

// Muss VOR app.whenReady() registriert werden
registerMediaScheme();

const APP_USER_MODEL_ID = app.isPackaged
  ? 'io.github.raptorxilef.softwarekatalogapp'
  : 'io.github.raptorxilef.softwarekatalogapp.dev';

const startedInTray = hasTrayStartupArg(process.argv);
const startedWithQuitArg = hasQuitArg(process.argv);
let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
let isHibernatingDestroy = false;
let isHidingToTray = false;
let postDestroyMetricsTimer: ReturnType<typeof setTimeout> | null = null;
let pendingNavTab: MainTabId | null = null;
let pendingOpenSettings = false;

const MAIN_TABS = new Set<MainTabId>(['updates', 'installed', 'archive', 'discover', 'bundles', 'dev']);

function toMainTabId(tab: string | null | undefined): MainTabId | null {
  if (!tab) return null;
  return MAIN_TABS.has(tab as MainTabId) ? (tab as MainTabId) : null;
}

function clearPostDestroyMetricsTimer(): void {
  if (postDestroyMetricsTimer) {
    clearTimeout(postDestroyMetricsTimer);
    postDestroyMetricsTimer = null;
  }
}

function collectAppMetricsSummary(): {
  processCount: number;
  rendererCount: number;
  totalWorkingSetMb: number;
  processTypes: string[];
} {
  try {
    const metrics = app.getAppMetrics();
    let rendererCount = 0;
    let totalWorkingSetKb = 0;
    const processTypes: string[] = [];
    for (const m of metrics) {
      const typeStr = String(m.type || 'Unknown');
      processTypes.push(typeStr);
      if (typeStr === 'Tab') rendererCount += 1;
      totalWorkingSetKb += Number(m.memory?.workingSetSize || 0);
    }
    return {
      processCount: metrics.length,
      rendererCount,
      totalWorkingSetMb: Math.round((totalWorkingSetKb / 1024) * 10) / 10,
      processTypes,
    };
  } catch {
    return { processCount: 0, rendererCount: 0, totalWorkingSetMb: 0, processTypes: [] };
  }
}

const windowHibernate = createWindowHibernateController({
  graceMs: DEFAULT_TRAY_HIBERNATE_GRACE_MS,
  getGraceMs: () => {
    const raw = Number(getConfig().trayHibernateDelayMs);
    if (Number.isFinite(raw) && raw >= 5_000) {
      return Math.min(Math.trunc(raw), 3_600_000);
    }
    return DEFAULT_TRAY_HIBERNATE_GRACE_MS;
  },
  getBlockReason: () => {
    if (isQuitting) return { reason: 'app-quitting', retryable: false };
    if (!isTrayActive()) return { reason: 'tray-inactive', retryable: false };
    if (!mainWindow || mainWindow.isDestroyed()) return { reason: 'window-already-destroyed', retryable: false };
    if (mainWindow.isVisible()) return { reason: 'window-visible', retryable: false };
    const runningJobs = getJobsSnapshot().filter((j) => j.status === 'running');
    if (runningJobs.length > 0) {
      const jobTypes = runningJobs.map((j) => j.type || j.id).join(',');
      return { reason: `running-job:${jobTypes}`, retryable: true };
    }
    const queueState = getQueueState();
    if (queueState?.isRunning) return { reason: 'update-queue-running', retryable: true };
    return null;
  },
  onArmed: ({ reason, delayMs, retry }) => {
    appLog.info(
      'tray-hibernate:armed',
      `Tray-Hibernate geplant in ${Math.round(delayMs / 1000)}s (${reason}${retry ? ', retry' : ''})`,
      { meta: { reason, delayMs, retry } }
    );
  },
  onCanceled: ({ reason }) => {
    clearPostDestroyMetricsTimer();
    appLog.info('tray-hibernate:canceled', `Tray-Hibernate abgebrochen (${reason})`, { meta: { reason } });
  },
  onBlocked: ({ reason, blockReason, retryable, retryInMs }) => {
    appLog.info('tray-hibernate:blocked', `Tray-Hibernate blockiert: ${blockReason}`, {
      meta: { reason, blockReason, retryable, retryInMs },
    });
  },
  onHibernate: ({ reason }) => {
    clearPostDestroyMetricsTimer();
    const winToDestroy = mainWindow;
    if (winToDestroy && !winToDestroy.isDestroyed()) {
      try {
        const isMax = winToDestroy.isMaximized();
        const isMin = winToDestroy.isMinimized();
        const b = isMax || isMin ? winToDestroy.getNormalBounds() : winToDestroy.getBounds();
        windowHibernate.captureWindowBounds(b, isMax);
      } catch {
        // Ignorieren
      }
      isHibernatingDestroy = true;
      mainWindow = null;
      try {
        winToDestroy.removeAllListeners('close');
        winToDestroy.destroy();
      } finally {
        isHibernatingDestroy = false;
      }
    } else {
      mainWindow = null;
    }
    releaseIdleMemoryCaches();
    clearPeVersionCache();
    trimConfigCaches();
    const metricsNow = collectAppMetricsSummary();
    appLog.info(
      'tray-hibernate:destroyed',
      `BrowserWindow im Tray-Leerlauf zerstoert (${reason}) - Prozesse: ${metricsNow.processCount} (Renderer: ${metricsNow.rendererCount}, RAM: ${metricsNow.totalWorkingSetMb} MB)`,
      {
        meta: {
          reason,
          windowCount: BrowserWindow.getAllWindows().length,
          ...metricsNow,
        },
      }
    );
    if (metricsNow.rendererCount > 0) {
      postDestroyMetricsTimer = setTimeout(() => {
        postDestroyMetricsTimer = null;
        if (!windowHibernate.getSnapshot().hibernated || isQuitting) return;
        const settled = collectAppMetricsSummary();
        appLog.info(
          'tray-hibernate:destroyed',
          `Renderer-Beendigung verifiziert (${reason}) - Prozesse: ${settled.processCount} (Renderer: ${settled.rendererCount}, RAM: ${settled.totalWorkingSetMb} MB)`,
          {
            meta: {
              reason,
              phase: 'post-reap',
              windowCount: BrowserWindow.getAllWindows().length,
              ...settled,
            },
          }
        );
      }, 2000);
      postDestroyMetricsTimer.unref?.();
    }
  },
});

onJobsIdle(() => {
  windowHibernate.notifyActivityIdle();
});

onQueueIdle(() => {
  windowHibernate.notifyActivityIdle();
});

function isSettingsLockedByAuth(authStatus: AuthPublicStatus | null | undefined): boolean {
  return Boolean(authStatus?.enabled && !authStatus?.isAuthenticated);
}

function applyWindowTaskbarIcon(
  win: BrowserWindow | null,
  windowIcon: Electron.NativeImage | null,
  iconPath: string
): void {
  if (!win || win.isDestroyed()) return;
  if (windowIcon && !windowIcon.isEmpty()) {
    win.setIcon(windowIcon);
  }
  if (process.platform === 'win32') {
    const effectiveIconPath = app.isPackaged ? process.execPath : iconPath;
    if (!effectiveIconPath) return;
    try {
      win.setAppDetails({
        appId: APP_USER_MODEL_ID,
        appIconPath: effectiveIconPath,
        appIconIndex: 0,
        ...(app.isPackaged
          ? {
              relaunchCommand: `"${process.execPath}"`,
              relaunchDisplayName: 'Software Katalog',
            }
          : {}),
      });
    } catch {
      // Ignorieren, falls Windows-Shell-Properties nicht verfuegbar sind
    }
  }
}

function createWindow({ showOnReady = true }: { showOnReady?: boolean } = {}): void {
  const iconPath = resolveAppIconPath();
  const windowIcon = loadAppWindowIcon(iconPath);
  const { bounds: savedBounds, isMaximized: savedMaximized } = windowHibernate.getSavedBounds();

  const windowOptions: Electron.BrowserWindowConstructorOptions = {
    title: t('app.title'),
    width: savedBounds?.width ?? 1280,
    height: savedBounds?.height ?? 860,
    ...(savedBounds ? { x: savedBounds.x, y: savedBounds.y } : {}),
    minWidth: 900,
    minHeight: 640,
    show: false,
    backgroundColor: '#1e1e2e',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };

  if (windowIcon && !windowIcon.isEmpty()) {
    windowOptions.icon = windowIcon;
  } else if (iconPath) {
    windowOptions.icon = iconPath;
  }

  mainWindow = new BrowserWindow(windowOptions);
  applyWindowTaskbarIcon(mainWindow, windowIcon, iconPath);

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  mainWindow.once('ready-to-show', () => {
    if (showOnReady && mainWindow && !mainWindow.isDestroyed()) {
      applyWindowTaskbarIcon(mainWindow, windowIcon, iconPath);
      if (savedMaximized) {
        mainWindow.maximize();
      }
      mainWindow.show();
      windowHibernate.markWindowShown();
    }
  });

  mainWindow.on('show', () => {
    windowHibernate.markWindowShown('window-show');
  });

  mainWindow.on('focus', () => {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
      windowHibernate.markWindowShown('window-focus');
    }
  });

  mainWindow.on('hide', () => {
    if (isQuitting || isHibernatingDestroy || isHidingToTray || !isTrayActive()) return;
    if (!windowHibernate.getSnapshot().hibernatePending) {
      windowHibernate.scheduleHibernate({ reason: 'window-hide' });
    }
  });

  mainWindow.on('close', (event) => {
    if (isQuitting || isHibernatingDestroy) return;
    if (isTrayActive() && getConfig().minimizeToTrayOnClose !== false) {
      event.preventDefault();
      if (mainWindow && !mainWindow.isDestroyed()) {
        const isMax = mainWindow.isMaximized();
        const isMin = mainWindow.isMinimized();
        const b = isMax || isMin ? mainWindow.getNormalBounds() : mainWindow.getBounds();
        windowHibernate.captureWindowBounds(b, isMax);
        isHidingToTray = true;
        try {
          mainWindow.hide();
        } finally {
          isHidingToTray = false;
        }
        windowHibernate.scheduleHibernate({ reason: 'close-to-tray' });
      }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function showMainWindow({
  targetTab = null,
  openSettings = false,
}: {
  targetTab?: MainTabId | null;
  openSettings?: boolean;
} = {}): void {
  windowHibernate.markWindowShown();
  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingNavTab = targetTab || toMainTabId(windowHibernate.getLastActiveTab()) || null;
    pendingOpenSettings = Boolean(openSettings);
    createWindow({ showOnReady: true });
    if (mainWindow) {
      const targetWin = mainWindow;
      targetWin.webContents.once('did-finish-load', () => {
        if (targetWin.isDestroyed()) return;
        sendIpcEvent(targetWin, 'jobs-updated', getJobsSnapshot());
        sendIpcEvent(targetWin, 'queue-updated', getQueueState());
        sendIpcEvent(targetWin, 'background-status-updated', getBackgroundUpdaterStatus());
        if (pendingNavTab) {
          sendIpcEvent(targetWin, 'navigate-tab', pendingNavTab);
          pendingNavTab = null;
        }
        if (pendingOpenSettings) {
          sendIpcEvent(targetWin, 'open-settings', 'general');
          pendingOpenSettings = false;
        }
      });
    }
    return;
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  mainWindow.focus();
  if (targetTab) {
    sendIpcEvent(mainWindow, 'navigate-tab', targetTab);
  }
  if (openSettings) {
    sendIpcEvent(mainWindow, 'open-settings', 'general');
  }
}

function quitApp(): void {
  isQuitting = true;
  clearPostDestroyMetricsTimer();
  windowHibernate.dispose();
  stopBackgroundUpdater();
  destroyTrayService();
  flushAppLogsSync();
  app.quit();
}

const handleIpc = createTypedIpcRegistrar(ipcMain, {
  checkAccess: checkAdminIpcAccess,
  getDefaultAuthError: () => t('dialogs.authRequiredError'),
});

const onIpc = createTypedIpcListenerRegistrar(ipcMain);

function registerBundleIpcHandlers(): void {
  // Paketbuendel (zentral in data/bundles.json)
  handleIpc('bundles-load', () => loadBundles());
  handleIpc('bundles-save', (_e, bundle) => saveBundle(bundle));
  handleIpc('bundles-delete', (_e, bundleId) => deleteBundle(bundleId));
  handleIpc('bundles-duplicate', (_e, bundleId) => duplicateBundle(bundleId));
  handleIpc('bundles-export', (_e, bundleId) => exportBundle(bundleId));
  handleIpc('bundles-export-all', () => exportAllBundles());
  handleIpc('bundles-import', () => importBundle());
  handleIpc('bundles-run-install', (_e, bundleId, selectedItemIds, opts) =>
    runBundleInstall(bundleId, selectedItemIds ?? null, opts || {})
  );
}

function registerDevProjectsIpcHandlers(): void {
  // DEV-Projekte (nutzerspezifisch in %APPDATA%\SoftwareKatalog\dev-projects.json)
  handleIpc('dev-projects-list', () => listDevProjects());
  handleIpc('dev-projects-add', (_e, payload) => addDevProject(payload || {}));
  handleIpc('dev-projects-update', (_e, projectId, patch) => updateDevProject(projectId, patch || {}));
  handleIpc('dev-projects-remove', (_e, projectId) => removeDevProject(projectId));
  handleIpc('dev-projects-manage-types', (_e, payload) => manageDevProjectTypes(payload));
  handleIpc('dev-projects-pick-icon', (_e, opts) => pickDevProjectIcon(opts || {}));
  handleIpc('dev-projects-scan', (_e, projectId, opts) => scanDevProject(projectId, opts || {}));
  handleIpc('dev-projects-install-package', (_e, projectId, payload, opts) =>
    devInstallPackage(projectId, payload || {}, opts || {})
  );
  handleIpc('dev-projects-update-package', (_e, projectId, payload, opts) =>
    devUpdatePackage(projectId, payload || {}, opts || {})
  );
  handleIpc('dev-projects-uninstall-package', (_e, projectId, payload, opts) =>
    devUninstallPackage(projectId, payload || {}, opts || {})
  );
  handleIpc('dev-projects-toggle-scope', (_e, projectId, payload, opts) =>
    devToggleScope(projectId, payload || {}, opts || {})
  );
  handleIpc('dev-projects-sync', (_e, projectId, manager, opts) => devSyncProject(projectId, manager, opts || {}));
  handleIpc('dev-projects-run-action', (_e, projectId, payload, opts) =>
    devRunProjectAction(projectId, payload || {}, opts || {})
  );
  handleIpc('dev-projects-search-packages', (_e, manager, query, opts) =>
    devSearchPackages(manager, query, opts || {})
  );
  handleIpc('dev-projects-audit', (_e, projectId, opts) => devAuditProject(projectId, opts || {}));
  handleIpc('dev-projects-audit-fix', (_e, projectId, payload, opts) =>
    devAuditFixProject(projectId, payload || {}, opts || {})
  );
  handleIpc('dev-backups-list', (_e, projectId) => listProjectBackups(projectId));
  handleIpc('dev-backups-create', (_e, projectId, payload) => createProjectBackup(projectId, payload || {}));
  handleIpc('dev-backups-restore', (_e, projectId, snapshotId, opts) =>
    restoreProjectBackup(projectId, snapshotId, opts || {})
  );
  handleIpc('dev-backups-delete', (_e, projectId, snapshotId) => deleteProjectBackup(projectId, snapshotId));
  handleIpc('dev-backups-open-folder', (_e, projectId) => openProjectBackupsFolder(projectId));
  handleIpc('dev-updates-preview', (_e, projectId, payload, opts) =>
    devPreviewStagedUpdates(projectId, payload || {}, opts || {})
  );
  handleIpc('dev-updates-apply', (_e, projectId, payload, opts) =>
    devApplyStagedUpdates(projectId, payload || {}, opts || {})
  );
  handleIpc('dev-manifest-read', (_e, projectId) => devReadProjectManifestTools(projectId));
  handleIpc('dev-manifest-save-script', (_e, projectId, payload) => devSaveProjectScript(projectId, payload || {}));
  handleIpc('dev-manifest-delete-script', (_e, projectId, payload) => devDeleteProjectScript(projectId, payload || {}));
  handleIpc('dev-manifest-run-script', (_e, projectId, payload, opts) =>
    devRunProjectScript(projectId, payload || {}, opts || {})
  );
  handleIpc('dev-manifest-save-overrides', (_e, projectId, payload) =>
    devSavePackageOverrides(projectId, payload || {})
  );

  // Dev-Buendel (nutzerspezifisch in %APPDATA%\SoftwareKatalog\dev-bundles.json)
  handleIpc('dev-bundles-load', () => loadDevBundles());
  handleIpc('dev-bundles-save', (_e, bundle) => saveDevBundle(bundle));
  handleIpc('dev-bundles-delete', (_e, bundleId) => deleteDevBundle(bundleId));
  handleIpc('dev-bundles-duplicate', (_e, bundleId) => duplicateDevBundle(bundleId));
  handleIpc('dev-bundles-export', (_e, bundleId) => exportDevBundle(bundleId));
  handleIpc('dev-bundles-import', () => importDevBundle());
  handleIpc('dev-bundles-install', (_e, projectId, bundleId, selectedPackageNames, opts) =>
    installDevBundleInProject(projectId, bundleId, selectedPackageNames, opts || {})
  );
}

function resolvePreferredArchiveDialogPath(): string | undefined {
  const cfg = getConfig();
  const candidates = [...(Array.isArray(cfg.absArchivePaths) ? cfg.absArchivePaths : []), cfg.absTargetPath].filter(
    Boolean
  );

  for (const dir of candidates) {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return dir;
      }
    } catch {
      // Nicht erreichbare Quelle ueberspringen
    }
  }
  return undefined;
}

function showOpenDialogAnchored(options: Electron.OpenDialogOptions): Promise<Electron.OpenDialogReturnValue> {
  return mainWindow && !mainWindow.isDestroyed()
    ? dialog.showOpenDialog(mainWindow, options)
    : dialog.showOpenDialog(options);
}

let ipcRegistered = false;

function registerIpcHandlers(): void {
  if (!ipcRegistered) {
    ipcRegistered = true;

    // Navigation & System
    onIpc('open-path', async (_e, folderPath) => {
      const err = await shell.openPath(folderPath);
      if (err) console.error(`Fehler beim Öffnen: ${folderPath}`, err);
    });

    onIpc('open-url', (_e, url) => {
      try {
        const parsed = new URL(url);
        if (['http:', 'https:'].includes(parsed.protocol)) {
          void shell.openExternal(url);
        }
      } catch {
        console.warn('Ungültige URL blockiert:', url);
      }
    });

    onIpc('ui-active-tab-changed', (_e, tab) => {
      windowHibernate.setLastActiveTab(tab);
    });
  }

  // Jobs
  handleIpc('get-jobs', () => getJobsSnapshot());
  handleIpc('cancel-job', (_e, jobId) => cancelJob(jobId));
  handleIpc('dismiss-job', (_e, jobId) => dismissJob(jobId));
  handleIpc('confirm-job-installer-finished', (_e, jobId) => confirmJobInstallerFinished(jobId));

  // Update-Warteschlange (streng sequentiell)
  handleIpc('queue-enqueue', (_e, items, opts) => enqueueUpdates(items, opts || {}));
  handleIpc('queue-reorder', (_e, fromIndex, toIndex) => reorderQueue(fromIndex, toIndex));
  handleIpc('queue-cancel-item', (_e, queueId) => cancelQueueItem(queueId));
  handleIpc('queue-cancel-all', () => cancelAllQueue());
  handleIpc('queue-confirm-installer-finished', (_e, queueId) => confirmQueueInstallerFinished(queueId));
  handleIpc('queue-get-state', () => getQueueState());

  // Ignorierliste fuer Updates (Persoenlich in %APPDATA% + Global/Admin in data/)
  handleIpc('ignore-load', () => loadIgnoredUpdates());
  handleIpc('ignore-add', (_e, entry) => addIgnoredUpdate(entry));
  handleIpc('ignore-remove', (_e, entryId, opts) => removeIgnoredUpdate(entryId, opts || {}));
  handleIpc('ignore-set-scope', (_e, entryId, scope) => setIgnoredUpdateScope(entryId, scope));
  handleIpc('ignore-clear', (_e, opts) => clearIgnoredUpdates(opts || {}));
  handleIpc('ignore-export', (_e, opts) => exportIgnoredUpdates(opts || {}));
  handleIpc('ignore-import', (_e, opts) => importIgnoredUpdates(opts || {}));

  // Katalog & Scans
  handleIpc('load-catalog', () => loadCatalogWithLiveStatusAsync());
  handleIpc('run-scan', (_e, mode) => runArchiveScan(mode));
  handleIpc('scan-single', (_e, folderPath) => scanSingleFolder(folderPath));
  handleIpc('save-meta-json', (_e, targetPath, data) => saveMetaJson(targetPath, data));

  handleIpc('add-software', async () => {
    if (!hasConfiguredArchive(getConfig())) {
      return { success: false, error: t('toasts.noArchiveConfigured') };
    }
    const defaultPath = resolvePreferredArchiveDialogPath();
    const { canceled, filePaths } = await showOpenDialogAnchored({
      title: t('dialogs.addSoftwareTitle'),
      ...(defaultPath ? { defaultPath } : {}),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (canceled || filePaths.length === 0) return { success: false, canceled: true };
    return createSoftwareEntry(filePaths[0]);
  });
  handleIpc('add-software-from-path', (_e, targetDir) => createSoftwareEntry(targetDir));
  handleIpc('folder-onboarding-prepare', (_e, payload) => prepareFolderOnboarding(payload));
  handleIpc('folder-onboarding-apply', (_e, payload) => applyFolderOnboarding(payload));

  // Medien
  handleIpc('add-media', (_e, targetPath, filePaths) => addMediaFiles(targetPath, filePaths));
  handleIpc('add-icon', (_e, targetPath, filePath) => addIconFile(targetPath, filePath));
  handleIpc('delete-media', (_e, targetPath, mediaPath) => deleteMediaFile(targetPath, mediaPath));
  handleIpc('extract-exe-icon', (_e, exePath, targetDir) => extractExeIcon(exePath, targetDir));

  // Lokale PC-Tools & Installation
  handleIpc('scan-local-versions', (_e, opts) => scanLocalVersions(opts || {}));
  handleIpc('scan-installed-software', async (_e, opts) => {
    const res = await scanInstalledSoftware(opts || {});
    if (res?.success && Array.isArray(res.programs)) {
      await saveInstalledSnapshotAsync(res.programs as InstalledApp[], res.scannedAt);
    }
    return res;
  });
  handleIpc('check-online-provider-upgrades', async (_e, opts) => {
    const res = await checkOnlineProviderUpgrades(opts || {});
    if (res?.success && Array.isArray(res.programs)) {
      await saveInstalledSnapshotAsync(res.programs as InstalledApp[], res.scannedAt);
    }
    return res;
  });
  handleIpc('load-installed-snapshot', () => loadInstalledSnapshotAsync());
  handleIpc('extract-cached-app-icon', (_e, payload) => extractCachedAppIcon(payload || { id: '' }));
  handleIpc('icon-cache-stats', () => getIconCacheStats());
  handleIpc('icon-cache-clear', () => clearIconCache());
  handleIpc('uninstall-software', (_e, payload) => uninstallSoftware(payload || {}));
  handleIpc('auto-detect-path', (_e, names) => autoDetectPath(names));
  handleIpc('auto-detect-all', () => autoDetectAllMissingPaths(loadCatalogWithLiveStatus()));
  handleIpc('get-installed-apps', () => getInstalledApps());
  handleIpc('detect-installer', (_e, payload) =>
    detectInstallerFile(typeof payload?.filePath === 'string' ? payload.filePath : undefined, payload || {})
  );
  handleIpc('record-inno-inf', (_e, payload) => recordInnoInfFile(payload || {}));
  handleIpc('execute-installer', (_e, payload) => executeAndVerifyInstaller(payload));

  // Paket-Provider (Registry, Suche, Details, Updates, Install/Uninstall)
  handleIpc('providers-list', () => listProvidersInfo());
  handleIpc('providers-set-enabled', (_e, id, enabled) => setProviderEnabled(id, Boolean(enabled)));
  handleIpc('providers-check-availability', (_e, id) => checkProviderAvailability(id));
  handleIpc('providers-check-all-availability', () => checkAllProvidersAvailability());
  handleIpc('providers-install-manager', (_e, providerId) => installProviderManager(providerId));
  handleIpc('providers-uninstall-manager', (_e, providerId) => uninstallProviderManager(providerId));
  handleIpc('providers-search', (_e, query, opts) => searchAcrossProviders(query, opts || {}));
  handleIpc('providers-show', (_e, providerId, packageId, opts) => showPackage(providerId, packageId, opts || {}));
  handleIpc('providers-list-versions', (_e, providerId, packageId, opts) =>
    listPackageVersions(providerId, packageId, opts || {})
  );
  handleIpc('providers-list-upgrades', (_e, opts) => listUpgradesAcrossProviders(opts || {}));
  handleIpc('providers-install', (_e, providerId, packageId, opts) =>
    installPackage(providerId, packageId, opts || {})
  );
  handleIpc('providers-uninstall', (_e, providerId, packageId, opts) =>
    uninstallPackage(providerId, packageId, opts || {})
  );
  handleIpc('providers-list-sources', (_e, providerId) => listProviderSources(providerId));
  handleIpc('providers-add-source', (_e, providerId, sourceSpec) => addProviderSource(providerId, sourceSpec || {}));
  handleIpc('providers-remove-source', (_e, providerId, sourceName) => removeProviderSource(providerId, sourceName));
  handleIpc('providers-cache-stats', () => getProviderCacheStats());
  handleIpc('providers-cache-clear', () => clearProviderCache());
  handleIpc('msi-inspect-file', (_e, filePath) => readMsiFileMetadata(filePath));
  handleIpc('msi-install-local', (_e, payload) => installLocalMsi(payload || {}));
  handleIpc('nvm-use-version', (_e, version) => useNvmVersion(version));

  // Archiv-Linker (Aufnehmen & Verknuepfen generischer Pakete im Archiv)
  handleIpc('archive-check-collision', (_e, targetDir) => checkArchiveTargetCollision(targetDir));
  handleIpc('archive-find-link', (_e, packageManager, packageId) => findExistingArchiveLink(packageManager, packageId));
  handleIpc('archive-link-package', (_e, payload) => linkPackageToArchive(payload || {}));

  // Schritt D Power-Werkzeuge (Winget-Matcher, Massenaktionen, Manueller Archiv-Aufraeumer)
  handleIpc('winget-matcher-scan', (_e, opts) => runWingetMatcherScan(opts || {}));
  handleIpc('winget-matcher-apply', (_e, assignments) => applyWingetMatches(assignments || []));
  handleIpc('batch-download-archive-updates', (_e, itemIds) => batchDownloadArchiveUpdates(itemIds ?? null));
  handleIpc('batch-update-packages', (_e, tasks, opts) => batchUpdatePackages(tasks || [], opts || {}));
  handleIpc('archive-cleanup-preview', (_e, opts) => previewArchiveCleanup(opts || {}));
  handleIpc('archive-cleanup-set-keep', (_e, itemPath, keepAllVersions) =>
    setKeepAllVersions(itemPath, keepAllVersions)
  );
  handleIpc('archive-cleanup-execute', (_e, opts) => executeArchiveCleanup(opts || {}));

  registerBundleIpcHandlers();
  registerDevProjectsIpcHandlers();

  handleIpc('copy-files-to-pc', async (_e, sourceFiles) => {
    const { canceled, filePaths } = await showOpenDialogAnchored({
      title: t('dialogs.copyFilesTitle'),
      properties: ['openDirectory'],
    });
    if (canceled || filePaths.length === 0) return { success: false, canceled: true };
    try {
      for (const src of sourceFiles) {
        await fs.promises.copyFile(src, path.join(filePaths[0], path.basename(src)));
      }
      return { success: true, dest: filePaths[0] };
    } catch (error: unknown) {
      return { success: false, error: getErrorMessage(error) };
    }
  });

  // Online-Updates (GitHub, Winget, Web-Scraper, Downloads)
  handleIpc('check-web-versions', (_e, opts) => checkAllWebVersions(opts || {}));
  handleIpc('resolve-archive-providers', (_e, opts) => resolveArchiveProviders(opts || {}));
  handleIpc('set-pinned-provider', (_e, itemId, providerId) => setItemPinnedProvider(itemId, providerId));
  handleIpc('confirm-provider-binding', (_e, itemId, providerId, packageId) =>
    confirmItemProviderBinding(itemId, providerId, packageId)
  );
  handleIpc('reject-provider-binding', (_e, itemId, providerId, packageId) =>
    rejectItemProviderBinding(itemId, providerId, packageId)
  );
  handleIpc('check-single-web', (_e, payload) => checkSingleWebSource(payload));
  handleIpc('search-winget', (_e, query, opts) => searchWinget(query, opts || {}));
  handleIpc('download-web-update', (_e, item, opts) => downloadWebUpdate(item, opts));
  handleIpc('open-visual-scraper', (_e, url) => openVisualScraper(url));
  handleIpc('open-visual-link-picker', (_e, url, knownVer) => openVisualLinkPicker(url, knownVer));

  handleIpc('fetch-software-metadata', (_e, payload) => fetchSoftwareMetadata(payload));
  handleIpc('fetch-changelog', (_e, item) => fetchChangelog(item));

  // Einstellungen, Backup & Reset
  handleIpc('get-app-info', () => {
    const installInfo = getInstallInfo();
    return {
      version: app.getVersion(),
      installKind: installInfo.installKind,
      arch: installInfo.arch,
      isAllUsersInstall: installInfo.isAllUsersInstall,
      isPackaged: installInfo.isPackaged,
      dataDir: getDataFolder(),
    };
  });
  handleIpc('get-settings', () => getConfig());
  handleIpc('check-archive-path', (_e, rawPath, index = 0) => inspectArchiveRootPath(rawPath, index));
  handleIpc('save-settings', (_e, settings) => {
    try {
      const prevLanguage = getConfig().language;
      saveConfig(settings as Record<string, unknown>);
      const nextLanguage = getConfig().language;
      if (settings?.language !== undefined) {
        const currentI18n = getI18nState();
        if (nextLanguage !== prevLanguage || currentI18n.configuredLanguage !== nextLanguage) {
          setLanguage(nextLanguage);
        }
      }
      reloadBackgroundUpdaterSchedule();
      const bgStatus = getBackgroundUpdaterStatus();
      updateTrayState({
        updateCount: bgStatus.availableUpdateCount,
        isChecking: bgStatus.isChecking,
        autoUpdateEnabled: bgStatus.autoUpdateEnabled,
        autoUpdatePaused: bgStatus.autoUpdatePaused,
        isElevated: bgStatus.isElevated,
      });
      return { success: true };
    } catch (e: unknown) {
      return { success: false, error: getErrorMessage(e) };
    }
  });

  // Mehrsprachigkeit (i18n)
  handleIpc('i18n-get-state', () => getI18nState({ reload: true }));
  handleIpc('i18n-set-language', (_e, code) => setLanguage(code));

  // Autostart & Hintergrund-Updater
  handleIpc('autostart-get-status', () => getAutostartStatus());
  handleIpc('tray-sync-update-count', (_e, count) => {
    const status = setBackgroundUpdateCount(count);
    windowHibernate.setLastTrayUpdateCount(status.availableUpdateCount);
    updateTrayState({ updateCount: status.availableUpdateCount });
    return { success: true, updateCount: status.availableUpdateCount };
  });
  handleIpc('autostart-apply', (_e, payload) => applyAutostartSettings(payload || {}));
  handleIpc('background-get-status', () => getBackgroundUpdaterStatus());
  handleIpc('background-check-now', () => runBackgroundUpdateCheck({ manual: true }));
  handleIpc('background-set-auto-update-paused', (_e, paused) => setAutoUpdatePaused(Boolean(paused)));
  handleIpc('save-favorites', (_e, favorites) => {
    try {
      const cleanFavorites = Array.isArray(favorites)
        ? [...new Set(favorites.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()))]
        : [];
      saveConfig({ favorites: cleanFavorites });
      return { success: true, favorites: cleanFavorites };
    } catch (e: unknown) {
      return { success: false, error: getErrorMessage(e) };
    }
  });
  handleIpc('save-catalog-view-mode', (_e, viewMode) => {
    try {
      const cleanMode = normalizeCatalogViewMode(viewMode);
      saveConfig({ catalogViewMode: cleanMode });
      return { success: true, catalogViewMode: cleanMode };
    } catch (e: unknown) {
      return { success: false, error: getErrorMessage(e) };
    }
  });
  handleIpc('select-dir', async (_e, opts = {}) => {
    let defaultPath: string | undefined;
    if (typeof opts?.defaultPath === 'string' && opts.defaultPath.trim()) {
      try {
        if (fs.existsSync(opts.defaultPath) && fs.statSync(opts.defaultPath).isDirectory()) {
          defaultPath = opts.defaultPath;
        }
      } catch {
        // Ignorieren
      }
    }
    if (!defaultPath && opts?.defaultToArchive) {
      defaultPath = resolvePreferredArchiveDialogPath();
    }
    const { canceled, filePaths } = await showOpenDialogAnchored({
      title: opts?.title || t('dialogs.selectDirTitle'),
      ...(defaultPath ? { defaultPath } : {}),
      properties: ['openDirectory', 'createDirectory'],
    });
    return canceled ? null : filePaths[0];
  });
  handleIpc('select-file', async (_e, filters, returnAbsolute = false) => {
    let validFilters: Electron.FileFilter[] | undefined;
    if (Array.isArray(filters)) {
      const checked: Electron.FileFilter[] = [];
      for (const f of filters) {
        if (
          f !== null &&
          typeof f === 'object' &&
          'name' in f &&
          typeof f.name === 'string' &&
          'extensions' in f &&
          Array.isArray(f.extensions)
        ) {
          checked.push({
            name: f.name,
            extensions: f.extensions.filter((ext): ext is string => typeof ext === 'string'),
          });
        }
      }
      validFilters = checked;
    }
    const { canceled, filePaths } = await showOpenDialogAnchored({
      title: t('dialogs.selectFileTitle'),
      properties: ['openFile'],
      filters: validFilters,
    });
    if (canceled || filePaths.length === 0) return null;
    return returnAbsolute ? filePaths[0] : path.relative(getAppFolder(), filePaths[0]);
  });

  handleIpc('reset-paths', (_e, type) => resetAllPaths(type));
  handleIpc('reset-local-versions', () => {
    saveConfig({ installedVersions: {}, verifiedUpdateVersions: {} });
    return { success: true };
  });
  handleIpc('create-backup', () => createBackup());
  handleIpc('restore-backup', () => restoreBackup());
  handleIpc('export-diagnostic-bundle', () =>
    exportDiagnosticBundle({
      windowHibernateSnapshot: windowHibernate.getSnapshot() as unknown as Record<string, unknown>,
    })
  );
  handleIpc('open-logs-folder', () => openLogsFolder());

  // App Self-Update
  handleIpc('check-app-update', () => checkAppUpdate());
  handleIpc('install-app-update', (_e, url, installKindOrIsPortable, opts) =>
    downloadAndInstallAppUpdate(url, installKindOrIsPortable, opts || {})
  );
  handleIpc('reveal-app-update-file', (_e, filePath) => revealAppUpdateFile(filePath));
  handleIpc('launch-app-update-file', (_e, filePath, quitAfterLaunch) =>
    launchAppUpdateFile(filePath, Boolean(quitAfterLaunch))
  );
  handleIpc('quit-app-for-update', (_e, opts) => quitAppForUpdate(opts || {}));

  // Sitzungsbasierter Admin-Ausfuehrungsmodus (Elevated Helper)
  handleIpc('admin-session-status', async () => {
    await isProcessElevated();
    return getAdminSessionStatus();
  });
  handleIpc('admin-session-start', () => startAdminSession());
  handleIpc('admin-session-stop', () => stopAdminSession());

  // Admin-Authentifizierung & Policy-Schutz
  handleIpc('auth-get-status', () => getAuthStatus());
  handleIpc('auth-login', (_e, username, password) => loginAuth(username, password));
  handleIpc('auth-logout', () => logoutAuth());
  handleIpc('auth-update-config', (_e, payload) => updateAuthConfig(payload || {}));
  handleIpc('auth-set-policy-path', (_e, policyPath, opts) => setAuthPolicyPath(policyPath, opts || {}));
  handleIpc('auth-lock-hklm', (_e, policyPath) => lockAuthPolicyInHklm(policyPath));
  handleIpc('auth-unlock-hklm', () => unlockAuthPolicyInHklm());

  // Zugriffsrichtlinien (Whitelist / Blacklist + Modus-Beschraenkung)
  handleIpc('policy-get', () => getAccessPolicy());
  handleIpc('policy-update', (_e, policy) => updateAccessPolicy(policy));
  handleIpc('policy-export', async () => {
    try {
      const current = getAccessPolicy();
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: t('dialogs.policyExportTitle'),
        defaultPath: 'SoftwareKatalog_Zugriffsrichtlinien.json',
        filters: [{ name: t('dialogs.policyFilterName'), extensions: ['json'] }],
      });
      if (canceled || !filePath) {
        return { success: false, canceled: true };
      }
      const payload = buildExportPolicyPayload(current.accessPolicy);
      await fs.promises.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf-8');
      return { success: true, filePath };
    } catch (e: unknown) {
      return { success: false, error: getErrorMessage(e) };
    }
  });
  handleIpc('policy-import', async () => {
    try {
      const { canceled, filePaths } = await showOpenDialogAnchored({
        title: t('dialogs.policyImportTitle'),
        properties: ['openFile'],
        filters: [{ name: t('dialogs.policyFilterName'), extensions: ['json'] }],
      });
      if (canceled || filePaths.length === 0) {
        return { success: false, canceled: true };
      }
      const rawText = await fs.promises.readFile(filePaths[0], 'utf-8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return { success: false, error: t('dialogs.invalidJsonFile') };
      }
      const validation = validateImportPolicyPayload(parsed);
      if (!validation.valid) {
        return { success: false, error: ('error' in validation && validation.error) || t('dialogs.invalidPolicy') };
      }
      return updateAccessPolicy(validation.accessPolicy);
    } catch (e: unknown) {
      return { success: false, error: getErrorMessage(e) };
    }
  });
}

if (startedWithQuitArg) {
  // Sendet --quit ueber den Single-Instance-Lock an eine eventuell laufende Hauptinstanz (auch im Tray-Hibernate)
  if (app.isPackaged) {
    app.requestSingleInstanceLock();
  }
  app.exit(0);
} else if (app.isPackaged && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  configureAppUpdater({ onRequestQuit: quitApp });
  configureElevatedHelper({
    resolveWorkerPath: () =>
      resolveDefaultWorkerPath({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath || '',
        appPath: app.isPackaged ? getAppFolder() : app.getAppPath(),
        moduleDir: __dirname,
      }),
    onStatusChange: (status) => {
      broadcastIpcEvent(BrowserWindow.getAllWindows(), 'admin-session-updated', status);
    },
  });

  configureAuthService({
    getConfigFn: getConfig,
    saveConfigFn: saveConfig,
    getAppFolderFn: getAppFolder,
    getDataFolderFn: getDataFolder,
    onStatusChange: (status) => {
      updateTrayState({ settingsLocked: isSettingsLockedByAuth(status) });
      broadcastIpcEvent(BrowserWindow.getAllWindows(), 'auth-status-updated', status);
    },
  });

  // Einmalige Migration nutzerspezifischer DEV-Daten aus data/ nach %APPDATA%\SoftwareKatalog
  migrateUserFileFromLegacy('dev-projects.json', [getDataFolder()]);
  migrateUserFileFromLegacy('dev-bundles.json', [getDataFolder()]);

  configureDevProjectsService({
    getDataFolderFn: getUserDataFolder,
    showOpenDialogFn: (opts) => showOpenDialogAnchored(opts),
  });
  configureDevCli({ getConfigFn: getConfig });
  configureDevScanner({
    getProjectFn: getDevProject,
    markScannedFn: markDevProjectScanned,
    createJobFn: createJob,
  });
  configureDevBackupService({
    getDataFolderFn: getUserDataFolder,
    getFallbackUserDataFolderFn: () => app.getPath('userData'),
    getLegacyDataFolderFn: getDataFolder,
    openPathFn: (targetPath) => shell.openPath(targetPath),
    getProjectFn: getDevProject,
    scanProjectFn: scanDevProject,
    createJobFn: createJob,
    onConsoleEvent: (event) => {
      broadcastIpcEvent(BrowserWindow.getAllWindows(), 'dev-console-event', event);
    },
  });
  configureDevActions({
    getProjectFn: getDevProject,
    scanProjectFn: scanDevProject,
    createJobFn: createJob,
    createBackupFn: createProjectBackup,
    onConsoleEvent: (event) => {
      broadcastIpcEvent(BrowserWindow.getAllWindows(), 'dev-console-event', event);
    },
    searchProviderFn: async (providerId: string, query: string, opts?: Record<string, unknown>) => {
      const provider = getProvider(providerId);
      if (!provider?.search) {
        return { success: false, results: [], error: `Provider "${providerId}" unterstuetzt keine Suche.` };
      }
      return provider.search(query, opts);
    },
  });
  configureDevManifestService({
    getProjectFn: getDevProject,
    createJobFn: createJob,
    createBackupFn: createProjectBackup,
    onConsoleEvent: (event) => {
      broadcastIpcEvent(BrowserWindow.getAllWindows(), 'dev-console-event', event);
    },
  });
  configureDevBundlesService({
    getDataFolderFn: getUserDataFolder,
    getProjectFn: getDevProject,
    scanProjectFn: scanDevProject,
    installPackagesBatchFn: devInstallPackagesBatch,
    createJobFn: createJob,
    showSaveDialogFn: (opts: Electron.SaveDialogOptions) => dialog.showSaveDialog(opts),
    showOpenDialogFn: (opts: Electron.OpenDialogOptions) => dialog.showOpenDialog(opts),
  });

  configureFolderOnboardingService({
    getConfigFn: getConfig,
    getUserDataFolderFn: getUserDataFolder,
    isInsideTargetDirFn: isInsideTargetDir,
    loadCatalogFn: loadCatalogWithLiveStatusAsync,
    scanSingleFolderFn: scanSingleFolder,
    getEnabledProvidersFn: getEnabledProviders,
    searchAcrossProvidersFn: searchAcrossProviders,
    fetchSoftwareMetadataFn: fetchSoftwareMetadata,
    autoDetectPathFn: autoDetectPath,
    scanLocalVersionsFn: scanLocalVersions,
    loadInstalledSnapshotFn: loadInstalledSnapshotAsync,
    extractExeIconFn: extractExeIcon,
    logger: appLog,
  });

  configureI18nService({
    onLanguageChanged: (i18nState) => {
      updateTrayState({});
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.setTitle(t('app.title'));
          sendIpcEvent(win, 'language-changed', i18nState);
        }
      }
    },
  });

  registerIpcHandlers();

  app.on('second-instance', (_event, commandLine) => {
    if (hasQuitArg(commandLine)) {
      appLog.info('lifecycle:quit-arg', 'Beenden ueber --quit-Signal angefordert (inkl. Tray-Hibernate)');
      quitApp();
      return;
    }
    showMainWindow();
  });

  if (process.platform === 'win32') {
    app.setAppUserModelId(APP_USER_MODEL_ID);
  }

  void app.whenReady().then(async () => {
    try {
      initI18nService();
    } catch (err: unknown) {
      console.error('Fehler beim Initialisieren des i18n-Service:', err);
    }
    const elevated = await isProcessElevated();
    try {
      await initAuthService();
    } catch (err: unknown) {
      console.error('Fehler beim Initialisieren des Auth-Services:', err);
    }
    try {
      initDefaultProviders();
    } catch (err: unknown) {
      console.error('Fehler beim Initialisieren der Paket-Provider:', err);
    }
    try {
      setupMediaProtocolHandler();
    } catch (err: unknown) {
      console.error('Fehler beim Registrieren des catalog-media-Protokolls:', err);
    }

    const initialCfg = getConfig();
    const initialAuthStatus = getAuthStatus({ refreshDisk: true });
    try {
      initTrayService(
        {
          onOpenWindow: () => showMainWindow(),
          onCheckUpdatesNow: () => {
            void runBackgroundUpdateCheck({ manual: true });
          },
          onToggleAutoUpdatePaused: () => {
            toggleAutoUpdatePaused();
          },
          onOpenSettings: () => {
            const authNow = getAuthStatus({ refreshDisk: true });
            if (isSettingsLockedByAuth(authNow)) {
              updateTrayState({ settingsLocked: true });
              return;
            }
            showMainWindow({ openSettings: true });
          },
          onQuitApp: () => quitApp(),
        },
        {
          appVersion: app.getVersion(),
          updateCount: 0,
          isChecking: false,
          autoUpdateEnabled: Boolean(initialCfg.autoUpdateEnabled),
          autoUpdatePaused: false,
          isElevated: elevated,
          settingsLocked: isSettingsLockedByAuth(initialAuthStatus),
        }
      );
    } catch (err: unknown) {
      console.error('Fehler beim Initialisieren des System-Trays:', err);
    }

    configureBackgroundUpdater({
      onStatusChange: (status) => {
        windowHibernate.setLastTrayUpdateCount(status.availableUpdateCount);
        updateTrayState({
          updateCount: status.availableUpdateCount,
          isChecking: status.isChecking,
          autoUpdateEnabled: status.autoUpdateEnabled,
          autoUpdatePaused: status.autoUpdatePaused,
          isElevated: status.isElevated,
        });
        broadcastIpcEvent(BrowserWindow.getAllWindows(), 'background-status-updated', status);
      },
      onOpenUpdatesTab: () => showMainWindow({ targetTab: 'updates' }),
    });

    registerIpcHandlers();
    if (windowHibernate.shouldCreateWindowOnStartup({ startedInTray, isTrayAvailable: isTrayActive() })) {
      createWindow({ showOnReady: true });
    } else {
      appLog.info('tray-hibernate', 'App im --tray-Modus ohne Chromium-BrowserWindow gestartet');
    }
    void initBackgroundUpdater({ startedInTray });
  });

  let isQuittingWithHelperCleanup = false;
  app.on('before-quit', (event) => {
    isQuitting = true;
    clearPostDestroyMetricsTimer();
    windowHibernate.dispose();
    stopBackgroundUpdater();
    destroyTrayService();
    flushAppLogsSync();
    if (isQuittingWithHelperCleanup || !isAdminSessionActive()) return;
    event.preventDefault();
    isQuittingWithHelperCleanup = true;
    stopAdminSession()
      .catch((err: unknown) => console.error('Fehler beim Beenden der Admin-Sitzung:', err))
      .finally(() => {
        app.quit();
      });
  });

  app.on('window-all-closed', () => {
    const cfg = getConfig();
    if (
      isTrayActive() &&
      !isQuitting &&
      (cfg.minimizeToTrayOnClose !== false || cfg.backgroundCheckEnabled || startedInTray)
    ) {
      return;
    }
    if (process.platform !== 'darwin') app.quit();
  });
}
