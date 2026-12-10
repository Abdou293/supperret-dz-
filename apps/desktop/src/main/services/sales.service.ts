import {
  AppError,
  allocateProportionally,
  businessDate,
  isFractionalUnit,
  lineAmount,
  parseEmbeddedBarcode,
  priceCart,
  proportionalAmount,
  settlePayments,
  uuidv7,
  type AuthSession,
  type FinalizeSaleInput,
  type ReturnSaleInput,
  type SaleDetail,
  type SaleFilter,
  type SaleLineView,
  type SaleListItem,
  type SalePaymentView,
  type UnitCode,
  type VoidSaleInput,
} from '@grocerypos/shared';
import { withTransaction } from '../db/connection.js';
import { AUDIT_ACTIONS, writeAudit } from './audit.service.js';
import { can, requirePermission } from './auth.service.js';
import { requireStoreId, type AppContext } from './context.js';
import { baseColumns, insertSynced } from './rows.js';
import { recordCash, requireOpenShift } from './shifts.service.js';
import { assertMoneyField, assertText, fail } from './validate.js';
import { assertQtyForUnit, recordMovement } from './stock.service.js';
import { readSettings } from './settings.service.js';
import { nextCounter } from './store.service.js';

/**
 * Sales (§4.1, §3).
 *
 * `finalizeSale` is ONE atomic transaction: sale header, lines, payments, stock
 * movements, cash and credit ledgers, outbox rows and audit entries all commit
 * together or not at all. The server re-prices everything from the database;
 * the till's totals are never trusted.
 *
 * A sale is never edited. A void or a return is a NEW document with negative
 * quantities and amounts that points back at the original.
 */

export const MAX_SALE_LINES = 300;

interface ProductRow {
  id: string;
  name_ar: string;
  unit: UnitCode;
  price_centimes: number;
  cost_centimes: number;
  avg_cost_centimes: number;
  tax_bp: number;
  active: number;
  track_stock: number;
}

interface BatchRow {
  id: string;
  expiry_date: string | null;
  qty_thousandths: number;
}

interface Allocation {
  batchId: string | null;
  qty: number;
  expired: boolean;
}

function checkRequestId(id: unknown): string {
  if (typeof id !== 'string' || id.length < 8 || id.length > 64) fail('pos.error.bad_request_id', 'clientRequestId is required');
  return id;
}

function bpOf(discountCentimes: number, base: number): number {
  return base <= 0 ? 0 : Math.ceil((discountCentimes * 10_000) / base);
}

/** Checks a requested discount against what this user may give. */
function checkDiscount(session: AuthSession, kind: 'line' | 'total', bp: number, amount: number, base: number): void {
  requirePermission(session, kind === 'line' ? 'pos.discount_line' : 'pos.discount_total');
  const effectiveBp = bp > 0 ? bp : bpOf(amount, base);
  if (effectiveBp > session.maxDiscountBp) {
    throw new AppError('PERMISSION_DENIED', 'discount exceeds your limit', {
      messageKey: 'pos.error.discount_over_limit',
      details: { maxPercent: session.maxDiscountBp / 100 },
    });
  }
  const given = amount > 0 ? amount : Math.round((base * bp) / 10_000);
  if (session.maxDiscountCentimes > 0 && given > session.maxDiscountCentimes) {
    throw new AppError('PERMISSION_DENIED', 'discount exceeds your amount limit', { messageKey: 'pos.error.discount_over_limit_amount' });
  }
}

function allocateFefo(
  ctx: AppContext,
  product: ProductRow,
  qty: number,
  today: string,
  mayUseExpired: boolean,
): Allocation[] {
  if (product.track_stock !== 1) return [{ batchId: null, qty, expired: false }];
  const batches = ctx.db
    .prepare<[string], BatchRow>(
      `SELECT id, expiry_date, qty_thousandths FROM product_batches
        WHERE product_id = ? AND deleted_at IS NULL AND qty_thousandths > 0
        ORDER BY (expiry_date IS NULL), expiry_date, received_at, id`,
    )
    .all(product.id);
  const out: Allocation[] = [];
  let remaining = qty;
  let expiredAvailable = 0;
  let batched = 0;
  for (const b of batches) {
    batched += b.qty_thousandths;
    const expired = b.expiry_date !== null && b.expiry_date < today;
    if (expired && !mayUseExpired) {
      expiredAvailable += b.qty_thousandths;
      continue;
    }
    if (remaining === 0) continue;
    const take = Math.min(b.qty_thousandths, remaining);
    out.push({ batchId: b.id, qty: take, expired });
    remaining -= take;
  }
  if (remaining > 0) {
    // Whatever is left comes from stock that has no batch (or oversells: a sale is never blocked by the count).
    const onHand = ctx.db.prepare<[string], { q: number }>('SELECT qty_thousandths AS q FROM product_stock WHERE product_id = ?').get(product.id)?.q ?? 0;
    const unbatched = Math.max(onHand - batched, 0);
    if (expiredAvailable > 0 && remaining > unbatched) {
      throw new AppError('INSUFFICIENT_STOCK', 'only expired stock remains', {
        messageKey: 'pos.error.expired_stock',
        details: { name: product.name_ar },
      });
    }
    out.push({ batchId: null, qty: remaining, expired: false });
  }
  return out;
}

export function finalizeSale(ctx: AppContext, input: FinalizeSaleInput, session: AuthSession): SaleDetail {
  requirePermission(session, 'pos.sell');
  const storeId = requireStoreId(ctx);
  const requestId = checkRequestId(input.clientRequestId);
  if (!Array.isArray(input.lines) || input.lines.length === 0) fail('pos.error.empty_cart', 'the cart is empty');
  if (input.lines.length > MAX_SALE_LINES) fail('pos.error.too_many_lines', 'too many lines');
  const note = assertText(input.note, 'note', { required: false, max: 200 });

  return withTransaction(ctx.db, () => {
    const existing = ctx.db
      .prepare<[string, string], { id: string }>('SELECT id FROM sales WHERE store_id = ? AND request_id = ?')
      .get(storeId, requestId);
    if (existing !== undefined) return getSale(ctx, existing.id);

    const shift = requireOpenShift(ctx, session);
    const settings = readSettings(ctx.db);
    const now = ctx.now();
    const today = businessDate(now);
    const mayUseExpired = can(session, 'pos.sell_expired');

    // 1. Re-read every product; decide price per line.
    const products = new Map<string, ProductRow>();
    const cartLines = input.lines.map((line) => {
      let p = products.get(line.productId);
      if (p === undefined) {
        p = ctx.db
          .prepare<[string, string], ProductRow>(
            `SELECT id, name_ar, unit, price_centimes, cost_centimes, avg_cost_centimes, tax_bp, active, track_stock
               FROM products WHERE id = ? AND store_id = ? AND deleted_at IS NULL`,
          )
          .get(line.productId, storeId);
        if (p === undefined) throw AppError.notFound('Product', line.productId);
        products.set(p.id, p);
      }
      if (p.active !== 1) fail('pos.error.inactive_product', 'this product is not for sale', { name: p.name_ar });
      assertQtyForUnit(p.unit, line.qtyThousandths);

      let price = p.price_centimes;
      let overridden = false;
      if (line.unitPriceCentimes !== undefined && line.unitPriceCentimes !== p.price_centimes) {
        const asked = assertMoneyField(line.unitPriceCentimes, 'unitPrice');
        // A scale label that carries the price is a legitimate source, not an override.
        const label = line.barcodeUsed === null ? null : parseEmbeddedBarcode(line.barcodeUsed, settings.weighedBarcodePrefix);
        const fromLabel = label !== null && !isFractionalUnit(p.unit) && label.value * 100 === asked;
        if (!fromLabel) {
          requirePermission(session, 'pos.price_override');
          overridden = true;
        }
        price = asked;
      }
      return { line, product: p, price, overridden };
    });

    // 2. Discount permissions, then the arithmetic.
    for (const c of cartLines) {
      const d = c.line;
      if ((d.discountBp ?? 0) > 0 || (d.discountCentimes ?? 0) > 0) {
        checkDiscount(session, 'line', d.discountBp ?? 0, d.discountCentimes ?? 0, lineAmount(c.price, d.qtyThousandths));
      }
    }
    const preview = priceCart(
      cartLines.map((c) => ({
        unitPriceCentimes: c.price,
        qtyThousandths: c.line.qtyThousandths,
        taxBp: c.product.tax_bp,
        ...(c.line.discountBp === undefined ? {} : { discountBp: c.line.discountBp }),
        ...(c.line.discountCentimes === undefined ? {} : { discountCentimes: c.line.discountCentimes }),
      })),
      {},
    );
    const baseAfterLines = preview.subtotalCentimes - preview.lineDiscountCentimes;
    const hasDocDiscount = (input.discountBp ?? 0) > 0 || (input.discountCentimes ?? 0) > 0;
    if (hasDocDiscount) checkDiscount(session, 'total', input.discountBp ?? 0, input.discountCentimes ?? 0, baseAfterLines);
    const priced = priceCart(
      cartLines.map((c) => ({
        unitPriceCentimes: c.price,
        qtyThousandths: c.line.qtyThousandths,
        taxBp: c.product.tax_bp,
        ...(c.line.discountBp === undefined ? {} : { discountBp: c.line.discountBp }),
        ...(c.line.discountCentimes === undefined ? {} : { discountCentimes: c.line.discountCentimes }),
      })),
      {
        ...(input.discountBp === undefined ? {} : { bp: input.discountBp }),
        ...(input.discountCentimes === undefined ? {} : { centimes: input.discountCentimes }),
      },
    );

    // 3. Customer and credit.
    const payments = input.payments;
    const settlement = settlePayments(priced.totalCentimes, payments, settings.cashRoundingCentimes);
    let customerId: string | null = null;
    if (input.customerId !== undefined && input.customerId !== null) {
      const c = ctx.db
        .prepare<[string, string], { id: string; credit_limit_centimes: number; balance_centimes: number; active: number }>(
          'SELECT id, credit_limit_centimes, balance_centimes, active FROM customers WHERE id = ? AND store_id = ? AND deleted_at IS NULL',
        )
        .get(input.customerId, storeId);
      if (c === undefined || c.active !== 1) throw AppError.notFound('Customer', input.customerId);
      customerId = c.id;
      if (settlement.creditCentimes > 0) {
        if (c.credit_limit_centimes <= 0 || c.balance_centimes + settlement.creditCentimes > c.credit_limit_centimes) {
          throw new AppError('CREDIT_LIMIT_EXCEEDED', 'credit limit exceeded', {
            messageKey: 'pos.error.credit_limit',
            details: { limit: c.credit_limit_centimes, balance: c.balance_centimes },
          });
        }
      }
    }
    if (settlement.creditCentimes > 0) {
      requirePermission(session, 'pos.credit_sale');
      if (customerId === null) fail('pos.error.credit_needs_customer', 'a credit sale needs a customer');
    }

    // 4. Header.
    const saleId = uuidv7();
    const receiptNo = nextCounter(ctx.db, 'receipt_no', storeId);
    let costTotal = 0;
    const lineRows: (Record<string, unknown> & { id: string })[] = [];
    const movements: { productId: string; batchId: string | null; qty: number; cost: number }[] = [];
    const expiredSold: { name: string; qty: number }[] = [];
    let lineNo = 0;

    cartLines.forEach((c, i) => {
      const pl = priced.lines[i];
      if (pl === undefined) return;
      const unitCost = c.product.avg_cost_centimes > 0 ? c.product.avg_cost_centimes : c.product.cost_centimes;
      const allocations = allocateFefo(ctx, c.product, c.line.qtyThousandths, today, mayUseExpired);
      const weights = allocations.map((a) => a.qty);
      const grossParts = allocateProportionally(pl.grossCentimes, weights);
      const discountParts = allocateProportionally(pl.discountCentimes + pl.docDiscountCentimes, weights);
      const taxParts = allocateProportionally(pl.taxCentimes, weights);
      allocations.forEach((a, k) => {
        lineNo += 1;
        const gross = grossParts[k] ?? 0;
        const discount = discountParts[k] ?? 0;
        const id = uuidv7();
        lineRows.push({
          ...baseColumns(ctx, id),
          sale_id: saleId,
          line_no: lineNo,
          product_id: c.product.id,
          batch_id: a.batchId,
          product_name: c.product.name_ar,
          unit: c.product.unit,
          barcode_used: c.line.barcodeUsed,
          qty_thousandths: a.qty,
          unit_price_centimes: c.price,
          unit_cost_centimes: unitCost,
          gross_centimes: gross,
          discount_centimes: discount,
          discount_bp: c.line.discountBp ?? 0,
          tax_bp: c.product.tax_bp,
          tax_centimes: taxParts[k] ?? 0,
          line_total_centimes: gross - discount,
          price_overridden: c.overridden ? 1 : 0,
          original_line_id: null,
        });
        costTotal += lineAmount(unitCost, a.qty);
        if (c.product.track_stock === 1) movements.push({ productId: c.product.id, batchId: a.batchId, qty: a.qty, cost: unitCost });
        if (a.expired) expiredSold.push({ name: c.product.name_ar, qty: a.qty });
      });
    });

    insertSynced(ctx, 'sales', {
      ...baseColumns(ctx, saleId),
      receipt_no: receiptNo,
      doc_type: 'sale',
      original_sale_id: null,
      customer_id: customerId,
      user_id: session.userId,
      shift_id: shift.id,
      subtotal_centimes: priced.subtotalCentimes,
      line_discount_centimes: priced.lineDiscountCentimes,
      discount_centimes: priced.docDiscountCentimes,
      discount_bp: input.discountBp ?? 0,
      tax_centimes: priced.taxCentimes,
      rounding_centimes: settlement.roundingCentimes,
      total_centimes: settlement.dueCentimes,
      paid_centimes: settlement.paidCentimes,
      change_centimes: settlement.changeCentimes,
      credit_centimes: settlement.creditCentimes,
      cost_centimes: costTotal,
      item_count: lineRows.length,
      note,
      reason: null,
      occurred_at: now,
      request_id: requestId,
    });
    for (const row of lineRows) insertSynced(ctx, 'sale_lines', row);

    // 5. Payments (change is attached to the first cash payment).
    let changeLeft = settlement.changeCentimes;
    let cashNet = 0;
    for (const p of payments) {
      if (p.amountCentimes === 0 && payments.length > 1) continue;
      const isCash = p.method === 'cash';
      const change = isCash ? changeLeft : 0;
      if (isCash) changeLeft = 0;
      insertSynced(ctx, 'sale_payments', {
        ...baseColumns(ctx, uuidv7()),
        sale_id: saleId,
        method: p.method,
        amount_centimes: p.amountCentimes,
        received_centimes: isCash ? (p.receivedCentimes ?? p.amountCentimes) : 0,
        change_centimes: change,
        reference: assertText(p.reference ?? null, 'reference', { required: false, max: 60 }),
      });
      if (isCash) cashNet += p.amountCentimes;
    }
    if (cashNet > 0) {
      recordCash(ctx, { shiftId: shift.id, userId: session.userId, direction: 'in', category: 'sale_cash', amount: cashNet, reason: null, refTable: 'sales', refId: saleId });
    }

    // 6. Stock ledger.
    for (const m of movements) {
      recordMovement(ctx, {
        productId: m.productId,
        type: 'sale_out',
        qtyThousandths: -m.qty,
        batchId: m.batchId,
        unitCostCentimes: m.cost,
        refTable: 'sales',
        refId: saleId,
        userId: session.userId,
        occurredAt: now,
      });
    }

    // 7. Customer account.
    if (customerId !== null && settlement.creditCentimes > 0) addCustomerEntry(ctx, customerId, 'credit_sale', settlement.creditCentimes, saleId, session.userId, null);

    // 8. Audit trail for the things an owner wants to see.
    const discountTotal = priced.lineDiscountCentimes + priced.docDiscountCentimes;
    if (discountTotal > 0) {
      writeAudit(ctx, { action: AUDIT_ACTIONS.discountGiven, userId: session.userId, userName: session.userName, entityTable: 'sales', entityId: saleId, metadata: { receiptNo, discountCentimes: discountTotal } });
    }
    for (const c of cartLines) {
      if (c.overridden) {
        writeAudit(ctx, {
          action: AUDIT_ACTIONS.priceOverridden,
          userId: session.userId,
          userName: session.userName,
          entityTable: 'sales',
          entityId: saleId,
          metadata: { receiptNo, product: c.product.name_ar, catalogPriceCentimes: c.product.price_centimes, soldPriceCentimes: c.price },
        });
      }
    }
    for (const e of expiredSold) {
      writeAudit(ctx, { action: AUDIT_ACTIONS.expiredSold, userId: session.userId, userName: session.userName, entityTable: 'sales', entityId: saleId, metadata: { receiptNo, product: e.name, qtyThousandths: e.qty } });
    }

    return getSale(ctx, saleId);
  });
}

/** Appends to the customer ledger and refreshes the cached balance. */
export function addCustomerEntry(
  ctx: AppContext,
  customerId: string,
  type: 'credit_sale' | 'payment' | 'refund' | 'adjustment' | 'write_off' | 'opening',
  amount: number,
  saleId: string | null,
  userId: string | null,
  note: string | null,
): void {
  insertSynced(ctx, 'customer_ledger', {
    ...baseColumns(ctx, uuidv7()),
    customer_id: customerId,
    entry_type: type,
    amount_centimes: amount,
    ref_table: saleId === null ? null : 'sales',
    ref_id: saleId,
    user_id: userId,
    note,
    occurred_at: ctx.now(),
  });
  // The balance is a cache of SUM(ledger); it is not synced (the cloud sums the ledger itself).
  ctx.db.prepare('UPDATE customers SET balance_centimes = balance_centimes + ?, updated_at = ? WHERE id = ?').run(amount, ctx.now(), customerId);
}

// ── Reading ────────────────────────────────────────────────────────────────

interface SaleRow {
  id: string;
  receipt_no: number;
  doc_type: 'sale' | 'return' | 'void';
  original_sale_id: string | null;
  user_name: string | null;
  customer_id: string | null;
  customer_name: string | null;
  shift_id: string | null;
  subtotal_centimes: number;
  line_discount_centimes: number;
  discount_centimes: number;
  tax_centimes: number;
  rounding_centimes: number;
  total_centimes: number;
  paid_centimes: number;
  change_centimes: number;
  credit_centimes: number;
  item_count: number;
  note: string | null;
  reason: string | null;
  occurred_at: string;
}

const SALE_SQL = `SELECT s.id, s.receipt_no, s.doc_type, s.original_sale_id, u.name AS user_name, s.customer_id, c.name AS customer_name,
                         s.shift_id, s.subtotal_centimes, s.line_discount_centimes, s.discount_centimes, s.tax_centimes,
                         s.rounding_centimes, s.total_centimes, s.paid_centimes, s.change_centimes, s.credit_centimes,
                         s.item_count, s.note, s.reason, s.occurred_at
                    FROM sales s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id`;

const toListItem = (r: SaleRow): SaleListItem => ({
  id: r.id,
  receiptNo: r.receipt_no,
  docType: r.doc_type,
  originalSaleId: r.original_sale_id,
  userName: r.user_name,
  customerName: r.customer_name,
  totalCentimes: r.total_centimes,
  creditCentimes: r.credit_centimes,
  itemCount: r.item_count,
  occurredAt: r.occurred_at,
});

export function getSale(ctx: AppContext, id: string): SaleDetail {
  const r = ctx.db.prepare<[string, string], SaleRow>(`${SALE_SQL} WHERE s.id = ? AND s.store_id = ?`).get(id, requireStoreId(ctx));
  if (r === undefined) throw AppError.notFound('Sale', id);

  const lines = ctx.db
    .prepare<[string], Record<string, unknown>>(
      `SELECT l.*, COALESCE((SELECT -SUM(r.qty_thousandths) FROM sale_lines r WHERE r.original_line_id = l.id), 0) AS returned
         FROM sale_lines l WHERE l.sale_id = ? ORDER BY l.line_no`,
    )
    .all(id)
    .map((l): SaleLineView => ({
      id: String(l.id),
      lineNo: Number(l.line_no),
      productId: String(l.product_id),
      batchId: (l.batch_id as string | null) ?? null,
      productName: String(l.product_name),
      unit: String(l.unit),
      barcodeUsed: (l.barcode_used as string | null) ?? null,
      qtyThousandths: Number(l.qty_thousandths),
      unitPriceCentimes: Number(l.unit_price_centimes),
      grossCentimes: Number(l.gross_centimes),
      discountCentimes: Number(l.discount_centimes),
      taxBp: Number(l.tax_bp),
      taxCentimes: Number(l.tax_centimes),
      lineTotalCentimes: Number(l.line_total_centimes),
      priceOverridden: Number(l.price_overridden) === 1,
      returnedQtyThousandths: Number(l.returned),
    }));
  const payments = ctx.db
    .prepare<[string], Record<string, unknown>>('SELECT * FROM sale_payments WHERE sale_id = ? ORDER BY created_at, id')
    .all(id)
    .map((p): SalePaymentView => ({
      id: String(p.id),
      method: String(p.method),
      amountCentimes: Number(p.amount_centimes),
      receivedCentimes: Number(p.received_centimes),
      changeCentimes: Number(p.change_centimes),
      reference: (p.reference as string | null) ?? null,
    }));
  const refs = ctx.db
    .prepare<[string], { receipt_no: number; doc_type: string }>('SELECT receipt_no, doc_type FROM sales WHERE original_sale_id = ? ORDER BY receipt_no')
    .all(id);

  return {
    ...toListItem(r),
    shiftId: r.shift_id,
    subtotalCentimes: r.subtotal_centimes,
    lineDiscountCentimes: r.line_discount_centimes,
    discountCentimes: r.discount_centimes,
    taxCentimes: r.tax_centimes,
    roundingCentimes: r.rounding_centimes,
    paidCentimes: r.paid_centimes,
    changeCentimes: r.change_centimes,
    note: r.note,
    reason: r.reason,
    customerId: r.customer_id,
    lines,
    payments,
    voidedByReceiptNo: refs.find((x) => x.doc_type === 'void')?.receipt_no ?? null,
    returnReceiptNos: refs.filter((x) => x.doc_type === 'return').map((x) => x.receipt_no),
  };
}

export function listSales(ctx: AppContext, filter: SaleFilter, session: AuthSession): SaleListItem[] {
  const where = ['s.store_id = ?', 's.deleted_at IS NULL'];
  const args: (string | number)[] = [requireStoreId(ctx)];
  if (filter.receiptNo !== undefined) {
    where.push('s.receipt_no = ?');
    args.push(filter.receiptNo);
  }
  if (filter.shiftId !== undefined) {
    where.push('s.shift_id = ?');
    args.push(filter.shiftId);
  }
  if (filter.from !== undefined) {
    where.push('s.occurred_at >= ?');
    args.push(filter.from);
  }
  if (filter.to !== undefined) {
    where.push('s.occurred_at < ?');
    args.push(filter.to);
  }
  // A cashier sees their own receipts; managers (who can see other shifts) see all.
  if (!can(session, 'shift.view_others')) {
    where.push('s.user_id = ?');
    args.push(session.userId);
  }
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
  args.push(limit);
  return ctx.db
    .prepare<(string | number)[], SaleRow>(`${SALE_SQL} WHERE ${where.join(' AND ')} ORDER BY s.occurred_at DESC, s.receipt_no DESC LIMIT ?`)
    .all(...args)
    .map(toListItem);
}

// ── Returns and voids ──────────────────────────────────────────────────────

interface OrigLine {
  id: string;
  line_no: number;
  product_id: string;
  batch_id: string | null;
  product_name: string;
  unit: string;
  barcode_used: string | null;
  qty_thousandths: number;
  unit_price_centimes: number;
  unit_cost_centimes: number;
  gross_centimes: number;
  discount_centimes: number;
  discount_bp: number;
  tax_bp: number;
  tax_centimes: number;
  price_overridden: number;
}

interface ReversalPlan {
  kind: 'return' | 'void';
  saleId: string;
  requestId: string;
  reason: string;
  refundMethod: 'cash' | 'card';
  lines: { qty: number; orig: OrigLine }[];
}

function reverse(ctx: AppContext, plan: ReversalPlan, session: AuthSession): SaleDetail {
  const storeId = requireStoreId(ctx);
  return withTransaction(ctx.db, () => {
    const dup = ctx.db.prepare<[string, string], { id: string }>('SELECT id FROM sales WHERE store_id = ? AND request_id = ?').get(storeId, plan.requestId);
    if (dup !== undefined) return getSale(ctx, dup.id);

    const original = ctx.db
      .prepare<[string, string], { id: string; doc_type: string; customer_id: string | null; total_centimes: number; rounding_centimes: number; credit_centimes: number; receipt_no: number }>(
        'SELECT id, doc_type, customer_id, total_centimes, rounding_centimes, credit_centimes, receipt_no FROM sales WHERE id = ? AND store_id = ?',
      )
      .get(plan.saleId, storeId);
    if (original === undefined) throw AppError.notFound('Sale', plan.saleId);
    if (original.doc_type !== 'sale') fail('pos.error.not_a_sale', 'only a sale can be returned or voided');
    const refs = ctx.db.prepare<[string], { doc_type: string }>('SELECT doc_type FROM sales WHERE original_sale_id = ?').all(plan.saleId);
    if (refs.some((x) => x.doc_type === 'void')) throw new AppError('SALE_FINALIZED', 'already voided', { messageKey: 'pos.error.already_voided' });
    if (plan.kind === 'void' && refs.length > 0) throw new AppError('SALE_FINALIZED', 'has returns', { messageKey: 'pos.error.has_returns' });

    const shift = requireOpenShift(ctx, session);
    const now = ctx.now();
    const receiptNo = nextCounter(ctx.db, 'receipt_no', storeId);
    const reversalId = uuidv7();

    let gross = 0;
    let discount = 0;
    let tax = 0;
    let cost = 0;
    const rows: (Record<string, unknown> & { id: string })[] = [];
    const stock: { productId: string; batchId: string | null; qty: number; cost: number }[] = [];
    let lineNo = 0;
    for (const { qty, orig } of plan.lines) {
      if (!Number.isInteger(qty) || qty <= 0) fail('pos.error.bad_qty', 'return quantity must be positive');
      const done = ctx.db
        .prepare<[string], { q: number | null; g: number | null; d: number | null; t: number | null }>(
          `SELECT -SUM(qty_thousandths) AS q, -SUM(gross_centimes) AS g, -SUM(discount_centimes) AS d, -SUM(tax_centimes) AS t
             FROM sale_lines WHERE original_line_id = ?`,
        )
        .get(orig.id) ?? { q: 0, g: 0, d: 0, t: 0 };
      const left = orig.qty_thousandths - (done.q ?? 0);
      if (qty > left) fail('pos.error.return_exceeds', 'cannot return more than was sold', { name: orig.product_name });
      const last = qty === left;
      const g = last ? orig.gross_centimes - (done.g ?? 0) : proportionalAmount(orig.gross_centimes, qty, orig.qty_thousandths);
      const d = last ? orig.discount_centimes - (done.d ?? 0) : proportionalAmount(orig.discount_centimes, qty, orig.qty_thousandths);
      const t = last ? orig.tax_centimes - (done.t ?? 0) : proportionalAmount(orig.tax_centimes, qty, orig.qty_thousandths);
      lineNo += 1;
      gross += g;
      discount += d;
      tax += t;
      cost += lineAmount(orig.unit_cost_centimes, qty);
      rows.push({
        ...baseColumns(ctx, uuidv7()),
        sale_id: reversalId,
        line_no: lineNo,
        product_id: orig.product_id,
        batch_id: orig.batch_id,
        product_name: orig.product_name,
        unit: orig.unit,
        barcode_used: orig.barcode_used,
        qty_thousandths: -qty,
        unit_price_centimes: orig.unit_price_centimes,
        unit_cost_centimes: orig.unit_cost_centimes,
        gross_centimes: -g,
        discount_centimes: -d,
        discount_bp: orig.discount_bp,
        tax_bp: orig.tax_bp,
        tax_centimes: -t,
        line_total_centimes: -(g - d),
        price_overridden: orig.price_overridden,
        original_line_id: orig.id,
      });
      stock.push({ productId: orig.product_id, batchId: orig.batch_id, qty, cost: orig.unit_cost_centimes });
    }

    const rounding = plan.kind === 'void' ? -original.rounding_centimes : 0;
    const total = plan.kind === 'void' ? -original.total_centimes : -(gross - discount);
    const refund = -total; // positive amount handed back / written off the account

    // Which part of the refund reduces the customer's debt, which is paid out.
    let creditPart = 0;
    const payRows: { method: 'cash' | 'card' | 'credit'; amount: number }[] = [];
    if (plan.kind === 'void') {
      const origPays = ctx.db
        .prepare<[string], { method: string; amount_centimes: number }>('SELECT method, amount_centimes FROM sale_payments WHERE sale_id = ?')
        .all(plan.saleId);
      for (const p of origPays) {
        if (p.amount_centimes === 0) continue;
        const m = p.method === 'cash' || p.method === 'card' || p.method === 'credit' ? p.method : 'card';
        payRows.push({ method: m, amount: p.amount_centimes });
        if (m === 'credit') creditPart += p.amount_centimes;
      }
    } else {
      const creditDone =
        ctx.db
          .prepare<[string], { s: number | null }>(
            `SELECT -SUM(p.amount_centimes) AS s FROM sale_payments p JOIN sales x ON x.id = p.sale_id
              WHERE x.original_sale_id = ? AND x.doc_type = 'return' AND p.method = 'credit'`,
          )
          .get(plan.saleId)?.s ?? 0;
      creditPart = Math.min(refund, Math.max(original.credit_centimes - creditDone, 0));
      if (creditPart > 0) payRows.push({ method: 'credit', amount: creditPart });
      if (refund - creditPart > 0) payRows.push({ method: plan.refundMethod, amount: refund - creditPart });
    }
    const paidOut = payRows.filter((p) => p.method !== 'credit').reduce((a, p) => a + p.amount, 0);

    insertSynced(ctx, 'sales', {
      ...baseColumns(ctx, reversalId),
      receipt_no: receiptNo,
      doc_type: plan.kind,
      original_sale_id: plan.saleId,
      customer_id: original.customer_id,
      user_id: session.userId,
      shift_id: shift.id,
      subtotal_centimes: -gross,
      line_discount_centimes: -discount,
      discount_centimes: 0,
      discount_bp: 0,
      tax_centimes: -tax,
      rounding_centimes: rounding,
      total_centimes: total,
      paid_centimes: -paidOut,
      change_centimes: 0,
      credit_centimes: -creditPart,
      cost_centimes: -cost,
      item_count: rows.length,
      note: null,
      reason: plan.reason,
      occurred_at: now,
      request_id: plan.requestId,
    });
    for (const row of rows) insertSynced(ctx, 'sale_lines', row);
    for (const p of payRows) {
      insertSynced(ctx, 'sale_payments', {
        ...baseColumns(ctx, uuidv7()),
        sale_id: reversalId,
        method: p.method,
        amount_centimes: -p.amount,
        received_centimes: 0,
        change_centimes: 0,
        reference: null,
      });
    }
    const cashOut = payRows.filter((p) => p.method === 'cash').reduce((a, p) => a + p.amount, 0);
    if (cashOut > 0) {
      recordCash(ctx, { shiftId: shift.id, userId: session.userId, direction: 'out', category: 'refund', amount: cashOut, reason: plan.reason, refTable: 'sales', refId: reversalId });
    }
    for (const s of stock) {
      const product = ctx.db.prepare<[string], { track_stock: number }>('SELECT track_stock FROM products WHERE id = ?').get(s.productId);
      if (product?.track_stock !== 1) continue;
      recordMovement(ctx, {
        productId: s.productId,
        type: 'return_in',
        qtyThousandths: s.qty,
        batchId: s.batchId,
        unitCostCentimes: s.cost,
        refTable: 'sales',
        refId: reversalId,
        reason: plan.reason,
        userId: session.userId,
        occurredAt: now,
      });
    }
    if (creditPart > 0 && original.customer_id !== null) {
      addCustomerEntry(ctx, original.customer_id, 'refund', -creditPart, reversalId, session.userId, plan.reason);
    }
    writeAudit(ctx, {
      action: plan.kind === 'void' ? AUDIT_ACTIONS.saleVoided : AUDIT_ACTIONS.saleReturned,
      userId: session.userId,
      userName: session.userName,
      entityTable: 'sales',
      entityId: reversalId,
      reason: plan.reason,
      metadata: { receiptNo, originalReceiptNo: original.receipt_no, refundCentimes: refund },
    });
    return getSale(ctx, reversalId);
  });
}

function loadLines(ctx: AppContext, saleId: string): OrigLine[] {
  return ctx.db.prepare<[string], OrigLine>('SELECT * FROM sale_lines WHERE sale_id = ? ORDER BY line_no').all(saleId);
}

export function returnSale(ctx: AppContext, input: ReturnSaleInput, session: AuthSession): SaleDetail {
  requirePermission(session, 'pos.return');
  const requestId = checkRequestId(input.clientRequestId);
  const reason = assertText(input.reason, 'reason', { required: true, max: 200 }) ?? '';
  if (input.refundMethod !== 'cash' && input.refundMethod !== 'card') fail('pos.error.bad_payment', 'refund method must be cash or card');
  if (!Array.isArray(input.lines) || input.lines.length === 0) fail('pos.error.nothing_to_return', 'select what to return');
  const all = new Map(loadLines(ctx, input.saleId).map((l) => [l.id, l]));
  const seen = new Set<string>();
  const lines = input.lines.map((l) => {
    const orig = all.get(l.saleLineId);
    if (orig === undefined) throw AppError.notFound('Sale line', l.saleLineId);
    if (seen.has(orig.id)) fail('pos.error.duplicate_line', 'a line was listed twice');
    seen.add(orig.id);
    return { qty: l.qtyThousandths, orig };
  });
  const refundTotal = estimateRefund(lines);
  checkRefundLimit(session, refundTotal);
  return reverse(ctx, { kind: 'return', saleId: input.saleId, requestId, reason, refundMethod: input.refundMethod, lines }, session);
}

function estimateRefund(lines: { qty: number; orig: OrigLine }[]): number {
  return lines.reduce((a, { qty, orig }) => a + proportionalAmount(orig.gross_centimes - orig.discount_centimes, qty, orig.qty_thousandths), 0);
}

/** A manager's refund limit comes from the role; owners and unlimited roles pass. */
function checkRefundLimit(session: AuthSession, amount: number): void {
  const limit = session.role === 'manager' ? 1_000_000 : 0;
  if (limit > 0 && amount > limit) {
    throw new AppError('PERMISSION_DENIED', 'refund exceeds your limit', { messageKey: 'pos.error.refund_over_limit' });
  }
}

export function voidSale(ctx: AppContext, input: VoidSaleInput, session: AuthSession): SaleDetail {
  requirePermission(session, 'pos.void_sale');
  const requestId = checkRequestId(input.clientRequestId);
  const reason = assertText(input.reason, 'reason', { required: true, max: 200 }) ?? '';
  const lines = loadLines(ctx, input.saleId).map((orig) => ({ qty: orig.qty_thousandths, orig }));
  if (lines.length === 0) throw AppError.notFound('Sale', input.saleId);
  checkRefundLimit(session, estimateRefund(lines));
  return reverse(ctx, { kind: 'void', saleId: input.saleId, requestId, reason, refundMethod: 'cash', lines }, session);
}
