import type { ReactNode } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { t, type Lang } from '../lib/i18n.js';
import { algiersDay, changePercent, formatDZD, lastDays, totals, type DayStat } from '../lib/stats.js';

interface Store { id: string; name: string }

export function Home({ lang, storeId, onStore }: { lang: Lang; storeId: string | null; onStore: (id: string) => void }): ReactNode {
  const [stores, setStores] = useState<Store[]>([]);
  const [rows, setRows] = useState<DayStat[] | null>(null);
  const [range, setRange] = useState<1 | 7 | 30>(7);
  const [at, setAt] = useState<Date | null>(null);

  useEffect(() => {
    void (async () => {
      const { data } = await supabase.from('stores').select('id,name').is('deleted_at', null).order('name');
      const list = (data ?? []) as Store[];
      setStores(list);
      if (storeId === null && list[0] !== undefined) onStore(list[0].id);
    })();
  }, [storeId, onStore]);

  const load = useCallback(async () => {
    if (storeId === null) return;
    const from = new Date(Date.now() - 62 * 86_400_000).toISOString().slice(0, 10);
    const { data } = await supabase.from('daily_store_stats').select('day,sales_count,gross_centimes,refunds_centimes,net_centimes,cost_centimes,profit_centimes,credit_centimes').eq('store_id', storeId).gte('day', from).order('day');
    setRows((data ?? []) as DayStat[]); setAt(new Date());
  }, [storeId]);
  useEffect(() => { void load(); }, [load]);
  // Live: refresh when the nightly/roll-up job writes a new row for this owner.
  useEffect(() => {
    if (storeId === null) return;
    const ch = supabase.channel(`stats-${storeId}`).on('postgres_changes', { event: '*', schema: 'public', table: 'daily_store_stats', filter: `store_id=eq.${storeId}` }, () => void load()).subscribe();
    return () => { void supabase.removeChannel(ch); };
  }, [storeId, load]);

  if (rows === null) return <p className="muted">{t(lang, 'loading')}</p>;
  const today = algiersDay(new Date());
  const cur = lastDays(rows, today, range);
  const prevEnd = new Date(Date.parse(`${today}T00:00:00Z`) - range * 86_400_000).toISOString().slice(0, 10);
  const prev = lastDays(rows, prevEnd, range);
  const c = totals(cur); const p = totals(prev);
  const delta = changePercent(c.net, p.net);
  const max = Math.max(1, ...cur.map((d) => d.net_centimes));

  return (
    <section>
      {stores.length > 1 && (
        <select aria-label={t(lang, 'store')} value={storeId ?? ''} onChange={(e) => onStore(e.target.value)}>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      )}
      <div className="seg" role="tablist">
        {([1, 7, 30] as const).map((r) => <button key={r} role="tab" aria-selected={range === r} onClick={() => setRange(r)}>{t(lang, r === 1 ? 'today' : r === 7 ? 'week' : 'month')}</button>)}
      </div>
      {rows.length === 0 ? <div className="card muted">{t(lang, 'noData')}</div> : (
        <>
          <div className="card big">
            <span className="muted">{t(lang, 'net')}</span>
            <b>{formatDZD(c.net, lang)}</b>
            {delta !== null && <small className={delta >= 0 ? 'up' : 'down'}>{delta >= 0 ? '▲' : '▼'} {Math.abs(delta)}% · {t(lang, 'vsPrev')}</small>}
          </div>
          <div className="grid">
            <div className="card"><span className="muted">{t(lang, 'profit')}</span><b>{formatDZD(c.profit, lang)}</b></div>
            <div className="card"><span className="muted">{t(lang, 'sales')}</span><b>{c.count}</b></div>
            <div className="card"><span className="muted">{t(lang, 'credit')}</span><b>{formatDZD(c.credit, lang)}</b></div>
          </div>
          {range > 1 && (
            <svg className="bars" viewBox={`0 0 ${cur.length * 10} 60`} role="img" aria-label={t(lang, 'net')} preserveAspectRatio="none">
              {cur.map((d, i) => <rect key={d.day} x={i * 10 + 1} width={8} y={60 - (d.net_centimes / max) * 56} height={(d.net_centimes / max) * 56 + 0.5} rx={1.5}><title>{`${d.day}: ${formatDZD(d.net_centimes, lang)}`}</title></rect>)}
            </svg>
          )}
        </>
      )}
      <p className="muted small">{at !== null && `${t(lang, 'updated')}: ${at.toLocaleTimeString()}`} <button className="link" onClick={() => void load()}>{t(lang, 'refresh')}</button></p>
    </section>
  );
}
