import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppRuntime, type PlatformAdapter } from '@main/app-runtime.js';
import { callHandler } from '@main/ipc/handlers.js';
import { checkIntegrity } from '@main/db/integrity.js';
import { isDemoRequested } from '@main/services/demo.service.js';
import { salesReport } from '@main/services/reports.service.js';
import { META_KEYS, setMeta } from '@main/services/meta.service.js';

let dir: string | null = null;
let app: AppRuntime | null = null;
afterEach(() => {
  app?.shutdown();
  app = null;
  if (dir !== null) rmSync(dir, { recursive: true, force: true });
  dir = null;
});
let relaunched = 0;
const platform = (): PlatformAdapter => ({ openPath: async () => true, saveFile: async () => ({ savedAs: null }), printHtml: async () => {}, listPrinters: async () => [], emit: () => {}, relaunch: () => { relaunched += 1; } });

describe('demo mode', () => {
  it('lives in its own folder with fake shop, users, catalogue and sales; the real shop stays untouched', () => {
    dir = mkdtempSync(join(tmpdir(), 'gpos-demo-'));
    app = AppRuntime.start({ appVersion: '0.0.0-test', dataDir: dir, platform: platform(), demo: true });
    expect(app.paths.dbFile).toBe(join(dir, 'demo', 'db', 'shop.db'));
    expect(existsSync(join(dir, 'db', 'shop.db'))).toBe(false);
    const boot = app.bootstrap();
    expect(boot.demo).toBe(true);
    expect(boot.store?.name).toContain('DEMO');
    expect(boot.userCount).toBe(2);
    const products = (app.db.prepare('SELECT COUNT(*) c FROM products').get() as { c: number }).c;
    expect(products).toBeGreaterThanOrEqual(400);
    const sales = (app.db.prepare("SELECT COUNT(*) c FROM sales WHERE doc_type = 'sale'").get() as { c: number }).c;
    expect(sales).toBeGreaterThan(50);
    const days = new Set((app.db.prepare("SELECT date(occurred_at) d FROM sales").all() as { d: string }[]).map((r) => r.d));
    expect(days.size).toBeGreaterThanOrEqual(10);
    const rep = salesReport(app.ctx, { from: '2020-01-01', to: '2030-01-01' }, { canSeeProfit: true });
    expect(rep.totals.netCentimes).toBeGreaterThan(0);
    const n = (sql: string): number => (app?.db.prepare(sql).get() as { c: number }).c;
    expect(n('SELECT COUNT(*) c FROM suppliers')).toBe(3);
    expect(n('SELECT COUNT(*) c FROM purchases')).toBe(3);
    expect(n('SELECT COUNT(*) c FROM customers WHERE balance_centimes > 0')).toBeGreaterThanOrEqual(3);
    expect(checkIntegrity(app.db).ok).toBe(true);
  });

  it('is never read-only even when a real trial would have ended, and says so in its licence status', () => {
    dir = mkdtempSync(join(tmpdir(), 'gpos-demo-'));
    app = AppRuntime.start({ appVersion: '0.0.0-test', dataDir: dir, platform: platform(), demo: true });
    setMeta(app.db, META_KEYS.trialStartedOn, '2020-01-01', new Date().toISOString());
    expect(app.licenseStatus()).toMatchObject({ readOnly: false, state: 'trial' });
  });

  it('is entered and left through the flag file, only by the owner', async () => {
    dir = mkdtempSync(join(tmpdir(), 'gpos-demo-'));
    app = AppRuntime.start({ appVersion: '0.0.0-test', dataDir: dir, platform: platform() });
    const run = async (channel: 'demo:set', payload: { on: boolean }) => callHandler(app as AppRuntime, channel, payload);
    expect((await run('demo:set', { on: true })).ok).toBe(false); // nobody is logged in
    await callHandler(app, 'firstRun:complete', { storeName: 'بقالة', ownerName: 'مالك', ownerPin: '1397' });
    const ownerId = ((await callHandler(app, 'auth:candidates', undefined)) as { ok: true; data: { id: string }[] }).data[0]?.id ?? '';
    await callHandler(app, 'auth:login', { userId: ownerId, pin: '1397' });
    const before = relaunched;
    expect((await run('demo:set', { on: true })).ok).toBe(true);
    expect(isDemoRequested(dir)).toBe(true);
    expect(relaunched).toBe(before + 1);
    expect((await run('demo:set', { on: false })).ok).toBe(true);
    expect(isDemoRequested(dir)).toBe(false);
  });
});

describe('demo restrictions', () => {
  it('starts every visit from a fresh fake shop, so nothing typed in the demo survives', () => {
    dir = mkdtempSync(join(tmpdir(), 'gpos-demo-'));
    app = AppRuntime.start({ appVersion: '0.0.0-test', dataDir: dir, platform: platform(), demo: true });
    app.db.prepare("UPDATE products SET name_ar = 'MARKER' WHERE id = (SELECT id FROM products LIMIT 1)").run();
    app.shutdown();
    app = AppRuntime.start({ appVersion: '0.0.0-test', dataDir: dir, platform: platform(), demo: true });
    expect((app.db.prepare("SELECT COUNT(*) c FROM products WHERE name_ar = 'MARKER'").get() as { c: number }).c).toBe(0);
  });
});
