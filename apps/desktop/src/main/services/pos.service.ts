import { businessDate, isFractionalUnit, parseEmbeddedBarcode, type PosLookup, type ProductListItem } from '@grocerypos/shared';
import type { AppContext } from './context.js';
import { requireStoreId } from './context.js';
import { findByBarcode, getProduct } from './product-queries.js';
import { readSettings } from './settings.service.js';

/** What the cashier typed or scanned -> what goes in the cart. */

function expiryInfo(ctx: AppContext, productId: string): { date: string; expired: boolean } | null {
  const row = ctx.db
    .prepare<[string], { d: string | null }>(
      `SELECT MIN(expiry_date) AS d FROM product_batches WHERE product_id = ? AND deleted_at IS NULL AND qty_thousandths > 0 AND expiry_date IS NOT NULL`,
    )
    .get(productId);
  if (row?.d === null || row === undefined) return null;
  const today = businessDate(ctx.now());
  return { date: row.d, expired: row.d < today };
}

function hit(ctx: AppContext, product: ProductListItem, barcode: string | null, qty: number | null, price: number | null): PosLookup {
  return { kind: 'product', product, barcode, qtyThousandths: qty, unitPriceCentimes: price, expiry: expiryInfo(ctx, product.id) };
}

/** Cost is never sent to the till. */
export function lookupCode(ctx: AppContext, rawCode: string): PosLookup {
  const code = rawCode.trim();
  if (code === '' || code.length > 64) return { kind: 'none' };
  const exact = findByBarcode(ctx, code, false);
  if (exact !== null && exact.product.active) {
    const fractional = isFractionalUnit(exact.product.unit);
    return hit(ctx, exact.product, exact.barcode, fractional ? null : exact.packQtyThousandths, null);
  }

  const settings = readSettings(ctx.db);
  const label = settings.weighedBarcodePrefix === '' ? null : parseEmbeddedBarcode(code, settings.weighedBarcodePrefix);
  if (label !== null) {
    const found = findByBarcode(ctx, label.plu, false) ?? findByBarcode(ctx, label.pluTrimmed, false);
    if (found !== null && found.product.active) {
      const unit = found.product.unit;
      if (isFractionalUnit(unit)) {
        // Scale labels carry grams: kg/l -> thousandths directly, g/ml -> whole units.
        const qty = unit === 'kg' || unit === 'liter' ? label.value : label.value * 1000;
        if (qty > 0) return hit(ctx, found.product, code, qty, null);
      } else if (label.value > 0) {
        return hit(ctx, found.product, code, 1000, label.value * 100);
      }
    }
  }

  const sku = ctx.db
    .prepare<[string, string], { id: string }>('SELECT id FROM products WHERE store_id = ? AND sku = ? AND active = 1 AND deleted_at IS NULL')
    .get(requireStoreId(ctx), code);
  if (sku !== undefined) {
    const p = getProduct(ctx, sku.id, false);
    return hit(ctx, p, null, isFractionalUnit(p.unit) ? null : 1000, null);
  }
  return { kind: 'none' };
}

export function quickPicks(ctx: AppContext): ProductListItem[] {
  const rows = ctx.db
    .prepare<[string], { id: string }>(
      'SELECT id FROM products WHERE store_id = ? AND is_quick_pick = 1 AND active = 1 AND deleted_at IS NULL ORDER BY quick_pick_order, name_ar LIMIT 60',
    )
    .all(requireStoreId(ctx));
  return rows.map((r) => getProduct(ctx, r.id, false));
}
