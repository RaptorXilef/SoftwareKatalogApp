import { STDIO_EXIT_DRAIN_MS } from '../shared/installer-watch-logic.ts';

export interface WatchableStream {
  on(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  destroy?: () => unknown;
}

export interface WatchableChildProcess {
  pid?: number;
  killed?: boolean;
  stdout?: WatchableStream | null;
  stderr?: WatchableStream | null;
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  kill?: (signal?: NodeJS.Signals | number) => boolean;
}

export interface WaitForChildProcessExitOptions {
  signal?: AbortSignal | null;
  releaseSignal?: AbortSignal | null;
  timeoutMs?: number;
  drainMs?: number;
  onStdout?: ((chunk: string) => void) | null;
  onStderr?: ((chunk: string) => void) | null;
  onAbortKill?: ((child: WatchableChildProcess) => void) | null;
  onTimeoutKill?: ((child: WatchableChildProcess) => void) | null;
  onReleaseDetach?: ((child: WatchableChildProcess) => void) | null;
}

export interface ChildProcessExitOutcome {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  releasedManually: boolean;
  notFound: boolean;
  error: string | null;
  errorCode: string | null;
}

function getErrnoCode(err: unknown): string | null {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code;
  }
  return null;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function stripBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

function destroyChildStreams(child: WatchableChildProcess): void {
  try {
    child.stdout?.destroy?.();
  } catch {
    // Ignore stream destroy errors
  }
  try {
    child.stderr?.destroy?.();
  } catch {
    // Ignore stream destroy errors
  }
}

/**
 * Waits for a child process without deadlocking on inherited stdio pipes.
 * If a grandchild (e.g. `HWiNFO64.exe` started at the end of Inno Setup) keeps
 * stdout/stderr pipes open after the child itself exits, the `'exit'` event
 * starts a short drain grace period (`drainMs`, default 300 ms) and then destroys
 * the pipes and resolves cleanly.
 */
export function waitForChildProcessExit(
  child: WatchableChildProcess,
  {
    signal = null,
    releaseSignal = null,
    timeoutMs = 0,
    drainMs = STDIO_EXIT_DRAIN_MS,
    onStdout = null,
    onStderr = null,
    onAbortKill = null,
    onTimeoutKill = null,
    onReleaseDetach = null,
  }: WaitForChildProcessExitOptions = {}
): Promise<ChildProcessExitOutcome> {
  if (signal?.aborted) {
    try {
      onAbortKill?.(child);
    } catch {
      // Ignore abort kill errors
    }
    destroyChildStreams(child);
    return Promise.resolve({
      code: -1,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: true,
      releasedManually: false,
      notFound: false,
      error: 'Vorgang abgebrochen.',
      errorCode: 'ABORT_ERR',
    });
  }

  if (releaseSignal?.aborted) {
    try {
      onReleaseDetach?.(child);
    } catch {
      // Ignore detach errors
    }
    destroyChildStreams(child);
    return Promise.resolve({
      code: 0,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: false,
      releasedManually: true,
      notFound: false,
      error: null,
      errorCode: null,
    });
  }

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let releasedManually = false;
    let exitedCode: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let drainTimer: ReturnType<typeof setTimeout> | null = null;

    const effectiveDrainMs =
      typeof drainMs === 'number' && Number.isFinite(drainMs) && drainMs >= 0
        ? Math.trunc(drainMs)
        : STDIO_EXIT_DRAIN_MS;

    const finish = (payload: Partial<ChildProcessExitOutcome>): void => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (drainTimer) {
        clearTimeout(drainTimer);
        drainTimer = null;
      }
      if (signal) signal.removeEventListener('abort', onAbort);
      if (releaseSignal) releaseSignal.removeEventListener('abort', onRelease);
      resolve({
        code: payload.code ?? -1,
        stdout: stripBom(payload.stdout ?? stdout),
        stderr: stripBom(payload.stderr ?? stderr),
        timedOut: Boolean(payload.timedOut),
        aborted: Boolean(payload.aborted),
        releasedManually: Boolean(payload.releasedManually),
        notFound: Boolean(payload.notFound),
        error: payload.error ?? null,
        errorCode: payload.errorCode ?? null,
      });
    };

    const onAbort = (): void => {
      if (settled) return;
      aborted = true;
      try {
        onAbortKill?.(child);
      } catch {
        // Ignore abort kill errors
      }
      destroyChildStreams(child);
      finish({
        code: -1,
        aborted: true,
        error: 'Vorgang abgebrochen.',
        errorCode: 'ABORT_ERR',
      });
    };

    const onRelease = (): void => {
      if (settled) return;
      releasedManually = true;
      try {
        onReleaseDetach?.(child);
      } catch {
        // Ignore detach errors
      }
      destroyChildStreams(child);
      finish({
        code: 0,
        releasedManually: true,
        error: null,
        errorCode: null,
      });
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    if (releaseSignal) {
      releaseSignal.addEventListener('abort', onRelease, { once: true });
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        try {
          onTimeoutKill?.(child);
        } catch {
          // Ignore timeout kill errors
        }
        destroyChildStreams(child);
        finish({
          code: -1,
          timedOut: true,
          stderr: stderr || `Zeitueberschreitung nach ${timeoutMs} ms.`,
          error: `Zeitueberschreitung nach ${timeoutMs} ms.`,
          errorCode: 'ETIMEDOUT',
        });
      }, timeoutMs);
    }

    child.stdout?.on('data', (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      stdout += text;
      if (typeof onStdout === 'function') onStdout(text);
    });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      stderr += text;
      if (typeof onStderr === 'function') onStderr(text);
    });

    child.on('error', (err: Error) => {
      const errCode = getErrnoCode(err);
      const errMsg = getErrorMessage(err, 'Prozessfehler.');
      destroyChildStreams(child);
      finish({
        code: -1,
        notFound: errCode === 'ENOENT',
        stderr: stderr || errMsg,
        error: errMsg,
        errorCode: errCode,
      });
    });

    child.on('exit', (code: number | null) => {
      if (settled) return;
      exitedCode = code ?? -1;
      if (!child.stdout && !child.stderr) {
        finish({
          code: exitedCode,
          timedOut,
          aborted,
          releasedManually,
          error: exitedCode === 0 ? null : (stderr || '').trim() || null,
        });
        return;
      }
      if (!drainTimer) {
        drainTimer = setTimeout(() => {
          drainTimer = null;
          if (settled) return;
          destroyChildStreams(child);
          const finalCode = exitedCode ?? -1;
          finish({
            code: finalCode,
            timedOut,
            aborted,
            releasedManually,
            error: finalCode === 0 ? null : (stderr || '').trim() || null,
          });
        }, effectiveDrainMs);
        drainTimer.unref?.();
      }
    });

    child.on('close', (code: number | null) => {
      if (settled) return;
      const finalCode = code ?? exitedCode ?? -1;
      finish({
        code: finalCode,
        timedOut,
        aborted,
        releasedManually,
        error: finalCode === 0 ? null : (stderr || '').trim() || null,
      });
    });
  });
}
