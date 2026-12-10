import { type ChildProcess, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net, { type Server, type Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';

const CMD_METACHAR_RE = /[&|<>^()]/;
const STDIO_EXIT_DRAIN_MS = 300;

interface WorkerConfig {
  pipeName?: unknown;
  token?: unknown;
  parentPid?: unknown;
  cancelDir?: unknown;
}

interface SafeExecSpec {
  command: string;
  args: string[];
  spawnOptions: {
    shell: false;
    windowsVerbatimArguments?: boolean;
  };
}

interface WorkerRequest {
  id?: unknown;
  token?: unknown;
  action?: unknown;
  command?: unknown;
  args?: unknown;
  script?: unknown;
  filePath?: unknown;
  argumentList?: unknown;
  cwd?: unknown;
  timeoutMs?: unknown;
  windowsHide?: unknown;
  shell?: unknown;
}

interface WorkerResponse {
  id: string;
  ok: boolean;
  code: number;
  stdout?: string;
  stderr?: string;
  timedOut?: boolean;
  aborted?: boolean;
  canceled?: boolean;
  notFound?: boolean;
  pid?: number;
  error?: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getErrorCode(err: unknown): string | null {
  if (isRecord(err) && typeof err.code === 'string') {
    return err.code;
  }
  return null;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (isRecord(err) && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function stripBom(text: unknown): string {
  return typeof text === 'string' && text.startsWith('\uFEFF') ? text.slice(1) : String(text || '');
}

function escapeSingleQuotedPs(value: string): string {
  return String(value || '').replace(/'/g, "''");
}

function isParentAlive(targetPid: number): boolean {
  if (!Number.isInteger(targetPid) || targetPid <= 0) return false;
  try {
    process.kill(targetPid, 0);
    return true;
  } catch (err: unknown) {
    return getErrorCode(err) === 'EPERM';
  }
}

function validateToken(expected: unknown, provided: unknown): boolean {
  if (typeof expected !== 'string' || typeof provided !== 'string') return false;
  if (!expected || !provided) return false;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

function escapeCmdExeArg(arg: unknown): string {
  const raw = String(arg ?? '').replace(/[\r\n\0]/g, '');
  if (raw.length === 0) return '""';
  if (/^[A-Za-z0-9._:/@=+,-]+$/.test(raw)) return raw;

  let out = '"';
  let backslashes = 0;
  let inQuotes = true;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\') {
      backslashes++;
    } else if (ch === '"') {
      if (backslashes > 0) {
        out += '\\'.repeat(backslashes * 2);
        backslashes = 0;
      }
      out += '\\"';
      inQuotes = !inQuotes;
    } else {
      if (backslashes > 0) {
        out += '\\'.repeat(backslashes);
        backslashes = 0;
      }
      if (!inQuotes && CMD_METACHAR_RE.test(ch)) {
        out += `^${ch}`;
      } else {
        out += ch;
      }
    }
  }

  if (backslashes > 0) {
    out += '\\'.repeat(backslashes * 2);
  }
  out += '"';
  return out;
}

function buildCmdExeCommandLine(command: string, args: readonly unknown[] = []): string {
  const cleanCommand = String(command || '')
    .replace(/[\r\n\0"]/g, '')
    .trim();
  const quotedCmd = /[\s&|<>^()%]/.test(cleanCommand) ? `"${cleanCommand}"` : cleanCommand;
  const escapedArgs = Array.isArray(args) ? args.map((a) => escapeCmdExeArg(a)) : [];
  const inner = escapedArgs.length > 0 ? `${quotedCmd} ${escapedArgs.join(' ')}` : quotedCmd;
  return `"${inner}"`;
}

function buildSafeExecSpec(command: string, args: readonly unknown[] = [], useShell = false): SafeExecSpec {
  const cleanCommand = String(command || '').trim();
  const cleanArgs = Array.isArray(args) ? args.map((a) => String(a ?? '')) : [];
  const isBatch = /\.(cmd|bat)$/i.test(cleanCommand);
  const needsCmdWrapper = process.platform === 'win32' && (isBatch || Boolean(useShell));

  if (needsCmdWrapper) {
    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', buildCmdExeCommandLine(cleanCommand, cleanArgs)],
      spawnOptions: {
        shell: false,
        windowsVerbatimArguments: true,
      },
    };
  }

  return {
    command: cleanCommand,
    args: cleanArgs,
    spawnOptions: {
      shell: false,
    },
  };
}

function killProcessTree(child: ChildProcess | null): void {
  if (!child) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
      });
    } catch {
      // Ignorieren
    }
  }
  if (!child.killed) {
    try {
      child.kill('SIGTERM');
    } catch {
      // Ignorieren
    }
  }
}

function killSingleProcess(child: ChildProcess | null): void {
  if (!child) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      spawn('taskkill', ['/PID', String(child.pid), '/F'], {
        shell: false,
        windowsHide: true,
      });
    } catch {
      // Ignorieren
    }
  }
  if (!child.killed) {
    try {
      child.kill('SIGTERM');
    } catch {
      // Ignorieren
    }
  }
}

function destroyChildStreams(child: ChildProcess | null): void {
  if (!child) return;
  try {
    child.stdout?.destroy();
  } catch {
    // Ignorieren
  }
  try {
    child.stderr?.destroy();
  } catch {
    // Ignorieren
  }
}

function splitWindowsArgString(rawArgs: string): string[] {
  const input = String(rawArgs || '').trim();
  if (!input) return [];
  const args: string[] = [];
  let current = '';
  let inQuotes = false;
  let hasToken = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      hasToken = true;
      continue;
    }
    if (!inQuotes && /\s/.test(ch)) {
      if (hasToken) {
        args.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }

  if (hasToken) {
    args.push(current);
  }
  return args;
}

function isDirectSpawnableExecutable(filePath: string): boolean {
  const clean = String(filePath || '')
    .trim()
    .toLowerCase();
  if (!clean) return false;
  if (clean === 'msiexec' || clean === 'msiexec.exe') return true;
  return clean.endsWith('.exe');
}

const configPath = String(process.argv[2] || '').trim();
if (!configPath || !fs.existsSync(configPath)) {
  process.exit(2);
}

let config: WorkerConfig | null = null;
try {
  const raw = stripBom(fs.readFileSync(configPath, 'utf8'));
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) {
    process.exit(2);
  }
  config = parsed;
} catch {
  process.exit(2);
} finally {
  try {
    if (fs.existsSync(configPath)) {
      fs.unlinkSync(configPath);
    }
  } catch {
    // Ignorieren
  }
}

const pipeName = String(config?.pipeName || '').trim();
const token = String(config?.token || '').trim();
const parentPid = Number.parseInt(String(config?.parentPid || '0'), 10);
const cancelDir = String(config?.cancelDir || os.tmpdir()).trim() || os.tmpdir();

if (!pipeName || !token || !Number.isInteger(parentPid) || parentPid <= 0) {
  process.exit(3);
}

const activeChildren = new Set<ChildProcess>();
let server: Server | null = null;
let shuttingDown = false;

function shutdownWorker(exitCode = 0): void {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of activeChildren) {
    killProcessTree(child);
  }
  activeChildren.clear();
  if (server) {
    try {
      server.close(() => process.exit(exitCode));
      setTimeout(() => process.exit(exitCode), 250).unref();
      return;
    } catch {
      // Fallback unten
    }
  }
  process.exit(exitCode);
}

const parentWatchdog = setInterval(() => {
  if (!isParentAlive(parentPid)) {
    shutdownWorker(0);
  }
}, 1000);
parentWatchdog.unref();

function getCancelFlagPath(reqId: string): string {
  const safeId = String(reqId || '').replace(/[^A-Za-z0-9_.-]/g, '_');
  return path.join(cancelDir, `sk_elev_cancel_${pipeName}_${safeId}.flag`);
}

function parseTimeoutMs(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

function runExec(req: WorkerRequest): Promise<WorkerResponse> {
  const reqId = String(req?.id || '');
  const cleanCommand = String(req?.command || '').trim();
  const args = Array.isArray(req?.args) ? req.args.map((a) => String(a ?? '')) : [];
  const cwd = req?.cwd ? String(req.cwd) : undefined;
  const timeoutMs = parseTimeoutMs(req?.timeoutMs);
  const windowsHide = req?.windowsHide !== false;
  const useShell = Boolean(req?.shell);

  if (!cleanCommand) {
    return Promise.resolve({
      id: reqId,
      ok: false,
      code: -1,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: false,
      canceled: false,
      notFound: true,
      error: 'Kein Kommando angegeben.',
    });
  }

  return new Promise((resolve) => {
    const spec = buildSafeExecSpec(cleanCommand, args, useShell);
    const cancelFile = getCancelFlagPath(reqId);
    let child: ChildProcess | null = null;
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let exitedCode: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let drainTimer: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const finish = (payload: Partial<WorkerResponse>): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (drainTimer) clearTimeout(drainTimer);
      if (pollTimer) clearInterval(pollTimer);
      if (child) activeChildren.delete(child);
      resolve({
        id: reqId,
        ok: Boolean(payload.ok),
        code: payload.code ?? -1,
        stdout: stripBom(payload.stdout ?? stdout),
        stderr: stripBom(payload.stderr ?? stderr),
        timedOut: Boolean(payload.timedOut),
        aborted: Boolean(payload.aborted),
        canceled: Boolean(payload.canceled),
        notFound: Boolean(payload.notFound),
        error: payload.error || null,
      });
    };

    try {
      child = spawn(spec.command, spec.args, {
        windowsHide,
        cwd: cwd && fs.existsSync(cwd) ? cwd : undefined,
        ...spec.spawnOptions,
      });
      activeChildren.add(child);
    } catch (err: unknown) {
      const errCode = getErrorCode(err);
      finish({
        ok: false,
        code: -1,
        notFound: errCode === 'ENOENT',
        error: getErrorMessage(err, 'Prozess konnte nicht gestartet werden.'),
      });
      return;
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child);
        finish({
          ok: false,
          code: -1,
          timedOut: true,
          stderr: stderr || `Zeitueberschreitung nach ${timeoutMs} ms.`,
          error: `Zeitueberschreitung nach ${timeoutMs} ms.`,
        });
      }, timeoutMs);
    }

    pollTimer = setInterval(() => {
      if (!isParentAlive(parentPid)) {
        killProcessTree(child);
        shutdownWorker(0);
        return;
      }
      try {
        if (fs.existsSync(cancelFile)) {
          aborted = true;
          try {
            fs.unlinkSync(cancelFile);
          } catch {
            // Ignorieren
          }
          killProcessTree(child);
          finish({
            ok: false,
            code: -1,
            aborted: true,
            canceled: true,
            error: 'Vorgang abgebrochen.',
          });
        }
      } catch {
        // Ignorieren
      }
    }, 150);

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err: unknown) => {
      const errCode = getErrorCode(err);
      const errMsg = getErrorMessage(err, 'Prozessfehler.');
      finish({
        ok: false,
        code: -1,
        notFound: errCode === 'ENOENT',
        stderr: stderr || errMsg,
        error: errMsg,
      });
    });
    child.on('exit', (code) => {
      if (settled) return;
      exitedCode = code ?? -1;
      if (!child?.stdout && !child?.stderr) {
        finish({
          ok: exitedCode === 0,
          code: exitedCode,
          timedOut,
          aborted,
          canceled: aborted,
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
            ok: finalCode === 0,
            code: finalCode,
            timedOut,
            aborted,
            canceled: aborted,
            error: finalCode === 0 ? null : (stderr || '').trim() || null,
          });
        }, STDIO_EXIT_DRAIN_MS);
        drainTimer.unref?.();
      }
    });
    child.on('close', (code) => {
      const exitCode = code ?? exitedCode ?? -1;
      finish({
        ok: exitCode === 0,
        code: exitCode,
        timedOut,
        aborted,
        canceled: aborted,
        error: exitCode === 0 ? null : (stderr || '').trim() || null,
      });
    });
  });
}

async function runPowerShell(req: WorkerRequest): Promise<WorkerResponse> {
  const reqId = String(req?.id || '');
  const timeoutMs = parseTimeoutMs(req?.timeoutMs);
  const cwd = req?.cwd ? String(req.cwd) : undefined;
  const scriptBody = String(req?.script || '');
  const fullScript = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    scriptBody,
  ].join('\r\n');

  const tempFile = path.join(os.tmpdir(), `sk_elev_ps_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.ps1`);
  try {
    await fs.promises.writeFile(tempFile, `\uFEFF${fullScript}`, 'utf8');
    return await runExec({
      id: reqId,
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tempFile],
      cwd,
      timeoutMs,
      windowsHide: true,
      shell: false,
    });
  } finally {
    try {
      if (fs.existsSync(tempFile)) {
        await fs.promises.unlink(tempFile);
      }
    } catch {
      // Ignorieren
    }
  }
}

function runDirectInstallerProcess(
  reqId: string,
  filePath: string,
  argumentList: string,
  cwd: string | undefined,
  timeoutMs: number
): Promise<WorkerResponse | null> {
  if (!isDirectSpawnableExecutable(filePath)) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    const cancelFile = getCancelFlagPath(reqId);
    const parsedArgs = splitWindowsArgString(argumentList);
    let child: ChildProcess | null = null;
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const finish = (response: WorkerResponse | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (pollTimer) clearInterval(pollTimer);
      if (child) activeChildren.delete(child);
      resolve(response);
    };

    try {
      // stdio: 'ignore' prevents launched target apps (e.g. HWiNFO64.exe) from holding pipe handles open
      child = spawn(filePath, parsedArgs, {
        shell: false,
        windowsHide: false,
        stdio: 'ignore',
        cwd: cwd && fs.existsSync(cwd) ? cwd : undefined,
      });
      activeChildren.add(child);
    } catch {
      finish(null);
      return;
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        killSingleProcess(child);
        finish({
          id: reqId,
          ok: false,
          code: -1,
          stdout: '',
          stderr: `Zeitueberschreitung nach ${timeoutMs} ms.`,
          timedOut: true,
          aborted: false,
          canceled: false,
          error: `Zeitueberschreitung nach ${timeoutMs} ms.`,
        });
      }, timeoutMs);
    }

    pollTimer = setInterval(() => {
      if (!isParentAlive(parentPid)) {
        killSingleProcess(child);
        shutdownWorker(0);
        return;
      }
      try {
        if (fs.existsSync(cancelFile)) {
          aborted = true;
          try {
            fs.unlinkSync(cancelFile);
          } catch {
            // Ignorieren
          }
          // Only terminate the tracked setup process itself, never a target app like HWiNFO64.exe
          killSingleProcess(child);
          finish({
            id: reqId,
            ok: false,
            code: -1,
            stdout: '',
            stderr: '',
            timedOut: false,
            aborted: true,
            canceled: true,
            error: 'Vorgang abgebrochen.',
          });
        }
      } catch {
        // Ignorieren
      }
    }, 150);

    child.on('error', (err: unknown) => {
      const errCode = getErrorCode(err);
      if (errCode === 'ENOENT' || errCode === 'EACCES') {
        finish(null);
        return;
      }
      const errMsg = getErrorMessage(err, 'Prozessfehler.');
      finish({
        id: reqId,
        ok: false,
        code: -1,
        stdout: '',
        stderr: errMsg,
        timedOut,
        aborted,
        canceled: aborted,
        error: errMsg,
      });
    });

    child.on('exit', (code) => {
      const exitCode = code ?? -1;
      const isCanceled = aborted || exitCode === 1602 || exitCode === 1223;
      const isSuccess = exitCode === 0 || exitCode === 3010 || exitCode === 1641;
      finish({
        id: reqId,
        ok: isSuccess,
        code: exitCode,
        stdout: `EXIT:${exitCode}`,
        stderr: '',
        timedOut,
        aborted,
        canceled: isCanceled,
        error: isSuccess ? null : `ExitCode ${exitCode}`,
      });
    });
  });
}

async function runStartProcess(req: WorkerRequest): Promise<WorkerResponse> {
  const reqId = String(req?.id || '');
  const filePath = String(req?.filePath || '').trim();
  const argumentList = String(req?.argumentList || '');
  const timeoutMs = parseTimeoutMs(req?.timeoutMs);
  const cwd = req?.cwd ? String(req.cwd) : undefined;

  if (!filePath) {
    return {
      id: reqId,
      ok: false,
      code: -1,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: false,
      canceled: false,
      error: 'Kein Dateipfad fuer start-process angegeben.',
    };
  }

  const directRes = await runDirectInstallerProcess(reqId, filePath, argumentList, cwd, timeoutMs);
  if (directRes) {
    return directRes;
  }

  const safeFile = escapeSingleQuotedPs(filePath);
  const safeArgs = escapeSingleQuotedPs(argumentList);
  const argClause = safeArgs ? `-ArgumentList '${safeArgs}'` : '';
  const psScript = `
    $ErrorActionPreference = 'Stop'
    try {
      $p = Start-Process -FilePath '${safeFile}' ${argClause} -PassThru
      if ($null -ne $p) {
        $p.WaitForExit()
        Write-Output "EXIT:$($p.ExitCode)"
      } else {
        Write-Output "EXIT:0"
      }
    } catch {
      Write-Output "ERR:$($_.Exception.Message)"
    }
  `;

  const res = await runPowerShell({
    id: reqId,
    script: psScript,
    cwd,
    timeoutMs,
  });

  if (res.aborted || res.canceled) {
    return {
      id: reqId,
      ok: false,
      code: -1,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: true,
      canceled: true,
      error: 'Vorgang abgebrochen.',
    };
  }

  if (res.timedOut) {
    return {
      id: reqId,
      ok: false,
      code: -1,
      stdout: res.stdout,
      stderr: res.stderr,
      timedOut: true,
      aborted: false,
      canceled: false,
      error: res.error || 'Zeitueberschreitung bei Start-Process.',
    };
  }

  const out = String(res.stdout || '').trim();
  const errLine = out.split(/\r?\n/).find((line) => line.startsWith('ERR:'));
  if (errLine) {
    const msg = errLine.slice(4).trim();
    const isCanceled = /abgebrochen|canceled|cancelled|1223/i.test(msg);
    return {
      id: reqId,
      ok: false,
      code: isCanceled ? 1223 : -1,
      stdout: out,
      stderr: msg,
      timedOut: false,
      aborted: false,
      canceled: isCanceled,
      error: msg,
    };
  }

  const exitMatch = out.match(/EXIT:(-?\d+)/);
  const exitCode = exitMatch ? Number.parseInt(exitMatch[1], 10) : res.code;
  const isCanceled = exitCode === 1602 || exitCode === 1223;
  const isSuccess = exitCode === 0 || exitCode === 3010;

  return {
    id: reqId,
    ok: isSuccess,
    code: exitCode,
    stdout: out,
    stderr: res.stderr || '',
    timedOut: false,
    aborted: false,
    canceled: isCanceled,
    error: isSuccess ? null : res.stderr || `ExitCode ${exitCode}`,
  };
}

async function handleRequestLine(rawLine: string, socket: Socket): Promise<void> {
  let req: WorkerRequest | null = null;
  try {
    const parsed: unknown = JSON.parse(stripBom(rawLine).trim());
    if (!isRecord(parsed)) {
      socket.end(`${JSON.stringify({ id: '', ok: false, code: -1, error: 'INVALID_JSON' })}\n`);
      return;
    }
    req = parsed;
  } catch {
    socket.end(`${JSON.stringify({ id: '', ok: false, code: -1, error: 'INVALID_JSON' })}\n`);
    return;
  }

  const reqId = String(req.id || '');
  const reqToken = String(req.token || '');
  if (!validateToken(token, reqToken)) {
    socket.end(`${JSON.stringify({ id: reqId, ok: false, code: -1, error: 'UNAUTHORIZED' })}\n`);
    return;
  }

  const action = String(req.action || '');
  if (action === 'ping') {
    socket.end(`${JSON.stringify({ id: reqId, ok: true, code: 0, stdout: 'PONG', stderr: '', pid: process.pid })}\n`);
    return;
  }

  if (action === 'shutdown') {
    socket.end(`${JSON.stringify({ id: reqId, ok: true, code: 0, stdout: 'BYE', stderr: '' })}\n`, () => {
      shutdownWorker(0);
    });
    return;
  }

  let response: WorkerResponse;
  if (action === 'exec') {
    response = await runExec(req);
  } else if (action === 'powershell') {
    response = await runPowerShell(req);
  } else if (action === 'start-process') {
    response = await runStartProcess(req);
  } else {
    response = { id: reqId, ok: false, code: -1, error: `UNKNOWN_ACTION:${action}` };
  }

  if (!socket.destroyed) {
    socket.end(`${JSON.stringify(response)}\n`);
  }
}

const pipePath = process.platform === 'win32' ? `\\\\.\\pipe\\${pipeName}` : path.join(cancelDir, `${pipeName}.sock`);

server = net.createServer((socket) => {
  let buf = '';
  let handled = false;
  socket.on('data', (chunk: Buffer | string) => {
    if (handled) return;
    buf += chunk.toString('utf8');
    const nl = buf.indexOf('\n');
    if (nl === -1) return;
    handled = true;
    const line = buf.slice(0, nl);
    void handleRequestLine(line, socket);
  });
  socket.on('error', () => {
    // Client-Abbruch ignorieren
  });
});

server.on('error', () => {
  shutdownWorker(1);
});

server.listen({ path: pipePath, readableAll: true, writableAll: true });
