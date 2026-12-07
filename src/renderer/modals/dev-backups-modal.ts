import { formatBytes } from '../../shared/archive-cleaner-logic.ts';
import type { DevBackupReason, DevBackupSnapshot } from '../../shared/dev-backup-logic.ts';
import { getDevManagerMeta, shortenProjectPath } from '../../shared/dev-ui-logic.ts';
import type { DevProjectListEntry } from '../../shared/ipc-contract.ts';
import { showToast } from '../components/toast.ts';
import {
  getDevProjectBackupDir,
  refreshDevProjectBackups,
  setDevProjectBackups,
  setDevScanResult,
  state,
} from '../state.ts';
import { closestButton, closestEl } from '../utils/dom.ts';
import { getI18nLocale, t } from '../utils/i18n.ts';
import { escapeHTML } from '../utils/sanitize.ts';
import { closeModal, resetModalContent } from './index.js';
import { ensureAdminAuthenticated } from './login-modal.js';

let activeBackupsModalToken = 0;

export interface OpenDevBackupsModalOptions {
  project: DevProjectListEntry;
  onUpdated?: (() => void) | null;
}

function getReasonLabel(reason: DevBackupReason): string {
  switch (reason) {
    case 'pre-update':
      return t('dev.backups.reasonPreUpdate');
    case 'pre-batch':
      return t('dev.backups.reasonPreBatch');
    case 'pre-audit-fix':
      return t('dev.backups.reasonPreAuditFix');
    case 'pre-sync':
      return t('dev.backups.reasonPreSync');
    case 'pre-rollback':
      return t('dev.backups.reasonPreRollback');
    case 'pre-action':
      return t('dev.backups.reasonPreAction');
    default:
      return t('dev.backups.reasonManual');
  }
}

/**
 * Zeigt alle Manifest-/Lockfile-Backups eines DEV-Projekts inkl. 1-Klick-Wiederherstellung & Sync.
 */
export function renderDevBackupsModal({ project, onUpdated = null }: OpenDevBackupsModalOptions): void {
  const overlay = document.getElementById('modalOverlay');
  const modal = document.getElementById('modalContent');
  if (!overlay || !modal || !project) return;

  resetModalContent();
  const token = ++activeBackupsModalToken;
  state.currentModalId = null;
  state.isEditModalOpen = false;

  const isStillOpen = (): boolean => token === activeBackupsModalToken && !overlay.hidden;

  let isLoading = true;
  let isCreating = false;
  let isOpeningFolder = false;
  let restoringId = '';
  let snapshots: DevBackupSnapshot[] = [];
  let backupDir = getDevProjectBackupDir(project.id);
  let errorMsg = '';

  const locale = getI18nLocale() || 'en';

  const renderSnapshotsHtml = (): string => {
    if (isLoading) {
      return `
        <div class="matcher-loading-box">
          <strong>⏳ ${escapeHTML(t('dev.backups.loadingTitle'))}</strong>
        </div>
      `;
    }

    if (errorMsg) {
      return `<div class="discover-notice">⚠️ ${escapeHTML(errorMsg)}</div>`;
    }

    if (snapshots.length === 0) {
      return `
        <div class="matcher-empty-box">
          <strong>🛡️ ${escapeHTML(t('dev.backups.emptyTitle'))}</strong>
          <p class="muted">${escapeHTML(t('dev.backups.emptyDesc'))}</p>
        </div>
      `;
    }

    const busy = isCreating || Boolean(restoringId);

    return `
      <div class="dev-backups-hint muted">ℹ️ ${escapeHTML(t('dev.backups.nonDestructiveHint'))}</div>
      <div class="dev-backups-list">
        ${snapshots
          .map((snap) => {
            const tsText = snap.createdAt ? new Date(snap.createdAt).toLocaleString(locale) : snap.id;
            const totalSize = snap.files.reduce((acc, f) => acc + (f.size || 0), 0);
            const isThisRestoring = restoringId === snap.id;
            const mgrBadges = snap.manager
              ? snap.manager
                  .split(',')
                  .map((m) => m.trim())
                  .filter(Boolean)
                  .map((m) => {
                    const meta = getDevManagerMeta(m);
                    return `<span class="provider-badge ${escapeHTML(meta.badgeClass)}">${escapeHTML(meta.label)}</span>`;
                  })
                  .join('')
              : '';

            const filesHtml = snap.files
              .map(
                (f) =>
                  `<code class="dev-backup-file-chip">${escapeHTML(f.name)} (${escapeHTML(formatBytes(f.size, locale))})</code>`
              )
              .join('');

            return `
              <article class="dev-backup-row">
                <div class="dev-backup-row-main">
                  <div class="dev-backup-row-head">
                    <strong>🕒 ${escapeHTML(tsText)}</strong>
                    <span class="dev-backup-reason-badge is-${escapeHTML(snap.reason)}">${escapeHTML(getReasonLabel(snap.reason))}</span>
                    ${mgrBadges}
                    <span class="card-chip">${escapeHTML(t('dev.backups.filesCount', { count: snap.files.length }))} · ${escapeHTML(formatBytes(totalSize, locale))}</span>
                    ${
                      snap.gitDirtyWarning
                        ? `<span class="dev-backup-git-warn" title="${escapeHTML(t('dev.backups.gitDirtyTitle'))}">⚠️ ${escapeHTML(t('dev.backups.gitDirtyBadge', { count: snap.gitDirtyCount }))}</span>`
                        : ''
                    }
                  </div>
                  ${snap.label ? `<p class="dev-backup-label muted">${escapeHTML(snap.label)}</p>` : ''}
                  <div class="dev-backup-files">${filesHtml}</div>
                </div>
                <div class="dev-backup-row-actions">
                  <button
                    type="button"
                    class="btn btn-primary btn-xs"
                    data-dev-backup-action="restore-sync"
                    data-dev-snapshot-id="${escapeHTML(snap.id)}"
                    ${busy || project.isAvailable === false ? 'disabled' : ''}
                  >${isThisRestoring ? '⏳' : '♻️'} ${escapeHTML(isThisRestoring ? t('dev.backups.restoringBtn') : t('dev.backups.btnRestoreSync'))}</button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs"
                    data-dev-backup-action="restore-files"
                    data-dev-snapshot-id="${escapeHTML(snap.id)}"
                    ${busy || project.isAvailable === false ? 'disabled' : ''}
                  >📄 ${escapeHTML(t('dev.backups.btnRestoreFilesOnly'))}</button>
                  <button
                    type="button"
                    class="btn btn-danger btn-xs"
                    data-dev-backup-action="delete"
                    data-dev-snapshot-id="${escapeHTML(snap.id)}"
                    ${busy ? 'disabled' : ''}
                  >🗑️ ${escapeHTML(t('common.delete'))}</button>
                </div>
              </article>
            `;
          })
          .join('')}
      </div>
    `;
  };

  const render = (): void => {
    if (!isStillOpen()) return;
    const busy = isLoading || isCreating || Boolean(restoringId);

    const backupDirBarHtml = backupDir
      ? `
        <div class="dev-backups-path-bar">
          <div class="dev-backups-path-info">
            <span class="muted">${escapeHTML(t('dev.backups.storagePathLabel'))}</span>
            <code class="dev-project-path" title="${escapeHTML(backupDir)}">${escapeHTML(shortenProjectPath(backupDir, 68))}</code>
          </div>
          <button
            type="button"
            class="btn btn-ghost btn-xs"
            data-dev-backup-action="open-folder"
            ${isOpeningFolder ? 'disabled' : ''}
          >📂 ${escapeHTML(t('dev.backups.btnOpenFolder'))}</button>
        </div>
      `
      : '';

    modal.innerHTML = `
      <div class="modal-header">
        <div>
          <h2>🛡️ ${escapeHTML(t('dev.backups.modalTitle', { project: project.name }))}</h2>
          <span class="muted">${escapeHTML(t('dev.backups.modalSubtitle'))}</span>
        </div>
        <button type="button" class="icon-btn" data-dev-backup-action="close" title="${escapeHTML(t('common.close'))}" aria-label="${escapeHTML(t('common.close'))}" ${restoringId ? 'disabled' : ''}>✕</button>
      </div>

      <div class="modal-body dev-backups-body">
        ${backupDirBarHtml}
        ${renderSnapshotsHtml()}
      </div>

      <div class="modal-footer">
        <button
          type="button"
          class="btn btn-local"
          data-dev-backup-action="create-manual"
          ${busy || project.isAvailable === false ? 'disabled' : ''}
        >${isCreating ? '⏳' : '📸'} ${escapeHTML(isCreating ? t('dev.backups.creatingBtn') : t('dev.backups.btnCreateManual'))}</button>
        <div class="footer-group">
          <button type="button" class="btn btn-ghost" data-dev-backup-action="close" ${restoringId ? 'disabled' : ''}>${escapeHTML(t('common.close'))}</button>
        </div>
      </div>
    `;
  };

  const loadBackups = async (): Promise<void> => {
    isLoading = true;
    errorMsg = '';
    render();
    try {
      const list = await refreshDevProjectBackups(project.id);
      if (!isStillOpen()) return;
      snapshots = list;
      backupDir = getDevProjectBackupDir(project.id);
      isLoading = false;
      render();
    } catch (err: unknown) {
      if (!isStillOpen()) return;
      isLoading = false;
      errorMsg = err instanceof Error ? err.message : t('common.unknownError');
      render();
    }
  };

  overlay.hidden = false;

  modal.onclick = async (e: Event): Promise<void> => {
    const actionEl = closestEl(e.target, '[data-dev-backup-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.devBackupAction;

    if (action === 'close') {
      if (!restoringId) closeModal();
      return;
    }

    if (action === 'open-folder') {
      if (isOpeningFolder || typeof window.electronAPI?.openDevBackupsFolder !== 'function') return;
      isOpeningFolder = true;
      render();
      try {
        const res = await window.electronAPI.openDevBackupsFolder(project.id);
        if (res?.dir) {
          backupDir = res.dir;
          state.devBackupDirByProjectId[project.id] = res.dir;
        }
        if (!res?.success) {
          showToast(res?.error || t('common.unknownError'), { type: 'error', duration: 5000 });
        }
      } finally {
        isOpeningFolder = false;
        if (isStillOpen()) render();
      }
      return;
    }

    if (action === 'create-manual') {
      if (isCreating || restoringId) return;
      const ok = await ensureAdminAuthenticated({
        reason: t('dev.backups.authReasonCreate', { project: project.name }),
      });
      if (!ok || !isStillOpen()) return;

      isCreating = true;
      render();
      try {
        const res = await window.electronAPI.createDevBackup(project.id, {
          reason: 'manual',
          label: 'Manual snapshot',
        });
        if (!isStillOpen()) return;
        if (res?.success) {
          if (Array.isArray(res.snapshots)) {
            snapshots = setDevProjectBackups(project.id, res.snapshots);
          } else {
            snapshots = await refreshDevProjectBackups(project.id);
          }
          showToast(t('dev.backups.toastCreated', { count: res.snapshot?.files?.length || 0 }), { type: 'success' });
          onUpdated?.();
        } else {
          showToast(res?.error || t('common.unknownError'), { type: 'error', duration: 6000 });
        }
      } finally {
        isCreating = false;
        if (isStillOpen()) render();
      }
      return;
    }

    const snapshotId = actionEl.dataset.devSnapshotId || '';
    if (!snapshotId) return;

    if (action === 'delete') {
      const btn = closestButton(e.target, '[data-dev-backup-action="delete"]');
      if (!btn) return;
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
        return;
      }
      btn.dataset.armed = 'false';

      const ok = await ensureAdminAuthenticated({
        reason: t('dev.backups.authReasonDelete', { project: project.name }),
      });
      if (!ok || !isStillOpen()) return;

      const res = await window.electronAPI.deleteDevBackup(project.id, snapshotId);
      if (!isStillOpen()) return;
      if (res?.success) {
        snapshots = setDevProjectBackups(project.id, res.snapshots || []);
        showToast(t('dev.backups.toastDeleted'), { type: 'success' });
        render();
        onUpdated?.();
      } else {
        showToast(res?.error || t('common.unknownError'), { type: 'error', duration: 6000 });
      }
      return;
    }

    if (action === 'restore-sync' || action === 'restore-files') {
      if (restoringId) return;
      const ok = await ensureAdminAuthenticated({
        reason: t('dev.backups.authReasonRestore', { project: project.name }),
      });
      if (!ok || !isStillOpen()) return;

      const runSync = action === 'restore-sync';
      restoringId = snapshotId;
      render();
      try {
        const res = await window.electronAPI.restoreDevBackup(project.id, snapshotId, { runSync });
        snapshots = await refreshDevProjectBackups(project.id);
        if (res?.scan && (res.scan.success || res.scan.unavailable)) {
          setDevScanResult(project.id, res.scan, { checkedUpdates: Boolean(res.scan.success) });
        }

        if (res?.canceled) {
          showToast(t('dev.toastActionCanceled'), { type: 'info' });
        } else if (res?.alreadyRunning) {
          showToast(t('dev.toastActionAlreadyRunning'), { type: 'info' });
        } else if (res?.success) {
          const count = res.restoredFiles?.length || 0;
          showToast(
            runSync
              ? t('dev.backups.toastRestoredSync', { count })
              : t('dev.backups.toastRestoredFilesOnly', { count }),
            { type: 'success' }
          );
          if (isStillOpen()) closeModal();
          onUpdated?.();
          return;
        } else {
          showToast(t('dev.toastActionFailed', { error: res?.error || t('common.unknownError') }), {
            type: 'error',
            duration: 6000,
          });
        }
      } finally {
        restoringId = '';
        if (isStillOpen()) render();
      }
    }
  };

  void loadBackups();
}
