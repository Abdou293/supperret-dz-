import { DEFAULT_ROLE_LIMITS, ROLE_PERMISSIONS, uuidv7, type AuthSession, type FinalizeSaleInput } from '@grocerypos/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { checkIntegrity } from '@main/db/integrity.js';
import { createCustomer } from '@main/services/customers.service.js';
import { finalizeSale } from '@main/services/sales.service.js';
import { openShift } from '@main/services/shifts.service.js';
import { stockOf } from '@main/services/stock.service.js';
import { enrollDevice, finishJoin, runSyncCycle, setLocalPinOnce, syncStatus, usersWithoutPin, disconnectSync } from '@main/services/sync.service.js';
import { verifyPin } from '@main/security/pin.js';
import { storedPinOf, type UserRow } from '@main/services/users.service.js';
import { addProduct, makeCatalogFixture } from './helpers/catalog.js';
import { FakeCloud } from './helpers/fake-cloud.js';
import { makeTestContext, type TestCtx } from './helpers/context.js';

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length > 0) cleanups.pop()?.(); });

const session = (userId: string): AuthSession => {
  const lim = DEFAULT_ROLE_LIMITS.owner;
  return { userId, userName: 'عبد القادر', role: 'owner', permissions: [...ROLE_PERMISSIONS.owner], maxDiscountBp: lim.maxDiscountBp, maxDiscountCentimes: lim.maxDiscountCentimes, loginAt: '2026-03-14T08:00:00.000Z' };
};
const PRICE = 14_000;   // centimes per unit in addProduct
const sale = (productId: string, qty: number, rest: Partial<FinalizeSaleInput> = {}): FinalizeSaleInput =>
  ({ clientRequestId: uuidv7(), lines: [{ productId, qtyThousandths: qty, barcodeUsed: null }], payments: [{ method: 'cash', amountCentimes: (PRICE * qty) / 1000 }], ...rest });
const count = (t: TestCtx, sql: string): number => (t.ctx.db.prepare(sql).get() as { c: number }).c;

function tillA() {
  const f = makeCatalogFixture();
  cleanups.push(() => f.t.cleanup());
  const cloud = new FakeCloud();
  cloud.issueCode('NEW-0001-AAAA', null);
  return { f, cloud, ctx: f.t.ctx, s: session(f.ownerId) };
}

describe('enrolment and push', () => {
  it('uploads the outbox, then is quiet', async () => {
    const { ctx, cloud, f } = tillA();
    addProduct(f, {}, { qtyThousandths: 10_000 });
    const before = count(f.t, "SELECT COUNT(*) c FROM sync_outbox WHERE status = 'pending'");
    expect(before).toBeGreaterThan(0);
    await enrollDevice(ctx, cloud.transport(), 'new-0001-aaaa', 'MACHINE-A');
    const r = await runSyncCycle(ctx, cloud.transport());
    expect(r.error).toBeNull();
    expect(r.pushed).toBe(before);
    expect(syncStatus(ctx).pending).toBe(0);
    expect((await runSyncCycle(ctx, cloud.transport())).pushed).toBe(0);
  });

  it('refuses a wrong code and does nothing when not enrolled', async () => {
    const { ctx, cloud } = tillA();
    await expect(enrollDevice(ctx, cloud.transport(), 'WRONG-CODE-1', 'M')).rejects.toMatchObject({ code: 'SYNC_FAILED' });
    expect((await runSyncCycle(ctx, cloud.transport())).pushed).toBe(0);
    expect(syncStatus(ctx).enrolled).toBe(false);
  });

  it('survives the network dying: rows stay pending and arrive later, exactly once', async () => {
    const { ctx, cloud, f } = tillA();
    addProduct(f, {}, { qtyThousandths: 5_000 });
    await enrollDevice(ctx, cloud.transport(), 'NEW-0001-AAAA', 'M');
    cloud.down = true;
    const down = await runSyncCycle(ctx, cloud.transport());
    expect(down.error).toBe('offline');
    expect(syncStatus(ctx).pending).toBeGreaterThan(0);
    expect(syncStatus(ctx).lastError).toBe('offline');
    cloud.down = false;
    await runSyncCycle(ctx, cloud.transport());
    expect(syncStatus(ctx).pending).toBe(0);
    const stored = [...cloud.rows.values()].filter((r) => r.table_name === 'products').length;
    expect(stored).toBe(1);
  });

  it('a lost reply (server committed, till never heard) is replayed without duplicates', async () => {
    const { ctx, cloud, f } = tillA();
    addProduct(f, {}, { qtyThousandths: 5_000 });
    await enrollDevice(ctx, cloud.transport(), 'NEW-0001-AAAA', 'M');
    cloud.dropNextReply = true;
    expect((await runSyncCycle(ctx, cloud.transport())).error).toBe('reply lost');
    const rowsAfterFirst = cloud.rows.size;
    expect(syncStatus(ctx).pending).toBeGreaterThan(0);
    await runSyncCycle(ctx, cloud.transport());
    expect(cloud.rows.size).toBe(rowsAfterFirst);
    expect(syncStatus(ctx).pending).toBe(0);
  });

  it('never sends PIN material to the cloud', async () => {
    const { ctx, cloud } = tillA();
    await enrollDevice(ctx, cloud.transport(), 'NEW-0001-AAAA', 'M');
    await runSyncCycle(ctx, cloud.transport());
    const users = [...cloud.rows.values()].filter((r) => r.table_name === 'users');
    expect(users.length).toBeGreaterThan(0);
    for (const u of users) expect(Object.keys(u.payload).some((k) => k.startsWith('pin_'))).toBe(false);
    expect(JSON.stringify([...cloud.rows.values()])).not.toContain('"pin_hash"');
  });

  it('a revoked token pauses sync but the till keeps selling', async () => {
    const { ctx, cloud, f, s } = tillA();
    const p = addProduct(f, {}, { qtyThousandths: 10_000 });
    openShift(ctx, { openingCashCentimes: 0 }, s);
    await enrollDevice(ctx, cloud.transport(), 'NEW-0001-AAAA', 'M');
    cloud.revokeAll();
    expect((await runSyncCycle(ctx, cloud.transport())).error).toBe('revoked');
    expect(syncStatus(ctx).paused).toBe(true);
    expect(() => finalizeSale(ctx, sale(p.id, 1_000), s)).not.toThrow();
    expect((await runSyncCycle(ctx, cloud.transport())).pushed).toBe(0);   // paused: no more attempts
    disconnectSync(ctx);
    expect(syncStatus(ctx).enrolled).toBe(false);
  });
});

describe('two tills, one store', () => {
  async function pair() {
    const a = tillA();
    const customer = createCustomer(a.ctx, { name: 'أحمد', phone: '0555123456' }, a.s);
    a.ctx.db.prepare('UPDATE customers SET credit_limit_centimes = 500_000 WHERE id = ?').run(customer.id);
    const p = addProduct(a.f, {}, { qtyThousandths: 20_000 });
    openShift(a.ctx, { openingCashCentimes: 0 }, a.s);
    finalizeSale(a.ctx, sale(p.id, 2_000), a.s);                                              // A sells 2 → 18
    finalizeSale(a.ctx, sale(p.id, 1_000, { customerId: customer.id, payments: [{ method: 'credit', amountCentimes: 14_000 }] }), a.s);   // 1 on credit → 17
    await enrollDevice(a.ctx, a.cloud.transport(), 'NEW-0001-AAAA', 'M-A');
    await runSyncCycle(a.ctx, a.cloud.transport());

    const b = makeTestContext();                                       // a brand-new PC: no shop yet
    cleanups.push(() => b.cleanup());
    a.cloud.issueCode('JOIN-0002-BBBB', 'cloud-1');
    await enrollDevice(b.ctx, a.cloud.transport(), 'JOIN-0002-BBBB', 'M-B');
    const r = await runSyncCycle(b.ctx, a.cloud.transport());
    return { a, b, p, customer, r };
  }

  it('the second PC receives the shop, its catalogue, stock, debts, and users without PINs', async () => {
    const { a, b, p, customer, r } = await pair();
    expect(r.error).toBeNull();
    expect(r.storeId).toBe(a.f.storeId);
    expect(finishJoin(b.ctx)).toBe(true);
    expect(b.ctx.storeId).toBe(a.f.storeId);
    expect(stockOf(b.ctx, p.id)).toBe(17_000);
    expect((b.ctx.db.prepare('SELECT balance_centimes b FROM customers WHERE id = ?').get(customer.id) as { b: number }).b).toBe(14_000);
    expect(count(b, 'SELECT COUNT(*) c FROM sales')).toBe(2);
    expect(checkIntegrity(b.ctx.db)).toMatchObject({ ok: true });
    expect(b.ctx.db.pragma('foreign_key_check')).toEqual([]);
    // PIN: the owner exists but cannot log in until a PIN is set on THIS till.
    const pending = usersWithoutPin(b.ctx);
    expect(pending.map((u) => u.role)).toEqual(['owner']);
    const row = b.ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(a.f.ownerId) as UserRow;
    expect(verifyPin('1397', storedPinOf(row))).toBe(false);
    setLocalPinOnce(b.ctx, a.f.ownerId, '4821');
    const row2 = b.ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(a.f.ownerId) as UserRow;
    expect(verifyPin('4821', storedPinOf(row2))).toBe(true);
    expect(() => setLocalPinOnce(b.ctx, a.f.ownerId, '9999')).toThrow();   // never overrides an existing PIN
    expect(usersWithoutPin(b.ctx)).toEqual([]);
  });

  it('both tills sell the same product; after syncing both agree on stock, and receipt numbers do not clash', async () => {
    const { a, b, p } = await pair();
    finishJoin(b.ctx);
    setLocalPinOnce(b.ctx, a.f.ownerId, '4821');
    const sb = session(a.f.ownerId);
    openShift(b.ctx, { openingCashCentimes: 0 }, sb);
    const first = finalizeSale(b.ctx, sale(p.id, 3_000), sb);          // B sells 3 → 14 (cloud view), A sells 4 → 10 once both synced
    const second = finalizeSale(a.ctx, sale(p.id, 4_000), a.s);        
    expect(first.receiptNo).toBe(1);                                    // both tills have a receipt #1…
    expect(second.receiptNo).toBe(3);
    for (let i = 0; i < 2; i += 1) { await runSyncCycle(b.ctx, a.cloud.transport()); await runSyncCycle(a.ctx, a.cloud.transport()); }
    expect(stockOf(a.ctx, p.id)).toBe(10_000);
    expect(stockOf(b.ctx, p.id)).toBe(10_000);
    expect(count(a.f.t, 'SELECT COUNT(*) c FROM sales')).toBe(4);
    expect(count(b, 'SELECT COUNT(*) c FROM sales')).toBe(4);
    expect(checkIntegrity(a.ctx.db).ok).toBe(true);
    expect(checkIntegrity(b.ctx.db).ok).toBe(true);
    expect(a.ctx.db.pragma('foreign_key_check')).toEqual([]);
    // Applying peer rows is never echoed back to the cloud.
    expect(syncStatus(a.ctx).pending).toBe(0);
    expect(syncStatus(b.ctx).pending).toBe(0);
  });

  it('a peer row is applied once even when pulled twice', async () => {
    const { a, b, p } = await pair();
    finishJoin(b.ctx);
    b.ctx.db.prepare("UPDATE sync_state SET value = '0' WHERE key = 'cloud.cursor'").run();   // pretend the cursor was lost
    await runSyncCycle(b.ctx, a.cloud.transport());
    expect(stockOf(b.ctx, p.id)).toBe(17_000);
  });
});

describe('setPin over IPC', () => {
  it('is refused without a session once any user has a PIN', async () => {
    const { AppRuntime } = await import('@main/app-runtime.js');
    const { callHandler } = await import('@main/ipc/handlers.js');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'gpos-sync-'));
    const app = AppRuntime.start({ appVersion: '0.0.0-test', dataDir: dir, platform: { openPath: async () => true, saveFile: async () => ({ savedAs: null }), printHtml: async () => {}, listPrinters: async () => [], emit: () => {} } });
    try {
      await callHandler(app, 'firstRun:complete', { storeName: 'بقالة', ownerName: 'مالك', ownerPin: '1397' });
      const r = await callHandler(app, 'sync:setPin', { userId: 'x', pin: '4821' });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(['NOT_AUTHENTICATED', 'PERMISSION_DENIED']).toContain(r.error.code);
      const e = await callHandler(app, 'sync:enroll', { code: 'AAAA-BBBB-CCCC' });
      expect(e.ok).toBe(false);                                     // shop exists + nobody logged in
    } finally { app.shutdown(); rmSync(dir, { recursive: true, force: true }); }
  });
});


describe('owner commands from the phone', () => {
  it('applies a remote price change once, audits it, syncs it back, and rejects nonsense', async () => {
    const { ctx, cloud, f } = tillA();
    const p = addProduct(f, {}, { qtyThousandths: 5_000 });
    await enrollDevice(ctx, cloud.transport(), 'NEW-0001-AAAA', 'M');
    cloud.queueCommand({ id: 'c1', kind: 'price.update', args: { product_id: p.id, price_centimes: 15_500 } });
    cloud.queueCommand({ id: 'c2', kind: 'price.update', args: { product_id: p.id, price_centimes: -5 } });
    cloud.queueCommand({ id: 'c3', kind: 'price.update', args: { product_id: 'nope', price_centimes: 100 } });
    cloud.queueCommand({ id: 'c4', kind: 'wipe.everything', args: {} });
    await runSyncCycle(ctx, cloud.transport());
    expect((ctx.db.prepare('SELECT price_centimes p FROM products WHERE id = ?').get(p.id) as { p: number }).p).toBe(15_500);
    expect(cloud.commandQueue.map((c) => c.status)).toEqual(['done', 'failed', 'failed', 'unsupported']);
    expect(count(f.t, "SELECT COUNT(*) c FROM audit_log WHERE action = 'product.price_changed'")).toBeGreaterThan(0);
    await runSyncCycle(ctx, cloud.transport());                       // second round: nothing re-applied
    expect((ctx.db.prepare('SELECT price_centimes p FROM products WHERE id = ?').get(p.id) as { p: number }).p).toBe(15_500);
    const synced = [...cloud.rows.values()].find((r) => r.table_name === 'products' && r.row_id === p.id);
    expect(synced?.payload.price_centimes).toBe(15_500);               // the new price reached the cloud (and the phone)
  });
});
