import { DEFAULT_ROLE_LIMITS, ROLE_PERMISSIONS, uuidv7, type AuthSession, type Role } from '@grocerypos/shared';
import { describe, expect, it } from 'vitest';
import { checkIntegrity } from '@main/db/integrity.js';
import { createPurchase, getPurchase, listPurchases } from '@main/services/purchases.service.js';
import { listSuppliers, paySupplier, saveSupplier, supplierStatement } from '@main/services/suppliers.service.js';
import { collectDebt, createCustomer, customerStatement, listCustomers, setCreditLimit, updateCustomer, writeOffDebt } from '@main/services/customers.service.js';
import { finalizeSale } from '@main/services/sales.service.js';
import { openShift, shiftSummary } from '@main/services/shifts.service.js';
import { stockOf } from '@main/services/stock.service.js';
import { addProduct, makeCatalogFixture } from './helpers/catalog.js';

const session = (userId: string, role: Role = 'owner'): AuthSession => {
  const lim = DEFAULT_ROLE_LIMITS[role];
  return { userId, userName: 'مالك', role, permissions: [...ROLE_PERMISSIONS[role]], maxDiscountBp: lim.maxDiscountBp, maxDiscountCentimes: lim.maxDiscountCentimes, loginAt: '2026-03-14T08:00:00.000Z' };
};
function setup() {
  const f = makeCatalogFixture();
  const s = session(f.ownerId);
  return { f, s, ctx: f.t.ctx };
}

describe('purchases and suppliers', () => {
  it('receives stock with batch and expiry, updates costs, and owes the unpaid part', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f, { costCentimes: 10_000 });
    const sup = saveSupplier(ctx, { name: 'مؤسسة الأمل', phone: '0770000000' }, s);
    const d = createPurchase(ctx, { supplierId: sup.id, invoiceNo: 'F-77', lines: [{ productId: p.id, qtyThousandths: 10_000, unitCostCentimes: 9_000, batchCode: 'L1', expiryDate: '2026-12-01' }], paidCentimes: 40_000, paidFromDrawer: false }, s);
    expect(d.totalCentimes).toBe(90_000);
    expect(d.purchaseNo).toBe(1);
    expect(stockOf(ctx, p.id)).toBe(10_000);
    expect(listSuppliers(ctx)[0]?.balanceCentimes).toBe(50_000);
    const st = supplierStatement(ctx, sup.id);
    expect(st.entries.map((e) => e.amountCentimes)).toEqual([90_000, -40_000]);
    expect(st.entries.at(-1)?.balanceAfterCentimes).toBe(50_000);
    const cost = ctx.db.prepare('SELECT cost_centimes c FROM products WHERE id = ?').get(p.id) as { c: number };
    expect(cost.c).toBe(9_000);
    expect(getPurchase(ctx, d.id).lines[0]).toMatchObject({ batchCode: 'L1', expiryDate: '2026-12-01' });
    expect(listPurchases(ctx)).toHaveLength(1);
    expect(checkIntegrity(ctx.db).ok).toBe(true);
  });

  it('discount flows into the effective cost; validation of money', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f);
    const sup = saveSupplier(ctx, { name: 'مورد' }, s);
    const d = createPurchase(ctx, { supplierId: sup.id, lines: [{ productId: p.id, qtyThousandths: 10_000, unitCostCentimes: 10_000 }], discountCentimes: 10_000, paidCentimes: 90_000, paidFromDrawer: false }, s);
    expect(d.totalCentimes).toBe(90_000);
    expect((ctx.db.prepare('SELECT cost_centimes c FROM products WHERE id = ?').get(p.id) as { c: number }).c).toBe(9_000);
    expect(() => createPurchase(ctx, { supplierId: sup.id, lines: [{ productId: p.id, qtyThousandths: 1_000, unitCostCentimes: 100 }], paidCentimes: 500, paidFromDrawer: false }, s)).toThrow();
    expect(() => createPurchase(ctx, { supplierId: null, lines: [{ productId: p.id, qtyThousandths: 1_000, unitCostCentimes: 100 }], paidCentimes: 0, paidFromDrawer: false }, s)).toThrow(/supplier/);
    expect(() => createPurchase(ctx, { supplierId: null, lines: [], paidCentimes: 0, paidFromDrawer: false }, s)).toThrow();
  });

  it('paying from the drawer needs an open shift and lowers expected cash', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f);
    const sup = saveSupplier(ctx, { name: 'مورد' }, s);
    const input = { supplierId: sup.id, lines: [{ productId: p.id, qtyThousandths: 1_000, unitCostCentimes: 5_000 }], paidCentimes: 5_000, paidFromDrawer: true };
    expect(() => createPurchase(ctx, input, s)).toThrow(/shift/);
    expect(stockOf(ctx, p.id)).toBe(0); // rolled back
    openShift(ctx, { openingCashCentimes: 20_000 }, s);
    createPurchase(ctx, input, s);
    const shiftId = (ctx.db.prepare("SELECT id FROM shifts WHERE status='open'").get() as { id: string }).id;
    expect(shiftSummary(ctx, shiftId).expectedCashCentimes).toBe(15_000);
  });

  it('pays a supplier, never more than owed', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f);
    const sup = saveSupplier(ctx, { name: 'مورد' }, s);
    createPurchase(ctx, { supplierId: sup.id, lines: [{ productId: p.id, qtyThousandths: 1_000, unitCostCentimes: 10_000 }], paidCentimes: 0, paidFromDrawer: false }, s);
    expect(() => paySupplier(ctx, { supplierId: sup.id, amountCentimes: 10_001, fromDrawer: false }, s)).toThrow();
    expect(paySupplier(ctx, { supplierId: sup.id, amountCentimes: 4_000, fromDrawer: false }, s).balanceCentimes).toBe(6_000);
    expect(() => paySupplier(ctx, { supplierId: sup.id, amountCentimes: 100, fromDrawer: false }, session(f.ownerId, 'cashier'))).toThrow();
    const ledger = ctx.db.prepare('SELECT SUM(amount_centimes) t FROM supplier_ledger WHERE supplier_id = ?').get(sup.id) as { t: number };
    expect(ledger.t).toBe(6_000);
    expect(checkIntegrity(ctx.db).ok).toBe(true);
  });

  it('cashiers cannot receive stock', () => {
    const { f, ctx } = setup();
    const p = addProduct(f);
    expect(() => createPurchase(ctx, { supplierId: null, lines: [{ productId: p.id, qtyThousandths: 1_000, unitCostCentimes: 1 }], paidCentimes: 1, paidFromDrawer: false }, session(f.ownerId, 'cashier'))).toThrow();
  });
});

describe('customer accounts', () => {
  it('collects debt into the drawer, writes off with a reason, keeps ledger = balance', () => {
    const { f, s, ctx } = setup();
    const p = addProduct(f, {}, { qtyThousandths: 10_000 });
    openShift(ctx, { openingCashCentimes: 0 }, s);
    const c = createCustomer(ctx, { name: 'عمي أحمد', phone: '0555' }, s);
    setCreditLimit(ctx, c.id, 100_000, s);
    finalizeSale(ctx, { clientRequestId: uuidv7(), customerId: c.id, lines: [{ productId: p.id, qtyThousandths: 5_000, barcodeUsed: null }], payments: [{ method: 'credit', amountCentimes: 70_000 }] }, s);
    expect(listCustomers(ctx, { debtOnly: true })[0]?.balanceCentimes).toBe(70_000);
    expect(() => collectDebt(ctx, { customerId: c.id, amountCentimes: 70_001, method: 'cash' }, s)).toThrow();
    const after = collectDebt(ctx, { customerId: c.id, amountCentimes: 30_000, method: 'cash' }, s);
    expect(after.balanceCentimes).toBe(40_000);
    const shiftId = (ctx.db.prepare("SELECT id FROM shifts WHERE status='open'").get() as { id: string }).id;
    expect(shiftSummary(ctx, shiftId).expectedCashCentimes).toBe(30_000);
    expect(() => writeOffDebt(ctx, c.id, 10_000, '', s)).toThrow();
    expect(writeOffDebt(ctx, c.id, 10_000, 'مسامحة', s).balanceCentimes).toBe(30_000);
    const st = customerStatement(ctx, c.id);
    expect(st.entries.map((e) => e.type)).toEqual(['credit_sale', 'payment', 'write_off']);
    expect(st.entries.at(-1)?.balanceAfterCentimes).toBe(30_000);
    expect(checkIntegrity(ctx.db).ok).toBe(true);
  });

  it('cash collection needs a shift; card does not; limits need owner permission', () => {
    const { f, s, ctx } = setup();
    const c = createCustomer(ctx, { name: 'زبون' }, s);
    ctx.db.prepare('UPDATE customers SET balance_centimes = 5000 WHERE id = ?').run(c.id);
    ctx.db.prepare("INSERT INTO customer_ledger (id, store_id, device_id, customer_id, entry_type, amount_centimes, occurred_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'opening', 5000, ?, ?, ?)").run(uuidv7(), ctx.storeId, ctx.deviceId, c.id, ctx.now(), ctx.now(), ctx.now());
    expect(() => collectDebt(ctx, { customerId: c.id, amountCentimes: 1000, method: 'cash' }, s)).toThrow(/shift/);
    expect(collectDebt(ctx, { customerId: c.id, amountCentimes: 1000, method: 'card' }, s).balanceCentimes).toBe(4_000);
    expect(() => setCreditLimit(ctx, c.id, 1, session(f.ownerId, 'manager'))).toThrow();
    expect(updateCustomer(ctx, { id: c.id, name: 'زبون جديد', phone: '0666' }, s).phone).toBe('0666');
  });
});
