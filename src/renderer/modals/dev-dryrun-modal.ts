import type {
  DevDryRunManagerReport,
  DevDryRunPreviewResult,
  DevDryRunRiskLevel,
  DevDryRunTransitiveAction,
  DevStagedUpdateItem,
} from '../../shared/dev-dryrun-logic.ts';
import { getDevManagerMeta } from '../../shared/dev-ui-logic.ts';
import type { DevProjectListEntry } from '../../shared/ipc-contract.ts';
import { showToast } from '../components/toast.ts';
import {
  clearDevStagedUpdates,
  getDevAuditHints,
  refreshDevProjectBackups,
  setDevScanResult,
  state,
} from '../state.ts';
import { closestEl } from '../utils/dom.ts';
import { t } from '../utils/i18n.ts';
import { escapeHTML } from '../utils/sanitize.ts';
import { closeModal, resetModalContent } from './index.js';
import { ensureAdminAuthenticated } from './login-modal.js';

let activeDryRunToken = 0;

export interface OpenDevDryRunModalOptions {
  project: DevProjectListEntry;
  items: readonly DevStagedUpdateItem[];
  clearCartOnSuccess?: boolean;
  onApplied?: (() => void) | null;
}

function getRiskBadge(risk: DevDryRunRiskLevel): { cls: string; icon: string; label: string } {
  if (risk === 'high') {
    return { cls: 'is-high', icon: '🔴', label: t('dev.dryrun.riskHigh') };
  }
  if (risk === 'medium') {
    return { cls: 'is-medium', icon: '🟡', label: t('dev.dryrun.riskMedium') };
  }
  return { cls: 'is-low', icon: '🟢', label: t('dev.dryrun.riskLow') };
}

function getTransitiveActionInfo(action: DevDryRunTransitiveAction): { cls: string; label: string } {
  if (action === 'added') return { cls: 'is-added', label: t('dev.dryrun.transitiveActionAdded') };
  if (action === 'removed') return { cls: 'is-removed', label: t('dev.dryrun.transitiveActionRemoved') };
  if (action === 'downgraded') return { cls: 'is-downgraded', label: t('dev.dryrun.transitiveActionDowngraded') };
  return { cls: 'is-updated', label: t('dev.dryrun.transitiveActionUpdated') };
}

function renderManagerReportHtml(report: DevDryRunManagerReport): string {
  const mgrMeta = getDevManagerMeta(report.manager);
  const risk = getRiskBadge(report.riskLevel);
  const modeLabel = report.mode === 'native-dry-run' ? t('dev.dryrun.modeNative') : t('dev.dryrun.modeStatic');
  const modeCls = report.mode === 'native-dry-run' ? 'is-native' : 'is-static';

  const reasonsHtml = report.riskReasonKeys
    .map((key) => `<span class="card-chip">${escapeHTML(t(key))}</span>`)
    .join('');

  const limitationHtml = report.limitationNoteKey
    ? `<div class="dev-dryrun-note">ℹ️ ${escapeHTML(t(report.limitationNoteKey))}</div>`
    : report.limitationNote
      ? `<div class="dev-dryrun-note">ℹ️ ${escapeHTML(report.limitationNote)}</div>`
      : '';

  const conflictsHtml =
    report.conflicts.length > 0
      ? `
        <div class="dev-dryrun-section is-conflicts">
          <h4>❌ ${escapeHTML(t('dev.dryrun.conflictsHeading', { count: report.conflicts.length }))}</h4>
          <div class="dev-dryrun-list">
            ${report.conflicts
              .map(
                (c) => `
                  <article class="dev-dryrun-conflict-item">
                    <strong>${escapeHTML(c.message)}</strong>
                    ${c.excerpt ? `<code class="dev-dryrun-conflict-excerpt">${escapeHTML(c.excerpt)}</code>` : ''}
                  </article>
                `
              )
              .join('')}
          </div>
        </div>
      `
      : '';

  const auditHtml =
    report.auditWarnings.length > 0
      ? `
        <div class="dev-dryrun-section is-audit">
          <h4>🛡️ ${escapeHTML(t('dev.dryrun.auditWarningsHeading', { count: report.auditWarnings.length }))}</h4>
          <div class="dev-dryrun-list">
            ${report.auditWarnings
              .map(
                (a) => `
                  <div class="dev-dryrun-row">
                    <span class="dev-audit-sev-badge is-${escapeHTML(a.severity)}">${escapeHTML(a.severity)}</span>
                    <strong>${escapeHTML(a.packageName)}</strong>
                    <span class="muted">${escapeHTML(a.title)}</span>
                    ${a.cve ? `<span class="card-chip">${escapeHTML(a.cve)}</span>` : ''}
                  </div>
                `
              )
              .join('')}
          </div>
        </div>
      `
      : '';

  const directHtml = `
    <div class="dev-dryrun-section">
      <h4>📦 ${escapeHTML(t('dev.dryrun.directHeading', { count: report.directChanges.length }))}</h4>
      <div class="dev-dryrun-list">
        ${report.directChanges
          .map(
            (d) => `
              <div class="dev-dryrun-row">
                <strong>${escapeHTML(d.name)}</strong>
                <span class="dev-dryrun-tier-pill is-${escapeHTML(d.semverTier)}">${escapeHTML(d.semverTier.toUpperCase())}</span>
                <span class="dev-dryrun-ver-change">
                  <code>${escapeHTML(d.fromVersion ? `v${d.fromVersion}` : '-')}</code>
                  ->
                  <code>${escapeHTML(d.toVersion ? `v${d.toVersion}` : 'latest')}</code>
                </span>
              </div>
            `
          )
          .join('')}
      </div>
    </div>
  `;

  const transitiveHtml = `
    <div class="dev-dryrun-section">
      <h4>🌳 ${escapeHTML(t('dev.dryrun.transitiveHeading', { count: report.transitiveChanges.length }))}</h4>
      ${
        report.transitiveChanges.length === 0
          ? `<p class="muted dev-dryrun-empty-sub">${escapeHTML(t('dev.dryrun.transitiveNone'))}</p>`
          : `
            <div class="dev-dryrun-list">
              ${report.transitiveChanges
                .slice(0, 60)
                .map((tr) => {
                  const act = getTransitiveActionInfo(tr.action);
                  const verStr =
                    tr.fromVersion && tr.toVersion
                      ? `v${tr.fromVersion} -> v${tr.toVersion}`
                      : tr.toVersion
                        ? `v${tr.toVersion}`
                        : tr.fromVersion
                          ? `v${tr.fromVersion}`
                          : '';
                  return `
                    <div class="dev-dryrun-row">
                      <span class="dev-dryrun-action-pill ${act.cls}">${escapeHTML(act.label)}</span>
                      <strong>${escapeHTML(tr.name)}</strong>
                      ${verStr ? `<code>${escapeHTML(verStr)}</code>` : ''}
                    </div>
                  `;
                })
                .join('')}
            </div>
          `
      }
    </div>
  `;

  const rawHtml = report.rawOutput
    ? `
      <details class="dev-dryrun-raw-details">
        <summary>${escapeHTML(t('dev.dryrun.rawOutputSummary'))}</summary>
        <pre class="dev-dryrun-raw-pre">${escapeHTML(report.rawOutput.slice(0, 12000))}</pre>
      </details>
    `
    : '';

  return `
    <section class="dev-dryrun-manager-card ${risk.cls}">
      <div class="dev-dryrun-manager-head">
        <div class="dev-dryrun-manager-title">
          <span class="provider-badge ${escapeHTML(mgrMeta.badgeClass)}">${escapeHTML(mgrMeta.label)}</span>
          <span class="dev-dryrun-risk-badge ${risk.cls}">${risk.icon} ${escapeHTML(risk.label)}</span>
          <span class="dev-dryrun-mode-badge ${modeCls}">${escapeHTML(modeLabel)}</span>
        </div>
        ${report.command ? `<code class="dev-dryrun-cmd">$ ${escapeHTML(report.command)}</code>` : ''}
      </div>
      <div class="dev-dryrun-reasons">${reasonsHtml}</div>
      ${limitationHtml}
      ${conflictsHtml}
      ${auditHtml}
      ${directHtml}
      ${transitiveHtml}
      ${rawHtml}
    </section>
  `;
}

/**
 * Zeigt die Dry-Run-Vorschau fuer ein oder mehrere vorgemerkte Updates an und ermoeglicht
 * den 1-Klick-Start "Backup & jetzt anwenden".
 */
export function renderDevDryRunModal({
  project,
  items,
  clearCartOnSuccess = false,
  onApplied = null,
}: OpenDevDryRunModalOptions): void {
  const overlay = document.getElementById('modalOverlay');
  const modal = document.getElementById('modalContent');
  if (!overlay || !modal || !project) return;

  resetModalContent();
  const token = ++activeDryRunToken;
  state.currentModalId = null;
  state.isEditModalOpen = false;

  const isStillOpen = (): boolean => token === activeDryRunToken && !overlay.hidden;

  let isLoading = true;
  let isApplying = false;
  let createBackup = true;
  let errorMsg = '';
  let preview: DevDryRunPreviewResult | null = null;

  const renderBodyHtml = (): string => {
    if (isLoading) {
      return `
        <div class="matcher-loading-box">
          <strong>⏳ ${escapeHTML(t('dev.dryrun.loadingTitle'))}</strong>
          <p class="muted">${escapeHTML(t('dev.dryrun.loadingDesc'))}</p>
        </div>
      `;
    }

    if (errorMsg) {
      return `<div class="discover-notice">⚠️ ${escapeHTML(errorMsg)}</div>`;
    }

    if (!preview || !Array.isArray(preview.reports) || preview.reports.length === 0) {
      return `<div class="discover-notice">${escapeHTML(t('common.unknownError'))}</div>`;
    }

    return `<div class="dev-dryrun-reports">${preview.reports.map(renderManagerReportHtml).join('')}</div>`;
  };

  const render = (): void => {
    if (!isStillOpen()) return;
    const applyLabel = isApplying
      ? t('dev.dryrun.btnApplying')
      : createBackup
        ? t('dev.dryrun.btnApplyWithBackup')
        : t('dev.dryrun.btnApplyWithoutBackup');

    modal.innerHTML = `
      <div class="modal-header">
        <div>
          <h2>🔍 ${escapeHTML(t('dev.dryrun.modalTitle', { project: project.name }))}</h2>
          <span class="muted">${escapeHTML(t('dev.dryrun.modalSubtitle', { count: items.length }))}</span>
        </div>
        <button type="button" class="icon-btn" data-dev-dryrun-action="close" title="${escapeHTML(t('common.close'))}" aria-label="${escapeHTML(t('common.close'))}" ${isApplying ? 'disabled' : ''}>✕</button>
      </div>

      <div class="modal-body dev-dryrun-body">
        ${renderBodyHtml()}
      </div>

      <div class="modal-footer dev-dryrun-footer">
        <label class="dev-dryrun-backup-toggle">
          <input type="checkbox" id="chkDevDryRunBackup" ${createBackup ? 'checked' : ''} ${isApplying ? 'disabled' : ''}>
          <span>🛡️ ${escapeHTML(t('dev.dryrun.autoBackupCheckbox'))}</span>
        </label>
        <div class="footer-group">
          <button type="button" class="btn btn-ghost" data-dev-dryrun-action="close" ${isApplying ? 'disabled' : ''}>${escapeHTML(t('common.cancel'))}</button>
          <button
            type="button"
            class="btn btn-primary"
            data-dev-dryrun-action="apply"
            ${isLoading || isApplying || errorMsg ? 'disabled' : ''}
          >${isApplying ? '⏳' : createBackup ? '🛡️' : '⬆️'} ${escapeHTML(applyLabel)}</button>
        </div>
      </div>
    `;
  };

  const runPreview = async (): Promise<void> => {
    isLoading = true;
    errorMsg = '';
    render();
    try {
      const auditHints = getDevAuditHints(project.id);
      const res = await window.electronAPI.devPreviewStagedUpdates(project.id, { items, auditHints });
      if (!isStillOpen()) return;
      isLoading = false;
      if (res?.canceled) {
        errorMsg = t('dev.dryrun.canceledMsg');
      } else if (res?.alreadyRunning) {
        errorMsg = t('dev.dryrun.alreadyRunningMsg');
      } else if (!res?.success) {
        errorMsg = res?.error || t('common.unknownError');
      } else {
        preview = res;
      }
      render();
    } catch (err: unknown) {
      if (!isStillOpen()) return;
      isLoading = false;
      errorMsg = err instanceof Error ? err.message : t('common.unknownError');
      render();
    }
  };

  overlay.hidden = false;

  modal.onchange = (e: Event): void => {
    const target = e.target;
    if (target instanceof HTMLInputElement && target.id === 'chkDevDryRunBackup') {
      createBackup = target.checked;
      render();
    }
  };

  modal.onclick = async (e: Event): Promise<void> => {
    const actionBtn = closestEl(e.target, '[data-dev-dryrun-action]');
    if (!actionBtn) return;
    const action = actionBtn.dataset.devDryrunAction;

    if (action === 'close') {
      if (!isApplying) closeModal();
      return;
    }

    if (action === 'apply') {
      if (isApplying || isLoading) return;
      const ok = await ensureAdminAuthenticated({
        reason: t('dev.staging.authReasonApply', { project: project.name }),
      });
      if (!ok || !isStillOpen()) return;

      isApplying = true;
      render();
      try {
        const res = await window.electronAPI.devApplyStagedUpdates(project.id, {
          items,
          createBackup,
        });
        await refreshDevProjectBackups(project.id);

        if (res?.scan && (res.scan.success || res.scan.unavailable)) {
          setDevScanResult(project.id, res.scan, { checkedUpdates: Boolean(res.scan.success) });
        }

        if (res?.canceled) {
          showToast(t('dev.toastActionCanceled'), { type: 'info' });
        } else if (res?.alreadyRunning) {
          showToast(t('dev.toastActionAlreadyRunning'), { type: 'info' });
        } else if (res?.success) {
          if (clearCartOnSuccess) {
            clearDevStagedUpdates(project.id);
          }
          showToast(
            res.backupId
              ? t('dev.staging.applyDoneToast', { count: res.appliedCount ?? items.length })
              : t('dev.staging.applyDoneNoBackupToast', { count: res.appliedCount ?? items.length }),
            { type: 'success' }
          );
          if (isStillOpen()) closeModal();
          onApplied?.();
          return;
        } else {
          showToast(
            res?.backupId
              ? t('dev.staging.applyFailedWithBackupToast')
              : t('dev.toastActionFailed', { error: res?.error || t('common.unknownError') }),
            { type: 'error', duration: 6500 }
          );
          if (isStillOpen()) closeModal();
          onApplied?.();
          return;
        }
      } finally {
        isApplying = false;
        if (isStillOpen()) render();
      }
    }
  };

  void runPreview();
}
