import BetterSqlite3 from 'better-sqlite3';
import { AppError } from '@grocerypos/shared';
import { runMigrations, currentVersion, type MigrationReport } from './migrate.js';

/** The better-sqlite3 handle. Aliased so the rest of the app never imports the driver. */
export type SqliteDb = BetterSqlite3.Database;

export interface OpenDatabaseOptions {
  /** Absolute path to the `.db` file, or `':memory:'` in tests. */
  file: string;
  /** Open without applying migrations (used by the backup/repair tools). */
  skipMigrations?: boolean;
  /**
   * `synchronous` pragma. Default `FULL`: a committed sale survives a power cut,
   * which matters more in a shop with no UPS than the extra fsync does.
   */
  synchronous?: 'OFF' | 'NORMAL' | 'FULL' | 'EXTRA';
  /** Called with a one-line message for each statement when debugging. */
  verbose?: ((message?: unknown, ...rest: unknown[]) => void) | undefined;
}

export interface OpenedDatabase {
  db: SqliteDb;
  migration: MigrationReport;
  version: number;
}

/**
 * Opens (and if needed creates + migrates) the shop database.
 *
 * WAL mode lets the UI read while a sale is being written, and keeps the
 * database usable if the app is killed mid-write. `foreign_keys` is ON so a
 * sale line can never point at a product that does not exist.
 */
export function openDatabase(options: OpenDatabaseOptions): OpenedDatabase {
  const { file, skipMigrations = false, synchronous = 'FULL' } = options;

  let db: SqliteDb;
  try {
    db = new BetterSqlite3(file, options.verbose === undefined ? {} : { verbose: options.verbose });
  } catch (error) {
    throw new AppError('DB_CORRUPT', `cannot open database at ${file}: ${String(error)}`, { cause: error });
  }

  // Order matters: auto_vacuum must be set before any table exists.
  db.pragma('auto_vacuum = INCREMENTAL');
  if (file !== ':memory:') {
    db.pragma('journal_mode = WAL');
  }
  db.pragma(`synchronous = ${synchronous}`);
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('temp_store = MEMORY');
  // 16 MB page cache: comfortable on a 4 GB shop PC, plenty for 20 000 products.
  db.pragma('cache_size = -16000');
  db.pragma('trusted_schema = OFF');

  cachePreparedStatements(db);

  const migration = skipMigrations
    ? { from: currentVersion(db), to: currentVersion(db), applied: [] }
    : runMigrations(db);

  return { db, migration, version: currentVersion(db) };
}

/**
 * Makes `db.prepare(sql)` return the SAME statement for the same SQL text.
 *
 * Preparing is not free (parse + plan, tens of microseconds), and the hot paths
 * — a sale line, an imported row — run the same few statements thousands of
 * times. better-sqlite3 statements are reusable and re-entrant; the only state
 * they carry is `pluck/raw/safeIntegers/iterate`, which this codebase does not
 * use (the architecture test in `tests/db.cache.test.ts` keeps it that way).
 */
function cachePreparedStatements(db: SqliteDb): void {
  const cache = new Map<string, unknown>();
  const prepare = db.prepare.bind(db) as (sql: string) => unknown;
  db.prepare = ((sql: string) => {
    const hit = cache.get(sql);
    if (hit !== undefined) return hit;
    const statement = prepare(sql);
    // Dynamic SQL with inlined values would grow this without bound.
    if (cache.size >= 500) cache.clear();
    cache.set(sql, statement);
    return statement;
  }) as typeof db.prepare;
}

/** Flushes the WAL into the main file and closes the handle. */
export function closeDatabase(db: SqliteDb): void {
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    // A corrupt or already-closed database must not stop the app from exiting.
  }
  db.close();
}

/**
 * Runs `fn` in an IMMEDIATE transaction.
 *
 * IMMEDIATE (not DEFERRED) takes the write lock up front, so two concurrent
 * writers fail fast with `SQLITE_BUSY` instead of deadlocking halfway through
 * a sale. Nested calls reuse the outer transaction, which is what lets
 * `finalizeSale` compose smaller services and still be ONE atomic write.
 */
export function withTransaction<T>(db: SqliteDb, fn: () => T): T {
  if (db.inTransaction) return fn();
  return db.transaction(fn).immediate();
}

/** `PRAGMA user_version`, used as a cheap "has this file been initialised" marker. */
export function userVersion(db: SqliteDb): number {
  const rows = db.pragma('user_version') as { user_version: number }[];
  return rows[0]?.user_version ?? 0;
}
