import {
  AppError,
  buildLabelsHtml,
  buildReceiptHtml,
  type ReceiptLabels,
  type ReceiptStore,
  type AuthSession,
} from '@grocerypos/shared';
import type { PlatformAdapter } from '../app-runtime.js';
import { AUDIT_ACTIONS, writeAudit } from './audit.service.js';
import { requireStoreId, type AppContext } from './context.js';
import { getSale } from './sales.service.js';
import { readSettings } from './settings.service.js';
import { readStore } from './store.service.js';
import { fail } from './validate.js';

/**
 * Printing (§4.4). The document is built here from database rows; the renderer
 * only supplies already-translated captions. The OS printer driver does the
 * rest, so any Windows printer works — thermal 58/80 mm included.
 */

export interface PrintRequestLabels {
  receipt: ReceiptLabels;
}

const LABEL_KEYS: (keyof ReceiptLabels)[] = [
  'receipt', 'returnDoc', 'voidDoc', 'duplicate', 'cashier', 'customer', 'subtotal', 'discount', 'tax', 'rounding', 'total', 'cash', 'card', 'credit', 'change', 'taxId', 'thanks',
];

/** Captions arrive from the renderer: keep only known keys, as short strings. */
export function cleanLabels(input: unknown): ReceiptLabels {
  const out = {} as Record<string, string>;
  const src = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  for (const k of LABEL_KEYS) {
    const v = src[k];
    out[k] = typeof v === 'string' ? v.slice(0, 40) : k;
  }
  return out as unknown as ReceiptLabels;
}

function storeForReceipt(ctx: AppContext): ReceiptStore {
  const s = readStore(ctx.db);
  if (s === null) throw new AppError('CONFLICT', 'no store configured', { messageKey: 'errors.first_run_required' });
  // An Arabic document reads «دج»; a label the owner typed themselves is kept as is.
  const currencyLabel = readSettings(ctx.db).language === 'ar' && s.currencyLabel === 'DA' ? 'دج' : s.currencyLabel;
  return { name: s.name, addressLine: s.addressLine, phone: s.phone, taxId: s.taxId, receiptFooter: s.receiptFooter, currencyLabel };
}

export function receiptHtml(ctx: AppContext, saleId: string, labels: unknown, duplicate: boolean): string {
  const settings = readSettings(ctx.db);
  return buildReceiptHtml(getSale(ctx, saleId), storeForReceipt(ctx), {
    paperWidthMm: settings.paperWidth === 58 ? 58 : 80,
    language: settings.language === 'fr' ? 'fr' : 'ar',
    digits: settings.digits,
    duplicate,
    labels: cleanLabels(labels),
  });
}

async function send(ctx: AppContext, platform: PlatformAdapter, html: string, widthMm: number, heightMm: number | null): Promise<void> {
  const settings = readSettings(ctx.db);
  try {
    await platform.printHtml({ html, deviceName: settings.printerName, widthMm, heightMm });
  } catch (error) {
    ctx.log.warn('print failed', { message: error instanceof Error ? error.message : String(error) });
    throw new AppError('PRINTER_UNAVAILABLE', 'the printer did not accept the job', { messageKey: 'print.error.failed', cause: error });
  }
}

export async function printReceipt(ctx: AppContext, platform: PlatformAdapter, saleId: string, labels: unknown, duplicate: boolean): Promise<void> {
  const html = receiptHtml(ctx, saleId, labels, duplicate);
  const settings = readSettings(ctx.db);
  await send(ctx, platform, html, settings.paperWidth === 58 ? 58 : 80, null);
}

export interface LabelRequestItem {
  productId: string;
  copies: number;
}

export function labelsHtml(ctx: AppContext, items: readonly LabelRequestItem[], size: { widthMm: number; heightMm: number }): string {
  const storeId = requireStoreId(ctx);
  if (!Array.isArray(items) || items.length === 0) fail('print.error.nothing', 'choose at least one product');
  if (items.length > 200) fail('print.error.too_many', 'too many products');
  const w = Math.round(size.widthMm);
  const h = Math.round(size.heightMm);
  if (!(w >= 25 && w <= 100 && h >= 15 && h <= 100)) fail('print.error.bad_size', 'label size out of range');
  const settings = readSettings(ctx.db);
  const store = storeForReceipt(ctx);
  const labels: Parameters<typeof buildLabelsHtml>[0][number][] = [];
  let total = 0;
  for (const it of items) {
    const copies = Math.min(Math.max(Math.trunc(it.copies), 1), 100);
    total += copies;
    if (total > 500) fail('print.error.too_many', 'too many labels');
    const p = ctx.db
      .prepare<[string, string], { id: string; name_ar: string; name_fr: string | null; price_centimes: number; unit: string }>(
        'SELECT id, name_ar, name_fr, price_centimes, unit FROM products WHERE id = ? AND store_id = ? AND deleted_at IS NULL',
      )
      .get(it.productId, storeId);
    if (p === undefined) throw AppError.notFound('Product', it.productId);
    const bc = ctx.db
      .prepare<[string], { barcode: string }>('SELECT barcode FROM product_barcodes WHERE product_id = ? AND deleted_at IS NULL ORDER BY is_primary DESC, created_at LIMIT 1')
      .get(p.id);
    const loose = p.unit === 'kg' || p.unit === 'g' || p.unit === 'liter' || p.unit === 'ml';
    const unitLabel = loose ? (settings.language === 'fr' ? p.unit : { kg: 'كغ', g: 'غ', liter: 'ل', ml: 'مل' }[p.unit as 'kg'] ?? p.unit) : null;
    const name = settings.language === 'fr' && p.name_fr !== null ? p.name_fr : p.name_ar;
    for (let i = 0; i < copies; i += 1) labels.push({ name, priceCentimes: p.price_centimes, barcode: bc?.barcode ?? null, unitLabel });
  }
  return buildLabelsHtml(labels, { widthMm: w, heightMm: h, digits: settings.digits, currencyLabel: store.currencyLabel, language: settings.language === 'fr' ? 'fr' : 'ar' });
}

export async function printLabels(ctx: AppContext, platform: PlatformAdapter, items: readonly LabelRequestItem[], size: { widthMm: number; heightMm: number }): Promise<void> {
  await send(ctx, platform, labelsHtml(ctx, items, size), Math.round(size.widthMm), Math.round(size.heightMm));
}

/** Most thermal drivers can be set to open the drawer with every job; an empty job triggers that. */
export async function openDrawer(ctx: AppContext, platform: PlatformAdapter, session: AuthSession): Promise<void> {
  const settings = readSettings(ctx.db);
  if (!settings.openDrawerEnabled) fail('print.error.drawer_disabled', 'the cash drawer is not enabled in settings');
  await send(ctx, platform, '<!doctype html><html><body style="margin:0"><div style="height:1mm"></div></body></html>', settings.paperWidth === 58 ? 58 : 80, null);
  writeAudit(ctx, { action: AUDIT_ACTIONS.drawerOpened, userId: session.userId, userName: session.userName });
}

export async function printTestPage(ctx: AppContext, platform: PlatformAdapter): Promise<void> {
  const s = readSettings(ctx.db);
  const html = `<!doctype html><html dir="rtl"><meta charset="utf-8"><body style="font:14px Tahoma,Arial;text-align:center;margin:4mm"><b>${storeForReceipt(ctx).name}</b><br>اختبار الطباعة · Test d'impression<br>1234567890 — ${s.paperWidth} mm<hr>✓</body></html>`;
  await send(ctx, platform, html, s.paperWidth === 58 ? 58 : 80, null);
}
