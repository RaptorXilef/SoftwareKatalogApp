import {
  buildOverridesDryRunCommand,
  type DevManifestEcosystem,
  type DevManifestScriptEntry,
  type DevOverrideEntry,
  isValidationFailure,
  validateDevScriptCommand,
  validateDevScriptName,
  validateOverrideSelector,
  validateOverrideValue,
} from '../../shared/dev-manifest-logic.ts';
import { adviseDevPackageScope, getScopeFieldLabelsForManager } from '../../shared/dev-scope-advisor-logic.ts';
import { getDevManagerMeta } from '../../shared/dev-ui-logic.ts';
import type { DevProjectListEntry } from '../../shared/ipc-contract.ts';
import { openNestedDialog } from '../modals/archive-target-modal.js';
import { ensureAdminAuthenticated } from '../modals/login-modal.js';
import {
  getDevConsoleRuns,
  getDevManifestTools,
  getDevOverridesDraft,
  refreshDevProjectBackups,
  refreshDevProjectManifestTools,
  setDevManagerFilter,
  setDevManifestTools,
  setDevScanResult,
  state,
} from '../state.ts';
import { t } from '../utils/i18n.ts';
import { escapeHTML } from '../utils/sanitize.ts';
import { showToast } from './toast.ts';

export interface DevManifestToolsCallbacks {
  onRerender: () => void;
  onUpdateNavCounts: () => void;
}

interface DevScopePackageRef {
  manager?: string;
  name?: string;
  scope?: string;
}

const JS_MANAGER_SET = new Set(['npm', 'pnpm', 'yarn', 'bun']);

function isJsManager(manager: string): boolean {
  return JS_MANAGER_SET.has(String(manager || '').toLowerCase());
}

function matchesManagerFilterForScript(script: DevManifestScriptEntry, managerFilter: string): boolean {
  const filter = String(managerFilter || 'all')
    .trim()
    .toLowerCase();
  if (!filter || filter === 'all') return true;
  if (filter === 'composer') return script.ecosystem === 'composer';
  if (isJsManager(filter)) return script.ecosystem === 'node';
  return false;
}

/**
 * Liefert alle sichtbaren Manifest-Skripte passend zum aktiven Manager-Filter (Paket 1).
 */
export function getVisibleManifestScripts(projectId: string, managerFilter: string): DevManifestScriptEntry[] {
  const tools = getDevManifestTools(projectId);
  if (!tools) return [];
  return tools.scripts.filter((script) => matchesManagerFilterForScript(script, managerFilter));
}

/**
 * Liefert hervorgehobene Post-Update-Pruef-Skripte passend zum aktiven Manager-Filter.
 */
function getVisibleQuickCheckScripts(projectId: string, managerFilter: string): DevManifestScriptEntry[] {
  const tools = getDevManifestTools(projectId);
  if (!tools) return [];
  return tools.quickCheckScripts.filter((script) => matchesManagerFilterForScript(script, managerFilter));
}

/**
 * Liefert die Anzahl der sichtbaren Overrides (inkl. gespeicherter verschachtelter Eintraege) fuer den Sub-Tab-Zaehler.
 */
export function getVisibleOverridesCount(projectId: string, managerFilter: string): number {
  const filter = String(managerFilter || 'all')
    .trim()
    .toLowerCase();
  if (filter !== 'all' && !isJsManager(filter)) return 0;
  const tools = getDevManifestTools(projectId);
  if (!tools?.overrides) return 0;
  const draft = getDevOverridesDraft(projectId);
  const flatCount = draft ? draft.entries.length : tools.overrides.entries.length;
  return flatCount + tools.overrides.preservedNested.length;
}

function findRunningScriptJobId(projectId: string, ecosystem: DevManifestEcosystem, scriptName: string): string | null {
  const runs = getDevConsoleRuns(projectId);
  for (const run of runs) {
    if (run.status !== 'running' || run.action !== 'dev-script' || !run.jobId) continue;
    const isComp = run.manager === 'composer';
    if ((ecosystem === 'composer') !== isComp) continue;
    const suffix = isComp ? `run-script ${scriptName}` : `run ${scriptName}`;
    if (run.command.endsWith(suffix)) {
      return run.jobId;
    }
  }
  return null;
}

/**
 * Rendert die kompakte Post-Update-Schnellstart-Leiste ("Projekt pruefen") fuer Updates- und Scripts-Tab.
 */
export function renderPostUpdateQuickCheckStripHtml(
  project: DevProjectListEntry,
  managerFilter: string,
  projectBusy: boolean,
  { compact = false }: { compact?: boolean } = {}
): string {
  const quickScripts = getVisibleQuickCheckScripts(project.id, managerFilter);
  if (quickScripts.length === 0) return '';

  const buttonsHtml = quickScripts
    .map((script) => {
      const busyKey = `${project.id}:script:${script.ecosystem}:${script.name}`;
      const isRunning = state.devBusyActionKeys.has(busyKey);
      const runningJobId = isRunning ? findRunningScriptJobId(project.id, script.ecosystem, script.name) : null;
      const mgrMeta = getDevManagerMeta(script.manager);
      if (isRunning && runningJobId) {
        return `
          <button
            type="button"
            class="btn btn-danger btn-xs dev-quickcheck-btn"
            data-dev-manifest-action="cancel-script"
            data-dev-job-id="${escapeHTML(runningJobId)}"
            title="${escapeHTML(t('dev.console.btnCancel'))}"
          >⏹️ ${escapeHTML(script.name)}</button>
        `;
      }
      return `
        <button
          type="button"
          class="btn btn-local btn-xs dev-quickcheck-btn"
          data-dev-manifest-action="run-script"
          data-dev-ecosystem="${escapeHTML(script.ecosystem)}"
          data-dev-script-name="${escapeHTML(script.name)}"
          title="${escapeHTML(`${mgrMeta.label}: ${script.command}`)}"
          ${projectBusy ? 'disabled' : ''}
        >${isRunning ? '⏳' : '▶️'} ${escapeHTML(script.name)}</button>
      `;
    })
    .join('');

  return `
    <section class="dev-quickcheck-bar ${compact ? 'is-compact' : ''}">
      <div class="dev-quickcheck-head">
        <strong>🧪 ${escapeHTML(t('dev.manifest.quickCheckTitle'))}</strong>
        <span class="muted">${escapeHTML(t('dev.manifest.quickCheckSubtitle'))}</span>
      </div>
      <div class="dev-quickcheck-actions">${buttonsHtml}</div>
    </section>
  `;
}

function renderScriptsListInnerHtml(project: DevProjectListEntry, managerFilter: string, projectBusy: boolean): string {
  const allVisible = getVisibleManifestScripts(project.id, managerFilter);
  const query = String(state.devWorkspace.scriptsQuery || '')
    .trim()
    .toLowerCase();

  const filtered = query
    ? allVisible.filter(
        (s) =>
          s.name.toLowerCase().includes(query) ||
          s.command.toLowerCase().includes(query) ||
          s.manager.toLowerCase().includes(query)
      )
    : allVisible;

  if (allVisible.length === 0) {
    return `
      <div class="dev-empty">
        <h3>${escapeHTML(t('dev.manifest.scriptsEmptyTitle'))}</h3>
        <p class="muted">${escapeHTML(t('dev.manifest.scriptsEmptyDesc'))}</p>
        <button
          type="button"
          class="btn btn-primary"
          data-dev-manifest-action="add-script"
          ${projectBusy ? 'disabled' : ''}
        >➕ ${escapeHTML(t('dev.manifest.btnAddScript'))}</button>
      </div>
    `;
  }

  if (filtered.length === 0) {
    return `<div class="dev-empty"><p class="muted">${escapeHTML(t('dev.manifest.scriptsNoMatches'))}</p></div>`;
  }

  const rowsHtml = filtered
    .map((script) => {
      const mgrMeta = getDevManagerMeta(script.manager);
      const busyKey = `${project.id}:script:${script.ecosystem}:${script.name}`;
      const isRunning = state.devBusyActionKeys.has(busyKey);
      const runningJobId = isRunning ? findRunningScriptJobId(project.id, script.ecosystem, script.name) : null;

      const badges: string[] = [
        `<span class="provider-badge ${escapeHTML(mgrMeta.badgeClass)}">${escapeHTML(mgrMeta.label)}</span>`,
      ];
      if (script.isQuickCheck) {
        badges.push(`<span class="dev-script-tag is-check">🧪 ${escapeHTML(t('dev.manifest.badgeQuickCheck'))}</span>`);
      }
      if (script.isEventHook) {
        badges.push(`<span class="dev-script-tag is-hook">🪝 ${escapeHTML(t('dev.manifest.badgeEventHook'))}</span>`);
      }
      if (!script.editable) {
        badges.push(
          `<span class="dev-script-tag is-readonly" title="${escapeHTML(t('dev.manifest.badgeReadOnlyTitle'))}">🔒 ${escapeHTML(t('dev.manifest.badgeReadOnly'))}</span>`
        );
      }

      const commandHtml =
        script.kind === 'array' && script.commands.length > 1
          ? `<div class="dev-script-array-steps">${script.commands
              .map((cmd, idx) => `<code class="dev-script-array-step">${idx + 1}. ${escapeHTML(cmd)}</code>`)
              .join('')}</div>`
          : `<code class="dev-script-cmd">${escapeHTML(script.command || '-')}</code>`;

      const runBtnHtml =
        isRunning && runningJobId
          ? `<button
              type="button"
              class="btn btn-danger btn-xs"
              data-dev-manifest-action="cancel-script"
              data-dev-job-id="${escapeHTML(runningJobId)}"
            >⏹️ ${escapeHTML(t('dev.console.btnCancel'))}</button>`
          : `<button
              type="button"
              class="btn btn-primary btn-xs"
              data-dev-manifest-action="run-script"
              data-dev-ecosystem="${escapeHTML(script.ecosystem)}"
              data-dev-script-name="${escapeHTML(script.name)}"
              title="${escapeHTML(script.runnable ? t('dev.manifest.btnRunTitle', { name: script.name }) : t('dev.manifest.scriptNotRunnable'))}"
              ${!script.runnable || projectBusy ? 'disabled' : ''}
            >${isRunning ? '⏳' : '▶️'} ${escapeHTML(isRunning ? t('dev.manifest.btnRunning') : t('dev.manifest.btnRun'))}</button>`;

      return `
        <article class="dev-pkg-row dev-script-row ${script.isQuickCheck ? 'is-quickcheck' : ''}">
          <div class="dev-pkg-main">
            <div class="dev-pkg-title-row">
              <strong class="dev-pkg-name">${escapeHTML(script.name)}</strong>
              ${badges.join('')}
            </div>
            ${commandHtml}
          </div>
          <div class="dev-pkg-actions">
            ${runBtnHtml}
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              data-dev-manifest-action="edit-script"
              data-dev-ecosystem="${escapeHTML(script.ecosystem)}"
              data-dev-script-name="${escapeHTML(script.name)}"
              title="${escapeHTML(script.editable ? t('common.edit') : t('dev.manifest.editReadOnlyTitle'))}"
              ${!script.editable || projectBusy ? 'disabled' : ''}
            >✏️ ${escapeHTML(t('common.edit'))}</button>
            <button
              type="button"
              class="btn btn-danger btn-xs"
              data-dev-manifest-action="delete-script"
              data-dev-ecosystem="${escapeHTML(script.ecosystem)}"
              data-dev-script-name="${escapeHTML(script.name)}"
              ${projectBusy ? 'disabled' : ''}
            >🗑️ ${escapeHTML(t('common.delete'))}</button>
          </div>
        </article>
      `;
    })
    .join('');

  return `<div class="dev-pkg-list">${rowsHtml}</div>`;
}

/**
 * Rendert den Sub-Tab "Scripts" fuer `package.json` und `composer.json`.
 */
export function renderDevScriptsTabHtml(
  project: DevProjectListEntry,
  managerFilter: string,
  projectBusy: boolean
): string {
  const isLoading = state.devManifestToolsLoadingIds.has(project.id);
  const tools = getDevManifestTools(project.id);

  if (isLoading && !tools) {
    return `
      <div class="dev-empty">
        <h3>⏳ ${escapeHTML(t('dev.manifest.loadingTitle'))}</h3>
      </div>
    `;
  }

  if (!tools || (!tools.hasPackageJson && !tools.hasComposerJson)) {
    return `
      <div class="dev-empty">
        <h3>${escapeHTML(t('dev.manifest.noManifestsTitle'))}</h3>
        <p class="muted">${escapeHTML(t('dev.manifest.noManifestsDesc'))}</p>
      </div>
    `;
  }

  const filter = String(managerFilter || 'all')
    .trim()
    .toLowerCase();
  const filterSupportsScripts = filter === 'all' || filter === 'composer' || isJsManager(filter);
  if (!filterSupportsScripts) {
    return `
      <div class="dev-empty">
        <h3>${escapeHTML(t('dev.manifest.filterNoScriptsTitle'))}</h3>
        <p class="muted">${escapeHTML(t('dev.manifest.filterNoScriptsDesc'))}</p>
        <button type="button" class="btn btn-ghost" data-dev-manifest-action="switch-filter-all">${escapeHTML(t('dev.manifest.btnShowAllManagers'))}</button>
      </div>
    `;
  }

  const canAddForCurrentFilter =
    (filter === 'all' && (tools.hasPackageJson || tools.hasComposerJson)) ||
    (filter === 'composer' && tools.hasComposerJson) ||
    (isJsManager(filter) && tools.hasPackageJson);

  const warningsHtml =
    tools.warnings.length > 0 ? `<div class="discover-notice">⚠️ ${escapeHTML(tools.warnings.join(' · '))}</div>` : '';

  const quickStripHtml = renderPostUpdateQuickCheckStripHtml(project, managerFilter, projectBusy);
  const query = state.devWorkspace.scriptsQuery || '';
  const allVisible = getVisibleManifestScripts(project.id, managerFilter);

  return `
    ${warningsHtml}
    ${quickStripHtml}
    <div class="dev-ws-controls dev-manifest-toolbar">
      <div class="dev-search-box">
        <input
          type="text"
          id="devScriptsSearchInput"
          value="${escapeHTML(query)}"
          placeholder="${escapeHTML(t('dev.manifest.scriptsSearchPlaceholder'))}"
          autocomplete="off"
        >
        <button type="button" id="clearDevScriptsSearchBtn" class="clear-btn" title="${escapeHTML(t('toolbar.clearSearch'))}" ${query ? '' : 'hidden'}>✕</button>
      </div>
      <div class="dev-manifest-toolbar-actions">
        <button
          type="button"
          class="btn btn-primary btn-xs"
          data-dev-manifest-action="add-script"
          ${!canAddForCurrentFilter || projectBusy ? 'disabled' : ''}
        >➕ ${escapeHTML(t('dev.manifest.btnAddScript'))}</button>
        <button
          type="button"
          class="btn btn-ghost btn-xs"
          data-dev-manifest-action="refresh-manifest"
          title="${escapeHTML(t('dev.manifest.btnRefreshTitle'))}"
          ${isLoading ? 'disabled' : ''}
        >🔄</button>
        <span id="devScriptsCountEl" class="muted">${escapeHTML(t('dev.manifest.scriptsCount', { count: allVisible.length }))}</span>
      </div>
    </div>
    <div id="devManifestScriptsHost">${renderScriptsListInnerHtml(project, managerFilter, projectBusy)}</div>
  `;
}

/**
 * Rendert den Sub-Tab "Overrides" (`overrides` / `pnpm.overrides` / `resolutions` in `package.json`).
 */
export function renderDevOverridesTabHtml(
  project: DevProjectListEntry,
  managerFilter: string,
  projectBusy: boolean
): string {
  const isLoading = state.devManifestToolsLoadingIds.has(project.id);
  const tools = getDevManifestTools(project.id);

  if (isLoading && !tools) {
    return `
      <div class="dev-empty">
        <h3>⏳ ${escapeHTML(t('dev.manifest.loadingTitle'))}</h3>
      </div>
    `;
  }

  if (!tools?.hasPackageJson || !tools.overrides) {
    return `
      <div class="dev-empty">
        <h3>${escapeHTML(t('dev.manifest.overridesNoPkgTitle'))}</h3>
        <p class="muted">${escapeHTML(t('dev.manifest.overridesNoPkgDesc'))}</p>
      </div>
    `;
  }

  const filter = String(managerFilter || 'all')
    .trim()
    .toLowerCase();
  if (filter !== 'all' && !isJsManager(filter)) {
    const jsMeta = getDevManagerMeta(tools.overrides.jsManager);
    return `
      <div class="dev-empty">
        <h3>${escapeHTML(t('dev.manifest.overridesFilteredTitle'))}</h3>
        <p class="muted">${escapeHTML(t('dev.manifest.overridesFilteredDesc', { manager: jsMeta.label }))}</p>
        <div class="dev-empty-actions">
          <button type="button" class="btn btn-primary btn-xs" data-dev-manifest-action="switch-filter-js" data-dev-js-manager="${escapeHTML(tools.overrides.jsManager)}">${escapeHTML(t('dev.manifest.btnSwitchToManager', { manager: jsMeta.label }))}</button>
          <button type="button" class="btn btn-ghost btn-xs" data-dev-manifest-action="switch-filter-all">${escapeHTML(t('dev.manifest.btnShowAllManagers'))}</button>
        </div>
      </div>
    `;
  }

  const overridesSnap = tools.overrides;
  const draft = getDevOverridesDraft(project.id) || {
    field: overridesSnap.field,
    entries: overridesSnap.entries,
    dirty: false,
    syncHintPending: false,
  };
  const jsMeta = getDevManagerMeta(overridesSnap.jsManager);
  const dryRunPlan = buildOverridesDryRunCommand(overridesSnap.jsManager);
  const saveBusy = state.devBusyActionKeys.has(`${project.id}:overrides-save`);
  const dryRunBusy = state.devBusyActionKeys.has(`${project.id}:overrides-dryrun`);
  const syncBusy = state.devBusyActionKeys.has(`${project.id}:overrides-sync`);

  const otherFieldsHtml =
    overridesSnap.otherPopulatedFields.length > 0
      ? `<div class="discover-notice">ℹ️ ${escapeHTML(
          t('dev.manifest.overridesOtherFieldsNotice', {
            fields: overridesSnap.otherPopulatedFields.join(', '),
          })
        )}</div>`
      : '';

  const showSyncBanner = draft.syncHintPending || draft.entries.length > 0 || overridesSnap.preservedNested.length > 0;
  const syncBannerHtml = showSyncBanner
    ? `
      <div class="dev-overrides-sync-banner ${draft.syncHintPending ? 'is-highlighted' : ''}">
        <div class="dev-overrides-sync-text">
          <strong>${escapeHTML(draft.syncHintPending ? t('dev.manifest.overridesSavedSyncTitle') : t('dev.manifest.overridesApplySyncTitle'))}</strong>
          <span class="muted">${escapeHTML(t('dev.manifest.overridesSyncDesc', { manager: jsMeta.label }))}</span>
        </div>
        <div class="dev-overrides-sync-actions">
          <button
            type="button"
            class="btn btn-ghost btn-xs"
            data-dev-manifest-action="override-dryrun"
            title="${escapeHTML(dryRunPlan.supported ? dryRunPlan.description : t(dryRunPlan.noteKey || 'dev.manifest.overridesDryRunYarnUnsupported'))}"
            ${!dryRunPlan.supported || projectBusy || draft.dirty ? 'disabled' : ''}
          >${dryRunBusy ? '⏳' : '🔍'} ${escapeHTML(t('dev.manifest.btnDryRunSync'))}</button>
          <button
            type="button"
            class="btn btn-local btn-xs"
            data-dev-manifest-action="override-sync"
            ${projectBusy || draft.dirty ? 'disabled' : ''}
          >${syncBusy ? '⏳' : '📥'} ${escapeHTML(t('dev.manifest.btnInstallSync'))}</button>
        </div>
      </div>
    `
    : '';

  const rowsHtml =
    draft.entries.length === 0
      ? `<tr><td colspan="3" class="muted dev-overrides-empty-cell">${escapeHTML(t('dev.manifest.overridesEmptyRow'))}</td></tr>`
      : draft.entries
          .map(
            (entry, idx) => `
              <tr>
                <td>
                  <input
                    type="text"
                    class="dev-override-input"
                    data-dev-override-idx="${idx}"
                    data-dev-override-col="selector"
                    value="${escapeHTML(entry.selector)}"
                    placeholder="lodash"
                    autocomplete="off"
                    ${projectBusy ? 'disabled' : ''}
                  >
                </td>
                <td>
                  <input
                    type="text"
                    class="dev-override-input"
                    data-dev-override-idx="${idx}"
                    data-dev-override-col="value"
                    value="${escapeHTML(entry.value)}"
                    placeholder="^4.17.21"
                    autocomplete="off"
                    ${projectBusy ? 'disabled' : ''}
                  >
                </td>
                <td class="dev-overrides-col-actions">
                  <button
                    type="button"
                    class="btn btn-danger btn-xs"
                    data-dev-manifest-action="override-remove"
                    data-dev-override-idx="${idx}"
                    title="${escapeHTML(t('common.remove'))}"
                    ${projectBusy ? 'disabled' : ''}
                  >🗑️</button>
                </td>
              </tr>
            `
          )
          .join('');

  const nestedHtml =
    overridesSnap.preservedNested.length > 0
      ? `
        <section class="dev-overrides-nested-section">
          <div class="dev-overrides-nested-head">
            <strong>🔒 ${escapeHTML(t('dev.manifest.overridesNestedTitle', { count: overridesSnap.preservedNested.length }))}</strong>
            <span class="muted">${escapeHTML(t('dev.manifest.overridesNestedDesc'))}</span>
          </div>
          <div class="dev-overrides-nested-list">
            ${overridesSnap.preservedNested
              .map(
                (item) => `
                  <article class="dev-overrides-nested-card">
                    <code>${escapeHTML(item.selector)}</code>
                    <pre class="dev-overrides-nested-pre">${escapeHTML(item.rawJson)}</pre>
                  </article>
                `
              )
              .join('')}
          </div>
        </section>
      `
      : '';

  return `
    <section class="dev-overrides-panel">
      <div class="dev-overrides-header">
        <div class="dev-overrides-header-main">
          <div class="dev-pkg-title-row">
            <strong>🔧 ${escapeHTML(t('dev.manifest.overridesTitle'))}</strong>
            <span class="provider-badge ${escapeHTML(jsMeta.badgeClass)}">${escapeHTML(jsMeta.label)}</span>
            <code class="dev-override-field-chip">${escapeHTML(overridesSnap.field)}</code>
            ${draft.dirty ? `<span class="dev-overrides-dirty-pill">${escapeHTML(t('settings.unsavedChanges'))}</span>` : ''}
          </div>
          <p class="muted">${escapeHTML(t('dev.manifest.overridesDesc', { field: overridesSnap.field }))}</p>
        </div>
        <div class="dev-overrides-header-actions">
          <button
            type="button"
            class="btn btn-ghost btn-xs"
            data-dev-manifest-action="override-discard"
            ${!draft.dirty || projectBusy ? 'disabled' : ''}
          >${escapeHTML(t('dev.manifest.btnDiscard'))}</button>
          <button
            type="button"
            class="btn btn-primary btn-xs"
            data-dev-manifest-action="override-save"
            ${!draft.dirty || projectBusy ? 'disabled' : ''}
          >${saveBusy ? '⏳' : '💾'} ${escapeHTML(saveBusy ? t('dev.manifest.btnSaving') : t('dev.manifest.btnSaveOverrides'))}</button>
        </div>
      </div>

      ${otherFieldsHtml}
      ${syncBannerHtml}

      <div class="dev-overrides-add-row">
        <input
          type="text"
          id="devOverrideNewSelector"
          placeholder="${escapeHTML(t('dev.manifest.overrideSelectorPlaceholder'))}"
          autocomplete="off"
          ${projectBusy ? 'disabled' : ''}
        >
        <input
          type="text"
          id="devOverrideNewValue"
          placeholder="${escapeHTML(t('dev.manifest.overrideValuePlaceholder'))}"
          autocomplete="off"
          ${projectBusy ? 'disabled' : ''}
        >
        <button
          type="button"
          class="btn btn-local btn-xs"
          data-dev-manifest-action="override-add"
          ${projectBusy ? 'disabled' : ''}
        >➕ ${escapeHTML(t('dev.manifest.btnAddOverride'))}</button>
      </div>

      <div class="dev-overrides-table-wrap">
        <table class="dev-overrides-table">
          <thead>
            <tr>
              <th>${escapeHTML(t('dev.manifest.colPackageSelector'))}</th>
              <th>${escapeHTML(t('dev.manifest.colVersionOrRef'))}</th>
              <th class="dev-overrides-col-actions">${escapeHTML(t('dev.manifest.colActions'))}</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>

      ${nestedHtml}
    </section>
  `;
}

/**
 * Rendert ein dezentes Empfehlungs-Badge an Paketen mit potenzieller Scope-Fehlzuordnung.
 */
export function renderScopeAdviceBadgeHtml(pkg: DevScopePackageRef): string {
  const advice = adviseDevPackageScope(pkg);
  if (!advice.isMismatch || !advice.targetScope) return '';
  const labels = getScopeFieldLabelsForManager(pkg.manager);
  const targetField = advice.targetScope === 'dev' ? labels.devField : labels.prodField;
  const reasonText = t(advice.reasonKey);
  const tooltip = t('dev.scopeAdvisor.mismatchTooltip', { field: targetField, reason: reasonText });
  return `<span class="dev-scope-advice-badge" title="${escapeHTML(tooltip)}">💡 ${escapeHTML(t('dev.scopeAdvisor.badgeRecommend', { field: targetField }))}</span>`;
}

/**
 * Liefert den klaren Button-Text fuer den Scope-Wechsel (`Nach devDependencies` / `Nach require-dev` etc.).
 */
export function getScopeToggleButtonLabel(pkg: DevScopePackageRef): string {
  const isDevScope = String(pkg.scope || 'prod').toLowerCase() === 'dev';
  const labels = getScopeFieldLabelsForManager(pkg.manager);
  if (labels.ecosystem === 'node' || labels.ecosystem === 'composer') {
    const targetField = isDevScope ? labels.prodField : labels.devField;
    return t('dev.scopeAdvisor.btnMoveToField', { field: targetField });
  }
  return isDevScope ? t('dev.workspace.toggleToProd') : t('dev.workspace.toggleToDev');
}

/**
 * Zeigt den gefuehrten Bestaetigungs-Dialog vor `devToggleScope` inkl. transparenter Scope-Empfehlung.
 */
export async function confirmGuidedScopeSwitchDialog(
  project: DevProjectListEntry,
  pkg: DevScopePackageRef,
  targetScope: 'prod' | 'dev'
): Promise<boolean> {
  const labels = getScopeFieldLabelsForManager(pkg.manager);
  const mgrMeta = getDevManagerMeta(pkg.manager);
  const advice = adviseDevPackageScope(pkg);
  const currentField = targetScope === 'dev' ? labels.prodField : labels.devField;
  const targetField = targetScope === 'dev' ? labels.devField : labels.prodField;

  let adviceBannerClass = 'is-neutral';
  let adviceHeadline = t('dev.scopeAdvisor.dialogUnknownHeadline');
  if (advice.recommendedScope === targetScope) {
    adviceBannerClass = 'is-recommended';
    adviceHeadline = t('dev.scopeAdvisor.dialogMatchesHeadline', { field: targetField });
  } else if (advice.recommendedScope !== 'unknown') {
    adviceBannerClass = 'is-caution';
    const recField = advice.recommendedScope === 'dev' ? labels.devField : labels.prodField;
    adviceHeadline = t('dev.scopeAdvisor.dialogCautionHeadline', { field: recField });
  }

  const ruleText =
    labels.ecosystem === 'composer'
      ? t('dev.scopeAdvisor.ruleExplanationComposer')
      : t('dev.scopeAdvisor.ruleExplanationNode');

  const decision = await openNestedDialog({
    defaultAction: 'cancel',
    html: `
      <div class="modal-header">
        <h2>↔️ ${escapeHTML(t('dev.scopeAdvisor.dialogTitle'))}</h2>
        <button type="button" class="icon-btn" data-dialog-action="cancel" title="${escapeHTML(t('common.cancel'))}" aria-label="${escapeHTML(t('common.cancel'))}">✕</button>
      </div>

      <div class="modal-body dev-scope-dialog-body">
        <div class="dev-scope-dialog-target">
          <strong>${escapeHTML(pkg.name || '')}</strong>
          <span class="provider-badge ${escapeHTML(mgrMeta.badgeClass)}">${escapeHTML(mgrMeta.label)}</span>
          <span class="dev-scope-dialog-flow">
            <code class="dev-scope-field-code">${escapeHTML(currentField)}</code> -> <code class="dev-scope-field-code">${escapeHTML(targetField)}</code>
          </span>
        </div>

        <div class="dev-scope-dialog-advice ${adviceBannerClass}">
          <strong>${escapeHTML(adviceHeadline)}</strong>
          <p>${escapeHTML(t(advice.reasonKey))}</p>
        </div>

        <p class="dev-scope-dialog-rule muted">${escapeHTML(ruleText)}</p>
        <p class="dev-scope-dialog-backup-note muted">🛡️ ${escapeHTML(t('dev.scopeAdvisor.backupNote', { project: project.name }))}</p>
      </div>

      <div class="modal-footer">
        <span></span>
        <div class="footer-group">
          <button type="button" class="btn btn-ghost" data-dialog-action="cancel">${escapeHTML(t('common.cancel'))}</button>
          <button type="button" class="btn btn-primary" data-dialog-action="confirm">↔️ ${escapeHTML(t('dev.scopeAdvisor.btnConfirmMove', { field: targetField }))}</button>
        </div>
      </div>
    `,
    onAction: (action: string) => (action === 'confirm' ? 'confirm' : 'cancel'),
  });

  return decision === 'confirm';
}

async function openScriptEditorDialog(
  project: DevProjectListEntry,
  {
    existingScript = null,
    defaultEcosystem = 'node',
  }: {
    existingScript?: DevManifestScriptEntry | null;
    defaultEcosystem?: DevManifestEcosystem;
  }
): Promise<{ ecosystem: DevManifestEcosystem; name: string; previousName?: string; command: string } | null> {
  const tools = getDevManifestTools(project.id);
  const isEdit = Boolean(existingScript);
  const hasNode = Boolean(tools?.hasPackageJson);
  const hasComposer = Boolean(tools?.hasComposerJson);
  const initialEco: DevManifestEcosystem = existingScript
    ? existingScript.ecosystem
    : defaultEcosystem === 'composer' && hasComposer
      ? 'composer'
      : hasNode
        ? 'node'
        : 'composer';

  const ecoFieldHtml =
    !isEdit && hasNode && hasComposer
      ? `
        <label class="form-field">
          <span>${escapeHTML(t('dev.manifest.fieldManifest'))}</span>
          <select id="devScriptDlgEco">
            <option value="node" ${initialEco === 'node' ? 'selected' : ''}>package.json (${escapeHTML(getDevManagerMeta(tools?.jsManager || 'npm').label)})</option>
            <option value="composer" ${initialEco === 'composer' ? 'selected' : ''}>composer.json (Composer)</option>
          </select>
        </label>
      `
      : `
        <div class="dev-script-dlg-meta">
          <span class="muted">${escapeHTML(t('dev.manifest.fieldManifest'))}:</span>
          <code>${initialEco === 'composer' ? 'composer.json' : 'package.json'}</code>
        </div>
      `;

  const result = await openNestedDialog({
    defaultAction: 'cancel',
    html: `
      <div class="modal-header">
        <h2>${escapeHTML(isEdit ? t('dev.manifest.dialogEditScriptTitle') : t('dev.manifest.dialogAddScriptTitle'))}</h2>
        <button type="button" class="icon-btn" data-dialog-action="cancel" title="${escapeHTML(t('common.cancel'))}" aria-label="${escapeHTML(t('common.cancel'))}">✕</button>
      </div>

      <div class="modal-body dev-project-dialog-body">
        ${ecoFieldHtml}
        <label class="form-field">
          <span>${escapeHTML(t('dev.manifest.fieldScriptName'))}</span>
          <input
            type="text"
            id="devScriptDlgName"
            value="${escapeHTML(existingScript?.name || '')}"
            placeholder="${escapeHTML(t('dev.manifest.fieldScriptNamePlaceholder'))}"
            autocomplete="off"
          >
        </label>
        <label class="form-field">
          <span>${escapeHTML(t('dev.manifest.fieldScriptCommand'))}</span>
          <input
            type="text"
            id="devScriptDlgCmd"
            value="${escapeHTML(existingScript?.command || '')}"
            placeholder="${escapeHTML(t('dev.manifest.fieldScriptCommandPlaceholder'))}"
            autocomplete="off"
          >
        </label>
        <p class="muted dev-scope-dialog-backup-note">🛡️ ${escapeHTML(t('dev.manifest.backupBeforeSaveNote'))}</p>
      </div>

      <div class="modal-footer">
        <span></span>
        <div class="footer-group">
          <button type="button" class="btn btn-ghost" data-dialog-action="cancel">${escapeHTML(t('common.cancel'))}</button>
          <button type="button" class="btn btn-primary" data-dialog-action="save">💾 ${escapeHTML(t('common.save'))}</button>
        </div>
      </div>
    `,
    onAction: (action: string) => {
      if (action !== 'save') return 'cancel';
      const dlg = document.getElementById('dialogContent');
      const ecoEl = dlg?.querySelector('#devScriptDlgEco');
      const nameEl = dlg?.querySelector('#devScriptDlgName');
      const cmdEl = dlg?.querySelector('#devScriptDlgCmd');

      const ecoVal: DevManifestEcosystem =
        ecoEl instanceof HTMLSelectElement ? (ecoEl.value === 'composer' ? 'composer' : 'node') : initialEco;
      const rawName = nameEl instanceof HTMLInputElement ? nameEl.value : '';
      const rawCmd = cmdEl instanceof HTMLInputElement ? cmdEl.value : '';

      const nameCheck = validateDevScriptName(rawName);
      if (isValidationFailure(nameCheck)) {
        showToast(t(nameCheck.errorKey), { type: 'warn' });
        if (nameEl instanceof HTMLInputElement) nameEl.focus();
        return undefined;
      }
      const cmdCheck = validateDevScriptCommand(rawCmd);
      if (isValidationFailure(cmdCheck)) {
        showToast(t(cmdCheck.errorKey), { type: 'warn' });
        if (cmdEl instanceof HTMLInputElement) cmdEl.focus();
        return undefined;
      }

      return {
        confirmed: true,
        ecosystem: ecoVal,
        name: nameCheck.value,
        previousName: existingScript?.name,
        command: cmdCheck.value,
      };
    },
  });

  if (!result || result === 'cancel' || typeof result !== 'object' || !('confirmed' in result) || !result.confirmed) {
    return null;
  }
  const confirmed = result as {
    ecosystem: DevManifestEcosystem;
    name: string;
    previousName?: string;
    command: string;
  };
  return {
    ecosystem: confirmed.ecosystem,
    name: confirmed.name,
    previousName: confirmed.previousName,
    command: confirmed.command,
  };
}

function addOverrideFromInputs(projectId: string, callbacks: DevManifestToolsCallbacks): void {
  const draft = getDevOverridesDraft(projectId);
  if (!draft) return;

  const selInput = document.getElementById('devOverrideNewSelector');
  const valInput = document.getElementById('devOverrideNewValue');
  const rawSel = selInput instanceof HTMLInputElement ? selInput.value : '';
  const rawVal = valInput instanceof HTMLInputElement ? valInput.value : '';

  const selCheck = validateOverrideSelector(rawSel);
  if (isValidationFailure(selCheck)) {
    showToast(t(selCheck.errorKey), { type: 'warn' });
    if (selInput instanceof HTMLInputElement) selInput.focus();
    return;
  }
  const valCheck = validateOverrideValue(rawVal);
  if (isValidationFailure(valCheck)) {
    showToast(t(valCheck.errorKey), { type: 'warn' });
    if (valInput instanceof HTMLInputElement) valInput.focus();
    return;
  }

  const tools = getDevManifestTools(projectId);
  if (tools?.overrides?.preservedNested.some((n) => n.selector === selCheck.value)) {
    showToast(t('dev.manifest.errOverrideNestedConflict', { selector: selCheck.value }), { type: 'warn' });
    return;
  }
  if (draft.entries.some((entry) => entry.selector === selCheck.value)) {
    showToast(t('dev.manifest.errOverrideDuplicate', { selector: selCheck.value }), { type: 'warn' });
    return;
  }

  draft.entries = [...draft.entries, { selector: selCheck.value, value: valCheck.value }];
  draft.dirty = true;
  draft.syncHintPending = false;
  callbacks.onRerender();
}

/**
 * Verarbeitet Input-Events in Scripts-Suche und Overrides-Tabelle (ohne Fokusverlust).
 */
export function handleDevManifestToolsInput(
  e: Event,
  project: DevProjectListEntry,
  managerFilter: string,
  projectBusy: boolean
): boolean {
  const target = e.target;
  if (!(target instanceof HTMLInputElement)) return false;

  if (target.id === 'devScriptsSearchInput') {
    state.devWorkspace.scriptsQuery = target.value;
    const clr = document.getElementById('clearDevScriptsSearchBtn');
    if (clr) clr.hidden = state.devWorkspace.scriptsQuery.length === 0;
    const host = document.getElementById('devManifestScriptsHost');
    if (host) {
      host.innerHTML = renderScriptsListInnerHtml(project, managerFilter, projectBusy);
    }
    return true;
  }

  const col = target.dataset.devOverrideCol;
  const idxRaw = target.dataset.devOverrideIdx;
  if ((col === 'selector' || col === 'value') && idxRaw !== undefined) {
    const idx = Number.parseInt(idxRaw, 10);
    const draft = getDevOverridesDraft(project.id);
    if (!draft || !Number.isInteger(idx) || idx < 0 || idx >= draft.entries.length) return true;
    const prevDirty = draft.dirty;
    draft.entries[idx] = {
      ...draft.entries[idx],
      [col]: target.value,
    };
    draft.dirty = true;
    draft.syncHintPending = false;
    if (!prevDirty) {
      const saveBtn = document.querySelector('[data-dev-manifest-action="override-save"]');
      if (saveBtn instanceof HTMLButtonElement) saveBtn.disabled = false;
      const discardBtn = document.querySelector('[data-dev-manifest-action="override-discard"]');
      if (discardBtn instanceof HTMLButtonElement) discardBtn.disabled = false;
    }
    return true;
  }

  return false;
}

/**
 * Verarbeitet Enter-Taste in den Override-Hinzufuegen-Feldern.
 */
export function handleDevManifestToolsKeydown(
  e: KeyboardEvent,
  project: DevProjectListEntry,
  callbacks: DevManifestToolsCallbacks
): boolean {
  if (e.key !== 'Enter') return false;
  const target = e.target;
  if (
    target instanceof HTMLInputElement &&
    (target.id === 'devOverrideNewSelector' || target.id === 'devOverrideNewValue')
  ) {
    e.preventDefault();
    addOverrideFromInputs(project.id, callbacks);
    return true;
  }
  return false;
}

/**
 * Verarbeitet alle Click-Aktionen fuer Scripts & Overrides.
 */
export async function handleDevManifestToolsClick(
  e: Event,
  project: DevProjectListEntry,
  managerFilter: string,
  callbacks: DevManifestToolsCallbacks
): Promise<boolean> {
  const target = e.target;
  if (!(target instanceof Element)) return false;

  if (target.id === 'clearDevScriptsSearchBtn') {
    state.devWorkspace.scriptsQuery = '';
    callbacks.onRerender();
    document.getElementById('devScriptsSearchInput')?.focus();
    return true;
  }

  const btn = target.closest('[data-dev-manifest-action]');
  if (!(btn instanceof HTMLElement)) return false;
  const action = btn.dataset.devManifestAction || '';

  if (action === 'switch-filter-all') {
    setDevManagerFilter(project.id, 'all');
    callbacks.onRerender();
    return true;
  }

  if (action === 'switch-filter-js') {
    const jsMgr = btn.dataset.devJsManager || '';
    if (jsMgr) {
      setDevManagerFilter(project.id, jsMgr);
      state.devActionManagerByProjectId[project.id] = jsMgr;
      callbacks.onRerender();
    }
    return true;
  }

  if (action === 'refresh-manifest') {
    await refreshDevProjectManifestTools(project.id, { resetDraft: true });
    callbacks.onRerender();
    return true;
  }

  if (action === 'cancel-script') {
    const jobId = btn.dataset.devJobId || '';
    if (jobId && typeof window.electronAPI?.cancelJob === 'function') {
      await window.electronAPI.cancelJob(jobId);
      showToast(t('dev.console.toastCancelRequested'), { type: 'info' });
    }
    return true;
  }

  if (action === 'run-script') {
    const ecosystem: DevManifestEcosystem = btn.dataset.devEcosystem === 'composer' ? 'composer' : 'node';
    const name = btn.dataset.devScriptName || '';
    if (!name) return true;

    const ok = await ensureAdminAuthenticated({
      reason: t('dev.manifest.authReasonRunScript', { project: project.name, script: name }),
    });
    if (!ok) return true;

    const busyKey = `${project.id}:script:${ecosystem}:${name}`;
    state.devBusyActionKeys.add(busyKey);
    callbacks.onRerender();
    try {
      const res = await window.electronAPI.devRunProjectScript(project.id, { ecosystem, name });
      if (res?.canceled) {
        showToast(t('dev.manifest.toastScriptCanceled', { name }), { type: 'info' });
      } else if (res?.alreadyRunning) {
        showToast(t('dev.toastActionAlreadyRunning'), { type: 'info' });
      } else if (res?.success) {
        showToast(t('dev.manifest.toastScriptDone', { name }), { type: 'success' });
      } else {
        showToast(t('dev.manifest.toastScriptFailed', { name, error: res?.error || t('common.unknownError') }), {
          type: 'error',
          duration: 6000,
        });
      }
    } finally {
      state.devBusyActionKeys.delete(busyKey);
      callbacks.onRerender();
    }
    return true;
  }

  if (action === 'add-script' || action === 'edit-script') {
    const tools = getDevManifestTools(project.id);
    if (!tools) return true;
    const isEdit = action === 'edit-script';
    const ecoParam: DevManifestEcosystem =
      btn.dataset.devEcosystem === 'composer' || managerFilter === 'composer' ? 'composer' : 'node';
    const existingScript = isEdit
      ? tools.scripts.find((s) => s.ecosystem === ecoParam && s.name === (btn.dataset.devScriptName || '')) || null
      : null;
    if (isEdit && !existingScript?.editable) return true;

    const ok = await ensureAdminAuthenticated({
      reason: t('dev.manifest.authReasonSaveManifest', { project: project.name }),
    });
    if (!ok) return true;

    const draft = await openScriptEditorDialog(project, {
      existingScript,
      defaultEcosystem: ecoParam,
    });
    if (!draft) return true;

    const busyKey = `${project.id}:save-script`;
    state.devBusyActionKeys.add(busyKey);
    callbacks.onRerender();
    try {
      const res = await window.electronAPI.devSaveProjectScript(project.id, draft);
      if (res?.success) {
        if (res.tools) setDevManifestTools(project.id, res.tools);
        if (res.backupId || res.backupSnapshot) await refreshDevProjectBackups(project.id);
        showToast(t('dev.manifest.toastScriptSaved', { name: draft.name }), { type: 'success' });
      } else {
        showToast(res?.error || t('common.unknownError'), { type: 'error', duration: 6000 });
      }
    } finally {
      state.devBusyActionKeys.delete(busyKey);
      callbacks.onRerender();
    }
    return true;
  }

  if (action === 'delete-script' && btn instanceof HTMLButtonElement) {
    if (btn.dataset.armed !== 'true') {
      btn.dataset.armed = 'true';
      btn.dataset.origText = btn.textContent || '';
      btn.textContent = `⚠️ ${t('common.confirmRemoveArmed')}`;
      setTimeout(() => {
        if (btn.isConnected && btn.dataset.armed === 'true') {
          btn.dataset.armed = 'false';
          btn.textContent = btn.dataset.origText || `🗑️ ${t('common.delete')}`;
        }
      }, 4000);
      return true;
    }

    btn.dataset.armed = 'false';
    const ecosystem: DevManifestEcosystem = btn.dataset.devEcosystem === 'composer' ? 'composer' : 'node';
    const name = btn.dataset.devScriptName || '';
    if (!name) return true;

    const ok = await ensureAdminAuthenticated({
      reason: t('dev.manifest.authReasonSaveManifest', { project: project.name }),
    });
    if (!ok) return true;

    const busyKey = `${project.id}:delete-script`;
    state.devBusyActionKeys.add(busyKey);
    callbacks.onRerender();
    try {
      const res = await window.electronAPI.devDeleteProjectScript(project.id, { ecosystem, name });
      if (res?.success) {
        if (res.tools) setDevManifestTools(project.id, res.tools);
        if (res.backupId || res.backupSnapshot) await refreshDevProjectBackups(project.id);
        showToast(t('dev.manifest.toastScriptDeleted', { name }), { type: 'success' });
      } else {
        showToast(res?.error || t('common.unknownError'), { type: 'error', duration: 6000 });
      }
    } finally {
      state.devBusyActionKeys.delete(busyKey);
      callbacks.onRerender();
    }
    return true;
  }

  if (action === 'override-add') {
    addOverrideFromInputs(project.id, callbacks);
    return true;
  }

  if (action === 'override-remove') {
    const idx = Number.parseInt(btn.dataset.devOverrideIdx || '', 10);
    const draft = getDevOverridesDraft(project.id);
    if (!draft || !Number.isInteger(idx) || idx < 0 || idx >= draft.entries.length) return true;
    draft.entries = draft.entries.filter((_, i) => i !== idx);
    draft.dirty = true;
    draft.syncHintPending = false;
    callbacks.onRerender();
    return true;
  }

  if (action === 'override-discard') {
    const tools = getDevManifestTools(project.id);
    if (tools) {
      setDevManifestTools(project.id, tools, { resetDraft: true });
      callbacks.onRerender();
    }
    return true;
  }

  if (action === 'override-save') {
    const draft = getDevOverridesDraft(project.id);
    if (!draft) return true;

    const validated: DevOverrideEntry[] = [];
    const seen = new Set<string>();
    for (const item of draft.entries) {
      const selCheck = validateOverrideSelector(item.selector);
      if (isValidationFailure(selCheck)) {
        showToast(t(selCheck.errorKey), { type: 'warn' });
        return true;
      }
      const valCheck = validateOverrideValue(item.value);
      if (isValidationFailure(valCheck)) {
        showToast(t(valCheck.errorKey), { type: 'warn' });
        return true;
      }
      if (seen.has(selCheck.value)) {
        showToast(t('dev.manifest.errOverrideDuplicate', { selector: selCheck.value }), { type: 'warn' });
        return true;
      }
      seen.add(selCheck.value);
      validated.push({ selector: selCheck.value, value: valCheck.value });
    }

    const ok = await ensureAdminAuthenticated({
      reason: t('dev.manifest.authReasonSaveManifest', { project: project.name }),
    });
    if (!ok) return true;

    const busyKey = `${project.id}:overrides-save`;
    state.devBusyActionKeys.add(busyKey);
    callbacks.onRerender();
    try {
      const res = await window.electronAPI.devSavePackageOverrides(project.id, {
        field: draft.field,
        entries: validated,
      });
      if (res?.success) {
        if (res.tools) {
          setDevManifestTools(project.id, res.tools, { resetDraft: true, syncHintPending: true });
        }
        if (res.backupId || res.backupSnapshot) await refreshDevProjectBackups(project.id);
        showToast(t('dev.manifest.toastOverridesSaved', { field: draft.field }), { type: 'success' });
      } else {
        showToast(res?.error || t('common.unknownError'), { type: 'error', duration: 6000 });
      }
    } finally {
      state.devBusyActionKeys.delete(busyKey);
      callbacks.onRerender();
    }
    return true;
  }

  if (action === 'override-dryrun') {
    const tools = getDevManifestTools(project.id);
    const jsManager = tools?.overrides?.jsManager;
    if (!jsManager) return true;

    const ok = await ensureAdminAuthenticated({
      reason: t('dev.authReasonSyncProject', { project: project.name }),
    });
    if (!ok) return true;

    const busyKey = `${project.id}:overrides-dryrun`;
    state.devBusyActionKeys.add(busyKey);
    callbacks.onRerender();
    try {
      const res = await window.electronAPI.devSyncProject(project.id, jsManager, { dryRun: true });
      if (res?.canceled) {
        showToast(t('dev.toastActionCanceled'), { type: 'info' });
      } else if (res?.alreadyRunning) {
        showToast(t('dev.toastActionAlreadyRunning'), { type: 'info' });
      } else if (res?.success) {
        showToast(t('dev.manifest.toastOverridesDryRunDone', { manager: getDevManagerMeta(jsManager).label }), {
          type: 'success',
        });
      } else {
        showToast(t('dev.toastActionFailed', { error: res?.error || t('common.unknownError') }), {
          type: 'error',
          duration: 6000,
        });
      }
    } finally {
      state.devBusyActionKeys.delete(busyKey);
      callbacks.onRerender();
    }
    return true;
  }

  if (action === 'override-sync') {
    const tools = getDevManifestTools(project.id);
    const jsManager = tools?.overrides?.jsManager;
    if (!jsManager) return true;

    const ok = await ensureAdminAuthenticated({
      reason: t('dev.authReasonSyncProject', { project: project.name }),
    });
    if (!ok) return true;

    const busyKey = `${project.id}:overrides-sync`;
    state.devBusyActionKeys.add(busyKey);
    callbacks.onRerender();
    try {
      const res = await window.electronAPI.devRunProjectAction(project.id, {
        manager: jsManager,
        action: 'install',
      });
      if (res?.canceled) {
        showToast(t('dev.toastActionCanceled'), { type: 'info' });
      } else if (res?.alreadyRunning) {
        showToast(t('dev.toastActionAlreadyRunning'), { type: 'info' });
      } else if (res?.success) {
        const draft = getDevOverridesDraft(project.id);
        if (draft) draft.syncHintPending = false;
        if (res.scan && (res.scan.success || res.scan.unavailable)) {
          setDevScanResult(project.id, res.scan, { checkedUpdates: Boolean(res.scan.success) });
        }
        if (res.backupId || res.backupSnapshot) await refreshDevProjectBackups(project.id);
        await refreshDevProjectManifestTools(project.id);
        callbacks.onUpdateNavCounts();
        showToast(
          t('dev.projectActions.toastInstallDone', {
            project: project.name,
            manager: getDevManagerMeta(jsManager).label,
          }),
          {
            type: 'success',
          }
        );
      } else {
        showToast(t('dev.toastActionFailed', { error: res?.error || t('common.unknownError') }), {
          type: 'error',
          duration: 6000,
        });
      }
    } finally {
      state.devBusyActionKeys.delete(busyKey);
      callbacks.onRerender();
    }
    return true;
  }

  return false;
}
