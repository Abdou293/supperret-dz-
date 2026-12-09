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
