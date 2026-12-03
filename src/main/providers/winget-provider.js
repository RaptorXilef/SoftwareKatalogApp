import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { classifyInstallerExitCode } from '../../shared/installer-logic.ts';
import { createProviderCache } from '../../shared/provider-cache.ts';
import { normalizeProviderVersion } from '../../shared/provider-lifecycle-logic.ts';
import {
  isValidSourceName,
  isValidSourceUrl,
  isValidWingetSourceType,
  PROVIDER_SOURCE_TEMPLATES,
  parseWingetSourceListOutput,
} from '../../shared/provider-sources-parser.ts';
import {
  mergeWingetExportWithList,
  mergeWingetShowResults,
  parseWingetExportJson,
  parseWingetListOutput,
  parseWingetSearchOutput,
  parseWingetShowOutput,
  parseWingetUpgradeOutput,
  parseWingetVersionsOutput,
} from '../../shared/winget-parser.ts';
import { isAdminSessionActive } from '../elevated-helper.ts';
import { createJob } from '../jobs.ts';
import { findBinaryPath, runCli, runElevatedPowerShell } from './cli-runner.js';

const DEFAULT_TIMEOUT_MS = 45000;
const INSTALL_TIMEOUT_MS = 30 * 60 * 1000;
const VERSIONS_CACHE_TTL_MS = 15 * 60 * 1000;

let cacheInstance = null;

export function getWingetCache() {
  if (!cacheInstance) {
    cacheInstance = createProviderCache({
      filePath: path.join(app.getPath('userData'), 'provider-cache.json'),
    });
  }
  return cacheInstance;
}

function escapeSingleQuotedPs(value) {
  return String(value || '').replace(/'/g, "''");
}

function runWinget(args, { signal = null, timeoutMs = DEFAULT_TIMEOUT_MS, preferElevated = false } = {}) {
  return runCli('winget', args, { signal, timeoutMs, windowsHide: true, preferElevated });
}

async function runWingetWithUacFallback(args, { signal = null } = {}) {
  if (isAdminSessionActive()) {
    const elevRes = await runWinget(args, { signal, timeoutMs: 2 * 60 * 1000, preferElevated: true });
    if (signal?.aborted || elevRes.aborted) {
      return { success: false, canceled: true };
    }
    if (elevRes.notFound) {
      return { success: false, error: elevRes.stderr || 'Winget ist auf diesem PC nicht verfuegbar.' };
    }
    if (elevRes.code === 0) {
      return { success: true };
    }
    const elevErr = (elevRes.stderr || elevRes.stdout || elevRes.error || `Winget-Fehlercode ${elevRes.code}`).trim();
    return { success: false, error: elevErr };
  }

  const res = await runWinget(args, { signal, timeoutMs: 60000 });
  if (signal?.aborted || res.aborted) {
    return { success: false, canceled: true };
  }
  if (res.notFound) {
    return { success: false, error: res.stderr || 'Winget ist auf diesem PC nicht verfuegbar.' };
  }
  if (res.code === 0) {
    return { success: true };
  }

  const psArgs = args.map((arg) => `'${escapeSingleQuotedPs(arg)}'`).join(' ');
  const uacRes = await runElevatedPowerShell(`& 'winget' ${psArgs}`, {
    signal,
    timeoutMs: 2 * 60 * 1000,
  });
  if (uacRes.canceled || uacRes.aborted) {
    return { success: false, canceled: true };
  }
  if (uacRes.code === 0) {
    return { success: true };
  }
  const errMsg = (
    uacRes.error ||
    uacRes.stderr ||
    uacRes.stdout ||
    res.stderr ||
    res.stdout ||
    `Winget-Fehlercode ${uacRes.code}`
  ).trim();
  return { success: false, error: errMsg };
}

async function fetchShowFresh(packageId, { preferGerman = true, version = '', signal = null } = {}) {
  const cleanId = String(packageId || '').trim();
  if (!cleanId) {
    throw new Error('Keine Winget-Paket-ID angegeben.');
  }
  const cleanVersion = String(version || '').trim();

  const baseArgs = ['show', '--id', cleanId, '--exact'];
  if (cleanVersion) {
    baseArgs.push('--version', cleanVersion);
  }
  baseArgs.push('--source', 'winget', '--accept-source-agreements');
  let deParsed = null;

  if (preferGerman) {
    const deRes = await runWinget([...baseArgs, '--locale', 'de-DE'], { signal });
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (deRes.code === 0 && deRes.stdout) {
      deParsed = parseWingetShowOutput(deRes.stdout, cleanId);
      if (deParsed.version && deParsed.downloadUrl && deParsed.installerType) {
        return { ...deParsed, locale: 'de-DE' };
      }
    }
  }

  const fallbackRes = await runWinget(baseArgs, { signal });
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  let defaultParsed = null;
  if (fallbackRes.code === 0 && fallbackRes.stdout) {
    defaultParsed = parseWingetShowOutput(fallbackRes.stdout, cleanId);
  }

  const combined = deParsed ? mergeWingetShowResults(deParsed, defaultParsed) : defaultParsed;
  if (!combined?.version) {
    const errDetail = fallbackRes.stderr || `Winget-Paket "${cleanId}" konnte nicht abgerufen werden.`;
    throw new Error(errDetail.trim());
  }

  return {
    ...combined,
    locale: deParsed?.version ? 'de-DE' : 'default',
  };
}

export const wingetProvider = {
  id: 'winget',
  name: 'Winget',
  category: 'system',
  description: 'Offizieller Windows-Paketmanager (Microsoft App-Installer)',
  requiresAdminForBootstrap: false,
  canInstallManager: false,
  canUninstallManager: false,
  isSystemComponent: false,
  capabilities: {
    search: true,
    listInstalled: true,
    listUpgrades: true,
    listVersions: true,
    show: true,
    install: true,
    uninstall: true,
    supportsArchiveDownload: true,
    manageSources: true,
  },

  async checkAvailability({ signal = null } = {}) {
    const binaryPath = await findBinaryPath('winget', { signal, timeoutMs: 5000 });
    const res = await runWinget(['--version'], { signal, timeoutMs: 8000 });
    if (res.notFound || res.code !== 0) {
      return {
        available: false,
        version: null,
        binaryPath: binaryPath || null,
        error: res.error || res.stderr || 'Winget ist auf diesem PC nicht verfügbar.',
      };
    }
    return {
      available: true,
      version: normalizeProviderVersion(res.stdout),
      binaryPath: binaryPath || 'winget',
      error: null,
    };
  },

  async isAvailable(opts = {}) {
    return this.checkAvailability(opts);
  },

  async installManager() {
    return { success: false, error: 'Winget wird über den Microsoft Store (App-Installer) verwaltet.' };
  },

  async uninstallManager() {
    return { success: false, error: 'Winget wird über den Microsoft Store (App-Installer) verwaltet.' };
  },

  /**
   * @param {string} query
   * @param {{ limit?: number, signal?: AbortSignal | null }} [options]
   */
  async search(query, { limit = 25, signal = null } = {}) {
    if (!query || query.trim().length < 2) {
      return { success: false, results: [], error: 'Bitte mindestens 2 Zeichen eingeben.' };
    }

    const { code, stdout, stderr } = await runWinget(
      ['search', '--query', query.trim(), '--source', 'winget', '--accept-source-agreements'],
      { signal }
    );

    if (code === -1) {
      return { success: false, results: [], error: stderr || 'Winget ist auf diesem PC nicht verfügbar.' };
    }

    const results = parseWingetSearchOutput(stdout, limit);
    return {
      success: true,
      results,
      hint: results.length === 0 ? stderr || 'Keine Winget-Treffer gefunden.' : '',
    };
  },

  /**
   * @param {{ signal?: AbortSignal | null, online?: boolean }} [options]
   */
  async listInstalled({ signal = null, online = true } = {}) {
    const tempFile = path.join(
      app.getPath('temp'),
      `sk_winget_export_${Date.now()}_${Math.random().toString(36).slice(2)}.json`
    );

    try {
      const exportArgs = ['export', '-o', tempFile, '--include-versions', '--accept-source-agreements'];
      if (online === false) {
        exportArgs.push('--disable-interactivity');
      }

      const [exportRes, listRes] = await Promise.all([
        runWinget(exportArgs, {
          signal,
          timeoutMs: 60000,
        }),
        online === false
          ? Promise.resolve({ code: 0, stdout: '', stderr: '', aborted: false })
          : runWinget(['list', '--source', 'winget', '--accept-source-agreements'], {
              signal,
              timeoutMs: 60000,
            }),
      ]);

      if (signal?.aborted || exportRes.aborted || listRes.aborted) {
        return { success: false, packages: [], canceled: true };
      }

      const listed =
        online !== false && listRes.stdout
          ? parseWingetListOutput(listRes.stdout, {
              packageManager: 'winget',
              defaultSource: 'winget',
              requireDotInId: false,
            })
          : [];

      if (!fs.existsSync(tempFile)) {
        if (listed.length > 0) {
          return { success: true, packages: listed };
        }
        return {
          success: false,
          packages: [],
          error: exportRes.stderr || listRes.stderr || `winget export fehlgeschlagen (Code ${exportRes.code}).`,
        };
      }

      const raw = await fs.promises.readFile(tempFile, 'utf-8');
      const exported = parseWingetExportJson(raw);
      const packages = mergeWingetExportWithList(exported, listed, {
        packageManager: 'winget',
        defaultSource: 'winget',
      });
      if (online === false) {
        return {
          success: true,
          packages: packages.map((pkg) => ({ ...pkg, availableVersion: '' })),
        };
      }
      return { success: true, packages };
    } catch (e) {
      return { success: false, packages: [], error: e.message };
    } finally {
      try {
        if (fs.existsSync(tempFile)) await fs.promises.unlink(tempFile);
      } catch {
        // Temp-Datei konnte nicht sofort gelöscht werden
      }
    }
  },

  async listUpgrades({ signal = null } = {}) {
    const { code, stdout, stderr } = await runWinget(['upgrade', '--accept-source-agreements'], {
      signal,
      timeoutMs: 60000,
    });

    if (signal?.aborted) return { success: false, upgrades: [], canceled: true };
    if (code === -1 && !stdout) {
      return { success: false, upgrades: [], error: stderr || 'Winget ist auf diesem PC nicht verfügbar.' };
    }

    const upgrades = parseWingetUpgradeOutput(stdout);
    return { success: true, upgrades };
  },

  async show(packageId, { preferGerman = true, version = '', forceRefresh = false, signal = null } = {}) {
    const cleanId = String(packageId || '').trim();
    if (!cleanId) {
      return {
        success: false,
        package: null,
        fromCache: false,
        isStale: false,
        updatedAt: null,
        error: 'Keine Paket-ID angegeben.',
      };
    }

    const cleanVer = String(version || '').trim();
    const cacheKey = cleanVer
      ? `winget:show:${cleanId.toLowerCase()}@${cleanVer.toLowerCase()}`
      : `winget:show:${cleanId.toLowerCase()}`;
    const cache = getWingetCache();
    const res = await cache.getOrFetch(
      cacheKey,
      () => fetchShowFresh(cleanId, { preferGerman, version: cleanVer, signal }),
      {
        forceRefresh,
      }
    );

    if (!res.data) {
      return {
        success: false,
        package: null,
        fromCache: false,
        isStale: false,
        updatedAt: null,
        error: res.error || `Winget-Paket "${cleanId}" nicht gefunden.`,
      };
    }

    return {
      success: true,
      package: res.data,
      fromCache: res.fromCache,
      isStale: res.isStale,
      updatedAt: res.updatedAt,
      error: res.error,
    };
  },

  async listVersions(packageId, { forceRefresh = false, signal = null } = {}) {
    const cleanId = String(packageId || '').trim();
    if (!cleanId) {
      return { success: false, versions: [], error: 'Keine Winget-Paket-ID angegeben.' };
    }

    const cacheKey = `winget:versions:${cleanId.toLowerCase()}`;
    const cache = getWingetCache();
    if (!forceRefresh) {
      const cached = cache.get(cacheKey);
      if (
        cached?.data &&
        Array.isArray(cached.data) &&
        Date.now() - Number(cached.updatedAt || 0) < VERSIONS_CACHE_TTL_MS
      ) {
        return { success: true, versions: cached.data, fromCache: true };
      }
    }

    const res = await runWinget(
      ['show', '--id', cleanId, '--exact', '--versions', '--source', 'winget', '--accept-source-agreements'],
      { signal, timeoutMs: DEFAULT_TIMEOUT_MS }
    );
    if (signal?.aborted || res.aborted) {
      return { success: false, versions: [], canceled: true };
    }
    if (res.notFound || (res.code !== 0 && !res.stdout)) {
      const fallback = cache.get(cacheKey);
      if (fallback?.data && Array.isArray(fallback.data)) {
        return { success: true, versions: fallback.data, fromCache: true, isStale: true };
      }
      return {
        success: false,
        versions: [],
        error: res.error || res.stderr || `Versionen fuer "${cleanId}" konnten nicht geladen werden.`,
      };
    }

    const versions = parseWingetVersionsOutput(res.stdout);
    if (versions.length > 0) {
      cache.set(cacheKey, versions);
    }
    return { success: true, versions, fromCache: false };
  },

  async install(
    packageId,
    { silent = false, version = '', upgrade = false, scope = '', itemName = '', signal = null, useJob = true } = {}
  ) {
    const cleanId = String(packageId || '').trim();
    if (!cleanId) return { success: false, error: 'Keine Winget-Paket-ID angegeben.' };
    const cleanVer = String(version || '').trim();
    const actionCmd = upgrade ? 'upgrade' : 'install';

    const args = [
      actionCmd,
      '--id',
      cleanId,
      '--exact',
      '--source',
      'winget',
      '--accept-package-agreements',
      '--accept-source-agreements',
      // Silent-Install ist IMMER opt-in (Standard bleibt interaktiv)
      silent === true ? '--silent' : '--interactive',
    ];
    if (cleanVer) args.push('--version', cleanVer);
    if (scope === 'user' || scope === 'machine') args.push('--scope', scope);

    let job = null;
    if (useJob) {
      job = createJob({
        type: upgrade ? 'winget-upgrade' : 'winget-install',
        title: `Winget-${upgrade ? 'Update' : 'Installation'}: ${itemName || cleanId}`,
        dedupeKey: `winget-install:${cleanId.toLowerCase()}`,
        cancelable: true,
      });
      if (!job) return { success: false, alreadyRunning: true, error: 'Installation läuft bereits.' };
      job.update(null, silent ? 'Installiere still via Winget...' : 'Starte interaktiven Winget-Installer...');
    }

    const activeSignal = job ? job.signal : signal;
    const { code, stdout, stderr } = await runWinget(args, {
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
          : 'Erfolgreich über Winget installiert.';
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

    const errMsg = (stderr || stdout || `Winget-Fehlercode ${code}`).trim();
    job?.finish('error', errMsg.slice(0, 180), { autoRemoveMs: 6000 });
    return { success: false, exitCode: code, error: errMsg };
  },

  async upgrade(packageId, opts = {}) {
    return this.install(packageId, { ...opts, upgrade: true });
  },

  async uninstall(packageId, { silent = false, itemName = '', signal = null, useJob = true } = {}) {
    const cleanId = String(packageId || '').trim();
    if (!cleanId) return { success: false, error: 'Keine Winget-Paket-ID angegeben.' };

    const args = [
      'uninstall',
      '--id',
      cleanId,
      '--exact',
      '--accept-source-agreements',
      // Silent ist opt-in, Standard bleibt interaktiv
      silent === true ? '--silent' : '--interactive',
    ];

    let job = null;
    if (useJob) {
      job = createJob({
        type: 'winget-uninstall',
        title: `Deinstallation: ${itemName || cleanId}`,
        dedupeKey: `winget-uninstall:${cleanId.toLowerCase()}`,
        cancelable: false,
      });
      if (!job) return { success: false, alreadyRunning: true, error: 'Deinstallation läuft bereits.' };
      job.update(null, 'Deinstalliere über Winget...');
    }

    const { code, stdout, stderr } = await runWinget(args, {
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

    const errMsg = (stderr || stdout || `Winget-Fehlercode ${code}`).trim();
    job?.finish('error', errMsg.slice(0, 180), { autoRemoveMs: 6000 });
    return { success: false, exitCode: code, error: errMsg };
  },

  async listSources({ signal = null } = {}) {
    const res = await runWinget(['source', 'list'], { signal, timeoutMs: 30000 });
    if (res.aborted) return { success: false, canceled: true, sources: [] };
    if (res.notFound || (res.code !== 0 && !res.stdout)) {
      return {
        success: false,
        sources: [],
        templates: PROVIDER_SOURCE_TEMPLATES.winget,
        requiresAdmin: true,
        mode: 'cli',
        error: res.error || res.stderr || 'Winget-Quellen konnten nicht abgerufen werden.',
      };
    }

    const sources = parseWingetSourceListOutput(res.stdout).map((src) => ({
      ...src,
      builtIn: false,
    }));
    return {
      success: true,
      mode: 'cli',
      requiresAdmin: true,
      sources,
      templates: PROVIDER_SOURCE_TEMPLATES.winget,
      hint: 'Das Hinzufuegen oder Entfernen von Winget-Quellen erfordert unter Windows ggf. Administratorrechte (UAC).',
    };
  },

  async addSource({ name = '', url = '', type = '' } = {}, { signal = null } = {}) {
    const cleanName = String(name || '').trim();
    const cleanUrl = String(url || '').trim();
    const cleanType = String(type || '').trim();

    if (!isValidSourceName(cleanName)) {
      return { success: false, error: 'Ungueltiger Quellenname (erlaubt: Buchstaben, Ziffern, . _ -).' };
    }
    if (!isValidSourceUrl(cleanUrl)) {
      return { success: false, error: 'Bitte eine gueltige HTTP/HTTPS-URL angeben.' };
    }
    if (!isValidWingetSourceType(cleanType)) {
      return { success: false, error: 'Ungueltiger Winget-Quelltyp.' };
    }

    const args = ['source', 'add', '--name', cleanName, '--arg', cleanUrl, '--accept-source-agreements'];
    if (cleanType) {
      args.push('--type', cleanType);
    }
    return runWingetWithUacFallback(args, { signal });
  },

  async removeSource(name, { signal = null } = {}) {
    const cleanName = String(name || '').trim();
    if (!isValidSourceName(cleanName)) {
      return { success: false, error: 'Ungueltiger Quellenname.' };
    }
    return runWingetWithUacFallback(['source', 'remove', '--name', cleanName], { signal });
  },
};
