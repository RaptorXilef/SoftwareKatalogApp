/**
 * Reine Merge-, Filter- und Konfliktregeln fuer die sichere, automatische
 * Anreicherung von `_metadata/meta.json` im Archiv (Zero-Maintenance-Sync).
 *
 * Schutzgarantien:
 * - Ueberschreibt niemals manuell gesetzte Felder (`name`, `wingetId`, `packageManager`,
 *   `packageId`, `customScraper`, `webVersionUrl`, `downloadUrl`, `origin: 'manual'`).
 * - Laesst niemals unsichere `suggested`-Bindings in `meta.json` gelangen.
 * - Uebernimmt Auto-Resolver-Treffer erst ab hoher Sicherheit (`>= 0.90` oder exaktem MSI-Match).
 * - Erkennt echte inhaltliche Aenderungen ohne Timestamp-Rauschen (`checkedAt`, `rejectedAt`).
 */

import {
  deriveManualBindingsFromItem,
  hasProductEditionOrTrackConflict,
  isBindingRejected,
  isGenericInstallerLabel,
  mergeProviderBindings,
  normalizeProductNameForMatch,
  normalizeProviderBinding,
  normalizeRejectedBindings,
  type ProviderBinding,
  type ProviderBindingLike,
  type RejectedBinding,
  type RejectedBindingLike,
} from './multi-provider-logic.ts';
import { normalizeProviderId } from './provider-lifecycle-logic.ts';
import { SCHEMA_VERSIONS } from './schema-validator.ts';

export const AUTO_ENRICH_MIN_CONFIDENCE = 0.9;
const MAX_MATCH_ALIASES = 12;

const CRYPTIC_ID_RE = /^(?:9[A-Z0-9]{11}|XP[A-Z0-9]{10,})$/i;
const RAW_GUID_RE = /^\{?[A-F0-9]{8}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{12}\}?$/i;
const NON_ARCHIVE_BINDING_PROVIDERS: ReadonlySet<string> = new Set(['archive', 'registry', 'msi']);

const READONLY_FS_CODES: ReadonlySet<string> = new Set(['EACCES', 'EROFS', 'EPERM']);
const OFFLINE_FS_CODES: ReadonlySet<string> = new Set([
  'ENOENT',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENOTFOUND',
  'ENOTDIR',
  'EIO',
  'ETIMEDOUT',
]);

export type MetaEnrichmentSource = 'cross-learn' | 'auto-resolver' | 'detail-modal';

interface MetaLegacyFallback {
  packageManager?: string;
  packageId?: string;
  wingetId?: string;
  webSourceType?: string;
}

export interface MetaEnrichmentInput {
  source?: MetaEnrichmentSource;
  fallbackDisplayName?: string | null;
  detectedName?: string | null;
  matchAliases?: readonly (string | null | undefined)[] | null;
  providerBindings?: readonly (ProviderBindingLike | null | undefined)[] | null;
  rejectedBindings?: readonly (RejectedBindingLike | null | undefined)[] | null;
  replaceRejectedBindings?: boolean;
  pinnedProvider?: string | null | undefined;
  exactMsiMatch?: boolean;
  legacyFallback?: MetaLegacyFallback | null;
}

export interface MetaEnrichmentResult {
  meta: Record<string, unknown>;
  changed: boolean;
  changedFields: string[];
  localOnlyBindings: ProviderBinding[];
}

export type ArchiveWriteErrorKind = 'readonly' | 'offline' | 'other';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getFsErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code.toUpperCase();
  }
  return '';
}

/**
 * Klassifiziert Dateisystem-/NAS-Schreibfehler fuer geordnetes Logging und lokalen Cache-Fallback.
 */
export function classifyArchiveWriteError(err: unknown): ArchiveWriteErrorKind {
  const code = getFsErrorCode(err);
  if (READONLY_FS_CODES.has(code)) return 'readonly';
  if (OFFLINE_FS_CODES.has(code)) return 'offline';
  return 'other';
}

function isCrypticOrGuidLabel(value: string): boolean {
  return CRYPTIC_ID_RE.test(value) || RAW_GUID_RE.test(value);
}

/**
 * Wandelt einen technischen Ordnernamen in einen lesbaren Anzeigenamen um
 * (ersetzt Unterstriche "_" durch Leerzeichen, fasst Mehrfach-Leerzeichen zusammen und trimmt).
 * Bindestriche und Sonderzeichen bleiben erhalten (z. B. "7-Zip", "Notepad++", "Wi-Fi_Analyzer" -> "Wi-Fi Analyzer").
 */
export function formatFolderNameAsDisplayName(folderName: unknown): string {
  const raw = String(folderName || '').trim();
  if (!raw) return '';
  return raw.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Bereinigt einen automatisch erkannten Produkt-/Anzeigenamen und verwirft
 * generische Installer-Labels, reine Versionsnummern, GUIDs und Store-IDs.
 */
export function normalizeDetectedName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean || clean.length < 2) return '';
  if (isGenericInstallerLabel(clean) || isCrypticOrGuidLabel(clean)) return '';
  return clean;
}

/**
 * Normalisiert und dedupliziert `matchAliases` deterministisch (bestehende Reihenfolge bleibt erhalten).
 */
export function normalizeMatchAliases(
  existing: unknown,
  incoming: readonly unknown[] | null | undefined = [],
  {
    excludeNames = [],
    referenceName = '',
    maxAliases = MAX_MATCH_ALIASES,
  }: {
    excludeNames?: readonly unknown[];
    referenceName?: string;
    maxAliases?: number;
  } = {}
): string[] {
  const out: string[] = [];
  const seenExactLower = new Set<string>();
  const seenMatchKeys = new Set<string>();

  const excludedMatchKeys = new Set<string>();
  for (const rawExcl of excludeNames) {
    const key = normalizeProductNameForMatch(rawExcl);
    if (key) excludedMatchKeys.add(key);
  }

  const pushAlias = (raw: unknown, isIncoming: boolean): void => {
    if (out.length >= maxAliases) return;
    const clean = normalizeDetectedName(raw);
    if (!clean) return;
    const lower = clean.toLowerCase();
    const matchKey = normalizeProductNameForMatch(clean);
    if (!matchKey || matchKey.length < 2) return;
    if (seenExactLower.has(lower) || seenMatchKeys.has(matchKey)) return;

    if (isIncoming) {
      if (excludedMatchKeys.has(matchKey)) return;
      if (referenceName && !isGenericInstallerLabel(referenceName)) {
        if (hasProductEditionOrTrackConflict(referenceName, clean)) return;
      }
    }

    seenExactLower.add(lower);
    seenMatchKeys.add(matchKey);
    out.push(clean);
  };

  if (Array.isArray(existing)) {
    for (const entry of existing) {
      pushAlias(entry, false);
    }
  }
  if (Array.isArray(incoming)) {
    for (const entry of incoming) {
      pushAlias(entry, true);
    }
  }

  return out;
}

/**
 * Trennt eingehende Provider-Bindings in archivfaehige (sicher verifizierte) Bindings
 * und rein lokale Bindings (z. B. `suggested` oder Auto-Treffer unter `0.90`).
 */
function filterArchiveEligibleBindings(
  bindings: readonly (ProviderBindingLike | null | undefined)[] | null | undefined,
  {
    source = 'auto-resolver',
    exactMsiMatch = false,
  }: {
    source?: MetaEnrichmentSource;
    exactMsiMatch?: boolean;
  } = {}
): { eligible: ProviderBinding[]; localOnly: ProviderBinding[] } {
  const eligible: ProviderBinding[] = [];
  const localOnly: ProviderBinding[] = [];

  for (const raw of Array.isArray(bindings) ? bindings : []) {
    const normalized = normalizeProviderBinding(raw);
    if (!normalized) continue;
    if (NON_ARCHIVE_BINDING_PROVIDERS.has(normalized.provider)) continue;

    // Unsichere Vorschlaege (`suggested`) duerfen NIEMALS ins Archiv geschrieben werden
    if (normalized.origin === 'suggested') {
      localOnly.push(normalized);
      continue;
    }

    if (normalized.origin === 'manual') {
      eligible.push(normalized);
      continue;
    }

    if (normalized.origin === 'installed') {
      if (normalized.confidence >= AUTO_ENRICH_MIN_CONFIDENCE) {
        eligible.push(normalized);
      } else {
        localOnly.push(normalized);
      }
      continue;
    }

    // origin === 'auto'
    if (normalized.confidence >= AUTO_ENRICH_MIN_CONFIDENCE || (source === 'auto-resolver' && exactMsiMatch)) {
      eligible.push(normalized);
    } else {
      localOnly.push(normalized);
    }
  }

  return { eligible, localOnly };
}

function bindingKey(binding: Pick<ProviderBinding, 'provider' | 'packageId'>): string {
  return `${binding.provider}:${binding.packageId.toLowerCase()}`;
}

function rejectedKey(entry: Pick<RejectedBinding, 'provider' | 'packageId'>): string {
  return `${entry.provider}:${entry.packageId.toLowerCase()}`;
}

function isSubstantivelySameBinding(a: ProviderBinding, b: ProviderBinding): boolean {
  return (
    a.provider === b.provider &&
    a.packageId === b.packageId &&
    a.latestVersion === b.latestVersion &&
    a.installedViaThisProvider === b.installedViaThisProvider &&
    a.confidence === b.confidence &&
    a.origin === b.origin
  );
}

/**
 * Stabilisiert Timestamps (`checkedAt` / `rejectedAt`), damit wiederholte Scans
 * ohne inhaltliche Aenderung keine unnoetigen NAS-Dateischreibvorgaenge ausloesen.
 */
function stabilizeBindingTimestamps(
  existingBindings: readonly ProviderBinding[],
  mergedBindings: readonly ProviderBinding[]
): ProviderBinding[] {
  const existingByKey = new Map<string, ProviderBinding>();
  for (const b of existingBindings) {
    existingByKey.set(bindingKey(b), b);
  }
  return mergedBindings.map((next) => {
    const prev = existingByKey.get(bindingKey(next));
    if (prev && isSubstantivelySameBinding(prev, next)) {
      return { ...next, checkedAt: prev.checkedAt };
    }
    return next;
  });
}

function stabilizeRejectedTimestamps(
  existingRejected: readonly RejectedBinding[],
  mergedRejected: readonly RejectedBinding[]
): RejectedBinding[] {
  const existingByKey = new Map<string, RejectedBinding>();
  for (const r of existingRejected) {
    existingByKey.set(rejectedKey(r), r);
  }
  return mergedRejected.map((next) => {
    const prev = existingByKey.get(rejectedKey(next));
    if (prev) {
      return { ...prev };
    }
    return next;
  });
}

function canonicalizeBindingsForCompare(bindings: readonly ProviderBinding[]): string {
  const normalized = bindings
    .map((b) => ({
      provider: b.provider,
      packageId: b.packageId,
      latestVersion: b.latestVersion,
      installedViaThisProvider: b.installedViaThisProvider,
      confidence: b.confidence,
      origin: b.origin,
    }))
    .sort((a, b) => bindingKey(a).localeCompare(bindingKey(b)));
  return JSON.stringify(normalized);
}

function canonicalizeRejectedForCompare(rejected: readonly RejectedBinding[]): string {
  const normalized = rejected
    .map((r) => ({
      provider: r.provider,
      packageId: r.packageId.toLowerCase(),
    }))
    .sort((a, b) => `${a.provider}:${a.packageId}`.localeCompare(`${b.provider}:${b.packageId}`));
  return JSON.stringify(normalized);
}

function hasCustomScraperOrManualWeb(meta: Record<string, unknown>): boolean {
  if (meta.customScraper && typeof meta.customScraper === 'object') return true;
  if (typeof meta.customScraper === 'string' && meta.customScraper.trim().length > 0) return true;
  const webType = typeof meta.webSourceType === 'string' ? meta.webSourceType.trim().toLowerCase() : '';
  const webUrl = typeof meta.webVersionUrl === 'string' ? meta.webVersionUrl.trim() : '';
  return Boolean(webUrl && (webType === 'web' || webType === 'github'));
}

/**
 * Fuehrt bestehende `_metadata/meta.json`-Daten non-destruktiv und konfliktgeschuetzt
 * mit neuen Anreicherungsdaten zusammen.
 *
 * Gibt `changed: false` zurueck, wenn keine echte inhaltliche Aenderung vorliegt
 * (Timestamp-Rauschen in `checkedAt` / `rejectedAt` wird ignoriert).
 */
export function mergeEnrichedMetaJson(
  existingMeta: Record<string, unknown> | null | undefined,
  enrichment: MetaEnrichmentInput = {}
): MetaEnrichmentResult {
  const base: Record<string, unknown> = isPlainObject(existingMeta) ? { ...existingMeta } : {};
  const source: MetaEnrichmentSource = enrichment.source || 'auto-resolver';
  const existingName = typeof base.name === 'string' ? base.name.trim() : '';
  const fallbackDisplayName =
    !existingName && enrichment.fallbackDisplayName
      ? formatFolderNameAsDisplayName(enrichment.fallbackDisplayName)
      : '';
  const effectiveName = existingName || fallbackDisplayName;

  // 1. Bestehende Bindings und Ablehnungen sauber normalisieren (ohne `suggested` aus Altbestaenden)
  const existingRawBindings = Array.isArray(base.providerBindings) ? base.providerBindings : [];
  const existingCleanBindings: ProviderBinding[] = [];
  let hadLeakedSuggestedInExisting = false;
  for (const raw of existingRawBindings) {
    const norm = normalizeProviderBinding(raw);
    if (!norm) continue;
    if (norm.origin === 'suggested') {
      hadLeakedSuggestedInExisting = true;
      continue;
    }
    existingCleanBindings.push(norm);
  }
  const existingRejected = normalizeRejectedBindings(base.rejectedBindings);

  // 2. Rejected Bindings berechnen (nur detail-modal darf Ablehnungen entfernen oder ersetzen)
  const incomingRejected = normalizeRejectedBindings(enrichment.rejectedBindings);
  const nextRejectedRaw =
    source === 'detail-modal' && enrichment.replaceRejectedBindings
      ? incomingRejected
      : normalizeRejectedBindings([...existingRejected, ...incomingRejected]);
  const nextRejected = stabilizeRejectedTimestamps(existingRejected, nextRejectedRaw);

  // 3. Manuelle Bindings (explizit + Legacy-Felder) als harte Schutzbarriere ermitteln
  const derivedManual = deriveManualBindingsFromItem(base);
  const manualByProvider = new Map<string, string>();
  for (const b of [...derivedManual, ...existingCleanBindings]) {
    if (b.origin === 'manual') {
      manualByProvider.set(b.provider, b.packageId.toLowerCase());
    }
  }

  // 4. Eingehende Bindings filtern (suggested & zu niedrige Auto-Confidence -> localOnlyBindings)
  const { eligible: incomingEligibleRaw, localOnly } = filterArchiveEligibleBindings(enrichment.providerBindings, {
    source,
    exactMsiMatch: Boolean(enrichment.exactMsiMatch),
  });

  // Konflikte mit bestehenden manuellen Bindings und rejectedBindings strikt blockieren
  const safeIncoming: ProviderBinding[] = [];
  for (const b of incomingEligibleRaw) {
    if (b.origin !== 'manual' && isBindingRejected(b.provider, b.packageId, nextRejected)) {
      continue;
    }
    if (b.origin !== 'manual' && manualByProvider.has(b.provider)) {
      const manualPid = manualByProvider.get(b.provider);
      if (manualPid && manualPid !== b.packageId.toLowerCase()) {
        continue;
      }
    }
    safeIncoming.push(b);
  }

  // Bei Ablehnung im Detail-Modal nicht-manuelle Bindings entfernen, die nun abgelehnt sind
  const filteredExistingBindings =
    source === 'detail-modal'
      ? existingCleanBindings.filter(
          (b) => b.origin === 'manual' || !isBindingRejected(b.provider, b.packageId, nextRejected)
        )
      : existingCleanBindings;

  const mergedBindingsRaw = mergeProviderBindings(filteredExistingBindings, safeIncoming, {
    rejectedBindings: nextRejected,
  });
  const nextBindings = stabilizeBindingTimestamps(existingCleanBindings, mergedBindingsRaw);

  // 5. `detectedName` non-destruktiv aktualisieren (ueberschreibt niemals `name`)
  const existingDetectedName = normalizeDetectedName(base.detectedName);
  const incomingDetectedName = normalizeDetectedName(enrichment.detectedName);
  let nextDetectedName = existingDetectedName;
  if (incomingDetectedName) {
    const conflictsWithName =
      Boolean(effectiveName) &&
      !isGenericInstallerLabel(effectiveName) &&
      hasProductEditionOrTrackConflict(effectiveName, incomingDetectedName);
    if (!conflictsWithName) {
      if (!existingDetectedName) {
        nextDetectedName = incomingDetectedName;
      } else if (source === 'cross-learn' || source === 'detail-modal') {
        nextDetectedName = incomingDetectedName;
      }
    }
  }

  // 6. `matchAliases` dedupliziert und normalisiert zusammenfuehren
  const existingAliases = normalizeMatchAliases(base.matchAliases, []);
  const candidateAliases: unknown[] = [...(Array.isArray(enrichment.matchAliases) ? enrichment.matchAliases : [])];
  if (incomingDetectedName) {
    candidateAliases.push(incomingDetectedName);
  }
  const nextAliases = normalizeMatchAliases(existingAliases, candidateAliases, {
    excludeNames: effectiveName ? [effectiveName] : [],
    referenceName: effectiveName,
  });

  // 7. `pinnedProvider` nur durch explizite Detail-Modal-Aktion aendern
  const hadExplicitPinnedField = Object.hasOwn(base, 'pinnedProvider');
  const existingPinned =
    typeof base.pinnedProvider === 'string' && base.pinnedProvider.trim()
      ? normalizeProviderId(base.pinnedProvider)
      : null;
  let nextPinned = existingPinned;
  let pinnedChanged = false;
  if (source === 'detail-modal' && enrichment.pinnedProvider !== undefined) {
    const cleanPin = enrichment.pinnedProvider ? normalizeProviderId(enrichment.pinnedProvider) : null;
    if (cleanPin !== existingPinned) {
      nextPinned = cleanPin;
      pinnedChanged = true;
    }
  }

  // 8. Legacy-Fallback (nur bei expliziter Detail-Modal-Bestaetigung und wenn noch kein manuelles Mapping existiert)
  const legacyUpdates: Record<string, string> = {};
  if (source === 'detail-modal' && enrichment.legacyFallback && !hasCustomScraperOrManualWeb(base)) {
    const existingPkgId = typeof base.packageId === 'string' ? base.packageId.trim() : '';
    const existingWingetId = typeof base.wingetId === 'string' ? base.wingetId.trim() : '';
    if (!existingPkgId && !existingWingetId) {
      const fbPm = normalizeProviderId(enrichment.legacyFallback.packageManager || '');
      const fbPid = String(enrichment.legacyFallback.packageId || '').trim();
      if (fbPm && fbPid) {
        legacyUpdates.packageManager = fbPm;
        legacyUpdates.packageId = fbPid;
        if (fbPm === 'winget') {
          legacyUpdates.wingetId = fbPid;
          legacyUpdates.webSourceType = 'winget';
        } else if (!base.webSourceType || base.webSourceType === 'none') {
          legacyUpdates.webSourceType = 'provider';
        }
      }
    }
  }

  // 9. Echte inhaltliche Aenderungen erkennen (ohne Timestamp-Rauschen!)
  const changedFields: string[] = [];

  if (!existingName && fallbackDisplayName) {
    changedFields.push('name');
  }
  if (nextDetectedName !== existingDetectedName) {
    changedFields.push('detectedName');
  }
  if (JSON.stringify(existingAliases) !== JSON.stringify(nextAliases)) {
    changedFields.push('matchAliases');
  }
  if (
    hadLeakedSuggestedInExisting ||
    canonicalizeBindingsForCompare(existingCleanBindings) !== canonicalizeBindingsForCompare(nextBindings)
  ) {
    changedFields.push('providerBindings');
  }
  if (canonicalizeRejectedForCompare(existingRejected) !== canonicalizeRejectedForCompare(nextRejected)) {
    changedFields.push('rejectedBindings');
  }
  if (pinnedChanged) {
    changedFields.push('pinnedProvider');
  }
  for (const [k, v] of Object.entries(legacyUpdates)) {
    if (base[k] !== v) {
      changedFields.push(k);
    }
  }

  if (changedFields.length === 0) {
    return {
      meta: base,
      changed: false,
      changedFields: [],
      localOnlyBindings: localOnly,
    };
  }

  const nextMeta: Record<string, unknown> = {
    ...base,
    ...(fallbackDisplayName && !existingName ? { name: fallbackDisplayName } : {}),
    schemaVersion: SCHEMA_VERSIONS.meta,
    ...legacyUpdates,
  };

  if (nextDetectedName) {
    nextMeta.detectedName = nextDetectedName;
  }
  if (nextAliases.length > 0 || Array.isArray(base.matchAliases)) {
    nextMeta.matchAliases = nextAliases;
  }
  if (nextBindings.length > 0 || Array.isArray(base.providerBindings)) {
    nextMeta.providerBindings = nextBindings;
  }
  if (nextRejected.length > 0 || Array.isArray(base.rejectedBindings)) {
    nextMeta.rejectedBindings = nextRejected;
  }
  if (pinnedChanged || hadExplicitPinnedField) {
    nextMeta.pinnedProvider = nextPinned;
  }

  return {
    meta: nextMeta,
    changed: true,
    changedFields,
    localOnlyBindings: localOnly,
  };
}
