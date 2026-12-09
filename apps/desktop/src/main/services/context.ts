import type { SqliteDb } from '../db/connection.js';
import type { AppPaths } from '../runtime/paths.js';
import type { Logger } from '../runtime/logger.js';

/**
 * Everything a service needs, passed explicitly.
 *
 * No service reaches for a global or imports `electron`; that is what keeps the
 * whole data layer testable in plain Node and keeps the renderer unable to
 * touch the database even by accident.
 */
export interface AppContext {
  db: SqliteDb;
  paths: AppPaths;
  log: Logger;
  /** This installation's id (stable, created once, stored in `app_meta`). */
  deviceId: string;
  /** The store this installation serves. `null` before the first-run wizard. */
  storeId: string | null;
  /** Injectable clock, so tests can freeze time. */
  now: () => string;
  /** App version, stamped into audit entries and diagnostics. */
  appVersion: string;
}

/** Throws when a service that needs a store is called before first run. */
export function requireStoreId(ctx: AppContext): string {
  if (ctx.storeId === null || ctx.storeId === '') {
    throw new Error('No store configured yet: run the first-run wizard first');
  }
  return ctx.storeId;
}
