/**
 * Launches the BUILT app and drives it like a shopkeeper would:
 * first-run wizard -> login -> dashboard -> users -> audit -> products
 * (create, search, adjust stock, stock card, CSV import) -> stock alerts and
 * a stock-take -> settings in French and dark mode.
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
  await win.locator('.modal').getByRole('button', { name: 'حفظ', exact: true }).click();
  await win.waitForSelector('.modal', { state: 'detached', timeout: 10000 });
  const rows = await win.locator('table.table tbody tr').count();
  if (rows !== 2) fail(`expected 2 users after adding a cashier, got ${rows}`);

  // --- Audit log ---------------------------------------------------------
  await win.getByRole('button', { name: 'سجل العمليات' }).first().click();
  await win.waitForSelector('table.table');
  const auditRows = await win.locator('table.table tbody tr').count();
  if (auditRows < 3) fail(`expected several audit entries, got ${auditRows}`);
  await win.screenshot({ path: join(shots, '09-audit.png') });


  // --- Products (P1-M2) ----------------------------------------------------
  const ean13 = (first12) => {
    let sum = 0;
    for (let i = 0; i < 12; i += 1) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
    return `${first12}${(10 - (sum % 10)) % 10}`;
  };

  await win.getByRole('button', { name: 'المنتجات' }).first().click();
  await win.waitForSelector('input[type=search]');
  await win.waitForSelector('text=لا توجد منتجات بعد');
  await win.screenshot({ path: join(shots, '10-products-empty.png') });

  // Create a product with an opening count and an expiry date.
  await win.getByRole('button', { name: 'منتج جديد' }).first().click();
  await win.waitForSelector('#p-name-ar');
  await win.fill('#p-name-ar', 'حليب كامل الدسم 1 لتر');
  if ((await win.locator('#p-name-fr').count()) !== 0) fail('new-product form should start in the short mode');
  await win.getByRole('button', { name: 'خيارات إضافية' }).click();
  await win.fill('#p-name-fr', 'Lait entier 1L');
  await win.fill('#p-price', '140');
  await win.fill('#p-cost', '110');
  await win.locator('.barcode-row input').first().fill('6130000000012'); // a barcode row is ready in the short form
  await win.fill('#p-open', '24');
  await win.fill('#p-open-exp', '31/12/2030');
  await win.screenshot({ path: join(shots, '11-product-editor.png') });
  await win.locator('.modal').getByRole('button', { name: 'حفظ', exact: true }).click();
  await win.waitForSelector('.modal', { state: 'detached', timeout: 10000 });
  await win.waitForSelector('table.table tbody tr');
  const firstRow = win.locator('table.table tbody tr').first();
  if (!(await firstRow.innerText()).includes('حليب كامل الدسم')) fail('created product not listed');

  // A duplicate barcode must be refused in Arabic.
  await win.getByRole('button', { name: 'منتج جديد' }).first().click();
  await win.fill('#p-name-ar', 'منتج مكرر');
  await win.fill('#p-price', '10');
  await win.locator('.barcode-row input').first().fill('6130000000012');
  await win.locator('.modal').getByRole('button', { name: 'حفظ', exact: true }).click();
  await win.waitForSelector('.modal .banner-danger', { timeout: 10000 });
  const dup = await win.locator('.modal .banner-danger').innerText();
  if (!dup.includes('الباركود')) fail(`expected Arabic duplicate-barcode message, got "${dup}"`);
  await win.screenshot({ path: join(shots, '12-duplicate-barcode.png') });
  await win.locator('.modal').getByRole('button', { name: 'إلغاء' }).click();
  await win.getByRole('button', { name: 'خروج بدون حفظ' }).click(); // typed data is never dropped without asking
  await win.waitForSelector('.modal', { state: 'detached' });

  // Search (Arabic, with and without the definite article), then a miss.
  await win.fill('input[type=search]', 'الحليب');
  await win.waitForFunction(() => document.querySelectorAll('table.table tbody tr').length === 1);
  await win.fill('input[type=search]', 'zzzz');
  await win.waitForSelector('text=لا توجد نتائج مطابقة');
  await win.fill('input[type=search]', '');
  await win.waitForSelector('table.table tbody tr');

  // Stock correction to the real shelf count.
  await win.locator('table.table tbody tr').first().getByRole('button', { name: 'المزيد' }).click();
  await win.getByRole('menuitem', { name: 'تسوية' }).click();
  await win.fill('#op-qty', '20');
  await win.locator('.modal').getByRole('button', { name: 'تأكيد' }).click();
  await win.waitForSelector('.modal', { state: 'detached', timeout: 10000 });
  await win.waitForFunction(() => document.querySelector('table.table tbody tr')?.textContent?.includes('20'));

  // Stock card shows the opening count and the correction.
  await win.locator('table.table tbody tr').first().getByRole('button', { name: 'المزيد' }).click();
  await win.getByRole('menuitem', { name: 'بطاقة المخزون' }).click();
  await win.waitForSelector('.modal table.table');
  const card = await win.locator('.modal').innerText();
  if (!card.includes('رصيد افتتاحي') || !card.includes('تسوية')) fail('stock card is missing its movements');
  await win.screenshot({ path: join(shots, '13-stock-card.png') });
  await win.locator('.modal').getByRole('button', { name: 'إغلاق' }).click();

  // CSV import: 300 good rows, one nameless row, one unknown unit.
  const lines = ['الباركود;الاسم;الصنف;الوحدة;السعر;سعر الشراء;الكمية'];
  for (let i = 1; i <= 300; i += 1) {
    lines.push(`${ean13(`61300001${String(i).padStart(4, '0')}`)};منتج رقم ${i};مواد غذائية ${i % 5};قطعة;${50 + i};${30 + i};${i % 40}`);
  }
  lines.push(`${ean13('613000020001')};;مواد غذائية 1;قطعة;10;5;1`);
  lines.push(`${ean13('613000020002')};وحدة مجهولة;مواد غذائية 1;برميل;10;5;1`);
  await win.getByRole('button', { name: 'استيراد من ملف' }).first().click();
  await win.waitForSelector('[data-testid=import-file]', { state: 'attached' });
  await win.screenshot({ path: join(shots, '14-import-start.png') });
  await win.setInputFiles('[data-testid=import-file]', { name: 'products.csv', mimeType: 'text/csv', buffer: Buffer.from(`﻿${lines.join('\n')}\n`, 'utf8') });
  await win.waitForSelector('.modal select.select', { timeout: 15000 });
  await win.screenshot({ path: join(shots, '15-import-columns.png') });
  await win.locator('.modal').getByRole('button', { name: 'التالي' }).click();
  await win.waitForSelector('.count-grid', { timeout: 20000 });
  const check = await win.locator('.modal').innerText();
  if (!check.includes('300')) fail(`expected 300 new products in the preview, got:\n${check.slice(0, 400)}`);
  if (!check.includes('الاسم فارغ') || !check.includes('وحدة غير معروفة')) fail('expected the two bad rows to be explained in Arabic');
  await win.screenshot({ path: join(shots, '16-import-preview.png') });
  await win.locator('.modal').getByRole('button', { name: 'استيراد الآن' }).click();
  await win.locator('.modal').getByRole('button', { name: 'استيراد الآن' }).last().click(); // confirm "2 rows will be skipped"
  await win.waitForSelector('text=تم الاستيراد', { timeout: 30000 });
  await win.screenshot({ path: join(shots, '17-import-done.png') });
  await win.locator('.modal').getByRole('button', { name: 'إنهاء' }).click();
  await win.waitForSelector('.modal', { state: 'detached' });
  await win.waitForFunction(() => document.body.innerText.includes('301'), null, { timeout: 10000 });
  await win.screenshot({ path: join(shots, '18-products-list.png') });

  // --- Stock: alerts + a stock-take ----------------------------------------
  await win.getByRole('button', { name: 'المخزون' }).first().click();
  await win.waitForSelector('.count-grid');
  await win.screenshot({ path: join(shots, '19-stock-alerts.png') });
  await win.getByRole('tab', { name: 'الجرد' }).click();
  await win.getByRole('button', { name: 'بدء جرد جديد' }).first().click();
  await win.locator('.modal').getByRole('button', { name: 'بدء جرد جديد' }).click();
  await win.waitForSelector('input[type=search]');
  await win.fill('input[type=search]', '6130000000012'); // what a scanner types
  await win.press('input[type=search]', 'Enter');
  await win.waitForSelector('input[inputmode=numeric]');
  await win.fill('input[inputmode=numeric]', '18');
  await win.press('input[inputmode=numeric]', 'Enter');
  await win.waitForSelector('table.table tbody tr');
  const stLine = await win.locator('table.table tbody tr').first().innerText();
  if (!stLine.includes('18') || !stLine.includes('-2')) fail(`expected counted 18 and variance -2, got "${stLine}"`);
  await win.screenshot({ path: join(shots, '20-stocktake.png') });
  await win.getByRole('button', { name: 'تطبيق الجرد' }).first().click();
  await win.locator('.modal').getByRole('button', { name: 'تطبيق الجرد' }).click();
  await win.waitForSelector('text=تم تطبيق الجرد', { timeout: 10000 });

  // --- Point of sale: shift, scan, pay, hold/resume, return, close -----------
  await win.getByRole('button', { name: 'نقطة البيع' }).first().click();
  await win.waitForSelector('text=فتح الصندوق');
  await win.screenshot({ path: join(shots, '24-pos-open-shift.png') });
  await win.fill('input[inputmode=decimal]', '1000');
  await win.getByRole('button', { name: 'فتح الصندوق وبدء البيع' }).click();
  await win.waitForSelector('[data-testid=pos]');
  await win.waitForTimeout(300);
  // A scanner is a fast keyboard: 5 ms per key, then Enter.
  const scan = async (code) => { await win.keyboard.type(code, { delay: 5 }); await win.keyboard.press('Enter'); };
  await scan('6130000000012');
  await win.waitForSelector('[data-testid=cart-line]', { timeout: 10000 });
  await scan('6130000000012');
  await win.waitForFunction(() => document.querySelectorAll('[data-testid=cart-line]').length === 1 && document.querySelector('.step-value')?.textContent?.trim().startsWith('2'));
  const searchValue = await win.locator('input.input').first().inputValue();
  if (searchValue !== '') fail(`scanned digits leaked into the search box: "${searchValue}"`);
  await win.screenshot({ path: join(shots, '25-pos-cart.png') });
  await win.keyboard.press('F8');
  await win.waitForSelector('[data-testid=pay-due]');
  await win.screenshot({ path: join(shots, '26-pos-pay.png') });
  await win.keyboard.press('Enter');
  await win.waitForSelector('[data-testid=sale-done]', { timeout: 10000 });
  await win.screenshot({ path: join(shots, '27-pos-done.png') });
  await win.getByRole('button', { name: 'معاينة الوصل' }).click();
  await win.waitForSelector('[data-testid=print-preview]');
  await win.waitForTimeout(500);
  const receiptText = await win.frameLocator('[data-testid=print-preview]').locator('body').innerText();
  if (!receiptText.includes('بقالة النور') || !receiptText.includes('280,00')) fail(`receipt preview is missing data: "${receiptText}"`);
  await win.screenshot({ path: join(shots, '27b-receipt-preview.png') });
  await win.locator('.modal-backdrop').last().getByRole('button', { name: 'إغلاق' }).click();
  await win.getByRole('button', { name: 'بيع جديد' }).click();
  // "3*" then a scan sells three; + adds one more to the last line; a scan never leaks into the search box.
  await win.keyboard.type('3*', { delay: 90 });
  await win.waitForSelector('.times-chip');
  await scan('6130000000012');
  await win.waitForFunction(() => document.querySelector('.step-value')?.textContent?.trim().startsWith('3'));
  await win.keyboard.press('+');
  await win.waitForFunction(() => document.querySelector('.step-value')?.textContent?.trim().startsWith('4'));
  // An unknown barcode: create the product without leaving the sale, and it lands in the cart.
  await win.waitForTimeout(300); // a person needs longer than this between a key and a scan
  await scan('6139999999990');
  await win.getByRole('button', { name: 'إضافة هذا المنتج' }).click();
  const prefilled = await win.locator('.modal .barcode-row input').first().inputValue();
  if (prefilled !== '6139999999990') fail(`unknown barcode not prefilled: "${prefilled}"`);
  await win.fill('#p-name-ar', 'بسكويت جديد');
  await win.fill('#p-price', '25');
  await win.locator('.modal').getByRole('button', { name: 'حفظ', exact: true }).last().click();
  await win.waitForFunction(() => document.querySelectorAll('[data-testid=cart-line]').length === 2, null, { timeout: 10000 });
  await win.screenshot({ path: join(shots, '25b-pos-new-product.png') });
  // Nonsense in the discount and quantity boxes must never break the screen.
  await win.keyboard.press('F4');
  await win.locator('.modal input').first().fill('.');
  await win.keyboard.press('Escape');
  await win.locator('.step-value').first().click();
  await win.locator('.modal input').first().fill('6130000000012');
  if (await win.locator('.modal .btn-primary').isEnabled()) fail('a barcode was accepted as a quantity');
  await win.keyboard.press('Escape');
  // Credit with no customer chosen: pick one inside the payment window.
  await win.keyboard.press('F8');
  await win.waitForSelector('[data-testid=pay-due]');
  await win.locator('.modal').getByRole('button', { name: 'كريدي' }).click();
  await win.locator('.modal').getByRole('button', { name: 'اختيار زبون' }).click();
  if ((await win.locator('.modal').count()) !== 2) fail('customer picker did not open over the payment window');
  await win.keyboard.press('Escape'); // closes only the picker
  await win.waitForFunction(() => document.querySelectorAll('.modal').length === 1);
  await win.keyboard.press('Escape');
  await win.waitForFunction(() => document.querySelectorAll('.modal').length === 0);
  await win.getByRole('button', { name: 'إفراغ السلة' }).click();
  await win.locator('.modal').getByRole('button', { name: 'إفراغ السلة' }).click();
  await win.waitForFunction(() => document.querySelectorAll('[data-testid=cart-line]').length === 0);
  // Hold and resume.
  await scan('6130000000012');
  await win.waitForSelector('[data-testid=cart-line]');
  await win.keyboard.press('F5');
  await win.waitForFunction(() => document.querySelectorAll('[data-testid=cart-line]').length === 0);
  await win.keyboard.press('F6');
  await win.locator('.modal').getByRole('button', { name: 'استرجاع' }).first().click();
  await win.waitForSelector('[data-testid=cart-line]');
  await win.keyboard.press('F8');
  await win.waitForSelector('[data-testid=pay-due]');
  await win.keyboard.press('Enter');
  await win.waitForSelector('[data-testid=sale-done]', { timeout: 10000 });
  await win.getByRole('button', { name: 'بيع جديد' }).click();
  // Return one item of receipt 1.
  await win.keyboard.press('F9');
  await win.fill('input[inputmode=numeric]', '1');
  await win.getByRole('button', { name: 'بحث' }).last().click();
  await win.waitForSelector('.modal table.table input');
  await win.locator('.modal table.table input').first().fill('1');
  await win.locator('.modal').getByText('السبب').locator('..').locator('input').fill('تالف');
  await win.screenshot({ path: join(shots, '28-pos-return.png') });
  await win.getByRole('button', { name: 'إرجاع المحدد' }).click();
  await win.waitForSelector('text=تم — وصل رقم', { timeout: 10000 });
  // Shift summary and closing.
  await win.getByRole('button', { name: 'الصندوق' }).last().click();
  await win.waitForSelector('[data-testid=expected-cash]');
  await win.screenshot({ path: join(shots, '29-pos-shift.png') });
  await win.locator('.modal input[inputmode=decimal]').last().fill('0');
  await win.getByRole('button', { name: 'إغلاق الصندوق' }).click();
  await win.waitForSelector('[data-testid=shift-diff]', { timeout: 10000 });
  await win.screenshot({ path: join(shots, '30-pos-shift-closed.png') });
  await win.getByRole('button', { name: 'تأكيد' }).click();

  // --- Suppliers, purchases, customers (P1-M5) -------------------------
  await win.getByRole('button', { name: 'الموردون' }).first().click();
  await win.getByRole('button', { name: 'مورد جديد' }).click();
  await win.locator('.modal input').first().fill('مورد الحليب');
  await win.getByRole('button', { name: 'حفظ', exact: true }).click();
  await win.waitForSelector('text=مورد الحليب');
  await win.getByRole('button', { name: 'الشراء' }).first().click();
  await win.getByRole('button', { name: 'فاتورة شراء جديدة' }).click();
  await win.locator('.modal select').first().selectOption({ label: 'مورد الحليب' });
  await win.locator('.modal input[placeholder*="أضف منتجًا"]').fill('حليب');
  await win.waitForSelector('.pos-hit', { timeout: 10000 });
  await win.locator('.pos-hit').first().click();
  const pl = win.locator('[data-testid=purchase-line] input');
  await pl.nth(0).fill('10');
  await pl.nth(1).fill('50');
  await pl.nth(2).fill('90'); // the new selling price is saved with the invoice
  await win.waitForFunction(() => document.querySelector('[data-testid=purchase-total]')?.textContent?.includes('500') ?? false);
  // Scanning with the cursor in a box: the digits must not end up in it, and no second line appears.
  await pl.nth(1).focus();
  await scan('6130000000012');
  await win.waitForTimeout(400);
  const nLines = await win.locator('[data-testid=purchase-line]').allInnerTexts();
  if (nLines.length !== 1) { await win.screenshot({ path: join(shots, 'fail.png') }); fail(`scanning a listed product: expected one line, got ${JSON.stringify(nLines)}`); }
  if ((await pl.nth(1).inputValue()) !== '50' || (await pl.nth(0).inputValue()) !== '10') fail('a scan changed the invoice numbers');
  await scan('6138888888880');
  await win.waitForSelector('.modal .banner-warn');
  await win.screenshot({ path: join(shots, '31-purchase-new.png') });
  await win.getByRole('button', { name: 'حفظ', exact: true }).click();
  await win.waitForSelector('[data-testid=purchase-row]', { timeout: 10000 });
  await win.screenshot({ path: join(shots, '32-purchases-list.png') });
  await win.getByRole('button', { name: 'المنتجات' }).first().click();
  await win.fill('input[type=search]', '6130000000012');
  await win.waitForFunction(() => { const r = document.querySelectorAll('table.table tbody tr'); return r.length === 1 && r[0].textContent.includes('90,00'); }, null, { timeout: 10000 });
  await win.getByRole('button', { name: 'الموردون' }).first().click();
  await win.locator('tbody tr', { hasText: 'مورد الحليب' }).getByRole('button', { name: 'كشف الحساب' }).click();
  await win.waitForSelector('.modal table');
  await win.screenshot({ path: join(shots, '33-supplier-statement.png') });
  await win.keyboard.press('Escape');
  await win.getByRole('button', { name: 'الزبائن' }).first().click();
  await win.waitForSelector('h1');
  await win.screenshot({ path: join(shots, '34-customers.png') });

  // --- Dashboard, reports, backup (P1-M6) -------------------------------
  await win.getByRole('button', { name: 'الرئيسية' }).first().click();
  await win.waitForSelector('[data-testid=dash-sales]', { timeout: 10000 });
  const dashSales = await win.locator('[data-testid=dash-sales]').innerText();
  if (/^0[,.]00|^٠/.test(dashSales.trim())) fail(`dashboard shows no sales today: "${dashSales}"`);
  await win.screenshot({ path: join(shots, '35-dashboard.png') });
  await win.getByRole('button', { name: 'التقارير' }).first().click();
  await win.waitForSelector('[data-testid=report-table]', { timeout: 10000 });
  await win.screenshot({ path: join(shots, '36-report-sales.png') });
  await win.getByRole('tab', { name: 'المنتجات' }).click();
  await win.waitForSelector('[data-testid=report-table]');
  await win.getByRole('tab', { name: 'قيمة المخزون' }).click();
  await win.waitForSelector('[data-testid=report-table]');
  await win.screenshot({ path: join(shots, '37-report-stock.png') });
  await win.getByRole('button', { name: 'الإعدادات' }).first().click();
  await win.getByRole('tab', { name: 'النسخ الاحتياطي' }).click();
  await win.getByRole('button', { name: 'إنشاء نسخة الآن' }).click();
  await win.waitForSelector('[data-testid=backup-list] tr', { timeout: 20000 });
  await win.screenshot({ path: join(shots, '38-backup.png') });

  // --- Settings + French -------------------------------------------------
  await win.getByRole('tab', { name: 'المحل' }).click();
  await win.waitForSelector('#lang');
  await win.screenshot({ path: join(shots, '21-settings-ar.png') });
  await win.selectOption('#lang', 'fr');
  await win.waitForFunction(() => document.documentElement.getAttribute('dir') === 'ltr', null, { timeout: 10000 });
  await win.waitForTimeout(400);
  await win.screenshot({ path: join(shots, '22-settings-fr-ltr.png') });

  const frHeading = await win.locator('h1').first().innerText();
  if (!frHeading.toLowerCase().includes('réglages')) fail(`expected French heading, got "${frHeading}"`);

  // --- Dark theme --------------------------------------------------------
  await win.selectOption('#theme', 'dark');
  await win.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark', null, { timeout: 10000 });
  await win.waitForTimeout(400);
  await win.screenshot({ path: join(shots, '23-dark-fr.png') });

  if (errors.length > 0) fail(`console errors:\n${errors.join('\n')}`);

  console.log('SMOKE OK — screenshots in', shots);
} finally {
  await app?.close().catch(() => {});
  rmSync(dataDir, { recursive: true, force: true });
}
