import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { createDevActions, type DevProjectRef } from '../src/main/dev-projects/dev-actions.ts';
import { createDevBackupService } from '../src/main/dev-projects/dev-backup-service.ts';
import { createDevManifestService } from '../src/main/dev-projects/dev-manifest-service.ts';
import type { DevConsoleEvent } from '../src/shared/dev-console-logic.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
});

describe('dev-manifest-service: atomic saves, automatic backups, formatting & live script runner', () => {
  it('saves and deletes scripts atomically while preserving 4-space CRLF formatting and creating a pre-change backup', async () => {
    const projectDir = makeTempDir('sk-manifest-proj-');
    const dataDir = makeTempDir('sk-manifest-data-');
    const pkgPath = path.join(projectDir, 'package.json');
    const originalPkg =
      '{\r\n    "name": "demo-app",\r\n    "version": "1.0.0",\r\n    "scripts": {\r\n        "build": "vite build"\r\n    }\r\n}\r\n';
    fs.writeFileSync(pkgPath, originalPkg, 'utf-8');

    const project: DevProjectRef = {
      id: 'proj-1',
      name: 'DemoApp',
      path: projectDir,
      isAvailable: true,
    };

    const backupService = createDevBackupService({
      getDataFolderFn: () => dataDir,
      getProjectFn: (id) => (id === project.id ? project : null),
      checkGitStatusFn: async () => ({ isGitRepo: false, dirty: false, dirtyCount: 0 }),
    });

    const manifestService = createDevManifestService({
      getProjectFn: (id) => (id === project.id ? project : null),
      createBackupFn: (pid, payload) => backupService.createProjectBackup(pid, payload),
    });

    const saveRes = await manifestService.devSaveProjectScript(project.id, {
      ecosystem: 'node',
      name: 'typecheck',
      command: 'tsc --noEmit',
    });
    assert.equal(saveRes.success, true);
    assert.ok(saveRes.backupId);
    assert.equal(saveRes.tools?.scripts.length, 2);
    assert.deepEqual(
      saveRes.tools?.quickCheckScripts.map((s) => s.name),
      ['typecheck', 'build']
    );

    // Formatting (4 spaces + CRLF + trailing newline) preserved
    const updatedRaw = fs.readFileSync(pkgPath, 'utf-8');
    assert.equal(
      updatedRaw.includes(
        '\r\n    "scripts": {\r\n        "build": "vite build",\r\n        "typecheck": "tsc --noEmit"\r\n    }\r\n'
      ),
      true
    );
    assert.equal(updatedRaw.endsWith('\r\n'), true);

    // Backup contains original package.json BEFORE the write
    const backupFile = path.join(dataDir, 'dev-backups', project.id, String(saveRes.backupId), 'files', 'package.json');
    assert.equal(fs.readFileSync(backupFile, 'utf-8'), originalPkg);

    // Delete script also creates a backup and removes cleanly
    const delRes = await manifestService.devDeleteProjectScript(project.id, {
      ecosystem: 'node',
      name: 'typecheck',
    });
    assert.equal(delRes.success, true);
    assert.ok(delRes.backupId);
    assert.equal(delRes.tools?.scripts.length, 1);

    const backupsList = await backupService.listProjectBackups(project.id);
    assert.equal(backupsList.snapshots.length, 2);
  });

  it('saves pnpm.overrides atomically, preserves nested overrides, and returns sync/dry-run hint', async () => {
    const projectDir = makeTempDir('sk-overrides-proj-');
    const dataDir = makeTempDir('sk-overrides-data-');
    const pkgPath = path.join(projectDir, 'package.json');
    const originalPkg = JSON.stringify(
      {
        name: 'pnpm-app',
        pnpm: {
          overrides: {
            lodash: '^4.17.20',
            nestedRule: { sub: '1.2.3' },
          },
        },
      },
      null,
      2
    );
    fs.writeFileSync(pkgPath, `${originalPkg}\n`, 'utf-8');
    fs.writeFileSync(path.join(projectDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n', 'utf-8');

    const project: DevProjectRef = {
      id: 'proj-pnpm',
      name: 'PnpmApp',
      path: projectDir,
      isAvailable: true,
    };

    const backupService = createDevBackupService({
      getDataFolderFn: () => dataDir,
      getProjectFn: (id) => (id === project.id ? project : null),
      checkGitStatusFn: async () => ({ isGitRepo: false, dirty: false, dirtyCount: 0 }),
    });

    const manifestService = createDevManifestService({
      getProjectFn: (id) => (id === project.id ? project : null),
      createBackupFn: (pid, payload) => backupService.createProjectBackup(pid, payload),
    });

    const readRes = await manifestService.devReadProjectManifestTools(project.id);
    assert.equal(readRes.success, true);
    assert.equal(readRes.jsManager, 'pnpm');
    assert.equal(readRes.overrides?.field, 'pnpm.overrides');
    assert.equal(readRes.overrides?.preservedNested.length, 1);

    const saveRes = await manifestService.devSavePackageOverrides(project.id, {
      field: 'pnpm.overrides',
      entries: [
        { selector: 'lodash', value: '^4.17.21' },
        { selector: 'foo@1.x>bar', value: '2.0.0' },
      ],
    });
    assert.equal(saveRes.success, true);
    assert.equal(saveRes.syncManager, 'pnpm');
    assert.equal(saveRes.syncSuggested, true);
    assert.equal(saveRes.dryRunSupported, true);
    assert.equal(saveRes.dryRunCommand, 'pnpm install --dry-run');
    assert.ok(saveRes.backupId);

    const onDisk = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { pnpm: { overrides: Record<string, unknown> } };
    assert.deepEqual(onDisk.pnpm.overrides, {
      lodash: '^4.17.21',
      'foo@1.x>bar': '2.0.0',
      nestedRule: { sub: '1.2.3' },
    });
  });

  it('executes allowlisted scripts with live console streaming and AbortSignal cancellation', async () => {
    const projectDir = makeTempDir('sk-run-script-');
    fs.writeFileSync(
      path.join(projectDir, 'package.json'),
      JSON.stringify({ name: 'runner', scripts: { test: 'node --test' } }, null, 2),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(projectDir, 'composer.json'),
      JSON.stringify({ name: 'acme/runner', scripts: { phpstan: 'vendor/bin/phpstan analyse' } }, null, 2),
      'utf-8'
    );

    const project: DevProjectRef = {
      id: 'proj-run',
      name: 'Runner',
      path: projectDir,
      isAvailable: true,
    };

    const consoleEvents: DevConsoleEvent[] = [];
    const executedCalls: Array<{ manager: string; args: string[] }> = [];

    const manifestService = createDevManifestService({
      getProjectFn: (id) => (id === project.id ? project : null),
      onConsoleEvent: (ev) => consoleEvents.push(ev),
      runManagerCliFn: async (manager, args, opts) => {
        executedCalls.push({ manager, args });
        if (opts.signal?.aborted) {
          return { code: -1, aborted: true, stdout: '', stderr: '' };
        }
        opts.onStdout?.('All checks passed\n');
        return { code: 0, stdout: 'All checks passed\n', stderr: '' };
      },
    });

    // Reject script not present in manifest
    const blocked = await manifestService.devRunProjectScript(
      project.id,
      { ecosystem: 'node', name: 'evil-script' },
      { useJob: false }
    );
    assert.equal(blocked.success, false);
    assert.equal(executedCalls.length, 0);

    // Run valid node script
    const okNode = await manifestService.devRunProjectScript(
      project.id,
      { ecosystem: 'node', name: 'test' },
      { useJob: false }
    );
    assert.equal(okNode.success, true);
    assert.deepEqual(executedCalls[0], { manager: 'npm', args: ['run', 'test'] });
    assert.equal(
      consoleEvents.some((e) => e.phase === 'start' && e.command === 'npm run test'),
      true
    );
    assert.equal(
      consoleEvents.some((e) => e.phase === 'chunk' && e.text?.includes('All checks passed')),
      true
    );
    assert.equal(
      consoleEvents.some((e) => e.phase === 'end' && e.exitCode === 0),
      true
    );

    // Run valid composer script
    const okComp = await manifestService.devRunProjectScript(
      project.id,
      { ecosystem: 'composer', name: 'phpstan' },
      { useJob: false }
    );
    assert.equal(okComp.success, true);
    assert.deepEqual(executedCalls[1], { manager: 'composer', args: ['run-script', 'phpstan'] });

    // Cancel via AbortSignal
    const ac = new AbortController();
    ac.abort();
    const canceled = await manifestService.devRunProjectScript(
      project.id,
      { ecosystem: 'node', name: 'test' },
      { useJob: false, signal: ac.signal }
    );
    assert.equal(canceled.success, false);
    assert.equal(canceled.canceled, true);
  });

  it('supports non-mutating dryRun mode in devSyncProject without backup or rescan', async () => {
    const projectDir = makeTempDir('sk-dryrun-sync-');
    fs.writeFileSync(path.join(projectDir, 'package.json'), '{"name":"dry"}', 'utf-8');

    const project: DevProjectRef = {
      id: 'proj-dry',
      name: 'DryApp',
      path: projectDir,
      isAvailable: true,
    };

    let backupCalled = false;
    let rescanCalled = false;
    const calls: Array<{ manager: string; args: string[] }> = [];

    const actions = createDevActions({
      getProjectFn: (id) => (id === project.id ? project : null),
      createBackupFn: async () => {
        backupCalled = true;
        return { success: true, snapshot: null };
      },
      scanProjectFn: async () => {
        rescanCalled = true;
        return { success: true };
      },
      runManagerCliFn: async (manager, args) => {
        calls.push({ manager, args });
        return { code: 0, stdout: 'up to date in 1s\n', stderr: '' };
      },
    });

    const res = await actions.devSyncProject(project.id, 'npm', { useJob: false, dryRun: true });
    assert.equal(res.success, true);
    assert.equal(backupCalled, false);
    assert.equal(rescanCalled, false);
    assert.deepEqual(calls, [{ manager: 'npm', args: ['install', '--dry-run'] }]);
  });
});
