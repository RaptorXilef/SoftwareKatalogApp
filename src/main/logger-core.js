import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_MAX_FILES = 5;
const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const SENSITIVE_KEY_RE = /(?:password|passwd|secret|token|apikey|api_key|salt|hash|cookie|authorization|credential)/i;

/**
 * Anonymisiert Benutzernamen, UNC-Servernamen und sensible Tokens in Freitext-Logs.
 * @param {unknown} input
 * @returns {string}
 */
export function anonymizeDiagnosticText(input) {
  let text = String(input ?? '');
  if (!text) return '';

  // Windows-Benutzerprofilpfade (Backslash und Forward-Slash)
  text = text.replace(/([A-Za-z]:\\Users\\)[^\\/\s"']+/gi, '$1<USER>');
  text = text.replace(/([A-Za-z]:\/Users\/)[^\\/\s"']+/gi, '$1<USER>');
  // Linux/macOS Home-Pfade
  text = text.replace(/(\/(?:home|Users)\/)[^/\s"']+/g, '$1<USER>');
  // UNC-Servernamen (\\ServerName\Share -> \\<HOST>\Share)
  text = text.replace(/(\\\\)([A-Za-z0-9._-]+)(\\)/g, '$1<HOST>$3');
  // Bearer-/Basic-Auth-Header & Query-Tokens
  text = text.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1<REDACTED>');
  text = text.replace(/((?:token|api[_-]?key|password|secret|auth)=)[^&\s"']+/gi, '$1<REDACTED>');

  return text;
}

/**
 * Erzeugt eine tief anonymisierte Kopie eines Objekts fuer Diagnose-Exporte.
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {any}
 */
export function anonymizeDiagnosticObject(value, depth = 0) {
  if (depth > 8) return '[Truncated]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return anonymizeDiagnosticText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.map((item) => anonymizeDiagnosticObject(item, depth + 1));
  }
  if (typeof value === 'object') {
    /** @type {Record<string, any>} */
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = val ? '<REDACTED>' : '';
      } else {
        out[key] = anonymizeDiagnosticObject(val, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

/**
 * @param {string} filePath
 * @returns {Promise<boolean>}
 */
async function existsAsync(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Erstellt einen strukturierten, rotierenden JSONL-Logger (Ringpuffer aus maxFiles x maxFileBytes).
 * Alle Dateisystem-Writes laufen asynchron und seriell ueber eine gepufferte Queue,
 * sodass `log()` den Main-Event-Loop niemals blockiert. Fuer App-Shutdown existiert `flush()`/`flushSync()`.
 * @param {{
 *   logDir: string,
 *   fileName?: string,
 *   maxFiles?: number,
 *   maxFileBytes?: number,
 *   nowFn?: () => Date,
 * }} options
 */
export function createRotatingLogger({
  logDir,
  fileName = 'app.log',
  maxFiles = DEFAULT_MAX_FILES,
  maxFileBytes = DEFAULT_MAX_FILE_BYTES,
  nowFn = () => new Date(),
}) {
  const safeMaxFiles = Math.max(2, Math.trunc(Number(maxFiles) || DEFAULT_MAX_FILES));
  const safeMaxBytes = Math.max(1024, Math.trunc(Number(maxFileBytes) || DEFAULT_MAX_FILE_BYTES));
  const ext = path.extname(fileName) || '.log';
  const baseName = path.basename(fileName, ext);
  const currentFilePath = path.join(logDir, fileName);

  const rotatedFilePath = (index) => path.join(logDir, `${baseName}.${index}${ext}`);

  /** @type {Array<{ line: string, entry: Record<string, any> }>} */
  const pendingQueue = [];
  let dirEnsured = false;
  /** @type {Promise<void> | null} */
  let flushPromise = null;
  /** @type {ReturnType<typeof setImmediate> | null} */
  let scheduledImmediate = null;

  async function ensureDirAsync() {
    if (dirEnsured) return;
    await fsp.mkdir(logDir, { recursive: true });
    dirEnsured = true;
  }

  function ensureDirSync() {
    if (dirEnsured) return;
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
    dirEnsured = true;
  }

  async function rotateIfNeededAsync(incomingBytes) {
    try {
      if (!(await existsAsync(currentFilePath))) return;
      const stat = await fsp.stat(currentFilePath);
      if (stat.size + incomingBytes <= safeMaxBytes) return;

      const oldest = rotatedFilePath(safeMaxFiles - 1);
      if (await existsAsync(oldest)) {
        await fsp.unlink(oldest);
      }

      for (let i = safeMaxFiles - 2; i >= 1; i--) {
        const src = rotatedFilePath(i);
        const dst = rotatedFilePath(i + 1);
        if (await existsAsync(src)) {
          await fsp.rename(src, dst);
        }
      }

      await fsp.rename(currentFilePath, rotatedFilePath(1));
    } catch {
      // Log-Rotation darf die Hauptanwendung niemals zum Absturz bringen
    }
  }

  function rotateIfNeededSync(incomingBytes) {
    try {
      if (!fs.existsSync(currentFilePath)) return;
      const stat = fs.statSync(currentFilePath);
      if (stat.size + incomingBytes <= safeMaxBytes) return;

      const oldest = rotatedFilePath(safeMaxFiles - 1);
      if (fs.existsSync(oldest)) {
        fs.unlinkSync(oldest);
      }

      for (let i = safeMaxFiles - 2; i >= 1; i--) {
        const src = rotatedFilePath(i);
        const dst = rotatedFilePath(i + 1);
        if (fs.existsSync(src)) {
          fs.renameSync(src, dst);
        }
      }

      fs.renameSync(currentFilePath, rotatedFilePath(1));
    } catch {
      // Ignorieren
    }
  }

  async function drainQueueAsync() {
    try {
      await ensureDirAsync();
      while (pendingQueue.length > 0) {
        // Mehrere Zeilen buendeln, aber rechtzeitig vor Rotation splitten
        let chunk = '';
        let chunkBytes = 0;
        while (pendingQueue.length > 0) {
          const next = pendingQueue[0];
          const nextBytes = Buffer.byteLength(next.line, 'utf8');
          if (chunkBytes > 0 && chunkBytes + nextBytes > safeMaxBytes) {
            break;
          }
          pendingQueue.shift();
          chunk += next.line;
          chunkBytes += nextBytes;
          if (chunkBytes >= safeMaxBytes) break;
        }
        if (!chunk) break;
        await rotateIfNeededAsync(chunkBytes);
        await fsp.appendFile(currentFilePath, chunk, 'utf8');
      }
    } catch {
      // Logging-Fehler niemals eskalieren
    }
  }

  function triggerAsyncFlush() {
    if (flushPromise) return flushPromise;
    flushPromise = drainQueueAsync().finally(() => {
      flushPromise = null;
      if (pendingQueue.length > 0) {
        scheduleDrain();
      }
    });
    return flushPromise;
  }

  function scheduleDrain() {
    if (scheduledImmediate || flushPromise) return;
    scheduledImmediate = setImmediate(() => {
      scheduledImmediate = null;
      void triggerAsyncFlush();
    });
  }

  /**
   * Wartet asynchron, bis alle gepufferten Log-Eintraege auf die Platte geschrieben sind.
   * @returns {Promise<void>}
   */
  async function flush() {
    if (scheduledImmediate) {
      clearImmediate(scheduledImmediate);
      scheduledImmediate = null;
    }
    while (pendingQueue.length > 0 || flushPromise) {
      await (flushPromise || triggerAsyncFlush());
    }
  }

  /**
   * Synchrones Rest-Flush ausschliesslich fuer App-Shutdown (`before-quit`).
   */
  function flushSync() {
    if (scheduledImmediate) {
      clearImmediate(scheduledImmediate);
      scheduledImmediate = null;
    }
    if (pendingQueue.length === 0) return;
    try {
      ensureDirSync();
      while (pendingQueue.length > 0) {
        const next = pendingQueue.shift();
        if (!next) continue;
        const bytes = Buffer.byteLength(next.line, 'utf8');
        rotateIfNeededSync(bytes);
        fs.appendFileSync(currentFilePath, next.line, 'utf8');
      }
    } catch {
      // Ignorieren
    }
  }

  /**
   * Reiht einen Log-Eintrag nicht-blockierend ein (0 ms synchrones Disk-I/O).
   * @param {'debug' | 'info' | 'warn' | 'error'} level
   * @param {string} scope
   * @param {string} message
   * @param {{ jobId?: string | null, meta?: Record<string, any> | null }} [context]
   */
  function log(level, scope, message, context = {}) {
    try {
      const entry = {
        ts: nowFn().toISOString(),
        level: String(level || 'info'),
        scope: String(scope || 'app'),
        ...(context?.jobId ? { jobId: String(context.jobId) } : {}),
        message: String(message || ''),
        ...(context?.meta && typeof context.meta === 'object' ? { meta: context.meta } : {}),
      };
      const line = `${JSON.stringify(entry)}\n`;
      pendingQueue.push({ line, entry });
      scheduleDrain();
      return entry;
    } catch {
      return null;
    }
  }

  /**
   * Liest die juengsten Log-Eintraege ueber die rotierten Dateien plus noch gepufferte Eintraege hinweg.
   * @param {{ limit?: number, anonymize?: boolean }} [options]
   */
  function readRecentEntries({ limit = 500, anonymize = true } = {}) {
    const safeLimit = Math.max(1, Math.min(5000, Math.trunc(Number(limit) || 500)));
    const candidateFiles = [];
    for (let i = safeMaxFiles - 1; i >= 1; i--) {
      candidateFiles.push(rotatedFilePath(i));
    }
    candidateFiles.push(currentFilePath);

    /** @type {Array<Record<string, any>>} */
    const entries = [];
    for (const filePath of candidateFiles) {
      if (!fs.existsSync(filePath)) continue;
      try {
        const raw = fs.readFileSync(filePath, 'utf8');
        const lines = raw.split(/\r?\n/);
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const parsed = JSON.parse(trimmed);
            entries.push(anonymize ? anonymizeDiagnosticObject(parsed) : parsed);
          } catch {
            entries.push({
              ts: '',
              level: 'info',
              scope: 'raw',
              message: anonymize ? anonymizeDiagnosticText(trimmed) : trimmed,
            });
          }
        }
      } catch {
        // Einzelne unlesbare Log-Datei ueberspringen
      }
    }

    for (const queued of pendingQueue) {
      entries.push(anonymize ? anonymizeDiagnosticObject(queued.entry) : queued.entry);
    }

    return entries.length > safeLimit ? entries.slice(-safeLimit) : entries;
  }

  return {
    log,
    debug: (scope, message, context) => log('debug', scope, message, context),
    info: (scope, message, context) => log('info', scope, message, context),
    warn: (scope, message, context) => log('warn', scope, message, context),
    error: (scope, message, context) => log('error', scope, message, context),
    flush,
    flushSync,
    readRecentEntries,
    getLogDir: () => logDir,
    getCurrentLogPath: () => currentFilePath,
  };
}

/**
 * Erstellt das vollstaendig anonymisierte Diagnose-Paket fuer Support & Fehlersuche.
 * @param {{
 *   appVersion?: string,
 *   electronVersion?: string,
 *   nodeVersion?: string,
 *   platform?: string,
 *   arch?: string,
 *   osRelease?: string,
 *   config?: Record<string, any>,
 *   providers?: Array<Record<string, any>>,
 *   circuitStates?: Record<string, any>,
 *   recentJobs?: Array<Record<string, any>>,
 *   logEntries?: Array<Record<string, any>>,
 *   memoryTelemetry?: Record<string, any> | null,
 * }} params
 */
export function buildDiagnosticBundlePayload({
  appVersion = '',
  electronVersion = '',
  nodeVersion = '',
  platform = '',
  arch = '',
  osRelease = '',
  config = {},
  providers = [],
  circuitStates = {},
  recentJobs = [],
  logEntries = [],
  memoryTelemetry = null,
} = {}) {
  const safeConfig = anonymizeDiagnosticObject({
    schemaVersion: config?.schemaVersion ?? 1,
    language: config?.language || 'de',
    theme: config?.theme || 'dark',
    catalogViewMode: config?.catalogViewMode || 'cards',
    archiveRootsCount: Array.isArray(config?.archivePaths) ? config.archivePaths.length : 0,
    archiveSaveMode: config?.archiveSaveMode || 'ask',
    enabledProviders: Array.isArray(config?.enabledProviders) ? config.enabledProviders : [],
    providerPriority: Array.isArray(config?.providerPriority) ? config.providerPriority : [],
    multiProviderStrategy: config?.multiProviderStrategy || 'priority-first',
    strictOriginLock: config?.strictOriginLock !== false,
    versionCompareDepth: config?.versionCompareDepth ?? 3,
    backgroundCheckEnabled: Boolean(config?.backgroundCheckEnabled),
    backgroundCheckIntervalMinutes: config?.backgroundCheckIntervalMinutes ?? 0,
    autoUpdateEnabled: Boolean(config?.autoUpdateEnabled),
    silentInstall: Boolean(config?.silentInstall),
  });

  const safeProviders = (Array.isArray(providers) ? providers : []).map((p) => ({
    id: String(p?.id || ''),
    name: String(p?.name || ''),
    enabled: Boolean(p?.enabled),
    available: p?.availability?.available ?? null,
    version: p?.availability?.version || null,
    error: p?.availability?.error ? anonymizeDiagnosticText(p.availability.error) : null,
  }));

  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    environment: {
      appVersion: String(appVersion || ''),
      electronVersion: String(electronVersion || ''),
      nodeVersion: String(nodeVersion || ''),
      platform: String(platform || ''),
      arch: String(arch || ''),
      osRelease: String(osRelease || ''),
    },
    ...(memoryTelemetry ? { memory: anonymizeDiagnosticObject(memoryTelemetry) } : {}),
    config: safeConfig,
    providers: safeProviders,
    circuitBreakers: anonymizeDiagnosticObject(circuitStates || {}),
    activeJobs: anonymizeDiagnosticObject(Array.isArray(recentJobs) ? recentJobs : []),
    logs: anonymizeDiagnosticObject(Array.isArray(logEntries) ? logEntries : []),
  };
}
