import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  type AppUpdateHandoverAction,
  buildUpdateDownloadFileName,
  canReuseDownloadedUpdateFile,
  extractExpectedSha256,
  planAppUpdateHandover,
  resolveUpdateDownloadDir,
  selectChecksumAsset,
  selectReleaseAsset,
  verifySha256Match,
} from '../shared/app-update-logic.ts';
import type { AppUpdateInstallOptions, AppUpdateInstallResult, IpcResultBase } from '../shared/ipc-contract.ts';
import { compareVersions } from '../shared/version.ts';

export const INSTALLER_HANDOVER_QUIT_DELAY_MS = 75;

const LOCK_ERROR_CODES = new Set(['EBUSY', 'EACCES', 'EPERM']);

type AppUpdaterInstallKind = 'installed' | 'portable-exe' | 'portable-dir';
type AppUpdaterArch = 'x64' | 'ia32' | 'arm64';

interface AppUpdaterInstallInfo {
  installKind: AppUpdaterInstallKind;
  isAllUsersInstall: boolean;
  arch: AppUpdaterArch;
  isPackaged: boolean;
  platform: string;
}

interface AppUpdaterCachedUpdate {
  latestVersion: string;
  releaseUrl: string;
  updateAssetUrl: string | null;
  updateAssetName?: string | null;
  updateAssetSize?: number | null;
  expectedSha256?: string | null;
  checksumAssetUrl?: string | null;
  installKind: AppUpdaterInstallKind;
  isPortable: boolean;
  checkedAt: number;
}

interface AppUpdaterLoggerLike {
  info: (category: string, message: string, options?: { meta?: Record<string, unknown> }) => void;
  warn?: (category: string, message: string, options?: { meta?: Record<string, unknown> }) => void;
  error: (category: string, message: string, options?: { meta?: Record<string, unknown> }) => void;
}

interface AppUpdaterJobLike {
  signal: AbortSignal;
  update: (progress: number | null, detail?: string) => void;
  finish: (status: 'done' | 'error' | 'canceled', detail?: string, opts?: { autoRemoveMs?: number }) => void;
}

interface FetchResponseLike {
  ok: boolean;
  status: number;
  statusText?: string;
  headers: { get: (name: string) => string | null };
  body?: AsyncIterable<Uint8Array | Buffer> | null;
  json?: () => Promise<unknown>;
  text?: () => Promise<string>;
}

type AppUpdaterFetchFn = (url: string, init?: RequestInit) => Promise<FetchResponseLike>;

interface FileHandleLike {
  close: () => Promise<void>;
}

export interface WaitForFileUnlockOptions {
  maxWaitMs?: number;
  pollIntervalMs?: number;
  initialDelayMs?: number;
  settleDelayMs?: number;
  signal?: AbortSignal;
  openFn?: (filePath: string, flags: string) => Promise<FileHandleLike>;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  nowFn?: () => number;
  logger?: AppUpdaterLoggerLike;
}

export interface WaitForFileUnlockResult {
  unlocked: boolean;
  waitedMs: number;
  attempts: number;
  lastErrorCode?: string;
  canceled?: boolean;
}

export interface RenameWithRetryOptions {
  maxAttempts?: number;
  retryDelayMs?: number;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  renameFn?: (fromPath: string, toPath: string) => Promise<void>;
  unlinkFn?: (filePath: string) => Promise<void>;
  existsFn?: (filePath: string) => boolean;
  signal?: AbortSignal;
}

export type CheckAppUpdateResult =
  | {
      updateAvailable: boolean;
      latestVersion: string;
      currentVersion: string;
      releaseUrl: string;
      updateAssetUrl: string | null;
      updateAssetName: string | null;
      updateAssetSize: number | null;
      expectedSha256: string | null;
      checksumAssetUrl: string | null;
      installKind: AppUpdaterInstallKind;
      arch: AppUpdaterArch;
      isAllUsersInstall: boolean;
      isPortable: boolean;
    }
  | {
      error: string;
    };

export interface CreateAppUpdaterServiceDeps {
  getAppVersion: () => string;
  getInstallInfo: () => AppUpdaterInstallInfo;
  getAppFolder: () => string;
  getLastKnownAppUpdate: () => AppUpdaterCachedUpdate | null | undefined;
  saveAppUpdateState: (patch: { lastUpdateCheck: number; lastKnownAppUpdate: AppUpdaterCachedUpdate | null }) => void;
  getDownloadsPath: () => string;
  getTempPath: () => string;
  getPortableDir?: () => string;
  getPortableExecutableFile?: () => string;
  createJob: (opts: {
    type: string;
    title: string;
    dedupeKey: string;
    cancelable: boolean;
  }) => AppUpdaterJobLike | null;
  openPath: (filePath: string) => Promise<string>;
  showItemInFolder: (filePath: string) => void;
  quitAppFallback: () => void;
  flushLogs: () => void;
  logger: AppUpdaterLoggerLike;
  t: (key: string, params?: Record<string, unknown>) => string;
  fetchFn?: AppUpdaterFetchFn;
  waitForFileUnlockFn?: (filePath: string, opts?: WaitForFileUnlockOptions) => Promise<WaitForFileUnlockResult>;
  renameWithRetryFn?: (fromPath: string, toPath: string, opts?: RenameWithRetryOptions) => Promise<void>;
  scheduleTimer?: (fn: () => void, ms: number) => unknown;
  unlockWaitOptions?: Pick<
    WaitForFileUnlockOptions,
    'maxWaitMs' | 'pollIntervalMs' | 'initialDelayMs' | 'settleDelayMs'
  >;
}

function getErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code.toUpperCase();
  }
  return '';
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

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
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

/**
 * Benennt eine .part-Datei mit EBUSY/EPERM/EACCES-Retries atomar in die Zieldatei um.
 */
export async function renameWithRetry(
  fromPath: string,
  toPath: string,
  {
    maxAttempts = 5,
    retryDelayMs = 150,
    sleepFn = defaultSleep,
    renameFn = (src, dest) => fs.promises.rename(src, dest),
    unlinkFn = (filePath) => fs.promises.unlink(filePath),
    existsFn = (filePath) => fs.existsSync(filePath),
    signal,
  }: RenameWithRetryOptions = {}
): Promise<void> {
  const attempts = Math.max(1, Math.trunc(maxAttempts));
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (signal?.aborted) {
      const abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    try {
      if (existsFn(toPath)) {
        await unlinkFn(toPath);
      }
      await renameFn(fromPath, toPath);
      return;
    } catch (err: unknown) {
      lastError = err;
      const code = getErrorCode(err);
      if (!LOCK_ERROR_CODES.has(code) || attempt >= attempts) {
        throw err;
      }
      await sleepFn(retryDelayMs, signal);
    }
  }

  throw lastError;
}

/**
 * Wartet, bis ein kurzzeitiger AV-/OS-Dateiscan-Lock (z. B. Bitdefender/Defender) auf eine neue Update-Datei
 * freigegeben ist, bevor shell.openPath() aufgerufen wird.
 */
export async function waitForFileUnlock(
  filePath: string,
  {
    maxWaitMs = 8000,
    pollIntervalMs = 250,
    initialDelayMs = 250,
    settleDelayMs = 150,
    signal,
    openFn = (p, flags) => fs.promises.open(p, flags),
    sleepFn = defaultSleep,
    nowFn = () => Date.now(),
    logger,
  }: WaitForFileUnlockOptions = {}
): Promise<WaitForFileUnlockResult> {
  const startedAt = nowFn();

  if (initialDelayMs > 0) {
    await sleepFn(initialDelayMs, signal);
    if (signal?.aborted) {
      return { unlocked: false, waitedMs: Math.max(0, nowFn() - startedAt), attempts: 0, canceled: true };
    }
  }

  let attempts = 0;
  let lastErrorCode = '';

  while (true) {
    if (signal?.aborted) {
      return { unlocked: false, waitedMs: Math.max(0, nowFn() - startedAt), attempts, canceled: true };
    }

    attempts += 1;
    try {
      const fh = await openFn(filePath, 'r+');
      try {
        // Datei konnte exklusiv zum Lesen+Schreiben geoeffnet werden -> kein blockierender Lock aktiv
      } finally {
        await fh.close();
      }

      if (settleDelayMs > 0) {
        await sleepFn(settleDelayMs, signal);
        if (signal?.aborted) {
          return { unlocked: false, waitedMs: Math.max(0, nowFn() - startedAt), attempts, canceled: true };
        }
      }

      const waitedMs = Math.max(0, nowFn() - startedAt);
      if (attempts > 1) {
        logger?.info(
          'app-updater:wait-unlock',
          `Dateisperre nach ${attempts} Versuchen (${waitedMs} ms) freigegeben: ${path.basename(filePath)}`,
          { meta: { filePath, attempts, waitedMs, lastErrorCode } }
        );
      }
      return { unlocked: true, waitedMs, attempts };
    } catch (err: unknown) {
      const code = getErrorCode(err);
      lastErrorCode = code || 'UNKNOWN';
      const elapsed = Math.max(0, nowFn() - startedAt);

      if (!LOCK_ERROR_CODES.has(code)) {
        logger?.error(
          'app-updater:wait-unlock',
          `Unerwarteter Fehler beim Pruefen der Dateisperre (${lastErrorCode}): ${getErrorMessage(err)}`,
          { meta: { filePath, attempts, waitedMs: elapsed, lastErrorCode } }
        );
        return { unlocked: false, waitedMs: elapsed, attempts, lastErrorCode };
      }

      if (elapsed >= maxWaitMs) {
        const warnFn = logger?.warn || logger?.info;
        warnFn?.(
          'app-updater:wait-unlock',
          `Timeout nach ${elapsed} ms (${attempts} Versuche, ${lastErrorCode}) beim Warten auf Dateifreigabe: ${path.basename(filePath)}`,
          { meta: { filePath, attempts, waitedMs: elapsed, lastErrorCode } }
        );
        return { unlocked: false, waitedMs: elapsed, attempts, lastErrorCode };
      }

      await sleepFn(pollIntervalMs, signal);
    }
  }
}

interface InspectedUpdateFile {
  exists: boolean;
  fileSize: number;
  headerMagic: string | null;
  actualSha256: string | null;
}

/**
 * Inspiziert eine vorhandene Datei (Groesse, 2-Byte-Header und optional SHA-256)
 * und garantiert das vollstaendige Schliessen des OS-File-Handles im finally-Block.
 */
async function inspectExistingUpdateFile(
  filePath: string,
  { needSha256 = false, signal }: { needSha256?: boolean; signal?: AbortSignal } = {}
): Promise<InspectedUpdateFile> {
  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(filePath, 'r');
    const stat = await fh.stat();
    if (!stat.isFile() || stat.size <= 0) {
      return { exists: stat.isFile(), fileSize: stat.size, headerMagic: null, actualSha256: null };
    }

    const chunkSize = 64 * 1024;
    const buffer = Buffer.allocUnsafe(needSha256 ? chunkSize : Math.min(2, stat.size));
    const hash = needSha256 ? crypto.createHash('sha256') : null;

    let offset = 0;
    let headerMagic: string | null = null;

    while (offset < stat.size) {
      if (signal?.aborted) {
        const abortErr = new Error('Aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      const bytesToRead = needSha256 ? Math.min(chunkSize, stat.size - offset) : Math.min(2, stat.size - offset);
      const { bytesRead } = await fh.read(buffer, 0, bytesToRead, offset);
      if (bytesRead <= 0) break;

      if (offset === 0 && bytesRead >= 2) {
        headerMagic = buffer.subarray(0, 2).toString('ascii');
      }
      if (hash) {
        hash.update(buffer.subarray(0, bytesRead));
      }
      offset += bytesRead;
      if (!needSha256) break;
    }

    return {
      exists: true,
      fileSize: stat.size,
      headerMagic,
      actualSha256: hash ? hash.digest('hex').toLowerCase() : null,
    };
  } catch (err: unknown) {
    if (isAbortError(err)) throw err;
    return { exists: false, fileSize: 0, headerMagic: null, actualSha256: null };
  } finally {
    if (fh) {
      try {
        await fh.close();
      } catch {
        // Ignorieren
      }
    }
  }
}

export function createAppUpdaterService(deps: CreateAppUpdaterServiceDeps) {
  const fetchImpl = deps.fetchFn ?? fetch;
  const waitForFileUnlockImpl = deps.waitForFileUnlockFn ?? waitForFileUnlock;
  const renameWithRetryImpl = deps.renameWithRetryFn ?? renameWithRetry;
  const scheduleTimerImpl = deps.scheduleTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));

  let onRequestQuitHandler: (() => void) | null = null;
  let lastDownloadedUpdatePath = '';

  function configureAppUpdater({ onRequestQuit }: { onRequestQuit?: (() => void) | null } = {}): void {
    onRequestQuitHandler = typeof onRequestQuit === 'function' ? onRequestQuit : null;
  }

  function triggerCleanAppQuit(): void {
    deps.flushLogs();
    if (onRequestQuitHandler) {
      onRequestQuitHandler();
    } else {
      deps.quitAppFallback();
    }
  }

  function resolveUpdateInstallKind(installKindOrIsPortable: unknown): AppUpdaterInstallKind {
    if (
      installKindOrIsPortable === 'installed' ||
      installKindOrIsPortable === 'portable-exe' ||
      installKindOrIsPortable === 'portable-dir'
    ) {
      return installKindOrIsPortable;
    }
    if (typeof installKindOrIsPortable === 'boolean') {
      return installKindOrIsPortable ? 'portable-exe' : deps.getInstallInfo().installKind;
    }
    return deps.getInstallInfo().installKind;
  }

  function isAllowedUpdateFilePath(filePath: string): boolean {
    const clean = String(filePath || '').trim();
    if (!clean) return false;
    const resolved = path.resolve(clean);
    if (lastDownloadedUpdatePath && resolved.toLowerCase() === path.resolve(lastDownloadedUpdatePath).toLowerCase()) {
      return true;
    }
    const allowedRoots = [
      deps.getDownloadsPath(),
      deps.getTempPath(),
      deps.getPortableDir?.() || '',
      deps.getAppFolder(),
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
      const response = await fetchImpl(parsed.toString(), {
        headers: { 'User-Agent': 'SoftwareKatalogApp' },
        redirect: 'follow',
        signal: signal ?? AbortSignal.timeout(6000),
      });
      if (!response.ok || typeof response.text !== 'function') return null;
      return await response.text();
    } catch {
      return null;
    }
  }

  async function checkAppUpdate(): Promise<CheckAppUpdateResult> {
    try {
      const currentVersion = deps.getAppVersion();
      const { installKind, arch, isAllUsersInstall, platform } = deps.getInstallInfo();
      const response = await fetchImpl('https://api.github.com/repos/RaptorXilef/SoftwareKatalogApp/releases/latest', {
        headers: { 'User-Agent': 'SoftwareKatalogApp' },
      });

      if (!response.ok) return { error: `GitHub API Fehler: ${response.statusText || response.status}` };

      const rawData: unknown = typeof response.json === 'function' ? await response.json() : {};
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
        updateAssetSize: selected?.size ?? null,
        expectedSha256,
        checksumAssetUrl: checksumAsset?.url || null,
        installKind,
        arch,
        isAllUsersInstall,
        isPortable: installKind === 'portable-exe',
      };

      deps.saveAppUpdateState({
        lastUpdateCheck: Date.now(),
        lastKnownAppUpdate: updateAvailable
          ? {
              latestVersion,
              releaseUrl: payload.releaseUrl,
              updateAssetUrl: payload.updateAssetUrl,
              updateAssetName: payload.updateAssetName,
              updateAssetSize: payload.updateAssetSize,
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

  async function downloadAndInstallAppUpdate(
    url: string,
    installKindOrIsPortable?: unknown,
    options: AppUpdateInstallOptions = {}
  ): Promise<AppUpdateInstallResult> {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(String(url || ''));
      if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
        return { success: false, error: deps.t('appUpdate.errors.invalidUrl') };
      }
    } catch {
      return { success: false, error: deps.t('appUpdate.errors.invalidUrl') };
    }

    const installInfo = deps.getInstallInfo();
    const installKind = resolveUpdateInstallKind(installKindOrIsPortable);
    const cachedUpdate = deps.getLastKnownAppUpdate();
    const matchesCached = Boolean(cachedUpdate?.updateAssetUrl && cachedUpdate.updateAssetUrl === parsedUrl.toString());

    const version = String(options.version || (matchesCached ? cachedUpdate?.latestVersion : '') || '').trim();
    const assetName = String(options.assetName || (matchesCached ? cachedUpdate?.updateAssetName : '') || '').trim();
    const rawExpectedSize = options.expectedSize ?? (matchesCached ? (cachedUpdate?.updateAssetSize ?? null) : null);
    const expectedSize =
      typeof rawExpectedSize === 'number' && Number.isFinite(rawExpectedSize) && rawExpectedSize > 0
        ? Math.trunc(rawExpectedSize)
        : null;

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

    const downloadsDir = deps.getDownloadsPath();
    const tempDir = deps.getTempPath();
    const portableDir = String(deps.getPortableDir?.() || '').trim();
    const portableExeFile = deps.getPortableExecutableFile?.() || '';
    const currentPortableFileName = portableExeFile ? path.basename(portableExeFile) : '';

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

    const job = deps.createJob({
      type: 'app-update',
      title: deps.t('appUpdate.jobs.downloadingTitle'),
      dedupeKey: 'app-update',
      cancelable: true,
    });
    if (!job) return { success: false, alreadyRunning: true };

    let partHandle: fs.promises.FileHandle | null = null;

    try {
      let actualSha256 = '';
      let sha256Verified = false;
      let reusedExisting = false;

      // Vorab-Pruefung: Vorhandene, gueltige Update-Datei im Zielordner direkt wiederverwenden
      if (fs.existsSync(targetFilePath)) {
        if (!expectedSha256 && checksumAssetUrl) {
          job.update(100, deps.t('appUpdate.jobs.checkingExistingFile'));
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

        if (expectedSha256 || expectedSize !== null) {
          job.update(100, deps.t('appUpdate.jobs.checkingExistingFile'));
          const inspected = await inspectExistingUpdateFile(targetFilePath, {
            needSha256: Boolean(expectedSha256),
            signal: job.signal,
          });
          const reuseCheck = canReuseDownloadedUpdateFile({
            exists: inspected.exists,
            filePath: targetFilePath,
            fileSize: inspected.fileSize,
            expectedSha256,
            actualSha256: inspected.actualSha256,
            expectedSize,
            headerMagic: inspected.headerMagic,
          });

          if (reuseCheck.reusable) {
            reusedExisting = true;
            sha256Verified = reuseCheck.verifiedBy === 'sha256';
            actualSha256 = inspected.actualSha256 || '';
            job.update(100, deps.t('appUpdate.jobs.reusingExistingFile'));
            deps.logger.info(
              'app-updater:reuse',
              `Vorhandene Update-Datei wiederverwendet (${reuseCheck.verifiedBy}): ${targetFilePath}`,
              { meta: { targetFilePath, verifiedBy: reuseCheck.verifiedBy, fileSize: inspected.fileSize } }
            );
          } else {
            deps.logger.info(
              'app-updater:reuse-skip',
              `Vorhandene Datei wird neu geladen (${reuseCheck.reason}): ${targetFilePath}`,
              { meta: { targetFilePath, reason: reuseCheck.reason, fileSize: inspected.fileSize } }
            );
          }
        }
      }

      if (!reusedExisting) {
        const res = await fetchImpl(parsedUrl.toString(), {
          headers: { 'User-Agent': 'SoftwareKatalogApp' },
          redirect: 'follow',
          signal: job.signal,
        });
        if (!res.ok) throw new Error(`HTTP Error ${res.status}`);
        if (!res.body) throw new Error(deps.t('appUpdate.errors.emptyStream'));

        const total = Number.parseInt(res.headers.get('content-length') || '0', 10);
        let downloaded = 0;
        const sha256Hash = crypto.createHash('sha256');

        // Strikte FileHandle-Verwaltung: sync() + close() garantiert vor dem Umbenennen
        partHandle = await fs.promises.open(partFilePath, 'w');
        try {
          for await (const chunk of res.body) {
            if (job.signal.aborted) {
              await partHandle.close();
              partHandle = null;
              if (fs.existsSync(partFilePath)) fs.unlinkSync(partFilePath);
              return { success: false, canceled: true };
            }
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            sha256Hash.update(buffer);
            await partHandle.write(buffer, 0, buffer.length);
            downloaded += buffer.length;
            if (total > 0) {
              job.update(Math.round((downloaded / total) * 100), deps.t('appUpdate.jobs.downloadingDetail'));
            }
          }
          await partHandle.sync();
        } finally {
          if (partHandle) {
            await partHandle.close();
            partHandle = null;
          }
        }

        actualSha256 = sha256Hash.digest('hex').toLowerCase();

        if (!expectedSha256 && checksumAssetUrl) {
          job.update(100, deps.t('appUpdate.jobs.verifyingChecksum'));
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

        if (expectedSha256) {
          job.update(100, deps.t('appUpdate.jobs.verifyingChecksum'));
          const check = verifySha256Match(expectedSha256, actualSha256);
          if (!check.valid) {
            if (fs.existsSync(partFilePath)) fs.unlinkSync(partFilePath);
            const mismatchError = deps.t('appUpdate.errors.sha256Mismatch');
            deps.logger.error('app-update:sha256-mismatch', mismatchError, {
              meta: { expected: check.expected, actual: check.actual, fileName },
            });
            job.finish('error', mismatchError, { autoRemoveMs: 8000 });
            return { success: false, error: mismatchError };
          }
          sha256Verified = true;
        }

        await renameWithRetryImpl(partFilePath, targetFilePath, { signal: job.signal });
      }

      lastDownloadedUpdatePath = targetFilePath;

      const plan = planAppUpdateHandover({
        installKind,
        isAllUsersInstall: installInfo.isAllUsersInstall,
        filePath: targetFilePath,
        appFolder: deps.getAppFolder(),
      });

      deps.logger.info('app-update:downloaded', `App-Update bereit (${plan.action}): ${targetFilePath}`, {
        meta: {
          action: plan.action,
          installKind: plan.installKind,
          downloadSource: downloadDirResult.source,
          sha256Verified,
          reusedExisting,
        },
      });

      if (plan.action === 'open-installer-and-quit') {
        job.update(100, deps.t('appUpdate.jobs.waitingForFileUnlock'));
        const unlockRes = await waitForFileUnlockImpl(targetFilePath, {
          maxWaitMs: deps.unlockWaitOptions?.maxWaitMs ?? 8000,
          pollIntervalMs: deps.unlockWaitOptions?.pollIntervalMs ?? 250,
          initialDelayMs: deps.unlockWaitOptions?.initialDelayMs ?? (reusedExisting ? 50 : 250),
          settleDelayMs: deps.unlockWaitOptions?.settleDelayMs ?? 150,
          signal: job.signal,
          logger: deps.logger,
        });

        if (unlockRes.canceled) {
          return { success: false, canceled: true };
        }

        if (!unlockRes.unlocked) {
          const lockedError = deps.t('appUpdate.errors.fileLockedByScanner');
          deps.logger.error('app-update:file-locked', lockedError, {
            meta: {
              targetFilePath,
              attempts: unlockRes.attempts,
              waitedMs: unlockRes.waitedMs,
              lastErrorCode: unlockRes.lastErrorCode,
            },
          });
          // Gueltige Setup-Datei NICHT loeschen und App NICHT beenden - Datei im Explorer zeigen
          deps.showItemInFolder(targetFilePath);
          job.finish('error', lockedError, { autoRemoveMs: 10000 });
          return {
            success: false,
            error: lockedError,
            filePath: targetFilePath,
            fileLocked: true,
            reused: reusedExisting,
          };
        }

        job.update(100, deps.t('appUpdate.jobs.launchingInstaller'));
        // Startet den NSIS-Installer genau einmal entkoppelt ueber Windows ShellExecute
        const openErr = await deps.openPath(targetFilePath);
        if (openErr) {
          const errorMsg = deps.t('appUpdate.errors.openInstallerFailedWithHint', { error: openErr });
          deps.logger.error('app-update:open-installer-failed', errorMsg, { meta: { targetFilePath, openErr } });
          deps.showItemInFolder(targetFilePath);
          job.finish('error', errorMsg, { autoRemoveMs: 10000 });
          return {
            success: false,
            error: errorMsg,
            filePath: targetFilePath,
            reused: reusedExisting,
          };
        }

        job.finish('done', deps.t('appUpdate.jobs.installerStarted'), { autoRemoveMs: 4000 });
        deps.flushLogs();

        // App zeitnah sauber beenden (umgeht minimizeToTrayOnClose via quitApp()), damit NSIS keine Dateisperren vorfindet
        scheduleTimerImpl(() => {
          triggerCleanAppQuit();
        }, INSTALLER_HANDOVER_QUIT_DELAY_MS);

        return {
          success: true,
          action: plan.action satisfies AppUpdateHandoverAction,
          filePath: targetFilePath,
          appFolder: plan.appFolder,
          sha256: actualSha256,
          sha256Verified,
          reused: reusedExisting,
        };
      }

      if (plan.action === 'download-and-reveal') {
        deps.showItemInFolder(targetFilePath);
        job.finish('done', deps.t('appUpdate.jobs.zipDownloaded'), { autoRemoveMs: 6000 });
        return {
          success: true,
          action: plan.action satisfies AppUpdateHandoverAction,
          filePath: targetFilePath,
          appFolder: plan.appFolder,
          sha256: actualSha256,
          sha256Verified,
          reused: reusedExisting,
        };
      }

      job.finish('done', deps.t('appUpdate.jobs.portableDownloaded'), { autoRemoveMs: 6000 });
      return {
        success: true,
        action: plan.action satisfies AppUpdateHandoverAction,
        filePath: targetFilePath,
        appFolder: plan.appFolder,
        sha256: actualSha256,
        sha256Verified,
        reused: reusedExisting,
      };
    } catch (err: unknown) {
      if (partHandle) {
        try {
          await partHandle.close();
        } catch {
          // Ignorieren
        }
        partHandle = null;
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

  function revealAppUpdateFile(filePath: string): IpcResultBase {
    const clean = String(filePath || '').trim();
    if (!clean || !isAllowedUpdateFilePath(clean) || !fs.existsSync(clean)) {
      return { success: false, error: deps.t('appUpdate.errors.fileNotFound') };
    }
    deps.showItemInFolder(clean);
    return { success: true };
  }

  async function launchAppUpdateFile(filePath: string, quitAfterLaunch = false): Promise<IpcResultBase> {
    const clean = String(filePath || '').trim();
    if (!clean || !isAllowedUpdateFilePath(clean) || !fs.existsSync(clean)) {
      return { success: false, error: deps.t('appUpdate.errors.fileNotFound') };
    }
    if (!clean.toLowerCase().endsWith('.exe')) {
      return { success: false, error: deps.t('appUpdate.errors.invalidExecutable') };
    }

    const unlockRes = await waitForFileUnlockImpl(clean, {
      maxWaitMs: deps.unlockWaitOptions?.maxWaitMs ?? 5000,
      pollIntervalMs: deps.unlockWaitOptions?.pollIntervalMs ?? 250,
      initialDelayMs: deps.unlockWaitOptions?.initialDelayMs ?? 50,
      settleDelayMs: deps.unlockWaitOptions?.settleDelayMs ?? 150,
      logger: deps.logger,
    });
    if (!unlockRes.unlocked) {
      deps.showItemInFolder(clean);
      return { success: false, error: deps.t('appUpdate.errors.fileLockedByScanner'), fileLocked: true };
    }

    const openErr = await deps.openPath(clean);
    if (openErr) {
      deps.showItemInFolder(clean);
      return { success: false, error: deps.t('appUpdate.errors.openInstallerFailedWithHint', { error: openErr }) };
    }

    if (quitAfterLaunch) {
      deps.flushLogs();
      scheduleTimerImpl(() => {
        triggerCleanAppQuit();
      }, INSTALLER_HANDOVER_QUIT_DELAY_MS);
    }
    return { success: true };
  }

  async function quitAppForUpdate(
    opts: { revealFilePath?: string; openFolderPath?: string } = {}
  ): Promise<IpcResultBase> {
    if (opts.revealFilePath) {
      const clean = String(opts.revealFilePath).trim();
      if (clean && isAllowedUpdateFilePath(clean) && fs.existsSync(clean)) {
        deps.showItemInFolder(clean);
      }
    } else if (opts.openFolderPath) {
      const cleanDir = String(opts.openFolderPath).trim();
      if (cleanDir && isAllowedUpdateFilePath(cleanDir) && fs.existsSync(cleanDir)) {
        const openErr = await deps.openPath(cleanDir);
        if (openErr) {
          return { success: false, error: openErr };
        }
      }
    }

    deps.flushLogs();
    scheduleTimerImpl(() => {
      triggerCleanAppQuit();
    }, 300);
    return { success: true };
  }

  return {
    configureAppUpdater,
    checkAppUpdate,
    downloadAndInstallAppUpdate,
    revealAppUpdateFile,
    launchAppUpdateFile,
    quitAppForUpdate,
  };
}
