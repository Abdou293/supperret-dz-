// Bundles capture.ts with esbuild, builds the desktop app first, then runs the capture.
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const built = spawnSync('npm', ['run', 'build', '-w', '@grocerypos/desktop'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
if (built.status !== 0) process.exit(built.status ?? 1);
const outfile = join(here, 'dist', 'capture.mjs');
await build({ entryPoints: [join(here, 'capture.ts')], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'error', external: ['playwright-core', 'electron'], banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });
const r = spawnSync(process.execPath, [outfile], { cwd: root, stdio: 'inherit', env: { ...process.env, GPOS_ROOT: root } });
process.exit(r.status ?? 1);
