import {
  computeNotificationDelta,
  filterAutoUpdateCandidates,
  normalizeBackgroundSettings,
} from '../shared/background-update-logic.ts';
import type { IgnoreEntry } from '../shared/ignore-logic.ts';
import type { TranslateFn } from '../shared/installer-logic.ts';
import type { CatalogItem, InstalledApp } from '../shared/ipc-contract.ts';
import { hasConfiguredArchive } from '../shared/multi-archive-logic.ts';
import { type AccessPolicy, evaluatePackagePolicy } from '../shared/policy-logic.ts';
import { isProviderUsableInUi } from '../shared/provider-lifecycle-logic.ts';
import {
  buildUnifiedPackages,
  DEFAULT_UPDATE_SCOPE,
  getPackageStatus,
  isPackageVisible,
  matchesUpdateScope,
  type PackageStatus,
  type UnifiedPackage,
} from '../shared/unified-packages.ts';

const INITIAL_STARTUP_CHECK_DELAY_MS = 90_000;

interface NotificationInstanceLike {
  on?: (event: 'click', listener: () => void) => unknown;
  show: () => void;
}

interface NotificationConstructorLike {
  new (options: { title: string; body: string; icon?: string }): NotificationInstanceLike;
  isSupported?: () => boolean;
}

interface SendNotificationParams {
  title: string;
  body: string;
  iconPath?: string;
  onClick?: (() => void) | null;
}

export type BackgroundUpdaterStatus = {
  isChecking: boolean;
  autoUpdateEnabled: boolean;
  autoUpdatePaused: boolean;
  autoUpdateActive: boolean;
  isElevated: boolean;
  backgroundCheckEnabled: boolean;
  backgroundCheckIntervalMinutes: number;
  lastCheckAt: number;
  nextCheckAt: number;
  availableUpdateCount: number;
  lastAutoUpdatedCount: number;
  lastError: string;
};

export type BackgroundUpdateCheckResult = {
  success: boolean;
  alreadyRunning?: boolean;
  manual?: boolean;
  updateCount?: number;
  autoUpdatedCount?: number;
  autoFailedCount?: number;
  error?: string;
  status: BackgroundUpdaterStatus;
};

export interface ConfigureBackgroundUpdaterOptions {
  onStatusChange?: (status: BackgroundUpdaterStatus) => void;
  onOpenUpdatesTab?: () => void;
}

interface TimerHandleLike {
  unref?: () => void;
}

interface BackgroundProviderInfoLike {
  id?: string;
  name?: string;
  enabled?: boolean;
  availability?: {
    available?: boolean;
    version?: string | null;
    binaryPath?: string | null;
    error?: string | null;
    checkedAt?: number;
  } | null;
  [key: string]: unknown;
}

export interface CreateBackgroundUpdaterDeps {
  getConfigFn?: () => Record<string, unknown>;
  saveConfigFn?: (patch: Record<string, unknown>) => void;
  loadCatalogFn?: () => CatalogItem[];
  scanInstalledFn?: () => Promise<{ success?: boolean; programs?: InstalledApp[]; error?: string }>;
  checkWebVersionsFn?: () => Promise<{ success?: boolean; count?: number; error?: string }>;
  loadIgnoredFn?: () => { entries?: IgnoreEntry[] };
  listProvidersFn?: () => BackgroundProviderInfoLike[] | { providers?: BackgroundProviderInfoLike[] };
  getAccessPolicyFn?: () => { accessPolicy?: AccessPolicy | null; isAdmin?: boolean };
  isProcessElevatedFn?: () => Promise<boolean>;
  enqueueUpdatesFn?: (
    items: readonly Record<string, unknown>[],
    opts?: { silent?: boolean; skipAutoAdminPrompt?: boolean }
  ) => Promise<{ success?: boolean; added?: number }>;
  getQueueStateFn?: () => { isRunning?: boolean };
  waitForQueueIdleFn?: () => Promise<{
    completedCount?: number;
    failedCount?: number;
    history?: Array<{ status?: string; itemId?: string }>;
  }>;
  resolveIconPathFn?: () => string;
  NotificationClass?: NotificationConstructorLike | null;
  sendNotificationFn?: (opts: SendNotificationParams) => unknown;
  nowFn?: () => number;
  setIntervalFn?: (fn: () => void, ms: number) => TimerHandleLike;
  clearIntervalFn?: (handle: TimerHandleLike) => void;
  setTimeoutFn?: (fn: () => void, ms: number) => TimerHandleLike;
  clearTimeoutFn?: (handle: TimerHandleLike) => void;
  tFn?: TranslateFn | null;
  onStatusChange?: (status: BackgroundUpdaterStatus) => void;
  onOpenUpdatesTab?: () => void;
}

export interface BackgroundUpdaterService {
  configure: (options?: ConfigureBackgroundUpdaterOptions) => void;
  init: (opts?: { startedInTray?: boolean }) => Promise<BackgroundUpdaterStatus>;
  reloadSchedule: (opts?: { runInitialDelay?: boolean }) => void;
  runCheck: (opts?: { manual?: boolean }) => Promise<BackgroundUpdateCheckResult>;
  getStatus: () => BackgroundUpdaterStatus;
  setAvailableUpdateCount: (count: number) => BackgroundUpdaterStatus;
  setAutoUpdatePaused: (paused: boolean) => BackgroundUpdaterStatus;
  toggleAutoUpdatePaused: () => BackgroundUpdaterStatus;
  stop: () => void;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function defaultSendNotification({
  title,
  body,
  iconPath = '',
  onClick = null,
  NotificationClass = null,
}: SendNotificationParams & {
  NotificationClass?: NotificationConstructorLike | null;
}): NotificationInstanceLike | null {
  if (!NotificationClass) return null;
  if (typeof NotificationClass.isSupported === 'function' && !NotificationClass.isSupported()) {
    return null;
  }
  try {
    const notif = new NotificationClass({
      title,
      body,
      ...(iconPath ? { icon: iconPath } : {}),
    });
    if (typeof onClick === 'function' && typeof notif.on === 'function') {
      notif.on('click', () => {
        try {
          onClick();
        } catch {
          // Ignorieren
        }
      });
    }
    notif.show();
    return notif;
  } catch {
    return null;
  }
}

/**
 * Erzeugt den Service fuer periodische Hintergrund-Update-Checks, Benachrichtigungen
 * und den erhoehten Silent-Auto-Update-Modus.
 */
export function createBackgroundUpdater(deps: CreateBackgroundUpdaterDeps = {}): BackgroundUpdaterService {
  const getConfigFn: () => Record<string, unknown> =
    typeof deps.getConfigFn === 'function' ? deps.getConfigFn : () => ({});
  const saveConfigFn: (patch: Record<string, unknown>) => void =
    typeof deps.saveConfigFn === 'function' ? deps.saveConfigFn : () => {};
  const loadCatalogFn = typeof deps.loadCatalogFn === 'function' ? deps.loadCatalogFn : () => [];
  const scanInstalledFn: NonNullable<CreateBackgroundUpdaterDeps['scanInstalledFn']> =
    typeof deps.scanInstalledFn === 'function' ? deps.scanInstalledFn : async () => ({ success: true, programs: [] });
  const checkWebVersionsFn: NonNullable<CreateBackgroundUpdaterDeps['checkWebVersionsFn']> =
    typeof deps.checkWebVersionsFn === 'function' ? deps.checkWebVersionsFn : async () => ({ success: true, count: 0 });
  const loadIgnoredFn: NonNullable<CreateBackgroundUpdaterDeps['loadIgnoredFn']> =
    typeof deps.loadIgnoredFn === 'function' ? deps.loadIgnoredFn : () => ({ entries: [] });
  const listProvidersFn: NonNullable<CreateBackgroundUpdaterDeps['listProvidersFn']> =
    typeof deps.listProvidersFn === 'function' ? deps.listProvidersFn : () => [];
  const getAccessPolicyFn: NonNullable<CreateBackgroundUpdaterDeps['getAccessPolicyFn']> =
    typeof deps.getAccessPolicyFn === 'function'
      ? deps.getAccessPolicyFn
      : () => ({ accessPolicy: null, isAdmin: false });
  const isProcessElevatedFn =
    typeof deps.isProcessElevatedFn === 'function' ? deps.isProcessElevatedFn : async () => false;
  const enqueueUpdatesFn: NonNullable<CreateBackgroundUpdaterDeps['enqueueUpdatesFn']> =
    typeof deps.enqueueUpdatesFn === 'function' ? deps.enqueueUpdatesFn : async () => ({ success: true, added: 0 });
  const getQueueStateFn: NonNullable<CreateBackgroundUpdaterDeps['getQueueStateFn']> =
    typeof deps.getQueueStateFn === 'function' ? deps.getQueueStateFn : () => ({ isRunning: false });
  const waitForQueueIdleFn: NonNullable<CreateBackgroundUpdaterDeps['waitForQueueIdleFn']> =
    typeof deps.waitForQueueIdleFn === 'function'
      ? deps.waitForQueueIdleFn
      : async () => ({ completedCount: 0, failedCount: 0, history: [] });
  const resolveIconPathFn = typeof deps.resolveIconPathFn === 'function' ? deps.resolveIconPathFn : () => '';
  const NotificationClass = deps.NotificationClass ?? null;
  const sendNotificationFn: (opts: SendNotificationParams) => unknown =
    typeof deps.sendNotificationFn === 'function'
      ? deps.sendNotificationFn
      : (opts) => defaultSendNotification({ ...opts, NotificationClass });
  const nowFn = typeof deps.nowFn === 'function' ? deps.nowFn : () => Date.now();
  const setIntervalFn: (fn: () => void, ms: number) => TimerHandleLike =
    typeof deps.setIntervalFn === 'function' ? deps.setIntervalFn : (fn, ms) => setInterval(fn, ms);
  const clearIntervalFn: (handle: TimerHandleLike) => void =
    typeof deps.clearIntervalFn === 'function'
      ? deps.clearIntervalFn
      : (handle) => clearInterval(handle as ReturnType<typeof setInterval>);
  const setTimeoutFn: (fn: () => void, ms: number) => TimerHandleLike =
    typeof deps.setTimeoutFn === 'function' ? deps.setTimeoutFn : (fn, ms) => setTimeout(fn, ms);
  const clearTimeoutFn: (handle: TimerHandleLike) => void =
    typeof deps.clearTimeoutFn === 'function'
      ? deps.clearTimeoutFn
      : (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>);
  const tFn = typeof deps.tFn === 'function' ? deps.tFn : null;

  function tr(key: string, params: Record<string, unknown>, fallback: string): string {
    if (tFn) {
      const translated = tFn(key, params);
      if (typeof translated === 'string' && translated && translated !== key) {
        return translated;
      }
    }
    return fallback;
  }

  let onStatusChange: ((status: BackgroundUpdaterStatus) => void) | null =
    typeof deps.onStatusChange === 'function' ? deps.onStatusChange : null;
  let onOpenUpdatesTab: (() => void) | null =
    typeof deps.onOpenUpdatesTab === 'function' ? deps.onOpenUpdatesTab : null;

  let isChecking = false;
  let autoUpdatePaused = false;
  let lastCheckAt = 0;
  let nextCheckAt = 0;
  let availableUpdateCount = 0;
  let lastError = '';
  let lastAutoUpdatedCount = 0;
  let lastElevatedState = false;
  let intervalTimer: TimerHandleLike | null = null;
  let startupTimer: TimerHandleLike | null = null;

  function readNormalizedConfig(): {
    raw: Record<string, unknown>;
    bg: ReturnType<typeof normalizeBackgroundSettings>;
  } {
    const raw: Record<string, unknown> = getConfigFn() ?? {};
    return {
      raw,
      bg: normalizeBackgroundSettings(raw),
    };
  }

  function getStatus(): BackgroundUpdaterStatus {
    const { bg } = readNormalizedConfig();
    return {
      isChecking,
      autoUpdateEnabled: bg.autoUpdateEnabled,
      autoUpdatePaused,
      autoUpdateActive: bg.autoUpdateEnabled && !autoUpdatePaused && lastElevatedState,
      isElevated: lastElevatedState,
      backgroundCheckEnabled: bg.backgroundCheckEnabled,
      backgroundCheckIntervalMinutes: bg.backgroundCheckIntervalMinutes,
      lastCheckAt,
      nextCheckAt,
      availableUpdateCount,
      lastAutoUpdatedCount,
      lastError,
    };
  }

  function emitStatus(): void {
    if (typeof onStatusChange === 'function') {
      try {
        onStatusChange(getStatus());
      } catch {
        // Listener-Fehler isolieren
      }
    }
  }

  function clearTimers(): void {
    if (intervalTimer) {
      clearIntervalFn(intervalTimer);
      intervalTimer = null;
    }
    if (startupTimer) {
      clearTimeoutFn(startupTimer);
      startupTimer = null;
    }
    nextCheckAt = 0;
  }

  function reloadSchedule({ runInitialDelay = false }: { runInitialDelay?: boolean } = {}): void {
    clearTimers();
    const { bg } = readNormalizedConfig();
    if (bg.backgroundCheckEnabled) {
      const intervalMs = bg.backgroundCheckIntervalMinutes * 60_000;
      nextCheckAt = nowFn() + intervalMs;
      intervalTimer = setIntervalFn(() => {
        nextCheckAt = nowFn() + intervalMs;
        void runCheck({ manual: false });
      }, intervalMs);
      intervalTimer?.unref?.();

      if (runInitialDelay) {
        startupTimer = setTimeoutFn(() => {
          startupTimer = null;
          void runCheck({ manual: false });
        }, INITIAL_STARTUP_CHECK_DELAY_MS);
        startupTimer?.unref?.();
      }
    }
    emitStatus();
  }

  function configure(options: ConfigureBackgroundUpdaterOptions = {}): void {
    if (typeof options.onStatusChange === 'function') {
      onStatusChange = options.onStatusChange;
    }
    if (typeof options.onOpenUpdatesTab === 'function') {
      onOpenUpdatesTab = options.onOpenUpdatesTab;
    }
  }

  function setAutoUpdatePaused(paused: boolean): BackgroundUpdaterStatus {
    autoUpdatePaused = Boolean(paused);
    emitStatus();
    return getStatus();
  }

  function toggleAutoUpdatePaused(): BackgroundUpdaterStatus {
    return setAutoUpdatePaused(!autoUpdatePaused);
  }

  function buildQueuePayload(
    item: UnifiedPackage,
    statusObj: PackageStatus,
    targetVersion: string,
    archiveSaveMode: unknown
  ): Record<string, unknown> {
    return {
      id: item.id,
      itemId: item.id,
      name: item.name,
      icon: item.icon || null,
      fromVersion: statusObj.localVersion || item.installedVersion || '',
      toVersion: targetVersion || statusObj.webVersion || statusObj.archiveVersion || '',
      source: item.inArchive ? 'archive' : item.packageManager || 'winget',
      inArchive: Boolean(item.inArchive),
      isInstalled: Boolean(item.isInstalled),
      packageManager: item.packageManager || (item.wingetId ? 'winget' : ''),
      packageId: item.packageId || item.wingetId || '',
      wingetId: item.wingetId || '',
      publisher: item.publisher || '',
      hasWebUpdate: Boolean(statusObj.hasWebUpdate),
      hasArchiveUpdate: Boolean(statusObj.hasArchiveUpdate),
      installMode: item.installMode || 'interactive',
      archiveSaveSpec: !item.inArchive ? { saveMode: archiveSaveMode === 'auto-id' ? 'auto-id' : 'none' } : null,
      pinnedProvider: item.pinnedProvider || null,
      lockedToOriginProvider: item.activeProviderResolution?.lockedToOriginProvider || null,
      activeProviderResolution: item.activeProviderResolution ? { ...item.activeProviderResolution } : null,
      providerBindings: Array.isArray(item.providerBindings) ? item.providerBindings : [],
    };
  }

  function formatUpdatesAvailableBody(
    newUpdates: readonly { item?: { name?: string | null; packageId?: string | null }; targetVersion?: string }[]
  ): string {
    const count = newUpdates.length;
    const fallbackName = tr('notifications.fallbackProgramName', {}, 'Program');
    const previewNames = newUpdates
      .slice(0, 3)
      .map((u) => {
        const name = String(u.item?.name || u.item?.packageId || fallbackName).trim();
        return u.targetVersion ? `${name} (v${u.targetVersion})` : name;
      })
      .join(', ');
    if (count === 1) {
      return tr(
        'notifications.updatesAvailableOne',
        { items: previewNames },
        `1 new update available: ${previewNames}`
      );
    }
    const suffix =
      count > 3 ? tr('notifications.updatesAvailableMoreSuffix', { count: count - 3 }, ` + ${count - 3} more`) : '';
    return tr(
      'notifications.updatesAvailableMany',
      { count, items: previewNames, suffix },
      `${count} new updates available: ${previewNames}${suffix}`
    );
  }

  async function runCheck({ manual = false }: { manual?: boolean } = {}): Promise<BackgroundUpdateCheckResult> {
    if (isChecking) {
      return { success: false, alreadyRunning: true, status: getStatus() };
    }

    isChecking = true;
    lastError = '';
    lastAutoUpdatedCount = 0;
    emitStatus();

    try {
      const [pcRes] = await Promise.all([
        Promise.resolve()
          .then(() => scanInstalledFn())
          .catch((err: unknown) => ({
            success: false,
            programs: [] as InstalledApp[],
            error: getErrorMessage(err, ''),
          })),
        Promise.resolve()
          .then(() => checkWebVersionsFn())
          .catch((err: unknown) => ({ success: false, error: getErrorMessage(err, '') })),
      ]);

      const { raw: cfg, bg } = readNormalizedConfig();
      const catalogItems = loadCatalogFn() || [];
      const installedApps = Array.isArray(pcRes?.programs) ? pcRes.programs : [];
      const depth = typeof cfg.versionCompareDepth === 'number' ? cfg.versionCompareDepth : 3;
      const packages = buildUnifiedPackages({
        catalogItems,
        installedApps,
        providerPriority: Array.isArray(cfg.providerPriority) ? (cfg.providerPriority as string[]) : [],
        multiProviderStrategy: typeof cfg.multiProviderStrategy === 'string' ? cfg.multiProviderStrategy : undefined,
        strictOriginLock: typeof cfg.strictOriginLock === 'boolean' ? cfg.strictOriginLock : undefined,
        enabledProviders: Array.isArray(cfg.enabledProviders) ? (cfg.enabledProviders as string[]) : null,
        versionCompareDepth: depth,
      });

      const ignoredRes = loadIgnoredFn() || {};
      const ignoredUpdates = Array.isArray(ignoredRes.entries) ? ignoredRes.entries : [];
      const policyRes = getAccessPolicyFn() || {};
      const accessPolicy = policyRes.accessPolicy || null;
      const isAdminAuthenticated = Boolean(policyRes.isAdmin);
      const visibleHiddenCats = Array.isArray(cfg.visibleHiddenCats) ? (cfg.visibleHiddenCats as string[]) : [];
      const providersRaw = listProvidersFn();
      const providersList: BackgroundProviderInfoLike[] = Array.isArray(providersRaw)
        ? providersRaw
        : Array.isArray(providersRaw?.providers)
          ? providersRaw.providers
          : [];
      const providerById = new Map(
        providersList.filter((p) => Boolean(p?.id)).map((p) => [String(p.id).trim().toLowerCase(), p])
      );
      const isProviderUsable = (providerId: string): boolean => {
        if (!providerId || providerById.size === 0) return true;
        const provider = providerById.get(String(providerId).trim().toLowerCase());
        return provider ? isProviderUsableInUi(provider) : true;
      };

      const visibleUpdates: Array<{ item: UnifiedPackage; status: PackageStatus; targetVersion: string }> = [];
      for (const item of packages) {
        if (!isPackageVisible(item, visibleHiddenCats)) continue;
        if (!item.inArchive && item.origin === 'pc' && item.packageManager && !isProviderUsable(item.packageManager)) {
          continue;
        }
        const st = getPackageStatus(item, { versionCompareDepth: depth, ignoredUpdates });
        if (!matchesUpdateScope(item, st, DEFAULT_UPDATE_SCOPE)) continue;
        if (!evaluatePackagePolicy(item, 'update', accessPolicy, isAdminAuthenticated).visible) continue;
        visibleUpdates.push({
          item,
          status: st,
          targetVersion: st.targetUpdateVersion || st.webVersion || st.archiveVersion || '',
        });
      }

      lastElevatedState = Boolean(await isProcessElevatedFn());
      let remainingUpdates = [...visibleUpdates];
      let autoUpdatedCount = 0;
      let autoFailedCount = 0;

      if (bg.autoUpdateEnabled && !autoUpdatePaused && lastElevatedState && visibleUpdates.length > 0) {
        const queueState = getQueueStateFn();
        if (!queueState?.isRunning) {
          const { eligible } = filterAutoUpdateCandidates(visibleUpdates, {
            isElevated: lastElevatedState,
            autoUpdateEnabled: bg.autoUpdateEnabled,
            autoUpdatePaused,
            autoUpdateListType: bg.autoUpdateListType,
            autoUpdateEntries: bg.autoUpdateEntries,
            ignoredUpdates,
            accessPolicy,
            isAdminAuthenticated,
          });

          if (eligible.length > 0) {
            const eligibleById = new Map(visibleUpdates.map((u) => [u.item.id, u]));
            const queueItems = eligible.map(({ item, targetVersion }) => {
              const full = eligibleById.get(item.id);
              const st = full?.status || getPackageStatus(item, { versionCompareDepth: depth, ignoredUpdates });
              const effectiveSaveMode = hasConfiguredArchive(cfg) ? cfg.archiveSaveMode : 'none';
              return buildQueuePayload(item, st, targetVersion || '', effectiveSaveMode);
            });

            const enqRes = await enqueueUpdatesFn(queueItems, {
              silent: true,
              skipAutoAdminPrompt: true,
            });

            if ((enqRes?.added ?? 0) > 0) {
              const finalState = await waitForQueueIdleFn();
              autoUpdatedCount = Number(finalState?.completedCount) || 0;
              autoFailedCount = Number(finalState?.failedCount) || 0;
              lastAutoUpdatedCount = autoUpdatedCount;

              const doneItemIds = new Set(
                (Array.isArray(finalState?.history) ? finalState.history : [])
                  .filter((h): h is { status: string; itemId: string } => h?.status === 'done' && Boolean(h.itemId))
                  .map((h) => h.itemId)
              );
              remainingUpdates = remainingUpdates.filter((u) => !u.item.id || !doneItemIds.has(u.item.id));

              if (autoUpdatedCount > 0) {
                const countLabel =
                  autoUpdatedCount === 1
                    ? tr('notifications.autoUpdateBodyOne', {}, '1 program updated automatically.')
                    : tr(
                        'notifications.autoUpdateBodyMany',
                        { count: autoUpdatedCount },
                        `${autoUpdatedCount} programs updated automatically.`
                      );
                const failSuffix =
                  autoFailedCount > 0
                    ? tr(
                        'notifications.autoUpdateFailedSuffix',
                        { count: autoFailedCount },
                        ` (${autoFailedCount} failed)`
                      )
                    : '';
                sendNotificationFn({
                  title: tr('notifications.autoUpdateTitle', {}, 'Software Catalog - Auto-Update'),
                  body: `${countLabel}${failSuffix}`,
                  iconPath: resolveIconPathFn(),
                  onClick: () => onOpenUpdatesTab?.(),
                });
              }
            }
          }
        }
      }

      availableUpdateCount = remainingUpdates.length;

      if (bg.notifyOnUpdates) {
        const prevNotified =
          cfg.notifiedUpdateVersions &&
          typeof cfg.notifiedUpdateVersions === 'object' &&
          !Array.isArray(cfg.notifiedUpdateVersions)
            ? (cfg.notifiedUpdateVersions as Record<string, string>)
            : {};
        const delta = computeNotificationDelta(remainingUpdates, prevNotified);
        if (delta.changed) {
          saveConfigFn({ notifiedUpdateVersions: delta.nextNotifiedVersions });
        }
        if (delta.newUpdates.length > 0) {
          sendNotificationFn({
            title: tr('notifications.updatesAvailableTitle', {}, 'Software Catalog - Updates available'),
            body: formatUpdatesAvailableBody(delta.newUpdates),
            iconPath: resolveIconPathFn(),
            onClick: () => onOpenUpdatesTab?.(),
          });
        }
      }

      lastCheckAt = nowFn();
      return {
        success: true,
        manual,
        updateCount: availableUpdateCount,
        autoUpdatedCount,
        autoFailedCount,
        status: getStatus(),
      };
    } catch (err: unknown) {
      lastError = getErrorMessage(
        err,
        tr('notifications.backgroundCheckFailed', {}, 'Background update check failed.')
      );
      return { success: false, error: lastError, status: getStatus() };
    } finally {
      isChecking = false;
      emitStatus();
    }
  }

  async function init({ startedInTray = false }: { startedInTray?: boolean } = {}): Promise<BackgroundUpdaterStatus> {
    lastElevatedState = Boolean(await isProcessElevatedFn());
    const { bg } = readNormalizedConfig();
    reloadSchedule({ runInitialDelay: bg.backgroundCheckEnabled || startedInTray });
    return getStatus();
  }

  function setAvailableUpdateCount(count: number): BackgroundUpdaterStatus {
    const nextCount = Number.isFinite(Number(count)) ? Math.max(0, Math.trunc(Number(count))) : 0;
    if (nextCount === availableUpdateCount) return getStatus();
    availableUpdateCount = nextCount;
    emitStatus();
    return getStatus();
  }

  function stop(): void {
    clearTimers();
  }

  return {
    configure,
    init,
    reloadSchedule,
    runCheck,
    getStatus,
    setAvailableUpdateCount,
    setAutoUpdatePaused,
    toggleAutoUpdatePaused,
    stop,
  };
}
