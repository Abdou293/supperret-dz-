import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  parseMoney,
  parseQty,
  percentToBp,
  roundCash,
  uuidv7,
  type CustomerSummary,
  type HeldCartSummary,
  type PaymentInput,
  type SaleDetail,
  type ShiftSummary,
} from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { centimesToInput } from '../lib/catalog.js';
import { formatDateTime, formatInteger, formatMoney, formatQty } from '../lib/format.js';
import { useAppStore, useFormatContext, usePermission } from '../store/app.store.js';
import { Badge, Banner, Button, Chips, Field, Modal, Select, TextInput } from '../components/ui.jsx';
import type { CartLine } from '../store/cart.store.js';
import { printSaleReceipt } from '../lib/print.js';
import { ReceiptPreviewModal } from './PrintModals.jsx';

/** Money typed by the cashier -> centimes, or null when it makes no sense. */
function money(text: string): number | null {
  const v = parseMoney(text);
  return v === null || v < 0 ? null : v;
}

// ── Payment ────────────────────────────────────────────────────────────────

type PayMode = 'cash' | 'card' | 'credit' | 'split';

export function PayModal({
  totalCentimes,
  customer,
  buildInput,
  onCustomer,
  onClose,
  onDone,
}: {
  totalCentimes: number;
  customer: CustomerSummary | null;
  buildInput: (payments: PaymentInput[]) => Parameters<typeof tryCall<'sales:finalize'>>[1];
  /** Credit was chosen without a customer: pick one here instead of starting again. */
  onCustomer: (c: CustomerSummary | null) => void;
  onClose: () => void;
  onDone: (sale: SaleDetail) => void;
}): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const step = useAppStore((s) => s.settings.cashRoundingCentimes);
  const canCredit = usePermission('pos.credit_sale');
  const [mode, setMode] = useState<PayMode>('cash');
  const [received, setReceived] = useState('');
  const [cash, setCash] = useState('');
  const [card, setCard] = useState('');
  const [credit, setCredit] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);

  const cashOnlyDue = roundCash(totalCentimes, step).rounded;
  const due = mode === 'cash' ? cashOnlyDue : totalCentimes;

  const plan = ((): { payments: PaymentInput[]; change: number; ok: boolean } => {
    if (mode === 'cash') {
      const got = received.trim() === '' ? cashOnlyDue : money(received);
      if (got === null || got < cashOnlyDue) return { payments: [], change: 0, ok: false };
      return { payments: [{ method: 'cash', amountCentimes: cashOnlyDue, receivedCentimes: got }], change: got - cashOnlyDue, ok: true };
    }
    if (mode === 'card') return { payments: [{ method: 'card', amountCentimes: totalCentimes }], change: 0, ok: true };
    if (mode === 'credit') return { payments: [{ method: 'credit', amountCentimes: totalCentimes }], change: 0, ok: customer !== null };
    const c = money(cash) ?? 0;
    const k = money(card) ?? 0;
    const r = money(credit) ?? 0;
    const got = received.trim() === '' ? c : (money(received) ?? 0);
    const payments: PaymentInput[] = [];
    if (c > 0) payments.push({ method: 'cash', amountCentimes: c, receivedCentimes: Math.max(got, c) });
    if (k > 0) payments.push({ method: 'card', amountCentimes: k });
    if (r > 0) payments.push({ method: 'credit', amountCentimes: r });
    const sum = c + k + r;
    return { payments, change: c > 0 ? Math.max(got, c) - c : 0, ok: sum === totalCentimes && (r === 0 || customer !== null) };
  })();
  const remaining = mode === 'split' ? totalCentimes - (money(cash) ?? 0) - (money(card) ?? 0) - (money(credit) ?? 0) : 0;

  const confirm = async (): Promise<void> => {
    if (!plan.ok || busy) return;
    setBusy(true);
    setError(null);
    const r = await tryCall('sales:finalize', buildInput(plan.payments));
    setBusy(false);
    if (r.ok) onDone(r.data);
    else setError(t(r.error.messageKey, r.error.details));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Enter' && !picking && !e.repeat) {
        e.preventDefault();
        void confirm();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // The notes a customer is likely to hand over: the next round amounts above what is due.
  const notes = [...new Set([200_00, 500_00, 1000_00, 2000_00].map((n) => Math.ceil(cashOnlyDue / n) * n))].filter((n) => n > cashOnlyDue).sort((a, b) => a - b).slice(0, 4);
  const got = money(received);
  const short = mode === 'cash' && received.trim() !== '' && got !== null && got < cashOnlyDue ? cashOnlyDue - got : 0;
  const creditOver = customer !== null && customer.balanceCentimes + (mode === 'credit' ? totalCentimes : (money(credit) ?? 0)) > customer.creditLimitCentimes;

  return (
    <>
    <Modal
      title={t('pos.payTitle')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('app.cancel')}</Button>
          <Button variant="primary" size="lg" disabled={!plan.ok || busy} onClick={() => void confirm()}>
            {t('pos.confirmPay')}
          </Button>
        </>
      }
    >
      <div className="stack">
        <div className="pos-total-big" data-testid="pay-due">
          {formatMoney(due, fmt)}
        </div>
        {mode === 'cash' && cashOnlyDue !== totalCentimes && (
          <p className="muted small">{t('pos.rounded', { amount: formatMoney(totalCentimes, fmt) })}</p>
        )}
        <div className="row wrap">
          {(['cash', 'card', ...(canCredit ? ['credit'] : []), 'split'] as PayMode[]).map((m) => (
            <Button key={m} variant={mode === m ? 'primary' : 'default'} onClick={() => setMode(m)}>
              {t(`pos.mode.${m}`)}
            </Button>
          ))}
        </div>
        {mode === 'cash' && (
          <Field label={t('pos.received')}>
            <TextInput autoFocus value={received} onChange={setReceived} inputMode="decimal" placeholder={centimesToInput(cashOnlyDue)} />
            <div className="cash-notes">
              <button type="button" className="chip" aria-pressed={received.trim() === ''} onClick={() => setReceived('')}>{t('pos.exact')}</button>
              {notes.map((n) => (
                <button key={n} type="button" className="chip" aria-pressed={got === n} onClick={() => setReceived(centimesToInput(n))}>{formatMoney(n, fmt, { showCurrency: false })}</button>
              ))}
            </div>
            {short > 0 && <span className="field-error">{t('pos.short', { amount: formatMoney(short, fmt) })}</span>}
          </Field>
        )}
        {mode === 'split' && (
          <div className="stack-sm">
            <Field label={t('pos.mode.cash')}>
              <TextInput autoFocus value={cash} onChange={setCash} inputMode="decimal" />
            </Field>
            <Field label={t('pos.mode.card')}>
              <TextInput value={card} onChange={setCard} inputMode="decimal" />
            </Field>
            {canCredit && (
              <Field label={t('pos.mode.credit')}>
                <TextInput value={credit} onChange={setCredit} inputMode="decimal" />
              </Field>
            )}
            <p className={remaining === 0 ? 'muted' : 'field-error'}>{t('pos.remaining', { amount: formatMoney(remaining, fmt) })}</p>
          </div>
        )}
        {(mode === 'credit' || (mode === 'split' && (money(credit) ?? 0) > 0)) &&
          (customer === null ? (
            <Banner tone="warn" action={<Button size="sm" variant="primary" onClick={() => setPicking(true)}>{t('pos.pickCustomer')}</Button>}>{t('pos.creditNeedsCustomer')}</Banner>
          ) : (
            <Banner tone={creditOver ? 'warn' : 'info'} action={<Button size="sm" onClick={() => setPicking(true)}>{t('app.edit')}</Button>}>
              {t('pos.creditFor', { name: customer.name })}
              <div className="small">{t('pos.creditState', { owes: formatMoney(customer.balanceCentimes, fmt), limit: formatMoney(customer.creditLimitCentimes, fmt) })}</div>
            </Banner>
          ))}
        {plan.change > 0 && (
          <div className="pos-change" data-testid="pay-change">
            {t('pos.change')}: <strong>{formatMoney(plan.change, fmt)}</strong>
          </div>
        )}
        {error !== null && <Banner tone="danger">{error}</Banner>}
      </div>
    </Modal>
    {picking && <CustomerModal onClose={() => setPicking(false)} onPick={(c) => { onCustomer(c); setPicking(false); }} />}
    </>
  );
}

export function SaleDoneModal({ sale, onClose, printError }: { sale: SaleDetail; onClose: () => void; printError: string | null }): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const [preview, setPreview] = useState(false);
  const toast = useAppStore((s) => s.toast);
  const [err, setErr] = useState<string | null>(printError);
  const print = async (): Promise<void> => {
    const e = await printSaleReceipt(t, sale.id, false);
    if (e === null) { toast('ok', t('print.sent')); setErr(null); } else setErr(e);
  };
  // Enter moves on to the next customer. (A scan does too: see PosScreen.)
  useEffect(() => {
    if (preview) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Enter' || e.repeat || e.defaultPrevented) return;
      if (e.target instanceof HTMLButtonElement) return; // Enter on a focused button presses that button
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [preview, onClose]);
  return (
    <>
    <Modal title={t('pos.saleDone')} onClose={onClose} footer={<><Button onClick={() => setPreview(true)}>{t('print.preview')}</Button><Button onClick={() => void print()}>{t('print.print')}</Button><Button variant="primary" size="lg" onClick={onClose}>{t('pos.newSale')}</Button></>}>
      <div className="stack center" data-testid="sale-done">
        <Badge tone="ok">{t('pos.receiptNo', { no: formatInteger(sale.receiptNo, fmt) })}</Badge>
        <div className="pos-total-big">{formatMoney(sale.totalCentimes, fmt)}</div>
        {sale.changeCentimes > 0 && (
          <div className="pos-change">
            {t('pos.change')}: <strong>{formatMoney(sale.changeCentimes, fmt)}</strong>
          </div>
        )}
        {sale.creditCentimes > 0 && <p>{t('pos.onAccount', { amount: formatMoney(sale.creditCentimes, fmt) })}</p>}
        {err !== null && <Banner tone="warn">{err}</Banner>}
      </div>
    </Modal>
    {preview && <ReceiptPreviewModal saleId={sale.id} onClose={() => setPreview(false)} />}
    </>
  );
}

// ── Small prompts ──────────────────────────────────────────────────────────

/** Quantity for a loose-weight product (or editing a line). */
export function QtyModal({ name, unit, initial, onClose, onOk }: { name: string; unit: string; initial: string; onClose: () => void; onOk: (qty: number) => void }): ReactNode {
  const { t } = useTranslation();
  const [text, setText] = useState(initial);
  const q = parseQty(text);
  // 100 000 units on one line is a barcode typed in the wrong box, not a sale.
  const ok = q !== null && q > 0 && q <= 100_000_000;
  return (
    <Modal title={name} onClose={onClose} footer={<><Button onClick={onClose}>{t('app.cancel')}</Button><Button variant="primary" disabled={!ok} onClick={() => ok && onOk(q)}>{t('app.confirm')}</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); if (ok) onOk(q); }}>
        <Field label={`${t('pos.quantity')} (${t(`units.${unit}`)})`}>
          <TextInput autoFocus value={text} onChange={setText} inputMode="decimal" />
        </Field>
      </form>
    </Modal>
  );
}

/** 0–100 as basis points; anything else (a lone ".", letters) is `null`, never an exception. */
function typedPercent(text: string): number | null {
  const n = Number(text.replace(',', '.'));
  return text.trim() === '' || !Number.isFinite(n) || n < 0 || n > 100 ? null : percentToBp(n);
}

/** A discount: percent or amount. Used for a line or the whole sale. */
export function DiscountModal({ title, onClose, onOk }: { title: string; onClose: () => void; onOk: (d: { bp: number; centimes: number }) => void }): ReactNode {
  const { t } = useTranslation();
  const [kind, setKind] = useState<'percent' | 'amount'>('percent');
  const [text, setText] = useState('');
  const value = kind === 'percent' ? typedPercent(text) : money(text);
  const ok = value !== null && Number.isFinite(value) && value >= 0;
  const submit = (): void => {
    if (!ok) return;
    onOk(kind === 'percent' ? { bp: value, centimes: 0 } : { bp: 0, centimes: value });
  };
  return (
    <Modal title={title} onClose={onClose} footer={<><Button onClick={() => onOk({ bp: 0, centimes: 0 })}>{t('pos.removeDiscount')}</Button><Button variant="primary" disabled={!ok} onClick={submit}>{t('app.confirm')}</Button></>}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Chips value={kind} onChange={setKind} options={[{ value: 'percent', label: t('pos.percent') }, { value: 'amount', label: t('pos.amount') }]} />
        <Field label={kind === 'percent' ? '%' : t('pos.amount')}>
          <TextInput autoFocus value={text} onChange={setText} inputMode="decimal" />
        </Field>
      </form>
    </Modal>
  );
}

export function PriceModal({ line, onClose, onOk }: { line: CartLine; onClose: () => void; onOk: (price: number) => void }): ReactNode {
  const { t } = useTranslation();
  const [text, setText] = useState(centimesToInput(line.unitPriceCentimes));
  const typed = money(text);
  const v = typed !== null && typed <= 1_000_000_000 ? typed : null;
  return (
    <Modal title={t('pos.changePrice')} onClose={onClose} footer={<><Button onClick={onClose}>{t('app.cancel')}</Button><Button variant="primary" disabled={v === null} onClick={() => v !== null && onOk(v)}>{t('app.confirm')}</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); if (v !== null) onOk(v); }}>
        <Field label={t('pos.price')}><TextInput autoFocus value={text} onChange={setText} inputMode="decimal" /></Field>
      </form>
    </Modal>
  );
}

// ── Customer picker ────────────────────────────────────────────────────────

export function CustomerModal({ onClose, onPick }: { onClose: () => void; onPick: (c: CustomerSummary | null) => void }): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const canCreate = usePermission('customer.manage');
  const [q, setQ] = useState('');
  const [list, setList] = useState<CustomerSummary[]>([]);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('customers:search', { query: q });
      if (!cancelled && r.ok) setList(r.data);
    })();
    return () => { cancelled = true; };
  }, [q]);

  const create = async (): Promise<void> => {
    const r = await tryCall('customers:create', { name, phone: phone.trim() === '' ? null : phone });
    if (r.ok) onPick(r.data);
    else setError(t(r.error.messageKey));
  };

  return (
    <Modal title={t('pos.customer')} onClose={onClose} footer={<Button onClick={() => onPick(null)}>{t('pos.noCustomer')}</Button>}>
      <div className="stack">
        <form onSubmit={(e) => { e.preventDefault(); const first = list[0]; if (q.trim() !== '' && first !== undefined) onPick(first); }}>
          <TextInput autoFocus value={q} onChange={setQ} placeholder={t('pos.searchCustomer')} />
        </form>
        <div className="stack-sm" style={{ maxHeight: 220, overflow: 'auto' }}>
          {list.map((c) => (
            <button key={c.id} type="button" className="btn btn-block" onClick={() => onPick(c)}>
              <span className="grow">{c.name}</span>
              <span className="muted small">{c.phone ?? ''}</span>
              {c.balanceCentimes > 0 && <Badge tone="warn">{formatMoney(c.balanceCentimes, fmt)}</Badge>}
            </button>
          ))}
          {list.length === 0 && <p className="muted">{t('pos.noCustomerFound')}</p>}
        </div>
        {canCreate && (
          <div className="stack-sm">
            <strong>{t('pos.newCustomer')}</strong>
            <div className="row">
              <TextInput value={name} onChange={setName} placeholder={t('pos.name')} />
              <TextInput value={phone} onChange={setPhone} placeholder={t('pos.phone')} inputMode="tel" />
              <Button disabled={name.trim() === ''} onClick={() => void create()}>{t('app.add')}</Button>
            </div>
            {error !== null && <p className="field-error">{error}</p>}
          </div>
        )}
      </div>
    </Modal>
  );
}

// ── Held carts ─────────────────────────────────────────────────────────────

export function HeldCartsModal({ onClose, onResume, cartBusy }: { /** The till still has items: resuming now would lose them. */ cartBusy: boolean; onClose: () => void; onResume: (payload: string) => void }): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const [list, setList] = useState<HeldCartSummary[] | null>(null);
  const [token, setToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('carts:list');
      if (!cancelled && r.ok) setList(r.data);
    })();
    return () => { cancelled = true; };
  }, [token]);

  const resume = async (id: string): Promise<void> => {
    const r = await tryCall('carts:resume', { id });
    if (r.ok) onResume(r.data.payload);
  };
  const discard = async (id: string): Promise<void> => {
    await tryCall('carts:discard', { id });
    setToken((n) => n + 1);
  };

  return (
    <Modal title={t('pos.heldTitle')} onClose={onClose}>
      <div className="stack-sm">
        {cartBusy && (list?.length ?? 0) > 0 && <Banner tone="warn">{t('pos.heldBusy')}</Banner>}
        {list?.length === 0 && <p className="muted">{t('pos.noHeld')}</p>}
        {list?.map((c) => (
          <div key={c.id} className="row">
            <div className="grow">
              <strong>{c.label}</strong>
              <div className="small muted">{t('pos.itemsCount', { count: c.itemCount })} · {formatDateTime(c.createdAt, fmt)}</div>
            </div>
            <Button variant="primary" size="sm" disabled={cartBusy} onClick={() => void resume(c.id)}>{t('pos.resume')}</Button>
            <Button size="sm" onClick={() => void discard(c.id)}>{t('pos.discard')}</Button>
          </div>
        ))}
      </div>
    </Modal>
  );
}

// ── Shift ──────────────────────────────────────────────────────────────────

export function OpenShiftPanel({ onOpened }: { onOpened: () => void }): ReactNode {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async (): Promise<void> => {
    const v = text.trim() === '' ? 0 : money(text);
    if (v === null) { setError(t('shift.error.bad_amount')); return; }
    const r = await tryCall('shifts:open', { openingCashCentimes: v });
    if (r.ok) onOpened();
    else setError(t(r.error.messageKey));
  };
  return (
    <div className="card stack" style={{ maxWidth: 420, margin: '40px auto' }}>
      <h2>{t('shift.openTitle')}</h2>
      <p className="muted">{t('shift.openHint')}</p>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label={t('shift.openingCash')}>
          <TextInput autoFocus value={text} onChange={setText} inputMode="decimal" placeholder="0" />
        </Field>
        {error !== null && <p className="field-error">{error}</p>}
        <Button variant="primary" size="lg" type="submit" block>{t('shift.open')}</Button>
      </form>
    </div>
  );
}

function SummaryLines({ s }: { s: ShiftSummary }): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const rows: [string, number][] = [
    ['openingCash', s.shift.openingCashCentimes],
    ['cashSales', s.cashSalesCentimes],
    ['cardSales', s.cardSalesCentimes],
    ['creditSales', s.creditSalesCentimes],
    ['refunds', -s.refundsCentimes],
    ['cashIn', s.cashInCentimes],
    ['cashOut', -s.cashOutCentimes],
  ];
  return (
    <table className="table">
      <tbody>
        <tr><td>{t('shift.salesCount')}</td><td className="num">{formatInteger(s.saleCount, fmt)}</td></tr>
        <tr><td>{t('shift.salesTotal')}</td><td className="num">{formatMoney(s.salesTotalCentimes, fmt)}</td></tr>
        {rows.map(([k, v]) => (
          <tr key={k}><td>{t(`shift.${k}`)}</td><td className="num">{formatMoney(v, fmt)}</td></tr>
        ))}
        <tr><td><strong>{t('shift.expected')}</strong></td><td className="num"><strong data-testid="expected-cash">{formatMoney(s.expectedCashCentimes, fmt)}</strong></td></tr>
      </tbody>
    </table>
  );
}

export function ShiftModal({ shiftId, onClose, onClosed }: { shiftId: string; onClose: () => void; onClosed: () => void }): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const canIn = usePermission('shift.cash_in');
  const canOut = usePermission('shift.cash_out');
  const canClose = usePermission('shift.close');
  const [summary, setSummary] = useState<ShiftSummary | null>(null);
  const [token, setToken] = useState(0);
  const [counted, setCounted] = useState('');
  const [mv, setMv] = useState<'in' | 'out' | null>(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ShiftSummary | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('shifts:summary', { shiftId });
      if (!cancelled && r.ok) setSummary(r.data);
    })();
    return () => { cancelled = true; };
  }, [shiftId, token]);

  const addMovement = async (): Promise<void> => {
    const v = money(amount);
    if (mv === null || v === null || v === 0) { setError(t('shift.error.bad_amount')); return; }
    const r = await tryCall('shifts:cash', { direction: mv, amountCentimes: v, reason });
    if (r.ok) { setMv(null); setAmount(''); setReason(''); setError(null); setToken((n) => n + 1); }
    else setError(t(r.error.messageKey));
  };
  const close = async (): Promise<void> => {
    const v = money(counted);
    if (v === null) { setError(t('shift.error.bad_amount')); return; }
    const r = await tryCall('shifts:close', { shiftId, countedCashCentimes: v });
    if (r.ok) setResult(r.data);
    else setError(t(r.error.messageKey));
  };

  if (result !== null) {
    const diff = result.shift.differenceCentimes ?? 0;
    return (
      <Modal title={t('shift.closedTitle')} onClose={onClosed} footer={<Button variant="primary" onClick={onClosed}>{t('app.confirm')}</Button>}>
        <SummaryLines s={result} />
        <p data-testid="shift-diff"><Badge tone={diff === 0 ? 'ok' : 'danger'}>{t('shift.difference')}: {formatMoney(diff, fmt)}</Badge></p>
      </Modal>
    );
  }

  return (
    <Modal title={t('shift.title')} onClose={onClose}>
      {summary === null ? null : (
        <div className="stack">
          <SummaryLines s={summary} />
          <div className="row wrap">
            {canIn && <Button onClick={() => setMv('in')}>{t('shift.addCash')}</Button>}
            {canOut && <Button onClick={() => setMv('out')}>{t('shift.takeCash')}</Button>}
          </div>
          {mv !== null && (
            <div className="stack-sm">
              <Field label={t('pos.amount')}><TextInput autoFocus value={amount} onChange={setAmount} inputMode="decimal" /></Field>
              <Field label={t('shift.reason')}><TextInput value={reason} onChange={setReason} /></Field>
              <Button variant="primary" onClick={() => void addMovement()}>{t('app.save')}</Button>
            </div>
          )}
          {canClose && (
            <div className="stack-sm">
              <Field label={t('shift.countedCash')} hint={t('shift.countedHint')}>
                <TextInput value={counted} onChange={setCounted} inputMode="decimal" />
              </Field>
              <Button variant="primary" onClick={() => void close()}>{t('shift.close')}</Button>
            </div>
          )}
          {error !== null && <Banner tone="danger">{error}</Banner>}
        </div>
      )}
    </Modal>
  );
}

// ── Returns and voids ──────────────────────────────────────────────────────

export function ReturnModal({ onClose, onDone }: { onClose: () => void; onDone: (doc: SaleDetail) => void }): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const canReturn = usePermission('pos.return');
  const canVoid = usePermission('pos.void_sale');
  const [no, setNo] = useState('');
  const [sale, setSale] = useState<SaleDetail | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [method, setMethod] = useState<'cash' | 'card'>('cash');
  const [error, setError] = useState<string | null>(null);

  const find = async (): Promise<void> => {
    setError(null);
    const n = Number(no);
    if (!Number.isInteger(n) || n <= 0) { setError(t('pos.error.bad_receipt')); return; }
    const list = await tryCall('sales:list', { receiptNo: n, limit: 1 });
    const first = list.ok ? list.data[0] : undefined;
    if (first === undefined) { setError(t('pos.error.receipt_not_found')); return; }
    const full = await tryCall('sales:get', { id: first.id });
    if (full.ok) { setSale(full.data); setQty({}); }
  };

  const doReturn = async (): Promise<void> => {
    if (sale === null) return;
    const lines = sale.lines
      .map((l) => ({ saleLineId: l.id, qtyThousandths: parseQty(qty[l.id] ?? '') ?? 0 }))
      .filter((l) => l.qtyThousandths > 0);
    const r = await tryCall('sales:return', { clientRequestId: uuidv7(), saleId: sale.id, lines, reason, refundMethod: method });
    if (r.ok) onDone(r.data);
    else setError(t(r.error.messageKey, r.error.details));
  };
  const doVoid = async (): Promise<void> => {
    if (sale === null) return;
    const r = await tryCall('sales:void', { clientRequestId: uuidv7(), saleId: sale.id, reason });
    if (r.ok) onDone(r.data);
    else setError(t(r.error.messageKey, r.error.details));
  };

  const isSale = sale?.docType === 'sale';
  return (
    <Modal title={t('pos.returnsTitle')} size="lg" onClose={onClose}>
      <div className="stack">
        <form className="row" onSubmit={(e) => { e.preventDefault(); void find(); }}>
          <TextInput autoFocus value={no} onChange={setNo} inputMode="numeric" placeholder={t('pos.receiptNumber')} />
          <Button type="submit">{t('pos.find')}</Button>
        </form>
        {sale !== null && (
          <>
            <div className="row wrap">
              <Badge>{t('pos.receiptNo', { no: formatInteger(sale.receiptNo, fmt) })}</Badge>
              <span className="muted small">{formatDateTime(sale.occurredAt, fmt)}</span>
              <strong>{formatMoney(sale.totalCentimes, fmt)}</strong>
              {sale.voidedByReceiptNo !== null && <Badge tone="danger">{t('pos.voided')}</Badge>}
              {!isSale && <Badge tone="warn">{t(`pos.doc.${sale.docType}`)}</Badge>}
            </div>
            {isSale && sale.voidedByReceiptNo === null && (
              <>
                <table className="table">
                  <thead><tr><th>{t('pos.product')}</th><th className="num">{t('pos.quantity')}</th><th className="num">{t('pos.returnedAlready')}</th><th className="num">{t('pos.returnQty')}</th></tr></thead>
                  <tbody>
                    {sale.lines.map((l) => (
                      <tr key={l.id}>
                        <td>{l.productName}</td>
                        <td className="num">{formatQty(l.qtyThousandths, l.unit as never, fmt)}</td>
                        <td className="num">{formatQty(l.returnedQtyThousandths, l.unit as never, fmt)}</td>
                        <td className="num" style={{ width: 120 }}>
                          <TextInput value={qty[l.id] ?? ''} onChange={(v) => setQty((q) => ({ ...q, [l.id]: v }))} inputMode="decimal" />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="row wrap">
                  <Field label={t('pos.reason')}><TextInput value={reason} onChange={setReason} /></Field>
                  <Field label={t('pos.refundMethod')}>
                    <Select value={method} onChange={setMethod} options={[{ value: 'cash', label: t('pos.mode.cash') }, { value: 'card', label: t('pos.mode.card') }]} />
                  </Field>
                </div>
                <div className="row">
                  {canReturn && <Button variant="primary" disabled={reason.trim() === ''} onClick={() => void doReturn()}>{t('pos.doReturn')}</Button>}
                  {canVoid && <Button variant="danger" disabled={reason.trim() === ''} onClick={() => void doVoid()}>{t('pos.doVoid')}</Button>}
                </div>
              </>
            )}
          </>
        )}
        {error !== null && <Banner tone="danger">{error}</Banner>}
      </div>
    </Modal>
  );
}
