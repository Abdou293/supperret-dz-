import { addDays, businessDate, normalizeSearch, uuidv7 } from '@grocerypos/shared';
import { withTransaction } from '../db/connection.js';
import { listCategories, saveCategory } from '../services/categories.service.js';
import type { AppContext } from '../services/context.js';
import { cleanProductInput, insertProductCore } from '../services/products.service.js';
import { receiveStock, type Actor } from '../services/stock.service.js';
import { generateCatalog, type CatalogOptions } from './catalog.js';

export interface SeedResult {
  products: number;
  categories: number;
  withStock: number;
  durationMs: number;
}

/**
 * Fills the shop with the generated catalogue: categories, products, barcodes,
 * opening stock and expiry batches, in ONE transaction. Skips barcodes that
 * already exist, so running it twice does not duplicate anything.
 */
export function seedCatalog(ctx: AppContext, actor: Actor, options: CatalogOptions = {}): SeedResult {
  const started = Date.now();
  const rows = generateCatalog(options);
  const storeId = ctx.storeId;
  if (storeId === null) throw new Error('seedCatalog needs a store; run the first-run wizard first');
  const today = businessDate(ctx.now());
  const now = ctx.now();

  return withTransaction(ctx.db, () => {
    const categoryId = new Map<string, string>();
    for (const c of listCategories(ctx)) categoryId.set(normalizeSearch(c.nameAr), c.id);
    let categories = 0;
    for (const r of rows) {
      const key = normalizeSearch(r.categoryAr);
      if (categoryId.has(key)) continue;
      categoryId.set(key, saveCategory(ctx, { nameAr: r.categoryAr, nameFr: r.categoryFr }, actor).id);
      categories += 1;
    }

    const existing = new Set(
      ctx.db.prepare<[string], { barcode: string }>('SELECT barcode FROM product_barcodes WHERE store_id = ? AND deleted_at IS NULL').all(storeId).map((r) => r.barcode),
    );

    let products = 0;
    let withStock = 0;
    for (const [index, r] of rows.entries()) {
      if (existing.has(r.barcode)) continue;
      const id = uuidv7();
      const p = cleanProductInput({
        nameAr: r.nameAr,
        nameFr: r.nameFr,
        categoryId: categoryId.get(normalizeSearch(r.categoryAr)) ?? null,
        unit: r.unit,
        priceCentimes: r.priceDzd * 100,
        costCentimes: r.costDzd * 100,
        taxBp: r.taxPercent * 100,
        minStockThousandths: r.minStock * 1000,
        isQuickPick: r.quickPick,
        quickPickOrder: index,
      });
      insertProductCore(ctx, storeId, id, p, [{ barcode: r.barcode, pack: 1000 }], now);
      products += 1;
      if (r.stock > 0) {
        receiveStock(
          ctx,
          {
            productId: id,
            qtyThousandths: r.stock * 1000,
            unitCostCentimes: p.costCentimes,
            expiryDate: r.expiresInDays === null ? null : addDays(today, r.expiresInDays),
            batchCode: r.expiresInDays === null ? null : `L${String(index % 97).padStart(2, '0')}`,
            type: 'opening',
            reason: 'seed',
            quiet: true,
          },
          actor,
        );
        withStock += 1;
      }
    }
    return { products, categories, withStock, durationMs: Date.now() - started };
  });
}
