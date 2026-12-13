import { SyncAuthError, SyncNetworkError, type EnrollResult, type PeerRow, type PushResult, type SyncTransport } from './sync.service.js';

/**
 * The real transport: HTTPS calls to the vendor's Edge Functions. Only the store token travels (never a service key).
 * Anything that is not a clear "yes" from the server is an error the cycle can retry later; 401 means the token was revoked.
 */
export function httpTransport(baseUrl: string, fetchImpl: typeof fetch = fetch, timeoutMs = 20_000): SyncTransport {
  const base = baseUrl.replace(/\/+$/, '');
  async function call<T>(fn: string, body: unknown, token?: string): Promise<T> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl(`${base}/${fn}`, { method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json', ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) });
    } catch (e) {
      throw new SyncNetworkError(e instanceof Error && e.name === 'AbortError' ? 'timeout' : 'offline');
    } finally { clearTimeout(timer); }
    if (res.status === 401 || res.status === 403) throw new SyncAuthError(`HTTP ${res.status}`);
    if (res.status === 429) throw new SyncNetworkError('rate limited');
    if (!res.ok) throw new SyncNetworkError(`HTTP ${res.status}`);
    try { return (await res.json()) as T; } catch { throw new SyncNetworkError('bad response'); }
  }
  return {
    async enroll(req): Promise<EnrollResult> {
      const r = await call<{ store_id: string; owner_id: string; store_token: string; joined: boolean }>('enroll', { enroll_code: req.enrollCode, device_id: req.deviceId, machine_id: req.machineId, store_name: req.storeName });
      return { storeId: r.store_id, ownerId: r.owner_id, storeToken: r.store_token, joined: r.joined };
    },
    push: (req) => call<PushResult>('sync-push', { store_id: req.storeId, device_id: req.deviceId, rows: req.rows }, req.token),
    pull: (req) => call<{ rows: PeerRow[]; cursor: number }>('sync-pull', { since: req.since }, req.token),
    async commands(req) {
      const r = await call<{ commands: { id: string; kind: string; args: Record<string, unknown> }[] }>('sync-commands', { action: 'list' }, req.token);
      return Array.isArray(r.commands) ? r.commands : [];
    },
    async ack(req) { await call('sync-commands', { action: 'ack', id: req.id, status: req.status }, req.token); },
  };
}
