import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyDevConsoleEvent,
  type DevConsoleRun,
  formatDevConsoleRawText,
  parseConsoleOutputSummary,
  stripAnsiCodes,
} from '../src/shared/dev-console-logic.ts';

describe('dev-console-logic: ANSI cleaning, error detection, counters, and ring buffer', () => {
  it('strips ANSI CSI/OSC sequences and normalizes line breaks while keeping structure', () => {
    const raw = '\u001b[32mInstalling\u001b[0m pkg\r\nDownloading 50%\rDownloading 100%\n\u001b]0;Title\u0007Done!';
    const cleaned = stripAnsiCodes(raw);
    assert.equal(cleaned, 'Installing pkg\nDownloading 100%\nDone!');
  });

  it('detects npm ERESOLVE peer dependency conflicts and Composer PHP version conflicts', () => {
    const npmSummary = parseConsoleOutputSummary({
      manager: 'npm',
      action: 'dev-update',
      status: 'error',
      exitCode: 1,
      lines: [
        { stream: 'stderr', text: 'npm error code ERESOLVE', timestamp: 1 },
        { stream: 'stderr', text: 'npm error ERESOLVE unable to resolve dependency tree', timestamp: 2 },
        { stream: 'stderr', text: 'npm error Conflicting peer dependency: react@19.0.0', timestamp: 3 },
      ],
    });
    assert.equal(npmSummary.status, 'error');
    assert.ok(npmSummary.issues.some((i) => i.code === 'peer-conflict'));

    const composerSummary = parseConsoleOutputSummary({
      manager: 'composer',
      action: 'dev-update',
      status: 'error',
      exitCode: 2,
      lines: [
        {
          stream: 'stderr',
          text: 'Your requirements could not be resolved to an installable set of packages.',
          timestamp: 1,
        },
        {
          stream: 'stderr',
          text: '  Problem 1: monolog/monolog 4.0.0 requires php >=8.4 -> your php version (8.2.12) does not satisfy that requirement.',
          timestamp: 2,
        },
      ],
    });
    assert.ok(composerSummary.issues.some((i) => i.code === 'php-platform-conflict'));

    const fileLockSummary = parseConsoleOutputSummary({
      manager: 'npm',
      action: 'dev-project-install',
      status: 'error',
      exitCode: 1,
      lines: [
        {
          stream: 'stderr',
          text: 'npm error code EPERM: operation not permitted, unlink node_modules/esbuild.exe',
          timestamp: 1,
        },
      ],
    });
    assert.ok(fileLockSummary.issues.some((i) => i.code === 'file-lock-permission'));
  });

  it('extracts package counters, vendor/node_modules sync hints, and audit vulnerability counts', () => {
    const npmSuccess = parseConsoleOutputSummary({
      manager: 'npm',
      action: 'dev-project-install',
      status: 'success',
      exitCode: 0,
      lines: [
        { stream: 'stdout', text: 'added 12 packages, removed 3 packages, and changed 5 packages in 4s', timestamp: 1 },
      ],
    });
    assert.equal(npmSuccess.counters.added, 12);
    assert.equal(npmSuccess.counters.removed, 3);
    assert.equal(npmSuccess.counters.updated, 5);
    assert.equal(npmSuccess.nodeModulesSyncedHint, true);

    const composerSuccess = parseConsoleOutputSummary({
      manager: 'composer',
      action: 'dev-update',
      status: 'success',
      exitCode: 0,
      lines: [
        { stream: 'stderr', text: 'Package operations: 1 install, 2 updates, 1 removal', timestamp: 1 },
        { stream: 'stderr', text: '  - Upgrading monolog/monolog (3.7.0 => 3.8.1): Extracting archive', timestamp: 2 },
        { stream: 'stderr', text: 'Generating optimized autoload files', timestamp: 3 },
      ],
    });
    assert.equal(composerSuccess.counters.added, 1);
    assert.equal(composerSuccess.counters.updated, 2);
    assert.equal(composerSuccess.counters.removed, 1);
    assert.equal(composerSuccess.vendorSyncedHint, true);

    const auditSummary = parseConsoleOutputSummary({
      manager: 'npm',
      action: 'dev-audit',
      status: 'success',
      exitCode: 1,
      lines: [
        {
          stream: 'stdout',
          text: JSON.stringify({
            auditReportVersion: 2,
            vulnerabilities: {
              lodash: { name: 'lodash', severity: 'high', via: [{ title: 'Prototype Pollution' }], fixAvailable: true },
              ws: { name: 'ws', severity: 'moderate', via: [{ title: 'ReDoS' }], fixAvailable: true },
            },
          }),
          timestamp: 1,
        },
      ],
    });
    assert.equal(auditSummary.counters.vulnerabilities, 2);
    assert.equal(auditSummary.counters.high, 1);
    assert.equal(auditSummary.counters.moderate, 1);
    assert.ok(auditSummary.issues.some((i) => i.code === 'audit-vulnerabilities'));
  });

  it('streams chunks with partial line carries, enforces ring buffer limits, and formats RAW copy text', () => {
    let runs: DevConsoleRun[] = [];
    runs = applyDevConsoleEvent(runs, {
      runId: 'run-1',
      jobId: 'job-1',
      projectId: 'proj-1',
      manager: 'npm',
      action: 'dev-project-install',
      phase: 'start',
      command: 'npm install',
      cwd: 'C:\\code\\app',
      timestamp: 1000,
    });

    runs = applyDevConsoleEvent(
      runs,
      {
        runId: 'run-1',
        projectId: 'proj-1',
        manager: 'npm',
        phase: 'chunk',
        stream: 'stdout',
        text: 'line 1\npartial ',
        timestamp: 1100,
      },
      { maxLines: 3, maxBytes: 1024 }
    );
    runs = applyDevConsoleEvent(
      runs,
      {
        runId: 'run-1',
        projectId: 'proj-1',
        manager: 'npm',
        phase: 'chunk',
        stream: 'stdout',
        text: 'line 2\nline 3\nline 4\nline 5\n',
        timestamp: 1200,
      },
      { maxLines: 3, maxBytes: 1024 }
    );
    runs = applyDevConsoleEvent(
      runs,
      {
        runId: 'run-1',
        projectId: 'proj-1',
        manager: 'npm',
        phase: 'end',
        exitCode: 0,
        durationMs: 250,
        cancelled: false,
        timestamp: 1250,
      },
      { maxLines: 3, maxBytes: 1024 }
    );

    assert.equal(runs.length, 1);
    const run = runs[0];
    assert.equal(run.status, 'success');
    assert.equal(run.lines.length, 3);
    assert.deepEqual(
      run.lines.map((l) => l.text),
      ['line 3', 'line 4', 'line 5']
    );
    assert.equal(run.truncatedLines, 2);

    const rawCopy = formatDevConsoleRawText(run);
    assert.ok(rawCopy.includes('$ npm install'));
    assert.ok(rawCopy.includes('cwd: C:\\code\\app'));
    assert.ok(rawCopy.includes('line 5'));
    assert.ok(rawCopy.includes('exit: 0'));
  });

  it('produces zero error diagnostics for passing test output mentioning ERESOLVE, EBUSY/EACCES, and ENOENT', () => {
    const passingTestLines = [
      { stream: 'stdout' as const, text: '▶ dev-console-logic', timestamp: 1 },
      {
        stream: 'stdout' as const,
        text: '  ✔ detects npm ERESOLVE peer dependency conflicts and Composer PHP version conflicts (1.2ms)',
        timestamp: 2,
      },
      {
        stream: 'stdout' as const,
        text: '  ✔ waitForFileUnlock uebersteht mehrere simulierte EBUSY/EACCES-AV-Locks und oeffnet erst danach (0.5ms)',
        timestamp: 3,
      },
      {
        stream: 'stdout' as const,
        text: '  ✔ klassifiziert EACCES/EROFS/EPERM als readonly und ENOENT/ENETUNREACH als offline (0.4ms)',
        timestamp: 4,
      },
      { stream: 'stdout' as const, text: 'ℹ tests 542', timestamp: 5 },
      { stream: 'stdout' as const, text: 'ℹ pass 542', timestamp: 6 },
      { stream: 'stdout' as const, text: 'ℹ fail 0', timestamp: 7 },
    ];

    const scriptRun = parseConsoleOutputSummary({
      manager: 'npm',
      action: 'dev-script',
      status: 'success',
      exitCode: 0,
      lines: passingTestLines,
    });
    assert.equal(scriptRun.status, 'success');
    assert.deepEqual(scriptRun.issues, []);
    assert.equal(scriptRun.nodeModulesSyncedHint, false);

    // Auch ohne dev-script Action duerfen bei exitCode === 0 keine Fehlerdiagnosen erscheinen
    const genericSuccess = parseConsoleOutputSummary({
      manager: 'npm',
      action: 'dev-project-install',
      status: 'success',
      exitCode: 0,
      lines: passingTestLines,
    });
    assert.deepEqual(genericSuccess.issues, []);
  });

  it('does not trigger false ERESOLVE, EBUSY, or CLI-missing issues on failed test runs containing passed test names', () => {
    const failedTestLines = [
      {
        stream: 'stdout' as const,
        text: '  ✔ detects npm ERESOLVE peer dependency conflicts and Composer PHP version conflicts (1.2ms)',
        timestamp: 1,
      },
      {
        stream: 'stdout' as const,
        text: '  ✔ waitForFileUnlock uebersteht mehrere simulierte EBUSY/EACCES-AV-Locks (0.5ms)',
        timestamp: 2,
      },
      {
        stream: 'stdout' as const,
        text: '  ✔ klassifiziert EACCES/EROFS/EPERM als readonly und ENOENT/ENETUNREACH als offline (0.4ms)',
        timestamp: 3,
      },
      {
        stream: 'stdout' as const,
        text: '  ✖ bricht ab wenn Zielordner ungueltig ist (2.1ms)',
        timestamp: 4,
      },
      { stream: 'stdout' as const, text: 'ℹ fail 1', timestamp: 5 },
    ];

    const summary = parseConsoleOutputSummary({
      manager: 'npm',
      action: 'dev-script',
      status: 'error',
      exitCode: 1,
      lines: failedTestLines,
    });

    assert.equal(summary.issues.length, 1);
    assert.equal(summary.issues[0].code, 'generic-error');
    assert.ok(summary.issues[0].excerpt.includes('✖ bricht ab wenn Zielordner ungueltig ist'));
  });

  it('still reliably detects real CLI-missing, EBUSY file locks, ERESOLVE, and Composer PHP errors when exitCode !== 0', () => {
    const ebusy = parseConsoleOutputSummary({
      manager: 'npm',
      action: 'dev-project-install',
      status: 'error',
      exitCode: 1,
      lines: [
        { stream: 'stderr', text: 'npm error code EBUSY', timestamp: 1 },
        { stream: 'stderr', text: 'npm error syscall unlink', timestamp: 2 },
        { stream: 'stderr', text: 'Error: EBUSY: resource busy or locked, unlink node_modules/app.node', timestamp: 3 },
      ],
    });
    assert.ok(ebusy.issues.some((i) => i.code === 'file-lock-permission'));

    const spawnMissing = parseConsoleOutputSummary({
      manager: 'npm',
      action: 'dev-script',
      status: 'error',
      exitCode: -1,
      lines: [{ stream: 'stderr', text: 'Error: spawn npm.cmd ENOENT', timestamp: 1 }],
    });
    assert.ok(spawnMissing.issues.some((i) => i.code === 'cli-not-found'));

    const winNotRecognized = parseConsoleOutputSummary({
      manager: 'composer',
      action: 'dev-script',
      status: 'error',
      exitCode: 1,
      lines: [
        {
          stream: 'stderr',
          text: "'composer' is not recognized as an internal or external command, operable program or batch file.",
          timestamp: 1,
        },
      ],
    });
    assert.ok(winNotRecognized.issues.some((i) => i.code === 'cli-not-found'));
  });
});
