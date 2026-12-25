import { AppError, normalizeSearch, uuidv7, type AuthSession, type LedgerEntryView, type PartnerStatement, type SupplierInput, type SupplierPaymentInput, type SupplierSummary } from '@grocerypos/shared';
import { withTransaction } from '../db/connection.js';
import { AUDIT_ACTIONS, writeAudit } from './audit.service.js';
import { requirePermission } from './auth.service.js';
import { requireStoreId, type AppContext } from './context.js';
import { ledgerEntries } from './ledger.js';
import { baseColumns, insertSynced } from './rows.js';
import { enqueue } from './outbox.service.js';
import { recordCash, requireOpenShift } from './shifts.service.js';
import { assertInt, assertText, fail } from './validate.js';

interface Row {
  id: string;
  name: string;
  phone: string | null;
  address_line: string | null;
  note: string | null;
  balance_centimes: number;
  active: number;
}
const COLS = 'id, name, phone, address_line, note, balance_centimes, active';
const map = (r: Row): SupplierSummary => ({ id: r.id, name: r.name, phone: r.phone, addressLine: r.address_line, note: r.note, balanceCentimes: r.balance_centimes, active: r.active === 1 });

export function listSuppliers(ctx: AppContext, query = '', includeInactive = false): SupplierSummary[] {
  const q = normalizeSearch(query);
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  return ctx.db
    .prepare<[string, string, string], Row>(
      `SELECT ${COLS} FROM suppliers WHERE store_id = ? AND deleted_at IS NULL ${includeInactive ? '' : 'AND active = 1'}
          AND (search_key LIKE ? ESCAPE '\\' OR COALESCE(phone, '') LIKE ? ESCAPE '\\') ORDER BY name`,
    )
    .all(requireStoreId(ctx), like, like)
    .map(map);
}

export function getSupplier(ctx: AppContext, id: string): SupplierSummary {
  const r = ctx.db.prepare<[string, string], Row>(`SELECT ${COLS} FROM suppliers WHERE id = ? AND store_id = ? AND deleted_at IS NULL`).get(id, requireStoreId(ctx));
  if (r === undefined) throw AppError.notFound('Supplier', id);
  return map(r);
}

export function saveSupplier(ctx: AppContext, input: SupplierInput, session: AuthSession): SupplierSummary {
  requirePermission(session, 'supplier.manage');
  const storeId = requireStoreId(ctx);
  const name = assertText(input.name, 'name', { required: true, max: 80 }) ?? '';
  const phone = assertText(input.phone, 'phone', { required: false, max: 20 });
  const address = assertText(input.addressLine, 'addressLine', { required: false, max: 120 });
  const note = assertText(input.note, 'note', { required: false, max: 200 });
  return withTransaction(ctx.db, () => {
    const now = ctx.now();
    if (input.id === undefined) {
      const id = uuidv7();
      insertSynced(ctx, 'suppliers', { ...baseColumns(ctx, id), name, search_key: normalizeSearch(name), phone, address_line: address, note, balance_centimes: 0, active: 1 });
      writeAudit(ctx, { action: AUDIT_ACTIONS.supplierCreated, userId: session.userId, userName: session.userName, entityTable: 'suppliers', entityId: id, metadata: { name } });
      return getSupplier(ctx, id);
    }
    getSupplier(ctx, input.id);
    ctx.db
      .prepare('UPDATE suppliers SET name = ?, search_key = ?, phone = ?, address_line = ?, note = ?, active = COALESCE(?, active), updated_at = ? WHERE id = ? AND store_id = ?')
      .run(name, normalizeSearch(name), phone, address, note, input.active === undefined ? null : input.active ? 1 : 0, now, input.id, storeId);
    const after = ctx.db.prepare<[string], Record<string, unknown>>('SELECT * FROM suppliers WHERE id = ?').get(input.id) ?? {};
    // The balance is a cache of the ledger, which the cloud sums itself.
    const { balance_centimes: _b, ...payload } = after;
    void _b;
    enqueue(ctx.db, { table: 'suppliers', rowId: input.id, op: 'update', payload, storeId, deviceId: ctx.deviceId }, now);
    writeAudit(ctx, { action: AUDIT_ACTIONS.supplierUpdated, userId: session.userId, userName: session.userName, entityTable: 'suppliers', entityId: input.id, metadata: { name } });
    return getSupplier(ctx, input.id);
  });
}

/** Appends to the supplier ledger and refreshes the cached balance. */
export function addSupplierEntry(
  ctx: AppContext,
  supplierId: string,
  type: 'opening' | 'purchase' | 'payment' | 'return' | 'adjustment' | 'write_off',
  amount: number,
  ref: { table: string; id: string } | null,
  userId: string | null,
  note: string | null,
): void {
  insertSynced(ctx, 'supplier_ledger', {
    ...baseColumns(ctx, uuidv7()),
    supplier_id: supplierId,
    entry_type: type,
    amount_centimes: amount,
    ref_table: ref?.table ?? null,
    ref_id: ref?.id ?? null,
    user_id: userId,
    note,
    occurred_at: ctx.now(),
  });
  ctx.db.prepare('UPDATE suppliers SET balance_centimes = balance_centimes + ?, updated_at = ? WHERE id = ?').run(amount, ctx.now(), supplierId);
}

export function supplierStatement(ctx: AppContext, id: string): PartnerStatement<SupplierSummary> {
  return { partner: getSupplier(ctx, id), entries: ledgerEntries(ctx, 'supplier_ledger', 'supplier_id', id) as LedgerEntryView[] };
}

/** Pays (part of) what we owe. Cash from the drawer needs an open shift so the count stays honest. */
export function paySupplier(ctx: AppContext, input: SupplierPaymentInput, session: AuthSession): SupplierSummary {
  requirePermission(session, 'supplier.pay');
  const amount = assertInt(input.amountCentimes, 'amount', { min: 1, max: 10_000_000_000, messageKey: 'partners.error.bad_amount' });
  const note = assertText(input.note, 'note', { required: false, max: 200 });
  return withTransaction(ctx.db, () => {
    const supplier = getSupplier(ctx, input.supplierId);
    if (amount > Math.max(supplier.balanceCentimes, 0)) fail('partners.error.overpay', 'the payment is more than what is owed');
    if (input.fromDrawer) {
      const shift = requireOpenShift(ctx, session);
      recordCash(ctx, { shiftId: shift.id, userId: session.userId, direction: 'out', category: 'supplier_payment', amount, reason: note ?? supplier.name, refTable: 'suppliers', refId: supplier.id });
    }
    addSupplierEntry(ctx, supplier.id, 'payment', -amount, null, session.userId, note);
    writeAudit(ctx, { action: AUDIT_ACTIONS.supplierPaid, userId: session.userId, userName: session.userName, entityTable: 'suppliers', entityId: supplier.id, metadata: { name: supplier.name, amountCentimes: amount, fromDrawer: input.fromDrawer } });
    return getSupplier(ctx, supplier.id);
  });
}
