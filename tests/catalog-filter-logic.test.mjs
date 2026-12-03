import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  getSelectedDownloadableArchiveItems,
  isCatalogFilterOptionAvailable,
  matchesCatalogStatusFilter,
  normalizeCatalogFilterMode,
  summarizeUpdateExecutionOptions,
} from '../src/shared/catalog-filter-logic.ts';

describe('catalog-filter-logic: Tab-Filteroptionen & Normalisierung', () => {
  it('steuert verfuegbare Filteroptionen sauber pro Tab', () => {
    assert.equal(isCatalogFilterOptionAvailable('archive', 'all'), true);
    assert.equal(isCatalogFilterOptionAvailable('archive', 'any-update'), true);
    assert.equal(isCatalogFilterOptionAvailable('archive', 'installed'), true);
    assert.equal(isCatalogFilterOptionAvailable('archive', 'missing-path'), true);

    assert.equal(isCatalogFilterOptionAvailable('updates', 'webupdate'), true);
    assert.equal(isCatalogFilterOptionAvailable('updates', 'archiveupdate'), true);
    assert.equal(isCatalogFilterOptionAvailable('updates', 'installed'), true);
    assert.equal(isCatalogFilterOptionAvailable('updates', 'missing-web'), true);
    assert.equal(isCatalogFilterOptionAvailable('updates', 'any-update'), false);

    assert.equal(isCatalogFilterOptionAvailable('installed', 'any-update'), true);
    assert.equal(isCatalogFilterOptionAvailable('installed', 'webupdate'), true);
    assert.equal(isCatalogFilterOptionAvailable('installed', 'installed'), false);
  });

  it('normalisiert ungueltige oder im Tab ausgeblendete Filter auf all', () => {
    assert.equal(normalizeCatalogFilterMode('updates', 'webupdate'), 'webupdate');
    assert.equal(normalizeCatalogFilterMode('updates', 'any-update'), 'all');
    assert.equal(normalizeCatalogFilterMode('installed', 'installed'), 'all');
    assert.equal(normalizeCatalogFilterMode('archive', 'invalid'), 'all');
  });
});

describe('catalog-filter-logic: matchesCatalogStatusFilter', () => {
  const archiveWithWebUpdate = {
    id: 'arch-vlc',
    inArchive: true,
    isInstalled: true,
    softwareType: 'default',
    webSourceType: 'winget',
    wingetId: 'VideoLAN.VLC',
    installPaths: ['C:\\Program Files\\VideoLAN\\VLC\\vlc.exe'],
  };
  const archiveOnlyLocalUpdate = {
    id: 'arch-tool',
    inArchive: true,
    isInstalled: true,
    softwareType: 'default',
    webSourceType: 'none',
    autoPaths: [],
    installPaths: [],
  };
  const portableNoPath = {
    id: 'arch-port',
    inArchive: true,
    isInstalled: false,
    softwareType: 'portable',
    webSourceType: 'github',
    webVersionUrl: 'https://github.com/org/repo',
  };

  it('filtert Online-, Archiv-, Installiert- und Wartungszustaende korrekt', () => {
    const webSt = { hasWebUpdate: true, hasArchiveUpdate: false };
    const archSt = { hasWebUpdate: false, hasArchiveUpdate: true };
    const noneSt = { hasWebUpdate: false, hasArchiveUpdate: false };

    assert.equal(matchesCatalogStatusFilter(archiveWithWebUpdate, webSt, 'all'), true);
    assert.equal(matchesCatalogStatusFilter(archiveWithWebUpdate, webSt, 'webupdate'), true);
    assert.equal(matchesCatalogStatusFilter(archiveWithWebUpdate, webSt, 'archiveupdate'), false);
    assert.equal(matchesCatalogStatusFilter(archiveWithWebUpdate, webSt, 'any-update'), true);
    assert.equal(matchesCatalogStatusFilter(archiveWithWebUpdate, webSt, 'installed'), true);
    assert.equal(matchesCatalogStatusFilter(archiveWithWebUpdate, webSt, 'missing-path'), false);
    assert.equal(matchesCatalogStatusFilter(archiveWithWebUpdate, webSt, 'missing-web'), false);

    assert.equal(matchesCatalogStatusFilter(archiveOnlyLocalUpdate, archSt, 'archiveupdate'), true);
    assert.equal(matchesCatalogStatusFilter(archiveOnlyLocalUpdate, archSt, 'webupdate'), false);
    assert.equal(matchesCatalogStatusFilter(archiveOnlyLocalUpdate, archSt, 'missing-path'), true);
    assert.equal(matchesCatalogStatusFilter(archiveOnlyLocalUpdate, archSt, 'missing-web'), true);

    assert.equal(matchesCatalogStatusFilter(portableNoPath, noneSt, 'missing-path'), false);
    assert.equal(matchesCatalogStatusFilter(portableNoPath, noneSt, 'installed'), false);
    assert.equal(matchesCatalogStatusFilter(portableNoPath, noneSt, 'any-update'), false);
  });
});

describe('catalog-filter-logic: getSelectedDownloadableArchiveItems', () => {
  it('liefert nur ausgewaehlte Archiv-Pakete mit herunterladbarem Online-Update', () => {
    const entries = [
      {
        item: {
          id: 'arch-winget',
          inArchive: true,
          webSourceType: 'winget',
          wingetId: 'VideoLAN.VLC',
        },
        st: { hasWebUpdate: true, isIgnoredUpdate: false },
      },
      {
        item: {
          id: 'arch-no-dl',
          inArchive: true,
          webSourceType: 'website',
          downloadUrl: '',
        },
        st: { hasWebUpdate: true, isIgnoredUpdate: false },
      },
      {
        item: {
          id: 'pc-only',
          inArchive: false,
          packageManager: 'winget',
          packageId: 'Git.Git',
        },
        st: { hasWebUpdate: true, isIgnoredUpdate: false },
      },
      {
        item: {
          id: 'arch-github-unselected',
          inArchive: true,
          webSourceType: 'github',
          webVersionUrl: 'https://github.com/org/app',
        },
        st: { hasWebUpdate: true, isIgnoredUpdate: false },
      },
    ];

    const selected = getSelectedDownloadableArchiveItems(entries, new Set(['arch-winget', 'arch-no-dl', 'pc-only']));
    assert.deepEqual(
      selected.map((i) => i.id),
      ['arch-winget']
    );
  });
});

describe('catalog-filter-logic: summarizeUpdateExecutionOptions', () => {
  it('erlaubt bei normalen Paketen sowohl interaktiv als auch silent', () => {
    const summary = summarizeUpdateExecutionOptions([
      { id: '1', name: 'VLC', installMode: 'interactive' },
      { id: '2', name: '7-Zip', installMode: 'silent' },
    ]);
    assert.equal(summary.total, 2);
    assert.equal(summary.protectedCount, 0);
    assert.equal(summary.allowInteractive, true);
    assert.equal(summary.allowSilent, true);
  });

  it('sperrt Silent wenn alle Pakete Adware-geschuetzt sind und markiert Mischfaelle', () => {
    const allProt = summarizeUpdateExecutionOptions([
      { id: '1', name: 'Protected Tool', installMode: 'interactive-required' },
    ]);
    assert.equal(allProt.allProtected, true);
    assert.equal(allProt.allowInteractive, true);
    assert.equal(allProt.allowSilent, false);

    const mixed = summarizeUpdateExecutionOptions([
      { id: '1', name: 'Protected Tool', installMode: 'interactive-required' },
      { id: '2', name: '7-Zip', installMode: 'interactive' },
    ]);
    assert.equal(mixed.protectedCount, 1);
    assert.equal(mixed.allowInteractive, true);
    assert.equal(mixed.allowSilent, true);
  });

  it('beachtet Policy-Vorgaben (silentOnly & adwareConflict)', () => {
    const silentOnlySummary = summarizeUpdateExecutionOptions(
      [{ id: '1', name: '7-Zip', installMode: 'interactive' }],
      () => ({ allowed: true, silentOnly: true, adwareConflict: false })
    );
    assert.equal(silentOnlySummary.allSilentOnly, true);
    assert.equal(silentOnlySummary.allowInteractive, false);
    assert.equal(silentOnlySummary.allowSilent, true);

    const conflictSummary = summarizeUpdateExecutionOptions(
      [{ id: '1', name: 'Protected Tool', installMode: 'interactive-required' }],
      () => ({ allowed: false, silentOnly: true, adwareConflict: true })
    );
    assert.equal(conflictSummary.allBlocked, true);
    assert.equal(conflictSummary.allowInteractive, false);
    assert.equal(conflictSummary.allowSilent, false);
  });
});
