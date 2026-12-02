import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  readJsonWithBackupAsync,
  readJsonWithBackupSync,
  writeJsonAtomicAsync,
  writeJsonAtomicSync,
} from '../src/main/safe-json-store.js';

const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-safe-json-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignorieren
    }
  }
});

describe('safe-json-store (atomic writes & .bak recovery)', () => {
  it('schreibt synchron atomar, erstellt .bak bei Ueberschreiben und hinterlaesst keine .tmp-Dateien', () => {
    const dir = makeTempDir();
    const target = path.join(dir, 'config.json');

    writeJsonAtomicSync(target, { schemaVersion: 1, value: 'first' });
    assert.equal(fs.existsSync(target), true);
    assert.equal(fs.existsSync(`${target}.bak`), false);

    writeJsonAtomicSync(target, { schemaVersion: 1, value: 'second' });
    assert.deepEqual(JSON.parse(fs.readFileSync(target, 'utf8')), { schemaVersion: 1, value: 'second' });
    assert.deepEqual(JSON.parse(fs.readFileSync(`${target}.bak`, 'utf8')), { schemaVersion: 1, value: 'first' });

    const remaining = fs.readdirSync(dir);
    assert.equal(
      remaining.some((f) => f.endsWith('.tmp')),
      false
    );
  });

  it('stellt bei korrupter Hauptdatei automatisch aus .bak wieder her (sync)', () => {
    const dir = makeTempDir();
    const target = path.join(dir, 'state.json');

    writeJsonAtomicSync(target, { schemaVersion: 1, version: 'v1' });
    writeJsonAtomicSync(target, { schemaVersion: 1, version: 'v2' });
    // Simuliere abgebrochenen Schreibvorgang / kaputtes JSON
    fs.writeFileSync(target, '{ "schemaVersion": 1, "version": ', 'utf8');

    let recoveredReason = '';
    const res = readJsonWithBackupSync(target, {
      fallback: { schemaVersion: 1, version: 'fallback' },
      onRecover: ({ reason }) => {
        recoveredReason = reason;
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.recoveredFromBackup, true);
    assert.equal(res.data.version, 'v1');
    assert.ok(recoveredReason.length > 0);
  });

  it('faellt auf Fallback zurueck, wenn Hauptdatei und .bak fehlen oder defekt sind', () => {
    const dir = makeTempDir();
    const target = path.join(dir, 'missing.json');
    fs.writeFileSync(target, 'not-json', 'utf8');
    fs.writeFileSync(`${target}.bak`, 'also-not-json', 'utf8');

    const res = readJsonWithBackupSync(target, { fallback: { safe: true } });
    assert.equal(res.ok, false);
    assert.equal(res.usedFallback, true);
    assert.deepEqual(res.data, { safe: true });
  });

  it('schreibt und liest asynchron atomar mit .bak-Recovery', async () => {
    const dir = makeTempDir();
    const target = path.join(dir, 'catalog.json');

    await writeJsonAtomicAsync(target, { schemaVersion: 1, items: [{ id: 'a', name: 'App A' }] });
    await writeJsonAtomicAsync(target, { schemaVersion: 1, items: [{ id: 'b', name: 'App B' }] });

    // Hauptdatei loeschen -> .bak muss einspringen
    fs.unlinkSync(target);
    const res = await readJsonWithBackupAsync(target, { fallback: { items: [] } });
    assert.equal(res.ok, true);
    assert.equal(res.recoveredFromBackup, true);
    assert.equal(res.data.items[0].id, 'a');
  });
});
