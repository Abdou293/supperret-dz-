import {
  AppError,
  DEFAULT_ROLE_LIMITS,
  isRole,
  PERMISSIONS,
  uuidv7,
  type AppUser,
  type Permission,
  type Role,
} from '@grocerypos/shared';
import { withTransaction, type SqliteDb } from '../db/connection.js';
import { decodeParams, encodeParams, hashPin, type StoredPin } from '../security/pin.js';
import { enqueue } from './outbox.service.js';
import { writeAudit, AUDIT_ACTIONS } from './audit.service.js';
import { requireStoreId, type AppContext } from './context.js';

/** Raw `users` row. */
export interface UserRow {
  id: string;
  store_id: string;
  device_id: string;
  name: string;
  role: string;
  pin_hash: Buffer;
  pin_salt: Buffer;
  pin_algo: string;
  pin_params: string;
  grants_json: string;
  revoked_json: string;
  active: number;
  max_discount_bp: number | null;
  max_discount_centimes: number | null;
  failed_attempts: number;
  locked_until: string | null;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

const PERMISSION_SET: ReadonlySet<string> = new Set(PERMISSIONS);

/** Parses a JSON permission array, dropping anything this build does not know. */
export function parsePermissionList(json: string): Permission[] {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((p): p is Permission => typeof p === 'string' && PERMISSION_SET.has(p));
  } catch {
    return [];
  }
}

/** Row -> API type. The PIN hash is intentionally not part of `AppUser`. */
export function mapUser(row: UserRow): AppUser {
  return {
    id: row.id,
    storeId: row.store_id,
    name: row.name,
    role: isRole(row.role) ? row.role : 'cashier',
    grants: parsePermissionList(row.grants_json),
    revoked: parsePermissionList(row.revoked_json),
    active: row.active === 1,
    maxDiscountBp: row.max_discount_bp,
    maxDiscountCentimes: row.max_discount_centimes,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** The stored PIN material for verification. */
export function storedPinOf(row: UserRow): StoredPin {
  return {
    hash: Buffer.from(row.pin_hash),
    salt: Buffer.from(row.pin_salt),
    algo: 'scrypt',
    params: decodeParams(row.pin_params),
  };
}

const SELECT_USER = `SELECT id, store_id, device_id, name, role, pin_hash, pin_salt, pin_algo, pin_params,
                            grants_json, revoked_json, active, max_discount_bp, max_discount_centimes,
                            failed_attempts, locked_until, last_login_at, created_at, updated_at, deleted_at
                       FROM users`;

export function findUserRow(db: SqliteDb, id: string): UserRow | null {
  return db.prepare<[string], UserRow>(`${SELECT_USER} WHERE id = ? AND deleted_at IS NULL`).get(id) ?? null;
}

export function findUserRowByName(db: SqliteDb, storeId: string, name: string): UserRow | null {
  return (
    db
      .prepare<[string, string], UserRow>(
        `${SELECT_USER} WHERE store_id = ? AND name = ? AND deleted_at IS NULL`,
      )
      .get(storeId, name) ?? null
  );
}

/** Active users of a store, owners first — the login screen's list. */
export function listUsers(db: SqliteDb, storeId: string, options: { includeInactive?: boolean } = {}): AppUser[] {
  const sql =
    options.includeInactive === true
      ? `${SELECT_USER} WHERE store_id = ? AND deleted_at IS NULL ORDER BY role, name`
      : `${SELECT_USER} WHERE store_id = ? AND deleted_at IS NULL AND active = 1 ORDER BY role, name`;
  return db.prepare<[string], UserRow>(sql).all(storeId).map(mapUser);
}

export function countUsers(db: SqliteDb, storeId: string): number {
  return (
    db
      .prepare<[string], { c: number }>(
        'SELECT COUNT(*) AS c FROM users WHERE store_id = ? AND deleted_at IS NULL AND active = 1',
      )
      .get(storeId)?.c ?? 0
  );
}

export interface CreateUserInput {
  name: string;
  role: Role;
  pin: string;
  grants?: Permission[];
  revoked?: Permission[];
  maxDiscountBp?: number | null;
  maxDiscountCentimes?: number | null;
  /** Who is creating this user (for the audit entry). */
  actorUserId?: string | null;
  actorUserName?: string | null;
}

function assertName(name: string): string {
  const clean = name.trim().replace(/\s+/g, ' ');
  if (clean.length < 2 || clean.length > 40) {
    throw AppError.validation('user name must be 2..40 characters', { messageKey: 'users.error.name_length' });
  }
  return clean;
}

function assertPermissions(list: readonly string[] | undefined, field: string): Permission[] {
  if (list === undefined) return [];
  for (const p of list) {
    if (!PERMISSION_SET.has(p)) throw AppError.validation(`unknown permission "${p}" in ${field}`, { p, field });
  }
  return [...(list as Permission[])];
}

/**
 * Creates a till user.
 *
 * The PIN is hashed with scrypt before it touches SQLite; the plain PIN never
 * appears in a log, an audit entry or the outbox payload.
 */
export function createUser(ctx: AppContext, input: CreateUserInput): AppUser {
  const storeId = requireStoreId(ctx);
  const name = assertName(input.name);
  if (!isRole(input.role)) throw AppError.validation(`unknown role "${String(input.role)}"`);

  const grants = assertPermissions(input.grants, 'grants');
  const revoked = assertPermissions(input.revoked, 'revoked');
  const pin = hashPin(input.pin);
  const now = ctx.now();
  const id = uuidv7();

  return withTransaction(ctx.db, () => {
    const clash = findUserRowByName(ctx.db, storeId, name);
    if (clash !== null) {
      throw new AppError('CONFLICT', `a user named "${name}" already exists`, {
        messageKey: 'users.error.name_taken',
        details: { name },
      });
    }

    const row = {
      id,
      store_id: storeId,
      device_id: ctx.deviceId,
      name,
      role: input.role,
      pin_hash: pin.hash,
      pin_salt: pin.salt,
      pin_algo: pin.algo,
      pin_params: encodeParams(pin.params),
      grants_json: JSON.stringify(grants),
      revoked_json: JSON.stringify(revoked),
      active: 1,
      max_discount_bp: input.maxDiscountBp ?? null,
      max_discount_centimes: input.maxDiscountCentimes ?? null,
      failed_attempts: 0,
      locked_until: null,
      last_login_at: null,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };

    ctx.db
      .prepare(
        `INSERT INTO users (id, store_id, device_id, name, role, pin_hash, pin_salt, pin_algo, pin_params,
                            grants_json, revoked_json, active, max_discount_bp, max_discount_centimes,
                            failed_attempts, locked_until, last_login_at, created_at, updated_at, deleted_at)
         VALUES (@id, @store_id, @device_id, @name, @role, @pin_hash, @pin_salt, @pin_algo, @pin_params,
                 @grants_json, @revoked_json, @active, @max_discount_bp, @max_discount_centimes,
                 @failed_attempts, @locked_until, @last_login_at, @created_at, @updated_at, @deleted_at)`,
      )
      .run(row);

    enqueue(ctx.db, { table: 'users', rowId: id, op: 'insert', payload: row, storeId, deviceId: ctx.deviceId }, now);
    writeAudit(ctx, {
      action: AUDIT_ACTIONS.userCreated,
      userId: input.actorUserId ?? null,
      userName: input.actorUserName ?? null,
      entityTable: 'users',
      entityId: id,
      metadata: { name, role: input.role },
    });

    const created = findUserRow(ctx.db, id);
    if (created === null) throw AppError.notFound('User', id);
    return mapUser(created);
  });
}

export interface UpdateUserInput {
  id: string;
  name?: string;
  role?: Role;
  grants?: Permission[];
  revoked?: Permission[];
  active?: boolean;
  maxDiscountBp?: number | null;
  maxDiscountCentimes?: number | null;
  actorUserId?: string | null;
  actorUserName?: string | null;
}

/** Updates a user's profile (never the PIN — use `changePin`). */
export function updateUser(ctx: AppContext, input: UpdateUserInput): AppUser {
  const storeId = requireStoreId(ctx);
  const now = ctx.now();

  return withTransaction(ctx.db, () => {
    const existing = findUserRow(ctx.db, input.id);
    if (existing === null) throw AppError.notFound('User', input.id);

    const name = input.name === undefined ? existing.name : assertName(input.name);
    if (name !== existing.name) {
      const clash = findUserRowByName(ctx.db, storeId, name);
      if (clash !== null && clash.id !== existing.id) {
        throw new AppError('CONFLICT', `a user named "${name}" already exists`, {
          messageKey: 'users.error.name_taken',
        });
      }
    }

    const role = input.role === undefined ? existing.role : input.role;
    if (!isRole(role)) throw AppError.validation(`unknown role "${String(role)}"`);

    // A shop must always keep at least one active owner, or nobody can log in.
    const deactivating = input.active === false && existing.active === 1;
    const demotingOwner = existing.role === 'owner' && role !== 'owner';
    if (deactivating || demotingOwner) {
      const otherOwners =
        ctx.db
          .prepare<[string, string], { c: number }>(
            `SELECT COUNT(*) AS c FROM users
              WHERE store_id = ? AND id <> ? AND role = 'owner' AND active = 1 AND deleted_at IS NULL`,
          )
          .get(storeId, existing.id)?.c ?? 0;
      if (existing.role === 'owner' && otherOwners === 0) {
        throw new AppError('CONFLICT', 'the shop must keep at least one active owner', {
          messageKey: 'users.error.last_owner',
        });
      }
    }

    const grants = input.grants === undefined ? parsePermissionList(existing.grants_json) : assertPermissions(input.grants, 'grants');
    const revoked = input.revoked === undefined ? parsePermissionList(existing.revoked_json) : assertPermissions(input.revoked, 'revoked');

    ctx.db
      .prepare(
        `UPDATE users SET name = ?, role = ?, grants_json = ?, revoked_json = ?, active = ?,
                          max_discount_bp = ?, max_discount_centimes = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(
        name,
        role,
        JSON.stringify(grants),
        JSON.stringify(revoked),
        input.active === undefined ? existing.active : input.active ? 1 : 0,
        input.maxDiscountBp === undefined ? existing.max_discount_bp : input.maxDiscountBp,
        input.maxDiscountCentimes === undefined ? existing.max_discount_centimes : input.maxDiscountCentimes,
        now,
        input.id,
      );

    const updated = findUserRow(ctx.db, input.id);
    if (updated === null) throw AppError.notFound('User', input.id);

    enqueue(
      ctx.db,
      { table: 'users', rowId: input.id, op: 'update', payload: { ...updated }, storeId, deviceId: ctx.deviceId },
      now,
    );
    writeAudit(ctx, {
      action: input.active === false ? AUDIT_ACTIONS.userDeactivated : AUDIT_ACTIONS.userUpdated,
      userId: input.actorUserId ?? null,
      userName: input.actorUserName ?? null,
      entityTable: 'users',
      entityId: input.id,
      metadata: {
        before: { name: existing.name, role: existing.role, active: existing.active === 1 },
        after: { name, role, active: updated.active === 1 },
      },
    });

    return mapUser(updated);
  });
}

/** Replaces a user's PIN. The old PIN is not required: only an owner may call this. */
export function changePin(
  ctx: AppContext,
  input: { userId: string; newPin: string; actorUserId?: string | null; actorUserName?: string | null },
): void {
  requireStoreId(ctx);
  const pin = hashPin(input.newPin);
  const now = ctx.now();

  withTransaction(ctx.db, () => {
    const existing = findUserRow(ctx.db, input.userId);
    if (existing === null) throw AppError.notFound('User', input.userId);

    ctx.db
      .prepare(
        `UPDATE users SET pin_hash = ?, pin_salt = ?, pin_algo = ?, pin_params = ?,
                          failed_attempts = 0, locked_until = NULL, updated_at = ?
          WHERE id = ?`,
      )
      .run(pin.hash, pin.salt, pin.algo, encodeParams(pin.params), now, input.userId);

    writeAudit(ctx, {
      action: AUDIT_ACTIONS.pinChanged,
      userId: input.actorUserId ?? null,
      userName: input.actorUserName ?? null,
      entityTable: 'users',
      entityId: input.userId,
      metadata: { targetUser: existing.name },
    });
  });
}

/** Effective discount limits for a user (role defaults, tightened per user). */
export function effectiveLimits(user: AppUser): { maxDiscountBp: number; maxDiscountCentimes: number } {
  const base = DEFAULT_ROLE_LIMITS[user.role];
  return {
    maxDiscountBp: user.maxDiscountBp ?? base.maxDiscountBp,
    maxDiscountCentimes: user.maxDiscountCentimes ?? base.maxDiscountCentimes,
  };
}
