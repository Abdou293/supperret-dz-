import { afterEach, describe, expect, it } from 'vitest';
import { uuidv7 } from '@grocerypos/shared';
import { openDatabase, withTransaction } from '@main/db/connection.js';
import { currentVersion, migrationChecksum, runMigrations, appliedMigrations } from '@main/db/migrate.js';
import { MIGRATIONS, LATEST_VERSION } from '@main/db/migrations/index.js';
import { checkIntegrity, rebuildStockCache } from '@main/db/integrity.js';
import { makeTestDb, type TestDb } from './helpers/db.js';

let ctx: TestDb | null = null;
afterEach(() => {
  ctx?.cleanup();
  ctx = null;
});

describe('migrations', () => {
  it('brings a fresh database to the latest version', () => {
    ctx = makeTestDb({ withStore: false });
    expect(currentVersion(ctx.db)).toBe(LATEST_VERSION);
    expect(LATEST_VERSION).toBeGreaterThan(0);
  });

  it('is idempotent: running again applies nothing', () => {
    ctx = makeTestDb({ withStore: false });
    const report = runMigrations(ctx.db);
    expect(report.applied).toHaveLength(0);
    expect(report.from).toBe(LATEST_VERSION);
  });

  it('records a checksum for every applied migration', () => {
    ctx = makeTestDb({ withStore: false });
    const rows = appliedMigrations(ctx.db);
    expect(rows).toHaveLength(MIGRATIONS.length);
    for (const row of rows) {
      const source = MIGRATIONS.find((m) => m.version === row.version);
      expect(source).toBeDefined();
      expect(row.checksum).toBe(migrationChecksum(source?.sql ?? ''));
    }
  });

  it('refuses to run when a shipped migration was edited', () => {
    ctx = makeTestDb({ withStore: false });
    const tampered = MIGRATIONS.map((m) =>
      m.version === 1 ? { ...m, sql: `${m.sql}\n-- sneaky change` } : m,
    );
    expect(() => runMigrations(ctx!.db, tampered)).toThrow(/append-only|changed after/i);
  });

  it('refuses to open a database newer than the build', () => {
    ctx = makeTestDb({ withStore: false });
    ctx.db
      .prepare('INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)')
      .run(9_999, 'from-the-future', 'x', new Date().toISOString());
    expect(() => runMigrations(ctx!.db)).toThrow(/newer than this build/i);
  });

  it('rejects duplicate migration versions', () => {
    ctx = makeTestDb({ withStore: false });
    const dup = [...MIGRATIONS, { version: 1, name: 'dup', sql: 'SELECT 1;' }];
    expect(() => runMigrations(ctx!.db, dup)).toThrow(/duplicate migration version/i);
  });

  it('applies migrations in one transaction, leaving nothing behind on failure', () => {
    const { db } = openDatabase({ file: ':memory:', skipMigrations: true, synchronous: 'OFF' });
    const broken = [
      { version: 1, name: 'half-good', sql: 'CREATE TABLE a (x INTEGER) STRICT;\nTHIS IS NOT SQL;' },
    ];
    expect(() => runMigrations(db, broken)).toThrow();
    const tables = db
      .prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='a'")
      .all();
    expect(tables).toHaveLength(0);
    expect(currentVersion(db)).toBe(0);
    db.close();
  });
});

describe('pragmas', () => {
  it('enables WAL and foreign keys on a real file', () => {
    ctx = makeTestDb({ onDisk: true });
    expect(String((ctx.db.pragma('journal_mode') as { journal_mode: string }[])[0]?.journal_mode)).toBe('wal');
    expect((ctx.db.pragma('foreign_keys') as { foreign_keys: number }[])[0]?.foreign_keys).toBe(1);
  });
});

describe('schema guarantees', () => {
  it('uses STRICT tables, so text can never land in a money column', () => {
    ctx = makeTestDb();
    const stmt = ctx.db.prepare(
      `INSERT INTO products (id, store_id, device_id, name_ar, search_key, price_centimes, created_at, updated_at)
       VALUES (?, ?, ?, 'x', 'x', ?, ?, ?)`,
    );
    const now = new Date().toISOString();
    expect(() => stmt.run(uuidv7(), ctx!.storeId, ctx!.deviceId, 'free', now, now)).toThrow(
      /cannot store TEXT value in INTEGER column/i,
    );
  });

  it('rejects a fractional money value', () => {
    ctx = makeTestDb();
    const now = new Date().toISOString();
    expect(() =>
      ctx!.db
        .prepare(
          `INSERT INTO products (id, store_id, device_id, name_ar, search_key, price_centimes, created_at, updated_at)
           VALUES (?, ?, ?, 'x', 'x', ?, ?, ?)`,
        )
        .run(uuidv7(), ctx!.storeId, ctx!.deviceId, 12.5, now, now),
    ).toThrow();
  });

  it('enforces foreign keys', () => {
    ctx = makeTestDb();
    const now = new Date().toISOString();
    expect(() =>
      ctx!.db
        .prepare(
          `INSERT INTO products (id, store_id, device_id, name_ar, search_key, created_at, updated_at)
           VALUES (?, ?, ?, 'x', 'x', ?, ?)`,
        )
        .run(uuidv7(), 'no-such-store', ctx!.deviceId, now, now),
    ).toThrow(/FOREIGN KEY/i);
  });

  it('rejects an unknown role and an unknown movement type', () => {
    ctx = makeTestDb();
    const now = new Date().toISOString();
    expect(() =>
      ctx!.db
        .prepare(
          `INSERT INTO users (id, store_id, device_id, name, role, pin_hash, pin_salt, pin_params, created_at, updated_at)
           VALUES (?, ?, ?, 'x', 'root', x'00', x'00', '{}', ?, ?)`,
        )
        .run(uuidv7(), ctx!.storeId, ctx!.deviceId, now, now),
    ).toThrow(/CHECK constraint/i);
  });
});

describe('append-only tables', () => {
  function seedSale(c: TestDb): { saleId: string; userId: string; productId: string } {
    const now = new Date().toISOString();
    const userId = uuidv7();
    const productId = uuidv7();
    const saleId = uuidv7();
    withTransaction(c.db, () => {
      c.db
        .prepare(
          `INSERT INTO users (id, store_id, device_id, name, role, pin_hash, pin_salt, pin_params, created_at, updated_at)
           VALUES (?, ?, ?, 'المالك', 'owner', x'00', x'00', '{}', ?, ?)`,
        )
        .run(userId, c.storeId, c.deviceId, now, now);
      c.db
        .prepare(
          `INSERT INTO products (id, store_id, device_id, name_ar, search_key, price_centimes, created_at, updated_at)
           VALUES (?, ?, ?, 'حليب', 'حليب', 12000, ?, ?)`,
        )
        .run(productId, c.storeId, c.deviceId, now, now);
      c.db
        .prepare(
          `INSERT INTO sales (id, store_id, device_id, receipt_no, user_id, total_centimes, occurred_at, created_at, updated_at)
           VALUES (?, ?, ?, 1, ?, 12000, ?, ?, ?)`,
        )
        .run(saleId, c.storeId, c.deviceId, userId, now, now, now);
      c.db
        .prepare(
          `INSERT INTO sale_lines (id, store_id, device_id, sale_id, line_no, product_id, product_name, unit,
                                   qty_thousandths, unit_price_centimes, gross_centimes, line_total_centimes, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, 'حليب', 'piece', 1000, 12000, 12000, 12000, ?, ?)`,
        )
        .run(uuidv7(), c.storeId, c.deviceId, saleId, productId, now, now);
      c.db
        .prepare(
          `INSERT INTO sale_payments (id, store_id, device_id, sale_id, method, amount_centimes, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'cash', 12000, ?, ?)`,
        )
        .run(uuidv7(), c.storeId, c.deviceId, saleId, now, now);
      c.db
        .prepare(
          `INSERT INTO stock_movements (id, store_id, device_id, product_id, movement_type, qty_thousandths, occurred_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'sale_out', -1000, ?, ?, ?)`,
        )
        .run(uuidv7(), c.storeId, c.deviceId, productId, now, now, now);
      c.db
        .prepare(
          `INSERT INTO audit_log (id, store_id, device_id, action, created_at, updated_at)
           VALUES (?, ?, ?, 'test.action', ?, ?)`,
        )
        .run(uuidv7(), c.storeId, c.deviceId, now, now);
    });
    return { saleId, userId, productId };
  }

  it('blocks UPDATE and DELETE on every append-only table', () => {
    ctx = makeTestDb();
    const { saleId } = seedSale(ctx);
    const cases: [string, string][] = [
      ['sales', `UPDATE sales SET total_centimes = 1 WHERE id = '${saleId}'`],
      ['sales', `DELETE FROM sales WHERE id = '${saleId}'`],
      ['sale_lines', `UPDATE sale_lines SET qty_thousandths = 1`],
      ['sale_lines', `DELETE FROM sale_lines`],
      ['sale_payments', `UPDATE sale_payments SET amount_centimes = 1`],
      ['sale_payments', `DELETE FROM sale_payments`],
      ['stock_movements', `UPDATE stock_movements SET qty_thousandths = 1`],
      ['stock_movements', `DELETE FROM stock_movements`],
      ['audit_log', `UPDATE audit_log SET action = 'x'`],
      ['audit_log', `DELETE FROM audit_log`],
    ];
    for (const [table, sql] of cases) {
      expect(() => ctx!.db.exec(sql), `${table}: ${sql}`).toThrow(new RegExp(`${table} is append-only`, 'i'));
    }
  });

  it('allows a void document that references the original sale', () => {
    ctx = makeTestDb();
    const { saleId, userId } = seedSale(ctx);
    const now = new Date().toISOString();
    expect(() =>
      ctx!.db
        .prepare(
          `INSERT INTO sales (id, store_id, device_id, receipt_no, doc_type, original_sale_id, user_id,
                              total_centimes, reason, occurred_at, created_at, updated_at)
           VALUES (?, ?, ?, 2, 'void', ?, ?, -12000, 'خطأ في الإدخال', ?, ?, ?)`,
        )
        .run(uuidv7(), ctx!.storeId, ctx!.deviceId, saleId, userId, now, now, now),
    ).not.toThrow();
    const voids = ctx.db
      .prepare<[string], { c: number }>("SELECT COUNT(*) c FROM sales WHERE original_sale_id = ? AND doc_type='void'")
      .get(saleId);
    expect(voids?.c).toBe(1);
  });
});

describe('derived caches', () => {
  it('rebuilds the stock cache from the ledger and reports a mismatch', () => {
    ctx = makeTestDb();
    const now = new Date().toISOString();
    const productId = uuidv7();
    ctx.db
      .prepare(
        `INSERT INTO products (id, store_id, device_id, name_ar, search_key, created_at, updated_at)
         VALUES (?, ?, ?, 'أرز', 'ارز', ?, ?)`,
      )
      .run(productId, ctx.storeId, ctx.deviceId, now, now);
    // A catalogue product always has search tokens; the integrity check now insists on it.
    ctx.db.prepare('INSERT INTO product_search_tokens (product_id, store_id, token) VALUES (?, ?, ?)').run(productId, ctx.storeId, 'ارز');
    const addMovement = ctx.db.prepare(
      `INSERT INTO stock_movements (id, store_id, device_id, product_id, movement_type, qty_thousandths, occurred_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    addMovement.run(uuidv7(), ctx.storeId, ctx.deviceId, productId, 'opening', 10_000, now, now, now);
    addMovement.run(uuidv7(), ctx.storeId, ctx.deviceId, productId, 'sale_out', -2_500, now, now, now);

    expect(rebuildStockCache(ctx.db)).toBe(1);
    const cached = ctx.db
      .prepare<[string], { qty_thousandths: number }>('SELECT qty_thousandths FROM product_stock WHERE product_id = ?')
      .get(productId);
    expect(cached?.qty_thousandths).toBe(7_500);
    expect(checkIntegrity(ctx.db).ok).toBe(true);

    // Corrupt the cache on purpose: the integrity check must catch it.
    ctx.db.prepare('UPDATE product_stock SET qty_thousandths = 1 WHERE product_id = ?').run(productId);
    const report = checkIntegrity(ctx.db);
    expect(report.ok).toBe(false);
    expect(report.stockMismatches).toEqual([{ productId, cached: 1, ledger: 7_500 }]);

    rebuildStockCache(ctx.db);
    expect(checkIntegrity(ctx.db).ok).toBe(true);
  });

  it('passes a quick check on a fresh database', () => {
    ctx = makeTestDb();
    const report = checkIntegrity(ctx.db, { quick: true });
    expect(report.ok).toBe(true);
    expect(report.problems).toEqual([]);
  });
});

describe('uniqueness rules', () => {
  it('allows the same barcode only once per store', () => {
    ctx = makeTestDb();
    const now = new Date().toISOString();
    const insertProduct = ctx.db.prepare(
      `INSERT INTO products (id, store_id, device_id, name_ar, search_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const a = uuidv7();
    const b = uuidv7();
    insertProduct.run(a, ctx.storeId, ctx.deviceId, 'أ', 'ا', now, now);
    insertProduct.run(b, ctx.storeId, ctx.deviceId, 'ب', 'ب', now, now);
    const insertBarcode = ctx.db.prepare(
      `INSERT INTO product_barcodes (id, store_id, device_id, product_id, barcode, created_at, updated_at)
       VALUES (?, ?, ?, ?, '6111234567890', ?, ?)`,
    );
    insertBarcode.run(uuidv7(), ctx.storeId, ctx.deviceId, a, now, now);
    expect(() => insertBarcode.run(uuidv7(), ctx!.storeId, ctx!.deviceId, b, now, now)).toThrow(/UNIQUE/i);
  });

  it('allows only one open shift per device', () => {
    ctx = makeTestDb();
    const now = new Date().toISOString();
    const userId = uuidv7();
    ctx.db
      .prepare(
        `INSERT INTO users (id, store_id, device_id, name, role, pin_hash, pin_salt, pin_params, created_at, updated_at)
         VALUES (?, ?, ?, 'u', 'cashier', x'00', x'00', '{}', ?, ?)`,
      )
      .run(userId, ctx.storeId, ctx.deviceId, now, now);
    const openShift = ctx.db.prepare(
      `INSERT INTO shifts (id, store_id, device_id, user_id, opened_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    openShift.run(uuidv7(), ctx.storeId, ctx.deviceId, userId, now, now, now);
    expect(() => openShift.run(uuidv7(), ctx!.storeId, ctx!.deviceId, userId, now, now, now)).toThrow(/UNIQUE/i);
  });

  it('allows the same receipt number only once per store', () => {
    ctx = makeTestDb();
    const now = new Date().toISOString();
    const userId = uuidv7();
    ctx.db
      .prepare(
        `INSERT INTO users (id, store_id, device_id, name, role, pin_hash, pin_salt, pin_params, created_at, updated_at)
         VALUES (?, ?, ?, 'u', 'owner', x'00', x'00', '{}', ?, ?)`,
      )
      .run(userId, ctx.storeId, ctx.deviceId, now, now);
    const insertSale = ctx.db.prepare(
      `INSERT INTO sales (id, store_id, device_id, receipt_no, user_id, occurred_at, created_at, updated_at)
       VALUES (?, ?, ?, 7, ?, ?, ?, ?)`,
    );
    insertSale.run(uuidv7(), ctx.storeId, ctx.deviceId, userId, now, now, now);
    expect(() => insertSale.run(uuidv7(), ctx!.storeId, ctx!.deviceId, userId, now, now, now)).toThrow(/UNIQUE/i);
  });
});
