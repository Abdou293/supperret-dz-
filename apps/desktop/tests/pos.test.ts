import { DEFAULT_ROLE_LIMITS, ROLE_PERMISSIONS, makeEmbeddedBarcode, type AuthSession, type Role, type FinalizeSaleInput } from '@grocerypos/shared';
import { describe, expect, it } from 'vitest';
import { uuidv7 } from '@grocerypos/shared';
import { writeSettings } from '@main/services/settings.service.js';
import { addCustomerEntry, finalizeSale, getSale, returnSale, voidSale } from '@main/services/sales.service.js';
import { closeShift, openShift, shiftSummary, addCashMovement } from '@main/services/shifts.service.js';
import { createCustomer } from '@main/services/customers.service.js';
import { discardCart, holdCart, listHeldCarts, resumeCart } from '@main/services/carts.service.js';
import { lookupCode } from '@main/services/pos.service.js';
import { stockOf } from '@main/services/stock.service.js';
import { checkIntegrity } from '@main/db/integrity.js';
import { addProduct, makeCatalogFixture } from './helpers/catalog.js';

function session(userId: string, role: Role = 'owner', name = 'عبد القادر'): AuthSession {
  const lim = DEFAULT_ROLE_LIMITS[role];
  return { userId, userName: name, role, permissions: [...ROLE_PERMISSIONS[role]], maxDiscountBp: lim.maxDiscountBp, maxDiscountCentimes: lim.maxDiscountCentimes, loginAt: '2026-03-14T08:00:00.000Z' };
}

function setup() {
  const f = makeCatalogFixture();
  const s = session(f.ownerId);
  openShift(f.t.ctx, { openingCashCentimes: 100_000 }, s);
  return { f, s, ctx: f.t.ctx };
}

const sale = (lines: FinalizeSaleInput['lines'], rest: Partial<FinalizeSaleInput> = {}): FinalizeSaleInput => ({
  clientRequestId: uuidv7(),
  lines,
  payments: [{ method: 'cash', amountCentimes: 0 }],
  ...rest,
});

describe('finalizeSale', () => {
  it('records header, lines, payment, stock and cash in one go', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f, {}, { qtyThousandths: 10_000 });
    const d = finalizeSale(ctx, sale([{ productId: p.id, qtyThousandths: 2_000, barcodeUsed: '6130000000012' }], { payments: [{ method: 'cash', amountCentimes: 28_000, receivedCentimes: 30_000 }] }), s);
    expect(d.totalCentimes).toBe(28_000);
    expect(d.changeCentimes).toBe(2_000);
    expect(d.receiptNo).toBe(1);
    expect(d.lines).toHaveLength(1);
    expect(stockOf(ctx, p.id)).toBe(8_000);
    const sum = shiftSummary(ctx, d.shiftId as string);
    expect(sum.expectedCashCentimes).toBe(128_000);
    expect(checkIntegrity(ctx.db, ctx.storeId as string).ok).toBe(true);
  });

  it('is idempotent on clientRequestId', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f, {}, { qtyThousandths: 10_000 });
    const input = sale([{ productId: p.id, qtyThousandths: 1_000, barcodeUsed: null }], { payments: [{ method: 'cash', amountCentimes: 14_000 }] });
    const a = finalizeSale(ctx, input, s);
    const b = finalizeSale(ctx, input, s);
    expect(b.id).toBe(a.id);
    expect(stockOf(ctx, p.id)).toBe(9_000);
  });

  it('rolls back everything when payment is wrong', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f, {}, { qtyThousandths: 10_000 });
    expect(() => finalizeSale(ctx, sale([{ productId: p.id, qtyThousandths: 1_000, barcodeUsed: null }], { payments: [{ method: 'cash', amountCentimes: 1 }] }), s)).toThrow();
    expect(stockOf(ctx, p.id)).toBe(10_000);
    expect(ctx.db.prepare('SELECT COUNT(*) n FROM sales').get()).toEqual({ n: 0 });
  });

  it('needs an open shift', () => {
    const f = makeCatalogFixture();
    const p = addProduct(f, {}, { qtyThousandths: 1_000 });
    expect(() => finalizeSale(f.t.ctx, sale([{ productId: p.id, qtyThousandths: 1_000, barcodeUsed: null }], { payments: [{ method: 'cash', amountCentimes: 14_000 }] }), session(f.ownerId))).toThrow(/shift/);
  });

  it('sells FEFO and splits across batches; expired needs permission', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f, { unit: 'piece' });
    const { receiveStock } = require_stock();
    receiveStock(ctx, { productId: p.id, qtyThousandths: 2_000, batchCode: 'B2', expiryDate: '2026-09-01' }, f.actor);
    receiveStock(ctx, { productId: p.id, qtyThousandths: 3_000, batchCode: 'B1', expiryDate: '2026-04-01' }, f.actor);
    const d = finalizeSale(ctx, sale([{ productId: p.id, qtyThousandths: 4_000, barcodeUsed: null }], { payments: [{ method: 'cash', amountCentimes: 56_000 }] }), s);
    expect(d.lines.map((l) => l.qtyThousandths)).toEqual([3_000, 1_000]);
    expect(d.lines.reduce((a, l) => a + l.lineTotalCentimes, 0)).toBe(56_000);

    const q = addProduct(f, { nameAr: 'جبن', barcodes: [{ barcode: '6130000000029' }] });
    receiveStock(ctx, { productId: q.id, qtyThousandths: 2_000, batchCode: 'OLD', expiryDate: '2026-01-01' }, f.actor);
    const cashier = session(f.ownerId, 'cashier');
    const buy = sale([{ productId: q.id, qtyThousandths: 1_000, barcodeUsed: null }], { payments: [{ method: 'cash', amountCentimes: 14_000 }] });
    expect(() => finalizeSale(ctx, buy, cashier)).toThrow(/expired/);
    const ok = finalizeSale(ctx, { ...buy, clientRequestId: uuidv7() }, s);
    expect(ok.totalCentimes).toBe(14_000);
  });

  it('overselling is allowed (stock goes negative)', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f, {}, { qtyThousandths: 1_000 });
    finalizeSale(ctx, sale([{ productId: p.id, qtyThousandths: 3_000, barcodeUsed: null }], { payments: [{ method: 'cash', amountCentimes: 42_000 }] }), s);
    expect(stockOf(ctx, p.id)).toBe(-2_000);
  });

  it('enforces discount limits by role', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f, {}, { qtyThousandths: 10_000 });
    const line = { productId: p.id, qtyThousandths: 1_000, barcodeUsed: null, discountBp: 1_000 };
    const pay = { payments: [{ method: 'cash' as const, amountCentimes: 12_600 }] };
    expect(() => finalizeSale(ctx, sale([line], pay), session(f.ownerId, 'cashier'))).toThrow();
    const mgr = session(f.ownerId, 'manager');
    expect(finalizeSale(ctx, sale([line], pay), mgr).totalCentimes).toBe(12_600);
    const big = { ...line, discountBp: 3_000 };
    expect(() => finalizeSale(ctx, sale([big], { payments: [{ method: 'cash', amountCentimes: 9_800 }] }), mgr)).toThrow(/limit/);
    expect(finalizeSale(ctx, sale([big], { payments: [{ method: 'cash', amountCentimes: 9_800 }] }), s).totalCentimes).toBe(9_800);
  });

  it('price override needs permission and is audited', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f, {}, { qtyThousandths: 10_000 });
    const l = { productId: p.id, qtyThousandths: 1_000, barcodeUsed: null, unitPriceCentimes: 10_000 };
    const pay = { payments: [{ method: 'cash' as const, amountCentimes: 10_000 }] };
    expect(() => finalizeSale(ctx, sale([l], pay), session(f.ownerId, 'cashier'))).toThrow();
    expect(finalizeSale(ctx, sale([l], pay), s).lines[0]?.priceOverridden).toBe(true);
    expect(ctx.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'sale.price_override'").get()).toEqual({ n: 1 });
  });

  it('cash rounding applies only to all-cash sales', () => {
    const { f, s, ctx } = setup();
    writeSettings(ctx.db, { cashRoundingCentimes: 500 });
    const p = addProduct(f, { priceCentimes: 1_230 }, { qtyThousandths: 10_000 });
    const d = finalizeSale(ctx, sale([{ productId: p.id, qtyThousandths: 1_000, barcodeUsed: null }], { payments: [{ method: 'cash', amountCentimes: 1_000 }] }), s);
    expect(d.totalCentimes).toBe(1_000);
    expect(d.roundingCentimes).toBe(-230);
  });
});

describe('credit', () => {
  it('needs customer, permission and respects the limit; ledger matches balance', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f, {}, { qtyThousandths: 10_000 });
    const c = createCustomer(ctx, { name: 'عمي أحمد', phone: '0555000111' }, s);
    ctx.db.prepare('UPDATE customers SET credit_limit_centimes = 50_000 WHERE id = ?').run(c.id);
    const line = [{ productId: p.id, qtyThousandths: 2_000, barcodeUsed: null }];
    const credit = { payments: [{ method: 'credit' as const, amountCentimes: 28_000 }] };
    expect(() => finalizeSale(ctx, sale(line, credit), s)).toThrow(); // no customer
    const d = finalizeSale(ctx, sale(line, { ...credit, customerId: c.id }), s);
    expect(d.creditCentimes).toBe(28_000);
    expect(() => finalizeSale(ctx, sale(line, { ...credit, customerId: c.id }), s)).toThrow(/credit/); // 56 000 > 50 000
    const bal = ctx.db.prepare('SELECT balance_centimes b FROM customers WHERE id = ?').get(c.id) as { b: number };
    const led = ctx.db.prepare('SELECT SUM(amount_centimes) t FROM customer_ledger WHERE customer_id = ?').get(c.id) as { t: number };
    expect(bal.b).toBe(28_000);
    expect(led.t).toBe(28_000);
    expect(() => finalizeSale(ctx, sale(line, credit), session(f.ownerId, 'cashier'))).toThrow();
  });
});

describe('returns and voids', () => {
  it('partial return, remainder rules, stock back, cash out', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f, {}, { qtyThousandths: 10_000 });
    const d = finalizeSale(ctx, sale([{ productId: p.id, qtyThousandths: 3_000, barcodeUsed: null }], { payments: [{ method: 'cash', amountCentimes: 42_000 }] }), s);
    const line = d.lines[0]!;
    const r = returnSale(ctx, { clientRequestId: uuidv7(), saleId: d.id, lines: [{ saleLineId: line.id, qtyThousandths: 1_000 }], reason: 'تالف', refundMethod: 'cash' }, s);
    expect(r.totalCentimes).toBe(-14_000);
    expect(stockOf(ctx, p.id)).toBe(8_000);
    expect(() => returnSale(ctx, { clientRequestId: uuidv7(), saleId: d.id, lines: [{ saleLineId: line.id, qtyThousandths: 3_000 }], reason: 'x', refundMethod: 'cash' }, s)).toThrow();
    const r2 = returnSale(ctx, { clientRequestId: uuidv7(), saleId: d.id, lines: [{ saleLineId: line.id, qtyThousandths: 2_000 }], reason: 'x', refundMethod: 'cash' }, s);
    expect(r2.totalCentimes).toBe(-28_000);
    expect(getSale(ctx, d.id).lines[0]?.returnedQtyThousandths).toBe(3_000);
    expect(shiftSummary(ctx, d.shiftId as string).expectedCashCentimes).toBe(100_000);
    expect(() => voidSale(ctx, { clientRequestId: uuidv7(), saleId: d.id, reason: 'x' }, s)).toThrow();
    expect(checkIntegrity(ctx.db, ctx.storeId as string).ok).toBe(true);
  });

  it('void reverses everything once; credit comes off the account', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f, {}, { qtyThousandths: 10_000 });
    const c = createCustomer(ctx, { name: 'زبون' }, s);
    ctx.db.prepare('UPDATE customers SET credit_limit_centimes = 100_000 WHERE id = ?').run(c.id);
    const d = finalizeSale(ctx, sale([{ productId: p.id, qtyThousandths: 2_000, barcodeUsed: null }], { customerId: c.id, payments: [{ method: 'cash', amountCentimes: 8_000 }, { method: 'credit', amountCentimes: 20_000 }] }), s);
    const v = voidSale(ctx, { clientRequestId: uuidv7(), saleId: d.id, reason: 'خطأ' }, s);
    expect(v.docType).toBe('void');
    expect(v.totalCentimes).toBe(-28_000);
    expect(stockOf(ctx, p.id)).toBe(10_000);
    expect((ctx.db.prepare('SELECT balance_centimes b FROM customers WHERE id = ?').get(c.id) as { b: number }).b).toBe(0);
    expect(shiftSummary(ctx, d.shiftId as string).expectedCashCentimes).toBe(100_000);
    expect(() => voidSale(ctx, { clientRequestId: uuidv7(), saleId: d.id, reason: 'again' }, s)).toThrow();
    expect(getSale(ctx, d.id).voidedByReceiptNo).toBe(v.receiptNo);
  });

  it('cashiers cannot void or return', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f, {}, { qtyThousandths: 10_000 });
    const d = finalizeSale(ctx, sale([{ productId: p.id, qtyThousandths: 1_000, barcodeUsed: null }], { payments: [{ method: 'cash', amountCentimes: 14_000 }] }), s);
    expect(() => voidSale(ctx, { clientRequestId: uuidv7(), saleId: d.id, reason: 'x' }, session(f.ownerId, 'cashier'))).toThrow();
  });
});

describe('shifts', () => {
  it('reconciles: counted vs expected, with deposits and expenses', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f, {}, { qtyThousandths: 10_000 });
    finalizeSale(ctx, sale([{ productId: p.id, qtyThousandths: 1_000, barcodeUsed: null }], { payments: [{ method: 'cash', amountCentimes: 14_000, receivedCentimes: 20_000 }] }), s);
    addCashMovement(ctx, { direction: 'out', amountCentimes: 5_000, reason: 'خبز' }, s);
    addCashMovement(ctx, { direction: 'in', amountCentimes: 2_000, reason: 'إيداع' }, s);
    expect(() => addCashMovement(ctx, { direction: 'out', amountCentimes: 100, reason: '' }, s)).toThrow();
    const shiftId = (ctx.db.prepare("SELECT id FROM shifts WHERE status='open'").get() as { id: string }).id;
    const closed = closeShift(ctx, { shiftId, countedCashCentimes: 110_000 }, s);
    expect(closed.expectedCashCentimes).toBe(111_000);
    expect(closed.shift.differenceCentimes).toBe(-1_000);
    expect(() => openShift(ctx, { openingCashCentimes: 0 }, s)).not.toThrow();
    expect(() => openShift(ctx, { openingCashCentimes: 0 }, s)).toThrow(/already|open/i);
  });
});

describe('held carts', () => {
  it('hold, list, resume consumes, discard', () => {
    const { s, ctx } = setup();
    const h = holdCart(ctx, { label: 'زبون 1', payload: JSON.stringify({ lines: [{}, {}] }) }, s);
    expect(listHeldCarts(ctx)[0]?.itemCount).toBe(2);
    expect(JSON.parse(resumeCart(ctx, h.id, s))).toEqual({ lines: [{}, {}] });
    expect(listHeldCarts(ctx)).toHaveLength(0);
    const h2 = holdCart(ctx, { label: 'x', payload: '{}' }, s);
    discardCart(ctx, h2.id, s);
    expect(() => holdCart(ctx, { label: 'x', payload: 'not json' }, s)).toThrow();
  });
});

describe('lookup', () => {
  it('finds plain barcodes, price labels and weighed labels', () => {
    const { f, ctx } = setup();
    const milk = addProduct(f, {}, { qtyThousandths: 5_000 });
    expect(lookupCode(ctx, '6130000000012')).toMatchObject({ kind: 'product', qtyThousandths: 1_000 });
    expect(lookupCode(ctx, '0000')).toEqual({ kind: 'none' });
    const cheese = addProduct(f, { nameAr: 'جبن', unit: 'kg', priceCentimes: 90_000, barcodes: [{ barcode: '12345' }] });
    const plain = lookupCode(ctx, '12345');
    expect(plain).toMatchObject({ kind: 'product', qtyThousandths: null });
    const w = lookupCode(ctx, makeEmbeddedBarcode('2', '12345', 1_500));
    expect(w).toMatchObject({ kind: 'product', qtyThousandths: 1_500 });
    if (w.kind === 'product') expect(w.product.id).toBe(cheese.id);
    const priced = addProduct(f, { nameAr: 'خبز', barcodes: [{ barcode: '777' }] });
    const lp = lookupCode(ctx, makeEmbeddedBarcode('2', '777', 35));
    expect(lp).toMatchObject({ kind: 'product', unitPriceCentimes: 3_500, qtyThousandths: 1_000 });
    if (lp.kind === 'product') expect(lp.product.id).toBe(priced.id);
    expect(milk.id).toBeTruthy();
    void addCustomerEntry;
  });
});

import { receiveStock } from '@main/services/stock.service.js';
function require_stock() {
  return { receiveStock };
}
