import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { LedgerEntryView, PurchaseListItem, SupplierSummary } from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { centimesToInput } from '../lib/catalog.js';
import { formatDateTime, formatMoney } from '../lib/format.js';
import { useAppStore, useFormatContext, usePermission } from '../store/app.store.js';
import { Badge, Banner, Button, Field, Modal, Spinner, TextInput } from '../components/ui.jsx';
import { DebtHeadline, LedgerTable, typedMoney } from './PartnerParts.jsx';

/** Suppliers and what the shop owes them. */
export function SuppliersScreen(): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const canManage = usePermission('supplier.manage');
  const canPay = usePermission('supplier.pay');
  const [query, setQuery] = useState('');
  const [list, setList] = useState<SupplierSummary[] | null>(null);
  const [token, setToken] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<SupplierSummary | 'new' | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('suppliers:list', { query });
      if (!cancelled && r.ok) setList(r.data);
    })();
    return () => { cancelled = true; };
  }, [query, token]);
  const reload = (): void => setToken((n) => n + 1);
  const owed = (list ?? []).reduce((a, s) => a + Math.max(s.balanceCentimes, 0), 0);

  return (
    <div className="stack screen-fill">
      <div className="row-between wrap">
        <div>
          <h1>{t('nav.suppliers')}</h1>
          <p className="muted small">{t('suppliers.totalOwed', { amount: formatMoney(owed, fmt) })}</p>
        </div>
        {canManage && <Button variant="primary" onClick={() => setEditing('new')}>+ {t('suppliers.add')}</Button>}
      </div>
      <div className="filters"><input className="input" type="search" value={query} placeholder={t('partners.search')} onChange={(e) => setQuery(e.target.value)} /></div>
      {list === null ? <Spinner /> : list.length === 0 ? <div className="card empty"><p className="muted">{t('suppliers.empty')}</p></div> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>{t('pos.name')}</th><th>{t('pos.phone')}</th><th className="num">{t('suppliers.weOwe')}</th><th /></tr></thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id} data-testid="supplier-row">
                  <td><button type="button" className="name-btn" onClick={() => setOpen(s.id)}>{s.name}</button></td>
                  <td className="mono small" dir="ltr">{s.phone ?? ''}</td>
                  <td className="num">{s.balanceCentimes > 0 ? <Badge tone="warn">{formatMoney(s.balanceCentimes, fmt)}</Badge> : formatMoney(0, fmt)}</td>
                  <td>
                    <div className="row" style={{ justifyContent: 'flex-end' }}>
                      {canPay && s.balanceCentimes > 0 && <Button size="sm" variant="primary" onClick={() => setOpen(s.id)}>{t('suppliers.pay')}</Button>}
                      <Button size="sm" variant="ghost" onClick={() => setOpen(s.id)}>{t('partners.statement')}</Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open !== null && <SupplierModal id={open} onClose={() => { setOpen(null); reload(); }} onEdit={(s) => { setOpen(null); setEditing(s); }} />}
      {editing !== null && <SupplierEditModal supplier={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </div>
  );
}

function SupplierModal({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (s: SupplierSummary) => void }): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const toast = useAppStore((s) => s.toast);
  const canPay = usePermission('supplier.pay');
  const canManage = usePermission('supplier.manage');
  const [data, setData] = useState<{ partner: SupplierSummary; entries: LedgerEntryView[] } | null>(null);
  const [purchases, setPurchases] = useState<PurchaseListItem[]>([]);
  const [token, setToken] = useState(0);
  const [amount, setAmount] = useState('');
  const [fromDrawer, setFromDrawer] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('suppliers:statement', { id });
      const p = await tryCall('purchases:list', { supplierId: id, limit: 20 });
      if (cancelled) return;
      if (r.ok) setData(r.data);
      if (p.ok) setPurchases(p.data);
    })();
    return () => { cancelled = true; };
  }, [id, token]);

  const pay = async (): Promise<void> => {
    const v = typedMoney(amount);
    if (v === null) return;
    const r = await tryCall('suppliers:pay', { supplierId: id, amountCentimes: v, fromDrawer });
    if (r.ok) { toast('ok', t('suppliers.paid')); setAmount(''); setError(null); setToken((n) => n + 1); } else setError(t(r.error.messageKey));
  };

  if (data === null) return <Modal title={t('nav.suppliers')} onClose={onClose}><Spinner /></Modal>;
  const s = data.partner;
  return (
    <Modal title={s.name} size="lg" onClose={onClose} footer={<>{canManage && <Button onClick={() => onEdit(s)}>{t('app.edit')}</Button>}<Button onClick={onClose}>{t('app.close')}</Button></>}>
      <div className="stack">
        <DebtHeadline label={t('suppliers.weOwe')} amount={s.balanceCentimes} />
        {error !== null && <Banner tone="danger">{error}</Banner>}
        {canPay && s.balanceCentimes > 0 && (
          <div className="row wrap" style={{ alignItems: 'flex-end' }}>
            <Field label={t('suppliers.payAmount')}><TextInput autoFocus value={amount} onChange={setAmount} inputMode="decimal" /></Field>
            <Button variant="ghost" onClick={() => setAmount(centimesToInput(s.balanceCentimes))}>{t('partners.payAll')}</Button>
            <label className="row"><input type="checkbox" checked={fromDrawer} onChange={(e) => setFromDrawer(e.target.checked)} />{t('suppliers.fromDrawer')}</label>
            <Button variant="primary" disabled={typedMoney(amount) === null} onClick={() => void pay()}>{t('suppliers.pay')}</Button>
          </div>
        )}
        <LedgerTable entries={data.entries} />
        {purchases.length > 0 && (
          <>
            <strong>{t('suppliers.recentPurchases')}</strong>
            <ul className="stack-sm">{purchases.map((p) => <li key={p.id} className="small">#{p.purchaseNo} · {formatDateTime(p.occurredAt, fmt)} · {formatMoney(p.totalCentimes, fmt)} {p.invoiceNo !== null && `· ${p.invoiceNo}`}</li>)}</ul>
          </>
        )}
      </div>
    </Modal>
  );
}

export function SupplierEditModal({ supplier, onClose, onSaved }: { supplier: SupplierSummary | null; onClose: () => void; onSaved: (s: SupplierSummary) => void }): ReactNode {
  const { t } = useTranslation();
  const [name, setName] = useState(supplier?.name ?? '');
  const [phone, setPhone] = useState(supplier?.phone ?? '');
  const [address, setAddress] = useState(supplier?.addressLine ?? '');
  const [note, setNote] = useState(supplier?.note ?? '');
  const [error, setError] = useState<string | null>(null);
  const save = async (): Promise<void> => {
    const r = await tryCall('suppliers:save', { ...(supplier === null ? {} : { id: supplier.id }), name, phone: phone.trim() === '' ? null : phone, addressLine: address.trim() === '' ? null : address, note: note.trim() === '' ? null : note });
    if (r.ok) onSaved(r.data); else setError(t(r.error.messageKey));
  };
  return (
    <Modal title={supplier === null ? t('suppliers.add') : t('app.edit')} onClose={onClose} footer={<><Button onClick={onClose}>{t('app.cancel')}</Button><Button variant="primary" disabled={name.trim() === ''} onClick={() => void save()}>{t('app.save')}</Button></>}>
      <div className="stack">
        <Field label={t('pos.name')} required><TextInput autoFocus value={name} onChange={setName} /></Field>
        <Field label={t('pos.phone')}><TextInput value={phone} onChange={setPhone} inputMode="tel" /></Field>
        <Field label={t('partners.address')}><TextInput value={address} onChange={setAddress} /></Field>
        <Field label={t('partners.note')}><TextInput value={note} onChange={setNote} /></Field>
        {error !== null && <Banner tone="danger">{error}</Banner>}
      </div>
    </Modal>
  );
}
