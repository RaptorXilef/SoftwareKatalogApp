import fs from 'node:fs';
import path from 'node:path';
import { formatFolderNameAsDisplayName } from '../shared/meta-enrichment-logic.ts';

export type ArchiveCollisionMode = 'create' | 'link' | 'overwrite';

export type ExistingMetaInfo = {
  name: string;
  packageManager: string;
  packageId: string;
  wingetId: string;
  keepAllVersions: boolean;
};

export interface ExistingMetaSummary extends ExistingMetaInfo {
  raw: Record<string, unknown>;
}

export type ArchiveCollisionCheckResult =
  | {
      valid: false;
      error: string;
      hasMetadata?: false;
    }
  | {
      valid: true;
      targetDir: string;
      dirExists: boolean;
      hasMetadata: boolean;
      existingMeta: ExistingMetaInfo | null;
      error?: undefined;
    };

export interface BuildLinkedMetaParams {
  collisionMode?: ArchiveCollisionMode | string;
  existingSummary?: ExistingMetaSummary | null;
  packageManager?: string;
  packageId?: string;
  softwareName?: string;
  fetchedPkg?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  keepAllVersions?: boolean;
  resolvedTargetDir?: string;
}

export interface WriteLinkedMetaParams {
  archiveRootDir?: string;
  archiveRootDirs?: readonly string[] | null;
  targetDir?: string;
  saveMode?: string;
  collisionMode?: ArchiveCollisionMode | string;
  packageManager?: string;
  packageId?: string;
  softwareName?: string;
  fetchedPkg?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  keepAllVersions?: boolean;
}

export type WriteLinkedMetaResult =
  | {
      success: true;
      mode: ArchiveCollisionMode;
      targetDir: string;
      metaFile: string;
      meta: Record<string, unknown>;
    }
  | {
      success: false;
      needsTargetDir?: boolean;
      skipped?: boolean;
      collision?: boolean;
      targetDir?: string;
      existingMeta?: ExistingMetaInfo | null;
      error?: string;
    };

function normalizeCollisionMode(mode: string | undefined): ArchiveCollisionMode {
  return mode === 'link' || mode === 'overwrite' ? mode : 'create';
}

/**
 * Erzeugt aus einer Paket-ID (z. B. "VideoLAN.VLC") einen sicheren Ordnernamen fuer Modus `auto-id`.
 */
export function buildAutoIdFolderName(packageId: string): string {
  const cleaned = String(packageId || '')
    .trim()
    .replace(/\.\.+/g, '.')
    .replace(/[<>:"/\\|?*]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/^[._]+|[._]+$/g, '');
  return cleaned || 'Package';
}

function isPathInsideDir(targetPath: string, baseDir: string): boolean {
  if (!targetPath || !baseDir) return false;
  const ensureSlash = (p: string): string => (p.endsWith(path.sep) ? p : p + path.sep);
  let resolvedTarget = ensureSlash(path.resolve(targetPath));
  let resolvedBase = ensureSlash(path.resolve(baseDir));
  if (process.platform === 'win32') {
    resolvedTarget = resolvedTarget.toLowerCase();
    resolvedBase = resolvedBase.toLowerCase();
  }
  return resolvedTarget.startsWith(resolvedBase);
}

export function readExistingMetaSummary(metaFilePath: string): ExistingMetaSummary | null {
  if (!fs.existsSync(metaFilePath)) return null;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(metaFilePath, 'utf-8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const raw = parsed as Record<string, unknown>;
    const wingetId = typeof raw.wingetId === 'string' ? raw.wingetId : '';
    const packageManager =
      typeof raw.packageManager === 'string' && raw.packageManager ? raw.packageManager : wingetId ? 'winget' : '';
    const packageId = typeof raw.packageId === 'string' && raw.packageId ? raw.packageId : wingetId;
    return {
      name: typeof raw.name === 'string' ? raw.name : '',
      packageManager,
      packageId,
      wingetId,
      keepAllVersions: Boolean(raw.keepAllVersions),
      raw,
    };
  } catch {
    return null;
  }
}

/**
 * Prueft vor dem Schreiben, ob der Zielordner im Archiv liegt und ob bereits `_metadata/` existiert.
 */
export function inspectArchiveTargetCollision(
  targetDir: string,
  archiveRootDirs: string | readonly string[]
): ArchiveCollisionCheckResult {
  if (!targetDir) {
    return { valid: false, error: 'Kein Zielordner angegeben.' };
  }

  const rootList = (Array.isArray(archiveRootDirs) ? archiveRootDirs : [archiveRootDirs]).filter(
    (r): r is string => typeof r === 'string' && r.trim().length > 0
  );
  if (rootList.length === 0) {
    return { valid: false, error: 'Kein Archiv-Verzeichnis konfiguriert.' };
  }

  const resolvedDir = path.resolve(targetDir);
  const matchingRoot = rootList.find((rootDir) => isPathInsideDir(resolvedDir, rootDir));
  if (!matchingRoot) {
    return {
      valid: false,
      error: 'Sicherheitsverletzung: Zielordner liegt außerhalb der konfigurierten Archiv-Verzeichnisse.',
    };
  }

  const resolvedRoot = path.resolve(matchingRoot);
  const isSameAsRoot =
    process.platform === 'win32'
      ? resolvedDir.toLowerCase() === resolvedRoot.toLowerCase()
      : resolvedDir === resolvedRoot;
  if (isSameAsRoot) {
    return {
      valid: false,
      error: 'Bitte einen Unterordner innerhalb eines Archivs wählen (nicht das Archiv-Stammverzeichnis selbst).',
    };
  }

  const dirExists = fs.existsSync(resolvedDir);
  const metaDir = path.join(resolvedDir, '_metadata');
  const metaFile = path.join(metaDir, 'meta.json');
  const metaDirExists = fs.existsSync(metaDir);
  const metaFileExists = fs.existsSync(metaFile);
  const existing = readExistingMetaSummary(metaFile);

  return {
    valid: true,
    targetDir: resolvedDir,
    dirExists,
    hasMetadata: metaDirExists || metaFileExists,
    existingMeta: existing
      ? {
          name: existing.name,
          packageManager: existing.packageManager,
          packageId: existing.packageId,
          wingetId: existing.wingetId,
          keepAllVersions: existing.keepAllVersions,
        }
      : null,
  };
}

export function resolveAutoIdTargetDir(archiveRootDir: string, packageId: string): string {
  return path.join(path.resolve(archiveRootDir), buildAutoIdFolderName(packageId));
}

function buildLinksObject(pkgMeta: Record<string, unknown> | null | undefined): Record<string, string> {
  if (pkgMeta?.links && !Array.isArray(pkgMeta.links) && typeof pkgMeta.links === 'object') {
    const copy: Record<string, string> = {};
    for (const [k, v] of Object.entries(pkgMeta.links as Record<string, unknown>)) {
      if (typeof v === 'string') copy[k] = v;
    }
    return copy;
  }
  const links: Record<string, string> = {};
  if (typeof pkgMeta?.homepage === 'string' && pkgMeta.homepage) links.Homepage = pkgMeta.homepage;
  if (
    typeof pkgMeta?.repositoryUrl === 'string' &&
    pkgMeta.repositoryUrl &&
    pkgMeta.repositoryUrl !== pkgMeta.homepage
  ) {
    links.Repository = pkgMeta.repositoryUrl;
  }
  if (typeof pkgMeta?.releaseNotesUrl === 'string' && pkgMeta.releaseNotesUrl) {
    links.Changelog = pkgMeta.releaseNotesUrl;
  }
  return links;
}

export function buildLinkedMetaObject({
  collisionMode = 'create',
  existingSummary = null,
  packageManager = '',
  packageId = '',
  softwareName = '',
  fetchedPkg = null,
  metadata = null,
  keepAllVersions = false,
  resolvedTargetDir = '',
}: BuildLinkedMetaParams = {}): Record<string, unknown> {
  const cleanPid = String(packageId || '').trim();
  const cleanPm = cleanPid
    ? String(packageManager || 'winget')
        .trim()
        .toLowerCase()
    : '';
  const normalizedMode = normalizeCollisionMode(collisionMode);

  // Anzeigename != Ordnername: In meta.json steht zwingend der echte Softwarename
  const cleanedFolderName =
    formatFolderNameAsDisplayName(path.basename(resolvedTargetDir)) || path.basename(resolvedTargetDir);
  const realDisplayName = String(
    softwareName ||
      (typeof fetchedPkg?.name === 'string' ? fetchedPkg.name : '') ||
      existingSummary?.name ||
      cleanPid ||
      cleanedFolderName
  ).trim();

  if (normalizedMode === 'link' && existingSummary?.raw) {
    const nextMeta: Record<string, unknown> = {
      ...existingSummary.raw,
      name:
        typeof existingSummary.raw.name === 'string' && existingSummary.raw.name
          ? existingSummary.raw.name
          : realDisplayName,
    };
    if (cleanPm && cleanPid) {
      nextMeta.packageManager = cleanPm;
      nextMeta.packageId = cleanPid;
      if (cleanPm === 'winget') {
        nextMeta.wingetId = cleanPid;
      }
      if (!nextMeta.webSourceType || nextMeta.webSourceType === 'none') {
        nextMeta.webSourceType = cleanPm === 'winget' ? 'winget' : 'provider';
      }
    }
    if (typeof fetchedPkg?.version === 'string' && fetchedPkg.version && !nextMeta.webVersion) {
      nextMeta.webVersion = fetchedPkg.version;
    }
    if (nextMeta.keepAllVersions === undefined) {
      nextMeta.keepAllVersions = Boolean(keepAllVersions);
    }
    return nextMeta;
  }

  return {
    name: realDisplayName,
    softwareType: 'default',
    category: '',
    hiddenCategory: '',
    tags: Array.isArray(fetchedPkg?.tags) ? fetchedPkg.tags.slice(0, 12) : [],
    formats: [],
    os: ['Windows 10', 'Windows 11'],
    description:
      (typeof fetchedPkg?.description === 'string' ? fetchedPkg.description : '') ||
      (typeof fetchedPkg?.shortDescription === 'string' ? fetchedPkg.shortDescription : ''),
    searchNames: Array.isArray(metadata?.searchNames) ? metadata.searchNames : [],
    installPaths: Array.isArray(metadata?.installPaths) ? metadata.installPaths : [],
    autoPaths: [],
    packageManager: cleanPm,
    packageId: cleanPid,
    wingetId: cleanPm === 'winget' ? cleanPid : '',
    keepAllVersions: Boolean(keepAllVersions),
    installMode: 'interactive',
    silentArgs: '',
    innoInfFile: '',
    webSourceType: cleanPm && cleanPid ? (cleanPm === 'winget' ? 'winget' : 'provider') : 'none',
    webVersion: typeof fetchedPkg?.version === 'string' ? fetchedPkg.version : '',
    links: buildLinksObject(fetchedPkg),
  };
}

export function writeLinkedMetaToTarget({
  archiveRootDir = '',
  archiveRootDirs = null,
  targetDir = '',
  saveMode = 'ask',
  collisionMode = 'create',
  packageManager = '',
  packageId = '',
  softwareName = '',
  fetchedPkg = null,
  metadata = null,
  keepAllVersions = false,
}: WriteLinkedMetaParams = {}): WriteLinkedMetaResult {
  const cleanPid = String(packageId || '').trim();
  const effectiveSaveMode = saveMode || 'ask';

  if (!cleanPid && !targetDir) {
    return {
      success: false,
      needsTargetDir: true,
      error: 'Bitte einen Zielordner im Archiv auswählen.',
    };
  }

  if (effectiveSaveMode === 'none' && !targetDir) {
    return {
      success: false,
      skipped: true,
      error: 'Archiv-Speicherung ist in den Einstellungen deaktiviert (Modus: none).',
    };
  }

  let resolvedTargetDir = '';
  if (targetDir) {
    resolvedTargetDir = path.resolve(targetDir);
  } else if (effectiveSaveMode === 'auto-id') {
    resolvedTargetDir = resolveAutoIdTargetDir(archiveRootDir, cleanPid);
  } else {
    return {
      success: false,
      needsTargetDir: true,
      error: 'Bitte einen Zielordner im Archiv auswählen.',
    };
  }

  const allowedRoots = Array.isArray(archiveRootDirs) && archiveRootDirs.length > 0 ? archiveRootDirs : archiveRootDir;
  const collision = inspectArchiveTargetCollision(resolvedTargetDir, allowedRoots);
  if (!collision.valid) {
    return { success: false, error: collision.error };
  }

  const normalizedMode = normalizeCollisionMode(collisionMode);
  if (collision.hasMetadata && normalizedMode === 'create') {
    return {
      success: false,
      collision: true,
      targetDir: resolvedTargetDir,
      existingMeta: collision.existingMeta,
    };
  }

  const metaDir = path.join(resolvedTargetDir, '_metadata');
  const metaFile = path.join(metaDir, 'meta.json');
  if (!fs.existsSync(metaDir)) {
    fs.mkdirSync(metaDir, { recursive: true });
  }

  const existingSummary = readExistingMetaSummary(metaFile);
  const nextMeta = buildLinkedMetaObject({
    collisionMode: normalizedMode,
    existingSummary,
    packageManager,
    packageId: cleanPid,
    softwareName,
    fetchedPkg,
    metadata,
    keepAllVersions,
    resolvedTargetDir,
  });

  fs.writeFileSync(metaFile, JSON.stringify(nextMeta, null, 2), 'utf-8');

  return {
    success: true,
    mode: normalizedMode,
    targetDir: resolvedTargetDir,
    metaFile,
    meta: nextMeta,
  };
}
