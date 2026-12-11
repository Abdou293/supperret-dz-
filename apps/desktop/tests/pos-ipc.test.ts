import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { uuidv7 } from '@grocerypos/shared';
import { AppRuntime, type PlatformAdapter } from '@main/app-runtime.js';
import { callHandler } from '@main/ipc/handlers.js';
import { setMeta, META_KEYS } from '@main/services/meta.service.js';
import type { Channel, RequestOf, ResponseOf } from '../src/preload/api.js';

/** The till through the same door the renderer uses: permissions, shifts, read-only mode. */

let dir: string | null = null;
let app: AppRuntime | null = null;

afterEach(() => {
  app?.shutdown();
  app = null;
  if (dir !== null) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

async function call<K extends Channel>(r: AppRuntime, channel: K, payload?: RequestOf<K>): Promise<ResponseOf<K>> {
  const res = await callHandler(r, channel, payload as RequestOf<K>);
  if (!res.ok) throw new Error(`${channel}: ${res.error.code} ${res.error.messageKey}`);
  return res.data;
}
async function code<K extends Channel>(r: AppRuntime, channel: K, payload?: RequestOf<K>): Promise<string> {
  const res = await callHandler(r, channel, payload as RequestOf<K>);
  return res.ok ? 'OK' : res.error.code;
}

async function setup() {
  dir = mkdtempSync(join(tmpdir(), 'gpos-pos-'));
  const platform: PlatformAdapter = { openPath: async () => true, saveFile: async () => ({ savedAs: 'x' }), printHtml: async () => {}, listPrinters: async () => [], emit: () => {} };
  app = AppRuntime.start({ appVersion: '0.0.0-test', dataDir: dir, platform });
  await call(app, 'firstRun:complete', { storeName: 'بقالة', ownerName: 'مالك', ownerPin: '1397' });
  const ownerId = (await call(app, 'auth:candidates'))[0]?.id ?? '';
  await call(app, 'auth:login', { userId: ownerId, pin: '1397' });
  const cashier = await call(app, 'users:create', { name: 'كاشير', role: 'cashier', pin: '2468' });
  const product = await call(app, 'products:create', { product: { nameAr: 'خبز', unit: 'piece', priceCentimes: 1_000, costCentimes: 700, barcodes: [{ barcode: '6130000000012' }] }, opening: { qtyThousandths: 10_000 } } as never);
  return { app, ownerId, cashierId: cashier.id, productId: product.id };
}

describe('till over IPC', () => {
  it('a cashier can sell in own shift but not void, discount or see other shifts', async () => {
    const { app: a, cashierId, productId } = await setup();
    await call(a, 'auth:logout');
    await call(a, 'auth:login', { userId: cashierId, pin: '2468' });
    expect(await code(a, 'sales:finalize', { clientRequestId: uuidv7(), lines: [{ productId, qtyThousandths: 1_000, barcodeUsed: null }], payments: [{ method: 'cash', amountCentimes: 1_000 }] })).toBe('SHIFT_NOT_OPEN');
    await call(a, 'shifts:open', { openingCashCentimes: 5_000 });
    const sale = await call(a, 'sales:finalize', { clientRequestId: uuidv7(), lines: [{ productId, qtyThousandths: 1_000, barcodeUsed: null }], payments: [{ method: 'cash', amountCentimes: 1_000 }] });
    expect(sale.totalCentimes).toBe(1_000);
    expect(await code(a, 'sales:void', { clientRequestId: uuidv7(), saleId: sale.id, reason: 'x' })).toBe('PERMISSION_DENIED');
    expect(await code(a, 'sales:finalize', { clientRequestId: uuidv7(), lines: [{ productId, qtyThousandths: 1_000, barcodeUsed: null, discountBp: 500 }], payments: [{ method: 'cash', amountCentimes: 950 }] })).toBe('PERMISSION_DENIED');
    expect(await code(a, 'shifts:list')).toBe('OK');
    expect(await code(a, 'customers:create', { name: 'x' })).toBe('PERMISSION_DENIED');
    const found = await call(a, 'pos:lookup', { code: '6130000000012' });
    expect(found.kind).toBe('product');
    if (found.kind === 'product') expect('costCentimes' in found.product && found.product.costCentimes).toBeFalsy();
  });

  it('the owner can void, and the trial ending makes every write channel read-only', async () => {
    const { app: a, productId } = await setup();
    await call(a, 'shifts:open', { openingCashCentimes: 0 });
    const sale = await call(a, 'sales:finalize', { clientRequestId: uuidv7(), lines: [{ productId, qtyThousandths: 2_000, barcodeUsed: null }], payments: [{ method: 'cash', amountCentimes: 2_000 }] });
    const v = await call(a, 'sales:void', { clientRequestId: uuidv7(), saleId: sale.id, reason: 'خطأ' });
    expect(v.docType).toBe('void');

    setMeta(a.ctx.db, META_KEYS.trialStartedOn, '2020-01-01', new Date().toISOString());
    expect(a.licenseStatus().readOnly).toBe(true);
    for (const [channel, payload] of [
      ['sales:finalize', { clientRequestId: uuidv7(), lines: [{ productId, qtyThousandths: 1_000, barcodeUsed: null }], payments: [{ method: 'cash', amountCentimes: 1_000 }] }],
      ['products:create', { product: { nameAr: 'x', unit: 'piece', priceCentimes: 100, costCentimes: 50 } }],
      ['shifts:cash', { direction: 'in', amountCentimes: 100, reason: 'x' }],
      ['carts:hold', { label: 'x', payload: '{}' }],
    ] as const) {
      expect(await code(a, channel as Channel, payload as never), channel).toBe('READ_ONLY_MODE');
    }
    // Reading still works.
    expect(await code(a, 'sales:get', { id: sale.id })).toBe('OK');
    expect(await code(a, 'products:list')).toBe('OK');
  });

  it('purchases, supplier payments and credit limits are for managers, and stop when the trial ends', async () => {
    const { app: a, ownerId, cashierId, productId } = await setup();
    const sup = await call(a, 'suppliers:save', { name: 'مورد' });
    await call(a, 'auth:logout');
    await call(a, 'auth:login', { userId: cashierId, pin: '2468' });
    const purchase = { supplierId: sup.id, lines: [{ productId, qtyThousandths: 1_000, unitCostCentimes: 500 }], paidCentimes: 0, paidFromDrawer: false };
    expect(await code(a, 'purchases:create', purchase as never)).toBe('PERMISSION_DENIED');
    expect(await code(a, 'suppliers:pay', { supplierId: sup.id, amountCentimes: 1, method: 'cash', fromDrawer: false } as never)).toBe('PERMISSION_DENIED');
    expect(await code(a, 'customers:creditLimit', { id: 'x', limitCentimes: 1 })).toBe('PERMISSION_DENIED');
    await call(a, 'auth:logout');
    await call(a, 'auth:login', { userId: ownerId, pin: '1397' });
    expect(await code(a, 'purchases:create', purchase as never)).toBe('OK');
    setMeta(a.ctx.db, META_KEYS.trialStartedOn, '2020-01-01', new Date().toISOString());
    expect(await code(a, 'purchases:create', purchase as never)).toBe('READ_ONLY_MODE');
    expect(await code(a, 'purchases:list', {} as never)).toBe('OK');
  });

  it('reports and backups: cashier denied, manager may back up but not restore, backups work in read-only mode', async () => {
    const { app: a, ownerId, cashierId } = await setup();
    const manager = await call(a, 'users:create', { name: 'مدير', role: 'manager', pin: '3579' });
    const period = { from: '2026-01-01', to: '2026-12-31' };
    await call(a, 'auth:logout');
    await call(a, 'auth:login', { userId: cashierId, pin: '2468' });
    expect(await code(a, 'reports:sales', period)).toBe('PERMISSION_DENIED');
    expect(await code(a, 'dashboard:get')).toBe('PERMISSION_DENIED');
    expect(await code(a, 'backup:create')).toBe('PERMISSION_DENIED');
    expect(await code(a, 'backup:restore', { fileName: null })).toBe('PERMISSION_DENIED');
    await call(a, 'auth:logout');
    await call(a, 'auth:login', { userId: manager.id, pin: '3579' });
    expect(await code(a, 'reports:sales', period)).toBe('OK');
    expect(await code(a, 'dashboard:get')).toBe('OK');
    expect(await code(a, 'backup:create')).toBe('OK');
    expect(await code(a, 'backup:restore', { fileName: null })).toBe('PERMISSION_DENIED');
    expect(await code(a, 'reports:export', { table: { title: 't', subtitle: '', columns: [{ label: 'a', numeric: false }], rows: [], footer: null, rtl: false }, format: 'pdf' })).toBe('VALIDATION');
    setMeta(a.ctx.db, META_KEYS.trialStartedOn, '2020-01-01', new Date().toISOString());
    expect(await code(a, 'backup:create')).toBe('OK');
    expect(await code(a, 'reports:sales', period)).toBe('OK');
    await call(a, 'auth:logout');
    await call(a, 'auth:login', { userId: ownerId, pin: '1397' });
    expect((await call(a, 'backup:list')).length).toBeGreaterThanOrEqual(2);
  });

  it('licence activation: owner only, refuses junk, and still works after the trial ended', async () => {
    const { app: a, ownerId, cashierId } = await setup();
    await call(a, 'auth:logout');
    await call(a, 'auth:login', { userId: cashierId, pin: '2468' });
    expect(await code(a, 'license:apply', { text: 'GPOS1.x.y' })).toBe('PERMISSION_DENIED');
    await call(a, 'auth:logout');
    await call(a, 'auth:login', { userId: ownerId, pin: '1397' });
    setMeta(a.ctx.db, META_KEYS.trialStartedOn, '2020-01-01', new Date().toISOString());
    expect(await code(a, 'license:apply', { text: 'garbage' })).toBe('LICENSE_INVALID');
    expect((await call(a, 'license:status')).readOnly).toBe(true);
  });
});
