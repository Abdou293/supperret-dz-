import type { AppContext } from './context.js';
import { requireStoreId } from './context.js';
import { enqueue } from './outbox.service.js';

/**
 * Inserts one row into a synced table AND its outbox entry. Column names come
 * from code, never from user input, so building the statement is safe; the
 * values are always bound parameters.
 */
export function insertSynced(ctx: AppContext, table: string, row: Record<string, unknown> & { id: string }): void {
  const storeId = requireStoreId(ctx);
  const cols = Object.keys(row);
  ctx.db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})`).run(row);
  enqueue(ctx.db, { table, rowId: row.id, op: 'insert', payload: row, storeId, deviceId: ctx.deviceId }, ctx.now());
}

/** The standard columns every synced row carries. */
export function baseColumns(ctx: AppContext, id: string): { id: string; store_id: string; device_id: string; created_at: string; updated_at: string; deleted_at: null } {
  const now = ctx.now();
  return { id, store_id: requireStoreId(ctx), device_id: ctx.deviceId, created_at: now, updated_at: now, deleted_at: null };
}
