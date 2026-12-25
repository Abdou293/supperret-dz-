import type { SaleDetail } from './pos.js';
import { toArabicDigits, formatMoney, type DigitStyle } from './money.js';
import { formatQty, isFractionalUnit, type UnitCode } from './quantity.js';
import { barcodeSvg } from './barcode-svg.js';

/**
 * Receipts and shelf labels as HTML.
 *
 * Printing goes through the Windows printer driver (§4.4): the main process
 * renders this HTML in a hidden window and prints it at 58 or 80 mm. HTML keeps
 * Arabic shaping and right-to-left layout correct without a font table, and the
 * same string serves the on-screen preview.
 */

/**
 * Isolates a number from the Arabic text around it. Without this, right-to-left layout moves the
 * thousands group and the minus sign to the other side: 1 011,75 prints as "011,75 1".
 */
const ltr = (text: string): string => `\u2066${text}\u2069`;

export const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export interface ReceiptStore {
  name: string;
  addressLine: string | null;
  phone: string | null;
  taxId: string | null;
  receiptFooter: string | null;
  currencyLabel: string;
}

export interface ReceiptOptions {
  paperWidthMm: 58 | 80;
  language: 'ar' | 'fr';
  digits: DigitStyle;
  /** Marks the printout "COPY" (a reprint). */
  duplicate?: boolean;
  /** Receipt-wide labels, already translated. */
  labels: ReceiptLabels;
}

export interface ReceiptLabels {
  receipt: string;
  returnDoc: string;
  voidDoc: string;
  duplicate: string;
  cashier: string;
  customer: string;
  subtotal: string;
  discount: string;
  tax: string;
  rounding: string;
  total: string;
  cash: string;
  card: string;
  credit: string;
  change: string;
  taxId: string;
  thanks: string;
}

const BASE_CSS = (mm: number): string => `
@page { size: ${mm}mm auto; margin: 0 }
* { box-sizing: border-box }
body { margin: 0; padding: 2mm ${mm === 58 ? 2 : 3}mm; width: ${mm}mm; font: ${mm === 58 ? 10 : 12}px/1.35 Tahoma, "Segoe UI", Arial, sans-serif; color: #000; background: #fff }
.c { text-align: center } .b { font-weight: 700 } .big { font-size: 1.4em }
.row { display: flex; justify-content: space-between; gap: 6px } .row > span:last-child { white-space: nowrap }
hr { border: 0; border-top: 1px dashed #000; margin: 4px 0 }
.item { margin: 3px 0 } .item .sub { font-size: .9em }
.dup { border: 1px solid #000; padding: 1px 6px; display: inline-block; margin: 2px 0 }
`;

function num(text: string, digits: DigitStyle): string {
  return digits === 'arabic' ? toArabicDigits(text) : text;
}

function dateTime(iso: string, digits: DigitStyle): string {
  const d = new Date(iso);
  const p = (n: number): string => String(n).padStart(2, '0');
  return num(`${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`, digits);
}

export function buildReceiptHtml(sale: SaleDetail, store: ReceiptStore, opts: ReceiptOptions): string {
  const { labels: L, digits } = opts;
  const money = (c: number): string => ltr(formatMoney(c, { digits, currency: store.currencyLabel, showCurrency: false, groupSeparator: ' ', decimalSeparator: ',' }));
  const sign = sale.docType === 'sale' ? 1 : -1; // returns print positive amounts under a "return" title
  const m = (c: number): string => money(c * sign);
  const title = sale.docType === 'sale' ? L.receipt : sale.docType === 'return' ? L.returnDoc : L.voidDoc;
  const dir = opts.language === 'ar' ? 'rtl' : 'ltr';
  const out: string[] = [];

  out.push(`<div class="c b big">${escapeHtml(store.name)}</div>`);
  if (store.addressLine) out.push(`<div class="c">${escapeHtml(store.addressLine)}</div>`);
  if (store.phone) out.push(`<div class="c" dir="ltr">${escapeHtml(num(store.phone, digits))}</div>`);
  if (store.taxId) out.push(`<div class="c">${escapeHtml(L.taxId)} ${escapeHtml(num(store.taxId, digits))}</div>`);
  out.push('<hr>');
  out.push(`<div class="c b">${escapeHtml(title)} ${escapeHtml(num(String(sale.receiptNo), digits))}</div>`);
  if (opts.duplicate === true) out.push(`<div class="c"><span class="dup b">${escapeHtml(L.duplicate)}</span></div>`);
  out.push(`<div class="c">${dateTime(sale.occurredAt, digits)}</div>`);
  if (sale.userName) out.push(`<div class="c">${escapeHtml(L.cashier)}: ${escapeHtml(sale.userName)}</div>`);
  if (sale.customerName) out.push(`<div class="c">${escapeHtml(L.customer)}: ${escapeHtml(sale.customerName)}</div>`);
  out.push('<hr>');

  for (const l of sale.lines) {
    const qty = Math.abs(l.qtyThousandths);
    const unit = l.unit as UnitCode;
    const qtyText = num(formatQty(qty, { unit }), digits);
    const showQty = qty !== 1000 || isFractionalUnit(unit);
    out.push(
      `<div class="item"><div class="row"><span>${escapeHtml(l.productName)}</span><span>${m(l.lineTotalCentimes)}</span></div>` +
        (showQty ? `<div class="sub">${qtyText} × ${money(l.unitPriceCentimes)}</div>` : '') +
        (l.discountCentimes !== 0 ? `<div class="sub">${escapeHtml(L.discount)} ${money(Math.abs(l.discountCentimes))}</div>` : '') +
        '</div>',
    );
  }
  out.push('<hr>');

  const row = (label: string, value: string, cls = ''): void => {
    out.push(`<div class="row ${cls}"><span>${escapeHtml(label)}</span><span>${value}</span></div>`);
  };
  const discount = sale.lineDiscountCentimes + sale.discountCentimes;
  if (discount !== 0) {
    row(L.subtotal, m(sale.subtotalCentimes));
    row(L.discount, money(-Math.abs(discount)));
  }
  if (sale.roundingCentimes !== 0) row(L.rounding, m(sale.roundingCentimes));
  row(L.total, `${m(sale.totalCentimes)} ${escapeHtml(store.currencyLabel)}`, 'b big');
  if (sale.taxCentimes !== 0) row(L.tax, m(sale.taxCentimes));
  out.push('<hr>');
  const names: Record<string, string> = { cash: L.cash, card: L.card, credit: L.credit };
  for (const p of sale.payments) row(names[p.method] ?? p.method, m(p.amountCentimes));
  if (sale.changeCentimes > 0) row(L.change, money(sale.changeCentimes), 'b');

  if (sale.reason) out.push(`<div class="sub">${escapeHtml(sale.reason)}</div>`);
  const svg = barcodeSvg(String(sale.receiptNo).padStart(8, '0'), 28);
  if (svg !== '') out.push(`<div style="margin:6px 8mm 0">${svg}</div>`);
  out.push('<hr>');
  out.push(`<div class="c">${escapeHtml(store.receiptFooter ?? L.thanks)}</div>`);

  return `<!doctype html><html lang="${opts.language}" dir="${dir}"><head><meta charset="utf-8"><style>${BASE_CSS(opts.paperWidthMm)}</style></head><body>${out.join('')}</body></html>`;
}

// ── Shelf labels ──────────────────────────────────────────────────────────

export interface LabelItem {
  name: string;
  priceCentimes: number;
  barcode: string | null;
  /** Shown after the price for loose goods: "/ kg". */
  unitLabel: string | null;
}

export interface LabelOptions {
  /** Label size in mm (width × height). */
  widthMm: number;
  heightMm: number;
  digits: DigitStyle;
  currencyLabel: string;
  language: 'ar' | 'fr';
}

export function buildLabelsHtml(items: readonly LabelItem[], opts: LabelOptions): string {
  const { widthMm: w, heightMm: h, digits } = opts;
  const money = (c: number): string => ltr(formatMoney(c, { digits, currency: opts.currencyLabel, showCurrency: false, groupSeparator: ' ', decimalSeparator: ',' }));
  const cells = items
    .map((it) => {
      const svg = it.barcode === null ? '' : barcodeSvg(it.barcode, Math.max(10, Math.round(h * 0.28)));
      return (
        `<div class="lb"><div class="nm">${escapeHtml(it.name)}</div>` +
        `<div class="pr">${money(it.priceCentimes)} <small>${escapeHtml(opts.currencyLabel)}${it.unitLabel ? ` / ${escapeHtml(it.unitLabel)}` : ''}</small></div>` +
        (svg === '' ? '' : `<div class="bc">${svg}<div class="code" dir="ltr">${escapeHtml(num(it.barcode ?? '', digits))}</div></div>`) +
        '</div>'
      );
    })
    .join('');
  const css = `@page{size:${w}mm ${h}mm;margin:0}*{box-sizing:border-box}body{margin:0;font-family:Tahoma,Arial,sans-serif;color:#000}
.lb{width:${w}mm;height:${h}mm;padding:1.5mm 2mm;overflow:hidden;page-break-after:always;display:flex;flex-direction:column;justify-content:space-between;text-align:center}
.nm{font-size:${Math.max(8, Math.round(h * 0.2))}px;font-weight:700;line-height:1.15;max-height:2.4em;overflow:hidden}
.pr{font-size:${Math.max(12, Math.round(h * 0.38))}px;font-weight:800}.pr small{font-size:.45em;font-weight:600}
.code{font-size:8px;letter-spacing:1px}`;
  return `<!doctype html><html lang="${opts.language}" dir="${opts.language === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><style>${css}</style></head><body>${cells}</body></html>`;
}
