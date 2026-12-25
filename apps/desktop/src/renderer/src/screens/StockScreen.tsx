import type { ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  parseQty,
  type ExportFormat,
  type ExportTable,
  type ProductListItem,
  type StockAlert,
  type StockAlertKind,
  type StockAlertSummary,
  type StocktakeDetail,
  type StocktakeSummary,
} from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { displayName, qtyInputMode, qtyToInput } from '../lib/catalog.js';
import { formatDate, formatDateTime, formatInteger, formatMoney, formatQty } from '../lib/format.js';
import { initialFocus, useAppStore, useFormatContext, usePermission } from '../store/app.store.js';
import { Badge, Banner, Button, Card, ConfirmModal, Field, Modal, Spinner, Tabs, TextInput } from '../components/ui.jsx';
import { StockOpModal, type StockOp, type StockTarget } from './StockModals.jsx';

type Tab = 'alerts' | 'stocktake';

/** Stock: what needs attention today, and the stock-take (inventory count). */
export function StockScreen(): ReactNode {
  const { t } = useTranslation();
  const canStocktake = usePermission('stock.stocktake');
  const [tab, setTab] = useState<Tab>('alerts');
  const [alertCount, setAlertCount] = useState(0);

  return (
    <div className="stack">
      <h1>{t('stock.title')}</h1>
      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        options={[
          { value: 'alerts', label: t('stock.tabAlerts'), badge: alertCount },
          ...(canStocktake ? [{ value: 'stocktake' as const, label: t('stock.tabStocktake') }] : []),
        ]}
      />
      {tab === 'alerts' ? <AlertsTab onCount={setAlertCount} /> : <StocktakeTab />}
    </div>
  );
}

const KIND_ORDER: StockAlertKind[] = ['expired', 'expiring', 'negative', 'out', 'low'];
const KIND_TONE: Record<StockAlertKind, 'danger' | 'warn' | 'default'> = {
  expired: 'danger',
  expiring: 'warn',
  negative: 'danger',
  out: 'danger',
  low: 'warn',
};

function AlertsTab({ onCount }: { onCount: (n: number) => void }): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const language = useAppStore((s) => s.settings.language);
  const canWaste = usePermission('stock.waste');
  const canReceive = usePermission('stock.receive');
  const canExport = usePermission('report.export');
  const toast = useAppStore((s) => s.toast);

  const [summary, setSummary] = useState<StockAlertSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<StockAlertKind | 'all'>(() => KIND_ORDER.find((k) => k === initialFocus()) ?? 'all');
  const [op, setOp] = useState<{ op: StockOp; target: StockTarget } | null>(null);
  const [token, setToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('stock:alerts', { limit: 500 });
      if (cancelled) return;
      if (r.ok) {
        setSummary(r.data);
        const c = r.data.counts;
        onCount(c.expired + c.expiring + c.negative + c.out + c.low);
      } else {
        setError(t(r.error.messageKey));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, onCount, t]);

  /** The dialogs need a product; the alert row carries enough of one. */
  const targetOf = async (a: StockAlert): Promise<StockTarget | null> => {
    const r = await tryCall('products:get', { id: a.productId });
    return r.ok ? r.data : null;
  };

  /** The shopping list: everything out or running low, to print or send to the supplier. */
  const exportShortages = async (format: ExportFormat): Promise<void> => {
    if (summary === null) return;
    const rows = summary.alerts
      .filter((a) => a.kind === 'out' || a.kind === 'low' || a.kind === 'negative')
      .map((a) => [
        { v: displayName(a, language), d: displayName(a, language) },
        { v: a.stockThousandths / 1000, d: formatQty(a.stockThousandths, a.unit, fmt) },
        { v: a.minStockThousandths / 1000, d: formatQty(a.minStockThousandths, a.unit, fmt) },
        { v: '', d: '' },
      ]);
    const table: ExportTable = {
      title: t('stock.shortages'),
      subtitle: formatDate(new Date().toISOString(), fmt),
      columns: [{ label: t('products.colName'), numeric: false }, { label: t('stock.onHand'), numeric: true }, { label: t('stock.minimum'), numeric: true }, { label: t('stock.toBuy'), numeric: true }],
      rows,
      footer: null,
      rtl: language === 'ar',
    };
    const r = await tryCall('reports:export', { table, format });
    if (!r.ok) toast('error', t(r.error.messageKey));
    else if (r.data.saved) toast('ok', t('reports.saved', { name: r.data.fileName ?? '' }));
  };

  const act = async (a: StockAlert, which: StockOp): Promise<void> => {
    const target = await targetOf(a);
    if (target !== null) setOp({ op: which, target });
  };

  if (summary === null) return error !== null ? <Banner tone="danger">{error}</Banner> : <Spinner label={t('app.loading')} />;

  const shown = summary.alerts.filter((a) => kind === 'all' || a.kind === kind);

  return (
    <div className="stack">
      <div className="count-grid">
        {KIND_ORDER.map((k) => (
          <button
            key={k}
            type="button"
            className="count-tile count-filter"
            aria-pressed={kind === k}
            onClick={() => setKind(kind === k ? 'all' : k)}
          >
            <span className="small muted">{t(`stock.kind.${k}`)}</span>
            <strong className={summary.counts[k] > 0 && KIND_TONE[k] === 'danger' ? 'neg' : undefined}>{formatInteger(summary.counts[k], fmt)}</strong>
          </button>
        ))}
      </div>

      {canExport && summary.counts.out + summary.counts.low + summary.counts.negative > 0 && (
        <div className="row wrap">
          <span className="grow muted small">{t('stock.shortagesHint')}</span>
          <Button size="sm" onClick={() => void exportShortages('pdf')}>🛒 {t('stock.shortages')} (PDF)</Button>
          <Button size="sm" variant="ghost" onClick={() => void exportShortages('xlsx')}>Excel</Button>
        </div>
      )}

      {shown.length === 0 ? (
        <Banner tone="ok">{t('stock.alertsEmpty')}</Banner>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th />
                <th>{t('products.colName')}</th>
                <th className="num">{t('stock.onHand')}</th>
                <th>{t('stock.batch')}</th>
                <th>{t('stock.expiry')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((a, i) => (
                <tr key={`${a.kind}-${a.productId}-${a.batchId ?? ''}-${i}`}>
                  <td>
                    <Badge tone={KIND_TONE[a.kind]}>{t(`stock.kind.${a.kind}`)}</Badge>
                  </td>
                  <td>
                    <strong>{displayName(a, language)}</strong>
                  </td>
                  <td className="num">
                    {a.batchQtyThousandths !== null && (a.kind === 'expired' || a.kind === 'expiring')
                      ? formatQty(a.batchQtyThousandths, a.unit, fmt)
                      : formatQty(a.stockThousandths, a.unit, fmt)}
                  </td>
                  <td className="mono small" dir="ltr">
                    {a.batchCode ?? '—'}
                  </td>
                  <td className="small">
                    {a.expiryDate === null ? (
                      '—'
                    ) : (
                      <>
                        {formatDate(a.expiryDate, fmt)}
                        {a.daysToExpiry !== null && (
                          <span className="muted">
                            {' '}
                            (
                            {a.daysToExpiry === 0
                              ? t('stock.expiresToday')
                              : a.daysToExpiry > 0
                                ? t('stock.expiresIn', { count: a.daysToExpiry })
                                : t('stock.expiredAgo', { count: -a.daysToExpiry })}
                            )
                          </span>
                        )}
                      </>
                    )}
                  </td>
                  <td>
                    <div className="row">
                      {canReceive && (a.kind === 'out' || a.kind === 'low' || a.kind === 'negative') && (
                        <Button size="sm" onClick={() => void act(a, 'receive')}>
                          {t('products.receive')}
                        </Button>
                      )}
                      {canWaste && (a.kind === 'expired' || a.kind === 'expiring') && (
                        <Button size="sm" onClick={() => void act(a, 'waste')}>
                          {t('products.waste')}
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {op !== null && (
        <StockOpModal
          op={op.op}
          product={op.target}
          onClose={() => setOp(null)}
          onDone={() => {
            setOp(null);
            setToken((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}

// ── Stock-take ──────────────────────────────────────────────────────────────

function StocktakeTab(): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const toast = useAppStore((s) => s.toast);
  const canViewCost = usePermission('product.view_cost');
  const canApply = usePermission('stock.adjust');

  const [list, setList] = useState<StocktakeSummary[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);

  const [listToken, setListToken] = useState(0);
  const load = useCallback(() => setListToken((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('stocktake:list');
      if (cancelled) return;
      if (r.ok) {
        setList(r.data);
        setError(null);
      } else {
        setError(t(r.error.messageKey));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [listToken, t]);

  const start = async (): Promise<void> => {
    const r = await tryCall('stocktake:start', { label: label.trim() === '' ? null : label.trim() });
    if (r.ok) {
      setStarting(false);
      setLabel('');
      load();
      setOpenId(r.data.id);
    } else {
      setError(t(r.error.messageKey));
      setStarting(false);
    }
  };

  if (openId !== null) {
    return (
      <StocktakeSession
        id={openId}
        canApply={canApply}
        onBack={() => {
          setOpenId(null);
          load();
        }}
        onApplied={(text) => toast('ok', text)}
      />
    );
  }

  if (list === null) return error !== null ? <Banner tone="danger">{error}</Banner> : <Spinner label={t('app.loading')} />;
  const hasOpen = list.some((s) => s.status === 'open');

  return (
    <div className="stack">
      <div className="row-between wrap">
        <h3>{t('stocktake.title')}</h3>
        <Button variant="primary" disabled={hasOpen} onClick={() => setStarting(true)}>
          + {t('stocktake.start')}
        </Button>
      </div>
      {error !== null && <Banner tone="danger">{error}</Banner>}
      {list.length === 0 ? (
        <p className="muted">{t('stocktake.empty')}</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t('stock.when')}</th>
                <th>{t('stocktake.colName')}</th>
                <th />
                <th className="num">{t('stocktake.counted')}</th>
                <th className="num">{t('stocktake.variances')}</th>
                {canViewCost && <th className="num">{t('stocktake.value')}</th>}
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id}>
                  <td className="small nowrap">{formatDateTime(s.startedAt, fmt)}</td>
                  <td>{s.label ?? '—'}</td>
                  <td>
                    <Badge tone={s.status === 'open' ? 'warn' : s.status === 'applied' ? 'ok' : 'default'}>{t(`stocktake.${s.status}`)}</Badge>
                  </td>
                  <td className="num">{formatInteger(s.countedLines, fmt)}</td>
                  <td className="num">{formatInteger(s.varianceLines, fmt)}</td>
                  {canViewCost && <td className="num">{s.varianceValueCentimes === null ? '—' : formatMoney(s.varianceValueCentimes, fmt)}</td>}
                  <td>
                    <Button size="sm" onClick={() => setOpenId(s.id)}>
                      {s.status === 'open' ? t('stocktake.continue') : t('stocktake.view')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {starting && (
        <Modal
          title={t('stocktake.start')}
          onClose={() => setStarting(false)}
          footer={
            <>
              <Button onClick={() => setStarting(false)}>{t('app.cancel')}</Button>
              <Button variant="primary" onClick={() => void start()}>
                {t('stocktake.start')}
              </Button>
            </>
          }
        >
          <Field label={t('stocktake.label')} hint={t('stocktake.labelHint')} id="st-label">
            <TextInput id="st-label" value={label} onChange={setLabel} autoFocus maxLength={80} />
          </Field>
        </Modal>
      )}
    </div>
  );
}

function StocktakeSession({
  id,
  canApply,
  onBack,
  onApplied,
}: {
  id: string;
  canApply: boolean;
  onBack: () => void;
  onApplied: (text: string) => void;
}): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const language = useAppStore((s) => s.settings.language);
  const canViewCost = usePermission('product.view_cost');

  const [detail, setDetail] = useState<StocktakeDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyVariances, setOnlyVariances] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<ProductListItem[]>([]);
  const [picked, setPicked] = useState<ProductListItem | null>(null);
  const [qty, setQty] = useState('');
  const [confirm, setConfirm] = useState<'apply' | 'cancel' | null>(null);
  const [busy, setBusy] = useState(false);
  const qtyRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const [detailToken, setDetailToken] = useState(0);
  const load = useCallback(() => setDetailToken((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('stocktake:get', { id });
      if (cancelled) return;
      if (r.ok) {
        setDetail(r.data);
        setError(null);
      } else {
        setError(t(r.error.messageKey));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, detailToken, t]);

  // Debounced product search for the entry box. Results only show while a query is typed (see `shownHits`).
  useEffect(() => {
    if (picked !== null || query.trim() === '') return;
    let cancelled = false;
    const handle = window.setTimeout(() => {
      void (async () => {
        const r = await tryCall('products:search', { query: query.trim(), limit: 8 });
        if (!cancelled && r.ok) setHits(r.data);
      })();
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [query, picked]);

  const shownHits = picked === null && query.trim() !== '' ? hits : [];

  const pick = (p: ProductListItem): void => {
    setPicked(p);
    setQuery('');
    const existing = detail?.lines.find((l) => l.productId === p.id);
    setQty(existing?.countedQtyThousandths != null ? qtyToInput(existing.countedQtyThousandths) : '');
    window.setTimeout(() => qtyRef.current?.focus(), 0);
  };

  /** Enter in the search box: a scanner "types" the barcode then presses Enter. */
  const onSearchEnter = async (): Promise<void> => {
    const text = query.trim();
    if (text === '') return;
    const scan = await tryCall('products:byBarcode', { barcode: text });
    if (scan.ok && scan.data !== null) {
      pick(scan.data.product);
      return;
    }
    const first = shownHits[0];
    if (first !== undefined) pick(first);
    else setError(t('stocktake.notFound'));
  };

  const record = async (): Promise<void> => {
    if (picked === null) return;
    const q = parseQty(qty);
    if (q === null || q < 0) {
      setError(t('stock.error.bad_qty'));
      return;
    }
    const r = await tryCall('stocktake:count', { stocktakeId: id, productId: picked.id, countedQtyThousandths: q });
    if (r.ok) {
      setPicked(null);
      setQty('');
      setError(null);
      load();
      searchRef.current?.focus();
    } else {
      setError(t(r.error.messageKey));
    }
  };

  const clear = async (productId: string): Promise<void> => {
    await tryCall('stocktake:clear', { stocktakeId: id, productId });
    load();
  };

  const apply = async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await tryCall('stocktake:apply', { id });
      setConfirm(null);
      if (r.ok) {
        onApplied(t('stocktake.applied_result', { adjusted: r.data.adjustedProducts, unchanged: r.data.unchangedProducts }));
        onBack();
      } else {
        setError(t(r.error.messageKey));
      }
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await tryCall('stocktake:cancel', { id });
      setConfirm(null);
      if (r.ok) onBack();
      else setError(t(r.error.messageKey));
    } finally {
      setBusy(false);
    }
  };

  if (detail === null) return error !== null ? <Banner tone="danger">{error}</Banner> : <Spinner label={t('app.loading')} />;

  const open = detail.status === 'open';
  const lines = onlyVariances ? detail.lines.filter((l) => (l.varianceThousandths ?? 0) !== 0) : detail.lines;

  return (
    <div className="stack">
      <div className="row-between wrap">
        <div className="row">
          <Button size="sm" onClick={onBack}>
            ← {t('app.back')}
          </Button>
          <h3>{detail.label ?? t('stocktake.title')}</h3>
          <Badge tone={open ? 'warn' : detail.status === 'applied' ? 'ok' : 'default'}>{t(`stocktake.${detail.status}`)}</Badge>
        </div>
        {open && (
          <div className="row">
            <Button onClick={() => setConfirm('cancel')}>{t('stocktake.cancel')}</Button>
            {canApply && (
              <Button variant="primary" disabled={detail.countedLines === 0} onClick={() => setConfirm('apply')}>
                {t('stocktake.apply')}
              </Button>
            )}
          </div>
        )}
      </div>

      {error !== null && <Banner tone="danger">{error}</Banner>}

      <div className="count-grid">
        <div className="count-tile">
          <span className="small muted">{t('stocktake.counted')}</span>
          <strong>{formatInteger(detail.countedLines, fmt)}</strong>
        </div>
        <div className="count-tile">
          <span className="small muted">{t('stocktake.variances')}</span>
          <strong className={detail.varianceLines > 0 ? 'neg' : undefined}>{formatInteger(detail.varianceLines, fmt)}</strong>
        </div>
        {canViewCost && detail.varianceValueCentimes !== null && (
          <div className="count-tile">
            <span className="small muted">{t('stocktake.netValue')}</span>
            <strong className={detail.varianceValueCentimes < 0 ? 'neg' : undefined}>{formatMoney(detail.varianceValueCentimes, fmt)}</strong>
          </div>
        )}
      </div>

      {open && (
        <Card>
          <p className="small muted" style={{ marginBlockEnd: 'var(--s-3)' }}>
            {t('stocktake.scanHint')}
          </p>
          {picked === null ? (
            <div style={{ position: 'relative' }}>
              <input
                ref={searchRef}
                className="input"
                type="search"
                autoFocus
                value={query}
                placeholder={t('products.search')}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void onSearchEnter();
                  }
                }}
              />
              {shownHits.length > 0 && (
                <div className="table-wrap" style={{ marginBlockStart: 'var(--s-2)' }}>
                  <table className="table">
                    <tbody>
                      {shownHits.map((h) => (
                        <tr key={h.id} style={{ cursor: 'pointer' }} onClick={() => pick(h)}>
                          <td>{displayName(h, language)}</td>
                          <td className="mono small" dir="ltr">
                            {h.primaryBarcode ?? ''}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : (
            <div className="row wrap">
              <strong>{displayName(picked, language)}</strong>
              <input
                ref={qtyRef}
                className="input"
                style={{ width: 160 }}
                inputMode={qtyInputMode(picked.unit)}
                value={qty}
                placeholder={t('stocktake.enterQty')}
                onChange={(e) => setQty(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void record();
                  }
                }}
              />
              <span className="muted">{t(`units.${picked.unit}`)}</span>
              <Button variant="primary" onClick={() => void record()}>
                {t('stocktake.count')}
              </Button>
              <Button variant="ghost" onClick={() => setPicked(null)}>
                {t('app.cancel')}
              </Button>
            </div>
          )}
        </Card>
      )}

      <label className="row small muted">
        <input type="checkbox" checked={onlyVariances} onChange={(e) => setOnlyVariances(e.target.checked)} />
        {t('stocktake.onlyVariances')}
      </label>

      {lines.length > 0 && (
        <div className="table-wrap scroll-y">
          <table className="table">
            <thead>
              <tr>
                <th>{t('products.colName')}</th>
                <th className="num">{t('stocktake.systemQty')}</th>
                <th className="num">{t('stocktake.countedQty')}</th>
                <th className="num">{t('stocktake.variance')}</th>
                {canViewCost && <th className="num">{t('stocktake.value')}</th>}
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id}>
                  <td>{displayName(l, language)}</td>
                  <td className="num">{formatQty(l.systemQtyThousandths, l.unit, fmt)}</td>
                  <td className="num">{l.countedQtyThousandths === null ? <span className="muted">{t('stocktake.notCounted')}</span> : formatQty(l.countedQtyThousandths, l.unit, fmt)}</td>
                  <td className={l.varianceThousandths === null || l.varianceThousandths === 0 ? 'num' : l.varianceThousandths < 0 ? 'num neg' : 'num gain'} dir="ltr">
                    {l.varianceThousandths === null ? '—' : `${l.varianceThousandths > 0 ? '+' : ''}${formatQty(l.varianceThousandths, l.unit, fmt)}`}
                  </td>
                  {canViewCost && <td className="num">{l.varianceValueCentimes === null ? '—' : formatMoney(l.varianceValueCentimes, fmt)}</td>}
                  <td>
                    {open && l.countedQtyThousandths !== null && (
                      <Button size="sm" variant="ghost" onClick={() => void clear(l.productId)}>
                        {t('stocktake.clear')}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {confirm === 'apply' && (
        <ConfirmModal
          title={t('stocktake.apply')}
          message={t('stocktake.applyConfirm', { count: detail.varianceLines })}
          confirmLabel={t('stocktake.apply')}
          busy={busy}
          onConfirm={() => void apply()}
          onClose={() => setConfirm(null)}
        />
      )}
      {confirm === 'cancel' && (
        <ConfirmModal
          title={t('stocktake.cancel')}
          message={t('stocktake.cancelConfirm')}
          confirmLabel={t('stocktake.cancel')}
          danger
          busy={busy}
          onConfirm={() => void cancel()}
          onClose={() => setConfirm(null)}
        />
      )}
    </div>
  );
}
