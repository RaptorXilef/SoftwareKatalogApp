import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  anonymizeDiagnosticObject,
  anonymizeDiagnosticText,
  buildDiagnosticBundlePayload,
  createRotatingLogger,
} from '../src/main/logger-core.ts';

const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-logger-'));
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

describe('logger-core & diagnostics', () => {
  it('anonymisiert Benutzernamen, UNC-Hosts, Bearer-Tokens und sensible Schluessel', () => {
    const text =
      'Fehler bei C:\\Users\\Felix\\Downloads\\setup.exe und \\\\NAS-OFFICE\\Software\\app.exe (Bearer abc.def.ghi, token=secret123)';
    const cleaned = anonymizeDiagnosticText(text);
    assert.equal(cleaned.includes('Felix'), false);
    assert.equal(cleaned.includes('NAS-OFFICE'), false);
    assert.equal(cleaned.includes('abc.def.ghi'), false);
    assert.equal(cleaned.includes('secret123'), false);
    assert.match(cleaned, /C:\\Users\\<USER>\\Downloads\\setup\.exe/);
    assert.match(cleaned, /\\\\<HOST>\\Software\\app\.exe/);

    const obj = anonymizeDiagnosticObject({
      path: 'C:\\Users\\MaxMustermann\\AppData',
      passwordHash: 'deadbeef',
      nested: { apiToken: 'top-secret', ok: 'visible' },
    });
    assert.equal(obj.path, 'C:\\Users\\<USER>\\AppData');
    assert.equal(obj.passwordHash, '<REDACTED>');
    assert.equal(obj.nested.apiToken, '<REDACTED>');
    assert.equal(obj.nested.ok, 'visible');
  });

  it('rotiert Log-Dateien als Ringpuffer und liest juengste Eintraege mit jobId chronologisch', async () => {
    const dir = makeTempDir();
    const logger = createRotatingLogger({
      logDir: dir,
      fileName: 'app.log',
      maxFiles: 3,
      maxFileBytes: 1024,
    });

    for (let i = 1; i <= 35; i++) {
      logger.info('jobs', `Eintrag #${i} unter C:\\Users\\SecretUser\\File_${i}.exe ${'x'.repeat(50)}`, {
        jobId: `job-${i}`,
      });
    }
    await logger.flush();

    const files = fs.readdirSync(dir);
    assert.ok(files.includes('app.log'));
    assert.ok(files.includes('app.1.log'));
    assert.equal(files.includes('app.3.log'), false);

    const recent = logger.readRecentEntries({ limit: 10, anonymize: true });
    assert.equal(recent.length, 10);
    assert.equal(recent[9].jobId, 'job-35');
    assert.equal(recent[9].message.includes('SecretUser'), false);
    assert.match(recent[9].message, /<USER>/);
  });

  it('erstellt ein schema-versioniertes anonymisiertes Diagnose-Paket', () => {
    const payload = buildDiagnosticBundlePayload({
      appVersion: '1.36.0',
      platform: 'win32',
      arch: 'x64',
      config: {
        language: 'de',
        archivePaths: ['\\\\Server01\\Archiv'],
        enabledProviders: ['winget', 'scoop'],
      },
      providers: [
        {
          id: 'winget',
          name: 'Winget',
          enabled: true,
          availability: { available: true, version: '1.9.0', error: null },
        },
      ],
      circuitStates: { chocolatey: { state: 'open', failures: 3 } },
      logEntries: [{ ts: '2026-01-01T00:00:00Z', level: 'warn', scope: 'test', message: 'C:\\Users\\Alice\\x' }],
    });

    assert.equal(payload.schemaVersion, 1);
    assert.equal(payload.environment.appVersion, '1.36.0');
    assert.equal(payload.config.archiveRootsCount, 1);
    assert.equal(payload.providers[0].version, '1.9.0');
    assert.equal(payload.circuitBreakers.chocolatey.state, 'open');
    assert.equal(payload.logs[0].message, 'C:\\Users\\<USER>\\x');
  });
});
