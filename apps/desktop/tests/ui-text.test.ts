import { describe, expect, it } from 'vitest';
import i18next from 'i18next';
import ar from '../src/renderer/src/i18n/locales/ar.json';
import fr from '../src/renderer/src/i18n/locales/fr.json';
import { auditDetails } from '../src/renderer/src/lib/audit-details.js';
import { inputToIso } from '../src/renderer/src/lib/catalog.js';

const fmt = { digits: 'western' as const, currencyLabel: 'دج' };
const i18n = i18next.createInstance();
await i18n.init({ lng: 'ar', resources: { ar: { translation: ar }, fr: { translation: fr } }, interpolation: { escapeValue: false } });
const details = (m: Record<string, unknown>): string => auditDetails(m, i18n.t, fmt, true).join(' | ');

const paths = (o: object, at = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' && v !== null ? paths(v as object, `${at}${k}/`) : [`${at}${k}`]));

describe('what the shop owner reads', () => {
  it('has the same texts in Arabic and French', () => {
    expect(paths(ar).sort()).toEqual(paths(fr).sort());
  });

  it('writes audit details in words, never as raw data', () => {
    expect(details({ name: 'عمي رابح', from: 0, to: 5_000_000 })).toMatch(/^عمي رابح \| 0,00.* ← 50.000,00/);
    expect(details({ product: 'حليب', before: 5000, after: 3000, delta: -2000, note: null })).toBe('حليب | قبل: 5 | بعد: 3');
    expect(details({ before: { name: 'سمير', role: 'cashier', active: true }, after: { name: 'سمير', role: 'manager', active: true } })).toBe('الصفة: كاشير ← مسؤول');
    expect(details({ fileName: 'a.db', kind: 'auto', somethingNew: 1 })).toBe('الملف: a.db');
  });

  it('reads the dates printed on packages', () => {
    expect(inputToIso('31/12/2026')).toBe('2026-12-31');
    expect(inputToIso('5/3/27')).toBe('2027-03-05');
    expect(inputToIso('02/2028')).toBe('2028-02-29');
    expect(inputToIso('13/2027')).toBeUndefined();
    expect(inputToIso('31/02/2027')).toBeUndefined();
    expect(inputToIso('')).toBeNull();
  });
});
