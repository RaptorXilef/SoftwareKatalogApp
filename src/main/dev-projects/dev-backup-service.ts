import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import type fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildDevRollbackSyncCommand,
  DEFAULT_MAX_BACKUPS_PER_PROJECT,
  DEV_BACKUPS_DIRNAME,
  type DevBackupFileEntry,
  type DevBackupReason,
  type DevBackupSnapshot,
  detectRollbackManagersFromFiles,
  isDevBackupCandidateFile,
  isPathInsideDirectory,
  normalizeDevBackupReason,
  normalizeDevBackupSnapshot,
  resolveSafeDevBackupRootDir,
  sanitizeBackupDirSegment,
  selectProjectBackupFiles,
  selectSnapshotsToPrune,
  sortDevBackupSnapshots,
} from '../../shared/dev-backup-logic.ts';
import type { DevConsoleEvent } from '../../shared/dev-console-logic.ts';
import type { CreateJobOptions, JobHandle } from '../jobs.ts';
import { readJsonWithBackupAsync, writeJsonAtomicAsync } from '../safe-json-store.ts';
import type { DevProjectRef, DevScanLikeOutput } from './dev-actions.ts';
import { type RunDevManagerCliOptions, runDevManagerCli } from './dev-cli.ts';
import { getDevProject } from './dev-projects-service.ts';
import { type ScanDevProjectOptions, scanDevProject } from './dev-scanner.ts';

const BACKUPS_DIRNAME = DEV_BACKUPS_DIRNAME;
const SNAPSHOT_META_FILENAME = 'snapshot.json';
const SNAPSHOT_FILES_DIRNAME = 'files';
const GIT_STATUS_TIMEOUT_MS = 2500;
const ROLLBACK_SYNC_TIMEOUT_MS = 15 * 60 * 1000;

interface DevCliExecLikeResult {
  code: number;
  stdout?: string;
  stderr?: string;
  timedOut?: boolean;
  aborted?: boolean;
  notFound?: boolean;
  error?: string | null;
}

interface DevBackupGitStatus {
  isGitRepo: boolean;
  dirty: boolean;
  dirtyCount: number;
}

export interface DevBackupServiceDeps {
  getDataFolderFn?: () => string;
  getFallbackUserDataFolderFn?: () => string;
  getLegacyDataFolderFn?: (() => string | null) | null;
  getTempDirFn?: () => string;
  openPathFn?: ((targetPath: string) => Promise<string>) | null;
  getProjectFn?: (projectId: string) => DevProjectRef | null;
  scanProjectFn?: (projectId: string, opts?: ScanDevProjectOptions) => Promise<DevScanLikeOutput>;
  createJobFn?: ((spec: CreateJobOptions) => JobHandle | null) | null;
  runManagerCliFn?: (manager: string, args: string[], opts: RunDevManagerCliOptions) => Promise<DevCliExecLikeResult>;
  checkGitStatusFn?: (projectPath: string) => Promise<DevBackupGitStatus>;
  onConsoleEvent?: ((event: DevConsoleEvent) => void) | null;
  nowFn?: () => number;
  randomUUIDFn?: () => string;
  maxRetention?: number;
}

export interface CreateDevBackupPayload {
  reason?: DevBackupReason | string;
  manager?: string;
  label?: string;
}

export type DevBackupMutationResponse = {
  success: boolean;
  notFound?: boolean;
  unavailable?: boolean;
  snapshot?: DevBackupSnapshot | null;
  snapshots?: DevBackupSnapshot[];
  prunedCount?: number;
  error?: string;
};

export type DevBackupListResponse = {
  success: boolean;
  notFound?: boolean;
  snapshots: DevBackupSnapshot[];
  backupDir?: string;
  error?: string;
};

export type DevBackupOpenFolderResponse = {
  success: boolean;
  dir?: string;
  error?: string;
};

export interface RestoreDevBackupOptions {
  runSync?: boolean;
  signal?: AbortSignal | null;
  useJob?: boolean;
  checkUpdates?: boolean;
}

interface DevRollbackSyncStepResult {
  manager: string;
  command: string;
  usedFallback: boolean;
  success: boolean;
  exitCode?: number;
  error?: string;
}

export type DevBackupRestoreResponse = {
  success: boolean;
  notFound?: boolean;
  unavailable?: boolean;
  canceled?: boolean;
  alreadyRunning?: boolean;
  restoredSnapshot?: DevBackupSnapshot | null;
  preRollbackBackup?: DevBackupSnapshot | null;
  restoredFiles?: string[];
  untouchedExtraManifests?: string[];
  syncRan?: boolean;
  syncResults?: DevRollbackSyncStepResult[];
  scan?: DevScanLikeOutput | null;
  error?: string;
};

export interface DevBackupService {
  configure: (options?: DevBackupServiceDeps) => void;
  createProjectBackup: (projectId: string, payload?: CreateDevBackupPayload) => Promise<DevBackupMutationResponse>;
  listProjectBackups: (projectId: string) => Promise<DevBackupListResponse>;
  deleteProjectBackup: (projectId: string, snapshotId: string) => Promise<DevBackupMutationResponse>;
  restoreProjectBackup: (
    projectId: string,
    snapshotId: string,
    opts?: RestoreDevBackupOptions
  ) => Promise<DevBackupRestoreResponse>;
  openProjectBackupsFolder: (projectId: string) => Promise<DevBackupOpenFolderResponse>;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

async function pathExistsAsync(targetPath: string): Promise<boolean> {
  try {
    await fsp.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function isInsideDirectory(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidatePath));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function copyFileAtomicAsync(srcPath: string, destPath: string): Promise<void> {
  const dir = path.dirname(destPath);
  await fsp.mkdir(dir, { recursive: true });
  const tmpPath = `${destPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fsp.copyFile(srcPath, tmpPath);
    try {
      await fsp.rename(tmpPath, destPath);
    } catch {
      await fsp.copyFile(tmpPath, destPath);
    }
  } finally {
    try {
      if (await pathExistsAsync(tmpPath)) {
        await fsp.unlink(tmpPath);
      }
    } catch {
      // Temp-Datei konnte nicht bereinigt werden
    }
  }
}

/**
 * Optionale read-only Git-Pruefung mit kurzem Timeout (niemals blockierend oder mutierend).
 */
async function defaultCheckGitStatus(projectPath: string): Promise<DevBackupGitStatus> {
  const gitMarker = path.join(projectPath, '.git');
  if (!(await pathExistsAsync(gitMarker))) {
    return { isGitRepo: false, dirty: false, dirtyCount: 0 };
  }

  return new Promise((resolve) => {
    try {
      execFile(
        'git',
        ['status', '--porcelain'],
        {
          cwd: projectPath,
          timeout: GIT_STATUS_TIMEOUT_MS,
          windowsHide: true,
          encoding: 'utf-8',
          maxBuffer: 512 * 1024,
        },
        (err, stdout) => {
          if (err) {
            resolve({ isGitRepo: true, dirty: false, dirtyCount: 0 });
            return;
          }
          const lines = String(stdout || '')
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);
          resolve({
            isGitRepo: true,
            dirty: lines.length > 0,
            dirtyCount: lines.length,
          });
        }
      );
    } catch {
      resolve({ isGitRepo: true, dirty: false, dirtyCount: 0 });
    }
  });
}

function makeSnapshotId(now: number, randomUUIDFn: () => string): string {
  const d = new Date(now);
  const pad = (n: number, len = 2): string => String(n).padStart(len, '0');
  const stamp = [
    d.getUTCFullYear(),
    pad(d.getUTCMonth() + 1),
    pad(d.getUTCDate()),
    '-',
    pad(d.getUTCHours()),
    pad(d.getUTCMinutes()),
    pad(d.getUTCSeconds()),
    '-',
    pad(d.getUTCMilliseconds(), 3),
  ].join('');
  const suffix = sanitizeBackupDirSegment(randomUUIDFn()).slice(0, 8) || 'snap';
  return `${stamp}-${suffix}`;
}

/**
 * Erzeugt eine testbare Service-Instanz fuer automatische & manuelle DEV-Manifest-/Lockfile-Backups.
 *
 * Nicht-destruktive Restore-Regel:
 * Beim Wiederherstellen werden alle im Snapshot gesicherten Manifeste/Lockfiles atomar im Projekt-Root
 * ueberschrieben. Spaeter neu entstandene Lockfiles, die im Snapshot nicht enthalten waren, werden NICHT
 * automatisch geloescht (stattdessen in `untouchedExtraManifests` ausgewiesen), um Datenverlust zu vermeiden.
 */
export function createDevBackupService(deps: DevBackupServiceDeps = {}): DevBackupService {
  let getDataFolderFn: () => string =
    typeof deps.getDataFolderFn === 'function' ? deps.getDataFolderFn : () => path.join(os.tmpdir(), 'SoftwareKatalog');
  let getFallbackUserDataFolderFn: () => string =
    typeof deps.getFallbackUserDataFolderFn === 'function' ? deps.getFallbackUserDataFolderFn : () => '';
  let getLegacyDataFolderFn: (() => string | null) | null =
    typeof deps.getLegacyDataFolderFn === 'function' ? deps.getLegacyDataFolderFn : null;
  let getTempDirFn: () => string = typeof deps.getTempDirFn === 'function' ? deps.getTempDirFn : () => os.tmpdir();
  let openPathFn: ((targetPath: string) => Promise<string>) | null =
    typeof deps.openPathFn === 'function' ? deps.openPathFn : null;
  let getProjectFn: (projectId: string) => DevProjectRef | null =
    typeof deps.getProjectFn === 'function' ? deps.getProjectFn : getDevProject;
  let scanProjectFn: (projectId: string, opts?: ScanDevProjectOptions) => Promise<DevScanLikeOutput> =
    typeof deps.scanProjectFn === 'function' ? deps.scanProjectFn : scanDevProject;
  let createJobFn: ((spec: CreateJobOptions) => JobHandle | null) | null =
    typeof deps.createJobFn === 'function' ? deps.createJobFn : null;
  let runManagerCliFn: (
    manager: string,
    args: string[],
    opts: RunDevManagerCliOptions
  ) => Promise<DevCliExecLikeResult> =
    typeof deps.runManagerCliFn === 'function' ? deps.runManagerCliFn : runDevManagerCli;
  let checkGitStatusFn: (projectPath: string) => Promise<DevBackupGitStatus> =
    typeof deps.checkGitStatusFn === 'function' ? deps.checkGitStatusFn : defaultCheckGitStatus;
  let onConsoleEventFn: ((event: DevConsoleEvent) => void) | null =
    typeof deps.onConsoleEvent === 'function' ? deps.onConsoleEvent : null;
  let nowFn: () => number = typeof deps.nowFn === 'function' ? deps.nowFn : () => Date.now();
  let randomUUIDFn: () => string =
    typeof deps.randomUUIDFn === 'function' ? deps.randomUUIDFn : () => crypto.randomUUID();
  let maxRetention: number =
    typeof deps.maxRetention === 'number' && Number.isFinite(deps.maxRetention) && deps.maxRetention > 0
      ? Math.trunc(deps.maxRetention)
      : DEFAULT_MAX_BACKUPS_PER_PROJECT;

  const migratedLegacyProjects = new Set<string>();

  function configure(options: DevBackupServiceDeps = {}): void {
    if (typeof options.getDataFolderFn === 'function') {
      getDataFolderFn = options.getDataFolderFn;
      migratedLegacyProjects.clear();
    }
    if (typeof options.getFallbackUserDataFolderFn === 'function') {
      getFallbackUserDataFolderFn = options.getFallbackUserDataFolderFn;
      migratedLegacyProjects.clear();
    }
    if (typeof options.getLegacyDataFolderFn === 'function' || options.getLegacyDataFolderFn === null) {
      getLegacyDataFolderFn = options.getLegacyDataFolderFn;
      migratedLegacyProjects.clear();
    }
    if (typeof options.getTempDirFn === 'function') {
      getTempDirFn = options.getTempDirFn;
      migratedLegacyProjects.clear();
    }
    if (typeof options.openPathFn === 'function' || options.openPathFn === null) {
      openPathFn = options.openPathFn;
    }
    if (typeof options.getProjectFn === 'function') getProjectFn = options.getProjectFn;
    if (typeof options.scanProjectFn === 'function') scanProjectFn = options.scanProjectFn;
    if (typeof options.createJobFn === 'function' || options.createJobFn === null) createJobFn = options.createJobFn;
    if (typeof options.runManagerCliFn === 'function') runManagerCliFn = options.runManagerCliFn;
    if (typeof options.checkGitStatusFn === 'function') checkGitStatusFn = options.checkGitStatusFn;
    if (typeof options.onConsoleEvent === 'function' || options.onConsoleEvent === null) {
      onConsoleEventFn = options.onConsoleEvent;
    }
    if (typeof options.nowFn === 'function') nowFn = options.nowFn;
    if (typeof options.randomUUIDFn === 'function') randomUUIDFn = options.randomUUIDFn;
    if (typeof options.maxRetention === 'number' && Number.isFinite(options.maxRetention) && options.maxRetention > 0) {
      maxRetention = Math.trunc(options.maxRetention);
    }
  }

  function emitConsole(event: DevConsoleEvent): void {
    if (!onConsoleEventFn) return;
    try {
      onConsoleEventFn({
        ...event,
        timestamp: event.timestamp ?? nowFn(),
      });
    } catch {
      // Listener-Fehler ignorieren
    }
  }

  function getBackupsRootDir(projectPath = ''): string {
    const resolved = resolveSafeDevBackupRootDir({
      preferredAppDataDir: getDataFolderFn(),
      fallbackUserDataDir: getFallbackUserDataFolderFn(),
      tempDir: getTempDirFn(),
      projectPath,
      platform: process.platform,
    });
    return resolved.backupRootDir;
  }

  function getProjectBackupsDir(projectId: string, projectPath?: string): string {
    const safeProject = sanitizeBackupDirSegment(projectId);
    if (!safeProject) {
      throw new Error('Ungueltige Projekt-ID fuer Backup.');
    }
    const resolvedProjectPath =
      typeof projectPath === 'string' ? projectPath : String(getProjectFn(projectId)?.path || '');
    const rootDir = getBackupsRootDir(resolvedProjectPath);
    const projectDir = path.join(rootDir, safeProject);
    if (resolvedProjectPath && isPathInsideDirectory(projectDir, resolvedProjectPath, process.platform)) {
      throw new Error('Backup-Verzeichnis darf niemals innerhalb des Projektordners liegen.');
    }
    return projectDir;
  }

  function getSnapshotDir(projectId: string, snapshotId: string, projectPath?: string): string {
    const projectDir = getProjectBackupsDir(projectId, projectPath);
    const safeSnap = sanitizeBackupDirSegment(snapshotId);
    if (!safeSnap || safeSnap !== snapshotId) {
      throw new Error('Ungueltige Snapshot-ID.');
    }
    const snapDir = path.join(projectDir, safeSnap);
    if (!isInsideDirectory(projectDir, snapDir)) {
      throw new Error('Ungueltiger Snapshot-Pfad.');
    }
    return snapDir;
  }

  async function moveSnapshotDirSafe(srcDir: string, destDir: string): Promise<boolean> {
    try {
      await fsp.mkdir(path.dirname(destDir), { recursive: true });
      try {
        await fsp.rename(srcDir, destDir);
        return true;
      } catch {
        await fsp.cp(srcDir, destDir, { recursive: true, force: false, errorOnExist: false });
        await fsp.rm(srcDir, { recursive: true, force: true });
        return true;
      }
    } catch {
      return false;
    }
  }

  async function removeDirIfEmpty(dirPath: string): Promise<void> {
    try {
      const remaining = await fsp.readdir(dirPath);
      if (remaining.length === 0) {
        await fsp.rmdir(dirPath);
      }
    } catch {
      // Nicht leer oder keine Berechtigung -> unveraendert lassen
    }
  }

  async function hasAnyValidSnapshotInDir(projectDir: string): Promise<boolean> {
    if (!(await pathExistsAsync(projectDir))) return false;
    try {
      const entries = await fsp.readdir(projectDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const metaPath = path.join(projectDir, entry.name, SNAPSHOT_META_FILENAME);
        const readRes = await readJsonWithBackupAsync<unknown>(metaPath, { fallback: null });
        if (readRes.ok && readRes.data && normalizeDevBackupSnapshot(readRes.data)) {
          return true;
        }
      }
    } catch {
      return false;
    }
    return false;
  }

  /**
   * Migriert einmalig bestehende Snapshots (ausschliesslich validierte snapshot.json-Ordner)
   * aus dem bisherigen App-data-Ordner in den neuen zentralen App-Backup-Ordner,
   * falls am neuen Zielort noch keine Snapshots vorliegen.
   */
  async function migrateLegacyProjectBackupsIfNeeded(projectId: string, targetProjectDir: string): Promise<void> {
    if (!getLegacyDataFolderFn) return;
    const safeProject = sanitizeBackupDirSegment(projectId);
    if (!safeProject) return;
    if (migratedLegacyProjects.has(safeProject)) return;

    const legacyBase = String(getLegacyDataFolderFn() || '').trim();
    if (!legacyBase) {
      migratedLegacyProjects.add(safeProject);
      return;
    }

    const legacyRoot = path.join(legacyBase, BACKUPS_DIRNAME);
    const legacyProjectDir = path.join(legacyRoot, safeProject);
    const sameDir =
      process.platform === 'win32'
        ? path.resolve(legacyProjectDir).toLowerCase() === path.resolve(targetProjectDir).toLowerCase()
        : path.resolve(legacyProjectDir) === path.resolve(targetProjectDir);
    if (sameDir || !(await pathExistsAsync(legacyProjectDir))) {
      migratedLegacyProjects.add(safeProject);
      return;
    }

    if (await hasAnyValidSnapshotInDir(targetProjectDir)) {
      migratedLegacyProjects.add(safeProject);
      return;
    }

    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(legacyProjectDir, { withFileTypes: true });
    } catch {
      migratedLegacyProjects.add(safeProject);
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const srcSnapDir = path.join(legacyProjectDir, entry.name);
      const metaPath = path.join(srcSnapDir, SNAPSHOT_META_FILENAME);
      const readRes = await readJsonWithBackupAsync<unknown>(metaPath, { fallback: null });
      const normalized = readRes.ok && readRes.data ? normalizeDevBackupSnapshot(readRes.data) : null;
      if (!normalized || sanitizeBackupDirSegment(normalized.projectId) !== safeProject) continue;

      const destSnapDir = path.join(targetProjectDir, entry.name);
      if (await pathExistsAsync(destSnapDir)) continue;
      await moveSnapshotDirSafe(srcSnapDir, destSnapDir);
    }

    await removeDirIfEmpty(legacyProjectDir);
    await removeDirIfEmpty(legacyRoot);
    migratedLegacyProjects.add(safeProject);
  }

  async function readProjectSnapshotsInternal(projectId: string): Promise<DevBackupSnapshot[]> {
    let projectDir: string;
    try {
      projectDir = getProjectBackupsDir(projectId);
    } catch {
      return [];
    }
    await migrateLegacyProjectBackupsIfNeeded(projectId, projectDir);
    if (!(await pathExistsAsync(projectDir))) return [];

    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(projectDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const snapshots: DevBackupSnapshot[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const metaPath = path.join(projectDir, entry.name, SNAPSHOT_META_FILENAME);
      const readRes = await readJsonWithBackupAsync<unknown>(metaPath, { fallback: null });
      if (!readRes.ok || !readRes.data) continue;
      const normalized = normalizeDevBackupSnapshot(readRes.data);
      if (normalized) {
        snapshots.push(normalized);
      }
    }

    return sortDevBackupSnapshots(snapshots);
  }

  async function enforceRetention(projectId: string): Promise<number> {
    const all = await readProjectSnapshotsInternal(projectId);
    const toPrune = selectSnapshotsToPrune(all, maxRetention);
    let pruned = 0;
    for (const oldSnap of toPrune) {
      try {
        const snapDir = getSnapshotDir(projectId, oldSnap.id);
        await fsp.rm(snapDir, { recursive: true, force: true });
        pruned += 1;
      } catch {
        // Aufraeumfehler fuer einzelne alte Snapshots ignorieren
      }
    }
    return pruned;
  }

  async function listRootBackupFiles(projectPath: string): Promise<string[]> {
    const dirents = await fsp.readdir(projectPath, { withFileTypes: true });
    const fileNames = dirents.filter((d) => d.isFile()).map((d) => d.name);
    return selectProjectBackupFiles(fileNames);
  }

  async function createProjectBackup(
    projectId: string,
    { reason = 'manual', manager = '', label = '' }: CreateDevBackupPayload = {}
  ): Promise<DevBackupMutationResponse> {
    const cleanId = String(projectId || '').trim();
    const project = getProjectFn(cleanId);
    if (!project) {
      return { success: false, notFound: true, error: 'Entwicklungsprojekt nicht gefunden.' };
    }
    if (!project.isAvailable) {
      return { success: false, unavailable: true, error: `Projektordner ist nicht erreichbar: ${project.path}` };
    }

    try {
      const candidateFiles = await listRootBackupFiles(project.path);
      if (candidateFiles.length === 0) {
        return {
          success: false,
          error: 'Keine Manifeste oder Lockfiles im Projektordner zum Sichern gefunden.',
        };
      }

      const now = nowFn();
      const projectBackupDir = getProjectBackupsDir(cleanId, project.path);
      await migrateLegacyProjectBackupsIfNeeded(cleanId, projectBackupDir);
      const snapshotId = makeSnapshotId(now, randomUUIDFn);
      const snapDir = getSnapshotDir(cleanId, snapshotId, project.path);
      const filesDir = path.join(snapDir, SNAPSHOT_FILES_DIRNAME);
      await fsp.mkdir(filesDir, { recursive: true });

      const backedUpFiles: DevBackupFileEntry[] = [];
      for (const fileName of candidateFiles) {
        if (!isDevBackupCandidateFile(fileName)) continue;
        const srcPath = path.join(project.path, fileName);
        const destPath = path.join(filesDir, fileName);
        const contentBuf = await fsp.readFile(srcPath);
        await fsp.writeFile(destPath, contentBuf);
        const sha256 = crypto.createHash('sha256').update(contentBuf).digest('hex');
        backedUpFiles.push({
          name: fileName,
          size: contentBuf.byteLength,
          sha256,
        });
      }

      const gitStatus = await checkGitStatusFn(project.path);
      const snapshot: DevBackupSnapshot = {
        id: snapshotId,
        projectId: cleanId,
        projectName: project.name,
        projectPath: project.path,
        createdAt: now,
        reason: normalizeDevBackupReason(reason),
        manager: String(manager || '')
          .trim()
          .toLowerCase(),
        label: String(label || '').trim(),
        files: backedUpFiles,
        gitDirtyWarning: Boolean(gitStatus.dirty),
        gitDirtyCount: gitStatus.dirtyCount,
      };

      const metaPath = path.join(snapDir, SNAPSHOT_META_FILENAME);
      await writeJsonAtomicAsync(metaPath, snapshot, { createBackup: false });

      const prunedCount = await enforceRetention(cleanId);
      const snapshots = await readProjectSnapshotsInternal(cleanId);

      return {
        success: true,
        snapshot,
        snapshots,
        prunedCount,
      };
    } catch (err: unknown) {
      return {
        success: false,
        error: getErrorMessage(err, 'Projekt-Backup konnte nicht erstellt werden.'),
      };
    }
  }

  async function listProjectBackups(projectId: string): Promise<DevBackupListResponse> {
    const cleanId = String(projectId || '').trim();
    if (!cleanId) {
      return { success: false, snapshots: [], error: 'Keine Projekt-ID angegeben.' };
    }
    try {
      const backupDir = getProjectBackupsDir(cleanId);
      const snapshots = await readProjectSnapshotsInternal(cleanId);
      return { success: true, snapshots, backupDir };
    } catch (err: unknown) {
      return {
        success: false,
        snapshots: [],
        error: getErrorMessage(err, 'Backups konnten nicht geladen werden.'),
      };
    }
  }

  async function openProjectBackupsFolder(projectId: string): Promise<DevBackupOpenFolderResponse> {
    const cleanId = String(projectId || '').trim();
    if (!cleanId) {
      return { success: false, error: 'Keine Projekt-ID angegeben.' };
    }
    try {
      const dir = getProjectBackupsDir(cleanId);
      await migrateLegacyProjectBackupsIfNeeded(cleanId, dir);
      await fsp.mkdir(dir, { recursive: true });
      if (openPathFn) {
        const openErr = await openPathFn(dir);
        if (openErr) {
          return { success: false, dir, error: openErr };
        }
      }
      return { success: true, dir };
    } catch (err: unknown) {
      return {
        success: false,
        error: getErrorMessage(err, 'Backup-Ordner konnte nicht geoeffnet werden.'),
      };
    }
  }

  async function deleteProjectBackup(projectId: string, snapshotId: string): Promise<DevBackupMutationResponse> {
    const cleanProjectId = String(projectId || '').trim();
    const cleanSnapId = String(snapshotId || '').trim();
    if (!cleanProjectId || !cleanSnapId) {
      return { success: false, error: 'Projekt-ID und Snapshot-ID sind erforderlich.' };
    }

    try {
      const projectDir = getProjectBackupsDir(cleanProjectId);
      await migrateLegacyProjectBackupsIfNeeded(cleanProjectId, projectDir);
      const snapDir = getSnapshotDir(cleanProjectId, cleanSnapId);
      if (!(await pathExistsAsync(snapDir))) {
        return { success: false, notFound: true, error: 'Backup-Snapshot nicht gefunden.' };
      }
      await fsp.rm(snapDir, { recursive: true, force: true });
      const snapshots = await readProjectSnapshotsInternal(cleanProjectId);
      return { success: true, snapshots };
    } catch (err: unknown) {
      return {
        success: false,
        error: getErrorMessage(err, 'Backup konnte nicht geloescht werden.'),
      };
    }
  }

  async function runSingleRollbackSync(
    project: DevProjectRef,
    manager: string,
    restoredFiles: readonly string[],
    { signal = null, jobId = null }: { signal?: AbortSignal | null; jobId?: string | null } = {}
  ): Promise<DevRollbackSyncStepResult & { canceled?: boolean }> {
    const plan = buildDevRollbackSyncCommand(manager, { restoredFiles });
    const runId = randomUUIDFn();
    const startedAt = nowFn();

    const executeArgs = async (
      args: string[],
      labelCmd: string,
      isFallback: boolean
    ): Promise<DevCliExecLikeResult> => {
      if (!isFallback) {
        emitConsole({
          runId,
          jobId,
          projectId: project.id,
          manager,
          action: 'dev-rollback-sync',
          phase: 'start',
          command: labelCmd,
          cwd: project.path,
          timestamp: startedAt,
        });
      } else {
        emitConsole({
          runId,
          jobId,
          projectId: project.id,
          manager,
          action: 'dev-rollback-sync',
          phase: 'chunk',
          stream: 'system',
          text: `Fallback -> ${labelCmd}\n`,
        });
      }

      let streamedStdout = false;
      let streamedStderr = false;
      const res = await runManagerCliFn(manager, args, {
        projectPath: project.path,
        signal,
        timeoutMs: ROLLBACK_SYNC_TIMEOUT_MS,
        onStdout: (chunk) => {
          streamedStdout = true;
          emitConsole({
            runId,
            jobId,
            projectId: project.id,
            manager,
            action: 'dev-rollback-sync',
            phase: 'chunk',
            stream: 'stdout',
            text: chunk,
          });
        },
        onStderr: (chunk) => {
          streamedStderr = true;
          emitConsole({
            runId,
            jobId,
            projectId: project.id,
            manager,
            action: 'dev-rollback-sync',
            phase: 'chunk',
            stream: 'stderr',
            text: chunk,
          });
        },
      });

      if (!streamedStdout && res.stdout) {
        emitConsole({
          runId,
          jobId,
          projectId: project.id,
          manager,
          action: 'dev-rollback-sync',
          phase: 'chunk',
          stream: 'stdout',
          text: res.stdout,
        });
      }
      if (!streamedStderr && res.stderr) {
        emitConsole({
          runId,
          jobId,
          projectId: project.id,
          manager,
          action: 'dev-rollback-sync',
          phase: 'chunk',
          stream: 'stderr',
          text: res.stderr,
        });
      }
      return res;
    };

    const primaryRes = await executeArgs(plan.primaryArgs, plan.description, false);
    if (signal?.aborted || primaryRes.aborted) {
      const endedAt = nowFn();
      emitConsole({
        runId,
        jobId,
        projectId: project.id,
        manager,
        action: 'dev-rollback-sync',
        phase: 'end',
        command: plan.description,
        cwd: project.path,
        exitCode: primaryRes.code ?? -1,
        durationMs: Math.max(0, endedAt - startedAt),
        cancelled: true,
        timestamp: endedAt,
      });
      return {
        manager,
        command: plan.description,
        usedFallback: false,
        success: false,
        canceled: true,
        exitCode: primaryRes.code,
      };
    }

    if (primaryRes.code === 0) {
      const endedAt = nowFn();
      emitConsole({
        runId,
        jobId,
        projectId: project.id,
        manager,
        action: 'dev-rollback-sync',
        phase: 'end',
        command: plan.description,
        cwd: project.path,
        exitCode: 0,
        durationMs: Math.max(0, endedAt - startedAt),
        cancelled: false,
        timestamp: endedAt,
      });
      return {
        manager,
        command: plan.description,
        usedFallback: false,
        success: true,
        exitCode: 0,
      };
    }

    // Falls strikter Lockfile-Sync (z. B. `npm ci` / `--frozen-lockfile`) scheitert und ein Fallback definiert ist
    if (plan.fallbackArgs && !primaryRes.notFound) {
      const fallbackRes = await executeArgs(plan.fallbackArgs, plan.fallbackDescription, true);
      const endedAt = nowFn();
      const canceled = Boolean(signal?.aborted || fallbackRes.aborted);
      emitConsole({
        runId,
        jobId,
        projectId: project.id,
        manager,
        action: 'dev-rollback-sync',
        phase: 'end',
        command: plan.fallbackDescription,
        cwd: project.path,
        exitCode: fallbackRes.code ?? -1,
        durationMs: Math.max(0, endedAt - startedAt),
        cancelled: canceled,
        timestamp: endedAt,
      });
      if (canceled) {
        return {
          manager,
          command: plan.fallbackDescription,
          usedFallback: true,
          success: false,
          canceled: true,
          exitCode: fallbackRes.code,
        };
      }
      if (fallbackRes.code === 0) {
        return {
          manager,
          command: plan.fallbackDescription,
          usedFallback: true,
          success: true,
          exitCode: 0,
        };
      }
      const errMsg = (
        fallbackRes.stderr ||
        fallbackRes.stdout ||
        fallbackRes.error ||
        `${manager}-Fehlercode ${fallbackRes.code}`
      ).trim();
      return {
        manager,
        command: plan.fallbackDescription,
        usedFallback: true,
        success: false,
        exitCode: fallbackRes.code,
        error: errMsg,
      };
    }

    const endedAt = nowFn();
    const errMsg = (
      primaryRes.stderr ||
      primaryRes.stdout ||
      primaryRes.error ||
      `${manager}-Fehlercode ${primaryRes.code}`
    ).trim();
    emitConsole({
      runId,
      jobId,
      projectId: project.id,
      manager,
      action: 'dev-rollback-sync',
      phase: 'end',
      command: plan.description,
      cwd: project.path,
      exitCode: primaryRes.code ?? -1,
      durationMs: Math.max(0, endedAt - startedAt),
      cancelled: false,
      timestamp: endedAt,
    });
    return {
      manager,
      command: plan.description,
      usedFallback: false,
      success: false,
      exitCode: primaryRes.code,
      error: errMsg,
    };
  }

  async function restoreProjectBackup(
    projectId: string,
    snapshotId: string,
    { runSync = true, signal = null, useJob = true, checkUpdates = true }: RestoreDevBackupOptions = {}
  ): Promise<DevBackupRestoreResponse> {
    const cleanProjectId = String(projectId || '').trim();
    const cleanSnapId = String(snapshotId || '').trim();
    const project = getProjectFn(cleanProjectId);
    if (!project) {
      return { success: false, notFound: true, error: 'Entwicklungsprojekt nicht gefunden.' };
    }
    if (!project.isAvailable) {
      return { success: false, unavailable: true, error: `Projektordner ist nicht erreichbar: ${project.path}` };
    }

    let snapDir: string;
    try {
      const projectDir = getProjectBackupsDir(cleanProjectId, project.path);
      await migrateLegacyProjectBackupsIfNeeded(cleanProjectId, projectDir);
      snapDir = getSnapshotDir(cleanProjectId, cleanSnapId, project.path);
    } catch (err: unknown) {
      return { success: false, error: getErrorMessage(err, 'Ungueltige Snapshot-ID.') };
    }

    const metaPath = path.join(snapDir, SNAPSHOT_META_FILENAME);
    const metaRead = await readJsonWithBackupAsync<unknown>(metaPath, { fallback: null });
    const snapshot = metaRead.ok ? normalizeDevBackupSnapshot(metaRead.data) : null;
    if (!snapshot) {
      return { success: false, notFound: true, error: 'Backup-Snapshot nicht gefunden oder beschaedigt.' };
    }

    const filesDir = path.join(snapDir, SNAPSHOT_FILES_DIRNAME);
    if (!(await pathExistsAsync(filesDir))) {
      return { success: false, notFound: true, error: 'Backup-Dateien nicht gefunden.' };
    }

    let job: JobHandle | null = null;
    if (useJob && createJobFn) {
      job = createJobFn({
        type: 'dev-rollback',
        title: `${project.name}: Backup wiederherstellen`,
        dedupeKey: `dev-action:${cleanProjectId}`,
        cancelable: true,
      });
      if (!job) {
        return {
          success: false,
          alreadyRunning: true,
          error: 'In diesem Projekt laeuft bereits eine Paket-Aktion.',
        };
      }
      job.update(10, 'Erstelle Sicherheits-Snapshot (pre-rollback)...');
    }

    const activeSignal = job ? job.signal : signal;

    try {
      // 1. Sicherheits-Snapshot des aktuellen Projektstands anlegen, bevor etwas ueberschrieben wird
      const preBackupRes = await createProjectBackup(cleanProjectId, {
        reason: 'pre-rollback',
        manager: snapshot.manager,
        label: `Before restoring ${snapshot.id}`,
      });
      const preRollbackBackup = preBackupRes.success ? (preBackupRes.snapshot ?? null) : null;

      if (activeSignal?.aborted) {
        job?.finish('canceled', 'Wiederherstellung abgebrochen.', { autoRemoveMs: 3500 });
        return { success: false, canceled: true, preRollbackBackup };
      }

      // 2. Alle gesicherten Manifeste/Lockfiles atomar im Projekt-Root wiederherstellen (nicht-destruktiv)
      job?.update(30, 'Stelle Manifeste & Lockfiles atomar wieder her...');
      const currentRootManifests = await listRootBackupFiles(project.path);
      const restoredFiles: string[] = [];

      for (const fileEntry of snapshot.files) {
        if (!isDevBackupCandidateFile(fileEntry.name)) continue;
        const srcFile = path.join(filesDir, fileEntry.name);
        if (!(await pathExistsAsync(srcFile))) continue;
        const destFile = path.join(project.path, fileEntry.name);
        await copyFileAtomicAsync(srcFile, destFile);
        restoredFiles.push(fileEntry.name);
      }

      const restoredLower = new Set(restoredFiles.map((f) => f.toLowerCase()));
      const untouchedExtraManifests = currentRootManifests.filter((f) => !restoredLower.has(f.toLowerCase()));

      if (restoredFiles.length === 0) {
        job?.finish('error', 'Keine Dateien zum Wiederherstellen vorhanden.', { autoRemoveMs: 5000 });
        return {
          success: false,
          preRollbackBackup,
          error: 'Im Backup waren keine wiederherstellbaren Dateien enthalten.',
        };
      }

      // 3. Optional deterministischen Lockfile-Sync ausfuehren und in Live-Konsole streamen
      const syncResults: DevRollbackSyncStepResult[] = [];
      let syncRan = false;
      if (runSync) {
        const managersToSync = detectRollbackManagersFromFiles(restoredFiles);
        syncRan = managersToSync.length > 0;
        for (let i = 0; i < managersToSync.length; i++) {
          if (activeSignal?.aborted) {
            job?.finish('canceled', 'Rollback-Sync abgebrochen.', { autoRemoveMs: 3500 });
            return {
              success: false,
              canceled: true,
              restoredSnapshot: snapshot,
              preRollbackBackup,
              restoredFiles,
              untouchedExtraManifests,
              syncRan,
              syncResults,
            };
          }
          const mgr = managersToSync[i];
          const pct = 45 + Math.round((i / Math.max(1, managersToSync.length)) * 35);
          job?.update(pct, `Synchronisiere Umgebung (${mgr})...`);
          const stepRes = await runSingleRollbackSync(project, mgr, restoredFiles, {
            signal: activeSignal,
            jobId: job?.id ?? null,
          });
          syncResults.push({
            manager: stepRes.manager,
            command: stepRes.command,
            usedFallback: stepRes.usedFallback,
            success: stepRes.success,
            exitCode: stepRes.exitCode,
            ...(stepRes.error ? { error: stepRes.error } : {}),
          });
          if (stepRes.canceled) {
            job?.finish('canceled', 'Rollback-Sync abgebrochen.', { autoRemoveMs: 3500 });
            return {
              success: false,
              canceled: true,
              restoredSnapshot: snapshot,
              preRollbackBackup,
              restoredFiles,
              untouchedExtraManifests,
              syncRan,
              syncResults,
            };
          }
          if (!stepRes.success) {
            const errMsg = stepRes.error || `Rollback-Sync fuer ${mgr} fehlgeschlagen.`;
            job?.finish('error', errMsg.slice(0, 180), { autoRemoveMs: 6000 });
            return {
              success: false,
              restoredSnapshot: snapshot,
              preRollbackBackup,
              restoredFiles,
              untouchedExtraManifests,
              syncRan,
              syncResults,
              error: errMsg,
            };
          }
        }
      }

      // 4. Projekt-Rescan ausfuehren, damit die UI den wiederhergestellten Stand sofort anzeigt
      job?.update(85, `Scanne Projekt ${project.name} neu...`);
      const scan = await scanProjectFn(cleanProjectId, {
        useJob: false,
        signal: activeSignal,
        checkUpdates,
      });

      if (activeSignal?.aborted || scan?.canceled) {
        job?.finish('canceled', 'Wiederherstellung abgebrochen.', { autoRemoveMs: 3500 });
        return {
          success: false,
          canceled: true,
          restoredSnapshot: snapshot,
          preRollbackBackup,
          restoredFiles,
          untouchedExtraManifests,
          syncRan,
          syncResults,
        };
      }

      job?.finish('done', 'Backup wiederhergestellt', { autoRemoveMs: 3500 });
      return {
        success: true,
        restoredSnapshot: snapshot,
        preRollbackBackup,
        restoredFiles,
        untouchedExtraManifests,
        syncRan,
        syncResults,
        scan,
      };
    } catch (err: unknown) {
      const msg = getErrorMessage(err, 'Backup konnte nicht wiederhergestellt werden.');
      job?.finish('error', msg.slice(0, 180), { autoRemoveMs: 6000 });
      return { success: false, error: msg };
    }
  }

  return {
    configure,
    createProjectBackup,
    listProjectBackups,
    deleteProjectBackup,
    restoreProjectBackup,
    openProjectBackupsFolder,
  };
}

const defaultBackupService = createDevBackupService();

export const configureDevBackupService = (options?: DevBackupServiceDeps): void =>
  defaultBackupService.configure(options);
export const createProjectBackup = (
  projectId: string,
  payload?: CreateDevBackupPayload
): Promise<DevBackupMutationResponse> => defaultBackupService.createProjectBackup(projectId, payload);
export const listProjectBackups = (projectId: string): Promise<DevBackupListResponse> =>
  defaultBackupService.listProjectBackups(projectId);
export const deleteProjectBackup = (projectId: string, snapshotId: string): Promise<DevBackupMutationResponse> =>
  defaultBackupService.deleteProjectBackup(projectId, snapshotId);
export const restoreProjectBackup = (
  projectId: string,
  snapshotId: string,
  opts?: RestoreDevBackupOptions
): Promise<DevBackupRestoreResponse> => defaultBackupService.restoreProjectBackup(projectId, snapshotId, opts);
export const openProjectBackupsFolder = (projectId: string): Promise<DevBackupOpenFolderResponse> =>
  defaultBackupService.openProjectBackupsFolder(projectId);
