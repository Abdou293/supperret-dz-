import { afterEach, describe, expect, it } from 'vitest';
import { uuidv7 } from '@grocerypos/shared';
import {
  enqueue,
  isSyncedTable,
  markFailed,
  markSynced,
  nextBatch,
  outboxCounts,
  pruneSynced,
  sanitizeForSync,
  SYNCED_TABLES,
} from '@main/services/outbox.service.js';
import { withTransaction } from '@main/db/connection.js';
import { makeTestContext, seedStore, type TestCtx } from './helpers/context.js';

let t: TestCtx | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
});

describe('table allow-list', () => {
  it('knows the synced tables and ignores local-only ones', () => {
    expect(isSyncedTable('sales')).toBe(true);
    expect(isSyncedTable('stock_movements')).toBe(true);
    expect(isSyncedTable('held_carts')).toBe(false);
    expect(isSyncedTable('settings')).toBe(false);
    expect(isSyncedTable('app_meta')).toBe(false);
    expect(isSyncedTable('sync_outbox')).toBe(false);
    expect(new Set(SYNCED_TABLES).size).toBe(SYNCED_TABLES.length);
  });

  it('strips PIN material from a user payload', () => {
    const clean = sanitizeForSync('users', {
      id: 'u1',
      name: 'سمير',
      pin_hash: Buffer.from('secret'),
      pin_salt: Buffer.from('salt'),
      pin_params: '{}',
      locked_until: null,
    });
    expect(clean).toEqual({ id: 'u1', name: 'سمير' });
  });

  it('leaves other tables untouched', () => {
    const row = { id: 's1', total_centimes: 1_000 };
    expect(sanitizeForSync('sales', row)).toEqual(row);
  });
});

describe('enqueue', () => {
  it('queues a synced table and skips an unsynced one', () => {
    t = makeTestContext();
    const { storeId } = seedStore(t);
    const before = outboxCounts(t.ctx.db).total;

    const id = enqueue(t.ctx.db, {
      table: 'sales',
      rowId: uuidv7(),
      op: 'insert',
      payload: { total_centimes: 1_000 },
      storeId,
      deviceId: t.ctx.deviceId,
    });
    expect(id).not.toBeNull();

    const skipped = enqueue(t.ctx.db, {
      table: 'held_carts',
      rowId: uuidv7(),
      op: 'insert',
      payload: {},
      storeId,
      deviceId: t.ctx.deviceId,
    });
    expect(skipped).toBeNull();
    expect(outboxCounts(t.ctx.db).total).toBe(before + 1);
  });

  it('rolls back with the transaction it belongs to', () => {
    t = makeTestContext();
    const { storeId } = seedStore(t);
    const before = outboxCounts(t.ctx.db).total;

    expect(() =>
      withTransaction(t!.ctx.db, () => {
        enqueue(t!.ctx.db, {
          table: 'sales',
          rowId: uuidv7(),
          op: 'insert',
          payload: {},
          storeId,
          deviceId: t!.ctx.deviceId,
        });
        throw new Error('something went wrong after the enqueue');
      }),
    ).toThrow();

    expect(outboxCounts(t.ctx.db).total).toBe(before);
  });

  it('orders strictly by seq, not by timestamp', () => {
    t = makeTestContext();
    const { storeId } = seedStore(t);
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      // Clock goes BACKWARDS; the queue order must not care.
      t.setNow(new Date(Date.parse('2026-03-14T08:00:00.000Z') - i * 1_000).toISOString());
      const id = enqueue(
        t.ctx.db,
        { table: 'sales', rowId: uuidv7(), op: 'insert', payload: { i }, storeId, deviceId: t.ctx.deviceId },
        t.ctx.now(),
      );
      if (id !== null) ids.push(id);
    }
    const batch = nextBatch(t.ctx.db).filter((r) => ids.includes(r.id));
    expect(batch.map((r) => r.id)).toEqual(ids);
    expect(batch.map((r) => r.seq)).toEqual([...batch.map((r) => r.seq)].sort((a, b) => a - b));
  });
});

describe('batch lifecycle', () => {
  it('moves rows from pending to synced and prunes them later', () => {
    t = makeTestContext();
    const { storeId } = seedStore(t);
    const id = enqueue(t.ctx.db, {
      table: 'sales',
      rowId: uuidv7(),
      op: 'insert',
      payload: {},
      storeId,
      deviceId: t.ctx.deviceId,
    });
    expect(id).not.toBeNull();
    if (id === null) return;

    const pendingBefore = outboxCounts(t.ctx.db).pending;
    expect(markSynced(t.ctx.db, [id], t.ctx.now())).toBe(1);
    expect(outboxCounts(t.ctx.db).pending).toBe(pendingBefore - 1);
    expect(nextBatch(t.ctx.db).some((r) => r.id === id)).toBe(false);

    expect(pruneSynced(t.ctx.db, 14, new Date('2026-03-14T08:00:00.000Z'))).toBe(0);
    expect(pruneSynced(t.ctx.db, 14, new Date('2026-04-30T08:00:00.000Z'))).toBeGreaterThan(0);
  });

  it('retries a failed row and counts attempts', () => {
    t = makeTestContext();
    const { storeId } = seedStore(t);
    const id = enqueue(t.ctx.db, {
      table: 'sales',
      rowId: uuidv7(),
      op: 'insert',
      payload: {},
      storeId,
      deviceId: t.ctx.deviceId,
    });
    if (id === null) throw new Error('not queued');

    markFailed(t.ctx.db, [id], 'network down', t.ctx.now());
    const counts = outboxCounts(t.ctx.db);
    expect(counts.failed).toBe(1);
    // A failed row is retried: it must still appear in the next batch.
    const row = nextBatch(t.ctx.db).find((r) => r.id === id);
    expect(row?.attempts).toBe(1);

    markFailed(t.ctx.db, [id], 'still down', t.ctx.now());
    expect(nextBatch(t.ctx.db).find((r) => r.id === id)?.attempts).toBe(2);

    markSynced(t.ctx.db, [id], t.ctx.now());
    expect(outboxCounts(t.ctx.db).failed).toBe(0);
  });

  it('truncates a very long error message', () => {
    t = makeTestContext();
    const { storeId } = seedStore(t);
    const id = enqueue(t.ctx.db, {
      table: 'sales',
      rowId: uuidv7(),
      op: 'insert',
      payload: {},
      storeId,
      deviceId: t.ctx.deviceId,
    });
    if (id === null) throw new Error('not queued');
    markFailed(t.ctx.db, [id], 'x'.repeat(5_000), t.ctx.now());
    const stored = t.ctx.db
      .prepare<[string], { last_error: string }>('SELECT last_error FROM sync_outbox WHERE id = ?')
      .get(id);
    expect(stored?.last_error.length).toBe(500);
  });

  it('handles an empty id list', () => {
    t = makeTestContext();
    expect(markSynced(t.ctx.db, [])).toBe(0);
    expect(markFailed(t.ctx.db, [], 'x')).toBe(0);
  });
});
