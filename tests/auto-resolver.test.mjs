import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { AUTO_RESOLVER_TTL_MS, createArchiveAutoResolver } from '../src/main/auto-resolver-core.js';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sk-auto-resolver-test-'));
}

describe('auto-resolver: Stufe-B Hintergrund-Erkennung, Cache, Abbruch & Schutzregeln', () => {
  it('wendet Schwellenwerte >= 0.85 (auto), 0.60..0.84 (suggested) und < 0.60 (verworfen) korrekt an', async () => {
    const tmpDir = makeTempDir();
    try {
      const savedUpdates = new Map();
      const wingetProvider = {
        id: 'winget',
        capabilities: { search: true },
        async search(query) {
          if (query.includes('7 zip')) {
            return {
              success: true,
              results: [{ packageId: '7zip.7zip', name: '7-Zip', publisher: 'Igor Pavlov', version: '24.09' }],
            };
          }
          if (query.includes('notepad')) {
            return {
              success: true,
              results: [{ packageId: 'Notepad++.Notepad++', name: 'Notepad++', publisher: '', version: '8.7.1' }],
            };
          }
          return {
            success: true,
            results: [{ packageId: 'Other.Unrelated', name: 'Completely Different Tool', publisher: 'Other Corp' }],
          };
        },
      };

      const resolver = createArchiveAutoResolver({
        getConfigFn: () => ({ providerPriority: ['winget'] }),
        getUserDataFolderFn: () => tmpDir,
        loadCatalogFn: () => [
          {
            id: 'item-7zip',
            name: '7-Zip',
            binaryFingerprint: {
              fileName: '7z2408-x64.exe',
              productName: '7-Zip',
              companyName: 'Igor Pavlov',
              originalFilename: '7z.exe',
            },
          },
          {
            id: 'item-npp',
            name: 'Notepad++',
          },
          {
            id: 'item-unknown',
            name: 'Custom Internal Tool',
          },
        ],
        updateBindingsFn: (itemId, payload) => {
          savedUpdates.set(itemId, payload.incomingBindings);
        },
        getEnabledProvidersFn: () => [wingetProvider],
        getProviderFn: (id) => (id === 'winget' ? wingetProvider : null),
        getCachedAvailabilityFn: () => ({ available: true }),
      });

      const res = await resolver.resolveArchiveProviders({ silent: true });
      assert.equal(res.success, true);
      assert.equal(res.checked, 3);
      assert.equal(res.autoMatched, 1);
      assert.equal(res.suggested, 1);

      const b7z = savedUpdates.get('item-7zip');
      assert.ok(b7z);
      assert.equal(b7z[0].origin, 'auto');
      assert.ok(b7z[0].confidence >= 0.85);

      const bNpp = savedUpdates.get('item-npp');
      assert.ok(bNpp);
      assert.equal(bNpp[0].origin, 'suggested');
      assert.ok(bNpp[0].confidence >= 0.6 && bNpp[0].confidence < 0.85);

      assert.equal(savedUpdates.has('item-unknown'), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('nutzt 14-Tage-Cache, erneuert nach Ablauf und uebersteht korrupte Cache-Dateien', async () => {
    const tmpDir = makeTempDir();
    try {
      // Korrupte Cache-Datei anlegen -> darf niemals crashen
      fs.writeFileSync(path.join(tmpDir, 'auto-resolver-cache.json'), '{broken json!!!', 'utf-8');

      let searchCalls = 0;
      let currentNow = 1_700_000_000_000;
      const wingetProvider = {
        id: 'winget',
        capabilities: { search: true },
        async search() {
          searchCalls++;
          return {
            success: true,
            results: [{ packageId: '7zip.7zip', name: '7-Zip', publisher: 'Igor Pavlov', version: '24.09' }],
          };
        },
      };

      const resolver = createArchiveAutoResolver({
        getConfigFn: () => ({ providerPriority: ['winget'] }),
        getUserDataFolderFn: () => tmpDir,
        loadCatalogFn: () => [
          {
            id: 'item-7zip',
            name: '7-Zip',
            binaryFingerprint: { fileName: '7z.exe', productName: '7-Zip', companyName: 'Igor Pavlov' },
          },
        ],
        updateBindingsFn: () => {},
        getEnabledProvidersFn: () => [wingetProvider],
        getProviderFn: (id) => (id === 'winget' ? wingetProvider : null),
        getCachedAvailabilityFn: () => ({ available: true }),
        nowFn: () => currentNow,
      });

      // Lauf 1: korrupter Cache wird ignoriert, Suche laeuft und schreibt gueltigen Cache
      const r1 = await resolver.resolveArchiveProviders({ silent: true });
      assert.equal(r1.success, true);
      assert.equal(r1.skippedCached, 0);
      assert.equal(searchCalls, 1);

      // Lauf 2 (1 Tag spaeter): Cache-Hit -> 0 Suchaufrufe
      currentNow += 24 * 60 * 60 * 1000;
      const r2 = await resolver.resolveArchiveProviders({ silent: true });
      assert.equal(r2.success, true);
      assert.equal(r2.skippedCached, 1);
      assert.equal(searchCalls, 1);

      // Lauf 3 (15 Tage spaeter): Cache abgelaufen -> erneute Suche
      currentNow += AUTO_RESOLVER_TTL_MS + 1000;
      const r3 = await resolver.resolveArchiveProviders({ silent: true });
      assert.equal(r3.success, true);
      assert.equal(r3.skippedCached, 0);
      assert.equal(searchCalls, 2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('respektiert origin: manual und rejectedBindings und ueberspringt generische Installer-Metadaten', async () => {
    const tmpDir = makeTempDir();
    try {
      const queriesSeen = [];
      const savedUpdates = new Map();
      const wingetProvider = {
        id: 'winget',
        capabilities: { search: true },
        async search(query) {
          queriesSeen.push(query);
          return {
            success: true,
            results: [
              { packageId: 'Bad.Rejected', name: 'FileZilla FTP Client', publisher: 'Tim Kosse' },
              { packageId: 'TimKosse.FileZilla.Client', name: 'FileZilla FTP Client', publisher: 'Tim Kosse' },
            ],
          };
        },
      };

      const resolver = createArchiveAutoResolver({
        getConfigFn: () => ({ providerPriority: ['winget'] }),
        getUserDataFolderFn: () => tmpDir,
        loadCatalogFn: () => [
          {
            id: 'item-manual',
            name: 'Manual Tool',
            wingetId: 'Manual.Override',
            packageManager: 'winget',
            packageId: 'Manual.Override',
          },
          {
            id: 'item-fz',
            name: 'FileZilla_FTP_Client',
            binaryFingerprint: {
              fileName: 'setup.exe',
              productName: 'Bootstrap', // generisch -> muss uebersprungen werden!
              companyName: 'Tim Kosse',
            },
            rejectedBindings: [{ provider: 'winget', packageId: 'Bad.Rejected', rejectedAt: 100 }],
          },
        ],
        updateBindingsFn: (itemId, payload) => {
          savedUpdates.set(itemId, payload.incomingBindings);
        },
        getEnabledProvidersFn: () => [wingetProvider],
        getProviderFn: (id) => (id === 'winget' ? wingetProvider : null),
        getCachedAvailabilityFn: () => ({ available: true }),
      });

      const res = await resolver.resolveArchiveProviders({ silent: true });
      assert.equal(res.success, true);
      assert.equal(savedUpdates.has('item-manual'), false);
      assert.ok(queriesSeen.every((q) => q !== 'bootstrap'));
      assert.ok(queriesSeen.some((q) => q === 'filezilla ftp client'));

      const fzBindings = savedUpdates.get('item-fz');
      assert.ok(fzBindings);
      assert.equal(fzBindings.length, 1);
      assert.equal(fzBindings[0].packageId, 'TimKosse.FileZilla.Client');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('unterstuetzt Abbruch per AbortSignal und isoliert Teil-Ausfaelle einzelner Provider', async () => {
    const tmpDir = makeTempDir();
    try {
      const savedUpdates = new Map();
      const brokenProvider = {
        id: 'chocolatey',
        capabilities: { search: true },
        async search() {
          throw new Error('Chocolatey CLI offline');
        },
      };
      const workingProvider = {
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
        getConfigFn: () => ({ providerPriority: ['chocolatey', 'winget'] }),
        getUserDataFolderFn: () => tmpDir,
        loadCatalogFn: () => [
          {
            id: 'item-7zip',
            name: '7-Zip',
            binaryFingerprint: { productName: '7-Zip', companyName: 'Igor Pavlov' },
          },
        ],
        updateBindingsFn: (itemId, payload) => {
          savedUpdates.set(itemId, payload.incomingBindings);
        },
        getEnabledProvidersFn: () => [brokenProvider, workingProvider],
        getProviderFn: (id) => (id === 'chocolatey' ? brokenProvider : id === 'winget' ? workingProvider : null),
        getCachedAvailabilityFn: () => ({ available: true }),
      });

      // Teil-Ausfall: Chocolatey wirft, Winget liefert trotzdem Ergebnis
      const partialRes = await resolver.resolveArchiveProviders({ silent: true, forceRefresh: true });
      assert.equal(partialRes.success, true);
      assert.equal(partialRes.autoMatched, 1);
      assert.equal(savedUpdates.get('item-7zip')?.[0]?.provider, 'winget');

      // Abbruch ueber AbortSignal
      const controller = new AbortController();
      controller.abort();
      const abortedRes = await resolver.resolveArchiveProviders({
        silent: true,
        forceRefresh: true,
        signal: controller.signal,
      });
      assert.equal(abortedRes.success, false);
      assert.equal(abortedRes.canceled, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
