import {
  AppError,
  UNIT_CODES,
  cleanBarcode,
  isStorableBarcode,
  uuidv7,
  type BarcodeInput,
  type OpeningStockInput,
  type ProductDetail,
  type ProductInput,
  type ProductPatch,
  type UnitCode,
} from '@grocerypos/shared';
import { withTransaction, type SqliteDb } from '../db/connection.js';
import { searchKeyFor, searchTokensFor, writeSearchTokens } from '../db/search-index.js';
import { AUDIT_ACTIONS, writeAudit } from './audit.service.js';
import { requireStoreId, type AppContext } from './context.js';
import { enqueue } from './outbox.service.js';
import { getProduct } from './product-queries.js';
import { receiveStock, type Actor } from './stock.service.js';
import { assertInt, assertMoneyField, assertText, fail, MAX_QTY_THOUSANDTHS } from './validate.js';

/**
 * Product mutations. Reads live in `product-queries.ts`.
 *
 * Rules enforced here, not in the UI:
 *  - names are required (Arabic) and cleaned; prices are integer centimes;
 *  - a barcode belongs to ONE active product per shop;
 *  - every change to price or cost is audited with before/after;
 *  - the search index is rewritten in the same transaction as the product.
 */

const MAX_BARCODES = 12;

export interface CleanProduct {
  sku: string | null;
  nameAr: string;
  nameFr: string | null;
  categoryId: string | null;
  unit: UnitCode;
  unitsPerPack: number;
  priceCentimes: number;
  wholesalePriceCentimes: number | null;
  costCentimes: number;
  taxBp: number;
  minStockThousandths: number;
  trackStock: boolean;
  isQuickPick: boolean;
  quickPickOrder: number;
  note: string | null;
}

export function cleanBarcodes(input: readonly BarcodeInput[] | undefined): { barcode: string; pack: number }[] {
  if (input === undefined) return [];
  if (input.length > MAX_BARCODES) fail('products.error.too_many_barcodes', `at most ${MAX_BARCODES} barcodes per product`);
  const seen = new Set<string>();
  const out: { barcode: string; pack: number }[] = [];
  for (const b of input) {
    const code = cleanBarcode(String(b.barcode ?? ''));
    if (code === '') continue;
    if (!isStorableBarcode(code)) fail('products.error.bad_barcode', `barcode "${code}" has invalid characters`, { barcode: code });
    if (seen.has(code)) fail('products.error.duplicate_barcode_in_form', `barcode "${code}" is listed twice`, { barcode: code });
    seen.add(code);
    const pack = b.packQtyThousandths ?? 1000;
    assertInt(pack, 'packQty', { min: 1, max: MAX_QTY_THOUSANDTHS, messageKey: 'products.error.bad_pack_qty' });
    out.push({ barcode: code, pack });
  }
  return out;
}

/** Validates and normalises a product form. Pure — no database. */
export function cleanProductInput(input: ProductInput): CleanProduct {
  const unit = input.unit ?? 'piece';
  if (!UNIT_CODES.includes(unit)) fail('products.error.bad_unit', `unknown unit "${String(unit)}"`);
  const price = assertMoneyField(input.priceCentimes, 'price');
  const wholesale = input.wholesalePriceCentimes === undefined || input.wholesalePriceCentimes === null ? null : assertMoneyField(input.wholesalePriceCentimes, 'wholesalePrice');
  const sku = assertText(input.sku, 'sku', { required: false, max: 40 });
  if (sku !== null && /[\s%_\\]/.test(sku)) fail('products.error.bad_sku', 'SKU may not contain spaces');
  return {
    sku,
    nameAr: assertText(input.nameAr, 'nameAr', { required: true, max: 120 }) as string,
    nameFr: assertText(input.nameFr, 'nameFr', { required: false, max: 120 }),
    categoryId: input.categoryId ?? null,
    unit,
    unitsPerPack: assertInt(input.unitsPerPack ?? 1, 'unitsPerPack', { min: 1, max: 100000, messageKey: 'products.error.bad_units_per_pack' }),
    priceCentimes: price,
    wholesalePriceCentimes: wholesale,
    costCentimes: input.costCentimes === undefined ? 0 : assertMoneyField(input.costCentimes, 'cost'),
    taxBp: assertInt(input.taxBp ?? 0, 'tax', { min: 0, max: 10000, messageKey: 'products.error.bad_tax' }),
    minStockThousandths: assertInt(input.minStockThousandths ?? 0, 'minStock', { min: 0, max: MAX_QTY_THOUSANDTHS, messageKey: 'stock.error.bad_qty' }),
    trackStock: input.trackStock ?? true,
    isQuickPick: input.isQuickPick ?? false,
    quickPickOrder: assertInt(input.quickPickOrder ?? 0, 'quickPickOrder', { min: 0, max: 9999, messageKey: 'products.error.bad_text' }),
    note: assertText(input.note, 'note', { required: false, max: 300 }),
  };
}

function assertCategoryExists(ctx: AppContext, storeId: string, categoryId: string | null): void {
  if (categoryId === null) return;
  const found = ctx.db
    .prepare<[string, string], { id: string }>('SELECT id FROM categories WHERE id = ? AND store_id = ? AND deleted_at IS NULL')
    .get(categoryId, storeId);
  if (found === undefined) throw AppError.notFound('Category', categoryId);
}

function assertSkuFree(ctx: AppContext, storeId: string, sku: string | null, exceptId: string | null): void {
  if (sku === null) return;
  const clash = ctx.db
    .prepare<[string, string], { id: string; name_ar: string }>(
      'SELECT id, name_ar FROM products WHERE store_id = ? AND sku = ? AND deleted_at IS NULL',
    )
    .get(storeId, sku);
  if (clash !== undefined && clash.id !== exceptId) {
    throw new AppError('CONFLICT', `SKU "${sku}" is used by "${clash.name_ar}"`, {
      messageKey: 'products.error.sku_taken',
      details: { sku, productId: clash.id, name: clash.name_ar },
    });
  }
}

/** Which active product owns `barcode` (excluding `exceptProductId`), if any. */
export function barcodeOwner(db: SqliteDb, storeId: string, barcode: string, exceptProductId: string | null): { id: string; name: string } | null {
  const row = db
    .prepare<[string, string], { product_id: string; name_ar: string }>(
      `SELECT b.product_id, p.name_ar FROM product_barcodes b JOIN products p ON p.id = b.product_id
        WHERE b.store_id = ? AND b.barcode = ? AND b.deleted_at IS NULL AND p.deleted_at IS NULL`,
    )
    .get(storeId, barcode);
  if (row === undefined || row.product_id === exceptProductId) return null;
  return { id: row.product_id, name: row.name_ar };
}

function insertBarcode(ctx: AppContext, storeId: string, productId: string, barcode: string, pack: number, primary: boolean, now: string): void {
  const owner = barcodeOwner(ctx.db, storeId, barcode, productId);
  if (owner !== null) {
    throw new AppError('CONFLICT', `barcode ${barcode} already belongs to "${owner.name}"`, {
      messageKey: 'products.error.barcode_taken',
      details: { barcode, productId: owner.id, name: owner.name },
    });
  }
  const id = uuidv7();
  const row = {
    id,
    store_id: storeId,
    device_id: ctx.deviceId,
    product_id: productId,
    barcode,
    is_primary: primary ? 1 : 0,
    pack_qty_thousandths: pack,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  ctx.db
    .prepare(
      `INSERT INTO product_barcodes (id, store_id, device_id, product_id, barcode, is_primary, pack_qty_thousandths, created_at, updated_at, deleted_at)
       VALUES (@id, @store_id, @device_id, @product_id, @barcode, @is_primary, @pack_qty_thousandths, @created_at, @updated_at, @deleted_at)`,
    )
    .run(row);
  enqueue(ctx.db, { table: 'product_barcodes', rowId: id, op: 'insert', payload: row, storeId, deviceId: ctx.deviceId }, now);
}

export interface CreateProductOptions {
  opening?: OpeningStockInput | null;
  actor: Actor;
}

/**
 * The row-level work of creating a product: the row, its stock-cache row, its
 * search tokens, its barcodes and their outbox entries. No audit, no opening
 * stock — callers add what they need. Must run inside a transaction.
 */
export function insertProductCore(ctx: AppContext, storeId: string, id: string, p: CleanProduct, codes: { barcode: string; pack: number }[], now: string): void {
  assertCategoryExists(ctx, storeId, p.categoryId);
  assertSkuFree(ctx, storeId, p.sku, null);

  const row = {
    id,
    store_id: storeId,
    device_id: ctx.deviceId,
    sku: p.sku,
    name_ar: p.nameAr,
    name_fr: p.nameFr,
    search_key: searchKeyFor(p.nameAr, p.nameFr, p.sku),
    category_id: p.categoryId,
    unit: p.unit,
    units_per_pack: p.unitsPerPack,
    cost_centimes: p.costCentimes,
    avg_cost_centimes: p.costCentimes,
    price_centimes: p.priceCentimes,
    wholesale_price_centimes: p.wholesalePriceCentimes,
    tax_bp: p.taxBp,
    min_stock_thousandths: p.minStockThousandths,
    track_stock: p.trackStock ? 1 : 0,
    active: 1,
    is_quick_pick: p.isQuickPick ? 1 : 0,
    quick_pick_order: p.quickPickOrder,
    image_path: null,
    note: p.note,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  ctx.db
    .prepare(
      `INSERT INTO products (id, store_id, device_id, sku, name_ar, name_fr, search_key, category_id, unit, units_per_pack,
                             cost_centimes, avg_cost_centimes, price_centimes, wholesale_price_centimes, tax_bp,
                             min_stock_thousandths, track_stock, active, is_quick_pick, quick_pick_order, image_path, note,
                             created_at, updated_at, deleted_at)
       VALUES (@id, @store_id, @device_id, @sku, @name_ar, @name_fr, @search_key, @category_id, @unit, @units_per_pack,
               @cost_centimes, @avg_cost_centimes, @price_centimes, @wholesale_price_centimes, @tax_bp,
               @min_stock_thousandths, @track_stock, @active, @is_quick_pick, @quick_pick_order, @image_path, @note,
               @created_at, @updated_at, @deleted_at)`,
    )
    .run(row);
  enqueue(ctx.db, { table: 'products', rowId: id, op: 'insert', payload: row, storeId, deviceId: ctx.deviceId }, now);

  // The cache row exists from day one, so the integrity check can see every product.
  ctx.db
    .prepare('INSERT INTO product_stock (product_id, store_id, qty_thousandths, last_movement_id, updated_at) VALUES (?, ?, 0, NULL, ?)')
    .run(id, storeId, now);

  writeSearchTokens(ctx.db, storeId, id, searchTokensFor(p.nameAr, p.nameFr, p.sku));
  codes.forEach((c, i) => insertBarcode(ctx, storeId, id, c.barcode, c.pack, i === 0, now));
}

/** Creates a product, its barcodes, its search tokens and (optionally) its opening stock. One transaction. */
export function createProduct(ctx: AppContext, input: ProductInput, options: CreateProductOptions): ProductDetail {
  const storeId = requireStoreId(ctx);
  const p = cleanProductInput(input);
  const codes = cleanBarcodes(input.barcodes);
  const now = ctx.now();
  const id = uuidv7();

  withTransaction(ctx.db, () => {
    insertProductCore(ctx, storeId, id, p, codes, now);

    writeAudit(ctx, {
      action: AUDIT_ACTIONS.productCreated,
      userId: options.actor.userId,
      userName: options.actor.userName,
      entityTable: 'products',
      entityId: id,
      metadata: { nameAr: p.nameAr, priceCentimes: p.priceCentimes, barcodes: codes.map((c) => c.barcode) },
    });

    if (options.opening !== undefined && options.opening !== null && options.opening.qtyThousandths !== 0) {
      if (!p.trackStock) fail('stock.error.not_tracked', 'cannot add opening stock to an untracked product');
      receiveStock(
        ctx,
        {
          productId: id,
          qtyThousandths: options.opening.qtyThousandths,
          unitCostCentimes: p.costCentimes,
          batchCode: options.opening.batchCode ?? null,
          expiryDate: options.opening.expiryDate ?? null,
          type: 'opening',
          reason: 'opening stock',
        },
        options.actor,
      );
    }
  });

  return getProduct(ctx, id, true);
}

export interface UpdateProductOptions {
  actor: Actor;
  /** Needed to change price, wholesale price or cost. */
  canEditPrice: boolean;
}

export type { ProductPatch };

/** Changes a product. Partial: omitted fields keep their value. */
export function updateProduct(ctx: AppContext, id: string, patch: ProductPatch, options: UpdateProductOptions): ProductDetail {
  const storeId = requireStoreId(ctx);
  const now = ctx.now();

  withTransaction(ctx.db, () => {
    const current = getProduct(ctx, id, true);
    const merged: ProductInput = {
      sku: patch.sku === undefined ? current.sku : patch.sku,
      nameAr: patch.nameAr ?? current.nameAr,
      nameFr: patch.nameFr === undefined ? current.nameFr : patch.nameFr,
      categoryId: patch.categoryId === undefined ? current.categoryId : patch.categoryId,
      unit: patch.unit ?? current.unit,
      unitsPerPack: patch.unitsPerPack ?? current.unitsPerPack,
      priceCentimes: patch.priceCentimes ?? current.priceCentimes,
      wholesalePriceCentimes: patch.wholesalePriceCentimes === undefined ? current.wholesalePriceCentimes : patch.wholesalePriceCentimes,
      costCentimes: patch.costCentimes ?? current.costCentimes ?? 0,
      taxBp: patch.taxBp ?? current.taxBp,
      minStockThousandths: patch.minStockThousandths ?? current.minStockThousandths,
      trackStock: patch.trackStock ?? current.trackStock,
      isQuickPick: patch.isQuickPick ?? current.isQuickPick,
      quickPickOrder: patch.quickPickOrder ?? current.quickPickOrder,
      note: patch.note === undefined ? current.note : patch.note,
    };
    const p = cleanProductInput(merged);
    const active = patch.active ?? current.active;

    const priceChanged = p.priceCentimes !== current.priceCentimes || p.wholesalePriceCentimes !== current.wholesalePriceCentimes;
    const costChanged = p.costCentimes !== (current.costCentimes ?? 0);
    if ((priceChanged || costChanged) && !options.canEditPrice) {
      throw new AppError('PERMISSION_DENIED', 'changing prices needs product.edit_price', {
        messageKey: 'errors.permission_denied',
        details: { permission: 'product.edit_price' },
      });
    }
    if (p.unit !== current.unit && current.stockThousandths !== 0) {
      fail('products.error.unit_locked', 'the unit cannot change while the product has stock');
    }
    if (!p.trackStock && current.trackStock && current.stockThousandths !== 0) {
      fail('products.error.untrack_with_stock', 'bring the stock to zero before turning stock tracking off');
    }
    assertCategoryExists(ctx, storeId, p.categoryId);
    assertSkuFree(ctx, storeId, p.sku, id);

    const row = {
      id,
      sku: p.sku,
      name_ar: p.nameAr,
      name_fr: p.nameFr,
      search_key: searchKeyFor(p.nameAr, p.nameFr, p.sku),
      category_id: p.categoryId,
      unit: p.unit,
      units_per_pack: p.unitsPerPack,
      cost_centimes: p.costCentimes,
      // A manual cost edit resets the average only when the shop has no stock history to protect.
      avg_cost_centimes: costChanged && current.stockThousandths <= 0 ? p.costCentimes : (current.avgCostCentimes ?? p.costCentimes),
      price_centimes: p.priceCentimes,
      wholesale_price_centimes: p.wholesalePriceCentimes,
      tax_bp: p.taxBp,
      min_stock_thousandths: p.minStockThousandths,
      track_stock: p.trackStock ? 1 : 0,
      active: active ? 1 : 0,
      is_quick_pick: p.isQuickPick ? 1 : 0,
      quick_pick_order: p.quickPickOrder,
      note: p.note,
      updated_at: now,
    };
    ctx.db
      .prepare(
        `UPDATE products SET sku=@sku, name_ar=@name_ar, name_fr=@name_fr, search_key=@search_key, category_id=@category_id,
                unit=@unit, units_per_pack=@units_per_pack, cost_centimes=@cost_centimes, avg_cost_centimes=@avg_cost_centimes,
                price_centimes=@price_centimes, wholesale_price_centimes=@wholesale_price_centimes, tax_bp=@tax_bp,
                min_stock_thousandths=@min_stock_thousandths, track_stock=@track_stock, active=@active,
                is_quick_pick=@is_quick_pick, quick_pick_order=@quick_pick_order, note=@note, updated_at=@updated_at
          WHERE id=@id`,
      )
      .run(row);
    enqueue(ctx.db, { table: 'products', rowId: id, op: 'update', payload: { ...row, store_id: storeId }, storeId, deviceId: ctx.deviceId }, now);
    writeSearchTokens(ctx.db, storeId, id, searchTokensFor(p.nameAr, p.nameFr, p.sku));

    if (patch.barcodes !== undefined) syncBarcodes(ctx, storeId, id, cleanBarcodes(patch.barcodes), now);

    if (priceChanged || costChanged) {
      writeAudit(ctx, {
        action: AUDIT_ACTIONS.priceChanged,
        userId: options.actor.userId,
        userName: options.actor.userName,
        entityTable: 'products',
        entityId: id,
        metadata: {
          nameAr: p.nameAr,
          price: { from: current.priceCentimes, to: p.priceCentimes },
          wholesale: { from: current.wholesalePriceCentimes, to: p.wholesalePriceCentimes },
          cost: { from: current.costCentimes, to: p.costCentimes },
        },
      });
    }

    const changed: Record<string, { from: unknown; to: unknown }> = {};
    const compare = (key: string, from: unknown, to: unknown): void => {
      if (from !== to) changed[key] = { from, to };
    };
    compare('nameAr', current.nameAr, p.nameAr);
    compare('nameFr', current.nameFr, p.nameFr);
    compare('sku', current.sku, p.sku);
    compare('categoryId', current.categoryId, p.categoryId);
    compare('unit', current.unit, p.unit);
    compare('unitsPerPack', current.unitsPerPack, p.unitsPerPack);
    compare('taxBp', current.taxBp, p.taxBp);
    compare('minStock', current.minStockThousandths, p.minStockThousandths);
    compare('trackStock', current.trackStock, p.trackStock);
    compare('active', current.active, active);
    if (patch.barcodes !== undefined) changed.barcodes = { from: current.barcodes.map((b) => b.barcode), to: patch.barcodes.map((b) => cleanBarcode(b.barcode)) };
    if (Object.keys(changed).length > 0) {
      writeAudit(ctx, {
        action: AUDIT_ACTIONS.productUpdated,
        userId: options.actor.userId,
        userName: options.actor.userName,
        entityTable: 'products',
        entityId: id,
        metadata: changed,
      });
    }
  });

  return getProduct(ctx, id, true);
}

/** Makes the product's barcodes equal `wanted`: adds new ones, removes missing ones, updates pack sizes. */
function syncBarcodes(ctx: AppContext, storeId: string, productId: string, wanted: { barcode: string; pack: number }[], now: string): void {
  const existing = ctx.db
    .prepare<[string], { id: string; barcode: string; pack_qty_thousandths: number; is_primary: number }>(
      'SELECT id, barcode, pack_qty_thousandths, is_primary FROM product_barcodes WHERE product_id = ? AND deleted_at IS NULL',
    )
    .all(productId);
  const wantedSet = new Set(wanted.map((w) => w.barcode));

  for (const e of existing) {
    if (!wantedSet.has(e.barcode)) {
      ctx.db.prepare('UPDATE product_barcodes SET deleted_at = ?, updated_at = ?, is_primary = 0 WHERE id = ?').run(now, now, e.id);
      enqueue(ctx.db, { table: 'product_barcodes', rowId: e.id, op: 'delete', payload: { id: e.id, store_id: storeId, deleted_at: now }, storeId, deviceId: ctx.deviceId }, now);
    }
  }
  wanted.forEach((w, i) => {
    const found = existing.find((e) => e.barcode === w.barcode);
    if (found === undefined) {
      insertBarcode(ctx, storeId, productId, w.barcode, w.pack, i === 0, now);
      return;
    }
    const primary = i === 0 ? 1 : 0;
    if (found.pack_qty_thousandths !== w.pack || found.is_primary !== primary) {
      ctx.db.prepare('UPDATE product_barcodes SET pack_qty_thousandths = ?, is_primary = ?, updated_at = ? WHERE id = ?').run(w.pack, primary, now, found.id);
      enqueue(
        ctx.db,
        { table: 'product_barcodes', rowId: found.id, op: 'update', payload: { id: found.id, store_id: storeId, pack_qty_thousandths: w.pack, is_primary: primary, updated_at: now }, storeId, deviceId: ctx.deviceId },
        now,
      );
    }
  });
}

/**
 * Removes a product from the catalogue. It is a SOFT delete: past sales and the
 * stock ledger keep pointing at the row, and its barcodes become free to reuse.
 */
export function deleteProduct(ctx: AppContext, id: string, actor: Actor): void {
  const storeId = requireStoreId(ctx);
  const now = ctx.now();
  withTransaction(ctx.db, () => {
    const current = getProduct(ctx, id, true);
    ctx.db.prepare('UPDATE products SET deleted_at = ?, active = 0, updated_at = ? WHERE id = ?').run(now, now, id);
    ctx.db.prepare('UPDATE product_barcodes SET deleted_at = ?, updated_at = ?, is_primary = 0 WHERE product_id = ? AND deleted_at IS NULL').run(now, now, id);
    ctx.db.prepare('DELETE FROM product_search_tokens WHERE product_id = ?').run(id);
    enqueue(ctx.db, { table: 'products', rowId: id, op: 'delete', payload: { id, store_id: storeId, deleted_at: now }, storeId, deviceId: ctx.deviceId }, now);
    writeAudit(ctx, {
      action: AUDIT_ACTIONS.productDeleted,
      userId: actor.userId,
      userName: actor.userName,
      entityTable: 'products',
      entityId: id,
      metadata: { nameAr: current.nameAr, stockThousandths: current.stockThousandths, barcodes: current.barcodes.map((b) => b.barcode) },
    });
  });
}
