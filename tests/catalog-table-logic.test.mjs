import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildCatalogTableRowModel,
  getCatalogTableColumns,
  resolveCatalogTableSources,
} from '../src/shared/catalog-table-logic.js';
import { getPackageStatus } from '../src/shared/unified-packages.js';

describe('catalog-table-logic: getCatalogTableColumns', () => {
  it('liefert im Tab Updates standardmaessig Neueste Version und Installiert', () => {
    const cols = getCatalogTableColumns('updates', { updateScope: 'installed' });
    assert.deepEqual(
      cols.map((c) => c.id),
      ['select', 'name', 'packageId', 'latestVersion', 'installedVersion', 'source', 'status', 'actions']
    );
  });

  it('zeigt im Tab Updates mit Scope archive statt Installiert die Archiv-Version', () => {
    const cols = getCatalogTableColumns('updates', { updateScope: 'archive' });
    assert.deepEqual(
      cols.map((c) => c.id),
      ['select', 'name', 'packageId', 'latestVersion', 'archiveVersion', 'source', 'status', 'actions']
    );
  });

  it('liefert im Tab Installiert nur die Spalte Installiert fuer Versionen', () => {
    const cols = getCatalogTableColumns('installed');
    assert.deepEqual(
      cols.map((c) => c.id),
      ['select', 'name', 'packageId', 'installedVersion', 'source', 'status', 'actions']
    );
  });

  it('liefert im Tab Archiv die Spalten Archiv-Version und Installiert', () => {
    const cols = getCatalogTableColumns('archive');
    assert.deepEqual(
      cols.map((c) => c.id),
      ['select', 'name', 'packageId', 'archiveVersion', 'installedVersion', 'source', 'status', 'actions']
    );
  });
});

describe('catalog-table-logic: resolveCatalogTableSources & buildCatalogTableRowModel', () => {
  it('ermittelt Quellen-Badges fuer Archiv, Paketmanager, GitHub/Web und Registry korrekt', () => {
    assert.deepEqual(
      resolveCatalogTableSources({ inArchive: true, packageManager: 'winget', packageId: 'VideoLAN.VLC' }),
      [
        { kind: 'archive', id: 'archive' },
        { kind: 'provider', id: 'winget' },
      ]
    );

    assert.deepEqual(resolveCatalogTableSources({ inArchive: true, webSourceType: 'github' }), [
      { kind: 'archive', id: 'archive' },
      { kind: 'webSource', id: 'github' },
    ]);

    assert.deepEqual(resolveCatalogTableSources({ inArchive: false, packageManager: 'scoop' }), [
      { kind: 'provider', id: 'scoop' },
    ]);

    assert.deepEqual(resolveCatalogTableSources({ inArchive: false, origin: 'pc', pcSource: 'registry' }), [
      { kind: 'registry', id: 'registry' },
    ]);
  });

  it('bereitet Versionswerte, Farbtone und Archiv-Hinweise korrekt auf', () => {
    const pkgWebUpdate = {
      id: 'arch-vlc',
      name: 'VLC Media Player',
      origin: 'both',
      inArchive: true,
      isInstalled: true,
      packageManager: 'winget',
      packageId: 'VideoLAN.VLC',
      installedVersion: '3.0.20',
      lastFiles: ['C:\\Archiv\\VLC\\vlc_v3.0.20.exe'],
      webVersion: '3.0.21',
    };
    const stWeb = getPackageStatus(pkgWebUpdate);
    const rowWeb = buildCatalogTableRowModel(pkgWebUpdate, stWeb, { tab: 'updates', updateScope: 'installed' });
    assert.equal(rowWeb.packageId, 'VideoLAN.VLC');
    assert.equal(rowWeb.latestVersion, '3.0.21');
    assert.equal(rowWeb.latestVersionTone, 'web');
    assert.equal(rowWeb.installedVersion, '3.0.20');
    assert.equal(rowWeb.archiveVersion, '3.0.20');
    assert.equal(rowWeb.showArchiveHintInUpdates, false);

    const pkgArchiveOnlyWebUpd = {
      id: 'arch-only',
      name: 'Archiv Tool',
      origin: 'archive',
      inArchive: true,
      isInstalled: false,
      webSourceType: 'web',
      lastFiles: ['C:\\Archiv\\Tool\\tool_v1.0.0.exe'],
      webVersion: '1.2.0',
    };
    const stArchOnly = getPackageStatus(pkgArchiveOnlyWebUpd);
    const rowBoth = buildCatalogTableRowModel(pkgArchiveOnlyWebUpd, stArchOnly, {
      tab: 'updates',
      updateScope: 'both',
    });
    assert.equal(rowBoth.latestVersion, '1.2.0');
    assert.equal(rowBoth.installedVersion, '');
    assert.equal(rowBoth.archiveVersion, '1.0.0');
    assert.equal(rowBoth.showArchiveHintInUpdates, true);
    assert.deepEqual(rowBoth.sources, [
      { kind: 'archive', id: 'archive' },
      { kind: 'webSource', id: 'web' },
    ]);
  });
});
