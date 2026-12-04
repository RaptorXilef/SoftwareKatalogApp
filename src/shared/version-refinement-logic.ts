/**
 * Reine, testbare Logik zur Praezisierung gekuerzter Windows-Registry-Versionen
 * (z. B. Speccy: Registry meldet "1.34", installierte EXE oder erfolgreiches Update ist "1.34.84").
 *
 * WICHTIG: Veraendert NICHT den allgemeinen Versionsvergleich (`1.34` bleibt < `1.34.84`),
 * sondern loest gezielt zweistufig auf:
 * 1. PE-Versions-Praezisierung anhand der installierten Haupt-.exe.
 * 2. Post-Update-Praefix-Verifikation als atomar persistierter Fallback.
 */

import { compareVersions, extractVersion } from './version.ts';

export interface VerifiedUpdateVersionEntry {
  reportedVersion: string;
  verifiedVersion: string;
  updatedAt: number;
}

export type VerifiedUpdateVersionMap = Record<string, VerifiedUpdateVersionEntry>;

export interface VerifiedVersionKeyInput {
  id?: string | null;
  itemId?: string | null;
  archiveItemId?: string | null;
  name?: string | null;
  packageManager?: string | null;
  packageId?: string | null;
  wingetId?: string | null;
  providerBindings?: readonly ({ provider?: unknown; packageId?: unknown } | null | undefined)[] | null;
}

export interface ResolveEffectiveVersionOptions {
  reportedVersion: string | null | undefined;
  keys: readonly string[];
  verifiedMap: Readonly<Record<string, VerifiedUpdateVersionEntry | undefined>> | null | undefined;
}

export interface ResolveEffectiveVersionResult {
  version: string;
  fromVerifiedFallback: boolean;
  staleKeys: string[];
}

function normalizeVerifiedNameKey(rawName: string | null | undefined): string {
  const clean = String(rawName || '')
    .trim()
    .replace(/\s+\(?(?:x64|x86|arm64|64-?bit|32-?bit|current user|user|portable)\)?/gi, '')
    .replace(/\s+v?\d+(?:\.\d+)+.*$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]+/g, ' ')
    .trim();
  return clean.length >= 3 ? clean : '';
}

function parsePureNumericSegments(rawVersion: string | null | undefined): number[] | null {
  const extracted = extractVersion(rawVersion);
  if (!extracted) return null;
  // Pre-Release- oder Buchstaben-Versionen nicht als gekuerztes numerisches Praefix behandeln
  if (!/^\d+(?:\.\d+)*$/.test(extracted)) return null;
  const parts = extracted.split('.').map((seg) => Number(seg));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return parts;
}

/**
 * Normalisiert eine PE-Version (entfernt rein triviale 4. Stelle ".0" wie 1.34.84.0 -> 1.34.84).
 */
function normalizePeVersionString(rawVersion: string | null | undefined): string | null {
  const extracted = extractVersion(rawVersion);
  if (!extracted) return null;
  if (/^\d+\.\d+\.\d+\.0$/.test(extracted)) {
    return extracted.slice(0, -2);
  }
  return extracted;
}

/**
 * Erkennt Windows-PE-Null-Padding zwischen 4-Segment-Build-Version (`Major.Minor.0.Build`, z. B. "1.34.0.84")
 * und der zugehoerigen 3-Segment-Release-Version (`Major.Minor.Build`, z. B. "1.34.84").
 * Bewahrt echte Patch-Updates (`1.34.0.84` vs. `1.34.85`, `1.34.1`, `1.35`).
 */
export function isZeroPaddedPeVersionMatch(vA: string | null | undefined, vB: string | null | undefined): boolean {
  const partsA = parsePureNumericSegments(vA);
  const partsB = parsePureNumericSegments(vB);
  if (!partsA || !partsB) return false;

  const checkFourVsThree = (four: number[], three: number[]): boolean =>
    four.length === 4 &&
    three.length === 3 &&
    four[0] === three[0] &&
    four[1] === three[1] &&
    four[2] === 0 &&
    four[3] > 0 &&
    four[3] === three[2];

  return checkFourVsThree(partsA, partsB) || checkFourVsThree(partsB, partsA);
}

/**
 * Erkennt kurze Registry-Versionen mit 1-2 numerischen Segmenten (z. B. "1.34", "2"),
 * die typischerweise Kandidaten fuer eine PE-Versions-Praezisierung sind.
 */
export function isShortRegistryVersion(rawVersion: string | null | undefined): boolean {
  const parts = parsePureNumericSegments(rawVersion);
  return Boolean(parts && parts.length >= 1 && parts.length <= 2);
}

/**
 * Prueft, ob `candidateVersion` eine echte, praezisere Verfeinerung des gekuerzten Praefixes
 * `shortVersion` ist (z. B. "1.34" -> "1.34.84" oder "1.34.0.84", NICHT "1.34" -> "1.35.0"
 * und NICHT "1.34" -> "1.34.0.0").
 */
export function isRefinedVersionOfPrefix(
  shortVersion: string | null | undefined,
  candidateVersion: string | null | undefined
): boolean {
  const shortParts = parsePureNumericSegments(shortVersion);
  const candParts = parsePureNumericSegments(candidateVersion);
  if (!shortParts || !candParts) return false;
  if (shortParts.length < 1 || shortParts.length > 2) return false;
  if (candParts.length <= shortParts.length) return false;

  for (let i = 0; i < shortParts.length; i++) {
    if (candParts[i] !== shortParts[i]) return false;
  }

  let hasPositiveTail = false;
  for (let i = shortParts.length; i < candParts.length; i++) {
    if (candParts[i] > 0) {
      hasPositiveTail = true;
      break;
    }
  }
  return hasPositiveTail;
}

/**
 * Prueft, ob eine lokal gemeldete Version (`reportedVersion`, z. B. "1.34" oder "1.34.0.84")
 * zu einer verifizierten Zielversion (`targetVersion`, z. B. "1.34.84") passt.
 */
export function isCompatibleReportedVersion(
  reportedVersion: string | null | undefined,
  targetVersion: string | null | undefined
): boolean {
  return (
    isRefinedVersionOfPrefix(reportedVersion, targetVersion) ||
    isZeroPaddedPeVersionMatch(reportedVersion, targetVersion)
  );
}

/**
 * Waehlt beim Zusammenfuehren von PC-Scan-Version (`primaryVer`) und Archiv-Cache-Version (`secondaryVer`)
 * die praezisere Variante, ohne echte Versionswechsel zu blockieren.
 * Beispiel: `primaryVer = "1.34"` + `secondaryVer = "1.34.84"` -> `"1.34.84"`,
 * aber `primaryVer = "1.35.0"` + `secondaryVer = "1.34.84"` -> `"1.35.0"`.
 */
export function pickMorePreciseInstalledVersion(
  primaryVer: string | null | undefined,
  secondaryVer: string | null | undefined
): string | null {
  const cleanPrimary = String(primaryVer || '').trim();
  const cleanSecondary = String(secondaryVer || '').trim();
  if (!cleanPrimary) return cleanSecondary || null;
  if (!cleanSecondary) return cleanPrimary;

  if (isRefinedVersionOfPrefix(cleanPrimary, cleanSecondary)) {
    return cleanSecondary;
  }
  const primaryParts = parsePureNumericSegments(cleanPrimary);
  const secondaryParts = parsePureNumericSegments(cleanSecondary);
  if (
    primaryParts?.length === 4 &&
    secondaryParts?.length === 3 &&
    isZeroPaddedPeVersionMatch(cleanPrimary, cleanSecondary)
  ) {
    return cleanSecondary;
  }
  return cleanPrimary;
}

/**
 * Waehlt aus PE-Kandidaten (`ProductVersion`, `FileVersion`) die beste praezisere Version
 * fuer eine gekuerzte Registry-Version aus. Bevorzugt 3-Segment-Werte (z. B. "1.34.84")
 * gegenueber 4-Segment-Null-Padding ("1.34.0.84") bei identischem Praefix.
 */
export function pickBestPeRefinedVersion(
  shortVersion: string | null | undefined,
  candidates: readonly (string | null | undefined)[]
): string | null {
  if (!isShortRegistryVersion(shortVersion)) return null;

  const valid: string[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    const norm = normalizePeVersionString(raw);
    if (!norm || seen.has(norm)) continue;
    if (!isRefinedVersionOfPrefix(shortVersion, norm)) continue;
    seen.add(norm);
    valid.push(norm);
  }

  if (valid.length === 0) return null;
  if (valid.length === 1) return valid[0];

  const scoreCandidate = (ver: string): number => {
    const parts = ver.split('.').map((p) => Number(p));
    let score = 0;
    // 3-Segment-Versionen mit nicht-null Patch (z. B. 1.34.84) gegenueber 1.34.0.84 bevorzugen
    if (parts.length === 3 && parts[2] > 0) score += 20;
    else if (parts.length === 4 && parts[2] > 0) score += 10;
    else if (parts.length === 4 && parts[2] === 0 && parts[3] > 0) score += 5;
    return score;
  };

  valid.sort((a, b) => {
    const scoreDiff = scoreCandidate(b) - scoreCandidate(a);
    if (scoreDiff !== 0) return scoreDiff;
    return compareVersions(b, a, 0);
  });

  return valid[0];
}

/**
 * Erzeugt stabile, normalisierte Schluessel fuer den Post-Update-Praefix-Store.
 */
export function buildVerifiedVersionKeys(input: VerifiedVersionKeyInput | null | undefined): string[] {
  if (!input) return [];
  const keys: string[] = [];
  const seen = new Set<string>();
  const push = (key: string): void => {
    if (!key || seen.has(key)) return;
    seen.add(key);
    keys.push(key);
  };

  const pm = String(input.packageManager || (input.wingetId ? 'winget' : ''))
    .trim()
    .toLowerCase();
  const pid = String(input.packageId || input.wingetId || '')
    .trim()
    .toLowerCase();
  if (pm && pid && pm !== 'archive' && pm !== 'registry') {
    push(`pm:${pm}:${pid}`);
  }

  if (Array.isArray(input.providerBindings)) {
    for (const binding of input.providerBindings) {
      const bPm = String(binding?.provider || '')
        .trim()
        .toLowerCase();
      const bPid = String(binding?.packageId || '')
        .trim()
        .toLowerCase();
      if (bPm && bPid && bPm !== 'archive' && bPm !== 'registry') {
        push(`pm:${bPm}:${bPid}`);
      }
    }
  }

  const archiveId = String(input.archiveItemId || '').trim();
  if (archiveId) {
    push(`archive:${archiveId}`);
  }

  const itemId = String(input.itemId || input.id || '').trim();
  if (itemId) {
    const lowerId = itemId.toLowerCase();
    if (!lowerId.startsWith('pm:') && !lowerId.startsWith('archive:') && !lowerId.startsWith('name:')) {
      push(`id:${lowerId}`);
    } else {
      push(lowerId);
    }
  }

  const normName = normalizeVerifiedNameKey(input.name);
  if (normName) {
    push(`name:${normName}`);
  }

  return keys;
}

/**
 * Bereinigt eine persistierte `verifiedUpdateVersions`-Map (fuer Schema-Validierung & Laden).
 */
export function sanitizeVerifiedUpdateVersions(raw: unknown): VerifiedUpdateVersionMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: VerifiedUpdateVersionMap = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = String(key || '').trim();
    if (!cleanKey || !val || typeof val !== 'object' || Array.isArray(val)) continue;
    const rec = val as Record<string, unknown>;
    const reported = extractVersion(typeof rec.reportedVersion === 'string' ? rec.reportedVersion : '');
    const verified = extractVersion(typeof rec.verifiedVersion === 'string' ? rec.verifiedVersion : '');
    if (!reported || !verified) continue;
    if (!isCompatibleReportedVersion(reported, verified)) continue;
    const updatedAt = Number(rec.updatedAt);
    out[cleanKey] = {
      reportedVersion: reported,
      verifiedVersion: verified,
      updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? Math.trunc(updatedAt) : 0,
    };
  }
  return out;
}

/**
 * Berechnet den zu speichernden Post-Update-Praefix-Eintrag nach einem erfolgreichen Update.
 * Gibt `null` zurueck, wenn kein Praefix-Fallback noetig oder gueltig ist.
 */
export function buildVerifiedPrefixRecord({
  reportedVersion,
  targetVersion,
  previousVersion = null,
  now = Date.now(),
}: {
  reportedVersion?: string | null;
  targetVersion: string | null | undefined;
  previousVersion?: string | null;
  now?: number;
}): VerifiedUpdateVersionEntry | null {
  const normTarget = normalizePeVersionString(targetVersion);
  if (!normTarget) return null;
  const targetParts = parsePureNumericSegments(normTarget);
  if (!targetParts || targetParts.length < 3) return null;

  const normReported = extractVersion(reportedVersion || '');
  if (normReported && isCompatibleReportedVersion(normReported, normTarget)) {
    return {
      reportedVersion: normReported,
      verifiedVersion: normTarget,
      updatedAt: Math.trunc(now),
    };
  }

  // Falls kein direkter Post-Install-Registry-Read stattfand (z. B. Provider-Upgrade),
  // aber das Programm nachweislich kurze 1-2-stellige Versionen meldete (z. B. "1.33" -> Ziel "1.34.84"):
  // Praefix gleicher Segmentlaenge ("1.34") vormerken; meldet die Registry spaeter direkt "1.34.84",
  // greift der Eintrag automatisch nicht und wird bereinigt.
  if (!normReported && previousVersion && isShortRegistryVersion(previousVersion)) {
    const prevParts = parsePureNumericSegments(previousVersion);
    if (prevParts && prevParts.length >= 1 && prevParts.length <= 2) {
      const derivedPrefix = targetParts.slice(0, prevParts.length).join('.');
      if (isRefinedVersionOfPrefix(derivedPrefix, normTarget)) {
        return {
          reportedVersion: derivedPrefix,
          verifiedVersion: normTarget,
          updatedAt: Math.trunc(now),
        };
      }
    }
  }

  return null;
}

/**
 * Loest fuer eine gemeldete lokale Version (z. B. "1.34" oder "1.34.0.84") den ggf. gespeicherten
 * Post-Update-Praefix-Fallback (z. B. "1.34.84") auf.
 * Sobald sich die gemeldete Version auf einen anderen Stand aendert, werden veraltete Schluessel als `staleKeys` gemeldet.
 */
export function resolveEffectiveInstalledVersion({
  reportedVersion,
  keys,
  verifiedMap,
}: ResolveEffectiveVersionOptions): ResolveEffectiveVersionResult {
  const cleanReported = extractVersion(reportedVersion || '') || String(reportedVersion || '').trim();
  if (!cleanReported || !verifiedMap || keys.length === 0) {
    return { version: cleanReported, fromVerifiedFallback: false, staleKeys: [] };
  }

  const staleKeys: string[] = [];
  for (const key of keys) {
    const entry = verifiedMap[key];
    if (!entry) continue;
    if (
      (entry.reportedVersion === cleanReported || isZeroPaddedPeVersionMatch(cleanReported, entry.verifiedVersion)) &&
      isCompatibleReportedVersion(cleanReported, entry.verifiedVersion)
    ) {
      return {
        version: entry.verifiedVersion,
        fromVerifiedFallback: true,
        staleKeys: [],
      };
    }
    if (cleanReported === entry.verifiedVersion) {
      return {
        version: cleanReported,
        fromVerifiedFallback: false,
        staleKeys: [],
      };
    }
    staleKeys.push(key);
  }

  return {
    version: cleanReported,
    fromVerifiedFallback: false,
    staleKeys,
  };
}
