import { app } from 'electron';
import {
  type ApplyAutostartOptions,
  type ApplyAutostartResult,
  type AutostartServiceStatus,
  createAutostartService,
} from './autostart-core.ts';
import {
  isAdminSessionActive,
  isProcessElevated,
  runPowerShellElevated,
  startAdminSession,
} from './elevated-helper.ts';

const defaultAutostartService = createAutostartService({
  execPath: () => process.execPath,
  isPackaged: () => app.isPackaged,
  appPath: () => app.getAppPath(),
  getLoginItemSettingsFn: (options) => app.getLoginItemSettings(options),
  setLoginItemSettingsFn: (settings) => app.setLoginItemSettings(settings),
  isProcessElevatedFn: () => isProcessElevated(),
  isAdminSessionActiveFn: () => isAdminSessionActive(),
  startAdminSessionFn: () => startAdminSession(),
  runPowerShellElevatedFn: runPowerShellElevated,
});

export const getAutostartStatus = (): Promise<AutostartServiceStatus> => defaultAutostartService.getStatus();
export const applyAutostartSettings = (opts?: ApplyAutostartOptions): Promise<ApplyAutostartResult> =>
  defaultAutostartService.applySettings(opts);
