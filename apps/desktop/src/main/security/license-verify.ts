import { createPublicKey, verify } from 'node:crypto';
import { decodeLicense, fromBase64Url, normalizeMachineId, type LicensePayload } from '@grocerypos/shared';

/** DER prefix that turns a raw 32-byte Ed25519 key into an SPKI structure Node understands. */
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export type LicenseRejection = 'no_public_key' | 'format' | 'signature' | 'machine';

export type LicenseVerification =
  | { ok: true; payload: LicensePayload }
  | { ok: false; reason: LicenseRejection };

/**
 * Pure, synchronous, offline verification (docs/licensing.md §Verification).
 * Never throws: every failure is a reason the UI can explain in Arabic.
 */
export function verifyLicense(text: string, input: { publicKeyB64: string; machineId: string }): LicenseVerification {
  const raw = fromBase64Url(input.publicKeyB64.trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
  if (raw === null || raw.length !== 32) return { ok: false, reason: 'no_public_key' };
  const decoded = decodeLicense(text);
  if (decoded === null) return { ok: false, reason: 'format' };
  let valid = false;
  try {
    const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(raw)]), format: 'der', type: 'spki' });
    valid = verify(null, Buffer.from(decoded.jsonBytes), key, Buffer.from(decoded.signature));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: 'signature' };
  if (normalizeMachineId(decoded.payload.machine_id) !== normalizeMachineId(input.machineId)) return { ok: false, reason: 'machine' };
  return { ok: true, payload: decoded.payload };
}
