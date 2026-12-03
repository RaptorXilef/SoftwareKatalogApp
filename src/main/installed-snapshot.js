import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildPersistentIconIndexKeys, createIconCacheIndex } from '../shared/icon-cache-store.ts';
import { SCHEMA_VERSIONS } from '../shared/schema-validator.ts';
import { getIconCacheDir, getUserDataFolder } from './config.js';
import { readJsonWithBackupAsync, writeJsonAtomicAsync } from './safe-json-store.js';

const INSTALLED_SNAPSHOT_FILENAME = 'installed-snapshot.json';

function getInstalledSnapshotPath() {
  return path.join(getUserDataFolder(), INSTALLED_SNAPSHOT_FILENAME);
}

async function fileExistsAsync(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Speichert die auf diesem PC erkannten Programme & Updates asynchron und atomar
 * im nutzerspezifischen AppData-Ordner (`%APPDATA%\SoftwareKatalog\installed-snapshot.json`).
 * @param {Array<Record<string, any>>} programs
 * @param {number} [scannedAt]
 */
export async function saveInstalledSnapshotAsync(programs, scannedAt = Date.now()) {
  try {
    const filePath = getInstalledSnapshotPath();
    await writeJsonAtomicAsync(filePath, {
      schemaVersion: SCHEMA_VERSIONS.installedSnapshot,
      version: 1,
      scannedAt: Number.isFinite(Number(scannedAt)) ? Number(scannedAt) : Date.now(),
      programs: Array.isArray(programs) ? programs : [],
    });
    return { success: true };
  } catch (err) {
    console.warn('Konnte installed-snapshot.json nicht speichern:', err?.message || err);
    return { success: false, error: err?.message || 'Snapshot konnte nicht gespeichert werden.' };
  }
}

/**
 * Laedt den zuletzt auf diesem PC gespeicherten Scan-Stand vollstaendig asynchron
 * (ohne den Main-Event-Loop durch synchrone Datei-Checks zu blockieren).
 */
export async function loadInstalledSnapshotAsync() {
  try {
    const filePath = getInstalledSnapshotPath();
    const readRes = await readJsonWithBackupAsync(filePath, { fallback: null });
    if (!readRes.ok || !readRes.data) {
      if (readRes.error === 'File not found') {
        return { success: true, hasSnapshot: false, programs: [], scannedAt: null };
      }
      throw new Error(readRes.error || 'Snapshot konnte nicht gelesen werden.');
    }

    const parsed = readRes.data;
    const rawPrograms = Array.isArray(parsed?.programs) ? parsed.programs : Array.isArray(parsed) ? parsed : [];
    const iconIndex = createIconCacheIndex({ cacheDir: getIconCacheDir() });

    const validPrograms = rawPrograms.filter((p) => p && typeof p === 'object' && p.id);
    const programs = await Promise.all(
      validPrograms.map(async (prog) => {
        let cachedIconPath =
          typeof prog.cachedIconPath === 'string' && prog.cachedIconPath && (await fileExistsAsync(prog.cachedIconPath))
            ? prog.cachedIconPath
            : null;
        if (!cachedIconPath) {
          const keys = buildPersistentIconIndexKeys({
            id: prog.id || '',
            packageManager: prog.packageManager || '',
            packageId: prog.packageId || '',
            homepage: prog.homepage || '',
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

    const scannedAt = Number.isFinite(Number(parsed?.scannedAt)) ? Number(parsed.scannedAt) : null;
    return {
      success: true,
      hasSnapshot: programs.length > 0 || scannedAt !== null,
      programs,
      scannedAt,
    };
  } catch (err) {
    console.warn('Konnte installed-snapshot.json nicht lesen:', err?.message || err);
    return {
      success: false,
      hasSnapshot: false,
      programs: [],
      scannedAt: null,
      error: err?.message || 'Snapshot konnte nicht gelesen werden.',
    };
  }
}
