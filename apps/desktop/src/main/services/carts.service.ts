import { AppError, uuidv7, type AuthSession, type HeldCartSummary, type HoldCartInput } from '@grocerypos/shared';
import { withTransaction } from '../db/connection.js';
import { requirePermission } from './auth.service.js';
import { requireStoreId, type AppContext } from './context.js';
import { assertText, fail } from './validate.js';

/**
 * Parked baskets. Local only: a held cart is not a business document until it
 * is paid, so it is never synced and may be discarded freely.
 */
export const MAX_CART_PAYLOAD = 200_000;
export const MAX_HELD_CARTS = 50;

interface CartRow {
  id: string;
  label: string;
  payload: string;
  user_name: string | null;
  created_at: string;
}

function itemCount(payload: string): number {
  try {
    const parsed: unknown = JSON.parse(payload);
    if (typeof parsed === 'object' && parsed !== null && 'lines' in parsed && Array.isArray((parsed as { lines: unknown }).lines)) {
      return (parsed as { lines: unknown[] }).lines.length;
    }
  } catch {
    /* a corrupt snapshot is still listed so it can be discarded */
  }
  return 0;
}

export function holdCart(ctx: AppContext, input: HoldCartInput, session: AuthSession): HeldCartSummary {
  requirePermission(session, 'pos.hold_cart');
  const storeId = requireStoreId(ctx);
  const label = assertText(input.label, 'label', { required: true, max: 60 }) ?? '';
  if (typeof input.payload !== 'string' || input.payload.length === 0 || input.payload.length > MAX_CART_PAYLOAD) {
    fail('pos.error.cart_too_big', 'cart snapshot is empty or too large');
  }
  try {
    JSON.parse(input.payload);
  } catch {
    fail('pos.error.cart_invalid', 'cart snapshot is not valid JSON');
  }
  return withTransaction(ctx.db, () => {
    const n = ctx.db.prepare<[string], { n: number }>('SELECT COUNT(*) AS n FROM held_carts WHERE store_id = ? AND deleted_at IS NULL').get(storeId)?.n ?? 0;
    if (n >= MAX_HELD_CARTS) fail('pos.error.too_many_held', 'too many held carts');
    const id = uuidv7();
    const now = ctx.now();
    ctx.db
      .prepare(
        `INSERT INTO held_carts (id, store_id, device_id, label, user_id, payload, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(id, storeId, ctx.deviceId, label, session.userId, input.payload, now, now);
    return { id, label, userName: session.userName, itemCount: itemCount(input.payload), createdAt: now };
  });
}

export function listHeldCarts(ctx: AppContext): HeldCartSummary[] {
  return ctx.db
    .prepare<[string], CartRow>(
      `SELECT h.id, h.label, h.payload, u.name AS user_name, h.created_at
         FROM held_carts h LEFT JOIN users u ON u.id = h.user_id
        WHERE h.store_id = ? AND h.deleted_at IS NULL ORDER BY h.created_at DESC`,
    )
    .all(requireStoreId(ctx))
    .map((r) => ({ id: r.id, label: r.label, userName: r.user_name, itemCount: itemCount(r.payload), createdAt: r.created_at }));
}

/** Returns the snapshot and removes the held cart (resuming consumes it). */
export function resumeCart(ctx: AppContext, id: string, session: AuthSession): string {
  requirePermission(session, 'pos.hold_cart');
  return withTransaction(ctx.db, () => {
    const row = ctx.db
      .prepare<[string, string], { payload: string }>('SELECT payload FROM held_carts WHERE id = ? AND store_id = ? AND deleted_at IS NULL')
      .get(id, requireStoreId(ctx));
    if (row === undefined) throw AppError.notFound('Held cart', id);
    const now = ctx.now();
    ctx.db.prepare('UPDATE held_carts SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, id);
    return row.payload;
  });
}

export function discardCart(ctx: AppContext, id: string, session: AuthSession): void {
  requirePermission(session, 'pos.hold_cart');
  const now = ctx.now();
  const res = ctx.db.prepare('UPDATE held_carts SET deleted_at = ?, updated_at = ? WHERE id = ? AND store_id = ? AND deleted_at IS NULL').run(now, now, id, requireStoreId(ctx));
  if (res.changes === 0) throw AppError.notFound('Held cart', id);
}
