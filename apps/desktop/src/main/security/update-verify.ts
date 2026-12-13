import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { fromBase64Url } from '@grocerypos/shared';

/**
 * Offline updates (docs/updates.md). A vendor-signed manifest `UPD1.<json>.<signature>` names ONE installer file and its SHA-256.
 * The app installs nothing that is not signed by the vendor key it already trusts for licences, and never downgrades.
 */
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export interface UpdatePayload { v: 1; version: string; file_name: string; sha256: string; size: number; issued_at: string; notes?: string }
export type UpdateRejection = 'no_public_key' | 'format' | 'signature' | 'file_name' | 'not_newer' | 'file_missing' | 'size' | 'hash';

export function parseVersion(v: string): number[] | null {
  const m = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/.exec(v.trim());
  return m === null ? null : [Number(m[1]), Number(m[2]), Number(m[3])];
}
export function isNewer(candidate: string, current: string): boolean {
  const a = parseVersion(candidate); const b = parseVersion(current.replace(/-.*$/, ''));
  if (a === null || b === null) return false;
  for (let i = 0; i < 3; i += 1) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}

export function verifyUpdateManifest(text: string, publicKeyB64: string, currentVersion: string): { ok: true; payload: UpdatePayload } | { ok: false; reason: UpdateRejection } {
  const raw = fromBase64Url(publicKeyB64.trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
  if (raw === null || raw.length !== 32) return { ok: false, reason: 'no_public_key' };
  const parts = text.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'UPD1') return { ok: false, reason: 'format' };
  const json = fromBase64Url(parts[1] ?? ''); const sig = fromBase64Url(parts[2] ?? '');
  if (json === null || sig === null) return { ok: false, reason: 'format' };
  let good = false;
  try { good = verify(null, Buffer.from(json), createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(raw)]), format: 'der', type: 'spki' }), Buffer.from(sig)); } catch { good = false; }
  if (!good) return { ok: false, reason: 'signature' };
  let p: UpdatePayload;
  try { p = JSON.parse(Buffer.from(json).toString('utf8')) as UpdatePayload; } catch { return { ok: false, reason: 'format' }; }
  if (p.v !== 1 || typeof p.version !== 'string' || parseVersion(p.version) === null || typeof p.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(p.sha256) || typeof p.size !== 'number') return { ok: false, reason: 'format' };
  // A plain file name only: no folders, no "..", an installer extension.
  if (typeof p.file_name !== 'string' || !/^[A-Za-z0-9._ -]{1,100}\.exe$/.test(p.file_name) || p.file_name.includes('..')) return { ok: false, reason: 'file_name' };
  if (!isNewer(p.version, currentVersion)) return { ok: false, reason: 'not_newer' };
  return { ok: true, payload: p };
}

export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path).on('data', (d) => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}
