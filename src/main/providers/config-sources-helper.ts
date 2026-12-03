import type { ProviderSettings } from '../../shared/provider-lifecycle-logic.ts';
import {
  type CustomSourceEntry,
  isValidSourceName,
  isValidSourceUrl,
  normalizeCustomSourcesList,
  normalizeSourceUrl,
  PROVIDER_SOURCE_TEMPLATES,
  type ProviderSourceTemplateMap,
} from '../../shared/provider-sources-parser.ts';
import { getConfig, type ResolvedAppConfig, saveConfig } from '../config.ts';
import type { ProviderActionResult, ProviderSourceSpec, ProviderSourcesResponse } from './registry.ts';

interface SourceTemplateItem {
  name: string;
  url: string;
  description?: string;
}

interface ConfigSourceManagerOptions {
  providerId: string;
  defaultSource: { name: string; url: string; description?: string };
  templates?: ReadonlyArray<SourceTemplateItem> | null;
  hint?: string;
}

interface ConfigSourceManager {
  listSources: () => Promise<ProviderSourcesResponse>;
  addSource: (sourceSpec?: ProviderSourceSpec) => Promise<ProviderActionResult>;
  removeSource: (name: string) => Promise<ProviderActionResult>;
}

function getTemplatesForProvider(providerId: string): ReadonlyArray<SourceTemplateItem> {
  const templatesMap = PROVIDER_SOURCE_TEMPLATES as ProviderSourceTemplateMap;
  if (Object.hasOwn(templatesMap, providerId)) {
    return templatesMap[providerId as keyof ProviderSourceTemplateMap] || [];
  }
  return [];
}

/**
 * Liefert alle konfigurierten Custom-Registry-Quellen fuer einen Provider (`providerSettings.<id>.customSources`).
 */
function getRawCustomSources(cfg: ResolvedAppConfig, providerId: string): unknown {
  const entry = cfg.providerSettings?.[providerId];
  return entry && typeof entry === 'object' && 'customSources' in entry ? entry.customSources : undefined;
}

function getConfiguredCustomSources(providerId: string): CustomSourceEntry[] {
  const cleanId = String(providerId || '')
    .trim()
    .toLowerCase();
  if (!cleanId) return [];
  const cfg = getConfig();
  return normalizeCustomSourcesList(getRawCustomSources(cfg, cleanId));
}

/**
 * Liefert die primaere benutzerdefinierte Registry-URL (erster Eintrag in `customSources`) oder `''`.
 */
export function getPrimaryCustomRegistryUrl(providerId: string): string {
  return getConfiguredCustomSources(providerId)[0]?.url || '';
}

/**
 * Liefert zusaetzliche benutzerdefinierte Registry-URLs (ab dem zweiten Eintrag).
 */
export function getAdditionalCustomRegistryUrls(providerId: string): string[] {
  return getConfiguredCustomSources(providerId)
    .slice(1)
    .map((entry) => entry.url);
}

/**
 * Erstellt `listSources`, `addSource` und `removeSource` fuer Config-basierte Registry-Provider
 * (`npm`, `bun`, `pnpm`, `pip`, `uv`).
 */
export function createConfigSourceManager({
  providerId,
  defaultSource,
  templates = null,
  hint = '',
}: ConfigSourceManagerOptions): ConfigSourceManager {
  const cleanId = String(providerId || '')
    .trim()
    .toLowerCase();
  const resolvedTemplates: ReadonlyArray<SourceTemplateItem> = templates || getTemplatesForProvider(cleanId);

  return {
    async listSources(): Promise<ProviderSourcesResponse> {
      const customSources = getConfiguredCustomSources(cleanId);
      const hasCustom = customSources.length > 0;
      const sources: Array<Record<string, unknown>> = [
        ...customSources.map((src, idx) => ({
          name: src.name,
          url: src.url,
          builtIn: false,
          active: idx === 0,
          enabled: true,
        })),
        {
          name: defaultSource.name,
          url: defaultSource.url,
          builtIn: true,
          active: !hasCustom,
          enabled: true,
        },
      ];

      return {
        success: true,
        mode: 'config',
        requiresAdmin: false,
        sources,
        templates: resolvedTemplates.map((t) => ({ ...t })),
        hint:
          hint ||
          'Die oberste benutzerdefinierte Quelle wird bei Suche, Detail-Abruf und Installation bevorzugt verwendet.',
      };
    },

    async addSource({ name = '', url = '' }: ProviderSourceSpec = {}): Promise<ProviderActionResult> {
      const cleanName = String(name || '').trim();
      const cleanUrl = normalizeSourceUrl(url);
      if (!isValidSourceName(cleanName)) {
        return {
          success: false,
          error: 'Ungueltiger Quellenname (erlaubt: Buchstaben, Ziffern, Punkt, Unterstrich, Bindestrich).',
        };
      }
      if (!isValidSourceUrl(cleanUrl)) {
        return {
          success: false,
          error: 'Bitte eine gueltige HTTP/HTTPS-URL angeben.',
        };
      }

      const cfg = getConfig();
      const existing = normalizeCustomSourcesList(getRawCustomSources(cfg, cleanId));
      const filtered = existing.filter((s) => s.name.toLowerCase() !== cleanName.toLowerCase());
      const nextSources = [{ name: cleanName, url: cleanUrl }, ...filtered];

      const currentRaw = cfg.providerSettings?.[cleanId];
      const currentProviderEntry: Record<string, unknown> =
        currentRaw && typeof currentRaw === 'object' ? { ...(currentRaw as Record<string, unknown>) } : {};
      currentProviderEntry.customSources = nextSources;

      const nextProviderSettings: ProviderSettings = {
        ...cfg.providerSettings,
        [cleanId]: currentProviderEntry,
      };
      saveConfig({ providerSettings: nextProviderSettings });

      return { success: true, source: { name: cleanName, url: cleanUrl } };
    },

    async removeSource(name: string): Promise<ProviderActionResult> {
      const cleanName = String(name || '').trim();
      if (!cleanName) {
        return { success: false, error: 'Kein Quellenname angegeben.' };
      }

      const cfg = getConfig();
      const existing = normalizeCustomSourcesList(getRawCustomSources(cfg, cleanId));
      const nextSources = existing.filter((s) => s.name.toLowerCase() !== cleanName.toLowerCase());
      if (nextSources.length === existing.length) {
        return { success: false, error: `Quelle "${cleanName}" wurde nicht gefunden.` };
      }

      const nextProviderSettings: ProviderSettings = { ...cfg.providerSettings };
      const currentRaw = nextProviderSettings[cleanId];
      const currentEntry: Record<string, unknown> =
        currentRaw && typeof currentRaw === 'object' ? { ...(currentRaw as Record<string, unknown>) } : {};

      if (nextSources.length > 0) {
        currentEntry.customSources = nextSources;
        nextProviderSettings[cleanId] = currentEntry;
      } else {
        delete currentEntry.customSources;
        if (Object.keys(currentEntry).length > 0) {
          nextProviderSettings[cleanId] = currentEntry;
        } else {
          // Entfernen aus config, falls keine weiteren Keys gesetzt sind
          nextProviderSettings[cleanId] = { customSources: [] };
        }
      }

      saveConfig({ providerSettings: nextProviderSettings });
      return { success: true };
    },
  };
}
