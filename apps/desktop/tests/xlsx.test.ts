import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { strFromU8, strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { AppError } from '@grocerypos/shared';
import { DEFAULT_LIMITS, readXlsx, writeXlsx } from '@main/files/xlsx.js';

const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(join(__dirname, 'fixtures', name)));

describe('readXlsx — files made by real spreadsheet programs', () => {
  it('reads an openpyxl workbook: Arabic text, numbers, blanks, entities, first sheet only', () => {
    const sheet = readXlsx(fixture('products_openpyxl.xlsx'));
    expect(sheet.sheetName).toBe('منتجات');
    expect(sheet.rows[0]).toEqual(['الباركود', 'الاسم', 'Désignation', 'السعر', 'سعر الشراء', 'الكمية', 'الصنف']);
    expect(sheet.rows[1]).toEqual(['6130000000012', 'حليب كامل الدسم', 'Lait entier', '140', '110', '24', 'ألبان']);
    expect(sheet.rows[2]?.[3]).toBe('780.5');
    expect(sheet.rows[3]).toEqual(['', 'خبز', '', '10', '', '', '']);
    // text barcode keeps its leading zero; entities decoded
    const last = sheet.rows.at(-1) ?? [];
    expect(last[0]).toBe('0612345678905');
    expect(last[1]).toBe('سكر "أبيض" & ملح');
    expect(last[2]).toBe('Sucre <blanc>');
    expect(last[3]).toBe('95,50');
  });

  it('keeps real spreadsheet row numbers, skipping the empty row', () => {
    const sheet = readXlsx(fixture('products_openpyxl.xlsx'));
    expect(sheet.lines).toEqual([1, 2, 3, 4, 6]);
    expect(sheet.rows).toHaveLength(5);
    expect(new Set(sheet.rows.map((r) => r.length)).size).toBe(1); // rectangular
  });

  it('reads an xlsxwriter workbook: rich text, formulas, dates as serials, booleans', () => {
    const sheet = readXlsx(fixture('products_xlsxwriter.xlsx'));
    expect(sheet.sheetName).toBe('Produits');
    expect(sheet.rows[1]?.[0]).toBe('6130000000036');
    expect(sheet.rows[1]?.[1]).toBe('زبدة Beurre'); // rich-text runs joined
    expect(sheet.rows[1]?.[2]).toBe('125'); // cached formula result
    expect(sheet.rows[1]?.[3]).toBe('46568'); // 2027-06-30 as an Excel serial
    expect(sheet.rows[1]?.[4]).toBe('TRUE');
  });

  it('gives a float barcode as the plain number text, not scientific notation', () => {
    const sheet = readXlsx(fixture('products_xlsxwriter.xlsx'));
    expect(sheet.rows[2]?.[0]).toBe('6130000000000');
  });
});

describe('readXlsx — hostile or broken input', () => {
  it('rejects non-zip bytes, tiny files and truncated archives with IMPORT_FAILED', () => {
    for (const bytes of [strToU8('hello,world\n1,2'), new Uint8Array([1, 2]), fixture('products_openpyxl.xlsx').slice(0, 300)]) {
      try {
        readXlsx(bytes);
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(AppError);
        expect((error as AppError).code).toBe('IMPORT_FAILED');
      }
    }
  });

  it('rejects an archive with no worksheet', () => {
    const zip = zipSync({ 'hello.txt': strToU8('nothing here') });
    expect(() => readXlsx(zip)).toThrow(/no worksheet/);
  });

  it('refuses files over the size limits', () => {
    expect(() => readXlsx(fixture('products_openpyxl.xlsx'), { ...DEFAULT_LIMITS, maxFileBytes: 100 })).toThrow(/too large/);
    expect(() => readXlsx(fixture('products_openpyxl.xlsx'), { ...DEFAULT_LIMITS, maxXmlBytes: 100 })).toThrow(/too large/);
  });

  it('stops at maxRows and says so', () => {
    const rows = Array.from({ length: 50 }, (_, i) => [`item ${i}`, i]);
    const sheet = readXlsx(writeXlsx(rows, { header: false }), { ...DEFAULT_LIMITS, maxRows: 10 });
    expect(sheet.rows).toHaveLength(10);
    expect(sheet.truncated).toBe(true);
  });

  it('does not let XML entities or huge code points produce junk or crash', () => {
    const sheetXml =
      '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>a&#x110000;b&#55296;c&amp;amp;&#65;</t></is></c></row></sheetData></worksheet>';
    const zip = zipSync({ 'xl/worksheets/sheet1.xml': strToU8(sheetXml) });
    expect(readXlsx(zip).rows[0]?.[0]).toBe('a&#x110000;b&#55296;c&amp;A');
  });

  it('ignores a column letter beyond the limit instead of allocating gigabytes', () => {
    const sheetXml = '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>ok</t></is></c><c r="ZZZ1" t="inlineStr"><is><t>far</t></is></c></row></sheetData></worksheet>';
    const zip = zipSync({ 'xl/worksheets/sheet1.xml': strToU8(sheetXml) });
    expect(readXlsx(zip).rows).toEqual([['ok']]);
  });
});

describe('writeXlsx', () => {
  const rows = [
    ['الباركود', 'الاسم', 'السعر'],
    ['0612345678905', 'حليب & "كامل" <دسم>', 140.5],
    ['6130000000012', 'زيت', 780],
    [null, 'بلا باركود', undefined],
  ];

  it('round-trips through the reader, keeping text columns as text', () => {
    const bytes = writeXlsx(rows, { textColumns: [0], rtl: true, columnWidths: [18, 30, 10], sheetName: 'تقرير: مبيعات/اليوم' });
    const sheet = readXlsx(bytes);
    expect(sheet.sheetName).toBe('تقرير  مبيعات اليوم'); // illegal sheet-name characters replaced
    expect(sheet.rows).toEqual([
      ['الباركود', 'الاسم', 'السعر'],
      ['0612345678905', 'حليب & "كامل" <دسم>', '140.5'],
      ['6130000000012', 'زيت', '780'],
      ['', 'بلا باركود', ''],
    ]);
  });

  it('writes a valid package (content types, workbook, styles, one sheet)', () => {
    const names = Object.keys(unzipNames(writeXlsx(rows)));
    expect(names.sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
  });

  it('strips control characters that would make Excel refuse the file', () => {
    const sheet = readXlsx(writeXlsx([['a\u0000b\u0007c']], { header: false }));
    expect(sheet.rows[0]?.[0]).toBe('abc');
  });
});

import { unzipSync } from 'fflate';
function unzipNames(bytes: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, data] of Object.entries(unzipSync(bytes))) out[name] = strFromU8(data);
  return out;
}
