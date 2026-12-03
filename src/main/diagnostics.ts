import fs from 'node:fs';
import os from 'node:os';
import { app, dialog, shell } from 'electron';
import { getConfig } from './config.ts';
import { getJobsSnapshot } from './jobs.ts';
import { appLog, flushAppLogs, getLogDir, readRecentLogEntries } from './logger.ts';
import { buildDiagnosticBundlePayload } from './logger-core.ts';
import { getProviderCircuitStates, listProvidersInfo } from './providers/registry.ts';
import { writeJsonAtomicSync } from './safe-json-store.ts';

interface ProcessMetricSummary {
  type: string;
  workingSetMb: number;
  peakWorkingSetMb: number;
  cpuPercent: number;
}

interface MemoryTelemetrySnapshot {
  mainProcess: {
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    externalMb: number;
  };
  totalWorkingSetMb: number;
  processCount: number;
  processes: ProcessMetricSummary[];
  windowHibernate?: Record<string, unknown>;
}

export type ExportDiagnosticBundleResult = {
  success: boolean;
  canceled?: boolean;
  filePath?: string;
  logCount?: number;
  error?: string;
};

export type OpenLogsFolderResult = {
  success: boolean;
  dir?: string;
  error?: string;
};

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message;
  }
  return fallback;
}

function collectMemoryTelemetry(
  windowHibernateSnapshot: Record<string, unknown> | null = null
): MemoryTelemetrySnapshot {
  const mem = process.memoryUsage();
  const toMb = (bytes: number): number => Math.round((bytes / (1024 * 1024)) * 10) / 10;
  let processMetrics: ProcessMetricSummary[] = [];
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
 */
export async function exportDiagnosticBundle({
  windowHibernateSnapshot = null,
}: {
  windowHibernateSnapshot?: Record<string, unknown> | null;
} = {}): Promise<ExportDiagnosticBundleResult> {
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
      memoryTelemetry: collectMemoryTelemetry(windowHibernateSnapshot) as unknown as Record<string, unknown>,
    });

    writeJsonAtomicSync(filePath, payload, { createBackup: false });
    appLog.info('diagnostics', 'Diagnose-Paket exportiert', {
      meta: { logCount: payload.logs.length, providerCount: payload.providers.length },
    });
    return { success: true, filePath, logCount: payload.logs.length };
  } catch (err: unknown) {
    const message = getErrorMessage(err, 'Diagnose-Paket konnte nicht exportiert werden.');
    appLog.error('diagnostics', 'Diagnose-Export fehlgeschlagen', { meta: { error: message } });
    return { success: false, error: message };
  }
}

/**
 * Oeffnet den lokalen Log-Ordner im Windows Explorer.
 */
export async function openLogsFolder(): Promise<OpenLogsFolderResult> {
  try {
    const dir = getLogDir();
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const err = await shell.openPath(dir);
    return err ? { success: false, error: err } : { success: true, dir };
  } catch (err: unknown) {
    return { success: false, error: getErrorMessage(err, 'Log-Ordner konnte nicht geoeffnet werden.') };
  }
}
