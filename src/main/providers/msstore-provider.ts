import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { classifyInstallerExitCode } from '../../shared/installer-logic.ts';
import {
  mergeWingetShowResults,
  parseWingetExportJson,
  parseWingetListOutput,
  parseWingetSearchOutput,
  parseWingetShowOutput,
  parseWingetUpgradeOutput,
  type WingetShowResult,
} from '../../shared/winget-parser.ts';
import { createJob, type JobHandle } from '../jobs.ts';
import { type CliResult, runCli } from './cli-runner.ts';
import type {
  PackageProvider,
  ProviderActionResult,
  ProviderAvailability,
  ProviderInstallOptions,
  ProviderListInstalledOptions,
  ProviderListInstalledResponse,
  ProviderListUpgradesOptions,
  ProviderListUpgradesResponse,
  ProviderSearchOptions,
  ProviderShowOptions,
  ProviderShowPackage,
  ProviderShowResponse,
  ProviderUninstallOptions,
} from './registry.ts';
import { getWingetCache, wingetProvider } from './winget-provider.ts';

const DEFAULT_TIMEOUT_MS = 45000;
const INSTALL_TIMEOUT_MS = 30 * 60 * 1000;

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function runWingetMsStore(
  args: readonly string[],
  {
    signal = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    preferElevated = false,
  }: { signal?: AbortSignal | null; timeoutMs?: number; preferElevated?: boolean } = {}
): Promise<CliResult> {
  return runCli('winget', args, { signal, timeoutMs, windowsHide: true, preferElevated });
}

type MsStoreShowPackage = WingetShowResult & ProviderShowPackage & { locale: string };

async function fetchMsStoreShowFresh(
  packageId: string,
  { preferGerman = true, signal = null }: { preferGerman?: boolean; signal?: AbortSignal | null } = {}
): Promise<MsStoreShowPackage> {
  const cleanId = String(packageId || '').trim();
  if (!cleanId) {
    throw new Error('Keine MS-Store-Paket-ID angegeben.');
  }

  const baseArgs = ['show', '--id', cleanId, '--exact', '--source', 'msstore', '--accept-source-agreements'];
  let deParsed: WingetShowResult | null = null;

  if (preferGerman) {
    const deRes = await runWingetMsStore([...baseArgs, '--locale', 'de-DE'], { signal });
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (deRes.code === 0 && deRes.stdout) {
      deParsed = parseWingetShowOutput(deRes.stdout, cleanId, { packageManager: 'msstore' });
      if (deParsed.version && deParsed.description) {
        return { ...deParsed, locale: 'de-DE' };
      }
    }
  }

  const fallbackRes = await runWingetMsStore(baseArgs, { signal });
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  let defaultParsed: WingetShowResult | null = null;
  if (fallbackRes.code === 0 && fallbackRes.stdout) {
    defaultParsed = parseWingetShowOutput(fallbackRes.stdout, cleanId, { packageManager: 'msstore' });
  }

  const combined = deParsed
    ? mergeWingetShowResults(deParsed, defaultParsed, { packageManager: 'msstore' })
    : defaultParsed;
  if (!combined?.name && !combined?.version) {
    const errDetail = fallbackRes.stderr || `MS-Store-Paket "${cleanId}" konnte nicht abgerufen werden.`;
    throw new Error(errDetail.trim());
  }

  return {
    ...combined,
    packageManager: 'msstore',
    locale: deParsed?.version ? 'de-DE' : 'default',
  };
}

export const msstoreProvider = {
  id: 'msstore',
  name: 'MS Store',
  category: 'system',
  description: 'Microsoft Store-Apps über die bestehende Winget-Quelle (msstore)',
  requiresAdminForBootstrap: false,
  canInstallManager: false,
  canUninstallManager: false,
  isSystemComponent: false,
  capabilities: {
    search: true,
    listInstalled: true,
    listUpgrades: true,
    show: true,
    install: true,
    uninstall: true,
    supportsArchiveDownload: false,
  },

  async checkAvailability({ signal = null }: { signal?: AbortSignal | null } = {}): Promise<ProviderAvailability> {
    return wingetProvider.checkAvailability({ signal });
  },

  async isAvailable(opts: { signal?: AbortSignal | null } = {}): Promise<ProviderAvailability> {
    return msstoreProvider.checkAvailability(opts);
  },

  async installManager(): Promise<ProviderActionResult> {
    return {
      success: false,
      error: 'MS Store nutzt die bestehende Winget-Integration und benötigt keine separate Installation.',
    };
  },

  async uninstallManager(): Promise<ProviderActionResult> {
    return {
      success: false,
      error: 'MS Store nutzt die bestehende Winget-Integration und benötigt keine separate Deinstallation.',
    };
  },

  async search(query: string, { limit = 25, signal = null }: ProviderSearchOptions = {}) {
    if (!query || query.trim().length < 2) {
      return { success: false, results: [], error: 'Bitte mindestens 2 Zeichen eingeben.' };
    }

    const { code, stdout, stderr, aborted } = await runWingetMsStore(
      ['search', '--query', query.trim(), '--source', 'msstore', '--accept-source-agreements'],
      { signal }
    );

    if (aborted) return { success: false, results: [], canceled: true };
    if (code === -1) {
      return { success: false, results: [], error: stderr || 'Winget / MS Store ist auf diesem PC nicht verfügbar.' };
    }

    const results = parseWingetSearchOutput(stdout, limit, {
      packageManager: 'msstore',
      defaultSource: 'msstore',
      requireDotInId: false,
    });
    return {
      success: true,
      results,
      hint: results.length === 0 ? stderr || 'Keine MS-Store-Treffer gefunden.' : '',
    };
  },

  async listInstalled({
    signal = null,
    online = true,
  }: ProviderListInstalledOptions = {}): Promise<ProviderListInstalledResponse> {
    let listRes: Pick<CliResult, 'code' | 'stdout' | 'stderr' | 'aborted'> = {
      code: 0,
      stdout: '',
      stderr: '',
      aborted: false,
    };
    if (online !== false) {
      listRes = await runWingetMsStore(['list', '--source', 'msstore', '--accept-source-agreements'], {
        signal,
        timeoutMs: 60000,
      });

      if (signal?.aborted || listRes.aborted) return { success: false, packages: [], canceled: true };

      if (listRes.stdout) {
        const listed = parseWingetListOutput(listRes.stdout, {
          packageManager: 'msstore',
          defaultSource: 'msstore',
          requireDotInId: false,
        });
        if (listed.length > 0) {
          return { success: true, packages: listed };
        }
      }
    }

    const tempFile = path.join(
      app.getPath('temp'),
      `sk_msstore_export_${Date.now()}_${Math.random().toString(36).slice(2)}.json`
    );

    try {
      const exportArgs = ['export', '-o', tempFile, '--include-versions', '--accept-source-agreements'];
      if (online === false) {
        exportArgs.push('--disable-interactivity');
      }
      const { code, stderr } = await runWingetMsStore(exportArgs, { signal, timeoutMs: 60000 });

      if (signal?.aborted) return { success: false, packages: [], canceled: true };
      if (!fs.existsSync(tempFile)) {
        if (listRes.code === 0) {
          return { success: true, packages: [] };
        }
        return {
          success: false,
          packages: [],
          error: listRes.stderr || stderr || `winget list/export fehlgeschlagen (Code ${code}).`,
        };
      }

      const raw = await fs.promises.readFile(tempFile, 'utf-8');
      const packages = parseWingetExportJson(raw)
        .filter((pkg) => String(pkg.source || '').toLowerCase() === 'msstore')
        .map((pkg) => ({
          ...pkg,
          packageManager: 'msstore',
          source: 'msstore',
          ...(online === false ? { availableVersion: '' } : {}),
        }));

      return { success: true, packages };
    } catch (e: unknown) {
      return { success: false, packages: [], error: getErrorMessage(e, 'winget export fehlgeschlagen.') };
    } finally {
      try {
        if (fs.existsSync(tempFile)) await fs.promises.unlink(tempFile);
      } catch {
        // Temp-Datei konnte nicht sofort geloescht werden
      }
    }
  },

  async listUpgrades({ signal = null }: ProviderListUpgradesOptions = {}): Promise<ProviderListUpgradesResponse> {
    const { code, stdout, stderr } = await runWingetMsStore(
      ['upgrade', '--source', 'msstore', '--accept-source-agreements'],
      { signal, timeoutMs: 60000 }
    );

    if (signal?.aborted) return { success: false, upgrades: [], canceled: true };
    if (code === -1 && !stdout) {
      return { success: false, upgrades: [], error: stderr || 'Winget / MS Store ist auf diesem PC nicht verfügbar.' };
    }

    const upgrades = parseWingetUpgradeOutput(stdout, {
      packageManager: 'msstore',
      defaultSource: 'msstore',
    });
    return { success: true, upgrades };
  },

  async show(
    packageId: string,
    { preferGerman = true, forceRefresh = false, signal = null }: ProviderShowOptions = {}
  ): Promise<ProviderShowResponse> {
    const cleanId = String(packageId || '').trim();
    if (!cleanId) {
      return {
        success: false,
        package: null,
        fromCache: false,
        isStale: false,
        updatedAt: undefined,
        error: 'Keine MS-Store-Paket-ID angegeben.',
      };
    }

    const cacheKey = `msstore:show:${cleanId.toLowerCase()}`;
    const cache = getWingetCache();
    const res = await cache.getOrFetch(cacheKey, () => fetchMsStoreShowFresh(cleanId, { preferGerman, signal }), {
      forceRefresh,
    });

    if (!res.data) {
      return {
        success: false,
        package: null,
        fromCache: false,
        isStale: false,
        updatedAt: undefined,
        error: res.error || `MS-Store-Paket "${cleanId}" nicht gefunden.`,
      };
    }

    return {
      success: true,
      package: res.data,
      fromCache: res.fromCache,
      isStale: res.isStale,
      updatedAt: res.updatedAt ?? undefined,
      error: res.error || undefined,
    };
  },

  async install(
    packageId: string,
    {
      silent = false,
      version = '',
      scope = '',
      itemName = '',
      signal = null,
      useJob = true,
    }: ProviderInstallOptions = {}
  ): Promise<ProviderActionResult> {
    const cleanId = String(packageId || '').trim();
    if (!cleanId) return { success: false, error: 'Keine MS-Store-Paket-ID angegeben.' };

    const args = [
      'install',
      '--id',
      cleanId,
      '--exact',
      '--source',
      'msstore',
      '--accept-package-agreements',
      '--accept-source-agreements',
      silent === true ? '--silent' : '--interactive',
    ];
    if (version) args.push('--version', String(version).trim());
    if (scope === 'user' || scope === 'machine') args.push('--scope', scope);

    let job: JobHandle | null = null;
    if (useJob) {
      job = createJob({
        type: 'msstore-install',
        title: `MS Store-Installation: ${itemName || cleanId}`,
        dedupeKey: `msstore-install:${cleanId.toLowerCase()}`,
        cancelable: true,
      });
      if (!job) return { success: false, alreadyRunning: true, error: 'Installation läuft bereits.' };
      job.update(null, silent ? 'Installiere still über MS Store...' : 'Starte MS-Store-Installation...');
    }

    const activeSignal = job ? job.signal : signal;
    const { code, stdout, stderr } = await runWingetMsStore(args, {
      signal: activeSignal,
      timeoutMs: INSTALL_TIMEOUT_MS,
      preferElevated: true,
    });

    if (activeSignal?.aborted) {
      return { success: false, canceled: true, exitCode: code };
    }

    const classified = classifyInstallerExitCode(code);
    if (classified.ok) {
      const msg = classified.alreadyUpToDate
        ? 'Bereits auf dem neuesten Stand.'
        : classified.rebootRequired
          ? `Installiert (${classified.rebootHint || 'Neustart empfohlen'}).`
          : 'Erfolgreich über MS Store installiert.';
      job?.finish('done', msg, { autoRemoveMs: 4000 });
      return {
        success: true,
        exitCode: classified.exitCode,
        rebootRequired: classified.rebootRequired,
        rebootInitiated: classified.rebootInitiated,
        alreadyUpToDate: classified.alreadyUpToDate,
      };
    }

    if (classified.canceled) {
      job?.finish('canceled', 'Installation wurde abgebrochen.', { autoRemoveMs: 3500 });
      return { success: false, canceled: true, exitCode: code };
    }

    const errMsg = (stderr || stdout || `MS-Store-/Winget-Fehlercode ${code}`).trim();
    job?.finish('error', errMsg.slice(0, 180), { autoRemoveMs: 6000 });
    return { success: false, exitCode: code, error: errMsg };
  },

  async upgrade(packageId: string, opts: ProviderInstallOptions = {}): Promise<ProviderActionResult> {
    return msstoreProvider.install(packageId, opts);
  },

  async uninstall(
    packageId: string,
    { silent = false, itemName = '', signal = null, useJob = true }: ProviderUninstallOptions = {}
  ): Promise<ProviderActionResult> {
    const cleanId = String(packageId || '').trim();
    if (!cleanId) return { success: false, error: 'Keine MS-Store-Paket-ID angegeben.' };

    const args = [
      'uninstall',
      '--id',
      cleanId,
      '--exact',
      '--source',
      'msstore',
      '--accept-source-agreements',
      silent === true ? '--silent' : '--interactive',
    ];

    let job: JobHandle | null = null;
    if (useJob) {
      job = createJob({
        type: 'msstore-uninstall',
        title: `MS Store-Deinstallation: ${itemName || cleanId}`,
        dedupeKey: `msstore-uninstall:${cleanId.toLowerCase()}`,
        cancelable: false,
      });
      if (!job) return { success: false, alreadyRunning: true, error: 'Deinstallation läuft bereits.' };
      job.update(null, 'Deinstalliere MS Store-App...');
    }

    const { code, stdout, stderr } = await runWingetMsStore(args, {
      signal,
      timeoutMs: INSTALL_TIMEOUT_MS,
      preferElevated: true,
    });

    if (code === 0 || code === 3010) {
      const rebootRequired = code === 3010;
      job?.finish('done', rebootRequired ? 'Deinstalliert (Neustart empfohlen).' : 'Erfolgreich deinstalliert.', {
        autoRemoveMs: 4000,
      });
      return { success: true, exitCode: code, rebootRequired };
    }

    if (code === 1602 || code === 1223) {
      job?.finish('canceled', 'Deinstallation abgebrochen.', { autoRemoveMs: 3500 });
      return { success: false, canceled: true, exitCode: code };
    }

    const errMsg = (stderr || stdout || `MS-Store-/Winget-Fehlercode ${code}`).trim();
    job?.finish('error', errMsg.slice(0, 180), { autoRemoveMs: 6000 });
    return { success: false, exitCode: code, error: errMsg };
  },
} satisfies PackageProvider;
