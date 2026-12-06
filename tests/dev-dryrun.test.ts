import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { createDevActions } from '../src/main/dev-projects/dev-actions.ts';
import { createDevBackupService } from '../src/main/dev-projects/dev-backup-service.ts';
import { createDevProjectsService } from '../src/main/dev-projects/dev-projects-service.ts';
import { evaluateAdminAccess, isProtectedAdminChannel } from '../src/shared/auth-logic.ts';
import type { DevConsoleEvent } from '../src/shared/dev-console-logic.ts';
import {
  buildDevDryRunPlan,
  buildDevStagedApplySteps,
  type DevStagedUpdateItem,
  parseComposerDryRunOutput,
  parseGenericDryRunOutput,
  parseNpmDryRunOutput,
} from '../src/shared/dev-dryrun-logic.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'sk-dev-dryrun-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignorieren
    }
  }
});

describe('dev-dryrun-logic: Parser fuer npm, Composer & generische Manager + Risiko-Einstufung', () => {
  it('parst realistische npm install --dry-run --json Ausgaben inkl. Transitiv-Aenderungen und Risiko', () => {
    const staged: DevStagedUpdateItem[] = [
      {
        manager: 'npm',
        name: 'express',
        currentVersion: '4.19.2',
        targetVersion: '4.21.1',
        semverTier: 'minor',
        isDev: false,
      },
    ];

    const npmJsonOut = JSON.stringify({
      added: 2,
      removed: 0,
      changed: 2,
      add: [{ name: 'path-to-regexp', version: '0.1.10' }],
      change: [
        { name: 'express', from: '4.19.2', to: '4.21.1' },
        { name: 'send', from: '0.18.0', to: '0.19.0' },
      ],
    });

    const report = parseNpmDryRunOutput(npmJsonOut, '', staged, {
      command: 'npm install express@4.21.1 --dry-run --json',
      exitCode: 0,
    });

    assert.equal(report.mode, 'native-dry-run');
    assert.equal(report.conflicts.length, 0);
    assert.equal(report.directChanges.length, 1);
    assert.equal(report.directChanges[0].matchedInOutput, true);
    assert.equal(report.directChanges[0].toVersion, '4.21.1');
    assert.equal(report.transitiveChanges.length, 2);
    assert.equal(report.transitiveChanges.find((t) => t.name === 'path-to-regexp')?.action, 'added');
    assert.equal(report.transitiveChanges.find((t) => t.name === 'send')?.action, 'updated');
    assert.equal(report.riskLevel, 'medium');
  });

  it('erkennt npm ERESOLVE Peer-Konflikte und stuft Risiko auf high ein', () => {
    const staged: DevStagedUpdateItem[] = [
      {
        manager: 'npm',
        name: 'react',
        currentVersion: '18.3.1',
        targetVersion: '19.0.0',
        semverTier: 'major',
        isDev: false,
        allowMajor: true,
      },
    ];

    const stderr = [
      'npm error code ERESOLVE',
      'npm error ERESOLVE unable to resolve dependency tree',
      'npm error Conflicting peer dependency: react@18.3.1 required by react-legacy@2.0.0',
    ].join('\n');

    const report = parseNpmDryRunOutput('', stderr, staged, { exitCode: 1 });
    assert.equal(report.riskLevel, 'high');
    assert.ok(report.conflicts.some((c) => c.code === 'peer-conflict'));
    assert.ok(report.riskReasonKeys.includes('dev.dryrun.reasonConflicts'));
    assert.ok(report.riskReasonKeys.includes('dev.dryrun.reasonMajorJump'));
  });

  it('parst realistische Composer --dry-run Ausgaben (Locking, Upgrading, Downgrading, Removing & Konflikte)', () => {
    const staged: DevStagedUpdateItem[] = [
      {
        manager: 'composer',
        name: 'monolog/monolog',
        currentVersion: '3.7.0',
        targetVersion: '3.8.1',
        semverTier: 'minor',
        isDev: false,
      },
    ];

    const composerStderr = [
      'Loading composer repositories with package information',
      'Updating dependencies',
      'Lock file operations: 1 install, 2 updates, 1 removal',
      '  - Locking psr/clock (1.0.0)',
      '  - Upgrading monolog/monolog (3.7.0 => 3.8.1)',
      '  - Upgrading psr/log (3.0.1 => 3.0.2)',
      '  - Removing legacy/helper (1.2.0)',
      'Package operations: 1 install, 2 updates, 1 removal',
    ].join('\n');

    const report = parseComposerDryRunOutput('', composerStderr, staged, { exitCode: 0 });
    assert.equal(report.directChanges[0].matchedInOutput, true);
    assert.equal(report.directChanges[0].toVersion, '3.8.1');
    assert.equal(report.transitiveChanges.length, 3);
    assert.equal(report.transitiveChanges.find((c) => c.name === 'psr/clock')?.action, 'added');
    assert.equal(report.transitiveChanges.find((c) => c.name === 'psr/log')?.action, 'updated');
    assert.equal(report.transitiveChanges.find((c) => c.name === 'legacy/helper')?.action, 'removed');
    // Entfernungen heben Risiko auf high
    assert.equal(report.riskLevel, 'high');
    assert.ok(report.riskReasonKeys.includes('dev.dryrun.reasonRemovals'));

    // Composer Plattform-/Versionskonflikt
    const conflictOut = [
      'Your requirements could not be resolved to an installable set of packages.',
      '  Problem 1',
      '    - monolog/monolog 4.0.0 requires php >=8.4 -> your php version (8.2.12) does not satisfy that requirement.',
    ].join('\n');
    const conflictReport = parseComposerDryRunOutput('', conflictOut, staged, { exitCode: 2 });
    assert.equal(conflictReport.riskLevel, 'high');
    assert.ok(conflictReport.conflicts.length >= 2);
  });

  it('liefert fuer Patch-Updates ohne Konflikte low-Risiko und fuer Manager ohne natives Dry-Run static-estimate', () => {
    const patchItem: DevStagedUpdateItem[] = [
      {
        manager: 'npm',
        name: 'lodash',
        currentVersion: '4.17.20',
        targetVersion: '4.17.21',
        semverTier: 'patch',
        isDev: false,
      },
    ];
    const patchReport = parseNpmDryRunOutput(JSON.stringify({ added: 0, removed: 0, changed: 1 }), '', patchItem, {
      exitCode: 0,
    });
    assert.equal(patchReport.riskLevel, 'low');

    // Audit-Hinweis im Cache hebt Risiko an
    const patchWithHighAudit = parseNpmDryRunOutput(
      JSON.stringify({ added: 0, removed: 0, changed: 1 }),
      '',
      patchItem,
      {
        exitCode: 0,
        auditHints: [{ manager: 'npm', packageName: 'lodash', severity: 'high', title: 'Prototype Pollution' }],
      }
    );
    assert.equal(patchWithHighAudit.riskLevel, 'high');
    assert.equal(patchWithHighAudit.auditWarnings.length, 1);

    // Yarn / Bun / Dotnet nutzen ehrlichen static-estimate Modus
    const bunPlan = buildDevDryRunPlan('bun', [
      {
        manager: 'bun',
        name: 'hono',
        currentVersion: '4.5.0',
        targetVersion: '4.6.3',
        semverTier: 'minor',
        isDev: false,
      },
    ]);
    assert.equal(bunPlan.mode, 'static-estimate');
    assert.equal(bunPlan.steps.length, 0);

    const cargoOut = '    Updating serde v1.0.200 -> v1.0.210\n    Adding serde_derive v1.0.210\n';
    const cargoReport = parseGenericDryRunOutput(
      'cargo',
      '',
      cargoOut,
      [
        {
          manager: 'cargo',
          name: 'serde',
          currentVersion: '1.0.200',
          targetVersion: '1.0.210',
          semverTier: 'patch',
          isDev: false,
        },
      ],
      { mode: 'native-dry-run', exitCode: 0 }
    );
    assert.equal(cargoReport.transitiveChanges.length, 1);
    assert.equal(cargoReport.transitiveChanges[0].name, 'serde_derive');
    assert.equal(cargoReport.transitiveChanges[0].action, 'added');
  });

  it('buendelt Apply-Schritte sauber nach Manager & Prod/Dev Scope', () => {
    const npmSteps = buildDevStagedApplySteps('npm', [
      {
        manager: 'npm',
        name: 'express',
        currentVersion: '4.18.0',
        targetVersion: '4.21.1',
        semverTier: 'minor',
        isDev: false,
      },
      {
        manager: 'npm',
        name: 'zod',
        currentVersion: '3.22.0',
        targetVersion: '3.23.8',
        semverTier: 'minor',
        isDev: false,
      },
      {
        manager: 'npm',
        name: 'vitest',
        currentVersion: '1.6.0',
        targetVersion: '2.1.0',
        semverTier: 'major',
        isDev: true,
        allowMajor: true,
      },
    ]);
    assert.deepEqual(npmSteps, [
      ['install', 'express@4.21.1', 'zod@3.23.8'],
      ['install', '-D', 'vitest@2.1.0'],
    ]);

    const composerSteps = buildDevStagedApplySteps('composer', [
      {
        manager: 'composer',
        name: 'monolog/monolog',
        currentVersion: '3.7.0',
        targetVersion: '3.8.1',
        semverTier: 'minor',
        isDev: false,
      },
      {
        manager: 'composer',
        name: 'phpunit/phpunit',
        currentVersion: '10.5.0',
        targetVersion: '11.4.0',
        semverTier: 'major',
        isDev: true,
        allowMajor: true,
      },
    ]);
    assert.deepEqual(composerSteps, [
      ['update', 'monolog/monolog', '--with-all-dependencies'],
      ['require', '--dev', 'phpunit/phpunit:^11.4.0', '--with-all-dependencies'],
    ]);
  });
});

describe('dev-actions Integration: Dry-Run ohne Dateiaenderung & Staged Apply mit Backup', () => {
  it('devPreviewStagedUpdates veraendert keinerlei Projektdateien und devApplyStagedUpdates erstellt Backup + liefert backupId', async () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const projectDir = path.join(root, 'fullstack');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(projectDir, { recursive: true });

    const origPkgJson = JSON.stringify({ dependencies: { express: '^4.18.0' }, devDependencies: { vitest: '^1.6.0' } });
    const origComposerJson = JSON.stringify({ require: { 'monolog/monolog': '^3.7' } });
    fs.writeFileSync(path.join(projectDir, 'package.json'), origPkgJson);
    fs.writeFileSync(path.join(projectDir, 'composer.json'), origComposerJson);

    const projSvc = createDevProjectsService({ getDataFolderFn: () => dataDir });
    const added = projSvc.addDevProject({ name: 'Fullstack', path: projectDir });
    const projectId = added.project?.id || '';

    const backupSvc = createDevBackupService({
      getDataFolderFn: () => dataDir,
      getProjectFn: projSvc.getDevProject,
      checkGitStatusFn: async () => ({ isGitRepo: false, dirty: false, dirtyCount: 0 }),
    });

    const executed: Array<{ manager: string; args: string[] }> = [];
    const consoleEvents: DevConsoleEvent[] = [];
    let scanCount = 0;

    const actions = createDevActions({
      getProjectFn: projSvc.getDevProject,
      createBackupFn: backupSvc.createProjectBackup,
      onConsoleEvent: (ev) => consoleEvents.push(ev),
      scanProjectFn: async () => {
        scanCount += 1;
        return { success: true, managers: ['npm', 'composer'], updates: [] };
      },
      runManagerCliFn: async (manager, args) => {
        executed.push({ manager, args });
        if (args.includes('--dry-run')) {
          if (manager === 'npm') {
            return {
              code: 0,
              stdout: JSON.stringify({
                added: 1,
                changed: 1,
                removed: 0,
                add: [{ name: 'dep-x', version: '1.0.0' }],
                change: [{ name: 'express', from: '4.18.0', to: '4.21.1' }],
              }),
              stderr: '',
            };
          }
          if (manager === 'composer') {
            return {
              code: 0,
              stdout: '',
              stderr:
                '  - Upgrading monolog/monolog (3.7.0 => 3.8.1)\nPackage operations: 0 installs, 1 update, 0 removals\n',
            };
          }
        }
        return { code: 0, stdout: 'changed 1 package', stderr: '' };
      },
    });

    const stagedItems: DevStagedUpdateItem[] = [
      {
        manager: 'npm',
        name: 'express',
        currentVersion: '4.18.0',
        targetVersion: '4.21.1',
        semverTier: 'minor',
        isDev: false,
      },
      {
        manager: 'composer',
        name: 'monolog/monolog',
        currentVersion: '3.7.0',
        targetVersion: '3.8.1',
        semverTier: 'minor',
        isDev: false,
      },
    ];

    // 1. Dry-Run-Vorschau: liest nur, aendert keine Dateien und erstellt noch kein Backup
    const previewRes = await actions.devPreviewStagedUpdates(projectId, { items: stagedItems }, { useJob: false });
    assert.equal(previewRes.success, true);
    assert.equal(previewRes.reports.length, 2);
    assert.equal(previewRes.totalDirect, 2);
    assert.equal(previewRes.totalTransitive, 1);
    assert.equal(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf-8'), origPkgJson);
    assert.equal(fs.readFileSync(path.join(projectDir, 'composer.json'), 'utf-8'), origComposerJson);
    assert.equal((await backupSvc.listProjectBackups(projectId)).snapshots.length, 0);
    assert.equal(scanCount, 0);

    // 2. Staged Apply: erstellt automatisch Backup, fuehrt gebuendelten Lauf pro Manager aus und scannt neu
    executed.length = 0;
    const applyRes = await actions.devApplyStagedUpdates(
      projectId,
      { items: stagedItems, createBackup: true },
      { useJob: false }
    );
    assert.equal(applyRes.success, true);
    assert.ok(applyRes.backupId);
    assert.equal(applyRes.appliedCount, 2);
    assert.equal(applyRes.failedCount, 0);
    assert.equal(scanCount, 1);
    assert.deepEqual(executed, [
      { manager: 'npm', args: ['install', 'express@4.21.1'] },
      { manager: 'composer', args: ['update', 'monolog/monolog', '--with-all-dependencies'] },
    ]);

    const backupsAfter = await backupSvc.listProjectBackups(projectId);
    assert.equal(backupsAfter.snapshots.length, 1);
    assert.equal(backupsAfter.snapshots[0].id, applyRes.backupId);
    assert.ok(consoleEvents.some((e) => e.action === 'dev-staged-apply' && e.phase === 'end' && e.exitCode === 0));
  });

  it('schuetzt neue mutierende Backup- und Apply-Channels in auth-logic.ts und laesst Preview/List lesbar', () => {
    for (const ch of ['dev-backups-create', 'dev-backups-restore', 'dev-backups-delete', 'dev-updates-apply']) {
      assert.equal(isProtectedAdminChannel(ch), true);
      assert.equal(evaluateAdminAccess({ channel: ch, authEnabled: true, isAuthenticated: false }).allowed, false);
    }
    for (const ch of ['dev-backups-list', 'dev-updates-preview']) {
      assert.equal(isProtectedAdminChannel(ch), false);
      assert.equal(evaluateAdminAccess({ channel: ch, authEnabled: true, isAuthenticated: false }).allowed, true);
    }
  });
});
