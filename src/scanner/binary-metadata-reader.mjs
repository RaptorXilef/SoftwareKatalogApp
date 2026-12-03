import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  locatePeVersionInfoInRsrcSection,
  parsePeResourceTableLocation,
  parseVsVersionInfoBuffer,
} from '../shared/binary-metadata-parser.ts';
import { normalizeMsiProductCode } from '../shared/msi-parser.ts';

const PE_HEADER_PROBE_BYTES = 16 * 1024;
const RSRC_DIR_PROBE_BYTES = 64 * 1024;
const MAX_VERSION_INFO_READ_BYTES = 256 * 1024;

/**
 * Prueft, ob ein vorhandener binaryFingerprint fuer dieselbe Setup-Datei (Name, Groesse, mtime) noch gueltig ist.
 * @param {Record<string, any> | null | undefined} existing
 * @param {{ fileName: string, fileSize: number, fileMtimeMs: number }} statMeta
 * @returns {boolean}
 */
export function isFingerprintCacheValid(existing, statMeta) {
  if (!existing || typeof existing !== 'object') return false;
  return (
    String(existing.fileName || '') === statMeta.fileName &&
    Number(existing.fileSize) === statMeta.fileSize &&
    Math.floor(Number(existing.fileMtimeMs) || 0) === Math.floor(statMeta.fileMtimeMs)
  );
}

/**
 * Liest PE-VersionInfo einer lokalen .exe-Datei rein in Node.js (0 PowerShell-Spawns).
 * Liest gezielt nur den PE-Header (max. 16 KB), den .rsrc-Verzeichniskopf (max. 64 KB)
 * und bei Bedarf den isolierten RT_VERSION-Block (max. 256 KB) - laedt niemals ganze Installer in den RAM.
 * @param {string} absFilePath
 * @param {{ fileName: string, fileSize: number, fileMtimeMs: number }} statMeta
 * @param {{ openFn?: typeof fs.open }} [options]
 */
export async function extractExeFingerprint(absFilePath, statMeta, { openFn = fs.open } = {}) {
  if (!absFilePath || !statMeta || !(Number(statMeta.fileSize) >= 64)) return null;
  const fileSize = Number(statMeta.fileSize);
  let handle = null;
  try {
    handle = await openFn(absFilePath, 'r');
    const headerBuf = Buffer.allocUnsafe(Math.min(PE_HEADER_PROBE_BYTES, fileSize));
    const headerRead = await handle.read(headerBuf, 0, headerBuf.length, 0);
    if (headerRead.bytesRead < 64) return null;

    const loc = parsePeResourceTableLocation(headerBuf.subarray(0, headerRead.bytesRead));
    if (!loc || loc.rsrcFileOffset < 0 || loc.rsrcFileOffset >= fileSize) return null;

    const dirReadLen = Math.min(loc.rsrcSize, RSRC_DIR_PROBE_BYTES, fileSize - loc.rsrcFileOffset);
    if (dirReadLen < 32) return null;

    const rsrcDirBuf = Buffer.allocUnsafe(dirReadLen);
    const rsrcDirRead = await handle.read(rsrcDirBuf, 0, dirReadLen, loc.rsrcFileOffset);
    const dirSlice = rsrcDirBuf.subarray(0, rsrcDirRead.bytesRead);

    const verLoc = locatePeVersionInfoInRsrcSection(dirSlice, loc.rsrcRva);
    if (!verLoc) return null;

    let info = null;
    if (verLoc.relDataOffset + verLoc.dataSize <= dirSlice.length) {
      info = parseVsVersionInfoBuffer(dirSlice.subarray(verLoc.relDataOffset, verLoc.relDataOffset + verLoc.dataSize));
    } else {
      const absVerOffset = loc.rsrcFileOffset + verLoc.relDataOffset;
      if (absVerOffset < 0 || absVerOffset >= fileSize) return null;
      const verReadLen = Math.min(verLoc.dataSize, MAX_VERSION_INFO_READ_BYTES, fileSize - absVerOffset);
      if (verReadLen < 40) return null;
      const verBuf = Buffer.allocUnsafe(verReadLen);
      const verRead = await handle.read(verBuf, 0, verReadLen, absVerOffset);
      info = parseVsVersionInfoBuffer(verBuf.subarray(0, verRead.bytesRead));
    }

    if (!info) return null;

    return {
      fileName: statMeta.fileName,
      fileSize,
      fileMtimeMs: Math.floor(statMeta.fileMtimeMs),
      kind: 'exe',
      productName: info.productName || '',
      companyName: info.companyName || '',
      fileDescription: info.fileDescription || '',
      originalFilename: info.originalFilename || '',
      fileVersion: info.fileVersion || '',
      productVersion: info.productVersion || '',
      productCode: null,
      upgradeCode: null,
    };
  } catch {
    return null;
  } finally {
    if (handle) {
      await handle.close().catch(() => {});
    }
  }
}

/**
 * Liest MSI-Properties fuer alle nicht-gecachten .msi-Dateien eines Scans in einem EINZIGEN
 * gebuendelten PowerShell-Aufruf aus (inkl. ProductCode & UpgradeCode).
 * @param {Array<{ absFilePath: string, fileName: string, fileSize: number, fileMtimeMs: number }>} msiTargets
 * @returns {Promise<Map<string, Record<string, any>>>}
 */
export async function extractMsiFingerprintsBatch(msiTargets) {
  /** @type {Map<string, Record<string, any>>} */
  const results = new Map();
  if (!Array.isArray(msiTargets) || msiTargets.length === 0 || process.platform !== 'win32') {
    return results;
  }

  const pathsJson = JSON.stringify(msiTargets.map((t) => t.absFilePath));
  const tmpInput = path.join(os.tmpdir(), `sk_msi_batch_${process.pid}_${Date.now()}.json`);
  const tmpScript = path.join(os.tmpdir(), `sk_msi_batch_${process.pid}_${Date.now()}.ps1`);

  const psScript = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$paths = Get-Content -LiteralPath '${tmpInput.replace(/'/g, "''")}' -Raw -Encoding UTF8 | ConvertFrom-Json`,
    '$wi = New-Object -ComObject WindowsInstaller.Installer',
    '$out = @()',
    'foreach ($p in $paths) {',
    '  try {',
    "    $db = $wi.GetType().InvokeMember('OpenDatabase', 'InvokeMethod', $null, $wi, @([string]$p, 0))",
    '    $props = @{ path = [string]$p }',
    "    foreach ($key in @('ProductName', 'Manufacturer', 'ProductVersion', 'ProductCode', 'UpgradeCode')) {",
    `      $view = $db.GetType().InvokeMember('OpenView', 'InvokeMethod', $null, $db, @("SELECT Value FROM Property WHERE Property = '$key'"))`,
    "      $view.GetType().InvokeMember('Execute', 'InvokeMethod', $null, $view, $null)",
    "      $rec = $view.GetType().InvokeMember('Fetch', 'InvokeMethod', $null, $view, $null)",
    '      if ($rec) {',
    "        $props[$key] = [string]$rec.GetType().InvokeMember('StringData', 'GetProperty', $null, $rec, 1)",
    '      }',
    '    }',
    '    $out += [pscustomobject]$props',
    '  } catch {}',
    '}',
    'ConvertTo-Json -InputObject @($out) -Depth 3 -Compress',
  ].join('\n');

  try {
    await fs.writeFile(tmpInput, pathsJson, 'utf-8');
    await fs.writeFile(tmpScript, `\uFEFF${psScript}`, 'utf-8');

    const timeoutMs = Math.min(60000, 10000 + msiTargets.length * 1500);
    const stdout = await new Promise((resolve) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmpScript],
        { shell: false, windowsHide: true }
      );
      let out = '';
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      };
      const timer = setTimeout(() => {
        if (process.platform === 'win32' && child.pid) {
          try {
            spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true });
          } catch {
            // Ignorieren
          }
        }
        try {
          if (!child.killed) child.kill('SIGTERM');
        } catch {
          // Ignorieren
        }
        finish('');
      }, timeoutMs);

      child.stdout?.on('data', (chunk) => {
        if (out.length < 8 * 1024 * 1024) out += chunk.toString('utf8');
      });
      child.on('error', () => finish(''));
      child.on('close', (code) => finish(code === 0 ? out.trim() : ''));
    });

    if (!stdout) return results;
    const parsed = JSON.parse(stdout);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const targetByPath = new Map(msiTargets.map((t) => [t.absFilePath.toLowerCase(), t]));

    for (const row of list) {
      if (!row || typeof row !== 'object' || !row.path) continue;
      const meta = targetByPath.get(String(row.path).toLowerCase());
      if (!meta) continue;

      results.set(meta.absFilePath, {
        fileName: meta.fileName,
        fileSize: meta.fileSize,
        fileMtimeMs: Math.floor(meta.fileMtimeMs),
        kind: 'msi',
        productName: String(row.ProductName || '').trim(),
        companyName: String(row.Manufacturer || '').trim(),
        fileDescription: String(row.ProductName || '').trim(),
        originalFilename: meta.fileName,
        fileVersion: String(row.ProductVersion || '').trim(),
        productVersion: String(row.ProductVersion || '').trim(),
        productCode: normalizeMsiProductCode(row.ProductCode || '') || null,
        upgradeCode: normalizeMsiProductCode(row.UpgradeCode || '') || null,
      });
    }
  } catch {
    // Bei MSI-Batch-Fehler bleiben bereits gesammelte Daten unberuehrt
  } finally {
    await fs.unlink(tmpInput).catch(() => {});
    await fs.unlink(tmpScript).catch(() => {});
  }

  return results;
}
