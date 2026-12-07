import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { DevBackupReason, DevBackupSnapshot } from '../../shared/dev-backup-logic.ts';
import type { DevConsoleEvent } from '../../shared/dev-console-logic.ts';
import {
  applyOverridesMutationToPackageJson,
  applyScriptMutationToManifest,
  buildDevScriptRunCommand,
  buildOverridesDryRunCommand,
  type DevJsPackageManager,
  type DevManifestEcosystem,
  type DevManifestMutationResult,
  type DevManifestScriptEntry,
  type DevManifestToolsSnapshot,
  type DevOverrideEntry,
  type DevOverrideField,
  type DevPackageOverridesSnapshot,
  type DevScriptCommandBuildResult,
  detectJsonFormat,
  formatJsonPreservingStyle,
  isValidOverrideField,
  normalizeJsPackageManager,
  parseComposerJsonScripts,
  parsePackageJsonOverrides,
  parsePackageJsonScripts,
  selectQuickCheckScripts,
} from '../../shared/dev-manifest-logic.ts';
import { detectProjectManagersFromFiles } from '../../shared/dev-projects-logic.ts';
import type { CreateJobOptions, JobHandle } from '../jobs.ts';
import type { DevProjectRef } from './dev-actions.ts';
import { type RunDevManagerCliOptions, runDevManagerCli } from './dev-cli.ts';
import { getDevProject } from './dev-projects-service.ts';

const SCRIPT_TIMEOUT_MS = 15 * 60 * 1000;

interface DevCliExecLikeResult {
  code: number;
  stdout?: string;
  stderr?: string;
  timedOut?: boolean;
  aborted?: boolean;
  notFound?: boolean;
  error?: string | null;
}

export interface DevManifestServiceDeps {
  getProjectFn?: (projectId: string) => DevProjectRef | null;
  createJobFn?: ((spec: CreateJobOptions) => JobHandle | null) | null;
  createBackupFn?:
    | ((
        projectId: string,
        payload?: { reason?: DevBackupReason | string; manager?: string; label?: string }
      ) => Promise<{ success: boolean; snapshot?: DevBackupSnapshot | null; error?: string }>)
    | null;
  runManagerCliFn?: (manager: string, args: string[], opts: RunDevManagerCliOptions) => Promise<DevCliExecLikeResult>;
  onConsoleEvent?: ((event: DevConsoleEvent) => void) | null;
  randomUUIDFn?: () => string;
  nowFn?: () => number;
}

export interface DevSaveProjectScriptPayload {
  ecosystem?: DevManifestEcosystem | string;
  name?: string;
  previousName?: string;
  command?: string;
}

export interface DevDeleteProjectScriptPayload {
  ecosystem?: DevManifestEcosystem | string;
  name?: string;
}

export interface DevRunProjectScriptPayload {
  ecosystem?: DevManifestEcosystem | string;
  name?: string;
}

export interface DevRunProjectScriptOptions {
  signal?: AbortSignal | null;
  useJob?: boolean;
}

export interface DevSavePackageOverridesPayload {
  field?: DevOverrideField | string;
  entries?: readonly DevOverrideEntry[];
}

export type DevManifestToolsResponse = {
  success: boolean;
  notFound?: boolean;
  unavailable?: boolean;
  projectId?: string;
  jsManager?: DevJsPackageManager | null;
  hasPackageJson?: boolean;
  hasComposerJson?: boolean;
  scripts?: DevManifestScriptEntry[];
  quickCheckScripts?: DevManifestScriptEntry[];
  overrides?: DevPackageOverridesSnapshot | null;
  warnings?: string[];
  error?: string;
};

export type DevManifestScriptMutationResponse = {
  success: boolean;
  notFound?: boolean;
  unavailable?: boolean;
  backupId?: string | null;
  backupSnapshot?: DevBackupSnapshot | null;
  tools?: DevManifestToolsSnapshot | null;
  error?: string;
};

export type DevManifestScriptRunResponse = {
  success: boolean;
  canceled?: boolean;
  alreadyRunning?: boolean;
  notFound?: boolean;
  unavailable?: boolean;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  runId?: string;
  command?: string;
  error?: string;
};

export type DevPackageOverridesSaveResponse = {
  success: boolean;
  notFound?: boolean;
  unavailable?: boolean;
  field?: DevOverrideField;
  syncManager?: DevJsPackageManager;
  syncSuggested?: boolean;
  dryRunSupported?: boolean;
  dryRunCommand?: string;
  backupId?: string | null;
  backupSnapshot?: DevBackupSnapshot | null;
  tools?: DevManifestToolsSnapshot | null;
  error?: string;
};

export interface DevManifestService {
  configure: (options?: DevManifestServiceDeps) => void;
  devReadProjectManifestTools: (projectId: string) => Promise<DevManifestToolsResponse>;
  devSaveProjectScript: (
    projectId: string,
    payload?: DevSaveProjectScriptPayload
  ) => Promise<DevManifestScriptMutationResponse>;
  devDeleteProjectScript: (
    projectId: string,
    payload?: DevDeleteProjectScriptPayload
  ) => Promise<DevManifestScriptMutationResponse>;
  devRunProjectScript: (
    projectId: string,
    payload?: DevRunProjectScriptPayload,
    opts?: DevRunProjectScriptOptions
  ) => Promise<DevManifestScriptRunResponse>;
  devSavePackageOverrides: (
    projectId: string,
    payload?: DevSavePackageOverridesPayload
  ) => Promise<DevPackageOverridesSaveResponse>;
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface ProjectResolveSuccess {
  ok: true;
  project: DevProjectRef;
  projectId: string;
}

interface ProjectResolveFailure {
  ok: false;
  notFound?: boolean;
  unavailable?: boolean;
  error: string;
}

type ProjectResolveResult = ProjectResolveSuccess | ProjectResolveFailure;

function isProjectFailure(check: ProjectResolveResult): check is ProjectResolveFailure {
  return !check.ok;
}

function isMutationFailure(res: DevManifestMutationResult): res is { ok: false; error: string } {
  return !res.ok;
}

function isCommandFailure(res: DevScriptCommandBuildResult): res is { valid: false; error: string } {
  return !res.valid;
}

function stripBom(raw: string): string {
  return raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
}

async function pathExistsAsync(targetPath: string): Promise<boolean> {
  try {
    await fsp.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function writeTextAtomicAsync(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fsp.writeFile(tmpPath, content, 'utf-8');
    try {
      await fsp.rename(tmpPath, filePath);
    } catch {
      await fsp.copyFile(tmpPath, filePath);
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

interface DetectedRootManifests {
  jsManager: DevJsPackageManager | null;
  packageJsonPath: string | null;
  composerJsonPath: string | null;
}

async function detectRootManifests(projectPath: string): Promise<DetectedRootManifests> {
  const dirents = await fsp.readdir(projectPath, { withFileTypes: true });
  const fileNames = dirents.filter((d) => d.isFile()).map((d) => d.name);
  const byLower = new Map<string, string>();
  for (const name of fileNames) {
    const lower = name.toLowerCase();
    if (!byLower.has(lower)) {
      byLower.set(lower, name);
    }
  }

  const detected = detectProjectManagersFromFiles(fileNames);
  const nodeEco = detected.ecosystems.find((e) => e.ecosystem === 'node');
  const pkgFile = byLower.get('package.json') || null;
  const compFile = byLower.get('composer.json') || null;

  return {
    jsManager: pkgFile ? normalizeJsPackageManager(nodeEco?.manager || 'npm') : null,
    packageJsonPath: pkgFile ? path.join(projectPath, pkgFile) : null,
    composerJsonPath: compFile ? path.join(projectPath, compFile) : null,
  };
}

function normalizeEcosystem(raw: unknown): DevManifestEcosystem | null {
  const clean = String(raw || '')
    .trim()
    .toLowerCase();
  if (clean === 'node' || clean === 'npm' || clean === 'pnpm' || clean === 'yarn' || clean === 'bun') {
    return 'node';
  }
  if (clean === 'composer' || clean === 'php') {
    return 'composer';
  }
  return null;
}

/**
 * Erzeugt testbare Manifest-Werkzeuge fuer den DEV-Tab (`scripts`-Verwaltung,
 * Live-Script-Runner sowie `overrides` / `pnpm.overrides` / `resolutions`-Editor).
 */
export function createDevManifestService(deps: DevManifestServiceDeps = {}): DevManifestService {
  let getProjectFn: (projectId: string) => DevProjectRef | null =
    typeof deps.getProjectFn === 'function' ? deps.getProjectFn : getDevProject;
  let createJobFn: ((spec: CreateJobOptions) => JobHandle | null) | null =
    typeof deps.createJobFn === 'function' ? deps.createJobFn : null;
  let createBackupFn: DevManifestServiceDeps['createBackupFn'] =
    typeof deps.createBackupFn === 'function' ? deps.createBackupFn : null;
  let runManagerCliFn: (
    manager: string,
    args: string[],
    opts: RunDevManagerCliOptions
  ) => Promise<DevCliExecLikeResult> =
    typeof deps.runManagerCliFn === 'function' ? deps.runManagerCliFn : runDevManagerCli;
  let onConsoleEventFn: ((event: DevConsoleEvent) => void) | null =
    typeof deps.onConsoleEvent === 'function' ? deps.onConsoleEvent : null;
  let randomUUIDFn: () => string =
    typeof deps.randomUUIDFn === 'function' ? deps.randomUUIDFn : () => crypto.randomUUID();
  let nowFn: () => number = typeof deps.nowFn === 'function' ? deps.nowFn : () => Date.now();

  function configure(options: DevManifestServiceDeps = {}): void {
    if (typeof options.getProjectFn === 'function') getProjectFn = options.getProjectFn;
    if (typeof options.createJobFn === 'function' || options.createJobFn === null) createJobFn = options.createJobFn;
    if (typeof options.createBackupFn === 'function' || options.createBackupFn === null) {
      createBackupFn = options.createBackupFn;
    }
    if (typeof options.runManagerCliFn === 'function') runManagerCliFn = options.runManagerCliFn;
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
      // Konsolen-Listener-Fehler duerfen Manifest-Operationen nicht blockieren
    }
  }

  function resolveAvailableProject(projectId: string): ProjectResolveResult {
    const cleanId = String(projectId || '').trim();
    const project = getProjectFn(cleanId);
    if (!project) {
      return { ok: false, notFound: true, error: 'Entwicklungsprojekt nicht gefunden.' };
    }
    if (!project.isAvailable) {
      return { ok: false, unavailable: true, error: `Projektordner ist nicht erreichbar: ${project.path}` };
    }
    return { ok: true, project, projectId: cleanId };
  }

  async function readManifestSnapshotInternal(projectPath: string): Promise<DevManifestToolsSnapshot> {
    const manifests = await detectRootManifests(projectPath);
    const scripts: DevManifestScriptEntry[] = [];
    const warnings: string[] = [];
    let overrides: DevPackageOverridesSnapshot | null = null;

    if (manifests.packageJsonPath) {
      try {
        const rawPkg = await fsp.readFile(manifests.packageJsonPath, 'utf-8');
        const jsMgr = manifests.jsManager || 'npm';
        try {
          JSON.parse(stripBom(rawPkg));
          scripts.push(...parsePackageJsonScripts(rawPkg, jsMgr));
          overrides = parsePackageJsonOverrides(rawPkg, jsMgr);
        } catch {
          warnings.push('package.json konnte nicht als gueltiges JSON gelesen werden.');
        }
      } catch (err: unknown) {
        warnings.push(getErrorMessage(err, 'package.json konnte nicht gelesen werden.'));
      }
    }

    if (manifests.composerJsonPath) {
      try {
        const rawComp = await fsp.readFile(manifests.composerJsonPath, 'utf-8');
        try {
          JSON.parse(stripBom(rawComp));
          scripts.push(...parseComposerJsonScripts(rawComp));
        } catch {
          warnings.push('composer.json konnte nicht als gueltiges JSON gelesen werden.');
        }
      } catch (err: unknown) {
        warnings.push(getErrorMessage(err, 'composer.json konnte nicht gelesen werden.'));
      }
    }

    return {
      jsManager: manifests.jsManager,
      hasPackageJson: Boolean(manifests.packageJsonPath),
      hasComposerJson: Boolean(manifests.composerJsonPath),
      scripts,
      quickCheckScripts: selectQuickCheckScripts(scripts),
      overrides,
      warnings,
    };
  }

  async function createSafetyBackup(
    projectId: string,
    manager: string,
    label: string
  ): Promise<{ snapshot: DevBackupSnapshot | null; error?: string }> {
    if (!createBackupFn) {
      return { snapshot: null };
    }
    try {
      const bkRes = await createBackupFn(projectId, {
        reason: 'pre-action',
        manager,
        label,
      });
      if (bkRes?.success && bkRes.snapshot) {
        return { snapshot: bkRes.snapshot };
      }
      return { snapshot: null, error: bkRes?.error };
    } catch (err: unknown) {
      return { snapshot: null, error: getErrorMessage(err, 'Backup fehlgeschlagen.') };
    }
  }

  async function devReadProjectManifestTools(projectId: string): Promise<DevManifestToolsResponse> {
    const check = resolveAvailableProject(projectId);
    if (isProjectFailure(check)) {
      return { success: false, notFound: check.notFound, unavailable: check.unavailable, error: check.error };
    }

    try {
      const snapshot = await readManifestSnapshotInternal(check.project.path);
      return {
        success: true,
        projectId: check.projectId,
        ...snapshot,
      };
    } catch (err: unknown) {
      return {
        success: false,
        error: getErrorMessage(err, 'Manifest-Werkzeuge konnten nicht gelesen werden.'),
      };
    }
  }

  async function mutateProjectScript(
    projectId: string,
    ecosystemRaw: unknown,
    mutation:
      | { action: 'save'; name: string; previousName?: string; command: string }
      | { action: 'delete'; name: string }
  ): Promise<DevManifestScriptMutationResponse> {
    const check = resolveAvailableProject(projectId);
    if (isProjectFailure(check)) {
      return { success: false, notFound: check.notFound, unavailable: check.unavailable, error: check.error };
    }

    const ecosystem = normalizeEcosystem(ecosystemRaw);
    if (!ecosystem) {
      return { success: false, error: 'Ungueltiges Oekosystem (erlaubt: "node" oder "composer").' };
    }

    try {
      const manifests = await detectRootManifests(check.project.path);
      const targetPath = ecosystem === 'composer' ? manifests.composerJsonPath : manifests.packageJsonPath;
      const targetFileName = ecosystem === 'composer' ? 'composer.json' : 'package.json';
      if (!targetPath) {
        return { success: false, notFound: true, error: `${targetFileName} wurde im Projektordner nicht gefunden.` };
      }

      const rawText = await fsp.readFile(targetPath, 'utf-8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(stripBom(rawText));
      } catch {
        return { success: false, error: `${targetFileName} enthaelt ungueltiges JSON.` };
      }
      if (!isPlainObject(parsed)) {
        return { success: false, error: `${targetFileName} muss ein JSON-Objekt enthalten.` };
      }

      const mutated = applyScriptMutationToManifest(parsed, mutation);
      if (isMutationFailure(mutated)) {
        return { success: false, error: mutated.error };
      }

      const format = detectJsonFormat(rawText);
      const nextSerialized = formatJsonPreservingStyle(mutated.nextObject, format);
      const manager = ecosystem === 'composer' ? 'composer' : manifests.jsManager || 'npm';
      const label =
        mutation.action === 'delete'
          ? `Delete script "${mutation.name}" (${targetFileName})`
          : `Save script "${mutation.name}" (${targetFileName})`;

      const bk = await createSafetyBackup(check.projectId, manager, label);
      await writeTextAtomicAsync(targetPath, nextSerialized);

      const tools = await readManifestSnapshotInternal(check.project.path);
      return {
        success: true,
        backupId: bk.snapshot?.id ?? null,
        backupSnapshot: bk.snapshot,
        tools,
      };
    } catch (err: unknown) {
      return {
        success: false,
        error: getErrorMessage(err, 'Script konnte nicht gespeichert werden.'),
      };
    }
  }

  async function devSaveProjectScript(
    projectId: string,
    payload: DevSaveProjectScriptPayload = {}
  ): Promise<DevManifestScriptMutationResponse> {
    return mutateProjectScript(projectId, payload.ecosystem, {
      action: 'save',
      name: String(payload.name || ''),
      previousName: payload.previousName !== undefined ? String(payload.previousName) : undefined,
      command: String(payload.command || ''),
    });
  }

  async function devDeleteProjectScript(
    projectId: string,
    payload: DevDeleteProjectScriptPayload = {}
  ): Promise<DevManifestScriptMutationResponse> {
    return mutateProjectScript(projectId, payload.ecosystem, {
      action: 'delete',
      name: String(payload.name || ''),
    });
  }

  async function devRunProjectScript(
    projectId: string,
    payload: DevRunProjectScriptPayload = {},
    opts: DevRunProjectScriptOptions = {}
  ): Promise<DevManifestScriptRunResponse> {
    const check = resolveAvailableProject(projectId);
    if (isProjectFailure(check)) {
      return { success: false, notFound: check.notFound, unavailable: check.unavailable, error: check.error };
    }

    const ecosystem = normalizeEcosystem(payload.ecosystem);
    if (!ecosystem) {
      return { success: false, error: 'Ungueltiges Oekosystem (erlaubt: "node" oder "composer").' };
    }

    const snapshot = await readManifestSnapshotInternal(check.project.path);
    const availableScripts = snapshot.scripts.filter((s) => s.ecosystem === ecosystem && s.runnable).map((s) => s.name);

    const activeManager = ecosystem === 'composer' ? 'composer' : snapshot.jsManager || 'npm';
    const cmd = buildDevScriptRunCommand({
      ecosystem,
      manager: activeManager,
      scriptName: String(payload.name || ''),
      availableScripts,
    });
    if (isCommandFailure(cmd)) {
      return { success: false, error: cmd.error };
    }

    let job: JobHandle | null = null;
    if (opts.useJob !== false && createJobFn) {
      job = createJobFn({
        type: 'dev-script',
        title: `${check.project.name}: ${cmd.description}`,
        dedupeKey: `dev-action:${check.projectId}`,
        cancelable: true,
      });
      if (!job) {
        return { success: false, alreadyRunning: true, error: 'In diesem Projekt laeuft bereits eine Paket-Aktion.' };
      }
      job.update(10, `Fuehre ${cmd.description} aus...`);
    }

    const activeSignal = job ? job.signal : opts.signal || null;
    const runId = randomUUIDFn();
    const startedAt = nowFn();

    emitConsole({
      runId,
      jobId: job?.id ?? null,
      projectId: check.projectId,
      manager: cmd.manager,
      action: 'dev-script',
      phase: 'start',
      command: cmd.description,
      cwd: check.project.path,
      timestamp: startedAt,
    });

    const emitEnd = (exitCode: number | null, cancelled: boolean, text = ''): void => {
      const endedAt = nowFn();
      emitConsole({
        runId,
        jobId: job?.id ?? null,
        projectId: check.projectId,
        manager: cmd.manager,
        action: 'dev-script',
        phase: 'end',
        command: cmd.description,
        cwd: check.project.path,
        stream: text ? 'system' : undefined,
        text: text || undefined,
        exitCode,
        durationMs: Math.max(0, endedAt - startedAt),
        cancelled,
        timestamp: endedAt,
      });
    };

    try {
      if (activeSignal?.aborted) {
        emitEnd(-1, true);
        job?.finish('canceled', 'Script abgebrochen.', { autoRemoveMs: 3500 });
        return { success: false, canceled: true, runId, command: cmd.description };
      }

      let streamedStdout = false;
      let streamedStderr = false;
      const res = await runManagerCliFn(cmd.manager, cmd.args, {
        projectPath: check.project.path,
        signal: activeSignal,
        timeoutMs: SCRIPT_TIMEOUT_MS,
        onStdout: (chunk) => {
          streamedStdout = true;
          emitConsole({
            runId,
            jobId: job?.id ?? null,
            projectId: check.projectId,
            manager: cmd.manager,
            action: 'dev-script',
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
            projectId: check.projectId,
            manager: cmd.manager,
            action: 'dev-script',
            phase: 'chunk',
            stream: 'stderr',
            text: chunk,
          });
        },
      });

      if (!streamedStdout && res.stdout) {
        emitConsole({
          runId,
          jobId: job?.id ?? null,
          projectId: check.projectId,
          manager: cmd.manager,
          action: 'dev-script',
          phase: 'chunk',
          stream: 'stdout',
          text: res.stdout,
        });
      }
      if (!streamedStderr && res.stderr) {
        emitConsole({
          runId,
          jobId: job?.id ?? null,
          projectId: check.projectId,
          manager: cmd.manager,
          action: 'dev-script',
          phase: 'chunk',
          stream: 'stderr',
          text: res.stderr,
        });
      }

      if (activeSignal?.aborted || res.aborted) {
        emitEnd(res.code ?? -1, true);
        job?.finish('canceled', 'Script abgebrochen.', { autoRemoveMs: 3500 });
        return { success: false, canceled: true, exitCode: res.code, runId, command: cmd.description };
      }
      if (res.notFound) {
        const msg = res.error || `${cmd.manager} ist auf diesem PC nicht verfuegbar.`;
        emitEnd(res.code ?? -1, false, msg);
        job?.finish('error', msg, { autoRemoveMs: 6000 });
        return { success: false, notFound: true, exitCode: res.code, error: msg, runId, command: cmd.description };
      }
      if (res.code !== 0) {
        const errMsg = (
          res.stderr ||
          res.stdout ||
          res.error ||
          `${cmd.description} fehlgeschlagen (Code ${res.code})`
        ).trim();
        emitEnd(res.code, false);
        job?.finish('error', errMsg.slice(0, 180), { autoRemoveMs: 6000 });
        return {
          success: false,
          exitCode: res.code,
          stdout: res.stdout || '',
          stderr: res.stderr || '',
          error: errMsg,
          runId,
          command: cmd.description,
        };
      }

      emitEnd(0, false);
      job?.finish('done', 'Abgeschlossen', { autoRemoveMs: 3500 });
      return {
        success: true,
        exitCode: 0,
        stdout: res.stdout || '',
        stderr: res.stderr || '',
        runId,
        command: cmd.description,
      };
    } catch (err: unknown) {
      if (activeSignal?.aborted || getErrorName(err) === 'AbortError') {
        emitEnd(-1, true);
        job?.finish('canceled', 'Script abgebrochen.', { autoRemoveMs: 3500 });
        return { success: false, canceled: true, runId, command: cmd.description };
      }
      const msg = getErrorMessage(err, 'Script-Ausfuehrung fehlgeschlagen.');
      emitEnd(-1, false, msg);
      job?.finish('error', msg.slice(0, 180), { autoRemoveMs: 6000 });
      return { success: false, error: msg, runId, command: cmd.description };
    }
  }

  async function devSavePackageOverrides(
    projectId: string,
    payload: DevSavePackageOverridesPayload = {}
  ): Promise<DevPackageOverridesSaveResponse> {
    const check = resolveAvailableProject(projectId);
    if (isProjectFailure(check)) {
      return { success: false, notFound: check.notFound, unavailable: check.unavailable, error: check.error };
    }

    try {
      const manifests = await detectRootManifests(check.project.path);
      if (!manifests.packageJsonPath) {
        return { success: false, notFound: true, error: 'package.json wurde im Projektordner nicht gefunden.' };
      }

      const jsManager = manifests.jsManager || 'npm';
      const field: DevOverrideField = isValidOverrideField(payload.field)
        ? payload.field
        : jsManager === 'pnpm'
          ? 'pnpm.overrides'
          : jsManager === 'yarn'
            ? 'resolutions'
            : 'overrides';

      const rawText = await fsp.readFile(manifests.packageJsonPath, 'utf-8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(stripBom(rawText));
      } catch {
        return { success: false, error: 'package.json enthaelt ungueltiges JSON.' };
      }
      if (!isPlainObject(parsed)) {
        return { success: false, error: 'package.json muss ein JSON-Objekt enthalten.' };
      }

      const entries = Array.isArray(payload.entries) ? payload.entries : [];
      const mutated = applyOverridesMutationToPackageJson(parsed, { field, entries });
      if (isMutationFailure(mutated)) {
        return { success: false, error: mutated.error };
      }

      const format = detectJsonFormat(rawText);
      const nextSerialized = formatJsonPreservingStyle(mutated.nextObject, format);

      const bk = await createSafetyBackup(check.projectId, jsManager, `Save ${field} in package.json`);
      await writeTextAtomicAsync(manifests.packageJsonPath, nextSerialized);

      const tools = await readManifestSnapshotInternal(check.project.path);
      const dryRunPlan = buildOverridesDryRunCommand(jsManager);
      return {
        success: true,
        field,
        syncManager: jsManager,
        syncSuggested: true,
        dryRunSupported: dryRunPlan.supported,
        dryRunCommand: dryRunPlan.description,
        backupId: bk.snapshot?.id ?? null,
        backupSnapshot: bk.snapshot,
        tools,
      };
    } catch (err: unknown) {
      return {
        success: false,
        error: getErrorMessage(err, 'Overrides konnten nicht gespeichert werden.'),
      };
    }
  }

  return {
    configure,
    devReadProjectManifestTools,
    devSaveProjectScript,
    devDeleteProjectScript,
    devRunProjectScript,
    devSavePackageOverrides,
  };
}

const defaultManifestService = createDevManifestService();

export const configureDevManifestService = (options?: DevManifestServiceDeps): void =>
  defaultManifestService.configure(options);
export const devReadProjectManifestTools = (projectId: string): Promise<DevManifestToolsResponse> =>
  defaultManifestService.devReadProjectManifestTools(projectId);
export const devSaveProjectScript = (
  projectId: string,
  payload?: DevSaveProjectScriptPayload
): Promise<DevManifestScriptMutationResponse> => defaultManifestService.devSaveProjectScript(projectId, payload);
export const devDeleteProjectScript = (
  projectId: string,
  payload?: DevDeleteProjectScriptPayload
): Promise<DevManifestScriptMutationResponse> => defaultManifestService.devDeleteProjectScript(projectId, payload);
export const devRunProjectScript = (
  projectId: string,
  payload?: DevRunProjectScriptPayload,
  opts?: DevRunProjectScriptOptions
): Promise<DevManifestScriptRunResponse> => defaultManifestService.devRunProjectScript(projectId, payload, opts);
export const devSavePackageOverrides = (
  projectId: string,
  payload?: DevSavePackageOverridesPayload
): Promise<DevPackageOverridesSaveResponse> => defaultManifestService.devSavePackageOverrides(projectId, payload);
