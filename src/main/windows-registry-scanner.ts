import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow } from 'electron';
import { t } from '../shared/i18n.ts';
import {
  isCrypticStoreId,
  isUnknownVersionString,
  matchAppxEntryForPackage,
  mergeInstalledSoftware,
  pickBestDisplayName,
} from '../shared/installed-merger.ts';
import type { CatalogItem, InstalledApp, InstalledScanResult, ProviderBinding } from '../shared/ipc-contract.ts';
import { hasConfiguredArchive } from '../shared/multi-archive-logic.ts';
import {
  clusterInstalledPackages,
  mergeProviderBindings,
  normalizeProviderBinding,
} from '../shared/multi-provider-logic.ts';
import { normalizeProviderId } from '../shared/provider-lifecycle-logic.ts';
import { reconcileArchiveInstalledVersions } from '../shared/scan-orchestrator-logic.ts';
import {
  createScanProgressState,
  markScanFinished,
  markScanPhaseMerging,
  markScanSourceDone,
  type ScanProgressState,
} from '../shared/scan-progress-logic.ts';
import { validateRegistryDumpJson } from '../shared/schema-validator.ts';
import { compareVersions, extractVersion } from '../shared/version.ts';
import {
  buildVerifiedVersionKeys,
  isShortRegistryVersion,
  isZeroPaddedPeVersionMatch,
  resolveEffectiveInstalledVersion,
  type VerifiedUpdateVersionMap,
} from '../shared/version-refinement-logic.ts';
import {
  crossLearnArchiveBindingsAsync,
  loadCatalogWithLiveStatusAsync,
  readCatalogItemsAsync,
  saveMetaJson,
} from './catalog-service.ts';
import { getConfig, saveConfigAsync } from './config.ts';
import { loadInstalledSnapshotAsync, saveInstalledSnapshotAsync } from './installed-snapshot.ts';
import { broadcastIpcEvent } from './ipc-typed.ts';
import { createJob, type JobHandle } from './jobs.ts';
import {
  clearPeVersionCache,
  refineRegistryEntriesWithPeVersions,
  refineShortVersionFromExe,
} from './pe-version-refiner.ts';
import {
  getCachedProviderAvailability,
  getEnabledProviders,
  getProvider,
  initDefaultProviders,
  isProviderEnabled,
  type ProviderInstalledPackage,
  type ProviderListInstalledResponse,
  type ProviderListUpgradesResponse,
  type ProviderShowPackage,
  type ProviderUpgradeEntry,
} from './providers/registry.ts';
import { getWingetCache, wingetProvider } from './providers/winget-provider.ts';
import {
  buildShowCacheKey,
  extractExeIcon,
  getInstalledAppxInventory,
  lookupCachedIconPath,
  releaseIdleMemoryCaches,
} from './windows-icon-extractor.ts';
import { runPowerShell } from './windows-process-runner.ts';

type RegistryEntry = ReturnType<typeof validateRegistryDumpJson>['entries'][number] & {
  registryDisplayVersion?: string;
};

export interface ScanLocalVersionsResult {
  success: boolean;
  count?: number;
  versions?: Record<string, string>;
  alreadyRunning?: boolean;
  canceled?: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface AutoDetectPathResult {
  success: boolean;
  path?: string;
  error?: string;
  [key: string]: unknown;
}

export interface AutoDetectAllMissingPathsResult {
  success: boolean;
  found?: number;
  total?: number;
  alreadyRunning?: boolean;
  canceled?: boolean;
  error?: string;
  [key: string]: unknown;
}

interface MergedProgramWithIcon extends InstalledApp {
  homepage?: string;
  appxPackageFamilyName?: string;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

/**
 * Prueft installierte PC-Versionen (alle oder gezielt fuer einzelne itemIds).
 */
export async function scanLocalVersions({
  itemIds = null,
  silent = false,
}: {
  itemIds?: string[] | null;
  silent?: boolean;
} = {}): Promise<ScanLocalVersionsResult> {
  const cfg = getConfig();
  const { installedVersions, verifiedUpdateVersions } = cfg;
  if (!hasConfiguredArchive(cfg)) {
    return { success: true, count: 0, versions: installedVersions || {} };
  }
  const data = await readCatalogItemsAsync();
  if (data.length === 0) return { success: true, count: 0, versions: installedVersions || {} };

  let job: JobHandle | null = null;
  if (!silent) {
    job = createJob({
      type: 'local-versions',
      title: 'Installierte Versionen prüfen (PC)',
      dedupeKey: 'local-versions',
      cancelable: true,
    });
    if (!job) return { success: false, alreadyRunning: true };
  }

  try {
    const updatedVersions: Record<string, string> = { ...(installedVersions || {}) };
    const targets: Array<{ id: string; path: string; names: string[] }> = [];

    for (const item of data) {
      const itemId = String(item.id || '');
      if (!itemId) continue;
      if (itemIds && !itemIds.includes(itemId)) continue;

      const allPaths = [...(item.autoPaths || []), ...(item.installPaths || [])];
      let existingExe = '';
      for (const p of allPaths) {
        if (
          !String(p || '')
            .toLowerCase()
            .endsWith('.exe')
        )
          continue;
        try {
          await fs.promises.access(p);
          existingExe = p;
          break;
        } catch {
          // Datei existiert nicht
        }
      }

      // Bei gezielter Pruefung (nach Installation) auch ohne Pfad ueber Registry-Namen pruefen
      if (existingExe || itemIds) {
        targets.push({
          id: itemId,
          path: existingExe,
          names: [
            item.name || '',
            item.detectedName || '',
            ...(item.matchAliases || []),
            ...(item.searchNames || []),
          ].filter(Boolean),
        });
      }
    }

    if (targets.length === 0) {
      job?.finish('done', 'Keine lokal zugeordneten Programme gefunden.');
      return { success: true, count: 0, versions: updatedVersions };
    }

    job?.update(25, `Prüfe ${targets.length} Programme in Registry & Dateisystem...`);

    let psScript = `
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      $ErrorActionPreference = 'SilentlyContinue'
      $regPaths = @(
        'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
        'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
        'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
        'HKCU:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
      )
      $allReg = Get-ItemProperty -Path $regPaths -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -and $_.DisplayVersion }
    `;

    for (const t of targets) {
      const psNames = t.names.map((n) => `"${n.replace(/"/g, '""')}"`).join(',');
      const safePath = t.path.replace(/'/g, "''");

      psScript += `
        $ver = $null
        $icon = ''
        $loc = ''
        $names = @(${psNames})
        foreach ($name in $names) {
          if ([string]::IsNullOrWhiteSpace($name)) { continue }
          $escName = [regex]::Escape($name.Trim())
          $match = $allReg | Where-Object {
            $disp = [string]$_.DisplayName
            $m1 = $disp -match $escName
            $m2 = ($disp.Length -ge 5) -and ($disp.Length -ge ($name.Length * 0.8)) -and ($name -match [regex]::Escape($disp))
            $m1 -or $m2
          } | Select-Object -First 1
          if ($match) {
            $ver = $match.DisplayVersion
            $icon = [string]$match.DisplayIcon
            $loc = [string]$match.InstallLocation
            break
          }
        }
        if (-not $ver -and '${safePath}') {
          $v = (Get-Item -LiteralPath '${safePath}' -ErrorAction SilentlyContinue).VersionInfo
          if ($v) { $ver = if ($v.FileVersion) { $v.FileVersion } else { $v.ProductVersion } }
        }
        if ($ver) {
          $safeIcon = ($icon -replace '\\|', '') -replace '[\\r\\n]+', ' '
          $safeLoc = ($loc -replace '\\|', '') -replace '[\\r\\n]+', ' '
          Write-Output "${t.id}|$ver|$safeIcon|$safeLoc"
        }
      `;
    }

    const { stdout } = await runPowerShell(psScript, { signal: job?.signal, asTempFile: true });
    if (job?.signal.aborted) return { success: false, canceled: true };

    const targetById = new Map(targets.map((t) => [t.id, t]));
    const catalogById = new Map(data.filter((item) => item.id).map((item) => [String(item.id), item]));
    const staleVerifiedKeys = new Set<string>();
    const foundIds = new Set<string>();
    let updatedCount = 0;

    for (const line of stdout.split(/\r?\n/)) {
      const [rawId, rawVer, rawIcon = '', rawLoc = ''] = line.split('|');
      const id = rawId ? rawId.trim() : '';
      if (!id || !rawVer) continue;
      let ver = extractVersion(rawVer);
      if (!ver) continue;

      const target = targetById.get(id);
      const catItem = catalogById.get(id);
      if (isShortRegistryVersion(ver)) {
        let refined: string | null = null;
        if (target?.path) {
          refined = await refineShortVersionFromExe(ver, target.path);
        }
        if (!refined && (rawIcon.trim() || rawLoc.trim())) {
          const [peRefined] = await refineRegistryEntriesWithPeVersions(
            [
              {
                displayName: catItem?.name || target?.names[0] || '',
                displayVersion: ver,
                displayIcon: rawIcon.trim(),
                installLocation: rawLoc.trim(),
              },
            ],
            { signal: job?.signal || null }
          );
          if (peRefined?.displayVersion && peRefined.displayVersion !== ver) {
            refined = peRefined.displayVersion;
          }
        }
        if (refined) {
          ver = refined;
        }
      }

      const keys = buildVerifiedVersionKeys({
        id,
        archiveItemId: id,
        name: catItem?.name,
        packageManager: catItem?.packageManager,
        packageId: catItem?.packageId,
        wingetId: catItem?.wingetId,
        providerBindings: catItem?.providerBindings,
      });
      const resolved = resolveEffectiveInstalledVersion({
        reportedVersion: ver,
        keys,
        verifiedMap: verifiedUpdateVersions,
      });
      for (const staleKey of resolved.staleKeys) {
        staleVerifiedKeys.add(staleKey);
      }

      updatedVersions[id] = resolved.version || ver;
      foundIds.add(id);
      updatedCount++;
    }

    // Bei gezielter Pruefung (z. B. nach Deinstallation): nicht mehr gefundene Eintraege bereinigen
    if (Array.isArray(itemIds) && itemIds.length > 0) {
      for (const target of targets) {
        if (!foundIds.has(target.id) && !target.path && Object.hasOwn(updatedVersions, target.id)) {
          delete updatedVersions[target.id];
        }
      }
    }

    const configPatch: Record<string, unknown> = { installedVersions: updatedVersions };
    if (staleVerifiedKeys.size > 0 && verifiedUpdateVersions) {
      const nextVerified: VerifiedUpdateVersionMap = { ...verifiedUpdateVersions };
      let pruned = false;
      for (const k of staleVerifiedKeys) {
        if (Object.hasOwn(nextVerified, k)) {
          delete nextVerified[k];
          pruned = true;
        }
      }
      if (pruned) {
        configPatch.verifiedUpdateVersions = nextVerified;
      }
    }

    await saveConfigAsync(configPatch);
    job?.finish('done', `${updatedCount} installierte Versionen aktualisiert.`);
    return { success: true, count: updatedCount, versions: updatedVersions };
  } catch (e: unknown) {
    const errMsg = getErrorMessage(e, 'Versionsprüfung fehlgeschlagen.');
    job?.finish('error', errMsg, { autoRemoveMs: 5000 });
    return { success: false, error: errMsg };
  }
}

export async function autoDetectPath(
  namesArray: readonly string[],
  signal: AbortSignal | null = null
): Promise<AutoDetectPathResult> {
  const psNames = (namesArray || [])
    .filter(Boolean)
    .map((n) => `"${n.replace(/"/g, '""')}"`)
    .join(',');

  if (!psNames) return { success: false, error: 'Keine Suchnamen angegeben.' };

  const psScript = `
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $ErrorActionPreference = 'SilentlyContinue'

    function Get-MainExeFromFolder($dir, $appName) {
      $wsh = New-Object -ComObject WScript.Shell
      $smPaths = @([Environment]::GetFolderPath('CommonPrograms'), [Environment]::GetFolderPath('Programs'))
      $dir = $dir -replace '^"|"$', ''
      $parentDir = $dir
      $cleanAppName = $appName.Trim() -replace '[\\*\\?]', ''
      $searchEscaped = [regex]::Escape($cleanAppName)

      try {
        $parent = [System.IO.Directory]::GetParent($dir)
        if ($parent -and $parent.Name -notmatch '(?i)^Program Files|^Programme|^Windows|^Appdata|^Local|^Roaming') {
          $parentDir = $parent.FullName
        }
      } catch {}

      $validTargets = @()
      foreach ($sm in $smPaths) {
        $lnks = Get-ChildItem -LiteralPath $sm -Filter "*.lnk" -Recurse -ErrorAction SilentlyContinue
        foreach ($lnkFile in $lnks) {
          $target = $wsh.CreateShortcut($lnkFile.FullName).TargetPath
          if ($target -match '(?i)\\.exe$' -and (Test-Path -LiteralPath $target)) {
            if ($target.StartsWith($dir, [System.StringComparison]::OrdinalIgnoreCase) -or $target.StartsWith($parentDir, [System.StringComparison]::OrdinalIgnoreCase)) {
              $validTargets += [PSCustomObject]@{ LnkName = $lnkFile.Name; Target = $target }
            }
          }
        }
      }

      if ($validTargets.Count -gt 0) {
        $bestByExe = $validTargets | Where-Object { [System.IO.Path]::GetFileName($_.Target) -match "(?i)$searchEscaped" } | Select-Object -First 1
        if ($bestByExe) { return $bestByExe.Target }
        $bestByLnk = $validTargets | Where-Object { $_.LnkName -match "(?i)$searchEscaped" } | Select-Object -First 1
        if ($bestByLnk) { return $bestByLnk.Target }
        return $validTargets[0].Target
      }

      $exes = Get-ChildItem -LiteralPath $dir -Filter "*.exe" -Recurse -Depth 2 -ErrorAction SilentlyContinue | Where-Object { $_.Name -notmatch '(?i)unins|uninstall|remove|update|crash|setup|agent' }
      if ($exes) {
        $bestExe = $exes | Where-Object { $_.Name -match "(?i)$searchEscaped" } | Sort-Object Length -Descending | Select-Object -First 1
        if ($bestExe) { return $bestExe.FullName }
        return ($exes | Sort-Object Length -Descending | Select-Object -First 1).FullName
      }
      return $null
    }

    $names = @(${psNames})
    $paths = @(
      'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
      'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
      'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
      'HKCU:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
    )
    $allItems = Get-ItemProperty -Path $paths | Where-Object { $_.DisplayName }
    $found = $null

    foreach ($name in $names) {
      if ([string]::IsNullOrWhiteSpace($name) -or $name.Length -lt 2) { continue }
      $search = [regex]::Escape($name.Trim())
      $matchedItems = $allItems | Where-Object {
        $disp = [string]$_.DisplayName
        $m1 = $disp -match $search
        $m2 = ($disp.Length -ge 5) -and ($disp.Length -ge ($name.Length * 0.8)) -and ($name -match [regex]::Escape($disp))
        $m1 -or $m2
      }

      foreach ($item in $matchedItems) {
        if ($item.DisplayIcon -match '(?i)\\.exe') {
          $icon = $item.DisplayIcon -replace '",?\\d*$', '' -replace '^"|"$', ''
          if (Test-Path -LiteralPath $icon) { $found = $icon; break }
        }
        if ($item.InstallLocation) {
          $loc = $item.InstallLocation -replace '^"|"$', ''
          if (Test-Path -LiteralPath $loc) {
            $found = Get-MainExeFromFolder $loc $name
            if ($found) { break }
          }
        }
        if ($item.UninstallString -match '(?i)([a-z]:\\\\[^"]+\\.exe)') {
          $uninst = $matches[1]
          if (Test-Path -LiteralPath $uninst) {
            $found = Get-MainExeFromFolder (Split-Path $uninst) $name
            if ($found) { break } else { $found = $uninst; break }
          }
        }
      }

      if (-not $found) {
        $cleanName = $name.Trim() -replace '[\\*\\?]', ''
        $pfs = @([Environment]::GetFolderPath('ProgramFiles'), [Environment]::GetFolderPath('ProgramFilesX86')) | Select-Object -Unique
        foreach ($pf in $pfs) {
          $exes = Get-ChildItem -LiteralPath $pf -Filter "*$cleanName*.exe" -Recurse -Depth 3 -ErrorAction SilentlyContinue | Where-Object { $_.Name -notmatch '(?i)unins|uninstall|remove|update|crash|setup|agent' }
          if ($exes) {
            $found = ($exes | Sort-Object Length -Descending | Select-Object -First 1).FullName
            break
          }
        }
      }
      if ($found) { break }
    }
    if ($found) { Write-Output $found.Trim() }
  `;

  const { stdout } = await runPowerShell(psScript, { signal });
  if (stdout && stdout.length > 3) {
    return { success: true, path: stdout };
  }
  return { success: false, error: 'Kein passender Eintrag gefunden.' };
}

export async function autoDetectAllMissingPaths(
  catalogItems: readonly CatalogItem[]
): Promise<AutoDetectAllMissingPathsResult> {
  if (!hasConfiguredArchive(getConfig())) {
    return { success: false, error: t('toasts.noArchiveConfigured') };
  }
  const targets = catalogItems.filter(
    (i) => (!i.softwareType || i.softwareType === 'default') && (!i.autoPaths || i.autoPaths.length === 0)
  );
  if (targets.length === 0) return { success: true, found: 0, total: 0 };

  const job = createJob({
    type: 'auto-detect',
    title: 'Installationspfade suchen',
    dedupeKey: 'auto-detect',
    cancelable: true,
  });
  if (!job) return { success: false, alreadyRunning: true };

  let foundCount = 0;
  for (let idx = 0; idx < targets.length; idx++) {
    if (job.signal.aborted) return { success: false, canceled: true };
    const item = targets[idx];
    const itemName = String(item.name || '');
    const itemPath = String(item.path || '');
    job.update((idx / targets.length) * 100, `Prüfe ${itemName} (${idx + 1}/${targets.length})...`);

    const res = await autoDetectPath(
      [itemName, item.detectedName || '', ...(item.matchAliases || []), ...(item.searchNames || [])].filter(Boolean),
      job.signal
    );
    if (res.success && res.path && itemPath) {
      if (!item.icon) {
        await extractExeIcon(res.path, itemPath);
      }

      const metaPath = path.join(itemPath, '_metadata', 'meta.json');
      let existingMeta: Record<string, unknown> = { name: itemName };
      try {
        const raw = await fs.promises.readFile(metaPath, 'utf-8');
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          existingMeta = parsed as Record<string, unknown>;
        }
      } catch {
        // meta.json existiert noch nicht
      }
      existingMeta.autoPaths = [res.path];
      await saveMetaJson(itemPath, existingMeta);
      foundCount++;
    }
  }

  job.update(98, 'Lese lokale Versionen aus...');
  await scanLocalVersions({ silent: true });
  job.finish('done', `${foundCount} von ${targets.length} Pfaden gefunden.`);
  return { success: true, found: foundCount, total: targets.length };
}

export async function getInstalledApps(): Promise<string[]> {
  const psScript = `
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $ErrorActionPreference = 'SilentlyContinue'
    $paths = @(
      'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
      'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
      'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
      'HKCU:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
    )
    $items = Get-ItemProperty -Path $paths | Select-Object -ExpandProperty DisplayName -Unique | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
    $items | Sort-Object | ForEach-Object { Write-Output $_.Trim() }
  `;
  const { stdout } = await runPowerShell(psScript);
  return stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function readRegistryUninstallEntries(signal: AbortSignal | null = null): Promise<RegistryEntry[]> {
  const psScript = `
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $ErrorActionPreference = 'SilentlyContinue'
    $paths = @(
      'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
      'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
      'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
      'HKCU:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
    )
    $items = Get-ItemProperty -Path $paths -ErrorAction SilentlyContinue |
      Where-Object { -not [string]::IsNullOrWhiteSpace($_.DisplayName) } |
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
          windowsInstaller = if ($null -ne $_.WindowsInstaller) { [int]$_.WindowsInstaller } else { 0 }
          systemComponent = if ($null -ne $_.SystemComponent) { [int]$_.SystemComponent } else { 0 }
          parentKeyName = [string]$_.ParentKeyName
        }
      }
    ConvertTo-Json -InputObject @($items) -Depth 3 -Compress
  `;

  const { code, stdout } = await runPowerShell(psScript, { signal, asTempFile: true });
  if (signal?.aborted || code === -1 || !stdout) return [];

  try {
    const parsed: unknown = JSON.parse(stdout);
    const validated = validateRegistryDumpJson(parsed);
    if (validated.warnings.length > 0) {
      console.warn('Registry-Dump Validierungshinweise:', validated.warnings.slice(0, 5).join('; '));
    }
    return await refineRegistryEntriesWithPeVersions(validated.entries, { signal });
  } catch (e: unknown) {
    console.warn('Registry-JSON konnte nicht geparst werden:', getErrorMessage(e, 'Parse-Fehler'));
    return [];
  }
}

async function syncArchiveInstalledVersionsAsync(
  programs: readonly InstalledApp[],
  catalogItems: readonly CatalogItem[] = [],
  { pruneUninstalled = false }: { pruneUninstalled?: boolean } = {}
): Promise<void> {
  const cfg = getConfig();
  const reconciled = reconcileArchiveInstalledVersions({
    existingVersions: cfg.installedVersions || {},
    programs,
    catalogItems,
    verifiedMap: cfg.verifiedUpdateVersions || {},
    pruneUninstalled,
  });

  if (reconciled.changed) {
    await saveConfigAsync({ installedVersions: reconciled.nextVersions });
  }
  if (reconciled.staleVerifiedKeys.length > 0) {
    await pruneStaleVerifiedUpdateKeysAsync(reconciled.staleVerifiedKeys);
  }
}

function applyVerifiedPrefixVersionsToPrograms(
  programs: MergedProgramWithIcon[],
  verifiedMap: VerifiedUpdateVersionMap | null | undefined,
  versionCompareDepth = 3
): { programs: MergedProgramWithIcon[]; staleKeys: string[] } {
  if (!Array.isArray(programs) || programs.length === 0 || !verifiedMap || Object.keys(verifiedMap).length === 0) {
    return { programs, staleKeys: [] };
  }

  const staleKeys = new Set<string>();
  const nextPrograms = programs.map((prog) => {
    const reported = String(prog.installedVersion || '').trim();
    if (!reported || isUnknownVersionString(reported)) return prog;

    const keys = buildVerifiedVersionKeys({
      id: prog.id,
      archiveItemId: prog.archiveItemId,
      name: prog.name,
      packageManager: prog.packageManager,
      packageId: prog.packageId,
      providerBindings: prog.providerBindings,
    });
    const resolved = resolveEffectiveInstalledVersion({
      reportedVersion: reported,
      keys,
      verifiedMap,
    });
    for (const stale of resolved.staleKeys) {
      staleKeys.add(stale);
    }

    if (!resolved.fromVerifiedFallback || !resolved.version || resolved.version === reported) {
      return prog;
    }

    const avail = String(prog.availableVersion || '').trim();
    const parsedAvail = avail && !isUnknownVersionString(avail) ? extractVersion(avail) || avail : '';
    const stillHasUpdate = parsedAvail
      ? !isZeroPaddedPeVersionMatch(parsedAvail, resolved.version) &&
        compareVersions(parsedAvail, resolved.version, versionCompareDepth) > 0
      : false;

    return {
      ...prog,
      registryDisplayVersion: prog.registryDisplayVersion || reported,
      installedVersion: resolved.version,
      installedVersionIsLowerBound: false,
      availableVersion: stillHasUpdate ? avail : '',
      hasUpdate: stillHasUpdate,
    };
  });

  return { programs: nextPrograms, staleKeys: [...staleKeys] };
}

async function pruneStaleVerifiedUpdateKeysAsync(staleKeys: readonly string[]): Promise<void> {
  if (!Array.isArray(staleKeys) || staleKeys.length === 0) return;
  const cfg = getConfig();
  const current = cfg.verifiedUpdateVersions || {};
  const next: VerifiedUpdateVersionMap = { ...current };
  let changed = false;
  for (const key of staleKeys) {
    if (Object.hasOwn(next, key)) {
      delete next[key];
      changed = true;
    }
  }
  if (changed) {
    await saveConfigAsync({ verifiedUpdateVersions: next });
  }
}

let activeInstalledScanPromise: Promise<InstalledScanResult> | null = null;
let activeInstalledScanSilent = false;
let activeInstalledScanOnline = true;

/**
 * Sendet Live-Fortschritt des PC-/Provider-Scans an alle Renderer-Fenster.
 */
function broadcastInstalledScanProgress(progressState: ScanProgressState): void {
  try {
    broadcastIpcEvent(BrowserWindow.getAllWindows(), 'installed-scan-progress', progressState);
  } catch {
    // In Headless-/Test-Umgebungen ohne Fenster ignorieren
  }
}

function applyCachedOnlineUpgradesToLocalPrograms(
  programs: MergedProgramWithIcon[],
  previousSnapshotPrograms: readonly InstalledApp[] = [],
  versionCompareDepth = 3
): MergedProgramWithIcon[] {
  if (!Array.isArray(programs) || programs.length === 0 || !Array.isArray(previousSnapshotPrograms)) {
    return programs;
  }
  const prevByKey = new Map<string, InstalledApp>();
  const prevBindingByKey = new Map<string, ProviderBinding>();
  for (const prev of previousSnapshotPrograms) {
    if (!prev || typeof prev !== 'object') continue;
    const pm = normalizeProviderId(prev.packageManager);
    const pid = String(prev.packageId || '')
      .trim()
      .toLowerCase();
    if (pm && pid) prevByKey.set(`${pm}:${pid}`, prev);
    if (prev.id) prevByKey.set(String(prev.id).toLowerCase(), prev);
    if (Array.isArray(prev.providerBindings)) {
      for (const b of prev.providerBindings) {
        const bPm = normalizeProviderId(b?.provider);
        const bPid = String(b?.packageId || '')
          .trim()
          .toLowerCase();
        if (bPm && bPid && b?.latestVersion) {
          prevBindingByKey.set(`${bPm}:${bPid}`, b);
        }
      }
    }
  }

  return programs.map((prog) => {
    const pm = normalizeProviderId(prog.packageManager);
    const pid = String(prog.packageId || '')
      .trim()
      .toLowerCase();
    const prev =
      (pm && pid ? prevByKey.get(`${pm}:${pid}`) : null) ||
      (prog.id ? prevByKey.get(String(prog.id).toLowerCase()) : null);
    const instVer = String(prog.installedVersion || '').trim();
    const parsedInst = instVer && !isUnknownVersionString(instVer) ? extractVersion(instVer) || instVer : '';

    const updatedBindings = Array.isArray(prog.providerBindings)
      ? prog.providerBindings.map((b) => {
          const bPm = normalizeProviderId(b?.provider);
          const bPid = String(b?.packageId || '')
            .trim()
            .toLowerCase();
          const prevBinding = bPm && bPid ? prevBindingByKey.get(`${bPm}:${bPid}`) : null;
          if (!prevBinding?.latestVersion || b.latestVersion) return b;
          const parsedAvail = extractVersion(prevBinding.latestVersion) || String(prevBinding.latestVersion).trim();
          const stillNewer = !parsedInst || compareVersions(parsedAvail, parsedInst, versionCompareDepth) > 0;
          return stillNewer
            ? { ...b, latestVersion: prevBinding.latestVersion, checkedAt: prevBinding.checkedAt || 0 }
            : b;
        })
      : prog.providerBindings;

    const cachedAvail = String(prev?.availableVersion || '').trim();
    if (!cachedAvail || isUnknownVersionString(cachedAvail)) {
      return updatedBindings !== prog.providerBindings ? { ...prog, providerBindings: updatedBindings } : prog;
    }

    const parsedAvail = extractVersion(cachedAvail) || cachedAvail;
    const stillNewer = parsedInst
      ? compareVersions(parsedAvail, parsedInst, versionCompareDepth) > 0
      : Boolean(prev?.hasUpdate);

    return {
      ...prog,
      availableVersion: stillNewer ? cachedAvail : '',
      hasUpdate: Boolean(stillNewer),
      providerBindings: updatedBindings,
    };
  });
}

/**
 * Kombiniert `winget export`, (optional `winget upgrade`), Provider-Daten, Registry und AppX-Inventar
 * zu einer vollstaendigen Liste aller auf diesem PC installierten Programme.
 * Bei `online: false` ("Nur PC") werden strikt nur lokale Bestandsdaten ohne Online-Update-Abfragen gelesen.
 */
export async function scanInstalledSoftware({
  includeSystemComponents = false,
  silent = false,
  online = true,
}: {
  includeSystemComponents?: boolean;
  silent?: boolean;
  online?: boolean;
} = {}): Promise<InstalledScanResult> {
  const checkOnline = online !== false;
  if (activeInstalledScanPromise) {
    if (!silent && !activeInstalledScanSilent && activeInstalledScanOnline === checkOnline) {
      return { success: false, alreadyRunning: true, error: 'Ein PC-Scan läuft bereits.' };
    }
    if ((!silent && activeInstalledScanSilent) || activeInstalledScanOnline !== checkOnline) {
      // Laufenden Hintergrund- oder Modus-fremden Scan abwarten, dann einen frischen Scan starten
      try {
        await activeInstalledScanPromise;
      } catch {
        // Ignorieren
      }
    } else {
      return activeInstalledScanPromise;
    }
  }

  activeInstalledScanSilent = Boolean(silent);
  activeInstalledScanOnline = checkOnline;
  let runPromise: Promise<InstalledScanResult> | null = null;
  runPromise = (async (): Promise<InstalledScanResult> => {
    releaseIdleMemoryCaches();
    clearPeVersionCache();
    let job: JobHandle | null = null;
    if (!silent) {
      job = createJob({
        type: 'pc-scan',
        title: checkOnline ? 'PC-Programme & Updates scannen' : 'Installierte PC-Programme prüfen (nur lokal)',
        dedupeKey: 'pc-scan',
        cancelable: true,
      });
      if (!job) return { success: false, alreadyRunning: true, error: 'Ein PC-Scan läuft bereits.' };
    }

    const signal = job?.signal || null;

    initDefaultProviders();
    const isCachedAvailable = (id: string): boolean => getCachedProviderAvailability(id)?.available !== false;
    const wingetEnabled = isProviderEnabled('winget') && isCachedAvailable('winget');
    const msstoreEnabled = isProviderEnabled('msstore') && isCachedAvailable('msstore');
    const msiEnabled = isProviderEnabled('msi');
    const msstoreProv = msstoreEnabled ? getProvider('msstore') : null;
    const extraProviders = getEnabledProviders().filter(
      (p) => !['archive', 'winget', 'msstore', 'msi'].includes(p.id) && isCachedAvailable(p.id)
    );

    const sourceDefs: Array<{ id: string; label: string; kind: 'system' | 'provider' }> = [
      { id: 'registry', label: 'Windows-Registry', kind: 'system' },
    ];
    if (msstoreEnabled || wingetEnabled) {
      sourceDefs.push({ id: 'appx', label: 'AppX-Inventar', kind: 'system' });
    }
    if (wingetEnabled) {
      sourceDefs.push({ id: 'winget', label: 'Winget', kind: 'provider' });
    }
    if (msstoreProv) {
      sourceDefs.push({ id: 'msstore', label: 'MS Store', kind: 'provider' });
    }
    for (const provider of extraProviders) {
      sourceDefs.push({ id: provider.id, label: provider.name, kind: 'provider' });
    }

    let progressState = createScanProgressState(sourceDefs);
    broadcastInstalledScanProgress(progressState);
    job?.update(
      progressState.percent,
      checkOnline
        ? 'Lese Windows-Registry & aktive Paketmanager...'
        : 'Lese lokale Windows-Registry & installierte Pakete (offline)...'
    );

    const completeSource = (
      sourceId: string,
      { ok = true, error = '' }: { ok?: boolean; error?: string } = {}
    ): void => {
      progressState = markScanSourceDone(progressState, sourceId, { ok, error });
      broadcastInstalledScanProgress(progressState);
      if (job) {
        const runningLabels = progressState.sources.filter((s) => s.status === 'running').map((s) => s.label);
        const detail =
          runningLabels.length > 0
            ? `Prüfe ${runningLabels.slice(0, 3).join(', ')}${runningLabels.length > 3 ? ' ...' : ''} (${progressState.completed}/${progressState.total})`
            : `${progressState.completed}/${progressState.total} Quellen geprüft`;
        job.update(progressState.percent, detail);
      }
    };

    try {
      const emptyInstalled: ProviderListInstalledResponse = { success: false, packages: [], error: '' };
      const emptyUpgrades: ProviderListUpgradesResponse = { success: true, upgrades: [], error: '' };

      const registryTask = readRegistryUninstallEntries(signal).then((entries) => {
        completeSource('registry', { ok: true });
        return entries;
      });

      const appxTask =
        msstoreEnabled || wingetEnabled
          ? getInstalledAppxInventory(signal).then((entries) => {
              completeSource('appx', { ok: true });
              return entries;
            })
          : Promise.resolve([]);

      const wingetTask: Promise<[ProviderListInstalledResponse, ProviderListUpgradesResponse]> = wingetEnabled
        ? Promise.all([
            wingetProvider.listInstalled({ signal, online: checkOnline }),
            checkOnline ? wingetProvider.listUpgrades({ signal }) : Promise.resolve(emptyUpgrades),
          ]).then(([inst, upg]) => {
            completeSource('winget', {
              ok: checkOnline ? Boolean(upg?.success) : Boolean(inst?.success),
              error: checkOnline ? upg?.error || '' : inst?.error || '',
            });
            return [inst, upg];
          })
        : Promise.resolve([emptyInstalled, emptyUpgrades]);

      const msstoreTask: Promise<[ProviderListInstalledResponse, ProviderListUpgradesResponse]> = msstoreProv
        ? Promise.all([
            msstoreProv.listInstalled
              ? msstoreProv.listInstalled({ signal, online: checkOnline })
              : Promise.resolve(emptyInstalled),
            checkOnline && msstoreProv.listUpgrades
              ? msstoreProv.listUpgrades({ signal })
              : Promise.resolve(emptyUpgrades),
          ]).then(([inst, upg]) => {
            completeSource('msstore', {
              ok: checkOnline ? Boolean(upg?.success) : Boolean(inst?.success),
              error: checkOnline ? upg?.error || '' : inst?.error || '',
            });
            return [inst, upg];
          })
        : Promise.resolve([emptyInstalled, emptyUpgrades]);

      const extraTasks = Promise.all(
        extraProviders.map(async (provider) => {
          const hasUpgradesCap = Boolean(
            checkOnline && provider.capabilities?.listUpgrades && typeof provider.listUpgrades === 'function'
          );
          const hasInstalledCap = Boolean(
            provider.capabilities?.listInstalled && typeof provider.listInstalled === 'function'
          );
          const [installedSettled, upgradesSettled] = await Promise.allSettled([
            hasInstalledCap && provider.listInstalled
              ? provider.listInstalled({ signal, online: checkOnline })
              : Promise.resolve(emptyInstalled),
            hasUpgradesCap && provider.listUpgrades
              ? provider.listUpgrades({ signal })
              : Promise.resolve(emptyUpgrades),
          ]);
          const installed: ProviderListInstalledResponse =
            installedSettled.status === 'fulfilled'
              ? installedSettled.value
              : { success: false, packages: [], error: getErrorMessage(installedSettled.reason, 'Fehler') };
          const upgrades: ProviderListUpgradesResponse =
            upgradesSettled.status === 'fulfilled'
              ? upgradesSettled.value
              : { success: false, upgrades: [], error: getErrorMessage(upgradesSettled.reason, 'Fehler') };

          const sourceOk = hasUpgradesCap ? Boolean(upgrades?.success) : Boolean(installed?.success);
          const sourceErr = hasUpgradesCap ? upgrades?.error || '' : installed?.error || '';
          completeSource(provider.id, { ok: sourceOk, error: sourceErr });
          return {
            id: provider.id,
            name: provider.name,
            hasUpgradesCap,
            installed,
            upgrades,
          };
        })
      );

      const [
        registryEntries,
        appxEntries,
        [exportRes, upgradeRes],
        [msstoreInstalledRes, msstoreUpgradeRes],
        extraProviderResults,
      ] = await Promise.all([registryTask, appxTask, wingetTask, msstoreTask, extraTasks]);

      if (signal?.aborted) {
        return { success: false, canceled: true };
      }

      progressState = markScanPhaseMerging(progressState);
      broadcastInstalledScanProgress(progressState);
      job?.update(progressState.percent, 'Verknüpfe installierte Programme mit Archiv-Katalog...');

      const failedProviders: Array<{ id: string; name: string; error: string }> = [];
      if (checkOnline) {
        if (wingetEnabled && !upgradeRes?.success) {
          failedProviders.push({
            id: 'winget',
            name: 'Winget',
            error: upgradeRes?.error || 'Update-Prüfung fehlgeschlagen',
          });
        }
        if (msstoreProv && !msstoreUpgradeRes?.success) {
          failedProviders.push({
            id: 'msstore',
            name: 'MS Store',
            error: msstoreUpgradeRes?.error || 'Update-Prüfung fehlgeschlagen',
          });
        }
        for (const extra of extraProviderResults) {
          if (extra.hasUpgradesCap && !extra.upgrades?.success) {
            failedProviders.push({
              id: extra.id,
              name: extra.name,
              error: extra.upgrades?.error || 'Update-Prüfung fehlgeschlagen',
            });
          }
        }
      }

      const catalogItems = await loadCatalogWithLiveStatusAsync();

      const wingetExports = exportRes.success && Array.isArray(exportRes.packages) ? exportRes.packages : [];
      const wingetUpgrades =
        checkOnline && upgradeRes.success && Array.isArray(upgradeRes.upgrades) ? upgradeRes.upgrades : [];

      const msstoreFromWingetExport: ProviderInstalledPackage[] =
        wingetEnabled && msstoreEnabled
          ? wingetExports
              .filter((pkg) => String(pkg.source || '').toLowerCase() === 'msstore')
              .map((pkg) => ({ ...pkg, packageManager: 'msstore', source: 'msstore' }))
          : [];

      const msstoreById = new Map<string, ProviderInstalledPackage>();
      for (const pkg of [
        ...(msstoreInstalledRes.success && Array.isArray(msstoreInstalledRes.packages)
          ? msstoreInstalledRes.packages
          : []),
        ...msstoreFromWingetExport,
      ]) {
        const pid = String(pkg?.packageId || pkg?.id || '').trim();
        if (!pid) continue;
        const key = pid.toLowerCase();
        const prev = msstoreById.get(key);
        if (!prev) {
          msstoreById.set(key, pkg);
        } else {
          msstoreById.set(key, {
            ...prev,
            ...pkg,
            name: pickBestDisplayName({ candidates: [prev.name, pkg.name], packageId: pid, packageManager: 'msstore' }),
            version: !isUnknownVersionString(prev.version) ? prev.version : pkg.version || prev.version || '',
            availableVersion: checkOnline ? prev.availableVersion || pkg.availableVersion || '' : '',
            installedVersionIsLowerBound: Boolean(
              prev.installedVersionIsLowerBound || pkg.installedVersionIsLowerBound
            ),
          });
        }
      }

      const providerInstalled: ProviderInstalledPackage[] = [...msstoreById.values()];
      const providerUpgrades: ProviderUpgradeEntry[] =
        checkOnline && msstoreUpgradeRes.success && Array.isArray(msstoreUpgradeRes.upgrades)
          ? [...msstoreUpgradeRes.upgrades]
          : [];

      for (const extra of extraProviderResults) {
        if (extra.installed?.success && Array.isArray(extra.installed.packages)) {
          providerInstalled.push(...extra.installed.packages);
        }
        if (checkOnline && extra.upgrades?.success && Array.isArray(extra.upgrades.upgrades)) {
          providerUpgrades.push(...extra.upgrades.upgrades);
        }
      }

      const cache = getWingetCache();
      const cachedMetadata = new Map<string, ProviderShowPackage>();
      const collectCachedMeta = (pm?: string | null, pid?: string | null): void => {
        const cleanPm = String(pm || '')
          .trim()
          .toLowerCase();
        const cleanPid = String(pid || '').trim();
        if (!cleanPm || !cleanPid) return;
        const mapKey = `${cleanPm}:${cleanPid.toLowerCase()}`;
        if (cachedMetadata.has(mapKey)) return;
        const cacheKey = buildShowCacheKey(cleanPm, cleanPid);
        if (!cacheKey) return;
        const cached = cache.get<ProviderShowPackage>(cacheKey)?.data;
        if (cached) cachedMetadata.set(mapKey, cached);
      };

      for (const pkg of wingetExports) collectCachedMeta('winget', pkg.packageId);
      for (const up of wingetUpgrades) collectCachedMeta('winget', up.packageId);
      for (const pkg of providerInstalled) collectCachedMeta(pkg.packageManager, pkg.packageId || pkg.id);
      for (const up of providerUpgrades) collectCachedMeta(up.packageManager, up.packageId || up.id);

      const cfgForMerge = getConfig();
      const mergeDepth = cfgForMerge.versionCompareDepth ?? 3;
      let programs: MergedProgramWithIcon[] = mergeInstalledSoftware({
        wingetExports,
        wingetUpgrades,
        providerInstalled,
        providerUpgrades,
        registryEntries,
        appxEntries,
        cachedMetadata,
        catalogItems,
        includeSystemComponents,
        msiEnabled,
        providerPriority: cfgForMerge.providerPriority,
        multiProviderStrategy: cfgForMerge.multiProviderStrategy,
        strictOriginLock: cfgForMerge.strictOriginLock,
        enabledProviders: cfgForMerge.enabledProviders,
        versionCompareDepth: mergeDepth,
      });

      const verifiedResult = applyVerifiedPrefixVersionsToPrograms(
        programs,
        cfgForMerge.verifiedUpdateVersions,
        mergeDepth
      );
      programs = verifiedResult.programs;
      if (verifiedResult.staleKeys.length > 0) {
        await pruneStaleVerifiedUpdateKeysAsync(verifiedResult.staleKeys);
      }

      // Bei rein lokalem PC-Scan (online: false): keine Remote-msstore.show()-Aufrufe;
      // bereits bekannte Online-Versionen aus lokalem Snapshot nur uebernehmen, falls lokal noch aelter.
      if (!checkOnline) {
        const prevSnap = await loadInstalledSnapshotAsync();
        if (prevSnap?.success && Array.isArray(prevSnap.programs) && prevSnap.programs.length > 0) {
          programs = applyCachedOnlineUpgradesToLocalPrograms(
            programs,
            prevSnap.programs,
            cfgForMerge.versionCompareDepth ?? 3
          );
        }
      }

      // Fuer MS-Store-Apps, die noch keinen lesbaren Namen haben, nur bei Online-Scan optional `msstore.show()` (max. 12, Parallelitaet 3)
      if (checkOnline && msstoreProv && typeof msstoreProv.show === 'function' && !signal?.aborted) {
        const msstoreShow = msstoreProv.show;
        const unresolvedMsStore = programs
          .filter((p) => p.packageManager === 'msstore' && isCrypticStoreId(p.name) && p.packageId)
          .slice(0, 12);

        if (unresolvedMsStore.length > 0) {
          const executing = new Set<Promise<void>>();
          for (const prog of unresolvedMsStore) {
            if (signal?.aborted) break;
            const pid = String(prog.packageId || '');
            if (!pid) continue;
            const task = (async (): Promise<void> => {
              try {
                const showRes = await msstoreShow(pid, { signal });
                const data = showRes?.success ? showRes.package : null;
                if (!data) return;
                if (data.name && !isCrypticStoreId(data.name)) {
                  prog.name = data.name;
                }
                if (!prog.publisher && (data.publisher || data.author)) {
                  prog.publisher = data.publisher || data.author;
                }
                if (!prog.homepage && (data.homepage || data.publisherUrl)) {
                  prog.homepage = data.homepage || data.publisherUrl;
                }
                if (!prog.installLocation && appxEntries.length > 0) {
                  const matchedAppx = matchAppxEntryForPackage(prog, appxEntries);
                  if (matchedAppx) {
                    prog.installLocation = matchedAppx.installLocation || prog.installLocation;
                    prog.appxPackageFamilyName = matchedAppx.packageFamilyName || prog.appxPackageFamilyName;
                    if (isUnknownVersionString(prog.installedVersion) && matchedAppx.version) {
                      prog.installedVersion = matchedAppx.version;
                    }
                  }
                }
              } catch {
                // Einzelne show()-Fehler blockieren keinen PC-Scan
              }
            })();
            executing.add(task);
            task.finally(() => executing.delete(task));
            if (executing.size >= 3) {
              await Promise.race(executing);
            }
          }
          await Promise.all(executing);
        }
      }

      await syncArchiveInstalledVersionsAsync(programs, catalogItems, { pruneUninstalled: true });
      await crossLearnArchiveBindingsAsync(programs);

      for (const prog of programs) {
        if (prog.cachedIconPath) continue;
        const cachedPath = lookupCachedIconPath({
          id: prog.id || '',
          packageManager: prog.packageManager || '',
          packageId: prog.packageId || '',
          homepage: prog.homepage || '',
        });
        if (cachedPath) {
          prog.cachedIconPath = cachedPath;
        }
      }

      const stats = {
        total: programs.length,
        updatesAvailable: programs.filter((p) => p.hasUpdate).length,
        wingetManaged: programs.filter((p) => p.packageManager === 'winget').length,
        inArchive: programs.filter((p) => p.inArchive).length,
      };

      const doneMsg = checkOnline
        ? `${stats.total} Programme erfasst (${stats.updatesAvailable} Updates verfügbar)`
        : `${stats.total} lokale Programme geprüft (ohne Online-Suche)`;
      job?.finish('done', doneMsg);
      return {
        success: true,
        online: checkOnline,
        programs,
        stats,
        failedProviders,
        wingetAvailable: exportRes.success || (checkOnline && upgradeRes.success),
        scannedAt: Date.now(),
      };
    } catch (e: unknown) {
      const errMsg = getErrorMessage(e, 'PC-Scan fehlgeschlagen.');
      job?.finish('error', errMsg, { autoRemoveMs: 5000 });
      return { success: false, error: errMsg };
    } finally {
      broadcastInstalledScanProgress(markScanFinished(progressState));
      if (activeInstalledScanPromise === runPromise) {
        activeInstalledScanPromise = null;
        activeInstalledScanSilent = false;
        activeInstalledScanOnline = true;
      }
    }
  })();

  activeInstalledScanPromise = runPromise;
  return runPromise;
}

/**
 * Fuehrt fuer "Nur Online" ausschliesslich Online-Update-Abfragen (`listUpgrades`) ueber aktivierte
 * Paketmanager aus und verschmilzt die Ergebnisse mit dem lokal gespeicherten PC-Snapshot
 * (ohne erneuten Registry-/AppX-/Voll-Inventar-Scan).
 */
export async function checkOnlineProviderUpgrades({
  silent = false,
}: {
  silent?: boolean;
} = {}): Promise<InstalledScanResult> {
  const prevSnap = await loadInstalledSnapshotAsync();
  if (!prevSnap?.success || !Array.isArray(prevSnap.programs) || prevSnap.programs.length === 0) {
    // Erstmaliger Start ohne Snapshot -> regulaerer Online-PC-Scan als sauberer Fallback
    const res = await scanInstalledSoftware({ silent, online: true });
    if (res?.success && Array.isArray(res.programs)) {
      await saveInstalledSnapshotAsync(res.programs, res.scannedAt);
    }
    return res;
  }

  let job: JobHandle | null = null;
  if (!silent) {
    job = createJob({
      type: 'provider-upgrades',
      title: 'Online-Updates der Paketmanager prüfen',
      dedupeKey: 'provider-upgrades',
      cancelable: true,
    });
    if (!job) return { success: false, alreadyRunning: true, error: 'Eine Online-Update-Prüfung läuft bereits.' };
  }

  const signal = job?.signal || null;
  initDefaultProviders();
  const isCachedAvailable = (id: string): boolean => getCachedProviderAvailability(id)?.available !== false;
  const targets = getEnabledProviders().filter(
    (p) =>
      p.id !== 'archive' &&
      p.capabilities?.listUpgrades &&
      typeof p.listUpgrades === 'function' &&
      isCachedAvailable(p.id)
  );

  const sourceDefs = targets.map((p) => ({ id: p.id, label: p.name, kind: 'provider' as const }));
  let progressState = createScanProgressState(sourceDefs);
  broadcastInstalledScanProgress(progressState);

  try {
    const failedProviders: Array<{ id: string; name: string; error: string }> = [];
    const upgradeByKey = new Map<
      string,
      { provider: string; packageId: string; availableVersion: string; installedVersion: string; name: string }
    >();

    await Promise.all(
      targets.map(async (provider) => {
        try {
          if (!provider.listUpgrades) return;
          const res = await provider.listUpgrades({ signal });
          const ok = Boolean(res?.success);
          progressState = markScanSourceDone(progressState, provider.id, { ok, error: res?.error || '' });
          broadcastInstalledScanProgress(progressState);
          if (!ok) {
            failedProviders.push({
              id: provider.id,
              name: provider.name,
              error: res?.error || 'Update-Prüfung fehlgeschlagen',
            });
            return;
          }
          for (const up of Array.isArray(res.upgrades) ? res.upgrades : []) {
            const pm = normalizeProviderId(up?.packageManager || provider.id);
            const pid = String(up?.packageId || up?.id || '').trim();
            const avail = String(up?.availableVersion || '').trim();
            if (!pm || !pid || !avail || isUnknownVersionString(avail)) continue;
            upgradeByKey.set(`${pm}:${pid.toLowerCase()}`, {
              provider: pm,
              packageId: pid,
              availableVersion: avail,
              installedVersion: String(up?.installedVersion || '').trim(),
              name: String(up?.name || '').trim(),
            });
          }
        } catch (err: unknown) {
          const errMsg = getErrorMessage(err, 'Update-Prüfung fehlgeschlagen');
          progressState = markScanSourceDone(progressState, provider.id, {
            ok: false,
            error: errMsg,
          });
          broadcastInstalledScanProgress(progressState);
          failedProviders.push({
            id: provider.id,
            name: provider.name,
            error: errMsg,
          });
        }
      })
    );

    if (signal?.aborted) {
      return { success: false, canceled: true };
    }

    const cfg = getConfig();
    const depth = cfg.versionCompareDepth ?? 3;
    const now = Date.now();
    const checkedProviderSet = new Set(targets.map((p) => p.id));

    const verifiedSnap = applyVerifiedPrefixVersionsToPrograms(
      prevSnap.programs as MergedProgramWithIcon[],
      cfg.verifiedUpdateVersions,
      depth
    );
    if (verifiedSnap.staleKeys.length > 0) {
      await pruneStaleVerifiedUpdateKeysAsync(verifiedSnap.staleKeys);
    }

    const updatedPrograms = verifiedSnap.programs.map((prog) => {
      const existingBindings = Array.isArray(prog.providerBindings) ? prog.providerBindings : [];
      const fallbackBinding =
        prog.packageManager && prog.packageId
          ? normalizeProviderBinding({
              provider: prog.packageManager,
              packageId: prog.packageId,
              latestVersion: prog.availableVersion || null,
              installedViaThisProvider: true,
              confidence: 1,
              origin: 'installed',
              checkedAt: 0,
            })
          : null;
      const baseBindings: ProviderBinding[] =
        existingBindings.length > 0 ? existingBindings : fallbackBinding ? [fallbackBinding] : [];

      const nextBindings = baseBindings.map((b) => {
        const pm = normalizeProviderId(b.provider);
        const pidLower = String(b.packageId || '')
          .trim()
          .toLowerCase();
        const hit = upgradeByKey.get(`${pm}:${pidLower}`);
        if (hit) {
          return {
            ...b,
            latestVersion: hit.availableVersion,
            checkedAt: now,
          };
        }
        if (checkedProviderSet.has(pm)) {
          return {
            ...b,
            latestVersion: null,
            checkedAt: now,
          };
        }
        return b;
      });

      const pm = normalizeProviderId(prog.packageManager);
      const pidLower = String(prog.packageId || '')
        .trim()
        .toLowerCase();
      const directHit = pm && pidLower ? upgradeByKey.get(`${pm}:${pidLower}`) : null;
      const mergedBindings = mergeProviderBindings(nextBindings, []);

      const instVer = String(prog.installedVersion || '').trim();
      const parsedInst = instVer && !isUnknownVersionString(instVer) ? extractVersion(instVer) || instVer : '';
      const parsedDirectAvail = directHit?.availableVersion
        ? extractVersion(directHit.availableVersion) || directHit.availableVersion
        : '';
      const directHitIsNewer = Boolean(
        directHit &&
          (!parsedInst ||
            (!isZeroPaddedPeVersionMatch(parsedDirectAvail, parsedInst) &&
              (compareVersions(parsedDirectAvail, parsedInst, depth) > 0 ||
                (compareVersions(parsedDirectAvail, parsedInst, depth) === 0 &&
                  Boolean(prog.installedVersionIsLowerBound)))))
      );

      return {
        ...prog,
        availableVersion:
          directHitIsNewer && directHit
            ? directHit.availableVersion
            : checkedProviderSet.has(pm)
              ? ''
              : prog.availableVersion || '',
        hasUpdate: directHitIsNewer,
        providerBindings: mergedBindings,
      };
    });

    const clustered = clusterInstalledPackages(updatedPrograms, {
      providerPriority: cfg.providerPriority,
      multiProviderStrategy: cfg.multiProviderStrategy,
      strictOriginLock: cfg.strictOriginLock,
      enabledProviders: cfg.enabledProviders,
      versionCompareDepth: depth,
    });
    clustered.sort((a, b) => a.name.localeCompare(b.name, 'de', { sensitivity: 'base', numeric: true }));

    const scannedAt = Date.now();
    await syncArchiveInstalledVersionsAsync(clustered);
    await saveInstalledSnapshotAsync(clustered, scannedAt);

    const stats = {
      total: clustered.length,
      updatesAvailable: clustered.filter((p) => p.hasUpdate).length,
      wingetManaged: clustered.filter((p) => p.packageManager === 'winget').length,
      inArchive: clustered.filter((p) => p.inArchive).length,
    };

    job?.finish('done', `${stats.updatesAvailable} Paketmanager-Update(s) verfügbar`);
    return {
      success: true,
      online: true,
      programs: clustered,
      stats,
      failedProviders,
      scannedAt,
    };
  } catch (e: unknown) {
    const errMsg = getErrorMessage(e, 'Online-Update-Prüfung fehlgeschlagen.');
    job?.finish('error', errMsg, { autoRemoveMs: 5000 });
    return { success: false, error: errMsg };
  } finally {
    broadcastInstalledScanProgress(markScanFinished(progressState));
  }
}
