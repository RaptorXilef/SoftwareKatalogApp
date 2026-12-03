import { normalizeInstallMode, type TranslateFn } from './installer-logic.ts';

export type PolicyMatchType = 'packageId' | 'archiveId' | 'name' | 'provider';
type PolicyEntryExecutionMode = 'inherit' | 'silent-only' | 'allow-interactive';
type PolicyExecutionMode = 'allow-interactive' | 'silent-only';
type PolicyListType = 'none' | 'whitelist' | 'blacklist';
type PolicyScopeMode = 'shared' | 'separate';
export type PolicyAction = 'update' | 'install' | 'view';
type PolicyRuleSetKey = 'shared' | 'updates' | 'install' | 'separate';
export type PolicyEvaluationReason =
  | 'policy-disabled'
  | 'admin-bypass'
  | 'not-in-whitelist'
  | 'in-blacklist'
  | 'adware-silent-conflict'
  | 'allowed';

export interface PolicyEntry {
  matchType: PolicyMatchType;
  value: string;
  label: string;
  executionMode: PolicyEntryExecutionMode;
}

interface PolicyRuleSet {
  listType: PolicyListType;
  defaultExecutionMode: PolicyExecutionMode;
  entries: PolicyEntry[];
}

export interface AccessPolicy {
  enabled: boolean;
  applyToAdmin: boolean;
  scopeMode: PolicyScopeMode;
  shared: PolicyRuleSet;
  updates: PolicyRuleSet;
  install: PolicyRuleSet;
}

export interface PolicyExportPayload {
  format: typeof POLICY_EXPORT_FORMAT;
  version: 1;
  exportedAt: string;
  accessPolicy: AccessPolicy;
}

export type PolicyImportValidationResult =
  | { valid: true; accessPolicy: AccessPolicy }
  | { valid: false; error: string };

export interface PolicyPackageSubject {
  id?: unknown;
  itemId?: unknown;
  refId?: unknown;
  archiveItemId?: unknown;
  matchedArchiveItem?: unknown;
  packageId?: unknown;
  wingetId?: unknown;
  linkedPackageId?: unknown;
  packageManager?: unknown;
  providerId?: unknown;
  source?: unknown;
  inArchive?: unknown;
  isInstalled?: unknown;
  name?: unknown;
  itemName?: unknown;
  installMode?: unknown;
  interactiveRequired?: unknown;
  adwareProtected?: unknown;
}

export interface PolicyEvaluationOptions {
  t?: TranslateFn;
}

export interface PolicyEvaluationResult {
  allowed: boolean;
  visible: boolean;
  executionMode: PolicyExecutionMode;
  silentOnly: boolean;
  adwareConflict: boolean;
  blockedByAdwareConflict: boolean;
  matchedEntry: PolicyEntry | null;
  ruleSetKey: PolicyRuleSetKey | null;
  listType: PolicyListType;
  reason: PolicyEvaluationReason;
  error: string;
}

const POLICY_SCOPE_MODES = Object.freeze(['shared', 'separate'] as const);
const POLICY_LIST_TYPES = Object.freeze(['none', 'whitelist', 'blacklist'] as const);
const POLICY_EXECUTION_MODES = Object.freeze(['allow-interactive', 'silent-only'] as const);
const POLICY_ENTRY_EXECUTION_MODES = Object.freeze(['inherit', 'silent-only', 'allow-interactive'] as const);
export const POLICY_MATCH_TYPES = Object.freeze(['packageId', 'archiveId', 'name', 'provider'] as const);
export const POLICY_EXPORT_FORMAT = 'software-katalog-access-policy' as const;

const MATCH_SPECIFICITY_RANK: Readonly<Record<PolicyMatchType, number>> = Object.freeze({
  packageId: 4,
  archiveId: 3,
  name: 2,
  provider: 1,
});

const SCOPE_MODE_SET: ReadonlySet<string> = new Set(POLICY_SCOPE_MODES);
const LIST_TYPE_SET: ReadonlySet<string> = new Set(POLICY_LIST_TYPES);
const EXEC_MODE_SET: ReadonlySet<string> = new Set(POLICY_EXECUTION_MODES);
const ENTRY_EXEC_MODE_SET: ReadonlySet<string> = new Set(POLICY_ENTRY_EXECUTION_MODES);
const MATCH_TYPE_SET: ReadonlySet<string> = new Set(POLICY_MATCH_TYPES);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isPolicyMatchType(value: unknown): value is PolicyMatchType {
  return typeof value === 'string' && MATCH_TYPE_SET.has(value);
}

function isPolicyEntryExecutionMode(value: unknown): value is PolicyEntryExecutionMode {
  return typeof value === 'string' && ENTRY_EXEC_MODE_SET.has(value);
}

function isPolicyExecutionMode(value: unknown): value is PolicyExecutionMode {
  return typeof value === 'string' && EXEC_MODE_SET.has(value);
}

function isPolicyListType(value: unknown): value is PolicyListType {
  return typeof value === 'string' && LIST_TYPE_SET.has(value);
}

function isPolicyScopeMode(value: unknown): value is PolicyScopeMode {
  return typeof value === 'string' && SCOPE_MODE_SET.has(value);
}

/**
 * Erzeugt ein leeres Standard-Regelset.
 */
function createDefaultRuleSet(): PolicyRuleSet {
  return {
    listType: 'none',
    defaultExecutionMode: 'allow-interactive',
    entries: [],
  };
}

/**
 * Erzeugt die Standard-Zugriffsrichtlinie (deaktiviert, keine Einschraenkungen).
 */
export function createDefaultAccessPolicy(): AccessPolicy {
  return {
    enabled: false,
    applyToAdmin: false,
    scopeMode: 'shared',
    shared: createDefaultRuleSet(),
    updates: createDefaultRuleSet(),
    install: createDefaultRuleSet(),
  };
}

/**
 * Erzeugt eine Fail-Closed-Policy (alles gesperrt) fuer manipulierte oder fehlende HKLM-Policies.
 */
export function createFailClosedAccessPolicy(): AccessPolicy {
  return {
    enabled: true,
    applyToAdmin: false,
    scopeMode: 'shared',
    shared: { listType: 'whitelist', defaultExecutionMode: 'silent-only', entries: [] },
    updates: { listType: 'whitelist', defaultExecutionMode: 'silent-only', entries: [] },
    install: { listType: 'whitelist', defaultExecutionMode: 'silent-only', entries: [] },
  };
}

/**
 * Erzeugt den eindeutigen Schluessel eines Policy-Eintrags.
 */
export function getPolicyEntryKey(entry: { matchType?: unknown; value?: unknown } | null | undefined): string {
  if (!entry || typeof entry !== 'object') return '';
  const matchType = isPolicyMatchType(entry.matchType) ? entry.matchType : '';
  const value = String(entry.value || '')
    .trim()
    .toLowerCase();
  if (!matchType || !value) return '';
  return `${matchType}:${value}`;
}

/**
 * Normalisiert einen einzelnen Policy-Eintrag.
 */
function normalizePolicyEntry(raw: unknown): PolicyEntry | null {
  if (!isPlainRecord(raw)) return null;
  const rawMatchType = String(raw.matchType || '').trim();
  if (!isPolicyMatchType(rawMatchType)) return null;
  const matchType = rawMatchType;

  let value = String(raw.value || '').trim();
  if (!value) return null;
  if (matchType === 'provider') {
    value = value.toLowerCase();
  }

  const label = String(raw.label || '').trim() || value;
  const rawExecMode = String(raw.executionMode || 'inherit').trim();
  const executionMode: PolicyEntryExecutionMode = isPolicyEntryExecutionMode(rawExecMode) ? rawExecMode : 'inherit';

  return {
    matchType,
    value,
    label,
    executionMode,
  };
}

/**
 * Normalisiert ein Regelset und entfernt doppelte Eintraege unter Beibehaltung der Reihenfolge.
 */
function normalizePolicyRuleSet(raw: unknown): PolicyRuleSet {
  const obj: Record<string, unknown> = isPlainRecord(raw) ? raw : {};
  const rawListType = String(obj.listType || 'none').trim();
  const listType: PolicyListType = isPolicyListType(rawListType) ? rawListType : 'none';

  const rawDefaultMode = String(obj.defaultExecutionMode || 'allow-interactive').trim();
  const defaultExecutionMode: PolicyExecutionMode = isPolicyExecutionMode(rawDefaultMode)
    ? rawDefaultMode
    : 'allow-interactive';

  const rawEntries = Array.isArray(obj.entries) ? obj.entries : [];
  const entries: PolicyEntry[] = [];
  const indexByKey = new Map<string, number>();

  for (const rawEntry of rawEntries) {
    const normalized = normalizePolicyEntry(rawEntry);
    if (!normalized) continue;
    const key = getPolicyEntryKey(normalized);
    if (!key) continue;
    const existingIdx = indexByKey.get(key);
    if (existingIdx !== undefined) {
      entries[existingIdx] = normalized;
    } else {
      indexByKey.set(key, entries.length);
      entries.push(normalized);
    }
  }

  return {
    listType,
    defaultExecutionMode,
    entries,
  };
}

/**
 * Normalisiert eine vollstaendige Zugriffsrichtlinie in eine kanonische Form.
 */
export function normalizeAccessPolicy(raw: unknown): AccessPolicy {
  const obj: Record<string, unknown> = isPlainRecord(raw) ? raw : {};
  const rawScope = String(obj.scopeMode || 'shared').trim();
  const scopeMode: PolicyScopeMode = isPolicyScopeMode(rawScope) ? rawScope : 'shared';

  return {
    enabled: Boolean(obj.enabled),
    applyToAdmin: Boolean(obj.applyToAdmin),
    scopeMode,
    shared: normalizePolicyRuleSet(obj.shared),
    updates: normalizePolicyRuleSet(obj.updates),
    install: normalizePolicyRuleSet(obj.install),
  };
}

/**
 * Erstellt eine tiefe Kopie einer Zugriffsrichtlinie.
 */
export function cloneAccessPolicy(policy: unknown): AccessPolicy {
  return normalizeAccessPolicy(policy);
}

/**
 * Fuegt einen Eintrag hinzu oder aktualisiert ihn unveraenderlich anhand seines Schluessels.
 */
export function upsertPolicyEntry(entries: readonly unknown[], rawEntry: unknown): PolicyEntry[] {
  const normalizedList = normalizePolicyRuleSet({ entries }).entries;
  const normalizedEntry = normalizePolicyEntry(rawEntry);
  if (!normalizedEntry) return normalizedList;

  const targetKey = getPolicyEntryKey(normalizedEntry);
  const idx = normalizedList.findIndex((item) => getPolicyEntryKey(item) === targetKey);
  if (idx !== -1) {
    const next = [...normalizedList];
    next[idx] = normalizedEntry;
    return next;
  }
  return [...normalizedList, normalizedEntry];
}

/**
 * Entfernt einen Eintrag anhand von matchType und value.
 */
export function removePolicyEntry(entries: readonly unknown[], matchType: unknown, value: unknown): PolicyEntry[] {
  const normalizedList = normalizePolicyRuleSet({ entries }).entries;
  const targetKey = getPolicyEntryKey({ matchType, value });
  if (!targetKey) return normalizedList;
  return normalizedList.filter((item) => getPolicyEntryKey(item) !== targetKey);
}

/**
 * Aktualisiert den Ausfuehrungsmodus eines vorhandenen Policy-Eintrags.
 */
export function updatePolicyEntryExecutionMode(
  entries: readonly unknown[],
  matchType: unknown,
  value: unknown,
  executionMode: unknown
): PolicyEntry[] {
  const normalizedList = normalizePolicyRuleSet({ entries }).entries;
  const targetKey = getPolicyEntryKey({ matchType, value });
  if (!targetKey) return normalizedList;

  const cleanMode: PolicyEntryExecutionMode = isPolicyEntryExecutionMode(executionMode) ? executionMode : 'inherit';

  return normalizedList.map((item) =>
    getPolicyEntryKey(item) === targetKey ? { ...item, executionMode: cleanMode } : item
  );
}

/**
 * Erstellt die JSON-Export-Struktur fuer Zugriffsrichtlinien.
 */
export function buildExportPolicyPayload(accessPolicy: unknown): PolicyExportPayload {
  return {
    format: POLICY_EXPORT_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    accessPolicy: normalizeAccessPolicy(accessPolicy),
  };
}

/**
 * Validiert ein importiertes Policy-JSON (Export-Format, admin-policy.json oder direktes Policy-Objekt).
 */
export function validateImportPolicyPayload(raw: unknown): PolicyImportValidationResult {
  if (!isPlainRecord(raw)) {
    return { valid: false, error: 'Ungueltiges JSON-Format: Policy-Objekt erwartet.' };
  }

  if (raw.format !== undefined && raw.format !== POLICY_EXPORT_FORMAT) {
    return { valid: false, error: 'Unbekanntes Policy-Exportformat.' };
  }

  let candidate: unknown = null;
  if (raw.accessPolicy !== undefined) {
    if (!isPlainRecord(raw.accessPolicy)) {
      return { valid: false, error: 'Feld "accessPolicy" ist ungueltig.' };
    }
    candidate = raw.accessPolicy;
  } else if (
    raw.scopeMode !== undefined ||
    raw.shared !== undefined ||
    raw.updates !== undefined ||
    raw.install !== undefined ||
    typeof raw.enabled === 'boolean'
  ) {
    candidate = raw;
  } else {
    return { valid: false, error: 'Keine gueltige Zugriffsrichtlinie in der JSON-Datei gefunden.' };
  }

  return {
    valid: true,
    accessPolicy: normalizeAccessPolicy(candidate),
  };
}

function escapeRegExp(text: string): string {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchGlobCaseInsensitive(pattern: string, candidate: string): boolean {
  const cleanPattern = String(pattern || '').trim();
  const cleanCandidate = String(candidate || '').trim();
  if (!cleanPattern || !cleanCandidate) return false;
  const regexBody = cleanPattern.split('*').map(escapeRegExp).join('.*');
  const re = new RegExp(`^${regexBody}$`, 'i');
  return re.test(cleanCandidate);
}

function collectPackageIds(pkg: PolicyPackageSubject): Set<string> {
  const ids = new Set<string>();
  const addId = (val: unknown): void => {
    const clean = String(val || '')
      .trim()
      .toLowerCase();
    if (clean) ids.add(clean);
  };

  addId(pkg.packageId);
  addId(pkg.wingetId);
  addId(pkg.linkedPackageId);

  const rawId = String(pkg.id || '').trim();
  const prefixedMatch = rawId.match(/^(?:remote:)?([a-z0-9_-]+):(.+)$/i);
  if (prefixedMatch && prefixedMatch[1].toLowerCase() !== 'archive') {
    addId(prefixedMatch[2]);
  }

  return ids;
}

function collectArchiveIds(pkg: PolicyPackageSubject): Set<string> {
  const ids = new Set<string>();
  const addId = (val: unknown): void => {
    const clean = String(val || '')
      .trim()
      .toLowerCase();
    if (clean) ids.add(clean);
  };

  addId(pkg.archiveItemId);
  const matchedArchive =
    pkg.matchedArchiveItem && typeof pkg.matchedArchiveItem === 'object'
      ? (pkg.matchedArchiveItem as { id?: unknown })
      : null;
  addId(matchedArchive?.id);

  const pm = String(pkg.packageManager || pkg.providerId || pkg.source || '')
    .trim()
    .toLowerCase();
  if (pkg.inArchive || pm === 'archive') {
    addId(pkg.refId);
    addId(pkg.id);
    addId(pkg.itemId);
  }

  return ids;
}

function collectProviders(pkg: PolicyPackageSubject): Set<string> {
  const providers = new Set<string>();
  const addProvider = (val: unknown): void => {
    const clean = String(val || '')
      .trim()
      .toLowerCase();
    if (clean) providers.add(clean);
  };

  addProvider(pkg.providerId);
  addProvider(pkg.source);
  addProvider(pkg.packageManager);

  if (pkg.inArchive === true) {
    providers.add('archive');
  }
  if (!pkg.packageManager && pkg.wingetId) {
    providers.add('winget');
  }

  return providers;
}

/**
 * Prueft, ob ein Paket auf einen Policy-Eintrag zutrifft.
 */
export function matchesPolicyEntry(
  pkg: PolicyPackageSubject | null | undefined,
  entry: PolicyEntry | null | undefined
): boolean {
  if (!pkg || typeof pkg !== 'object' || !entry || typeof entry !== 'object') return false;
  const cleanValue = String(entry.value || '').trim();
  if (!cleanValue) return false;
  const lowerValue = cleanValue.toLowerCase();

  if (entry.matchType === 'packageId') {
    return collectPackageIds(pkg).has(lowerValue);
  }

  if (entry.matchType === 'archiveId') {
    return collectArchiveIds(pkg).has(lowerValue);
  }

  if (entry.matchType === 'name') {
    const candidates = [pkg.name, pkg.itemName].map((v) => String(v || '').trim()).filter(Boolean);
    if (candidates.length === 0) return false;
    if (cleanValue.includes('*')) {
      return candidates.some((c) => matchGlobCaseInsensitive(cleanValue, c));
    }
    return candidates.some((c) => c.toLowerCase() === lowerValue);
  }

  if (entry.matchType === 'provider') {
    return collectProviders(pkg).has(lowerValue);
  }

  return false;
}

function findBestMatchingEntry(
  pkg: PolicyPackageSubject | null | undefined,
  entries: readonly PolicyEntry[] | undefined
): PolicyEntry | null {
  let best: PolicyEntry | null = null;
  let bestRank = -1;

  for (const entry of entries || []) {
    if (!matchesPolicyEntry(pkg, entry)) continue;
    const rank = MATCH_SPECIFICITY_RANK[entry.matchType] || 0;
    if (rank > bestRank) {
      best = entry;
      bestRank = rank;
    }
  }

  return best;
}

function tr(
  translateFn: TranslateFn | undefined,
  key: string,
  params: Record<string, unknown>,
  fallback: string
): string {
  if (typeof translateFn === 'function') {
    const translated = translateFn(key, params);
    if (typeof translated === 'string' && translated && translated !== key) {
      return translated;
    }
  }
  return fallback;
}

function evaluateRuleSet(
  pkg: PolicyPackageSubject | null | undefined,
  effectiveAction: PolicyAction,
  ruleSet: PolicyRuleSet,
  ruleSetKey: Exclude<PolicyRuleSetKey, 'separate'>,
  t: TranslateFn | undefined = undefined
): PolicyEvaluationResult {
  const matchedEntry = findBestMatchingEntry(pkg, ruleSet.entries);

  if (ruleSet.listType === 'whitelist' && !matchedEntry) {
    return {
      allowed: false,
      visible: false,
      executionMode: ruleSet.defaultExecutionMode,
      silentOnly: ruleSet.defaultExecutionMode === 'silent-only',
      adwareConflict: false,
      blockedByAdwareConflict: false,
      matchedEntry: null,
      ruleSetKey,
      listType: 'whitelist',
      reason: 'not-in-whitelist',
      error: tr(
        t,
        'policy.errorNotInWhitelist',
        {},
        'Durch Zugriffsrichtlinie blockiert: Dieses Programm steht nicht auf der Whitelist.'
      ),
    };
  }

  if (ruleSet.listType === 'blacklist' && matchedEntry) {
    return {
      allowed: false,
      visible: false,
      executionMode: ruleSet.defaultExecutionMode,
      silentOnly: ruleSet.defaultExecutionMode === 'silent-only',
      adwareConflict: false,
      blockedByAdwareConflict: false,
      matchedEntry,
      ruleSetKey,
      listType: 'blacklist',
      reason: 'in-blacklist',
      error: tr(
        t,
        'policy.errorInBlacklist',
        {},
        'Durch Zugriffsrichtlinie blockiert: Dieses Programm steht auf der Blacklist.'
      ),
    };
  }

  const executionMode: PolicyExecutionMode =
    matchedEntry && matchedEntry.executionMode !== 'inherit'
      ? matchedEntry.executionMode
      : ruleSet.defaultExecutionMode;
  const silentOnly = executionMode === 'silent-only';

  const isInteractiveRequired =
    normalizeInstallMode(pkg?.installMode) === 'interactive-required' ||
    Boolean(pkg?.interactiveRequired) ||
    Boolean(pkg?.adwareProtected);
  const adwareConflict = Boolean(silentOnly && isInteractiveRequired);

  if (adwareConflict) {
    const error = tr(
      t,
      'policy.errorAdwareConflict',
      {},
      'Ausführung blockiert: Richtlinie erzwingt "Nur Silent", aber dieses Programm ist durch den Adware-Schutz (Immer Interaktiv) geschützt. Eine stille Installation wird aus Sicherheitsgründen verhindert.'
    );
    return {
      allowed: effectiveAction === 'view',
      visible: true,
      executionMode: 'silent-only',
      silentOnly: true,
      adwareConflict: true,
      blockedByAdwareConflict: true,
      matchedEntry,
      ruleSetKey,
      listType: ruleSet.listType,
      reason: 'adware-silent-conflict',
      error,
    };
  }

  return {
    allowed: true,
    visible: true,
    executionMode,
    silentOnly,
    adwareConflict: false,
    blockedByAdwareConflict: false,
    matchedEntry,
    ruleSetKey,
    listType: ruleSet.listType,
    reason: 'allowed',
    error: '',
  };
}

/**
 * Bewertet Sichtbarkeit, Ausfuehrbarkeit und Silent-Zwang eines Pakets anhand der Zugriffsrichtlinie.
 */
export function evaluatePackagePolicy(
  pkg: PolicyPackageSubject | null | undefined,
  action: PolicyAction = 'view',
  policy: unknown = null,
  isAdmin = false,
  { t = undefined }: PolicyEvaluationOptions = {}
): PolicyEvaluationResult {
  const normalizedPolicy = normalizeAccessPolicy(policy);

  if (!normalizedPolicy.enabled) {
    return {
      allowed: true,
      visible: true,
      executionMode: 'allow-interactive',
      silentOnly: false,
      adwareConflict: false,
      blockedByAdwareConflict: false,
      matchedEntry: null,
      ruleSetKey: null,
      listType: 'none',
      reason: 'policy-disabled',
      error: '',
    };
  }

  if (isAdmin && !normalizedPolicy.applyToAdmin) {
    return {
      allowed: true,
      visible: true,
      executionMode: 'allow-interactive',
      silentOnly: false,
      adwareConflict: false,
      blockedByAdwareConflict: false,
      matchedEntry: null,
      ruleSetKey: null,
      listType: 'none',
      reason: 'admin-bypass',
      error: '',
    };
  }

  const effectiveAction: PolicyAction = action === 'update' || action === 'install' ? action : 'view';

  if (normalizedPolicy.scopeMode === 'shared') {
    return evaluateRuleSet(pkg, effectiveAction, normalizedPolicy.shared, 'shared', t);
  }

  if (effectiveAction === 'update') {
    return evaluateRuleSet(pkg, 'update', normalizedPolicy.updates, 'updates', t);
  }

  if (effectiveAction === 'install') {
    return evaluateRuleSet(pkg, 'install', normalizedPolicy.install, 'install', t);
  }

  const upd = evaluateRuleSet(pkg, 'update', normalizedPolicy.updates, 'updates', t);
  const inst = evaluateRuleSet(pkg, 'install', normalizedPolicy.install, 'install', t);

  if (!upd.visible && !inst.visible) {
    return {
      ...upd,
      allowed: false,
      visible: false,
      ruleSetKey: 'separate',
    };
  }

  const primary = pkg?.isInstalled && upd.visible ? upd : inst.visible ? inst : upd;
  return {
    ...primary,
    visible: true,
    allowed: true,
  };
}

/**
 * Prueft, ob sich zwei Zugriffsrichtlinien nach Normalisierung inhaltlich unterscheiden.
 */
export function hasAccessPolicyChanges(savedPolicy: unknown, draftPolicy: unknown): boolean {
  return JSON.stringify(normalizeAccessPolicy(savedPolicy)) !== JSON.stringify(normalizeAccessPolicy(draftPolicy));
}
