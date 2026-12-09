import { describe, expect, it } from 'vitest';
import {
  allocateProportionally,
  assertMoney,
  bpToPercent,
  formatMoney,
  lineAmount,
  mulDivRound,
  newAverageCost,
  parseMoney,
  percentToBp,
  percentageOf,
  profit,
  roundCash,
  roundHalfAwayFromZero,
  sumMoney,
  toArabicDigits,
  toWesternDigits,
  MoneyError,
} from '../src/money.js';

describe('assertMoney', () => {
  it('accepts integers', () => {
    expect(assertMoney(0)).toBe(0);
    expect(assertMoney(-15_000)).toBe(-15_000);
  });

  it('rejects fractions and out-of-range values', () => {
    expect(() => assertMoney(1.5)).toThrow(MoneyError);
    expect(() => assertMoney(Number.NaN)).toThrow(MoneyError);
    expect(() => assertMoney(1e15)).toThrow(MoneyError);
  });
});

describe('roundHalfAwayFromZero', () => {
  it('rounds .5 away from zero in both directions', () => {
    expect(roundHalfAwayFromZero(2.5)).toBe(3);
    expect(roundHalfAwayFromZero(-2.5)).toBe(-3);
    expect(roundHalfAwayFromZero(2.49)).toBe(2);
    expect(roundHalfAwayFromZero(-2.49)).toBe(-2);
  });
});

describe('mulDivRound', () => {
  it('is exact for ordinary values', () => {
    expect(mulDivRound(10_000, 1, 3)).toBe(3333);
    expect(mulDivRound(10_000, 2, 3)).toBe(6667);
    expect(mulDivRound(1, 1, 2)).toBe(1); // 0.5 rounds up
    expect(mulDivRound(-1, 1, 2)).toBe(-1);
  });

  it('stays exact beyond 2^53 by switching to BigInt', () => {
    // 9007199254740993 * 2 / 2 must come back unchanged
    expect(mulDivRound(9_007_199_254_740_991, 4, 4)).toBe(9_007_199_254_740_991);
  });

  it('rejects a zero divisor', () => {
    expect(() => mulDivRound(1, 1, 0)).toThrow(MoneyError);
  });
});

describe('lineAmount', () => {
  it('prices whole pieces', () => {
    // 3 pieces at 120,00 DA
    expect(lineAmount(12_000, 3_000)).toBe(36_000);
  });

  it('prices weighed goods exactly', () => {
    // 0,350 kg of tomatoes at 180,00 DA/kg = 63,00 DA
    expect(lineAmount(18_000, 350)).toBe(6_300);
    // 1,237 kg at 245,50 DA/kg = 303,68 DA (303,6835 rounds to 303,68)
    expect(lineAmount(24_550, 1_237)).toBe(30_368);
  });

  it('rounds the half centime up', () => {
    // 1,5 x 1 centime = 0,015 DA -> 2 centimes
    expect(lineAmount(1, 1_500)).toBe(2);
  });

  it('never loses precision on a big basket line', () => {
    expect(lineAmount(999_999, 999_999)).toBe(999_998_000);
  });

  it('rejects a fractional quantity', () => {
    expect(() => lineAmount(100, 1.5)).toThrow(MoneyError);
  });
});

describe('percentages', () => {
  it('converts percent to basis points and back', () => {
    expect(percentToBp(12.5)).toBe(1_250);
    expect(percentToBp(5)).toBe(500);
    expect(bpToPercent(1_250)).toBe(12.5);
  });

  it('computes a discount amount', () => {
    expect(percentageOf(10_000, 1_000)).toBe(1_000); // 10 % of 100,00 DA
    expect(percentageOf(333, 1_000)).toBe(33); // 33,3 centimes -> 33
    expect(percentageOf(335, 1_000)).toBe(34); // 33,5 centimes -> 34
  });

  it('refuses a negative percentage', () => {
    expect(() => percentageOf(100, -1)).toThrow(MoneyError);
  });
});

describe('allocateProportionally', () => {
  it('splits a total discount with no centime lost', () => {
    const lines = [10_000, 20_000, 30_001];
    const parts = allocateProportionally(1_000, lines);
    expect(sumMoney(parts)).toBe(1_000);
    expect(parts).toHaveLength(3);
  });

  it('handles an indivisible split', () => {
    const parts = allocateProportionally(10, [1, 1, 1]);
    expect(sumMoney(parts)).toBe(10);
    expect(parts.every((p) => p >= 3)).toBe(true);
  });

  it('handles a negative total (a refund) without losing a centime', () => {
    const parts = allocateProportionally(-1_000, [3_333, 3_333, 3_334]);
    expect(sumMoney(parts)).toBe(-1_000);
  });

  it('returns zeroes for no lines', () => {
    expect(allocateProportionally(500, [])).toEqual([]);
  });

  it('puts everything on the first line when all lines are zero', () => {
    expect(allocateProportionally(500, [0, 0])).toEqual([500, 0]);
  });
});

describe('roundCash', () => {
  it('rounds to the nearest 5 DA', () => {
    expect(roundCash(10_237, 500)).toEqual({ rounded: 10_000, adjustment: -237 });
    expect(roundCash(10_250, 500)).toEqual({ rounded: 10_500, adjustment: 250 });
  });

  it('is a no-op when disabled', () => {
    expect(roundCash(10_237, 0)).toEqual({ rounded: 10_237, adjustment: 0 });
    expect(roundCash(10_237, 1)).toEqual({ rounded: 10_237, adjustment: 0 });
  });

  it('rejects a negative step', () => {
    expect(() => roundCash(100, -5)).toThrow(MoneyError);
  });
});

describe('profit', () => {
  it('subtracts cost from sale', () => {
    expect(profit(25_000, 18_000)).toBe(7_000);
    expect(profit(18_000, 25_000)).toBe(-7_000);
  });
});

describe('newAverageCost', () => {
  it('keeps the incoming cost when there was no stock', () => {
    expect(newAverageCost(0, 0, 10_000, 7_500)).toBe(7_500);
  });

  it('keeps the old cost when nothing came in', () => {
    expect(newAverageCost(5_000, 7_500, 0, 9_000)).toBe(7_500);
  });

  it('weights by quantity', () => {
    // 10 units at 100,00 + 10 units at 200,00 -> 150,00
    expect(newAverageCost(10_000, 10_000, 10_000, 20_000)).toBe(15_000);
    // 30 units at 100,00 + 10 units at 200,00 -> 125,00
    expect(newAverageCost(30_000, 10_000, 10_000, 20_000)).toBe(12_500);
  });
});

describe('formatMoney', () => {
  it('formats with a comma decimal and grouped thousands', () => {
    expect(formatMoney(123_456, { groupSeparator: ' ' })).toBe('1 234,56 DA');
    expect(formatMoney(5, { groupSeparator: ' ' })).toBe('0,05 DA');
    expect(formatMoney(-123_456, { groupSeparator: ' ' })).toBe('-1 234,56 DA');
  });

  it('can hide the currency and zero decimals', () => {
    expect(formatMoney(150_000, { showCurrency: false, hideZeroDecimals: true, groupSeparator: '' })).toBe('1500');
  });

  it('can render Arabic-Indic digits', () => {
    expect(formatMoney(1_250, { digits: 'arabic', groupSeparator: '', currency: 'دج' })).toBe('١٢,٥٠ دج');
  });
});

describe('parseMoney', () => {
  it('accepts the shapes a cashier types', () => {
    expect(parseMoney('1250')).toBe(125_000);
    expect(parseMoney('1250,5')).toBe(125_050);
    expect(parseMoney('1250.50')).toBe(125_050);
    expect(parseMoney(' 12 ')).toBe(1_200);
    expect(parseMoney('0,05')).toBe(5);
    expect(parseMoney(',5')).toBe(50);
    expect(parseMoney('-20')).toBe(-2_000);
  });

  it('accepts Arabic-Indic digits', () => {
    expect(parseMoney('١٢٥٠')).toBe(125_000);
    expect(parseMoney('١٢٥٠٫٥٠')).toBe(125_050);
  });

  it('rejects nonsense', () => {
    expect(parseMoney('')).toBeNull();
    expect(parseMoney('abc')).toBeNull();
    expect(parseMoney('1.234')).toBeNull(); // 3 decimals is not money
    expect(parseMoney('1,2,3')).toBeNull();
    expect(parseMoney('-')).toBeNull();
  });
});

describe('digit conversion', () => {
  it('round-trips', () => {
    expect(toArabicDigits('2026')).toBe('٢٠٢٦');
    expect(toWesternDigits('٢٠٢٦')).toBe('2026');
    expect(toWesternDigits('۲۰۲۶')).toBe('2026'); // extended (Persian) forms too
  });
});
