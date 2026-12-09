/**
 * Quantity arithmetic for GroceryPOS.
 *
 * HARD RULE: quantities are ALWAYS integers in THOUSANDTHS of the product's
 * selling unit. 1 piece = 1000, 0.250 kg = 250, 1.5 L = 1500.
 * This supports weighed items (grams) exactly, without floats.
 */

/** Thousandths per whole unit. */
export const QTY_SCALE = 1000;

/** Guard rail: 1 000 000 units. */
export const QTY_MAX = 1_000_000 * QTY_SCALE;

export class QuantityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuantityError';
  }
}

/** Throws unless `value` is a safe integer quantity in thousandths. */
export function assertQty(value: number, label = 'quantity'): number {
  if (!Number.isInteger(value)) {
    throw new QuantityError(`${label} must be an integer in thousandths, got ${value}`);
  }
  if (value > QTY_MAX || value < -QTY_MAX) {
    throw new QuantityError(`${label} out of range: ${value}`);
  }
  return value;
}

/** Sums quantities, validating each one. */
export function sumQty(values: readonly number[]): number {
  let total = 0;
  for (const v of values) total += assertQty(v);
  return assertQty(total, 'quantity sum');
}

/** Whole units -> thousandths. `qtyFromUnits(2)` is 2000. */
export function qtyFromUnits(units: number): number {
  if (!Number.isFinite(units)) throw new QuantityError(`invalid unit count ${units}`);
  return assertQty(Math.round(units * QTY_SCALE));
}

/** Thousandths -> units as a float. Display only, never for storage. */
export function qtyToUnits(qtyThousandths: number): number {
  assertQty(qtyThousandths);
  return qtyThousandths / QTY_SCALE;
}

/** Grams -> thousandths of a kilogram. `qtyFromGrams(250)` is 250. */
export function qtyFromGrams(grams: number): number {
  if (!Number.isFinite(grams)) throw new QuantityError(`invalid gram count ${grams}`);
  return assertQty(Math.round(grams));
}

/** The selling units a product can use. */
export const UNIT_CODES = ['piece', 'kg', 'g', 'liter', 'ml', 'pack', 'carton'] as const;
export type UnitCode = (typeof UNIT_CODES)[number];

/** Units sold in fractions (scale allowed on the keypad). */
export const FRACTIONAL_UNITS: ReadonlySet<UnitCode> = new Set<UnitCode>(['kg', 'g', 'liter', 'ml']);

/** True when a unit may be sold in fractions (0.350 kg). */
export function isFractionalUnit(unit: UnitCode): boolean {
  return FRACTIONAL_UNITS.has(unit);
}

/** Decimal places we show for each unit. */
export function unitDecimals(unit: UnitCode): number {
  return isFractionalUnit(unit) ? 3 : 0;
}

/**
 * Renders a quantity for the UI. Trailing zeros are trimmed
 * (1500 with unit 'kg' -> "1,5"), whole units show no decimals.
 */
export function formatQty(
  qtyThousandths: number,
  options: { unit?: UnitCode; decimalSeparator?: string; maxDecimals?: number } = {},
): string {
  assertQty(qtyThousandths);
  const { unit = 'piece', decimalSeparator = ',' } = options;
  const maxDecimals = options.maxDecimals ?? unitDecimals(unit);

  const negative = qtyThousandths < 0;
  const abs = Math.abs(qtyThousandths);
  const whole = Math.floor(abs / QTY_SCALE);
  const frac = abs - whole * QTY_SCALE;

  let text = String(whole);
  if (maxDecimals > 0 && frac !== 0) {
    const fracText = String(frac).padStart(3, '0').slice(0, maxDecimals).replace(/0+$/, '');
    if (fracText !== '') text += decimalSeparator + fracText;
  }
  return negative ? `-${text}` : text;
}

/**
 * Parses a quantity typed by a cashier into thousandths.
 * `.` and `,` both mean "decimal point"; at most 3 decimals.
 * @returns thousandths, or `null` when the text is not a valid quantity
 */
export function parseQty(input: string): number | null {
  if (typeof input !== 'string') return null;
  let cleaned = '';
  for (const ch of input) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x0660 && code <= 0x0669) cleaned += String.fromCharCode(0x30 + (code - 0x0660));
    else if (code >= 0x06f0 && code <= 0x06f9) cleaned += String.fromCharCode(0x30 + (code - 0x06f0));
    else cleaned += ch;
  }
  cleaned = cleaned.replace(/[\s  ]/g, '').replace(/[٫٬]/g, ',').trim();
  if (cleaned === '' || cleaned === '-') return null;

  const match = /^(-)?(\d*)(?:[.,](\d{0,3}))?$/.exec(cleaned);
  if (!match) return null;
  const [, sign, whole = '', frac] = match;
  if (whole === '' && (frac === undefined || frac === '')) return null;

  const units = whole === '' ? 0 : Number(whole);
  const thousandths = frac === undefined || frac === '' ? 0 : Number(frac.padEnd(3, '0'));
  if (!Number.isFinite(units) || !Number.isFinite(thousandths)) return null;

  const value = units * QTY_SCALE + thousandths;
  if (value > QTY_MAX) return null;
  return sign === '-' ? -value : value;
}

/**
 * Converts a pack/carton quantity into base selling units.
 * @param packQtyThousandths packs, in thousandths
 * @param unitsPerPack whole base units inside one pack (>= 1)
 */
export function packToBaseUnits(packQtyThousandths: number, unitsPerPack: number): number {
  assertQty(packQtyThousandths, 'pack quantity');
  if (!Number.isInteger(unitsPerPack) || unitsPerPack < 1) {
    throw new QuantityError(`units per pack must be a positive integer, got ${unitsPerPack}`);
  }
  return assertQty(packQtyThousandths * unitsPerPack, 'base quantity');
}
