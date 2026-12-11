import { uuidv7, type AuditEntry } from '@grocerypos/shared';
import type { SqliteDb } from '../db/connection.js';
import { enqueue } from './outbox.service.js';
import type { AppContext } from './context.js';

/**
 * The audit log (§4.3.2) — append-only, owner-visible, and the shop's only
 * defence against a cashier quietly voiding sales.
 *
 * Entries are written in the SAME transaction as the action they describe, so
 * "the sale was voided but nothing was logged" is not a state that can exist.
 */

/** Canonical action names. Keep them stable: reports and alerts match on them. */
export const AUDIT_ACTIONS = {
  // Authentication
  loginOk: 'auth.login',
  loginFailed: 'auth.login_failed',
  logout: 'auth.logout',
  accountLocked: 'auth.account_locked',
  pinChanged: 'auth.pin_changed',

  // Users
  userCreated: 'user.created',
  userUpdated: 'user.updated',
  userDeactivated: 'user.deactivated',

  // Till
  saleVoided: 'sale.voided',
  saleReturned: 'sale.returned',
  discountGiven: 'sale.discount',
  priceOverridden: 'sale.price_override',
  drawerOpened: 'drawer.opened',
  expiredSold: 'sale.expired_item',

  // Catalogue and stock
  productCreated: 'product.created',
  productUpdated: 'product.updated',
  priceChanged: 'product.price_changed',
  productDeleted: 'product.deleted',
  productsImported: 'product.imported',
  categoryCreated: 'category.created',
  categoryUpdated: 'category.updated',
  categoryDeleted: 'category.deleted',
  stockReceived: 'stock.received',
  stockAdjusted: 'stock.adjusted',
  wasteRecorded: 'stock.waste',
  stocktakeStarted: 'stock.stocktake_started',
  stocktakeApplied: 'stock.stocktake_applied',
  stocktakeCancelled: 'stock.stocktake_cancelled',

  // Partners
  customerCreated: 'customer.created',
  customerUpdated: 'customer.updated',
  debtCollected: 'customer.debt_collected',
  supplierCreated: 'supplier.created',
  supplierUpdated: 'supplier.updated',
  supplierPaid: 'supplier.paid',
  purchaseCreated: 'purchase.created',
  backupRestoreStaged: 'backup.restore_staged',
  reportExported: 'report.exported',
  creditLimitChanged: 'customer.credit_limit_changed',
  debtWrittenOff: 'customer.debt_written_off',

  // Shifts
  shiftOpened: 'shift.opened',
  shiftClosed: 'shift.closed',
  cashIn: 'cash.in',
  cashOut: 'cash.out',

  // System
  settingsChanged: 'settings.changed',
  firstRunCompleted: 'system.first_run_completed',
  backupCreated: 'backup.created',
  backupRestored: 'backup.restored',
  licenseApplied: 'license.applied',
  integrityProblem: 'system.integrity_problem',
  databaseRepaired: 'system.database_repaired',
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS] | string;

export interface AuditInput {
  action: AuditAction;
  userId?: string | null;
  userName?: string | null;
  entityTable?: string | null;
  entityId?: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown> | null;
}

/**
 * Appends an audit entry (and its outbox row).
 * @returns the new entry's id
 */
export function writeAudit(ctx: AppContext, input: AuditInput): string {
  const storeId = ctx.storeId ?? 'unknown';
  const now = ctx.now();
  const id = uuidv7();

  const row = {
    id,
    store_id: storeId,
    device_id: ctx.deviceId,
    user_id: input.userId ?? null,
    user_name: input.userName ?? null,
    action: input.action,
    entity_table: input.entityTable ?? null,
    entity_id: input.entityId ?? null,
    reason: input.reason ?? null,
    metadata: input.metadata === undefined || input.metadata === null ? null : JSON.stringify(input.metadata),
    created_at: now,
    updated_at: now,
  };

  ctx.db
    .prepare(
      `INSERT INTO audit_log (id, store_id, device_id, user_id, user_name, action, entity_table, entity_id,
                              reason, metadata, created_at, updated_at)
       VALUES (@id, @store_id, @device_id, @user_id, @user_name, @action, @entity_table, @entity_id,
               @reason, @metadata, @created_at, @updated_at)`,
    )
    .run(row);

  enqueue(ctx.db, { table: 'audit_log', rowId: id, op: 'insert', payload: row, storeId, deviceId: ctx.deviceId }, now);
  return id;
}

interface AuditRow {
  id: string;
  store_id: string;
  device_id: string;
  user_id: string | null;
  user_name: string | null;
  action: string;
  entity_table: string | null;
  entity_id: string | null;
  reason: string | null;
  metadata: string | null;
  created_at: string;
}

function mapAudit(row: AuditRow): AuditEntry {
  let metadata: Record<string, unknown> | null = null;
  if (row.metadata !== null) {
    try {
      const parsed: unknown = JSON.parse(row.metadata);
      metadata = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
    } catch {
      metadata = null;
    }
  }
  return {
    id: row.id,
    storeId: row.store_id,
    deviceId: row.device_id,
    userId: row.user_id,
    userName: row.user_name,
    action: row.action,
    entityTable: row.entity_table,
    entityId: row.entity_id,
    reason: row.reason,
    metadata,
    createdAt: row.created_at,
  };
}

export interface AuditQuery {
  fromIso?: string;
  toIso?: string;
  action?: string;
  /** Matches any action starting with this prefix, e.g. `sale.`. */
  actionPrefix?: string;
  userId?: string;
  entityId?: string;
  limit?: number;
  offset?: number;
}

/** Reads audit entries, newest first. */
export function listAudit(db: SqliteDb, storeId: string, query: AuditQuery = {}): AuditEntry[] {
  const where: string[] = ['store_id = ?'];
  const params: (string | number)[] = [storeId];

  if (query.fromIso !== undefined) {
    where.push('created_at >= ?');
    params.push(query.fromIso);
  }
  if (query.toIso !== undefined) {
    where.push('created_at < ?');
    params.push(query.toIso);
  }
  if (query.action !== undefined) {
    where.push('action = ?');
    params.push(query.action);
  }
  if (query.actionPrefix !== undefined) {
    where.push('action LIKE ?');
    params.push(`${query.actionPrefix}%`);
  }
  if (query.userId !== undefined) {
    where.push('user_id = ?');
    params.push(query.userId);
  }
  if (query.entityId !== undefined) {
    where.push('entity_id = ?');
    params.push(query.entityId);
  }

  const limit = Math.min(Math.max(query.limit ?? 200, 1), 2_000);
  const offset = Math.max(query.offset ?? 0, 0);
  params.push(limit, offset);

  const rows = db
    .prepare<(string | number)[], AuditRow>(
      `SELECT id, store_id, device_id, user_id, user_name, action, entity_table, entity_id, reason, metadata, created_at
         FROM audit_log
        WHERE ${where.join(' AND ')}
        ORDER BY created_at DESC, id DESC
        LIMIT ? OFFSET ?`,
    )
    .all(...params);

  return rows.map(mapAudit);
}

/** How many entries match a query (for paging). */
export function countAudit(db: SqliteDb, storeId: string, query: Omit<AuditQuery, 'limit' | 'offset'> = {}): number {
  const where: string[] = ['store_id = ?'];
  const params: string[] = [storeId];
  if (query.fromIso !== undefined) {
    where.push('created_at >= ?');
    params.push(query.fromIso);
  }
  if (query.toIso !== undefined) {
    where.push('created_at < ?');
    params.push(query.toIso);
  }
  if (query.actionPrefix !== undefined) {
    where.push('action LIKE ?');
    params.push(`${query.actionPrefix}%`);
  }
  return (
    db
      .prepare<string[], { c: number }>(`SELECT COUNT(*) AS c FROM audit_log WHERE ${where.join(' AND ')}`)
      .get(...params)?.c ?? 0
  );
}
