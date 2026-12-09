import {
  AppError,
  mulDivRound,
  uuidv7,
  type StocktakeDetail,
  type StocktakeLineView,
  type StocktakeSummary,
  type UnitCode,
} from '@grocerypos/shared';
import { withTransaction } from '../db/connection.js';
import { AUDIT_ACTIONS, writeAudit } from './audit.service.js';
import { requireStoreId, type AppContext } from './context.js';
import { enqueue } from './outbox.service.js';
import { assertQtyForUnit, recordMovement, stockOf, type Actor } from './stock.service.js';
import { assertInt, assertText, fail, MAX_QTY_THOUSANDTHS } from './validate.js';

/**
 * Stock-take (جرد).
 *
 * The shelf is counted product by product. Each count records the system
 * quantity AT THAT MOMENT next to what was counted, so the variance is exact
 * even if the till keeps selling during the count. Applying the stock-take
 * writes one `adjustment` per variance, ledger-style — it never overwrites the
 * stock number (sales after the count are not lost).
 */

interface TakeRow {
  id: string;
  label: string | null;
  status: 'open' | 'applied' | 'cancelled';
  started_at: string;
  applied_at: string | null;
}

interface LineRow {
  id: string;
  product_id: string;
  name_ar: string;
  name_fr: string | null;
  unit: UnitCode;
  system_qty_thousandths: number;
  counted_qty_thousandths: number | null;
  variance_thousandths: number | null;
  unit_cost_centimes: number;
  note: string | null;
}

function summarise(ctx: AppContext, take: TakeRow, canViewCost: boolean): StocktakeSummary {
  const lines = ctx.db
    .prepare<[string], { variance: number; cost: number }>(
      `SELECT variance_thousandths AS variance, unit_cost_centimes AS cost
         FROM stocktake_lines
        WHERE stocktake_id = ? AND counted_qty_thousandths IS NOT NULL AND deleted_at IS NULL`,
    )
    .all(take.id);
  // Same rounding as `applyStocktake`, so the preview equals what gets booked.
  let value = 0;
  let variances = 0;
  for (const l of lines) {
    if (l.variance !== 0) variances += 1;
    value += mulDivRound(l.cost, l.variance, 1000);
  }
  return {
    id: take.id,
    label: take.label,
    status: take.status,
    startedAt: take.started_at,
    appliedAt: take.applied_at,
    countedLines: lines.length,
    varianceLines: variances,
    varianceValueCentimes: canViewCost ? value : null,
  };
}

function loadTake(ctx: AppContext, id: string): TakeRow {
  const storeId = requireStoreId(ctx);
  const row = ctx.db
    .prepare<[string, string], TakeRow>(
      'SELECT id, label, status, started_at, applied_at FROM stocktakes WHERE id = ? AND store_id = ? AND deleted_at IS NULL',
    )
    .get(id, storeId);
  if (row === undefined) throw AppError.notFound('Stocktake', id);
  return row;
}

function requireOpen(take: TakeRow): void {
  if (take.status !== 'open') {
    throw new AppError('CONFLICT', `stock-take is ${take.status}`, { messageKey: 'stocktake.error.not_open' });
  }
}

export function listStocktakes(ctx: AppContext, canViewCost: boolean): StocktakeSummary[] {
  const storeId = requireStoreId(ctx);
  return ctx.db
    .prepare<[string], TakeRow>(
      `SELECT id, label, status, started_at, applied_at FROM stocktakes
        WHERE store_id = ? AND deleted_at IS NULL ORDER BY started_at DESC, id DESC LIMIT 100`,
    )
    .all(storeId)
    .map((t) => summarise(ctx, t, canViewCost));
}

export function startStocktake(ctx: AppContext, input: { label?: string | null }, actor: Actor): StocktakeSummary {
  const storeId = requireStoreId(ctx);
  const label = assertText(input.label, 'label', { required: false, max: 80 });
  const now = ctx.now();
  const id = uuidv7();

  return withTransaction(ctx.db, () => {
    const open = ctx.db
      .prepare<[string], { id: string }>("SELECT id FROM stocktakes WHERE store_id = ? AND status = 'open' AND deleted_at IS NULL")
      .get(storeId);
    if (open !== undefined) {
      throw new AppError('CONFLICT', 'a stock-take is already open', {
        messageKey: 'stocktake.error.already_open',
        details: { stocktakeId: open.id },
      });
    }
    if (actor.userId === null) throw new AppError('NOT_AUTHENTICATED', 'a user is required to start a stock-take');
    const row = {
      id,
      store_id: storeId,
      device_id: ctx.deviceId,
      user_id: actor.userId,
      label,
      status: 'open',
      started_at: now,
      applied_at: null,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    ctx.db
      .prepare(
        `INSERT INTO stocktakes (id, store_id, device_id, user_id, label, status, started_at, applied_at, created_at, updated_at, deleted_at)
         VALUES (@id, @store_id, @device_id, @user_id, @label, @status, @started_at, @applied_at, @created_at, @updated_at, @deleted_at)`,
      )
      .run(row);
    enqueue(ctx.db, { table: 'stocktakes', rowId: id, op: 'insert', payload: row, storeId, deviceId: ctx.deviceId }, now);
    writeAudit(ctx, {
      action: AUDIT_ACTIONS.stocktakeStarted,
      userId: actor.userId,
      userName: actor.userName,
      entityTable: 'stocktakes',
      entityId: id,
      metadata: { label },
    });
    return summarise(ctx, loadTake(ctx, id), true);
  });
}

export function getStocktake(ctx: AppContext, id: string, canViewCost: boolean): StocktakeDetail {
  const take = loadTake(ctx, id);
  const lines = ctx.db
    .prepare<[string], LineRow>(
      `SELECT l.id, l.product_id, p.name_ar, p.name_fr, p.unit, l.system_qty_thousandths, l.counted_qty_thousandths,
              l.variance_thousandths, l.unit_cost_centimes, l.note
         FROM stocktake_lines l JOIN products p ON p.id = l.product_id
        WHERE l.stocktake_id = ? AND l.deleted_at IS NULL
        ORDER BY l.updated_at DESC, l.id DESC`,
    )
    .all(id)
    .map(
      (l): StocktakeLineView => ({
        id: l.id,
        productId: l.product_id,
        nameAr: l.name_ar,
        nameFr: l.name_fr,
        unit: l.unit,
        systemQtyThousandths: l.system_qty_thousandths,
        countedQtyThousandths: l.counted_qty_thousandths,
        varianceThousandths: l.variance_thousandths,
        varianceValueCentimes:
          canViewCost && l.variance_thousandths !== null ? mulDivRound(l.unit_cost_centimes, l.variance_thousandths, 1000) : null,
        note: l.note,
      }),
    );
  return { ...summarise(ctx, take, canViewCost), lines };
}

export interface CountInput {
  stocktakeId: string;
  productId: string;
  countedQtyThousandths: number;
  note?: string | null;
}

/** Records (or corrects) the counted quantity of one product. */
export function countProduct(ctx: AppContext, input: CountInput): StocktakeLineView {
  const storeId = requireStoreId(ctx);
  assertInt(input.countedQtyThousandths, 'counted', { min: 0, max: MAX_QTY_THOUSANDTHS, messageKey: 'stock.error.bad_qty' });
  const note = assertText(input.note, 'note', { required: false, max: 200 });
  const now = ctx.now();

  return withTransaction(ctx.db, () => {
    requireOpen(loadTake(ctx, input.stocktakeId));
    const product = ctx.db
      .prepare<[string, string], { unit: UnitCode; avg_cost_centimes: number; track_stock: number }>(
        'SELECT unit, avg_cost_centimes, track_stock FROM products WHERE id = ? AND store_id = ? AND deleted_at IS NULL',
      )
      .get(input.productId, storeId);
    if (product === undefined) throw AppError.notFound('Product', input.productId);
    if (product.track_stock !== 1) fail('stock.error.not_tracked', 'this product does not track stock');
    assertQtyForUnit(product.unit, input.countedQtyThousandths, 'counted');

    const system = stockOf(ctx, input.productId);
    const variance = input.countedQtyThousandths - system;

    const existing = ctx.db
      .prepare<[string, string], { id: string }>('SELECT id FROM stocktake_lines WHERE stocktake_id = ? AND product_id = ? AND deleted_at IS NULL')
      .get(input.stocktakeId, input.productId);

    let lineId: string;
    if (existing === undefined) {
      lineId = uuidv7();
      const row = {
        id: lineId,
        store_id: storeId,
        device_id: ctx.deviceId,
        stocktake_id: input.stocktakeId,
        product_id: input.productId,
        system_qty_thousandths: system,
        counted_qty_thousandths: input.countedQtyThousandths,
        variance_thousandths: variance,
        unit_cost_centimes: product.avg_cost_centimes,
        note,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      };
      ctx.db
        .prepare(
          `INSERT INTO stocktake_lines (id, store_id, device_id, stocktake_id, product_id, system_qty_thousandths, counted_qty_thousandths,
                                        variance_thousandths, unit_cost_centimes, note, created_at, updated_at, deleted_at)
           VALUES (@id, @store_id, @device_id, @stocktake_id, @product_id, @system_qty_thousandths, @counted_qty_thousandths,
                   @variance_thousandths, @unit_cost_centimes, @note, @created_at, @updated_at, @deleted_at)`,
        )
        .run(row);
      enqueue(ctx.db, { table: 'stocktake_lines', rowId: lineId, op: 'insert', payload: row, storeId, deviceId: ctx.deviceId }, now);
    } else {
      lineId = existing.id;
      const row = {
        id: lineId,
        system_qty_thousandths: system,
        counted_qty_thousandths: input.countedQtyThousandths,
        variance_thousandths: variance,
        unit_cost_centimes: product.avg_cost_centimes,
        note,
        updated_at: now,
      };
      ctx.db
        .prepare(
          `UPDATE stocktake_lines SET system_qty_thousandths=@system_qty_thousandths, counted_qty_thousandths=@counted_qty_thousandths,
                  variance_thousandths=@variance_thousandths, unit_cost_centimes=@unit_cost_centimes, note=@note, updated_at=@updated_at
            WHERE id=@id`,
        )
        .run(row);
      enqueue(ctx.db, { table: 'stocktake_lines', rowId: lineId, op: 'update', payload: { ...row, store_id: storeId }, storeId, deviceId: ctx.deviceId }, now);
    }

    const detail = getStocktake(ctx, input.stocktakeId, true).lines.find((l) => l.id === lineId);
    if (detail === undefined) throw AppError.notFound('StocktakeLine', lineId);
    return detail;
  });
}

/** Removes a count (the product goes back to "not counted"). */
export function clearCount(ctx: AppContext, stocktakeId: string, productId: string): void {
  const storeId = requireStoreId(ctx);
  const now = ctx.now();
  withTransaction(ctx.db, () => {
    requireOpen(loadTake(ctx, stocktakeId));
    const line = ctx.db
      .prepare<[string, string], { id: string }>('SELECT id FROM stocktake_lines WHERE stocktake_id = ? AND product_id = ? AND deleted_at IS NULL')
      .get(stocktakeId, productId);
    if (line === undefined) return;
    ctx.db.prepare('UPDATE stocktake_lines SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, line.id);
    enqueue(ctx.db, { table: 'stocktake_lines', rowId: line.id, op: 'delete', payload: { id: line.id, store_id: storeId, deleted_at: now }, storeId, deviceId: ctx.deviceId }, now);
  });
}

export interface ApplyResult {
  adjustedProducts: number;
  unchangedProducts: number;
  /** Net value of the corrections at average cost (centimes, signed). */
  netValueCentimes: number;
}

/** Turns every non-zero variance into a ledger adjustment, then closes the stock-take. All or nothing. */
export function applyStocktake(ctx: AppContext, id: string, actor: Actor): ApplyResult {
  const storeId = requireStoreId(ctx);
  const now = ctx.now();

  return withTransaction(ctx.db, () => {
    const take = loadTake(ctx, id);
    requireOpen(take);

    const lines = ctx.db
      .prepare<[string], { id: string; product_id: string; variance_thousandths: number; unit_cost_centimes: number }>(
        `SELECT id, product_id, variance_thousandths, unit_cost_centimes FROM stocktake_lines
          WHERE stocktake_id = ? AND counted_qty_thousandths IS NOT NULL AND deleted_at IS NULL`,
      )
      .all(id);

    let adjusted = 0;
    let unchanged = 0;
    let net = 0;
    for (const line of lines) {
      if (line.variance_thousandths === 0) {
        unchanged += 1;
        continue;
      }
      recordMovement(ctx, {
        productId: line.product_id,
        type: 'adjustment',
        qtyThousandths: line.variance_thousandths,
        unitCostCentimes: line.unit_cost_centimes,
        refTable: 'stocktake_lines',
        refId: line.id,
        reason: `stocktake${take.label === null ? '' : `: ${take.label}`}`,
        userId: actor.userId,
      });
      net += mulDivRound(line.unit_cost_centimes, line.variance_thousandths, 1000);
      adjusted += 1;
    }

    ctx.db.prepare("UPDATE stocktakes SET status = 'applied', applied_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
    enqueue(
      ctx.db,
      { table: 'stocktakes', rowId: id, op: 'update', payload: { id, store_id: storeId, status: 'applied', applied_at: now, updated_at: now }, storeId, deviceId: ctx.deviceId },
      now,
    );
    writeAudit(ctx, {
      action: AUDIT_ACTIONS.stocktakeApplied,
      userId: actor.userId,
      userName: actor.userName,
      entityTable: 'stocktakes',
      entityId: id,
      metadata: { label: take.label, adjustedProducts: adjusted, unchangedProducts: unchanged, netValueCentimes: net },
    });
    return { adjustedProducts: adjusted, unchangedProducts: unchanged, netValueCentimes: net };
  });
}

export function cancelStocktake(ctx: AppContext, id: string, actor: Actor): void {
  const storeId = requireStoreId(ctx);
  const now = ctx.now();
  withTransaction(ctx.db, () => {
    const take = loadTake(ctx, id);
    requireOpen(take);
    ctx.db.prepare("UPDATE stocktakes SET status = 'cancelled', updated_at = ? WHERE id = ?").run(now, id);
    enqueue(ctx.db, { table: 'stocktakes', rowId: id, op: 'update', payload: { id, store_id: storeId, status: 'cancelled', updated_at: now }, storeId, deviceId: ctx.deviceId }, now);
    writeAudit(ctx, {
      action: AUDIT_ACTIONS.stocktakeCancelled,
      userId: actor.userId,
      userName: actor.userName,
      entityTable: 'stocktakes',
      entityId: id,
      metadata: { label: take.label },
    });
  });
}
