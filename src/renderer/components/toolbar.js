import { isCatalogFilterOptionAvailable } from '../../shared/catalog-filter-logic.ts';
import { isPackageVisible, matchesUpdateScope } from '../../shared/unified-packages.ts';
import {
  getActiveFilterMode,
  getActiveOriginFilter,
  getActiveSortMode,
  getActiveTag,
  getCatalogViewMode,
  getItemStatus,
  getTabCounts,
  getTotalDevPendingUpdates,
  getUpdateScope,
  getUsableProviders,
  hasConfiguredArchivePath,
  isDevTabEnabled,
  isItemVisibleForTab,
  isProviderUsable,
  setActiveFilterMode,
  setActiveOriginFilter,
  setActiveSortMode,
  setActiveTag,
  setCatalogViewMode,
  setUpdateScope,
  state,
} from '../state.ts';
import { closestEl, qsa, qsInput, qsSelect } from '../utils/dom.ts';
import { getI18nLocale, t } from '../utils/i18n.ts';
import { escapeHTML } from '../utils/sanitize.ts';

const MORE_MENU_TOOLTIP_KEYS = Object.freeze({
  'add-software': 'toolbar.menuAddSoftwareTitle',
  'auto-detect-all': 'toolbar.menuAutoDetectAllTitle',
  'winget-matcher': 'toolbar.menuWingetMatcherTitle',
  'auto-resolve-archive': 'toolbar.menuAutoResolveArchiveTitle',
  'archive-cleaner': 'toolbar.menuArchiveCleanerTitle',
  'scan-update': 'toolbar.menuScanUpdateTitle',
  'scan-full': 'toolbar.menuScanFullTitle',
});

function formatActionTooltip(baseTitle, disabledReason = '') {
  const cleanReason = String(disabledReason || '').trim();
  const cleanBase = String(baseTitle || '').trim();
  if (!cleanReason) return cleanBase;
  if (!cleanBase) return cleanReason;
  return `${cleanReason} - ${cleanBase}`;
}

function syncArchiveActionStates() {
  const hasArchive = hasConfiguredArchivePath();
  const noArchiveReason = hasArchive ? '' : t('toolbar.archiveNotConfiguredReason');

  const checkAllBtn = document.getElementById('btnCheckAllUpdates');
  if (checkAllBtn instanceof HTMLButtonElement) {
    const title = hasArchive ? t('toolbar.checkAllUpdatesTitle') : t('toolbar.checkAllUpdatesNoArchiveTitle');
    checkAllBtn.title = title;
    checkAllBtn.setAttribute('aria-description', title);
  }

  const checkArchiveBtn = document.getElementById('btnCheckArchive');
  if (checkArchiveBtn instanceof HTMLButtonElement) {
    checkArchiveBtn.disabled = !hasArchive;
    const title = formatActionTooltip(t('toolbar.checkArchiveTitle'), noArchiveReason);
    checkArchiveBtn.title = title;
    checkArchiveBtn.setAttribute('aria-description', title);
  }

  const moreMenu = document.getElementById('moreActionsMenu');
  if (moreMenu) {
    qsa(moreMenu, '[data-toolbar-action]').forEach((item) => {
      if (!(item instanceof HTMLButtonElement)) return;
      const action = item.dataset.toolbarAction || '';
      const key = MORE_MENU_TOOLTIP_KEYS[action];
      const baseTitle = key ? t(key) : item.title || '';
      item.disabled = !hasArchive;
      const title = formatActionTooltip(baseTitle, noArchiveReason);
      item.title = title;
      item.setAttribute('aria-description', title);
    });
  }
}

function getOriginFilterOptionsForTab(tab) {
  if (tab === 'updates') {
    const scope = getUpdateScope();
    const options = [{ id: 'all', label: t('toolbar.originAll') }];
    if (scope !== 'archive') {
      options.push(
        { id: 'in-archive', label: t('toolbar.originInArchive') },
        { id: 'not-in-archive', label: t('toolbar.originNotInArchive') }
      );
    }
    for (const provider of getUsableProviders({ capability: 'listUpgrades', excludeIds: ['archive'] })) {
      options.push({ id: provider.id, label: provider.name });
    }
    return options;
  }
  if (tab === 'installed') {
    const options = [
      { id: 'all', label: t('toolbar.originAll') },
      { id: 'in-archive', label: t('toolbar.originInArchive') },
      { id: 'not-in-archive', label: t('toolbar.originNotInArchive') },
    ];
    for (const provider of getUsableProviders({ capability: 'listInstalled', excludeIds: ['archive'] })) {
      options.push({ id: provider.id, label: provider.name });
    }
    return options;
  }
  return null;
}

export function renderAuthHeaderControls() {
  const container = document.getElementById('authHeaderControls');
  if (!(container instanceof HTMLElement)) return;

  const auth = /** @type {Record<string, any>} */ (state.authStatus || {});
  if (!auth.enabled) {
    container.hidden = true;
    container.innerHTML = '';
    return;
  }

  container.hidden = false;
  if (auth.isAuthenticated) {
    const displayUser = String(auth.authenticatedUser || auth.username || 'Admin').trim() || 'Admin';
    container.innerHTML = `
      <span class="auth-user-badge" title="${escapeHTML(t('header.authLoggedInTitle', { user: displayUser }))}">🔓 ${escapeHTML(displayUser)}</span>
      <button type="button" class="auth-header-btn is-logout" data-auth-header-action="logout" title="${escapeHTML(t('header.authLogoutTitle'))}">${escapeHTML(t('header.authLogout'))}</button>
    `;
    return;
  }

  container.innerHTML = `
    <button type="button" class="auth-header-btn is-locked" data-auth-header-action="login" title="${escapeHTML(t('header.authLoginTitle'))}">🔒 ${escapeHTML(t('header.authLogin'))}</button>
  `;
}

export function renderAdminSessionButton() {
  const btn = document.getElementById('btnAdminSessionToggle');
  if (!(btn instanceof HTMLButtonElement)) return;

  const status = /** @type {Record<string, any>} */ (state.adminSession || {});
  if (status.supported === false) {
    btn.hidden = true;
    return;
  }

  btn.hidden = false;
  btn.classList.remove('is-off', 'is-active', 'is-elevated', 'is-busy');

  if (state.adminSessionBusy) {
    btn.disabled = true;
    btn.classList.add('is-busy');
    btn.textContent = `⏳ ${t('header.adminModeBusy')}`;
    btn.title = t('header.adminModeBusyTitle');
    return;
  }

  if (status.mode === 'elevated' || status.isProcessElevated) {
    btn.disabled = true;
    btn.classList.add('is-elevated');
    btn.textContent = `🛡️ ${t('header.adminModeElevated')}`;
    btn.title = t('header.adminModeElevatedTitle');
    return;
  }

  if (status.mode === 'active' || status.isSessionActive) {
    btn.disabled = false;
    btn.classList.add('is-active');
    btn.textContent = `🛡️ ${t('header.adminModeActive')}`;
    btn.title = t('header.adminModeActiveTitle');
    return;
  }

  btn.disabled = false;
  btn.classList.add('is-off');
  btn.textContent = `🛡️ ${t('header.adminModeOff')}`;
  btn.title = t('header.adminModeOffTitle');
}

let lastSyncedTrayUpdateCount = null;

/**
 * Merkt sich den zuletzt vom Main-Prozess an das Tray gemeldeten Update-Zaehler,
 * damit bei einer Abweichung sofort wieder der aktuelle Renderer-Stand synchronisiert wird.
 * @param {unknown} count
 */
export function syncKnownTrayUpdateCount(count) {
  if (count === null || count === undefined) {
    lastSyncedTrayUpdateCount = null;
    return;
  }
  const num = Number(count);
  lastSyncedTrayUpdateCount = Number.isFinite(num) ? Math.max(0, Math.trunc(num)) : null;
}

export function updateNavCounts() {
  const counts = getTabCounts();
  const updatesEl = document.getElementById('navCountUpdates');
  const installedEl = document.getElementById('navCountInstalled');
  const archiveEl = document.getElementById('navCountArchive');
  const bundlesEl = document.getElementById('navCountBundles');
  const devEl = document.getElementById('navCountDev');

  if (updatesEl) {
    updatesEl.textContent = String(counts.updates);
    updatesEl.classList.toggle('has-updates', counts.updates > 0);
  }
  if (installedEl) installedEl.textContent = String(counts.installed);
  if (archiveEl) archiveEl.textContent = String(counts.archive);
  if (bundlesEl) bundlesEl.textContent = String(counts.bundles);
  if (devEl) {
    devEl.textContent = String(counts.dev ?? 0);
    devEl.classList.toggle('has-updates', getTotalDevPendingUpdates() > 0);
  }

  const updateCount = Number.isFinite(counts.updates) ? Math.max(0, Math.trunc(counts.updates)) : 0;
  if (updateCount !== lastSyncedTrayUpdateCount) {
    lastSyncedTrayUpdateCount = updateCount;
    if (typeof window.electronAPI?.syncTrayUpdateCount === 'function') {
      void window.electronAPI.syncTrayUpdateCount(updateCount);
    }
  }
}

function renderOriginFilterBar() {
  const bar = document.getElementById('originFilterBar');
  if (!bar) return;

  const options = getOriginFilterOptionsForTab(state.activeTab);
  if (!options) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }

  let active = getActiveOriginFilter();
  if (!options.some((opt) => opt.id === active)) {
    active = 'all';
    setActiveOriginFilter('all');
  }

  let scopeHtml = '';
  if (state.activeTab === 'updates') {
    const hasArchive = hasConfiguredArchivePath();
    let activeScope = getUpdateScope();
    if (!hasArchive && activeScope === 'archive') {
      activeScope = 'installed';
      setUpdateScope('installed');
    }
    const noArchiveTitle = t('toolbar.archiveNotConfiguredReason');
    const scopes = [
      { id: 'installed', label: `💻 ${t('toolbar.updateScopeInstalled')}`, disabled: false, title: '' },
      {
        id: 'archive',
        label: `🗄️ ${t('toolbar.updateScopeArchive')}`,
        disabled: !hasArchive,
        title: hasArchive ? '' : noArchiveTitle,
      },
      { id: 'both', label: `📦 ${t('toolbar.updateScopeBoth')}`, disabled: false, title: '' },
    ];
    scopeHtml = `
      <div class="update-scope-group" role="group" aria-label="${escapeHTML(t('toolbar.updateScopeAria'))}">
        ${scopes
          .map(
            (s) =>
              `<button type="button" class="update-scope-chip ${activeScope === s.id ? 'active' : ''}" data-update-scope="${escapeHTML(s.id)}" aria-pressed="${activeScope === s.id ? 'true' : 'false'}" ${s.disabled ? 'disabled' : ''}${s.title ? ` title="${escapeHTML(s.title)}"` : ''}>${escapeHTML(s.label)}</button>`
          )
          .join('')}
      </div>
      <span class="origin-filter-divider" aria-hidden="true"></span>
    `;
  }

  bar.hidden = false;
  bar.innerHTML =
    scopeHtml +
    options
      .map(
        (opt) =>
          `<button type="button" class="origin-chip ${active === opt.id ? 'active' : ''}" data-origin-filter="${escapeHTML(opt.id)}">${escapeHTML(opt.label)}</button>`
      )
      .join('');
}

function renderViewModeToggle() {
  const container = document.getElementById('viewModeToggle');
  if (!container) return;
  const currentMode = getCatalogViewMode();
  qsa(container, '[data-view-mode]').forEach((btn) => {
    const isActive = btn.dataset.viewMode === currentMode;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  });
}

export function syncToolbarForTab() {
  const devEnabled = isDevTabEnabled();
  if (!devEnabled && state.activeTab === 'dev') {
    state.activeTab = 'updates';
  }
  const tab = state.activeTab;
  const isCatalogView = tab === 'updates' || tab === 'installed' || tab === 'archive';

  const navTabDev = document.getElementById('navTabDev');
  if (navTabDev) navTabDev.hidden = !devEnabled;

  qsa(document, '#mainNav .nav-tab').forEach((btn) => {
    const isActive = btn.dataset.mainTab === tab;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });

  const mainToolbar = document.getElementById('mainToolbar');
  if (mainToolbar) mainToolbar.hidden = !isCatalogView;

  const filterSelect = qsSelect(document, '#filterSelect');
  if (filterSelect) {
    filterSelect.hidden = !isCatalogView;
    if (isCatalogView) {
      qsa(filterSelect, 'option').forEach((opt) => {
        if (opt instanceof HTMLOptionElement) {
          opt.hidden = !isCatalogFilterOptionAvailable(tab, opt.value);
        }
      });
      const mode = getActiveFilterMode(tab);
      filterSelect.value = mode;
      if (filterSelect.selectedOptions[0]?.hidden) {
        setActiveFilterMode('all', tab);
        filterSelect.value = 'all';
      }
    }
  }

  const sortSelect = qsSelect(document, '#sortSelect');
  if (sortSelect) {
    qsa(sortSelect, 'option[data-archive-only="true"]').forEach((opt) => {
      opt.hidden = tab !== 'archive';
    });
    const mode = getActiveSortMode();
    sortSelect.value = mode;
    if (sortSelect.selectedOptions[0]?.hidden) {
      setActiveSortMode('az');
      sortSelect.value = 'az';
    }
  }

  renderViewModeToggle();
  syncArchiveActionStates();
  renderOriginFilterBar();
  renderTagChips();

  const updatesBatchBar = document.getElementById('updatesBatchBar');
  if (updatesBatchBar) updatesBatchBar.hidden = tab !== 'updates';

  const updateQueuePanel = document.getElementById('updateQueuePanel');
  if (updateQueuePanel && tab !== 'updates') updateQueuePanel.hidden = true;

  const grid = document.getElementById('grid');
  const bundlesView = document.getElementById('bundlesView');
  const discoverView = document.getElementById('discoverView');
  const devView = document.getElementById('devView');
  if (grid) grid.hidden = !isCatalogView;
  if (bundlesView) bundlesView.hidden = tab !== 'bundles';
  if (discoverView) discoverView.hidden = tab !== 'discover';
  if (devView) devView.hidden = tab !== 'dev';
}

export function renderTagChips() {
  const container = document.getElementById('tagContainer');
  const tagsDetails = document.getElementById('tagsDetails');
  if (!container) return;

  const tab = state.activeTab;
  const isCatalogView = tab === 'updates' || tab === 'installed' || tab === 'archive';
  if (!isCatalogView) {
    if (tagsDetails) tagsDetails.hidden = true;
    return;
  }

  const visibleHidden = state.settings.visibleHiddenCats || [];
  const allTags = new Set();

  for (const item of state.packages) {
    if (!isPackageVisible(item, visibleHidden)) continue;
    if (!item.inArchive && item.origin === 'pc' && item.pcSource !== 'registry' && item.packageManager) {
      if (!isProviderUsable(item.packageManager)) continue;
    }
    if (!isItemVisibleForTab(item, tab)) continue;

    if (tab === 'archive') {
      if (!item.inArchive) continue;
    } else if (tab === 'installed') {
      if (!item.isInstalled) continue;
    } else if (tab === 'updates') {
      if (item.origin === 'pc' && item.packageManager && !isProviderUsable(item.packageManager)) continue;
      const st = getItemStatus(item);
      if (!matchesUpdateScope(item, st, state.updateScope)) continue;
    }

    for (const tag of item.tags || []) {
      if (tag) allTags.add(tag);
    }
  }

  const activeTag = getActiveTag(tab);
  if (activeTag && !allTags.has(activeTag)) {
    setActiveTag(null, tab);
  }
  const effectiveActiveTag = getActiveTag(tab);

  if (tagsDetails) {
    tagsDetails.hidden = tab !== 'archive' && allTags.size === 0;
  }

  const locale = getI18nLocale() || 'en';
  const chips = [
    `<button type="button" class="tag-chip ${!effectiveActiveTag ? 'active' : ''}" data-tag="all">${escapeHTML(t('common.all'))}</button>`,
    ...Array.from(allTags)
      .sort((a, b) => a.localeCompare(b, locale))
      .map(
        (tag) =>
          `<button type="button" class="tag-chip ${effectiveActiveTag === tag ? 'active' : ''}" data-tag="${escapeHTML(tag)}">${escapeHTML(tag)}</button>`
      ),
  ];

  container.innerHTML = chips.join('');
}

export function initToolbar(handlers) {
  const mainNav = document.getElementById('mainNav');
  const searchInput = qsInput(document, '#searchInput');
  const clearSearchBtn = document.getElementById('clearSearchBtn');
  const sortSelect = qsSelect(document, '#sortSelect');
  const filterSelect = qsSelect(document, '#filterSelect');
  const originFilterBar = document.getElementById('originFilterBar');
  const tagContainer = document.getElementById('tagContainer');
  const moreBtn = document.getElementById('btnMoreActions');
  const moreMenu = document.getElementById('moreActionsMenu');
  const legendBtn = document.getElementById('btnLegendToggle');
  const legendPopover = document.getElementById('legendPopover');

  const closePopovers = () => {
    if (moreMenu) moreMenu.hidden = true;
    if (legendPopover) legendPopover.hidden = true;
  };

  mainNav?.addEventListener('click', (e) => {
    const tabBtn = closestEl(e.target, '[data-main-tab]');
    if (!tabBtn) return;
    const nextTab = tabBtn.dataset.mainTab;
    if (!nextTab || nextTab === state.activeTab) return;
    closePopovers();
    handlers.onTabChange?.(nextTab);
  });

  searchInput?.addEventListener('input', () => {
    state.searchQuery = searchInput.value;
    if (clearSearchBtn) clearSearchBtn.hidden = state.searchQuery.length === 0;
    handlers.onFilterChange();
  });

  clearSearchBtn?.addEventListener('click', () => {
    if (!searchInput) return;
    searchInput.value = '';
    state.searchQuery = '';
    clearSearchBtn.hidden = true;
    handlers.onFilterChange();
    searchInput.focus();
  });

  sortSelect?.addEventListener('change', () => {
    setActiveSortMode(sortSelect.value);
    handlers.onFilterChange();
  });

  filterSelect?.addEventListener('change', () => {
    setActiveFilterMode(filterSelect.value);
    handlers.onFilterChange();
  });

  document.getElementById('viewModeToggle')?.addEventListener('click', async (e) => {
    const btn = closestEl(e.target, '[data-view-mode]');
    if (!btn) return;
    const nextMode = btn.dataset.viewMode;
    if (!nextMode || nextMode === getCatalogViewMode()) return;
    await setCatalogViewMode(nextMode);
    renderViewModeToggle();
    handlers.onViewModeChange?.(nextMode);
  });

  originFilterBar?.addEventListener('click', (e) => {
    const scopeBtn = closestEl(e.target, '[data-update-scope]');
    if (scopeBtn) {
      if (scopeBtn instanceof HTMLButtonElement && scopeBtn.disabled) return;
      setUpdateScope(scopeBtn.dataset.updateScope);
      renderOriginFilterBar();
      renderTagChips();
      handlers.onFilterChange();
      return;
    }

    const chip = closestEl(e.target, '[data-origin-filter]');
    if (!chip) return;
    setActiveOriginFilter(chip.dataset.originFilter);
    renderOriginFilterBar();
    handlers.onFilterChange();
  });

  tagContainer?.addEventListener('click', (e) => {
    const chip = closestEl(e.target, '.tag-chip');
    if (!chip) return;
    const tag = chip.dataset.tag;
    setActiveTag(tag === 'all' ? null : tag);
    renderTagChips();
    handlers.onFilterChange();
  });

  // Hauptprüfungen sortiert nach Nutzerrelevanz
  document.getElementById('btnCheckAllUpdates')?.addEventListener('click', () => handlers.onCheckAllUpdates?.());
  document.getElementById('btnCheckOnline')?.addEventListener('click', () => handlers.onCheckOnline());
  document.getElementById('btnCheckArchive')?.addEventListener('click', () => handlers.onScanArchive('smart'));
  document.getElementById('btnCheckLocal')?.addEventListener('click', () => handlers.onCheckLocal());

  // Popover-Menü (⋯)
  moreBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const wasHidden = moreMenu.hidden;
    closePopovers();
    moreMenu.hidden = !wasHidden;
  });

  moreMenu?.addEventListener('click', (e) => {
    const item = closestEl(e.target, '[data-toolbar-action]');
    if (!item || (item instanceof HTMLButtonElement && item.disabled)) return;
    closePopovers();
    const act = item.dataset.toolbarAction;
    if (act === 'add-software') handlers.onAddSoftware();
    else if (act === 'auto-detect-all') handlers.onAutoDetectAll();
    else if (act === 'winget-matcher') handlers.onOpenWingetMatcher?.();
    else if (act === 'auto-resolve-archive') handlers.onAutoResolveArchive?.();
    else if (act === 'archive-cleaner') handlers.onOpenArchiveCleaner?.();
    else if (act === 'scan-update') handlers.onScanArchive('update');
    else if (act === 'scan-full') handlers.onScanArchive('full');
  });

  // Legenden-Popover (ⓘ)
  legendBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const wasHidden = legendPopover.hidden;
    closePopovers();
    legendPopover.hidden = !wasHidden;
  });

  document.getElementById('btnSettingsToggle')?.addEventListener('click', () => {
    closePopovers();
    handlers.onOpenSettings();
  });

  document.getElementById('btnAdminSessionToggle')?.addEventListener('click', () => {
    closePopovers();
    handlers.onToggleAdminSession?.();
  });

  document.getElementById('authHeaderControls')?.addEventListener('click', (e) => {
    const btn = closestEl(e.target, '[data-auth-header-action]');
    if (!btn) return;
    closePopovers();
    const action = btn.dataset.authHeaderAction;
    if (action === 'login') handlers.onAuthLogin?.();
    else if (action === 'logout') handlers.onAuthLogout?.();
  });

  document.addEventListener('click', (e) => {
    if (
      !closestEl(e.target, '.menu-anchor') &&
      !closestEl(e.target, '#btnLegendToggle') &&
      !closestEl(e.target, '#legendPopover')
    ) {
      closePopovers();
    }
  });

  // Sticky Shrink beim Scrollen (Toolbar + Fortschritts-Stack gemeinsam)
  const syncStickyScrollState = () => {
    const isShrunk = window.scrollY > 40;
    const tb = document.getElementById('mainToolbar');
    const stack = document.getElementById('stickyTopStack');
    tb?.classList.toggle('shrink', isShrunk);
    stack?.classList.toggle('shrink', isShrunk);
  };
  window.addEventListener('scroll', syncStickyScrollState);
  syncStickyScrollState();

  renderAuthHeaderControls();
  renderAdminSessionButton();
  syncToolbarForTab();
}
