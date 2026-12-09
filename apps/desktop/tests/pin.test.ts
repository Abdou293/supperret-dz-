import { describe, expect, it } from 'vitest';
import { AppError } from '@grocerypos/shared';
import {
  decodeParams,
  DEFAULT_SCRYPT_PARAMS,
  encodeParams,
  hashPin,
  validatePin,
  verifyPin,
} from '@main/security/pin.js';

/** Faster params so the test suite stays quick; production uses the defaults. */
const FAST = { N: 1_024, r: 8, p: 1, keylen: 32 } as const;

describe('validatePin', () => {
  it('accepts a reasonable PIN', () => {
    expect(validatePin('1397')).toBeNull();
    expect(validatePin('90210')).toBeNull();
  });

  it('rejects the weak shapes a shopkeeper would otherwise pick', () => {
    expect(validatePin('123')).toBe('pin.error.length');
    expect(validatePin('123456789')).toBe('pin.error.length');
    expect(validatePin('12a4')).toBe('pin.error.digits_only');
    expect(validatePin('0000')).toBe('pin.error.all_same');
    expect(validatePin('1111')).toBe('pin.error.all_same');
    expect(validatePin('1234')).toBe('pin.error.sequential');
    expect(validatePin('4321')).toBe('pin.error.sequential');
  });
});

describe('hashPin / verifyPin', () => {
  it('verifies the right PIN and rejects the wrong one', () => {
    const stored = hashPin('1397', FAST);
    expect(verifyPin('1397', stored)).toBe(true);
    expect(verifyPin('1398', stored)).toBe(false);
    expect(verifyPin('', stored)).toBe(false);
  });

  it('salts every hash, so two users with the same PIN differ on disk', () => {
    const a = hashPin('1397', FAST);
    const b = hashPin('1397', FAST);
    expect(a.salt.equals(b.salt)).toBe(false);
    expect(a.hash.equals(b.hash)).toBe(false);
    expect(verifyPin('1397', a)).toBe(true);
    expect(verifyPin('1397', b)).toBe(true);
  });

  it('never stores the PIN itself', () => {
    const stored = hashPin('1397', FAST);
    expect(stored.hash.includes(Buffer.from('1397'))).toBe(false);
  });

  it('refuses to hash a PIN that breaks policy', () => {
    expect(() => hashPin('0000', FAST)).toThrow(AppError);
    expect(() => hashPin('abcd', FAST)).toThrow(/pin.error.digits_only/);
  });

  it('returns false instead of throwing on corrupt stored material', () => {
    expect(
      verifyPin('1397', { hash: Buffer.alloc(4), salt: Buffer.alloc(0), algo: 'scrypt', params: FAST }),
    ).toBe(false);
  });

  it('uses production parameters by default', () => {
    expect(DEFAULT_SCRYPT_PARAMS.N).toBeGreaterThanOrEqual(16_384);
    const stored = hashPin('1397');
    expect(stored.params.N).toBe(DEFAULT_SCRYPT_PARAMS.N);
    expect(verifyPin('1397', stored)).toBe(true);
  });
});

describe('param encoding', () => {
  it('round-trips', () => {
    expect(decodeParams(encodeParams(FAST))).toEqual(FAST);
  });

  it('falls back to the defaults for a corrupt value', () => {
    expect(decodeParams('not json')).toEqual({ ...DEFAULT_SCRYPT_PARAMS });
    expect(decodeParams('{"N":1}')).toEqual({ ...DEFAULT_SCRYPT_PARAMS });
  });
});
