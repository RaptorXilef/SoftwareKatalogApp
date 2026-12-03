import {
  type AutostartMode,
  type AutoUpdateEntry,
  type AutoUpdateListType,
  type BackgroundSettings,
  normalizeBackgroundSettings,
} from './background-update-logic.ts';
import { normalizeConfiguredLanguage } from './i18n.ts';
import { normalizeArchivePaths } from './multi-archive-logic.ts';
import {
  type MultiProviderStrategy,
  normalizeEnabledProviders,
  normalizeMultiProviderStrategy,
  normalizeProviderId,
  normalizeProviderPriority,
  normalizeProviderSettings,
  normalizeStrictOriginLock,
  type ProviderSettings,
} from './provider-lifecycle-logic.ts';
import {
  type CatalogViewMode,
  type DefaultSortModes,
  normalizeCatalogViewMode,
  normalizeDefaultSortModes,
  normalizeStartTab,
  type StartTab,
} from './unified-packages.ts';

export type SettingsTabId = 'general' | 'updates' | 'archive' | 'providers' | 'security' | 'policies' | 'maintenance';
type ArchiveSaveMode = 'ask' | 'auto-id' | 'none';

export interface SettingsTabDescriptor {
  readonly id: SettingsTabId;
  readonly label: string;
  readonly icon: string;
  readonly labelKey: string;
  readonly descKey: string;
}

export interface RawSettingsInput {
  language?: unknown;
  showDevTab?: unknown;
  startTab?: unknown;
  catalogViewMode?: unknown;
  defaultSortModes?: unknown;
  newBadgeDays?: unknown;
  versionCompareDepth?: unknown;
  visibleHiddenCats?: unknown;
  archivePaths?: unknown;
  targetPath?: unknown;
  autoExtensions?: unknown;
  nestedDepth?: unknown;
  scanNested?: unknown;
  autoSaveDownloads?: unknown;
  askSaveDialog?: unknown;
  keepOriginalNameIfVersioned?: unknown;
  filenamePattern?: unknown;
  archiveSaveMode?: unknown;
  autoEnrichArchiveMeta?: unknown;
  enabledProviders?: unknown;
  providerPriority?: unknown;
  multiProviderStrategy?: unknown;
  strictOriginLock?: unknown;
  providerSettings?: unknown;
  vcpkgRoot?: unknown;
  updateInterval?: unknown;
  scanOnStartup?: unknown;
  autoRequestAdminForBatch?: unknown;
  minimizeToTrayOnClose?: unknown;
  autostartEnabled?: unknown;
  autostartMode?: unknown;
  backgroundCheckEnabled?: unknown;
  backgroundCheckIntervalMinutes?: unknown;
  notifyOnUpdates?: unknown;
  autoUpdateEnabled?: unknown;
  autoUpdateListType?: unknown;
  autoUpdateEntries?: unknown;
}

export interface SettingsDraft extends BackgroundSettings {
  language: string;
  showDevTab: boolean;
  startTab: StartTab;
  catalogViewMode: CatalogViewMode;
  defaultSortModes: DefaultSortModes;
  newBadgeDays: number;
  versionCompareDepth: number;
  visibleHiddenCats: string[];
  archivePaths: string[];
  autoExtensions: string[];
  nestedDepth: number;
  scanNested: boolean;
  autoSaveDownloads: boolean;
  keepOriginalNameIfVersioned: boolean;
  filenamePattern: string;
  archiveSaveMode: ArchiveSaveMode;
  autoEnrichArchiveMeta: boolean;
  enabledProviders: string[];
  providerPriority: string[];
  multiProviderStrategy: MultiProviderStrategy;
  strictOriginLock: boolean;
  vcpkgRoot: string;
  updateInterval: number;
  scanOnStartup: boolean;
  autoRequestAdminForBatch: boolean;
}

export interface SettingsSavePayload {
  language: string;
  enabledProviders: string[];
  providerPriority: string[];
  multiProviderStrategy: MultiProviderStrategy;
  strictOriginLock: boolean;
  providerSettings: ProviderSettings;
  archiveSaveMode: ArchiveSaveMode;
  autoEnrichArchiveMeta: boolean;
  archivePaths: string[];
  targetPath: string;
  scanNested: boolean;
  nestedDepth: number;
  visibleHiddenCats: string[];
  updateInterval: number;
  scanOnStartup: boolean;
  autoExtensions: string[];
  newBadgeDays: number;
  versionCompareDepth: number;
  showDevTab: boolean;
  startTab: StartTab;
  catalogViewMode: CatalogViewMode;
  defaultSortModes: DefaultSortModes;
  autoSaveDownloads: boolean;
  askSaveDialog: boolean;
  keepOriginalNameIfVersioned: boolean;
  filenamePattern: string;
  autoRequestAdminForBatch: boolean;
  minimizeToTrayOnClose: boolean;
  autostartEnabled: boolean;
  autostartMode: AutostartMode;
  backgroundCheckEnabled: boolean;
  backgroundCheckIntervalMinutes: number;
  notifyOnUpdates: boolean;
  autoUpdateEnabled: boolean;
  autoUpdateListType: AutoUpdateListType;
  autoUpdateEntries: AutoUpdateEntry[];
}

export interface SettingsSavePlan {
  payload: SettingsSavePayload;
  languageChanged: boolean;
  needsRescan: boolean;
  newlyEnabledProvider: boolean;
  providersChanged: boolean;
  vcpkgRootChanged: boolean;
  rescanInstalled: boolean;
  autostartChanged: boolean;
  sortDefaultsChanged: boolean;
  backgroundChanged: boolean;
}

export const SETTINGS_TABS: readonly SettingsTabDescriptor[] = Object.freeze([
  {
    id: 'general',
    label: '✨ Start & Aussehen',
    icon: '✨',
    labelKey: 'settings.tabs.general',
    descKey: 'settings.tabDescriptions.general',
  },
  {
    id: 'updates',
    label: '🔔 Updates & Automatik',
    icon: '🔔',
    labelKey: 'settings.tabs.updates',
    descKey: 'settings.tabDescriptions.updates',
  },
  {
    id: 'archive',
    label: '🗄️ Archiv & Downloads',
    icon: '🗄️',
    labelKey: 'settings.tabs.archive',
    descKey: 'settings.tabDescriptions.archive',
  },
  {
    id: 'providers',
    label: '📦 Paketmanager',
    icon: '📦',
    labelKey: 'settings.tabs.providers',
    descKey: 'settings.tabDescriptions.providers',
  },
  {
    id: 'security',
    label: '🛡️ Admin & Sicherheit',
    icon: '🛡️',
    labelKey: 'settings.tabs.security',
    descKey: 'settings.tabDescriptions.security',
  },
  {
    id: 'policies',
    label: '📋 Zugriffsrichtlinien',
    icon: '📋',
    labelKey: 'settings.tabs.policies',
    descKey: 'settings.tabDescriptions.policies',
  },
  {
    id: 'maintenance',
    label: '🛠️ Wartung & Info',
    icon: '🛠️',
    labelKey: 'settings.tabs.maintenance',
    descKey: 'settings.tabDescriptions.maintenance',
  },
]);

const VALID_SETTINGS_TAB_IDS: ReadonlySet<string> = new Set(SETTINGS_TABS.map((t) => t.id));
const VALID_ARCHIVE_SAVE_MODES: ReadonlySet<string> = new Set<ArchiveSaveMode>(['ask', 'auto-id', 'none']);
const VALID_UPDATE_INTERVALS: ReadonlySet<number> = new Set([0, 24, 168, 720, -1]);
const DEFAULT_AUTO_EXTENSIONS: readonly string[] = ['.exe', '.msi', '.zip'];
const DEFAULT_FILENAME_PATTERN = '{Name}_v{Version}{Arch}{Ext}';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && !Array.isArray(value);
}

function isSettingsTabId(value: string): value is SettingsTabId {
  return VALID_SETTINGS_TAB_IDS.has(value);
}

function isArchiveSaveMode(value: string): value is ArchiveSaveMode {
  return VALID_ARCHIVE_SAVE_MODES.has(value);
}

/**
 * Normalisiert eine Tab-ID fuer das Einstellungs-Modal.
 */
export function normalizeSettingsTab(tab: unknown): SettingsTabId {
  const clean = String(tab || '')
    .trim()
    .toLowerCase();
  if (isSettingsTabId(clean)) {
    return clean;
  }
  return 'general';
}

/**
 * Parst Setup-Dateiendungen aus Text (kommagetrennt) oder Array in normalisierte Form.
 */
export function parseAutoExtensionsInput(raw: unknown): string[] {
  const list: unknown[] = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const entry of list) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const withDot = trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
    const key = withDot.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(withDot);
  }

  return normalized.length > 0 ? normalized : [...DEFAULT_AUTO_EXTENSIONS];
}

function normalizeBoundedInt(raw: unknown, min: number, max: number, fallback: number): number {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const parsed = typeof raw === 'number' ? Math.trunc(raw) : Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function normalizeUpdateInterval(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return 24;
  const parsed = typeof raw === 'number' ? Math.trunc(raw) : Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(parsed)) return 24;
  return VALID_UPDATE_INTERVALS.has(parsed) ? parsed : 24;
}

function normalizeArchiveSaveMode(raw: unknown): ArchiveSaveMode {
  const clean = String(raw || '')
    .trim()
    .toLowerCase();
  return isArchiveSaveMode(clean) ? clean : 'ask';
}

function normalizeVisibleHiddenCats(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const clean = entry.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * Erstellt einen kanonischen lokalen Einstellungs-Entwurf ohne geteilte Array-Referenzen.
 */
export function createSettingsDraft(rawSettings: RawSettingsInput | null | undefined = {}): SettingsDraft {
  const src: RawSettingsInput = rawSettings && typeof rawSettings === 'object' ? rawSettings : {};
  const rawPattern = typeof src.filenamePattern === 'string' ? src.filenamePattern.trim() : '';
  const rawVcpkgRoot =
    isRecord(src.providerSettings) && typeof src.providerSettings.vcpkgRoot === 'string'
      ? src.providerSettings.vcpkgRoot
      : typeof src.vcpkgRoot === 'string'
        ? src.vcpkgRoot
        : '';
  const bg = normalizeBackgroundSettings(src);
  const showDevTab = src.showDevTab !== false;
  const enabledProviders = normalizeEnabledProviders(src.enabledProviders);
  const providerPriority = normalizeProviderPriority(src.providerPriority, enabledProviders);
  const multiProviderStrategy = normalizeMultiProviderStrategy(src.multiProviderStrategy);
  const strictOriginLock = normalizeStrictOriginLock(src.strictOriginLock);

  return {
    language: normalizeConfiguredLanguage(src.language),
    showDevTab,
    startTab: normalizeStartTab(src.startTab, { showDevTab }),
    catalogViewMode: normalizeCatalogViewMode(src.catalogViewMode),
    defaultSortModes: normalizeDefaultSortModes(src.defaultSortModes),
    newBadgeDays: normalizeBoundedInt(src.newBadgeDays, 0, 365, 14),
    versionCompareDepth: normalizeBoundedInt(src.versionCompareDepth, 1, 10, 3),
    visibleHiddenCats: normalizeVisibleHiddenCats(src.visibleHiddenCats),
    archivePaths: normalizeArchivePaths(src),
    autoExtensions: parseAutoExtensionsInput(src.autoExtensions),
    nestedDepth: normalizeBoundedInt(src.nestedDepth, 1, 5, 1),
    scanNested: Boolean(src.scanNested),
    autoSaveDownloads: src.autoSaveDownloads !== false && !src.askSaveDialog,
    keepOriginalNameIfVersioned: src.keepOriginalNameIfVersioned !== false,
    filenamePattern: rawPattern || DEFAULT_FILENAME_PATTERN,
    archiveSaveMode: normalizeArchiveSaveMode(src.archiveSaveMode),
    autoEnrichArchiveMeta: src.autoEnrichArchiveMeta !== false,
    enabledProviders,
    providerPriority,
    multiProviderStrategy,
    strictOriginLock,
    vcpkgRoot: rawVcpkgRoot.trim(),
    updateInterval: normalizeUpdateInterval(src.updateInterval),
    scanOnStartup: src.scanOnStartup !== false,
    autoRequestAdminForBatch: Boolean(src.autoRequestAdminForBatch),
    ...bg,
  };
}

/**
 * Schaltet einen Paketmanager im lokalen Entwurf um (ohne Seiteneffekte / Mutation).
 */
export function toggleDraftProvider(
  draft: RawSettingsInput | null | undefined,
  providerId: unknown,
  enabled: boolean
): SettingsDraft {
  const normalizedDraft = createSettingsDraft(draft);
  const cleanId = normalizeProviderId(providerId);
  if (!cleanId) return normalizedDraft;

  const nextList = normalizedDraft.enabledProviders.filter((id) => id !== cleanId);
  if (enabled) {
    nextList.push(cleanId);
  }

  return {
    ...normalizedDraft,
    enabledProviders: nextList,
    providerPriority: normalizeProviderPriority(normalizedDraft.providerPriority, nextList),
  };
}

/**
 * Verschiebt einen Provider innerhalb von `providerPriority` an eine neue Position (ohne Mutation).
 */
export function reorderDraftProviderPriority(
  draft: RawSettingsInput | null | undefined,
  fromIndex: number,
  toIndex: number
): SettingsDraft {
  const normalizedDraft = createSettingsDraft(draft);
  const list = [...normalizedDraft.providerPriority];
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= list.length ||
    toIndex >= list.length ||
    fromIndex === toIndex
  ) {
    return normalizedDraft;
  }
  const [moved] = list.splice(fromIndex, 1);
  list.splice(toIndex, 0, moved);
  return {
    ...normalizedDraft,
    providerPriority: list,
  };
}

function areArraysEqual<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function areSetsEqual<T>(a: readonly T[], b: readonly T[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) return false;
  for (const item of setA) {
    if (!setB.has(item)) return false;
  }
  return true;
}

/**
 * Prüft, ob zwischen Ausgangsstand und aktuellem Entwurf ungespeicherte Änderungen vorliegen.
 */
export function hasSettingsDraftChanges(
  initialDraft: RawSettingsInput | null | undefined,
  currentDraft: RawSettingsInput | null | undefined
): boolean {
  const initial = createSettingsDraft(initialDraft);
  const current = createSettingsDraft(currentDraft);

  if (initial.language !== current.language) return true;
  if (initial.showDevTab !== current.showDevTab) return true;
  if (initial.startTab !== current.startTab) return true;
  if (initial.catalogViewMode !== current.catalogViewMode) return true;
  if (initial.newBadgeDays !== current.newBadgeDays) return true;
  if (initial.versionCompareDepth !== current.versionCompareDepth) return true;
  if (initial.nestedDepth !== current.nestedDepth) return true;
  if (initial.scanNested !== current.scanNested) return true;
  if (initial.autoSaveDownloads !== current.autoSaveDownloads) return true;
  if (initial.keepOriginalNameIfVersioned !== current.keepOriginalNameIfVersioned) return true;
  if (initial.filenamePattern !== current.filenamePattern) return true;
  if (initial.archiveSaveMode !== current.archiveSaveMode) return true;
  if (initial.autoEnrichArchiveMeta !== current.autoEnrichArchiveMeta) return true;
  if (initial.multiProviderStrategy !== current.multiProviderStrategy) return true;
  if (initial.strictOriginLock !== current.strictOriginLock) return true;
  if (initial.vcpkgRoot !== current.vcpkgRoot) return true;
  if (initial.updateInterval !== current.updateInterval) return true;
  if (initial.scanOnStartup !== current.scanOnStartup) return true;
  if (initial.autoRequestAdminForBatch !== current.autoRequestAdminForBatch) return true;
  if (initial.minimizeToTrayOnClose !== current.minimizeToTrayOnClose) return true;
  if (initial.autostartEnabled !== current.autostartEnabled) return true;
  if (initial.autostartMode !== current.autostartMode) return true;
  if (initial.backgroundCheckEnabled !== current.backgroundCheckEnabled) return true;
  if (initial.backgroundCheckIntervalMinutes !== current.backgroundCheckIntervalMinutes) return true;
  if (initial.notifyOnUpdates !== current.notifyOnUpdates) return true;
  if (initial.autoUpdateEnabled !== current.autoUpdateEnabled) return true;
  if (initial.autoUpdateListType !== current.autoUpdateListType) return true;
  if (JSON.stringify(initial.autoUpdateEntries) !== JSON.stringify(current.autoUpdateEntries)) return true;
  if (initial.defaultSortModes.updates !== current.defaultSortModes.updates) return true;
  if (initial.defaultSortModes.installed !== current.defaultSortModes.installed) return true;
  if (initial.defaultSortModes.archive !== current.defaultSortModes.archive) return true;

  if (!areArraysEqual(initial.archivePaths, current.archivePaths)) return true;
  if (!areArraysEqual(initial.autoExtensions, current.autoExtensions)) return true;
  if (!areArraysEqual(initial.providerPriority, current.providerPriority)) return true;
  if (!areSetsEqual(initial.visibleHiddenCats, current.visibleHiddenCats)) return true;
  if (!areSetsEqual(initial.enabledProviders, current.enabledProviders)) return true;

  return false;
}

/**
 * Erzeugt das gebündelte Speicher-Payload sowie Folge-Aktionen (Archiv-Scan / PC-Scan).
 */
export function buildSettingsSavePlan(
  initialDraft: RawSettingsInput | null | undefined,
  currentDraft: RawSettingsInput | null | undefined,
  baseProviderSettings: Record<string, unknown> | null | undefined = {}
): SettingsSavePlan {
  const initial = createSettingsDraft(initialDraft);
  const current = createSettingsDraft(currentDraft);
  const baseProviderObj: Record<string, unknown> = isPlainRecord(baseProviderSettings) ? baseProviderSettings : {};

  const providerSettings = normalizeProviderSettings({
    ...baseProviderObj,
    vcpkgRoot: current.vcpkgRoot,
  });

  const payload: SettingsSavePayload = {
    language: current.language,
    enabledProviders: current.enabledProviders,
    providerPriority: current.providerPriority,
    multiProviderStrategy: current.multiProviderStrategy,
    strictOriginLock: current.strictOriginLock,
    providerSettings,
    archiveSaveMode: current.archiveSaveMode,
    autoEnrichArchiveMeta: current.autoEnrichArchiveMeta,
    archivePaths: current.archivePaths,
    targetPath: current.archivePaths[0] || '../software',
    scanNested: current.scanNested,
    nestedDepth: current.nestedDepth,
    visibleHiddenCats: current.visibleHiddenCats,
    updateInterval: current.updateInterval,
    scanOnStartup: current.scanOnStartup,
    autoExtensions: current.autoExtensions,
    newBadgeDays: current.newBadgeDays,
    versionCompareDepth: current.versionCompareDepth,
    showDevTab: current.showDevTab,
    startTab: current.startTab,
    catalogViewMode: current.catalogViewMode,
    defaultSortModes: current.defaultSortModes,
    autoSaveDownloads: current.autoSaveDownloads,
    askSaveDialog: !current.autoSaveDownloads,
    keepOriginalNameIfVersioned: current.keepOriginalNameIfVersioned,
    filenamePattern: current.filenamePattern,
    autoRequestAdminForBatch: current.autoRequestAdminForBatch,
    minimizeToTrayOnClose: current.minimizeToTrayOnClose,
    autostartEnabled: current.autostartEnabled,
    autostartMode: current.autostartMode,
    backgroundCheckEnabled: current.backgroundCheckEnabled,
    backgroundCheckIntervalMinutes: current.backgroundCheckIntervalMinutes,
    notifyOnUpdates: current.notifyOnUpdates,
    autoUpdateEnabled: current.autoUpdateEnabled,
    autoUpdateListType: current.autoUpdateListType,
    autoUpdateEntries: current.autoUpdateEntries,
  };

  const needsRescan =
    initial.archivePaths.join('|') !== current.archivePaths.join('|') ||
    initial.autoExtensions.join(',') !== current.autoExtensions.join(',');

  const initialEnabledSet = new Set(initial.enabledProviders);
  const currentEnabledSet = new Set(current.enabledProviders);
  const newlyEnabledProvider = current.enabledProviders.some((id) => !initialEnabledSet.has(id));
  const providersChanged = !areSetsEqual(initial.enabledProviders, current.enabledProviders);
  const survivingInitialPrio = initial.providerPriority.filter((id) => currentEnabledSet.has(id));
  const survivingCurrentPrio = current.providerPriority.filter((id) => initialEnabledSet.has(id));
  const providerResolutionChanged =
    !areArraysEqual(survivingInitialPrio, survivingCurrentPrio) ||
    initial.multiProviderStrategy !== current.multiProviderStrategy ||
    initial.strictOriginLock !== current.strictOriginLock;
  const vcpkgRootChanged = initial.vcpkgRoot !== current.vcpkgRoot;
  const rescanInstalled =
    newlyEnabledProvider ||
    providerResolutionChanged ||
    (vcpkgRootChanged && current.enabledProviders.includes('vcpkg'));
  const autostartChanged =
    initial.autostartEnabled !== current.autostartEnabled || initial.autostartMode !== current.autostartMode;
  const sortDefaultsChanged =
    initial.defaultSortModes.updates !== current.defaultSortModes.updates ||
    initial.defaultSortModes.installed !== current.defaultSortModes.installed ||
    initial.defaultSortModes.archive !== current.defaultSortModes.archive;
  const backgroundChanged =
    autostartChanged ||
    initial.minimizeToTrayOnClose !== current.minimizeToTrayOnClose ||
    initial.backgroundCheckEnabled !== current.backgroundCheckEnabled ||
    initial.backgroundCheckIntervalMinutes !== current.backgroundCheckIntervalMinutes ||
    initial.notifyOnUpdates !== current.notifyOnUpdates ||
    initial.autoUpdateEnabled !== current.autoUpdateEnabled ||
    initial.autoUpdateListType !== current.autoUpdateListType ||
    JSON.stringify(initial.autoUpdateEntries) !== JSON.stringify(current.autoUpdateEntries);

  const languageChanged = initial.language !== current.language;

  return {
    payload,
    languageChanged,
    needsRescan,
    newlyEnabledProvider,
    providersChanged,
    vcpkgRootChanged,
    rescanInstalled,
    autostartChanged,
    sortDefaultsChanged,
    backgroundChanged,
  };
}
