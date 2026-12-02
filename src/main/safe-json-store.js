import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

let tempWriteSeq = 0;

function makeTempPath(filePath) {
  return `${filePath}.${process.pid}.${Date.now()}.${++tempWriteSeq}.tmp`;
}

function getBackupPath(filePath) {
  return `${filePath}.bak`;
}

function isRetryableRenameError(err) {
  const code = err?.code;
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleepAsync(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Prueft asynchron ohne Event-Loop-Blockade, ob eine Datei existiert.
 * @param {string} filePath
 * @returns {Promise<boolean>}
 */
async function fileExistsAsync(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Schreibt ein JSON-Objekt atomar (synchron - AUSSCHLIESSLICH fuer Startup-/Shutdown-Ausnahmen
 * und einfache synchrone Legacy-Aufrufer; fuer IPC-Handler, Scans und Schleifen immer
 * `writeJsonAtomicAsync` verwenden!).
 * Kein Busy-Wait: bei EPERM/EBUSY erfolgt ein direkter Fallback-Copy statt CPU-Spinning.
 * @param {string} filePath
 * @param {unknown} data
 * @param {{ createBackup?: boolean, indent?: number }} [options]
 * @returns {string} Serialisierter JSON-String
 */
export function writeJsonAtomicSync(filePath, data, { createBackup = true, indent = 2 } = {}) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const serialized = JSON.stringify(data, null, indent);
  const tmpPath = makeTempPath(filePath);
  const bakPath = getBackupPath(filePath);

  let fd = null;
  try {
    fd = fs.openSync(tmpPath, 'w');
    fs.writeSync(fd, serialized, 0, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    if (createBackup && fs.existsSync(filePath)) {
      try {
        fs.copyFileSync(filePath, bakPath);
      } catch {
        // Backup-Fehler darf den atomaren Haupt-Write nicht komplett blockieren
      }
    }

    try {
      fs.renameSync(tmpPath, filePath);
    } catch (renameErr) {
      if (isRetryableRenameError(renameErr)) {
        // Kein synchrones Busy-Wait auf dem Event-Loop -> direkter Copy-Fallback
        fs.copyFileSync(tmpPath, filePath);
      } else {
        throw renameErr;
      }
    }

    return serialized;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignorieren
      }
    }
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Temp-Datei konnte nicht geloescht werden
    }
  }
}

/**
 * Vollstaendig asynchrone, nicht-blockierende Variante fuer IPC-Handler, Scans, Snapshots und Schleifen:
 * 1. Temp-Datei asynchron schreiben + `fileHandle.sync()` auf Platte/SMB flushen
 * 2. Bestehende Zieldatei asynchron als `.bak` sichern
 * 3. Temp-Datei atomar per `rename` ueber die Zieldatei schieben (mit nicht-blockierendem `setTimeout`-Backoff)
 * @param {string} filePath
 * @param {unknown} data
 * @param {{
 *   createBackup?: boolean,
 *   indent?: number,
 *   renameFn?: typeof fsp.rename,
 *   retryBaseMs?: number,
 * }} [options]
 * @returns {Promise<string>}
 */
export async function writeJsonAtomicAsync(
  filePath,
  data,
  { createBackup = true, indent = 2, renameFn = fsp.rename, retryBaseMs = 20 } = {}
) {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });

  const serialized = JSON.stringify(data, null, indent);
  const tmpPath = makeTempPath(filePath);
  const bakPath = getBackupPath(filePath);

  let fh = null;
  try {
    fh = await fsp.open(tmpPath, 'w');
    await fh.writeFile(serialized, 'utf-8');
    await fh.sync();
    await fh.close();
    fh = null;

    if (createBackup && (await fileExistsAsync(filePath))) {
      try {
        await fsp.copyFile(filePath, bakPath);
      } catch {
        // Backup-Fehler nicht fatal
      }
    }

    let renamed = false;
    let lastRenameErr = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await renameFn(tmpPath, filePath);
        renamed = true;
        break;
      } catch (err) {
        lastRenameErr = err;
        if (!isRetryableRenameError(err) || attempt === 3) break;
        await sleepAsync(retryBaseMs * (attempt + 1));
      }
    }

    if (!renamed) {
      try {
        await fsp.copyFile(tmpPath, filePath);
      } catch {
        throw lastRenameErr;
      }
    }

    return serialized;
  } finally {
    if (fh !== null) {
      try {
        await fh.close();
      } catch {
        // Ignorieren
      }
    }
    try {
      if (await fileExistsAsync(tmpPath)) {
        await fsp.unlink(tmpPath);
      }
    } catch {
      // Ignorieren
    }
  }
}

/**
 * @param {string} rawText
 * @param {((parsed: unknown) => any) | null} validator
 */
function parseAndValidate(rawText, validator) {
  const parsed = JSON.parse(rawText);
  if (typeof validator !== 'function') {
    return { valid: true, data: parsed, warnings: [], migrated: false };
  }
  const result = validator(parsed);
  if (result && typeof result === 'object' && 'valid' in result) {
    return result;
  }
  return { valid: true, data: result, warnings: [], migrated: false };
}

/**
 * Liest eine JSON-Datei synchron mit `.bak`-Fallback (nur fuer Startup/synchrone Legacy-Aufrufer).
 * @param {string} filePath
 * @param {{
 *   fallback?: any,
 *   validator?: ((parsed: unknown) => any) | null,
 *   onRecover?: ((info: { filePath: string, bakPath: string, reason: string }) => void) | null,
 * }} [options]
 */
export function readJsonWithBackupSync(filePath, { fallback = null, validator = null, onRecover = null } = {}) {
  const bakPath = getBackupPath(filePath);
  let primaryError = null;

  if (fs.existsSync(filePath)) {
    try {
      const rawText = fs.readFileSync(filePath, 'utf-8');
      const checked = parseAndValidate(rawText, validator);
      if (checked.valid) {
        return {
          ok: true,
          data: checked.data ?? checked,
          result: checked,
          recoveredFromBackup: false,
          usedFallback: false,
          warnings: checked.warnings || [],
          migrated: Boolean(checked.migrated),
          error: null,
        };
      }
      primaryError = new Error(checked.warnings?.join('; ') || 'Schema validation failed');
    } catch (err) {
      primaryError = err;
    }
  }

  if (fs.existsSync(bakPath)) {
    try {
      const bakText = fs.readFileSync(bakPath, 'utf-8');
      const checked = parseAndValidate(bakText, validator);
      if (checked.valid) {
        onRecover?.({
          filePath,
          bakPath,
          reason: primaryError ? primaryError.message : 'Primary file missing',
        });
        return {
          ok: true,
          data: checked.data ?? checked,
          result: checked,
          recoveredFromBackup: true,
          usedFallback: false,
          warnings: checked.warnings || [],
          migrated: Boolean(checked.migrated),
          error: primaryError ? primaryError.message : null,
        };
      }
    } catch {
      // Backup ebenfalls korrupt -> auf Fallback zurueckfallen
    }
  }

  return {
    ok: false,
    data: fallback,
    result: null,
    recoveredFromBackup: false,
    usedFallback: true,
    warnings: [],
    migrated: false,
    error: primaryError ? primaryError.message : 'File not found',
  };
}

/**
 * Vollstaendig asynchrone, nicht-blockierende Variante von `readJsonWithBackupSync`
 * (keine synchronen `fs.existsSync`-/`fs.readFileSync`-Aufrufe).
 * @param {string} filePath
 * @param {{
 *   fallback?: any,
 *   validator?: ((parsed: unknown) => any) | null,
 *   onRecover?: ((info: { filePath: string, bakPath: string, reason: string }) => void) | null,
 * }} [options]
 */
export async function readJsonWithBackupAsync(filePath, { fallback = null, validator = null, onRecover = null } = {}) {
  const bakPath = getBackupPath(filePath);
  let primaryError = null;

  if (await fileExistsAsync(filePath)) {
    try {
      const rawText = await fsp.readFile(filePath, 'utf-8');
      const checked = parseAndValidate(rawText, validator);
      if (checked.valid) {
        return {
          ok: true,
          data: checked.data ?? checked,
          result: checked,
          recoveredFromBackup: false,
          usedFallback: false,
          warnings: checked.warnings || [],
          migrated: Boolean(checked.migrated),
          error: null,
        };
      }
      primaryError = new Error(checked.warnings?.join('; ') || 'Schema validation failed');
    } catch (err) {
      primaryError = err;
    }
  }

  if (await fileExistsAsync(bakPath)) {
    try {
      const bakText = await fsp.readFile(bakPath, 'utf-8');
      const checked = parseAndValidate(bakText, validator);
      if (checked.valid) {
        onRecover?.({
          filePath,
          bakPath,
          reason: primaryError ? primaryError.message : 'Primary file missing',
        });
        return {
          ok: true,
          data: checked.data ?? checked,
          result: checked,
          recoveredFromBackup: true,
          usedFallback: false,
          warnings: checked.warnings || [],
          migrated: Boolean(checked.migrated),
          error: primaryError ? primaryError.message : null,
        };
      }
    } catch {
      // Backup ebenfalls korrupt
    }
  }

  return {
    ok: false,
    data: fallback,
    result: null,
    recoveredFromBackup: false,
    usedFallback: true,
    warnings: [],
    migrated: false,
    error: primaryError ? primaryError.message : 'File not found',
  };
}
