import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { t } from '../shared/i18n.ts';
import { hasConfiguredArchive } from '../shared/multi-archive-logic.ts';
import { clearArchiveIconCache } from './archive-icon-cache.ts';
import { getConfig } from './config.ts';
import { createJob } from './jobs.ts';

export type ArchiveScanMode = 'smart' | 'update' | 'full';

interface OfflineArchiveRootInfo {
  index: number;
  path: string;
  label: string;
}

export type RunArchiveScanResult = {
  success: boolean;
  alreadyRunning?: boolean;
  canceled?: boolean;
  offlineRoots?: OfflineArchiveRootInfo[];
  error?: string;
};

export type ScanSingleFolderResult = {
  success: boolean;
  error?: string;
};

const lastCounts: Record<string, number> = { smart: 0, update: 0, full: 0 };

function killProcessTree(child: ChildProcess | null): void {
  if (!child) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true });
    } catch {
      // Ignorieren
    }
  }
  if (!child.killed) {
    try {
      child.kill('SIGTERM');
    } catch {
      // Ignorieren
    }
  }
}

function cleanupScanLock(dataDir: string): void {
  const lockFile = path.join(dataDir, 'scan.lock');
  try {
    if (fs.existsSync(lockFile)) fs.unlinkSync(lockFile);
  } catch (e: unknown) {
    console.warn('Konnte scan.lock nach Abbruch nicht bereinigen:', e);
  }
}

/**
 * Startet einen Archiv-Scan als abbrechbaren Job.
 * mode: 'smart' (Standard: neue Ordner + geaenderte Setup-Dateien), 'update', 'full'
 */
export async function runArchiveScan(mode: ArchiveScanMode | string = 'smart'): Promise<RunArchiveScanResult> {
  const effectiveMode: ArchiveScanMode = mode === 'full' || mode === 'update' ? mode : 'smart';
  const cfg = getConfig();
  if (!hasConfiguredArchive(cfg)) {
    return { success: false, error: t('toasts.noArchiveConfigured') };
  }
  const { absScriptPath, appFolder, dataDir } = cfg;
  const titles: Record<ArchiveScanMode, string> = {
    smart: 'Archiv prüfen',
    update: 'Metadaten aktualisieren',
    full: 'Vollständiger Archiv-Rescan',
  };

  let child: ChildProcess | null = null;
  const job = createJob({
    type: 'archive-scan',
    title: titles[effectiveMode] || 'Archiv prüfen',
    dedupeKey: 'archive-scan',
    cancelable: true,
    onCancel: () => {
      if (child && !child.killed) {
        killProcessTree(child);
      }
      cleanupScanLock(dataDir);
    },
  });

  if (!job) {
    return { success: false, alreadyRunning: true, error: 'Ein Archiv-Scan läuft bereits.' };
  }

  return new Promise((resolve) => {
    const args = [absScriptPath];
    if (effectiveMode === 'full') args.push('--full');
    if (effectiveMode === 'update') args.push('--update');

    const spawned = spawn(process.execPath, args, {
      cwd: appFolder,
      shell: false,
      windowsHide: true,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        SK_APP_DIR: appFolder,
        SK_DATA_DIR: dataDir,
      },
    });
    child = spawned;

    let fullError = '';
    let buffer = '';
    let dirCount = 0;
    const offlineRoots: OfflineArchiveRootInfo[] = [];
    const expected = lastCounts[effectiveMode] || 0;

    spawned.stdout?.on('data', (chunk: Buffer | string) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (line.startsWith('SCAN_START:')) {
          job.update(2, `Durchsuche ${line.replace('SCAN_START:', '').trim()}...`);
        } else if (line.startsWith('SCAN_ROOT:')) {
          job.update(null, `Scanne Archiv: ${line.replace('SCAN_ROOT:', '').trim()}...`);
        } else if (line.startsWith('SCAN_OFFLINE:')) {
          try {
            const info = JSON.parse(line.replace('SCAN_OFFLINE:', '').trim()) as OfflineArchiveRootInfo;
            offlineRoots.push(info);
            job.update(null, `Quelle offline (übersprungen): ${info.label || info.path}`);
          } catch {
            // Ignorieren
          }
        } else if (line.startsWith('SCAN_DIR:')) {
          dirCount++;
          const currentDir = line.replace('SCAN_DIR:', '').trim();
          const pct = expected > 0 ? Math.min(98, (dirCount / expected) * 100) : null;
          job.update(pct, currentDir);
        }
      }
    });

    spawned.stderr?.on('data', (chunk: Buffer | string) => {
      fullError += chunk.toString();
    });

    spawned.on('error', (err: Error) => {
      job.finish('error', `Startfehler: ${err.message}`, { autoRemoveMs: 5000 });
      resolve({ success: false, error: err.message });
    });

    spawned.on('exit', (code) => {
      if (job.signal.aborted) {
        cleanupScanLock(dataDir);
        resolve({ success: false, canceled: true });
        return;
      }

      if (code === 0) {
        if (dirCount > 0) lastCounts[effectiveMode] = dirCount;
        // Bei "Alle Metadaten neu einlesen" (--update) oder Voll-Rescan (--full) lokale Archiv-Icon-Thumbnails neu aufbauen
        if (effectiveMode === 'update' || effectiveMode === 'full') {
          clearArchiveIconCache();
        }
        const offlineNote =
          offlineRoots.length > 0
            ? ` · ${offlineRoots.length} offline (${offlineRoots.map((r) => r.label || r.path).join(', ')})`
            : '';
        job.finish('done', `Archiv aktualisiert (${dirCount} Ordner geprüft${offlineNote})`);
        resolve({ success: true, offlineRoots });
      } else if (fullError.includes('LOCKED')) {
        job.finish('error', 'Archiv wird gerade von einem anderen PC gescannt.', { autoRemoveMs: 5000 });
        resolve({ success: false, error: 'LOCKED' });
      } else {
        job.finish('error', `Scanner-Fehler (Code ${code})`, { autoRemoveMs: 6000 });
        resolve({ success: false, error: fullError || `Code ${code}` });
      }
    });
  });
}

/**
 * Aktualisiert blitzschnell genau einen Software-Ordner im Katalog (ohne Vollscan).
 */
export async function scanSingleFolder(absSoftwarePath: string): Promise<ScanSingleFolderResult> {
  const cfg = getConfig();
  if (!hasConfiguredArchive(cfg)) {
    return { success: false, error: t('toasts.noArchiveConfigured') };
  }
  const { absScriptPath, appFolder, dataDir } = cfg;

  return new Promise((resolve) => {
    const child = spawn(process.execPath, [absScriptPath, '--single', absSoftwarePath], {
      cwd: appFolder,
      shell: false,
      windowsHide: true,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        SK_APP_DIR: appFolder,
        SK_DATA_DIR: dataDir,
      },
    });

    let errOut = '';
    child.stderr?.on('data', (d: Buffer | string) => {
      errOut += d.toString();
    });
    child.on('error', (err: Error) => resolve({ success: false, error: err.message }));
    child.on('exit', (code) => {
      if (code === 0) resolve({ success: true });
      else resolve({ success: false, error: errOut || `Exit ${code}` });
    });
  });
}
