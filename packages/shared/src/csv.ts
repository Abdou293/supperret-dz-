/**
 * A small, strict-enough CSV reader/writer (RFC 4180 plus the habits of Excel
 * in Algeria and France: `;` as the separator, a UTF-8 BOM, CRLF line ends).
 *
 * No dependency on purpose: it is used on untrusted files in the main process
 * and in the renderer, and 100 lines we can test beat a package we cannot.
 */

export type CsvDelimiter = ',' | ';' | '\t' | '|';

const CANDIDATES: readonly CsvDelimiter[] = [';', ',', '\t', '|'];

/** Guesses the delimiter from the first lines, ignoring anything inside quotes. */
export function detectDelimiter(text: string): CsvDelimiter {
  const sample = text.replace(/^﻿/, '').split(/\r\n|\n|\r/).slice(0, 8).join('\n');
  let best: CsvDelimiter = ',';
  let bestScore = 0;
  for (const candidate of CANDIDATES) {
    let inQuotes = false;
    let count = 0;
    for (const ch of sample) {
      if (ch === '"') inQuotes = !inQuotes;
      else if (!inQuotes && ch === candidate) count++;
    }
    if (count > bestScore) {
      best = candidate;
      bestScore = count;
    }
  }
  return best;
}

export interface CsvParseOptions {
  delimiter?: CsvDelimiter;
  /** Hard stop so a hostile file cannot exhaust memory. */
  maxRows?: number;
}

export interface CsvParseResult {
  rows: string[][];
  /** 1-based physical line each row STARTS on — what Notepad/Excel show, blank lines included. */
  lines: number[];
  delimiter: CsvDelimiter;
  /** True when `maxRows` cut the file short. */
  truncated: boolean;
}

/** Parses CSV text into rows of strings. Blank lines are skipped. */
export function parseCsv(input: string, options: CsvParseOptions = {}): CsvParseResult {
  const text = input.replace(/^﻿/, '');
  const delimiter = options.delimiter ?? detectDelimiter(text);
  const maxRows = options.maxRows ?? 200_000;

  const rows: string[][] = [];
  const lines: number[] = [];
  let line = 1;
  let rowStart = 1;
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let truncated = false;

  const endField = (): void => {
    row.push(field);
    field = '';
  };
  const endRow = (): void => {
    endField();
    if (row.length > 1 || (row[0] ?? '').trim() !== '') {
      rows.push(row);
      lines.push(rowStart);
    }
    row = [];
    line += 1;
    rowStart = line;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\n') line += 1;
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === delimiter) {
      endField();
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
      if (rows.length >= maxRows) {
        truncated = i < text.length - 1;
        return { rows, lines, delimiter, truncated };
      }
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) endRow();
  return { rows, lines, delimiter, truncated };
}

/** Quotes a field only when it has to be. */
function quote(value: string, delimiter: string): string {
  // A leading = + - @ can be executed as a formula by Excel ("CSV injection").
  const safe = /^[=+\-@]/.test(value) && !/^[+-]?\d+([.,]\d+)?$/.test(value) ? `'${value}` : value;
  return /["\r\n]/.test(safe) || safe.includes(delimiter) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Serialises rows. Uses `;` and a BOM by default so Excel opens Arabic correctly. */
export function toCsv(
  rows: readonly (readonly (string | number | null | undefined)[])[],
  options: { delimiter?: CsvDelimiter; bom?: boolean } = {},
): string {
  const delimiter = options.delimiter ?? ';';
  const body = rows
    .map((r) => r.map((cell) => quote(cell === null || cell === undefined ? '' : String(cell), delimiter)).join(delimiter))
    .join('\r\n');
  return `${options.bom === false ? '' : '﻿'}${body}\r\n`;
}
