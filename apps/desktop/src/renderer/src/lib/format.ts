import {
  formatMoney as formatMoneyBase,
  formatQty as formatQtyBase,
  toArabicDigits,
  type DigitStyle,
  type UnitCode,
} from '@grocerypos/shared';

/**
 * Display formatting bound to the shop's settings.
 *
 * Every number the cashier sees goes through here, so the digit style
 * (Western or Arabic-Indic) and the currency label are decided in one place.
 */

export interface FormatContext {
  digits: DigitStyle;
  currencyLabel: string;
}

export function formatMoney(
  centimes: number,
  ctx: FormatContext,
  options: { showCurrency?: boolean; hideZeroDecimals?: boolean } = {},
): string {
  return formatMoneyBase(centimes, {
    digits: ctx.digits,
    currency: ctx.currencyLabel,
    showCurrency: options.showCurrency ?? true,
    hideZeroDecimals: options.hideZeroDecimals ?? false,
    groupSeparator: ' ',
    decimalSeparator: ',',
  });
}

export function formatQty(qtyThousandths: number, unit: UnitCode, ctx: FormatContext): string {
  const text = formatQtyBase(qtyThousandths, { unit });
  return ctx.digits === 'arabic' ? toArabicDigits(text) : text;
}

export function formatInteger(value: number, ctx: FormatContext): string {
  const text = String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return ctx.digits === 'arabic' ? toArabicDigits(text) : text;
}

/** `2026-03-14T09:15:00Z` -> `14/03/2026 10:15` in the machine's timezone. */
export function formatDateTime(iso: string | null, ctx: FormatContext): string {
  if (iso === null || iso === '') return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number): string => String(n).padStart(2, '0');
  const text = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return ctx.digits === 'arabic' ? toArabicDigits(text) : text;
}

export function formatDate(iso: string | null, ctx: FormatContext): string {
  if (iso === null || iso === '') return '—';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number): string => String(n).padStart(2, '0');
  const text = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
  return ctx.digits === 'arabic' ? toArabicDigits(text) : text;
}
