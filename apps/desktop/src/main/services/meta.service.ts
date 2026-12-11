import { uuidv7 } from '@grocerypos/shared';
import type { SqliteDb } from '../db/connection.js';

/**
 * `app_meta` — local key/value facts about THIS installation.
 * Never synced, never part of a backup restore from another machine.
 */

export const META_KEYS = {
  deviceId: 'device.id',
  installedAt: 'install.at',
  installedVersion: 'install.version',
  lastVersion: 'last.version',
  machineId: 'machine.id',
  licenseKey: 'license.key',
  maxSeenDate: 'license.max_seen_date',
  trialStartedOn: 'trial.started_on',
  lastIntegrityCheckAt: 'integrity.last_check_at',
  lastBackupAt: 'backup.last_at',
  lastCleanShutdownAt: 'shutdown.last_clean_at',
} as const;

export type MetaKey = (typeof META_KEYS)[keyof typeof META_KEYS];

export function getMeta(db: SqliteDb, key: string): string | null {
  return db.prepare<[string], { value: string }>('SELECT value FROM app_meta WHERE key = ?').get(key)?.value ?? null;
}

export function setMeta(db: SqliteDb, key: string, value: string, now = new Date().toISOString()): void {
  db.prepare(
    `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, now);
}

export function deleteMeta(db: SqliteDb, key: string): void {
  db.prepare('DELETE FROM app_meta WHERE key = ?').run(key);
}

/** Every meta row, for the diagnostics export. */
export function allMeta(db: SqliteDb): Record<string, string> {
  const rows = db.prepare<[], { key: string; value: string }>('SELECT key, value FROM app_meta').all();
  const out: Record<string, string> = {};
  for (const row of rows) out[row.key] = row.value;
  return out;
}

/**
 * Reads this installation's device id, creating it on first launch.
 * The id is a UUID v7 and never changes for the life of the installation —
 * the cloud uses it to attribute rows, and the sync outbox orders by it.
 */
export function ensureDeviceId(db: SqliteDb, now = new Date().toISOString()): string {
  const existing = getMeta(db, META_KEYS.deviceId);
  if (existing !== null && existing !== '') return existing;
  const id = uuidv7();
  setMeta(db, META_KEYS.deviceId, id, now);
  setMeta(db, META_KEYS.installedAt, now, now);
  return id;
}
