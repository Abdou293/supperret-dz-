import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScanDetector, lineAmount, parseMoney, parseQty, type Category, type ProductListItem, type PurchaseDetail, type PurchaseListItem, type SupplierSummary } from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { centimesToInput, displayName, inputToIso, qtyInputMode } from '../lib/catalog.js';
import { formatDate, formatDateTime, formatInteger, formatMoney, formatQty } from '../lib/format.js';
import { errorBuzz } from '../lib/sound.js';
import { initialFocus, useAppStore, useFormatContext, usePermission } from '../store/app.store.js';
import { Badge, Banner, Button, ConfirmModal, Field, Modal, Select, Spinner, TextInput } from '../components/ui.jsx';
import { ProductEditor } from './ProductEditor.jsx';
import { SupplierEditModal } from './SuppliersScreen.jsx';

/** Purchases: receiving deliveries — stock, batch/expiry, cost and what is owed to the supplier. */
export function PurchasesScreen(): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const [list, setList] = useState<PurchaseListItem[] | null>(null);
  const [token, setToken] = useState(0);
  const [creating, setCreating] = useState(() => initialFocus() === 'new');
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
    <div className="stack screen-fill">
      <div className="row-between wrap">
        <div>
          <h1>{t('nav.purchases')}</h1>
          <p className="muted small">{t('purchases.intro')}</p>
        </div>
        <Button variant="primary" onClick={() => setCreating(true)}>+ {t('purchases.new')}</Button>
      </div>
      {list === null ? <Spinner /> : list.length === 0 ? <div className="card empty"><p className="muted">{t('purchases.empty')}</p></div> : (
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
                  <td className="small">{l.expiryDate === null ? '' : formatDate(l.expiryDate, fmt)}</td>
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
  /** Selling price; saved on the product when it differs from the current one. */
  price: string;
  batch: string;
  expiry: string;
}

/** The limits the main process enforces. A barcode typed into a price box is not a price. */
const MAX_QTY = 1_000_000_000;
const MAX_MONEY = 10_000_000_000;
const within = (n: number | null, max: number): number | null => (n !== null && n > max ? null : n);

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
  const canEditProduct = usePermission('product.edit');
  const canEditPrice = usePermission('product.edit_price');
  const canPrice = canEditProduct && canEditPrice;
  const canCreate = usePermission('product.create');
  const canSupplier = usePermission('supplier.manage');
  const [unknown, setUnknown] = useState<string | null>(null);
  const [creatingProduct, setCreatingProduct] = useState<string | null>(null);
  const [creatingSupplier, setCreatingSupplier] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [showBatch, setShowBatch] = useState(false);
  const [categories, setCategories] = useState<Category[]>([]);
  const searchRef = useRef<HTMLDivElement>(null);
  const focusSearch = (): void => searchRef.current?.querySelector('input')?.focus();
  /** The line whose quantity box should get the cursor. */
  const [focusKey, setFocusKey] = useState<number | null>(null);

  useEffect(() => {
    if (focusKey === null) return;
    const el = document.querySelector<HTMLInputElement>(`tr[data-line="${focusKey}"] input`);
    el?.focus();
    el?.select();
  }, [focusKey, lines.length]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const c = await tryCall('categories:list');
      if (!cancelled && c.ok) setCategories(c.data);
    })();
    return () => { cancelled = true; };
  }, []);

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

  const linesRef = useRef(lines);
  const fieldsRef = useRef({ paid, discount, invoice });

  /** Adds the product, or goes to its line when it is already on the invoice. */
  const add = useCallback((p: ProductListItem): void => {
    const key = (lineSeq += 1);
    setLines((ls) => {
      if (ls.some((l) => l.product.id === p.id)) return ls;
      return [...ls, { key, product: p, qty: '', cost: canCost && p.costCentimes !== null && p.costCentimes > 0 ? centimesToInput(p.costCentimes) : '', price: centimesToInput(p.priceCentimes), batch: '', expiry: '' }];
    });
    const existing = linesRef.current.find((l) => l.product.id === p.id);
    setFocusKey(existing?.key ?? key);
    setQuery('');
    setUnknown(null);
  }, [canCost]);

  const addByCode = useCallback(async (code: string): Promise<void> => {
    const r = await tryCall('products:search', { query: code, limit: 1 });
    const p = r.ok ? r.data[0] : undefined;
    if (p !== undefined) { add(p); return; }
    setUnknown(code);
    setQuery('');
    errorBuzz();
  }, [add]);

  // The scanner works wherever the cursor is. Its digits land in the focused box first, so the
  // form is put back to what it was before the scan started.
  useEffect(() => {
    linesRef.current = lines;
    fieldsRef.current = { paid, discount, invoice };
  }, [lines, paid, discount, invoice]);
  const blocked = creatingProduct !== null || creatingSupplier || leaving;
  useEffect(() => {
    if (blocked) return;
    const detector = new ScanDetector();
    let before = { lines: linesRef.current, ...fieldsRef.current };
    const onKey = (e: KeyboardEvent): void => {
      const now = { lines: linesRef.current, ...fieldsRef.current };
      const scan = detector.feed(e.key, performance.now());
      if (detector.pending.length === 1) before = now;
      if (scan === null || !/\d{4,}/.test(scan.code)) return;
      e.preventDefault();
      e.stopPropagation();
      setLines(before.lines);
      setPaid(before.paid);
      setDiscount(before.discount);
      setInvoice(before.invoice);
      linesRef.current = before.lines;
      void addByCode(scan.code);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [blocked, addByCode]);

  const onSearchKey = (e: ReactKeyboardEvent): void => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const q = query.trim();
    if (/^\d{4,}$/.test(q)) void addByCode(q);
    else if (shown[0] !== undefined) add(shown[0]);
  };
  /** Enter inside a line moves to its next box, then back to the search box for the next product. */
  const onLineKey = (e: ReactKeyboardEvent<HTMLTableRowElement>): void => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    const inputs = [...e.currentTarget.querySelectorAll('input')];
    const next = inputs[inputs.indexOf(e.target) + 1];
    if (next === undefined) { setFocusKey(null); focusSearch(); } else { next.focus(); next.select(); }
  };
  const requestClose = (): void => { if (lines.length > 0) setLeaving(true); else onClose(); };
  const patchLine = (key: number, patch: Partial<DraftLine>): void => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const parsed = lines.map((l) => ({ l, qty: within(parseQty(l.qty), MAX_QTY), cost: within(parseMoney(l.cost), MAX_MONEY), price: within(parseMoney(l.price), MAX_MONEY), expiry: inputToIso(l.expiry) }));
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
    if (r.ok && canPrice) {
      for (const p of parsed) {
        if (p.price === null || p.price <= 0 || p.price === p.l.product.priceCentimes) continue;
        const u = await tryCall('products:update', { id: p.l.product.id, patch: { priceCentimes: p.price } });
        if (!u.ok) toast('error', `${displayName(p.l.product, language)}: ${t(u.error.messageKey)}`);
      }
    }
    if (r.ok) { toast('ok', t('purchases.saved', { no: formatInteger(r.data.purchaseNo, fmt) })); onSaved(); }
    else setError(t(r.error.messageKey, r.error.details));
  };

  return (
    <>
    <Modal title={t('purchases.new')} size="xl" onClose={requestClose} footer={<><Button variant="ghost" onClick={requestClose}>{t('app.cancel')}</Button><Button variant="primary" disabled={busy || lines.length === 0} onClick={() => void save()}>{t('app.save')}</Button></>}>
      <div className="stack">
        <div className="row wrap">
          <Field label={t('purchases.supplier')}>
            <Select value={supplierId} onChange={setSupplierId} options={[{ value: '', label: t('purchases.noSupplier') }, ...suppliers.map((s) => ({ value: s.id, label: s.name }))]} />
          </Field>
          {canSupplier && <div style={{ alignSelf: 'flex-end' }}><Button variant="ghost" onClick={() => setCreatingSupplier(true)}>+ {t('suppliers.add')}</Button></div>}
          <Field label={t('purchases.invoice')}><TextInput value={invoice} onChange={setInvoice} /></Field>
        </div>
        <div style={{ position: 'relative' }} ref={searchRef} onKeyDown={onSearchKey}>
          <TextInput autoFocus value={query} onChange={setQuery} placeholder={t('purchases.addProduct')} />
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
        {unknown !== null && (
          <Banner tone="warn" action={canCreate ? <Button size="sm" variant="primary" onClick={() => setCreatingProduct(unknown)}>+ {t('pos.addUnknown')}</Button> : undefined}>
            {t('pos.notFound', { code: unknown })}
          </Banner>
        )}
        {lines.length === 0 && <p className="muted small">{t('purchases.howTo')}</p>}
        {lines.length > 0 && (
          <table className="table">
            <thead><tr><th>{t('pos.product')}</th><th>{t('pos.quantity')}</th><th>{t('purchases.unitCost')}</th>{canPrice && <th>{t('purchases.sellPrice')}</th>}<th>{t('purchases.expiry')}</th>{showBatch && <th>{t('purchases.batch')}</th>}<th className="num">{t('pos.lineTotal')}</th><th /></tr></thead>
            <tbody>
              {parsed.map(({ l, qty, cost, price }) => (
                <tr key={l.key} data-testid="purchase-line" data-line={l.key} onKeyDown={onLineKey}>
                  <td>
                    <strong>{displayName(l.product, language)}</strong>
                    {l.product.unitsPerPack > 1 && (
                      <div>
                        <button type="button" className="link-btn small" onClick={() => patchLine(l.key, { qty: String((parseQty(l.qty) ?? 0) / 1000 + l.product.unitsPerPack) })}>+ {t('purchases.addPack', { count: l.product.unitsPerPack })}</button>
                      </div>
                    )}
                  </td>
                  <td style={{ width: 90 }}><TextInput value={l.qty} onChange={(v) => patchLine(l.key, { qty: v })} inputMode={qtyInputMode(l.product.unit)} /></td>
                  <td style={{ width: 105 }}><TextInput value={l.cost} onChange={(v) => patchLine(l.key, { cost: v })} inputMode="decimal" /></td>
                  {canPrice && (
                    <td style={{ width: 105 }}>
                      <TextInput value={l.price} onChange={(v) => patchLine(l.key, { price: v })} inputMode="decimal" invalid={price !== null && cost !== null && price <= cost} />
                      {price !== null && cost !== null && price <= cost && <span className="field-error xs">{t('products.marginBad')}</span>}
                    </td>
                  )}
                  <td style={{ width: 130 }}><TextInput value={l.expiry} onChange={(v) => patchLine(l.key, { expiry: v })} placeholder={t('app.datePlaceholder')} /></td>
                  {showBatch && <td style={{ width: 100 }}><TextInput value={l.batch} onChange={(v) => patchLine(l.key, { batch: v })} /></td>}
                  <td className="num">{qty !== null && cost !== null && qty > 0 ? formatMoney(lineAmount(cost, qty), fmt) : '—'}</td>
                  <td><button type="button" className="step-btn step-remove" title={t('pos.remove')} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="row wrap" style={{ alignItems: 'flex-end' }}>
          <Field label={t('pos.discount')}><TextInput value={discount} onChange={setDiscount} inputMode="decimal" /></Field>
          <Field label={t('purchases.paidNow')}><TextInput value={paid} onChange={setPaid} inputMode="decimal" /></Field>
          <Button variant="ghost" disabled={total === 0} onClick={() => setPaid(centimesToInput(total))}>{t('partners.payAll')}</Button>
          <label className="row"><input type="checkbox" checked={fromDrawer} onChange={(e) => setFromDrawer(e.target.checked)} />{t('suppliers.fromDrawer')}</label>
          <label className="row small muted"><input type="checkbox" checked={showBatch} onChange={(e) => setShowBatch(e.target.checked)} />{t('purchases.showBatch')}</label>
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
    {leaving && <ConfirmModal title={t('app.leaveTitle')} message={t('app.leaveMessage')} confirmLabel={t('app.leave')} danger onConfirm={onClose} onClose={() => setLeaving(false)} />}
    {creatingProduct !== null && (
      <ProductEditor productId={null} initialBarcode={creatingProduct} noOpening categories={categories} onClose={() => setCreatingProduct(null)} onSaved={(p) => { setCreatingProduct(null); add(p); }} />
    )}
    {creatingSupplier && (
      <SupplierEditModal supplier={null} onClose={() => setCreatingSupplier(false)} onSaved={(x) => { setCreatingSupplier(false); setSuppliers((l) => [...l, x]); setSupplierId(x.id); }} />
    )}
    </>
  );
}
