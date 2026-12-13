// Request logic of every Edge Function, with its dependencies injected so it can be unit-tested.
import { verifyStoreToken, signStoreToken, type StoreClaims } from './token.ts';

export interface Deps {
  /** Calls a Postgres function with the SERVICE ROLE (only inside Edge Functions). */
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message: string } | null }>;
  secret: string;
  nowSec: () => number;
  /** Salted hash of the caller's IP for rate limiting (never the raw IP). */
  ipHash: (req: Request) => Promise<string>;
}
export type Handler = (req: Request, deps: Deps) => Promise<Response>;

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const MAX_BODY = 1_000_000;

async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  if (req.method !== 'POST') return null;
  const text = await req.text();
  if (text.length > MAX_BODY) return null;
  try { const v = JSON.parse(text) as unknown; return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null; } catch { return null; }
}

/** Verifies the bearer token AND that it has not been revoked / the owner suspended. */
async function authenticate(req: Request, deps: Deps): Promise<StoreClaims | Response> {
  const auth = req.headers.get('authorization') ?? '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const claims = await verifyStoreToken(deps.secret, token, deps.nowSec());
  if (claims === null) return json(401, { error: 'unauthorized' });
  const { data, error } = await deps.rpc('store_token_valid', { p_jti: claims.jti, p_store_id: claims.store_id, p_owner_id: claims.owner_id });
  if (error !== null || data !== true) return json(401, { error: 'token_revoked' });
  return claims;
}

const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);

export const enroll: Handler = async (req, deps) => {
  const body = await readJson(req);
  if (body === null) return json(400, { error: 'bad_request' });
  const code = str(body.enroll_code, 40); const device = str(body.device_id, 64);
  if (code === null || device === null) return json(400, { error: 'bad_request' });
  const machine = typeof body.machine_id === 'string' ? body.machine_id.slice(0, 64) : null;
  const storeName = typeof body.store_name === 'string' ? body.store_name.slice(0, 80) : '';
  const { data, error } = await deps.rpc('consume_enroll_code', { p_code: code, p_ip_hash: await deps.ipHash(req), p_store_name: storeName, p_device_id: device, p_machine_id: machine });
  if (error !== null) return error.code === '54000' ? json(429, { error: 'rate_limited' }) : json(500, { error: 'server_error' });
  const r = data as { error?: string; owner_id?: string; store_id?: string; jti?: string; joined?: boolean };
  if (r.error !== undefined || r.jti === undefined || r.store_id === undefined || r.owner_id === undefined) return json(401, { error: 'invalid_code' });
  const token = await signStoreToken(deps.secret, { sub: device, store_id: r.store_id, owner_id: r.owner_id, jti: r.jti }, deps.nowSec());
  return json(200, { store_id: r.store_id, owner_id: r.owner_id, store_token: token, joined: r.joined === true });
};

export const syncPush: Handler = async (req, deps) => {
  const claims = await authenticate(req, deps); if (claims instanceof Response) return claims;
  const body = await readJson(req); if (body === null) return json(400, { error: 'bad_request' });
  if (body.store_id !== claims.store_id || body.device_id !== claims.sub) return json(403, { error: 'wrong_store' });   // token and body must agree
  if (!Array.isArray(body.rows) || body.rows.length > 500) return json(400, { error: 'bad_batch' });
  const { data, error } = await deps.rpc('sync_apply_batch', { p_store_id: claims.store_id, p_claimed_owner: claims.owner_id, p_device_id: claims.sub, p_rows: body.rows });
  if (error !== null) return error.code === '42501' ? json(403, { error: 'forbidden' }) : json(500, { error: 'server_error' });
  return json(200, data);
};

export const syncPull: Handler = async (req, deps) => {
  const claims = await authenticate(req, deps); if (claims instanceof Response) return claims;
  const body = await readJson(req); if (body === null) return json(400, { error: 'bad_request' });
  const since = typeof body.since === 'number' && Number.isInteger(body.since) && body.since >= 0 ? body.since : null;
  if (since === null) return json(400, { error: 'bad_cursor' });
  const { data, error } = await deps.rpc('sync_pull_peers', { p_store_id: claims.store_id, p_claimed_owner: claims.owner_id, p_device_id: claims.sub, p_since: since, p_limit: 500 });
  if (error !== null) return error.code === '42501' ? json(403, { error: 'forbidden' }) : json(500, { error: 'server_error' });
  const rows = (data as { server_seq: number }[]) ?? [];
  return json(200, { rows, cursor: rows.length > 0 ? (rows[rows.length - 1]?.server_seq ?? since) : since });
};

export const syncCommands: Handler = async (req, deps) => {
  const claims = await authenticate(req, deps); if (claims instanceof Response) return claims;
  const body = await readJson(req); if (body === null) return json(400, { error: 'bad_request' });
  if (body.action === 'list') {
    const { data, error } = await deps.rpc('sync_pending_commands', { p_store_id: claims.store_id, p_claimed_owner: claims.owner_id });
    return error === null ? json(200, { commands: data }) : json(500, { error: 'server_error' });
  }
  if (body.action === 'ack') {
    const id = str(body.id, 40); const status = body.status;
    if (id === null || (status !== 'done' && status !== 'failed' && status !== 'unsupported')) return json(400, { error: 'bad_request' });
    const { data, error } = await deps.rpc('sync_ack_command', { p_store_id: claims.store_id, p_claimed_owner: claims.owner_id, p_id: id, p_status: status });
    return error === null ? json(200, { acked: data === true }) : json(500, { error: 'server_error' });
  }
  return json(400, { error: 'bad_request' });
};
