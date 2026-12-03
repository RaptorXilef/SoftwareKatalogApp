import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import type {
  IpcEventChannel,
  IpcEventMap,
  IpcInvokeChannel,
  IpcInvokeMap,
  IpcResultBase,
  IpcSendChannel,
  IpcSendMap,
} from '../shared/ipc-contract.ts';

interface AdminAccessCheckResult {
  allowed: boolean;
  code?: string;
  error?: string;
}

export interface TypedIpcRegistrarOptions {
  checkAccess: (channel: IpcInvokeChannel) => AdminAccessCheckResult;
  getDefaultAuthError: () => string;
}

type TypedIpcHandler<C extends IpcInvokeChannel> = (
  event: IpcMainInvokeEvent,
  ...args: IpcInvokeMap[C]['args']
) => [IpcInvokeMap[C]['return']] extends [undefined]
  ? void | Promise<void>
  : IpcInvokeMap[C]['return'] | Promise<IpcInvokeMap[C]['return']>;

export type TypedIpcRegistrar = <C extends IpcInvokeChannel>(channel: C, handler: TypedIpcHandler<C>) => void;

type TypedIpcSendListener<C extends IpcSendChannel> = (event: IpcMainEvent, ...args: IpcSendMap[C]) => void;

export type TypedIpcListenerRegistrar = <C extends IpcSendChannel>(
  channel: C,
  listener: TypedIpcSendListener<C>
) => void;

export interface IpcEventWindowLike {
  isDestroyed: () => boolean;
  webContents: {
    send: (channel: string, ...args: unknown[]) => void;
  };
}

/**
 * Erstellt einen strikt typsicheren `handleIpc`-Registrar fuer `src/main/index.ts`,
 * der Admin-Zugriffspruefung und den zentralen `IpcInvokeMap`-Vertrag lueckenlos erzwingt.
 */
export function createTypedIpcRegistrar(
  ipcMainInstance: Pick<IpcMain, 'removeHandler' | 'handle'>,
  { checkAccess, getDefaultAuthError }: TypedIpcRegistrarOptions
): TypedIpcRegistrar {
  const register = <C extends IpcInvokeChannel>(channel: C, handler: TypedIpcHandler<C>): void => {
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
      return handler(event, ...(rawArgs as IpcInvokeMap[C]['args']));
    });
  };
  return register;
}

/**
 * Erstellt einen typsicheren `onIpc`-Registrar fuer Fire-and-Forget Renderer -> Main Events (`IpcSendMap`).
 */
export function createTypedIpcListenerRegistrar(ipcMainInstance: Pick<IpcMain, 'on'>): TypedIpcListenerRegistrar {
  const register = <C extends IpcSendChannel>(channel: C, listener: TypedIpcSendListener<C>): void => {
    ipcMainInstance.on(channel, (event, ...rawArgs) => {
      listener(event, ...(rawArgs as IpcSendMap[C]));
    });
  };
  return register;
}

/**
 * Sendet ein typsicheres Push-Event (`IpcEventMap`) an ein einzelnes nicht-zerstoertes BrowserWindow.
 */
export function sendIpcEvent<C extends IpcEventChannel>(
  win: IpcEventWindowLike | null | undefined,
  channel: C,
  payload: IpcEventMap[C]
): boolean {
  if (!win || win.isDestroyed()) return false;
  win.webContents.send(channel, payload);
  return true;
}

/**
 * Sendet ein typsicheres Push-Event (`IpcEventMap`) an alle aktiven BrowserWindows.
 */
export function broadcastIpcEvent<C extends IpcEventChannel>(
  windows: Iterable<IpcEventWindowLike>,
  channel: C,
  payload: IpcEventMap[C]
): number {
  let sentCount = 0;
  for (const win of windows) {
    if (sendIpcEvent(win, channel, payload)) {
      sentCount += 1;
    }
  }
  return sentCount;
}
