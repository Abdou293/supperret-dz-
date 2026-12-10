import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProductDetail } from '@grocerypos/shared';
import { AppRuntime, type PlatformAdapter } from '@main/app-runtime.js';
import { callHandler } from '@main/ipc/handlers.js';
import { CHANNELS, type Channel, type RequestOf, type ResponseOf } from '../src/preload/api.js';

/**
 * The catalogue's security boundary: who may read, change, import and — above
 * all — SEE COSTS. The renderer is not trusted; these tests drive the same
 * `callHandler` the Electron bridge does.
 */

let dir: string | null = null;
let app: AppRuntime | null = null;
const saved: { name: string; size: number }[] = [];

function start(): AppRuntime {
  dir = mkdtempSync(join(tmpdir(), 'gpos-cat-'));
  const platform: PlatformAdapter = {
    openPath: async () => true,
    saveFile: async ({ suggestedName, bytes }) => {
      saved.push({ name: suggestedName, size: bytes.byteLength });
      return { savedAs: join('C:\\Users\\shop\\Documents', suggestedName) };
    },
    printHtml: async () => {}, listPrinters: async () => [], emit: () => {},
  };
  app = AppRuntime.start({ appVersion: '0.0.0-test', dataDir: dir, platform });
  return app;
}

afterEach(() => {
  app?.shutdown();
  app = null;
  if (dir !== null) rmSync(dir, { recursive: true, force: true });
  dir = null;
  saved.length = 0;
});

async function call<K extends Channel>(runtime: AppRuntime, channel: K, payload?: RequestOf<K>): Promise<ResponseOf<K>> {
  const result = await callHandler(runtime, channel, payload as RequestOf<K>);
  if (!result.ok) throw new Error(`${channel} failed: ${result.error.code} ${result.error.message}`);
  return result.data;
}

async function expectDenied<K extends Channel>(runtime: AppRuntime, channel: K, payload?: RequestOf<K>): Promise<void> {
  const result = await callHandler(runtime, channel, payload as RequestOf<K>);
  expect(result.ok, `${channel} must be refused`).toBe(false);
  if (!result.ok) expect(result.error.code, channel).toBe('PERMISSION_DENIED');
}

async function setup(): Promise<{ runtime: AppRuntime; ownerId: string; cashierId: string; managerId: string }> {
  const runtime = start();
  await call(runtime, 'firstRun:complete', { storeName: 'بقالة النور', ownerName: 'مالك', ownerPin: '1397' });
  const candidates = await call(runtime, 'auth:candidates');
  const ownerId = candidates[0]?.id ?? '';
  const login = async (userId: string, pin: string): Promise<void> => {
    const r = await call(runtime, 'auth:login', { userId, pin });
    expect(r.ok).toBe(true);
  };
  await login(ownerId, '1397');
  const cashier = await call(runtime, 'users:create', { name: 'كاشير', role: 'cashier', pin: '2468' });
  const manager = await call(runtime, 'users:create', { name: 'مسير', role: 'manager', pin: '3579' });
  await call(runtime, 'auth:logout');
  return { runtime, ownerId, cashierId: cashier.id, managerId: manager.id };
}

async function loginAs(runtime: AppRuntime, userId: string, pin: string): Promise<void> {
  await call(runtime, 'auth:logout');
  const r = await call(runtime, 'auth:login', { userId, pin });
  expect(r.ok).toBe(true);
}

const milk = {
  nameAr: 'حليب 1 لتر',
  nameFr: 'Lait 1L',
  unit: 'piece' as const,
  priceCentimes: 14_000,
  costCentimes: 11_000,
  barcodes: [{ barcode: '6130000000012', packQtyThousandths: 1000 }],
};

/** Channels a logged-out person may call (login screen, boot, first run). Everything else must refuse. */
const PUBLIC_CHANNELS: readonly Channel[] = [
  'app:bootstrap',
  'settings:read',
  'firstRun:complete',
  'store:read',
  'auth:candidates',
  'auth:login',
  'auth:logout',
  'auth:session',
  'license:status',
  'sync:status',
];

describe('authentication', () => {
  it('refuses every catalogue channel when nobody is logged in', async () => {
    const { runtime } = await setup();
    expect(runtime.currentSession()).toBeNull();
    const rejected: string[] = [];
    for (const channel of CHANNELS) {
      if (PUBLIC_CHANNELS.includes(channel)) continue;
      // Empty payloads are fine: the permission check must run BEFORE any payload is looked at.
      const result = await callHandler(runtime, channel, {} as never);
      if (result.ok) rejected.push(channel);
      else expect(['NOT_AUTHENTICATED', 'PERMISSION_DENIED'], channel).toContain(result.error.code);
    }
    expect(rejected, `channels reachable without a session: ${rejected.join(', ')}`).toEqual([]);
  });
});

describe('a cashier', () => {
  it('can look products up for the till but never sees costs', async () => {
    const { runtime, ownerId, cashierId } = await setup();
    await loginAs(runtime, ownerId, '1397');
    const created = await call(runtime, 'products:create', {
      product: milk,
      opening: { qtyThousandths: 24_000 },
    });
    expect(created.costCentimes).toBe(11_000);

    await loginAs(runtime, cashierId, '2468');
    const hits = await call(runtime, 'products:search', { query: 'حليب' });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.costCentimes).toBeNull();
    expect(hits[0]?.priceCentimes).toBe(14_000);

    const scan = await call(runtime, 'products:byBarcode', { barcode: '6130000000012' });
    expect(scan?.product.costCentimes).toBeNull();

    const detail = await call(runtime, 'products:get', { id: created.id });
    expect(detail.costCentimes).toBeNull();
    expect(JSON.stringify(detail)).not.toContain('11000');

    const page = await call(runtime, 'products:list', {});
    expect(page.items.every((p) => p.costCentimes === null)).toBe(true);

    const card = await call(runtime, 'stock:card', { productId: created.id });
    expect(JSON.stringify(card)).not.toContain('11000');
  });

  it('cannot create, edit, delete, import, receive, adjust, waste or count', async () => {
    const { runtime, ownerId, cashierId } = await setup();
    await loginAs(runtime, ownerId, '1397');
    const product = await call(runtime, 'products:create', { product: milk });

    await loginAs(runtime, cashierId, '2468');
    await expectDenied(runtime, 'products:create', { product: { ...milk, barcodes: [] } });
    await expectDenied(runtime, 'products:update', { id: product.id, patch: { priceCentimes: 1 } });
    await expectDenied(runtime, 'products:delete', { id: product.id });
    await expectDenied(runtime, 'categories:save', { nameAr: 'ألبان' });
    await expectDenied(runtime, 'stock:receive', { productId: product.id, qtyThousandths: 1000 });
    await expectDenied(runtime, 'stock:adjust', { productId: product.id, deltaThousandths: 1000, reason: 'found' });
    await expectDenied(runtime, 'stock:waste', { productId: product.id, qtyThousandths: 1000, reason: 'expired' });
    await expectDenied(runtime, 'stocktake:start', {});
    await expectDenied(runtime, 'import:parse', { fileName: 'a.csv', bytes: new Uint8Array([1]) });
    await expectDenied(runtime, 'import:template', { format: 'csv' });
  });
});

describe('a manager', () => {
  it('sees costs and can receive and adjust stock', async () => {
    const { runtime, managerId, ownerId } = await setup();
    await loginAs(runtime, ownerId, '1397');
    const product = await call(runtime, 'products:create', { product: milk });

    await loginAs(runtime, managerId, '3579');
    const detail = await call(runtime, 'products:get', { id: product.id });
    expect(detail.costCentimes).toBe(11_000);

    const received = await call(runtime, 'stock:receive', { productId: product.id, qtyThousandths: 10_000, unitCostCentimes: 12_000 });
    expect(received.balanceThousandths).toBe(10_000);
    const adjusted = await call(runtime, 'stock:adjust', { productId: product.id, deltaThousandths: -2_000, reason: 'damaged' });
    expect(adjusted.balanceThousandths).toBe(8_000);

    const alerts = await call(runtime, 'stock:alerts');
    expect(alerts).toBeTruthy();
  });

  it('creating a product with opening stock needs the stock right as well', async () => {
    // A manager has both; an owner who revoked stock.receive from a manager must block the opening quantity.
    const { runtime, ownerId, managerId } = await setup();
    await loginAs(runtime, ownerId, '1397');
    await call(runtime, 'users:update', { id: managerId, revoked: ['stock.receive'] });

    await loginAs(runtime, managerId, '3579');
    await expectDenied(runtime, 'products:create', {
      product: milk,
      opening: { qtyThousandths: 5_000 },
    });
    const created = await call(runtime, 'products:create', { product: milk });
    expect(created.id).toBeTruthy();
  });

  it('cannot change a price without the price right, even though it can edit the product', async () => {
    const { runtime, ownerId, managerId } = await setup();
    await loginAs(runtime, ownerId, '1397');
    const product: ProductDetail = await call(runtime, 'products:create', { product: milk });
    await call(runtime, 'users:update', { id: managerId, revoked: ['product.edit_price'] });

    await loginAs(runtime, managerId, '3579');
    await expectDenied(runtime, 'products:update', { id: product.id, patch: { priceCentimes: 15_000 } });
    const renamed = await call(runtime, 'products:update', { id: product.id, patch: { nameFr: 'Lait demi-écrémé 1L' } });
    expect(renamed.nameFr).toBe('Lait demi-écrémé 1L');
    expect(renamed.priceCentimes).toBe(14_000);
  });

  it('hides the cost of what it just saved when it lacks the cost right', async () => {
    const { runtime, ownerId, managerId } = await setup();
    await loginAs(runtime, ownerId, '1397');
    await call(runtime, 'users:update', { id: managerId, revoked: ['product.view_cost'] });
    await loginAs(runtime, managerId, '3579');
    const created = await call(runtime, 'products:create', { product: milk });
    expect(created.costCentimes).toBeNull();
  });
});

describe('stock-take through IPC', () => {
  it('applies variances and hides the value from people who may not see costs', async () => {
    const { runtime, ownerId, managerId } = await setup();
    await loginAs(runtime, ownerId, '1397');
    const product = await call(runtime, 'products:create', {
      product: milk,
      opening: { qtyThousandths: 10_000 },
    });
    await call(runtime, 'users:update', { id: managerId, revoked: ['product.view_cost'] });

    await loginAs(runtime, managerId, '3579');
    const take = await call(runtime, 'stocktake:start', { label: 'جرد' });
    await call(runtime, 'stocktake:count', { stocktakeId: take.id, productId: product.id, countedQtyThousandths: 8_000 });
    const applied = await call(runtime, 'stocktake:apply', { id: take.id });
    expect(applied.adjustedProducts).toBe(1);
    expect(applied.netValueCentimes).toBeNull();

    const card = await call(runtime, 'stock:card', { productId: product.id });
    expect(card.balanceThousandths).toBe(8_000);
  });

  it('needs the adjust right to APPLY a count, not just to count', async () => {
    const { runtime, ownerId, managerId } = await setup();
    await loginAs(runtime, ownerId, '1397');
    const take = await call(runtime, 'stocktake:start', {});
    await call(runtime, 'users:update', { id: managerId, revoked: ['stock.adjust'] });
    await loginAs(runtime, managerId, '3579');
    await expectDenied(runtime, 'stocktake:apply', { id: take.id });
  });
});

describe('import through IPC', () => {
  it('runs parse → preview → commit and cannot reuse a finished import', async () => {
    const { runtime, ownerId } = await setup();
    await loginAs(runtime, ownerId, '1397');
    const csv = 'الباركود;الاسم;السعر\n6130000000012;حليب;140\n6130000000029;سكر;95,5\n';
    const parsed = await call(runtime, 'import:parse', { fileName: 'p.csv', bytes: new TextEncoder().encode(csv) });
    expect(parsed.rowCount).toBe(2);
    const request = { parseId: parsed.parseId, mapping: parsed.suggestedMapping, options: { existing: 'skip' as const, adjustExistingStock: false, createCategories: true } };
    const preview = await call(runtime, 'import:preview', request);
    expect(preview.counts.new).toBe(2);
    const done = await call(runtime, 'import:commit', request);
    expect(done.created).toBe(2);

    const again = await callHandler(runtime, 'import:commit', request);
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error.messageKey).toBe('import.error.session_expired');
  });

  it('hands out a template in both formats', async () => {
    const { runtime, ownerId } = await setup();
    await loginAs(runtime, ownerId, '1397');
    const csv = await call(runtime, 'import:template', { format: 'csv' });
    expect(csv.fileName.endsWith('.csv')).toBe(true);
    expect(csv.bytes.byteLength).toBeGreaterThan(50);
    const xlsx = await call(runtime, 'import:template', { format: 'xlsx' });
    expect(xlsx.fileName.endsWith('.xlsx')).toBe(true);
    // An .xlsx is a zip: "PK".
    expect([xlsx.bytes[0], xlsx.bytes[1]]).toEqual([0x50, 0x4b]);
  });
});

describe('files:saveAs', () => {
  it('lets the platform pick the location and never reveals the full path', async () => {
    const { runtime, ownerId } = await setup();
    await loginAs(runtime, ownerId, '1397');
    const result = await call(runtime, 'files:saveAs', { suggestedName: 'x.csv', bytes: new Uint8Array([1, 2, 3]) });
    expect(result).toEqual({ saved: true, fileName: 'x.csv' });
    expect(saved).toEqual([{ name: 'x.csv', size: 3 }]);
  });

  it('refuses when nobody is logged in', async () => {
    const { runtime } = await setup();
    const result = await callHandler(runtime, 'files:saveAs', { suggestedName: 'x.csv', bytes: new Uint8Array([1]) });
    expect(result.ok).toBe(false);
  });
});
