/**
 * Reine, testbare Tray-Hibernate- & Window-Lifecycle-Steuerung fuer Electron.
 * - Bei Start mit `--tray` wird kein verstecktes Chromium-BrowserWindow erstellt.
 * - Beim Schliessen/Minimieren ins Tray wird das Fenster nach einer Kulanzzeit (Standard: 45s)
 *   kontrolliert zerstoert, um RAM/CPU im Dauerbetrieb freizugeben.
 * - Geometrie, letzter aktiver Tab und Tray-Update-Zaehler bleiben im Main-Prozess erhalten.
 */

export const DEFAULT_TRAY_HIBERNATE_GRACE_MS = 45_000;
const DEFAULT_TRAY_HIBERNATE_RETRY_MS = 15_000;
const MIN_POST_IDLE_GRACE_MS = 5_000;

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface HibernateBlockDecision {
  reason: string;
  retryable?: boolean;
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
  lastBlockReason: string | null;
}

export interface WindowHibernateControllerOptions {
  graceMs?: number;
  retryMs?: number;
  getGraceMs?: () => number;
  canHibernate?: () => boolean;
  getBlockReason?: () => HibernateBlockDecision | null;
  onArmed?: (info: { reason: string; delayMs: number; retry: boolean }) => void;
  onCanceled?: (info: { reason: string }) => void;
  onBlocked?: (info: { reason: string; blockReason: string; retryable: boolean; retryInMs: number | null }) => void;
  onHibernate?: (info: { reason: string; hibernatedAt: number }) => void;
  nowFn?: () => number;
  setTimerFn?: (fn: () => void, ms: number) => unknown;
  clearTimerFn?: (handle: unknown) => void;
}

export interface WindowHibernateController {
  shouldCreateWindowOnStartup: (opts: { startedInTray: boolean; isTrayAvailable: boolean }) => boolean;
  scheduleHibernate: (opts?: { reason?: string }) => boolean;
  notifyActivityIdle: () => boolean;
  cancelHibernate: (reason?: string) => boolean;
  markWindowShown: (reason?: string) => void;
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
  retryMs = DEFAULT_TRAY_HIBERNATE_RETRY_MS,
  getGraceMs,
  canHibernate = () => true,
  getBlockReason,
  onArmed = () => {},
  onCanceled = () => {},
  onBlocked = () => {},
  onHibernate = () => {},
  nowFn = () => Date.now(),
  setTimerFn = (fn, ms) => setTimeout(fn, ms),
  clearTimerFn = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}: WindowHibernateControllerOptions = {}): WindowHibernateController {
  const defaultGraceMs = Math.max(100, Math.trunc(Number(graceMs) || DEFAULT_TRAY_HIBERNATE_GRACE_MS));
  const safeRetryMs = Math.max(100, Math.trunc(Number(retryMs) || DEFAULT_TRAY_HIBERNATE_RETRY_MS));

  let savedBounds: WindowBounds | null = null;
  let savedIsMaximized = false;
  let lastActiveTab: string | null = null;
  let trayUpdateCount = 0;
  let hibernated = false;
  let hibernateScheduledAt: number | null = null;
  let hibernatedAt: number | null = null;
  let hibernateCount = 0;
  let timerHandle: unknown = null;
  let pendingReason: string | null = null;
  let hiddenSinceAt: number | null = null;
  let lastBlockReason: string | null = null;

  function resolveGraceMs(): number {
    if (typeof getGraceMs === 'function') {
      const candidate = Number(getGraceMs());
      if (Number.isFinite(candidate) && candidate >= 100) {
        return Math.trunc(candidate);
      }
    }
    return defaultGraceMs;
  }

  function evaluateBlock(): HibernateBlockDecision | null {
    if (typeof getBlockReason === 'function') {
      return getBlockReason() ?? null;
    }
    return canHibernate() ? null : { reason: 'guard-blocked', retryable: false };
  }

  function clearPendingTimer(): boolean {
    if (timerHandle === null) return false;
    clearTimerFn(timerHandle);
    timerHandle = null;
    hibernateScheduledAt = null;
    return true;
  }

  function armTimer(reason: string, delayMs: number, retry: boolean): void {
    const safeDelay = Math.max(100, Math.trunc(delayMs));
    hibernateScheduledAt = nowFn();
    timerHandle = setTimerFn(() => {
      timerHandle = null;
      hibernateScheduledAt = null;
      const block = evaluateBlock();
      if (block) {
        lastBlockReason = block.reason;
        const retryable = Boolean(block.retryable);
        const nextRetryMs = retryable ? Math.min(safeRetryMs, resolveGraceMs()) : null;
        onBlocked({
          reason,
          blockReason: block.reason,
          retryable,
          retryInMs: nextRetryMs,
        });
        if (retryable && nextRetryMs !== null) {
          armTimer(reason, nextRetryMs, true);
        } else {
          pendingReason = null;
          hiddenSinceAt = null;
        }
        return;
      }

      const ts = nowFn();
      hibernated = true;
      hibernatedAt = ts;
      hibernateCount += 1;
      pendingReason = null;
      hiddenSinceAt = null;
      lastBlockReason = null;
      onHibernate({ reason, hibernatedAt: ts });
    }, safeDelay);
    onArmed({ reason, delayMs: safeDelay, retry });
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
    const block = evaluateBlock();
    if (block) {
      lastBlockReason = block.reason;
      const retryable = Boolean(block.retryable);
      const nextRetryMs = retryable ? Math.min(safeRetryMs, resolveGraceMs()) : null;
      onBlocked({
        reason,
        blockReason: block.reason,
        retryable,
        retryInMs: nextRetryMs,
      });
      if (retryable && nextRetryMs !== null) {
        pendingReason = reason;
        if (hiddenSinceAt === null) hiddenSinceAt = nowFn();
        armTimer(reason, nextRetryMs, true);
        return true;
      }
      pendingReason = null;
      hiddenSinceAt = null;
      return false;
    }

    lastBlockReason = null;
    pendingReason = reason;
    if (hiddenSinceAt === null) hiddenSinceAt = nowFn();
    armTimer(reason, resolveGraceMs(), false);
    return true;
  }

  function notifyActivityIdle(): boolean {
    if (hibernated || pendingReason === null || lastBlockReason === null) {
      return false;
    }
    const block = evaluateBlock();
    if (block) {
      lastBlockReason = block.reason;
      return false;
    }
    const reason = pendingReason;
    clearPendingTimer();
    lastBlockReason = null;
    const effectiveGrace = resolveGraceMs();
    const elapsed = hiddenSinceAt !== null ? Math.max(0, nowFn() - hiddenSinceAt) : 0;
    const minRemaining = Math.min(effectiveGrace, MIN_POST_IDLE_GRACE_MS);
    const remaining = Math.max(minRemaining, effectiveGrace - elapsed);
    armTimer(reason, remaining, false);
    return true;
  }

  function cancelHibernate(reason = 'manual'): boolean {
    const hadTimer = clearPendingTimer();
    const hadPending = pendingReason !== null;
    pendingReason = null;
    hiddenSinceAt = null;
    if (hadTimer || hadPending) {
      onCanceled({ reason });
      return true;
    }
    return false;
  }

  function markWindowShown(reason = 'window-shown'): void {
    cancelHibernate(reason);
    hibernated = false;
    lastBlockReason = null;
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
      lastBlockReason,
    };
  }

  function dispose(): void {
    clearPendingTimer();
    pendingReason = null;
    hiddenSinceAt = null;
  }

  return {
    shouldCreateWindowOnStartup,
    scheduleHibernate,
    notifyActivityIdle,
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
