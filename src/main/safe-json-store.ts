import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export interface WriteJsonAtomicOptions {
  createBackup?: boolean;
  indent?: number;
}

export interface WriteJsonAtomicAsyncOptions extends WriteJsonAtomicOptions {
  renameFn?: (oldPath: string, newPath: string) => Promise<void>;
  retryBaseMs?: number;
}

interface JsonRecoverInfo {
  filePath: string;
  bakPath: string;
  reason: string;
}

export interface JsonValidationLike {
  valid: boolean;
  data?: unknown;
  warnings?: string[];
  migrated?: boolean;
  items?: unknown[];
}

type JsonValidator<R extends JsonValidationLike = JsonValidationLike> = (parsed: unknown) => R | unknown;

export interface ReadJsonWithBackupOptions<T = unknown, R extends JsonValidationLike = JsonValidationLike> {
  fallback?: T;
  validator?: JsonValidator<R> | null;
  onRecover?: ((info: JsonRecoverInfo) => void) | null;
}

export interface ReadJsonWithBackupResult<T = unknown, R extends JsonValidationLike = JsonValidationLike> {
  ok: boolean;
  data: T;
  result: R | null;
  recoveredFromBackup: boolean;
  usedFallback: boolean;
  warnings: string[];
  migrated: boolean;
  error: string | null;
}

let tempWriteSeq = 0;

function makeTempPath(filePath: string): string {
  return `${filePath}.${process.pid}.${Date.now()}.${++tempWriteSeq}.tmp`;
}

function getBackupPath(filePath: string): string {
  return `${filePath}.bak`;
}

function getErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code;
  }
  return '';
}

function getErrorMessage(err: unknown, fallback = 'Unknown error'): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return typeof err === 'string' && err ? err : fallback;
}

function isRetryableRenameError(err: unknown): boolean {
  const code = getErrorCode(err);
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

function sleepAsync(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Prueft asynchron ohne Event-Loop-Blockade, ob eine Datei existiert.
 */
async function fileExistsAsync(filePath: string): Promise<boolean> {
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
 */
export function writeJsonAtomicSync(
  filePath: string,
  data: unknown,
  { createBackup = true, indent = 2 }: WriteJsonAtomicOptions = {}
): string {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const serialized = JSON.stringify(data, null, indent);
  const tmpPath = makeTempPath(filePath);
  const bakPath = getBackupPath(filePath);

  let fd: number | null = null;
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
    } catch (renameErr: unknown) {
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
 */
export async function writeJsonAtomicAsync(
  filePath: string,
  data: unknown,
  { createBackup = true, indent = 2, renameFn = fsp.rename, retryBaseMs = 20 }: WriteJsonAtomicAsyncOptions = {}
): Promise<string> {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });

  const serialized = JSON.stringify(data, null, indent);
  const tmpPath = makeTempPath(filePath);
  const bakPath = getBackupPath(filePath);

  let fh: fsp.FileHandle | null = null;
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
    let lastRenameErr: unknown = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await renameFn(tmpPath, filePath);
        renamed = true;
        break;
      } catch (err: unknown) {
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

function isJsonValidationLike(value: unknown): value is JsonValidationLike {
  return value !== null && typeof value === 'object' && 'valid' in value;
}

function parseAndValidate<R extends JsonValidationLike>(rawText: string, validator: JsonValidator<R> | null): R {
  const parsed: unknown = JSON.parse(rawText);
  if (typeof validator !== 'function') {
    return { valid: true, data: parsed, warnings: [], migrated: false } as unknown as R;
  }
  const result = validator(parsed);
  if (isJsonValidationLike(result)) {
    return result as R;
  }
  return { valid: true, data: result, warnings: [], migrated: false } as unknown as R;
}

/**
 * Liest eine JSON-Datei synchron mit `.bak`-Fallback (nur fuer Startup/synchrone Legacy-Aufrufer).
 */
export function readJsonWithBackupSync<T = unknown, R extends JsonValidationLike = JsonValidationLike>(
  filePath: string,
  { fallback = null as T, validator = null, onRecover = null }: ReadJsonWithBackupOptions<T, R> = {}
): ReadJsonWithBackupResult<T, R> {
  const bakPath = getBackupPath(filePath);
  let primaryError: Error | null = null;

  if (fs.existsSync(filePath)) {
    try {
      const rawText = fs.readFileSync(filePath, 'utf-8');
      const checked = parseAndValidate<R>(rawText, validator);
      if (checked.valid) {
        return {
          ok: true,
          data: (checked.data ?? checked) as T,
          result: checked,
          recoveredFromBackup: false,
          usedFallback: false,
          warnings: Array.isArray(checked.warnings) ? checked.warnings : [],
          migrated: Boolean(checked.migrated),
          error: null,
        };
      }
      primaryError = new Error(checked.warnings?.join('; ') || 'Schema validation failed');
    } catch (err: unknown) {
      primaryError = err instanceof Error ? err : new Error(getErrorMessage(err));
    }
  }

  if (fs.existsSync(bakPath)) {
    try {
      const bakText = fs.readFileSync(bakPath, 'utf-8');
      const checked = parseAndValidate<R>(bakText, validator);
      if (checked.valid) {
        onRecover?.({
          filePath,
          bakPath,
          reason: primaryError ? primaryError.message : 'Primary file missing',
        });
        return {
          ok: true,
          data: (checked.data ?? checked) as T,
          result: checked,
          recoveredFromBackup: true,
          usedFallback: false,
          warnings: Array.isArray(checked.warnings) ? checked.warnings : [],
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
 */
export async function readJsonWithBackupAsync<T = unknown, R extends JsonValidationLike = JsonValidationLike>(
  filePath: string,
  { fallback = null as T, validator = null, onRecover = null }: ReadJsonWithBackupOptions<T, R> = {}
): Promise<ReadJsonWithBackupResult<T, R>> {
  const bakPath = getBackupPath(filePath);
  let primaryError: Error | null = null;

  if (await fileExistsAsync(filePath)) {
    try {
      const rawText = await fsp.readFile(filePath, 'utf-8');
      const checked = parseAndValidate<R>(rawText, validator);
      if (checked.valid) {
        return {
          ok: true,
          data: (checked.data ?? checked) as T,
          result: checked,
          recoveredFromBackup: false,
          usedFallback: false,
          warnings: Array.isArray(checked.warnings) ? checked.warnings : [],
          migrated: Boolean(checked.migrated),
          error: null,
        };
      }
      primaryError = new Error(checked.warnings?.join('; ') || 'Schema validation failed');
    } catch (err: unknown) {
      primaryError = err instanceof Error ? err : new Error(getErrorMessage(err));
    }
  }

  if (await fileExistsAsync(bakPath)) {
    try {
      const bakText = await fsp.readFile(bakPath, 'utf-8');
      const checked = parseAndValidate<R>(bakText, validator);
      if (checked.valid) {
        onRecover?.({
          filePath,
          bakPath,
          reason: primaryError ? primaryError.message : 'Primary file missing',
        });
        return {
          ok: true,
          data: (checked.data ?? checked) as T,
          result: checked,
          recoveredFromBackup: true,
          usedFallback: false,
          warnings: Array.isArray(checked.warnings) ? checked.warnings : [],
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
