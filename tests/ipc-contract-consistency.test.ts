import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  broadcastIpcEvent,
  createTypedIpcListenerRegistrar,
  type IpcEventWindowLike,
  sendIpcEvent,
} from '../src/main/ipc-typed.ts';
import { PROTECTED_ADMIN_IPC_CHANNELS } from '../src/shared/auth-logic.ts';
import {
  ALL_IPC_EVENT_CHANNELS,
  ALL_IPC_INVOKE_CHANNELS,
  ALL_IPC_SEND_CHANNELS,
  isKnownIpcEventChannel,
  isKnownIpcInvokeChannel,
  isKnownIpcSendChannel,
} from '../src/shared/ipc-contract.ts';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, out);
    } else {
      out.push(fullPath);
    }
  }
  return out;
}

function extractMatches(source: string, pattern: RegExp): string[] {
  const results: string[] = [];
  for (const match of source.matchAll(pattern)) {
    const channel = match[1];
    if (channel) results.push(channel);
  }
  return results;
}

describe('IPC-Vertrag Konsistenz (Main <-> Preload <-> ipc-contract.ts)', () => {
  it('hat 100 % Paritaet aller Invoke-Channels zwischen Main, Preload und IpcInvokeMap', () => {
    const mainSource = fs.readFileSync(path.join(ROOT_DIR, 'src/main/index.ts'), 'utf-8');
    const preloadSource = fs.readFileSync(path.join(ROOT_DIR, 'src/preload/index.ts'), 'utf-8');

    const mainChannels = extractMatches(mainSource, /\bhandleIpc\(\s*'([^']+)'/g);
    const preloadChannels = extractMatches(preloadSource, /\binvoke\(\s*'([^']+)'/g);

    const mainSet = new Set(mainChannels);
    const preloadSet = new Set(preloadChannels);
    const contractSet = new Set<string>(ALL_IPC_INVOKE_CHANNELS);

    // Keine Duplikate innerhalb derselben Registrierungsquelle
    assert.equal(mainChannels.length, mainSet.size, 'Doppelte handleIpc()-Registrierung in src/main/index.ts');
    assert.equal(preloadChannels.length, preloadSet.size, 'Doppelte invoke()-Bindung in src/preload/index.ts');

    const missingInMain = [...preloadSet].filter((ch) => !mainSet.has(ch));
    const missingInPreload = [...mainSet].filter((ch) => !preloadSet.has(ch));
    const missingInContract = [...new Set([...mainSet, ...preloadSet])].filter((ch) => !contractSet.has(ch));
    const unusedInContract = [...contractSet].filter((ch) => !mainSet.has(ch) || !preloadSet.has(ch));

    assert.deepEqual(missingInMain, [], 'Preload-Channels ohne Main-Handler');
    assert.deepEqual(missingInPreload, [], 'Main-Handler ohne Preload-Methode');
    assert.deepEqual(missingInContract, [], 'Channels fehlen in ALL_IPC_INVOKE_CHANNELS');
    assert.deepEqual(unusedInContract, [], 'Verwaiste Channels in ALL_IPC_INVOKE_CHANNELS');
    assert.equal(ALL_IPC_INVOKE_CHANNELS.length, 160);

    // Keine rohen ipcMain.handle()-Aufrufe ausserhalb von src/main/ipc-typed.ts
    const mainFiles = walkFiles(path.join(ROOT_DIR, 'src/main')).filter(
      (file) => (file.endsWith('.js') || file.endsWith('.ts')) && !file.endsWith('ipc-typed.ts')
    );
    for (const file of mainFiles) {
      const content = fs.readFileSync(file, 'utf-8');
      assert.equal(
        /\bipcMain\.handle\s*\(/.test(content),
        false,
        `Roher ipcMain.handle()-Aufruf in ${path.relative(ROOT_DIR, file)}`
      );
    }

    assert.equal(isKnownIpcInvokeChannel('load-catalog'), true);
    assert.equal(isKnownIpcInvokeChannel('unknown-channel'), false);
  });

  it('hat 100 % Paritaet aller Fire-and-Forget Send-Channels zwischen Main, Preload und IpcSendMap', () => {
    const mainSource = fs.readFileSync(path.join(ROOT_DIR, 'src/main/index.ts'), 'utf-8');
    const preloadSource = fs.readFileSync(path.join(ROOT_DIR, 'src/preload/index.ts'), 'utf-8');

    const mainSend = new Set(extractMatches(mainSource, /\bonIpc\(\s*'([^']+)'/g));
    const preloadSend = new Set(extractMatches(preloadSource, /\bsend\(\s*'([^']+)'/g));
    const contractSend = new Set<string>(ALL_IPC_SEND_CHANNELS);

    assert.deepEqual([...mainSend].sort(), [...contractSend].sort());
    assert.deepEqual([...preloadSend].sort(), [...contractSend].sort());
    assert.equal(isKnownIpcSendChannel('open-url'), true);
    assert.equal(isKnownIpcSendChannel('unknown-send'), false);
  });

  it('hat 100 % Paritaet aller Push-Event-Channels zwischen Main, Preload und IpcEventMap', () => {
    const preloadSource = fs.readFileSync(path.join(ROOT_DIR, 'src/preload/index.ts'), 'utf-8');
    const preloadEvents = new Set(extractMatches(preloadSource, /\bonEvent\(\s*'([^']+)'/g));

    const mainFiles = walkFiles(path.join(ROOT_DIR, 'src/main')).filter(
      (file) => (file.endsWith('.js') || file.endsWith('.ts')) && !file.endsWith('ipc-typed.ts')
    );
    const mainEvents = new Set<string>();
    for (const file of mainFiles) {
      const content = fs.readFileSync(file, 'utf-8');
      // Alle Main-Push-Events muessen ueber sendIpcEvent/broadcastIpcEvent laufen
      assert.equal(
        /\.webContents\.send\s*\(/.test(content),
        false,
        `Untypisierter webContents.send()-Aufruf in ${path.relative(ROOT_DIR, file)}`
      );
      for (const ch of extractMatches(content, /\b(?:sendIpcEvent|broadcastIpcEvent)\(\s*[^,]+,\s*'([^']+)'/g)) {
        mainEvents.add(ch);
      }
    }

    const contractEvents = new Set<string>(ALL_IPC_EVENT_CHANNELS);
    assert.deepEqual([...mainEvents].sort(), [...contractEvents].sort());
    assert.deepEqual([...preloadEvents].sort(), [...contractEvents].sort());
    assert.equal(isKnownIpcEventChannel('jobs-updated'), true);
    assert.equal(isKnownIpcEventChannel('dev-console-event'), true);
    assert.equal(isKnownIpcEventChannel('unknown-event'), false);
  });

  it('prueft, dass alle geschuetzten Admin-IPC-Channels im zentralen Vertrag existieren', () => {
    const unknownProtected = [...PROTECTED_ADMIN_IPC_CHANNELS].filter((ch) => !isKnownIpcInvokeChannel(ch));
    assert.deepEqual(unknownProtected, []);
  });

  it('stellt sicher, dass src/shared/ zu 100 % aus .ts-Dateien besteht und Renderer-Shared-Module frei von node:*-Imports sind', () => {
    const sharedDir = path.join(ROOT_DIR, 'src/shared');
    const sharedFiles = fs.readdirSync(sharedDir);
    const remainingJs = sharedFiles.filter((file) => file.endsWith('.js'));
    const tsFiles = sharedFiles.filter((file) => file.endsWith('.ts'));

    assert.deepEqual(remainingJs, [], 'Es duerfen keine .js-Dateien in src/shared/ verbleiben');
    assert.ok(tsFiles.length >= 52);

    // Einzige dokumentierte Node-seitige Shared-Module (nur Main/Tests, niemals im Renderer)
    const allowedNodeOnlyShared = new Set(['auth-logic.ts', 'icon-cache-store.ts', 'provider-cache.ts']);
    const rendererFiles = walkFiles(path.join(ROOT_DIR, 'src/renderer')).filter(
      (file) => file.endsWith('.js') || file.endsWith('.ts')
    );

    for (const file of tsFiles) {
      const content = fs.readFileSync(path.join(sharedDir, file), 'utf-8');
      const hasNodeImport = /\bfrom\s+['"]node:/.test(content);
      if (!allowedNodeOnlyShared.has(file)) {
        assert.equal(hasNodeImport, false, `Unerwarteter node:*-Import in src/shared/${file}`);
      }
    }

    for (const rendererFile of rendererFiles) {
      const content = fs.readFileSync(rendererFile, 'utf-8');
      for (const nodeOnly of allowedNodeOnlyShared) {
        assert.equal(
          content.includes(nodeOnly),
          false,
          `Renderer-Datei ${path.relative(ROOT_DIR, rendererFile)} darf Node-Modul ${nodeOnly} nicht importieren`
        );
      }
    }
  });

  it('sendet und empfaengt typsichere Events ueber ipc-typed.ts Helfer', () => {
    const listeners = new Map<string, (event: unknown, ...args: unknown[]) => void>();
    const onIpc = createTypedIpcListenerRegistrar({
      on(channel: string, fn: (event: unknown, ...args: unknown[]) => void) {
        listeners.set(channel, fn);
      },
    } as never);

    let capturedTab = '';
    onIpc('ui-active-tab-changed', (_event, tab) => {
      capturedTab = tab;
    });
    listeners.get('ui-active-tab-changed')?.({}, 'archive');
    assert.equal(capturedTab, 'archive');

    const received: Array<{ channel: string; payload: unknown }> = [];
    const activeWin: IpcEventWindowLike = {
      isDestroyed: () => false,
      webContents: {
        send: (channel, payload) => {
          received.push({ channel, payload });
        },
      },
    };
    const destroyedWin: IpcEventWindowLike = {
      isDestroyed: () => true,
      webContents: {
        send: () => {
          throw new Error('Must not send to destroyed window');
        },
      },
    };

    assert.equal(sendIpcEvent(destroyedWin, 'navigate-tab', 'updates'), false);
    assert.equal(sendIpcEvent(activeWin, 'navigate-tab', 'updates'), true);
    assert.equal(broadcastIpcEvent([destroyedWin, activeWin], 'open-settings', 'general'), 1);
    assert.deepEqual(received, [
      { channel: 'navigate-tab', payload: 'updates' },
      { channel: 'open-settings', payload: 'general' },
    ]);
  });
});
