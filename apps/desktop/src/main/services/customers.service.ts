import { AppError, normalizeSearch, uuidv7, type AuthSession, type CollectDebtInput, type CustomerDetail, type CustomerEdit, type CustomerInput, type CustomerSummary, type LedgerEntryView, type PartnerStatement } from '@grocerypos/shared';
import { withTransaction } from '../db/connection.js';
import { AUDIT_ACTIONS, writeAudit } from './audit.service.js';
import { requirePermission } from './auth.service.js';
import { requireStoreId, type AppContext } from './context.js';
import { baseColumns, insertSynced } from './rows.js';
import { ledgerEntries } from './ledger.js';
import { enqueue } from './outbox.service.js';
import { addCustomerEntry } from './sales.service.js';
import { recordCash, requireOpenShift } from './shifts.service.js';
import { assertInt, assertText, fail } from './validate.js';

interface CustomerRow {
  id: string;
  name: string;
  phone: string | null;
  credit_limit_centimes: number;
  balance_centimes: number;
}

const map = (r: CustomerRow): CustomerSummary => ({
  id: r.id,
  name: r.name,
  phone: r.phone,
  creditLimitCentimes: r.credit_limit_centimes,
  balanceCentimes: r.balance_centimes,
});

const COLS = 'id, name, phone, credit_limit_centimes, balance_centimes';

export function searchCustomers(ctx: AppContext, query: string, limit = 20): CustomerSummary[] {
  const storeId = requireStoreId(ctx);
  const q = normalizeSearch(query);
  const max = Math.min(Math.max(limit, 1), 100);
  if (q === '') {
    return ctx.db
      .prepare<[string, number], CustomerRow>(`SELECT ${COLS} FROM customers WHERE store_id = ? AND active = 1 AND deleted_at IS NULL ORDER BY name LIMIT ?`)
      .all(storeId, max)
      .map(map);
  }
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  return ctx.db
    .prepare<[string, string, string, number], CustomerRow>(
      `SELECT ${COLS} FROM customers
        WHERE store_id = ? AND active = 1 AND deleted_at IS NULL
          AND (search_key LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\')
        ORDER BY name LIMIT ?`,
    )
    .all(storeId, like, like, max)
    .map(map);
}

export function getCustomer(ctx: AppContext, id: string): CustomerSummary {
  const row = ctx.db
    .prepare<[string, string], CustomerRow>(`SELECT ${COLS} FROM customers WHERE id = ? AND store_id = ? AND deleted_at IS NULL`)
    .get(id, requireStoreId(ctx));
  if (row === undefined) throw AppError.notFound('Customer', id);
  return map(row);
}

/** Quick-add from the till. Credit limit starts at 0 (no credit) until the owner raises it. */
export function createCustomer(ctx: AppContext, input: CustomerInput, session: AuthSession): CustomerSummary {
  requirePermission(session, 'customer.manage');
  const name = assertText(input.name, 'name', { required: true, max: 80 }) ?? '';
  const phone = assertText(input.phone, 'phone', { required: false, max: 20 });
  return withTransaction(ctx.db, () => {
    if (phone !== null) {
      const dup = ctx.db
        .prepare<[string, string], { id: string }>('SELECT id FROM customers WHERE store_id = ? AND phone = ? AND deleted_at IS NULL')
        .get(requireStoreId(ctx), phone);
      if (dup !== undefined) fail('customers.error.phone_taken', 'a customer with this phone already exists');
    }
    const id = uuidv7();
    insertSynced(ctx, 'customers', {
      ...baseColumns(ctx, id),
      name,
      search_key: normalizeSearch(name),
      phone,
      address_line: null,
      note: null,
      credit_limit_centimes: 0,
      balance_centimes: 0,
      active: 1,
    });
    writeAudit(ctx, { action: AUDIT_ACTIONS.customerCreated, userId: session.userId, userName: session.userName, entityTable: 'customers', entityId: id, metadata: { name } });
    return getCustomer(ctx, id);
  });
}

interface DetailRow extends CustomerRow {
  address_line: string | null;
  note: string | null;
  active: number;
}
const DETAIL_COLS = `${COLS}, address_line, note, active`;
const mapDetail = (r: DetailRow): CustomerDetail => ({ ...map(r), addressLine: r.address_line, note: r.note, active: r.active === 1 });

/** The customers screen: everyone, or only those who owe money. */
export function listCustomers(ctx: AppContext, filter: { query?: string; debtOnly?: boolean; includeInactive?: boolean } = {}): CustomerDetail[] {
  const q = normalizeSearch(filter.query ?? '');
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  return ctx.db
    .prepare<[string, string, string], DetailRow>(
      `SELECT ${DETAIL_COLS} FROM customers
        WHERE store_id = ? AND deleted_at IS NULL ${filter.includeInactive === true ? '' : 'AND active = 1'} ${filter.debtOnly === true ? 'AND balance_centimes > 0' : ''}
          AND (search_key LIKE ? ESCAPE '\\' OR COALESCE(phone, '') LIKE ? ESCAPE '\\')
        ORDER BY ${filter.debtOnly === true ? 'balance_centimes DESC' : 'name'} LIMIT 1000`,
    )
    .all(requireStoreId(ctx), like, like)
    .map(mapDetail);
}

export function getCustomerDetail(ctx: AppContext, id: string): CustomerDetail {
  const r = ctx.db.prepare<[string, string], DetailRow>(`SELECT ${DETAIL_COLS} FROM customers WHERE id = ? AND store_id = ? AND deleted_at IS NULL`).get(id, requireStoreId(ctx));
  if (r === undefined) throw AppError.notFound('Customer', id);
  return mapDetail(r);
}

export function updateCustomer(ctx: AppContext, input: CustomerEdit, session: AuthSession): CustomerDetail {
  requirePermission(session, 'customer.manage');
  const storeId = requireStoreId(ctx);
  const name = assertText(input.name, 'name', { required: true, max: 80 }) ?? '';
  const phone = assertText(input.phone, 'phone', { required: false, max: 20 });
  const address = assertText(input.addressLine, 'addressLine', { required: false, max: 120 });
  const note = assertText(input.note, 'note', { required: false, max: 200 });
  return withTransaction(ctx.db, () => {
    getCustomerDetail(ctx, input.id);
    if (phone !== null) {
      const dup = ctx.db.prepare<[string, string, string], { id: string }>('SELECT id FROM customers WHERE store_id = ? AND phone = ? AND id <> ? AND deleted_at IS NULL').get(storeId, phone, input.id);
      if (dup !== undefined) fail('customers.error.phone_taken', 'a customer with this phone already exists');
    }
    const now = ctx.now();
    ctx.db
      .prepare('UPDATE customers SET name = ?, search_key = ?, phone = ?, address_line = ?, note = ?, active = COALESCE(?, active), updated_at = ? WHERE id = ?')
      .run(name, normalizeSearch(name), phone, address, note, input.active === undefined ? null : input.active ? 1 : 0, now, input.id);
    const after = ctx.db.prepare<[string], Record<string, unknown>>('SELECT * FROM customers WHERE id = ?').get(input.id) ?? {};
    const { balance_centimes: _b, ...payload } = after;
    void _b;
    enqueue(ctx.db, { table: 'customers', rowId: input.id, op: 'update', payload, storeId, deviceId: ctx.deviceId }, now);
    writeAudit(ctx, { action: AUDIT_ACTIONS.customerUpdated, userId: session.userId, userName: session.userName, entityTable: 'customers', entityId: input.id, metadata: { name } });
    return getCustomerDetail(ctx, input.id);
  });
}

/** Credit limit in centimes; 0 means "no credit". Owner-level permission. */
export function setCreditLimit(ctx: AppContext, customerId: string, limitCentimes: number, session: AuthSession): CustomerDetail {
  requirePermission(session, 'customer.set_credit_limit');
  const limit = assertInt(limitCentimes, 'limit', { min: 0, max: 10_000_000_000, messageKey: 'partners.error.bad_amount' });
  return withTransaction(ctx.db, () => {
    const before = getCustomerDetail(ctx, customerId);
    const now = ctx.now();
    ctx.db.prepare('UPDATE customers SET credit_limit_centimes = ?, updated_at = ? WHERE id = ?').run(limit, now, customerId);
    const after = ctx.db.prepare<[string], Record<string, unknown>>('SELECT * FROM customers WHERE id = ?').get(customerId) ?? {};
    const { balance_centimes: _b, ...payload } = after;
    void _b;
    enqueue(ctx.db, { table: 'customers', rowId: customerId, op: 'update', payload, storeId: requireStoreId(ctx), deviceId: ctx.deviceId }, now);
    writeAudit(ctx, { action: AUDIT_ACTIONS.creditLimitChanged, userId: session.userId, userName: session.userName, entityTable: 'customers', entityId: customerId, metadata: { name: before.name, from: before.creditLimitCentimes, to: limit } });
    return getCustomerDetail(ctx, customerId);
  });
}

/** The customer pays (part of) what they owe. Cash goes into the open shift's drawer. */
export function collectDebt(ctx: AppContext, input: CollectDebtInput, session: AuthSession): CustomerDetail {
  requirePermission(session, 'customer.collect_debt');
  const amount = assertInt(input.amountCentimes, 'amount', { min: 1, max: 10_000_000_000, messageKey: 'partners.error.bad_amount' });
  if (input.method !== 'cash' && input.method !== 'card') fail('pos.error.bad_payment', 'method must be cash or card');
  const note = assertText(input.note, 'note', { required: false, max: 200 });
  return withTransaction(ctx.db, () => {
    const c = getCustomerDetail(ctx, input.customerId);
    if (amount > Math.max(c.balanceCentimes, 0)) fail('partners.error.overpay', 'the payment is more than what is owed');
    if (input.method === 'cash') {
      const shift = requireOpenShift(ctx, session);
      recordCash(ctx, { shiftId: shift.id, userId: session.userId, direction: 'in', category: 'debt_payment', amount, reason: c.name, refTable: 'customers', refId: c.id });
    }
    addCustomerEntry(ctx, c.id, 'payment', -amount, null, session.userId, note);
    writeAudit(ctx, { action: AUDIT_ACTIONS.debtCollected, userId: session.userId, userName: session.userName, entityTable: 'customers', entityId: c.id, metadata: { name: c.name, amountCentimes: amount, method: input.method } });
    return getCustomerDetail(ctx, c.id);
  });
}

/** Forgives a debt. Owner-level, needs a reason, and is audited. */
export function writeOffDebt(ctx: AppContext, customerId: string, amountCentimes: number, reason: string, session: AuthSession): CustomerDetail {
  requirePermission(session, 'customer.set_credit_limit');
  const amount = assertInt(amountCentimes, 'amount', { min: 1, max: 10_000_000_000, messageKey: 'partners.error.bad_amount' });
  const why = assertText(reason, 'reason', { required: true, max: 200 }) ?? '';
  return withTransaction(ctx.db, () => {
    const c = getCustomerDetail(ctx, customerId);
    if (amount > Math.max(c.balanceCentimes, 0)) fail('partners.error.overpay', 'more than what is owed');
    addCustomerEntry(ctx, c.id, 'write_off', -amount, null, session.userId, why);
    writeAudit(ctx, { action: AUDIT_ACTIONS.debtWrittenOff, userId: session.userId, userName: session.userName, entityTable: 'customers', entityId: c.id, reason: why, metadata: { name: c.name, amountCentimes: amount } });
    return getCustomerDetail(ctx, c.id);
  });
}

export function customerStatement(ctx: AppContext, id: string): PartnerStatement<CustomerDetail> {
  return { partner: getCustomerDetail(ctx, id), entries: ledgerEntries(ctx, 'customer_ledger', 'customer_id', id) as LedgerEntryView[] };
}
