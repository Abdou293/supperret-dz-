import {
  isFractionalUnit,
  makeEan13,
  toWesternDigits,
  type Language,
  type UnitCode,
} from '@grocerypos/shared';

/**
 * Small helpers the product and stock screens share.
 *
 * Everything here is about the TEXT a person types or reads; the main process
 * re-validates every value, so these only decide what to show and what to send.
 */

/** The name to show in the current language, falling back to the other one. */
export function displayName(p: { nameAr: string; nameFr: string | null }, language: Language): string {
  if (language === 'fr') return p.nameFr !== null && p.nameFr !== '' ? p.nameFr : p.nameAr;
  return p.nameAr !== '' ? p.nameAr : (p.nameFr ?? '');
}

/** A second line of text when both names exist (so the shopkeeper can check the other language). */
export function otherName(p: { nameAr: string; nameFr: string | null }, language: Language): string | null {
  const other = language === 'fr' ? p.nameAr : p.nameFr;
  return other !== null && other !== '' && other !== displayName(p, language) ? other : null;
}

/** Centimes -> what goes in an input box: `14000` -> `140`, `9550` -> `95,50`. */
export function centimesToInput(centimes: number | null | undefined): string {
  if (centimes === null || centimes === undefined) return '';
  const negative = centimes < 0;
  const abs = Math.abs(centimes);
  const whole = Math.floor(abs / 100);
  const cents = abs % 100;
  const text = cents === 0 ? String(whole) : `${whole},${String(cents).padStart(2, '0')}`;
  return negative ? `-${text}` : text;
}

/** Thousandths -> input text with the decimals that matter: `1500` -> `1,5`. */
export function qtyToInput(thousandths: number | null | undefined): string {
  if (thousandths === null || thousandths === undefined) return '';
  const negative = thousandths < 0;
  const abs = Math.abs(thousandths);
  const whole = Math.floor(abs / 1000);
  const frac = String(abs % 1000).padStart(3, '0').replace(/0+$/, '');
  const text = frac === '' ? String(whole) : `${whole},${frac}`;
  return negative ? `-${text}` : text;
}

/**
 * Stock movements store a stable reason: `count_correction`, or `lost: fell off the shelf`
 * (code, then the person's note). Splits it so the code can be translated and the note kept.
 */
export function splitReason(reason: string | null): { code: string | null; note: string | null } {
  if (reason === null || reason.trim() === '') return { code: null, note: null };
  const i = reason.indexOf(': ');
  if (i < 0) return { code: reason.trim(), note: null };
  return { code: reason.slice(0, i).trim(), note: reason.slice(i + 2).trim() };
}

/** 'YYYY-MM-DD' -> 'DD/MM/YYYY' (what a shopkeeper types and reads). */
export function isoToInput(iso: string | null | undefined): string {
  if (iso === null || iso === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

/**
 * Reads a date typed as DD/MM/YYYY (or YYYY-MM-DD, DD/MM/YY) into ISO.
 * Many packages only print month and year: MM/YYYY means the last day of that month.
 * `''` means "no date" and returns `null`; garbage returns `undefined`.
 */
export function inputToIso(text: string): string | null | undefined {
  const cleaned = toWesternDigits(text).trim().replace(/[.\-\s]/g, '/');
  if (cleaned === '') return null;
  let y: number, m: number, d: number;
  const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(cleaned);
  const ymd = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(cleaned);
  const dmyShort = /^(\d{1,2})\/(\d{1,2})\/(\d{2})$/.exec(cleaned);
  const my = /^(\d{1,2})\/(\d{4})$/.exec(cleaned);
  if (my !== null) {
    m = Number(my[1]);
    y = Number(my[2]);
    if (m < 1 || m > 12) return undefined;
    d = new Date(Date.UTC(y, m, 0)).getUTCDate();
  } else if (dmyShort !== null) {
    d = Number(dmyShort[1]);
    m = Number(dmyShort[2]);
    y = 2000 + Number(dmyShort[3]);
  } else if (dmy !== null) {
    d = Number(dmy[1]);
    m = Number(dmy[2]);
    y = Number(dmy[3]);
  } else if (ymd !== null) {
    y = Number(ymd[1]);
    m = Number(ymd[2]);
    d = Number(ymd[3]);
  } else {
    return undefined;
  }
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return undefined;
  if (y < 2000 || y > 2100) return undefined;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Whole numbers only for units sold by the piece; decimals for weights and volumes. */
export function qtyInputMode(unit: UnitCode): 'numeric' | 'decimal' {
  return isFractionalUnit(unit) ? 'decimal' : 'numeric';
}

/**
 * An internal EAN-13 for products that have no barcode of their own, to print a label from.
 * Prefix 990 is outside the GS1 company ranges and away from the `2…` weighed-goods prefix.
 */
export function generateInternalBarcode(existing: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const body = String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0');
    const code = makeEan13(`990${body}`);
    if (!existing.has(code)) return code;
  }
  return makeEan13(`990${String(Date.now()).slice(-9)}`);
}

/** Text to bytes for `files:saveAs` (saving always goes through the main process). */
export function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}
