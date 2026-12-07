import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DevBackupReason, DevBackupSnapshot } from '../../shared/dev-backup-logic.ts';
import {
  AUDIT_SUPPORTED_MANAGERS,
  type DevAuditReport,
  mergeDevAuditReports,
  parseComposerAuditJson,
  parseNpmAuditJson,
} from '../../shared/dev-bundles-logic.ts';
import type { DevConsoleEvent } from '../../shared/dev-console-logic.ts';
import {
  buildDevDryRunPlan,
  buildDevStagedApplySteps,
  type DevDryRunAuditHint,
  type DevDryRunManagerReport,
  type DevDryRunPreviewResult,
  type DevStagedUpdateItem,
  groupStagedUpdatesByManager,
  normalizeStagedUpdates,
  parseGenericDryRunOutput,
  summarizeDevDryRunReports,
} from '../../shared/dev-dryrun-logic.ts';
import { buildOverridesDryRunCommand } from '../../shared/dev-manifest-logic.ts';
import {
  buildDevAuditCommand,
  buildDevAuditFixCommand,
  buildDevBatchInstallSteps,
  buildDevInstallCommand,
  buildDevProjectCommand,
  buildDevSyncCommand,
  buildDevToggleScopeSteps,
  buildDevUninstallCommand,
  buildDevUpdateCommand,
  type DevDirectPackage,
  type DevProjectActionType,
  type DevProjectIcon,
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
  projectType?: string;
  icon?: DevProjectIcon | null;
  iconPath?: string | null;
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
  createBackupFn?:
    | ((
        projectId: string,
        payload?: { reason?: DevBackupReason | string; manager?: string; label?: string }
      ) => Promise<{ success: boolean; snapshot?: DevBackupSnapshot | null; error?: string }>)
    | null;
  runManagerCliFn?: (manager: string, args: string[], opts: RunDevManagerCliOptions) => Promise<DevCliExecLikeResult>;
  searchProviderFn?:
    | ((
        providerId: string,
        query: string,
        opts?: { limit?: number; signal?: AbortSignal | null }
      ) => Promise<DevSearchProviderResult>)
    | null;
  fetchJsonFn?: (url: string, opts?: DevActionsFetchOptions) => Promise<unknown>;
  onConsoleEvent?: ((event: DevConsoleEvent) => void) | null;
  randomUUIDFn?: () => string;
  nowFn?: () => number;
}

export interface DevActionExecOptions {
  signal?: AbortSignal | null;
  useJob?: boolean;
  checkUpdates?: boolean;
  createBackup?: boolean;
  dryRun?: boolean;
}

export interface DevPreviewStagedUpdatesPayload {
  items?: readonly Partial<DevStagedUpdateItem>[];
  auditHints?: readonly DevDryRunAuditHint[];
}

export interface DevApplyStagedUpdatesPayload {
  items?: readonly Partial<DevStagedUpdateItem>[];
  createBackup?: boolean;
}

interface DevStagedApplyManagerResult {
  manager: string;
  packageCount: number;
  command: string;
  success: boolean;
  exitCode?: number;
  runId?: string;
  error?: string;
}

export type DevStagedApplyResponse = {
  success: boolean;
  canceled?: boolean;
  alreadyRunning?: boolean;
  notFound?: boolean;
  unavailable?: boolean;
  backupId?: string | null;
  backupSnapshot?: DevBackupSnapshot | null;
  appliedCount?: number;
  failedCount?: number;
  managerResults?: DevStagedApplyManagerResult[];
  scan?: DevScanLikeOutput | null;
  error?: string;
};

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
  force?: boolean;
}

export interface DevRunProjectActionPayload {
  manager?: string;
  action?: DevProjectActionType | string;
  force?: boolean;
}

interface DevInstallDirSyncStatus {
  dir: 'vendor' | 'node_modules';
  exists: boolean;
  packageVersion?: string;
}

export type DevActionResponse = {
  success: boolean;
  unsupported?: boolean;
  alreadyRunning?: boolean;
  canceled?: boolean;
  notFound?: boolean;
  unavailable?: boolean;
  skipped?: boolean;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  runId?: string;
  command?: string;
  backupId?: string | null;
  backupSnapshot?: DevBackupSnapshot | null;
  installDirSync?: DevInstallDirSyncStatus | null;
  scan?: DevScanLikeOutput | null;
  audit?: DevAuditResponse | null;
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
  devRunProjectAction: (
    projectId: string,
    payload?: DevRunProjectActionPayload,
    opts?: DevActionExecOptions
  ) => Promise<DevActionResponse>;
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
  devPreviewStagedUpdates: (
    projectId: string,
    payload?: DevPreviewStagedUpdatesPayload,
    opts?: DevAuditOptions
  ) => Promise<DevDryRunPreviewResult>;
  devApplyStagedUpdates: (
    projectId: string,
    payload?: DevApplyStagedUpdatesPayload,
    opts?: DevActionExecOptions
  ) => Promise<DevStagedApplyResponse>;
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

function verifyInstallDirSync(projectPath: string, manager: string, packageName = ''): DevInstallDirSyncStatus | null {
  const mgr = String(manager || '').toLowerCase();
  if (mgr === 'composer') {
    const vendorDir = path.join(projectPath, 'vendor');
    const exists = fs.existsSync(vendorDir);
    let packageVersion = '';
    if (exists && packageName) {
      const pkgComposerPath = path.join(vendorDir, ...packageName.split('/'), 'composer.json');
      try {
        if (fs.existsSync(pkgComposerPath)) {
          const parsed: unknown = JSON.parse(fs.readFileSync(pkgComposerPath, 'utf-8'));
          if (parsed && typeof parsed === 'object' && 'version' in parsed && typeof parsed.version === 'string') {
            packageVersion = parsed.version.replace(/^v(?=\d)/i, '').trim();
          }
        }
      } catch {
        // Ignorieren
      }
      if (!packageVersion) {
        const installedJsonPath = path.join(vendorDir, 'composer', 'installed.json');
        try {
          if (fs.existsSync(installedJsonPath)) {
            const parsed: unknown = JSON.parse(fs.readFileSync(installedJsonPath, 'utf-8'));
            const list = Array.isArray(parsed)
              ? parsed
              : parsed && typeof parsed === 'object' && 'packages' in parsed && Array.isArray(parsed.packages)
                ? parsed.packages
                : [];
            const match = list.find(
              (entry) =>
                entry &&
                typeof entry === 'object' &&
                'name' in entry &&
                String(entry.name || '').toLowerCase() === packageName.toLowerCase()
            );
            if (match && typeof match === 'object' && 'version' in match && typeof match.version === 'string') {
              packageVersion = match.version.replace(/^v(?=\d)/i, '').trim();
            }
          }
        } catch {
          // Ignorieren
        }
      }
    }
    return { dir: 'vendor', exists, ...(packageVersion ? { packageVersion } : {}) };
  }

  if (mgr === 'npm' || mgr === 'pnpm' || mgr === 'yarn' || mgr === 'bun') {
    const nodeModulesDir = path.join(projectPath, 'node_modules');
    const exists = fs.existsSync(nodeModulesDir);
    let packageVersion = '';
    if (exists && packageName) {
      const pkgJsonPath = path.join(nodeModulesDir, ...packageName.split('/'), 'package.json');
      try {
        if (fs.existsSync(pkgJsonPath)) {
          const parsed: unknown = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'));
          if (parsed && typeof parsed === 'object' && 'version' in parsed && typeof parsed.version === 'string') {
            packageVersion = parsed.version.trim();
          }
        }
      } catch {
        // Ignorieren
      }
    }
    return { dir: 'node_modules', exists, ...(packageVersion ? { packageVersion } : {}) };
  }

  return null;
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
  let createBackupFn: DevActionsDeps['createBackupFn'] =
    typeof deps.createBackupFn === 'function' ? deps.createBackupFn : null;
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
  let onConsoleEventFn: ((event: DevConsoleEvent) => void) | null =
    typeof deps.onConsoleEvent === 'function' ? deps.onConsoleEvent : null;
  let randomUUIDFn: () => string =
    typeof deps.randomUUIDFn === 'function' ? deps.randomUUIDFn : () => crypto.randomUUID();
  let nowFn: () => number = typeof deps.nowFn === 'function' ? deps.nowFn : () => Date.now();

  function configure(options: DevActionsDeps = {}): void {
    if (typeof options.getProjectFn === 'function') getProjectFn = options.getProjectFn;
    if (typeof options.scanProjectFn === 'function') scanProjectFn = options.scanProjectFn;
    if (typeof options.createJobFn === 'function') createJobFn = options.createJobFn;
    if (typeof options.createBackupFn === 'function' || options.createBackupFn === null) {
      createBackupFn = options.createBackupFn;
    }
    if (typeof options.runManagerCliFn === 'function') runManagerCliFn = options.runManagerCliFn;
    if (typeof options.searchProviderFn === 'function') searchProviderFn = options.searchProviderFn;
    if (typeof options.fetchJsonFn === 'function') fetchJsonFn = options.fetchJsonFn;
    if (typeof options.onConsoleEvent === 'function' || options.onConsoleEvent === null) {
      onConsoleEventFn = options.onConsoleEvent;
    }
    if (typeof options.randomUUIDFn === 'function') randomUUIDFn = options.randomUUIDFn;
    if (typeof options.nowFn === 'function') nowFn = options.nowFn;
  }

  function emitConsole(event: DevConsoleEvent): void {
    if (!onConsoleEventFn) return;
    try {
      onConsoleEventFn({
        ...event,
        timestamp: event.timestamp ?? nowFn(),
      });
    } catch {
      // Konsolen-Listener-Fehler duerfen CLI-Aktionen nicht stoeren
    }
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
    targetPackageName = '',
    signal = null,
    useJob = true,
    checkUpdates = true,
    createBackup = true,
    backupReason = 'pre-action',
    skipRescan = false,
  }: {
    projectId: string;
    project: DevProjectRef;
    manager: string;
    jobType: string;
    jobTitle: string;
    steps: readonly string[][];
    targetPackageName?: string;
    signal?: AbortSignal | null;
    useJob?: boolean;
    checkUpdates?: boolean;
    createBackup?: boolean;
    backupReason?: DevBackupReason;
    skipRescan?: boolean;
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
    const runId = randomUUIDFn();
    const startedAt = nowFn();
    const commandLine = steps.map((stepArgs) => `${manager} ${stepArgs.join(' ')}`.trim()).join(' && ');
    let lastStdout = '';
    let lastStderr = '';
    let backupSnapshot: DevBackupSnapshot | null = null;

    emitConsole({
      runId,
      jobId: job?.id ?? null,
      projectId,
      manager,
      action: jobType,
      phase: 'start',
      command: commandLine,
      cwd: project.path,
      timestamp: startedAt,
    });

    if (createBackup && createBackupFn) {
      try {
        const bkRes = await createBackupFn(projectId, {
          reason: backupReason,
          manager,
          label: jobTitle,
        });
        if (bkRes?.success && bkRes.snapshot) {
          backupSnapshot = bkRes.snapshot;
          emitConsole({
            runId,
            jobId: job?.id ?? null,
            projectId,
            manager,
            action: jobType,
            phase: 'chunk',
            stream: 'system',
            text: `Backup created: ${bkRes.snapshot.id} (${bkRes.snapshot.files.length} file(s))\n`,
          });
        }
      } catch {
        // Backup-Fehler blockiert nicht, wird aber nicht still verschluckt
      }
    }

    const emitEnd = (exitCode: number | null, cancelled: boolean, text = ''): void => {
      const endedAt = nowFn();
      emitConsole({
        runId,
        jobId: job?.id ?? null,
        projectId,
        manager,
        action: jobType,
        phase: 'end',
        command: commandLine,
        cwd: project.path,
        stream: text ? 'system' : undefined,
        text: text || undefined,
        exitCode,
        durationMs: Math.max(0, endedAt - startedAt),
        cancelled,
        timestamp: endedAt,
      });
    };

    try {
      for (let i = 0; i < steps.length; i++) {
        if (activeSignal?.aborted) {
          emitEnd(-1, true);
          job?.finish('canceled', 'Vorgang abgebrochen.', { autoRemoveMs: 3500 });
          return { success: false, canceled: true, runId, command: commandLine };
        }
        const args = steps[i];
        if (steps.length > 1) {
          emitConsole({
            runId,
            jobId: job?.id ?? null,
            projectId,
            manager,
            action: jobType,
            phase: 'chunk',
            stream: 'system',
            text: `> ${manager} ${args.join(' ')}\n`,
          });
        }

        let streamedStdout = false;
        let streamedStderr = false;
        const res = await runManagerCliFn(manager, args, {
          projectPath: project.path,
          signal: activeSignal,
          timeoutMs: ACTION_TIMEOUT_MS,
          onStdout: (chunk) => {
            streamedStdout = true;
            emitConsole({
              runId,
              jobId: job?.id ?? null,
              projectId,
              manager,
              action: jobType,
              phase: 'chunk',
              stream: 'stdout',
              text: chunk,
            });
          },
          onStderr: (chunk) => {
            streamedStderr = true;
            emitConsole({
              runId,
              jobId: job?.id ?? null,
              projectId,
              manager,
              action: jobType,
              phase: 'chunk',
              stream: 'stderr',
              text: chunk,
            });
          },
        });

        // Falls ein gemockter/gepufferter Runner ohne Streaming-Callback Ausgabe liefert, als Chunk nachreichen
        if (!streamedStdout && res.stdout) {
          emitConsole({
            runId,
            jobId: job?.id ?? null,
            projectId,
            manager,
            action: jobType,
            phase: 'chunk',
            stream: 'stdout',
            text: res.stdout,
          });
        }
        if (!streamedStderr && res.stderr) {
          emitConsole({
            runId,
            jobId: job?.id ?? null,
            projectId,
            manager,
            action: jobType,
            phase: 'chunk',
            stream: 'stderr',
            text: res.stderr,
          });
        }

        lastStdout = res.stdout || lastStdout;
        lastStderr = res.stderr || lastStderr;

        if (activeSignal?.aborted || res.aborted) {
          emitEnd(res.code ?? -1, true);
          job?.finish('canceled', 'Vorgang abgebrochen.', { autoRemoveMs: 3500 });
          return { success: false, canceled: true, exitCode: res.code, runId, command: commandLine };
        }
        if (res.notFound) {
          const msg = res.error || `${manager} ist auf diesem PC nicht verfuegbar.`;
          emitEnd(res.code ?? -1, false, msg);
          job?.finish('error', msg, { autoRemoveMs: 6000 });
          return { success: false, notFound: true, exitCode: res.code, error: msg, runId, command: commandLine };
        }
        if (res.code !== 0) {
          const errMsg = (res.stderr || res.stdout || res.error || `${manager}-Fehlercode ${res.code}`).trim();
          emitEnd(res.code, false);
          job?.finish('error', errMsg.slice(0, 180), { autoRemoveMs: 6000 });
          return {
            success: false,
            exitCode: res.code,
            stdout: res.stdout || '',
            stderr: res.stderr || '',
            error: errMsg,
            runId,
            command: commandLine,
            backupId: backupSnapshot?.id ?? null,
            backupSnapshot,
          };
        }
      }

      const installDirSync = skipRescan ? null : verifyInstallDirSync(project.path, manager, targetPackageName);
      if (installDirSync?.exists) {
        const verSuffix = installDirSync.packageVersion
          ? ` (${targetPackageName}@${installDirSync.packageVersion})`
          : '';
        emitConsole({
          runId,
          jobId: job?.id ?? null,
          projectId,
          manager,
          action: jobType,
          phase: 'chunk',
          stream: 'system',
          text: `${installDirSync.dir}/ synced${verSuffix}\n`,
        });
      }

      emitEnd(0, false);

      let scan: DevScanLikeOutput | null = null;
      if (!skipRescan) {
        job?.update(80, `Scanne Projekt ${project.name} neu...`);
        scan = await scanProjectFn(projectId, {
          useJob: false,
          signal: activeSignal,
          checkUpdates,
        });

        if (activeSignal?.aborted || scan?.canceled) {
          job?.finish('canceled', 'Vorgang abgebrochen.', { autoRemoveMs: 3500 });
          return { success: false, canceled: true, runId, command: commandLine };
        }
      }

      job?.finish('done', 'Abgeschlossen', { autoRemoveMs: 3500 });
      return {
        success: true,
        exitCode: 0,
        stdout: lastStdout,
        stderr: lastStderr,
        runId,
        command: commandLine,
        backupId: backupSnapshot?.id ?? null,
        backupSnapshot,
        installDirSync,
        scan,
      };
    } catch (err: unknown) {
      if (activeSignal?.aborted || getErrorName(err) === 'AbortError') {
        emitEnd(-1, true);
        job?.finish('canceled', 'Vorgang abgebrochen.', { autoRemoveMs: 3500 });
        return { success: false, canceled: true, runId, command: commandLine };
      }
      const msg = getErrorMessage(err, 'Paket-Operation fehlgeschlagen.');
      emitEnd(-1, false, msg);
      job?.finish('error', msg.slice(0, 180), { autoRemoveMs: 6000 });
      return { success: false, error: msg, runId, command: commandLine };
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
      targetPackageName: cleanPkg,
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
      targetPackageName: cleanPkg,
      signal: opts.signal || null,
      useJob: opts.useJob !== false,
      checkUpdates: opts.checkUpdates !== false,
      createBackup: opts.createBackup !== false,
      backupReason: 'pre-update',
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
      createBackup: opts.createBackup !== false,
      backupReason: 'pre-batch',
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

    if (opts.dryRun) {
      const dryPlan = buildOverridesDryRunCommand(check.manager);
      if (!dryPlan.supported) {
        return {
          success: false,
          unsupported: true,
          error: `Dry-Run-Sync wird fuer "${check.manager}" nicht unterstuetzt.`,
        };
      }
      return executeWithJobAndRescan({
        projectId: check.projectId,
        project: check.project,
        manager: check.manager,
        jobType: 'dev-sync-dryrun',
        jobTitle: `${check.project.name}: Dry-Run Sync (${check.manager})`,
        steps: [dryPlan.args],
        signal: opts.signal || null,
        useJob: opts.useJob !== false,
        checkUpdates: false,
        createBackup: false,
        skipRescan: true,
      });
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
      createBackup: opts.createBackup !== false,
      backupReason: 'pre-sync',
    });
  }

  /**
   * Fuehrt projektweite Standard-Aktionen je Manager aus (`install`, `update-all`, `audit`, `audit-fix`).
   * Loest bei schreibenden Befehlen automatisch den Projekt-Rescan aus.
   */
  async function devRunProjectAction(
    projectId: string,
    { manager = '', action = 'install', force = false }: DevRunProjectActionPayload = {},
    opts: DevActionExecOptions = {}
  ): Promise<DevActionResponse> {
    const check = validateProjectAndManager(projectId, manager);
    if (isCheckFailure(check)) {
      return { success: false, error: check.error, unavailable: check.unavailable, notFound: check.notFound };
    }

    const cleanAction = String(action || '')
      .trim()
      .toLowerCase();
    const validActions: readonly DevProjectActionType[] = ['install', 'update-all', 'audit', 'audit-fix'];
    const normalizedAction = cleanAction === 'sync' ? 'install' : cleanAction;
    if (!validActions.includes(normalizedAction as DevProjectActionType)) {
      return { success: false, unsupported: true, error: `Unbekannte Projekt-Aktion: "${action}".` };
    }

    const typedAction = normalizedAction as DevProjectActionType;
    const hasRequirementsTxt = fs.existsSync(path.join(check.project.path, 'requirements.txt'));
    const hasPyprojectToml = fs.existsSync(path.join(check.project.path, 'pyproject.toml'));
    const cmd = buildDevProjectCommand(check.manager, typedAction, {
      hasRequirementsTxt,
      hasPyprojectToml,
      force: Boolean(force),
    });

    if (!cmd.supported) {
      return {
        success: false,
        unsupported: true,
        error: cmd.note || `Aktion "${typedAction}" wird fuer "${check.manager}" nicht unterstuetzt.`,
      };
    }

    if (typedAction === 'audit') {
      const auditRes = await devAuditProject(
        check.projectId,
        { manager: check.manager },
        { signal: opts.signal || null, useJob: opts.useJob !== false }
      );
      return {
        success: auditRes.success,
        unsupported: auditRes.unsupported,
        alreadyRunning: auditRes.alreadyRunning,
        canceled: auditRes.canceled,
        notFound: auditRes.notFound,
        unavailable: auditRes.unavailable,
        command: cmd.description,
        audit: auditRes,
        error: auditRes.error,
      };
    }

    const titleMap: Record<Exclude<DevProjectActionType, 'audit'>, string> = {
      install: `${check.project.name}: Install / Sync (${check.manager})`,
      'update-all': `${check.project.name}: Update All (${check.manager})`,
      'audit-fix': `${check.project.name}: Audit Fix${force && check.manager === 'npm' ? ' --force' : ''} (${check.manager})`,
    };

    return executeWithJobAndRescan({
      projectId: check.projectId,
      project: check.project,
      manager: check.manager,
      jobType: `dev-project-${typedAction}`,
      jobTitle: titleMap[typedAction],
      steps: [cmd.args],
      signal: opts.signal || null,
      useJob: opts.useJob !== false,
      checkUpdates: opts.checkUpdates !== false,
      createBackup: opts.createBackup !== false,
      backupReason:
        typedAction === 'audit-fix' ? 'pre-audit-fix' : typedAction === 'update-all' ? 'pre-batch' : 'pre-sync',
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
      createBackup: opts.createBackup !== false,
      backupReason: 'pre-batch',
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
        const auditRunId = randomUUIDFn();
        const auditStartedAt = nowFn();
        const auditCommand = `${mgr} ${cmd.args.join(' ')}`;
        emitConsole({
          runId: auditRunId,
          jobId: job?.id ?? null,
          projectId: cleanId,
          manager: mgr,
          action: 'dev-audit',
          phase: 'start',
          command: auditCommand,
          cwd: project.path,
          timestamp: auditStartedAt,
        });

        let streamedStdout = false;
        let streamedStderr = false;
        const res = await runManagerCliFn(mgr, cmd.args, {
          projectPath: project.path,
          signal: activeSignal,
          timeoutMs: 90000,
          onStdout: (chunk) => {
            streamedStdout = true;
            emitConsole({
              runId: auditRunId,
              jobId: job?.id ?? null,
              projectId: cleanId,
              manager: mgr,
              action: 'dev-audit',
              phase: 'chunk',
              stream: 'stdout',
              text: chunk,
            });
          },
          onStderr: (chunk) => {
            streamedStderr = true;
            emitConsole({
              runId: auditRunId,
              jobId: job?.id ?? null,
              projectId: cleanId,
              manager: mgr,
              action: 'dev-audit',
              phase: 'chunk',
              stream: 'stderr',
              text: chunk,
            });
          },
        });

        if (!streamedStdout && res.stdout) {
          emitConsole({
            runId: auditRunId,
            jobId: job?.id ?? null,
            projectId: cleanId,
            manager: mgr,
            action: 'dev-audit',
            phase: 'chunk',
            stream: 'stdout',
            text: res.stdout,
          });
        }
        if (!streamedStderr && res.stderr) {
          emitConsole({
            runId: auditRunId,
            jobId: job?.id ?? null,
            projectId: cleanId,
            manager: mgr,
            action: 'dev-audit',
            phase: 'chunk',
            stream: 'stderr',
            text: res.stderr,
          });
        }

        const auditEndedAt = nowFn();
        emitConsole({
          runId: auditRunId,
          jobId: job?.id ?? null,
          projectId: cleanId,
          manager: mgr,
          action: 'dev-audit',
          phase: 'end',
          command: auditCommand,
          cwd: project.path,
          exitCode: res.code,
          durationMs: Math.max(0, auditEndedAt - auditStartedAt),
          cancelled: Boolean(activeSignal?.aborted || res.aborted),
          timestamp: auditEndedAt,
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
    { manager = '', packages = [], force = false }: DevAuditFixPayload = {},
    opts: DevActionExecOptions = {}
  ): Promise<DevActionResponse> {
    const check = validateProjectAndManager(projectId, manager);
    if (isCheckFailure(check)) {
      return { success: false, error: check.error, unavailable: check.unavailable, notFound: check.notFound };
    }
    const cmd = buildDevAuditFixCommand(check.manager, packages, { force: Boolean(force) });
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
      createBackup: opts.createBackup !== false,
      backupReason: 'pre-audit-fix',
    });
  }

  /**
   * Prueft vorgemerkte Updates pro Manager im nicht-schreibenden Dry-Run (oder ehrlicher statischer Schaetzung)
   * ohne eine einzige Datei im Projektordner zu veraendern.
   */
  async function devPreviewStagedUpdates(
    projectId: string,
    { items = [], auditHints = [] }: DevPreviewStagedUpdatesPayload = {},
    opts: DevAuditOptions = {}
  ): Promise<DevDryRunPreviewResult> {
    const cleanId = String(projectId || '').trim();
    const project = getProjectFn(cleanId);
    if (!project) {
      return {
        success: false,
        notFound: true,
        reports: [],
        overallRiskLevel: 'low',
        totalDirect: 0,
        totalTransitive: 0,
        totalConflicts: 0,
        error: 'Entwicklungsprojekt nicht gefunden.',
      };
    }
    if (!project.isAvailable) {
      return {
        success: false,
        unavailable: true,
        reports: [],
        overallRiskLevel: 'low',
        totalDirect: 0,
        totalTransitive: 0,
        totalConflicts: 0,
        error: `Projektordner ist nicht erreichbar: ${project.path}`,
      };
    }

    const normalized = normalizeStagedUpdates(items);
    if (normalized.length === 0) {
      return {
        success: false,
        reports: [],
        overallRiskLevel: 'low',
        totalDirect: 0,
        totalTransitive: 0,
        totalConflicts: 0,
        error: 'Keine gueltigen vorgemerkten Updates zur Vorschau uebergeben.',
      };
    }

    const grouped = groupStagedUpdatesByManager(normalized);
    let job: JobHandle | null = null;
    if (opts.useJob !== false && createJobFn) {
      job = createJobFn({
        type: 'dev-dryrun',
        title: `${project.name}: Update-Vorschau (Dry-Run)`,
        dedupeKey: `dev-dryrun:${cleanId}`,
        cancelable: true,
      });
      if (!job) {
        return {
          success: false,
          alreadyRunning: true,
          reports: [],
          overallRiskLevel: 'low',
          totalDirect: 0,
          totalTransitive: 0,
          totalConflicts: 0,
          error: 'In diesem Projekt laeuft bereits eine Dry-Run-Vorschau.',
        };
      }
      job.update(15, `Pruefe ${normalized.length} Paket(e)...`);
    }

    const activeSignal = job ? job.signal : opts.signal || null;
    const reports: DevDryRunManagerReport[] = [];
    const managerEntries = [...grouped.entries()];

    try {
      for (let mIdx = 0; mIdx < managerEntries.length; mIdx++) {
        if (activeSignal?.aborted) {
          job?.finish('canceled', 'Dry-Run abgebrochen.', { autoRemoveMs: 3000 });
          return {
            success: false,
            canceled: true,
            reports,
            overallRiskLevel: 'low',
            totalDirect: 0,
            totalTransitive: 0,
            totalConflicts: 0,
          };
        }

        const [mgr, mgrItems] = managerEntries[mIdx];
        const plan = buildDevDryRunPlan(mgr, mgrItems);
        job?.update(
          20 + Math.round((mIdx / Math.max(1, managerEntries.length)) * 70),
          `Dry-Run (${mgr}): ${mgrItems.length} Paket(e)...`
        );

        if (plan.mode === 'static-estimate' || plan.steps.length === 0) {
          reports.push(
            parseGenericDryRunOutput(mgr, '', '', mgrItems, {
              mode: 'static-estimate',
              command: plan.description,
              limitationNoteKey: plan.limitationNoteKey || 'dev.dryrun.staticEstimateNote',
              limitationNote: plan.limitationNote,
              auditHints,
            })
          );
          continue;
        }

        const runId = randomUUIDFn();
        const startedAt = nowFn();
        emitConsole({
          runId,
          jobId: job?.id ?? null,
          projectId: cleanId,
          manager: mgr,
          action: 'dev-dryrun',
          phase: 'start',
          command: plan.description,
          cwd: project.path,
          timestamp: startedAt,
        });

        const stdoutParts: string[] = [];
        const stderrParts: string[] = [];
        let lastCode = 0;
        let cliNotFound = false;
        let notFoundErr = '';
        let unsupportedDryRunFlag = false;

        for (const args of plan.steps) {
          if (activeSignal?.aborted) break;
          const res = await runManagerCliFn(mgr, args, {
            projectPath: project.path,
            signal: activeSignal,
            timeoutMs: 120000,
            onStdout: (chunk) => {
              emitConsole({
                runId,
                jobId: job?.id ?? null,
                projectId: cleanId,
                manager: mgr,
                action: 'dev-dryrun',
                phase: 'chunk',
                stream: 'stdout',
                text: chunk,
              });
            },
            onStderr: (chunk) => {
              emitConsole({
                runId,
                jobId: job?.id ?? null,
                projectId: cleanId,
                manager: mgr,
                action: 'dev-dryrun',
                phase: 'chunk',
                stream: 'stderr',
                text: chunk,
              });
            },
          });

          if (res.stdout) stdoutParts.push(res.stdout);
          if (res.stderr) stderrParts.push(res.stderr);
          lastCode = res.code;

          if (activeSignal?.aborted || res.aborted) {
            const endedAt = nowFn();
            emitConsole({
              runId,
              jobId: job?.id ?? null,
              projectId: cleanId,
              manager: mgr,
              action: 'dev-dryrun',
              phase: 'end',
              command: plan.description,
              cwd: project.path,
              exitCode: res.code ?? -1,
              durationMs: Math.max(0, endedAt - startedAt),
              cancelled: true,
              timestamp: endedAt,
            });
            job?.finish('canceled', 'Dry-Run abgebrochen.', { autoRemoveMs: 3000 });
            return {
              success: false,
              canceled: true,
              reports,
              overallRiskLevel: 'low',
              totalDirect: 0,
              totalTransitive: 0,
              totalConflicts: 0,
            };
          }

          if (res.notFound) {
            cliNotFound = true;
            notFoundErr = res.error || `${mgr} ist auf diesem PC nicht verfuegbar.`;
            break;
          }

          const combinedStepText = `${res.stdout || ''}\n${res.stderr || ''}`;
          if (
            res.code !== 0 &&
            /unknown option.*dry-run|unexpected argument.*dry-run|no such option.*dry-run/i.test(combinedStepText)
          ) {
            unsupportedDryRunFlag = true;
            break;
          }
        }

        const endedAt = nowFn();
        emitConsole({
          runId,
          jobId: job?.id ?? null,
          projectId: cleanId,
          manager: mgr,
          action: 'dev-dryrun',
          phase: 'end',
          command: plan.description,
          cwd: project.path,
          exitCode: unsupportedDryRunFlag ? 0 : lastCode,
          durationMs: Math.max(0, endedAt - startedAt),
          cancelled: false,
          timestamp: endedAt,
        });

        if (cliNotFound) {
          const fallbackReport = parseGenericDryRunOutput(mgr, '', notFoundErr, mgrItems, {
            mode: 'static-estimate',
            command: plan.description,
            limitationNoteKey: 'dev.dryrun.cliUnavailableFallback',
            limitationNote: notFoundErr,
            auditHints,
          });
          fallbackReport.error = notFoundErr;
          reports.push(fallbackReport);
          continue;
        }

        if (unsupportedDryRunFlag) {
          reports.push(
            parseGenericDryRunOutput(mgr, '', '', mgrItems, {
              mode: 'static-estimate',
              command: plan.description,
              limitationNoteKey: 'dev.dryrun.staticEstimateNote',
              limitationNote: `${mgr} CLI on this PC does not support --dry-run for this command. Showing static estimate.`,
              auditHints,
            })
          );
          continue;
        }

        reports.push(
          parseGenericDryRunOutput(mgr, stdoutParts.join('\n'), stderrParts.join('\n'), mgrItems, {
            mode: plan.mode,
            command: plan.description,
            exitCode: lastCode,
            limitationNoteKey: plan.limitationNoteKey,
            limitationNote: plan.limitationNote,
            auditHints,
          })
        );
      }

      const summary = summarizeDevDryRunReports(cleanId, reports);
      job?.finish('done', 'Vorschau fertig', { autoRemoveMs: 3000 });
      return summary;
    } catch (err: unknown) {
      if (activeSignal?.aborted || getErrorName(err) === 'AbortError') {
        job?.finish('canceled', 'Dry-Run abgebrochen.', { autoRemoveMs: 3000 });
        return {
          success: false,
          canceled: true,
          reports,
          overallRiskLevel: 'low',
          totalDirect: 0,
          totalTransitive: 0,
          totalConflicts: 0,
        };
      }
      const msg = getErrorMessage(err, 'Dry-Run-Vorschau fehlgeschlagen.');
      job?.finish('error', msg.slice(0, 180), { autoRemoveMs: 6000 });
      return {
        success: false,
        reports,
        overallRiskLevel: 'high',
        totalDirect: 0,
        totalTransitive: 0,
        totalConflicts: 0,
        error: msg,
      };
    }
  }

  /**
   * Legt optional automatisch ein Manifest-/Lockfile-Backup an, wendet alle vorgemerkten Updates
   * gebuendelt pro Paketmanager an, streamt alles in die Live-Konsole und scannt danach neu.
   */
  async function devApplyStagedUpdates(
    projectId: string,
    { items = [], createBackup = true }: DevApplyStagedUpdatesPayload = {},
    opts: DevActionExecOptions = {}
  ): Promise<DevStagedApplyResponse> {
    const cleanId = String(projectId || '').trim();
    const project = getProjectFn(cleanId);
    if (!project) {
      return { success: false, notFound: true, error: 'Entwicklungsprojekt nicht gefunden.' };
    }
    if (!project.isAvailable) {
      return { success: false, unavailable: true, error: `Projektordner ist nicht erreichbar: ${project.path}` };
    }

    const normalized = normalizeStagedUpdates(items);
    if (normalized.length === 0) {
      return { success: false, error: 'Keine gueltigen vorgemerkten Updates zum Anwenden uebergeben.' };
    }

    const grouped = groupStagedUpdatesByManager(normalized);
    let job: JobHandle | null = null;
    if (opts.useJob !== false && createJobFn) {
      job = createJobFn({
        type: 'dev-staged-apply',
        title: `${project.name}: ${normalized.length} Update(s) anwenden`,
        dedupeKey: `dev-action:${cleanId}`,
        cancelable: true,
      });
      if (!job) {
        return {
          success: false,
          alreadyRunning: true,
          error: 'In diesem Projekt laeuft bereits eine Paket-Aktion.',
        };
      }
      job.update(5, 'Bereite Update-Lauf vor...');
    }

    const activeSignal = job ? job.signal : opts.signal || null;
    const managerEntries = [...grouped.entries()];
    const shouldBackup = createBackup !== false && opts.createBackup !== false;
    let backupSnapshot: DevBackupSnapshot | null = null;

    try {
      if (shouldBackup && createBackupFn) {
        job?.update(10, 'Erstelle automatisches Manifest-/Lockfile-Backup...');
        const bkRes = await createBackupFn(cleanId, {
          reason: normalized.length > 1 ? 'pre-batch' : 'pre-update',
          manager: managerEntries.length === 1 ? managerEntries[0][0] : managerEntries.map(([m]) => m).join(','),
          label: `Staged update (${normalized.length} pkg)`,
        });
        if (bkRes?.success && bkRes.snapshot) {
          backupSnapshot = bkRes.snapshot;
        }
      }

      const managerResults: DevStagedApplyManagerResult[] = [];
      let appliedCount = 0;
      let failedCount = 0;

      for (let mIdx = 0; mIdx < managerEntries.length; mIdx++) {
        if (activeSignal?.aborted) {
          job?.finish('canceled', 'Update-Lauf abgebrochen.', { autoRemoveMs: 3500 });
          return {
            success: false,
            canceled: true,
            backupId: backupSnapshot?.id ?? null,
            backupSnapshot,
            appliedCount,
            failedCount,
            managerResults,
          };
        }

        const [mgr, mgrItems] = managerEntries[mIdx];
        const steps = buildDevStagedApplySteps(mgr, mgrItems);
        if (steps.length === 0) continue;

        const pct = 20 + Math.round((mIdx / Math.max(1, managerEntries.length)) * 60);
        job?.update(pct, `Aktualisiere ${mgrItems.length} Paket(e) ueber ${mgr}...`);

        const runId = randomUUIDFn();
        const startedAt = nowFn();
        const commandLine = steps.map((s) => `${mgr} ${s.join(' ')}`).join(' && ');

        emitConsole({
          runId,
          jobId: job?.id ?? null,
          projectId: cleanId,
          manager: mgr,
          action: 'dev-staged-apply',
          phase: 'start',
          command: commandLine,
          cwd: project.path,
          timestamp: startedAt,
        });

        if (mIdx === 0 && backupSnapshot) {
          emitConsole({
            runId,
            jobId: job?.id ?? null,
            projectId: cleanId,
            manager: mgr,
            action: 'dev-staged-apply',
            phase: 'chunk',
            stream: 'system',
            text: `Backup created: ${backupSnapshot.id} (${backupSnapshot.files.length} file(s))\n`,
          });
        }

        let mgrOk = true;
        let mgrExit = 0;
        let mgrErr = '';
        let mgrCanceled = false;

        for (const stepArgs of steps) {
          if (activeSignal?.aborted) {
            mgrCanceled = true;
            mgrOk = false;
            break;
          }
          if (steps.length > 1) {
            emitConsole({
              runId,
              jobId: job?.id ?? null,
              projectId: cleanId,
              manager: mgr,
              action: 'dev-staged-apply',
              phase: 'chunk',
              stream: 'system',
              text: `> ${mgr} ${stepArgs.join(' ')}\n`,
            });
          }

          let streamedOut = false;
          let streamedErr = false;
          const res = await runManagerCliFn(mgr, stepArgs, {
            projectPath: project.path,
            signal: activeSignal,
            timeoutMs: ACTION_TIMEOUT_MS,
            onStdout: (chunk) => {
              streamedOut = true;
              emitConsole({
                runId,
                jobId: job?.id ?? null,
                projectId: cleanId,
                manager: mgr,
                action: 'dev-staged-apply',
                phase: 'chunk',
                stream: 'stdout',
                text: chunk,
              });
            },
            onStderr: (chunk) => {
              streamedErr = true;
              emitConsole({
                runId,
                jobId: job?.id ?? null,
                projectId: cleanId,
                manager: mgr,
                action: 'dev-staged-apply',
                phase: 'chunk',
                stream: 'stderr',
                text: chunk,
              });
            },
          });

          if (!streamedOut && res.stdout) {
            emitConsole({
              runId,
              jobId: job?.id ?? null,
              projectId: cleanId,
              manager: mgr,
              action: 'dev-staged-apply',
              phase: 'chunk',
              stream: 'stdout',
              text: res.stdout,
            });
          }
          if (!streamedErr && res.stderr) {
            emitConsole({
              runId,
              jobId: job?.id ?? null,
              projectId: cleanId,
              manager: mgr,
              action: 'dev-staged-apply',
              phase: 'chunk',
              stream: 'stderr',
              text: res.stderr,
            });
          }

          mgrExit = res.code;
          if (activeSignal?.aborted || res.aborted) {
            mgrCanceled = true;
            mgrOk = false;
            break;
          }
          if (res.notFound || res.code !== 0) {
            mgrOk = false;
            mgrErr = (res.stderr || res.stdout || res.error || `${mgr}-Fehlercode ${res.code}`).trim();
            break;
          }
        }

        const installSync = mgrOk ? verifyInstallDirSync(project.path, mgr) : null;
        if (installSync?.exists) {
          emitConsole({
            runId,
            jobId: job?.id ?? null,
            projectId: cleanId,
            manager: mgr,
            action: 'dev-staged-apply',
            phase: 'chunk',
            stream: 'system',
            text: `${installSync.dir}/ synced\n`,
          });
        }

        const endedAt = nowFn();
        emitConsole({
          runId,
          jobId: job?.id ?? null,
          projectId: cleanId,
          manager: mgr,
          action: 'dev-staged-apply',
          phase: 'end',
          command: commandLine,
          cwd: project.path,
          exitCode: mgrExit,
          durationMs: Math.max(0, endedAt - startedAt),
          cancelled: mgrCanceled,
          timestamp: endedAt,
        });

        managerResults.push({
          manager: mgr,
          packageCount: mgrItems.length,
          command: commandLine,
          success: mgrOk,
          exitCode: mgrExit,
          runId,
          ...(mgrErr ? { error: mgrErr } : {}),
        });

        if (mgrCanceled) {
          job?.finish('canceled', 'Update-Lauf abgebrochen.', { autoRemoveMs: 3500 });
          return {
            success: false,
            canceled: true,
            backupId: backupSnapshot?.id ?? null,
            backupSnapshot,
            appliedCount,
            failedCount,
            managerResults,
          };
        }

        if (mgrOk) {
          appliedCount += mgrItems.length;
        } else {
          failedCount += mgrItems.length;
        }
      }

      job?.update(85, `Scanne Projekt ${project.name} neu...`);
      const scan = await scanProjectFn(cleanId, {
        useJob: false,
        signal: activeSignal,
        checkUpdates: opts.checkUpdates !== false,
      });

      const allSucceeded = failedCount === 0 && managerResults.every((r) => r.success);
      if (allSucceeded) {
        job?.finish('done', `${appliedCount} Paket(e) aktualisiert`, { autoRemoveMs: 3500 });
      } else {
        const firstErr =
          managerResults.find((r) => !r.success)?.error || 'Ein oder mehrere Updates sind fehlgeschlagen.';
        job?.finish('error', firstErr.slice(0, 180), { autoRemoveMs: 6000 });
      }

      return {
        success: allSucceeded,
        backupId: backupSnapshot?.id ?? null,
        backupSnapshot,
        appliedCount,
        failedCount,
        managerResults,
        scan,
        ...(allSucceeded
          ? {}
          : { error: managerResults.find((r) => !r.success)?.error || 'Update-Lauf mit Fehlern beendet.' }),
      };
    } catch (err: unknown) {
      if (activeSignal?.aborted || getErrorName(err) === 'AbortError') {
        job?.finish('canceled', 'Update-Lauf abgebrochen.', { autoRemoveMs: 3500 });
        return {
          success: false,
          canceled: true,
          backupId: backupSnapshot?.id ?? null,
          backupSnapshot,
        };
      }
      const msg = getErrorMessage(err, 'Update-Lauf fehlgeschlagen.');
      job?.finish('error', msg.slice(0, 180), { autoRemoveMs: 6000 });
      return {
        success: false,
        backupId: backupSnapshot?.id ?? null,
        backupSnapshot,
        error: msg,
      };
    }
  }

  return {
    configure,
    devInstallPackage,
    devUpdatePackage,
    devUninstallPackage,
    devToggleScope,
    devSyncProject,
    devRunProjectAction,
    devSearchPackages,
    devInstallPackagesBatch,
    devAuditProject,
    devAuditFixProject,
    devPreviewStagedUpdates,
    devApplyStagedUpdates,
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
export const devRunProjectAction = (
  projectId: string,
  payload?: DevRunProjectActionPayload,
  opts?: DevActionExecOptions
): Promise<DevActionResponse> => defaultActions.devRunProjectAction(projectId, payload, opts);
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
export const devPreviewStagedUpdates = (
  projectId: string,
  payload?: DevPreviewStagedUpdatesPayload,
  opts?: DevAuditOptions
): Promise<DevDryRunPreviewResult> => defaultActions.devPreviewStagedUpdates(projectId, payload, opts);
export const devApplyStagedUpdates = (
  projectId: string,
  payload?: DevApplyStagedUpdatesPayload,
  opts?: DevActionExecOptions
): Promise<DevStagedApplyResponse> => defaultActions.devApplyStagedUpdates(projectId, payload, opts);
