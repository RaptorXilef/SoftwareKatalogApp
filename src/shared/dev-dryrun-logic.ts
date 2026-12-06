/**
 * Reine Dry-Run-Vorschau-, Abhaengigkeits-Auswirkungs- & Staging-Logik fuer den DEV-Tab
 * (0 Node-/Electron-Imports, strict TS).
 */

import { stripAnsiCodes } from './dev-console-logic.ts';
import { isValidDevPackageName, isValidDevVersionSpec } from './dev-projects-logic.ts';

export type DevSemverTier = 'patch' | 'minor' | 'major';
export type DevDryRunRiskLevel = 'low' | 'medium' | 'high';
type DevDryRunMode = 'native-dry-run' | 'static-estimate';
export type DevDryRunTransitiveAction = 'added' | 'updated' | 'removed' | 'downgraded';

export interface DevStagedUpdateItem {
  manager: string;
  name: string;
  currentVersion: string;
  targetVersion: string;
  semverTier: DevSemverTier;
  isDev: boolean;
  scope?: string;
  allowMajor?: boolean;
  exactTarget?: boolean;
}

export interface DevDryRunAuditHint {
  manager: string;
  packageName: string;
  severity: string;
  title: string;
  cve?: string;
}

interface DevDryRunDirectChange {
  name: string;
  fromVersion: string;
  toVersion: string;
  semverTier: DevSemverTier;
  isDev: boolean;
  matchedInOutput: boolean;
}

interface DevDryRunTransitiveChange {
  name: string;
  action: DevDryRunTransitiveAction;
  fromVersion: string;
  toVersion: string;
}

interface DevDryRunConflict {
  code: string;
  severity: 'error' | 'warn';
  message: string;
  excerpt: string;
}

interface DevDryRunCounters {
  added: number;
  updated: number;
  removed: number;
  downgraded: number;
}

export interface DevDryRunCommandPlan {
  manager: string;
  mode: DevDryRunMode;
  steps: string[][];
  description: string;
  limitationNoteKey: string;
  limitationNote: string;
}

export interface DevDryRunManagerReport {
  manager: string;
  mode: DevDryRunMode;
  command: string;
  limitationNoteKey: string;
  limitationNote: string;
  riskLevel: DevDryRunRiskLevel;
  riskReasonKeys: string[];
  directChanges: DevDryRunDirectChange[];
  transitiveChanges: DevDryRunTransitiveChange[];
  conflicts: DevDryRunConflict[];
  auditWarnings: DevDryRunAuditHint[];
  counters: DevDryRunCounters;
  exitCode: number | null;
  rawOutput: string;
  error?: string;
}

export interface DevDryRunPreviewResult {
  success: boolean;
  projectId?: string;
  canceled?: boolean;
  alreadyRunning?: boolean;
  notFound?: boolean;
  unavailable?: boolean;
  reports: DevDryRunManagerReport[];
  overallRiskLevel: DevDryRunRiskLevel;
  totalDirect: number;
  totalTransitive: number;
  totalConflicts: number;
  error?: string;
}

export interface ParseDryRunOptions {
  exitCode?: number | null;
  command?: string;
  mode?: DevDryRunMode;
  limitationNoteKey?: string;
  limitationNote?: string;
  auditHints?: readonly DevDryRunAuditHint[];
}

function cleanVer(raw: unknown): string {
  return String(raw || '')
    .trim()
    .replace(/^v(?=\d)/i, '')
    .trim();
}

function parseNumericTriple(version: string): [number, number, number] | null {
  const clean = cleanVer(version);
  const match = clean.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)];
}

/**
 * Bestimmt die SemVer-Stufe (`patch` | `minor` | `major`) aus zwei Versionsnummern.
 */
export function inferSemverTier(fromVersion: unknown, toVersion: unknown, fallbackMajor = false): DevSemverTier {
  const from = parseNumericTriple(String(fromVersion || ''));
  const to = parseNumericTriple(String(toVersion || ''));
  if (from && to) {
    if (to[0] !== from[0]) return 'major';
    if (to[1] !== from[1]) return 'minor';
    return 'patch';
  }
  return fallbackMajor ? 'major' : 'minor';
}

/**
 * Normalisiert und validiert eine Liste vorgemerkter Updates (dedupliziert pro manager:name).
 */
export function normalizeStagedUpdates(items: readonly Partial<DevStagedUpdateItem>[] = []): DevStagedUpdateItem[] {
  const out: DevStagedUpdateItem[] = [];
  const byKey = new Map<string, number>();

  for (const raw of Array.isArray(items) ? items : []) {
    const manager = String(raw?.manager || '')
      .trim()
      .toLowerCase();
    const name = String(raw?.name || '').trim();
    if (!manager || !name || !isValidDevPackageName(manager, name)) continue;

    const currentVersion = cleanVer(raw?.currentVersion);
    const targetVersion = cleanVer(raw?.targetVersion);
    if (targetVersion && !isValidDevVersionSpec(targetVersion)) continue;

    const rawTier = String(raw?.semverTier || '')
      .trim()
      .toLowerCase();
    const semverTier: DevSemverTier =
      rawTier === 'patch' || rawTier === 'minor' || rawTier === 'major'
        ? rawTier
        : inferSemverTier(currentVersion, targetVersion, Boolean(raw?.allowMajor));
    const isDev = Boolean(raw?.isDev || String(raw?.scope || '').toLowerCase() === 'dev');
    const allowMajor = Boolean(raw?.allowMajor || semverTier === 'major');
    const exactTarget = Boolean(raw?.exactTarget);

    const normalized: DevStagedUpdateItem = {
      manager,
      name,
      currentVersion,
      targetVersion,
      semverTier,
      isDev,
      scope: isDev ? 'dev' : String(raw?.scope || 'prod').toLowerCase(),
      allowMajor,
      exactTarget,
    };

    const key = `${manager}:${name.toLowerCase()}`;
    const existingIdx = byKey.get(key);
    if (existingIdx !== undefined) {
      out[existingIdx] = normalized;
    } else {
      byKey.set(key, out.length);
      out.push(normalized);
    }
  }

  return out;
}

/**
 * Gruppiert vorgemerkte Updates sauber nach Paketmanager (stabile Einfuege-Reihenfolge).
 */
export function groupStagedUpdatesByManager(
  items: readonly Partial<DevStagedUpdateItem>[] = []
): Map<string, DevStagedUpdateItem[]> {
  const normalized = normalizeStagedUpdates(items);
  const grouped = new Map<string, DevStagedUpdateItem[]>();
  for (const item of normalized) {
    let list = grouped.get(item.manager);
    if (!list) {
      list = [];
      grouped.set(item.manager, list);
    }
    list.push(item);
  }
  return grouped;
}

function buildNpmSpec(item: DevStagedUpdateItem): string {
  return item.targetVersion ? `${item.name}@${item.targetVersion}` : `${item.name}@latest`;
}

function buildComposerSpec(item: DevStagedUpdateItem): string {
  if (!item.targetVersion) return `${item.name}:*`;
  if (item.exactTarget) return `${item.name}:${item.targetVersion}`;
  return `${item.name}:^${item.targetVersion}`;
}

function buildPythonSpec(item: DevStagedUpdateItem): string {
  return item.targetVersion ? `${item.name}==${item.targetVersion}` : item.name;
}

/**
 * Baut den sicheren, nicht-schreibenden Dry-Run-Plan fuer einen Paketmanager.
 * Manager ohne zuverlaessiges natives Dry-Run liefern `mode: 'static-estimate'` mit ehrlichem Hinweis.
 */
export function buildDevDryRunPlan(manager: string, items: readonly DevStagedUpdateItem[]): DevDryRunCommandPlan {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();
  const list = normalizeStagedUpdates(items).filter((i) => i.manager === mgr);

  if (list.length === 0) {
    return {
      manager: mgr,
      mode: 'static-estimate',
      steps: [],
      description: '',
      limitationNoteKey: '',
      limitationNote: '',
    };
  }

  switch (mgr) {
    case 'npm': {
      const specs = list.map(buildNpmSpec);
      const args = ['install', ...specs, '--dry-run', '--json'];
      return {
        manager: 'npm',
        mode: 'native-dry-run',
        steps: [args],
        description: `npm ${args.join(' ')}`,
        limitationNoteKey: '',
        limitationNote: '',
      };
    }

    case 'composer': {
      const hasMajorOrExact = list.some((i) => i.allowMajor || i.exactTarget || i.semverTier === 'major');
      if (!hasMajorOrExact) {
        const args = ['update', ...list.map((i) => i.name), '--with-all-dependencies', '--dry-run', '--no-interaction'];
        return {
          manager: 'composer',
          mode: 'native-dry-run',
          steps: [args],
          description: `composer ${args.join(' ')}`,
          limitationNoteKey: '',
          limitationNote: '',
        };
      }

      // Bei Major-/Zielversions-Wechseln nutzt Composer `require ... --dry-run`, ohne composer.json/lock zu schreiben.
      const prodSpecs = list.filter((i) => !i.isDev).map(buildComposerSpec);
      const devSpecs = list.filter((i) => i.isDev).map(buildComposerSpec);
      const steps: string[][] = [];
      if (prodSpecs.length > 0) {
        steps.push(['require', ...prodSpecs, '--with-all-dependencies', '--dry-run', '--no-interaction']);
      }
      if (devSpecs.length > 0) {
        steps.push(['require', '--dev', ...devSpecs, '--with-all-dependencies', '--dry-run', '--no-interaction']);
      }
      const isMixedScope = prodSpecs.length > 0 && devSpecs.length > 0;
      return {
        manager: 'composer',
        mode: 'native-dry-run',
        steps,
        description: steps.map((s) => `composer ${s.join(' ')}`).join(' && '),
        limitationNoteKey: isMixedScope ? 'dev.dryrun.composerMixedScopeNote' : 'dev.dryrun.composerMajorNote',
        limitationNote: isMixedScope
          ? 'Composer simulates prod and dev major constraint changes in separate dry-run checks without touching composer.json.'
          : 'Composer simulates target version constraints via require --dry-run without modifying composer.json or composer.lock.',
      };
    }

    case 'pnpm': {
      const hasMajorOrExact = list.some((i) => i.allowMajor || i.exactTarget || i.semverTier === 'major');
      const specs = list.map(buildNpmSpec);
      const args = hasMajorOrExact ? ['add', ...specs, '--dry-run'] : ['up', ...specs, '--dry-run'];
      return {
        manager: 'pnpm',
        mode: 'native-dry-run',
        steps: [args],
        description: `pnpm ${args.join(' ')}`,
        limitationNoteKey: '',
        limitationNote: '',
      };
    }

    case 'pip': {
      const specs = list.map(buildPythonSpec);
      const args = ['install', '--upgrade', '--dry-run', ...specs];
      return {
        manager: 'pip',
        mode: 'native-dry-run',
        steps: [args],
        description: `pip ${args.join(' ')}`,
        limitationNoteKey: '',
        limitationNote: '',
      };
    }

    case 'uv': {
      const hasMajorOrExact = list.some((i) => i.allowMajor || i.exactTarget || i.semverTier === 'major');
      if (!hasMajorOrExact) {
        const upgradeArgs = list.flatMap((i) => ['--upgrade-package', i.name]);
        const args = ['sync', '--dry-run', ...upgradeArgs];
        return {
          manager: 'uv',
          mode: 'native-dry-run',
          steps: [args],
          description: `uv ${args.join(' ')}`,
          limitationNoteKey: '',
          limitationNote: '',
        };
      }
      return {
        manager: 'uv',
        mode: 'static-estimate',
        steps: [],
        description: '',
        limitationNoteKey: 'dev.dryrun.staticEstimateNote',
        limitationNote:
          'This manager does not support a non-mutating dry-run for explicit/major version constraint jumps. Showing static impact estimate.',
      };
    }

    case 'cargo': {
      const hasMajorOrExact = list.some((i) => i.allowMajor || i.exactTarget || i.semverTier === 'major');
      if (!hasMajorOrExact) {
        const pkgArgs = list.flatMap((i) => ['-p', i.name]);
        const args = ['update', '--dry-run', ...pkgArgs];
        return {
          manager: 'cargo',
          mode: 'native-dry-run',
          steps: [args],
          description: `cargo ${args.join(' ')}`,
          limitationNoteKey: '',
          limitationNote: '',
        };
      }
      return {
        manager: 'cargo',
        mode: 'static-estimate',
        steps: [],
        description: '',
        limitationNoteKey: 'dev.dryrun.staticEstimateNote',
        limitationNote:
          'Cargo dry-run only simulates compatible Cargo.lock updates; major Cargo.toml bumps are estimated statically.',
      };
    }

    default:
      return {
        manager: mgr,
        mode: 'static-estimate',
        steps: [],
        description: '',
        limitationNoteKey: 'dev.dryrun.staticEstimateNote',
        limitationNote: `${mgr} does not provide a non-mutating dependency solver dry-run. Showing static version and risk estimate.`,
      };
  }
}

/**
 * Baut gebuendelte, konsistente Apply-Schritte je Paketmanager, damit Manifest, Lockfile und
 * `node_modules/`/`vendor/` in einem konsistenten Lauf aktualisiert werden.
 */
export function buildDevStagedApplySteps(manager: string, items: readonly DevStagedUpdateItem[]): string[][] {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();
  const list = normalizeStagedUpdates(items).filter((i) => i.manager === mgr);
  if (list.length === 0) return [];

  const compatItems = list.filter((i) => !i.allowMajor && !i.exactTarget && i.semverTier !== 'major');
  const explicitItems = list.filter((i) => i.allowMajor || i.exactTarget || i.semverTier === 'major');

  const steps: string[][] = [];

  switch (mgr) {
    case 'npm': {
      if (compatItems.length > 0 && explicitItems.length === 0) {
        const allHaveTargets = compatItems.every((i) => Boolean(i.targetVersion));
        if (allHaveTargets) {
          const prodSpecs = compatItems.filter((i) => !i.isDev).map(buildNpmSpec);
          const devSpecs = compatItems.filter((i) => i.isDev).map(buildNpmSpec);
          if (prodSpecs.length > 0) steps.push(['install', ...prodSpecs]);
          if (devSpecs.length > 0) steps.push(['install', '-D', ...devSpecs]);
        } else {
          steps.push(['update', ...compatItems.map((i) => i.name)]);
        }
        return steps;
      }
      const prodSpecs = list.filter((i) => !i.isDev).map(buildNpmSpec);
      const devSpecs = list.filter((i) => i.isDev).map(buildNpmSpec);
      if (prodSpecs.length > 0) steps.push(['install', ...prodSpecs]);
      if (devSpecs.length > 0) steps.push(['install', '-D', ...devSpecs]);
      return steps;
    }

    case 'pnpm': {
      const prodSpecs = list.filter((i) => !i.isDev).map(buildNpmSpec);
      const devSpecs = list.filter((i) => i.isDev).map(buildNpmSpec);
      if (prodSpecs.length > 0) steps.push(['add', ...prodSpecs]);
      if (devSpecs.length > 0) steps.push(['add', '-D', ...devSpecs]);
      return steps;
    }

    case 'yarn': {
      const prodSpecs = list.filter((i) => !i.isDev).map(buildNpmSpec);
      const devSpecs = list.filter((i) => i.isDev).map(buildNpmSpec);
      if (prodSpecs.length > 0) steps.push(['add', ...prodSpecs]);
      if (devSpecs.length > 0) steps.push(['add', '-D', ...devSpecs]);
      return steps;
    }

    case 'bun': {
      const prodSpecs = list.filter((i) => !i.isDev).map(buildNpmSpec);
      const devSpecs = list.filter((i) => i.isDev).map(buildNpmSpec);
      if (prodSpecs.length > 0) steps.push(['add', ...prodSpecs]);
      if (devSpecs.length > 0) steps.push(['add', '-d', ...devSpecs]);
      return steps;
    }

    case 'composer': {
      if (compatItems.length > 0) {
        steps.push(['update', ...compatItems.map((i) => i.name), '--with-all-dependencies']);
      }
      if (explicitItems.length > 0) {
        const prodSpecs = explicitItems.filter((i) => !i.isDev).map(buildComposerSpec);
        const devSpecs = explicitItems.filter((i) => i.isDev).map(buildComposerSpec);
        if (prodSpecs.length > 0) {
          steps.push(['require', ...prodSpecs, '--with-all-dependencies']);
        }
        if (devSpecs.length > 0) {
          steps.push(['require', '--dev', ...devSpecs, '--with-all-dependencies']);
        }
      }
      return steps;
    }

    case 'uv': {
      if (compatItems.length > 0) {
        steps.push(['sync', ...compatItems.flatMap((i) => ['--upgrade-package', i.name])]);
      }
      if (explicitItems.length > 0) {
        const prodList = explicitItems.filter((i) => !i.isDev);
        const devList = explicitItems.filter((i) => i.isDev);
        if (prodList.length > 0) {
          steps.push([
            'add',
            ...prodList.map((i) => (i.targetVersion ? `${i.name}>=${i.targetVersion}` : i.name)),
            ...prodList.flatMap((i) => ['--upgrade-package', i.name]),
          ]);
        }
        if (devList.length > 0) {
          steps.push([
            'add',
            '--dev',
            ...devList.map((i) => (i.targetVersion ? `${i.name}>=${i.targetVersion}` : i.name)),
            ...devList.flatMap((i) => ['--upgrade-package', i.name]),
          ]);
        }
      }
      return steps;
    }

    case 'pip':
      return [['install', '--upgrade', ...list.map(buildPythonSpec)]];

    case 'cargo': {
      if (compatItems.length > 0) {
        steps.push(['update', ...compatItems.flatMap((i) => ['-p', i.name])]);
      }
      if (explicitItems.length > 0) {
        const prodSpecs = explicitItems
          .filter((i) => !i.isDev)
          .map((i) => (i.targetVersion ? `${i.name}@${i.targetVersion}` : i.name));
        const devSpecs = explicitItems
          .filter((i) => i.isDev)
          .map((i) => (i.targetVersion ? `${i.name}@${i.targetVersion}` : i.name));
        if (prodSpecs.length > 0) steps.push(['add', ...prodSpecs]);
        if (devSpecs.length > 0) steps.push(['add', '--dev', ...devSpecs]);
      }
      return steps;
    }

    case 'dotnet':
      for (const item of list) {
        steps.push(['add', 'package', item.name, ...(item.targetVersion ? ['--version', item.targetVersion] : [])]);
      }
      return steps;

    case 'vcpkg':
      return [['x-update-baseline']];

    default:
      return [];
  }
}

function tryExtractJsonObject(rawText: string): Record<string, unknown> | null {
  const cleaned = stripAnsiCodes(rawText).trim();
  if (!cleaned) return null;
  try {
    const parsed: unknown = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const first = cleaned.indexOf('{');
    const last = cleaned.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try {
        const parsed: unknown = JSON.parse(cleaned.slice(first, last + 1));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

function collectCommonConflicts(text: string): DevDryRunConflict[] {
  const conflicts: DevDryRunConflict[] = [];
  const seen = new Set<string>();
  const lines = text.split('\n');

  const pushUnique = (code: string, severity: 'error' | 'warn', message: string, excerpt: string): void => {
    const key = `${code}:${excerpt.slice(0, 80)}`;
    if (seen.has(key)) return;
    seen.add(key);
    conflicts.push({ code, severity, message, excerpt: excerpt.trim().slice(0, 240) });
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (
      /\bERESOLVE\b|unable to resolve dependency tree|conflicting peer dependency|could not resolve dependency|ERR_PNPM_PEER_DEP_ISSUES/i.test(
        line
      )
    ) {
      pushUnique('peer-conflict', 'error', 'Peer dependency conflict detected', line);
    } else if (/requires php\s+|your php version\s*\([^)]+\)\s*does not satisfy|requires ext-[a-z0-9_-]+/i.test(line)) {
      pushUnique('php-platform-conflict', 'error', 'PHP platform requirement conflict', line);
    } else if (/your requirements could not be resolved to an installable set/i.test(line)) {
      pushUnique('composer-conflict', 'error', 'Composer dependency resolution failed', line);
    } else if (/^\s*-\s*Problem\s+\d+/i.test(rawLine) || /^Problem\s+\d+/i.test(line)) {
      pushUnique('composer-problem', 'error', 'Dependency constraint conflict', line);
    } else if (/ResolutionImpossible|No solution found|unsatisfiable|incompatible/i.test(line)) {
      pushUnique('resolver-conflict', 'error', 'Dependency resolver conflict', line);
    } else if (/\bE404\b|404 Not Found|is not in this registry|could not find package/i.test(line)) {
      pushUnique('package-not-found', 'error', 'Target package or version not found in registry', line);
    } else if (
      /\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT)\b|cURL error \d+|network request failed/i.test(line)
    ) {
      pushUnique('network-error', 'error', 'Network error while resolving packages', line);
    }
  }

  return conflicts;
}

/**
 * Berechnet das Risiko-Level (`low` | `medium` | `high`) und die konkreten Gruende.
 */
function computeDevDryRunRisk(params: {
  directChanges: readonly DevDryRunDirectChange[];
  transitiveChanges: readonly DevDryRunTransitiveChange[];
  conflicts: readonly DevDryRunConflict[];
  auditWarnings: readonly DevDryRunAuditHint[];
  mode: DevDryRunMode;
  exitCode?: number | null;
}): { riskLevel: DevDryRunRiskLevel; riskReasonKeys: string[] } {
  const { directChanges, transitiveChanges, conflicts, auditWarnings, mode, exitCode = 0 } = params;
  const reasons: string[] = [];
  let level: DevDryRunRiskLevel = 'low';

  const elevate = (next: DevDryRunRiskLevel, reasonKey: string): void => {
    if (!reasons.includes(reasonKey)) reasons.push(reasonKey);
    if (next === 'high') level = 'high';
    else if (next === 'medium' && level === 'low') level = 'medium';
  };

  if (conflicts.length > 0 || (exitCode !== null && exitCode !== 0)) {
    elevate('high', 'dev.dryrun.reasonConflicts');
  }
  if (directChanges.some((c) => c.semverTier === 'major')) {
    elevate('high', 'dev.dryrun.reasonMajorJump');
  }
  if (transitiveChanges.some((c) => c.action === 'removed' || c.action === 'downgraded')) {
    elevate('high', 'dev.dryrun.reasonRemovals');
  }
  if (
    auditWarnings.some((w) => {
      const sev = String(w.severity || '').toLowerCase();
      return sev === 'critical' || sev === 'high';
    })
  ) {
    elevate('high', 'dev.dryrun.reasonHighAudit');
  }

  if (directChanges.some((c) => c.semverTier === 'minor')) {
    elevate('medium', 'dev.dryrun.reasonMinorUpdate');
  }
  if (transitiveChanges.some((c) => c.action === 'added' || c.action === 'updated')) {
    elevate('medium', 'dev.dryrun.reasonTransitiveChanges');
  }
  if (auditWarnings.length > 0 && !reasons.includes('dev.dryrun.reasonHighAudit')) {
    elevate('medium', 'dev.dryrun.reasonAuditHint');
  }
  if (mode === 'static-estimate') {
    elevate('medium', 'dev.dryrun.reasonStaticEstimate');
  }

  if (reasons.length === 0) {
    reasons.push('dev.dryrun.reasonSafePatch');
  }

  return { riskLevel: level, riskReasonKeys: reasons };
}

function filterRelevantAuditWarnings(
  manager: string,
  directNames: ReadonlySet<string>,
  transitiveNames: ReadonlySet<string>,
  auditHints: readonly DevDryRunAuditHint[] = []
): DevDryRunAuditHint[] {
  const mgr = manager.toLowerCase();
  const out: DevDryRunAuditHint[] = [];
  const seen = new Set<string>();
  for (const hint of Array.isArray(auditHints) ? auditHints : []) {
    if (String(hint.manager || '').toLowerCase() !== mgr) continue;
    const pkgLow = String(hint.packageName || '')
      .trim()
      .toLowerCase();
    if (!pkgLow || (!directNames.has(pkgLow) && !transitiveNames.has(pkgLow))) continue;
    const key = `${pkgLow}:${hint.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hint);
  }
  return out;
}

function dedupeTransitiveChanges(changes: readonly DevDryRunTransitiveChange[]): DevDryRunTransitiveChange[] {
  const map = new Map<string, DevDryRunTransitiveChange>();
  for (const ch of changes) {
    const key = `${ch.name.toLowerCase()}:${ch.action}`;
    if (!map.has(key)) {
      map.set(key, ch);
    }
  }
  return [...map.values()];
}

function buildDirectChangesBase(items: readonly DevStagedUpdateItem[]): DevDryRunDirectChange[] {
  return items.map((item) => ({
    name: item.name,
    fromVersion: item.currentVersion,
    toVersion: item.targetVersion,
    semverTier: item.semverTier,
    isDev: item.isDev,
    matchedInOutput: false,
  }));
}

/**
 * Parst `npm install ... --dry-run --json` (inkl. Fallback auf Text-Parser bei unvollstaendigem JSON).
 */
export function parseNpmDryRunOutput(
  stdout: string,
  stderr: string,
  stagedItems: readonly DevStagedUpdateItem[],
  opts: ParseDryRunOptions = {}
): DevDryRunManagerReport {
  const cleanStdout = stripAnsiCodes(stdout || '');
  const cleanStderr = stripAnsiCodes(stderr || '');
  const combinedRaw = [cleanStdout, cleanStderr].filter(Boolean).join('\n').trim();
  const directChanges = buildDirectChangesBase(stagedItems);
  const directByLower = new Map<string, DevDryRunDirectChange>(directChanges.map((d) => [d.name.toLowerCase(), d]));
  const transitiveChanges: DevDryRunTransitiveChange[] = [];
  const conflicts: DevDryRunConflict[] = collectCommonConflicts(combinedRaw);
  const counters: DevDryRunCounters = { added: 0, updated: 0, removed: 0, downgraded: 0 };

  const recordPackageChange = (
    rawName: string,
    action: DevDryRunTransitiveAction,
    fromVersion: string,
    toVersion: string
  ): void => {
    const name = String(rawName || '').trim();
    if (!name) return;
    const direct = directByLower.get(name.toLowerCase());
    if (direct) {
      direct.matchedInOutput = true;
      if (fromVersion && !direct.fromVersion) direct.fromVersion = cleanVer(fromVersion);
      if (toVersion) {
        direct.toVersion = cleanVer(toVersion);
        direct.semverTier = inferSemverTier(direct.fromVersion, direct.toVersion, direct.semverTier === 'major');
      }
      return;
    }
    transitiveChanges.push({
      name,
      action,
      fromVersion: cleanVer(fromVersion),
      toVersion: cleanVer(toVersion),
    });
  };

  const jsonObj = tryExtractJsonObject(cleanStdout) || tryExtractJsonObject(cleanStderr);
  if (jsonObj) {
    if (typeof jsonObj.added === 'number') counters.added = Math.max(counters.added, jsonObj.added);
    if (typeof jsonObj.changed === 'number') counters.updated = Math.max(counters.updated, jsonObj.changed);
    if (typeof jsonObj.removed === 'number') counters.removed = Math.max(counters.removed, jsonObj.removed);

    const handleArray = (arr: unknown, action: DevDryRunTransitiveAction): void => {
      if (!Array.isArray(arr)) return;
      for (const entry of arr) {
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as Record<string, unknown>;
        const name = String(rec.name || rec.pkg || '').trim();
        if (!name) continue;
        const fromV = String(rec.from || rec.oldVersion || rec.previous || '').trim();
        const toV = String(rec.to || rec.version || rec.newVersion || '').trim();
        recordPackageChange(name, action, fromV, toV);
      }
    };

    handleArray(jsonObj.add, 'added');
    handleArray(jsonObj.addedPackages, 'added');
    handleArray(jsonObj.change, 'updated');
    handleArray(jsonObj.changedPackages, 'updated');
    handleArray(jsonObj.remove, 'removed');
    handleArray(jsonObj.removedPackages, 'removed');

    if (jsonObj.error && typeof jsonObj.error === 'object') {
      const errRec = jsonObj.error as Record<string, unknown>;
      const code = String(errRec.code || 'NPM_ERROR').trim();
      const summary = String(errRec.summary || errRec.message || '').trim();
      const detail = String(errRec.detail || '').trim();
      if (summary || detail) {
        const already = conflicts.some((c) => c.excerpt.includes(summary.slice(0, 40)));
        if (!already) {
          conflicts.push({
            code: code.toLowerCase(),
            severity: 'error',
            message: summary || `npm dry-run error (${code})`,
            excerpt: (detail || summary).slice(0, 240),
          });
        }
      }
    }
  }

  // Text-Fallback fuer Zeilen wie "add foo 1.2.3", "change bar 1.0.0 -> 1.1.0", "remove baz 2.0.0"
  for (const rawLine of combinedRaw.split('\n')) {
    const line = rawLine.trim();
    const changeMatch = line.match(
      /^(?:change|changed|update|updated)\s+(@?[^\s]+)\s+([^\s]+)\s*(?:->|=>)\s*([^\s]+)/i
    );
    if (changeMatch) {
      recordPackageChange(changeMatch[1], 'updated', changeMatch[2], changeMatch[3]);
      continue;
    }
    const addMatch = line.match(/^(?:add|added)\s+(@?[a-zA-Z0-9._/-]+)\s+(?:v?(\d[^\s]*))$/i);
    if (addMatch && !/^\d+$/.test(addMatch[1])) {
      recordPackageChange(addMatch[1], 'added', '', addMatch[2]);
      continue;
    }
    const removeMatch = line.match(/^(?:remove|removed)\s+(@?[a-zA-Z0-9._/-]+)(?:\s+v?(\d[^\s]*))?$/i);
    if (removeMatch && !/^\d+$/.test(removeMatch[1])) {
      recordPackageChange(removeMatch[1], 'removed', removeMatch[2] || '', '');
    }
  }

  // Summary-Text-Fallback: "added 5 packages, removed 1 package, and changed 2 packages"
  const addedNum = combinedRaw.match(/\badded\s+(\d+)\s+packages?\b/i);
  const changedNum = combinedRaw.match(/\bchanged\s+(\d+)\s+packages?\b/i);
  const removedNum = combinedRaw.match(/\bremoved\s+(\d+)\s+packages?\b/i);
  if (addedNum) counters.added = Math.max(counters.added, Number.parseInt(addedNum[1], 10) || 0);
  if (changedNum) counters.updated = Math.max(counters.updated, Number.parseInt(changedNum[1], 10) || 0);
  if (removedNum) counters.removed = Math.max(counters.removed, Number.parseInt(removedNum[1], 10) || 0);

  const dedupedTransitive = dedupeTransitiveChanges(transitiveChanges);
  counters.added = Math.max(counters.added, dedupedTransitive.filter((c) => c.action === 'added').length);
  counters.updated = Math.max(counters.updated, dedupedTransitive.filter((c) => c.action === 'updated').length);
  counters.removed = Math.max(counters.removed, dedupedTransitive.filter((c) => c.action === 'removed').length);
  counters.downgraded = Math.max(
    counters.downgraded,
    dedupedTransitive.filter((c) => c.action === 'downgraded').length
  );

  const directNames = new Set(directChanges.map((d) => d.name.toLowerCase()));
  const transitiveNames = new Set(dedupedTransitive.map((t) => t.name.toLowerCase()));
  const auditWarnings = filterRelevantAuditWarnings('npm', directNames, transitiveNames, opts.auditHints);

  const mode = opts.mode || 'native-dry-run';
  const exitCode = opts.exitCode ?? 0;
  const { riskLevel, riskReasonKeys } = computeDevDryRunRisk({
    directChanges,
    transitiveChanges: dedupedTransitive,
    conflicts,
    auditWarnings,
    mode,
    exitCode,
  });

  return {
    manager: 'npm',
    mode,
    command: opts.command || '',
    limitationNoteKey: opts.limitationNoteKey || '',
    limitationNote: opts.limitationNote || '',
    riskLevel,
    riskReasonKeys,
    directChanges,
    transitiveChanges: dedupedTransitive,
    conflicts,
    auditWarnings,
    counters,
    exitCode,
    rawOutput: combinedRaw,
  };
}

/**
 * Parst `composer update ... --dry-run` und `composer require ... --dry-run` Ausgaben.
 */
export function parseComposerDryRunOutput(
  stdout: string,
  stderr: string,
  stagedItems: readonly DevStagedUpdateItem[],
  opts: ParseDryRunOptions = {}
): DevDryRunManagerReport {
  const cleanStdout = stripAnsiCodes(stdout || '');
  const cleanStderr = stripAnsiCodes(stderr || '');
  const combinedRaw = [cleanStdout, cleanStderr].filter(Boolean).join('\n').trim();
  const directChanges = buildDirectChangesBase(stagedItems);
  const directByLower = new Map<string, DevDryRunDirectChange>(directChanges.map((d) => [d.name.toLowerCase(), d]));
  const transitiveChanges: DevDryRunTransitiveChange[] = [];
  const conflicts = collectCommonConflicts(combinedRaw);
  const counters: DevDryRunCounters = { added: 0, updated: 0, removed: 0, downgraded: 0 };

  const recordOp = (
    pkgName: string,
    action: DevDryRunTransitiveAction,
    fromVersion: string,
    toVersion: string
  ): void => {
    const cleanName = pkgName.trim();
    if (!cleanName) return;
    const direct = directByLower.get(cleanName.toLowerCase());
    if (direct) {
      direct.matchedInOutput = true;
      if (fromVersion && !direct.fromVersion) direct.fromVersion = cleanVer(fromVersion);
      if (toVersion) {
        direct.toVersion = cleanVer(toVersion);
        direct.semverTier = inferSemverTier(direct.fromVersion, direct.toVersion, direct.semverTier === 'major');
      }
      return;
    }
    transitiveChanges.push({
      name: cleanName,
      action,
      fromVersion: cleanVer(fromVersion),
      toVersion: cleanVer(toVersion),
    });
  };

  for (const rawLine of combinedRaw.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;

    // "- Upgrading monolog/monolog (3.7.0 => 3.8.1)" / "- Downgrading ..."
    const upgMatch = line.match(
      /^-\s*(Upgrading|Downgrading)\s+([a-z0-9_.-]+\/[a-z0-9_.-]+)\s+\(([^)]+?)\s*(?:=>|->)\s*([^)]+?)\)/i
    );
    if (upgMatch) {
      const action: DevDryRunTransitiveAction = upgMatch[1].toLowerCase() === 'downgrading' ? 'downgraded' : 'updated';
      recordOp(upgMatch[2], action, upgMatch[3], upgMatch[4]);
      continue;
    }

    // "- Locking psr/clock (1.0.0)" / "- Installing psr/clock (1.0.0)"
    const addMatch = line.match(/^-\s*(?:Locking|Installing)\s+([a-z0-9_.-]+\/[a-z0-9_.-]+)\s+\(([^)]+)\)/i);
    if (addMatch) {
      recordOp(addMatch[1], 'added', '', addMatch[2]);
      continue;
    }

    // "- Removing legacy/pkg (1.2.0)"
    const remMatch = line.match(/^-\s*Removing\s+([a-z0-9_.-]+\/[a-z0-9_.-]+)(?:\s+\(([^)]+)\))?/i);
    if (remMatch) {
      recordOp(remMatch[1], 'removed', remMatch[2] || '', '');
    }
  }

  const opsMatch = combinedRaw.match(
    /Package operations:\s*(\d+)\s+installs?,\s*(\d+)\s+updates?,\s*(\d+)\s+removals?/i
  );
  if (opsMatch) {
    counters.added = Math.max(counters.added, Number.parseInt(opsMatch[1], 10) || 0);
    counters.updated = Math.max(counters.updated, Number.parseInt(opsMatch[2], 10) || 0);
    counters.removed = Math.max(counters.removed, Number.parseInt(opsMatch[3], 10) || 0);
  }

  const dedupedTransitive = dedupeTransitiveChanges(transitiveChanges);
  counters.added = Math.max(counters.added, dedupedTransitive.filter((c) => c.action === 'added').length);
  counters.updated = Math.max(counters.updated, dedupedTransitive.filter((c) => c.action === 'updated').length);
  counters.removed = Math.max(counters.removed, dedupedTransitive.filter((c) => c.action === 'removed').length);
  counters.downgraded = Math.max(
    counters.downgraded,
    dedupedTransitive.filter((c) => c.action === 'downgraded').length
  );

  const directNames = new Set(directChanges.map((d) => d.name.toLowerCase()));
  const transitiveNames = new Set(dedupedTransitive.map((t) => t.name.toLowerCase()));
  const auditWarnings = filterRelevantAuditWarnings('composer', directNames, transitiveNames, opts.auditHints);

  const mode = opts.mode || 'native-dry-run';
  const exitCode = opts.exitCode ?? 0;
  const { riskLevel, riskReasonKeys } = computeDevDryRunRisk({
    directChanges,
    transitiveChanges: dedupedTransitive,
    conflicts,
    auditWarnings,
    mode,
    exitCode,
  });

  return {
    manager: 'composer',
    mode,
    command: opts.command || '',
    limitationNoteKey: opts.limitationNoteKey || '',
    limitationNote: opts.limitationNote || '',
    riskLevel,
    riskReasonKeys,
    directChanges,
    transitiveChanges: dedupedTransitive,
    conflicts,
    auditWarnings,
    counters,
    exitCode,
    rawOutput: combinedRaw,
  };
}

/**
 * Parst generische Dry-Run-Ausgaben fuer pnpm, pip, uv und cargo (oder erzeugt einen ehrlichen statischen Bericht).
 */
export function parseGenericDryRunOutput(
  manager: string,
  stdout: string,
  stderr: string,
  stagedItems: readonly DevStagedUpdateItem[],
  opts: ParseDryRunOptions = {}
): DevDryRunManagerReport {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();
  if (mgr === 'npm' && opts.mode !== 'static-estimate') {
    return parseNpmDryRunOutput(stdout, stderr, stagedItems, opts);
  }
  if (mgr === 'composer' && opts.mode !== 'static-estimate') {
    return parseComposerDryRunOutput(stdout, stderr, stagedItems, opts);
  }

  const cleanStdout = stripAnsiCodes(stdout || '');
  const cleanStderr = stripAnsiCodes(stderr || '');
  const combinedRaw = [cleanStdout, cleanStderr].filter(Boolean).join('\n').trim();
  const directChanges = buildDirectChangesBase(stagedItems);
  const directByLower = new Map<string, DevDryRunDirectChange>(directChanges.map((d) => [d.name.toLowerCase(), d]));
  const transitiveChanges: DevDryRunTransitiveChange[] = [];
  const conflicts = opts.mode === 'static-estimate' ? [] : collectCommonConflicts(combinedRaw);
  const counters: DevDryRunCounters = { added: 0, updated: 0, removed: 0, downgraded: 0 };

  const recordOp = (
    pkgName: string,
    action: DevDryRunTransitiveAction,
    fromVersion: string,
    toVersion: string
  ): void => {
    const cleanName = pkgName.trim();
    if (!cleanName) return;
    const direct = directByLower.get(cleanName.toLowerCase());
    if (direct) {
      direct.matchedInOutput = true;
      if (fromVersion && !direct.fromVersion) direct.fromVersion = cleanVer(fromVersion);
      if (toVersion) {
        direct.toVersion = cleanVer(toVersion);
        direct.semverTier = inferSemverTier(direct.fromVersion, direct.toVersion, direct.semverTier === 'major');
      }
      return;
    }
    transitiveChanges.push({
      name: cleanName,
      action,
      fromVersion: cleanVer(fromVersion),
      toVersion: cleanVer(toVersion),
    });
  };

  if (opts.mode !== 'static-estimate') {
    for (const rawLine of combinedRaw.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;

      // Cargo: "Updating serde v1.0.200 -> v1.0.210" / "Adding ..." / "Removing ..." / "Downgrading ..."
      const cargoUpd = line.match(/^(Updating|Downgrading)\s+([A-Za-z0-9._-]+)\s+v?([^\s]+)\s*->\s*v?([^\s]+)/i);
      if (cargoUpd) {
        const action: DevDryRunTransitiveAction =
          cargoUpd[1].toLowerCase() === 'downgrading' ? 'downgraded' : 'updated';
        recordOp(cargoUpd[2], action, cargoUpd[3], cargoUpd[4]);
        continue;
      }
      const cargoAdd = line.match(/^Adding\s+([A-Za-z0-9._-]+)\s+v?([^\s]+)/i);
      if (cargoAdd) {
        recordOp(cargoAdd[1], 'added', '', cargoAdd[2]);
        continue;
      }
      const cargoRem = line.match(/^Removing\s+([A-Za-z0-9._-]+)\s+v?([^\s]+)/i);
      if (cargoRem) {
        recordOp(cargoRem[1], 'removed', cargoRem[2], '');
        continue;
      }

      // uv: "~ pkg==1.0.0 -> 1.2.0", "+ pkg==1.2.3", "- pkg==1.0.0", "Updated pkg v1.0 -> v1.2"
      const uvTilde = line.match(/^~\s+([A-Za-z0-9._-]+)==([^\s]+)\s*->\s*([^\s]+)/);
      if (uvTilde) {
        recordOp(uvTilde[1], 'updated', uvTilde[2], uvTilde[3]);
        continue;
      }
      const uvPlus = line.match(/^\+\s+(@?[A-Za-z0-9._/-]+)(?:==|\s+)v?(\d[^\s]*)/);
      if (uvPlus) {
        recordOp(uvPlus[1], 'added', '', uvPlus[2]);
        continue;
      }
      const uvMinus = line.match(/^-\s+(@?[A-Za-z0-9._/-]+)(?:==|\s+)v?(\d[^\s]*)/);
      if (uvMinus) {
        recordOp(uvMinus[1], 'removed', uvMinus[2], '');
        continue;
      }

      // pip: "Would install fastapi-0.115.4 starlette-0.41.2"
      const pipWould = line.match(/^Would install\s+(.+)$/i);
      if (pipWould) {
        const tokens = pipWould[1].trim().split(/\s+/);
        for (const tok of tokens) {
          const splitIdx = tok.lastIndexOf('-');
          if (splitIdx > 0) {
            recordOp(tok.slice(0, splitIdx), 'updated', '', tok.slice(splitIdx + 1));
          }
        }
        continue;
      }

      // pnpm: "pkg 1.0.0 -> 1.2.0"
      const pnpmArrow = line.match(/^(@?[A-Za-z0-9._/-]+)\s+(\d[^\s]*)\s*->\s*(\d[^\s]*)$/);
      if (pnpmArrow) {
        recordOp(pnpmArrow[1], 'updated', pnpmArrow[2], pnpmArrow[3]);
      }
    }
  }

  const dedupedTransitive = dedupeTransitiveChanges(transitiveChanges);
  counters.added = dedupedTransitive.filter((c) => c.action === 'added').length;
  counters.updated = dedupedTransitive.filter((c) => c.action === 'updated').length;
  counters.removed = dedupedTransitive.filter((c) => c.action === 'removed').length;
  counters.downgraded = dedupedTransitive.filter((c) => c.action === 'downgraded').length;

  const directNames = new Set(directChanges.map((d) => d.name.toLowerCase()));
  const transitiveNames = new Set(dedupedTransitive.map((t) => t.name.toLowerCase()));
  const auditWarnings = filterRelevantAuditWarnings(mgr, directNames, transitiveNames, opts.auditHints);

  const mode = opts.mode || 'static-estimate';
  const exitCode = mode === 'static-estimate' ? 0 : (opts.exitCode ?? 0);
  const { riskLevel, riskReasonKeys } = computeDevDryRunRisk({
    directChanges,
    transitiveChanges: dedupedTransitive,
    conflicts,
    auditWarnings,
    mode,
    exitCode,
  });

  return {
    manager: mgr,
    mode,
    command: opts.command || '',
    limitationNoteKey: opts.limitationNoteKey || '',
    limitationNote: opts.limitationNote || '',
    riskLevel,
    riskReasonKeys,
    directChanges,
    transitiveChanges: dedupedTransitive,
    conflicts,
    auditWarnings,
    counters,
    exitCode,
    rawOutput: combinedRaw,
  };
}

/**
 * Aggregiert mehrere Manager-Berichte zu einem Gesamtergebnis fuer das Vorschau-Modal.
 */
export function summarizeDevDryRunReports(
  projectId: string,
  reports: readonly DevDryRunManagerReport[]
): DevDryRunPreviewResult {
  let overallRiskLevel: DevDryRunRiskLevel = 'low';
  let totalDirect = 0;
  let totalTransitive = 0;
  let totalConflicts = 0;

  for (const r of reports) {
    totalDirect += r.directChanges.length;
    totalTransitive += r.transitiveChanges.length;
    totalConflicts += r.conflicts.length;
    if (r.riskLevel === 'high') overallRiskLevel = 'high';
    else if (r.riskLevel === 'medium' && overallRiskLevel === 'low') overallRiskLevel = 'medium';
  }

  return {
    success: true,
    projectId,
    reports: [...reports],
    overallRiskLevel,
    totalDirect,
    totalTransitive,
    totalConflicts,
  };
}
