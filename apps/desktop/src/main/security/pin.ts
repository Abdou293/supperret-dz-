import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { AppError } from '@grocerypos/shared';

/**
 * PIN storage.
 *
 * A till PIN is short by design (a cashier types it dozens of times an hour),
 * so the keyspace is small and the hash alone cannot be the whole defence.
 * Three things protect it together:
 *   1. scrypt with a per-user random salt — an offline guess costs ~100 ms,
 *      so brute-forcing 10 000 four-digit PINs takes ~17 minutes per user
 *      rather than microseconds;
 *   2. account lock-out after repeated failures (see auth.service.ts);
 *   3. the database never leaves the shop's PC, and the hash is NEVER synced.
 */

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
  keylen: number;
}

/**
 * ~100 ms on a low-end 2015 office PC, ~45 ms on a modern one.
 * Memory cost is 128 * N * r = 16 MB, fine next to a 4 GB budget.
 */
export const DEFAULT_SCRYPT_PARAMS: Readonly<ScryptParams> = Object.freeze({
  N: 16_384,
  r: 8,
  p: 1,
  keylen: 32,
});

export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 8;

export interface StoredPin {
  hash: Buffer;
  salt: Buffer;
  algo: 'scrypt';
  params: ScryptParams;
}

/** Reasons a PIN can be refused, as i18n keys. */
export type PinRejection =
  | 'pin.error.length'
  | 'pin.error.digits_only'
  | 'pin.error.all_same'
  | 'pin.error.sequential';

/**
 * Checks a new PIN against the shop's policy.
 * @returns `null` when acceptable, otherwise the i18n key of the problem
 */
export function validatePin(pin: string): PinRejection | null {
  if (typeof pin !== 'string' || pin.length < PIN_MIN_LENGTH || pin.length > PIN_MAX_LENGTH) {
    return 'pin.error.length';
  }
  if (!/^[0-9]+$/.test(pin)) return 'pin.error.digits_only';
  if (/^(\d)\1+$/.test(pin)) return 'pin.error.all_same';

  let ascending = true;
  let descending = true;
  for (let i = 1; i < pin.length; i += 1) {
    const prev = pin.charCodeAt(i - 1);
    const cur = pin.charCodeAt(i);
    if (cur !== prev + 1) ascending = false;
    if (cur !== prev - 1) descending = false;
  }
  if (ascending || descending) return 'pin.error.sequential';

  return null;
}

/** Hashes a PIN for storage. Throws `VALIDATION` when the PIN breaks policy. */
export function hashPin(pin: string, params: ScryptParams = DEFAULT_SCRYPT_PARAMS): StoredPin {
  const rejection = validatePin(pin);
  if (rejection !== null) {
    throw new AppError('VALIDATION', `PIN rejected: ${rejection}`, { messageKey: rejection });
  }
  const salt = randomBytes(16);
  const hash = scryptSync(pin.normalize('NFKC'), salt, params.keylen, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: 256 * params.N * params.r,
  });
  return { hash, salt, algo: 'scrypt', params };
}

/**
 * Verifies a PIN in constant time.
 * Never throws on a wrong PIN — it returns false, so the caller can count
 * attempts and lock the account.
 */
export function verifyPin(pin: string, stored: StoredPin): boolean {
  if (typeof pin !== 'string' || pin === '') return false;
  try {
    const candidate = scryptSync(pin.normalize('NFKC'), stored.salt, stored.params.keylen, {
      N: stored.params.N,
      r: stored.params.r,
      p: stored.params.p,
      maxmem: 256 * stored.params.N * stored.params.r,
    });
    if (candidate.length !== stored.hash.length) return false;
    return timingSafeEqual(candidate, stored.hash);
  } catch {
    return false;
  }
}

/** Serialises params for the `users.pin_params` column. */
export function encodeParams(params: ScryptParams): string {
  return JSON.stringify(params);
}

/** Reads `users.pin_params`, falling back to the defaults for old rows. */
export function decodeParams(json: string): ScryptParams {
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed === 'object' && parsed !== null) {
      const p = parsed as Partial<ScryptParams>;
      if (
        typeof p.N === 'number' &&
        typeof p.r === 'number' &&
        typeof p.p === 'number' &&
        typeof p.keylen === 'number'
      ) {
        return { N: p.N, r: p.r, p: p.p, keylen: p.keylen };
      }
    }
  } catch {
    /* fall through */
  }
  return { ...DEFAULT_SCRYPT_PARAMS };
}
