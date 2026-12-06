import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeInstalledSoftware } from '../src/shared/installed-merger.ts';
import {
  clusterInstalledPackages,
  extractPackageArchitecture,
  hasPackageArchitectureConflict,
} from '../src/shared/multi-provider-logic.ts';
import { buildUnifiedPackages, getPackageStatus } from '../src/shared/unified-packages.ts';

describe('Architektur-Erkennung und Konflikt-Guard (multi-provider-logic)', () => {
  it('erkennt x64, x86 und arm64 aus Paket-ID und Name und meldet Konflikte nur bei gegensaetzlichen expliziten Architekturen', () => {
    assert.equal(extractPackageArchitecture('Microsoft.VCRedist.2015+.x64'), 'x64');
    assert.equal(extractPackageArchitecture('Microsoft.VCRedist.2015+.x86'), 'x86');
    assert.equal(extractPackageArchitecture('Microsoft.VCRedist.2015+.arm64'), 'arm64');
    assert.equal(extractPackageArchitecture('Microsoft_Visual_C++_v14_Redistributable_(x64)'), 'x64');
    assert.equal(extractPackageArchitecture('Microsoft_Visual_C++_v14_Redistributable_(x86)'), 'x86');
    assert.equal(extractPackageArchitecture('Notepad++ (64-bit x64)'), 'x64');
    assert.equal(extractPackageArchitecture('Some Tool (32-bit)'), 'x86');
    assert.equal(extractPackageArchitecture('Tool x86_64'), 'x64');
    assert.equal(extractPackageArchitecture('Universal Pack x86/x64'), null);
    assert.equal(extractPackageArchitecture('7-Zip'), null);

    assert.equal(hasPackageArchitectureConflict('x64', 'x86'), true);
    assert.equal(hasPackageArchitectureConflict('x64', 'arm64'), true);
    assert.equal(hasPackageArchitectureConflict('x86', 'arm64'), true);
    assert.equal(hasPackageArchitectureConflict('x64', 'x64'), false);
    assert.equal(hasPackageArchitectureConflict('x64', null), false);
    assert.equal(hasPackageArchitectureConflict(null, 'x86'), false);
  });

  it('clusterInstalledPackages trennt x64 und x86 trotz identischem normalisierten Basisnamen und vereint identische packageId', () => {
    const clustered = clusterInstalledPackages([
      {
        name: 'Microsoft Visual C++ 2015-2022 Redistributable (x64) - 14.40.33810',
        publisher: 'Microsoft Corporation',
        packageManager: 'winget',
        packageId: 'Microsoft.VCRedist.2015+.x64',
        installedVersion: '14.40.33810.0',
        availableVersion: '14.44.35211.0',
        hasUpdate: true,
      },
      {
        name: 'Microsoft Visual C++ 2015-2022 Redistributable (x86) - 14.40.33810',
        publisher: 'Microsoft Corporation',
        packageManager: 'winget',
        packageId: 'Microsoft.VCRedist.2015+.x86',
        installedVersion: '14.40.33810.0',
        availableVersion: '14.44.35211.0',
        hasUpdate: true,
      },
      {
        // Zusaetzlicher doppelter Winget-Eintrag derselben x86-ID (andere Gross-/Kleinschreibung)
        name: 'Microsoft Visual C++ 2015-2022 Redistributable (x86)',
        publisher: 'Microsoft Corporation',
        packageManager: 'winget',
        packageId: 'microsoft.vcredist.2015+.x86',
        installedVersion: '14.40.33810.0',
        availableVersion: '14.44.35211.0',
        hasUpdate: true,
      },
    ]);

    assert.equal(clustered.length, 2);
    const ids = clustered.map((p) => p.packageId?.toLowerCase()).sort();
    assert.deepEqual(ids, ['microsoft.vcredist.2015+.x64', 'microsoft.vcredist.2015+.x86']);
  });
});

describe('Bug 1: Duplikat-Schutz bei identischer packageId (Archiv <-> PC)', () => {
  it('erzeugt genau 1 verknuepftes Update fuer dieselbe packageId (via wingetId und via providerBindings, inkl. + und Casing)', () => {
    const catalogItems = [
      {
        id: 'arch-npp',
        name: 'Notepad++',
        path: 'Notepad++',
        packageManager: 'winget',
        packageId: 'Notepad++.Notepad++',
        wingetId: 'Notepad++.Notepad++',
        webVersion: '8.7.5',
        isInstalled: true,
        installedVersion: '8.7.1',
      },
      {
        id: 'arch-git',
        name: 'Git',
        path: 'Git',
        // Nur ueber providerBindings verknuepft (Legacy-Felder leer)
        packageManager: '',
        packageId: '',
        wingetId: '',
        isInstalled: true,
        installedVersion: '2.45.0',
        providerBindings: [
          {
            provider: 'winget',
            packageId: 'git.git',
            latestVersion: '2.47.1',
            installedViaThisProvider: true,
            confidence: 0.95,
            origin: 'auto' as const,
            checkedAt: 1_700_000_000_000,
          },
        ],
      },
    ];

    const mergedPc = mergeInstalledSoftware({
      wingetExports: [
        {
          packageManager: 'winget',
          packageId: 'notepad++.notepad++',
          name: 'Notepad++ (64-bit x64)',
          version: '8.7.1',
          source: 'winget',
        },
        {
          packageManager: 'winget',
          packageId: 'Git.Git',
          name: 'Git',
          version: '2.45.0',
          source: 'winget',
        },
      ],
      wingetUpgrades: [
        {
          packageManager: 'winget',
          packageId: 'Notepad++.Notepad++',
          name: 'Notepad++ (64-bit x64)',
          installedVersion: '8.7.1',
          availableVersion: '8.7.5',
          source: 'winget',
        },
        {
          packageManager: 'winget',
          packageId: 'Git.Git',
          name: 'Git',
          installedVersion: '2.45.0',
          availableVersion: '2.47.1',
          source: 'winget',
        },
      ],
      catalogItems,
      providerPriority: ['winget'],
    });

    // Zusaetzlich ein simuliertes veraltetes Duplikat im Snapshot mit derselben packageId
    const installedWithDuplicate = [
      ...mergedPc,
      {
        id: 'winget:stale-dup-npp',
        name: 'Notepad++',
        packageManager: 'winget',
        packageId: 'NOTEPAD++.NOTEPAD++',
        installedVersion: '8.7.1',
        availableVersion: '8.7.5',
        hasUpdate: true,
        archiveItemId: null,
        inArchive: false,
      },
    ];

    const unified = buildUnifiedPackages({
      catalogItems,
      installedApps: installedWithDuplicate,
      providerPriority: ['winget'],
    });

    const visibleUpdates = unified.filter((p) => getPackageStatus(p).hasInstalledUpdate);
    assert.equal(visibleUpdates.length, 2);

    const nppUpdates = visibleUpdates.filter((p) => p.packageId?.toLowerCase() === 'notepad++.notepad++');
    assert.equal(nppUpdates.length, 1);
    assert.equal(nppUpdates[0].inArchive, true);
    assert.equal(nppUpdates[0].archiveItemId, 'arch-npp');

    const gitUpdates = visibleUpdates.filter((p) => p.packageId?.toLowerCase() === 'git.git');
    assert.equal(gitUpdates.length, 1);
    assert.equal(gitUpdates[0].inArchive, true);
    assert.equal(gitUpdates[0].archiveItemId, 'arch-git');
  });
});

describe('Bug 2: VC++ Redistributable (x64) & (x86) Side-by-Side End-to-End', () => {
  const registryEntries = [
    {
      displayName: 'Microsoft Visual C++ 2015-2022 Redistributable (x64) - 14.40.33810',
      displayVersion: '14.40.33810.0',
      publisher: 'Microsoft Corporation',
      uninstallString: '"C:\\ProgramData\\Package Cache\\{x64}\\VC_redist.x64.exe" /uninstall',
      registryKey: '{vc-x64-key}',
      windowsInstaller: 0,
      systemComponent: 0,
    },
    {
      displayName: 'Microsoft Visual C++ 2015-2022 Redistributable (x86) - 14.40.33810',
      displayVersion: '14.40.33810.0',
      publisher: 'Microsoft Corporation',
      uninstallString: '"C:\\ProgramData\\Package Cache\\{x86}\\VC_redist.x86.exe" /uninstall',
      registryKey: '{vc-x86-key}',
      windowsInstaller: 0,
      systemComponent: 0,
    },
  ];

  const wingetExports = [
    {
      packageManager: 'winget',
      packageId: 'Microsoft.VCRedist.2015+.x64',
      name: 'Microsoft Visual C++ 2015-2022 Redistributable (x64) - 14.40.33810',
      version: '14.40.33810.0',
      source: 'winget',
    },
    {
      packageManager: 'winget',
      packageId: 'Microsoft.VCRedist.2015+.x86',
      name: 'Microsoft Visual C++ 2015-2022 Redistributable (x86) - 14.40.33810',
      version: '14.40.33810.0',
      source: 'winget',
    },
  ];

  const wingetUpgrades = [
    {
      packageManager: 'winget',
      // Auch abgeschnittene ID testen (muss architekturtreu auf x64 bzw. x86 aufgeloest werden!)
      packageId: 'Microsoft.VCRedist.2015+…',
      name: 'Microsoft Visual C++ 2015-2022 Redistributable (x64) - 14.40.33810',
      installedVersion: '14.40.33810.0',
      availableVersion: '14.44.35211.0',
      source: 'winget',
    },
    {
      packageManager: 'winget',
      packageId: 'Microsoft.VCRedist.2015+…',
      name: 'Microsoft Visual C++ 2015-2022 Redistributable (x86) - 14.40.33810',
      installedVersion: '14.40.33810.0',
      availableVersion: '14.44.35211.0',
      source: 'winget',
    },
  ];

  it('Fall A: x64 mit WinGet-ID, x86 ohne WinGet-ID -> zeigt 2 getrennte Updates (x64 aus Archiv + x86 als PC-Update), kein Verschlucken von x86', () => {
    // Bewusst x86 (ohne ID) VOR x64 (mit ID) anordnen, um Prioritaets-Matching zu pruefen
    const catalogItems = [
      {
        id: 'arch-vc-x86',
        name: 'Microsoft Visual C++ v14 Redistributable (x86)',
        path: 'Microsoft_Visual_C++_v14_Redistributable_(x86)',
        packageManager: '',
        packageId: '',
        wingetId: '',
        lastFiles: ['Microsoft_Visual_C++_v14_Redistributable_(x86)/VC_redist.x86.exe'],
      },
      {
        id: 'arch-vc-x64',
        name: 'Microsoft Visual C++ v14 Redistributable (x64)',
        path: 'Microsoft_Visual_C++_v14_Redistributable_(x64)',
        packageManager: 'winget',
        packageId: 'Microsoft.VCRedist.2015+.x64',
        wingetId: 'Microsoft.VCRedist.2015+.x64',
        webVersion: '14.44.35211.0',
        lastFiles: ['Microsoft_Visual_C++_v14_Redistributable_(x64)/VC_redist.x64.exe'],
      },
    ];

    const pcApps = mergeInstalledSoftware({
      registryEntries,
      wingetExports,
      wingetUpgrades,
      catalogItems,
      providerPriority: ['winget'],
    });

    assert.equal(pcApps.length, 2, 'x64 und x86 duerfen nicht zu 1 Cluster verschmolzen werden');
    const pcX64 = pcApps.find((p) => p.packageId === 'Microsoft.VCRedist.2015+.x64');
    const pcX86 = pcApps.find((p) => p.packageId === 'Microsoft.VCRedist.2015+.x86');
    assert.ok(pcX64);
    assert.ok(pcX86);
    assert.equal(pcX64.archiveItemId, 'arch-vc-x64');
    assert.equal(pcX86.archiveItemId, null);
    assert.equal(pcX64.hasUpdate, true);
    assert.equal(pcX86.hasUpdate, true);

    const unified = buildUnifiedPackages({
      catalogItems,
      installedApps: pcApps,
      providerPriority: ['winget'],
    });

    const updates = unified.filter((p) => getPackageStatus(p).hasInstalledUpdate);
    assert.equal(updates.length, 2, 'Beide Updates (x64 + x86) muessen sichtbar sein');

    const updX64 = updates.find((u) => u.packageId === 'Microsoft.VCRedist.2015+.x64');
    const updX86 = updates.find((u) => u.packageId === 'Microsoft.VCRedist.2015+.x86');
    assert.ok(updX64);
    assert.ok(updX86);
    assert.equal(updX64.inArchive, true);
    assert.equal(updX64.archiveItemId, 'arch-vc-x64');
    assert.equal(updX86.inArchive, false);
  });

  it('Fall B: x86 erhaelt ebenfalls Microsoft.VCRedist.2015+.x86 -> exakt 2 Updates (beide mit Archiv verknuepft), niemals 3!', () => {
    const catalogBeforeEdit = [
      {
        id: 'arch-vc-x64',
        name: 'Microsoft Visual C++ v14 Redistributable (x64)',
        path: 'Microsoft_Visual_C++_v14_Redistributable_(x64)',
        packageManager: 'winget',
        packageId: 'Microsoft.VCRedist.2015+.x64',
        wingetId: 'Microsoft.VCRedist.2015+.x64',
        webVersion: '14.44.35211.0',
      },
      {
        id: 'arch-vc-x86',
        name: 'Microsoft Visual C++ v14 Redistributable (x86)',
        path: 'Microsoft_Visual_C++_v14_Redistributable_(x86)',
        packageManager: '',
        packageId: '',
        wingetId: '',
      },
    ];

    // Bestehender PC-Scan-Stand VOR dem Hinzufuegen der x86-ID (pcX86.archiveItemId ist noch null!)
    const pcAppsFromPrevScan = mergeInstalledSoftware({
      registryEntries,
      wingetExports,
      wingetUpgrades,
      catalogItems: catalogBeforeEdit,
      providerPriority: ['winget'],
    });

    // Nutzer speichert nun Microsoft.VCRedist.2015+.x86 im Archiv-Ordner (x86)
    const catalogAfterEdit = [
      catalogBeforeEdit[0],
      {
        ...catalogBeforeEdit[1],
        packageManager: 'winget',
        packageId: 'Microsoft.VCRedist.2015+.x86',
        wingetId: 'Microsoft.VCRedist.2015+.x86',
        webVersion: '14.44.35211.0',
        isInstalled: true,
        installedVersion: '14.40.33810.0',
      },
    ];

    // 1. Sofort nach dem Speichern (noch mit altem PC-Snapshot ohne erneuten PC-Scan) -> exakt 2 Updates!
    const unifiedImmediate = buildUnifiedPackages({
      catalogItems: catalogAfterEdit,
      installedApps: pcAppsFromPrevScan,
      providerPriority: ['winget'],
    });
    const updatesImmediate = unifiedImmediate.filter((p) => getPackageStatus(p).hasInstalledUpdate);
    assert.equal(updatesImmediate.length, 2, 'Sofort nach ID-Speichern muessen exakt 2 Updates erscheinen (nicht 3)');
    assert.equal(
      updatesImmediate.every((u) => u.inArchive),
      true
    );
    assert.deepEqual(updatesImmediate.map((u) => u.archiveItemId).sort(), ['arch-vc-x64', 'arch-vc-x86']);

    // 2. Nach erneutem Voll-PC-Scan -> weiterhin exakt 2 verknuepfte Updates!
    const pcAppsAfterRescan = mergeInstalledSoftware({
      registryEntries,
      wingetExports,
      wingetUpgrades,
      catalogItems: catalogAfterEdit,
      providerPriority: ['winget'],
    });
    assert.equal(pcAppsAfterRescan.length, 2);

    const unifiedAfterRescan = buildUnifiedPackages({
      catalogItems: catalogAfterEdit,
      installedApps: pcAppsAfterRescan,
      providerPriority: ['winget'],
    });
    const updatesAfterRescan = unifiedAfterRescan.filter((p) => getPackageStatus(p).hasInstalledUpdate);
    assert.equal(updatesAfterRescan.length, 2, 'Nach Rescan muessen exakt 2 Updates erscheinen (nicht 3)');
    assert.equal(
      updatesAfterRescan.every((u) => u.inArchive),
      true
    );
    assert.deepEqual(updatesAfterRescan.map((u) => u.packageId).sort(), [
      'Microsoft.VCRedist.2015+.x64',
      'Microsoft.VCRedist.2015+.x86',
    ]);
  });
});
