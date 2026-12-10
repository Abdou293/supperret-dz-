import type { ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScanDetector, type ProductListItem, type SaleDetail, type ShiftView } from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { printSaleReceipt } from '../lib/print.js';
import { displayName, qtyToInput } from '../lib/catalog.js';
import { formatInteger, formatMoney, formatQty } from '../lib/format.js';
import { useAppStore, useFormatContext, usePermission } from '../store/app.store.js';
import { cartNow, cartTotals, toSaleInput, useCart, type CartLine } from '../store/cart.store.js';
import { Badge, Banner, Button, Spinner, TextInput } from '../components/ui.jsx';
import {
  CustomerModal,
  DiscountModal,
  HeldCartsModal,
  OpenShiftPanel,
  PayModal,
  PriceModal,
  QtyModal,
  ReturnModal,
  SaleDoneModal,
  ShiftModal,
} from './PosModals.jsx';

type Dialog =
  | { kind: 'pay' }
  | { kind: 'customer' }
  | { kind: 'discount' }
  | { kind: 'held' }
  | { kind: 'returns' }
  | { kind: 'shift' }
  | { kind: 'qty'; product: ProductListItem; barcode: string | null; unitPrice: number | null; expired: boolean }
  | { kind: 'lineQty'; line: CartLine }
  | { kind: 'linePrice'; line: CartLine }
  | { kind: 'lineDiscount'; line: CartLine }
  | { kind: 'done'; sale: SaleDetail; printError: string | null };

/** The till. Everything here is built for a queue of customers: one hand on the scanner, one on the keypad. */
export function PosScreen(): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const language = useAppStore((s) => s.settings.language);
  const toast = useAppStore((s) => s.toast);
  const canDiscountLine = usePermission('pos.discount_line');
  const canDiscountTotal = usePermission('pos.discount_total');
  const canOverride = usePermission('pos.price_override');
  const canHold = usePermission('pos.hold_cart');
  const canReturnItems = usePermission('pos.return');
  const canVoid = usePermission('pos.void_sale');
  const canReturn = canReturnItems || canVoid;

  const cart = useCart();
  const totals = cartTotals(cart.lines, cart.discount);

  const [shift, setShift] = useState<ShiftView | null | undefined>(undefined);
  const [shiftToken, setShiftToken] = useState(0);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<{ q: string; items: ProductListItem[] }>({ q: '', items: [] });
  const [quick, setQuick] = useState<ProductListItem[]>([]);
  const [message, setMessage] = useState<{ tone: 'warn' | 'danger'; text: string } | null>(null);
  const searchRef = useRef<HTMLDivElement>(null);
  const dialogOpen = dialog !== null;
  const dialogRef = useRef(dialogOpen);
  useEffect(() => {
    dialogRef.current = dialogOpen;
  }, [dialogOpen]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('shifts:current');
      if (!cancelled) setShift(r.ok ? r.data : null);
    })();
    return () => { cancelled = true; };
  }, [shiftToken]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('pos:quickPicks');
      if (!cancelled && r.ok) setQuick(r.data);
    })();
    return () => { cancelled = true; };
  }, []);

  // Typed search (not scans): debounced.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;
    let cancelled = false;
    const id = window.setTimeout(() => {
      void (async () => {
        const r = await tryCall('products:search', { query: q, limit: 8 });
        if (!cancelled && r.ok) setHits({ q, items: r.data.filter((p) => p.active) });
      })();
    }, 120);
    return () => { cancelled = true; window.clearTimeout(id); };
  }, [query]);
  const shownHits = query.trim().length >= 2 && hits.q === query.trim() ? hits.items : [];

  const focusSearch = useCallback((): void => {
    searchRef.current?.querySelector('input')?.focus();
  }, []);

  const addProduct = useCallback(
    (p: ProductListItem, barcode: string | null): void => {
      if (p.unit === 'kg' || p.unit === 'g' || p.unit === 'liter' || p.unit === 'ml') {
        setDialog({ kind: 'qty', product: p, barcode, unitPrice: null, expired: false });
      } else {
        cartNow().addProduct(p, { qty: 1000, barcode, unitPrice: null, expired: false });
      }
      setQuery('');
    },
    [setDialog, setQuery],
  );

  const handleCode = useCallback(
    async (code: string): Promise<void> => {
      setMessage(null);
      const r = await tryCall('pos:lookup', { code });
      if (!r.ok) { setMessage({ tone: 'danger', text: t(r.error.messageKey) }); return; }
      if (r.data.kind === 'none') { setMessage({ tone: 'warn', text: t('pos.notFound', { code }) }); return; }
      if (r.data.expiry?.expired === true) setMessage({ tone: 'warn', text: t('pos.expiredWarn', { date: r.data.expiry.date }) });
      const res = cartNow().addFromLookup(r.data);
      if (res === 'needs_qty') setDialog({ kind: 'qty', product: r.data.product, barcode: r.data.barcode, unitPrice: r.data.unitPriceCentimes, expired: r.data.expiry?.expired ?? false });
      setQuery('');
    },
    [t, setDialog, setQuery, setMessage],
  );

  // Scanner: keys arriving a few ms apart, ended by Enter, are a scan — never typed text.
  useEffect(() => {
    if (shift === null || shift === undefined) return;
    const detector = new ScanDetector();
    const onKey = (e: KeyboardEvent): void => {
      if (dialogRef.current) return;
      const scan = detector.feed(e.key, performance.now());
      if (scan !== null) {
        e.preventDefault();
        setQuery('');
        void handleCode(scan.code);
      }
    };
    const timer = window.setInterval(() => {
      const scan = detector.poll(performance.now());
      if (scan !== null && !dialogRef.current) { setQuery(''); void handleCode(scan.code); }
    }, 60);
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); window.clearInterval(timer); };
  }, [shift, handleCode]);

  const hold = useCallback(async (): Promise<void> => {
    const c = cartNow();
    if (c.lines.length === 0 || !canHold) return;
    const label = `${t('pos.heldLabel')} ${new Date().toLocaleTimeString('fr-DZ', { hour: '2-digit', minute: '2-digit' })}`;
    const r = await tryCall('carts:hold', { label, payload: c.snapshot() });
    if (r.ok) { c.clear(); toast('ok', t('pos.held')); } else toast('error', t(r.error.messageKey));
  }, [canHold, t, toast]);

  const autoPrint = useAppStore((s) => s.settings.autoPrintReceipt);
  const afterSale = async (sale: SaleDetail): Promise<void> => {
    const err = autoPrint ? await printSaleReceipt(t, sale.id, false) : null;
    setDialog({ kind: 'done', sale, printError: err });
  };

  // Function keys.
  useEffect(() => {
    if (shift === null || shift === undefined) return;
    const onKey = (e: KeyboardEvent): void => {
      if (dialogRef.current) return;
      const map: Record<string, () => void> = {
        F2: focusSearch,
        F3: () => setDialog({ kind: 'customer' }),
        F4: () => canDiscountTotal && cartNow().lines.length > 0 && setDialog({ kind: 'discount' }),
        F5: () => void hold(),
        F6: () => canHold && setDialog({ kind: 'held' }),
        F9: () => canReturn && setDialog({ kind: 'returns' }),
        F8: () => cartNow().lines.length > 0 && setDialog({ kind: 'pay' }),
        F10: () => cartNow().lines.length > 0 && setDialog({ kind: 'pay' }),
      };
      const fn = map[e.key];
      if (fn !== undefined) { e.preventDefault(); fn(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shift, canDiscountTotal, canHold, canReturn, hold, focusSearch]);

  if (shift === undefined) return <Spinner />;
  if (shift === null) return <OpenShiftPanel onOpened={() => setShiftToken((n) => n + 1)} />;

  const close = (): void => { setDialog(null); window.setTimeout(focusSearch, 50); };
  const lineName = (l: CartLine): string => displayName({ nameAr: l.nameAr, nameFr: l.nameFr }, language);

  return (
    <div className="pos" data-testid="pos">
      <div className="pos-main stack">
        <div className="row" ref={searchRef}>
          <div className="grow" style={{ position: 'relative' }}>
            <TextInput
              autoFocus
              value={query}
              onChange={setQuery}
              placeholder={t('pos.searchPlaceholder')}
            />
            {shownHits.length > 0 && (
              <div className="pos-hits" role="listbox">
                {shownHits.map((p) => (
                  <button key={p.id} type="button" className="pos-hit" onClick={() => addProduct(p, null)}>
                    <span className="grow">{displayName(p, language)}</span>
                    <span className="muted small">{formatQty(p.stockThousandths, p.unit, fmt)}</span>
                    <strong>{formatMoney(p.priceCentimes, fmt)}</strong>
                  </button>
                ))}
              </div>
            )}
          </div>
          <Button onClick={() => setDialog({ kind: 'customer' })}>
            {cart.customer === null ? t('pos.customerKey') : cart.customer.name}
          </Button>
          <Button onClick={() => setDialog({ kind: 'shift' })}>{t('shift.title')}</Button>
        </div>
        {message !== null && <Banner tone={message.tone}>{message.text}</Banner>}

        <div className="table-wrap pos-cart">
          <table className="table">
            <thead>
              <tr>
                <th>{t('pos.product')}</th>
                <th className="num">{t('pos.quantity')}</th>
                <th className="num">{t('pos.price')}</th>
                <th className="num">{t('pos.lineTotal')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {cart.lines.length === 0 && (
                <tr><td colSpan={5} className="center muted" style={{ padding: 'var(--s-8)' }}>{t('pos.emptyCart')}</td></tr>
              )}
              {cart.lines.map((l, i) => {
                const pl = totals.lines[i];
                return (
                  <tr key={l.key} data-testid="cart-line">
                    <td>
                      {lineName(l)}
                      {l.expired && <Badge tone="danger">{t('pos.expired')}</Badge>}
                      {(l.discountBp > 0 || l.discountCentimes > 0) && <Badge tone="warn">{t('pos.discounted')}</Badge>}
                    </td>
                    <td className="num">
                      <button type="button" className="link-btn" onClick={() => setDialog({ kind: 'lineQty', line: l })}>
                        {formatQty(l.qtyThousandths, l.unit, fmt)}
                      </button>
                    </td>
                    <td className="num">
                      {canOverride && !l.fromLabel ? (
                        <button type="button" className="link-btn" onClick={() => setDialog({ kind: 'linePrice', line: l })}>{formatMoney(l.unitPriceCentimes, fmt)}</button>
                      ) : formatMoney(l.unitPriceCentimes, fmt)}
                    </td>
                    <td className="num"><strong>{formatMoney(pl?.totalCentimes ?? 0, fmt)}</strong></td>
                    <td className="num">
                      <div className="row" style={{ justifyContent: 'flex-end' }}>
                        <Button size="sm" onClick={() => cart.setQty(l.key, l.qtyThousandths + (l.unit === 'piece' || l.unit === 'pack' || l.unit === 'carton' ? 1000 : 100))} title="+">+</Button>
                        <Button size="sm" disabled={l.qtyThousandths <= (l.unit === 'piece' || l.unit === 'pack' || l.unit === 'carton' ? 1000 : 100)} onClick={() => cart.setQty(l.key, l.qtyThousandths - (l.unit === 'piece' || l.unit === 'pack' || l.unit === 'carton' ? 1000 : 100))} title="−">−</Button>
                        {canDiscountLine && <Button size="sm" onClick={() => setDialog({ kind: 'lineDiscount', line: l })} title={t('pos.discount')}>%</Button>}
                        <Button size="sm" variant="danger" onClick={() => cart.remove(l.key)} title={t('pos.remove')}>✕</Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {quick.length > 0 && (
          <div className="pos-quick">
            {quick.map((p) => (
              <button key={p.id} type="button" className="pos-quick-btn" onClick={() => addProduct(p, null)}>
                <span>{displayName(p, language)}</span>
                <strong>{formatMoney(p.priceCentimes, fmt, { showCurrency: false })}</strong>
              </button>
            ))}
          </div>
        )}
        <ScannerSim />
      </div>

      <aside className="pos-side stack">
        <div className="card stack-sm">
          <div className="row-between"><span className="muted">{t('pos.items')}</span><span>{formatInteger(cart.lines.length, fmt)}</span></div>
          <div className="row-between"><span className="muted">{t('pos.subtotal')}</span><span>{formatMoney(totals.subtotalCentimes, fmt)}</span></div>
          {totals.lineDiscountCentimes + totals.docDiscountCentimes > 0 && (
            <div className="row-between"><span className="muted">{t('pos.discount')}</span><span>−{formatMoney(totals.lineDiscountCentimes + totals.docDiscountCentimes, fmt)}</span></div>
          )}
          {totals.taxCentimes > 0 && <div className="row-between"><span className="muted small">{t('pos.taxIncluded')}</span><span className="small">{formatMoney(totals.taxCentimes, fmt)}</span></div>}
          <div className="pos-total" data-testid="cart-total">{formatMoney(totals.totalCentimes, fmt)}</div>
        </div>
        <Button variant="primary" size="lg" block disabled={cart.lines.length === 0} onClick={() => setDialog({ kind: 'pay' })}>
          {t('pos.pay')} <span className="kbd">F8</span>
        </Button>
        <div className="pos-actions">
          <Button disabled={!canDiscountTotal || cart.lines.length === 0} onClick={() => setDialog({ kind: 'discount' })}>{t('pos.discount')} <span className="kbd">F4</span></Button>
          <Button disabled={!canHold || cart.lines.length === 0} onClick={() => void hold()}>{t('pos.hold')} <span className="kbd">F5</span></Button>
          <Button disabled={!canHold} onClick={() => setDialog({ kind: 'held' })}>{t('pos.resumeCart')} <span className="kbd">F6</span></Button>
          <Button disabled={!canReturn} onClick={() => setDialog({ kind: 'returns' })}>{t('pos.returns')} <span className="kbd">F9</span></Button>
          <Button variant="ghost" disabled={cart.lines.length === 0} onClick={() => cart.clear()}>{t('pos.cancelSale')}</Button>
        </div>
        <p className="muted xs">F2 {t('pos.searchKey')} · F3 {t('pos.customerKey')}</p>
      </aside>

      {dialog?.kind === 'pay' && (
        <PayModal
          totalCentimes={totals.totalCentimes}
          customer={cart.customer}
          buildInput={(payments) => ({ ...toSaleInput(cart.lines, cart.discount, cart.customer, cart.requestId), payments })}
          onClose={close}
          onDone={(sale) => { cart.clear(); void afterSale(sale); }}
        />
      )}
      {dialog?.kind === 'done' && <SaleDoneModal sale={dialog.sale} printError={dialog.printError} onClose={close} />}
      {dialog?.kind === 'customer' && <CustomerModal onClose={close} onPick={(c) => { cart.setCustomer(c); close(); }} />}
      {dialog?.kind === 'discount' && <DiscountModal title={t('pos.discountTotal')} onClose={close} onOk={(d) => { cart.setDiscount(d); close(); }} />}
      {dialog?.kind === 'held' && <HeldCartsModal onClose={close} onResume={(payload) => { cart.restore(payload); close(); }} />}
      {dialog?.kind === 'returns' && <ReturnModal onClose={close} onDone={(doc) => { toast('ok', t('pos.returnDone', { no: formatInteger(doc.receiptNo, fmt) })); if (autoPrint) void printSaleReceipt(t, doc.id, false); close(); }} />}
      {dialog?.kind === 'shift' && (
        <ShiftModal shiftId={shift.id} onClose={close} onClosed={() => { setDialog(null); setShiftToken((n) => n + 1); }} />
      )}
      {dialog?.kind === 'qty' && (
        <QtyModal
          name={displayName(dialog.product, language)}
          unit={dialog.product.unit}
          initial=""
          onClose={close}
          onOk={(qty) => { cart.addProduct(dialog.product, { qty, barcode: dialog.barcode, unitPrice: dialog.unitPrice, expired: dialog.expired }); close(); }}
        />
      )}
      {dialog?.kind === 'lineQty' && (
        <QtyModal name={lineName(dialog.line)} unit={dialog.line.unit} initial={qtyToInput(dialog.line.qtyThousandths)} onClose={close} onOk={(q) => { cart.setQty(dialog.line.key, q); close(); }} />
      )}
      {dialog?.kind === 'linePrice' && <PriceModal line={dialog.line} onClose={close} onOk={(p) => { cart.setPrice(dialog.line.key, p); close(); }} />}
      {dialog?.kind === 'lineDiscount' && <DiscountModal title={t('pos.discountLine')} onClose={close} onOk={(d) => { cart.setLineDiscount(dialog.line.key, d); close(); }} />}
    </div>
  );
}

/**
 * Developer / demo tool: types a barcode into the page exactly like a USB
 * scanner would (a key every few milliseconds, then Enter), so the real
 * scan-detection path runs without hardware. Hidden unless enabled.
 */
function ScannerSim(): ReactNode {
  const { t } = useTranslation();
  const enabled = import.meta.env.DEV || window.localStorage.getItem('scannerSim') === '1';
  const [code, setCode] = useState('');
  const [gap, setGap] = useState('6');
  if (!enabled) return null;

  const fire = (): void => {
    const keys = [...code.trim(), 'Enter'];
    const delay = Math.max(1, Number(gap) || 6);
    keys.forEach((k, i) => {
      window.setTimeout(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
      }, i * delay);
    });
  };
  return (
    <details className="card" data-testid="scanner-sim">
      <summary>{t('pos.scannerSim')}</summary>
      <div className="row" style={{ marginBlockStart: 'var(--s-3)' }}>
        <TextInput value={code} onChange={setCode} placeholder="6130000000012" />
        <TextInput value={gap} onChange={setGap} inputMode="numeric" maxLength={3} />
        <Button onClick={fire}>{t('pos.simulate')}</Button>
      </div>
    </details>
  );
}
