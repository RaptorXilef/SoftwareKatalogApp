import { type ChildProcess, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  type AuthenticodeSignatureInfo,
  type BinaryIntegrityDecision,
  evaluateBinaryIntegrity,
  normalizeSha256,
  parseAuthenticodeJson,
} from '../shared/binary-integrity-logic.ts';

const SIGNABLE_EXTENSIONS = new Set(['.exe', '.msi', '.msix', '.msp', '.cab', '.ps1']);

interface AuthenticodeRunOptions {
  timeoutMs?: number;
  signal?: AbortSignal | null;
}

export interface CheckAuthenticodeSignatureOptions extends AuthenticodeRunOptions {
  runPsFn?: ((filePath: string, opts?: AuthenticodeRunOptions) => Promise<string>) | null;
}

export interface VerifyInstallerBinaryOptions {
  expectedSha256?: string;
  requestedSilent?: boolean;
  policySilentOnly?: boolean;
  signal?: AbortSignal | null;
  computeSha256Fn?: (filePath: string) => Promise<string>;
  checkSignatureFn?: (
    filePath: string,
    opts?: { signal?: AbortSignal | null }
  ) => Promise<Partial<AuthenticodeSignatureInfo>>;
}

export interface VerifyInstallerBinaryResult extends BinaryIntegrityDecision {
  sha256Expected: string;
  sha256Actual: string;
  signature: Partial<AuthenticodeSignatureInfo>;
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

/**
 * Berechnet den SHA-256-Hash einer Datei per Stream (speicherschonend auch bei >500 MB Installern).
 */
export function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    stream.on('error', reject);
  });
}

function runAuthenticodePowerShell(
  filePath: string,
  { timeoutMs = 15000, signal = null }: AuthenticodeRunOptions = {}
): Promise<string> {
  return new Promise((resolve) => {
    const escapedPath = escapeSingleQuotedPs(filePath);
    const psScript = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      '$OutputEncoding = [System.Text.Encoding]::UTF8',
      "$ErrorActionPreference = 'Stop'",
      'try {',
      `  $sig = Get-AuthenticodeSignature -LiteralPath '${escapedPath}'`,
      '  [PSCustomObject]@{',
      '    Status = [string]$sig.Status',
      '    StatusMessage = [string]$sig.StatusMessage',
      '    SignerSubject = if ($sig.SignerCertificate) { [string]$sig.SignerCertificate.Subject } else { "" }',
      '    SignerThumbprint = if ($sig.SignerCertificate) { [string]$sig.SignerCertificate.Thumbprint } else { "" }',
      '  } | ConvertTo-Json -Compress',
      '} catch {',
      '  [PSCustomObject]@{ Status = "CheckFailed"; StatusMessage = [string]$_.Exception.Message; SignerSubject = ""; SignerThumbprint = "" } | ConvertTo-Json -Compress',
      '}',
    ].join('\n');

    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { shell: false, windowsHide: true }
    );

    let stdout = '';
    let settled = false;

    const finish = (out: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(out);
    };

    const onAbort = (): void => {
      killProcessTree(child);
      finish('');
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      killProcessTree(child);
      finish(
        JSON.stringify({
          Status: 'CheckFailed',
          StatusMessage: 'Authenticode-Pruefung Zeitueberschreitung',
          SignerSubject: '',
          SignerThumbprint: '',
        })
      );
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString('utf8');
    });
    child.on('error', () => finish(''));
    child.on('close', () => finish(stdout.trim()));
  });
}

/**
 * Prueft die digitale Windows-Authenticode-Signatur einer Datei.
 */
export async function checkAuthenticodeSignature(
  filePath: string,
  { runPsFn = null, timeoutMs = 15000, signal = null }: CheckAuthenticodeSignatureOptions = {}
): Promise<AuthenticodeSignatureInfo> {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (!SIGNABLE_EXTENSIONS.has(ext)) {
    return {
      status: 'NotApplicable',
      statusMessage: 'Dateityp unterstuetzt keine Authenticode-Signatur',
      signerSubject: '',
      signerThumbprint: '',
      isTrusted: true,
    };
  }

  if (!runPsFn && process.platform !== 'win32') {
    return {
      status: 'NotApplicable',
      statusMessage: 'Authenticode nur unter Windows verfuegbar',
      signerSubject: '',
      signerThumbprint: '',
      isTrusted: true,
    };
  }

  const executor = runPsFn || runAuthenticodePowerShell;
  const rawStdout = await executor(filePath, { timeoutMs, signal });
  return parseAuthenticodeJson(rawStdout);
}

/**
 * Fuehrt die kombinierte SHA-256- und Authenticode-Pruefung vor der Ausfuehrung eines Installers aus.
 */
export async function verifyInstallerBinary(
  filePath: string,
  {
    expectedSha256 = '',
    requestedSilent = false,
    policySilentOnly = false,
    signal = null,
    computeSha256Fn = computeFileSha256,
    checkSignatureFn = checkAuthenticodeSignature,
  }: VerifyInstallerBinaryOptions = {}
): Promise<VerifyInstallerBinaryResult> {
  const cleanExpected = normalizeSha256(expectedSha256);
  let sha256Actual = '';

  if (cleanExpected) {
    try {
      sha256Actual = normalizeSha256(await computeSha256Fn(filePath));
    } catch {
      sha256Actual = '';
    }
  }

  const signature = await checkSignatureFn(filePath, { signal });
  const decision = evaluateBinaryIntegrity({
    sha256Expected: cleanExpected,
    sha256Actual,
    signature,
    requestedSilent,
    policySilentOnly,
  });

  return {
    ...decision,
    sha256Expected: cleanExpected,
    sha256Actual,
    signature,
  };
}
