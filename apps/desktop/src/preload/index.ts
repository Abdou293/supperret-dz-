import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS, EVENTS, type Channel, type DesktopApi, type EventName, type RequestOf } from './api.js';

/**
 * The ONLY bridge between the UI and the machine.
 *
 * `contextIsolation` is on and `nodeIntegration` is off (see
 * `src/main/index.ts`), so the renderer has no `require`, no `fs` and no
 * database handle. Everything it can do is what this file exposes:
 *  - `invoke` on an allow-listed channel;
 *  - subscribe to an allow-listed event.
 *
 * The allow-lists are arrays, not a pass-through, so a compromised renderer
 * cannot reach a channel we did not intend to publish.
 */

const channelSet: ReadonlySet<string> = new Set<string>(CHANNELS);
const eventSet: ReadonlySet<string> = new Set<string>(EVENTS);

const api: DesktopApi = {
  invoke: async <K extends Channel>(channel: K, payload?: RequestOf<K>) => {
    if (!channelSet.has(channel)) {
      return {
        ok: false as const,
        error: {
          code: 'VALIDATION' as const,
          messageKey: 'errors.unknown_channel',
          message: `channel "${String(channel)}" is not allowed`,
        },
      };
    }
    return ipcRenderer.invoke(channel, payload ?? null) as ReturnType<DesktopApi['invoke']>;
  },

  on: ((event: EventName, listener: (payload: unknown) => void) => {
    if (!eventSet.has(event)) return () => {};
    const wrapped = (_e: Electron.IpcRendererEvent, ...args: unknown[]): void => {
      listener(args[0]);
    };
    ipcRenderer.on(event, wrapped);
    return () => {
      ipcRenderer.removeListener(event, wrapped);
    };
  }) as DesktopApi['on'],

  platform: process.platform,
  appVersion: process.env.GROCERYPOS_VERSION ?? '0.0.0',
};

contextBridge.exposeInMainWorld('api', api);
