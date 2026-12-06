import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  SCHEMA_VERSIONS,
  validateCatalogJson,
  validateConfigJson,
  validateMetaJson,
  validateRegistryDumpJson,
  validateStateJson,
  wrapCatalogEnvelope,
} from '../src/shared/schema-validator.ts';

describe('schema-validator', () => {
  it('validiert config.json und faellt bei defekten Feldtypen auf Defaults zurueck', () => {
    const defaults = {
      targetPath: '../software',
      archivePaths: ['../software'],
      nestedDepth: 1,
      versionCompareDepth: 3,
      silentInstall: false,
      enabledProviders: ['winget'],
    };

    const res = validateConfigJson(
      {
        targetPath: 12345,
        archivePaths: 'not-an-array',
        nestedDepth: 'broken',
        versionCompareDepth: 99,
        silentInstall: 'yes',
        enabledProviders: { bad: true },
        customExtra: 'preserved',
      },
      defaults
    );

    assert.equal(res.valid, true);
    assert.equal(res.migrated, true);
    assert.equal(res.data.schemaVersion, SCHEMA_VERSIONS.config);
    assert.equal(res.data.targetPath, '../software');
    assert.deepEqual(res.data.archivePaths, ['../software']);
    assert.equal(res.data.nestedDepth, 1);
    assert.equal(res.data.versionCompareDepth, 4);
    assert.equal(res.data.silentInstall, false);
    assert.deepEqual(res.data.enabledProviders, ['winget']);
    assert.equal(res.data.customExtra, 'preserved');
    assert.ok(res.warnings.length >= 5);
  });

  it('akzeptiert eine leere Archiv-Konfiguration (archivePaths: [], targetPath: "") ohne Warnungen', () => {
    const defaults = {
      targetPath: '../software',
      archivePaths: ['../software'],
      nestedDepth: 1,
      versionCompareDepth: 3,
      silentInstall: false,
      enabledProviders: ['winget'],
    };

    const explicitEmpty = validateConfigJson(
      {
        schemaVersion: SCHEMA_VERSIONS.config,
        archivePaths: [],
        targetPath: '',
      },
      defaults
    );
    assert.equal(explicitEmpty.valid, true);
    assert.deepEqual(explicitEmpty.warnings, []);
    assert.deepEqual(explicitEmpty.data.archivePaths, []);
    assert.equal(explicitEmpty.data.targetPath, '');

    const archivePathsEmptyOnly = validateConfigJson(
      {
        schemaVersion: SCHEMA_VERSIONS.config,
        archivePaths: [],
      },
      defaults
    );
    assert.equal(archivePathsEmptyOnly.valid, true);
    assert.deepEqual(archivePathsEmptyOnly.warnings, []);
    assert.deepEqual(archivePathsEmptyOnly.data.archivePaths, []);
    assert.equal(archivePathsEmptyOnly.data.targetPath, '');
  });

  it('validiert state.json und bereinigt kaputte Maps/Arrays', () => {
    const res = validateStateJson(
      {
        schemaVersion: 1,
        installedVersions: 'corrupt',
        ignoredUpdates: 'not-array',
        scanOnStartup: 'nope',
      },
      { installedVersions: {}, ignoredUpdates: [], scanOnStartup: true }
    );

    assert.equal(res.valid, true);
    assert.deepEqual(res.data.installedVersions, {});
    assert.deepEqual(res.data.ignoredUpdates, []);
    assert.equal(res.data.scanOnStartup, true);
    assert.equal(res.warnings.length, 3);
  });

  it('validiert meta.json und filtert ungueltige SHA-256-Eintraege in fileHashes', () => {
    const validHash = 'a'.repeat(64);
    const res = validateMetaJson(
      {
        name: '7-Zip',
        tags: ['Archiv', 123, ''],
        keepAllVersions: 'true',
        fileHashes: {
          '7z2409-x64.exe': validHash.toUpperCase(),
          'bad.exe': 'not-a-sha256',
        },
      },
      'Fallback'
    );

    assert.equal(res.valid, true);
    assert.equal(res.data.schemaVersion, SCHEMA_VERSIONS.meta);
    assert.deepEqual(res.data.tags, ['Archiv']);
    assert.equal(res.data.keepAllVersions, false);
    assert.deepEqual(res.data.fileHashes, { '7z2409-x64.exe': validHash });
  });

  it('akzeptiert bei catalog.json sowohl Legacy-Arrays als auch das versionierte Envelope-Format', () => {
    const legacy = validateCatalogJson([{ id: 'app1', name: 'App 1', path: 'App1' }, null, { id: '', name: '' }]);
    assert.equal(legacy.valid, true);
    assert.equal(legacy.migrated, true);
    assert.equal(legacy.items.length, 1);
    assert.equal(legacy.items[0].id, 'app1');

    const wrapped = wrapCatalogEnvelope(legacy.items);
    assert.equal(wrapped.schemaVersion, SCHEMA_VERSIONS.catalog);
    const reloaded = validateCatalogJson(wrapped);
    assert.equal(reloaded.valid, true);
    assert.equal(reloaded.migrated, false);
    assert.equal(reloaded.items.length, 1);
  });

  it('validiert Registry-Einzelobjekte und Arrays mit camelCase/PascalCase gemischt', () => {
    const single = validateRegistryDumpJson({
      DisplayName: 'Test Tool',
      DisplayVersion: '2.0.1',
      SystemComponent: '1',
    });
    assert.equal(single.valid, true);
    assert.equal(single.entries.length, 1);
    assert.equal(single.entries[0].displayName, 'Test Tool');
    assert.equal(single.entries[0].systemComponent, 1);

    const invalid = validateRegistryDumpJson('garbage');
    assert.equal(invalid.valid, false);
    assert.deepEqual(invalid.entries, []);
  });
});
