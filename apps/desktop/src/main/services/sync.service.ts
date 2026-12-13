import { AppError } from '@grocerypos/shared';
import type { SqliteDb } from '../db/connection.js';
import type { AppContext } from './context.js';
import { markSynced, markFailed, type OutboxRow } from './outbox.service.js';
import { nextCounter } from './store.service.js';
import { writeSettings } from './settings.service.js';
import { hashPin, encodeParams } from '../security/pin.js';
import { writeAudit, AUDIT_ACTIONS } from './audit.service.js';
import { enqueue } from './outbox.service.js';
import { searchTokensFor, writeSearchTokens } from '../db/search-index.js';

/**
 * Cloud sync client (docs/sync-protocol.md).
 *
 * - PUSH: the outbox, in `seq` order, in batches. Network failure leaves rows `pending` (nothing is lost, nothing duplicates:
 *   the cloud deduplicates by outbox id). Server-rejected rows are marked `failed` and parked after MAX_ATTEMPTS.
 * - PULL: rows other tills of the SAME store wrote. They are applied with plain SQL (never through the services, so they are
 *   not queued again) and derived caches (stock, balances) are updated from the ledger rows.
 * The POS never waits for any of this: every function here is called from a background timer or the Sync panel.
 */

export const MAX_ATTEMPTS = 5;
const BATCH = 200;

export interface PushRow { id: string; table_name: string; row_id: string; op: string; payload: Record<string, unknown> }
export interface PeerRow { server_seq: number; table_name: string; row_id: string; op: string; payload: Record<string, unknown>; device_id: string }
export interface PushResult { accepted: string[]; rejected: { id: string; code: string }[]; server_seq: number }
export interface CloudCommand { id: string; kind: string; args: Record<string, unknown> }
export interface EnrollResult { storeId: string; ownerId: string; storeToken: string; joined: boolean }

export class SyncNetworkError extends Error {}
export class SyncAuthError extends Error {}

/** What talks to the cloud. The real one uses fetch; tests use an in-memory cloud with the same rules. */
export interface SyncTransport {
  enroll(req: { enrollCode: string; deviceId: string; machineId: string; storeName: string }): Promise<EnrollResult>;
  push(req: { token: string; storeId: string; deviceId: string; rows: PushRow[] }): Promise<PushResult>;
  pull(req: { token: string; since: number }): Promise<{ rows: PeerRow[]; cursor: number }>;
  commands(req: { token: string }): Promise<CloudCommand[]>;
  ack(req: { token: string; id: string; status: 'done' | 'failed' | 'unsupported' }): Promise<void>;
}

// ------------------------------------------------------------------ state
const K = { token: 'cloud.token', cloudStore: 'cloud.store_id', owner: 'cloud.owner_id', cursor: 'cloud.cursor', lastOk: 'cloud.last_ok_at', lastError: 'cloud.last_error', paused: 'cloud.paused', conflicts: 'cloud.conflicts' } as const;

const getState = (db: SqliteDb, key: string): string | null => db.prepare<[string], { value: string }>('SELECT value FROM sync_state WHERE key = ?').get(key)?.value ?? null;
function setState(db: SqliteDb, key: string, value: string | null, now: string): void {
  if (value === null) db.prepare('DELETE FROM sync_state WHERE key = ?').run(key);
  else db.prepare('INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(key, value, now);
}

export interface SyncStatus {
  enrolled: boolean;
  paused: boolean;
  lastOkAt: string | null;
  lastError: string | null;
  pending: number;
  parked: number;
  conflicts: number;
  cursor: number;
}

export function syncStatus(ctx: AppContext): SyncStatus {
  const c = ctx.db.prepare<[], { p: number; f: number }>(
    `SELECT SUM(status IN ('pending','sending') OR (status = 'failed' AND attempts < ${MAX_ATTEMPTS})) AS p,
            SUM(status = 'failed' AND attempts >= ${MAX_ATTEMPTS}) AS f FROM sync_outbox`,
  ).get();
  return {
    enrolled: getState(ctx.db, K.token) !== null,
    paused: getState(ctx.db, K.paused) === '1',
    lastOkAt: getState(ctx.db, K.lastOk),
    lastError: getState(ctx.db, K.lastError),
    pending: c?.p ?? 0,
    parked: c?.f ?? 0,
    conflicts: Number(getState(ctx.db, K.conflicts) ?? 0),
    cursor: Number(getState(ctx.db, K.cursor) ?? 0),
  };
}

// ------------------------------------------------------------------ enrolment
export async function enrollDevice(ctx: AppContext, transport: SyncTransport, enrollCode: string, machineId: string): Promise<{ joined: boolean }> {
  const code = enrollCode.trim();
  if (code.length < 6 || code.length > 40) throw new AppError('VALIDATION', 'enrolment code looks wrong', { messageKey: 'sync.error.bad_code' });
  const storeName = ctx.storeId === null ? '' : (ctx.db.prepare<[string], { name: string }>('SELECT name FROM stores WHERE id = ?').get(ctx.storeId)?.name ?? '');
  let r: EnrollResult;
  try {
    r = await transport.enroll({ enrollCode: code, deviceId: ctx.deviceId, machineId, storeName });
  } catch (e) {
    if (e instanceof SyncAuthError) throw new AppError('SYNC_FAILED', 'enrolment code refused', { messageKey: 'sync.error.code_refused' });
    throw new AppError('SYNC_FAILED', 'cannot reach the cloud', { messageKey: 'sync.error.offline' });
  }
  const now = ctx.now();
  ctx.db.transaction(() => {
    setState(ctx.db, K.token, r.storeToken, now);
    setState(ctx.db, K.cloudStore, r.storeId, now);
    setState(ctx.db, K.owner, r.ownerId, now);
    setState(ctx.db, K.cursor, '0', now);
    setState(ctx.db, K.paused, null, now);
    setState(ctx.db, K.lastError, null, now);
  }).immediate();
  return { joined: r.joined };
}

export function disconnectSync(ctx: AppContext): void {
  const now = ctx.now();
  for (const k of Object.values(K)) setState(ctx.db, k, null, now);
}

// ------------------------------------------------------------------ cycle
export interface CycleReport { pushed: number; rejected: number; pulled: number; applied: number; conflicts: number; error: string | null; storeId: string | null }

export async function runSyncCycle(ctx: AppContext, transport: SyncTransport): Promise<CycleReport> {
  const report: CycleReport = { pushed: 0, rejected: 0, pulled: 0, applied: 0, conflicts: 0, error: null, storeId: null };
  const token = getState(ctx.db, K.token);
  const cloudStore = getState(ctx.db, K.cloudStore);
  if (token === null || cloudStore === null || getState(ctx.db, K.paused) === '1') return report;
  const now = ctx.now();
  try {
    // PUSH — only when this till has a store of its own (a joining till pulls first).
    for (;;) {
      const rows = pendingRows(ctx.db);
      if (rows.length === 0) break;
      const res = await transport.push({ token, storeId: cloudStore, deviceId: ctx.deviceId, rows: rows.map(toPushRow) });
      const accepted = new Set(res.accepted);
      markSynced(ctx.db, res.accepted, ctx.now());
      for (const rej of res.rejected) markFailed(ctx.db, [rej.id], rej.code, ctx.now());
      report.pushed += accepted.size;
      report.rejected += res.rejected.length;
      if (accepted.size === 0 && res.rejected.length === 0) break;      // nothing moved: avoid a hot loop
      if (rows.length < BATCH) break;
    }
    // PULL — what other tills of this store did.
    for (;;) {
      const since = Number(getState(ctx.db, K.cursor) ?? 0);
      const res = await transport.pull({ token, since });
      if (res.rows.length === 0) break;
      const out = applyPeerRows(ctx, res.rows);
      report.pulled += res.rows.length; report.applied += out.applied; report.conflicts += out.conflicts;
      if (out.storeId !== null) report.storeId = out.storeId;
      setState(ctx.db, K.cursor, String(res.cursor), ctx.now());
      if (res.rows.length < 500) break;
    }
    await runCommands(ctx, transport, token);
    setState(ctx.db, K.lastOk, ctx.now(), now);
    setState(ctx.db, K.lastError, null, now);
    if (report.conflicts > 0) setState(ctx.db, K.conflicts, String(Number(getState(ctx.db, K.conflicts) ?? 0) + report.conflicts), now);
  } catch (e) {
    if (e instanceof SyncAuthError) {
      setState(ctx.db, K.paused, '1', now);                              // token revoked: stop, keep selling
      report.error = 'revoked';
    } else report.error = e instanceof Error ? e.message.slice(0, 200) : 'error';
    setState(ctx.db, K.lastError, report.error, now);
  }
  return report;
}

function pendingRows(db: SqliteDb): OutboxRow[] {
  return db.prepare<[number], OutboxRow>(
    `SELECT seq, id, table_name, row_id, op, payload, status, attempts, created_at FROM sync_outbox
      WHERE status = 'pending' OR (status = 'failed' AND attempts < ${MAX_ATTEMPTS}) ORDER BY seq LIMIT ?`,
  ).all(BATCH);
}
const toPushRow = (r: OutboxRow): PushRow => ({ id: r.id, table_name: r.table_name, row_id: r.row_id, op: r.op, payload: JSON.parse(r.payload) as Record<string, unknown> });

// ------------------------------------------------------------------ applying peer rows
const APPEND_ONLY = new Set(['stock_movements', 'sales', 'sale_lines', 'sale_payments', 'customer_ledger', 'supplier_ledger', 'cash_movements']);
const NEVER_FROM_PEERS = new Set(['audit_log']);
/** Cache columns: rebuilt locally from the ledger rows, never copied from a peer's snapshot. */
const DERIVED: Record<string, readonly string[]> = { customers: ['balance_centimes'], suppliers: ['balance_centimes'], product_batches: ['qty_thousandths'] };
/** Secrets / per-machine state that must never be overwritten by a peer. */
const LOCAL_ONLY_COLS: Record<string, readonly string[]> = { users: ['pin_hash', 'pin_salt', 'pin_algo', 'pin_params', 'failed_attempts', 'locked_until', 'last_login_at', 'device_id'] };

const columnCache = new WeakMap<SqliteDb, Map<string, string[]>>();
function columnsOf(db: SqliteDb, table: string): string[] {
  let m = columnCache.get(db);
  if (m === undefined) { m = new Map(); columnCache.set(db, m); }
  let cols = m.get(table);
  if (cols === undefined) {
    cols = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
    m.set(table, cols);
  }
  return cols;
}

const SAFE_NAME = /^[a-z_]+$/;

export function applyPeerRows(ctx: AppContext, rows: PeerRow[]): { applied: number; conflicts: number; storeId: string | null } {
  const db = ctx.db;
  let applied = 0, conflicts = 0; let storeId: string | null = null;
  const now = ctx.now();
  db.pragma('foreign_keys = OFF');           // parents may arrive in a later batch; checked below
  try {
    db.transaction(() => {
      for (const r of rows) {
        if (!SAFE_NAME.test(r.table_name) || NEVER_FROM_PEERS.has(r.table_name) || columnsOf(db, r.table_name).length === 0) { conflicts += 1; continue; }
        try {
          const res = applyOne(ctx, r, now);
          if (res === 'applied') applied += 1;
          if (r.table_name === 'stores') storeId = r.row_id;
        } catch (e) {
          if (e instanceof Error && /constraint/i.test(e.message)) { conflicts += 1; ctx.log.warn?.(`sync: ${r.table_name}/${r.row_id}: ${e.message}`); }   // e.g. the same barcode created on two tills
          else throw e;
        }
      }
    }).immediate();
  } finally { db.pragma('foreign_keys = ON'); }
  return { applied, conflicts, storeId };
}

function applyOne(ctx: AppContext, r: PeerRow, now: string): 'applied' | 'skipped' {
  const db = ctx.db; const t = r.table_name;
  const allowed = new Set(columnsOf(db, t));
  const skip = new Set([...(DERIVED[t] ?? []), ...(LOCAL_ONLY_COLS[t] ?? [])]);
  const cols = Object.keys(r.payload).filter((c) => allowed.has(c) && SAFE_NAME.test(c) && !skip.has(c) && c !== 'id');
  const exists = db.prepare(`SELECT 1 FROM ${t} WHERE id = ?`).get(r.row_id) !== undefined;
  const val = (c: string): unknown => { const v = r.payload[c]; return typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : typeof v === 'object' && v !== null ? JSON.stringify(v) : v; };

  if (exists) {
    if (APPEND_ONLY.has(t)) return 'skipped';
    const updated = typeof r.payload.updated_at === 'string' ? r.payload.updated_at : null;
    const sets = cols.filter((c) => c !== 'store_id' && c !== 'created_at');
    if (sets.length === 0) return 'skipped';
    const guard = updated !== null && allowed.has('updated_at') ? ' AND updated_at <= ?' : '';
    const res = db.prepare(`UPDATE ${t} SET ${sets.map((c) => `${c} = ?`).join(', ')} WHERE id = ?${guard}`).run(...sets.map(val), r.row_id, ...(guard === '' ? [] : [updated]));
    if (res.changes > 0 && t === 'products') {
      const row = db.prepare<[string], { store_id: string; name_ar: string; name_fr: string | null; sku: string | null }>('SELECT store_id, name_ar, name_fr, sku FROM products WHERE id = ?').get(r.row_id);
      if (row !== undefined) writeSearchTokens(db, row.store_id, r.row_id, searchTokensFor(row.name_ar, row.name_fr, row.sku));
    }
    return res.changes > 0 ? 'applied' : 'skipped';
  }
  // A partial update for a row we never saw cannot be inserted; wait for the full row.
  const required = (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string; notnull: number; dflt_value: unknown; pk: number }[]).filter((c) => c.notnull === 1 && c.dflt_value === null && !skip.has(c.name) && c.pk === 0);
  if (required.some((c) => !(c.name in r.payload))) return 'skipped';

  const insertCols = ['id', ...cols];
  const extra: Record<string, unknown> = {};
  if (t === 'users') Object.assign(extra, { pin_hash: Buffer.alloc(0), pin_salt: Buffer.alloc(0), pin_algo: 'scrypt', pin_params: '{}', device_id: String(r.payload.device_id ?? r.device_id) });
  const allCols = [...insertCols.filter((c) => !(c in extra)), ...Object.keys(extra)];
  const args = allCols.map((c) => (c === 'id' ? r.row_id : c in extra ? extra[c] : val(c)));
  const res = db.prepare(`INSERT INTO ${t} (${allCols.join(', ')}) VALUES (${allCols.map(() => '?').join(', ')})`).run(...args);
  if (res.changes === 0) return 'skipped';

  // Derived caches follow the ledgers.
  const p = r.payload;
  if (t === 'products' && typeof p.name_ar === 'string') {
    const sid = String(p.store_id);
    writeSearchTokens(db, sid, r.row_id, searchTokensFor(p.name_ar, typeof p.name_fr === 'string' ? p.name_fr : null, typeof p.sku === 'string' ? p.sku : null));
    db.prepare('INSERT OR IGNORE INTO product_stock (product_id, store_id, qty_thousandths, last_movement_id, updated_at) VALUES (?, ?, 0, NULL, ?)').run(r.row_id, sid, now);
  }
  if (t === 'stock_movements' && typeof p.product_id === 'string' && typeof p.qty_thousandths === 'number') {
    db.prepare(`INSERT INTO product_stock (product_id, store_id, qty_thousandths, last_movement_id, updated_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(product_id) DO UPDATE SET qty_thousandths = qty_thousandths + excluded.qty_thousandths, last_movement_id = excluded.last_movement_id, updated_at = excluded.updated_at`)
      .run(p.product_id, String(p.store_id), p.qty_thousandths, r.row_id, now);
    if (typeof p.batch_id === 'string') db.prepare('UPDATE product_batches SET qty_thousandths = qty_thousandths + ? WHERE id = ?').run(p.qty_thousandths, p.batch_id);
  } else if (t === 'customer_ledger' && typeof p.customer_id === 'string' && typeof p.amount_centimes === 'number') {
    db.prepare('UPDATE customers SET balance_centimes = balance_centimes + ? WHERE id = ?').run(p.amount_centimes, p.customer_id);
  } else if (t === 'supplier_ledger' && typeof p.supplier_id === 'string' && typeof p.amount_centimes === 'number') {
    db.prepare('UPDATE suppliers SET balance_centimes = balance_centimes + ? WHERE id = ?').run(p.amount_centimes, p.supplier_id);
  }
  return 'applied';
}

/** After a joining till pulled its first rows: make the local database look like a configured shop. */
export function finishJoin(ctx: AppContext): boolean {
  const store = ctx.db.prepare<[], { id: string }>('SELECT id FROM stores WHERE deleted_at IS NULL ORDER BY created_at LIMIT 1').get();
  if (store === undefined) return false;
  ctx.storeId = store.id;
  const now = ctx.now();
  ctx.db.transaction(() => {
    writeSettings(ctx.db, { firstRunCompleted: true }, now);
    nextCounter(ctx.db, 'receipt_no', store.id); nextCounter(ctx.db, 'purchase_no', store.id);
    ctx.db.prepare("UPDATE counters SET value = 0 WHERE store_id = ? AND name IN ('receipt_no','purchase_no') AND value = 1").run(store.id);
  }).immediate();
  return true;
}

/** Users that arrived from another till have no PIN here yet. */
export function usersWithoutPin(ctx: AppContext): { id: string; name: string; role: string }[] {
  return ctx.db.prepare<[], { id: string; name: string; role: string }>("SELECT id, name, role FROM users WHERE length(pin_hash) = 0 AND active = 1 AND deleted_at IS NULL ORDER BY role, name").all();
}

/** Sets the PIN of a user that has none on this till. Never overrides an existing PIN. */
export function setLocalPinOnce(ctx: AppContext, userId: string, pin: string): void {
  const row = ctx.db.prepare<[string], { id: string }>('SELECT id FROM users WHERE id = ? AND length(pin_hash) = 0').get(userId);
  if (row === undefined) throw new AppError('CONFLICT', 'this user already has a PIN here', { messageKey: 'sync.error.pin_exists' });
  const h = hashPin(pin);
  ctx.db.prepare('UPDATE users SET pin_hash = ?, pin_salt = ?, pin_algo = ?, pin_params = ?, updated_at = ? WHERE id = ?').run(h.hash, h.salt, h.algo, encodeParams(h.params), ctx.now(), userId);
}


// ------------------------------------------------------------------ owner commands (from the phone)
/** Commands the owner queued remotely. Each is validated, applied in one transaction, written to the audit log, and acknowledged. */
async function runCommands(ctx: AppContext, transport: SyncTransport, token: string): Promise<void> {
  const list = await transport.commands({ token });
  for (const c of list) {
    let status: 'done' | 'failed' | 'unsupported';
    try { status = applyCommand(ctx, c); } catch { status = 'failed'; }
    await transport.ack({ token, id: c.id, status });
  }
}

export function applyCommand(ctx: AppContext, c: CloudCommand): 'done' | 'failed' | 'unsupported' {
  const storeId = ctx.storeId;
  if (storeId === null) return 'failed';
  const now = ctx.now();
  if (c.kind === 'price.update') {
    const id = c.args.product_id; const price = c.args.price_centimes;
    if (typeof id !== 'string' || typeof price !== 'number' || !Number.isInteger(price) || price <= 0 || price > 100_000_000) return 'failed';
    const old = ctx.db.prepare<[string, string], { price_centimes: number; name_ar: string }>('SELECT price_centimes, name_ar FROM products WHERE id = ? AND store_id = ? AND deleted_at IS NULL').get(id, storeId);
    if (old === undefined) return 'failed';
    ctx.db.transaction(() => {
      ctx.db.prepare('UPDATE products SET price_centimes = ?, updated_at = ? WHERE id = ?').run(price, now, id);
      enqueue(ctx.db, { table: 'products', rowId: id, op: 'update', payload: { id, store_id: storeId, price_centimes: price, updated_at: now }, storeId, deviceId: ctx.deviceId }, now);
      writeAudit(ctx, { action: AUDIT_ACTIONS.priceChanged, userName: 'owner (remote)', entityTable: 'products', entityId: id, metadata: { from: old.price_centimes, to: price, remote: true, product: old.name_ar } });
    }).immediate();
    return 'done';
  }
  return 'unsupported';
}
