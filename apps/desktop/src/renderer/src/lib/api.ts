import type { IpcResult, SerializedError } from '@grocerypos/shared';
import type { Channel, RequestOf, ResponseOf } from '../../../preload/api.js';

/**
 * The renderer's only data access.
 *
 * `call` throws an `ApiError` on failure so screens can use try/catch, while
 * `tryCall` returns the discriminated result for places that want to render an
 * inline message instead (the login screen, for example).
 */

export class ApiError extends Error {
  readonly code: SerializedError['code'];
  readonly messageKey: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(error: SerializedError) {
    super(error.message);
    this.name = 'ApiError';
    this.code = error.code;
    this.messageKey = error.messageKey;
    this.details = error.details;
  }
}

function bridge(): Window['api'] {
  const api = (globalThis as { api?: Window['api'] }).api;
  if (api === undefined) {
    throw new ApiError({
      code: 'UNKNOWN',
      messageKey: 'errors.unknown',
      message: 'preload bridge is missing (window.api undefined)',
    });
  }
  return api;
}

/** Calls a channel, throwing `ApiError` when the main process reports a failure. */
export async function call<K extends Channel>(channel: K, payload?: RequestOf<K>): Promise<ResponseOf<K>> {
  const result = await bridge().invoke(channel, payload);
  if (!result.ok) throw new ApiError(result.error);
  return result.data;
}

/** Calls a channel and hands back the raw result, never throwing. */
export async function tryCall<K extends Channel>(
  channel: K,
  payload?: RequestOf<K>,
): Promise<IpcResult<ResponseOf<K>>> {
  try {
    return await bridge().invoke(channel, payload);
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof ApiError
          ? { code: error.code, messageKey: error.messageKey, message: error.message }
          : { code: 'UNKNOWN', messageKey: 'errors.unknown', message: String(error) },
    };
  }
}

/** Subscribes to a main-process event. Returns the unsubscribe function. */
export function onEvent(...args: Parameters<Window['api']['on']>): () => void {
  try {
    return bridge().on(...args);
  } catch {
    return () => {};
  }
}

export const platform = ((): NodeJS.Platform => {
  try {
    return bridge().platform;
  } catch {
    return 'win32';
  }
})();
