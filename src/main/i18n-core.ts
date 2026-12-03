import fs from 'node:fs';
import path from 'node:path';
import {
  AUTO_LOCALE,
  type AvailableLocaleInfo,
  DEFAULT_LOCALE,
  i18n as defaultI18n,
  extractLocaleMeta,
  type I18nInstance,
  type MessageDictionary,
  normalizeConfiguredLanguage,
  normalizeLocaleCode,
  resolveEffectiveLocale,
} from '../shared/i18n.ts';

type LocaleSource = 'builtin' | 'custom';

interface LoadedLocaleEntry {
  code: string;
  name: string;
  nativeName: string;
  author: string;
  source: LocaleSource;
  filePath: string;
  messages: MessageDictionary;
}

export interface LoadedLocalesBundle {
  localesMap: Map<string, LoadedLocaleEntry>;
  availableLocales: Array<AvailableLocaleInfo & { author: string; source: LocaleSource }>;
}

export type I18nServiceSnapshot = {
  configuredLanguage: string;
  activeLocale: string;
  messages: MessageDictionary;
  fallbackMessages: MessageDictionary;
  availableLocales: Array<AvailableLocaleInfo & { author: string; source: LocaleSource }>;
  userLocalesDir: string;
};

export type SetLanguageResult = I18nServiceSnapshot & {
  success: true;
};

export interface CreateI18nServiceDeps {
  getBuiltinLocalesDirFn?: () => string;
  getUserLocalesDirFn?: () => string;
  getConfigFn?: () => Record<string, unknown>;
  saveConfigFn?: (patch: Record<string, unknown>) => void;
  getSystemLocaleFn?: () => string;
  onLanguageChanged?: ((snapshot: I18nServiceSnapshot) => void) | null;
  i18nInstance?: I18nInstance;
}

export interface ConfigureI18nServiceOptions {
  onLanguageChanged?: (snapshot: I18nServiceSnapshot) => void;
}

export interface I18nService {
  configure: (options?: ConfigureI18nServiceOptions) => void;
  init: () => I18nServiceSnapshot;
  reloadLocales: () => LoadedLocalesBundle;
  getState: (options?: { reload?: boolean }) => I18nServiceSnapshot;
  setLanguage: (code: string) => SetLanguageResult;
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') return err.message;
  return String(err);
}

function readJsonDir(dirPath: string, source: LocaleSource, localesMap: Map<string, LoadedLocaleEntry>): void {
  if (!dirPath) return;
  let entries: fs.Dirent[];
  try {
    if (!fs.existsSync(dirPath)) return;
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue;
    const fullPath = path.join(dirPath, entry.name);
    const stem = path.basename(entry.name, path.extname(entry.name));
    try {
      const rawText = fs.readFileSync(fullPath, 'utf-8');
      const parsed: unknown = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        console.warn(`Locale file ignored (invalid object): ${fullPath}`);
        continue;
      }
      const parsedRecord = parsed as Record<string, unknown>;
      const meta = extractLocaleMeta(parsedRecord, stem);
      const { _meta: _ignoredMeta, ...messages } = parsedRecord;
      localesMap.set(meta.code, {
        ...meta,
        source,
        filePath: fullPath,
        messages,
      });
    } catch (err: unknown) {
      console.warn(`Could not load locale file ${fullPath}:`, getErrorMessage(err));
    }
  }
}

/**
 * Loads built-in and community locale JSON files from disk.
 * Community locales from `userDir` can add new languages or override built-in ones.
 */
export function loadLocalesFromDirs({
  builtinDir = '',
  userDir = '',
}: {
  builtinDir?: string;
  userDir?: string;
} = {}): LoadedLocalesBundle {
  const localesMap = new Map<string, LoadedLocaleEntry>();

  readJsonDir(builtinDir, 'builtin', localesMap);
  readJsonDir(userDir, 'custom', localesMap);

  const availableLocales = Array.from(localesMap.values())
    .map(({ code, name, nativeName, author, source }) => ({
      code,
      name,
      nativeName,
      author,
      source,
    }))
    .sort((a, b) => {
      if (a.code === DEFAULT_LOCALE) return -1;
      if (b.code === DEFAULT_LOCALE) return 1;
      if (a.code === 'de') return -1;
      if (b.code === 'de') return 1;
      return a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
    });

  return { localesMap, availableLocales };
}

/**
 * Creates the main-process i18n service with dependency injection for unit testing.
 */
export function createI18nService(deps: CreateI18nServiceDeps = {}): I18nService {
  const getBuiltinLocalesDirFn =
    typeof deps.getBuiltinLocalesDirFn === 'function' ? deps.getBuiltinLocalesDirFn : () => '';
  const getUserLocalesDirFn = typeof deps.getUserLocalesDirFn === 'function' ? deps.getUserLocalesDirFn : () => '';
  const getConfigFn = typeof deps.getConfigFn === 'function' ? deps.getConfigFn : () => ({});
  const saveConfigFn = typeof deps.saveConfigFn === 'function' ? deps.saveConfigFn : () => {};
  const getSystemLocaleFn =
    typeof deps.getSystemLocaleFn === 'function' ? deps.getSystemLocaleFn : () => DEFAULT_LOCALE;
  const i18nInstance = deps.i18nInstance || defaultI18n;

  let onLanguageChanged = typeof deps.onLanguageChanged === 'function' ? deps.onLanguageChanged : null;
  let cachedLocales = loadLocalesFromDirs({
    builtinDir: getBuiltinLocalesDirFn(),
    userDir: getUserLocalesDirFn(),
  });

  function ensureUserLocalesDir(): string {
    const userDir = getUserLocalesDirFn();
    if (!userDir) return '';
    try {
      if (!fs.existsSync(userDir)) {
        fs.mkdirSync(userDir, { recursive: true });
      }
    } catch {
      // Ignore if directory cannot be created
    }
    return userDir;
  }

  function reloadLocales(): LoadedLocalesBundle {
    const builtinDir = getBuiltinLocalesDirFn();
    const userDir = getUserLocalesDirFn();
    cachedLocales = loadLocalesFromDirs({ builtinDir, userDir });
    return cachedLocales;
  }

  function validateConfiguredLanguage(rawCode: unknown): string {
    const normalized = normalizeConfiguredLanguage(rawCode);
    if (normalized === AUTO_LOCALE) return AUTO_LOCALE;
    const availableCodes = cachedLocales.availableLocales.map((item) => item.code);
    if (availableCodes.includes(normalized)) return normalized;
    const base = normalizeLocaleCode(normalized).split('-')[0];
    if (base && availableCodes.includes(base)) return base;
    return DEFAULT_LOCALE;
  }

  function buildSnapshot(configuredLanguage: string, activeLocale: string): I18nServiceSnapshot {
    const enEntry = cachedLocales.localesMap.get(DEFAULT_LOCALE);
    const activeEntry = cachedLocales.localesMap.get(activeLocale) || enEntry;
    const fallbackMessages = enEntry ? enEntry.messages : {};
    const messages = activeEntry ? activeEntry.messages : fallbackMessages;
    const userLocalesDir = getUserLocalesDirFn();

    return {
      configuredLanguage,
      activeLocale,
      messages,
      fallbackMessages,
      availableLocales: [...cachedLocales.availableLocales],
      userLocalesDir,
    };
  }

  function applyConfiguredLanguage(
    rawCode: unknown,
    { persist = false, emit = false }: { persist?: boolean; emit?: boolean } = {}
  ): I18nServiceSnapshot {
    reloadLocales();
    const configuredLanguage = validateConfiguredLanguage(rawCode);
    const availableCodes = cachedLocales.availableLocales.map((item) => item.code);
    const systemLocale = getSystemLocaleFn();
    const activeLocale = resolveEffectiveLocale(configuredLanguage, availableCodes, systemLocale);

    const snapshot = buildSnapshot(configuredLanguage, activeLocale);
    i18nInstance.setState(snapshot);

    if (persist) {
      saveConfigFn({ language: configuredLanguage });
    }

    if (emit && typeof onLanguageChanged === 'function') {
      try {
        onLanguageChanged(snapshot);
      } catch {
        // Isolate listener errors
      }
    }

    return snapshot;
  }

  function configure(options: ConfigureI18nServiceOptions = {}): void {
    if (typeof options.onLanguageChanged === 'function') {
      onLanguageChanged = options.onLanguageChanged;
    }
  }

  function init(): I18nServiceSnapshot {
    ensureUserLocalesDir();
    const cfg: Record<string, unknown> = getConfigFn() ?? {};
    return applyConfiguredLanguage(cfg.language || DEFAULT_LOCALE, { persist: false, emit: false });
  }

  function getState({ reload = false }: { reload?: boolean } = {}): I18nServiceSnapshot {
    if (reload) {
      const cfg: Record<string, unknown> = getConfigFn() ?? {};
      return applyConfiguredLanguage(cfg.language || i18nInstance.getConfiguredLanguage() || DEFAULT_LOCALE, {
        persist: false,
        emit: false,
      });
    }
    return buildSnapshot(i18nInstance.getConfiguredLanguage(), i18nInstance.getLocale());
  }

  function setLanguage(code: string): SetLanguageResult {
    const snapshot = applyConfiguredLanguage(code, { persist: true, emit: true });
    return {
      success: true,
      ...snapshot,
    };
  }

  return {
    configure,
    init,
    reloadLocales,
    getState,
    setLanguage,
  };
}
