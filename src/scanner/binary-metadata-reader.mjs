import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parsePeResourceTableLocation, parsePeVersionInfoFromRsrcSection } from '../shared/binary-metadata-parser.js';
import { normalizeMsiProductCode } from '../shared/msi-parser.js';

const PE_HEADER_PROBE_BYTES = 16 * 1024;
const MAX_RSRC_READ_BYTES = 4 * 1024 * 1024;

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
 * Liest PE-VersionInfo einer lokalen .exe-Datei rein in Node.js (0 PowerShell-Spawns, nur Header + .rsrc).
 * @param {string} absFilePath
 * @param {{ fileName: string, fileSize: number, fileMtimeMs: number }} statMeta
 */
export async function extractExeFingerprint(absFilePath, statMeta) {
  let handle = null;
  try {
    handle = await fs.open(absFilePath, 'r');
    const headerBuf = Buffer.allocUnsafe(Math.min(PE_HEADER_PROBE_BYTES, statMeta.fileSize));
    const headerRead = await handle.read(headerBuf, 0, headerBuf.length, 0);
    if (headerRead.bytesRead < 64) return null;

    const loc = parsePeResourceTableLocation(headerBuf.subarray(0, headerRead.bytesRead));
    if (!loc || loc.rsrcFileOffset >= statMeta.fileSize) return null;

    const readLen = Math.min(loc.rsrcSize, MAX_RSRC_READ_BYTES, statMeta.fileSize - loc.rsrcFileOffset);
    if (readLen < 32) return null;

    const rsrcBuf = Buffer.allocUnsafe(readLen);
    const rsrcRead = await handle.read(rsrcBuf, 0, readLen, loc.rsrcFileOffset);
    const info = parsePeVersionInfoFromRsrcSection(rsrcBuf.subarray(0, rsrcRead.bytesRead), loc.rsrcRva);
    if (!info) return null;

    return {
      fileName: statMeta.fileName,
      fileSize: statMeta.fileSize,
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

    const stdout = await new Promise((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmpScript],
        { windowsHide: true, timeout: Math.min(60000, 10000 + msiTargets.length * 1500), maxBuffer: 8 * 1024 * 1024 },
        (err, out) => {
          resolve(err ? '' : String(out || '').trim());
        }
      );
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
