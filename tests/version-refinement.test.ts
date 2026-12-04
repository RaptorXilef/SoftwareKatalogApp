import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import {
  clearPeVersionCache,
  readExeVersionsCached,
  refineRegistryEntriesWithPeVersions,
} from '../src/main/pe-version-refiner.ts';
import { mergeInstalledSoftware } from '../src/shared/installed-merger.ts';
import { buildUnifiedPackages, computeTabCounts, getPackageStatus } from '../src/shared/unified-packages.ts';
import { compareVersions } from '../src/shared/version.ts';
import {
  buildVerifiedPrefixRecord,
  buildVerifiedVersionKeys,
  isRefinedVersionOfPrefix,
  isShortRegistryVersion,
  isZeroPaddedPeVersionMatch,
  pickBestPeRefinedVersion,
  pickMorePreciseInstalledVersion,
  resolveEffectiveInstalledVersion,
  sanitizeVerifiedUpdateVersions,
} from '../src/shared/version-refinement-logic.ts';

describe('Speccy-Praefix-Versionen: Stufe 1 (PE-Versions-Praezisierung)', () => {
  beforeEach(() => {
    clearPeVersionCache();
  });

  it('erkennt kurze Registry-Versionen und praezise PE-Verfeinerungen ohne blindes Gleichsetzen', () => {
    assert.equal(isShortRegistryVersion('1.34'), true);
    assert.equal(isShortRegistryVersion('2'), true);
    assert.equal(isShortRegistryVersion('1.34.84'), false);
    assert.equal(isShortRegistryVersion('1.34.0.84'), false);

    assert.equal(isRefinedVersionOfPrefix('1.34', '1.34.84'), true);
    assert.equal(isRefinedVersionOfPrefix('1.34', '1.34.0.84'), true);
    assert.equal(isRefinedVersionOfPrefix('1.34', '1.34.0.0'), false);
    assert.equal(isRefinedVersionOfPrefix('1.34', '1.35.0'), false);
    assert.equal(isRefinedVersionOfPrefix('1.34', '1.340.1'), false);
    assert.equal(isRefinedVersionOfPrefix('1.34.0', '1.34.84'), false);

    // 3-Segment-Version (1.34.84 / 1.34.84.0) wird gegenueber 1.34.0.84 bevorzugt
    assert.equal(pickBestPeRefinedVersion('1.34', ['1.34.0.84', '1.34.84.0']), '1.34.84');
    assert.equal(pickBestPeRefinedVersion('1.34', ['1, 34, 84, 0']), '1.34.84');
    assert.equal(pickBestPeRefinedVersion('1.34', ['1.34.0.84']), '1.34.0.84');

    // Allgemeiner Versionsvergleich bleibt strikt!
    assert.equal(compareVersions('1.34', '1.34.84'), -1);
    assert.equal(compareVersions('1.34.0', '1.34.84'), -1);
  });

  it('verfeinert Speccy Registry-Eintrag (1.34 -> 1.34.84) ueber DisplayIcon-EXE und nutzt mtime/size-Cache', async () => {
    let extractCalls = 0;
    let exeMtime = 1000;
    let exeFileVer = '1.34.84.0';

    const deps = {
      statFn: async (p: string) => {
        if (p.toLowerCase().endsWith('speccy64.exe')) {
          return { size: 4096, mtimeMs: exeMtime, isFile: () => true };
        }
        throw new Error('ENOENT');
      },
      extractExeFn: async (_p: string, meta: { fileName: string; fileSize: number; fileMtimeMs: number }) => {
        extractCalls++;
        return {
          ...meta,
          kind: 'exe' as const,
          productName: 'Speccy',
          companyName: 'Piriform',
          fileDescription: 'Speccy',
          originalFilename: 'Speccy64.exe',
          fileVersion: exeFileVer,
          productVersion: exeFileVer,
          productCode: null,
          upgradeCode: null,
        };
      },
    };

    const rawEntries = [
      {
        displayName: 'Speccy',
        displayVersion: '1.34',
        publisher: 'Piriform',
        displayIcon: '"C:\\Program Files\\Speccy\\Speccy64.exe",0',
        installLocation: 'C:\\Program Files\\Speccy',
        uninstallString: '"C:\\Program Files\\Speccy\\uninst.exe"',
        quietUninstallString: '',
        registryKey: 'Speccy',
        windowsInstaller: 0,
        systemComponent: 0,
        parentKeyName: '',
      },
    ];

    const refined = await refineRegistryEntriesWithPeVersions(rawEntries, deps);
    assert.equal(refined.length, 1);
    assert.equal(refined[0].displayVersion, '1.34.84');
    assert.equal(refined[0].registryDisplayVersion, '1.34');
    assert.equal(extractCalls, 1);

    // Zweiter Aufruf bei unveraenderter size/mtime trifft den Cache (0 neue PE-Reads)
    const cachedPair = await readExeVersionsCached('C:\\Program Files\\Speccy\\Speccy64.exe', deps);
    assert.equal(cachedPair?.fileVersion, '1.34.84.0');
    assert.equal(extractCalls, 1);

    // Nach Update der EXE (neue mtime) wird Cache sauber invalidiert
    exeMtime = 2000;
    exeFileVer = '1.34.85.0';
    const updatedPair = await readExeVersionsCached('C:\\Program Files\\Speccy\\Speccy64.exe', deps);
    assert.equal(updatedPair?.fileVersion, '1.34.85.0');
    assert.equal(extractCalls, 2);

    // Integration mit mergeInstalledSoftware: 1.34.84 vs. Winget 1.34.84 -> KEIN falsches Update!
    const mergedUpToDate = mergeInstalledSoftware({
      wingetExports: [{ packageId: 'Piriform.Speccy', name: 'Speccy', version: '1.34', source: 'winget' }],
      wingetUpgrades: [
        {
          packageId: 'Piriform.Speccy',
          name: 'Speccy',
          installedVersion: '1.34',
          availableVersion: '1.34.84',
          source: 'winget',
        },
      ],
      registryEntries: refined,
    });
    assert.equal(mergedUpToDate.length, 1);
    assert.equal(mergedUpToDate[0].installedVersion, '1.34.84');
    assert.equal(mergedUpToDate[0].registryDisplayVersion, '1.34');
    assert.equal(mergedUpToDate[0].hasUpdate, false);
    assert.equal(mergedUpToDate[0].availableVersion, '');

    // Echtes Update 1.34.84 -> 1.34.85 wird weiterhin zuverlaessig erkannt!
    const mergedRealUpdate = mergeInstalledSoftware({
      wingetExports: [{ packageId: 'Piriform.Speccy', name: 'Speccy', version: '1.34', source: 'winget' }],
      wingetUpgrades: [
        {
          packageId: 'Piriform.Speccy',
          name: 'Speccy',
          installedVersion: '1.34',
          availableVersion: '1.34.85',
          source: 'winget',
        },
      ],
      registryEntries: refined,
    });
    assert.equal(mergedRealUpdate.length, 1);
    assert.equal(mergedRealUpdate[0].installedVersion, '1.34.84');
    assert.equal(mergedRealUpdate[0].hasUpdate, true);
    assert.equal(mergedRealUpdate[0].availableVersion, '1.34.85');
  });

  it('findet eindeutige Haupt-.exe aus InstallLocation, wenn DisplayIcon fehlt', async () => {
    const rawEntries = [
      {
        displayName: 'Speccy',
        displayVersion: '1.34',
        displayIcon: '',
        installLocation: 'C:\\Program Files\\Speccy',
      },
    ];

    const refined = await refineRegistryEntriesWithPeVersions(rawEntries, {
      readdirFn: async () => [
        { name: 'uninst.exe', isFile: () => true },
        { name: 'Speccy64.exe', isFile: () => true },
        { name: 'readme.txt', isFile: () => true },
      ],
      statFn: async () => ({ size: 8192, mtimeMs: 5000, isFile: () => true }),
      extractExeFn: async (_p, meta) => ({
        ...meta,
        kind: 'exe',
        productName: 'Speccy',
        companyName: 'Piriform',
        fileDescription: 'Speccy',
        originalFilename: 'Speccy64.exe',
        fileVersion: '1.34.84',
        productVersion: '1.34.84',
        productCode: null,
        upgradeCode: null,
      }),
    });

    assert.equal(refined[0].displayVersion, '1.34.84');
    assert.equal(refined[0].registryDisplayVersion, '1.34');
  });
});

describe('Speccy-Praefix-Versionen: Stufe 2 (Post-Update-Praefix-Fallback)', () => {
  it('speichert verifizierte Zielversion fuer unveraendertes Registry-Praefix und invalidiert bei Aenderung', () => {
    const keys = buildVerifiedVersionKeys({
      id: 'winget:piriform.speccy',
      archiveItemId: 'arch-speccy',
      packageManager: 'winget',
      packageId: 'Piriform.Speccy',
    });
    assert.deepEqual(keys, ['pm:winget:piriform.speccy', 'archive:arch-speccy', 'id:winget:piriform.speccy']);

    const record = buildVerifiedPrefixRecord({
      reportedVersion: '1.34',
      targetVersion: '1.34.84',
      now: 1700000000000,
    });
    assert.deepEqual(record, {
      reportedVersion: '1.34',
      verifiedVersion: '1.34.84',
      updatedAt: 1700000000000,
    });

    const verifiedMap = sanitizeVerifiedUpdateVersions({
      'pm:winget:piriform.speccy': record,
      'broken:entry': { reportedVersion: '1.35', verifiedVersion: '1.34.84' },
    });
    assert.equal(Object.keys(verifiedMap).length, 1);

    // 1. Solange Registry "1.34" meldet -> effektiv "1.34.84" (kein falsches Dauer-Update gegen 1.34.84)
    const activeRes = resolveEffectiveInstalledVersion({
      reportedVersion: '1.34',
      keys,
      verifiedMap,
    });
    assert.equal(activeRes.version, '1.34.84');
    assert.equal(activeRes.fromVerifiedFallback, true);
    assert.deepEqual(activeRes.staleKeys, []);
    assert.equal(compareVersions('1.34.84', activeRes.version), 0);
    // Neuere Online-Version 1.34.85 oder 1.35 wird sofort als echtes Update erkannt!
    assert.equal(compareVersions('1.34.85', activeRes.version), 1);
    assert.equal(compareVersions('1.35', activeRes.version), 1);

    // 2. Sobald sich Registry-Version aendert (z. B. "1.35") -> Fallback greift nicht mehr & Key wird als stale markiert
    const changedRes = resolveEffectiveInstalledVersion({
      reportedVersion: '1.35',
      keys,
      verifiedMap,
    });
    assert.equal(changedRes.version, '1.35');
    assert.equal(changedRes.fromVerifiedFallback, false);
    assert.deepEqual(changedRes.staleKeys, ['pm:winget:piriform.speccy']);
  });

  it('leitet bei Provider-Upgrade von gekuerzter Vorversion (1.33 -> 1.34.84) das erwartete Praefix 1.34 ab', () => {
    const record = buildVerifiedPrefixRecord({
      reportedVersion: null,
      previousVersion: '1.33',
      targetVersion: '1.34.84',
      now: 1700000000000,
    });
    assert.deepEqual(record, {
      reportedVersion: '1.34',
      verifiedVersion: '1.34.84',
      updatedAt: 1700000000000,
    });

    // Falls das Update fehlgeschlagen waere und Registry weiterhin "1.33" meldet, greift der Eintrag NICHT!
    const stillOld = resolveEffectiveInstalledVersion({
      reportedVersion: '1.33',
      keys: ['pm:winget:piriform.speccy'],
      verifiedMap: record ? { 'pm:winget:piriform.speccy': record } : {},
    });
    assert.equal(stillOld.version, '1.33');
    assert.equal(stillOld.fromVerifiedFallback, false);
  });

  it('Speccy-Archiv-.zip-Regression: 1.34.84 im Archiv + Registry 1.34 / PE 1.34.0.84 loest kein Dauer-Update aus', async () => {
    clearPeVersionCache();

    // 1. 4-Segment-PE-Null-Padding (1.34.0.84) entspricht 3-Segment-Release (1.34.84), nicht aber 1.34.85 / 1.34.1 / 1.35
    assert.equal(isZeroPaddedPeVersionMatch('1.34.0.84', '1.34.84'), true);
    assert.equal(isZeroPaddedPeVersionMatch('1.34.84', '1.34.0.84'), true);
    assert.equal(isZeroPaddedPeVersionMatch('1.34.0.84', '1.34.85'), false);
    assert.equal(isZeroPaddedPeVersionMatch('1.34.0.84', '1.34.1'), false);
    assert.equal(isZeroPaddedPeVersionMatch('1.34.0.84', '1.35'), false);
    assert.equal(isZeroPaddedPeVersionMatch('1.34.0.0', '1.34.84'), false);
    assert.equal(isZeroPaddedPeVersionMatch('1.34', '1.34.84'), false);

    // 2. Fall A: Archiv-Eintrag mit Update-.zip (1.34.84) + PC-App meldet noch gekuerztes "1.34",
    // aber verifiedUpdateVersions (unter Alias-Keys inkl. normalisiertem Namen) kennt "1.34.84"
    const aliasKeys = buildVerifiedVersionKeys({
      id: 'arch-speccy',
      archiveItemId: 'arch-speccy',
      name: 'Speccy',
      packageManager: 'winget',
      packageId: 'Piriform.Speccy',
    });
    assert.ok(aliasKeys.includes('pm:winget:piriform.speccy'));
    assert.ok(aliasKeys.includes('archive:arch-speccy'));
    assert.ok(aliasKeys.includes('name:speccy'));

    const verifiedRec = buildVerifiedPrefixRecord({
      reportedVersion: '1.34',
      targetVersion: '1.34.84',
      now: 1700000000000,
    });
    assert.ok(verifiedRec);
    const verifiedMap = sanitizeVerifiedUpdateVersions({
      'name:speccy': verifiedRec,
      'archive:arch-speccy': verifiedRec,
    });
    const catalogResolved = resolveEffectiveInstalledVersion({
      reportedVersion: '1.34',
      keys: aliasKeys,
      verifiedMap,
    });
    assert.equal(catalogResolved.version, '1.34.84');

    // Selbst wenn die gemergte PC-App (z. B. Snapshot) noch "1.34" traegt, drueckt sie das verifizierte "1.34.84" nicht zurueck
    assert.equal(pickMorePreciseInstalledVersion('1.34', '1.34.84'), '1.34.84');
    assert.equal(pickMorePreciseInstalledVersion('1.35.0', '1.34.84'), '1.35.0');

    const unifiedCaseA = buildUnifiedPackages({
      catalogItems: [
        {
          id: 'arch-speccy',
          name: 'Speccy',
          lastFiles: ['C:\\Archiv\\Speccy\\Speccy_1.34.84.zip'],
          installedVersion: catalogResolved.version,
          isInstalled: true,
          packageManager: 'winget',
          packageId: 'Piriform.Speccy',
          wingetId: 'Piriform.Speccy',
          webVersion: '1.34.84',
        },
      ],
      installedApps: [
        {
          id: 'winget:piriform.speccy',
          name: 'Speccy',
          installedVersion: '1.34',
          availableVersion: '',
          hasUpdate: false,
          packageManager: 'winget',
          packageId: 'Piriform.Speccy',
          archiveItemId: 'arch-speccy',
          inArchive: true,
        },
      ],
    });
    assert.equal(unifiedCaseA.length, 1);
    const statusA = getPackageStatus(unifiedCaseA[0], { versionCompareDepth: 3 });
    assert.equal(statusA.localVersion, '1.34.84');
    assert.equal(statusA.archiveVersion, '1.34.84');
    assert.equal(statusA.hasArchiveUpdate, false);
    assert.equal(statusA.hasWebUpdate, false);
    assert.equal(statusA.status, 'installed');
    const countsA = computeTabCounts(unifiedCaseA, { versionCompareDepth: 3, updateScope: 'both' });
    assert.equal(countsA.updates, 0);

    // 3. Fall B: Multi-EXE-Ordner (Speccy.exe, Speccy64.exe, uninst.exe) + DisplayName "Piriform Speccy" + PE 1.34.0.84
    const refinedMultiExe = await refineRegistryEntriesWithPeVersions(
      [
        {
          displayName: 'Piriform Speccy',
          displayVersion: '1.34',
          publisher: 'Piriform',
          displayIcon: 'C:\\Program Files\\Speccy\\Speccy.ico',
          installLocation: 'C:\\Program Files\\Speccy',
          uninstallString: '"C:\\Program Files\\Speccy\\uninst.exe"',
          quietUninstallString: '',
          registryKey: 'Speccy',
          windowsInstaller: 0,
          systemComponent: 0,
          parentKeyName: '',
        },
      ],
      {
        readdirFn: async () => [
          { name: 'uninst.exe', isFile: () => true },
          { name: 'Speccy.exe', isFile: () => true },
          { name: 'Speccy64.exe', isFile: () => true },
        ],
        statFn: async () => ({ size: 12000, mtimeMs: 9000, isFile: () => true }),
        extractExeFn: async (_p, meta) => ({
          ...meta,
          kind: 'exe',
          productName: 'Speccy',
          companyName: 'Piriform',
          fileDescription: 'Speccy',
          originalFilename: meta.fileName,
          fileVersion: '1.34.0.84',
          productVersion: '1.34.0.84',
          productCode: null,
          upgradeCode: null,
        }),
      }
    );
    assert.equal(refinedMultiExe[0].displayVersion, '1.34.0.84');
    assert.equal(refinedMultiExe[0].registryDisplayVersion, '1.34');

    const mergedCaseB = mergeInstalledSoftware({
      wingetExports: [{ packageId: 'Piriform.Speccy', name: 'Speccy', version: '1.34', source: 'winget' }],
      wingetUpgrades: [
        {
          packageId: 'Piriform.Speccy',
          name: 'Speccy',
          installedVersion: '1.34',
          availableVersion: '1.34.84',
          source: 'winget',
        },
      ],
      registryEntries: refinedMultiExe,
    });
    assert.equal(mergedCaseB[0].installedVersion, '1.34.0.84');
    assert.equal(mergedCaseB[0].hasUpdate, false);

    const unifiedCaseB = buildUnifiedPackages({
      catalogItems: [
        {
          id: 'arch-speccy',
          name: 'Speccy',
          lastFiles: ['C:\\Archiv\\Speccy\\Speccy_1.34.84.zip'],
          installedVersion: '1.34.0.84',
          isInstalled: true,
          packageManager: 'winget',
          packageId: 'Piriform.Speccy',
          wingetId: 'Piriform.Speccy',
          webVersion: '1.34.84',
        },
      ],
      installedApps: mergedCaseB,
    });
    const statusB = getPackageStatus(unifiedCaseB[0], { versionCompareDepth: 3 });
    assert.equal(statusB.localVersion, '1.34.0.84');
    assert.equal(statusB.archiveVersion, '1.34.84');
    assert.equal(statusB.hasArchiveUpdate, false);
    assert.equal(statusB.hasWebUpdate, false);
    assert.equal(statusB.status, 'installed');

    // 4. Sobald eine wirklich neuere Archiv-Datei (1.34.85 oder 1.35) vorliegt -> hasArchiveUpdate: true!
    const statusNewPatch = getPackageStatus(
      { ...unifiedCaseB[0], lastFiles: ['C:\\Archiv\\Speccy\\Speccy_1.34.85.zip'] },
      { versionCompareDepth: 3 }
    );
    assert.equal(statusNewPatch.hasArchiveUpdate, true);
    assert.equal(statusNewPatch.status, 'update');

    const statusNewMinor = getPackageStatus(
      { ...unifiedCaseA[0], lastFiles: ['C:\\Archiv\\Speccy\\Speccy_1.35.zip'] },
      { versionCompareDepth: 3 }
    );
    assert.equal(statusNewMinor.hasArchiveUpdate, true);
    assert.equal(statusNewMinor.status, 'update');
  });
});
