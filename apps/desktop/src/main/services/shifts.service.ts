import {
  AppError,
  uuidv7,
  type AuthSession,
  type CashMovementInput,
  type CloseShiftInput,
  type ShiftSummary,
  type ShiftView,
} from '@grocerypos/shared';
import { withTransaction } from '../db/connection.js';
import { AUDIT_ACTIONS, writeAudit } from './audit.service.js';
import { can, requirePermission } from './auth.service.js';
import { requireStoreId, type AppContext } from './context.js';
import { enqueue } from './outbox.service.js';
import { baseColumns, insertSynced } from './rows.js';
import { assertInt, assertMoneyField, assertText, fail } from './validate.js';

/**
 * Shifts — one cashier, one drawer, one count (§4.3).
 *
 * The drawer's expected cash is the SUM of the shift's `cash_movements`
 * (opening, cash sales net of change, refunds, deposits, expenses). It is never
 * a stored number that code edits, so it can always be re-derived and audited.
 */

interface ShiftRow {
  id: string;
  user_id: string;
  user_name: string | null;
  opened_at: string;
  opening_cash_centimes: number;
  closed_at: string | null;
  counted_cash_centimes: number | null;
  expected_cash_centimes: number | null;
  difference_centimes: number | null;
  status: 'open' | 'closed';
  note: string | null;
}

const SHIFT_SQL = `SELECT s.id, s.user_id, u.name AS user_name, s.opened_at, s.opening_cash_centimes, s.closed_at,
                          s.counted_cash_centimes, s.expected_cash_centimes, s.difference_centimes, s.status, s.note
                     FROM shifts s LEFT JOIN users u ON u.id = s.user_id`;

function mapShift(r: ShiftRow): ShiftView {
  return {
    id: r.id,
    userId: r.user_id,
    userName: r.user_name ?? '',
    openedAt: r.opened_at,
    openingCashCentimes: r.opening_cash_centimes,
    closedAt: r.closed_at,
    countedCashCentimes: r.counted_cash_centimes,
    expectedCashCentimes: r.expected_cash_centimes,
    differenceCentimes: r.difference_centimes,
    status: r.status,
    note: r.note,
  };
}

/** The shift open on THIS till, if any. */
export function currentShift(ctx: AppContext): ShiftView | null {
  const row = ctx.db
    .prepare<[string], ShiftRow>(`${SHIFT_SQL} WHERE s.device_id = ? AND s.status = 'open' AND s.deleted_at IS NULL`)
    .get(ctx.deviceId);
  return row === undefined ? null : mapShift(row);
}

function getShiftRow(ctx: AppContext, shiftId: string): ShiftRow {
  const row = ctx.db.prepare<[string], ShiftRow>(`${SHIFT_SQL} WHERE s.id = ? AND s.deleted_at IS NULL`).get(shiftId);
  if (row === undefined) throw AppError.notFound('Shift', shiftId);
  return row;
}

/**
 * The open shift a sale must go into. A cashier may only sell into their own
 * shift; someone with `shift.view_others` (the owner/manager) may cover.
 */
export function requireOpenShift(ctx: AppContext, session: AuthSession): ShiftView {
  const shift = currentShift(ctx);
  if (shift === null) throw new AppError('SHIFT_NOT_OPEN', 'open a shift first', { messageKey: 'pos.error.shift_not_open' });
  if (shift.userId !== session.userId && !can(session, 'shift.view_others')) {
    throw new AppError('PERMISSION_DENIED', 'the open shift belongs to another cashier', { messageKey: 'pos.error.shift_other_user' });
  }
  return shift;
}

export function openShift(ctx: AppContext, input: { openingCashCentimes: number; note?: string | null }, session: AuthSession): ShiftView {
  requirePermission(session, 'shift.open');
  const storeId = requireStoreId(ctx);
  const opening = assertMoneyField(input.openingCashCentimes, 'openingCash');
  const note = assertText(input.note, 'note', { required: false, max: 200 });

  return withTransaction(ctx.db, () => {
    if (currentShift(ctx) !== null) throw new AppError('SHIFT_ALREADY_OPEN', 'a shift is already open on this till', { messageKey: 'pos.error.shift_already_open' });
    const now = ctx.now();
    const id = uuidv7();
    insertSynced(ctx, 'shifts', {
      ...baseColumns(ctx, id),
      user_id: session.userId,
      opened_at: now,
      opening_cash_centimes: opening,
      closed_at: null,
      closed_by_user_id: null,
      counted_cash_centimes: null,
      expected_cash_centimes: null,
      difference_centimes: null,
      note,
      status: 'open',
    });
    if (opening > 0) recordCash(ctx, { shiftId: id, userId: session.userId, direction: 'in', category: 'opening', amount: opening, reason: null });
    writeAudit(ctx, { action: AUDIT_ACTIONS.shiftOpened, userId: session.userId, userName: session.userName, entityTable: 'shifts', entityId: id, metadata: { openingCashCentimes: opening, storeId } });
    return mapShift(getShiftRow(ctx, id));
  });
}

export interface CashRecord {
  shiftId: string | null;
  userId: string | null;
  direction: 'in' | 'out';
  category: 'opening' | 'sale_cash' | 'refund' | 'expense' | 'withdrawal' | 'deposit' | 'debt_payment' | 'supplier_payment' | 'closing' | 'correction';
  amount: number;
  reason: string | null;
  refTable?: string | null;
  refId?: string | null;
}

/** The only writer of `cash_movements`. */
export function recordCash(ctx: AppContext, r: CashRecord): string {
  const id = uuidv7();
  insertSynced(ctx, 'cash_movements', {
    ...baseColumns(ctx, id),
    shift_id: r.shiftId,
    user_id: r.userId,
    direction: r.direction,
    category: r.category,
    amount_centimes: r.amount,
    reason: r.reason,
    ref_table: r.refTable ?? null,
    ref_id: r.refId ?? null,
    occurred_at: ctx.now(),
  });
  return id;
}

/** Money put into or taken out of the drawer outside a sale. A reason is mandatory. */
export function addCashMovement(ctx: AppContext, input: CashMovementInput, session: AuthSession): ShiftSummary {
  requirePermission(session, input.direction === 'in' ? 'shift.cash_in' : 'shift.cash_out');
  if (input.direction !== 'in' && input.direction !== 'out') fail('validation.invalid', 'direction must be in or out');
  const amount = assertInt(input.amountCentimes, 'amount', { min: 1, max: 10_000_000_000, messageKey: 'shift.error.bad_amount' });
  const reason = assertText(input.reason, 'reason', { required: true, max: 200 });
  return withTransaction(ctx.db, () => {
    const shift = requireOpenShift(ctx, session);
    recordCash(ctx, {
      shiftId: shift.id,
      userId: session.userId,
      direction: input.direction,
      category: input.direction === 'in' ? 'deposit' : 'expense',
      amount,
      reason,
    });
    writeAudit(ctx, {
      action: input.direction === 'in' ? AUDIT_ACTIONS.cashIn : AUDIT_ACTIONS.cashOut,
      userId: session.userId,
      userName: session.userName,
      entityTable: 'shifts',
      entityId: shift.id,
      reason,
      metadata: { amountCentimes: amount },
    });
    return shiftSummary(ctx, shift.id);
  });
}

interface SumRow {
  n: number | null;
  s: number | null;
}

export function shiftSummary(ctx: AppContext, shiftId: string): ShiftSummary {
  const shift = mapShift(getShiftRow(ctx, shiftId));
  const q = (sql: string): SumRow => ctx.db.prepare<[string], SumRow>(sql).get(shiftId) ?? { n: 0, s: 0 };
  const sales = q(`SELECT COUNT(*) AS n, SUM(total_centimes) AS s FROM sales WHERE shift_id = ? AND doc_type = 'sale'`);
  const returns = q(`SELECT COUNT(*) AS n, SUM(total_centimes) AS s FROM sales WHERE shift_id = ? AND doc_type IN ('return','void')`);
  const method = (m: string): number =>
    ctx.db
      .prepare<[string, string], { s: number | null }>(
        `SELECT SUM(p.amount_centimes) AS s FROM sale_payments p JOIN sales x ON x.id = p.sale_id
          WHERE x.shift_id = ? AND x.doc_type = 'sale' AND p.method = ?`,
      )
      .get(shiftId, m)?.s ?? 0;
  const cat = (direction: string, categories: string[]): number =>
    ctx.db
      .prepare<string[], { s: number | null }>(
        `SELECT SUM(amount_centimes) AS s FROM cash_movements
          WHERE shift_id = ? AND direction = ? AND category IN (${categories.map(() => '?').join(',')})`,
      )
      .get(shiftId, direction, ...categories)?.s ?? 0;
  const total = (direction: string): number =>
    ctx.db.prepare<[string, string], { s: number | null }>('SELECT SUM(amount_centimes) AS s FROM cash_movements WHERE shift_id = ? AND direction = ?').get(shiftId, direction)?.s ?? 0;

  return {
    shift,
    saleCount: sales.n ?? 0,
    returnCount: returns.n ?? 0,
    salesTotalCentimes: sales.s ?? 0,
    returnsTotalCentimes: -(returns.s ?? 0),
    cashSalesCentimes: method('cash'),
    cardSalesCentimes: method('card'),
    creditSalesCentimes: method('credit'),
    cashInCentimes: cat('in', ['deposit', 'correction', 'debt_payment']),
    cashOutCentimes: cat('out', ['expense', 'withdrawal', 'supplier_payment', 'correction']),
    refundsCentimes: cat('out', ['refund']),
    expectedCashCentimes: total('in') - total('out'),
  };
}

export function getShiftSummary(ctx: AppContext, shiftId: string, session: AuthSession): ShiftSummary {
  const summary = shiftSummary(ctx, shiftId);
  if (summary.shift.userId !== session.userId && !can(session, 'shift.view_others')) {
    throw new AppError('PERMISSION_DENIED', 'not your shift', { messageKey: 'pos.error.shift_other_user' });
  }
  return summary;
}

/** Closes the shift: records what was counted against what the books say. */
export function closeShift(ctx: AppContext, input: CloseShiftInput, session: AuthSession): ShiftSummary {
  requirePermission(session, 'shift.close');
  const counted = assertMoneyField(input.countedCashCentimes, 'countedCash');
  const note = assertText(input.note, 'note', { required: false, max: 200 });
  return withTransaction(ctx.db, () => {
    const row = getShiftRow(ctx, input.shiftId);
    if (row.status !== 'open') fail('pos.error.shift_closed', 'the shift is already closed');
    if (row.user_id !== session.userId && !can(session, 'shift.view_others')) {
      throw new AppError('PERMISSION_DENIED', 'not your shift', { messageKey: 'pos.error.shift_other_user' });
    }
    const expected = shiftSummary(ctx, row.id).expectedCashCentimes;
    const now = ctx.now();
    const difference = counted - expected;
    ctx.db
      .prepare(
        `UPDATE shifts SET status = 'closed', closed_at = ?, closed_by_user_id = ?, counted_cash_centimes = ?,
                           expected_cash_centimes = ?, difference_centimes = ?, note = COALESCE(?, note), updated_at = ?
          WHERE id = ?`,
      )
      .run(now, session.userId, counted, expected, difference, note, now, row.id);
    const after = ctx.db.prepare<[string], Record<string, unknown>>('SELECT * FROM shifts WHERE id = ?').get(row.id);
    enqueue(ctx.db, { table: 'shifts', rowId: row.id, op: 'update', payload: after ?? {}, storeId: requireStoreId(ctx), deviceId: ctx.deviceId }, now);
    writeAudit(ctx, {
      action: AUDIT_ACTIONS.shiftClosed,
      userId: session.userId,
      userName: session.userName,
      entityTable: 'shifts',
      entityId: row.id,
      metadata: { countedCashCentimes: counted, expectedCashCentimes: expected, differenceCentimes: difference },
    });
    return shiftSummary(ctx, row.id);
  });
}

/** Recent shifts, newest first (managers see all, cashiers their own). */
export function listShifts(ctx: AppContext, session: AuthSession, limit = 30): ShiftView[] {
  const all = can(session, 'shift.view_others');
  const rows = ctx.db
    .prepare<[string, number], ShiftRow>(`${SHIFT_SQL} WHERE s.store_id = ? AND s.deleted_at IS NULL ORDER BY s.opened_at DESC LIMIT ?`)
    .all(requireStoreId(ctx), Math.min(Math.max(limit, 1), 200));
  return rows.filter((r) => all || r.user_id === session.userId).map(mapShift);
}
