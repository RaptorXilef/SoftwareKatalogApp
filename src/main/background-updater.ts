import { Notification } from 'electron';
import { t } from '../shared/i18n.ts';
import type { InstalledApp } from '../shared/ipc-contract.ts';
import { getAccessPolicy } from './auth-service.ts';
import {
  type BackgroundUpdateCheckResult,
  type BackgroundUpdaterStatus,
  type ConfigureBackgroundUpdaterOptions,
  createBackgroundUpdater,
} from './background-updater-core.ts';
import { loadCatalogWithLiveStatus } from './catalog-service.ts';
import { getConfig, saveConfig } from './config.ts';
import { isProcessElevated } from './elevated-helper.ts';
import { loadIgnoredUpdates } from './ignore-service.ts';
import { saveInstalledSnapshotAsync } from './installed-snapshot.ts';
import { listProvidersInfo } from './providers/registry.ts';
import { resolveAppIconPath } from './tray-service.ts';
import { enqueueUpdates, getQueueState, waitForQueueIdle } from './update-queue.ts';
import { checkAllWebVersions } from './web-updater.ts';
import { scanInstalledSoftware } from './windows-registry-scanner.ts';

const defaultBackgroundUpdater = createBackgroundUpdater({
  getConfigFn: getConfig,
  saveConfigFn: saveConfig,
  loadCatalogFn: loadCatalogWithLiveStatus,
  scanInstalledFn: async () => {
    const res = await scanInstalledSoftware({ silent: true });
    if (res?.success && Array.isArray(res.programs)) {
      await saveInstalledSnapshotAsync(res.programs as InstalledApp[], res.scannedAt);
    }
    return res as { success?: boolean; programs?: InstalledApp[]; error?: string };
  },
  checkWebVersionsFn: () => checkAllWebVersions({ silent: true }),
  loadIgnoredFn: loadIgnoredUpdates,
  listProvidersFn: () => listProvidersInfo().providers,
  getAccessPolicyFn: getAccessPolicy,
  isProcessElevatedFn: () => isProcessElevated(),
  enqueueUpdatesFn: enqueueUpdates,
  getQueueStateFn: getQueueState,
  waitForQueueIdleFn: waitForQueueIdle,
  resolveIconPathFn: resolveAppIconPath,
  NotificationClass: Notification,
  tFn: t,
});

export const configureBackgroundUpdater = (options?: ConfigureBackgroundUpdaterOptions): void =>
  defaultBackgroundUpdater.configure(options);
export const initBackgroundUpdater = (opts?: { startedInTray?: boolean }): Promise<BackgroundUpdaterStatus> =>
  defaultBackgroundUpdater.init(opts);
export const reloadBackgroundUpdaterSchedule = (opts?: { runInitialDelay?: boolean }): void =>
  defaultBackgroundUpdater.reloadSchedule(opts);
export const runBackgroundUpdateCheck = (opts?: { manual?: boolean }): Promise<BackgroundUpdateCheckResult> =>
  defaultBackgroundUpdater.runCheck(opts);
export const getBackgroundUpdaterStatus = (): BackgroundUpdaterStatus => defaultBackgroundUpdater.getStatus();
export const setBackgroundUpdateCount = (count: number): BackgroundUpdaterStatus =>
  defaultBackgroundUpdater.setAvailableUpdateCount(count);
export const setAutoUpdatePaused = (paused: boolean): BackgroundUpdaterStatus =>
  defaultBackgroundUpdater.setAutoUpdatePaused(paused);
export const toggleAutoUpdatePaused = (): BackgroundUpdaterStatus => defaultBackgroundUpdater.toggleAutoUpdatePaused();
export const stopBackgroundUpdater = (): void => defaultBackgroundUpdater.stop();
