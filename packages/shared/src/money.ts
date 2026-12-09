/**
 * Money arithmetic for GroceryPOS.
 *
 * HARD RULE: money is ALWAYS an integer number of centimes (1 DZD = 100 centimes).
 * Floating point money is never stored, never transmitted and never summed.
 *
 * All helpers in this file take and return plain `number` values that are
 * guaranteed to be safe integers; they throw `MoneyError` instead of silently
 * producing a fractional or unsafe value.
 */

/** Number of centimes in one dinar. */
export const CENTIMES_PER_DZD = 100;

/** Upper bound we accept for a single money value (10 billion DZD). Guards against overflow. */
export const MONEY_MAX = 1_000_000_000_000;

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoneyError';
  }
}

/** Throws unless `value` is a safe integer inside the supported money range. */
export function assertMoney(value: number, label = 'money'): number {
  if (!Number.isInteger(value)) {
    throw new MoneyError(`${label} must be an integer number of centimes, got ${value}`);
  }
  if (value > MONEY_MAX || value < -MONEY_MAX) {
    throw new MoneyError(`${label} out of range: ${value}`);
  }
  return value;
}

/** Rounds a possibly fractional value half-away-from-zero to an integer. */
export function roundHalfAwayFromZero(value: number): number {
  if (!Number.isFinite(value)) throw new MoneyError(`cannot round non-finite value ${value}`);
  return value < 0 ? -Math.round(-value) : Math.round(value);
}

/**
 * Integer-exact `numerator * multiplier / divisor`, rounded half-away-from-zero.
 * Keeps full precision by splitting the quotient and the remainder, so results
 * never drift the way `Math.round(a * b / c)` can.
 */
export function mulDivRound(numerator: number, multiplier: number, divisor: number): number {
  if (!Number.isInteger(numerator) || !Number.isInteger(multiplier) || !Number.isInteger(divisor)) {
    throw new MoneyError('mulDivRound expects integers');
  }
  if (divisor === 0) throw new MoneyError('mulDivRound: divisor is zero');

  const negative = numerator * multiplier < 0 !== divisor < 0;
  const a = Math.abs(numerator);
  const b = Math.abs(multiplier);
  const d = Math.abs(divisor);

  const product = a * b;
  if (!Number.isSafeInteger(product)) {
    // Fall back to BigInt for the rare huge case so we never lose a centime.
    const bigProduct = BigInt(a) * BigInt(b);
    const bigD = BigInt(d);
    const whole = bigProduct / bigD;
    const rem = bigProduct % bigD;
    const bumped = rem * 2n >= bigD ? whole + 1n : whole;
    const out = Number(bumped);
    if (!Number.isSafeInteger(out)) throw new MoneyError('mulDivRound overflow');
    return negative ? -out : out;
  }

  const whole = Math.floor(product / d);
  const rem = product - whole * d;
  const result = rem * 2 >= d ? whole + 1 : whole;
  return negative ? -result : result;
}

/** Sums money values, validating each one. */
export function sumMoney(values: readonly number[]): number {
  let total = 0;
  for (const v of values) {
    total += assertMoney(v);
  }
  return assertMoney(total, 'money sum');
}

/**
 * Extended price of a sale line.
 * @param unitPriceCentimes price of ONE unit, in centimes
 * @param qtyThousandths quantity in thousandths of a unit (see quantity.ts)
 */
export function lineAmount(unitPriceCentimes: number, qtyThousandths: number): number {
  assertMoney(unitPriceCentimes, 'unit price');
  if (!Number.isInteger(qtyThousandths)) {
    throw new MoneyError(`quantity must be an integer in thousandths, got ${qtyThousandths}`);
  }
  return assertMoney(mulDivRound(unitPriceCentimes, qtyThousandths, 1000), 'line amount');
}

/** Basis points: 1 bp = 0.01 %, so 100 % = 10 000 bp. */
export const BP_PER_100_PERCENT = 10_000;

/** Converts a human percentage (e.g. 12.5) to integer basis points (1250). */
export function percentToBp(percent: number): number {
  if (!Number.isFinite(percent)) throw new MoneyError(`invalid percent ${percent}`);
  return roundHalfAwayFromZero(percent * 100);
}

/** Converts integer basis points back to a human percentage. */
export function bpToPercent(bp: number): number {
  if (!Number.isInteger(bp)) throw new MoneyError(`basis points must be an integer, got ${bp}`);
  return bp / 100;
}

/** The discount amount produced by applying `bp` basis points to `amount`. */
export function percentageOf(amount: number, bp: number): number {
  assertMoney(amount, 'amount');
  if (!Number.isInteger(bp)) throw new MoneyError(`basis points must be an integer, got ${bp}`);
  if (bp < 0) throw new MoneyError('percentage cannot be negative');
  return mulDivRound(amount, bp, BP_PER_100_PERCENT);
}

/**
 * Splits a document-level discount across lines so the parts always add up
 * exactly to `totalDiscount` (largest-remainder method, no lost centime).
 * @returns one discount amount per line, in the same order
 */
export function allocateProportionally(totalDiscount: number, lineAmounts: readonly number[]): number[] {
  assertMoney(totalDiscount, 'total discount');
  const base = sumMoney(lineAmounts);
  const out = new Array<number>(lineAmounts.length).fill(0);
  if (lineAmounts.length === 0 || totalDiscount === 0) return out;
  if (base === 0) {
    // Nothing to weight by: put everything on the first line.
    out[0] = totalDiscount;
    return out;
  }

  const remainders: { index: number; rem: number }[] = [];
  let assigned = 0;
  for (let i = 0; i < lineAmounts.length; i += 1) {
    const amount = lineAmounts[i] ?? 0;
    const exactNum = totalDiscount * amount;
    const whole = Math.trunc(exactNum / base);
    out[i] = whole;
    assigned += whole;
    remainders.push({ index: i, rem: Math.abs(exactNum - whole * base) });
  }

  let leftover = totalDiscount - assigned;
  const step = leftover < 0 ? -1 : 1;
  remainders.sort((a, b) => b.rem - a.rem || a.index - b.index);
  let cursor = 0;
  while (leftover !== 0 && remainders.length > 0) {
    const target = remainders[cursor % remainders.length];
    if (target) {
      out[target.index] = (out[target.index] ?? 0) + step;
      leftover -= step;
    }
    cursor += 1;
  }
  return out;
}

/**
 * Rounds a cash total to the nearest physical coin step (Algerian shops often
 * round to 5 DA). `stepCentimes = 0` disables rounding.
 * @returns `{ rounded, adjustment }` where `adjustment = rounded - amount`
 */
export function roundCash(amount: number, stepCentimes: number): { rounded: number; adjustment: number } {
  assertMoney(amount, 'amount');
  if (!Number.isInteger(stepCentimes) || stepCentimes < 0) {
    throw new MoneyError(`invalid cash rounding step ${stepCentimes}`);
  }
  if (stepCentimes <= 1) return { rounded: amount, adjustment: 0 };
  const rounded = mulDivRound(amount, 1, stepCentimes) * stepCentimes;
  return { rounded, adjustment: rounded - amount };
}

/** Profit of a line: (sale amount - cost amount). Both in centimes. */
export function profit(saleAmount: number, costAmount: number): number {
  return assertMoney(assertMoney(saleAmount, 'sale') - assertMoney(costAmount, 'cost'), 'profit');
}

/**
 * Weighted average cost after receiving stock.
 * All quantities in thousandths, all money in centimes.
 */
export function newAverageCost(
  oldQtyThousandths: number,
  oldAvgCost: number,
  inQtyThousandths: number,
  inUnitCost: number,
): number {
  assertMoney(oldAvgCost, 'old average cost');
  assertMoney(inUnitCost, 'incoming unit cost');
  const oldQty = Math.max(0, oldQtyThousandths);
  const inQty = Math.max(0, inQtyThousandths);
  const totalQty = oldQty + inQty;
  if (totalQty === 0) return inUnitCost;
  if (oldQty === 0) return inUnitCost;
  if (inQty === 0) return oldAvgCost;
  const oldValue = mulDivRound(oldAvgCost, oldQty, 1000);
  const inValue = mulDivRound(inUnitCost, inQty, 1000);
  return mulDivRound(oldValue + inValue, 1000, totalQty);
}

const ARABIC_INDIC_ZERO = 0x0660;
const EXTENDED_ARABIC_INDIC_ZERO = 0x06f0;

/** Digit style used when showing numbers to the user. */
export type DigitStyle = 'western' | 'arabic';

/** Converts the ASCII digits in `text` to Arabic-Indic digits. */
export function toArabicDigits(text: string): string {
  return text.replace(/[0-9]/g, (d) =>
    String.fromCharCode(ARABIC_INDIC_ZERO + (d.charCodeAt(0) - 0x30)),
  );
}

/** Converts Arabic-Indic and Extended Arabic-Indic digits in `text` to ASCII. */
export function toWesternDigits(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= ARABIC_INDIC_ZERO && code <= ARABIC_INDIC_ZERO + 9) {
      out += String.fromCharCode(0x30 + (code - ARABIC_INDIC_ZERO));
    } else if (code >= EXTENDED_ARABIC_INDIC_ZERO && code <= EXTENDED_ARABIC_INDIC_ZERO + 9) {
      out += String.fromCharCode(0x30 + (code - EXTENDED_ARABIC_INDIC_ZERO));
    } else {
      out += ch;
    }
  }
  return out;
}

export interface FormatMoneyOptions {
  /** Append the currency label. Default true. */
  showCurrency?: boolean;
  /** Currency label. Default 'DA'. */
  currency?: string;
  /** Digit style. Default 'western'. */
  digits?: DigitStyle;
  /** Thousands separator. Default a narrow no-break space. */
  groupSeparator?: string;
  /** Decimal separator. Default ','. */
  decimalSeparator?: string;
  /** Hide ",00" when the amount is a whole dinar. Default false. */
  hideZeroDecimals?: boolean;
}

/** Renders centimes as text for the UI or a receipt. Never used for arithmetic. */
export function formatMoney(centimes: number, options: FormatMoneyOptions = {}): string {
  assertMoney(centimes, 'money');
  const {
    showCurrency = true,
    currency = 'DA',
    digits = 'western',
    groupSeparator = ' ',
    decimalSeparator = ',',
    hideZeroDecimals = false,
  } = options;

  const negative = centimes < 0;
  const abs = Math.abs(centimes);
  const dinars = Math.floor(abs / CENTIMES_PER_DZD);
  const cents = abs - dinars * CENTIMES_PER_DZD;

  let intPart = String(dinars);
  if (groupSeparator) {
    intPart = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, groupSeparator);
  }

  let body = intPart;
  if (!(hideZeroDecimals && cents === 0)) {
    body += decimalSeparator + String(cents).padStart(2, '0');
  }
  if (negative) body = `-${body}`;
  if (digits === 'arabic') body = toArabicDigits(body);
  return showCurrency ? `${body} ${currency}` : body;
}

/**
 * Parses money typed by a cashier into centimes.
 *
 * Accepted: `1250`, `1250.5`, `1250,50`, Arabic-Indic digits, surrounding
 * spaces, a leading `-`. Thousands separators are NOT accepted (ambiguous on a
 * till keypad); `.` and `,` both mean "decimal point".
 *
 * @returns centimes, or `null` when the text is not a valid amount
 */
export function parseMoney(input: string): number | null {
  if (typeof input !== 'string') return null;
  const cleaned = toWesternDigits(input)
    .replace(/[\s   ]/g, '')
    .replace(/[٫٬]/g, ',')
    .trim();
  if (cleaned === '' || cleaned === '-') return null;

  const match = /^(-)?(\d*)(?:[.,](\d{0,2}))?$/.exec(cleaned);
  if (!match) return null;
  const [, sign, whole = '', frac] = match;
  if (whole === '' && (frac === undefined || frac === '')) return null;

  const dinars = whole === '' ? 0 : Number(whole);
  const cents = frac === undefined || frac === '' ? 0 : Number(frac.padEnd(2, '0'));
  if (!Number.isFinite(dinars) || !Number.isFinite(cents)) return null;

  const value = dinars * CENTIMES_PER_DZD + cents;
  if (value > MONEY_MAX) return null;
  return sign === '-' ? -value : value;
}
