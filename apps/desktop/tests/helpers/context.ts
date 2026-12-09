import { uuidv7 } from '@grocerypos/shared';
import { nullLogger } from '@main/runtime/logger.js';
import { appPaths } from '@main/runtime/paths.js';
import { ensureDeviceId } from '@main/services/meta.service.js';
import { completeFirstRun } from '@main/services/store.service.js';
import type { AppContext } from '@main/services/context.js';
import { makeTestDb, type TestDb } from './db.js';

export interface TestCtx {
  ctx: AppContext;
  test: TestDb;
  /** Moves the injectable clock forward. */
  advance: (ms: number) => void;
  /** Sets the clock to an exact instant. */
  setNow: (iso: string) => void;
  cleanup: () => void;
}

/**
 * Builds an `AppContext` over a migrated in-memory database, with a frozen
 * clock so tests can prove time-dependent behaviour (lock-outs, trials).
 */
export function makeTestContext(options: { onDisk?: boolean; withStore?: boolean; startIso?: string } = {}): TestCtx {
  const test = makeTestDb({
    onDisk: options.onDisk ?? false,
    withStore: options.withStore ?? false,
  });
  let clock = Date.parse(options.startIso ?? '2026-03-14T08:00:00.000Z');

  const deviceId = ensureDeviceId(test.db, new Date(clock).toISOString());

  const ctx: AppContext = {
    db: test.db,
    paths: appPaths('/tmp/grocerypos-test'),
    log: nullLogger(),
    deviceId,
    storeId: options.withStore === true ? test.storeId : null,
    now: () => new Date(clock).toISOString(),
    appVersion: '0.0.0-test',
  };

  return {
    ctx,
    test,
    advance: (ms: number) => {
      clock += ms;
    },
    setNow: (iso: string) => {
      clock = Date.parse(iso);
    },
    cleanup: () => test.cleanup(),
  };
}

/** Runs the first-run wizard with sensible Arabic defaults. */
export function seedStore(
  t: TestCtx,
  overrides: Partial<{ storeName: string; ownerName: string; ownerPin: string }> = {},
): { storeId: string; ownerUserId: string } {
  const result = completeFirstRun(t.ctx, {
    storeName: overrides.storeName ?? 'بقالة النور',
    ownerName: overrides.ownerName ?? 'عبد القادر',
    ownerPin: overrides.ownerPin ?? '1397',
  });
  return { storeId: result.store.id, ownerUserId: result.ownerUserId };
}

export { uuidv7 };
