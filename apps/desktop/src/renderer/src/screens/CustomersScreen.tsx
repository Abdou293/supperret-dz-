import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CustomerDetail, LedgerEntryView } from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { centimesToInput } from '../lib/catalog.js';
import { formatMoney } from '../lib/format.js';
import { initialFocus, useAppStore, useFormatContext, usePermission } from '../store/app.store.js';
import { Badge, Banner, Button, Chips, Field, Modal, Select, Spinner, TextInput } from '../components/ui.jsx';
import { DebtHeadline, LedgerTable, typedMoney } from './PartnerParts.jsx';

/** Customers and what they owe ("كريدي"): list, statement, collecting payments, credit limits. */
export function CustomersScreen(): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const canManage = usePermission('customer.manage');
  const canCollect = usePermission('customer.collect_debt');
  const [query, setQuery] = useState('');
  const [debtOnly, setDebtOnly] = useState(() => initialFocus() === 'debts');
  const [list, setList] = useState<CustomerDetail[] | null>(null);
  const [token, setToken] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<CustomerDetail | 'new' | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('customers:list', { query, debtOnly });
      if (!cancelled && r.ok) setList(r.data);
    })();
    return () => { cancelled = true; };
  }, [query, debtOnly, token]);

  const total = (list ?? []).reduce((a, c) => a + Math.max(c.balanceCentimes, 0), 0);
  const reload = (): void => setToken((n) => n + 1);

  return (
    <div className="stack screen-fill">
      <div className="row-between wrap">
        <div>
          <h1>{t('nav.customers')}</h1>
          <p className="muted small">{t('customers.totalOwed', { amount: formatMoney(total, fmt) })}</p>
        </div>
        {canManage && <Button variant="primary" onClick={() => setEditing('new')}>+ {t('customers.add')}</Button>}
      </div>
      <div className="filters">
        <input className="input" type="search" value={query} placeholder={t('partners.search')} onChange={(e) => setQuery(e.target.value)} />
        <Chips value={debtOnly ? 'debt' : 'all'} onChange={(v) => setDebtOnly(v === 'debt')} options={[{ value: 'all', label: t('customers.everyone') }, { value: 'debt', label: t('customers.debtOnly') }]} />
      </div>
      {list === null ? <Spinner /> : list.length === 0 ? <div className="card empty"><p className="muted">{t('customers.empty')}</p></div> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>{t('pos.name')}</th><th>{t('pos.phone')}</th><th className="num">{t('customers.limit')}</th><th className="num">{t('customers.owes')}</th><th /></tr></thead>
            <tbody>
              {list.map((c) => (
                <tr key={c.id} data-testid="customer-row">
                  <td><button type="button" className="name-btn" onClick={() => setOpen(c.id)}>{c.name}</button>{!c.active && <Badge tone="warn">{t('partners.inactive')}</Badge>}</td>
                  <td className="mono small" dir="ltr">{c.phone ?? ''}</td>
                  <td className="num">{c.creditLimitCentimes > 0 ? formatMoney(c.creditLimitCentimes, fmt) : '—'}</td>
                  <td className="num">{c.balanceCentimes > 0 ? <Badge tone="warn">{formatMoney(c.balanceCentimes, fmt)}</Badge> : formatMoney(0, fmt)}</td>
                  <td>
                    <div className="row" style={{ justifyContent: 'flex-end' }}>
                      {canCollect && c.balanceCentimes > 0 && <Button size="sm" variant="primary" onClick={() => setOpen(c.id)}>{t('customers.collect')}</Button>}
                      <Button size="sm" variant="ghost" onClick={() => setOpen(c.id)}>{t('partners.statement')}</Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open !== null && <CustomerModal id={open} onClose={() => { setOpen(null); reload(); }} onEdit={(c) => { setOpen(null); setEditing(c); }} />}
      {editing !== null && <CustomerEditModal customer={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </div>
  );
}

function CustomerModal({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (c: CustomerDetail) => void }): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const toast = useAppStore((s) => s.toast);
  const canCollect = usePermission('customer.collect_debt');
  const canLimit = usePermission('customer.set_credit_limit');
  const canManage = usePermission('customer.manage');
  const [data, setData] = useState<{ partner: CustomerDetail; entries: LedgerEntryView[] } | null>(null);
  const [token, setToken] = useState(0);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'cash' | 'card'>('cash');
  const [limit, setLimit] = useState('');
  const [writeOff, setWriteOff] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('customers:statement', { id });
      if (!cancelled && r.ok) { setData(r.data); setLimit(centimesToInput(r.data.partner.creditLimitCentimes)); }
    })();
    return () => { cancelled = true; };
  }, [id, token]);

  const run = async (p: Promise<{ ok: boolean; error?: { messageKey: string } }>, done: string): Promise<void> => {
    const r = await p;
    if (r.ok) { toast('ok', done); setError(null); setAmount(''); setWriteOff(''); setReason(''); setToken((n) => n + 1); }
    else setError(t(r.error?.messageKey ?? 'errors.unknown'));
  };

  if (data === null) return <Modal title={t('nav.customers')} onClose={onClose}><Spinner /></Modal>;
  const c = data.partner;
  return (
    <Modal title={c.name} size="lg" onClose={onClose} footer={<>{canManage && <Button onClick={() => onEdit(c)}>{t('app.edit')}</Button>}<Button onClick={onClose}>{t('app.close')}</Button></>}>
      <div className="stack">
        <DebtHeadline label={t('customers.owes')} amount={c.balanceCentimes} extra={c.creditLimitCentimes > 0 ? `${t('customers.limit')}: ${formatMoney(c.creditLimitCentimes, fmt)}` : t('customers.noCredit')} />
        {error !== null && <Banner tone="danger">{error}</Banner>}
        {canCollect && c.balanceCentimes > 0 && (
          <div className="row wrap" style={{ alignItems: 'flex-end' }}>
            <Field label={t('customers.collectAmount')}><TextInput autoFocus value={amount} onChange={setAmount} inputMode="decimal" /></Field>
            <Button variant="ghost" onClick={() => setAmount(centimesToInput(c.balanceCentimes))}>{t('partners.payAll')}</Button>
            <Field label={t('customers.method')}><Select value={method} onChange={setMethod} options={[{ value: 'cash', label: t('pos.mode.cash') }, { value: 'card', label: t('pos.mode.card') }]} /></Field>
            <Button variant="primary" disabled={typedMoney(amount) === null} onClick={() => { const v = typedMoney(amount); if (v !== null) void run(tryCall('customers:collect', { customerId: c.id, amountCentimes: v, method }), t('customers.collected')); }}>{t('customers.collect')}</Button>
          </div>
        )}
        <LedgerTable entries={data.entries} />
        {canLimit && (
          <details className="more-box">
            <summary>{t('customers.moreActions')}</summary>
            <div className="stack">
        {canLimit && (
          <div className="row wrap" style={{ alignItems: 'flex-end' }}>
            <Field label={t('customers.limit')} hint={t('customers.limitHint')}><TextInput value={limit} onChange={setLimit} inputMode="decimal" /></Field>
            <Button onClick={() => { const v = limit.trim() === '' ? 0 : typedMoney(limit); if (v !== null) void run(tryCall('customers:creditLimit', { id: c.id, limitCentimes: v }), t('app.saved')); }}>{t('app.save')}</Button>
          </div>
        )}
        {canLimit && c.balanceCentimes > 0 && (
          <div className="row wrap" style={{ alignItems: 'flex-end' }}>
            <Field label={t('customers.writeOffAmount')}><TextInput value={writeOff} onChange={setWriteOff} inputMode="decimal" /></Field>
            <Field label={t('pos.reason')}><TextInput value={reason} onChange={setReason} /></Field>
            <Button variant="danger" disabled={typedMoney(writeOff) === null || reason.trim() === ''} onClick={() => { const v = typedMoney(writeOff); if (v !== null) void run(tryCall('customers:writeOff', { id: c.id, amountCentimes: v, reason }), t('customers.writtenOff')); }}>{t('customers.writeOff')}</Button>
          </div>
        )}
            </div>
          </details>
        )}
      </div>
    </Modal>
  );
}

function CustomerEditModal({ customer, onClose, onSaved }: { customer: CustomerDetail | null; onClose: () => void; onSaved: () => void }): ReactNode {
  const { t } = useTranslation();
  const [name, setName] = useState(customer?.name ?? '');
  const [phone, setPhone] = useState(customer?.phone ?? '');
  const [address, setAddress] = useState(customer?.addressLine ?? '');
  const [note, setNote] = useState(customer?.note ?? '');
  const [active, setActive] = useState(customer?.active ?? true);
  const [error, setError] = useState<string | null>(null);
  const save = async (): Promise<void> => {
    const r = customer === null
      ? await tryCall('customers:create', { name, phone: phone.trim() === '' ? null : phone })
      : await tryCall('customers:update', { id: customer.id, name, phone: phone.trim() === '' ? null : phone, addressLine: address, note, active });
    if (r.ok) onSaved(); else setError(t(r.error.messageKey));
  };
  return (
    <Modal title={customer === null ? t('customers.add') : t('app.edit')} onClose={onClose} footer={<><Button onClick={onClose}>{t('app.cancel')}</Button><Button variant="primary" disabled={name.trim() === ''} onClick={() => void save()}>{t('app.save')}</Button></>}>
      <div className="stack">
        <Field label={t('pos.name')} required><TextInput autoFocus value={name} onChange={setName} /></Field>
        <Field label={t('pos.phone')}><TextInput value={phone} onChange={setPhone} inputMode="tel" /></Field>
        {customer !== null && <>
          <Field label={t('partners.address')}><TextInput value={address} onChange={setAddress} /></Field>
          <Field label={t('partners.note')}><TextInput value={note} onChange={setNote} /></Field>
          <label className="row"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />{t('partners.active')}</label>
        </>}
        {error !== null && <Banner tone="danger">{error}</Banner>}
      </div>
    </Modal>
  );
}
