import { afterEach, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS, countAudit, listAudit, writeAudit } from '@main/services/audit.service.js';
import { nextBatch } from '@main/services/outbox.service.js';
import { makeTestContext, seedStore, type TestCtx } from './helpers/context.js';

let t: TestCtx | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
});

describe('writeAudit', () => {
  it('stores the entry with its metadata and queues it for the cloud', () => {
    t = makeTestContext();
    const { storeId } = seedStore(t);
    const id = writeAudit(t.ctx, {
      action: AUDIT_ACTIONS.saleVoided,
      userId: 'u1',
      userName: 'سمير',
      entityTable: 'sales',
      entityId: 'sale-1',
      reason: 'العميل غير رأيه',
      metadata: { total_centimes: 125_000 },
    });

    const entries = listAudit(t.ctx.db, storeId, { action: AUDIT_ACTIONS.saleVoided });
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(entry?.id).toBe(id);
    expect(entry?.userName).toBe('سمير');
    expect(entry?.reason).toBe('العميل غير رأيه');
    expect(entry?.metadata).toEqual({ total_centimes: 125_000 });

    expect(nextBatch(t.ctx.db).some((r) => r.table_name === 'audit_log' && r.row_id === id)).toBe(true);
  });

  it('accepts a bare action with no user (a system event)', () => {
    t = makeTestContext();
    const { storeId } = seedStore(t);
    writeAudit(t.ctx, { action: AUDIT_ACTIONS.integrityProblem });
    const entry = listAudit(t.ctx.db, storeId, { action: AUDIT_ACTIONS.integrityProblem })[0];
    expect(entry?.userId).toBeNull();
    expect(entry?.metadata).toBeNull();
  });
});

describe('listAudit', () => {
  function seedEntries(ctx: TestCtx, storeId: string): void {
    ctx.setNow('2026-03-14T08:00:00.000Z');
    writeAudit(ctx.ctx, { action: 'sale.voided', userId: 'u1', userName: 'أ' });
    ctx.setNow('2026-03-15T08:00:00.000Z');
    writeAudit(ctx.ctx, { action: 'sale.discount', userId: 'u2', userName: 'ب' });
    ctx.setNow('2026-03-16T08:00:00.000Z');
    writeAudit(ctx.ctx, { action: 'stock.adjusted', userId: 'u1', userName: 'أ', entityId: 'p9' });
    expect(countAudit(ctx.ctx.db, storeId)).toBeGreaterThanOrEqual(3);
  }

  it('returns newest first', () => {
    t = makeTestContext();
    const { storeId } = seedStore(t);
    seedEntries(t, storeId);
    const all = listAudit(t.ctx.db, storeId);
    const times = all.map((e) => e.createdAt);
    expect([...times].sort().reverse()).toEqual(times);
  });

  it('filters by action, prefix, user, entity and date range', () => {
    t = makeTestContext();
    const { storeId } = seedStore(t);
    seedEntries(t, storeId);

    expect(listAudit(t.ctx.db, storeId, { action: 'sale.voided' })).toHaveLength(1);
    expect(listAudit(t.ctx.db, storeId, { actionPrefix: 'sale.' })).toHaveLength(2);
    expect(listAudit(t.ctx.db, storeId, { userId: 'u1' })).toHaveLength(2);
    expect(listAudit(t.ctx.db, storeId, { entityId: 'p9' })).toHaveLength(1);
    expect(
      listAudit(t.ctx.db, storeId, { fromIso: '2026-03-15T00:00:00.000Z', toIso: '2026-03-16T00:00:00.000Z' }),
    ).toHaveLength(1);
    expect(listAudit(t.ctx.db, storeId, { action: 'nothing.here' })).toHaveLength(0);
  });

  it('pages with limit and offset', () => {
    t = makeTestContext();
    const { storeId } = seedStore(t);
    for (let i = 0; i < 10; i += 1) {
      t.setNow(new Date(Date.parse('2026-03-14T08:00:00.000Z') + i * 60_000).toISOString());
      writeAudit(t.ctx, { action: 'test.page', metadata: { i } });
    }
    const page1 = listAudit(t.ctx.db, storeId, { action: 'test.page', limit: 4 });
    const page2 = listAudit(t.ctx.db, storeId, { action: 'test.page', limit: 4, offset: 4 });
    expect(page1).toHaveLength(4);
    expect(page2).toHaveLength(4);
    expect(page1.map((e) => e.id)).not.toEqual(page2.map((e) => e.id));
    expect(countAudit(t.ctx.db, storeId, { actionPrefix: 'test.' })).toBe(10);
  });

  it('isolates stores from each other', () => {
    t = makeTestContext();
    const { storeId } = seedStore(t);
    writeAudit(t.ctx, { action: 'test.mine' });
    expect(listAudit(t.ctx.db, 'some-other-store')).toHaveLength(0);
    expect(listAudit(t.ctx.db, storeId).length).toBeGreaterThan(0);
  });
});
