import { afterEach, describe, expect, it } from 'vitest';
import { hasValidGs1Checksum } from '@grocerypos/shared';
import { generateCatalog } from '@main/demo/catalog.js';
import { seedCatalog } from '@main/demo/seed.js';
import { listProducts, searchProducts } from '@main/services/product-queries.js';
import { stockAlerts } from '@main/services/stock.service.js';
import { checkIntegrity } from '@main/db/integrity.js';
import { ImportSessions, commitImport, parseImportFile } from '@main/services/import.service.js';
import { toCsv } from '@grocerypos/shared';
import { makeCatalogFixture, type CatalogFixture } from './helpers/catalog.js';

let f: CatalogFixture | null = null;
afterEach(() => {
  f?.t.cleanup();
  f = null;
});

describe('generateCatalog', () => {
  it('is deterministic, unique and has valid EAN-13 barcodes', () => {
    const a = generateCatalog({ count: 500 });
    const b = generateCatalog({ count: 500 });
    expect(a).toEqual(b);
    expect(a).toHaveLength(500);
    expect(new Set(a.map((r) => r.barcode)).size).toBe(500);
    expect(new Set(a.map((r) => `${r.nameAr}|${r.nameFr}`)).size).toBe(500);
    expect(a.every((r) => hasValidGs1Checksum(r.barcode) && r.barcode.startsWith('613'))).toBe(true);
    expect(a.every((r) => r.priceDzd > 0 && r.costDzd > 0 && r.costDzd < r.priceDzd)).toBe(true);
    expect(a.every((r) => (r.unit === 'kg' ? true : Number.isInteger(r.stock)))).toBe(true);
  });

  it('has both Arabic and French names, several categories, some perishables and some stock-outs', () => {
    const a = generateCatalog({ count: 500 });
    expect(a.every((r) => /[؀-ۿ]/.test(r.nameAr) && /[A-Za-zÀ-ÿ]/.test(r.nameFr))).toBe(true);
    expect(new Set(a.map((r) => r.categoryAr)).size).toBeGreaterThanOrEqual(10);
    expect(a.filter((r) => r.expiresInDays !== null).length).toBeGreaterThan(30);
    expect(a.filter((r) => r.stock === 0).length).toBeGreaterThan(5);
    expect(a.filter((r) => r.unit === 'kg').length).toBeGreaterThan(10);
  });

  it('can produce 20 000 distinct products', () => {
    const a = generateCatalog({ count: 20_000 });
    expect(a).toHaveLength(20_000);
    expect(new Set(a.map((r) => r.barcode)).size).toBe(20_000);
  });
});

describe('seedCatalog (~500 products)', () => {
  it('seeds a believable shop, passes the integrity check, and is idempotent', () => {
    const x = (f = makeCatalogFixture('2026-03-14T08:00:00.000Z'));
    const first = seedCatalog(x.t.ctx, x.actor, { count: 500 });
    expect(first.products).toBe(500);
    expect(first.categories).toBeGreaterThanOrEqual(10);
    expect(checkIntegrity(x.t.ctx.db).ok).toBe(true);

    const second = seedCatalog(x.t.ctx, x.actor, { count: 500 });
    expect(second.products).toBe(0);
    expect(listProducts(x.t.ctx, {}, true).total).toBe(500);

    const alerts = stockAlerts(x.t.ctx);
    expect(alerts.counts.expired).toBeGreaterThan(0);
    expect(alerts.counts.expiring).toBeGreaterThan(0);
    expect(alerts.counts.out + alerts.counts.low).toBeGreaterThan(5);
  });
});

describe('performance at 20 000 products (spec §4.1: search < 100 ms)', () => {
  it('searches in well under 100 ms and imports 20 000 rows in one transaction', () => {
    const x = (f = makeCatalogFixture('2026-03-14T08:00:00.000Z'));

    // Build the file the way a shopkeeper would: a CSV, imported through the real importer.
    const rows = generateCatalog({ count: 20_000 });
    const csv = toCsv([
      ['barcode', 'name', 'Désignation', 'category', 'unit', 'price', 'cost', 'stock', 'min'],
      ...rows.map((r) => [r.barcode, r.nameAr, r.nameFr, r.categoryAr, r.unit === 'kg' ? 'kg' : 'piece', r.priceDzd, r.costDzd, r.stock, r.minStock]),
    ]);
    const sessions = new ImportSessions();
    const parsed = parseImportFile(sessions, { fileName: 'big.csv', bytes: new TextEncoder().encode(csv) });
    expect(parsed.rowCount).toBe(20_000);

    const t0 = performance.now();
    const result = commitImport(x.t.ctx, sessions, { parseId: parsed.parseId, mapping: parsed.suggestedMapping, options: { existing: 'skip', adjustExistingStock: false, createCategories: true } }, x.actor, { canEditPrice: true });
    const importMs = performance.now() - t0;
    expect(result.created).toBe(20_000);
    expect(result.errors).toBe(0);

    const queries = ['ح', 'حل', 'حليب', 'حليب صومام', 'الحليب', 'zuc', 'lait', 'huile', 'قهوة', 'شاي ممتاز', 'منظف', 'سكر 1 كغ', '613', rows[777]?.barcode ?? '', 'xyz-nothing'];
    // warm up the statement cache, then measure each query several times
    for (const q of queries) searchProducts(x.t.ctx, q, { canViewCost: false, limit: 30 });
    const times: number[] = [];
    for (let round = 0; round < 5; round++) {
      for (const q of queries) {
        const s = performance.now();
        searchProducts(x.t.ctx, q, { canViewCost: false, limit: 30 });
        times.push(performance.now() - s);
      }
    }
    times.sort((a, b) => a - b);
    const p50 = times[Math.floor(times.length * 0.5)] as number;
    const p95 = times[Math.floor(times.length * 0.95)] as number;
    const max = times.at(-1) as number;

    const s2 = performance.now();
    listProducts(x.t.ctx, { query: 'حليب', limit: 50 }, true);
    listProducts(x.t.ctx, { stock: 'low', limit: 50 }, true);
    const listMs = performance.now() - s2;

    const s3 = performance.now();
    const integrity = checkIntegrity(x.t.ctx.db);
    const integrityMs = performance.now() - s3;

    console.log(`[perf] 20k import ${importMs.toFixed(0)} ms | search p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${max.toFixed(1)} ms | 2 list queries ${listMs.toFixed(0)} ms | full integrity check ${integrityMs.toFixed(0)} ms`);

    expect(integrity.ok).toBe(true);
    expect(searchProducts(x.t.ctx, 'حليب', { canViewCost: true }).length).toBeGreaterThan(0);
    expect(p95).toBeLessThan(100);
    expect(max).toBeLessThan(100);
    expect(importMs).toBeLessThan(30_000);
  }, 120_000);
});
