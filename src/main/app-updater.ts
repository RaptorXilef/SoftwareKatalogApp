import { app, shell } from 'electron';
import { t } from '../shared/i18n.ts';
import type { AppUpdateInstallOptions, AppUpdateInstallResult, IpcResultBase } from '../shared/ipc-contract.ts';
import { type CheckAppUpdateResult, createAppUpdaterService } from './app-updater-core.ts';
import { getAppFolder, getConfig, getInstallInfo, saveConfig } from './config.ts';
import { createJob } from './jobs.ts';
import { appLog, flushAppLogsSync } from './logger.ts';

function safeGetElectronPath(name: 'downloads' | 'temp'): string {
  try {
    return app.getPath(name) || '';
  } catch {
    return '';
  }
}

const appUpdaterService = createAppUpdaterService({
  getAppVersion: () => app.getVersion(),
  getInstallInfo,
  getAppFolder,
  getLastKnownAppUpdate: () => getConfig().lastKnownAppUpdate,
  saveAppUpdateState: (patch) => saveConfig(patch),
  getDownloadsPath: () => safeGetElectronPath('downloads'),
  getTempPath: () => safeGetElectronPath('temp'),
  getPortableDir: () => String(process.env.PORTABLE_EXECUTABLE_DIR || '').trim(),
  getPortableExecutableFile: () => String(process.env.PORTABLE_EXECUTABLE_FILE || '').trim(),
  createJob,
  openPath: (filePath) => shell.openPath(filePath),
  showItemInFolder: (filePath) => shell.showItemInFolder(filePath),
  quitAppFallback: () => app.quit(),
  flushLogs: flushAppLogsSync,
  logger: appLog,
  t,
});

export function configureAppUpdater(opts: { onRequestQuit?: (() => void) | null } = {}): void {
  appUpdaterService.configureAppUpdater(opts);
}

export function checkAppUpdate(): Promise<CheckAppUpdateResult> {
  return appUpdaterService.checkAppUpdate();
}

export function downloadAndInstallAppUpdate(
  url: string,
  installKindOrIsPortable?: unknown,
  options: AppUpdateInstallOptions = {}
): Promise<AppUpdateInstallResult> {
  return appUpdaterService.downloadAndInstallAppUpdate(url, installKindOrIsPortable, options);
}

export function revealAppUpdateFile(filePath: string): IpcResultBase {
  return appUpdaterService.revealAppUpdateFile(filePath);
}

export function launchAppUpdateFile(filePath: string, quitAfterLaunch = false): Promise<IpcResultBase> {
  return appUpdaterService.launchAppUpdateFile(filePath, quitAfterLaunch);
}

export function quitAppForUpdate(
  opts: { revealFilePath?: string; openFolderPath?: string } = {}
): Promise<IpcResultBase> {
  return appUpdaterService.quitAppForUpdate(opts);
}
