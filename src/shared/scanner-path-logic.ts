interface ScannerPathApi {
  resolve: (...pathSegments: string[]) => string;
  basename: (targetPath: string) => string;
  dirname: (targetPath: string) => string;
  join?: (...pathSegments: string[]) => string;
}

export type ScannerEnv = Record<string, string | undefined>;

export interface ResolveScannerAppDirOptions {
  pathApi?: ScannerPathApi;
}

export interface ResolveDefaultScannerScriptPathParams {
  isPackaged?: boolean;
  resourcesPath?: string;
  appFolder?: string;
  pathApi?: Pick<ScannerPathApi, 'resolve' | 'join'>;
}

function getRuntimeCwd(): string {
  if (typeof process !== 'undefined' && typeof process.cwd === 'function') {
    return process.cwd();
  }
  return '/';
}

function isWindowsPath(targetPath: string): boolean {
  return /^[a-zA-Z]:/.test(targetPath) || targetPath.startsWith('\\\\') || targetPath.includes('\\');
}

function normalizeSegments(rawSegments: string[]): string[] {
  const resolved: string[] = [];
  for (const segment of rawSegments) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (resolved.length > 0) {
        resolved.pop();
      }
    } else {
      resolved.push(segment);
    }
  }
  return resolved;
}

function splitWindowsRoot(winPath: string): { root: string; rest: string } | null {
  const uncMatch = winPath.match(/^(\\\\[^\\]+\\[^\\]+)(?:\\(.*))?$/);
  if (uncMatch?.[1]) {
    return { root: `${uncMatch[1]}\\`, rest: uncMatch[2] ?? '' };
  }
  const driveMatch = winPath.match(/^([a-zA-Z]:)\\(.*)$/);
  if (driveMatch?.[1]) {
    return { root: `${driveMatch[1]}\\`, rest: driveMatch[2] ?? '' };
  }
  return null;
}

function resolveWindowsPath(pathSegments: string[], cwd: string): string {
  const winCwd = cwd.replace(/\//g, '\\');
  let combined = '';
  let root = '';

  for (let i = pathSegments.length - 1; i >= 0; i--) {
    const raw = pathSegments[i];
    if (!raw) continue;
    const seg = raw.replace(/\//g, '\\');
    combined = combined ? `${seg}\\${combined}` : seg;

    const split = splitWindowsRoot(combined);
    if (split) {
      root = split.root;
      combined = split.rest;
      break;
    }

    if (seg.startsWith('\\')) {
      const cwdSplit = splitWindowsRoot(winCwd);
      root = cwdSplit ? cwdSplit.root : '\\';
      combined = combined.replace(/^\\+/, '');
      break;
    }

    const driveRel = combined.match(/^([a-zA-Z]:)(.*)$/);
    if (driveRel?.[1]) {
      const drive = driveRel[1];
      const rest = driveRel[2] ?? '';
      const cwdSplit = splitWindowsRoot(winCwd);
      if (cwdSplit?.root.toLowerCase().startsWith(drive.toLowerCase())) {
        root = cwdSplit.root;
        combined = rest ? `${cwdSplit.rest}\\${rest}` : cwdSplit.rest;
      } else {
        root = `${drive}\\`;
        combined = rest;
      }
      break;
    }
  }

  if (!root) {
    const cwdSplit = splitWindowsRoot(winCwd);
    if (cwdSplit) {
      root = cwdSplit.root;
      combined = combined ? `${cwdSplit.rest}\\${combined}` : cwdSplit.rest;
    } else {
      root = '\\';
    }
  }

  const parts = normalizeSegments(combined.split('\\'));
  return parts.length > 0 ? `${root}${parts.join('\\')}` : root;
}

function resolvePosixPath(pathSegments: string[], cwd: string): string {
  let combined = '';
  let isAbsolute = false;

  for (let i = pathSegments.length - 1; i >= 0; i--) {
    const seg = pathSegments[i];
    if (!seg) continue;
    combined = combined ? `${seg}/${combined}` : seg;
    if (seg.startsWith('/')) {
      isAbsolute = true;
      break;
    }
  }

  if (!isAbsolute) {
    combined = combined ? `${cwd}/${combined}` : cwd;
  }

  const parts = normalizeSegments(combined.split('/'));
  return `/${parts.join('/')}`;
}

function resolvePath(...pathSegments: string[]): string {
  const cwd = getRuntimeCwd();
  const isWinRuntime = /^[a-zA-Z]:/.test(cwd) || cwd.startsWith('\\\\');
  const hasWinSegment = pathSegments.some((seg) => isWindowsPath(seg));
  if (isWinRuntime || hasWinSegment) {
    return resolveWindowsPath(pathSegments, cwd);
  }
  return resolvePosixPath(pathSegments, cwd);
}

function dirnamePath(targetPath: string): string {
  if (!targetPath) return '.';
  if (isWindowsPath(targetPath)) {
    const win = targetPath.replace(/\//g, '\\');
    const uncMatch = win.match(/^(\\\\[^\\]+\\[^\\]+)(?:\\(.*))?$/);
    if (uncMatch?.[1]) {
      const root = `${uncMatch[1]}\\`;
      const rest = (uncMatch[2] ?? '').replace(/\\+$/, '');
      if (!rest) return root;
      const lastSlash = rest.lastIndexOf('\\');
      return lastSlash === -1 ? root : `${root}${rest.slice(0, lastSlash)}`;
    }
    const driveMatch = win.match(/^([a-zA-Z]:)(\\?)(.*)$/);
    if (driveMatch?.[1]) {
      const drive = driveMatch[1];
      const hasSlash = Boolean(driveMatch[2]);
      const rest = (driveMatch[3] ?? '').replace(/\\+$/, '');
      if (!rest) return hasSlash ? `${drive}\\` : drive;
      const lastSlash = rest.lastIndexOf('\\');
      if (lastSlash === -1) return hasSlash ? `${drive}\\` : drive;
      return `${drive}${hasSlash ? '\\' : ''}${rest.slice(0, lastSlash)}`;
    }
    const trimmed = win.replace(/\\+$/, '');
    if (!trimmed) return '\\';
    const lastSlash = trimmed.lastIndexOf('\\');
    if (lastSlash === -1) return '.';
    if (lastSlash === 0) return '\\';
    return trimmed.slice(0, lastSlash);
  }

  const trimmed = targetPath.replace(/\/+$/, '');
  if (!trimmed) return '/';
  const lastSlash = trimmed.lastIndexOf('/');
  if (lastSlash === -1) return '.';
  if (lastSlash === 0) return '/';
  return trimmed.slice(0, lastSlash);
}

function basenamePath(targetPath: string): string {
  if (!targetPath) return '';
  if (isWindowsPath(targetPath)) {
    const win = targetPath.replace(/\//g, '\\');
    const withoutRoot = win.replace(/^\\\\[^\\]+\\[^\\]+\\?/, '').replace(/^[a-zA-Z]:/, '');
    const trimmed = withoutRoot.replace(/\\+$/, '');
    if (!trimmed) return '';
    const lastSlash = trimmed.lastIndexOf('\\');
    return lastSlash === -1 ? trimmed : trimmed.slice(lastSlash + 1);
  }

  const trimmed = targetPath.replace(/\/+$/, '');
  if (!trimmed) return '';
  const lastSlash = trimmed.lastIndexOf('/');
  return lastSlash === -1 ? trimmed : trimmed.slice(lastSlash + 1);
}

const DEFAULT_PATH_API: ScannerPathApi = {
  resolve: resolvePath,
  basename: basenamePath,
  dirname: dirnamePath,
};

/**
 * Loest das App-Stammverzeichnis fuer den Archiv-Scanner auf (Dev, Build-Output, Packaged resources/ oder Fallback).
 */
export function resolveScannerAppDir(
  scriptDir: string | null | undefined,
  env: ScannerEnv | null | undefined = {},
  { pathApi = DEFAULT_PATH_API }: ResolveScannerAppDirOptions = {}
): string {
  const skAppDir = typeof env?.SK_APP_DIR === 'string' ? env.SK_APP_DIR.trim() : '';
  if (skAppDir) {
    return pathApi.resolve(skAppDir);
  }

  const portableDir = typeof env?.PORTABLE_EXECUTABLE_DIR === 'string' ? env.PORTABLE_EXECUTABLE_DIR.trim() : '';
  if (portableDir) {
    return pathApi.resolve(portableDir);
  }

  const normalizedDir = pathApi.resolve(String(scriptDir || '.'));
  const dirName = pathApi.basename(normalizedDir).toLowerCase();
  const parentDir = pathApi.dirname(normalizedDir);
  const parentName = pathApi.basename(parentDir).toLowerCase();

  if (dirName === 'resources') {
    return parentDir;
  }
  if (dirName === 'scanner' && (parentName === 'src' || parentName === 'out' || parentName === 'resources')) {
    return pathApi.dirname(parentDir);
  }
  return normalizedDir;
}

/**
 * Loest den Standard-Pfad zum Archiv-Scanner-Skript fuer Dev-Modus (`src/scanner/scanner.ts`)
 * und gepackten Build (`resources/scanner.mjs`) auf.
 */
export function resolveDefaultScannerScriptPath({
  isPackaged = false,
  resourcesPath = '',
  appFolder = '',
  pathApi = DEFAULT_PATH_API,
}: ResolveDefaultScannerScriptPathParams = {}): string {
  const joinFn = typeof pathApi.join === 'function' ? pathApi.join : pathApi.resolve;
  if (isPackaged) {
    return joinFn(resourcesPath, 'scanner.mjs');
  }
  return joinFn(appFolder, 'src', 'scanner', 'scanner.ts');
}
