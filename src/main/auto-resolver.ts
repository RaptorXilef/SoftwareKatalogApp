import {
  createArchiveAutoResolver,
  type ResolveArchiveProvidersOptions,
  type ResolveArchiveProvidersResult,
} from './auto-resolver-core.ts';
import { loadCatalogWithLiveStatusAsync, updateItemProviderBindings } from './catalog-service.ts';
import { getConfig, getUserDataFolder } from './config.ts';
import { createJob } from './jobs.ts';
import { getCachedProviderAvailability, getEnabledProviders, getProvider } from './providers/registry.ts';

const defaultResolver = createArchiveAutoResolver({
  getConfigFn: getConfig,
  getUserDataFolderFn: getUserDataFolder,
  loadCatalogFn: loadCatalogWithLiveStatusAsync,
  updateBindingsFn: updateItemProviderBindings,
  createJobFn: createJob,
  getEnabledProvidersFn: getEnabledProviders,
  getProviderFn: getProvider,
  getCachedAvailabilityFn: getCachedProviderAvailability,
});

/**
 * Stufe B: Gedrosselter Hintergrund-Auto-Resolver fuer Archiv-Eintraege ohne manuelles Mapping.
 */
export function resolveArchiveProviders(
  options: ResolveArchiveProvidersOptions = {}
): Promise<ResolveArchiveProvidersResult> {
  return defaultResolver.resolveArchiveProviders(options);
}
