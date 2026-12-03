import path from 'node:path';
import { getUserDataFolder } from './config.ts';
import {
  createRotatingLogger,
  type LogContext,
  type LogEntry,
  type ReadRecentLogEntriesOptions,
  type RotatingLogger,
} from './logger-core.ts';

let singletonLogger: RotatingLogger | null = null;

function getLogger(): RotatingLogger {
  if (!singletonLogger) {
    const logDir = path.join(getUserDataFolder(), 'logs');
    singletonLogger = createRotatingLogger({
      logDir,
      fileName: 'app.log',
      maxFiles: 5,
      maxFileBytes: 2 * 1024 * 1024,
    });
  }
  return singletonLogger;
}

export const appLog = {
  debug(scope: string, message: string, context?: LogContext): LogEntry | null {
    return getLogger().debug(scope, message, context);
  },
  info(scope: string, message: string, context?: LogContext): LogEntry | null {
    return getLogger().info(scope, message, context);
  },
  warn(scope: string, message: string, context?: LogContext): LogEntry | null {
    return getLogger().warn(scope, message, context);
  },
  error(scope: string, message: string, context?: LogContext): LogEntry | null {
    return getLogger().error(scope, message, context);
  },
};

export function getLogDir(): string {
  return getLogger().getLogDir();
}

export function readRecentLogEntries(options: ReadRecentLogEntriesOptions = {}): LogEntry[] {
  return getLogger().readRecentEntries(options);
}

export function flushAppLogs(): Promise<void> {
  return singletonLogger ? singletonLogger.flush() : Promise.resolve();
}

export function flushAppLogsSync(): void {
  if (singletonLogger) {
    singletonLogger.flushSync();
  }
}
