/**
 * The licence text format (docs/licensing.md). Pure: no crypto here, so the
 * desktop app (verifies) and the generator tool (signs) share ONE definition
 * and the browser bundle never pulls in Node's crypto.
 *
 * Wire form: `GPOS1.<base64url(json)>.<base64url(ed25519 signature of the json bytes)>`,
 * wrapped at 72 characters in the `.lic` file so it survives Notepad and WhatsApp.
 */

export const LICENSE_PREFIX = 'GPOS1';

export interface LicensePayload {
  v: 1;
  license_id: string;
  store_name: string;
  owner_ref: string;
  machine_id: string;
  issued_at: string;
  core: { valid: 'lifetime' };
  features: { sync?: { expires_at: string } };
}

const MACHINE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** Upper-case, separators removed: `7kqx4-h9mrt…` and `7KQX4H9MRT…` are the same ID. */
export function normalizeMachineId(text: string): string {
  return text.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isValidMachineId(text: string): boolean {
  const n = normalizeMachineId(text);
  return n.length === 25 && [...n].every((c) => MACHINE_ALPHABET.includes(c));
}

export function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export function encodeLicense(json: string, signature: Uint8Array): string {
  return `${LICENSE_PREFIX}.${toBase64Url(new TextEncoder().encode(json))}.${toBase64Url(signature)}`;
}

export function wrapLicense(text: string, width = 72): string {
  const lines: string[] = [];
  for (let i = 0; i < text.length; i += width) lines.push(text.slice(i, i + width));
  return `${lines.join('\n')}\n`;
}

export interface DecodedLicense {
  /** The exact bytes that were signed. */
  jsonBytes: Uint8Array;
  signature: Uint8Array;
  payload: LicensePayload;
}

/** Splits and parses licence text. Returns null for anything malformed; never throws. */
export function decodeLicense(raw: string): DecodedLicense | null {
  if (typeof raw !== 'string' || raw.length > 20_000) return null;
  const text = raw.replace(/\s+/g, '');
  const parts = text.split('.');
  if (parts.length !== 3 || parts[0] !== LICENSE_PREFIX) return null;
  const jsonBytes = fromBase64Url(parts[1] ?? '');
  const signature = fromBase64Url(parts[2] ?? '');
  if (jsonBytes === null || signature === null || signature.length !== 64) return null;
  try {
    const p = JSON.parse(new TextDecoder().decode(jsonBytes)) as Partial<LicensePayload>;
    const sync = p.features?.sync;
    const ok =
      p.v === 1 &&
      typeof p.license_id === 'string' &&
      typeof p.store_name === 'string' &&
      typeof p.owner_ref === 'string' &&
      typeof p.machine_id === 'string' &&
      typeof p.issued_at === 'string' &&
      p.core?.valid === 'lifetime' &&
      (sync === undefined || (typeof sync.expires_at === 'string' && !Number.isNaN(Date.parse(sync.expires_at))));
    return ok ? { jsonBytes, signature, payload: p as LicensePayload } : null;
  } catch {
    return null;
  }
}
