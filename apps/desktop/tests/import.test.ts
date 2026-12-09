import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError, type ImportMapping, type ImportOptions } from '@grocerypos/shared';
import {
  ImportSessions,
  commitImport,
  decodeText,
  parseDateCell,
  parseImportFile,
  parseMoneyCell,
  previewImport,
  suggestMapping,
} from '@main/services/import.service.js';
import { findByBarcode, listProducts, searchProducts } from '@main/services/product-queries.js';
import { listCategories, saveCategory } from '@main/services/categories.service.js';
import { stockCard, stockOf } from '@main/services/stock.service.js';
import { listAudit } from '@main/services/audit.service.js';
import { checkIntegrity } from '@main/db/integrity.js';
import { writeXlsx } from '@main/files/xlsx.js';
import { addProduct, makeCatalogFixture, type CatalogFixture } from './helpers/catalog.js';

let f: CatalogFixture | null = null;
afterEach(() => {
  f?.t.cleanup();
  f = null;
});
const fx = (): CatalogFixture => (f = makeCatalogFixture('2026-03-14T08:00:00.000Z'));
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const OPTIONS: ImportOptions = { existing: 'skip', adjustExistingStock: false, createCategories: true };

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof AppError ? `${error.code}:${error.messageKey}` : `other:${String(error)}`;
  }
  return 'no-error';
}

const CSV_AR = [
  'الباركود;الاسم;Désignation;الصنف;الوحدة;السعر;سعر الشراء;الكمية;الحد الأدنى;تاريخ الانتهاء',
  '6130000000012;حليب كامل الدسم;Lait entier;ألبان;قطعة;140;110;24;6;30/09/2026',
  '6130000000029;سكر أبيض;Sucre;مواد أساسية;كغ;95,50;80;50,5;10;',
  '6130000000036;زيت المائدة;Huile;زيوت;لتر;780;650;;;',
].join('\n');

function load(x: CatalogFixture, text: string, name = 'produits.csv') {
  const sessions = new ImportSessions();
  const parsed = parseImportFile(sessions, { fileName: name, bytes: bytes(text) });
  return { sessions, parsed, ctx: x.t.ctx };
}

describe('suggestMapping', () => {
  it('recognises Arabic headers', () => {
    const { parsed } = load(fx(), CSV_AR);
    const m = parsed.suggestedMapping;
    expect(m).toMatchObject({ barcode: 0, nameAr: 1, nameFr: 2, category: 3, unit: 4, price: 5, cost: 6, stock: 7, minStock: 8, expiryDate: 9 });
    expect(m.sku).toBeNull();
  });

  it('recognises French and English headers, and keeps "prix achat" away from "prix"', () => {
    const m = suggestMapping(['Code barre', 'Désignation', 'Famille', 'Prix de vente', 'Prix achat', 'Qté', 'TVA', 'DLC', 'Colisage']);
    expect(m).toMatchObject({ barcode: 0, nameFr: 1, category: 2, price: 3, cost: 4, stock: 5, taxPercent: 6, expiryDate: 7, unitsPerPack: 8 });
    const en = suggestMapping(['EAN13', 'Name', 'Category', 'Price', 'Cost', 'Quantity']);
    expect(en).toMatchObject({ barcode: 0, nameFr: 1, category: 2, price: 3, cost: 4, stock: 5 });
  });

  it('guesses a lone unlabeled name column by script', () => {
    expect(suggestMapping(['A', 'B'], [['x', 'حليب كامل'], ['y', 'زيت المائدة']])).toMatchObject({ nameAr: 1 });
    expect(suggestMapping(['A', 'B'], [['1', 'Lait entier'], ['2', 'Huile de table']])).toMatchObject({ nameFr: 1 });
  });
});

describe('parseImportFile', () => {
  it('reads a ; separated CSV with a BOM and keeps the physical line numbers', () => {
    const { parsed } = load(fx(), `﻿${CSV_AR}`);
    expect(parsed.format).toBe('csv');
    expect(parsed.rowCount).toBe(3);
    expect(parsed.headers[0]).toBe('الباركود');
    expect(parsed.sample).toHaveLength(3);
  });

  it('decodes the legacy Arabic code page (windows-1256) that old Excel writes', () => {
    const cp1256 = new Uint8Array([0xcd, 0xe1, 0xed, 0xc8]); // حليب
    expect(decodeText(cp1256)).toBe('حليب');
    expect(decodeText(bytes('حليب'))).toBe('حليب');
    const utf16 = new Uint8Array([0xff, 0xfe, ...[...'ab'].flatMap((c) => [c.charCodeAt(0), 0])]);
    expect(decodeText(utf16)).toBe('ab');
  });

  it('reads real .xlsx files', () => {
    const x = fx();
    const sessions = new ImportSessions();
    const file = new Uint8Array(readFileSync(join(__dirname, 'fixtures', 'products_openpyxl.xlsx')));
    const parsed = parseImportFile(sessions, { fileName: 'liste.xlsx', bytes: file });
    expect(parsed.format).toBe('xlsx');
    expect(parsed.rowCount).toBe(4);
    expect(parsed.suggestedMapping).toMatchObject({ barcode: 0, nameAr: 1, nameFr: 2, price: 3, cost: 4, stock: 5, category: 6 });
    const preview = previewImport(x.t.ctx, sessions, { parseId: parsed.parseId, mapping: parsed.suggestedMapping, options: OPTIONS });
    // "95,50" typed as text, "6130000000012" numeric, "خبز" has no barcode: all fine
    expect(preview.counts).toMatchObject({ new: 4, error: 0, total: 4 });
    // spreadsheet row numbers, not array positions: the empty row 5 is skipped
    expect(preview.rows.map((r) => r.line)).toEqual([2, 3, 4, 6]);
  });

  it('refuses unsupported, legacy, empty and header-only files with clear keys', () => {
    const x = fx();
    const s = new ImportSessions();
    expect(code(() => parseImportFile(s, { fileName: 'a.pdf', bytes: bytes('x') }))).toBe('IMPORT_FAILED:import.error.unsupported_type');
    expect(code(() => parseImportFile(s, { fileName: 'a.xls', bytes: bytes('x') }))).toBe('IMPORT_FAILED:import.error.xls_unsupported');
    expect(code(() => parseImportFile(s, { fileName: 'a.csv', bytes: new Uint8Array() }))).toBe('IMPORT_FAILED:import.error.empty');
    expect(code(() => parseImportFile(s, { fileName: 'a.csv', bytes: bytes('a;b\n') }))).toBe('IMPORT_FAILED:import.error.no_rows');
    expect(code(() => parseImportFile(s, { fileName: 'a.xlsx', bytes: bytes('not a zip') }))).toBe('IMPORT_FAILED:import.error.bad_xlsx');
    void x;
  });

  it('forgets files it no longer holds', () => {
    const x = fx();
    const { sessions } = load(x, CSV_AR);
    expect(code(() => previewImport(x.t.ctx, sessions, { parseId: 'nope', mapping: {}, options: OPTIONS }))).toBe('IMPORT_FAILED:import.error.session_expired');
  });
});

describe('cell parsers', () => {
  it('parses money like a person writes it, and rounds float noise from Excel formulas', () => {
    expect(parseMoneyCell('140')).toBe(14_000);
    expect(parseMoneyCell('95,50')).toBe(9550);
    expect(parseMoneyCell('1 250 DA')).toBe(125_000);
    expect(parseMoneyCell('٩٥')).toBe(9500);
    expect(parseMoneyCell('0.30000000000000004')).toBe(30);
    expect(parseMoneyCell('118.99999999999999')).toBe(11_900);
    expect(parseMoneyCell('1.200,50')).toBeNull(); // thousands separators are ambiguous
    expect(parseMoneyCell('12.345')).toBeNull();
    expect(parseMoneyCell('abc')).toBeNull();
    expect(parseMoneyCell('')).toBeNull();
  });

  it('parses dates day-first, ISO, and Excel serials', () => {
    expect(parseDateCell('30/09/2026')).toBe('2026-09-30');
    expect(parseDateCell('30-09-2026')).toBe('2026-09-30');
    expect(parseDateCell('2026-09-30')).toBe('2026-09-30');
    expect(parseDateCell('1.2.2027')).toBe('2027-02-01');
    expect(parseDateCell('46568')).toBe('2027-06-30');
    expect(parseDateCell('31/02/2026')).toBeNull();
    expect(parseDateCell('13/13/2026')).toBeNull();
    expect(parseDateCell('soon')).toBeNull();
    expect(parseDateCell('1999-01-01')).toBeNull();
  });
});

describe('previewImport', () => {
  const plan = (x: CatalogFixture, text: string, options: Partial<ImportOptions> = {}, mapping?: ImportMapping) => {
    const { sessions, parsed, ctx } = load(x, text);
    return previewImport(ctx, sessions, { parseId: parsed.parseId, mapping: mapping ?? parsed.suggestedMapping, options: { ...OPTIONS, ...options } });
  };

  it('counts new rows and the categories it would create, writing nothing', () => {
    const x = fx();
    const p = plan(x, CSV_AR);
    expect(p.counts).toMatchObject({ new: 3, update: 0, skip: 0, error: 0, total: 3, newCategories: 3 });
    expect(listProducts(x.t.ctx, {}, true).total).toBe(0);
    expect(listCategories(x.t.ctx)).toHaveLength(0);
  });

  it('flags every kind of bad row with a stable code, line number and field', () => {
    const x = fx();
    const text = [
      'barcode;name;price;unit;stock;expiry',
      '6130000000012;ok;100;piece;5;',
      ';;100;piece;;', // no name
      '6130000000029;no price;;piece;;', // price missing
      '6.13E+12;excel damaged;100;piece;;', // Excel mangled the barcode
      '6130000000036;bad unit;100;bucket;;',
      '6130000000043;half piece;100;piece;2,5;', // fractional pieces
      '6130000000050;bad date;100;piece;1;32/13/2026',
      '6130000000012;dup barcode;100;piece;;', // same barcode as row 2
      '6130000000067;neg price;-5;piece;;',
      "6130000000074;sql';100;piece;;",
    ].join('\n');
    const p = plan(x, text);
    const codes = Object.fromEntries(p.errorRows.map((r) => [r.line, r.issues.map((i) => i.code)]));
    expect(codes).toEqual({
      3: ['name_missing'],
      4: ['price_missing'],
      5: ['barcode_excel_damage'],
      6: ['unit_unknown'],
      7: ['qty_not_whole'],
      8: ['date_invalid'],
      9: ['barcode_duplicate_in_file'],
      10: ['money_invalid'],
    });
    expect(p.counts).toMatchObject({ new: 2, error: 8 });
    expect(p.errorRows.find((r) => r.line === 9)?.issues[0]?.detail).toContain('line 2');
  });

  it('warns without blocking: bad checksum, cost above price, unknown category', () => {
    const x = fx();
    const text = ['barcode;name;price;cost;category', '4006381333932;checksum;100;50;', '4006381333931;fine;100;50;', '4006381333948;loss;100;150;'].join('\n');
    const p = plan(x, text, { createCategories: false });
    expect(p.counts).toMatchObject({ new: 3, error: 0 });
    const warnings = p.rows.map((r) => r.warnings.map((w) => w.code));
    expect(warnings[0]).toEqual(['barcode_checksum']); // ...932 is wrong, ...931 is right
    expect(warnings[1]).toEqual([]);
    expect(warnings[2]).toContain('cost_above_price');
    expect(p.counts.withWarnings).toBe(2);
    const withCategory = plan(x, 'name;price;category\nx;10;ألبان', { createCategories: false });
    expect(withCategory.rows[0]?.warnings.map((w) => w.code)).toEqual(['category_unknown']);
  });

  it('matches existing products by barcode, then SKU, and honours skip / update', () => {
    const x = fx();
    addProduct(x, { nameAr: 'حليب قديم', barcodes: [{ barcode: '6130000000012' }] });
    addProduct(x, { nameAr: 'زيت قديم', sku: 'OIL-1', barcodes: [] });
    const text = ['barcode;sku;name;price', '6130000000012;;حليب جديد;150', ';OIL-1;زيت جديد;800', '6130000000099;;جديد تماما;50'].join('\n');
    expect(plan(x, text, { existing: 'skip' }).counts).toMatchObject({ new: 1, skip: 2, update: 0 });
    expect(plan(x, text, { existing: 'update' }).counts).toMatchObject({ new: 1, skip: 0, update: 2 });
  });

  it('refuses a row whose barcodes belong to two different products, or to another product than its SKU', () => {
    const x = fx();
    addProduct(x, { nameAr: 'أ', barcodes: [{ barcode: '1111' }] });
    addProduct(x, { nameAr: 'ب', barcodes: [{ barcode: '2222' }], sku: 'B-1' });
    addProduct(x, { nameAr: 'ج', barcodes: [{ barcode: '3333' }] });
    const text = ['barcode;sku;name;price', '1111|2222;;خليط;10', '3333;B-1;تضارب;10'].join('\n');
    const p = plan(x, text, { existing: 'update' });
    expect(p.errorRows.map((r) => [r.line, r.issues[0]?.code])).toEqual([[2, 'barcode_conflict'], [3, 'sku_conflict']]);
  });

  it('needs a name column and rejects a column used twice or out of range', () => {
    const x = fx();
    const { sessions, parsed, ctx } = load(x, CSV_AR);
    const base = { parseId: parsed.parseId, options: OPTIONS };
    expect(code(() => previewImport(ctx, sessions, { ...base, mapping: { price: 5 } }))).toBe('VALIDATION:import.error.name_column_required');
    expect(code(() => previewImport(ctx, sessions, { ...base, mapping: { nameAr: 1, price: 1 } }))).toBe('VALIDATION:import.error.column_twice');
    expect(code(() => previewImport(ctx, sessions, { ...base, mapping: { nameAr: 99 } }))).toBe('VALIDATION:import.error.bad_mapping');
  });

  it('uses the French name for the Arabic one when the file has only French', () => {
    const x = fx();
    const { sessions, parsed, ctx } = load(x, 'Désignation;Prix\nLait entier;140');
    const p = previewImport(ctx, sessions, { parseId: parsed.parseId, mapping: parsed.suggestedMapping, options: OPTIONS });
    expect(p.counts.new).toBe(1);
    expect(p.rows[0]?.nameAr).toBe('Lait entier');
  });
});

describe('commitImport', () => {
  const run = (x: CatalogFixture, text: string, options: Partial<ImportOptions> = {}, canEditPrice = true) => {
    const { sessions, parsed, ctx } = load(x, text);
    return commitImport(ctx, sessions, { parseId: parsed.parseId, mapping: parsed.suggestedMapping, options: { ...OPTIONS, ...options } }, x.actor, { canEditPrice });
  };

  it('creates products, categories, opening stock and an expiry batch', () => {
    const x = fx();
    const r = run(x, CSV_AR);
    expect(r).toMatchObject({ created: 3, updated: 0, skipped: 0, errors: 0, categoriesCreated: 3, openingMovements: 2 });

    const milk = findByBarcode(x.t.ctx, '6130000000012', true)?.product;
    expect(milk).toMatchObject({ nameAr: 'حليب كامل الدسم', nameFr: 'Lait entier', unit: 'piece', priceCentimes: 14_000, costCentimes: 11_000, stockThousandths: 24_000, minStockThousandths: 6000 });
    const sugar = findByBarcode(x.t.ctx, '6130000000029', true)?.product;
    expect(sugar).toMatchObject({ unit: 'kg', priceCentimes: 9550, stockThousandths: 50_500 });
    expect(findByBarcode(x.t.ctx, '6130000000036', true)?.product.stockThousandths).toBe(0);

    expect(stockCard(x.t.ctx, milk?.id as string, { canViewCost: true }).batches.map((b) => b.expiryDate)).toEqual(['2026-09-30']);
    expect(listCategories(x.t.ctx).map((c) => c.nameAr).sort()).toEqual(['ألبان', 'زيوت', 'مواد أساسية'].sort());
    expect(searchProducts(x.t.ctx, 'حليب', { canViewCost: true })).toHaveLength(1);
    expect(checkIntegrity(x.t.ctx.db).ok).toBe(true);
  });

  it('writes ONE summary audit entry, not one per row', () => {
    const x = fx();
    const before = listAudit(x.t.ctx.db, x.storeId, { limit: 1000 }).length;
    run(x, CSV_AR);
    const entries = listAudit(x.t.ctx.db, x.storeId, { limit: 1000 });
    expect(entries.filter((e) => e.action === 'product.imported')).toHaveLength(1);
    expect(entries.filter((e) => e.action === 'product.created')).toHaveLength(0);
    // 1 import + 3 category.created
    expect(entries.length - before).toBe(4);
  });

  it('skips bad rows and imports the good ones; reports both', () => {
    const x = fx();
    const r = run(x, ['barcode;name;price', '1001;حسن;10', '1002;;10', '1003;سيء;abc', '1004;آخر;20'].join('\n'));
    expect(r).toMatchObject({ created: 2, errors: 2 });
    expect(listProducts(x.t.ctx, {}, true).total).toBe(2);
  });

  it('is atomic: a permission failure on row 3 leaves NOTHING imported', () => {
    const x = fx();
    addProduct(x, { nameAr: 'قديم', barcodes: [{ barcode: '9001' }], priceCentimes: 5000 });
    const text = ['barcode;name;price', '1001;جديد أ;10', '1002;جديد ب;10', '9001;قديم;99'].join('\n');
    expect(code(() => run(x, text, { existing: 'update' }, false))).toBe('PERMISSION_DENIED:errors.permission_denied');
    expect(listProducts(x.t.ctx, {}, true).total).toBe(1);
    expect(findByBarcode(x.t.ctx, '9001', true)?.product.priceCentimes).toBe(5000);
    expect(findByBarcode(x.t.ctx, '1001', true)).toBeNull();
    expect(listCategories(x.t.ctx)).toHaveLength(0);
  });

  it('update mode changes prices (audited), merges barcodes, never touches stock by default', () => {
    const x = fx();
    const old = addProduct(x, { nameAr: 'حليب', barcodes: [{ barcode: '9001' }], priceCentimes: 5000 }, { qtyThousandths: 10_000 });
    const r = run(x, ['barcode;name;price;stock', '9001|9002;حليب مطور;60;3'].join('\n'), { existing: 'update' });
    expect(r).toMatchObject({ created: 0, updated: 1, openingMovements: 0 });
    const after = findByBarcode(x.t.ctx, '9002', true)?.product;
    expect(after?.id).toBe(old.id);
    expect(after).toMatchObject({ nameAr: 'حليب مطور', priceCentimes: 6000, stockThousandths: 10_000 });
    expect(findByBarcode(x.t.ctx, '9001', true)?.product.id).toBe(old.id);
    expect(listAudit(x.t.ctx.db, x.storeId, { action: 'product.price_changed' })).toHaveLength(1);
  });

  it('adjustExistingStock brings an existing product to the file quantity through the ledger', () => {
    const x = fx();
    const old = addProduct(x, { nameAr: 'حليب', barcodes: [{ barcode: '9001' }] }, { qtyThousandths: 10_000 });
    run(x, ['barcode;name;price;stock', '9001;حليب;140;4'].join('\n'), { existing: 'update', adjustExistingStock: true });
    expect(stockOf(x.t.ctx, old.id)).toBe(4000);
    expect(x.t.ctx.db.prepare("SELECT COUNT(*) AS c FROM stock_movements WHERE movement_type = 'adjustment'").get()).toEqual({ c: 1 });
  });

  it('re-importing the same file in skip mode creates nothing new', () => {
    const x = fx();
    run(x, CSV_AR);
    const again = run(x, CSV_AR);
    expect(again).toMatchObject({ created: 0, skipped: 3 });
    expect(listProducts(x.t.ctx, {}, true).total).toBe(3);
    expect(stockOf(x.t.ctx, findByBarcode(x.t.ctx, '6130000000012', true)?.product.id as string)).toBe(24_000);
  });

  it('reuses categories that already exist, even typed differently', () => {
    const x = fx();
    saveCategory(x.t.ctx, { nameAr: 'ألبان', nameFr: 'Laitiers' }, x.actor);
    const r = run(x, ['name;price;category', 'أ;10;البان', 'ب;10;LAITIERS'].join('\n'));
    expect(r.categoriesCreated).toBe(0);
    expect(listCategories(x.t.ctx)[0]?.productCount).toBe(2);
  });

  it('imports an xlsx written by our own exporter, barcodes with leading zeros intact', () => {
    const x = fx();
    const file = writeXlsx(
      [
        ['Barcode', 'Nom', 'Prix'],
        ['0612345678905', 'Sucre', 95],
      ],
      { textColumns: [0] },
    );
    const sessions = new ImportSessions();
    const parsed = parseImportFile(sessions, { fileName: 'x.xlsx', bytes: file });
    commitImport(x.t.ctx, sessions, { parseId: parsed.parseId, mapping: parsed.suggestedMapping, options: OPTIONS }, x.actor, { canEditPrice: true });
    expect(findByBarcode(x.t.ctx, '0612345678905', true)?.product.priceCentimes).toBe(9500);
  });
});
