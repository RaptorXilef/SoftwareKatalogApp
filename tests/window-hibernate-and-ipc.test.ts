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
