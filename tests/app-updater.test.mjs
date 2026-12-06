import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  createAppUpdaterService,
  INSTALLER_HANDOVER_QUIT_DELAY_MS,
  renameWithRetry,
  waitForFileUnlock,
} from '../src/main/app-updater-core.ts';
import {
  buildUpdateDownloadFileName,
  canReuseDownloadedUpdateFile,
  detectInstallKind,
  extractExpectedSha256,
  formatInstallModeInfo,
  normalizeArch,
  planAppUpdateHandover,
  resolveDataDir,
  resolveUpdateDownloadDir,
  selectChecksumAsset,
  selectReleaseAsset,
  verifySha256Match,
} from '../src/shared/app-update-logic.ts';
import { hasQuitArg } from '../src/shared/background-update-logic.ts';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

const SAMPLE_RELEASE_ASSETS = [
  {
    name: 'SoftwareKatalog-Setup-x64.exe',
    browser_download_url:
      'https://github.com/RaptorXilef/SoftwareKatalogApp/releases/download/v1.27.0/SoftwareKatalog-Setup-x64.exe',
  },
  {
    name: 'SoftwareKatalog-Setup-x64.exe.blockmap',
    browser_download_url:
      'https://github.com/RaptorXilef/SoftwareKatalogApp/releases/download/v1.27.0/SoftwareKatalog-Setup-x64.exe.blockmap',
  },
  {
    name: 'SoftwareKatalog-Setup-ia32.exe',
    browser_download_url:
      'https://github.com/RaptorXilef/SoftwareKatalogApp/releases/download/v1.27.0/SoftwareKatalog-Setup-ia32.exe',
  },
  {
    name: 'SoftwareKatalog-Portable.exe',
    browser_download_url:
      'https://github.com/RaptorXilef/SoftwareKatalogApp/releases/download/v1.27.0/SoftwareKatalog-Portable.exe',
  },
  {
    name: 'Software.Katalog-1.27.0-win.zip',
    browser_download_url:
      'https://github.com/RaptorXilef/SoftwareKatalogApp/releases/download/v1.27.0/Software.Katalog-1.27.0-win.zip',
  },
  {
    name: 'Software.Katalog-1.27.0-mac.zip',
    browser_download_url:
      'https://github.com/RaptorXilef/SoftwareKatalogApp/releases/download/v1.27.0/Software.Katalog-1.27.0-mac.zip',
  },
  {
    name: 'Software.Katalog-1.27.0.AppImage',
    browser_download_url:
      'https://github.com/RaptorXilef/SoftwareKatalogApp/releases/download/v1.27.0/Software.Katalog-1.27.0.AppImage',
  },
];

describe('app-update-logic: detectInstallKind', () => {
  it('erkennt portable-exe anhand von PORTABLE_EXECUTABLE_DIR', () => {
    const res = detectInstallKind({
      isPackaged: true,
      execPath: 'C:\\Users\\Max\\AppData\\Local\\Temp\\app\\Software Katalog.exe',
      env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Tools\\SoftwareKatalog' },
      platform: 'win32',
    });
    assert.deepEqual(res, { installKind: 'portable-exe', isAllUsersInstall: false });
  });

  it('erkennt systemweite NSIS-Installation in Program Files', () => {
    const res = detectInstallKind({
      isPackaged: true,
      execPath: 'C:\\Program Files\\Software Katalog\\Software Katalog.exe',
      env: { ProgramFiles: 'C:\\Program Files' },
      platform: 'win32',
    });
    assert.deepEqual(res, { installKind: 'installed', isAllUsersInstall: true });
  });

  it('erkennt 32-Bit NSIS-Installation in Program Files (x86)', () => {
    const res = detectInstallKind({
      isPackaged: true,
      execPath: 'C:\\Program Files (x86)\\Software Katalog\\Software Katalog.exe',
      env: { 'ProgramFiles(x86)': 'C:\\Program Files (x86)' },
      platform: 'win32',
    });
    assert.deepEqual(res, { installKind: 'installed', isAllUsersInstall: true });
  });

  it('erkennt Per-User NSIS-Installation in AppData\\Local\\Programs', () => {
    const res = detectInstallKind({
      isPackaged: true,
      execPath: 'C:\\Users\\Max\\AppData\\Local\\Programs\\Software Katalog\\Software Katalog.exe',
      env: { LOCALAPPDATA: 'C:\\Users\\Max\\AppData\\Local' },
      platform: 'win32',
    });
    assert.deepEqual(res, { installKind: 'installed', isAllUsersInstall: false });
  });

  it('erkennt benutzerdefinierte NSIS-Installation anhand des Uninstallers', () => {
    const res = detectInstallKind({
      isPackaged: true,
      execPath: 'D:\\Apps\\SoftwareKatalog\\Software Katalog.exe',
      env: {},
      platform: 'win32',
      existsSync: (p) => p === 'D:\\Apps\\SoftwareKatalog\\Uninstall Software Katalog.exe',
    });
    assert.deepEqual(res, { installKind: 'installed', isAllUsersInstall: false });
  });

  it('erkennt portable-dir fuer entpacktes ZIP und Dev-Modus', () => {
    const zipDir = detectInstallKind({
      isPackaged: true,
      execPath: 'D:\\Portable\\SoftwareKatalog\\Software Katalog.exe',
      env: {},
      platform: 'win32',
      existsSync: () => false,
      readdirSync: () => ['Software Katalog.exe', 'resources'],
    });
    assert.deepEqual(zipDir, { installKind: 'portable-dir', isAllUsersInstall: false });

    const devMode = detectInstallKind({
      isPackaged: false,
      execPath: 'C:\\repo\\node_modules\\electron\\dist\\electron.exe',
      env: {},
      platform: 'win32',
    });
    assert.deepEqual(devMode, { installKind: 'portable-dir', isAllUsersInstall: false });
  });
});

describe('app-update-logic: resolveDataDir', () => {
  it('weicht bei All-Users Program Files auf ProgramData aus oder auf AppData', () => {
    const withProgramData = resolveDataDir({
      installKind: 'installed',
      isAllUsersInstall: true,
      appFolder: 'C:\\Program Files\\Software Katalog',
      appDataPath: 'C:\\Users\\Max\\AppData\\Roaming',
      programDataPath: 'C:\\ProgramData',
      platform: 'win32',
      isWritableDir: (dir) => dir === 'C:\\ProgramData\\SoftwareKatalog\\data',
    });
    assert.deepEqual(withProgramData, {
      dataDir: 'C:\\ProgramData\\SoftwareKatalog\\data',
      source: 'program-data',
    });

    const fallbackAppData = resolveDataDir({
      installKind: 'installed',
      isAllUsersInstall: true,
      appFolder: 'C:\\Program Files\\Software Katalog',
      appDataPath: 'C:\\Users\\Max\\AppData\\Roaming',
      programDataPath: 'C:\\ProgramData',
      platform: 'win32',
      isWritableDir: () => false,
    });
    assert.deepEqual(fallbackAppData, {
      dataDir: 'C:\\Users\\Max\\AppData\\Roaming\\SoftwareKatalog\\data',
      source: 'app-data',
    });
  });

  it('weicht bei schreibgeschuetzter Per-User-Installation auf AppData aus', () => {
    const readonlyUserDir = resolveDataDir({
      installKind: 'installed',
      isAllUsersInstall: false,
      appFolder: 'C:\\Users\\Max\\AppData\\Local\\Programs\\Software Katalog',
      appDataPath: 'C:\\Users\\Max\\AppData\\Roaming',
      platform: 'win32',
      isWritableDir: () => false,
    });
    assert.deepEqual(readonlyUserDir, {
      dataDir: 'C:\\Users\\Max\\AppData\\Roaming\\SoftwareKatalog\\data',
      source: 'app-data',
    });
  });

  it('nutzt AppFolder/data fuer portable-exe und portable-dir', () => {
    const portableExe = resolveDataDir({
      installKind: 'portable-exe',
      appFolder: 'Z:\\NAS\\SoftwareKatalog',
      appDataPath: 'C:\\Users\\Max\\AppData\\Roaming',
      platform: 'win32',
      isWritableDir: () => false,
    });
    assert.deepEqual(portableExe, { dataDir: 'Z:\\NAS\\SoftwareKatalog\\data', source: 'app-folder' });

    const portableDir = resolveDataDir({
      installKind: 'portable-dir',
      appFolder: 'Z:\\NAS\\SoftwareKatalogZip',
      appDataPath: 'C:\\Users\\Max\\AppData\\Roaming',
      platform: 'win32',
      isWritableDir: () => false,
    });
    assert.deepEqual(portableDir, { dataDir: 'Z:\\NAS\\SoftwareKatalogZip\\data', source: 'app-folder' });
  });
});

describe('app-update-logic: selectReleaseAsset nach installKind und arch', () => {
  it('waehlt fuer installed + x64 das x64-Setup-Asset', () => {
    const picked = selectReleaseAsset(SAMPLE_RELEASE_ASSETS, { installKind: 'installed', arch: 'x64' });
    assert.equal(picked?.name, 'SoftwareKatalog-Setup-x64.exe');
    assert.match(picked?.url || '', /SoftwareKatalog-Setup-x64\.exe$/);
  });

  it('waehlt fuer installed + ia32 das ia32-Setup-Asset', () => {
    const picked = selectReleaseAsset(SAMPLE_RELEASE_ASSETS, { installKind: 'installed', arch: 'ia32' });
    assert.equal(picked?.name, 'SoftwareKatalog-Setup-ia32.exe');
  });

  it('faellt fuer installed + x64 auf architekturneutrales Setup zurueck', () => {
    const neutralAssets = [
      { name: 'SoftwareKatalog-Setup.exe', browser_download_url: 'https://example.invalid/SoftwareKatalog-Setup.exe' },
      {
        name: 'SoftwareKatalog-Portable.exe',
        browser_download_url: 'https://example.invalid/SoftwareKatalog-Portable.exe',
      },
    ];
    const picked = selectReleaseAsset(neutralAssets, { installKind: 'installed', arch: 'x64' });
    assert.equal(picked?.name, 'SoftwareKatalog-Setup.exe');
  });

  it('installiert auf ia32 niemals versehentlich ein reines x64-Setup', () => {
    const x64OnlyAssets = [
      {
        name: 'SoftwareKatalog-Setup-x64.exe',
        browser_download_url: 'https://example.invalid/SoftwareKatalog-Setup-x64.exe',
      },
      {
        name: 'SoftwareKatalog-Portable.exe',
        browser_download_url: 'https://example.invalid/SoftwareKatalog-Portable.exe',
      },
    ];
    const picked = selectReleaseAsset(x64OnlyAssets, { installKind: 'installed', arch: 'ia32' });
    assert.equal(picked, null);
  });

  it('waehlt fuer portable-exe jeweils die Portable-EXE fuer x64 und ia32', () => {
    const pickedX64 = selectReleaseAsset(SAMPLE_RELEASE_ASSETS, { installKind: 'portable-exe', arch: 'x64' });
    const pickedIa32 = selectReleaseAsset(SAMPLE_RELEASE_ASSETS, { installKind: 'portable-exe', arch: 'ia32' });
    assert.equal(pickedX64?.name, 'SoftwareKatalog-Portable.exe');
    assert.equal(pickedIa32?.name, 'SoftwareKatalog-Portable.exe');

    const archSpecificPortable = [
      { name: 'SoftwareKatalog-Portable-x64.exe', browser_download_url: 'https://example.invalid/p-x64.exe' },
      { name: 'SoftwareKatalog-Portable-ia32.exe', browser_download_url: 'https://example.invalid/p-ia32.exe' },
    ];
    assert.equal(
      selectReleaseAsset(archSpecificPortable, { installKind: 'portable-exe', arch: 'ia32' })?.name,
      'SoftwareKatalog-Portable-ia32.exe'
    );
  });

  it('waehlt fuer portable-dir das Windows-ZIP und ignoriert mac/linux/blockmap', () => {
    const pickedX64 = selectReleaseAsset(SAMPLE_RELEASE_ASSETS, { installKind: 'portable-dir', arch: 'x64' });
    assert.equal(pickedX64?.name, 'Software.Katalog-1.27.0-win.zip');

    const archZips = [
      { name: 'SoftwareKatalog-1.27.0-win-x64.zip', browser_download_url: 'https://example.invalid/win-x64.zip' },
      { name: 'SoftwareKatalog-1.27.0-win-ia32.zip', browser_download_url: 'https://example.invalid/win-ia32.zip' },
      { name: 'SoftwareKatalog-1.27.0-mac.zip', browser_download_url: 'https://example.invalid/mac.zip' },
    ];
    assert.equal(
      selectReleaseAsset(archZips, { installKind: 'portable-dir', arch: 'x64' })?.name,
      'SoftwareKatalog-1.27.0-win-x64.zip'
    );
    assert.equal(
      selectReleaseAsset(archZips, { installKind: 'portable-dir', arch: 'ia32' })?.name,
      'SoftwareKatalog-1.27.0-win-ia32.zip'
    );
  });

  it('gibt null bei fehlenden oder leeren Assets zurueck', () => {
    assert.equal(selectReleaseAsset([], { installKind: 'installed', arch: 'x64' }), null);
    assert.equal(selectReleaseAsset(null, { installKind: 'portable-exe', arch: 'x64' }), null);
  });
});

describe('app-update-logic: formatInstallModeInfo, normalizeArch, Handover, SHA-256 & NSIS', () => {
  it('normalisiert Architekturen und formatiert Modus-Anzeige inkl. Update-Hinweis', () => {
    assert.equal(normalizeArch('x64'), 'x64');
    assert.equal(normalizeArch('x86'), 'ia32');
    assert.equal(normalizeArch('ia32'), 'ia32');
    assert.equal(normalizeArch('arm64'), 'arm64');

    const installed = formatInstallModeInfo('installed', 'x64');
    assert.equal(installed.label, 'Installiert (64-Bit)');
    assert.match(installed.updateActionHint, /Setup-Assistenten/i);

    assert.equal(formatInstallModeInfo('installed', 'ia32').label, 'Installiert (32-Bit)');

    const portableExe = formatInstallModeInfo('portable-exe', 'x64');
    assert.equal(portableExe.label, 'Portabel (64-Bit)');
    assert.match(portableExe.updateActionHint, /Portable-EXE/i);

    const portableDir = formatInstallModeInfo('portable-dir', 'x64');
    assert.equal(portableDir.label, 'Portabel (Ordner, 64-Bit)');
    assert.match(portableDir.updateActionHint, /Update-ZIP/i);
  });

  it('erzeugt PowerShell-freie Handover-Plaene fuer installed, portable-exe und portable-dir', () => {
    const installedPlan = planAppUpdateHandover({
      installKind: 'installed',
      isAllUsersInstall: true,
      filePath: 'C:\\Users\\Max\\Downloads\\SoftwareKatalog-Setup-x64-1.41.0.exe',
      appFolder: 'C:\\Program Files\\Software Katalog',
    });
    assert.equal(installedPlan.action, 'open-installer-and-quit');
    assert.equal(installedPlan.usesPowerShell, false);
    assert.equal(installedPlan.shouldLaunchInstaller, true);
    assert.equal(installedPlan.shouldRevealInExplorer, false);
    assert.equal(installedPlan.shouldAutoQuit, true);

    const portableExePlan = planAppUpdateHandover({
      installKind: 'portable-exe',
      filePath: 'D:\\Tools\\Software-Katalog-1.41.0-portable.exe',
      appFolder: 'D:\\Tools',
    });
    assert.equal(portableExePlan.action, 'download-and-handover');
    assert.equal(portableExePlan.usesPowerShell, false);
    assert.equal(portableExePlan.shouldLaunchInstaller, false);
    assert.equal(portableExePlan.shouldAutoQuit, false);

    const portableDirPlan = planAppUpdateHandover({
      installKind: 'portable-dir',
      filePath: 'C:\\Users\\Max\\Downloads\\Software.Katalog-1.41.0-win.zip',
      appFolder: 'D:\\Apps\\SK',
    });
    assert.equal(portableDirPlan.action, 'download-and-reveal');
    assert.equal(portableDirPlan.usesPowerShell, false);
    assert.equal(portableDirPlan.shouldRevealInExplorer, true);
    assert.equal(portableDirPlan.shouldAutoQuit, false);
  });

  it('waehlt sichere Download-Ordner und Dateinamen ohne Selbstueberschreibung', () => {
    assert.deepEqual(
      resolveUpdateDownloadDir({
        installKind: 'installed',
        downloadsDir: 'C:\\Users\\Max\\Downloads',
        tempDir: 'C:\\Temp',
        isWritableDir: (d) => d === 'C:\\Users\\Max\\Downloads',
      }),
      { dir: 'C:\\Users\\Max\\Downloads', source: 'downloads' }
    );

    assert.deepEqual(
      resolveUpdateDownloadDir({
        installKind: 'installed',
        downloadsDir: 'C:\\Users\\Max\\Downloads',
        tempDir: 'C:\\Temp',
        isWritableDir: () => false,
      }),
      { dir: 'C:\\Temp', source: 'temp' }
    );

    assert.deepEqual(
      resolveUpdateDownloadDir({
        installKind: 'portable-exe',
        portableDir: 'D:\\USB\\Tools',
        downloadsDir: 'C:\\Users\\Max\\Downloads',
        tempDir: 'C:\\Temp',
        isWritableDir: (d) => d === 'D:\\USB\\Tools',
      }),
      { dir: 'D:\\USB\\Tools', source: 'portable-dir' }
    );

    assert.equal(
      buildUpdateDownloadFileName({
        installKind: 'portable-exe',
        assetName: 'SoftwareKatalog-Portable.exe',
        version: '1.41.0',
        currentPortableFileName: 'SoftwareKatalog-Portable.exe',
      }),
      'Software-Katalog-1.41.0-portable.exe'
    );

    assert.equal(
      buildUpdateDownloadFileName({
        installKind: 'installed',
        assetName: 'SoftwareKatalog-Setup-x64.exe',
        version: '1.41.0',
      }),
      'SoftwareKatalog-Setup-1.41.0-x64.exe'
    );

    assert.equal(
      buildUpdateDownloadFileName({
        installKind: 'portable-dir',
        assetName: 'SoftwareKatalog-win.zip',
        version: '1.41.0',
      }),
      'SoftwareKatalog-1.41.0-win.zip'
    );

    assert.equal(
      buildUpdateDownloadFileName({
        installKind: 'portable-dir',
        assetName: 'Software.Katalog-1.41.0-win.zip',
        version: '1.41.0',
      }),
      'Software.Katalog-1.41.0-win.zip'
    );
  });

  it('prueft Wiederverwendbarkeit vorhandener Update-Dateien (SHA-256, Groesse + MZ/PK-Header, .part & 0 Byte)', () => {
    const validSha = 'c'.repeat(64);
    const wrongSha = 'd'.repeat(64);

    assert.deepEqual(
      canReuseDownloadedUpdateFile({
        exists: true,
        filePath: 'C:\\Users\\Max\\Downloads\\SoftwareKatalog-Setup-1.41.0-x64.exe',
        fileSize: 80_000_000,
        expectedSha256: validSha,
        actualSha256: validSha.toUpperCase(),
      }),
      { reusable: true, verifiedBy: 'sha256', reason: 'ok-sha256' }
    );

    assert.deepEqual(
      canReuseDownloadedUpdateFile({
        exists: true,
        filePath: 'C:\\Users\\Max\\Downloads\\SoftwareKatalog-Setup-1.41.0-x64.exe',
        fileSize: 80_000_000,
        expectedSha256: validSha,
        actualSha256: wrongSha,
      }),
      { reusable: false, verifiedBy: 'none', reason: 'sha256-mismatch' }
    );

    assert.deepEqual(
      canReuseDownloadedUpdateFile({
        exists: true,
        filePath: 'C:\\Users\\Max\\Downloads\\SoftwareKatalog-Setup-1.41.0-x64.exe',
        fileSize: 123456,
        expectedSize: 123456,
        headerMagic: 'MZ',
      }),
      { reusable: true, verifiedBy: 'size-and-header', reason: 'ok-size-and-header' }
    );

    assert.deepEqual(
      canReuseDownloadedUpdateFile({
        exists: true,
        filePath: 'C:\\Users\\Max\\Downloads\\Software.Katalog-1.41.0-win.zip',
        fileSize: 55555,
        expectedSize: 55555,
        headerMagic: 'PK',
      }),
      { reusable: true, verifiedBy: 'size-and-header', reason: 'ok-size-and-header' }
    );

    assert.equal(
      canReuseDownloadedUpdateFile({
        exists: true,
        filePath: 'C:\\Users\\Max\\Downloads\\SoftwareKatalog-Setup-1.41.0-x64.exe',
        fileSize: 123456,
        expectedSize: 123456,
        headerMagic: '<!',
      }).reason,
      'invalid-header'
    );

    assert.equal(
      canReuseDownloadedUpdateFile({
        exists: true,
        filePath: 'C:\\Users\\Max\\Downloads\\SoftwareKatalog-Setup-1.41.0-x64.exe',
        fileSize: 120000,
        expectedSize: 123456,
        headerMagic: 'MZ',
      }).reason,
      'size-mismatch'
    );

    assert.equal(
      canReuseDownloadedUpdateFile({
        exists: true,
        filePath: 'C:\\Users\\Max\\Downloads\\SoftwareKatalog-Setup-1.41.0-x64.exe.part',
        fileSize: 123456,
        expectedSha256: validSha,
        actualSha256: validSha,
      }).reason,
      'part-file'
    );

    assert.equal(
      canReuseDownloadedUpdateFile({
        exists: true,
        filePath: 'C:\\Users\\Max\\Downloads\\SoftwareKatalog-Setup-1.41.0-x64.exe',
        fileSize: 0,
        expectedSha256: validSha,
        actualSha256: validSha,
      }).reason,
      'empty-file'
    );

    assert.equal(
      canReuseDownloadedUpdateFile({
        exists: true,
        filePath: 'C:\\Users\\Max\\Downloads\\SoftwareKatalog-Setup-1.41.0-x64.exe',
        fileSize: 123456,
        headerMagic: 'MZ',
      }).reason,
      'no-verification-criteria'
    );
  });

  it('waehlt Checksummen-Assets aus, extrahiert SHA-256 und prueft Match vs. Mismatch', () => {
    const expectedHash = 'a'.repeat(64);
    const otherHash = 'b'.repeat(64);

    const assetsWithSums = [
      ...SAMPLE_RELEASE_ASSETS,
      { name: 'SHA256SUMS.txt', browser_download_url: 'https://example.invalid/SHA256SUMS.txt' },
    ];
    assert.equal(selectChecksumAsset(assetsWithSums, 'SoftwareKatalog-Setup-x64.exe')?.name, 'SHA256SUMS.txt');

    assert.equal(
      extractExpectedSha256({
        assetName: 'SoftwareKatalog-Setup-x64.exe',
        assetDigest: `sha256:${expectedHash.toUpperCase()}`,
      }),
      expectedHash
    );

    const sumsText = [
      `${otherHash}  SoftwareKatalog-Portable.exe`,
      `${expectedHash} *SoftwareKatalog-Setup-x64.exe`,
    ].join('\n');
    assert.equal(
      extractExpectedSha256({
        assetName: 'SoftwareKatalog-Setup-x64.exe',
        checksumText: sumsText,
        checksumFileName: 'SHA256SUMS.txt',
      }),
      expectedHash
    );

    assert.equal(
      extractExpectedSha256({
        assetName: 'SoftwareKatalog-Setup-x64.exe',
        checksumText: expectedHash,
        checksumFileName: 'SoftwareKatalog-Setup-x64.exe.sha256',
      }),
      expectedHash
    );

    assert.deepEqual(verifySha256Match(expectedHash, expectedHash.toUpperCase()), {
      valid: true,
      expected: expectedHash,
      actual: expectedHash,
    });

    assert.deepEqual(verifySha256Match(expectedHash, otherHash), {
      valid: false,
      expected: expectedHash,
      actual: otherHash,
      reason: 'mismatch',
    });

    assert.equal(verifySha256Match(null, expectedHash).reason, 'missing-expected');
    assert.equal(verifySha256Match(expectedHash, 'not-a-hash').reason, 'invalid-format');
  });

  it('erkennt das --quit-Argument in argv case-insensitiv und sicher gegen Teilstrings', () => {
    assert.equal(hasQuitArg(['Software Katalog.exe', '--quit']), true);
    assert.equal(hasQuitArg(['Software Katalog.exe', '--QUIT']), true);
    assert.equal(hasQuitArg(['Software Katalog.exe', '  --Quit  ']), true);
    assert.equal(hasQuitArg(['Software Katalog.exe', '--quit-now']), false);
    assert.equal(hasQuitArg(['Software Katalog.exe', 'foo--quit']), false);
    assert.equal(hasQuitArg(['Software Katalog.exe', '--tray']), false);
    assert.equal(hasQuitArg([]), false);
    assert.equal(hasQuitArg(null), false);
  });

  it('stellt sicher, dass der App-Updater komplett ohne PowerShell-Skripte auskommt und kurz nach shell.openPath beendet', () => {
    const logicSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/shared/app-update-logic.ts'), 'utf-8');
    const updaterSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/main/app-updater.ts'), 'utf-8');
    const coreSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/main/app-updater-core.ts'), 'utf-8');

    assert.doesNotMatch(logicSrc, /powershell\.exe|\.ps1|buildUpdatePowerShellScript|Start-Process|Expand-Archive/i);
    assert.doesNotMatch(updaterSrc, /powershell\.exe|\.ps1|child_process|\bspawn\b|cmd\.exe|execFile/i);
    assert.doesNotMatch(coreSrc, /powershell\.exe|\.ps1|child_process|\bspawn\b|cmd\.exe|execFile/i);
    assert.match(updaterSrc, /shell\.openPath\(/);
    assert.match(updaterSrc, /shell\.showItemInFolder\(/);

    assert.ok(
      INSTALLER_HANDOVER_QUIT_DELAY_MS >= 50 && INSTALLER_HANDOVER_QUIT_DELAY_MS <= 100,
      `Erwarteter Quit-Delay zwischen 50 und 100 ms, erhalten: ${INSTALLER_HANDOVER_QUIT_DELAY_MS}`
    );
  });

  it('verifiziert Running-App-Check ohne LangString-warning-6040, 2s-Vorab-Warteschleife, --quit-Shutdown und PE-Metadaten', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));
    assert.equal(pkg.build?.nsis?.include, 'build/installer.nsh');
    assert.equal(pkg.build?.nsis?.runAfterFinish, true);
    assert.equal(pkg.build?.compression, 'normal');
    assert.equal(pkg.build?.productName, 'Software Katalog');
    assert.ok(typeof pkg.build?.copyright === 'string' && pkg.build.copyright.trim().length > 0);
    assert.ok(typeof pkg.author === 'string' && pkg.author.trim().length > 0);
    assert.ok(typeof pkg.description === 'string' && pkg.description.trim().length > 0);

    const nsh = fs.readFileSync(path.join(ROOT_DIR, 'build/installer.nsh'), 'utf-8');
    assert.doesNotMatch(nsh, /\bLangString\b/, 'Keine unvollstaendigen LangString-Definitionen (warning 6040)');
    assert.match(nsh, /!macro customCheckAppRunning/);
    assert.match(nsh, /\$\{nsProcess::FindProcess\}\s+"\$\{APP_EXECUTABLE_FILENAME\}"/);
    assert.match(nsh, /sk_prewait_/);
    assert.match(nsh, /\$\{If\}\s+\$LANGUAGE\s*==\s*\$\{LANG_GERMAN\}/);
    assert.match(nsh, /\$\{Else\}/);
    assert.match(nsh, /IfSilent\s+sk_close_app_/);
    assert.match(nsh, /MessageBox\s+MB_OKCANCEL\|MB_ICONEXCLAMATION\s+"\$R1"/);
    assert.match(nsh, /nsExec::Exec\s+'"\$R2"\s+--quit'/);
    assert.match(nsh, /taskkill\.exe"\s+\/F\s+\/IM\s+"\$\{APP_EXECUTABLE_FILENAME\}"\s+\/T/);
    assert.match(nsh, /MessageBox\s+MB_OK\|MB_ICONSTOP\s+"\$R1"/);
    assert.match(nsh, /Sleep\s+250/);
    assert.match(nsh, /Sleep\s+500/);
    assert.match(nsh, /UAC_IsInnerInstance/);
    assert.doesNotMatch(nsh, /powershell\.exe|\.ps1/i);

    // Passive Vorab-Warteschleife muss VOR MessageBox und VOR --quit / taskkill liegen
    const prewaitIdx = nsh.indexOf('sk_prewait_');
    const msgBoxIdx = nsh.indexOf('MessageBox MB_OKCANCEL');
    const taskkillIdx = nsh.indexOf('taskkill.exe');
    assert.ok(prewaitIdx > 0 && msgBoxIdx > prewaitIdx && taskkillIdx > msgBoxIdx);
  });
});

describe('app-updater-core: Reuse, waitForFileUnlock & sichere Handover-Orchestrierung (DI)', () => {
  function makeFsError(message, code) {
    return Object.assign(new Error(message), { code });
  }

  function makeMockJob() {
    const controller = new AbortController();
    const updates = [];
    const finishes = [];
    return {
      job: {
        signal: controller.signal,
        update: (progress, detail) => updates.push({ progress, detail }),
        finish: (status, detail) => finishes.push({ status, detail }),
      },
      updates,
      finishes,
      abort: () => controller.abort(),
    };
  }

  function makeStreamResponse(buffer) {
    return {
      ok: true,
      status: 200,
      headers: {
        get: (name) => (name.toLowerCase() === 'content-length' ? String(buffer.length) : null),
      },
      body: {
        async *[Symbol.asyncIterator]() {
          yield buffer;
        },
      },
    };
  }

  it('waitForFileUnlock uebersteht mehrere simulierte EBUSY/EACCES-AV-Locks und oeffnet erst danach', async () => {
    let clock = 0;
    let openCalls = 0;
    let closedCount = 0;
    const logs = [];

    const res = await waitForFileUnlock('C:\\Downloads\\SoftwareKatalog-Setup-1.41.0-x64.exe', {
      maxWaitMs: 3000,
      pollIntervalMs: 250,
      initialDelayMs: 250,
      settleDelayMs: 150,
      nowFn: () => clock,
      sleepFn: async (ms) => {
        clock += ms;
      },
      openFn: async () => {
        openCalls += 1;
        if (openCalls === 1) {
          throw makeFsError('resource busy', 'EBUSY');
        }
        if (openCalls === 2) {
          throw makeFsError('permission denied', 'EACCES');
        }
        return {
          close: async () => {
            closedCount += 1;
          },
        };
      },
      logger: {
        info: (cat, msg) => logs.push({ level: 'info', cat, msg }),
        error: (cat, msg) => logs.push({ level: 'error', cat, msg }),
      },
    });

    assert.equal(res.unlocked, true);
    assert.equal(res.attempts, 3);
    assert.equal(closedCount, 1);
    assert.ok(logs.some((l) => l.cat === 'app-updater:wait-unlock'));
  });

  it('renameWithRetry wiederholt bei EBUSY und benennt atomar um', async () => {
    let calls = 0;
    let renamed = false;
    await renameWithRetry('a.part', 'a.exe', {
      maxAttempts: 4,
      retryDelayMs: 10,
      existsFn: () => false,
      sleepFn: async () => {},
      renameFn: async () => {
        calls += 1;
        if (calls < 3) {
          throw makeFsError('busy', 'EBUSY');
        }
        renamed = true;
      },
    });
    assert.equal(calls, 3);
    assert.equal(renamed, true);
  });

  it('verwendet vorhandene valide Update-Datei ohne erneuten fetch-Aufruf wieder', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-upd-reuse-'));
    try {
      const payload = Buffer.concat([Buffer.from('MZ'), Buffer.from('valid-nsis-installer-payload')]);
      const sha256 = crypto.createHash('sha256').update(payload).digest('hex');
      const expectedFile = path.join(tmpDir, 'SoftwareKatalog-Setup-1.41.0-x64.exe');
      fs.writeFileSync(expectedFile, payload);

      let fetchCalls = 0;
      const openedPaths = [];
      let quitRequested = 0;
      const { job } = makeMockJob();

      const service = createAppUpdaterService({
        getAppVersion: () => '1.40.0',
        getInstallInfo: () => ({
          installKind: 'installed',
          isAllUsersInstall: false,
          arch: 'x64',
          isPackaged: true,
          platform: 'win32',
        }),
        getAppFolder: () => tmpDir,
        getLastKnownAppUpdate: () => null,
        saveAppUpdateState: () => {},
        getDownloadsPath: () => tmpDir,
        getTempPath: () => tmpDir,
        createJob: () => job,
        openPath: async (p) => {
          openedPaths.push(p);
          return '';
        },
        showItemInFolder: () => {},
        quitAppFallback: () => {},
        flushLogs: () => {},
        logger: { info: () => {}, error: () => {} },
        t: (key) => key,
        fetchFn: async () => {
          fetchCalls += 1;
          throw new Error('fetch darf bei gueltiger vorhandener Datei nicht aufgerufen werden');
        },
        unlockWaitOptions: { initialDelayMs: 0, pollIntervalMs: 5, settleDelayMs: 0, maxWaitMs: 500 },
        scheduleTimer: (fn) => {
          fn();
        },
      });
      service.configureAppUpdater({
        onRequestQuit: () => {
          quitRequested += 1;
        },
      });

      const res = await service.downloadAndInstallAppUpdate(
        'https://github.com/RaptorXilef/SoftwareKatalogApp/releases/download/v1.41.0/SoftwareKatalog-Setup-x64.exe',
        'installed',
        {
          version: '1.41.0',
          assetName: 'SoftwareKatalog-Setup-x64.exe',
          expectedSha256: sha256,
        }
      );

      assert.equal(res.success, true);
      assert.equal(res.reused, true);
      assert.equal(res.sha256Verified, true);
      assert.equal(fetchCalls, 0);
      assert.deepEqual(openedPaths, [expectedFile]);
      assert.equal(quitRequested, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('laedt bei beschaedigter vorhandener Datei (falscher Hash) sauber neu herunter und startet nach Unlock', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-upd-redl-'));
    try {
      const freshPayload = Buffer.concat([Buffer.from('MZ'), Buffer.from('fresh-clean-setup-binary')]);
      const expectedSha = crypto.createHash('sha256').update(freshPayload).digest('hex');
      const targetFile = path.join(tmpDir, 'SoftwareKatalog-Setup-1.41.0-x64.exe');

      // Beschaedigte/veraltete Datei liegt bereits im Downloads-Ordner
      fs.writeFileSync(targetFile, Buffer.from('MZcorrupted-old-download'));

      let fetchCalls = 0;
      const events = [];
      let quitRequested = 0;
      const { job } = makeMockJob();

      const service = createAppUpdaterService({
        getAppVersion: () => '1.40.0',
        getInstallInfo: () => ({
          installKind: 'installed',
          isAllUsersInstall: false,
          arch: 'x64',
          isPackaged: true,
          platform: 'win32',
        }),
        getAppFolder: () => tmpDir,
        getLastKnownAppUpdate: () => null,
        saveAppUpdateState: () => {},
        getDownloadsPath: () => tmpDir,
        getTempPath: () => tmpDir,
        createJob: () => job,
        openPath: async (p) => {
          events.push(`open:${path.basename(p)}`);
          return '';
        },
        showItemInFolder: () => {},
        quitAppFallback: () => {},
        flushLogs: () => {},
        logger: { info: () => {}, error: () => {} },
        t: (key) => key,
        fetchFn: async () => {
          fetchCalls += 1;
          events.push('fetch');
          return makeStreamResponse(freshPayload);
        },
        waitForFileUnlockFn: async (p) => {
          events.push(`unlock:${path.basename(p)}`);
          return { unlocked: true, waitedMs: 300, attempts: 2 };
        },
        scheduleTimer: (fn) => {
          fn();
        },
      });
      service.configureAppUpdater({
        onRequestQuit: () => {
          quitRequested += 1;
        },
      });

      const res = await service.downloadAndInstallAppUpdate(
        'https://github.com/RaptorXilef/SoftwareKatalogApp/releases/download/v1.41.0/SoftwareKatalog-Setup-x64.exe',
        'installed',
        {
          version: '1.41.0',
          assetName: 'SoftwareKatalog-Setup-x64.exe',
          expectedSha256: expectedSha,
        }
      );

      assert.equal(res.success, true);
      assert.equal(res.reused, false);
      assert.equal(fetchCalls, 1);
      assert.deepEqual(events, [
        'fetch',
        'unlock:SoftwareKatalog-Setup-1.41.0-x64.exe',
        'open:SoftwareKatalog-Setup-1.41.0-x64.exe',
      ]);
      assert.deepEqual(fs.readFileSync(targetFile), freshPayload);
      assert.equal(fs.existsSync(`${targetFile}.part`), false);
      assert.equal(quitRequested, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('faengt dauerhaften Dateilock sauber ab: kein shell.openPath, Datei bleibt erhalten, kein App-Quit', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-upd-locked-'));
    try {
      const payload = Buffer.concat([Buffer.from('MZ'), Buffer.from('locked-by-av-binary')]);
      const targetFile = path.join(tmpDir, 'SoftwareKatalog-Setup-1.41.0-x64.exe');
      fs.writeFileSync(targetFile, payload);

      let openPathCalls = 0;
      const revealedPaths = [];
      let quitRequested = 0;
      const { job } = makeMockJob();

      const service = createAppUpdaterService({
        getAppVersion: () => '1.40.0',
        getInstallInfo: () => ({
          installKind: 'installed',
          isAllUsersInstall: false,
          arch: 'x64',
          isPackaged: true,
          platform: 'win32',
        }),
        getAppFolder: () => tmpDir,
        getLastKnownAppUpdate: () => null,
        saveAppUpdateState: () => {},
        getDownloadsPath: () => tmpDir,
        getTempPath: () => tmpDir,
        createJob: () => job,
        openPath: async () => {
          openPathCalls += 1;
          return '';
        },
        showItemInFolder: (p) => revealedPaths.push(p),
        quitAppFallback: () => {
          quitRequested += 1;
        },
        flushLogs: () => {},
        logger: { info: () => {}, error: () => {} },
        t: (key) => key,
        fetchFn: async () => {
          throw new Error('fetch darf bei wiederverwendeter Datei nicht laufen');
        },
        waitForFileUnlockFn: async () => ({
          unlocked: false,
          waitedMs: 8000,
          attempts: 32,
          lastErrorCode: 'EBUSY',
        }),
      });
      service.configureAppUpdater({
        onRequestQuit: () => {
          quitRequested += 1;
        },
      });

      const res = await service.downloadAndInstallAppUpdate(
        'https://github.com/RaptorXilef/SoftwareKatalogApp/releases/download/v1.41.0/SoftwareKatalog-Setup-x64.exe',
        'installed',
        {
          version: '1.41.0',
          assetName: 'SoftwareKatalog-Setup-x64.exe',
          expectedSize: payload.length,
        }
      );

      assert.equal(res.success, false);
      assert.equal(res.fileLocked, true);
      assert.equal(res.error, 'appUpdate.errors.fileLockedByScanner');
      assert.equal(openPathCalls, 0);
      assert.equal(quitRequested, 0);
      assert.equal(fs.existsSync(targetFile), true);
      assert.deepEqual(revealedPaths, [targetFile]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
