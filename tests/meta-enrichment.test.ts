import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  getLocalEnrichmentCachePath,
  overlayLocalEnrichmentOnCatalogItem,
  persistArchiveMetaEnrichmentAsync,
  readLocalEnrichmentCacheAsync,
} from '../src/main/archive-enrichment-store.ts';
import { createArchiveAutoResolver } from '../src/main/auto-resolver-core.ts';
import { mergeInstalledSoftware } from '../src/shared/installed-merger.ts';
import {
  AUTO_ENRICH_MIN_CONFIDENCE,
  classifyArchiveWriteError,
  mergeEnrichedMetaJson,
  normalizeMatchAliases,
} from '../src/shared/meta-enrichment-logic.ts';
import { scoreArchiveCandidateMatch } from '../src/shared/multi-provider-logic.ts';
import { validateCatalogJson, validateConfigJson, validateMetaJson } from '../src/shared/schema-validator.ts';
import {
  buildSettingsSavePlan,
  createSettingsDraft,
  hasSettingsDraftChanges,
} from '../src/shared/settings-draft-logic.ts';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCANNER_SCRIPT = path.resolve(__dirname, '../src/scanner/scanner.ts');

function makeTempDir(prefix = 'sk-meta-enrich-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFsError(code: string, message: string): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

describe('meta-enrichment-logic: mergeEnrichedMetaJson Schutz- & Konfliktregeln', () => {
  it('schuetzt manuelle Felder (name, wingetId, packageManager, packageId, customScraper, origin: manual)', () => {
    const existingMeta = {
      schemaVersion: 1,
      name: 'Mein_Spezial_7Zip',
      wingetId: 'Manual.Custom7z',
      packageManager: 'winget',
      packageId: 'Manual.Custom7z',
      customScraper: { selector: '.version-tag', attr: 'data-ver' },
      webVersionUrl: 'https://example.invalid/7zip',
      providerBindings: [
        {
          provider: 'winget',
          packageId: 'Manual.Custom7z',
          latestVersion: '24.08',
          installedViaThisProvider: false,
          confidence: 1,
          origin: 'manual',
          checkedAt: 1000,
        },
      ],
    };

    const res = mergeEnrichedMetaJson(existingMeta, {
      source: 'cross-learn',
      detectedName: '7-Zip',
      matchAliases: ['7-Zip', '7-Zip 24.09 (x64)'],
      providerBindings: [
        // Konflikt mit manuellem Winget-Binding -> muss blockiert werden
        {
          provider: 'winget',
          packageId: '7zip.7zip',
          latestVersion: '24.09',
          installedViaThisProvider: true,
          confidence: 1,
          origin: 'installed',
          checkedAt: 5000,
        },
        // Zusaetzlicher, nicht-konfliktbehafteter Provider -> darf ergaenzt werden
        {
          provider: 'chocolatey',
          packageId: '7zip',
          latestVersion: '24.09',
          installedViaThisProvider: true,
          confidence: 1,
          origin: 'installed',
          checkedAt: 5000,
        },
      ],
      pinnedProvider: 'chocolatey', // Automatische Quellen duerfen pinnedProvider niemals setzen
    });

    assert.equal(res.changed, true);
    assert.equal(res.meta.name, 'Mein_Spezial_7Zip');
    assert.equal(res.meta.wingetId, 'Manual.Custom7z');
    assert.equal(res.meta.packageManager, 'winget');
    assert.equal(res.meta.packageId, 'Manual.Custom7z');
    assert.deepEqual(res.meta.customScraper, { selector: '.version-tag', attr: 'data-ver' });
    assert.equal(res.meta.webVersionUrl, 'https://example.invalid/7zip');
    assert.equal(res.meta.detectedName, '7-Zip');
    assert.equal(res.meta.pinnedProvider, undefined);

    const bindings = res.meta.providerBindings as Array<{ provider: string; packageId: string; origin: string }>;
    assert.equal(bindings.length, 2);
    const wingetBinding = bindings.find((b) => b.provider === 'winget');
    assert.equal(wingetBinding?.packageId, 'Manual.Custom7z');
    assert.equal(wingetBinding?.origin, 'manual');
    const chocoBinding = bindings.find((b) => b.provider === 'chocolatey');
    assert.equal(chocoBinding?.packageId, '7zip');
    assert.equal(chocoBinding?.origin, 'installed');
  });

  it('verhindert suggested-Leak und Auto-Treffer unter 0.90 im Archiv (bleiben localOnlyBindings)', () => {
    const existingMeta = {
      schemaVersion: 1,
      name: 'NotepadPlusPlus',
    };

    const res = mergeEnrichedMetaJson(existingMeta, {
      source: 'auto-resolver',
      providerBindings: [
        {
          provider: 'winget',
          packageId: 'Notepad++.Notepad++',
          latestVersion: '8.7.1',
          installedViaThisProvider: false,
          confidence: 0.74,
          origin: 'suggested',
          checkedAt: 2000,
        },
        {
          provider: 'chocolatey',
          packageId: 'notepadplusplus',
          latestVersion: '8.7.1',
          installedViaThisProvider: false,
          confidence: 0.87,
          origin: 'auto',
          checkedAt: 2000,
        },
      ],
    });

    assert.equal(res.changed, false);
    assert.deepEqual(res.changedFields, []);
    assert.equal(res.meta.providerBindings, undefined);
    assert.equal(res.localOnlyBindings.length, 2);

    // Hoch sicherer Treffer (>= 0.90) oder exakter MSI-Match wird uebernommen
    const highConfRes = mergeEnrichedMetaJson(existingMeta, {
      source: 'auto-resolver',
      detectedName: 'Notepad++',
      providerBindings: [
        {
          provider: 'winget',
          packageId: 'Notepad++.Notepad++',
          latestVersion: '8.7.1',
          installedViaThisProvider: false,
          confidence: AUTO_ENRICH_MIN_CONFIDENCE,
          origin: 'auto',
          checkedAt: 3000,
        },
      ],
    });
    assert.equal(highConfRes.changed, true);
    assert.equal(highConfRes.localOnlyBindings.length, 0);
    assert.equal(highConfRes.meta.detectedName, 'Notepad++');
    assert.equal((highConfRes.meta.providerBindings as unknown[]).length, 1);

    // Exakter MSI-ProductCode/UpgradeCode-Match wird ebenfalls akzeptiert
    const msiRes = mergeEnrichedMetaJson(existingMeta, {
      source: 'auto-resolver',
      exactMsiMatch: true,
      providerBindings: [
        {
          provider: 'winget',
          packageId: 'Acme.MsiTool',
          latestVersion: '2.0.0',
          installedViaThisProvider: false,
          confidence: 0.88,
          origin: 'auto',
          checkedAt: 3000,
        },
      ],
    });
    assert.equal(msiRes.changed, true);
    assert.equal((msiRes.meta.providerBindings as unknown[]).length, 1);
  });

  it('erkennt No-Op ohne Timestamp-Rauschen (checkedAt / rejectedAt loesen keinen Write aus)', () => {
    const existingMeta = {
      schemaVersion: 1,
      name: 'FileZilla_FTP',
      detectedName: 'FileZilla Client',
      matchAliases: ['FileZilla Client'],
      providerBindings: [
        {
          provider: 'winget',
          packageId: 'TimKosse.FileZilla.Client',
          latestVersion: '3.68.1',
          installedViaThisProvider: true,
          confidence: 1,
          origin: 'installed',
          checkedAt: 1000,
        },
      ],
      rejectedBindings: [{ provider: 'chocolatey', packageId: 'filezilla-wrong', rejectedAt: 500 }],
    };

    const repeat = mergeEnrichedMetaJson(existingMeta, {
      source: 'cross-learn',
      detectedName: 'FileZilla Client',
      matchAliases: ['filezilla client', 'FileZilla Client'],
      providerBindings: [
        {
          provider: 'winget',
          packageId: 'TimKosse.FileZilla.Client',
          latestVersion: '3.68.1',
          installedViaThisProvider: true,
          confidence: 1,
          origin: 'installed',
          checkedAt: 999999,
        },
      ],
      rejectedBindings: [{ provider: 'chocolatey', packageId: 'filezilla-wrong', rejectedAt: 888888 }],
    });

    assert.equal(repeat.changed, false);
    assert.deepEqual(repeat.changedFields, []);
    const bindings = repeat.meta.providerBindings as Array<{ checkedAt: number }>;
    assert.equal(bindings[0].checkedAt, 1000);
  });

  it('dedupliziert matchAliases und filtert generische Labels sowie Editions-Konflikte heraus', () => {
    const aliases = normalizeMatchAliases(
      ['FileZilla Client'],
      [
        'filezilla client',
        'FileZilla  Client',
        'FileZilla FTP Client',
        'Setup',
        'Installer',
        '24.09',
        'FileZilla_FTP',
        'FileZilla Server', // Editions-Diskriminator "server" -> Konflikt mit "FileZilla_FTP"
      ],
      {
        excludeNames: ['FileZilla_FTP'],
        referenceName: 'FileZilla_FTP',
      }
    );

    assert.deepEqual(aliases, ['FileZilla Client', 'FileZilla FTP Client']);
  });

  it('unterstuetzt Detail-Modal-Aktionen (Bestaetigen, Ablehnen, Anheften) sauber', () => {
    const base = {
      schemaVersion: 1,
      name: 'VLC_Player',
      providerBindings: [
        {
          provider: 'chocolatey',
          packageId: 'vlc-wrong',
          latestVersion: '3.0.20',
          installedViaThisProvider: false,
          confidence: 0.91,
          origin: 'auto',
          checkedAt: 1000,
        },
      ],
    };

    // Ablehnen entfernt nicht-manuelles Binding und traegt es in rejectedBindings ein
    const rejected = mergeEnrichedMetaJson(base, {
      source: 'detail-modal',
      rejectedBindings: [{ provider: 'chocolatey', packageId: 'vlc-wrong', rejectedAt: 2000 }],
      replaceRejectedBindings: true,
    });
    assert.equal(rejected.changed, true);
    assert.deepEqual(rejected.meta.providerBindings, []);
    assert.equal((rejected.meta.rejectedBindings as unknown[]).length, 1);

    // Bestaetigen setzt origin: manual und Legacy-Fallback
    const confirmed = mergeEnrichedMetaJson(rejected.meta, {
      source: 'detail-modal',
      providerBindings: [
        {
          provider: 'winget',
          packageId: 'VideoLAN.VLC',
          latestVersion: '3.0.21',
          installedViaThisProvider: false,
          confidence: 1,
          origin: 'manual',
          checkedAt: 3000,
        },
      ],
      legacyFallback: { packageManager: 'winget', packageId: 'VideoLAN.VLC' },
    });
    assert.equal(confirmed.changed, true);
    assert.equal(confirmed.meta.wingetId, 'VideoLAN.VLC');
    assert.equal(confirmed.meta.packageManager, 'winget');
    assert.equal(confirmed.meta.packageId, 'VideoLAN.VLC');

    // Pinning setzt pinnedProvider
    const pinned = mergeEnrichedMetaJson(confirmed.meta, {
      source: 'detail-modal',
      pinnedProvider: 'winget',
    });
    assert.equal(pinned.changed, true);
    assert.equal(pinned.meta.pinnedProvider, 'winget');
  });
});

describe('schema-validator & settings-draft-logic: neue Felder & autoEnrichArchiveMeta', () => {
  it('validiert detectedName, matchAliases, pinnedProvider in meta.json und autoEnrichArchiveMeta in config.json', () => {
    const metaRes = validateMetaJson(
      {
        name: 'FileZilla_FTP',
        detectedName: '  FileZilla Client  ',
        matchAliases: ['FileZilla Client', 'filezilla client', 42, '  FileZilla FTP Client  '],
        pinnedProvider: ' winget ',
      },
      'Fallback'
    );
    assert.equal(metaRes.valid, true);
    assert.equal(metaRes.data.detectedName, 'FileZilla Client');
    assert.deepEqual(metaRes.data.matchAliases, ['FileZilla Client', 'FileZilla FTP Client']);
    assert.equal(metaRes.data.pinnedProvider, 'winget');

    const badMetaRes = validateMetaJson(
      {
        name: 'Broken',
        detectedName: 123,
        matchAliases: 'not-array',
        pinnedProvider: { bad: true },
      },
      'Fallback'
    );
    assert.equal(badMetaRes.data.detectedName, '');
    assert.deepEqual(badMetaRes.data.matchAliases, []);
    assert.equal(badMetaRes.data.pinnedProvider, null);
    assert.ok(badMetaRes.warnings.length >= 3);

    const cfgRes = validateConfigJson({ autoEnrichArchiveMeta: 'invalid' }, { autoEnrichArchiveMeta: true });
    assert.equal(cfgRes.data.autoEnrichArchiveMeta, true);
    assert.ok(cfgRes.warnings.some((w) => w.includes('autoEnrichArchiveMeta')));
  });

  it('behandelt autoEnrichArchiveMeta (Standard: true) korrekt im Settings-Draft & Save-Plan', () => {
    const initial = createSettingsDraft({});
    assert.equal(initial.autoEnrichArchiveMeta, true);

    const disabled = createSettingsDraft({ autoEnrichArchiveMeta: false });
    assert.equal(disabled.autoEnrichArchiveMeta, false);
    assert.equal(hasSettingsDraftChanges(initial, disabled), true);

    const plan = buildSettingsSavePlan(initial, disabled);
    assert.equal(plan.payload.autoEnrichArchiveMeta, false);
  });
});

describe('archive-enrichment-store: Read-Only-/Offline-Fallback, No-Op & lokaler Cache', () => {
  it('klassifiziert EACCES/EROFS/EPERM als readonly und ENOENT/ENETUNREACH als offline', () => {
    assert.equal(classifyArchiveWriteError(makeFsError('EACCES', 'denied')), 'readonly');
    assert.equal(classifyArchiveWriteError(makeFsError('EROFS', 'read-only fs')), 'readonly');
    assert.equal(classifyArchiveWriteError(makeFsError('EPERM', 'not permitted')), 'readonly');
    assert.equal(classifyArchiveWriteError(makeFsError('ENOENT', 'missing')), 'offline');
    assert.equal(classifyArchiveWriteError(makeFsError('ENETUNREACH', 'network unreachable')), 'offline');
  });

  it('faellt bei EACCES auf schreibgeschuetztem Archiv ohne Crash auf lokalen PC-Cache zurueck', async () => {
    const tmpRoot = makeTempDir('sk-ro-test-');
    try {
      const archiveItemDir = path.join(tmpRoot, 'archive', 'FileZilla_FTP');
      const metaDir = path.join(archiveItemDir, '_metadata');
      const userDataDir = path.join(tmpRoot, 'userData');
      fs.mkdirSync(metaDir, { recursive: true });
      fs.mkdirSync(userDataDir, { recursive: true });

      const metaPath = path.join(metaDir, 'meta.json');
      fs.writeFileSync(metaPath, JSON.stringify({ schemaVersion: 1, name: 'FileZilla_FTP' }, null, 2), 'utf-8');

      const warnings: string[] = [];
      const debugs: string[] = [];
      const logger = {
        warn: (_scope: string, msg: string) => warnings.push(msg),
        debug: (_scope: string, msg: string) => debugs.push(msg),
      };

      const res = await persistArchiveMetaEnrichmentAsync({
        absItemDir: archiveItemDir,
        itemId: 'item-fz',
        userDataFolder: userDataDir,
        logger,
        writeToArchive: true,
        enrichment: {
          source: 'cross-learn',
          detectedName: 'FileZilla Client',
          matchAliases: ['FileZilla Client'],
          providerBindings: [
            {
              provider: 'winget',
              packageId: 'TimKosse.FileZilla.Client',
              latestVersion: '3.68.1',
              installedViaThisProvider: true,
              confidence: 1,
              origin: 'installed',
              checkedAt: 1000,
            },
          ],
        },
        writeJsonFn: async (targetPath, payload, opts) => {
          if (path.resolve(targetPath) === path.resolve(metaPath)) {
            throw makeFsError('EACCES', 'Permission denied on read-only NAS share');
          }
          const { writeJsonAtomicAsync } = await import('../src/main/safe-json-store.ts');
          return writeJsonAtomicAsync(targetPath, payload, opts);
        },
      });

      assert.equal(res.ok, true);
      assert.equal(res.archiveWritten, false);
      assert.equal(res.archiveFallbackUsed, true);
      assert.equal(res.errorKind, 'readonly');
      assert.equal(res.localCached, true);
      assert.ok(warnings.length >= 1);

      // Archiv-meta.json blieb unveraendert
      const diskMeta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      assert.equal(diskMeta.detectedName, undefined);

      // Lokaler PC-Cache unter userData enthaelt die angereicherten Daten
      assert.equal(fs.existsSync(getLocalEnrichmentCachePath(userDataDir)), true);
      const localStore = await readLocalEnrichmentCacheAsync(userDataDir);
      assert.equal(localStore.entries['item-fz']?.detectedName, 'FileZilla Client');
      assert.equal(localStore.entries['item-fz']?.providerBindings?.[0]?.packageId, 'TimKosse.FileZilla.Client');

      // Overlay stellt Daten fuer den Katalog nahtlos bereit
      const overlaid = overlayLocalEnrichmentOnCatalogItem(
        { id: 'item-fz', name: 'FileZilla_FTP', providerBindings: [] },
        localStore.entries['item-fz']
      );
      assert.equal(overlaid.detectedName, 'FileZilla Client');
      assert.deepEqual(overlaid.matchAliases, ['FileZilla Client']);
      assert.equal(overlaid.providerBindings?.[0]?.packageId, 'TimKosse.FileZilla.Client');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('faellt bei nicht erreichbarem NAS (offline) und bei writeToArchive: false lautlos auf lokalen Cache zurueck', async () => {
    const tmpRoot = makeTempDir('sk-offline-test-');
    try {
      const userDataDir = path.join(tmpRoot, 'userData');
      fs.mkdirSync(userDataDir, { recursive: true });
      const debugs: string[] = [];
      const logger = {
        warn: () => {},
        debug: (_scope: string, msg: string) => debugs.push(msg),
      };

      // Fall 1: Offline-Pfad existiert nicht
      const offlineRes = await persistArchiveMetaEnrichmentAsync({
        absItemDir: path.join(tmpRoot, 'missing-nas', 'Tool'),
        itemId: 'item-offline',
        userDataFolder: userDataDir,
        logger,
        writeToArchive: true,
        enrichment: {
          source: 'cross-learn',
          detectedName: 'Offline Tool',
          providerBindings: [
            {
              provider: 'winget',
              packageId: 'Vendor.OfflineTool',
              latestVersion: null,
              installedViaThisProvider: true,
              confidence: 1,
              origin: 'installed',
              checkedAt: 1000,
            },
          ],
        },
      });
      assert.equal(offlineRes.ok, true);
      assert.equal(offlineRes.archiveFallbackUsed, true);
      assert.equal(offlineRes.errorKind, 'offline');
      assert.equal(offlineRes.localCached, true);
      assert.ok(debugs.length >= 1);

      // Fall 2: writeToArchive: false (autoEnrichArchiveMeta deaktiviert)
      const archiveDir = path.join(tmpRoot, 'archive', 'ReadOnlyPref');
      fs.mkdirSync(path.join(archiveDir, '_metadata'), { recursive: true });
      const metaPath = path.join(archiveDir, '_metadata', 'meta.json');
      const initialContent = JSON.stringify({ name: 'ReadOnlyPref' }, null, 2);
      fs.writeFileSync(metaPath, initialContent, 'utf-8');

      const disabledRes = await persistArchiveMetaEnrichmentAsync({
        absItemDir: archiveDir,
        itemId: 'item-disabled',
        userDataFolder: userDataDir,
        writeToArchive: false,
        enrichment: {
          source: 'auto-resolver',
          detectedName: 'Preferred Tool',
          providerBindings: [
            {
              provider: 'winget',
              packageId: 'Vendor.PreferredTool',
              latestVersion: '1.2.3',
              installedViaThisProvider: false,
              confidence: 0.95,
              origin: 'auto',
              checkedAt: 1000,
            },
          ],
        },
      });
      assert.equal(disabledRes.ok, true);
      assert.equal(disabledRes.archiveWritten, false);
      assert.equal(disabledRes.localCached, true);
      assert.equal(fs.readFileSync(metaPath, 'utf-8'), initialContent);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('schreibt meta.json nur bei echter Aenderung (No-Op) und isoliert suggested im lokalen Cache', async () => {
    const tmpRoot = makeTempDir('sk-noop-test-');
    try {
      const archiveDir = path.join(tmpRoot, 'archive', 'AppA');
      const metaDir = path.join(archiveDir, '_metadata');
      const userDataDir = path.join(tmpRoot, 'userData');
      fs.mkdirSync(metaDir, { recursive: true });
      fs.mkdirSync(userDataDir, { recursive: true });

      const metaPath = path.join(metaDir, 'meta.json');
      fs.writeFileSync(metaPath, JSON.stringify({ schemaVersion: 1, name: 'AppA' }, null, 2), 'utf-8');

      let archiveWriteCount = 0;
      const { writeJsonAtomicAsync } = await import('../src/main/safe-json-store.ts');
      const countedWrite: typeof writeJsonAtomicAsync = async (targetPath, data, opts) => {
        if (path.resolve(targetPath) === path.resolve(metaPath)) {
          archiveWriteCount++;
        }
        return writeJsonAtomicAsync(targetPath, data, opts);
      };

      // 1. Verifizierter Write -> schreibt genau 1x
      const r1 = await persistArchiveMetaEnrichmentAsync({
        absItemDir: archiveDir,
        itemId: 'item-a',
        userDataFolder: userDataDir,
        writeJsonFn: countedWrite,
        enrichment: {
          source: 'cross-learn',
          detectedName: 'Application Alpha',
          providerBindings: [
            {
              provider: 'winget',
              packageId: 'Vendor.AppAlpha',
              latestVersion: '2.0.0',
              installedViaThisProvider: true,
              confidence: 1,
              origin: 'installed',
              checkedAt: 1000,
            },
          ],
        },
      });
      assert.equal(r1.archiveWritten, true);
      assert.equal(archiveWriteCount, 1);

      // 2. Identische Daten mit neuerem checkedAt -> No-Op (0 weitere Writes)
      const r2 = await persistArchiveMetaEnrichmentAsync({
        absItemDir: archiveDir,
        itemId: 'item-a',
        userDataFolder: userDataDir,
        writeJsonFn: countedWrite,
        enrichment: {
          source: 'cross-learn',
          detectedName: 'Application Alpha',
          providerBindings: [
            {
              provider: 'winget',
              packageId: 'Vendor.AppAlpha',
              latestVersion: '2.0.0',
              installedViaThisProvider: true,
              confidence: 1,
              origin: 'installed',
              checkedAt: 999999,
            },
          ],
        },
      });
      assert.equal(r2.archiveWritten, false);
      assert.equal(r2.archiveSkippedNoOp, true);
      assert.equal(archiveWriteCount, 1);

      // 3. Suggested-Treffer -> 0 Archiv-Writes, aber im lokalen PC-Cache gespeichert
      const r3 = await persistArchiveMetaEnrichmentAsync({
        absItemDir: archiveDir,
        itemId: 'item-a',
        userDataFolder: userDataDir,
        writeJsonFn: countedWrite,
        enrichment: {
          source: 'auto-resolver',
          providerBindings: [
            {
              provider: 'chocolatey',
              packageId: 'app-alpha-maybe',
              latestVersion: '2.0.1',
              installedViaThisProvider: false,
              confidence: 0.72,
              origin: 'suggested',
              checkedAt: 5000,
            },
          ],
        },
      });
      assert.equal(r3.archiveWritten, false);
      assert.equal(r3.localCached, true);
      assert.equal(archiveWriteCount, 1);

      const diskMeta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      assert.equal(
        diskMeta.providerBindings.some((b: { origin: string }) => b.origin === 'suggested'),
        false
      );

      const localStore = await readLocalEnrichmentCacheAsync(userDataDir);
      assert.equal(localStore.entries['item-a']?.providerBindings?.[0]?.origin, 'suggested');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('Roundtrip-Integration: Anreicherung -> scanner.ts -> installed-merger & auto-resolver', () => {
  it('erkennt Ordner mit abweichendem Namen (FileZilla_FTP) nach Anreicherung & Scanner-Lauf sofort wieder', async () => {
    const tmpApp = makeTempDir('sk-roundtrip-');
    try {
      const dataDir = path.join(tmpApp, 'data');
      const userDataDir = path.join(tmpApp, 'userData');
      const softwareDir = path.join(tmpApp, 'software');
      const fzDir = path.join(softwareDir, 'FileZilla_FTP');
      const fzMetaDir = path.join(fzDir, '_metadata');

      fs.mkdirSync(dataDir, { recursive: true });
      fs.mkdirSync(userDataDir, { recursive: true });
      fs.mkdirSync(fzMetaDir, { recursive: true });

      fs.writeFileSync(
        path.join(dataDir, 'config.json'),
        JSON.stringify({ archivePaths: ['software'], jsonPath: 'catalog.json' }, null, 2),
        'utf-8'
      );
      fs.writeFileSync(
        path.join(fzMetaDir, 'meta.json'),
        JSON.stringify({ name: 'FileZilla_FTP', category: 'Internet' }, null, 2),
        'utf-8'
      );
      fs.writeFileSync(path.join(fzDir, 'FileZilla_3.68.1_win64-setup.exe'), 'dummy', 'utf-8');

      // 1. Anreicherung in _metadata/meta.json (inkl. detectedName, matchAliases, verified binding)
      const enrichRes = await persistArchiveMetaEnrichmentAsync({
        absItemDir: fzDir,
        itemId: 'temp-id',
        userDataFolder: userDataDir,
        writeToArchive: true,
        enrichment: {
          source: 'cross-learn',
          detectedName: 'FileZilla Client',
          matchAliases: ['FileZilla Client', 'FileZilla FTP Client'],
          providerBindings: [
            {
              provider: 'winget',
              packageId: 'TimKosse.FileZilla.Client',
              latestVersion: '3.68.1',
              installedViaThisProvider: true,
              confidence: 1,
              origin: 'installed',
              checkedAt: 1000,
            },
          ],
        },
      });
      assert.equal(enrichRes.archiveWritten, true);

      // Verifizieren: Manueller Ordner-/Anzeigename bleibt unberuehrt
      const enrichedMeta = JSON.parse(fs.readFileSync(path.join(fzMetaDir, 'meta.json'), 'utf-8'));
      assert.equal(enrichedMeta.name, 'FileZilla_FTP');
      assert.equal(enrichedMeta.detectedName, 'FileZilla Client');
      assert.deepEqual(enrichedMeta.matchAliases, ['FileZilla Client', 'FileZilla FTP Client']);

      // 2. Echter scanner.ts-Lauf liest _metadata/meta.json und schreibt catalog.json
      const scanRes = await execFileAsync(process.execPath, [SCANNER_SCRIPT, '--single', fzDir], {
        env: {
          ...process.env,
          SK_APP_DIR: tmpApp,
          SK_DATA_DIR: dataDir,
        },
        windowsHide: true,
      });
      assert.match(scanRes.stdout, /SINGLE_OK:/);

      const rawCatalog = JSON.parse(fs.readFileSync(path.join(dataDir, 'catalog.json'), 'utf-8'));
      const validated = validateCatalogJson(rawCatalog);
      assert.equal(validated.items.length, 1);

      const scannedItem = validated.items[0] as {
        id: string;
        name: string;
        detectedName?: string;
        matchAliases?: string[];
        providerBindings?: Array<{ provider: string; packageId: string }>;
      };
      assert.equal(scannedItem.name, 'FileZilla_FTP');
      assert.equal(scannedItem.detectedName, 'FileZilla Client');
      assert.deepEqual(scannedItem.matchAliases, ['FileZilla Client', 'FileZilla FTP Client']);
      assert.equal(scannedItem.providerBindings?.[0]?.packageId, 'TimKosse.FileZilla.Client');

      // 3. Matching auf einem zweiten PC (reiner Registry-Eintrag "FileZilla Client" ohne Winget-ID!)
      const merged = mergeInstalledSoftware({
        wingetExports: [],
        wingetUpgrades: [],
        registryEntries: [
          {
            displayName: 'FileZilla Client 3.68.1',
            displayVersion: '3.68.1',
            publisher: 'Tim Kosse',
            uninstallString: 'C:\\Program Files\\FileZilla FTP Client\\uninstall.exe',
          },
        ],
        catalogItems: [scannedItem],
      });

      assert.equal(merged.length, 1);
      assert.equal(merged[0].inArchive, true);
      assert.equal(merged[0].archiveItemId, scannedItem.id);

      // 4. Auch scoreArchiveCandidateMatch nutzt detectedName / matchAliases fuer schnelles Matching
      const scored = scoreArchiveCandidateMatch(scannedItem, {
        provider: 'chocolatey',
        packageId: 'filezilla',
        name: 'FileZilla Client',
        publisher: 'Tim Kosse',
      });
      assert.equal(scored.reasons.includes('exact-name'), true);
    } finally {
      fs.rmSync(tmpApp, { recursive: true, force: true });
    }
  });

  it('reicht im Auto-Resolver writeToArchive gemaess autoEnrichArchiveMeta und verified detectedName durch', async () => {
    const tmpDir = makeTempDir('sk-resolver-enrich-');
    try {
      const payloads: Array<Record<string, unknown>> = [];
      const wingetProvider = {
        id: 'winget',
        capabilities: { search: true },
        async search() {
          return {
            success: true,
            results: [{ packageId: '7zip.7zip', name: '7-Zip', publisher: 'Igor Pavlov', version: '24.09' }],
          };
        },
      };

      const resolver = createArchiveAutoResolver({
        getConfigFn: () => ({ providerPriority: ['winget'], autoEnrichArchiveMeta: false }),
        getUserDataFolderFn: () => tmpDir,
        loadCatalogFn: async () => [
          {
            id: 'item-7z',
            name: '7Zip_Archiv',
            detectedName: '7-Zip',
            binaryFingerprint: {
              fileName: '7z2408-x64.exe',
              productName: '7-Zip',
              companyName: 'Igor Pavlov',
              originalFilename: '7z.exe',
            },
          },
        ],
        updateBindingsFn: async (_itemId, payload) => {
          payloads.push(payload as unknown as Record<string, unknown>);
        },
        getEnabledProvidersFn: () => [wingetProvider],
        getProviderFn: (id) => (id === 'winget' ? wingetProvider : null),
        getCachedAvailabilityFn: () => ({ available: true }),
      });

      const res = await resolver.resolveArchiveProviders({ silent: true });
      assert.equal(res.success, true);
      assert.equal(res.autoMatched, 1);
      assert.equal(payloads.length, 1);
      assert.equal(payloads[0].source, 'auto-resolver');
      assert.equal(payloads[0].writeToArchive, false);
      assert.equal(payloads[0].detectedName, '7-Zip');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
