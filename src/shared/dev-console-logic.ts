/**
 * Reine Logik fuer die DEV-Live-Konsole (0 Node-/Electron-Imports, strict TS).
 * Bereinigt ANSI-Steuerzeichen, begrenzt Ringpuffer (Zeilen & Bytes) und parst
 * bekannte Fehler-, Konflikt- und Erfolgs-Muster aus CLI-Ausgaben.
 */

import { parseComposerAuditJson, parseNpmAuditJson } from './dev-bundles-logic.ts';

const DEV_CONSOLE_MAX_LINES = 2000;
const DEV_CONSOLE_MAX_BYTES = 512 * 1024;
const DEV_CONSOLE_MAX_HISTORY = 15;

type DevConsolePhase = 'start' | 'chunk' | 'end';
type DevConsoleStream = 'stdout' | 'stderr' | 'system';
type DevConsoleRunStatus = 'running' | 'success' | 'error' | 'canceled';

export interface DevConsoleEvent {
  runId: string;
  jobId?: string | null;
  projectId: string;
  manager: string;
  action?: string;
  phase: DevConsolePhase;
  command?: string;
  cwd?: string;
  stream?: DevConsoleStream;
  text?: string;
  exitCode?: number | null;
  durationMs?: number;
  cancelled?: boolean;
  timestamp?: number;
}

type DevConsoleIssueCode =
  | 'peer-conflict'
  | 'php-platform-conflict'
  | 'package-not-found'
  | 'network-error'
  | 'lockfile-error'
  | 'file-lock-permission'
  | 'cli-not-found'
  | 'timeout'
  | 'audit-vulnerabilities'
  | 'generic-error';

interface DevConsoleDetectedIssue {
  code: DevConsoleIssueCode;
  severity: 'error' | 'warn';
  titleKey: string;
  hintKey: string;
  excerpt: string;
}

interface DevConsoleCounters {
  added: number;
  updated: number;
  removed: number;
  vulnerabilities: number;
  critical: number;
  high: number;
  moderate: number;
  low: number;
}

interface DevConsoleLine {
  stream: DevConsoleStream;
  text: string;
  timestamp: number;
}

interface DevConsoleParsedSummary {
  status: DevConsoleRunStatus;
  issues: DevConsoleDetectedIssue[];
  counters: DevConsoleCounters;
  vendorSyncedHint: boolean;
  nodeModulesSyncedHint: boolean;
  headlineKey: string;
}

export interface DevConsoleRun {
  runId: string;
  jobId: string | null;
  projectId: string;
  manager: string;
  action: string;
  command: string;
  cwd: string;
  status: DevConsoleRunStatus;
  startedAt: number;
  endedAt: number | null;
  durationMs: number;
  exitCode: number | null;
  cancelled: boolean;
  lines: DevConsoleLine[];
  totalBytes: number;
  truncatedLines: number;
  rawCarryStdout: string;
  rawCarryStderr: string;
  summary: DevConsoleParsedSummary;
}

interface DevConsoleBufferLimits {
  maxLines?: number;
  maxBytes?: number;
}

interface ApplyDevConsoleEventOptions extends DevConsoleBufferLimits {
  maxHistory?: number;
}

// ANSI CSI, OSC, and 2-byte ESC sequences without control-char lint issues
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const ANSI_OSC_RE = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, 'g');
const ANSI_CSI_RE = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, 'g');
const ANSI_SINGLE_RE = new RegExp(`${ESC}[@-Z\\\\-_]`, 'g');

function measureUtf8Bytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Entfernt ANSI-Steuerzeichen und normalisiert Zeilenumbrueche, waehrend die Zeilenstruktur erhalten bleibt.
 */
export function stripAnsiCodes(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  let text = String(raw);
  if (!text) return '';

  text = text.replace(/^\uFEFF/, '');
  text = text.replace(ANSI_OSC_RE, '');
  text = text.replace(ANSI_CSI_RE, '');
  text = text.replace(ANSI_SINGLE_RE, '');
  text = text.replace(/\r\n/g, '\n');

  // Fortschritts-Ueberschreibungen via \r innerhalb einer Zeile auf das letzte sichtbare Segment reduzieren
  if (text.includes('\r')) {
    text = text
      .split('\n')
      .map((line) => {
        if (!line.includes('\r')) return line;
        const segments = line.split('\r');
        for (let i = segments.length - 1; i >= 0; i--) {
          if (segments[i].length > 0) return segments[i];
        }
        return '';
      })
      .join('\n');
  }

  // Sonstige unsichtbare Steuerzeichen (ausser \n und \t) entfernen
  let cleaned = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x0a || code === 0x09 || (code >= 0x20 && code !== 0x7f)) {
      cleaned += text[i];
    }
  }
  return cleaned;
}

function createEmptyCounters(): DevConsoleCounters {
  return {
    added: 0,
    updated: 0,
    removed: 0,
    vulnerabilities: 0,
    critical: 0,
    high: 0,
    moderate: 0,
    low: 0,
  };
}

interface IssueRule {
  code: DevConsoleIssueCode;
  severity: 'error' | 'warn';
  titleKey: string;
  hintKey: string;
  pattern: RegExp;
  stderrOnly?: boolean;
  packageManagerOnly?: boolean;
}

const IGNORABLE_DIAGNOSTIC_LINE_RE =
  /^\s*(?:[✔✓▶ℹ•]|PASS\b|SKIP\b|TODO\b|ok(?:\s+\d+|\s+-\s|\s*$)|#\s*(?:tests|pass|fail|cancelled|skipped|todo|suites|subtest|duration_ms)\b)/;

const SCRIPT_FAILURE_LINE_RE =
  /^\s*(?:[✖✗×]|FAIL\b|ERROR\b|ERR!|npm\s+(?:ERR!|error)\b|AssertionError\b|TypeError\b|ReferenceError\b|SyntaxError\b|Error:|TS\d{4}:)/i;

const ISSUE_RULES: readonly IssueRule[] = [
  {
    code: 'peer-conflict',
    severity: 'error',
    titleKey: 'dev.console.issuePeerConflictTitle',
    hintKey: 'dev.console.issuePeerConflictHint',
    packageManagerOnly: true,
    pattern:
      /(?:npm\s+(?:ERR!|error)\s+(?:code\s+)?ERESOLVE\b|\bERESOLVE\s+(?:unable to resolve|could not resolve|overriding peer dependency)\b|\bERR_PNPM_PEER_DEP_ISSUES\b|(?:^|\s)(?:unable to resolve dependency tree|conflicting peer dependency|could not resolve dependency)\b)/i,
  },
  {
    code: 'php-platform-conflict',
    severity: 'error',
    titleKey: 'dev.console.issuePhpConflictTitle',
    hintKey: 'dev.console.issuePhpConflictHint',
    packageManagerOnly: true,
    pattern:
      /requires php\s+(?:>=?|<=?|\^|~|\d)[^\n]+|your php version\s*\([^)]+\)\s*does not satisfy|requires ext-[a-z0-9_-]+\s+\S|your requirements could not be resolved to an installable set/i,
  },
  {
    code: 'package-not-found',
    severity: 'error',
    titleKey: 'dev.console.issueNotFoundTitle',
    hintKey: 'dev.console.issueNotFoundHint',
    packageManagerOnly: true,
    pattern:
      /(?:npm\s+(?:ERR!|error)\s+(?:code\s+)?E404\b|\bERR_PNPM_FETCH_404\b|404 Not Found\s*-\s*(?:GET|PUT|POST)|is not in this registry|could not find package\b|no matching distribution found\b)/i,
  },
  {
    code: 'network-error',
    severity: 'error',
    titleKey: 'dev.console.issueNetworkTitle',
    hintKey: 'dev.console.issueNetworkHint',
    packageManagerOnly: true,
    pattern:
      /(?:(?:Error:|npm\s+(?:ERR!|error)\s+(?:code\s+)?|errno\s+-?\d+[^\n]*|request to [^\n]+ failed[^\n]*)\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN)\b|getaddrinfo\s+(?:ENOTFOUND|EAI_AGAIN)|network request failed|cURL error \d+|could not resolve host)/i,
  },
  {
    code: 'lockfile-error',
    severity: 'error',
    titleKey: 'dev.console.issueLockfileTitle',
    hintKey: 'dev.console.issueLockfileHint',
    packageManagerOnly: true,
    pattern:
      /composer\.lock is not up to date|\bERR_PNPM_OUTDATED_LOCKFILE\b|npm\s+(?:ERR!|error)\s+(?:code\s+)?EINTEGRITY\b|integrity checksum failed|cannot install with "?frozen-lockfile"?|your lockfile needs to be updated|lockfile.*(?:out of date|corrupt|mismatch)/i,
  },
  {
    code: 'file-lock-permission',
    severity: 'error',
    titleKey: 'dev.console.issueFileLockTitle',
    hintKey: 'dev.console.issueFileLockHint',
    pattern:
      /(?:(?:Error:|npm\s+(?:ERR!|error)\s+(?:code\s+)?|syscall\s+(?:open|unlink|rename|mkdir|rmdir|lstat|stat)\b|errno\s+-?\d+)[^\n]*\b(?:EPERM|EACCES|EBUSY)\b|\b(?:EPERM|EACCES|EBUSY):\s*(?:operation not permitted|permission denied|resource busy or locked)|(?:^|\s)(?:access is denied|zugriff verweigert|permission denied|being used by another process|failed to open stream)\b)/i,
  },
  {
    code: 'cli-not-found',
    severity: 'error',
    titleKey: 'dev.console.issueCliMissingTitle',
    hintKey: 'dev.console.issueCliMissingHint',
    pattern:
      /\bspawn\s+\S+\s+ENOENT\b|ist auf diesem PC nicht verfuegbar|not recognized as an internal or external command|wird nicht als interner oder externer Befehl|command not found\b|executable not found\b|\bENOENT\b[^\n]*(?:spawn|not found in PATH)/i,
  },
  {
    code: 'timeout',
    severity: 'error',
    titleKey: 'dev.console.issueTimeoutTitle',
    hintKey: 'dev.console.issueTimeoutHint',
    pattern:
      /(?:(?:Error:|npm\s+(?:ERR!|error)\s+(?:code\s+)?)ETIMEDOUT\b|zeitueberschreitung|zeitüberschreitung|command timed out|operation timed out|request timed out)/i,
  },
];

function isIgnorableDiagnosticLine(line: DevConsoleLine): boolean {
  const trimmed = line.text.trim();
  if (!trimmed) return true;
  return IGNORABLE_DIAGNOSTIC_LINE_RE.test(trimmed);
}

function findMatchingDiagnosticLine(lines: readonly DevConsoleLine[], rule: IssueRule): string {
  for (const line of lines) {
    if (rule.stderrOnly && line.stream !== 'stderr') continue;
    if (rule.pattern.test(line.text)) {
      return line.text.trim().slice(0, 220);
    }
  }
  return '';
}

function pickGenericErrorExcerpt(lines: readonly DevConsoleLine[], exitCode: number | null): string {
  const firstExplicitFailure = lines.find((l) => !isIgnorableDiagnosticLine(l) && SCRIPT_FAILURE_LINE_RE.test(l.text));
  if (firstExplicitFailure) {
    return firstExplicitFailure.text.trim().slice(0, 220);
  }
  const lastStderr = [...lines].reverse().find((l) => l.stream === 'stderr' && !isIgnorableDiagnosticLine(l));
  if (lastStderr) {
    return lastStderr.text.trim().slice(0, 220);
  }
  const lastMeaningful = [...lines].reverse().find((l) => !isIgnorableDiagnosticLine(l));
  if (lastMeaningful) {
    return lastMeaningful.text.trim().slice(0, 220);
  }
  return `Exit code ${exitCode ?? -1}`;
}

function parsePackageCounters(manager: string, fullText: string): DevConsoleCounters {
  const counters = createEmptyCounters();
  const mgr = String(manager || '').toLowerCase();

  // npm: "added 12 packages, removed 3 packages, and changed 5 packages"
  const npmAdded = fullText.match(/\badded\s+(\d+)\s+packages?\b/i);
  const npmChanged = fullText.match(/\bchanged\s+(\d+)\s+packages?\b/i);
  const npmRemoved = fullText.match(/\bremoved\s+(\d+)\s+packages?\b/i);
  if (npmAdded) counters.added = Math.max(counters.added, Number.parseInt(npmAdded[1], 10) || 0);
  if (npmChanged) counters.updated = Math.max(counters.updated, Number.parseInt(npmChanged[1], 10) || 0);
  if (npmRemoved) counters.removed = Math.max(counters.removed, Number.parseInt(npmRemoved[1], 10) || 0);

  // pnpm: "Packages: +10 -2"
  const pnpmMatch = fullText.match(/Packages:\s*(?:\+(\d+))?\s*(?:-(\d+))?/i);
  if (pnpmMatch) {
    if (pnpmMatch[1]) counters.added = Math.max(counters.added, Number.parseInt(pnpmMatch[1], 10) || 0);
    if (pnpmMatch[2]) counters.removed = Math.max(counters.removed, Number.parseInt(pnpmMatch[2], 10) || 0);
  }

  // bun / generic: "4 packages installed"
  const bunInst = fullText.match(/\b(\d+)\s+packages?\s+installed\b/i);
  if (bunInst) {
    counters.added = Math.max(counters.added, Number.parseInt(bunInst[1], 10) || 0);
  }

  // Composer summary: "Package operations: 2 installs, 3 updates, 1 removal"
  const compOps = fullText.match(/Package operations:\s*(\d+)\s+installs?,\s*(\d+)\s+updates?,\s*(\d+)\s+removals?/i);
  if (compOps) {
    counters.added = Math.max(counters.added, Number.parseInt(compOps[1], 10) || 0);
    counters.updated = Math.max(counters.updated, Number.parseInt(compOps[2], 10) || 0);
    counters.removed = Math.max(counters.removed, Number.parseInt(compOps[3], 10) || 0);
  }

  // Composer per-package operation lines
  const compInstallLines = fullText.match(/^\s*-\s*Installing\s+[^\n]+$/gim);
  const compUpgradeLines = fullText.match(/^\s*-\s*(?:Upgrading|Downgrading)\s+[^\n]+$/gim);
  const compRemoveLines = fullText.match(/^\s*-\s*Removing\s+[^\n]+$/gim);
  if (compInstallLines) counters.added = Math.max(counters.added, compInstallLines.length);
  if (compUpgradeLines) counters.updated = Math.max(counters.updated, compUpgradeLines.length);
  if (compRemoveLines) counters.removed = Math.max(counters.removed, compRemoveLines.length);

  // Audit JSON (npm / pnpm / yarn / composer)
  if (mgr === 'composer' && fullText.includes('{')) {
    const audit = parseComposerAuditJson(fullText);
    if (audit.valid) {
      counters.vulnerabilities = audit.counts.total;
      counters.critical = audit.counts.critical;
      counters.high = audit.counts.high;
      counters.moderate = audit.counts.moderate;
      counters.low = audit.counts.low;
    }
  } else if ((mgr === 'npm' || mgr === 'pnpm' || mgr === 'yarn') && fullText.includes('{')) {
    const audit = parseNpmAuditJson(fullText, { manager: mgr });
    if (audit.valid) {
      counters.vulnerabilities = audit.counts.total;
      counters.critical = audit.counts.critical;
      counters.high = audit.counts.high;
      counters.moderate = audit.counts.moderate;
      counters.low = audit.counts.low;
    }
  }

  // Text fallback for audit vulnerability counts (e.g., "found 4 vulnerabilities (1 high, 3 moderate)")
  if (counters.vulnerabilities === 0) {
    const foundVuln = fullText.match(/found\s+(\d+)\s+(?:security\s+)?vulnerabilit(?:y|ies)/i);
    if (foundVuln) {
      counters.vulnerabilities = Number.parseInt(foundVuln[1], 10) || 0;
    }
    const crit = fullText.match(/(\d+)\s+critical\b/i);
    const high = fullText.match(/(\d+)\s+high\b/i);
    const mod = fullText.match(/(\d+)\s+(?:moderate|medium)\b/i);
    const low = fullText.match(/(\d+)\s+low\b/i);
    if (crit) counters.critical = Number.parseInt(crit[1], 10) || 0;
    if (high) counters.high = Number.parseInt(high[1], 10) || 0;
    if (mod) counters.moderate = Number.parseInt(mod[1], 10) || 0;
    if (low) counters.low = Number.parseInt(low[1], 10) || 0;
  }

  return counters;
}

/**
 * Parst Status, Fehler-/Konflikt-Ursachen und Paketzaehler fuer die aufbereitete Konsolen-Ansicht.
 */
export function parseConsoleOutputSummary(params: {
  manager: string;
  action?: string;
  lines: readonly DevConsoleLine[];
  status: DevConsoleRunStatus;
  exitCode?: number | null;
  cancelled?: boolean;
}): DevConsoleParsedSummary {
  const { manager, action = '', lines, status, exitCode = null, cancelled = false } = params;
  const mgr = String(manager || '').toLowerCase();
  const isAuditAction = action === 'dev-audit' || action === 'audit';
  const isScriptAction = action === 'dev-script';
  const diagnosticLines = lines.filter((line) => !isIgnorableDiagnosticLine(line));
  const fullText = diagnosticLines.map((l) => l.text).join('\n');
  const counters = isScriptAction ? createEmptyCounters() : parsePackageCounters(mgr, fullText);
  const issues: DevConsoleDetectedIssue[] = [];
  const seenCodes = new Set<DevConsoleIssueCode>();

  // Fatal-Fehlerdiagnosen nur bei echtem Fehlschlag (niemals bei exitCode === 0, Abbruch oder laufendem Stream)
  const isFailedRun = !cancelled && status === 'error' && exitCode !== 0;
  if (isFailedRun) {
    for (const rule of ISSUE_RULES) {
      if (isScriptAction && rule.packageManagerOnly) continue;
      if (seenCodes.has(rule.code)) continue;
      const excerpt = findMatchingDiagnosticLine(diagnosticLines, rule);
      if (excerpt) {
        seenCodes.add(rule.code);
        issues.push({
          code: rule.code,
          severity: rule.severity,
          titleKey: rule.titleKey,
          hintKey: rule.hintKey,
          excerpt,
        });
      }
    }
  }

  if (!isScriptAction && counters.vulnerabilities > 0 && !seenCodes.has('audit-vulnerabilities')) {
    seenCodes.add('audit-vulnerabilities');
    issues.push({
      code: 'audit-vulnerabilities',
      severity: counters.critical > 0 || counters.high > 0 ? 'error' : 'warn',
      titleKey: 'dev.console.issueAuditVulnsTitle',
      hintKey: 'dev.console.issueAuditVulnsHint',
      excerpt: `${counters.vulnerabilities} (${counters.critical} critical, ${counters.high} high, ${counters.moderate} moderate, ${counters.low} low)`,
    });
  }

  if (isFailedRun && issues.length === 0 && !isAuditAction) {
    issues.push({
      code: 'generic-error',
      severity: 'error',
      titleKey: 'dev.console.issueGenericTitle',
      hintKey: 'dev.console.issueGenericHint',
      excerpt: pickGenericErrorExcerpt(lines, exitCode),
    });
  }

  const vendorSyncedHint =
    !isScriptAction &&
    mgr === 'composer' &&
    status === 'success' &&
    (/-\s*(?:Installing|Upgrading|Downgrading|Removing)\s+|Generating (?:optimized )?autoload files|Nothing to install, update or remove|vendor\/ synced/i.test(
      fullText
    ) ||
      counters.added > 0 ||
      counters.updated > 0 ||
      counters.removed > 0);

  const nodeModulesSyncedHint =
    !isScriptAction &&
    (mgr === 'npm' || mgr === 'pnpm' || mgr === 'yarn' || mgr === 'bun') &&
    status === 'success' &&
    (/\b(?:added|changed|removed)\s+\d+\s+packages?\b|\bup to date\b|Done in \d|packages? installed|node_modules\/ synced/i.test(
      fullText
    ) ||
      counters.added > 0 ||
      counters.updated > 0 ||
      counters.removed > 0);

  let headlineKey = 'dev.console.statusRunning';
  if (cancelled || status === 'canceled') {
    headlineKey = 'dev.console.statusCanceled';
  } else if (status === 'error') {
    headlineKey = 'dev.console.statusError';
  } else if (status === 'success') {
    headlineKey = 'dev.console.statusSuccess';
  }

  return {
    status: cancelled ? 'canceled' : status,
    issues,
    counters,
    vendorSyncedHint,
    nodeModulesSyncedHint,
    headlineKey,
  };
}

function enforceRingBuffer(run: DevConsoleRun, { maxLines, maxBytes }: DevConsoleBufferLimits): void {
  const lineLimit = Math.max(1, maxLines ?? DEV_CONSOLE_MAX_LINES);
  const byteLimit = Math.max(1024, maxBytes ?? DEV_CONSOLE_MAX_BYTES);

  while (run.lines.length > lineLimit || (run.totalBytes > byteLimit && run.lines.length > 1)) {
    const removed = run.lines.shift();
    if (!removed) break;
    run.totalBytes = Math.max(0, run.totalBytes - measureUtf8Bytes(removed.text) - 1);
    run.truncatedLines += 1;
  }
}

function pushLineToRun(
  run: DevConsoleRun,
  stream: DevConsoleStream,
  text: string,
  timestamp: number,
  limits: DevConsoleBufferLimits
): void {
  run.lines.push({ stream, text, timestamp });
  run.totalBytes += measureUtf8Bytes(text) + 1;
  enforceRingBuffer(run, limits);
}

/**
 * Haengt einen eingehenden Live-Chunk an einen Lauf an (ANSI-bereinigt, Ringpuffer-begrenzt).
 */
function appendDevConsoleChunk(
  run: DevConsoleRun,
  stream: DevConsoleStream,
  rawText: string,
  timestamp: number = Date.now(),
  limits: DevConsoleBufferLimits = {}
): DevConsoleRun {
  const cleaned = stripAnsiCodes(rawText);
  if (!cleaned) return run;

  if (stream === 'system') {
    const sysLines = cleaned.split('\n');
    for (const line of sysLines) {
      if (line.length > 0) {
        pushLineToRun(run, 'system', line, timestamp, limits);
      }
    }
    return run;
  }

  const prevCarry = stream === 'stderr' ? run.rawCarryStderr : run.rawCarryStdout;
  const combined = `${prevCarry}${cleaned}`;
  const parts = combined.split('\n');
  const nextCarry = parts.pop() ?? '';

  if (stream === 'stderr') {
    run.rawCarryStderr = nextCarry;
  } else {
    run.rawCarryStdout = nextCarry;
  }

  for (const line of parts) {
    pushLineToRun(run, stream, line, timestamp, limits);
  }

  return run;
}

function flushPendingCarries(run: DevConsoleRun, timestamp: number, limits: DevConsoleBufferLimits): void {
  if (run.rawCarryStdout.length > 0) {
    pushLineToRun(run, 'stdout', run.rawCarryStdout, timestamp, limits);
    run.rawCarryStdout = '';
  }
  if (run.rawCarryStderr.length > 0) {
    pushLineToRun(run, 'stderr', run.rawCarryStderr, timestamp, limits);
    run.rawCarryStderr = '';
  }
}

/**
 * Wendet ein eingehendes `DevConsoleEvent` (`start` | `chunk` | `end`) auf die Lauf-Historie an.
 */
export function applyDevConsoleEvent(
  runs: readonly DevConsoleRun[],
  event: DevConsoleEvent,
  options: ApplyDevConsoleEventOptions = {}
): DevConsoleRun[] {
  const maxHistory = Math.max(1, options.maxHistory ?? DEV_CONSOLE_MAX_HISTORY);
  const limits: DevConsoleBufferLimits = {
    maxLines: options.maxLines ?? DEV_CONSOLE_MAX_LINES,
    maxBytes: options.maxBytes ?? DEV_CONSOLE_MAX_BYTES,
  };
  const now = typeof event.timestamp === 'number' && Number.isFinite(event.timestamp) ? event.timestamp : Date.now();
  const nextRuns = [...runs];
  const idx = nextRuns.findIndex((r) => r.runId === event.runId);

  if (event.phase === 'start') {
    const newRun: DevConsoleRun = {
      runId: event.runId,
      jobId: event.jobId ?? null,
      projectId: event.projectId,
      manager: event.manager,
      action: event.action || '',
      command: event.command || '',
      cwd: event.cwd || '',
      status: 'running',
      startedAt: now,
      endedAt: null,
      durationMs: 0,
      exitCode: null,
      cancelled: false,
      lines: [],
      totalBytes: 0,
      truncatedLines: 0,
      rawCarryStdout: '',
      rawCarryStderr: '',
      summary: parseConsoleOutputSummary({
        manager: event.manager,
        action: event.action,
        lines: [],
        status: 'running',
      }),
    };
    if (idx !== -1) {
      nextRuns[idx] = newRun;
    } else {
      nextRuns.unshift(newRun);
    }
    return nextRuns.slice(0, maxHistory);
  }

  let target: DevConsoleRun;
  if (idx === -1) {
    target = {
      runId: event.runId,
      jobId: event.jobId ?? null,
      projectId: event.projectId,
      manager: event.manager,
      action: event.action || '',
      command: event.command || '',
      cwd: event.cwd || '',
      status: 'running',
      startedAt: now,
      endedAt: null,
      durationMs: 0,
      exitCode: null,
      cancelled: false,
      lines: [],
      totalBytes: 0,
      truncatedLines: 0,
      rawCarryStdout: '',
      rawCarryStderr: '',
      summary: parseConsoleOutputSummary({
        manager: event.manager,
        action: event.action,
        lines: [],
        status: 'running',
      }),
    };
    nextRuns.unshift(target);
  } else {
    target = nextRuns[idx];
  }

  if (event.phase === 'chunk') {
    if (event.text) {
      appendDevConsoleChunk(target, event.stream || 'stdout', event.text, now, limits);
    }
    target.summary = parseConsoleOutputSummary({
      manager: target.manager,
      action: target.action,
      lines: target.lines,
      status: target.status,
      exitCode: target.exitCode,
      cancelled: target.cancelled,
    });
    return nextRuns.slice(0, maxHistory);
  }

  if (event.phase === 'end') {
    if (event.text) {
      appendDevConsoleChunk(target, event.stream || 'system', event.text, now, limits);
    }
    flushPendingCarries(target, now, limits);
    const cancelled = Boolean(event.cancelled);
    const exitCode = event.exitCode ?? (cancelled ? -1 : 0);
    const isAudit = target.action === 'dev-audit' || target.action === 'audit';
    const isSuccess = !cancelled && (exitCode === 0 || (isAudit && exitCode === 1));
    target.cancelled = cancelled;
    target.exitCode = exitCode;
    target.endedAt = now;
    target.durationMs =
      typeof event.durationMs === 'number' && Number.isFinite(event.durationMs)
        ? Math.max(0, Math.round(event.durationMs))
        : Math.max(0, now - target.startedAt);
    target.status = cancelled ? 'canceled' : isSuccess ? 'success' : 'error';
    target.summary = parseConsoleOutputSummary({
      manager: target.manager,
      action: target.action,
      lines: target.lines,
      status: target.status,
      exitCode: target.exitCode,
      cancelled: target.cancelled,
    });
  }

  return nextRuns.slice(0, maxHistory);
}

/**
 * Formatiert einen Konsolen-Lauf als kopierbaren Klartext (Kommando, CWD, Ausgabe, Exit-Code).
 */
export function formatDevConsoleRawText(run: DevConsoleRun | null | undefined): string {
  if (!run) return '';
  const header: string[] = [];
  if (run.command) header.push(`$ ${run.command}`);
  if (run.cwd) header.push(`cwd: ${run.cwd}`);
  const body = run.lines.map((l) => (l.stream === 'stderr' ? `[stderr] ${l.text}` : l.text));
  if (run.rawCarryStdout) body.push(run.rawCarryStdout);
  if (run.rawCarryStderr) body.push(`[stderr] ${run.rawCarryStderr}`);
  const footer: string[] = [];
  if (run.status !== 'running') {
    const secs = (run.durationMs / 1000).toFixed(2);
    footer.push(`--- exit: ${run.exitCode ?? '-'} | status: ${run.status} | duration: ${secs}s ---`);
  }
  return [...header, ...(header.length > 0 && body.length > 0 ? [''] : []), ...body, ...footer].join('\n');
}
