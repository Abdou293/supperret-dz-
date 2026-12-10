import { describe, expect, it } from 'vitest';
import { extractInclusiveTax, priceCart, proportionalAmount, settlePayments } from '../src/sale-math.js';

const line = (unitPriceCentimes: number, qtyThousandths: number, extra: Partial<Parameters<typeof priceCart>[0][number]> = {}) => ({
  unitPriceCentimes,
  qtyThousandths,
  taxBp: 0,
  ...extra,
});

describe('priceCart', () => {
  it('prices whole and fractional quantities exactly', () => {
    const cart = priceCart([line(14_000, 2_000), line(9_550, 1_500)]); // 2 × 140,00 and 1,5 kg × 95,50
    expect(cart.lines.map((l) => l.grossCentimes)).toEqual([28_000, 14_325]);
    expect(cart.subtotalCentimes).toBe(42_325);
    expect(cart.totalCentimes).toBe(42_325);
  });

  it('rounds a line half away from zero, never drifting', () => {
    // 0,333 kg × 10,01 DA = 3,33333 DA → 3,33
    expect(priceCart([line(1_001, 333)]).totalCentimes).toBe(333);
    // 0,5 × 0,03 DA = 1,5 centimes → 2
    expect(priceCart([line(3, 500)]).totalCentimes).toBe(2);
  });

  it('applies a percentage line discount', () => {
    const cart = priceCart([line(10_000, 1_000, { discountBp: 1_000 })]); // 10 %
    expect(cart.lines[0]).toMatchObject({ grossCentimes: 10_000, discountCentimes: 1_000, totalCentimes: 9_000 });
    expect(cart.lineDiscountCentimes).toBe(1_000);
  });

  it('applies a fixed line discount and refuses one bigger than the line', () => {
    expect(priceCart([line(10_000, 1_000, { discountCentimes: 2_500 })]).totalCentimes).toBe(7_500);
    expect(() => priceCart([line(10_000, 1_000, { discountCentimes: 10_001 })])).toThrow();
  });

  it('refuses a percentage AND an amount on the same line', () => {
    expect(() => priceCart([line(10_000, 1_000, { discountBp: 500, discountCentimes: 100 })])).toThrow();
  });

  it('refuses nonsense quantities and percentages', () => {
    expect(() => priceCart([line(100, 0)])).toThrow();
    expect(() => priceCart([line(100, -1_000)])).toThrow();
    expect(() => priceCart([line(100, 1_000, { discountBp: 10_001 })])).toThrow();
    expect(() => priceCart([line(100, 1_000, { discountBp: -1 })])).toThrow();
  });

  it('spreads a document discount so the parts add up to the whole, to the centime', () => {
    const cart = priceCart([line(3_333, 1_000), line(3_333, 1_000), line(3_334, 1_000)], { centimes: 1_000 });
    expect(cart.docDiscountCentimes).toBe(1_000);
    expect(cart.lines.reduce((a, l) => a + l.docDiscountCentimes, 0)).toBe(1_000);
    expect(cart.totalCentimes).toBe(10_000 - 1_000);
    expect(cart.lines.reduce((a, l) => a + l.totalCentimes, 0)).toBe(cart.totalCentimes);
  });

  it('applies the document percentage AFTER line discounts', () => {
    const cart = priceCart([line(10_000, 1_000, { discountBp: 1_000 })], { bp: 1_000 }); // 10 % then 10 % of 90,00
    expect(cart.lineDiscountCentimes).toBe(1_000);
    expect(cart.docDiscountCentimes).toBe(900);
    expect(cart.totalCentimes).toBe(8_100);
  });

  it('refuses a document discount bigger than the total', () => {
    expect(() => priceCart([line(1_000, 1_000)], { centimes: 1_001 })).toThrow();
  });

  it('a 100 % discount makes the line free', () => {
    const cart = priceCart([line(1_000, 1_000)], { bp: 10_000 });
    expect(cart.totalCentimes).toBe(0);
  });

  it('an empty cart is zero', () => {
    expect(priceCart([])).toMatchObject({ subtotalCentimes: 0, totalCentimes: 0, taxCentimes: 0 });
  });

  it('extracts tax that is INCLUDED in the price', () => {
    // 119,00 DA at 19 % TVA = 100,00 + 19,00
    expect(extractInclusiveTax(11_900, 1_900)).toBe(1_900);
    // 9 % on 109,00
    expect(extractInclusiveTax(10_900, 900)).toBe(900);
    expect(extractInclusiveTax(10_000, 0)).toBe(0);
    const cart = priceCart([line(11_900, 1_000, { taxBp: 1_900 }), line(10_900, 1_000, { taxBp: 900 })]);
    expect(cart.taxCentimes).toBe(2_800);
    expect(cart.totalCentimes).toBe(22_800); // tax never adds to the total
  });

  it('computes tax on the discounted amount', () => {
    const cart = priceCart([line(11_900, 1_000, { taxBp: 1_900, discountBp: 5_000 })]); // 50 % off: 59,50 incl. tax
    expect(cart.totalCentimes).toBe(5_950);
    expect(cart.taxCentimes).toBe(950);
  });

  it('is deterministic: the same cart always gives the same centimes', () => {
    const lines = [line(7_777, 3_141), line(1_234, 2_718, { discountBp: 333 }), line(99, 12_345)];
    const a = priceCart(lines, { bp: 250 });
    for (let i = 0; i < 20; i += 1) expect(priceCart(lines, { bp: 250 })).toEqual(a);
  });

  it('invariant: total = subtotal − discounts, for many random carts', () => {
    let seed = 12345;
    const rnd = (n: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
      return seed % n;
    };
    for (let round = 0; round < 300; round += 1) {
      const lines = Array.from({ length: 1 + rnd(8) }, () =>
        line(1 + rnd(500_000), 1 + rnd(20_000), { taxBp: [0, 900, 1_900][rnd(3)] ?? 0, discountBp: rnd(2) === 0 ? rnd(3_000) : 0 }),
      );
      const cart = priceCart(lines, rnd(3) === 0 ? { bp: rnd(2_000) } : {});
      expect(cart.totalCentimes).toBe(cart.subtotalCentimes - cart.lineDiscountCentimes - cart.docDiscountCentimes);
      expect(cart.lines.reduce((a, l) => a + l.totalCentimes, 0)).toBe(cart.totalCentimes);
      for (const l of cart.lines) expect(l.totalCentimes).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('proportionalAmount', () => {
  it('returns part of a line, and the whole amount when everything is returned', () => {
    expect(proportionalAmount(1_000, 1, 3)).toBe(333);
    expect(proportionalAmount(1_000, 3, 3)).toBe(1_000);
    expect(proportionalAmount(-1_000, 1, 3)).toBe(-333);
  });
});

describe('settlePayments', () => {
  it('cash with change', () => {
    const s = settlePayments(8_100, [{ method: 'cash', amountCentimes: 8_100, receivedCentimes: 10_000 }], 0);
    expect(s).toEqual({ dueCentimes: 8_100, roundingCentimes: 0, paidCentimes: 8_100, creditCentimes: 0, changeCentimes: 1_900 });
  });

  it('exact cash needs no received amount', () => {
    expect(settlePayments(500, [{ method: 'cash', amountCentimes: 500 }], 0).changeCentimes).toBe(0);
  });

  it('rounds an all-cash sale to the coin step', () => {
    // 12,30 DA → 12,50 with a 5 DA step? step is 5 DA = 500 centimes: 1230 → 1000
    const s = settlePayments(1_230, [{ method: 'cash', amountCentimes: 1_000 }], 500);
    expect(s.dueCentimes).toBe(1_000);
    expect(s.roundingCentimes).toBe(-230);
    expect(settlePayments(1_260, [{ method: 'cash', amountCentimes: 1_500 }], 500).roundingCentimes).toBe(240);
  });

  it('does not round when part of the sale is on card or credit', () => {
    expect(() => settlePayments(1_230, [{ method: 'cash', amountCentimes: 1_000 }, { method: 'card', amountCentimes: 230 }], 500)).not.toThrow();
    expect(settlePayments(1_230, [{ method: 'cash', amountCentimes: 1_000 }, { method: 'card', amountCentimes: 230 }], 500).roundingCentimes).toBe(0);
    expect(() => settlePayments(1_230, [{ method: 'card', amountCentimes: 1_000 }], 500)).toThrow();
  });

  it('splits cash + card + credit exactly', () => {
    const s = settlePayments(10_000, [
      { method: 'cash', amountCentimes: 3_000, receivedCentimes: 5_000 },
      { method: 'card', amountCentimes: 4_000 },
      { method: 'credit', amountCentimes: 3_000 },
    ], 0);
    expect(s).toMatchObject({ paidCentimes: 7_000, creditCentimes: 3_000, changeCentimes: 2_000 });
  });

  it('refuses under- and over-payment, empty payment lists and short cash', () => {
    expect(() => settlePayments(1_000, [{ method: 'cash', amountCentimes: 900 }], 0)).toThrow();
    expect(() => settlePayments(1_000, [{ method: 'card', amountCentimes: 1_100 }], 0)).toThrow();
    expect(() => settlePayments(1_000, [], 0)).toThrow();
    expect(() => settlePayments(1_000, [{ method: 'cash', amountCentimes: 1_000, receivedCentimes: 900 }], 0)).toThrow();
    expect(() => settlePayments(1_000, [{ method: 'cash', amountCentimes: -1 }], 0)).toThrow();
  });

  it('a free sale (total 0) is settled by a zero payment', () => {
    expect(settlePayments(0, [{ method: 'cash', amountCentimes: 0 }], 0).dueCentimes).toBe(0);
  });
});
