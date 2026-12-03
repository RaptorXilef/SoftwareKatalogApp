import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createUpdateQueueExecutor, evaluateQueueAccessPolicy } from '../src/main/update-queue-executor.ts';
import {
  getBundleEditorArchiveCandidates,
  getKnownProviderPackages,
  mergeProviderEditorResults,
} from '../src/shared/bundles-logic.ts';
import { evaluatePackagePolicy } from '../src/shared/policy-logic.ts';
import { createUpdateQueueManager } from '../src/shared/update-queue-core.ts';

function createBasePolicyEvaluator(policy = null, isAdmin = false) {
  const effectivePolicy = policy || {
    enabled: false,
    applyToAdmin: false,
    scopeMode: 'shared',
    shared: { listType: 'none', defaultExecutionMode: 'allow-interactive', entries: [] },
    updates: { listType: 'none', defaultExecutionMode: 'allow-interactive', entries: [] },
    install: { listType: 'none', defaultExecutionMode: 'allow-interactive', entries: [] },
  };
  /**
   * @param {import('../src/shared/policy-logic.ts').PolicyPackageSubject | Record<string, unknown> | null | undefined} pkg
   * @param {import('../src/shared/policy-logic.ts').PolicyAction} [action]
   */
  return (pkg, action = 'update') => evaluatePackagePolicy(pkg, action, effectivePolicy, isAdmin);
}

describe('update-queue-core: uninstallFirst (clean reinstall)', () => {
  it('defaults uninstallFirst to false and propagates uninstallFirst + uninstall strings in interactive and silent modes', async () => {
    const executed = [];
    const manager = createUpdateQueueManager({
      executor: async (entry) => {
        executed.push(entry);
        return { success: true };
      },
    });

    manager.enqueueUpdates([{ itemId: 'pkg-normal', name: 'NormalApp', packageManager: 'winget', packageId: 'V.N' }]);
    await manager.waitUntilIdle();
    assert.equal(executed[0].uninstallFirst, false);
    assert.equal(executed[0].uninstallBeforeUpdate, false);

    const res = manager.enqueueUpdates(
      [
        {
          itemId: 'pkg-interactive',
          name: 'TestTool A',
          packageManager: 'winget',
          packageId: 'Vendor.TestToolA',
          isInstalled: true,
          uninstallString: '"C:\\Program Files\\TestToolA\\unins000.exe"',
          quietUninstallString: '"C:\\Program Files\\TestToolA\\unins000.exe" /VERYSILENT',
        },
      ],
      { silent: false, forceInteractive: true, uninstallFirst: true }
    );
    assert.equal(res.success, true);
    assert.equal(res.added, 1);

    await manager.waitUntilIdle();

    assert.equal(executed.length, 2);
    assert.equal(executed[1].uninstallFirst, true);
    assert.equal(executed[1].uninstallBeforeUpdate, true);
    assert.equal(executed[1].mode, 'interactive');
    assert.equal(executed[1].uninstallString, '"C:\\Program Files\\TestToolA\\unins000.exe"');
    assert.equal(executed[1].quietUninstallString, '"C:\\Program Files\\TestToolA\\unins000.exe" /VERYSILENT');
    assert.equal(manager.getQueueState().history[0]?.detail, 'Erfolgreich neu installiert');

    // Legacy alias uninstallBeforeUpdate remains supported
    manager.enqueueUpdates(
      [
        {
          itemId: 'pkg-silent',
          name: 'TestTool B',
          packageManager: 'winget',
          packageId: 'Vendor.TestToolB',
          isInstalled: true,
        },
      ],
      { silent: true, uninstallBeforeUpdate: true }
    );
    await manager.waitUntilIdle();

    assert.equal(executed.length, 3);
    assert.equal(executed[2].uninstallFirst, true);
    assert.equal(executed[2].uninstallBeforeUpdate, true);
    assert.equal(executed[2].mode, 'silent');
  });

  it('enforces interactive mode on adware-protected items even when uninstallFirst + silent is requested', async () => {
    const executed = [];
    const manager = createUpdateQueueManager({
      executor: async (entry) => {
        executed.push(entry);
        return { success: true };
      },
    });

    manager.enqueueUpdates(
      [
        {
          itemId: 'pkg-adware',
          name: 'ProtectedTool',
          packageManager: 'winget',
          packageId: 'Vendor.ProtectedTool',
          isInstalled: true,
          installMode: 'interactive-required',
        },
      ],
      { silent: true, uninstallFirst: true }
    );
    await manager.waitUntilIdle();

    assert.equal(executed.length, 1);
    assert.equal(executed[0].uninstallFirst, true);
    assert.equal(executed[0].interactiveRequired, true);
    assert.equal(executed[0].mode, 'interactive');
  });
});

describe('update-queue-executor: atomarer uninstallFirst-Ablauf (Provider, Archiv, Policy)', () => {
  it('ruft nach erfolgreicher Deinstallation gezielt provider.install({ upgrade: false }) statt provider.upgrade auf', async () => {
    const calls = [];
    const executor = createUpdateQueueExecutor({
      getConfig: () => ({ archiveSaveMode: 'none', strictOriginLock: true, providerPriority: ['winget'] }),
      loadCatalogWithLiveStatus: () => [],
      evaluatePackageAccess: createBasePolicyEvaluator(),
      getProvider: (id) =>
        id === 'winget'
          ? {
              id: 'winget',
              name: 'Winget',
              capabilities: { install: true, supportsArchiveDownload: false },
              upgrade: async (pkgId, opts) => {
                calls.push({ step: 'upgrade', pkgId, opts });
                return { success: true };
              },
              install: async (pkgId, opts) => {
                calls.push({ step: 'install', pkgId, opts });
                return { success: true };
              },
            }
          : null,
      downloadWebUpdate: async () => ({ success: false }),
      executeAndVerifyInstaller: async () => ({ success: false }),
      uninstallSoftware: async (params) => {
        calls.push({ step: 'uninstall', params });
        return { success: true };
      },
      isAdminSessionActive: () => false,
    });

    const manager = createUpdateQueueManager({ executor });
    manager.enqueueUpdates(
      [
        {
          itemId: 'pc-vlc',
          name: 'VLC Media Player',
          inArchive: false,
          isInstalled: true,
          packageManager: 'winget',
          packageId: 'VideoLAN.VLC',
          toVersion: '3.0.21',
          uninstallString: '"C:\\Program Files\\VideoLAN\\VLC\\uninstall.exe"',
          quietUninstallString: '"C:\\Program Files\\VideoLAN\\VLC\\uninstall.exe" /S',
        },
      ],
      { silent: true, uninstallFirst: true }
    );

    const state = await manager.waitUntilIdle();
    assert.equal(state.completedCount, 1);
    assert.equal(state.failedCount, 0);
    assert.deepEqual(
      calls.map((c) => c.step),
      ['uninstall', 'install']
    );
    assert.equal(calls[0].params.packageManager, 'winget');
    assert.equal(calls[0].params.packageId, 'VideoLAN.VLC');
    assert.equal(calls[0].params.silent, true);
    assert.equal(calls[0].params.useJob, false);
    assert.equal(calls[1].pkgId, 'VideoLAN.VLC');
    assert.equal(calls[1].opts.upgrade, false);
    assert.equal(calls[1].opts.silent, true);
    assert.equal(calls[1].opts.targetVersion, '3.0.21');
  });

  it('bricht bei fehlgeschlagener oder abgebrochener Deinstallation sofort ab und fuehrt keine Neuinstallation aus', async () => {
    for (const uninstallOutcome of [
      { success: false, error: 'Uninstaller exit code 1603' },
      { success: false, canceled: true },
    ]) {
      const calls = [];
      const executor = createUpdateQueueExecutor({
        getConfig: () => ({ archiveSaveMode: 'none' }),
        loadCatalogWithLiveStatus: () => [],
        evaluatePackageAccess: createBasePolicyEvaluator(),
        getProvider: () => ({
          id: 'winget',
          name: 'Winget',
          capabilities: { install: true },
          upgrade: async () => {
            calls.push('upgrade');
            return { success: true };
          },
          install: async () => {
            calls.push('install');
            return { success: true };
          },
        }),
        downloadWebUpdate: async () => ({ success: true }),
        executeAndVerifyInstaller: async () => {
          calls.push('archive-install');
          return { success: true };
        },
        uninstallSoftware: async () => {
          calls.push('uninstall');
          return uninstallOutcome;
        },
        isAdminSessionActive: () => false,
      });

      const manager = createUpdateQueueManager({ executor });
      manager.enqueueUpdates(
        [
          {
            itemId: 'pc-fail',
            name: 'FailApp',
            inArchive: false,
            isInstalled: true,
            packageManager: 'winget',
            packageId: 'Vendor.FailApp',
          },
        ],
        { silent: false, forceInteractive: true, uninstallFirst: true }
      );

      const finalState = await manager.waitUntilIdle();
      assert.deepEqual(calls, ['uninstall']);
      if (uninstallOutcome.canceled) {
        assert.equal(finalState.canceledCount, 1);
        assert.equal(finalState.failedCount, 0);
      } else {
        assert.equal(finalState.failedCount, 1);
        assert.equal(finalState.completedCount, 0);
      }
    }
  });

  it('laedt bei Archiv-Setups zuerst das Online-Update herunter, deinstalliert dann und ruft executeAndVerifyInstaller mit action: install auf', async () => {
    const calls = [];
    const catalogItem = {
      id: 'arch-7zip',
      name: '7-Zip',
      path: 'C:\\Archive\\7-Zip',
      lastFiles: ['C:\\Archive\\7-Zip\\7z2408-x64.exe'],
      isInstalled: true,
      webVersion: '24.09',
      webSourceType: 'winget',
      packageManager: 'winget',
      packageId: '7zip.7zip',
      wingetId: '7zip.7zip',
      installMode: 'interactive',
    };

    const executor = createUpdateQueueExecutor({
      getConfig: () => ({ archiveSaveMode: 'none', strictOriginLock: true }),
      loadCatalogWithLiveStatus: () => [catalogItem],
      evaluatePackageAccess: createBasePolicyEvaluator(),
      getProvider: () => null,
      downloadWebUpdate: async (item) => {
        calls.push({ step: 'download', id: item.id });
        return { success: true, filePath: 'C:\\Archive\\7-Zip\\7z2409-x64.exe', version: '24.09' };
      },
      uninstallSoftware: async (params) => {
        calls.push({ step: 'uninstall', params });
        return { success: true };
      },
      executeAndVerifyInstaller: async (params) => {
        calls.push({ step: 'installer', params });
        return { success: true };
      },
      isAdminSessionActive: () => false,
    });

    const manager = createUpdateQueueManager({ executor });
    manager.enqueueUpdates(
      [
        {
          itemId: 'arch-7zip',
          name: '7-Zip',
          inArchive: true,
          isInstalled: true,
          hasWebUpdate: true,
          packageManager: 'winget',
          packageId: '7zip.7zip',
          toVersion: '24.09',
        },
      ],
      { silent: false, forceInteractive: true, uninstallFirst: true }
    );

    const finalState = await manager.waitUntilIdle();
    assert.equal(finalState.completedCount, 1);
    assert.deepEqual(
      calls.map((c) => c.step),
      ['download', 'uninstall', 'installer']
    );
    assert.equal(calls[1].params.silent, false);
    assert.equal(calls[1].params.useJob, false);
    assert.equal(calls[2].params.action, 'install');
    assert.equal(calls[2].params.sourcePath, 'C:\\Archive\\7-Zip\\7z2409-x64.exe');
    assert.equal(calls[2].params.allowSilent, false);
  });

  it('deinstalliert NICHT, wenn der vorherige Archiv-Online-Download fehlschlaegt', async () => {
    const calls = [];
    const catalogItem = {
      id: 'arch-dl-fail',
      name: 'AppDlFail',
      lastFiles: ['C:\\Archive\\App\\setup_1.0.exe'],
      isInstalled: true,
      webSourceType: 'winget',
      wingetId: 'Vendor.AppDlFail',
    };

    const executor = createUpdateQueueExecutor({
      getConfig: () => ({ archiveSaveMode: 'none' }),
      loadCatalogWithLiveStatus: () => [catalogItem],
      evaluatePackageAccess: createBasePolicyEvaluator(),
      getProvider: () => null,
      downloadWebUpdate: async () => {
        calls.push('download');
        return { success: false, error: 'Network timeout' };
      },
      uninstallSoftware: async () => {
        calls.push('uninstall');
        return { success: true };
      },
      executeAndVerifyInstaller: async () => {
        calls.push('installer');
        return { success: true };
      },
      isAdminSessionActive: () => false,
    });

    const manager = createUpdateQueueManager({ executor });
    manager.enqueueUpdates(
      [
        {
          itemId: 'arch-dl-fail',
          name: 'AppDlFail',
          inArchive: true,
          isInstalled: true,
          hasWebUpdate: true,
          packageManager: 'winget',
          packageId: 'Vendor.AppDlFail',
        },
      ],
      { silent: true, uninstallFirst: true }
    );

    const finalState = await manager.waitUntilIdle();
    assert.equal(finalState.failedCount, 1);
    assert.deepEqual(calls, ['download']);
  });

  it('respektiert strictOriginLock fuer isolierte Provider (z. B. scoop) bei uninstallFirst', async () => {
    const calls = [];
    /** @type {import('../src/shared/ipc-contract.ts').CatalogItem} */
    const catalogItem = {
      id: 'arch-jq',
      name: 'jq',
      lastFiles: ['C:\\Archive\\jq\\jq-1.7.exe'],
      isInstalled: true,
      packageManager: 'scoop',
      packageId: 'jq',
      providerBindings: [
        {
          provider: 'scoop',
          packageId: 'jq',
          latestVersion: '1.7.1',
          installedViaThisProvider: true,
          confidence: 1,
          origin: 'installed',
          checkedAt: 1,
        },
      ],
    };

    const executor = createUpdateQueueExecutor({
      getConfig: () => ({
        archiveSaveMode: 'none',
        strictOriginLock: true,
        providerPriority: ['winget', 'scoop'],
        enabledProviders: ['archive', 'winget', 'scoop'],
      }),
      loadCatalogWithLiveStatus: () => [catalogItem],
      evaluatePackageAccess: createBasePolicyEvaluator(),
      getProvider: (id) =>
        id === 'scoop'
          ? {
              id: 'scoop',
              name: 'Scoop',
              capabilities: { install: true },
              install: async (pkgId, opts) => {
                calls.push({ step: 'scoop-install', pkgId, opts });
                return { success: true };
              },
            }
          : null,
      downloadWebUpdate: async () => ({ success: true }),
      executeAndVerifyInstaller: async () => {
        calls.push({ step: 'archive-installer' });
        return { success: true };
      },
      uninstallSoftware: async (params) => {
        calls.push({ step: 'uninstall', params });
        return { success: true };
      },
      isAdminSessionActive: () => false,
    });

    const manager = createUpdateQueueManager({ executor });
    manager.enqueueUpdates(
      [
        {
          itemId: 'arch-jq',
          name: 'jq',
          inArchive: true,
          isInstalled: true,
          packageManager: 'scoop',
          packageId: 'jq',
          lockedToOriginProvider: 'scoop',
          providerBindings: catalogItem.providerBindings,
        },
      ],
      { silent: true, uninstallFirst: true }
    );

    const finalState = await manager.waitUntilIdle();
    assert.equal(finalState.completedCount, 1);
    assert.deepEqual(
      calls.map((c) => c.step),
      ['uninstall', 'scoop-install']
    );
    assert.equal(calls[0].params.packageManager, 'scoop');
    assert.equal(calls[0].params.packageId, 'jq');
    assert.equal(calls[1].opts.upgrade, false);
  });

  it('prueft Policy fuer update UND install sowie Adware-Konflikte vor jeder Deinstallation', async () => {
    const separatePolicy = {
      enabled: true,
      applyToAdmin: false,
      scopeMode: 'separate',
      shared: { listType: 'none', defaultExecutionMode: 'allow-interactive', entries: [] },
      updates: { listType: 'none', defaultExecutionMode: 'allow-interactive', entries: [] },
      install: {
        listType: 'blacklist',
        defaultExecutionMode: 'allow-interactive',
        entries: [
          { matchType: 'packageId', value: 'Vendor.BlockedInstall', label: 'Blocked', executionMode: 'inherit' },
        ],
      },
    };

    const calls = [];
    const executor = createUpdateQueueExecutor({
      getConfig: () => ({ archiveSaveMode: 'none' }),
      loadCatalogWithLiveStatus: () => [],
      evaluatePackageAccess: createBasePolicyEvaluator(separatePolicy, false),
      getProvider: () => ({
        id: 'winget',
        name: 'Winget',
        capabilities: { install: true },
        install: async () => {
          calls.push('install');
          return { success: true };
        },
      }),
      downloadWebUpdate: async () => ({ success: true }),
      executeAndVerifyInstaller: async () => ({ success: true }),
      uninstallSoftware: async () => {
        calls.push('uninstall');
        return { success: true };
      },
      isAdminSessionActive: () => false,
    });

    const blockedRes = await executor(
      {
        queueId: 'q-1',
        itemId: 'pkg-1',
        name: 'Blocked Install App',
        icon: null,
        fromVersion: '1.0',
        toVersion: '2.0',
        mode: 'interactive',
        source: 'winget',
        status: 'running',
        detail: '',
        interactiveRequired: false,
        uninstallFirst: true,
        uninstallBeforeUpdate: true,
        uninstallString: '',
        quietUninstallString: '',
        inArchive: false,
        isInstalled: true,
        packageManager: 'winget',
        packageId: 'Vendor.BlockedInstall',
        hasWebUpdate: true,
        hasArchiveUpdate: false,
        installMode: 'interactive',
        forceSilent: false,
        archiveSaveSpec: null,
        pinnedProvider: null,
        lockedToOriginProvider: null,
        activeProviderResolution: null,
        providerBindings: [],
      },
      { signal: new AbortController().signal, onProgress: () => {} }
    );

    assert.equal(blockedRes.success, false);
    assert.equal(blockedRes.policyBlocked, true);
    assert.deepEqual(calls, []);

    // Adware conflict under silent-only policy blocks before uninstall
    const silentOnlyPolicy = {
      enabled: true,
      applyToAdmin: false,
      scopeMode: 'shared',
      shared: { listType: 'none', defaultExecutionMode: 'silent-only', entries: [] },
      updates: { listType: 'none', defaultExecutionMode: 'silent-only', entries: [] },
      install: { listType: 'none', defaultExecutionMode: 'silent-only', entries: [] },
    };
    const adwareCheck = evaluateQueueAccessPolicy(
      {
        id: 'adware-app',
        name: 'Protected Installer',
        packageManager: 'winget',
        packageId: 'Vendor.Protected',
        installMode: 'interactive-required',
        interactiveRequired: true,
      },
      {
        uninstallFirst: true,
        evaluatePackageAccess: createBasePolicyEvaluator(silentOnlyPolicy, false),
      }
    );
    assert.equal(adwareCheck.allowed, false);
    assert.equal(adwareCheck.adwareConflict, true);
  });
});

describe('bundles-logic: homepage-Durchreichung in BundleEditorCandidate', () => {
  it('propagates homepage consistently across archive, known provider, and merged remote candidates', () => {
    const archiveCandidates = getBundleEditorArchiveCandidates([
      {
        id: 'arch-1',
        name: '7-Zip',
        mainCategory: 'Packer',
        homepage: 'https://www.7-zip.org/',
      },
    ]);
    assert.equal(archiveCandidates[0]?.homepage, 'https://www.7-zip.org/');

    const knownCandidates = getKnownProviderPackages(
      [
        {
          name: 'VLC',
          packageManager: 'winget',
          packageId: 'VideoLAN.VLC',
          isInstalled: true,
          homepage: 'https://www.videolan.org/',
        },
      ],
      { providerId: 'winget' }
    );
    assert.equal(knownCandidates[0]?.homepage, 'https://www.videolan.org/');

    const merged = mergeProviderEditorResults({
      knownPackages: knownCandidates,
      remoteResults: [
        { packageId: 'VideoLAN.VLC', name: 'VLC Media Player' },
        { packageId: 'Git.Git', name: 'Git', homepage: 'https://git-scm.com/' },
      ],
      providerId: 'winget',
    });
    assert.equal(merged.find((m) => m.packageId === 'VideoLAN.VLC')?.homepage, 'https://www.videolan.org/');
    assert.equal(merged.find((m) => m.packageId === 'Git.Git')?.homepage, 'https://git-scm.com/');
  });
});
