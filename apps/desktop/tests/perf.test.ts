import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import BetterSqlite3 from 'better-sqlite3';
import { uuidv7 } from '@grocerypos/shared';
import { AppRuntime, type PlatformAdapter } from '@main/app-runtime.js';
import { checkIntegrity } from '@main/db/integrity.js';
import { openDatabase } from '@main/db/connection.js';
import { createBackup } from '@main/services/backup.service.js';
import { dashboard, productsReport, salesReport, stockReport } from '@main/services/reports.service.js';
import { finalizeSale } from '@main/services/sales.service.js';
import { DEMO_OWNER_PIN } from '@main/services/demo.service.js';
import { login } from '@main/services/auth.service.js';

/** Realistic volume: a busy shop's year in the database, then the screens a shopkeeper waits on. */

let dir: string | null = null;
let app: AppRuntime | null = null;
afterEach(() => {
  app?.shutdown();
  app = null;
  if (dir !== null) rmSync(dir, { recursive: true, force: true });
  dir = null;
});
const platform: PlatformAdapter = { openPath: async () => true, saveFile: async () => ({ savedAs: null }), printHtml: async () => {}, listPrinters: async () => [], emit: () => {} };

describe('performance with a busy shop', () => {
  it('reports, dashboard, a 25-line sale and a backup stay fast with ~700 sales', async () => {
    dir = mkdtempSync(join(tmpdir(), 'gpos-perf-'));
    app = AppRuntime.start({ appVersion: '0.0.0-test', dataDir: dir, platform, demo: true, quickStart: true });
    const ctx = app.ctx;
    const owner = login(ctx, { userId: (app.db.prepare("SELECT id FROM users WHERE role = 'owner'").get() as { id: string }).id, pin: DEMO_OWNER_PIN });
    expect(owner.ok).toBe(true);
    const session = (owner as { ok: true; session: Parameters<typeof finalizeSale>[2] }).session;
    const shift = app.db.prepare("SELECT id FROM shifts WHERE status = 'open'").get() as { id: string };
    expect(shift.id).toBeTruthy();

    const products = app.db.prepare("SELECT id, price_centimes AS price FROM products WHERE unit = 'piece' AND id IN (SELECT product_id FROM product_stock WHERE qty_thousandths > 20000) LIMIT 40").all() as { id: string; price: number }[];
    // Bulk-load history straight into the ledger tables would bypass the code under test; use the real sale path.
    const t0 = performance.now();
    let n = 0;
    for (; n < 600; n += 1) {
      const lines = [0, 1, 2].map((k) => ({ productId: (products[(n * 3 + k) % products.length] as (typeof products)[number]).id, qtyThousandths: 1000, barcodeUsed: null }));
      const total = lines.reduce((a, l) => a + (products.find((p) => p.id === l.productId)?.price ?? 0), 0);
      finalizeSale(ctx, { clientRequestId: uuidv7(), lines, payments: [{ method: 'cash', amountCentimes: total }] }, session);
    }
    const perSaleMs = (performance.now() - t0) / n;

    const big = Array.from({ length: 25 }, (_, k) => ({ productId: (products[k % products.length] as (typeof products)[number]).id, qtyThousandths: 1000, barcodeUsed: null }));
    const uniqueBig = [...new Map(big.map((l) => [l.productId, l])).values()];
    const bigTotal = uniqueBig.reduce((a, l) => a + (products.find((p) => p.id === l.productId)?.price ?? 0), 0);
    const s1 = performance.now();
    finalizeSale(ctx, { clientRequestId: uuidv7(), lines: uniqueBig, payments: [{ method: 'cash', amountCentimes: bigTotal }] }, session);
    const bigMs = performance.now() - s1;

    const period = { from: '2020-01-01', to: '2030-01-01' };
    const v = { canSeeProfit: true };
    const t = (f: () => unknown): number => { const s = performance.now(); f(); return performance.now() - s; };
    const sales = t(() => salesReport(ctx, period, v));
    const prods = t(() => productsReport(ctx, period, v));
    const stock = t(() => stockReport(ctx, v));
    const dash = t(() => dashboard(ctx, v));
    const b0 = performance.now();
    const info = await createBackup(ctx, 'manual', null);
    const backupMs = performance.now() - b0;
    console.log(`[perf] sale ${perSaleMs.toFixed(1)} ms avg, 25-line sale ${bigMs.toFixed(1)} ms | sales report ${sales.toFixed(0)} ms, products ${prods.toFixed(0)} ms, stock ${stock.toFixed(0)} ms, dashboard ${dash.toFixed(0)} ms | backup ${backupMs.toFixed(0)} ms (${(info.sizeBytes / 1e6).toFixed(1)} MB)`);

    expect(perSaleMs).toBeLessThan(50);
    expect(bigMs).toBeLessThan(150);
    for (const ms of [sales, prods, stock, dash]) expect(ms).toBeLessThan(1000);
    expect(backupMs).toBeLessThan(5000);
    expect(checkIntegrity(app.db).ok).toBe(true);
  }, 120_000);
});

describe('power cut during a write', () => {
  it('a process killed mid-transaction leaves the database consistent and the half-written rows gone', async () => {
    dir = mkdtempSync(join(tmpdir(), 'gpos-crash-'));
    app = AppRuntime.start({ appVersion: '0.0.0-test', dataDir: dir, platform, demo: true, quickStart: true });
    const file = app.paths.dbFile;
    const before = (app.db.prepare('SELECT COUNT(*) c FROM sales').get() as { c: number }).c;
    app.shutdown();
    app = null;

    // A separate process opens the real file, starts writing a sale in a transaction, and is killed before COMMIT.
    const script = `
      const D = require(${JSON.stringify(require.resolve('better-sqlite3'))});
      const db = new D(${JSON.stringify(file)});
      db.pragma('journal_mode = WAL'); db.pragma('synchronous = FULL'); db.pragma('foreign_keys = ON');
      const s = db.prepare('SELECT id AS store_id, (SELECT id FROM users LIMIT 1) AS uid, (SELECT device_id FROM shifts LIMIT 1) AS dev FROM stores').get();
      db.exec('BEGIN');
      const ins = db.prepare("INSERT INTO sales (id, store_id, device_id, receipt_no, user_id, total_centimes, occurred_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)");
      for (let i = 0; i < 2000; i++) ins.run('crash-' + i, s.store_id, s.dev, 900000 + i, s.uid, 100, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      process.stdout.write('READY\\n');
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ['-e', script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise<void>((resolve, reject) => {
      child.stdout.on('data', (d: Buffer) => { if (d.toString().includes('READY')) resolve(); });
      child.on('error', reject);
      child.on('exit', () => reject(new Error('child exited early')));
    });
    child.kill('SIGKILL');
    await new Promise((r) => child.on('exit', r));

    const { db } = openDatabase({ file });
    try {
      expect((db.prepare('SELECT COUNT(*) c FROM sales').get() as { c: number }).c).toBe(before);
      expect((db.prepare("SELECT COUNT(*) c FROM sales WHERE id LIKE 'crash-%'").get() as { c: number }).c).toBe(0);
      expect(checkIntegrity(db).ok).toBe(true);
      expect((db.pragma('integrity_check') as { integrity_check: string }[])[0]?.integrity_check).toBe('ok');
    } finally {
      db.close();
    }
    expect(existsSync(file)).toBe(true);
    void BetterSqlite3;
  }, 60_000);
});
