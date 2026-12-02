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
});

/**
 * Fuehrt genau den gewaehlten Scan-Modus ueber injizierte Aktionen aus und garantiert
 * die strikte Trennung zwischen Online-, Archiv- und lokalem PC-Scan.
 *
 * @param {'all' | 'online-only' | 'archive-only' | 'pc-only'} mode
 * @param {{
 *   ensureProvidersChecked?: () => Promise<any>,
 *   runArchiveScan?: (archiveMode?: string) => Promise<any>,
 *   scanInstalled?: (opts: { silent: boolean, online: boolean }) => Promise<any>,
 *   scanLocalVersions?: (opts: { silent: boolean }) => Promise<any>,
 *   checkWebVersions?: (opts?: { runAutoResolve?: boolean }) => Promise<any>,
 *   checkOnlineProviderUpgrades?: (opts?: { silent?: boolean }) => Promise<any>,
 *   reloadUI?: () => Promise<any>,
 *   archiveMode?: string,
 * }} deps
 */
export async function executeScanMode(mode, deps = {}) {
  const ensureProviders =
    typeof deps.ensureProvidersChecked === 'function' ? deps.ensureProvidersChecked : async () => {};
  const runArchiveScan =
    typeof deps.runArchiveScan === 'function' ? deps.runArchiveScan : async () => ({ success: true });
  const scanInstalled = typeof deps.scanInstalled === 'function' ? deps.scanInstalled : async () => ({ success: true });
  const scanLocalVersions =
    typeof deps.scanLocalVersions === 'function' ? deps.scanLocalVersions : async () => ({ success: true });
  const checkWebVersions =
    typeof deps.checkWebVersions === 'function' ? deps.checkWebVersions : async () => ({ success: true, count: 0 });
  const checkOnlineProviderUpgrades =
    typeof deps.checkOnlineProviderUpgrades === 'function'
      ? deps.checkOnlineProviderUpgrades
      : async () => ({ success: true, stats: { updatesAvailable: 0 } });
  const reloadUI = typeof deps.reloadUI === 'function' ? deps.reloadUI : async () => {};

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

  throw new Error(`Unbekannter Scan-Modus: "${mode}"`);
}
