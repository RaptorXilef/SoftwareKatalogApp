import {
  DEV_PROJECT_ICON_PRESETS,
  type DevProjectIcon,
  normalizeDevProjectIcon,
  normalizeDevProjectType,
} from '../../shared/dev-projects-logic.ts';
import { getProjectFolderBaseName } from '../../shared/dev-ui-logic.ts';
import type { DevProjectListEntry } from '../../shared/ipc-contract.ts';
import { showToast } from '../components/toast.ts';
import { refreshDevProjects, state } from '../state.ts';
import { renderDevProjectIconHtml } from '../utils/dev-project-icon.ts';
import { closestButton, closestEl } from '../utils/dom.ts';
import { t } from '../utils/i18n.ts';
import { escapeHTML } from '../utils/sanitize.ts';
import { closeModal, resetModalContent } from './index.js';
import { ensureAdminAuthenticated } from './login-modal.js';

let activeMetaModalToken = 0;

export interface OpenDevProjectMetaModalOptions {
  project?: DevProjectListEntry | null;
  initialPath?: string;
  onSaved?: ((project: DevProjectListEntry | null, isNew: boolean) => void) | null;
}

/**
 * Tastaturbedienbarer In-App-Dialog zum Anlegen oder Bearbeiten eines DEV-Projekts
 * (Anzeigename, Ordner, wiederverwendbare Projektart inkl. Vorlagenverwaltung, Preset- & Bild-Icon, Notizen).
 */
export async function renderDevProjectMetaModal({
  project = null,
  initialPath = '',
  onSaved = null,
}: OpenDevProjectMetaModalOptions = {}): Promise<DevProjectListEntry | null> {
  const isEdit = Boolean(project);
  const authOk = await ensureAdminAuthenticated({
    reason: t(isEdit ? 'dev.authReasonEditProject' : 'dev.authReasonAddProject'),
  });
  if (!authOk) return null;

  const overlay = document.getElementById('modalOverlay');
  const modal = document.getElementById('modalContent');
  if (!overlay || !modal) return null;

  resetModalContent();
  const token = ++activeMetaModalToken;
  state.currentModalId = null;
  state.isEditModalOpen = false;

  const isStillOpen = (): boolean => token === activeMetaModalToken && !overlay.hidden;

  let draftPath = isEdit ? project?.path || '' : initialPath || '';
  const defaultFolderName = getProjectFolderBaseName(draftPath);
  let draftName = isEdit ? project?.name || defaultFolderName : defaultFolderName;
  let draftProjectType = isEdit ? normalizeDevProjectType(project?.projectType) : '';
  let draftNewTypeInput = '';
  let draftIcon: DevProjectIcon | null = isEdit ? normalizeDevProjectIcon(project?.icon) : null;
  let draftIconPath: string | null = isEdit ? (project?.iconPath ?? null) : null;
  let draftNotes = isEdit ? project?.notes || '' : '';
  let nameTouched = Boolean(isEdit && project?.name);
  let showTypeManager = false;
  let renamingTypeName = '';
  let renameTypeDraft = '';
  let isSaving = false;
  let isPickingIcon = false;
  let isManagingTypes = false;

  const getAvailableTypes = (): string[] => {
    const base = Array.isArray(state.devProjectTypes) ? [...state.devProjectTypes] : [];
    const seen = new Set(base.map((item) => item.toLowerCase()));
    if (draftProjectType && !seen.has(draftProjectType.toLowerCase())) {
      base.push(draftProjectType);
    }
    return base;
  };

  return new Promise<DevProjectListEntry | null>((resolve) => {
    let settled = false;
    const finish = (value: DevProjectListEntry | null): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const syncLivePreview = (): void => {
      const previewHost = modal.querySelector('#devMetaLivePreview');
      if (!(previewHost instanceof HTMLElement)) return;
      const previewName = draftName.trim() || getProjectFolderBaseName(draftPath) || t('dev.fieldNamePlaceholder');
      const previewType = draftProjectType.trim() || normalizeDevProjectType(draftNewTypeInput);
      previewHost.innerHTML = `
        ${renderDevProjectIconHtml({
          icon: draftIcon,
          iconPath: draftIconPath,
          alt: previewName,
          sizeClass: 'is-preview',
        })}
        <div class="dev-meta-preview-text">
          <div class="dev-meta-preview-title-row">
            <strong>${escapeHTML(previewName)}</strong>
            ${previewType ? `<span class="dev-project-type-badge">${escapeHTML(previewType)}</span>` : ''}
          </div>
          <code class="dev-project-path">${escapeHTML(draftPath || t('dev.fieldFolderPlaceholder'))}</code>
        </div>
      `;
    };

    const render = (): void => {
      if (!isStillOpen()) {
        finish(null);
        return;
      }

      const busy = isSaving || isPickingIcon || isManagingTypes;
      const typesList = getAvailableTypes();
      const activePresetId = draftIcon?.kind === 'preset' ? draftIcon.value : '';
      const hasCustomFileIcon = Boolean(draftIcon?.kind === 'file');

      const typeOptionsHtml = [
        `<option value="">${escapeHTML(t('dev.meta.projectTypeNone'))}</option>`,
        ...typesList.map((typeName) => {
          const isSelected = draftProjectType.toLowerCase() === typeName.toLowerCase();
          return `<option value="${escapeHTML(typeName)}" ${isSelected ? 'selected' : ''}>${escapeHTML(typeName)}</option>`;
        }),
      ].join('');

      const typeManagerHtml = showTypeManager
        ? `
          <div class="dev-meta-type-manager">
            <div class="dev-meta-type-manager-head">
              <strong>${escapeHTML(t('dev.meta.manageTypesTitle'))}</strong>
              <span class="muted">${escapeHTML(t('dev.meta.manageTypesHint'))}</span>
            </div>
            ${
              state.devProjectTypes.length === 0
                ? `<p class="muted">${escapeHTML(t('dev.meta.manageTypesEmpty'))}</p>`
                : `<div class="dev-meta-type-chips">
                    ${state.devProjectTypes
                      .map((typeName) => {
                        const isRenaming = renamingTypeName.toLowerCase() === typeName.toLowerCase();
                        if (isRenaming) {
                          return `
                            <div class="dev-meta-type-rename-row">
                              <input
                                type="text"
                                id="devMetaRenameTypeInput"
                                value="${escapeHTML(renameTypeDraft)}"
                                maxlength="60"
                                autocomplete="off"
                                ${busy ? 'disabled' : ''}
                              >
                              <button type="button" class="btn btn-primary btn-xs" data-dev-meta-action="confirm-rename-type" ${busy ? 'disabled' : ''}>✓</button>
                              <button type="button" class="btn btn-ghost btn-xs" data-dev-meta-action="cancel-rename-type" ${busy ? 'disabled' : ''}>✕</button>
                            </div>
                          `;
                        }
                        return `
                          <span class="dev-meta-type-chip">
                            <span>${escapeHTML(typeName)}</span>
                            <button
                              type="button"
                              class="dev-meta-chip-btn"
                              data-dev-meta-action="start-rename-type"
                              data-dev-type-name="${escapeHTML(typeName)}"
                              title="${escapeHTML(t('dev.meta.renameTypeTitle'))}"
                              ${busy ? 'disabled' : ''}
                            >✏️</button>
                            <button
                              type="button"
                              class="dev-meta-chip-btn is-danger"
                              data-dev-meta-action="remove-type"
                              data-dev-type-name="${escapeHTML(typeName)}"
                              title="${escapeHTML(t('dev.meta.removeTypeTitle'))}"
                              ${busy ? 'disabled' : ''}
                            >✕</button>
                          </span>
                        `;
                      })
                      .join('')}
                  </div>`
            }
          </div>
        `
        : '';

      const presetsHtml = DEV_PROJECT_ICON_PRESETS.map((preset) => {
        const isActive = activePresetId === preset.id;
        const label = t(preset.labelKey);
        return `
          <button
            type="button"
            class="dev-icon-preset-btn ${isActive ? 'active' : ''}"
            data-dev-meta-action="select-preset"
            data-dev-preset-id="${escapeHTML(preset.id)}"
            title="${escapeHTML(label)}"
            aria-label="${escapeHTML(label)}"
            aria-pressed="${isActive ? 'true' : 'false'}"
            ${busy ? 'disabled' : ''}
          >
            <span class="dev-icon-preset-glyph" aria-hidden="true">${escapeHTML(preset.glyph)}</span>
            <span class="dev-icon-preset-label">${escapeHTML(label)}</span>
          </button>
        `;
      }).join('');

      modal.innerHTML = `
        <div class="modal-header">
          <div>
            <h2>${escapeHTML(isEdit ? t('dev.dialogEditTitle') : t('dev.dialogAddTitle'))}</h2>
            <span class="muted">${escapeHTML(t('dev.meta.modalSubtitle'))}</span>
          </div>
          <button
            type="button"
            class="icon-btn"
            data-dev-meta-action="close"
            title="${escapeHTML(t('common.cancel'))}"
            aria-label="${escapeHTML(t('common.cancel'))}"
            ${isSaving ? 'disabled' : ''}
          >✕</button>
        </div>

        <div class="modal-body dev-project-dialog-body">
          <div class="dev-meta-live-preview" id="devMetaLivePreview"></div>

          <div class="form-grid-2">
            <label class="form-field">
              <span>${escapeHTML(t('dev.fieldName'))}</span>
              <input
                type="text"
                id="devMetaNameInput"
                value="${escapeHTML(draftName)}"
                placeholder="${escapeHTML(t('dev.fieldNamePlaceholder'))}"
                autocomplete="off"
                ${busy ? 'disabled' : ''}
              >
            </label>

            <label class="form-field">
              <span>${escapeHTML(t('dev.fieldFolder'))}</span>
              <div class="input-action-row">
                <input
                  type="text"
                  id="devMetaPathInput"
                  value="${escapeHTML(draftPath)}"
                  placeholder="${escapeHTML(t('dev.fieldFolderPlaceholder'))}"
                  autocomplete="off"
                  ${busy ? 'disabled' : ''}
                >
                <button type="button" class="btn btn-ghost" data-dev-meta-action="browse-folder" ${busy ? 'disabled' : ''}>📂 ${escapeHTML(t('dev.chooseFolder'))}</button>
              </div>
            </label>
          </div>

          <div class="dev-meta-section">
            <div class="dev-meta-section-head">
              <strong>🏷️ ${escapeHTML(t('dev.meta.fieldProjectType'))}</strong>
              <button
                type="button"
                class="btn btn-ghost btn-xs"
                data-dev-meta-action="toggle-type-manager"
                ${busy ? 'disabled' : ''}
              >${showTypeManager ? '▲' : '⚙️'} ${escapeHTML(t('dev.meta.btnManageTypes'))}</button>
            </div>
            <div class="dev-meta-type-controls">
              <select
                id="devMetaProjectTypeSelect"
                aria-label="${escapeHTML(t('dev.meta.fieldProjectType'))}"
                ${busy ? 'disabled' : ''}
              >${typeOptionsHtml}</select>
              <div class="dev-meta-new-type-row">
                <input
                  type="text"
                  id="devMetaNewTypeInput"
                  value="${escapeHTML(draftNewTypeInput)}"
                  maxlength="60"
                  placeholder="${escapeHTML(t('dev.meta.newTypePlaceholder'))}"
                  autocomplete="off"
                  ${busy ? 'disabled' : ''}
                >
                <button
                  type="button"
                  class="btn btn-local btn-xs"
                  data-dev-meta-action="create-type"
                  ${busy ? 'disabled' : ''}
                >➕ ${escapeHTML(t('dev.meta.btnAddType'))}</button>
              </div>
            </div>
            ${typeManagerHtml}
          </div>

          <div class="dev-meta-section">
            <div class="dev-meta-section-head">
              <strong>🎨 ${escapeHTML(t('dev.meta.fieldIconSection'))}</strong>
              <div class="dev-meta-icon-actions">
                <button
                  type="button"
                  class="btn btn-local btn-xs"
                  data-dev-meta-action="pick-custom-icon"
                  ${busy ? 'disabled' : ''}
                >${isPickingIcon ? '⏳' : '🖼️'} ${escapeHTML(t('dev.meta.btnPickCustomIcon'))}</button>
                <button
                  type="button"
                  class="btn btn-ghost btn-xs"
                  data-dev-meta-action="reset-icon"
                  ${busy || !draftIcon ? 'disabled' : ''}
                >↩️ ${escapeHTML(t('dev.meta.btnResetIcon'))}</button>
              </div>
            </div>
            ${
              hasCustomFileIcon
                ? `<div class="dev-meta-custom-icon-note muted">🖼️ ${escapeHTML(t('dev.meta.customIconActiveHint'))}</div>`
                : ''
            }
            <div class="dev-icon-preset-grid" role="group" aria-label="${escapeHTML(t('dev.meta.iconPresetsAria'))}">
              ${presetsHtml}
            </div>
          </div>

          <label class="form-field">
            <span>${escapeHTML(t('dev.fieldNotes'))}</span>
            <textarea
              id="devMetaNotesInput"
              rows="2"
              placeholder="${escapeHTML(t('dev.fieldNotesPlaceholder'))}"
              ${busy ? 'disabled' : ''}
            >${escapeHTML(draftNotes)}</textarea>
          </label>
        </div>

        <div class="modal-footer">
          <span class="muted">${escapeHTML(t('dev.meta.footerHint'))}</span>
          <div class="footer-group">
            <button type="button" class="btn btn-ghost" data-dev-meta-action="close" ${isSaving ? 'disabled' : ''}>${escapeHTML(t('common.cancel'))}</button>
            <button type="button" class="btn btn-primary" data-dev-meta-action="save" ${busy ? 'disabled' : ''}>${isSaving ? '⏳' : '💾'} ${escapeHTML(isEdit ? t('dev.btnSaveProject') : t('dev.btnAddProject'))}</button>
          </div>
        </div>
      `;

      syncLivePreview();
    };

    const handleCreateProjectType = async (): Promise<void> => {
      const normalized = normalizeDevProjectType(draftNewTypeInput);
      if (!normalized) {
        showToast(t('dev.meta.validationTypeEmpty'), { type: 'warn' });
        return;
      }
      isManagingTypes = true;
      render();
      try {
        const res = await window.electronAPI.manageDevProjectTypes({
          action: 'add',
          name: normalized,
        });
        if (!isStillOpen()) return;
        if (res?.success) {
          if (Array.isArray(res.projectTypes)) {
            state.devProjectTypes = [...res.projectTypes];
          }
          const matched = state.devProjectTypes.find((entry) => entry.toLowerCase() === normalized.toLowerCase());
          draftProjectType = matched || normalized;
          draftNewTypeInput = '';
          showToast(t('dev.meta.toastTypeAdded', { name: draftProjectType }), { type: 'success' });
        } else {
          showToast(res?.error || t('common.unknownError'), { type: 'error', duration: 5000 });
        }
      } finally {
        isManagingTypes = false;
        if (isStillOpen()) render();
      }
    };

    const handleSave = async (): Promise<void> => {
      if (isSaving) return;
      const cleanPath = draftPath.trim();
      const cleanName = draftName.trim();
      if (!cleanPath) {
        showToast(t('dev.validationPathRequired'), { type: 'warn' });
        const inp = modal.querySelector('#devMetaPathInput');
        if (inp instanceof HTMLInputElement) inp.focus();
        return;
      }
      if (!cleanName) {
        showToast(t('dev.validationNameRequired'), { type: 'warn' });
        const inp = modal.querySelector('#devMetaNameInput');
        if (inp instanceof HTMLInputElement) inp.focus();
        return;
      }

      const pendingNewType = normalizeDevProjectType(draftNewTypeInput);
      const effectiveProjectType = pendingNewType || normalizeDevProjectType(draftProjectType);

      isSaving = true;
      render();
      try {
        if (isEdit && project) {
          const res = await window.electronAPI.updateDevProject(project.id, {
            name: cleanName,
            path: cleanPath,
            projectType: effectiveProjectType,
            icon: draftIcon,
            notes: draftNotes.trim(),
          });
          if (!isStillOpen()) return;
          if (!res?.success) {
            showToast(res?.error || t('common.unknownError'), { type: 'error', duration: 6000 });
            return;
          }
          await refreshDevProjects();
          const savedProject = (res.project as DevProjectListEntry | undefined) || null;
          closeModal();
          showToast(t('dev.toastProjectUpdated', { name: savedProject?.name || cleanName }), { type: 'success' });
          onSaved?.(savedProject, false);
          finish(savedProject);
          return;
        }

        const res = await window.electronAPI.addDevProject({
          name: cleanName,
          path: cleanPath,
          projectType: effectiveProjectType,
          icon: draftIcon,
          notes: draftNotes.trim(),
        });
        if (!isStillOpen()) return;
        if (!res?.success) {
          showToast(res?.error || t('common.unknownError'), { type: 'error', duration: 6000 });
          return;
        }
        await refreshDevProjects();
        const savedProject = (res.project as DevProjectListEntry | undefined) || null;
        closeModal();
        showToast(t('dev.toastProjectAdded', { name: savedProject?.name || cleanName }), { type: 'success' });
        onSaved?.(savedProject, true);
        finish(savedProject);
      } finally {
        isSaving = false;
        if (isStillOpen()) render();
      }
    };

    overlay.hidden = false;

    modal.oninput = (e: Event): void => {
      const target = e.target;
      if (target instanceof HTMLInputElement) {
        if (target.id === 'devMetaNameInput') {
          draftName = target.value;
          nameTouched = draftName.trim().length > 0;
          syncLivePreview();
        } else if (target.id === 'devMetaPathInput') {
          draftPath = target.value;
          if (!nameTouched) {
            draftName = getProjectFolderBaseName(draftPath);
            const nameInput = modal.querySelector('#devMetaNameInput');
            if (nameInput instanceof HTMLInputElement) nameInput.value = draftName;
          }
          syncLivePreview();
        } else if (target.id === 'devMetaNewTypeInput') {
          draftNewTypeInput = target.value;
          syncLivePreview();
        } else if (target.id === 'devMetaRenameTypeInput') {
          renameTypeDraft = target.value;
        }
      } else if (target instanceof HTMLTextAreaElement && target.id === 'devMetaNotesInput') {
        draftNotes = target.value;
      }
    };

    modal.onchange = (e: Event): void => {
      const target = e.target;
      if (target instanceof HTMLSelectElement && target.id === 'devMetaProjectTypeSelect') {
        draftProjectType = target.value;
        syncLivePreview();
      }
    };

    modal.onkeydown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        if (!isSaving) {
          e.preventDefault();
          closeModal();
          finish(null);
        }
        return;
      }
      if (e.key === 'Enter') {
        const target = e.target;
        if (target instanceof HTMLTextAreaElement) return;
        if (target instanceof HTMLInputElement && target.id === 'devMetaNewTypeInput') {
          e.preventDefault();
          void handleCreateProjectType();
          return;
        }
        if (target instanceof HTMLInputElement && target.id === 'devMetaRenameTypeInput') {
          e.preventDefault();
          const confirmBtn = modal.querySelector('[data-dev-meta-action="confirm-rename-type"]');
          if (confirmBtn instanceof HTMLButtonElement) confirmBtn.click();
          return;
        }
        if (target instanceof HTMLInputElement) {
          e.preventDefault();
          void handleSave();
        }
      }
    };

    modal.onclick = async (e: Event): Promise<void> => {
      const actionEl = closestEl(e.target, '[data-dev-meta-action]');
      if (!actionEl) return;
      const action = actionEl.dataset.devMetaAction;

      if (action === 'close') {
        if (!isSaving) {
          closeModal();
          finish(null);
        }
        return;
      }

      if (action === 'browse-folder') {
        const picked = await window.electronAPI.selectDir({
          title: t('dev.selectFolderTitle'),
          defaultPath: draftPath.trim() || undefined,
        });
        if (!picked || !isStillOpen()) return;
        draftPath = picked;
        if (!nameTouched) {
          draftName = getProjectFolderBaseName(picked);
        }
        render();
        return;
      }

      if (action === 'select-preset') {
        const presetId = actionEl.dataset.devPresetId || '';
        if (!presetId) return;
        draftIcon = { kind: 'preset', value: presetId };
        draftIconPath = null;
        render();
        return;
      }

      if (action === 'reset-icon') {
        draftIcon = null;
        draftIconPath = null;
        render();
        return;
      }

      if (action === 'pick-custom-icon') {
        if (isPickingIcon) return;
        isPickingIcon = true;
        render();
        try {
          const res = await window.electronAPI.pickDevProjectIcon({
            projectId: project?.id,
            applyImmediately: false,
            title: t('dev.meta.pickIconDialogTitle'),
          });
          if (!isStillOpen()) return;
          if (res?.success && res.icon) {
            draftIcon = res.icon;
            draftIconPath = res.iconPath ?? null;
          } else if (res?.error && !res.canceled) {
            showToast(res.error, { type: 'error', duration: 6000 });
          }
        } finally {
          isPickingIcon = false;
          if (isStillOpen()) render();
        }
        return;
      }

      if (action === 'create-type') {
        await handleCreateProjectType();
        return;
      }

      if (action === 'toggle-type-manager') {
        showTypeManager = !showTypeManager;
        renamingTypeName = '';
        renameTypeDraft = '';
        render();
        return;
      }

      if (action === 'start-rename-type') {
        const typeName = actionEl.dataset.devTypeName || '';
        if (!typeName) return;
        renamingTypeName = typeName;
        renameTypeDraft = typeName;
        render();
        const inp = modal.querySelector('#devMetaRenameTypeInput');
        if (inp instanceof HTMLInputElement) {
          inp.focus();
          inp.select();
        }
        return;
      }

      if (action === 'cancel-rename-type') {
        renamingTypeName = '';
        renameTypeDraft = '';
        render();
        return;
      }

      if (action === 'confirm-rename-type') {
        const oldName = renamingTypeName;
        const newName = normalizeDevProjectType(renameTypeDraft);
        if (!oldName || !newName) {
          showToast(t('dev.meta.validationTypeEmpty'), { type: 'warn' });
          return;
        }
        isManagingTypes = true;
        render();
        try {
          const res = await window.electronAPI.manageDevProjectTypes({
            action: 'rename',
            name: oldName,
            newName,
            updateProjects: true,
          });
          if (!isStillOpen()) return;
          if (res?.success) {
            if (Array.isArray(res.projectTypes)) state.devProjectTypes = [...res.projectTypes];
            if (Array.isArray(res.projects)) state.devProjects = [...res.projects];
            if (draftProjectType.toLowerCase() === oldName.toLowerCase()) {
              draftProjectType = newName;
            }
            renamingTypeName = '';
            renameTypeDraft = '';
            showToast(t('dev.meta.toastTypeRenamed', { oldName, newName }), { type: 'success' });
          } else {
            showToast(res?.error || t('common.unknownError'), { type: 'error', duration: 5000 });
          }
        } finally {
          isManagingTypes = false;
          if (isStillOpen()) render();
        }
        return;
      }

      if (action === 'remove-type') {
        const btn = closestButton(e.target, '[data-dev-meta-action="remove-type"]');
        const typeName = actionEl.dataset.devTypeName || '';
        if (!btn || !typeName) return;
        isManagingTypes = true;
        render();
        try {
          const res = await window.electronAPI.manageDevProjectTypes({
            action: 'remove',
            name: typeName,
          });
          if (!isStillOpen()) return;
          if (res?.success) {
            if (Array.isArray(res.projectTypes)) state.devProjectTypes = [...res.projectTypes];
            showToast(t('dev.meta.toastTypeRemoved', { name: typeName }), { type: 'info' });
          } else {
            showToast(res?.error || t('common.unknownError'), { type: 'error', duration: 5000 });
          }
        } finally {
          isManagingTypes = false;
          if (isStillOpen()) render();
        }
        return;
      }

      if (action === 'save') {
        await handleSave();
      }
    };

    render();
    const initialFocusEl = modal.querySelector(isEdit ? '#devMetaNameInput' : '#devMetaPathInput');
    if (initialFocusEl instanceof HTMLInputElement) {
      initialFocusEl.focus();
    }
  });
}
