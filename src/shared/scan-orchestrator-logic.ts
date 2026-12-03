/**
 * Reine, testbare Orchestrierungslogik fuer die 4 Haupt-Scan-Modi:
 * - 'all'          ("Auf Updates pruefen" / "Check for updates"): Archiv + PC + Online inkl. Auto-Resolver
 * - 'online-only'  ("Nur Online" / "Online only"): Nur Online-Quellen + Provider-Upgrades + Auto-Resolver
 * - 'archive-only' ("Nur Archiv" / "Archive only"): Nur lokale Archiv-Ordner inkl. Stufe-A-Fingerprints
 * - 'pc-only'      ("Nur PC" / "PC only"): Nur lokal installierte PC-Programme & Versionen (0 Online-Abfragen)
 *
 * Keine Node-/Electron-Imports, voll kompatibel mit Renderer und Unit-Tests.
 */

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

  if (mode === SCAN_MODES.ARCHIVE_ONLY) {
    const archiveRes = await runArchiveScan(deps.archiveMode || 'smart');
    if (archiveRes?.success) {
      await reloadUI();
    }
    return { mode, archiveRes };
  }

  if (mode === SCAN_MODES.PC_ONLY) {
    await ensureProviders();
    const [pcRes, localRes] = await Promise.all([
      scanInstalled({ silent: false, online: false }),
      scanLocalVersions({ silent: true }),
    ]);
    if (pcRes?.success || localRes?.success) {
      await reloadUI();
    }
    return { mode, pcRes, localRes };
  }

  if (mode === SCAN_MODES.ONLINE_ONLY) {
    await ensureProviders();
    const [webRes, onlineProviderRes] = await Promise.all([
      checkWebVersions({ runAutoResolve: true }),
      checkOnlineProviderUpgrades({ silent: true }),
    ]);
    if (webRes?.success || onlineProviderRes?.success) {
      await reloadUI();
    }
    return { mode, webRes, onlineProviderRes };
  }

  if (mode === SCAN_MODES.ALL) {
    await ensureProviders();
    const pcScanPromise = scanInstalled({ silent: true, online: true });
    const archiveRes = await runArchiveScan(deps.archiveMode || 'smart');
    const [pcRes, webRes, localRes] = await Promise.all([
      pcScanPromise,
      checkWebVersions({ runAutoResolve: true }),
      scanLocalVersions({ silent: true }),
    ]);
    await reloadUI();
    return { mode, archiveRes, pcRes, webRes, localRes };
  }

  throw new Error(`Unbekannter Scan-Modus: "${String(mode)}"`);
}
