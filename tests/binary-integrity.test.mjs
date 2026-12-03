import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { checkAuthenticodeSignature, computeFileSha256, verifyInstallerBinary } from '../src/main/binary-integrity.ts';
import { evaluateBinaryIntegrity, parseAuthenticodeJson } from '../src/shared/binary-integrity-logic.ts';
import { classifyInstallerExitCode } from '../src/shared/installer-logic.ts';

const tempDirs = [];

function makeTempFile(name, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-integrity-'));
  tempDirs.push(dir);
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, content);
  return filePath;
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

describe('classifyInstallerExitCode (Windows MSI & Winget Exit-Codes)', () => {
  it('erkennt 0, 3010 (Neustart erforderlich) und 1641 (Neustart eingeleitet) als Erfolg', () => {
    const ok = classifyInstallerExitCode(0);
    assert.equal(ok.ok, true);
    assert.equal(ok.rebootRequired, false);

    const r3010 = classifyInstallerExitCode(3010);
    assert.equal(r3010.ok, true);
    assert.equal(r3010.rebootRequired, true);
    assert.equal(r3010.rebootInitiated, false);
    assert.match(r3010.rebootHint, /3010/);

    const r1641 = classifyInstallerExitCode(1641);
    assert.equal(r1641.ok, true);
    assert.equal(r1641.rebootRequired, true);
    assert.equal(r1641.rebootInitiated, true);
    assert.match(r1641.rebootHint, /1641/);
  });

  it('erkennt Benutzerabbrueche (1602, 1223), Winget AlreadyUpToDate und echte Fehlercodes', () => {
    assert.equal(classifyInstallerExitCode(1602).canceled, true);
    assert.equal(classifyInstallerExitCode(1223).canceled, true);

    const upToDate = classifyInstallerExitCode(-1978335189);
    assert.equal(upToDate.ok, true);
    assert.equal(upToDate.alreadyUpToDate, true);

    const err = classifyInstallerExitCode(1603);
    assert.equal(err.ok, false);
    assert.equal(err.status, 'error');
  });
});

describe('binary-integrity (SHA-256 & Authenticode)', () => {
  it('parst PowerShell Get-AuthenticodeSignature JSON robust inkl. numerischer Codes und BOM', () => {
    const valid = parseAuthenticodeJson(
      '\uFEFF{"Status":0,"StatusMessage":"Signature verified.","SignerSubject":"CN=Vendor"}'
    );
    assert.equal(valid.status, 'Valid');
    assert.equal(valid.isTrusted, true);
    assert.equal(valid.signerSubject, 'CN=Vendor');

    const unsigned = parseAuthenticodeJson('{"Status":"NotSigned","StatusMessage":"Not signed"}');
    assert.equal(unsigned.status, 'NotSigned');
    assert.equal(unsigned.isTrusted, false);

    const corrupt = parseAuthenticodeJson('broken{json');
    assert.equal(corrupt.status, 'CheckFailed');
    assert.equal(corrupt.isTrusted, false);
  });

  it('prueft Authenticode via injizierbarem PowerShell-Runner und ueberspringt nicht-signierbare Endungen', async () => {
    const zipSig = await checkAuthenticodeSignature('C:\\archive\\tool.zip');
    assert.equal(zipSig.status, 'NotApplicable');
    assert.equal(zipSig.isTrusted, true);

    const exeSig = await checkAuthenticodeSignature('C:\\archive\\setup.exe', {
      runPsFn: async () => JSON.stringify({ Status: 'Valid', StatusMessage: 'OK', SignerSubject: 'CN=Test' }),
    });
    assert.equal(exeSig.status, 'Valid');
    assert.equal(exeSig.isTrusted, true);
    assert.equal(exeSig.signerSubject, 'CN=Test');
  });

  it('blockiert bei SHA-256-Mismatch oder HashMismatch-Signatur', async () => {
    const filePath = makeTempFile('setup.exe', 'dummy-installer-bytes');
    const actualHash = crypto.createHash('sha256').update('dummy-installer-bytes').digest('hex');
    assert.equal(await computeFileSha256(filePath), actualHash);

    const wrongHash = 'f'.repeat(64);
    const mismatchRes = await verifyInstallerBinary(filePath, {
      expectedSha256: wrongHash,
      requestedSilent: true,
      checkSignatureFn: async () => ({ status: 'Valid', isTrusted: true }),
    });
    assert.equal(mismatchRes.allowed, false);
    assert.equal(mismatchRes.reason, 'sha256-mismatch');

    const tamperedRes = await verifyInstallerBinary(filePath, {
      expectedSha256: actualHash,
      requestedSilent: false,
      checkSignatureFn: async () => ({ status: 'HashMismatch', isTrusted: false }),
    });
    assert.equal(tamperedRes.allowed, false);
    assert.equal(tamperedRes.reason, 'signature-hash-mismatch');
  });

  it('stuft unsignierte Silent-Installer automatisch auf interaktiv herab und blockiert bei policySilentOnly', () => {
    const downgraded = evaluateBinaryIntegrity({
      signature: { status: 'NotSigned', isTrusted: false },
      requestedSilent: true,
      policySilentOnly: false,
    });
    assert.equal(downgraded.allowed, true);
    assert.equal(downgraded.downgradeToInteractive, true);
    assert.equal(downgraded.reason, 'unsigned-downgraded');
    assert.ok(downgraded.warning.length > 0);

    const blockedByPolicy = evaluateBinaryIntegrity({
      signature: { status: 'NotSigned', isTrusted: false },
      requestedSilent: true,
      policySilentOnly: true,
    });
    assert.equal(blockedByPolicy.allowed, false);
    assert.equal(blockedByPolicy.reason, 'unsigned-silent-blocked');

    const valid = evaluateBinaryIntegrity({
      signature: { status: 'Valid', isTrusted: true },
      requestedSilent: true,
      policySilentOnly: true,
    });
    assert.equal(valid.allowed, true);
    assert.equal(valid.downgradeToInteractive, false);
    assert.equal(valid.verified, true);
  });
});
