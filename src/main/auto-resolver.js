import { createArchiveAutoResolver } from './auto-resolver-core.js';
import { loadCatalogWithLiveStatus, updateItemProviderBindings } from './catalog-service.js';
import { getConfig, getUserDataFolder } from './config.js';
import { createJob } from './jobs.js';
import { getCachedProviderAvailability, getEnabledProviders, getProvider } from './providers/registry.js';

const defaultResolver = createArchiveAutoResolver({
  getConfigFn: getConfig,
  getUserDataFolderFn: getUserDataFolder,
  loadCatalogFn: loadCatalogWithLiveStatus,
  updateBindingsFn: updateItemProviderBindings,
  createJobFn: createJob,
  getEnabledProvidersFn: getEnabledProviders,
  getProviderFn: getProvider,
  getCachedAvailabilityFn: getCachedProviderAvailability,
});

/**
 * Stufe B: Gedrosselter Hintergrund-Auto-Resolver fuer Archiv-Eintraege ohne manuelles Mapping.
 * @param {{ itemIds?: string[] | null, forceRefresh?: boolean, silent?: boolean, signal?: AbortSignal | null }} [options]
 */
export function resolveArchiveProviders(options = {}) {
  return defaultResolver.resolveArchiveProviders(options);
}
