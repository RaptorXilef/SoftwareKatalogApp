import fs from 'node:fs';
import path from 'node:path';
import { app, shell } from 'electron';
import {
  classifyInstallerExitCode,
  isArchivePackageExtension,
  normalizeInstallMode,
  resolveInstallExecutionPlan,
  sanitizeInnoInfFileName,
  sanitizeSilentArgs,
} from '../shared/installer-logic.ts';
import {
  evaluateInstallerWatchState,
  INSTALLER_WATCH_STALLED_MS,
  type InstallerWatchMeta,
} from '../shared/installer-watch-logic.ts';
import type { CatalogItem } from '../shared/ipc-contract.ts';
import { compareVersions, extractVersion } from '../shared/version.ts';
import {
  buildVerifiedVersionKeys,
  isCompatibleReportedVersion,
  isZeroPaddedPeVersionMatch,
  type VerifiedUpdateVersionMap,
} from '../shared/version-refinement-logic.ts';
import { evaluatePackageAccess } from './auth-service.ts';
import { verifyInstallerBinary } from './binary-integrity.ts';
import { loadCatalogWithLiveStatus } from './catalog-service.ts';
import { getConfig, isInsideTargetDir, persistVerifiedUpdateVersionAsync, saveConfig } from './config.ts';
import { isAdminSessionActive } from './elevated-helper.ts';
import { detectInstallerFile } from './installer-detector.ts';
import { createJob, type JobHandle } from './jobs.ts';
import { appLog } from './logger.ts';
import { getProvider, initDefaultProviders, type ProviderActionResult } from './providers/registry.ts';
import { scanSingleFolder } from './scanner-bridge.ts';
import { runProcessAndGetExitCode } from './windows-process-runner.ts';
import { scanLocalVersions } from './windows-registry-scanner.ts';

export interface ExecuteInstallerParams {
  itemId?: string;
  itemName?: string;
  sourcePath: string;
  targetVersion?: string | null;
  useJob?: boolean;
  onProgress?: ((pct: number | null, detail: string, meta?: Partial<InstallerWatchMeta>) => void) | null;
  signal?: AbortSignal | null;
  confirmFinishedSignal?: AbortSignal | null;
  allowSilent?: boolean;
  silent?: boolean | null;
  installMode?: string | null;
  silentArgs?: string | null;
  innoInfFile?: string | null;
  itemPath?: string | null;
  action?: string | null;
}

export interface ExecuteInstallerResult {
  success: boolean;
  status?: string;
  verified?: boolean;
  manualVerify?: boolean;
  detail?: string;
  newVersion?: string | null;
  exitCode?: number;
  rebootRequired?: boolean;
  rebootInitiated?: boolean;
  effectiveSilent?: boolean;
  adwareProtected?: boolean;
  usedInf?: boolean;
  integrityBlocked?: boolean;
  integrityReason?: string;
  integrityDowngraded?: boolean;
  integrityWarning?: string;
  policyBlocked?: boolean;
  adwareConflict?: boolean;
  code?: string;
  alreadyRunning?: boolean;
  canceled?: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface RecordInnoInfParams {
  itemId?: string;
  itemName?: string;
  itemPath?: string;
  sourcePath?: string;
  infFileName?: string;
}

export interface RecordInnoInfResult {
  success: boolean;
  infFile?: string;
  infPath?: string;
  exitCode?: number;
  alreadyRunning?: boolean;
  canceled?: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface UninstallSoftwareParams {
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

export interface UninstallSoftwareResult {
  success: boolean;
  method?: string;
  exitCode?: number;
  rebootRequired?: boolean;
  alreadyRunning?: boolean;
  canceled?: boolean;
  error?: string;
  [key: string]: unknown;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function getCatalogOptionalString(item: CatalogItem | null, key: string): string {
  if (!item) return '';
  const val = item[key];
  return typeof val === 'string' ? val : '';
}

async function cleanupTempFiles(paths: readonly string[]): Promise<void> {
  for (const p of paths) {
    if (!p) continue;
    try {
      if (fs.existsSync(p)) await fs.promises.unlink(p);
    } catch {
      // Manchmal haelt ein Kindprozess die Datei kurz fest
    }
  }
}

function createLinkedSignalController(signals: ReadonlyArray<AbortSignal | null | undefined>): {
  controller: AbortController;
  dispose: () => void;
} {
  const controller = new AbortController();
  const cleanups: Array<() => void> = [];
  for (const sig of signals) {
    if (!sig) continue;
    if (sig.aborted) {
      controller.abort();
      break;
    }
    const onAbort = (): void => controller.abort();
    sig.addEventListener('abort', onAbort, { once: true });
    cleanups.push(() => sig.removeEventListener('abort', onAbort));
  }
  return {
    controller,
    dispose: () => {
      for (const fn of cleanups) {
        fn();
      }
      cleanups.length = 0;
    },
  };
}

/**
 * Kopiert das Setup lokal ins Temp-Verzeichnis, prueft SHA-256 & Authenticode gegen NAS-TOCTOU,
 * wartet auf den Abschluss, wertet den Windows-ExitCode aus und verifiziert anschliessend die installierte Version.
 * Respektiert `installMode` (`interactive` | `silent` | `interactive-required`) und optionale Inno-`.inf`-Dateien.
 */
export async function executeAndVerifyInstaller({
  itemId = '',
  itemName = '',
  sourcePath,
  targetVersion = null,
  useJob = true,
  onProgress = null,
  signal = null,
  confirmFinishedSignal = null,
  allowSilent = false,
  silent = null,
  installMode = null,
  silentArgs = null,
  innoInfFile = null,
  itemPath = null,
  action = null,
}: ExecuteInstallerParams): Promise<ExecuteInstallerResult> {
  const cfg = getConfig();
  const depth = cfg.versionCompareDepth ?? 3;
  const oldVersion = itemId ? cfg.installedVersions?.[itemId] || null : null;
  const expectedVersion = targetVersion || extractVersion(path.basename(sourcePath));
  const ext = path.extname(sourcePath).toLowerCase();

  let catItem: CatalogItem | null = null;
  if (itemId) {
    catItem = loadCatalogWithLiveStatus().find((c) => c.id === itemId) || null;
  }

  const effectiveMode = normalizeInstallMode(installMode ?? getCatalogOptionalString(catItem, 'installMode'));
  const policyAction =
    action === 'update' || action === 'install' ? action : catItem?.isInstalled || oldVersion ? 'update' : 'install';
  const policyPkg = {
    id: itemId || catItem?.id || '',
    archiveItemId: catItem?.id || itemId || null,
    inArchive: true,
    source: 'archive',
    packageManager: catItem?.packageManager || (catItem?.wingetId ? 'winget' : 'archive'),
    packageId: catItem?.packageId || catItem?.wingetId || '',
    wingetId: catItem?.wingetId || '',
    name: itemName || catItem?.name || path.basename(sourcePath),
    installMode: effectiveMode,
  };
  const policyDecision = evaluatePackageAccess(policyPkg, policyAction);
  if (!policyDecision.allowed) {
    return {
      success: false,
      policyBlocked: true,
      adwareConflict: policyDecision.adwareConflict,
      code: policyDecision.adwareConflict ? 'POLICY_ADWARE_CONFLICT' : 'POLICY_BLOCKED',
      error: policyDecision.error,
    };
  }

  // Archive (.zip, .7z, .rar) lassen sich nicht als Installer ueberwachen -> direkt oeffnen
  if (isArchivePackageExtension(ext) || !['.exe', '.msi', '.msix', '.bat', '.cmd'].includes(ext)) {
    const err = await shell.openPath(sourcePath);
    return err ? { success: false, error: err } : { success: true, status: 'opened' };
  }

  let effectiveSilentArgs = sanitizeSilentArgs(silentArgs ?? getCatalogOptionalString(catItem, 'silentArgs'));
  const effectiveInfName = sanitizeInnoInfFileName(innoInfFile ?? getCatalogOptionalString(catItem, 'innoInfFile'));
  const effectiveItemPath = itemPath || catItem?.path || '';
  let effectiveAllowSilent = silent === null ? Boolean(allowSilent) : Boolean(silent);
  let forceSilent = silent === true;

  if (policyDecision.silentOnly) {
    effectiveAllowSilent = true;
    forceSilent = true;
  }

  if (forceSilent && effectiveMode !== 'interactive-required' && !effectiveSilentArgs && fs.existsSync(sourcePath)) {
    const detected = await detectInstallerFile(sourcePath, {
      name: itemName || catItem?.name || '',
      packageId: catItem?.packageId || catItem?.wingetId || '',
      publisher: getCatalogOptionalString(catItem, 'publisher'),
    });
    if (detected?.success && detected.suggestedArgs) {
      effectiveSilentArgs = sanitizeSilentArgs(detected.suggestedArgs);
    }
  }

  const tempDir = app.getPath('temp');
  const stamp = Date.now();
  const tempPath = path.join(tempDir, `sk_install_${stamp}_${path.basename(sourcePath)}`);

  const sourceInfPath =
    (effectiveMode === 'silent' || forceSilent) &&
    effectiveAllowSilent &&
    effectiveMode !== 'interactive-required' &&
    effectiveInfName &&
    effectiveItemPath
      ? path.join(effectiveItemPath, '_metadata', effectiveInfName)
      : '';
  const hasValidSourceInf = Boolean(sourceInfPath && fs.existsSync(sourceInfPath));
  const tempInfPath = hasValidSourceInf ? path.join(tempDir, `sk_inf_${stamp}_${effectiveInfName}`) : '';

  const plan = resolveInstallExecutionPlan({
    installMode: effectiveMode,
    silentArgs: effectiveSilentArgs,
    innoInfPath: tempInfPath,
    ext,
    allowSilent: effectiveAllowSilent,
    forceSilent,
  });

  if (policyDecision.silentOnly && !plan.effectiveSilent) {
    return {
      success: false,
      policyBlocked: true,
      code: 'POLICY_SILENT_UNAVAILABLE',
      error:
        'Durch Zugriffsrichtlinie blockiert: "Nur Silent" ist aktiv, aber für dieses Setup sind keine sicheren Silent-Parameter bekannt.',
    };
  }

  const displayName = itemName || catItem?.name || path.basename(sourcePath);
  let job: JobHandle | null = null;
  if (useJob) {
    const jobTitle = plan.adwareProtected
      ? `Installation: ${displayName} · 🛡️ Interaktiv (Adware-Schutz)`
      : plan.effectiveSilent
        ? `Stille Installation: ${displayName} ⚡`
        : `Installation: ${displayName}`;
    job = createJob({
      type: 'install',
      title: jobTitle,
      dedupeKey: `install:${itemId}`,
      cancelable: true,
    });
    if (!job) return { success: false, alreadyRunning: true };
  }

  let jobFinished = false;
  const finishJobOnce = (
    status: 'done' | 'error' | 'canceled',
    detail: string,
    opts?: { autoRemoveMs?: number; action?: { label: string; type: string; itemId?: string } | null }
  ): void => {
    if (!job || jobFinished) return;
    jobFinished = true;
    job.finish(status, detail, opts);
  };

  const reportProgress = (pct: number | null, detail: string, watchMeta?: Partial<InstallerWatchMeta>): void => {
    job?.update(pct, detail, watchMeta);
    onProgress?.(pct, detail, watchMeta);
  };

  const linkedCancel = createLinkedSignalController([signal, job?.signal]);
  const linkedConfirm = createLinkedSignalController([confirmFinishedSignal, job?.confirmFinishedSignal]);
  const activeSignal = linkedCancel.controller.signal;
  const activeConfirmSignal = linkedConfirm.controller.signal;
  let watchTimer: ReturnType<typeof setInterval> | null = null;

  const stopInstallerWatch = (): void => {
    if (watchTimer) {
      clearInterval(watchTimer);
      watchTimer = null;
    }
    const clearedMeta: InstallerWatchMeta = {
      waitingForInstaller: false,
      canVerifyManually: false,
      stalledHint: false,
      installerWaitingSince: null,
    };
    job?.setInstallerWatchState?.(clearedMeta);
    onProgress?.(null, '', clearedMeta);
  };

  try {
    if (activeSignal.aborted) {
      finishJobOnce('canceled', 'Installation abgebrochen.', { autoRemoveMs: 3500 });
      return { success: false, canceled: true };
    }

    reportProgress(15, 'Kopiere Setup-Datei aus dem Archiv in lokalen Temp-Ordner...');
    await fs.promises.copyFile(sourcePath, tempPath);
    if (tempInfPath && sourceInfPath) {
      await fs.promises.copyFile(sourceInfPath, tempInfPath);
    }

    if (activeSignal.aborted) {
      await cleanupTempFiles([tempPath, tempInfPath]);
      finishJobOnce('canceled', 'Installation abgebrochen.', { autoRemoveMs: 3500 });
      return { success: false, canceled: true };
    }

    // Integritaets- & Authenticode-Signaturpruefung direkt auf der lokalen Kopie (kein NAS-TOCTOU)
    reportProgress(28, 'Prüfe Datei-Integrität und digitale Signatur...');
    const sourceBaseName = path.basename(sourcePath);
    const expectedSha256 =
      catItem?.fileHashes?.[sourceBaseName] || catItem?.fileHashes?.[sourceBaseName.toLowerCase()] || '';
    const integrityRes = await verifyInstallerBinary(tempPath, {
      expectedSha256,
      requestedSilent: plan.effectiveSilent,
      policySilentOnly: policyDecision.silentOnly,
      signal: activeSignal,
    });

    if (!integrityRes.allowed) {
      appLog.warn('integrity', `Installer blockiert: ${displayName} (${integrityRes.reason})`, {
        jobId: job?.id || null,
        meta: { reason: integrityRes.reason, signatureStatus: integrityRes.signature?.status || '' },
      });
      await cleanupTempFiles([tempPath, tempInfPath]);
      finishJobOnce('error', integrityRes.error || 'Integritätsprüfung fehlgeschlagen.', { autoRemoveMs: 7000 });
      return {
        success: false,
        integrityBlocked: true,
        integrityReason: integrityRes.reason,
        error: integrityRes.error,
        effectiveSilent: false,
        adwareProtected: plan.adwareProtected,
        usedInf: false,
      };
    }

    let effectivePlan = plan;
    let integrityDowngraded = false;
    if (integrityRes.downgradeToInteractive) {
      integrityDowngraded = true;
      appLog.warn('integrity', `Silent-Modus auf Interaktiv herabgestuft: ${displayName}`, {
        jobId: job?.id || null,
        meta: { reason: integrityRes.reason, signatureStatus: integrityRes.signature?.status || '' },
      });
      effectivePlan = resolveInstallExecutionPlan({
        installMode: 'interactive',
        silentArgs: '',
        innoInfPath: '',
        ext,
        allowSilent: false,
        forceSilent: false,
      });
      reportProgress(35, integrityRes.warning || 'Silent-Modus wurde aus Sicherheitsgründen herabgestuft.');
    }

    const adminHint = isAdminSessionActive() ? ' (Admin-Sitzung)' : '';
    const waitStartedAt = Date.now();
    const isInteractiveWait = !effectivePlan.effectiveSilent;
    const initialWatch = evaluateInstallerWatchState({
      waitingForInstaller: isInteractiveWait,
      startedAt: waitStartedAt,
      now: waitStartedAt,
      stalledAfterMs: INSTALLER_WATCH_STALLED_MS,
    });
    const bannerText = `${effectivePlan.bannerHint}${adminHint}`;
    reportProgress(null, bannerText, {
      waitingForInstaller: initialWatch.waitingForInstaller,
      canVerifyManually: initialWatch.canVerifyManually,
      stalledHint: initialWatch.stalledHint,
      installerWaitingSince: initialWatch.installerWaitingSince,
    });

    if (isInteractiveWait) {
      let lastStalledHint = false;
      watchTimer = setInterval(() => {
        if (activeSignal.aborted || activeConfirmSignal.aborted) return;
        const evalNow = evaluateInstallerWatchState({
          waitingForInstaller: true,
          startedAt: waitStartedAt,
          now: Date.now(),
          stalledAfterMs: INSTALLER_WATCH_STALLED_MS,
        });
        if (evalNow.stalledHint !== lastStalledHint) {
          lastStalledHint = evalNow.stalledHint;
          reportProgress(null, bannerText, {
            waitingForInstaller: true,
            canVerifyManually: true,
            stalledHint: evalNow.stalledHint,
            installerWaitingSince: evalNow.installerWaitingSince,
          });
        }
      }, 15_000);
      watchTimer.unref?.();
    }

    const msiArgs = effectivePlan.extraArgs ? `/i "${tempPath}" ${effectivePlan.extraArgs}` : `/i "${tempPath}"`;
    let procRes: Awaited<ReturnType<typeof runProcessAndGetExitCode>>;
    try {
      procRes =
        ext === '.msi'
          ? await runProcessAndGetExitCode('msiexec.exe', msiArgs, {
              signal: activeSignal,
              releaseSignal: activeConfirmSignal,
              interactive: isInteractiveWait,
            })
          : await runProcessAndGetExitCode(tempPath, effectivePlan.extraArgs || '', {
              signal: activeSignal,
              releaseSignal: activeConfirmSignal,
              interactive: isInteractiveWait,
            });
    } finally {
      stopInstallerWatch();
    }

    // Temp-Dateien aufraeumen
    await cleanupTempFiles([tempPath, tempInfPath]);

    if (activeSignal.aborted || procRes.aborted) {
      finishJobOnce('canceled', 'Installation abgebrochen.', { autoRemoveMs: 3500 });
      return {
        success: false,
        canceled: true,
        effectiveSilent: effectivePlan.effectiveSilent,
        adwareProtected: effectivePlan.adwareProtected,
        usedInf: effectivePlan.usedInf,
        integrityDowngraded,
        integrityWarning: integrityRes.warning || '',
      };
    }

    const manualVerify = Boolean(procRes.releasedManually || activeConfirmSignal.aborted);

    if (!manualVerify && procRes.error) {
      const msg = procRes.error;
      const wasCanceled = /abgebrochen|canceled|cancelled|1223/i.test(msg);
      finishJobOnce(
        wasCanceled ? 'canceled' : 'error',
        wasCanceled ? 'Installation durch Benutzer abgebrochen.' : msg,
        {
          autoRemoveMs: 4000,
        }
      );
      return {
        success: false,
        canceled: wasCanceled,
        error: msg,
        effectiveSilent: effectivePlan.effectiveSilent,
        adwareProtected: effectivePlan.adwareProtected,
        usedInf: effectivePlan.usedInf,
        integrityDowngraded,
        integrityWarning: integrityRes.warning || '',
      };
    }

    const exitCode = manualVerify ? 0 : procRes.exitCode;

    const classified = classifyInstallerExitCode(exitCode);
    if (!manualVerify && classified.canceled) {
      finishJobOnce('canceled', 'Installation wurde abgebrochen.', { autoRemoveMs: 3500 });
      return {
        success: false,
        canceled: true,
        exitCode,
        effectiveSilent: effectivePlan.effectiveSilent,
        adwareProtected: effectivePlan.adwareProtected,
        usedInf: effectivePlan.usedInf,
        integrityDowngraded,
        integrityWarning: integrityRes.warning || '',
      };
    }

    // Kurz warten (Windows-Registry braucht manchmal ~1 Sekunde zum Flushen)
    reportProgress(85, 'Prüfe installierte Version auf diesem PC...');
    await new Promise((r) => setTimeout(r, manualVerify ? 400 : 1500));

    const verifyRes = itemId ? await scanLocalVersions({ itemIds: [itemId], silent: true }) : { success: false };
    const newVersion = itemId && verifyRes.versions ? verifyRes.versions[itemId] || null : null;

    const reachedTarget = Boolean(
      expectedVersion &&
        newVersion &&
        (isZeroPaddedPeVersionMatch(newVersion, expectedVersion) ||
          compareVersions(newVersion, expectedVersion, depth) >= 0)
    );
    const bumpedVersion = Boolean(newVersion && oldVersion && compareVersions(newVersion, oldVersion, depth) > 0);
    const matchedCompatiblePrefix = Boolean(
      classified.ok && expectedVersion && newVersion && isCompatibleReportedVersion(newVersion, expectedVersion)
    );

    if (matchedCompatiblePrefix && expectedVersion && newVersion) {
      const record = await persistVerifiedUpdateVersionAsync({
        reportedVersion: newVersion,
        targetVersion: expectedVersion,
        archiveItemId: itemId || catItem?.id || null,
        keyInput: {
          id: itemId || catItem?.id || '',
          archiveItemId: itemId || catItem?.id || null,
          name: itemName || catItem?.name || '',
          packageManager: catItem?.packageManager || (catItem?.wingetId ? 'winget' : ''),
          packageId: catItem?.packageId || catItem?.wingetId || '',
          wingetId: catItem?.wingetId || '',
          providerBindings: catItem?.providerBindings,
        },
      });
      if (record) {
        const rebootSuffix = classified.rebootRequired ? ` (${classified.rebootHint || 'Neustart erforderlich'})` : '';
        const doneDetail = manualVerify
          ? `Update bestätigt: v${record.verifiedVersion}${rebootSuffix}`
          : `Erfolgreich installiert (v${record.verifiedVersion})${rebootSuffix}`;
        finishJobOnce('done', doneDetail, {
          autoRemoveMs: 4000,
        });
        return {
          success: true,
          verified: true,
          manualVerify,
          detail: doneDetail,
          newVersion: record.verifiedVersion,
          exitCode,
          rebootRequired: classified.rebootRequired,
          rebootInitiated: classified.rebootInitiated,
          effectiveSilent: effectivePlan.effectiveSilent,
          adwareProtected: effectivePlan.adwareProtected,
          usedInf: effectivePlan.usedInf,
          integrityDowngraded,
          integrityWarning: integrityRes.warning || '',
        };
      }
    }

    if (reachedTarget || bumpedVersion) {
      const rebootSuffix = classified.rebootRequired ? ` (${classified.rebootHint || 'Neustart erforderlich'})` : '';
      const doneDetail = manualVerify
        ? `Update bestätigt: v${newVersion}${rebootSuffix}`
        : `Erfolgreich installiert (v${newVersion})${rebootSuffix}`;
      finishJobOnce('done', doneDetail, { autoRemoveMs: 4000 });
      return {
        success: true,
        verified: true,
        manualVerify,
        detail: doneDetail,
        newVersion,
        exitCode,
        rebootRequired: classified.rebootRequired,
        rebootInitiated: classified.rebootInitiated,
        effectiveSilent: effectivePlan.effectiveSilent,
        adwareProtected: effectivePlan.adwareProtected,
        usedInf: effectivePlan.usedInf,
        integrityDowngraded,
        integrityWarning: integrityRes.warning || '',
      };
    }

    if (manualVerify) {
      const unverifiedDetail = 'Keine neue Version erkannt - Vorgang entfernt';
      finishJobOnce('done', unverifiedDetail, { autoRemoveMs: 4500 });
      return {
        success: true,
        verified: false,
        manualVerify: true,
        detail: unverifiedDetail,
        newVersion,
        exitCode,
        rebootRequired: false,
        rebootInitiated: false,
        effectiveSilent: effectivePlan.effectiveSilent,
        adwareProtected: effectivePlan.adwareProtected,
        usedInf: effectivePlan.usedInf,
        integrityDowngraded,
        integrityWarning: integrityRes.warning || '',
      };
    }

    if (classified.ok) {
      const rebootHint = classified.rebootRequired ? ` (${classified.rebootHint || 'Neustart empfohlen'})` : '';
      finishJobOnce(
        'done',
        `Setup beendet${rebootHint} - neue Version noch nicht erkannt (läuft ggf. im Hintergrund).`,
        {
          autoRemoveMs: 0, // Bleibt sichtbar mit Aktion!
          action: { label: 'Status erneut prüfen', type: 'recheck-local', itemId },
        }
      );
      return {
        success: true,
        verified: false,
        newVersion,
        exitCode,
        rebootRequired: classified.rebootRequired,
        rebootInitiated: classified.rebootInitiated,
        effectiveSilent: effectivePlan.effectiveSilent,
        adwareProtected: effectivePlan.adwareProtected,
        usedInf: effectivePlan.usedInf,
        integrityDowngraded,
        integrityWarning: integrityRes.warning || '',
      };
    }

    finishJobOnce('error', `Installer meldete Fehlercode ${exitCode}.`, { autoRemoveMs: 6000 });
    return {
      success: false,
      exitCode,
      error: `ExitCode ${exitCode}`,
      effectiveSilent: plan.effectiveSilent,
      adwareProtected: plan.adwareProtected,
      usedInf: plan.usedInf,
    };
  } catch (err: unknown) {
    const errMsg = getErrorMessage(err, 'Installation fehlgeschlagen.');
    await cleanupTempFiles([tempPath, tempInfPath]);
    finishJobOnce('error', errMsg, { autoRemoveMs: 5000 });
    return {
      success: false,
      error: errMsg,
      effectiveSilent: plan.effectiveSilent,
      adwareProtected: plan.adwareProtected,
      usedInf: plan.usedInf,
    };
  } finally {
    if (watchTimer) {
      clearInterval(watchTimer);
      watchTimer = null;
    }
    linkedCancel.dispose();
    linkedConfirm.dispose();
    if (job && !jobFinished) {
      finishJobOnce(activeSignal.aborted ? 'canceled' : 'done', activeSignal.aborted ? 'Abgebrochen' : 'Beendet', {
        autoRemoveMs: 2500,
      });
    }
  }
}

/**
 * Startet einen Inno-Setup-Installer einmalig interaktiv mit `/SAVEINF`,
 * damit der Benutzer seine gewuenschten Optionen waehlt, und speichert die erzeugte `.inf` in `_metadata/`.
 */
export async function recordInnoInfFile({
  itemId = '',
  itemName = '',
  itemPath = '',
  sourcePath = '',
  infFileName = 'silent.inf',
}: RecordInnoInfParams): Promise<RecordInnoInfResult> {
  if (!itemPath || !isInsideTargetDir(itemPath)) {
    return { success: false, error: 'Sicherheitsverletzung: Zielordner liegt außerhalb des Archivs.' };
  }
  if (!sourcePath || !fs.existsSync(sourcePath) || path.extname(sourcePath).toLowerCase() !== '.exe') {
    return { success: false, error: 'Für die Antwortdatei-Aufzeichnung wird eine gültige .exe-Setup-Datei benötigt.' };
  }

  const cleanInfName = sanitizeInnoInfFileName(infFileName) || 'silent.inf';
  const job = createJob({
    type: 'inno-record',
    title: `Antwortdatei (.inf) aufzeichnen: ${itemName || path.basename(sourcePath)}`,
    dedupeKey: `install:${itemId || itemPath}`,
    cancelable: true,
  });
  if (!job) {
    return { success: false, alreadyRunning: true, error: 'Für dieses Programm läuft bereits eine Installation.' };
  }

  const tempDir = app.getPath('temp');
  const stamp = Date.now();
  const tempExePath = path.join(tempDir, `sk_record_${stamp}_${path.basename(sourcePath)}`);
  const tempInfPath = path.join(tempDir, `sk_saveinf_${stamp}.inf`);

  try {
    job.update(15, 'Kopiere Setup in lokalen Temp-Ordner...');
    await fs.promises.copyFile(sourcePath, tempExePath);

    const plan = resolveInstallExecutionPlan({ recordInfPath: tempInfPath, ext: '.exe' });
    job.update(null, plan.bannerHint, {
      waitingForInstaller: true,
      canVerifyManually: true,
      stalledHint: false,
      installerWaitingSince: Date.now(),
    });

    const procRes = await runProcessAndGetExitCode(tempExePath, plan.extraArgs || '', {
      signal: job.signal,
      releaseSignal: job.confirmFinishedSignal,
      interactive: true,
    });
    if (job.signal.aborted || procRes.aborted) {
      job.finish('canceled', 'Aufzeichnung abgebrochen.', { autoRemoveMs: 3500 });
      return { success: false, canceled: true };
    }

    if (procRes.error) {
      const msg = procRes.error;
      const wasCanceled = /abgebrochen|canceled|cancelled|1223/i.test(msg);
      job.finish(wasCanceled ? 'canceled' : 'error', wasCanceled ? 'Aufzeichnung abgebrochen.' : msg, {
        autoRemoveMs: 4000,
      });
      return { success: false, canceled: wasCanceled, error: msg };
    }

    const exitCode = procRes.exitCode;

    if (exitCode === 1602 || exitCode === 1223) {
      job.finish('canceled', 'Aufzeichnung wurde abgebrochen.', { autoRemoveMs: 3500 });
      return { success: false, canceled: true, exitCode };
    }

    const infExists = fs.existsSync(tempInfPath) && (await fs.promises.stat(tempInfPath)).size > 0;
    if (!infExists) {
      const msg = 'Setup hat keine .inf-Antwortdatei erstellt (kein Inno Setup oder vorzeitig beendet).';
      job.finish('error', msg, { autoRemoveMs: 6000 });
      return { success: false, exitCode, error: msg };
    }

    const metaDir = path.join(itemPath, '_metadata');
    if (!fs.existsSync(metaDir)) fs.mkdirSync(metaDir, { recursive: true });
    const targetInfPath = path.join(metaDir, cleanInfName);
    await fs.promises.copyFile(tempInfPath, targetInfPath);
    await scanSingleFolder(itemPath);

    job.finish('done', `Antwortdatei ${cleanInfName} gespeichert.`, { autoRemoveMs: 4500 });
    return { success: true, infFile: cleanInfName, infPath: targetInfPath, exitCode };
  } catch (err: unknown) {
    const errMsg = getErrorMessage(err, 'Aufzeichnung fehlgeschlagen.');
    job.finish('error', errMsg, { autoRemoveMs: 5000 });
    return { success: false, error: errMsg };
  } finally {
    await cleanupTempFiles([tempExePath, tempInfPath]);
  }
}

function parseRegistryUninstallCommand(
  rawCommand: string,
  silent = false
): { filePath: string; argsStr: string } | null {
  const cmd = String(rawCommand || '').trim();
  if (!cmd) return null;

  if (/(?:^|[\\/])msiexec(?:\.exe)?\b/i.test(cmd)) {
    let argsStr = cmd.replace(/^["']?[^"'\s]*msiexec(?:\.exe)?["']?\s*/i, '').trim();
    argsStr = argsStr.replace(/(^|\s)\/I(?=\{|\s)/gi, '$1/X');
    if (silent && !/\/q[nrb]?\b/i.test(argsStr)) {
      argsStr = `${argsStr} /qn /norestart`.trim();
    }
    return { filePath: 'msiexec.exe', argsStr };
  }

  const quotedMatch = cmd.match(/^"([^"]+)"\s*(.*)$/);
  if (quotedMatch) {
    return { filePath: quotedMatch[1], argsStr: quotedMatch[2].trim() };
  }

  const exeMatch = cmd.match(/^(.*?\.exe)(?:\s+(.*))?$/i);
  if (exeMatch) {
    return { filePath: exeMatch[1].trim(), argsStr: (exeMatch[2] || '').trim() };
  }

  return { filePath: cmd, argsStr: '' };
}

async function runRegistryUninstall(
  rawCommand: string,
  silent = false,
  signal: AbortSignal | null = null
): Promise<ProviderActionResult> {
  const parsed = parseRegistryUninstallCommand(rawCommand, silent);
  if (!parsed?.filePath) {
    return { success: false, error: 'Ungültiger Deinstallationsbefehl.' };
  }

  const procRes = await runProcessAndGetExitCode(parsed.filePath, parsed.argsStr || '', { signal });
  if (signal?.aborted || procRes.aborted) {
    return { success: false, canceled: true };
  }
  if (procRes.error) {
    const msg = procRes.error;
    const wasCanceled = /abgebrochen|canceled|cancelled|1223/i.test(msg);
    return { success: false, canceled: wasCanceled, error: msg };
  }

  const exitCode = procRes.exitCode;

  if (exitCode === 1602 || exitCode === 1223) {
    return { success: false, canceled: true, exitCode };
  }
  if (exitCode === 0 || exitCode === 3010) {
    return { success: true, exitCode, rebootRequired: exitCode === 3010 };
  }
  return { success: false, exitCode, error: `Deinstaller meldete Fehlercode ${exitCode}.` };
}

function clearAndRefreshAffectedItems({
  archiveItemId = null,
  packageId = '',
  itemName = '',
}: {
  archiveItemId?: string | null;
  packageId?: string;
  itemName?: string;
}): string[] {
  const cfg = getConfig();
  const affectedIds = new Set<string>();
  if (archiveItemId) affectedIds.add(archiveItemId);

  if (packageId) {
    const pkgLower = packageId.toLowerCase();
    for (const item of loadCatalogWithLiveStatus()) {
      const itemPkg = (item.packageId || item.wingetId || '').toLowerCase();
      if (itemPkg && itemPkg === pkgLower && item.id) {
        affectedIds.add(item.id);
      }
    }
  }

  if (affectedIds.size === 0) return [];

  const updatedVersions: Record<string, string> = { ...(cfg.installedVersions || {}) };
  const updatedVerified: VerifiedUpdateVersionMap = { ...(cfg.verifiedUpdateVersions || {}) };
  let removed = false;
  let removedVerified = false;
  for (const id of affectedIds) {
    if (Object.hasOwn(updatedVersions, id)) {
      delete updatedVersions[id];
      removed = true;
    }
    for (const key of buildVerifiedVersionKeys({ id, archiveItemId: id, name: itemName })) {
      if (Object.hasOwn(updatedVerified, key)) {
        delete updatedVerified[key];
        removedVerified = true;
      }
    }
  }
  if (itemName) {
    for (const key of buildVerifiedVersionKeys({ name: itemName })) {
      if (Object.hasOwn(updatedVerified, key)) {
        delete updatedVerified[key];
        removedVerified = true;
      }
    }
  }
  if (packageId) {
    const pkgLower = packageId.toLowerCase();
    for (const key of Object.keys(updatedVerified)) {
      if (key.endsWith(`:${pkgLower}`)) {
        delete updatedVerified[key];
        removedVerified = true;
      }
    }
  }
  if (removed || removedVerified) {
    saveConfig({
      ...(removed ? { installedVersions: updatedVersions } : {}),
      ...(removedVerified ? { verifiedUpdateVersions: updatedVerified } : {}),
    });
  }

  return [...affectedIds];
}

/**
 * Deinstalliert ein Programm (bevorzugt ueber `winget uninstall --id <ID> --exact`, sonst Registry UninstallString),
 * wartet auf Abschluss ueber den Job-Manager und aktualisiert den PC-Status.
 */
export async function uninstallSoftware({
  packageId = '',
  packageManager = '',
  uninstallString = '',
  quietUninstallString = '',
  itemName = '',
  archiveItemId = null,
  silent = false,
  useJob = true,
  signal = null,
  onProgress = null,
}: UninstallSoftwareParams): Promise<UninstallSoftwareResult> {
  initDefaultProviders();
  const displayTitle = itemName || packageId || 'Programm';
  const effectivePm = String(packageManager || (packageId ? 'winget' : ''))
    .trim()
    .toLowerCase();
  const provider = effectivePm ? getProvider(effectivePm) : null;
  const useProvider = Boolean(
    packageId && provider?.capabilities?.uninstall && typeof provider.uninstall === 'function'
  );
  const regCommand = silent && quietUninstallString ? quietUninstallString : uninstallString;

  if (!useProvider && !regCommand) {
    return { success: false, error: 'Keine Paket-ID oder Deinstallations-Befehl vorhanden.' };
  }

  let job: JobHandle | null = null;
  if (useJob) {
    job = createJob({
      type: 'uninstall',
      title: `Deinstallation: ${displayTitle}`,
      dedupeKey: `uninstall:${packageId || displayTitle}`,
      cancelable: true,
    });
    if (!job) return { success: false, alreadyRunning: true, error: 'Deinstallation läuft bereits.' };
  }

  const activeSignal = job ? job.signal : signal;
  const reportProgress = (pct: number | null, detail: string): void => {
    job?.update(pct, detail);
    onProgress?.(pct, detail);
  };

  try {
    if (activeSignal?.aborted) {
      job?.finish('canceled', 'Deinstallation wurde abgebrochen.', { autoRemoveMs: 3500 });
      return { success: false, canceled: true };
    }

    let res: ProviderActionResult;
    let method = 'registry';

    if (useProvider && provider && typeof provider.uninstall === 'function') {
      method = effectivePm;
      reportProgress(null, `Deinstalliere ${displayTitle} über ${provider.name}...`);
      res = await provider.uninstall(packageId, {
        silent,
        itemName: displayTitle,
        signal: activeSignal,
        useJob: false,
      });

      if (!res.success && !res.canceled && !activeSignal?.aborted && regCommand && effectivePm !== 'msi') {
        method = 'registry-fallback';
        reportProgress(null, `${provider.name} fehlgeschlagen - starte Registry-Deinstaller...`);
        res = await runRegistryUninstall(regCommand, silent, activeSignal);
      }
    } else {
      reportProgress(null, 'Deinstallationsprogramm läuft - bitte abschließen...');
      res = await runRegistryUninstall(regCommand, silent, activeSignal);
    }

    if (res.canceled || activeSignal?.aborted) {
      job?.finish('canceled', 'Deinstallation wurde abgebrochen.', { autoRemoveMs: 3500 });
      return { ...res, canceled: true, method };
    }

    if (!res.success) {
      job?.finish('error', res.error || 'Deinstallation fehlgeschlagen.', { autoRemoveMs: 6000 });
      return { ...res, method };
    }

    reportProgress(85, 'Aktualisiere lokalen PC-Status...');
    await new Promise((r) => setTimeout(r, 1500));

    const affectedIds = clearAndRefreshAffectedItems({ archiveItemId, packageId, itemName: displayTitle });
    if (affectedIds.length > 0) {
      await scanLocalVersions({ itemIds: affectedIds, silent: true });
    }

    const rebootRequired = Boolean(res.rebootRequired);
    const exitCode = typeof res.exitCode === 'number' ? res.exitCode : 0;
    const msg = rebootRequired ? 'Deinstalliert (Neustart empfohlen).' : 'Erfolgreich deinstalliert.';
    job?.finish('done', msg, { autoRemoveMs: 4000 });
    return { success: true, method, exitCode, rebootRequired };
  } catch (e: unknown) {
    const errMsg = getErrorMessage(e, 'Deinstallation fehlgeschlagen.');
    job?.finish('error', errMsg, { autoRemoveMs: 5000 });
    return { success: false, error: errMsg };
  }
}
