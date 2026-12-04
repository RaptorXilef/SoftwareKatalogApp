import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildArchiveFilename, compareVersions, extractVersion, sanitizeFileName } from '../src/shared/version.ts';

describe('extractVersion', () => {
  it('extrahiert 1-, 2-, 3- und 4-stellige Versionsnummern aus Dateinamen und Texten', () => {
    assert.equal(extractVersion('1'), '1');
    assert.equal(extractVersion('v2'), '2');
    assert.equal(extractVersion('App_v1.exe'), '1');
    assert.equal(extractVersion('Version 3 (64-bit)'), '3');
    assert.equal(extractVersion('Blender_4_x64.msi'), '4');
    assert.equal(extractVersion('1.3'), '1.3');
    assert.equal(extractVersion('setup_v2.10.exe'), '2.10');
    assert.equal(extractVersion('1.3.5'), '1.3.5');
    assert.equal(extractVersion('vlc-3.0.21-win64.exe'), '3.0.21');
    assert.equal(extractVersion('Release 4.5.1 (64-bit)'), '4.5.1');
    assert.equal(extractVersion('1.3.4.21'), '1.3.4.21');
    assert.equal(extractVersion('App_v1.3.4.21_x64.exe'), '1.3.4.21');
  });

  it('normalisiert Komma-getrennte Windows-Versionen', () => {
    assert.equal(extractVersion('3, 0, 24, 0'), '3.0.24.0');
  });

  it('extrahiert Ganzzahl-Versionen, Build-IDs und Revisions-Buchstaben aus .zip/.7z/.rar-Dateinamen', () => {
    assert.equal(extractVersion('1805'), '1805');
    assert.equal(extractVersion('1805b'), '1805b');
    assert.equal(extractVersion('v1805c'), '1805c');
    assert.equal(extractVersion('2412'), '2412');
    assert.equal(extractVersion('2412-123'), '2412-123');
    assert.equal(extractVersion('1.34a'), '1.34a');
    assert.equal(extractVersion('24.08b'), '24.08b');
    assert.equal(extractVersion('EOS_R6_1805b.7z'), '1805b');
    assert.equal(extractVersion('HP_BIOS_1805.rar'), '1805');
    assert.equal(extractVersion('Canon_Firmware_1805c.zip'), '1805c');
    assert.equal(extractVersion('dolphin-2412-x64.7z'), '2412');
    assert.equal(extractVersion('dolphin_2609b-x64.7z'), '2609b');
    assert.equal(extractVersion('dolphin-2609b-x64.7z'), '2609b');
    assert.equal(extractVersion('dolphin-x86_64-2609b.7z'), '2609b');
    assert.equal(extractVersion('dolphin_2609b(portable).7z'), '2609b');
    assert.equal(extractVersion('2609b-Windows-x64.7z'), '2609b');
    assert.equal(extractVersion('2609b - Windows x64'), '2609b');
    assert.equal(extractVersion('2609b (released 2026-09-12)'), '2609b');
    assert.equal(extractVersion('<span>2609b</span>'), '2609b');
    assert.equal(extractVersion('Dolphin [2609b]'), '2609b');
    assert.equal(extractVersion('HP_BIOS-1805b-x64.exe'), '1805b');
    assert.equal(extractVersion('EOS_R6_1805b.rar'), '1805b');
    assert.equal(extractVersion('dolphin-a3f9c2b1-2609b-x64.7z'), '2609b');
    assert.equal(extractVersion('dolphin-9a3f8c2b-2609b-x64.7z'), '2609b');
    assert.equal(extractVersion('dolphin-master-2412-123-x64.7z'), '2412-123');
    assert.equal(extractVersion('App_v1.34a_x64.exe'), '1.34a');
    assert.equal(extractVersion('Tool_24.08b.rar'), '24.08b');
    assert.equal(extractVersion('MyApp_1805-beta_x64.zip'), '1805-beta');
    assert.equal(extractVersion('MyApp-1.0-rc1-win64.exe'), '1.0-rc1');
  });

  it('gibt null zurück, wenn keine gültige Version vorhanden ist (keine False-Positives bei Architekturen)', () => {
    assert.equal(extractVersion('setup.exe'), null);
    assert.equal(extractVersion('setup-x64.exe'), null);
    assert.equal(extractVersion('setup-x86.exe'), null);
    assert.equal(extractVersion('app_arm64.7z'), null);
    assert.equal(extractVersion('app_amd64.rar'), null);
    assert.equal(extractVersion('app_win32.zip'), null);
    assert.equal(extractVersion('app_win64_64-bit.msi'), null);
    assert.equal(extractVersion('app_i386_32bit_64bit.7z'), null);
    assert.equal(extractVersion('EOS_R6_setup.7z'), null);
    assert.equal(extractVersion('7-Zip_setup.exe'), null);
    assert.equal(extractVersion('4K_Video_Downloader.exe'), null);
    assert.equal(extractVersion('x64'), null);
    assert.equal(extractVersion('win32'), null);
    assert.equal(extractVersion('arm64'), null);
    assert.equal(extractVersion(''), null);
    assert.equal(extractVersion(null), null);
  });
});

describe('compareVersions', () => {
  it('vergleicht numerisch statt alphabetisch (2.10 > 2.9 und 26.13.1 > 26.5.1)', () => {
    assert.equal(compareVersions('2.10.0', '2.9.0'), 1);
    assert.equal(compareVersions('2.9.0', '2.10.0'), -1);
    assert.equal(compareVersions('26.5.1', '26.13.1'), -1);
    assert.equal(compareVersions('26.13.1', '26.5.1'), 1);
    assert.equal(compareVersions('3.0.21', '3.0.21'), 0);
    assert.equal(compareVersions('1', '2'), -1);
    assert.equal(compareVersions('2', '1.9.9'), 1);
    assert.equal(compareVersions('1.3', '1.3.0'), 0);
    assert.equal(compareVersions('v1.3.5', '1.3.4'), 1);
  });

  it('respektiert die konfigurierbare Vergleichstiefe (maxDepth)', () => {
    assert.equal(compareVersions('3.0.21.5', '3.0.21.1', 3), 0);
    assert.equal(compareVersions('3.0.21.5', '3.0.21.1', 4), 1);
    assert.equal(compareVersions('3.0.21.5', '3.0.21.1', 0), 1);
    assert.equal(compareVersions('1.3.4.21', '1.3.4.20', 4), 1);
  });

  it('behandelt unterschiedliche Längen und leere Eingaben stabil', () => {
    assert.equal(compareVersions('1.2', '1.2.0', 3), 0);
    assert.equal(compareVersions(null, '1.0'), 0);
  });

  it('vergleicht Ganzzahl-Versionen, Build-IDs, Revisions-Buchstaben und Pre-Releases transitiv', () => {
    // Revisions-Buchstaben zaehlen als hoehere Nachfolge-Revision
    assert.equal(compareVersions('1805', '1805a'), -1);
    assert.equal(compareVersions('1805a', '1805b'), -1);
    assert.equal(compareVersions('1805', '1805b'), -1);
    assert.equal(compareVersions('1805b', '1806'), -1);
    assert.equal(compareVersions('1806', '1805b'), 1);
    assert.equal(compareVersions('1805b', '1805B'), 0);
    assert.equal(compareVersions('2.0', '2.0a'), -1);
    assert.equal(compareVersions('2.0a', '2.0b'), -1);
    assert.equal(compareVersions('2.0b', '2.1'), -1);
    assert.equal(compareVersions('1.34a', '1.34b'), -1);
    assert.equal(compareVersions('24.08', '24.08b'), -1);

    // Pre-Releases bleiben strikt niedriger als Final
    assert.equal(compareVersions('1805-beta', '1805'), -1);
    assert.equal(compareVersions('1805', '1805-beta'), 1);
    assert.equal(compareVersions('1.0-alpha', '1.0-beta'), -1);
    assert.equal(compareVersions('1.0-beta', '1.0-rc1'), -1);
    assert.equal(compareVersions('1.0-rc1', '1.0-rc2'), -1);
    assert.equal(compareVersions('1.0-rc2', '1.0'), -1);
    assert.equal(compareVersions('1805-beta', '1805a'), -1);

    // Dolphin-Build-IDs & 2609b-Revisionskette
    assert.equal(compareVersions('2412', '2412-123'), -1);
    assert.equal(compareVersions('2412-99', '2412-123'), -1);
    assert.equal(compareVersions('2412-123', '2503'), -1);
    assert.equal(compareVersions('2609', '2609a'), -1);
    assert.equal(compareVersions('2609a', '2609b'), -1);
    assert.equal(compareVersions('2609b', '2610'), -1);
    assert.equal(compareVersions('2610', '2609b'), 1);

    // Transitivitaets-Check fuer sortierte Kette
    const ordered = ['1805-alpha', '1805-beta', '1805-rc1', '1805', '1805a', '1805b', '1806'];
    for (let i = 0; i < ordered.length; i++) {
      for (let j = 0; j < ordered.length; j++) {
        const expected = i < j ? -1 : i > j ? 1 : 0;
        assert.equal(compareVersions(ordered[i], ordered[j]), expected, `${ordered[i]} vs ${ordered[j]}`);
      }
    }

    // Kein pauschales Gleichsetzen von gekuerzten Registry-Versionen
    assert.equal(compareVersions('1.34', '1.34.84'), -1);
    assert.equal(compareVersions('1.34.0', '1.34.84'), -1);
  });
});

describe('sanitizeFileName', () => {
  it('entfernt ungültige Windows-Zeichen und ersetzt Leerzeichen', () => {
    assert.equal(sanitizeFileName('VLC: Media / Player?'), 'VLC_Media_Player');
    assert.equal(sanitizeFileName('  7-Zip  (x64)  '), '7-Zip_(x64)');
    assert.equal(sanitizeFileName(''), 'Software');
  });
});

describe('buildArchiveFilename', () => {
  it('erzeugt sauberen Namen mit Version und erhaltener Architektur', () => {
    const name = buildArchiveFilename({
      softwareName: 'VLC Media Player',
      version: '3.0.21',
      originalFilename: 'setup-x64.exe',
    });
    assert.equal(name, 'VLC_Media_Player_v3.0.21_x64.exe');
  });

  it('behält Originalnamen, wenn die Version bereits enthalten ist', () => {
    const name = buildArchiveFilename({
      softwareName: 'VLC Media Player',
      version: '3.0.21',
      originalFilename: 'vlc-3.0.21-win64.exe',
    });
    assert.equal(name, 'vlc-3.0.21-win64.exe');
  });

  it('erzwingt das Schema, wenn keepIfVersionPresent deaktiviert ist', () => {
    const name = buildArchiveFilename({
      softwareName: 'VLC Media Player',
      version: '3.0.21',
      originalFilename: 'vlc-3.0.21-win64.exe',
      keepIfVersionPresent: false,
    });
    assert.equal(name, 'VLC_Media_Player_v3.0.21_win64.exe');
  });

  it('unterstützt zusammengesetzte Archiv-Endungen wie .tar.gz und benutzerdefinierte Muster', () => {
    assert.equal(
      buildArchiveFilename({
        softwareName: 'MyTool',
        version: '1.4.2',
        originalFilename: 'release-arm64.tar.gz',
      }),
      'MyTool_v1.4.2_arm64.tar.gz'
    );

    assert.equal(
      buildArchiveFilename({
        softwareName: '7-Zip',
        version: '24.09',
        originalFilename: '7z-x64.msi',
        pattern: '{Name}-{Version}{Arch}{Ext}',
      }),
      '7-Zip-24.09_x64.msi'
    );
  });

  it('fällt sauber auf Namen ohne Version zurück, falls keine bekannt ist', () => {
    const name = buildArchiveFilename({
      softwareName: 'My App',
      version: '',
      originalFilename: 'installer_x86.msi',
    });
    assert.equal(name, 'My_App_x86.msi');
  });
});
