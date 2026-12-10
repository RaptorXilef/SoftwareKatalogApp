import { BrowserWindow } from 'electron';
import { t } from '../shared/i18n.ts';
import type {
  CatalogItem,
  EnqueueUpdatesIpcOptions,
  EnqueueUpdatesItem,
  ProviderBinding,
} from '../shared/ipc-contract.ts';
import { hasConfiguredArchive } from '../shared/multi-archive-logic.ts';
import {
  type CancelAllQueueResult,
  type CancelQueueItemResult,
  type ConfirmQueueInstallerResult,
  createUpdateQueueManager,
  type EnqueueUpdatesResult,
  type ReorderQueueResult,
  type UpdateQueueEntry,
  type UpdateQueueItemInput,
  type UpdateQueueState,
} from '../shared/update-queue-core.ts';
import { checkArchiveTargetCollision, linkPackageToArchive } from './archive-linker.ts';
import { evaluatePackageAccess } from './auth-service.ts';
import { loadCatalogWithLiveStatus } from './catalog-service.ts';
import { getConfig, persistVerifiedUpdateVersionAsync } from './config.ts';
import { isAdminSessionActive, isProcessElevated, startAdminSession } from './elevated-helper.ts';
import { broadcastIpcEvent } from './ipc-typed.ts';
import { getProvider } from './providers/registry.ts';
import {
  type ArchiveSaveSpecLike,
  createUpdateQueueExecutor,
  evaluateQueueAccessPolicy,
} from './update-queue-executor.ts';
import { downloadWebUpdate } from './web-updater.ts';
import { executeAndVerifyInstaller, uninstallSoftware } from './windows-installer-runner.ts';

type EnqueueAdminPromptInfo = {
  attempted: boolean;
  activated?: boolean;
  canceled?: boolean;
  error?: string | null;
};

type BlockedQueueItemInfo = {
  itemId: string;
  name: string;
  reason: string;
  adwareConflict: boolean;
  error: string;
};

export type EnqueueUpdatesServiceOptions = EnqueueUpdatesIpcOptions;

export type EnqueueUpdatesServiceResult = {
  success: boolean;
  policyBlocked?: boolean;
  added: number;
  skippedDuplicates: number;
  blockedCount?: number;
  blockedItems?: BlockedQueueItemInfo[];
  error?: string;
  state: UpdateQueueState;
  adminPrompt: EnqueueAdminPromptInfo;
};

const queueIdleListeners = new Set<() => void>();
let lastQueueRunning = false;

export function onQueueIdle(listener: () => void): () => void {
  queueIdleListeners.add(listener);
  return () => {
    queueIdleListeners.delete(listener);
  };
}

function broadcastQueueState(snapshot: UpdateQueueState): void {
  const isNowRunning = Boolean(snapshot?.isRunning);
  const becameIdle = lastQueueRunning && !isNowRunning;
  lastQueueRunning = isNowRunning;
  broadcastIpcEvent(BrowserWindow.getAllWindows(), 'queue-updated', snapshot);
  if (becameIdle) {
    for (const listener of queueIdleListeners) {
      try {
        listener();
      } catch {
        // Listener-Fehler isolieren
      }
    }
  }
}

async function saveUpdatedPackageToArchive(
  entry: UpdateQueueEntry & { packageManager: string; packageId: string },
  saveSpec: ArchiveSaveSpecLike | null | undefined,
  signal: AbortSignal | undefined
): Promise<unknown> {
  const cfg = getConfig();
  if (!hasConfiguredArchive(cfg)) return { skipped: true };
  const mode = saveSpec?.saveMode || cfg.archiveSaveMode || 'none';
  if (mode === 'none') return { skipped: true };

  const pkgPm = String(entry.packageManager || 'winget')
    .trim()
    .toLowerCase();
  const provider = getProvider(pkgPm);
  const canDownloadSetup = Boolean(provider?.capabilities?.supportsArchiveDownload);

  let targetDir = saveSpec?.targetDir || '';
  let collisionMode = saveSpec?.collisionMode || 'create';

  if (mode === 'auto-id' && !targetDir) {
    const check = await linkPackageToArchive({
      packageManager: pkgPm,
      packageId: entry.packageId,
      softwareName: entry.name,
      saveMode: 'auto-id',
      collisionMode: 'create',
      downloadSetup: false,
      metadata: entry as unknown as Record<string, unknown>,
    });

    if (check?.collision && check.targetDir) {
      const col = checkArchiveTargetCollision(check.targetDir);
      targetDir = check.targetDir;
      collisionMode = col.valid && col.hasMetadata ? 'link' : 'create';
    } else if (check?.success && check.item) {
      return canDownloadSetup ? downloadWebUpdate(check.item, { useJob: false, signal: signal || null }) : check;
    } else {
      return check;
    }
  }

  if (!targetDir && mode !== 'auto-id') {
    return { skipped: true };
  }

  return linkPackageToArchive({
    packageManager: pkgPm,
    packageId: entry.packageId,
    softwareName: entry.name,
    targetDir,
    saveMode: targetDir ? 'ask' : mode,
    collisionMode,
    downloadSetup: canDownloadSetup,
    downloadUseJob: false,
    signal: signal || null,
    metadata: entry as unknown as Record<string, unknown>,
  });
}

async function persistVerifiedPrefixAfterProviderUpdate({
  entry,
  packageManager,
  packageId,
  targetVersion,
  archiveItemId = null,
}: {
  entry: UpdateQueueEntry;
  packageManager: string;
  packageId: string;
  targetVersion: string;
  archiveItemId?: string | null;
}): Promise<void> {
  const resolvedArchiveId = archiveItemId || (entry.inArchive ? entry.itemId : null);
  await persistVerifiedUpdateVersionAsync({
    reportedVersion: null,
    targetVersion,
    previousVersion: entry.fromVersion || null,
    archiveItemId: resolvedArchiveId,
    keyInput: {
      id: entry.itemId,
      archiveItemId: resolvedArchiveId,
      name: entry.name,
      packageManager,
      packageId,
      providerBindings: entry.providerBindings,
    },
  });
}

const executeQueueItem = createUpdateQueueExecutor({
  getConfig,
  loadCatalogWithLiveStatus,
  evaluatePackageAccess,
  getProvider,
  downloadWebUpdate,
  executeAndVerifyInstaller,
  uninstallSoftware,
  isAdminSessionActive,
  saveUpdatedPackageToArchive,
  onProviderUpdateSucceeded: persistVerifiedPrefixAfterProviderUpdate,
  t,
});

const queueManager = createUpdateQueueManager({
  executor: executeQueueItem,
  onUpdate: (snapshot) => broadcastQueueState(snapshot),
  t,
});

async function maybeStartAdminSessionForBatch(
  itemCount: number,
  { skipAutoAdminPrompt = false }: { skipAutoAdminPrompt?: boolean } = {}
): Promise<EnqueueAdminPromptInfo> {
  if (skipAutoAdminPrompt || process.platform !== 'win32' || itemCount < 2) {
    return { attempted: false };
  }
  if (getConfig().autoRequestAdminForBatch !== true) {
    return { attempted: false };
  }
  if ((await isProcessElevated()) || isAdminSessionActive()) {
    return { attempted: false };
  }
  const res = await startAdminSession();
  return {
    attempted: true,
    activated: Boolean(res?.success),
    canceled: Boolean(res?.canceled),
    error: res?.error || null,
  };
}

type EnqueueRawItemInput = EnqueueUpdatesItem & {
  id?: string;
  wingetId?: string;
  providerBindings?: ProviderBinding[];
};

function isEnqueueRawItem(value: unknown): value is EnqueueRawItemInput {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function enqueueUpdates(
  items: readonly (EnqueueUpdatesItem | unknown)[] = [],
  opts: EnqueueUpdatesServiceOptions = {}
): Promise<EnqueueUpdatesServiceResult> {
  const rawItems = Array.isArray(items) ? items.filter(isEnqueueRawItem) : [];
  if (rawItems.length === 0) {
    const emptyRes: EnqueueUpdatesResult = queueManager.enqueueUpdates([], opts);
    return { ...emptyRes, adminPrompt: { attempted: false } };
  }

  const catalogById = new Map<string, CatalogItem>();
  for (const c of loadCatalogWithLiveStatus()) {
    if (c.id) catalogById.set(c.id, c);
  }
  const allowedItems: UpdateQueueItemInput[] = [];
  const blockedItems: BlockedQueueItemInfo[] = [];

  for (const raw of rawItems) {
    if (!raw) continue;
    const itemId = String(raw.itemId || raw.id || '').trim();
    const catItem = itemId ? catalogById.get(itemId) || null : null;
    const uninstallFirst = Boolean(
      opts.uninstallFirst || opts.uninstallBeforeUpdate || raw.uninstallFirst || raw.uninstallBeforeUpdate
    );
    const pkgForPolicy = {
      id: itemId,
      archiveItemId: raw.inArchive ? itemId : catItem?.id || null,
      inArchive: Boolean(raw.inArchive || catItem),
      source: raw.source || (catItem ? 'archive' : raw.packageManager || 'winget'),
      packageManager:
        raw.packageManager || catItem?.packageManager || (raw.wingetId || catItem?.wingetId ? 'winget' : ''),
      packageId: raw.packageId || raw.wingetId || catItem?.packageId || catItem?.wingetId || '',
      wingetId: raw.wingetId || catItem?.wingetId || '',
      name: raw.name || catItem?.name || itemId,
      installMode:
        (typeof catItem?.installMode === 'string' ? catItem.installMode : '') || raw.installMode || 'interactive',
      interactiveRequired: Boolean(raw.interactiveRequired),
    };

    const decision = evaluateQueueAccessPolicy(pkgForPolicy, {
      uninstallFirst,
      evaluatePackageAccess,
    });
    if (!decision.allowed) {
      blockedItems.push({
        itemId,
        name: pkgForPolicy.name,
        reason: decision.reason,
        adwareConflict: decision.adwareConflict,
        error: decision.error,
      });
      continue;
    }

    allowedItems.push({
      ...raw,
      uninstallFirst,
      uninstallBeforeUpdate: uninstallFirst,
      installMode: pkgForPolicy.installMode,
      forceSilent: decision.silentOnly || Boolean(raw.forceSilent),
    });
  }

  if (allowedItems.length === 0 && blockedItems.length > 0) {
    return {
      success: false,
      policyBlocked: true,
      added: 0,
      skippedDuplicates: 0,
      blockedCount: blockedItems.length,
      blockedItems,
      error: blockedItems[0].error,
      state: getQueueState(),
      adminPrompt: { attempted: false },
    };
  }

  const count = allowedItems.length;
  const adminPrompt = count >= 2 ? await maybeStartAdminSessionForBatch(count, opts) : { attempted: false };
  const queueRes = queueManager.enqueueUpdates(allowedItems, opts);
  return {
    ...queueRes,
    blockedCount: blockedItems.length,
    blockedItems,
    adminPrompt,
  };
}

export function reorderQueue(fromIndex: number, toIndex: number): ReorderQueueResult {
  return queueManager.reorderQueue(fromIndex, toIndex);
}

export function cancelQueueItem(queueId: string): CancelQueueItemResult {
  return queueManager.cancelQueueItem(queueId);
}

export function cancelAllQueue(): CancelAllQueueResult {
  return queueManager.cancelAllQueue();
}

export function confirmQueueInstallerFinished(queueId?: string): ConfirmQueueInstallerResult {
  return queueManager.confirmActiveInstallerFinished(queueId);
}

export function getQueueState(): UpdateQueueState {
  return queueManager.getQueueState();
}

export function waitForQueueIdle(): Promise<UpdateQueueState> {
  return queueManager.waitUntilIdle();
}
