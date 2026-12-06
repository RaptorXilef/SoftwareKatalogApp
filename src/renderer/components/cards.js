import { getSelectedDownloadableArchiveItems, matchesCatalogStatusFilter } from '../../shared/catalog-filter-logic.ts';
import { buildCatalogTableRowModel, getCatalogTableColumns } from '../../shared/catalog-table-logic.ts';
import { getInstallModeBadge } from '../../shared/installer-logic.ts';
import { isStandardArchiveFile } from '../../shared/multi-archive-logic.ts';
import { formatScanProgressBanner, formatSourceNameList } from '../../shared/scan-progress-logic.ts';
import { scoreCatalogItem } from '../../shared/search.ts';
import {
  canDownloadOnline,
  isPackageVisible,
  matchesProviderFilter,
  matchesUpdateScope,
} from '../../shared/unified-packages.ts';
import { compareVersions } from '../../shared/version.ts';
import {
  evaluateItemPolicy,
  getActiveFilterMode,
  getActiveOriginFilter,
  getActiveSortMode,
  getActiveTag,
  getCatalogViewMode,
  getItemStatus,
  getSelectedIdsForTab,
  hasConfiguredArchivePath,
  isItemNew,
  isItemVisibleForTab,
  isProviderUsable,
  state,
} from '../state.ts';
import { getI18nLocale, getLocalizedProviderBadge, t } from '../utils/i18n.ts';
import { escapeHTML, toMediaUrl } from '../utils/sanitize.ts';
import { updateNavCounts } from './toolbar.js';

function formatActionTooltip(baseTitle, disabledReason = '') {
  const cleanReason = String(disabledReason || '').trim();
  const cleanBase = String(baseTitle || '').trim();
  if (!cleanReason) return cleanBase;
  if (!cleanBase) return cleanReason;
  return `${cleanReason} - ${cleanBase}`;
}

function getStatusMeta(status) {
  if (status === 'webupdate') {
    return { label: t('cards.statusWebUpdate'), title: t('cards.statusWebUpdateTitle') };
  }
  if (status === 'update') {
    return { label: t('cards.statusArchiveUpdate'), title: t('cards.statusArchiveUpdateTitle') };
  }
  if (status === 'installed') {
    return { label: t('cards.statusInstalled'), title: t('cards.statusInstalledTitle') };
  }
  if (status === 'newer') {
    return { label: t('cards.statusNewer'), title: t('cards.statusNewerTitle') };
  }
  return null;
}

const iconQueue = [];
const queuedIconIds = new Set();
let activeIconJobs = 0;
const MAX_ICON_JOBS = 4;

function getPackageIconCacheKey(item) {
  const pm = String(item?.packageManager || (item?.wingetId ? 'winget' : ''))
    .trim()
    .toLowerCase();
  const pid = String(item?.packageId || item?.wingetId || '')
    .trim()
    .toLowerCase();
  return pm && pid && pm !== 'archive' ? `${pm}:${pid}` : '';
}

/**
 * Liefert einen bereits bekannten lokalen/gecachten Icon-Pfad für ein Paket.
 * @param {Record<string, any> | null | undefined} item
 * @returns {string | null}
 */
export function getCachedIconForPackage(item) {
  if (!item || typeof item !== 'object') return null;
  if (item.icon) return item.icon;
  if (item.id && state.pcIconCache.has(item.id)) {
    return state.pcIconCache.get(item.id) || null;
  }
  if (item.pcApp?.id && state.pcIconCache.has(item.pcApp.id)) {
    return state.pcIconCache.get(item.pcApp.id) || null;
  }
  const pkgKey = getPackageIconCacheKey(item);
  if (pkgKey && state.pcIconCache.has(pkgKey)) {
    return state.pcIconCache.get(pkgKey) || null;
  }
  if (pkgKey) {
    const matched = state.packages.find((p) => p.icon && getPackageIconCacheKey(p) === pkgKey);
    if (matched?.icon) return matched.icon;
  }
  return null;
}

function createCardIconImg(iconPath, cls = 'card-icon') {
  const img = document.createElement('img');
  img.className = cls;
  img.src = toMediaUrl(iconPath);
  if (cls === 'card-icon' || cls === 'discover-card-icon' || cls === 'table-item-icon') {
    img.loading = 'lazy';
    img.decoding = 'async';
  }
  if (cls === 'discover-card-icon') {
    img.width = 36;
    img.height = 36;
  } else if (cls === 'table-item-icon') {
    img.width = 24;
    img.height = 24;
  }
  img.alt = '';
  return img;
}

function replaceMatchingIconSlots(root, itemId, iconPath, pkgKey = '') {
  if (!root) return;
  for (const slot of root.querySelectorAll('[data-icon-item-id]')) {
    if (!(slot instanceof HTMLElement)) continue;
    const matchesId = slot.dataset.iconItemId === itemId;
    const matchesPkg = Boolean(pkgKey && slot.dataset.iconPkgKey === pkgKey);
    if (!matchesId && !matchesPkg) continue;
    const cls = slot.dataset.iconClass || 'bundle-item-icon';
    slot.replaceWith(createCardIconImg(iconPath, cls));
  }
}

function updateCardIconInDom(itemId, iconPath, pkgKey = '') {
  const grid = document.getElementById('grid');
  if (grid) {
    for (const card of grid.querySelectorAll('.card')) {
      if (!(card instanceof HTMLElement) || card.dataset.id !== itemId) continue;
      const fallback = card.querySelector('.card-icon-fallback');
      if (!fallback) continue;
      fallback.replaceWith(createCardIconImg(iconPath, 'card-icon'));
    }
    for (const row of grid.querySelectorAll('.catalog-table-row')) {
      if (!(row instanceof HTMLElement) || row.dataset.id !== itemId) continue;
      const fallback = row.querySelector('.table-item-icon-fallback');
      if (!fallback) continue;
      fallback.replaceWith(createCardIconImg(iconPath, 'table-item-icon'));
    }
  }

  replaceMatchingIconSlots(document.getElementById('bundlesView'), itemId, iconPath, pkgKey);
  replaceMatchingIconSlots(document.getElementById('discoverResults'), itemId, iconPath, pkgKey);

  if (state.currentModalId === itemId) {
    const detailFallback = document.querySelector('#modalContent .detail-icon-fallback');
    if (detailFallback) {
      detailFallback.replaceWith(createCardIconImg(iconPath, 'detail-icon'));
    }
  }

  replaceMatchingIconSlots(document.getElementById('modalContent'), itemId, iconPath, pkgKey);
}

function getExecutableCandidateForItem(item) {
  if (item.validInstallPath) return item.validInstallPath;
  if (Array.isArray(item.autoPaths) && item.autoPaths.length > 0) return item.autoPaths[0];
  if (Array.isArray(item.installPaths) && item.installPaths.length > 0) return item.installPaths[0];
  return '';
}

function hasAnyIconSourceCandidate(item) {
  return Boolean(
    item.displayIcon ||
      item.installLocation ||
      item.validInstallPath ||
      item.autoPaths?.length ||
      item.installPaths?.length ||
      item.uninstallString ||
      item.packageId ||
      item.wingetId ||
      item.appxPackageFamilyName ||
      item.homepage ||
      item.packageManager ||
      item.webVersionUrl ||
      item.links?.length ||
      item.isInstalled
  );
}

function pumpIconQueue() {
  while (activeIconJobs < MAX_ICON_JOBS && iconQueue.length > 0) {
    const item = iconQueue.shift();
    if (!item) continue;
    queuedIconIds.delete(item.id);
    const pkgKey = getPackageIconCacheKey(item);
    const existingCached = getCachedIconForPackage(item);
    if (existingCached) {
      item.icon = existingCached;
      updateCardIconInDom(item.id, existingCached, pkgKey);
      continue;
    }
    activeIconJobs++;
    window.electronAPI
      .extractCachedAppIcon({
        id: item.id,
        name: item.name || '',
        displayIcon: item.displayIcon || '',
        installLocation: item.installLocation || '',
        executablePath: getExecutableCandidateForItem(item),
        uninstallString: item.uninstallString || '',
        packageManager: item.packageManager || (item.wingetId ? 'winget' : ''),
        packageId: item.packageId || item.wingetId || '',
        appxPackageFamilyName: item.appxPackageFamilyName || '',
        homepage: item.homepage || '',
        webVersionUrl: item.webVersionUrl || '',
        links: Array.isArray(item.links) ? item.links : [],
      })
      .then((res) => {
        if (res?.success && res.iconPath) {
          state.pcIconCache.set(item.id, res.iconPath);
          if (item.pcApp?.id) {
            state.pcIconCache.set(item.pcApp.id, res.iconPath);
          }
          if (pkgKey) {
            state.pcIconCache.set(pkgKey, res.iconPath);
          }
          item.icon = res.iconPath;
          updateCardIconInDom(item.id, res.iconPath, pkgKey);
        }
      })
      .catch(() => {
        // Fallback-Icon bleibt stehen
      })
      .finally(() => {
        activeIconJobs--;
        pumpIconQueue();
      });
  }
}

/**
 * Reiht sichtbare Pakete/Karten fuer die gedrosselte Hintergrund-Icon-Aufloesung ein
 * und aktualisiert vorhandene Karten sofort live im DOM.
 * @param {Array<Record<string, any>>} items
 * @param {{ prioritize?: boolean }} [options]
 */
export function queueItemsForIconResolution(items, { prioritize = true } = {}) {
  const toPrepend = [];
  for (const item of items || []) {
    if (!item?.id) continue;
    const pkgKey = getPackageIconCacheKey(item);
    const cachedPath = getCachedIconForPackage(item);
    if (cachedPath) {
      item.icon = cachedPath;
      updateCardIconInDom(item.id, cachedPath, pkgKey);
      continue;
    }
    if (state.pcIconTried.has(item.id) || queuedIconIds.has(item.id)) continue;
    if (!hasAnyIconSourceCandidate(item)) continue;
    state.pcIconTried.add(item.id);
    queuedIconIds.add(item.id);
    if (prioritize) {
      toPrepend.push(item);
    } else {
      iconQueue.push(item);
    }
  }
  if (toPrepend.length > 0) {
    iconQueue.unshift(...toPrepend);
  }
  pumpIconQueue();
}

function queuePcIconExtraction(entries) {
  queueItemsForIconResolution(
    (entries || []).map((e) => e.item),
    { prioritize: true }
  );
}

function isProviderItemVisible(item) {
  if (item.inArchive) return true;
  if (item.origin === 'pc' && item.pcSource !== 'registry' && item.packageManager) {
    return isProviderUsable(item.packageManager);
  }
  return true;
}

function matchesTabAndFilter(item, st) {
  const tab = state.activeTab;

  if (!isItemVisibleForTab(item, tab)) return false;

  const activeFilterMode = getActiveFilterMode(tab);
  const activeTag = getActiveTag(tab);

  if (tab === 'updates') {
    if (!isProviderItemVisible(item)) return false;
    if (item.origin === 'pc' && item.packageManager && !isProviderUsable(item.packageManager)) return false;
    if (!matchesUpdateScope(item, st, state.updateScope)) return false;
    const originFilter = getActiveOriginFilter();
    if (!['all', 'in-archive', 'not-in-archive'].includes(originFilter) && !isProviderUsable(originFilter)) {
      return false;
    }
    if (!matchesProviderFilter(item, originFilter)) return false;
    if (activeTag && (!Array.isArray(item.tags) || !item.tags.includes(activeTag))) return false;
    return matchesCatalogStatusFilter(item, st, activeFilterMode);
  }

  if (tab === 'installed') {
    if (!isProviderItemVisible(item)) return false;
    if (!item.isInstalled) return false;
    const originFilter = getActiveOriginFilter();
    if (!['all', 'in-archive', 'not-in-archive'].includes(originFilter) && !isProviderUsable(originFilter)) {
      return false;
    }
    if (!matchesProviderFilter(item, originFilter)) return false;
    if (activeTag && (!Array.isArray(item.tags) || !item.tags.includes(activeTag))) return false;
    return matchesCatalogStatusFilter(item, st, activeFilterMode);
  }

  // Archiv-Tab
  if (!item.inArchive) return false;
  if (activeTag && (!Array.isArray(item.tags) || !item.tags.includes(activeTag))) return false;
  return matchesCatalogStatusFilter(item, st, activeFilterMode);
}

function getTabBaseCount(visibleHidden) {
  let count = 0;
  for (const item of state.packages) {
    if (!isPackageVisible(item, visibleHidden)) continue;
    if (!isProviderItemVisible(item)) continue;
    if (!isItemVisibleForTab(item, state.activeTab)) continue;
    const st = getItemStatus(item);
    if (
      state.activeTab === 'updates' &&
      !(item.origin === 'pc' && item.packageManager && !isProviderUsable(item.packageManager)) &&
      matchesUpdateScope(item, st, state.updateScope)
    ) {
      count++;
    } else if (state.activeTab === 'installed' && item.isInstalled) count++;
    else if (state.activeTab === 'archive' && item.inArchive) count++;
  }
  return count;
}

/**
 * Wandelt numerische oder String-Zeitstempel sicher in Millisekunden (Fallback 0) um.
 * @param {number | string | null | undefined} value
 * @returns {number}
 */
function toTimestampMs(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function getFilteredAndSortedEntries() {
  const hasSearch = state.searchQuery.trim().length > 0;
  const visibleHidden = state.settings.visibleHiddenCats || [];
  const depth = state.settings.versionCompareDepth ?? 3;
  const sortMode = getActiveSortMode();

  const entries = [];

  for (const item of state.packages) {
    if (!isPackageVisible(item, visibleHidden)) continue;

    const st = getItemStatus(item);
    if (!matchesTabAndFilter(item, st)) continue;

    const search = scoreCatalogItem(item, state.searchQuery);
    if (!search.matched) continue;

    entries.push({ item, st, search });
  }

  entries.sort((a, b) => {
    // Bei aktiver Suche hat Relevanz (Kerntreffer + Score) immer oberste Priorität!
    if (hasSearch) {
      if (a.search.isCoreMatch !== b.search.isCoreMatch) {
        return a.search.isCoreMatch ? -1 : 1;
      }
      if (b.search.score !== a.search.score) {
        return b.search.score - a.search.score;
      }
    }

    if (state.activeTab === 'archive') {
      const aFav = state.favorites.includes(a.item.id);
      const bFav = state.favorites.includes(b.item.id);
      if (aFav !== bFav) return aFav ? -1 : 1;
    }

    if (sortMode === 'updates') {
      const rank = (s) => (s.hasWebUpdate ? 2 : s.hasArchiveUpdate ? 1 : 0);
      const diff = rank(b.st) - rank(a.st);
      if (diff !== 0) return diff;
    } else if (sortMode === 'webarchive') {
      if (a.st.hasWebUpdate !== b.st.hasWebUpdate) return a.st.hasWebUpdate ? -1 : 1;
    } else if (sortMode === 'update') {
      if (a.st.hasArchiveUpdate !== b.st.hasArchiveUpdate) return a.st.hasArchiveUpdate ? -1 : 1;
    } else if (sortMode === 'installed') {
      if (a.item.isInstalled !== b.item.isInstalled) return a.item.isInstalled ? -1 : 1;
    } else if (sortMode === 'newest') {
      return toTimestampMs(b.item.addedAt) - toTimestampMs(a.item.addedAt);
    } else if (sortMode === 'updated') {
      return toTimestampMs(b.item.updatedAt) - toTimestampMs(a.item.updatedAt);
    }

    if (sortMode === 'webarchive' && a.st.webVersion && b.st.webVersion) {
      const cmp = compareVersions(b.st.webVersion, a.st.webVersion, depth);
      if (cmp !== 0) return cmp;
    }
    return a.item.name.localeCompare(b.item.name, getI18nLocale() || 'en', { sensitivity: 'base', numeric: true });
  });

  return { entries, hasSearch };
}

function renderVersionStrip(item, st) {
  if (!st.localVersion && !st.archiveVersion && !st.webVersion) return '';

  const pcClass = st.isPcNewer
    ? 'is-newer'
    : st.localVersion && !st.hasArchiveUpdate && !(item.origin === 'pc' && st.hasWebUpdate)
      ? 'is-ok'
      : '';
  const archiveClass = st.hasArchiveUpdate ? 'is-highlight-archive' : '';
  const webClass = st.hasWebUpdate ? 'is-highlight-web' : '';

  return `
    <div class="card-versions">
      <div class="ver-slot ${pcClass}" title="${escapeHTML(t('cards.slotPcTitle'))}">
        <span class="ver-lbl">${escapeHTML(t('cards.slotPc'))}</span>
        <span class="ver-val">${st.localVersion ? escapeHTML(st.localVersion) : '-'}</span>
      </div>
      <div class="ver-slot ${archiveClass}" title="${escapeHTML(t('cards.slotArchiveTitle'))}">
        <span class="ver-lbl">${escapeHTML(t('cards.slotArchive'))}</span>
        <span class="ver-val">${st.archiveVersion ? escapeHTML(st.archiveVersion) : '-'}</span>
      </div>
      <div class="ver-slot ${webClass}" title="${escapeHTML(t('cards.slotWebTitle'))}">
        <span class="ver-lbl">${escapeHTML(t('cards.slotWeb'))}</span>
        <span class="ver-val">${st.webVersion ? escapeHTML(st.webVersion) : '-'}</span>
      </div>
    </div>
  `;
}

function renderCardHtml(item, st) {
  const isFav = item.inArchive && state.favorites.includes(item.id);
  const statusCfg = getStatusMeta(st.status);
  const isUpdatesTab = state.activeTab === 'updates';
  const isSelected = isUpdatesTab && state.selectedUpdateIds.has(item.id);

  let secondaryTag = '';
  if (item.packageManager === 'nvm' && item.isActive) {
    secondaryTag = `<span class="card-chip chip-install-silent" title="${escapeHTML(t('cards.chipActiveTitle'))}">⚡ ${escapeHTML(t('cards.chipActive'))}</span>`;
  } else if (item.inArchive && isItemNew(item)) {
    secondaryTag = `<span class="card-chip chip-new">${escapeHTML(t('cards.chipNew'))}</span>`;
  } else if (item.softwareType === 'portable') {
    secondaryTag = `<span class="card-chip">${escapeHTML(t('cards.chipPortable'))}</span>`;
  } else if (item.softwareType === 'driver') {
    secondaryTag = `<span class="card-chip">${escapeHTML(t('cards.chipDriver'))}</span>`;
  } else if (item.inArchive && item.lastFiles?.[0] && isStandardArchiveFile(item.lastFiles[0])) {
    secondaryTag = `<span class="card-chip" title="${escapeHTML(t('cards.chipArchivePackageTitle'))}">📦 ${escapeHTML(t('cards.chipArchivePackage'))}</span>`;
  }

  let originTag = '';
  let providerTag = '';
  if (state.activeTab !== 'archive') {
    originTag = item.inArchive
      ? `<span class="card-chip chip-origin-archive" title="${escapeHTML(t('cards.chipOriginArchiveTitle'))}">${escapeHTML(t('cards.chipOriginArchive'))}</span>`
      : `<span class="card-chip chip-origin-pc" title="${escapeHTML(t('cards.chipOriginPcTitle'))}">${escapeHTML(t('cards.chipOriginPc'))}</span>`;

    const providerBadge = getLocalizedProviderBadge(item.packageManager, state.providers);
    if (providerBadge) {
      providerTag = `<span class="provider-badge ${escapeHTML(providerBadge.badgeClass)}">${escapeHTML(providerBadge.label)}</span>`;
    }
  }

  let installModeTag = '';
  if (isUpdatesTab && item.inArchive) {
    const badge = getInstallModeBadge(item);
    if (badge) {
      const cls = badge.type === 'protected' ? 'chip-install-protected' : 'chip-install-silent';
      const label =
        badge.type === 'protected' ? `🛡️ ${t('cards.chipInstallProtected')}` : `⚡ ${t('cards.chipInstallSilent')}`;
      const title =
        badge.type === 'protected'
          ? t('cards.chipInstallProtectedTitle')
          : t('cards.chipInstallSilentTitle', { args: String(item.silentArgs || '').trim() });
      installModeTag = `<span class="card-chip ${cls}" title="${escapeHTML(title)}">${escapeHTML(label)}</span>`;
    }
  }

  const iconHtml = item.icon
    ? `<img class="card-icon" src="${escapeHTML(toMediaUrl(item.icon))}" loading="lazy" decoding="async" alt="">`
    : `<div class="card-icon-fallback">${item.origin === 'pc' ? '💻' : '📦'}</div>`;

  const hasArchive = hasConfiguredArchivePath();
  const addToArchiveTitle = hasArchive
    ? t('cards.addToArchiveTitle')
    : formatActionTooltip(t('cards.addToArchiveTitle'), t('toolbar.archiveNotConfiguredReason'));
  const favBtnHtml = item.inArchive
    ? `<button type="button" class="fav-btn ${isFav ? 'active' : ''}" data-fav-id="${escapeHTML(item.id)}" title="${escapeHTML(t('cards.favToggleTitle'))}" aria-label="${escapeHTML(t('cards.favAria'))}">★</button>`
    : item.origin === 'pc'
      ? `<button type="button" class="card-archive-btn" data-card-archive-id="${escapeHTML(item.id)}" ${hasArchive ? '' : 'disabled'} title="${escapeHTML(addToArchiveTitle)}" aria-label="${escapeHTML(t('cards.addToArchiveAria'))}">📥</button>`
      : '';

  const selectHtml = isUpdatesTab
    ? `<label class="card-select-wrap" title="${escapeHTML(t('cards.selectForBatchTitle'))}"><input type="checkbox" class="card-select-checkbox" data-select-update-id="${escapeHTML(item.id)}" ${isSelected ? 'checked' : ''}></label>`
    : '';

  const subtitle = item.inArchive
    ? item.tags.slice(0, 3).join(' · ')
    : [item.publisher, item.packageId].filter(Boolean).join(' · ') || t('cards.windowsInstallation');

  return `
    <article class="card status-${st.status} ${isSelected ? 'is-selected' : ''}" data-id="${escapeHTML(item.id)}">
      <div class="card-top">
        <div class="card-badges">
          ${selectHtml}
          ${statusCfg ? `<span class="status-pill is-${st.status}" title="${escapeHTML(statusCfg.title)}">${escapeHTML(statusCfg.label)}</span>` : ''}
          ${providerTag}
          ${originTag}
          ${installModeTag}
          ${secondaryTag}
        </div>
        ${favBtnHtml}
      </div>

      <div class="card-body">
        ${iconHtml}
        <h3 class="card-title">${escapeHTML(item.name)}</h3>
        <p class="card-tags">${escapeHTML(subtitle)}</p>
      </div>

      ${renderVersionStrip(item, st)}
    </article>
  `;
}

function renderTableSourceBadgesHtml(sources) {
  return (sources || [])
    .map((src) => {
      if (src.kind === 'archive') {
        return `<span class="provider-badge is-archive" title="${escapeHTML(t('cards.chipOriginArchiveTitle'))}">${escapeHTML(t('cards.chipOriginArchive'))}</span>`;
      }
      if (src.kind === 'provider') {
        const providerBadge = getLocalizedProviderBadge(src.id, state.providers);
        if (providerBadge) {
          return `<span class="provider-badge ${escapeHTML(providerBadge.badgeClass)}">${escapeHTML(providerBadge.label)}</span>`;
        }
        return `<span class="card-chip">${escapeHTML(src.id)}</span>`;
      }
      if (src.kind === 'webSource') {
        const lbl = src.id === 'github' ? t('table.sourceGithub') : t('table.sourceWeb');
        return `<span class="card-chip">${escapeHTML(lbl)}</span>`;
      }
      return `<span class="card-chip chip-origin-pc" title="${escapeHTML(t('cards.chipOriginPcTitle'))}">${escapeHTML(t('table.sourceRegistry'))}</span>`;
    })
    .join('');
}

function renderTableVersionCellHtml(colId, rowModel, st) {
  const tooltip = t('table.versionTooltip', {
    pc: st.localVersion || '-',
    archive: st.archiveVersion || '-',
    web: st.webVersion || '-',
  });

  if (colId === 'latestVersion') {
    const val = rowModel.latestVersion || '-';
    return `
      <td class="catalog-table-cell-version" title="${escapeHTML(tooltip)}">
        <span class="table-ver-val is-${escapeHTML(rowModel.latestVersionTone)}">${escapeHTML(val)}</span>
      </td>
    `;
  }

  if (colId === 'archiveVersion') {
    const val = rowModel.archiveVersion || '-';
    const webHint =
      state.activeTab === 'archive' && st.hasWebUpdate && rowModel.webVersion
        ? `<span class="table-ver-sub is-web">${escapeHTML(t('table.webHintPrefix', { version: rowModel.webVersion }))}</span>`
        : '';
    return `
      <td class="catalog-table-cell-version" title="${escapeHTML(tooltip)}">
        <div class="table-ver-stack">
          <span class="table-ver-val is-${escapeHTML(rowModel.archiveVersionTone)}">${escapeHTML(val)}</span>
          ${webHint}
        </div>
      </td>
    `;
  }

  // installedVersion
  const val = rowModel.installedVersion || '-';
  const archiveHint = rowModel.showArchiveHintInUpdates
    ? `<span class="table-ver-sub">${escapeHTML(t('table.archiveHintPrefix', { version: rowModel.archiveVersion }))}</span>`
    : '';
  return `
    <td class="catalog-table-cell-version" title="${escapeHTML(tooltip)}">
      <div class="table-ver-stack">
        <span class="table-ver-val is-${escapeHTML(rowModel.installedVersionTone)}">${escapeHTML(val)}</span>
        ${archiveHint}
      </div>
    </td>
  `;
}

function renderTableRowHtml(item, st, columns, selectedSet) {
  const isFav = item.inArchive && state.favorites.includes(item.id);
  const statusCfg = getStatusMeta(st.status);
  const isUpdatesTab = state.activeTab === 'updates';
  const isSelected = selectedSet.has(item.id);
  const rowModel = buildCatalogTableRowModel(item, st, {
    tab: state.activeTab,
    updateScope: state.updateScope,
  });

  const inlineChips = [];
  if (item.packageManager === 'nvm' && item.isActive) {
    inlineChips.push(
      `<span class="card-chip chip-install-silent" title="${escapeHTML(t('cards.chipActiveTitle'))}">⚡ ${escapeHTML(t('cards.chipActive'))}</span>`
    );
  } else if (item.inArchive && isItemNew(item)) {
    inlineChips.push(`<span class="card-chip chip-new">${escapeHTML(t('cards.chipNew'))}</span>`);
  } else if (item.softwareType === 'portable') {
    inlineChips.push(`<span class="card-chip">${escapeHTML(t('cards.chipPortable'))}</span>`);
  } else if (item.softwareType === 'driver') {
    inlineChips.push(`<span class="card-chip">${escapeHTML(t('cards.chipDriver'))}</span>`);
  }

  if (isUpdatesTab && item.inArchive) {
    const badge = getInstallModeBadge(item);
    if (badge) {
      const cls = badge.type === 'protected' ? 'chip-install-protected' : 'chip-install-silent';
      const label =
        badge.type === 'protected' ? `🛡️ ${t('cards.chipInstallProtected')}` : `⚡ ${t('cards.chipInstallSilent')}`;
      const title =
        badge.type === 'protected'
          ? t('cards.chipInstallProtectedTitle')
          : t('cards.chipInstallSilentTitle', { args: String(item.silentArgs || '').trim() });
      inlineChips.push(`<span class="card-chip ${cls}" title="${escapeHTML(title)}">${escapeHTML(label)}</span>`);
    }
  }

  const iconHtml = item.icon
    ? `<img class="table-item-icon" src="${escapeHTML(toMediaUrl(item.icon))}" width="24" height="24" loading="lazy" decoding="async" alt="">`
    : `<span class="table-item-icon-fallback" aria-hidden="true">${item.origin === 'pc' ? '💻' : '📦'}</span>`;

  const hasArchive = hasConfiguredArchivePath();
  const addToArchiveTitle = hasArchive
    ? t('cards.addToArchiveTitle')
    : formatActionTooltip(t('cards.addToArchiveTitle'), t('toolbar.archiveNotConfiguredReason'));
  const actionBtnHtml = item.inArchive
    ? `<button type="button" class="fav-btn table-action-btn ${isFav ? 'active' : ''}" data-fav-id="${escapeHTML(item.id)}" title="${escapeHTML(t('cards.favToggleTitle'))}" aria-label="${escapeHTML(t('cards.favAria'))}">★</button>`
    : item.origin === 'pc'
      ? `<button type="button" class="card-archive-btn table-action-btn" data-card-archive-id="${escapeHTML(item.id)}" ${hasArchive ? '' : 'disabled'} title="${escapeHTML(addToArchiveTitle)}" aria-label="${escapeHTML(t('cards.addToArchiveAria'))}">📥</button>`
      : '';

  const selectTitle = isUpdatesTab ? t('cards.selectForBatchTitle') : t('table.selectRowTitle');

  const cellsHtml = columns
    .map((col) => {
      if (col.id === 'select') {
        return `
          <td class="catalog-table-cell-select">
            <label class="card-select-wrap table-select-wrap" title="${escapeHTML(selectTitle)}">
              <input
                type="checkbox"
                class="card-select-checkbox"
                data-select-item-id="${escapeHTML(item.id)}"
                data-select-update-id="${escapeHTML(item.id)}"
                aria-label="${escapeHTML(item.name)}"
                ${isSelected ? 'checked' : ''}
              >
            </label>
          </td>
        `;
      }

      if (col.id === 'name') {
        return `
          <td class="catalog-table-cell-name">
            <div class="table-name-wrap">
              ${iconHtml}
              <div class="table-name-content">
                <span class="table-item-name" title="${escapeHTML(item.name)}">${escapeHTML(item.name)}</span>
                ${inlineChips.length > 0 ? `<span class="table-inline-chips">${inlineChips.join('')}</span>` : ''}
              </div>
            </div>
          </td>
        `;
      }

      if (col.id === 'packageId') {
        return rowModel.packageId
          ? `<td class="catalog-table-cell-pkgid"><code class="table-pkg-id" title="${escapeHTML(rowModel.packageId)}">${escapeHTML(rowModel.packageId)}</code></td>`
          : `<td class="catalog-table-cell-pkgid"><span class="table-empty-val">-</span></td>`;
      }

      if (col.kind === 'version') {
        return renderTableVersionCellHtml(col.id, rowModel, st);
      }

      if (col.id === 'source') {
        return `
          <td class="catalog-table-cell-source">
            <div class="table-source-badges">${renderTableSourceBadgesHtml(rowModel.sources)}</div>
          </td>
        `;
      }

      if (col.id === 'status') {
        return statusCfg
          ? `<td class="catalog-table-cell-status"><span class="status-pill is-${st.status}" title="${escapeHTML(statusCfg.title)}">${escapeHTML(statusCfg.label)}</span></td>`
          : `<td class="catalog-table-cell-status"><span class="table-empty-val">${escapeHTML(t('table.statusNotInstalled'))}</span></td>`;
      }

      return `<td class="catalog-table-cell-actions">${actionBtnHtml}</td>`;
    })
    .join('');

  return `
    <tr class="catalog-table-row status-${st.status} ${isSelected ? 'is-selected' : ''}" data-id="${escapeHTML(item.id)}">
      ${cellsHtml}
    </tr>
  `;
}

export function syncTableSelectAllCheckbox() {
  const grid = document.getElementById('grid');
  if (!grid) return;
  const master = grid.querySelector('#chkTableSelectAll');
  if (!(master instanceof HTMLInputElement)) return;

  const rowChecks = Array.from(grid.querySelectorAll('tbody .card-select-checkbox')).filter(
    (el) => el instanceof HTMLInputElement
  );
  const total = rowChecks.length;
  let checkedCount = 0;
  for (const cb of rowChecks) {
    if (cb.checked) checkedCount++;
  }

  master.disabled = total === 0 || (state.activeTab === 'updates' && state.isBatchActionRunning);
  master.checked = total > 0 && checkedCount === total;
  master.indeterminate = checkedCount > 0 && checkedCount < total;
}

function renderCatalogTableHtml(entries, hasSearch) {
  const columns = getCatalogTableColumns(state.activeTab, { updateScope: state.updateScope });
  const selectedSet = getSelectedIdsForTab(state.activeTab);
  const visibleIds = new Set(entries.map((e) => e.item.id));
  for (const id of [...selectedSet]) {
    if (!visibleIds.has(id)) selectedSet.delete(id);
  }

  const allSelected = entries.length > 0 && selectedSet.size === entries.length;
  const disabledHeaderAttr =
    entries.length === 0 || (state.activeTab === 'updates' && state.isBatchActionRunning) ? 'disabled' : '';

  const headerCellsHtml = columns
    .map((col) => {
      if (col.id === 'select') {
        return `
          <th class="catalog-table-th-select" scope="col">
            <label class="card-select-wrap table-select-wrap" title="${escapeHTML(t('table.selectAllAria'))}">
              <input
                type="checkbox"
                id="chkTableSelectAll"
                class="card-select-checkbox catalog-table-select-all"
                aria-label="${escapeHTML(t('table.selectAllAria'))}"
                ${allSelected ? 'checked' : ''}
                ${disabledHeaderAttr}
              >
            </label>
          </th>
        `;
      }
      if (col.id === 'actions') {
        return `<th class="catalog-table-th-actions" scope="col"><span class="sr-only">${escapeHTML(t(col.labelKey))}</span></th>`;
      }
      return `<th class="catalog-table-th-${escapeHTML(col.id)}" scope="col">${escapeHTML(t(col.labelKey))}</th>`;
    })
    .join('');

  let rowsHtml = '';
  if (!hasSearch) {
    rowsHtml = entries.map((e) => renderTableRowHtml(e.item, e.st, columns, selectedSet)).join('');
  } else {
    const coreMatches = entries.filter((e) => e.search.isCoreMatch);
    const descMatches = entries.filter((e) => !e.search.isCoreMatch);
    const parts = [];
    if (coreMatches.length > 0) {
      parts.push(coreMatches.map((e) => renderTableRowHtml(e.item, e.st, columns, selectedSet)).join(''));
    }
    if (descMatches.length > 0) {
      if (coreMatches.length > 0) {
        parts.push(
          `<tr class="catalog-table-divider-row"><td class="catalog-table-divider-cell" colspan="${columns.length}"><span>${escapeHTML(t('cards.alsoInDescriptions', { count: descMatches.length }))}</span></td></tr>`
        );
      }
      parts.push(descMatches.map((e) => renderTableRowHtml(e.item, e.st, columns, selectedSet)).join(''));
    }
    rowsHtml = parts.join('');
  }

  return `
    <div class="catalog-table-wrap">
      <table class="catalog-table" aria-label="${escapeHTML(t('table.ariaLabel'))}">
        <thead>
          <tr>${headerCellsHtml}</tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>
    </div>
  `;
}

function renderEmptyState() {
  if (state.activeTab === 'updates') {
    if ((state.isScanningInstalled || state.isCheckingProviders) && !state.hasScannedInstalled) {
      return `
        <div class="empty-state">
          <h3>${escapeHTML(t('empty.updatesScanningTitle'))}</h3>
          <p>${escapeHTML(t('empty.updatesScanningDesc'))}</p>
        </div>
      `;
    }
    const ignoredCount = state.ignoredUpdates.length;
    const ignoredNote =
      ignoredCount > 0
        ? `<p class="muted">${escapeHTML(t('empty.updatesIgnoredNotePrefix', { count: ignoredCount }))}<strong>🙈 ${escapeHTML(t('empty.updatesIgnoredNoteButton', { count: ignoredCount }))}</strong>${escapeHTML(t('empty.updatesIgnoredNoteSuffix'))}</p>`
        : '';
    return `
      <div class="empty-state">
        <h3>${escapeHTML(t('empty.updatesNoneTitle'))}</h3>
        <p>${escapeHTML(t('empty.updatesNoneDescPrefix'))}<strong>🌐 ${escapeHTML(t('toolbar.checkOnline'))}</strong>${escapeHTML(t('empty.updatesNoneDescMid'))}<strong>💻 ${escapeHTML(t('toolbar.checkLocal'))}</strong>${escapeHTML(t('empty.updatesNoneDescSuffix'))}</p>
        ${ignoredNote}
      </div>
    `;
  }

  if (state.activeTab === 'installed') {
    if ((state.isScanningInstalled || state.isCheckingProviders) && !state.hasScannedInstalled) {
      return `
        <div class="empty-state">
          <h3>${escapeHTML(t('empty.installedScanningTitle'))}</h3>
          <p>${escapeHTML(t('empty.installedScanningDesc'))}</p>
        </div>
      `;
    }
    return `
      <div class="empty-state">
        <h3>${escapeHTML(t('empty.installedNoneTitle'))}</h3>
        <p>${escapeHTML(t('empty.installedNoneDescPrefix'))}<strong>💻 ${escapeHTML(t('toolbar.checkLocal'))}</strong>${escapeHTML(t('empty.installedNoneDescSuffix'))}</p>
      </div>
    `;
  }

  if (state.activeTab === 'archive' && !hasConfiguredArchivePath()) {
    return `
      <div class="empty-state empty-state-archive-setup">
        <h3>🗄️ ${escapeHTML(t('empty.archiveNotConfiguredTitle'))}</h3>
        <p>${escapeHTML(t('empty.archiveNotConfiguredDesc'))}</p>
        <div class="empty-state-actions">
          <button type="button" class="btn btn-primary" data-empty-action="configure-archive">
            ⚙️ ${escapeHTML(t('empty.archiveConfigureBtn'))}
          </button>
        </div>
      </div>
    `;
  }

  if (state.catalog.length === 0) {
    return `
      <div class="empty-state">
        <h3>${escapeHTML(t('empty.archiveEmptyTitle'))}</h3>
        <p>${escapeHTML(t('empty.archiveEmptyDescPrefix'))}<strong>🗄️ ${escapeHTML(t('toolbar.checkArchive'))}</strong>${escapeHTML(t('empty.archiveEmptyDescSuffix'))}</p>
      </div>
    `;
  }

  return `
    <div class="empty-state">
      <h3>${escapeHTML(t('empty.noMatchesTitle'))}</h3>
      <p>${escapeHTML(t('empty.noMatchesDesc'))}</p>
    </div>
  `;
}

export function getPendingArchiveWebUpdateItems() {
  const visibleHidden = state.settings.visibleHiddenCats || [];
  const items = [];
  for (const item of state.packages) {
    if (!item.inArchive) continue;
    if (!isPackageVisible(item, visibleHidden)) continue;
    if (!isItemVisibleForTab(item, 'updates')) continue;
    const st = getItemStatus(item);
    if (st.hasWebUpdate && !st.isIgnoredUpdate && canDownloadOnline(item)) {
      items.push(item);
    }
  }
  return items;
}

export function getSelectedDownloadableArchiveUpdateItems(entries = null) {
  const activeEntries = entries ?? getVisibleUpdateEntries();
  return getSelectedDownloadableArchiveItems(activeEntries, state.selectedUpdateIds);
}

export function getVisibleUpdateEntries() {
  if (state.activeTab !== 'updates') return [];
  return getFilteredAndSortedEntries().entries;
}

export function renderUpdatesBatchBar(entries = null) {
  const bar = document.getElementById('updatesBatchBar');
  if (!bar) return;

  if (state.activeTab !== 'updates') {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }

  const activeEntries = entries ?? getVisibleUpdateEntries();
  const visibleIds = new Set(activeEntries.map((e) => e.item.id));
  for (const id of [...state.selectedUpdateIds]) {
    if (!visibleIds.has(id)) state.selectedUpdateIds.delete(id);
  }

  const hasArchive = hasConfiguredArchivePath();
  const selectedCount = state.selectedUpdateIds.size;
  const totalCount = activeEntries.length;
  const allSelected = totalCount > 0 && selectedCount === totalCount;
  const someSelected = selectedCount > 0 && selectedCount < totalCount;
  const pendingArchiveDownloads = hasArchive ? getPendingArchiveWebUpdateItems().length : 0;
  const selectedArchiveDownloads = hasArchive ? getSelectedDownloadableArchiveUpdateItems(activeEntries).length : 0;
  const ignoredCount = state.ignoredUpdates.length;

  const selectedEntries = activeEntries.filter((e) => state.selectedUpdateIds.has(e.item.id));
  const modeSourceEntries = selectedCount > 0 ? selectedEntries : activeEntries;
  let silentCount = 0;
  let protectedCount = 0;
  let adwareConflictCount = 0;

  for (const { item } of modeSourceEntries) {
    const policyEval = evaluateItemPolicy(item, 'update');
    if (policyEval.adwareConflict) adwareConflictCount++;
    if (!item.inArchive) continue;
    const badge = getInstallModeBadge(item);
    if (badge?.type === 'silent') silentCount++;
    else if (badge?.type === 'protected') protectedCount++;
  }

  const anySilentOnly =
    activeEntries.length > 0 && activeEntries.every(({ item }) => evaluateItemPolicy(item, 'update').silentOnly);
  const allVisibleBlocked =
    totalCount > 0 && activeEntries.every(({ item }) => !evaluateItemPolicy(item, 'update').allowed);
  const allSelectedBlocked =
    selectedCount > 0 && selectedEntries.every(({ item }) => !evaluateItemPolicy(item, 'update').allowed);

  const dlAllDisabled = !hasArchive || pendingArchiveDownloads === 0 || state.isBatchActionRunning;
  const dlAllReason = !hasArchive
    ? t('toolbar.archiveNotConfiguredReason')
    : state.isBatchActionRunning
      ? t('batch.disabledRunning')
      : pendingArchiveDownloads === 0
        ? t('batch.disabledNoArchiveDownloads')
        : '';
  const dlAllTitle = formatActionTooltip(t('batch.downloadOnlineToArchiveTitle'), dlAllReason);

  const dlSelDisabled = !hasArchive || selectedArchiveDownloads === 0 || state.isBatchActionRunning;
  const dlSelReason = !hasArchive
    ? t('toolbar.archiveNotConfiguredReason')
    : state.isBatchActionRunning
      ? t('batch.disabledRunning')
      : selectedArchiveDownloads === 0
        ? t('batch.disabledNoSelectedArchiveDownloads')
        : '';
  const dlSelTitle = formatActionTooltip(t('batch.downloadSelectedOnlineToArchiveTitle'), dlSelReason);

  const updateAllDisabled = totalCount === 0 || state.isBatchActionRunning || allVisibleBlocked;
  const updateAllReason = state.isBatchActionRunning
    ? t('batch.disabledRunning')
    : totalCount === 0
      ? t('batch.disabledNoUpdates')
      : allVisibleBlocked
        ? t('batch.disabledPolicyBlocked')
        : '';
  const updateAllTitle = formatActionTooltip(t('batch.updateAllTitle'), updateAllReason);

  const updateSelDisabled = selectedCount === 0 || state.isBatchActionRunning || allSelectedBlocked;
  const updateSelReason = state.isBatchActionRunning
    ? t('batch.disabledRunning')
    : selectedCount === 0
      ? t('batch.disabledNoSelectedUpdates')
      : allSelectedBlocked
        ? t('batch.disabledPolicyBlocked')
        : '';
  const updateSelTitle = formatActionTooltip(t('batch.updateSelectedTitle'), updateSelReason);

  const ignoredTitle = t('batch.ignoredButtonTitle');

  const modePills = [];
  if (anySilentOnly) {
    modePills.push(
      `<span class="batch-mode-pill is-silent" title="${escapeHTML(t('batch.policySilentOnlyTitle'))}">🔒 ${escapeHTML(t('batch.policySilentOnly'))}</span>`
    );
  }
  if (silentCount > 0) {
    modePills.push(
      `<span class="batch-mode-pill is-silent" title="${escapeHTML(t('batch.pillSilentTitle'))}">⚡ ${escapeHTML(t('batch.pillSilent', { count: silentCount }))}</span>`
    );
  }
  if (protectedCount > 0) {
    modePills.push(
      `<span class="batch-mode-pill is-protected" title="${escapeHTML(t('batch.pillProtectedTitle'))}">🛡️ ${escapeHTML(t('batch.pillProtected', { count: protectedCount }))}</span>`
    );
  }
  if (adwareConflictCount > 0) {
    modePills.push(
      `<span class="batch-mode-pill is-protected" title="${escapeHTML(t('batch.pillAdwareConflictTitle'))}">🚫 ${escapeHTML(t('batch.pillAdwareConflict', { count: adwareConflictCount }))}</span>`
    );
  }
  const modePillsHtml = modePills.length > 0 ? `<div class="batch-mode-pills">${modePills.join('')}</div>` : '';

  bar.hidden = false;
  bar.innerHTML = `
    <div class="batch-bar-left">
      <label class="batch-select-all">
        <input type="checkbox" id="chkSelectAllUpdates" ${allSelected ? 'checked' : ''} ${totalCount === 0 || state.isBatchActionRunning ? 'disabled' : ''}>
        <span>${escapeHTML(t('batch.selectAll'))}</span>
      </label>
      <span class="batch-selected-count">${escapeHTML(t('batch.selectedOfTotal', { selected: selectedCount, total: totalCount }))}</span>
      ${modePillsHtml}
    </div>
    <div class="batch-bar-right">
      <button type="button" class="btn btn-ghost btn-ignored-list" id="btnOpenIgnoreList" title="${escapeHTML(ignoredTitle)}" aria-description="${escapeHTML(ignoredTitle)}">
        🙈 ${escapeHTML(t('batch.ignoredButton', { count: ignoredCount }))}
      </button>
      <button type="button" class="btn btn-online" id="btnBatchDownloadArchive" ${dlAllDisabled ? 'disabled' : ''} title="${escapeHTML(dlAllTitle)}" aria-description="${escapeHTML(dlAllTitle)}">
        ⬇️ ${escapeHTML(t('batch.downloadOnlineToArchive'))} <span class="btn-count-badge">${pendingArchiveDownloads}</span>
      </button>
      <button type="button" class="btn btn-ghost" id="btnBatchDownloadSelectedArchive" ${dlSelDisabled ? 'disabled' : ''} title="${escapeHTML(dlSelTitle)}" aria-description="${escapeHTML(dlSelTitle)}">
        📥 ${escapeHTML(t('batch.downloadSelectedOnlineToArchive'))} <span class="btn-count-badge">${selectedArchiveDownloads}</span>
      </button>
      <button type="button" class="btn btn-primary" id="btnUpdateAll" ${updateAllDisabled ? 'disabled' : ''} title="${escapeHTML(updateAllTitle)}" aria-description="${escapeHTML(updateAllTitle)}">
        ⬆️ ${escapeHTML(t('batch.updateAll'))} <span class="btn-count-badge">${totalCount}</span>
      </button>
      <button type="button" class="btn btn-ghost" id="btnBatchUpdateSelected" ${updateSelDisabled ? 'disabled' : ''} title="${escapeHTML(updateSelTitle)}" aria-description="${escapeHTML(updateSelTitle)}">
        ⬆️ ${escapeHTML(t('batch.updateSelected'))} <span class="btn-count-badge">${selectedCount}</span>
      </button>
    </div>
  `;

  const chkAll = bar.querySelector('#chkSelectAllUpdates');
  if (chkAll instanceof HTMLInputElement) {
    chkAll.indeterminate = someSelected;
  }
}

export function renderScanProgressBanner() {
  const host = document.getElementById('scanProgressBanner');
  if (!host) return;

  if (state.activeTab !== 'updates' && state.activeTab !== 'installed') {
    host.hidden = true;
    host.innerHTML = '';
    return;
  }

  let banner = formatScanProgressBanner(state.installedScanProgress, {
    tab: state.activeTab,
    isCheckingProviders: state.isCheckingProviders,
    t,
  });

  if (state.isScanningInstalled && !banner.visible) {
    banner = {
      visible: true,
      headline:
        state.activeTab === 'installed'
          ? t('scanBanner.fallbackInstalledHeadline')
          : t('scanBanner.fallbackUpdatesHeadline'),
      subtext: t('scanBanner.fallbackSubtext'),
      percent: null,
      indeterminate: true,
      completed: 0,
      total: 0,
      chips: [],
    };
  }

  if (banner.visible) {
    const pctHtml =
      typeof banner.percent === 'number' && !banner.indeterminate
        ? `<span class="pc-scan-pct">${banner.percent}%</span>`
        : '';
    const fillCls = banner.indeterminate ? 'pc-scan-progress-fill is-indeterminate' : 'pc-scan-progress-fill is-active';
    const fillStyle = banner.indeterminate ? '' : `style="width: ${banner.percent ?? 10}%"`;

    const chipsHtml =
      banner.chips.length > 0
        ? `<div class="pc-scan-sources">
            ${banner.chips
              .map((chip) => {
                const statusCls =
                  chip.status === 'done' ? 'is-done' : chip.status === 'error' ? 'is-error' : 'is-running';
                const icon = chip.status === 'done' ? '✓' : chip.status === 'error' ? '⚠️' : '⏳';
                const titleAttr = chip.error ? ` title="${escapeHTML(chip.error)}"` : '';
                return `<span class="pc-scan-chip ${statusCls}"${titleAttr}>${icon} ${escapeHTML(chip.label)}</span>`;
              })
              .join('')}
          </div>`
        : '';

    host.hidden = false;
    host.innerHTML = `
      <div class="pc-scan-banner" role="status" aria-live="polite">
        <div class="pc-scan-banner-top">
          <div class="pc-scan-banner-title">
            <span class="pc-scan-spinner" aria-hidden="true"></span>
            <strong class="pc-scan-headline">${escapeHTML(banner.headline)}</strong>
          </div>
          <div class="pc-scan-meta">
            <span>${escapeHTML(banner.subtext)}</span>
            ${pctHtml}
          </div>
        </div>
        <div class="pc-scan-progress-track">
          <div class="${fillCls}" ${fillStyle}></div>
        </div>
        ${chipsHtml}
      </div>
    `;
    return;
  }

  if (
    state.activeTab === 'updates' &&
    Array.isArray(state.lastScanFailedProviders) &&
    state.lastScanFailedProviders.length > 0
  ) {
    const names = formatSourceNameList(
      state.lastScanFailedProviders.map((p) => p.name || p.id),
      { t }
    );
    const detailsTitle = state.lastScanFailedProviders
      .map((p) => `${p.name || p.id}: ${p.error || t('scanBanner.defaultError')}`)
      .join('\n');
    host.hidden = false;
    host.innerHTML = `
      <div class="pc-scan-banner is-warning" role="status" title="${escapeHTML(detailsTitle)}">
        <div class="pc-scan-warning-row">
          <span class="pc-scan-warning-text">⚠️ ${escapeHTML(t('scanBanner.warningFailedPrefix'))}<strong>${escapeHTML(names)}</strong>${escapeHTML(t('scanBanner.warningFailedSuffix'))}</span>
          <div class="pc-scan-warning-actions">
            <button type="button" class="btn btn-ghost btn-xs" data-scan-banner-action="retry-scan">🔄 ${escapeHTML(t('common.retry'))}</button>
            <button type="button" class="btn btn-ghost btn-xs" data-scan-banner-action="dismiss-warning" title="${escapeHTML(t('scanBanner.dismissWarning'))}" aria-label="${escapeHTML(t('scanBanner.dismissWarning'))}">✕</button>
          </div>
        </div>
      </div>
    `;
    return;
  }

  host.hidden = true;
  host.innerHTML = '';
}

export function renderCatalogGrid() {
  updateNavCounts();
  renderScanProgressBanner();

  const grid = document.getElementById('grid');
  const countEl = document.getElementById('catalogCountDisplay');
  const countSub = document.getElementById('catalogCountSub');
  if (!grid) return;

  const visibleHidden = state.settings.visibleHiddenCats || [];
  const baseCount = getTabBaseCount(visibleHidden);
  const { entries, hasSearch } = getFilteredAndSortedEntries();

  if (countEl) countEl.textContent = String(entries.length);
  if (countSub) {
    countSub.textContent =
      entries.length === baseCount ? t('toolbar.programs') : t('toolbar.ofCount', { total: baseCount });
  }

  if (state.activeTab === 'updates') {
    renderUpdatesBatchBar(entries);
  }

  if (entries.length === 0) {
    grid.classList.remove('is-table-view');
    grid.innerHTML = renderEmptyState();
    return;
  }

  const isTableView = getCatalogViewMode() === 'table';
  grid.classList.toggle('is-table-view', isTableView);

  if (isTableView) {
    grid.innerHTML = renderCatalogTableHtml(entries, hasSearch);
    syncTableSelectAllCheckbox();
    queuePcIconExtraction(entries);
    return;
  }

  if (!hasSearch) {
    grid.innerHTML = entries.map((e) => renderCardHtml(e.item, e.st)).join('');
    queuePcIconExtraction(entries);
    return;
  }

  const coreMatches = entries.filter((e) => e.search.isCoreMatch);
  const descMatches = entries.filter((e) => !e.search.isCoreMatch);

  const htmlParts = [];
  if (coreMatches.length > 0) {
    htmlParts.push(coreMatches.map((e) => renderCardHtml(e.item, e.st)).join(''));
  }
  if (descMatches.length > 0) {
    if (coreMatches.length > 0) {
      htmlParts.push(
        `<div class="grid-section-divider"><span>${escapeHTML(t('cards.alsoInDescriptions', { count: descMatches.length }))}</span></div>`
      );
    }
    htmlParts.push(descMatches.map((e) => renderCardHtml(e.item, e.st)).join(''));
  }

  grid.innerHTML = htmlParts.join('');
  queuePcIconExtraction(entries);
}
