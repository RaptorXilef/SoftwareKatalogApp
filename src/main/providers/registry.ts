import path from 'node:path';
import { createProviderCircuitBreaker, shouldTripProviderCircuit } from '../../shared/circuit-breaker-logic.ts';
import type { InstallerWatchMeta } from '../../shared/installer-watch-logic.ts';
import type { ProviderBinding, ProviderInfo, ProviderSearchResult } from '../../shared/ipc-contract.ts';
import { resolveUpdateExecutionTarget } from '../../shared/multi-provider-logic.ts';
import {
  normalizeProviderCategory,
  normalizeProviderVersion,
  type ProviderCategory,
} from '../../shared/provider-lifecycle-logic.ts';
import { extractVersion } from '../../shared/version.ts';
import { evaluatePackageAccess } from '../auth-service.ts';
import { loadCatalogWithLiveStatus } from '../catalog-service.ts';
import { getConfig, persistVerifiedUpdateVersionAsync, saveConfig } from '../config.ts';
import { appLog } from '../logger.ts';
import { archiveProvider } from './archive-provider.ts';
import { bunProvider } from './bun-provider.ts';
import { cargoProvider } from './cargo-provider.ts';
import { chocoProvider } from './choco-provider.ts';
import { composerProvider } from './composer-provider.ts';
import { dotnetToolProvider } from './dotnet-tool-provider.ts';
import { msiProvider } from './msi-provider.ts';
import { msstoreProvider } from './msstore-provider.ts';
import { npmProvider } from './npm-provider.ts';
import { nvmProvider } from './nvm-provider.ts';
import { pipProvider } from './pip-provider.ts';
import { pnpmProvider } from './pnpm-provider.ts';
import { pwsh5Provider } from './pwsh5-provider.ts';
import { pwsh7Provider } from './pwsh7-provider.ts';
import { scoopProvider } from './scoop-provider.ts';
import { uvProvider } from './uv-provider.ts';
import { vcpkgProvider } from './vcpkg-provider.ts';
import { getWingetCache, wingetProvider } from './winget-provider.ts';

type ProviderCapabilityKey =
  | 'search'
  | 'listInstalled'
  | 'listUpgrades'
  | 'listVersions'
  | 'show'
  | 'install'
  | 'uninstall'
  | 'supportsArchiveDownload'
  | 'manageSources';

type ProviderCapabilities = Record<ProviderCapabilityKey, boolean>;

export type ProviderAvailability = {
  available: boolean;
  version: string | null;
  binaryPath: string | null;
  error: string | null;
  checkedAt?: number;
};

export interface ProviderActionResult {
  success: boolean;
  error?: string;
  canceled?: boolean;
  aborted?: boolean;
  circuitOpen?: boolean;
  retryAfterMs?: number;
  originLockBlocked?: boolean;
  policyBlocked?: boolean;
  adwareConflict?: boolean;
  code?: string;
  [key: string]: unknown;
}

export interface ProviderSearchItem {
  id?: string;
  packageId?: string;
  providerId?: string;
  providerName?: string;
  packageManager?: string;
  name?: string;
  version?: string;
  bucket?: string;
  icon?: string | null;
  homepage?: string;
  description?: string;
  shortDescription?: string;
  source?: string;
}

interface ProviderSearchResponse extends ProviderActionResult {
  results?: ProviderSearchItem[];
  hint?: string;
}

export interface ProviderShowPackage {
  name?: string;
  version?: string;
  description?: string;
  shortDescription?: string;
  publisher?: string;
  author?: string;
  homepage?: string;
  publisherUrl?: string;
  repositoryUrl?: string;
  releaseNotes?: string;
  releaseNotesUrl?: string;
  releaseDate?: string;
  downloadUrl?: string;
  sha256?: string;
  installerType?: string;
  locale?: string;
  tags?: string[];
  [key: string]: unknown;
}

export interface ProviderShowResponse extends ProviderActionResult {
  package?: ProviderShowPackage | null;
  fromCache?: boolean;
  isStale?: boolean;
  updatedAt?: number;
}

export interface ProviderInstalledPackage {
  packageManager?: string;
  packageId?: string;
  id?: string;
  name?: string;
  version?: string;
  rawVersion?: string;
  installedVersionIsLowerBound?: boolean;
  availableVersion?: string;
  source?: string;
  idTruncated?: boolean;
  publisher?: string;
  installLocation?: string;
}

export interface ProviderListInstalledResponse extends ProviderActionResult {
  packages?: ProviderInstalledPackage[];
}

export interface ProviderUpgradeEntry {
  packageManager?: string;
  packageId?: string;
  id?: string;
  name?: string;
  version?: string;
  installedVersion?: string;
  rawInstalledVersion?: string;
  installedVersionIsLowerBound?: boolean;
  availableVersion?: string;
  source?: string;
  idTruncated?: boolean;
}

export interface ProviderListUpgradesResponse extends ProviderActionResult {
  upgrades?: ProviderUpgradeEntry[];
}

export interface ProviderListVersionsResponse extends ProviderActionResult {
  versions?: string[];
  fromCache?: boolean;
  isStale?: boolean;
}

export interface ProviderSourceSpec {
  name?: string;
  url?: string;
  type?: string;
  [key: string]: unknown;
}

export interface ProviderSourcesResponse extends ProviderActionResult {
  sources?: Array<Record<string, unknown>>;
  mode?: string;
  requiresAdmin?: boolean;
  templates?: Array<Record<string, unknown>>;
  hint?: string;
}

export interface ProviderBootstrapOptions {
  signal?: AbortSignal | null;
  onProgress?: ((pct: number | null, detail: string) => void) | null;
  [key: string]: unknown;
}

export interface ProviderSearchOptions {
  limit?: number;
  signal?: AbortSignal | null;
  [key: string]: unknown;
}

export interface ProviderListInstalledOptions {
  signal?: AbortSignal | null;
  online?: boolean;
  includeSystemComponents?: boolean;
  [key: string]: unknown;
}

export interface ProviderListUpgradesOptions {
  signal?: AbortSignal | null;
  refreshBuckets?: boolean;
  [key: string]: unknown;
}

export interface ProviderListVersionsOptions {
  forceRefresh?: boolean;
  signal?: AbortSignal | null;
  [key: string]: unknown;
}

export interface ProviderShowOptions {
  preferGerman?: boolean;
  version?: string;
  forceRefresh?: boolean;
  signal?: AbortSignal | null;
  [key: string]: unknown;
}

export interface ProviderUninstallOptions {
  silent?: boolean;
  itemName?: string;
  signal?: AbortSignal | null;
  confirmFinishedSignal?: AbortSignal | null;
  onProgress?: ((pct: number | null, detail: string, meta?: Partial<InstallerWatchMeta>) => void) | null;
  useJob?: boolean;
  [key: string]: unknown;
}

export interface ProviderInstallOptions {
  upgrade?: boolean;
  silent?: boolean;
  allowSilent?: boolean;
  targetVersion?: string;
  previousVersion?: string;
  archiveItemId?: string | null;
  version?: string;
  filePath?: string;
  scope?: string;
  bucket?: string;
  itemName?: string;
  installMode?: string;
  pinnedProvider?: string | null;
  lockedOriginProvider?: string | null;
  installedProviderBindings?: ProviderBinding[];
  allowOriginOverride?: boolean;
  signal?: AbortSignal | null;
  confirmFinishedSignal?: AbortSignal | null;
  onProgress?: ((pct: number | null, detail: string, meta?: Partial<InstallerWatchMeta>) => void) | null;
  useJob?: boolean;
  [key: string]: unknown;
}

export interface PackageProvider {
  id: string;
  name: string;
  category?: string;
  description?: string;
  uninstallWarning?: string;
  requiresAdminForBootstrap?: boolean;
  canInstallManager?: boolean;
  canUninstallManager?: boolean;
  isSystemComponent?: boolean;
  capabilities?: Partial<Record<ProviderCapabilityKey, boolean>>;
  checkAvailability?: (opts?: {
    signal?: AbortSignal | null;
  }) => Promise<ProviderAvailability & Record<string, unknown>>;
  isAvailable?: (opts?: { signal?: AbortSignal | null }) => Promise<ProviderAvailability & Record<string, unknown>>;
  installManager?: (opts?: ProviderBootstrapOptions) => Promise<ProviderActionResult>;
  uninstallManager?: (opts?: ProviderBootstrapOptions) => Promise<ProviderActionResult>;
  search?: (query: string, opts?: ProviderSearchOptions) => Promise<ProviderSearchResponse>;
  listInstalled?: (opts?: ProviderListInstalledOptions) => Promise<ProviderListInstalledResponse>;
  listUpgrades?: (opts?: ProviderListUpgradesOptions) => Promise<ProviderListUpgradesResponse>;
  listVersions?: (packageId: string, opts?: ProviderListVersionsOptions) => Promise<ProviderListVersionsResponse>;
  show?: (packageId: string, opts?: ProviderShowOptions) => Promise<ProviderShowResponse>;
  install?: (packageId: string, opts?: ProviderInstallOptions) => Promise<ProviderActionResult>;
  upgrade?: (packageId: string, opts?: ProviderInstallOptions) => Promise<ProviderActionResult>;
  uninstall?: (packageId: string, opts?: ProviderUninstallOptions) => Promise<ProviderActionResult>;
  listSources?: (opts?: { signal?: AbortSignal | null; [key: string]: unknown }) => Promise<ProviderSourcesResponse>;
  addSource?: (
    sourceSpec?: ProviderSourceSpec,
    opts?: { signal?: AbortSignal | null; [key: string]: unknown }
  ) => Promise<ProviderActionResult>;
  removeSource?: (
    sourceName: string,
    opts?: { signal?: AbortSignal | null; [key: string]: unknown }
  ) => Promise<ProviderActionResult>;
  [key: string]: unknown;
}

export interface RegisteredProvider extends PackageProvider {
  id: string;
  name: string;
  category: ProviderCategory;
  description: string;
  uninstallWarning: string;
  requiresAdminForBootstrap: boolean;
  canInstallManager: boolean;
  canUninstallManager: boolean;
  isSystemComponent: boolean;
  capabilities: ProviderCapabilities;
  checkAvailability: (opts?: { signal?: AbortSignal | null }) => Promise<ProviderAvailability>;
  isAvailable: (opts?: { signal?: AbortSignal | null }) => Promise<ProviderAvailability>;
  installManager: (opts?: ProviderBootstrapOptions) => Promise<ProviderActionResult>;
  uninstallManager: (opts?: ProviderBootstrapOptions) => Promise<ProviderActionResult>;
}

export interface ProviderSearchBucket {
  providerId: string;
  providerName: string;
  success: boolean;
  results: ProviderSearchResult[];
  hint?: string;
  error?: string | null;
}

export interface ProviderUpgradesBucket {
  providerId: string;
  success: boolean;
  upgrades: ProviderUpgradeEntry[];
  error: string | null;
}

const CAPABILITY_KEYS: readonly ProviderCapabilityKey[] = [
  'search',
  'listInstalled',
  'listUpgrades',
  'listVersions',
  'show',
  'install',
  'uninstall',
  'supportsArchiveDownload',
  'manageSources',
];

/**
 * Strukturell vorbereitete Liste kuenftiger Paketquellen (derzeit alle geplanten Quellen implementiert).
 */
export const PLANNED_PROVIDERS: ProviderInfo[] = [];

const registry = new Map<string, RegisteredProvider>();
const availabilityCache = new Map<string, ProviderAvailability>();
const providerCircuitBreaker = createProviderCircuitBreaker({
  failureThreshold: 3,
  cooldownMs: 5 * 60 * 1000,
});
let defaultsInitialized = false;

type CircuitWrappedMethodName = 'search' | 'listInstalled' | 'listUpgrades' | 'show' | 'listVersions';

const CIRCUIT_WRAPPED_METHODS: readonly CircuitWrappedMethodName[] = [
  'search',
  'listInstalled',
  'listUpgrades',
  'show',
  'listVersions',
];

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function wrapProviderMethodWithCircuitBreaker<TArgs extends unknown[], TResult extends ProviderActionResult>(
  providerId: string,
  methodName: CircuitWrappedMethodName,
  fn: (...args: TArgs) => Promise<TResult>
): (...args: TArgs) => Promise<TResult> {
  if (providerId === 'archive' || typeof fn !== 'function') return fn;
  return async (...args: TArgs): Promise<TResult> => {
    const check = providerCircuitBreaker.canExecute(providerId);
    if (!check.allowed) {
      return {
        success: false,
        circuitOpen: true,
        retryAfterMs: check.retryAfterMs,
        error: check.reason,
        results: [],
        packages: [],
        upgrades: [],
        versions: [],
      } as unknown as TResult;
    }

    try {
      const res = await fn(...args);
      if (shouldTripProviderCircuit(res)) {
        const failRes = providerCircuitBreaker.recordFailure(providerId, res?.error || `${methodName} failed`);
        if (failRes.tripped) {
          appLog.warn('circuit-breaker', `Provider "${providerId}" isoliert (${failRes.failures} Fehler)`, {
            meta: { providerId, methodName, error: res?.error || '' },
          });
        }
      } else if (res && !res.canceled && !res.aborted) {
        providerCircuitBreaker.recordSuccess(providerId);
      }
      return res;
    } catch (err: unknown) {
      if (shouldTripProviderCircuit(err)) {
        const errMsg = getErrorMessage(err, `${methodName} threw error`);
        const failRes = providerCircuitBreaker.recordFailure(providerId, errMsg);
        if (failRes.tripped) {
          appLog.warn('circuit-breaker', `Provider "${providerId}" isoliert (${failRes.failures} Fehler)`, {
            meta: { providerId, methodName, error: errMsg },
          });
        }
      }
      throw err;
    }
  };
}

export function getProviderCircuitStates(): ReturnType<typeof providerCircuitBreaker.getAllStates> {
  return providerCircuitBreaker.getAllStates();
}

function normalizeCapabilities(raw: Partial<Record<ProviderCapabilityKey, unknown>> = {}): ProviderCapabilities {
  const normalized: ProviderCapabilities = {
    search: false,
    listInstalled: false,
    listUpgrades: false,
    listVersions: false,
    show: false,
    install: false,
    uninstall: false,
    supportsArchiveDownload: false,
    manageSources: false,
  };
  for (const key of CAPABILITY_KEYS) {
    normalized[key] = Boolean(raw[key]);
  }
  return normalized;
}

function normalizeAvailabilityResult(raw: unknown): ProviderAvailability {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { available: false, version: null, binaryPath: null, error: 'Ungültige Verfügbarkeitsantwort.' };
  }
  const rec = raw as Record<string, unknown>;
  return {
    available: Boolean(rec.available),
    version: normalizeProviderVersion(rec.version),
    binaryPath: typeof rec.binaryPath === 'string' && rec.binaryPath.trim() ? rec.binaryPath.trim() : null,
    error: typeof rec.error === 'string' && rec.error.trim() ? rec.error.trim() : null,
  };
}

type RegisterProviderInput =
  | PackageProvider
  | (Omit<Partial<PackageProvider>, 'capabilities'> & {
      capabilities?: Partial<Record<ProviderCapabilityKey, unknown>>;
    });

export function registerProvider(provider: RegisterProviderInput): RegisteredProvider {
  if (!provider?.id || !provider?.name) {
    throw new Error('Provider benötigt mindestens "id" und "name".');
  }
  const cleanId = String(provider.id).trim().toLowerCase();
  const cleanName = String(provider.name).trim();
  const rawCheckAvailability =
    typeof provider.checkAvailability === 'function'
      ? provider.checkAvailability.bind(provider)
      : typeof provider.isAvailable === 'function'
        ? provider.isAvailable.bind(provider)
        : async () => ({ available: true, version: null, binaryPath: null, error: null });

  const checkAvailabilityFn = async (opts: { signal?: AbortSignal | null } = {}): Promise<ProviderAvailability> =>
    normalizeAvailabilityResult(await rawCheckAvailability(opts));
  const installManagerFn =
    typeof provider.installManager === 'function'
      ? provider.installManager.bind(provider)
      : async (): Promise<ProviderActionResult> => ({
          success: false,
          error: `${cleanName} unterstützt keine automatische Installation.`,
        });
  const uninstallManagerFn =
    typeof provider.uninstallManager === 'function'
      ? provider.uninstallManager.bind(provider)
      : async (): Promise<ProviderActionResult> => ({
          success: false,
          error: `${cleanName} unterstützt keine automatische Deinstallation.`,
        });

  const normalized: RegisteredProvider = {
    ...provider,
    id: cleanId,
    name: cleanName,
    category: normalizeProviderCategory(provider.category),
    description: String(provider.description || '').trim(),
    uninstallWarning: String(provider.uninstallWarning || '').trim(),
    requiresAdminForBootstrap: Boolean(provider.requiresAdminForBootstrap),
    canInstallManager: Boolean(provider.canInstallManager),
    canUninstallManager: Boolean(provider.canUninstallManager),
    isSystemComponent: Boolean(provider.isSystemComponent),
    capabilities: normalizeCapabilities(provider.capabilities),
    checkAvailability: checkAvailabilityFn,
    isAvailable: checkAvailabilityFn,
    installManager: installManagerFn,
    uninstallManager: uninstallManagerFn,
  };

  for (const methodName of CIRCUIT_WRAPPED_METHODS) {
    const rawFn = normalized[methodName];
    if (typeof rawFn === 'function') {
      const boundFn = rawFn.bind(normalized) as (...args: unknown[]) => Promise<ProviderActionResult>;
      normalized[methodName] = wrapProviderMethodWithCircuitBreaker(cleanId, methodName, boundFn) as never;
    }
  }
  registry.set(cleanId, normalized);
  availabilityCache.delete(cleanId);
  return normalized;
}

export function unregisterProvider(id: string): boolean {
  const cleanId = String(id || '')
    .trim()
    .toLowerCase();
  availabilityCache.delete(cleanId);
  providerCircuitBreaker.reset(cleanId);
  return registry.delete(cleanId);
}

export function initDefaultProviders(): void {
  if (defaultsInitialized) return;
  defaultsInitialized = true;
  registerProvider(archiveProvider);
  registerProvider(wingetProvider);
  registerProvider(msstoreProvider);
  registerProvider(scoopProvider);
  registerProvider(chocoProvider);
  registerProvider(msiProvider);
  registerProvider(npmProvider);
  registerProvider(bunProvider);
  registerProvider(nvmProvider);
  registerProvider(pnpmProvider);
  registerProvider(composerProvider);
  registerProvider(pipProvider);
  registerProvider(uvProvider);
  registerProvider(cargoProvider);
  registerProvider(vcpkgProvider);
  registerProvider(dotnetToolProvider);
  registerProvider(pwsh7Provider);
  registerProvider(pwsh5Provider);
}

export function getProvider(id: string | null | undefined): RegisteredProvider | null {
  initDefaultProviders();
  if (!id) return null;
  return registry.get(String(id).trim().toLowerCase()) || null;
}

export function isProviderEnabled(id: string): boolean {
  const { enabledProviders } = getConfig();
  return enabledProviders.includes(String(id).trim().toLowerCase());
}

export function getEnabledProviders(): RegisteredProvider[] {
  initDefaultProviders();
  const { enabledProviders } = getConfig();
  const enabledSet = new Set(enabledProviders.map((p) => p.toLowerCase()));
  return [...registry.values()].filter((p) => enabledSet.has(p.id));
}

export function setProviderEnabled(
  id: string,
  enabled: boolean
): { success: true; enabledProviders: string[] } | { success: false; error: string } {
  initDefaultProviders();
  const cleanId = String(id || '')
    .trim()
    .toLowerCase();
  if (!registry.has(cleanId)) {
    return { success: false, error: `Unbekannter Provider "${id}".` };
  }

  const { enabledProviders } = getConfig();
  const next = new Set(enabledProviders.map((p) => p.toLowerCase()));
  if (enabled) next.add(cleanId);
  else next.delete(cleanId);

  const updatedList = [...next];
  saveConfig({ enabledProviders: updatedList });
  return { success: true, enabledProviders: updatedList };
}

export function listProvidersInfo(): { providers: ProviderInfo[]; planned: ProviderInfo[] } {
  initDefaultProviders();
  const { enabledProviders } = getConfig();
  const enabledSet = new Set(enabledProviders.map((p) => p.toLowerCase()));

  return {
    providers: [...registry.values()].map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category,
      description: p.description,
      uninstallWarning: p.uninstallWarning || '',
      requiresAdminForBootstrap: p.requiresAdminForBootstrap,
      canInstallManager: p.canInstallManager,
      canUninstallManager: p.canUninstallManager,
      isSystemComponent: p.isSystemComponent,
      enabled: enabledSet.has(p.id),
      availability: availabilityCache.get(p.id) || null,
      capabilities: { ...p.capabilities },
    })),
    planned: PLANNED_PROVIDERS,
  };
}

export async function checkProviderAvailability(
  providerId: string,
  { signal = null }: { signal?: AbortSignal | null } = {}
): Promise<ProviderAvailability> {
  const provider = getProvider(providerId);
  if (!provider) {
    return { available: false, version: null, binaryPath: null, error: `Unbekannter Provider "${providerId}".` };
  }
  try {
    const normalized = normalizeAvailabilityResult(await provider.checkAvailability({ signal }));
    const cached: ProviderAvailability = { ...normalized, checkedAt: Date.now() };
    availabilityCache.set(provider.id, cached);
    if (normalized.available) {
      providerCircuitBreaker.recordSuccess(provider.id);
    }
    return cached;
  } catch (err: unknown) {
    const failed: ProviderAvailability = {
      available: false,
      version: null,
      binaryPath: null,
      error: getErrorMessage(err, `Fehler beim Prüfen von ${provider.name}.`),
      checkedAt: Date.now(),
    };
    availabilityCache.set(provider.id, failed);
    return failed;
  }
}

export async function checkAllProvidersAvailability({ signal = null }: { signal?: AbortSignal | null } = {}): Promise<{
  success: true;
  results: Record<string, ProviderAvailability>;
  providers: ProviderInfo[];
}> {
  initDefaultProviders();
  const all = [...registry.values()];
  const entries = await Promise.all(
    all.map(async (provider): Promise<[string, ProviderAvailability]> => {
      const status = await checkProviderAvailability(provider.id, { signal });
      return [provider.id, status];
    })
  );
  return {
    success: true,
    results: Object.fromEntries(entries),
    providers: listProvidersInfo().providers,
  };
}

function isProviderUsableForExecution(provider: RegisteredProvider | null): provider is RegisteredProvider {
  if (!provider || !isProviderEnabled(provider.id)) return false;
  const cached = availabilityCache.get(provider.id);
  if (cached && cached.available === false) return false;
  return true;
}

export function getCachedProviderAvailability(providerId: string): ProviderAvailability | null {
  const cleanId = String(providerId || '')
    .trim()
    .toLowerCase();
  if (!cleanId) return null;
  return availabilityCache.get(cleanId) || null;
}

export async function searchAcrossProviders(
  query: string,
  {
    providerIds = null,
    limit = 25,
    signal = null,
  }: { providerIds?: readonly string[] | null; limit?: number; signal?: AbortSignal | null } = {}
): Promise<{
  success: true;
  results: ProviderSearchResult[];
  byProvider: Record<string, ProviderSearchBucket>;
}> {
  initDefaultProviders();
  const targets = providerIds
    ? providerIds
        .map((id) => getProvider(id))
        .filter((p): p is RegisteredProvider => Boolean(p?.capabilities.search) && isProviderUsableForExecution(p))
    : getEnabledProviders().filter((p) => p.capabilities.search && isProviderUsableForExecution(p));

  const settled = await Promise.allSettled(
    targets.map(async (provider): Promise<ProviderSearchBucket> => {
      const res = provider.search ? await provider.search(query, { limit, signal }) : { success: false, results: [] };
      const normalizedResults: ProviderSearchResult[] = Array.isArray(res?.results)
        ? res.results.map((item) => ({
            ...(item as Record<string, unknown>),
            icon: typeof item.icon === 'string' ? item.icon : undefined,
          }))
        : [];
      return {
        providerId: provider.id,
        providerName: provider.name,
        success: Boolean(res?.success),
        results: normalizedResults,
        hint: typeof res?.hint === 'string' ? res.hint : '',
        error: typeof res?.error === 'string' ? res.error : null,
      };
    })
  );

  const byProvider: Record<string, ProviderSearchBucket> = {};
  const combined: ProviderSearchResult[] = [];

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    const outcome = settled[i];
    if (outcome.status === 'fulfilled') {
      byProvider[target.id] = outcome.value;
      for (const item of outcome.value.results) {
        combined.push({ ...item, providerId: target.id, providerName: target.name });
      }
    } else {
      byProvider[target.id] = {
        providerId: target.id,
        providerName: target.name,
        success: false,
        results: [],
        error: getErrorMessage(outcome.reason, 'Suchfehler'),
      };
    }
  }

  return { success: true, results: combined, byProvider };
}

export async function showPackage(
  providerId: string,
  packageId: string,
  opts: Record<string, unknown> = {}
): Promise<ProviderShowResponse> {
  const provider = getProvider(providerId);
  if (!provider?.capabilities.show || typeof provider.show !== 'function') {
    return { success: false, error: `Provider "${providerId}" unterstützt kein Paket-Details-Abrufen.` };
  }
  return provider.show(packageId, opts);
}

export async function listPackageVersions(
  providerId: string,
  packageId: string,
  opts: Record<string, unknown> = {}
): Promise<ProviderListVersionsResponse> {
  const provider = getProvider(providerId);
  if (!provider?.capabilities.listVersions || typeof provider.listVersions !== 'function') {
    return {
      success: false,
      versions: [],
      error: `Provider "${providerId}" unterstützt kein Auflisten älterer Paketversionen.`,
    };
  }
  return provider.listVersions(packageId, opts);
}

export async function listUpgradesAcrossProviders({
  providerIds = null,
  signal = null,
}: {
  providerIds?: readonly string[] | null;
  signal?: AbortSignal | null;
} = {}): Promise<{
  success: true;
  upgrades: ProviderUpgradeEntry[];
  byProvider: Record<string, ProviderUpgradesBucket>;
}> {
  initDefaultProviders();
  const targets = providerIds
    ? providerIds
        .map((id) => getProvider(id))
        .filter(
          (p): p is RegisteredProvider => Boolean(p?.capabilities.listUpgrades) && isProviderUsableForExecution(p)
        )
    : getEnabledProviders().filter((p) => p.capabilities.listUpgrades && isProviderUsableForExecution(p));

  const settled = await Promise.allSettled(
    targets.map(async (provider): Promise<ProviderUpgradesBucket> => {
      const res = provider.listUpgrades ? await provider.listUpgrades({ signal }) : { success: false, upgrades: [] };
      return {
        providerId: provider.id,
        success: Boolean(res?.success),
        upgrades: Array.isArray(res?.upgrades) ? res.upgrades : [],
        error: typeof res?.error === 'string' ? res.error : null,
      };
    })
  );

  const upgrades: ProviderUpgradeEntry[] = [];
  const byProvider: Record<string, ProviderUpgradesBucket> = {};
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    const outcome = settled[i];
    if (outcome.status === 'fulfilled') {
      byProvider[target.id] = outcome.value;
      upgrades.push(...outcome.value.upgrades);
    } else {
      byProvider[target.id] = {
        providerId: target.id,
        success: false,
        upgrades: [],
        error: getErrorMessage(outcome.reason, 'Fehler bei Update-Prüfung'),
      };
    }
  }

  return { success: true, upgrades, byProvider };
}

function findArchiveMatchForPolicy(providerId: string, packageId: string, archiveItemId?: string | null) {
  const cleanPm = String(providerId || '')
    .trim()
    .toLowerCase();
  const cleanPid = String(packageId || '').trim();
  const cleanPidLower = cleanPid.toLowerCase();
  const cleanArchiveId = String(archiveItemId || '').trim();
  if (!cleanPidLower && !cleanArchiveId) return null;

  try {
    const items = loadCatalogWithLiveStatus();
    if (cleanArchiveId) {
      const byId = items.find((c) => String(c.id || '').trim() === cleanArchiveId);
      if (byId) return byId;
    }
    if (cleanPm === 'archive') {
      return items.find((c) => String(c.id || '').trim() === cleanPid) || null;
    }
    return (
      items.find((c) => {
        const cPm = String(c.packageManager || (c.wingetId ? 'winget' : ''))
          .trim()
          .toLowerCase();
        const cPid = String(c.packageId || c.wingetId || '')
          .trim()
          .toLowerCase();
        if (cPid === cleanPidLower && (!cPm || cPm === cleanPm)) return true;
        if (Array.isArray(c.providerBindings)) {
          return c.providerBindings.some(
            (b) =>
              b &&
              b.origin !== 'suggested' &&
              String(b.provider || '')
                .trim()
                .toLowerCase() === cleanPm &&
              String(b.packageId || '')
                .trim()
                .toLowerCase() === cleanPidLower
          );
        }
        return false;
      }) || null
    );
  } catch {
    return null;
  }
}

export async function installPackage(
  providerId: string,
  packageId: string,
  opts: ProviderInstallOptions = {}
): Promise<ProviderActionResult> {
  const provider = getProvider(providerId);
  if (!provider?.capabilities.install || typeof provider.install !== 'function') {
    return { success: false, error: `Provider "${providerId}" unterstützt keine Installation.` };
  }
  if (!isProviderEnabled(provider.id)) {
    return { success: false, error: `Provider "${provider.name}" ist derzeit deaktiviert.` };
  }

  const cleanPid = String(packageId || '').trim();
  const matchedArchive = findArchiveMatchForPolicy(provider.id, cleanPid, opts?.archiveItemId);
  const action = opts?.upgrade ? 'update' : 'install';

  // Harter strictOriginLock-Schutz an der Provider-Grenze gegen versehentliche Cross-Provider-Updates
  const cfg = getConfig();
  if (action === 'update' && cfg.strictOriginLock !== false && opts?.allowOriginOverride !== true) {
    const lockCheck = resolveUpdateExecutionTarget({
      entry: {
        packageManager: provider.id,
        packageId: cleanPid,
        isInstalled: true,
        pinnedProvider: opts?.pinnedProvider || matchedArchive?.pinnedProvider || null,
        lockedToOriginProvider: opts?.lockedOriginProvider || null,
        providerBindings: Array.isArray(opts?.installedProviderBindings) ? opts.installedProviderBindings : [],
      },
      catalogItem: matchedArchive,
      requestedProvider: provider.id,
      strictRequestedProvider: true,
      providerPriority: cfg.providerPriority,
      multiProviderStrategy: cfg.multiProviderStrategy,
      strictOriginLock: cfg.strictOriginLock,
      enabledProviders: cfg.enabledProviders,
      versionCompareDepth: cfg.versionCompareDepth ?? 3,
    });
    if (!lockCheck.allowed && lockCheck.originLockBlocked) {
      return {
        success: false,
        originLockBlocked: true,
        code: 'ORIGIN_LOCK_BLOCKED',
        error: lockCheck.error || undefined,
      };
    }
  }

  const policyPkg = {
    id: matchedArchive?.id || (provider.id === 'archive' ? cleanPid : `${provider.id}:${cleanPid}`),
    archiveItemId: matchedArchive?.id || (provider.id === 'archive' ? cleanPid : null),
    inArchive: Boolean(matchedArchive || provider.id === 'archive'),
    packageManager: provider.id === 'archive' ? matchedArchive?.packageManager || 'archive' : provider.id,
    providerId: provider.id,
    packageId: provider.id === 'archive' ? matchedArchive?.packageId || matchedArchive?.wingetId || '' : cleanPid,
    wingetId: provider.id === 'winget' ? cleanPid : matchedArchive?.wingetId || '',
    name: opts?.itemName || matchedArchive?.name || cleanPid,
    installMode:
      opts?.installMode ||
      (typeof matchedArchive?.installMode === 'string' ? matchedArchive.installMode : 'interactive'),
  };

  const decision = evaluatePackageAccess(policyPkg, action);
  if (!decision.allowed) {
    return {
      success: false,
      policyBlocked: true,
      adwareConflict: decision.adwareConflict,
      code: decision.adwareConflict ? 'POLICY_ADWARE_CONFLICT' : 'POLICY_BLOCKED',
      error: decision.error,
    };
  }

  const effectiveOpts = decision.silentOnly ? { ...opts, silent: true, allowSilent: true } : opts;
  const res = await provider.install(packageId, effectiveOpts);

  if (res?.success && !res.canceled && provider.id !== 'archive') {
    const archiveFileVer = matchedArchive?.lastFiles?.[0]
      ? extractVersion(path.basename(matchedArchive.lastFiles[0])) || ''
      : '';
    const effectiveTargetVersion = String(
      opts?.targetVersion || opts?.version || matchedArchive?.webVersion || archiveFileVer || ''
    ).trim();
    const reportedLocal = String(opts?.previousVersion || matchedArchive?.installedVersion || '').trim();
    const isAlreadyUpToDate = Boolean(res.alreadyUpToDate);
    if (effectiveTargetVersion && (reportedLocal || !isAlreadyUpToDate)) {
      try {
        await persistVerifiedUpdateVersionAsync({
          reportedVersion: isAlreadyUpToDate ? reportedLocal || null : null,
          targetVersion: effectiveTargetVersion,
          previousVersion: isAlreadyUpToDate ? null : reportedLocal || null,
          archiveItemId: matchedArchive?.id || opts?.archiveItemId || null,
          keyInput: {
            id: matchedArchive?.id || `${provider.id}:${cleanPid.toLowerCase()}`,
            archiveItemId: matchedArchive?.id || opts?.archiveItemId || null,
            name: opts?.itemName || matchedArchive?.name || '',
            packageManager: provider.id,
            packageId: cleanPid,
            wingetId: provider.id === 'winget' ? cleanPid : matchedArchive?.wingetId || '',
            providerBindings: matchedArchive?.providerBindings || opts?.installedProviderBindings || null,
          },
        });
      } catch {
        // Praefix-Persistenzfehler darf abgeschlossenes Provider-Update nicht stoeren
      }
    }
  }

  return res;
}

export async function uninstallPackage(
  providerId: string,
  packageId: string,
  opts: Record<string, unknown> = {}
): Promise<ProviderActionResult> {
  const provider = getProvider(providerId);
  if (!provider?.capabilities.uninstall || typeof provider.uninstall !== 'function') {
    return { success: false, error: `Provider "${providerId}" unterstützt keine Deinstallation.` };
  }
  return provider.uninstall(packageId, opts);
}

export async function listProviderSources(
  providerId: string,
  opts: Record<string, unknown> = {}
): Promise<ProviderSourcesResponse> {
  const provider = getProvider(providerId);
  if (!provider?.capabilities.manageSources || typeof provider.listSources !== 'function') {
    return { success: false, error: `Provider "${providerId}" unterstuetzt keine Quellen-Verwaltung.`, sources: [] };
  }
  return provider.listSources(opts);
}

export async function addProviderSource(
  providerId: string,
  sourceSpec: Record<string, unknown> = {},
  opts: Record<string, unknown> = {}
): Promise<ProviderActionResult> {
  const provider = getProvider(providerId);
  if (!provider?.capabilities.manageSources || typeof provider.addSource !== 'function') {
    return { success: false, error: `Provider "${providerId}" unterstuetzt keine Quellen-Verwaltung.` };
  }
  return provider.addSource(sourceSpec, opts);
}

export async function removeProviderSource(
  providerId: string,
  sourceName: string,
  opts: Record<string, unknown> = {}
): Promise<ProviderActionResult> {
  const provider = getProvider(providerId);
  if (!provider?.capabilities.manageSources || typeof provider.removeSource !== 'function') {
    return { success: false, error: `Provider "${providerId}" unterstuetzt keine Quellen-Verwaltung.` };
  }
  return provider.removeSource(sourceName, opts);
}

export function getProviderCacheStats(): {
  success: true;
  totalEntries: number;
  expiredEntries: number;
  ttlMs: number;
  filePath: string;
} {
  const stats = getWingetCache().getStats();
  return {
    success: true,
    totalEntries: stats.totalEntries,
    expiredEntries: stats.expiredEntries,
    ttlMs: stats.ttlMs,
    filePath: stats.filePath || '',
  };
}

export function clearProviderCache(): {
  success: true;
  totalEntries: number;
  expiredEntries: number;
} {
  getWingetCache().clear();
  return {
    success: true,
    totalEntries: 0,
    expiredEntries: 0,
  };
}
