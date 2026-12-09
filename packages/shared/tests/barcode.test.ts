import { describe, expect, it } from 'vitest';
import { cleanBarcode, gs1CheckDigit, hasValidGs1Checksum, isStorableBarcode, looksLikeExcelDamage, makeEan13 } from '../src/barcode.js';

describe('gs1 check digits', () => {
  it('computes the check digit of well-known codes', () => {
    expect(gs1CheckDigit('400638133393')).toBe(1); // 4006381333931
    expect(gs1CheckDigit('590123412345')).toBe(7); // 5901234123457
    expect(gs1CheckDigit('7351353')).toBe(7); // EAN-8 73513537
    expect(gs1CheckDigit('03600029145')).toBe(2); // UPC-A 036000291452
  });

  it('validates complete codes', () => {
    expect(hasValidGs1Checksum('4006381333931')).toBe(true);
    expect(hasValidGs1Checksum('4006381333932')).toBe(false);
    expect(hasValidGs1Checksum('73513537')).toBe(true);
    expect(hasValidGs1Checksum('036000291452')).toBe(true);
  });

  it('rejects wrong lengths and non-digits instead of throwing', () => {
    expect(hasValidGs1Checksum('12345')).toBe(false);
    expect(hasValidGs1Checksum('ABC123456789X')).toBe(false);
    expect(hasValidGs1Checksum('')).toBe(false);
  });

  it('builds an EAN-13 from 12 digits', () => {
    expect(makeEan13('400638133393')).toBe('4006381333931');
    expect(() => makeEan13('123')).toThrow(RangeError);
    expect(() => gs1CheckDigit('12a')).toThrow(RangeError);
  });
});

describe('barcode hygiene', () => {
  it('cleans spaces, zero-width characters and case', () => {
    expect(cleanBarcode(' 613 0001​234 ')).toBe('6130001234');
    expect(cleanBarcode('ab-12')).toBe('AB-12');
  });

  it('accepts typical codes and refuses junk', () => {
    expect(isStorableBarcode('6130001234567')).toBe(true);
    expect(isStorableBarcode('P-00123')).toBe(true);
    expect(isStorableBarcode('')).toBe(false);
    expect(isStorableBarcode('has space')).toBe(false);
    expect(isStorableBarcode('x'.repeat(49))).toBe(false);
    expect(isStorableBarcode("1';DROP")).toBe(false);
  });

  it('spots Excel scientific-notation damage', () => {
    expect(looksLikeExcelDamage('6.13E+12')).toBe(true);
    expect(looksLikeExcelDamage('6,13E+12')).toBe(false);
    expect(looksLikeExcelDamage('6130001234567')).toBe(false);
    expect(looksLikeExcelDamage('1e5')).toBe(true);
  });
});
