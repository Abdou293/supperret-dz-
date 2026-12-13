import { describe, expect, it } from 'vitest';
import { enroll, syncCommands, syncPull, syncPush, type Deps } from '../_shared/handlers.ts';
import { signStoreToken, verifyStoreToken } from '../_shared/token.ts';

const SECRET = 'x'.repeat(40);
const S1 = '21000000-0000-0000-0000-000000000001', O1 = '11000000-0000-0000-0000-000000000001', J1 = '31000000-0000-0000-0000-000000000001';
const S2 = '21000000-0000-0000-0000-000000000002', O2 = '11000000-0000-0000-0000-000000000002';
const NOW = 1_800_000_000;

type Call = { fn: string; args: Record<string, unknown> };
function deps(handler: (fn: string, args: Record<string, unknown>) => { data: unknown; error?: { code?: string; message: string } | null }): Deps & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls, secret: SECRET, nowSec: () => NOW, ipHash: async () => 'iphash',
    rpc: async (fn, args) => { calls.push({ fn, args }); const r = handler(fn, args); return { data: r.data, error: r.error ?? null }; },
  };
}
const post = (body: unknown, token?: string): Request =>
  new Request('http://x/fn', { method: 'POST', headers: token === undefined ? {} : { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
const tok = (over: Partial<{ store_id: string; owner_id: string; jti: string; sub: string }> = {}): Promise<string> =>
  signStoreToken(SECRET, { sub: 'till-1', store_id: S1, owner_id: O1, jti: J1, ...over }, NOW);

describe('store token', () => {
  it('round-trips and rejects tampering, expiry, wrong secret and alg=none', async () => {
    const t = await tok();
    expect((await verifyStoreToken(SECRET, t, NOW + 10))?.store_id).toBe(S1);
    expect(await verifyStoreToken(SECRET, t, NOW + 400 * 86400 + 1)).toBeNull();
    expect(await verifyStoreToken('y'.repeat(40), t, NOW)).toBeNull();
    const [h, b, s] = t.split('.') as [string, string, string];
    const forged = btoa(JSON.stringify({ ...JSON.parse(atob(b.replace(/-/g, '+').replace(/_/g, '/'))), store_id: S2 })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    expect(await verifyStoreToken(SECRET, `${h}.${forged}.${s}`, NOW)).toBeNull();
    const none = btoa(JSON.stringify({ alg: 'none' })).replace(/=+$/, '');
    expect(await verifyStoreToken(SECRET, `${none}.${b}.`, NOW)).toBeNull();
    expect(await verifyStoreToken(SECRET, 'garbage', NOW)).toBeNull();
  });
  it('refuses a short secret', async () => {
    await expect(signStoreToken('short', { sub: 'a', store_id: S1, owner_id: O1, jti: J1 }, NOW)).rejects.toThrow();
  });
});

describe('enroll', () => {
  const ok = { owner_id: O1, store_id: S1, jti: J1, joined: false };
  it('returns a verifiable token for a valid code', async () => {
    const d = deps(() => ({ data: ok }));
    const res = await enroll(post({ enroll_code: 'AAAA-BBBB-CCCC', device_id: 'till-1', machine_id: 'M', store_name: 'Shop' }), d);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { store_token: string; store_id: string };
    expect((await verifyStoreToken(SECRET, body.store_token, NOW))?.sub).toBe('till-1');
    expect(d.calls[0]?.args.p_ip_hash).toBe('iphash');
  });
  it('401 for a bad code, 429 when rate limited, 400 for garbage', async () => {
    expect((await enroll(post({ enroll_code: 'x', device_id: 'd' }), deps(() => ({ data: { error: 'invalid_code' } })))).status).toBe(401);
    expect((await enroll(post({ enroll_code: 'x', device_id: 'd' }), deps(() => ({ data: null, error: { code: '54000', message: 'rate limited' } })))).status).toBe(429);
    expect((await enroll(post({ device_id: 'd' }), deps(() => ({ data: ok })))).status).toBe(400);
    expect((await enroll(new Request('http://x', { method: 'GET' }), deps(() => ({ data: ok })))).status).toBe(400);
    expect((await enroll(post({ enroll_code: 'x'.repeat(41), device_id: 'd' }), deps(() => ({ data: ok })))).status).toBe(400);
  });
});

describe('sync-push', () => {
  const valid = (fn: string): { data: unknown } => (fn === 'store_token_valid' ? { data: true } : { data: { accepted: ['a'], rejected: [], server_seq: 1 } });
  it('401 without or with a bad token, and when the token was revoked', async () => {
    expect((await syncPush(post({}), deps(valid))).status).toBe(401);
    expect((await syncPush(post({}, 'junk'), deps(valid))).status).toBe(401);
    const revoked = deps((fn) => ({ data: fn === 'store_token_valid' ? false : null }));
    expect((await syncPush(post({ store_id: S1, device_id: 'till-1', rows: [] }, await tok()), revoked)).status).toBe(401);
  });
  it('takes owner and store from the TOKEN, never from the body', async () => {
    const d = deps(valid);
    const res = await syncPush(post({ store_id: S1, device_id: 'till-1', rows: [{ id: 'a' }], owner_id: O2 }, await tok()), d);
    expect(res.status).toBe(200);
    const call = d.calls.find((c) => c.fn === 'sync_apply_batch');
    expect(call?.args).toMatchObject({ p_store_id: S1, p_claimed_owner: O1, p_device_id: 'till-1' });
  });
  it('403 when the body names another store or device than the token', async () => {
    expect((await syncPush(post({ store_id: S2, device_id: 'till-1', rows: [] }, await tok()), deps(valid))).status).toBe(403);
    expect((await syncPush(post({ store_id: S1, device_id: 'other', rows: [] }, await tok()), deps(valid))).status).toBe(403);
  });
  it('400 for oversized batches; 403 when the database refuses', async () => {
    expect((await syncPush(post({ store_id: S1, device_id: 'till-1', rows: new Array(501).fill({}) }, await tok()), deps(valid))).status).toBe(400);
    const refuse = deps((fn) => (fn === 'store_token_valid' ? { data: true } : { data: null, error: { code: '42501', message: 'x' } }));
    expect((await syncPush(post({ store_id: S1, device_id: 'till-1', rows: [] }, await tok()), refuse)).status).toBe(403);
  });
});

describe('sync-pull and commands', () => {
  it('returns rows and the new cursor; rejects bad cursors', async () => {
    const d = deps((fn) => (fn === 'store_token_valid' ? { data: true } : { data: [{ server_seq: 5 }, { server_seq: 9 }] }));
    const res = await syncPull(post({ since: 4 }, await tok()), d);
    expect(((await res.json()) as { cursor: number }).cursor).toBe(9);
    expect((await syncPull(post({ since: -1 }, await tok()), d)).status).toBe(400);
    expect((await syncPull(post({ since: '4' }, await tok()), d)).status).toBe(400);
  });
  it('lists and acknowledges commands', async () => {
    const d = deps((fn) => (fn === 'store_token_valid' ? { data: true } : fn === 'sync_ack_command' ? { data: true } : { data: [{ id: 'c1' }] }));
    expect(((await (await syncCommands(post({ action: 'list' }, await tok()), d)).json()) as { commands: unknown[] }).commands).toHaveLength(1);
    expect(((await (await syncCommands(post({ action: 'ack', id: 'c1', status: 'done' }, await tok()), d)).json()) as { acked: boolean }).acked).toBe(true);
    expect((await syncCommands(post({ action: 'ack', id: 'c1', status: 'hacked' }, await tok()), d)).status).toBe(400);
    expect((await syncCommands(post({ action: 'nope' }, await tok()), d)).status).toBe(400);
  });
});
