/**
 * Barcode helpers (EAN-13 / EAN-8 / UPC-A check digits and input hygiene).
 *
 * Check digits are used to WARN, never to reject: plenty of local products
 * carry internal or photocopied codes that fail the checksum but scan fine,
 * and refusing them would stop a shop from selling its own stock.
 */

/** Characters a stored barcode may contain (Code128 / EAN / internal codes). */
const BARCODE_PATTERN = /^[A-Za-z0-9._-]{1,48}$/;

/** Cleans scanner/CSV noise: trims, removes inner spaces, upper-cases letters. */
export function cleanBarcode(input: string): string {
  return input.replace(/[\s​-‏]+/g, '').toUpperCase();
}

/** True when `barcode` is storable (after `cleanBarcode`). */
export function isStorableBarcode(barcode: string): boolean {
  return BARCODE_PATTERN.test(barcode);
}

/**
 * The GS1 check digit for a digit string WITHOUT its last digit
 * (works for EAN-13, EAN-8, UPC-A and GTIN-14 alike).
 */
export function gs1CheckDigit(body: string): number {
  if (!/^\d+$/.test(body)) throw new RangeError('barcode body must be digits only');
  let sum = 0;
  // Weights alternate 3,1,3,1… starting from the digit next to the check digit.
  for (let i = 0; i < body.length; i++) {
    const digit = body.charCodeAt(body.length - 1 - i) - 48;
    sum += i % 2 === 0 ? digit * 3 : digit;
  }
  return (10 - (sum % 10)) % 10;
}

/** True for a well-formed EAN-13 / EAN-8 / UPC-A / GTIN-14 with a correct check digit. */
export function hasValidGs1Checksum(barcode: string): boolean {
  if (!/^\d+$/.test(barcode)) return false;
  if (![8, 12, 13, 14].includes(barcode.length)) return false;
  return gs1CheckDigit(barcode.slice(0, -1)) === barcode.charCodeAt(barcode.length - 1) - 48;
}

/** Builds a valid EAN-13 from its first 12 digits. */
export function makeEan13(first12: string): string {
  if (!/^\d{12}$/.test(first12)) throw new RangeError('EAN-13 needs exactly 12 leading digits');
  return `${first12}${gs1CheckDigit(first12)}`;
}

/**
 * Recovers a barcode that Excel mangled.
 *
 * Excel turns 13-digit codes into `6.13E+12` when a column is "General", and
 * silently drops leading zeros. A mangled code cannot be reconstructed, so it
 * is reported rather than guessed.
 */
export function looksLikeExcelDamage(raw: string): boolean {
  return /^\d(\.\d+)?e[+-]?\d+$/i.test(raw.trim());
}

/**
 * A label printed by a shop scale: EAN-13 in the GS1 "variable measure" layout
 *
 *     2 PPPPP C VVVVV K
 *     │ │     │ │     └ EAN check digit
 *     │ │     │ └────── value: weight in grams (or price in dinars), 5 digits
 *     │ │     └──────── price check digit (not verified here)
 *     │ └────────────── item code (PLU) — the shopkeeper registers it as a barcode of the product
 *     └──────────────── prefix, '2' by default (setting `weighedBarcodePrefix`)
 *
 * A longer prefix (e.g. '20') leaves a shorter PLU. Anything that is not a
 * well-formed EAN-13 with a correct check digit returns `null`, so an ordinary
 * product whose barcode happens to start with the prefix is never misread.
 */
export interface EmbeddedBarcode {
  /** The item code as printed (leading zeros kept). */
  plu: string;
  /** The item code without leading zeros, as shopkeepers usually type it. */
  pluTrimmed: string;
  /** 5-digit value: grams for weighed goods, dinars for price labels. */
  value: number;
}

export function parseEmbeddedBarcode(code: string, prefix: string): EmbeddedBarcode | null {
  if (!/^\d{13}$/.test(code)) return null;
  if (!/^\d{1,3}$/.test(prefix) || !code.startsWith(prefix)) return null;
  if (!hasValidGs1Checksum(code)) return null;
  const plu = code.slice(prefix.length, 6);
  if (plu === '') return null;
  const value = Number(code.slice(7, 12));
  const trimmed = plu.replace(/^0+/, '');
  return { plu, pluTrimmed: trimmed === '' ? '0' : trimmed, value };
}

/** Builds a scale label (for tests, the demo catalogue and the scanner simulator). */
export function makeEmbeddedBarcode(prefix: string, plu: string, value: number): string {
  const pluWidth = 6 - prefix.length;
  if (!/^\d+$/.test(plu) || plu.length > pluWidth) throw new RangeError(`PLU must be up to ${pluWidth} digits`);
  if (!Number.isInteger(value) || value < 0 || value > 99_999) throw new RangeError('value must be 0..99999');
  const body12 = `${prefix}${plu.padStart(pluWidth, '0')}0${String(value).padStart(5, '0')}`;
  return makeEan13(body12);
}
