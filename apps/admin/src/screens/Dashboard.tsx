import type { FormEvent, ReactNode } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase.js';

type Tab = 'overview' | 'owners' | 'licenses' | 'audit';
interface Counters { owners: number; owners_suspended: number; stores: number; licenses: number; sync_active: number; sync_expiring_30d: number }
interface Owner { id: string; name: string; email: string | null; phone: string | null; status: 'active' | 'suspended'; created_at: string }
interface Lic { id: string; license_id: string; machine_id: string; issued_at: string; sync_expires_on: string | null; revoked_at: string | null; owners: { name: string } | null }
interface Audit { id: number; action: string; entity: string | null; at: string }

const fmtDate = (iso: string | null): string => (iso === null ? '—' : new Date(iso).toLocaleDateString('ar-DZ'));

async function log(action: string, entity: string, id: string, details: Record<string, unknown> = {}): Promise<void> {
  await supabase.rpc('admin_log', { p_action: action, p_entity: entity, p_entity_id: id, p_details: details });
}

export function Dashboard({ onSignOut }: { onSignOut: () => void }): ReactNode {
  const [tab, setTab] = useState<Tab>('overview');
  const tabs: [Tab, string][] = [['overview', 'نظرة عامة'], ['owners', 'المالكون'], ['licenses', 'التراخيص'], ['audit', 'سجل العمليات']];
  return (
    <div className="shell">
      <div className="top">
        <h1>لوحة إدارة GroceryPOS</h1>
        <button onClick={onSignOut}>تسجيل الخروج</button>
      </div>
      <div className="tabs" role="tablist">
        {tabs.map(([k, label]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{label}</button>)}
      </div>
      {tab === 'overview' && <Overview />}
      {tab === 'owners' && <Owners />}
      {tab === 'licenses' && <Licenses />}
      {tab === 'audit' && <AuditLog />}
    </div>
  );
}

function Overview(): ReactNode {
  const [c, setC] = useState<Counters | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let off = false;
    void (async () => {
      const { data, error } = await supabase.rpc('admin_dashboard');
      if (!off) { if (error !== null) setErr(true); else setC(data as Counters); }
    })();
    return () => { off = true; };
  }, []);
  if (err) return <div className="err">تعذّر تحميل الأرقام.</div>;
  if (c === null) return <p className="muted">…</p>;
  const items: [string, number][] = [['المالكون', c.owners], ['موقوفون', c.owners_suspended], ['المحلات', c.stores], ['تراخيص سارية', c.licenses], ['مزامنة فعّالة', c.sync_active], ['تنتهي مزامنتها خلال 30 يومًا', c.sync_expiring_30d]];
  return <div className="stats">{items.map(([l, n]) => <div key={l} className="card stat"><span className="muted">{l}</span><b>{n}</b></div>)}</div>;
}

function Owners(): ReactNode {
  const [rows, setRows] = useState<Owner[] | null>(null);
  const [token, setToken] = useState(0);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState<{ owner: string; value: string; join: boolean } | null>(null);

  useEffect(() => {
    let off = false;
    void (async () => {
      const { data } = await supabase.from('owners').select('id,name,email,phone,status,created_at').order('created_at', { ascending: false }).limit(500);
      if (!off) setRows((data ?? []) as Owner[]);
    })();
    return () => { off = true; };
  }, [token]);

  const add = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    const { data, error: err } = await supabase.from('owners').insert({ name: name.trim(), email: email.trim() || null, phone: phone.trim() || null }).select('id').single();
    if (err !== null || data === null) { setError('تعذّرت الإضافة: تحقق من الاسم (حرفان على الأقل).'); return; }
    await log('owner.created', 'owners', data.id as string);
    setName(''); setEmail(''); setPhone(''); setToken((n) => n + 1);
  };
  const toggle = useCallback(async (o: Owner): Promise<void> => {
    const status = o.status === 'active' ? 'suspended' : 'active';
    const { error: err } = await supabase.from('owners').update({ status }).eq('id', o.id);
    if (err === null) { await log(`owner.${status}`, 'owners', o.id); setToken((n) => n + 1); }
  }, []);

  // A one-time code that links ONE shop PC to this owner's cloud space. Shown once; only its hash is stored.
  const makeCode = async (o: Owner, join: boolean): Promise<void> => {
    let storeId: string | null = null;
    if (join) {
      const { data } = await supabase.from('stores').select('id').eq('owner_id', o.id).is('deleted_at', null).order('created_at').limit(1);
      storeId = (data?.[0] as { id: string } | undefined)?.id ?? null;
      if (storeId === null) { setError('لا يوجد محل لهذا المالك بعد: أنشئ رمز «محل جديد» أولًا.'); return; }
    }
    const { data, error: err } = await supabase.rpc('admin_create_enroll_code', { p_owner_id: o.id, p_store_id: storeId, p_valid_hours: 72 });
    if (err !== null || typeof data !== 'string') { setError('تعذّر إنشاء الرمز.'); return; }
    setError(null); setCode({ owner: o.name, value: data, join });
  };

  return (
    <div className="card">
      <h2>المالكون</h2>
      {code !== null && (
        <div className="card ok" role="status">
          <b>رمز الربط لـ {code.owner} ({code.join ? 'جهاز إضافي لنفس المحل' : 'محل جديد'}):</b>
          <code dir="ltr" style={{ fontSize: '1.4rem' }}>{code.value}</code>
          <span className="muted">يظهر مرة واحدة فقط، صالح 72 ساعة ولمرة واحدة. أرسله للزبون عبر واتساب.</span>
          <button onClick={() => setCode(null)}>إخفاء</button>
        </div>
      )}
      <form className="row" onSubmit={(e) => void add(e)}>
        <label>الاسم<input required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>البريد<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr" /></label>
        <label>الهاتف<input value={phone} onChange={(e) => setPhone(e.target.value)} dir="ltr" /></label>
        <button className="primary">إضافة مالك</button>
      </form>
      {error !== null && <div className="err">{error}</div>}
      {rows === null ? <p className="muted">…</p> : (
        <table><thead><tr><th>الاسم</th><th>البريد</th><th>الهاتف</th><th>الحالة</th><th>تاريخ الإنشاء</th><th /></tr></thead>
          <tbody>{rows.map((o) => (
            <tr key={o.id}><td>{o.name}</td><td dir="ltr">{o.email ?? '—'}</td><td dir="ltr">{o.phone ?? '—'}</td>
              <td><span className={`badge ${o.status === 'suspended' ? 'bad' : ''}`}>{o.status === 'active' ? 'نشط' : 'موقوف'}</span></td>
              <td>{fmtDate(o.created_at)}</td><td><button className={o.status === 'active' ? 'danger' : ''} onClick={() => void toggle(o)}>{o.status === 'active' ? 'إيقاف' : 'تفعيل'}</button> <button onClick={() => void makeCode(o, false)}>رمز: محل جديد</button> <button onClick={() => void makeCode(o, true)}>رمز: جهاز إضافي</button></td></tr>
          ))}</tbody></table>
      )}
    </div>
  );
}

function Licenses(): ReactNode {
  const [rows, setRows] = useState<Lic[] | null>(null);
  useEffect(() => {
    let off = false;
    void (async () => {
      const { data } = await supabase.from('licenses').select('id,license_id,machine_id,issued_at,sync_expires_on,revoked_at,owners(name)').order('issued_at', { ascending: false }).limit(500);
      if (!off) setRows((data ?? []) as unknown as Lic[]);
    })();
    return () => { off = true; };
  }, []);
  return (
    <div className="card">
      <h2>التراخيص الصادرة</h2>
      <p className="muted">سجل بيانات وصفية فقط. التراخيص نفسها تُصدر بأداة <code>license:gen</code> ولا يُرفع المفتاح السري هنا أبدًا.</p>
      {rows === null ? <p className="muted">…</p> : rows.length === 0 ? <p className="muted">لا توجد تراخيص مسجَّلة بعد.</p> : (
        <table><thead><tr><th>المالك</th><th>رقم الترخيص</th><th>الجهاز</th><th>أُصدر</th><th>المزامنة حتى</th><th>الحالة</th></tr></thead>
          <tbody>{rows.map((l) => (
            <tr key={l.id}><td>{l.owners?.name ?? '—'}</td><td dir="ltr">{l.license_id}</td><td dir="ltr">{l.machine_id}</td><td>{fmtDate(l.issued_at)}</td><td>{fmtDate(l.sync_expires_on)}</td>
              <td>{l.revoked_at === null ? <span className="badge">ساري</span> : <span className="badge bad">ملغى</span>}</td></tr>
          ))}</tbody></table>
      )}
    </div>
  );
}

function AuditLog(): ReactNode {
  const [rows, setRows] = useState<Audit[] | null>(null);
  useEffect(() => {
    let off = false;
    void (async () => {
      const { data } = await supabase.from('admin_audit').select('id,action,entity,at').order('id', { ascending: false }).limit(200);
      if (!off) setRows((data ?? []) as Audit[]);
    })();
    return () => { off = true; };
  }, []);
  return (
    <div className="card">
      <h2>سجل العمليات</h2>
      {rows === null ? <p className="muted">…</p> : (
        <table><thead><tr><th>الوقت</th><th>العملية</th><th>الكيان</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id}><td>{new Date(r.at).toLocaleString('ar-DZ')}</td><td dir="ltr">{r.action}</td><td dir="ltr">{r.entity ?? ''}</td></tr>)}</tbody></table>
      )}
    </div>
  );
}
