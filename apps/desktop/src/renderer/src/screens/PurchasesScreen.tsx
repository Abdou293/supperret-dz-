import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { lineAmount, parseMoney, parseQty, type ProductListItem, type PurchaseDetail, type PurchaseListItem, type SupplierSummary } from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { centimesToInput, displayName, inputToIso, qtyInputMode } from '../lib/catalog.js';
import { formatDateTime, formatInteger, formatMoney, formatQty } from '../lib/format.js';
import { useAppStore, useFormatContext, usePermission } from '../store/app.store.js';
import { Badge, Banner, Button, Field, Modal, Select, Spinner, TextInput } from '../components/ui.jsx';

/** Purchases: receiving deliveries — stock, batch/expiry, cost and what is owed to the supplier. */
export function PurchasesScreen(): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const [list, setList] = useState<PurchaseListItem[] | null>(null);
  const [token, setToken] = useState(0);
  const [creating, setCreating] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('purchases:list', {});
      if (!cancelled && r.ok) setList(r.data);
    })();
    return () => { cancelled = true; };
  }, [token]);

  return (
    <div className="stack">
      <div className="row-between wrap">
        <h1>{t('nav.purchases')}</h1>
        <Button variant="primary" onClick={() => setCreating(true)}>{t('purchases.new')}</Button>
      </div>
      {list === null ? <Spinner /> : list.length === 0 ? <div className="card center muted" style={{ padding: 'var(--s-8)' }}>{t('purchases.empty')}</div> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>#</th><th>{t('partners.date')}</th><th>{t('purchases.supplier')}</th><th>{t('purchases.invoice')}</th><th className="num">{t('purchases.total')}</th><th className="num">{t('purchases.unpaid')}</th></tr></thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.id} data-testid="purchase-row" style={{ cursor: 'pointer' }} onClick={() => setDetail(p.id)}>
                  <td>{formatInteger(p.purchaseNo, fmt)}</td>
                  <td className="small">{formatDateTime(p.occurredAt, fmt)}</td>
                  <td>{p.supplierName ?? '—'}</td>
                  <td>{p.invoiceNo ?? ''}</td>
                  <td className="num">{formatMoney(p.totalCentimes, fmt)}</td>
                  <td className="num">{p.totalCentimes > p.paidCentimes ? <Badge tone="warn">{formatMoney(p.totalCentimes - p.paidCentimes, fmt)}</Badge> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && <NewPurchaseModal onClose={() => setCreating(false)} onSaved={() => { setCreating(false); setToken((n) => n + 1); }} />}
      {detail !== null && <PurchaseDetailModal id={detail} onClose={() => setDetail(null)} />}
    </div>
  );
}

function PurchaseDetailModal({ id, onClose }: { id: string; onClose: () => void }): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const [d, setD] = useState<PurchaseDetail | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('purchases:get', { id });
      if (!cancelled && r.ok) setD(r.data);
    })();
    return () => { cancelled = true; };
  }, [id]);
  return (
    <Modal title={d === null ? t('nav.purchases') : `${t('nav.purchases')} #${formatInteger(d.purchaseNo, fmt)}`} size="lg" onClose={onClose}>
      {d === null ? <Spinner /> : (
        <div className="stack">
          <div className="row wrap"><Badge>{d.supplierName ?? '—'}</Badge><Badge>{formatMoney(d.totalCentimes, fmt)}</Badge><Badge tone={d.paidCentimes >= d.totalCentimes ? 'ok' : 'warn'}>{t('purchases.paid')}: {formatMoney(d.paidCentimes, fmt)}</Badge></div>
          <table className="table">
            <thead><tr><th>{t('pos.product')}</th><th className="num">{t('pos.quantity')}</th><th className="num">{t('purchases.unitCost')}</th><th>{t('purchases.batch')}</th><th>{t('purchases.expiry')}</th><th className="num">{t('pos.lineTotal')}</th></tr></thead>
            <tbody>
              {d.lines.map((l, i) => (
                <tr key={i}>
                  <td>{l.productName}</td>
                  <td className="num">{formatQty(l.qtyThousandths, l.unit as never, fmt)}</td>
                  <td className="num">{formatMoney(l.unitCostCentimes, fmt)}</td>
                  <td>{l.batchCode ?? ''}</td>
                  <td className="small">{l.expiryDate ?? ''}</td>
                  <td className="num">{formatMoney(l.lineTotalCentimes, fmt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

interface DraftLine {
  key: number;
  product: ProductListItem;
  qty: string;
  cost: string;
  batch: string;
  expiry: string;
}

let lineSeq = 0;

function NewPurchaseModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const language = useAppStore((s) => s.settings.language);
  const toast = useAppStore((s) => s.toast);
  const canCost = usePermission('product.view_cost');
  const [suppliers, setSuppliers] = useState<SupplierSummary[]>([]);
  const [supplierId, setSupplierId] = useState('');
  const [invoice, setInvoice] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<{ q: string; items: ProductListItem[] }>({ q: '', items: [] });
  const [discount, setDiscount] = useState('');
  const [paid, setPaid] = useState('');
  const [fromDrawer, setFromDrawer] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('suppliers:list', {});
      if (!cancelled && r.ok) setSuppliers(r.data);
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;
    let cancelled = false;
    const id = window.setTimeout(() => {
      void (async () => {
        const r = await tryCall('products:search', { query: q, limit: 8 });
        if (!cancelled && r.ok) setHits({ q, items: r.data });
      })();
    }, 120);
    return () => { cancelled = true; window.clearTimeout(id); };
  }, [query]);
  const shown = query.trim().length >= 2 && hits.q === query.trim() ? hits.items : [];

  const add = (p: ProductListItem): void => {
    setLines((ls) => [...ls, { key: (lineSeq += 1), product: p, qty: '', cost: canCost && p.costCentimes !== null ? centimesToInput(p.costCentimes) : '', batch: '', expiry: '' }]);
    setQuery('');
  };
  const patchLine = (key: number, patch: Partial<DraftLine>): void => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const parsed = lines.map((l) => ({ l, qty: parseQty(l.qty), cost: parseMoney(l.cost), expiry: inputToIso(l.expiry) }));
  const subtotal = parsed.reduce((a, p) => a + (p.qty !== null && p.cost !== null && p.qty > 0 ? lineAmount(p.cost, p.qty) : 0), 0);
  const disc = discount.trim() === '' ? 0 : (parseMoney(discount) ?? 0);
  const total = Math.max(subtotal - disc, 0);
  const paidNum = paid.trim() === '' ? 0 : (parseMoney(paid) ?? 0);

  const save = async (): Promise<void> => {
    setError(null);
    if (lines.length === 0) { setError(t('purchases.error.empty')); return; }
    for (const p of parsed) {
      if (p.qty === null || p.qty <= 0 || p.cost === null || p.cost < 0) { setError(t('purchases.error.bad_line')); return; }
      if (p.expiry === undefined) { setError(t('purchases.error.bad_date')); return; }
    }
    setBusy(true);
    const r = await tryCall('purchases:create', {
      supplierId: supplierId === '' ? null : supplierId,
      invoiceNo: invoice.trim() === '' ? null : invoice,
      discountCentimes: disc,
      paidCentimes: paidNum,
      paidFromDrawer: fromDrawer,
      lines: parsed.map((p) => ({ productId: p.l.product.id, qtyThousandths: p.qty ?? 0, unitCostCentimes: p.cost ?? 0, batchCode: p.l.batch.trim() === '' ? null : p.l.batch, expiryDate: p.expiry ?? null })),
    });
    setBusy(false);
    if (r.ok) { toast('ok', t('purchases.saved', { no: formatInteger(r.data.purchaseNo, fmt) })); onSaved(); }
    else setError(t(r.error.messageKey, r.error.details));
  };

  return (
    <Modal title={t('purchases.new')} size="xl" onClose={onClose} footer={<><Button onClick={onClose}>{t('app.cancel')}</Button><Button variant="primary" disabled={busy || lines.length === 0} onClick={() => void save()}>{t('app.save')}</Button></>}>
      <div className="stack">
        <div className="row wrap">
          <Field label={t('purchases.supplier')}>
            <Select value={supplierId} onChange={setSupplierId} options={[{ value: '', label: t('purchases.noSupplier') }, ...suppliers.map((s) => ({ value: s.id, label: s.name }))]} />
          </Field>
          <Field label={t('purchases.invoice')}><TextInput value={invoice} onChange={setInvoice} /></Field>
        </div>
        <div style={{ position: 'relative' }}>
          <TextInput value={query} onChange={setQuery} placeholder={t('purchases.addProduct')} />
          {shown.length > 0 && (
            <div className="pos-hits">
              {shown.map((p) => (
                <button key={p.id} type="button" className="pos-hit" onClick={() => add(p)}>
                  <span className="grow">{displayName(p, language)}</span>
                  <span className="muted small">{formatQty(p.stockThousandths, p.unit, fmt)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        {lines.length > 0 && (
          <table className="table">
            <thead><tr><th>{t('pos.product')}</th><th>{t('pos.quantity')}</th><th>{t('purchases.unitCost')}</th><th>{t('purchases.batch')}</th><th>{t('purchases.expiry')}</th><th className="num">{t('pos.lineTotal')}</th><th /></tr></thead>
            <tbody>
              {parsed.map(({ l, qty, cost }) => (
                <tr key={l.key} data-testid="purchase-line">
                  <td>{displayName(l.product, language)}</td>
                  <td style={{ width: 100 }}><TextInput value={l.qty} onChange={(v) => patchLine(l.key, { qty: v })} inputMode={qtyInputMode(l.product.unit)} /></td>
                  <td style={{ width: 110 }}><TextInput value={l.cost} onChange={(v) => patchLine(l.key, { cost: v })} inputMode="decimal" /></td>
                  <td style={{ width: 110 }}><TextInput value={l.batch} onChange={(v) => patchLine(l.key, { batch: v })} /></td>
                  <td style={{ width: 120 }}><TextInput value={l.expiry} onChange={(v) => patchLine(l.key, { expiry: v })} placeholder="JJ/MM/AAAA" /></td>
                  <td className="num">{qty !== null && cost !== null && qty > 0 ? formatMoney(lineAmount(cost, qty), fmt) : '—'}</td>
                  <td><Button size="sm" variant="danger" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>✕</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="row wrap" style={{ alignItems: 'flex-end' }}>
          <Field label={t('pos.discount')}><TextInput value={discount} onChange={setDiscount} inputMode="decimal" /></Field>
          <Field label={t('purchases.paidNow')}><TextInput value={paid} onChange={setPaid} inputMode="decimal" /></Field>
          <label className="row"><input type="checkbox" checked={fromDrawer} onChange={(e) => setFromDrawer(e.target.checked)} />{t('suppliers.fromDrawer')}</label>
          <div className="grow" />
          <div>
            <div className="muted small">{t('purchases.total')}</div>
            <strong data-testid="purchase-total" style={{ fontSize: '1.5rem' }}>{formatMoney(total, fmt)}</strong>
            {total > paidNum && <div className="small">{t('purchases.unpaid')}: {formatMoney(total - paidNum, fmt)}</div>}
          </div>
        </div>
        {error !== null && <Banner tone="danger">{error}</Banner>}
      </div>
    </Modal>
  );
}
