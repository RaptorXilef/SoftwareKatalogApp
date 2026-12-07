import { type DevProjectIcon, getDevProjectIconPreset } from '../../shared/dev-projects-logic.ts';
import type { DevProjectListEntry } from '../../shared/ipc-contract.ts';
import { escapeHTML, toMediaUrl } from './sanitize.ts';

const DEFAULT_DEV_PROJECT_GLYPH = '🛠️';

export interface RenderDevProjectIconOptions {
  icon?: DevProjectIcon | string | null;
  iconPath?: string | null;
  alt?: string;
  sizeClass?: string;
}

/**
 * Loest das sichtbare Fallback-Symbol fuer ein DEV-Projekt-Icon auf.
 */
function resolveDevProjectGlyph(icon: DevProjectIcon | string | null | undefined): string {
  if (!icon) return DEFAULT_DEV_PROJECT_GLYPH;
  if (typeof icon === 'string') {
    const preset = getDevProjectIconPreset(icon);
    return preset ? preset.glyph : DEFAULT_DEV_PROJECT_GLYPH;
  }
  if (icon.kind === 'preset') {
    const preset = getDevProjectIconPreset(icon.value);
    return preset ? preset.glyph : DEFAULT_DEV_PROJECT_GLYPH;
  }
  return DEFAULT_DEV_PROJECT_GLYPH;
}

/**
 * Rendert das Projekt-Icon als sicheres HTML (eigenes Bild ueber `catalog-media://` oder Preset-Symbol).
 */
export function renderDevProjectIconHtml({
  icon = null,
  iconPath = null,
  alt = '',
  sizeClass = '',
}: RenderDevProjectIconOptions = {}): string {
  const classes = ['dev-project-icon', sizeClass].filter(Boolean).join(' ');
  if (icon && typeof icon === 'object' && icon.kind === 'file' && iconPath) {
    const mediaUrl = toMediaUrl(iconPath);
    if (mediaUrl) {
      return `
        <span class="${escapeHTML(classes)} is-image">
          <img
            class="dev-project-icon-img"
            src="${escapeHTML(mediaUrl)}"
            alt="${escapeHTML(alt)}"
            loading="lazy"
            decoding="async"
          >
        </span>
      `;
    }
  }
  const glyph = resolveDevProjectGlyph(icon);
  return `<span class="${escapeHTML(classes)}" aria-hidden="true">${escapeHTML(glyph)}</span>`;
}

/**
 * Rendert das kompakte Projektart-Badge fuer Projektkarten und den Projekt-Header.
 */
export function renderDevProjectTypeBadgeHtml(
  project: Pick<DevProjectListEntry, 'projectType'> | null | undefined
): string {
  const projectType = String(project?.projectType || '').trim();
  if (!projectType) return '';
  return `<span class="dev-project-type-badge" title="${escapeHTML(projectType)}">${escapeHTML(projectType)}</span>`;
}
