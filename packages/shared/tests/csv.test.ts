import { describe, expect, it } from 'vitest';
import { detectDelimiter, parseCsv, toCsv } from '../src/csv.js';

describe('csv', () => {
  it('detects the delimiter Excel in Algeria/France uses', () => {
    expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';');
    expect(detectDelimiter('a,b,c\n1,2,3')).toBe(',');
    expect(detectDelimiter('a\tb\n1\t2')).toBe('\t');
    expect(detectDelimiter('"a;b",c,d\n1,2,3')).toBe(',');
  });

  it('parses quotes, doubled quotes, embedded newlines and CRLF', () => {
    const { rows } = parseCsv('name;note\r\n"حليب ""كامل""";"سطر 1\nسطر 2"\r\nخبز;\r\n');
    expect(rows).toEqual([
      ['name', 'note'],
      ['حليب "كامل"', 'سطر 1\nسطر 2'],
      ['خبز', ''],
    ]);
  });

  it('strips a UTF-8 BOM and skips blank lines', () => {
    const { rows } = parseCsv('﻿a;b\n\n1;2\n\n');
    expect(rows).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('keeps a final line without a trailing newline', () => {
    expect(parseCsv('a;b\n1;2').rows).toHaveLength(2);
  });

  it('stops at maxRows and says so', () => {
    const text = Array.from({ length: 50 }, (_, i) => `${i};x`).join('\n');
    const result = parseCsv(text, { maxRows: 10 });
    expect(result.rows).toHaveLength(10);
    expect(result.truncated).toBe(true);
    expect(parseCsv(text, { maxRows: 100 }).truncated).toBe(false);
  });

  it('round-trips through toCsv', () => {
    const rows = [
      ['اسم', 'سعر'],
      ['حليب; كامل', '120,50'],
      ['قول "x"', 'a\nb'],
    ];
    const out = parseCsv(toCsv(rows));
    expect(out.rows).toEqual(rows);
    expect(toCsv(rows).startsWith('﻿')).toBe(true);
    expect(toCsv(rows, { bom: false }).startsWith('﻿')).toBe(false);
  });

  it('neutralises spreadsheet formulas in exported text but keeps numbers', () => {
    const csv = toCsv([['=HYPERLINK("x")', '-5', '+3,5', '@cmd']], { bom: false });
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain(';-5;');
    expect(csv).toContain(";+3,5;");
    expect(csv).toContain("'@cmd");
  });
});

describe('csv line numbers', () => {
  it('reports the physical line each row starts on, counting blank lines and quoted newlines', () => {
    const { rows, lines } = parseCsv('a;b\n\n"x\ny";2\n\nlast;9\n');
    expect(rows).toHaveLength(3);
    expect(lines).toEqual([1, 3, 6]);
  });

  it('handles CRLF without double counting', () => {
    expect(parseCsv('a;b\r\n1;2\r\n\r\n3;4').lines).toEqual([1, 2, 4]);
  });
});
