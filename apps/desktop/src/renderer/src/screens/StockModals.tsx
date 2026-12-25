import type { ReactNode } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ADJUSTMENT_REASONS,
  WASTE_REASONS,
  parseMoney,
  parseQty,
  type AdjustmentReason,
  type ProductListItem,
  type StockCard,
  type WasteReason,
} from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { displayName, inputToIso, qtyInputMode, splitReason } from '../lib/catalog.js';
import { formatDate, formatDateTime, formatMoney, formatQty } from '../lib/format.js';
import { useAppStore, useFormatContext, usePermission } from '../store/app.store.js';
import { Badge, Banner, Button, Field, Modal, Select, Spinner, TextInput } from './../components/ui.jsx';

export type StockOp = 'receive' | 'adjust' | 'waste';

/** The product a stock operation is about: only what the dialogs need. */
export type StockTarget = Pick<ProductListItem, 'id' | 'nameAr' | 'nameFr' | 'unit' | 'stockThousandths' | 'costCentimes'>;

/**
 * Receive, adjust or write off stock for one product.
 *
 * The three share a dialog because a shopkeeper thinks of them as one thing —
 * "the quantity on the shelf changed" — but the REASON is never optional:
 * stock that changes without a reason is stock that quietly disappears.
 */
export function StockOpModal({
  op,
  product,
  onClose,
  onDone,
}: {
  op: StockOp;
  product: StockTarget;
  onClose: () => void;
  onDone: () => void;
}): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const language = useAppStore((s) => s.settings.language);
  const toast = useAppStore((s) => s.toast);
  const canViewCost = usePermission('product.view_cost');

  const [qty, setQty] = useState('');
  const [mode, setMode] = useState<'new' | 'delta'>('new');
  const [cost, setCost] = useState('');
  const [batch, setBatch] = useState('');
  const [expiry, setExpiry] = useState('');
  const [adjReason, setAdjReason] = useState<AdjustmentReason>('count_correction');
  const [wasteReason, setWasteReason] = useState<WasteReason>('expired');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const title = op === 'receive' ? t('stock.receiveTitle') : op === 'adjust' ? t('stock.adjustTitle') : t('stock.wasteTitle');
  const mustNote = (op === 'adjust' && adjReason === 'other') || (op === 'waste' && wasteReason === 'other');

  const submit = async (): Promise<void> => {
    setError(null);
    const q = parseQty(qty);
    if (q === null || (op !== 'adjust' && q <= 0)) {
      setError(t('stock.error.bad_qty'));
      return;
    }
    if (mustNote && note.trim() === '') {
      setError(t('stock.error.note_required'));
      return;
    }
    setBusy(true);
    try {
      let result;
      if (op === 'receive') {
        const iso = inputToIso(expiry);
        if (iso === undefined) {
          setError(t('stock.error.bad_date'));
          return;
        }
        const unitCost = cost.trim() === '' ? undefined : parseMoney(cost);
        if (unitCost === null) {
          setError(t('products.error.bad_money'));
          return;
        }
        result = await tryCall('stock:receive', {
          productId: product.id,
          qtyThousandths: q,
          ...(unitCost !== undefined ? { unitCostCentimes: unitCost } : {}),
          batchCode: batch.trim() === '' ? null : batch.trim(),
          expiryDate: iso,
          reason: note.trim() === '' ? null : note.trim(),
        });
      } else if (op === 'adjust') {
        result = await tryCall('stock:adjust', {
          productId: product.id,
          ...(mode === 'new' ? { newQtyThousandths: q } : { deltaThousandths: q }),
          reason: adjReason,
          note: note.trim() === '' ? null : note.trim(),
        });
      } else {
        result = await tryCall('stock:waste', {
          productId: product.id,
          qtyThousandths: q,
          reason: wasteReason,
          note: note.trim() === '' ? null : note.trim(),
        });
      }
      if (result.ok) {
        toast('ok', t('stock.newBalance', { qty: formatQty(result.data.balanceThousandths, product.unit, fmt) }));
        onDone();
      } else {
        setError(t(result.error.messageKey));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('app.cancel')}
          </Button>
          <Button variant={op === 'waste' ? 'danger' : 'primary'} onClick={() => void submit()} disabled={busy}>
            {busy ? t('app.saving') : t('app.confirm')}
          </Button>
        </>
      }
    >
      <div className="stack">
        <div>
          <strong>{displayName(product, language)}</strong>
          <div className="small muted">
            {t('stock.current')}: <span className="tabular">{formatQty(product.stockThousandths, product.unit, fmt)}</span> {t(`units.${product.unit}`)}
          </div>
        </div>
        {error !== null && <Banner tone="danger">{error}</Banner>}

        {op === 'adjust' && (
          <div className="row" role="group">
            <Button size="sm" variant={mode === 'new' ? 'primary' : 'default'} onClick={() => setMode('new')}>
              {t('stock.adjustModeNew')}
            </Button>
            <Button size="sm" variant={mode === 'delta' ? 'primary' : 'default'} onClick={() => setMode('delta')}>
              {t('stock.adjustModeDelta')}
            </Button>
          </div>
        )}

        <Field label={op === 'adjust' ? (mode === 'new' ? t('stock.newQty') : t('stock.delta')) : t('stock.qty')} required id="op-qty">
          <TextInput id="op-qty" value={qty} onChange={setQty} autoFocus inputMode={qtyInputMode(product.unit)} />
        </Field>

        {op === 'receive' && (
          <div className="form-grid">
            {canViewCost && (
              <Field label={t('stock.unitCost')} id="op-cost">
                <TextInput id="op-cost" value={cost} onChange={setCost} inputMode="decimal" placeholder={product.costCentimes !== null ? formatMoney(product.costCentimes, fmt, { showCurrency: false }) : undefined} />
              </Field>
            )}
            <Field label={t('stock.batchCode')} id="op-batch">
              <TextInput id="op-batch" value={batch} onChange={setBatch} maxLength={40} />
            </Field>
            <Field label={t('stock.expiryDate')} hint="31/12/2026" id="op-expiry">
              <TextInput id="op-expiry" value={expiry} onChange={setExpiry} />
            </Field>
          </div>
        )}

        {op === 'adjust' && (
          <Field label={t('stock.reason')} id="op-reason">
            <Select<AdjustmentReason>
              id="op-reason"
              value={adjReason}
              onChange={setAdjReason}
              options={ADJUSTMENT_REASONS.map((r) => ({ value: r, label: t(`stock.adjReason.${r}`) }))}
            />
          </Field>
        )}
        {op === 'waste' && (
          <Field label={t('stock.reason')} id="op-reason">
            <Select<WasteReason>
              id="op-reason"
              value={wasteReason}
              onChange={setWasteReason}
              options={WASTE_REASONS.map((r) => ({ value: r, label: t(`stock.wasteReason.${r}`) }))}
            />
          </Field>
        )}

        <Field label={t('stock.note')} required={mustNote} id="op-note">
          <TextInput id="op-note" value={note} onChange={setNote} maxLength={200} />
        </Field>
      </div>
    </Modal>
  );
}

/** One product's stock card: batches with expiry, then every movement with a running balance. */
export function StockCardModal({ productId, onClose }: { productId: string; onClose: () => void }): ReactNode {
  const { t, i18n } = useTranslation();
  const fmt = useFormatContext();
  const language = useAppStore((s) => s.settings.language);
  const canViewCost = usePermission('product.view_cost');

  /** Turns a stored reason code into words, keeping the person's own note after it. */
  const reasonText = (type: string, reason: string | null): string => {
    const { code, note } = splitReason(reason);
    if (code === null) return '';
    const candidates = type === 'waste' ? [`stock.wasteReason.${code}`] : [`stock.adjReason.${code}`, `stock.systemReason.${code.replace(/\s+stock$/, '')}`];
    const key = candidates.find((k) => i18n.exists(k));
    const label = key === undefined ? code : t(key);
    return note === null || note === '' ? label : `${label} — ${note}`;
  };
  const [card, setCard] = useState<StockCard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(50);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await tryCall('stock:card', { productId, limit });
      if (cancelled) return;
      if (result.ok) {
        setCard(result.data);
        setError(null);
      } else {
        setError(t(result.error.messageKey));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [productId, limit, t]);

  const unit = card?.product.unit ?? 'piece';
  const today = useMemo(() => new Date().toISOString().slice(0, 10), []);

  return (
    <Modal size="xl" title={t('stock.cardTitle')} onClose={onClose} footer={<Button onClick={onClose}>{t('app.close')}</Button>}>
      {error !== null && <Banner tone="danger">{error}</Banner>}
      {card === null && error === null && <Spinner label={t('app.loading')} />}
      {card !== null && (
        <div className="stack">
          <div className="row-between wrap">
            <div>
              <h3>{displayName(card.product, language)}</h3>
              <span className="small muted mono" dir="ltr">
                {card.product.primaryBarcode ?? ''}
              </span>
            </div>
            <div className="count-tile">
              <span className="small muted">{t('stock.onHand')}</span>
              <strong className={card.balanceThousandths < 0 ? 'neg' : undefined}>
                {formatQty(card.balanceThousandths, unit, fmt)} {t(`units.${unit}`)}
              </strong>
            </div>
          </div>

          {card.batches.length > 0 && (
            <>
              <h4 className="section-title">{t('stock.batches')}</h4>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{t('stock.batch')}</th>
                      <th>{t('stock.expiry')}</th>
                      <th className="num">{t('stock.onHand')}</th>
                      {canViewCost && <th className="num">{t('products.cost')}</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {card.batches.map((b) => (
                      <tr key={b.id}>
                        <td className="mono" dir="ltr">
                          {b.batchCode ?? '—'}
                        </td>
                        <td>
                          {b.expiryDate === null ? (
                            '—'
                          ) : (
                            <Badge tone={b.expiryDate < today ? 'danger' : 'default'}>{formatDate(b.expiryDate, fmt)}</Badge>
                          )}
                        </td>
                        <td className="num">{formatQty(b.qtyThousandths, unit, fmt)}</td>
                        {canViewCost && <td className="num">{b.costCentimes === null ? '—' : formatMoney(b.costCentimes, fmt)}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <h4 className="section-title">{t('stock.movements')}</h4>
          {card.movements.length === 0 ? (
            <p className="muted">{t('stock.noMovements')}</p>
          ) : (
            <div className="table-wrap scroll-y">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('stock.when')}</th>
                    <th>{t('stock.movement')}</th>
                    <th className="num">{t('stock.qty')}</th>
                    <th className="num">{t('stock.balance')}</th>
                    <th>{t('stock.who')}</th>
                    <th>{t('stock.note')}</th>
                  </tr>
                </thead>
                <tbody>
                  {card.movements.map((m) => (
                    <tr key={m.id}>
                      <td className="small nowrap">{formatDateTime(m.occurredAt, fmt)}</td>
                      <td>{t(`movement.${m.movementType}`)}</td>
                      <td className={m.qtyThousandths < 0 ? 'num neg' : 'num gain'} dir="ltr">
                        {m.qtyThousandths > 0 ? '+' : ''}
                        {formatQty(m.qtyThousandths, unit, fmt)}
                      </td>
                      <td className="num">{formatQty(m.balanceThousandths, unit, fmt)}</td>
                      <td className="small">{m.userName ?? '—'}</td>
                      <td className="small muted clip">{reasonText(m.movementType, m.reason)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {card.totalMovements > card.movements.length && (
            <Button size="sm" onClick={() => setLimit((n) => n + 100)}>
              {t('stock.loadMore')}
            </Button>
          )}
        </div>
      )}
    </Modal>
  );
}
