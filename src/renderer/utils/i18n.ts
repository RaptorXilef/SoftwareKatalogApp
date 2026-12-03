import {
  DEFAULT_LOCALE,
  getAvailableLocales,
  getConfiguredLanguage,
  getI18nLocale,
  hasI18nKey,
  type I18nSnapshot,
  type I18nStateUpdate,
  onI18nChange,
  setI18nState,
  t,
} from '../../shared/i18n.ts';
import type { I18nState } from '../../shared/ipc-contract.ts';
import {
  getProviderBadgeInfo,
  type KnownProviderDisplayId,
  PROVIDER_DISPLAY_META,
  type ProviderBadgeInfo,
  type ProviderDescriptorLike,
} from '../../shared/unified-packages.ts';

export { getAvailableLocales, getConfiguredLanguage, getI18nLocale, onI18nChange, t };

export interface ProviderLocalizationSubject extends ProviderDescriptorLike {
  description?: string | null;
  uninstallWarning?: string | null;
}

export interface SourceTemplateLike {
  name?: string | null;
  url?: string | null;
  description?: string | null;
}

export interface PolicyErrorLike {
  reason?: string | null;
  error?: string | null;
}

export interface InitRendererI18nOptions {
  onLanguageUpdated?: (snapshot: I18nSnapshot) => void;
}

function getKnownProviderLabel(id: string): string {
  if (Object.hasOwn(PROVIDER_DISPLAY_META, id)) {
    return PROVIDER_DISPLAY_META[id as KnownProviderDisplayId].label;
  }
  return id;
}

/**
 * Returns the localized display name for a provider ID or provider object.
 */
export function getLocalizedProviderName(
  providerOrId: string | ProviderDescriptorLike | null | undefined,
  providersList: readonly (ProviderDescriptorLike | null | undefined)[] = []
): string {
  const id =
    typeof providerOrId === 'string'
      ? providerOrId.trim().toLowerCase()
      : String(providerOrId?.id || '')
          .trim()
          .toLowerCase();
  if (id === 'archive') {
    return t('providers.names.archive');
  }
  if (providerOrId && typeof providerOrId === 'object' && providerOrId.name) {
    return String(providerOrId.name);
  }
  const found = Array.isArray(providersList)
    ? providersList.find((p) => String(p?.id || '').toLowerCase() === id)
    : null;
  if (found?.name) return String(found.name);
  return getKnownProviderLabel(id);
}

/**
 * Returns provider badge info with localized Archive label.
 */
export function getLocalizedProviderBadge(
  providerId: unknown,
  providersList: readonly (ProviderDescriptorLike | null | undefined)[] = []
): ProviderBadgeInfo | null {
  const info = getProviderBadgeInfo(providerId, providersList);
  if (!info) return null;
  if (info.id === 'archive') {
    return { ...info, label: t('providers.names.archive') };
  }
  return info;
}

/**
 * Returns the localized provider description if available.
 */
export function getLocalizedProviderDescription(provider: ProviderLocalizationSubject | null | undefined): string {
  const id = String(provider?.id || '')
    .trim()
    .toLowerCase();
  const key = id ? `providers.descriptions.${id}` : '';
  if (key && hasI18nKey(key)) {
    return t(key);
  }
  return String(provider?.description || '');
}

/**
 * Returns the localized provider uninstall warning if available.
 */
export function getLocalizedProviderUninstallWarning(provider: ProviderLocalizationSubject | null | undefined): string {
  if (!provider?.uninstallWarning) return '';
  const id = String(provider?.id || '')
    .trim()
    .toLowerCase();
  const key = id ? `providers.uninstallWarnings.${id}` : '';
  if (key && hasI18nKey(key)) {
    return t(key);
  }
  return String(provider.uninstallWarning || '');
}

/**
 * Returns the localized description for a provider source quick template.
 */
export function getLocalizedSourceTemplateDescription(
  providerId: string | null | undefined,
  template: SourceTemplateLike | null | undefined
): string {
  const cleanPm = String(providerId || '')
    .trim()
    .toLowerCase();
  const cleanName = String(template?.name || '').trim();
  const key = cleanPm && cleanName ? `providerSources.templates.${cleanPm}.${cleanName}` : '';
  if (key && hasI18nKey(key)) {
    return t(key);
  }
  return String(template?.description || template?.url || cleanName || '');
}

/**
 * Maps a policy evaluation result to a localized error message.
 */
export function getLocalizedPolicyError(
  policyEval: PolicyErrorLike | null | undefined,
  fallbackKey = 'policy.blockedDefault'
): string {
  const reason = policyEval?.reason;
  if (reason === 'not-in-whitelist') return t('policy.errorNotInWhitelist');
  if (reason === 'in-blacklist') return t('policy.errorInBlacklist');
  if (reason === 'adware-silent-conflict') return t('policy.errorAdwareConflict');
  return String(policyEval?.error || t(fallbackKey));
}

/**
 * Applies translations to all `[data-i18n*]` elements under `root` and updates `<html lang>` / `<title>`.
 */
export function applyTranslationsToDom(root: ParentNode = document): void {
  if (!root || typeof root.querySelectorAll !== 'function') return;

  if (root === document && document.documentElement) {
    document.documentElement.lang = getI18nLocale() || DEFAULT_LOCALE;
    const appTitle = t('app.title');
    if (appTitle && appTitle !== 'app.title') {
      document.title = appTitle;
    }
  }

  for (const el of root.querySelectorAll('[data-i18n]')) {
    const key = el.getAttribute('data-i18n');
    if (key) el.textContent = t(key);
  }

  for (const el of root.querySelectorAll('[data-i18n-title]')) {
    const key = el.getAttribute('data-i18n-title');
    if (key) el.setAttribute('title', t(key));
  }

  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) el.setAttribute('placeholder', t(key));
  }

  for (const el of root.querySelectorAll('[data-i18n-aria-label]')) {
    const key = el.getAttribute('data-i18n-aria-label');
    if (key) el.setAttribute('aria-label', t(key));
  }

  for (const el of root.querySelectorAll('[data-i18n-label]')) {
    const key = el.getAttribute('data-i18n-label');
    if (key) el.setAttribute('label', t(key));
  }

  for (const el of root.querySelectorAll('[data-i18n-alt]')) {
    const key = el.getAttribute('data-i18n-alt');
    if (key) el.setAttribute('alt', t(key));
  }
}

/**
 * Updates renderer i18n state from a main-process snapshot and refreshes static DOM translations.
 */
export function applyI18nState(payload: (I18nState | I18nStateUpdate) | null | undefined): I18nSnapshot | null {
  if (!payload || typeof payload !== 'object') return null;
  const activeLocale =
    payload.activeLocale ||
    ('locale' in payload && typeof payload.locale === 'string' ? payload.locale : '') ||
    DEFAULT_LOCALE;
  const snapshot = setI18nState({
    activeLocale,
    configuredLanguage: payload.configuredLanguage || payload.activeLocale || DEFAULT_LOCALE,
    messages: payload.messages || {},
    fallbackMessages: payload.fallbackMessages || {},
    availableLocales: Array.isArray(payload.availableLocales) ? payload.availableLocales : [],
    userLocalesDir: typeof payload.userLocalesDir === 'string' ? payload.userLocalesDir : '',
  });
  applyTranslationsToDom(document);
  return snapshot;
}

/**
 * Loads initial i18n state from main process and subscribes to live language changes.
 */
export async function initRendererI18n({ onLanguageUpdated }: InitRendererI18nOptions = {}): Promise<() => void> {
  if (typeof window.electronAPI?.getI18nState === 'function') {
    try {
      const initial = await window.electronAPI.getI18nState();
      applyI18nState(initial);
    } catch (err) {
      console.warn('Could not load initial i18n state:', err);
    }
  } else {
    applyTranslationsToDom(document);
  }

  if (typeof window.electronAPI?.onLanguageChanged === 'function') {
    return window.electronAPI.onLanguageChanged((nextState) => {
      const snapshot = applyI18nState(nextState);
      if (snapshot && typeof onLanguageUpdated === 'function') {
        onLanguageUpdated(snapshot);
      }
    });
  }

  return () => {};
}
