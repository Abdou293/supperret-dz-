import { AppError, cleanText, uuidv7, type AppSettings, type StoreProfile } from '@grocerypos/shared';
import { withTransaction, type SqliteDb } from '../db/connection.js';
import { enqueue } from './outbox.service.js';
import { AUDIT_ACTIONS, writeAudit } from './audit.service.js';
import { writeSettings } from './settings.service.js';
import { createUser } from './users.service.js';
import type { AppContext } from './context.js';

/** Raw `stores` row. */
interface StoreRow {
  id: string;
  name: string;
  address_line: string | null;
  phone: string | null;
  tax_id: string | null;
  receipt_footer: string | null;
  logo_data_url: string | null;
  currency_label: string;
  created_at: string;
}

function mapStore(row: StoreRow): StoreProfile {
  return {
    id: row.id,
    name: row.name,
    addressLine: row.address_line,
    phone: row.phone,
    taxId: row.tax_id,
    receiptFooter: row.receipt_footer,
    logoDataUrl: row.logo_data_url,
    currencyLabel: row.currency_label,
    createdAt: row.created_at,
  };
}

const SELECT_STORE = `SELECT id, name, address_line, phone, tax_id, receipt_footer, logo_data_url,
                             currency_label, created_at
                        FROM stores WHERE deleted_at IS NULL ORDER BY created_at LIMIT 1`;

/** The store this installation serves, or `null` before the first-run wizard. */
export function readStore(db: SqliteDb): StoreProfile | null {
  const row = db.prepare<[], StoreRow>(SELECT_STORE).get();
  return row === undefined ? null : mapStore(row);
}

export interface FirstRunInput {
  storeName: string;
  addressLine?: string | null;
  phone?: string | null;
  taxId?: string | null;
  receiptFooter?: string | null;
  logoDataUrl?: string | null;
  currencyLabel?: string;
  /** The owner account created alongside the store. */
  ownerName: string;
  ownerPin: string;
  settings?: Partial<AppSettings>;
}

export interface FirstRunResult {
  store: StoreProfile;
  ownerUserId: string;
  settings: AppSettings;
}

/**
 * The first-run wizard (§4.3.1), as ONE transaction.
 *
 * Either the shop ends up with a store + an owner who can log in, or nothing
 * is written at all. A half-configured install that nobody can sign into is
 * the worst possible outcome on a shop counter, so it is made impossible here.
 */
export function completeFirstRun(ctx: AppContext, input: FirstRunInput): FirstRunResult {
  const name = cleanText(input.storeName);
  if (name === null || name.length < 2 || name.length > 60) {
    throw AppError.validation('store name must be 2..60 characters', { messageKey: 'firstRun.error.storeName' });
  }
  const ownerName = cleanText(input.ownerName);
  if (ownerName === null) {
    throw AppError.validation('owner name is required', { messageKey: 'firstRun.error.ownerName' });
  }

  const existing = readStore(ctx.db);
  if (existing !== null) {
    throw new AppError('CONFLICT', 'this installation already has a store', {
      messageKey: 'firstRun.error.alreadyDone',
    });
  }

  const now = ctx.now();
  const storeId = uuidv7();

  return withTransaction(ctx.db, () => {
    const row = {
      id: storeId,
      store_id: storeId,
      device_id: ctx.deviceId,
      name,
      address_line: cleanText(input.addressLine),
      phone: cleanText(input.phone),
      tax_id: cleanText(input.taxId),
      receipt_footer: cleanText(input.receiptFooter),
      logo_data_url: input.logoDataUrl ?? null,
      currency_label: cleanText(input.currencyLabel) ?? 'DA',
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };

    ctx.db
      .prepare(
        `INSERT INTO stores (id, store_id, device_id, name, address_line, phone, tax_id, receipt_footer,
                             logo_data_url, currency_label, created_at, updated_at, deleted_at)
         VALUES (@id, @store_id, @device_id, @name, @address_line, @phone, @tax_id, @receipt_footer,
                 @logo_data_url, @currency_label, @created_at, @updated_at, @deleted_at)`,
      )
      .run(row);

    enqueue(
      ctx.db,
      { table: 'stores', rowId: storeId, op: 'insert', payload: row, storeId, deviceId: ctx.deviceId },
      now,
    );

    // The context must know the store before createUser / writeAudit run.
    ctx.storeId = storeId;

    const owner = createUser(ctx, {
      name: ownerName,
      role: 'owner',
      pin: input.ownerPin,
    });

    const settings = writeSettings(
      ctx.db,
      { ...(input.settings ?? {}), firstRunCompleted: true },
      now,
    );

    ctx.db
      .prepare(
        `INSERT INTO counters (name, store_id, value) VALUES ('receipt_no', ?, 0), ('purchase_no', ?, 0)
         ON CONFLICT(name, store_id) DO NOTHING`,
      )
      .run(storeId, storeId);

    writeAudit(ctx, {
      action: AUDIT_ACTIONS.firstRunCompleted,
      userId: owner.id,
      userName: owner.name,
      entityTable: 'stores',
      entityId: storeId,
      metadata: { storeName: name, language: settings.language, paperWidth: settings.paperWidth },
    });

    const created = readStore(ctx.db);
    if (created === null) throw AppError.notFound('Store', storeId);
    return { store: created, ownerUserId: owner.id, settings };
  });
}

export interface UpdateStoreInput {
  name?: string;
  addressLine?: string | null;
  phone?: string | null;
  taxId?: string | null;
  receiptFooter?: string | null;
  logoDataUrl?: string | null;
  currencyLabel?: string;
}

/** Edits the shop's identity (owner/manager action). */
export function updateStore(ctx: AppContext, input: UpdateStoreInput, actor: { id: string; name: string } | null): StoreProfile {
  const existing = readStore(ctx.db);
  if (existing === null) throw AppError.notFound('Store');

  const name = input.name === undefined ? existing.name : cleanText(input.name);
  if (name === null || name.length < 2 || name.length > 60) {
    throw AppError.validation('store name must be 2..60 characters', { messageKey: 'firstRun.error.storeName' });
  }

  const now = ctx.now();
  return withTransaction(ctx.db, () => {
    ctx.db
      .prepare(
        `UPDATE stores SET name = ?, address_line = ?, phone = ?, tax_id = ?, receipt_footer = ?,
                           logo_data_url = ?, currency_label = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(
        name,
        input.addressLine === undefined ? existing.addressLine : cleanText(input.addressLine),
        input.phone === undefined ? existing.phone : cleanText(input.phone),
        input.taxId === undefined ? existing.taxId : cleanText(input.taxId),
        input.receiptFooter === undefined ? existing.receiptFooter : cleanText(input.receiptFooter),
        input.logoDataUrl === undefined ? existing.logoDataUrl : input.logoDataUrl,
        input.currencyLabel === undefined ? existing.currencyLabel : (cleanText(input.currencyLabel) ?? 'DA'),
        now,
        existing.id,
      );

    const updated = readStore(ctx.db);
    if (updated === null) throw AppError.notFound('Store', existing.id);

    enqueue(
      ctx.db,
      {
        table: 'stores',
        rowId: existing.id,
        op: 'update',
        payload: { ...updated, updated_at: now },
        storeId: existing.id,
        deviceId: ctx.deviceId,
      },
      now,
    );
    writeAudit(ctx, {
      action: AUDIT_ACTIONS.settingsChanged,
      userId: actor?.id ?? null,
      userName: actor?.name ?? null,
      entityTable: 'stores',
      entityId: existing.id,
      metadata: { before: existing, after: updated },
    });

    return updated;
  });
}

/** Next value of a per-store counter (receipt numbers, purchase numbers). */
export function nextCounter(db: SqliteDb, name: string, storeId: string): number {
  const row = db
    .prepare<[string, string], { value: number }>(
      `INSERT INTO counters (name, store_id, value) VALUES (?, ?, 1)
       ON CONFLICT(name, store_id) DO UPDATE SET value = value + 1
       RETURNING value`,
    )
    .get(name, storeId);
  if (row === undefined) throw new AppError('CONFLICT', `counter "${name}" could not be advanced`);
  return row.value;
}
