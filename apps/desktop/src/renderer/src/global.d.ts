import type { DesktopApi } from '../../preload/api.js';

declare global {
  interface Window {
    /** The preload bridge. The ONLY way the UI reaches the machine. */
    readonly api: DesktopApi;
  }
}

export {};
