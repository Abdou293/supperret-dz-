#!/usr/bin/env node
/**
 * `npm run seed` — bundles scripts/seed-entry.ts with esbuild and runs it on
 * Electron's Node (ELECTRON_RUN_AS_NODE), so the SQLite native build is the
 * same one the app uses. No ts runner, no extra install.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const { build: esbuildBuild } = require('esbuild');

/** Vite's `file.sql?raw` imports (used by the migrations) as plain strings. */
const rawQuery = {
  name: 'raw-query',
  setup(build) {
    build.onResolve({ filter: /\?raw$/ }, (args) => ({ path: resolve(args.resolveDir, args.path.replace(/\?raw$/, '')), namespace: 'raw' }));
    build.onLoad({ filter: /.*/, namespace: 'raw' }, (args) => ({ contents: `export default ${JSON.stringify(readFileSync(args.path, 'utf8'))};`, loader: 'js' }));
  },
};
const electronPath = require('electron');

const out = mkdtempSync(join(tmpdir(), 'gpos-seed-'));
try {
  const outfile = join(out, 'seed.cjs');
  await esbuildBuild({
    entryPoints: [join(here, 'seed-entry.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['better-sqlite3', 'electron'],
    plugins: [rawQuery],
    logLevel: 'error',
    absWorkingDir: appDir,
    nodePaths: [join(appDir, 'node_modules'), join(appDir, '..', '..', 'node_modules')],
  });
  const run = spawnSync(electronPath, [outfile, ...process.argv.slice(2)], {
    cwd: appDir,
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_PATH: [join(appDir, 'node_modules'), join(appDir, '..', '..', 'node_modules')].join(process.platform === 'win32' ? ';' : ':') },
  });
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(out, { recursive: true, force: true });
}
