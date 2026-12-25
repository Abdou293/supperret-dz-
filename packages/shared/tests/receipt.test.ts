import { describe, expect, it } from 'vitest';
import { barcodeModules, barcodeSvg, code128Modules, ean13Modules } from '../src/barcode-svg.js';
import { buildLabelsHtml, buildReceiptHtml, escapeHtml, type ReceiptLabels, type ReceiptStore } from '../src/receipt.js';
import type { SaleDetail } from '../src/pos.js';

describe('barcodes', () => {
  it('EAN-13 has 95 modules with guards and matches a known symbol', () => {
    const m = ean13Modules('4006381333931');
    expect(m).toHaveLength(95);
    expect(m.startsWith('101')).toBe(true);
    expect(m.slice(45, 50)).toBe('01010');
    expect(m.endsWith('101')).toBe(true);
    // first digit 4 → parity LGLLGG; digit 0 in L = 0001101, 0 in G = 0100111
    expect(m.slice(3, 10)).toBe('0001101'); // digit '0' with L parity
    expect(m.slice(10, 17)).toBe('0100111'); // digit '0' with G parity
  });
  it('rejects a bad EAN and falls back to Code 128', () => {
    expect(() => ean13Modules('4006381333932')).toThrow();
    expect(barcodeModules('4006381333932')?.kind).toBe('code128');
    expect(barcodeModules('4006381333931')?.kind).toBe('ean13');
    expect(barcodeModules('é')).toBeNull();
  });
  it('Code 128-B: start + data + check + stop, known checksum', () => {
    const m = code128Modules('A');
    // start B (104) + 'A'(33) -> check (104+33)%103 = 34
    expect(m.startsWith('11010010000')).toBe(true);
    expect(m.endsWith('1100011101011')).toBe(true);
    expect(m).toHaveLength(11 * 3 + 13);
    expect(m.slice(22, 33)).toBe('10001011000'); // symbol value 34 (check digit)
  });
  it('draws an svg', () => {
    expect(barcodeSvg('4006381333931')).toContain('<svg');
    expect(barcodeSvg('é')).toBe('');
  });
});

const labels: ReceiptLabels = { receipt: 'وصل', returnDoc: 'إرجاع', voidDoc: 'إلغاء', duplicate: 'نسخة', cashier: 'الكاشير', customer: 'الزبون', subtotal: 'المجموع', discount: 'تخفيض', tax: 'رسم', rounding: 'تقريب', total: 'المجموع', cash: 'نقدًا', card: 'بطاقة', credit: 'كريدي', change: 'الباقي', taxId: 'NIF', thanks: 'شكرًا' };
const store: ReceiptStore = { name: 'بقالة <النور>', addressLine: 'باتنة', phone: '0661234567', taxId: null, receiptFooter: null, currencyLabel: 'دج' };
const sale = (over: Partial<SaleDetail> = {}): SaleDetail => ({
  id: 's', receiptNo: 12, docType: 'sale', originalSaleId: null, userName: 'مالك', customerName: null, totalCentimes: 28_000, creditCentimes: 0, itemCount: 1, occurredAt: '2026-03-14T09:15:00.000Z',
  shiftId: 'sh', subtotalCentimes: 28_000, lineDiscountCentimes: 0, discountCentimes: 0, taxCentimes: 0, roundingCentimes: 0, paidCentimes: 28_000, changeCentimes: 2_000, note: null, reason: null, customerId: null,
  lines: [{ id: 'l', lineNo: 1, productId: 'p', batchId: null, productName: 'حليب', unit: 'piece', barcodeUsed: null, qtyThousandths: 2_000, unitPriceCentimes: 14_000, grossCentimes: 28_000, discountCentimes: 0, taxBp: 0, taxCentimes: 0, lineTotalCentimes: 28_000, priceOverridden: false, returnedQtyThousandths: 0 }],
  payments: [{ id: 'p', method: 'cash', amountCentimes: 28_000, receivedCentimes: 30_000, changeCentimes: 2_000, reference: null }],
  voidedByReceiptNo: null, returnReceiptNos: [], ...over,
});
const opts = { paperWidthMm: 80 as const, language: 'ar' as const, digits: 'western' as const, labels };

describe('receipt html', () => {
  it('escapes user text and sets RTL + paper width', () => {
    const html = buildReceiptHtml(sale(), store, opts);
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('size: 80mm auto');
    expect(html).toContain('بقالة &lt;النور&gt;');
    expect(html).not.toContain('<النور>');
    expect(escapeHtml(`<script>"'&`)).toBe('&lt;script&gt;&quot;&#39;&amp;');
  });
  it('keeps thousands and minus signs in reading order inside Arabic text', () => {
    const html = buildReceiptHtml(sale({ totalCentimes: 101_175, subtotalCentimes: 106_500, discountCentimes: 5_325 }), store, opts);
    expect(html).toContain('\u20661 011,75\u2069');
    expect(html).toContain('\u2066-53,25\u2069');
  });
  it('shows quantity, totals, payment and change', () => {
    const html = buildReceiptHtml(sale(), store, opts);
    expect(html).toContain('280,00');
    expect(html).toContain('2 × \u2066140,00\u2069');
    expect(html).toContain('20,00'); // change
    expect(html).toContain('وصل 12');
  });
  it('marks a reprint and prints return amounts as positive under a return title', () => {
    const html = buildReceiptHtml(sale({ docType: 'return', totalCentimes: -14_000, lines: [{ ...sale().lines[0]!, qtyThousandths: -1_000, lineTotalCentimes: -14_000 }], payments: [{ id: 'x', method: 'cash', amountCentimes: -14_000, receivedCentimes: 0, changeCentimes: 0, reference: null }], changeCentimes: 0 }), store, { ...opts, duplicate: true });
    expect(html).toContain('إرجاع 12');
    expect(html).toContain('نسخة');
    expect(html).toContain('140,00');
    expect(html).not.toContain('-140,00');
  });
  it('uses Arabic digits when asked and 58 mm paper', () => {
    const html = buildReceiptHtml(sale(), store, { ...opts, digits: 'arabic', paperWidthMm: 58 });
    expect(html).toContain('size: 58mm auto');
    expect(html).toContain('٢٨٠,٠٠');
  });
});

describe('label html', () => {
  it('one label per item with price and barcode', () => {
    const html = buildLabelsHtml([{ name: 'حليب', priceCentimes: 14_000, barcode: '4006381333931', unitLabel: null }, { name: 'جبن', priceCentimes: 90_000, barcode: null, unitLabel: 'كغ' }], { widthMm: 50, heightMm: 30, digits: 'western', currencyLabel: 'دج', language: 'ar' });
    expect(html.match(/class="lb"/g)).toHaveLength(2);
    expect(html).toContain('size:50mm 30mm');
    expect(html).toContain('<svg');
    expect(html).toContain('/ كغ');
  });
});
