import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, it } from 'node:test';
import { createRotatingLogger } from '../src/main/logger-core.ts';
import { readJsonWithBackupAsync, writeJsonAtomicAsync } from '../src/main/safe-json-store.ts';
import { mergeInstalledSoftware } from '../src/shared/installed-merger.ts';
import { clusterInstalledPackages } from '../src/shared/multi-provider-logic.ts';
import { buildUnifiedPackages } from '../src/shared/unified-packages.ts';

const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-resp-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignorieren
    }
  }
});

describe('Event-Loop Responsiveness & Non-Blocking I/O', () => {
  it('writeJsonAtomicAsync blockiert den Event-Loop auch bei simulierten EBUSY-Retries nicht', async () => {
    const dir = makeTempDir();
    const target = path.join(dir, 'snapshot.json');
    await writeJsonAtomicAsync(target, { schemaVersion: 1, rev: 1 });

    let timerTicks = 0;
    const ticker = setInterval(() => {
      timerTicks++;
    }, 10);

    let renameAttempts = 0;
    const flakyRename = async (src, dst) => {
      renameAttempts++;
      if (renameAttempts <= 2) {
        const err = new Error('Simulated Windows EBUSY lock');
        /** @type {any} */ (err).code = 'EBUSY';
        throw err;
      }
      return fsp.rename(src, dst);
    };

    try {
      await writeJsonAtomicAsync(
        target,
        { schemaVersion: 1, rev: 2, programs: Array.from({ length: 100 }, (_, i) => ({ id: `app-${i}` })) },
        { renameFn: flakyRename, retryBaseMs: 25 }
      );
    } finally {
      clearInterval(ticker);
    }

    assert.equal(renameAttempts, 3);
    assert.ok(timerTicks >= 2, `Erwartet >= 2 Event-Loop Timer-Ticks waehrend EBUSY-Backoff, erhalten: ${timerTicks}`);

    const loaded = await readJsonWithBackupAsync(target, { fallback: null });
    assert.equal(loaded.ok, true);
    assert.equal(loaded.data.rev, 2);
    assert.equal(JSON.parse(fs.readFileSync(`${target}.bak`, 'utf8')).rev, 1);
  });

  it('createRotatingLogger puffert 200 Log-Eintraege nicht-blockierend und flusht asynchron ohne Event-Loop-Stall', async () => {
    const dir = makeTempDir();
    const logger = createRotatingLogger({
      logDir: dir,
      fileName: 'app.log',
      maxFiles: 4,
      maxFileBytes: 8 * 1024,
    });

    const syncStart = performance.now();
    for (let i = 0; i < 200; i++) {
      logger.info('pc-scan', `Scan-Schritt ${i} fuer C:\\Users\\Tester\\App_${i}.exe`, { jobId: `job-${i}` });
    }
    const syncElapsedMs = performance.now() - syncStart;

    // 200 synchrone Aufrufe duerfen keinen langen Event-Loop-Stall verursachen (nur In-Memory-Queue)
    assert.ok(syncElapsedMs < 40, `Synchrones Einreihen dauerte zu lange: ${syncElapsedMs.toFixed(1)} ms`);

    await logger.flush();
    const entries = logger.readRecentEntries({ limit: 50, anonymize: true });
    assert.equal(entries.length, 50);
    assert.equal(entries[49].jobId, 'job-199');
    assert.equal(entries[49].message.includes('Tester'), false);
  });
});

describe('Performance bei realistischen grossen Datenmengen (300+ PC-Programme + 200 Archiv-Eintraege)', () => {
  function createLargeDataset() {
    const installedPrograms = [];
    const registryEntries = [];
    const wingetExports = [];
    const catalogItems = [];

    for (let i = 0; i < 200; i++) {
      catalogItems.push({
        id: `arch-${i}`,
        name: `Archiv Tool ${i}`,
        path: `ArchivTool${i}`,
        packageManager: i % 2 === 0 ? 'winget' : '',
        packageId: i % 2 === 0 ? `Vendor${i}.ArchivTool${i}` : '',
        wingetId: i % 2 === 0 ? `Vendor${i}.ArchivTool${i}` : '',
        autoPaths: [`C:\\Program Files\\Vendor${i}\\ArchivTool${i}\\app.exe`],
        installPaths: [],
        lastFiles: [`ArchivTool${i}\\setup-2.${i % 10}.0.exe`],
        webVersion: `2.${(i % 10) + 1}.0`,
      });
    }

    for (let i = 0; i < 320; i++) {
      const isPair = i < 60;
      const pm = i % 5 === 0 ? 'scoop' : i % 4 === 0 ? 'chocolatey' : i % 3 === 0 ? 'msstore' : 'winget';
      const baseName = isPair ? `Archiv Tool ${i}` : `Installed Software ${i}`;
      const pkgId = isPair ? `Vendor${i}.ArchivTool${i}` : `Vendor${i}.Software${i}`;

      installedPrograms.push({
        id: `${pm}:${pkgId}`,
        name: baseName,
        publisher: `Vendor ${i} GmbH`,
        packageManager: pm,
        packageId: pkgId,
        installedVersion: '2.0.0',
        availableVersion: i % 3 === 0 ? '2.1.0' : null,
        hasUpdate: i % 3 === 0,
        installLocation: `C:\\Program Files\\Vendor${i}\\${isPair ? `ArchivTool${i}` : `Software${i}`}`,
        archiveItemId: isPair ? `arch-${i}` : null,
        inArchive: isPair,
      });

      if (i < 150) {
        wingetExports.push({
          packageManager: 'winget',
          packageId: pkgId,
          name: baseName,
          version: '2.0.0',
          source: 'winget',
        });
      }

      registryEntries.push({
        displayName: `${baseName} 2.0.0 (x64)`,
        displayVersion: '2.0.0',
        publisher: `Vendor ${i} GmbH`,
        installLocation: `C:\\Program Files\\Vendor${i}\\${isPair ? `ArchivTool${i}` : `Software${i}`}`,
        uninstallString: `"C:\\Program Files\\Vendor${i}\\uninstall.exe"`,
        registryKey: pkgId,
        windowsInstaller: 0,
        systemComponent: 0,
      });
    }

    // Zusaetzliche Doppel-Provider-Eintraege fuer Cluster-Deduplizierung (Winget + Choco fuer dieselben Apps)
    for (let i = 0; i < 30; i++) {
      installedPrograms.push({
        id: `chocolatey:archivtool${i}`,
        name: `Archiv Tool ${i}`,
        publisher: `Vendor ${i} GmbH`,
        packageManager: 'chocolatey',
        packageId: `archivtool${i}`,
        installedVersion: '2.0.0',
        availableVersion: '2.2.0',
        hasUpdate: true,
        installLocation: `C:\\Program Files\\Vendor${i}\\ArchivTool${i}`,
      });
    }

    return { installedPrograms, registryEntries, wingetExports, catalogItems };
  }

  it('clusterInstalledPackages() verarbeitet 350 Pakete schnell (< 50 ms) und fuehrt Multi-Provider-Treffer zusammen', () => {
    const { installedPrograms } = createLargeDataset();

    const start = performance.now();
    const clustered = clusterInstalledPackages(installedPrograms, {
      providerPriority: ['winget', 'chocolatey', 'scoop', 'msstore'],
      multiProviderStrategy: 'priority-first',
      strictOriginLock: true,
    });
    const elapsedMs = performance.now() - start;

    assert.ok(elapsedMs < 50, `clusterInstalledPackages dauerte ${elapsedMs.toFixed(1)} ms (Limit: 50 ms)`);
    assert.ok(clustered.length < installedPrograms.length, 'Duplikate ueber Winget+Choco muessen geclustert werden');

    // Pruefe exemplarisch, dass Winget+Choco fuer Archiv Tool 1 (nicht isoliert) geclustert wurden
    const mergedOne = clustered.find((p) => p.archiveItemId === 'arch-1');
    assert.ok(mergedOne);
    assert.ok(
      mergedOne.providerBindings.some((b) => b.provider === 'winget') &&
        mergedOne.providerBindings.some((b) => b.provider === 'chocolatey')
    );
  });

  it('buildUnifiedPackages() verknuepft 320 PC-Programme mit 200 Archiv-Eintraegen schnell (< 50 ms)', () => {
    const { installedPrograms, catalogItems } = createLargeDataset();
    const opts = {
      catalogItems,
      installedApps: installedPrograms,
      providerPriority: ['winget', 'chocolatey', 'scoop', 'msstore'],
      strictOriginLock: true,
    };

    // Einmaliger JIT-Warmup gegen Kaltstart-Schwankungen bei parallelen Test-Workern
    buildUnifiedPackages(opts);

    const start = performance.now();
    const unified = buildUnifiedPackages(opts);
    const elapsedMs = performance.now() - start;

    assert.ok(elapsedMs < 50, `buildUnifiedPackages dauerte ${elapsedMs.toFixed(1)} ms (Limit: 50 ms)`);
    const bothCount = unified.filter((p) => p.origin === 'both').length;
    assert.ok(bothCount >= 60, `Erwartet >= 60 verknuepfte Archiv+PC-Programme, erhalten: ${bothCount}`);
  });

  it('mergeInstalledSoftware() verarbeitet 320 Registry-Eintraege + 150 Winget-Pakete + 200 Archiv-Eintraege schnell (< 80 ms)', () => {
    const { registryEntries, wingetExports, catalogItems } = createLargeDataset();
    const opts = {
      wingetExports,
      wingetUpgrades: [],
      registryEntries,
      catalogItems,
      includeSystemComponents: false,
      providerPriority: ['winget', 'chocolatey', 'scoop', 'msstore'],
      strictOriginLock: true,
    };

    // Einmaliger JIT-Warmup gegen Kaltstart-Schwankungen bei parallelen Test-Workern
    mergeInstalledSoftware(opts);

    const start = performance.now();
    const merged = mergeInstalledSoftware(opts);
    const elapsedMs = performance.now() - start;

    assert.ok(elapsedMs < 80, `mergeInstalledSoftware dauerte ${elapsedMs.toFixed(1)} ms (Limit: 80 ms)`);
    assert.ok(merged.length >= 300);
  });
});
