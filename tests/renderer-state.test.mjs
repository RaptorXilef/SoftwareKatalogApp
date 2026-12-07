import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import {
  applyAuthStatus,
  applyDefaultSortModesFromSettings,
  buildBundleItemPolicyPkg,
  evaluateItemPolicy,
  getActiveFilterMode,
  getActiveOriginFilter,
  getActiveSortMode,
  getActiveTag,
  getCatalogItemById,
  getCatalogViewMode,
  getItemById,
  getItemStatus,
  getSelectedDevProject,
  getSelectedIdsForTab,
  getTabCounts,
  getTotalDevPendingUpdates,
  getUpdateScope,
  getUsableProviders,
  getVisibleBundleItems,
  getVisibleBundles,
  isDevTabEnabled,
  isItemNew,
  isItemVisibleForTab,
  isProviderUsable,
  resetDevWorkspaceForProject,
  setActiveFilterMode,
  setActiveOriginFilter,
  setActiveSortMode,
  setActiveTag,
  setDevScanResult,
  setInstalledApps,
  setUpdateScope,
  state,
} from '../src/renderer/state.ts';
import { createDefaultAccessPolicy } from '../src/shared/policy-logic.ts';

function resetRendererState() {
  state.appVersion = '';
  state.catalog = [];
  state.installedApps = [];
  state.packages = [];
  state.bundles = [];
  state.ignoredUpdates = [];
  state.providers = [];
  state.settings = {};
  state.favorites = [];
  state.availableHiddenCats = [];
  state.activeTab = 'updates';
  state.updateScope = 'installed';
  state.originFilters = { updates: 'all', installed: 'all' };
  state.sortModes = { updates: 'az', installed: 'az', archive: 'az' };
  state.filterModes = { updates: 'all', installed: 'all', archive: 'all' };
  state.activeTags = { updates: null, installed: null, archive: null };
  state.selectedUpdateIds.clear();
  state.selectedInstalledIds.clear();
  state.selectedArchiveIds.clear();
  state.pcIconCache.clear();
  state.pcIconTried.clear();
  state.devProjects = [];
  state.devSelectedProjectId = null;
  state.devScanByProjectId = {};
  resetDevWorkspaceForProject(null);
  applyAuthStatus({
    enabled: false,
    isAuthenticated: false,
    username: '',
    authenticatedUser: '',
    sessionTimeoutMinutes: 0,
    lastActivityAt: null,
    policyPath: '',
    configuredPolicyPath: '',
    defaultPolicyPath: '',
    pathSource: 'default',
    isHklmLocked: false,
    hklmPolicyPath: '',
    isReadOnlyPolicy: false,
    policyExists: false,
    integrityValid: true,
    integrityWarning: '',
    integrityChecksum: '',
    platformSupportedForHklm: true,
    accessPolicy: createDefaultAccessPolicy(),
  });
}

describe('renderer/state: selectors, filters, sort modes, and tab counts', () => {
  beforeEach(() => {
    resetRendererState();
  });

  it('resolves catalog and unified items via getItemById and getCatalogItemById', () => {
    state.catalog = [
      {
        id: 'arch-vlc',
        name: 'VLC Media Player',
        packageManager: 'winget',
        packageId: 'VideoLAN.VLC',
        lastFiles: ['vlc-3.0.21-win64.exe'],
      },
    ];
    setInstalledApps([
      {
        id: 'pc-vlc',
        name: 'VLC Media Player',
        packageManager: 'winget',
        packageId: 'VideoLAN.VLC',
        installedVersion: '3.0.20',
        availableVersion: '3.0.21',
        hasUpdate: true,
      },
    ]);

    const unified = getItemById('arch-vlc');
    const raw = getCatalogItemById('arch-vlc');
    assert.ok(unified);
    assert.ok(raw);
    assert.equal(unified.name, 'VLC Media Player');
    assert.equal(getItemStatus(unified).hasAnyUpdate, true);
    assert.equal(getItemById('does-not-exist'), null);
    assert.equal(getCatalogItemById(null), null);
  });

  it('tracks per-tab sort, filter, origin, tag, and selection sets cleanly', () => {
    state.activeTab = 'updates';
    setActiveSortMode('updates');
    setActiveOriginFilter('winget');
    setActiveFilterMode('webupdate');
    setActiveTag('Media');
    getSelectedIdsForTab().add('pkg-1');

    assert.equal(getActiveSortMode(), 'updates');
    assert.equal(getActiveOriginFilter(), 'winget');
    assert.equal(getActiveFilterMode(), 'webupdate');
    assert.equal(getActiveTag(), 'Media');
    assert.equal(state.selectedUpdateIds.has('pkg-1'), true);

    state.activeTab = 'archive';
    assert.equal(getActiveSortMode(), 'az');
    assert.equal(getActiveOriginFilter(), 'all');
    setActiveFilterMode('invalid-mode');
    assert.equal(getActiveFilterMode(), 'all');
    getSelectedIdsForTab().add('arch-1');
    assert.equal(state.selectedArchiveIds.has('arch-1'), true);
    assert.equal(state.selectedUpdateIds.has('arch-1'), false);

    applyDefaultSortModesFromSettings({
      defaultSortModes: { updates: 'webarchive', installed: 'updates', archive: 'newest' },
    });
    assert.equal(state.sortModes.updates, 'webarchive');
    assert.equal(state.sortModes.installed, 'updates');
    assert.equal(state.sortModes.archive, 'newest');
  });

  it('computes tab counts including dev projects, bundles, and provider usability', () => {
    state.providers = [
      {
        id: 'winget',
        name: 'Winget',
        enabled: true,
        availability: { available: true, version: '1.9', error: null },
        capabilities: { search: true },
      },
      {
        id: 'scoop',
        name: 'Scoop',
        enabled: false,
        availability: { available: false, version: null, error: 'missing' },
        capabilities: { search: true },
      },
    ];
    assert.equal(isProviderUsable('winget'), true);
    assert.equal(isProviderUsable('scoop'), false);
    assert.deepEqual(
      getUsableProviders({ capability: 'search' }).map((p) => p.id),
      ['winget']
    );

    state.catalog = [
      {
        id: 'arch-7zip',
        name: '7-Zip',
        packageManager: 'winget',
        packageId: '7zip.7zip',
        lastFiles: ['7z2408-x64.exe'],
        webVersion: '24.09',
      },
    ];
    setInstalledApps([
      {
        id: 'pc-7zip',
        name: '7-Zip',
        packageManager: 'winget',
        packageId: '7zip.7zip',
        installedVersion: '24.08',
        availableVersion: '24.09',
        hasUpdate: true,
      },
      {
        id: 'pc-scoop-app',
        name: 'Hidden Scoop Tool',
        source: 'scoop',
        packageManager: 'scoop',
        packageId: 'hidden-tool',
        installedVersion: '1.0.0',
      },
    ]);
    state.bundles = [
      {
        id: 'bundle-base',
        name: 'Base',
        description: '',
        icon: '📦',
        createdAt: 1,
        updatedAt: 1,
        items: [
          { order: 1, source: 'archive', refId: 'arch-7zip', packageId: '7zip.7zip', name: '7-Zip', optional: false },
        ],
      },
    ];
    state.devProjects = [
      {
        id: 'dev-1',
        name: 'App',
        path: 'C:\\Projects\\App',
        icon: { kind: 'preset', value: 'terminal' },
        notes: '',
        createdAt: 1,
        updatedAt: 1,
        lastScannedAt: null,
      },
    ];

    setUpdateScope('both');
    assert.equal(getUpdateScope(), 'both');
    assert.equal(isDevTabEnabled(), true);
    assert.equal(getCatalogViewMode(), 'cards');

    const counts = getTabCounts();
    assert.equal(counts.updates, 1);
    assert.equal(counts.installed, 1);
    assert.equal(counts.archive, 1);
    assert.equal(counts.bundles, 1);
    assert.equal(counts.dev, 1);
  });

  it('evaluates access policies for tabs and bundle items', () => {
    const policy = createDefaultAccessPolicy();
    policy.enabled = true;
    policy.scopeMode = 'shared';
    policy.shared.listType = 'whitelist';
    policy.shared.entries = [{ matchType: 'packageId', value: '7zip.7zip', label: '7-Zip', executionMode: 'inherit' }];
    applyAuthStatus({ enabled: true, isAuthenticated: false, accessPolicy: policy });

    const allowedEntry = buildBundleItemPolicyPkg({ source: 'winget', packageId: '7zip.7zip', name: '7-Zip' });
    const blockedEntry = buildBundleItemPolicyPkg({ source: 'winget', packageId: 'Other.App', name: 'Other' });
    assert.equal(evaluateItemPolicy(allowedEntry, 'view').visible, true);
    assert.equal(evaluateItemPolicy(blockedEntry, 'view').visible, false);
    assert.equal(isItemVisibleForTab(allowedEntry, 'updates'), true);
    assert.equal(isItemVisibleForTab(blockedEntry, 'updates'), false);

    state.bundles = [
      {
        id: 'bundle-mixed',
        name: 'Mixed',
        description: '',
        icon: '📦',
        createdAt: 1,
        updatedAt: 1,
        items: [
          { order: 1, source: 'winget', refId: '', packageId: '7zip.7zip', name: '7-Zip', optional: false },
          { order: 2, source: 'winget', refId: '', packageId: 'Other.App', name: 'Other', optional: false },
        ],
      },
    ];
    assert.equal(getVisibleBundleItems(state.bundles[0]).length, 1);
    assert.equal(getVisibleBundles().length, 1);
  });

  it('manages dev project scan results, pending update totals, and new badge checks', () => {
    state.devProjects = [
      {
        id: 'proj-a',
        name: 'Proj A',
        path: 'C:\\Dev\\A',
        icon: { kind: 'preset', value: 'terminal' },
        notes: '',
        createdAt: 1,
        updatedAt: 1,
        lastScannedAt: null,
      },
    ];
    resetDevWorkspaceForProject('proj-a');
    assert.equal(getSelectedDevProject()?.id, 'proj-a');

    setDevScanResult('proj-a', {
      success: true,
      updates: [
        { name: 'vite', manager: 'npm' },
        { name: 'biome', manager: 'npm' },
      ],
    });
    assert.equal(getTotalDevPendingUpdates(), 2);

    // Preserves previously checked updates when re-scanning without update check
    setDevScanResult('proj-a', { success: true, updates: [] }, { checkedUpdates: false });
    assert.equal(getTotalDevPendingUpdates(), 2);

    state.settings = { newBadgeDays: 14 };
    assert.equal(isItemNew({ updatedAt: Date.now() - 1000 }), true);
    assert.equal(isItemNew({ updatedAt: Date.now() - 30 * 24 * 60 * 60 * 1000 }), false);
    assert.equal(isItemNew(null), false);
  });
});
