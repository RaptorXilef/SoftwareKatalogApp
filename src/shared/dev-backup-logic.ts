/**
 * Reine Backup- und Rollback-Logik fuer DEV-Projekte (0 Node-/Electron-Imports, strict TS).
 * Sichert ausschliesslich Projekt-Manifeste und Lockfiles im Projekt-Root - niemals node_modules/ oder vendor/.
 */

export const DEFAULT_MAX_BACKUPS_PER_PROJECT = 15;
export const DEV_BACKUPS_DIRNAME = 'dev-backups';
const DEV_BACKUPS_TEMP_DIRNAME = 'SoftwareKatalog-dev-backups';

export interface ResolveSafeDevBackupRootDirOptions {
  preferredAppDataDir?: string | null;
  fallbackUserDataDir?: string | null;
  tempDir?: string | null;
  projectPath?: string | null;
  platform?: string;
}

type DevBackupRootSource = 'preferred' | 'fallback-userdata' | 'temp-fallback';

export interface SafeDevBackupRootResult {
  backupRootDir: string;
  source: DevBackupRootSource;
  avoidedProjectOverlap: boolean;
}

export type DevBackupReason =
  | 'manual'
  | 'pre-update'
  | 'pre-batch'
  | 'pre-audit-fix'
  | 'pre-sync'
  | 'pre-rollback'
  | 'pre-action';

export interface DevBackupFileEntry {
  name: string;
  size: number;
  sha256: string;
}

export interface DevBackupSnapshot {
  id: string;
  projectId: string;
  projectName: string;
  projectPath: string;
  createdAt: number;
  reason: DevBackupReason;
  manager: string;
  label: string;
  files: DevBackupFileEntry[];
  gitDirtyWarning: boolean;
  gitDirtyCount: number;
}

export interface DevRollbackSyncCommand {
  manager: string;
  primaryArgs: string[];
  fallbackArgs: string[] | null;
  description: string;
  fallbackDescription: string;
}

export interface DevRollbackSyncOptions {
  restoredFiles?: readonly string[];
}

const DEV_BACKUP_MANIFEST_PATTERNS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  node: Object.freeze([
    'package.json',
    'package-lock.json',
    'npm-shrinkwrap.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'bun.lock',
    'bun.lockb',
  ]),
  php: Object.freeze(['composer.json', 'composer.lock']),
  python: Object.freeze(['pyproject.toml', 'requirements.txt', 'uv.lock', 'poetry.lock', 'Pipfile', 'Pipfile.lock']),
  rust: Object.freeze(['Cargo.toml', 'Cargo.lock']),
  dotnet: Object.freeze(['packages.lock.json']),
  cpp: Object.freeze(['vcpkg.json', 'vcpkg-configuration.json']),
});

const KNOWN_BACKUP_FILES_LOWER: ReadonlySet<string> = new Set<string>(
  Object.values(DEV_BACKUP_MANIFEST_PATTERNS)
    .flat()
    .map((f) => f.toLowerCase())
);

const EXCLUDED_DIR_NAMES_LOWER: ReadonlySet<string> = new Set<string>([
  'node_modules',
  'vendor',
  '.git',
  '.venv',
  'venv',
  'target',
  'bin',
  'obj',
  'dist',
  'out',
]);

const VALID_BACKUP_REASONS: ReadonlySet<string> = new Set<string>([
  'manual',
  'pre-update',
  'pre-batch',
  'pre-audit-fix',
  'pre-sync',
  'pre-rollback',
  'pre-action',
]);

/**
 * Prueft, ob ein Dateiname im Projekt-Root ein zu sicherndes Manifest oder Lockfile ist.
 * Pfadtrenner, Traversal-Sequenzen und Verzeichnisse wie `node_modules/` oder `vendor/` werden strikt abgelehnt.
 */
export function isDevBackupCandidateFile(fileName: unknown): boolean {
  const clean = String(fileName || '').trim();
  if (!clean) return false;
  if (clean.includes('/') || clean.includes('\\') || clean.includes('..') || clean.includes('\0')) {
    return false;
  }
  const lower = clean.toLowerCase();
  if (EXCLUDED_DIR_NAMES_LOWER.has(lower)) return false;
  if (KNOWN_BACKUP_FILES_LOWER.has(lower)) return true;
  if (lower.endsWith('.csproj') && lower.length > '.csproj'.length) return true;
  return false;
}

/**
 * Filtert und sortiert die zu sichernden Root-Manifeste & Lockfiles deterministisch (case-insensitive dedupliziert).
 */
export function selectProjectBackupFiles(rootFileNames: readonly string[] = []): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const rawName of Array.isArray(rootFileNames) ? rootFileNames : []) {
    const clean = String(rawName || '').trim();
    if (!isDevBackupCandidateFile(clean)) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    result.push(clean);
  }
  return result.sort((a, b) => a.localeCompare(b));
}

/**
 * Normalisiert den Backup-Grund auf die gueltigen Werte.
 */
export function normalizeDevBackupReason(rawReason: unknown): DevBackupReason {
  const clean = String(rawReason || '')
    .trim()
    .toLowerCase();
  return VALID_BACKUP_REASONS.has(clean) ? (clean as DevBackupReason) : 'manual';
}

/**
 * Normalisiert und validiert gespeicherte Snapshot-Metadaten.
 */
export function normalizeDevBackupSnapshot(raw: unknown): DevBackupSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const id = String(rec.id || '').trim();
  const projectId = String(rec.projectId || '').trim();
  if (!id || !projectId) return null;

  const files: DevBackupFileEntry[] = [];
  if (Array.isArray(rec.files)) {
    for (const entry of rec.files) {
      if (!entry || typeof entry !== 'object') continue;
      const f = entry as Record<string, unknown>;
      const name = String(f.name || '').trim();
      if (!isDevBackupCandidateFile(name)) continue;
      const size = typeof f.size === 'number' && Number.isFinite(f.size) && f.size >= 0 ? Math.trunc(f.size) : 0;
      const sha256 = typeof f.sha256 === 'string' ? f.sha256.trim().toLowerCase() : '';
      files.push({ name, size, sha256 });
    }
  }

  const createdAt =
    typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) && rec.createdAt > 0
      ? Math.trunc(rec.createdAt)
      : 0;
  const gitDirtyCount =
    typeof rec.gitDirtyCount === 'number' && Number.isFinite(rec.gitDirtyCount) && rec.gitDirtyCount >= 0
      ? Math.trunc(rec.gitDirtyCount)
      : 0;

  return {
    id,
    projectId,
    projectName: String(rec.projectName || '').trim(),
    projectPath: String(rec.projectPath || '').trim(),
    createdAt,
    reason: normalizeDevBackupReason(rec.reason),
    manager: String(rec.manager || '')
      .trim()
      .toLowerCase(),
    label: String(rec.label || '').trim(),
    files,
    gitDirtyWarning: Boolean(rec.gitDirtyWarning || gitDirtyCount > 0),
    gitDirtyCount,
  };
}

/**
 * Sortiert Snapshots absteigend nach Erstellungszeitpunkt (neueste zuerst).
 */
export function sortDevBackupSnapshots<T extends Pick<DevBackupSnapshot, 'createdAt' | 'id'>>(
  snapshots: readonly T[] = []
): T[] {
  return [...(Array.isArray(snapshots) ? snapshots : [])].sort((a, b) => {
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
    return String(b.id || '').localeCompare(String(a.id || ''));
  });
}

/**
 * Bestimmt die aeltesten Snapshots, die gemaess Retention-Limit aufgeraeumt werden koennen.
 */
export function selectSnapshotsToPrune<T extends Pick<DevBackupSnapshot, 'createdAt' | 'id'>>(
  snapshots: readonly T[] = [],
  maxRetention: number = DEFAULT_MAX_BACKUPS_PER_PROJECT
): T[] {
  const limit =
    Number.isFinite(maxRetention) && maxRetention > 0 ? Math.trunc(maxRetention) : DEFAULT_MAX_BACKUPS_PER_PROJECT;
  const sorted = sortDevBackupSnapshots(snapshots);
  if (sorted.length <= limit) return [];
  return sorted.slice(limit);
}

/**
 * Erzeugt eine sichere Verzeichnis-ID ohne Pfadtrenner oder Sonderzeichen.
 */
export function sanitizeBackupDirSegment(raw: unknown): string {
  const clean = String(raw || '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^\.+|\.+$/g, '');
  return clean.slice(0, 80);
}

/**
 * Ermittelt aus den wiederhergestellten Dateien die beteiligten Paketmanager fuer den Rollback-Sync.
 */
export function detectRollbackManagersFromFiles(fileNames: readonly string[] = []): string[] {
  const lowerSet = new Set(
    (Array.isArray(fileNames) ? fileNames : []).map((f) =>
      String(f || '')
        .trim()
        .toLowerCase()
    )
  );
  const managers: string[] = [];

  if (lowerSet.has('package.json')) {
    if (lowerSet.has('pnpm-lock.yaml')) managers.push('pnpm');
    else if (lowerSet.has('bun.lock') || lowerSet.has('bun.lockb')) managers.push('bun');
    else if (lowerSet.has('yarn.lock')) managers.push('yarn');
    else managers.push('npm');
  }
  if (lowerSet.has('composer.json')) {
    managers.push('composer');
  }
  if (lowerSet.has('uv.lock')) {
    managers.push('uv');
  } else if (lowerSet.has('pyproject.toml') || lowerSet.has('requirements.txt')) {
    managers.push('pip');
  }
  if (lowerSet.has('cargo.toml')) {
    managers.push('cargo');
  }
  if ([...lowerSet].some((f) => f.endsWith('.csproj'))) {
    managers.push('dotnet');
  }
  if (lowerSet.has('vcpkg.json')) {
    managers.push('vcpkg');
  }

  return managers;
}

/**
 * Bestimmt den deterministischen Lockfile-Sync-Befehl je Paketmanager nach einem Rollback.
 */
export function buildDevRollbackSyncCommand(
  manager: string,
  { restoredFiles = [] }: DevRollbackSyncOptions = {}
): DevRollbackSyncCommand {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();
  const lowerSet = new Set(
    (Array.isArray(restoredFiles) ? restoredFiles : []).map((f) =>
      String(f || '')
        .trim()
        .toLowerCase()
    )
  );

  switch (mgr) {
    case 'npm': {
      const hasLock = lowerSet.has('package-lock.json') || lowerSet.has('npm-shrinkwrap.json');
      if (hasLock) {
        return {
          manager: 'npm',
          primaryArgs: ['ci'],
          fallbackArgs: ['install'],
          description: 'npm ci',
          fallbackDescription: 'npm install',
        };
      }
      return {
        manager: 'npm',
        primaryArgs: ['install'],
        fallbackArgs: null,
        description: 'npm install',
        fallbackDescription: '',
      };
    }
    case 'pnpm':
      return {
        manager: 'pnpm',
        primaryArgs: ['install', '--frozen-lockfile'],
        fallbackArgs: ['install'],
        description: 'pnpm install --frozen-lockfile',
        fallbackDescription: 'pnpm install',
      };
    case 'yarn':
      return {
        manager: 'yarn',
        primaryArgs: ['install', '--frozen-lockfile'],
        fallbackArgs: ['install'],
        description: 'yarn install --frozen-lockfile',
        fallbackDescription: 'yarn install',
      };
    case 'bun':
      return {
        manager: 'bun',
        primaryArgs: ['install', '--frozen-lockfile'],
        fallbackArgs: ['install'],
        description: 'bun install --frozen-lockfile',
        fallbackDescription: 'bun install',
      };
    case 'composer':
      return {
        manager: 'composer',
        primaryArgs: ['install', '--no-interaction'],
        fallbackArgs: null,
        description: 'composer install --no-interaction',
        fallbackDescription: '',
      };
    case 'uv':
      return {
        manager: 'uv',
        primaryArgs: ['sync', '--frozen'],
        fallbackArgs: ['sync'],
        description: 'uv sync --frozen',
        fallbackDescription: 'uv sync',
      };
    case 'pip': {
      if (lowerSet.has('requirements.txt')) {
        return {
          manager: 'pip',
          primaryArgs: ['install', '-r', 'requirements.txt'],
          fallbackArgs: null,
          description: 'pip install -r requirements.txt',
          fallbackDescription: '',
        };
      }
      return {
        manager: 'pip',
        primaryArgs: ['install', '.'],
        fallbackArgs: null,
        description: 'pip install .',
        fallbackDescription: '',
      };
    }
    case 'cargo':
      return {
        manager: 'cargo',
        primaryArgs: ['fetch', '--locked'],
        fallbackArgs: ['fetch'],
        description: 'cargo fetch --locked',
        fallbackDescription: 'cargo fetch',
      };
    case 'dotnet':
      return {
        manager: 'dotnet',
        primaryArgs: ['restore'],
        fallbackArgs: null,
        description: 'dotnet restore',
        fallbackDescription: '',
      };
    case 'vcpkg':
      return {
        manager: 'vcpkg',
        primaryArgs: ['install'],
        fallbackArgs: null,
        description: 'vcpkg install',
        fallbackDescription: '',
      };
    default:
      return {
        manager: mgr,
        primaryArgs: ['install'],
        fallbackArgs: null,
        description: `${mgr} install`,
        fallbackDescription: '',
      };
  }
}

function getDefaultPlatform(): string {
  const proc = (globalThis as { process?: { platform?: string } }).process;
  return typeof proc?.platform === 'string' ? proc.platform : 'win32';
}

function isWindowsStylePath(rawPath: string, platform: string): boolean {
  return platform === 'win32' || rawPath.includes('\\') || /^[A-Za-z]:/.test(rawPath) || rawPath.startsWith('\\\\');
}

function normalizeResolvedPath(rawPath: unknown, platform: string): string {
  const value = String(rawPath || '')
    .replace(/[\r\n\0]/g, '')
    .trim();
  if (!value) return '';

  const isWin = isWindowsStylePath(value, platform);
  const sep = isWin ? '\\' : '/';
  const unified = isWin ? value.replace(/\//g, '\\') : value.replace(/\/+/g, '/');

  let root = '';
  let rest = unified;

  if (isWin) {
    if (unified.startsWith('\\\\')) {
      const uncMatch = /^\\\\([^\\]+)\\([^\\]+)(?:\\(.*))?$/.exec(unified);
      if (uncMatch) {
        root = `\\\\${uncMatch[1]}\\${uncMatch[2]}\\`;
        rest = uncMatch[3] || '';
      } else {
        root = '\\\\';
        rest = unified.replace(/^\\+/, '');
      }
    } else if (/^[A-Za-z]:/.test(unified)) {
      const drive = `${unified[0].toUpperCase()}:`;
      if (unified[2] === '\\') {
        root = `${drive}\\`;
        rest = unified.slice(3);
      } else {
        root = drive;
        rest = unified.slice(2);
      }
    } else if (unified.startsWith('\\')) {
      root = '\\';
      rest = unified.replace(/^\\+/, '');
    }
  } else if (unified.startsWith('/')) {
    root = '/';
    rest = unified.replace(/^\/+/, '');
  }

  const isAbsolute = root.endsWith(sep);
  const stack: string[] = [];
  for (const part of rest.split(sep)) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!isAbsolute) {
        stack.push('..');
      }
    } else {
      stack.push(part);
    }
  }

  const joined = stack.join(sep);
  if (!root && !joined) return '';
  if (!joined) return root;
  return `${root}${joined}`;
}

function joinPathSegment(baseDir: string, segment: string, platform: string): string {
  const normBase = normalizeResolvedPath(baseDir, platform);
  if (!normBase) return '';
  const isWin = isWindowsStylePath(normBase, platform);
  const sep = isWin ? '\\' : '/';
  const trimmedBase = normBase.endsWith(sep) ? normBase : `${normBase}${sep}`;
  return normalizeResolvedPath(`${trimmedBase}${segment}`, platform);
}

/**
 * Prueft plattformgerecht (unter Windows case-insensitiv), ob `candidatePath`
 * gleich `parentDir` ist oder innerhalb von `parentDir` liegt.
 */
export function isPathInsideDirectory(
  candidatePath: string | null | undefined,
  parentDir: string | null | undefined,
  platform: string = getDefaultPlatform()
): boolean {
  const normCandidate = normalizeResolvedPath(candidatePath, platform);
  const normParent = normalizeResolvedPath(parentDir, platform);
  if (!normCandidate || !normParent) return false;

  const isWin = isWindowsStylePath(normCandidate, platform) || isWindowsStylePath(normParent, platform);
  const sep = isWin ? '\\' : '/';
  const cmpCandidate = isWin ? normCandidate.toLowerCase() : normCandidate;
  const cmpParent = isWin ? normParent.toLowerCase() : normParent;

  if (cmpCandidate === cmpParent) return true;
  const parentPrefix = cmpParent.endsWith(sep) ? cmpParent : `${cmpParent}${sep}`;
  return cmpCandidate.startsWith(parentPrefix);
}

function doesBackupRootOverlapProject(candidateBackupRoot: string, projectPath: string, platform: string): boolean {
  if (!projectPath) return false;
  return (
    isPathInsideDirectory(candidateBackupRoot, projectPath, platform) ||
    isPathInsideDirectory(projectPath, candidateBackupRoot, platform)
  );
}

/**
 * Ermittelt ein garantiert sicheres App-Backup-Wurzelverzeichnis fuer DEV-Projekte.
 *
 * Harte Invariante: Das zurueckgegebene Verzeichnis darf NIEMALS innerhalb von `projectPath`
 * liegen (und umgekehrt darf `projectPath` nicht darin liegen).
 */
export function resolveSafeDevBackupRootDir({
  preferredAppDataDir = '',
  fallbackUserDataDir = '',
  tempDir = '',
  projectPath = '',
  platform = getDefaultPlatform(),
}: ResolveSafeDevBackupRootDirOptions = {}): SafeDevBackupRootResult {
  const normProject = normalizeResolvedPath(projectPath, platform);
  let avoidedProjectOverlap = false;

  const tryBase = (
    baseDir: string | null | undefined,
    segment: string,
    source: DevBackupRootSource
  ): SafeDevBackupRootResult | null => {
    const candidate = joinPathSegment(String(baseDir || ''), segment, platform);
    if (!candidate) return null;
    if (doesBackupRootOverlapProject(candidate, normProject, platform)) {
      avoidedProjectOverlap = true;
      return null;
    }
    return {
      backupRootDir: candidate,
      source,
      avoidedProjectOverlap,
    };
  };

  const preferred = tryBase(preferredAppDataDir, DEV_BACKUPS_DIRNAME, 'preferred');
  if (preferred) return preferred;

  const fallback = tryBase(fallbackUserDataDir, DEV_BACKUPS_DIRNAME, 'fallback-userdata');
  if (fallback) return fallback;

  const tempFallback = tryBase(tempDir, DEV_BACKUPS_TEMP_DIRNAME, 'temp-fallback');
  if (tempFallback) return tempFallback;

  throw new Error('Kein sicheres DEV-Backup-Verzeichnis ausserhalb des Projektordners verfuegbar.');
}
