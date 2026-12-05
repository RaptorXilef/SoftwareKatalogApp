/**
 * Reine Bewertungs-, Priorisierungs- und Vollstaendigkeitslogik fuer das
 * automatische Ordner-Onboarding ("Softwareordner hinzufuegen").
 *
 * 0 Node-/Electron-Imports - nutzbar in Main, Renderer und Unit-Tests.
 */

import { formatFolderNameAsDisplayName, normalizeDetectedName } from './meta-enrichment-logic.ts';
import {
  type ArchiveCandidateTarget,
  type BinaryFingerprint,
  extractEditionTokens,
  extractMajorVersionTrack,
  hasProductEditionOrTrackConflict,
  isBindingRejected,
  isGenericInstallerLabel,
  normalizeProductNameForMatch,
  normalizePublisherForMatch,
  normalizeRejectedBindings,
  type ProviderBindingLike,
  type RejectedBindingLike,
  scoreArchiveCandidateMatch,
} from './multi-provider-logic.ts';
import { normalizeProviderId, normalizeProviderPriority } from './provider-lifecycle-logic.ts';

const ONBOARDING_HIGH_CONFIDENCE_THRESHOLD = 0.9;
const ONBOARDING_PLAUSIBLE_MIN_SCORE = 0.52;
const ONBOARDING_LEADING_MATCH_THRESHOLD = 0.6;
const ONBOARDING_AMBIGUITY_MARGIN = 0.06;
const DEFAULT_MAX_CANDIDATES = 10;

const NON_ONLINE_ONBOARDING_PROVIDERS: ReadonlySet<string> = new Set(['archive', 'msi', 'registry']);

type OnboardingDecisionStatus = 'auto-complete' | 'needs-selection' | 'not-found';

export interface OnboardingSearchCandidateInput {
  providerId?: string | null;
  provider?: string | null;
  packageManager?: string | null;
  providerName?: string | null;
  packageId?: string | null;
  id?: string | null;
  name?: string | null;
  version?: string | null;
  publisher?: string | null;
  description?: string | null;
  shortDescription?: string | null;
  homepage?: string | null;
  moniker?: string | null;
  productCode?: string | null;
  upgradeCode?: string | null;
}

export interface OnboardingSecondaryBinding {
  provider: string;
  providerName: string;
  packageId: string;
  version: string | null;
  confidence: number;
  reasons: string[];
}

export interface OnboardingCandidate {
  id: string;
  name: string;
  primaryProvider: string;
  primaryProviderName: string;
  packageId: string;
  version: string | null;
  publisher: string;
  shortDescription: string;
  homepage: string;
  confidence: number;
  priorityRank: number;
  reasons: string[];
  exactMsiMatch: boolean;
  secondaryBindings: OnboardingSecondaryBinding[];
}

export interface EvaluateFolderOnboardingParams {
  folderName: string;
  displayName?: string | null;
  binaryFingerprint?: BinaryFingerprint | null;
  detectedName?: string | null;
  matchAliases?: readonly (string | null | undefined)[] | null;
  searchNames?: readonly (string | null | undefined)[] | null;
  providerPriority?: readonly string[] | null;
  enabledProviders?: readonly string[] | null;
  resultsByProvider?: Readonly<Record<string, readonly OnboardingSearchCandidateInput[] | undefined>> | null;
  providerNames?: Readonly<Record<string, string | undefined>> | null;
  rejectedBindings?: readonly (RejectedBindingLike | null | undefined)[] | null;
  maxCandidates?: number;
}

export interface EvaluateFolderOnboardingResult {
  status: OnboardingDecisionStatus;
  displayName: string;
  winner: OnboardingCandidate | null;
  candidates: OnboardingCandidate[];
  priorityOrder: string[];
}

export interface OnboardingCompletenessInput {
  packageManager?: string | null;
  packageId?: string | null;
  wingetId?: string | null;
  providerBindings?: readonly (ProviderBindingLike | null | undefined)[] | null;
  description?: string | null;
  links?: ReadonlyArray<{ label?: string; url?: string }> | Readonly<Record<string, string | undefined>> | null;
  homepage?: string | null;
  tags?: readonly string[] | null;
  subCategories?: readonly string[] | null;
  pcDetected?: boolean;
  autoPaths?: readonly string[] | null;
  installPaths?: readonly string[] | null;
  isInstalled?: boolean;
  detectedName?: string | null;
}

type MissingOnboardingField = 'provider' | 'description' | 'homepage' | 'pcDetection';

export interface OnboardingCompletenessReport {
  missing: boolean;
  missingFields: MissingOnboardingField[];
  hasProviderBinding: boolean;
  hasDescription: boolean;
  hasHomepage: boolean;
  hasPcDetection: boolean;
}

interface ScoredCandidateInternal {
  provider: string;
  providerName: string;
  packageId: string;
  name: string;
  normName: string;
  compactName: string;
  version: string | null;
  publisher: string;
  normPublisher: string;
  shortDescription: string;
  homepage: string;
  score: number;
  autoEligible: boolean;
  exactMsiMatch: boolean;
  priorityRank: number;
  reasons: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function compactNormalized(norm: string): string {
  return norm.replace(/\s+/g, '');
}

function tokenizeNormalized(norm: string): string[] {
  return norm
    .split(/\s+/)
    .map((tok) => tok.trim())
    .filter(Boolean);
}

function tokenJaccard(tokensA: readonly string[], tokensB: readonly string[]): number {
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const tok of setA) {
    if (setB.has(tok)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function areNormalizedPublishersCompatible(normA: string, normB: string): boolean {
  if (!normA || !normB) return true;
  if (normA === normB) return true;
  if (normA.includes(normB) || normB.includes(normA)) return true;
  const tokA = new Set(normA.split(' '));
  const tokB = normB.split(' ');
  return tokB.some((t) => t.length >= 3 && tokA.has(t));
}

function extractIdParts(packageId: string): { pubSegment: string; prodSegment: string; fullIdNorm: string } {
  const raw = String(packageId || '').trim();
  if (!raw) return { pubSegment: '', prodSegment: '', fullIdNorm: '' };
  const parts = raw.split(/[./:]/).filter(Boolean);
  const fullIdNorm = normalizeProductNameForMatch(parts.join(' '));
  if (parts.length >= 2) {
    return {
      pubSegment: normalizePublisherForMatch(parts[0]),
      prodSegment: normalizeProductNameForMatch(parts.slice(1).join(' ')),
      fullIdNorm,
    };
  }
  return {
    pubSegment: '',
    prodSegment: normalizeProductNameForMatch(raw),
    fullIdNorm,
  };
}

function cleanShortDescription(rawDesc: unknown, rawShort: unknown): string {
  const text = String(rawShort || rawDesc || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  return text.length > 160 ? `${text.slice(0, 157).trim()}...` : text;
}

/**
 * Erzeugt bis zu zwei priorisierte Suchbegriffe fuer das Ordner-Onboarding:
 * 1. Bereinigter Ordnername (Leerzeichen statt `_`)
 * 2. Optional Binary-Fingerprint ProductName oder erkannter Produktname (falls nicht generisch und abweichend)
 */
export function buildOnboardingSearchQueries({
  folderName = '',
  displayName = '',
  binaryFingerprint = null,
  detectedName = '',
}: {
  folderName?: string | null;
  displayName?: string | null;
  binaryFingerprint?: BinaryFingerprint | null;
  detectedName?: string | null;
} = {}): string[] {
  const cleanedDisplay = formatFolderNameAsDisplayName(displayName || folderName);
  const rawCandidates = [cleanedDisplay, binaryFingerprint?.productName, detectedName];

  const seenNorm = new Set<string>();
  const queries: string[] = [];
  for (const raw of rawCandidates) {
    const clean = String(raw || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean || clean.length < 2 || isGenericInstallerLabel(clean)) continue;
    const norm = normalizeProductNameForMatch(clean);
    if (!norm || norm.length < 2 || seenNorm.has(norm)) continue;
    seenNorm.add(norm);
    queries.push(clean.length <= 60 ? clean : clean.slice(0, 60).trim());
    if (queries.length >= 2) break;
  }

  return queries;
}

/**
 * Prueft, ob eine bereits existierende `_metadata/meta.json` kuratierte manuelle
 * Zuordnungen oder Metadaten enthaelt und daher das interaktive Onboarding ueberspringen soll.
 */
export function hasCuratedMetaJson(existingMeta: Record<string, unknown> | null | undefined, folderName = ''): boolean {
  if (!isPlainObject(existingMeta)) return false;

  const packageId = typeof existingMeta.packageId === 'string' ? existingMeta.packageId.trim() : '';
  const wingetId = typeof existingMeta.wingetId === 'string' ? existingMeta.wingetId.trim() : '';
  const webVersionUrl = typeof existingMeta.webVersionUrl === 'string' ? existingMeta.webVersionUrl.trim() : '';
  const hasCustomScraper = Boolean(
    (isPlainObject(existingMeta.customScraper) && Object.keys(existingMeta.customScraper).length > 0) ||
      (typeof existingMeta.customScraper === 'string' && existingMeta.customScraper.trim().length > 0)
  );
  if (packageId || wingetId || webVersionUrl || hasCustomScraper) {
    return true;
  }

  if (Array.isArray(existingMeta.providerBindings)) {
    const hasManualBinding = existingMeta.providerBindings.some(
      (entry) =>
        isPlainObject(entry) &&
        String(entry.origin || '')
          .trim()
          .toLowerCase() === 'manual' &&
        String(entry.packageId || '').trim().length > 0
    );
    if (hasManualBinding) return true;
  }

  const description = Array.isArray(existingMeta.description)
    ? existingMeta.description
        .map((d) => String(d || '').trim())
        .filter(Boolean)
        .join(' ')
    : typeof existingMeta.description === 'string'
      ? existingMeta.description.trim()
      : '';
  if (description.length > 0) return true;

  const category = typeof existingMeta.category === 'string' ? existingMeta.category.trim() : '';
  if (category.length > 0) return true;

  if (Array.isArray(existingMeta.tags) && existingMeta.tags.some((t) => typeof t === 'string' && t.trim().length > 0)) {
    return true;
  }

  if (isPlainObject(existingMeta.links)) {
    const hasLink = Object.values(existingMeta.links).some((v) => typeof v === 'string' && v.trim().length > 0);
    if (hasLink) return true;
  } else if (Array.isArray(existingMeta.links)) {
    const hasLink = existingMeta.links.some(
      (entry) => isPlainObject(entry) && typeof entry.url === 'string' && entry.url.trim().length > 0
    );
    if (hasLink) return true;
  }

  const metaName = typeof existingMeta.name === 'string' ? existingMeta.name.trim() : '';
  const rawFolder = String(folderName || '').trim();
  const cleanFolder = formatFolderNameAsDisplayName(rawFolder);
  if (metaName && rawFolder) {
    const lowerMeta = metaName.toLowerCase();
    if (lowerMeta !== rawFolder.toLowerCase() && lowerMeta !== cleanFolder.toLowerCase()) {
      return true;
    }
  }

  return false;
}

function buildEffectivePriorityOrder(
  providerPriority: readonly string[] | null | undefined,
  enabledProviders: readonly string[] | null | undefined,
  resultsByProvider: Readonly<Record<string, readonly OnboardingSearchCandidateInput[] | undefined>> | null | undefined
): string[] {
  const normalizedBase = normalizeProviderPriority(providerPriority, enabledProviders).filter(
    (id) => !NON_ONLINE_ONBOARDING_PROVIDERS.has(id)
  );
  const seen = new Set<string>(normalizedBase);
  const ordered = [...normalizedBase];

  if (resultsByProvider && typeof resultsByProvider === 'object') {
    for (const rawKey of Object.keys(resultsByProvider)) {
      const clean = normalizeProviderId(rawKey);
      if (!clean || NON_ONLINE_ONBOARDING_PROVIDERS.has(clean) || seen.has(clean)) continue;
      seen.add(clean);
      ordered.push(clean);
    }
  }
  return ordered;
}

function scoreSingleCandidate(
  target: ArchiveCandidateTarget,
  displayName: string,
  provider: string,
  providerName: string,
  priorityRank: number,
  cand: OnboardingSearchCandidateInput
): ScoredCandidateInternal | null {
  const packageId = String(cand.packageId || cand.id || '').trim();
  if (!packageId) return null;

  const rawName = String(cand.name || packageId).trim();
  if (!rawName || isGenericInstallerLabel(rawName)) return null;

  const fp = target.binaryFingerprint && typeof target.binaryFingerprint === 'object' ? target.binaryFingerprint : null;
  const primaryTargetName =
    (fp?.productName && !isGenericInstallerLabel(fp.productName) ? fp.productName : '') ||
    (target.detectedName && !isGenericInstallerLabel(target.detectedName) ? target.detectedName : '') ||
    displayName;

  if (!primaryTargetName || isGenericInstallerLabel(primaryTargetName)) return null;

  const targetNamesRaw = [
    displayName,
    fp?.productName,
    fp?.fileDescription,
    target.detectedName,
    ...(target.matchAliases || []),
    ...(target.searchNames || []),
  ].filter((n): n is string => Boolean(n && !isGenericInstallerLabel(n)));

  const archiveNames = new Set<string>();
  const compactArchiveNames = new Set<string>();
  for (const n of targetNamesRaw) {
    const norm = normalizeProductNameForMatch(n);
    if (norm.length >= 2 && !isGenericInstallerLabel(norm)) {
      archiveNames.add(norm);
      const compact = compactNormalized(norm);
      if (compact.length >= 2) compactArchiveNames.add(compact);
    }
  }
  if (archiveNames.size === 0) return null;

  const normDisplay = normalizeProductNameForMatch(displayName);
  const displayTokens = tokenizeNormalized(normDisplay);
  const targetEditions = extractEditionTokens(displayName);
  const fpEditions = fp?.productName ? extractEditionTokens(fp.productName) : new Set<string>();
  const hasExplicitTargetEdition = targetEditions.size > 0 || fpEditions.size > 0;
  const targetTrack = extractMajorVersionTrack(displayName) || extractMajorVersionTrack(fp?.productName || '');

  const candNormName = normalizeProductNameForMatch(rawName);
  const candCompactName = compactNormalized(candNormName);
  const candTokens = tokenizeNormalized(candNormName);
  const { pubSegment, prodSegment, fullIdNorm } = extractIdParts(packageId);
  const fullIdCompact = compactNormalized(fullIdNorm);
  const prodCompact = compactNormalized(prodSegment);
  const idTokens = tokenizeNormalized(fullIdNorm);
  const candMoniker = normalizeProductNameForMatch(cand.moniker || '');

  const publisher = String(cand.publisher || '').trim();
  const normPublisher = normalizePublisherForMatch(publisher || pubSegment);
  const version = typeof cand.version === 'string' && cand.version.trim() ? cand.version.trim() : null;
  const shortDescription = cleanShortDescription(cand.description, cand.shortDescription);
  const homepage = typeof cand.homepage === 'string' ? cand.homepage.trim() : '';

  const editionOrTrackConflict =
    hasProductEditionOrTrackConflict(primaryTargetName, rawName) ||
    hasProductEditionOrTrackConflict(displayName, rawName) ||
    hasProductEditionOrTrackConflict(primaryTargetName, packageId) ||
    hasProductEditionOrTrackConflict(displayName, packageId);

  if (editionOrTrackConflict) {
    // Wenn der Zielname explizit eine Edition/Spur nennt (z. B. "Google Chrome Beta", "Python 3.11"),
    // darf niemals eine abweichende Edition/Spur (z. B. stabiles "Google.Chrome") gematcht werden.
    if (hasExplicitTargetEdition || targetTrack !== null) {
      return null;
    }

    // Ohne explizite Edition im Ordnernamen (z. B. "Chrome" oder "Visual Studio"):
    // Editions-Varianten bleiben als Auswahl-Kandidaten (niemals auto-complete!) erhalten,
    // wenn alle Such-Tokens im Kandidaten vorkommen.
    const candTokenSet = new Set([...candTokens, ...idTokens]);
    const allQueryTokensPresent =
      displayTokens.length > 0 &&
      displayTokens.some((tok) => tok.length >= 3) &&
      displayTokens.every((tok) => candTokenSet.has(tok));
    if (!allQueryTokensPresent) {
      return null;
    }

    const jaccard = Math.max(tokenJaccard(displayTokens, candTokens), tokenJaccard(displayTokens, idTokens));
    const variantScore = Number(Math.min(0.68, 0.56 + jaccard * 0.16).toFixed(2));
    return {
      provider,
      providerName,
      packageId,
      name: rawName,
      normName: candNormName,
      compactName: candCompactName,
      version,
      publisher,
      normPublisher,
      shortDescription,
      homepage,
      score: variantScore,
      autoEligible: false,
      exactMsiMatch: false,
      priorityRank,
      reasons: ['edition-variant-candidate'],
    };
  }

  const baseScore = scoreArchiveCandidateMatch(target, {
    provider,
    packageId,
    name: rawName,
    productCode: cand.productCode,
    upgradeCode: cand.upgradeCode,
    moniker: cand.moniker,
    publisher,
  });

  const reasons = [...baseScore.reasons];
  if (reasons.includes('msi-code-match')) {
    return {
      provider,
      providerName,
      packageId,
      name: rawName,
      normName: candNormName,
      compactName: candCompactName,
      version,
      publisher,
      normPublisher,
      shortDescription,
      homepage,
      score: 0.98,
      autoEligible: true,
      exactMsiMatch: true,
      priorityRank,
      reasons,
    };
  }

  const hasPublisherConflict = reasons.includes('publisher-conflict');
  const hasPublisherConfirm = reasons.includes('publisher-match') || reasons.includes('id-publisher-match');
  const hasOriginalFilenameConfirm = reasons.includes('original-filename-match');
  const hasShortNameGuard = reasons.includes('short-name-guard');

  const isExactName = Boolean(candNormName && archiveNames.has(candNormName));
  const isCompactExactName = Boolean(candCompactName.length >= 4 && compactArchiveNames.has(candCompactName));
  const isExactFullId = Boolean(
    fullIdNorm.length >= 4 && (archiveNames.has(fullIdNorm) || compactArchiveNames.has(fullIdCompact))
  );
  const isExactProdSegment = Boolean(
    prodSegment.length >= 3 && (archiveNames.has(prodSegment) || compactArchiveNames.has(prodCompact))
  );
  const isExactMoniker = Boolean(candMoniker.length >= 3 && archiveNames.has(candMoniker));

  let score = baseScore.score;
  let autoEligible = false;

  if (!hasPublisherConflict && !hasShortNameGuard && (isExactName || isCompactExactName || isExactFullId)) {
    let boosted = 0.9;
    if (isExactName && (isExactFullId || isExactProdSegment || isExactMoniker)) {
      boosted += 0.02;
    }
    if (hasPublisherConfirm) {
      boosted += 0.04;
    }
    if (hasOriginalFilenameConfirm) {
      boosted += 0.02;
    }
    if (isCompactExactName && !isExactName && !reasons.includes('exact-compact-name')) {
      reasons.push('exact-compact-name');
    }
    if (isExactFullId && !reasons.includes('exact-full-id')) {
      reasons.push('exact-full-id');
    }
    score = Math.max(score, Math.min(0.97, Number(boosted.toFixed(2))));
    autoEligible = score >= ONBOARDING_HIGH_CONFIDENCE_THRESHOLD;
  } else if (!hasPublisherConflict && !hasShortNameGuard && (isExactProdSegment || isExactMoniker)) {
    if (hasPublisherConfirm || hasOriginalFilenameConfirm) {
      score = Math.max(score, 0.91);
      autoEligible = true;
    } else {
      // Nur ID-/Moniker-Teilmatch ohne exakten Produktnamen (z. B. Ordner "Chrome" -> "Google Chrome"):
      // starker Auswahl-Kandidat, aber kein blindes Auto-Complete ohne Publisher-Bestaetigung.
      score = Math.max(score, 0.76);
      autoEligible = false;
    }
  } else if (!hasPublisherConflict) {
    const candTokenSet = new Set([...candTokens, ...idTokens]);
    const allQueryTokensPresent =
      displayTokens.length > 0 &&
      displayTokens.some((tok) => tok.length >= 3) &&
      displayTokens.every((tok) => candTokenSet.has(tok));
    if (allQueryTokensPresent) {
      const jaccard = Math.max(tokenJaccard(displayTokens, candTokens), tokenJaccard(displayTokens, idTokens));
      const containmentScore = Number(Math.min(0.75, 0.58 + jaccard * 0.22).toFixed(2));
      if (containmentScore > score) {
        score = containmentScore;
        reasons.push('query-tokens-contained');
      }
    }
  }

  if (score < ONBOARDING_PLAUSIBLE_MIN_SCORE) {
    return null;
  }

  return {
    provider,
    providerName,
    packageId,
    name: rawName,
    normName: candNormName,
    compactName: candCompactName,
    version,
    publisher,
    normPublisher,
    shortDescription,
    homepage,
    score: Number(Math.max(0, Math.min(1, score)).toFixed(2)),
    autoEligible,
    exactMsiMatch: false,
    priorityRank,
    reasons,
  };
}

function isSameLogicalPackage(a: ScoredCandidateInternal, b: ScoredCandidateInternal): boolean {
  if (a.provider === b.provider) return false;
  if (hasProductEditionOrTrackConflict(a.name, b.name)) return false;
  if (hasProductEditionOrTrackConflict(a.packageId, b.packageId)) return false;
  if (!areNormalizedPublishersCompatible(a.normPublisher, b.normPublisher)) return false;

  if (a.normName && b.normName && a.normName === b.normName) return true;
  if (a.compactName.length >= 4 && a.compactName === b.compactName) return true;
  if (a.exactMsiMatch && b.exactMsiMatch) return true;

  const idA = extractIdParts(a.packageId);
  const idB = extractIdParts(b.packageId);
  if (idA.fullIdNorm.length >= 4 && compactNormalized(idA.fullIdNorm) === compactNormalized(idB.fullIdNorm)) {
    return true;
  }
  if (a.compactName.length >= 4 && a.compactName === compactNormalized(idB.fullIdNorm)) {
    return true;
  }
  if (b.compactName.length >= 4 && b.compactName === compactNormalized(idA.fullIdNorm)) {
    return true;
  }
  return false;
}

function hasSingleClearWinnerInProvider(list: readonly ScoredCandidateInternal[]): ScoredCandidateInternal | null {
  if (list.length === 0) return null;
  const top = list[0];
  if (!top.autoEligible || top.score < ONBOARDING_HIGH_CONFIDENCE_THRESHOLD) {
    return null;
  }
  if (list.length === 1) {
    return top;
  }

  const second = list[1];
  if (second.autoEligible && top.score - second.score <= ONBOARDING_AMBIGUITY_MARGIN) {
    return null;
  }
  if (top.score - second.score <= ONBOARDING_AMBIGUITY_MARGIN && second.score >= 0.84) {
    return null;
  }
  return top;
}

function toOnboardingCandidate(
  primary: ScoredCandidateInternal,
  secondaries: readonly ScoredCandidateInternal[] = []
): OnboardingCandidate {
  const seenProviders = new Set<string>([primary.provider]);
  const secondaryBindings: OnboardingSecondaryBinding[] = [];
  for (const sec of secondaries) {
    if (seenProviders.has(sec.provider)) continue;
    seenProviders.add(sec.provider);
    secondaryBindings.push({
      provider: sec.provider,
      providerName: sec.providerName,
      packageId: sec.packageId,
      version: sec.version,
      confidence: sec.score,
      reasons: [...sec.reasons],
    });
  }

  return {
    id: `${primary.provider}:${primary.packageId}`,
    name: primary.name,
    primaryProvider: primary.provider,
    primaryProviderName: primary.providerName,
    packageId: primary.packageId,
    version: primary.version,
    publisher: primary.publisher || secondaries.find((s) => s.publisher)?.publisher || '',
    shortDescription: primary.shortDescription || secondaries.find((s) => s.shortDescription)?.shortDescription || '',
    homepage: primary.homepage || secondaries.find((s) => s.homepage)?.homepage || '',
    confidence: primary.score,
    priorityRank: primary.priorityRank,
    reasons: [...primary.reasons],
    exactMsiMatch: primary.exactMsiMatch,
    secondaryBindings,
  };
}

function groupAndSortCandidates(
  scoredByProvider: ReadonlyMap<string, readonly ScoredCandidateInternal[]>,
  priorityOrder: readonly string[],
  maxCandidates: number
): OnboardingCandidate[] {
  const groups: Array<{ primary: ScoredCandidateInternal; secondaries: ScoredCandidateInternal[] }> = [];

  // In strikter providerPriority-Reihenfolge durchlaufen -> hoechstpriorisierter Provider fuehrt jede Gruppe an
  for (const providerId of priorityOrder) {
    const list = scoredByProvider.get(providerId) || [];
    for (const cand of list) {
      const existingGroup = groups.find(
        (g) =>
          g.primary.provider !== cand.provider &&
          !g.secondaries.some((s) => s.provider === cand.provider) &&
          isSameLogicalPackage(g.primary, cand)
      );
      if (existingGroup) {
        existingGroup.secondaries.push(cand);
      } else {
        groups.push({ primary: cand, secondaries: [] });
      }
    }
  }

  groups.sort((a, b) => {
    const scoreDiff = b.primary.score - a.primary.score;
    if (Math.abs(scoreDiff) > 0.02) return scoreDiff;
    if (a.primary.priorityRank !== b.primary.priorityRank) {
      return a.primary.priorityRank - b.primary.priorityRank;
    }
    if (scoreDiff !== 0) return scoreDiff;
    if (b.secondaries.length !== a.secondaries.length) {
      return b.secondaries.length - a.secondaries.length;
    }
    return a.primary.name.localeCompare(b.primary.name, 'en', { sensitivity: 'base' });
  });

  return groups.slice(0, Math.max(1, maxCandidates)).map((g) => toOnboardingCandidate(g.primary, g.secondaries));
}

/**
 * Bewertet Suchergebnisse aller aktiven Paketmanager streng entlang `providerPriority`:
 * - `auto-complete`: Klarer Gewinner im hoechstpriorisierten passenden Provider (inkl. sekundaerer Bindings).
 * - `needs-selection`: Echte Mehrdeutigkeit (sortiert nach Relevanz & `providerPriority`, gruppiert).
 * - `not-found`: Kein plausibler Treffer.
 */
export function evaluateFolderOnboardingCandidates(
  params: EvaluateFolderOnboardingParams
): EvaluateFolderOnboardingResult {
  const rawFolderName = String(params.folderName || '').trim();
  const displayName = formatFolderNameAsDisplayName(params.displayName || rawFolderName) || rawFolderName;
  const maxCandidates =
    typeof params.maxCandidates === 'number' && Number.isFinite(params.maxCandidates) && params.maxCandidates > 0
      ? Math.trunc(params.maxCandidates)
      : DEFAULT_MAX_CANDIDATES;

  const priorityOrder = buildEffectivePriorityOrder(
    params.providerPriority,
    params.enabledProviders,
    params.resultsByProvider
  );
  const rejected = normalizeRejectedBindings(params.rejectedBindings);
  const providerNameMap = params.providerNames || {};

  const target: ArchiveCandidateTarget = {
    name: displayName,
    detectedName: params.detectedName || null,
    matchAliases: params.matchAliases || [],
    searchNames: params.searchNames || [],
    binaryFingerprint: params.binaryFingerprint || null,
  };

  // Rohe Ergebnisse pro normalisierter Provider-ID buendeln
  const rawByProvider = new Map<string, OnboardingSearchCandidateInput[]>();
  if (params.resultsByProvider && typeof params.resultsByProvider === 'object') {
    for (const [rawKey, list] of Object.entries(params.resultsByProvider)) {
      const cleanPm = normalizeProviderId(rawKey);
      if (!cleanPm || NON_ONLINE_ONBOARDING_PROVIDERS.has(cleanPm) || !Array.isArray(list)) continue;
      const bucket = rawByProvider.get(cleanPm) || [];
      bucket.push(...list);
      rawByProvider.set(cleanPm, bucket);
    }
  }

  const scoredByProvider = new Map<string, ScoredCandidateInternal[]>();
  const rankByProvider = new Map<string, number>(priorityOrder.map((id, idx) => [id, idx]));

  for (const providerId of priorityOrder) {
    const rawList = rawByProvider.get(providerId) || [];
    if (rawList.length === 0) continue;

    const deduped = new Map<string, ScoredCandidateInternal>();
    const rank = rankByProvider.get(providerId) ?? Number.MAX_SAFE_INTEGER;
    for (const cand of rawList) {
      if (!cand || typeof cand !== 'object') continue;
      const pid = String(cand.packageId || cand.id || '').trim();
      if (!pid || isBindingRejected(providerId, pid, rejected)) continue;

      const provName = String(cand.providerName || providerNameMap[providerId] || providerId).trim();
      const scored = scoreSingleCandidate(target, displayName, providerId, provName, rank, cand);
      if (!scored) continue;

      const key = pid.toLowerCase();
      const prev = deduped.get(key);
      if (!prev || scored.score > prev.score) {
        deduped.set(key, scored);
      }
    }

    const sorted = [...deduped.values()].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.autoEligible !== b.autoEligible) return a.autoEligible ? -1 : 1;
      return a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
    });

    if (sorted.length > 0) {
      scoredByProvider.set(providerId, sorted);
    }
  }

  const groupedCandidates = groupAndSortCandidates(scoredByProvider, priorityOrder, maxCandidates);
  if (groupedCandidates.length === 0) {
    return {
      status: 'not-found',
      displayName,
      winner: null,
      candidates: [],
      priorityOrder,
    };
  }

  // Strikte Auswertung entlang `providerPriority`:
  // Der erste relevante Provider entscheidet ueber Auto-Complete vs. echte Mehrdeutigkeit.
  for (let i = 0; i < priorityOrder.length; i++) {
    const providerId = priorityOrder[i];
    const providerCandidates = scoredByProvider.get(providerId) || [];
    if (providerCandidates.length === 0) continue;

    const clearWinner = hasSingleClearWinnerInProvider(providerCandidates);
    if (clearWinner) {
      // Eindeutig zum selben Programm passende Treffer aus nachrangigen Providern als sekundaere Bindings anhaengen
      const secondaryMatches: ScoredCandidateInternal[] = [];
      for (let j = i + 1; j < priorityOrder.length; j++) {
        const lowerProviderId = priorityOrder[j];
        const lowerList = scoredByProvider.get(lowerProviderId) || [];
        const lowerClear = hasSingleClearWinnerInProvider(lowerList);
        if (lowerClear && isSameLogicalPackage(clearWinner, lowerClear)) {
          secondaryMatches.push(lowerClear);
        }
      }

      const winnerCandidate = toOnboardingCandidate(clearWinner, secondaryMatches);
      return {
        status: 'auto-complete',
        displayName,
        winner: winnerCandidate,
        candidates: groupedCandidates,
        priorityOrder,
      };
    }

    // Fuehrender passender Provider liefert bereits ernsthafte, aber mehrdeutige Treffer -> Nutzer fragen
    if (providerCandidates[0].score >= ONBOARDING_LEADING_MATCH_THRESHOLD) {
      return {
        status: 'needs-selection',
        displayName,
        winner: null,
        candidates: groupedCandidates,
        priorityOrder,
      };
    }
  }

  return {
    status: 'needs-selection',
    displayName,
    winner: null,
    candidates: groupedCandidates,
    priorityOrder,
  };
}

/**
 * Erstellt einen strukturierten Vollstaendigkeitsbericht nach der automatischen Anreicherung.
 */
export function evaluateOnboardingCompleteness(
  info: OnboardingCompletenessInput | null | undefined
): OnboardingCompletenessReport {
  if (!info || typeof info !== 'object') {
    return {
      missing: true,
      missingFields: ['provider', 'description', 'homepage', 'pcDetection'],
      hasProviderBinding: false,
      hasDescription: false,
      hasHomepage: false,
      hasPcDetection: false,
    };
  }

  const pm = normalizeProviderId(info.packageManager);
  const directPid = String(info.packageId || info.wingetId || '').trim();
  const hasDirectProvider = Boolean(directPid && (!pm || !NON_ONLINE_ONBOARDING_PROVIDERS.has(pm)));
  const hasVerifiedBinding =
    Array.isArray(info.providerBindings) &&
    info.providerBindings.some((entry) => {
      if (!isPlainObject(entry)) return false;
      const bPm = normalizeProviderId(entry.provider || entry.packageManager);
      const bPid = String(entry.packageId || '').trim();
      const bOrigin = String(entry.origin || 'auto')
        .trim()
        .toLowerCase();
      return Boolean(bPm && !NON_ONLINE_ONBOARDING_PROVIDERS.has(bPm) && bPid && bOrigin !== 'suggested');
    });
  const hasProviderBinding = hasDirectProvider || hasVerifiedBinding;

  const hasDescription = typeof info.description === 'string' && info.description.trim().length > 0;

  let hasHomepage = typeof info.homepage === 'string' && info.homepage.trim().length > 0;
  if (!hasHomepage && info.links) {
    if (Array.isArray(info.links)) {
      hasHomepage = info.links.some((l) => Boolean(l && typeof l.url === 'string' && l.url.trim().length > 0));
    } else if (isPlainObject(info.links)) {
      hasHomepage = Object.values(info.links).some((v) => typeof v === 'string' && v.trim().length > 0);
    }
  }

  const hasAutoPaths =
    Array.isArray(info.autoPaths) && info.autoPaths.some((p) => typeof p === 'string' && p.trim().length > 0);
  const hasInstallPaths =
    Array.isArray(info.installPaths) && info.installPaths.some((p) => typeof p === 'string' && p.trim().length > 0);
  const hasPcDetection = Boolean(info.pcDetected || info.isInstalled || hasAutoPaths || hasInstallPaths);

  const missingFields: MissingOnboardingField[] = [];
  if (!hasProviderBinding) missingFields.push('provider');
  if (!hasDescription) missingFields.push('description');
  if (!hasHomepage) missingFields.push('homepage');
  if (!hasPcDetection) missingFields.push('pcDetection');

  const missing = !hasProviderBinding || (!hasDescription && !hasHomepage && !hasPcDetection);

  return {
    missing,
    missingFields,
    hasProviderBinding,
    hasDescription,
    hasHomepage,
    hasPcDetection,
  };
}

/**
 * Prueft, ob zentrale Onboarding-Informationen nach der Anreicherung noch fehlen
 * (z. B. kein Paketmanager-Binding gefunden ODER Beschreibung/Homepage/PC-Erkennung komplett leer).
 */
export function hasMissingOnboardingInfo(info: OnboardingCompletenessInput | null | undefined): boolean {
  return evaluateOnboardingCompleteness(info).missing;
}

/**
 * Normalisiert den besten erkannten Namen aus einem Onboarding-Kandidaten (filtert generische Labels).
 */
export function pickOnboardingDetectedName(candidateName: unknown, fallbackName: unknown = ''): string {
  return normalizeDetectedName(candidateName) || normalizeDetectedName(fallbackName);
}
