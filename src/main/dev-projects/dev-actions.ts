import fs from 'node:fs';
import path from 'node:path';
import {
  AUDIT_SUPPORTED_MANAGERS,
  type DevAuditReport,
  mergeDevAuditReports,
  parseComposerAuditJson,
  parseNpmAuditJson,
} from '../../shared/dev-bundles-logic.ts';
import {
  buildDevAuditCommand,
  buildDevAuditFixCommand,
  buildDevBatchInstallSteps,
  buildDevInstallCommand,
  buildDevSyncCommand,
  buildDevToggleScopeSteps,
  buildDevUninstallCommand,
  buildDevUpdateCommand,
  type DevDirectPackage,
  detectProjectManagersFromFiles,
  isValidDevPackageName,
  isValidDevVersionSpec,
  parseCargoTomlDirect,
  parseComposerJsonDirect,
  parsePackageJsonDirect,
  parsePyprojectTomlDirect,
  SUPPORTED_DEV_MANAGERS,
} from '../../shared/dev-projects-logic.ts';
import { parseNugetSearchJson } from '../../shared/dotnet-parser.ts';
import { parseNpmSearchJson } from '../../shared/npm-parser.ts';
import { normalizePythonPackageName } from '../../shared/python-parser.ts';
import type { CreateJobOptions, JobHandle } from '../jobs.ts';
import { type RunDevManagerCliOptions, runDevManagerCli } from './dev-cli.ts';
import { getDevProject } from './dev-projects-service.ts';
import { type ScanDevProjectOptions, scanDevProject } from './dev-scanner.ts';

const ACTION_TIMEOUT_MS = 15 * 60 * 1000;
const NUGET_SEARCH_URL = 'https://azuresearch-usnc.nuget.org/query';
const NPM_SEARCH_URL = 'https://registry.npmjs.org/-/v1/search';

interface DevActionsFetchOptions {
  signal?: AbortSignal | null;
  timeoutMs?: number;
}

interface DevSearchResultItem {
  packageId?: string;
  id?: string;
  name?: string;
  version?: string;
  description?: string;
  homepage?: string;
  packageManager?: string;
  source?: string;
}

export type DevSearchProviderResult = {
  success?: boolean;
  results?: readonly DevSearchResultItem[];
  canceled?: boolean;
  hint?: string;
  error?: string;
  [key: string]: unknown;
};

export type DevProjectRef = {
  id: string;
  name: string;
  path: string;
  isAvailable: boolean;
  icon?: string;
  notes?: string;
  createdAt?: number;
  updatedAt?: number;
  lastScannedAt?: number | null;
};

interface DevCliExecLikeResult {
  code: number;
  stdout?: string;
  stderr?: string;
  timedOut?: boolean;
  aborted?: boolean;
  notFound?: boolean;
  usingProjectVenv?: boolean;
  error?: string | null;
  errorCode?: string | null;
}

export type DevScanLikeOutput = {
  success: boolean;
  canceled?: boolean;
  project?: DevProjectRef | null;
  managers?: string[];
  ecosystems?: unknown[];
  installed?: unknown[];
  dependencies?: Array<Record<string, unknown>>;
  updates?: unknown[];
  warnings?: string[];
  scannedAt?: number;
  error?: string;
};

export interface DevActionsDeps {
  getProjectFn?: (id: string) => DevProjectRef | null;
  scanProjectFn?: (id: string, opts?: ScanDevProjectOptions) => Promise<DevScanLikeOutput>;
  createJobFn?: ((spec: CreateJobOptions) => JobHandle | null) | null;
  runManagerCliFn?: (manager: string, args: string[], opts: RunDevManagerCliOptions) => Promise<DevCliExecLikeResult>;
  searchProviderFn?:
    | ((
        providerId: string,
        query: string,
        opts?: { limit?: number; signal?: AbortSignal | null }
      ) => Promise<DevSearchProviderResult>)
    | null;
  fetchJsonFn?: (url: string, opts?: DevActionsFetchOptions) => Promise<unknown>;
}

export interface DevActionExecOptions {
  signal?: AbortSignal | null;
  useJob?: boolean;
  checkUpdates?: boolean;
}

export interface DevInstallPackagePayload {
  manager?: string;
  packageName?: string;
  version?: string;
  isDev?: boolean;
}

export interface DevUpdatePackagePayload {
  manager?: string;
  packageName?: string;
  targetVersion?: string;
  allowMajor?: boolean;
  exactTarget?: boolean;
  isDev?: boolean;
}

export interface DevUninstallPackagePayload {
  manager?: string;
  packageName?: string;
  isDev?: boolean;
}

export interface DevToggleScopePayload {
  manager?: string;
  packageName?: string;
  targetScope?: 'prod' | 'dev' | string;
  currentRange?: string;
}

interface DevBatchPackagePayloadItem {
  name?: string;
  version?: string;
  isDev?: boolean;
  action?: 'install' | 'update';
}

export interface DevInstallPackagesBatchPayload {
  manager?: string;
  packages?: readonly DevBatchPackagePayloadItem[];
  jobType?: string;
  jobTitle?: string;
}

export interface DevSearchPackagesOptions {
  limit?: number;
  signal?: AbortSignal | null;
}

export interface DevAuditPayload {
  manager?: string;
}

export interface DevAuditOptions {
  signal?: AbortSignal | null;
  useJob?: boolean;
}

export interface DevAuditFixPayload {
  manager?: string;
  packages?: string[];
}

export type DevActionResponse = {
  success: boolean;
  alreadyRunning?: boolean;
  canceled?: boolean;
  notFound?: boolean;
  unavailable?: boolean;
  skipped?: boolean;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  scan?: DevScanLikeOutput | null;
  prodCount?: number;
  devCount?: number;
  error?: string;
};

export type DevAuditResponse = {
  success: boolean;
  unsupported?: boolean;
  alreadyRunning?: boolean;
  canceled?: boolean;
  notFound?: boolean;
  unavailable?: boolean;
  managers?: string[];
  counts?: DevAuditReport['counts'];
  vulnerabilities?: DevAuditReport['vulnerabilities'];
  abandoned?: DevAuditReport['abandoned'];
  fixableManagers?: string[];
  canAutoFix?: boolean;
  warnings?: string[];
  error?: string;
};

interface ProjectManagerCheckSuccess {
  ok: true;
  project: DevProjectRef;
  manager: string;
  projectId: string;
}

interface ProjectManagerCheckFailure {
  ok: false;
  error: string;
  notFound?: boolean;
  unavailable?: boolean;
}

type ProjectManagerCheckResult = ProjectManagerCheckSuccess | ProjectManagerCheckFailure;

function isCheckFailure(check: ProjectManagerCheckResult): check is ProjectManagerCheckFailure {
  return !check.ok;
}

export interface DevActionsService {
  configure: (options?: DevActionsDeps) => void;
  devInstallPackage: (
    projectId: string,
    payload?: DevInstallPackagePayload,
    opts?: DevActionExecOptions
  ) => Promise<DevActionResponse>;
  devUpdatePackage: (
    projectId: string,
    payload?: DevUpdatePackagePayload,
    opts?: DevActionExecOptions
  ) => Promise<DevActionResponse>;
  devUninstallPackage: (
    projectId: string,
    payload?: DevUninstallPackagePayload,
    opts?: DevActionExecOptions
  ) => Promise<DevActionResponse>;
  devToggleScope: (
    projectId: string,
    payload?: DevToggleScopePayload,
    opts?: DevActionExecOptions
  ) => Promise<DevActionResponse>;
  devSyncProject: (projectId: string, manager: string, opts?: DevActionExecOptions) => Promise<DevActionResponse>;
  devSearchPackages: (
    manager: string,
    query: string,
    opts?: DevSearchPackagesOptions
  ) => Promise<DevSearchProviderResult>;
  devInstallPackagesBatch: (
    projectId: string,
    payload?: DevInstallPackagesBatchPayload,
    opts?: DevActionExecOptions
  ) => Promise<DevActionResponse>;
  devAuditProject: (projectId: string, payload?: DevAuditPayload, opts?: DevAuditOptions) => Promise<DevAuditResponse>;
  devAuditFixProject: (
    projectId: string,
    payload?: DevAuditFixPayload,
    opts?: DevActionExecOptions
  ) => Promise<DevActionResponse>;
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

async function defaultFetchJson(
  url: string,
  { signal = null, timeoutMs = 15000 }: DevActionsFetchOptions = {}
): Promise<unknown> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const controller = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
  const onAbort = (): void => controller.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });

  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'SoftwareKatalogApp',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Registry-HTTP-Fehler ${res.status} (${url})`);
    }
    return await res.json();
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

async function readManifestPackages(projectPath: string, manager: string): Promise<DevDirectPackage[]> {
  const mgr = String(manager || '').toLowerCase();
  try {
    if (mgr === 'npm' || mgr === 'pnpm' || mgr === 'bun' || mgr === 'yarn') {
      const file = path.join(projectPath, 'package.json');
      if (fs.existsSync(file)) {
        return parsePackageJsonDirect(await fs.promises.readFile(file, 'utf-8'), mgr);
      }
    } else if (mgr === 'composer') {
      const file = path.join(projectPath, 'composer.json');
      if (fs.existsSync(file)) {
        return parseComposerJsonDirect(await fs.promises.readFile(file, 'utf-8'));
      }
    } else if (mgr === 'uv' || mgr === 'pip') {
      const file = path.join(projectPath, 'pyproject.toml');
      if (fs.existsSync(file)) {
        return parsePyprojectTomlDirect(await fs.promises.readFile(file, 'utf-8'), mgr).packages;
      }
    } else if (mgr === 'cargo') {
      const file = path.join(projectPath, 'Cargo.toml');
      if (fs.existsSync(file)) {
        return parseCargoTomlDirect(await fs.promises.readFile(file, 'utf-8')).packages;
      }
    }
  } catch {
    // Manifest-Lesefehler ignorieren
  }
  return [];
}

async function resolveDirectPkgMeta(
  projectPath: string,
  manager: string,
  packageName: string
): Promise<DevDirectPackage | null> {
  const directList = await readManifestPackages(projectPath, manager);
  const isPy = manager === 'pip' || manager === 'uv';
  const targetKey = isPy ? normalizePythonPackageName(packageName) : String(packageName || '').toLowerCase();
  return (
    directList.find((p) => (isPy ? normalizePythonPackageName(p.name) : p.name.toLowerCase()) === targetKey) || null
  );
}

/**
 * Erzeugt testbare projekt-lokale Paket-Operationen fuer den Tab "DEV".
 */
export function createDevActions(deps: DevActionsDeps = {}): DevActionsService {
  let getProjectFn: (id: string) => DevProjectRef | null =
    typeof deps.getProjectFn === 'function' ? deps.getProjectFn : getDevProject;
  let scanProjectFn: (id: string, opts?: ScanDevProjectOptions) => Promise<DevScanLikeOutput> =
    typeof deps.scanProjectFn === 'function' ? deps.scanProjectFn : scanDevProject;
  let createJobFn: ((spec: CreateJobOptions) => JobHandle | null) | null =
    typeof deps.createJobFn === 'function' ? deps.createJobFn : null;
  let runManagerCliFn: (
    manager: string,
    args: string[],
    opts: RunDevManagerCliOptions
  ) => Promise<DevCliExecLikeResult> =
    typeof deps.runManagerCliFn === 'function' ? deps.runManagerCliFn : runDevManagerCli;
  let searchProviderFn:
    | ((
        providerId: string,
        query: string,
        opts?: { limit?: number; signal?: AbortSignal | null }
      ) => Promise<DevSearchProviderResult>)
    | null = typeof deps.searchProviderFn === 'function' ? deps.searchProviderFn : null;
  let fetchJsonFn: (url: string, opts?: DevActionsFetchOptions) => Promise<unknown> =
    typeof deps.fetchJsonFn === 'function' ? deps.fetchJsonFn : defaultFetchJson;

  function configure(options: DevActionsDeps = {}): void {
    if (typeof options.getProjectFn === 'function') getProjectFn = options.getProjectFn;
    if (typeof options.scanProjectFn === 'function') scanProjectFn = options.scanProjectFn;
    if (typeof options.createJobFn === 'function') createJobFn = options.createJobFn;
    if (typeof options.runManagerCliFn === 'function') runManagerCliFn = options.runManagerCliFn;
    if (typeof options.searchProviderFn === 'function') searchProviderFn = options.searchProviderFn;
    if (typeof options.fetchJsonFn === 'function') fetchJsonFn = options.fetchJsonFn;
  }

  function validateProjectAndManager(projectId: string, manager: string): ProjectManagerCheckResult {
    const cleanId = String(projectId || '').trim();
    const mgr = String(manager || '')
      .trim()
      .toLowerCase();
    if (!SUPPORTED_DEV_MANAGERS.includes(mgr)) {
      return { ok: false, error: `Nicht unterstuetzter Paketmanager: "${manager}".` };
    }
    const project = getProjectFn(cleanId);
    if (!project) {
      return { ok: false, notFound: true, error: 'Entwicklungsprojekt nicht gefunden.' };
    }
    if (!project.isAvailable) {
      return { ok: false, unavailable: true, error: `Projektordner ist nicht erreichbar: ${project.path}` };
    }
    return { ok: true, project, manager: mgr, projectId: cleanId };
  }

  async function executeWithJobAndRescan({
    projectId,
    project,
    manager,
    jobType,
    jobTitle,
    steps,
    signal = null,
    useJob = true,
    checkUpdates = true,
  }: {
    projectId: string;
    project: DevProjectRef;
    manager: string;
    jobType: string;
    jobTitle: string;
    steps: readonly string[][];
    signal?: AbortSignal | null;
    useJob?: boolean;
    checkUpdates?: boolean;
  }): Promise<DevActionResponse> {
    let job: JobHandle | null = null;
    if (useJob && createJobFn) {
      job = createJobFn({
        type: jobType,
        title: jobTitle,
        dedupeKey: `dev-action:${projectId}`,
        cancelable: true,
      });
      if (!job) {
        return { success: false, alreadyRunning: true, error: 'In diesem Projekt laeuft bereits eine Paket-Aktion.' };
      }
      job.update(10, `Fuehre ${manager}-Kommando aus...`);
    }

    const activeSignal = job ? job.signal : signal;
    let lastStdout = '';
    let lastStderr = '';

    try {
      for (let i = 0; i < steps.length; i++) {
        if (activeSignal?.aborted) {
          job?.finish('canceled', 'Vorgang abgebrochen.', { autoRemoveMs: 3500 });
          return { success: false, canceled: true };
        }
        const args = steps[i];
        const res = await runManagerCliFn(manager, args, {
          projectPath: project.path,
          signal: activeSignal,
          timeoutMs: ACTION_TIMEOUT_MS,
        });
        lastStdout = res.stdout || lastStdout;
        lastStderr = res.stderr || lastStderr;

        if (activeSignal?.aborted || res.aborted) {
          job?.finish('canceled', 'Vorgang abgebrochen.', { autoRemoveMs: 3500 });
          return { success: false, canceled: true, exitCode: res.code };
        }
        if (res.notFound) {
          const msg = res.error || `${manager} ist auf diesem PC nicht verfuegbar.`;
          job?.finish('error', msg, { autoRemoveMs: 6000 });
          return { success: false, notFound: true, exitCode: res.code, error: msg };
        }
        if (res.code !== 0) {
          const errMsg = (res.stderr || res.stdout || res.error || `${manager}-Fehlercode ${res.code}`).trim();
          job?.finish('error', errMsg.slice(0, 180), { autoRemoveMs: 6000 });
          return {
            success: false,
            exitCode: res.code,
            stdout: res.stdout || '',
            stderr: res.stderr || '',
            error: errMsg,
          };
        }
      }

      job?.update(80, `Scanne Projekt ${project.name} neu...`);
      const scan = await scanProjectFn(projectId, {
        useJob: false,
        signal: activeSignal,
        checkUpdates,
      });

      if (activeSignal?.aborted || scan?.canceled) {
        job?.finish('canceled', 'Vorgang abgebrochen.', { autoRemoveMs: 3500 });
        return { success: false, canceled: true };
      }

      job?.finish('done', 'Abgeschlossen', { autoRemoveMs: 3500 });
      return {
        success: true,
        exitCode: 0,
        stdout: lastStdout,
        stderr: lastStderr,
        scan,
      };
    } catch (err: unknown) {
      if (activeSignal?.aborted || getErrorName(err) === 'AbortError') {
        job?.finish('canceled', 'Vorgang abgebrochen.', { autoRemoveMs: 3500 });
        return { success: false, canceled: true };
      }
      const msg = getErrorMessage(err, 'Paket-Operation fehlgeschlagen.');
      job?.finish('error', msg.slice(0, 180), { autoRemoveMs: 6000 });
      return { success: false, error: msg };
    }
  }

  /**
   * Installiert ein Paket projekt-lokal und scannt das Projekt anschliessend neu.
   */
  async function devInstallPackage(
    projectId: string,
    { manager = '', packageName = '', version = '', isDev = false }: DevInstallPackagePayload = {},
    opts: DevActionExecOptions = {}
  ): Promise<DevActionResponse> {
    const check = validateProjectAndManager(projectId, manager);
    if (isCheckFailure(check)) {
      return { success: false, error: check.error, unavailable: check.unavailable, notFound: check.notFound };
    }

    const cleanPkg = String(packageName || '').trim();
    if (!isValidDevPackageName(check.manager, cleanPkg)) {
      return { success: false, error: `Ungueltiger Paketname fuer ${check.manager}: "${packageName}".` };
    }
    const cleanVer = String(version || '').trim();
    if (!isValidDevVersionSpec(cleanVer)) {
      return { success: false, error: 'Ungueltige Versionsangabe.' };
    }

    const cmd = buildDevInstallCommand({
      manager: check.manager,
      packageName: cleanPkg,
      version: cleanVer,
      isDev: Boolean(isDev),
    });

    return executeWithJobAndRescan({
      projectId: check.projectId,
      project: check.project,
      manager: check.manager,
      jobType: 'dev-install',
      jobTitle: `${check.project.name}: Installiere ${cleanPkg} (${check.manager})`,
      steps: [cmd.args],
      signal: opts.signal || null,
      useJob: opts.useJob !== false,
      checkUpdates: opts.checkUpdates !== false,
    });
  }

  /**
   * Aktualisiert ein Paket projekt-lokal (unterscheidet `wanted` innerhalb Range vs `latest`/Major-Sprung).
   */
  async function devUpdatePackage(
    projectId: string,
    {
      manager = '',
      packageName = '',
      targetVersion = '',
      allowMajor = false,
      exactTarget = false,
      isDev = undefined,
    }: DevUpdatePackagePayload = {},
    opts: DevActionExecOptions = {}
  ): Promise<DevActionResponse> {
    const check = validateProjectAndManager(projectId, manager);
    if (isCheckFailure(check)) {
      return { success: false, error: check.error, unavailable: check.unavailable, notFound: check.notFound };
    }

    const cleanPkg = String(packageName || '').trim();
    if (!isValidDevPackageName(check.manager, cleanPkg)) {
      return { success: false, error: `Ungueltiger Paketname fuer ${check.manager}: "${packageName}".` };
    }
    const cleanVer = String(targetVersion || '').trim();
    if (!isValidDevVersionSpec(cleanVer)) {
      return { success: false, error: 'Ungueltige Zielversion angegeben.' };
    }

    let effectiveIsDev = isDev;
    if (effectiveIsDev === undefined) {
      const existingMeta = await resolveDirectPkgMeta(check.project.path, check.manager, cleanPkg);
      effectiveIsDev = existingMeta?.scope === 'dev';
    }

    const cmd = buildDevUpdateCommand({
      manager: check.manager,
      packageName: cleanPkg,
      targetVersion: cleanVer,
      allowMajor: Boolean(allowMajor),
      exactTarget: Boolean(exactTarget),
      isDev: Boolean(effectiveIsDev),
    });

    return executeWithJobAndRescan({
      projectId: check.projectId,
      project: check.project,
      manager: check.manager,
      jobType: 'dev-update',
      jobTitle: `${check.project.name}: Aktualisiere ${cleanPkg} (${check.manager})`,
      steps: [cmd.args],
      signal: opts.signal || null,
      useJob: opts.useJob !== false,
      checkUpdates: opts.checkUpdates !== false,
    });
  }

  /**
   * Deinstalliert ein Paket projekt-lokal und scannt neu.
   */
  async function devUninstallPackage(
    projectId: string,
    { manager = '', packageName = '', isDev = undefined }: DevUninstallPackagePayload = {},
    opts: DevActionExecOptions = {}
  ): Promise<DevActionResponse> {
    const check = validateProjectAndManager(projectId, manager);
    if (isCheckFailure(check)) {
      return { success: false, error: check.error, unavailable: check.unavailable, notFound: check.notFound };
    }

    const cleanPkg = String(packageName || '').trim();
    if (!isValidDevPackageName(check.manager, cleanPkg)) {
      return { success: false, error: `Ungueltiger Paketname fuer ${check.manager}: "${packageName}".` };
    }

    let effectiveIsDev = isDev;
    if (effectiveIsDev === undefined) {
      const existingMeta = await resolveDirectPkgMeta(check.project.path, check.manager, cleanPkg);
      effectiveIsDev = existingMeta?.scope === 'dev';
    }

    let cmd: ReturnType<typeof buildDevUninstallCommand>;
    try {
      cmd = buildDevUninstallCommand({
        manager: check.manager,
        packageName: cleanPkg,
        isDev: Boolean(effectiveIsDev),
      });
    } catch (err: unknown) {
      return { success: false, error: getErrorMessage(err, 'Deinstallation nicht unterstuetzt.') };
    }

    return executeWithJobAndRescan({
      projectId: check.projectId,
      project: check.project,
      manager: check.manager,
      jobType: 'dev-uninstall',
      jobTitle: `${check.project.name}: Entferne ${cleanPkg} (${check.manager})`,
      steps: [cmd.args],
      signal: opts.signal || null,
      useJob: opts.useJob !== false,
      checkUpdates: opts.checkUpdates !== false,
    });
  }

  /**
   * Verschiebt ein Paket zwischen `prod` und `dev` und scannt neu.
   */
  async function devToggleScope(
    projectId: string,
    { manager = '', packageName = '', targetScope = 'dev', currentRange = '' }: DevToggleScopePayload = {},
    opts: DevActionExecOptions = {}
  ): Promise<DevActionResponse> {
    const check = validateProjectAndManager(projectId, manager);
    if (isCheckFailure(check)) {
      return { success: false, error: check.error, unavailable: check.unavailable, notFound: check.notFound };
    }

    const cleanPkg = String(packageName || '').trim();
    if (!isValidDevPackageName(check.manager, cleanPkg)) {
      return { success: false, error: `Ungueltiger Paketname fuer ${check.manager}: "${packageName}".` };
    }
    const cleanScope = targetScope === 'prod' ? 'prod' : targetScope === 'dev' ? 'dev' : '';
    if (!cleanScope) {
      return { success: false, error: 'Ungueltiger Ziel-Scope (erlaubt: "prod" oder "dev").' };
    }

    let range = String(currentRange || '').trim();
    if (!range) {
      const existingMeta = await resolveDirectPkgMeta(check.project.path, check.manager, cleanPkg);
      range = existingMeta?.declaredRange || '';
    }

    const plan = buildDevToggleScopeSteps({
      manager: check.manager,
      packageName: cleanPkg,
      currentRange: range,
      targetScope: cleanScope,
    });
    if (!plan.supported) {
      return { success: false, error: 'error' in plan ? plan.error : 'Scope-Wechsel nicht unterstuetzt.' };
    }

    return executeWithJobAndRescan({
      projectId: check.projectId,
      project: check.project,
      manager: check.manager,
      jobType: 'dev-toggle-scope',
      jobTitle: `${check.project.name}: ${cleanPkg} -> ${cleanScope}`,
      steps: plan.steps,
      signal: opts.signal || null,
      useJob: opts.useJob !== false,
      checkUpdates: opts.checkUpdates !== false,
    });
  }

  /**
   * Synchronisiert/installiert Projekt-Abhaengigkeiten anhand des Lockfiles (`npm install`, `composer install`, ...).
   */
  async function devSyncProject(
    projectId: string,
    manager: string,
    opts: DevActionExecOptions = {}
  ): Promise<DevActionResponse> {
    const check = validateProjectAndManager(projectId, manager);
    if (isCheckFailure(check)) {
      return { success: false, error: check.error, unavailable: check.unavailable, notFound: check.notFound };
    }

    const hasRequirementsTxt = fs.existsSync(path.join(check.project.path, 'requirements.txt'));
    const hasPyprojectToml = fs.existsSync(path.join(check.project.path, 'pyproject.toml'));
    const cmd = buildDevSyncCommand(check.manager, { hasRequirementsTxt, hasPyprojectToml });

    return executeWithJobAndRescan({
      projectId: check.projectId,
      project: check.project,
      manager: check.manager,
      jobType: 'dev-sync',
      jobTitle: `${check.project.name}: Sync (${check.manager})`,
      steps: [cmd.args],
      signal: opts.signal || null,
      useJob: opts.useJob !== false,
      checkUpdates: opts.checkUpdates !== false,
    });
  }

  /**
   * Durchsucht die zum Projekt-Paketmanager passende Registry-API.
   */
  async function devSearchPackages(
    manager: string,
    query: string,
    { limit = 25, signal = null }: DevSearchPackagesOptions = {}
  ): Promise<DevSearchProviderResult> {
    const mgr = String(manager || '')
      .trim()
      .toLowerCase();
    if (!SUPPORTED_DEV_MANAGERS.includes(mgr)) {
      return { success: false, results: [], error: `Nicht unterstuetzter Paketmanager: "${manager}".` };
    }
    const cleanQuery = String(query || '').trim();
    if (cleanQuery.length < 2) {
      return { success: false, results: [], error: 'Bitte mindestens 2 Zeichen eingeben.' };
    }

    const take = Number.isFinite(limit) && limit > 0 ? Math.min(Math.max(Math.round(limit), 1), 50) : 25;

    try {
      // NuGet-Projekt-Bibliotheken duerfen NICHT auf packageType=DotnetTool gefiltert werden
      if (mgr === 'dotnet') {
        const url = `${NUGET_SEARCH_URL}?q=${encodeURIComponent(cleanQuery)}&take=${take}`;
        const data = await fetchJsonFn(url, { signal });
        const results = parseNugetSearchJson(data, take).map((item) => ({
          ...item,
          packageManager: 'dotnet',
          source: 'dotnet',
        }));
        return {
          success: true,
          results,
          hint: results.length === 0 ? 'Keine NuGet-Pakete gefunden.' : '',
        };
      }

      if (mgr === 'npm' || mgr === 'pnpm' || mgr === 'bun' || mgr === 'yarn') {
        if (searchProviderFn) {
          const res = await searchProviderFn('npm', cleanQuery, { limit: take, signal });
          if (res?.success) {
            return {
              ...res,
              results: (res.results || []).map((item) => ({
                ...item,
                packageManager: mgr,
                source: mgr,
              })),
            };
          }
          if (res?.canceled) return res;
        }
        const url = `${NPM_SEARCH_URL}?text=${encodeURIComponent(cleanQuery)}&size=${take}`;
        const data = await fetchJsonFn(url, { signal });
        const results = parseNpmSearchJson(data, take, { packageManager: mgr }).map((item) => ({ ...item }));
        return { success: true, results, hint: results.length === 0 ? 'Keine Treffer gefunden.' : '' };
      }

      const providerId = mgr === 'uv' ? 'pip' : mgr;
      if (searchProviderFn) {
        const res = await searchProviderFn(providerId, cleanQuery, { limit: take, signal });
        if (res?.success && mgr !== providerId) {
          return {
            ...res,
            results: (res.results || []).map((item) => ({
              ...item,
              packageManager: mgr,
              source: mgr,
            })),
          };
        }
        return res;
      }

      return { success: false, results: [], error: `Kein Such-Provider fuer "${mgr}" konfiguriert.` };
    } catch (err: unknown) {
      if (signal?.aborted || getErrorName(err) === 'AbortError') {
        return { success: false, results: [], canceled: true };
      }
      return {
        success: false,
        results: [],
        error: getErrorMessage(err, `Suche fuer "${mgr}" fehlgeschlagen.`),
      };
    }
  }

  /**
   * Installiert oder aktualisiert mehrere Pakete eines Managers gebuendelt im richtigen Scope (`prod` vs. `dev`).
   */
  async function devInstallPackagesBatch(
    projectId: string,
    { manager = '', packages = [], jobType = 'dev-bundle-install', jobTitle = '' }: DevInstallPackagesBatchPayload = {},
    opts: DevActionExecOptions = {}
  ): Promise<DevActionResponse> {
    const check = validateProjectAndManager(projectId, manager);
    if (isCheckFailure(check)) {
      return { success: false, error: check.error, unavailable: check.unavailable, notFound: check.notFound };
    }

    const rawList = Array.isArray(packages) ? packages : [];
    const validatedPackages: Array<{
      name: string;
      version: string;
      isDev: boolean;
      action: 'install' | 'update';
    }> = [];
    for (const entry of rawList) {
      const cleanPkg = String(entry?.name || '').trim();
      if (!isValidDevPackageName(check.manager, cleanPkg)) {
        return { success: false, error: `Ungueltiger Paketname fuer ${check.manager}: "${entry?.name || ''}".` };
      }
      const cleanVer = String(entry?.version || '').trim();
      if (!isValidDevVersionSpec(cleanVer)) {
        return { success: false, error: `Ungueltige Versionsangabe fuer "${cleanPkg}".` };
      }
      validatedPackages.push({
        name: cleanPkg,
        version: cleanVer,
        isDev: Boolean(entry?.isDev),
        action: entry?.action === 'update' ? 'update' : 'install',
      });
    }

    const plan = buildDevBatchInstallSteps({ manager: check.manager, packages: validatedPackages });
    if (plan.steps.length === 0) {
      return { success: true, skipped: true, prodCount: 0, devCount: 0, scan: null };
    }

    const title =
      jobTitle || `${check.project.name}: Installiere ${validatedPackages.length} Paket(e) (${check.manager})`;
    const res = await executeWithJobAndRescan({
      projectId: check.projectId,
      project: check.project,
      manager: check.manager,
      jobType,
      jobTitle: title,
      steps: plan.steps,
      signal: opts.signal || null,
      useJob: opts.useJob !== false,
      checkUpdates: opts.checkUpdates !== false,
    });

    return {
      ...res,
      prodCount: plan.prodCount,
      devCount: plan.devCount,
    };
  }

  /**
   * Fuehrt `npm audit --json` / `pnpm audit --json` / `composer audit --format=json` im Projektordner aus.
   */
  async function devAuditProject(
    projectId: string,
    { manager = '' }: DevAuditPayload = {},
    opts: DevAuditOptions = {}
  ): Promise<DevAuditResponse> {
    const cleanId = String(projectId || '').trim();
    const project = getProjectFn(cleanId);
    if (!project) {
      return { success: false, notFound: true, error: 'Entwicklungsprojekt nicht gefunden.' };
    }
    if (!project.isAvailable) {
      return { success: false, unavailable: true, error: `Projektordner ist nicht erreichbar: ${project.path}` };
    }

    const requestedMgr = String(manager || '')
      .trim()
      .toLowerCase();
    let targetManagers: string[] = [];

    if (requestedMgr) {
      if (!AUDIT_SUPPORTED_MANAGERS.includes(requestedMgr)) {
        return {
          success: true,
          unsupported: true,
          managers: [],
          counts: { critical: 0, high: 0, moderate: 0, low: 0, total: 0 },
          vulnerabilities: [],
          abandoned: [],
          fixableManagers: [],
          canAutoFix: false,
          warnings: [`Sicherheits-Audit wird fuer "${requestedMgr}" nicht unterstuetzt.`],
        };
      }
      targetManagers = [requestedMgr];
    } else {
      try {
        const entries = await fs.promises.readdir(project.path);
        let hasUvToolConfig = false;
        const pyprojectName = entries.find((f) => f.toLowerCase() === 'pyproject.toml');
        if (pyprojectName) {
          const pyRaw = await fs.promises.readFile(path.join(project.path, pyprojectName), 'utf-8');
          hasUvToolConfig = parsePyprojectTomlDirect(pyRaw).hasUvToolConfig;
        }
        const detected = detectProjectManagersFromFiles(entries, { hasUvToolConfig });
        targetManagers = detected.managers.filter((m) => AUDIT_SUPPORTED_MANAGERS.includes(m));
      } catch (err: unknown) {
        return { success: false, error: getErrorMessage(err, 'Projektordner konnte nicht gelesen werden.') };
      }
    }

    if (targetManagers.length === 0) {
      return {
        success: true,
        unsupported: true,
        managers: [],
        counts: { critical: 0, high: 0, moderate: 0, low: 0, total: 0 },
        vulnerabilities: [],
        abandoned: [],
        fixableManagers: [],
        canAutoFix: false,
        warnings: [],
      };
    }

    let job: JobHandle | null = null;
    if (opts.useJob !== false && createJobFn) {
      job = createJobFn({
        type: 'dev-audit',
        title: `${project.name}: Sicherheits-Check`,
        dedupeKey: `dev-audit:${cleanId}`,
        cancelable: true,
      });
      if (!job) {
        return {
          success: false,
          alreadyRunning: true,
          error: 'In diesem Projekt laeuft bereits ein Sicherheits-Check.',
        };
      }
      job.update(10, `Pruefe ${targetManagers.join(', ')}...`);
    }

    const activeSignal = job ? job.signal : opts.signal || null;
    const reports: DevAuditReport[] = [];
    const warnings: string[] = [];

    try {
      for (let i = 0; i < targetManagers.length; i++) {
        if (activeSignal?.aborted) {
          job?.finish('canceled', 'Sicherheits-Check abgebrochen.', { autoRemoveMs: 3000 });
          return { success: false, canceled: true };
        }
        const mgr = targetManagers[i];
        const cmd = buildDevAuditCommand(mgr);
        if (!cmd.supported) continue;

        job?.update(15 + Math.round((i / targetManagers.length) * 70), `Fuehre ${mgr} audit aus...`);
        const res = await runManagerCliFn(mgr, cmd.args, {
          projectPath: project.path,
          signal: activeSignal,
          timeoutMs: 90000,
        });

        if (activeSignal?.aborted || res.aborted) {
          job?.finish('canceled', 'Sicherheits-Check abgebrochen.', { autoRemoveMs: 3000 });
          return { success: false, canceled: true };
        }
        if (res.notFound) {
          warnings.push(res.error || `${mgr} ist auf diesem PC nicht verfuegbar.`);
          continue;
        }

        // Hinweis: npm/pnpm/composer audit liefern Exit-Code != 0 sobald Schwachstellen gefunden werden!
        const parsed =
          mgr === 'composer'
            ? parseComposerAuditJson(res.stdout || '')
            : parseNpmAuditJson(res.stdout || '', { manager: mgr });
        if (parsed.valid) {
          reports.push(parsed);
        } else {
          const errText = (
            res.stderr ||
            res.stdout ||
            res.error ||
            `${mgr} audit fehlgeschlagen (Code ${res.code})`
          ).trim();
          warnings.push(errText);
        }
      }

      const merged = mergeDevAuditReports(reports);
      if (merged.managers.length === 0 && warnings.length > 0) {
        job?.finish('error', warnings[0].slice(0, 180), { autoRemoveMs: 6000 });
        return {
          success: false,
          error: warnings.join(' | '),
          warnings,
        };
      }

      job?.finish('done', `${merged.counts.total} Schwachstelle(n)`, { autoRemoveMs: 3500 });
      return {
        success: true,
        unsupported: false,
        ...merged,
        warnings,
      };
    } catch (err: unknown) {
      if (activeSignal?.aborted || getErrorName(err) === 'AbortError') {
        job?.finish('canceled', 'Sicherheits-Check abgebrochen.', { autoRemoveMs: 3000 });
        return { success: false, canceled: true };
      }
      const msg = getErrorMessage(err, 'Sicherheits-Check fehlgeschlagen.');
      job?.finish('error', msg.slice(0, 180), { autoRemoveMs: 6000 });
      return { success: false, error: msg };
    }
  }

  /**
   * Fuehrt `npm audit fix` bzw. `composer update ...` im Projektordner aus und scannt neu.
   */
  async function devAuditFixProject(
    projectId: string,
    { manager = '', packages = [] }: DevAuditFixPayload = {},
    opts: DevActionExecOptions = {}
  ): Promise<DevActionResponse> {
    const check = validateProjectAndManager(projectId, manager);
    if (isCheckFailure(check)) {
      return { success: false, error: check.error, unavailable: check.unavailable, notFound: check.notFound };
    }
    const cmd = buildDevAuditFixCommand(check.manager, packages);
    if (!cmd.supported) {
      return { success: false, error: `Automatischer Fix wird fuer "${check.manager}" nicht unterstuetzt.` };
    }
    return executeWithJobAndRescan({
      projectId: check.projectId,
      project: check.project,
      manager: check.manager,
      jobType: 'dev-audit-fix',
      jobTitle: `${check.project.name}: Security-Fix (${check.manager})`,
      steps: [cmd.args],
      signal: opts.signal || null,
      useJob: opts.useJob !== false,
      checkUpdates: opts.checkUpdates !== false,
    });
  }

  return {
    configure,
    devInstallPackage,
    devUpdatePackage,
    devUninstallPackage,
    devToggleScope,
    devSyncProject,
    devSearchPackages,
    devInstallPackagesBatch,
    devAuditProject,
    devAuditFixProject,
  };
}

const defaultActions = createDevActions();

export const configureDevActions = (options?: DevActionsDeps): void => defaultActions.configure(options);
export const devInstallPackage = (
  projectId: string,
  payload?: DevInstallPackagePayload,
  opts?: DevActionExecOptions
): Promise<DevActionResponse> => defaultActions.devInstallPackage(projectId, payload, opts);
export const devUpdatePackage = (
  projectId: string,
  payload?: DevUpdatePackagePayload,
  opts?: DevActionExecOptions
): Promise<DevActionResponse> => defaultActions.devUpdatePackage(projectId, payload, opts);
export const devUninstallPackage = (
  projectId: string,
  payload?: DevUninstallPackagePayload,
  opts?: DevActionExecOptions
): Promise<DevActionResponse> => defaultActions.devUninstallPackage(projectId, payload, opts);
export const devToggleScope = (
  projectId: string,
  payload?: DevToggleScopePayload,
  opts?: DevActionExecOptions
): Promise<DevActionResponse> => defaultActions.devToggleScope(projectId, payload, opts);
export const devSyncProject = (
  projectId: string,
  manager: string,
  opts?: DevActionExecOptions
): Promise<DevActionResponse> => defaultActions.devSyncProject(projectId, manager, opts);
export const devSearchPackages = (
  manager: string,
  query: string,
  opts?: DevSearchPackagesOptions
): Promise<DevSearchProviderResult> => defaultActions.devSearchPackages(manager, query, opts);
export const devInstallPackagesBatch = (
  projectId: string,
  payload?: DevInstallPackagesBatchPayload,
  opts?: DevActionExecOptions
): Promise<DevActionResponse> => defaultActions.devInstallPackagesBatch(projectId, payload, opts);
export const devAuditProject = (
  projectId: string,
  payload?: DevAuditPayload,
  opts?: DevAuditOptions
): Promise<DevAuditResponse> => defaultActions.devAuditProject(projectId, payload, opts);
export const devAuditFixProject = (
  projectId: string,
  payload?: DevAuditFixPayload,
  opts?: DevActionExecOptions
): Promise<DevActionResponse> => defaultActions.devAuditFixProject(projectId, payload, opts);
