import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, shell } from 'electron';
import {
  type AppUpdateHandoverAction,
  buildUpdateDownloadFileName,
  extractExpectedSha256,
  planAppUpdateHandover,
  resolveUpdateDownloadDir,
  selectChecksumAsset,
  selectReleaseAsset,
  verifySha256Match,
} from '../shared/app-update-logic.ts';
import { t } from '../shared/i18n.ts';
import type { AppUpdateInstallOptions, AppUpdateInstallResult, IpcResultBase } from '../shared/ipc-contract.ts';
import { compareVersions } from '../shared/version.ts';
import { type AppArch, getAppFolder, getConfig, getInstallInfo, type InstallKind, saveConfig } from './config.ts';
import { createJob } from './jobs.ts';
import { appLog, flushAppLogsSync } from './logger.ts';

export type CheckAppUpdateResult =
  | {
      updateAvailable: boolean;
      latestVersion: string;
      currentVersion: string;
      releaseUrl: string;
      updateAssetUrl: string | null;
      updateAssetName: string | null;
      expectedSha256: string | null;
      checksumAssetUrl: string | null;
      installKind: InstallKind;
      arch: AppArch;
      isAllUsersInstall: boolean;
      isPortable: boolean;
    }
  | {
      error: string;
    };

const INSTALLER_HANDOVER_QUIT_DELAY_MS = 75;

let onRequestQuitHandler: (() => void) | null = null;
let lastDownloadedUpdatePath = '';

export function configureAppUpdater({ onRequestQuit }: { onRequestQuit?: (() => void) | null } = {}): void {
  onRequestQuitHandler = typeof onRequestQuit === 'function' ? onRequestQuit : null;
}

function triggerCleanAppQuit(): void {
  flushAppLogsSync();
  if (onRequestQuitHandler) {
    onRequestQuitHandler();
  } else {
    app.quit();
  }
}

function getErrorMessage(err: unknown, fallback = 'Unbekannter Fehler'): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'name' in err && err.name === 'AbortError');
}

function resolveUpdateInstallKind(installKindOrIsPortable: unknown): InstallKind {
  if (
    installKindOrIsPortable === 'installed' ||
    installKindOrIsPortable === 'portable-exe' ||
    installKindOrIsPortable === 'portable-dir'
  ) {
    return installKindOrIsPortable;
  }
  if (typeof installKindOrIsPortable === 'boolean') {
    return installKindOrIsPortable ? 'portable-exe' : getInstallInfo().installKind;
  }
  return getInstallInfo().installKind;
}

function isWritableDirectory(dirPath: string): boolean {
  if (!dirPath) return false;
  const probePath = path.join(dirPath, `.sk-upd-probe-${process.pid}-${Date.now()}`);
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
    fs.writeFileSync(probePath, '', 'utf-8');
    fs.unlinkSync(probePath);
    return true;
  } catch {
    try {
      if (fs.existsSync(probePath)) fs.unlinkSync(probePath);
    } catch {
      // Ignorieren
    }
    return false;
  }
}

function safeGetElectronPath(name: 'downloads' | 'temp'): string {
  try {
    return app.getPath(name) || '';
  } catch {
    return '';
  }
}

function isAllowedUpdateFilePath(filePath: string): boolean {
  const clean = String(filePath || '').trim();
  if (!clean) return false;
  const resolved = path.resolve(clean);
  if (lastDownloadedUpdatePath && resolved.toLowerCase() === path.resolve(lastDownloadedUpdatePath).toLowerCase()) {
    return true;
  }
  const allowedRoots = [
    safeGetElectronPath('downloads'),
    safeGetElectronPath('temp'),
    process.env.PORTABLE_EXECUTABLE_DIR || '',
    getAppFolder(),
  ]
    .map((dir) => String(dir || '').trim())
    .filter(Boolean)
    .map((dir) => path.resolve(dir).toLowerCase());

  const resolvedLower = resolved.toLowerCase();
  return allowedRoots.some((root) => resolvedLower === root || resolvedLower.startsWith(`${root}${path.sep}`));
}

async function fetchChecksumText(checksumUrl: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const parsed = new URL(checksumUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    const response = await fetch(parsed.toString(), {
      headers: { 'User-Agent': 'SoftwareKatalogApp' },
      redirect: 'follow',
      signal: signal ?? AbortSignal.timeout(6000),
    });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  }
}

export async function checkAppUpdate(): Promise<CheckAppUpdateResult> {
  try {
    const currentVersion = app.getVersion();
    const { installKind, arch, isAllUsersInstall, platform } = getInstallInfo();
    const response = await fetch('https://api.github.com/repos/RaptorXilef/SoftwareKatalogApp/releases/latest', {
      headers: { 'User-Agent': 'SoftwareKatalogApp' },
    });

    if (!response.ok) return { error: `GitHub API Fehler: ${response.statusText}` };

    const rawData: unknown = await response.json();
    const data =
      rawData && typeof rawData === 'object' && !Array.isArray(rawData) ? (rawData as Record<string, unknown>) : {};
    const latestVersion = String(data.tag_name || '')
      .replace(/^v/i, '')
      .trim();
    const updateAvailable = Boolean(latestVersion && compareVersions(latestVersion, currentVersion, 0) > 0);
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const selected = selectReleaseAsset(assets, { installKind, arch, platform });
    const checksumAsset = selected ? selectChecksumAsset(assets, selected.name) : null;

    let expectedSha256 = selected
      ? extractExpectedSha256({
          assetName: selected.name,
          assetDigest: selected.asset.digest ?? null,
        })
      : null;

    if (!expectedSha256 && selected && checksumAsset) {
      const checksumText = await fetchChecksumText(checksumAsset.url);
      if (checksumText) {
        expectedSha256 = extractExpectedSha256({
          assetName: selected.name,
          checksumText,
          checksumFileName: checksumAsset.name,
        });
      }
    }

    const payload = {
      updateAvailable,
      latestVersion,
      currentVersion,
      releaseUrl: typeof data.html_url === 'string' ? data.html_url : '',
      updateAssetUrl: selected?.url || null,
      updateAssetName: selected?.name || null,
      expectedSha256,
      checksumAssetUrl: checksumAsset?.url || null,
      installKind,
      arch,
      isAllUsersInstall,
      isPortable: installKind === 'portable-exe',
    };

    saveConfig({
      lastUpdateCheck: Date.now(),
      lastKnownAppUpdate: updateAvailable
        ? {
            latestVersion,
            releaseUrl: payload.releaseUrl,
            updateAssetUrl: payload.updateAssetUrl,
            updateAssetName: payload.updateAssetName,
            expectedSha256: payload.expectedSha256,
            checksumAssetUrl: payload.checksumAssetUrl,
            installKind,
            isPortable: payload.isPortable,
            checkedAt: Date.now(),
          }
        : null,
    });

    return payload;
  } catch (e: unknown) {
    return { error: getErrorMessage(e) };
  }
}

export async function downloadAndInstallAppUpdate(
  url: string,
  installKindOrIsPortable?: unknown,
  options: AppUpdateInstallOptions = {}
): Promise<AppUpdateInstallResult> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(String(url || ''));
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      return { success: false, error: t('appUpdate.errors.invalidUrl') };
    }
  } catch {
    return { success: false, error: t('appUpdate.errors.invalidUrl') };
  }

  const installInfo = getInstallInfo();
  const installKind = resolveUpdateInstallKind(installKindOrIsPortable);
  const cachedUpdate = getConfig().lastKnownAppUpdate;
  const matchesCached = Boolean(cachedUpdate?.updateAssetUrl && cachedUpdate.updateAssetUrl === parsedUrl.toString());

  const version = String(options.version || (matchesCached ? cachedUpdate?.latestVersion : '') || '').trim();
  const assetName = String(options.assetName || (matchesCached ? cachedUpdate?.updateAssetName : '') || '').trim();
  let expectedSha256 =
    typeof options.expectedSha256 === 'string' && options.expectedSha256.trim()
      ? options.expectedSha256.trim()
      : matchesCached && typeof cachedUpdate?.expectedSha256 === 'string'
        ? cachedUpdate.expectedSha256
        : null;
  const checksumAssetUrl =
    typeof options.checksumAssetUrl === 'string' && options.checksumAssetUrl.trim()
      ? options.checksumAssetUrl.trim()
      : matchesCached && typeof cachedUpdate?.checksumAssetUrl === 'string'
        ? cachedUpdate.checksumAssetUrl
        : null;

  const downloadsDir = safeGetElectronPath('downloads');
  const tempDir = safeGetElectronPath('temp');
  const portableDir = String(process.env.PORTABLE_EXECUTABLE_DIR || '').trim();
  const currentPortableFileName = process.env.PORTABLE_EXECUTABLE_FILE
    ? path.basename(process.env.PORTABLE_EXECUTABLE_FILE)
    : '';

  const downloadDirResult = resolveUpdateDownloadDir({
    installKind,
    downloadsDir,
    tempDir,
    portableDir,
    isWritableDir: isWritableDirectory,
  });

  const fileName = buildUpdateDownloadFileName({
    installKind,
    assetName,
    version,
    url: parsedUrl.toString(),
    currentPortableFileName,
  });

  const targetFilePath = path.join(downloadDirResult.dir, fileName);
  const partFilePath = `${targetFilePath}.part`;

  const job = createJob({
    type: 'app-update',
    title: t('appUpdate.jobs.downloadingTitle'),
    dedupeKey: 'app-update',
    cancelable: true,
  });
  if (!job) return { success: false, alreadyRunning: true };

  let fileStream: fs.WriteStream | null = null;

  try {
    const res = await fetch(parsedUrl.toString(), {
      headers: { 'User-Agent': 'SoftwareKatalogApp' },
      redirect: 'follow',
      signal: job.signal,
    });
    if (!res.ok) throw new Error(`HTTP Error ${res.status}`);
    if (!res.body) throw new Error(t('appUpdate.errors.emptyStream'));

    const total = Number.parseInt(res.headers.get('content-length') || '0', 10);
    let downloaded = 0;
    const sha256Hash = crypto.createHash('sha256');
    fileStream = fs.createWriteStream(partFilePath);

    for await (const chunk of res.body) {
      if (job.signal.aborted) {
        fileStream.destroy();
        fileStream = null;
        if (fs.existsSync(partFilePath)) fs.unlinkSync(partFilePath);
        return { success: false, canceled: true };
      }
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      sha256Hash.update(buffer);
      if (!fileStream.write(buffer)) {
        await new Promise<void>((resolve) => {
          fileStream?.once('drain', resolve);
        });
      }
      downloaded += buffer.length;
      if (total > 0) {
        job.update(Math.round((downloaded / total) * 100), t('appUpdate.jobs.downloadingDetail'));
      }
    }

    await new Promise<void>((resolve, reject) => {
      if (!fileStream) {
        resolve();
        return;
      }
      fileStream.once('error', reject);
      fileStream.end(() => resolve());
    });
    fileStream = null;

    const actualSha256 = sha256Hash.digest('hex').toLowerCase();

    if (!expectedSha256 && checksumAssetUrl) {
      job.update(100, t('appUpdate.jobs.verifyingChecksum'));
      const checksumText = await fetchChecksumText(checksumAssetUrl, job.signal);
      if (checksumText) {
        const checksumName = path.basename(new URL(checksumAssetUrl).pathname);
        expectedSha256 = extractExpectedSha256({
          assetName: assetName || fileName,
          checksumText,
          checksumFileName: checksumName,
        });
      }
    }

    let sha256Verified = false;
    if (expectedSha256) {
      job.update(100, t('appUpdate.jobs.verifyingChecksum'));
      const check = verifySha256Match(expectedSha256, actualSha256);
      if (!check.valid) {
        if (fs.existsSync(partFilePath)) fs.unlinkSync(partFilePath);
        const mismatchError = t('appUpdate.errors.sha256Mismatch');
        appLog.error('app-update:sha256-mismatch', mismatchError, {
          meta: { expected: check.expected, actual: check.actual, fileName },
        });
        job.finish('error', mismatchError, { autoRemoveMs: 8000 });
        return { success: false, error: mismatchError };
      }
      sha256Verified = true;
    }

    if (fs.existsSync(targetFilePath)) {
      fs.unlinkSync(targetFilePath);
    }
    fs.renameSync(partFilePath, targetFilePath);
    lastDownloadedUpdatePath = targetFilePath;

    const plan = planAppUpdateHandover({
      installKind,
      isAllUsersInstall: installInfo.isAllUsersInstall,
      filePath: targetFilePath,
      appFolder: getAppFolder(),
    });

    appLog.info('app-update:downloaded', `App-Update bereit (${plan.action}): ${targetFilePath}`, {
      meta: {
        action: plan.action,
        installKind: plan.installKind,
        downloadSource: downloadDirResult.source,
        sha256Verified,
      },
    });

    if (plan.action === 'open-installer-and-quit') {
      job.update(100, t('appUpdate.jobs.launchingInstaller'));
      // Startet den NSIS-Installer komplett entkoppelt ueber Windows ShellExecute (ohne PowerShell)
      const openErr = await shell.openPath(targetFilePath);
      if (openErr) {
        const errorMsg = t('appUpdate.errors.openInstallerFailed', { error: openErr });
        appLog.error('app-update:open-installer-failed', errorMsg, { meta: { targetFilePath, openErr } });
        job.finish('error', errorMsg, { autoRemoveMs: 8000 });
        return { success: false, error: errorMsg };
      }

      job.finish('done', t('appUpdate.jobs.installerStarted'), { autoRemoveMs: 4000 });
      flushAppLogsSync();

      // App zeitnah sauber beenden (umgeht minimizeToTrayOnClose via quitApp()), damit NSIS keine Dateisperren vorfindet
      setTimeout(() => {
        triggerCleanAppQuit();
      }, INSTALLER_HANDOVER_QUIT_DELAY_MS);

      return {
        success: true,
        action: plan.action satisfies AppUpdateHandoverAction,
        filePath: targetFilePath,
        appFolder: plan.appFolder,
        sha256: actualSha256,
        sha256Verified,
      };
    }

    if (plan.action === 'download-and-reveal') {
      shell.showItemInFolder(targetFilePath);
      job.finish('done', t('appUpdate.jobs.zipDownloaded'), { autoRemoveMs: 6000 });
      return {
        success: true,
        action: plan.action satisfies AppUpdateHandoverAction,
        filePath: targetFilePath,
        appFolder: plan.appFolder,
        sha256: actualSha256,
        sha256Verified,
      };
    }

    job.finish('done', t('appUpdate.jobs.portableDownloaded'), { autoRemoveMs: 6000 });
    return {
      success: true,
      action: plan.action satisfies AppUpdateHandoverAction,
      filePath: targetFilePath,
      appFolder: plan.appFolder,
      sha256: actualSha256,
      sha256Verified,
    };
  } catch (err: unknown) {
    if (fileStream) {
      fileStream.destroy();
      fileStream = null;
    }
    try {
      if (fs.existsSync(partFilePath)) fs.unlinkSync(partFilePath);
    } catch {
      // Ignorieren
    }
    if (isAbortError(err)) return { success: false, canceled: true };
    const message = getErrorMessage(err);
    job.finish('error', message, { autoRemoveMs: 6000 });
    return { success: false, error: message };
  }
}

export function revealAppUpdateFile(filePath: string): IpcResultBase {
  const clean = String(filePath || '').trim();
  if (!clean || !isAllowedUpdateFilePath(clean) || !fs.existsSync(clean)) {
    return { success: false, error: t('appUpdate.errors.fileNotFound') };
  }
  shell.showItemInFolder(clean);
  return { success: true };
}

export async function launchAppUpdateFile(filePath: string, quitAfterLaunch = false): Promise<IpcResultBase> {
  const clean = String(filePath || '').trim();
  if (!clean || !isAllowedUpdateFilePath(clean) || !fs.existsSync(clean)) {
    return { success: false, error: t('appUpdate.errors.fileNotFound') };
  }
  if (!clean.toLowerCase().endsWith('.exe')) {
    return { success: false, error: t('appUpdate.errors.invalidExecutable') };
  }

  const openErr = await shell.openPath(clean);
  if (openErr) {
    return { success: false, error: t('appUpdate.errors.openInstallerFailed', { error: openErr }) };
  }

  if (quitAfterLaunch) {
    flushAppLogsSync();
    setTimeout(() => {
      triggerCleanAppQuit();
    }, INSTALLER_HANDOVER_QUIT_DELAY_MS);
  }
  return { success: true };
}

export async function quitAppForUpdate(
  opts: { revealFilePath?: string; openFolderPath?: string } = {}
): Promise<IpcResultBase> {
  if (opts.revealFilePath) {
    const clean = String(opts.revealFilePath).trim();
    if (clean && isAllowedUpdateFilePath(clean) && fs.existsSync(clean)) {
      shell.showItemInFolder(clean);
    }
  } else if (opts.openFolderPath) {
    const cleanDir = String(opts.openFolderPath).trim();
    if (cleanDir && isAllowedUpdateFilePath(cleanDir) && fs.existsSync(cleanDir)) {
      const openErr = await shell.openPath(cleanDir);
      if (openErr) {
        return { success: false, error: openErr };
      }
    }
  }

  flushAppLogsSync();
  setTimeout(() => {
    triggerCleanAppQuit();
  }, 300);
  return { success: true };
}
