import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { createDevBackupService } from '../src/main/dev-projects/dev-backup-service.ts';
import { createDevProjectsService } from '../src/main/dev-projects/dev-projects-service.ts';
import {
  buildDevRollbackSyncCommand,
  detectRollbackManagersFromFiles,
  isDevBackupCandidateFile,
  isPathInsideDirectory,
  resolveSafeDevBackupRootDir,
  selectProjectBackupFiles,
  selectSnapshotsToPrune,
  sortDevBackupSnapshots,
} from '../src/shared/dev-backup-logic.ts';
import type { DevConsoleEvent } from '../src/shared/dev-console-logic.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'sk-dev-backup-test-'): string {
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

describe('dev-backup-logic: Manifest-Auswahl, Retention & Rollback-Sync-Befehle', () => {
  it('waehlt ausschliesslich Root-Manifeste und Lockfiles aller Oekosysteme und blockiert node_modules/vendor/Traversal', () => {
    const picked = selectProjectBackupFiles([
      'package.json',
      'package-lock.json',
      'composer.json',
      'composer.lock',
      'pyproject.toml',
      'uv.lock',
      'Cargo.toml',
      'Cargo.lock',
      'MyApp.csproj',
      'packages.lock.json',
      'vcpkg.json',
      'node_modules',
      'vendor',
      '.git',
      'README.md',
      '../package.json',
      'subdir/package.json',
    ]);

    assert.deepEqual(picked, [
      'Cargo.lock',
      'Cargo.toml',
      'composer.json',
      'composer.lock',
      'MyApp.csproj',
      'package-lock.json',
      'package.json',
      'packages.lock.json',
      'pyproject.toml',
      'uv.lock',
      'vcpkg.json',
    ]);

    assert.equal(isDevBackupCandidateFile('node_modules'), false);
    assert.equal(isDevBackupCandidateFile('vendor'), false);
    assert.equal(isDevBackupCandidateFile('..\\secret.json'), false);
    assert.equal(isDevBackupCandidateFile('Demo.csproj'), true);
    assert.equal(isDevBackupCandidateFile('.csproj'), false);
  });

  it('sortiert Snapshots neueste zuerst und waehlt ueberzaehlige zum Retention-Aufraeumen aus', () => {
    const sorted = sortDevBackupSnapshots([
      { id: 's1', createdAt: 1000 },
      { id: 's3', createdAt: 3000 },
      { id: 's2', createdAt: 2000 },
    ]);
    assert.deepEqual(
      sorted.map((s) => s.id),
      ['s3', 's2', 's1']
    );

    const toPrune = selectSnapshotsToPrune(sorted, 2);
    assert.deepEqual(
      toPrune.map((s) => s.id),
      ['s1']
    );
  });

  it('bestimmt deterministische Rollback-Sync-Befehle pro Manager inkl. Fallback', () => {
    const npmWithLock = buildDevRollbackSyncCommand('npm', {
      restoredFiles: ['package.json', 'package-lock.json'],
    });
    assert.deepEqual(npmWithLock.primaryArgs, ['ci']);
    assert.deepEqual(npmWithLock.fallbackArgs, ['install']);

    const npmNoLock = buildDevRollbackSyncCommand('npm', { restoredFiles: ['package.json'] });
    assert.deepEqual(npmNoLock.primaryArgs, ['install']);
    assert.equal(npmNoLock.fallbackArgs, null);

    assert.deepEqual(buildDevRollbackSyncCommand('composer').primaryArgs, ['install', '--no-interaction']);
    assert.deepEqual(buildDevRollbackSyncCommand('pnpm').primaryArgs, ['install', '--frozen-lockfile']);
    assert.deepEqual(buildDevRollbackSyncCommand('yarn').primaryArgs, ['install', '--frozen-lockfile']);
    assert.deepEqual(buildDevRollbackSyncCommand('bun').primaryArgs, ['install', '--frozen-lockfile']);
    assert.deepEqual(buildDevRollbackSyncCommand('uv').primaryArgs, ['sync', '--frozen']);
    assert.deepEqual(buildDevRollbackSyncCommand('dotnet').primaryArgs, ['restore']);

    assert.deepEqual(
      detectRollbackManagersFromFiles(['package.json', 'package-lock.json', 'composer.json', 'composer.lock']),
      ['npm', 'composer']
    );
  });

  it('resolveSafeDevBackupRootDir landet niemals innerhalb von projectPath und weicht sauber auf userData/tmp aus', () => {
    // Case-insensitiver Windows-Containment-Check
    assert.equal(
      isPathInsideDirectory('c:\\repo\\softwarekatalogapp\\data\\dev-backups', 'C:\\Repo\\SoftwareKatalogApp', 'win32'),
      true
    );
    assert.equal(
      isPathInsideDirectory(
        'C:\\Users\\Alice\\AppData\\Roaming\\SoftwareKatalog\\dev-backups',
        'C:\\Repo\\SoftwareKatalogApp',
        'win32'
      ),
      false
    );

    // Fall 1: preferredAppDataDir liegt innerhalb von projectPath (typischer Dev-/Portable-Fall) -> Fallback auf userData
    const resFallback = resolveSafeDevBackupRootDir({
      preferredAppDataDir: 'C:\\repo\\SoftwareKatalogApp\\data',
      fallbackUserDataDir: 'C:\\Users\\Alice\\AppData\\Roaming\\SoftwareKatalog',
      tempDir: 'C:\\Temp',
      projectPath: 'c:\\repo\\softwarekatalogapp',
      platform: 'win32',
    });
    assert.equal(resFallback.source, 'fallback-userdata');
    assert.equal(resFallback.avoidedProjectOverlap, true);
    assert.equal(resFallback.backupRootDir, 'C:\\Users\\Alice\\AppData\\Roaming\\SoftwareKatalog\\dev-backups');
    assert.equal(isPathInsideDirectory(resFallback.backupRootDir, 'C:\\repo\\SoftwareKatalogApp', 'win32'), false);

    // Fall 2: Sowohl preferredAppDataDir als auch fallbackUserDataDir kollidieren mit projectPath -> Temp-Fallback
    const resTemp = resolveSafeDevBackupRootDir({
      preferredAppDataDir: 'C:\\Work\\Project\\data',
      fallbackUserDataDir: 'C:\\Work\\Project\\userdata',
      tempDir: 'C:\\Windows\\Temp',
      projectPath: 'C:\\Work\\Project',
      platform: 'win32',
    });
    assert.equal(resTemp.source, 'temp-fallback');
    assert.equal(resTemp.avoidedProjectOverlap, true);
    assert.equal(resTemp.backupRootDir, 'C:\\Windows\\Temp\\SoftwareKatalog-dev-backups');
    assert.equal(isPathInsideDirectory(resTemp.backupRootDir, 'C:\\Work\\Project', 'win32'), false);

    // Fall 3: Sauberer App-Ordner ausserhalb des Projekts wird direkt bevorzugt
    const resPreferred = resolveSafeDevBackupRootDir({
      preferredAppDataDir: 'C:\\Users\\Alice\\AppData\\Roaming\\SoftwareKatalog',
      fallbackUserDataDir: 'C:\\Temp\\Fallback',
      tempDir: 'C:\\Temp',
      projectPath: 'D:\\Projects\\MyApp',
      platform: 'win32',
    });
    assert.equal(resPreferred.source, 'preferred');
    assert.equal(resPreferred.avoidedProjectOverlap, false);
    assert.equal(resPreferred.backupRootDir, 'C:\\Users\\Alice\\AppData\\Roaming\\SoftwareKatalog\\dev-backups');
  });
});

describe('dev-backup-service: Snapshot-Erstellung, Retention & atomares 1-Klick-Rollback', () => {
  it('sichert ausschliesslich Manifeste/Lockfiles (ignoriert node_modules/ & vendor/) und erzwingt Retention', async () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const projectDir = path.join(root, 'project');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(path.join(projectDir, 'node_modules', 'big-lib'), { recursive: true });
    fs.mkdirSync(path.join(projectDir, 'vendor', 'monolog'), { recursive: true });

    fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0' }));
    fs.writeFileSync(path.join(projectDir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3 }));
    fs.writeFileSync(path.join(projectDir, 'composer.json'), JSON.stringify({ require: { php: '^8.3' } }));
    fs.writeFileSync(path.join(projectDir, 'node_modules', 'big-lib', 'index.js'), 'huge-binary-content');
    fs.writeFileSync(path.join(projectDir, 'vendor', 'monolog', 'Logger.php'), '<?php // vendor');

    const projSvc = createDevProjectsService({ getDataFolderFn: () => dataDir });
    const added = projSvc.addDevProject({ name: 'Demo', path: projectDir });
    assert.equal(added.success, true);
    const projectId = added.project?.id || '';

    let clock = 100_000;
    let seq = 0;
    const backupSvc = createDevBackupService({
      getDataFolderFn: () => dataDir,
      getProjectFn: projSvc.getDevProject,
      checkGitStatusFn: async () => ({ isGitRepo: true, dirty: true, dirtyCount: 2 }),
      nowFn: () => {
        clock += 5000;
        return clock;
      },
      randomUUIDFn: () => `uuid000${++seq}`,
      maxRetention: 3,
    });

    // 4 Snapshots erzeugen -> maxRetention=3 muss aeltesten automatisch aufraeumen
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await backupSvc.createProjectBackup(projectId, { reason: 'pre-update', manager: 'npm' });
      assert.equal(res.success, true);
      assert.ok(res.snapshot);
      ids.push(res.snapshot.id);
      assert.equal(res.snapshot.gitDirtyWarning, true);
      assert.equal(res.snapshot.gitDirtyCount, 2);
      assert.deepEqual(
        res.snapshot.files.map((f) => f.name),
        ['composer.json', 'package-lock.json', 'package.json']
      );
    }

    const listed = await backupSvc.listProjectBackups(projectId);
    assert.equal(listed.success, true);
    assert.equal(listed.snapshots.length, 3);
    assert.equal(listed.snapshots[0].id, ids[3]);
    assert.equal(
      listed.snapshots.some((s) => s.id === ids[0]),
      false
    );

    // Pruefe, dass im Backup-Ordner garantiert keine node_modules/ oder vendor/ Dateien gelandet sind
    const latestFilesDir = path.join(dataDir, 'dev-backups', projectId, ids[3], 'files');
    const backedUpNames = fs.readdirSync(latestFilesDir);
    assert.equal(backedUpNames.includes('node_modules'), false);
    assert.equal(backedUpNames.includes('vendor'), false);
  });

  it('erstellt vor Rollback einen pre-rollback-Snapshot, stellt Dateien atomar wieder her, fuehrt Fallback-Sync aus und scannt neu', async () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const projectDir = path.join(root, 'web-app');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(projectDir, { recursive: true });

    const originalPkg = JSON.stringify({ name: 'web-app', dependencies: { express: '^4.18.0' } }, null, 2);
    const originalLock = JSON.stringify({ lockfileVersion: 3, packages: { '': { version: '1.0.0' } } }, null, 2);
    fs.writeFileSync(path.join(projectDir, 'package.json'), originalPkg);
    fs.writeFileSync(path.join(projectDir, 'package-lock.json'), originalLock);

    const projSvc = createDevProjectsService({ getDataFolderFn: () => dataDir });
    const added = projSvc.addDevProject({ name: 'WebApp', path: projectDir });
    const projectId = added.project?.id || '';

    let clock = 200_000;
    let seq = 0;
    let scanCount = 0;
    const cliCalls: Array<{ manager: string; args: string[] }> = [];
    const consoleEvents: DevConsoleEvent[] = [];

    const backupSvc = createDevBackupService({
      getDataFolderFn: () => dataDir,
      getProjectFn: projSvc.getDevProject,
      checkGitStatusFn: async () => ({ isGitRepo: false, dirty: false, dirtyCount: 0 }),
      onConsoleEvent: (ev) => consoleEvents.push(ev),
      scanProjectFn: async () => {
        scanCount += 1;
        return { success: true, managers: ['npm'], updates: [] };
      },
      runManagerCliFn: async (manager, args) => {
        cliCalls.push({ manager, args });
        // Simuliere: npm ci schlaegt fehl -> Fallback auf npm install gelingt
        if (manager === 'npm' && args[0] === 'ci') {
          return { code: 1, stdout: '', stderr: 'npm error EUSAGE lockfile mismatch' };
        }
        return { code: 0, stdout: 'added 12 packages in 2s', stderr: '' };
      },
      nowFn: () => {
        clock += 1000;
        return clock;
      },
      randomUUIDFn: () => `snap000${++seq}`,
    });

    const created = await backupSvc.createProjectBackup(projectId, { reason: 'pre-update', manager: 'npm' });
    assert.equal(created.success, true);
    const snapId = created.snapshot?.id || '';

    // Kaputtes Update simulieren + zusaetzliches Lockfile anlegen (darf bei Restore nicht geloescht werden)
    fs.writeFileSync(
      path.join(projectDir, 'package.json'),
      JSON.stringify({ name: 'web-app', dependencies: { express: '^5.0.0-broken' } })
    );
    fs.writeFileSync(path.join(projectDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');

    const restored = await backupSvc.restoreProjectBackup(projectId, snapId, { runSync: true, useJob: false });
    assert.equal(restored.success, true);
    assert.equal(restored.preRollbackBackup?.reason, 'pre-rollback');
    assert.deepEqual(restored.restoredFiles, ['package-lock.json', 'package.json']);
    assert.deepEqual(restored.untouchedExtraManifests, ['pnpm-lock.yaml']);
    assert.equal(fs.existsSync(path.join(projectDir, 'pnpm-lock.yaml')), true);
    assert.equal(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf-8'), originalPkg);
    assert.equal(fs.readFileSync(path.join(projectDir, 'package-lock.json'), 'utf-8'), originalLock);

    // Sync muss zuerst `npm ci` versucht haben und danach automatisch auf `npm install` gefallen sein
    assert.deepEqual(cliCalls, [
      { manager: 'npm', args: ['ci'] },
      { manager: 'npm', args: ['install'] },
    ]);
    assert.equal(restored.syncResults?.[0]?.usedFallback, true);
    assert.equal(scanCount, 1);
    assert.ok(consoleEvents.some((e) => e.phase === 'start' && e.action === 'dev-rollback-sync'));
    assert.ok(consoleEvents.some((e) => e.phase === 'end' && e.exitCode === 0));

    // Delete-Pruefung inkl. Traversal-Schutz
    const badDel = await backupSvc.deleteProjectBackup(projectId, '../escape');
    assert.equal(badDel.success, false);
    const delOk = await backupSvc.deleteProjectBackup(projectId, snapId);
    assert.equal(delOk.success, true);
    assert.equal(
      delOk.snapshots?.some((s) => s.id === snapId),
      false
    );
  });

  it('schreibt 0 Dateien in projectPath selbst wenn preferredAppDataDir im Projekt liegt, migriert Legacy-Snapshots und oeffnet Backup-Ordner', async () => {
    const root = makeTempDir();
    const projectDir = path.join(root, 'SoftwareKatalogApp');
    const collidingAppDataDir = path.join(projectDir, 'data');
    const fallbackUserDataDir = path.join(root, 'app-userdata');
    const storeDir = path.join(root, 'store');
    fs.mkdirSync(collidingAppDataDir, { recursive: true });
    fs.mkdirSync(fallbackUserDataDir, { recursive: true });
    fs.mkdirSync(storeDir, { recursive: true });

    fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'self-app', version: '1.0.0' }));
    const projectEntriesBefore = fs.readdirSync(projectDir).sort();
    const collidingDataEntriesBefore = fs.readdirSync(collidingAppDataDir).sort();

    const projSvc = createDevProjectsService({ getDataFolderFn: () => storeDir });
    const added = projSvc.addDevProject({ name: 'SoftwareKatalogApp', path: projectDir });
    assert.equal(added.success, true);
    const projectId = added.project?.id || '';

    const openedPaths: string[] = [];
    const backupSvc = createDevBackupService({
      getDataFolderFn: () => collidingAppDataDir,
      getFallbackUserDataFolderFn: () => fallbackUserDataDir,
      getProjectFn: projSvc.getDevProject,
      checkGitStatusFn: async () => ({ isGitRepo: false, dirty: false, dirtyCount: 0 }),
      openPathFn: async (targetPath) => {
        openedPaths.push(targetPath);
        return '';
      },
      nowFn: () => 500_000,
      randomUUIDFn: () => 'safe0001',
    });

    const created = await backupSvc.createProjectBackup(projectId, { reason: 'manual', label: 'Safe test' });
    assert.equal(created.success, true);

    // Projektordner und collidingAppDataDir muessen zu 100 % unveraendert sein (0 neue Dateien!)
    assert.deepEqual(fs.readdirSync(projectDir).sort(), projectEntriesBefore);
    assert.deepEqual(fs.readdirSync(collidingAppDataDir).sort(), collidingDataEntriesBefore);
    assert.equal(fs.existsSync(path.join(collidingAppDataDir, 'dev-backups')), false);

    // Snapshots muessen im Fallback-App-Ordner gelandet sein
    const listed = await backupSvc.listProjectBackups(projectId);
    assert.equal(listed.success, true);
    assert.equal(listed.snapshots.length, 1);
    assert.ok(listed.backupDir);
    assert.equal(isPathInsideDirectory(listed.backupDir, fallbackUserDataDir, process.platform), true);
    assert.equal(isPathInsideDirectory(listed.backupDir, projectDir, process.platform), false);

    const openRes = await backupSvc.openProjectBackupsFolder(projectId);
    assert.equal(openRes.success, true);
    assert.equal(openedPaths.length, 1);
    assert.equal(openedPaths[0], listed.backupDir);

    // Einmalige sichere Migration von Legacy-Snapshots (fremde Ordner/Dateien bleiben unberuehrt)
    const legacyDir = path.join(root, 'legacy-data');
    const newSafeDir = path.join(root, 'new-appdata');
    const legacySnapDir = path.join(legacyDir, 'dev-backups', projectId, '20260101-120000-000-leg1');
    const foreignDir = path.join(legacyDir, 'dev-backups', projectId, 'not-a-snapshot');
    fs.mkdirSync(path.join(legacySnapDir, 'files'), { recursive: true });
    fs.mkdirSync(foreignDir, { recursive: true });
    fs.writeFileSync(path.join(foreignDir, 'keep.txt'), 'foreign-file');
    fs.writeFileSync(path.join(legacySnapDir, 'files', 'package.json'), '{"name":"legacy"}');
    fs.writeFileSync(
      path.join(legacySnapDir, 'snapshot.json'),
      JSON.stringify({
        id: '20260101-120000-000-leg1',
        projectId,
        projectName: 'SoftwareKatalogApp',
        projectPath: projectDir,
        createdAt: 1000,
        reason: 'manual',
        manager: 'npm',
        label: 'Legacy snap',
        files: [{ name: 'package.json', size: 17, sha256: 'abc' }],
        gitDirtyWarning: false,
        gitDirtyCount: 0,
      })
    );

    const migratedSvc = createDevBackupService({
      getDataFolderFn: () => newSafeDir,
      getLegacyDataFolderFn: () => legacyDir,
      getProjectFn: projSvc.getDevProject,
    });

    const migratedList = await migratedSvc.listProjectBackups(projectId);
    assert.equal(migratedList.success, true);
    assert.equal(migratedList.snapshots.length, 1);
    assert.equal(migratedList.snapshots[0].id, '20260101-120000-000-leg1');
    assert.equal(
      fs.existsSync(path.join(newSafeDir, 'dev-backups', projectId, '20260101-120000-000-leg1', 'snapshot.json')),
      true
    );
    assert.equal(fs.existsSync(legacySnapDir), false);
    // Fremde Datei darf niemals angefasst/verschoben werden
    assert.equal(fs.existsSync(path.join(foreignDir, 'keep.txt')), true);
  });
});
