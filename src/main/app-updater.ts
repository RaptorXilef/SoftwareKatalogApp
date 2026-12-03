import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { buildUpdatePowerShellScript, selectReleaseAsset } from '../shared/app-update-logic.ts';
import { compareVersions } from '../shared/version.ts';
import { type AppArch, getAppFolder, getInstallInfo, type InstallKind, saveConfig } from './config.ts';
import { createJob } from './jobs.ts';

export type CheckAppUpdateResult =
  | {
      updateAvailable: boolean;
      latestVersion: string;
      currentVersion: string;
      releaseUrl: string;
      updateAssetUrl: string | null;
      updateAssetName: string | null;
      installKind: InstallKind;
      arch: AppArch;
      isAllUsersInstall: boolean;
      isPortable: boolean;
    }
  | {
      error: string;
    };

export type DownloadAndInstallAppUpdateResult = {
  success: boolean;
  alreadyRunning?: boolean;
  canceled?: boolean;
  error?: string;
};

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

    const payload = {
      updateAvailable,
      latestVersion,
      currentVersion,
      releaseUrl: typeof data.html_url === 'string' ? data.html_url : '',
      updateAssetUrl: selected?.url || null,
      updateAssetName: selected?.name || null,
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

function launchDetachedPowerShellUpdater(updateScriptPath: string): Promise<void> {
  if (process.platform === 'win32') {
    // Ueber cmd start /min vollstaendig aus dem Electron-Prozessbaum loesen, damit app.quit() den Updater nie beendet
    return new Promise((resolve) => {
      const launcher = spawn(
        'cmd.exe',
        [
          '/d',
          '/c',
          'start',
          '""',
          '/min',
          'powershell.exe',
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-WindowStyle',
          'Hidden',
          '-File',
          updateScriptPath,
        ],
        {
          detached: true,
          stdio: 'ignore',
          shell: false,
          windowsHide: true,
        }
      );

      let finished = false;
      const done = (): void => {
        if (finished) return;
        finished = true;
        resolve();
      };
      launcher.once('exit', done);
      launcher.once('error', done);
      launcher.unref();
      setTimeout(done, 1000);
    });
  }

  const child = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-WindowStyle',
      'Hidden',
      '-File',
      updateScriptPath,
    ],
    {
      detached: true,
      stdio: 'ignore',
      shell: false,
      windowsHide: true,
    }
  );
  child.unref();
  return Promise.resolve();
}

export async function downloadAndInstallAppUpdate(
  url: string,
  installKindOrIsPortable?: unknown
): Promise<DownloadAndInstallAppUpdateResult> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(String(url || ''));
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      return { success: false, error: 'Ungueltige Update-URL.' };
    }
  } catch {
    return { success: false, error: 'Ungueltige Update-URL.' };
  }

  const installInfo = getInstallInfo();
  const installKind = resolveUpdateInstallKind(installKindOrIsPortable);
  const tempDir = app.getPath('temp');
  const fileName =
    installKind === 'installed'
      ? 'sk_update_setup.exe'
      : installKind === 'portable-exe'
        ? 'sk_update_portable.exe'
        : 'sk_update.zip';
  const tempFilePath = path.join(tempDir, fileName);

  const job = createJob({
    type: 'app-update',
    title: 'App-Update wird heruntergeladen',
    dedupeKey: 'app-update',
    cancelable: true,
  });
  if (!job) return { success: false, alreadyRunning: true };

  try {
    const res = await fetch(parsedUrl.toString(), { redirect: 'follow', signal: job.signal });
    if (!res.ok) throw new Error(`HTTP Error ${res.status}`);
    if (!res.body) throw new Error('Leerer Download-Stream.');

    const total = Number.parseInt(res.headers.get('content-length') || '0', 10);
    let downloaded = 0;
    const fileStream = fs.createWriteStream(tempFilePath);

    for await (const chunk of res.body) {
      if (job.signal.aborted) {
        fileStream.destroy();
        if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
        return { success: false, canceled: true };
      }
      fileStream.write(chunk);
      downloaded += chunk.length;
      if (total > 0) {
        job.update(Math.round((downloaded / total) * 100), 'Lade neue App-Version...');
      }
    }
    await new Promise<void>((r) => fileStream.end(r));

    job.update(100, 'Starte Update & Neustart...');

    const updateScriptPath = path.join(tempDir, 'sk_update.ps1');
    const psScript = buildUpdatePowerShellScript({
      installKind,
      isAllUsersInstall: installInfo.isAllUsersInstall,
      tempFilePath,
      execPath: process.execPath,
      portableExecutableFile: process.env.PORTABLE_EXECUTABLE_FILE || '',
      appFolder: getAppFolder(),
      pid: process.pid,
    });

    // UTF-8 BOM stellt sicher, dass PowerShell 5.1 Sonderzeichen/Umlaute in Pfaden korrekt liest
    fs.writeFileSync(updateScriptPath, `\uFEFF${psScript}`, 'utf-8');

    await launchDetachedPowerShellUpdater(updateScriptPath);

    setTimeout(() => {
      app.quit();
      // Sicherheits-Fallback, damit das Setup nie durch haengende Fenster/Handles blockiert wird
      setTimeout(() => app.exit(0), 2500).unref();
    }, 300);
    return { success: true };
  } catch (err: unknown) {
    if (isAbortError(err)) return { success: false, canceled: true };
    const message = getErrorMessage(err);
    job.finish('error', message, { autoRemoveMs: 6000 });
    return { success: false, error: message };
  }
}
