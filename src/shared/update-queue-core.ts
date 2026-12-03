import { detectAdwareSignals, type InstallMode, normalizeInstallMode } from './installer-logic.ts';

type UpdateQueueExecutionMode = 'interactive' | 'silent';
type UpdateQueueItemStatus = 'pending' | 'running' | 'done' | 'failed' | 'canceled';

interface QueueArchiveSaveSpec {
  saveMode?: string;
  targetDir?: string;
  collisionMode?: string;
  [key: string]: unknown;
}

interface QueueProviderResolution {
  lockedToOriginProvider?: string | null;
  [key: string]: unknown;
}

type QueueProviderBinding = Record<string, unknown>;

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

export interface UpdateQueueExecutorContext {
  signal: AbortSignal;
  onProgress: (pct: number | null, detailText?: string) => void;
}

export interface UpdateQueueExecutionResult {
  success?: boolean;
  canceled?: boolean;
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
}

export interface EnqueueUpdatesOptions {
  silent?: boolean;
  forceInteractive?: boolean;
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

export interface UpdateQueueManager {
  enqueueUpdates(
    items?: ReadonlyArray<UpdateQueueItemInput | null | undefined>,
    options?: EnqueueUpdatesOptions
  ): EnqueueUpdatesResult;
  reorderQueue(fromIndex: number, toIndex: number): ReorderQueueResult;
  cancelQueueItem(queueId: string): CancelQueueItemResult;
  cancelAllQueue(): CancelAllQueueResult;
  getQueueState(): UpdateQueueState;
  waitUntilIdle(): Promise<UpdateQueueState>;
}

interface NormalizeQueueItemOptions extends EnqueueUpdatesOptions {
  generateId?: () => string;
}

const MAX_HISTORY = 30;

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
    uninstallBeforeUpdate = false,
    generateId = defaultGenerateId,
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
  const reinstallClean = Boolean(uninstallBeforeUpdate || raw?.uninstallBeforeUpdate);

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

  let detail = '🖱️ Wartend (Interaktiv)';
  if (reinstallClean) {
    if (interactiveRequired) {
      detail = '🛡️ Wartend (Adware-Schutz: Deinstallieren -> Interaktiv)';
    } else if (mode === 'silent') {
      detail = '⚡ Wartend (Deinstallieren -> Silent neu installieren)';
    } else {
      detail = '🔄 Wartend (Deinstallieren -> Interaktiv neu installieren)';
    }
  } else if (interactiveRequired) {
    detail = '🛡️ Wartend (Adware-Schutz: Interaktiv)';
  } else if (mode === 'silent') {
    detail = '⚡ Wartend (Silent)';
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
}: UpdateQueueManagerOptions = {}): UpdateQueueManager {
  const queue: UpdateQueueEntry[] = [];
  const history: UpdateQueueEntry[] = [];
  let isProcessing = false;
  let activeController: AbortController | null = null;
  let cancelAllRequested = false;
  let completedCount = 0;
  let failedCount = 0;
  let canceledCount = 0;
  const idleWaiters: Array<(state: UpdateQueueState) => void> = [];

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
        activeController = controller;

        current.status = 'running';
        current.detail = current.uninstallBeforeUpdate
          ? current.mode === 'silent'
            ? '🗑️ Deinstalliere & installiere still neu...'
            : '🗑️ Deinstalliere & installiere neu...'
          : current.mode === 'silent'
            ? '⚡ Wird still aktualisiert...'
            : current.interactiveRequired
              ? '🛡️ Interaktive Installation (Adware-Schutz)...'
              : '🖱️ Interaktiver Installer läuft...';
        emitUpdate();

        let result: UpdateQueueExecutionResult | null | undefined = null;
        let execError: unknown = null;
        try {
          if (typeof executor === 'function') {
            result = await executor(cloneEntry(current), {
              signal: controller.signal,
              onProgress: (_pct, detailText) => {
                if (queue[0]?.queueId === current.queueId && detailText && !controller.signal.aborted) {
                  current.detail = String(detailText);
                  emitUpdate();
                }
              },
            });
          } else {
            result = { success: true };
          }
        } catch (err) {
          execError = err;
        } finally {
          if (activeController === controller) {
            activeController = null;
          }
        }

        const wasAborted = controller.signal.aborted || result?.canceled || getErrorName(execError) === 'AbortError';
        if (wasAborted) {
          current.status = 'canceled';
          current.detail = 'Abgebrochen';
          canceledCount++;
        } else if (execError || !result?.success) {
          current.status = 'failed';
          current.detail = String(getErrorMessage(execError) || result?.error || 'Update fehlgeschlagen');
          failedCount++;
        } else {
          current.status = 'done';
          current.detail = current.uninstallBeforeUpdate ? 'Erfolgreich neu installiert' : 'Erfolgreich aktualisiert';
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
    { silent = false, forceInteractive = false, uninstallBeforeUpdate = false }: EnqueueUpdatesOptions = {}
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
        uninstallBeforeUpdate: Boolean(uninstallBeforeUpdate),
        generateId,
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
      queue[0].detail = 'Wird abgebrochen...';
      emitUpdate();
      activeController?.abort();
      return { success: true, canceledActive: true, state: getQueueState() };
    }

    const [removed] = queue.splice(idx, 1);
    removed.status = 'canceled';
    removed.detail = 'Aus Warteschlange entfernt';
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
        item.detail = 'Abgebrochen';
        canceledCount++;
        pushHistory(item);
      }
    }

    if (queue[0]?.status === 'running') {
      queue[0].detail = 'Wird abgebrochen...';
      emitUpdate();
      activeController?.abort();
    } else if (queue.length > 0) {
      const [item] = queue.splice(0, 1);
      item.status = 'canceled';
      item.detail = 'Abgebrochen';
      canceledCount++;
      pushHistory(item);
      emitUpdate();
    } else {
      emitUpdate();
    }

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
    getQueueState,
    waitUntilIdle,
  };
}
