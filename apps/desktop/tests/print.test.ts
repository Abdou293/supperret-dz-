import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { uuidv7 } from '@grocerypos/shared';
import { AppRuntime, type PlatformAdapter } from '@main/app-runtime.js';
import { callHandler } from '@main/ipc/handlers.js';
import type { Channel, RequestOf, ResponseOf } from '../src/preload/api.js';

let dir: string | null = null;
let app: AppRuntime | null = null;
const jobs: { html: string; deviceName: string | null; widthMm: number; heightMm: number | null }[] = [];
let failPrint = false;

afterEach(() => {
  app?.shutdown();
  app = null;
  if (dir !== null) rmSync(dir, { recursive: true, force: true });
  dir = null;
  jobs.length = 0;
  failPrint = false;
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

const labels = { receipt: 'وصل', thanks: 'شكرًا', total: 'المجموع', cash: 'نقدًا' };

async function setup() {
  dir = mkdtempSync(join(tmpdir(), 'gpos-print-'));
  const platform: PlatformAdapter = {
    openPath: async () => true,
    saveFile: async () => ({ savedAs: null }),
    printHtml: async (job) => {
      if (failPrint) throw new Error('offline');
      jobs.push(job);
    },
    listPrinters: async () => ['XP-80C', 'Microsoft Print to PDF'],
    emit: () => {},
  };
  app = AppRuntime.start({ appVersion: '0.0.0-test', dataDir: dir, platform });
  await call(app, 'firstRun:complete', { storeName: 'بقالة النور', ownerName: 'مالك', ownerPin: '1397' });
  const ownerId = (await call(app, 'auth:candidates'))[0]?.id ?? '';
  await call(app, 'auth:login', { userId: ownerId, pin: '1397' });
  const product = await call(app, 'products:create', { product: { nameAr: 'خبز', unit: 'piece', priceCentimes: 1_000, costCentimes: 700, barcodes: [{ barcode: '6130000000012' }] }, opening: { qtyThousandths: 10_000 } } as never);
  await call(app, 'shifts:open', { openingCashCentimes: 0 });
  const sale = await call(app, 'sales:finalize', { clientRequestId: uuidv7(), lines: [{ productId: product.id, qtyThousandths: 2_000, barcodeUsed: null }], payments: [{ method: 'cash', amountCentimes: 2_000 }] });
  return { app, sale, productId: product.id, ownerId };
}

describe('printing over IPC', () => {
  it('prints a receipt to the configured printer at the configured width', async () => {
    const { app: a, sale } = await setup();
    await call(a, 'settings:write', { printerName: 'XP-80C', paperWidth: 58 });
    await call(a, 'print:receipt', { saleId: sale.id, labels });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ deviceName: 'XP-80C', widthMm: 58 });
    expect(jobs[0]?.html).toContain('بقالة النور');
    expect(jobs[0]?.html).not.toContain('Co-Authored');
  });

  it('preview returns html without printing; reprint is marked as a copy', async () => {
    const { app: a, sale } = await setup();
    const p = await call(a, 'print:receipt', { saleId: sale.id, preview: true, duplicate: true, labels: { ...labels, duplicate: 'نسخة' } });
    expect(p.html).toContain('نسخة');
    expect(jobs).toHaveLength(0);
  });

  it('reports a printer failure as PRINTER_UNAVAILABLE, never a crash', async () => {
    const { app: a, sale } = await setup();
    failPrint = true;
    expect(await code(a, 'print:receipt', { saleId: sale.id, labels })).toBe('PRINTER_UNAVAILABLE');
  });

  it('labels: sizes validated, one per copy; cashier cannot change printer settings', async () => {
    const { app: a, productId } = await setup();
    const ok = await call(a, 'print:labels', { items: [{ productId, copies: 3 }], widthMm: 50, heightMm: 30, preview: true });
    expect(ok.html?.match(/class="lb"/g)).toHaveLength(3);
    expect(await code(a, 'print:labels', { items: [{ productId, copies: 1 }], widthMm: 5, heightMm: 30, preview: true })).toBe('VALIDATION');
    expect(await code(a, 'print:labels', { items: [], widthMm: 50, heightMm: 30 })).toBe('VALIDATION');
    const cashier = await call(a, 'users:create', { name: 'كاشير', role: 'cashier', pin: '2468' });
    await call(a, 'auth:logout');
    await call(a, 'auth:login', { userId: cashier.id, pin: '2468' });
    expect(await code(a, 'print:test')).toBe('PERMISSION_DENIED');
    expect(await code(a, 'drawer:open')).toBe('PERMISSION_DENIED');
    expect(await call(a, 'print:printers')).toContain('XP-80C');
  });

  it('drawer opens only when enabled, and is audited', async () => {
    const { app: a } = await setup();
    expect(await code(a, 'drawer:open')).toBe('VALIDATION');
    await call(a, 'settings:write', { openDrawerEnabled: true });
    await call(a, 'drawer:open');
    expect(jobs).toHaveLength(1);
    expect(a.ctx.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'drawer.opened'").get()).toEqual({ n: 1 });
  });
});
