import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '@grocerypos/shared';
import { adjustStock, receiveStock, recordMovement, recordWaste, stockAlerts, stockCard, stockOf } from '@main/services/stock.service.js';
import { getProduct } from '@main/services/product-queries.js';
import { checkIntegrity, rebuildBatchCache, repairDerivedData } from '@main/db/integrity.js';
import { listAudit } from '@main/services/audit.service.js';
import { addProduct, makeCatalogFixture, type CatalogFixture } from './helpers/catalog.js';

let f: CatalogFixture | null = null;
afterEach(() => {
  f?.t.cleanup();
  f = null;
});
const fx = (iso?: string): CatalogFixture => (f = makeCatalogFixture(iso));

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof AppError ? `${error.code}:${error.messageKey}` : `other:${String(error)}`;
  }
  return 'no-error';
}
const ledgerSum = (x: CatalogFixture, productId: string): number =>
  (x.t.ctx.db.prepare('SELECT COALESCE(SUM(qty_thousandths),0) AS s FROM stock_movements WHERE product_id = ?').get(productId) as { s: number }).s;

describe('the ledger is the truth', () => {
  it('keeps the cache equal to the sum of movements through a mixed sequence', () => {
    const x = fx();
    const p = addProduct(x, {}, { qtyThousandths: 10_000 });
    receiveStock(x.t.ctx, { productId: p.id, qtyThousandths: 5000, unitCostCentimes: 11_000 }, x.actor);
    recordMovement(x.t.ctx, { productId: p.id, type: 'sale_out', qtyThousandths: -3000 });
    recordMovement(x.t.ctx, { productId: p.id, type: 'return_in', qtyThousandths: 1000 });
    recordWaste(x.t.ctx, { productId: p.id, qtyThousandths: 2000, reason: 'expired' }, x.actor);
    adjustStock(x.t.ctx, { productId: p.id, deltaThousandths: -1000, reason: 'lost' }, x.actor);

    expect(stockOf(x.t.ctx, p.id)).toBe(10_000 + 5000 - 3000 + 1000 - 2000 - 1000);
    expect(stockOf(x.t.ctx, p.id)).toBe(ledgerSum(x, p.id));
    expect(checkIntegrity(x.t.ctx.db).ok).toBe(true);
  });

  it('refuses the wrong sign for a movement type', () => {
    const x = fx();
    const p = addProduct(x);
    expect(code(() => recordMovement(x.t.ctx, { productId: p.id, type: 'sale_out', qtyThousandths: 1000 }))).toBe('VALIDATION:stock.error.sign');
    expect(code(() => recordMovement(x.t.ctx, { productId: p.id, type: 'purchase_in', qtyThousandths: -1000 }))).toBe('VALIDATION:stock.error.sign');
    expect(code(() => recordMovement(x.t.ctx, { productId: p.id, type: 'waste', qtyThousandths: 1000 }))).toBe('VALIDATION:stock.error.sign');
    expect(code(() => recordMovement(x.t.ctx, { productId: p.id, type: 'adjustment', qtyThousandths: 0 }))).toBe('VALIDATION:stock.error.zero_qty');
  });

  it('is append-only: a movement cannot be edited or deleted, even by SQL', () => {
    const x = fx();
    const p = addProduct(x, {}, { qtyThousandths: 1000 });
    expect(() => x.t.ctx.db.prepare('UPDATE stock_movements SET qty_thousandths = 9999 WHERE product_id = ?').run(p.id)).toThrow(/append-only/);
    expect(() => x.t.ctx.db.prepare('DELETE FROM stock_movements WHERE product_id = ?').run(p.id)).toThrow(/append-only/);
  });

  it('allows stock to go negative (a sale must never be blocked by a wrong count) and flags it', () => {
    const x = fx();
    const p = addProduct(x, {}, { qtyThousandths: 1000 });
    recordMovement(x.t.ctx, { productId: p.id, type: 'sale_out', qtyThousandths: -3000 });
    expect(stockOf(x.t.ctx, p.id)).toBe(-2000);
    expect(stockAlerts(x.t.ctx).alerts.find((a) => a.productId === p.id)?.kind).toBe('negative');
  });

  it('refuses movements for products that do not track stock', () => {
    const x = fx();
    const p = addProduct(x, { trackStock: false, barcodes: [] });
    expect(code(() => recordMovement(x.t.ctx, { productId: p.id, type: 'purchase_in', qtyThousandths: 1000 }))).toBe('VALIDATION:stock.error.not_tracked');
  });

  it('refuses fractions of a piece but allows them for kilos', () => {
    const x = fx();
    const piece = addProduct(x, { barcodes: [] });
    const kg = addProduct(x, { nameAr: 'طماطم', unit: 'kg', barcodes: [] });
    expect(code(() => receiveStock(x.t.ctx, { productId: piece.id, qtyThousandths: 1500 }, x.actor))).toBe('VALIDATION:stock.error.whole_units_only');
    receiveStock(x.t.ctx, { productId: kg.id, qtyThousandths: 1500 }, x.actor);
    expect(stockOf(x.t.ctx, kg.id)).toBe(1500);
  });

  it('rolls the whole movement back if the batch is not the product\'s', () => {
    const x = fx();
    const a = addProduct(x, { barcodes: [] });
    const b = addProduct(x, { nameAr: 'آخر', barcodes: [] });
    receiveStock(x.t.ctx, { productId: a.id, qtyThousandths: 1000, batchCode: 'L1', expiryDate: '2027-01-01' }, x.actor);
    const batchId = (x.t.ctx.db.prepare('SELECT id FROM product_batches').get() as { id: string }).id;
    expect(code(() => recordMovement(x.t.ctx, { productId: b.id, type: 'purchase_in', qtyThousandths: 1000, batchId }))).toBe('NOT_FOUND:errors.not_found');
    expect(stockOf(x.t.ctx, b.id)).toBe(0);
  });
});

describe('receiveStock and costs', () => {
  it('moves last cost and weighted-average cost', () => {
    const x = fx();
    const p = addProduct(x, { costCentimes: 10_000 }, { qtyThousandths: 10_000 }); // 10 pcs @ 100 DA
    receiveStock(x.t.ctx, { productId: p.id, qtyThousandths: 10_000, unitCostCentimes: 12_000 }, x.actor); // 10 more @ 120 DA
    const after = getProduct(x.t.ctx, p.id, true);
    expect(after.costCentimes).toBe(12_000);
    expect(after.avgCostCentimes).toBe(11_000);
    expect(after.stockThousandths).toBe(20_000);
  });

  it('merges a repeat delivery of the same batch and expiry into one batch', () => {
    const x = fx();
    const p = addProduct(x, { barcodes: [] });
    receiveStock(x.t.ctx, { productId: p.id, qtyThousandths: 5000, batchCode: 'L7', expiryDate: '2027-06-30' }, x.actor);
    receiveStock(x.t.ctx, { productId: p.id, qtyThousandths: 3000, batchCode: 'L7', expiryDate: '2027-06-30' }, x.actor);
    receiveStock(x.t.ctx, { productId: p.id, qtyThousandths: 2000, batchCode: 'L8', expiryDate: '2027-09-30' }, x.actor);
    const card = stockCard(x.t.ctx, p.id, { canViewCost: true });
    expect(card.batches.map((b) => [b.batchCode, b.qtyThousandths])).toEqual([
      ['L7', 8000],
      ['L8', 2000],
    ]);
    expect(card.balanceThousandths).toBe(10_000);
  });

  it('validates the expiry date', () => {
    const x = fx();
    const p = addProduct(x, { barcodes: [] });
    for (const bad of ['2027-02-30', '30/06/2027', '2027-13-01', 'tomorrow', '1999-01-01']) {
      expect(code(() => receiveStock(x.t.ctx, { productId: p.id, qtyThousandths: 1000, expiryDate: bad }, x.actor))).toBe('VALIDATION:stock.error.bad_date');
    }
    expect(stockOf(x.t.ctx, p.id)).toBe(0);
  });

  it('a customer return does not change cost', () => {
    const x = fx();
    const p = addProduct(x, { costCentimes: 10_000 }, { qtyThousandths: 5000 });
    receiveStock(x.t.ctx, { productId: p.id, qtyThousandths: 1000, unitCostCentimes: 99_000, type: 'return_in' }, x.actor);
    expect(getProduct(x.t.ctx, p.id, true).avgCostCentimes).toBe(10_000);
  });
});

describe('adjustStock and waste', () => {
  it('"the shelf holds N" computes the delta itself', () => {
    const x = fx();
    const p = addProduct(x, {}, { qtyThousandths: 10_000 });
    const r = adjustStock(x.t.ctx, { productId: p.id, newQtyThousandths: 7000, reason: 'count_correction' }, x.actor);
    expect(r.deltaThousandths).toBe(-3000);
    expect(r.balanceThousandths).toBe(7000);
  });

  it('needs exactly one of delta / new quantity, and a real change', () => {
    const x = fx();
    const p = addProduct(x, {}, { qtyThousandths: 2000 });
    expect(code(() => adjustStock(x.t.ctx, { productId: p.id, reason: 'found' }, x.actor))).toBe('VALIDATION:stock.error.delta_or_new');
    expect(code(() => adjustStock(x.t.ctx, { productId: p.id, deltaThousandths: 1000, newQtyThousandths: 3000, reason: 'found' }, x.actor))).toBe('VALIDATION:stock.error.delta_or_new');
    expect(code(() => adjustStock(x.t.ctx, { productId: p.id, newQtyThousandths: 2000, reason: 'found' }, x.actor))).toBe('VALIDATION:stock.error.no_change');
  });

  it('"other" needs a note; every adjustment and waste is audited with who and why', () => {
    const x = fx();
    const p = addProduct(x, {}, { qtyThousandths: 5000 });
    expect(code(() => adjustStock(x.t.ctx, { productId: p.id, deltaThousandths: -1000, reason: 'other' }, x.actor))).toBe('VALIDATION:stock.error.note_required');
    adjustStock(x.t.ctx, { productId: p.id, deltaThousandths: -1000, reason: 'theft', note: 'مفقود من الرف' }, x.actor);
    recordWaste(x.t.ctx, { productId: p.id, qtyThousandths: 1000, reason: 'damaged' }, x.actor);
    const adj = listAudit(x.t.ctx.db, x.storeId, { action: 'stock.adjusted' });
    const waste = listAudit(x.t.ctx.db, x.storeId, { action: 'stock.waste' });
    expect(adj).toHaveLength(1);
    expect(adj[0]?.reason).toBe('theft');
    expect(adj[0]?.userName).toBe('عبد القادر');
    expect(waste).toHaveLength(1);
  });

  it('waste is valued at average cost in the audit trail', () => {
    const x = fx();
    const p = addProduct(x, { costCentimes: 8000 }, { qtyThousandths: 5000 });
    recordWaste(x.t.ctx, { productId: p.id, qtyThousandths: 2000, reason: 'expired' }, x.actor);
    const e = listAudit(x.t.ctx.db, x.storeId, { action: 'stock.waste' })[0];
    expect(JSON.stringify(e?.metadata)).toContain('"valueCentimes":8000');
  });

  it('adjusting a batch updates that batch', () => {
    const x = fx();
    const p = addProduct(x, { barcodes: [] });
    receiveStock(x.t.ctx, { productId: p.id, qtyThousandths: 6000, batchCode: 'B1', expiryDate: '2027-01-01' }, x.actor);
    const batchId = (x.t.ctx.db.prepare('SELECT id FROM product_batches').get() as { id: string }).id;
    recordWaste(x.t.ctx, { productId: p.id, qtyThousandths: 2000, reason: 'expired', batchId }, x.actor);
    expect(stockCard(x.t.ctx, p.id, { canViewCost: true }).batches[0]?.qtyThousandths).toBe(4000);
  });
});

describe('stockCard', () => {
  it('lists movements newest first with a correct running balance', () => {
    const x = fx('2026-03-14T08:00:00.000Z');
    const p = addProduct(x, {}, { qtyThousandths: 10_000 });
    x.t.advance(60_000);
    recordMovement(x.t.ctx, { productId: p.id, type: 'sale_out', qtyThousandths: -4000 });
    x.t.advance(60_000);
    receiveStock(x.t.ctx, { productId: p.id, qtyThousandths: 6000, unitCostCentimes: 11_000 }, x.actor);

    const card = stockCard(x.t.ctx, p.id, { canViewCost: true });
    expect(card.movements.map((m) => [m.movementType, m.qtyThousandths, m.balanceThousandths])).toEqual([
      ['purchase_in', 6000, 12_000],
      ['sale_out', -4000, 6000],
      ['opening', 10_000, 10_000],
    ]);
    expect(card.totalMovements).toBe(3);
    expect(card.balanceThousandths).toBe(12_000);
  });

  it('pages, and hides unit costs from users without product.view_cost', () => {
    const x = fx();
    const p = addProduct(x, {}, { qtyThousandths: 1000 });
    for (let i = 0; i < 5; i++) recordMovement(x.t.ctx, { productId: p.id, type: 'purchase_in', qtyThousandths: 1000, unitCostCentimes: 5000 });
    expect(stockCard(x.t.ctx, p.id, { canViewCost: true, limit: 2 }).movements).toHaveLength(2);
    expect(stockCard(x.t.ctx, p.id, { canViewCost: true, limit: 2, offset: 4 }).movements).toHaveLength(2);
    const blind = stockCard(x.t.ctx, p.id, { canViewCost: false });
    expect(blind.movements.every((m) => m.unitCostCentimes === null)).toBe(true);
    expect(blind.product.costCentimes).toBeNull();
  });
});

describe('stockAlerts', () => {
  it('reports expired, expiring, out, low and negative — and ignores healthy stock', () => {
    const x = fx('2026-03-14T08:00:00.000Z');
    const expired = addProduct(x, { nameAr: 'لبن منتهي', barcodes: [] }, { qtyThousandths: 4000, expiryDate: '2026-03-01' });
    const soon = addProduct(x, { nameAr: 'جبن قريب', barcodes: [] }, { qtyThousandths: 2000, expiryDate: '2026-04-05' });
    addProduct(x, { nameAr: 'ياغورت بعيد', barcodes: [] }, { qtyThousandths: 2000, expiryDate: '2026-12-01' });
    addProduct(x, { nameAr: 'ماء نفد', barcodes: [], minStockThousandths: 6000 });
    addProduct(x, { nameAr: 'سكر ناقص', barcodes: [], minStockThousandths: 6000 }, { qtyThousandths: 5000 });
    addProduct(x, { nameAr: 'ملح كاف', barcodes: [], minStockThousandths: 6000 }, { qtyThousandths: 50_000 });
    const neg = addProduct(x, { nameAr: 'رز سالب', barcodes: [] }, { qtyThousandths: 1000 });
    recordMovement(x.t.ctx, { productId: neg.id, type: 'sale_out', qtyThousandths: -2000 });

    const { alerts, counts } = stockAlerts(x.t.ctx);
    const byName = Object.fromEntries(alerts.map((a) => [a.nameAr, a.kind]));
    expect(byName['لبن منتهي']).toBe('expired');
    expect(byName['جبن قريب']).toBe('expiring'); // 22 days < the 30-day default warning
    expect(byName['ماء نفد']).toBe('out');
    expect(byName['سكر ناقص']).toBe('low');
    expect(byName['رز سالب']).toBe('negative');
    expect(byName['ياغورت بعيد']).toBeUndefined();
    expect(byName['ملح كاف']).toBeUndefined();
    expect(counts).toEqual({ expired: 1, expiring: 1, negative: 1, out: 1, low: 1 });
    expect(alerts.map((a) => a.kind)).toEqual(['expired', 'negative', 'out', 'expiring', 'low']); // most urgent first
    expect(alerts.find((a) => a.productId === expired.id)?.daysToExpiry).toBe(-13);
    expect(alerts.find((a) => a.productId === soon.id)?.daysToExpiry).toBe(22);
  });

  it('stops warning about a batch once it is sold out or written off', () => {
    const x = fx('2026-03-14T08:00:00.000Z');
    const p = addProduct(x, { barcodes: [] }, { qtyThousandths: 3000, expiryDate: '2026-03-01' });
    expect(stockAlerts(x.t.ctx).counts.expired).toBe(1);
    const batchId = (x.t.ctx.db.prepare('SELECT id FROM product_batches').get() as { id: string }).id;
    recordWaste(x.t.ctx, { productId: p.id, qtyThousandths: 3000, reason: 'expired', batchId }, x.actor);
    expect(stockAlerts(x.t.ctx).counts.expired).toBe(0);
  });

  it('ignores inactive and untracked products', () => {
    const x = fx();
    addProduct(x, { barcodes: [], trackStock: false, minStockThousandths: 5000 });
    expect(stockAlerts(x.t.ctx).alerts).toHaveLength(0);
  });
});

describe('integrity covers the new caches', () => {
  it('detects and repairs a wrong batch quantity', () => {
    const x = fx();
    const p = addProduct(x, { barcodes: [] }, { qtyThousandths: 4000, batchCode: 'Z', expiryDate: '2027-01-01' });
    x.t.ctx.db.prepare('UPDATE product_batches SET qty_thousandths = 123 WHERE product_id = ?').run(p.id);
    const report = checkIntegrity(x.t.ctx.db);
    expect(report.ok).toBe(false);
    expect(report.batchMismatches).toHaveLength(1);
    expect(rebuildBatchCache(x.t.ctx.db)).toBe(1);
    expect(checkIntegrity(x.t.ctx.db).ok).toBe(true);
  });

  it('detects a product missing from the search index and rebuilds it', () => {
    const x = fx();
    addProduct(x);
    x.t.ctx.db.prepare('DELETE FROM product_search_tokens').run();
    const report = checkIntegrity(x.t.ctx.db);
    expect(report.catalogGaps.productsWithoutTokens).toBe(1);
    expect(report.ok).toBe(false);
    expect(repairDerivedData(x.t.ctx.db).searchIndexProducts).toBe(1);
    expect(checkIntegrity(x.t.ctx.db).ok).toBe(true);
  });

  it('detects a missing stock-cache row and a drifted cache', () => {
    const x = fx();
    const p = addProduct(x, {}, { qtyThousandths: 2000 });
    x.t.ctx.db.prepare('UPDATE product_stock SET qty_thousandths = 777 WHERE product_id = ?').run(p.id);
    expect(checkIntegrity(x.t.ctx.db).stockMismatches).toHaveLength(1);
    x.t.ctx.db.prepare('DELETE FROM product_stock').run();
    expect(checkIntegrity(x.t.ctx.db).catalogGaps.productsWithoutStockRow).toBe(1);
    repairDerivedData(x.t.ctx.db);
    expect(checkIntegrity(x.t.ctx.db).ok).toBe(true);
    expect(stockOf(x.t.ctx, p.id)).toBe(2000);
  });
});
