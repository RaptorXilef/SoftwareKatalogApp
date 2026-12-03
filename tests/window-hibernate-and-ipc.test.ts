import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createTypedIpcRegistrar } from '../src/main/ipc-typed.ts';
import {
  CORE_IPC_INVOKE_CHANNELS,
  type ElectronAPI,
  type IpcEventMap,
  type IpcInvokeMap,
  isCoreIpcInvokeChannel,
} from '../src/shared/ipc-contract.ts';
import { createProviderCache } from '../src/shared/provider-cache.ts';
import {
  createWindowHibernateController,
  DEFAULT_TRAY_HIBERNATE_GRACE_MS,
  sanitizeWindowBounds,
} from '../src/shared/window-hibernate-logic.ts';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-ts-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (!dir) continue;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignorieren
    }
  }
});

describe('Tray-Hibernate & Window-Lifecycle (window-hibernate-logic.ts)', () => {
  it('erstellt beim Start mit --tray kein BrowserWindow, wenn Tray aktiv ist', () => {
    const ctrl = createWindowHibernateController({ nowFn: () => 10_000 });

    assert.equal(ctrl.shouldCreateWindowOnStartup({ startedInTray: true, isTrayAvailable: true }), false);
    assert.equal(ctrl.getSnapshot().hibernated, true);
    assert.equal(ctrl.getSnapshot().hibernatedAt, 10_000);

    const normalCtrl = createWindowHibernateController();
    assert.equal(normalCtrl.shouldCreateWindowOnStartup({ startedInTray: false, isTrayAvailable: true }), true);
    assert.equal(normalCtrl.shouldCreateWindowOnStartup({ startedInTray: true, isTrayAvailable: false }), true);
  });

  it('fuehrt Teardown nach Kulanzzeit aus und bricht Timer sauber ab, wenn Fenster vorher wieder geoeffnet wird', () => {
    let now = 1_000;
    const timerState: { fn: (() => void) | null } = { fn: null };
    let scheduledMs = 0;
    let clearedCount = 0;
    let hibernateCalls = 0;
    let windowCanHibernate = true;

    const ctrl = createWindowHibernateController({
      graceMs: DEFAULT_TRAY_HIBERNATE_GRACE_MS,
      canHibernate: () => windowCanHibernate,
      onHibernate: () => {
        hibernateCalls++;
      },
      nowFn: () => now,
      setTimerFn: (fn, ms) => {
        timerState.fn = fn;
        scheduledMs = ms;
        return 123;
      },
      clearTimerFn: () => {
        clearedCount++;
        timerState.fn = null;
      },
    });

    // 1. Ins Tray schliessen -> Timer wird mit 45s geplant
    assert.equal(ctrl.scheduleHibernate({ reason: 'close-to-tray' }), true);
    assert.equal(scheduledMs, 45_000);
    assert.equal(ctrl.getSnapshot().hibernatePending, true);

    // 2. Benutzer oeffnet Fenster vor Ablauf der Kulanzzeit -> Timer wird storniert
    ctrl.markWindowShown();
    assert.equal(clearedCount, 1);
    assert.equal(ctrl.getSnapshot().hibernatePending, false);
    assert.equal(hibernateCalls, 0);

    // 3. Erneut ins Tray schliessen und Kulanzzeit ablaufen lassen -> Teardown wird ausgefuehrt
    assert.equal(ctrl.scheduleHibernate({ reason: 'close-to-tray' }), true);
    now += 45_000;
    assert.ok(timerState.fn);
    timerState.fn();
    assert.equal(hibernateCalls, 1);
    assert.equal(ctrl.getSnapshot().hibernated, true);
    assert.equal(ctrl.getSnapshot().hibernateCount, 1);

    // 4. Wenn waehrend der Kulanzzeit ein aktiver Job/Fenster entsteht, verhindert canHibernate() den Teardown
    ctrl.markWindowShown();
    assert.equal(ctrl.scheduleHibernate({ reason: 'close-to-tray' }), true);
    windowCanHibernate = false;
    assert.ok(timerState.fn);
    timerState.fn();
    assert.equal(hibernateCalls, 1);
    assert.equal(ctrl.getSnapshot().hibernated, false);
  });

  it('bewahrt Fenstergeometrie, aktiven Tab und Tray-Update-Zaehler unabhaengig vom BrowserWindow', () => {
    const ctrl = createWindowHibernateController();

    assert.equal(sanitizeWindowBounds({ x: 0, y: 0, width: 100, height: 100 }), null);
    const saved = ctrl.captureWindowBounds({ x: 120.4, y: 80.6, width: 1400, height: 900 }, true);
    assert.deepEqual(saved, { x: 120, y: 81, width: 1400, height: 900 });
    assert.equal(ctrl.getSavedBounds().isMaximized, true);

    ctrl.setLastActiveTab('installed');
    ctrl.setLastActiveTab('invalid-tab-name');
    assert.equal(ctrl.getLastActiveTab(), 'installed');

    assert.equal(ctrl.setLastTrayUpdateCount(7), 7);
    assert.equal(ctrl.getLastTrayUpdateCount(), 7);
    assert.equal(ctrl.setLastTrayUpdateCount(-5), 0);
  });

  it('wiederholt Tray-Hibernate nach voruebergehendem Job-Blocker und meldet strukturierte Events', () => {
    let now = 10_000;
    const timerSlot: { active: { fn: () => void; ms: number } | null } = { active: null };
    let runningJob = true;
    let destroyed = false;
    const events: string[] = [];

    const ctrl = createWindowHibernateController({
      graceMs: 45_000,
      retryMs: 15_000,
      getBlockReason: () => (runningJob ? { reason: 'running-job:archive-scan', retryable: true } : null),
      onArmed: ({ reason, delayMs, retry }) => {
        events.push(`armed:${reason}:${delayMs}:${retry ? 'retry' : 'initial'}`);
      },
      onBlocked: ({ blockReason, retryable }) => {
        events.push(`blocked:${blockReason}:${retryable ? 'retry' : 'stop'}`);
      },
      onCanceled: ({ reason }) => {
        events.push(`canceled:${reason}`);
      },
      onHibernate: ({ reason }) => {
        destroyed = true;
        events.push(`destroyed:${reason}`);
      },
      nowFn: () => now,
      setTimerFn: (fn, ms) => {
        timerSlot.active = { fn, ms };
        return timerSlot.active;
      },
      clearTimerFn: () => {
        timerSlot.active = null;
      },
    });

    // 1. User schliesst ins Tray waehrend noch ein Job laeuft -> blockiert, aber Retry-Timer wird gesetzt
    assert.equal(ctrl.scheduleHibernate({ reason: 'close-to-tray' }), true);
    assert.equal(ctrl.getSnapshot().hibernatePending, true);
    assert.equal(ctrl.getSnapshot().lastBlockReason, 'running-job:archive-scan');
    assert.ok(timerSlot.active);
    assert.equal(timerSlot.active.ms, 15_000);

    // 2. Nach 15s laeuft Job noch -> erneut retryable blockiert
    now += 15_000;
    timerSlot.active.fn();
    assert.equal(destroyed, false);
    assert.ok(timerSlot.active);

    // 3. Job endet bei t+20s -> notifyActivityIdle() plant Rest-Kulanzzeit (25s) ein
    now += 5_000;
    runningJob = false;
    assert.equal(ctrl.notifyActivityIdle(), true);
    assert.ok(timerSlot.active);
    assert.equal(timerSlot.active.ms, 25_000);

    // 4. Nach Ablauf der Rest-Kulanzzeit wird Fenster zerstoert
    now += 25_000;
    timerSlot.active.fn();
    assert.equal(destroyed, true);
    assert.equal(ctrl.getSnapshot().hibernated, true);
    assert.equal(ctrl.getSnapshot().hibernateCount, 1);
    assert.equal(ctrl.getSnapshot().lastBlockReason, null);
    assert.ok(events.includes('blocked:running-job:archive-scan:retry'));
    assert.ok(events.includes('destroyed:close-to-tray'));
  });

  it('close-Handler blockiert das eigene destroy() beim Tray-Hibernate nicht und Re-Open bricht Timer ab', () => {
    let visible = true;
    let isDestroyed = false;
    let isHibernatingDestroy = false;
    let closePreventedCount = 0;
    let timerFn: (() => void) | null = null;
    const cancelReasons: string[] = [];

    const fakeWindow = {
      isVisible: () => visible,
      isDestroyed: () => isDestroyed,
      hide: () => {
        visible = false;
      },
      show: () => {
        visible = true;
      },
      destroy: () => {
        // Selbst wenn ein close-Event ausgeloest wuerde, darf preventDefault nicht greifen
        onClose({
          preventDefault: () => {
            closePreventedCount++;
          },
        });
        isDestroyed = true;
      },
    };

    const ctrl = createWindowHibernateController({
      graceMs: 45_000,
      getBlockReason: () => {
        if (fakeWindow.isDestroyed()) return { reason: 'window-already-destroyed', retryable: false };
        if (fakeWindow.isVisible()) return { reason: 'window-visible', retryable: false };
        return null;
      },
      onCanceled: ({ reason }) => {
        cancelReasons.push(reason);
      },
      onHibernate: () => {
        isHibernatingDestroy = true;
        try {
          fakeWindow.destroy();
        } finally {
          isHibernatingDestroy = false;
        }
      },
      setTimerFn: (fn) => {
        timerFn = fn;
        return 1;
      },
      clearTimerFn: () => {
        timerFn = null;
      },
    });

    const onClose = (event: { preventDefault: () => void }): void => {
      if (isHibernatingDestroy) return;
      event.preventDefault();
      fakeWindow.hide();
      ctrl.scheduleHibernate({ reason: 'close-to-tray' });
    };

    // Erster Close -> ins Tray verstecken, Timer startet
    onClose({
      preventDefault: () => {
        closePreventedCount++;
      },
    });
    assert.equal(closePreventedCount, 1);
    assert.equal(visible, false);
    assert.ok(timerFn);

    // Re-Open vor Ablauf -> Timer sauber abgebrochen
    fakeWindow.show();
    ctrl.markWindowShown('window-show');
    assert.equal(timerFn, null);
    assert.deepEqual(cancelReasons, ['window-show']);

    // Zweiter Close + Timer-Ablauf -> destroy() laeuft ohne preventDefault-Blockade durch
    onClose({
      preventDefault: () => {
        closePreventedCount++;
      },
    });
    assert.equal(closePreventedCount, 2);
    assert.ok(timerFn);
    (timerFn as () => void)();
    assert.equal(isDestroyed, true);
    assert.equal(closePreventedCount, 2);
    assert.equal(ctrl.getSnapshot().hibernated, true);
  });
});

describe('Typsicherer IPC-Vertrag (ipc-contract.ts & ipc-typed.ts)', () => {
  it('validiert Kern-Channels und erzwingt Admin-Zugriffspruefung ueber createTypedIpcRegistrar', async () => {
    assert.ok(CORE_IPC_INVOKE_CHANNELS.length >= 25);
    assert.equal(isCoreIpcInvokeChannel('scan-installed-software'), true);
    assert.equal(isCoreIpcInvokeChannel('export-diagnostic-bundle'), true);
    assert.equal(isCoreIpcInvokeChannel('non-existent-channel'), false);

    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
    let allowAccess = true;

    const fakeIpcMain = {
      removeHandler(channel: string) {
        handlers.delete(channel);
      },
      handle(channel: string, fn: (event: unknown, ...args: unknown[]) => Promise<unknown>) {
        handlers.set(channel, fn);
      },
    };

    const handleIpc = createTypedIpcRegistrar(fakeIpcMain as never, {
      checkAccess: () =>
        allowAccess ? { allowed: true } : { allowed: false, code: 'AUTH_REQUIRED', error: 'Admin login required' },
      getDefaultAuthError: () => 'Default auth error',
    });

    handleIpc('tray-sync-update-count', (_e, count) => ({
      success: true,
      updateCount: count,
    }));

    const registered = handlers.get('tray-sync-update-count');
    assert.ok(registered);

    const okRes = (await registered({}, 5)) as IpcInvokeMap['tray-sync-update-count']['return'];
    assert.equal(okRes.success, true);
    assert.equal(okRes.updateCount, 5);

    allowAccess = false;
    const deniedRes = (await registered({}, 5)) as IpcInvokeMap['tray-sync-update-count']['return'];
    assert.equal(deniedRes.success, false);
    assert.equal(deniedRes.authRequired, true);
    assert.equal(deniedRes.code, 'AUTH_REQUIRED');

    // Compile-time Vertragspruefung (wird durch tsc -p tsconfig.json geprueft)
    const _eventCheck: keyof IpcEventMap = 'background-status-updated';
    const _apiMethodCheck: keyof ElectronAPI = 'exportDiagnosticBundle';
    assert.equal(_eventCheck, 'background-status-updated');
    assert.equal(_apiMethodCheck, 'exportDiagnosticBundle');
  });
});

describe('Speicher-Hygiene (maxEntries Cache-Begrenzung)', () => {
  it('begrenzt createProviderCache sauber auf maxEntries und verdraengt die aeltesten Eintraege', () => {
    const dir = makeTempDir();
    let clock = 1000;
    const cache = createProviderCache({
      filePath: path.join(dir, 'provider-cache.json'),
      maxEntries: 50,
      now: () => ++clock,
    });

    for (let i = 0; i < 65; i++) {
      cache.set(`pkg:${i}`, { version: `1.0.${i}` });
    }

    const stats = cache.getStats();
    assert.equal(stats.totalEntries, 50);
    assert.equal(cache.get('pkg:0'), null);
    assert.ok(cache.get('pkg:64'));
  });
});
