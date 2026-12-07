import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import { detectInstallKind, normalizeArch, resolveDataDir } from '../shared/app-update-logic.ts';
import {
  type BackgroundSettings,
  DEFAULT_BACKGROUND_SETTINGS,
  normalizeBackgroundSettings,
} from '../shared/background-update-logic.ts';
import { normalizeConfiguredLanguage } from '../shared/i18n.ts';
import {
  DEFAULT_AUTO_EXTENSIONS,
  getArchiveRootLabel,
  isNormalizedPathInsideDir,
  normalizeArchivePaths,
  resolvePrimaryReachableRoot,
} from '../shared/multi-archive-logic.ts';
import {
  DEFAULT_ENABLED_PROVIDERS,
  DEFAULT_MULTI_PROVIDER_STRATEGY,
  DEFAULT_PROVIDER_PRIORITY,
  DEFAULT_PROVIDER_SETTINGS,
  DEFAULT_STRICT_ORIGIN_LOCK,
  type MultiProviderStrategy,
  normalizeEnabledProviders,
  normalizeMultiProviderStrategy,
  normalizeProviderPriority,
  normalizeProviderSettings,
  normalizeStrictOriginLock,
  type ProviderSettings,
} from '../shared/provider-lifecycle-logic.ts';
import { resolveDefaultScannerScriptPath } from '../shared/scanner-path-logic.ts';
import { SCHEMA_VERSIONS, validateConfigJson, validateStateJson } from '../shared/schema-validator.ts';
import {
  type CatalogViewMode,
  DEFAULT_CATALOG_VIEW_MODE,
  DEFAULT_SORT_MODES,
  type DefaultSortModes,
  normalizeCatalogViewMode,
  normalizeDefaultSortModes,
  normalizeStartTab,
} from '../shared/unified-packages.ts';
import {
  buildVerifiedPrefixRecord,
  buildVerifiedVersionKeys,
  sanitizeVerifiedUpdateVersions,
  type VerifiedUpdateVersionEntry,
  type VerifiedUpdateVersionMap,
  type VerifiedVersionKeyInput,
} from '../shared/version-refinement-logic.ts';
import { readJsonWithBackupSync, writeJsonAtomicAsync, writeJsonAtomicSync } from './safe-json-store.ts';

type InstallKind = ReturnType<typeof detectInstallKind>['installKind'];
type AppArch = ReturnType<typeof normalizeArch>;

type ArchiveSaveMode = 'ask' | 'auto-id' | 'none';

export interface InstallInfo {
  installKind: InstallKind;
  isAllUsersInstall: boolean;
  arch: AppArch;
  isPackaged: boolean;
  platform: string;
}

export type ArchiveRootStatus = {
  rawPath: string;
  absPath: string;
  index: number;
  label: string;
  online: boolean;
};

interface LastKnownAppUpdate {
  latestVersion: string;
  releaseUrl: string;
  updateAssetUrl: string | null;
  updateAssetName?: string | null;
  updateAssetSize?: number | null;
  expectedSha256?: string | null;
  checksumAssetUrl?: string | null;
  installKind: InstallKind;
  isPortable: boolean;
  checkedAt: number;
}

export interface ResolvedAppConfig extends BackgroundSettings {
  appFolder: string;
  dataDir: string;
  statePath: string;
  absTargetPath: string;
  primaryAbsTargetPath: string;
  absArchivePaths: string[];
  archiveRootsStatus: ArchiveRootStatus[];
  absJsonPath: string;
  absScriptPath: string;
  schemaVersion?: number;
  archivePaths: string[];
  targetPath: string;
  jsonPath: string;
  customScriptPath: string;
  scanNested: boolean;
  nestedDepth: number;
  visibleHiddenCats: string[];
  updateInterval: number;
  autoExtensions: string[];
  newBadgeDays: number;
  versionCompareDepth: number;
  showDevTab: boolean;
  startTab: string;
  catalogViewMode: CatalogViewMode;
  defaultSortModes: DefaultSortModes;
  autoSaveDownloads: boolean;
  askSaveDialog: boolean;
  filenamePattern: string;
  keepOriginalNameIfVersioned: boolean;
  archiveSaveMode: ArchiveSaveMode;
  autoEnrichArchiveMeta: boolean;
  enabledProviders: string[];
  providerPriority: string[];
  multiProviderStrategy: MultiProviderStrategy;
  strictOriginLock: boolean;
  providerSettings: ProviderSettings & Record<string, unknown>;
  autoRequestAdminForBatch: boolean;
  authFilePath: string;
  language: string;
  theme?: string;
  silentInstall?: boolean;
  lastUpdateCheck: number;
  favorites: string[];
  installedVersions: Record<string, string>;
  verifiedUpdateVersions: VerifiedUpdateVersionMap;
  notifiedUpdateVersions: Record<string, string>;
  scanOnStartup: boolean;
  lastKnownAppUpdate: LastKnownAppUpdate | null;
  [key: string]: unknown;
}

const CONFIG_MEMORY_CACHE_TTL_MS = 1000;
const ARCHIVE_REACHABLE_CACHE_TTL_MS = 5000;
const MAX_ARCHIVE_REACHABLE_CACHE_ENTRIES = 100;

interface CachedJsonFile {
  path: string;
  data: Record<string, unknown>;
  fetchedAt: number;
}

let cachedConfigFile: CachedJsonFile | null = null;
let cachedStateFile: CachedJsonFile | null = null;
const archiveReachableCache = new Map<string, { reachable: boolean; checkedAt: number }>();

const STATE_KEYS = new Set<string>([
  'lastUpdateCheck',
  'favorites',
  'installedVersions',
  'verifiedUpdateVersions',
  'notifiedUpdateVersions',
  'scanOnStartup',
  'lastKnownAppUpdate',
]);

const DATA_BACKUP_DIRNAME = 'data-backup';
const DATA_BACKUP_FILES = ['config.json', 'bundles.json', 'ignored-updates.json', 'admin-policy.json', 'catalog.json'];

const DEFAULT_CONFIG = {
  archivePaths: [] as string[],
  targetPath: '',
  jsonPath: 'catalog.json',
  customScriptPath: '', // Leer = eingebauter Scanner unter src/scanner/scanner.ts bzw. resources/scanner.mjs
  scanNested: false,
  nestedDepth: 1,
  visibleHiddenCats: [] as string[],
  updateInterval: 24,
  autoExtensions: [...DEFAULT_AUTO_EXTENSIONS],
  newBadgeDays: 14,
  versionCompareDepth: 3,
  showDevTab: true,
  startTab: 'updates',
  catalogViewMode: DEFAULT_CATALOG_VIEW_MODE,
  defaultSortModes: { ...DEFAULT_SORT_MODES },
  // Komfortable Download- & Benennungs-Defaults
  autoSaveDownloads: true, // Direkt im Software-Ordner speichern ohne Dialog
  askSaveDialog: false, // Optional immer "Speichern unter" oeffnen
  filenamePattern: '{Name}_v{Version}{Arch}{Ext}',
  keepOriginalNameIfVersioned: true,
  // Paketquellen & Archiv-Verknuepfung
  archiveSaveMode: 'ask' as ArchiveSaveMode,
  autoEnrichArchiveMeta: true,
  enabledProviders: [...DEFAULT_ENABLED_PROVIDERS],
  providerPriority: [...DEFAULT_PROVIDER_PRIORITY.filter((id) => DEFAULT_ENABLED_PROVIDERS.includes(id))],
  multiProviderStrategy: DEFAULT_MULTI_PROVIDER_STRATEGY,
  strictOriginLock: DEFAULT_STRICT_ORIGIN_LOCK,
  providerSettings: { ...DEFAULT_PROVIDER_SETTINGS },
  // Sitzungsbasierter Admin-Ausfuehrungsmodus & Policy-Datei
  autoRequestAdminForBatch: false,
  authFilePath: '',
  language: 'en',
  ...DEFAULT_BACKGROUND_SETTINGS,
};

const DEFAULT_STATE = {
  lastUpdateCheck: 0,
  favorites: [] as string[],
  installedVersions: {} as Record<string, string>,
  verifiedUpdateVersions: {} as VerifiedUpdateVersionMap,
  notifiedUpdateVersions: {} as Record<string, string>,
  scanOnStartup: true,
  lastKnownAppUpdate: null as LastKnownAppUpdate | null,
};

let migrationChecked = false;
let userStateMigrationChecked = false;
let dataBackupChecked = false;
let cachedInstallInfo: InstallInfo | null = null;
let cachedDataDir: string | null = null;
let cachedUserDataDir: string | null = null;
let cachedIconCacheDir: string | null = null;

/**
 * Echte Schreibprobe auf Verzeichnisebene (fs.accessSync W_OK ignoriert unter Windows oft NTFS-ACLs).
 */
function canWriteDirectory(dirPath: string): boolean {
  if (!dirPath) return false;
  const probeFile = path.join(dirPath, `.sk-write-test-${process.pid}-${Date.now()}`);
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
    fs.writeFileSync(probeFile, '', 'utf-8');
    fs.unlinkSync(probeFile);
    return true;
  } catch {
    try {
      if (fs.existsSync(probeFile)) fs.unlinkSync(probeFile);
    } catch {
      // Ignorieren
    }
    return false;
  }
}

function getRealAppDataPath(): string {
  try {
    const appData = app.getPath('appData');
    const appPath = app.getAppPath();
    // In isolierten Unit-Test-Mocks liefert app.getPath('appData') oft appDir zurueck -> dann nicht das echte OS-Profil nutzen
    if (appData && (!appPath || path.resolve(appData) !== path.resolve(appPath))) {
      return appData;
    }
  } catch {
    // Ignorieren
  }
  return '';
}

export function getInstallInfo(): InstallInfo {
  if (cachedInstallInfo) return cachedInstallInfo;
  const detected = detectInstallKind({
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    env: process.env,
    platform: process.platform,
    existsSync: fs.existsSync,
    readdirSync: fs.readdirSync,
  });
  cachedInstallInfo = {
    installKind: detected.installKind,
    isAllUsersInstall: detected.isAllUsersInstall,
    arch: normalizeArch(process.arch),
    isPackaged: app.isPackaged,
    platform: process.platform,
  };
  return cachedInstallInfo;
}

export function getAppFolder(): string {
  if (app.isPackaged) {
    return process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);
  }
  return app.getAppPath();
}

export function getDataFolder(): string {
  if (cachedDataDir) {
    if (!fs.existsSync(cachedDataDir)) {
      try {
        fs.mkdirSync(cachedDataDir, { recursive: true });
      } catch {
        // Ignorieren falls Verzeichnis zwischenzeitlich gesperrt ist
      }
    }
    return cachedDataDir;
  }

  const installInfo = getInstallInfo();
  const resolved = resolveDataDir({
    installKind: installInfo.installKind,
    isAllUsersInstall: installInfo.isAllUsersInstall,
    appFolder: getAppFolder(),
    appDataPath: app.getPath('appData'),
    programDataPath: process.env.ProgramData || '',
    platform: process.platform,
    isWritableDir: canWriteDirectory,
  });

  if (!fs.existsSync(resolved.dataDir)) {
    try {
      fs.mkdirSync(resolved.dataDir, { recursive: true });
    } catch (e: unknown) {
      console.error('Konnte data-Ordner nicht erstellen:', resolved.dataDir, e);
    }
  }
  cachedDataDir = resolved.dataDir;
  return cachedDataDir;
}

/**
 * Liefert den persistenten nutzer-/PC-spezifischen Datenordner (`%APPDATA%\SoftwareKatalog`),
 * geteilt ueber alle 4 Startvarianten (Dev, Portabel, ZIP, Setup).
 */
export function getUserDataFolder(): string {
  if (cachedUserDataDir) {
    if (!fs.existsSync(cachedUserDataDir)) {
      try {
        fs.mkdirSync(cachedUserDataDir, { recursive: true });
      } catch {
        // Ignorieren
      }
    }
    return cachedUserDataDir;
  }

  const realAppData = getRealAppDataPath();
  const candidates = [realAppData ? path.join(realAppData, 'SoftwareKatalog') : '', app.getPath('userData')].filter(
    Boolean
  );

  for (const candidate of candidates) {
    if (canWriteDirectory(candidate)) {
      cachedUserDataDir = candidate;
      return candidate;
    }
  }

  const fallback = app.getPath('userData');
  if (!fs.existsSync(fallback)) {
    fs.mkdirSync(fallback, { recursive: true });
  }
  cachedUserDataDir = fallback;
  return fallback;
}

/**
 * Kopiert Dateien aus einem Verzeichnis (inkl. locales/-Unterordner) sicher in ein Zielverzeichnis.
 */
function copyDirectorySafe(srcDir: string, destDir: string, { overwrite = true }: { overwrite?: boolean } = {}): void {
  if (!fs.existsSync(srcDir)) return;
  try {
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (entry.name.endsWith('.tmp') || entry.name.startsWith('.sk-write-test-')) continue;
      const srcPath = path.join(srcDir, entry.name);
      const destPath = path.join(destDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'icon-cache') continue;
        copyDirectorySafe(srcPath, destPath, { overwrite });
      } else if (entry.isFile()) {
        if (!overwrite && fs.existsSync(destPath)) continue;
        try {
          fs.copyFileSync(srcPath, destPath);
        } catch {
          // Einzelne gesperrte Datei nicht fatal machen
        }
      }
    }
  } catch {
    // Backup-/Restore-Fehler duerfen Start/Speichern nicht blockieren
  }
}

function getUserDataBackupFolder(): string {
  return path.join(getUserDataFolder(), DATA_BACKUP_DIRNAME);
}

function shouldUseInstalledDataBackup(dataDir: string): boolean {
  if (getInstallInfo().installKind !== 'installed') return false;
  const backupDir = getUserDataBackupFolder();
  return path.resolve(dataDir) !== path.resolve(backupDir);
}

async function copyDirectorySafeAsync(
  srcDir: string,
  destDir: string,
  { overwrite = true }: { overwrite?: boolean } = {}
): Promise<void> {
  try {
    await fsp.access(srcDir);
  } catch {
    return;
  }
  try {
    await fsp.mkdir(destDir, { recursive: true });
    const entries = await fsp.readdir(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.endsWith('.tmp') || entry.name.startsWith('.sk-write-test-')) continue;
      const srcPath = path.join(srcDir, entry.name);
      const destPath = path.join(destDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'icon-cache') continue;
        await copyDirectorySafeAsync(srcPath, destPath, { overwrite });
      } else if (entry.isFile()) {
        if (!overwrite) {
          try {
            await fsp.access(destPath);
            continue;
          } catch {
            // Zieldatei existiert nicht -> kopieren
          }
        }
        try {
          await fsp.copyFile(srcPath, destPath);
        } catch {
          // Einzelne gesperrte Datei nicht fatal machen
        }
      }
    }
  } catch {
    // Backup-Fehler nicht fatal
  }
}

/**
 * Spiegelt Einstellungen und zentrale data/-Dateien der installierten App automatisch
 * in %APPDATA%\SoftwareKatalog\data-backup, damit eine Neuinstallation sie wiederherstellen kann.
 */
function syncInstalledDataBackup(dataDir: string, { configJson = null }: { configJson?: string | null } = {}): void {
  if (!shouldUseInstalledDataBackup(dataDir)) return;
  const backupDir = getUserDataBackupFolder();
  void (async () => {
    try {
      await fsp.mkdir(backupDir, { recursive: true });
      if (typeof configJson === 'string') {
        await fsp.writeFile(path.join(backupDir, 'config.json'), configJson, 'utf-8');
      }
      for (const fileName of DATA_BACKUP_FILES) {
        if (fileName === 'config.json' && typeof configJson === 'string') continue;
        const srcPath = path.join(dataDir, fileName);
        try {
          await fsp.access(srcPath);
          await fsp.copyFile(srcPath, path.join(backupDir, fileName));
        } catch {
          // Ignorieren
        }
      }
      await copyDirectorySafeAsync(path.join(dataDir, 'locales'), path.join(backupDir, 'locales'), {
        overwrite: true,
      });
    } catch {
      // Backup-Fehler nicht fatal machen
    }
  })();
}

/**
 * Stellt bei einer Neuinstallation (data/config.json fehlt noch, aber %APPDATA%\SoftwareKatalog\data-backup existiert)
 * die gesicherten Einstellungen automatisch wieder her; ansonsten wird das Backup initial synchronisiert.
 */
function ensureInstalledDataBackupSyncedOrRestored(dataDir: string): void {
  if (dataBackupChecked) return;
  dataBackupChecked = true;
  if (!shouldUseInstalledDataBackup(dataDir)) return;

  const configPath = path.join(dataDir, 'config.json');
  const backupDir = getUserDataBackupFolder();
  const backupConfigPath = path.join(backupDir, 'config.json');

  if (!fs.existsSync(configPath) && fs.existsSync(backupConfigPath)) {
    copyDirectorySafe(backupDir, dataDir, { overwrite: false });
  } else if (fs.existsSync(configPath)) {
    syncInstalledDataBackup(dataDir);
  }
}

/**
 * Migriert eine einzelne Datei einmalig aus einem Legacy-Ordner in den persistenten User-Ordner,
 * falls sie im Ziel noch nicht existiert.
 */
export function migrateUserFileFromLegacy(fileName: string, legacyDirs: readonly string[] = []): void {
  const userDir = getUserDataFolder();
  const targetPath = path.join(userDir, fileName);
  if (fs.existsSync(targetPath)) return;

  const resolvedUserDir = path.resolve(userDir);
  for (const legacyDir of legacyDirs) {
    if (!legacyDir || path.resolve(legacyDir) === resolvedUserDir) continue;
    const oldPath = path.join(legacyDir, fileName);
    if (!fs.existsSync(oldPath)) continue;
    try {
      fs.copyFileSync(oldPath, targetPath);
      return;
    } catch (e: unknown) {
      console.warn(`Konnte ${fileName} nicht nach ${userDir} migrieren:`, e);
    }
  }
}

/**
 * Prueft ob ein Verzeichnis auf dem System erreichbar/vorhanden ist.
 */
function isArchiveRootReachable(absPath: string, { useCache = false }: { useCache?: boolean } = {}): boolean {
  if (!absPath) return false;
  const key = path.resolve(absPath).toLowerCase();
  const now = Date.now();
  if (useCache) {
    const cached = archiveReachableCache.get(key);
    if (cached && now - cached.checkedAt < ARCHIVE_REACHABLE_CACHE_TTL_MS) {
      return cached.reachable;
    }
  }
  let reachable = false;
  try {
    reachable = fs.existsSync(absPath) && fs.statSync(absPath).isDirectory();
  } catch {
    reachable = false;
  }
  if (archiveReachableCache.size >= MAX_ARCHIVE_REACHABLE_CACHE_ENTRIES) {
    const oldestKey = archiveReachableCache.keys().next().value;
    if (oldestKey) archiveReachableCache.delete(oldestKey);
  }
  archiveReachableCache.set(key, { reachable, checkedAt: now });
  return reachable;
}

/**
 * Leert temporaere In-Memory-Caches beim Wechsel in den Tray-Hibernate-Leerlauf.
 */
export function trimConfigCaches(): void {
  archiveReachableCache.clear();
}

/**
 * Ermittelt Live-Status (absoluter Pfad, Label, Online) zu einem rohen Archiv-Pfad.
 */
export function inspectArchiveRootPath(
  rawPath: string,
  index = 0,
  { useCache = false }: { useCache?: boolean } = {}
): ArchiveRootStatus {
  const appFolder = getAppFolder();
  const cleanRaw = String(rawPath || '').trim();
  const absPath = cleanRaw
    ? path.isAbsolute(cleanRaw)
      ? path.normalize(cleanRaw)
      : path.resolve(appFolder, cleanRaw)
    : '';
  return {
    rawPath: cleanRaw,
    absPath,
    index,
    label: getArchiveRootLabel(cleanRaw, index),
    online: isArchiveRootReachable(absPath, { useCache }),
  };
}

/**
 * Einmalige Migration: Verschiebt alte config.json / catalog.json aus dem
 * Hauptordner sauber nach data/, damit bestehende Archiv-Setups weiterlaufen.
 */
function migrateLegacyFiles(appFolder: string, dataDir: string): void {
  if (migrationChecked) return;
  migrationChecked = true;

  for (const fileName of ['config.json', 'catalog.json']) {
    const oldPath = path.join(appFolder, fileName);
    const newPath = path.join(dataDir, fileName);
    if (fs.existsSync(oldPath) && !fs.existsSync(newPath)) {
      try {
        fs.renameSync(oldPath, newPath);
      } catch (e: unknown) {
        console.warn(`Konnte ${fileName} nicht nach data/ migrieren:`, e);
      }
    }
  }
}

function ensureUserStateMigrated(): void {
  if (userStateMigrationChecked) return;
  userStateMigrationChecked = true;
  migrateUserFileFromLegacy('state.json', [app.getPath('userData')]);
}

function getDefaultScannerPath(appFolder: string): string {
  return resolveDefaultScannerScriptPath({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath || '',
    appFolder,
    pathApi: path,
  });
}

function asStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(value)) {
    if (typeof val === 'string') {
      out[key] = val;
    }
  }
  return out;
}

export function getConfig(): ResolvedAppConfig {
  const appFolder = getAppFolder();
  const dataDir = getDataFolder();
  if (path.resolve(dataDir) === path.resolve(appFolder, 'data')) {
    migrateLegacyFiles(appFolder, dataDir);
  }
  ensureUserStateMigrated();
  ensureInstalledDataBackupSyncedOrRestored(dataDir);

  const configPath = path.join(dataDir, 'config.json');
  const statePath = path.join(getUserDataFolder(), 'state.json');

  const rawConfig: Record<string, unknown> = {};
  const config: Record<string, unknown> = { ...DEFAULT_CONFIG };
  const state: Record<string, unknown> = { ...DEFAULT_STATE };

  const now = Date.now();
  if (
    cachedConfigFile &&
    cachedConfigFile.path === configPath &&
    now - cachedConfigFile.fetchedAt < CONFIG_MEMORY_CACHE_TTL_MS
  ) {
    Object.assign(rawConfig, cachedConfigFile.data);
    Object.assign(config, cachedConfigFile.data);
  } else if (fs.existsSync(configPath) || fs.existsSync(`${configPath}.bak`)) {
    const readRes = readJsonWithBackupSync<Record<string, unknown>>(configPath, {
      fallback: { schemaVersion: SCHEMA_VERSIONS.config, ...DEFAULT_CONFIG },
      validator: (parsed) => validateConfigJson(parsed, DEFAULT_CONFIG),
      onRecover: ({ reason }) => {
        console.warn(`data/config.json aus .bak-Backup wiederhergestellt (${reason})`);
      },
    });
    if (readRes.ok && readRes.data) {
      cachedConfigFile = { path: configPath, data: { ...readRes.data }, fetchedAt: now };
      Object.assign(rawConfig, readRes.data);
      Object.assign(config, readRes.data);
    } else if (readRes.error) {
      console.error('Fehler beim Lesen der data/config.json:', readRes.error);
    }
  } else {
    try {
      const initialConfig: Record<string, unknown> = { schemaVersion: SCHEMA_VERSIONS.config, ...config };
      const serialized = writeJsonAtomicSync(configPath, initialConfig, { createBackup: false });
      cachedConfigFile = { path: configPath, data: { ...initialConfig }, fetchedAt: now };
      syncInstalledDataBackup(dataDir, { configJson: serialized });
    } catch (e: unknown) {
      console.error('Fehler beim Erstellen der data/config.json:', e);
    }
  }

  if (
    cachedStateFile &&
    cachedStateFile.path === statePath &&
    now - cachedStateFile.fetchedAt < CONFIG_MEMORY_CACHE_TTL_MS
  ) {
    Object.assign(state, cachedStateFile.data);
  } else if (fs.existsSync(statePath) || fs.existsSync(`${statePath}.bak`)) {
    const stateRes = readJsonWithBackupSync<Record<string, unknown>>(statePath, {
      fallback: { schemaVersion: SCHEMA_VERSIONS.state, ...DEFAULT_STATE },
      validator: (parsed) => validateStateJson(parsed, DEFAULT_STATE),
      onRecover: ({ reason }) => {
        console.warn(`state.json aus .bak-Backup wiederhergestellt (${reason})`);
      },
    });
    if (stateRes.ok && stateRes.data) {
      cachedStateFile = { path: statePath, data: { ...stateRes.data }, fetchedAt: now };
      Object.assign(state, stateRes.data);
    } else if (stateRes.error) {
      console.error('Fehler beim Lesen der state.json:', stateRes.error);
    }
  }

  // Multi-Root Migration & Prioritaetsnormalisierung (targetPath bleibt Alias auf archivePaths[0]; leer = Betrieb ohne Archiv)
  const hasExplicitArchiveConfig = Object.hasOwn(rawConfig, 'archivePaths') || Object.hasOwn(rawConfig, 'targetPath');
  const archivePaths = normalizeArchivePaths(hasExplicitArchiveConfig ? rawConfig : config);
  const targetPath = archivePaths[0] || '';
  const archiveRootsStatus = archivePaths.map((rawP, idx) => inspectArchiveRootPath(rawP, idx, { useCache: true }));
  const absArchivePaths = archiveRootsStatus.map((r) => r.absPath);
  const primaryAbsTargetPath = absArchivePaths[0] || '';
  const absTargetPath =
    resolvePrimaryReachableRoot(absArchivePaths, (p) => isArchiveRootReachable(p, { useCache: true })) ||
    primaryAbsTargetPath;

  const jsonPathStr = typeof config.jsonPath === 'string' && config.jsonPath ? config.jsonPath : 'catalog.json';
  const absJsonPath = path.isAbsolute(jsonPathStr) ? jsonPathStr : path.resolve(dataDir, jsonPathStr);

  // Eingebauter Scanner, solange kein benutzerdefinierter Pfad gesetzt ist
  const customScriptPath = typeof config.customScriptPath === 'string' ? config.customScriptPath : '';
  const useCustomScript = Boolean(
    customScriptPath && customScriptPath !== 'scanner.mjs' && customScriptPath !== 'scanner.ts'
  );
  const absScriptPath = useCustomScript
    ? path.isAbsolute(customScriptPath)
      ? customScriptPath
      : path.resolve(appFolder, customScriptPath)
    : getDefaultScannerPath(appFolder);

  const rawSaveMode = config.archiveSaveMode;
  const archiveSaveMode: ArchiveSaveMode =
    rawSaveMode === 'ask' || rawSaveMode === 'auto-id' || rawSaveMode === 'none' ? rawSaveMode : 'ask';
  const autoEnrichArchiveMeta = config.autoEnrichArchiveMeta !== false;
  const showDevTab = config.showDevTab !== false;
  const startTab = normalizeStartTab(config.startTab, { showDevTab });
  const catalogViewMode = normalizeCatalogViewMode(config.catalogViewMode);
  const language = normalizeConfiguredLanguage(config.language);
  const defaultSortModes = normalizeDefaultSortModes(config.defaultSortModes);
  const enabledProviders = normalizeEnabledProviders(config.enabledProviders);
  const providerPriority = normalizeProviderPriority(config.providerPriority, enabledProviders);
  const multiProviderStrategy = normalizeMultiProviderStrategy(config.multiProviderStrategy);
  const strictOriginLock = normalizeStrictOriginLock(config.strictOriginLock);
  const providerSettings = normalizeProviderSettings(config.providerSettings) as ProviderSettings &
    Record<string, unknown>;
  const backgroundSettings = normalizeBackgroundSettings(config);
  const scanOnStartup = state.scanOnStartup !== false;
  const notifiedUpdateVersions = asStringRecord(state.notifiedUpdateVersions);
  const installedVersions = asStringRecord(state.installedVersions);
  const verifiedUpdateVersions = sanitizeVerifiedUpdateVersions(state.verifiedUpdateVersions);
  const favorites = Array.isArray(state.favorites)
    ? state.favorites.filter((f): f is string => typeof f === 'string')
    : [];
  const lastUpdateCheck = typeof state.lastUpdateCheck === 'number' ? state.lastUpdateCheck : 0;
  const lastKnownAppUpdate =
    state.lastKnownAppUpdate && typeof state.lastKnownAppUpdate === 'object' && !Array.isArray(state.lastKnownAppUpdate)
      ? (state.lastKnownAppUpdate as LastKnownAppUpdate)
      : null;

  return {
    ...DEFAULT_CONFIG,
    ...config,
    ...state,
    ...backgroundSettings,
    appFolder,
    dataDir,
    statePath,
    absTargetPath,
    primaryAbsTargetPath,
    absArchivePaths,
    archiveRootsStatus,
    absJsonPath,
    absScriptPath,
    jsonPath: jsonPathStr,
    customScriptPath,
    scanOnStartup,
    notifiedUpdateVersions,
    installedVersions,
    verifiedUpdateVersions,
    favorites,
    lastUpdateCheck,
    lastKnownAppUpdate,
    archivePaths,
    targetPath,
    archiveSaveMode,
    autoEnrichArchiveMeta,
    showDevTab,
    startTab,
    catalogViewMode,
    language,
    defaultSortModes,
    enabledProviders,
    providerPriority,
    multiProviderStrategy,
    strictOriginLock,
    providerSettings,
  } as ResolvedAppConfig;
}

interface PreparedConfigPayload {
  dataDir: string;
  configPath: string;
  statePath: string;
  newConfig: Record<string, unknown>;
  newState: Record<string, unknown>;
}

function prepareConfigWritePayload(newSettings: Record<string, unknown> = {}): PreparedConfigPayload {
  const dataDir = getDataFolder();
  const configPath = path.join(dataDir, 'config.json');
  const statePath = path.join(getUserDataFolder(), 'state.json');
  const current = getConfig();
  const merged: Record<string, unknown> = { ...current, ...newSettings };
  Object.assign(merged, normalizeBackgroundSettings(merged));
  merged.language = normalizeConfiguredLanguage(merged.language);
  const showDevTab = merged.showDevTab !== false;
  merged.showDevTab = showDevTab;
  merged.startTab = normalizeStartTab(merged.startTab, { showDevTab });
  merged.catalogViewMode = normalizeCatalogViewMode(merged.catalogViewMode);
  merged.defaultSortModes = normalizeDefaultSortModes(merged.defaultSortModes);
  merged.scanOnStartup = merged.scanOnStartup !== false;
  merged.autoEnrichArchiveMeta = merged.autoEnrichArchiveMeta !== false;

  const enabledProviders =
    newSettings?.enabledProviders !== undefined
      ? normalizeEnabledProviders(newSettings.enabledProviders)
      : normalizeEnabledProviders(merged.enabledProviders);
  merged.enabledProviders = enabledProviders;

  merged.providerPriority = normalizeProviderPriority(
    newSettings?.providerPriority !== undefined ? newSettings.providerPriority : merged.providerPriority,
    enabledProviders
  );
  merged.multiProviderStrategy = normalizeMultiProviderStrategy(
    newSettings?.multiProviderStrategy !== undefined ? newSettings.multiProviderStrategy : merged.multiProviderStrategy
  );
  merged.strictOriginLock = normalizeStrictOriginLock(
    newSettings?.strictOriginLock !== undefined ? newSettings.strictOriginLock : merged.strictOriginLock
  );

  if (
    newSettings?.providerSettings &&
    typeof newSettings.providerSettings === 'object' &&
    !Array.isArray(newSettings.providerSettings)
  ) {
    merged.providerSettings = normalizeProviderSettings({
      ...current.providerSettings,
      ...(newSettings.providerSettings as Record<string, unknown>),
    });
  } else {
    merged.providerSettings = normalizeProviderSettings(merged.providerSettings);
  }

  // Synchronisiere archivePaths und legacy Alias targetPath (leer erlaubt = Betrieb ohne Archiv)
  if (Array.isArray(newSettings?.archivePaths)) {
    const normalized = normalizeArchivePaths({ archivePaths: newSettings.archivePaths });
    merged.archivePaths = normalized;
    merged.targetPath = normalized[0] || '';
  } else if (typeof newSettings?.targetPath === 'string') {
    const cleanTarget = newSettings.targetPath.trim();
    if (cleanTarget) {
      const rest = Array.isArray(current.archivePaths) ? current.archivePaths.slice(1) : [];
      const normalized = normalizeArchivePaths({ archivePaths: [cleanTarget, ...rest] });
      merged.archivePaths = normalized;
      merged.targetPath = normalized[0] || '';
    } else {
      merged.archivePaths = [];
      merged.targetPath = '';
    }
  } else {
    const normalized = normalizeArchivePaths(merged);
    merged.archivePaths = normalized;
    merged.targetPath = normalized[0] || '';
  }

  const ignoreKeys = new Set([
    'appFolder',
    'dataDir',
    'statePath',
    'absTargetPath',
    'primaryAbsTargetPath',
    'absArchivePaths',
    'archiveRootsStatus',
    'absJsonPath',
    'absScriptPath',
    'scriptPath', // Altlast aus alter config.json nicht mehr mitschleppen
  ]);
  const newState: Record<string, unknown> = { schemaVersion: SCHEMA_VERSIONS.state };
  const newConfig: Record<string, unknown> = { schemaVersion: SCHEMA_VERSIONS.config };

  for (const [key, value] of Object.entries(merged)) {
    if (ignoreKeys.has(key) || key === 'schemaVersion') continue;
    if (STATE_KEYS.has(key)) {
      newState[key] = value;
    } else {
      newConfig[key] = value;
    }
  }

  return { dataDir, configPath, statePath, newConfig, newState };
}

export function saveConfig(newSettings: Record<string, unknown>): void {
  const { dataDir, configPath, statePath, newConfig, newState } = prepareConfigWritePayload(newSettings);
  const now = Date.now();
  const serializedConfig = writeJsonAtomicSync(configPath, newConfig);
  writeJsonAtomicSync(statePath, newState);
  cachedConfigFile = { path: configPath, data: { ...newConfig }, fetchedAt: now };
  cachedStateFile = { path: statePath, data: { ...newState }, fetchedAt: now };
  if (newSettings?.archivePaths !== undefined || newSettings?.targetPath !== undefined) {
    archiveReachableCache.clear();
  }
  syncInstalledDataBackup(dataDir, { configJson: serializedConfig });
}

/**
 * Nicht-blockierende asynchrone Variante von `saveConfig` fuer Scans, Hintergrund-Jobs und IPC-Handler.
 */
export async function saveConfigAsync(newSettings: Record<string, unknown>): Promise<void> {
  const { dataDir, configPath, statePath, newConfig, newState } = prepareConfigWritePayload(newSettings);
  const now = Date.now();
  // In-Memory-Cache sofort aktualisieren, damit parallele Leser den neuen Stand sehen
  cachedConfigFile = { path: configPath, data: { ...newConfig }, fetchedAt: now };
  cachedStateFile = { path: statePath, data: { ...newState }, fetchedAt: now };
  if (newSettings?.archivePaths !== undefined || newSettings?.targetPath !== undefined) {
    archiveReachableCache.clear();
  }
  const [serializedConfig] = await Promise.all([
    writeJsonAtomicAsync(configPath, newConfig),
    writeJsonAtomicAsync(statePath, newState),
  ]);
  syncInstalledDataBackup(dataDir, { configJson: serializedConfig });
}

function isPathInsideBase(targetPath: string, baseDir: string): boolean {
  if (!targetPath || !baseDir) return false;
  return isNormalizedPathInsideDir(path.resolve(targetPath), path.resolve(baseDir), {
    platform: process.platform,
  });
}

function isInsideAnyArchiveDir(targetPath: string): boolean {
  if (!targetPath) return false;
  const { absArchivePaths } = getConfig();
  const resolved = path.resolve(targetPath);
  return absArchivePaths.some((rootDir) => isPathInsideBase(resolved, rootDir));
}

export function isInsideTargetDir(targetPath: string): boolean {
  return isInsideAnyArchiveDir(targetPath);
}

/**
 * Liefert ein dauerhaft persistentes, lokales Icon-Cache-Verzeichnis auf der PC-Festplatte
 * (`%LOCALAPPDATA%\SoftwareKatalog\icon-cache`, Fallback `%APPDATA%\SoftwareKatalog\icon-cache`).
 */
export function getIconCacheDir(): string {
  if (cachedIconCacheDir) {
    if (!fs.existsSync(cachedIconCacheDir)) {
      try {
        fs.mkdirSync(cachedIconCacheDir, { recursive: true });
      } catch {
        // Ignorieren
      }
    }
    return cachedIconCacheDir;
  }

  const realAppData = getRealAppDataPath();
  const localAppData = realAppData && process.env.LOCALAPPDATA ? process.env.LOCALAPPDATA : '';

  const candidates = [
    localAppData ? path.join(localAppData, 'SoftwareKatalog', 'icon-cache') : '',
    realAppData ? path.join(realAppData, 'SoftwareKatalog', 'icon-cache') : '',
    path.join(app.getPath('userData'), 'icon-cache'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (canWriteDirectory(candidate)) {
      cachedIconCacheDir = candidate;
      return candidate;
    }
  }

  const fallback = path.join(app.getPath('userData'), 'icon-cache');
  if (!fs.existsSync(fallback)) {
    fs.mkdirSync(fallback, { recursive: true });
  }
  cachedIconCacheDir = fallback;
  return fallback;
}

export function isInsideIconCacheDir(filePath: string): boolean {
  if (!filePath) return false;
  if (isPathInsideBase(filePath, getIconCacheDir())) return true;
  if (isPathInsideBase(filePath, path.join(getDataFolder(), 'icon-cache'))) return true;
  const legacyDir = path.join(app.getPath('userData'), 'icon-cache');
  return isPathInsideBase(filePath, legacyDir);
}

/**
 * Liefert das App-Verzeichnis fuer benutzerdefinierte DEV-Projekt-Icons.
 */
function getDevProjectIconsDir(): string {
  return path.join(getUserDataFolder(), 'dev-project-icons');
}

export function isInsideDevProjectIconsDir(filePath: string): boolean {
  if (!filePath) return false;
  if (isPathInsideBase(filePath, getDevProjectIconsDir())) return true;
  return isPathInsideBase(filePath, path.join(getDataFolder(), 'dev-project-icons'));
}

/**
 * Speichert nach einem erfolgreichen Update (Archiv-Setup, Winget/Provider, Queue oder Batch)
 * atomar die verifizierte Zielversion unter allen stabilen Alias-Keys in `state.json`
 * und synchronisiert bei bekanntem Archiv-Eintrag direkt `installedVersions[archiveItemId]`.
 */
export async function persistVerifiedUpdateVersionAsync({
  reportedVersion = null,
  targetVersion,
  previousVersion = null,
  keyInput,
  archiveItemId = null,
}: {
  reportedVersion?: string | null;
  targetVersion: string | null | undefined;
  previousVersion?: string | null;
  keyInput: VerifiedVersionKeyInput;
  archiveItemId?: string | null;
}): Promise<VerifiedUpdateVersionEntry | null> {
  const record = buildVerifiedPrefixRecord({
    reportedVersion,
    targetVersion,
    previousVersion,
  });
  if (!record) return null;

  const keys = buildVerifiedVersionKeys({
    ...keyInput,
    archiveItemId: archiveItemId || keyInput.archiveItemId || null,
  });
  if (keys.length === 0) return null;

  const cfg = getConfig();
  const nextVerified: VerifiedUpdateVersionMap = { ...(cfg.verifiedUpdateVersions || {}) };
  for (const key of keys) {
    nextVerified[key] = record;
  }

  const patch: Record<string, unknown> = { verifiedUpdateVersions: nextVerified };
  const resolvedArchiveId = String(archiveItemId || keyInput.archiveItemId || '').trim();
  if (resolvedArchiveId) {
    const nextInstalledVersions: Record<string, string> = { ...(cfg.installedVersions || {}) };
    nextInstalledVersions[resolvedArchiveId] = record.verifiedVersion;
    patch.installedVersions = nextInstalledVersions;
  }

  await saveConfigAsync(patch);
  return record;
}
