/**
 * Backend-Orchestrierung fuer das smarte Ordner-Onboarding ("Softwareordner hinzufuegen").
 *
 * - Vollstaendig asynchron, atomar und read-only-resilient (Fallback auf lokalen PC-Cache).
 * - Elektron-frei durch Dependency Injection (`createFolderOnboardingService`),
 *   konfiguriert im Main-Prozess ueber `configureFolderOnboardingService`.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  buildOnboardingSearchQueries,
  evaluateFolderOnboardingCandidates,
  evaluateOnboardingCompleteness,
  hasCuratedMetaJson,
  type OnboardingCandidate,
  type OnboardingSearchCandidateInput,
  pickOnboardingDetectedName,
} from '../shared/folder-onboarding-logic.ts';
import type {
  ApplyFolderOnboardingPayload,
  ApplyFolderOnboardingResult,
  CatalogItem,
  InstalledApp,
  PrepareFolderOnboardingPayload,
  PrepareFolderOnboardingResult,
  ProviderBinding,
  SoftwareMetadataResult,
} from '../shared/ipc-contract.ts';
import {
  classifyArchiveWriteError,
  formatFolderNameAsDisplayName,
  type MetaEnrichmentInput,
  mergeEnrichedMetaJson,
  normalizeDetectedName,
  normalizeMatchAliases,
} from '../shared/meta-enrichment-logic.ts';
import { normalizePathKey } from '../shared/multi-archive-logic.ts';
import {
  type BinaryFingerprint,
  hasProductEditionOrTrackConflict,
  isGenericInstallerLabel,
  normalizeProductNameForMatch,
  normalizeProviderBinding,
} from '../shared/multi-provider-logic.ts';
import { normalizeProviderId, normalizeProviderPriority } from '../shared/provider-lifecycle-logic.ts';
import { SCHEMA_VERSIONS, validateMetaJson } from '../shared/schema-validator.ts';
import { persistArchiveMetaEnrichmentAsync } from './archive-enrichment-store.ts';
import { readJsonWithBackupAsync, writeJsonAtomicAsync } from './safe-json-store.ts';

const NON_ONLINE_ONBOARDING_PROVIDERS: ReadonlySet<string> = new Set(['archive', 'msi', 'registry']);

interface OnboardingLoggerLike {
  debug: (
    scope: string,
    message: string,
    context?: { jobId?: string | null; meta?: Record<string, unknown> | null }
  ) => unknown;
  warn: (
    scope: string,
    message: string,
    context?: { jobId?: string | null; meta?: Record<string, unknown> | null }
  ) => unknown;
}

interface SearchAcrossProvidersBucketLike {
  providerId: string;
  providerName: string;
  success: boolean;
  results: OnboardingSearchCandidateInput[];
  error?: string | null;
}

interface SearchAcrossProvidersResponseLike {
  success: boolean;
  results: OnboardingSearchCandidateInput[];
  byProvider: Record<string, SearchAcrossProvidersBucketLike>;
}

interface OnboardingProviderInfoLike {
  id: string;
  name?: string;
  capabilities?: { search?: boolean };
}

interface OnboardingConfigLike {
  enabledProviders?: string[];
  providerPriority?: string[];
  autoEnrichArchiveMeta?: boolean;
  [key: string]: unknown;
}

export interface FolderOnboardingServiceDeps {
  getConfigFn?: () => OnboardingConfigLike;
  getUserDataFolderFn?: () => string;
  isInsideTargetDirFn?: (targetDir: string) => boolean;
  loadCatalogFn?: () => Promise<CatalogItem[]>;
  scanSingleFolderFn?: (targetDir: string) => Promise<{ success: boolean; error?: string }>;
  getEnabledProvidersFn?: () => OnboardingProviderInfoLike[];
  searchAcrossProvidersFn?: (
    query: string,
    opts?: { providerIds?: readonly string[] | null; limit?: number; signal?: AbortSignal | null }
  ) => Promise<SearchAcrossProvidersResponseLike>;
  fetchSoftwareMetadataFn?: (params: {
    sourceType?: string;
    packageManager?: string;
    packageId?: string;
    wingetId?: string;
    url?: string;
  }) => Promise<SoftwareMetadataResult>;
  autoDetectPathFn?: (names: readonly string[]) => Promise<{ success: boolean; path?: string; error?: string }>;
  scanLocalVersionsFn?: (opts?: {
    itemIds?: string[] | null;
    silent?: boolean;
  }) => Promise<{ success: boolean; count?: number; versions?: Record<string, string> }>;
  loadInstalledSnapshotFn?: () => Promise<{ success: boolean; hasSnapshot: boolean; programs: InstalledApp[] }>;
  extractExeIconFn?: (exePath: string, targetDir: string) => Promise<{ success: boolean }>;
  persistArchiveMetaEnrichmentFn?: typeof persistArchiveMetaEnrichmentAsync;
  readJsonFn?: typeof readJsonWithBackupAsync;
  writeJsonFn?: typeof writeJsonAtomicAsync;
  fileExistsFn?: (filePath: string) => Promise<boolean>;
  mkdirFn?: (dirPath: string) => Promise<void>;
  logger?: OnboardingLoggerLike | null;
  nowFn?: () => number;
}

interface LocalPcDetectionOutcome {
  pcDetected: boolean;
  autoPath: string;
  detectedName: string;
  matchAliases: string[];
  installedProviders: Set<string>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getErrorMessage(err: unknown, fallback = 'Unbekannter Fehler'): string {
  if (err instanceof Error && err.message) return err.message;
  if (isPlainObject(err) && typeof err.message === 'string' && err.message) return err.message;
  return fallback;
}

async function defaultFileExistsAsync(filePath: string): Promise<boolean> {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function defaultMkdirAsync(dirPath: string): Promise<void> {
  await fsp.mkdir(dirPath, { recursive: true });
}

function getBinaryFingerprint(item: CatalogItem | null | undefined): BinaryFingerprint | null {
  const fp = item?.binaryFingerprint;
  if (!isPlainObject(fp)) return null;
  return fp as BinaryFingerprint;
}

function normalizeLinksRecord(rawLinks: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(rawLinks)) {
    for (const entry of rawLinks) {
      if (!isPlainObject(entry)) continue;
      const label = String(entry.label || '').trim();
      const url = String(entry.url || '').trim();
      if (label && url) out[label] = url;
    }
    return out;
  }
  if (isPlainObject(rawLinks)) {
    for (const [label, url] of Object.entries(rawLinks)) {
      const cleanLabel = label.trim();
      const cleanUrl = typeof url === 'string' ? url.trim() : '';
      if (cleanLabel && cleanUrl) out[cleanLabel] = cleanUrl;
    }
  }
  return out;
}

function hasCustomScraperOrManualWeb(meta: Record<string, unknown>): boolean {
  if (meta.customScraper && typeof meta.customScraper === 'object') return true;
  if (typeof meta.customScraper === 'string' && meta.customScraper.trim().length > 0) return true;
  const webType = typeof meta.webSourceType === 'string' ? meta.webSourceType.trim().toLowerCase() : '';
  const webUrl = typeof meta.webVersionUrl === 'string' ? meta.webVersionUrl.trim() : '';
  return Boolean(webUrl && (webType === 'web' || webType === 'github'));
}

function mergeUniqueStringsCaseInsensitive(existing: unknown, incoming: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (val: unknown): void => {
    if (typeof val !== 'string') return;
    const clean = val.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };
  if (Array.isArray(existing)) {
    for (const entry of existing) push(entry);
  }
  for (const entry of incoming) push(entry);
  return out;
}

function findCatalogItemForTarget(
  catalog: readonly CatalogItem[],
  resolvedTargetDir: string,
  itemId?: string
): CatalogItem | null {
  if (itemId) {
    const byId = catalog.find((entry) => entry.id === itemId);
    if (byId) return byId;
  }
  const targetKey = normalizePathKey(resolvedTargetDir);
  if (!targetKey) return null;
  return (
    catalog.find((entry) => {
      const pKey = entry.path ? normalizePathKey(path.resolve(entry.path)) : '';
      const primKey = entry.primaryPath ? normalizePathKey(path.resolve(entry.primaryPath)) : '';
      return pKey === targetKey || primKey === targetKey;
    }) || null
  );
}

function matchInstalledProgramInSnapshot(
  programs: readonly InstalledApp[],
  {
    displayName,
    candidate,
    searchNames,
  }: {
    displayName: string;
    candidate: OnboardingCandidate | null;
    searchNames: readonly string[];
  }
): InstalledApp | null {
  if (!Array.isArray(programs) || programs.length === 0) return null;

  const bindingKeys = new Set<string>();
  if (candidate) {
    bindingKeys.add(`${normalizeProviderId(candidate.primaryProvider)}:${candidate.packageId.toLowerCase()}`);
    for (const sec of candidate.secondaryBindings) {
      bindingKeys.add(`${normalizeProviderId(sec.provider)}:${sec.packageId.toLowerCase()}`);
    }
  }

  // 1. Exakter Treffer ueber Provider + PackageId
  if (bindingKeys.size > 0) {
    for (const prog of programs) {
      const pm = normalizeProviderId(prog.packageManager);
      const pid = String(prog.packageId || '')
        .trim()
        .toLowerCase();
      if (pm && pid && bindingKeys.has(`${pm}:${pid}`)) {
        return prog;
      }
      if (Array.isArray(prog.providerBindings)) {
        for (const b of prog.providerBindings) {
          const bPm = normalizeProviderId(b.provider);
          const bPid = String(b.packageId || '')
            .trim()
            .toLowerCase();
          if (bPm && bPid && bindingKeys.has(`${bPm}:${bPid}`)) {
            return prog;
          }
        }
      }
    }
  }

  // 2. Exakter normalisierter Namens-Treffer ohne Editions-/Spur-Konflikt
  const normSearchSet = new Set<string>();
  const refNames = [displayName, candidate?.name || '', ...searchNames].filter((n) => n && !isGenericInstallerLabel(n));
  for (const raw of refNames) {
    const norm = normalizeProductNameForMatch(raw);
    if (norm.length >= 3) normSearchSet.add(norm);
  }
  if (normSearchSet.size === 0) return null;

  for (const prog of programs) {
    const progName = String(prog.name || '').trim();
    if (!progName || isGenericInstallerLabel(progName)) continue;
    if (refNames.some((ref) => hasProductEditionOrTrackConflict(ref, progName))) continue;
    const normProg = normalizeProductNameForMatch(progName);
    if (normProg && normSearchSet.has(normProg)) {
      return prog;
    }
  }

  return null;
}

function extractExeFromInstalledApp(prog: InstalledApp | null): string {
  if (!prog) return '';
  const rawIcon = typeof prog.displayIcon === 'string' ? prog.displayIcon.trim() : '';
  if (rawIcon) {
    const cleaned = rawIcon
      .replace(/^["']|["']$/g, '')
      .replace(/,-?\d+$/, '')
      .trim();
    if (/\.exe$/i.test(cleaned)) {
      return cleaned;
    }
  }
  return '';
}

function collectProviderBindingsFromCandidate(
  candidate: OnboardingCandidate,
  origin: 'auto' | 'manual',
  installedProviders: ReadonlySet<string>,
  now: number
): ProviderBinding[] {
  const out: ProviderBinding[] = [];
  const primaryNorm = normalizeProviderBinding({
    provider: candidate.primaryProvider,
    packageId: candidate.packageId,
    latestVersion: candidate.version || null,
    installedViaThisProvider: installedProviders.has(normalizeProviderId(candidate.primaryProvider)),
    confidence: origin === 'manual' ? 1 : Math.max(0.9, candidate.confidence),
    origin,
    checkedAt: now,
  });
  if (primaryNorm) out.push(primaryNorm);

  for (const sec of candidate.secondaryBindings) {
    const secNorm = normalizeProviderBinding({
      provider: sec.provider,
      packageId: sec.packageId,
      latestVersion: sec.version || null,
      installedViaThisProvider: installedProviders.has(normalizeProviderId(sec.provider)),
      confidence: Math.max(0.9, sec.confidence),
      origin: 'auto',
      checkedAt: now,
    });
    if (secNorm) out.push(secNorm);
  }
  return out;
}

/**
 * Erzeugt eine vollstaendig injizierbare und testbare Instanz des Ordner-Onboarding-Services.
 */
export function createFolderOnboardingService(deps: FolderOnboardingServiceDeps = {}): {
  prepareFolderOnboarding: (payload: PrepareFolderOnboardingPayload) => Promise<PrepareFolderOnboardingResult>;
  applyFolderOnboarding: (payload: ApplyFolderOnboardingPayload) => Promise<ApplyFolderOnboardingResult>;
} {
  const getConfigFn = deps.getConfigFn || (() => ({}));
  const getUserDataFolderFn = deps.getUserDataFolderFn || (() => '');
  const isInsideTargetDirFn = deps.isInsideTargetDirFn || (() => true);
  const loadCatalogFn = deps.loadCatalogFn || (async () => []);
  const scanSingleFolderFn = deps.scanSingleFolderFn || (async () => ({ success: true }));
  const getEnabledProvidersFn = deps.getEnabledProvidersFn || (() => []);
  const searchAcrossProvidersFn =
    deps.searchAcrossProvidersFn || (async () => ({ success: true, results: [], byProvider: {} }));
  const fetchSoftwareMetadataFn =
    deps.fetchSoftwareMetadataFn || (async () => ({ success: false, error: 'Not configured' }));
  const autoDetectPathFn = deps.autoDetectPathFn || (async () => ({ success: false }));
  const scanLocalVersionsFn = deps.scanLocalVersionsFn || (async () => ({ success: true, count: 0 }));
  const loadInstalledSnapshotFn =
    deps.loadInstalledSnapshotFn || (async () => ({ success: true, hasSnapshot: false, programs: [] }));
  const extractExeIconFn = deps.extractExeIconFn || (async () => ({ success: false }));
  const persistArchiveMetaEnrichmentFn = deps.persistArchiveMetaEnrichmentFn || persistArchiveMetaEnrichmentAsync;
  const readJsonFn = deps.readJsonFn || readJsonWithBackupAsync;
  const writeJsonFn = deps.writeJsonFn || writeJsonAtomicAsync;
  const fileExistsFn = deps.fileExistsFn || defaultFileExistsAsync;
  const mkdirFn = deps.mkdirFn || defaultMkdirAsync;
  const logger = deps.logger || null;
  const nowFn = deps.nowFn || Date.now;

  async function readExistingMetaAsync(
    resolvedTargetDir: string,
    fallbackDisplayName: string
  ): Promise<{ exists: boolean; meta: Record<string, unknown> }> {
    const metaPath = path.join(resolvedTargetDir, '_metadata', 'meta.json');
    const exists = (await fileExistsFn(metaPath)) || (await fileExistsFn(`${metaPath}.bak`));
    if (!exists) {
      return { exists: false, meta: {} };
    }
    const readRes = await readJsonFn<Record<string, unknown>>(metaPath, {
      fallback: {},
      validator: (parsed) => validateMetaJson(parsed, fallbackDisplayName),
    });
    return {
      exists: true,
      meta: isPlainObject(readRes.data) ? readRes.data : {},
    };
  }

  async function runLocalPcDetection({
    displayName,
    candidate,
    extraNames,
  }: {
    displayName: string;
    candidate: OnboardingCandidate | null;
    extraNames: readonly string[];
  }): Promise<LocalPcDetectionOutcome> {
    const searchNames = mergeUniqueStringsCaseInsensitive(
      [],
      [displayName, candidate?.name || '', ...extraNames]
    ).filter((name) => name.length >= 2 && !isGenericInstallerLabel(name));

    const installedProviders = new Set<string>();
    let matchedProg: InstalledApp | null = null;
    try {
      const snap = await loadInstalledSnapshotFn();
      if (snap?.success && Array.isArray(snap.programs) && snap.programs.length > 0) {
        matchedProg = matchInstalledProgramInSnapshot(snap.programs, {
          displayName,
          candidate,
          searchNames,
        });
        if (matchedProg) {
          const pm = normalizeProviderId(matchedProg.packageManager);
          if (pm) installedProviders.add(pm);
          if (Array.isArray(matchedProg.providerBindings)) {
            for (const b of matchedProg.providerBindings) {
              const bPm = normalizeProviderId(b.provider);
              if (bPm && b.installedViaThisProvider) installedProviders.add(bPm);
            }
          }
        }
      }
    } catch {
      // Snapshot-Abgleich ist optional und darf Onboarding nicht blockieren
    }

    const detectNames = mergeUniqueStringsCaseInsensitive(searchNames, [matchedProg?.name || '']);
    let autoPath = '';
    if (detectNames.length > 0) {
      try {
        const detectRes = await autoDetectPathFn(detectNames);
        if (detectRes?.success && typeof detectRes.path === 'string' && detectRes.path.trim()) {
          autoPath = detectRes.path.trim();
        }
      } catch {
        // Pfaderkennung ist best-effort
      }
    }

    if (!autoPath && matchedProg) {
      const snapshotExe = extractExeFromInstalledApp(matchedProg);
      if (snapshotExe && (await fileExistsFn(snapshotExe))) {
        autoPath = snapshotExe;
      }
    }

    const detectedName = normalizeDetectedName(matchedProg?.name);
    const matchAliases = normalizeMatchAliases([], [detectedName, candidate?.name || ''], {
      excludeNames: [displayName],
      referenceName: displayName,
    });

    return {
      pcDetected: Boolean(autoPath || matchedProg),
      autoPath,
      detectedName,
      matchAliases,
      installedProviders,
    };
  }

  async function applyFolderOnboarding(payload: ApplyFolderOnboardingPayload): Promise<ApplyFolderOnboardingResult> {
    const rawTargetDir = typeof payload?.targetDir === 'string' ? payload.targetDir.trim() : '';
    if (!rawTargetDir) {
      return { success: false, error: 'Kein Zielordner angegeben.' };
    }
    const resolvedTargetDir = path.resolve(rawTargetDir);
    if (!isInsideTargetDirFn(resolvedTargetDir)) {
      return {
        success: false,
        error: 'Sicherheitsverletzung: Ordner liegt ausserhalb des konfigurierten Software-Verzeichnisses.',
      };
    }

    const rawFolderName = path.basename(resolvedTargetDir);
    const displayName = formatFolderNameAsDisplayName(rawFolderName) || rawFolderName;
    const candidate = payload.skipProvider ? null : payload.candidate || null;
    const origin: 'auto' | 'manual' = payload.origin === 'manual' ? 'manual' : 'auto';

    try {
      const [catalogBefore, existingMetaRes] = await Promise.all([
        loadCatalogFn(),
        readExistingMetaAsync(resolvedTargetDir, displayName),
      ]);
      const existingItem = findCatalogItemForTarget(catalogBefore, resolvedTargetDir, payload.itemId);
      const fp = getBinaryFingerprint(existingItem);
      const existingMeta: Record<string, unknown> = existingMetaRes.exists ? { ...existingMetaRes.meta } : {};
      const existingManualName = typeof existingMeta.name === 'string' ? existingMeta.name.trim() : '';
      const hasCuratedCustomName = Boolean(
        existingManualName && existingManualName.toLowerCase() !== rawFolderName.toLowerCase()
      );

      // 1. Metadaten vom primaeren (und fuer fehlende Felder von sekundaeren) Providern abrufen
      let fetchedName = '';
      let fetchedDescription = '';
      let fetchedTags: string[] = [];
      const fetchedLinks: Record<string, string> = {};
      let fetchedVersion = candidate?.version || '';

      if (candidate) {
        const sourcesToFetch: Array<{ provider: string; packageId: string }> = [
          { provider: candidate.primaryProvider, packageId: candidate.packageId },
          ...candidate.secondaryBindings.map((sec) => ({ provider: sec.provider, packageId: sec.packageId })),
        ];

        for (let idx = 0; idx < sourcesToFetch.length; idx++) {
          const src = sourcesToFetch[idx];
          const needsMore =
            idx === 0 || !fetchedDescription || Object.keys(fetchedLinks).length === 0 || fetchedTags.length === 0;
          if (!needsMore) break;

          const cleanPm = normalizeProviderId(src.provider);
          if (!cleanPm || !src.packageId) continue;
          try {
            const metaRes = await fetchSoftwareMetadataFn({
              sourceType: cleanPm === 'winget' ? 'winget' : 'provider',
              packageManager: cleanPm,
              packageId: src.packageId,
              wingetId: cleanPm === 'winget' ? src.packageId : '',
            });
            if (metaRes?.success && metaRes.metadata) {
              const md = metaRes.metadata;
              if (!fetchedName && typeof md.name === 'string' && md.name.trim()) {
                fetchedName = md.name.trim();
              }
              if (!fetchedDescription && typeof md.description === 'string' && md.description.trim()) {
                fetchedDescription = md.description.trim();
              }
              if (fetchedTags.length === 0 && Array.isArray(md.tags) && md.tags.length > 0) {
                fetchedTags = md.tags
                  .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
                  .slice(0, 10);
              }
              if (isPlainObject(md.links)) {
                for (const [label, url] of Object.entries(md.links)) {
                  if (typeof url === 'string' && url.trim() && !fetchedLinks[label]) {
                    fetchedLinks[label] = url.trim();
                  }
                }
              }
              if (!fetchedVersion && typeof md.version === 'string' && md.version.trim()) {
                fetchedVersion = md.version.trim();
              }
            }
          } catch {
            // Einzelner Metadaten-Abruf darf Onboarding nicht abbrechen
          }
        }

        if (!fetchedDescription && candidate.shortDescription) {
          fetchedDescription = candidate.shortDescription;
        }
        if (!fetchedLinks.Homepage && candidate.homepage) {
          fetchedLinks.Homepage = candidate.homepage;
        }
      }

      // 2. Lokale PC-Erkennung (Snapshot + autoDetectPath)
      const pcOutcome = await runLocalPcDetection({
        displayName,
        candidate,
        extraNames: [
          fetchedName,
          fp?.productName || '',
          ...(Array.isArray(existingItem?.searchNames) ? existingItem.searchNames : []),
          ...(Array.isArray(existingItem?.matchAliases) ? existingItem.matchAliases : []),
        ],
      });

      const now = nowFn();
      const candidateBindings = candidate
        ? collectProviderBindingsFromCandidate(candidate, origin, pcOutcome.installedProviders, now)
        : [];
      const bestDetectedName = pickOnboardingDetectedName(
        pcOutcome.detectedName || fetchedName || candidate?.name,
        fp?.productName
      );
      const combinedAliases = normalizeMatchAliases(
        existingMeta.matchAliases,
        [...pcOutcome.matchAliases, fetchedName, candidate?.name || '', pcOutcome.detectedName],
        {
          excludeNames: [hasCuratedCustomName ? existingManualName : displayName],
          referenceName: hasCuratedCustomName ? existingManualName : displayName,
        }
      );

      // 3. Non-destruktiven Merge ueber `mergeEnrichedMetaJson` aufbauen
      const enrichmentInput: MetaEnrichmentInput = {
        source: origin === 'manual' ? 'detail-modal' : 'auto-resolver',
        ...(!existingManualName ? { fallbackDisplayName: displayName } : {}),
        ...(bestDetectedName ? { detectedName: bestDetectedName } : {}),
        ...(combinedAliases.length > 0 ? { matchAliases: combinedAliases } : {}),
        ...(candidateBindings.length > 0 ? { providerBindings: candidateBindings } : {}),
        ...(candidate?.exactMsiMatch ? { exactMsiMatch: true } : {}),
        ...(candidate
          ? {
              legacyFallback: {
                packageManager: candidate.primaryProvider,
                packageId: candidate.packageId,
              },
            }
          : {}),
      };

      const mergedRes = mergeEnrichedMetaJson(existingMeta, enrichmentInput);
      const nextMeta: Record<string, unknown> = {
        ...mergedRes.meta,
        schemaVersion: SCHEMA_VERSIONS.meta,
      };
      const enrichedFields = new Set<string>(mergedRes.changedFields);

      // Bereinigten Anzeigenamen uebernehmen, wenn noch kein manueller Name existiert
      // (oder wenn vorher nur der rohe Ordnername mit Unterstrichen drin stand)
      if (!hasCuratedCustomName && nextMeta.name !== displayName) {
        nextMeta.name = displayName;
        enrichedFields.add('name');
      }

      // Primaerquelle (packageManager / packageId / wingetId / webSourceType / webVersion) non-destruktiv setzen
      if (candidate && !hasCustomScraperOrManualWeb(existingMeta)) {
        const existingPkgId = typeof existingMeta.packageId === 'string' ? existingMeta.packageId.trim() : '';
        const existingWingetId = typeof existingMeta.wingetId === 'string' ? existingMeta.wingetId.trim() : '';
        if (!existingPkgId && !existingWingetId) {
          const primaryPm = normalizeProviderId(candidate.primaryProvider);
          nextMeta.packageManager = primaryPm;
          nextMeta.packageId = candidate.packageId;
          enrichedFields.add('packageManager');
          enrichedFields.add('packageId');
          if (primaryPm === 'winget') {
            nextMeta.wingetId = candidate.packageId;
            nextMeta.webSourceType = 'winget';
            enrichedFields.add('wingetId');
          } else {
            nextMeta.webSourceType = 'provider';
          }
          if (fetchedVersion && !existingMeta.webVersion) {
            nextMeta.webVersion = fetchedVersion;
            enrichedFields.add('webVersion');
          }
        }
      }

      // Beschreibung, Tags, Links und Publisher nur ergaenzen, wenn noch leer
      const existingDesc = typeof existingMeta.description === 'string' ? existingMeta.description.trim() : '';
      if (!existingDesc && fetchedDescription) {
        nextMeta.description = fetchedDescription;
        enrichedFields.add('description');
      }

      const existingTags = Array.isArray(existingMeta.tags)
        ? existingMeta.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        : [];
      if (existingTags.length === 0 && fetchedTags.length > 0) {
        nextMeta.tags = fetchedTags;
        enrichedFields.add('tags');
      }

      const existingLinks = normalizeLinksRecord(existingMeta.links);
      let linksAdded = false;
      for (const [label, url] of Object.entries(fetchedLinks)) {
        if (!existingLinks[label]) {
          existingLinks[label] = url;
          linksAdded = true;
        }
      }
      if (linksAdded) {
        nextMeta.links = existingLinks;
        enrichedFields.add('links');
      }

      const existingPublisher = typeof existingMeta.publisher === 'string' ? existingMeta.publisher.trim() : '';
      if (!existingPublisher && candidate?.publisher) {
        nextMeta.publisher = candidate.publisher;
        enrichedFields.add('publisher');
      }

      if (pcOutcome.autoPath) {
        const nextAutoPaths = mergeUniqueStringsCaseInsensitive(existingMeta.autoPaths, [pcOutcome.autoPath]);
        const prevAutoPaths = Array.isArray(existingMeta.autoPaths) ? existingMeta.autoPaths : [];
        if (JSON.stringify(prevAutoPaths) !== JSON.stringify(nextAutoPaths)) {
          nextMeta.autoPaths = nextAutoPaths;
          enrichedFields.add('autoPaths');
        }
      }

      // 4. Atomar in _metadata/meta.json schreiben (mit Read-Only-/Offline-Fallback auf lokalen Cache)
      const metaDir = path.join(resolvedTargetDir, '_metadata');
      const metaPath = path.join(metaDir, 'meta.json');
      let archiveFallbackUsed = false;

      if (enrichedFields.size > 0 || !existingMetaRes.exists) {
        const validated = validateMetaJson(nextMeta, displayName);
        const payloadToWrite = { ...validated.data, schemaVersion: SCHEMA_VERSIONS.meta };
        try {
          await mkdirFn(metaDir);
          await writeJsonFn(metaPath, payloadToWrite);
          logger?.debug('folder-onboarding', `meta.json angereichert (${[...enrichedFields].join(', ')})`, {
            meta: { targetDir: resolvedTargetDir, enrichedFields: [...enrichedFields] },
          });
        } catch (err: unknown) {
          const kind = classifyArchiveWriteError(err);
          archiveFallbackUsed = true;
          logger?.warn(
            'folder-onboarding',
            `Archiv-Ordner nicht beschreibbar (${kind}) - weiche auf lokalen PC-Cache aus`,
            {
              meta: { targetDir: resolvedTargetDir, error: getErrorMessage(err) },
            }
          );
          const userDataFolder = getUserDataFolderFn();
          const fallbackItemId = existingItem?.id || payload.itemId || '';
          if (userDataFolder && fallbackItemId) {
            await persistArchiveMetaEnrichmentFn({
              absItemDir: resolvedTargetDir,
              itemId: fallbackItemId,
              enrichment: enrichmentInput,
              writeToArchive: false,
              userDataFolder,
              logger,
              nowFn,
              fileExistsFn,
              readJsonFn,
              writeJsonFn,
            });
          }
        }
      }

      // Optional Icon aus erkannter lokaler .exe extrahieren (nur wenn Archiv beschreibbar und noch kein Icon vorhanden)
      if (!archiveFallbackUsed && pcOutcome.autoPath && !existingItem?.icon) {
        try {
          await extractExeIconFn(pcOutcome.autoPath, resolvedTargetDir);
        } catch {
          // Icon-Extraktion ist optional
        }
      }

      // 5. Einzelordner-Rescan & lokale Versionspruefung ausfuehren
      await scanSingleFolderFn(resolvedTargetDir);
      let catalogAfter = await loadCatalogFn();
      let updatedItem = findCatalogItemForTarget(catalogAfter, resolvedTargetDir, payload.itemId || existingItem?.id);

      const resolvedItemId = updatedItem?.id || existingItem?.id || payload.itemId || '';
      if (pcOutcome.pcDetected && resolvedItemId) {
        try {
          await scanLocalVersionsFn({ itemIds: [resolvedItemId], silent: true });
          catalogAfter = await loadCatalogFn();
          updatedItem = findCatalogItemForTarget(catalogAfter, resolvedTargetDir, resolvedItemId) || updatedItem;
        } catch {
          // Lokale Versionspruefung ist optional
        }
      }

      // Bei Read-Only-Fallback die lokal angereicherten Werte fuer die Vollstaendigkeitspruefung einblenden
      const effectiveItemForReport: CatalogItem | null = updatedItem
        ? archiveFallbackUsed
          ? {
              ...updatedItem,
              name: typeof nextMeta.name === 'string' ? nextMeta.name : updatedItem.name,
              packageManager:
                typeof nextMeta.packageManager === 'string' ? nextMeta.packageManager : updatedItem.packageManager,
              packageId: typeof nextMeta.packageId === 'string' ? nextMeta.packageId : updatedItem.packageId,
              wingetId: typeof nextMeta.wingetId === 'string' ? nextMeta.wingetId : updatedItem.wingetId,
              providerBindings:
                Array.isArray(nextMeta.providerBindings) && nextMeta.providerBindings.length > 0
                  ? (nextMeta.providerBindings as ProviderBinding[])
                  : updatedItem.providerBindings,
              description: typeof nextMeta.description === 'string' ? nextMeta.description : updatedItem.description,
              autoPaths: Array.isArray(nextMeta.autoPaths) ? (nextMeta.autoPaths as string[]) : updatedItem.autoPaths,
            }
          : updatedItem
        : null;

      const missingInfo = evaluateOnboardingCompleteness({
        packageManager: effectiveItemForReport?.packageManager ?? (nextMeta.packageManager as string | undefined),
        packageId: effectiveItemForReport?.packageId ?? (nextMeta.packageId as string | undefined),
        wingetId: effectiveItemForReport?.wingetId ?? (nextMeta.wingetId as string | undefined),
        providerBindings:
          effectiveItemForReport?.providerBindings ?? (nextMeta.providerBindings as ProviderBinding[] | undefined),
        description: effectiveItemForReport?.description ?? (nextMeta.description as string | undefined),
        links:
          effectiveItemForReport?.links && effectiveItemForReport.links.length > 0
            ? effectiveItemForReport.links
            : normalizeLinksRecord(nextMeta.links),
        homepage: candidate?.homepage || '',
        tags: effectiveItemForReport?.subCategories || (nextMeta.tags as string[] | undefined),
        pcDetected: pcOutcome.pcDetected,
        autoPaths: effectiveItemForReport?.autoPaths ?? (nextMeta.autoPaths as string[] | undefined),
        installPaths: effectiveItemForReport?.installPaths ?? (nextMeta.installPaths as string[] | undefined),
        isInstalled: Boolean(effectiveItemForReport?.isInstalled || pcOutcome.pcDetected),
        detectedName: effectiveItemForReport?.detectedName ?? bestDetectedName,
      });

      return {
        success: true,
        targetDir: resolvedTargetDir,
        itemId: resolvedItemId,
        displayName,
        item: effectiveItemForReport,
        primaryProvider: candidate?.primaryProvider || null,
        primaryProviderName: candidate?.primaryProviderName || null,
        secondaryBindings: candidate ? candidate.secondaryBindings : [],
        enrichedFields: [...enrichedFields],
        pcDetected: pcOutcome.pcDetected,
        missingInfo,
        archiveFallbackUsed,
      };
    } catch (err: unknown) {
      return {
        success: false,
        error: getErrorMessage(err, 'Ordner-Onboarding konnte nicht angewendet werden.'),
      };
    }
  }

  async function prepareFolderOnboarding(
    payload: PrepareFolderOnboardingPayload
  ): Promise<PrepareFolderOnboardingResult> {
    const rawTargetDir = typeof payload?.targetDir === 'string' ? payload.targetDir.trim() : '';
    if (!rawTargetDir) {
      return { success: false, error: 'Kein Zielordner angegeben.' };
    }
    const resolvedTargetDir = path.resolve(rawTargetDir);
    if (!isInsideTargetDirFn(resolvedTargetDir)) {
      return {
        success: false,
        error: 'Sicherheitsverletzung: Ordner liegt ausserhalb des konfigurierten Software-Verzeichnisses.',
      };
    }

    const rawFolderName = path.basename(resolvedTargetDir);
    const displayName = formatFolderNameAsDisplayName(rawFolderName) || rawFolderName;

    try {
      const [catalog, existingMetaRes] = await Promise.all([
        loadCatalogFn(),
        readExistingMetaAsync(resolvedTargetDir, displayName),
      ]);
      const item = findCatalogItemForTarget(catalog, resolvedTargetDir, payload.itemId);
      const itemId = item?.id || payload.itemId || '';

      // 1. Bestehende gepflegte meta.json respektieren (kein interaktiver Dialog, kein Ueberschreiben)
      if (existingMetaRes.exists && hasCuratedMetaJson(existingMetaRes.meta, rawFolderName)) {
        const hasPaths =
          (Array.isArray(item?.autoPaths) && item.autoPaths.length > 0) ||
          (Array.isArray(item?.installPaths) && item.installPaths.length > 0);
        let pcDetected = Boolean(item?.isInstalled || hasPaths);
        let latestItem = item;

        if (!hasPaths) {
          const silentApply = await applyFolderOnboarding({
            targetDir: resolvedTargetDir,
            itemId,
            candidate: null,
            origin: 'auto',
            skipProvider: true,
          });
          if (silentApply.success) {
            pcDetected = Boolean(silentApply.pcDetected || pcDetected);
            latestItem = silentApply.item || item;
          }
        }

        const existingPm =
          (typeof existingMetaRes.meta.packageManager === 'string' && existingMetaRes.meta.packageManager) ||
          (typeof existingMetaRes.meta.wingetId === 'string' && existingMetaRes.meta.wingetId ? 'winget' : null);

        return {
          success: true,
          status: 'skipped-existing',
          targetDir: resolvedTargetDir,
          itemId: latestItem?.id || itemId,
          displayName:
            (typeof existingMetaRes.meta.name === 'string' && existingMetaRes.meta.name.trim()) || displayName,
          item: latestItem,
          primaryProvider: existingPm || null,
          enrichedFields: [],
          pcDetected,
          missingInfo: evaluateOnboardingCompleteness({
            ...latestItem,
            pcDetected,
          }),
        };
      }

      // 2. Aktive suchbare Paketmanager in exakter providerPriority-Reihenfolge bestimmen
      const cfg: OnboardingConfigLike = getConfigFn() || {};
      const enabledSearchable = getEnabledProvidersFn().filter(
        (p) => p && !NON_ONLINE_ONBOARDING_PROVIDERS.has(normalizeProviderId(p.id)) && Boolean(p.capabilities?.search)
      );
      const searchableIds = enabledSearchable.map((p) => normalizeProviderId(p.id)).filter(Boolean);
      const providerNames: Record<string, string> = {};
      for (const p of enabledSearchable) {
        const cleanId = normalizeProviderId(p.id);
        if (cleanId) providerNames[cleanId] = p.name || cleanId;
      }

      const orderedProviderIds = normalizeProviderPriority(cfg.providerPriority, searchableIds).filter(
        (id) => !NON_ONLINE_ONBOARDING_PROVIDERS.has(id) && searchableIds.includes(id)
      );

      const fp = getBinaryFingerprint(item);
      const queries = buildOnboardingSearchQueries({
        folderName: rawFolderName,
        displayName,
        binaryFingerprint: fp,
        detectedName: item?.detectedName,
      });

      const resultsByProvider: Record<string, OnboardingSearchCandidateInput[]> = {};

      if (orderedProviderIds.length > 0 && queries.length > 0) {
        const mergeSearchResponse = (res: SearchAcrossProvidersResponseLike | null | undefined): void => {
          if (!res?.byProvider) return;
          for (const [provKey, bucket] of Object.entries(res.byProvider)) {
            const cleanPm = normalizeProviderId(provKey);
            if (!cleanPm || NON_ONLINE_ONBOARDING_PROVIDERS.has(cleanPm)) continue;
            if (bucket.providerName && !providerNames[cleanPm]) {
              providerNames[cleanPm] = bucket.providerName;
            }
            if (!Array.isArray(bucket.results) || bucket.results.length === 0) continue;
            if (!resultsByProvider[cleanPm]) resultsByProvider[cleanPm] = [];
            resultsByProvider[cleanPm].push(...bucket.results);
          }
        };

        const firstSearch = await searchAcrossProvidersFn(queries[0], {
          providerIds: orderedProviderIds,
          limit: 10,
        });
        mergeSearchResponse(firstSearch);

        // Falls ein zweiter Suchbegriff existiert (z. B. aus Binary-Fingerprint) und der erste noch keinen
        // eindeutigen Gewinner lieferte, zusaetzlich suchen und Ergebnisse zusammenfuehren.
        if (queries.length > 1) {
          const preliminary = evaluateFolderOnboardingCandidates({
            folderName: rawFolderName,
            displayName,
            binaryFingerprint: fp,
            detectedName: item?.detectedName,
            matchAliases: item?.matchAliases,
            searchNames: item?.searchNames,
            providerPriority: orderedProviderIds,
            enabledProviders: searchableIds,
            resultsByProvider,
            providerNames,
            rejectedBindings: item?.rejectedBindings,
          });
          if (preliminary.status !== 'auto-complete') {
            const secondSearch = await searchAcrossProvidersFn(queries[1], {
              providerIds: orderedProviderIds,
              limit: 10,
            });
            mergeSearchResponse(secondSearch);
          }
        }
      }

      // 3. Entscheidungslogik streng entlang providerPriority ausfuehren
      const evaluation = evaluateFolderOnboardingCandidates({
        folderName: rawFolderName,
        displayName,
        binaryFingerprint: fp,
        detectedName: item?.detectedName,
        matchAliases: item?.matchAliases,
        searchNames: item?.searchNames,
        providerPriority: orderedProviderIds,
        enabledProviders: searchableIds,
        resultsByProvider,
        providerNames,
        rejectedBindings: item?.rejectedBindings,
      });

      if (evaluation.status === 'auto-complete' && evaluation.winner) {
        const applied = await applyFolderOnboarding({
          targetDir: resolvedTargetDir,
          itemId,
          candidate: evaluation.winner,
          origin: 'auto',
        });
        if (!applied.success) {
          return {
            success: false,
            error: applied.error || 'Automatische Vervollstaendigung fehlgeschlagen.',
          };
        }
        return {
          success: true,
          status: 'auto-completed',
          targetDir: resolvedTargetDir,
          itemId: applied.itemId || itemId,
          displayName: applied.displayName || evaluation.displayName,
          item: applied.item,
          winner: evaluation.winner,
          candidates: evaluation.candidates,
          primaryProvider: applied.primaryProvider,
          primaryProviderName: applied.primaryProviderName || evaluation.winner.primaryProviderName,
          secondaryBindings: applied.secondaryBindings || evaluation.winner.secondaryBindings,
          enrichedFields: applied.enrichedFields || [],
          pcDetected: Boolean(applied.pcDetected),
          missingInfo: applied.missingInfo,
          archiveFallbackUsed: Boolean(applied.archiveFallbackUsed),
        };
      }

      if (evaluation.status === 'needs-selection') {
        return {
          success: true,
          status: 'needs-selection',
          targetDir: resolvedTargetDir,
          itemId,
          displayName: evaluation.displayName,
          item,
          winner: null,
          candidates: evaluation.candidates,
          primaryProvider: null,
          primaryProviderName: null,
          secondaryBindings: [],
          enrichedFields: [],
          pcDetected: Boolean(item?.isInstalled),
          missingInfo: evaluateOnboardingCompleteness(item),
        };
      }

      // not-found: Trotzdem lokale PC-Erkennung und bereinigten Namen anwenden
      const notFoundApply = await applyFolderOnboarding({
        targetDir: resolvedTargetDir,
        itemId,
        candidate: null,
        origin: 'auto',
        skipProvider: true,
      });

      return {
        success: true,
        status: 'not-found',
        targetDir: resolvedTargetDir,
        itemId: notFoundApply.itemId || itemId,
        displayName: evaluation.displayName,
        item: notFoundApply.item || item,
        winner: null,
        candidates: [],
        primaryProvider: null,
        primaryProviderName: null,
        secondaryBindings: [],
        enrichedFields: notFoundApply.enrichedFields || [],
        pcDetected: Boolean(notFoundApply.pcDetected),
        missingInfo: notFoundApply.missingInfo || evaluateOnboardingCompleteness(notFoundApply.item || item),
        archiveFallbackUsed: Boolean(notFoundApply.archiveFallbackUsed),
      };
    } catch (err: unknown) {
      return {
        success: false,
        error: getErrorMessage(err, 'Ordner-Onboarding fehlgeschlagen.'),
      };
    }
  }

  return {
    prepareFolderOnboarding,
    applyFolderOnboarding,
  };
}

let activeOnboardingService = createFolderOnboardingService();

export function configureFolderOnboardingService(deps: FolderOnboardingServiceDeps): void {
  activeOnboardingService = createFolderOnboardingService(deps);
}

export function prepareFolderOnboarding(
  payload: PrepareFolderOnboardingPayload
): Promise<PrepareFolderOnboardingResult> {
  return activeOnboardingService.prepareFolderOnboarding(payload);
}

export function applyFolderOnboarding(payload: ApplyFolderOnboardingPayload): Promise<ApplyFolderOnboardingResult> {
  return activeOnboardingService.applyFolderOnboarding(payload);
}
