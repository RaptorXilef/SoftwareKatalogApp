/**
 * Reine, testbare Tray-Hibernate- & Window-Lifecycle-Steuerung fuer Electron.
 * - Bei Start mit `--tray` wird kein verstecktes Chromium-BrowserWindow erstellt.
 * - Beim Schliessen/Minimieren ins Tray wird das Fenster nach einer Kulanzzeit (Standard: 45s)
 *   kontrolliert zerstoert, um RAM/CPU im Dauerbetrieb freizugeben.
 * - Geometrie, letzter aktiver Tab und Tray-Update-Zaehler bleiben im Main-Prozess erhalten.
 */

export const DEFAULT_TRAY_HIBERNATE_GRACE_MS = 45_000;

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface WindowHibernateSnapshot {
  bounds: WindowBounds | null;
  isMaximized: boolean;
  lastActiveTab: string | null;
  trayUpdateCount: number;
  hibernated: boolean;
  hibernatePending: boolean;
  hibernateScheduledAt: number | null;
  hibernatedAt: number | null;
  hibernateCount: number;
}

export interface WindowHibernateControllerOptions {
  graceMs?: number;
  canHibernate?: () => boolean;
  onHibernate?: (info: { reason: string; hibernatedAt: number }) => void;
  nowFn?: () => number;
  setTimerFn?: (fn: () => void, ms: number) => unknown;
  clearTimerFn?: (handle: unknown) => void;
}

export interface WindowHibernateController {
  shouldCreateWindowOnStartup: (opts: { startedInTray: boolean; isTrayAvailable: boolean }) => boolean;
  scheduleHibernate: (opts?: { reason?: string }) => boolean;
  cancelHibernate: () => boolean;
  markWindowShown: () => void;
  captureWindowBounds: (
    rawBounds: Partial<WindowBounds> | null | undefined,
    isMaximized?: boolean
  ) => WindowBounds | null;
  getSavedBounds: () => { bounds: WindowBounds | null; isMaximized: boolean };
  setLastActiveTab: (tab: unknown) => void;
  getLastActiveTab: () => string | null;
  setLastTrayUpdateCount: (count: unknown) => number;
  getLastTrayUpdateCount: () => number;
  getSnapshot: () => WindowHibernateSnapshot;
  dispose: () => void;
}

const ALLOWED_TABS = new Set(['updates', 'installed', 'archive', 'discover', 'bundles', 'dev']);

/**
 * Validiert gespeicherte Fenster-Geometrie gegen korrupte oder zu kleine Werte.
 */
export function sanitizeWindowBounds(raw: Partial<WindowBounds> | null | undefined): WindowBounds | null {
  if (!raw || typeof raw !== 'object') return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const width = Number(raw.width);
  const height = Number(raw.height);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return null;
  }
  if (width < 400 || height < 300) {
    return null;
  }
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

/**
 * Erstellt einen injizierbaren Controller fuer den Tray-Hibernate-Lebenszyklus.
 */
export function createWindowHibernateController({
  graceMs = DEFAULT_TRAY_HIBERNATE_GRACE_MS,
  canHibernate = () => true,
  onHibernate = () => {},
  nowFn = () => Date.now(),
  setTimerFn = (fn, ms) => setTimeout(fn, ms),
  clearTimerFn = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}: WindowHibernateControllerOptions = {}): WindowHibernateController {
  const safeGraceMs = Math.max(100, Math.trunc(Number(graceMs) || DEFAULT_TRAY_HIBERNATE_GRACE_MS));

  let savedBounds: WindowBounds | null = null;
  let savedIsMaximized = false;
  let lastActiveTab: string | null = null;
  let trayUpdateCount = 0;
  let hibernated = false;
  let hibernateScheduledAt: number | null = null;
  let hibernatedAt: number | null = null;
  let hibernateCount = 0;
  let timerHandle: unknown = null;

  function clearPendingTimer(): boolean {
    if (timerHandle === null) return false;
    clearTimerFn(timerHandle);
    timerHandle = null;
    hibernateScheduledAt = null;
    return true;
  }

  function shouldCreateWindowOnStartup({
    startedInTray,
    isTrayAvailable,
  }: {
    startedInTray: boolean;
    isTrayAvailable: boolean;
  }): boolean {
    if (startedInTray && isTrayAvailable) {
      hibernated = true;
      hibernatedAt = nowFn();
      return false;
    }
    return true;
  }

  function scheduleHibernate({ reason = 'tray-idle' }: { reason?: string } = {}): boolean {
    clearPendingTimer();
    if (!canHibernate()) {
      return false;
    }

    hibernateScheduledAt = nowFn();
    timerHandle = setTimerFn(() => {
      timerHandle = null;
      hibernateScheduledAt = null;
      if (!canHibernate()) {
        return;
      }
      const ts = nowFn();
      hibernated = true;
      hibernatedAt = ts;
      hibernateCount += 1;
      onHibernate({ reason, hibernatedAt: ts });
    }, safeGraceMs);

    return true;
  }

  function cancelHibernate(): boolean {
    return clearPendingTimer();
  }

  function markWindowShown(): void {
    clearPendingTimer();
    hibernated = false;
  }

  function captureWindowBounds(
    rawBounds: Partial<WindowBounds> | null | undefined,
    isMaximized = false
  ): WindowBounds | null {
    savedIsMaximized = Boolean(isMaximized);
    const clean = sanitizeWindowBounds(rawBounds);
    if (clean) {
      savedBounds = clean;
    }
    return savedBounds ? { ...savedBounds } : null;
  }

  function getSavedBounds(): { bounds: WindowBounds | null; isMaximized: boolean } {
    return {
      bounds: savedBounds ? { ...savedBounds } : null,
      isMaximized: savedIsMaximized,
    };
  }

  function setLastActiveTab(tab: unknown): void {
    const clean = typeof tab === 'string' ? tab.trim().toLowerCase() : '';
    if (ALLOWED_TABS.has(clean)) {
      lastActiveTab = clean;
    }
  }

  function getLastActiveTab(): string | null {
    return lastActiveTab;
  }

  function setLastTrayUpdateCount(count: unknown): number {
    const parsed = Number(count);
    trayUpdateCount = Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0;
    return trayUpdateCount;
  }

  function getLastTrayUpdateCount(): number {
    return trayUpdateCount;
  }

  function getSnapshot(): WindowHibernateSnapshot {
    return {
      bounds: savedBounds ? { ...savedBounds } : null,
      isMaximized: savedIsMaximized,
      lastActiveTab,
      trayUpdateCount,
      hibernated,
      hibernatePending: timerHandle !== null,
      hibernateScheduledAt,
      hibernatedAt,
      hibernateCount,
    };
  }

  function dispose(): void {
    clearPendingTimer();
  }

  return {
    shouldCreateWindowOnStartup,
    scheduleHibernate,
    cancelHibernate,
    markWindowShown,
    captureWindowBounds,
    getSavedBounds,
    setLastActiveTab,
    getLastActiveTab,
    setLastTrayUpdateCount,
    getLastTrayUpdateCount,
    getSnapshot,
    dispose,
  };
}
