import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readLocalEnrichmentCacheAsync } from '../src/main/archive-enrichment-store.ts';
import { createFolderOnboardingService } from '../src/main/folder-onboarding-service.ts';
import {
  buildOnboardingSearchQueries,
  evaluateFolderOnboardingCandidates,
  evaluateOnboardingCompleteness,
  hasCuratedMetaJson,
  hasMissingOnboardingInfo,
} from '../src/shared/folder-onboarding-logic.ts';
import type { CatalogItem, InstalledApp } from '../src/shared/ipc-contract.ts';
import { formatFolderNameAsDisplayName, mergeEnrichedMetaJson } from '../src/shared/meta-enrichment-logic.ts';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCANNER_SCRIPT = path.resolve(__dirname, '../src/scanner/scanner.ts');

function makeTempDir(prefix = 'sk-onboarding-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFsError(code: string, message: string): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

describe('formatFolderNameAsDisplayName & Scanner-Integration', () => {
  it('ersetzt Unterstriche durch Leerzeichen, trimmt Mehrfach-Unterstriche und erhaelt Bindestriche/Sonderzeichen', () => {
    assert.equal(formatFolderNameAsDisplayName('Google_Chrome_Beta'), 'Google Chrome Beta');
    assert.equal(formatFolderNameAsDisplayName('FileZilla_FTP_Client'), 'FileZilla FTP Client');
    assert.equal(formatFolderNameAsDisplayName('7-Zip'), '7-Zip');
    assert.equal(formatFolderNameAsDisplayName('Notepad++'), 'Notepad++');
    assert.equal(formatFolderNameAsDisplayName('Wi-Fi_Analyzer'), 'Wi-Fi Analyzer');
    assert.equal(formatFolderNameAsDisplayName('__My__Tool__'), 'My Tool');
    assert.equal(formatFolderNameAsDisplayName('   _Alpha___Beta_  '), 'Alpha Beta');
    assert.equal(formatFolderNameAsDisplayName(''), '');
  });

  it('uebernimmt bereinigten Namen in mergeEnrichedMetaJson nur ohne manuellen Namen und schuetzt manuelle Namen', () => {
    const emptyMeta = { schemaVersion: 1 };
    const enriched = mergeEnrichedMetaJson(emptyMeta, {
      source: 'auto-resolver',
      fallbackDisplayName: 'Google_Chrome_Beta',
    });
    assert.equal(enriched.changed, true);
    assert.equal(enriched.meta.name, 'Google Chrome Beta');
    assert.ok(enriched.changedFields.includes('name'));

    const manualMeta = { schemaVersion: 1, name: 'My_Custom_Manual_Name' };
    const protectedRes = mergeEnrichedMetaJson(manualMeta, {
      source: 'auto-resolver',
      fallbackDisplayName: 'Google_Chrome_Beta',
      detectedName: 'Google Chrome Beta',
    });
    assert.equal(protectedRes.meta.name, 'My_Custom_Manual_Name');
    assert.equal(protectedRes.changedFields.includes('name'), false);
  });

  it('nutzt im Scanner bereinigte Ordnernamen ohne manuellen meta.json-Namen, respektiert manuelle Namen und haelt IDs stabil', async () => {
    const tmpApp = makeTempDir('sk-scanner-name-');
    try {
      const dataDir = path.join(tmpApp, 'data');
      const softwareDir = path.join(tmpApp, 'software');
      const autoDir = path.join(softwareDir, 'Google_Chrome_Beta');
      const manualDir = path.join(softwareDir, 'FileZilla_FTP_Client');
      const hyphenDir = path.join(softwareDir, '7-Zip');

      fs.mkdirSync(dataDir, { recursive: true });
      fs.mkdirSync(path.join(autoDir, '_metadata'), { recursive: true });
      fs.mkdirSync(path.join(manualDir, '_metadata'), { recursive: true });
      fs.mkdirSync(path.join(hyphenDir, '_metadata'), { recursive: true });

      // Ordner 1: meta.json ohne name -> bereinigter Ordnername
      fs.writeFileSync(path.join(autoDir, '_metadata', 'meta.json'), JSON.stringify({ schemaVersion: 1 }), 'utf-8');
      // Ordner 2: meta.json mit manuellem Namen -> darf niemals ueberschrieben werden
      fs.writeFileSync(
        path.join(manualDir, '_metadata', 'meta.json'),
        JSON.stringify({ schemaVersion: 1, name: 'Mein_Spezial_FileZilla' }),
        'utf-8'
      );
      // Ordner 3: keine meta.json, nur _metadata-Ordner mit Bindestrich im Namen -> bleibt "7-Zip"

      fs.writeFileSync(
        path.join(dataDir, 'config.json'),
        JSON.stringify({ schemaVersion: 1, archivePaths: ['./software'], targetPath: './software' }),
        'utf-8'
      );

      await execFileAsync(process.execPath, [SCANNER_SCRIPT, '--full'], {
        cwd: tmpApp,
        env: { ...process.env, SK_APP_DIR: tmpApp, SK_DATA_DIR: dataDir },
      });

      const catalogRaw = JSON.parse(fs.readFileSync(path.join(dataDir, 'catalog.json'), 'utf-8'));
      const items = (catalogRaw.items || []) as Array<{ id: string; name: string; path: string }>;

      const chromeItem = items.find((i) => i.path.includes('Google_Chrome_Beta'));
      const fzItem = items.find((i) => i.path.includes('FileZilla_FTP_Client'));
      const zipItem = items.find((i) => i.path.includes('7-Zip'));

      assert.ok(chromeItem);
      assert.equal(chromeItem.name, 'Google Chrome Beta');
      assert.equal(chromeItem.id, Buffer.from(chromeItem.path).toString('base64url'));

      assert.ok(fzItem);
      assert.equal(fzItem.name, 'Mein_Spezial_FileZilla');

      assert.ok(zipItem);
      assert.equal(zipItem.name, '7-Zip');
    } finally {
      fs.rmSync(tmpApp, { recursive: true, force: true });
    }
  });
});

describe('folder-onboarding-logic: providerPriority-Vorrang, Mehrdeutigkeit & Vollstaendigkeit', () => {
  it('waehlt bei Multi-Provider-Treffer fuer Google Chrome Beta automatisch den hoechstpriorisierten Provider aus providerPriority', () => {
    const sharedResults = {
      winget: [
        {
          packageId: 'Google.Chrome.Beta',
          name: 'Google Chrome Beta',
          version: '133.0.1',
          publisher: 'Google LLC',
        },
      ],
      chocolatey: [
        {
          packageId: 'googlechrome-beta',
          name: 'Google Chrome Beta',
          version: '133.0.1',
          publisher: 'Google',
        },
      ],
    };

    // Fall 1: Winget vor Chocolatey -> Winget gewinnt als Primaerquelle, Chocolatey als sekundaeres Binding
    const wingetFirst = evaluateFolderOnboardingCandidates({
      folderName: 'Google_Chrome_Beta',
      providerPriority: ['winget', 'chocolatey'],
      enabledProviders: ['winget', 'chocolatey'],
      resultsByProvider: sharedResults,
      providerNames: { winget: 'Winget', chocolatey: 'Chocolatey' },
    });
    assert.equal(wingetFirst.status, 'auto-complete');
    assert.equal(wingetFirst.displayName, 'Google Chrome Beta');
    assert.equal(wingetFirst.winner?.primaryProvider, 'winget');
    assert.equal(wingetFirst.winner?.packageId, 'Google.Chrome.Beta');
    assert.equal(wingetFirst.winner?.secondaryBindings.length, 1);
    assert.equal(wingetFirst.winner?.secondaryBindings[0]?.provider, 'chocolatey');
    assert.equal(wingetFirst.winner?.secondaryBindings[0]?.packageId, 'googlechrome-beta');

    // Fall 2: Chocolatey vor Winget -> Chocolatey gewinnt als Primaerquelle, Winget als sekundaeres Binding
    const chocoFirst = evaluateFolderOnboardingCandidates({
      folderName: 'Google_Chrome_Beta',
      providerPriority: ['chocolatey', 'winget'],
      enabledProviders: ['winget', 'chocolatey'],
      resultsByProvider: sharedResults,
      providerNames: { winget: 'Winget', chocolatey: 'Chocolatey' },
    });
    assert.equal(chocoFirst.status, 'auto-complete');
    assert.equal(chocoFirst.winner?.primaryProvider, 'chocolatey');
    assert.equal(chocoFirst.winner?.packageId, 'googlechrome-beta');
    assert.equal(chocoFirst.winner?.secondaryBindings.length, 1);
    assert.equal(chocoFirst.winner?.secondaryBindings[0]?.provider, 'winget');
    assert.equal(chocoFirst.winner?.secondaryBindings[0]?.packageId, 'Google.Chrome.Beta');
  });

  it('schuetzt einen eindeutigen Gewinner im fuehrenden Provider vor nachrangigem Rauschen', () => {
    const res = evaluateFolderOnboardingCandidates({
      folderName: '7-Zip',
      providerPriority: ['winget', 'chocolatey'],
      enabledProviders: ['winget', 'chocolatey'],
      resultsByProvider: {
        winget: [
          {
            packageId: '7zip.7zip',
            name: '7-Zip',
            version: '24.09',
            publisher: 'Igor Pavlov',
          },
        ],
        chocolatey: [
          { packageId: '7zip', name: '7-Zip', version: '24.09' },
          { packageId: '7zip.install', name: '7-Zip', version: '24.09' },
          { packageId: '7zip.portable', name: '7-Zip Portable', version: '24.09' },
        ],
      },
      providerNames: { winget: 'Winget', chocolatey: 'Chocolatey' },
    });

    assert.equal(res.status, 'auto-complete');
    assert.equal(res.winner?.primaryProvider, 'winget');
    assert.equal(res.winner?.packageId, '7zip.7zip');
    // Nachrangiger Provider war mehrdeutig -> kein ungewolltes Herunterstufen und kein unsicheres sekundaeres Binding
    assert.equal(res.winner?.secondaryBindings.length, 0);
  });

  it('verhindert falsches Auto-Matching bei Editions-Konflikt (Google Chrome Beta != stabiles Google.Chrome)', () => {
    const res = evaluateFolderOnboardingCandidates({
      folderName: 'Google_Chrome_Beta',
      providerPriority: ['winget'],
      enabledProviders: ['winget'],
      resultsByProvider: {
        winget: [
          { packageId: 'Google.Chrome', name: 'Google Chrome', version: '132.0.0', publisher: 'Google LLC' },
          {
            packageId: 'Google.Chrome.Canary',
            name: 'Google Chrome Canary',
            version: '134.0.0',
            publisher: 'Google LLC',
          },
        ],
      },
    });

    assert.equal(res.status, 'not-found');
    assert.equal(res.winner, null);
  });

  it('erkennt echte Mehrdeutigkeit bei verschiedenen Editionen im fuehrenden Provider und sortiert nach Relevanz & providerPriority', () => {
    const res = evaluateFolderOnboardingCandidates({
      folderName: 'Chrome',
      providerPriority: ['winget', 'chocolatey'],
      enabledProviders: ['winget', 'chocolatey'],
      resultsByProvider: {
        winget: [
          { packageId: 'Google.Chrome.Canary', name: 'Google Chrome Canary', version: '134.0' },
          { packageId: 'Google.Chrome', name: 'Google Chrome', version: '132.0' },
          { packageId: 'Google.Chrome.Beta', name: 'Google Chrome Beta', version: '133.0' },
        ],
        chocolatey: [
          { packageId: 'googlechrome', name: 'Google Chrome', version: '132.0' },
          { packageId: 'googlechrome-beta', name: 'Google Chrome Beta', version: '133.0' },
        ],
      },
      providerNames: { winget: 'Winget', chocolatey: 'Chocolatey' },
    });

    assert.equal(res.status, 'needs-selection');
    assert.equal(res.winner, null);
    assert.equal(res.candidates.length, 3);
    assert.equal(res.candidates[0].packageId, 'Google.Chrome');
    assert.equal(res.candidates[0].primaryProvider, 'winget');
    assert.equal(res.candidates[0].secondaryBindings[0]?.provider, 'chocolatey');
    assert.equal(res.candidates[0].secondaryBindings[0]?.packageId, 'googlechrome');
    assert.ok(res.candidates.some((c) => c.packageId === 'Google.Chrome.Beta'));
    assert.ok(res.candidates.some((c) => c.packageId === 'Google.Chrome.Canary'));
  });

  it('liefert not-found wenn kein plausibler Treffer existiert', () => {
    const res = evaluateFolderOnboardingCandidates({
      folderName: 'Unbekanntes_Spezialtool_XYZ',
      providerPriority: ['winget', 'chocolatey'],
      enabledProviders: ['winget', 'chocolatey'],
      resultsByProvider: {
        winget: [{ packageId: 'Other.Unrelated', name: 'Completely Different App', version: '1.0' }],
        chocolatey: [],
      },
    });
    assert.equal(res.status, 'not-found');
    assert.equal(res.winner, null);
    assert.deepEqual(res.candidates, []);
  });

  it('prueft Vollstaendigkeit mit hasMissingOnboardingInfo und buildOnboardingSearchQueries korrekt', () => {
    // Vollstaendig (Provider + Beschreibung + Homepage, auch wenn nicht lokal installiert)
    assert.equal(
      hasMissingOnboardingInfo({
        packageManager: 'winget',
        packageId: 'Google.Chrome.Beta',
        description: 'Fast browser from Google.',
        links: [{ label: 'Homepage', url: 'https://www.google.com/chrome/beta/' }],
        pcDetected: false,
      }),
      false
    );

    // Unvollstaendig: kein Provider-Binding
    const noProvider = evaluateOnboardingCompleteness({
      description: 'Some description',
      links: [{ label: 'Homepage', url: 'https://example.invalid' }],
      pcDetected: true,
    });
    assert.equal(noProvider.missing, true);
    assert.equal(noProvider.hasProviderBinding, false);

    // Unvollstaendig: Provider gesetzt, aber Beschreibung, Homepage UND PC-Erkennung alle leer
    assert.equal(
      hasMissingOnboardingInfo({
        packageManager: 'winget',
        packageId: 'Vendor.EmptyApp',
        description: '',
        links: [],
        pcDetected: false,
      }),
      true
    );

    // Suchbegriffe aus bereinigtem Ordnernamen + Fingerprint
    const queries = buildOnboardingSearchQueries({
      folderName: 'Google_Chrome_Beta',
      binaryFingerprint: { productName: 'Google Chrome Beta Installer' },
    });
    assert.deepEqual(queries, ['Google Chrome Beta']);

    const queriesWithDistinctFp = buildOnboardingSearchQueries({
      folderName: 'FZ_Client',
      binaryFingerprint: { productName: 'FileZilla Client' },
    });
    assert.deepEqual(queriesWithDistinctFp, ['FZ Client', 'FileZilla Client']);

    // Kuratierte meta.json vs. leeres Template
    assert.equal(
      hasCuratedMetaJson({ name: 'Google Chrome Beta', description: '', links: {}, tags: [] }, 'Google_Chrome_Beta'),
      false
    );
    assert.equal(
      hasCuratedMetaJson({ name: 'Google Chrome Beta', wingetId: 'Google.Chrome.Beta' }, 'Google_Chrome_Beta'),
      true
    );
    assert.equal(
      hasCuratedMetaJson({ name: 'Google Chrome Beta', description: 'Manuelle Beschreibung' }, 'Google_Chrome_Beta'),
      true
    );
  });
});

describe('folder-onboarding-service: End-to-End mit DI & Mocks (ohne Host-Seiteneffekte)', () => {
  it('fuehrt Auto-Complete komplett aus (Suche -> providerPriority -> Metadata -> PC-Erkennung -> atomarer meta.json Write)', async () => {
    const tmpRoot = makeTempDir('sk-onboard-svc-');
    try {
      const targetDir = path.join(tmpRoot, 'archive', 'Google_Chrome_Beta');
      const metaDir = path.join(targetDir, '_metadata');
      const userDataDir = path.join(tmpRoot, 'userData');
      fs.mkdirSync(metaDir, { recursive: true });
      fs.mkdirSync(userDataDir, { recursive: true });

      const metaPath = path.join(metaDir, 'meta.json');
      fs.writeFileSync(
        metaPath,
        JSON.stringify({ schemaVersion: 1, name: 'Google Chrome Beta', description: '', links: {}, tags: [] }),
        'utf-8'
      );

      let singleScanCalls = 0;
      const scannedLocalIds: string[] = [];
      const fetchedCalls: Array<{ pm: string; pid: string }> = [];

      const loadCatalogFromDisk = async (): Promise<CatalogItem[]> => {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>;
        return [
          {
            id: 'item-chrome-beta',
            name: String(meta.name || 'Google Chrome Beta'),
            path: targetDir,
            primaryPath: targetDir,
            description: String(meta.description || ''),
            packageManager: String(meta.packageManager || ''),
            packageId: String(meta.packageId || ''),
            wingetId: String(meta.wingetId || ''),
            providerBindings: Array.isArray(meta.providerBindings) ? meta.providerBindings : [],
            autoPaths: Array.isArray(meta.autoPaths) ? (meta.autoPaths as string[]) : [],
            links:
              meta.links && typeof meta.links === 'object' && !Array.isArray(meta.links)
                ? Object.entries(meta.links as Record<string, string>).map(([label, url]) => ({ label, url }))
                : [],
            subCategories: Array.isArray(meta.tags) ? (meta.tags as string[]) : [],
            detectedName: typeof meta.detectedName === 'string' ? meta.detectedName : undefined,
            matchAliases: Array.isArray(meta.matchAliases) ? (meta.matchAliases as string[]) : [],
            isInstalled: Array.isArray(meta.autoPaths) && meta.autoPaths.length > 0,
          },
        ];
      };

      const service = createFolderOnboardingService({
        getConfigFn: () => ({
          enabledProviders: ['winget', 'chocolatey', 'archive'],
          providerPriority: ['winget', 'chocolatey', 'archive'],
          autoEnrichArchiveMeta: true,
        }),
        getUserDataFolderFn: () => userDataDir,
        isInsideTargetDirFn: () => true,
        loadCatalogFn: loadCatalogFromDisk,
        scanSingleFolderFn: async () => {
          singleScanCalls++;
          return { success: true };
        },
        getEnabledProvidersFn: () => [
          { id: 'winget', name: 'Winget', capabilities: { search: true } },
          { id: 'chocolatey', name: 'Chocolatey', capabilities: { search: true } },
          { id: 'archive', name: 'Archiv', capabilities: { search: false } },
        ],
        searchAcrossProvidersFn: async () => ({
          success: true,
          results: [],
          byProvider: {
            winget: {
              providerId: 'winget',
              providerName: 'Winget',
              success: true,
              results: [
                {
                  packageId: 'Google.Chrome.Beta',
                  name: 'Google Chrome Beta',
                  version: '133.0.6943.53',
                  publisher: 'Google LLC',
                },
              ],
            },
            chocolatey: {
              providerId: 'chocolatey',
              providerName: 'Chocolatey',
              success: true,
              results: [
                {
                  packageId: 'googlechrome-beta',
                  name: 'Google Chrome Beta',
                  version: '133.0.6943.53',
                  publisher: 'Google',
                },
              ],
            },
          },
        }),
        fetchSoftwareMetadataFn: async ({ packageManager, packageId }) => {
          fetchedCalls.push({ pm: String(packageManager || ''), pid: String(packageId || '') });
          if (packageManager === 'winget') {
            return {
              success: true,
              metadata: {
                name: 'Google Chrome Beta',
                description: 'Schneller Browser von Google (Beta-Kanal).',
                tags: ['browser', 'web'],
                links: { Homepage: 'https://www.google.com/chrome/beta/' },
                version: '133.0.6943.53',
              },
            };
          }
          return { success: false };
        },
        loadInstalledSnapshotFn: async () => ({
          success: true,
          hasSnapshot: true,
          programs: [
            {
              id: 'winget:Google.Chrome.Beta',
              name: 'Google Chrome Beta',
              packageManager: 'winget',
              packageId: 'Google.Chrome.Beta',
              installedVersion: '133.0.6943.53',
            } as InstalledApp,
          ],
        }),
        autoDetectPathFn: async () => ({
          success: true,
          path: 'C:\\Program Files\\Google\\Chrome Beta\\Application\\chrome.exe',
        }),
        scanLocalVersionsFn: async (opts) => {
          if (Array.isArray(opts?.itemIds)) scannedLocalIds.push(...opts.itemIds);
          return { success: true, count: 1 };
        },
        extractExeIconFn: async () => ({ success: false }),
        nowFn: () => 1700000000000,
      });

      const res = await service.prepareFolderOnboarding({ targetDir });
      assert.equal(res.success, true);
      assert.equal(res.status, 'auto-completed');
      assert.equal(res.displayName, 'Google Chrome Beta');
      assert.equal(res.primaryProvider, 'winget');
      assert.equal(res.secondaryBindings?.length, 1);
      assert.equal(res.secondaryBindings?.[0]?.provider, 'chocolatey');
      assert.equal(res.pcDetected, true);
      assert.equal(res.missingInfo?.missing, false);
      assert.equal(singleScanCalls, 1);
      assert.deepEqual(scannedLocalIds, ['item-chrome-beta']);
      assert.deepEqual(fetchedCalls, [{ pm: 'winget', pid: 'Google.Chrome.Beta' }]);

      const savedMeta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>;
      assert.equal(savedMeta.name, 'Google Chrome Beta');
      assert.equal(savedMeta.packageManager, 'winget');
      assert.equal(savedMeta.packageId, 'Google.Chrome.Beta');
      assert.equal(savedMeta.wingetId, 'Google.Chrome.Beta');
      assert.equal(savedMeta.description, 'Schneller Browser von Google (Beta-Kanal).');
      assert.deepEqual(savedMeta.tags, ['browser', 'web']);
      assert.deepEqual(savedMeta.links, { Homepage: 'https://www.google.com/chrome/beta/' });
      assert.deepEqual(savedMeta.autoPaths, ['C:\\Program Files\\Google\\Chrome Beta\\Application\\chrome.exe']);
      assert.equal((savedMeta.providerBindings as unknown[]).length, 2);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('faellt bei schreibgeschuetztem Archiv (EACCES) sauber auf den lokalen PC-Cache zurueck', async () => {
    const tmpRoot = makeTempDir('sk-onboard-ro-');
    try {
      const targetDir = path.join(tmpRoot, 'readonly-archive', '7-Zip');
      const metaDir = path.join(targetDir, '_metadata');
      const userDataDir = path.join(tmpRoot, 'userData');
      fs.mkdirSync(metaDir, { recursive: true });
      fs.mkdirSync(userDataDir, { recursive: true });

      const metaPath = path.join(metaDir, 'meta.json');
      fs.writeFileSync(metaPath, JSON.stringify({ schemaVersion: 1, name: '7-Zip' }), 'utf-8');

      const warnings: string[] = [];
      const { writeJsonAtomicAsync } = await import('../src/main/safe-json-store.ts');
      const readonlyWrite: typeof writeJsonAtomicAsync = async (filePath, data, opts) => {
        if (path.resolve(filePath) === path.resolve(metaPath)) {
          throw makeFsError('EACCES', 'Permission denied');
        }
        return writeJsonAtomicAsync(filePath, data, opts);
      };

      const service = createFolderOnboardingService({
        getConfigFn: () => ({
          enabledProviders: ['winget'],
          providerPriority: ['winget'],
        }),
        getUserDataFolderFn: () => userDataDir,
        isInsideTargetDirFn: () => true,
        loadCatalogFn: async () => [{ id: 'item-7zip', name: '7-Zip', path: targetDir, primaryPath: targetDir }],
        scanSingleFolderFn: async () => ({ success: true }),
        getEnabledProvidersFn: () => [{ id: 'winget', name: 'Winget', capabilities: { search: true } }],
        searchAcrossProvidersFn: async () => ({
          success: true,
          results: [],
          byProvider: {
            winget: {
              providerId: 'winget',
              providerName: 'Winget',
              success: true,
              results: [{ packageId: '7zip.7zip', name: '7-Zip', version: '24.09', publisher: 'Igor Pavlov' }],
            },
          },
        }),
        fetchSoftwareMetadataFn: async () => ({
          success: true,
          metadata: {
            name: '7-Zip',
            description: 'File archiver with high compression ratio.',
            tags: ['archiver'],
            links: { Homepage: 'https://7-zip.org/' },
            version: '24.09',
          },
        }),
        writeJsonFn: readonlyWrite,
        logger: {
          debug: () => {},
          warn: (_scope, msg) => warnings.push(msg),
        },
        nowFn: () => 1700000000000,
      });

      const res = await service.prepareFolderOnboarding({ targetDir });
      assert.equal(res.success, true);
      assert.equal(res.status, 'auto-completed');
      assert.equal(res.archiveFallbackUsed, true);
      assert.ok(warnings.length >= 1);

      const localCache = await readLocalEnrichmentCacheAsync(userDataDir);
      const cached = localCache.entries['item-7zip'];
      assert.ok(cached);
      assert.equal(cached.providerBindings?.[0]?.provider, 'winget');
      assert.equal(cached.providerBindings?.[0]?.packageId, '7zip.7zip');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('ueberspringt interaktives Onboarding bei bereits gepflegter manueller meta.json ohne sie zu ueberschreiben', async () => {
    const tmpRoot = makeTempDir('sk-onboard-existing-');
    try {
      const targetDir = path.join(tmpRoot, 'archive', 'VLC_Custom');
      const metaDir = path.join(targetDir, '_metadata');
      fs.mkdirSync(metaDir, { recursive: true });
      const metaPath = path.join(metaDir, 'meta.json');
      const originalMeta = {
        schemaVersion: 1,
        name: 'Mein VLC',
        description: 'Bereits manuell gepflegt.',
        wingetId: 'VideoLAN.VLC',
        packageManager: 'winget',
        packageId: 'VideoLAN.VLC',
        autoPaths: ['C:\\Program Files\\VideoLAN\\VLC\\vlc.exe'],
      };
      const originalText = JSON.stringify(originalMeta, null, 2);
      fs.writeFileSync(metaPath, originalText, 'utf-8');

      let searchCalled = false;
      const service = createFolderOnboardingService({
        isInsideTargetDirFn: () => true,
        loadCatalogFn: async () => [
          {
            id: 'item-vlc',
            name: 'Mein VLC',
            path: targetDir,
            primaryPath: targetDir,
            wingetId: 'VideoLAN.VLC',
            packageManager: 'winget',
            packageId: 'VideoLAN.VLC',
            description: 'Bereits manuell gepflegt.',
            autoPaths: ['C:\\Program Files\\VideoLAN\\VLC\\vlc.exe'],
            isInstalled: true,
          },
        ],
        searchAcrossProvidersFn: async () => {
          searchCalled = true;
          return { success: true, results: [], byProvider: {} };
        },
      });

      const res = await service.prepareFolderOnboarding({ targetDir, hadExistingMeta: true });
      assert.equal(res.success, true);
      assert.equal(res.status, 'skipped-existing');
      assert.equal(res.displayName, 'Mein VLC');
      assert.equal(searchCalled, false);
      assert.equal(fs.readFileSync(metaPath, 'utf-8'), originalText);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
