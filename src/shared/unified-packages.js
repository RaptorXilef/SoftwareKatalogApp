import { resolvePackageIcon } from './icon-logic.js';
import { findMatchingIgnoreRule } from './ignore-logic.js';
import { isIdLikeDisplayName } from './installed-merger.js';
import {
  deriveManualBindingsFromItem,
  hasProductEditionOrTrackConflict,
  mergeProviderBindings,
  normalizeRejectedBindings,
  resolveActiveUpdateProvider,
} from './multi-provider-logic.js';
import { evaluatePackagePolicy } from './policy-logic.js';
import {
  DEFAULT_MULTI_PROVIDER_STRATEGY,
  DEFAULT_STRICT_ORIGIN_LOCK,
  normalizeProviderId,
} from './provider-lifecycle-logic.js';
import { compareVersions, extractVersion } from './version.js';

const GENERIC_DIRS = new Set([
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

export const PROVIDER_DISPLAY_META = Object.freeze({
  archive: { id: 'archive', label: 'Archiv', badgeClass: 'is-archive' },
  winget: { id: 'winget', label: 'Winget', badgeClass: 'is-winget' },
  scoop: { id: 'scoop', label: 'Scoop', badgeClass: 'is-scoop' },
  chocolatey: { id: 'chocolatey', label: 'Chocolatey', badgeClass: 'is-chocolatey' },
  msstore: { id: 'msstore', label: 'MS Store', badgeClass: 'is-msstore' },
  msi: { id: 'msi', label: 'MSI', badgeClass: 'is-msi' },
  npm: { id: 'npm', label: 'npm', badgeClass: 'is-npm' },
  bun: { id: 'bun', label: 'Bun', badgeClass: 'is-bun' },
  nvm: { id: 'nvm', label: 'NVM', badgeClass: 'is-nvm' },
  pnpm: { id: 'pnpm', label: 'pnpm', badgeClass: 'is-pnpm' },
  yarn: { id: 'yarn', label: 'Yarn', badgeClass: 'is-yarn' },
  composer: { id: 'composer', label: 'Composer', badgeClass: 'is-composer' },
  pip: { id: 'pip', label: 'pip', badgeClass: 'is-pip' },
  uv: { id: 'uv', label: 'uv tool', badgeClass: 'is-uv' },
  cargo: { id: 'cargo', label: 'Cargo', badgeClass: 'is-cargo' },
  vcpkg: { id: 'vcpkg', label: 'vcpkg', badgeClass: 'is-vcpkg' },
  dotnet: { id: 'dotnet', label: '.NET Tools', badgeClass: 'is-dotnet' },
  pwsh7: { id: 'pwsh7', label: 'PowerShell 7', badgeClass: 'is-pwsh7' },
  pwsh5: { id: 'pwsh5', label: 'PowerShell 5.1', badgeClass: 'is-pwsh5' },
});

/**
 * Liefert Anzeigelabel und CSS-Modifier-Klasse für einen Paket-Provider.
 * @param {unknown} providerId
 * @param {Array<Record<string, any>>} [providersList]
 * @returns {{ id: string, label: string, badgeClass: string } | null}
 */
export function getProviderBadgeInfo(providerId, providersList = []) {
  const cleanId = String(providerId || '')
    .trim()
    .toLowerCase();
  if (!cleanId) return null;

  const meta = PROVIDER_DISPLAY_META[cleanId];
  const dynamicProvider = Array.isArray(providersList)
    ? providersList.find((p) => String(p?.id || '').toLowerCase() === cleanId)
    : null;

  return {
    id: cleanId,
    label: dynamicProvider?.name || meta?.label || cleanId,
    badgeClass: meta?.badgeClass || `is-${cleanId}`,
  };
}

/**
 * Prüft, ob ein vereinheitlichtes Paket dem gewählten Herkunfts-/Provider-Filter entspricht.
 * @param {Record<string, any> | null | undefined} item
 * @param {unknown} filterId
 * @returns {boolean}
 */
export function matchesProviderFilter(item, filterId) {
  if (!item) return false;
  const cleanFilter = String(filterId || 'all')
    .trim()
    .toLowerCase();
  if (!cleanFilter || cleanFilter === 'all') return true;
  if (cleanFilter === 'in-archive') return Boolean(item.inArchive);
  if (cleanFilter === 'not-in-archive') return item.origin === 'pc';

  const targetPm = cleanFilter.startsWith('provider:') ? cleanFilter.slice(9) : cleanFilter;
  if (!targetPm) return true;
  if (targetPm === 'archive') return Boolean(item.inArchive);

  const itemPm = String(item.packageManager || (item.wingetId ? 'winget' : ''))
    .trim()
    .toLowerCase();
  return itemPm === targetPm;
}

export function getBaseName(filePath) {
  if (!filePath) return '';
  return String(filePath).split('\\').pop().split('/').pop();
}

function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]+/g, ' ')
    .trim();
}

function stripVersionSuffix(name) {
  return String(name || '')
    .replace(/\s+\(?(?:x64|x86|64-bit|32-bit|current user|user)\)?/gi, '')
    .replace(/\s+v?\d+(?:\.\d+)+.*$/i, '')
    .trim();
}

function normalizeWinPath(rawPath) {
  if (!rawPath) return '';
  return String(rawPath)
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/,-?\d+$/, '')
    .trim()
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase();
}

function extractInstallDir(rawPath) {
  const norm = normalizeWinPath(rawPath);
  if (!norm) return '';
  if (/\.(exe|ico|dll|bat|cmd|lnk|ps1|msi)$/i.test(norm)) {
    const idx = norm.lastIndexOf('\\');
    return idx > 0 ? norm.slice(0, idx) : '';
  }
  return norm;
}

function isGenericSystemDir(dir) {
  if (!dir) return true;
  if (GENERIC_DIRS.has(dir)) return true;
  if (/^[a-z]:$/.test(dir)) return true;
  if (/\\appdata\\(local|roaming|local\\programs)$/.test(dir)) return true;
  return false;
}

function extractExeFromCommand(cmd) {
  const raw = String(cmd || '').trim();
  if (!raw) return '';
  const quotedMatch = raw.match(/^"([^"]+\.exe)"/i);
  if (quotedMatch) return quotedMatch[1];
  const exeMatch = raw.match(/^([a-z]:\\[^"]*?\.exe)\b/i);
  return exeMatch ? exeMatch[1] : '';
}

function collectPaths(rawEntries) {
  const files = new Set();
  const dirs = new Set();

  for (const raw of rawEntries) {
    const norm = normalizeWinPath(raw);
    if (!norm) continue;
    if (/\.(exe|bat|cmd|ps1)$/i.test(norm)) {
      files.add(norm);
    }
    const dir = extractInstallDir(norm);
    if (dir && !isGenericSystemDir(dir)) {
      dirs.add(dir);
    }
  }

  return { files, dirs };
}

function collectArchivePaths(item) {
  return collectPaths([item.validInstallPath, ...(item.autoPaths || []), ...(item.installPaths || [])]);
}

function collectPcAppPaths(pcApp) {
  return collectPaths([pcApp.displayIcon, pcApp.installLocation, extractExeFromCommand(pcApp.uninstallString)]);
}

function pathsMatch(archivePaths, pcPaths) {
  for (const file of archivePaths.files) {
    if (pcPaths.files.has(file)) return true;
  }
  for (const dirA of archivePaths.dirs) {
    for (const dirB of pcPaths.dirs) {
      if (dirA === dirB || dirA.startsWith(`${dirB}\\`) || dirB.startsWith(`${dirA}\\`)) {
        return true;
      }
    }
  }
  return false;
}

function getArchivePackageKey(item) {
  const pm = String(item.packageManager || (item.wingetId ? 'winget' : ''))
    .trim()
    .toLowerCase();
  const pid = String(item.packageId || item.wingetId || '')
    .trim()
    .toLowerCase();
  return pm && pid ? `${pm}:${pid}` : '';
}

function getPcPackageKey(pcApp) {
  const pm = String(pcApp.packageManager || '')
    .trim()
    .toLowerCase();
  const pid = String(pcApp.packageId || '')
    .trim()
    .toLowerCase();
  return pm && pid ? `${pm}:${pid}` : '';
}

function getArchiveNameSet(item) {
  const names = new Set();
  for (const candidate of [item.name, ...(item.searchNames || [])]) {
    const full = normalizeText(candidate);
    const base = normalizeText(stripVersionSuffix(candidate));
    if (full) names.add(full);
    if (base) names.add(base);
  }
  return names;
}

function pickHigherWebVersion(archiveWebVer, pcAvailableVer) {
  const aVer = archiveWebVer ? String(archiveWebVer).trim() : '';
  const pVer = pcAvailableVer ? extractVersion(String(pcAvailableVer)) || String(pcAvailableVer).trim() : '';
  if (aVer && !pVer) return aVer;
  if (!aVer && pVer) return pVer;
  if (!aVer && !pVer) return null;

  const cmp = compareVersions(pVer, aVer, 0);
  return cmp > 0 ? pVer : aVer;
}

function buildPcAppIndex(installedApps) {
  /** @type {Map<string, number[]>} */
  const byArchiveId = new Map();
  /** @type {Map<string, number>} */
  const byKey = new Map();
  /** @type {Map<string, number[]>} */
  const byFile = new Map();
  /** @type {Map<string, number[]>} */
  const byName = new Map();
  /** @type {Array<{ files: Set<string>, dirs: Set<string> }>} */
  const pathsByIdx = new Array(installedApps.length);
  /** @type {number[]} */
  const indicesWithDirs = [];

  const pushIdx = (map, key, idx) => {
    if (!key) return;
    let arr = map.get(key);
    if (!arr) {
      arr = [];
      map.set(key, arr);
    }
    arr.push(idx);
  };

  for (let i = 0; i < installedApps.length; i++) {
    const pcApp = installedApps[i];
    if (!pcApp || typeof pcApp !== 'object') {
      pathsByIdx[i] = { files: new Set(), dirs: new Set() };
      continue;
    }

    if (pcApp.archiveItemId) {
      pushIdx(byArchiveId, pcApp.archiveItemId, i);
    }

    const key = getPcPackageKey(pcApp);
    if (key && !byKey.has(key)) {
      byKey.set(key, i);
    }
    if (Array.isArray(pcApp.providerBindings)) {
      for (const b of pcApp.providerBindings) {
        const bKey =
          b?.provider && b?.packageId ? `${normalizeProviderId(b.provider)}:${String(b.packageId).toLowerCase()}` : '';
        if (bKey && !byKey.has(bKey)) {
          byKey.set(bKey, i);
        }
      }
    }

    const pcPaths = collectPcAppPaths(pcApp);
    pathsByIdx[i] = pcPaths;
    for (const file of pcPaths.files) {
      pushIdx(byFile, file, i);
    }
    if (pcPaths.dirs.size > 0) {
      indicesWithDirs.push(i);
    }

    const pcFull = normalizeText(pcApp.name);
    const pcBase = normalizeText(stripVersionSuffix(pcApp.name));
    if (pcBase) pushIdx(byName, pcBase, i);
    if (pcFull && pcFull !== pcBase) pushIdx(byName, pcFull, i);
  }

  return { byArchiveId, byKey, byFile, byName, pathsByIdx, indicesWithDirs };
}

function findMatchingPcApp(item, itemPaths, installedApps, usedIndices, pcIndex) {
  // 1. Explizite archiveItemId (O(1))
  const byArch = item.id ? pcIndex.byArchiveId.get(item.id) : null;
  if (byArch) {
    for (const idx of byArch) {
      if (!usedIndices.has(idx)) return idx;
    }
  }

  // 2. packageId / wingetId (O(1))
  const itemKey = getArchivePackageKey(item);
  if (itemKey && pcIndex.byKey.has(itemKey)) {
    const idx = pcIndex.byKey.get(itemKey);
    if (!usedIndices.has(idx)) return idx;
  }

  // 3. Installationspfad (exakte Datei O(1), Verzeichnis-Praefix nur ueber vor-normalisierte dirs)
  if (itemPaths.files.size > 0) {
    for (const file of itemPaths.files) {
      const candidates = pcIndex.byFile.get(file);
      if (!candidates) continue;
      for (const idx of candidates) {
        if (!usedIndices.has(idx)) return idx;
      }
    }
  }
  if (itemPaths.dirs.size > 0) {
    for (const idx of pcIndex.indicesWithDirs) {
      if (usedIndices.has(idx)) continue;
      if (pathsMatch(itemPaths, pcIndex.pathsByIdx[idx])) return idx;
    }
  }

  // 4. Normalisierter Name / searchNames (O(1) Lookup + Schutz vor Editions-/Major-Track-Konflikten)
  const archiveNames = getArchiveNameSet(item);
  if (archiveNames.size > 0) {
    let bestIdx = -1;
    for (const nameKey of archiveNames) {
      const candidates = pcIndex.byName.get(nameKey);
      if (!candidates) continue;
      for (const idx of candidates) {
        if (usedIndices.has(idx)) continue;
        if (bestIdx !== -1 && idx >= bestIdx) continue;
        const pcApp = installedApps[idx];
        if (hasProductEditionOrTrackConflict(item.name, pcApp.name)) continue;
        bestIdx = idx;
      }
    }
    if (bestIdx !== -1) return bestIdx;
  }

  return -1;
}

function lookupIconInCache(key, pcIconCache) {
  if (!key || !pcIconCache) return null;
  if (pcIconCache instanceof Map && pcIconCache.has(key)) {
    return pcIconCache.get(key) || null;
  }
  if (typeof pcIconCache === 'object' && !(pcIconCache instanceof Map) && pcIconCache[key]) {
    return pcIconCache[key];
  }
  return null;
}

function resolvePcIcon(pcApp, pcIconCache) {
  return lookupIconInCache(pcApp?.id, pcIconCache) || pcApp?.cachedIconPath || null;
}

/**
 * Führt Archiv-Einträge (`catalogItems`) und erkannte PC-Programme (`installedApps`)
 * zu einer einheitlichen Paketliste mit `origin` ('both' | 'archive' | 'pc') zusammen.
 */
export function buildUnifiedPackages({
  catalogItems = [],
  installedApps = [],
  pcIconCache = null,
  providerPriority = [],
  multiProviderStrategy = DEFAULT_MULTI_PROVIDER_STRATEGY,
  strictOriginLock = DEFAULT_STRICT_ORIGIN_LOCK,
  enabledProviders = null,
  versionCompareDepth = 3,
} = {}) {
  const usedPcIndices = new Set();
  const pcIndex = buildPcAppIndex(installedApps);

  const unified = [];

  for (const item of catalogItems || []) {
    const itemPaths = collectArchivePaths(item);
    const matchIdx = findMatchingPcApp(item, itemPaths, installedApps, usedPcIndices, pcIndex);
    const matchedPc = matchIdx !== -1 ? installedApps[matchIdx] : null;
    if (matchIdx !== -1) usedPcIndices.add(matchIdx);

    const isInstalled = Boolean(matchedPc || item.isInstalled);
    const origin = isInstalled ? 'both' : 'archive';

    const pcVer = matchedPc?.installedVersion
      ? extractVersion(matchedPc.installedVersion) || matchedPc.installedVersion
      : null;
    const installedVersion = pcVer || item.installedVersion || null;

    const rejectedBindings = normalizeRejectedBindings(item.rejectedBindings);
    const manualBindings = deriveManualBindingsFromItem(item);
    const pcBindings = Array.isArray(matchedPc?.providerBindings)
      ? matchedPc.providerBindings
      : matchedPc?.packageManager && matchedPc?.packageId
        ? [
            {
              provider: matchedPc.packageManager,
              packageId: matchedPc.packageId,
              latestVersion: matchedPc.availableVersion || null,
              installedViaThisProvider: true,
              confidence: 1,
              origin: 'installed',
              checkedAt: 0,
            },
          ]
        : [];
    const providerBindings = mergeProviderBindings(
      mergeProviderBindings(manualBindings, item.providerBindings || [], { rejectedBindings }),
      pcBindings,
      { rejectedBindings }
    );

    const customWebSource =
      item.webVersionUrl && (item.webSourceType === 'web' || item.webSourceType === 'github')
        ? { type: item.webSourceType, url: item.webVersionUrl, latestVersion: item.webVersion || null }
        : null;

    const resolution = resolveActiveUpdateProvider({
      bindings: providerBindings,
      installedVersion,
      pinnedProvider: item.pinnedProvider || matchedPc?.pinnedProvider || null,
      customWebSource,
      providerPriority,
      multiProviderStrategy,
      strictOriginLock,
      enabledProviders,
      rejectedBindings,
      versionCompareDepth,
    });

    const resolvedBinding = resolution.activeBinding;
    const resolvedWebVersion =
      resolution.availableVersion || pickHigherWebVersion(item.webVersion, matchedPc?.availableVersion);
    const webVersion =
      multiProviderStrategy === 'newest-version'
        ? pickHigherWebVersion(resolvedWebVersion, pickHigherWebVersion(item.webVersion, matchedPc?.availableVersion))
        : resolution.availableVersion || pickHigherWebVersion(item.webVersion, matchedPc?.availableVersion);

    const packageManager =
      resolvedBinding?.provider ||
      item.packageManager ||
      matchedPc?.packageManager ||
      (item.wingetId ? 'winget' : null);
    const packageId = resolvedBinding?.packageId || item.packageId || item.wingetId || matchedPc?.packageId || null;
    const wingetId = item.wingetId || (packageManager === 'winget' ? packageId : '') || '';

    const archiveIcon = item.icon || null;
    const matchedPcIcon = matchedPc ? resolvePcIcon(matchedPc, pcIconCache) : null;
    const directCachedIcon = lookupIconInCache(item.id, pcIconCache) || item.cachedIconPath || null;
    const resolvedIcon = resolvePackageIcon({
      archiveIcon,
      pcIcon: matchedPcIcon,
      cachedIcon: directCachedIcon,
      origin,
    });

    const preferredArchiveName =
      isIdLikeDisplayName(item.name, packageId) && matchedPc?.name && !isIdLikeDisplayName(matchedPc.name, packageId)
        ? matchedPc.name
        : item.name;

    unified.push({
      ...item,
      name: preferredArchiveName,
      origin,
      inArchive: true,
      archiveItemId: item.id,
      archiveIcon,
      icon: resolvedIcon.icon,
      iconSource: resolvedIcon.source,
      isInstalled,
      installedVersion,
      installedVersionIsLowerBound: Boolean(matchedPc?.installedVersionIsLowerBound),
      webVersion,
      packageManager,
      packageId,
      wingetId,
      providerName: getProviderBadgeInfo(packageManager)?.label || '',
      bucket: matchedPc?.bucket || item.bucket || '',
      isActive: Boolean(matchedPc?.isActive),
      publisher: matchedPc?.publisher || item.publisher || '',
      homepage: matchedPc?.homepage || item.homepage || '',
      appxPackageFamilyName: matchedPc?.appxPackageFamilyName || '',
      pcApp: matchedPc || null,
      canUninstall: Boolean(matchedPc?.canUninstall),
      uninstallString: matchedPc?.uninstallString || '',
      quietUninstallString: matchedPc?.quietUninstallString || '',
      installLocation: matchedPc?.installLocation || '',
      displayIcon: matchedPc?.displayIcon || '',
      pcSource: matchedPc?.source || null,
      hasWingetUpgrade: Boolean(matchedPc?.hasUpdate || resolution.hasUpdate),
      hasProviderUpgrade: Boolean(matchedPc?.hasUpdate || resolution.hasUpdate),
      pinnedProvider: item.pinnedProvider || matchedPc?.pinnedProvider || null,
      providerBindings,
      rejectedBindings,
      binaryFingerprint: item.binaryFingerprint || null,
      activeProviderResolution: {
        provider: resolution.activeProvider,
        lockedToOriginProvider: resolution.lockedToOriginProvider,
        reason: resolution.reason,
      },
      installMode: item.installMode || 'interactive',
      silentArgs: item.silentArgs || '',
      innoInfFile: item.innoInfFile || '',
      innoInfExists: Boolean(item.innoInfExists),
    });
  }

  for (let i = 0; i < installedApps.length; i++) {
    if (usedPcIndices.has(i)) continue;
    const pcApp = installedApps[i];
    const pkgManager = pcApp.packageManager || null;
    const pkgId = pcApp.packageId || null;
    const installedVersion = pcApp.installedVersion
      ? extractVersion(pcApp.installedVersion) || pcApp.installedVersion
      : null;
    const webVersion = pcApp.availableVersion ? extractVersion(pcApp.availableVersion) || pcApp.availableVersion : null;
    const resolvedPcIcon = resolvePackageIcon({
      pcIcon: resolvePcIcon(pcApp, pcIconCache),
      origin: 'pc',
    });

    unified.push({
      id: pcApp.id,
      name: pcApp.name,
      publisher: pcApp.publisher || '',
      origin: 'pc',
      inArchive: false,
      archiveItemId: null,
      archiveIcon: null,
      isInstalled: true,
      installedVersion,
      installedVersionIsLowerBound: Boolean(pcApp.installedVersionIsLowerBound),
      webVersion,
      packageManager: pkgManager,
      packageId: pkgId,
      wingetId: pkgManager === 'winget' ? pkgId || '' : '',
      providerName: getProviderBadgeInfo(pkgManager)?.label || '',
      bucket: pcApp.bucket || '',
      isActive: Boolean(pcApp.isActive),
      homepage: pcApp.homepage || '',
      appxPackageFamilyName: pcApp.appxPackageFamilyName || '',
      webSourceType: pkgManager === 'winget' ? 'winget' : 'none',
      tags: pcApp.publisher ? [pcApp.publisher] : [],
      mainCategory: '',
      subCategories: [],
      hiddenCategory: '',
      formats: [],
      os: [],
      description: '',
      searchNames: [],
      links: [],
      lastFiles: [],
      screenshots: [],
      autoPaths: [],
      installPaths: [],
      validInstallPath: null,
      icon: resolvedPcIcon.icon,
      iconSource: resolvedPcIcon.source,
      pcApp,
      canUninstall: Boolean(pcApp.canUninstall),
      uninstallString: pcApp.uninstallString || '',
      quietUninstallString: pcApp.quietUninstallString || '',
      installLocation: pcApp.installLocation || '',
      displayIcon: pcApp.displayIcon || '',
      registryKey: pcApp.registryKey || '',
      pcSource: pcApp.source || 'registry',
      hasWingetUpgrade: Boolean(pcApp.hasUpdate),
      hasProviderUpgrade: Boolean(pcApp.hasUpdate),
      pinnedProvider: pcApp.pinnedProvider || null,
      providerBindings: Array.isArray(pcApp.providerBindings)
        ? pcApp.providerBindings
        : pkgManager && pkgId
          ? [
              {
                provider: normalizeProviderId(pkgManager),
                packageId: pkgId,
                latestVersion: webVersion,
                installedViaThisProvider: true,
                confidence: 1,
                origin: 'installed',
                checkedAt: 0,
              },
            ]
          : [],
      rejectedBindings: [],
      binaryFingerprint: null,
      activeProviderResolution: pcApp.activeProviderResolution || null,
      installMode: 'interactive',
      silentArgs: '',
      innoInfFile: '',
      innoInfExists: false,
    });
  }

  return unified;
}

/**
 * Erstellt ein vereinheitlichtes Paket-Objekt für Remote-Suchergebnisse (`origin: 'remote'`),
 * verknüpft es optional mit bereits vorhandenen Archiv- oder PC-Einträgen.
 * @param {{ providerId?: string, packageId?: string, summary?: Record<string, any>, providerName?: string, existingPackages?: any[] }} [options]
 */
export function buildRemotePackageItem({
  providerId = 'winget',
  packageId = '',
  summary = {},
  providerName = '',
  existingPackages = [],
} = {}) {
  const cleanProviderId = String(providerId || 'winget')
    .trim()
    .toLowerCase();
  const cleanPkgId = String(packageId || summary.packageId || summary.id || '').trim();
  const cleanPidLower = cleanPkgId.toLowerCase();

  let matchedArchiveItem = null;
  let matchedPcItem = null;

  if (cleanPidLower && Array.isArray(existingPackages)) {
    for (const entry of existingPackages) {
      const entryPid = String(entry.packageId || entry.wingetId || '')
        .trim()
        .toLowerCase();
      const entryPm = String(entry.packageManager || (entry.wingetId ? 'winget' : ''))
        .trim()
        .toLowerCase();

      if (!entryPid || entryPid !== cleanPidLower) continue;
      if (entryPm && entryPm !== cleanProviderId) continue;

      if (entry.inArchive && !matchedArchiveItem) {
        matchedArchiveItem = entry;
      }
      if (entry.isInstalled && !matchedPcItem) {
        matchedPcItem = entry;
      }
    }
  }

  const pcOrArchiveInstalled = Boolean(
    matchedPcItem?.isInstalled || matchedArchiveItem?.isInstalled || summary.isInstalled
  );
  const installedVersion =
    matchedPcItem?.installedVersion || matchedArchiveItem?.installedVersion || summary.installedVersion || null;
  const rawWebVersion = summary.version || matchedPcItem?.webVersion || matchedArchiveItem?.webVersion || null;
  const webVersion = rawWebVersion ? extractVersion(String(rawWebVersion)) || String(rawWebVersion).trim() : null;

  return {
    id: `remote:${cleanProviderId}:${cleanPkgId}`,
    name: summary.name || matchedArchiveItem?.name || matchedPcItem?.name || cleanPkgId,
    origin: 'remote',
    inArchive: false,
    archiveItemId: matchedArchiveItem?.id || null,
    matchedArchiveItem: matchedArchiveItem || null,
    isInstalled: pcOrArchiveInstalled,
    installedVersion,
    webVersion,
    packageManager: cleanProviderId,
    packageId: cleanPkgId,
    wingetId: cleanProviderId === 'winget' ? cleanPkgId : '',
    webSourceType: cleanProviderId === 'winget' ? 'winget' : 'none',
    providerName: providerName || getProviderBadgeInfo(cleanProviderId)?.label || cleanProviderId,
    bucket: summary.bucket || '',
    isActive: Boolean(matchedPcItem?.isActive || summary.isActive),
    publisher: summary.publisher || matchedPcItem?.publisher || '',
    homepage: summary.homepage || matchedPcItem?.homepage || matchedArchiveItem?.homepage || '',
    shortDescription: summary.shortDescription || '',
    description: summary.description || '',
    tags: Array.isArray(summary.tags) ? summary.tags : [],
    mainCategory: '',
    subCategories: [],
    hiddenCategory: '',
    formats: [],
    os: [],
    searchNames: [],
    links: [],
    lastFiles: matchedArchiveItem?.lastFiles || [],
    screenshots: [],
    autoPaths: [],
    installPaths: [],
    validInstallPath: matchedPcItem?.validInstallPath || matchedArchiveItem?.validInstallPath || null,
    icon: matchedArchiveItem?.icon || matchedPcItem?.icon || null,
    canUninstall: Boolean(matchedPcItem?.canUninstall || matchedArchiveItem?.canUninstall),
    uninstallString: matchedPcItem?.uninstallString || matchedArchiveItem?.uninstallString || '',
    quietUninstallString: matchedPcItem?.quietUninstallString || matchedArchiveItem?.quietUninstallString || '',
    installLocation: matchedPcItem?.installLocation || matchedArchiveItem?.installLocation || '',
    displayIcon: matchedPcItem?.displayIcon || matchedArchiveItem?.displayIcon || '',
    registryKey: matchedPcItem?.registryKey || '',
    pcSource: matchedPcItem?.pcSource || null,
    hasWingetUpgrade: Boolean(matchedPcItem?.hasWingetUpgrade),
    hasProviderUpgrade: Boolean(matchedPcItem?.hasProviderUpgrade || matchedPcItem?.hasWingetUpgrade),
    installMode: matchedArchiveItem?.installMode || 'interactive',
    silentArgs: matchedArchiveItem?.silentArgs || '',
    innoInfFile: matchedArchiveItem?.innoInfFile || '',
    innoInfExists: Boolean(matchedArchiveItem?.innoInfExists),
  };
}

function isUnknownVersion(ver) {
  const clean = String(ver || '').trim();
  return !clean || /^(?:unknown|unbekannt|-)$/i.test(clean);
}

/**
 * Ermittelt Status & Versionen für Karte und Detailansicht.
 * Priorität für Kartenfarbe: webupdate (Lila) > update (Orange) > newer (Blau) > installed (Grün) > none
 */
export function getPackageStatus(item, { versionCompareDepth = 3, ignoredUpdates = [] } = {}) {
  const archiveVersion = item.lastFiles?.length > 0 ? extractVersion(getBaseName(item.lastFiles[0])) : null;
  const rawLocalVersion = item.installedVersion || null;
  const localIsUnknown = isUnknownVersion(rawLocalVersion);
  const localVersion = localIsUnknown ? null : String(rawLocalVersion).trim();
  const rawWebVersion = item.webVersion || null;
  const webVersion = isUnknownVersion(rawWebVersion) ? null : String(rawWebVersion).trim();
  const depth = versionCompareDepth;

  const isArchiveItem = Boolean(item.inArchive || item.origin === 'archive' || item.origin === 'both');

  const hasArchiveUpdate = Boolean(
    item.isInstalled && archiveVersion && localVersion && compareVersions(archiveVersion, localVersion, depth) > 0
  );
  const isPcNewer = Boolean(
    item.isInstalled && archiveVersion && localVersion && compareVersions(archiveVersion, localVersion, depth) < 0
  );

  const hasKnownUpgradeFlag = Boolean(item.hasWingetUpgrade || item.hasProviderUpgrade);
  let hasInstalledWebUpdate = false;
  if (item.isInstalled && webVersion) {
    if (localIsUnknown) {
      hasInstalledWebUpdate = hasKnownUpgradeFlag;
    } else {
      const parsedWeb = extractVersion(webVersion);
      const parsedLocal = extractVersion(localVersion);
      if (parsedWeb && parsedLocal) {
        const cmp = compareVersions(parsedWeb, parsedLocal, depth);
        if (cmp > 0) {
          hasInstalledWebUpdate = true;
        } else if (cmp === 0) {
          hasInstalledWebUpdate = Boolean(hasKnownUpgradeFlag && item.installedVersionIsLowerBound);
        } else {
          hasInstalledWebUpdate = false;
        }
      } else if (webVersion.toLowerCase() === localVersion.toLowerCase()) {
        hasInstalledWebUpdate = Boolean(hasKnownUpgradeFlag && item.installedVersionIsLowerBound);
      } else {
        hasInstalledWebUpdate = hasKnownUpgradeFlag;
      }
    }
  }

  const hasArchiveWebUpdate = Boolean(
    isArchiveItem && webVersion && (!archiveVersion || compareVersions(webVersion, archiveVersion, depth) > 0)
  );

  let hasWebUpdate = false;
  if (item.origin === 'remote') {
    hasWebUpdate = Boolean(
      item.isInstalled && webVersion && localVersion && compareVersions(webVersion, localVersion, depth) > 0
    );
  } else if (item.origin === 'pc') {
    hasWebUpdate = hasInstalledWebUpdate;
  } else {
    hasWebUpdate = hasArchiveWebUpdate;
  }

  let status = 'none';
  if (hasWebUpdate) {
    status = 'webupdate';
  } else if (hasArchiveUpdate) {
    status = 'update';
  } else if (isPcNewer) {
    status = 'newer';
  } else if (item.isInstalled) {
    status = 'installed';
  }

  const hasInstalledUpdate = Boolean(item.isInstalled && (hasInstalledWebUpdate || hasArchiveUpdate));
  const hasAnyUpdate = hasWebUpdate || hasArchiveUpdate;
  const targetUpdateVersion = hasWebUpdate ? webVersion : hasArchiveUpdate ? archiveVersion : null;
  const ignoreRule = hasAnyUpdate ? findMatchingIgnoreRule(item, targetUpdateVersion, ignoredUpdates) : null;
  const isIgnoredUpdate = Boolean(ignoreRule);
  const hasVisibleUpdate = Boolean(hasAnyUpdate && !isIgnoredUpdate);
  const hasVisibleInstalledUpdate = Boolean(hasInstalledUpdate && !isIgnoredUpdate);
  const hasVisibleArchiveWebUpdate = Boolean(hasArchiveWebUpdate && !isIgnoredUpdate);

  return {
    status,
    archiveVersion,
    nasVersion: archiveVersion,
    localVersion,
    webVersion,
    hasWebUpdate,
    hasInstalledWebUpdate,
    hasArchiveWebUpdate,
    hasArchiveUpdate,
    hasNasUpdate: hasArchiveUpdate,
    hasInstalledUpdate,
    hasAnyUpdate,
    targetUpdateVersion,
    ignoreRule,
    isIgnoredUpdate,
    hasVisibleUpdate,
    hasVisibleInstalledUpdate,
    hasVisibleArchiveWebUpdate,
    isPcNewer,
  };
}

const VALID_UPDATE_SCOPES = Object.freeze(['installed', 'archive', 'both']);
export const DEFAULT_UPDATE_SCOPE = 'installed';

/**
 * Normalisiert den Update-Scope im Tab "Updates" ('installed' | 'archive' | 'both').
 * @param {unknown} scope
 * @returns {'installed' | 'archive' | 'both'}
 */
export function normalizeUpdateScope(scope) {
  const clean = String(scope || '')
    .trim()
    .toLowerCase();
  return VALID_UPDATE_SCOPES.includes(clean)
    ? /** @type {'installed' | 'archive' | 'both'} */ (clean)
    : DEFAULT_UPDATE_SCOPE;
}

/**
 * Prüft, ob ein Paket mit dem berechneten Status im gewählten Update-Scope sichtbar sein soll.
 * @param {Record<string, any> | null | undefined} item
 * @param {ReturnType<typeof getPackageStatus>} st
 * @param {unknown} [updateScope]
 * @returns {boolean}
 */
export function matchesUpdateScope(item, st, updateScope = DEFAULT_UPDATE_SCOPE) {
  if (!item || !st || st.isIgnoredUpdate) return false;
  const scope = normalizeUpdateScope(updateScope);
  if (scope === 'installed') return Boolean(st.hasVisibleInstalledUpdate);
  if (scope === 'archive') return Boolean(st.hasVisibleArchiveWebUpdate);
  return Boolean(st.hasVisibleInstalledUpdate || st.hasVisibleArchiveWebUpdate);
}

export function isPackageVisible(item, visibleHiddenCats = []) {
  const isHidden = Boolean(item.hiddenCategory?.trim());
  if (!isHidden) return true;
  return visibleHiddenCats.includes(item.hiddenCategory);
}

/**
 * Prüft, ob für ein Paket eine direkt auflösbare Online-Downloadquelle konfiguriert ist.
 */
export function canDownloadOnline(item) {
  if (!item) return false;
  const pm = String(item.packageManager || (item.wingetId ? 'winget' : ''))
    .trim()
    .toLowerCase();
  const pid = String(item.packageId || item.wingetId || '').trim();

  if ((item.webSourceType === 'winget' || (item.inArchive && pm === 'winget')) && pid) {
    return true;
  }
  if (item.inArchive && Array.isArray(item.providerBindings)) {
    const pinnedPm = normalizeProviderId(item.pinnedProvider || '');
    const wingetOk = !pinnedPm || pinnedPm === 'winget';
    if (
      wingetOk &&
      item.providerBindings.some(
        (b) =>
          normalizeProviderId(b?.provider) === 'winget' &&
          b?.origin !== 'suggested' &&
          String(b?.packageId || '').trim()
      )
    ) {
      return true;
    }
  }
  if (item.webSourceType === 'github' && item.webVersionUrl) {
    return true;
  }
  return Boolean(item.downloadUrl);
}

const VALID_START_TABS = Object.freeze(['updates', 'installed', 'archive', 'bundles', 'discover', 'dev']);
export const DEFAULT_START_TAB = 'updates';

const VALID_CATALOG_VIEW_MODES = Object.freeze(['cards', 'table']);
export const DEFAULT_CATALOG_VIEW_MODE = 'cards';

/**
 * Normalisiert den Ansichtsmodus fuer die Katalog-Tabs ('cards' | 'table', Standard: 'cards').
 * @param {unknown} mode
 * @returns {'cards' | 'table'}
 */
export function normalizeCatalogViewMode(mode) {
  const clean = String(mode || '')
    .trim()
    .toLowerCase();
  return VALID_CATALOG_VIEW_MODES.includes(clean)
    ? /** @type {'cards' | 'table'} */ (clean)
    : DEFAULT_CATALOG_VIEW_MODE;
}

const VALID_COMMON_SORT_MODES = new Set(['az', 'updates', 'webarchive', 'update']);
const VALID_ARCHIVE_SORT_MODES = new Set(['az', 'updates', 'webarchive', 'update', 'installed', 'newest', 'updated']);

export const DEFAULT_SORT_MODES = Object.freeze({
  updates: 'az',
  installed: 'az',
  archive: 'az',
});

/**
 * Normalisiert den konfigurierten Start-Tab auf einen gültigen Tab-Namen (Fallback: 'updates').
 * @param {unknown} tab
 * @param {{ showDevTab?: boolean }} [options]
 */
export function normalizeStartTab(tab, { showDevTab = true } = {}) {
  const clean = String(tab || '')
    .trim()
    .toLowerCase();
  if (!showDevTab && clean === 'dev') {
    return DEFAULT_START_TAB;
  }
  return VALID_START_TABS.includes(clean) ? clean : DEFAULT_START_TAB;
}

/**
 * Normalisiert den Sortiermodus fuer einen Katalog-Tab ('updates' | 'installed' | 'archive').
 * @param {'updates' | 'installed' | 'archive' | string} tab
 * @param {unknown} mode
 * @returns {string}
 */
function normalizeSortModeForTab(tab, mode) {
  const cleanTab = String(tab || '')
    .trim()
    .toLowerCase();
  const cleanMode = String(mode || '')
    .trim()
    .toLowerCase();
  const validSet = cleanTab === 'archive' ? VALID_ARCHIVE_SORT_MODES : VALID_COMMON_SORT_MODES;
  return validSet.has(cleanMode) ? cleanMode : 'az';
}

/**
 * Normalisiert die Standard-Sortierungen pro Tab (Standard: ueberall 'az').
 * @param {Record<string, any> | null | undefined} [raw]
 * @returns {{ updates: string, installed: string, archive: string }}
 */
export function normalizeDefaultSortModes(raw = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    updates: normalizeSortModeForTab('updates', src.updates),
    installed: normalizeSortModeForTab('installed', src.installed),
    archive: normalizeSortModeForTab('archive', src.archive),
  };
}

export function computeTabCounts(
  packages,
  {
    visibleHiddenCats = [],
    versionCompareDepth = 3,
    bundlesCount = 0,
    ignoredUpdates = [],
    accessPolicy = null,
    isAdmin = false,
    updateScope = DEFAULT_UPDATE_SCOPE,
    isProviderUsableFn = null,
  } = {}
) {
  let updates = 0;
  let installed = 0;
  let archive = 0;

  for (const item of packages || []) {
    if (!isPackageVisible(item, visibleHiddenCats)) continue;

    const st = getPackageStatus(item, { versionCompareDepth, ignoredUpdates });
    const viewDecision = evaluatePackagePolicy(item, 'view', accessPolicy, isAdmin);
    const updateProviderAllowed =
      typeof isProviderUsableFn !== 'function' ||
      item.inArchive ||
      !(item.origin === 'pc' && item.packageManager && !isProviderUsableFn(item.packageManager));
    if (
      updateProviderAllowed &&
      matchesUpdateScope(item, st, updateScope) &&
      evaluatePackagePolicy(item, 'update', accessPolicy, isAdmin).visible
    ) {
      updates++;
    }
    if (item.isInstalled && viewDecision.visible) installed++;
    if (item.inArchive && viewDecision.visible) archive++;
  }

  return {
    updates,
    installed,
    archive,
    bundles: bundlesCount,
  };
}
