import crypto, { type ScryptOptions } from 'node:crypto';
import path from 'node:path';
import { type AccessPolicy, normalizeAccessPolicy } from './policy-logic.ts';

interface ScryptParams {
  N: number;
  r: number;
  p: number;
  keylen: number;
}

export interface PasswordHashRecord {
  algorithm: 'scrypt';
  salt: string;
  hash: string;
  params: ScryptParams;
}

export interface HashPasswordOptions {
  salt?: Buffer | string;
}

export interface ValidateCredentialsInput {
  username?: unknown;
  password?: unknown;
  requirePassword?: boolean;
}

export type ValidateCredentialsResult = { valid: true; username: string } | { valid: false; error: string };

interface PolicyAuthSection {
  enabled: boolean;
  username: string;
  passwordHash: PasswordHashRecord | null;
  sessionTimeoutMinutes: number;
}

interface CanonicalPolicyPayload {
  schemaVersion: number;
  updatedAt: string;
  auth: PolicyAuthSection;
  accessPolicy?: AccessPolicy;
}

interface PolicyIntegrity {
  algorithm: 'sha256';
  checksum: string;
}

export interface PolicyDocument extends CanonicalPolicyPayload {
  integrity: PolicyIntegrity;
}

export interface CreatePolicyDocumentParams {
  enabled?: boolean;
  username?: string;
  passwordHash?: PasswordHashRecord | Record<string, unknown> | null;
  sessionTimeoutMinutes?: number;
  accessPolicy?: AccessPolicy | Record<string, unknown> | null;
  updatedAt?: string;
}

type PolicyIntegrityReason =
  | 'ok'
  | 'invalid-document'
  | 'missing-auth'
  | 'invalid-password-hash'
  | 'missing-integrity'
  | 'malformed-checksum'
  | 'checksum-mismatch';

export interface PolicyIntegrityResult {
  valid: boolean;
  expectedChecksum: string;
  actualChecksum: string;
  reason: PolicyIntegrityReason;
}

type PolicyPathSource = 'hklm' | 'config' | 'default';

export interface ResolvePolicyFileLocationOptions {
  hklmPolicyPath?: string;
  configuredPolicyPath?: string;
  defaultPolicyPath?: string;
  appFolder?: string;
}

export interface PolicyFileLocation {
  policyPath: string;
  pathSource: PolicyPathSource;
  isHklmLocked: boolean;
}

export interface SessionExpirationParams {
  isAuthenticated?: boolean;
  lastActivityAt?: number | null;
  sessionTimeoutMinutes?: number;
  now?: number;
}

export interface AdminAccessParams {
  channel?: string;
  authEnabled?: boolean;
  isAuthenticated?: boolean;
  lastActivityAt?: number | null;
  sessionTimeoutMinutes?: number;
  now?: number;
}

type AdminAccessReason = 'public-channel' | 'auth-disabled' | 'unauthenticated' | 'session-expired' | 'authenticated';

export interface AdminAccessResult {
  allowed: boolean;
  reason: AdminAccessReason;
  expired: boolean;
  code?: 'AUTH_REQUIRED';
  error?: string;
}

export const HKLM_POLICY_REGISTRY_PATH = 'HKLM\\SOFTWARE\\Policies\\SoftwareKatalog';
export const HKLM_POLICY_VALUE_NAME = 'PolicyFilePath';
export const DEFAULT_POLICY_FILENAME = 'admin-policy.json';
const POLICY_SCHEMA_VERSION = 1;
const MIN_PASSWORD_LENGTH = 6;
const MAX_SESSION_TIMEOUT_MINUTES = 1440;

const SCRYPT_PARAMS = Object.freeze({
  N: 16384,
  r: 8,
  p: 1,
  keylen: 64,
  saltBytes: 16,
});

export const PROTECTED_ADMIN_IPC_CHANNELS: ReadonlySet<string> = new Set<string>([
  'save-settings',
  'save-meta-json',
  'add-software',
  'add-software-from-path',
  'folder-onboarding-prepare',
  'folder-onboarding-apply',
  'add-media',
  'add-icon',
  'delete-media',
  'extract-exe-icon',
  'record-inno-inf',
  'providers-set-enabled',
  'providers-install-manager',
  'providers-uninstall-manager',
  'providers-add-source',
  'providers-remove-source',
  'providers-cache-clear',
  'archive-link-package',
  'winget-matcher-apply',
  'resolve-archive-providers',
  'set-pinned-provider',
  'confirm-provider-binding',
  'reject-provider-binding',
  'archive-cleanup-set-keep',
  'archive-cleanup-execute',
  'bundles-save',
  'bundles-delete',
  'bundles-duplicate',
  'bundles-import',
  'open-visual-scraper',
  'open-visual-link-picker',
  'reset-paths',
  'reset-local-versions',
  'create-backup',
  'restore-backup',
  'install-app-update',
  'launch-app-update-file',
  'auto-detect-all',
  'auth-update-config',
  'auth-set-policy-path',
  'auth-lock-hklm',
  'auth-unlock-hklm',
  'policy-update',
  'policy-export',
  'policy-import',
  'autostart-apply',
  'background-set-auto-update-paused',
  'dev-projects-add',
  'dev-projects-update',
  'dev-projects-remove',
  'dev-projects-manage-types',
  'dev-projects-pick-icon',
  'dev-projects-install-package',
  'dev-projects-update-package',
  'dev-projects-uninstall-package',
  'dev-projects-toggle-scope',
  'dev-projects-sync',
  'dev-projects-run-action',
  'dev-projects-audit-fix',
  'dev-backups-create',
  'dev-backups-restore',
  'dev-backups-delete',
  'dev-updates-apply',
  'dev-manifest-save-script',
  'dev-manifest-delete-script',
  'dev-manifest-run-script',
  'dev-manifest-save-overrides',
  'dev-bundles-save',
  'dev-bundles-delete',
  'dev-bundles-duplicate',
  'dev-bundles-import',
  'dev-bundles-install',
]);

Object.freeze(PROTECTED_ADMIN_IPC_CHANNELS);

const HEX_RE = /^[0-9a-f]+$/i;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function hasControlChars(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

function scryptAsync(password: string, salt: Buffer, keylen: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

function normalizePasswordHashRecord(raw: unknown): PasswordHashRecord | null {
  if (!isPlainRecord(raw)) return null;
  if (raw.algorithm !== 'scrypt') return null;
  if (typeof raw.salt !== 'string' || typeof raw.hash !== 'string') return null;
  if (!HEX_RE.test(raw.salt) || raw.salt.length % 2 !== 0) return null;
  if (!HEX_RE.test(raw.hash) || raw.hash.length % 2 !== 0) return null;

  const params: Record<string, unknown> = isPlainRecord(raw.params) ? raw.params : {};
  const N = Number(params.N);
  const r = Number(params.r);
  const p = Number(params.p);
  const keylen = Number(params.keylen);

  if (!isPowerOfTwo(N) || N < 1024 || N > 131072) return null;
  if (!Number.isInteger(r) || r < 1 || r > 32) return null;
  if (!Number.isInteger(p) || p < 1 || p > 16) return null;
  if (!Number.isInteger(keylen) || keylen < 32 || keylen > 128) return null;

  const saltBuf = Buffer.from(raw.salt, 'hex');
  const hashBuf = Buffer.from(raw.hash, 'hex');
  if (saltBuf.length < SCRYPT_PARAMS.saltBytes) return null;
  if (hashBuf.length !== keylen) return null;

  return {
    algorithm: 'scrypt',
    salt: raw.salt.toLowerCase(),
    hash: raw.hash.toLowerCase(),
    params: { N, r, p, keylen },
  };
}

/**
 * Hasht ein Passwort sicher mit Node `crypto.scrypt` und einem 16-Byte Zufalls-Salt.
 */
export async function hashPassword(password: string, opts: HashPasswordOptions = {}): Promise<PasswordHashRecord> {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('Passwort darf nicht leer sein.');
  }

  let saltBuf: Buffer;
  if (opts?.salt !== undefined) {
    if (Buffer.isBuffer(opts.salt)) {
      saltBuf = opts.salt;
    } else if (typeof opts.salt === 'string' && HEX_RE.test(opts.salt) && opts.salt.length % 2 === 0) {
      saltBuf = Buffer.from(opts.salt, 'hex');
    } else {
      throw new Error('Ungueltiges Salt-Format.');
    }
    if (saltBuf.length < SCRYPT_PARAMS.saltBytes) {
      throw new Error(`Salt muss mindestens ${SCRYPT_PARAMS.saltBytes} Bytes lang sein.`);
    }
  } else {
    saltBuf = crypto.randomBytes(SCRYPT_PARAMS.saltBytes);
  }

  const { N, r, p, keylen } = SCRYPT_PARAMS;
  const maxmem = 128 * N * r * 2;
  const derivedKey = await scryptAsync(password, saltBuf, keylen, { N, r, p, maxmem });

  return {
    algorithm: 'scrypt',
    salt: saltBuf.toString('hex'),
    hash: derivedKey.toString('hex'),
    params: { N, r, p, keylen },
  };
}

/**
 * Verifiziert ein Passwort in konstanter Zeit gegen einen gespeicherten scrypt-Datensatz.
 */
export async function verifyPassword(password: unknown, passwordHashRecord: unknown): Promise<boolean> {
  if (typeof password !== 'string' || password.length === 0) {
    return false;
  }
  const normalized = normalizePasswordHashRecord(passwordHashRecord);
  if (!normalized) {
    return false;
  }

  try {
    const saltBuf = Buffer.from(normalized.salt, 'hex');
    const expectedBuf = Buffer.from(normalized.hash, 'hex');
    const { N, r, p, keylen } = normalized.params;
    const maxmem = Math.max(32 * 1024 * 1024, 128 * N * r * 2);
    const derivedBuf = await scryptAsync(password, saltBuf, keylen, { N, r, p, maxmem });
    if (derivedBuf.length !== expectedBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(derivedBuf, expectedBuf);
  } catch {
    return false;
  }
}

/**
 * Normalisiert einen Benutzernamen (Trim).
 */
export function normalizeUsername(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * Vergleicht zwei Benutzernamen (Gross-/Kleinschreibung ignoriert) zeitkonstant via SHA-256 + timingSafeEqual.
 */
export function compareUsernames(expected: unknown, provided: unknown): boolean {
  const normExpected = normalizeUsername(expected).toLowerCase();
  const normProvided = normalizeUsername(provided).toLowerCase();
  if (!normExpected || !normProvided) {
    return false;
  }
  const digestExpected = crypto.createHash('sha256').update(normExpected, 'utf8').digest();
  const digestProvided = crypto.createHash('sha256').update(normProvided, 'utf8').digest();
  return crypto.timingSafeEqual(digestExpected, digestProvided);
}

/**
 * Begrenzt das Inaktivitaets-Timeout in Minuten auf [0, MAX_SESSION_TIMEOUT_MINUTES].
 */
export function normalizeSessionTimeoutMinutes(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return 0;
  const parsed = typeof raw === 'number' ? Math.trunc(raw) : Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.min(MAX_SESSION_TIMEOUT_MINUTES, parsed);
}

/**
 * Validiert Benutzername und optional Passwort fuer die Admin-Konfiguration.
 */
export function validateCredentialsInput({
  username,
  password,
  requirePassword = true,
}: ValidateCredentialsInput = {}): ValidateCredentialsResult {
  const cleanUser = normalizeUsername(username);
  if (cleanUser.length < 2 || cleanUser.length > 64) {
    return { valid: false, error: 'Der Benutzername muss zwischen 2 und 64 Zeichen lang sein.' };
  }
  if (hasControlChars(cleanUser)) {
    return { valid: false, error: 'Der Benutzername enthaelt unzulaessige Steuerzeichen.' };
  }

  const hasPassword = typeof password === 'string' && password.length > 0;
  if (requirePassword && !hasPassword) {
    return { valid: false, error: 'Bitte ein Admin-Passwort eingeben.' };
  }
  if (password !== undefined && password !== null && password !== '') {
    if (typeof password !== 'string') {
      return { valid: false, error: 'Ungueltiges Passwort-Format.' };
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      return { valid: false, error: `Das Passwort muss mindestens ${MIN_PASSWORD_LENGTH} Zeichen lang sein.` };
    }
    if (password.length > 256) {
      return { valid: false, error: 'Das Passwort darf maximal 256 Zeichen lang sein.' };
    }
  }

  return { valid: true, username: cleanUser };
}

function buildCanonicalPolicyPayload(policyDoc: unknown): CanonicalPolicyPayload {
  const doc: Record<string, unknown> = isPlainRecord(policyDoc) ? policyDoc : {};
  const rawAuth: Record<string, unknown> = isPlainRecord(doc.auth) ? doc.auth : {};
  const normalizedHash = normalizePasswordHashRecord(rawAuth.passwordHash);
  const canonicalHash: PasswordHashRecord | null = normalizedHash
    ? {
        algorithm: normalizedHash.algorithm,
        salt: normalizedHash.salt,
        hash: normalizedHash.hash,
        params: {
          N: normalizedHash.params.N,
          r: normalizedHash.params.r,
          p: normalizedHash.params.p,
          keylen: normalizedHash.params.keylen,
        },
      }
    : null;

  const canonical: CanonicalPolicyPayload = {
    schemaVersion:
      typeof doc.schemaVersion === 'number' && Number.isInteger(doc.schemaVersion)
        ? doc.schemaVersion
        : POLICY_SCHEMA_VERSION,
    updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : '',
    auth: {
      enabled: Boolean(rawAuth.enabled),
      username: normalizeUsername(rawAuth.username),
      passwordHash: canonicalHash,
      sessionTimeoutMinutes: normalizeSessionTimeoutMinutes(rawAuth.sessionTimeoutMinutes),
    },
  };

  if (doc.accessPolicy !== undefined) {
    return {
      ...canonical,
      accessPolicy: normalizeAccessPolicy(doc.accessPolicy),
    };
  }

  return canonical;
}

/**
 * Berechnet die SHA-256 Integritaets-Pruefsumme fuer ein Policy-Dokument.
 */
function computePolicyIntegrity(policyDoc: unknown): string {
  const canonical = buildCanonicalPolicyPayload(policyDoc);
  const serialized = `SoftwareKatalog.AdminPolicy.v1:${JSON.stringify(canonical)}`;
  return crypto.createHash('sha256').update(serialized, 'utf8').digest('hex');
}

/**
 * Erstellt ein signiertes/integritaetsgeschuetztes Policy-Dokument.
 */
export function createPolicyDocument({
  enabled = false,
  username = '',
  passwordHash = null,
  sessionTimeoutMinutes = 0,
  accessPolicy = undefined,
  updatedAt = new Date().toISOString(),
}: CreatePolicyDocumentParams = {}): PolicyDocument {
  const docInput: Record<string, unknown> = {
    schemaVersion: POLICY_SCHEMA_VERSION,
    updatedAt,
    auth: {
      enabled: Boolean(enabled),
      username: normalizeUsername(username),
      passwordHash: enabled ? passwordHash : null,
      sessionTimeoutMinutes: normalizeSessionTimeoutMinutes(sessionTimeoutMinutes),
    },
  };
  if (accessPolicy !== undefined) {
    docInput.accessPolicy = accessPolicy;
  }

  const canonical = buildCanonicalPolicyPayload(docInput);
  const checksum = computePolicyIntegrity(canonical);

  return {
    ...canonical,
    integrity: {
      algorithm: 'sha256',
      checksum,
    },
  };
}

/**
 * Prueft Struktur und SHA-256 Integritaets-Pruefsumme eines Policy-Dokuments.
 */
export function verifyPolicyIntegrity(rawDoc: unknown): PolicyIntegrityResult {
  if (!isPlainRecord(rawDoc)) {
    return { valid: false, expectedChecksum: '', actualChecksum: '', reason: 'invalid-document' };
  }
  if (!isPlainRecord(rawDoc.auth)) {
    return { valid: false, expectedChecksum: '', actualChecksum: '', reason: 'missing-auth' };
  }
  if (rawDoc.auth.enabled && !normalizePasswordHashRecord(rawDoc.auth.passwordHash)) {
    return { valid: false, expectedChecksum: '', actualChecksum: '', reason: 'invalid-password-hash' };
  }

  const integrity = isPlainRecord(rawDoc.integrity) ? rawDoc.integrity : null;
  if (integrity?.algorithm !== 'sha256' || typeof integrity?.checksum !== 'string') {
    return { valid: false, expectedChecksum: '', actualChecksum: '', reason: 'missing-integrity' };
  }

  const actualChecksum = integrity.checksum.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(actualChecksum)) {
    return { valid: false, expectedChecksum: '', actualChecksum, reason: 'malformed-checksum' };
  }

  const expectedChecksum = computePolicyIntegrity(rawDoc);
  const actualBuf = Buffer.from(actualChecksum, 'hex');
  const expectedBuf = Buffer.from(expectedChecksum, 'hex');
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return { valid: false, expectedChecksum, actualChecksum, reason: 'checksum-mismatch' };
  }

  return { valid: true, expectedChecksum, actualChecksum, reason: 'ok' };
}

function resolvePathForLocation(rawPath: unknown, appFolder: string): string {
  const clean = String(rawPath || '').trim();
  if (!clean) return '';
  if (/^[A-Za-z]:[\\/]/.test(clean) || clean.startsWith('\\\\') || path.isAbsolute(clean)) {
    return path.normalize(clean);
  }
  return path.resolve(appFolder || process.cwd(), clean);
}

/**
 * Loest den Speicherort der Auth-/Policy-Datei in strenger Prioritaet auf:
 * 1. HKLM-Registry-Policy (PolicyFilePath)
 * 2. Konfigurierter Pfad (authFilePath aus config.json)
 * 3. Standardpfad (data/admin-policy.json)
 */
export function resolvePolicyFileLocation({
  hklmPolicyPath = '',
  configuredPolicyPath = '',
  defaultPolicyPath = '',
  appFolder = '',
}: ResolvePolicyFileLocationOptions = {}): PolicyFileLocation {
  const cleanHklm = String(hklmPolicyPath || '').trim();
  if (cleanHklm) {
    return {
      policyPath: resolvePathForLocation(cleanHklm, appFolder),
      pathSource: 'hklm',
      isHklmLocked: true,
    };
  }

  const cleanConfigured = String(configuredPolicyPath || '').trim();
  if (cleanConfigured) {
    return {
      policyPath: resolvePathForLocation(cleanConfigured, appFolder),
      pathSource: 'config',
      isHklmLocked: false,
    };
  }

  return {
    policyPath: resolvePathForLocation(defaultPolicyPath, appFolder),
    pathSource: 'default',
    isHklmLocked: false,
  };
}

/**
 * Prueft, ob ein IPC-Kanal durch die Admin-Session geschuetzt ist.
 */
export function isProtectedAdminChannel(channel: unknown): boolean {
  return PROTECTED_ADMIN_IPC_CHANNELS.has(String(channel || '').trim());
}

/**
 * Prueft, ob die aktuelle Admin-Session abgelaufen ist.
 */
export function isSessionExpired({
  isAuthenticated = false,
  lastActivityAt = null,
  sessionTimeoutMinutes = 0,
  now = Date.now(),
}: SessionExpirationParams = {}): boolean {
  if (!isAuthenticated) return true;
  const timeoutMin = normalizeSessionTimeoutMinutes(sessionTimeoutMinutes);
  if (timeoutMin <= 0) return false;
  if (typeof lastActivityAt !== 'number' || !Number.isFinite(lastActivityAt) || !lastActivityAt) return true;
  return now - lastActivityAt >= timeoutMin * 60_000;
}

/**
 * Trifft die serverseitige Zugriffsentscheidung fuer einen IPC-Aufruf im Main-Prozess.
 */
export function evaluateAdminAccess({
  channel = '',
  authEnabled = false,
  isAuthenticated = false,
  lastActivityAt = null,
  sessionTimeoutMinutes = 0,
  now = Date.now(),
}: AdminAccessParams = {}): AdminAccessResult {
  if (!isProtectedAdminChannel(channel)) {
    return { allowed: true, reason: 'public-channel', expired: false };
  }
  if (!authEnabled) {
    return { allowed: true, reason: 'auth-disabled', expired: false };
  }
  if (!isAuthenticated) {
    return {
      allowed: false,
      reason: 'unauthenticated',
      expired: false,
      code: 'AUTH_REQUIRED',
      error: 'Admin-Anmeldung erforderlich.',
    };
  }
  if (isSessionExpired({ isAuthenticated, lastActivityAt, sessionTimeoutMinutes, now })) {
    return {
      allowed: false,
      reason: 'session-expired',
      expired: true,
      code: 'AUTH_REQUIRED',
      error: 'Admin-Sitzung abgelaufen. Bitte erneut anmelden.',
    };
  }
  return { allowed: true, reason: 'authenticated', expired: false };
}
