/**
 * Asynchrone, nicht-blockierende PE-Versions-Praezisierung fuer Windows-Registry-Eintraege
 * mit gekuerzter DisplayVersion (z. B. Speccy "1.34" -> "1.34.84" aus Speccy64.exe).
 * Nutzt einen leichten Pfad+mtime+size-Cache und liest gezielt nur PE-Header + RT_VERSION.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import {
  type BinaryFingerprintRecord,
  type BinaryStatMeta,
  extractExeFingerprint,
} from '../scanner/binary-metadata-reader.ts';
import {
  expandWindowsEnvVars,
  isGenericIconSource,
  isIgnoredExecutableName,
  parseDisplayIcon,
  scoreExecutableCandidate,
} from '../shared/icon-logic.ts';
import { isShortRegistryVersion, pickBestPeRefinedVersion } from '../shared/version-refinement-logic.ts';

const MAX_PE_VERSION_CACHE_ENTRIES = 500;

const GENERIC_INSTALL_DIRS = new Set([
  'c:',
  'c:\\program files',
  'c:\\program files (x86)',
  'c:\\program files\\common files',
  'c:\\program files (x86)\\common files',
  'c:\\windows',
  'c:\\windows\\system32',
  'c:\\windows\\syswow64',
  'c:\\programdata',
]);

interface CachedPeVersion {
  fileSize: number;
  fileMtimeMs: number;
  fileVersion: string;
  productVersion: string;
}

export interface PeVersionPair {
  fileVersion: string;
  productVersion: string;
}

export interface PeVersionRefinerDeps {
  statFn?: (filePath: string) => Promise<{ size: number; mtimeMs: number; isFile?: () => boolean }>;
  readdirFn?: (dirPath: string) => Promise<Array<{ name: string; isFile: () => boolean }>>;
  extractExeFn?: (absPath: string, statMeta: BinaryStatMeta) => Promise<BinaryFingerprintRecord | null>;
  env?: Record<string, unknown>;
}

export interface RefineableRegistryEntry {
  displayName: string;
  displayVersion: string;
  registryDisplayVersion?: string;
  displayIcon?: string;
  installLocation?: string;
}

const peVersionCache = new Map<string, CachedPeVersion>();

/**
 * Leert den In-Memory-PE-Versions-Cache (z. B. beim Tray-Hibernate oder in Tests).
 */
export function clearPeVersionCache(): void {
  peVersionCache.clear();
}

function normalizeCachePath(filePath: string): string {
  return path.resolve(filePath).toLowerCase();
}

function isGenericDir(dirPath: string): boolean {
  const norm = String(dirPath || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase();
  if (!norm) return true;
  if (GENERIC_INSTALL_DIRS.has(norm)) return true;
  if (/^[a-z]:$/.test(norm)) return true;
  if (/\\appdata\\(local|roaming|local\\programs)$/.test(norm)) return true;
  return false;
}

/**
 * Liest PE-FileVersion & ProductVersion einer .exe asynchron mit leichtem (path, size, mtime)-Cache.
 */
export async function readExeVersionsCached(
  absExePath: string,
  {
    statFn = (p) => fs.stat(p),
    extractExeFn = (p, meta) => extractExeFingerprint(p, meta),
  }: Pick<PeVersionRefinerDeps, 'statFn' | 'extractExeFn'> = {}
): Promise<PeVersionPair | null> {
  const cleanPath = String(absExePath || '').trim();
  if (!cleanPath?.toLowerCase().endsWith('.exe')) return null;

  let st: { size: number; mtimeMs: number; isFile?: () => boolean };
  try {
    st = await statFn(cleanPath);
  } catch {
    return null;
  }

  if (typeof st.isFile === 'function' && !st.isFile()) return null;
  const fileSize = Number(st.size);
  const fileMtimeMs = Math.floor(Number(st.mtimeMs) || 0);
  if (!(fileSize >= 64)) return null;

  const cacheKey = normalizeCachePath(cleanPath);
  const cached = peVersionCache.get(cacheKey);
  if (cached && cached.fileSize === fileSize && cached.fileMtimeMs === fileMtimeMs) {
    return { fileVersion: cached.fileVersion, productVersion: cached.productVersion };
  }

  try {
    const fp = await extractExeFn(cleanPath, {
      fileName: path.basename(cleanPath),
      fileSize,
      fileMtimeMs,
    });
    const pair: PeVersionPair = {
      fileVersion: fp?.fileVersion || '',
      productVersion: fp?.productVersion || '',
    };

    if (peVersionCache.size >= MAX_PE_VERSION_CACHE_ENTRIES) {
      const oldestKey = peVersionCache.keys().next().value;
      if (oldestKey) peVersionCache.delete(oldestKey);
    }
    peVersionCache.set(cacheKey, {
      fileSize,
      fileMtimeMs,
      fileVersion: pair.fileVersion,
      productVersion: pair.productVersion,
    });

    if (!pair.fileVersion && !pair.productVersion) return null;
    return pair;
  } catch {
    return null;
  }
}

function normalizeExeBaseStem(fileName: string): string {
  const stem = path
    .basename(fileName, path.extname(fileName))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
  return stem.replace(/(?:x64|x86|arm64|win64|win32|64|32)$/, '') || stem;
}

function is64BitExeName(fileName: string): boolean {
  const stem = path.basename(fileName, path.extname(fileName)).toLowerCase();
  return /(?:x64|win64|amd64|arm64|64)$/.test(stem);
}

function hasDisplayNameTokenMatch(fileName: string, displayName: string): boolean {
  const baseStem = normalizeExeBaseStem(fileName);
  if (baseStem.length < 3) return false;
  const tokens = String(displayName || '')
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((tok) => tok.length >= 3);
  return tokens.some((tok) => baseStem === tok || baseStem.startsWith(tok) || tok.startsWith(baseStem));
}

/**
 * Ermittelt geordnete Haupt-.exe-Kandidaten fuer einen Registry-Eintrag:
 * 1. DisplayIcon ohne ",0"-Suffix (sofern keine generische/Uninstaller-EXE),
 * 2. Beste Namensuebereinstimmung(en) in InstallLocation (Uninstaller ignoriert, *64.exe bei Paar-EXEs bevorzugt).
 */
async function resolveCandidateExesForRegistryEntry(
  entry: { displayName?: string; displayIcon?: string; installLocation?: string },
  {
    statFn = (p) => fs.stat(p),
    readdirFn = (dir) => fs.readdir(dir, { withFileTypes: true }),
    env = process.env,
  }: Pick<PeVersionRefinerDeps, 'statFn' | 'readdirFn' | 'env'> = {}
): Promise<string[]> {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (exePath: string): void => {
    const key = normalizeCachePath(exePath);
    if (!key || seen.has(key)) return;
    seen.add(key);
    candidates.push(exePath);
  };

  // 1. DisplayIcon (ohne ",0"-Index)
  if (entry.displayIcon) {
    const parsed = parseDisplayIcon(entry.displayIcon, env);
    if (parsed.path && parsed.ext === '.exe' && !parsed.isGeneric && !isIgnoredExecutableName(parsed.path)) {
      try {
        const st = await statFn(parsed.path);
        if (typeof st.isFile !== 'function' || st.isFile()) {
          pushUnique(parsed.path);
        }
      } catch {
        // Fallback auf InstallLocation
      }
    }
  }

  // 2. Haupt-.exe direkt in InstallLocation (nicht rekursiv, nicht in generischen Systemordnern)
  const rawLoc = String(entry.installLocation || '')
    .trim()
    .replace(/^["']|["']$/g, '');
  const cleanLoc = expandWindowsEnvVars(rawLoc, env).trim();
  if (!cleanLoc || isGenericDir(cleanLoc)) return candidates;

  let dirEntries: Array<{ name: string; isFile: () => boolean }>;
  try {
    dirEntries = await readdirFn(cleanLoc);
  } catch {
    return candidates;
  }

  const prefer64Bit = process.arch === 'x64' || process.arch === 'arm64';
  const scored: Array<{ fullPath: string; name: string; baseStem: string; score: number }> = [];
  for (const dirent of dirEntries) {
    if (!dirent.isFile()) continue;
    if (!dirent.name.toLowerCase().endsWith('.exe')) continue;
    if (isGenericIconSource(dirent.name) || isIgnoredExecutableName(dirent.name)) continue;
    const fullPath = path.join(cleanLoc, dirent.name);
    let score = scoreExecutableCandidate(fullPath, {
      appName: entry.displayName || '',
      rootDir: cleanLoc,
    });
    if (score < 0) continue;
    if (hasDisplayNameTokenMatch(dirent.name, entry.displayName || '')) {
      score += 35;
    }
    if (prefer64Bit && is64BitExeName(dirent.name)) {
      score += 12;
    }
    scored.push({
      fullPath,
      name: dirent.name,
      baseStem: normalizeExeBaseStem(dirent.name),
      score,
    });
  }

  if (scored.length === 0) return candidates;
  if (scored.length === 1) {
    pushUnique(scored[0].fullPath);
    return candidates;
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored[0];
  const second = scored[1];
  const sameAppArchPair = Boolean(top.baseStem && top.baseStem === second.baseStem);

  // Bei mehreren .exe-Dateien waehlen, wenn eindeutiger Namenstreffer oder 32/64-Bit-Paar (z. B. Speccy64.exe + Speccy.exe)
  if (sameAppArchPair || (top.score >= 60 && top.score > second.score)) {
    pushUnique(top.fullPath);
    if (sameAppArchPair) {
      pushUnique(second.fullPath);
    }
  }

  return candidates;
}

/**
 * Verfeinert eine einzelne gekuerzte Version anhand einer bekannten .exe-Datei.
 */
export async function refineShortVersionFromExe(
  shortVersion: string | null | undefined,
  exePath: string | null | undefined,
  deps: Pick<PeVersionRefinerDeps, 'statFn' | 'extractExeFn'> = {}
): Promise<string | null> {
  if (!shortVersion || !exePath || !isShortRegistryVersion(shortVersion)) return null;
  const peVersions = await readExeVersionsCached(exePath, deps);
  if (!peVersions) return null;
  return pickBestPeRefinedVersion(shortVersion, [peVersions.productVersion, peVersions.fileVersion]);
}

/**
 * Praezisiert gekuerzte Registry-DisplayVersions (1-2 Segmente) asynchron und begrenzt parallel
 * ueber die PE-VersionInfo der installierten Haupt-.exe.
 * Bewahrt die originale Registry-Version in `registryDisplayVersion`.
 */
export async function refineRegistryEntriesWithPeVersions<T extends RefineableRegistryEntry>(
  entries: readonly T[],
  {
    concurrency = 6,
    signal = null,
    ...deps
  }: PeVersionRefinerDeps & { concurrency?: number; signal?: AbortSignal | null } = {}
): Promise<Array<T & { registryDisplayVersion?: string }>> {
  if (!Array.isArray(entries) || entries.length === 0) return [];

  const cloned: Array<T & { registryDisplayVersion?: string }> = entries.map((entry) => ({ ...entry }));
  const targetIndices: number[] = [];
  for (let i = 0; i < cloned.length; i++) {
    const entry = cloned[i];
    if (isShortRegistryVersion(entry.displayVersion) && (entry.displayIcon || entry.installLocation)) {
      targetIndices.push(i);
    }
  }

  if (targetIndices.length === 0) return cloned;

  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), targetIndices.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < targetIndices.length) {
      if (signal?.aborted) return;
      const idx = targetIndices[cursor++];
      const entry = cloned[idx];
      const exePaths = await resolveCandidateExesForRegistryEntry(entry, deps);
      if (exePaths.length === 0 || signal?.aborted) continue;
      for (const exePath of exePaths) {
        if (signal?.aborted) break;
        const refined = await refineShortVersionFromExe(entry.displayVersion, exePath, deps);
        if (refined) {
          entry.registryDisplayVersion = entry.displayVersion;
          entry.displayVersion = refined;
          break;
        }
      }
    }
  });

  await Promise.all(workers);
  return cloned;
}
