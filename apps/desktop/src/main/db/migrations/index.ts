import m001 from './001_init.sql?raw';
import m002 from './002_catalog.sql?raw';
import m003 from './003_pos.sql?raw';
import m004 from './004_multi_till.sql?raw';

/** One forward-only migration. There is no `down`: we never roll back a shop's data. */
export interface Migration {
  /** Strictly increasing, never reused, never reordered. */
  version: number;
  /** Short slug used in logs and the `schema_migrations` table. */
  name: string;
  /** The SQL applied inside a single transaction. */
  sql: string;
}

/**
 * The migration list. Rules:
 *  1. APPEND ONLY. Never edit a migration that has shipped — a customer's
 *     database already ran it and the checksum check would fail.
 *  2. One transaction per migration; the runner wraps it.
 *  3. Always add a new file + a new entry here.
 */
export const MIGRATIONS: readonly Migration[] = Object.freeze([
  { version: 1, name: 'init', sql: m001 },
  { version: 2, name: 'catalog', sql: m002 },
  { version: 3, name: 'pos', sql: m003 },
  { version: 4, name: 'multi_till', sql: m004 },
]);

/** Highest version this build knows about. */
export const LATEST_VERSION: number = MIGRATIONS.reduce((max, m) => Math.max(max, m.version), 0);
