import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, net } from 'electron';
import { buildPersistentIconIndexKeys, createIconCacheIndex, type IconCacheIndex } from '../shared/icon-cache-store.ts';
import {
  buildIconCacheKey,
  deriveGitHubAvatarUrl,
  expandWindowsEnvVars,
  extractCandidateHomepageUrls,
  isGenericIconSource,
  isIgnoredExecutableName,
  parseAppxManifestMetadata,
  parseDisplayIcon,
  parseFaviconLinksFromHtml,
  scoreExecutableCandidate,
  selectBestAppxLogoFile,
} from '../shared/icon-logic.ts';
import { matchAppxEntryForPackage } from '../shared/installed-merger.ts';
import type { ExtractCachedAppIconPayload } from '../shared/ipc-contract.ts';
import { normalizePythonPackageName } from '../shared/python-parser.ts';
import { clearArchiveIconCache, getArchiveIconCacheStats, invalidateArchiveIcon } from './archive-icon-cache.ts';
import { getIconCacheDir } from './config.ts';
import { getProvider, initDefaultProviders, type ProviderShowPackage } from './providers/registry.ts';
import { getWingetCache } from './providers/winget-provider.ts';
import { scanSingleFolder } from './scanner-bridge.ts';
import { runPowerShell } from './windows-process-runner.ts';

export interface AppxInventoryEntry {
  name: string;
  packageFamilyName: string;
  displayName: string;
  publisherDisplayName: string;
  version: string;
  installLocation: string;
  logoCandidates: string[];
}

interface StartMenuShortcutEntry {
  name: string;
  target: string;
  iconLocation: string;
}

interface IconCandidate {
  sourcePath: string;
  iconIndex: number | null;
}

type CachedIconHit = {
  success: true;
  iconPath: string;
  fromCache: boolean;
};

export interface ExtractCachedAppIconResult {
  success: boolean;
  iconPath?: string;
  fromCache?: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface ExtractExeIconResult {
  success: boolean;
  error?: string;
  [key: string]: unknown;
}

const GENERIC_SCAN_DIRS = new Set([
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

const SKIP_SUBDIRS = new Set([
  'node_modules',
  '.git',
  'locales',
  'locale',
  'cache',
  'temp',
  'tmp',
  'logs',
  '__pycache__',
]);

const CACHE_IMAGE_EXTS = ['.png', '.ico', '.svg', '.webp', '.jpg', '.jpeg', '.gif', '.avif'];
const ICON_FETCH_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Accept: 'image/avif,image/webp,image/png,image/svg+xml,image/x-icon,image/*;q=0.8,*/*;q=0.5',
};

let appxInventoryCache: AppxInventoryEntry[] | null = null;
let appxInventoryPromise: Promise<AppxInventoryEntry[]> | null = null;
let startMenuShortcutsCache: StartMenuShortcutEntry[] | null = null;
let startMenuShortcutsPromise: Promise<StartMenuShortcutEntry[]> | null = null;
const failedIconKeys = new Set<string>();
let iconCacheIndexInstance: IconCacheIndex | null = null;
let iconCacheIndexDir = '';
let atomicWriteSeq = 0;

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

export function buildShowCacheKey(packageManager?: string | null, packageId?: string | null): string {
  const cleanPm = String(packageManager || 'winget')
    .trim()
    .toLowerCase();
  const cleanPidLower = String(packageId || '')
    .trim()
    .toLowerCase();
  if (!cleanPidLower) return '';
  if (['npm', 'bun', 'pnpm'].includes(cleanPm)) {
    return `npm-registry:show:${cleanPidLower}`;
  }
  if (['pip', 'uv'].includes(cleanPm)) {
    return `pypi:show:${normalizePythonPackageName(cleanPidLower)}`;
  }
  if (['pwsh7', 'pwsh5'].includes(cleanPm)) {
    return `psgallery:show:${cleanPidLower}`;
  }
  if (cleanPm === 'vcpkg') {
    return `vcpkg:show:${cleanPidLower.split(':')[0]}`;
  }
  return `${cleanPm}:show:${cleanPidLower}`;
}

function getIconCacheIndex(): IconCacheIndex {
  const cacheDir = getIconCacheDir();
  if (!iconCacheIndexInstance || iconCacheIndexDir !== cacheDir) {
    iconCacheIndexDir = cacheDir;
    iconCacheIndexInstance = createIconCacheIndex({
      cacheDir,
      isOnline: () => (typeof net?.isOnline === 'function' ? net.isOnline() : true),
    });
  }
  return iconCacheIndexInstance;
}

export function lookupCachedIconPath(params: {
  id?: string;
  packageManager?: string | null;
  packageId?: string | null;
  homepage?: string;
}): string {
  const iconIndex = getIconCacheIndex();
  const keys = buildPersistentIconIndexKeys({
    id: params.id || '',
    packageManager: params.packageManager || '',
    packageId: params.packageId || '',
    homepage: params.homepage || '',
  });
  const primaryKeys = keys.filter((k) => !k.startsWith('url:'));
  const cachedHit = iconIndex.lookup(primaryKeys.length > 0 ? primaryKeys : keys);
  if ((cachedHit.status === 'hit' || cachedHit.status === 'stale') && cachedHit.filePath) {
    return cachedHit.filePath;
  }
  return '';
}

export function getIconCacheStats() {
  const base = getIconCacheIndex().getStats();
  const archive = getArchiveIconCacheStats();
  return {
    ...base,
    entryCount: base.entryCount + archive.entryCount,
    hitCount: base.hitCount + archive.entryCount,
    fileCount: base.fileCount + archive.fileCount,
    totalBytes: base.totalBytes + archive.totalBytes,
  };
}

export function clearIconCache(): { success: true; removedFiles: number; [key: string]: unknown } {
  failedIconKeys.clear();
  const base = getIconCacheIndex().clear();
  const archive = clearArchiveIconCache();
  return {
    success: true,
    removedFiles: (base.removedFiles || 0) + (archive.removedFiles || 0),
  };
}

/**
 * Gibt fluechtige In-Memory-Caches im Main-Prozess frei (z. B. beim Tray-Hibernate oder vor neuem PC-Scan),
 * damit der RAM-Bedarf im Dauerbetrieb dauerhaft niedrig bleibt.
 */
export function releaseIdleMemoryCaches(): void {
  startMenuShortcutsCache = null;
  appxInventoryCache = null;
  if (failedIconKeys.size > 0) {
    failedIconKeys.clear();
  }
}

/**
 * Liest installierte AppX-/MS-Store-Apps inkl. StartApps-Anzeigenamen und `AppxManifest.xml`-Metadaten.
 */
export async function getInstalledAppxInventory(signal: AbortSignal | null = null): Promise<AppxInventoryEntry[]> {
  if (appxInventoryCache) return appxInventoryCache;
  if (appxInventoryPromise) return appxInventoryPromise;

  appxInventoryPromise = (async () => {
    const psScript = `
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      $ErrorActionPreference = 'SilentlyContinue'
      $startMap = @{}
      foreach ($sa in (Get-StartApps)) {
        if ($sa.AppID -and $sa.Name) {
          $fam = ($sa.AppID -split '!')[0]
          if ($fam -and -not $startMap.ContainsKey($fam)) {
            $startMap[$fam] = [string]$sa.Name
          }
        }
      }
      $items = Get-AppxPackage | Where-Object { -not $_.IsFramework -and -not $_.IsResourcePackage -and $_.InstallLocation } | ForEach-Object {
        $fam = [string]$_.PackageFamilyName
        [PSCustomObject]@{
          name = [string]$_.Name
          packageFamilyName = $fam
          version = [string]$_.Version
          installLocation = [string]$_.InstallLocation
          startAppName = if ($fam -and $startMap.ContainsKey($fam)) { [string]$startMap[$fam] } else { '' }
        }
      }
      ConvertTo-Json -InputObject @($items) -Depth 2 -Compress
    `;

    try {
      const { code, stdout } = await runPowerShell(psScript, { signal, asTempFile: true });
      if (signal?.aborted || code === -1 || !stdout) return [];

      const parsed: unknown = JSON.parse(stdout);
      const rawList = Array.isArray(parsed) ? parsed : [parsed];
      const inventory: AppxInventoryEntry[] = [];

      for (const item of rawList) {
        if (!item || typeof item !== 'object') continue;
        const raw = item as Record<string, unknown>;
        const installLocation = String(raw.installLocation || '').trim();
        const pkgName = String(raw.name || '').trim();
        if (!installLocation && !pkgName) continue;

        let manifestMeta: { displayName: string; publisherDisplayName: string; logoCandidates: string[] } = {
          displayName: '',
          publisherDisplayName: '',
          logoCandidates: [],
        };
        if (installLocation) {
          const manifestPath = path.join(installLocation, 'AppxManifest.xml');
          try {
            const xml = await fs.promises.readFile(manifestPath, 'utf-8');
            manifestMeta = parseAppxManifestMetadata(xml);
          } catch {
            // Zugriff auf geschuetzten WindowsApps-Unterordner oder fehlendes Manifest ignorieren
          }
        }

        const startAppName = String(raw.startAppName || '').trim();
        const cleanedPkgName = pkgName.includes('.') ? pkgName.slice(pkgName.indexOf('.') + 1) : pkgName;
        const displayName = startAppName || manifestMeta.displayName || cleanedPkgName || pkgName;

        inventory.push({
          name: pkgName,
          packageFamilyName: String(raw.packageFamilyName || '').trim(),
          displayName,
          publisherDisplayName: manifestMeta.publisherDisplayName,
          version: String(raw.version || '').trim(),
          installLocation,
          logoCandidates: manifestMeta.logoCandidates,
        });
      }

      appxInventoryCache = inventory;
      return inventory;
    } catch {
      return [];
    } finally {
      appxInventoryPromise = null;
    }
  })();

  return appxInventoryPromise;
}

export async function extractExeIcon(exePath: string, targetSoftwareDir: string): Promise<ExtractExeIconResult> {
  try {
    const metaDir = path.join(targetSoftwareDir, '_metadata');
    if (!fs.existsSync(metaDir)) fs.mkdirSync(metaDir, { recursive: true });

    const icon = await app.getFileIcon(exePath, { size: 'large' });
    if (icon.isEmpty()) return { success: false, error: 'Kein Icon in Datei gefunden.' };

    const existing = await fs.promises.readdir(metaDir);
    for (const f of existing) {
      if (f.toLowerCase().startsWith('icon.')) {
        await fs.promises.unlink(path.join(metaDir, f));
      }
    }

    await fs.promises.writeFile(path.join(metaDir, 'icon.png'), icon.toPNG());
    invalidateArchiveIcon(targetSoftwareDir);
    await scanSingleFolder(targetSoftwareDir);
    return { success: true };
  } catch (e: unknown) {
    return { success: false, error: getErrorMessage(e, 'Icon-Extraktion fehlgeschlagen.') };
  }
}

function normalizeDirPath(rawDir?: string): string {
  return expandWindowsEnvVars(String(rawDir || ''), process.env)
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\//g, '\\')
    .replace(/\\+$/, '');
}

function isSafeScanDir(dirPath: string): boolean {
  if (!dirPath) return false;
  const lower = dirPath.toLowerCase();
  if (GENERIC_SCAN_DIRS.has(lower)) return false;
  if (/^[a-z]:$/.test(lower)) return false;
  if (/\\appdata\\(local|roaming|local\\programs)$/.test(lower)) return false;
  return fs.existsSync(dirPath);
}

function extractExeFromCommandString(cmd?: string): string {
  const raw = String(cmd || '').trim();
  if (!raw) return '';
  const quoted = raw.match(/^"([^"]+\.exe)"/i);
  if (quoted) return expandWindowsEnvVars(quoted[1], process.env);
  const plain = raw.match(/^([a-z]:\\[^"]*?\.exe)\b/i);
  return plain ? expandWindowsEnvVars(plain[1], process.env) : '';
}

async function writeFileAtomic(targetPath: string, data: Buffer | Uint8Array): Promise<void> {
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${++atomicWriteSeq}.tmp`;
  try {
    await fs.promises.writeFile(tmpPath, data);
    try {
      await fs.promises.rename(tmpPath, targetPath);
    } catch {
      await fs.promises.writeFile(targetPath, data);
    }
  } finally {
    try {
      if (fs.existsSync(tmpPath)) await fs.promises.unlink(tmpPath);
    } catch {
      // Temp-Datei ignorieren
    }
  }
}

async function getStartMenuShortcuts(): Promise<StartMenuShortcutEntry[]> {
  if (startMenuShortcutsCache) return startMenuShortcutsCache;
  if (startMenuShortcutsPromise) return startMenuShortcutsPromise;

  startMenuShortcutsPromise = (async () => {
    const psScript = `
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      $ErrorActionPreference = 'SilentlyContinue'
      $wsh = New-Object -ComObject WScript.Shell
      $roots = @([Environment]::GetFolderPath('CommonPrograms'), [Environment]::GetFolderPath('Programs')) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
      $results = @()
      foreach ($root in $roots) {
        $lnks = Get-ChildItem -LiteralPath $root -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue
        foreach ($lnk in $lnks) {
          try {
            $sc = $wsh.CreateShortcut($lnk.FullName)
            $results += [PSCustomObject]@{
              name = [System.IO.Path]::GetFileNameWithoutExtension($lnk.Name)
              target = [string]$sc.TargetPath
              iconLocation = [string]$sc.IconLocation
            }
          } catch {}
        }
      }
      ConvertTo-Json -InputObject @($results) -Depth 2 -Compress
    `;

    const { code, stdout } = await runPowerShell(psScript, { asTempFile: true });
    if (code === -1 || !stdout) return [];

    try {
      const parsed: unknown = JSON.parse(stdout);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      startMenuShortcutsCache = list
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        .map((s) => ({
          name: String(s.name || ''),
          target: String(s.target || ''),
          iconLocation: String(s.iconLocation || ''),
        }))
        .filter((s) => Boolean(s.target || s.iconLocation));
      return startMenuShortcutsCache;
    } catch {
      return [];
    } finally {
      startMenuShortcutsPromise = null;
    }
  })();

  return startMenuShortcutsPromise;
}

function normalizeNameSimple(value?: string): string {
  return String(value || '')
    .toLowerCase()
    .replace(/\s+\(?(?:x64|x86|64-bit|32-bit|current user|user)\)?/gi, '')
    .replace(/[^a-z0-9äöüß]+/g, ' ')
    .trim();
}

async function findStartMenuIconCandidate({
  appName = '',
  installDirs = [],
}: {
  appName?: string;
  installDirs?: string[];
}): Promise<IconCandidate | null> {
  const shortcuts = await getStartMenuShortcuts();
  if (!shortcuts.length) return null;

  const cleanAppNorm = normalizeNameSimple(appName);
  const normInstallDirs = installDirs.map((d) => d.toLowerCase()).filter(Boolean);

  let bestMatch: IconCandidate | null = null;

  for (const sc of shortcuts) {
    const target = expandWindowsEnvVars(String(sc.target || '').trim(), process.env);
    const targetLower = target.toLowerCase();
    const scNameNorm = normalizeNameSimple(sc.name);

    const matchesInstallDir =
      Boolean(targetLower) &&
      normInstallDirs.some((dir) => targetLower === dir || targetLower.startsWith(`${dir}\\`)) &&
      /\.exe$/i.test(target) &&
      !isGenericIconSource(target) &&
      !isIgnoredExecutableName(target);

    const matchesExactName = Boolean(cleanAppNorm && scNameNorm && scNameNorm === cleanAppNorm);
    if (!matchesInstallDir && !matchesExactName) continue;

    const parsedLoc = parseDisplayIcon(sc.iconLocation, process.env);
    if (parsedLoc.path && !parsedLoc.isGeneric && fs.existsSync(parsedLoc.path)) {
      return { sourcePath: parsedLoc.path, iconIndex: parsedLoc.index };
    }
    if (target && !isGenericIconSource(target) && !isIgnoredExecutableName(target) && fs.existsSync(target)) {
      bestMatch = { sourcePath: target, iconIndex: null };
      if (matchesInstallDir) return bestMatch;
    }
  }

  return bestMatch;
}

async function extractIconViaPowerShell(
  sourcePath: string,
  iconIndex: number | null,
  targetPngPath: string
): Promise<boolean> {
  const safeSrc = sourcePath.replace(/'/g, "''");
  const idx = typeof iconIndex === 'number' && Number.isFinite(iconIndex) ? iconIndex : 0;
  const tmpOut = `${targetPngPath}.${process.pid}.${Date.now()}.${++atomicWriteSeq}.tmp`;
  const safeTmp = tmpOut.replace(/'/g, "''");

  const psScript = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Drawing
    Add-Type -TypeDefinition @"
      using System;
      using System.Runtime.InteropServices;
      public static class SkIconNative {
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        public static extern uint ExtractIconEx(string lpszFile, int nIconIndex, IntPtr[] phiconLarge, IntPtr[] phiconSmall, uint nIcons);
        [DllImport("user32.dll")]
        public static extern bool DestroyIcon(IntPtr hIcon);
      }
"@
    $bmp = $null
    $hLarge = New-Object IntPtr[] 1
    $count = [SkIconNative]::ExtractIconEx('${safeSrc}', ${idx}, $hLarge, $null, 1)
    if ($count -gt 0 -and $hLarge[0] -ne [IntPtr]::Zero) {
      try {
        $ico = [System.Drawing.Icon]::FromHandle($hLarge[0])
        $bmp = $ico.ToBitmap()
        $ico.Dispose()
      } finally {
        [SkIconNative]::DestroyIcon($hLarge[0]) | Out-Null
      }
    }
    if (-not $bmp) {
      $assoc = [System.Drawing.Icon]::ExtractAssociatedIcon('${safeSrc}')
      if ($assoc) {
        $bmp = $assoc.ToBitmap()
        $assoc.Dispose()
      }
    }
    if (-not $bmp) { throw 'No icon extracted' }
    $bmp.Save('${safeTmp}', [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
  `;

  try {
    const { code } = await runPowerShell(psScript, { asTempFile: true });
    if (code === 0 && fs.existsSync(tmpOut)) {
      const stat = await fs.promises.stat(tmpOut);
      if (stat.size > 0) {
        try {
          await fs.promises.rename(tmpOut, targetPngPath);
        } catch {
          await fs.promises.copyFile(tmpOut, targetPngPath);
        }
        return true;
      }
    }
  } catch {
    // Fallback gescheitert
  } finally {
    try {
      if (fs.existsSync(tmpOut)) await fs.promises.unlink(tmpOut);
    } catch {
      // Ignorieren
    }
  }
  return false;
}

async function extractFileIconToCache({
  appKey,
  sourceType,
  sourcePath,
  iconIndex = null,
  cacheDir,
}: {
  appKey: string;
  sourceType: string;
  sourcePath: string;
  iconIndex?: number | null;
  cacheDir: string;
}): Promise<CachedIconHit | null> {
  if (!sourcePath || isGenericIconSource(sourcePath) || !fs.existsSync(sourcePath)) {
    return null;
  }

  const parsed = parseDisplayIcon(sourcePath, process.env);
  const actualPath = parsed.path || sourcePath;
  const effectiveIndex = iconIndex !== null ? iconIndex : parsed.index;
  const ext = path.extname(actualPath).toLowerCase();

  const cacheKey = buildIconCacheKey({
    appKey,
    sourceType,
    sourcePath: actualPath,
    iconIndex: effectiveIndex,
  });
  const hash = crypto.createHash('sha256').update(cacheKey).digest('hex').slice(0, 32);

  if (parsed.isDirectImage) {
    const targetPath = path.join(cacheDir, `${hash}${ext}`);
    if (fs.existsSync(targetPath)) {
      const st = await fs.promises.stat(targetPath);
      if (st.size > 0) return { success: true, iconPath: targetPath, fromCache: true };
    }
    const bytes = await fs.promises.readFile(actualPath);
    if (bytes.length === 0) return null;
    await writeFileAtomic(targetPath, bytes);
    return { success: true, iconPath: targetPath, fromCache: false };
  }

  if (!parsed.isExecutableResource) return null;

  const targetPngPath = path.join(cacheDir, `${hash}.png`);
  if (fs.existsSync(targetPngPath)) {
    const st = await fs.promises.stat(targetPngPath);
    if (st.size > 0) return { success: true, iconPath: targetPngPath, fromCache: true };
  }

  const preferPowerShell = ext !== '.exe' || (effectiveIndex !== null && effectiveIndex !== 0);
  if (preferPowerShell) {
    const ok = await extractIconViaPowerShell(actualPath, effectiveIndex, targetPngPath);
    if (ok) return { success: true, iconPath: targetPngPath, fromCache: false };
  }

  if (ext === '.exe') {
    try {
      const nativeIcon = await app.getFileIcon(actualPath, { size: 'large' });
      if (nativeIcon && !nativeIcon.isEmpty()) {
        const png = nativeIcon.toPNG();
        if (png.length > 0) {
          await writeFileAtomic(targetPngPath, png);
          return { success: true, iconPath: targetPngPath, fromCache: false };
        }
      }
    } catch {
      // Fallback zu PowerShell
    }
  }

  if (!preferPowerShell) {
    const ok = await extractIconViaPowerShell(actualPath, effectiveIndex, targetPngPath);
    if (ok) return { success: true, iconPath: targetPngPath, fromCache: false };
  }

  return null;
}

async function findBestLocalIconInDirectory(
  rootDir: string,
  { appName = '', packageId = '' }: { appName?: string; packageId?: string }
): Promise<IconCandidate | null> {
  if (!isSafeScanDir(rootDir)) return null;

  const icoCandidates: Array<{ path: string; name: string; depth: number }> = [];
  const exeCandidates: Array<{ path: string; score: number; size: number }> = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;

    let entries: fs.Dirent[] = [];
    try {
      entries = await fs.promises.readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const fullPath = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth < 2 && !SKIP_SUBDIRS.has(entry.name.toLowerCase())) {
          queue.push({ dir: fullPath, depth: current.depth + 1 });
        }
        continue;
      }
      if (!entry.isFile()) continue;

      const lower = entry.name.toLowerCase();
      if (lower.endsWith('.ico') && current.depth <= 1) {
        icoCandidates.push({ path: fullPath, name: lower, depth: current.depth });
      } else if (lower.endsWith('.exe')) {
        const score = scoreExecutableCandidate(fullPath, { appName, packageId, rootDir });
        if (score >= 0) {
          let size = 0;
          try {
            size = (await fs.promises.stat(fullPath)).size;
          } catch {
            size = 0;
          }
          exeCandidates.push({ path: fullPath, score, size });
        }
      }
    }
  }

  if (icoCandidates.length > 0) {
    const cleanApp = normalizeNameSimple(appName).replace(/\s+/g, '');
    icoCandidates.sort((a, b) => {
      const aPreferred = a.name === 'app.ico' || Boolean(cleanApp && a.name.replace(/\.ico$/, '') === cleanApp);
      const bPreferred = b.name === 'app.ico' || Boolean(cleanApp && b.name.replace(/\.ico$/, '') === cleanApp);
      if (aPreferred !== bPreferred) return aPreferred ? -1 : 1;
      return a.depth - b.depth;
    });
    return { sourcePath: icoCandidates[0].path, iconIndex: null };
  }

  if (exeCandidates.length > 0) {
    exeCandidates.sort((a, b) => b.score - a.score || b.size - a.size);
    return { sourcePath: exeCandidates[0].path, iconIndex: null };
  }

  return null;
}

function resolveOnlineIconExtension(contentType: string, urlStr: string): string {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('image/png')) return '.png';
  if (ct.includes('image/svg')) return '.svg';
  if (ct.includes('image/webp')) return '.webp';
  if (ct.includes('image/jpeg') || ct.includes('image/jpg')) return '.jpg';
  if (ct.includes('image/x-icon') || ct.includes('image/vnd.microsoft.icon')) return '.ico';
  if (ct.includes('image/gif')) return '.gif';
  if (ct.includes('image/avif')) return '.avif';

  try {
    const ext = path.extname(new URL(urlStr).pathname).toLowerCase();
    if (CACHE_IMAGE_EXTS.includes(ext)) return ext;
  } catch {
    // Ignorieren
  }
  return '';
}

async function downloadIconImage(urlStr: string, timeoutMs = 5000): Promise<{ buffer: Buffer; ext: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(urlStr, { headers: ICON_FETCH_HEADERS, signal: controller.signal, redirect: 'follow' });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || '';
    if (
      contentType &&
      !contentType.toLowerCase().includes('image/') &&
      !contentType.toLowerCase().includes('octet-stream')
    ) {
      return null;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 64 || buf.length > 2 * 1024 * 1024) return null;

    const ext = resolveOnlineIconExtension(contentType, res.url || urlStr);
    if (!ext) return null;
    return { buffer: buf, ext };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchOnlineFaviconToCache({
  appKey,
  homepageUrls,
  cacheDir,
}: {
  appKey: string;
  homepageUrls: string[];
  cacheDir: string;
}): Promise<CachedIconHit | null> {
  if (!Array.isArray(homepageUrls) || homepageUrls.length === 0) return null;

  for (const pageUrl of homepageUrls) {
    const hash = crypto
      .createHash('sha256')
      .update(buildIconCacheKey({ appKey, sourceType: 'web', sourcePath: pageUrl }))
      .digest('hex')
      .slice(0, 32);

    for (const ext of CACHE_IMAGE_EXTS) {
      const existing = path.join(cacheDir, `${hash}${ext}`);
      if (fs.existsSync(existing)) {
        const st = await fs.promises.stat(existing);
        if (st.size > 0) return { success: true, iconPath: existing, fromCache: true };
      }
    }

    const iconCandidates: string[] = [];
    const ghAvatar = deriveGitHubAvatarUrl(pageUrl);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(pageUrl, { headers: ICON_FETCH_HEADERS, signal: controller.signal, redirect: 'follow' });
      if (res.ok) {
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('text/html') || ct.includes('application/xhtml')) {
          const html = await res.text();
          iconCandidates.push(...parseFaviconLinksFromHtml(html, res.url || pageUrl));
        }
      }
    } catch {
      // Weiter mit Origin-/GitHub-Fallback
    } finally {
      clearTimeout(timer);
    }

    if (ghAvatar && !iconCandidates.includes(ghAvatar)) {
      iconCandidates.push(ghAvatar);
    }
    try {
      const fallbackIco = `${new URL(pageUrl).origin}/favicon.ico`;
      if (!iconCandidates.includes(fallbackIco)) iconCandidates.push(fallbackIco);
    } catch {
      // Ungueltige URL
    }

    for (const iconUrl of iconCandidates.slice(0, 6)) {
      const downloaded = await downloadIconImage(iconUrl, 5000);
      if (!downloaded) continue;
      const targetPath = path.join(cacheDir, `${hash}${downloaded.ext}`);
      await writeFileAtomic(targetPath, downloaded.buffer);
      return { success: true, iconPath: targetPath, fromCache: false };
    }
  }

  return null;
}

function createConcurrencyLimiter(maxConcurrent: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= maxConcurrent) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    active++;
    try {
      return await fn();
    } finally {
      active--;
      const next = waiting.shift();
      if (next) next();
    }
  };
}

const runBgCliShowLimited = createConcurrencyLimiter(2);
const runBgHttpShowLimited = createConcurrencyLimiter(4);
const HTTP_SHOW_PROVIDERS = new Set(['npm', 'bun', 'pnpm', 'pip', 'uv', 'cargo', 'composer', 'dotnet', 'nvm']);

async function collectRelImageFilesInDir(rootDir: string, subRelDir: string, maxDepth = 1): Promise<string[]> {
  const results: string[] = [];
  const startDir = subRelDir ? path.join(rootDir, subRelDir) : rootDir;
  if (!fs.existsSync(startDir)) return results;

  const walk = async (dir: string, relPrefix: string, depth: number): Promise<void> => {
    let entries: fs.Dirent[] = [];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (depth < maxDepth) {
          await walk(fullPath, relPath, depth + 1);
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (CACHE_IMAGE_EXTS.includes(ext)) {
          results.push(relPath);
        }
      }
    }
  };

  await walk(startDir, subRelDir ? subRelDir.replace(/\\/g, '/') : '', 0);
  return results;
}

async function findAppxLogoInInstallLocation(
  installLocation: string,
  cachedLogoCandidates: string[] | null = null
): Promise<string | null> {
  if (!installLocation || !fs.existsSync(installLocation)) return null;

  let candidates = Array.isArray(cachedLogoCandidates) ? cachedLogoCandidates : [];
  if (candidates.length === 0) {
    const manifestPath = path.join(installLocation, 'AppxManifest.xml');
    try {
      if (fs.existsSync(manifestPath)) {
        const xml = await fs.promises.readFile(manifestPath, 'utf-8');
        candidates = parseAppxManifestMetadata(xml).logoCandidates;
      }
    } catch {
      return null;
    }
  }
  if (candidates.length === 0) return null;

  const dirFilesCache = new Map<string, string[]>();
  for (const logicalRel of candidates) {
    const normRel = String(logicalRel || '').replace(/\\/g, '/');
    const slashIdx = normRel.lastIndexOf('/');
    const subDir = slashIdx !== -1 ? normRel.slice(0, slashIdx) : '';
    const cacheKey = subDir.toLowerCase();

    if (!dirFilesCache.has(cacheKey)) {
      dirFilesCache.set(cacheKey, await collectRelImageFilesInDir(installLocation, subDir, 1));
    }

    const available = dirFilesCache.get(cacheKey) || [];
    const bestRel = selectBestAppxLogoFile(normRel, available);
    if (bestRel) {
      const absPath = path.join(installLocation, bestRel);
      if (fs.existsSync(absPath)) {
        return absPath;
      }
    }
  }

  return null;
}

type NormalizedLinkItem = { label?: string; url?: string };

function normalizeIconLinks(links: unknown): NormalizedLinkItem[] {
  if (!Array.isArray(links)) return [];
  const result: NormalizedLinkItem[] = [];
  for (const item of links) {
    if (typeof item === 'string') {
      result.push({ url: item });
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      result.push({
        label: typeof rec.label === 'string' ? rec.label : undefined,
        url: typeof rec.url === 'string' ? rec.url : undefined,
      });
    }
  }
  return result;
}

/**
 * Extrahiert ein Programm-Icon on-demand ueber mehrstufige Fallback-Kette in `%LOCALAPPDATA%/SoftwareKatalog/icon-cache`:
 * 1. Registry DisplayIcon (inkl. .ico/.png/.svg & .exe/.dll mit Index)
 * 1.5. AppX-/MS-Store-Manifest-Logos (`AppxManifest.xml` inkl. `.scale-200.png` / `.targetsize-48`)
 * 2. Installationsordner (inkl. Scoop-Apps) & Startmenue-.lnk-Ziele
 * 3. Optionaler Online-Favicon-/GitHub-Avatar-Fallback ueber bekannte oder per `show()` geladene Homepage-URLs
 */
export async function extractCachedAppIcon({
  id,
  name = '',
  displayIcon = '',
  installLocation = '',
  executablePath = '',
  uninstallString = '',
  packageManager = '',
  packageId = '',
  appxPackageFamilyName = '',
  homepage = '',
  webVersionUrl = '',
  links = [],
  allowOnlineFallback = true,
}: ExtractCachedAppIconPayload): Promise<ExtractCachedAppIconResult> {
  if (!id) return { success: false, error: 'Keine Programm-ID für Icon-Cache angegeben.' };

  const appKey = String(id).trim();
  const normalizedLinks = normalizeIconLinks(links);
  const baseIndexKeys = buildPersistentIconIndexKeys({
    id: appKey,
    packageManager,
    packageId,
    homepage,
    webVersionUrl,
    links: normalizedLinks,
  });
  const primaryIndexKeys = baseIndexKeys.filter((k) => !k.startsWith('url:'));
  const hasLocalSourceHint = Boolean(
    displayIcon || installLocation || executablePath || uninstallString || appxPackageFamilyName
  );

  try {
    const cacheDir = getIconCacheDir();
    const iconIndex = getIconCacheIndex();
    const initialLookupKeys = hasLocalSourceHint && primaryIndexKeys.length > 0 ? primaryIndexKeys : baseIndexKeys;
    const indexLookup = iconIndex.lookup(initialLookupKeys);
    if (indexLookup.status === 'hit' && indexLookup.filePath) {
      return { success: true, iconPath: indexLookup.filePath, fromCache: true };
    }

    const staleFallbackPath = indexLookup.status === 'stale' ? indexLookup.filePath : '';
    const onlineNegativelyCached = indexLookup.status === 'miss';
    const failFingerprint = `${appKey}|${displayIcon}|${installLocation}|${executablePath}|${packageId}|${appxPackageFamilyName}|${homepage}`;
    if (failedIconKeys.has(failFingerprint) && !staleFallbackPath) {
      return { success: false, error: 'Icon für diesen Eintrag in dieser Sitzung nicht gefunden.' };
    }

    const localSaveKeys = primaryIndexKeys.length > 0 ? primaryIndexKeys : baseIndexKeys;
    const returnLocalHit = (stageRes: CachedIconHit, sourceType: string): ExtractCachedAppIconResult => {
      iconIndex.recordHit(localSaveKeys, stageRes.iconPath, sourceType);
      return stageRes;
    };

    // Stufe 1: Registry DisplayIcon (bereinigt von Anfuehrungszeichen, ,0 / ,-101 & %ENV%)
    const parsedDisplay = parseDisplayIcon(displayIcon, process.env);
    if (parsedDisplay.path && !parsedDisplay.isGeneric && fs.existsSync(parsedDisplay.path)) {
      const stage1 = await extractFileIconToCache({
        appKey,
        sourceType: 'display-icon',
        sourcePath: parsedDisplay.path,
        iconIndex: parsedDisplay.index,
        cacheDir,
      });
      if (stage1?.success) return returnLocalHit(stage1, 'display-icon');
    }

    // Stufe 1.5: AppX-/MS-Store-Logo aus `AppxManifest.xml` extrahieren
    const cleanPm = String(packageManager || '')
      .trim()
      .toLowerCase();
    const looksLikeAppx =
      cleanPm === 'msstore' || Boolean(appxPackageFamilyName) || /\\windowsapps\\/i.test(String(installLocation || ''));
    if (looksLikeAppx) {
      let appxLoc = normalizeDirPath(installLocation);
      let logoCandidates: string[] = [];
      if (!appxLoc || !fs.existsSync(appxLoc)) {
        const inventory = await getInstalledAppxInventory();
        const matched = matchAppxEntryForPackage(
          {
            packageId,
            name,
            appxPackageFamilyName,
          },
          inventory
        );
        if (matched?.installLocation) {
          appxLoc = matched.installLocation;
          logoCandidates = matched.logoCandidates || [];
        }
      }
      if (appxLoc && fs.existsSync(appxLoc)) {
        const logoPath = await findAppxLogoInInstallLocation(appxLoc, logoCandidates);
        if (logoPath) {
          const stageAppx = await extractFileIconToCache({
            appKey,
            sourceType: 'appx-logo',
            sourcePath: logoPath,
            cacheDir,
          });
          if (stageAppx?.success) return returnLocalHit(stageAppx, 'appx-logo');
        }
      }
    }

    // Stufe 2a: Expliziter Executable-Pfad (z. B. validInstallPath / autoPaths)
    if (executablePath) {
      const parsedExe = parseDisplayIcon(executablePath, process.env);
      if (parsedExe.path && !parsedExe.isGeneric && fs.existsSync(parsedExe.path)) {
        const stage2a = await extractFileIconToCache({
          appKey,
          sourceType: 'executable',
          sourcePath: parsedExe.path,
          iconIndex: parsedExe.index,
          cacheDir,
        });
        if (stage2a?.success) return returnLocalHit(stage2a, 'executable');
      }
    }

    // Stufe 2b: InstallLocation, UninstallString & Scoop-App-Ordner nach Haupt-.exe / .ico durchsuchen
    const candidateDirs: string[] = [];
    const seenDirs = new Set<string>();
    const pushDir = (d?: string): void => {
      const norm = normalizeDirPath(d);
      if (norm && !seenDirs.has(norm.toLowerCase()) && isSafeScanDir(norm)) {
        seenDirs.add(norm.toLowerCase());
        candidateDirs.push(norm);
      }
    };

    pushDir(installLocation);
    const uninstallExe = extractExeFromCommandString(uninstallString);
    if (uninstallExe && !isGenericIconSource(uninstallExe)) {
      pushDir(path.dirname(uninstallExe));
    }
    if (cleanPm === 'scoop' && packageId) {
      const scoopAppName = String(packageId).split('/').pop();
      if (scoopAppName) {
        if (process.env.SCOOP) {
          pushDir(path.join(process.env.SCOOP, 'apps', scoopAppName, 'current'));
        }
        pushDir(path.join(os.homedir(), 'scoop', 'apps', scoopAppName, 'current'));
      }
    }

    for (const dir of candidateDirs) {
      const best = await findBestLocalIconInDirectory(dir, { appName: name, packageId });
      if (best) {
        const stage2b = await extractFileIconToCache({
          appKey,
          sourceType: 'install-dir',
          sourcePath: best.sourcePath,
          iconIndex: best.iconIndex,
          cacheDir,
        });
        if (stage2b?.success) return returnLocalHit(stage2b, 'install-dir');
      }
    }

    // Stufe 2c: Startmenue-.lnk-Ziele pruefen
    const shortcutCandidate = await findStartMenuIconCandidate({
      appName: name,
      installDirs: candidateDirs,
    });
    if (shortcutCandidate?.sourcePath) {
      const stage2c = await extractFileIconToCache({
        appKey,
        sourceType: 'shortcut',
        sourcePath: shortcutCandidate.sourcePath,
        iconIndex: shortcutCandidate.iconIndex,
        cacheDir,
      });
      if (stage2c?.success) return returnLocalHit(stage2c, 'shortcut');
    }

    // Stufe 3: Optionaler Online-Favicon-Fallback (aus Provider-Cache, show() oder hinterlegten URLs)
    if (allowOnlineFallback && !onlineNegativelyCached) {
      const effectivePm = cleanPm || (packageId ? 'winget' : '');
      let cachedPkg: ProviderShowPackage | null = null;
      if (packageId && effectivePm) {
        const cacheKey = buildShowCacheKey(effectivePm, packageId);
        if (cacheKey) {
          cachedPkg = getWingetCache().get<ProviderShowPackage>(cacheKey)?.data || null;
        }
      }

      let homepageUrls = extractCandidateHomepageUrls({
        homepage: homepage || cachedPkg?.homepage || (effectivePm === 'nvm' ? 'https://nodejs.org/' : ''),
        repositoryUrl: cachedPkg?.repositoryUrl || '',
        publisherUrl: cachedPkg?.publisherUrl || '',
        webVersionUrl,
        links: normalizedLinks,
      });

      if (!cachedPkg && homepageUrls.length === 0 && packageId && effectivePm) {
        initDefaultProviders();
        const provider = getProvider(effectivePm);
        if (provider?.capabilities?.show && typeof provider.show === 'function') {
          const showFn = provider.show;
          const runLimited = HTTP_SHOW_PROVIDERS.has(effectivePm) ? runBgHttpShowLimited : runBgCliShowLimited;
          try {
            const showRes = await runLimited(() => showFn(packageId));
            if (showRes?.success && showRes.package) {
              cachedPkg = showRes.package;
              homepageUrls = extractCandidateHomepageUrls({
                homepage: homepage || cachedPkg.homepage || '',
                repositoryUrl: cachedPkg.repositoryUrl || '',
                publisherUrl: cachedPkg.publisherUrl || '',
                webVersionUrl,
                links: normalizedLinks,
              });
            }
          } catch {
            // Ignorieren, Platzhalter bleibt bestehen
          }
        }
      }

      const enrichedIndexKeys = buildPersistentIconIndexKeys({
        id: appKey,
        packageManager: effectivePm || packageManager,
        packageId,
        homepage: homepage || cachedPkg?.homepage || '',
        repositoryUrl: cachedPkg?.repositoryUrl || '',
        publisherUrl: cachedPkg?.publisherUrl || '',
        webVersionUrl,
        links: normalizedLinks,
      });
      const enrichedLookup = iconIndex.lookup(enrichedIndexKeys);
      if (enrichedLookup.status === 'hit' && enrichedLookup.filePath) {
        iconIndex.recordHit(enrichedIndexKeys, enrichedLookup.filePath, enrichedLookup.sourceType || 'online-favicon');
        return { success: true, iconPath: enrichedLookup.filePath, fromCache: true };
      }

      if (enrichedLookup.status !== 'miss') {
        const stage3 = await fetchOnlineFaviconToCache({
          appKey,
          homepageUrls,
          cacheDir,
        });
        if (stage3?.success) {
          iconIndex.recordHit(enrichedIndexKeys, stage3.iconPath, 'online-favicon');
          return stage3;
        }
        if (staleFallbackPath) {
          iconIndex.recordHit(enrichedIndexKeys, staleFallbackPath, 'online-favicon');
          return { success: true, iconPath: staleFallbackPath, fromCache: true };
        }
        iconIndex.recordMiss(enrichedIndexKeys.length > 0 ? enrichedIndexKeys : baseIndexKeys);
      }
    }

    if (staleFallbackPath) {
      return { success: true, iconPath: staleFallbackPath, fromCache: true };
    }

    failedIconKeys.add(failFingerprint);
    return { success: false, error: 'Keine ausführbare Datei oder Icon-Quelle gefunden.' };
  } catch (e: unknown) {
    return { success: false, error: getErrorMessage(e, 'Icon-Extraktion fehlgeschlagen.') };
  }
}
