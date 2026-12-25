import type { TFunction } from 'i18next';
import { formatDate, formatDateTime, formatInteger, formatMoney, type FormatContext } from './format.js';

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Internal ids and technical fields: true, but useless to a shop owner. */
const HIDDEN = new Set(['storeId', 'licenseId', 'options', 'remote', 'trigger', 'id', 'createdAt', 'updatedAt', 'logoDataUrl', 'categoryId', 'saved', 'format', 'type', 'reason', 'delta', 'kind']);
const MONEY = new Set(['price', 'wholesale', 'cost']);
const QTY = new Set(['balance', 'minStock', 'before', 'after']);
const TRANSLATED: Record<string, string> = {
  role: 'users.role_',
  method: 'pos.mode.',
};

/**
 * Turns the metadata of an audit entry into short sentences ("السعر: 100 ← 120").
 * A field without a translated label is left out rather than shown as code.
 */
export function auditDetails(metadata: Json, t: TFunction, fmt: FormatContext, rtl: boolean): string[] {
  const arrow = rtl ? ' ← ' : ' → ';
  const out: string[] = [];

  const value = (key: string, v: unknown): string => {
    if (v === null || v === undefined || v === '') return '—';
    if (typeof v === 'boolean') return t(v ? 'app.yes' : 'app.no');
    if (typeof v === 'number') {
      if (key.endsWith('Centimes') || MONEY.has(key)) return formatMoney(v, fmt);
      if (key.endsWith('Thousandths') || QTY.has(key)) return String(v / 1000).replace('.', ',');
      if (key.endsWith('Bp')) return `${v / 100}%`;
      return /No$/.test(key) ? String(v) : formatInteger(v, fmt);
    }
    if (Array.isArray(v)) return v.map((x) => value(key, x)).join('، ') || '—';
    if (typeof v !== 'string') return '';
    if (TRANSLATED[key] !== undefined) return t(`${TRANSLATED[key]}${v}`, { defaultValue: v });
    if (key === 'lockedUntil') return formatDateTime(v, fmt);
    if (key === 'expiryDate') return formatDate(v, fmt);
    return v;
  };
  const push = (key: string, text: string): void => {
    const label = t(`audit.f.${key}`, { defaultValue: '?' });
    if (label !== '?' && text !== '') out.push(`${label}: ${text}`);
  };

  const walk = (data: Json): void => {
    // { before: {…}, after: {…} }: only what changed.
    if (isObject(data.before) && isObject(data.after)) {
      const { before, after } = data;
      for (const key of Object.keys(after)) {
        if (HIDDEN.has(key) || JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
        push(key, `${value(key, before[key])}${arrow}${value(key, after[key])}`);
      }
      if (out.length === 0 && typeof after.name === 'string') out.push(after.name);
      return;
    }
    if (typeof data.from === 'number' && typeof data.to === 'number') {
      for (const key of ['name', 'product']) if (typeof data[key] === 'string') out.push(data[key]);
      out.push(`${formatMoney(data.from, fmt)}${arrow}${formatMoney(data.to, fmt)}`);
      return;
    }
    for (const [key, v] of Object.entries(data)) {
      if (HIDDEN.has(key) || v === null || v === '') continue;
      if (key === 'changed' && isObject(v)) walk(v);
      else if ((key === 'nameAr' || key === 'name' || key === 'product') && typeof v === 'string') out.unshift(v);
      else if (isObject(v) && 'from' in v && 'to' in v) {
        if (JSON.stringify(v.from) !== JSON.stringify(v.to)) push(key, `${value(key, v.from)}${arrow}${value(key, v.to)}`);
      } else if (!isObject(v)) push(key, value(key, v));
    }
  };
  walk(metadata);
  return out;
}
