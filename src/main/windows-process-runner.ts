import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { extractVersion } from '../shared/version.ts';
import { isAdminSessionActive, runStartProcessElevated } from './elevated-helper.ts';

export interface PowerShellRunOptions {
  signal?: AbortSignal | null;
  asTempFile?: boolean;
  timeoutMs?: number;
}

export interface PowerShellRunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  aborted?: boolean;
}

export interface ProcessExitResult {
  aborted: boolean;
  error: string | null;
  exitCode: number;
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

/**
 * Fuehrt ein PowerShell-Skript mit UTF-8-Output, optionalem Timeout, AbortSignal und
 * vollstaendiger Prozessbaum-Terminierung (`taskkill /PID <pid> /T /F`) aus.
 */
export async function runPowerShell(
  script: string,
  { signal = null, asTempFile = false, timeoutMs = 0 }: PowerShellRunOptions = {}
): Promise<PowerShellRunResult> {
  if (signal?.aborted) {
    return { code: -1, stdout: '', stderr: '', aborted: true };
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

  return new Promise((resolve) => {
    const child = spawn('powershell.exe', args, { shell: false, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = (): void => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal) signal.removeEventListener('abort', onAbort);
      if (tempFile) {
        const fileToDelete = tempFile;
        tempFile = null;
        fs.promises.unlink(fileToDelete).catch(() => {
          // Ignorieren
        });
      }
    };

    const finish = (result: PowerShellRunResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = (): void => {
      aborted = true;
      terminateProcessTree(child);
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        terminateProcessTree(child);
        finish({
          code: -1,
          stdout: stdout.trim(),
          stderr: (stderr || `Zeitüberschreitung nach ${timeoutMs} ms.`).trim(),
          timedOut: true,
          aborted,
        });
      }, timeoutMs);
    }

    child.stdout.on('data', (d: Buffer | string) => {
      stdout += typeof d === 'string' ? d : d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer | string) => {
      stderr += typeof d === 'string' ? d : d.toString('utf8');
    });

    child.on('exit', (code) => {
      finish({ code, stdout: stdout.trim(), stderr: stderr.trim(), timedOut, aborted });
    });

    child.on('error', (err) => {
      finish({ code: -1, stdout: '', stderr: err.message, timedOut, aborted });
    });
  });
}

/**
 * Startet eine ausfuehrbare Datei (oder delegiert an die aktive Admin-Sitzung),
 * wartet auf deren Beendigung und liefert den Windows-ExitCode.
 */
export async function runProcessAndGetExitCode(
  filePath: string,
  argsStr = '',
  { signal = null }: { signal?: AbortSignal | null } = {}
): Promise<ProcessExitResult> {
  if (isAdminSessionActive()) {
    const elevatedRes = await runStartProcessElevated(filePath, argsStr, { signal });
    if (!elevatedRes.notElevated) {
      if (signal?.aborted || elevatedRes.aborted) {
        return { aborted: true, error: null, exitCode: -1 };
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

  const safeFile = String(filePath || '').replace(/'/g, "''");
  const safeArgs = String(argsStr || '').replace(/'/g, "''");
  const argClause = safeArgs ? `-ArgumentList '${safeArgs}'` : '';
  const launchScript = `
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    try {
      $p = Start-Process -FilePath '${safeFile}' ${argClause} -Wait -PassThru
      Write-Output "EXIT:$($p.ExitCode)"
    } catch {
      Write-Output "ERR:$($_.Exception.Message)"
    }
  `;

  const { stdout } = await runPowerShell(launchScript, { signal });
  if (signal?.aborted) {
    return { aborted: true, error: null, exitCode: -1 };
  }
  if (stdout.startsWith('ERR:')) {
    return { aborted: false, error: stdout.replace('ERR:', '').trim(), exitCode: -1 };
  }
  const exitMatch = stdout.match(/EXIT:(-?\d+)/);
  return { aborted: false, error: null, exitCode: exitMatch ? parseInt(exitMatch[1], 10) : 0 };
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
