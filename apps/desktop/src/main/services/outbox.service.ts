import { uuidv7 } from '@grocerypos/shared';
import type { SqliteDb } from '../db/connection.js';

/**
 * The sync outbox (§3).
 *
 * Every change to a synced table writes one outbox row **in the same
 * transaction as the change itself**. That single rule is what makes the cloud
 * eventually consistent with the till without a background diff: if the
 * transaction committed, the intent to sync committed with it; if it rolled
 * back, nothing is queued.
 *
 * Phase 1 only fills the queue. The sender arrives in P2-M2.
 */

export type OutboxOp = 'insert' | 'update' | 'delete';

/**
 * Tables whose rows go to the cloud. Anything else stays on the machine.
 *
 * DERIVED CACHES ARE NOT SYNCED (`product_stock`, balance columns): the cloud
 * recomputes them from the ledgers it receives. Sending both would double the
 * traffic of every sale line for no information.
 */
export const SYNCED_TABLES = [
  'stores',
  'users',
  'categories',
  'products',
  'product_barcodes',
  'product_batches',
  'stock_movements',
  'suppliers',
  'supplier_ledger',
  'customers',
  'customer_ledger',
  'sales',
  'sale_lines',
  'sale_payments',
  'shifts',
  'cash_movements',
  'purchases',
  'purchase_lines',
  'stocktakes',
  'stocktake_lines',
  'audit_log',
] as const;

export type SyncedTable = (typeof SYNCED_TABLES)[number];

const SYNCED_SET: ReadonlySet<string> = new Set(SYNCED_TABLES);

/**
 * Columns that must NEVER leave the machine, per table.
 * The PIN hash is the important one: the cloud has no business holding the
 * credential that opens a shop's till.
 */
const REDACTED_COLUMNS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  users: ['pin_hash', 'pin_salt', 'pin_algo', 'pin_params', 'failed_attempts', 'locked_until'],
  stores: ['logo_data_url'],
});

/** True when changes to `table` should be queued for the cloud. */
export function isSyncedTable(table: string): table is SyncedTable {
  return SYNCED_SET.has(table);
}

/** Strips local-only columns from a row before it is queued. */
export function sanitizeForSync(table: string, row: Record<string, unknown>): Record<string, unknown> {
  const drop = REDACTED_COLUMNS[table];
  if (drop === undefined) return row;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (!drop.includes(key)) out[key] = value;
  }
  return out;
}

export interface EnqueueInput {
  table: string;
  rowId: string;
  op: OutboxOp;
  /** The row as it now stands (or `{ id }` for a delete). */
  payload: Record<string, unknown>;
  storeId: string;
  deviceId: string;
}

/**
 * Queues one change. MUST be called inside the transaction that made the change.
 * @returns the outbox row id, or `null` when the table is not synced
 */
export function enqueue(db: SqliteDb, input: EnqueueInput, now = new Date().toISOString()): string | null {
  if (!isSyncedTable(input.table)) return null;

  const id = uuidv7();
  db.prepare(
    `INSERT INTO sync_outbox (id, store_id, device_id, table_name, row_id, op, payload, status, attempts, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
  ).run(
    id,
    input.storeId,
    input.deviceId,
    input.table,
    input.rowId,
    input.op,
    JSON.stringify(sanitizeForSync(input.table, input.payload)),
    now,
    now,
  );
  return id;
}

export interface OutboxCounts {
  pending: number;
  sending: number;
  failed: number;
  synced: number;
  total: number;
}

/** Counts by status, for the sync indicator in the header. */
export function outboxCounts(db: SqliteDb): OutboxCounts {
  const rows = db
    .prepare<[], { status: string; c: number }>('SELECT status, COUNT(*) AS c FROM sync_outbox GROUP BY status')
    .all();
  const counts: OutboxCounts = { pending: 0, sending: 0, failed: 0, synced: 0, total: 0 };
  for (const row of rows) {
    if (row.status === 'pending') counts.pending = row.c;
    else if (row.status === 'sending') counts.sending = row.c;
    else if (row.status === 'failed') counts.failed = row.c;
    else if (row.status === 'synced') counts.synced = row.c;
    counts.total += row.c;
  }
  return counts;
}

export interface OutboxRow {
  seq: number;
  id: string;
  table_name: string;
  row_id: string;
  op: OutboxOp;
  payload: string;
  status: string;
  attempts: number;
  created_at: string;
}

/**
 * The next batch to send, in strict `seq` order.
 * Ordering by `seq` (not by time) is what guarantees a sale's lines arrive
 * after the sale itself, whatever the clock did.
 */
export function nextBatch(db: SqliteDb, limit = 200): OutboxRow[] {
  return db
    .prepare<[number], OutboxRow>(
      `SELECT seq, id, table_name, row_id, op, payload, status, attempts, created_at
         FROM sync_outbox
        WHERE status IN ('pending', 'failed')
        ORDER BY seq
        LIMIT ?`,
    )
    .all(limit);
}

/** Marks rows as acknowledged by the server. */
export function markSynced(db: SqliteDb, ids: readonly string[], now = new Date().toISOString()): number {
  if (ids.length === 0) return 0;
  const stmt = db.prepare("UPDATE sync_outbox SET status = 'synced', sent_at = ?, updated_at = ?, last_error = NULL WHERE id = ?");
  let changed = 0;
  const apply = db.transaction(() => {
    for (const id of ids) changed += stmt.run(now, now, id).changes;
  });
  if (db.inTransaction) {
    for (const id of ids) changed += stmt.run(now, now, id).changes;
  } else {
    apply.immediate();
  }
  return changed;
}

/** Records a failed attempt so the sender can back off. */
export function markFailed(db: SqliteDb, ids: readonly string[], error: string, now = new Date().toISOString()): number {
  if (ids.length === 0) return 0;
  const stmt = db.prepare(
    "UPDATE sync_outbox SET status = 'failed', attempts = attempts + 1, last_error = ?, updated_at = ? WHERE id = ?",
  );
  let changed = 0;
  for (const id of ids) changed += stmt.run(error.slice(0, 500), now, id).changes;
  return changed;
}

/** Drops acknowledged rows older than `days`, to keep the file small. */
export function pruneSynced(db: SqliteDb, days = 14, now = new Date()): number {
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  return db.prepare("DELETE FROM sync_outbox WHERE status = 'synced' AND sent_at IS NOT NULL AND sent_at < ?").run(cutoff)
    .changes;
}
