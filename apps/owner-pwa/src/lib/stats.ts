/** Pure helpers for the dashboard (everything money is INTEGER centimes, like the rest of the system). */
export interface DayStat { day: string; sales_count: number; gross_centimes: number; refunds_centimes: number; net_centimes: number; cost_centimes: number; profit_centimes: number; credit_centimes: number }

const DAY = 86_400_000;
/** 'YYYY-MM-DD' of a date in Algeria's fixed UTC+1 (no DST since 2018). */
export function algiersDay(d: Date): string { return new Date(d.getTime() + DAY / 24).toISOString().slice(0, 10); }

/** The last `n` days ending at `today`, oldest first, zero-filled so charts have no holes. */
export function lastDays(rows: readonly DayStat[], today: string, n: number): DayStat[] {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const end = Date.parse(`${today}T00:00:00Z`);
  return Array.from({ length: n }, (_, i) => {
    const day = new Date(end - (n - 1 - i) * DAY).toISOString().slice(0, 10);
    return byDay.get(day) ?? { day, sales_count: 0, gross_centimes: 0, refunds_centimes: 0, net_centimes: 0, cost_centimes: 0, profit_centimes: 0, credit_centimes: 0 };
  });
}

export function totals(days: readonly DayStat[]): { net: number; profit: number; count: number; credit: number } {
  return days.reduce((a, d) => ({ net: a.net + d.net_centimes, profit: a.profit + d.profit_centimes, count: a.count + d.sales_count, credit: a.credit + d.credit_centimes }), { net: 0, profit: 0, count: 0, credit: 0 });
}

/** Change versus the previous period in whole percent; null when there is nothing to compare with. */
export function changePercent(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

export function formatDZD(centimes: number, locale: 'ar' | 'fr'): string {
  const dinars = Math.round(centimes / 100);
  const n = new Intl.NumberFormat(locale === 'ar' ? 'ar-DZ-u-nu-latn' : 'fr-DZ', { maximumFractionDigits: 0 }).format(dinars);
  return locale === 'ar' ? `${n} دج` : `${n} DA`;
}

/** Parses what the owner types ("1 250", "1250,50") into centimes; null when it is not a sane price. */
export function parsePriceToCentimes(input: string): number | null {
  const s = input.trim().replace(/[\s ]/g, '').replace(',', '.');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) return null;
  const c = Math.round(Number(s) * 100);
  return c > 0 && c <= 100_000_000 ? c : null;
}
