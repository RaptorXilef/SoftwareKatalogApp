import { closestButton, closestEl } from '../utils/dom.ts';
import { t } from '../utils/i18n.ts';
import { escapeHTML } from '../utils/sanitize.ts';

const RENDERER_ACTION_FALLBACK_MS = 3000;

let onJobActionCallback = null;
let lastJobs = [];
let jobsRafId = 0;

/** @type {Map<string, { action: 'cancel' | 'verify', timerId: number }>} */
const pendingJobActions = new Map();

function clearPendingJobAction(jobId) {
  const existing = pendingJobActions.get(jobId);
  if (!existing) return;
  window.clearTimeout(existing.timerId);
  pendingJobActions.delete(jobId);
}

function setPendingJobAction(jobId, action) {
  clearPendingJobAction(jobId);
  const timerId = window.setTimeout(async () => {
    pendingJobActions.delete(jobId);
    try {
      if (action === 'cancel') {
        await window.electronAPI.dismissJob(jobId);
      }
      const latest = await window.electronAPI.getJobs();
      scheduleRenderJobs(latest);
    } catch {
      renderJobs(lastJobs);
    }
  }, RENDERER_ACTION_FALLBACK_MS);
  pendingJobActions.set(jobId, { action, timerId });
  renderJobs(lastJobs);
}

function scheduleRenderJobs(jobs) {
  lastJobs = Array.isArray(jobs) ? jobs : [];
  if (jobsRafId) return;
  jobsRafId = window.requestAnimationFrame(() => {
    jobsRafId = 0;
    renderJobs(lastJobs);
  });
}

export function rerenderJobsBar() {
  renderJobs(lastJobs);
}

/**
 * @param {{ onJobAction?: (payload: { jobId?: string, type?: string, itemId?: string }) => void }} [options]
 */
export function initJobsBar({ onJobAction } = {}) {
  onJobActionCallback = onJobAction;

  const container = document.getElementById('jobsContainer');
  if (!container) return;

  container.addEventListener('click', async (e) => {
    const confirmBtn = closestButton(e.target, '[data-confirm-job-finished]');
    if (confirmBtn) {
      const jobId = confirmBtn.dataset.confirmJobFinished || '';
      if (!jobId || pendingJobActions.has(jobId)) return;
      setPendingJobAction(jobId, 'verify');
      try {
        await window.electronAPI.confirmJobInstallerFinished(jobId);
      } catch {
        clearPendingJobAction(jobId);
        renderJobs(lastJobs);
      }
      return;
    }

    const cancelBtn = closestButton(e.target, '[data-cancel-job]');
    if (cancelBtn) {
      const jobId = cancelBtn.dataset.cancelJob || '';
      if (!jobId || pendingJobActions.has(jobId)) return;
      setPendingJobAction(jobId, 'cancel');
      try {
        const canceled = await window.electronAPI.cancelJob(jobId);
        if (!canceled) {
          await window.electronAPI.dismissJob(jobId);
        }
      } catch {
        clearPendingJobAction(jobId);
        renderJobs(lastJobs);
      }
      return;
    }

    const dismissBtn = closestEl(e.target, '[data-dismiss-job]');
    if (dismissBtn) {
      const jobId = dismissBtn.dataset.dismissJob || '';
      if (jobId) {
        clearPendingJobAction(jobId);
        await window.electronAPI.dismissJob(jobId);
      }
      return;
    }

    const actionBtn = closestEl(e.target, '[data-job-action]');
    if (actionBtn) {
      const payload = {
        jobId: actionBtn.dataset.jobId,
        type: actionBtn.dataset.jobAction,
        itemId: actionBtn.dataset.itemId,
      };
      onJobActionCallback?.(payload);
    }
  });

  window.electronAPI.onJobsUpdated((jobs) => scheduleRenderJobs(jobs));
  window.electronAPI.getJobs().then((jobs) => scheduleRenderJobs(jobs));
}

function renderJobs(jobs) {
  lastJobs = Array.isArray(jobs) ? jobs : [];
  const container = document.getElementById('jobsContainer');
  if (!container) return;

  const runningIds = new Set(lastJobs.filter((j) => j.status === 'running').map((j) => j.id));
  for (const jobId of [...pendingJobActions.keys()]) {
    if (!runningIds.has(jobId)) {
      clearPendingJobAction(jobId);
    }
  }

  if (lastJobs.length === 0) {
    container.hidden = true;
    container.innerHTML = '';
    return;
  }

  container.hidden = false;
  container.innerHTML = lastJobs
    .map((job) => {
      const isRunning = job.status === 'running';
      const isIndeterminate = isRunning && job.progress === null;
      const pct = job.progress ?? 0;
      const pctText = isRunning ? (isIndeterminate ? t('jobs.running') : `${pct}%`) : '';
      const pending = pendingJobActions.get(job.id) || null;
      const isStalled = Boolean(isRunning && job.stalledHint);
      const showVerifyBtn = Boolean(isRunning && (job.waitingForInstaller || job.canVerifyManually));

      const verifyBtnHtml = showVerifyBtn
        ? `<button type="button" class="job-verify-btn ${isStalled ? 'is-highlighted' : ''}" data-confirm-job-finished="${escapeHTML(job.id)}" title="${escapeHTML(t('jobs.confirmFinishedTitle'))}" ${pending ? 'disabled' : ''}>${escapeHTML(pending?.action === 'verify' ? t('common.checking') : t('jobs.confirmFinished'))}</button>`
        : '';

      const actionHtml = job.action
        ? `<button type="button" class="job-action-btn" data-job-id="${escapeHTML(job.id)}" data-job-action="${escapeHTML(job.action.type)}" data-item-id="${escapeHTML(job.action.itemId || '')}">${escapeHTML(job.action.label)}</button>`
        : '';

      const cancelLabel =
        pending?.action === 'cancel' ? t('jobs.canceling') : isStalled ? t('jobs.remove') : t('jobs.cancel');
      const cancelTitle = isStalled ? t('jobs.removeTitle') : t('jobs.cancelTitle');

      const controlHtml = isRunning
        ? `<button type="button" class="job-cancel-btn" data-cancel-job="${escapeHTML(job.id)}" title="${escapeHTML(cancelTitle)}" ${pending ? 'disabled' : ''}>${escapeHTML(cancelLabel)}</button>`
        : `<button type="button" class="job-dismiss-btn" data-dismiss-job="${escapeHTML(job.id)}" title="${escapeHTML(t('jobs.closeTitle'))}">✕</button>`;

      const stalledHintHtml = isStalled
        ? `<div class="job-stalled-hint">${escapeHTML(t('jobs.stalledHint'))}</div>`
        : '';

      return `
        <div class="job-row job-${escapeHTML(job.status)} ${isStalled ? 'is-stalled' : ''}">
          <div class="job-meta">
            <div class="job-header">
              <strong class="job-title">${escapeHTML(job.title)}</strong>
              <span class="job-detail" title="${escapeHTML(job.detail)}">${escapeHTML(job.detail)}</span>
            </div>
            ${stalledHintHtml}
            <div class="job-bar-track">
              <div class="job-bar-fill ${isIndeterminate ? 'is-indeterminate' : ''}" style="width: ${isIndeterminate ? 35 : pct}%"></div>
            </div>
          </div>
          <div class="job-controls">
            ${pctText ? `<span class="job-pct">${pctText}</span>` : ''}
            ${verifyBtnHtml}
            ${actionHtml}
            ${controlHtml}
          </div>
        </div>
      `;
    })
    .join('');
}
