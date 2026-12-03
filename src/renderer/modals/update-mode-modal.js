import { summarizeUpdateExecutionOptions } from '../../shared/catalog-filter-logic.ts';
import { evaluateItemPolicy } from '../state.ts';
import { t } from '../utils/i18n.ts';
import { escapeHTML } from '../utils/sanitize.ts';
import { openNestedDialog } from './archive-target-modal.js';

/**
 * Oeffnet einen In-App-Dialog zur Auswahl zwischen interaktiver und stiller Update-Ausfuehrung.
 * Beruecksichtigt Adware-Schutz (interactive-required) und Zugriffsrichtlinien (silent-only).
 * @param {Array<Record<string, any>>} targetItems
 * @param {{ title?: string, description?: string, detailMeta?: string }} [options]
 * @returns {Promise<'interactive' | 'silent' | 'cancel'>}
 */
export async function askUpdateExecutionModeDialog(
  targetItems,
  { title = '', description = '', detailMeta = '' } = {}
) {
  const items = Array.isArray(targetItems) ? targetItems.filter(Boolean) : [];
  if (items.length === 0) return 'cancel';

  const summary = summarizeUpdateExecutionOptions(items, (item) => evaluateItemPolicy(item, 'update'));

  const modalTitle = title || t('updateModeModal.title');
  const modalDesc =
    description ||
    (items.length === 1
      ? t('updateModeModal.descSingle', { name: items[0].name || items[0].packageId || t('common.unknownError') })
      : t('updateModeModal.descBatch', { count: items.length }));

  const notices = [];
  if (summary.allBlocked) {
    notices.push(
      `<div class="auth-integrity-banner is-warn">🚫 ${escapeHTML(t('updateModeModal.allBlockedNotice'))}</div>`
    );
  } else {
    if (summary.allSilentOnly) {
      notices.push(
        `<div class="auth-integrity-banner is-ok">🔒 ${escapeHTML(t('updateModeModal.policySilentOnlyNotice'))}</div>`
      );
    }
    if (summary.allProtected) {
      notices.push(
        `<div class="auth-integrity-banner is-warn">🛡️ ${escapeHTML(t('updateModeModal.allProtectedNotice'))}</div>`
      );
    } else if (summary.protectedCount > 0) {
      notices.push(
        `<div class="auth-integrity-banner is-warn">🛡️ ${escapeHTML(t('updateModeModal.mixedProtectedNotice', { count: summary.protectedCount }))}</div>`
      );
    }
    if (summary.adwareConflictCount > 0) {
      notices.push(
        `<div class="auth-integrity-banner is-warn">🚫 ${escapeHTML(t('updateModeModal.adwareConflictNotice', { count: summary.adwareConflictCount }))}</div>`
      );
    }
  }

  const interactivePrimary = summary.allowInteractive && !summary.allSilentOnly;
  const silentPrimary = !interactivePrimary && summary.allowSilent;

  const result = await openNestedDialog({
    defaultAction: 'cancel',
    html: `
      <div class="modal-header">
        <h2>⬆️ ${escapeHTML(modalTitle)}</h2>
        <button type="button" class="icon-btn" data-dialog-action="cancel" title="${escapeHTML(t('common.cancel'))}" aria-label="${escapeHTML(t('common.cancel'))}">✕</button>
      </div>
      <div class="modal-body update-mode-dialog-body">
        <p class="update-mode-dialog-desc">${escapeHTML(modalDesc)}</p>
        ${detailMeta ? `<div class="update-mode-dialog-meta">${escapeHTML(detailMeta)}</div>` : ''}
        ${notices.join('')}
        <div class="update-mode-choice-list">
          <button
            type="button"
            class="update-mode-choice ${interactivePrimary ? 'is-recommended' : ''}"
            data-dialog-action="interactive"
            ${summary.allowInteractive ? '' : 'disabled'}
          >
            <span class="update-mode-choice-icon" aria-hidden="true">🖱️</span>
            <span class="update-mode-choice-text">
              <strong class="update-mode-choice-title">${escapeHTML(t('updateModeModal.interactiveTitle'))}</strong>
              <span class="muted">${escapeHTML(t('updateModeModal.interactiveDesc'))}</span>
            </span>
          </button>
          <button
            type="button"
            class="update-mode-choice ${silentPrimary ? 'is-recommended' : ''}"
            data-dialog-action="silent"
            ${summary.allowSilent ? '' : 'disabled'}
          >
            <span class="update-mode-choice-icon" aria-hidden="true">⚡</span>
            <span class="update-mode-choice-text">
              <strong class="update-mode-choice-title">${escapeHTML(t('updateModeModal.silentTitle'))}</strong>
              <span class="muted">${escapeHTML(t('updateModeModal.silentDesc'))}</span>
            </span>
          </button>
        </div>
        <div class="update-mode-dialog-footer">
          <button type="button" class="btn btn-ghost" data-dialog-action="cancel">${escapeHTML(t('common.cancel'))}</button>
        </div>
      </div>
    `,
    onAction: (act) => (act === 'interactive' || act === 'silent' ? act : 'cancel'),
  });

  return result === 'interactive' || result === 'silent' ? result : 'cancel';
}
