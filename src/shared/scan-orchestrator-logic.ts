/**
 * Reine, testbare Orchestrierungslogik fuer die 4 Haupt-Scan-Modi:
 * - 'all'          ("Auf Updates pruefen" / "Check for updates"): Archiv + PC + Online inkl. Auto-Resolver
 * - 'online-only'  ("Nur Online" / "Online only"): Nur Online-Quellen + Provider-Upgrades + Auto-Resolver
 * - 'archive-only' ("Nur Archiv" / "Archive only"): Nur lokale Archiv-Ordner inkl. Stufe-A-Fingerprints
 * - 'pc-only'      ("Nur PC" / "PC only"): Nur lokal installierte PC-Programme & Versionen (0 Online-Abfragen)
 *
 * Keine Node-/Electron-Imports, voll kompatibel mit Renderer und Unit-Tests.
 */

import { extractVersion } from './version.ts';
import {
  buildVerifiedVersionKeys,
  isCompatibleReportedVersion,
  resolveEffectiveInstalledVersion,
  type VerifiedUpdateVersionMap,
} from './version-refinement-logic.ts';

export const SCAN_MODES = Object.freeze({
  ALL: 'all',
  ONLINE_ONLY: 'online-only',
  ARCHIVE_ONLY: 'archive-only',
  PC_ONLY: 'pc-only',
} as const);

export type ScanMode = (typeof SCAN_MODES)[keyof typeof SCAN_MODES];

interface ScanActionResult {
  success?: boolean;
  alreadyRunning?: boolean;
  count?: number;
  programs?: unknown[];
  stats?: {
    total?: number;
    updatesAvailable?: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface ScanInstalledOptions {
  silent: boolean;
  online: boolean;
}

export interface ScanLocalVersionsOptions {
  silent: boolean;
}

export interface CheckWebVersionsOptions {
  runAutoResolve?: boolean;
}

interface CheckOnlineProviderUpgradesOptions {
  silent?: boolean;
}

export interface ScanModeDependencies {
  ensureProvidersChecked?: () => Promise<unknown>;
  runArchiveScan?: (archiveMode?: string) => Promise<ScanActionResult | null | undefined>;
  scanInstalled?: (opts: ScanInstalledOptions) => Promise<ScanActionResult | null | undefined>;
  scanLocalVersions?: (opts: ScanLocalVersionsOptions) => Promise<ScanActionResult | null | undefined>;
  checkWebVersions?: (opts?: CheckWebVersionsOptions) => Promise<ScanActionResult | null | undefined>;
  checkOnlineProviderUpgrades?: (
    opts?: CheckOnlineProviderUpgradesOptions
  ) => Promise<ScanActionResult | null | undefined>;
  reloadUI?: () => Promise<unknown>;
  archiveMode?: string;
  hasArchive?: boolean;
}

export interface ScanModeResult {
  mode: ScanMode;
  archiveRes?: ScanActionResult | null;
  pcRes?: ScanActionResult | null;
  localRes?: ScanActionResult | null;
  webRes?: ScanActionResult | null;
  onlineProviderRes?: ScanActionResult | null;
}

/**
 * Fuehrt genau den gewaehlten Scan-Modus ueber injizierte Aktionen aus und garantiert
 * die strikte Trennung zwischen Online-, Archiv- und lokalem PC-Scan.
 */
export async function executeScanMode(mode: ScanMode, deps: ScanModeDependencies = {}): Promise<ScanModeResult> {
  const ensureProviders =
    typeof deps.ensureProvidersChecked === 'function' ? deps.ensureProvidersChecked : async (): Promise<void> => {};
  const runArchiveScan =
    typeof deps.runArchiveScan === 'function'
      ? deps.runArchiveScan
      : async (): Promise<ScanActionResult> => ({ success: true });
  const scanInstalled =
    typeof deps.scanInstalled === 'function'
      ? deps.scanInstalled
      : async (): Promise<ScanActionResult> => ({ success: true });
  const scanLocalVersions =
    typeof deps.scanLocalVersions === 'function'
      ? deps.scanLocalVersions
      : async (): Promise<ScanActionResult> => ({ success: true });
  const checkWebVersions =
    typeof deps.checkWebVersions === 'function'
      ? deps.checkWebVersions
      : async (): Promise<ScanActionResult> => ({ success: true, count: 0 });
  const checkOnlineProviderUpgrades =
    typeof deps.checkOnlineProviderUpgrades === 'function'
      ? deps.checkOnlineProviderUpgrades
      : async (): Promise<ScanActionResult> => ({ success: true, stats: { updatesAvailable: 0 } });
  const reloadUI = typeof deps.reloadUI === 'function' ? deps.reloadUI : async (): Promise<void> => {};

  const hasArchive = deps.hasArchive !== false;

  if (mode === SCAN_MODES.ARCHIVE_ONLY) {
    if (!hasArchive) {
      return { mode, archiveRes: { success: false, skipped: true, noArchive: true } };
    }
    const archiveRes = await runArchiveScan(deps.archiveMode || 'smart');
    if (archiveRes?.success) {
      await reloadUI();
    }
    return { mode, archiveRes };
  }

  if (mode === SCAN_MODES.PC_ONLY) {
    await ensureProviders();
    const pcRes = await scanInstalled({ silent: false, online: false });
    const localRes = hasArchive
      ? await scanLocalVersions({ silent: true })
      : { success: true, count: 0, skipped: true };
    if (pcRes?.success || localRes?.success) {
      await reloadUI();
    }
    return { mode, pcRes, localRes };
  }

  if (mode === SCAN_MODES.ONLINE_ONLY) {
    await ensureProviders();
    const [webRes, onlineProviderRes] = await Promise.all([
      hasArchive
        ? checkWebVersions({ runAutoResolve: true })
        : Promise.resolve({ success: true, count: 0, skipped: true }),
      checkOnlineProviderUpgrades({ silent: true }),
    ]);
    if (webRes?.success || onlineProviderRes?.success) {
      await reloadUI();
    }
    return { mode, webRes, onlineProviderRes };
  }

  if (mode === SCAN_MODES.ALL) {
    await ensureProviders();
    // 1. Zuerst frischer Archiv-Scan (nur bei konfiguriertem Archiv), damit der PC-Scan gegen den aktuellen Katalog verknuepft
    const archiveRes = hasArchive
      ? await runArchiveScan(deps.archiveMode || 'smart')
      : { success: true, skipped: true };
    // 2. Danach vollstaendiger, frischer PC-Inventar- & Online-Provider-Scan (inkl. Bereinigung deinstallierter Programme)
    const pcRes = await scanInstalled({ silent: false, online: true });
    // 3. Lokale .exe-Versionen & Online-Web-Updater/Auto-Resolver nur bei konfiguriertem Archiv pruefen
    const [localRes, webRes] = hasArchive
      ? await Promise.all([scanLocalVersions({ silent: true }), checkWebVersions({ runAutoResolve: true })])
      : [
          { success: true, count: 0, skipped: true },
          { success: true, count: 0, skipped: true },
        ];
    // 4. Einmaliges UI-Reload mit aktualisierten Tab-Zaehlern und Tray-Tooltip
    await reloadUI();
    return { mode, archiveRes, pcRes, webRes, localRes };
  }

  throw new Error(`Unbekannter Scan-Modus: "${String(mode)}"`);
}

interface ReconcileArchiveProgramInput {
  id?: string | null;
  archiveItemId?: string | null;
  name?: string | null;
  installedVersion?: string | null;
  packageManager?: string | null;
  packageId?: string | null;
  providerBindings?: readonly ({ provider?: unknown; packageId?: unknown } | null | undefined)[] | null;
}

interface ReconcileArchiveCatalogItemInput {
  id?: string | null;
  name?: string | null;
  isInstalled?: boolean | null;
  packageManager?: string | null;
  packageId?: string | null;
  wingetId?: string | null;
  providerBindings?: readonly ({ provider?: unknown; packageId?: unknown } | null | undefined)[] | null;
}

export interface ReconcileArchiveInstalledVersionsOptions {
  existingVersions?: Record<string, string> | null;
  programs?: readonly ReconcileArchiveProgramInput[] | null;
  catalogItems?: readonly ReconcileArchiveCatalogItemInput[] | null;
  verifiedMap?: VerifiedUpdateVersionMap | null;
  pruneUninstalled?: boolean;
}

export interface ReconcileArchiveInstalledVersionsResult {
  nextVersions: Record<string, string>;
  removedIds: string[];
  staleVerifiedKeys: string[];
  changed: boolean;
}

/**
 * Gleicht `cfg.installedVersions` mit einem frischen PC-Scan-Ergebnis ab:
 * - Aktualisiert Versionen aller aktuell gefundenen Archiv-Programme (ohne praezise verifizierte Versionen zu kuerzen).
 * - Entfernt bei `pruneUninstalled: true` verwaiste Eintraege deinstallierter Programme,
 *   die weder im frischen PC-Scan noch als vorhandene lokale `.exe` im Katalog existieren.
 */
export function reconcileArchiveInstalledVersions({
  existingVersions = {},
  programs = [],
  catalogItems = [],
  verifiedMap = {},
  pruneUninstalled = true,
}: ReconcileArchiveInstalledVersionsOptions = {}): ReconcileArchiveInstalledVersionsResult {
  const prevMap = existingVersions && typeof existingVersions === 'object' ? existingVersions : {};
  const nextVersions: Record<string, string> = { ...prevMap };
  const safeVerified = verifiedMap && typeof verifiedMap === 'object' ? verifiedMap : {};
  const activePcArchiveIds = new Set<string>();
  let changed = false;

  for (const prog of Array.isArray(programs) ? programs : []) {
    const archiveId = prog?.archiveItemId ? String(prog.archiveItemId).trim() : '';
    if (!archiveId) continue;
    activePcArchiveIds.add(archiveId);

    const rawVer = String(prog.installedVersion || '').trim();
    if (!rawVer) continue;

    let normalized = extractVersion(rawVer) || rawVer;
    const keys = buildVerifiedVersionKeys({
      id: prog.id,
      archiveItemId: archiveId,
      name: prog.name,
      packageManager: prog.packageManager,
      packageId: prog.packageId,
      providerBindings: prog.providerBindings,
    });
    const resolved = resolveEffectiveInstalledVersion({
      reportedVersion: normalized,
      keys,
      verifiedMap: safeVerified,
    });
    if (resolved.fromVerifiedFallback && resolved.version) {
      normalized = resolved.version;
    }

    const prev = nextVersions[archiveId];
    if (prev && prev !== normalized && isCompatibleReportedVersion(normalized, prev)) {
      continue;
    }
    if (prev !== normalized) {
      nextVersions[archiveId] = normalized;
      changed = true;
    }
  }

  const removedIds: string[] = [];
  const staleVerifiedKeySet = new Set<string>();

  if (pruneUninstalled) {
    const existingOnDiskArchiveIds = new Set<string>();
    const catalogById = new Map<string, ReconcileArchiveCatalogItemInput>();
    for (const item of Array.isArray(catalogItems) ? catalogItems : []) {
      const id = item?.id ? String(item.id).trim() : '';
      if (!id) continue;
      catalogById.set(id, item);
      if (item.isInstalled) {
        existingOnDiskArchiveIds.add(id);
      }
    }

    for (const id of Object.keys(nextVersions)) {
      if (activePcArchiveIds.has(id) || existingOnDiskArchiveIds.has(id)) {
        continue;
      }
      delete nextVersions[id];
      removedIds.push(id);
      changed = true;

      const catItem = catalogById.get(id);
      const vKeys = buildVerifiedVersionKeys({
        id,
        archiveItemId: id,
        name: catItem?.name,
        packageManager: catItem?.packageManager,
        packageId: catItem?.packageId,
        wingetId: catItem?.wingetId,
        providerBindings: catItem?.providerBindings,
      });
      for (const k of vKeys) {
        if (Object.hasOwn(safeVerified, k)) {
          staleVerifiedKeySet.add(k);
        }
      }
    }
  }

  return {
    nextVersions,
    removedIds,
    staleVerifiedKeys: [...staleVerifiedKeySet],
    changed,
  };
}
