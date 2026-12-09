/**
 * Launches the BUILT app and drives it like a shopkeeper would:
 * first-run wizard -> login -> dashboard -> users -> audit.
 * Saves a screenshot at each step and fails if the console logs an error.
 *
 * This is the "I have run it" check: a passing unit suite does not prove the
 * window opens.
 *
 * Needs a display. On Windows and macOS just run `npm run smoke`. On a
 * headless Linux CI box, wrap it:
 *   xvfb-run -a --server-args="-screen 0 1366x768x24" npm run smoke
 */
const pwModule = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright-core');
const electron = pwModule._electron ?? pwModule.default?._electron;
if (electron === undefined) throw new Error('playwright _electron API not found');
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';


const shots = process.argv[2] ?? join(process.cwd(), 'out', 'smoke');
mkdirSync(shots, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), 'gpos-smoke-'));

const errors = [];
let app;
const fail = (msg) => { throw new Error(msg); };

try {
  const { createRequire } = await import('node:module');
  const requireFromHere = createRequire(import.meta.url);
  app = await electron.launch({
    executablePath: requireFromHere('electron'),
    args: ['.', '--no-sandbox', '--disable-gpu'],
    cwd: process.cwd(),
    env: { ...process.env, GROCERYPOS_DATA_DIR: dataDir, NODE_ENV: 'production' },
  });

  const win = await app.firstWindow();
  win.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  win.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

  await win.waitForLoadState('domcontentloaded');

  // --- First-run wizard --------------------------------------------------
  await win.waitForSelector('#storeName', { timeout: 20000 });
  const dir = await win.evaluate(() => document.documentElement.getAttribute('dir'));
  if (dir !== 'rtl') fail(`expected RTL document, got "${dir}"`);
  const lang = await win.evaluate(() => document.documentElement.getAttribute('lang'));
  if (lang !== 'ar') fail(`expected lang=ar, got "${lang}"`);
  await win.screenshot({ path: join(shots, '01-firstrun-step1.png') });

  await win.fill('#storeName', 'بقالة النور');
  await win.fill('#address', 'حي 5 جويلية، باتنة');
  await win.fill('#phone', '0661234567');
  await win.getByRole('button', { name: 'التالي' }).click();

  await win.waitForSelector('#ownerName');
  await win.fill('#ownerName', 'عبد القادر');
  await win.fill('#pin', '1397');
  await win.fill('#pin2', '1397');
  await win.screenshot({ path: join(shots, '02-firstrun-step2.png') });
  await win.getByRole('button', { name: 'التالي' }).click();

  await win.waitForSelector('#paper');
  await win.screenshot({ path: join(shots, '03-firstrun-step3.png') });
  await win.getByRole('button', { name: 'إنشاء المحل' }).click();

  // --- Login -------------------------------------------------------------
  await win.waitForSelector('.pinpad', { timeout: 20000 });
  await win.screenshot({ path: join(shots, '04-login.png') });

  // Wrong PIN first: the error must be in Arabic and must NOT log in.
  for (const d of ['9', '9', '9', '9']) await win.getByRole('button', { name: d, exact: true }).click();
  await win.locator('.pinpad .btn-primary').click();
  await win.waitForSelector('.banner-danger', { timeout: 10000 });
  const wrongText = await win.locator('.banner-danger').first().innerText();
  if (!wrongText.includes('الرمز')) fail(`expected Arabic wrong-PIN message, got "${wrongText}"`);
  await win.screenshot({ path: join(shots, '05-login-wrong-pin.png') });

  // Right PIN.
  for (const d of ['1', '3', '9', '7']) await win.getByRole('button', { name: d, exact: true }).click();
  await win.locator('.pinpad .btn-primary').click();

  // --- Dashboard ---------------------------------------------------------
  await win.waitForSelector('.shell', { timeout: 20000 });
  await win.screenshot({ path: join(shots, '06-dashboard.png'), fullPage: false });
  const greeting = await win.locator('h1').first().innerText();
  if (!greeting.includes('عبد القادر')) fail(`expected owner name in greeting, got "${greeting}"`);

  // --- Users -------------------------------------------------------------
  await win.getByRole('button', { name: 'المستخدمون' }).first().click();
  await win.waitForSelector('table.table');
  await win.screenshot({ path: join(shots, '07-users.png') });

  // Add a cashier.
  await win.getByRole('button', { name: 'إضافة مستخدم' }).click();
  await win.waitForSelector('#newName');
  await win.fill('#newName', 'سمير');
  await win.selectOption('#newRole', 'cashier');
  await win.fill('#newPin', '2468');
  await win.screenshot({ path: join(shots, '08-add-user.png') });
  await win.locator('.modal').getByRole('button', { name: 'حفظ' }).click();
  await win.waitForSelector('.modal', { state: 'detached', timeout: 10000 });
  const rows = await win.locator('table.table tbody tr').count();
  if (rows !== 2) fail(`expected 2 users after adding a cashier, got ${rows}`);

  // --- Audit log ---------------------------------------------------------
  await win.getByRole('button', { name: 'سجل العمليات' }).first().click();
  await win.waitForSelector('table.table');
  const auditRows = await win.locator('table.table tbody tr').count();
  if (auditRows < 3) fail(`expected several audit entries, got ${auditRows}`);
  await win.screenshot({ path: join(shots, '09-audit.png') });

  // --- Settings + French -------------------------------------------------
  await win.getByRole('button', { name: 'الإعدادات' }).first().click();
  await win.waitForSelector('#lang');
  await win.screenshot({ path: join(shots, '10-settings-ar.png') });
  await win.selectOption('#lang', 'fr');
  await win.waitForFunction(() => document.documentElement.getAttribute('dir') === 'ltr', null, { timeout: 10000 });
  await win.waitForTimeout(400);
  await win.screenshot({ path: join(shots, '11-settings-fr-ltr.png') });

  const frHeading = await win.locator('h1').first().innerText();
  if (!frHeading.toLowerCase().includes('réglages')) fail(`expected French heading, got "${frHeading}"`);

  // --- Dark theme --------------------------------------------------------
  await win.selectOption('#theme', 'dark');
  await win.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark', null, { timeout: 10000 });
  await win.waitForTimeout(400);
  await win.screenshot({ path: join(shots, '12-dark-fr.png') });

  if (errors.length > 0) fail(`console errors:\n${errors.join('\n')}`);

  console.log('SMOKE OK — screenshots in', shots);
} finally {
  await app?.close().catch(() => {});
  rmSync(dataDir, { recursive: true, force: true });
}
