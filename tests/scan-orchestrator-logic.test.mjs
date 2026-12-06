import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  executeScanMode,
  reconcileArchiveInstalledVersions,
  SCAN_MODES,
} from '../src/shared/scan-orchestrator-logic.ts';
import { buildUnifiedPackages, getPackageStatus } from '../src/shared/unified-packages.ts';

function createTrackedDeps() {
  const calls = [];
  return {
    calls,
    deps: {
      ensureProvidersChecked: async () => {
        calls.push({ fn: 'ensureProvidersChecked' });
      },
      runArchiveScan: async (archiveMode) => {
        calls.push({ fn: 'runArchiveScan', archiveMode });
        return { success: true };
      },
      scanInstalled: async (opts) => {
        calls.push({ fn: 'scanInstalled', opts });
        return { success: true, programs: [], stats: { total: 12, updatesAvailable: opts?.online ? 2 : 0 } };
      },
      scanLocalVersions: async (opts) => {
        calls.push({ fn: 'scanLocalVersions', opts });
        return { success: true, count: 4 };
      },
      checkWebVersions: async (opts) => {
        calls.push({ fn: 'checkWebVersions', opts });
        return { success: true, count: 3 };
      },
      checkOnlineProviderUpgrades: async (opts) => {
        calls.push({ fn: 'checkOnlineProviderUpgrades', opts });
        return { success: true, stats: { updatesAvailable: 2 } };
      },
      reloadUI: async () => {
        calls.push({ fn: 'reloadUI' });
      },
    },
  };
}

describe('scan-orchestrator-logic: Strikte Isolation der 4 Scan-Modi', () => {
  it('Nur PC (pc-only) loest keinerlei Online-Update-Suche, keinen Web-Updater, keinen Auto-Resolver und keinen Archiv-Scan aus', async () => {
    const { calls, deps } = createTrackedDeps();
    const res = await executeScanMode(SCAN_MODES.PC_ONLY, deps);

    assert.equal(res.mode, 'pc-only');
    assert.equal(res.pcRes.success, true);

    const calledNames = calls.map((c) => c.fn);
    assert.equal(calledNames.includes('checkWebVersions'), false);
    assert.equal(calledNames.includes('checkOnlineProviderUpgrades'), false);
    assert.equal(calledNames.includes('runArchiveScan'), false);

    const installedCall = calls.find((c) => c.fn === 'scanInstalled');
    assert.ok(installedCall);
    assert.deepEqual(installedCall.opts, { silent: false, online: false });
    assert.ok(calls.some((c) => c.fn === 'scanLocalVersions'));
    assert.ok(calls.some((c) => c.fn === 'reloadUI'));
  });

  it('Nur Archiv (archive-only) ruft weder Online-Update-Funktionen noch PC-Scans auf', async () => {
    const { calls, deps } = createTrackedDeps();
    const res = await executeScanMode(SCAN_MODES.ARCHIVE_ONLY, { ...deps, archiveMode: 'smart' });

    assert.equal(res.mode, 'archive-only');
    assert.equal(res.archiveRes.success, true);

    const calledNames = calls.map((c) => c.fn);
    assert.deepEqual(calledNames, ['runArchiveScan', 'reloadUI']);
    assert.equal(calls[0].archiveMode, 'smart');
  });

  it('Nur Online (online-only) fuehrt nur Web-Updater inkl. Auto-Resolver und Provider-Upgrades aus - ohne Archiv- oder Voll-PC-Scan', async () => {
    const { calls, deps } = createTrackedDeps();
    const res = await executeScanMode(SCAN_MODES.ONLINE_ONLY, deps);

    assert.equal(res.mode, 'online-only');
    assert.equal(res.webRes.count, 3);
    assert.equal(res.onlineProviderRes.stats.updatesAvailable, 2);

    const calledNames = calls.map((c) => c.fn);
    assert.equal(calledNames.includes('runArchiveScan'), false);
    assert.equal(calledNames.includes('scanInstalled'), false);
    assert.equal(calledNames.includes('scanLocalVersions'), false);

    const webCall = calls.find((c) => c.fn === 'checkWebVersions');
    assert.ok(webCall);
    assert.deepEqual(webCall.opts, { runAutoResolve: true });
    assert.ok(calls.some((c) => c.fn === 'checkOnlineProviderUpgrades'));
    assert.ok(calls.some((c) => c.fn === 'reloadUI'));
  });

  it('Auf Updates pruefen (all) fuehrt Archiv -> frischen Voll-PC-Scan -> lokale Versionen & Web-Updater -> UI-Reload in sauberer Reihenfolge aus', async () => {
    const { calls, deps } = createTrackedDeps();
    const res = await executeScanMode(SCAN_MODES.ALL, { ...deps, archiveMode: 'smart' });

    assert.equal(res.mode, 'all');
    assert.equal(res.archiveRes.success, true);
    assert.equal(res.pcRes.success, true);
    assert.equal(res.webRes.count, 3);

    const calledNames = calls.map((c) => c.fn);
    assert.ok(calledNames.includes('ensureProvidersChecked'));
    assert.ok(calledNames.includes('runArchiveScan'));
    assert.ok(calledNames.includes('scanInstalled'));
    assert.ok(calledNames.includes('checkWebVersions'));
    assert.ok(calledNames.includes('scanLocalVersions'));
    assert.ok(calledNames.includes('reloadUI'));

    // Reihenfolge: Archiv-Scan vor frischem PC-Scan, PC-Scan vor scanLocalVersions/checkWebVersions, reloadUI zuletzt
    assert.ok(calledNames.indexOf('runArchiveScan') < calledNames.indexOf('scanInstalled'));
    assert.ok(calledNames.indexOf('scanInstalled') < calledNames.indexOf('scanLocalVersions'));
    assert.ok(calledNames.indexOf('scanInstalled') < calledNames.indexOf('checkWebVersions'));
    assert.equal(calledNames[calledNames.length - 1], 'reloadUI');

    const installedCall = calls.find((c) => c.fn === 'scanInstalled');
    assert.deepEqual(installedCall.opts, { silent: false, online: true });

    const webCall = calls.find((c) => c.fn === 'checkWebVersions');
    assert.deepEqual(webCall.opts, { runAutoResolve: true });
  });

  it('bereinigt nach Voll-PC-Scan (all) deinstallierte Programme aus installedVersions und nimmt neu installierte Programme auf', async () => {
    const catalogBefore = [
      {
        id: 'arch-removed',
        name: 'Old App',
        path: 'OldApp',
        packageManager: 'winget',
        packageId: 'Vendor.OldApp',
        wingetId: 'Vendor.OldApp',
        webVersion: '2.0.0',
        isInstalled: false,
      },
      {
        id: 'arch-portable',
        name: 'Portable Tool',
        path: 'PortableTool',
        webVersion: '1.2.0',
        isInstalled: true,
      },
    ];

    // Frischer PC-Scan: Old App wurde deinstalliert, New App wurde neu installiert (mit Update)
    const freshPcPrograms = [
      {
        id: 'winget:vendor.newapp',
        name: 'New App',
        packageManager: 'winget',
        packageId: 'Vendor.NewApp',
        installedVersion: '1.0.0',
        availableVersion: '1.5.0',
        hasUpdate: true,
        archiveItemId: null,
        inArchive: false,
      },
    ];

    const reconciled = reconcileArchiveInstalledVersions({
      existingVersions: {
        'arch-removed': '1.0.0',
        'arch-portable': '1.0.0',
      },
      programs: freshPcPrograms,
      catalogItems: catalogBefore,
      verifiedMap: {
        'id:arch-removed': { reportedVersion: '1.0', verifiedVersion: '1.0.0', updatedAt: 1_700_000_000_000 },
        'pm:winget:vendor.oldapp': { reportedVersion: '1.0', verifiedVersion: '1.0.0', updatedAt: 1_700_000_000_000 },
      },
      pruneUninstalled: true,
    });

    assert.equal(reconciled.changed, true);
    assert.deepEqual(reconciled.removedIds, ['arch-removed']);
    assert.equal(reconciled.nextVersions['arch-removed'], undefined);
    assert.equal(reconciled.nextVersions['arch-portable'], '1.0.0');
    assert.ok(reconciled.staleVerifiedKeys.includes('id:arch-removed'));
    assert.ok(reconciled.staleVerifiedKeys.includes('pm:winget:vendor.oldapp'));

    // Nach Aktualisierung der live catalogItems: Old App hat kein verwaistes Update mehr, New App erscheint als Update
    const refreshedCatalog = catalogBefore.map((item) => ({
      ...item,
      installedVersion: reconciled.nextVersions[item.id] ?? null,
    }));
    const unified = buildUnifiedPackages({
      catalogItems: refreshedCatalog,
      installedApps: freshPcPrograms,
      providerPriority: ['winget'],
    });

    const oldPkg = unified.find((u) => u.id === 'arch-removed');
    assert.ok(oldPkg);
    assert.equal(oldPkg.isInstalled, false);
    assert.equal(oldPkg.installedVersion, null);
    assert.equal(getPackageStatus(oldPkg).hasInstalledUpdate, false);

    const newPkg = unified.find((u) => u.packageId === 'Vendor.NewApp');
    assert.ok(newPkg);
    assert.equal(newPkg.isInstalled, true);
    assert.equal(getPackageStatus(newPkg).hasInstalledUpdate, true);
  });

  it('ueberspringt Archiv-Schritte sauber, wenn kein Archiv-Pfad konfiguriert ist (hasArchive: false)', async () => {
    // 1. ALL: kein Archiv-Scan, kein scanLocalVersions, kein checkWebVersions - aber PC-Scan & reloadUI
    const allRun = createTrackedDeps();
    const allRes = await executeScanMode(SCAN_MODES.ALL, { ...allRun.deps, hasArchive: false });
    assert.equal(allRes.mode, 'all');
    assert.deepEqual(allRes.archiveRes, { success: true, skipped: true });
    assert.deepEqual(allRes.localRes, { success: true, count: 0, skipped: true });
    assert.deepEqual(allRes.webRes, { success: true, count: 0, skipped: true });
    assert.equal(allRes.pcRes.success, true);
    assert.deepEqual(
      allRun.calls.map((c) => c.fn),
      ['ensureProvidersChecked', 'scanInstalled', 'reloadUI']
    );

    // 2. PC_ONLY: kein scanLocalVersions
    const pcRun = createTrackedDeps();
    const pcRes = await executeScanMode(SCAN_MODES.PC_ONLY, { ...pcRun.deps, hasArchive: false });
    assert.equal(pcRes.mode, 'pc-only');
    assert.equal(pcRes.pcRes.success, true);
    assert.deepEqual(pcRes.localRes, { success: true, count: 0, skipped: true });
    assert.deepEqual(
      pcRun.calls.map((c) => c.fn),
      ['ensureProvidersChecked', 'scanInstalled', 'reloadUI']
    );

    // 3. ONLINE_ONLY: kein checkWebVersions, aber checkOnlineProviderUpgrades & reloadUI
    const onlineRun = createTrackedDeps();
    const onlineRes = await executeScanMode(SCAN_MODES.ONLINE_ONLY, { ...onlineRun.deps, hasArchive: false });
    assert.equal(onlineRes.mode, 'online-only');
    assert.deepEqual(onlineRes.webRes, { success: true, count: 0, skipped: true });
    assert.equal(onlineRes.onlineProviderRes.stats.updatesAvailable, 2);
    assert.deepEqual(
      onlineRun.calls.map((c) => c.fn),
      ['ensureProvidersChecked', 'checkOnlineProviderUpgrades', 'reloadUI']
    );

    // 4. ARCHIVE_ONLY: kein Scan, saubere noArchive-Rueckmeldung
    const archiveRun = createTrackedDeps();
    const archiveRes = await executeScanMode(SCAN_MODES.ARCHIVE_ONLY, { ...archiveRun.deps, hasArchive: false });
    assert.equal(archiveRes.mode, 'archive-only');
    assert.equal(archiveRes.archiveRes.success, false);
    assert.equal(archiveRes.archiveRes.skipped, true);
    assert.equal(archiveRes.archiveRes.noArchive, true);
    assert.deepEqual(archiveRun.calls, []);
  });
});
