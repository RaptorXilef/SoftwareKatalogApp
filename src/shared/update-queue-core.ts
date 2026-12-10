import { detectAdwareSignals, type InstallMode, normalizeInstallMode, type TranslateFn } from './installer-logic.ts';
import { FORCE_CANCEL_RELEASE_MS, type InstallerWatchMeta } from './installer-watch-logic.ts';
import type { ActiveProviderResolutionSummary, ProviderBindingLike } from './multi-provider-logic.ts';

type UpdateQueueExecutionMode = 'interactive' | 'silent';
type UpdateQueueItemStatus = 'pending' | 'running' | 'done' | 'failed' | 'canceled';

interface QueueArchiveSaveSpec {
  saveMode?: string;
  targetDir?: string;
  collisionMode?: string;
  [key: string]: unknown;
}

type QueueProviderResolution =
  | ActiveProviderResolutionSummary
  | {
      lockedToOriginProvider?: string | null;
      [key: string]: unknown;
    };

type QueueProviderBinding = ProviderBindingLike;

export interface UpdateQueueItemInput {
  itemId?: string | null;
  id?: string | null;
  name?: string | null;
  icon?: string | null;
  fromVersion?: string | null;
  installedVersion?: string | null;
  toVersion?: string | null;
  availableVersion?: string | null;
  webVersion?: string | null;
  source?: string | null;
  publisher?: string | null;
  installMode?: InstallMode | string | null;
  interactiveRequired?: boolean;
  forceSilent?: boolean;
  uninstallFirst?: boolean;
  uninstallBeforeUpdate?: boolean;
  uninstallString?: string | null;
  quietUninstallString?: string | null;
  inArchive?: boolean;
  isInstalled?: boolean;
  packageManager?: string | null;
  packageId?: string | null;
  wingetId?: string | null;
  hasWebUpdate?: boolean;
  hasArchiveUpdate?: boolean;
  archiveSaveSpec?: QueueArchiveSaveSpec | null;
  pinnedProvider?: string | null;
  lockedToOriginProvider?: string | null;
  activeProviderResolution?: QueueProviderResolution | null;
  providerBindings?: ReadonlyArray<QueueProviderBinding> | null;
}

export interface UpdateQueueEntry {
  queueId: string;
  itemId: string;
  name: string;
  icon: string | null;
  fromVersion: string;
  toVersion: string;
  mode: UpdateQueueExecutionMode;
  source: string;
  status: UpdateQueueItemStatus;
  detail: string;
  interactiveRequired: boolean;
  uninstallFirst: boolean;
  uninstallBeforeUpdate: boolean;
  uninstallString: string;
  quietUninstallString: string;
  inArchive: boolean;
  isInstalled: boolean;
  packageManager: string;
  packageId: string;
  hasWebUpdate: boolean;
  hasArchiveUpdate: boolean;
  installMode: InstallMode;
  forceSilent: boolean;
  archiveSaveSpec: QueueArchiveSaveSpec | null;
  pinnedProvider: string | null;
  lockedToOriginProvider: string | null;
  activeProviderResolution: QueueProviderResolution | null;
  providerBindings: QueueProviderBinding[];
  waitingForInstaller?: boolean;
  canVerifyManually?: boolean;
  stalledHint?: boolean;
  installerWaitingSince?: number | null;
}

export interface UpdateQueueState {
  queue: UpdateQueueEntry[];
  history: UpdateQueueEntry[];
  activeCount: number;
  pendingCount: number;
  completedCount: number;
  failedCount: number;
  canceledCount: number;
  isRunning: boolean;
}

interface UpdateQueueDrainedSummary {
  completed: number;
  failed: number;
  canceled: number;
  state: UpdateQueueState;
}

type UpdateQueueProgressMeta = Partial<InstallerWatchMeta>;

export interface UpdateQueueExecutorContext {
  signal: AbortSignal;
  confirmFinishedSignal?: AbortSignal;
  onProgress: (pct: number | null, detailText?: string, meta?: UpdateQueueProgressMeta) => void;
}

export interface UpdateQueueExecutionResult {
  success?: boolean;
  canceled?: boolean;
  manualVerify?: boolean;
  verified?: boolean;
  newVersion?: string | null;
  detail?: string;
  error?: string;
  [key: string]: unknown;
}

type UpdateQueueExecutor = (
  entry: UpdateQueueEntry,
  context: UpdateQueueExecutorContext
) => Promise<UpdateQueueExecutionResult | null | undefined> | UpdateQueueExecutionResult | null | undefined;

export interface UpdateQueueManagerOptions {
  executor?: UpdateQueueExecutor | null;
  onUpdate?: ((state: UpdateQueueState) => void) | null;
  onItemFinished?: ((entry: UpdateQueueEntry, state: UpdateQueueState) => void) | null;
  onQueueDrained?: ((summary: UpdateQueueDrainedSummary) => void) | null;
  generateId?: () => string;
  forceCancelReleaseMs?: number;
  t?: TranslateFn | null;
}

export interface EnqueueUpdatesOptions {
  silent?: boolean;
  forceInteractive?: boolean;
  uninstallFirst?: boolean;
  uninstallBeforeUpdate?: boolean;
}

export interface EnqueueUpdatesResult {
  success: true;
  added: number;
  skippedDuplicates: number;
  state: UpdateQueueState;
}

export type ReorderQueueResult =
  | { success: true; state: UpdateQueueState }
  | { success: false; error: string; state: UpdateQueueState };

export type CancelQueueItemResult =
  | { success: true; canceledActive: boolean; state: UpdateQueueState }
  | { success: false; error: string; state: UpdateQueueState };

export interface CancelAllQueueResult {
  success: true;
  state: UpdateQueueState;
}

export type ConfirmQueueInstallerResult =
  | { success: true; state: UpdateQueueState }
  | { success: false; error: string; state: UpdateQueueState };

export interface UpdateQueueManager {
  enqueueUpdates(
    items?: ReadonlyArray<UpdateQueueItemInput | null | undefined>,
    options?: EnqueueUpdatesOptions
  ): EnqueueUpdatesResult;
  reorderQueue(fromIndex: number, toIndex: number): ReorderQueueResult;
  cancelQueueItem(queueId: string): CancelQueueItemResult;
  cancelAllQueue(): CancelAllQueueResult;
  confirmActiveInstallerFinished(queueId?: string): ConfirmQueueInstallerResult;
  getQueueState(): UpdateQueueState;
  waitUntilIdle(): Promise<UpdateQueueState>;
}

interface NormalizeQueueItemOptions extends EnqueueUpdatesOptions {
  generateId?: () => string;
  t?: TranslateFn | null;
}

const MAX_HISTORY = 30;

function tr(
  translateFn: TranslateFn | null | undefined,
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

function defaultGenerateId(): string {
  return String(globalThis.crypto.randomUUID());
}

function getErrorName(err: unknown): string {
  if (err && typeof err === 'object' && 'name' in err) {
    return String((err as { name?: unknown }).name || '');
  }
  return '';
}

function getErrorMessage(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message?: unknown }).message || '');
  }
  return '';
}

function normalizeQueueItem(
  raw: UpdateQueueItemInput | null | undefined,
  {
    silent = false,
    forceInteractive = false,
    uninstallFirst = false,
    uninstallBeforeUpdate = false,
    generateId = defaultGenerateId,
    t = null,
  }: NormalizeQueueItemOptions = {}
): UpdateQueueEntry {
  const itemId = String(raw?.itemId || raw?.id || '').trim();
  const name = String(raw?.name || itemId || 'Unbekannt').trim();
  const installMode = normalizeInstallMode(raw?.installMode);
  const packageId = String(raw?.packageId || raw?.wingetId || '').trim();
  const adwareSignal = detectAdwareSignals({
    name,
    packageId,
    publisher: raw?.publisher || '',
  });

  const interactiveRequired =
    installMode === 'interactive-required' ||
    Boolean(raw?.interactiveRequired) ||
    (installMode !== 'silent' && adwareSignal.flagged);
  const forceSilent = Boolean(raw?.forceSilent);
  const reinstallClean = Boolean(
    uninstallFirst || uninstallBeforeUpdate || raw?.uninstallFirst || raw?.uninstallBeforeUpdate
  );

  let mode: UpdateQueueExecutionMode;
  if (interactiveRequired) {
    mode = 'interactive';
  } else if (forceSilent || silent === true) {
    mode = 'silent';
  } else if (forceInteractive) {
    mode = 'interactive';
  } else {
    mode = installMode === 'silent' ? 'silent' : 'interactive';
  }

  let detail = `🖱️ ${tr(t, 'queue.waitingInteractive', {}, 'Wartend (Interaktiv)')}`;
  if (reinstallClean) {
    if (interactiveRequired) {
      detail = `🛡️ ${tr(t, 'queue.waitingUninstallProtected', {}, 'Wartend (Adware-Schutz: Deinstallieren -> Interaktiv)')}`;
    } else if (mode === 'silent') {
      detail = `⚡ ${tr(t, 'queue.waitingUninstallSilent', {}, 'Wartend (Deinstallieren -> Silent neu installieren)')}`;
    } else {
      detail = `🔄 ${tr(t, 'queue.waitingUninstallInteractive', {}, 'Wartend (Deinstallieren -> Interaktiv neu installieren)')}`;
    }
  } else if (interactiveRequired) {
    detail = `🛡️ ${tr(t, 'queue.waitingProtected', {}, 'Wartend (Adware-Schutz: Interaktiv)')}`;
  } else if (mode === 'silent') {
    detail = `⚡ ${tr(t, 'queue.waitingSilent', {}, 'Wartend (Silent)')}`;
  }

  return {
    queueId: String(generateId()),
    itemId,
    name,
    icon: raw?.icon || null,
    fromVersion: String(raw?.fromVersion || raw?.installedVersion || '').trim(),
    toVersion: String(raw?.toVersion || raw?.availableVersion || raw?.webVersion || '').trim(),
    mode,
    source: String(raw?.source || (raw?.inArchive ? 'archive' : raw?.packageManager || 'winget')).trim(),
    status: 'pending',
    detail,
    interactiveRequired,
    uninstallFirst: reinstallClean,
    uninstallBeforeUpdate: reinstallClean,
    uninstallString: String(raw?.uninstallString || '').trim(),
    quietUninstallString: String(raw?.quietUninstallString || '').trim(),
    inArchive: Boolean(raw?.inArchive),
    isInstalled: Boolean(raw?.isInstalled),
    packageManager: String(raw?.packageManager || (raw?.wingetId ? 'winget' : '')).trim(),
    packageId,
    hasWebUpdate: Boolean(raw?.hasWebUpdate),
    hasArchiveUpdate: Boolean(raw?.hasArchiveUpdate),
    installMode,
    forceSilent,
    archiveSaveSpec: raw?.archiveSaveSpec || null,
    pinnedProvider: raw?.pinnedProvider || null,
    lockedToOriginProvider:
      raw?.lockedToOriginProvider || raw?.activeProviderResolution?.lockedToOriginProvider || null,
    activeProviderResolution: raw?.activeProviderResolution ? { ...raw.activeProviderResolution } : null,
    providerBindings: Array.isArray(raw?.providerBindings) ? raw.providerBindings.map((b) => ({ ...b })) : [],
    waitingForInstaller: false,
    canVerifyManually: false,
    stalledHint: false,
    installerWaitingSince: null,
  };
}

function cloneEntry(entry: UpdateQueueEntry): UpdateQueueEntry {
  return {
    ...entry,
    archiveSaveSpec: entry.archiveSaveSpec ? { ...entry.archiveSaveSpec } : null,
    activeProviderResolution: entry.activeProviderResolution ? { ...entry.activeProviderResolution } : null,
    providerBindings: Array.isArray(entry.providerBindings) ? entry.providerBindings.map((b) => ({ ...b })) : [],
  };
}

/**
 * Erzeugt einen streng sequentiellen Update-Queue-Manager mit Abbruch-, Reorder- und Adware-Schutz-Logik.
 */
export function createUpdateQueueManager({
  executor = null,
  onUpdate = null,
  onItemFinished = null,
  onQueueDrained = null,
  generateId = defaultGenerateId,
  forceCancelReleaseMs = FORCE_CANCEL_RELEASE_MS,
  t = null,
}: UpdateQueueManagerOptions = {}): UpdateQueueManager {
  const queue: UpdateQueueEntry[] = [];
  const history: UpdateQueueEntry[] = [];
  let isProcessing = false;
  let activeController: AbortController | null = null;
  let activeConfirmController: AbortController | null = null;
  let cancelAllRequested = false;
  let completedCount = 0;
  let failedCount = 0;
  let canceledCount = 0;
  const idleWaiters: Array<(state: UpdateQueueState) => void> = [];
  const effectiveForceCancelMs =
    typeof forceCancelReleaseMs === 'number' && Number.isFinite(forceCancelReleaseMs) && forceCancelReleaseMs > 0
      ? Math.trunc(forceCancelReleaseMs)
      : FORCE_CANCEL_RELEASE_MS;

  const getQueueState = (): UpdateQueueState => {
    const activeCount = queue[0]?.status === 'running' ? 1 : 0;
    const pendingCount = Math.max(0, queue.length - activeCount);
    return {
      queue: queue.map(cloneEntry),
      history: history.map(cloneEntry),
      activeCount,
      pendingCount,
      completedCount,
      failedCount,
      canceledCount,
      isRunning: isProcessing || activeCount > 0,
    };
  };

  const emitUpdate = (): void => {
    onUpdate?.(getQueueState());
  };

  const pushHistory = (entry: UpdateQueueEntry): void => {
    history.push(cloneEntry(entry));
    if (history.length > MAX_HISTORY) {
      history.splice(0, history.length - MAX_HISTORY);
    }
  };

  const resolveIdleWaiters = (): void => {
    if (isProcessing || queue.length > 0) return;
    while (idleWaiters.length > 0) {
      const resolve = idleWaiters.shift();
      resolve?.(getQueueState());
    }
  };

  const processQueue = async (): Promise<void> => {
    if (isProcessing) return;
    isProcessing = true;
    cancelAllRequested = false;

    try {
      while (queue.length > 0) {
        if (cancelAllRequested) break;

        const current = queue[0];
        if (!current) break;

        const controller = new AbortController();
        const confirmController = new AbortController();
        activeController = controller;
        activeConfirmController = confirmController;

        current.status = 'running';
        current.waitingForInstaller = false;
        current.canVerifyManually = false;
        current.stalledHint = false;
        current.installerWaitingSince = null;
        current.detail = current.uninstallFirst
          ? current.mode === 'silent'
            ? `🗑️ ${tr(t, 'queue.runningUninstallSilent', {}, 'Deinstalliere & installiere still neu...')}`
            : `🗑️ ${tr(t, 'queue.runningUninstallInteractive', {}, 'Deinstalliere & installiere neu...')}`
          : current.mode === 'silent'
            ? `⚡ ${tr(t, 'queue.runningSilent', {}, 'Wird still aktualisiert...')}`
            : current.interactiveRequired
              ? `🛡️ ${tr(t, 'queue.runningProtected', {}, 'Interaktive Installation (Adware-Schutz)...')}`
              : `🖱️ ${tr(t, 'queue.runningInteractive', {}, 'Interaktiver Installer läuft...')}`;
        emitUpdate();

        let result: UpdateQueueExecutionResult | null | undefined = null;
        let execError: unknown = null;
        let entrySettled = false;
        let forceReleaseTimer: ReturnType<typeof setTimeout> | null = null;
        let onAbortForceRelease: (() => void) | null = null;

        try {
          if (typeof executor === 'function') {
            let execPromise: Promise<UpdateQueueExecutionResult | null | undefined>;
            try {
              execPromise = Promise.resolve(
                executor(cloneEntry(current), {
                  signal: controller.signal,
                  confirmFinishedSignal: confirmController.signal,
                  onProgress: (_pct, detailText, meta) => {
                    if (entrySettled || queue[0]?.queueId !== current.queueId || controller.signal.aborted) {
                      return;
                    }
                    let changed = false;
                    if (detailText) {
                      current.detail = String(detailText);
                      changed = true;
                    }
                    if (meta && typeof meta === 'object') {
                      if (meta.waitingForInstaller !== undefined) {
                        current.waitingForInstaller = Boolean(meta.waitingForInstaller);
                        changed = true;
                      }
                      if (meta.canVerifyManually !== undefined) {
                        current.canVerifyManually = Boolean(meta.canVerifyManually);
                        changed = true;
                      }
                      if (meta.stalledHint !== undefined) {
                        current.stalledHint = Boolean(meta.stalledHint);
                        changed = true;
                      }
                      if (meta.installerWaitingSince !== undefined) {
                        current.installerWaitingSince = meta.installerWaitingSince;
                        changed = true;
                      }
                    }
                    if (changed) {
                      emitUpdate();
                    }
                  },
                })
              );
            } catch (syncErr) {
              execPromise = Promise.reject(syncErr);
            }

            // Prevent unhandled rejections if force-release moves the queue forward before a stuck worker exits
            execPromise.catch(() => {
              // Handled by main try/catch when still active
            });

            const forceReleasePromise = new Promise<UpdateQueueExecutionResult>((resolve) => {
              const armForceRelease = (): void => {
                if (entrySettled || forceReleaseTimer) return;
                forceReleaseTimer = setTimeout(() => {
                  forceReleaseTimer = null;
                  if (entrySettled) return;
                  resolve({ success: false, canceled: true, forcedRelease: true });
                }, effectiveForceCancelMs);
              };

              if (controller.signal.aborted) {
                armForceRelease();
              } else {
                onAbortForceRelease = armForceRelease;
                controller.signal.addEventListener('abort', armForceRelease, { once: true });
              }
            });

            result = await Promise.race([execPromise, forceReleasePromise]);
          } else {
            result = { success: true };
          }
        } catch (err) {
          execError = err;
        } finally {
          entrySettled = true;
          if (forceReleaseTimer) {
            clearTimeout(forceReleaseTimer);
            forceReleaseTimer = null;
          }
          if (onAbortForceRelease) {
            controller.signal.removeEventListener('abort', onAbortForceRelease);
            onAbortForceRelease = null;
          }
          if (activeController === controller) {
            activeController = null;
          }
          if (activeConfirmController === confirmController) {
            activeConfirmController = null;
          }
          current.waitingForInstaller = false;
          current.canVerifyManually = false;
          current.stalledHint = false;
          current.installerWaitingSince = null;
        }

        const wasAborted = controller.signal.aborted || result?.canceled || getErrorName(execError) === 'AbortError';
        if (wasAborted) {
          current.status = 'canceled';
          current.detail = tr(t, 'queue.statusCanceled', {}, 'Abgebrochen');
          canceledCount++;
        } else if (execError || !result?.success) {
          current.status = 'failed';
          current.detail = String(
            getErrorMessage(execError) || result?.error || tr(t, 'queue.statusFailed', {}, 'Update fehlgeschlagen')
          );
          failedCount++;
        } else {
          current.status = 'done';
          current.detail =
            typeof result?.detail === 'string' && result.detail.trim()
              ? result.detail.trim()
              : current.uninstallFirst
                ? tr(t, 'queue.statusDoneReinstalled', {}, 'Erfolgreich neu installiert')
                : tr(t, 'queue.statusDoneUpdated', {}, 'Erfolgreich aktualisiert');
          completedCount++;
        }

        const finishedEntry = cloneEntry(current);
        if (queue[0]?.queueId === current.queueId) {
          queue.shift();
        } else {
          const idx = queue.findIndex((item) => item.queueId === current.queueId);
          if (idx !== -1) queue.splice(idx, 1);
        }

        pushHistory(finishedEntry);
        emitUpdate();
        onItemFinished?.(finishedEntry, getQueueState());

        if (cancelAllRequested) break;
      }
    } finally {
      isProcessing = false;
      activeController = null;
      activeConfirmController = null;
      cancelAllRequested = false;
      const summary: UpdateQueueDrainedSummary = {
        completed: completedCount,
        failed: failedCount,
        canceled: canceledCount,
        state: getQueueState(),
      };
      emitUpdate();
      onQueueDrained?.(summary);
      resolveIdleWaiters();
    }
  };

  const enqueueUpdates = (
    items: ReadonlyArray<UpdateQueueItemInput | null | undefined> = [],
    {
      silent = false,
      forceInteractive = false,
      uninstallFirst = false,
      uninstallBeforeUpdate = false,
    }: EnqueueUpdatesOptions = {}
  ): EnqueueUpdatesResult => {
    if (!Array.isArray(items) || items.length === 0) {
      return { success: true, added: 0, skippedDuplicates: 0, state: getQueueState() };
    }

    if (!isProcessing && queue.length === 0) {
      completedCount = 0;
      failedCount = 0;
      canceledCount = 0;
      history.length = 0;
    }

    const existingIds = new Set(queue.map((q) => q.itemId).filter(Boolean));
    let added = 0;
    let skippedDuplicates = 0;

    for (const raw of items) {
      const normalized = normalizeQueueItem(raw, {
        silent: Boolean(silent),
        forceInteractive: Boolean(forceInteractive),
        uninstallFirst: Boolean(uninstallFirst),
        uninstallBeforeUpdate: Boolean(uninstallBeforeUpdate),
        generateId,
        t,
      });
      if (!normalized.itemId) continue;
      if (existingIds.has(normalized.itemId)) {
        skippedDuplicates++;
        continue;
      }
      existingIds.add(normalized.itemId);
      queue.push(normalized);
      added++;
    }

    if (added > 0) {
      emitUpdate();
      void processQueue();
    }

    return {
      success: true,
      added,
      skippedDuplicates,
      state: getQueueState(),
    };
  };

  const reorderQueue = (fromIndex: number, toIndex: number): ReorderQueueResult => {
    const from = Number(fromIndex);
    const to = Number(toIndex);

    if (!Number.isInteger(from) || !Number.isInteger(to)) {
      return { success: false, error: 'Ungültige Positionen für das Umsortieren.', state: getQueueState() };
    }

    // Platz 1 (Index 0 = aktives Element) ist strikt gesperrt
    if (from === 0 || to === 0) {
      return {
        success: false,
        error: 'Das aktive Update auf Platz 1 kann nicht verschoben werden.',
        state: getQueueState(),
      };
    }

    if (from < 1 || to < 1 || from >= queue.length || to >= queue.length) {
      return { success: false, error: 'Position außerhalb der wartenden Elemente.', state: getQueueState() };
    }

    if (queue[from]?.status !== 'pending' || queue[to]?.status !== 'pending') {
      return {
        success: false,
        error: 'Nur wartende Elemente können umsortiert werden.',
        state: getQueueState(),
      };
    }

    if (from === to) {
      return { success: true, state: getQueueState() };
    }

    const [moved] = queue.splice(from, 1);
    queue.splice(to, 0, moved);
    emitUpdate();
    return { success: true, state: getQueueState() };
  };

  const cancelQueueItem = (queueId: string): CancelQueueItemResult => {
    const cleanId = String(queueId || '').trim();
    if (!cleanId) {
      return { success: false, error: 'Keine Queue-ID angegeben.', state: getQueueState() };
    }

    const idx = queue.findIndex((item) => item.queueId === cleanId);
    if (idx === -1) {
      return { success: false, error: 'Eintrag nicht in der Warteschlange gefunden.', state: getQueueState() };
    }

    if (idx === 0 && queue[0].status === 'running') {
      queue[0].waitingForInstaller = false;
      queue[0].canVerifyManually = false;
      queue[0].stalledHint = false;
      queue[0].installerWaitingSince = null;
      queue[0].detail = tr(t, 'queue.statusCanceling', {}, 'Wird abgebrochen...');
      emitUpdate();
      activeController?.abort();
      return { success: true, canceledActive: true, state: getQueueState() };
    }

    const [removed] = queue.splice(idx, 1);
    removed.status = 'canceled';
    removed.detail = tr(t, 'queue.statusRemoved', {}, 'Aus Warteschlange entfernt');
    canceledCount++;
    pushHistory(removed);
    emitUpdate();
    return { success: true, canceledActive: false, state: getQueueState() };
  };

  const cancelAllQueue = (): CancelAllQueueResult => {
    cancelAllRequested = true;

    if (queue.length > 1) {
      const removedPending = queue.splice(1);
      for (const item of removedPending) {
        item.status = 'canceled';
        item.detail = tr(t, 'queue.statusCanceled', {}, 'Abgebrochen');
        canceledCount++;
        pushHistory(item);
      }
    }

    if (queue[0]?.status === 'running') {
      queue[0].waitingForInstaller = false;
      queue[0].canVerifyManually = false;
      queue[0].stalledHint = false;
      queue[0].installerWaitingSince = null;
      queue[0].detail = tr(t, 'queue.statusCanceling', {}, 'Wird abgebrochen...');
      emitUpdate();
      activeController?.abort();
    } else if (queue.length > 0) {
      const [item] = queue.splice(0, 1);
      item.status = 'canceled';
      item.detail = tr(t, 'queue.statusCanceled', {}, 'Abgebrochen');
      canceledCount++;
      pushHistory(item);
      emitUpdate();
    } else {
      emitUpdate();
    }

    return { success: true, state: getQueueState() };
  };

  const confirmActiveInstallerFinished = (queueId = ''): ConfirmQueueInstallerResult => {
    const cleanId = String(queueId || '').trim();
    const active = queue[0];
    if (active?.status !== 'running' || !activeConfirmController) {
      return {
        success: false,
        error: 'Kein laufender Queue-Vorgang vorhanden.',
        state: getQueueState(),
      };
    }
    if (cleanId && active.queueId !== cleanId) {
      return {
        success: false,
        error: 'Angegebenes Update ist derzeit nicht der aktive Vorgang.',
        state: getQueueState(),
      };
    }

    active.waitingForInstaller = false;
    active.canVerifyManually = false;
    active.stalledHint = false;
    active.installerWaitingSince = null;
    active.detail = tr(t, 'queue.statusVerifyingInstaller', {}, 'Prüfe Installationsstatus...');
    emitUpdate();
    activeConfirmController.abort();
    return { success: true, state: getQueueState() };
  };

  const waitUntilIdle = (): Promise<UpdateQueueState> => {
    if (!isProcessing && queue.length === 0) {
      return Promise.resolve(getQueueState());
    }
    return new Promise((resolve) => {
      idleWaiters.push(resolve);
    });
  };

  return {
    enqueueUpdates,
    reorderQueue,
    cancelQueueItem,
    cancelAllQueue,
    confirmActiveInstallerFinished,
    getQueueState,
    waitUntilIdle,
  };
}
