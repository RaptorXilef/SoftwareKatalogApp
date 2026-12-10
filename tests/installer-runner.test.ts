import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import {
  type WatchableChildProcess,
  type WatchableStream,
  waitForChildProcessExit,
} from '../src/main/process-exit-watcher.ts';
import { createUpdateQueueExecutor } from '../src/main/update-queue-executor.ts';
import {
  evaluateInstallerWatchState,
  INSTALLER_WATCH_LONG_STALLED_MS,
  INSTALLER_WATCH_STALLED_MS,
  isTransientInstallerChildProcess,
  raceWithForceRelease,
  shouldKillProcessOnCancel,
} from '../src/shared/installer-watch-logic.ts';
import { createUpdateQueueManager } from '../src/shared/update-queue-core.ts';

class FakeStream extends EventEmitter implements WatchableStream {
  destroyed = false;

  destroy(): this {
    this.destroyed = true;
    return this;
  }
}

class FakeChildProcess extends EventEmitter implements WatchableChildProcess {
  pid = 4242;
  killed = false;
  stdout: FakeStream | null;
  stderr: FakeStream | null;

  constructor({ withPipes = true }: { withPipes?: boolean } = {}) {
    super();
    this.stdout = withPipes ? new FakeStream() : null;
    this.stderr = withPipes ? new FakeStream() : null;
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

describe('process-exit-watcher: Vererbter-Child-Handle-Regressionstest (HWiNFO / Inno Setup)', () => {
  it('loest nach exit-Event innerhalb der Drain-Frist auf, auch wenn ein Kindprozess (HWiNFO64.exe) stdout/stderr-Pipes ewig offen haelt', async () => {
    const child = new FakeChildProcess({ withPipes: true });
    const startedAt = Date.now();

    const waitPromise = waitForChildProcessExit(child, {
      drainMs: 40,
    });

    child.stdout?.emit('data', Buffer.from('PID:5555\nEXIT:0\n', 'utf8'));
    // Simuliert Inno Setup + gestartetes HWiNFO64.exe: 'exit' feuert, aber 'close' feuert NIEMALS!
    child.emit('exit', 0, null);

    const result = await waitPromise;
    const elapsedMs = Date.now() - startedAt;

    assert.equal(result.code, 0);
    assert.equal(result.aborted, false);
    assert.equal(result.timedOut, false);
    assert.equal(result.releasedManually, false);
    assert.equal(result.stdout, 'PID:5555\nEXIT:0\n');
    assert.equal(child.stdout?.destroyed, true);
    assert.equal(child.stderr?.destroyed, true);
    assert.ok(elapsedMs < 500, `Erwartete schnelle Aufloesung ohne endloses close-Warten, dauerte ${elapsedMs}ms`);
  });

  it('loest bei normalem close-Event sofort ohne Drain-Verzoegerung auf', async () => {
    const child = new FakeChildProcess({ withPipes: true });
    const startedAt = Date.now();

    const waitPromise = waitForChildProcessExit(child, {
      drainMs: 500,
    });

    child.stdout?.emit('data', 'OK');
    child.emit('exit', 0, null);
    child.emit('close', 0, null);

    const result = await waitPromise;
    const elapsedMs = Date.now() - startedAt;

    assert.equal(result.code, 0);
    assert.equal(result.stdout, 'OK');
    assert.ok(elapsedMs < 200, `close-Event sollte sofort aufloesen, dauerte ${elapsedMs}ms`);
  });

  it('beendet das Warten bei releaseSignal (Setup fertig? Pruefen) sofort ohne Kill der Ziel-App', async () => {
    const child = new FakeChildProcess({ withPipes: true });
    const releaseController = new AbortController();
    let abortKillCalled = false;
    let detachCalled = false;

    const waitPromise = waitForChildProcessExit(child, {
      releaseSignal: releaseController.signal,
      onAbortKill: () => {
        abortKillCalled = true;
      },
      onReleaseDetach: () => {
        detachCalled = true;
      },
    });

    setTimeout(() => releaseController.abort(), 15);
    const result = await waitPromise;

    assert.equal(result.releasedManually, true);
    assert.equal(result.aborted, false);
    assert.equal(result.code, 0);
    assert.equal(abortKillCalled, false);
    assert.equal(detachCalled, true);
    assert.equal(child.stdout?.destroyed, true);
    assert.equal(child.stderr?.destroyed, true);
  });

  it('loest bei AbortSignal sofort auf und ruft onAbortKill auf', async () => {
    const child = new FakeChildProcess({ withPipes: true });
    const cancelController = new AbortController();
    let abortKillCalled = false;

    const waitPromise = waitForChildProcessExit(child, {
      signal: cancelController.signal,
      onAbortKill: () => {
        abortKillCalled = true;
      },
    });

    setTimeout(() => cancelController.abort(), 15);
    const result = await waitPromise;

    assert.equal(result.aborted, true);
    assert.equal(result.releasedManually, false);
    assert.equal(result.code, -1);
    assert.equal(abortKillCalled, true);
  });
});

describe('installer-watch-logic: Watchdog, Ziel-App-Schutz & Force-Release', () => {
  it('unterscheidet transiente Installer-Helfer (.tmp, msiexec) zuverlaessig von Ziel-Apps wie HWiNFO64.exe', () => {
    assert.equal(isTransientInstallerChildProcess('hwi_820.tmp'), true);
    assert.equal(
      isTransientInstallerChildProcess('is-7A3B2.tmp', 'C:\\Users\\Max\\AppData\\Local\\Temp\\is-7A3B2.tmp'),
      true
    );
    assert.equal(isTransientInstallerChildProcess('msiexec.exe'), true);
    assert.equal(
      isTransientInstallerChildProcess('setup.exe', 'C:\\Users\\Max\\AppData\\Local\\Temp\\is-91KLM.tmp\\setup.exe'),
      true
    );

    // Zielprogramme duerfen niemals als transiente Installer gewertet oder beim Abbruch gekillt werden
    assert.equal(isTransientInstallerChildProcess('HWiNFO64.exe', 'C:\\Program Files\\HWiNFO64\\HWiNFO64.exe'), false);
    assert.equal(isTransientInstallerChildProcess('HWiNFO32.exe'), false);
    assert.equal(isTransientInstallerChildProcess('chrome.exe'), false);
    assert.equal(isTransientInstallerChildProcess('msedge.exe'), false);

    assert.equal(
      shouldKillProcessOnCancel({
        pid: 1001,
        trackedInstallerPid: 1001,
        imageName: 'sk_install_hwi_820.exe',
      }),
      true
    );
    assert.equal(
      shouldKillProcessOnCancel({
        pid: 2002,
        trackedInstallerPid: 1001,
        imageName: 'HWiNFO64.exe',
        executablePath: 'C:\\Program Files\\HWiNFO64\\HWiNFO64.exe',
      }),
      false
    );
  });

  it('eskaliert den Watchdog-Status nicht-destruktiv ueber 90 s und 180 s', () => {
    const start = 1_000_000;

    const inactive = evaluateInstallerWatchState({
      waitingForInstaller: false,
      startedAt: start,
      now: start + 200_000,
    });
    assert.equal(inactive.waitingForInstaller, false);
    assert.equal(inactive.canVerifyManually, false);
    assert.equal(inactive.stalledHint, false);

    const early = evaluateInstallerWatchState({ waitingForInstaller: true, startedAt: start, now: start + 30_000 });
    assert.equal(early.waitingForInstaller, true);
    assert.equal(early.canVerifyManually, true);
    assert.equal(early.stalledHint, false);
    assert.equal(early.stalledLevel, 'none');

    const gentle = evaluateInstallerWatchState({
      waitingForInstaller: true,
      startedAt: start,
      now: start + INSTALLER_WATCH_STALLED_MS,
    });
    assert.equal(gentle.stalledHint, true);
    assert.equal(gentle.stalledLevel, 'gentle');

    const strong = evaluateInstallerWatchState({
      waitingForInstaller: true,
      startedAt: start,
      now: start + INSTALLER_WATCH_LONG_STALLED_MS,
    });
    assert.equal(strong.stalledHint, true);
    assert.equal(strong.stalledLevel, 'strong');
  });

  it('garantiert ueber raceWithForceRelease eine schnelle Freigabe bei blockierendem Worker', async () => {
    let timedOut = false;
    const neverResolving = new Promise<string>(() => {
      // Simuliert eingefrorenen Worker
    });

    const res = await raceWithForceRelease(neverResolving, {
      timeoutMs: 30,
      onTimeout: () => {
        timedOut = true;
      },
      fallbackValue: 'released',
    });

    assert.equal(res.forcedRelease, true);
    assert.equal(res.value, 'released');
    assert.equal(timedOut, true);
  });
});

describe('update-queue + executor: HWiNFO Force-Release Abbruch & Setup-fertig-Verifikation', () => {
  it('loest einen nicht reagierenden Installer beim Abbrechen per Force-Release auf und gibt die Queue fuer das naechste Paket frei', async () => {
    const started: string[] = [];

    const manager = createUpdateQueueManager({
      forceCancelReleaseMs: 50,
      executor: async (entry) => {
        started.push(entry.itemId);
        if (entry.itemId === 'hwinfo') {
          // Simuliert komplett haengenden Installer/Worker, der nicht einmal auf signal.abort reagiert
          return new Promise(() => {
            // Niemals aufloesen
          });
        }
        return { success: true };
      },
    });

    const enq = manager.enqueueUpdates([
      { id: 'hwinfo', name: 'HWiNFO', installedVersion: '8.16', toVersion: '8.20' },
      { id: '7zip', name: '7-Zip', installedVersion: '24.08', toVersion: '24.09' },
    ]);
    assert.equal(enq.added, 2);

    const hwinfoQueueId = enq.state.queue[0]?.queueId || '';
    const cancelRes = manager.cancelQueueItem(hwinfoQueueId);
    assert.equal(cancelRes.success, true);

    const finalState = await manager.waitUntilIdle();
    assert.deepEqual(started, ['hwinfo', '7zip']);
    assert.equal(finalState.queue.length, 0);
    assert.equal(finalState.isRunning, false);
    assert.equal(finalState.canceledCount, 1);
    assert.equal(finalState.completedCount, 1);
    assert.equal(finalState.history[0]?.status, 'canceled');
    assert.equal(finalState.history[1]?.status, 'done');
  });

  it('beendet das Warten per confirmActiveInstallerFinished, verifiziert die neue lokale Version und setzt die Queue fort', async () => {
    const observedSnapshots: Array<{
      waitingForInstaller?: boolean;
      canVerifyManually?: boolean;
      stalledHint?: boolean;
      detail?: string;
    }> = [];
    const verifiedItems: string[] = [];

    const executor = createUpdateQueueExecutor({
      getConfig: () => ({ versionCompareDepth: 3 }),
      loadCatalogWithLiveStatus: () => [
        {
          id: 'hwinfo',
          name: 'HWiNFO',
          isInstalled: true,
          lastFiles: ['C:\\Archive\\HWiNFO\\hwi_820.exe'],
          webVersion: '8.20',
          installMode: 'interactive',
        },
        {
          id: '7zip',
          name: '7-Zip',
          isInstalled: true,
          lastFiles: ['C:\\Archive\\7-Zip\\7z2409-x64.exe'],
          webVersion: '24.09',
          installMode: 'interactive',
        },
      ],
      evaluatePackageAccess: () => ({
        allowed: true,
        visible: true,
        silentOnly: false,
        executionMode: 'allow-interactive',
        adwareConflict: false,
        blockedByAdwareConflict: false,
        matchedEntry: null,
        ruleSetKey: null,
        listType: 'none',
        reason: 'allowed',
        error: '',
      }),
      getProvider: () => null,
      downloadWebUpdate: async () => ({ success: true }),
      uninstallSoftware: async () => ({ success: true }),
      isAdminSessionActive: () => false,
      executeAndVerifyInstaller: async ({ itemId, confirmFinishedSignal, onProgress }) => {
        if (itemId === 'hwinfo') {
          onProgress?.(null, 'Installer läuft - bitte Setup-Assistent abschließen...', {
            waitingForInstaller: true,
            canVerifyManually: true,
            stalledHint: true,
            installerWaitingSince: Date.now() - 95_000,
          });
          await new Promise<void>((resolve) => {
            if (confirmFinishedSignal?.aborted) {
              resolve();
              return;
            }
            confirmFinishedSignal?.addEventListener('abort', () => resolve(), { once: true });
          });
          verifiedItems.push('hwinfo:8.20');
          return {
            success: true,
            verified: true,
            manualVerify: true,
            newVersion: '8.20',
            detail: 'Update bestätigt: v8.20',
          };
        }
        verifiedItems.push(`${itemId || 'unknown'}:24.09`);
        return { success: true, verified: true, newVersion: '24.09' };
      },
    });

    const manager = createUpdateQueueManager({
      executor,
      onUpdate: (snap) => {
        const active = snap.queue[0];
        if (active?.itemId === 'hwinfo') {
          observedSnapshots.push({
            waitingForInstaller: active.waitingForInstaller,
            canVerifyManually: active.canVerifyManually,
            stalledHint: active.stalledHint,
            detail: active.detail,
          });
        }
      },
    });

    const enq = manager.enqueueUpdates([
      { id: 'hwinfo', name: 'HWiNFO', inArchive: true, isInstalled: true, installedVersion: '8.16', toVersion: '8.20' },
      { id: '7zip', name: '7-Zip', inArchive: true, isInstalled: true, installedVersion: '24.08', toVersion: '24.09' },
    ]);
    assert.equal(enq.added, 2);

    await new Promise((r) => setTimeout(r, 25));
    const midState = manager.getQueueState();
    assert.equal(midState.queue[0]?.itemId, 'hwinfo');
    assert.equal(midState.queue[0]?.waitingForInstaller, true);
    assert.equal(midState.queue[0]?.canVerifyManually, true);
    assert.equal(midState.queue[0]?.stalledHint, true);

    const confirmRes = manager.confirmActiveInstallerFinished(midState.queue[0]?.queueId);
    assert.equal(confirmRes.success, true);

    const finalState = await manager.waitUntilIdle();
    assert.deepEqual(verifiedItems, ['hwinfo:8.20', '7zip:24.09']);
    assert.equal(finalState.completedCount, 2);
    assert.equal(finalState.failedCount, 0);
    assert.equal(finalState.canceledCount, 0);
    assert.equal(finalState.queue.length, 0);
    assert.equal(finalState.history[0]?.status, 'done');
    assert.equal(finalState.history[0]?.detail, 'Update bestätigt: v8.20');
    assert.equal(finalState.history[0]?.waitingForInstaller, false);
    assert.ok(observedSnapshots.some((s) => s.waitingForInstaller && s.canVerifyManually && s.stalledHint));
  });
});
