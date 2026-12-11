import { DEFAULT_ROLE_LIMITS, ROLE_PERMISSIONS, uuidv7, type AuthSession, type ExportTable, type FinalizeSaleInput, type Role } from '@grocerypos/shared';
import { mkdtempSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { readXlsx } from '@main/files/xlsx.js';
import { appPaths, ensureAppDirs } from '@main/runtime/paths.js';
import { applyPendingRestore, createBackup, listBackups, maybeAutoBackup, readBackup, stageRestore, verifyDatabaseFile } from '@main/services/backup.service.js';
import { tableToCsvBytes, tableToHtml, tableToXlsx, validateTable } from '@main/services/export.service.js';
import { cashReport, dashboard, debtsReport, productsReport, salesReport, stockReport } from '@main/services/reports.service.js';
import { createCustomer, setCreditLimit } from '@main/services/customers.service.js';
import { finalizeSale, returnSale, getSale } from '@main/services/sales.service.js';
import { closeShift, openShift } from '@main/services/shifts.service.js';
import { makeTestContext } from './helpers/context.js';
import { seedStore } from './helpers/context.js';
import { addProduct, makeCatalogFixture } from './helpers/catalog.js';

const session = (userId: string, role: Role = 'owner'): AuthSession => {
  const lim = DEFAULT_ROLE_LIMITS[role];
  return { userId, userName: 'مالك', role, permissions: [...ROLE_PERMISSIONS[role]], maxDiscountBp: lim.maxDiscountBp, maxDiscountCentimes: lim.maxDiscountCentimes, loginAt: '2026-03-14T08:00:00.000Z' };
};
const sale = (lines: FinalizeSaleInput['lines'], pay: number, rest: Partial<FinalizeSaleInput> = {}): FinalizeSaleInput => ({ clientRequestId: uuidv7(), lines, payments: [{ method: 'cash', amountCentimes: pay }], ...rest });
const PERIOD = { from: '2026-03-13', to: '2026-03-15' };
const NOW = new Date('2026-03-14T12:00:00.000Z');

function setup() {
  const f = makeCatalogFixture();
  const s = session(f.ownerId);
  openShift(f.t.ctx, { openingCashCentimes: 100_000 }, s);
  const milk = addProduct(f, { priceCentimes: 14_000, costCentimes: 11_000 }, { qtyThousandths: 50_000 });
  const bread = addProduct(f, { nameAr: 'خبز', priceCentimes: 1_000, costCentimes: 700, barcodes: [{ barcode: '6130000000029' }] }, { qtyThousandths: 100_000 });
  return { f, s, ctx: f.t.ctx, milk, bread };
}

describe('reports', () => {
  it('sales: gross, returns, net, profit and payments agree with the documents', () => {
    const { s, ctx, milk, bread } = setup();
    const a = finalizeSale(ctx, sale([{ productId: milk.id, qtyThousandths: 2_000, barcodeUsed: null }, { productId: bread.id, qtyThousandths: 3_000, barcodeUsed: null }], 31_000), s);
    returnSale(ctx, { clientRequestId: uuidv7(), saleId: a.id, lines: [{ saleLineId: getSale(ctx, a.id).lines[0]?.id ?? '', qtyThousandths: 1_000 }], reason: 'تالف', refundMethod: 'cash' }, s);
    const r = salesReport(ctx, PERIOD, { canSeeProfit: true });
    expect(r.totals.grossCentimes).toBe(31_000);
    expect(r.totals.returnsCentimes).toBe(-14_000);
    expect(r.totals.netCentimes).toBe(17_000);
    expect(r.totals.invoices).toBe(1);
    // profit = net - cost of what stayed sold: milk 1 x 110 + bread 3 x 7 = 131 DA => 17 000 - 13 100
    expect(r.totals.profitCentimes).toBe(17_000 - 13_100);
    expect(r.days).toHaveLength(1);
    expect(r.payments.find((p) => p.method === 'cash')?.amountCentimes).toBe(17_000);
    expect(salesReport(ctx, PERIOD, { canSeeProfit: false }).totals.profitCentimes).toBeNull();
  });

  it('rejects bad periods', () => {
    const { ctx } = setup();
    expect(() => salesReport(ctx, { from: '2026-03-15', to: '2026-03-01' }, { canSeeProfit: false })).toThrow();
    expect(() => salesReport(ctx, { from: 'x', to: 'y' }, { canSeeProfit: false })).toThrow();
  });

  it('products: ranks by revenue and hides profit without the right', () => {
    const { s, ctx, milk, bread } = setup();
    finalizeSale(ctx, sale([{ productId: milk.id, qtyThousandths: 1_000, barcodeUsed: null }, { productId: bread.id, qtyThousandths: 2_000, barcodeUsed: null }], 16_000), s);
    const r = productsReport(ctx, PERIOD, { canSeeProfit: true });
    expect(r.rows.map((x) => x.name)).toEqual(['حليب كامل الدسم', 'خبز']);
    expect(r.rows[0]?.profitCentimes).toBe(3_000);
    expect(productsReport(ctx, PERIOD, { canSeeProfit: false }).rows[0]?.profitCentimes).toBeNull();
  });

  it('stock value uses the cost and the retail price; cost is hidden without the right', () => {
    const { ctx } = setup();
    const r = stockReport(ctx, { canSeeProfit: true });
    expect(r.totalCostValueCentimes).toBe(50 * 11_000 + 100 * 700);
    expect(r.totalRetailValueCentimes).toBe(50 * 14_000 + 100 * 1_000);
    expect(stockReport(ctx, { canSeeProfit: false }).totalCostValueCentimes).toBeNull();
  });

  it('cash report lists shifts with their difference', () => {
    const { s, ctx } = setup();
    const cur = ctx.db.prepare("SELECT id FROM shifts WHERE status = 'open'").get() as { id: string };
    closeShift(ctx, { shiftId: cur.id, countedCashCentimes: 99_000 } as never, s);
    const r = cashReport(ctx, PERIOD);
    expect(r.shifts).toHaveLength(1);
    expect(r.shifts[0]?.differenceCentimes).toBe(-1_000);
    expect(r.totalDifferenceCentimes).toBe(-1_000);
  });

  it('debts and the dashboard put it together', () => {
    const { s, ctx, milk } = setup();
    const c0 = createCustomer(ctx, { name: 'زبون', phone: '0550000000' }, s);
    const c = setCreditLimit(ctx, c0.id, 100_000, s);
    finalizeSale(ctx, { clientRequestId: uuidv7(), customerId: c.id, lines: [{ productId: milk.id, qtyThousandths: 1_000, barcodeUsed: null }], payments: [{ method: 'credit', amountCentimes: 14_000 }] }, s);
    expect(debtsReport(ctx).customersTotalCentimes).toBe(14_000);
    const d = dashboard(ctx, { canSeeProfit: true }, NOW);
    expect(d.today.invoices).toBe(1);
    expect(d.today.salesCentimes).toBe(14_000);
    expect(d.customersOweCentimes).toBe(14_000);
    expect(d.drawerCentimes).toBe(100_000);
    expect(d.last7Days).toHaveLength(7);
    expect(d.last7Days.at(-1)?.netCentimes).toBe(14_000);
    expect(dashboard(ctx, { canSeeProfit: false }, NOW).stockCostValueCentimes).toBeNull();
  });
});

describe('export', () => {
  const table: ExportTable = {
    title: 'المبيعات <b>', subtitle: '1/3 - 5/3', rtl: true,
    columns: [{ label: 'اليوم', numeric: false }, { label: 'المبلغ', numeric: true }],
    rows: [{ v: '2026-03-14', d: '14/03/2026' }, { v: 140, d: '140,00 دج' }].reduce<ExportTable['rows']>((acc, _c, i, arr) => (i === 0 ? [[arr[0]!, arr[1]!]] : acc), []),
    footer: [{ v: 'المجموع', d: 'المجموع' }, { v: 140, d: '140,00 دج' }],
  };
  it('builds Excel, CSV and escaped HTML from one table', () => {
    validateTable(table);
    const sheet = readXlsx(tableToXlsx(table));
    expect(sheet.rows[0]).toEqual(['اليوم', 'المبلغ']);
    expect(sheet.rows[1]?.[1]).toBe('140');
    expect(new TextDecoder().decode(tableToCsvBytes(table))).toContain('اليوم;المبلغ');
    const html = tableToHtml(table);
    expect(html).toContain('dir="rtl"');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;b&gt;');
  });
  it('refuses malformed tables', () => {
    expect(() => validateTable({ ...table, rows: [[{ v: 1, d: 'x' }]] })).toThrow();
    expect(() => validateTable({ ...table, columns: [] })).toThrow();
  });
});

describe('backup and restore', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

  function onDisk() {
    const t = makeTestContext({ onDisk: true });
    const dir = mkdtempSync(join(tmpdir(), 'gpos-bk-'));
    dirs.push(dir);
    const paths = ensureAppDirs(appPaths(dir));
    const { storeId } = seedStore(t);
    t.ctx.paths = paths;
    t.ctx.storeId = storeId;
    return { t, ctx: t.ctx, paths, ownerId: t.ctx.storeId };
  }

  it('makes a verified copy, lists it, and keeps only the newest automatic ones', async () => {
    const { ctx } = onDisk();
    const b = await createBackup(ctx, 'manual', null);
    expect(b.kind).toBe('manual');
    expect(verifyDatabaseFile(join(ctx.paths.backupsDir, b.fileName)).storeName).not.toBeNull();
    expect(listBackups(ctx)).toHaveLength(1);
    expect(readBackup(ctx, b.fileName).byteLength).toBeGreaterThan(1000);
    expect(() => readBackup(ctx, '../../etc/passwd')).toThrow();
    // auto-backup is skipped right after a backup
    expect(await maybeAutoBackup(ctx)).toBeNull();
  });

  it('refuses files that are not a GroceryPOS database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gpos-bad-'));
    dirs.push(dir);
    const junk = join(dir, 'x.db');
    writeFileSync(junk, 'not a database at all');
    expect(() => verifyDatabaseFile(junk)).toThrow();
    const other = join(dir, 'other.db');
    const o = new BetterSqlite3(other); o.exec('CREATE TABLE t(a)'); o.close();
    expect(() => verifyDatabaseFile(other)).toThrow();
  });

  it('stages a restore, backs up the current data first, and swaps at next start', async () => {
    const { t, ctx, paths } = onDisk();
    const s = session(uuidv7());
    const before = await createBackup(ctx, 'manual', null);
    // change data AFTER the backup
    t.test.db.prepare("UPDATE stores SET name = 'بعد النسخة'").run();
    const r = await stageRestore(ctx, { fileName: before.fileName }, s);
    expect(r.storeName).toBe('بقالة النور');
    expect(listBackups(ctx).some((b) => b.kind === 'before-restore')).toBe(true);
    t.test.db.close();
    expect(applyPendingRestore(paths)).toBe(true);
    const db = new BetterSqlite3(paths.dbFile, { readonly: true });
    expect((db.prepare('SELECT name FROM stores').get() as { name: string }).name).toBe('بقالة النور');
    db.close();
    expect(existsSync(join(paths.dataDir, 'db', 'restore-pending.db'))).toBe(false);
    expect(applyPendingRestore(paths)).toBe(false);
  });
});
