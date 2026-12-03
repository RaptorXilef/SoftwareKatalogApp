import { type CustomSourceEntry, normalizeCustomSourcesList } from './provider-sources-parser.ts';

export type MultiProviderStrategy = 'priority-first' | 'newest-version';

export type ProviderCategory = 'system' | 'runtime' | 'developer' | 'archive';

type ProviderUiGroupId = 'system' | 'developer' | 'archive';

type ProviderStatusBadgeKind = 'checking' | 'installed' | 'missing' | 'system';

export interface ProviderStatusBadge {
  kind: ProviderStatusBadgeKind;
  text: string;
  title: string;
}

export interface ProviderAvailability {
  available?: boolean;
  version?: string | null;
  binaryPath?: string | null;
  error?: string | null;
}

export interface ProviderLike {
  id?: string | null;
  category?: unknown;
  enabled?: boolean;
  isSystemComponent?: boolean;
  availability?: ProviderAvailability | null;
  capabilities?: object | null;
}

interface ProviderConfigEntry {
  customSources?: CustomSourceEntry[];
  [key: string]: unknown;
}

export interface ProviderSettings {
  vcpkgRoot: string;
  npm?: ProviderConfigEntry;
  bun?: ProviderConfigEntry;
  pnpm?: ProviderConfigEntry;
  pip?: ProviderConfigEntry;
  uv?: ProviderConfigEntry;
  [key: string]: unknown;
}

type TranslateFn = (key: string, params?: Record<string, unknown>) => string;

export interface TranslateOptions {
  t?: TranslateFn;
}

export interface ProviderUiGroup<T extends ProviderLike = ProviderLike> {
  id: ProviderUiGroupId;
  label: string;
  providers: T[];
}

export interface FilterUsableProvidersOptions {
  capability?: string | null;
  excludeIds?: readonly string[];
}

interface ProviderUiGroupDefinition {
  readonly id: ProviderUiGroupId;
  readonly label: string;
  readonly categories: readonly ProviderCategory[];
}

export const DEFAULT_ENABLED_PROVIDERS: readonly string[] = Object.freeze(['winget', 'archive']);

export const DEFAULT_PROVIDER_PRIORITY: readonly string[] = Object.freeze([
  'winget',
  'chocolatey',
  'scoop',
  'msstore',
  'archive',
  'msi',
  'npm',
  'bun',
  'nvm',
  'pnpm',
  'composer',
  'pip',
  'uv',
  'cargo',
  'vcpkg',
  'dotnet',
  'pwsh7',
  'pwsh5',
]);

const ISOLATED_PROVIDERS: ReadonlySet<string> = Object.freeze(
  new Set<string>([
    'scoop',
    'msstore',
    'npm',
    'bun',
    'nvm',
    'pnpm',
    'composer',
    'pip',
    'uv',
    'cargo',
    'vcpkg',
    'dotnet',
    'pwsh7',
    'pwsh5',
  ])
);

export const DEFAULT_MULTI_PROVIDER_STRATEGY: MultiProviderStrategy = 'priority-first';
export const DEFAULT_STRICT_ORIGIN_LOCK = true;

export const DEFAULT_PROVIDER_SETTINGS: Readonly<{ vcpkgRoot: string }> = Object.freeze({
  vcpkgRoot: '',
});

const PROVIDER_ID_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  choco: 'chocolatey',
});

const PROVIDER_UI_GROUPS: readonly ProviderUiGroupDefinition[] = Object.freeze([
  { id: 'system', label: 'System', categories: ['system'] },
  { id: 'developer', label: 'Sprachen & Entwickler', categories: ['runtime', 'developer'] },
  { id: 'archive', label: 'Archiv', categories: ['archive'] },
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && !Array.isArray(value);
}

function hasCapability(capabilities: unknown, capability: string): boolean {
  if (!isRecord(capabilities)) return false;
  return Boolean(capabilities[capability]);
}

/**
 * Normalisiert eine Provider-ID auf ihre kanonische Schreibweise (z. B. "choco" -> "chocolatey").
 */
export function normalizeProviderId(rawId: unknown): string {
  const clean = String(rawId || '')
    .trim()
    .toLowerCase();
  if (!clean) return '';
  return PROVIDER_ID_ALIASES[clean] || clean;
}

/**
 * Prueft, ob ein Provider ein isoliertes Oekosystem verwaltet (Schutz vor Cross-Manager-Updates).
 */
export function isIsolatedProvider(providerId: unknown): boolean {
  const clean = normalizeProviderId(providerId);
  return Boolean(clean && ISOLATED_PROVIDERS.has(clean));
}

/**
 * Normalisiert die Multi-Provider-Strategie auf 'priority-first' oder 'newest-version'.
 */
export function normalizeMultiProviderStrategy(raw: unknown): MultiProviderStrategy {
  const clean = String(raw || '')
    .trim()
    .toLowerCase();
  return clean === 'newest-version' ? 'newest-version' : DEFAULT_MULTI_PROVIDER_STRATEGY;
}

/**
 * Normalisiert strictOriginLock (Standard: true).
 */
export function normalizeStrictOriginLock(raw: unknown): boolean {
  return raw !== false;
}

/**
 * Normalisiert die Prioritaetsliste der Provider. Falls enabledProviders uebergeben wird,
 * bleiben nur aktivierte Provider enthalten und neu aktivierte werden am Ende in Standardreihenfolge ergaenzt.
 */
export function normalizeProviderPriority(
  rawPriority: unknown,
  enabledProviders: readonly unknown[] | null = null
): string[] {
  const enabledList = Array.isArray(enabledProviders) ? normalizeEnabledProviders(enabledProviders) : null;
  const enabledSet = enabledList ? new Set<string>(enabledList) : null;

  const seen = new Set<string>();
  const ordered: string[] = [];
  const source = Array.isArray(rawPriority) ? rawPriority : [];

  for (const entry of source) {
    const clean = normalizeProviderId(entry);
    if (!clean || seen.has(clean)) continue;
    if (enabledSet && !enabledSet.has(clean)) continue;
    seen.add(clean);
    ordered.push(clean);
  }

  const fallbackPool = enabledList || [...DEFAULT_PROVIDER_PRIORITY];
  const defaultRank = new Map<string, number>(DEFAULT_PROVIDER_PRIORITY.map((id, idx) => [id, idx]));
  const remaining = fallbackPool
    .filter((id) => !seen.has(id))
    .sort((a, b) => {
      const ra = defaultRank.get(a) ?? Number.MAX_SAFE_INTEGER;
      const rb = defaultRank.get(b) ?? Number.MAX_SAFE_INTEGER;
      return ra - rb;
    });

  for (const id of remaining) {
    seen.add(id);
    ordered.push(id);
  }

  return ordered;
}

/**
 * Normalisiert eine Provider-Kategorie auf die erlaubten Werte.
 */
export function normalizeProviderCategory(category: unknown): ProviderCategory {
  const clean = String(category || '')
    .trim()
    .toLowerCase();
  if (clean === 'runtime' || clean === 'developer' || clean === 'archive' || clean === 'system') {
    return clean;
  }
  return 'system';
}

/**
 * Normalisiert die Liste aktivierter Provider-IDs (Standard: ['winget', 'archive']).
 */
export function normalizeEnabledProviders(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [...DEFAULT_ENABLED_PROVIDERS];
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const clean = normalizeProviderId(entry);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    normalized.push(clean);
  }
  return normalized;
}

/**
 * Normalisiert provider-spezifische Einstellungen (z. B. vcpkgRoot).
 */
export function normalizeProviderSettings(raw: unknown): ProviderSettings {
  const base: Record<string, unknown> = isPlainObject(raw) ? raw : {};
  const cleaned: ProviderSettings = { ...DEFAULT_PROVIDER_SETTINGS };
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (typeof value === 'string') {
      cleaned[key] = value.trim();
    } else if (isPlainObject(value)) {
      const nextObj: Record<string, unknown> = { ...value };
      if ('customSources' in nextObj) {
        const normalizedSources = normalizeCustomSourcesList(nextObj.customSources);
        if (normalizedSources.length > 0) {
          nextObj.customSources = normalizedSources;
        } else {
          delete nextObj.customSources;
        }
      }
      if (Object.keys(nextObj).length > 0) {
        cleaned[key] = nextObj;
      }
    } else {
      cleaned[key] = value;
    }
  }
  cleaned.vcpkgRoot = typeof base.vcpkgRoot === 'string' ? base.vcpkgRoot.trim() : '';
  return cleaned;
}

/**
 * Bereinigt eine erkannte Manager-Version (z. B. entfernt fuehrendes "v").
 */
export function normalizeProviderVersion(rawVersion: unknown): string | null {
  if (rawVersion === null || rawVersion === undefined) return null;
  const trimmed = String(rawVersion).trim();
  if (!trimmed) return null;
  const withoutPrefix = trimmed.replace(/^v(?=\d)/i, '').trim();
  return withoutPrefix || null;
}

function tr(
  translateFn: TranslateFn | undefined,
  key: string,
  params: Record<string, unknown>,
  fallback: string
): string {
  if (typeof translateFn === 'function') {
    const translated = translateFn(key, params);
    if (typeof translated === 'string' && translated && translated !== key) {
      return translated;
    }
  }
  return fallback;
}

/**
 * Gruppiert registrierte Provider in die UI-Kategorien ("System", "Sprachen & Entwickler", "Archiv").
 */
export function groupProvidersByUiCategory<T extends ProviderLike = ProviderLike>(
  providers: readonly T[] | null | undefined,
  { t = undefined }: TranslateOptions = {}
): ProviderUiGroup<T>[] {
  const list = Array.isArray(providers) ? providers : [];
  return PROVIDER_UI_GROUPS.map((group) => {
    const allowedCats = new Set<ProviderCategory>(group.categories);
    const items = list.filter((provider) => allowedCats.has(normalizeProviderCategory(provider?.category)));
    return {
      id: group.id,
      label: tr(t, `providers.groups.${group.id}`, {}, group.label),
      providers: items,
    };
  }).filter((group) => group.providers.length > 0);
}

/**
 * Erzeugt den Live-Status-Badge fuer einen Paketmanager im Einstellungs-Modal.
 */
export function formatProviderStatusBadge(
  provider: ProviderLike | null | undefined,
  availability: ProviderAvailability | null = null,
  { t = undefined }: TranslateOptions = {}
): ProviderStatusBadge {
  if (!availability) {
    return {
      kind: 'checking',
      text: `⏳ ${tr(t, 'providers.status.checking', {}, 'Prüfe...')}`,
      title: tr(t, 'providers.status.checkingTitle', {}, 'Verfügbarkeit wird geprüft...'),
    };
  }

  const version = normalizeProviderVersion(availability.version);
  if (availability.available && provider?.isSystemComponent) {
    return {
      kind: 'system',
      text: version
        ? `🔒 ${tr(t, 'providers.status.systemVersion', { version }, `Systemkomponente v${version}`)}`
        : `🔒 ${tr(t, 'providers.status.system', {}, 'Systemkomponente')}`,
      title:
        availability.binaryPath || tr(t, 'providers.status.systemTitle', {}, 'Integrierte Windows-Systemkomponente'),
    };
  }

  if (availability.available) {
    return {
      kind: 'installed',
      text: version
        ? `🟢 ${tr(t, 'providers.status.installedVersion', { version }, `Installiert v${version}`)}`
        : `🟢 ${tr(t, 'providers.status.installed', {}, 'Installiert')}`,
      title: availability.binaryPath || tr(t, 'providers.status.installedTitle', {}, 'Installiert und einsatzbereit'),
    };
  }

  return {
    kind: 'missing',
    text: `⚪ ${tr(t, 'providers.status.missing', {}, 'Nicht installiert')}`,
    title: availability.error || tr(t, 'providers.status.missingTitle', {}, 'Auf diesem PC nicht installiert'),
  };
}

/**
 * Prueft, ob ein Provider in Tabs/Suchen/Buendeln als nutzbar angezeigt werden soll.
 */
export function isProviderUsableInUi(provider: ProviderLike | null | undefined): boolean {
  return Boolean(provider?.enabled) && provider?.availability?.available !== false;
}

/**
 * Filtert Provider auf aktive & installierte Manager fuer UI-Tabs und Buendel-Editor.
 */
export function filterUsableProviders<T extends ProviderLike = ProviderLike>(
  providers: readonly T[] | null | undefined,
  { capability = null, excludeIds = [] }: FilterUsableProvidersOptions = {}
): T[] {
  const list = Array.isArray(providers) ? providers : [];
  const excluded = new Set(excludeIds.map((id) => String(id).trim().toLowerCase()));
  return list.filter((provider) => {
    if (!provider?.id) return false;
    const id = String(provider.id).trim().toLowerCase();
    if (excluded.has(id)) return false;
    if (!isProviderUsableInUi(provider)) return false;
    if (capability && !hasCapability(provider.capabilities, capability)) return false;
    return true;
  });
}
