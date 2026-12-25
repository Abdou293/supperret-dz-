/* eslint-disable no-console */
/**
 * Regenerates docs/screenshots/*.png from the BUILT desktop app in demo mode
 * (isolated fake shop, Arabic UI) plus the owner PWA and vendor admin panel running against
 * a mocked Supabase API (illustrative data only, no network).
 *
 *   npm run screenshots
 *
 * Needs: `npm run build -w @grocerypos/desktop` (the runner does it), Playwright's Chromium.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, statSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const root = resolve(process.env.GPOS_ROOT ?? process.cwd());
const out = join(root, 'docs', 'screenshots');
mkdirSync(out, { recursive: true });
const require_ = createRequire(join(root, 'package.json'));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const pw: any = require_('playwright-core');

const FAKE_SUPABASE = 'https://demoshowcase.supabase.co'; // never contacted: every request is intercepted
const servers: ChildProcess[] = [];
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ desktop
async function desktop(): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), 'gpos-shots-'));
  writeFileSync(join(dataDir, 'demo.flag'), 'demo\n');
  const app = await pw._electron.launch({
    executablePath: require_('electron'),
    args: ['.', '--no-sandbox', '--disable-gpu'],
    cwd: join(root, 'apps', 'desktop'),
    env: { ...process.env, GROCERYPOS_DATA_DIR: dataDir, NODE_ENV: 'production' },
  });
  try {
    const win = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }: { BrowserWindow: { getAllWindows(): { setContentSize(w: number, h: number): void; center(): void }[] } }) => {
      const w = BrowserWindow.getAllWindows()[0];
      w?.setContentSize(1600, 1000);
      w?.center();
    });
    await win.setViewportSize({ width: 1600, height: 1000 }).catch(() => undefined);
    await win.waitForSelector('text=محل تجريبي', { timeout: 60000 });
    await win.getByText('المالك التجريبي').first().click();
    await win.waitForSelector('.pinpad');
    for (const d of ['4', '7', '2', '9']) await win.getByRole('button', { name: d, exact: true }).click();
    await win.locator('.pinpad .btn-primary').click();
    await win.waitForSelector('[data-testid=dash-sales]', { timeout: 30000 });
    const settle = async (): Promise<void> => {
      await win.waitForTimeout(700);
      // Hidden, not removed: those nodes belong to React, which fails if they disappear under it.
      await win.addStyleTag({ content: '.toast, [role=status] { display: none !important; }' });
    };
    const shot = async (name: string): Promise<void> => { await settle(); await win.screenshot({ path: join(out, name) }); };
    const go = async (label: string): Promise<void> => { await win.getByRole('button', { name: label }).first().click(); await settle(); };

    // 03 dashboard
    await shot('03-dashboard.png');

    // 01 till: six items, one line discount, one document discount
    await go('نقطة البيع');
    await win.waitForSelector('[data-testid=pos]');
    for (const term of ['حليب كامل الدسم 1 لتر كانديا', 'سكر', 'زيت', 'قهوة', 'دقيق', 'جبن']) {
      const box = win.locator('input.input').first();
      await box.fill(term);
      await win.waitForTimeout(500);
      await win.locator('.pos-hit').first().click();
      await win.waitForTimeout(500);
      if ((await win.locator('.modal').count()) > 0) {
        await win.locator('.modal input').first().fill('2');
        await win.locator('.modal .btn-primary').first().click();
        await win.waitForTimeout(400);
      }
    }
    await win.waitForSelector('[data-testid=cart-line]');
    await win.getByRole('button', { name: /التخفيض/ }).last().click();
    await win.locator('.modal input').first().fill('5');
    await win.locator('.modal input').first().press('Enter');
    await win.waitForSelector('.modal', { state: 'detached' });
    await shot('01-till.png');
    // 07 receipt: pay, then preview
    await win.keyboard.press('F8');
    await win.waitForSelector('[data-testid=pay-due]');
    await win.keyboard.press('Enter');
    await win.waitForSelector('[data-testid=sale-done]', { timeout: 15000 });
    await win.getByRole('button', { name: 'معاينة الوصل' }).click();
    await win.waitForSelector('[data-testid=print-preview]');
    await win.waitForTimeout(800);
    await shot('07-receipt.png');
    await win.locator('.modal-backdrop').last().getByRole('button', { name: 'إغلاق' }).click();
    await win.getByRole('button', { name: 'بيع جديد' }).click();

    // 02 stock alerts (low stock, expiring batches)
    await go('المخزون');
    await shot('02-stock.png');
    // 04 reports
    await go('التقارير');
    await win.getByRole('button', { name: 'آخر 7 أيام' }).click();
    await shot('04-reports.png');
    // 05 purchase invoices
    await go('الشراء');
    await shot('05-purchase-invoice.png');
  } finally {
    await app.close().catch(() => undefined);
    rmSync(dataDir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------ mocked Supabase pages
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: '00000000-0000-4000-8000-000000000001', role: 'authenticated', aal: 'aal2', amr: [{ method: 'totp', timestamp: 1 }], exp: 4102444800, aud: 'authenticated' })}.c2lnbmF0dXJl`;
const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'demo@example.com', factors: [{ id: 'f', factor_type: 'totp', status: 'verified' }], app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
const session = { access_token: jwt, refresh_token: 'r', expires_in: 3600, expires_at: 4102444800, token_type: 'bearer', user };
const day = (n: number): string => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const stats = [...Array(30).keys()].reverse().map((n) => {
  const g = 180000 + ((n * 7919) % 9) * 21000;
  return { day: day(n), sales_count: 20 + ((n * 3) % 17), gross_centimes: g, refunds_centimes: (n % 5) * 1500, net_centimes: g - (n % 5) * 1500, cost_centimes: Math.round(g * 0.78), profit_centimes: Math.round(g * 0.22) - (n % 5) * 1500, credit_centimes: (n % 4) * 8000 };
});
const owners = [['كريم بن علي', 'karim@example.com', '0555000001', 'active'], ['سميرة بوزيد', 'samira@example.com', '0555000002', 'active'], ['ياسين مرابط', 'yacine@example.com', '0555000003', 'suspended'], ['نور الهدى', 'nour@example.com', '0555000004', 'active']].map((o, i) => ({ id: `o${i}`, name: o[0], email: o[1], phone: o[2], status: o[3], created_at: new Date(Date.now() - i * 9 * 864e5).toISOString() }));
const machines = ['K7M2P-23456-789AB-CDEFG-HJKLM', '9XQ4R-23456-789AB-CDEFG-HJKLM', 'HT6WA-23456-789AB-CDEFG-HJKLM'];
const lics = owners.slice(0, 3).map((o, i) => ({ id: `l${i}`, license_id: `01a27565-5d56-7000-9120-c5653ca30f1${i}`, machine_id: machines[i], issued_at: new Date(Date.now() - i * 12 * 864e5).toISOString(), sync_expires_on: i === 0 ? '2027-12-31' : null, revoked_at: null, owners: { name: o.name } }));
const audit = ['license.issued', 'enroll_code.created', 'owner.created', 'owner.suspended', 'enroll_code.created'].map((a, i) => ({ id: 10 - i, action: a, entity: i % 2 ? 'owners' : 'licenses', at: new Date(Date.now() - i * 3600e3 * 7).toISOString() }));
const prods = ['حليب كامل الدسم 1 لتر', 'سكر أبيض 1 كغ', 'زيت المائدة 5 لتر', 'قهوة 250 غ'].map((n, i) => ({ row_id: `p${i}`, payload: { name_ar: n, price_centimes: [14000, 10500, 95000, 38000][i] } }));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function mock(page: any): Promise<void> {
  await page.route(`${FAKE_SUPABASE}/**`, async (route: { request(): { url(): string }; fulfill(o: unknown): Promise<void> }) => {
    const p = new URL(route.request().url()).pathname;
    let body: unknown = [];
    if (p.includes('/auth/v1/user')) body = user;
    else if (p.endsWith('/admin_dashboard')) body = { owners: 4, owners_suspended: 1, stores: 5, licenses: 3, sync_active: 1, sync_expiring_30d: 0 };
    else if (p.endsWith('/admins')) body = { user_id: user.id };
    else if (p.endsWith('/owners')) body = owners;
    else if (p.endsWith('/licenses')) body = lics;
    else if (p.endsWith('/admin_audit')) body = audit;
    else if (p.endsWith('/stores')) body = [{ id: 's1', name: 'سوبيرات النور' }];
    else if (p.endsWith('/daily_store_stats')) body = stats;
    else if (p.endsWith('/sync_rows')) body = prods;
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  });
}

function vite(dir: string, port: number): void {
  const p = spawn('npx', ['vite', '--port', String(port), '--strictPort'], { cwd: join(root, 'apps', dir), env: { ...process.env, VITE_SUPABASE_URL: FAKE_SUPABASE, VITE_SUPABASE_ANON_KEY: 'demo-demo-demo-demo-demo-demo-demo' }, stdio: 'ignore' });
  servers.push(p);
}

async function mocked(): Promise<void> {
  vite('admin', 5311);
  vite('owner-pwa', 5312);
  await sleep(9000);
  const browser = await pw.chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  try {
    let ctx = await browser.newContext({ viewport: { width: 1280, height: 620 }, deviceScaleFactor: 2 });
    await ctx.addInitScript(([k, s]: [string, unknown]) => localStorage.setItem(k, JSON.stringify(s)), ['gpos-admin-auth', session]);
    let page = await ctx.newPage();
    await mock(page);
    await page.goto('http://localhost:5311');
    await page.getByRole('tab', { name: 'التراخيص' }).click();
    await page.waitForSelector('text=التراخيص الصادرة');
    await sleep(700);
    await page.screenshot({ path: join(out, '08-admin.png') });
    await ctx.close();

    ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true });
    await ctx.addInitScript(([k, s]: [string, unknown]) => localStorage.setItem(k, JSON.stringify(s)), ['gpos-owner-auth', session]);
    page = await ctx.newPage();
    await mock(page);
    await page.goto('http://localhost:5312');
    await page.waitForSelector('text=صافي المبيعات', { timeout: 20000 });
    await sleep(800);
    await page.screenshot({ path: join(out, '06-owner-app.png') });
    await ctx.close();
  } finally {
    await browser.close();
  }
}

try {
  await desktop();
  await mocked();
} finally {
  servers.forEach((s) => s.kill());
}
for (const f of readdirSync(out).filter((x) => x.endsWith('.png')).sort()) console.log(f, `${Math.round(statSync(join(out, f)).size / 1024)} KB`);
