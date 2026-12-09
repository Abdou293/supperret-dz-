import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '@grocerypos/shared';
import { changePin, countUsers, createUser, effectiveLimits, listUsers, updateUser } from '@main/services/users.service.js';
import { login } from '@main/services/auth.service.js';
import { listAudit } from '@main/services/audit.service.js';
import { nextBatch } from '@main/services/outbox.service.js';
import { makeTestContext, seedStore, type TestCtx } from './helpers/context.js';

let t: TestCtx | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
});

function setup(): { ctx: TestCtx; storeId: string; ownerId: string } {
  const made = makeTestContext();
  t = made;
  const { storeId, ownerUserId } = seedStore(made);
  return { ctx: made, storeId, ownerId: ownerUserId };
}

describe('createUser', () => {
  it('creates a cashier who can log in', () => {
    const { ctx } = setup();
    const user = createUser(ctx.ctx, { name: 'سمير', role: 'cashier', pin: '2468' });
    expect(user.role).toBe('cashier');
    expect(user.active).toBe(true);
    expect(login(ctx.ctx, { userId: user.id, pin: '2468' }).ok).toBe(true);
  });

  it('refuses a duplicate name in the same store', () => {
    const { ctx } = setup();
    createUser(ctx.ctx, { name: 'سمير', role: 'cashier', pin: '2468' });
    expect(() => createUser(ctx.ctx, { name: ' سمير ', role: 'manager', pin: '3579' })).toThrow(/already exists/);
  });

  it('refuses a name that is too short and an unknown permission', () => {
    const { ctx } = setup();
    expect(() => createUser(ctx.ctx, { name: 'س', role: 'cashier', pin: '2468' })).toThrow(AppError);
    expect(() =>
      createUser(ctx.ctx, {
        name: 'كمال',
        role: 'cashier',
        pin: '2468',
        grants: ['pos.fly' as never],
      }),
    ).toThrow(/unknown permission/);
  });

  it('queues the new user for the cloud without PIN material', () => {
    const { ctx } = setup();
    const user = createUser(ctx.ctx, { name: 'سمير', role: 'cashier', pin: '2468' });
    const row = nextBatch(ctx.ctx.db).find((r) => r.table_name === 'users' && r.row_id === user.id);
    expect(row).toBeDefined();
    const payload = JSON.parse(row?.payload ?? '{}') as Record<string, unknown>;
    expect(Object.keys(payload)).not.toContain('pin_hash');
    expect(Object.keys(payload)).not.toContain('pin_params');
  });

  it('counts only active users', () => {
    const { ctx, storeId } = setup();
    const u = createUser(ctx.ctx, { name: 'سمير', role: 'cashier', pin: '2468' });
    expect(countUsers(ctx.ctx.db, storeId)).toBe(2);
    updateUser(ctx.ctx, { id: u.id, active: false });
    expect(countUsers(ctx.ctx.db, storeId)).toBe(1);
    expect(listUsers(ctx.ctx.db, storeId)).toHaveLength(1);
    expect(listUsers(ctx.ctx.db, storeId, { includeInactive: true })).toHaveLength(2);
  });
});

describe('updateUser', () => {
  it('changes the role and audits before/after', () => {
    const { ctx, storeId } = setup();
    const u = createUser(ctx.ctx, { name: 'سمير', role: 'cashier', pin: '2468' });
    const updated = updateUser(ctx.ctx, { id: u.id, role: 'manager', actorUserName: 'مالك' });
    expect(updated.role).toBe('manager');
    const audit = listAudit(ctx.ctx.db, storeId, { action: 'user.updated' });
    expect(audit).toHaveLength(1);
    expect((audit[0]?.metadata?.before as Record<string, unknown>)?.role).toBe('cashier');
    expect((audit[0]?.metadata?.after as Record<string, unknown>)?.role).toBe('manager');
  });

  it('never leaves the shop without an active owner', () => {
    const { ctx, ownerId } = setup();
    expect(() => updateUser(ctx.ctx, { id: ownerId, active: false })).toThrow(/at least one active owner/);
    expect(() => updateUser(ctx.ctx, { id: ownerId, role: 'cashier' })).toThrow(/at least one active owner/);

    // With a second owner present, demoting the first is allowed.
    createUser(ctx.ctx, { name: 'مالك ثاني', role: 'owner', pin: '8642' });
    expect(() => updateUser(ctx.ctx, { id: ownerId, role: 'manager' })).not.toThrow();
  });

  it('rejects an unknown user', () => {
    const { ctx } = setup();
    expect(() => updateUser(ctx.ctx, { id: 'nope', name: 'x' })).toThrow(/not found/i);
  });

  it('applies per-user discount limits', () => {
    const { ctx } = setup();
    const u = createUser(ctx.ctx, { name: 'سمير', role: 'manager', pin: '2468', maxDiscountBp: 500 });
    expect(effectiveLimits(u).maxDiscountBp).toBe(500);
    const plain = createUser(ctx.ctx, { name: 'نبيل', role: 'manager', pin: '3579' });
    expect(effectiveLimits(plain).maxDiscountBp).toBe(2_000);
    expect(effectiveLimits({ ...plain, role: 'cashier' }).maxDiscountBp).toBe(0);
  });
});

describe('changePin', () => {
  it('replaces the PIN, clears any lock, and audits it', () => {
    const { ctx, storeId } = setup();
    const u = createUser(ctx.ctx, { name: 'سمير', role: 'cashier', pin: '2468' });
    changePin(ctx.ctx, { userId: u.id, newPin: '9753', actorUserName: 'مالك' });
    expect(login(ctx.ctx, { userId: u.id, pin: '2468' }).ok).toBe(false);
    expect(login(ctx.ctx, { userId: u.id, pin: '9753' }).ok).toBe(true);
    expect(listAudit(ctx.ctx.db, storeId, { action: 'auth.pin_changed' })).toHaveLength(1);
  });

  it('refuses a weak PIN and leaves the old one working', () => {
    const { ctx } = setup();
    const u = createUser(ctx.ctx, { name: 'سمير', role: 'cashier', pin: '2468' });
    expect(() => changePin(ctx.ctx, { userId: u.id, newPin: '1111' })).toThrow(AppError);
    expect(login(ctx.ctx, { userId: u.id, pin: '2468' }).ok).toBe(true);
  });
});
