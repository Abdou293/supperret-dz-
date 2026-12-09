import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '@grocerypos/shared';
import {
  applyStocktake,
  cancelStocktake,
  clearCount,
  countProduct,
  getStocktake,
  listStocktakes,
  startStocktake,
} from '@main/services/stocktake.service.js';
import { recordMovement, stockOf } from '@main/services/stock.service.js';
import { listAudit } from '@main/services/audit.service.js';
import { checkIntegrity } from '@main/db/integrity.js';
import { addProduct, makeCatalogFixture, type CatalogFixture } from './helpers/catalog.js';

let f: CatalogFixture | null = null;
afterEach(() => {
  f?.t.cleanup();
  f = null;
});
const fx = (): CatalogFixture => (f = makeCatalogFixture());

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof AppError ? `${error.code}:${error.messageKey}` : `other:${String(error)}`;
  }
  return 'no-error';
}

describe('stock-take', () => {
  it('allows only one open stock-take at a time', () => {
    const x = fx();
    startStocktake(x.t.ctx, { label: 'جرد مارس' }, x.actor);
    expect(code(() => startStocktake(x.t.ctx, {}, x.actor))).toBe('CONFLICT:stocktake.error.already_open');
  });

  it('records the system quantity at count time and the variance', () => {
    const x = fx();
    const p = addProduct(x, {}, { qtyThousandths: 10_000 });
    const take = startStocktake(x.t.ctx, {}, x.actor);
    const line = countProduct(x.t.ctx, { stocktakeId: take.id, productId: p.id, countedQtyThousandths: 8000 });
    expect(line.systemQtyThousandths).toBe(10_000);
    expect(line.varianceThousandths).toBe(-2000);
    expect(line.varianceValueCentimes).toBe(-22_000); // 2 pcs @ 110 DA
  });

  it('re-counting the same product updates one line, not two', () => {
    const x = fx();
    const p = addProduct(x, {}, { qtyThousandths: 5000 });
    const take = startStocktake(x.t.ctx, {}, x.actor);
    countProduct(x.t.ctx, { stocktakeId: take.id, productId: p.id, countedQtyThousandths: 4000 });
    countProduct(x.t.ctx, { stocktakeId: take.id, productId: p.id, countedQtyThousandths: 5000 });
    const detail = getStocktake(x.t.ctx, take.id, true);
    expect(detail.lines).toHaveLength(1);
    expect(detail.lines[0]?.varianceThousandths).toBe(0);
  });

  it('applies variances as ledger adjustments and closes the stock-take', () => {
    const x = fx();
    const a = addProduct(x, { barcodes: [] }, { qtyThousandths: 10_000 });
    const b = addProduct(x, { nameAr: 'ب', barcodes: [] }, { qtyThousandths: 4000 });
    const c = addProduct(x, { nameAr: 'ج', barcodes: [] }, { qtyThousandths: 3000 });
    const take = startStocktake(x.t.ctx, { label: 'الربع الأول' }, x.actor);
    countProduct(x.t.ctx, { stocktakeId: take.id, productId: a.id, countedQtyThousandths: 9000 }); // -1
    countProduct(x.t.ctx, { stocktakeId: take.id, productId: b.id, countedQtyThousandths: 6000 }); // +2
    countProduct(x.t.ctx, { stocktakeId: take.id, productId: c.id, countedQtyThousandths: 3000 }); // 0

    const result = applyStocktake(x.t.ctx, take.id, x.actor);
    expect(result).toEqual({ adjustedProducts: 2, unchangedProducts: 1, netValueCentimes: 11_000 }); // (-1 + 2) × 110 DA

    expect(stockOf(x.t.ctx, a.id)).toBe(9000);
    expect(stockOf(x.t.ctx, b.id)).toBe(6000);
    expect(stockOf(x.t.ctx, c.id)).toBe(3000);
    expect(getStocktake(x.t.ctx, take.id, true).status).toBe('applied');
    expect(checkIntegrity(x.t.ctx.db).ok).toBe(true);

    const adj = x.t.ctx.db.prepare("SELECT reason, ref_table FROM stock_movements WHERE movement_type = 'adjustment' ORDER BY id").all();
    expect(adj).toEqual([
      { reason: 'stocktake: الربع الأول', ref_table: 'stocktake_lines' },
      { reason: 'stocktake: الربع الأول', ref_table: 'stocktake_lines' },
    ]);
    expect(listAudit(x.t.ctx.db, x.storeId, { action: 'stock.stocktake_applied' })).toHaveLength(1);
  });

  it('does not lose sales made between counting and applying', () => {
    const x = fx();
    const p = addProduct(x, { barcodes: [] }, { qtyThousandths: 12_000 });
    const take = startStocktake(x.t.ctx, {}, x.actor);
    countProduct(x.t.ctx, { stocktakeId: take.id, productId: p.id, countedQtyThousandths: 10_000 }); // 2 missing
    recordMovement(x.t.ctx, { productId: p.id, type: 'sale_out', qtyThousandths: -1000 }); // a sale after the count
    applyStocktake(x.t.ctx, take.id, x.actor);
    // 12 - 1 sold - 2 missing = 9. Overwriting with the counted 10 would have lost the sale.
    expect(stockOf(x.t.ctx, p.id)).toBe(9000);
  });

  it('leaves products that were not counted untouched', () => {
    const x = fx();
    const counted = addProduct(x, { barcodes: [] }, { qtyThousandths: 5000 });
    const skipped = addProduct(x, { nameAr: 'لم يُعد', barcodes: [] }, { qtyThousandths: 7000 });
    const take = startStocktake(x.t.ctx, {}, x.actor);
    countProduct(x.t.ctx, { stocktakeId: take.id, productId: counted.id, countedQtyThousandths: 4000 });
    applyStocktake(x.t.ctx, take.id, x.actor);
    expect(stockOf(x.t.ctx, skipped.id)).toBe(7000);
  });

  it('cannot be applied twice, nor changed after it is closed', () => {
    const x = fx();
    const p = addProduct(x, { barcodes: [] }, { qtyThousandths: 5000 });
    const take = startStocktake(x.t.ctx, {}, x.actor);
    countProduct(x.t.ctx, { stocktakeId: take.id, productId: p.id, countedQtyThousandths: 4000 });
    applyStocktake(x.t.ctx, take.id, x.actor);
    expect(code(() => applyStocktake(x.t.ctx, take.id, x.actor))).toBe('CONFLICT:stocktake.error.not_open');
    expect(code(() => countProduct(x.t.ctx, { stocktakeId: take.id, productId: p.id, countedQtyThousandths: 1 }))).toBe('CONFLICT:stocktake.error.not_open');
    expect(code(() => cancelStocktake(x.t.ctx, take.id, x.actor))).toBe('CONFLICT:stocktake.error.not_open');
    expect(stockOf(x.t.ctx, p.id)).toBe(4000);
  });

  it('cancelling changes no stock and frees the slot for a new stock-take', () => {
    const x = fx();
    const p = addProduct(x, { barcodes: [] }, { qtyThousandths: 5000 });
    const take = startStocktake(x.t.ctx, {}, x.actor);
    countProduct(x.t.ctx, { stocktakeId: take.id, productId: p.id, countedQtyThousandths: 1000 });
    cancelStocktake(x.t.ctx, take.id, x.actor);
    expect(stockOf(x.t.ctx, p.id)).toBe(5000);
    startStocktake(x.t.ctx, {}, x.actor);
    expect(listStocktakes(x.t.ctx, true).map((s) => s.status).sort()).toEqual(['cancelled', 'open']);
  });

  it('clearCount returns a product to "not counted"', () => {
    const x = fx();
    const p = addProduct(x, { barcodes: [] }, { qtyThousandths: 5000 });
    const take = startStocktake(x.t.ctx, {}, x.actor);
    countProduct(x.t.ctx, { stocktakeId: take.id, productId: p.id, countedQtyThousandths: 1000 });
    clearCount(x.t.ctx, take.id, p.id);
    expect(getStocktake(x.t.ctx, take.id, true).lines).toHaveLength(0);
    expect(applyStocktake(x.t.ctx, take.id, x.actor)).toMatchObject({ adjustedProducts: 0 });
    expect(stockOf(x.t.ctx, p.id)).toBe(5000);
  });

  it('refuses a fractional count for a piece product and a negative count', () => {
    const x = fx();
    const p = addProduct(x, { barcodes: [] }, { qtyThousandths: 5000 });
    const take = startStocktake(x.t.ctx, {}, x.actor);
    expect(code(() => countProduct(x.t.ctx, { stocktakeId: take.id, productId: p.id, countedQtyThousandths: 2500 }))).toBe('VALIDATION:stock.error.whole_units_only');
    expect(code(() => countProduct(x.t.ctx, { stocktakeId: take.id, productId: p.id, countedQtyThousandths: -1000 }))).toBe('VALIDATION:stock.error.bad_qty');
  });

  it('hides variance value from users without product.view_cost', () => {
    const x = fx();
    const p = addProduct(x, { barcodes: [] }, { qtyThousandths: 5000 });
    const take = startStocktake(x.t.ctx, {}, x.actor);
    countProduct(x.t.ctx, { stocktakeId: take.id, productId: p.id, countedQtyThousandths: 4000 });
    const blind = getStocktake(x.t.ctx, take.id, false);
    expect(blind.varianceValueCentimes).toBeNull();
    expect(blind.lines[0]?.varianceValueCentimes).toBeNull();
    expect(blind.lines[0]?.varianceThousandths).toBe(-1000);
  });
});
