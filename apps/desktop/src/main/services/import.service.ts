import {
  AppError,
  IMPORT_FIELDS,
  UNIT_CODES,
  cleanBarcode,
  hasValidGs1Checksum,
  isFractionalUnit,
  isStorableBarcode,
  looksLikeExcelDamage,
  normalizeSearch,
  parseCsv,
  parseMoney,
  parseQty,
  uuidv7,
  type ImportCommitResult,
  type ImportField,
  type ImportMapping,
  type ImportOptions,
  type ImportParseResult,
  type ImportPreview,
  type ImportRowIssue,
  type ImportRowResult,
  type ImportRowStatus,
  type UnitCode,
} from '@grocerypos/shared';
import { withTransaction } from '../db/connection.js';
import { readXlsx } from '../files/xlsx.js';
import { AUDIT_ACTIONS, writeAudit } from './audit.service.js';
import { listCategories, saveCategory } from './categories.service.js';
import { requireStoreId, type AppContext } from './context.js';
import { cleanBarcodes, cleanProductInput, insertProductCore, updateProduct } from './products.service.js';
import { adjustStock, receiveStock, stockOf, type Actor } from './stock.service.js';

/**
 * Importing a product list from CSV or Excel.
 *
 * Three steps, so nothing is written until the shopkeeper has SEEN the result:
 *   1. parse   — read the file, guess which column is which
 *   2. preview — validate every row against the chosen mapping; list problems
 *   3. commit  — apply the valid rows in ONE transaction (all or nothing)
 *
 * Rows with problems are skipped and reported, never half-imported.
 */

export const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
const MAX_IMPORT_ROWS = 100_000;
const SAMPLE_ROWS = 5;
const PREVIEW_ROWS = 100;
const MAX_ERROR_ROWS = 500;
const MAX_SESSIONS = 3;

interface ParsedFile {
  fileName: string;
  format: 'csv' | 'xlsx';
  headers: string[];
  rows: string[][];
  lines: number[];
  createdAt: number;
}

/** Holds parsed files between "choose file" and "import" (never written to disk). */
export class ImportSessions {
  private readonly files = new Map<string, ParsedFile>();

  put(file: ParsedFile): string {
    const id = uuidv7();
    this.files.set(id, file);
    while (this.files.size > MAX_SESSIONS) {
      const oldest = this.files.keys().next().value;
      if (oldest === undefined) break;
      this.files.delete(oldest);
    }
    return id;
  }

  get(id: string): ParsedFile {
    const file = this.files.get(id);
    if (file === undefined) {
      throw new AppError('IMPORT_FAILED', 'the file is no longer loaded; choose it again', { messageKey: 'import.error.session_expired' });
    }
    return file;
  }

  drop(id: string): void {
    this.files.delete(id);
  }

  clear(): void {
    this.files.clear();
  }
}

// ── 1. Parsing ──────────────────────────────────────────────────────────────

/** Decodes a text file: UTF-8 first, then the legacy Arabic code page Excel used to write. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1256').decode(bytes);
  }
}

const SYNONYMS: Record<ImportField, string[]> = {
  nameAr: ['الاسم', 'اسم المنتج', 'اسم السلعة', 'المنتج', 'السلعة', 'الاسم بالعربية', 'الاسم العربي', 'name ar', 'nom ar', 'arabic name', 'designation ar'],
  nameFr: ['designation', 'nom', 'libelle', 'produit', 'name', 'nom produit', 'nom fr', 'french name', 'article', 'الاسم بالفرنسية', 'الاسم الفرنسي', 'product'],
  barcode: ['الباركود', 'باركود', 'الرمز الشريطي', 'code barre', 'code barres', 'codebarre', 'ean', 'ean13', 'barcode', 'gtin', 'upc', 'code-barres'],
  sku: ['sku', 'reference', 'ref', 'الرمز الداخلي', 'المرجع', 'code', 'code article', 'code produit', 'رمز المنتج', 'كود'],
  category: ['الصنف', 'الفئة', 'القسم', 'التصنيف', 'categorie', 'famille', 'rayon', 'category', 'groupe'],
  unit: ['الوحدة', 'unite', 'unit', 'uom'],
  unitsPerPack: ['عدد في الكرتون', 'قطع في الكرتون', 'colisage', 'pcb', 'conditionnement', 'units per pack', 'qty per carton', 'الكرتون'],
  price: ['السعر', 'سعر البيع', 'prix', 'prix vente', 'prix de vente', 'pv', 'price', 'selling price', 'pu', 'prix unitaire', 'prix ttc'],
  wholesalePrice: ['سعر الجملة', 'prix gros', 'prix de gros', 'wholesale', 'gros', 'wholesale price'],
  cost: ['سعر الشراء', 'تكلفة', 'التكلفة', 'prix achat', 'prix d achat', 'pa', 'cost', 'purchase price', 'cout', 'cout d achat', 'prix ht'],
  taxPercent: ['tva', 'الضريبة', 'tax', 'taxe', 'tva %', 'ر ق م'],
  minStock: ['الحد الادنى', 'stock min', 'stock minimum', 'min', 'seuil', 'seuil d alerte', 'minimum', 'alerte'],
  stock: ['الكمية', 'المخزون', 'الرصيد', 'stock', 'quantite', 'qte', 'qty', 'quantity', 'stock initial'],
  expiryDate: ['تاريخ الانتهاء', 'الصلاحية', 'تاريخ الصلاحية', 'dlc', 'ddm', 'date peremption', 'expiry', 'expiration', 'exp', 'date expiration'],
  quickPick: ['مفضل', 'اختصار', 'favori', 'quick', 'raccourci'],
};

/** More specific fields first, so "prix achat" is claimed by cost before "prix" reaches price. */
const MATCH_ORDER: ImportField[] = [
  'wholesalePrice', 'cost', 'unitsPerPack', 'minStock', 'expiryDate', 'taxPercent', 'barcode', 'sku', 'category', 'unit',
  'quickPick', 'price', 'stock', 'nameAr', 'nameFr',
];

/** Guesses the column of each field from the header text (Arabic, French, English). */
export function suggestMapping(headers: readonly string[], sampleRows: readonly (readonly string[])[] = []): ImportMapping {
  const normalized = headers.map((h) => normalizeSearch(h));
  const used = new Set<number>();
  const mapping: ImportMapping = {};

  const claim = (field: ImportField, predicate: (header: string) => boolean): boolean => {
    const index = normalized.findIndex((h, i) => !used.has(i) && h !== '' && predicate(h));
    if (index < 0) return false;
    mapping[field] = index;
    used.add(index);
    return true;
  };

  const synonyms = (field: ImportField): string[] => SYNONYMS[field].map((s) => normalizeSearch(s));

  // Pass 1: whole-header matches.
  for (const field of MATCH_ORDER) {
    const words = synonyms(field);
    claim(field, (h) => words.includes(h));
  }
  // Pass 2: the header merely contains a distinctive synonym ("prix achat ht", "الاسم (عربي)").
  for (const field of MATCH_ORDER) {
    if (mapping[field] !== undefined) continue;
    const words = synonyms(field).filter((w) => w.length >= 4);
    claim(field, (h) => words.some((w) => h.includes(w)));
  }

  // A lone name column: Arabic letters => Arabic name, otherwise French.
  const hasName = mapping.nameAr !== undefined || mapping.nameFr !== undefined;
  if (!hasName) {
    const textColumn = headers.findIndex((_, i) => !used.has(i) && sampleRows.some((r) => /\p{L}{3,}/u.test(r[i] ?? '')));
    if (textColumn >= 0) mapping[/[؀-ۿ]/.test(sampleRows.map((r) => r[textColumn] ?? '').join(' ')) ? 'nameAr' : 'nameFr'] = textColumn;
  }
  for (const field of IMPORT_FIELDS) if (mapping[field] === undefined) mapping[field] = null;
  return mapping;
}

/** Reads a CSV/TSV/XLSX file and stores it for the next steps. */
export function parseImportFile(sessions: ImportSessions, input: { fileName: string; bytes: Uint8Array }): ImportParseResult {
  if (input.bytes.byteLength === 0) throw new AppError('IMPORT_FAILED', 'the file is empty', { messageKey: 'import.error.empty' });
  if (input.bytes.byteLength > MAX_IMPORT_BYTES) throw new AppError('IMPORT_FAILED', 'file too large', { messageKey: 'import.error.too_large' });

  const name = input.fileName.slice(-120);
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
  let all: string[][];
  let allLines: number[];
  let format: 'csv' | 'xlsx';
  let truncated = false;

  if (ext === 'xlsx' || ext === 'xlsm') {
    const sheet = readXlsx(input.bytes);
    all = sheet.rows;
    allLines = sheet.lines;
    format = 'xlsx';
    truncated = sheet.truncated;
  } else if (ext === 'xls') {
    throw new AppError('IMPORT_FAILED', 'old .xls files are not supported', { messageKey: 'import.error.xls_unsupported' });
  } else if (ext === 'csv' || ext === 'txt' || ext === 'tsv') {
    const parsed = parseCsv(decodeText(input.bytes), { maxRows: MAX_IMPORT_ROWS + 1 });
    all = parsed.rows;
    allLines = parsed.lines;
    format = 'csv';
    truncated = parsed.truncated;
  } else {
    throw new AppError('IMPORT_FAILED', `unsupported file type ".${ext}"`, { messageKey: 'import.error.unsupported_type' });
  }

  if (all.length < 2) throw new AppError('IMPORT_FAILED', 'the file has no data rows', { messageKey: 'import.error.no_rows' });

  const width = Math.max(...all.map((r) => r.length));
  const headers = (all[0] ?? []).map((h, i) => h.trim() || `#${i + 1}`);
  while (headers.length < width) headers.push(`#${headers.length + 1}`);
  const rows = all.slice(1).map((r) => {
    const padded = r.map((c) => c.trim());
    while (padded.length < width) padded.push('');
    return padded;
  });
  const lines = allLines.slice(1);

  const warnings: string[] = [];
  if (truncated || rows.length > MAX_IMPORT_ROWS) warnings.push('import.warning.truncated');
  if (new Set(headers.map((h) => normalizeSearch(h))).size < headers.length) warnings.push('import.warning.duplicate_headers');
  if ((all[0] ?? []).every((h) => /^[\d.,\s]+$/.test(h))) warnings.push('import.warning.no_header');

  const kept = rows.slice(0, MAX_IMPORT_ROWS);
  const sample = kept.slice(0, SAMPLE_ROWS);
  const parseId = sessions.put({ fileName: name, format, headers, rows: kept, lines: lines.slice(0, MAX_IMPORT_ROWS), createdAt: Date.now() });
  return {
    parseId,
    fileName: name,
    format,
    headers,
    rowCount: kept.length,
    sample,
    suggestedMapping: suggestMapping(headers, kept.slice(0, 20)),
    truncated: truncated || rows.length > MAX_IMPORT_ROWS,
    warnings,
  };
}

// ── 2. Validation ───────────────────────────────────────────────────────────

const UNIT_WORDS_RAW: Record<string, UnitCode> = {
  piece: 'piece', pieces: 'piece', pce: 'piece', pcs: 'piece', pc: 'piece', u: 'piece', unite: 'piece', 'قطعة': 'piece', 'وحدة': 'piece', 'حبة': 'piece',
  kg: 'kg', kilo: 'kg', kilogramme: 'kg', 'كغ': 'kg', 'كلغ': 'kg', 'كيلو': 'kg', 'كيلوغرام': 'kg',
  g: 'g', gr: 'g', gramme: 'g', 'غ': 'g', 'غرام': 'g',
  l: 'liter', lt: 'liter', litre: 'liter', liter: 'liter', 'لتر': 'liter',
  ml: 'ml', 'مل': 'ml',
  pack: 'pack', paquet: 'pack', 'باكيت': 'pack', 'علبة': 'pack',
  carton: 'carton', colis: 'carton', 'كرتون': 'carton',
};

/** Keys are normalised exactly like the cell text (ta-marbuta, alef forms…), or "قطعة" would never match. */
const UNIT_WORDS: ReadonlyMap<string, UnitCode> = new Map(Object.entries(UNIT_WORDS_RAW).map(([word, unit]) => [normalizeSearch(word), unit]));

function parseUnit(text: string): UnitCode | null {
  const key = normalizeSearch(text);
  if (key === '') return 'piece';
  const direct = UNIT_WORDS.get(key);
  if (direct !== undefined) return direct;
  return (UNIT_CODES as readonly string[]).includes(key) ? (key as UnitCode) : null;
}

function parseBool(text: string): boolean | null {
  const key = normalizeSearch(text);
  if (key === '') return false;
  if (['1', 'true', 'yes', 'oui', 'x', 'نعم', 'y', 'o'].includes(key)) return true;
  if (['0', 'false', 'no', 'non', 'لا', 'n'].includes(key)) return false;
  return null;
}

/** Money in a cell, in centimes. Long float tails from Excel formulas (0.30000000000000004) are rounded. */
export function parseMoneyCell(text: string): number | null {
  const stripped = text.replace(/\s*(?:da|dzd|دج|د\.ج)\s*$/i, '').trim();
  const direct = parseMoney(stripped);
  if (direct !== null) return direct;
  if (/^-?\d+\.\d{6,}$/.test(stripped)) {
    const value = Math.round(Number(stripped) * 100);
    return Number.isSafeInteger(value) ? value : null;
  }
  return null;
}

/** Dates as people write them in Algeria (day first), ISO, or an Excel serial number. */
export function parseDateCell(text: string): string | null {
  const t = text.trim();
  if (t === '') return null;
  let y: number;
  let m: number;
  let d: number;
  let match: RegExpExecArray | null;
  if ((match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t)) !== null) {
    [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else if ((match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t)) !== null) {
    [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else if (/^\d{5}(\.\d+)?$/.test(t)) {
    const serial = Math.floor(Number(t));
    if (serial < 36_526 || serial > 73_050) return null; // 2000..2099
    const date = new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000);
    return date.toISOString().slice(0, 10);
  } else {
    return null;
  }
  const iso = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const check = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== iso || y < 2000 || y > 2100) return null;
  return iso;
}

interface Resolved {
  line: number;
  status: ImportRowStatus;
  nameAr: string;
  nameFr: string | null;
  barcodes: { barcode: string; pack: number }[];
  sku: string | null;
  categoryName: string | null;
  unit: UnitCode;
  unitsPerPack: number | null;
  priceCentimes: number | null;
  wholesaleCentimes: number | null;
  costCentimes: number | null;
  taxBp: number | null;
  minStockThousandths: number | null;
  stockThousandths: number | null;
  expiryDate: string | null;
  quickPick: boolean | null;
  /** The existing product this row updates, when it matched one. */
  existingId: string | null;
  issues: ImportRowIssue[];
  warnings: ImportRowIssue[];
}

interface Plan {
  rows: Resolved[];
  counts: ImportPreview['counts'];
  newCategoryNames: string[];
}

function issue(code: string, field: ImportField | null, detail?: string): ImportRowIssue {
  return detail === undefined ? { code, field, detail: undefined } : { code, field, detail };
}

function validateMapping(mapping: ImportMapping, width: number): void {
  const used = new Map<number, ImportField>();
  for (const field of IMPORT_FIELDS) {
    const column = mapping[field];
    if (column === null || column === undefined) continue;
    if (!Number.isInteger(column) || column < 0 || column >= width) {
      throw new AppError('VALIDATION', `bad column for ${field}`, { messageKey: 'import.error.bad_mapping' });
    }
    if (used.has(column)) throw new AppError('VALIDATION', 'a column is mapped twice', { messageKey: 'import.error.column_twice', details: { field, other: used.get(column) } });
    used.set(column, field);
  }
  if ((mapping.nameAr ?? null) === null && (mapping.nameFr ?? null) === null) {
    throw new AppError('VALIDATION', 'a name column is required', { messageKey: 'import.error.name_column_required' });
  }
}

/** Turns the file + mapping + options into a row-by-row plan. Pure with respect to the database (reads only). */
export function planImport(ctx: AppContext, file: ParsedFile, mapping: ImportMapping, options: ImportOptions): Plan {
  const storeId = requireStoreId(ctx);
  validateMapping(mapping, file.headers.length);

  const barcodeOwner = new Map<string, string>();
  for (const r of ctx.db
    .prepare<[string], { barcode: string; product_id: string }>(
      `SELECT b.barcode, b.product_id FROM product_barcodes b JOIN products p ON p.id = b.product_id
        WHERE b.store_id = ? AND b.deleted_at IS NULL AND p.deleted_at IS NULL`,
    )
    .all(storeId)) barcodeOwner.set(r.barcode, r.product_id);
  const skuOwner = new Map<string, string>();
  for (const r of ctx.db
    .prepare<[string], { sku: string; id: string }>('SELECT sku, id FROM products WHERE store_id = ? AND sku IS NOT NULL AND deleted_at IS NULL')
    .all(storeId)) skuOwner.set(r.sku, r.id);
  const knownCategories = new Set<string>();
  for (const c of listCategories(ctx)) {
    knownCategories.add(normalizeSearch(c.nameAr));
    if (c.nameFr !== null) knownCategories.add(normalizeSearch(c.nameFr));
  }

  const cell = (row: string[], field: ImportField): string => {
    const column = mapping[field];
    return column === null || column === undefined ? '' : (row[column] ?? '').trim();
  };
  const seenBarcode = new Map<string, number>();
  const seenSku = new Map<string, number>();
  const newCategories = new Map<string, string>();
  const rows: Resolved[] = [];
  const counts: ImportPreview['counts'] = { new: 0, update: 0, skip: 0, error: 0, total: 0, newCategories: 0, withWarnings: 0 };

  file.rows.forEach((raw, index) => {
    const line = file.lines[index] ?? index + 2;
    const r: Resolved = {
      line, status: 'new', nameAr: '', nameFr: null, barcodes: [], sku: null, categoryName: null, unit: 'piece', unitsPerPack: null,
      priceCentimes: null, wholesaleCentimes: null, costCentimes: null, taxBp: null, minStockThousandths: null, stockThousandths: null,
      expiryDate: null, quickPick: null, existingId: null, issues: [], warnings: [],
    };
    const fail = (code: string, field: ImportField | null, detail?: string): void => void r.issues.push(issue(code, field, detail));
    const warn = (code: string, field: ImportField | null, detail?: string): void => void r.warnings.push(issue(code, field, detail));

    // Names
    const rawAr = cell(raw, 'nameAr');
    const rawFr = cell(raw, 'nameFr');
    r.nameAr = (rawAr || rawFr).replace(/\s+/g, ' ');
    r.nameFr = rawFr !== '' && rawAr !== '' ? rawFr.replace(/\s+/g, ' ') : null;
    if (r.nameAr === '') fail('name_missing', 'nameAr');
    else if (Array.from(r.nameAr).length > 120 || Array.from(r.nameFr ?? '').length > 120) fail('name_too_long', 'nameAr');

    // Barcodes: several may share a cell, separated by | or ;
    const barcodeText = cell(raw, 'barcode');
    if (barcodeText !== '') {
      for (const part of barcodeText.split(/[|\n]/)) {
        const code = cleanBarcode(part);
        if (code === '') continue;
        if (looksLikeExcelDamage(code)) {
          fail('barcode_excel_damage', 'barcode', part.trim());
          continue;
        }
        if (!isStorableBarcode(code)) {
          fail('barcode_invalid', 'barcode', part.trim());
          continue;
        }
        if (r.barcodes.some((b) => b.barcode === code)) continue;
        r.barcodes.push({ barcode: code, pack: 1000 });
        if (/^\d{8,14}$/.test(code) && !hasValidGs1Checksum(code)) {
          warn('barcode_checksum', 'barcode', code);
        }
      }
    }

    // SKU
    const sku = cell(raw, 'sku');
    if (sku !== '') {
      if (/[\s%_\\]/.test(sku) || sku.length > 40) fail('sku_invalid', 'sku', sku);
      else r.sku = sku;
    }

    // Category
    const category = cell(raw, 'category');
    if (category !== '') {
      r.categoryName = category.replace(/\s+/g, ' ').slice(0, 60);
      const key = normalizeSearch(r.categoryName);
      if (!knownCategories.has(key)) {
        if (options.createCategories) newCategories.set(key, r.categoryName);
        else warn('category_unknown', 'category', r.categoryName);
      }
    }

    // Unit
    const unit = parseUnit(cell(raw, 'unit'));
    if (unit === null) fail('unit_unknown', 'unit', cell(raw, 'unit'));
    else r.unit = unit;

    const unitsPerPack = cell(raw, 'unitsPerPack');
    if (unitsPerPack !== '') {
      const n = Number(unitsPerPack.replace(',', '.'));
      if (!Number.isInteger(n) || n < 1 || n > 100_000) fail('number_invalid', 'unitsPerPack', unitsPerPack);
      else r.unitsPerPack = n;
    }

    // Money
    const money = (field: 'price' | 'wholesalePrice' | 'cost', set: (v: number) => void): void => {
      const text = cell(raw, field);
      if (text === '') return;
      const v = parseMoneyCell(text);
      if (v === null || v < 0 || v > 10_000_000_000) fail('money_invalid', field, text);
      else set(v);
    };
    money('price', (v) => (r.priceCentimes = v));
    money('wholesalePrice', (v) => (r.wholesaleCentimes = v));
    money('cost', (v) => (r.costCentimes = v));
    if (r.priceCentimes !== null && r.costCentimes !== null && r.costCentimes > r.priceCentimes) warn('cost_above_price', 'cost');

    // Tax
    const tax = cell(raw, 'taxPercent');
    if (tax !== '') {
      const n = Number(tax.replace('%', '').replace(',', '.').trim());
      if (!Number.isFinite(n) || n < 0 || n > 100) fail('number_invalid', 'taxPercent', tax);
      else r.taxBp = Math.round(n * 100);
    }

    // Quantities
    const qty = (field: 'minStock' | 'stock', set: (v: number) => void): void => {
      const text = cell(raw, field);
      if (text === '') return;
      const v = parseQty(text);
      if (v === null || v < 0 || v > 1_000_000_000) fail('qty_invalid', field, text);
      else if (!isFractionalUnit(r.unit) && v % 1000 !== 0) fail('qty_not_whole', field, text);
      else set(v);
    };
    qty('minStock', (v) => (r.minStockThousandths = v));
    qty('stock', (v) => (r.stockThousandths = v));

    // Expiry
    const expiry = cell(raw, 'expiryDate');
    if (expiry !== '') {
      const iso = parseDateCell(expiry);
      if (iso === null) fail('date_invalid', 'expiryDate', expiry);
      else r.expiryDate = iso;
      if ((r.stockThousandths ?? 0) === 0) warn('expiry_without_stock', 'expiryDate');
    }

    // Quick pick
    const quick = cell(raw, 'quickPick');
    if (quick !== '') {
      const b = parseBool(quick);
      if (b === null) fail('bool_invalid', 'quickPick', quick);
      else r.quickPick = b;
    }

    // Duplicates inside the file
    for (const b of r.barcodes) {
      const first = seenBarcode.get(b.barcode);
      if (first !== undefined) fail('barcode_duplicate_in_file', 'barcode', `${b.barcode} (line ${first})`);
      else seenBarcode.set(b.barcode, line);
    }
    if (r.sku !== null) {
      const first = seenSku.get(r.sku);
      if (first !== undefined) fail('sku_duplicate_in_file', 'sku', `${r.sku} (line ${first})`);
      else seenSku.set(r.sku, line);
    }

    // Match an existing product: by barcode, then by SKU.
    const owners = new Set<string>();
    for (const b of r.barcodes) {
      const owner = barcodeOwner.get(b.barcode);
      if (owner !== undefined) owners.add(owner);
    }
    const skuHit = r.sku === null ? undefined : skuOwner.get(r.sku);
    if (owners.size > 1) fail('barcode_conflict', 'barcode');
    else if (owners.size === 1) {
      r.existingId = [...owners][0] ?? null;
      if (skuHit !== undefined && skuHit !== r.existingId) fail('sku_conflict', 'sku', r.sku ?? '');
    } else if (skuHit !== undefined) {
      r.existingId = skuHit;
    }
    if (r.existingId !== null) {
      for (const b of r.barcodes) {
        const owner = barcodeOwner.get(b.barcode);
        if (owner !== undefined && owner !== r.existingId) fail('barcode_conflict', 'barcode', b.barcode);
      }
    }

    // A new product needs a price; an update may leave it alone.
    if (r.existingId === null && r.priceCentimes === null && !r.issues.some((i) => i.field === 'price')) fail('price_missing', 'price');
    if (r.existingId === null && r.priceCentimes === 0) fail('price_missing', 'price');

    r.status = r.issues.length > 0 ? 'error' : r.existingId === null ? 'new' : options.existing === 'update' ? 'update' : 'skip';
    counts[r.status] += 1;
    counts.total += 1;
    if (r.warnings.length > 0) counts.withWarnings += 1;
    rows.push(r);
  });

  counts.newCategories = newCategories.size;
  return { rows, counts, newCategoryNames: [...newCategories.values()] };
}

function toRowResult(r: Resolved): ImportRowResult {
  return { line: r.line, status: r.status, nameAr: r.nameAr, barcode: r.barcodes[0]?.barcode ?? null, issues: r.issues, warnings: r.warnings };
}

/** Step 2: what WOULD happen. Writes nothing. */
export function previewImport(ctx: AppContext, sessions: ImportSessions, input: { parseId: string; mapping: ImportMapping; options: ImportOptions }): ImportPreview {
  const file = sessions.get(input.parseId);
  const plan = planImport(ctx, file, input.mapping, input.options);
  const errors = plan.rows.filter((r) => r.status === 'error');
  return {
    parseId: input.parseId,
    counts: plan.counts,
    rows: plan.rows.slice(0, PREVIEW_ROWS).map(toRowResult),
    errorRows: errors.slice(0, MAX_ERROR_ROWS).map(toRowResult),
    errorsTruncated: errors.length > MAX_ERROR_ROWS,
  };
}

// ── 3. Commit ───────────────────────────────────────────────────────────────

/** Step 3: applies every valid row in one transaction. Rows with errors are skipped. */
export function commitImport(
  ctx: AppContext,
  sessions: ImportSessions,
  input: { parseId: string; mapping: ImportMapping; options: ImportOptions },
  actor: Actor,
  rights: { canEditPrice: boolean },
): ImportCommitResult {
  const storeId = requireStoreId(ctx);
  const started = Date.now();
  const file = sessions.get(input.parseId);

  const result = withTransaction(ctx.db, () => {
    // Plan INSIDE the transaction: the database cannot change between checking and writing.
    const plan = planImport(ctx, file, input.mapping, input.options);
    const now = ctx.now();
    const out: ImportCommitResult = { created: 0, updated: 0, skipped: plan.counts.skip, errors: plan.counts.error, categoriesCreated: 0, openingMovements: 0, durationMs: 0 };

    const categoryId = new Map<string, string>();
    for (const c of listCategories(ctx)) {
      categoryId.set(normalizeSearch(c.nameAr), c.id);
      if (c.nameFr !== null) categoryId.set(normalizeSearch(c.nameFr), c.id);
    }
    for (const name of plan.newCategoryNames) {
      const created = saveCategory(ctx, { nameAr: name }, actor);
      categoryId.set(normalizeSearch(name), created.id);
      out.categoriesCreated += 1;
    }
    const categoryOf = (name: string | null): string | null => (name === null ? null : (categoryId.get(normalizeSearch(name)) ?? null));

    for (const r of plan.rows) {
      if (r.status === 'new') {
        const p = cleanProductInput({
          sku: r.sku,
          nameAr: r.nameAr,
          nameFr: r.nameFr,
          categoryId: categoryOf(r.categoryName),
          unit: r.unit,
          unitsPerPack: r.unitsPerPack ?? 1,
          priceCentimes: r.priceCentimes ?? 0,
          wholesalePriceCentimes: r.wholesaleCentimes,
          costCentimes: r.costCentimes ?? 0,
          taxBp: r.taxBp ?? 0,
          minStockThousandths: r.minStockThousandths ?? 0,
          isQuickPick: r.quickPick ?? false,
        });
        const id = uuidv7();
        insertProductCore(ctx, storeId, id, p, cleanBarcodes(r.barcodes.map((b) => ({ barcode: b.barcode }))), now);
        out.created += 1;
        if ((r.stockThousandths ?? 0) > 0) {
          receiveStock(
            ctx,
            { productId: id, qtyThousandths: r.stockThousandths as number, unitCostCentimes: p.costCentimes, expiryDate: r.expiryDate, type: 'opening', reason: 'import', quiet: true },
            actor,
          );
          out.openingMovements += 1;
        }
      } else if (r.status === 'update' && r.existingId !== null) {
        const existingBarcodes = ctx.db
          .prepare<[string], { barcode: string; pack_qty_thousandths: number }>('SELECT barcode, pack_qty_thousandths FROM product_barcodes WHERE product_id = ? AND deleted_at IS NULL ORDER BY is_primary DESC, created_at')
          .all(r.existingId)
          .map((b) => ({ barcode: b.barcode, packQtyThousandths: b.pack_qty_thousandths }));
        const merged = [...existingBarcodes];
        for (const b of r.barcodes) if (!merged.some((m) => m.barcode === b.barcode)) merged.push({ barcode: b.barcode, packQtyThousandths: b.pack });

        const patch: Parameters<typeof updateProduct>[2] = { nameAr: r.nameAr };
        if (r.nameFr !== null) patch.nameFr = r.nameFr;
        if (r.categoryName !== null) patch.categoryId = categoryOf(r.categoryName);
        if (r.sku !== null) patch.sku = r.sku;
        if (r.unitsPerPack !== null) patch.unitsPerPack = r.unitsPerPack;
        if (r.taxBp !== null) patch.taxBp = r.taxBp;
        if (r.minStockThousandths !== null) patch.minStockThousandths = r.minStockThousandths;
        if (r.quickPick !== null) patch.isQuickPick = r.quickPick;
        if (r.priceCentimes !== null) patch.priceCentimes = r.priceCentimes;
        if (r.wholesaleCentimes !== null) patch.wholesalePriceCentimes = r.wholesaleCentimes;
        if (r.costCentimes !== null) patch.costCentimes = r.costCentimes;
        if (merged.length > existingBarcodes.length) patch.barcodes = merged;
        updateProduct(ctx, r.existingId, patch, { actor, canEditPrice: rights.canEditPrice });
        out.updated += 1;

        if (input.options.adjustExistingStock && r.stockThousandths !== null && stockOf(ctx, r.existingId) !== r.stockThousandths) {
          adjustStock(ctx, { productId: r.existingId, newQtyThousandths: r.stockThousandths, reason: 'count_correction', note: 'import' }, actor);
          out.openingMovements += 1;
        }
      }
    }

    writeAudit(ctx, {
      action: AUDIT_ACTIONS.productsImported,
      userId: actor.userId,
      userName: actor.userName,
      metadata: { file: file.fileName, format: file.format, ...out, options: input.options },
    });
    return out;
  });

  sessions.drop(input.parseId);
  return { ...result, durationMs: Date.now() - started };
}

/** The CSV the shopkeeper downloads, fills in, and imports. One example row per kind of product. */
export function importTemplateRows(): string[][] {
  return [
    ['الباركود', 'الاسم', 'Désignation', 'الصنف', 'الوحدة', 'السعر', 'سعر الشراء', 'سعر الجملة', 'TVA %', 'الكمية', 'الحد الأدنى', 'تاريخ الانتهاء', 'مفضل'],
    ['6130000000012', 'حليب كامل الدسم 1 لتر', 'Lait entier 1L', 'ألبان', 'قطعة', '140', '110', '128', '9', '24', '6', '30/09/2026', ''],
    ['6130000000029', 'سكر أبيض', 'Sucre blanc', 'مواد أساسية', 'كغ', '95.50', '80', '', '0', '50.5', '10', '', 'نعم'],
  ];
}
