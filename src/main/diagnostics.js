import fs from 'node:fs';
import os from 'node:os';
import { app, dialog, shell } from 'electron';
import { getConfig } from './config.js';
import { getJobsSnapshot } from './jobs.js';
import { appLog, flushAppLogs, getLogDir, readRecentLogEntries } from './logger.js';
import { buildDiagnosticBundlePayload } from './logger-core.js';
import { getProviderCircuitStates, listProvidersInfo } from './providers/registry.js';
import { writeJsonAtomicSync } from './safe-json-store.js';

function collectMemoryTelemetry(windowHibernateSnapshot = null) {
  const mem = process.memoryUsage();
  const toMb = (bytes) => Math.round((bytes / (1024 * 1024)) * 10) / 10;
  let processMetrics = [];
  let totalWorkingSetMb = 0;

  try {
    const metrics = app.getAppMetrics();
    processMetrics = metrics.map((m) => {
      const wsMb = Math.round(((m.memory?.workingSetSize || 0) / 1024) * 10) / 10;
      totalWorkingSetMb += wsMb;
      return {
        type: m.type,
        workingSetMb: wsMb,
        peakWorkingSetMb: Math.round(((m.memory?.peakWorkingSetSize || 0) / 1024) * 10) / 10,
        cpuPercent: Math.round((m.cpu?.percentCPUUsage || 0) * 10) / 10,
      };
    });
  } catch {
    processMetrics = [];
  }

  return {
    mainProcess: {
      rssMb: toMb(mem.rss),
      heapUsedMb: toMb(mem.heapUsed),
      heapTotalMb: toMb(mem.heapTotal),
      externalMb: toMb(mem.external),
    },
    totalWorkingSetMb: Math.round(totalWorkingSetMb * 10) / 10,
    processCount: processMetrics.length,
    processes: processMetrics,
    ...(windowHibernateSnapshot ? { windowHibernate: windowHibernateSnapshot } : {}),
  };
}

/**
 * Exportiert ein anonymisiertes Diagnose-Paket (Logs, Provider-Status, Circuit-Breaker,
 * RAM-/Prozess-Telemetrie, anonymisierte Konfiguration und Umgebungsinfos) als JSON-Datei.
 * @param {{ windowHibernateSnapshot?: Record<string, any> | null }} [options]
 */
export async function exportDiagnosticBundle({ windowHibernateSnapshot = null } = {}) {
  const dateStamp = new Date().toISOString().slice(0, 10);
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: 'Diagnose-Paket exportieren',
    defaultPath: `SoftwareKatalog_Diagnose_${dateStamp}.json`,
    filters: [{ name: 'Diagnose-JSON', extensions: ['json'] }],
  });

  if (canceled || !filePath) {
    return { success: false, canceled: true };
  }

  try {
    await flushAppLogs();
    const cfg = getConfig();
    const providerInfo = listProvidersInfo();
    const payload = buildDiagnosticBundlePayload({
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron || '',
      nodeVersion: process.versions.node || '',
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      config: cfg,
      providers: providerInfo.providers || [],
      circuitStates: getProviderCircuitStates(),
      recentJobs: getJobsSnapshot(),
      logEntries: readRecentLogEntries({ limit: 800, anonymize: true }),
      memoryTelemetry: collectMemoryTelemetry(windowHibernateSnapshot),
    });

    writeJsonAtomicSync(filePath, payload, { createBackup: false });
    appLog.info('diagnostics', 'Diagnose-Paket exportiert', {
      meta: { logCount: payload.logs.length, providerCount: payload.providers.length },
    });
    return { success: true, filePath, logCount: payload.logs.length };
  } catch (err) {
    appLog.error('diagnostics', 'Diagnose-Export fehlgeschlagen', { meta: { error: err?.message || String(err) } });
    return { success: false, error: err?.message || 'Diagnose-Paket konnte nicht exportiert werden.' };
  }
}

/**
 * Oeffnet den lokalen Log-Ordner im Windows Explorer.
 */
export async function openLogsFolder() {
  try {
    const dir = getLogDir();
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const err = await shell.openPath(dir);
    return err ? { success: false, error: err } : { success: true, dir };
  } catch (err) {
    return { success: false, error: err?.message || 'Log-Ordner konnte nicht geoeffnet werden.' };
  }
}
