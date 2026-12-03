import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildPersistentIconIndexKeys, createIconCacheIndex } from '../shared/icon-cache-store.ts';
import type { InstalledApp } from '../shared/ipc-contract.ts';
import { SCHEMA_VERSIONS } from '../shared/schema-validator.ts';
import { getIconCacheDir, getUserDataFolder } from './config.ts';
import { readJsonWithBackupAsync, writeJsonAtomicAsync } from './safe-json-store.ts';

const INSTALLED_SNAPSHOT_FILENAME = 'installed-snapshot.json';

export type SaveInstalledSnapshotResult = {
  success: boolean;
  error?: string;
};

export type LoadInstalledSnapshotResult = {
  success: boolean;
  hasSnapshot: boolean;
  programs: InstalledApp[];
  scannedAt: number | null;
  error?: string;
};

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function getInstalledSnapshotPath(): string {
  return path.join(getUserDataFolder(), INSTALLED_SNAPSHOT_FILENAME);
}

async function fileExistsAsync(filePath: string): Promise<boolean> {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function isInstalledAppLike(value: unknown): value is InstalledApp {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    'id' in value &&
    Boolean((value as Record<string, unknown>).id)
  );
}

/**
 * Speichert die auf diesem PC erkannten Programme & Updates asynchron und atomar
 * im nutzerspezifischen AppData-Ordner (`%APPDATA%\SoftwareKatalog\installed-snapshot.json`).
 */
export async function saveInstalledSnapshotAsync(
  programs: readonly InstalledApp[],
  scannedAt: number = Date.now()
): Promise<SaveInstalledSnapshotResult> {
  try {
    const filePath = getInstalledSnapshotPath();
    await writeJsonAtomicAsync(filePath, {
      schemaVersion: SCHEMA_VERSIONS.installedSnapshot,
      version: 1,
      scannedAt: Number.isFinite(Number(scannedAt)) ? Number(scannedAt) : Date.now(),
      programs: Array.isArray(programs) ? programs : [],
    });
    return { success: true };
  } catch (err: unknown) {
    console.warn('Konnte installed-snapshot.json nicht speichern:', getErrorMessage(err, String(err)));
    return { success: false, error: getErrorMessage(err, 'Snapshot konnte nicht gespeichert werden.') };
  }
}

/**
 * Laedt den zuletzt auf diesem PC gespeicherten Scan-Stand vollstaendig asynchron
 * (ohne den Main-Event-Loop durch synchrone Datei-Checks zu blockieren).
 */
export async function loadInstalledSnapshotAsync(): Promise<LoadInstalledSnapshotResult> {
  try {
    const filePath = getInstalledSnapshotPath();
    const readRes = await readJsonWithBackupAsync<unknown>(filePath, { fallback: null });
    if (!readRes.ok || !readRes.data) {
      if (readRes.error === 'File not found') {
        return { success: true, hasSnapshot: false, programs: [], scannedAt: null };
      }
      throw new Error(readRes.error || 'Snapshot konnte nicht gelesen werden.');
    }

    const parsed = readRes.data;
    const parsedObj =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    const rawPrograms: unknown[] = Array.isArray(parsedObj?.programs)
      ? parsedObj.programs
      : Array.isArray(parsed)
        ? parsed
        : [];
    const iconIndex = createIconCacheIndex({ cacheDir: getIconCacheDir() });

    const validPrograms = rawPrograms.filter(isInstalledAppLike);
    const programs: InstalledApp[] = await Promise.all(
      validPrograms.map(async (prog) => {
        let cachedIconPath: string | null =
          typeof prog.cachedIconPath === 'string' && prog.cachedIconPath && (await fileExistsAsync(prog.cachedIconPath))
            ? prog.cachedIconPath
            : null;
        if (!cachedIconPath) {
          const keys = buildPersistentIconIndexKeys({
            id: prog.id || '',
            packageManager: prog.packageManager || '',
            packageId: prog.packageId || '',
            homepage: typeof prog.homepage === 'string' ? prog.homepage : '',
          });
          const primaryKeys = keys.filter((k) => !k.startsWith('url:'));
          const cachedHit = iconIndex.lookup(primaryKeys.length > 0 ? primaryKeys : keys);
          if ((cachedHit.status === 'hit' || cachedHit.status === 'stale') && cachedHit.filePath) {
            cachedIconPath = cachedHit.filePath;
          }
        }
        return { ...prog, cachedIconPath };
      })
    );

    const rawScannedAt = parsedObj?.scannedAt;
    const scannedAt =
      rawScannedAt !== undefined && rawScannedAt !== null && Number.isFinite(Number(rawScannedAt))
        ? Number(rawScannedAt)
        : null;
    return {
      success: true,
      hasSnapshot: programs.length > 0 || scannedAt !== null,
      programs,
      scannedAt,
    };
  } catch (err: unknown) {
    console.warn('Konnte installed-snapshot.json nicht lesen:', getErrorMessage(err, String(err)));
    return {
      success: false,
      hasSnapshot: false,
      programs: [],
      scannedAt: null,
      error: getErrorMessage(err, 'Snapshot konnte nicht gelesen werden.'),
    };
  }
}
