import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  overlayLocalEnrichmentOnCatalogItem,
  persistArchiveMetaEnrichmentAsync,
  readLocalEnrichmentCacheAsync,
  syncLocalEnrichmentAfterEditAsync,
} from '../src/main/archive-enrichment-store.ts';
import { createArchiveAutoResolver } from '../src/main/auto-resolver-core.ts';
import { mergeInstalledSoftware } from '../src/shared/installed-merger.ts';
import type { CatalogItem, InstalledApp } from '../src/shared/ipc-contract.ts';
import { mergeEnrichedMetaJson, reconcileEditedMetaJson } from '../src/shared/meta-enrichment-logic.ts';
import { buildUnifiedPackages } from '../src/shared/unified-packages.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Entfernen und Bearbeiten falscher automatischer Archiv-Zuordnungen', () => {
  let tempRoot: string;
  let archiveDir: string;
  let userDataDir: string;

  beforeEach(() => {
    tempRoot = makeTempDir('sk-binding-mgmt-');
    archiveDir = path.join(tempRoot, 'archive', 'VisualCppRedist');
    userDataDir = path.join(tempRoot, 'userData');
    fs.mkdirSync(path.join(archiveDir, '_metadata'), { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('entfernt ein falsches auto/installed Binding aus meta.json + lokalem Cache, setzt rejectedBindings und bereinigt Legacy-Felder & detectedName', async () => {
    const metaPath = path.join(archiveDir, '_metadata', 'meta.json');
    const sampleSha256 = 'a'.repeat(64);
    const initialMeta = {
      schemaVersion: 2,
      name: 'Visual C++ 2015-2022 Redistributable',
      detectedName: 'Wrong PC App Name',
      matchAliases: ['Wrong PC App Name', 'VC Redist Custom Alias'],
      webSourceType: 'winget',
      packageManager: 'winget',
      packageId: 'Wrong.Package',
      wingetId: 'Wrong.Package',
      pinnedProvider: 'winget',
      providerBindings: [
        {
          provider: 'winget',
          packageId: 'Wrong.Package',
          latestVersion: '1.0.0',
          installedViaThisProvider: true,
          confidence: 0.95,
          origin: 'installed',
          checkedAt: 1_700_000_000_000,
        },
      ],
      rejectedBindings: [],
      fileHashes: { 'vc_redist.x64.exe': sampleSha256 },
    };
    fs.writeFileSync(metaPath, JSON.stringify(initialMeta, null, 2), 'utf8');

    // Zusaetzlich veralteten lokalen Cache-Eintrag anlegen
    const localCachePath = path.join(userDataDir, 'archive-enrichment-cache.json');
    fs.writeFileSync(
      localCachePath,
      JSON.stringify(
        {
          schemaVersion: 1,
          entries: {
            'item-vc': {
              detectedName: 'Wrong PC App Name',
              matchAliases: ['Wrong PC App Name'],
              providerBindings: [
                {
                  provider: 'winget',
                  packageId: 'Wrong.Package',
                  latestVersion: '1.0.0',
                  installedViaThisProvider: true,
                  confidence: 0.95,
                  origin: 'installed',
                  checkedAt: 1_700_000_000_000,
                },
              ],
              updatedAt: 1_700_000_000_000,
            },
          },
        },
        null,
        2
      ),
      'utf8'
    );

    const persistRes = await persistArchiveMetaEnrichmentAsync({
      absItemDir: archiveDir,
      itemId: 'item-vc',
      userDataFolder: userDataDir,
      writeToArchive: true,
      enrichment: {
        source: 'detail-modal',
        removeBinding: { provider: 'winget', packageId: 'Wrong.Package' },
        clearMatchingLegacyBinding: { provider: 'winget', packageId: 'Wrong.Package' },
        rejectedBindings: [{ provider: 'winget', packageId: 'Wrong.Package', rejectedAt: 1_700_000_100_000 }],
        replaceRejectedBindings: true,
        pinnedProvider: null,
        clearDetectedName: true,
        removeMatchAliases: ['Wrong PC App Name'],
      },
    });

    assert.equal(persistRes.archiveWritten, true);

    const savedMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Record<string, unknown>;
    assert.deepEqual(savedMeta.providerBindings, []);
    assert.equal(savedMeta.packageManager, '');
    assert.equal(savedMeta.packageId, '');
    assert.equal(savedMeta.wingetId, '');
    assert.equal(savedMeta.webSourceType, 'none');
    assert.equal(savedMeta.pinnedProvider, null);
    assert.equal(savedMeta.detectedName, undefined);
    assert.deepEqual(savedMeta.matchAliases, ['VC Redist Custom Alias']);
    assert.deepEqual(savedMeta.fileHashes, { 'vc_redist.x64.exe': sampleSha256 });
    const rejected = savedMeta.rejectedBindings as Array<{ provider: string; packageId: string }>;
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].provider, 'winget');
    assert.equal(rejected[0].packageId, 'Wrong.Package');

    const localCache = await readLocalEnrichmentCacheAsync(userDataDir);
    assert.equal(localCache.entries['item-vc'], undefined);
  });

  it('blendet abgelehntes Auto-Binding auch im Read-Only-Archiv-Fallback sauber aus', async () => {
    const metaPath = path.join(archiveDir, '_metadata', 'meta.json');
    fs.writeFileSync(
      metaPath,
      JSON.stringify({
        schemaVersion: 2,
        name: 'My Archive App',
        providerBindings: [
          {
            provider: 'winget',
            packageId: 'Wrong.AutoPkg',
            latestVersion: '2.0',
            installedViaThisProvider: false,
            confidence: 0.94,
            origin: 'auto',
            checkedAt: 1_700_000_000_000,
          },
        ],
      }),
      'utf8'
    );

    const persistRes = await persistArchiveMetaEnrichmentAsync({
      absItemDir: archiveDir,
      itemId: 'item-ro',
      userDataFolder: userDataDir,
      writeToArchive: true,
      writeJsonFn: async (targetPath: string, data: unknown) => {
        if (targetPath === metaPath) {
          const err = Object.assign(new Error('EACCES: read-only archive'), { code: 'EACCES' });
          throw err;
        }
        fs.writeFileSync(targetPath, JSON.stringify(data, null, 2), 'utf8');
        return targetPath;
      },
      enrichment: {
        source: 'detail-modal',
        removeBinding: { provider: 'winget', packageId: 'Wrong.AutoPkg' },
        rejectedBindings: [{ provider: 'winget', packageId: 'Wrong.AutoPkg', rejectedAt: 1_700_000_200_000 }],
        replaceRejectedBindings: true,
      },
    });

    assert.equal(persistRes.archiveWritten, false);
    assert.equal(persistRes.archiveFallbackUsed, true);
    assert.equal(persistRes.errorKind, 'readonly');

    const localCache = await readLocalEnrichmentCacheAsync(userDataDir);
    const baseItem = {
      id: 'item-ro',
      name: 'My Archive App',
      path: 'archive/VisualCppRedist',
      providerBindings: [
        {
          provider: 'winget',
          packageId: 'Wrong.AutoPkg',
          latestVersion: '2.0',
          installedViaThisProvider: false,
          confidence: 0.94,
          origin: 'auto' as const,
          checkedAt: 1_700_000_000_000,
        },
      ],
      rejectedBindings: [],
    } as unknown as CatalogItem;

    const overlaid = overlayLocalEnrichmentOnCatalogItem(baseItem, localCache.entries['item-ro']);
    assert.deepEqual(overlaid.providerBindings, []);
    assert.equal(overlaid.rejectedBindings?.length, 1);
    assert.equal(overlaid.rejectedBindings?.[0].packageId, 'Wrong.AutoPkg');
  });

  it('reconcileEditedMetaJson ersetzt falsches auto/installed Binding durch manuelles Binding (inkl. +) und schuetzt fileHashes & customScraper', async () => {
    const existingMeta = {
      schemaVersion: 2,
      name: 'Visual C++ 2015-2022 Redistributable',
      detectedName: 'Wrong Detected App',
      matchAliases: ['Wrong Detected App', 'VCRedist'],
      providerBindings: [
        {
          provider: 'winget',
          packageId: 'Wrong.AutoMatch',
          latestVersion: '1.0',
          installedViaThisProvider: false,
          confidence: 0.92,
          origin: 'auto',
          checkedAt: 1_700_000_000_000,
        },
      ],
      rejectedBindings: [],
      pinnedProvider: 'scoop',
      fileHashes: { 'setup.exe': 'deadbeef' },
      customScraper: { selector: '.ver' },
    };

    const incomingEdit = {
      name: 'Visual C++ 2015-2022 Redistributable',
      webSourceType: 'winget',
      packageManager: 'winget',
      packageId: 'Microsoft.VCRedist.2015+.x64',
      wingetId: 'Microsoft.VCRedist.2015+.x64',
      webVersion: '14.44.35211.0',
    };

    const reconciled = reconcileEditedMetaJson(existingMeta, incomingEdit, { now: 1_700_000_500_000 });
    assert.equal(reconciled.meta.packageManager, 'winget');
    assert.equal(reconciled.meta.packageId, 'Microsoft.VCRedist.2015+.x64');
    assert.equal(reconciled.meta.wingetId, 'Microsoft.VCRedist.2015+.x64');
    assert.equal(reconciled.meta.detectedName, undefined);
    assert.deepEqual(reconciled.meta.matchAliases, ['VCRedist']);
    assert.equal(reconciled.meta.pinnedProvider, null);
    assert.deepEqual(reconciled.meta.fileHashes, { 'setup.exe': 'deadbeef' });
    assert.deepEqual(reconciled.meta.customScraper, { selector: '.ver' });

    const bindings = reconciled.meta.providerBindings as Array<{ provider: string; packageId: string; origin: string }>;
    assert.equal(bindings.length, 1);
    assert.equal(bindings[0].provider, 'winget');
    assert.equal(bindings[0].packageId, 'Microsoft.VCRedist.2015+.x64');
    assert.equal(bindings[0].origin, 'manual');

    const rejected = reconciled.meta.rejectedBindings as Array<{ provider: string; packageId: string }>;
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].packageId, 'Wrong.AutoMatch');
  });

  it('reconcileEditedMetaJson leert beim bewussten Entfernen der Paket-ID alte Auto-Bindings ohne sie wiederherzustellen und bereinigt den lokalen Cache', async () => {
    const existingMeta = {
      schemaVersion: 2,
      name: 'My Tool',
      detectedName: 'Unrelated PC App',
      matchAliases: ['Unrelated PC App'],
      providerBindings: [
        {
          provider: 'winget',
          packageId: 'Wrong.AutoMatch',
          latestVersion: '1.0',
          installedViaThisProvider: true,
          confidence: 0.96,
          origin: 'installed',
          checkedAt: 1_700_000_000_000,
        },
      ],
      pinnedProvider: 'winget',
      fileHashes: { 'tool.exe': '123456' },
      customScraper: { regex: 'v(\\d+)' },
    };

    const incomingClear = {
      name: 'My Tool',
      webSourceType: 'none',
      packageManager: '',
      packageId: '',
      wingetId: '',
      webVersion: '',
    };

    const reconciled = reconcileEditedMetaJson(existingMeta, incomingClear, { now: 1_700_000_600_000 });
    assert.deepEqual(reconciled.meta.providerBindings, []);
    assert.equal(reconciled.meta.packageManager, '');
    assert.equal(reconciled.meta.packageId, '');
    assert.equal(reconciled.meta.wingetId, '');
    assert.equal(reconciled.meta.webSourceType, 'none');
    assert.equal(reconciled.meta.pinnedProvider, null);
    assert.equal(reconciled.meta.detectedName, undefined);
    assert.deepEqual(reconciled.meta.fileHashes, { 'tool.exe': '123456' });
    assert.deepEqual(reconciled.meta.customScraper, { regex: 'v(\\d+)' });

    const rejected = reconciled.meta.rejectedBindings as Array<{ provider: string; packageId: string }>;
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].provider, 'winget');
    assert.equal(rejected[0].packageId, 'Wrong.AutoMatch');

    // Lokalen Cache ebenfalls synchronisieren
    const localCachePath = path.join(userDataDir, 'archive-enrichment-cache.json');
    fs.writeFileSync(
      localCachePath,
      JSON.stringify({
        schemaVersion: 1,
        entries: {
          'item-clear': {
            detectedName: 'Unrelated PC App',
            providerBindings: existingMeta.providerBindings,
            updatedAt: 1_700_000_000_000,
          },
        },
      }),
      'utf8'
    );
    const synced = await syncLocalEnrichmentAfterEditAsync(userDataDir, 'item-clear', reconciled.localSync);
    assert.equal(synced, true);
    const cacheAfter = await readLocalEnrichmentCacheAsync(userDataDir);
    assert.equal(cacheAfter.entries['item-clear'], undefined);
  });

  it('verhindert erneutes Verknuepfen abgelehnter Bindings in auto-resolver, installed-merger und unified-packages', async () => {
    const archiveItem = {
      id: 'arch-1',
      name: 'Some Archive Tool',
      path: 'archive/SomeArchiveTool',
      lastFiles: ['archive/SomeArchiveTool/setup_1.0.exe'],
      webSourceType: 'none',
      packageManager: '',
      packageId: '',
      wingetId: '',
      providerBindings: [],
      rejectedBindings: [{ provider: 'winget', packageId: 'Wrong.Package', rejectedAt: 1_700_000_000_000 }],
    } as unknown as CatalogItem;

    // 1. Auto-Resolver darf abgelehntes Binding nicht erneut hinzufuegen
    const updatedCalls: unknown[] = [];
    const mockWingetProvider = {
      id: 'winget',
      capabilities: { search: true },
      search: async () => ({
        success: true,
        results: [{ id: 'Wrong.Package', packageId: 'Wrong.Package', name: 'Some Archive Tool', version: '2.0' }],
      }),
    };
    const resolver = createArchiveAutoResolver({
      getConfigFn: () => ({
        providerPriority: ['winget'],
        autoEnrichArchiveMeta: true,
      }),
      getUserDataFolderFn: () => userDataDir,
      loadCatalogFn: () => [archiveItem],
      updateBindingsFn: async (_itemId, payload) => {
        updatedCalls.push(payload);
      },
      createJobFn: () => null,
      getEnabledProvidersFn: () => [mockWingetProvider],
      getProviderFn: (id) => (id === 'winget' ? mockWingetProvider : null),
      getCachedAvailabilityFn: () => ({ available: true }),
    });
    const resolveRes = await resolver.resolveArchiveProviders({
      itemIds: ['arch-1'],
      forceRefresh: true,
      silent: true,
    });
    assert.equal(resolveRes.success, true);
    assert.equal(resolveRes.checked, 1);
    assert.equal(resolveRes.autoMatched, 0);
    assert.equal(resolveRes.suggested, 0);
    assert.equal(updatedCalls.length, 0);

    // 2. installed-merger darf ein PC-Programm mit abgelehnter Paket-ID nicht erneut an den Archiv-Ordner kleben
    const mergedInstalled = mergeInstalledSoftware({
      registryEntries: [],
      wingetExports: [
        {
          name: 'Some Archive Tool',
          packageId: 'Wrong.Package',
          version: '2.0',
          availableVersion: '2.1',
          packageManager: 'winget',
        },
      ],
      catalogItems: [archiveItem],
    });
    assert.equal(mergedInstalled.length, 1);
    assert.equal(mergedInstalled[0].archiveItemId, null);

    // 3. unified-packages darf selbst bei veraltetem archiveItemId das abgelehnte PC-Paket nicht uebernehmen
    const stalePcApp = {
      id: 'pc:winget:wrong.package',
      name: 'Some Archive Tool',
      version: '2.0',
      availableVersion: '2.1',
      packageManager: 'winget',
      packageId: 'Wrong.Package',
      archiveItemId: 'arch-1',
      providerBindings: [
        {
          provider: 'winget',
          packageId: 'Wrong.Package',
          latestVersion: '2.1',
          installedViaThisProvider: true,
          confidence: 1,
          origin: 'installed',
          checkedAt: 1_700_000_000_000,
        },
      ],
    } as unknown as InstalledApp;

    const unified = buildUnifiedPackages({
      catalogItems: [archiveItem],
      installedApps: [stalePcApp],
      providerPriority: ['winget'],
    });
    const unifiedArchive = unified.find((u) => u.id === 'arch-1');
    assert.ok(unifiedArchive);
    assert.equal(unifiedArchive.pcApp, null);
    assert.equal(unifiedArchive.packageId, null);
    assert.equal(unifiedArchive.packageManager, null);
    assert.deepEqual(unifiedArchive.providerBindings, []);

    // 4. mergeEnrichedMetaJson blockiert erneutes Hinzufuegen durch cross-learn
    const crossLearnRes = mergeEnrichedMetaJson(
      {
        name: 'Some Archive Tool',
        providerBindings: [],
        rejectedBindings: [{ provider: 'winget', packageId: 'Wrong.Package', rejectedAt: 1_700_000_000_000 }],
      },
      {
        source: 'cross-learn',
        providerBindings: [
          {
            provider: 'winget',
            packageId: 'Wrong.Package',
            latestVersion: '2.1',
            installedViaThisProvider: true,
            confidence: 1,
            origin: 'installed',
            checkedAt: 1_700_000_100_000,
          },
        ],
      }
    );
    assert.equal(crossLearnRes.changed, false);
  });
});
