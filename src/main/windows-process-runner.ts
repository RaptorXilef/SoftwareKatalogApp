import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { shouldKillProcessOnCancel } from '../shared/installer-watch-logic.ts';
import { extractVersion } from '../shared/version.ts';
import { isAdminSessionActive, isProcessElevated, runStartProcessElevated } from './elevated-helper.ts';
import { waitForChildProcessExit } from './process-exit-watcher.ts';

export interface PowerShellRunOptions {
  signal?: AbortSignal | null;
  releaseSignal?: AbortSignal | null;
  asTempFile?: boolean;
  timeoutMs?: number;
  killProcessTreeOnAbort?: boolean;
  onStdout?: ((chunk: string) => void) | null;
}

export interface PowerShellRunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  aborted?: boolean;
  releasedManually?: boolean;
}

export interface RunProcessAndGetExitCodeOptions {
  signal?: AbortSignal | null;
  releaseSignal?: AbortSignal | null;
  interactive?: boolean;
  onPid?: ((pid: number) => void) | null;
}

export interface ProcessExitResult {
  aborted: boolean;
  releasedManually?: boolean;
  error: string | null;
  exitCode: number;
  pid?: number | null;
}

function terminateProcessTree(child: ChildProcess | null): void {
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

function terminateSinglePid(pid: number | null | undefined): void {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/PID', String(pid), '/F'], { shell: false, windowsHide: true });
    } catch {
      // Ignorieren
    }
    return;
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // Ignorieren
  }
}

function terminateSingleProcess(child: ChildProcess | null): void {
  if (!child) return;
  if (child.pid) {
    terminateSinglePid(child.pid);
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
 * Fuehrt ein PowerShell-Skript mit UTF-8-Output, optionalem Timeout, AbortSignal und
 * non-blocking Exit-Erkennung (`'exit'` + kurzer Drain-Frist statt endlosem `'close'`) aus.
 */
export async function runPowerShell(
  script: string,
  {
    signal = null,
    releaseSignal = null,
    asTempFile = false,
    timeoutMs = 0,
    killProcessTreeOnAbort = true,
    onStdout = null,
  }: PowerShellRunOptions = {}
): Promise<PowerShellRunResult> {
  if (signal?.aborted) {
    return { code: -1, stdout: '', stderr: '', aborted: true };
  }
  if (releaseSignal?.aborted) {
    return { code: 0, stdout: '', stderr: '', releasedManually: true };
  }

  let tempFile: string | null = null;
  let args: string[];

  if (asTempFile) {
    tempFile = path.join(app.getPath('temp'), `sk_ps_${Date.now()}_${Math.random().toString(36).slice(2)}.ps1`);
    await fs.promises.writeFile(tempFile, `\uFEFF${script}`, 'utf-8');
    args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tempFile];
  } else {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded];
  }

  try {
    const child = spawn('powershell.exe', args, { shell: false, windowsHide: true });
    const outcome = await waitForChildProcessExit(child, {
      signal,
      releaseSignal,
      timeoutMs,
      onStdout,
      onAbortKill: () => {
        if (killProcessTreeOnAbort) {
          terminateProcessTree(child);
        } else {
          terminateSingleProcess(child);
        }
      },
      onTimeoutKill: () => {
        if (killProcessTreeOnAbort) {
          terminateProcessTree(child);
        } else {
          terminateSingleProcess(child);
        }
      },
      onReleaseDetach: () => {
        // Only close our PowerShell watcher process; never kill the installer or target app
        terminateSingleProcess(child);
      },
    });
    return {
      code: outcome.code,
      stdout: outcome.stdout.trim(),
      stderr: outcome.stderr.trim(),
      timedOut: outcome.timedOut,
      aborted: outcome.aborted,
      releasedManually: outcome.releasedManually,
    };
  } finally {
    if (tempFile) {
      const fileToDelete = tempFile;
      tempFile = null;
      fs.promises.unlink(fileToDelete).catch(() => {
        // Ignorieren
      });
    }
  }
}

/**
 * Startet eine ausfuehrbare Datei (oder delegiert an die aktive Admin-Sitzung),
 * wartet zuverlaessig nur auf den eigentlichen Setup-Prozess (und ggf. dessen kurzlebigen
 * Inno-Setup-`.tmp`-Kindprozess, niemals auf nachgelagerte Ziel-Apps wie `HWiNFO64.exe`)
 * und liefert den Windows-ExitCode.
 */
export async function runProcessAndGetExitCode(
  filePath: string,
  argsStr = '',
  { signal = null, releaseSignal = null, interactive = true, onPid = null }: RunProcessAndGetExitCodeOptions = {}
): Promise<ProcessExitResult> {
  if (signal?.aborted) {
    return { aborted: true, error: null, exitCode: -1 };
  }
  if (releaseSignal?.aborted) {
    return { aborted: false, releasedManually: true, error: null, exitCode: 0 };
  }

  if (isAdminSessionActive()) {
    const elevatedRes = await runStartProcessElevated(filePath, argsStr, { signal, releaseSignal });
    if (!elevatedRes.notElevated) {
      if (signal?.aborted || elevatedRes.aborted) {
        return { aborted: true, error: null, exitCode: -1 };
      }
      if (releaseSignal?.aborted || elevatedRes.releasedManually) {
        return { aborted: false, releasedManually: true, error: null, exitCode: 0 };
      }
      if (elevatedRes.canceled) {
        return { aborted: false, error: null, exitCode: elevatedRes.code || 1223 };
      }
      if (elevatedRes.error && elevatedRes.code < 0) {
        return { aborted: false, error: elevatedRes.error, exitCode: elevatedRes.code };
      }
      return { aborted: false, error: null, exitCode: elevatedRes.code };
    }
  }

  // When already elevated, spawn GUI installers directly with stdio: 'ignore' (zero inherited pipes)
  if ((await isProcessElevated()) && isDirectSpawnableExecutable(filePath)) {
    try {
      const child = spawn(filePath, splitWindowsArgString(argsStr), {
        shell: false,
        windowsHide: interactive === false,
        stdio: 'ignore',
      });
      const trackedPid = typeof child.pid === 'number' && child.pid > 0 ? child.pid : null;
      if (trackedPid) onPid?.(trackedPid);

      const outcome = await waitForChildProcessExit(child, {
        signal,
        releaseSignal,
        onAbortKill: () => {
          if (shouldKillProcessOnCancel({ pid: trackedPid, trackedInstallerPid: trackedPid, imageName: filePath })) {
            terminateSingleProcess(child);
          }
        },
      });
      if (!outcome.notFound) {
        if (outcome.aborted) {
          return { aborted: true, error: null, exitCode: -1, pid: trackedPid };
        }
        if (outcome.releasedManually) {
          return { aborted: false, releasedManually: true, error: null, exitCode: 0, pid: trackedPid };
        }
        if (outcome.error && outcome.code < 0) {
          return { aborted: false, error: outcome.error, exitCode: outcome.code, pid: trackedPid };
        }
        return { aborted: false, error: null, exitCode: outcome.code, pid: trackedPid };
      }
    } catch {
      // Fallback to UAC-capable PowerShell Start-Process below
    }
  }

  const safeFile = String(filePath || '').replace(/'/g, "''");
  const safeArgs = String(argsStr || '').replace(/'/g, "''");
  const argClause = safeArgs ? `-ArgumentList '${safeArgs}'` : '';
  const launchScript = `
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $ErrorActionPreference = 'Stop'
    try {
      $sw = [System.Diagnostics.Stopwatch]::StartNew()
      $p = Start-Process -FilePath '${safeFile}' ${argClause} -PassThru
      if ($null -eq $p) {
        Write-Output 'EXIT:0'
        exit 0
      }
      Write-Output "PID:$($p.Id)"
      try { [Console]::Out.Flush() } catch {}
      $p.WaitForExit()
      $exitCode = 0
      try { $exitCode = [int]$p.ExitCode } catch { $exitCode = 0 }
      if ($sw.ElapsedMilliseconds -lt 3500) {
        Start-Sleep -Milliseconds 250
        $tmpChildren = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $($p.Id)" -ErrorAction SilentlyContinue | Where-Object {
          $_.Name -and $_.Name.ToLowerInvariant().EndsWith('.tmp')
        })
        foreach ($tc in $tmpChildren) {
          try {
            Write-Output "TMP_PID:$($tc.ProcessId)"
            try { [Console]::Out.Flush() } catch {}
            $tp = Get-Process -Id $tc.ProcessId -ErrorAction SilentlyContinue
            if ($tp) {
              $tp.WaitForExit()
            }
          } catch {}
        }
      }
      Write-Output "EXIT:$exitCode"
    } catch {
      Write-Output "ERR:$($_.Exception.Message)"
    }
  `;

  let trackedInstallerPid: number | null = null;
  const trackedTmpPids = new Set<number>();
  let lineBuffer = '';

  const onCancelSignal = (): void => {
    for (const tmpPid of trackedTmpPids) {
      terminateSinglePid(tmpPid);
    }
    if (
      trackedInstallerPid &&
      shouldKillProcessOnCancel({
        pid: trackedInstallerPid,
        trackedInstallerPid,
        imageName: path.basename(filePath),
        executablePath: filePath,
      })
    ) {
      terminateSinglePid(trackedInstallerPid);
    }
  };

  if (signal) {
    signal.addEventListener('abort', onCancelSignal, { once: true });
  }

  try {
    const res = await runPowerShell(launchScript, {
      signal,
      releaseSignal,
      killProcessTreeOnAbort: false,
      onStdout: (chunk) => {
        lineBuffer += chunk;
        const lines = lineBuffer.split(/\r?\n/);
        lineBuffer = lines.pop() ?? '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          const pidMatch = line.match(/^PID:(\d+)$/);
          if (pidMatch) {
            const parsedPid = Number.parseInt(pidMatch[1], 10);
            if (Number.isInteger(parsedPid) && parsedPid > 0) {
              trackedInstallerPid = parsedPid;
              onPid?.(parsedPid);
            }
            continue;
          }
          const tmpMatch = line.match(/^TMP_PID:(\d+)$/);
          if (tmpMatch) {
            const parsedTmpPid = Number.parseInt(tmpMatch[1], 10);
            if (Number.isInteger(parsedTmpPid) && parsedTmpPid > 0) {
              trackedTmpPids.add(parsedTmpPid);
            }
          }
        }
      },
    });

    if (signal?.aborted || res.aborted) {
      return { aborted: true, error: null, exitCode: -1, pid: trackedInstallerPid };
    }
    if (releaseSignal?.aborted || res.releasedManually) {
      return { aborted: false, releasedManually: true, error: null, exitCode: 0, pid: trackedInstallerPid };
    }

    const errLine = res.stdout.split(/\r?\n/).find((line) => line.startsWith('ERR:'));
    if (errLine) {
      return { aborted: false, error: errLine.slice(4).trim(), exitCode: -1, pid: trackedInstallerPid };
    }
    const exitMatch = res.stdout.match(/EXIT:(-?\d+)/);
    return {
      aborted: false,
      error: null,
      exitCode: exitMatch ? Number.parseInt(exitMatch[1], 10) : 0,
      pid: trackedInstallerPid,
    };
  } finally {
    if (signal) {
      signal.removeEventListener('abort', onCancelSignal);
    }
  }
}

/**
 * Liest die Version einer einzelnen lokalen .exe oder .msi Datei aus (Fallback fuer Auto-Benennung).
 */
export async function getFileVersion(filePath: string): Promise<string | null> {
  const safePath = filePath.replace(/'/g, "''");
  const lower = filePath.toLowerCase();

  let psScript =
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n$ErrorActionPreference = "SilentlyContinue"\n';
  if (lower.endsWith('.msi')) {
    psScript += `
      $wi = New-Object -ComObject WindowsInstaller.Installer
      $db = $wi.GetType().InvokeMember('OpenDatabase', 'InvokeMethod', $null, $wi, @('${safePath}', 0))
      $view = $db.GetType().InvokeMember('OpenView', 'InvokeMethod', $null, $db, @("SELECT Value FROM Property WHERE Property = 'ProductVersion'"))
      $view.GetType().InvokeMember('Execute', 'InvokeMethod', $null, $view, $null)
      $rec = $view.GetType().InvokeMember('Fetch', 'InvokeMethod', $null, $view, $null)
      if ($rec) { Write-Output ($rec.GetType().InvokeMember('StringData', 'GetProperty', $null, $rec, 1)) }
    `;
  } else {
    psScript += `
      $v = (Get-Item -LiteralPath '${safePath}').VersionInfo
      if ($v) {
        $raw = if ($v.ProductVersion) { $v.ProductVersion } else { $v.FileVersion }
        Write-Output $raw
      }
    `;
  }

  const { stdout } = await runPowerShell(psScript);
  return extractVersion(stdout);
}
