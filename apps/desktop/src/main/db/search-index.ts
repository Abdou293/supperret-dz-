import { normalizeSearch, stripArabicArticle } from '@grocerypos/shared';
import { withTransaction, type SqliteDb } from './connection.js';

/**
 * The product search index (`product_search_tokens` + `products.search_key`).
 *
 * It lives in the db layer, not in a service, because the start-up integrity
 * check must be able to rebuild it: a product with no tokens is invisible to
 * the cashier's search box, which in a shop is as bad as a deleted product.
 */

/** All the words a product can be found by: both names, the SKU. Deduplicated. */
export function searchTokensFor(nameAr: string, nameFr: string | null, sku: string | null): string[] {
  const words = normalizeSearch([nameAr, nameFr ?? '', sku ?? ''].join(' ')).split(' ').filter((w) => w !== '');
  // Index both "السكر" and "سكر": the cashier may type either.
  const withVariants = words.flatMap((w) => [w, stripArabicArticle(w)]);
  return [...new Set(withVariants)];
}

export function searchKeyFor(nameAr: string, nameFr: string | null, sku: string | null): string {
  return normalizeSearch([nameAr, nameFr ?? '', sku ?? ''].join(' '));
}

/** Rewrites one product's tokens. Called inside the caller's transaction. */
export function writeSearchTokens(db: SqliteDb, storeId: string, productId: string, tokens: readonly string[]): void {
  db.prepare('DELETE FROM product_search_tokens WHERE product_id = ?').run(productId);
  const insert = db.prepare('INSERT OR IGNORE INTO product_search_tokens (product_id, store_id, token) VALUES (?, ?, ?)');
  for (const t of tokens) insert.run(productId, storeId, t);
}

/** Rebuilds the whole search index (after a normalisation change, or as a repair). */
export function rebuildSearchIndex(db: SqliteDb): number {
  const rows = db
    .prepare<[], { id: string; store_id: string; name_ar: string; name_fr: string | null; sku: string | null }>(
      'SELECT id, store_id, name_ar, name_fr, sku FROM products WHERE deleted_at IS NULL',
    )
    .all();
  const update = db.prepare('UPDATE products SET search_key = ? WHERE id = ?');
  withTransaction(db, () => {
    db.prepare('DELETE FROM product_search_tokens').run();
    for (const r of rows) {
      update.run(searchKeyFor(r.name_ar, r.name_fr, r.sku), r.id);
      writeSearchTokens(db, r.store_id, r.id, searchTokensFor(r.name_ar, r.name_fr, r.sku));
    }
  });
  return rows.length;
}

