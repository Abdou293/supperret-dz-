import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '@grocerypos/shared';
import { completeFirstRun, nextCounter, readStore, updateStore } from '@main/services/store.service.js';
import { readSettings } from '@main/services/settings.service.js';
import { listUsers } from '@main/services/users.service.js';
import { listAudit } from '@main/services/audit.service.js';
import { outboxCounts, nextBatch } from '@main/services/outbox.service.js';
import { makeTestContext, type TestCtx } from './helpers/context.js';

let t: TestCtx | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
});

describe('completeFirstRun', () => {
  it('creates the store, the owner and the settings in one go', () => {
    t = makeTestContext();
    const result = completeFirstRun(t.ctx, {
      storeName: 'بقالة النور',
      addressLine: 'حي 5 جويلية، باتنة',
      phone: '0661234567',
      receiptFooter: 'شكرا لزيارتكم',
      ownerName: 'عبد القادر',
      ownerPin: '1397',
      settings: { paperWidth: 58, language: 'ar' },
    });

    expect(result.store.name).toBe('بقالة النور');
    expect(result.store.currencyLabel).toBe('DA');
    expect(result.settings.firstRunCompleted).toBe(true);
    expect(result.settings.paperWidth).toBe(58);

    const users = listUsers(t.ctx.db, result.store.id);
    expect(users).toHaveLength(1);
    expect(users[0]?.role).toBe('owner');
    expect(readStore(t.ctx.db)?.id).toBe(result.store.id);
    expect(t.ctx.storeId).toBe(result.store.id);
  });

  it('refuses to run twice', () => {
    t = makeTestContext();
    completeFirstRun(t.ctx, { storeName: 'بقالة', ownerName: 'مالك', ownerPin: '1397' });
    expect(() => completeFirstRun(t!.ctx, { storeName: 'أخرى', ownerName: 'مالك', ownerPin: '1397' })).toThrow(
      AppError,
    );
  });

  it('rolls everything back when the owner PIN is rejected', () => {
    t = makeTestContext();
    expect(() => completeFirstRun(t!.ctx, { storeName: 'بقالة', ownerName: 'مالك', ownerPin: '0000' })).toThrow(
      /pin\.error\.all_same/,
    );
    // Nothing must be left behind: no store, no user, no settings, no outbox row.
    expect(readStore(t.ctx.db)).toBeNull();
    expect(
      t.ctx.db.prepare<[], { c: number }>('SELECT COUNT(*) AS c FROM users').get()?.c,
    ).toBe(0);
    expect(readSettings(t.ctx.db).firstRunCompleted).toBe(false);
    expect(outboxCounts(t.ctx.db).total).toBe(0);
  });

  it('rejects a store name that is too short', () => {
    t = makeTestContext();
    expect(() => completeFirstRun(t!.ctx, { storeName: 'ب', ownerName: 'مالك', ownerPin: '1397' })).toThrow(
      /storeName|2\.\.60/,
    );
  });

  it('queues the store and owner for the cloud, without the PIN hash', () => {
    t = makeTestContext();
    completeFirstRun(t.ctx, { storeName: 'بقالة النور', ownerName: 'عبد القادر', ownerPin: '1397' });
    const batch = nextBatch(t.ctx.db);
    const tables = batch.map((r) => r.table_name);
    expect(tables).toContain('stores');
    expect(tables).toContain('users');

    const userRow = batch.find((r) => r.table_name === 'users');
    const payload = JSON.parse(userRow?.payload ?? '{}') as Record<string, unknown>;
    expect(payload.pin_hash).toBeUndefined();
    expect(payload.pin_salt).toBeUndefined();
    expect(payload.name).toBe('عبد القادر');
  });

  it('writes an audit entry', () => {
    t = makeTestContext();
    const { store } = completeFirstRun(t.ctx, { storeName: 'بقالة', ownerName: 'مالك', ownerPin: '1397' });
    const entries = listAudit(t.ctx.db, store.id, { action: 'system.first_run_completed' });
    expect(entries).toHaveLength(1);
    expect(entries[0]?.entityId).toBe(store.id);
  });

  it('seeds the receipt counter', () => {
    t = makeTestContext();
    const { store } = completeFirstRun(t.ctx, { storeName: 'بقالة', ownerName: 'مالك', ownerPin: '1397' });
    expect(nextCounter(t.ctx.db, 'receipt_no', store.id)).toBe(1);
    expect(nextCounter(t.ctx.db, 'receipt_no', store.id)).toBe(2);
    expect(nextCounter(t.ctx.db, 'purchase_no', store.id)).toBe(1);
  });
});

describe('updateStore', () => {
  it('edits the shop identity and audits the change', () => {
    t = makeTestContext();
    const { store } = completeFirstRun(t.ctx, { storeName: 'بقالة', ownerName: 'مالك', ownerPin: '1397' });
    const updated = updateStore(
      t.ctx,
      { name: 'بقالة الأمل', phone: '0770000000', receiptFooter: 'مرحبا' },
      { id: 'u1', name: 'مالك' },
    );
    expect(updated.name).toBe('بقالة الأمل');
    expect(updated.phone).toBe('0770000000');
    expect(listAudit(t.ctx.db, store.id, { action: 'settings.changed' })).toHaveLength(1);
  });

  it('rejects an empty name', () => {
    t = makeTestContext();
    completeFirstRun(t.ctx, { storeName: 'بقالة', ownerName: 'مالك', ownerPin: '1397' });
    expect(() => updateStore(t!.ctx, { name: ' ' }, null)).toThrow(AppError);
  });
});

describe('nextCounter', () => {
  it('never returns the same number twice, even under rapid use', () => {
    t = makeTestContext();
    const { store } = completeFirstRun(t.ctx, { storeName: 'بقالة', ownerName: 'مالك', ownerPin: '1397' });
    const seen = new Set<number>();
    for (let i = 0; i < 500; i += 1) seen.add(nextCounter(t.ctx.db, 'receipt_no', store.id));
    expect(seen.size).toBe(500);
  });
});
