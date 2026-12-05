import type {
  OnboardingCandidate,
  OnboardingCompletenessReport,
  OnboardingSecondaryBinding,
} from '../../shared/folder-onboarding-logic.ts';
import type { ApplyFolderOnboardingResult } from '../../shared/ipc-contract.ts';
import { formatFolderNameAsDisplayName } from '../../shared/meta-enrichment-logic.ts';
import { showToast } from '../components/toast.ts';
import { state } from '../state.ts';
import { getLocalizedProviderBadge, getLocalizedProviderName, t } from '../utils/i18n.ts';
import { escapeHTML } from '../utils/sanitize.ts';

type OnboardingCandidateModalOutcome =
  | { action: 'applied'; result: ApplyFolderOnboardingResult; candidate: OnboardingCandidate }
  | { action: 'leave-empty' }
  | { action: 'edit-manual' };

type OnboardingMissingInfoOutcome = 'leave-empty' | 'edit-manual';

export interface RunFolderOnboardingFlowParams {
  targetDir: string;
  hadExistingMeta?: boolean;
  displayName?: string;
  onEnsureProvidersChecked?: () => Promise<void>;
  onReload: () => Promise<void>;
  onOpenEdit: (itemId: string) => unknown;
}

function getDialogElements(): { overlay: HTMLElement; dialog: HTMLElement } | null {
  const overlay = document.getElementById('dialogOverlay');
  const dialog = document.getElementById('dialogContent');
  if (!(overlay instanceof HTMLElement) || !(dialog instanceof HTMLElement)) {
    return null;
  }
  return { overlay, dialog };
}

function extractFolderBaseName(targetDir: string): string {
  const normalized = String(targetDir || '')
    .trim()
    .replace(/[\\/]+$/, '');
  if (!normalized) return '';
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || normalized;
}

function renderProviderBadgeHtml(providerId: string, fallbackName?: string | null): string {
  const badge = getLocalizedProviderBadge(providerId, state.providers);
  const label = badge?.label || fallbackName || getLocalizedProviderName(providerId, state.providers) || providerId;
  const cls = badge?.badgeClass || `is-${providerId}`;
  return `<span class="provider-badge ${escapeHTML(cls)}">${escapeHTML(label)}</span>`;
}

function formatSecondarySummary(bindings: readonly OnboardingSecondaryBinding[] | undefined): string {
  if (!Array.isArray(bindings) || bindings.length === 0) return '';
  return bindings
    .map((b) => getLocalizedProviderName(b.provider, state.providers) || b.providerName || b.provider)
    .join(', ');
}

function buildMissingFieldsSummary(report: OnboardingCompletenessReport | undefined): string[] {
  if (!report) return [];
  const items: string[] = [];
  if (!report.hasProviderBinding) items.push(t('onboarding.missingFieldProvider'));
  if (!report.hasDescription) items.push(t('onboarding.missingFieldDescription'));
  if (!report.hasHomepage) items.push(t('onboarding.missingFieldHomepage'));
  return items;
}

/**
 * Zeigt den Auswahl-Dialog bei mehreren mehrdeutigen Paketmanager-Treffern
 * (tastaturbedienbar, sortiert nach Relevanz & `providerPriority`).
 */
function showOnboardingCandidateModal({
  displayName,
  candidates,
  targetDir,
  itemId,
}: {
  displayName: string;
  candidates: readonly OnboardingCandidate[];
  targetDir: string;
  itemId: string;
}): Promise<OnboardingCandidateModalOutcome> {
  const els = getDialogElements();
  if (!els || candidates.length === 0) {
    return Promise.resolve({ action: 'leave-empty' });
  }

  const { overlay, dialog } = els;
  let selectedIdx = 0;
  let isApplying = false;

  const listHtml = candidates
    .map((cand, idx) => {
      const confPct = Math.round((cand.confidence || 0) * 100);
      const secondaryBadges = cand.secondaryBindings
        .map(
          (sec) =>
            `<span class="onboarding-secondary-pill">+ ${escapeHTML(
              getLocalizedProviderName(sec.provider, state.providers) || sec.providerName || sec.provider
            )}</span>`
        )
        .join('');
      const metaParts = [cand.version ? `v${cand.version}` : '', cand.publisher ? cand.publisher : ''].filter(Boolean);

      return `
        <button
          type="button"
          class="onboarding-candidate-item ${idx === 0 ? 'is-selected' : ''}"
          role="option"
          aria-selected="${idx === 0 ? 'true' : 'false'}"
          data-onboarding-candidate-idx="${idx}"
        >
          <span class="onboarding-candidate-radio" aria-hidden="true"></span>
          <div class="onboarding-candidate-main">
            <div class="onboarding-candidate-head">
              <strong class="onboarding-candidate-name">${escapeHTML(cand.name)}</strong>
              <span class="onboarding-confidence-pill" title="${escapeHTML(t('onboarding.confidenceTitle'))}">${confPct}%</span>
            </div>
            <div class="onboarding-candidate-badges">
              ${renderProviderBadgeHtml(cand.primaryProvider, cand.primaryProviderName)}
              ${secondaryBadges}
              <code class="onboarding-candidate-id">${escapeHTML(cand.packageId)}</code>
            </div>
            ${
              metaParts.length > 0
                ? `<div class="onboarding-candidate-meta">${escapeHTML(metaParts.join(' · '))}</div>`
                : ''
            }
            ${
              cand.shortDescription
                ? `<p class="onboarding-candidate-desc">${escapeHTML(cand.shortDescription)}</p>`
                : ''
            }
          </div>
        </button>
      `;
    })
    .join('');

  dialog.classList.add('modal-onboarding');
  dialog.innerHTML = `
    <div class="modal-header">
      <div>
        <h2>🔎 ${escapeHTML(t('onboarding.selectTitle'))}</h2>
        <p class="onboarding-header-sub">${escapeHTML(t('onboarding.selectSubtitle', { name: displayName }))}</p>
      </div>
      <button type="button" class="icon-btn" data-onboarding-action="leave-empty" title="${escapeHTML(t('common.close'))}" aria-label="${escapeHTML(t('common.close'))}">✕</button>
    </div>

    <div class="modal-body onboarding-body">
      <div class="onboarding-candidate-list" id="onboardingCandidateList" role="listbox" aria-label="${escapeHTML(t('onboarding.candidateListAria'))}">
        ${listHtml}
      </div>
      <div id="onboardingApplyStatus" class="onboarding-apply-status" hidden></div>
    </div>

    <div class="modal-footer onboarding-footer">
      <div class="footer-group">
        <button type="button" class="btn btn-ghost" data-onboarding-action="leave-empty">${escapeHTML(t('onboarding.btnLeaveWithoutProvider'))}</button>
        <button type="button" class="btn btn-ghost" data-onboarding-action="edit-manual">✏️ ${escapeHTML(t('onboarding.btnEditManual'))}</button>
      </div>
      <div class="footer-group">
        <button type="button" class="btn btn-primary" id="btnOnboardingApply" data-onboarding-action="apply">✨ ${escapeHTML(t('onboarding.btnSelectAndComplete'))}</button>
      </div>
    </div>
  `;
  overlay.hidden = false;

  const updateSelection = (nextIdx: number, shouldFocus = false): void => {
    if (isApplying) return;
    const bounded = Math.max(0, Math.min(candidates.length - 1, nextIdx));
    selectedIdx = bounded;
    const buttons = dialog.querySelectorAll<HTMLButtonElement>('[data-onboarding-candidate-idx]');
    buttons.forEach((btn, idx) => {
      const active = idx === selectedIdx;
      btn.classList.toggle('is-selected', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      if (active && shouldFocus) {
        btn.focus();
        btn.scrollIntoView({ block: 'nearest' });
      }
    });
  };

  return new Promise<OnboardingCandidateModalOutcome>((resolve) => {
    let settled = false;

    const finish = (outcome: OnboardingCandidateModalOutcome): void => {
      if (settled) return;
      settled = true;
      overlay.hidden = true;
      dialog.classList.remove('modal-onboarding');
      dialog.innerHTML = '';
      dialog.onclick = null;
      overlay.onclick = null;
      document.removeEventListener('keydown', onKeyDown, true);
      resolve(outcome);
    };

    const setBusy = (busy: boolean, statusText = ''): void => {
      isApplying = busy;
      dialog.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => {
        btn.disabled = busy;
      });
      const applyBtn = dialog.querySelector<HTMLButtonElement>('#btnOnboardingApply');
      if (applyBtn) {
        applyBtn.textContent = busy
          ? `⏳ ${t('onboarding.btnApplying')}`
          : `✨ ${t('onboarding.btnSelectAndComplete')}`;
      }
      const statusEl = dialog.querySelector<HTMLElement>('#onboardingApplyStatus');
      if (statusEl) {
        statusEl.hidden = !statusText;
        statusEl.textContent = statusText;
      }
    };

    const triggerApply = async (): Promise<void> => {
      if (isApplying) return;
      const chosen = candidates[selectedIdx];
      if (!chosen) return;
      setBusy(true, t('onboarding.applyingStatus', { name: chosen.name }));
      try {
        const res = await window.electronAPI.applyFolderOnboarding({
          targetDir,
          itemId,
          candidate: chosen,
          origin: 'manual',
        });
        if (!res?.success) {
          setBusy(false, '');
          showToast(res?.error || t('onboarding.applyFailedToast'), { type: 'error', duration: 6000 });
          return;
        }
        finish({ action: 'applied', result: res, candidate: chosen });
      } catch (err: unknown) {
        setBusy(false, '');
        const msg = err instanceof Error ? err.message : String(err);
        showToast(t('common.errorPrefix', { error: msg }), { type: 'error', duration: 6000 });
      }
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (isApplying) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish({ action: 'leave-empty' });
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        updateSelection(selectedIdx + 1, true);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        updateSelection(selectedIdx - 1, true);
      } else if (e.key === 'Home') {
        e.preventDefault();
        e.stopPropagation();
        updateSelection(0, true);
      } else if (e.key === 'End') {
        e.preventDefault();
        e.stopPropagation();
        updateSelection(candidates.length - 1, true);
      } else if (e.key === 'Enter') {
        const activeEl = document.activeElement;
        if (
          activeEl instanceof HTMLElement &&
          activeEl.dataset.onboardingAction &&
          activeEl.dataset.onboardingAction !== 'apply'
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        void triggerApply();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);

    overlay.onclick = (e: MouseEvent) => {
      if (e.target === overlay && !isApplying) {
        finish({ action: 'leave-empty' });
      }
    };

    dialog.onclick = (e: MouseEvent) => {
      if (isApplying || !(e.target instanceof Element)) return;

      const candBtn = e.target.closest<HTMLButtonElement>('[data-onboarding-candidate-idx]');
      if (candBtn) {
        const idx = Number.parseInt(candBtn.dataset.onboardingCandidateIdx || '0', 10);
        if (Number.isFinite(idx)) {
          updateSelection(idx);
        }
        return;
      }

      const actBtn = e.target.closest<HTMLElement>('[data-onboarding-action]');
      if (!actBtn) return;
      const action = actBtn.dataset.onboardingAction;
      if (action === 'apply') {
        void triggerApply();
      } else if (action === 'edit-manual') {
        finish({ action: 'edit-manual' });
      } else if (action === 'leave-empty') {
        finish({ action: 'leave-empty' });
      }
    };

    const firstOption = dialog.querySelector<HTMLButtonElement>('[data-onboarding-candidate-idx="0"]');
    firstOption?.focus();
  });
}

/**
 * Kompakter In-App-Dialog bei "Nichts gefunden" oder wenn zentrale Infos nach der Anreicherung leer blieben.
 */
function showOnboardingMissingInfoModal({
  displayName,
  notFound = false,
  pcDetected = false,
  primaryProviderName = '',
  missingInfo,
}: {
  displayName: string;
  notFound?: boolean;
  pcDetected?: boolean;
  primaryProviderName?: string;
  missingInfo?: OnboardingCompletenessReport;
}): Promise<OnboardingMissingInfoOutcome> {
  const els = getDialogElements();
  if (!els) {
    return Promise.resolve('leave-empty');
  }

  const { overlay, dialog } = els;
  const titleText = notFound ? t('onboarding.notFoundTitle') : t('onboarding.missingInfoTitle');
  const descText = notFound
    ? t('onboarding.notFoundDesc', { name: displayName })
    : t('onboarding.missingInfoDesc', { name: displayName });

  const missingLabels = buildMissingFieldsSummary(missingInfo);
  const summaryRows: string[] = [
    `<div class="tech-row"><span>${escapeHTML(t('onboarding.summaryFolderName'))}</span><strong>${escapeHTML(displayName)}</strong></div>`,
    `<div class="tech-row"><span>${escapeHTML(t('onboarding.summaryProvider'))}</span><span>${escapeHTML(
      primaryProviderName || t('onboarding.summaryNoneFound')
    )}</span></div>`,
    `<div class="tech-row"><span>${escapeHTML(t('onboarding.summaryPcDetection'))}</span><span>${escapeHTML(
      pcDetected ? t('onboarding.summaryPcFound') : t('onboarding.summaryPcNotFound')
    )}</span></div>`,
  ];
  if (missingLabels.length > 0) {
    summaryRows.push(
      `<div class="tech-row"><span>${escapeHTML(t('onboarding.summaryMissingFields'))}</span><span>${escapeHTML(
        missingLabels.join(', ')
      )}</span></div>`
    );
  }

  dialog.classList.add('modal-onboarding-compact');
  dialog.innerHTML = `
    <div class="modal-header">
      <h2>📝 ${escapeHTML(titleText)}</h2>
      <button type="button" class="icon-btn" data-onboarding-missing-action="leave-empty" title="${escapeHTML(t('common.close'))}" aria-label="${escapeHTML(t('common.close'))}">✕</button>
    </div>

    <div class="modal-body collision-warning-body">
      <p>${escapeHTML(descText)}</p>
      <div class="collision-meta-card">
        ${summaryRows.join('')}
      </div>
    </div>

    <div class="modal-footer">
      <span></span>
      <div class="footer-group">
        <button type="button" class="btn btn-ghost" data-onboarding-missing-action="leave-empty">${escapeHTML(t('onboarding.btnLeaveEmpty'))}</button>
        <button type="button" class="btn btn-primary" id="btnOnboardingEditManual" data-onboarding-missing-action="edit-manual">✏️ ${escapeHTML(t('onboarding.btnCompleteManually'))}</button>
      </div>
    </div>
  `;
  overlay.hidden = false;

  return new Promise<OnboardingMissingInfoOutcome>((resolve) => {
    let settled = false;

    const finish = (choice: OnboardingMissingInfoOutcome): void => {
      if (settled) return;
      settled = true;
      overlay.hidden = true;
      dialog.classList.remove('modal-onboarding-compact');
      dialog.innerHTML = '';
      dialog.onclick = null;
      overlay.onclick = null;
      document.removeEventListener('keydown', onKeyDown, true);
      resolve(choice);
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish('leave-empty');
      }
    };

    document.addEventListener('keydown', onKeyDown, true);

    overlay.onclick = (e: MouseEvent) => {
      if (e.target === overlay) {
        finish('leave-empty');
      }
    };

    dialog.onclick = (e: MouseEvent) => {
      if (!(e.target instanceof Element)) return;
      const btn = e.target.closest<HTMLElement>('[data-onboarding-missing-action]');
      if (!btn) return;
      finish(btn.dataset.onboardingMissingAction === 'edit-manual' ? 'edit-manual' : 'leave-empty');
    };

    dialog.querySelector<HTMLButtonElement>('#btnOnboardingEditManual')?.focus();
  });
}

/**
 * Fuehrt den vollstaendigen Onboarding-Ablauf direkt nach dem Hinzufuegen eines Softwareordners aus.
 */
export async function runFolderOnboardingFlow({
  targetDir,
  hadExistingMeta = false,
  displayName = '',
  onEnsureProvidersChecked,
  onReload,
  onOpenEdit,
}: RunFolderOnboardingFlowParams): Promise<void> {
  const cleanDisplayName =
    displayName || formatFolderNameAsDisplayName(extractFolderBaseName(targetDir)) || extractFolderBaseName(targetDir);

  if (typeof onEnsureProvidersChecked === 'function') {
    await onEnsureProvidersChecked();
  }

  if (!hadExistingMeta) {
    showToast(t('onboarding.searchingToast', { name: cleanDisplayName }), { type: 'info', duration: 3500 });
  }

  const prep = await window.electronAPI.prepareFolderOnboarding({
    targetDir,
    hadExistingMeta,
  });

  await onReload();

  if (!prep?.success) {
    showToast(prep?.error || t('toasts.softwareAdded'), {
      type: prep?.error ? 'warn' : 'success',
      duration: 5000,
    });
    return;
  }

  const resolvedName = prep.displayName || cleanDisplayName;
  const resolvedItemId = prep.itemId || prep.item?.id || '';

  if (prep.status === 'skipped-existing') {
    showToast(t('onboarding.existingMetaKeptToast', { name: resolvedName }), { type: 'success' });
    return;
  }

  if (prep.status === 'auto-completed') {
    const providerLabel =
      (prep.primaryProvider ? getLocalizedProviderName(prep.primaryProvider, state.providers) : '') ||
      prep.primaryProviderName ||
      prep.primaryProvider ||
      '';
    const secondarySummary = formatSecondarySummary(prep.secondaryBindings);

    if (prep.missingInfo?.missing && resolvedItemId) {
      const choice = await showOnboardingMissingInfoModal({
        displayName: resolvedName,
        notFound: false,
        pcDetected: Boolean(prep.pcDetected),
        primaryProviderName: providerLabel,
        missingInfo: prep.missingInfo,
      });
      if (choice === 'edit-manual') {
        await onOpenEdit(resolvedItemId);
      } else {
        showToast(t('onboarding.autoCompletedToast', { name: resolvedName, provider: providerLabel }), {
          type: 'success',
          duration: 5000,
        });
      }
      return;
    }

    const toastMsg = secondarySummary
      ? t('onboarding.autoCompletedWithSecondaryToast', {
          name: resolvedName,
          provider: providerLabel,
          secondary: secondarySummary,
        })
      : t('onboarding.autoCompletedToast', { name: resolvedName, provider: providerLabel });
    showToast(toastMsg, { type: 'success', duration: 5500 });
    return;
  }

  if (prep.status === 'needs-selection' && Array.isArray(prep.candidates) && prep.candidates.length > 0) {
    const selectionOutcome = await showOnboardingCandidateModal({
      displayName: resolvedName,
      candidates: prep.candidates,
      targetDir,
      itemId: resolvedItemId,
    });

    if (selectionOutcome.action === 'applied') {
      await onReload();
      const applyRes = selectionOutcome.result;
      const finalItemId = applyRes.itemId || applyRes.item?.id || resolvedItemId;
      const providerLabel =
        (applyRes.primaryProvider ? getLocalizedProviderName(applyRes.primaryProvider, state.providers) : '') ||
        applyRes.primaryProviderName ||
        selectionOutcome.candidate.primaryProviderName ||
        selectionOutcome.candidate.primaryProvider;

      if (applyRes.missingInfo?.missing && finalItemId) {
        const missingChoice = await showOnboardingMissingInfoModal({
          displayName: resolvedName,
          notFound: false,
          pcDetected: Boolean(applyRes.pcDetected),
          primaryProviderName: providerLabel,
          missingInfo: applyRes.missingInfo,
        });
        if (missingChoice === 'edit-manual') {
          await onOpenEdit(finalItemId);
          return;
        }
      }

      showToast(t('onboarding.selectedCompletedToast', { name: resolvedName, provider: providerLabel }), {
        type: 'success',
        duration: 5000,
      });
      return;
    }

    if (selectionOutcome.action === 'edit-manual' && resolvedItemId) {
      await onOpenEdit(resolvedItemId);
      return;
    }

    showToast(t('onboarding.leftEmptyToast', { name: resolvedName }), { type: 'info' });
    return;
  }

  // status === 'not-found'
  if (resolvedItemId) {
    const choice = await showOnboardingMissingInfoModal({
      displayName: resolvedName,
      notFound: true,
      pcDetected: Boolean(prep.pcDetected),
      missingInfo: prep.missingInfo,
    });
    if (choice === 'edit-manual') {
      await onOpenEdit(resolvedItemId);
      return;
    }
  }
  showToast(t('onboarding.leftEmptyToast', { name: resolvedName }), { type: 'info' });
}
