import { AppError, lineAmount, mulDivRound, uuidv7, type AuthSession, type PurchaseDetail, type PurchaseInput, type PurchaseLineView, type PurchaseListItem } from '@grocerypos/shared';
import { withTransaction } from '../db/connection.js';
import { AUDIT_ACTIONS, writeAudit } from './audit.service.js';
import { requirePermission } from './auth.service.js';
import { requireStoreId, type AppContext } from './context.js';
import { baseColumns, insertSynced } from './rows.js';
import { recordCash, requireOpenShift } from './shifts.service.js';
import { receiveStock } from './stock.service.js';
import { nextCounter } from './store.service.js';
import { addSupplierEntry, getSupplier } from './suppliers.service.js';
import { assertInt, assertMoneyField, assertText, fail } from './validate.js';

export const MAX_PURCHASE_LINES = 300;

/**
 * Receiving a delivery. One transaction: purchase header and lines, stock
 * (with batch and expiry) and cost update through `receiveStock`, the supplier's
 * account, and the drawer if it was paid in cash.
 */
export function createPurchase(ctx: AppContext, input: PurchaseInput, session: AuthSession): PurchaseDetail {
  requirePermission(session, 'stock.receive');
  const storeId = requireStoreId(ctx);
  if (!Array.isArray(input.lines) || input.lines.length === 0) fail('purchases.error.empty', 'add at least one product');
  if (input.lines.length > MAX_PURCHASE_LINES) fail('purchases.error.too_many_lines', 'too many lines');
  const invoiceNo = assertText(input.invoiceNo, 'invoiceNo', { required: false, max: 40 });
  const note = assertText(input.note, 'note', { required: false, max: 200 });
  const docDiscount = assertMoneyField(input.discountCentimes ?? 0, 'discount');
  const paid = assertMoneyField(input.paidCentimes, 'paid');

  return withTransaction(ctx.db, () => {
    const supplier = input.supplierId === null ? null : getSupplier(ctx, input.supplierId);
    const names = new Map<string, { name: string }>();
    let subtotal = 0;
    const priced = input.lines.map((l) => {
      const qty = assertInt(l.qtyThousandths, 'qty', { min: 1, max: 1_000_000_000, messageKey: 'stock.error.bad_qty' });
      const cost = assertMoneyField(l.unitCostCentimes, 'unitCost');
      const discount = assertMoneyField(l.discountCentimes ?? 0, 'discount');
      const gross = lineAmount(cost, qty);
      if (discount > gross) fail('purchases.error.discount_too_big', 'a discount cannot exceed the line amount');
      const p = ctx.db.prepare<[string, string], { name_ar: string }>('SELECT name_ar FROM products WHERE id = ? AND store_id = ? AND deleted_at IS NULL').get(l.productId, storeId);
      if (p === undefined) throw AppError.notFound('Product', l.productId);
      names.set(l.productId, { name: p.name_ar });
      subtotal += gross - discount;
      return { l, qty, cost, discount, total: gross - discount };
    });
    if (docDiscount > subtotal) fail('purchases.error.discount_too_big', 'a discount cannot exceed the total');
    const total = subtotal - docDiscount;
    if (paid > total) fail('purchases.error.overpaid', 'paid is more than the invoice total');
    const owed = total - paid;
    if (owed > 0 && supplier === null) fail('purchases.error.supplier_required', 'choose a supplier to leave part unpaid');
    if (input.paidFromDrawer && paid === 0) fail('purchases.error.nothing_paid', 'nothing was paid from the drawer');

    const now = ctx.now();
    const id = uuidv7();
    const purchaseNo = nextCounter(ctx.db, 'purchase_no', storeId);
    insertSynced(ctx, 'purchases', {
      ...baseColumns(ctx, id),
      purchase_no: purchaseNo,
      supplier_id: supplier?.id ?? null,
      invoice_no: invoiceNo,
      user_id: session.userId,
      subtotal_centimes: subtotal,
      discount_centimes: docDiscount,
      tax_centimes: 0,
      total_centimes: total,
      paid_centimes: paid,
      item_count: priced.length,
      note,
      occurred_at: now,
    });

    priced.forEach((p, i) => {
      // Effective unit cost after the discounts, so the average cost reflects what we really paid.
      const share = subtotal === 0 ? 0 : mulDivRound(p.total, total, subtotal);
      const effective = mulDivRound(share, 1000, p.qty);
      const res = receiveStock(
        ctx,
        { productId: p.l.productId, qtyThousandths: p.qty, unitCostCentimes: effective, batchCode: p.l.batchCode ?? null, expiryDate: p.l.expiryDate ?? null, type: 'purchase_in', refTable: 'purchases', refId: id, quiet: true },
        { userId: session.userId, userName: session.userName },
      );
      const batch = ctx.db.prepare<[string], { batch_id: string | null }>('SELECT batch_id FROM stock_movements WHERE id = ?').get(res.id);
      insertSynced(ctx, 'purchase_lines', {
        ...baseColumns(ctx, uuidv7()),
        purchase_id: id,
        line_no: i + 1,
        product_id: p.l.productId,
        batch_id: batch?.batch_id ?? null,
        qty_thousandths: p.qty,
        unit_cost_centimes: p.cost,
        discount_centimes: p.discount,
        line_total_centimes: p.total,
        batch_code: p.l.batchCode ?? null,
        expiry_date: p.l.expiryDate ?? null,
      });
    });

    if (supplier !== null) {
      addSupplierEntry(ctx, supplier.id, 'purchase', total, { table: 'purchases', id }, session.userId, invoiceNo);
      if (paid > 0) addSupplierEntry(ctx, supplier.id, 'payment', -paid, { table: 'purchases', id }, session.userId, invoiceNo);
    }
    if (paid > 0 && input.paidFromDrawer) {
      const shift = requireOpenShift(ctx, session);
      recordCash(ctx, { shiftId: shift.id, userId: session.userId, direction: 'out', category: 'supplier_payment', amount: paid, reason: supplier?.name ?? invoiceNo, refTable: 'purchases', refId: id });
    }
    writeAudit(ctx, { action: AUDIT_ACTIONS.purchaseCreated, userId: session.userId, userName: session.userName, entityTable: 'purchases', entityId: id, metadata: { purchaseNo, totalCentimes: total, paidCentimes: paid, supplier: supplier?.name ?? null } });
    return getPurchase(ctx, id);
  });
}

interface ListRow {
  id: string;
  purchase_no: number;
  supplier_name: string | null;
  invoice_no: string | null;
  total_centimes: number;
  paid_centimes: number;
  item_count: number;
  occurred_at: string;
}
const toItem = (r: ListRow): PurchaseListItem => ({ id: r.id, purchaseNo: r.purchase_no, supplierName: r.supplier_name, invoiceNo: r.invoice_no, totalCentimes: r.total_centimes, paidCentimes: r.paid_centimes, itemCount: r.item_count, occurredAt: r.occurred_at });
const BASE = `SELECT p.id, p.purchase_no, s.name AS supplier_name, p.invoice_no, p.total_centimes, p.paid_centimes, p.item_count, p.occurred_at
                FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id`;

export function listPurchases(ctx: AppContext, filter: { supplierId?: string; limit?: number } = {}): PurchaseListItem[] {
  const args: (string | number)[] = [requireStoreId(ctx)];
  let where = 'p.store_id = ? AND p.deleted_at IS NULL';
  if (filter.supplierId !== undefined) {
    where += ' AND p.supplier_id = ?';
    args.push(filter.supplierId);
  }
  args.push(Math.min(Math.max(filter.limit ?? 100, 1), 500));
  return ctx.db.prepare<(string | number)[], ListRow>(`${BASE} WHERE ${where} ORDER BY p.occurred_at DESC, p.purchase_no DESC LIMIT ?`).all(...args).map(toItem);
}

export function getPurchase(ctx: AppContext, id: string): PurchaseDetail {
  const r = ctx.db
    .prepare<[string, string], ListRow & { supplier_id: string | null; subtotal_centimes: number; discount_centimes: number; note: string | null; user_name: string | null }>(
      `SELECT p.id, p.purchase_no, s.name AS supplier_name, p.invoice_no, p.total_centimes, p.paid_centimes, p.item_count, p.occurred_at,
              p.supplier_id, p.subtotal_centimes, p.discount_centimes, p.note, u.name AS user_name
         FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id LEFT JOIN users u ON u.id = p.user_id
        WHERE p.id = ? AND p.store_id = ?`,
    )
    .get(id, requireStoreId(ctx));
  if (r === undefined) throw AppError.notFound('Purchase', id);
  const lines = ctx.db
    .prepare<[string], { product_id: string; name_ar: string; unit: string; qty_thousandths: number; unit_cost_centimes: number; discount_centimes: number; line_total_centimes: number; batch_code: string | null; expiry_date: string | null }>(
      `SELECT l.product_id, p.name_ar, p.unit, l.qty_thousandths, l.unit_cost_centimes, l.discount_centimes, l.line_total_centimes, l.batch_code, l.expiry_date
         FROM purchase_lines l JOIN products p ON p.id = l.product_id WHERE l.purchase_id = ? ORDER BY l.line_no`,
    )
    .all(id)
    .map((l): PurchaseLineView => ({ productId: l.product_id, productName: l.name_ar, qtyThousandths: l.qty_thousandths, unit: l.unit, unitCostCentimes: l.unit_cost_centimes, discountCentimes: l.discount_centimes, lineTotalCentimes: l.line_total_centimes, batchCode: l.batch_code, expiryDate: l.expiry_date }));
  return { ...toItem(r), supplierId: r.supplier_id, subtotalCentimes: r.subtotal_centimes, discountCentimes: r.discount_centimes, note: r.note, userName: r.user_name, lines };
}
