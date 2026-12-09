import type { SqliteDb } from './connection.js';
import { rebuildSearchIndex } from './search-index.js';

export interface IntegrityReport {
  ok: boolean;
  /** `PRAGMA integrity_check` findings, empty when healthy. */
  problems: string[];
  /** Rows whose foreign key points nowhere. */
  foreignKeyViolations: { table: string; rowid: number; parent: string }[];
  /** Products whose cached stock disagrees with the movement ledger. */
  stockMismatches: { productId: string; cached: number; ledger: number }[];
  /** Customers / suppliers whose cached balance disagrees with their ledger. */
  balanceMismatches: { table: 'customers' | 'suppliers'; id: string; cached: number; ledger: number }[];
  /** Batches whose cached quantity disagrees with the movements booked against them. */
  batchMismatches: { batchId: string; cached: number; ledger: number }[];
  /** Active products a cashier could not find by name (no search tokens) or with no stock row. */
  catalogGaps: { productsWithoutTokens: number; productsWithoutStockRow: number };
  durationMs: number;
}

/**
 * Checks the database at start-up.
 *
 * `quick` runs `PRAGMA quick_check` (milliseconds, every launch). The full
 * check runs `integrity_check` plus the derived-cache reconciliation and is
 * used by "Backup & safety" and after a crash.
 */
export function checkIntegrity(db: SqliteDb, options: { quick?: boolean } = {}): IntegrityReport {
  const started = Date.now();
  const quick = options.quick ?? false;

  const pragmaName = quick ? 'quick_check' : 'integrity_check';
  const rawRows = db.pragma(pragmaName) as Record<string, string>[];
  const problems = rawRows
    .map((r) => r[pragmaName] ?? Object.values(r)[0] ?? '')
    .filter((text) => text !== '' && text !== 'ok');

  const foreignKeyViolations: IntegrityReport['foreignKeyViolations'] = [];
  const stockMismatches: IntegrityReport['stockMismatches'] = [];
  const balanceMismatches: IntegrityReport['balanceMismatches'] = [];
  const batchMismatches: IntegrityReport['batchMismatches'] = [];
  const catalogGaps: IntegrityReport['catalogGaps'] = { productsWithoutTokens: 0, productsWithoutStockRow: 0 };

  if (!quick) {
    const fkRows = db.pragma('foreign_key_check') as { table: string; rowid: number; parent: string }[];
    for (const row of fkRows) {
      foreignKeyViolations.push({ table: row.table, rowid: row.rowid, parent: row.parent });
    }

    const hasTable = (name: string): boolean =>
      db.prepare<[string], { c: number }>("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name=?")
        .get(name)?.c === 1;

    if (hasTable('product_stock') && hasTable('stock_movements')) {
      const rows = db
        .prepare<[], { product_id: string; cached: number; ledger: number }>(
          `SELECT ps.product_id                      AS product_id,
                  ps.qty_thousandths                 AS cached,
                  COALESCE(SUM(sm.qty_thousandths), 0) AS ledger
             FROM product_stock ps
             LEFT JOIN stock_movements sm ON sm.product_id = ps.product_id
            GROUP BY ps.product_id
           HAVING cached <> ledger`,
        )
        .all();
      for (const r of rows) {
        stockMismatches.push({ productId: r.product_id, cached: r.cached, ledger: r.ledger });
      }
    }

    if (hasTable('product_batches') && hasTable('stock_movements')) {
      const rows = db
        .prepare<[], { id: string; cached: number; ledger: number }>(
          `SELECT b.id AS id, b.qty_thousandths AS cached, COALESCE(SUM(sm.qty_thousandths), 0) AS ledger
             FROM product_batches b
             LEFT JOIN stock_movements sm ON sm.batch_id = b.id
            GROUP BY b.id
           HAVING cached <> ledger`,
        )
        .all();
      for (const r of rows) batchMismatches.push({ batchId: r.id, cached: r.cached, ledger: r.ledger });
    }

    if (hasTable('products') && hasTable('product_search_tokens') && hasTable('product_stock')) {
      catalogGaps.productsWithoutTokens =
        db
          .prepare<[], { c: number }>(
            `SELECT COUNT(*) AS c FROM products p
              WHERE p.deleted_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM product_search_tokens t WHERE t.product_id = p.id)`,
          )
          .get()?.c ?? 0;
      catalogGaps.productsWithoutStockRow =
        db
          .prepare<[], { c: number }>(
            `SELECT COUNT(*) AS c FROM products p
              WHERE p.deleted_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM product_stock s WHERE s.product_id = p.id)`,
          )
          .get()?.c ?? 0;
    }

    if (hasTable('customers') && hasTable('customer_ledger')) {
      const rows = db
        .prepare<[], { id: string; cached: number; ledger: number }>(
          `SELECT c.id AS id, c.balance_centimes AS cached, COALESCE(SUM(cl.amount_centimes), 0) AS ledger
             FROM customers c
             LEFT JOIN customer_ledger cl ON cl.customer_id = c.id
            GROUP BY c.id
           HAVING cached <> ledger`,
        )
        .all();
      for (const r of rows) {
        balanceMismatches.push({ table: 'customers', id: r.id, cached: r.cached, ledger: r.ledger });
      }
    }

    if (hasTable('suppliers') && hasTable('supplier_ledger')) {
      const rows = db
        .prepare<[], { id: string; cached: number; ledger: number }>(
          `SELECT s.id AS id, s.balance_centimes AS cached, COALESCE(SUM(sl.amount_centimes), 0) AS ledger
             FROM suppliers s
             LEFT JOIN supplier_ledger sl ON sl.supplier_id = s.id
            GROUP BY s.id
           HAVING cached <> ledger`,
        )
        .all();
      for (const r of rows) {
        balanceMismatches.push({ table: 'suppliers', id: r.id, cached: r.cached, ledger: r.ledger });
      }
    }
  }

  return {
    ok:
      problems.length === 0 &&
      foreignKeyViolations.length === 0 &&
      stockMismatches.length === 0 &&
      balanceMismatches.length === 0 &&
      batchMismatches.length === 0 &&
      catalogGaps.productsWithoutTokens === 0 &&
      catalogGaps.productsWithoutStockRow === 0,
    problems,
    foreignKeyViolations,
    stockMismatches,
    balanceMismatches,
    batchMismatches,
    catalogGaps,
    durationMs: Date.now() - started,
  };
}

/**
 * Rewrites every cached quantity from the `stock_movements` ledger.
 * The ledger is the truth; the cache only exists so the till is fast.
 * @returns how many product rows were corrected
 */
export function rebuildStockCache(db: SqliteDb): number {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO product_stock (product_id, store_id, qty_thousandths, last_movement_id, updated_at)
       SELECT p.id,
              p.store_id,
              COALESCE((SELECT SUM(qty_thousandths) FROM stock_movements WHERE product_id = p.id), 0),
              (SELECT id FROM stock_movements WHERE product_id = p.id ORDER BY id DESC LIMIT 1),
              ?
         FROM products p
        WHERE true
       ON CONFLICT(product_id) DO UPDATE SET
              qty_thousandths  = excluded.qty_thousandths,
              last_movement_id = excluded.last_movement_id,
              updated_at       = excluded.updated_at`,
    )
    .run(now);
  return result.changes;
}

/** Rewrites every batch quantity from the movements booked against it. */
export function rebuildBatchCache(db: SqliteDb): number {
  const now = new Date().toISOString();
  return db
    .prepare(
      `UPDATE product_batches SET
         qty_thousandths = COALESCE((SELECT SUM(qty_thousandths) FROM stock_movements WHERE batch_id = product_batches.id), 0),
         updated_at = ?
       WHERE qty_thousandths <> COALESCE((SELECT SUM(qty_thousandths) FROM stock_movements WHERE batch_id = product_batches.id), 0)`,
    )
    .run(now).changes;
}

/** Rewrites every cached partner balance from its append-only ledger. */
export function rebuildBalanceCaches(db: SqliteDb): { customers: number; suppliers: number } {
  const now = new Date().toISOString();
  const customers = db
    .prepare(
      `UPDATE customers SET
         balance_centimes = COALESCE((SELECT SUM(amount_centimes) FROM customer_ledger WHERE customer_id = customers.id), 0),
         updated_at = ?`,
    )
    .run(now).changes;
  const suppliers = db
    .prepare(
      `UPDATE suppliers SET
         balance_centimes = COALESCE((SELECT SUM(amount_centimes) FROM supplier_ledger WHERE supplier_id = suppliers.id), 0),
         updated_at = ?`,
    )
    .run(now).changes;
  return { customers, suppliers };
}

export interface RepairReport {
  stockRows: number;
  batchRows: number;
  customers: number;
  suppliers: number;
  searchIndexProducts: number;
}

/**
 * Rebuilds every DERIVED structure from the data that is the truth (ledgers,
 * product names). Safe to run at any time; never touches a ledger itself.
 * Returns what it rewrote, for the audit trail.
 */
export function repairDerivedData(db: SqliteDb): RepairReport {
  const stockRows = rebuildStockCache(db);
  const batchRows = rebuildBatchCache(db);
  const { customers, suppliers } = rebuildBalanceCaches(db);
  const searchIndexProducts = rebuildSearchIndex(db);
  return { stockRows, batchRows, customers, suppliers, searchIndexProducts };
}

/** True when the only problems are derived caches (so `repairDerivedData` fixes everything). */
export function isRepairable(report: IntegrityReport): boolean {
  return report.problems.length === 0 && report.foreignKeyViolations.length === 0;
}
