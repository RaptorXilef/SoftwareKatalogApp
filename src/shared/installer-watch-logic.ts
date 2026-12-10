/**
 * Pure watchdog, force-release, and transient child-process heuristics for interactive Windows installers.
 * Zero Node/Electron imports so it can be shared across Main, Renderer, and unit tests.
 */

export const STDIO_EXIT_DRAIN_MS = 300;
export const FORCE_CANCEL_RELEASE_MS = 1_500;
export const INSTALLER_WATCH_STALLED_MS = 90_000;
export const INSTALLER_WATCH_LONG_STALLED_MS = 180_000;

type InstallerStalledLevel = 'none' | 'gentle' | 'strong';

export interface InstallerWatchMeta {
  waitingForInstaller: boolean;
  canVerifyManually: boolean;
  stalledHint: boolean;
  installerWaitingSince: number | null;
}

export interface InstallerWatchEvaluation extends InstallerWatchMeta {
  stalledLevel: InstallerStalledLevel;
  elapsedMs: number;
}

export interface EvaluateInstallerWatchOptions {
  waitingForInstaller: boolean;
  startedAt?: number | null;
  now?: number;
  stalledAfterMs?: number;
  longStalledAfterMs?: number;
}

export interface ProcessKillTargetInfo {
  pid?: number | null;
  trackedInstallerPid?: number | null;
  imageName?: string | null;
  executablePath?: string | null;
}

export interface ForceReleaseOptions<T> {
  timeoutMs?: number;
  onTimeout?: (() => void) | null;
  fallbackValue: T;
}

export interface ForceReleaseResult<T> {
  value: T;
  forcedRelease: boolean;
}

const TRANSIENT_INSTALLER_NAMES = new Set([
  'msiexec.exe',
  'isuninst.exe',
  'unins000.exe',
  'unins001.exe',
  '_iu14d2n.tmp',
]);

const KNOWN_TARGET_APP_RE =
  /^(?:hwinfo(?:32|64)?|chrome|msedge|firefox|opera|brave|vivaldi|explorer|notepad|code|discord|steam|spotify|vlc|obs64|obs32)\.exe$/i;

const TEMP_DIR_SEGMENT_RE = /(?:^|[\\/])(?:temp|tmp|appdata[\\/]local[\\/]temp)(?:[\\/]|$)/i;
const INNO_TEMP_DIR_RE = /[\\/]is-[a-z0-9]{4,10}\.tmp[\\/]/i;

/**
 * Evaluates whether an interactive installer wait should expose manual verification
 * and a non-destructive stalled hint to the UI.
 */
export function evaluateInstallerWatchState({
  waitingForInstaller,
  startedAt = null,
  now = Date.now(),
  stalledAfterMs = INSTALLER_WATCH_STALLED_MS,
  longStalledAfterMs = INSTALLER_WATCH_LONG_STALLED_MS,
}: EvaluateInstallerWatchOptions): InstallerWatchEvaluation {
  if (!waitingForInstaller) {
    return {
      waitingForInstaller: false,
      canVerifyManually: false,
      stalledHint: false,
      installerWaitingSince: null,
      stalledLevel: 'none',
      elapsedMs: 0,
    };
  }

  const validStart = typeof startedAt === 'number' && Number.isFinite(startedAt) && startedAt > 0 ? startedAt : now;
  const elapsedMs = Math.max(0, now - validStart);
  const gentleThreshold = Math.max(0, stalledAfterMs);
  const strongThreshold = Math.max(gentleThreshold, longStalledAfterMs);

  let stalledLevel: InstallerStalledLevel = 'none';
  if (elapsedMs >= strongThreshold) {
    stalledLevel = 'strong';
  } else if (elapsedMs >= gentleThreshold) {
    stalledLevel = 'gentle';
  }

  return {
    waitingForInstaller: true,
    canVerifyManually: true,
    stalledHint: stalledLevel !== 'none',
    installerWaitingSince: validStart,
    stalledLevel,
    elapsedMs,
  };
}

/**
 * Determines whether a child process is a short-lived installer worker (such as Inno Setup's `*.tmp`
 * child or `msiexec.exe`) rather than a launched end-user target application like `HWiNFO64.exe`.
 */
export function isTransientInstallerChildProcess(
  imageName: string | null | undefined,
  executablePath: string | null | undefined = ''
): boolean {
  const cleanName = String(imageName || '')
    .trim()
    .split(/[\\/]/)
    .pop()
    ?.toLowerCase();
  if (!cleanName) return false;

  if (KNOWN_TARGET_APP_RE.test(cleanName)) {
    return false;
  }

  if (cleanName.endsWith('.tmp')) {
    return true;
  }

  if (TRANSIENT_INSTALLER_NAMES.has(cleanName)) {
    return true;
  }

  const cleanPath = String(executablePath || '').trim();
  if (cleanPath && INNO_TEMP_DIR_RE.test(cleanPath) && cleanName.endsWith('.exe')) {
    return true;
  }

  if (
    cleanPath &&
    TEMP_DIR_SEGMENT_RE.test(cleanPath) &&
    /^(?:setup|install|installer|sk_install_).*\.exe$/i.test(cleanName)
  ) {
    return true;
  }

  return false;
}

/**
 * Ensures cancel operations only terminate the tracked setup process or verified transient
 * installer helpers, never an already-launched target application such as `HWiNFO64.exe`.
 */
export function shouldKillProcessOnCancel({
  pid = null,
  trackedInstallerPid = null,
  imageName = '',
  executablePath = '',
}: ProcessKillTargetInfo): boolean {
  const cleanName = String(imageName || '')
    .trim()
    .split(/[\\/]/)
    .pop()
    ?.toLowerCase();

  if (cleanName && KNOWN_TARGET_APP_RE.test(cleanName)) {
    return false;
  }

  if (
    typeof pid === 'number' &&
    Number.isInteger(pid) &&
    pid > 0 &&
    typeof trackedInstallerPid === 'number' &&
    Number.isInteger(trackedInstallerPid) &&
    trackedInstallerPid > 0 &&
    pid === trackedInstallerPid
  ) {
    return true;
  }

  return isTransientInstallerChildProcess(imageName, executablePath);
}

/**
 * Races an async cleanup/cancel promise against a short force-release deadline so the UI
 * and Update Queue can never deadlock if a child process or elevated worker stops responding.
 */
export async function raceWithForceRelease<T>(
  work: Promise<T>,
  { timeoutMs = FORCE_CANCEL_RELEASE_MS, onTimeout = null, fallbackValue }: ForceReleaseOptions<T>
): Promise<ForceReleaseResult<T>> {
  const normalizedTimeout =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.trunc(timeoutMs)
      : FORCE_CANCEL_RELEASE_MS;

  let timer: ReturnType<typeof setTimeout> | null = null;
  let settled = false;

  // Prevent unhandled rejections if force-release wins and the background work rejects later.
  const safeWork = work.then(
    (value): ForceReleaseResult<T> => ({ value, forcedRelease: false }),
    (err: unknown): ForceReleaseResult<T> => {
      if (settled) {
        return { value: fallbackValue, forcedRelease: true };
      }
      throw err;
    }
  );

  const timeoutPromise = new Promise<ForceReleaseResult<T>>((resolve) => {
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        onTimeout?.();
      } catch {
        // Isolate timeout callback errors
      }
      resolve({ value: fallbackValue, forcedRelease: true });
    }, normalizedTimeout);
  });

  try {
    const result = await Promise.race([safeWork, timeoutPromise]);
    settled = true;
    return result;
  } finally {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }
}
