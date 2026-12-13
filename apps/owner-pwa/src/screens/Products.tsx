import type { ReactNode } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { t, type Lang } from '../lib/i18n.js';
import { formatDZD, parsePriceToCentimes } from '../lib/stats.js';

interface Product { row_id: string; name: string; price: number }
interface Command { id: string; kind: string; args: { name?: string; price_centimes?: number }; status: 'pending' | 'done' | 'failed' | 'unsupported'; issued_at: string }

export function Products({ lang, storeId }: { lang: Lang; storeId: string | null }): ReactNode {
  const [q, setQ] = useState('');
  const [list, setList] = useState<Product[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [price, setPrice] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [cmds, setCmds] = useState<Command[]>([]);

  const loadCmds = useCallback(async () => {
    if (storeId === null) return;
    const { data } = await supabase.from('store_commands').select('id,kind,args,status,issued_at').eq('store_id', storeId).order('issued_at', { ascending: false }).limit(15);
    setCmds((data ?? []) as Command[]);
  }, [storeId]);
  useEffect(() => { void loadCmds(); }, [loadCmds]);

  useEffect(() => {
    if (storeId === null || q.trim().length < 2) { setList([]); return; }
    const h = setTimeout(() => {
      void (async () => {
        // The cloud copy of a product is a JSON document; filter by name on the server, never download the whole catalogue.
        const { data } = await supabase.from('sync_rows').select('row_id,payload').eq('store_id', storeId).eq('table_name', 'products').ilike('payload->>name_ar', `%${q.trim().replace(/[%_]/g, '')}%`).limit(20);
        setList(((data ?? []) as { row_id: string; payload: { name_ar?: string; price_centimes?: number; deleted_at?: string | null } }[])
          .filter((r) => r.payload.deleted_at === null || r.payload.deleted_at === undefined)
          .map((r) => ({ row_id: r.row_id, name: r.payload.name_ar ?? '?', price: r.payload.price_centimes ?? 0 })));
      })();
    }, 300);
    return () => clearTimeout(h);
  }, [q, storeId]);

  const send = async (p: Product): Promise<void> => {
    const cents = parsePriceToCentimes(price);
    if (cents === null || storeId === null) { setMsg(t(lang, 'badPrice')); return; }
    const { error } = await supabase.from('store_commands').insert({ store_id: storeId, kind: 'price.update', args: { product_id: p.row_id, name: p.name, price_centimes: cents } });
    if (error !== null) { setMsg(t(lang, 'bad')); return; }
    setMsg(t(lang, 'sent')); setOpen(null); setPrice(''); void loadCmds();
  };

  return (
    <section>
      <input className="search" placeholder={t(lang, 'search')} value={q} onChange={(e) => setQ(e.target.value)} />
      {msg !== null && <div className="card ok" role="status">{msg}</div>}
      {list.map((p) => (
        <div key={p.row_id} className="card">
          <div className="row between"><b>{p.name}</b><span>{formatDZD(p.price, lang)}</span></div>
          {open === p.row_id ? (
            <div className="row">
              <input inputMode="decimal" placeholder={t(lang, 'newPrice')} value={price} onChange={(e) => setPrice(e.target.value)} dir="ltr" />
              <button className="primary" onClick={() => void send(p)}>{t(lang, 'send')}</button>
            </div>
          ) : <button className="link" onClick={() => { setOpen(p.row_id); setMsg(null); }}>{t(lang, 'changePrice')}</button>}
        </div>
      ))}
      <h2>{t(lang, 'commands')}</h2>
      {cmds.length === 0 ? <p className="muted">{t(lang, 'empty')}</p> : cmds.map((c) => (
        <div key={c.id} className="card row between"><span>{c.args.name ?? c.kind} → {c.args.price_centimes !== undefined ? formatDZD(c.args.price_centimes, lang) : ''}</span><span className={`badge ${c.status}`}>{t(lang, c.status === 'pending' ? 'pending' : c.status)}</span></div>
      ))}
    </section>
  );
}
