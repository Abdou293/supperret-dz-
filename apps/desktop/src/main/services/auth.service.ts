import {
  AppError,
  hasPermission,
  permissionsForRole,
  type AuthSession,
  type Permission,
} from '@grocerypos/shared';
import { withTransaction } from '../db/connection.js';
import { verifyPin } from '../security/pin.js';
import { AUDIT_ACTIONS, writeAudit } from './audit.service.js';
import { effectiveLimits, findUserRow, listUsers, mapUser, storedPinOf } from './users.service.js';
import { requireStoreId, type AppContext } from './context.js';

/**
 * PIN login for the till.
 *
 * Lock-out policy: 5 wrong PINs lock that user for 5 minutes; the counter and
 * the lock live on the user row, so restarting the app does not clear them.
 * Every attempt — success or failure — lands in the audit log, which is how an
 * owner notices somebody trying PINs on the cashier account at night.
 */

export const MAX_FAILED_ATTEMPTS = 5;
export const LOCK_DURATION_MS = 5 * 60 * 1000;

export interface LoginInput {
  userId: string;
  pin: string;
}

export interface LoginFailure {
  ok: false;
  reason: 'invalid_pin' | 'locked' | 'inactive' | 'not_found';
  /** Attempts left before the account locks. */
  attemptsLeft: number;
  /** When the lock expires, for the 'locked' reason. */
  lockedUntil: string | null;
}

export interface LoginSuccess {
  ok: true;
  session: AuthSession;
}

export type LoginResult = LoginSuccess | LoginFailure;

/** Resolves a user's effective permissions once, at login. */
export function resolvePermissions(
  role: AuthSession['role'],
  grants: readonly Permission[],
  revoked: readonly Permission[],
): Permission[] {
  const all = new Set<Permission>([...permissionsForRole(role), ...grants]);
  for (const r of revoked) all.delete(r);
  return [...all];
}

/**
 * Verifies a PIN and, on success, returns the till session.
 *
 * Never throws for a wrong PIN: the caller shows a friendly Arabic message and
 * the attempt counter does its job.
 */
export function login(ctx: AppContext, input: LoginInput): LoginResult {
  const storeId = requireStoreId(ctx);
  const now = ctx.now();
  const nowMs = Date.parse(now);

  const row = findUserRow(ctx.db, input.userId);
  if (row === null || row.store_id !== storeId) {
    writeAudit(ctx, {
      action: AUDIT_ACTIONS.loginFailed,
      entityTable: 'users',
      entityId: input.userId,
      metadata: { reason: 'not_found' },
    });
    return { ok: false, reason: 'not_found', attemptsLeft: MAX_FAILED_ATTEMPTS, lockedUntil: null };
  }

  if (row.active !== 1) {
    writeAudit(ctx, {
      action: AUDIT_ACTIONS.loginFailed,
      userId: row.id,
      userName: row.name,
      metadata: { reason: 'inactive' },
    });
    return { ok: false, reason: 'inactive', attemptsLeft: 0, lockedUntil: null };
  }

  if (row.locked_until !== null && Date.parse(row.locked_until) > nowMs) {
    return { ok: false, reason: 'locked', attemptsLeft: 0, lockedUntil: row.locked_until };
  }

  const good = verifyPin(input.pin, storedPinOf(row));

  if (!good) {
    const attempts = row.failed_attempts + 1;
    const shouldLock = attempts >= MAX_FAILED_ATTEMPTS;
    const lockedUntil = shouldLock ? new Date(nowMs + LOCK_DURATION_MS).toISOString() : null;

    withTransaction(ctx.db, () => {
      ctx.db
        .prepare('UPDATE users SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?')
        .run(attempts, lockedUntil, now, row.id);
      writeAudit(ctx, {
        action: shouldLock ? AUDIT_ACTIONS.accountLocked : AUDIT_ACTIONS.loginFailed,
        userId: row.id,
        userName: row.name,
        metadata: { attempts, lockedUntil },
      });
    });

    return {
      ok: false,
      reason: shouldLock ? 'locked' : 'invalid_pin',
      attemptsLeft: Math.max(0, MAX_FAILED_ATTEMPTS - attempts),
      lockedUntil,
    };
  }

  const user = mapUser(row);
  const limits = effectiveLimits(user);
  const session: AuthSession = {
    userId: user.id,
    userName: user.name,
    role: user.role,
    permissions: resolvePermissions(user.role, user.grants, user.revoked),
    maxDiscountBp: limits.maxDiscountBp,
    maxDiscountCentimes: limits.maxDiscountCentimes,
    loginAt: now,
  };

  withTransaction(ctx.db, () => {
    ctx.db
      .prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = ?, updated_at = ? WHERE id = ?')
      .run(now, now, row.id);
    writeAudit(ctx, {
      action: AUDIT_ACTIONS.loginOk,
      userId: user.id,
      userName: user.name,
      metadata: { role: user.role },
    });
  });

  return { ok: true, session };
}

/** Records a logout (or a quick user switch at the till). */
export function logout(ctx: AppContext, session: AuthSession | null): void {
  if (session === null) return;
  writeAudit(ctx, {
    action: AUDIT_ACTIONS.logout,
    userId: session.userId,
    userName: session.userName,
  });
}

/** Clears a lock-out early (owner action). */
export function unlockUser(ctx: AppContext, userId: string, actor: AuthSession | null): void {
  withTransaction(ctx.db, () => {
    ctx.db
      .prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?')
      .run(ctx.now(), userId);
    writeAudit(ctx, {
      action: 'auth.account_unlocked',
      userId: actor?.userId ?? null,
      userName: actor?.userName ?? null,
      entityTable: 'users',
      entityId: userId,
    });
  });
}

/**
 * Guard used by every privileged IPC handler.
 *
 * The renderer only HIDES buttons; this is the check that actually stops a
 * cashier from voiding a sale, and it runs in the main process where the
 * renderer cannot reach it.
 */
export function requirePermission(session: AuthSession | null, permission: Permission): AuthSession {
  if (session === null) {
    throw new AppError('NOT_AUTHENTICATED', 'no user is logged in', { messageKey: 'errors.not_authenticated' });
  }
  if (!session.permissions.includes(permission)) {
    throw new AppError('PERMISSION_DENIED', `"${session.role}" may not "${permission}"`, {
      messageKey: 'errors.permission_denied',
      details: { permission, role: session.role },
    });
  }
  return session;
}

/** Non-throwing permission check, for conditional behaviour in the main process. */
export function can(session: AuthSession | null, permission: Permission): boolean {
  if (session === null) return false;
  return session.permissions.includes(permission) || hasPermission(session.role, permission);
}

/** The login screen's user list (id, name, role only). */
export function loginCandidates(ctx: AppContext): { id: string; name: string; role: string; locked: boolean }[] {
  const storeId = requireStoreId(ctx);
  const nowMs = Date.parse(ctx.now());
  const locks = new Map(
    ctx.db
      .prepare<[string], { id: string; locked_until: string | null }>(
        'SELECT id, locked_until FROM users WHERE store_id = ? AND deleted_at IS NULL',
      )
      .all(storeId)
      .map((r) => [r.id, r.locked_until]),
  );
  return listUsers(ctx.db, storeId).map((u) => {
    const until = locks.get(u.id) ?? null;
    return { id: u.id, name: u.name, role: u.role, locked: until !== null && Date.parse(until) > nowMs };
  });
}
