import { createHash } from 'node:crypto';
import { AppError } from '@grocerypos/shared';
import { MIGRATIONS, LATEST_VERSION, type Migration } from './migrations/index.js';
import type { SqliteDb } from './connection.js';

/** Row shape of the bookkeeping table. */
export interface AppliedMigration {
  version: number;
  name: string;
  checksum: string;
  applied_at: string;
}

export interface MigrationReport {
  from: number;
  to: number;
  applied: { version: number; name: string; ms: number }[];
}

/** SHA-256 of the migration SQL, so an edited shipped migration is detected. */
export function migrationChecksum(sql: string): string {
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

function ensureBookkeepingTable(db: SqliteDb): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      checksum   TEXT NOT NULL,
      applied_at TEXT NOT NULL
    ) STRICT;
  `);
}

/** Migrations already recorded in this database, lowest version first. */
export function appliedMigrations(db: SqliteDb): AppliedMigration[] {
  ensureBookkeepingTable(db);
  return db
    .prepare<[], AppliedMigration>('SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version')
    .all();
}

/** The schema version currently in the database (0 for a brand-new file). */
export function currentVersion(db: SqliteDb): number {
  const rows = appliedMigrations(db);
  return rows.reduce((max, r) => Math.max(max, r.version), 0);
}

/**
 * Applies every migration newer than the database's current version.
 *
 * Safety properties:
 *  - forward only, in ascending version order;
 *  - each migration runs in ONE transaction, so a crash leaves the database at
 *    the previous version rather than half-migrated;
 *  - the checksum of an already-applied migration must still match, which
 *    catches a developer editing a shipped migration;
 *  - a database newer than the build refuses to open (a downgrade would lose
 *    data), so the shop is told to install the newer version again.
 */
export function runMigrations(db: SqliteDb, migrations: readonly Migration[] = MIGRATIONS): MigrationReport {
  ensureBookkeepingTable(db);

  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  const seen = new Set<number>();
  for (const m of sorted) {
    if (seen.has(m.version)) {
      throw new AppError('MIGRATION_FAILED', `duplicate migration version ${m.version}`);
    }
    seen.add(m.version);
  }

  const already = new Map(appliedMigrations(db).map((r) => [r.version, r]));
  const from = currentVersion(db);
  const latest = sorted.reduce((max, m) => Math.max(max, m.version), 0);

  if (from > latest) {
    throw new AppError(
      'MIGRATION_FAILED',
      `database schema version ${from} is newer than this build supports (${latest}); install the newer app version`,
      { messageKey: 'errors.db_newer_than_app', details: { dbVersion: from, appVersion: latest } },
    );
  }

  for (const [version, row] of already) {
    const known = sorted.find((m) => m.version === version);
    if (!known) continue;
    const expected = migrationChecksum(known.sql);
    if (row.checksum !== expected) {
      throw new AppError(
        'MIGRATION_FAILED',
        `migration ${version} (${row.name}) changed after it was applied; migrations are append-only`,
        { details: { version, stored: row.checksum, computed: expected } },
      );
    }
  }

  const report: MigrationReport = { from, to: from, applied: [] };
  const record = db.prepare(
    'INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)',
  );

  for (const m of sorted) {
    if (already.has(m.version)) continue;
    const started = Date.now();
    const apply = db.transaction(() => {
      db.exec(m.sql);
      record.run(m.version, m.name, migrationChecksum(m.sql), new Date().toISOString());
    });
    try {
      apply.immediate();
    } catch (error) {
      throw new AppError('MIGRATION_FAILED', `migration ${m.version} (${m.name}) failed: ${String(error)}`, {
        details: { version: m.version, name: m.name },
        cause: error,
      });
    }
    report.applied.push({ version: m.version, name: m.name, ms: Date.now() - started });
    report.to = m.version;
  }

  return report;
}

export { LATEST_VERSION };
