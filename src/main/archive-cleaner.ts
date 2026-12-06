import fs from 'node:fs';
import path from 'node:path';
import { shell } from 'electron';
import {
  ARCHIVE_SUBDIR_NAME,
  buildCleanupPlan,
  type CleanupPlan,
  clampKeepVersions,
  formatBytes,
} from '../shared/archive-cleaner-logic.ts';
import { t } from '../shared/i18n.ts';
import { hasConfiguredArchive } from '../shared/multi-archive-logic.ts';
import { SCHEMA_VERSIONS, validateMetaJson } from '../shared/schema-validator.ts';
import {
  moveFileSafe,
  readLiveKeepAllVersions,
  resolveUniqueArchiveDest,
  type ScannedArchiveProgramEntry,
  type ScannedCleanupFile,
  scanArchiveFolderForCleanup,
} from './archive-cleaner-core.ts';
import { loadCatalogWithLiveStatus } from './catalog-service.ts';
import { getConfig, isInsideTargetDir } from './config.ts';
import { createJob } from './jobs.ts';
import { readJsonWithBackupSync, writeJsonAtomicSync } from './safe-json-store.ts';
import { scanSingleFolder } from './scanner-bridge.ts';

export type PreviewArchiveCleanupResult =
  | { success: true; plan: CleanupPlan<ScannedCleanupFile> }
  | { success: false; error: string };

export type SetKeepAllVersionsResult = { success: true; keepAllVersions: boolean } | { success: false; error: string };

export type ExecuteArchiveCleanupResult = {
  success: boolean;
  alreadyRunning?: boolean;
  canceled?: boolean;
  processedFiles?: number;
  freedBytes?: number;
  errors?: string[];
  error?: string;
};

function getErrorMessage(err: unknown, fallback = 'Unbekannter Fehler'): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'name' in err && err.name === 'AbortError');
}

async function collectLiveArchiveProgramEntries(): Promise<ScannedArchiveProgramEntry[]> {
  const cfg = getConfig();
  const autoExtensions = Array.isArray(cfg.autoExtensions)
    ? cfg.autoExtensions
    : ['.exe', '.msi', '.zip', '.7z', '.rar'];
  const catalog = loadCatalogWithLiveStatus();
  const entries: ScannedArchiveProgramEntry[] = [];

  for (const item of catalog) {
    if (!item?.path) continue;
    const resolvedDir = path.resolve(item.path);
    if (!isInsideTargetDir(resolvedDir) || !fs.existsSync(resolvedDir)) continue;

    entries.push(
      await scanArchiveFolderForCleanup(resolvedDir, {
        id: item.id,
        name: item.name,
        autoExtensions,
        hasPinnedLast: Boolean(item.hasPinnedLast),
        keepAllVersions: Boolean(item.keepAllVersions),
      })
    );
  }

  return entries;
}

/**
 * Erzeugt eine reine Vorschau fuer den manuellen Archiv-Aufraeumer (veraendert keine Dateien).
 */
export async function previewArchiveCleanup({
  keepVersions = 2,
}: {
  keepVersions?: number;
} = {}): Promise<PreviewArchiveCleanupResult> {
  if (!hasConfiguredArchive(getConfig())) {
    return { success: false, error: t('toasts.noArchiveConfigured') };
  }
  try {
    const entries = await collectLiveArchiveProgramEntries();
    const plan = buildCleanupPlan(entries, { keepVersions });
    return { success: true, plan };
  } catch (e: unknown) {
    return { success: false, error: getErrorMessage(e) };
  }
}

/**
 * Setzt `keepAllVersions` fuer einen Archiv-Ordner sofort dauerhaft in `meta.json`
 * und synchronisiert `catalog.json`.
 */
export async function setKeepAllVersions(itemPath: string, keepAllVersions = true): Promise<SetKeepAllVersionsResult> {
  try {
    if (!itemPath) throw new Error('Kein Programm-Ordner angegeben.');
    const resolvedPath = path.resolve(itemPath);
    if (!isInsideTargetDir(resolvedPath)) {
      throw new Error('Sicherheitsverletzung: Ordner liegt außerhalb des Archivs.');
    }

    const metaDir = path.join(resolvedPath, '_metadata');
    const metaFile = path.join(metaDir, 'meta.json');
    if (!fs.existsSync(metaDir)) {
      fs.mkdirSync(metaDir, { recursive: true });
    }

    const readRes = readJsonWithBackupSync<Record<string, unknown>>(metaFile, {
      fallback: { schemaVersion: SCHEMA_VERSIONS.meta, name: path.basename(resolvedPath) },
      validator: (parsed) => validateMetaJson(parsed, path.basename(resolvedPath)),
    });
    const meta: Record<string, unknown> = {
      ...(readRes.data || { name: path.basename(resolvedPath) }),
      schemaVersion: SCHEMA_VERSIONS.meta,
    };

    const nextKeep = Boolean(keepAllVersions);
    meta.keepAllVersions = nextKeep;
    writeJsonAtomicSync(metaFile, meta);
    await scanSingleFolder(resolvedPath);

    return { success: true, keepAllVersions: nextKeep };
  } catch (e: unknown) {
    return { success: false, error: getErrorMessage(e) };
  }
}

/**
 * Fuehrt das Aufraeumen AUSSCHLIESSLICH nach manueller Benutzer-Bestaetigung aus.
 * Ueberspringt zwingend alle `_last`-Ordner und `keepAllVersions: true`-Programme.
 */
export async function executeArchiveCleanup({
  keepVersions = 2,
  action = 'archive',
  excludeItemIds = [],
}: {
  keepVersions?: number;
  action?: 'archive' | 'trash' | string;
  excludeItemIds?: readonly string[];
} = {}): Promise<ExecuteArchiveCleanupResult> {
  if (!hasConfiguredArchive(getConfig())) {
    return { success: false, error: t('toasts.noArchiveConfigured') };
  }
  const cleanAction = action === 'trash' ? 'trash' : 'archive';
  const clampedKeep = clampKeepVersions(keepVersions);

  const job = createJob({
    type: 'archive-cleanup',
    title: 'Archiv aufräumen',
    dedupeKey: 'archive-cleanup',
    cancelable: true,
  });
  if (!job) {
    return { success: false, alreadyRunning: true, error: 'Ein Aufräumvorgang läuft bereits.' };
  }

  try {
    const entries = await collectLiveArchiveProgramEntries();
    const excludedSet = new Set(Array.isArray(excludeItemIds) ? excludeItemIds : []);
    const filteredEntries = entries.filter((e) => !excludedSet.has(e.id));
    const plan = buildCleanupPlan(filteredEntries, { keepVersions: clampedKeep });

    if (plan.totalFilesToRemove === 0) {
      job.finish('done', 'Keine alten Versionen zum Aufräumen gefunden.');
      return { success: true, processedFiles: 0, freedBytes: 0, errors: [], canceled: false };
    }

    let processedFiles = 0;
    let freedBytes = 0;
    const errors: string[] = [];
    const touchedFolders = new Set<string>();

    for (const candidate of plan.candidates) {
      if (job.signal.aborted) break;

      // Doppelte Sicherheitspruefung direkt vor Schreiboperationen
      if (fs.existsSync(path.join(candidate.path, '_last')) || readLiveKeepAllVersions(candidate.path, false)) {
        continue;
      }

      const archiveDir = path.join(candidate.path, ARCHIVE_SUBDIR_NAME);
      if (cleanAction === 'archive' && !fs.existsSync(archiveDir)) {
        fs.mkdirSync(archiveDir, { recursive: true });
      }

      for (const file of candidate.filesToRemove) {
        if (job.signal.aborted) break;

        const resolvedFile = path.resolve(file.filePath);
        if (!isInsideTargetDir(resolvedFile) || path.dirname(resolvedFile) !== path.resolve(candidate.path)) {
          errors.push(`${file.name}: Ungültiger Dateipfad.`);
          continue;
        }
        if (!fs.existsSync(resolvedFile)) continue;

        job.update(
          (processedFiles / plan.totalFilesToRemove) * 100,
          `${cleanAction === 'trash' ? 'Papierkorb' : '_archive'}: ${candidate.name} (${file.name})`
        );

        try {
          if (cleanAction === 'trash') {
            await shell.trashItem(resolvedFile);
          } else {
            const destPath = resolveUniqueArchiveDest(archiveDir, file.name);
            await moveFileSafe(resolvedFile, destPath);
          }
          processedFiles++;
          freedBytes += Number(file.size) || 0;
          touchedFolders.add(candidate.path);
        } catch (err: unknown) {
          errors.push(`${candidate.name} (${file.name}): ${getErrorMessage(err)}`);
        }
      }
    }

    for (const folder of touchedFolders) {
      await scanSingleFolder(folder);
    }

    if (job.signal.aborted) {
      return { success: false, canceled: true, processedFiles, freedBytes, errors };
    }

    const msg = `${processedFiles} Datei(en) bereinigt (${formatBytes(freedBytes)}).`;
    job.finish(errors.length > 0 && processedFiles === 0 ? 'error' : 'done', msg, { autoRemoveMs: 5000 });
    return { success: true, processedFiles, freedBytes, errors, canceled: false };
  } catch (e: unknown) {
    if (isAbortError(e) || job.signal.aborted) {
      return { success: false, canceled: true, processedFiles: 0, freedBytes: 0, errors: [] };
    }
    const message = getErrorMessage(e);
    job.finish('error', message, { autoRemoveMs: 6000 });
    return { success: false, error: message };
  }
}
