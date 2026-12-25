import {
  AppError,
  INBOUND_MOVEMENTS,
  addDays,
  businessDate,
  daysBetween,
  isFractionalUnit,
  newAverageCost,
  uuidv7,
  type AdjustStockInput,
  type BatchView,
  type MovementType,
  type ReceiveStockInput,
  type StockAlert,
  type StockAlertKind,
  type StockAlertSummary,
  type StockCard,
  type StockMovementView,
  type UnitCode,
  type WasteInput,
} from '@grocerypos/shared';
import { withTransaction } from '../db/connection.js';
import { AUDIT_ACTIONS, writeAudit } from './audit.service.js';
import { requireStoreId, type AppContext } from './context.js';
import { enqueue } from './outbox.service.js';
import { getProduct } from './product-queries.js';
import { readSettings } from './settings.service.js';
import { assertDate, assertInt, assertMoneyField, assertText, fail, MAX_QTY_THOUSANDTHS } from './validate.js';

/**
 * The stock ledger (§3).
 *
 * Stock is NEVER stored as a number you edit. It is the SUM of signed rows in
 * `stock_movements`, which SQLite triggers make append-only. `product_stock`
 * and `product_batches.qty_thousandths` are caches updated in the same
 * transaction as the movement and verified against the ledger at start-up
 * (`db/integrity.ts`).
 */

export interface Actor {
  userId: string | null;
  userName: string | null;
}

export interface MovementInput {
  productId: string;
  type: MovementType;
  /** SIGNED thousandths: positive adds stock, negative removes it. */
  qtyThousandths: number;
  batchId?: string | null;
  unitCostCentimes?: number;
  refTable?: string | null;
  refId?: string | null;
  reason?: string | null;
  userId?: string | null;
  /** Defaults to now. */
  occurredAt?: string;
}

export interface MovementResult {
  id: string;
  /** Quantity on hand after the movement, in thousandths. */
  balanceThousandths: number;
}

interface ProductStockInfo {
  id: string;
  unit: UnitCode;
  track_stock: number;
  name_ar: string;
}

/** Integer-only units (piece, pack, carton) cannot be sold or counted in fractions. */
export function assertQtyForUnit(unit: UnitCode, qtyThousandths: number, label = 'quantity'): void {
  if (!isFractionalUnit(unit) && qtyThousandths % 1000 !== 0) {
    fail('stock.error.whole_units_only', `${label} must be a whole number for unit "${unit}"`, { unit });
  }
}

function sign(type: MovementType, qty: number): void {
  if (qty === 0) fail('stock.error.zero_qty', 'a stock movement cannot be zero');
  if (type === 'adjustment') return;
  const inbound = INBOUND_MOVEMENTS.includes(type);
  if (inbound && qty < 0) fail('stock.error.sign', `${type} must add stock`);
  if (!inbound && qty > 0) fail('stock.error.sign', `${type} must remove stock`);
}

/**
 * Appends ONE movement and updates the caches. The only function that writes
 * `stock_movements`: sales, purchases, returns and stock-takes all come through
 * here, so the sign rules and the cache updates cannot be forgotten.
 */
export function recordMovement(ctx: AppContext, input: MovementInput): MovementResult {
  const storeId = requireStoreId(ctx);
  assertInt(Math.abs(input.qtyThousandths), 'qty', { min: 0, max: MAX_QTY_THOUSANDTHS, messageKey: 'stock.error.bad_qty' });
  sign(input.type, input.qtyThousandths);
  const unitCost = input.unitCostCentimes === undefined ? 0 : assertMoneyField(input.unitCostCentimes, 'unitCost');
  const now = ctx.now();

  return withTransaction(ctx.db, () => {
    const product = ctx.db
      .prepare<[string, string], ProductStockInfo>(
        'SELECT id, unit, track_stock, name_ar FROM products WHERE id = ? AND store_id = ? AND deleted_at IS NULL',
      )
      .get(input.productId, storeId);
    if (product === undefined) throw AppError.notFound('Product', input.productId);
    if (product.track_stock !== 1) fail('stock.error.not_tracked', 'this product does not track stock', { name: product.name_ar });
    assertQtyForUnit(product.unit, Math.abs(input.qtyThousandths));

    if (input.batchId !== undefined && input.batchId !== null) {
      const batch = ctx.db
        .prepare<[string, string], { id: string }>('SELECT id FROM product_batches WHERE id = ? AND product_id = ? AND deleted_at IS NULL')
        .get(input.batchId, input.productId);
      if (batch === undefined) throw AppError.notFound('Batch', input.batchId);
    }

    const id = uuidv7();
    const row = {
      id,
      store_id: storeId,
      device_id: ctx.deviceId,
      product_id: input.productId,
      batch_id: input.batchId ?? null,
      movement_type: input.type,
      qty_thousandths: input.qtyThousandths,
      unit_cost_centimes: unitCost,
      ref_table: input.refTable ?? null,
      ref_id: input.refId ?? null,
      reason: input.reason ?? null,
      user_id: input.userId ?? null,
      occurred_at: input.occurredAt ?? now,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    ctx.db
      .prepare(
        `INSERT INTO stock_movements (id, store_id, device_id, product_id, batch_id, movement_type, qty_thousandths,
                                      unit_cost_centimes, ref_table, ref_id, reason, user_id, occurred_at,
                                      created_at, updated_at, deleted_at)
         VALUES (@id, @store_id, @device_id, @product_id, @batch_id, @movement_type, @qty_thousandths,
                 @unit_cost_centimes, @ref_table, @ref_id, @reason, @user_id, @occurred_at,
                 @created_at, @updated_at, @deleted_at)`,
      )
      .run(row);

    ctx.db
      .prepare(
        `INSERT INTO product_stock (product_id, store_id, qty_thousandths, last_movement_id, updated_at)
         VALUES (@product_id, @store_id, @qty, @id, @now)
         ON CONFLICT(product_id) DO UPDATE SET
           qty_thousandths  = qty_thousandths + excluded.qty_thousandths,
           last_movement_id = excluded.last_movement_id,
           updated_at       = excluded.updated_at`,
      )
      .run({ product_id: input.productId, store_id: storeId, qty: input.qtyThousandths, id, now });

    if (input.batchId !== undefined && input.batchId !== null) {
      ctx.db
        .prepare('UPDATE product_batches SET qty_thousandths = qty_thousandths + ?, updated_at = ? WHERE id = ?')
        .run(input.qtyThousandths, now, input.batchId);
    }

    enqueue(ctx.db, { table: 'stock_movements', rowId: id, op: 'insert', payload: row, storeId, deviceId: ctx.deviceId }, now);

    const balance =
      ctx.db.prepare<[string], { q: number }>('SELECT qty_thousandths AS q FROM product_stock WHERE product_id = ?').get(input.productId)?.q ?? 0;
    return { id, balanceThousandths: balance };
  });
}

/** Current cached quantity (0 when the product has never moved). */
export function stockOf(ctx: AppContext, productId: string): number {
  return ctx.db.prepare<[string], { q: number }>('SELECT qty_thousandths AS q FROM product_stock WHERE product_id = ?').get(productId)?.q ?? 0;
}

function findOrCreateBatch(
  ctx: AppContext,
  storeId: string,
  productId: string,
  batchCode: string | null,
  expiryDate: string | null,
  costCentimes: number,
): string | null {
  if (batchCode === null && expiryDate === null) return null;
  const now = ctx.now();
  const existing = ctx.db
    .prepare<[string, string, string], { id: string }>(
      `SELECT id FROM product_batches
        WHERE product_id = ? AND COALESCE(batch_code, '') = ? AND COALESCE(expiry_date, '') = ? AND deleted_at IS NULL`,
    )
    .get(productId, batchCode ?? '', expiryDate ?? '');
  if (existing !== undefined) return existing.id;

  const id = uuidv7();
  const row = {
    id,
    store_id: storeId,
    device_id: ctx.deviceId,
    product_id: productId,
    batch_code: batchCode,
    expiry_date: expiryDate,
    cost_centimes: costCentimes,
    qty_thousandths: 0,
    received_at: now,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  ctx.db
    .prepare(
      `INSERT INTO product_batches (id, store_id, device_id, product_id, batch_code, expiry_date, cost_centimes,
                                    qty_thousandths, received_at, created_at, updated_at, deleted_at)
       VALUES (@id, @store_id, @device_id, @product_id, @batch_code, @expiry_date, @cost_centimes,
               @qty_thousandths, @received_at, @created_at, @updated_at, @deleted_at)`,
    )
    .run(row);
  enqueue(ctx.db, { table: 'product_batches', rowId: id, op: 'insert', payload: row, storeId, deviceId: ctx.deviceId }, now);
  return id;
}

export interface ReceiveOptions extends ReceiveStockInput {
  /** 'opening' for the first count, 'purchase_in' for deliveries (default), 'return_in' for customer returns. */
  type?: 'opening' | 'purchase_in' | 'return_in';
  refTable?: string | null;
  refId?: string | null;
  /** Skip the per-call audit entry (bulk imports write one summary instead). */
  quiet?: boolean;
}

/**
 * Adds stock, optionally into a batch with an expiry date, and keeps the
 * product's last cost and weighted-average cost current.
 *
 * Purchases (P1-M5) call this per line, so the cost maths live in one place.
 */
export function receiveStock(ctx: AppContext, input: ReceiveOptions, actor: Actor): MovementResult {
  const storeId = requireStoreId(ctx);
  assertInt(input.qtyThousandths, 'qty', { min: 1, max: MAX_QTY_THOUSANDTHS, messageKey: 'stock.error.bad_qty' });
  const cost = input.unitCostCentimes === undefined ? undefined : assertMoneyField(input.unitCostCentimes, 'unitCost');
  const batchCode = assertText(input.batchCode, 'batchCode', { required: false, max: 40 });
  const expiry = input.expiryDate === undefined || input.expiryDate === null || input.expiryDate === '' ? null : assertDate(input.expiryDate, 'expiryDate');
  const type = input.type ?? 'purchase_in';
  const now = ctx.now();

  return withTransaction(ctx.db, () => {
    const product = ctx.db
      .prepare<[string, string], { avg_cost_centimes: number; cost_centimes: number }>(
        'SELECT avg_cost_centimes, cost_centimes FROM products WHERE id = ? AND store_id = ? AND deleted_at IS NULL',
      )
      .get(input.productId, storeId);
    if (product === undefined) throw AppError.notFound('Product', input.productId);

    const before = stockOf(ctx, input.productId);
    const unitCost = cost ?? product.cost_centimes;
    const batchId = findOrCreateBatch(ctx, storeId, input.productId, batchCode, expiry, unitCost);

    const result = recordMovement(ctx, {
      productId: input.productId,
      type,
      qtyThousandths: input.qtyThousandths,
      batchId,
      unitCostCentimes: unitCost,
      refTable: input.refTable ?? null,
      refId: input.refId ?? null,
      reason: input.reason ?? null,
      userId: actor.userId,
    });

    // Cost bookkeeping: a delivery at a stated cost moves "last cost" and the average.
    if (cost !== undefined && type !== 'return_in') {
      const average = newAverageCost(before, product.avg_cost_centimes, input.qtyThousandths, cost);
      ctx.db.prepare('UPDATE products SET cost_centimes = ?, avg_cost_centimes = ?, updated_at = ? WHERE id = ?').run(cost, average, now, input.productId);
      enqueue(
        ctx.db,
        {
          table: 'products',
          rowId: input.productId,
          op: 'update',
          payload: { id: input.productId, store_id: storeId, cost_centimes: cost, avg_cost_centimes: average, updated_at: now },
          storeId,
          deviceId: ctx.deviceId,
        },
        now,
      );
    }

    if (input.quiet !== true) writeAudit(ctx, {
      action: AUDIT_ACTIONS.stockReceived,
      userId: actor.userId,
      userName: actor.userName,
      entityTable: 'products',
      entityId: input.productId,
      reason: input.reason ?? null,
      metadata: { product: productName(ctx, input.productId), type, qtyThousandths: input.qtyThousandths, unitCostCentimes: cost ?? null, batchCode, expiryDate: expiry, balance: result.balanceThousandths },
    });
    return result;
  });
}

/** The name written in the audit log: an entry that only holds an id tells the owner nothing. */
function productName(ctx: AppContext, productId: string): string | null {
  return ctx.db.prepare<[string], { name_ar: string }>('SELECT name_ar FROM products WHERE id = ?').get(productId)?.name_ar ?? null;
}

/**
 * Corrects stock to a real count or by a delta. Always audited with a reason:
 * an unexplained "adjustment" is how stock quietly walks out of a shop.
 */
export function adjustStock(ctx: AppContext, input: AdjustStockInput, actor: Actor): MovementResult & { deltaThousandths: number } {
  requireStoreId(ctx);
  const hasDelta = input.deltaThousandths !== undefined;
  const hasNew = input.newQtyThousandths !== undefined;
  if (hasDelta === hasNew) fail('stock.error.delta_or_new', 'give exactly one of deltaThousandths / newQtyThousandths');
  const note = assertText(input.note, 'note', { required: false, max: 200 });
  if (input.reason === 'other' && note === null) fail('stock.error.note_required', 'a note is required when the reason is "other"');

  return withTransaction(ctx.db, () => {
    const before = stockOf(ctx, input.productId);
    let delta: number;
    if (hasNew) {
      assertInt(input.newQtyThousandths, 'newQty', { min: 0, max: MAX_QTY_THOUSANDTHS, messageKey: 'stock.error.bad_qty' });
      delta = (input.newQtyThousandths as number) - before;
    } else {
      delta = input.deltaThousandths as number;
    }
    if (delta === 0) fail('stock.error.no_change', 'the counted quantity equals the current stock');

    const result = recordMovement(ctx, {
      productId: input.productId,
      type: 'adjustment',
      qtyThousandths: delta,
      batchId: input.batchId ?? null,
      reason: note === null ? input.reason : `${input.reason}: ${note}`,
      userId: actor.userId,
    });
    writeAudit(ctx, {
      action: AUDIT_ACTIONS.stockAdjusted,
      userId: actor.userId,
      userName: actor.userName,
      entityTable: 'products',
      entityId: input.productId,
      reason: input.reason,
      metadata: { product: productName(ctx, input.productId), before, after: result.balanceThousandths, delta, note },
    });
    return { ...result, deltaThousandths: delta };
  });
}

/** Records goods thrown away (expired, broken, spoiled). */
export function recordWaste(ctx: AppContext, input: WasteInput, actor: Actor): MovementResult {
  requireStoreId(ctx);
  assertInt(input.qtyThousandths, 'qty', { min: 1, max: MAX_QTY_THOUSANDTHS, messageKey: 'stock.error.bad_qty' });
  const note = assertText(input.note, 'note', { required: false, max: 200 });
  if (input.reason === 'other' && note === null) fail('stock.error.note_required', 'a note is required when the reason is "other"');

  return withTransaction(ctx.db, () => {
    const cost = ctx.db
      .prepare<[string], { avg_cost_centimes: number }>('SELECT avg_cost_centimes FROM products WHERE id = ?')
      .get(input.productId)?.avg_cost_centimes;
    const result = recordMovement(ctx, {
      productId: input.productId,
      type: 'waste',
      qtyThousandths: -input.qtyThousandths,
      batchId: input.batchId ?? null,
      unitCostCentimes: cost ?? 0,
      reason: note === null ? input.reason : `${input.reason}: ${note}`,
      userId: actor.userId,
    });
    writeAudit(ctx, {
      action: AUDIT_ACTIONS.wasteRecorded,
      userId: actor.userId,
      userName: actor.userName,
      entityTable: 'products',
      entityId: input.productId,
      reason: input.reason,
      metadata: { product: productName(ctx, input.productId), qtyThousandths: input.qtyThousandths, valueCentimes: cost ?? 0, note, balance: result.balanceThousandths },
    });
    return result;
  });
}

// ── Reading the ledger ──────────────────────────────────────────────────────

interface MovementRow {
  id: string;
  movement_type: MovementType;
  qty_thousandths: number;
  balance: number;
  unit_cost_centimes: number;
  reason: string | null;
  user_name: string | null;
  batch_code: string | null;
  expiry_date: string | null;
  ref_table: string | null;
  ref_id: string | null;
  occurred_at: string;
}

/** The product's stock card: movements newest-first with a running balance. */
export function stockCard(
  ctx: AppContext,
  productId: string,
  options: { limit?: number; offset?: number; canViewCost: boolean },
): StockCard {
  const storeId = requireStoreId(ctx);
  const product = getProduct(ctx, productId, options.canViewCost);
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 500);
  const offset = Math.max(options.offset ?? 0, 0);

  const movements = ctx.db
    .prepare<[string, number, number], MovementRow>(
      `WITH ledger AS (
         SELECT sm.id, sm.movement_type, sm.qty_thousandths, sm.unit_cost_centimes, sm.reason, sm.user_id,
                sm.batch_id, sm.ref_table, sm.ref_id, sm.occurred_at,
                SUM(sm.qty_thousandths) OVER (ORDER BY sm.occurred_at, sm.id) AS balance
           FROM stock_movements sm
          WHERE sm.product_id = ?
       )
       SELECT l.id, l.movement_type, l.qty_thousandths, l.balance, l.unit_cost_centimes, l.reason,
              u.name AS user_name, b.batch_code, b.expiry_date, l.ref_table, l.ref_id, l.occurred_at
         FROM ledger l
         LEFT JOIN users u ON u.id = l.user_id
         LEFT JOIN product_batches b ON b.id = l.batch_id
        ORDER BY l.occurred_at DESC, l.id DESC
        LIMIT ? OFFSET ?`,
    )
    .all(productId, limit, offset)
    .map(
      (r): StockMovementView => ({
        id: r.id,
        movementType: r.movement_type,
        qtyThousandths: r.qty_thousandths,
        balanceThousandths: r.balance,
        unitCostCentimes: options.canViewCost ? r.unit_cost_centimes : null,
        reason: r.reason,
        userName: r.user_name,
        batchCode: r.batch_code,
        expiryDate: r.expiry_date,
        refTable: r.ref_table,
        refId: r.ref_id,
        occurredAt: r.occurred_at,
      }),
    );

  const total = ctx.db.prepare<[string], { c: number }>('SELECT COUNT(*) AS c FROM stock_movements WHERE product_id = ?').get(productId)?.c ?? 0;

  const batches = ctx.db
    .prepare<[string], { id: string; batch_code: string | null; expiry_date: string | null; qty_thousandths: number; cost_centimes: number; received_at: string }>(
      `SELECT id, batch_code, expiry_date, qty_thousandths, cost_centimes, received_at
         FROM product_batches
        WHERE product_id = ? AND deleted_at IS NULL
        ORDER BY (expiry_date IS NULL), expiry_date, received_at`,
    )
    .all(productId)
    .map(
      (b): BatchView => ({
        id: b.id,
        batchCode: b.batch_code,
        expiryDate: b.expiry_date,
        qtyThousandths: b.qty_thousandths,
        costCentimes: options.canViewCost ? b.cost_centimes : null,
        receivedAt: b.received_at,
      }),
    );

  void storeId;
  return { product, balanceThousandths: stockOf(ctx, productId), batches, movements, totalMovements: total };
}

// ── Alerts ──────────────────────────────────────────────────────────────────

interface AlertRow {
  product_id: string;
  name_ar: string;
  name_fr: string | null;
  unit: UnitCode;
  stock: number;
  min_stock: number;
  batch_id?: string | null;
  batch_code?: string | null;
  expiry_date?: string | null;
  batch_qty?: number | null;
}

const KIND_ORDER: Record<StockAlertKind, number> = { expired: 0, negative: 1, out: 2, expiring: 3, low: 4 };

/**
 * Everything the shopkeeper should look at today: expired and soon-to-expire
 * batches that still hold stock, negative stock (a recording error), items that
 * ran out, and items under their minimum.
 */
export function stockAlerts(ctx: AppContext, options: { limit?: number } = {}): StockAlertSummary {
  const storeId = requireStoreId(ctx);
  const settings = readSettings(ctx.db);
  const today = businessDate(ctx.now(), settings.dayStartHour);
  const horizon = addDays(today, settings.expiryWarningDays);
  const alerts: StockAlert[] = [];

  const toAlert = (kind: StockAlertKind, r: AlertRow): StockAlert => ({
    kind,
    productId: r.product_id,
    nameAr: r.name_ar,
    nameFr: r.name_fr,
    unit: r.unit,
    stockThousandths: r.stock,
    minStockThousandths: r.min_stock,
    batchId: r.batch_id ?? null,
    batchCode: r.batch_code ?? null,
    expiryDate: r.expiry_date ?? null,
    batchQtyThousandths: r.batch_qty ?? null,
    daysToExpiry: r.expiry_date === undefined || r.expiry_date === null ? null : daysBetween(today, r.expiry_date),
  });

  const expiryRows = ctx.db
    .prepare<[string, string], AlertRow>(
      `SELECT p.id AS product_id, p.name_ar, p.name_fr, p.unit, COALESCE(ps.qty_thousandths, 0) AS stock,
              p.min_stock_thousandths AS min_stock, b.id AS batch_id, b.batch_code, b.expiry_date,
              b.qty_thousandths AS batch_qty
         FROM product_batches b
         JOIN products p ON p.id = b.product_id
         LEFT JOIN product_stock ps ON ps.product_id = p.id
        WHERE p.store_id = ? AND p.deleted_at IS NULL AND p.active = 1 AND p.track_stock = 1
          AND b.deleted_at IS NULL AND b.qty_thousandths > 0
          AND b.expiry_date IS NOT NULL AND b.expiry_date <= ?
        ORDER BY b.expiry_date`,
    )
    .all(storeId, horizon);
  for (const r of expiryRows) {
    alerts.push(toAlert((r.expiry_date as string) < today ? 'expired' : 'expiring', r));
  }

  const levelRows = ctx.db
    .prepare<[string], AlertRow>(
      `SELECT p.id AS product_id, p.name_ar, p.name_fr, p.unit, COALESCE(ps.qty_thousandths, 0) AS stock,
              p.min_stock_thousandths AS min_stock
         FROM products p
         LEFT JOIN product_stock ps ON ps.product_id = p.id
        WHERE p.store_id = ? AND p.deleted_at IS NULL AND p.active = 1 AND p.track_stock = 1
          AND (COALESCE(ps.qty_thousandths, 0) < 0
               OR (p.min_stock_thousandths > 0 AND COALESCE(ps.qty_thousandths, 0) <= p.min_stock_thousandths))
        ORDER BY COALESCE(ps.qty_thousandths, 0), p.name_ar`,
    )
    .all(storeId);
  for (const r of levelRows) {
    alerts.push(toAlert(r.stock < 0 ? 'negative' : r.stock === 0 ? 'out' : 'low', r));
  }

  const counts: Record<StockAlertKind, number> = { expired: 0, expiring: 0, negative: 0, out: 0, low: 0 };
  for (const a of alerts) counts[a.kind] += 1;
  alerts.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.expiryDate ?? '').localeCompare(b.expiryDate ?? '') || a.stockThousandths - b.stockThousandths);

  return { alerts: options.limit === undefined ? alerts : alerts.slice(0, options.limit), counts };
}
