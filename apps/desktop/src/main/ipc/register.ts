import { CHANNELS, type Channel, type RequestOf } from '../../preload/api.js';
import { callHandler, handlers } from './handlers.js';
import type { AppRuntime } from '../app-runtime.js';

/**
 * Wires the handler map to Electron's `ipcMain`.
 *
 * `ipcMain` is injected rather than imported so this file (and everything it
 * pulls in) stays testable in plain Node.
 */
export interface IpcMainLike {
  handle: (channel: string, listener: (event: unknown, payload: unknown) => unknown) => void;
  removeHandler: (channel: string) => void;
}

/**
 * Fails fast at boot if the contract and the implementation drifted apart.
 * Cheaper to find here than when a shopkeeper clicks a dead button.
 */
export function assertAllChannelsHandled(): void {
  const missing = CHANNELS.filter((c) => typeof handlers[c] !== 'function');
  if (missing.length > 0) {
    throw new Error(`IPC channels declared but not handled: ${missing.join(', ')}`);
  }
  const extra = (Object.keys(handlers) as Channel[]).filter((c) => !(CHANNELS as readonly string[]).includes(c));
  if (extra.length > 0) {
    throw new Error(`IPC handlers that are not in the allow-list: ${extra.join(', ')}`);
  }
}

/** Registers every channel. Returns a function that unregisters them. */
export function registerIpc(ipcMain: IpcMainLike, app: AppRuntime): () => void {
  assertAllChannelsHandled();

  for (const channel of CHANNELS) {
    ipcMain.handle(channel, async (_event, payload) =>
      callHandler(app, channel, (payload ?? undefined) as RequestOf<typeof channel>),
    );
  }

  return () => {
    for (const channel of CHANNELS) ipcMain.removeHandler(channel);
  };
}
