import { type DevConsoleRun, formatDevConsoleRawText } from '../../shared/dev-console-logic.ts';
import { getDevManagerMeta } from '../../shared/dev-ui-logic.ts';
import { clearDevConsoleRuns, getDevConsoleRuns, getDevConsoleUiState, getDevProjectBackups, state } from '../state.ts';
import { getI18nLocale, t } from '../utils/i18n.ts';
import { escapeHTML } from '../utils/sanitize.ts';
import { showToast } from './toast.ts';

let pendingPatchRaf = 0;
let pendingPatchProjectId = '';

function formatDurationSeconds(durationMs: number): string {
  const secs = Math.max(0, durationMs) / 1000;
  return `${secs.toFixed(secs >= 10 ? 1 : 2)}s`;
}

function getSelectedRun(projectId: string): { runs: DevConsoleRun[]; selected: DevConsoleRun | null } {
  const runs = getDevConsoleRuns(projectId);
  const ui = getDevConsoleUiState(projectId);
  if (runs.length === 0) {
    ui.selectedRunId = null;
    return { runs, selected: null };
  }
  const found = ui.selectedRunId ? runs.find((r) => r.runId === ui.selectedRunId) : null;
  if (found) {
    return { runs, selected: found };
  }
  ui.selectedRunId = runs[0].runId;
  return { runs, selected: runs[0] };
}

function getStatusBadgeInfo(status: DevConsoleRun['status']): { cls: string; icon: string; label: string } {
  if (status === 'running') {
    return { cls: 'is-running', icon: '⏳', label: t('dev.console.badgeRunning') };
  }
  if (status === 'success') {
    return { cls: 'is-success', icon: '✅', label: t('dev.console.badgeSuccess') };
  }
  if (status === 'canceled') {
    return { cls: 'is-canceled', icon: '⏹️', label: t('dev.console.badgeCanceled') };
  }
  return { cls: 'is-error', icon: '❌', label: t('dev.console.badgeError') };
}

function renderFormattedBodyHtml(run: DevConsoleRun, projectId: string): string {
  const { summary } = run;
  const badge = getStatusBadgeInfo(run.status);
  const mgrMeta = getDevManagerMeta(run.manager);
  const counters = summary.counters;
  const durationLabel =
    run.status === 'running' ? t('dev.console.durationLive') : formatDurationSeconds(run.durationMs);
  const backups = getDevProjectBackups(projectId);
  const latestBackup = backups[0] || null;
  const locale = getI18nLocale() || 'en';

  const counterPills: string[] = [];
  if (counters.added > 0) {
    counterPills.push(
      `<span class="dev-console-counter is-added">+${counters.added} ${escapeHTML(t('dev.console.counterAdded'))}</span>`
    );
  }
  if (counters.updated > 0) {
    counterPills.push(
      `<span class="dev-console-counter is-updated">${counters.updated} ${escapeHTML(t('dev.console.counterUpdated'))}</span>`
    );
  }
  if (counters.removed > 0) {
    counterPills.push(
      `<span class="dev-console-counter is-removed">-${counters.removed} ${escapeHTML(t('dev.console.counterRemoved'))}</span>`
    );
  }
  if (counters.vulnerabilities > 0) {
    counterPills.push(
      `<span class="dev-console-counter is-vuln">${counters.vulnerabilities} ${escapeHTML(t('dev.console.counterVulns'))} (${counters.critical}C / ${counters.high}H / ${counters.moderate}M / ${counters.low}L)</span>`
    );
  }
  if (summary.vendorSyncedHint) {
    counterPills.push(
      `<span class="dev-console-counter is-synced">✓ ${escapeHTML(t('dev.console.vendorSyncedBadge'))}</span>`
    );
  }
  if (summary.nodeModulesSyncedHint) {
    counterPills.push(
      `<span class="dev-console-counter is-synced">✓ ${escapeHTML(t('dev.console.nodeModulesSyncedBadge'))}</span>`
    );
  }

  const issuesHtml =
    summary.issues.length > 0
      ? `
        <div class="dev-console-issues">
          ${summary.issues
            .map(
              (issue) => `
                <article class="dev-console-issue-card is-${escapeHTML(issue.severity)}">
                  <div class="dev-console-issue-head">
                    <strong>${issue.severity === 'error' ? '❌' : '⚠️'} ${escapeHTML(t(issue.titleKey))}</strong>
                  </div>
                  <p class="dev-console-issue-hint">${escapeHTML(t(issue.hintKey))}</p>
                  ${issue.excerpt ? `<code class="dev-console-issue-excerpt">${escapeHTML(issue.excerpt)}</code>` : ''}
                </article>
              `
            )
            .join('')}
        </div>
      `
      : '';

  const tailLines = run.lines.slice(-6).filter((l) => l.text.trim());
  const tailPreviewHtml =
    tailLines.length > 0
      ? `
        <div class="dev-console-formatted-preview">
          <div class="dev-console-preview-head">
            <span class="muted">${escapeHTML(t('dev.console.recentOutputLabel'))}</span>
            <button type="button" class="btn btn-ghost btn-xs" data-dev-console-mode="raw">${escapeHTML(t('dev.console.openRawBtn'))}</button>
          </div>
          <pre class="dev-console-preview-pre">${tailLines
            .map((l) => `<span class="dev-console-line is-${escapeHTML(l.stream)}">${escapeHTML(l.text)}</span>`)
            .join('\n')}</pre>
        </div>
      `
      : '';

  const rollbackShortcutHtml =
    run.status === 'error' && latestBackup
      ? `
        <div class="dev-console-rollback-banner">
          <div class="dev-console-rollback-info">
            <strong>🛡️ ${escapeHTML(
              t('dev.console.backupAvailableHint', {
                time: latestBackup.createdAt
                  ? new Date(latestBackup.createdAt).toLocaleString(locale)
                  : latestBackup.id,
              })
            )}</strong>
          </div>
          <div class="dev-console-rollback-actions">
            <button
              type="button"
              class="btn btn-primary btn-xs"
              data-dev-ws-action="restore-latest-backup"
              data-dev-snapshot-id="${escapeHTML(latestBackup.id)}"
            >♻️ ${escapeHTML(t('dev.console.btnRestoreLatestBackup'))}</button>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              data-dev-ws-action="open-backups"
            >🛡️ ${escapeHTML(t('dev.console.btnOpenBackups'))}</button>
          </div>
        </div>
      `
      : '';

  return `
    <div class="dev-console-formatted">
      <div class="dev-console-summary-card ${badge.cls}">
        <div class="dev-console-summary-top">
          <div class="dev-console-summary-title">
            <span class="dev-console-status-badge ${badge.cls}">${badge.icon} ${escapeHTML(t(summary.headlineKey))}</span>
            <span class="provider-badge ${escapeHTML(mgrMeta.badgeClass)}">${escapeHTML(mgrMeta.label)}</span>
          </div>
          <div class="dev-console-summary-meta">
            <span>${escapeHTML(t('dev.console.metaDuration'))}: <strong>${escapeHTML(durationLabel)}</strong></span>
            ${
              run.exitCode !== null
                ? `<span>${escapeHTML(t('dev.console.metaExitCode'))}: <code>${run.exitCode}</code></span>`
                : ''
            }
            <span>${escapeHTML(t('dev.console.metaLines', { count: run.lines.length }))}</span>
          </div>
        </div>
        <div class="dev-console-cmd-meta">
          <code class="dev-console-cmd-code">$ ${escapeHTML(run.command || run.manager)}</code>
          ${run.cwd ? `<span class="muted" title="${escapeHTML(run.cwd)}">${escapeHTML(t('dev.console.metaCwd'))}: ${escapeHTML(run.cwd)}</span>` : ''}
        </div>
        ${counterPills.length > 0 ? `<div class="dev-console-counters">${counterPills.join('')}</div>` : ''}
      </div>
      ${rollbackShortcutHtml}
      ${issuesHtml}
      ${tailPreviewHtml}
    </div>
  `;
}

function renderRawBodyHtml(run: DevConsoleRun, autoScroll: boolean): string {
  const allLines = [...run.lines];
  if (run.rawCarryStdout) {
    allLines.push({ stream: 'stdout', text: run.rawCarryStdout, timestamp: run.startedAt });
  }
  if (run.rawCarryStderr) {
    allLines.push({ stream: 'stderr', text: run.rawCarryStderr, timestamp: run.startedAt });
  }

  const linesHtml =
    allLines.length === 0
      ? `<div class="dev-console-raw-empty muted">${escapeHTML(
          run.status === 'running' ? t('dev.console.waitingOutput') : t('dev.console.noOutput')
        )}</div>`
      : allLines
          .map(
            (line) =>
              `<div class="dev-console-raw-line is-${escapeHTML(line.stream)}">${escapeHTML(line.text || ' ')}</div>`
          )
          .join('');

  return `
    <div class="dev-console-raw-wrap">
      <div class="dev-console-raw-meta">
        <div class="dev-console-raw-cmd">
          <code class="dev-console-raw-code">$ ${escapeHTML(run.command || run.manager)}</code>
          ${run.cwd ? `<span class="muted">${escapeHTML(t('dev.console.metaCwd'))}: <code class="dev-console-raw-code">${escapeHTML(run.cwd)}</code></span>` : ''}
        </div>
        <div class="dev-console-raw-opts">
          ${
            run.exitCode !== null
              ? `<span class="card-chip">${escapeHTML(t('dev.console.metaExitCode'))}: ${run.exitCode}</span>`
              : ''
          }
          ${
            run.truncatedLines > 0
              ? `<span class="muted">${escapeHTML(t('dev.console.truncatedNotice', { count: run.truncatedLines }))}</span>`
              : ''
          }
          <label class="dev-console-autoscroll-toggle">
            <input type="checkbox" id="chkDevConsoleAutoScroll" ${autoScroll ? 'checked' : ''}>
            <span>${escapeHTML(t('dev.console.autoScrollLabel'))}</span>
          </label>
        </div>
      </div>
      <div class="dev-console-raw-log" id="devConsoleRawLog" role="log" aria-live="off">${linesHtml}</div>
    </div>
  `;
}

/**
 * Rendert das vollstaendige Live-Konsolen-Panel fuer das geoeffnete DEV-Projekt.
 */
export function renderDevConsolePanelHtml(projectId: string): string {
  const ui = getDevConsoleUiState(projectId);
  const { runs, selected } = getSelectedRun(projectId);
  const activeRunning = runs.find((r) => r.status === 'running') || null;
  const headerRun = selected || activeRunning;
  const badge = headerRun ? getStatusBadgeInfo(headerRun.status) : null;
  const canCancel = Boolean(selected && selected.status === 'running' && selected.jobId);

  const historySelectHtml =
    runs.length > 1
      ? `
        <select
          id="devConsoleRunSelect"
          class="dev-console-history-select"
          aria-label="${escapeHTML(t('dev.console.historyAria'))}"
        >
          ${runs
            .map((r, idx) => {
              const st = getStatusBadgeInfo(r.status);
              const cmdShort = r.command.length > 48 ? `${r.command.slice(0, 45)}...` : r.command || r.manager;
              const label = `#${runs.length - idx} ${st.icon} ${cmdShort}`;
              return `<option value="${escapeHTML(r.runId)}" ${selected?.runId === r.runId ? 'selected' : ''}>${escapeHTML(label)}</option>`;
            })
            .join('')}
        </select>
      `
      : '';

  const bodyHtml = !ui.open
    ? ''
    : !selected
      ? `<div class="dev-console-empty muted">${escapeHTML(t('dev.console.emptyHint'))}</div>`
      : ui.viewMode === 'raw'
        ? renderRawBodyHtml(selected, ui.autoScroll)
        : renderFormattedBodyHtml(selected, projectId);

  return `
    <section class="dev-console-panel ${ui.open ? 'is-open' : 'is-collapsed'} ${activeRunning ? 'is-live' : ''}">
      <div class="dev-console-header">
        <button
          type="button"
          class="dev-console-toggle-btn"
          data-dev-console-action="toggle"
          aria-expanded="${ui.open ? 'true' : 'false'}"
        >
          <span class="dev-console-chevron">${ui.open ? '▾' : '▸'}</span>
          <strong>🖥️ ${escapeHTML(t('dev.console.title'))}</strong>
          ${
            badge
              ? `<span class="dev-console-status-badge ${badge.cls}">${badge.icon} ${escapeHTML(badge.label)}</span>`
              : `<span class="muted">${escapeHTML(t('dev.console.idleLabel'))}</span>`
          }
          ${
            headerRun
              ? `<code class="dev-console-header-cmd">${escapeHTML(
                  headerRun.command.length > 60 ? `${headerRun.command.slice(0, 57)}...` : headerRun.command
                )}</code>`
              : ''
          }
        </button>

        <div class="dev-console-controls">
          ${historySelectHtml}
          <div class="dev-console-mode-switch" role="tablist" aria-label="${escapeHTML(t('dev.console.viewModeAria'))}">
            <button
              type="button"
              role="tab"
              aria-selected="${ui.viewMode === 'formatted' ? 'true' : 'false'}"
              class="dev-console-mode-btn ${ui.viewMode === 'formatted' ? 'active' : ''}"
              data-dev-console-mode="formatted"
            >${escapeHTML(t('dev.console.modeFormatted'))}</button>
            <button
              type="button"
              role="tab"
              aria-selected="${ui.viewMode === 'raw' ? 'true' : 'false'}"
              class="dev-console-mode-btn ${ui.viewMode === 'raw' ? 'active' : ''}"
              data-dev-console-mode="raw"
            >${escapeHTML(t('dev.console.modeRaw'))}</button>
          </div>
          ${
            canCancel
              ? `<button type="button" class="btn btn-danger btn-xs" data-dev-console-action="cancel">⏹️ ${escapeHTML(t('dev.console.btnCancel'))}</button>`
              : ''
          }
          <button
            type="button"
            class="btn btn-ghost btn-xs"
            data-dev-console-action="copy"
            title="${escapeHTML(t('dev.console.btnCopyTitle'))}"
            ${selected ? '' : 'disabled'}
          >📋 ${escapeHTML(t('dev.console.btnCopy'))}</button>
          <button
            type="button"
            class="btn btn-ghost btn-xs"
            data-dev-console-action="clear"
            title="${escapeHTML(t('dev.console.btnClearTitle'))}"
            ${runs.length > 0 ? '' : 'disabled'}
          >🧹 ${escapeHTML(t('dev.console.btnClear'))}</button>
        </div>
      </div>

      ${ui.open ? `<div class="dev-console-body">${bodyHtml}</div>` : ''}
    </section>
  `;
}

/**
 * Aktualisiert gezielt nur den Konsolen-Host im DOM (ohne Verlust von Fokus/Scroll in anderen Bereichen).
 */
function patchDevConsolePanelDom(projectId: string): void {
  if (state.activeTab !== 'dev' || state.devSelectedProjectId !== projectId) return;
  const host = document.getElementById('devConsoleHost');
  if (!host) return;
  host.innerHTML = renderDevConsolePanelHtml(projectId);

  const ui = getDevConsoleUiState(projectId);
  if (ui.open && ui.viewMode === 'raw' && ui.autoScroll) {
    const rawLog = document.getElementById('devConsoleRawLog');
    if (rawLog) {
      rawLog.scrollTop = rawLog.scrollHeight;
    }
  }
}

/**
 * Drosselt hochfrequente Live-Streaming-Updates per `requestAnimationFrame`.
 */
export function scheduleDevConsolePatch(projectId: string): void {
  if (state.activeTab !== 'dev' || state.devSelectedProjectId !== projectId) return;
  pendingPatchProjectId = projectId;
  if (pendingPatchRaf) return;
  pendingPatchRaf = window.requestAnimationFrame(() => {
    pendingPatchRaf = 0;
    const targetId = pendingPatchProjectId;
    pendingPatchProjectId = '';
    if (targetId) {
      patchDevConsolePanelDom(targetId);
    }
  });
}

/**
 * Verarbeitet Change-Events innerhalb des Konsolen-Panels (Verlauf-Dropdown & Auto-Scroll).
 */
export function handleDevConsoleChange(e: Event, projectId: string): boolean {
  const target = e.target;
  if (target instanceof HTMLSelectElement && target.id === 'devConsoleRunSelect') {
    const ui = getDevConsoleUiState(projectId);
    ui.selectedRunId = target.value || null;
    patchDevConsolePanelDom(projectId);
    return true;
  }
  if (target instanceof HTMLInputElement && target.id === 'chkDevConsoleAutoScroll') {
    const ui = getDevConsoleUiState(projectId);
    ui.autoScroll = target.checked;
    if (ui.autoScroll) {
      const rawLog = document.getElementById('devConsoleRawLog');
      if (rawLog) rawLog.scrollTop = rawLog.scrollHeight;
    }
    return true;
  }
  return false;
}

/**
 * Verarbeitet Click-Events innerhalb des Konsolen-Panels (Toggle, Moduswechsel, Kopieren, Leeren, Abbrechen).
 */
export async function handleDevConsoleClick(e: Event, projectId: string): Promise<boolean> {
  const target = e.target;
  if (!(target instanceof Element)) return false;

  const modeBtn = target.closest('[data-dev-console-mode]');
  if (modeBtn instanceof HTMLElement) {
    const nextMode = modeBtn.dataset.devConsoleMode === 'raw' ? 'raw' : 'formatted';
    const ui = getDevConsoleUiState(projectId);
    ui.viewMode = nextMode;
    ui.open = true;
    patchDevConsolePanelDom(projectId);
    return true;
  }

  const actionBtn = target.closest('[data-dev-console-action]');
  if (!(actionBtn instanceof HTMLElement)) return false;
  const action = actionBtn.dataset.devConsoleAction;
  const ui = getDevConsoleUiState(projectId);

  if (action === 'toggle') {
    ui.open = !ui.open;
    patchDevConsolePanelDom(projectId);
    return true;
  }

  if (action === 'clear') {
    clearDevConsoleRuns(projectId);
    patchDevConsolePanelDom(projectId);
    return true;
  }

  if (action === 'copy') {
    const { selected } = getSelectedRun(projectId);
    if (!selected) return true;
    const rawText = formatDevConsoleRawText(selected);
    try {
      await navigator.clipboard.writeText(rawText);
      showToast(t('dev.console.toastCopied'), { type: 'success' });
    } catch {
      showToast(t('dev.console.toastCopyFailed'), { type: 'error' });
    }
    return true;
  }

  if (action === 'cancel') {
    const { selected } = getSelectedRun(projectId);
    if (selected?.status === 'running' && selected.jobId && typeof window.electronAPI?.cancelJob === 'function') {
      await window.electronAPI.cancelJob(selected.jobId);
      showToast(t('dev.console.toastCancelRequested'), { type: 'info' });
    }
    return true;
  }

  return false;
}
