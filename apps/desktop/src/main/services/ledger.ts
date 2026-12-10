import type { LedgerEntryView } from '@grocerypos/shared';
import type { AppContext } from './context.js';

/** Statement of a customer or supplier: every ledger row, oldest first, with the running balance. */
export function ledgerEntries(ctx: AppContext, table: 'customer_ledger' | 'supplier_ledger', column: 'customer_id' | 'supplier_id', id: string, limit = 500): LedgerEntryView[] {
  const rows = ctx.db
    .prepare<[string], { id: string; entry_type: string; amount_centimes: number; note: string | null; user_name: string | null; occurred_at: string }>(
      `SELECT l.id, l.entry_type, l.amount_centimes, l.note, u.name AS user_name, l.occurred_at
         FROM ${table} l LEFT JOIN users u ON u.id = l.user_id
        WHERE l.${column} = ? AND l.deleted_at IS NULL ORDER BY l.occurred_at, l.created_at, l.id`,
    )
    .all(id);
  let running = 0;
  const all = rows.map((r) => {
    running += r.amount_centimes;
    return { id: r.id, type: r.entry_type, amountCentimes: r.amount_centimes, note: r.note, userName: r.user_name, occurredAt: r.occurred_at, balanceAfterCentimes: running };
  });
  return all.slice(-limit);
}
