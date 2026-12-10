import { type ChildProcess, execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { buildSafeSpawnSpec } from '../shared/cli-spawn-logic.ts';
import { waitForChildProcessExit } from './process-exit-watcher.ts';

export const PIPE_PREFIX = 'SoftwareKatalog_Elev_';

type ElevatedAction = 'ping' | 'exec' | 'powershell' | 'start-process' | 'shutdown';

export interface ResolveWorkerPathOptions {
  isPackaged?: boolean;
  resourcesPath?: string;
  appPath?: string;
  moduleDir?: string;
}

export interface ElevatedCommandPayloadParams {
  id?: string;
  token?: string;
  action?: ElevatedAction | string;
  command?: string;
  args?: readonly unknown[];
  script?: string;
  filePath?: string;
  argumentList?: string;
  cwd?: string;
  timeoutMs?: number;
  windowsHide?: boolean;
  shell?: boolean;
}

export interface ElevatedCommandPayload {
  id: string;
  token: string;
  action: ElevatedAction;
  timeoutMs: number;
  command?: string;
  args?: string[];
  cwd?: string;
  windowsHide?: boolean;
  shell?: boolean;
  script?: string;
  filePath?: string;
  argumentList?: string;
}

interface ParsedPipeMessage {
  id?: string;
  token?: string;
  action?: string;
  command?: string;
  args?: string[];
  script?: string;
  filePath?: string;
  argumentList?: string;
  cwd?: string;
  ok?: boolean;
  code?: number;
  stdout?: string;
  stderr?: string;
  timedOut?: boolean;
  aborted?: boolean;
  canceled?: boolean;
  notFound?: boolean;
  pid?: number | null;
  error?: string | null;
  [key: string]: unknown;
}

export type ParsedPipeMessageResult =
  | { valid: true; message: ParsedPipeMessage; error?: undefined }
  | { valid: false; error: string; message?: undefined };

export interface DirectExecOptions {
  signal?: AbortSignal | null;
  releaseSignal?: AbortSignal | null;
  timeoutMs?: number;
  cwd?: string;
  windowsHide?: boolean;
  shell?: boolean;
}

export interface DirectExecResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  releasedManually?: boolean;
  notFound: boolean;
  notElevated?: boolean;
  error: string | null;
  errorCode: string | null;
}

export interface DirectPowerShellOptions {
  signal?: AbortSignal | null;
  releaseSignal?: AbortSignal | null;
  timeoutMs?: number;
  cwd?: string;
  tempDir?: string;
}

export interface ElevatedPowerShellResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  canceled?: boolean;
  releasedManually?: boolean;
  notFound?: boolean;
  notElevated?: boolean;
  error: string | null;
  errorCode?: string | null;
}

export interface ElevatedStartProcessResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  canceled: boolean;
  releasedManually?: boolean;
  notElevated?: boolean;
  error: string | null;
}

interface LaunchWorkerParams {
  pipeName: string;
  token: string;
  workerPath: string;
  tempDir: string;
}

interface LaunchWorkerResult {
  success: boolean;
  workerPid?: number;
  canceled?: boolean;
  error?: string;
}

export type AdminSessionStatus = {
  mode: 'elevated' | 'active' | 'off';
  isProcessElevated: boolean;
  isSessionActive: boolean;
  canUseAdmin: boolean;
  workerPid: number | null;
  startedAt: number | null;
  supported: boolean;
};

export type StartAdminSessionResult = {
  success: boolean;
  alreadyElevated?: boolean;
  alreadyActive?: boolean;
  canceled?: boolean;
  error?: string;
  status: AdminSessionStatus;
};

export type StopAdminSessionResult = {
  success: boolean;
  alreadyStopped?: boolean;
  status: AdminSessionStatus;
};

interface PipeSocketLike {
  on: (event: string, listener: (...args: unknown[]) => void) => unknown;
  write: (data: string, encoding?: BufferEncoding) => unknown;
  destroy: () => unknown;
}

interface PipeRequestResult {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  canceled: boolean;
  releasedManually?: boolean;
  notFound: boolean;
  notElevated?: boolean;
  pid?: number | null;
  pipeErrorCode?: string;
  error: string | null;
}

export interface ConfigureElevatedHelperOptions {
  resolveWorkerPath?: () => string;
  onStatusChange?: (status: AdminSessionStatus) => void;
}

export interface CreateElevatedHelperDeps {
  platform?: NodeJS.Platform | string;
  tempDir?: string;
  resolveWorkerPath?: () => string;
  checkElevationFn?: () => Promise<boolean> | boolean;
  launchWorkerFn?: (params: LaunchWorkerParams) => Promise<LaunchWorkerResult>;
  connectPipeFn?: (pipePath: string) => PipeSocketLike;
  pipePathResolver?: (pipeName: string) => string;
  directExecFn?: (command: string, args?: string[], opts?: DirectExecOptions) => Promise<DirectExecResult>;
  directPowerShellFn?: (script: string, opts?: DirectPowerShellOptions) => Promise<ElevatedPowerShellResult>;
  directStartProcessFn?: (
    filePath: string,
    argumentList?: string,
    opts?: DirectPowerShellOptions
  ) => Promise<ElevatedStartProcessResult>;
  killPidFn?: (pid: number) => void;
  pingTimeoutMs?: number;
  pingIntervalMs?: number;
  randomBytesFn?: (size: number) => Buffer;
  onStatusChange?: (status: AdminSessionStatus) => void;
}

export interface ElevatedHelperService {
  configure: (options?: ConfigureElevatedHelperOptions) => void;
  subscribeStatus: (listener: (status: AdminSessionStatus) => void) => () => void;
  isProcessElevated: (opts?: { forceRefresh?: boolean }) => Promise<boolean>;
  getStatus: () => AdminSessionStatus;
  isSessionActive: () => boolean;
  startSession: () => Promise<StartAdminSessionResult>;
  stopSession: () => Promise<StopAdminSessionResult>;
  sendRequest: (
    payloadParams: ElevatedCommandPayloadParams,
    opts?: { signal?: AbortSignal | null; releaseSignal?: AbortSignal | null; timeoutMs?: number }
  ) => Promise<PipeRequestResult>;
  runCommandElevated: (command: string, args?: string[], opts?: DirectExecOptions) => Promise<DirectExecResult>;
  runPowerShellElevated: (script: string, opts?: DirectPowerShellOptions) => Promise<ElevatedPowerShellResult>;
  runStartProcessElevated: (
    filePath: string,
    argumentList?: string,
    opts?: DirectPowerShellOptions
  ) => Promise<ElevatedStartProcessResult>;
}

const VALID_ACTIONS = new Set<string>(['ping', 'exec', 'powershell', 'start-process', 'shutdown']);

function getErrorCode(err: unknown): string | null {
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

/**
 * Loest den Standardpfad zum Elevated-Worker fuer Dev-Modus (`src/main/elevated-worker.ts`)
 * und gepackten Build (`resources/elevated-worker.mjs`) auf.
 */
export function resolveDefaultWorkerPath({
  isPackaged = false,
  resourcesPath = process.resourcesPath || '',
  appPath = process.cwd(),
  moduleDir = '',
}: ResolveWorkerPathOptions = {}): string {
  const candidates = isPackaged
    ? [
        resourcesPath ? path.join(resourcesPath, 'elevated-worker.mjs') : '',
        appPath ? path.join(appPath, 'resources', 'elevated-worker.mjs') : '',
      ]
    : [
        appPath ? path.join(appPath, 'src', 'main', 'elevated-worker.ts') : '',
        moduleDir ? path.resolve(moduleDir, 'elevated-worker.ts') : '',
        moduleDir ? path.resolve(moduleDir, '../../src/main/elevated-worker.ts') : '',
        appPath ? path.join(appPath, 'out', 'worker', 'elevated-worker.mjs') : '',
      ];

  const filtered = candidates.filter(Boolean);
  for (const candidate of filtered) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Ignorieren
    }
  }
  return filtered[0] || path.resolve(process.cwd(), 'src', 'main', 'elevated-worker.ts');
}

/**
 * Erstellt den sauber gequoteten `cmd.exe`-Argument-String zum Starten des Node-Workers via `ELECTRON_RUN_AS_NODE=1`.
 */
export function buildWorkerLaunchArgString(execPath: string, workerPath: string, cfgPath: string): string {
  const sanitizePathArg = (val: string): string =>
    String(val || '')
      .replace(/[\r\n\0"]/g, '')
      .trim();
  const cleanExec = sanitizePathArg(execPath);
  const cleanWorker = sanitizePathArg(workerPath);
  const cleanCfg = sanitizePathArg(cfgPath);
  return `/d /s /c "set "ELECTRON_RUN_AS_NODE=1"&&"${cleanExec}" "${cleanWorker}" "${cleanCfg}""`;
}

function stripBom(text: unknown): string {
  return typeof text === 'string' && text.startsWith('\uFEFF') ? text.slice(1) : String(text || '');
}

function escapeSingleQuotedPs(value: string): string {
  return String(value || '').replace(/'/g, "''");
}

function killProcessTree(child: ChildProcess | null): void {
  if (!child) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true });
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
      spawn('taskkill', ['/PID', String(child.pid), '/F'], { shell: false, windowsHide: true });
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

/**
 * Erzeugt einen zufaelligen Named-Pipe-Namen fuer die aktuelle Admin-Sitzung.
 */
export function generatePipeName(randomBytesFn: (size: number) => Buffer = crypto.randomBytes): string {
  const bytes = randomBytesFn(16);
  return `${PIPE_PREFIX}${Buffer.from(bytes).toString('hex')}`;
}

/**
 * Erzeugt ein zufaelliges 256-Bit-Sitzungs-Token (64 Hex-Zeichen).
 */
export function generateSessionToken(randomBytesFn: (size: number) => Buffer = crypto.randomBytes): string {
  const bytes = randomBytesFn(32);
  return Buffer.from(bytes).toString('hex');
}

/**
 * Ermittelt den Plattform-spezifischen Pipe-/Socket-Pfad.
 */
export function getPipePath(pipeName: string, platform: string = process.platform): string {
  const cleanName = String(pipeName || '').trim();
  if (!cleanName) {
    throw new Error('Pipe-Name darf nicht leer sein.');
  }
  if (platform === 'win32') {
    return `\\\\.\\pipe\\${cleanName}`;
  }
  return path.join(os.tmpdir(), `${cleanName}.sock`);
}

/**
 * Vergleicht zwei Sitzungs-Tokens in konstanter Zeit via `crypto.timingSafeEqual`.
 */
export function validateSessionToken(expectedToken: unknown, providedToken: unknown): boolean {
  if (typeof expectedToken !== 'string' || typeof providedToken !== 'string') {
    return false;
  }
  if (!expectedToken || !providedToken) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedToken, 'utf8');
  const providedBuf = Buffer.from(providedToken, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Validiert und erstellt das kanonische Befehls-Payload fuer die Pipe-Uebertragung.
 */
export function buildElevatedCommandPayload({
  id = '',
  token = '',
  action = '',
  command = '',
  args = [],
  script = '',
  filePath = '',
  argumentList = '',
  cwd = '',
  timeoutMs = 0,
  windowsHide = true,
  shell = false,
}: ElevatedCommandPayloadParams = {}): ElevatedCommandPayload {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) {
    throw new Error('Sitzungs-Token darf nicht leer sein.');
  }
  const cleanAction = String(action || '').trim();
  if (!VALID_ACTIONS.has(cleanAction)) {
    throw new Error(`Ungueltige Aktion: "${cleanAction}".`);
  }

  const reqId = String(id || crypto.randomUUID()).trim();
  const normalizedTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.trunc(timeoutMs) : 0;

  const payload: ElevatedCommandPayload = {
    id: reqId,
    token: cleanToken,
    action: cleanAction as ElevatedAction,
    timeoutMs: normalizedTimeout,
  };

  if (cleanAction === 'exec') {
    const cleanCommand = String(command || '').trim();
    if (!cleanCommand) {
      throw new Error('Fuer Aktion "exec" ist ein Kommando erforderlich.');
    }
    payload.command = cleanCommand;
    payload.args = Array.isArray(args) ? args.map((a) => String(a ?? '')) : [];
    payload.cwd = cwd ? String(cwd) : '';
    payload.windowsHide = windowsHide !== false;
    payload.shell = Boolean(shell);
  } else if (cleanAction === 'powershell') {
    const cleanScript = String(script || '');
    if (!cleanScript.trim()) {
      throw new Error('Fuer Aktion "powershell" ist ein Skript erforderlich.');
    }
    payload.script = cleanScript;
    payload.cwd = cwd ? String(cwd) : '';
  } else if (cleanAction === 'start-process') {
    const cleanFilePath = String(filePath || '').trim();
    if (!cleanFilePath) {
      throw new Error('Fuer Aktion "start-process" ist ein Dateipfad erforderlich.');
    }
    payload.filePath = cleanFilePath;
    payload.argumentList = String(argumentList || '');
    payload.cwd = cwd ? String(cwd) : '';
  }

  return payload;
}

/**
 * Serialisiert eine Pipe-Nachricht als einzeiliges NDJSON (`\n`).
 */
export function serializePipeMessage(payload: Record<string, unknown> | ElevatedCommandPayload): string {
  return `${JSON.stringify(payload)}\n`;
}

/**
 * Parst eine empfangene NDJSON-Zeile aus der Pipe.
 */
export function parsePipeMessage(rawLine: string): ParsedPipeMessageResult {
  const clean = stripBom(String(rawLine || '')).trim();
  if (!clean) {
    return { valid: false, error: 'Leere Pipe-Nachricht.' };
  }
  try {
    const parsed: unknown = JSON.parse(clean);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { valid: false, error: 'Pipe-Nachricht ist kein JSON-Objekt.' };
    }
    return { valid: true, message: parsed as Record<string, unknown> };
  } catch (err: unknown) {
    return { valid: false, error: getErrorMessage(err, 'Ungueltiges JSON in Pipe-Nachricht.') };
  }
}

/**
 * Erkennt einen abgebrochenen UAC- oder Setup-Dialog anhand von Fehlermeldung oder ExitCode.
 */
export function isUacCanceledError(message: unknown, exitCode: number | null | undefined = null): boolean {
  if (exitCode === 1223 || exitCode === 1602) {
    return true;
  }
  const text = String(message || '');
  return /abgebrochen|canceled|cancelled|1223/i.test(text);
}

function defaultCheckElevation(platform: string): Promise<boolean> {
  if (platform !== 'win32') {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const cmd =
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)';
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', cmd],
      { windowsHide: true, timeout: 8000 },
      (err, stdout) => {
        if (err) {
          resolve(false);
          return;
        }
        resolve(
          String(stdout || '')
            .trim()
            .toLowerCase() === 'true'
        );
      }
    );
  });
}

async function defaultDirectExec(
  command: string,
  args: string[] = [],
  {
    signal = null,
    releaseSignal = null,
    timeoutMs = 45000,
    cwd = undefined,
    windowsHide = true,
    shell = undefined,
  }: DirectExecOptions = {}
): Promise<DirectExecResult> {
  const cleanCommand = String(command || '').trim();
  if (!cleanCommand) {
    return {
      code: -1,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: false,
      notFound: true,
      error: 'Kein Kommando angegeben.',
      errorCode: 'EINVAL',
    };
  }
  if (signal?.aborted) {
    return {
      code: -1,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: true,
      notFound: false,
      error: 'Abgebrochen.',
      errorCode: 'ABORT_ERR',
    };
  }
  if (releaseSignal?.aborted) {
    return {
      code: 0,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: false,
      releasedManually: true,
      notFound: false,
      error: null,
      errorCode: null,
    };
  }

  const spec = buildSafeSpawnSpec(cleanCommand, Array.isArray(args) ? args : [], {
    platform: process.platform,
    shell: Boolean(shell),
  });
  let child: ChildProcess;
  try {
    child = spawn(spec.command, spec.args, {
      windowsHide,
      cwd,
      ...spec.spawnOptions,
    });
  } catch (err: unknown) {
    const errCode = getErrorCode(err);
    return {
      code: -1,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: false,
      notFound: errCode === 'ENOENT',
      error: getErrorMessage(err, 'Prozess konnte nicht gestartet werden.'),
      errorCode: errCode,
    };
  }

  const outcome = await waitForChildProcessExit(child, {
    signal,
    releaseSignal,
    timeoutMs,
    onAbortKill: () => killProcessTree(child),
    onTimeoutKill: () => killProcessTree(child),
  });
  return {
    code: outcome.code,
    stdout: outcome.stdout,
    stderr: outcome.stderr,
    timedOut: outcome.timedOut,
    aborted: outcome.aborted,
    releasedManually: outcome.releasedManually,
    notFound: outcome.notFound,
    error: outcome.error,
    errorCode: outcome.errorCode,
  };
}

async function defaultDirectPowerShell(
  script: string,
  {
    signal = null,
    releaseSignal = null,
    timeoutMs = 45000,
    cwd = undefined,
    tempDir = os.tmpdir(),
  }: DirectPowerShellOptions = {}
): Promise<ElevatedPowerShellResult> {
  const fullScript = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    String(script || ''),
  ].join('\n');
  const tempFile = path.join(tempDir, `sk_elev_direct_${Date.now()}_${Math.random().toString(36).slice(2)}.ps1`);
  try {
    await fs.promises.writeFile(tempFile, `\uFEFF${fullScript}`, 'utf-8');
    return await defaultDirectExec(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tempFile],
      { signal, releaseSignal, timeoutMs, cwd, windowsHide: true, shell: false }
    );
  } finally {
    try {
      if (fs.existsSync(tempFile)) await fs.promises.unlink(tempFile);
    } catch {
      // Ignorieren
    }
  }
}

async function defaultDirectStartProcess(
  filePath: string,
  argumentList = '',
  {
    signal = null,
    releaseSignal = null,
    timeoutMs = 30 * 60 * 1000,
    cwd = undefined,
    tempDir = os.tmpdir(),
  }: DirectPowerShellOptions = {}
): Promise<ElevatedStartProcessResult> {
  if (signal?.aborted) {
    return {
      code: -1,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: true,
      canceled: true,
      error: 'Vorgang abgebrochen.',
    };
  }
  if (releaseSignal?.aborted) {
    return {
      code: 0,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: false,
      canceled: false,
      releasedManually: true,
      error: null,
    };
  }

  // Already elevated: spawn .exe / msiexec.exe directly with stdio: 'ignore' so no pipes are inherited by target apps
  if (isDirectSpawnableExecutable(filePath)) {
    try {
      const child = spawn(filePath, splitWindowsArgString(argumentList), {
        shell: false,
        windowsHide: false,
        stdio: 'ignore',
        cwd,
      });
      const outcome = await waitForChildProcessExit(child, {
        signal,
        releaseSignal,
        timeoutMs,
        onAbortKill: () => killSingleProcess(child),
        onTimeoutKill: () => killSingleProcess(child),
      });
      if (!outcome.notFound) {
        if (outcome.aborted) {
          return {
            code: -1,
            stdout: '',
            stderr: '',
            timedOut: false,
            aborted: true,
            canceled: true,
            error: 'Vorgang abgebrochen.',
          };
        }
        if (outcome.releasedManually) {
          return {
            code: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            aborted: false,
            canceled: false,
            releasedManually: true,
            error: null,
          };
        }
        if (outcome.timedOut) {
          return {
            code: -1,
            stdout: outcome.stdout,
            stderr: outcome.stderr,
            timedOut: true,
            aborted: false,
            canceled: false,
            error: outcome.error,
          };
        }
        const exitCode = outcome.code;
        const canceled = exitCode === 1602 || exitCode === 1223;
        return {
          code: exitCode,
          stdout: `EXIT:${exitCode}`,
          stderr: outcome.stderr || '',
          timedOut: false,
          aborted: false,
          canceled,
          error:
            exitCode === 0 || exitCode === 3010 || exitCode === 1641 ? null : outcome.error || `ExitCode ${exitCode}`,
        };
      }
    } catch {
      // Fallback to PowerShell Start-Process below
    }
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

  const res = await defaultDirectPowerShell(psScript, { signal, releaseSignal, timeoutMs, cwd, tempDir });
  if (res.aborted) {
    return {
      code: -1,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: true,
      canceled: true,
      error: 'Vorgang abgebrochen.',
    };
  }
  if (res.releasedManually) {
    return {
      code: 0,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: false,
      canceled: false,
      releasedManually: true,
      error: null,
    };
  }
  if (res.timedOut) {
    return {
      code: -1,
      stdout: res.stdout,
      stderr: res.stderr,
      timedOut: true,
      aborted: false,
      canceled: false,
      error: res.error,
    };
  }
  const out = String(res.stdout || '').trim();
  const errLine = out.split(/\r?\n/).find((line) => line.startsWith('ERR:'));
  if (errLine) {
    const msg = errLine.slice(4).trim();
    const canceled = isUacCanceledError(msg);
    return {
      code: canceled ? 1223 : -1,
      stdout: out,
      stderr: msg,
      timedOut: false,
      aborted: false,
      canceled,
      error: msg,
    };
  }
  const exitMatch = out.match(/EXIT:(-?\d+)/);
  const exitCode = exitMatch ? Number.parseInt(exitMatch[1], 10) : res.code;
  const canceled = exitCode === 1602 || exitCode === 1223;
  return {
    code: exitCode,
    stdout: out,
    stderr: res.stderr || '',
    timedOut: false,
    aborted: false,
    canceled,
    error: exitCode === 0 || exitCode === 3010 ? null : res.stderr || `ExitCode ${exitCode}`,
  };
}

async function defaultLaunchWorker({
  pipeName,
  token,
  workerPath,
  tempDir,
}: LaunchWorkerParams): Promise<LaunchWorkerResult> {
  if (!workerPath || !fs.existsSync(workerPath)) {
    return { success: false, error: `Elevated-Worker-Skript nicht gefunden: ${workerPath}` };
  }

  const cfgPath = path.join(tempDir, `sk_elev_cfg_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.json`);
  const cfgPayload = {
    pipeName,
    token,
    parentPid: process.pid,
    cancelDir: tempDir,
  };

  try {
    await fs.promises.writeFile(cfgPath, JSON.stringify(cfgPayload), { encoding: 'utf8', mode: 0o600 });
  } catch (err: unknown) {
    return {
      success: false,
      error: `Konfigurationsdatei konnte nicht geschrieben werden: ${getErrorMessage(err, 'Unbekannter Fehler')}`,
    };
  }

  const cmdArgs = buildWorkerLaunchArgString(process.execPath, workerPath, cfgPath);
  const launcherScript = `
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $OutputEncoding = [System.Text.Encoding]::UTF8
    $ErrorActionPreference = 'Stop'
    try {
      $p = Start-Process -FilePath 'cmd.exe' -ArgumentList '${escapeSingleQuotedPs(cmdArgs)}' -Verb RunAs -WindowStyle Hidden -PassThru -ErrorAction Stop
      Write-Output "SK_ELEV_PID:$($p.Id)"
    } catch {
      Write-Output "SK_ELEV_ERR:$($_.Exception.Message)"
    }
  `;

  const encoded = Buffer.from(launcherScript, 'utf16le').toString('base64');
  const res = await defaultDirectExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    timeoutMs: 120000,
    windowsHide: true,
    shell: false,
  });

  const combined = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  const errMatch = combined.match(/SK_ELEV_ERR:(.*)/);
  if (errMatch) {
    try {
      if (fs.existsSync(cfgPath)) await fs.promises.unlink(cfgPath);
    } catch {
      // Ignorieren
    }
    const msg = errMatch[1].trim();
    const canceled = isUacCanceledError(msg, res.code);
    return {
      success: false,
      canceled,
      error: canceled ? 'UAC-Abfrage wurde abgebrochen.' : msg,
    };
  }

  const pidMatch = combined.match(/SK_ELEV_PID:(\d+)/);
  if (pidMatch) {
    return {
      success: true,
      workerPid: Number.parseInt(pidMatch[1], 10),
    };
  }

  try {
    if (fs.existsSync(cfgPath)) await fs.promises.unlink(cfgPath);
  } catch {
    // Ignorieren
  }

  const canceled = isUacCanceledError(combined, res.code);
  return {
    success: false,
    canceled,
    error: canceled ? 'UAC-Abfrage wurde abgebrochen.' : combined || 'Admin-Worker konnte nicht gestartet werden.',
  };
}

/**
 * Erzeugt eine isolierte Instanz des sitzungsbasierten Admin-Helper-Services.
 */
export function createElevatedHelperService(deps: CreateElevatedHelperDeps = {}): ElevatedHelperService {
  const platform = deps.platform ?? process.platform;
  const tempDir = deps.tempDir || os.tmpdir();
  let resolveWorkerPath =
    typeof deps.resolveWorkerPath === 'function'
      ? deps.resolveWorkerPath
      : () => resolveDefaultWorkerPath({ appPath: process.cwd() });

  const checkElevationFn =
    typeof deps.checkElevationFn === 'function' ? deps.checkElevationFn : () => defaultCheckElevation(platform);
  const launchWorkerFn = typeof deps.launchWorkerFn === 'function' ? deps.launchWorkerFn : defaultLaunchWorker;
  const connectPipeFn: (pipePath: string) => PipeSocketLike =
    typeof deps.connectPipeFn === 'function'
      ? deps.connectPipeFn
      : (pipePath) => net.createConnection(pipePath) as unknown as PipeSocketLike;
  const pipePathResolver =
    typeof deps.pipePathResolver === 'function'
      ? deps.pipePathResolver
      : (pipeName: string) => getPipePath(pipeName, platform);
  const directExecFn = typeof deps.directExecFn === 'function' ? deps.directExecFn : defaultDirectExec;
  const directPowerShellFn =
    typeof deps.directPowerShellFn === 'function'
      ? deps.directPowerShellFn
      : (script: string, opts?: DirectPowerShellOptions) => defaultDirectPowerShell(script, { ...opts, tempDir });
  const directStartProcessFn =
    typeof deps.directStartProcessFn === 'function'
      ? deps.directStartProcessFn
      : (filePath: string, argumentList?: string, opts?: DirectPowerShellOptions) =>
          defaultDirectStartProcess(filePath, argumentList, { ...opts, tempDir });
  const killPidFn =
    typeof deps.killPidFn === 'function'
      ? deps.killPidFn
      : (pid: number) => {
          if (platform === 'win32' && pid > 0) {
            try {
              spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { shell: false, windowsHide: true });
            } catch {
              // Ignorieren
            }
          }
        };

  const pingTimeoutMs =
    typeof deps.pingTimeoutMs === 'number' && Number.isFinite(deps.pingTimeoutMs) ? deps.pingTimeoutMs : 10000;
  const pingIntervalMs =
    typeof deps.pingIntervalMs === 'number' && Number.isFinite(deps.pingIntervalMs) ? deps.pingIntervalMs : 150;
  const randomBytesFn = typeof deps.randomBytesFn === 'function' ? deps.randomBytesFn : crypto.randomBytes;

  let cachedProcessElevated: boolean | null = null;
  let elevationPromise: Promise<boolean> | null = null;
  let sessionActive = false;
  let activePipeName = '';
  let activeToken = '';
  let workerPid: number | null = null;
  let startedAt: number | null = null;
  let startPromise: Promise<StartAdminSessionResult> | null = null;
  let lastNotifiedSignature = '';
  const statusListeners = new Set<(status: AdminSessionStatus) => void>();
  if (typeof deps.onStatusChange === 'function') {
    statusListeners.add(deps.onStatusChange);
  }

  function getStatus(): AdminSessionStatus {
    const elevated = cachedProcessElevated === true;
    const mode: AdminSessionStatus['mode'] = elevated ? 'elevated' : sessionActive ? 'active' : 'off';
    return {
      mode,
      isProcessElevated: elevated,
      isSessionActive: !elevated && sessionActive,
      canUseAdmin: elevated || sessionActive,
      workerPid: !elevated && sessionActive ? workerPid : null,
      startedAt: !elevated && sessionActive ? startedAt : null,
      supported: platform === 'win32',
    };
  }

  function notifyStatusChange(): void {
    const status = getStatus();
    const signature = JSON.stringify([status.mode, status.workerPid, status.supported]);
    if (signature === lastNotifiedSignature) return;
    lastNotifiedSignature = signature;
    for (const listener of statusListeners) {
      try {
        listener(status);
      } catch {
        // Listener-Fehler isolieren
      }
    }
  }

  function resetSessionState(): void {
    const wasActive = sessionActive;
    sessionActive = false;
    activePipeName = '';
    activeToken = '';
    workerPid = null;
    startedAt = null;
    if (wasActive) {
      notifyStatusChange();
    }
  }

  function configure(options: ConfigureElevatedHelperOptions = {}): void {
    if (typeof options.resolveWorkerPath === 'function') {
      resolveWorkerPath = options.resolveWorkerPath;
    }
    if (typeof options.onStatusChange === 'function') {
      statusListeners.add(options.onStatusChange);
    }
  }

  function subscribeStatus(listener: (status: AdminSessionStatus) => void): () => void {
    if (typeof listener !== 'function') return () => {};
    statusListeners.add(listener);
    return () => {
      statusListeners.delete(listener);
    };
  }

  async function isProcessElevated({ forceRefresh = false }: { forceRefresh?: boolean } = {}): Promise<boolean> {
    if (platform !== 'win32') {
      cachedProcessElevated = false;
      return false;
    }
    if (!forceRefresh && cachedProcessElevated !== null) {
      return cachedProcessElevated;
    }
    if (!forceRefresh && elevationPromise) {
      return elevationPromise;
    }
    elevationPromise = Promise.resolve(checkElevationFn())
      .then((val) => {
        cachedProcessElevated = Boolean(val);
        notifyStatusChange();
        return cachedProcessElevated;
      })
      .catch(() => {
        cachedProcessElevated = false;
        return false;
      })
      .finally(() => {
        elevationPromise = null;
      });
    return elevationPromise;
  }

  function isSessionActive(): boolean {
    return (
      platform === 'win32' && cachedProcessElevated !== true && sessionActive && Boolean(activePipeName && activeToken)
    );
  }

  function getCancelFlagPath(pipeName: string, reqId: string): string {
    const safeId = String(reqId || '').replace(/[^A-Za-z0-9_.-]/g, '_');
    return path.join(tempDir, `sk_elev_cancel_${pipeName}_${safeId}.flag`);
  }

  function mapPipeMessageToResult(msg: Record<string, unknown>): PipeRequestResult {
    const ok = Boolean(msg.ok);
    const rawCode = msg.code;
    const code = typeof rawCode === 'number' && Number.isFinite(rawCode) ? rawCode : ok ? 0 : -1;
    const rawPid = msg.pid;
    const pid = typeof rawPid === 'number' && Number.isFinite(rawPid) ? rawPid : null;
    return {
      ok,
      code,
      stdout: stripBom(typeof msg.stdout === 'string' ? msg.stdout : ''),
      stderr: stripBom(typeof msg.stderr === 'string' ? msg.stderr : ''),
      timedOut: Boolean(msg.timedOut),
      aborted: Boolean(msg.aborted),
      canceled: Boolean(msg.canceled),
      notFound: Boolean(msg.notFound),
      pid,
      error: typeof msg.error === 'string' && msg.error ? msg.error : null,
    };
  }

  function sendPipeRaw(
    pipeName: string,
    token: string,
    payloadParams: ElevatedCommandPayloadParams,
    {
      signal = null,
      releaseSignal = null,
      timeoutMs = 0,
    }: { signal?: AbortSignal | null; releaseSignal?: AbortSignal | null; timeoutMs?: number } = {}
  ): Promise<PipeRequestResult> {
    const payload = buildElevatedCommandPayload({ ...payloadParams, token });
    const serialized = serializePipeMessage(payload);
    const pipePath = pipePathResolver(pipeName);

    if (signal?.aborted) {
      return Promise.resolve({
        ok: false,
        code: -1,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: true,
        canceled: true,
        notFound: false,
        error: 'Vorgang abgebrochen.',
      });
    }

    if (releaseSignal?.aborted) {
      return Promise.resolve({
        ok: true,
        code: 0,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: false,
        canceled: false,
        releasedManually: true,
        notFound: false,
        error: null,
      });
    }

    return new Promise((resolve) => {
      let settled = false;
      let buffer = '';
      let timer: ReturnType<typeof setTimeout> | null = null;
      let socket: PipeSocketLike | null = null;

      const finish = (result: PipeRequestResult): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        if (releaseSignal) releaseSignal.removeEventListener('abort', onRelease);
        try {
          socket?.destroy();
        } catch {
          // Ignorieren
        }
        resolve(result);
      };

      const onAbort = (): void => {
        try {
          const flagPath = getCancelFlagPath(pipeName, payload.id);
          fs.writeFileSync(flagPath, '1', 'utf8');
        } catch {
          // Ignorieren
        }
        finish({
          ok: false,
          code: -1,
          stdout: '',
          stderr: '',
          timedOut: false,
          aborted: true,
          canceled: true,
          notFound: false,
          error: 'Vorgang abgebrochen.',
        });
      };

      const onRelease = (): void => {
        finish({
          ok: true,
          code: 0,
          stdout: '',
          stderr: '',
          timedOut: false,
          aborted: false,
          canceled: false,
          releasedManually: true,
          notFound: false,
          error: null,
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
          finish({
            ok: false,
            code: -1,
            stdout: '',
            stderr: '',
            timedOut: true,
            aborted: false,
            canceled: false,
            notFound: false,
            error: `Zeitueberschreitung nach ${timeoutMs} ms.`,
          });
        }, timeoutMs);
      }

      try {
        socket = connectPipeFn(pipePath);
      } catch (err: unknown) {
        finish({
          ok: false,
          code: -1,
          stdout: '',
          stderr: '',
          timedOut: false,
          aborted: false,
          canceled: false,
          notFound: false,
          pipeErrorCode: getErrorCode(err) || 'EPIPE',
          error: getErrorMessage(err, 'Pipe-Verbindung fehlgeschlagen.'),
        });
        return;
      }

      socket.on('connect', () => {
        try {
          socket?.write(serialized, 'utf8');
        } catch (err: unknown) {
          finish({
            ok: false,
            code: -1,
            stdout: '',
            stderr: '',
            timedOut: false,
            aborted: false,
            canceled: false,
            notFound: false,
            pipeErrorCode: getErrorCode(err) || 'EPIPE',
            error: getErrorMessage(err, 'Pipe-Schreibfehler.'),
          });
        }
      });

      socket.on('data', (chunk: unknown) => {
        if (Buffer.isBuffer(chunk)) {
          buffer += chunk.toString('utf8');
        } else {
          buffer += String(chunk ?? '');
        }
        const nlIndex = buffer.indexOf('\n');
        if (nlIndex === -1) return;
        const line = buffer.slice(0, nlIndex);
        const parsed = parsePipeMessage(line);
        if (!parsed.valid) {
          finish({
            ok: false,
            code: -1,
            stdout: '',
            stderr: '',
            timedOut: false,
            aborted: false,
            canceled: false,
            notFound: false,
            error: ('error' in parsed && parsed.error) || 'Ungueltige Pipe-Nachricht.',
          });
          return;
        }
        finish(mapPipeMessageToResult(parsed.message));
      });

      socket.on('error', (err: unknown) => {
        finish({
          ok: false,
          code: -1,
          stdout: '',
          stderr: '',
          timedOut: false,
          aborted: false,
          canceled: false,
          notFound: false,
          pipeErrorCode: getErrorCode(err) || 'EPIPE',
          error: getErrorMessage(err, 'Pipe-Verbindungsfehler.'),
        });
      });

      socket.on('close', () => {
        if (settled) return;
        if (buffer.trim()) {
          const parsed = parsePipeMessage(buffer);
          if (parsed.valid) {
            finish(mapPipeMessageToResult(parsed.message));
            return;
          }
        }
        finish({
          ok: false,
          code: -1,
          stdout: '',
          stderr: '',
          timedOut: false,
          aborted: false,
          canceled: false,
          notFound: false,
          pipeErrorCode: 'EPIPE',
          error: 'Pipe-Verbindung unerwartet geschlossen.',
        });
      });
    });
  }

  async function waitForPipeReady(
    pipeName: string,
    token: string
  ): Promise<{ ok: boolean; pid?: number | null; error?: string | null }> {
    const deadline = Date.now() + pingTimeoutMs;
    while (Date.now() < deadline) {
      const res = await sendPipeRaw(pipeName, token, { action: 'ping' }, { timeoutMs: 1500 });
      if (res.ok && res.stdout.trim() === 'PONG') {
        return res;
      }
      if (res.error === 'UNAUTHORIZED') {
        return res;
      }
      await new Promise((r) => setTimeout(r, pingIntervalMs));
    }
    return { ok: false, error: 'Admin-Helper-Pipe hat nicht rechtzeitig geantwortet.' };
  }

  async function sendRequest(
    payloadParams: ElevatedCommandPayloadParams,
    {
      signal = null,
      releaseSignal = null,
      timeoutMs = 0,
    }: { signal?: AbortSignal | null; releaseSignal?: AbortSignal | null; timeoutMs?: number } = {}
  ): Promise<PipeRequestResult> {
    if (!isSessionActive()) {
      return {
        ok: false,
        code: -1,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: false,
        canceled: false,
        notFound: false,
        notElevated: true,
        error: 'Keine aktive Admin-Sitzung.',
      };
    }

    const res = await sendPipeRaw(activePipeName, activeToken, payloadParams, { signal, releaseSignal, timeoutMs });
    if (res.pipeErrorCode === 'ENOENT' || res.pipeErrorCode === 'EPIPE' || res.pipeErrorCode === 'ECONNREFUSED') {
      resetSessionState();
      return {
        ...res,
        notElevated: true,
      };
    }
    return res;
  }

  async function startSession(): Promise<StartAdminSessionResult> {
    if (platform !== 'win32') {
      return {
        success: false,
        error: 'Admin-Sitzung wird nur unter Windows unterstuetzt.',
        status: getStatus(),
      };
    }

    if (await isProcessElevated()) {
      return {
        success: true,
        alreadyElevated: true,
        status: getStatus(),
      };
    }

    if (startPromise) {
      return startPromise;
    }

    startPromise = (async (): Promise<StartAdminSessionResult> => {
      if (isSessionActive()) {
        const pingRes = await sendPipeRaw(activePipeName, activeToken, { action: 'ping' }, { timeoutMs: 2000 });
        if (pingRes.ok) {
          return { success: true, alreadyActive: true, status: getStatus() };
        }
        resetSessionState();
      }

      const pipeName = generatePipeName(randomBytesFn);
      const token = generateSessionToken(randomBytesFn);
      const workerPath = resolveWorkerPath();

      const launchRes = await launchWorkerFn({ pipeName, token, workerPath, tempDir });
      if (!launchRes?.success) {
        resetSessionState();
        return {
          success: false,
          canceled: Boolean(launchRes?.canceled),
          error: launchRes?.error || 'Admin-Sitzung konnte nicht gestartet werden.',
          status: getStatus(),
        };
      }

      const readyRes = await waitForPipeReady(pipeName, token);
      if (!readyRes.ok) {
        if (launchRes.workerPid) {
          killPidFn(launchRes.workerPid);
        }
        resetSessionState();
        return {
          success: false,
          error: readyRes.error || 'Verbindung zum Admin-Helper fehlgeschlagen.',
          status: getStatus(),
        };
      }

      sessionActive = true;
      activePipeName = pipeName;
      activeToken = token;
      workerPid = readyRes.pid || launchRes.workerPid || null;
      startedAt = Date.now();
      notifyStatusChange();

      return {
        success: true,
        status: getStatus(),
      };
    })().finally(() => {
      startPromise = null;
    });

    return startPromise;
  }

  async function stopSession(): Promise<StopAdminSessionResult> {
    if (!sessionActive) {
      return { success: true, alreadyStopped: true, status: getStatus() };
    }

    const prevPipeName = activePipeName;
    const prevToken = activeToken;
    const prevPid = workerPid;

    try {
      if (prevPipeName && prevToken) {
        await sendPipeRaw(prevPipeName, prevToken, { action: 'shutdown' }, { timeoutMs: 3000 });
      }
    } catch {
      // Fallback ueber PID
    } finally {
      resetSessionState();
    }

    if (prevPid) {
      killPidFn(prevPid);
    }

    return { success: true, status: getStatus() };
  }

  async function runCommandElevated(
    command: string,
    args: string[] = [],
    opts: DirectExecOptions = {}
  ): Promise<DirectExecResult> {
    if (await isProcessElevated()) {
      return directExecFn(command, args, opts);
    }
    if (!isSessionActive()) {
      return {
        code: -1,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: Boolean(opts?.signal?.aborted),
        notFound: false,
        notElevated: true,
        error: 'Keine aktive Admin-Sitzung.',
        errorCode: null,
      };
    }

    const res = await sendRequest(
      {
        action: 'exec',
        command,
        args,
        cwd: opts?.cwd || '',
        timeoutMs: opts?.timeoutMs ?? 45000,
        windowsHide: opts?.windowsHide ?? true,
        shell: Boolean(opts?.shell),
      },
      {
        signal: opts?.signal || null,
        releaseSignal: opts?.releaseSignal || null,
        timeoutMs: opts?.timeoutMs ? opts.timeoutMs + 5000 : 0,
      }
    );

    return {
      code: res.code ?? -1,
      stdout: res.stdout || '',
      stderr: res.stderr || '',
      timedOut: Boolean(res.timedOut),
      aborted: Boolean(res.aborted),
      releasedManually: Boolean(res.releasedManually),
      notFound: Boolean(res.notFound),
      notElevated: Boolean(res.notElevated),
      error: res.error || null,
      errorCode: res.notFound ? 'ENOENT' : res.timedOut ? 'ETIMEDOUT' : res.aborted ? 'ABORT_ERR' : null,
    };
  }

  async function runPowerShellElevated(
    script: string,
    opts: DirectPowerShellOptions = {}
  ): Promise<ElevatedPowerShellResult> {
    if (await isProcessElevated()) {
      return directPowerShellFn(script, opts);
    }
    if (!isSessionActive()) {
      return {
        code: -1,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: Boolean(opts?.signal?.aborted),
        canceled: false,
        notElevated: true,
        error: 'Keine aktive Admin-Sitzung.',
      };
    }

    const res = await sendRequest(
      {
        action: 'powershell',
        script,
        cwd: opts?.cwd || '',
        timeoutMs: opts?.timeoutMs ?? 15 * 60 * 1000,
      },
      { signal: opts?.signal || null, timeoutMs: opts?.timeoutMs ? opts.timeoutMs + 5000 : 0 }
    );

    return {
      code: res.code ?? -1,
      stdout: res.stdout || '',
      stderr: res.stderr || '',
      timedOut: Boolean(res.timedOut),
      aborted: Boolean(res.aborted),
      canceled: Boolean(res.canceled),
      notElevated: Boolean(res.notElevated),
      error: res.error || null,
    };
  }

  async function runStartProcessElevated(
    filePath: string,
    argumentList = '',
    opts: DirectPowerShellOptions = {}
  ): Promise<ElevatedStartProcessResult> {
    if (await isProcessElevated()) {
      return directStartProcessFn(filePath, argumentList, opts);
    }
    if (!isSessionActive()) {
      return {
        code: -1,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: Boolean(opts?.signal?.aborted),
        canceled: false,
        notElevated: true,
        error: 'Keine aktive Admin-Sitzung.',
      };
    }

    const res = await sendRequest(
      {
        action: 'start-process',
        filePath,
        argumentList,
        cwd: opts?.cwd || '',
        timeoutMs: opts?.timeoutMs ?? 30 * 60 * 1000,
      },
      {
        signal: opts?.signal || null,
        releaseSignal: opts?.releaseSignal || null,
        timeoutMs: opts?.timeoutMs ? opts.timeoutMs + 5000 : 0,
      }
    );

    return {
      code: res.code ?? -1,
      stdout: res.stdout || '',
      stderr: res.stderr || '',
      timedOut: Boolean(res.timedOut),
      aborted: Boolean(res.aborted),
      canceled: Boolean(res.canceled),
      releasedManually: Boolean(res.releasedManually),
      notElevated: Boolean(res.notElevated),
      error: res.error || null,
    };
  }

  return {
    configure,
    subscribeStatus,
    isProcessElevated,
    getStatus,
    isSessionActive,
    startSession,
    stopSession,
    sendRequest,
    runCommandElevated,
    runPowerShellElevated,
    runStartProcessElevated,
  };
}

const defaultService = createElevatedHelperService();

export const configureElevatedHelper = (options?: ConfigureElevatedHelperOptions): void =>
  defaultService.configure(options);
export const isProcessElevated = (opts?: { forceRefresh?: boolean }): Promise<boolean> =>
  defaultService.isProcessElevated(opts);
export const getAdminSessionStatus = (): AdminSessionStatus => defaultService.getStatus();
export const isAdminSessionActive = (): boolean => defaultService.isSessionActive();
export const startAdminSession = (): Promise<StartAdminSessionResult> => defaultService.startSession();
export const stopAdminSession = (): Promise<StopAdminSessionResult> => defaultService.stopSession();
export const runCommandElevated = (
  command: string,
  args?: string[],
  opts?: DirectExecOptions
): Promise<DirectExecResult> => defaultService.runCommandElevated(command, args, opts);
export const runPowerShellElevated = (
  script: string,
  opts?: DirectPowerShellOptions
): Promise<ElevatedPowerShellResult> => defaultService.runPowerShellElevated(script, opts);
export const runStartProcessElevated = (
  filePath: string,
  argumentList?: string,
  opts?: DirectPowerShellOptions
): Promise<ElevatedStartProcessResult> => defaultService.runStartProcessElevated(filePath, argumentList, opts);
