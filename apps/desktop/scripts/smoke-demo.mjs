/** Launches the built app in DEMO mode (flag file) and checks the DEMO bar, fake data and login. */
const pwModule = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright-core');
const electron = pwModule._electron ?? pwModule.default?._electron;
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const shots = process.argv[2] ?? join(process.cwd(), 'out', 'smoke');
mkdirSync(shots, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), 'gpos-smoke-demo-'));
writeFileSync(join(dataDir, 'demo.flag'), 'demo\n');
const errors = [];
let app;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: ['.', '--no-sandbox', '--disable-gpu'], cwd: process.cwd(), env: { ...process.env, GROCERYPOS_DATA_DIR: dataDir, NODE_ENV: 'production' } });
  const win = await app.firstWindow();
  win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  win.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await win.waitForLoadState('domcontentloaded');
  await win.waitForSelector('text=محل تجريبي', { timeout: 30000 });
  await win.screenshot({ path: join(shots, '40-demo-login.png') });
  const owner = win.getByText('المالك التجريبي').first();
  if (await owner.count()) await owner.click();
  await win.waitForSelector('.pinpad', { timeout: 10000 });
  for (const d of ['4', '7', '2', '9']) await win.getByRole('button', { name: d, exact: true }).click();
  await win.locator('.pinpad .btn-primary').click();
  await win.waitForSelector('[data-testid=demo-bar]', { timeout: 20000 });
  await win.waitForSelector('[data-testid=dash-sales]', { timeout: 20000 });
  const sales = (await win.locator('[data-testid=dash-sales]').innerText()).trim();
  if (/^(0[,.]00|٠)/.test(sales)) throw new Error(`demo dashboard shows no sales: ${sales}`);
  await win.screenshot({ path: join(shots, '41-demo-dashboard.png') });
  if (errors.length > 0) throw new Error(`console errors:\n${errors.join('\n')}`);
  console.log('SMOKE DEMO OK');
} finally {
  await app?.close().catch(() => {});
  rmSync(dataDir, { recursive: true, force: true });
}
