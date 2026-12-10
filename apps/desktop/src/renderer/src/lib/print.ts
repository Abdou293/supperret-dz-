import type { TFunction } from 'i18next';
import { tryCall } from './api.js';

/** Receipt captions in the current language (the main process builds the document, we only translate). */
export function receiptLabels(t: TFunction): Record<string, string> {
  const keys = ['receipt', 'returnDoc', 'voidDoc', 'duplicate', 'cashier', 'customer', 'subtotal', 'discount', 'tax', 'rounding', 'total', 'cash', 'card', 'credit', 'change', 'taxId', 'thanks'];
  return Object.fromEntries(keys.map((k) => [k, t(`print.receipt.${k}`)]));
}

/** Prints a receipt; returns an error message (already translated) or null. */
export async function printSaleReceipt(t: TFunction, saleId: string, duplicate = false): Promise<string | null> {
  const r = await tryCall('print:receipt', { saleId, duplicate, labels: receiptLabels(t) });
  return r.ok ? null : t(r.error.messageKey);
}
