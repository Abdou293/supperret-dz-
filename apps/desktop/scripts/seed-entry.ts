/**
 * Dev tool: fills the shop database with demo products (Arabic + French names,
 * valid EAN-13 barcodes, categories, stock, some expiring and some out of stock).
 *
 * Run through `npm run seed` (see scripts/seed.mjs), which bundles this file and
 * runs it on Electron's Node so the native SQLite build matches the app.
 *
 *   npm run seed                 # ~500 products into the normal shop database
 *   npm run seed -- --count 20000
 *   npm run seed -- --data-dir C:\temp\demo
 *
 * Safe to run twice: products whose barcode already exists are skipped.
 * CLOSE THE APP FIRST — two programs should not write the same database.
 */
import { AppRuntime } from '../src/main/app-runtime.js';
import { completeFirstRun } from '../src/main/services/store.service.js';
import { seedCatalog } from '../src/main/demo/seed.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const count = Number(arg('count') ?? 500);
const dataDir = arg('data-dir');
if (!Number.isInteger(count) || count < 1 || count > 200_000) {
  process.stderr.write('--count must be a whole number between 1 and 200000\n');
  process.exit(2);
}

const app = AppRuntime.start({ appVersion: 'seed', ...(dataDir !== undefined ? { dataDir } : {}), quickStart: true });
try {
  if (app.ctx.storeId === null) {
    const first = completeFirstRun(app.ctx, { storeName: 'بقالة تجريبية', ownerName: 'المالك', ownerPin: '1397' });
    app.ctx.storeId = first.store.id;
    process.stdout.write('No shop existed: created a demo shop. Owner PIN: 1397\n');
  }
  const owner = app.db
    .prepare<[string], { id: string; name: string }>("SELECT id, name FROM users WHERE store_id = ? AND role = 'owner' AND deleted_at IS NULL ORDER BY created_at LIMIT 1")
    .get(app.ctx.storeId);
  const result = seedCatalog(app.ctx, { userId: owner?.id ?? null, userName: owner?.name ?? null }, { count });
  process.stdout.write(
    `Seeded ${result.products} products in ${result.categories} new categories (${result.withStock} with stock) in ${(result.durationMs / 1000).toFixed(1)} s\n` +
      `Database: ${app.paths.dbFile}\n`,
  );
} finally {
  app.shutdown();
}
