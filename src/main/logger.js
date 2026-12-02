import path from 'node:path';
import { getUserDataFolder } from './config.js';
import { createRotatingLogger } from './logger-core.js';

/** @type {ReturnType<typeof createRotatingLogger> | null} */
let singletonLogger = null;

function getLogger() {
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
  debug(scope, message, context) {
    return getLogger().debug(scope, message, context);
  },
  info(scope, message, context) {
    return getLogger().info(scope, message, context);
  },
  warn(scope, message, context) {
    return getLogger().warn(scope, message, context);
  },
  error(scope, message, context) {
    return getLogger().error(scope, message, context);
  },
};

export function getLogDir() {
  return getLogger().getLogDir();
}

export function readRecentLogEntries(options = {}) {
  return getLogger().readRecentEntries(options);
}

export function flushAppLogs() {
  return singletonLogger ? singletonLogger.flush() : Promise.resolve();
}

export function flushAppLogsSync() {
  if (singletonLogger) {
    singletonLogger.flushSync();
  }
}
