import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  addDevProjectTypeToList,
  DEFAULT_DEV_PROJECT_TYPES,
  DEV_PROJECTS_STORE_SCHEMA_VERSION,
  type DevProjectIcon,
  type DevProjectInput,
  type DevProjectRecord,
  type DevProjectsStoreData,
  isAllowedDevProjectIconExtension,
  isSameProjectPath,
  isValidDevProjectIconFileName,
  MAX_DEV_PROJECT_ICON_BYTES,
  mergeDevProjectTypes,
  normalizeDevProjectRecord,
  normalizeDevProjectsStoreData,
  removeDevProjectTypeFromList,
  renameDevProjectTypeInStore,
  validateDevProjectInput,
} from '../../shared/dev-projects-logic.ts';
import { writeJsonAtomicAsync, writeJsonAtomicSync } from '../safe-json-store.ts';

const DEV_PROJECTS_FILENAME = 'dev-projects.json';
const DEV_PROJECT_ICONS_DIRNAME = 'dev-project-icons';

export interface DevProjectWithAvailability extends DevProjectRecord {
  isAvailable: boolean;
  iconPath?: string | null;
}

export interface DevProjectUpdatePatch extends DevProjectInput {
  lastScannedAt?: number | null;
}

interface DevProjectIconOpenDialogOptions {
  title?: string;
  properties?: Array<'openFile'>;
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface DevProjectsServiceDeps {
  getDataFolderFn?: () => string;
  existsSyncFn?: (targetPath: string) => boolean;
  statSyncFn?: (targetPath: string) => { isDirectory: () => boolean };
  showOpenDialogFn?:
    | ((opts: DevProjectIconOpenDialogOptions) => Promise<{ canceled: boolean; filePaths: string[] }>)
    | null;
  nowFn?: () => number;
  randomUUIDFn?: () => string;
}

export type ListDevProjectsResult = {
  success: boolean;
  projects: DevProjectWithAvailability[];
  projectTypes: string[];
  error?: string;
};

export type DevProjectMutationResponse = {
  success: boolean;
  project?: DevProjectWithAvailability;
  projects?: DevProjectWithAvailability[];
  projectTypes?: string[];
  error?: string;
};

export interface ManageDevProjectTypesPayload {
  action: 'add' | 'rename' | 'remove';
  name: string;
  newName?: string;
  updateProjects?: boolean;
}

export type ManageDevProjectTypesResponse = {
  success: boolean;
  projectTypes: string[];
  projects?: DevProjectWithAvailability[];
  updatedProjectsCount?: number;
  error?: string;
};

export interface PickDevProjectIconOptions {
  projectId?: string;
  filePath?: string;
  applyImmediately?: boolean;
  title?: string;
}

export type PickDevProjectIconResponse = {
  success: boolean;
  canceled?: boolean;
  icon?: DevProjectIcon | null;
  iconPath?: string | null;
  project?: DevProjectWithAvailability;
  projects?: DevProjectWithAvailability[];
  projectTypes?: string[];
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
  manageDevProjectTypes: (payload?: ManageDevProjectTypesPayload) => Promise<ManageDevProjectTypesResponse>;
  pickDevProjectIcon: (opts?: PickDevProjectIconOptions) => Promise<PickDevProjectIconResponse>;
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

function isInsideDirStrict(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidatePath));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Erzeugt eine isolierte Service-Instanz fuer lokale Entwicklungsprojekte in `dev-projects.json`.
 */
export function createDevProjectsService(deps: DevProjectsServiceDeps = {}): DevProjectsService {
  let getDataFolderFn: () => string =
    typeof deps.getDataFolderFn === 'function' ? deps.getDataFolderFn : () => path.join(process.cwd(), 'data');
  let existsSyncFn: (targetPath: string) => boolean =
    typeof deps.existsSyncFn === 'function' ? deps.existsSyncFn : fs.existsSync;
  let statSyncFn: (targetPath: string) => { isDirectory: () => boolean } =
    typeof deps.statSyncFn === 'function' ? deps.statSyncFn : fs.statSync;
  let showOpenDialogFn:
    | ((opts: DevProjectIconOpenDialogOptions) => Promise<{ canceled: boolean; filePaths: string[] }>)
    | null = typeof deps.showOpenDialogFn === 'function' ? deps.showOpenDialogFn : null;
  let nowFn: () => number = typeof deps.nowFn === 'function' ? deps.nowFn : () => Date.now();
  let randomUUIDFn: () => string =
    typeof deps.randomUUIDFn === 'function' ? deps.randomUUIDFn : () => crypto.randomUUID();

  function configure(options: DevProjectsServiceDeps = {}): void {
    if (typeof options.getDataFolderFn === 'function') getDataFolderFn = options.getDataFolderFn;
    if (typeof options.existsSyncFn === 'function') existsSyncFn = options.existsSyncFn;
    if (typeof options.statSyncFn === 'function') statSyncFn = options.statSyncFn;
    if (typeof options.showOpenDialogFn === 'function' || options.showOpenDialogFn === null) {
      showOpenDialogFn = options.showOpenDialogFn;
    }
    if (typeof options.nowFn === 'function') nowFn = options.nowFn;
    if (typeof options.randomUUIDFn === 'function') randomUUIDFn = options.randomUUIDFn;
  }

  function getFilePath(): string {
    return path.join(getDataFolderFn(), DEV_PROJECTS_FILENAME);
  }

  function getIconsDir(): string {
    return path.join(getDataFolderFn(), DEV_PROJECT_ICONS_DIRNAME);
  }

  function resolveProjectIconPath(icon: DevProjectIcon | null | undefined): string | null {
    if (icon?.kind !== 'file' || !isValidDevProjectIconFileName(icon.fileName)) {
      return null;
    }
    const iconsDir = getIconsDir();
    const candidate = path.join(iconsDir, icon.fileName);
    if (!isInsideDirStrict(iconsDir, candidate)) return null;
    try {
      return fs.existsSync(candidate) ? candidate : null;
    } catch {
      return null;
    }
  }

  function cleanupOrphanedIconFileSync(
    fileName: string | null | undefined,
    remainingProjects: readonly DevProjectRecord[]
  ): void {
    if (!fileName || !isValidDevProjectIconFileName(fileName)) return;
    const stillUsed = remainingProjects.some(
      (proj) => proj.icon?.kind === 'file' && proj.icon.fileName.toLowerCase() === fileName.toLowerCase()
    );
    if (stillUsed) return;
    const iconsDir = getIconsDir();
    const targetPath = path.join(iconsDir, fileName);
    if (!isInsideDirStrict(iconsDir, targetPath)) return;
    try {
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
    } catch {
      // Verwaiste Datei konnte nicht geloescht werden -> ignorieren
    }
  }

  function checkPathAvailable(dirPath: string): boolean {
    return defaultCheckPathAvailable(dirPath, existsSyncFn, statSyncFn);
  }

  function enrichWithAvailability(project: DevProjectRecord): DevProjectWithAvailability {
    return {
      ...project,
      isAvailable: checkPathAvailable(project.path),
      iconPath: resolveProjectIconPath(project.icon),
    };
  }

  function readStoreFromDisk(): DevProjectsStoreData {
    const filePath = getFilePath();
    if (!fs.existsSync(filePath)) {
      return {
        schemaVersion: DEV_PROJECTS_STORE_SCHEMA_VERSION,
        projectTypes: [...DEFAULT_DEV_PROJECT_TYPES],
        projects: [],
      };
    }
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      return normalizeDevProjectsStoreData(raw, { now: nowFn() });
    } catch (err: unknown) {
      console.error('Fehler beim Lesen der dev-projects.json:', err);
      return {
        schemaVersion: DEV_PROJECTS_STORE_SCHEMA_VERSION,
        projectTypes: [...DEFAULT_DEV_PROJECT_TYPES],
        projects: [],
      };
    }
  }

  function buildNormalizedStorePayload(store: DevProjectsStoreData): DevProjectsStoreData {
    const cleanProjects = store.projects
      .map((p) => normalizeDevProjectRecord(p))
      .filter((p) => Boolean(p.id && p.path));
    return {
      schemaVersion: DEV_PROJECTS_STORE_SCHEMA_VERSION,
      projectTypes: mergeDevProjectTypes(store.projectTypes),
      projects: cleanProjects,
    };
  }

  function writeStoreToDiskSync(store: DevProjectsStoreData): DevProjectsStoreData {
    const payload = buildNormalizedStorePayload(store);
    writeJsonAtomicSync(getFilePath(), payload, { createBackup: false });
    return payload;
  }

  async function writeStoreToDiskAsync(store: DevProjectsStoreData): Promise<DevProjectsStoreData> {
    const payload = buildNormalizedStorePayload(store);
    await writeJsonAtomicAsync(getFilePath(), payload, { createBackup: false });
    return payload;
  }

  function listDevProjects(): ListDevProjectsResult {
    try {
      const store = readStoreFromDisk();
      return {
        success: true,
        projects: store.projects.map(enrichWithAvailability),
        projectTypes: store.projectTypes,
      };
    } catch (err: unknown) {
      return {
        success: false,
        projects: [],
        projectTypes: [...DEFAULT_DEV_PROJECT_TYPES],
        error: getErrorMessage(err, 'Projekte konnten nicht geladen werden.'),
      };
    }
  }

  function getDevProject(projectId: string): DevProjectWithAvailability | null {
    const cleanId = String(projectId || '').trim();
    if (!cleanId) return null;
    const found = readStoreFromDisk().projects.find((p) => p.id === cleanId);
    return found ? enrichWithAvailability(found) : null;
  }

  function addDevProject(input: DevProjectInput = {}): DevProjectMutationResponse {
    try {
      const validation = validateDevProjectInput(input);
      if (!validation.valid) {
        return { success: false, error: 'error' in validation ? validation.error : 'Ungueltige Projektdaten.' };
      }

      const store = readStoreFromDisk();
      if (store.projects.some((p) => isSameProjectPath(p.path, validation.path))) {
        return { success: false, error: 'Dieser Projektordner ist bereits verknuepft.' };
      }

      const now = nowFn();
      const record = normalizeDevProjectRecord(
        {
          id: randomUUIDFn(),
          name: validation.name,
          path: validation.path,
          ...(validation.projectType ? { projectType: validation.projectType } : {}),
          ...(validation.icon ? { icon: validation.icon } : {}),
          notes: validation.notes,
          createdAt: now,
          updatedAt: now,
          lastScannedAt: null,
        },
        { now }
      );

      const nextTypes = validation.projectType
        ? mergeDevProjectTypes(store.projectTypes, [validation.projectType])
        : store.projectTypes;
      const saved = writeStoreToDiskSync({
        schemaVersion: DEV_PROJECTS_STORE_SCHEMA_VERSION,
        projectTypes: nextTypes,
        projects: [...store.projects, record],
      });

      return {
        success: true,
        project: enrichWithAvailability(record),
        projects: saved.projects.map(enrichWithAvailability),
        projectTypes: saved.projectTypes,
      };
    } catch (err: unknown) {
      return { success: false, error: getErrorMessage(err, 'Projekt konnte nicht gespeichert werden.') };
    }
  }

  function updateDevProject(projectId: string, patch: DevProjectUpdatePatch = {}): DevProjectMutationResponse {
    try {
      const cleanId = String(projectId || '').trim();
      if (!cleanId) return { success: false, error: 'Keine Projekt-ID angegeben.' };

      const store = readStoreFromDisk();
      const idx = store.projects.findIndex((p) => p.id === cleanId);
      if (idx === -1) {
        return { success: false, error: 'Projekt nicht gefunden.' };
      }

      const existing = store.projects[idx];
      const candidateInput: DevProjectInput = {
        path: patch?.path !== undefined ? patch.path : existing.path,
        name: patch?.name !== undefined ? patch.name : existing.name,
        projectType: patch?.projectType !== undefined ? patch.projectType : existing.projectType,
        icon: patch?.icon !== undefined ? patch.icon : existing.icon,
        notes: patch?.notes !== undefined ? patch.notes : existing.notes,
      };
      const validation = validateDevProjectInput(candidateInput);
      if (!validation.valid) {
        return { success: false, error: 'error' in validation ? validation.error : 'Ungueltige Projektdaten.' };
      }

      const duplicate = store.projects.some((p, i) => i !== idx && isSameProjectPath(p.path, validation.path));
      if (duplicate) {
        return { success: false, error: 'Ein anderes Projekt verweist bereits auf diesen Ordner.' };
      }

      const oldFileName = existing.icon?.kind === 'file' ? existing.icon.fileName : null;
      const newFileName = validation.icon?.kind === 'file' ? validation.icon.fileName : null;

      const now = nowFn();
      const updated = normalizeDevProjectRecord(
        {
          ...existing,
          name: validation.name,
          path: validation.path,
          projectType: validation.projectType || undefined,
          icon: validation.icon,
          notes: validation.notes,
          updatedAt: now,
          lastScannedAt: patch?.lastScannedAt !== undefined ? patch.lastScannedAt : existing.lastScannedAt,
        },
        { now }
      );

      const nextProjects = [...store.projects];
      nextProjects[idx] = updated;
      const nextTypes = validation.projectType
        ? mergeDevProjectTypes(store.projectTypes, [validation.projectType])
        : store.projectTypes;

      const saved = writeStoreToDiskSync({
        schemaVersion: DEV_PROJECTS_STORE_SCHEMA_VERSION,
        projectTypes: nextTypes,
        projects: nextProjects,
      });

      if (oldFileName && oldFileName.toLowerCase() !== String(newFileName || '').toLowerCase()) {
        cleanupOrphanedIconFileSync(oldFileName, saved.projects);
      }

      return {
        success: true,
        project: enrichWithAvailability(updated),
        projects: saved.projects.map(enrichWithAvailability),
        projectTypes: saved.projectTypes,
      };
    } catch (err: unknown) {
      return { success: false, error: getErrorMessage(err, 'Projekt konnte nicht aktualisiert werden.') };
    }
  }

  function removeDevProject(projectId: string): DevProjectMutationResponse {
    try {
      const cleanId = String(projectId || '').trim();
      if (!cleanId) return { success: false, error: 'Keine Projekt-ID angegeben.' };

      const store = readStoreFromDisk();
      const removedProject = store.projects.find((p) => p.id === cleanId);
      const next = store.projects.filter((p) => p.id !== cleanId);
      if (!removedProject || next.length === store.projects.length) {
        return { success: false, error: 'Projekt nicht gefunden.' };
      }

      const saved = writeStoreToDiskSync({
        schemaVersion: DEV_PROJECTS_STORE_SCHEMA_VERSION,
        projectTypes: store.projectTypes,
        projects: next,
      });

      if (removedProject.icon?.kind === 'file') {
        cleanupOrphanedIconFileSync(removedProject.icon.fileName, saved.projects);
      }

      return {
        success: true,
        projects: saved.projects.map(enrichWithAvailability),
        projectTypes: saved.projectTypes,
      };
    } catch (err: unknown) {
      return { success: false, error: getErrorMessage(err, 'Projekt konnte nicht entfernt werden.') };
    }
  }

  function markDevProjectScanned(projectId: string, scannedAt: number = nowFn()): DevProjectMutationResponse {
    try {
      const cleanId = String(projectId || '').trim();
      if (!cleanId) return { success: false, error: 'Keine Projekt-ID angegeben.' };

      const store = readStoreFromDisk();
      const idx = store.projects.findIndex((p) => p.id === cleanId);
      if (idx === -1) return { success: false, error: 'Projekt nicht gefunden.' };

      const existing = store.projects[idx];
      const updated = normalizeDevProjectRecord({
        ...existing,
        lastScannedAt: Number.isFinite(scannedAt) ? Number(scannedAt) : nowFn(),
      });
      const nextProjects = [...store.projects];
      nextProjects[idx] = updated;
      writeStoreToDiskSync({
        schemaVersion: DEV_PROJECTS_STORE_SCHEMA_VERSION,
        projectTypes: store.projectTypes,
        projects: nextProjects,
      });

      return { success: true, project: enrichWithAvailability(updated) };
    } catch (err: unknown) {
      return {
        success: false,
        error: getErrorMessage(err, 'Scan-Zeitstempel konnte nicht gespeichert werden.'),
      };
    }
  }

  async function manageDevProjectTypes(
    payload: ManageDevProjectTypesPayload = { action: 'add', name: '' }
  ): Promise<ManageDevProjectTypesResponse> {
    try {
      const store = readStoreFromDisk();
      const action = payload?.action;

      if (action === 'add') {
        const res = addDevProjectTypeToList(store.projectTypes, payload.name);
        if (res.error) {
          return { success: false, projectTypes: store.projectTypes, error: res.error };
        }
        const saved = await writeStoreToDiskAsync({
          schemaVersion: DEV_PROJECTS_STORE_SCHEMA_VERSION,
          projectTypes: res.types,
          projects: store.projects,
        });
        return {
          success: true,
          projectTypes: saved.projectTypes,
          projects: saved.projects.map(enrichWithAvailability),
        };
      }

      if (action === 'rename') {
        const res = renameDevProjectTypeInStore(store.projectTypes, store.projects, payload.name, payload.newName, {
          updateProjects: payload.updateProjects !== false,
        });
        if (res.error) {
          return { success: false, projectTypes: store.projectTypes, error: res.error };
        }
        const saved = await writeStoreToDiskAsync({
          schemaVersion: DEV_PROJECTS_STORE_SCHEMA_VERSION,
          projectTypes: res.types,
          projects: res.projects,
        });
        return {
          success: true,
          projectTypes: saved.projectTypes,
          projects: saved.projects.map(enrichWithAvailability),
          updatedProjectsCount: res.updatedProjectsCount,
        };
      }

      if (action === 'remove') {
        const res = removeDevProjectTypeFromList(store.projectTypes, payload.name);
        const saved = await writeStoreToDiskAsync({
          schemaVersion: DEV_PROJECTS_STORE_SCHEMA_VERSION,
          projectTypes: res.types,
          projects: store.projects,
        });
        return {
          success: true,
          projectTypes: saved.projectTypes,
          projects: saved.projects.map(enrichWithAvailability),
        };
      }

      return { success: false, projectTypes: store.projectTypes, error: 'Unbekannte Aktion fuer Projektarten.' };
    } catch (err: unknown) {
      return {
        success: false,
        projectTypes: readStoreFromDisk().projectTypes,
        error: getErrorMessage(err, 'Projektarten konnten nicht aktualisiert werden.'),
      };
    }
  }

  async function pickDevProjectIcon(opts: PickDevProjectIconOptions = {}): Promise<PickDevProjectIconResponse> {
    try {
      let sourceFilePath = typeof opts.filePath === 'string' ? opts.filePath.trim() : '';
      if (!sourceFilePath) {
        if (!showOpenDialogFn) {
          return { success: false, error: 'Datei-Dialog ist nicht verfuegbar.' };
        }
        const dialogRes = await showOpenDialogFn({
          title: opts.title || 'Projekt-Icon auswaehlen',
          properties: ['openFile'],
          filters: [{ name: 'Bilder (PNG, SVG, ICO, WebP)', extensions: ['png', 'svg', 'ico', 'webp'] }],
        });
        if (dialogRes.canceled || !Array.isArray(dialogRes.filePaths) || dialogRes.filePaths.length === 0) {
          return { success: false, canceled: true };
        }
        sourceFilePath = String(dialogRes.filePaths[0] || '').trim();
      }

      if (!sourceFilePath || !isAllowedDevProjectIconExtension(sourceFilePath)) {
        return {
          success: false,
          error: 'Nur Bilddateien im Format .png, .svg, .ico oder .webp sind erlaubt.',
        };
      }

      const stat = await fsp.stat(sourceFilePath);
      if (!stat.isFile()) {
        return { success: false, error: 'Ausgewaehlter Pfad ist keine gueltige Datei.' };
      }
      if (stat.size <= 0) {
        return { success: false, error: 'Die ausgewaehlte Bilddatei ist leer.' };
      }
      if (stat.size > MAX_DEV_PROJECT_ICON_BYTES) {
        return { success: false, error: 'Die Bilddatei ist zu gross (maximal 2 MB).' };
      }

      const buf = await fsp.readFile(sourceFilePath);
      const ext = path.extname(sourceFilePath).toLowerCase();
      const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
      const fileName = `dev-icon-${hash}${ext}`;
      if (!isValidDevProjectIconFileName(fileName)) {
        return { success: false, error: 'Konnte keinen sicheren Icon-Dateinamen erzeugen.' };
      }

      const iconsDir = getIconsDir();
      await fsp.mkdir(iconsDir, { recursive: true });
      const destPath = path.join(iconsDir, fileName);
      if (!isInsideDirStrict(iconsDir, destPath)) {
        return { success: false, error: 'Ungueltiger Zielpfad fuer Projekt-Icon.' };
      }

      const tmpPath = `${destPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      try {
        await fsp.writeFile(tmpPath, buf);
        try {
          await fsp.rename(tmpPath, destPath);
        } catch {
          await fsp.copyFile(tmpPath, destPath);
        }
      } finally {
        try {
          await fsp.unlink(tmpPath);
        } catch {
          // Ignorieren
        }
      }

      const icon: DevProjectIcon = { kind: 'file', fileName };
      const cleanProjectId = typeof opts.projectId === 'string' ? opts.projectId.trim() : '';
      if (cleanProjectId && opts.applyImmediately) {
        const store = readStoreFromDisk();
        const idx = store.projects.findIndex((p) => p.id === cleanProjectId);
        if (idx === -1) {
          return { success: false, error: 'Projekt nicht gefunden.' };
        }
        const existing = store.projects[idx];
        const oldFileName = existing.icon?.kind === 'file' ? existing.icon.fileName : null;
        const updated = normalizeDevProjectRecord({
          ...existing,
          icon,
          updatedAt: nowFn(),
        });
        const nextProjects = [...store.projects];
        nextProjects[idx] = updated;
        const saved = await writeStoreToDiskAsync({
          schemaVersion: DEV_PROJECTS_STORE_SCHEMA_VERSION,
          projectTypes: store.projectTypes,
          projects: nextProjects,
        });
        if (oldFileName && oldFileName.toLowerCase() !== fileName.toLowerCase()) {
          cleanupOrphanedIconFileSync(oldFileName, saved.projects);
        }
        return {
          success: true,
          icon,
          iconPath: destPath,
          project: enrichWithAvailability(updated),
          projects: saved.projects.map(enrichWithAvailability),
          projectTypes: saved.projectTypes,
        };
      }

      return {
        success: true,
        icon,
        iconPath: destPath,
      };
    } catch (err: unknown) {
      return {
        success: false,
        error: getErrorMessage(err, 'Projekt-Icon konnte nicht uebernommen werden.'),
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
    manageDevProjectTypes,
    pickDevProjectIcon,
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
export const manageDevProjectTypes = (payload?: ManageDevProjectTypesPayload): Promise<ManageDevProjectTypesResponse> =>
  defaultService.manageDevProjectTypes(payload);
export const pickDevProjectIcon = (opts?: PickDevProjectIconOptions): Promise<PickDevProjectIconResponse> =>
  defaultService.pickDevProjectIcon(opts);
