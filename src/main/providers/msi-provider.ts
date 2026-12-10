import fs from 'node:fs';
import path from 'node:path';
import { classifyInstallerExitCode } from '../../shared/installer-logic.ts';
import type { CatalogItem } from '../../shared/ipc-contract.ts';
import {
  buildMsiInstallArgs,
  buildMsiUninstallArgs,
  normalizeMsiProductCode,
  parseMsiRegistryEntries,
} from '../../shared/msi-parser.ts';
import { normalizeProviderVersion } from '../../shared/provider-lifecycle-logic.ts';
import { extractVersion } from '../../shared/version.ts';
import { checkArchiveTargetCollision, linkPackageToArchive } from '../archive-linker.ts';
import { evaluatePackageAccess } from '../auth-service.ts';
import { verifyInstallerBinary } from '../binary-integrity.ts';
import { isAdminSessionActive, runStartProcessElevated } from '../elevated-helper.ts';
import { createJob, type JobHandle } from '../jobs.ts';
import { findBinaryPath, runPowerShellScript } from './cli-runner.ts';
import type {
  PackageProvider,
  ProviderActionResult,
  ProviderAvailability,
  ProviderInstallOptions,
  ProviderListInstalledOptions,
  ProviderListInstalledResponse,
  ProviderUninstallOptions,
} from './registry.ts';

const INSTALL_TIMEOUT_MS = 30 * 60 * 1000;

interface MsiExecResult extends ProviderActionResult {
  exitCode?: number;
  rebootRequired?: boolean;
  rebootInitiated?: boolean;
  rebootHint?: string;
}

export interface MsiFileMetadataResult {
  success: boolean;
  filePath?: string;
  fileName?: string;
  name?: string;
  version?: string;
  publisher?: string;
  productCode?: string;
  upgradeCode?: string;
  error?: string;
  [key: string]: unknown;
}

export interface InstallLocalMsiOptions {
  filePath?: string;
  silent?: boolean;
  itemName?: string;
  saveToArchive?: boolean;
  targetDir?: string;
  collisionMode?: string;
}

export interface InstallLocalMsiResult extends ProviderActionResult {
  exitCode?: number;
  rebootRequired?: boolean;
  rebootInitiated?: boolean;
  rebootHint?: string;
  integrityBlocked?: boolean;
  integrityReason?: string;
  integrityDowngraded?: boolean;
  integrityWarning?: string;
  archived?: boolean;
  archiveItem?: CatalogItem | null;
  archiveError?: string | null;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function escapeSingleQuotedPs(value: string): string {
  return String(value || '').replace(/'/g, "''");
}

function formatMsiExecArgumentString(args: readonly string[]): string {
  return args
    .map((arg) => {
      const s = String(arg || '');
      if (/\s|"/.test(s)) {
        return `"${s.replace(/"/g, '\\"')}"`;
      }
      return s;
    })
    .join(' ');
}

async function runMsiExec(
  args: readonly string[],
  {
    signal = null,
    releaseSignal = null,
    timeoutMs = INSTALL_TIMEOUT_MS,
  }: { signal?: AbortSignal | null; releaseSignal?: AbortSignal | null; timeoutMs?: number } = {}
): Promise<MsiExecResult> {
  const argString = formatMsiExecArgumentString(args);
  if (isAdminSessionActive()) {
    const elevRes = await runStartProcessElevated('msiexec.exe', argString, { signal, releaseSignal, timeoutMs });
    if (!elevRes.notElevated) {
      if (elevRes.aborted) {
        return { success: false, canceled: true, exitCode: -1 };
      }
      if (elevRes.releasedManually) {
        return { success: true, manualVerify: true, exitCode: 0 };
      }
      if (elevRes.timedOut) {
        return { success: false, exitCode: -1, error: elevRes.error || 'Zeitüberschreitung bei msiexec.exe.' };
      }
      const classified = classifyInstallerExitCode(elevRes.code);
      if (elevRes.canceled || classified.canceled) {
        return { success: false, canceled: true, exitCode: elevRes.code || 1223 };
      }
      if (classified.ok) {
        return {
          success: true,
          exitCode: classified.exitCode,
          rebootRequired: classified.rebootRequired,
          rebootInitiated: classified.rebootInitiated,
          rebootHint: classified.rebootHint,
        };
      }
      return {
        success: false,
        exitCode: elevRes.code,
        error: elevRes.error || elevRes.stderr || `msiexec.exe meldete Fehlercode ${elevRes.code}.`,
      };
    }
  }

  const psScript = `
    $ErrorActionPreference = 'Stop'
    try {
      $p = Start-Process -FilePath 'msiexec.exe' -ArgumentList '${escapeSingleQuotedPs(argString)}' -PassThru
      if ($null -ne $p) {
        $p.WaitForExit()
        Write-Output "EXIT:$($p.ExitCode)"
      } else {
        Write-Output "EXIT:0"
      }
    } catch {
      Write-Output "ERR:$($_.Exception.Message)"
    }
  `;

  const res = await runPowerShellScript(psScript, { signal, releaseSignal, timeoutMs, asTempFile: true });
  if (res.releasedManually || releaseSignal?.aborted) {
    return { success: true, manualVerify: true, exitCode: 0 };
  }
  if (res.aborted) {
    return { success: false, canceled: true, exitCode: -1 };
  }
  if (res.timedOut) {
    return { success: false, exitCode: -1, error: res.error || 'Zeitüberschreitung bei msiexec.exe.' };
  }

  const out = String(res.stdout || '').trim();
  const errLine = out.split(/\r?\n/).find((l) => l.startsWith('ERR:'));
  if (errLine) {
    const msg = errLine.slice(4).trim();
    const canceled = /abgebrochen|canceled|cancelled|1223/i.test(msg);
    return { success: false, canceled, exitCode: canceled ? 1223 : -1, error: msg };
  }

  const exitMatch = out.match(/EXIT:(-?\d+)/);
  const exitCode = exitMatch ? parseInt(exitMatch[1], 10) : res.code;
  const classified = classifyInstallerExitCode(exitCode);

  if (classified.canceled) {
    return { success: false, canceled: true, exitCode };
  }
  if (classified.ok) {
    return {
      success: true,
      exitCode: classified.exitCode,
      rebootRequired: classified.rebootRequired,
      rebootInitiated: classified.rebootInitiated,
      rebootHint: classified.rebootHint,
    };
  }

  return {
    success: false,
    exitCode,
    error: res.stderr || `msiexec.exe meldete Fehlercode ${exitCode}.`,
  };
}

/**
 * Liest Metadaten (ProductName, ProductVersion, Manufacturer, ProductCode) einer lokalen `.msi`-Datei aus.
 */
export async function readMsiFileMetadata(msiFilePath: string): Promise<MsiFileMetadataResult> {
  const cleanPath = String(msiFilePath || '').trim();
  if (!cleanPath || !fs.existsSync(cleanPath)) {
    return { success: false, error: 'MSI-Datei nicht gefunden.' };
  }

  const fileName = path.basename(cleanPath);
  const fallbackName = path.basename(cleanPath, path.extname(cleanPath));
  const fallbackVersion = extractVersion(fileName) || '';

  const psScript = `
    $ErrorActionPreference = 'SilentlyContinue'
    $wi = New-Object -ComObject WindowsInstaller.Installer
    $db = $wi.GetType().InvokeMember('OpenDatabase', 'InvokeMethod', $null, $wi, @('${escapeSingleQuotedPs(cleanPath)}', 0))
    $props = @{}
    foreach ($key in @('ProductName', 'ProductVersion', 'Manufacturer', 'ProductCode', 'UpgradeCode')) {
      $view = $db.GetType().InvokeMember('OpenView', 'InvokeMethod', $null, $db, @("SELECT Value FROM Property WHERE Property = '$key'"))
      $view.GetType().InvokeMember('Execute', 'InvokeMethod', $null, $view, $null)
      $rec = $view.GetType().InvokeMember('Fetch', 'InvokeMethod', $null, $view, $null)
      if ($rec) {
        $props[$key] = [string]$rec.GetType().InvokeMember('StringData', 'GetProperty', $null, $rec, 1)
      }
    }
    ConvertTo-Json -InputObject $props -Depth 2 -Compress
  `;

  try {
    const res = await runPowerShellScript(psScript, { timeoutMs: 12000, asTempFile: true });
    let props: Record<string, unknown> = {};
    if (res.code === 0 && res.stdout) {
      const parsed: unknown = JSON.parse(res.stdout);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        props = parsed as Record<string, unknown>;
      }
    }
    const rawProductVersion = typeof props.ProductVersion === 'string' ? props.ProductVersion : '';
    return {
      success: true,
      filePath: cleanPath,
      fileName,
      name: String(
        typeof props.ProductName === 'string' && props.ProductName ? props.ProductName : fallbackName
      ).trim(),
      version: extractVersion(rawProductVersion) || String(rawProductVersion || fallbackVersion).trim(),
      publisher: String(typeof props.Manufacturer === 'string' ? props.Manufacturer : '').trim(),
      productCode: normalizeMsiProductCode(typeof props.ProductCode === 'string' ? props.ProductCode : ''),
      upgradeCode: normalizeMsiProductCode(typeof props.UpgradeCode === 'string' ? props.UpgradeCode : ''),
    };
  } catch {
    return {
      success: true,
      filePath: cleanPath,
      fileName,
      name: fallbackName,
      version: fallbackVersion,
      publisher: '',
      productCode: '',
      upgradeCode: '',
    };
  }
}

/**
 * Installiert eine lokale `.msi`-Datei via `msiexec /i` und legt sie auf Wunsch im Archiv ab.
 */
export async function installLocalMsi({
  filePath = '',
  silent = false,
  itemName = '',
  saveToArchive = false,
  targetDir = '',
  collisionMode = 'create',
}: InstallLocalMsiOptions = {}): Promise<InstallLocalMsiResult> {
  const cleanPath = String(filePath || '').trim();
  if (!cleanPath || !fs.existsSync(cleanPath)) {
    return { success: false, error: 'Die ausgewählte .msi-Datei existiert nicht.' };
  }
  if (!/\.msi$/i.test(cleanPath)) {
    return { success: false, error: 'Bitte eine gültige .msi-Datei auswählen.' };
  }

  const meta = await readMsiFileMetadata(cleanPath);
  const displayName = String(itemName || meta.name || path.basename(cleanPath, '.msi')).trim();

  const decision = evaluatePackageAccess(
    {
      packageManager: 'msi',
      providerId: 'msi',
      packageId: meta.productCode || '',
      name: displayName,
      installMode: 'interactive',
    },
    'install'
  );
  if (!decision.allowed) {
    return {
      success: false,
      policyBlocked: true,
      adwareConflict: decision.adwareConflict,
      code: decision.adwareConflict ? 'POLICY_ADWARE_CONFLICT' : 'POLICY_BLOCKED',
      error: decision.error,
    };
  }

  let effectiveSilent = decision.silentOnly ? true : Boolean(silent);
  const integrityRes = await verifyInstallerBinary(cleanPath, {
    requestedSilent: effectiveSilent,
    policySilentOnly: decision.silentOnly,
  });
  if (!integrityRes.allowed) {
    return {
      success: false,
      integrityBlocked: true,
      integrityReason: integrityRes.reason,
      error: integrityRes.error,
    };
  }
  const integrityDowngraded = Boolean(integrityRes.downgradeToInteractive);
  if (integrityDowngraded) {
    effectiveSilent = false;
  }

  const installRes = await msiProvider.install(cleanPath, {
    silent: effectiveSilent,
    itemName: displayName,
    useJob: true,
  });

  if (!installRes?.success) {
    return {
      ...installRes,
      integrityDowngraded,
      integrityWarning: integrityRes.warning || '',
    };
  }

  if (saveToArchive && targetDir) {
    const collision = checkArchiveTargetCollision(targetDir);
    if (!collision.valid || !collision.targetDir) {
      return {
        ...installRes,
        archived: false,
        archiveError: collision.error || 'Ungültiger Archiv-Zielordner.',
      };
    }

    try {
      await fs.promises.mkdir(collision.targetDir, { recursive: true });
      const destFile = path.join(collision.targetDir, path.basename(cleanPath));
      if (path.resolve(cleanPath).toLowerCase() !== path.resolve(destFile).toLowerCase()) {
        await fs.promises.copyFile(cleanPath, destFile);
      }

      const linkRes = await linkPackageToArchive({
        packageManager: 'msi',
        packageId: meta.productCode || '',
        softwareName: displayName,
        targetDir: collision.targetDir,
        saveMode: 'ask',
        collisionMode,
        downloadSetup: false,
        metadata: {
          name: displayName,
          version: meta.version || '',
          publisher: meta.publisher || '',
        },
      });

      return {
        ...installRes,
        archived: Boolean(linkRes?.success),
        archiveItem: linkRes?.item || null,
        archiveError: linkRes?.success ? null : linkRes?.error || 'Archiv-Verknüpfung fehlgeschlagen.',
      };
    } catch (err: unknown) {
      return {
        ...installRes,
        archived: false,
        archiveError: getErrorMessage(err, 'MSI-Datei konnte nicht ins Archiv kopiert werden.'),
      };
    }
  }

  return installRes;
}

export const msiProvider = {
  id: 'msi',
  name: 'MSI',
  category: 'system',
  description: 'Lokale Windows Installer (.msi)-Pakete via msiexec.exe & Registry',
  requiresAdminForBootstrap: false,
  canInstallManager: false,
  canUninstallManager: false,
  isSystemComponent: true,
  capabilities: {
    search: false,
    listInstalled: true,
    listUpgrades: false,
    show: false,
    install: true,
    uninstall: true,
    supportsArchiveDownload: true,
  },

  async checkAvailability({ signal = null }: { signal?: AbortSignal | null } = {}): Promise<ProviderAvailability> {
    if (process.platform !== 'win32') {
      return {
        available: false,
        version: null,
        binaryPath: null,
        error: 'msiexec.exe ist nur unter Windows verfügbar.',
      };
    }

    const sysRoot = process.env.SystemRoot || 'C:\\Windows';
    const binaryPath = await findBinaryPath('msiexec.exe', {
      signal,
      timeoutMs: 5000,
      extraPaths: [path.join(sysRoot, 'System32', 'msiexec.exe')],
    });

    if (!binaryPath) {
      return {
        available: false,
        version: null,
        binaryPath: null,
        error: 'msiexec.exe wurde auf diesem PC nicht gefunden.',
      };
    }

    // Niemals `msiexec /?` aufrufen (wuerde GUI-Dialog oeffnen) -> Dateiversion per FileVersionInfo lesen
    let version: string | null = null;
    try {
      const verRes = await runPowerShellScript(
        `(Get-Item -LiteralPath '${escapeSingleQuotedPs(binaryPath)}').VersionInfo.ProductVersion`,
        { signal, timeoutMs: 5000 }
      );
      if (verRes.code === 0 && verRes.stdout) {
        const raw = verRes.stdout.trim().split(/\s+/)[0];
        version = normalizeProviderVersion(extractVersion(raw) || raw);
      }
    } catch {
      version = null;
    }

    return {
      available: true,
      version,
      binaryPath,
      error: null,
    };
  },

  async isAvailable(opts: { signal?: AbortSignal | null } = {}): Promise<ProviderAvailability> {
    return msiProvider.checkAvailability(opts);
  },

  async installManager(): Promise<ProviderActionResult> {
    return { success: false, error: 'Windows Installer (msiexec.exe) ist eine feste Windows-Systemkomponente.' };
  },

  async uninstallManager(): Promise<ProviderActionResult> {
    return { success: false, error: 'Windows Installer (msiexec.exe) ist eine feste Windows-Systemkomponente.' };
  },

  async listInstalled({
    includeSystemComponents = false,
    signal = null,
  }: ProviderListInstalledOptions = {}): Promise<ProviderListInstalledResponse> {
    const psScript = `
      $ErrorActionPreference = 'SilentlyContinue'
      $paths = @(
        'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
        'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
        'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
        'HKCU:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
      )
      $items = Get-ItemProperty -Path $paths -ErrorAction SilentlyContinue |
        Where-Object { ($_.WindowsInstaller -eq 1) -and (-not [string]::IsNullOrWhiteSpace($_.DisplayName)) } |
        ForEach-Object {
          [PSCustomObject]@{
            displayName = [string]$_.DisplayName
            displayVersion = [string]$_.DisplayVersion
            publisher = [string]$_.Publisher
            uninstallString = [string]$_.UninstallString
            quietUninstallString = [string]$_.QuietUninstallString
            displayIcon = [string]$_.DisplayIcon
            installLocation = [string]$_.InstallLocation
            registryKey = [string]$_.PSChildName
            windowsInstaller = [int]$_.WindowsInstaller
            systemComponent = if ($null -ne $_.SystemComponent) { [int]$_.SystemComponent } else { 0 }
            parentKeyName = [string]$_.ParentKeyName
          }
        }
      ConvertTo-Json -InputObject @($items) -Depth 3 -Compress
    `;

    const res = await runPowerShellScript(psScript, { signal, timeoutMs: 30000, asTempFile: true });
    if (res.aborted) return { success: false, packages: [], canceled: true };
    if (res.code !== 0 && !res.stdout) {
      return { success: false, packages: [], error: res.error || res.stderr || 'MSI-Registry-Scan fehlgeschlagen.' };
    }

    try {
      const parsed: unknown = res.stdout.trim() ? JSON.parse(res.stdout) : [];
      const rawEntries = Array.isArray(parsed) ? parsed : [parsed];
      const packages = parseMsiRegistryEntries(rawEntries, { includeSystemComponents });
      return { success: true, packages };
    } catch (err: unknown) {
      return { success: false, packages: [], error: getErrorMessage(err, 'MSI-Registry-Daten ungültig.') };
    }
  },

  async install(
    msiFilePath: string,
    {
      silent = false,
      itemName = '',
      signal = null,
      confirmFinishedSignal = null,
      useJob = true,
    }: ProviderInstallOptions = {}
  ): Promise<MsiExecResult> {
    const cleanPath = String(msiFilePath || '').trim();
    const args = buildMsiInstallArgs(cleanPath, { silent: Boolean(silent) });
    if (!args || !fs.existsSync(cleanPath)) {
      return { success: false, error: 'Gültige lokale .msi-Datei erforderlich.' };
    }

    const displayName = itemName || path.basename(cleanPath);
    let job: JobHandle | null = null;
    let jobFinished = false;
    const finishJobOnce = (status: 'done' | 'error' | 'canceled', detail: string, autoRemoveMs = 4000): void => {
      if (!job || jobFinished) return;
      jobFinished = true;
      job.finish(status, detail, { autoRemoveMs });
    };

    if (useJob) {
      job = createJob({
        type: 'msi-install',
        title: `MSI-Installation: ${displayName}`,
        dedupeKey: `msi-install:${cleanPath.toLowerCase()}`,
        cancelable: true,
      });
      if (!job) return { success: false, alreadyRunning: true, error: 'MSI-Installation läuft bereits.' };
      job.update(
        null,
        silent ? `Installiere ${displayName} still (msiexec /qn)...` : `Starte MSI-Assistent für ${displayName}...`,
        silent
          ? undefined
          : {
              waitingForInstaller: true,
              canVerifyManually: true,
              stalledHint: false,
              installerWaitingSince: Date.now(),
            }
      );
    }

    const activeSignal = job ? job.signal : signal;
    const activeConfirmSignal = job ? job.confirmFinishedSignal : confirmFinishedSignal;
    try {
      const res = await runMsiExec(args, { signal: activeSignal, releaseSignal: activeConfirmSignal });
      if (res.canceled || activeSignal?.aborted) {
        finishJobOnce('canceled', 'MSI-Installation abgebrochen.', 3500);
        return { ...res, success: false, canceled: true };
      }
      if (res.success) {
        finishJobOnce(
          'done',
          res.rebootRequired ? 'Installiert (Neustart empfohlen).' : 'MSI erfolgreich installiert.',
          4000
        );
        return res;
      }

      const errMsg = res.error || 'MSI-Installation fehlgeschlagen.';
      finishJobOnce('error', errMsg.slice(0, 180), 6000);
      return res;
    } finally {
      if (job && !jobFinished) {
        finishJobOnce(
          activeSignal?.aborted ? 'canceled' : 'done',
          activeSignal?.aborted ? 'Abgebrochen' : 'Beendet',
          2500
        );
      }
    }
  },

  async uninstall(
    productCode: string,
    { silent = false, itemName = '', signal = null, useJob = true }: ProviderUninstallOptions = {}
  ): Promise<MsiExecResult> {
    const normalizedCode = normalizeMsiProductCode(productCode);
    const args = buildMsiUninstallArgs(normalizedCode, { silent: Boolean(silent) });
    if (!args) {
      return { success: false, error: 'Ungültiger MSI-ProductCode ({GUID}).' };
    }

    const displayName = itemName || normalizedCode;
    let job: JobHandle | null = null;
    let jobFinished = false;
    const finishJobOnce = (status: 'done' | 'error' | 'canceled', detail: string, autoRemoveMs = 4000): void => {
      if (!job || jobFinished) return;
      jobFinished = true;
      job.finish(status, detail, { autoRemoveMs });
    };

    if (useJob) {
      job = createJob({
        type: 'msi-uninstall',
        title: `MSI-Deinstallation: ${displayName}`,
        dedupeKey: `msi-uninstall:${normalizedCode.toLowerCase()}`,
        cancelable: true,
      });
      if (!job) return { success: false, alreadyRunning: true, error: 'MSI-Deinstallation läuft bereits.' };
      job.update(null, `Deinstalliere MSI-Paket ${displayName}...`);
    }

    const activeSignal = job ? job.signal : signal;
    try {
      const res = await runMsiExec(args, { signal: activeSignal });
      if (res.canceled || activeSignal?.aborted) {
        finishJobOnce('canceled', 'MSI-Deinstallation abgebrochen.', 3500);
        return { ...res, success: false, canceled: true };
      }
      if (res.success) {
        finishJobOnce(
          'done',
          res.rebootRequired ? 'Deinstalliert (Neustart empfohlen).' : 'MSI erfolgreich deinstalliert.',
          4000
        );
        return res;
      }

      const errMsg = res.error || 'MSI-Deinstallation fehlgeschlagen.';
      finishJobOnce('error', errMsg.slice(0, 180), 6000);
      return res;
    } finally {
      if (job && !jobFinished) {
        finishJobOnce(
          activeSignal?.aborted ? 'canceled' : 'done',
          activeSignal?.aborted ? 'Abgebrochen' : 'Beendet',
          2500
        );
      }
    }
  },
} satisfies PackageProvider;
