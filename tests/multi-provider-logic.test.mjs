import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeInstalledSoftware } from '../src/shared/installed-merger.js';
import {
  clusterInstalledPackages,
  deriveManualBindingsFromItem,
  extractEditionTokens,
  extractMajorVersionTrack,
  hasProductEditionOrTrackConflict,
  isGenericInstallerLabel,
  mergeProviderBindings,
  normalizeProductNameForMatch,
  normalizePublisherForMatch,
  resolveActiveUpdateProvider,
  scoreArchiveCandidateMatch,
} from '../src/shared/multi-provider-logic.js';
import {
  isIsolatedProvider,
  normalizeMultiProviderStrategy,
  normalizeProviderId,
  normalizeProviderPriority,
  normalizeStrictOriginLock,
} from '../src/shared/provider-lifecycle-logic.js';

describe('provider-lifecycle-logic: Prioritaet, Strategie & Origin-Lock', () => {
  it('normalisiert Provider-IDs (inkl. choco-Alias) und Prioritaetslisten', () => {
    assert.equal(normalizeProviderId('CHOCO'), 'chocolatey');
    assert.equal(normalizeProviderId(' Winget '), 'winget');

    const prio = normalizeProviderPriority(['choco', 'winget'], ['winget', 'chocolatey', 'scoop']);
    assert.deepEqual(prio, ['chocolatey', 'winget', 'scoop']);

    const filtered = normalizeProviderPriority(['scoop', 'winget', 'chocolatey'], ['winget', 'archive']);
    assert.deepEqual(filtered, ['winget', 'archive']);

    assert.equal(normalizeMultiProviderStrategy('newest-version'), 'newest-version');
    assert.equal(normalizeMultiProviderStrategy('unknown'), 'priority-first');
    assert.equal(normalizeStrictOriginLock(undefined), true);
    assert.equal(normalizeStrictOriginLock(false), false);

    assert.equal(isIsolatedProvider('scoop'), true);
    assert.equal(isIsolatedProvider('msstore'), true);
    assert.equal(isIsolatedProvider('npm'), true);
    assert.equal(isIsolatedProvider('pip'), true);
    assert.equal(isIsolatedProvider('cargo'), true);
    assert.equal(isIsolatedProvider('dotnet'), true);
    assert.equal(isIsolatedProvider('winget'), false);
    assert.equal(isIsolatedProvider('chocolatey'), false);
  });
});

describe('multi-provider-logic: Prioritaets-Aufloesung & Strategie', () => {
  const sampleBindings = [
    {
      provider: 'winget',
      packageId: '7zip.7zip',
      latestVersion: '24.08',
      installedViaThisProvider: true,
      confidence: 1,
      origin: 'installed',
      checkedAt: 1000,
    },
    {
      provider: 'chocolatey',
      packageId: '7zip',
      latestVersion: '24.09',
      installedViaThisProvider: false,
      confidence: 0.92,
      origin: 'auto',
      checkedAt: 1000,
    },
  ];

  it('waehlt bei priority-first den hoechstpriorisierten kompatiblen Provider mit Update', () => {
    const res = resolveActiveUpdateProvider({
      bindings: sampleBindings,
      installedVersion: '24.07',
      providerPriority: ['winget', 'chocolatey', 'archive'],
      multiProviderStrategy: 'priority-first',
      strictOriginLock: true,
    });
    assert.equal(res.activeProvider, 'winget');
    assert.equal(res.availableVersion, '24.08');
    assert.equal(res.hasUpdate, true);
    assert.equal(res.reason, 'priority-first');

    // Wenn Winget kein Update hat, gewinnt Chocolatey als naechster Provider mit Update
    const resSecondHasUpdate = resolveActiveUpdateProvider({
      bindings: sampleBindings,
      installedVersion: '24.08',
      providerPriority: ['winget', 'chocolatey', 'archive'],
      multiProviderStrategy: 'priority-first',
      strictOriginLock: true,
    });
    assert.equal(resSecondHasUpdate.activeProvider, 'chocolatey');
    assert.equal(resSecondHasUpdate.availableVersion, '24.09');
    assert.equal(resSecondHasUpdate.hasUpdate, true);
  });

  it('waehlt bei newest-version die neueste Version mit providerPriority als Tie-Breaker', () => {
    const res = resolveActiveUpdateProvider({
      bindings: sampleBindings,
      installedVersion: '24.07',
      providerPriority: ['winget', 'chocolatey'],
      multiProviderStrategy: 'newest-version',
      strictOriginLock: true,
    });
    assert.equal(res.activeProvider, 'chocolatey');
    assert.equal(res.availableVersion, '24.09');
    assert.equal(res.reason, 'newest-version');

    // Tie-Breaker bei gleicher Version -> providerPriority gewinnt
    const tiedBindings = [
      { ...sampleBindings[0], latestVersion: '24.09' },
      { ...sampleBindings[1], latestVersion: '24.09' },
    ];
    const tieRes = resolveActiveUpdateProvider({
      bindings: tiedBindings,
      installedVersion: '24.07',
      providerPriority: ['chocolatey', 'winget'],
      multiProviderStrategy: 'newest-version',
      strictOriginLock: true,
    });
    assert.equal(tieRes.activeProvider, 'chocolatey');
  });

  it('respektiert explizites pinnedProvider und Custom-Web-Override', () => {
    const pinnedChoco = resolveActiveUpdateProvider({
      bindings: sampleBindings,
      installedVersion: '24.07',
      pinnedProvider: 'choco',
      providerPriority: ['winget', 'chocolatey'],
      multiProviderStrategy: 'priority-first',
    });
    assert.equal(pinnedChoco.activeProvider, 'chocolatey');
    assert.equal(pinnedChoco.reason, 'pinned-provider');

    const pinnedWeb = resolveActiveUpdateProvider({
      bindings: sampleBindings,
      installedVersion: '24.07',
      pinnedProvider: 'custom-web',
      customWebSource: { type: 'web', url: 'https://7-zip.org/', latestVersion: '24.10' },
      providerPriority: ['winget', 'chocolatey'],
    });
    assert.equal(pinnedWeb.activeProvider, 'custom-web');
    assert.equal(pinnedWeb.availableVersion, '24.10');
    assert.equal(pinnedWeb.hasUpdate, true);
  });
});

describe('multi-provider-logic: strictOriginLock fuer isolierte Provider', () => {
  it('verhindert Cross-Updates von Scoop/MS Store/npm/pip ueber Winget oder Chocolatey', () => {
    const scoopInstalledBindings = [
      {
        provider: 'scoop',
        packageId: '7zip',
        latestVersion: '24.08',
        installedViaThisProvider: true,
        confidence: 1,
        origin: 'installed',
        checkedAt: 1000,
      },
      {
        provider: 'winget',
        packageId: '7zip.7zip',
        latestVersion: '24.09',
        installedViaThisProvider: false,
        confidence: 0.95,
        origin: 'auto',
        checkedAt: 1000,
      },
    ];

    const locked = resolveActiveUpdateProvider({
      bindings: scoopInstalledBindings,
      installedVersion: '24.08',
      providerPriority: ['winget', 'scoop'],
      multiProviderStrategy: 'newest-version',
      strictOriginLock: true,
    });
    assert.equal(locked.activeProvider, 'scoop');
    assert.equal(locked.lockedToOriginProvider, 'scoop');
    assert.equal(locked.hasUpdate, false);

    // Bei deaktiviertem strictOriginLock darf Winget uebernehmen
    const unlocked = resolveActiveUpdateProvider({
      bindings: scoopInstalledBindings,
      installedVersion: '24.08',
      providerPriority: ['winget', 'scoop'],
      multiProviderStrategy: 'newest-version',
      strictOriginLock: false,
    });
    assert.equal(unlocked.activeProvider, 'winget');
    assert.equal(unlocked.lockedToOriginProvider, null);
    assert.equal(unlocked.hasUpdate, true);
  });

  it('clustert System-Manager gleicher Installation, trennt aber isolierte Oekosysteme', () => {
    const clustered = clusterInstalledPackages(
      [
        {
          id: 'winget:7zip.7zip',
          name: '7-Zip 24.08 (x64)',
          publisher: 'Igor Pavlov',
          installedVersion: '24.08',
          availableVersion: '24.09',
          hasUpdate: true,
          packageManager: 'winget',
          packageId: '7zip.7zip',
          installLocation: 'C:\\Program Files\\7-Zip',
        },
        {
          id: 'chocolatey:7zip',
          name: '7-Zip',
          publisher: 'Igor Pavlov',
          installedVersion: '24.08',
          availableVersion: '24.10',
          hasUpdate: true,
          packageManager: 'chocolatey',
          packageId: '7zip',
          installLocation: 'C:\\Program Files\\7-Zip',
        },
        {
          id: 'scoop:7zip',
          name: '7-Zip',
          publisher: 'Igor Pavlov',
          installedVersion: '24.08',
          availableVersion: '24.08',
          hasUpdate: false,
          packageManager: 'scoop',
          packageId: '7zip',
          installLocation: 'C:\\Users\\user\\scoop\\apps\\7zip\\current',
        },
      ],
      {
        providerPriority: ['winget', 'chocolatey', 'scoop'],
        multiProviderStrategy: 'priority-first',
        strictOriginLock: true,
      }
    );

    assert.equal(clustered.length, 2);
    const systemEntry = clustered.find((p) => p.packageManager === 'winget');
    const scoopEntry = clustered.find((p) => p.packageManager === 'scoop');
    assert.ok(systemEntry);
    assert.ok(scoopEntry);
    assert.equal(systemEntry.providerBindings.length, 2);
    assert.deepEqual(systemEntry.providerBindings.map((b) => b.provider).sort(), ['chocolatey', 'winget']);
    assert.equal(scoopEntry.providerBindings.length, 1);
  });
});

describe('multi-provider-logic: Fingerprint-Normalisierung & Confidence-Scoring', () => {
  it('normalisiert Produktnamen & Publisher und erkennt Editions- sowie Versions-Spur-Konflikte', () => {
    assert.equal(normalizeProductNameForMatch('7-Zip 24.08 (x64)'), '7 zip');
    assert.equal(normalizePublisherForMatch('Microsoft Corporation'), 'microsoft');
    assert.equal(extractMajorVersionTrack('Python 3.11.9 (64-bit)'), 'python:3.11');
    assert.equal(extractMajorVersionTrack('Python 3.12.4 (64-bit)'), 'python:3.12');
    assert.equal(hasProductEditionOrTrackConflict('Python 3.11.9', 'Python 3.12.4'), true);
    assert.equal(hasProductEditionOrTrackConflict('Visual Studio Code', 'Visual Studio Code Insiders'), true);
    assert.equal(hasProductEditionOrTrackConflict('Mozilla Firefox', 'Mozilla Firefox ESR'), true);
    assert.equal(hasProductEditionOrTrackConflict('7-Zip 24.08 (x64)', '7-Zip 24.09'), false);
    assert.equal(extractEditionTokens('Visual Studio Code Insiders').has('insiders'), true);
  });

  it('vergibt auto (>= 0.85), suggested (0.60..0.84) und reject (< 0.60) inkl. Negativtests', () => {
    const archive7z = {
      name: '7-Zip',
      binaryFingerprint: {
        kind: 'exe',
        productName: '7-Zip',
        companyName: 'Igor Pavlov',
        originalFilename: '7z.exe',
      },
    };
    const exactAuto = scoreArchiveCandidateMatch(archive7z, {
      provider: 'winget',
      packageId: '7zip.7zip',
      name: '7-Zip',
      publisher: 'Igor Pavlov',
    });
    assert.equal(exactAuto.origin, 'auto');
    assert.ok(exactAuto.score >= 0.85);

    // MSI ProductCode / UpgradeCode -> harter Auto-Match
    const archiveMsi = {
      name: 'Acme Tool',
      binaryFingerprint: {
        kind: 'msi',
        productName: 'Acme Tool',
        companyName: 'Acme Corp',
        productCode: '{11111111-2222-3333-4444-555555555555}',
        upgradeCode: '{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}',
      },
    };
    const msiMatch = scoreArchiveCandidateMatch(archiveMsi, {
      provider: 'winget',
      packageId: 'Acme.Tool',
      name: 'Acme Tool',
      upgradeCode: '{aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee}',
    });
    assert.equal(msiMatch.origin, 'auto');
    assert.ok(msiMatch.score >= 0.95);

    // Exakter Name ohne Publisher -> suggested (0.60..0.84)
    const suggestedMatch = scoreArchiveCandidateMatch(
      { name: 'Notepad++' },
      { provider: 'chocolatey', packageId: 'notepadplusplus', name: 'Notepad++', publisher: '' }
    );
    assert.equal(suggestedMatch.origin, 'suggested');
    assert.ok(suggestedMatch.score >= 0.6 && suggestedMatch.score < 0.85);

    // Negativtest 1: Python 3.11 vs Python 3.12 -> reject
    const pyConflict = scoreArchiveCandidateMatch(
      {
        name: 'Python 3.11',
        binaryFingerprint: { productName: 'Python 3.11.9', companyName: 'Python Software Foundation' },
      },
      {
        provider: 'winget',
        packageId: 'Python.Python.3.12',
        name: 'Python 3.12',
        publisher: 'Python Software Foundation',
      }
    );
    assert.equal(pyConflict.origin, 'reject');
    assert.equal(pyConflict.score, 0);

    // Negativtest 2: VS Code vs VS Code Insiders -> reject
    const vscodeConflict = scoreArchiveCandidateMatch(
      {
        name: 'Visual Studio Code',
        binaryFingerprint: { productName: 'Visual Studio Code', companyName: 'Microsoft Corporation' },
      },
      {
        provider: 'winget',
        packageId: 'Microsoft.VisualStudioCode.Insiders',
        name: 'Visual Studio Code Insiders',
        publisher: 'Microsoft',
      }
    );
    assert.equal(vscodeConflict.origin, 'reject');
    assert.equal(vscodeConflict.score, 0);

    // Negativtest 3: Abweichender Publisher -> reject
    const wrongPub = scoreArchiveCandidateMatch(
      { name: 'VLC', binaryFingerprint: { productName: 'VLC media player', companyName: 'VideoLAN' } },
      { provider: 'winget', packageId: 'FakeCorp.VLC', name: 'VLC media player', publisher: 'FakeCorp Inc.' }
    );
    assert.equal(wrongPub.origin, 'reject');
    assert.ok(wrongPub.score < 0.6);
  });
});

describe('multi-provider-logic: Schutz manueller Overrides & abgelehnter Vorschlaege', () => {
  it('ueberschreibt niemals origin: manual und ignoriert rejectedBindings', () => {
    const legacy = deriveManualBindingsFromItem({
      wingetId: 'VideoLAN.VLC',
      webVersion: '3.0.21',
    });
    assert.equal(legacy.length, 1);
    assert.equal(legacy[0].origin, 'manual');
    assert.equal(legacy[0].confidence, 1);

    const merged = mergeProviderBindings(
      legacy,
      [
        // Auto versucht manuelles Binding herunterzustufen -> origin bleibt 'manual'
        {
          provider: 'winget',
          packageId: 'VideoLAN.VLC',
          latestVersion: '3.0.22',
          confidence: 0.88,
          origin: 'auto',
          checkedAt: 5000,
        },
        // Abgelehnter Vorschlag -> darf nicht aufgenommen werden
        {
          provider: 'chocolatey',
          packageId: 'vlc-wrong',
          latestVersion: '3.0.99',
          confidence: 0.72,
          origin: 'suggested',
          checkedAt: 5000,
        },
      ],
      {
        rejectedBindings: [{ provider: 'chocolatey', packageId: 'vlc-wrong', rejectedAt: 4000 }],
      }
    );

    assert.equal(merged.length, 1);
    assert.equal(merged[0].origin, 'manual');
    assert.equal(merged[0].confidence, 1);
    assert.equal(merged[0].latestVersion, '3.0.22');

    // Vorgeschlagene Bindings (origin: 'suggested') werden nicht automatisch fuer Updates genutzt
    const res = resolveActiveUpdateProvider({
      bindings: [
        {
          provider: 'winget',
          packageId: 'Some.App',
          latestVersion: '9.9.9',
          confidence: 0.75,
          origin: 'suggested',
          checkedAt: 1000,
        },
      ],
      installedVersion: '1.0.0',
      providerPriority: ['winget'],
    });
    assert.equal(res.activeProvider, null);
    assert.equal(res.hasUpdate, false);
  });
});

describe('multi-provider-logic: Ordnernamen-Toleranz, False-Positive-Fallen & installed-merger Integration', () => {
  it('normalisiert Ordnernamen mit Unterstrichen, Bindestrichen und Punkten wie Leerzeichen', () => {
    assert.equal(normalizeProductNameForMatch('FileZilla_FTP_Client'), 'filezilla ftp client');
    assert.equal(normalizeProductNameForMatch('VLC_Media_Player_Setup_x64.exe'), 'vlc media player');
    assert.equal(normalizeProductNameForMatch('7-Zip_24.08_x64'), '7 zip');
    assert.equal(normalizeProductNameForMatch('My.Cool.App'), 'my cool app');

    const scored = scoreArchiveCandidateMatch(
      { name: 'FileZilla_FTP_Client', binaryFingerprint: { companyName: 'Tim Kosse' } },
      {
        provider: 'winget',
        packageId: 'TimKosse.FileZilla.Client',
        name: 'FileZilla FTP Client',
        publisher: 'Tim Kosse',
      }
    );
    assert.equal(scored.origin, 'auto');
    assert.ok(scored.score >= 0.85);
  });

  it('erkennt Editionen, Kanaele und Major-Tracks zuverlaessig (.NET 6 vs 8, Java 8 vs 21, Firefox Dev, 7-Zip ZS, OBS vs Streamlabs)', () => {
    assert.equal(extractMajorVersionTrack('.NET 6'), 'dotnet:6');
    assert.equal(extractMajorVersionTrack('.NET 8'), 'dotnet:8');
    assert.equal(extractMajorVersionTrack('Microsoft .NET Desktop Runtime 6.0'), 'dotnet:6');
    assert.equal(extractMajorVersionTrack('Microsoft .NET 8.0 Runtime'), 'dotnet:8');
    assert.equal(extractMajorVersionTrack('Java 8 Update 421'), 'java:8');
    assert.equal(extractMajorVersionTrack('Java 21'), 'java:21');

    assert.equal(hasProductEditionOrTrackConflict('.NET 6', '.NET 8'), true);
    assert.equal(hasProductEditionOrTrackConflict('Java 8', 'Java 21'), true);
    assert.equal(hasProductEditionOrTrackConflict('Mozilla Firefox', 'Mozilla Firefox Developer Edition'), true);
    assert.equal(hasProductEditionOrTrackConflict('7-Zip', '7-Zip ZS'), true);
    assert.equal(hasProductEditionOrTrackConflict('OBS Studio', 'Streamlabs OBS'), true);

    const zsReject = scoreArchiveCandidateMatch(
      { name: '7-Zip', binaryFingerprint: { productName: '7-Zip', companyName: 'Igor Pavlov' } },
      { provider: 'winget', packageId: 'mcmilk.7zip-zstd', name: '7-Zip ZS', publisher: 'Igor Pavlov' }
    );
    assert.equal(zsReject.origin, 'reject');
    assert.equal(zsReject.score, 0);

    const ffDevReject = scoreArchiveCandidateMatch(
      { name: 'Firefox', binaryFingerprint: { productName: 'Mozilla Firefox', companyName: 'Mozilla' } },
      {
        provider: 'winget',
        packageId: 'Mozilla.Firefox.DeveloperEdition',
        name: 'Mozilla Firefox Developer Edition',
        publisher: 'Mozilla',
      }
    );
    assert.equal(ffDevReject.origin, 'reject');
    assert.equal(ffDevReject.score, 0);

    const dotnetReject = scoreArchiveCandidateMatch(
      { name: 'Microsoft .NET 6', binaryFingerprint: { productName: '.NET 6', companyName: 'Microsoft' } },
      {
        provider: 'winget',
        packageId: 'Microsoft.DotNet.Runtime.8',
        name: 'Microsoft .NET Runtime 8',
        publisher: 'Microsoft',
      }
    );
    assert.equal(dotnetReject.origin, 'reject');
    assert.equal(dotnetReject.score, 0);
  });

  it('verwirft generische Installer-Metadaten (Setup, Installer, Bootstrap, leer, reine Versionen) immer', () => {
    for (const label of ['Setup', 'Installer', 'Bootstrap', 'Bootstrapper', '', '   ', '24.08', 'v1.2.3.4', 'NSIS']) {
      assert.equal(isGenericInstallerLabel(label), true, `Erwartet generisch fuer "${label}"`);
    }
    assert.equal(isGenericInstallerLabel('7-Zip'), false);
    assert.equal(isGenericInstallerLabel('Visual Studio Code'), false);

    const genericArchive = scoreArchiveCandidateMatch(
      { name: 'Setup', binaryFingerprint: { productName: 'Bootstrap', fileDescription: 'Installer' } },
      { provider: 'winget', packageId: 'Any.Setup', name: 'Setup', publisher: '' }
    );
    assert.equal(genericArchive.origin, 'reject');
    assert.equal(genericArchive.score, 0);

    const pureVersionArchive = scoreArchiveCandidateMatch(
      { name: '24.08', binaryFingerprint: { productName: '24.08.0.0' } },
      { provider: 'winget', packageId: 'Tool.2408', name: '24.08', publisher: '' }
    );
    assert.equal(pureVersionArchive.origin, 'reject');
    assert.equal(pureVersionArchive.score, 0);
  });

  it('verhindert in mergeInstalledSoftware falsche Archiv-Zuordnungen bei Editions-Konflikten oder generischen Fingerprints', () => {
    const merged = mergeInstalledSoftware({
      wingetExports: [
        { packageId: 'Microsoft.VisualStudioCode.Insiders', name: 'Visual Studio Code Insiders', version: '1.95.0' },
        { packageId: 'Random.Installer', name: 'Setup', version: '1.0.0' },
      ],
      wingetUpgrades: [],
      catalogItems: [
        { id: 'cat-vscode', name: 'Visual Studio Code', path: 'VSCode' },
        {
          id: 'cat-generic',
          name: 'Mein Spezialtool',
          path: 'Spezial',
          binaryFingerprint: { productName: 'Setup', companyName: '' },
        },
      ],
      providerPriority: ['winget', 'chocolatey', 'scoop'],
      strictOriginLock: true,
    });

    const insiders = merged.find((p) => p.packageId === 'Microsoft.VisualStudioCode.Insiders');
    assert.ok(insiders);
    assert.equal(insiders.inArchive, false);
    assert.equal(insiders.archiveItemId, null);

    const randomSetup = merged.find((p) => p.packageId === 'Random.Installer');
    assert.ok(randomSetup);
    assert.equal(randomSetup.inArchive, false);
    assert.equal(randomSetup.archiveItemId, null);
  });
});
