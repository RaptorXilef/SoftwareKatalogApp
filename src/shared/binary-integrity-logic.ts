/**
 * Reine Entscheidungslogik fuer SHA-256-Integritaets- und Windows-Authenticode-Signaturpruefungen
 * vor der Ausfuehrung lokaler Installer (.exe/.msi/.msix).
 */

const AUTHENTICODE_STATUS_BY_CODE: Readonly<Record<number, string>> = Object.freeze({
  0: 'Valid',
  1: 'UnknownError',
  2: 'NotSigned',
  3: 'HashMismatch',
  4: 'NotTrusted',
  5: 'NotSupportedFileFormat',
  6: 'Incompatible',
});

export interface AuthenticodeSignatureInfo {
  status: string;
  statusMessage: string;
  signerSubject: string;
  signerThumbprint: string;
  isTrusted: boolean;
}

type BinaryIntegrityReason =
  | 'sha256-mismatch'
  | 'signature-hash-mismatch'
  | 'valid'
  | 'unsigned-silent-blocked'
  | 'unsigned-downgraded'
  | 'unsigned-interactive';

export interface BinaryIntegrityEvaluationInput {
  sha256Expected?: string;
  sha256Actual?: string;
  signature?: Partial<AuthenticodeSignatureInfo> | null;
  requestedSilent?: boolean;
  policySilentOnly?: boolean;
}

export interface BinaryIntegrityDecision {
  allowed: boolean;
  blocked: boolean;
  verified: boolean;
  downgradeToInteractive: boolean;
  reason: BinaryIntegrityReason;
  warning: string;
  error: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Normalisiert einen erwarteten oder berechneten SHA-256-Hash (64 Hex-Zeichen, kleingeschrieben).
 */
export function normalizeSha256(value: unknown): string {
  const clean = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return /^[a-f0-9]{64}$/.test(clean) ? clean : '';
}

/**
 * Parst die JSON-Ausgabe von PowerShell `Get-AuthenticodeSignature`.
 */
export function parseAuthenticodeJson(rawStdout: string): AuthenticodeSignatureInfo {
  const clean = String(rawStdout || '')
    .replace(/^\uFEFF/, '')
    .trim();
  if (!clean) {
    return {
      status: 'CheckFailed',
      statusMessage: 'Leere Signaturantwort',
      signerSubject: '',
      signerThumbprint: '',
      isTrusted: false,
    };
  }

  try {
    const parsed: unknown = JSON.parse(clean);
    if (!isPlainRecord(parsed)) {
      return {
        status: 'CheckFailed',
        statusMessage: 'Ungueltiges Signatur-JSON',
        signerSubject: '',
        signerThumbprint: '',
        isTrusted: false,
      };
    }

    let status = 'UnknownError';
    if (typeof parsed.Status === 'number' && parsed.Status in AUTHENTICODE_STATUS_BY_CODE) {
      status = AUTHENTICODE_STATUS_BY_CODE[parsed.Status];
    } else if (typeof parsed.Status === 'string' && parsed.Status.trim()) {
      const numeric = Number(parsed.Status.trim());
      if (Number.isInteger(numeric) && numeric in AUTHENTICODE_STATUS_BY_CODE) {
        status = AUTHENTICODE_STATUS_BY_CODE[numeric];
      } else {
        status = parsed.Status.trim();
      }
    }

    return {
      status,
      statusMessage: typeof parsed.StatusMessage === 'string' ? parsed.StatusMessage.trim() : '',
      signerSubject: typeof parsed.SignerSubject === 'string' ? parsed.SignerSubject.trim() : '',
      signerThumbprint: typeof parsed.SignerThumbprint === 'string' ? parsed.SignerThumbprint.trim() : '',
      isTrusted: status === 'Valid',
    };
  } catch {
    return {
      status: 'CheckFailed',
      statusMessage: 'Signatur-JSON konnte nicht geparst werden',
      signerSubject: '',
      signerThumbprint: '',
      isTrusted: false,
    };
  }
}

/**
 * Bewertet SHA-256-Abgleich und Authenticode-Signatur vor der Installer-Ausfuehrung.
 * - Bei SHA-256-Mismatch oder beschaedigter Signatur (`HashMismatch`): Ausfuehrung blockieren.
 * - Bei unsignierter/nicht vertrauenswuerdiger Datei: Silent-Modus automatisch auf interaktiv herabstufen
 *   (oder blockieren, falls eine Policy strikt `policySilentOnly` erzwingt).
 */
export function evaluateBinaryIntegrity({
  sha256Expected = '',
  sha256Actual = '',
  signature = null,
  requestedSilent = false,
  policySilentOnly = false,
}: BinaryIntegrityEvaluationInput = {}): BinaryIntegrityDecision {
  const expected = normalizeSha256(sha256Expected);
  const actual = normalizeSha256(sha256Actual);

  if (expected) {
    if (!actual || actual !== expected) {
      return {
        allowed: false,
        blocked: true,
        verified: false,
        downgradeToInteractive: false,
        reason: 'sha256-mismatch',
        warning: '',
        error: 'SHA-256 Pruefsumme stimmt nicht ueberein - Ausfuehrung wurde aus Sicherheitsgruenden abgebrochen.',
      };
    }
  }

  const sigStatus = String(signature?.status || 'UnknownError').trim();

  if (sigStatus === 'HashMismatch') {
    return {
      allowed: false,
      blocked: true,
      verified: false,
      downgradeToInteractive: false,
      reason: 'signature-hash-mismatch',
      warning: '',
      error:
        'Digitale Signatur der Setup-Datei ist beschaedigt (HashMismatch) - Ausfuehrung wurde aus Sicherheitsgruenden abgebrochen.',
    };
  }

  if (sigStatus === 'Valid' || sigStatus === 'NotApplicable') {
    return {
      allowed: true,
      blocked: false,
      verified: true,
      downgradeToInteractive: false,
      reason: 'valid',
      warning: '',
      error: '',
    };
  }

  const statusDetail = sigStatus === 'NotSigned' ? 'nicht digital signiert' : `Signaturstatus: ${sigStatus}`;

  if (policySilentOnly) {
    return {
      allowed: false,
      blocked: true,
      verified: false,
      downgradeToInteractive: false,
      reason: 'unsigned-silent-blocked',
      warning: '',
      error: `Setup-Datei (${statusDetail}) darf im Modus "Nur Silent" nicht unbeaufsichtigt ausgefuehrt werden.`,
    };
  }

  if (requestedSilent) {
    return {
      allowed: true,
      blocked: false,
      verified: false,
      downgradeToInteractive: true,
      reason: 'unsigned-downgraded',
      warning: `Setup-Datei ist ${statusDetail} - Silent-Modus wurde aus Sicherheitsgruenden auf interaktive Installation umgestellt.`,
      error: '',
    };
  }

  return {
    allowed: true,
    blocked: false,
    verified: false,
    downgradeToInteractive: false,
    reason: 'unsigned-interactive',
    warning: `Hinweis: Setup-Datei ist ${statusDetail}.`,
    error: '',
  };
}
