import { describe, expect, it } from 'vitest';
import { hasSameKeys } from '../src/lib/i18n';
import { algiersDay, changePercent, formatDZD, lastDays, parsePriceToCentimes, totals, type DayStat } from '../src/lib/stats';

const row = (day: string, net: number, profit = 0, count = 1): DayStat => ({ day, sales_count: count, gross_centimes: net, refunds_centimes: 0, net_centimes: net, cost_centimes: net - profit, profit_centimes: profit, credit_centimes: 0 });

describe('dashboard maths', () => {
  it('zero-fills missing days and keeps order', () => {
    const d = lastDays([row('2026-03-10', 500), row('2026-03-12', 700)], '2026-03-12', 4);
    expect(d.map((x) => x.day)).toEqual(['2026-03-09', '2026-03-10', '2026-03-11', '2026-03-12']);
    expect(d.map((x) => x.net_centimes)).toEqual([0, 500, 0, 700]);
  });
  it('sums money as integers', () => {
    expect(totals([row('a', 1_050, 300, 2), row('b', 2_950, 900, 3)])).toEqual({ net: 4_000, profit: 1_200, count: 5, credit: 0 });
  });
  it('percent change, with nothing to compare against', () => {
    expect(changePercent(120, 100)).toBe(20);
    expect(changePercent(50, 100)).toBe(-50);
    expect(changePercent(10, 0)).toBeNull();
  });
  it('uses the Algerian day (UTC+1): 23:30 UTC is already tomorrow', () => {
    expect(algiersDay(new Date('2026-03-10T23:30:00Z'))).toBe('2026-03-11');
    expect(algiersDay(new Date('2026-03-10T10:00:00Z'))).toBe('2026-03-10');
  });
  it('formats dinars without decimals in both languages', () => {
    expect(formatDZD(1_250_000, 'fr')).toMatch(/12\s?500 DA$/);
    expect(formatDZD(1_250_000, 'ar')).toMatch(/12.?500 دج$/);
  });
  it('parses prices the way people type them, and rejects nonsense', () => {
    expect(parsePriceToCentimes('1 250')).toBe(125_000);
    expect(parsePriceToCentimes('149,5')).toBe(14_950);
    for (const bad of ['', '0', '-5', 'abc', '1.234', '1e9', '99999999999']) expect(parsePriceToCentimes(bad)).toBeNull();
  });
  it('has the same words in Arabic and French', () => { expect(hasSameKeys()).toBe(true); });
});
