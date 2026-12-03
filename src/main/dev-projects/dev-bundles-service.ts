import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildExportDevBundlePayload,
  DEV_BUNDLE_MANAGERS,
  type DevBundle,
  evaluateDevBundleForProject,
  normalizeDevBundle,
  normalizeDevBundlePkgKey,
  resolveImportedDevBundleId,
  validateImportDevBundlesPayload,
} from '../../shared/dev-bundles-logic.ts';
import { SUPPORTED_DEV_MANAGERS } from '../../shared/dev-projects-logic.ts';
import { sanitizeFileName } from '../../shared/version.ts';
import type { CreateJobOptions, JobHandle } from '../jobs.ts';
import {
  type DevActionExecOptions,
  type DevActionResponse,
  type DevInstallPackagesBatchPayload,
  type DevProjectRef,
  type DevScanLikeOutput,
  devInstallPackagesBatch,
} from './dev-actions.ts';
import { getDevProject } from './dev-projects-service.ts';
import { type ScanDevProjectOptions, scanDevProject } from './dev-scanner.ts';

const DEV_BUNDLES_FILENAME = 'dev-bundles.json';

interface DevBundleSaveDialogResult {
  canceled: boolean;
  filePath?: string;
}

interface DevBundleOpenDialogResult {
  canceled: boolean;
  filePaths: string[];
}

type DevBundleProjectScanInput = {
  success: boolean;
  canceled?: boolean;
  project?: DevProjectRef | null;
  managers?: string[];
  ecosystems?: unknown[];
  installed?: Array<{
    name?: string;
    manager?: string;
    installedVersion?: string;
    declaredRange?: string;
    scope?: string;
  }>;
  updates?: Array<{
    name?: string;
    manager?: string;
    wanted?: string;
    latest?: string;
    isMajor?: boolean;
  }>;
  dependencies?: Array<Record<string, unknown>>;
  warnings?: string[];
  scannedAt?: number;
  error?: string;
};

export interface DevBundlesServiceDeps {
  getDataFolderFn?: () => string;
  getProjectFn?: (id: string) => DevProjectRef | null;
  scanProjectFn?: (id: string, opts?: ScanDevProjectOptions) => Promise<DevBundleProjectScanInput>;
  installPackagesBatchFn?: (
    projectId: string,
    payload: DevInstallPackagesBatchPayload,
    opts?: DevActionExecOptions
  ) => Promise<DevActionResponse>;
  createJobFn?: ((spec: CreateJobOptions) => JobHandle | null) | null;
  showSaveDialogFn?: (opts: {
    title?: string;
    defaultPath?: string;
    filters?: Array<{ name: string; extensions: string[] }>;
  }) => Promise<DevBundleSaveDialogResult>;
  showOpenDialogFn?: (opts: {
    title?: string;
    properties?: Array<'openFile'>;
    filters?: Array<{ name: string; extensions: string[] }>;
  }) => Promise<DevBundleOpenDialogResult>;
  nowFn?: () => number;
  randomUUIDFn?: () => string;
}

export interface SaveDevBundleInput {
  id?: string;
  name?: string;
  description?: string;
  icon?: string;
  manager?: string;
  packages?: unknown;
  [key: string]: unknown;
}

export interface InstallDevBundleOptions {
  manager?: string;
  scan?: DevBundleProjectScanInput | null;
  useJob?: boolean;
  checkUpdates?: boolean;
  signal?: AbortSignal | null;
}

export type LoadDevBundlesResult = {
  success: boolean;
  bundles: DevBundle[];
  error?: string;
};

export type DevBundleMutationResponse = {
  success: boolean;
  bundle?: DevBundle;
  bundles?: DevBundle[];
  importedBundles?: DevBundle[];
  importedCount?: number;
  canceled?: boolean;
  error?: string;
};

export type ExportDevBundleResponse = {
  success: boolean;
  canceled?: boolean;
  filePath?: string;
  error?: string;
};

export type InstallDevBundleResponse = {
  success: boolean;
  notFound?: boolean;
  unavailable?: boolean;
  alreadyRunning?: boolean;
  canceled?: boolean;
  installedCount?: number;
  updatedCount?: number;
  skippedCount?: number;
  manager?: string;
  scan?: DevScanLikeOutput | DevBundleProjectScanInput | null;
  exitCode?: number;
  error?: string;
};

export interface DevBundlesService {
  configure: (options?: DevBundlesServiceDeps) => void;
  loadDevBundles: () => LoadDevBundlesResult;
  saveDevBundle: (bundleInput?: SaveDevBundleInput) => DevBundleMutationResponse;
  deleteDevBundle: (bundleId: string) => DevBundleMutationResponse;
  duplicateDevBundle: (bundleId: string) => DevBundleMutationResponse;
  exportDevBundle: (bundleId: string) => Promise<ExportDevBundleResponse>;
  importDevBundle: () => Promise<DevBundleMutationResponse>;
  installDevBundleInProject: (
    projectId: string,
    bundleId: string,
    selectedPackageNames?: readonly string[] | null,
    opts?: InstallDevBundleOptions
  ) => Promise<InstallDevBundleResponse>;
}

function getErrorName(err: unknown): string {
  if (err instanceof Error) return err.name;
  if (err && typeof err === 'object' && 'name' in err && typeof err.name === 'string') return err.name;
  return '';
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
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
 * Erzeugt eine testbare Service-Instanz fuer projekt-lokale Dev-Buendel in `data/dev-bundles.json`.
 */
export function createDevBundlesService(deps: DevBundlesServiceDeps = {}): DevBundlesService {
  let getDataFolderFn: () => string =
    typeof deps.getDataFolderFn === 'function' ? deps.getDataFolderFn : () => path.join(process.cwd(), 'data');
  let getProjectFn: (id: string) => DevProjectRef | null =
    typeof deps.getProjectFn === 'function' ? deps.getProjectFn : getDevProject;
  let scanProjectFn: (id: string, opts?: ScanDevProjectOptions) => Promise<DevBundleProjectScanInput> =
    typeof deps.scanProjectFn === 'function' ? deps.scanProjectFn : scanDevProject;
  let installPackagesBatchFn: (
    projectId: string,
    payload: DevInstallPackagesBatchPayload,
    opts?: DevActionExecOptions
  ) => Promise<DevActionResponse> =
    typeof deps.installPackagesBatchFn === 'function' ? deps.installPackagesBatchFn : devInstallPackagesBatch;
  let createJobFn: ((spec: CreateJobOptions) => JobHandle | null) | null =
    typeof deps.createJobFn === 'function' ? deps.createJobFn : null;
  let showSaveDialogFn: NonNullable<DevBundlesServiceDeps['showSaveDialogFn']> =
    typeof deps.showSaveDialogFn === 'function'
      ? deps.showSaveDialogFn
      : async () => ({ canceled: true, filePath: '' });
  let showOpenDialogFn: NonNullable<DevBundlesServiceDeps['showOpenDialogFn']> =
    typeof deps.showOpenDialogFn === 'function'
      ? deps.showOpenDialogFn
      : async () => ({ canceled: true, filePaths: [] });
  let nowFn: () => number = typeof deps.nowFn === 'function' ? deps.nowFn : () => Date.now();
  let randomUUIDFn: () => string =
    typeof deps.randomUUIDFn === 'function' ? deps.randomUUIDFn : () => crypto.randomUUID();

  function configure(options: DevBundlesServiceDeps = {}): void {
    if (typeof options.getDataFolderFn === 'function') getDataFolderFn = options.getDataFolderFn;
    if (typeof options.getProjectFn === 'function') getProjectFn = options.getProjectFn;
    if (typeof options.scanProjectFn === 'function') scanProjectFn = options.scanProjectFn;
    if (typeof options.installPackagesBatchFn === 'function') installPackagesBatchFn = options.installPackagesBatchFn;
    if (typeof options.createJobFn === 'function') createJobFn = options.createJobFn;
    if (typeof options.showSaveDialogFn === 'function') showSaveDialogFn = options.showSaveDialogFn;
    if (typeof options.showOpenDialogFn === 'function') showOpenDialogFn = options.showOpenDialogFn;
    if (typeof options.nowFn === 'function') nowFn = options.nowFn;
    if (typeof options.randomUUIDFn === 'function') randomUUIDFn = options.randomUUIDFn;
  }

  function getFilePath(): string {
    return path.join(getDataFolderFn(), DEV_BUNDLES_FILENAME);
  }

  function readBundlesFromDisk(): DevBundle[] {
    const filePath = getFilePath();
    if (!fs.existsSync(filePath)) return [];
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      const list = Array.isArray(raw)
        ? raw
        : raw && typeof raw === 'object' && 'bundles' in raw && Array.isArray(raw.bundles)
          ? raw.bundles
          : [];
      return list.map((b) => normalizeDevBundle(b)).filter((b) => Boolean(b.id));
    } catch (err: unknown) {
      console.error('Fehler beim Lesen der data/dev-bundles.json:', err);
      return [];
    }
  }

  function writeBundlesToDisk(bundles: readonly DevBundle[]): DevBundle[] {
    const clean = bundles.map((b) => normalizeDevBundle(b)).filter((b) => Boolean(b.id));
    writeFileAtomic(getFilePath(), JSON.stringify(clean, null, 2));
    return clean;
  }

  function loadDevBundles(): LoadDevBundlesResult {
    try {
      return { success: true, bundles: readBundlesFromDisk() };
    } catch (err: unknown) {
      return { success: false, bundles: [], error: getErrorMessage(err, 'Dev-Buendel konnten nicht geladen werden.') };
    }
  }

  function saveDevBundle(bundleInput?: SaveDevBundleInput): DevBundleMutationResponse {
    try {
      const name = typeof bundleInput?.name === 'string' ? bundleInput.name.replace(/[\r\n\0]/g, '').trim() : '';
      if (!name) {
        return { success: false, error: 'Name des Dev-Buendels darf nicht leer sein.' };
      }
      const rawManager = String(bundleInput?.manager || '')
        .trim()
        .toLowerCase();
      if (!DEV_BUNDLE_MANAGERS.includes(rawManager)) {
        return { success: false, error: `Nicht unterstuetzter Dev-Buendel-Manager: "${bundleInput?.manager || ''}".` };
      }

      const now = nowFn();
      const bundles = readBundlesFromDisk();
      const requestedId = String(bundleInput?.id || '').trim();
      const existingIdx = requestedId ? bundles.findIndex((b) => b.id === requestedId) : -1;

      let saved: DevBundle;
      if (existingIdx !== -1) {
        const existing = bundles[existingIdx];
        saved = normalizeDevBundle(
          {
            ...existing,
            ...bundleInput,
            id: existing.id,
            name,
            manager: rawManager,
            createdAt: existing.createdAt,
            updatedAt: now,
          },
          { now }
        );
        bundles[existingIdx] = saved;
      } else {
        const newId = requestedId || randomUUIDFn();
        saved = normalizeDevBundle(
          {
            ...bundleInput,
            id: newId,
            name,
            manager: rawManager,
            createdAt: now,
            updatedAt: now,
          },
          { now, fallbackId: newId }
        );
        bundles.push(saved);
      }

      const persisted = writeBundlesToDisk(bundles);
      return { success: true, bundle: saved, bundles: persisted };
    } catch (err: unknown) {
      return { success: false, error: getErrorMessage(err, 'Dev-Buendel konnte nicht gespeichert werden.') };
    }
  }

  function deleteDevBundle(bundleId: string): DevBundleMutationResponse {
    try {
      const cleanId = String(bundleId || '').trim();
      if (!cleanId) return { success: false, error: 'Keine Dev-Buendel-ID angegeben.' };

      const bundles = readBundlesFromDisk();
      const next = bundles.filter((b) => b.id !== cleanId);
      if (next.length === bundles.length) {
        return { success: false, error: 'Dev-Buendel nicht gefunden.' };
      }

      const persisted = writeBundlesToDisk(next);
      return { success: true, bundles: persisted };
    } catch (err: unknown) {
      return { success: false, error: getErrorMessage(err, 'Dev-Buendel konnte nicht geloescht werden.') };
    }
  }

  function duplicateDevBundle(bundleId: string): DevBundleMutationResponse {
    try {
      const cleanId = String(bundleId || '').trim();
      const bundles = readBundlesFromDisk();
      const srcIdx = bundles.findIndex((b) => b.id === cleanId);
      if (srcIdx === -1) {
        return { success: false, error: 'Dev-Buendel nicht gefunden.' };
      }

      const src = bundles[srcIdx];
      const now = nowFn();
      const newId = randomUUIDFn();
      const copy = normalizeDevBundle(
        {
          ...src,
          id: newId,
          name: `${src.name} (Copy)`,
          createdAt: now,
          updatedAt: now,
        },
        { now, fallbackId: newId }
      );

      bundles.splice(srcIdx + 1, 0, copy);
      const persisted = writeBundlesToDisk(bundles);
      return { success: true, bundle: copy, bundles: persisted };
    } catch (err: unknown) {
      return { success: false, error: getErrorMessage(err, 'Dev-Buendel konnte nicht dupliziert werden.') };
    }
  }

  async function exportDevBundle(bundleId: string): Promise<ExportDevBundleResponse> {
    try {
      const cleanId = String(bundleId || '').trim();
      const bundles = readBundlesFromDisk();
      const bundle = bundles.find((b) => b.id === cleanId);
      if (!bundle) {
        return { success: false, error: 'Dev-Buendel nicht gefunden.' };
      }

      const defaultName = `${sanitizeFileName(bundle.name)}_DevBundle.json`;
      const { canceled, filePath } = await showSaveDialogFn({
        title: 'Dev-Buendel als JSON exportieren',
        defaultPath: defaultName,
        filters: [{ name: 'Software-Katalog Dev-Buendel (JSON)', extensions: ['json'] }],
      });
      if (canceled || !filePath) {
        return { success: false, canceled: true };
      }

      const payload = buildExportDevBundlePayload(bundle);
      await fs.promises.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf-8');
      return { success: true, filePath };
    } catch (err: unknown) {
      return { success: false, error: getErrorMessage(err, 'Export fehlgeschlagen.') };
    }
  }

  async function importDevBundle(): Promise<DevBundleMutationResponse> {
    try {
      const { canceled, filePaths } = await showOpenDialogFn({
        title: 'Dev-Buendel aus JSON importieren',
        properties: ['openFile'],
        filters: [{ name: 'Software-Katalog Dev-Buendel (JSON)', extensions: ['json'] }],
      });
      if (canceled || !filePaths || filePaths.length === 0) {
        return { success: false, canceled: true };
      }

      const rawText = await fs.promises.readFile(filePaths[0], 'utf-8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return { success: false, error: 'Ungueltige JSON-Datei.' };
      }

      const validation = validateImportDevBundlesPayload(parsed);
      if (!validation.valid) {
        return { success: false, error: 'error' in validation ? validation.error : 'Ungueltiges Dev-Buendel.' };
      }

      const now = nowFn();
      const bundles = readBundlesFromDisk();
      const existingIds = new Set(bundles.map((b) => b.id));
      const imported: DevBundle[] = [];

      for (const candidate of validation.bundles) {
        const resolvedId = resolveImportedDevBundleId(candidate.id, existingIds, () => randomUUIDFn());
        existingIds.add(resolvedId);
        const normalized = normalizeDevBundle(
          {
            ...candidate,
            id: resolvedId,
            createdAt: now,
            updatedAt: now,
          },
          { now, fallbackId: resolvedId }
        );
        bundles.push(normalized);
        imported.push(normalized);
      }

      const persisted = writeBundlesToDisk(bundles);
      return {
        success: true,
        bundle: imported[0],
        importedBundles: imported,
        importedCount: imported.length,
        bundles: persisted,
      };
    } catch (err: unknown) {
      return { success: false, error: getErrorMessage(err, 'Import fehlgeschlagen.') };
    }
  }

  /**
   * Fuehrt ein Projekt-Abgleich durch und installiert ausgewaehlte fehlende/veraltete Pakete gebuendelt ueber `dev-actions.ts`.
   */
  async function installDevBundleInProject(
    projectId: string,
    bundleId: string,
    selectedPackageNames: readonly string[] | null = null,
    opts: InstallDevBundleOptions = {}
  ): Promise<InstallDevBundleResponse> {
    const cleanProjectId = String(projectId || '').trim();
    const cleanBundleId = String(bundleId || '').trim();
    const project = getProjectFn(cleanProjectId);
    if (!project) {
      return { success: false, notFound: true, error: 'Entwicklungsprojekt nicht gefunden.' };
    }
    if (!project.isAvailable) {
      return { success: false, unavailable: true, error: `Projektordner ist nicht erreichbar: ${project.path}` };
    }

    const bundles = readBundlesFromDisk();
    const bundle = bundles.find((b) => b.id === cleanBundleId);
    if (!bundle) {
      return { success: false, error: 'Dev-Buendel nicht gefunden.' };
    }

    const requestedMgr = String(opts?.manager || '')
      .trim()
      .toLowerCase();
    const targetManager = SUPPORTED_DEV_MANAGERS.includes(requestedMgr) ? requestedMgr : bundle.manager;

    let job: JobHandle | null = null;
    if (opts?.useJob !== false && createJobFn) {
      job = createJobFn({
        type: 'dev-bundle-install',
        title: `${project.name}: ${bundle.name} (${targetManager})`,
        dedupeKey: `dev-action:${cleanProjectId}`,
        cancelable: true,
      });
      if (!job) {
        return { success: false, alreadyRunning: true, error: 'In diesem Projekt laeuft bereits eine Paket-Aktion.' };
      }
      job.update(10, `Gleiche Buendel "${bundle.name}" ab...`);
    }

    const activeSignal = job ? job.signal : opts?.signal || null;

    try {
      let scan: DevBundleProjectScanInput | null = opts?.scan || null;
      if (!scan) {
        scan = await scanProjectFn(cleanProjectId, {
          useJob: false,
          checkUpdates: true,
          signal: activeSignal,
        });
      }

      if (activeSignal?.aborted || scan?.canceled) {
        job?.finish('canceled', 'Vorgang abgebrochen.', { autoRemoveMs: 3500 });
        return { success: false, canceled: true };
      }

      const evaluation = evaluateDevBundleForProject(bundle, scan);
      const hasExplicitSelection = Array.isArray(selectedPackageNames);
      const selectedKeys = hasExplicitSelection
        ? new Set(selectedPackageNames.map((n) => normalizeDevBundlePkgKey(targetManager, n)).filter(Boolean))
        : null;

      const selectedPackages: Array<{
        name: string;
        version: string;
        isDev: boolean;
        action: 'install' | 'update';
      }> = [];
      let skippedCount = 0;

      for (const entry of evaluation.packages) {
        const isSelected = selectedKeys ? selectedKeys.has(entry.key) : entry.defaultSelected;
        if (!isSelected) {
          skippedCount++;
          continue;
        }
        selectedPackages.push({
          name: entry.name,
          version: entry.targetVersion || entry.version || '',
          isDev: entry.isDev,
          action: entry.status === 'outdated' ? 'update' : 'install',
        });
      }

      if (selectedPackages.length === 0) {
        job?.finish('done', 'Keine Pakete zur Installation ausgewaehlt.', { autoRemoveMs: 3000 });
        return {
          success: true,
          installedCount: 0,
          updatedCount: 0,
          skippedCount,
          manager: targetManager,
          scan,
        };
      }

      job?.update(35, `Installiere ${selectedPackages.length} Paket(e) ueber ${targetManager}...`);
      const batchRes = await installPackagesBatchFn(
        cleanProjectId,
        {
          manager: targetManager,
          packages: selectedPackages,
        },
        {
          useJob: false,
          signal: activeSignal,
          checkUpdates: opts?.checkUpdates !== false,
        }
      );

      if (batchRes?.canceled || activeSignal?.aborted) {
        job?.finish('canceled', 'Vorgang abgebrochen.', { autoRemoveMs: 3500 });
        return { success: false, canceled: true };
      }
      if (!batchRes?.success) {
        const msg = batchRes?.error || 'Buendel-Installation fehlgeschlagen.';
        job?.finish('error', msg.slice(0, 180), { autoRemoveMs: 6000 });
        return {
          success: false,
          error: msg,
          notFound: batchRes?.notFound,
          exitCode: batchRes?.exitCode,
        };
      }

      const installedCount = selectedPackages.filter((p) => p.action === 'install').length;
      const updatedCount = selectedPackages.filter((p) => p.action === 'update').length;
      job?.finish('done', `${selectedPackages.length} Paket(e) eingerichtet`, { autoRemoveMs: 3500 });
      return {
        success: true,
        installedCount,
        updatedCount,
        skippedCount,
        manager: targetManager,
        scan: batchRes.scan || scan,
      };
    } catch (err: unknown) {
      if (activeSignal?.aborted || getErrorName(err) === 'AbortError') {
        job?.finish('canceled', 'Vorgang abgebrochen.', { autoRemoveMs: 3500 });
        return { success: false, canceled: true };
      }
      const msg = getErrorMessage(err, 'Buendel-Installation fehlgeschlagen.');
      job?.finish('error', msg.slice(0, 180), { autoRemoveMs: 6000 });
      return { success: false, error: msg };
    }
  }

  return {
    configure,
    loadDevBundles,
    saveDevBundle,
    deleteDevBundle,
    duplicateDevBundle,
    exportDevBundle,
    importDevBundle,
    installDevBundleInProject,
  };
}

const defaultDevBundlesService = createDevBundlesService();

export const configureDevBundlesService = (options?: DevBundlesServiceDeps): void =>
  defaultDevBundlesService.configure(options);
export const loadDevBundles = (): LoadDevBundlesResult => defaultDevBundlesService.loadDevBundles();
export const saveDevBundle = (bundle?: SaveDevBundleInput): DevBundleMutationResponse =>
  defaultDevBundlesService.saveDevBundle(bundle);
export const deleteDevBundle = (bundleId: string): DevBundleMutationResponse =>
  defaultDevBundlesService.deleteDevBundle(bundleId);
export const duplicateDevBundle = (bundleId: string): DevBundleMutationResponse =>
  defaultDevBundlesService.duplicateDevBundle(bundleId);
export const exportDevBundle = (bundleId: string): Promise<ExportDevBundleResponse> =>
  defaultDevBundlesService.exportDevBundle(bundleId);
export const importDevBundle = (): Promise<DevBundleMutationResponse> => defaultDevBundlesService.importDevBundle();
export const installDevBundleInProject = (
  projectId: string,
  bundleId: string,
  selectedPackageNames?: readonly string[] | null,
  opts?: InstallDevBundleOptions
): Promise<InstallDevBundleResponse> =>
  defaultDevBundlesService.installDevBundleInProject(projectId, bundleId, selectedPackageNames, opts);
