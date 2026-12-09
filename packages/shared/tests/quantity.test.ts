import { describe, expect, it } from 'vitest';
import {
  assertQty,
  formatQty,
  isFractionalUnit,
  packToBaseUnits,
  parseQty,
  qtyFromGrams,
  qtyFromUnits,
  qtyToUnits,
  QuantityError,
  sumQty,
  unitDecimals,
} from '../src/quantity.js';

describe('assertQty', () => {
  it('accepts integers and rejects fractions', () => {
    expect(assertQty(1_500)).toBe(1_500);
    expect(() => assertQty(1.5)).toThrow(QuantityError);
    expect(() => assertQty(2e12)).toThrow(QuantityError);
  });
});

describe('conversions', () => {
  it('converts units and grams', () => {
    expect(qtyFromUnits(2)).toBe(2_000);
    expect(qtyFromUnits(0.25)).toBe(250);
    expect(qtyToUnits(1_500)).toBe(1.5);
    expect(qtyFromGrams(250)).toBe(250);
  });

  it('sums quantities', () => {
    expect(sumQty([250, 250, 500])).toBe(1_000);
  });
});

describe('unit metadata', () => {
  it('knows which units can be fractional', () => {
    expect(isFractionalUnit('kg')).toBe(true);
    expect(isFractionalUnit('piece')).toBe(false);
    expect(unitDecimals('kg')).toBe(3);
    expect(unitDecimals('piece')).toBe(0);
  });
});

describe('formatQty', () => {
  it('trims trailing zeros for weighed goods', () => {
    expect(formatQty(1_500, { unit: 'kg' })).toBe('1,5');
    expect(formatQty(350, { unit: 'kg' })).toBe('0,35');
    expect(formatQty(1_237, { unit: 'kg' })).toBe('1,237');
    expect(formatQty(2_000, { unit: 'kg' })).toBe('2');
  });

  it('shows no decimals for pieces', () => {
    expect(formatQty(3_000, { unit: 'piece' })).toBe('3');
    expect(formatQty(3_500, { unit: 'piece' })).toBe('3');
  });

  it('keeps the sign', () => {
    expect(formatQty(-1_500, { unit: 'kg' })).toBe('-1,5');
  });
});

describe('parseQty', () => {
  it('accepts what a cashier types on a scale', () => {
    expect(parseQty('1')).toBe(1_000);
    expect(parseQty('1,5')).toBe(1_500);
    expect(parseQty('0.350')).toBe(350);
    expect(parseQty(',25')).toBe(250);
    expect(parseQty('١,٥')).toBe(1_500);
  });

  it('rejects more than three decimals and nonsense', () => {
    expect(parseQty('1,2345')).toBeNull();
    expect(parseQty('x')).toBeNull();
    expect(parseQty('')).toBeNull();
  });
});

describe('packToBaseUnits', () => {
  it('expands cartons into pieces', () => {
    expect(packToBaseUnits(2_000, 12)).toBe(24_000);
  });

  it('rejects a bad pack size', () => {
    expect(() => packToBaseUnits(1_000, 0)).toThrow(QuantityError);
    expect(() => packToBaseUnits(1_000, 1.5)).toThrow(QuantityError);
  });
});
