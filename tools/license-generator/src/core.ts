import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { decodeLicense, encodeLicense, fromBase64Url, isValidMachineId, normalizeMachineId, toBase64Url, uuidv7, wrapLicense, type LicensePayload } from '@grocerypos/shared';

/** Pure functions of the generator: no file or console access, so they can be tested. */

const SPKI_PREFIX_LEN = 12; // the fixed DER header in front of the 32 raw key bytes

export interface KeyPair {
  privatePem: string;
  /** Raw 32-byte public key, base64 (what the desktop app embeds). */
  publicB64: string;
}

export function createKeyPair(): KeyPair {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  return {
    privatePem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    publicB64: Buffer.from(spki.subarray(SPKI_PREFIX_LEN)).toString('base64'),
  };
}

export interface IssueInput {
  privatePem: string;
  storeName: string;
  ownerRef: string;
  machineId: string;
  /** `YYYY-MM-DD`; omit for a core-only licence. */
  syncExpiresOn?: string | null;
  /** For tests. */
  now?: Date;
}

export class IssueError extends Error {}

/** Refuses obvious mistakes so the shopkeeper never finds them first. */
export function issueLicense(input: IssueInput): { text: string; payload: LicensePayload } {
  const now = input.now ?? new Date();
  const storeName = input.storeName.trim();
  const ownerRef = input.ownerRef.trim();
  if (storeName === '') throw new IssueError('store name is empty');
  if (ownerRef === '') throw new IssueError('owner reference is empty');
  if (!isValidMachineId(input.machineId)) throw new IssueError('machine ID is not valid: it must be 25 letters/digits (5 groups of 5), copied from the app');
  const features: LicensePayload['features'] = {};
  if (input.syncExpiresOn !== undefined && input.syncExpiresOn !== null && input.syncExpiresOn !== '') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.syncExpiresOn) || Number.isNaN(Date.parse(input.syncExpiresOn))) throw new IssueError('sync date must look like 2027-12-31');
    if (input.syncExpiresOn < now.toISOString().slice(0, 10)) throw new IssueError('sync date is in the past');
    features.sync = { expires_at: `${input.syncExpiresOn}T00:00:00.000Z` };
  }
  const m = normalizeMachineId(input.machineId);
  const payload: LicensePayload = {
    v: 1,
    license_id: uuidv7(),
    store_name: storeName,
    owner_ref: ownerRef,
    machine_id: [m.slice(0, 5), m.slice(5, 10), m.slice(10, 15), m.slice(15, 20), m.slice(20, 25)].join('-'),
    issued_at: now.toISOString(),
    core: { valid: 'lifetime' },
    features,
  };
  const json = JSON.stringify(payload);
  const signature = sign(null, Buffer.from(json, 'utf8'), createPrivateKey(input.privatePem));
  return { text: wrapLicense(encodeLicense(json, signature)), payload };
}

export interface UpdateInput { privatePem: string; version: string; fileName: string; sha256: string; size: number; notes?: string; now?: Date }

/** Signs an update manifest `UPD1.<json>.<signature>` for the installer file. */
export function signUpdate(input: UpdateInput): string {
  if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(input.version)) throw new IssueError('version must look like 1.2.0');
  if (!/^[A-Za-z0-9._ -]{1,100}\.exe$/.test(input.fileName)) throw new IssueError('installer must be a plain .exe file name');
  if (!/^[0-9a-f]{64}$/.test(input.sha256)) throw new IssueError('bad sha256');
  const json = JSON.stringify({ v: 1, version: input.version, file_name: input.fileName, sha256: input.sha256, size: input.size, issued_at: (input.now ?? new Date()).toISOString(), ...(input.notes === undefined ? {} : { notes: input.notes.slice(0, 500) }) });
  const sig = sign(null, Buffer.from(json, 'utf8'), createPrivateKey(input.privatePem));
  return `UPD1.${toBase64Url(Buffer.from(json, 'utf8'))}.${toBase64Url(sig)}`;
}

/** Signature-only check (the machine is checked by the app). */
export function checkLicense(text: string, publicB64: string): LicensePayload | null {
  const raw = fromBase64Url(publicB64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
  const decoded = decodeLicense(text);
  if (raw === null || raw.length !== 32 || decoded === null) return null;
  const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(raw)]), format: 'der', type: 'spki' });
  return verify(null, Buffer.from(decoded.jsonBytes), key, Buffer.from(decoded.signature)) ? decoded.payload : null;
}

export function publicKeyFileText(publicB64: string): string {
  return `/**
 * The vendor's Ed25519 PUBLIC key (raw 32 bytes, base64). Public by design: it can
 * only VERIFY licences, never create them.
 *
 * Written by \`npm run license:gen -- init\`. The matching PRIVATE key lives in
 * tools/license-generator/keys/ and must never be committed or shipped.
 */
export const LICENSE_PUBLIC_KEY_B64 = '${publicB64}';
`;
}

export { toBase64Url };
