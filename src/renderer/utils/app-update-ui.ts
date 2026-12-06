import type { AppUpdateInstallResult } from '../../shared/ipc-contract.ts';
import { showToast } from '../components/toast.ts';
import { openNestedDialog } from '../modals/archive-target-modal.js';
import { t } from './i18n.ts';
import { escapeHTML } from './sanitize.ts';

export interface AppUpdateTriggerPayload {
  updateAssetUrl: string | null | undefined;
  updateAssetName?: string | null;
  updateAssetSize?: number | null;
  latestVersion?: string | null;
  expectedSha256?: string | null;
  checksumAssetUrl?: string | null;
  installKind?: string | null;
  isPortable?: boolean;
}

export function getAppUpdateBannerDescription(installKind: string | null | undefined, currentVersion: string): string {
  if (installKind === 'installed') {
    return t('app.updateBannerDescInstalled', { current: currentVersion });
  }
  if (installKind === 'portable-exe') {
    return t('app.updateBannerDescPortableExe', { current: currentVersion });
  }
  if (installKind === 'portable-dir') {
    return t('app.updateBannerDescPortableDir', { current: currentVersion });
  }
  return t('app.updateBannerDesc', { current: currentVersion });
}

async function showPortableZipHandoverModal(res: AppUpdateInstallResult): Promise<void> {
  const filePath = res.filePath || '';
  const appFolder = res.appFolder || '';
  const descKey = res.sha256Verified ? 'appUpdate.handover.zipDescVerified' : 'appUpdate.handover.zipDesc';
  const badgeHtml = res.sha256Verified
    ? `<span class="text-ok">✓ ${escapeHTML(t('appUpdate.handover.sha256VerifiedBadge'))}</span>`
    : '';

  const choice = await openNestedDialog({
    defaultAction: 'later',
    html: `
      <div class="modal-header">
        <h2>📦 ${escapeHTML(t('appUpdate.handover.zipTitle'))}</h2>
        <button type="button" class="icon-btn" data-dialog-action="later" title="${escapeHTML(t('common.close'))}" aria-label="${escapeHTML(t('common.close'))}">✕</button>
      </div>
      <div class="modal-body collision-warning-body">
        <p>${escapeHTML(t(descKey))} ${badgeHtml}</p>
        <div class="collision-meta-card">
          ${
            filePath
              ? `<div class="tech-row"><span>${escapeHTML(t('appUpdate.handover.downloadedFileLabel'))}</span><code>${escapeHTML(filePath)}</code></div>`
              : ''
          }
          ${
            appFolder
              ? `<div class="tech-row"><span>${escapeHTML(t('appUpdate.handover.targetFolderLabel'))}</span><code>${escapeHTML(appFolder)}</code></div>`
              : ''
          }
        </div>
        <div class="collision-actions-grid">
          <button type="button" class="btn btn-primary" data-dialog-action="open-and-quit">📂 ${escapeHTML(t('appUpdate.handover.zipOpenAndQuitBtn'))}</button>
          <button type="button" class="btn btn-ghost" data-dialog-action="reveal">🔍 ${escapeHTML(t('appUpdate.handover.zipRevealBtn'))}</button>
          <button type="button" class="btn btn-ghost" data-dialog-action="later">${escapeHTML(t('appUpdate.handover.laterBtn'))}</button>
        </div>
      </div>
    `,
    onAction: (action: string) =>
      action === 'open-and-quit' || action === 'reveal' || action === 'later' ? action : 'later',
  });

  if (choice === 'open-and-quit' && filePath) {
    const quitRes = await window.electronAPI.quitAppForUpdate({ revealFilePath: filePath });
    if (!quitRes?.success && quitRes?.error) {
      showToast(t('settings.updates.updateFailedToast', { error: quitRes.error }), { type: 'error', duration: 6000 });
    }
  } else if (choice === 'reveal' && filePath) {
    await window.electronAPI.revealAppUpdateFile(filePath);
  }
}

async function showPortableExeHandoverModal(res: AppUpdateInstallResult): Promise<void> {
  const filePath = res.filePath || '';
  const descKey = res.sha256Verified ? 'appUpdate.handover.portableDescVerified' : 'appUpdate.handover.portableDesc';
  const badgeHtml = res.sha256Verified
    ? `<span class="text-ok">✓ ${escapeHTML(t('appUpdate.handover.sha256VerifiedBadge'))}</span>`
    : '';

  const choice = await openNestedDialog({
    defaultAction: 'later',
    html: `
      <div class="modal-header">
        <h2>🚀 ${escapeHTML(t('appUpdate.handover.portableTitle'))}</h2>
        <button type="button" class="icon-btn" data-dialog-action="later" title="${escapeHTML(t('common.close'))}" aria-label="${escapeHTML(t('common.close'))}">✕</button>
      </div>
      <div class="modal-body collision-warning-body">
        <p>${escapeHTML(t(descKey))} ${badgeHtml}</p>
        <div class="collision-meta-card">
          ${
            filePath
              ? `<div class="tech-row"><span>${escapeHTML(t('appUpdate.handover.downloadedFileLabel'))}</span><code>${escapeHTML(filePath)}</code></div>`
              : ''
          }
        </div>
        <div class="collision-actions-grid">
          <button type="button" class="btn btn-primary" data-dialog-action="launch-and-quit">🚀 ${escapeHTML(t('appUpdate.handover.portableLaunchAndQuitBtn'))}</button>
          <button type="button" class="btn btn-ghost" data-dialog-action="reveal-and-quit">📂 ${escapeHTML(t('appUpdate.handover.portableRevealAndQuitBtn'))}</button>
          <button type="button" class="btn btn-ghost" data-dialog-action="later">${escapeHTML(t('appUpdate.handover.laterBtn'))}</button>
        </div>
      </div>
    `,
    onAction: (action: string) =>
      action === 'launch-and-quit' || action === 'reveal-and-quit' || action === 'later' ? action : 'later',
  });

  if (choice === 'launch-and-quit' && filePath) {
    const launchRes = await window.electronAPI.launchAppUpdateFile(filePath, true);
    if (!launchRes?.success) {
      showToast(t('settings.updates.updateFailedToast', { error: launchRes?.error || t('common.unknownError') }), {
        type: 'error',
        duration: 6000,
      });
    }
  } else if (choice === 'reveal-and-quit' && filePath) {
    const quitRes = await window.electronAPI.quitAppForUpdate({ revealFilePath: filePath });
    if (!quitRes?.success && quitRes?.error) {
      showToast(t('settings.updates.updateFailedToast', { error: quitRes.error }), { type: 'error', duration: 6000 });
    }
  }
}

export async function startAppUpdateFlow(updateInfo: AppUpdateTriggerPayload): Promise<AppUpdateInstallResult> {
  const url = String(updateInfo.updateAssetUrl || '').trim();
  if (!url) {
    return { success: false, error: t('appUpdate.errors.invalidUrl') };
  }

  showToast(t('settings.updates.downloadingBgToast'), { type: 'info' });
  const targetKind = updateInfo.installKind || (updateInfo.isPortable ? 'portable-exe' : 'portable-dir');
  const res = await window.electronAPI.installAppUpdate(url, targetKind, {
    version: updateInfo.latestVersion ?? null,
    assetName: updateInfo.updateAssetName ?? null,
    expectedSize: updateInfo.updateAssetSize ?? null,
    expectedSha256: updateInfo.expectedSha256 ?? null,
    checksumAssetUrl: updateInfo.checksumAssetUrl ?? null,
  });

  if (!res?.success) {
    if (!res?.canceled && !res?.alreadyRunning) {
      showToast(t('settings.updates.updateFailedToast', { error: res?.error || t('common.unknownError') }), {
        type: 'error',
        duration: res?.fileLocked ? 9000 : 6000,
      });
    }
    return res || { success: false, error: t('common.unknownError') };
  }

  if (res.action === 'open-installer-and-quit') {
    showToast(t('appUpdate.handover.installerStartedToast'), { type: 'success', duration: 5000 });
    return res;
  }

  if (res.action === 'download-and-reveal') {
    await showPortableZipHandoverModal(res);
    return res;
  }

  if (res.action === 'download-and-handover') {
    await showPortableExeHandoverModal(res);
    return res;
  }

  return res;
}
