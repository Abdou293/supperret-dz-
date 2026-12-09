import {
  AppError,
  isFractionalUnit,
  normalizeSearch,
  stripArabicArticle,
  type BarcodeHit,
  type ProductBarcode,
  type ProductDetail,
  type ProductFilter,
  type ProductListItem,
  type ProductPage,
  type UnitCode,
} from '@grocerypos/shared';
import type { SqliteDb } from '../db/connection.js';
import { requireStoreId, type AppContext } from './context.js';

/**
 * Read-only product queries: lookup, barcode scan, search and filtered lists.
 *
 * SEARCH DESIGN (20 000 products in < 100 ms, spec §4.1):
 * every product has one row per word in `product_search_tokens`, indexed on
 * (store_id, token, product_id). A query word becomes a RANGE SCAN
 * `token >= 'حلي' AND token < 'حلي￿'`, which is index-only and
 * independent of how many products exist. The longest word drives the scan
 * (it is the most selective) and the remaining words are `EXISTS` probes on the
 * primary key. `LIKE '%…%'` would read every row and cannot use an index.
 */

interface ProductRow {
  id: string;
  sku: string | null;
  name_ar: string;
  name_fr: string | null;
  category_id: string | null;
  unit: UnitCode;
  units_per_pack: number;
  price_centimes: number;
  wholesale_price_centimes: number | null;
  cost_centimes: number;
  avg_cost_centimes: number;
  tax_bp: number;
  min_stock_thousandths: number;
  track_stock: number;
  active: number;
  is_quick_pick: number;
  quick_pick_order: number;
  note: string | null;
  created_at: string;
  updated_at: string;
  stock: number;
  primary_barcode: string | null;
}

const SELECT_COLUMNS = `
  p.id, p.sku, p.name_ar, p.name_fr, p.category_id, p.unit, p.units_per_pack, p.price_centimes,
  p.wholesale_price_centimes, p.cost_centimes, p.avg_cost_centimes, p.tax_bp, p.min_stock_thousandths,
  p.track_stock, p.active, p.is_quick_pick, p.quick_pick_order, p.note, p.created_at, p.updated_at,
  COALESCE(ps.qty_thousandths, 0) AS stock,
  (SELECT b.barcode FROM product_barcodes b
    WHERE b.product_id = p.id AND b.deleted_at IS NULL
    ORDER BY b.is_primary DESC, b.created_at, b.id LIMIT 1) AS primary_barcode`;

export function mapListItem(r: ProductRow, canViewCost: boolean): ProductListItem {
  return {
    id: r.id,
    sku: r.sku,
    nameAr: r.name_ar,
    nameFr: r.name_fr,
    categoryId: r.category_id,
    unit: r.unit,
    unitsPerPack: r.units_per_pack,
    priceCentimes: r.price_centimes,
    wholesalePriceCentimes: r.wholesale_price_centimes,
    costCentimes: canViewCost ? r.cost_centimes : null,
    avgCostCentimes: canViewCost ? r.avg_cost_centimes : null,
    taxBp: r.tax_bp,
    minStockThousandths: r.min_stock_thousandths,
    trackStock: r.track_stock === 1,
    active: r.active === 1,
    isQuickPick: r.is_quick_pick === 1,
    primaryBarcode: r.primary_barcode,
    stockThousandths: r.stock,
  };
}

export function barcodesOf(db: SqliteDb, productId: string): ProductBarcode[] {
  return db
    .prepare<[string], { id: string; barcode: string; is_primary: number; pack_qty_thousandths: number }>(
      `SELECT id, barcode, is_primary, pack_qty_thousandths
         FROM product_barcodes WHERE product_id = ? AND deleted_at IS NULL
        ORDER BY is_primary DESC, created_at, id`,
    )
    .all(productId)
    .map((b) => ({ id: b.id, barcode: b.barcode, isPrimary: b.is_primary === 1, packQtyThousandths: b.pack_qty_thousandths }));
}

/** One product with its barcodes. Cost fields are `null` unless `canViewCost`. */
export function getProduct(ctx: AppContext, id: string, canViewCost: boolean): ProductDetail {
  const storeId = requireStoreId(ctx);
  const row = ctx.db
    .prepare<[string, string], ProductRow>(
      `SELECT ${SELECT_COLUMNS}
         FROM products p LEFT JOIN product_stock ps ON ps.product_id = p.id
        WHERE p.id = ? AND p.store_id = ? AND p.deleted_at IS NULL`,
    )
    .get(id, storeId);
  if (row === undefined) throw AppError.notFound('Product', id);
  return {
    ...mapListItem(row, canViewCost),
    barcodes: barcodesOf(ctx.db, id),
    note: row.note,
    quickPickOrder: row.quick_pick_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export type { BarcodeHit };

/** The scanner path: exact barcode -> product. Inactive products are returned too (the till decides). */
export function findByBarcode(ctx: AppContext, barcode: string, canViewCost: boolean): BarcodeHit | null {
  const storeId = requireStoreId(ctx);
  const hit = ctx.db
    .prepare<[string, string], { product_id: string; barcode: string; pack_qty_thousandths: number }>(
      `SELECT product_id, barcode, pack_qty_thousandths FROM product_barcodes
        WHERE store_id = ? AND barcode = ? AND deleted_at IS NULL`,
    )
    .get(storeId, barcode);
  if (hit === undefined) return null;
  const row = ctx.db
    .prepare<[string], ProductRow>(
      `SELECT ${SELECT_COLUMNS}
         FROM products p LEFT JOIN product_stock ps ON ps.product_id = p.id
        WHERE p.id = ? AND p.deleted_at IS NULL`,
    )
    .get(hit.product_id);
  if (row === undefined) return null;
  return { product: mapListItem(row, canViewCost), barcode: hit.barcode, packQtyThousandths: hit.pack_qty_thousandths };
}

/** Upper bound for a prefix range scan on normalised text. */
function prefixUpper(prefix: string): string {
  return `${prefix}￿`;
}

export interface SearchOptions {
  limit?: number;
  includeInactive?: boolean;
  categoryId?: string | null;
  canViewCost: boolean;
}

/**
 * The cashier's search box. Matches (in order of preference):
 *  1. an exact barcode,
 *  2. every typed word as the START of a word in the Arabic/French name or SKU,
 *  3. a barcode that starts with the digits typed.
 */
export function searchProducts(ctx: AppContext, query: string, options: SearchOptions): ProductListItem[] {
  const storeId = requireStoreId(ctx);
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 200);
  const normalized = normalizeSearch(query);
  if (normalized === '') return [];
  const tokens = normalized.split(' ').slice(0, 6).map(stripArabicArticle);

  const seen = new Set<string>();
  const out: ProductListItem[] = [];
  const push = (rows: ProductRow[]): void => {
    for (const r of rows) {
      if (seen.has(r.id) || out.length >= limit) continue;
      seen.add(r.id);
      out.push(mapListItem(r, options.canViewCost));
    }
  };

  const activeSql = options.includeInactive === true ? '' : 'AND p.active = 1';
  const categorySql = options.categoryId === undefined || options.categoryId === null ? '' : 'AND p.category_id = @category';

  // 1 + 3. Barcodes: only for code-looking queries (digits / letters+digits, 3+ chars).
  const compact = query.replace(/\s+/g, '').toUpperCase();
  if (/^[A-Z0-9._-]{3,48}$/.test(compact) && /\d/.test(compact)) {
    push(
      ctx.db
        .prepare<Record<string, string | number>, ProductRow>(
          `SELECT ${SELECT_COLUMNS}
             FROM product_barcodes b
             JOIN products p ON p.id = b.product_id
             LEFT JOIN product_stock ps ON ps.product_id = p.id
            WHERE b.store_id = @store AND b.deleted_at IS NULL AND p.deleted_at IS NULL ${activeSql} ${categorySql}
              AND b.barcode >= @lo AND b.barcode < @hi
            ORDER BY (b.barcode = @exact) DESC, b.barcode
            LIMIT @limit`,
        )
        .all({ store: storeId, lo: compact, hi: prefixUpper(compact), exact: compact, limit, category: options.categoryId ?? '' }),
    );
  }

  // 2. Words. The longest word drives the index scan; the rest are probes.
  if (out.length < limit) {
    const driver = tokens.reduce((best, t) => (t.length > best.length ? t : best), tokens[0] as string);
    const rest = tokens.filter((t, i) => !(t === driver && i === tokens.indexOf(driver)));
    const params: Record<string, string | number> = {
      store: storeId,
      lo: driver,
      hi: prefixUpper(driver),
      starts: `${tokens[0]}%`,
      limit,
      category: options.categoryId ?? '',
    };
    const probes = rest
      .map((t, i) => {
        params[`lo${i}`] = t;
        params[`hi${i}`] = prefixUpper(t);
        return `AND EXISTS (SELECT 1 FROM product_search_tokens x${i}
                             WHERE x${i}.product_id = p.id AND x${i}.token >= @lo${i} AND x${i}.token < @hi${i})`;
      })
      .join('\n');

    push(
      ctx.db
        .prepare<Record<string, string | number>, ProductRow>(
          `SELECT ${SELECT_COLUMNS}
             FROM product_search_tokens t
             JOIN products p ON p.id = t.product_id
             LEFT JOIN product_stock ps ON ps.product_id = p.id
            WHERE t.store_id = @store AND t.token >= @lo AND t.token < @hi
              AND p.deleted_at IS NULL ${activeSql} ${categorySql}
              ${probes}
            GROUP BY p.id
            ORDER BY (p.search_key LIKE @starts) DESC, length(p.search_key), p.name_ar
            LIMIT @limit`,
        )
        .all(params),
    );
  }
  return out;
}

const SORT_SQL: Record<string, string> = {
  name: 'p.search_key',
  price: 'p.price_centimes',
  stock: 'COALESCE(ps.qty_thousandths, 0)',
  updated: 'p.updated_at',
  category: 'p.category_id',
};

/** The products screen: filters, sorting and paging in one query. */
export function listProducts(ctx: AppContext, filter: ProductFilter, canViewCost: boolean): ProductPage {
  const storeId = requireStoreId(ctx);
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 500);
  const offset = Math.max(filter.offset ?? 0, 0);
  const params: Record<string, string | number> = { store: storeId, limit, offset };
  const where: string[] = ['p.store_id = @store', 'p.deleted_at IS NULL'];

  if (filter.status === 'active') where.push('p.active = 1');
  if (filter.status === 'inactive') where.push('p.active = 0');
  if (filter.categoryId === null) where.push('p.category_id IS NULL');
  else if (filter.categoryId !== undefined) {
    where.push('p.category_id = @category');
    params.category = filter.categoryId;
  }

  const stockExpr = 'COALESCE(ps.qty_thousandths, 0)';
  switch (filter.stock) {
    case 'low':
      where.push(`p.track_stock = 1 AND p.min_stock_thousandths > 0 AND ${stockExpr} <= p.min_stock_thousandths AND ${stockExpr} > 0`);
      break;
    case 'out':
      where.push(`p.track_stock = 1 AND ${stockExpr} = 0`);
      break;
    case 'negative':
      where.push(`p.track_stock = 1 AND ${stockExpr} < 0`);
      break;
    case 'in_stock':
      where.push(`${stockExpr} > 0`);
      break;
    default:
      break;
  }

  const tokens =
    filter.query === undefined ? [] : normalizeSearch(filter.query).split(' ').filter((t) => t !== '').slice(0, 6).map(stripArabicArticle);
  tokens.forEach((t, i) => {
    params[`lo${i}`] = t;
    params[`hi${i}`] = prefixUpper(t);
    where.push(
      `(EXISTS (SELECT 1 FROM product_search_tokens x${i}
                 WHERE x${i}.product_id = p.id AND x${i}.token >= @lo${i} AND x${i}.token < @hi${i})
        OR EXISTS (SELECT 1 FROM product_barcodes bb
                    WHERE bb.product_id = p.id AND bb.deleted_at IS NULL AND bb.barcode >= @blo${i} AND bb.barcode < @bhi${i}))`,
    );
    params[`blo${i}`] = t.toUpperCase();
    params[`bhi${i}`] = prefixUpper(t.toUpperCase());
  });

  const orderColumn = SORT_SQL[filter.sort ?? 'name'] ?? SORT_SQL.name;
  const direction = filter.descending === true ? 'DESC' : 'ASC';
  const whereSql = where.join(' AND ');

  const total =
    ctx.db
      .prepare<Record<string, string | number>, { c: number }>(
        `SELECT COUNT(*) AS c FROM products p LEFT JOIN product_stock ps ON ps.product_id = p.id WHERE ${whereSql}`,
      )
      .get(params)?.c ?? 0;

  const items = ctx.db
    .prepare<Record<string, string | number>, ProductRow>(
      `SELECT ${SELECT_COLUMNS}
         FROM products p LEFT JOIN product_stock ps ON ps.product_id = p.id
        WHERE ${whereSql}
        ORDER BY ${orderColumn} ${direction}, p.id
        LIMIT @limit OFFSET @offset`,
    )
    .all(params)
    .map((r) => mapListItem(r, canViewCost));

  return { items, total };
}

/** A fractional unit can be sold by weight; the till uses this to decide whether to ask for a quantity. */
export function sellsByWeight(unit: UnitCode): boolean {
  return isFractionalUnit(unit);
}
