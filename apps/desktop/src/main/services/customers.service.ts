import { AppError, normalizeSearch, uuidv7, type AuthSession, type CustomerInput, type CustomerSummary } from '@grocerypos/shared';
import { withTransaction } from '../db/connection.js';
import { AUDIT_ACTIONS, writeAudit } from './audit.service.js';
import { requirePermission } from './auth.service.js';
import { requireStoreId, type AppContext } from './context.js';
import { baseColumns, insertSynced } from './rows.js';
import { assertText, fail } from './validate.js';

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
    writeAudit(ctx, { action: AUDIT_ACTIONS.customerCreated, userId: session.userId, userName: session.userName, entityTable: 'customers', entityId: id });
    return getCustomer(ctx, id);
  });
}
