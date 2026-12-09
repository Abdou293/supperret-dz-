import { AppError } from '@grocerypos/shared';

/**
 * Small validators shared by the catalogue services. They throw `AppError`
 * with an i18n key so a bad value reaches the cashier as an Arabic sentence
 * ("السعر غير صالح") instead of "RangeError".
 */

export function fail(messageKey: string, message: string, details?: Record<string, unknown>): never {
  throw new AppError('VALIDATION', message, details === undefined ? { messageKey } : { messageKey, details });
}

export interface IntRules {
  min?: number;
  max?: number;
  messageKey: string;
}

/** Asserts a safe integer inside `[min, max]`. */
export function assertInt(value: unknown, label: string, rules: IntRules): number {
  const { min = 0, max = Number.MAX_SAFE_INTEGER, messageKey } = rules;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    return fail(messageKey, `${label} must be an integer between ${min} and ${max}`, { field: label, min, max });
  }
  return value;
}

/** 100 million DZD in centimes — far above any grocery price, below float trouble. */
export const MAX_MONEY_CENTIMES = 10_000_000_000;
/** One million units in thousandths. */
export const MAX_QTY_THOUSANDTHS = 1_000_000_000;

export function assertMoneyField(value: unknown, label: string): number {
  return assertInt(value, label, { min: 0, max: MAX_MONEY_CENTIMES, messageKey: 'products.error.bad_money' });
}

export function assertText(value: unknown, label: string, options: { required: boolean; max: number }): string | null {
  if (value === undefined || value === null) {
    if (options.required) return fail('products.error.name_required', `${label} is required`, { field: label });
    return null;
  }
  if (typeof value !== 'string') return fail('products.error.bad_text', `${label} must be text`, { field: label });
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned === '') {
    if (options.required) return fail('products.error.name_required', `${label} is required`, { field: label });
    return null;
  }
  if (Array.from(cleaned).length > options.max) {
    return fail('products.error.text_too_long', `${label} is longer than ${options.max} characters`, {
      field: label,
      max: options.max,
    });
  }
  return cleaned;
}

/** 'YYYY-MM-DD' that is a real calendar date. */
export function assertDate(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return fail('stock.error.bad_date', `${label} must be YYYY-MM-DD`, { field: label });
  }
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    return fail('stock.error.bad_date', `${label} is not a real date`, { field: label });
  }
  const year = Number(value.slice(0, 4));
  if (year < 2000 || year > 2100) return fail('stock.error.bad_date', `${label} is out of range`, { field: label });
  return value;
}

/** Escapes nothing — it only proves a string is safe to use in a LIKE prefix. */
export function isPlainSearchKey(value: string): boolean {
  return !/[%_\\]/.test(value);
}
