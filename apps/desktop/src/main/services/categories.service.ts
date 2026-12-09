import { AppError, normalizeSearch, uuidv7, type Category } from '@grocerypos/shared';
import { withTransaction } from '../db/connection.js';
import { AUDIT_ACTIONS, writeAudit } from './audit.service.js';
import { requireStoreId, type AppContext } from './context.js';
import { enqueue } from './outbox.service.js';
import { assertInt, assertText } from './validate.js';

interface CategoryRow {
  id: string;
  name_ar: string;
  name_fr: string | null;
  sort_order: number;
  color: string | null;
  product_count: number;
}

const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

function map(row: CategoryRow): Category {
  return {
    id: row.id,
    nameAr: row.name_ar,
    nameFr: row.name_fr,
    sortOrder: row.sort_order,
    color: row.color,
    productCount: row.product_count,
  };
}

export function listCategories(ctx: AppContext): Category[] {
  const storeId = requireStoreId(ctx);
  return ctx.db
    .prepare<[string], CategoryRow>(
      `SELECT c.id, c.name_ar, c.name_fr, c.sort_order, c.color,
              (SELECT COUNT(*) FROM products p
                WHERE p.category_id = c.id AND p.deleted_at IS NULL AND p.active = 1) AS product_count
         FROM categories c
        WHERE c.store_id = ? AND c.deleted_at IS NULL
        ORDER BY c.sort_order, c.name_ar`,
    )
    .all(storeId)
    .map(map);
}

export interface SaveCategoryInput {
  id?: string;
  nameAr: string;
  nameFr?: string | null;
  sortOrder?: number;
  color?: string | null;
}

export interface Actor {
  userId: string | null;
  userName: string | null;
}

/** Creates (no `id`) or updates a category. Names are unique per shop, ignoring accents and alef forms. */
export function saveCategory(ctx: AppContext, input: SaveCategoryInput, actor: Actor): Category {
  const storeId = requireStoreId(ctx);
  const nameAr = assertText(input.nameAr, 'nameAr', { required: true, max: 60 }) as string;
  const nameFr = assertText(input.nameFr, 'nameFr', { required: false, max: 60 });
  const sortOrder = input.sortOrder === undefined ? undefined : assertInt(input.sortOrder, 'sortOrder', { min: 0, max: 9999, messageKey: 'products.error.bad_text' });
  const color = input.color ?? null;
  if (color !== null && !COLOR_PATTERN.test(color)) {
    throw AppError.validation('color must look like #1a2b3c', { field: 'color' });
  }
  const now = ctx.now();

  return withTransaction(ctx.db, () => {
    const wanted = normalizeSearch(nameAr);
    const clash = listCategories(ctx).find((c) => c.id !== input.id && normalizeSearch(c.nameAr) === wanted);
    if (clash !== undefined) {
      throw new AppError('CONFLICT', `category "${nameAr}" already exists`, {
        messageKey: 'categories.error.name_taken',
        details: { name: nameAr },
      });
    }

    if (input.id === undefined) {
      const id = uuidv7();
      const next =
        ctx.db.prepare<[string], { m: number | null }>('SELECT MAX(sort_order) AS m FROM categories WHERE store_id = ?').get(storeId)?.m ?? 0;
      const row = {
        id,
        store_id: storeId,
        device_id: ctx.deviceId,
        name_ar: nameAr,
        name_fr: nameFr,
        sort_order: sortOrder ?? next + 10,
        color,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      };
      ctx.db
        .prepare(
          `INSERT INTO categories (id, store_id, device_id, name_ar, name_fr, sort_order, color, created_at, updated_at, deleted_at)
           VALUES (@id, @store_id, @device_id, @name_ar, @name_fr, @sort_order, @color, @created_at, @updated_at, @deleted_at)`,
        )
        .run(row);
      enqueue(ctx.db, { table: 'categories', rowId: id, op: 'insert', payload: row, storeId, deviceId: ctx.deviceId }, now);
      writeAudit(ctx, {
        action: AUDIT_ACTIONS.categoryCreated,
        userId: actor.userId,
        userName: actor.userName,
        entityTable: 'categories',
        entityId: id,
        metadata: { nameAr },
      });
      return findOne(ctx, id);
    }

    const existing = ctx.db
      .prepare<[string, string], { sort_order: number }>('SELECT sort_order FROM categories WHERE id = ? AND store_id = ? AND deleted_at IS NULL')
      .get(input.id, storeId);
    if (existing === undefined) throw AppError.notFound('Category', input.id);

    const row = {
      id: input.id,
      name_ar: nameAr,
      name_fr: nameFr,
      sort_order: sortOrder ?? existing.sort_order,
      color,
      updated_at: now,
    };
    ctx.db
      .prepare('UPDATE categories SET name_ar=@name_ar, name_fr=@name_fr, sort_order=@sort_order, color=@color, updated_at=@updated_at WHERE id=@id')
      .run(row);
    enqueue(ctx.db, { table: 'categories', rowId: input.id, op: 'update', payload: { ...row, store_id: storeId }, storeId, deviceId: ctx.deviceId }, now);
    writeAudit(ctx, {
      action: AUDIT_ACTIONS.categoryUpdated,
      userId: actor.userId,
      userName: actor.userName,
      entityTable: 'categories',
      entityId: input.id,
      metadata: { nameAr },
    });
    return findOne(ctx, input.id);
  });
}

function findOne(ctx: AppContext, id: string): Category {
  const found = listCategories(ctx).find((c) => c.id === id);
  if (found === undefined) throw AppError.notFound('Category', id);
  return found;
}

/**
 * Soft-deletes a category. Its products are NOT deleted: they move to
 * "no category" so nothing disappears from the till by accident.
 */
export function deleteCategory(ctx: AppContext, id: string, actor: Actor): { movedProducts: number } {
  const storeId = requireStoreId(ctx);
  const now = ctx.now();
  return withTransaction(ctx.db, () => {
    const exists = ctx.db
      .prepare<[string, string], { name_ar: string }>('SELECT name_ar FROM categories WHERE id = ? AND store_id = ? AND deleted_at IS NULL')
      .get(id, storeId);
    if (exists === undefined) throw AppError.notFound('Category', id);

    const affected = ctx.db
      .prepare<[string], { id: string }>('SELECT id FROM products WHERE category_id = ? AND deleted_at IS NULL')
      .all(id);
    ctx.db.prepare('UPDATE products SET category_id = NULL, updated_at = ? WHERE category_id = ?').run(now, id);
    for (const p of affected) {
      enqueue(ctx.db, { table: 'products', rowId: p.id, op: 'update', payload: { id: p.id, store_id: storeId, category_id: null, updated_at: now }, storeId, deviceId: ctx.deviceId }, now);
    }
    ctx.db.prepare('UPDATE categories SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, id);
    enqueue(ctx.db, { table: 'categories', rowId: id, op: 'delete', payload: { id, store_id: storeId, deleted_at: now }, storeId, deviceId: ctx.deviceId }, now);
    writeAudit(ctx, {
      action: AUDIT_ACTIONS.categoryDeleted,
      userId: actor.userId,
      userName: actor.userName,
      entityTable: 'categories',
      entityId: id,
      metadata: { nameAr: exists.name_ar, movedProducts: affected.length },
    });
    return { movedProducts: affected.length };
  });
}

/** Finds a category by (normalised) Arabic or French name — used by the importer. */
export function findCategoryByName(ctx: AppContext, name: string): Category | null {
  const wanted = normalizeSearch(name);
  if (wanted === '') return null;
  return (
    listCategories(ctx).find(
      (c) => normalizeSearch(c.nameAr) === wanted || (c.nameFr !== null && normalizeSearch(c.nameFr) === wanted),
    ) ?? null
  );
}
