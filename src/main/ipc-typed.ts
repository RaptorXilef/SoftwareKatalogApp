import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import type { IpcInvokeMap, IpcResultBase } from '../shared/ipc-contract.ts';

interface AdminAccessCheckResult {
  allowed: boolean;
  code?: string;
  error?: string;
}

export interface TypedIpcRegistrarOptions {
  checkAccess: (channel: string) => AdminAccessCheckResult;
  getDefaultAuthError: () => string;
}

type TypedIpcHandler<C extends keyof IpcInvokeMap> = (
  event: IpcMainInvokeEvent,
  ...args: IpcInvokeMap[C]['args']
) => IpcInvokeMap[C]['return'] | Promise<IpcInvokeMap[C]['return']>;

export interface TypedIpcRegistrar {
  <C extends keyof IpcInvokeMap>(channel: C, handler: TypedIpcHandler<C>): void;
  (channel: string, handler: (event: IpcMainInvokeEvent, ...args: never[]) => unknown): void;
}

/**
 * Erstellt einen typsicheren `handleIpc`-Registrar fuer `src/main/index.js`,
 * der Admin-Zugriffspruefung und den zentralen `IpcInvokeMap`-Vertrag vereint.
 * Channels in `IpcInvokeMap` werden strikt gegen ihren Vertrag geprueft; noch nicht
 * migrierte Legacy-Channels bleiben waehrend der schrittweisen TS-Migration lauffaehig.
 */
export function createTypedIpcRegistrar(
  ipcMainInstance: Pick<IpcMain, 'removeHandler' | 'handle'>,
  { checkAccess, getDefaultAuthError }: TypedIpcRegistrarOptions
): TypedIpcRegistrar {
  const register = (channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void => {
    ipcMainInstance.removeHandler(channel);
    ipcMainInstance.handle(channel, async (event, ...rawArgs) => {
      const access = checkAccess(channel);
      if (!access.allowed) {
        const denied: IpcResultBase = {
          success: false,
          authRequired: true,
          code: access.code || 'AUTH_REQUIRED',
          error: access.error || getDefaultAuthError(),
        };
        return denied;
      }
      return handler(event, ...rawArgs);
    });
  };
  return register as TypedIpcRegistrar;
}
