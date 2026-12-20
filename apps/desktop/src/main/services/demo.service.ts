import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_ROLE_LIMITS, ROLE_PERMISSIONS, lineAmount, roundCash, uuidv7, type AuthSession } from '@grocerypos/shared';
import { prng } from '../demo/catalog.js';
import { seedCatalog } from '../demo/seed.js';
import type { AppContext } from './context.js';
import { finalizeSale } from './sales.service.js';
import { readSettings } from './settings.service.js';
import { closeShift, openShift } from './shifts.service.js';
import { completeFirstRun } from './store.service.js';
import { createUser } from './users.service.js';
import { createCustomer, setCreditLimit } from './customers.service.js';
import { saveSupplier } from './suppliers.service.js';
import { createPurchase } from './purchases.service.js';
import { getMeta, setMeta } from './meta.service.js';

/**
 * Demo mode (docs/licensing.md §Demo mode).
 *
 * The demo is a SECOND, separate data folder (`<data>/demo/`) with its own database,
 * backups and logs. The real shop's database is never opened while demo is on, so
 * demo actions cannot touch real data, and nothing from the demo is ever synced.
 * A flag file in the real data root says "start in demo mode next time".
 */

export const DEMO_META_KEY = 'demo.mode';
export const DEMO_OWNER_PIN = '4729';
export const DEMO_CASHIER_PIN = '3816';
const FLAG = 'demo.flag';

export function demoFlagPath(rootDataDir: string): string {
  return join(rootDataDir, FLAG);
}
export function isDemoRequested(rootDataDir: string): boolean {
  return existsSync(demoFlagPath(rootDataDir));
}
export function setDemoRequested(rootDataDir: string, on: boolean): void {
  mkdirSync(rootDataDir, { recursive: true });
  if (on) writeFileSync(demoFlagPath(rootDataDir), 'demo\n');
  else rmSync(demoFlagPath(rootDataDir), { force: true });
}
export function demoDataDir(rootDataDir: string): string {
  return join(rootDataDir, 'demo');
}
/** Deletes the previous demo shop (never the real data root itself). */
export function resetDemoFolder(rootDataDir: string): void {
  rmSync(demoDataDir(rootDataDir), { recursive: true, force: true });
}

/** Max sales per demo visit: enough to learn the till, useless as a real shop's till. */
export const DEMO_MAX_SALES = 25;
let demoSales = 0;
export function demoSaleAllowed(ctx: Pick<AppContext, 'db'>): boolean {
  if (!isDemoDatabase(ctx)) return true;
  demoSales += 1;
  return demoSales <= DEMO_MAX_SALES;
}

export function isDemoDatabase(ctx: Pick<AppContext, 'db'>): boolean {
  return getMeta(ctx.db, DEMO_META_KEY) === '1';
}

const ownerSession = (userId: string, name: string): AuthSession => {
  const lim = DEFAULT_ROLE_LIMITS.owner;
  return { userId, userName: name, role: 'owner', permissions: [...ROLE_PERMISSIONS.owner], maxDiscountBp: lim.maxDiscountBp, maxDiscountCentimes: lim.maxDiscountCentimes, loginAt: new Date().toISOString() };
};

/** Fills an EMPTY demo database: shop, owner + cashier, ~500 products, and 10 days of sales. Safe to call twice. */
export function populateDemo(ctx: AppContext, options: { products?: number; days?: number } = {}): void {
  if (isDemoDatabase(ctx)) return;
  const first = completeFirstRun(ctx, { storeName: 'محل تجريبي (DEMO)', ownerName: 'المالك التجريبي', ownerPin: DEMO_OWNER_PIN, addressLine: 'شارع الاستقلال، الجزائر', phone: '0555 00 00 00' });
  ctx.storeId = first.store.id;
  setMeta(ctx.db, DEMO_META_KEY, '1', ctx.now());
  const owner = { userId: first.ownerUserId, userName: 'المالك التجريبي' };
  createUser(ctx, { name: 'كاشير تجريبي', role: 'cashier', pin: DEMO_CASHIER_PIN });
  seedCatalog(ctx, owner, { count: options.products ?? 500 });

  const rand = prng(20260101);
  const products = ctx.db
    .prepare("SELECT p.id, p.unit, p.price_centimes AS price FROM products p JOIN product_stock s ON s.product_id = p.id WHERE p.store_id = ? AND s.qty_thousandths > 20000 ORDER BY p.id")
    .all(first.store.id) as { id: string; unit: string; price: number }[];
  if (products.length === 0) return;
  const session = ownerSession(first.ownerUserId, owner.userName);
  const step = readSettings(ctx.db).cashRoundingCentimes;
  const days = options.days ?? 10;
  const realNow = new Date(ctx.now());

  for (let back = days; back >= 0; back -= 1) {
    const day = new Date(realNow.getFullYear(), realNow.getMonth(), realNow.getDate() - back, 8, 0, 0);
    let clock = day.getTime();
    const dayCtx: AppContext = { ...ctx, now: () => new Date(clock).toISOString() };
    const shift = openShift(dayCtx, { openingCashCentimes: 500_000 }, session);
    const salesToday = back === 0 ? 5 : 8 + Math.floor(rand() * 10);
    for (let i = 0; i < salesToday; i += 1) {
      clock += (10 + Math.floor(rand() * 40)) * 60_000;
      if (back === 0 && clock > realNow.getTime()) clock = realNow.getTime();
      const lines = Array.from({ length: 1 + Math.floor(rand() * 4) }, () => {
        const p = products[Math.floor(rand() * products.length)] as (typeof products)[number];
        const qty = p.unit === 'kg' ? 500 + Math.floor(rand() * 4) * 500 : (1 + Math.floor(rand() * 3)) * 1000;
        return { productId: p.id, qtyThousandths: qty, barcodeUsed: null };
      });
      const unique = [...new Map(lines.map((l) => [l.productId, l])).values()];
      const total = unique.reduce((a, l) => a + lineAmount(products.find((p) => p.id === l.productId)?.price ?? 0, l.qtyThousandths), 0);
      const due = roundCash(total, step).rounded;
      finalizeSale(dayCtx, { clientRequestId: uuidv7(), lines: unique, payments: [{ method: 'cash', amountCentimes: due }] }, session);
    }
    if (back > 0) {
      clock = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 20, 0, 0).getTime();
      const expected = (ctx.db.prepare("SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount_centimes ELSE -amount_centimes END), 0) AS e FROM cash_movements WHERE shift_id = ?").get(shift.id) as { e: number }).e;
      closeShift(dayCtx, { shiftId: shift.id, countedCashCentimes: expected }, session);
    }
  }

  populateDemoPartners(ctx, session, products, step);
}

/** Suppliers, credit customers, purchase invoices with expiry batches and a few credit sales, so every screen shows data. */
function populateDemoPartners(ctx: AppContext, session: AuthSession, products: { id: string; unit: string; price: number }[], step: number): void {
  const suppliers = ['مؤسسة الأمل للتوزيع', 'شركة الحليب الجزائري', 'مطحنة الهضاب'].map((name, i) => saveSupplier(ctx, { name, phone: `055000010${i}`, addressLine: 'باتنة' }, session));
  const day = new Date(ctx.now());
  const addDays = (n: number): string => new Date(day.getFullYear(), day.getMonth(), day.getDate() + n).toISOString().slice(0, 10);
  suppliers.forEach((sup, i) => {
    const picks = products.slice(i * 6, i * 6 + 5);
    if (picks.length === 0) return;
    const lines = picks.map((p, k) => ({ productId: p.id, qtyThousandths: (10 + k * 5) * 1000, unitCostCentimes: Math.max(1000, Math.round(p.price * 0.78)), batchCode: `F${i}${k}`, expiryDate: addDays(20 + k * 25) }));
    const total = lines.reduce((a, l) => a + lineAmount(l.unitCostCentimes, l.qtyThousandths), 0);
    createPurchase(ctx, { supplierId: sup.id, invoiceNo: `FA-2026-0${i + 1}${i + 4}`, lines, paidCentimes: i === 0 ? total : Math.round(total / 2 / 100) * 100, paidFromDrawer: false }, session);
  });
  const customers = ['عمي رابح', 'سعاد بن يوسف', 'مطعم الواحة', 'الحاج مبروك'].map((name, i) => createCustomer(ctx, { name, phone: `066100020${i}` }, session));
  customers.forEach((c) => setCreditLimit(ctx, c.id, 5_000_000, session));
  customers.slice(0, 3).forEach((c, i) => {
    const p = products[40 + i];
    if (p === undefined) return;
    const qty = p.unit === 'kg' ? 2000 : 3000;
    const due = roundCash(lineAmount(p.price, qty), step).rounded;
    finalizeSale(ctx, { clientRequestId: uuidv7(), customerId: c.id, lines: [{ productId: p.id, qtyThousandths: qty, barcodeUsed: null }], payments: [{ method: 'credit', amountCentimes: due }] }, session);
  });
}
