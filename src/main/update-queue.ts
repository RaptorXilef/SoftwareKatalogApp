import { BrowserWindow } from 'electron';
import type { CatalogItem, ProviderBinding } from '../shared/ipc-contract.ts';
import { resolveUpdateExecutionTarget } from '../shared/multi-provider-logic.ts';
import { isIsolatedProvider, normalizeProviderId } from '../shared/provider-lifecycle-logic.ts';
import { canDownloadOnline } from '../shared/unified-packages.ts';
import {
  type CancelAllQueueResult,
  type CancelQueueItemResult,
  createUpdateQueueManager,
  type EnqueueUpdatesOptions,
  type EnqueueUpdatesResult,
  type ReorderQueueResult,
  type UpdateQueueEntry,
  type UpdateQueueExecutionResult,
  type UpdateQueueExecutorContext,
  type UpdateQueueItemInput,
  type UpdateQueueState,
} from '../shared/update-queue-core.ts';
import { extractVersion } from '../shared/version.ts';
import { checkArchiveTargetCollision, linkPackageToArchive } from './archive-linker.ts';
import { evaluatePackageAccess } from './auth-service.ts';
import { loadCatalogWithLiveStatus } from './catalog-service.ts';
import { getConfig } from './config.ts';
import { isAdminSessionActive, isProcessElevated, startAdminSession } from './elevated-helper.ts';
import { broadcastIpcEvent } from './ipc-typed.ts';
import { getProvider } from './providers/registry.ts';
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

export interface EnqueueUpdatesServiceOptions extends EnqueueUpdatesOptions {
  skipAutoAdminPrompt?: boolean;
}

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

interface ArchiveSaveSpecLike {
  saveMode?: string;
  targetDir?: string;
  collisionMode?: string;
}

function broadcastQueueState(snapshot: UpdateQueueState): void {
  broadcastIpcEvent(BrowserWindow.getAllWindows(), 'queue-updated', snapshot);
}

async function saveUpdatedPackageToArchive(
  entry: UpdateQueueEntry & { packageManager: string; packageId: string },
  saveSpec: ArchiveSaveSpecLike | null | undefined,
  signal: AbortSignal | undefined
): Promise<unknown> {
  const cfg = getConfig();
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

async function executeQueueItem(
  entry: UpdateQueueEntry,
  { signal, onProgress }: UpdateQueueExecutorContext
): Promise<UpdateQueueExecutionResult> {
  if (signal?.aborted) {
    return { success: false, canceled: true };
  }

  let catalogMatch: CatalogItem | null = null;
  if (entry.inArchive && entry.itemId) {
    catalogMatch = loadCatalogWithLiveStatus().find((c) => c.id === entry.itemId) || null;
  }

  const runtimePolicyDecision = evaluatePackageAccess(
    {
      id: entry.itemId,
      archiveItemId: entry.inArchive ? entry.itemId : null,
      inArchive: Boolean(entry.inArchive),
      source: entry.source,
      packageManager: entry.packageManager || catalogMatch?.packageManager || '',
      packageId: entry.packageId || catalogMatch?.packageId || catalogMatch?.wingetId || '',
      wingetId: catalogMatch?.wingetId || '',
      name: entry.name || catalogMatch?.name || '',
      installMode:
        (typeof catalogMatch?.installMode === 'string' ? catalogMatch.installMode : '') ||
        entry.installMode ||
        'interactive',
      interactiveRequired: Boolean(entry.interactiveRequired),
    },
    'update'
  );

  if (!runtimePolicyDecision.allowed) {
    return {
      success: false,
      policyBlocked: true,
      adwareConflict: runtimePolicyDecision.adwareConflict,
      error: runtimePolicyDecision.error,
    };
  }

  const useSilent = !entry.interactiveRequired && (runtimePolicyDecision.silentOnly || entry.mode === 'silent');
  const uninstallFirst = Boolean(entry.uninstallBeforeUpdate);

  const runPreUpdateUninstall = async (catItem: CatalogItem | null = null): Promise<UpdateQueueExecutionResult> => {
    const uninstallPkgId = String(entry.packageId || catItem?.packageId || catItem?.wingetId || '').trim();
    const uninstallPm = String(entry.packageManager || catItem?.packageManager || (uninstallPkgId ? 'winget' : ''))
      .trim()
      .toLowerCase();
    const catUninstallString = typeof catItem?.uninstallString === 'string' ? catItem.uninstallString : '';
    const catQuietUninstallString =
      typeof catItem?.quietUninstallString === 'string' ? catItem.quietUninstallString : '';
    const uninstallString = String(entry.uninstallString || catUninstallString || '').trim();
    const quietUninstallString = String(entry.quietUninstallString || catQuietUninstallString || '').trim();

    onProgress?.(null, useSilent ? '🗑️ Deinstalliere alte Version (Silent)...' : '🗑️ Deinstalliere alte Version...');
    const unRes = await uninstallSoftware({
      packageId: uninstallPkgId,
      packageManager: uninstallPm,
      uninstallString,
      quietUninstallString,
      itemName: entry.name || catItem?.name || uninstallPkgId,
      archiveItemId: entry.inArchive ? entry.itemId : null,
      silent: useSilent,
      useJob: false,
      signal,
      onProgress,
    });
    if (signal?.aborted || unRes?.canceled) {
      return { success: false, canceled: true };
    }
    if (!unRes?.success) {
      return { success: false, error: unRes?.error || 'Deinstallation vor Update fehlgeschlagen.' };
    }
    return { success: true };
  };

  const cfg = getConfig();
  const execTarget = resolveUpdateExecutionTarget({
    entry,
    catalogItem: catalogMatch,
    requestedProvider: entry.packageManager || '',
    strictRequestedProvider: false,
    providerPriority: cfg.providerPriority,
    multiProviderStrategy: cfg.multiProviderStrategy,
    strictOriginLock: cfg.strictOriginLock,
    enabledProviders: cfg.enabledProviders,
    versionCompareDepth: cfg.versionCompareDepth ?? 3,
  });

  const lockedOriginPm = execTarget.lockedToOriginProvider || null;
  const pinnedPm = normalizeProviderId(entry.pinnedProvider || catalogMatch?.pinnedProvider || '') || null;

  // Hilfsfunktion: Aktualisierung direkt ueber den aufgeloesten Provider ausfuehren
  const runResolvedProviderUpgrade = async (
    pmId: string,
    pkgId: string,
    targetVer: string,
    displayName: string
  ): Promise<UpdateQueueExecutionResult> => {
    const provider = pmId ? getProvider(pmId) : null;
    if (!provider?.capabilities?.install || !pkgId || typeof provider.install !== 'function') {
      return {
        success: false,
        error: `Provider "${pmId || 'unbekannt'}" unterstützt keine automatische Aktualisierung.`,
      };
    }
    const adminSuffix = isAdminSessionActive() ? ' (Admin-Sitzung)' : '';
    onProgress?.(
      null,
      uninstallFirst
        ? useSilent
          ? `⚡ Installiere neueste Version still über ${provider.name}${adminSuffix}...`
          : `🖱️ Installiere neueste Version über ${provider.name}${adminSuffix}...`
        : useSilent
          ? `⚡ Aktualisiere still über ${provider.name}${adminSuffix}...`
          : `🖱️ Aktualisiere über ${provider.name}${adminSuffix}...`
    );
    const res =
      !uninstallFirst && typeof provider.upgrade === 'function'
        ? await provider.upgrade(pkgId, {
            silent: useSilent,
            targetVersion: targetVer || '',
            itemName: displayName,
            signal,
            useJob: false,
          })
        : await provider.install(pkgId, {
            upgrade: !uninstallFirst,
            silent: useSilent,
            targetVersion: targetVer || '',
            itemName: displayName,
            signal,
            useJob: false,
          });
    return {
      success: Boolean(res?.success),
      canceled: Boolean(res?.canceled),
      error: res?.error || undefined,
    };
  };

  if (entry.inArchive) {
    let catItem = loadCatalogWithLiveStatus().find((c) => c.id === entry.itemId);
    if (!catItem) {
      return { success: false, error: 'Archiv-Eintrag nicht gefunden.' };
    }

    // strictOriginLock-Schutz: Wenn ein Archiv-Programm auf diesem PC ueber ein isoliertes Oekosystem
    // (Scoop, MS Store, npm, pip, cargo, dotnet, ...) installiert wurde, niemals mit Archiv-EXE/Winget ueberschreiben!
    if (
      cfg.strictOriginLock !== false &&
      lockedOriginPm &&
      isIsolatedProvider(lockedOriginPm) &&
      pinnedPm !== 'archive' &&
      (entry.isInstalled || catItem.isInstalled)
    ) {
      if (execTarget.provider === lockedOriginPm && execTarget.packageId) {
        if (uninstallFirst) {
          const unRes = await runPreUpdateUninstall(catItem);
          if (!unRes.success) return unRes;
        }
        return runResolvedProviderUpgrade(
          execTarget.provider,
          execTarget.packageId,
          execTarget.targetVersion || entry.toVersion || catItem.webVersion || '',
          catItem.name || entry.name
        );
      }
      return {
        success: false,
        originLockBlocked: true,
        error: `Origin-Lock aktiv: ${catItem.name} wurde über ${lockedOriginPm} installiert und wird nicht über das Archiv überschrieben.`,
      };
    }

    let setupFile = catItem.lastFiles?.[0] || '';
    let targetVersion: string | null = setupFile ? extractVersion(setupFile) : null;

    if (entry.hasWebUpdate && canDownloadOnline({ ...catItem, inArchive: true })) {
      onProgress?.(null, 'Lade Online-Update ins Archiv...');
      const dlRes = await downloadWebUpdate(catItem, {
        useJob: false,
        signal,
        onProgress: (pct, detail) => onProgress?.(pct, detail),
      });

      if (signal?.aborted || dlRes?.canceled) {
        return { success: false, canceled: true };
      }
      if (!dlRes?.success) {
        return { success: false, error: dlRes?.error || 'Download fehlgeschlagen' };
      }

      setupFile = dlRes.filePath || setupFile;
      targetVersion = dlRes.version || targetVersion;
      catItem = loadCatalogWithLiveStatus().find((c) => c.id === entry.itemId) || catItem;
      if (!setupFile && catItem.lastFiles?.[0]) {
        setupFile = catItem.lastFiles[0];
      }
    }

    if (uninstallFirst) {
      const unRes = await runPreUpdateUninstall(catItem);
      if (!unRes.success) return unRes;
    }

    if (entry.isInstalled || catItem.isInstalled || uninstallFirst) {
      const adminSuffix = isAdminSessionActive() ? ' (Admin-Sitzung)' : '';
      // Wenn ein Nicht-Archiv-Provider explizit angeheftet ist (pinnedProvider), diesen fuer das Update nutzen
      if (pinnedPm && pinnedPm !== 'archive' && execTarget.provider === pinnedPm && execTarget.packageId) {
        return runResolvedProviderUpgrade(
          execTarget.provider,
          execTarget.packageId,
          execTarget.targetVersion || entry.toVersion || catItem.webVersion || '',
          catItem.name || entry.name
        );
      }

      if (!setupFile) {
        const archivePm = String(execTarget.provider || catItem.packageManager || '')
          .trim()
          .toLowerCase();
        const archivePkgId = String(execTarget.packageId || catItem.packageId || catItem.wingetId || '').trim();
        const archiveProv = archivePm ? getProvider(archivePm) : null;
        if (archiveProv?.capabilities?.install && archivePkgId) {
          return runResolvedProviderUpgrade(
            archivePm,
            archivePkgId,
            execTarget.targetVersion || entry.toVersion || catItem.webVersion || '',
            catItem.name || entry.name
          );
        }
        return { success: false, error: 'Keine Setup-Datei im Archiv vorhanden.' };
      }

      onProgress?.(
        null,
        uninstallFirst
          ? useSilent
            ? `⚡ Starte stille Neuinstallation${adminSuffix}...`
            : `🖱️ Starte Neuinstallation${adminSuffix}...`
          : useSilent
            ? `⚡ Starte stillen Installer${adminSuffix}...`
            : `🖱️ Starte Installer${adminSuffix}...`
      );
      return executeAndVerifyInstaller({
        itemId: catItem.id,
        itemName: catItem.name,
        sourcePath: setupFile,
        targetVersion: targetVersion || catItem.webVersion || entry.toVersion || null,
        useJob: false,
        signal,
        allowSilent: useSilent,
        silent: useSilent ? true : null,
        action: uninstallFirst ? 'install' : 'update',
        onProgress: (pct, detail) => onProgress?.(pct, detail),
      });
    }

    return { success: true };
  }

  if (!execTarget.allowed) {
    return {
      success: false,
      originLockBlocked: true,
      error: execTarget.error || 'Update durch Origin-Lock blockiert.',
    };
  }

  const pkgPm = String(execTarget.provider || entry.packageManager || '')
    .trim()
    .toLowerCase();
  const pkgId = String(execTarget.packageId || entry.packageId || '').trim();
  const provider = pkgPm ? getProvider(pkgPm) : null;
  if (provider?.capabilities?.install && pkgId) {
    if (uninstallFirst) {
      const unRes = await runPreUpdateUninstall(null);
      if (!unRes.success) return unRes;
    }

    const updRes = await runResolvedProviderUpgrade(
      pkgPm,
      pkgId,
      execTarget.targetVersion || entry.toVersion || '',
      entry.name
    );

    if (signal?.aborted || updRes?.canceled) {
      return { success: false, canceled: true };
    }
    if (!updRes?.success) {
      return { success: false, error: updRes?.error || `${provider.name}-Update fehlgeschlagen` };
    }

    if (provider.capabilities.supportsArchiveDownload) {
      const saveSpec = entry.archiveSaveSpec as ArchiveSaveSpecLike | null | undefined;
      const saveMode = saveSpec?.saveMode || cfg.archiveSaveMode || 'none';
      if (saveMode !== 'none') {
        onProgress?.(null, 'Speichere Setup im Archiv...');
        await saveUpdatedPackageToArchive({ ...entry, packageManager: pkgPm, packageId: pkgId }, saveSpec, signal);
        if (signal?.aborted) return { success: false, canceled: true };
      }
    }

    return { success: true };
  }

  return { success: false, error: 'Keine unterstützte Update-Quelle vorhanden.' };
}

const queueManager = createUpdateQueueManager({
  executor: executeQueueItem,
  onUpdate: (snapshot) => broadcastQueueState(snapshot),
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

type EnqueueRawItemInput = UpdateQueueItemInput & {
  id?: string;
  wingetId?: string;
  providerBindings?: ProviderBinding[];
};

function isEnqueueRawItem(value: unknown): value is EnqueueRawItemInput {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function enqueueUpdates(
  items: readonly unknown[] = [],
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

    const decision = evaluatePackageAccess(pkgForPolicy, 'update');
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

export function getQueueState(): UpdateQueueState {
  return queueManager.getQueueState();
}

export function waitForQueueIdle(): Promise<UpdateQueueState> {
  return queueManager.waitUntilIdle();
}
