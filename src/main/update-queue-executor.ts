import type { TranslateFn } from '../shared/installer-logic.ts';
import type { InstallerWatchMeta } from '../shared/installer-watch-logic.ts';
import type { CatalogItem } from '../shared/ipc-contract.ts';
import { resolveUpdateExecutionTarget } from '../shared/multi-provider-logic.ts';
import type { PolicyAction, PolicyEvaluationResult, PolicyPackageSubject } from '../shared/policy-logic.ts';
import { isIsolatedProvider, normalizeProviderId } from '../shared/provider-lifecycle-logic.ts';
import { canDownloadOnline, getBaseName } from '../shared/unified-packages.ts';
import type {
  UpdateQueueEntry,
  UpdateQueueExecutionResult,
  UpdateQueueExecutorContext,
} from '../shared/update-queue-core.ts';
import { extractVersion } from '../shared/version.ts';

export interface ArchiveSaveSpecLike {
  saveMode?: string;
  targetDir?: string;
  collisionMode?: string;
}

interface QueueExecutorConfigLike {
  archiveSaveMode?: string;
  providerPriority?: readonly string[];
  multiProviderStrategy?: string;
  strictOriginLock?: boolean;
  enabledProviders?: readonly string[];
  versionCompareDepth?: number;
}

interface QueueExecutorProviderActionResult {
  success?: boolean;
  canceled?: boolean;
  manualVerify?: boolean;
  detail?: string;
  error?: string;
}

interface QueueExecutorProviderLike {
  id?: string;
  name: string;
  capabilities?: {
    install?: boolean;
    supportsArchiveDownload?: boolean;
    [key: string]: unknown;
  };
  install?: (
    packageId: string,
    opts?: {
      upgrade?: boolean;
      silent?: boolean;
      targetVersion?: string;
      itemName?: string;
      signal?: AbortSignal;
      confirmFinishedSignal?: AbortSignal;
      onProgress?: ((pct: number | null, detail: string, meta?: Partial<InstallerWatchMeta>) => void) | null;
      useJob?: boolean;
    }
  ) => Promise<QueueExecutorProviderActionResult>;
  upgrade?: (
    packageId: string,
    opts?: {
      silent?: boolean;
      targetVersion?: string;
      itemName?: string;
      signal?: AbortSignal;
      confirmFinishedSignal?: AbortSignal;
      onProgress?: ((pct: number | null, detail: string, meta?: Partial<InstallerWatchMeta>) => void) | null;
      useJob?: boolean;
    }
  ) => Promise<QueueExecutorProviderActionResult>;
}

interface QueueDownloadWebUpdateResult {
  success?: boolean;
  canceled?: boolean;
  error?: string;
  filePath?: string;
  version?: string | null;
}

interface QueueExecuteInstallerParams {
  itemId?: string;
  itemName?: string;
  sourcePath: string;
  targetVersion?: string | null;
  useJob?: boolean;
  signal?: AbortSignal | null;
  confirmFinishedSignal?: AbortSignal | null;
  allowSilent?: boolean;
  silent?: boolean | null;
  action?: 'install' | 'update';
  onProgress?: ((pct: number | null, detail: string, meta?: Partial<InstallerWatchMeta>) => void) | null;
}

interface QueueUninstallSoftwareParams {
  packageId?: string;
  packageManager?: string;
  uninstallString?: string;
  quietUninstallString?: string;
  itemName?: string;
  archiveItemId?: string | null;
  silent?: boolean;
  useJob?: boolean;
  signal?: AbortSignal | null;
  onProgress?: ((pct: number | null, detail: string) => void) | null;
}

interface QueueUninstallSoftwareResult {
  success?: boolean;
  canceled?: boolean;
  error?: string;
}

export interface CreateUpdateQueueExecutorDeps {
  getConfig: () => QueueExecutorConfigLike;
  loadCatalogWithLiveStatus: () => CatalogItem[];
  evaluatePackageAccess: (
    pkg: PolicyPackageSubject | Record<string, unknown> | null | undefined,
    action?: PolicyAction
  ) => PolicyEvaluationResult;
  getProvider: (id: string) => QueueExecutorProviderLike | null | undefined;
  downloadWebUpdate: (
    item: CatalogItem,
    opts?: {
      useJob?: boolean;
      signal?: AbortSignal | null;
      onProgress?: ((pct: number | null, detail: string) => void) | null;
    }
  ) => Promise<QueueDownloadWebUpdateResult>;
  executeAndVerifyInstaller: (params: QueueExecuteInstallerParams) => Promise<UpdateQueueExecutionResult>;
  uninstallSoftware: (params: QueueUninstallSoftwareParams) => Promise<QueueUninstallSoftwareResult>;
  isAdminSessionActive: () => boolean;
  saveUpdatedPackageToArchive?: (
    entry: UpdateQueueEntry & { packageManager: string; packageId: string },
    saveSpec: ArchiveSaveSpecLike | null | undefined,
    signal: AbortSignal | undefined
  ) => Promise<unknown>;
  onProviderUpdateSucceeded?: (info: {
    entry: UpdateQueueEntry;
    packageManager: string;
    packageId: string;
    targetVersion: string;
    archiveItemId?: string | null;
  }) => Promise<void> | void;
  t?: TranslateFn | null;
}

export interface QueuePolicyCheckResult {
  allowed: boolean;
  silentOnly: boolean;
  adwareConflict: boolean;
  reason: string;
  error: string;
}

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

/**
 * Prueft die Zugriffsrichtlinie fuer einen Queue-Eintrag.
 * Bei `uninstallFirst: true` werden sowohl `update` als auch `install` geprueft,
 * damit kein Programm deinstalliert wird, dessen Neuinstallation per Policy blockiert waere.
 */
export function evaluateQueueAccessPolicy(
  pkgSubject: PolicyPackageSubject,
  {
    uninstallFirst = false,
    evaluatePackageAccess,
  }: {
    uninstallFirst?: boolean;
    evaluatePackageAccess: CreateUpdateQueueExecutorDeps['evaluatePackageAccess'];
  }
): QueuePolicyCheckResult {
  const updateDecision = evaluatePackageAccess(pkgSubject, 'update');
  if (!updateDecision.allowed) {
    return {
      allowed: false,
      silentOnly: Boolean(updateDecision.silentOnly),
      adwareConflict: Boolean(updateDecision.adwareConflict),
      reason: updateDecision.reason,
      error: updateDecision.error,
    };
  }

  if (uninstallFirst) {
    const installDecision = evaluatePackageAccess(pkgSubject, 'install');
    if (!installDecision.allowed) {
      return {
        allowed: false,
        silentOnly: Boolean(installDecision.silentOnly),
        adwareConflict: Boolean(installDecision.adwareConflict),
        reason: installDecision.reason,
        error: installDecision.error,
      };
    }

    return {
      allowed: true,
      silentOnly: Boolean(updateDecision.silentOnly || installDecision.silentOnly),
      adwareConflict: false,
      reason: installDecision.reason || updateDecision.reason,
      error: '',
    };
  }

  return {
    allowed: true,
    silentOnly: Boolean(updateDecision.silentOnly),
    adwareConflict: false,
    reason: updateDecision.reason,
    error: '',
  };
}

/**
 * Erzeugt den testbaren, Electron-freien Executor fuer sequentielle Update-Queue-Eintraege
 * inkl. atomarem `uninstallFirst`-Ablauf (Deinstallation -> Fresh-Install).
 */
export function createUpdateQueueExecutor(
  deps: CreateUpdateQueueExecutorDeps
): (entry: UpdateQueueEntry, context: UpdateQueueExecutorContext) => Promise<UpdateQueueExecutionResult> {
  const translateFn = deps.t || null;

  return async function executeQueueItem(
    entry: UpdateQueueEntry,
    { signal, confirmFinishedSignal, onProgress }: UpdateQueueExecutorContext
  ): Promise<UpdateQueueExecutionResult> {
    try {
      if (signal?.aborted) {
        return { success: false, canceled: true };
      }

      let catalogMatch: CatalogItem | null = null;
      if (entry.inArchive && entry.itemId) {
        catalogMatch = deps.loadCatalogWithLiveStatus().find((c) => c.id === entry.itemId) || null;
      }

      const uninstallFirst = Boolean(entry.uninstallFirst || entry.uninstallBeforeUpdate);
      const policySubject: PolicyPackageSubject = {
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
      };

      const runtimePolicyDecision = evaluateQueueAccessPolicy(policySubject, {
        uninstallFirst,
        evaluatePackageAccess: deps.evaluatePackageAccess,
      });

      if (!runtimePolicyDecision.allowed) {
        return {
          success: false,
          policyBlocked: true,
          adwareConflict: runtimePolicyDecision.adwareConflict,
          error: runtimePolicyDecision.error,
        };
      }

      const useSilent = !entry.interactiveRequired && (runtimePolicyDecision.silentOnly || entry.mode === 'silent');

      const runPreUpdateUninstall = async (
        catItem: CatalogItem | null = null,
        preferredPm = '',
        preferredPkgId = ''
      ): Promise<UpdateQueueExecutionResult> => {
        const cleanPreferredPm = preferredPm && preferredPm !== 'archive' ? normalizeProviderId(preferredPm) : '';
        const cleanEntryPm =
          entry.packageManager && entry.packageManager !== 'archive' ? normalizeProviderId(entry.packageManager) : '';
        const cleanCatPm =
          catItem?.packageManager && catItem.packageManager !== 'archive'
            ? normalizeProviderId(catItem.packageManager)
            : '';
        const uninstallPkgId = String(
          preferredPkgId || entry.packageId || catItem?.packageId || catItem?.wingetId || ''
        ).trim();
        const uninstallPm = cleanPreferredPm || cleanEntryPm || cleanCatPm || (uninstallPkgId ? 'winget' : '');
        const catUninstallString = typeof catItem?.uninstallString === 'string' ? catItem.uninstallString : '';
        const catQuietUninstallString =
          typeof catItem?.quietUninstallString === 'string' ? catItem.quietUninstallString : '';
        const uninstallString = String(entry.uninstallString || catUninstallString || '').trim();
        const quietUninstallString = String(entry.quietUninstallString || catQuietUninstallString || '').trim();

        onProgress?.(
          null,
          useSilent
            ? `🗑️ ${tr(translateFn, 'queue.stepUninstallingSilent', {}, 'Deinstalliere alte Version (Silent)...')}`
            : `🗑️ ${tr(translateFn, 'queue.stepUninstalling', {}, 'Deinstalliere alte Version...')}`
        );
        const unRes = await deps.uninstallSoftware({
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
          return {
            success: false,
            error:
              unRes?.error ||
              tr(translateFn, 'queue.stepUninstallFailed', {}, 'Deinstallation vor Update fehlgeschlagen.'),
          };
        }
        return { success: true };
      };

      const cfg = deps.getConfig();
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

      const runResolvedProviderInstallOrUpgrade = async (
        pmId: string,
        pkgId: string,
        targetVer: string,
        displayName: string
      ): Promise<UpdateQueueExecutionResult> => {
        const provider = pmId ? deps.getProvider(pmId) : null;
        if (!provider?.capabilities?.install || !pkgId || typeof provider.install !== 'function') {
          return {
            success: false,
            error: `Provider "${pmId || 'unbekannt'}" unterstützt keine automatische Aktualisierung.`,
          };
        }
        const adminSuffix = deps.isAdminSessionActive()
          ? tr(translateFn, 'queue.adminSuffix', {}, ' (Admin-Sitzung)')
          : '';
        onProgress?.(
          null,
          uninstallFirst
            ? useSilent
              ? `⚡ ${tr(translateFn, 'queue.stepInstallingProviderSilent', { provider: provider.name, adminSuffix }, `Installiere neueste Version still über ${provider.name}${adminSuffix}...`)}`
              : `🖱️ ${tr(translateFn, 'queue.stepInstallingProvider', { provider: provider.name, adminSuffix }, `Installiere neueste Version über ${provider.name}${adminSuffix}...`)}`
            : useSilent
              ? `⚡ ${tr(translateFn, 'queue.stepUpdatingProviderSilent', { provider: provider.name, adminSuffix }, `Aktualisiere still über ${provider.name}${adminSuffix}...`)}`
              : `🖱️ ${tr(translateFn, 'queue.stepUpdatingProvider', { provider: provider.name, adminSuffix }, `Aktualisiere über ${provider.name}${adminSuffix}...`)}`
        );
        const res =
          !uninstallFirst && typeof provider.upgrade === 'function'
            ? await provider.upgrade(pkgId, {
                silent: useSilent,
                targetVersion: targetVer || '',
                itemName: displayName,
                signal,
                confirmFinishedSignal,
                onProgress: (pct, detail, meta) => onProgress?.(pct, detail, meta),
                useJob: false,
              })
            : await provider.install(pkgId, {
                upgrade: !uninstallFirst,
                silent: useSilent,
                targetVersion: targetVer || '',
                itemName: displayName,
                signal,
                confirmFinishedSignal,
                onProgress: (pct, detail, meta) => onProgress?.(pct, detail, meta),
                useJob: false,
              });
        const ok = Boolean(res?.success);
        if (
          ok &&
          !res?.canceled &&
          !res?.manualVerify &&
          targetVer &&
          typeof deps.onProviderUpdateSucceeded === 'function'
        ) {
          try {
            await deps.onProviderUpdateSucceeded({
              entry,
              packageManager: pmId,
              packageId: pkgId,
              targetVersion: targetVer,
              archiveItemId: entry.inArchive ? entry.itemId : catalogMatch?.id || null,
            });
          } catch {
            // Praefix-Persistenzfehler darf abgeschlossenes Update nicht fehlschlagen lassen
          }
        }
        return {
          success: ok,
          canceled: Boolean(res?.canceled),
          manualVerify: Boolean(res?.manualVerify),
          detail: res?.detail,
          error: res?.error || undefined,
        };
      };

      if (entry.inArchive) {
        let catItem = deps.loadCatalogWithLiveStatus().find((c) => c.id === entry.itemId);
        if (!catItem) {
          return { success: false, error: 'Archiv-Eintrag nicht gefunden.' };
        }

        // strictOriginLock-Schutz: Isolierte Oekosysteme (Scoop, MS Store, npm, pip, cargo, dotnet, ...)
        // niemals mit Archiv-EXE/Winget ueberschreiben.
        if (
          cfg.strictOriginLock !== false &&
          lockedOriginPm &&
          isIsolatedProvider(lockedOriginPm) &&
          pinnedPm !== 'archive' &&
          (entry.isInstalled || catItem.isInstalled)
        ) {
          if (execTarget.provider === lockedOriginPm && execTarget.packageId) {
            if (uninstallFirst) {
              const unRes = await runPreUpdateUninstall(catItem, execTarget.provider, execTarget.packageId);
              if (!unRes.success) return unRes;
            }
            return runResolvedProviderInstallOrUpgrade(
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
        let targetVersion: string | null = setupFile ? extractVersion(getBaseName(setupFile)) : null;

        if (entry.hasWebUpdate && canDownloadOnline({ ...catItem, inArchive: true })) {
          onProgress?.(null, tr(translateFn, 'queue.stepDownloadingArchive', {}, 'Lade Online-Update ins Archiv...'));
          const dlRes = await deps.downloadWebUpdate(catItem, {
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
          catItem = deps.loadCatalogWithLiveStatus().find((c) => c.id === entry.itemId) || catItem;
          if (!setupFile && catItem.lastFiles?.[0]) {
            setupFile = catItem.lastFiles[0];
          }
        }

        if (uninstallFirst) {
          const preferredUninstallPm =
            pinnedPm && pinnedPm !== 'archive' && execTarget.provider === pinnedPm
              ? execTarget.provider
              : lockedOriginPm || (execTarget.provider !== 'archive' ? execTarget.provider || '' : '');
          const preferredUninstallPkgId = preferredUninstallPm ? execTarget.packageId || '' : '';
          const unRes = await runPreUpdateUninstall(catItem, preferredUninstallPm, preferredUninstallPkgId);
          if (!unRes.success) return unRes;
        }

        if (entry.isInstalled || catItem.isInstalled || uninstallFirst) {
          const adminSuffix = deps.isAdminSessionActive()
            ? tr(translateFn, 'queue.adminSuffix', {}, ' (Admin-Sitzung)')
            : '';
          // Wenn ein Nicht-Archiv-Provider explizit angeheftet ist (pinnedProvider), diesen nutzen
          if (pinnedPm && pinnedPm !== 'archive' && execTarget.provider === pinnedPm && execTarget.packageId) {
            return runResolvedProviderInstallOrUpgrade(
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
            const archiveProv = archivePm ? deps.getProvider(archivePm) : null;
            if (archiveProv?.capabilities?.install && archivePkgId) {
              return runResolvedProviderInstallOrUpgrade(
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
                ? `⚡ ${tr(translateFn, 'queue.stepStartingReinstallSilent', { adminSuffix }, `Starte stille Neuinstallation${adminSuffix}...`)}`
                : `🖱️ ${tr(translateFn, 'queue.stepStartingReinstall', { adminSuffix }, `Starte Neuinstallation${adminSuffix}...`)}`
              : useSilent
                ? `⚡ ${tr(translateFn, 'queue.stepStartingInstallerSilent', { adminSuffix }, `Starte stillen Installer${adminSuffix}...`)}`
                : `🖱️ ${tr(translateFn, 'queue.stepStartingInstaller', { adminSuffix }, `Starte Installer${adminSuffix}...`)}`
          );
          return await deps.executeAndVerifyInstaller({
            itemId: catItem.id,
            itemName: catItem.name,
            sourcePath: setupFile,
            targetVersion: targetVersion || catItem.webVersion || entry.toVersion || null,
            useJob: false,
            signal,
            confirmFinishedSignal,
            allowSilent: useSilent,
            silent: useSilent ? true : null,
            action: uninstallFirst ? 'install' : 'update',
            onProgress: (pct, detail, meta) => onProgress?.(pct, detail, meta),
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
      const provider = pkgPm ? deps.getProvider(pkgPm) : null;
      if (provider?.capabilities?.install && pkgId) {
        if (uninstallFirst) {
          const unRes = await runPreUpdateUninstall(null, pkgPm, pkgId);
          if (!unRes.success) return unRes;
        }

        const updRes = await runResolvedProviderInstallOrUpgrade(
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

        if (provider.capabilities.supportsArchiveDownload && typeof deps.saveUpdatedPackageToArchive === 'function') {
          const saveSpec = entry.archiveSaveSpec as ArchiveSaveSpecLike | null | undefined;
          const saveMode = saveSpec?.saveMode || cfg.archiveSaveMode || 'none';
          if (saveMode !== 'none') {
            onProgress?.(null, tr(translateFn, 'queue.stepSavingArchive', {}, 'Speichere Setup im Archiv...'));
            await deps.saveUpdatedPackageToArchive(
              { ...entry, packageManager: pkgPm, packageId: pkgId },
              saveSpec,
              signal
            );
            if (signal?.aborted) return { success: false, canceled: true };
          }
        }

        return { success: true };
      }

      return { success: false, error: 'Keine unterstützte Update-Quelle vorhanden.' };
    } finally {
      onProgress?.(null, undefined, {
        waitingForInstaller: false,
        canVerifyManually: false,
        stalledHint: false,
        installerWaitingSince: null,
      });
    }
  };
}
