import fs from 'node:fs';
import path from 'node:path';
import { t } from '../../shared/i18n.ts';
import type { CatalogItem } from '../../shared/ipc-contract.ts';
import { hasConfiguredArchive } from '../../shared/multi-archive-logic.ts';
import { scoreCatalogItem } from '../../shared/search.ts';
import { compareVersions, extractVersion } from '../../shared/version.ts';
import { loadCatalogWithLiveStatus } from '../catalog-service.ts';
import { getConfig } from '../config.ts';
import { executeAndVerifyInstaller } from '../windows-installer-runner.ts';
import type {
  PackageProvider,
  ProviderActionResult,
  ProviderAvailability,
  ProviderInstallOptions,
  ProviderListInstalledResponse,
  ProviderListUpgradesResponse,
  ProviderSearchItem,
  ProviderSearchOptions,
  ProviderShowPackage,
  ProviderShowResponse,
  ProviderUpgradeEntry,
} from './registry.ts';

interface ArchivePackageRecord extends ProviderSearchItem, ProviderShowPackage {
  name: string;
  packageManager: 'archive';
  packageId: string;
  id: string;
  linkedPackageManager: string;
  linkedPackageId: string;
  version: string;
  installedVersion: string;
  shortDescription: string;
  description: string;
  tags: string[];
  homepage: string;
  isInstalled: boolean;
  setupPath: string;
  archivePath: string;
  icon: string | null;
  keepAllVersions: boolean;
  installMode: string;
  silentArgs: string;
  innoInfFile: string;
}

function getPrimarySetupFile(item: CatalogItem): string {
  if (!Array.isArray(item.lastFiles) || item.lastFiles.length === 0) return '';
  return item.lastFiles[0] || '';
}

function extractArchiveHomepage(rawLinks: unknown): string {
  if (!Array.isArray(rawLinks)) return '';
  const entries = rawLinks.filter((entry): entry is { label?: string; url?: string } =>
    Boolean(entry && typeof entry === 'object')
  );
  const preferred = entries.find((l) => typeof l.label === 'string' && /homepage|web/i.test(l.label) && l.url);
  return String(preferred?.url || entries[0]?.url || '');
}

function toArchivePackage(item: CatalogItem): ArchivePackageRecord {
  const primarySetup = getPrimarySetupFile(item);
  const archiveVersion = primarySetup ? extractVersion(path.basename(primarySetup)) || '' : '';
  const id = String(item.id || '');
  const name = String(item.name || '');

  return {
    name,
    packageManager: 'archive',
    packageId: id,
    id,
    linkedPackageManager: item.packageManager || (item.wingetId ? 'winget' : ''),
    linkedPackageId: item.packageId || item.wingetId || '',
    version: archiveVersion || item.webVersion || '',
    installedVersion: item.installedVersion || '',
    shortDescription: item.description
      ? item.description
          .replace(/<[^>]*>/g, ' ')
          .trim()
          .slice(0, 200)
      : '',
    description: item.description || '',
    tags: item.subCategories || [],
    homepage: extractArchiveHomepage(item.links),
    isInstalled: Boolean(item.isInstalled),
    setupPath: primarySetup,
    archivePath: String(item.path || ''),
    icon: item.icon || null,
    keepAllVersions: Boolean(item.keepAllVersions),
    installMode: typeof item.installMode === 'string' ? item.installMode : 'interactive',
    silentArgs: typeof item.silentArgs === 'string' ? item.silentArgs : '',
    innoInfFile: typeof item.innoInfFile === 'string' ? item.innoInfFile : '',
  };
}

export const archiveProvider = {
  id: 'archive',
  name: 'Archiv',
  category: 'archive',
  description: 'Lokales Software-Archiv mit eigenen Setup-Dateien und Metadaten',
  requiresAdminForBootstrap: false,
  canInstallManager: false,
  canUninstallManager: false,
  isSystemComponent: false,
  capabilities: {
    search: true,
    listInstalled: true,
    listUpgrades: true,
    show: true,
    install: true,
    uninstall: false,
    supportsArchiveDownload: false,
  },

  async checkAvailability(): Promise<ProviderAvailability & { count: number }> {
    const cfg = getConfig();
    if (!hasConfiguredArchive(cfg)) {
      return {
        available: false,
        version: null,
        binaryPath: null,
        count: 0,
        error: t('toasts.noArchiveConfigured'),
      };
    }
    const items = loadCatalogWithLiveStatus();
    const anyOnline = Array.isArray(cfg.archiveRootsStatus) && cfg.archiveRootsStatus.some((r) => r.online);
    const available = Boolean(anyOnline || items.length > 0);
    return {
      available,
      version: null,
      binaryPath: cfg.absTargetPath || null,
      count: items.length,
      error: available ? null : 'Kein konfigurierter Archiv-Ordner ist derzeit erreichbar.',
    };
  },

  async isAvailable(): Promise<ProviderAvailability & { count: number }> {
    return archiveProvider.checkAvailability();
  },

  async installManager(): Promise<ProviderActionResult> {
    return { success: false, error: 'Das lokale Archiv ist fest in die App integriert.' };
  },

  async uninstallManager(): Promise<ProviderActionResult> {
    return { success: false, error: 'Das lokale Archiv ist fest in die App integriert.' };
  },

  async search(query: string, { limit = 50 }: ProviderSearchOptions = {}) {
    const items = loadCatalogWithLiveStatus();
    const q = String(query || '').trim();
    if (!q) {
      return { success: true, results: items.slice(0, limit).map(toArchivePackage) };
    }

    const scored: Array<{ score: number; pkg: ArchivePackageRecord }> = [];
    for (const item of items) {
      const res = scoreCatalogItem(item, q);
      if (res.matched) {
        scored.push({ score: res.score, pkg: toArchivePackage(item) });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    return { success: true, results: scored.slice(0, limit).map((entry) => entry.pkg) };
  },

  async listInstalled(): Promise<ProviderListInstalledResponse> {
    const items = loadCatalogWithLiveStatus();
    const installed = items.filter((item) => item.isInstalled || item.installedVersion).map(toArchivePackage);
    return { success: true, packages: installed };
  },

  async listUpgrades(): Promise<ProviderListUpgradesResponse> {
    const items = loadCatalogWithLiveStatus();
    const upgrades: ProviderUpgradeEntry[] = [];

    for (const item of items) {
      const setupFile = getPrimarySetupFile(item);
      const archiveVersion = setupFile ? extractVersion(path.basename(setupFile)) : null;
      const availableVersion = item.webVersion || archiveVersion || '';
      const installedVersion = item.installedVersion || '';

      if (installedVersion && availableVersion && compareVersions(availableVersion, installedVersion) > 0) {
        upgrades.push({
          packageManager: 'archive',
          packageId: item.id,
          id: item.id,
          name: item.name,
          installedVersion,
          availableVersion,
          source: 'archive',
        });
      }
    }

    return { success: true, upgrades };
  },

  async show(packageId: string): Promise<ProviderShowResponse> {
    const cleanId = String(packageId || '').trim();
    if (!cleanId) {
      return { success: false, package: null, error: 'Keine Archiv-ID angegeben.' };
    }

    const items = loadCatalogWithLiveStatus();
    const match = items.find(
      (i) =>
        i.id === cleanId ||
        (i.packageId && i.packageId.toLowerCase() === cleanId.toLowerCase()) ||
        (i.wingetId && i.wingetId.toLowerCase() === cleanId.toLowerCase())
    );

    if (!match) {
      return { success: false, package: null, error: `Archiv-Eintrag "${cleanId}" nicht gefunden.` };
    }

    const updatedAt = typeof match.updatedAt === 'number' ? match.updatedAt : undefined;
    return {
      success: true,
      package: toArchivePackage(match),
      fromCache: true,
      isStale: false,
      updatedAt,
    };
  },

  async install(
    packageId: string,
    {
      filePath = '',
      allowSilent = false,
      silent,
      signal = null,
      confirmFinishedSignal = null,
      onProgress = null,
      useJob = true,
    }: ProviderInstallOptions = {}
  ): Promise<ProviderActionResult> {
    const items = loadCatalogWithLiveStatus();
    const item = items.find((i) => i.id === packageId);
    if (!item) {
      return { success: false, error: `Archiv-Eintrag "${packageId}" nicht gefunden.` };
    }

    const sourcePath = filePath || getPrimarySetupFile(item);
    if (!sourcePath || !fs.existsSync(sourcePath)) {
      return { success: false, error: 'Keine ausführbare Setup-Datei im Archiv vorhanden.' };
    }

    const targetVersion = extractVersion(path.basename(sourcePath)) || item.webVersion || null;
    const forceSilent = silent === true;
    return executeAndVerifyInstaller({
      itemId: item.id,
      itemName: item.name,
      sourcePath,
      targetVersion,
      useJob,
      signal,
      confirmFinishedSignal,
      onProgress,
      allowSilent: Boolean(allowSilent || forceSilent),
      silent: forceSilent ? true : null,
    });
  },
} satisfies PackageProvider;
