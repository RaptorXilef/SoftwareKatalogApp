import { t } from '../shared/i18n.ts';
import type { CatalogItem, ProviderBinding } from '../shared/ipc-contract.ts';
import { hasConfiguredArchive } from '../shared/multi-archive-logic.ts';
import { resolveUpdateExecutionTarget } from '../shared/multi-provider-logic.ts';
import { isIsolatedProvider, normalizeProviderId } from '../shared/provider-lifecycle-logic.ts';
import { canDownloadOnline, getBaseName, getPackageStatus } from '../shared/unified-packages.ts';
import { extractVersion } from '../shared/version.ts';
import { checkArchiveTargetCollision, linkPackageToArchive } from './archive-linker.ts';
import { evaluatePackageAccess } from './auth-service.ts';
import { loadCatalogWithLiveStatus } from './catalog-service.ts';
import { getConfig, persistVerifiedUpdateVersionAsync } from './config.ts';
import { isAdminSessionActive, isProcessElevated, startAdminSession } from './elevated-helper.ts';
import { createJob } from './jobs.ts';
import { getProvider } from './providers/registry.ts';
import { downloadWebUpdate } from './web-updater.ts';
import { executeAndVerifyInstaller } from './windows-installer-runner.ts';

interface BatchDownloadItemResult {
  id: string;
  name: string;
  status: 'done' | 'canceled' | 'error';
  filePath?: string;
  error?: string;
}

export type BatchDownloadArchiveUpdatesResult = {
  success: boolean;
  alreadyRunning?: boolean;
  canceled?: boolean;
  completed?: number;
  failed?: number;
  skipped?: number;
  results?: BatchDownloadItemResult[];
  error?: string;
};

interface BatchUpdateSaveSpec {
  saveMode?: string;
  targetDir?: string;
  collisionMode?: string;
}

interface BatchUpdateTask {
  id: string;
  name?: string;
  inArchive?: boolean;
  isInstalled?: boolean;
  hasWebUpdate?: boolean;
  packageManager?: string;
  packageId?: string;
  wingetId?: string;
  toVersion?: string;
  installMode?: string;
  pinnedProvider?: string | null;
  lockedToOriginProvider?: string | null;
  providerBindings?: ProviderBinding[];
  archiveSaveSpec?: BatchUpdateSaveSpec | null;
  [key: string]: unknown;
}

interface BatchUpdateItemResult {
  id: string;
  name: string;
  status: 'done' | 'skipped' | 'canceled' | 'error';
  policyBlocked?: boolean;
  adwareConflict?: boolean;
  error?: string;
}

export type BatchUpdatePackagesResult = {
  success: boolean;
  alreadyRunning?: boolean;
  policyBlocked?: boolean;
  canceled?: boolean;
  completed?: number;
  failed?: number;
  skipped?: number;
  results?: BatchUpdateItemResult[];
  error?: string;
};

function getErrorMessage(err: unknown, fallback = 'Unbekannter Fehler'): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'name' in err && err.name === 'AbortError');
}

/**
 * Laedt alle ausstehenden Online-Updates fuer Archiv-Programme nacheinander
 * ueber einen abbrechbaren Job ins Archiv.
 */
export async function batchDownloadArchiveUpdates(
  itemIds: readonly string[] | null = null
): Promise<BatchDownloadArchiveUpdatesResult> {
  if (!hasConfiguredArchive(getConfig())) {
    return { success: false, error: t('toasts.noArchiveConfigured') };
  }
  const job = createJob({
    type: 'batch-download',
    title: 'Online-Updates ins Archiv laden',
    dedupeKey: 'batch-download',
    cancelable: true,
  });
  if (!job) {
    return { success: false, alreadyRunning: true, error: 'Ein Massen-Download läuft bereits.' };
  }

  try {
    const cfg = getConfig();
    const depth = cfg.versionCompareDepth ?? 3;
    const catalog = loadCatalogWithLiveStatus();
    const byId = new Map<string, CatalogItem>();
    for (const item of catalog) {
      if (item.id) byId.set(item.id, item);
    }

    let queue: CatalogItem[];
    if (Array.isArray(itemIds) && itemIds.length > 0) {
      queue = itemIds.map((id) => byId.get(id)).filter((item): item is CatalogItem => Boolean(item));
    } else {
      queue = catalog.filter((item) => {
        const st = getPackageStatus({ ...item, inArchive: true }, { versionCompareDepth: depth });
        return st.hasWebUpdate && canDownloadOnline({ ...item, inArchive: true });
      });
    }

    queue = queue.filter((item) => canDownloadOnline({ ...item, inArchive: true }));

    if (queue.length === 0) {
      job.finish('done', 'Keine herunterladbaren Archiv-Updates vorhanden.');
      return { success: true, completed: 0, failed: 0, skipped: 0, canceled: false, results: [] };
    }

    let completed = 0;
    let failed = 0;
    let skipped = 0;
    const results: BatchDownloadItemResult[] = [];

    for (let i = 0; i < queue.length; i++) {
      if (job.signal.aborted) break;

      const item = queue[i];
      const itemId = item.id || '';
      const itemName = item.name || itemId;
      const basePct = (i / queue.length) * 100;
      job.update(basePct, `[${i + 1}/${queue.length}] Lade ${itemName}...`);

      const dlRes = await downloadWebUpdate(item, {
        saveIntoLastFolder: false,
        useJob: false,
        signal: job.signal,
        onProgress: (pct, detail) => {
          const itemPct = pct === null ? 0 : (pct / 100) * (100 / queue.length);
          job.update(basePct + itemPct, `[${i + 1}/${queue.length}] ${detail}`);
        },
      });

      if (job.signal.aborted || dlRes?.canceled) {
        results.push({ id: itemId, name: itemName, status: 'canceled' });
        if (job.signal.aborted) break;
        skipped++;
        continue;
      }

      if (dlRes?.success) {
        completed++;
        results.push({ id: itemId, name: itemName, status: 'done', filePath: dlRes.filePath });
      } else {
        failed++;
        results.push({
          id: itemId,
          name: itemName,
          status: 'error',
          error: dlRes?.error || 'Download fehlgeschlagen',
        });
      }
    }

    if (job.signal.aborted) {
      return { success: false, canceled: true, completed, failed, skipped, results };
    }

    const summary =
      failed > 0
        ? `${completed} geladen, ${failed} fehlgeschlagen`
        : `${completed} Online-Update(s) ins Archiv geladen.`;
    job.finish(failed > 0 && completed === 0 ? 'error' : 'done', summary, { autoRemoveMs: 4500 });
    return { success: true, completed, failed, skipped, canceled: false, results };
  } catch (e: unknown) {
    if (isAbortError(e) || job.signal.aborted) {
      return { success: false, canceled: true, completed: 0, failed: 0, skipped: 0, results: [] };
    }
    const message = getErrorMessage(e);
    job.finish('error', message, { autoRemoveMs: 6000 });
    return { success: false, error: message };
  }
}

async function saveUpdatedPackageToArchive(
  task: BatchUpdateTask,
  saveSpec: BatchUpdateSaveSpec | null | undefined,
  signal: AbortSignal
): Promise<unknown> {
  const cfg = getConfig();
  if (!hasConfiguredArchive(cfg)) return { skipped: true };
  const mode = saveSpec?.saveMode || cfg.archiveSaveMode || 'none';
  if (mode === 'none') return { skipped: true };

  const pkgPm = String(task.packageManager || 'winget')
    .trim()
    .toLowerCase();
  const provider = getProvider(pkgPm);
  const canDownloadSetup = Boolean(provider?.capabilities?.supportsArchiveDownload);

  let targetDir = saveSpec?.targetDir || '';
  let collisionMode = saveSpec?.collisionMode || 'create';

  if (mode === 'auto-id' && !targetDir) {
    const check = await linkPackageToArchive({
      packageManager: pkgPm,
      packageId: task.packageId,
      softwareName: task.name,
      saveMode: 'auto-id',
      collisionMode: 'create',
      downloadSetup: false,
      metadata: task,
    });

    if (check?.collision && check.targetDir) {
      const col = checkArchiveTargetCollision(check.targetDir);
      targetDir = check.targetDir;
      collisionMode = col.valid && col.hasMetadata ? 'link' : 'create';
    } else if (check?.success && check.item) {
      return canDownloadSetup ? downloadWebUpdate(check.item, { useJob: false, signal }) : check;
    } else {
      return check;
    }
  }

  if (!targetDir && mode !== 'auto-id') {
    return { skipped: true };
  }

  return linkPackageToArchive({
    packageManager: pkgPm,
    packageId: task.packageId,
    softwareName: task.name,
    targetDir,
    saveMode: targetDir ? 'ask' : mode,
    collisionMode,
    downloadSetup: canDownloadSetup,
    downloadUseJob: false,
    signal,
    metadata: task,
  });
}

/**
 * Aktualisiert ausgewaehlte Pakete aus dem Updates-Tab der Reihe nach ueber eine abbrechbare Job-Queue.
 * Respektiert fuer Nicht-Archiv-Programme den konfigurierten / gewaehlten Archiv-Speichermodus.
 */
function isBatchUpdateTask(value: unknown): value is BatchUpdateTask {
  return Boolean(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      'id' in value &&
      (value as Record<string, unknown>).id
  );
}

export async function batchUpdatePackages(
  tasks: readonly unknown[] = [],
  { allowSilent = true, skipAutoAdminPrompt = false }: { allowSilent?: boolean; skipAutoAdminPrompt?: boolean } = {}
): Promise<BatchUpdatePackagesResult> {
  const validTasks = Array.isArray(tasks) ? tasks.filter(isBatchUpdateTask) : [];
  if (validTasks.length === 0) {
    return { success: true, completed: 0, failed: 0, skipped: 0, canceled: false, results: [] };
  }

  const catalogById = new Map<string, CatalogItem>();
  for (const c of loadCatalogWithLiveStatus()) {
    if (c.id) catalogById.set(c.id, c);
  }
  const allowedEntries: Array<{ task: BatchUpdateTask; decision: ReturnType<typeof evaluatePackageAccess> }> = [];
  const blockedResults: BatchUpdateItemResult[] = [];

  for (const task of validTasks) {
    const catItem = task.inArchive ? catalogById.get(task.id) || null : null;
    const pkgForPolicy = {
      id: task.id,
      archiveItemId: task.inArchive ? task.id : catItem?.id || null,
      inArchive: Boolean(task.inArchive),
      source: task.inArchive ? 'archive' : task.packageManager || 'winget',
      packageManager:
        task.packageManager || catItem?.packageManager || (task.wingetId || catItem?.wingetId ? 'winget' : ''),
      packageId: task.packageId || task.wingetId || catItem?.packageId || catItem?.wingetId || '',
      wingetId: task.wingetId || catItem?.wingetId || '',
      name: task.name || catItem?.name || task.id,
      installMode:
        (typeof catItem?.installMode === 'string' ? catItem.installMode : '') || task.installMode || 'interactive',
    };

    const decision = evaluatePackageAccess(pkgForPolicy, 'update');
    if (!decision.allowed) {
      blockedResults.push({
        id: task.id,
        name: pkgForPolicy.name,
        status: 'error',
        policyBlocked: true,
        adwareConflict: decision.adwareConflict,
        error: decision.error,
      });
      continue;
    }

    allowedEntries.push({ task, decision });
  }

  if (allowedEntries.length === 0 && blockedResults.length > 0) {
    return {
      success: false,
      policyBlocked: true,
      completed: 0,
      failed: blockedResults.length,
      skipped: 0,
      canceled: false,
      error: blockedResults[0].error,
      results: blockedResults,
    };
  }

  if (
    !skipAutoAdminPrompt &&
    process.platform === 'win32' &&
    allowedEntries.length >= 2 &&
    getConfig().autoRequestAdminForBatch === true &&
    !(await isProcessElevated()) &&
    !isAdminSessionActive()
  ) {
    await startAdminSession().catch(() => null);
  }

  const job = createJob({
    type: 'batch-update',
    title: 'Ausgewählte Pakete aktualisieren',
    dedupeKey: 'batch-update',
    cancelable: true,
  });
  if (!job) {
    return { success: false, alreadyRunning: true, error: 'Eine Massenaktualisierung läuft bereits.' };
  }

  let completed = 0;
  let failed = blockedResults.length;
  let skipped = 0;
  const results: BatchUpdateItemResult[] = [...blockedResults];

  try {
    for (let i = 0; i < allowedEntries.length; i++) {
      if (job.signal.aborted) break;

      const { task, decision } = allowedEntries[i];
      const taskName = task.name || task.id;
      const forceSilent = Boolean(decision.silentOnly);
      const basePct = (i / allowedEntries.length) * 100;
      const prefix = `[${i + 1}/${allowedEntries.length}] ${taskName}`;
      const cfgNow = getConfig();
      const catalogMatch = task.inArchive ? catalogById.get(task.id) || null : null;
      const execTarget = resolveUpdateExecutionTarget({
        entry: task,
        catalogItem: catalogMatch,
        requestedProvider: task.packageManager || '',
        strictRequestedProvider: false,
        providerPriority: cfgNow.providerPriority,
        multiProviderStrategy: cfgNow.multiProviderStrategy,
        strictOriginLock: cfgNow.strictOriginLock,
        enabledProviders: cfgNow.enabledProviders,
        versionCompareDepth: cfgNow.versionCompareDepth ?? 3,
      });
      const lockedOriginPm = execTarget.lockedToOriginProvider || null;
      const pinnedPm = normalizeProviderId(task.pinnedProvider || catalogMatch?.pinnedProvider || '') || null;

      if (task.inArchive) {
        let catItem = loadCatalogWithLiveStatus().find((c) => c.id === task.id);
        if (!catItem) {
          failed++;
          results.push({ id: task.id, name: taskName, status: 'error', error: 'Archiv-Eintrag nicht gefunden.' });
          continue;
        }

        if (
          cfgNow.strictOriginLock !== false &&
          lockedOriginPm &&
          isIsolatedProvider(lockedOriginPm) &&
          pinnedPm !== 'archive' &&
          (task.isInstalled || catItem.isInstalled)
        ) {
          const lockedProv = execTarget.provider === lockedOriginPm ? getProvider(lockedOriginPm) : null;
          if (lockedProv?.capabilities?.install && execTarget.packageId && typeof lockedProv.install === 'function') {
            job.update(basePct + 50 / allowedEntries.length, `${prefix}: Aktualisiere via ${lockedProv.name}...`);
            const instRes =
              typeof lockedProv.upgrade === 'function'
                ? await lockedProv.upgrade(execTarget.packageId, {
                    silent: forceSilent,
                    targetVersion: execTarget.targetVersion || task.toVersion || catItem.webVersion || '',
                    itemName: catItem.name,
                    signal: job.signal,
                    useJob: false,
                  })
                : await lockedProv.install(execTarget.packageId, {
                    upgrade: true,
                    silent: forceSilent,
                    targetVersion: execTarget.targetVersion || task.toVersion || catItem.webVersion || '',
                    itemName: catItem.name,
                    signal: job.signal,
                    useJob: false,
                  });
            if (instRes?.success) {
              completed++;
              results.push({ id: task.id, name: taskName, status: 'done' });
            } else if (instRes?.canceled) {
              skipped++;
              results.push({ id: task.id, name: taskName, status: 'canceled' });
            } else {
              failed++;
              results.push({
                id: task.id,
                name: taskName,
                status: 'error',
                error: instRes?.error || `${lockedProv.name} fehlgeschlagen`,
              });
            }
          } else {
            failed++;
            results.push({
              id: task.id,
              name: taskName,
              status: 'error',
              error: `Origin-Lock aktiv: ${catItem.name} wurde über ${lockedOriginPm} installiert.`,
            });
          }
          continue;
        }

        let setupFile = catItem.lastFiles?.[0] || '';
        let targetVersion: string | null = setupFile ? extractVersion(getBaseName(setupFile)) : null;

        if (task.hasWebUpdate && canDownloadOnline({ ...catItem, inArchive: true })) {
          job.update(basePct, `${prefix}: Lade Online-Update ins Archiv...`);
          const dlRes = await downloadWebUpdate(catItem, {
            useJob: false,
            signal: job.signal,
            onProgress: (_pct, detail) => job.update(basePct, `${prefix}: ${detail}`),
          });

          if (job.signal.aborted) break;
          if (!dlRes?.success) {
            if (dlRes?.canceled) {
              skipped++;
              results.push({ id: task.id, name: taskName, status: 'canceled' });
            } else {
              failed++;
              results.push({
                id: task.id,
                name: taskName,
                status: 'error',
                error: dlRes?.error || 'Download fehlgeschlagen',
              });
            }
            continue;
          }

          setupFile = dlRes.filePath || setupFile;
          targetVersion = dlRes.version || targetVersion;
          catItem = loadCatalogWithLiveStatus().find((c) => c.id === task.id) || catItem;
          if (!setupFile && catItem.lastFiles?.[0]) {
            setupFile = catItem.lastFiles[0];
          }
        }

        if (task.isInstalled || catItem.isInstalled) {
          let instRes: { success?: boolean; canceled?: boolean; error?: string | null } | null = null;
          if (
            !setupFile ||
            (pinnedPm && pinnedPm !== 'archive' && execTarget.provider === pinnedPm && execTarget.packageId)
          ) {
            const archivePm = String(execTarget.provider || catItem.packageManager || '')
              .trim()
              .toLowerCase();
            const archivePkgId = String(execTarget.packageId || catItem.packageId || catItem.wingetId || '').trim();
            const archiveProv = archivePm ? getProvider(archivePm) : null;
            if (archiveProv?.capabilities?.install && archivePkgId && typeof archiveProv.install === 'function') {
              job.update(basePct + 50 / allowedEntries.length, `${prefix}: Aktualisiere via ${archiveProv.name}...`);
              const provTargetVer = execTarget.targetVersion || task.toVersion || catItem.webVersion || '';
              instRes =
                typeof archiveProv.upgrade === 'function'
                  ? await archiveProv.upgrade(archivePkgId, {
                      silent: forceSilent,
                      targetVersion: provTargetVer,
                      itemName: catItem.name,
                      signal: job.signal,
                      useJob: false,
                    })
                  : await archiveProv.install(archivePkgId, {
                      upgrade: true,
                      silent: forceSilent,
                      targetVersion: provTargetVer,
                      itemName: catItem.name,
                      signal: job.signal,
                      useJob: false,
                    });
              if (instRes?.success && !instRes.canceled && provTargetVer) {
                try {
                  await persistVerifiedUpdateVersionAsync({
                    reportedVersion: null,
                    targetVersion: provTargetVer,
                    previousVersion: catItem.installedVersion || null,
                    archiveItemId: catItem.id || task.id,
                    keyInput: {
                      id: catItem.id || task.id,
                      archiveItemId: catItem.id || task.id,
                      name: catItem.name || taskName,
                      packageManager: archivePm,
                      packageId: archivePkgId,
                      providerBindings: catItem.providerBindings,
                    },
                  });
                } catch {
                  // Ignorieren
                }
              }
            } else {
              failed++;
              results.push({ id: task.id, name: taskName, status: 'error', error: 'Keine Setup-Datei im Archiv.' });
              continue;
            }
          } else {
            job.update(basePct + 50 / allowedEntries.length, `${prefix}: Starte Installation...`);
            instRes = await executeAndVerifyInstaller({
              itemId: catItem.id,
              itemName: catItem.name,
              sourcePath: setupFile,
              targetVersion: targetVersion || catItem.webVersion || null,
              useJob: false,
              signal: job.signal,
              confirmFinishedSignal: job.confirmFinishedSignal,
              allowSilent: forceSilent || Boolean(allowSilent),
              silent: forceSilent ? true : null,
              action: 'update',
              onProgress: (_pct, detail, meta) =>
                job.update(basePct + 50 / allowedEntries.length, `${prefix}: ${detail}`, meta),
            });
          }

          if (instRes?.success) {
            completed++;
            results.push({ id: task.id, name: taskName, status: 'done' });
          } else if (instRes?.canceled) {
            skipped++;
            results.push({ id: task.id, name: taskName, status: 'canceled' });
          } else {
            failed++;
            results.push({
              id: task.id,
              name: taskName,
              status: 'error',
              error: instRes?.error || 'Setup fehlgeschlagen',
            });
          }
        } else {
          // Nicht auf PC installiert, aber Web-Update erfolgreich ins Archiv geladen
          completed++;
          results.push({ id: task.id, name: taskName, status: 'done' });
        }
        continue;
      }

      if (!execTarget.allowed) {
        failed++;
        results.push({
          id: task.id,
          name: taskName,
          status: 'error',
          error: execTarget.error || 'Update durch Origin-Lock blockiert.',
        });
        continue;
      }

      // Nicht-Archiv-Programm -> Provider Update (Silent bleibt strikt opt-in, Standard interaktiv, ausser Policy erzwingt silent-only)
      const taskPm = String(execTarget.provider || task.packageManager || '')
        .trim()
        .toLowerCase();
      const taskPkgId = String(execTarget.packageId || task.packageId || '').trim();
      const provider = taskPm ? getProvider(taskPm) : null;
      if (provider?.capabilities?.install && taskPkgId && typeof provider.install === 'function') {
        job.update(basePct, `${prefix}: Aktualisiere via ${provider.name}...`);
        const provTargetVer = execTarget.targetVersion || task.toVersion || '';
        const provRes =
          typeof provider.upgrade === 'function'
            ? await provider.upgrade(taskPkgId, {
                silent: forceSilent,
                targetVersion: provTargetVer,
                itemName: taskName,
                signal: job.signal,
                useJob: false,
              })
            : await provider.install(taskPkgId, {
                upgrade: true,
                silent: forceSilent,
                targetVersion: provTargetVer,
                itemName: taskName,
                signal: job.signal,
                useJob: false,
              });

        if (job.signal.aborted) break;

        if (!provRes?.success) {
          if (provRes?.canceled) {
            skipped++;
            results.push({ id: task.id, name: taskName, status: 'canceled' });
          } else {
            failed++;
            results.push({
              id: task.id,
              name: taskName,
              status: 'error',
              error: provRes?.error || `${provider.name} fehlgeschlagen`,
            });
          }
          continue;
        }

        if (provTargetVer) {
          try {
            await persistVerifiedUpdateVersionAsync({
              reportedVersion: null,
              targetVersion: provTargetVer,
              previousVersion: typeof task.fromVersion === 'string' ? task.fromVersion : null,
              archiveItemId: null,
              keyInput: {
                id: task.id,
                name: taskName,
                packageManager: taskPm,
                packageId: taskPkgId,
                providerBindings: task.providerBindings,
              },
            });
          } catch {
            // Ignorieren
          }
        }

        if (provider.capabilities.supportsArchiveDownload) {
          const saveMode = task.archiveSaveSpec?.saveMode || cfgNow.archiveSaveMode || 'none';
          if (saveMode !== 'none') {
            job.update(basePct + 60 / allowedEntries.length, `${prefix}: Speichere Setup im Archiv...`);
            await saveUpdatedPackageToArchive(
              { ...task, packageManager: taskPm, packageId: taskPkgId },
              task.archiveSaveSpec,
              job.signal
            );
            if (job.signal.aborted) break;
          }
        }

        completed++;
        results.push({ id: task.id, name: taskName, status: 'done' });
      } else {
        skipped++;
        results.push({ id: task.id, name: taskName, status: 'skipped', error: 'Keine unterstützte Update-Quelle' });
      }
    }

    if (job.signal.aborted) {
      return { success: false, canceled: true, completed, failed, skipped, results };
    }

    const parts = [`${completed} aktualisiert`];
    if (skipped > 0) parts.push(`${skipped} übersprungen`);
    if (failed > 0) parts.push(`${failed} fehlgeschlagen`);
    job.finish(failed > 0 && completed === 0 ? 'error' : 'done', parts.join(' · '), { autoRemoveMs: 5000 });
    return { success: true, completed, failed, skipped, canceled: false, results };
  } catch (e: unknown) {
    if (isAbortError(e) || job.signal.aborted) {
      return { success: false, canceled: true, completed, failed, skipped, results };
    }
    const message = getErrorMessage(e);
    job.finish('error', message, { autoRemoveMs: 6000 });
    return { success: false, error: message };
  }
}
