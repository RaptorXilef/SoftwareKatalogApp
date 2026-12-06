import fs from 'node:fs';
import path from 'node:path';
import {
  type ArchiveMatchEntry,
  buildStage2Entry,
  buildWingetSearchQuery,
  getUnmatchedArchiveItems,
  type InstalledWingetAppLike,
  matchArchiveWithInstalledWinget,
  type WingetSearchResultLike,
} from '../shared/archive-matcher-logic.ts';
import { getI18nLocale, t } from '../shared/i18n.ts';
import { mergeInstalledSoftware } from '../shared/installed-merger.ts';
import type { CatalogItem } from '../shared/ipc-contract.ts';
import { hasConfiguredArchive } from '../shared/multi-archive-logic.ts';
import { SCHEMA_VERSIONS, validateMetaJson } from '../shared/schema-validator.ts';
import { loadCatalogWithLiveStatus } from './catalog-service.ts';
import { getConfig, isInsideTargetDir } from './config.ts';
import { createJob } from './jobs.ts';
import { wingetProvider } from './providers/winget-provider.ts';
import { readJsonWithBackupSync, writeJsonAtomicSync } from './safe-json-store.ts';
import { scanSingleFolder } from './scanner-bridge.ts';
import { readRegistryUninstallEntries } from './windows-registry-scanner.ts';

type WingetMatcherScanStats = {
  stage1: number;
  stage2: number;
  unmatched: number;
};

export type WingetMatcherScanResult = {
  success: boolean;
  alreadyRunning?: boolean;
  canceled?: boolean;
  partial?: boolean;
  totalArchive?: number;
  alreadyLinked?: number;
  entries?: ArchiveMatchEntry[];
  stats?: WingetMatcherScanStats;
  error?: string;
};

interface WingetMatchAssignment {
  itemPath: string;
  itemName?: string;
  packageManager?: string;
  packageId: string;
}

export type ApplyWingetMatchesResult = {
  success: boolean;
  savedCount: number;
  errors: string[];
};

function getErrorMessage(err: unknown, fallback = 'Unbekannter Fehler'): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'name' in err && err.name === 'AbortError');
}

function delay(ms: number, signal: AbortSignal | null = null): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function buildInstalledWingetPool(
  wingetExports: readonly { packageId?: string | null; version?: string | null }[],
  registryEntries: NonNullable<Parameters<typeof mergeInstalledSoftware>[0]>['registryEntries'],
  catalogItems: readonly CatalogItem[]
): InstalledWingetAppLike[] {
  const merged = mergeInstalledSoftware({
    wingetExports,
    wingetUpgrades: [],
    registryEntries,
    catalogItems,
    includeSystemComponents: false,
  });

  const byId = new Map<string, InstalledWingetAppLike>();
  for (const app of merged) {
    if (app.packageManager === 'winget' && app.packageId) {
      byId.set(app.packageId.toLowerCase(), app);
    }
  }

  for (const exp of wingetExports || []) {
    const pid = String(exp?.packageId || '').trim();
    if (!pid) continue;
    const key = pid.toLowerCase();
    if (!byId.has(key)) {
      byId.set(key, {
        packageId: pid,
        name: pid,
        installedVersion: typeof exp.version === 'string' ? exp.version : '',
      });
    }
  }

  return [...byId.values()];
}

function sortChecklistEntries(entries: readonly ArchiveMatchEntry[]): ArchiveMatchEntry[] {
  const stageOrder: Record<string, number> = { installed: 0, search: 1, none: 2 };
  const locale = getI18nLocale() || 'en';
  return [...entries].sort((a, b) => {
    const diff = (stageOrder[a.stage] ?? 9) - (stageOrder[b.stage] ?? 9);
    if (diff !== 0) return diff;
    return String(a.itemName || '').localeCompare(String(b.itemName || ''), locale, { sensitivity: 'base' });
  });
}

/**
 * Startet den zweistufigen Winget-Zuordnungs-Assistenten als abbrechbaren Job:
 * Stufe 1: Sicherer Abgleich ueber `winget export` (installierte PC-Programme).
 * Stufe 2: Gedrosselte `winget search`-Abfragen fuer verbleibende Archiv-Ordner.
 */
export async function runWingetMatcherScan({
  includeStage2 = true,
}: {
  includeStage2?: boolean;
} = {}): Promise<WingetMatcherScanResult> {
  if (!hasConfiguredArchive(getConfig())) {
    return { success: false, error: t('toasts.noArchiveConfigured') };
  }
  const job = createJob({
    type: 'winget-matcher',
    title: 'Winget-IDs zuordnen',
    dedupeKey: 'winget-matcher',
    cancelable: true,
  });
  if (!job) {
    return { success: false, alreadyRunning: true, error: 'Winget-Zuordnung läuft bereits.' };
  }

  try {
    const catalog = loadCatalogWithLiveStatus();
    const unmatched = getUnmatchedArchiveItems(catalog);
    const alreadyLinked = catalog.length - unmatched.length;

    if (unmatched.length === 0) {
      job.finish('done', 'Alle Archiv-Ordner haben bereits eine Paket-ID.');
      return {
        success: true,
        totalArchive: catalog.length,
        alreadyLinked,
        entries: [],
        stats: { stage1: 0, stage2: 0, unmatched: 0 },
      };
    }

    job.update(8, 'Stufe 1: Lese installierte Winget-Pakete (winget export)...');
    const [exportRes, registryEntries] = await Promise.all([
      wingetProvider.listInstalled({ signal: job.signal }),
      readRegistryUninstallEntries(job.signal),
    ]);

    if (job.signal.aborted) {
      return {
        success: true,
        canceled: true,
        partial: true,
        totalArchive: catalog.length,
        alreadyLinked,
        entries: [],
        stats: { stage1: 0, stage2: 0, unmatched: unmatched.length },
      };
    }

    if (!exportRes.success) {
      const avail = await wingetProvider.isAvailable();
      if (!avail.available) {
        const msg = avail.error || 'Winget ist auf diesem PC nicht verfügbar.';
        job.finish('error', msg, { autoRemoveMs: 6000 });
        return { success: false, error: msg };
      }
    }

    const installedWingetApps = buildInstalledWingetPool(
      exportRes.success && Array.isArray(exportRes.packages) ? exportRes.packages : [],
      Array.isArray(registryEntries) ? registryEntries : [],
      catalog
    );
    const { matched, remaining } = matchArchiveWithInstalledWinget(unmatched, installedWingetApps);

    job.update(25, `Stufe 1: ${matched.length} sichere Treffer erkannt. Prüfe übrige Ordner...`);

    const stage2Entries: ArchiveMatchEntry[] = [];
    if (includeStage2 && remaining.length > 0 && !job.signal.aborted) {
      let processed = 0;
      const concurrency = 2;
      let cursor = 0;

      const worker = async (): Promise<void> => {
        while (cursor < remaining.length && !job.signal.aborted) {
          const idx = cursor++;
          const item = remaining[idx];
          const query = buildWingetSearchQuery(item);

          let searchResults: WingetSearchResultLike[] = [];
          if (query.length >= 2) {
            const searchRes = await wingetProvider.search(query, { limit: 10, signal: job.signal });
            if (searchRes?.success && Array.isArray(searchRes.results)) {
              searchResults = searchRes.results;
            }
          }

          if (job.signal.aborted) break;

          stage2Entries.push(buildStage2Entry(item, searchResults, { query, locale: getI18nLocale() || 'en' }));
          processed++;
          const pct = 25 + (processed / remaining.length) * 73;
          job.update(pct, `Stufe 2: Suche "${query || item.name}" (${processed}/${remaining.length})...`);

          if (cursor < remaining.length && !job.signal.aborted) {
            await delay(150, job.signal);
          }
        }
      };

      await Promise.all(Array.from({ length: Math.min(concurrency, remaining.length) }, () => worker()));
    } else if (!includeStage2) {
      const locale = getI18nLocale() || 'en';
      for (const item of remaining) {
        stage2Entries.push(buildStage2Entry(item, [], { query: buildWingetSearchQuery(item), locale }));
      }
    }

    const entries = sortChecklistEntries([...matched, ...stage2Entries]);
    const stage2WithHits = stage2Entries.filter((e) => e.candidates.length > 0).length;
    const withoutHits = entries.filter((e) => e.candidates.length === 0).length;

    if (job.signal.aborted) {
      return {
        success: true,
        canceled: true,
        partial: true,
        totalArchive: catalog.length,
        alreadyLinked,
        entries,
        stats: {
          stage1: matched.length,
          stage2: stage2WithHits,
          unmatched: withoutHits,
        },
      };
    }

    job.finish('done', `${matched.length} sichere Treffer, ${stage2WithHits} Vorschläge gefunden.`);
    return {
      success: true,
      canceled: false,
      partial: false,
      totalArchive: catalog.length,
      alreadyLinked,
      entries,
      stats: {
        stage1: matched.length,
        stage2: stage2WithHits,
        unmatched: withoutHits,
      },
    };
  } catch (e: unknown) {
    if (isAbortError(e) || job.signal.aborted) {
      return { success: false, canceled: true };
    }
    const message = getErrorMessage(e);
    job.finish('error', message, { autoRemoveMs: 6000 });
    return { success: false, error: message };
  }
}

/**
 * Speichert bestaetigte Winget-Zuordnungen sauber in die jeweilige `_metadata/meta.json`
 * und aktualisiert `catalog.json` via Einzelordner-Rescan.
 */
function isWingetMatchAssignment(value: unknown): value is WingetMatchAssignment {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return typeof rec.itemPath === 'string' && rec.itemPath.length > 0 && String(rec.packageId || '').trim().length > 0;
}

export async function applyWingetMatches(assignments: readonly unknown[] = []): Promise<ApplyWingetMatchesResult> {
  const validItems = (Array.isArray(assignments) ? assignments : []).filter(isWingetMatchAssignment);

  if (validItems.length === 0) {
    return { success: true, savedCount: 0, errors: [] };
  }

  const job = createJob({
    type: 'winget-matcher-apply',
    title: 'Winget-IDs speichern',
    dedupeKey: 'winget-matcher-apply',
    cancelable: false,
  });

  let savedCount = 0;
  const errors: string[] = [];

  try {
    for (let i = 0; i < validItems.length; i++) {
      const entry = validItems[i];
      const resolvedPath = path.resolve(entry.itemPath);
      const cleanPm = String(entry.packageManager || 'winget')
        .trim()
        .toLowerCase();
      const cleanPid = String(entry.packageId || '').trim();

      job?.update((i / validItems.length) * 100, `Speichere ${entry.itemName || path.basename(resolvedPath)}...`);

      if (!isInsideTargetDir(resolvedPath)) {
        errors.push(`${entry.itemName || resolvedPath}: Pfad liegt außerhalb des Archivs.`);
        continue;
      }

      try {
        const metaDir = path.join(resolvedPath, '_metadata');
        const metaFile = path.join(metaDir, 'meta.json');
        if (!fs.existsSync(metaDir)) {
          fs.mkdirSync(metaDir, { recursive: true });
        }

        const readRes = readJsonWithBackupSync<Record<string, unknown>>(metaFile, {
          fallback: { schemaVersion: SCHEMA_VERSIONS.meta, name: entry.itemName || path.basename(resolvedPath) },
          validator: (parsed) => validateMetaJson(parsed, entry.itemName || path.basename(resolvedPath)),
        });
        const meta: Record<string, unknown> = {
          ...(readRes.data || { name: entry.itemName || path.basename(resolvedPath) }),
          schemaVersion: SCHEMA_VERSIONS.meta,
        };

        meta.packageManager = cleanPm;
        meta.packageId = cleanPid;
        if (cleanPm === 'winget') {
          meta.wingetId = cleanPid;
          if (!meta.webSourceType || meta.webSourceType === 'none') {
            meta.webSourceType = 'winget';
          }
        }

        writeJsonAtomicSync(metaFile, meta);
        const scanRes = await scanSingleFolder(resolvedPath);
        if (!scanRes.success) {
          errors.push(`${entry.itemName || path.basename(resolvedPath)}: ${scanRes.error || 'Rescan fehlgeschlagen'}`);
        } else {
          savedCount++;
        }
      } catch (err: unknown) {
        errors.push(`${entry.itemName || path.basename(resolvedPath)}: ${getErrorMessage(err)}`);
      }
    }

    job?.finish(
      errors.length > 0 && savedCount === 0 ? 'error' : 'done',
      `${savedCount} Winget-ID(s) gespeichert${errors.length > 0 ? ` (${errors.length} Fehler)` : ''}.`
    );
    return { success: savedCount > 0 || errors.length === 0, savedCount, errors };
  } catch (e: unknown) {
    const message = getErrorMessage(e);
    job?.finish('error', message, { autoRemoveMs: 6000 });
    return { success: false, savedCount, errors: [message] };
  }
}
