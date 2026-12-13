// HS256 store tokens, Web Crypto only (runs in Deno Edge Functions and in Node for tests).
// The signing secret (STORE_TOKEN_SECRET) lives ONLY in the Edge Function environment.
export interface StoreClaims { sub: string; store_id: string; owner_id: string; jti: string; iat: number; exp: number }

const enc = new TextEncoder();
const b64u = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s: string): Uint8Array => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const key = (secret: string): Promise<CryptoKey> => crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

export async function signStoreToken(secret: string, claims: Omit<StoreClaims, 'iat' | 'exp'>, nowSec: number, ttlSec = 400 * 86400): Promise<string> {
  if (secret.length < 32) throw new Error('STORE_TOKEN_SECRET must be at least 32 characters');
  const head = b64u(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = b64u(enc.encode(JSON.stringify({ ...claims, iat: nowSec, exp: nowSec + ttlSec })));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await key(secret), enc.encode(`${head}.${body}`)));
  return `${head}.${body}.${b64u(sig)}`;
}

/** Returns the claims, or null for ANY problem (bad shape, bad signature, expired, wrong algorithm). */
export async function verifyStoreToken(secret: string, token: string, nowSec: number): Promise<StoreClaims | null> {
  const parts = token.split('.');
  if (parts.length !== 3 || secret.length < 32) return null;
  const [head, body, sig] = parts as [string, string, string];
  try {
    const header = JSON.parse(new TextDecoder().decode(unb64u(head))) as { alg?: string };
    if (header.alg !== 'HS256') return null;
    const ok = await crypto.subtle.verify('HMAC', await key(secret), unb64u(sig), enc.encode(`${head}.${body}`));
    if (!ok) return null;
    const c = JSON.parse(new TextDecoder().decode(unb64u(body))) as Partial<StoreClaims>;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (typeof c.exp !== 'number' || c.exp <= nowSec) return null;
    if (typeof c.store_id !== 'string' || !uuid.test(c.store_id) || typeof c.owner_id !== 'string' || !uuid.test(c.owner_id)) return null;
    if (typeof c.jti !== 'string' || !uuid.test(c.jti) || typeof c.sub !== 'string' || c.sub.length === 0 || c.sub.length > 64) return null;
    return c as StoreClaims;
  } catch { return null; }
}
