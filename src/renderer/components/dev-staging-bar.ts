import { type DevSemverTier, type DevStagedUpdateItem, inferSemverTier } from '../../shared/dev-dryrun-logic.ts';
import { getDevManagerMeta } from '../../shared/dev-ui-logic.ts';
import { getDevStagedUpdates, setDevStagedUpdates, stageDevUpdate, unstageDevUpdate } from '../state.ts';
import { t } from '../utils/i18n.ts';
import { escapeHTML } from '../utils/sanitize.ts';

export interface DevUpdateLike {
  manager?: string;
  name?: string;
  current?: string;
  wanted?: string;
  latest?: string;
  scope?: string;
  isMajor?: boolean;
  hasWantedUpdate?: boolean;
  semverOptions?: {
    patch?: string;
    minor?: string;
    major?: string;
  };
}

/**
 * Erzeugt ein normiertes `DevStagedUpdateItem` aus einem Update-Eintrag und der gewaehlten SemVer-Stufe.
 */
export function buildStagedItemFromUpdate(upd: DevUpdateLike, selectedTier?: string): DevStagedUpdateItem | null {
  const manager = String(upd?.manager || '')
    .trim()
    .toLowerCase();
  const name = String(upd?.name || '').trim();
  if (!manager || !name) return null;

  const currentVersion = String(upd.current || '').trim();
  const opts = upd.semverOptions;
  let targetVersion = '';
  let tier: DevSemverTier = 'minor';
  let allowMajor = false;
  let exactTarget = false;

  if (opts && typeof opts === 'object') {
    const cleanTier = String(selectedTier || '')
      .trim()
      .toLowerCase();
    if (cleanTier === 'patch' && opts.patch) {
      targetVersion = opts.patch;
      tier = 'patch';
      exactTarget = true;
    } else if (cleanTier === 'minor' && opts.minor) {
      targetVersion = opts.minor;
      tier = 'minor';
      exactTarget = true;
    } else if (cleanTier === 'major' && opts.major) {
      targetVersion = opts.major;
      tier = 'major';
      allowMajor = true;
      exactTarget = true;
    } else if (opts.minor) {
      targetVersion = opts.minor;
      tier = 'minor';
      exactTarget = true;
    } else if (opts.patch) {
      targetVersion = opts.patch;
      tier = 'patch';
      exactTarget = true;
    } else if (opts.major) {
      targetVersion = opts.major;
      tier = 'major';
      allowMajor = true;
      exactTarget = true;
    }
  }

  if (!targetVersion) {
    const hasWanted = Boolean(upd.hasWantedUpdate && upd.wanted && upd.wanted !== currentVersion);
    if (hasWanted) {
      targetVersion = String(upd.wanted || '').trim();
      tier = inferSemverTier(currentVersion, targetVersion, false);
      allowMajor = tier === 'major';
    } else {
      targetVersion = String(upd.latest || upd.wanted || '').trim();
      tier = inferSemverTier(currentVersion, targetVersion, Boolean(upd.isMajor));
      allowMajor = tier === 'major' || Boolean(upd.isMajor);
    }
  }

  const scope = String(upd.scope || 'prod').toLowerCase();
  return {
    manager,
    name,
    currentVersion,
    targetVersion,
    semverTier: tier,
    isDev: scope === 'dev',
    scope,
    allowMajor,
    exactTarget,
  };
}

/**
 * Merkt alle sicheren (Patch/Minor) Updates aus einer gefilterten Liste im Update-Warenkorb vor.
 */
export function stageSafeUpdates(
  projectId: string,
  updates: readonly DevUpdateLike[]
): { addedCount: number; staged: DevStagedUpdateItem[] } {
  const existing = getDevStagedUpdates(projectId);
  const nextItems: DevStagedUpdateItem[] = [...existing];
  const existingKeys = new Set(existing.map((i) => `${i.manager}:${i.name.toLowerCase()}`));
  let addedCount = 0;

  for (const upd of updates) {
    const opts = upd.semverOptions;
    let safeTier: string | undefined;
    if (opts && typeof opts === 'object') {
      if (opts.minor) safeTier = 'minor';
      else if (opts.patch) safeTier = 'patch';
      else continue;
    } else {
      const current = String(upd.current || '').trim();
      const wanted = String(upd.wanted || '').trim();
      if (!upd.hasWantedUpdate || !wanted || wanted === current) continue;
    }

    const stagedItem = buildStagedItemFromUpdate(upd, safeTier);
    if (!stagedItem || stagedItem.semverTier === 'major') continue;
    const key = `${stagedItem.manager}:${stagedItem.name.toLowerCase()}`;
    if (!existingKeys.has(key)) {
      addedCount += 1;
      existingKeys.add(key);
    }
    nextItems.push(stagedItem);
  }

  const normalized = setDevStagedUpdates(projectId, nextItems);
  return { addedCount, staged: normalized };
}

/**
 * Toggelt ein einzelnes Paket im Update-Warenkorb oder aktualisiert dessen vorgemerkte Zielversion.
 */
export function toggleStagedUpdate(
  projectId: string,
  item: DevStagedUpdateItem
): { stagedNow: boolean; items: DevStagedUpdateItem[] } {
  const current = getDevStagedUpdates(projectId);
  const existing = current.find(
    (entry) => entry.manager === item.manager && entry.name.toLowerCase() === item.name.toLowerCase()
  );
  if (existing && existing.targetVersion === item.targetVersion) {
    return { stagedNow: false, items: unstageDevUpdate(projectId, item.manager, item.name) };
  }
  return { stagedNow: true, items: stageDevUpdate(projectId, item) };
}

/**
 * Rendert die kompakte Update-Warenkorb-Leiste (Staging-Bar) fuer das DEV-Projekt.
 */
export function renderDevStagingBarHtml(
  projectId: string,
  {
    projectBusy = false,
    applyBusy = false,
    safeUpdatesCount = 0,
  }: { projectBusy?: boolean; applyBusy?: boolean; safeUpdatesCount?: number } = {}
): string {
  const staged = getDevStagedUpdates(projectId);
  if (staged.length === 0 && safeUpdatesCount === 0) return '';

  if (staged.length === 0) {
    return `
      <div class="dev-staging-bar is-empty">
        <div class="dev-staging-bar-left">
          <span class="muted">🛒 ${escapeHTML(t('dev.staging.barTitle'))}</span>
        </div>
        <div class="dev-staging-bar-actions">
          <button
            type="button"
            class="btn btn-ghost btn-xs"
            data-dev-ws-action="stage-safe-updates"
            ${projectBusy ? 'disabled' : ''}
          >➕ ${escapeHTML(t('dev.staging.btnStageSafe', { count: safeUpdatesCount }))}</button>
        </div>
      </div>
    `;
  }

  const managers = [...new Set(staged.map((s) => s.manager))];
  const managerBadgesHtml = managers
    .map((mgr) => {
      const meta = getDevManagerMeta(mgr);
      return `<span class="provider-badge ${escapeHTML(meta.badgeClass)}">${escapeHTML(meta.label)}</span>`;
    })
    .join('');

  const itemsHtml = staged
    .map((item) => {
      const tierCls = item.semverTier === 'major' ? 'is-major' : item.semverTier === 'minor' ? 'is-minor' : 'is-patch';
      const verText = item.targetVersion
        ? `${item.currentVersion ? `v${item.currentVersion} -> ` : ''}v${item.targetVersion}`
        : 'latest';
      return `
        <span class="dev-staged-chip ${tierCls}">
          <strong>${escapeHTML(item.name)}</strong>
          <code>${escapeHTML(verText)}</code>
          <button
            type="button"
            class="dev-staged-chip-remove"
            data-dev-ws-action="unstage-pkg"
            data-dev-manager="${escapeHTML(item.manager)}"
            data-dev-pkg="${escapeHTML(item.name)}"
            title="${escapeHTML(t('dev.staging.removeItemTitle', { name: item.name }))}"
            aria-label="${escapeHTML(t('dev.staging.removeItemTitle', { name: item.name }))}"
            ${projectBusy ? 'disabled' : ''}
          >✕</button>
        </span>
      `;
    })
    .join('');

  return `
    <section class="dev-staging-bar is-active" aria-label="${escapeHTML(t('dev.staging.barTitle'))}">
      <div class="dev-staging-bar-top">
        <div class="dev-staging-bar-left">
          <strong>🛒 ${escapeHTML(t('dev.staging.barTitle'))}</strong>
          <span class="card-chip">${escapeHTML(t('dev.staging.countLabel', { count: staged.length }))}</span>
          <div class="dev-staging-managers">${managerBadgesHtml}</div>
        </div>
        <div class="dev-staging-bar-actions">
          ${
            safeUpdatesCount > 0
              ? `<button
                  type="button"
                  class="btn btn-ghost btn-xs"
                  data-dev-ws-action="stage-safe-updates"
                  ${projectBusy ? 'disabled' : ''}
                >➕ ${escapeHTML(t('dev.staging.btnStageSafe', { count: safeUpdatesCount }))}</button>`
              : ''
          }
          <button
            type="button"
            class="btn btn-ghost btn-xs"
            data-dev-ws-action="clear-staged"
            ${projectBusy ? 'disabled' : ''}
          >🧹 ${escapeHTML(t('dev.staging.btnClear'))}</button>
          <button
            type="button"
            class="btn btn-online btn-xs"
            data-dev-ws-action="preview-staged"
            ${projectBusy ? 'disabled' : ''}
          >🔍 ${escapeHTML(t('dev.staging.btnPreview'))}</button>
          <button
            type="button"
            class="btn btn-primary btn-xs"
            data-dev-ws-action="apply-staged"
            ${projectBusy ? 'disabled' : ''}
          >${applyBusy ? '⏳' : '🛡️'} ${escapeHTML(applyBusy ? t('dev.staging.btnApplying') : t('dev.staging.btnApplyWithBackup'))}</button>
        </div>
      </div>
      <div class="dev-staged-chips">${itemsHtml}</div>
    </section>
  `;
}
