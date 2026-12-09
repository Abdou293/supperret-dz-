/**
 * Catalogue and stock shapes shared by the main process and the renderer.
 * TYPES AND CONSTANTS ONLY — no logic, so every bundle can import it.
 */

import type { UnitCode } from './quantity.js';
import type { MovementType } from './types.js';

export interface Category {
  id: string;
  nameAr: string;
  nameFr: string | null;
  sortOrder: number;
  color: string | null;
  /** Active products in the category (list screens only). */
  productCount: number;
}

export interface ProductBarcode {
  id: string;
  barcode: string;
  isPrimary: boolean;
  /** Base units one scan sells, in thousandths (a carton of 12 -> 12000). */
  packQtyThousandths: number;
}

/**
 * A product as listed and searched. Cost fields are `null` when the signed-in
 * user lacks `product.view_cost` — the main process strips them, the UI never
 * has to remember to hide them.
 */
export interface ProductListItem {
  id: string;
  sku: string | null;
  nameAr: string;
  nameFr: string | null;
  categoryId: string | null;
  unit: UnitCode;
  unitsPerPack: number;
  priceCentimes: number;
  wholesalePriceCentimes: number | null;
  costCentimes: number | null;
  avgCostCentimes: number | null;
  taxBp: number;
  minStockThousandths: number;
  trackStock: boolean;
  active: boolean;
  isQuickPick: boolean;
  primaryBarcode: string | null;
  /** Cached quantity — always rebuildable from `stock_movements`. */
  stockThousandths: number;
}

export interface ProductDetail extends ProductListItem {
  barcodes: ProductBarcode[];
  note: string | null;
  quickPickOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface BarcodeInput {
  barcode: string;
  /** Defaults to 1 unit (1000). */
  packQtyThousandths?: number;
}

/** Fields a product form can set. Money in centimes, quantities in thousandths. */
export interface ProductInput {
  sku?: string | null;
  nameAr: string;
  nameFr?: string | null;
  categoryId?: string | null;
  unit?: UnitCode;
  unitsPerPack?: number;
  priceCentimes: number;
  wholesalePriceCentimes?: number | null;
  costCentimes?: number;
  taxBp?: number;
  minStockThousandths?: number;
  trackStock?: boolean;
  isQuickPick?: boolean;
  quickPickOrder?: number;
  note?: string | null;
  barcodes?: BarcodeInput[];
}

export interface OpeningStockInput {
  qtyThousandths: number;
  batchCode?: string | null;
  /** 'YYYY-MM-DD' */
  expiryDate?: string | null;
}

/** A partial edit: omitted fields keep their value. `active: false` hides the product from the till. */
export interface ProductPatch extends Partial<ProductInput> {
  active?: boolean;
}

/** What a scan resolves to: the product plus how many base units this barcode sells. */
export interface BarcodeHit {
  product: ProductListItem;
  barcode: string;
  /** Base units this scan sells, in thousandths (a carton barcode sells 12 000). */
  packQtyThousandths: number;
}

export const PRODUCT_SORTS = ['name', 'price', 'stock', 'updated', 'category'] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

export interface ProductFilter {
  query?: string;
  categoryId?: string | null;
  /** 'all' (default) | only active | only inactive */
  status?: 'all' | 'active' | 'inactive';
  stock?: 'all' | 'low' | 'out' | 'negative' | 'in_stock';
  sort?: ProductSort;
  descending?: boolean;
  limit?: number;
  offset?: number;
}

export interface ProductPage {
  items: ProductListItem[];
  total: number;
}

export interface StockMovementView {
  id: string;
  movementType: MovementType;
  qtyThousandths: number;
  /** Quantity on hand right after this movement (running balance). */
  balanceThousandths: number;
  unitCostCentimes: number | null;
  reason: string | null;
  userName: string | null;
  batchCode: string | null;
  expiryDate: string | null;
  refTable: string | null;
  refId: string | null;
  occurredAt: string;
}

export interface BatchView {
  id: string;
  batchCode: string | null;
  expiryDate: string | null;
  qtyThousandths: number;
  costCentimes: number | null;
  receivedAt: string;
}

export interface StockCard {
  product: ProductDetail;
  balanceThousandths: number;
  batches: BatchView[];
  movements: StockMovementView[];
  totalMovements: number;
}

export type StockAlertKind = 'expired' | 'expiring' | 'negative' | 'out' | 'low';

export interface StockAlert {
  kind: StockAlertKind;
  productId: string;
  nameAr: string;
  nameFr: string | null;
  unit: UnitCode;
  stockThousandths: number;
  minStockThousandths: number;
  /** For expiry alerts. */
  batchId: string | null;
  batchCode: string | null;
  expiryDate: string | null;
  batchQtyThousandths: number | null;
  /** Whole days until expiry (negative = already expired). */
  daysToExpiry: number | null;
}

export interface StockAlertSummary {
  alerts: StockAlert[];
  counts: Record<StockAlertKind, number>;
}

export interface ReceiveStockInput {
  productId: string;
  qtyThousandths: number;
  unitCostCentimes?: number;
  batchCode?: string | null;
  expiryDate?: string | null;
  reason?: string | null;
}

export const ADJUSTMENT_REASONS = ['count_correction', 'found', 'lost', 'theft', 'damaged', 'other'] as const;
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];

export const WASTE_REASONS = ['expired', 'damaged', 'spoiled', 'broken', 'other'] as const;
export type WasteReason = (typeof WASTE_REASONS)[number];

export interface AdjustStockInput {
  productId: string;
  /** Signed change in thousandths; EXACTLY ONE of `deltaThousandths` / `newQtyThousandths`. */
  deltaThousandths?: number;
  /** "The shelf really holds this much" — the service computes the delta. */
  newQtyThousandths?: number;
  reason: AdjustmentReason;
  note?: string | null;
  batchId?: string | null;
}

export interface WasteInput {
  productId: string;
  /** Positive quantity thrown away. */
  qtyThousandths: number;
  reason: WasteReason;
  note?: string | null;
  batchId?: string | null;
}

// ── Stock-take ──────────────────────────────────────────────────────────────

export interface StocktakeSummary {
  id: string;
  label: string | null;
  status: 'open' | 'applied' | 'cancelled';
  startedAt: string;
  appliedAt: string | null;
  countedLines: number;
  varianceLines: number;
  /** Net variance value at cost; `null` without `product.view_cost`. */
  varianceValueCentimes: number | null;
}

export interface StocktakeLineView {
  id: string;
  productId: string;
  nameAr: string;
  nameFr: string | null;
  unit: UnitCode;
  systemQtyThousandths: number;
  countedQtyThousandths: number | null;
  varianceThousandths: number | null;
  varianceValueCentimes: number | null;
  note: string | null;
}

export interface StocktakeDetail extends StocktakeSummary {
  lines: StocktakeLineView[];
}

// ── Import ──────────────────────────────────────────────────────────────────

export const IMPORT_FIELDS = [
  'nameAr',
  'nameFr',
  'barcode',
  'sku',
  'category',
  'unit',
  'unitsPerPack',
  'price',
  'wholesalePrice',
  'cost',
  'taxPercent',
  'minStock',
  'stock',
  'expiryDate',
  'quickPick',
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

/** Which file column feeds each product field (`null` = not imported). */
export type ImportMapping = Partial<Record<ImportField, number | null>>;

export interface ImportParseResult {
  /** Handle for the parsed file, valid until it is committed or the app closes. */
  parseId: string;
  fileName: string;
  format: 'csv' | 'xlsx';
  headers: string[];
  rowCount: number;
  /** First rows as text, for the mapping screen. */
  sample: string[][];
  suggestedMapping: ImportMapping;
  truncated: boolean;
  warnings: string[];
}

export interface ImportOptions {
  /** What to do when a row matches an existing product (by barcode, then SKU). */
  existing: 'skip' | 'update';
  /** With `update`: also bring existing stock to the file's `stock` column. */
  adjustExistingStock: boolean;
  /** Create categories named in the file that do not exist yet. */
  createCategories: boolean;
}

export type ImportRowStatus = 'new' | 'update' | 'skip' | 'error';

export interface ImportRowIssue {
  /** Stable code the UI turns into a sentence (`import.issue.<code>`). */
  code: string;
  field: ImportField | null;
  detail?: string;
}

export interface ImportRowResult {
  /** 1-based row number in the file, header included — what Excel shows. */
  line: number;
  status: ImportRowStatus;
  nameAr: string;
  barcode: string | null;
  issues: ImportRowIssue[];
  /** Warnings never block the row. */
  warnings: ImportRowIssue[];
}

export interface ImportPreview {
  parseId: string;
  counts: Record<ImportRowStatus, number> & { total: number; newCategories: number; withWarnings: number };
  /** First rows with a problem, then a sample of good ones — capped for the UI. */
  rows: ImportRowResult[];
  errorRows: ImportRowResult[];
  /** True when `errorRows` was cut at its cap. */
  errorsTruncated: boolean;
}

export interface ImportCommitResult {
  created: number;
  updated: number;
  skipped: number;
  errors: number;
  categoriesCreated: number;
  openingMovements: number;
  durationMs: number;
}
