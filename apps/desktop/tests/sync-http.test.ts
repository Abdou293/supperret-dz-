import { describe, expect, it } from 'vitest';
import { httpTransport } from '@main/services/sync-http.js';
import { SyncAuthError, SyncNetworkError } from '@main/services/sync.service.js';

const reply = (status: number, body: unknown = {}): typeof fetch => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

describe('http transport', () => {
  it('sends only the bearer token and maps the enrol response', async () => {
    const seen: { url: string; auth: string | null; body: string }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      seen.push({ url, auth: new Headers(init.headers).get('authorization'), body: String(init.body) });
      return new Response(JSON.stringify({ store_id: 's', owner_id: 'o', store_token: 'tok', joined: true }), { status: 200 });
    }) as unknown as typeof fetch;
    const t = httpTransport('https://x.supabase.co/functions/v1/', f);
    const r = await t.enroll({ enrollCode: 'AAAA-BBBB-CCCC', deviceId: 'd', machineId: 'm', storeName: 'n' });
    expect(r).toEqual({ storeId: 's', ownerId: 'o', storeToken: 'tok', joined: true });
    expect(seen[0]?.url).toBe('https://x.supabase.co/functions/v1/enroll');
    expect(seen[0]?.auth).toBeNull();
    await t.pull({ token: 'tok', since: 3 });
    expect(seen[1]?.auth).toBe('Bearer tok');
    expect(seen[1]?.url).toBe('https://x.supabase.co/functions/v1/sync-pull');
    expect(JSON.stringify(seen)).not.toMatch(/service_role|apikey/i);
  });

  it('401/403 = auth error (stop), everything else = retry later', async () => {
    await expect(httpTransport('http://x', reply(401)).pull({ token: 't', since: 0 })).rejects.toBeInstanceOf(SyncAuthError);
    await expect(httpTransport('http://x', reply(403)).pull({ token: 't', since: 0 })).rejects.toBeInstanceOf(SyncAuthError);
    await expect(httpTransport('http://x', reply(500)).pull({ token: 't', since: 0 })).rejects.toBeInstanceOf(SyncNetworkError);
    await expect(httpTransport('http://x', reply(429)).pull({ token: 't', since: 0 })).rejects.toBeInstanceOf(SyncNetworkError);
    const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    await expect(httpTransport('http://x', down).pull({ token: 't', since: 0 })).rejects.toBeInstanceOf(SyncNetworkError);
    const garbage = (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch;
    await expect(httpTransport('http://x', garbage).pull({ token: 't', since: 0 })).rejects.toBeInstanceOf(SyncNetworkError);
  });

  it('times out instead of hanging the sync loop', async () => {
    const hang = ((_u: string, init: RequestInit) => new Promise((_res, rej) => { init.signal?.addEventListener('abort', () => rej(Object.assign(new Error('abort'), { name: 'AbortError' }))); })) as unknown as typeof fetch;
    await expect(httpTransport('http://x', hang, 30).pull({ token: 't', since: 0 })).rejects.toThrow('timeout');
  });
});
