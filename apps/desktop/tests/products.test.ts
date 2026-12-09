import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '@grocerypos/shared';
import { deleteProduct, updateProduct } from '@main/services/products.service.js';
import { findByBarcode, getProduct, listProducts, searchProducts } from '@main/services/product-queries.js';
import { deleteCategory, listCategories, saveCategory } from '@main/services/categories.service.js';
import { listAudit } from '@main/services/audit.service.js';
import { nextBatch } from '@main/services/outbox.service.js';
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

describe('createProduct', () => {
  it('stores money as integer centimes and starts with zero stock', () => {
    const x = fx();
    const p = addProduct(x);
    expect(p.priceCentimes).toBe(14_000);
    expect(p.costCentimes).toBe(11_000);
    expect(p.avgCostCentimes).toBe(11_000);
    expect(p.stockThousandths).toBe(0);
    expect(p.primaryBarcode).toBe('6130000000012');
    expect(p.active).toBe(true);
  });

  it('creates a stock cache row and search tokens in the same transaction', () => {
    const x = fx();
    const p = addProduct(x);
    const stock = x.t.ctx.db.prepare('SELECT qty_thousandths FROM product_stock WHERE product_id = ?').get(p.id) as { qty_thousandths: number };
    expect(stock.qty_thousandths).toBe(0);
    const tokens = x.t.ctx.db.prepare('SELECT token FROM product_search_tokens WHERE product_id = ? ORDER BY token').all(p.id) as { token: string }[];
    expect(tokens.map((r) => r.token)).toEqual(['حليب', 'الدسم', 'دسم', 'entier', 'lait', 'كامل'].sort());
  });

  it('books opening stock through the ledger', () => {
    const x = fx();
    const p = addProduct(x, {}, { qtyThousandths: 24_000 });
    expect(p.stockThousandths).toBe(24_000);
    const m = x.t.ctx.db.prepare('SELECT movement_type, qty_thousandths, unit_cost_centimes FROM stock_movements WHERE product_id = ?').all(p.id);
    expect(m).toEqual([{ movement_type: 'opening', qty_thousandths: 24_000, unit_cost_centimes: 11_000 }]);
  });

  it('rejects bad money, bad units and missing names with i18n keys', () => {
    const x = fx();
    expect(code(() => addProduct(x, { priceCentimes: -1 }))).toBe('VALIDATION:products.error.bad_money');
    expect(code(() => addProduct(x, { priceCentimes: 1.5 }))).toBe('VALIDATION:products.error.bad_money');
    expect(code(() => addProduct(x, { nameAr: '   ' }))).toBe('VALIDATION:products.error.name_required');
    expect(code(() => addProduct(x, { unit: 'bucket' as never }))).toBe('VALIDATION:products.error.bad_unit');
    expect(code(() => addProduct(x, { taxBp: 20_000 }))).toBe('VALIDATION:products.error.bad_tax');
  });

  it('refuses a barcode that belongs to another active product, naming the owner', () => {
    const x = fx();
    addProduct(x);
    try {
      addProduct(x, { nameAr: 'لبن', barcodes: [{ barcode: '6130000000012' }] });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      const e = error as AppError;
      expect(e.code).toBe('CONFLICT');
      expect(e.messageKey).toBe('products.error.barcode_taken');
      expect(e.details?.name).toBe('حليب كامل الدسم');
    }
    // and the failed product left nothing behind
    expect(listProducts(x.t.ctx, {}, true).total).toBe(1);
  });

  it('rolls back everything when a later step fails', () => {
    const x = fx();
    addProduct(x);
    const before = x.t.ctx.db.prepare('SELECT COUNT(*) AS c FROM sync_outbox').get() as { c: number };
    expect(code(() => addProduct(x, { nameAr: 'جبن', barcodes: [{ barcode: '111111' }, { barcode: '6130000000012' }] }))).toBe('CONFLICT:products.error.barcode_taken');
    const after = x.t.ctx.db.prepare('SELECT COUNT(*) AS c FROM sync_outbox').get() as { c: number };
    expect(after.c).toBe(before.c);
    expect(findByBarcode(x.t.ctx, '111111', true)).toBeNull();
  });

  it('rejects malformed and duplicated barcodes in the form', () => {
    const x = fx();
    expect(code(() => addProduct(x, { barcodes: [{ barcode: "1';DROP" }] }))).toBe('VALIDATION:products.error.bad_barcode');
    expect(code(() => addProduct(x, { barcodes: [{ barcode: '123456' }, { barcode: '123 456' }] }))).toBe('VALIDATION:products.error.duplicate_barcode_in_form');
  });

  it('keeps SKUs unique among active products', () => {
    const x = fx();
    addProduct(x, { sku: 'MILK-1', barcodes: [] });
    expect(code(() => addProduct(x, { nameAr: 'لبن', sku: 'MILK-1', barcodes: [] }))).toBe('CONFLICT:products.error.sku_taken');
  });

  it('queues the product, its barcode and its opening movement for sync, in order', () => {
    const x = fx();
    const baseline = nextBatch(x.t.ctx.db, 1000).length;
    addProduct(x, {}, { qtyThousandths: 5000 });
    const rows = nextBatch(x.t.ctx.db, 1000).slice(baseline);
    const tables = rows.map((r) => r.table_name);
    expect(tables).toContain('products');
    expect(tables).toContain('product_barcodes');
    expect(tables).toContain('stock_movements');
    expect(tables).not.toContain('product_stock'); // derived cache, never synced
    expect(tables.indexOf('products')).toBeLessThan(tables.indexOf('product_barcodes'));
  });
});

describe('updateProduct', () => {
  it('audits price and cost changes with before and after', () => {
    const x = fx();
    const p = addProduct(x);
    updateProduct(x.t.ctx, p.id, { priceCentimes: 15_000 }, { actor: x.actor, canEditPrice: true });
    const entry = listAudit(x.t.ctx.db, x.storeId, { action: 'product.price_changed' })[0];
    expect(entry).toBeDefined();
    expect(JSON.stringify(entry?.metadata)).toContain('15000');
    expect(JSON.stringify(entry?.metadata)).toContain('14000');
  });

  it('refuses a price change without edit_price, but allows other edits', () => {
    const x = fx();
    const p = addProduct(x);
    expect(code(() => updateProduct(x.t.ctx, p.id, { priceCentimes: 1 }, { actor: x.actor, canEditPrice: false }))).toBe('PERMISSION_DENIED:errors.permission_denied');
    expect(updateProduct(x.t.ctx, p.id, { nameFr: 'Lait UHT' }, { actor: x.actor, canEditPrice: false }).nameFr).toBe('Lait UHT');
    expect(getProduct(x.t.ctx, p.id, true).priceCentimes).toBe(14_000);
  });

  it('re-indexes the search tokens when the name changes', () => {
    const x = fx();
    const p = addProduct(x);
    updateProduct(x.t.ctx, p.id, { nameAr: 'زبدة', nameFr: null }, { actor: x.actor, canEditPrice: true });
    expect(searchProducts(x.t.ctx, 'حليب', { canViewCost: true })).toHaveLength(0);
    expect(searchProducts(x.t.ctx, 'زبدة', { canViewCost: true })).toHaveLength(1);
  });

  it('replaces barcodes: removed ones are freed for other products', () => {
    const x = fx();
    const p = addProduct(x, { barcodes: [{ barcode: '1001' }, { barcode: '1002', packQtyThousandths: 12_000 }] });
    updateProduct(x.t.ctx, p.id, { barcodes: [{ barcode: '1002', packQtyThousandths: 6000 }, { barcode: '1003' }] }, { actor: x.actor, canEditPrice: true });
    const after = getProduct(x.t.ctx, p.id, true);
    expect(after.barcodes.map((b) => [b.barcode, b.packQtyThousandths, b.isPrimary])).toEqual([
      ['1002', 6000, true],
      ['1003', 1000, false],
    ]);
    expect(findByBarcode(x.t.ctx, '1001', true)).toBeNull();
    addProduct(x, { nameAr: 'منتج آخر', barcodes: [{ barcode: '1001' }] }); // freed, so reusable
  });

  it('will not change the unit of a product that holds stock', () => {
    const x = fx();
    const p = addProduct(x, {}, { qtyThousandths: 3000 });
    expect(code(() => updateProduct(x.t.ctx, p.id, { unit: 'kg' }, { actor: x.actor, canEditPrice: true }))).toBe('VALIDATION:products.error.unit_locked');
  });

  it('will not stop tracking stock while there is stock', () => {
    const x = fx();
    const p = addProduct(x, {}, { qtyThousandths: 3000 });
    expect(code(() => updateProduct(x.t.ctx, p.id, { trackStock: false }, { actor: x.actor, canEditPrice: true }))).toBe('VALIDATION:products.error.untrack_with_stock');
  });
});

describe('deleteProduct', () => {
  it('soft-deletes, frees the barcode and hides it from search, keeping the ledger', () => {
    const x = fx();
    const p = addProduct(x, {}, { qtyThousandths: 3000 });
    deleteProduct(x.t.ctx, p.id, x.actor);
    expect(code(() => getProduct(x.t.ctx, p.id, true))).toBe('NOT_FOUND:errors.not_found');
    expect(searchProducts(x.t.ctx, 'حليب', { canViewCost: true, includeInactive: true })).toHaveLength(0);
    expect(findByBarcode(x.t.ctx, '6130000000012', true)).toBeNull();
    const ledger = x.t.ctx.db.prepare('SELECT COUNT(*) AS c FROM stock_movements WHERE product_id = ?').get(p.id) as { c: number };
    expect(ledger.c).toBe(1);
    expect(listAudit(x.t.ctx.db, x.storeId, { action: 'product.deleted' })).toHaveLength(1);
  });
});

describe('cost visibility', () => {
  it('strips cost fields unless the viewer may see them', () => {
    const x = fx();
    const p = addProduct(x, { wholesalePriceCentimes: 13_000 });
    const hidden = getProduct(x.t.ctx, p.id, false);
    expect(hidden.costCentimes).toBeNull();
    expect(hidden.avgCostCentimes).toBeNull();
    expect(hidden.priceCentimes).toBe(14_000);
    expect(searchProducts(x.t.ctx, 'حليب', { canViewCost: false })[0]?.costCentimes).toBeNull();
    expect(listProducts(x.t.ctx, {}, false).items[0]?.costCentimes).toBeNull();
    expect(findByBarcode(x.t.ctx, '6130000000012', false)?.product.avgCostCentimes).toBeNull();
    expect(JSON.stringify(hidden)).not.toContain('11000');
  });
});

describe('findByBarcode', () => {
  it('returns the carton size of the scanned barcode', () => {
    const x = fx();
    addProduct(x, { barcodes: [{ barcode: '2000001' }, { barcode: '2000002', packQtyThousandths: 12_000 }] });
    expect(findByBarcode(x.t.ctx, '2000001', true)?.packQtyThousandths).toBe(1000);
    expect(findByBarcode(x.t.ctx, '2000002', true)?.packQtyThousandths).toBe(12_000);
    expect(findByBarcode(x.t.ctx, '9999999', true)).toBeNull();
  });
});

describe('categories', () => {
  it('rejects duplicate names even when written with different alef/diacritics', () => {
    const x = fx();
    saveCategory(x.t.ctx, { nameAr: 'ألبان' }, x.actor);
    expect(code(() => saveCategory(x.t.ctx, { nameAr: 'البان' }, x.actor))).toBe('CONFLICT:categories.error.name_taken');
  });

  it('deleting a category keeps its products, uncategorised', () => {
    const x = fx();
    const cat = saveCategory(x.t.ctx, { nameAr: 'ألبان', nameFr: 'Laitiers' }, x.actor);
    const p = addProduct(x, { categoryId: cat.id });
    expect(listCategories(x.t.ctx)[0]?.productCount).toBe(1);
    expect(deleteCategory(x.t.ctx, cat.id, x.actor)).toEqual({ movedProducts: 1 });
    expect(getProduct(x.t.ctx, p.id, true).categoryId).toBeNull();
    expect(listCategories(x.t.ctx)).toHaveLength(0);
    saveCategory(x.t.ctx, { nameAr: 'ألبان' }, x.actor); // name is free again
  });

  it('refuses a product pointing at a missing category', () => {
    const x = fx();
    expect(code(() => addProduct(x, { categoryId: '00000000-0000-7000-8000-000000000000' }))).toBe('NOT_FOUND:errors.not_found');
  });
});

describe('listProducts', () => {
  it('filters by stock state, category and status, and pages', () => {
    const x = fx();
    const cat = saveCategory(x.t.ctx, { nameAr: 'مشروبات' }, x.actor);
    addProduct(x, { nameAr: 'عصير', barcodes: [], categoryId: cat.id, minStockThousandths: 5000 }, { qtyThousandths: 3000 }); // low
    addProduct(x, { nameAr: 'ماء', barcodes: [], categoryId: cat.id, minStockThousandths: 5000 }); // out
    addProduct(x, { nameAr: 'سكر', barcodes: [], minStockThousandths: 5000 }, { qtyThousandths: 50_000 }); // ok
    const names = (filter: Parameters<typeof listProducts>[1]): string[] => listProducts(x.t.ctx, filter, true).items.map((i) => i.nameAr);

    expect(names({ stock: 'low' })).toEqual(['عصير']);
    expect(names({ stock: 'out' })).toEqual(['ماء']);
    expect(names({ stock: 'in_stock', sort: 'name' }).sort()).toEqual(['سكر', 'عصير'].sort());
    expect(names({ categoryId: cat.id }).sort()).toEqual(['ماء', 'عصير'].sort());
    expect(names({ categoryId: null })).toEqual(['سكر']);
    expect(listProducts(x.t.ctx, { limit: 2 }, true)).toMatchObject({ total: 3 });
    expect(listProducts(x.t.ctx, { limit: 2 }, true).items).toHaveLength(2);
    expect(listProducts(x.t.ctx, { limit: 2, offset: 2 }, true).items).toHaveLength(1);
  });

  it('can sort by stock descending', () => {
    const x = fx();
    addProduct(x, { nameAr: 'أ', barcodes: [] }, { qtyThousandths: 1000 });
    addProduct(x, { nameAr: 'ب', barcodes: [] }, { qtyThousandths: 9000 });
    expect(listProducts(x.t.ctx, { sort: 'stock', descending: true }, true).items.map((i) => i.nameAr)).toEqual(['ب', 'أ']);
  });
});
