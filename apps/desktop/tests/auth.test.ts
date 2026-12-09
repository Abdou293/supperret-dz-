import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '@grocerypos/shared';
import {
  can,
  login,
  LOCK_DURATION_MS,
  loginCandidates,
  logout,
  MAX_FAILED_ATTEMPTS,
  requirePermission,
  resolvePermissions,
  unlockUser,
} from '@main/services/auth.service.js';
import { createUser } from '@main/services/users.service.js';
import { listAudit } from '@main/services/audit.service.js';
import { makeTestContext, seedStore, type TestCtx } from './helpers/context.js';

let t: TestCtx | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
});

function setup(): { t: TestCtx; ownerId: string; storeId: string } {
  const made = makeTestContext();
  t = made;
  const { storeId, ownerUserId } = seedStore(made);
  return { t: made, ownerId: ownerUserId, storeId };
}

describe('login', () => {
  it('accepts the right PIN and returns resolved permissions', () => {
    const { t: ctx, ownerId } = setup();
    const result = login(ctx.ctx, { userId: ownerId, pin: '1397' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.session.role).toBe('owner');
    expect(result.session.userName).toBe('عبد القادر');
    expect(result.session.permissions).toContain('pos.sell');
    expect(result.session.permissions).toContain('report.profit');
  });

  it('rejects the wrong PIN and counts the attempt', () => {
    const { t: ctx, ownerId } = setup();
    const result = login(ctx.ctx, { userId: ownerId, pin: '9999' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('invalid_pin');
    expect(result.attemptsLeft).toBe(MAX_FAILED_ATTEMPTS - 1);
  });

  it('locks the account after too many failures and unlocks itself later', () => {
    const { t: ctx, ownerId } = setup();
    for (let i = 0; i < MAX_FAILED_ATTEMPTS - 1; i += 1) {
      login(ctx.ctx, { userId: ownerId, pin: '9999' });
    }
    const locking = login(ctx.ctx, { userId: ownerId, pin: '9999' });
    expect(locking.ok).toBe(false);
    if (locking.ok) return;
    expect(locking.reason).toBe('locked');
    expect(locking.lockedUntil).not.toBeNull();

    // Even the correct PIN is refused while locked.
    const whileLocked = login(ctx.ctx, { userId: ownerId, pin: '1397' });
    expect(whileLocked.ok).toBe(false);
    if (!whileLocked.ok) expect(whileLocked.reason).toBe('locked');

    ctx.advance(LOCK_DURATION_MS + 1_000);
    expect(login(ctx.ctx, { userId: ownerId, pin: '1397' }).ok).toBe(true);
  });

  it('clears the failure counter on a successful login', () => {
    const { t: ctx, ownerId } = setup();
    login(ctx.ctx, { userId: ownerId, pin: '9999' });
    expect(login(ctx.ctx, { userId: ownerId, pin: '1397' }).ok).toBe(true);
    const after = login(ctx.ctx, { userId: ownerId, pin: '9999' });
    expect(after.ok).toBe(false);
    if (!after.ok) expect(after.attemptsLeft).toBe(MAX_FAILED_ATTEMPTS - 1);
  });

  it('lets an owner unlock an account early', () => {
    const { t: ctx, ownerId } = setup();
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) login(ctx.ctx, { userId: ownerId, pin: '9999' });
    unlockUser(ctx.ctx, ownerId, null);
    expect(login(ctx.ctx, { userId: ownerId, pin: '1397' }).ok).toBe(true);
  });

  it('refuses an inactive user and an unknown id', () => {
    const { t: ctx } = setup();
    const cashier = createUser(ctx.ctx, { name: 'سمير', role: 'cashier', pin: '2468' });
    const unknown = login(ctx.ctx, { userId: 'nope', pin: '1397' });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.reason).toBe('not_found');

    ctx.ctx.db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(cashier.id);
    const inactive = login(ctx.ctx, { userId: cashier.id, pin: '2468' });
    expect(inactive.ok).toBe(false);
    if (!inactive.ok) expect(inactive.reason).toBe('inactive');
  });

  it('writes an audit entry for every attempt', () => {
    const { t: ctx, ownerId, storeId } = setup();
    login(ctx.ctx, { userId: ownerId, pin: '9999' });
    login(ctx.ctx, { userId: ownerId, pin: '1397' });
    const entries = listAudit(ctx.ctx.db, storeId, { actionPrefix: 'auth.' });
    const actions = entries.map((e) => e.action);
    expect(actions).toContain('auth.login_failed');
    expect(actions).toContain('auth.login');
  });

  it('never leaks the PIN into the audit log', () => {
    const { t: ctx, ownerId, storeId } = setup();
    login(ctx.ctx, { userId: ownerId, pin: '1397' });
    const json = JSON.stringify(listAudit(ctx.ctx.db, storeId));
    expect(json).not.toContain('1397');
  });
});

describe('logout', () => {
  it('records the logout and tolerates no session', () => {
    const { t: ctx, ownerId, storeId } = setup();
    const result = login(ctx.ctx, { userId: ownerId, pin: '1397' });
    if (!result.ok) throw new Error('login failed');
    logout(ctx.ctx, result.session);
    expect(listAudit(ctx.ctx.db, storeId, { action: 'auth.logout' })).toHaveLength(1);
    expect(() => logout(ctx.ctx, null)).not.toThrow();
  });
});

describe('loginCandidates', () => {
  it('lists active users with their lock state', () => {
    const { t: ctx, ownerId } = setup();
    createUser(ctx.ctx, { name: 'سمير', role: 'cashier', pin: '2468' });
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) login(ctx.ctx, { userId: ownerId, pin: '9999' });

    const list = loginCandidates(ctx.ctx);
    expect(list).toHaveLength(2);
    expect(list.find((u) => u.id === ownerId)?.locked).toBe(true);
    expect(list.find((u) => u.name === 'سمير')?.locked).toBe(false);
  });
});

describe('permission guards', () => {
  it('resolves role + grants - revoked', () => {
    expect(resolvePermissions('cashier', ['pos.void_sale'], [])).toContain('pos.void_sale');
    expect(resolvePermissions('cashier', [], ['pos.sell'])).not.toContain('pos.sell');
    expect(resolvePermissions('owner', [], ['report.profit'])).not.toContain('report.profit');
  });

  it('throws NOT_AUTHENTICATED without a session', () => {
    expect(() => requirePermission(null, 'pos.sell')).toThrow(AppError);
    try {
      requirePermission(null, 'pos.sell');
    } catch (error) {
      expect((error as AppError).code).toBe('NOT_AUTHENTICATED');
    }
  });

  it('throws PERMISSION_DENIED for a cashier voiding a sale', () => {
    const { t: ctx } = setup();
    const cashier = createUser(ctx.ctx, { name: 'سمير', role: 'cashier', pin: '2468' });
    const result = login(ctx.ctx, { userId: cashier.id, pin: '2468' });
    if (!result.ok) throw new Error('login failed');

    expect(() => requirePermission(result.session, 'pos.sell')).not.toThrow();
    expect(() => requirePermission(result.session, 'pos.void_sale')).toThrow(/may not/);
    try {
      requirePermission(result.session, 'pos.void_sale');
    } catch (error) {
      expect((error as AppError).code).toBe('PERMISSION_DENIED');
    }
    expect(can(result.session, 'pos.sell')).toBe(true);
    expect(can(result.session, 'report.profit')).toBe(false);
    expect(can(null, 'pos.sell')).toBe(false);
  });

  it('honours a per-user grant through the whole login path', () => {
    const { t: ctx } = setup();
    const cashier = createUser(ctx.ctx, {
      name: 'نبيل',
      role: 'cashier',
      pin: '3579',
      grants: ['pos.discount_line'],
    });
    const result = login(ctx.ctx, { userId: cashier.id, pin: '3579' });
    if (!result.ok) throw new Error('login failed');
    expect(() => requirePermission(result.session, 'pos.discount_line')).not.toThrow();
  });
});
