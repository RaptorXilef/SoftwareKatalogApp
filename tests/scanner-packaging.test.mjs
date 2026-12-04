import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { resolveDefaultScannerScriptPath, resolveScannerAppDir } from '../src/shared/scanner-path-logic.ts';

const ROOT_DIR = process.cwd();
const DEV_SCANNER_PATH = path.join(ROOT_DIR, 'src', 'scanner', 'scanner.ts');
const BUNDLED_SCANNER_PATH = path.join(ROOT_DIR, 'out', 'scanner', 'scanner.mjs');
const BUNDLED_WORKER_PATH = path.join(ROOT_DIR, 'out', 'worker', 'elevated-worker.mjs');
const UNPACKED_DIR = path.join(ROOT_DIR, 'dist', 'win-unpacked');
const UNPACKED_EXE = path.join(UNPACKED_DIR, 'Software Katalog.exe');
const UNPACKED_RESOURCES_DIR = path.join(UNPACKED_DIR, 'resources');
const UNPACKED_SCANNER = path.join(UNPACKED_RESOURCES_DIR, 'scanner.mjs');
const UNPACKED_WORKER = path.join(UNPACKED_RESOURCES_DIR, 'elevated-worker.mjs');
const UNPACKED_ICON = path.join(UNPACKED_RESOURCES_DIR, 'icon.ico');

function runElectronAsNode(exePath, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(exePath, args, {
      shell: false,
      windowsHide: true,
      env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

describe('scanner-packaging: APP_DIR-Aufloesung, extraResources und Standalone-Bundle', () => {
  it('loest APP_DIR fuer Dev, Build, Packaged resources/ und Env-Overrides korrekt auf', () => {
    assert.equal(
      resolveScannerAppDir(
        'Z:\\SoftwareKatalogApp\\resources',
        { SK_APP_DIR: 'D:\\CustomApp', PORTABLE_EXECUTABLE_DIR: 'E:\\Portable' },
        { pathApi: path.win32 }
      ),
      'D:\\CustomApp'
    );

    assert.equal(
      resolveScannerAppDir(
        'Z:\\SoftwareKatalogApp\\resources',
        { PORTABLE_EXECUTABLE_DIR: 'E:\\Portable' },
        { pathApi: path.win32 }
      ),
      'E:\\Portable'
    );

    assert.equal(
      resolveScannerAppDir('Z:\\SoftwareKatalogApp\\resources', {}, { pathApi: path.win32 }),
      'Z:\\SoftwareKatalogApp'
    );
    assert.equal(resolveScannerAppDir('C:\\repo\\src\\scanner', {}, { pathApi: path.win32 }), 'C:\\repo');
    assert.equal(resolveScannerAppDir('C:\\repo\\out\\scanner', {}, { pathApi: path.win32 }), 'C:\\repo');
    assert.equal(
      resolveScannerAppDir('Z:\\SoftwareKatalogApp\\resources\\scanner', {}, { pathApi: path.win32 }),
      'Z:\\SoftwareKatalogApp'
    );
    assert.equal(resolveScannerAppDir('Z:\\SoftwareKatalogApp', {}, { pathApi: path.win32 }), 'Z:\\SoftwareKatalogApp');

    assert.equal(
      resolveScannerAppDir('/opt/software-katalog/resources', {}, { pathApi: path.posix }),
      '/opt/software-katalog'
    );
    assert.equal(resolveScannerAppDir('/workspace/src/scanner', {}, { pathApi: path.posix }), '/workspace');
  });

  it('loest den Standard-Scanner-Pfad fuer Dev (.ts) und Packaged (resources/scanner.mjs) korrekt auf', () => {
    assert.equal(
      resolveDefaultScannerScriptPath({
        isPackaged: false,
        appFolder: 'C:\\repo',
        pathApi: path.win32,
      }),
      'C:\\repo\\src\\scanner\\scanner.ts'
    );
    assert.equal(
      resolveDefaultScannerScriptPath({
        isPackaged: true,
        resourcesPath: 'C:\\Program Files\\Software Katalog\\resources',
        appFolder: 'C:\\Program Files\\Software Katalog',
        pathApi: path.win32,
      }),
      'C:\\Program Files\\Software Katalog\\resources\\scanner.mjs'
    );
    assert.equal(fs.existsSync(DEV_SCANNER_PATH), true);
  });

  it('konfiguriert extraResources vollstaendig und haelt elevated-worker.ts ohne relative Imports', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    const extraResources = pkg?.build?.extraResources || [];
    const filesConfig = pkg?.build?.files || [];

    assert.ok(filesConfig.includes('!out/scanner/**/*'));
    assert.ok(filesConfig.includes('!out/worker/**/*'));
    assert.ok(extraResources.some((r) => r.from === 'out/scanner/scanner.mjs' && r.to === 'scanner.mjs'));
    assert.ok(
      extraResources.some((r) => r.from === 'out/worker/elevated-worker.mjs' && r.to === 'elevated-worker.mjs')
    );
    assert.ok(extraResources.some((r) => r.from === 'build/icon.ico' && r.to === 'icon.ico'));

    const workerSrcPath = path.join(ROOT_DIR, 'src', 'main', 'elevated-worker.ts');
    const iconSrcPath = path.join(ROOT_DIR, 'build', 'icon.ico');
    assert.equal(fs.existsSync(workerSrcPath), true);
    assert.equal(fs.existsSync(iconSrcPath), true);

    const workerSource = fs.readFileSync(workerSrcPath, 'utf8');
    assert.doesNotMatch(workerSource, /\bfrom\s+['"]\.\.?\//);
    assert.doesNotMatch(workerSource, /\bimport\s*\(\s*['"]\.\.?\//);
  });

  it('fuehrt src/scanner/scanner.ts im Dev-Modus (--single) fehlerfrei unter Node aus', async (t) => {
    const tmpApp = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-dev-scan-'));
    t.after(() => {
      fs.rmSync(tmpApp, { recursive: true, force: true });
    });

    const tmpData = path.join(tmpApp, 'data');
    const tmpSoftware = path.join(tmpApp, 'software');
    const demoDir = path.join(tmpSoftware, 'DevTool');
    const demoMetaDir = path.join(demoDir, '_metadata');

    fs.mkdirSync(tmpData, { recursive: true });
    fs.mkdirSync(demoMetaDir, { recursive: true });
    fs.writeFileSync(
      path.join(tmpData, 'config.json'),
      JSON.stringify({ archivePaths: ['software'], jsonPath: 'catalog.json' }, null, 2),
      'utf8'
    );
    fs.writeFileSync(
      path.join(demoMetaDir, 'meta.json'),
      JSON.stringify({ name: 'DevTool', category: 'Tools' }, null, 2),
      'utf8'
    );
    fs.writeFileSync(path.join(demoDir, 'DevTool_v2.0.exe'), 'dummy', 'utf8');

    const res = await runElectronAsNode(process.execPath, [DEV_SCANNER_PATH, '--single', demoDir], {
      ...process.env,
      SK_APP_DIR: tmpApp,
      SK_DATA_DIR: tmpData,
    });

    assert.equal(res.code, 0, `Stderr: ${res.stderr}`);
    assert.match(res.stdout, /SINGLE_OK:/);

    const catalogRaw = JSON.parse(fs.readFileSync(path.join(tmpData, 'catalog.json'), 'utf8'));
    const items = Array.isArray(catalogRaw) ? catalogRaw : catalogRaw.items;
    assert.equal(items.length, 1);
    assert.equal(items[0].name, 'DevTool');
    assert.deepEqual(items[0].lastFiles, [path.join('software', 'DevTool', 'DevTool_v2.0.exe')]);
  });

  it('erkennt .7z- und .rar-Archive im Standard-Scanner und sortiert 1805b vor 1805', async (t) => {
    const tmpApp = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-archive-ext-scan-'));
    t.after(() => {
      fs.rmSync(tmpApp, { recursive: true, force: true });
    });

    const tmpData = path.join(tmpApp, 'data');
    const tmpSoftware = path.join(tmpApp, 'software');
    const fwDir = path.join(tmpSoftware, 'CanonFirmware');
    const fwMetaDir = path.join(fwDir, '_metadata');

    fs.mkdirSync(tmpData, { recursive: true });
    fs.mkdirSync(fwMetaDir, { recursive: true });
    fs.writeFileSync(
      path.join(tmpData, 'config.json'),
      JSON.stringify({ archivePaths: ['software'], jsonPath: 'catalog.json' }, null, 2),
      'utf8'
    );
    fs.writeFileSync(
      path.join(fwMetaDir, 'meta.json'),
      JSON.stringify({ name: 'Canon EOS R6 Firmware', category: 'Firmware' }, null, 2),
      'utf8'
    );
    fs.writeFileSync(path.join(fwDir, 'HP_BIOS_1805.rar'), 'dummy-rar', 'utf8');
    fs.writeFileSync(path.join(fwDir, 'EOS_R6_1805b.7z'), 'dummy-7z', 'utf8');
    fs.writeFileSync(path.join(fwDir, 'dolphin-2609-x64.7z'), 'dummy-2609', 'utf8');
    fs.writeFileSync(path.join(fwDir, 'dolphin_2609b-x64.7z'), 'dummy-2609b', 'utf8');

    const res = await runElectronAsNode(process.execPath, [DEV_SCANNER_PATH, '--single', fwDir], {
      ...process.env,
      SK_APP_DIR: tmpApp,
      SK_DATA_DIR: tmpData,
    });

    assert.equal(res.code, 0, `Stderr: ${res.stderr}`);
    assert.match(res.stdout, /SINGLE_OK:/);

    const catalogRaw = JSON.parse(fs.readFileSync(path.join(tmpData, 'catalog.json'), 'utf8'));
    assert.equal(catalogRaw.schemaVersion, 1);
    assert.equal(catalogRaw.items.length, 1);
    assert.deepEqual(catalogRaw.items[0].lastFiles, [
      path.join('software', 'CanonFirmware', 'dolphin_2609b-x64.7z'),
      path.join('software', 'CanonFirmware', 'dolphin-2609-x64.7z'),
      path.join('software', 'CanonFirmware', 'EOS_R6_1805b.7z'),
      path.join('software', 'CanonFirmware', 'HP_BIOS_1805.rar'),
    ]);
  });

  it('erzeugt out/scanner/scanner.mjs und out/worker/elevated-worker.mjs als eigenstaendige ESM-Bundles ohne relative Imports', async (t) => {
    if (!fs.existsSync(BUNDLED_SCANNER_PATH) || !fs.existsSync(BUNDLED_WORKER_PATH)) {
      t.skip(
        'out/scanner/scanner.mjs oder out/worker/elevated-worker.mjs wurde noch nicht gebaut (npm run build:vite ausfuehren).'
      );
      return;
    }

    const bundleSource = fs.readFileSync(BUNDLED_SCANNER_PATH, 'utf8');
    assert.match(bundleSource, /from\s+['"]node:fs['"]/);
    assert.match(bundleSource, /from\s+['"]node:path['"]/);
    assert.doesNotMatch(bundleSource, /\bfrom\s+['"]\.\.?\//);
    assert.doesNotMatch(bundleSource, /\bimport\s*\(\s*['"]\.\.?\//);
    assert.doesNotMatch(bundleSource, /\brequire\s*\(\s*['"]\.\.?\//);

    const workerBundleSource = fs.readFileSync(BUNDLED_WORKER_PATH, 'utf8');
    assert.match(workerBundleSource, /from\s+['"]node:net['"]/);
    assert.doesNotMatch(workerBundleSource, /\bfrom\s+['"]\.\.?\//);
    assert.doesNotMatch(workerBundleSource, /\bimport\s*\(\s*['"]\.\.?\//);
    assert.doesNotMatch(workerBundleSource, /\brequire\s*\(\s*['"]\.\.?\//);

    const workerCheck = await runElectronAsNode(process.execPath, [BUNDLED_WORKER_PATH], { ...process.env });
    assert.equal(workerCheck.code, 2);
    assert.equal(workerCheck.stderr.trim(), '');
  });
});

describe('dist/win-unpacked: Verifikation der gepackten Ressourcen mit ELECTRON_RUN_AS_NODE=1', () => {
  it('enthaelt alle deklarierten extraResources in dist/win-unpacked/resources', (t) => {
    if (!fs.existsSync(UNPACKED_EXE) || !fs.existsSync(UNPACKED_SCANNER)) {
      t.skip('dist/win-unpacked ist noch nicht gebaut (npm run build:dir ausfuehren).');
      return;
    }

    assert.equal(fs.existsSync(UNPACKED_SCANNER), true);
    assert.equal(fs.existsSync(UNPACKED_WORKER), true);
    assert.equal(fs.existsSync(UNPACKED_ICON), true);
  });

  it('fuehrt gepackte resources/scanner.mjs mit SK_APP_DIR und SK_DATA_DIR fehlerfrei via ELECTRON_RUN_AS_NODE=1 aus', async (t) => {
    if (!fs.existsSync(UNPACKED_EXE) || !fs.existsSync(UNPACKED_SCANNER)) {
      t.skip('dist/win-unpacked ist noch nicht gebaut (npm run build:dir ausfuehren).');
      return;
    }

    const tmpApp = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-packed-scan-'));
    t.after(() => {
      fs.rmSync(tmpApp, { recursive: true, force: true });
    });

    const tmpData = path.join(tmpApp, 'data');
    const tmpSoftware = path.join(tmpApp, 'software');
    const demoDir = path.join(tmpSoftware, 'DemoTool');
    const demoMetaDir = path.join(demoDir, '_metadata');

    fs.mkdirSync(tmpData, { recursive: true });
    fs.mkdirSync(demoMetaDir, { recursive: true });
    fs.writeFileSync(
      path.join(tmpData, 'config.json'),
      JSON.stringify({ archivePaths: ['software'], jsonPath: 'catalog.json' }, null, 2),
      'utf8'
    );
    fs.writeFileSync(
      path.join(demoMetaDir, 'meta.json'),
      JSON.stringify({ name: 'DemoTool', category: 'Tools' }, null, 2),
      'utf8'
    );
    fs.writeFileSync(path.join(demoDir, 'DemoTool_v1.0.exe'), 'dummy', 'utf8');

    const res = await runElectronAsNode(UNPACKED_EXE, [UNPACKED_SCANNER, '--single', demoDir], {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      SK_APP_DIR: tmpApp,
      SK_DATA_DIR: tmpData,
    });

    assert.equal(res.code, 0, `Stderr: ${res.stderr}`);
    assert.equal(res.stderr.trim(), '');
    assert.match(res.stdout, /SINGLE_OK:/);

    const catalog = JSON.parse(fs.readFileSync(path.join(tmpData, 'catalog.json'), 'utf8'));
    assert.equal(catalog.schemaVersion, 1);
    assert.ok(Array.isArray(catalog.items));
    assert.equal(catalog.items.length, 1);
    assert.equal(catalog.items[0].name, 'DemoTool');
    assert.deepEqual(catalog.items[0].lastFiles, [path.join('software', 'DemoTool', 'DemoTool_v1.0.exe')]);
  });

  it('loest APP_DIR in gepacktem resources/scanner.mjs auch ohne SK_APP_DIR/SK_DATA_DIR korrekt auf', async (t) => {
    if (!fs.existsSync(UNPACKED_EXE) || !fs.existsSync(UNPACKED_SCANNER)) {
      t.skip('dist/win-unpacked ist noch nicht gebaut (npm run build:dir ausfuehren).');
      return;
    }

    const tmpFallbackApp = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-packed-fallback-'));
    t.after(() => {
      fs.rmSync(tmpFallbackApp, { recursive: true, force: true });
    });

    const resourcesDir = path.join(tmpFallbackApp, 'resources');
    const copiedScanner = path.join(resourcesDir, 'scanner.mjs');
    const dataDir = path.join(tmpFallbackApp, 'data');
    const fallbackAppDir = path.join(tmpFallbackApp, 'software', 'FallbackApp');
    const fallbackMetaDir = path.join(fallbackAppDir, '_metadata');

    fs.mkdirSync(resourcesDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(fallbackMetaDir, { recursive: true });
    fs.copyFileSync(UNPACKED_SCANNER, copiedScanner);

    fs.writeFileSync(
      path.join(dataDir, 'config.json'),
      JSON.stringify({ archivePaths: ['software'], jsonPath: 'catalog.json' }, null, 2),
      'utf8'
    );
    fs.writeFileSync(
      path.join(fallbackMetaDir, 'meta.json'),
      JSON.stringify({ name: 'FallbackApp', category: 'Utilities' }, null, 2),
      'utf8'
    );

    /** @type {NodeJS.ProcessEnv} */
    const childEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    delete childEnv.SK_APP_DIR;
    delete childEnv.SK_DATA_DIR;
    delete childEnv.PORTABLE_EXECUTABLE_DIR;

    const res = await runElectronAsNode(UNPACKED_EXE, [copiedScanner, '--single', fallbackAppDir], childEnv);

    assert.equal(res.code, 0, `Stderr: ${res.stderr}`);
    assert.equal(res.stderr.trim(), '');
    assert.match(res.stdout, /SINGLE_OK:/);

    const catalogPath = path.join(dataDir, 'catalog.json');
    assert.equal(fs.existsSync(catalogPath), true);
    const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    assert.equal(catalog.schemaVersion, 1);
    assert.ok(Array.isArray(catalog.items));
    assert.equal(catalog.items.length, 1);
    assert.equal(catalog.items[0].name, 'FallbackApp');
  });

  it('laedt gepackte resources/elevated-worker.mjs ohne Modul- oder Typeless-Warnungen', async (t) => {
    if (!fs.existsSync(UNPACKED_EXE) || !fs.existsSync(UNPACKED_WORKER)) {
      t.skip('dist/win-unpacked ist noch nicht gebaut (npm run build:dir ausfuehren).');
      return;
    }

    const res = await runElectronAsNode(UNPACKED_EXE, [UNPACKED_WORKER], {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
    });

    // Ohne Konfig-Pfad beendet sich elevated-worker.mjs geordnet mit Exit-Code 2
    assert.equal(res.code, 2);
    assert.equal(res.stderr.trim(), '');
  });
});
