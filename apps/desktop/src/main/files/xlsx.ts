import { strFromU8, strToU8, unzipSync, zipSync, type Unzipped } from 'fflate';
import { AppError } from '@grocerypos/shared';

/**
 * A small, defensive .xlsx reader and writer (Office Open XML).
 *
 * WHY NOT A LIBRARY: the popular parser (`xlsx`/SheetJS) has had prototype-
 * pollution and ReDoS advisories, and this code opens files a shopkeeper got
 * from a supplier over WhatsApp. This reader does the five things a product
 * list needs — shared strings, inline strings, numbers, booleans, gaps — with
 * hard size limits, and nothing else (no macros, no formulas, no external links).
 */

export interface SheetData {
  sheetName: string;
  /** Dense rows of text; short rows are padded to the widest row. */
  rows: string[][];
  /** The spreadsheet row number (1-based) of each entry in `rows`. */
  lines: number[];
  truncated: boolean;
}

export interface ReadLimits {
  maxFileBytes: number;
  maxXmlBytes: number;
  maxRows: number;
  maxColumns: number;
}

export const DEFAULT_LIMITS: ReadLimits = {
  maxFileBytes: 25 * 1024 * 1024,
  maxXmlBytes: 120 * 1024 * 1024,
  maxRows: 200_000,
  maxColumns: 100,
};

function bad(detail: string): never {
  throw new AppError('IMPORT_FAILED', detail, { messageKey: 'import.error.bad_xlsx' });
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#x')) return safeCodePoint(Number.parseInt(body.slice(2), 16), whole);
    if (body.startsWith('#')) return safeCodePoint(Number.parseInt(body.slice(1), 10), whole);
    return ENTITIES[body] ?? whole;
  });
}

function safeCodePoint(code: number, fallback: string): string {
  if (!Number.isInteger(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return fallback;
  return String.fromCodePoint(code);
}

/** `B7` → column index 1. */
function columnIndex(ref: string): number {
  const letters = /^[A-Za-z]+/.exec(ref)?.[0];
  if (letters === undefined) return -1;
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Text inside every `<t>` of an `<si>` / `<is>` block, skipping phonetic runs. */
function textOf(block: string): string {
  const withoutPhonetic = block.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '';
  const re = /<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g;
  for (let m = re.exec(withoutPhonetic); m !== null; m = re.exec(withoutPhonetic)) out += decodeXml(m[1] ?? '');
  return out;
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return m === null ? null : decodeXml(m[1] as string);
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const re = /<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g;
  for (let m = re.exec(xml); m !== null; m = re.exec(xml)) out.push(textOf(m[1] ?? ''));
  return out;
}

/** Finds the first worksheet's file path through workbook.xml + its relationships. */
function firstSheetPath(files: Unzipped): { path: string; name: string } {
  const workbook = files['xl/workbook.xml'];
  const rels = files['xl/_rels/workbook.xml.rels'];
  if (workbook !== undefined && rels !== undefined) {
    const wb = strFromU8(workbook);
    const relXml = strFromU8(rels);
    // Prefer the first VISIBLE sheet.
    const sheets = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => m[0]);
    const visible = sheets.find((s) => attr(s, 'state') === null || attr(s, 'state') === 'visible') ?? sheets[0];
    const rid = visible === undefined ? null : (attr(visible, 'r:id') ?? attr(visible, 'id'));
    if (visible !== undefined && rid !== null) {
      for (const rel of relXml.matchAll(/<Relationship\b[^>]*>/g)) {
        if (attr(rel[0], 'Id') === rid) {
          const target = attr(rel[0], 'Target') ?? '';
          const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
          return { path, name: attr(visible, 'name') ?? 'Sheet1' };
        }
      }
    }
  }
  const fallback = Object.keys(files).find((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  if (fallback === undefined) bad('no worksheet found');
  return { path: fallback, name: 'Sheet1' };
}

/** Reads the first visible worksheet. Throws `IMPORT_FAILED` for anything that is not a plain workbook. */
export function readXlsx(bytes: Uint8Array, limits: ReadLimits = DEFAULT_LIMITS): SheetData {
  if (bytes.byteLength > limits.maxFileBytes) bad('file too large');
  if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) bad('not a zip/xlsx file');

  let budget = limits.maxXmlBytes;
  let files: Unzipped;
  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        // Only the parts we read, and never more than the decompression budget (zip-bomb guard).
        const wanted = /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(file.name);
        if (!wanted) return false;
        budget -= file.originalSize;
        if (budget < 0 || file.originalSize > limits.maxXmlBytes) bad('worksheet too large');
        return true;
      },
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    return bad('corrupt xlsx archive');
  }

  const { path, name } = firstSheetPath(files);
  const sheetBytes = files[path];
  if (sheetBytes === undefined) bad('worksheet part missing');
  const sheet = strFromU8(sheetBytes);
  const shared = files['xl/sharedStrings.xml'] === undefined ? [] : parseSharedStrings(strFromU8(files['xl/sharedStrings.xml'] as Uint8Array));

  const rows: string[][] = [];
  const lines: number[] = [];
  let width = 0;
  let truncated = false;

  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  let autoRow = 0;
  for (let rm = rowRe.exec(sheet); rm !== null; rm = rowRe.exec(sheet)) {
    autoRow += 1;
    const rowNo = Number.parseInt(attr(rm[1] ?? '', 'r') ?? '', 10) || autoRow;
    autoRow = rowNo;
    if (rows.length >= limits.maxRows) {
      truncated = true;
      break;
    }
    const cells: string[] = [];
    const body = rm[2] ?? '';
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let nextCol = 0;
    for (let cm = cellRe.exec(body); cm !== null; cm = cellRe.exec(body)) {
      const tag = cm[1] ?? '';
      const ref = attr(tag, 'r');
      const col = ref === null ? nextCol : columnIndex(ref);
      if (col < 0 || col >= limits.maxColumns) continue;
      nextCol = col + 1;
      const type = attr(tag, 't') ?? 'n';
      const inner = cm[2] ?? '';
      let value = '';
      if (type === 'inlineStr') {
        value = textOf(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? '');
      } else {
        const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        if (v !== undefined) {
          const raw = decodeXml(v);
          if (type === 's') value = shared[Number.parseInt(raw, 10)] ?? '';
          else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
          else if (type === 'e') value = '';
          else value = raw;
        }
      }
      while (cells.length < col) cells.push('');
      cells[col] = value;
    }
    if (cells.some((c) => c.trim() !== '')) {
      rows.push(cells);
      lines.push(rowNo);
      width = Math.max(width, cells.length);
    }
  }
  for (const r of rows) while (r.length < width) r.push('');
  return { sheetName: name, rows, lines, truncated };
}

// ── Writer ──────────────────────────────────────────────────────────────────

export type XlsxCell = string | number | null | undefined;

export interface WriteOptions {
  sheetName?: string;
  /** Right-to-left sheet view, for Arabic reports. */
  rtl?: boolean;
  /** The first row is a header: bold, frozen. */
  header?: boolean;
  columnWidths?: number[];
  /** Columns whose numbers must stay TEXT (barcodes: Excel would drop leading zeros and use E+12). */
  textColumns?: number[];
}

function xmlEscape(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function columnName(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** Builds a minimal, valid .xlsx. Strings are written inline, so no shared-strings part is needed. */
export function writeXlsx(rows: readonly (readonly XlsxCell[])[], options: WriteOptions = {}): Uint8Array {
  const sheetName = (options.sheetName ?? 'Sheet1').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet1';
  const textColumns = new Set(options.textColumns ?? []);
  const header = options.header ?? true;

  const rowXml = rows
    .map((row, r) => {
      const cells = row
        .map((cell, c) => {
          if (cell === null || cell === undefined || cell === '') return '';
          const ref = `${columnName(c)}${r + 1}`;
          const style = header && r === 0 ? ' s="1"' : '';
          if (typeof cell === 'number' && Number.isFinite(cell) && !textColumns.has(c)) return `<c r="${ref}"${style}><v>${cell}</v></c>`;
          return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(String(cell))}</t></is></c>`;
        })
        .join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');

  const cols =
    options.columnWidths === undefined
      ? ''
      : `<cols>${options.columnWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`;
  const pane = header && rows.length > 1 ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : '';
  const view = `<sheetViews><sheetView workbookViewId="0"${options.rtl === true ? ' rightToLeft="1"' : ''}>${pane}</sheetView></sheetViews>`;

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ),
    'xl/workbook.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheets><sheet name="${xmlEscape(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    ),
    'xl/styles.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    ),
    'xl/worksheets/sheet1.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        `${view}${cols}<sheetData>${rowXml}</sheetData></worksheet>`,
    ),
  };
  return zipSync(files, { level: 6 });
}
