import {
  getIgnorePackageKey,
  type IgnorePackageLike,
  type IgnoreRuleLike,
  isUpdateIgnored,
  versionsMatchExact,
} from './ignore-logic.ts';
import { detectAdwareSignals, normalizeInstallMode, type TranslateFn } from './installer-logic.ts';
import {
  evaluatePackagePolicy,
  getPolicyEntryKey,
  matchesPolicyEntry,
  POLICY_MATCH_TYPES,
  type PolicyEvaluationReason,
  type PolicyMatchType,
} from './policy-logic.ts';

export const AUTOSTART_TASK_NAME = 'SoftwareKatalog_AdminAutostart';
const BACKGROUND_CHECK_INTERVALS = Object.freeze([60, 180, 360, 720, 1440] as const);
const AUTO_UPDATE_LIST_TYPES = Object.freeze(['all', 'whitelist', 'blacklist'] as const);

const MATCH_TYPE_SET: ReadonlySet<string> = new Set(POLICY_MATCH_TYPES);
const INTERVAL_SET: ReadonlySet<number> = new Set(BACKGROUND_CHECK_INTERVALS);
const AUTO_UPDATE_LIST_TYPE_SET: ReadonlySet<string> = new Set(AUTO_UPDATE_LIST_TYPES);

export type AutostartMode = 'normal' | 'admin';
export type AutoUpdateListType = 'all' | 'whitelist' | 'blacklist';

export interface AutoUpdateEntry {
  matchType: PolicyMatchType;
  value: string;
  label: string;
}

export interface BackgroundSettings {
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

export interface TrayTooltipOptions {
  updateCount?: number;
  isChecking?: boolean;
  autoUpdateEnabled?: boolean;
  autoUpdatePaused?: boolean;
  isElevated?: boolean;
  t?: TranslateFn;
}

export interface TrayMenuOptions {
  appVersion?: string;
  isChecking?: boolean;
  autoUpdateEnabled?: boolean;
  autoUpdatePaused?: boolean;
  settingsLocked?: boolean;
  t?: TranslateFn;
}

type TrayMenuActionId = 'version' | 'open-window' | 'check-updates' | 'toggle-auto-update' | 'open-settings' | 'quit';

export type TrayMenuDescriptor =
  | { type: 'separator' }
  | { type: 'item'; actionId: TrayMenuActionId; label: string; enabled: boolean };

export interface BackgroundUpdatePackage extends IgnorePackageLike {
  itemId?: string | null;
  refId?: string | null;
  matchedArchiveItem?: unknown;
  linkedPackageId?: string | null;
  providerId?: string | null;
  source?: string | null;
  isInstalled?: boolean | null;
  itemName?: string | null;
  publisher?: string | null;
  installMode?: unknown;
  interactiveRequired?: boolean | null;
  adwareProtected?: boolean | null;
  targetUpdateVersion?: string | null;
  webVersion?: string | null;
  archiveVersion?: string | null;
}

export interface WrappedUpdateEntry<T extends BackgroundUpdatePackage = BackgroundUpdatePackage> {
  item: T;
  targetVersion?: string | null;
}

export type UpdateEntryInput<T extends BackgroundUpdatePackage = BackgroundUpdatePackage> = WrappedUpdateEntry<T> | T;

interface NotificationDeltaUpdate<T extends BackgroundUpdatePackage = BackgroundUpdatePackage> {
  item: T;
  targetVersion: string;
  key: string;
}

export interface NotificationDeltaResult<T extends BackgroundUpdatePackage = BackgroundUpdatePackage> {
  newUpdates: NotificationDeltaUpdate<T>[];
  nextNotifiedVersions: Record<string, string>;
  changed: boolean;
}

export interface AutoUpdateEligibilityOptions {
  targetVersion?: string | null;
  isElevated?: boolean;
  autoUpdateEnabled?: boolean;
  autoUpdatePaused?: boolean;
  autoUpdateListType?: AutoUpdateListType | string;
  autoUpdateEntries?: readonly unknown[];
  ignoredUpdates?: readonly IgnoreRuleLike[];
  accessPolicy?: unknown;
  isAdminAuthenticated?: boolean;
}

type AutoUpdateIneligibleReason =
  | 'invalid-item'
  | 'auto-update-disabled'
  | 'auto-update-paused'
  | 'not-elevated'
  | 'interactive-required'
  | 'ignored'
  | 'policy-blocked'
  | 'not-in-auto-update-whitelist'
  | 'in-auto-update-blacklist';

export type AutoUpdateEligibilityDecision =
  | {
      eligible: true;
      reason: 'eligible';
      matchedEntry: AutoUpdateEntry | null;
    }
  | {
      eligible: false;
      reason: 'policy-blocked';
      policyReason: PolicyEvaluationReason;
      matchedEntry: null;
    }
  | {
      eligible: false;
      reason: 'in-auto-update-blacklist';
      matchedEntry: AutoUpdateEntry;
    }
  | {
      eligible: false;
      reason: Exclude<AutoUpdateIneligibleReason, 'policy-blocked' | 'in-auto-update-blacklist'>;
      matchedEntry: null;
    };

interface AutoUpdateEligibleCandidate<T extends BackgroundUpdatePackage = BackgroundUpdatePackage> {
  item: T;
  targetVersion: string;
  decision: Extract<AutoUpdateEligibilityDecision, { eligible: true }>;
}

interface AutoUpdateSkippedCandidate<T extends BackgroundUpdatePackage = BackgroundUpdatePackage> {
  item: T;
  targetVersion: string;
  decision: Extract<AutoUpdateEligibilityDecision, { eligible: false }>;
}

export interface FilterAutoUpdateCandidatesResult<T extends BackgroundUpdatePackage = BackgroundUpdatePackage> {
  eligible: AutoUpdateEligibleCandidate<T>[];
  skipped: AutoUpdateSkippedCandidate<T>[];
}

export const DEFAULT_BACKGROUND_SETTINGS: Readonly<BackgroundSettings> = Object.freeze({
  minimizeToTrayOnClose: true,
  autostartEnabled: false,
  autostartMode: 'normal',
  backgroundCheckEnabled: false,
  backgroundCheckIntervalMinutes: 360,
  notifyOnUpdates: true,
  autoUpdateEnabled: false,
  autoUpdateListType: 'all',
  autoUpdateEntries: [],
});

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isPolicyMatchType(value: unknown): value is PolicyMatchType {
  return typeof value === 'string' && MATCH_TYPE_SET.has(value);
}

function isAutoUpdateListType(value: unknown): value is AutoUpdateListType {
  return typeof value === 'string' && AUTO_UPDATE_LIST_TYPE_SET.has(value);
}

function isWrappedUpdateEntry<T extends BackgroundUpdatePackage>(
  entry: UpdateEntryInput<T>
): entry is WrappedUpdateEntry<T> {
  return 'item' in entry && Boolean(entry.item) && typeof entry.item === 'object';
}

/**
 * Normalisiert den Autostart-Modus auf 'normal' oder 'admin'.
 */
export function normalizeAutostartMode(raw: unknown): AutostartMode {
  return String(raw || '')
    .trim()
    .toLowerCase() === 'admin'
    ? 'admin'
    : 'normal';
}

/**
 * Normalisiert das Pruefintervall in Minuten auf einen der erlaubten Werte (Standard: 360).
 */
function normalizeBackgroundCheckInterval(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return 360;
  const parsed = typeof raw === 'number' ? Math.trunc(raw) : Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(parsed)) return 360;
  return INTERVAL_SET.has(parsed) ? parsed : 360;
}

/**
 * Normalisiert den Listenmodus fuer Silent-Auto-Updates auf 'all', 'whitelist' oder 'blacklist'.
 */
function normalizeAutoUpdateListType(raw: unknown): AutoUpdateListType {
  const clean = String(raw || '')
    .trim()
    .toLowerCase();
  return isAutoUpdateListType(clean) ? clean : 'all';
}

/**
 * Normalisiert einen einzelnen Auto-Update-Listeneintrag.
 */
function normalizeAutoUpdateEntry(raw: unknown): AutoUpdateEntry | null {
  if (!isPlainRecord(raw)) return null;
  const rawMatchType = String(raw.matchType || '').trim();
  if (!isPolicyMatchType(rawMatchType)) {
    return null;
  }
  const matchType = rawMatchType;

  let value = String(raw.value || '').trim();
  if (!value) return null;
  if (matchType === 'provider') {
    value = value.toLowerCase();
  }

  const label = String(raw.label || '').trim() || value;
  return {
    matchType,
    value,
    label,
  };
}

/**
 * Normalisiert und dedupliziert eine Auto-Update-Paketliste anhand von matchType und value.
 */
function normalizeAutoUpdateEntries(rawList: unknown): AutoUpdateEntry[] {
  if (!Array.isArray(rawList)) return [];
  const entries: AutoUpdateEntry[] = [];
  const indexByKey = new Map<string, number>();

  for (const rawEntry of rawList) {
    const normalized = normalizeAutoUpdateEntry(rawEntry);
    if (!normalized) continue;
    const key = getPolicyEntryKey(normalized);
    if (!key) continue;
    const existingIdx = indexByKey.get(key);
    if (existingIdx !== undefined) {
      entries[existingIdx] = normalized;
    } else {
      indexByKey.set(key, entries.length);
      entries.push(normalized);
    }
  }

  return entries;
}

/**
 * Fuegt einen Auto-Update-Eintrag hinzu oder aktualisiert ihn unveraenderlich.
 */
export function upsertAutoUpdateEntry(entries: readonly unknown[], rawEntry: unknown): AutoUpdateEntry[] {
  const normalizedList = normalizeAutoUpdateEntries(entries);
  const normalizedEntry = normalizeAutoUpdateEntry(rawEntry);
  if (!normalizedEntry) return normalizedList;

  const targetKey = getPolicyEntryKey(normalizedEntry);
  const idx = normalizedList.findIndex((item) => getPolicyEntryKey(item) === targetKey);
  if (idx !== -1) {
    const next = [...normalizedList];
    next[idx] = normalizedEntry;
    return next;
  }
  return [...normalizedList, normalizedEntry];
}

/**
 * Entfernt einen Auto-Update-Eintrag anhand von matchType und value.
 */
export function removeAutoUpdateEntry(
  entries: readonly unknown[],
  matchType: unknown,
  value: unknown
): AutoUpdateEntry[] {
  const normalizedList = normalizeAutoUpdateEntries(entries);
  const targetKey = getPolicyEntryKey({ matchType, value });
  if (!targetKey) return normalizedList;
  return normalizedList.filter((item) => getPolicyEntryKey(item) !== targetKey);
}

/**
 * Normalisiert alle Einstellungen fuer Tray, Autostart, Hintergrund-Check und Silent-Auto-Update.
 */
export function normalizeBackgroundSettings(raw: unknown = {}): BackgroundSettings {
  const src: Record<string, unknown> = isPlainRecord(raw) ? raw : {};
  return {
    minimizeToTrayOnClose: src.minimizeToTrayOnClose !== false,
    autostartEnabled: Boolean(src.autostartEnabled),
    autostartMode: normalizeAutostartMode(src.autostartMode),
    backgroundCheckEnabled: Boolean(src.backgroundCheckEnabled),
    backgroundCheckIntervalMinutes: normalizeBackgroundCheckInterval(src.backgroundCheckIntervalMinutes),
    notifyOnUpdates: src.notifyOnUpdates !== false,
    autoUpdateEnabled: Boolean(src.autoUpdateEnabled),
    autoUpdateListType: normalizeAutoUpdateListType(src.autoUpdateListType),
    autoUpdateEntries: normalizeAutoUpdateEntries(src.autoUpdateEntries),
  };
}

/**
 * Prueft, ob die App ueber --tray oder --minimized direkt ins System-Tray gestartet wurde.
 */
export function hasTrayStartupArg(argv: unknown = []): boolean {
  if (!Array.isArray(argv)) return false;
  return argv.some((arg) => {
    const clean = String(arg || '')
      .trim()
      .toLowerCase();
    return clean === '--tray' || clean === '--minimized';
  });
}

/**
 * Prueft, ob die App mit dem Argument --quit aufgerufen wurde (z. B. durch den NSIS-Installer).
 */
export function hasQuitArg(argv: unknown = []): boolean {
  if (!Array.isArray(argv)) return false;
  return argv.some((arg) => {
    const clean = String(arg || '')
      .trim()
      .toLowerCase();
    return clean === '--quit';
  });
}

function tr(
  translateFn: TranslateFn | undefined,
  key: string,
  params: Record<string, unknown>,
  fallback: string
): string {
  if (typeof translateFn === 'function') {
    const translated = translateFn(key, params);
    if (typeof translated === 'string' && translated && translated !== key) {
      return translated;
    }
  }
  return fallback;
}

/**
 * Formats the dynamic tooltip for the Windows tray icon (ASCII hyphens only).
 */
export function formatTrayTooltip({
  updateCount = 0,
  isChecking = false,
  autoUpdateEnabled = false,
  autoUpdatePaused = false,
  t = undefined,
}: TrayTooltipOptions = {}): string {
  const count = Number.isFinite(updateCount) && updateCount > 0 ? Math.trunc(updateCount) : 0;
  let base: string;
  if (isChecking) {
    base = tr(t, 'tray.tooltipChecking', {}, 'Software Catalog - Checking for updates...');
  } else if (count === 1) {
    base = tr(t, 'tray.tooltipOneUpdate', {}, 'Software Catalog - 1 update available');
  } else if (count > 1) {
    base = tr(t, 'tray.tooltipManyUpdates', { count }, `Software Catalog - ${count} updates available`);
  } else {
    base = tr(t, 'tray.tooltipUpToDate', {}, 'Software Catalog - All programs up to date');
  }

  if (autoUpdateEnabled && autoUpdatePaused) {
    const pausedSuffix = tr(t, 'tray.tooltipAutoUpdatePausedSuffix', {}, ' (Auto-Update paused)');
    return `${base}${pausedSuffix}`;
  }
  return base;
}

/**
 * Builds the menu entries for the system tray context menu.
 */
export function buildTrayMenuDescriptors({
  appVersion = '',
  isChecking = false,
  autoUpdateEnabled = false,
  autoUpdatePaused = false,
  settingsLocked = false,
  t = undefined,
}: TrayMenuOptions = {}): TrayMenuDescriptor[] {
  const cleanVer = String(appVersion || '').trim();
  const appTitle = tr(t, 'app.title', {}, 'Software Catalog');
  const versionLabel = cleanVer ? `${appTitle} v${cleanVer}` : appTitle;
  const items: TrayMenuDescriptor[] = [
    { type: 'item', actionId: 'version', label: versionLabel, enabled: false },
    { type: 'separator' },
    {
      type: 'item',
      actionId: 'open-window',
      label: `📂 ${tr(t, 'tray.menuOpen', {}, 'Open Software Catalog')}`,
      enabled: true,
    },
    {
      type: 'item',
      actionId: 'check-updates',
      label: isChecking
        ? `⏳ ${tr(t, 'tray.menuChecking', {}, 'Checking for updates...')}`
        : `🔄 ${tr(t, 'tray.menuCheckNow', {}, 'Check for updates now')}`,
      enabled: !isChecking,
    },
  ];

  if (autoUpdateEnabled) {
    items.push({
      type: 'item',
      actionId: 'toggle-auto-update',
      label: autoUpdatePaused
        ? `⚡ ${tr(t, 'tray.menuResumeAutoUpdate', {}, 'Resume Auto-Update')}`
        : `⚡ ${tr(t, 'tray.menuPauseAutoUpdate', {}, 'Pause Auto-Update')}`,
      enabled: true,
    });
  }

  if (!settingsLocked) {
    items.push({
      type: 'item',
      actionId: 'open-settings',
      label: `⚙️ ${tr(t, 'tray.menuSettings', {}, 'Open Settings')}`,
      enabled: true,
    });
  }

  items.push(
    { type: 'separator' },
    {
      type: 'item',
      actionId: 'quit',
      label: `🚪 ${tr(t, 'tray.menuQuit', {}, 'Quit completely')}`,
      enabled: true,
    }
  );
  return items;
}

/**
 * Ermittelt neue, noch nicht gemeldete Update-Versionen (Anti-Notification-Spam)
 * und bereinigt behobene Eintraege aus der Merkliste.
 */
export function computeNotificationDelta<T extends BackgroundUpdatePackage = BackgroundUpdatePackage>(
  updateEntries?: readonly WrappedUpdateEntry<T>[],
  notifiedVersions?: Record<string, string> | null
): NotificationDeltaResult<T>;
export function computeNotificationDelta<T extends BackgroundUpdatePackage = BackgroundUpdatePackage>(
  updateEntries?: readonly T[],
  notifiedVersions?: Record<string, string> | null
): NotificationDeltaResult<T>;
export function computeNotificationDelta<T extends BackgroundUpdatePackage = BackgroundUpdatePackage>(
  updateEntries?: readonly UpdateEntryInput<T>[],
  notifiedVersions?: Record<string, string> | null
): NotificationDeltaResult<T>;
export function computeNotificationDelta<T extends BackgroundUpdatePackage = BackgroundUpdatePackage>(
  updateEntries: readonly UpdateEntryInput<T>[] = [],
  notifiedVersions: Record<string, string> | null = {}
): NotificationDeltaResult<T> {
  const prevMap: Record<string, string> =
    notifiedVersions && typeof notifiedVersions === 'object' && !Array.isArray(notifiedVersions)
      ? notifiedVersions
      : {};
  const nextNotifiedVersions: Record<string, string> = {};
  const newUpdates: NotificationDeltaUpdate<T>[] = [];

  for (const rawEntry of Array.isArray(updateEntries) ? updateEntries : []) {
    if (!rawEntry || typeof rawEntry !== 'object') continue;
    const wrapped = isWrappedUpdateEntry(rawEntry);
    const item: T = wrapped ? rawEntry.item : rawEntry;
    const rawVersion =
      wrapped && rawEntry.targetVersion !== undefined
        ? rawEntry.targetVersion
        : item.targetUpdateVersion || item.webVersion || item.archiveVersion || '';
    const targetVersion = String(rawVersion || '').trim();
    const key =
      getIgnorePackageKey(item) ||
      String(item.id || '')
        .trim()
        .toLowerCase();
    if (!key) continue;

    const versionToken = targetVersion || '__unknown__';
    nextNotifiedVersions[key] = versionToken;

    const prevToken = typeof prevMap[key] === 'string' ? prevMap[key].trim() : '';
    const isAlreadyNotified =
      Boolean(prevToken) &&
      (prevToken === versionToken ||
        (versionToken !== '__unknown__' && prevToken !== '__unknown__' && versionsMatchExact(versionToken, prevToken)));

    if (!isAlreadyNotified) {
      newUpdates.push({ item, targetVersion, key });
    }
  }

  const prevKeys = Object.keys(prevMap);
  const nextKeys = Object.keys(nextNotifiedVersions);
  let changed = prevKeys.length !== nextKeys.length;
  if (!changed) {
    for (const k of nextKeys) {
      if (prevMap[k] !== nextNotifiedVersions[k]) {
        changed = true;
        break;
      }
    }
  }

  return {
    newUpdates,
    nextNotifiedVersions,
    changed,
  };
}

/**
 * Bewertet, ob ein einzelnes Update-Paket fuer das stille Auto-Update zugelassen ist.
 * Prueft Admin-Pflicht, Pausenstatus, strikten Adware-Schutz (interactive-required),
 * Ignorierliste, Nutzer-Zugriffsrichtlinie sowie die eigene Auto-Update-Whitelist/Blacklist.
 */
export function evaluateAutoUpdateEligibility(
  item: BackgroundUpdatePackage | null | undefined,
  {
    targetVersion = '',
    isElevated = false,
    autoUpdateEnabled = false,
    autoUpdatePaused = false,
    autoUpdateListType = 'all',
    autoUpdateEntries = [],
    ignoredUpdates = [],
    accessPolicy = null,
    isAdminAuthenticated = false,
  }: AutoUpdateEligibilityOptions = {}
): AutoUpdateEligibilityDecision {
  if (!item || typeof item !== 'object') {
    return { eligible: false, reason: 'invalid-item', matchedEntry: null };
  }
  if (autoUpdateEnabled !== true) {
    return { eligible: false, reason: 'auto-update-disabled', matchedEntry: null };
  }
  if (autoUpdatePaused === true) {
    return { eligible: false, reason: 'auto-update-paused', matchedEntry: null };
  }
  if (isElevated !== true) {
    return { eligible: false, reason: 'not-elevated', matchedEntry: null };
  }

  const mode = normalizeInstallMode(item.installMode);
  const adwareSignal = detectAdwareSignals({
    name: item.name || '',
    packageId: item.packageId || item.wingetId || '',
    publisher: item.publisher || '',
  });
  if (
    mode === 'interactive-required' ||
    item.interactiveRequired ||
    item.adwareProtected ||
    (mode !== 'silent' && adwareSignal.flagged)
  ) {
    return { eligible: false, reason: 'interactive-required', matchedEntry: null };
  }

  const effectiveVersion = String(
    targetVersion || item.targetUpdateVersion || item.webVersion || item.archiveVersion || ''
  ).trim();
  if (isUpdateIgnored(item, effectiveVersion, ignoredUpdates)) {
    return { eligible: false, reason: 'ignored', matchedEntry: null };
  }

  const policyDecision = evaluatePackagePolicy(item, 'update', accessPolicy, isAdminAuthenticated);
  if (!policyDecision.allowed) {
    return {
      eligible: false,
      reason: 'policy-blocked',
      policyReason: policyDecision.reason,
      matchedEntry: null,
    };
  }

  const listType = normalizeAutoUpdateListType(autoUpdateListType);
  const normalizedEntries = normalizeAutoUpdateEntries(autoUpdateEntries);
  const matchedEntry =
    normalizedEntries.find((entry) => matchesPolicyEntry(item, { ...entry, executionMode: 'inherit' })) || null;

  if (listType === 'whitelist' && !matchedEntry) {
    return { eligible: false, reason: 'not-in-auto-update-whitelist', matchedEntry: null };
  }
  if (listType === 'blacklist' && matchedEntry) {
    return { eligible: false, reason: 'in-auto-update-blacklist', matchedEntry };
  }

  return { eligible: true, reason: 'eligible', matchedEntry };
}

function isIneligibleDecision(
  decision: AutoUpdateEligibilityDecision
): decision is Exclude<AutoUpdateEligibilityDecision, { eligible: true }> {
  return !decision.eligible;
}

/**
 * Filtert eine Liste von Update-Kandidaten fuer das automatische Silent-Update.
 */
export function filterAutoUpdateCandidates<T extends BackgroundUpdatePackage = BackgroundUpdatePackage>(
  updateEntries?: readonly WrappedUpdateEntry<T>[],
  options?: AutoUpdateEligibilityOptions
): FilterAutoUpdateCandidatesResult<T>;
export function filterAutoUpdateCandidates<T extends BackgroundUpdatePackage = BackgroundUpdatePackage>(
  updateEntries?: readonly T[],
  options?: AutoUpdateEligibilityOptions
): FilterAutoUpdateCandidatesResult<T>;
export function filterAutoUpdateCandidates<T extends BackgroundUpdatePackage = BackgroundUpdatePackage>(
  updateEntries?: readonly UpdateEntryInput<T>[],
  options?: AutoUpdateEligibilityOptions
): FilterAutoUpdateCandidatesResult<T>;
export function filterAutoUpdateCandidates<T extends BackgroundUpdatePackage = BackgroundUpdatePackage>(
  updateEntries: readonly UpdateEntryInput<T>[] = [],
  options: AutoUpdateEligibilityOptions = {}
): FilterAutoUpdateCandidatesResult<T> {
  const eligible: AutoUpdateEligibleCandidate<T>[] = [];
  const skipped: AutoUpdateSkippedCandidate<T>[] = [];

  for (const rawEntry of Array.isArray(updateEntries) ? updateEntries : []) {
    if (!rawEntry || typeof rawEntry !== 'object') continue;
    const wrapped = isWrappedUpdateEntry(rawEntry);
    const item: T = wrapped ? rawEntry.item : rawEntry;
    const targetVersion =
      wrapped && rawEntry.targetVersion !== undefined
        ? rawEntry.targetVersion
        : item.targetUpdateVersion || item.webVersion || item.archiveVersion || '';

    const decision = evaluateAutoUpdateEligibility(item, { ...options, targetVersion });
    if (isIneligibleDecision(decision)) {
      skipped.push({ item, targetVersion: String(targetVersion || '').trim(), decision });
    } else {
      eligible.push({ item, targetVersion: String(targetVersion || '').trim(), decision });
    }
  }

  return { eligible, skipped };
}
