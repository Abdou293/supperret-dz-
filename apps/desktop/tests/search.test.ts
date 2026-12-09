import { afterEach, describe, expect, it } from 'vitest';
import { searchProducts } from '@main/services/product-queries.js';
import { updateProduct } from '@main/services/products.service.js';
import { addProduct, makeCatalogFixture, type CatalogFixture } from './helpers/catalog.js';

let f: CatalogFixture | null = null;
afterEach(() => {
  f?.t.cleanup();
  f = null;
});

function seed(): CatalogFixture {
  const x = makeCatalogFixture();
  f = x;
  addProduct(x, { nameAr: 'حليب كامل الدسم', nameFr: 'Lait entier', barcodes: [{ barcode: '6130000000012' }] });
  addProduct(x, { nameAr: 'حليب مجفف للأطفال', nameFr: 'Lait infantile', barcodes: [{ barcode: '6130000000029' }] });
  addProduct(x, { nameAr: 'زيت المائدة', nameFr: 'Huile de table', sku: 'OIL-5L', barcodes: [{ barcode: '6130000000036' }] });
  addProduct(x, { nameAr: 'قهوة بن مطحون', nameFr: 'Café moulu', barcodes: [{ barcode: '6130000000043' }] });
  addProduct(x, { nameAr: 'ماء معدني', nameFr: 'Eau minérale 1.5L', barcodes: [{ barcode: 'WATER15' }] });
  return x;
}

const find = (x: CatalogFixture, q: string, extra: Partial<Parameters<typeof searchProducts>[2]> = {}): string[] =>
  searchProducts(x.t.ctx, q, { canViewCost: true, ...extra }).map((p) => p.nameAr);

describe('searchProducts', () => {
  it('matches the start of any word, in Arabic', () => {
    const x = seed();
    expect(find(x, 'حلي').sort()).toEqual(['حليب كامل الدسم', 'حليب مجفف للأطفال'].sort());
    expect(find(x, 'مجف')).toEqual(['حليب مجفف للأطفال']);
  });

  it('requires every typed word to match (AND), in any order', () => {
    const x = seed();
    expect(find(x, 'حليب كامل')).toEqual(['حليب كامل الدسم']);
    expect(find(x, 'كامل حليب')).toEqual(['حليب كامل الدسم']);
    expect(find(x, 'حليب زيت')).toEqual([]);
  });

  it('ignores diacritics, alef forms and ta-marbuta in both the stored name and the query', () => {
    const x = seed();
    expect(find(x, 'قَهْوَة')).toEqual(['قهوة بن مطحون']);
    expect(find(x, 'قهوه')).toEqual(['قهوة بن مطحون']);
    expect(find(x, 'اطفال')).toEqual(['حليب مجفف للأطفال']);
  });

  it('finds a word whether or not it is typed with the article ال', () => {
    const x = seed();
    expect(find(x, 'الحليب').sort()).toEqual(['حليب كامل الدسم', 'حليب مجفف للأطفال'].sort());
    expect(find(x, 'دسم')).toEqual(['حليب كامل الدسم']); // stored as "الدسم"
    expect(find(x, 'الدسم')).toEqual(['حليب كامل الدسم']);
    expect(find(x, 'المائدة')).toEqual(['زيت المائدة']);
    expect(find(x, 'مائدة')).toEqual(['زيت المائدة']);
  });

  it('finds by French name without accents or case', () => {
    const x = seed();
    expect(find(x, 'CAFE')).toEqual(['قهوة بن مطحون']);
    expect(find(x, 'minerale')).toEqual(['ماء معدني']);
    expect(find(x, 'lait inf')).toEqual(['حليب مجفف للأطفال']);
  });

  it('finds by SKU and by Western or Arabic-Indic digits', () => {
    const x = seed();
    expect(find(x, 'oil-5l')).toEqual(['زيت المائدة']);
    expect(find(x, '1.5l')).toEqual(['ماء معدني']);
    expect(find(x, '١٫٥')).toEqual(['ماء معدني']);
  });

  it('puts an exact barcode first and also matches a barcode prefix', () => {
    const x = seed();
    expect(find(x, '6130000000036')).toEqual(['زيت المائدة']);
    expect(find(x, '613000000004')).toEqual(['قهوة بن مطحون']);
    expect(find(x, 'water15')).toEqual(['ماء معدني']);
    expect(find(x, '6130000000')).toHaveLength(4);
  });

  it('hides inactive products unless asked', () => {
    const x = seed();
    const id = searchProducts(x.t.ctx, 'زيت', { canViewCost: true })[0]?.id as string;
    updateProduct(x.t.ctx, id, { active: false }, { actor: x.actor, canEditPrice: true });
    expect(find(x, 'زيت')).toEqual([]);
    expect(find(x, 'زيت', { includeInactive: true })).toEqual(['زيت المائدة']);
  });

  it('ranks names that START with the query first, then shorter names', () => {
    const x = seed();
    addProduct(x, { nameAr: 'بسكويت حليب', barcodes: [] });
    expect(find(x, 'حليب')[0]).toBe('حليب كامل الدسم');
    expect(find(x, 'حليب').at(-1)).toBe('بسكويت حليب');
  });

  it('returns nothing for empty or punctuation-only queries and respects the limit', () => {
    const x = seed();
    expect(find(x, '')).toEqual([]);
    expect(find(x, '  --  ')).toEqual([]);
    expect(searchProducts(x.t.ctx, 'حليب', { canViewCost: true, limit: 1 })).toHaveLength(1);
  });

  it('treats SQL wildcards and quotes as plain text', () => {
    const x = seed();
    expect(find(x, '%')).toEqual([]);
    expect(find(x, "' OR 1=1 --")).toEqual([]);
    expect(find(x, '_')).toEqual([]);
  });

  it('only searches the current shop', () => {
    const x = seed();
    const other = x.t.ctx.db.prepare("INSERT INTO stores (id, store_id, device_id, name, currency_label, created_at, updated_at) VALUES ('other-store','other-store','d','Other','DA','2026-01-01','2026-01-01')");
    other.run();
    x.t.ctx.db.prepare(
      `INSERT INTO products (id, store_id, device_id, name_ar, search_key, created_at, updated_at) VALUES ('p-other','other-store','d','حليب غريب','حليب غريب','2026-01-01','2026-01-01')`,
    ).run();
    x.t.ctx.db.prepare("INSERT INTO product_search_tokens (product_id, store_id, token) VALUES ('p-other','other-store','حليب')").run();
    expect(find(x, 'غريب')).toEqual([]);
    expect(find(x, 'حليب')).toHaveLength(2);
  });
});
