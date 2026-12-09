import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { uuidv7 } from '@grocerypos/shared';
import { openDatabase, type SqliteDb } from '@main/db/connection.js';

export interface TestDb {
  db: SqliteDb;
  storeId: string;
  deviceId: string;
  /** Closes the handle and removes any temporary directory. */
  cleanup: () => void;
}

/**
 * Opens a migrated, empty database for a test.
 * @param options.onDisk use a real file (needed to test WAL, backups, crashes)
 */
export function makeTestDb(options: { onDisk?: boolean; withStore?: boolean } = {}): TestDb {
  const { onDisk = false, withStore = true } = options;

  let dir: string | null = null;
  let file = ':memory:';
  if (onDisk) {
    dir = mkdtempSync(join(tmpdir(), 'gpos-test-'));
    file = join(dir, 'shop.db');
  }

  const { db } = openDatabase({ file, synchronous: onDisk ? 'NORMAL' : 'OFF' });
  const deviceId = uuidv7();
  const storeId = uuidv7();

  if (withStore) {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO stores (id, store_id, device_id, name, currency_label, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'DA', ?, ?)`,
    ).run(storeId, storeId, deviceId, 'بقالة الاختبار', now, now);
  }

  return {
    db,
    storeId,
    deviceId,
    cleanup: () => {
      try {
        db.close();
      } catch {
        /* already closed */
      }
      if (dir !== null) rmSync(dir, { recursive: true, force: true });
    },
  };
}
