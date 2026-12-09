import type { ProductInput } from '@grocerypos/shared';
import { createProduct } from '@main/services/products.service.js';
import type { Actor } from '@main/services/stock.service.js';
import { makeTestContext, seedStore, type TestCtx } from './context.js';

export interface CatalogFixture {
  t: TestCtx;
  storeId: string;
  ownerId: string;
  actor: Actor;
}

/** A store with an owner, ready for catalogue tests. */
export function makeCatalogFixture(startIso?: string): CatalogFixture {
  const t = makeTestContext(startIso === undefined ? {} : { startIso });
  const { storeId, ownerUserId } = seedStore(t);
  return { t, storeId, ownerId: ownerUserId, actor: { userId: ownerUserId, userName: 'عبد القادر' } };
}

export function addProduct(
  f: CatalogFixture,
  overrides: Partial<ProductInput> = {},
  opening?: { qtyThousandths: number; batchCode?: string | null; expiryDate?: string | null },
) {
  return createProduct(
    f.t.ctx,
    {
      nameAr: 'حليب كامل الدسم',
      nameFr: 'Lait entier',
      priceCentimes: 14_000,
      costCentimes: 11_000,
      unit: 'piece',
      barcodes: [{ barcode: '6130000000012' }],
      ...overrides,
    },
    { actor: f.actor, opening: opening ?? null },
  );
}
