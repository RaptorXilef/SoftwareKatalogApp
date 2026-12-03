export const DEFAULT_LOCALE = 'en';
export const AUTO_LOCALE = 'auto';

const LOCALE_CODE_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;
const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;

export type MessageDictionary = Record<string, unknown>;

export interface LocaleMeta {
  code: string;
  name: string;
  nativeName: string;
  author: string;
}

export interface AvailableLocaleInfo {
  code: string;
  name: string;
  nativeName: string;
  author?: string;
  source?: string;
}

export interface I18nInitialState {
  locale?: string;
  configuredLanguage?: string;
  messages?: MessageDictionary;
  fallbackMessages?: MessageDictionary;
  availableLocales?: readonly AvailableLocaleInfo[];
  userLocalesDir?: string;
}

export interface I18nStateUpdate extends I18nInitialState {
  activeLocale?: string;
}

export interface I18nSnapshot {
  locale: string;
  configuredLanguage: string;
  messages: MessageDictionary;
  fallbackMessages: MessageDictionary;
  availableLocales: AvailableLocaleInfo[];
  userLocalesDir: string;
}

export type I18nListener = (snapshot: I18nSnapshot) => void;

export interface I18nInstance {
  t: (key: string, params?: Record<string, unknown>) => string;
  hasKey: (key: string) => boolean;
  setState: (nextState?: I18nStateUpdate) => I18nSnapshot;
  onChange: (listener: I18nListener) => () => void;
  getSnapshot: () => I18nSnapshot;
  getLocale: () => string;
  getConfiguredLanguage: () => string;
  getMessages: () => MessageDictionary;
  getFallbackMessages: () => MessageDictionary;
  getAvailableLocales: () => AvailableLocaleInfo[];
  getUserLocalesDir: () => string;
}

/**
 * Normalizes a BCP-47-like locale code (e.g. "de_DE" -> "de-de").
 * Returns an empty string if invalid.
 */
export function normalizeLocaleCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const clean = raw.trim().replace(/_/g, '-').toLowerCase();
  if (!clean || clean === AUTO_LOCALE) return '';
  return LOCALE_CODE_RE.test(clean) ? clean : '';
}

/**
 * Normalizes the configured language setting ('auto' or a locale code, defaulting to 'en').
 */
export function normalizeConfiguredLanguage(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_LOCALE;
  const clean = raw.trim().replace(/_/g, '-').toLowerCase();
  if (!clean) return DEFAULT_LOCALE;
  if (clean === AUTO_LOCALE) return AUTO_LOCALE;
  return LOCALE_CODE_RE.test(clean) ? clean : DEFAULT_LOCALE;
}

/**
 * Resolves the effective locale code against available locales with fallback to 'en'.
 */
export function resolveEffectiveLocale(
  requestedCode: unknown,
  availableCodes: readonly string[] = [DEFAULT_LOCALE],
  systemLocale: unknown = DEFAULT_LOCALE
): string {
  const normalizedAvailable: string[] = [];
  const availableSet = new Set<string>();

  for (const rawCode of Array.isArray(availableCodes) ? availableCodes : []) {
    const code = normalizeLocaleCode(rawCode);
    if (code && !availableSet.has(code)) {
      availableSet.add(code);
      normalizedAvailable.push(code);
    }
  }

  if (normalizedAvailable.length === 0) {
    availableSet.add(DEFAULT_LOCALE);
    normalizedAvailable.push(DEFAULT_LOCALE);
  }

  const defaultCandidate = availableSet.has(DEFAULT_LOCALE) ? DEFAULT_LOCALE : normalizedAvailable[0];

  const matchAvailable = (rawCandidate: unknown): string => {
    const code = normalizeLocaleCode(rawCandidate);
    if (!code) return '';
    if (availableSet.has(code)) return code;
    const base = code.split('-')[0];
    if (base && availableSet.has(base)) return base;
    return '';
  };

  const configured = normalizeConfiguredLanguage(requestedCode);
  if (!configured || configured === AUTO_LOCALE) {
    return matchAvailable(systemLocale) || defaultCandidate;
  }

  return matchAvailable(configured) || defaultCandidate;
}

/**
 * Extracts normalized locale metadata from a dictionary's `_meta` block.
 */
export function extractLocaleMeta(
  dictionary: MessageDictionary | null | undefined,
  fallbackCode: string = DEFAULT_LOCALE
): LocaleMeta {
  const rawMeta =
    dictionary && typeof dictionary === 'object' && !Array.isArray(dictionary) && dictionary._meta
      ? dictionary._meta
      : {};
  const meta: Record<string, unknown> =
    rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta) ? (rawMeta as Record<string, unknown>) : {};
  const fallback = normalizeLocaleCode(fallbackCode) || DEFAULT_LOCALE;
  const code = normalizeLocaleCode(meta.code) || fallback;
  const name = typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : code.toUpperCase();
  const nativeName = typeof meta.nativeName === 'string' && meta.nativeName.trim() ? meta.nativeName.trim() : name;
  const author = typeof meta.author === 'string' ? meta.author.trim() : '';

  return {
    code,
    name,
    nativeName,
    author,
  };
}

/**
 * Flattens a nested dictionary (skipping `_meta`) into a flat `{ 'dot.key': 'string' }` object.
 */
export function flattenMessages(dict: MessageDictionary | null | undefined, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  if (!dict || typeof dict !== 'object' || Array.isArray(dict)) {
    return out;
  }

  for (const [key, value] of Object.entries(dict)) {
    if (!prefix && key === '_meta') continue;
    const nextKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') {
      out[nextKey] = value;
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      Object.assign(out, flattenMessages(value as MessageDictionary, nextKey));
    }
  }

  return out;
}

/**
 * Resolves a dot-separated translation key (or direct key) from a dictionary.
 */
function getNestedValue(dict: MessageDictionary | null | undefined, key: string): string | null {
  if (!dict || typeof dict !== 'object' || typeof key !== 'string' || !key) {
    return null;
  }
  if (typeof dict[key] === 'string') {
    return dict[key];
  }
  const parts = key.split('.');
  let cur: unknown = dict;
  for (const part of parts) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur) || part === '_meta') {
      return null;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return typeof cur === 'string' ? cur : null;
}

/**
 * Replaces `{placeholder}` tokens with provided parameter values.
 */
export function interpolate(template: string, params: Record<string, unknown> | null | undefined = {}): string {
  const str = String(template ?? '');
  if (!params || typeof params !== 'object') {
    return str;
  }
  return str.replace(PLACEHOLDER_RE, (match: string, token: string) => {
    const val = params[token];
    if (val === undefined || val === null) {
      return match;
    }
    return String(val);
  });
}

function clonePlainObject(obj: MessageDictionary | null | undefined): MessageDictionary {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  return { ...obj };
}

/**
 * Creates a standalone, dependency-free i18n translator instance.
 * Fallback chain: active messages -> fallbackMessages ('en') -> key name.
 */
export function createI18n(initialState: I18nInitialState = {}): I18nInstance {
  let state: I18nSnapshot = {
    locale: normalizeLocaleCode(initialState.locale) || DEFAULT_LOCALE,
    configuredLanguage: normalizeConfiguredLanguage(initialState.configuredLanguage || initialState.locale),
    messages: clonePlainObject(initialState.messages),
    fallbackMessages: clonePlainObject(initialState.fallbackMessages),
    availableLocales: Array.isArray(initialState.availableLocales) ? [...initialState.availableLocales] : [],
    userLocalesDir: typeof initialState.userLocalesDir === 'string' ? initialState.userLocalesDir : '',
  };

  const listeners = new Set<I18nListener>();

  function getSnapshot(): I18nSnapshot {
    return {
      locale: state.locale,
      configuredLanguage: state.configuredLanguage,
      messages: state.messages,
      fallbackMessages: state.fallbackMessages,
      availableLocales: [...state.availableLocales],
      userLocalesDir: state.userLocalesDir,
    };
  }

  /**
   * Translates a key using the active dictionary, falling back to 'en', then the key itself.
   */
  function t(key: string, params: Record<string, unknown> = {}): string {
    const keyStr = String(key ?? '');
    const raw = getNestedValue(state.messages, keyStr) ?? getNestedValue(state.fallbackMessages, keyStr) ?? keyStr;
    return interpolate(raw, params);
  }

  function hasKey(key: string): boolean {
    const keyStr = String(key ?? '');
    return getNestedValue(state.messages, keyStr) !== null || getNestedValue(state.fallbackMessages, keyStr) !== null;
  }

  /**
   * Updates the active dictionary and language metadata, notifying subscribers.
   */
  function setState(nextState: I18nStateUpdate = {}): I18nSnapshot {
    const src: I18nStateUpdate = nextState && typeof nextState === 'object' ? nextState : {};
    const nextLocale = normalizeLocaleCode(src.activeLocale ?? src.locale ?? state.locale) || DEFAULT_LOCALE;
    const nextConfigured =
      src.configuredLanguage !== undefined
        ? normalizeConfiguredLanguage(src.configuredLanguage)
        : state.configuredLanguage;

    state = {
      locale: nextLocale,
      configuredLanguage: nextConfigured,
      messages: src.messages !== undefined ? clonePlainObject(src.messages) : state.messages,
      fallbackMessages:
        src.fallbackMessages !== undefined ? clonePlainObject(src.fallbackMessages) : state.fallbackMessages,
      availableLocales: Array.isArray(src.availableLocales) ? [...src.availableLocales] : state.availableLocales,
      userLocalesDir: typeof src.userLocalesDir === 'string' ? src.userLocalesDir : state.userLocalesDir,
    };

    const snapshot = getSnapshot();
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber errors
      }
    }
    return snapshot;
  }

  /**
   * Registers a listener invoked whenever `setState` updates the active language.
   */
  function onChange(listener: I18nListener): () => void {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    t,
    hasKey,
    setState,
    onChange,
    getSnapshot,
    getLocale: () => state.locale,
    getConfiguredLanguage: () => state.configuredLanguage,
    getMessages: () => state.messages,
    getFallbackMessages: () => state.fallbackMessages,
    getAvailableLocales: () => [...state.availableLocales],
    getUserLocalesDir: () => state.userLocalesDir,
  };
}

export const i18n: I18nInstance = createI18n();

export const t = (key: string, params: Record<string, unknown> = {}): string => i18n.t(key, params);
export const hasI18nKey = (key: string): boolean => i18n.hasKey(key);
export const setI18nState = (nextState?: I18nStateUpdate): I18nSnapshot => i18n.setState(nextState);
export const getI18nLocale = (): string => i18n.getLocale();
export const getConfiguredLanguage = (): string => i18n.getConfiguredLanguage();
export const getAvailableLocales = (): AvailableLocaleInfo[] => i18n.getAvailableLocales();
export const onI18nChange = (listener: I18nListener): (() => void) => i18n.onChange(listener);
