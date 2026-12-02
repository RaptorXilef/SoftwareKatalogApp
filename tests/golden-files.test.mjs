import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseChocoInfoOutput, parseChocoListOutput, parseChocoOutdatedOutput } from '../src/shared/choco-parser.js';
import { mergeInstalledSoftware } from '../src/shared/installed-merger.js';
import { validateRegistryDumpJson } from '../src/shared/schema-validator.js';
import { parseScoopExportJson, parseScoopStatusOutput } from '../src/shared/scoop-parser.js';
import { parseWingetListOutput, parseWingetShowOutput, parseWingetUpgradeOutput } from '../src/shared/winget-parser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, 'fixtures');

function readFixture(name) {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
}

describe('Golden-File-Tests: reale CLI- & Registry-Ausgaben (Umlaute, Sonderzeichen, kaputte Zeilen)', () => {
  it('parst winget-list-de.txt stabil inkl. Umlauten und ignoriert kaputte Zeilen', () => {
    const raw = readFixture('winget-list-de.txt');
    const items = parseWingetListOutput(raw);

    assert.ok(items.length >= 4);
    const buero = items.find((i) => i.packageId === 'Firma.BueroWerkzeug');
    assert.ok(buero, 'Eintrag mit deutschen Umlauten muss erkannt werden');
    assert.match(buero.name, /Büro-Werkzeug/);
    assert.equal(buero.version, '3.4.1');

    const sevenZip = items.find((i) => i.packageId === '7zip.7zip');
    assert.ok(sevenZip);
    assert.equal(sevenZip.version, '24.08');
  });

  it('parst winget-upgrade-de.txt inkl. < Version, Unbekannt und deutscher Fusszeile', () => {
    const raw = readFixture('winget-upgrade-de.txt');
    const upgrades = parseWingetUpgradeOutput(raw);

    assert.equal(upgrades.length, 3);
    const buero = upgrades.find((u) => u.packageId === 'Firma.BueroWerkzeug');
    assert.ok(buero);
    assert.equal(buero.availableVersion, '3.5.0');

    const npp = upgrades.find((u) => u.packageId === 'Notepad++.Notepad++');
    assert.ok(npp);
    assert.equal(npp.availableVersion, '8.7.4');
  });

  it('parst winget-show-de.txt inkl. Umlauten, Tags, URL und SHA-256', () => {
    const raw = readFixture('winget-show-de.txt');
    const details = parseWingetShowOutput(raw, 'Firma.BueroWerkzeug');

    assert.equal(details.version, '3.5.0');
    assert.equal(details.publisher, 'Beispiel GmbH & Co. KG');
    assert.match(details.description, /ä, ö, ü und ß/);
    assert.equal(details.downloadUrl, 'https://downloads.example.org/buero/BueroWerkzeug-3.5.0-x64.exe');
    assert.equal(details.sha256, '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef');
    assert.deepEqual(details.tags, ['büro', 'produktivität', 'dienstprogramm']);
  });

  it('parst choco-list.txt, choco-outdated.txt und choco-info.txt stabil gegen kaputte Zeilen', () => {
    const list = parseChocoListOutput(readFixture('choco-list.txt'));
    assert.deepEqual(
      list.map((p) => p.packageId),
      ['7zip', 'git', 'vlc', 'buero-tool']
    );

    const outdated = parseChocoOutdatedOutput(readFixture('choco-outdated.txt'));
    assert.deepEqual(
      outdated.map((u) => ({ id: u.packageId, from: u.installedVersion, to: u.availableVersion })),
      [
        { id: '7zip', from: '24.08.0', to: '24.09.0' },
        { id: 'notepadplusplus', from: '8.7.1', to: '8.7.4' },
      ]
    );

    const info = parseChocoInfoOutput(readFixture('choco-info.txt'), '7zip');
    assert.equal(info.version, '24.09.0');
    assert.equal(info.homepage, 'https://www.7-zip.org/');
    assert.match(info.description, /Umlauten \(ä, ö, ü, ß\)/);
    assert.ok(info.tags.includes('büro'));
  });

  it('parst scoop-export.txt (mit WARN-Prefix und Duplikaten) und scoop-status.txt (mit Held package)', () => {
    const exported = parseScoopExportJson(readFixture('scoop-export.txt'));
    assert.equal(exported.length, 2);
    assert.equal(exported[0].packageId, '7zip');
    assert.equal(exported[1].packageId, 'ripgrep');
    assert.match(exported[1].info, /Büro-Dateien/);

    const status = parseScoopStatusOutput(readFixture('scoop-status.txt'));
    assert.deepEqual(
      status.map((u) => ({ id: u.packageId, avail: u.availableVersion })),
      [
        { id: '7zip', avail: '24.09' },
        { id: 'ripgrep', avail: '14.1.1' },
      ]
    );

    const statusWithHeld = parseScoopStatusOutput(readFixture('scoop-status.txt'), { includeHeld: true });
    assert.equal(statusWithHeld.length, 3);
  });

  it('validiert registry-uninstall-dump.json und fuehrt Merge ohne Absturz aus', () => {
    const raw = JSON.parse(readFixture('registry-uninstall-dump.json'));
    const validated = validateRegistryDumpJson(raw);

    assert.equal(validated.valid, true);
    assert.equal(validated.entries.length, 3);
    assert.ok(validated.warnings.length >= 2);

    const merged = mergeInstalledSoftware({
      wingetExports: [],
      wingetUpgrades: [],
      registryEntries: validated.entries,
      catalogItems: [],
      includeSystemComponents: false,
    });

    assert.equal(merged.length, 2);
    const buero = merged.find((p) => p.name.includes('Büro-Suite'));
    assert.ok(buero);
    assert.equal(buero.installedVersion, '12.4.0');
    const sevenZip = merged.find((p) => p.name.includes('7-Zip'));
    assert.ok(sevenZip);
    assert.equal(sevenZip.installedVersion, '24.08');
  });
});
