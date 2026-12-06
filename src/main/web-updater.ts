import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, type DownloadItem, dialog, session } from 'electron';
import { t } from '../shared/i18n.ts';
import type { CatalogItem, ProviderBinding } from '../shared/ipc-contract.ts';
import { hasConfiguredArchive, resolveBestArchivePath } from '../shared/multi-archive-logic.ts';
import {
  deriveManualBindingsFromItem,
  mergeProviderBindings,
  normalizeRejectedBindings,
  resolveActiveUpdateProvider,
} from '../shared/multi-provider-logic.ts';
import { normalizeProviderId } from '../shared/provider-lifecycle-logic.ts';
import { SCHEMA_VERSIONS, validateMetaJson } from '../shared/schema-validator.ts';
import { buildArchiveFilename, extractVersion } from '../shared/version.ts';
import { extractLinkFromHtml, extractVersionFromHtml } from '../shared/web-scraper-logic.ts';
import { resolveArchiveProviders } from './auto-resolver.ts';
import { persistWebVersion, readCatalogItemsSync, writeCatalogAtomic } from './catalog-service.ts';
import { getConfig } from './config.ts';
import { createJob, type JobHandle } from './jobs.ts';
import { getProvider, type ProviderSearchOptions, type ProviderShowPackage } from './providers/registry.ts';
import { wingetProvider } from './providers/winget-provider.ts';
import { readJsonWithBackupSync, writeJsonAtomicSync } from './safe-json-store.ts';
import { scanSingleFolder } from './scanner-bridge.ts';
import { getFileVersion } from './windows-process-runner.ts';

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
const DIRECT_EXTS = new Set(['exe', 'msi', 'msix', 'zip', '7z', 'rar', 'tar', 'gz']);

interface GitHubReleaseAsset {
  name?: string;
  browser_download_url?: string;
}

interface GitHubReleasePayload {
  tag_name?: string;
  name?: string;
  html_url?: string;
  published_at?: string;
  body?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubReleaseAsset[];
}

interface GitHubRepoPayload {
  name?: string;
  description?: string;
  html_url?: string;
  homepage?: string;
  topics?: unknown[];
}

export interface WebSourceCheckParams {
  itemId?: string | null;
  sourceType?: string;
  packageManager?: string;
  packageId?: string;
  wingetId?: string;
  githubAssetPattern?: string;
  url?: string;
  prefix?: string;
  suffix?: string;
  persist?: boolean;
}

export interface WebSourceCheckResult {
  success: boolean;
  version?: string;
  downloadUrl?: string;
  sha256?: string;
  isDirectAsset?: boolean;
  package?: ProviderShowPackage;
  fromCache?: boolean;
  isStale?: boolean;
  canceled?: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface CheckAllWebVersionsResult {
  success: boolean;
  count?: number;
  alreadyRunning?: boolean;
  canceled?: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface VisualScraperResult {
  success: boolean;
  prefix?: string;
  suffix?: string;
  version?: string;
  canceled?: boolean;
  [key: string]: unknown;
}

export interface VisualLinkPickerResult {
  success: boolean;
  mode?: 'template' | 'direct-intercept' | 'html-link';
  url?: string;
  prefix?: string;
  suffix?: string;
  interceptedOriginal?: string;
  canceled?: boolean;
  [key: string]: unknown;
}

export interface DownloadWebUpdateOptions {
  saveIntoLastFolder?: boolean;
  useJob?: boolean;
  signal?: AbortSignal | null;
  onProgress?: ((pct: number | null, detail: string) => void) | null;
  version?: string;
}

export interface DownloadWebUpdateResult {
  success: boolean;
  filePath?: string;
  version?: string;
  alreadyRunning?: boolean;
  canceled?: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface SoftwareMetadataParams {
  sourceType?: string;
  packageManager?: string;
  packageId?: string;
  wingetId?: string;
  url?: string;
}

export interface SoftwareMetadataResult {
  success: boolean;
  sourceLabel?: string;
  metadata?: {
    name: string;
    description: string;
    tags: string[];
    links: Record<string, string>;
    version: string;
  };
  error?: string;
  [key: string]: unknown;
}

interface ChangelogEntry {
  version: string;
  title: string;
  date: string;
  body: string;
  url: string;
  prerelease: boolean;
}

export interface ChangelogResult {
  success: boolean;
  source?: string;
  entries?: ChangelogEntry[];
  externalUrl?: string;
  error?: string;
  [key: string]: unknown;
}

interface ResolvedDownloadTarget {
  url: string;
  version: string;
  sha256: string;
}

interface WingetIdSource {
  packageManager?: string;
  packageId?: string;
  wingetId?: string;
  providerBindings?: ProviderBinding[];
  rejectedBindings?: CatalogItem['rejectedBindings'];
}

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'name' in err && err.name === 'AbortError');
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function getOptionalString(item: CatalogItem, key: string): string {
  const val = item[key];
  return typeof val === 'string' ? val : '';
}

function toRecordObject(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : {};
}

/**
 * Laedt eine Webseite unsichtbar in einem isolierten BrowserWindow und liefert `document.body.innerHTML`
 * (Fallback fuer JS-gerenderte Webseiten und abweichende DOM-Serialisierung).
 */
function fetchRenderedBodyHtml(
  url: string,
  {
    signal = null,
    timeoutMs = 15000,
    settleMs = 1200,
  }: { signal?: AbortSignal | null; timeoutMs?: number; settleMs?: number } = {}
): Promise<string | null> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(null);
      return;
    }

    const partition = `bg-scrape-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const win = new BrowserWindow({
      width: 1200,
      height: 800,
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        partition,
      },
    });

    let settled = false;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = (): void => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (settleTimer) clearTimeout(settleTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (!win.isDestroyed()) {
        try {
          win.destroy();
        } catch {
          // Ignorieren
        }
      }
    };

    const finish = (html: string | null): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(html);
    };

    const onAbort = (): void => finish(null);
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    timeoutTimer = setTimeout(() => finish(null), timeoutMs);

    win.webContents.once('did-finish-load', () => {
      if (settled) return;
      settleTimer = setTimeout(async () => {
        if (settled || win.isDestroyed()) return;
        try {
          const html: unknown = await win.webContents.executeJavaScript(
            'document.body ? document.body.innerHTML : (document.documentElement ? document.documentElement.innerHTML : "")'
          );
          finish(typeof html === 'string' && html.length > 0 ? html : null);
        } catch {
          finish(null);
        }
      }, settleMs);
    });

    win.webContents.once('did-fail-load', (_ev, errorCode) => {
      if (errorCode === -3) return; // ERR_ABORTED bei Redirect ignorieren
      finish(null);
    });

    win.loadURL(url, { userAgent: USER_AGENT }).catch(() => finish(null));
  });
}

// ==========================================
// WINGET INTEGRATION (ueber Winget-Provider)
// ==========================================
function getEffectiveWingetId(item: WingetIdSource | null | undefined): string {
  if (!item) return '';
  if (item.packageManager === 'winget' && item.packageId) return item.packageId.trim();
  if (item.wingetId) return String(item.wingetId).trim();
  if (Array.isArray(item.providerBindings)) {
    const rejected = normalizeRejectedBindings(item.rejectedBindings);
    const wingetBinding = item.providerBindings.find(
      (b) =>
        normalizeProviderId(b?.provider) === 'winget' &&
        b?.origin !== 'suggested' &&
        String(b?.packageId || '').trim() &&
        !(
          b?.origin !== 'manual' &&
          rejected.some(
            (r) => r.provider === 'winget' && r.packageId.toLowerCase() === String(b.packageId).trim().toLowerCase()
          )
        )
    );
    if (wingetBinding?.packageId) {
      return String(wingetBinding.packageId).trim();
    }
  }
  return '';
}

export async function searchWinget(query: string, opts: ProviderSearchOptions = {}) {
  return wingetProvider.search(query, opts);
}

async function fetchWingetInfo(
  wingetId: string,
  signal: AbortSignal | null = null,
  version = ''
): Promise<WebSourceCheckResult> {
  const res = await wingetProvider.show(wingetId, { preferGerman: true, version, signal });
  if (!res.success || !res.package) {
    return { success: false, error: res.error || `Winget-Paket "${wingetId}" nicht gefunden.` };
  }
  return {
    success: true,
    version: res.package.version || '',
    downloadUrl: res.package.downloadUrl || '',
    sha256: res.package.sha256 || '',
    package: res.package,
    fromCache: res.fromCache,
    isStale: res.isStale,
  };
}

// ==========================================
// GITHUB HELPER
// ==========================================
async function fetchGitHubRelease(
  url: string,
  assetPattern = '',
  signal: AbortSignal | null = null
): Promise<WebSourceCheckResult> {
  const repoMatch = url.match(/github\.com\/([^/]+\/[^/?#]+)/i);
  if (!repoMatch) return { success: false, error: 'Ungültige GitHub-Repository-URL.' };

  const repo = repoMatch[1].replace(/\.git$/i, '');
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { 'User-Agent': 'SoftwareKatalogApp' },
    signal,
  });

  if (!res.ok) return { success: false, error: `GitHub API Fehler (${res.status})` };

  const rawData: unknown = await res.json();
  const data = toRecordObject(rawData) as GitHubReleasePayload;
  const version = extractVersion(String(data.tag_name || data.name || ''));
  if (!version) return { success: false, error: 'Keine Versionsnummer im GitHub-Release gefunden.' };

  // Direktes Asset suchen, falls Pattern angegeben oder eindeutige Windows-Setup-Datei vorhanden
  let directUrl = '';
  const assets = Array.isArray(data.assets) ? data.assets : [];

  if (assetPattern) {
    const patternLower = assetPattern.toLowerCase();
    const matched = assets.find((a) => typeof a?.name === 'string' && a.name.toLowerCase().includes(patternLower));
    if (matched?.browser_download_url) directUrl = matched.browser_download_url;
  } else {
    const winSetup = assets.find(
      (a) => typeof a?.name === 'string' && /\.(exe|msi)$/i.test(a.name) && !/arm64/i.test(a.name)
    );
    if (winSetup?.browser_download_url) directUrl = winSetup.browser_download_url;
  }

  return {
    success: true,
    version,
    downloadUrl: directUrl || (typeof data.html_url === 'string' ? data.html_url : ''),
    isDirectAsset: Boolean(directUrl),
  };
}

function mapGitHubReleaseEntries(releases: unknown): ChangelogEntry[] {
  if (!Array.isArray(releases)) return [];
  return releases
    .filter((entry): entry is GitHubReleasePayload =>
      Boolean(entry && typeof entry === 'object' && !(entry as GitHubReleasePayload).draft)
    )
    .map((r) => ({
      version: extractVersion(String(r.tag_name || r.name || '')) || String(r.tag_name || ''),
      title: String(r.name || r.tag_name || 'Release'),
      date: typeof r.published_at === 'string' ? r.published_at.slice(0, 10) : '',
      body: String(r.body || '').trim(),
      url: String(r.html_url || ''),
      prerelease: Boolean(r.prerelease),
    }));
}

// ==========================================
// EINZELNE & GLOBALE ONLINE-PRUEFUNG
// ==========================================
export async function checkSingleWebSource(
  {
    itemId = null,
    sourceType = '',
    packageManager = '',
    packageId = '',
    wingetId = '',
    githubAssetPattern = '',
    url = '',
    prefix = '',
    suffix = '',
    persist = false,
  }: WebSourceCheckParams,
  signal: AbortSignal | null = null
): Promise<WebSourceCheckResult> {
  try {
    const resolvedPm = String(packageManager || '')
      .trim()
      .toLowerCase();
    const resolvedPkgId = String(packageId || '').trim();
    const resolvedWingetId = getEffectiveWingetId({ packageManager, packageId, wingetId });
    const hasProviderSource = Boolean(
      !sourceType &&
        resolvedPm &&
        resolvedPm !== 'winget' &&
        resolvedPm !== 'archive' &&
        resolvedPkgId &&
        getProvider(resolvedPm)?.capabilities?.show
    );
    const effectiveType =
      sourceType ||
      (resolvedWingetId
        ? 'winget'
        : hasProviderSource
          ? 'provider'
          : url?.toLowerCase().includes('github.com')
            ? 'github'
            : url
              ? 'web'
              : 'none');

    let result: WebSourceCheckResult = { success: false, error: 'Keine Online-Quelle konfiguriert.' };

    if (effectiveType === 'winget') {
      if (!resolvedWingetId) return { success: false, error: 'Keine Winget-ID angegeben.' };
      result = await fetchWingetInfo(resolvedWingetId, signal);
    } else if (effectiveType === 'provider') {
      if (!resolvedPm) return { success: false, error: 'Bitte zuerst einen Paketmanager auswaehlen.' };
      if (!resolvedPkgId) return { success: false, error: 'Keine Paket-ID angegeben.' };
      if (resolvedPm === 'winget') {
        result = await fetchWingetInfo(resolvedPkgId, signal);
      } else {
        const prov = getProvider(resolvedPm);
        if (!prov?.capabilities?.show || typeof prov.show !== 'function') {
          return { success: false, error: 'Provider unterstützt keine Online-Versionsprüfung.' };
        }
        const res = await prov.show(resolvedPkgId, { forceRefresh: true, signal });
        result =
          res.success && res.package?.version
            ? {
                success: true,
                version: res.package.version,
                downloadUrl: res.package.downloadUrl || '',
                package: res.package,
              }
            : { success: false, error: res.error || `Paket "${resolvedPkgId}" nicht gefunden.` };
      }
    } else if (effectiveType === 'github') {
      if (!url) return { success: false, error: 'Keine GitHub-URL angegeben.' };
      result = await fetchGitHubRelease(url, githubAssetPattern, signal);
    } else if (effectiveType === 'web') {
      if (!url) return { success: false, error: 'Keine Prüf-URL angegeben.' };
      if (!prefix) {
        return { success: false, error: 'Bitte nutze "Version auf Seite markieren" oder gib ein Präfix an.' };
      }

      let version: string | null = null;
      let httpError = '';

      try {
        const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal });
        if (res.ok) {
          const html = await res.text();
          version = extractVersionFromHtml(html, prefix, suffix);
        } else {
          httpError = `HTTP Fehler ${res.status}`;
        }
      } catch (fetchErr: unknown) {
        if (isAbortError(fetchErr)) throw fetchErr;
        httpError = getErrorMessage(fetchErr, '');
      }

      // Fallback fuer JS-gerenderte Webseiten / Chromium-DOM-Abweichungen
      if (!version && !signal?.aborted) {
        const renderedHtml = await fetchRenderedBodyHtml(url, { signal });
        if (renderedHtml) {
          version = extractVersionFromHtml(renderedHtml, prefix, suffix);
        }
      }

      if (signal?.aborted) {
        return { success: false, canceled: true };
      }

      result = version
        ? { success: true, version }
        : { success: false, error: httpError || 'Keine Versionsnummer an dieser Stelle gefunden.' };
    }

    if (result.success && result.version && persist && itemId) {
      persistWebVersion(itemId, result.version);
    }
    return result;
  } catch (e: unknown) {
    if (isAbortError(e)) return { success: false, canceled: true };
    return { success: false, error: getErrorMessage(e, 'Online-Prüfung fehlgeschlagen.') };
  }
}

export async function checkAllWebVersions({
  silent = false,
  runAutoResolve = true,
}: {
  silent?: boolean;
  runAutoResolve?: boolean;
} = {}): Promise<CheckAllWebVersionsResult> {
  const cfg = getConfig();
  if (!hasConfiguredArchive(cfg)) {
    return { success: true, count: 0 };
  }
  const { absJsonPath, appFolder } = cfg;
  if (!fs.existsSync(absJsonPath)) return { success: true, count: 0 };

  let job: JobHandle | null = null;
  if (!silent) {
    job = createJob({
      type: 'web-versions',
      title: 'Online-Updates prüfen',
      dedupeKey: 'web-versions',
      cancelable: true,
    });
    if (!job) return { success: false, alreadyRunning: true };
  }

  const signal = job?.signal || null;

  try {
    // Stufe B: Nicht zugeordnete Archiv-Programme ueber 14-Tage-Cache automatisch aufloesen
    if (runAutoResolve && !signal?.aborted) {
      job?.update(5, 'Prüfe automatische Archiv-Zuordnungen...');
      await resolveArchiveProviders({ silent: true, signal });
    }
    if (signal?.aborted) return { success: false, canceled: true };

    const enabledSet = new Set((cfg.enabledProviders || []).map((id) => normalizeProviderId(id)));
    const catData = readCatalogItemsSync();

    const getCheckableBindings = (item: CatalogItem): ProviderBinding[] => {
      const rejected = normalizeRejectedBindings(item.rejectedBindings);
      const merged = mergeProviderBindings(deriveManualBindingsFromItem(item), item.providerBindings || [], {
        rejectedBindings: rejected,
      });
      return merged.filter((b) => {
        if (b.origin === 'suggested') return false;
        if (b.provider === 'archive' || b.provider === 'msi') return false;
        if (enabledSet.size > 0 && !enabledSet.has(b.provider)) return false;
        return Boolean(getProvider(b.provider)?.capabilities?.show);
      });
    };

    const itemsToCheck = catData.filter((i) => {
      if (getCheckableBindings(i).length > 0) return true;
      if ((i.webSourceType && i.webSourceType !== 'none') || getEffectiveWingetId(i) || i.webVersionUrl) {
        return true;
      }
      const pm = normalizeProviderId(i.packageManager);
      return Boolean(pm && pm !== 'archive' && i.packageId && getProvider(pm)?.capabilities?.show);
    });

    if (itemsToCheck.length === 0) {
      job?.finish('done', 'Keine Programme mit Online-Prüfung konfiguriert.');
      return { success: true, count: 0 };
    }

    let checked = 0;
    let updatedCount = 0;
    let bindingsDirty = false;
    const cliProviderIds = new Set(['winget', 'msstore', 'scoop', 'chocolatey', 'vcpkg', 'pwsh7', 'pwsh5']);
    const cliItems: CatalogItem[] = [];
    const httpItems: CatalogItem[] = [];

    for (const item of itemsToCheck) {
      const bindings = getCheckableBindings(item);
      const pm = normalizeProviderId(item.packageManager || (getEffectiveWingetId(item) ? 'winget' : ''));
      const isCli =
        bindings.some((b) => cliProviderIds.has(b.provider)) ||
        item.webSourceType === 'winget' ||
        (!item.webSourceType && Boolean(getEffectiveWingetId(item))) ||
        cliProviderIds.has(pm);
      if (isCli) cliItems.push(item);
      else httpItems.push(item);
    }

    const processItem = async (item: CatalogItem): Promise<void> => {
      if (signal?.aborted) return;
      const now = Date.now();
      const rejected = normalizeRejectedBindings(item.rejectedBindings);
      const baseBindings = mergeProviderBindings(deriveManualBindingsFromItem(item), item.providerBindings || [], {
        rejectedBindings: rejected,
      });
      const checkableBindings = getCheckableBindings(item);
      const updatedBindings: ProviderBinding[] = [];

      // Alle aktiven Provider-Bindings pruefen
      for (const binding of checkableBindings) {
        if (signal?.aborted) return;
        const bRes = await checkSingleWebSource(
          {
            sourceType: binding.provider === 'winget' ? 'winget' : 'provider',
            packageManager: binding.provider,
            packageId: binding.packageId,
            wingetId: binding.provider === 'winget' ? binding.packageId : '',
            persist: false,
          },
          signal
        );
        if (bRes?.success && bRes.version) {
          updatedBindings.push({
            ...binding,
            latestVersion: bRes.version,
            checkedAt: now,
          });
        }
      }

      // Optional Custom-Web / GitHub URL pruefen
      let customWebVersion: string | null = null;
      const hasCustomUrl = Boolean(
        item.webVersionUrl && (item.webSourceType === 'web' || item.webSourceType === 'github')
      );
      if (hasCustomUrl && !signal?.aborted) {
        const webRes = await checkSingleWebSource(
          {
            sourceType: item.webSourceType,
            githubAssetPattern: getOptionalString(item, 'githubAssetPattern'),
            url: item.webVersionUrl,
            prefix: getOptionalString(item, 'webVersionPrefix'),
            suffix: getOptionalString(item, 'webVersionSuffix'),
            persist: false,
          },
          signal
        );
        if (webRes?.success && webRes.version) {
          customWebVersion = webRes.version;
        }
      }

      const nextBindings = mergeProviderBindings(baseBindings, updatedBindings, { rejectedBindings: rejected });
      if (updatedBindings.length > 0) {
        item.providerBindings = nextBindings;
        bindingsDirty = true;
      }

      const archiveSetupVer = item.lastFiles?.[0] ? extractVersion(path.basename(item.lastFiles[0])) : null;
      const resolution = resolveActiveUpdateProvider({
        bindings: nextBindings,
        installedVersion: archiveSetupVer,
        pinnedProvider: item.pinnedProvider || null,
        customWebSource: hasCustomUrl
          ? {
              type: item.webSourceType,
              url: item.webVersionUrl,
              latestVersion: customWebVersion || item.webVersion || null,
            }
          : null,
        providerPriority: cfg.providerPriority,
        multiProviderStrategy: cfg.multiProviderStrategy,
        strictOriginLock: cfg.strictOriginLock,
        enabledProviders: cfg.enabledProviders,
        rejectedBindings: rejected,
        versionCompareDepth: cfg.versionCompareDepth ?? 3,
      });

      const resolvedVersion = resolution.availableVersion || customWebVersion || null;

      checked++;
      job?.update((checked / itemsToCheck.length) * 100, `Prüfe ${item.name} (${checked}/${itemsToCheck.length})...`);

      const versionChanged = Boolean(resolvedVersion && item.webVersion !== resolvedVersion);
      if (versionChanged) {
        item.webVersion = resolvedVersion;
        updatedCount++;
      }

      if ((versionChanged || updatedBindings.length > 0) && item.path) {
        const itemName = String(item.name || '');
        const metaPath = path.join(appFolder, item.path, '_metadata', 'meta.json');
        if (fs.existsSync(metaPath) || fs.existsSync(`${metaPath}.bak`)) {
          try {
            const readRes = readJsonWithBackupSync<Record<string, unknown>>(metaPath, {
              fallback: { schemaVersion: SCHEMA_VERSIONS.meta, name: itemName },
              validator: (parsed) => validateMetaJson(parsed, itemName),
            });
            const meta: Record<string, unknown> = { ...(readRes.data || {}), schemaVersion: SCHEMA_VERSIONS.meta };
            if (versionChanged) meta.webVersion = resolvedVersion;
            if (updatedBindings.length > 0) meta.providerBindings = nextBindings;
            writeJsonAtomicSync(metaPath, meta);
          } catch (e: unknown) {
            console.warn(`meta.json Update fehlgeschlagen für ${itemName}:`, e);
          }
        }
      }
    };

    const runPool = async (list: CatalogItem[], concurrency: number): Promise<void> => {
      const executing = new Set<Promise<void>>();
      for (const item of list) {
        if (signal?.aborted) break;
        const p = Promise.resolve().then(() => processItem(item));
        executing.add(p);
        p.then(() => executing.delete(p));
        if (executing.size >= concurrency) await Promise.race(executing);
      }
      await Promise.all(executing);
    };

    // HTTP/GitHub schneller (6 parallel), CLI-Provider gedrosselt (2 parallel gegen Cache-/CLI-Locks)
    await Promise.all([runPool(httpItems, 6), runPool(cliItems, 2)]);

    if (signal?.aborted) {
      if (updatedCount > 0 || bindingsDirty) writeCatalogAtomic(catData);
      return { success: false, canceled: true };
    }

    if (updatedCount > 0 || bindingsDirty) {
      writeCatalogAtomic(catData);
    }

    job?.finish('done', updatedCount > 0 ? `${updatedCount} neue Online-Versionen gefunden.` : 'Alles aktuell.');
    return { success: true, count: updatedCount };
  } catch (e: unknown) {
    const errMsg = getErrorMessage(e, 'Online-Prüfung fehlgeschlagen.');
    job?.finish('error', errMsg, { autoRemoveMs: 5000 });
    return { success: false, error: errMsg };
  }
}

// ==========================================
// VISUELLER VERSION-HIGHLIGHTER (ISOLIERTE SESSION)
// ==========================================
export function openVisualScraper(url: string): Promise<VisualScraperResult> {
  return new Promise((resolve) => {
    const partition = `scraper-${Date.now()}`;
    const win = new BrowserWindow({
      width: 1200,
      height: 800,
      title: 'Version auf Webseite markieren',
      autoHideMenuBar: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true, partition },
    });

    let isResolved = false;
    win.loadURL(url);

    win.webContents.on('dom-ready', async () => {
      if (isResolved) return;
      try {
        const code = `
          if (!document.getElementById('sk-overlay-box')) {
            new Promise((resolveJS) => {
              const div = document.createElement('div');
              div.id = 'sk-overlay-box';
              div.style.cssText = 'position:fixed; top:16px; left:50%; transform:translateX(-50%); background:#1e1e2e; color:#cdd6f4; padding:12px 18px; border:2px solid #cba6f7; border-radius:10px; z-index:2147483647; font-family:system-ui,sans-serif; box-shadow:0 10px 30px rgba(0,0,0,0.8); display:flex; align-items:center; gap:14px;';
              div.innerHTML = '<span style="font-size:14px; line-height:1.4;"><b>1.</b> Versionsnummer mit der Maus markieren &nbsp; <b>2.</b> Übernehmen klicken</span><button id="sk-save-btn" style="background:#a6e3a1; color:#1e1e2e; border:none; padding:8px 16px; border-radius:6px; font-weight:bold; cursor:pointer;">Übernehmen</button>';
              document.body.appendChild(div);

              document.getElementById('sk-save-btn').onclick = () => {
                const sel = window.getSelection();
                const text = sel ? sel.toString().trim() : '';
                if (!text) return alert('Bitte markiere zuerst eine Versionsnummer (z. B. 4.2.1) mit der Maus.');

                const range = sel.getRangeAt(0);
                const marker = document.createElement('span');
                marker.id = 'sk-temp-marker-42';
                marker.appendChild(range.extractContents());
                range.insertNode(marker);

                div.remove();
                const markerOuter = marker.outerHTML;
                const fullHtml = document.body.innerHTML;
                const mIdx = fullHtml.indexOf(markerOuter);

                let prefix = '';
                let suffix = '';
                if (mIdx !== -1) {
                  prefix = fullHtml.substring(Math.max(0, mIdx - 50), mIdx);
                  suffix = fullHtml.substring(mIdx + markerOuter.length, mIdx + markerOuter.length + 35);
                }

                marker.replaceWith(...marker.childNodes);
                resolveJS({ success: true, prefix, suffix, rawText: text });
              };
            });
          }
        `;
        const rawResult: unknown = await win.webContents.executeJavaScript(code);
        const result = toRecordObject(rawResult);
        if (result.success && !isResolved) {
          isResolved = true;
          win.close();
          const rawText = typeof result.rawText === 'string' ? result.rawText : '';
          const parsedVer = extractVersion(rawText) || rawText.trim();
          resolve({
            success: true,
            prefix: typeof result.prefix === 'string' ? result.prefix : '',
            suffix: typeof result.suffix === 'string' ? result.suffix : '',
            version: parsedVer,
          });
        }
      } catch {
        // Navigation laeuft
      }
    });

    win.on('closed', () => {
      if (!isResolved) {
        isResolved = true;
        resolve({ success: false, canceled: true });
      }
    });
  });
}

// ==========================================
// VISUELLER LINK-PICKER (MIT NAVIGIEREN-MODUS & WILL-DOWNLOAD-ABFANGNETZ)
// ==========================================
export function openVisualLinkPicker(url: string, knownVersion = ''): Promise<VisualLinkPickerResult> {
  return new Promise((resolve) => {
    const partition = `picker-${Date.now()}`;
    const pickerSession = session.fromPartition(partition);

    const win = new BrowserWindow({
      width: 1200,
      height: 800,
      title: 'Download-Button auswählen',
      autoHideMenuBar: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true, partition },
    });

    let isResolved = false;

    const finish = (payload: VisualLinkPickerResult): void => {
      if (isResolved) return;
      isResolved = true;
      if (!win.isDestroyed()) win.close();
      resolve(payload);
    };

    // Abfangnetz: Wenn ein JS-Button trotz Blockade einen Download startet,
    // brechen wir den Download SOFORT ab und uebernehmen die echte Ziel-URL!
    const onWillDownload = (_dlEvent: Electron.Event, item: DownloadItem): void => {
      const interceptedUrl = item.getURL();
      item.cancel();

      let suggestedUrl = interceptedUrl;
      let usedTemplate = false;
      if (knownVersion && interceptedUrl.includes(knownVersion)) {
        suggestedUrl = interceptedUrl.split(knownVersion).join('{version}');
        usedTemplate = true;
      }

      finish({
        success: true,
        mode: usedTemplate ? 'template' : 'direct-intercept',
        url: suggestedUrl,
        prefix: '',
        suffix: '',
        interceptedOriginal: interceptedUrl,
      });
    };

    pickerSession.on('will-download', onWillDownload);
    win.loadURL(url);

    win.webContents.on('dom-ready', async () => {
      if (isResolved) return;
      try {
        const code = `
          if (!document.getElementById('sk-link-overlay-box')) {
            new Promise((resolveJS) => {
              let pickMode = true;

              const div = document.createElement('div');
              div.id = 'sk-link-overlay-box';
              div.style.cssText = 'position:fixed; top:16px; left:50%; transform:translateX(-50%); background:#1e1e2e; color:#cdd6f4; padding:12px 18px; border:2px solid #89b4fa; border-radius:10px; z-index:2147483647; font-family:system-ui,sans-serif; box-shadow:0 10px 30px rgba(0,0,0,0.8); display:flex; align-items:center; gap:14px;';
              div.innerHTML = \`
                <span id="sk-picker-hint" style="font-size:14px; font-weight:600;">🎯 Klicke jetzt auf den Download-Button / Link</span>
                <button id="sk-toggle-mode" style="background:#313244; color:#cdd6f4; border:1px solid #585b70; padding:6px 12px; border-radius:6px; cursor:pointer; font-size:13px;">🖱️ Navigieren (z.B. Cookie-Banner)</button>
              \`;
              document.body.appendChild(div);

              const toggleBtn = document.getElementById('sk-toggle-mode');
              const hint = document.getElementById('sk-picker-hint');

              toggleBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                pickMode = !pickMode;
                if (pickMode) {
                  hint.textContent = '🎯 Klicke jetzt auf den Download-Button / Link';
                  toggleBtn.textContent = '🖱️ Navigieren (z.B. Cookie-Banner)';
                  div.style.borderColor = '#89b4fa';
                } else {
                  hint.textContent = '🖱️ Navigations-Modus aktiv (Cookie-Banner wegklicken etc.)';
                  toggleBtn.textContent = '🎯 Wieder Button erfassen';
                  div.style.borderColor = '#f9e2af';
                }
              });

              const blockEarly = (e) => {
                if (!pickMode || e.target.closest('#sk-link-overlay-box')) return;
                const link = e.target.closest('a[href]');
                if (link) {
                  e.preventDefault();
                  e.stopImmediatePropagation();
                }
              };

              document.addEventListener('pointerdown', blockEarly, { capture: true });
              document.addEventListener('mousedown', blockEarly, { capture: true });

              document.addEventListener('click', (e) => {
                if (!pickMode || e.target.closest('#sk-link-overlay-box')) return;
                const link = e.target.closest('a[href]');
                const href = link ? link.getAttribute('href') : null;

                // Normales <a href="..."> -> dynamisches Prefix/Suffix extrahieren
                if (link && href && !href.startsWith('#') && !href.startsWith('javascript:')) {
                  e.preventDefault();
                  e.stopImmediatePropagation();

                  div.remove();
                  const markerStr = 'SK_TEMP_HREF_MARKER';
                  link.setAttribute('href', markerStr);
                  const fullHtml = document.body.innerHTML;
                  const mIdx = fullHtml.indexOf(markerStr);

                  let prefix = '';
                  let suffix = '';
                  if (mIdx !== -1) {
                    prefix = fullHtml.substring(Math.max(0, mIdx - 50), mIdx);
                    suffix = fullHtml.substring(mIdx + markerStr.length, mIdx + markerStr.length + 30);
                  }

                  link.setAttribute('href', href);
                  resolveJS({ success: true, mode: 'html-link', url: window.location.href, prefix, suffix });
                }
                // Wenn es ein <button> ohne href ist, lassen wir das Klick-Event durch ->
                // Electrons will-download Abfangnetz faengt die echte URL sauber ab!
              }, { capture: true });
            });
          }
        `;
        const rawResult: unknown = await win.webContents.executeJavaScript(code);
        const result = toRecordObject(rawResult);
        if (result.success) {
          finish({
            success: true,
            mode: 'html-link',
            url: typeof result.url === 'string' ? result.url : '',
            prefix: typeof result.prefix === 'string' ? result.prefix : '',
            suffix: typeof result.suffix === 'string' ? result.suffix : '',
          });
        }
      } catch {
        // Navigation laeuft
      }
    });

    win.on('closed', () => {
      pickerSession.off('will-download', onWillDownload);
      if (!isResolved) {
        isResolved = true;
        resolve({ success: false, canceled: true });
      }
    });
  });
}

// ==========================================
// DOWNLOAD INS ARCHIV (AUTO-BENENNUNG, SHA256, ABBRECHBAR)
// ==========================================
async function resolveDownloadUrl(
  item: CatalogItem,
  signal: AbortSignal | null,
  { version = '' }: { version?: string } = {}
): Promise<ResolvedDownloadTarget> {
  // 1. Winget liefert immer die frischeste direkte Installer-URL + SHA256
  const resolvedWingetId = getEffectiveWingetId(item);
  const pinnedPm = normalizeProviderId(item.pinnedProvider || '');
  const wingetAllowed = !pinnedPm || pinnedPm === 'winget';
  const itemDownloadUrl = getOptionalString(item, 'downloadUrl');
  if (
    wingetAllowed &&
    resolvedWingetId &&
    (item.webSourceType === 'winget' ||
      item.packageManager === 'winget' ||
      (!itemDownloadUrl && item.webSourceType !== 'github' && item.webSourceType !== 'web'))
  ) {
    const wg = await fetchWingetInfo(resolvedWingetId, signal, version);
    if (!wg.success || !wg.downloadUrl) {
      throw new Error(wg.error || 'Winget liefert keine direkte Download-URL.');
    }
    return { url: wg.downloadUrl, version: wg.version || '', sha256: wg.sha256 || '' };
  }

  // 2. GitHub ohne manuelle Download-URL (oder mit Release-Link): Asset direkt ermitteln
  if (
    item.webSourceType === 'github' &&
    item.webVersionUrl &&
    (!itemDownloadUrl || itemDownloadUrl.includes('/releases'))
  ) {
    const gh = await fetchGitHubRelease(item.webVersionUrl, getOptionalString(item, 'githubAssetPattern'), signal);
    if (gh.success && gh.downloadUrl) {
      return { url: gh.downloadUrl, version: gh.version || '', sha256: '' };
    }
  }

  let finalUrl = itemDownloadUrl;
  if (!finalUrl) throw new Error('Keine Download-URL hinterlegt.');

  // 3. URL-Vorlage mit {version} aufloesen
  if (finalUrl.includes('{version}') && item.webVersion) {
    finalUrl = finalUrl.split('{version}').join(item.webVersion);
  }

  // 4. Dynamische Link-Extraktion per Prefix/Suffix (mit BrowserWindow-Fallback)
  const dlPrefix = getOptionalString(item, 'dlPrefix');
  const dlSuffix = getOptionalString(item, 'dlSuffix');
  if (dlPrefix) {
    let extracted: string | null = null;
    try {
      const res = await fetch(finalUrl, { headers: { 'User-Agent': USER_AGENT }, signal });
      if (res.ok) {
        const html = await res.text();
        extracted = extractLinkFromHtml(html, dlPrefix, dlSuffix);
      }
    } catch (fetchErr: unknown) {
      if (isAbortError(fetchErr)) throw fetchErr;
    }

    if (!extracted && !signal?.aborted) {
      const renderedHtml = await fetchRenderedBodyHtml(finalUrl, { signal });
      if (renderedHtml) {
        extracted = extractLinkFromHtml(renderedHtml, dlPrefix, dlSuffix);
      }
    }

    if (!extracted) {
      throw new Error('Download-Link konnte auf der Webseite nicht mehr gefunden werden.');
    }
    finalUrl = new URL(extracted, finalUrl).href;
  }

  return { url: finalUrl, version: item.webVersion || '', sha256: '' };
}

async function computeSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export async function downloadWebUpdate(
  item: CatalogItem,
  {
    saveIntoLastFolder = false,
    useJob = true,
    signal = null,
    onProgress = null,
    version = '',
  }: DownloadWebUpdateOptions = {}
): Promise<DownloadWebUpdateResult> {
  const cfg = getConfig();
  if (!hasConfiguredArchive(cfg)) {
    return {
      success: false,
      error: t('toasts.noArchiveConfigured'),
    };
  }
  const targetSoftwareDir = resolveBestArchivePath(item, {
    archiveRoots: cfg.absArchivePaths,
    pathExists: (p) => fs.existsSync(p),
  });
  if (!targetSoftwareDir) {
    return {
      success: false,
      error: 'Kein erreichbarer Archiv-Pfad für diese Software verfügbar (Archiv-Quelle offline).',
    };
  }
  const baseTargetDir = saveIntoLastFolder ? path.join(targetSoftwareDir, '_last') : targetSoftwareDir;
  if (!fs.existsSync(baseTargetDir)) fs.mkdirSync(baseTargetDir, { recursive: true });

  const softwareName = String(item.name || 'Software');
  let partFilePath: string | null = null;
  let activeDownloadItem: DownloadItem | null = null;
  let activeBrowserWin: BrowserWindow | null = null;

  const cleanupOnAbort = (): void => {
    if (activeDownloadItem) {
      try {
        activeDownloadItem.cancel();
      } catch {
        // Ignorieren
      }
    }
    if (activeBrowserWin && !activeBrowserWin.isDestroyed()) {
      try {
        activeBrowserWin.close();
      } catch {
        // Ignorieren
      }
    }
    if (partFilePath && fs.existsSync(partFilePath)) {
      try {
        fs.unlinkSync(partFilePath);
      } catch {
        // Ignorieren
      }
    }
  };

  let job: JobHandle | null = null;
  if (useJob) {
    job = createJob({
      type: 'web-download',
      title: `Download: ${softwareName}`,
      dedupeKey: `dl:${String(item.id || softwareName)}`,
      cancelable: true,
      onCancel: cleanupOnAbort,
    });
    if (!job) return { success: false, alreadyRunning: true };
  }

  const activeSignal = job ? job.signal : signal;
  const reportProgress = (pct: number | null, detail: string): void => {
    job?.update(pct, detail);
    onProgress?.(pct, detail);
  };

  const onExternalAbort = !useJob && activeSignal ? () => cleanupOnAbort() : null;
  if (onExternalAbort && activeSignal) {
    if (activeSignal.aborted) {
      cleanupOnAbort();
      return { success: false, canceled: true };
    }
    activeSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    reportProgress(2, 'Ermittle Download-Link...');
    const resolved = await resolveDownloadUrl(item, activeSignal, { version });
    const finalUrl = resolved.url;
    const knownVersion = resolved.version || item.webVersion || '';

    const urlExt = finalUrl.split('?')[0].toLowerCase().split('.').pop() || '';
    const isDirect = DIRECT_EXTS.has(urlExt) || item.webSourceType === 'winget' || item.packageManager === 'winget';

    if (isDirect) {
      const rawName = decodeURIComponent(finalUrl.split('/').pop()?.split('?')[0] || 'setup.exe');
      const suggestedName = buildArchiveFilename({
        softwareName,
        version: knownVersion,
        originalFilename: rawName,
        pattern: cfg.filenamePattern,
        keepIfVersionPresent: cfg.keepOriginalNameIfVersioned,
      });

      let finalPath = path.join(baseTargetDir, suggestedName);

      // Nur fragen, wenn der Nutzer explizit den Speichern-Dialog aktiviert hat
      if (cfg.askSaveDialog || !cfg.autoSaveDownloads) {
        const { canceled, filePath } = await dialog.showSaveDialog({
          title: 'Update im Archiv speichern',
          defaultPath: finalPath,
        });
        if (canceled || !filePath) {
          job?.finish('canceled', 'Speichern abgebrochen.', { autoRemoveMs: 1500 });
          return { success: false, canceled: true };
        }
        finalPath = filePath;
      }

      partFilePath = `${finalPath}.part`;
      reportProgress(5, `Lade ${path.basename(finalPath)}...`);

      const res = await fetch(finalUrl, {
        redirect: 'follow',
        headers: { 'User-Agent': USER_AGENT },
        signal: activeSignal,
      });
      if (!res.ok) throw new Error(`HTTP Fehler ${res.status}`);
      if (!res.body) throw new Error('Leere Server-Antwort beim Download.');

      const total = parseInt(res.headers.get('content-length') || '0', 10);
      let received = 0;

      const fileStream = fs.createWriteStream(partFilePath);
      const reader = res.body.getReader();
      try {
        while (true) {
          if (activeSignal?.aborted) {
            await reader.cancel().catch(() => {});
            throw new DOMException('Aborted', 'AbortError');
          }
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          fileStream.write(value);
          received += value.length;
          const pct = total > 0 ? Math.round((received / total) * 100) : null;
          reportProgress(pct, `Lade ${path.basename(finalPath)} (${(received / 1024 / 1024).toFixed(1)} MB)...`);
        }
        await new Promise<void>((resolveEnd) => fileStream.end(() => resolveEnd()));
      } catch (streamErr: unknown) {
        fileStream.destroy();
        if (fs.existsSync(partFilePath)) fs.unlinkSync(partFilePath);
        throw streamErr;
      } finally {
        reader.releaseLock();
      }

      // Optional: SHA-256 Pruefung (bei Winget)
      if (resolved.sha256) {
        reportProgress(96, 'Prüfe SHA-256 Prüfsumme...');
        const actualHash = await computeSha256(partFilePath);
        if (actualHash !== resolved.sha256) {
          fs.unlinkSync(partFilePath);
          throw new Error('SHA-256 Prüfsumme stimmt nicht überein! Datei wurde aus Sicherheitsgründen verworfen.');
        }
      }

      // Fallback-Auto-Benennung, wenn vorher keine Version bekannt war
      let targetFinalPath = finalPath;
      if (!knownVersion && /\.(exe|msi)$/i.test(finalPath)) {
        const detectedVer = await getFileVersion(partFilePath);
        if (detectedVer) {
          const renamed = buildArchiveFilename({
            softwareName,
            version: detectedVer,
            originalFilename: path.basename(finalPath),
            pattern: cfg.filenamePattern,
            keepIfVersionPresent: cfg.keepOriginalNameIfVersioned,
          });
          targetFinalPath = path.join(path.dirname(finalPath), renamed);
        }
      }

      if (fs.existsSync(targetFinalPath)) fs.unlinkSync(targetFinalPath);
      fs.renameSync(partFilePath, targetFinalPath);
      partFilePath = null;

      // Verifizierten SHA-256-Hash in _metadata/meta.json persistieren (fuer spaetere Ausfuehrungspruefung)
      if (resolved.sha256) {
        const metaPath = path.join(targetSoftwareDir, '_metadata', 'meta.json');
        if (fs.existsSync(metaPath) || fs.existsSync(`${metaPath}.bak`)) {
          try {
            const readRes = readJsonWithBackupSync<Record<string, unknown>>(metaPath, {
              fallback: { schemaVersion: SCHEMA_VERSIONS.meta, name: softwareName },
              validator: (parsed) => validateMetaJson(parsed, softwareName),
            });
            const meta: Record<string, unknown> = { ...(readRes.data || {}), schemaVersion: SCHEMA_VERSIONS.meta };
            const existingHashes: Record<string, string> = {};
            if (meta.fileHashes && typeof meta.fileHashes === 'object' && !Array.isArray(meta.fileHashes)) {
              for (const [fileName, hashVal] of Object.entries(meta.fileHashes as Record<string, unknown>)) {
                if (typeof hashVal === 'string') existingHashes[fileName] = hashVal;
              }
            }
            existingHashes[path.basename(targetFinalPath)] = resolved.sha256.toLowerCase();
            meta.fileHashes = existingHashes;
            writeJsonAtomicSync(metaPath, meta);
          } catch (e: unknown) {
            console.warn(`Konnte SHA-256-Hash nicht in meta.json speichern (${softwareName}):`, e);
          }
        }
      }

      reportProgress(99, 'Aktualisiere Katalogeintrag...');
      await scanSingleFolder(targetSoftwareDir);
      job?.finish('done', `Gespeichert: ${path.basename(targetFinalPath)}`);
      return { success: true, filePath: targetFinalPath, version: knownVersion };
    }

    // Fall 2: In-App Browser (mit komplett isolierter Session -> kein Listener-Leak!)
    return await new Promise<DownloadWebUpdateResult>((resolve) => {
      const partition = `dl-${Date.now()}`;
      const dlSession = session.fromPartition(partition);
      const dlWin = new BrowserWindow({
        width: 1050,
        height: 760,
        title: `Download: ${softwareName} (Bitte auf Herunterladen klicken)`,
        autoHideMenuBar: true,
        webPreferences: { nodeIntegration: false, contextIsolation: true, partition },
      });
      activeBrowserWin = dlWin;

      let settled = false;
      const done = (res: DownloadWebUpdateResult): void => {
        if (settled) return;
        settled = true;
        dlSession.off('will-download', onWillDownload);
        activeBrowserWin = null;
        if (!dlWin.isDestroyed()) dlWin.close();
        resolve(res);
      };

      const onWillDownload = (_dlEvent: Electron.Event, dlItem: DownloadItem): void => {
        activeDownloadItem = dlItem;
        const suggested = buildArchiveFilename({
          softwareName,
          version: knownVersion,
          originalFilename: dlItem.getFilename(),
          pattern: cfg.filenamePattern,
          keepIfVersionPresent: cfg.keepOriginalNameIfVersioned,
        });
        const targetPath = path.join(baseTargetDir, suggested);

        if (cfg.autoSaveDownloads && !cfg.askSaveDialog) {
          dlItem.setSavePath(targetPath);
        } else {
          dlItem.setSaveDialogOptions({
            title: 'Update im Archiv speichern',
            defaultPath: targetPath,
          });
        }

        dlItem.on('updated', (_ev, state) => {
          if (state === 'progressing') {
            const total = dlItem.getTotalBytes();
            const rec = dlItem.getReceivedBytes();
            const pct = total > 0 ? Math.round((rec / total) * 100) : null;
            reportProgress(pct, `Lade ${suggested}...`);
          }
        });

        dlItem.once('done', async (_ev, state) => {
          if (state === 'completed') {
            const savedPath = dlItem.getSavePath();
            reportProgress(99, 'Aktualisiere Katalogeintrag...');
            await scanSingleFolder(targetSoftwareDir);
            job?.finish('done', `Gespeichert: ${path.basename(savedPath)}`);
            done({ success: true, filePath: savedPath, version: knownVersion });
          } else {
            job?.finish('canceled', `Download abgebrochen (${state})`, { autoRemoveMs: 2500 });
            done({ success: false, canceled: state === 'cancelled', error: `Download-Status: ${state}` });
          }
        });
      };

      dlSession.on('will-download', onWillDownload);
      dlWin.loadURL(finalUrl);
      dlWin.on('closed', () => {
        if (!settled) {
          job?.finish('canceled', 'Browser-Fenster geschlossen.', { autoRemoveMs: 1500 });
          done({ success: false, canceled: true });
        }
      });
    });
  } catch (e: unknown) {
    if (isAbortError(e) || activeSignal?.aborted) {
      return { success: false, canceled: true };
    }
    const errMsg = getErrorMessage(e, 'Download fehlgeschlagen.');
    job?.finish('error', errMsg, { autoRemoveMs: 6000 });
    return { success: false, error: errMsg };
  } finally {
    if (onExternalAbort && activeSignal) {
      activeSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

// ==========================================
// AUTO-FILL SOFTWARE-DETAILS (WINGET / GITHUB / WEB)
// ==========================================
export async function fetchSoftwareMetadata({
  sourceType = '',
  packageManager = '',
  packageId = '',
  wingetId = '',
  url = '',
}: SoftwareMetadataParams): Promise<SoftwareMetadataResult> {
  try {
    const resolvedPm = String(packageManager || '')
      .trim()
      .toLowerCase();
    const resolvedPkgId = String(packageId || '').trim();
    const resolvedWingetId = getEffectiveWingetId({ packageManager, packageId, wingetId });
    const hasGenericProvider = Boolean(
      resolvedPm && resolvedPm !== 'winget' && resolvedPm !== 'archive' && resolvedPkgId
    );
    const effective =
      sourceType ||
      (resolvedWingetId
        ? 'winget'
        : hasGenericProvider
          ? 'provider'
          : url?.toLowerCase().includes('github.com')
            ? 'github'
            : url
              ? 'web'
              : 'none');

    if (effective === 'winget' || (effective === 'provider' && resolvedPm === 'winget')) {
      const targetWingetId = resolvedWingetId || resolvedPkgId;
      if (!targetWingetId) return { success: false, error: 'Bitte zuerst eine Winget-ID auswählen.' };
      const res = await wingetProvider.show(targetWingetId, { preferGerman: true });
      if (!res.success || !res.package) return { success: false, error: res.error || 'Winget-Paket nicht gefunden.' };

      const p = res.package;
      const links: Record<string, string> = {};
      if (p.homepage) links.Homepage = p.homepage;
      if (p.releaseNotesUrl) links.Changelog = p.releaseNotesUrl;

      return {
        success: true,
        sourceLabel: p.locale === 'de-DE' ? 'Winget (Deutsch)' : 'Winget (Standard/EN)',
        metadata: {
          name: p.name || '',
          description: p.description || '',
          tags: (p.tags || []).slice(0, 10),
          links,
          version: p.version || '',
        },
      };
    }

    if (effective === 'provider') {
      if (!resolvedPm || !resolvedPkgId) {
        return { success: false, error: 'Bitte zuerst einen Paketmanager und eine Paket-ID auswaehlen.' };
      }
      const prov = getProvider(resolvedPm);
      if (!prov?.capabilities?.show || typeof prov.show !== 'function') {
        return { success: false, error: `Provider "${resolvedPm}" unterstuetzt keinen Metadaten-Abruf.` };
      }
      const res = await prov.show(resolvedPkgId, { preferGerman: true });
      if (!res.success || !res.package) {
        return { success: false, error: res.error || `Paket "${resolvedPkgId}" nicht gefunden.` };
      }

      const p = res.package;
      const links: Record<string, string> = {};
      if (p.homepage) links.Homepage = p.homepage;
      if (p.repositoryUrl && p.repositoryUrl !== p.homepage) links.Repository = p.repositoryUrl;
      if (p.releaseNotesUrl) links.Changelog = p.releaseNotesUrl;

      return {
        success: true,
        sourceLabel: prov.name || resolvedPm,
        metadata: {
          name: p.name || '',
          description: p.description || p.shortDescription || '',
          tags: (p.tags || []).slice(0, 10),
          links,
          version: p.version || '',
        },
      };
    }

    if (effective === 'github') {
      const repoMatch = url?.match(/github\.com\/([^/]+\/[^/?#]+)/i);
      if (!repoMatch) return { success: false, error: 'Bitte eine gültige GitHub-Repository-URL angeben.' };
      const repo = repoMatch[1].replace(/\.git$/i, '');

      const res = await fetch(`https://api.github.com/repos/${repo}`, {
        headers: { 'User-Agent': 'SoftwareKatalogApp' },
      });
      if (!res.ok) return { success: false, error: `GitHub API Fehler (${res.status})` };

      const rawData: unknown = await res.json();
      const data = toRecordObject(rawData) as GitHubRepoPayload;
      const links: Record<string, string> = {};
      if (typeof data.html_url === 'string' && data.html_url) links.GitHub = data.html_url;
      if (typeof data.homepage === 'string' && data.homepage) links.Homepage = data.homepage;

      const topics = Array.isArray(data.topics)
        ? data.topics.filter((t): t is string => typeof t === 'string').slice(0, 10)
        : [];

      return {
        success: true,
        sourceLabel: 'GitHub Repository',
        metadata: {
          name: typeof data.name === 'string' ? data.name : '',
          description: typeof data.description === 'string' ? data.description : '',
          tags: topics,
          links,
          version: '',
        },
      };
    }

    if (effective === 'web' && url) {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
      if (!res.ok) return { success: false, error: `Webseite nicht erreichbar (HTTP ${res.status})` };
      const html = await res.text();

      const ogDesc = html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i)?.[1];
      const metaDesc = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)?.[1];
      const desc = (ogDesc || metaDesc || '').trim();

      const links: Record<string, string> = { Webseite: new URL(url).origin };

      return {
        success: true,
        sourceLabel: 'Webseite (Meta-Tags)',
        metadata: {
          name: '',
          description: desc,
          tags: [],
          links,
          version: '',
        },
      };
    }

    return {
      success: false,
      error: 'Bitte zuerst im Tab "Online-Updates" eine Quelle (Winget, GitHub oder Webseite) wählen.',
    };
  } catch (e: unknown) {
    return { success: false, error: getErrorMessage(e, 'Metadaten konnten nicht abgerufen werden.') };
  }
}

// ==========================================
// CHANGELOGS ("WAS IST NEU?") MIT RAM-CACHE
// ==========================================
const changelogCache = new Map<string, { ts: number; data: ChangelogResult }>();
const CHANGELOG_TTL_MS = 30 * 60 * 1000;

export async function fetchChangelog(item: CatalogItem): Promise<ChangelogResult> {
  const resolvedPm = String(item.packageManager || '')
    .trim()
    .toLowerCase();
  const resolvedPkgId = String(item.packageId || '').trim();
  const resolvedWingetId = getEffectiveWingetId(item);
  const sourceType =
    item.webSourceType && item.webSourceType !== 'none'
      ? item.webSourceType
      : resolvedWingetId
        ? 'winget'
        : resolvedPm && resolvedPm !== 'archive' && resolvedPkgId
          ? 'provider'
          : item.webVersionUrl?.toLowerCase().includes('github.com')
            ? 'github'
            : 'none';

  const cacheKey = `${String(item.id || '')}:${sourceType}:${resolvedPm}:${resolvedWingetId || resolvedPkgId || item.webVersionUrl || ''}`;
  const cached = changelogCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CHANGELOG_TTL_MS) {
    return cached.data;
  }

  try {
    let payload: ChangelogResult = { success: false, error: 'Für diese Quelle sind keine Changelogs verfügbar.' };

    if (sourceType === 'github' && item.webVersionUrl) {
      const repoMatch = item.webVersionUrl.match(/github\.com\/([^/]+\/[^/?#]+)/i);
      if (repoMatch) {
        const repo = repoMatch[1].replace(/\.git$/i, '');
        const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=8`, {
          headers: { 'User-Agent': 'SoftwareKatalogApp' },
        });
        if (!res.ok) return { success: false, error: `GitHub API Fehler (${res.status})` };

        const releases: unknown = await res.json();
        const entries = mapGitHubReleaseEntries(releases);

        payload = {
          success: true,
          source: 'GitHub Releases',
          entries,
          externalUrl: `https://github.com/${repo}/releases`,
        };
      }
    } else if (sourceType === 'winget' && resolvedWingetId) {
      const res = await wingetProvider.show(resolvedWingetId, { preferGerman: true });
      if (!res.success || !res.package) return { success: false, error: res.error || 'Winget-Paket nicht gefunden.' };

      const p = res.package;
      const version = p.version || '';
      const entries: ChangelogEntry[] =
        p.releaseNotes || p.releaseNotesUrl
          ? [
              {
                version,
                title: `Version ${version}`,
                date: '',
                body: p.releaseNotes || 'Kein direkter Text hinterlegt - nutze den externen Changelog-Link.',
                url: p.releaseNotesUrl || '',
                prerelease: false,
              },
            ]
          : [];

      payload = {
        success: true,
        source: p.locale === 'de-DE' ? 'Winget (Deutsch)' : 'Winget',
        entries,
        externalUrl: p.releaseNotesUrl || p.homepage || '',
      };
    } else if (sourceType === 'provider' && resolvedPm && resolvedPkgId) {
      const prov = getProvider(resolvedPm);
      if (prov?.capabilities?.show && typeof prov.show === 'function') {
        const res = await prov.show(resolvedPkgId, { preferGerman: true });
        if (!res.success || !res.package) {
          return { success: false, error: res.error || 'Paketinformationen konnten nicht geladen werden.' };
        }
        const p = res.package;
        const repoUrl = String(p.repositoryUrl || p.homepage || '').trim();
        const ghMatch = repoUrl.match(/github\.com\/([^/]+\/[^/?#]+)/i);
        if (ghMatch && !p.releaseNotes) {
          const repo = ghMatch[1].replace(/\.git$/i, '');
          const ghRes = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=8`, {
            headers: { 'User-Agent': 'SoftwareKatalogApp' },
          });
          if (ghRes.ok) {
            const releases: unknown = await ghRes.json();
            const entries = mapGitHubReleaseEntries(releases);
            payload = {
              success: true,
              source: `${prov.name || resolvedPm} / GitHub`,
              entries,
              externalUrl: `https://github.com/${repo}/releases`,
            };
          }
        }
        if (!payload.success) {
          const entries: ChangelogEntry[] =
            p.releaseNotes || p.releaseNotesUrl
              ? [
                  {
                    version: p.version || '',
                    title: p.version ? `Version ${p.version}` : p.name || resolvedPkgId,
                    date: p.releaseDate || '',
                    body: p.releaseNotes || 'Kein direkter Text hinterlegt - nutze den externen Changelog-Link.',
                    url: p.releaseNotesUrl || '',
                    prerelease: false,
                  },
                ]
              : [];
          payload = {
            success: true,
            source: prov.name || resolvedPm,
            entries,
            externalUrl: p.releaseNotesUrl || p.repositoryUrl || p.homepage || '',
          };
        }
      }
    }

    if (payload.success) {
      changelogCache.set(cacheKey, { ts: Date.now(), data: payload });
    }
    return payload;
  } catch (e: unknown) {
    return { success: false, error: getErrorMessage(e, 'Changelog konnte nicht geladen werden.') };
  }
}
