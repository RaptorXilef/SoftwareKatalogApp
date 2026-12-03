import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  type DevProjectInput,
  type DevProjectRecord,
  isSameProjectPath,
  normalizeDevProjectRecord,
  validateDevProjectInput,
} from '../../shared/dev-projects-logic.ts';

const DEV_PROJECTS_FILENAME = 'dev-projects.json';

export interface DevProjectWithAvailability extends DevProjectRecord {
  isAvailable: boolean;
}

export interface DevProjectUpdatePatch extends DevProjectInput {
  lastScannedAt?: number | null;
}

export interface DevProjectsServiceDeps {
  getDataFolderFn?: () => string;
  existsSyncFn?: (targetPath: string) => boolean;
  statSyncFn?: (targetPath: string) => { isDirectory: () => boolean };
  nowFn?: () => number;
  randomUUIDFn?: () => string;
}

export type ListDevProjectsResult = {
  success: boolean;
  projects: DevProjectWithAvailability[];
  error?: string;
};

export type DevProjectMutationResponse = {
  success: boolean;
  project?: DevProjectWithAvailability;
  projects?: DevProjectWithAvailability[];
  error?: string;
};

export interface DevProjectsService {
  configure: (options?: DevProjectsServiceDeps) => void;
  listDevProjects: () => ListDevProjectsResult;
  getDevProject: (projectId: string) => DevProjectWithAvailability | null;
  addDevProject: (input?: DevProjectInput) => DevProjectMutationResponse;
  updateDevProject: (projectId: string, patch?: DevProjectUpdatePatch) => DevProjectMutationResponse;
  removeDevProject: (projectId: string) => DevProjectMutationResponse;
  markDevProjectScanned: (projectId: string, scannedAt?: number) => DevProjectMutationResponse;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function defaultCheckPathAvailable(
  dirPath: string,
  existsSyncFn: (targetPath: string) => boolean,
  statSyncFn: (targetPath: string) => { isDirectory: () => boolean }
): boolean {
  if (!dirPath) return false;
  try {
    return Boolean(existsSyncFn(dirPath) && statSyncFn(dirPath).isDirectory());
  } catch {
    return false;
  }
}

function writeFileAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf-8');
    fs.renameSync(tmpPath, filePath);
  } finally {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Temp-Datei konnte nicht bereinigt werden
    }
  }
}

/**
 * Erzeugt eine isolierte Service-Instanz fuer lokale Entwicklungsprojekte in `data/dev-projects.json`.
 */
export function createDevProjectsService(deps: DevProjectsServiceDeps = {}): DevProjectsService {
  let getDataFolderFn: () => string =
    typeof deps.getDataFolderFn === 'function' ? deps.getDataFolderFn : () => path.join(process.cwd(), 'data');
  let existsSyncFn: (targetPath: string) => boolean =
    typeof deps.existsSyncFn === 'function' ? deps.existsSyncFn : fs.existsSync;
  let statSyncFn: (targetPath: string) => { isDirectory: () => boolean } =
    typeof deps.statSyncFn === 'function' ? deps.statSyncFn : fs.statSync;
  let nowFn: () => number = typeof deps.nowFn === 'function' ? deps.nowFn : () => Date.now();
  let randomUUIDFn: () => string =
    typeof deps.randomUUIDFn === 'function' ? deps.randomUUIDFn : () => crypto.randomUUID();

  function configure(options: DevProjectsServiceDeps = {}): void {
    if (typeof options.getDataFolderFn === 'function') getDataFolderFn = options.getDataFolderFn;
    if (typeof options.existsSyncFn === 'function') existsSyncFn = options.existsSyncFn;
    if (typeof options.statSyncFn === 'function') statSyncFn = options.statSyncFn;
    if (typeof options.nowFn === 'function') nowFn = options.nowFn;
    if (typeof options.randomUUIDFn === 'function') randomUUIDFn = options.randomUUIDFn;
  }

  function getFilePath(): string {
    return path.join(getDataFolderFn(), DEV_PROJECTS_FILENAME);
  }

  function checkPathAvailable(dirPath: string): boolean {
    return defaultCheckPathAvailable(dirPath, existsSyncFn, statSyncFn);
  }

  function enrichWithAvailability(project: DevProjectRecord): DevProjectWithAvailability {
    return {
      ...project,
      isAvailable: checkPathAvailable(project.path),
    };
  }

  function readProjectsFromDisk(): DevProjectRecord[] {
    const filePath = getFilePath();
    if (!fs.existsSync(filePath)) return [];
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      const list = Array.isArray(raw)
        ? raw
        : raw && typeof raw === 'object' && 'projects' in raw && Array.isArray(raw.projects)
          ? raw.projects
          : [];
      return list.map((p) => normalizeDevProjectRecord(p)).filter((p) => Boolean(p.id && p.path));
    } catch (err: unknown) {
      console.error('Fehler beim Lesen der data/dev-projects.json:', err);
      return [];
    }
  }

  function writeProjectsToDisk(projects: readonly DevProjectRecord[]): void {
    const clean = projects.map((p) => normalizeDevProjectRecord(p)).filter((p) => Boolean(p.id && p.path));
    writeFileAtomic(getFilePath(), JSON.stringify(clean, null, 2));
  }

  function listDevProjects(): ListDevProjectsResult {
    try {
      const projects = readProjectsFromDisk().map(enrichWithAvailability);
      return { success: true, projects };
    } catch (err: unknown) {
      return { success: false, projects: [], error: getErrorMessage(err, 'Projekte konnten nicht geladen werden.') };
    }
  }

  function getDevProject(projectId: string): DevProjectWithAvailability | null {
    const cleanId = String(projectId || '').trim();
    if (!cleanId) return null;
    const found = readProjectsFromDisk().find((p) => p.id === cleanId);
    return found ? enrichWithAvailability(found) : null;
  }

  function addDevProject(input: DevProjectInput = {}): DevProjectMutationResponse {
    try {
      const validation = validateDevProjectInput(input);
      if (!validation.valid) {
        return { success: false, error: 'error' in validation ? validation.error : 'Ungueltige Projektdaten.' };
      }

      const projects = readProjectsFromDisk();
      if (projects.some((p) => isSameProjectPath(p.path, validation.path))) {
        return { success: false, error: 'Dieser Projektordner ist bereits verknuepft.' };
      }

      const now = nowFn();
      const record = normalizeDevProjectRecord(
        {
          id: randomUUIDFn(),
          name: validation.name,
          path: validation.path,
          icon: validation.icon,
          notes: validation.notes,
          createdAt: now,
          updatedAt: now,
          lastScannedAt: null,
        },
        { now }
      );

      projects.push(record);
      writeProjectsToDisk(projects);

      return {
        success: true,
        project: enrichWithAvailability(record),
        projects: projects.map(enrichWithAvailability),
      };
    } catch (err: unknown) {
      return { success: false, error: getErrorMessage(err, 'Projekt konnte nicht gespeichert werden.') };
    }
  }

  function updateDevProject(projectId: string, patch: DevProjectUpdatePatch = {}): DevProjectMutationResponse {
    try {
      const cleanId = String(projectId || '').trim();
      if (!cleanId) return { success: false, error: 'Keine Projekt-ID angegeben.' };

      const projects = readProjectsFromDisk();
      const idx = projects.findIndex((p) => p.id === cleanId);
      if (idx === -1) {
        return { success: false, error: 'Projekt nicht gefunden.' };
      }

      const existing = projects[idx];
      const candidateInput: DevProjectInput = {
        path: patch?.path !== undefined ? patch.path : existing.path,
        name: patch?.name !== undefined ? patch.name : existing.name,
        icon: patch?.icon !== undefined ? patch.icon : existing.icon,
        notes: patch?.notes !== undefined ? patch.notes : existing.notes,
      };
      const validation = validateDevProjectInput(candidateInput);
      if (!validation.valid) {
        return { success: false, error: 'error' in validation ? validation.error : 'Ungueltige Projektdaten.' };
      }

      const duplicate = projects.some((p, i) => i !== idx && isSameProjectPath(p.path, validation.path));
      if (duplicate) {
        return { success: false, error: 'Ein anderes Projekt verweist bereits auf diesen Ordner.' };
      }

      const now = nowFn();
      const updated = normalizeDevProjectRecord(
        {
          ...existing,
          name: validation.name,
          path: validation.path,
          icon: validation.icon,
          notes: validation.notes,
          updatedAt: now,
          lastScannedAt: patch?.lastScannedAt !== undefined ? patch.lastScannedAt : existing.lastScannedAt,
        },
        { now }
      );

      projects[idx] = updated;
      writeProjectsToDisk(projects);

      return {
        success: true,
        project: enrichWithAvailability(updated),
        projects: projects.map(enrichWithAvailability),
      };
    } catch (err: unknown) {
      return { success: false, error: getErrorMessage(err, 'Projekt konnte nicht aktualisiert werden.') };
    }
  }

  function removeDevProject(projectId: string): DevProjectMutationResponse {
    try {
      const cleanId = String(projectId || '').trim();
      if (!cleanId) return { success: false, error: 'Keine Projekt-ID angegeben.' };

      const projects = readProjectsFromDisk();
      const next = projects.filter((p) => p.id !== cleanId);
      if (next.length === projects.length) {
        return { success: false, error: 'Projekt nicht gefunden.' };
      }

      writeProjectsToDisk(next);
      return {
        success: true,
        projects: next.map(enrichWithAvailability),
      };
    } catch (err: unknown) {
      return { success: false, error: getErrorMessage(err, 'Projekt konnte nicht entfernt werden.') };
    }
  }

  function markDevProjectScanned(projectId: string, scannedAt: number = nowFn()): DevProjectMutationResponse {
    try {
      const cleanId = String(projectId || '').trim();
      if (!cleanId) return { success: false, error: 'Keine Projekt-ID angegeben.' };

      const projects = readProjectsFromDisk();
      const idx = projects.findIndex((p) => p.id === cleanId);
      if (idx === -1) return { success: false, error: 'Projekt nicht gefunden.' };

      const existing = projects[idx];
      const updated = normalizeDevProjectRecord({
        ...existing,
        lastScannedAt: Number.isFinite(scannedAt) ? Number(scannedAt) : nowFn(),
      });
      projects[idx] = updated;
      writeProjectsToDisk(projects);

      return { success: true, project: enrichWithAvailability(updated) };
    } catch (err: unknown) {
      return {
        success: false,
        error: getErrorMessage(err, 'Scan-Zeitstempel konnte nicht gespeichert werden.'),
      };
    }
  }

  return {
    configure,
    listDevProjects,
    getDevProject,
    addDevProject,
    updateDevProject,
    removeDevProject,
    markDevProjectScanned,
  };
}

const defaultService = createDevProjectsService();

export const configureDevProjectsService = (options?: DevProjectsServiceDeps): void =>
  defaultService.configure(options);
export const listDevProjects = (): ListDevProjectsResult => defaultService.listDevProjects();
export const getDevProject = (projectId: string): DevProjectWithAvailability | null =>
  defaultService.getDevProject(projectId);
export const addDevProject = (input?: DevProjectInput): DevProjectMutationResponse =>
  defaultService.addDevProject(input);
export const updateDevProject = (projectId: string, patch?: DevProjectUpdatePatch): DevProjectMutationResponse =>
  defaultService.updateDevProject(projectId, patch);
export const removeDevProject = (projectId: string): DevProjectMutationResponse =>
  defaultService.removeDevProject(projectId);
export const markDevProjectScanned = (projectId: string, scannedAt?: number): DevProjectMutationResponse =>
  defaultService.markDevProjectScanned(projectId, scannedAt);
