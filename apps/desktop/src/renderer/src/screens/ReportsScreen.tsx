import type { ReactNode } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { businessDate, type CashReport, type DebtsReport, type ExportCell, type ExportFormat, type ExportTable, type ProductsReport, type ReportPeriod, type SalesReport, type StockReport } from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { formatDate, formatDateTime, formatInteger, formatMoney, formatQty, type FormatContext } from '../lib/format.js';
import { useAppStore, useFormatContext, usePermission } from '../store/app.store.js';
import { Banner, Button, Chips, Field, Spinner, Tabs, TextInput } from '../components/ui.jsx';

type Kind = 'sales' | 'products' | 'stock' | 'cash' | 'debts';

const PRESETS = ['today', 'yesterday', 'week', 'month', 'year', 'custom'] as const;

/** What the screen shows and what gets exported is the same table. */
interface View {
  title: string;
  columns: { label: string; numeric: boolean }[];
  rows: ExportCell[][];
  footer: ExportCell[] | null;
}

const money = (c: number | null, fmt: FormatContext): ExportCell => (c === null ? { v: null, d: '—' } : { v: c / 100, d: formatMoney(c, fmt) });
const int = (n: number, fmt: FormatContext): ExportCell => ({ v: n, d: formatInteger(n, fmt) });
const text = (s: string | null): ExportCell => ({ v: s, d: s ?? '' });

function presetRange(preset: string): ReportPeriod {
  const now = new Date();
  const day = (offset: number): string => businessDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset));
  if (preset === 'yesterday') return { from: day(-1), to: day(-1) };
  if (preset === 'week') return { from: day(-6), to: day(0) };
  if (preset === 'month') return { from: businessDate(new Date(now.getFullYear(), now.getMonth(), 1)), to: day(0) };
  if (preset === 'year') return { from: businessDate(new Date(now.getFullYear(), 0, 1)), to: day(0) };
  return { from: day(0), to: day(0) };
}

export function ReportsScreen(): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const language = useAppStore((s) => s.settings.language);
  const toast = useAppStore((s) => s.toast);
  const canSales = usePermission('report.sales');
  const canStock = usePermission('report.stock');
  const canCash = usePermission('report.cash');
  const canExport = usePermission('report.export');
  const tabs = useMemo(
    () => [
      ...(canSales ? [{ value: 'sales' as Kind, label: t('reports.sales') }, { value: 'products' as Kind, label: t('reports.products') }] : []),
      ...(canStock ? [{ value: 'stock' as Kind, label: t('reports.stock') }] : []),
      ...(canCash ? [{ value: 'cash' as Kind, label: t('reports.cash') }] : []),
      ...(canSales ? [{ value: 'debts' as Kind, label: t('reports.debts') }] : []),
    ],
    [canSales, canStock, canCash, t],
  );
  const [kind, setKind] = useState<Kind | null>(null);
  const active: Kind | null = kind ?? tabs[0]?.value ?? null;
  const [preset, setPreset] = useState('today');
  const [custom, setCustom] = useState<ReportPeriod>(presetRange('today'));
  const period = preset === 'custom' ? custom : presetRange(preset);
  const needsPeriod = active === 'sales' || active === 'products' || active === 'cash';
  const [data, setData] = useState<{ kind: Kind; key: string; value: SalesReport | ProductsReport | StockReport | CashReport | DebtsReport } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = `${active ?? ''}|${period.from}|${period.to}`;

  useEffect(() => {
    if (active === null) return;
    let cancelled = false;
    void (async () => {
      const r =
        active === 'sales' ? await tryCall('reports:sales', period)
        : active === 'products' ? await tryCall('reports:products', period)
        : active === 'cash' ? await tryCall('reports:cash', period)
        : active === 'stock' ? await tryCall('reports:stock')
        : await tryCall('reports:debts');
      if (cancelled) return;
      if (r.ok) { setError(null); setData({ kind: active, key, value: r.data as never }); } else setError(t(r.error.messageKey));
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, t]);

  const views = useMemo<View[]>(() => (data === null || data.key !== key ? [] : buildViews(data, t, fmt, language)), [data, key, t, fmt, language]);
  const subtitle = needsPeriod ? `${formatDate(period.from, fmt)} → ${formatDate(period.to, fmt)}` : formatDate(businessDate(), fmt);

  const exportTo = async (view: View, format: ExportFormat): Promise<void> => {
    const table: ExportTable = { title: view.title, subtitle, columns: view.columns, rows: view.rows, footer: view.footer, rtl: language === 'ar' };
    const r = await tryCall('reports:export', { table, format });
    if (!r.ok) toast('error', t(r.error.messageKey));
    else if (r.data.saved) toast('ok', t('reports.saved', { name: r.data.fileName ?? '' }));
  };

  if (active === null) return <Banner tone="warn">{t('errors.permission_denied')}</Banner>;
  return (
    <div className="stack">
      <h1>{t('nav.reports')}</h1>
      <Tabs value={active} options={tabs} onChange={setKind} />
      {needsPeriod && (
        <div className="row wrap" style={{ alignItems: 'flex-end' }}>
          <Chips value={preset as (typeof PRESETS)[number]} onChange={setPreset} options={PRESETS.map((p) => ({ value: p, label: t(`reports.preset.${p}`) }))} />
          {preset === 'custom' && (
            <>
              <Field label={t('reports.from')}><TextInput type="date" value={custom.from} onChange={(v) => v !== '' && setCustom((c) => ({ ...c, from: v }))} /></Field>
              <Field label={t('reports.to')}><TextInput type="date" value={custom.to} onChange={(v) => v !== '' && setCustom((c) => ({ ...c, to: v }))} /></Field>
            </>
          )}
        </div>
      )}
      {error !== null && <Banner tone="danger">{error}</Banner>}
      {data?.kind === 'sales' && data.key === key && <SalesHeadline r={data.value as SalesReport} />}
      {views.length === 0 && error === null ? <Spinner /> : views.map((v, i) => (
        <div key={i} className="stack-sm">
          <div className="row-between wrap">
            <h2>{v.title}</h2>
            {canExport && v.rows.length > 0 && (
              <div className="row">
                <Button size="sm" onClick={() => void exportTo(v, 'xlsx')}>Excel</Button>
                <Button size="sm" onClick={() => void exportTo(v, 'pdf')}>PDF</Button>
              </div>
            )}
          </div>
          {v.rows.length === 0 ? <div className="card center muted" style={{ padding: 'var(--s-6)' }}>{t('reports.empty')}</div> : (
            <div className="table-wrap">
              <table className="table" data-testid="report-table">
                <thead><tr>{v.columns.map((c, j) => <th key={j} className={c.numeric ? 'num' : ''}>{c.label}</th>)}</tr></thead>
                <tbody>
                  {v.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k} className={v.columns[k]?.numeric === true ? 'num' : ''}>{c.d}</td>)}</tr>)}
                </tbody>
                {v.footer !== null && <tfoot><tr>{v.footer.map((c, k) => <th key={k} className={v.columns[k]?.numeric === true ? 'num' : ''}>{c.d}</th>)}</tr></tfoot>}
              </table>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/** The answer first, the table after. */
function SalesHeadline({ r }: { r: SalesReport }): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const n = r.totals.invoices;
  const tiles: [string, string][] = [
    [t('reports.net'), formatMoney(r.totals.netCentimes, fmt)],
    ...(r.totals.profitCentimes === null ? [] : [[t('reports.profit'), formatMoney(r.totals.profitCentimes, fmt)] as [string, string]]),
    [t('reports.invoices'), formatInteger(n, fmt)],
    [t('reports.average'), n === 0 ? '—' : formatMoney(Math.round(r.totals.grossCentimes / n), fmt)],
  ];
  return (
    <div className="count-grid">
      {tiles.map(([label, value]) => (
        <div key={label} className="count-tile"><span className="small muted">{label}</span><strong>{value}</strong></div>
      ))}
    </div>
  );
}

function buildViews(
  data: { kind: Kind; value: SalesReport | ProductsReport | StockReport | CashReport | DebtsReport },
  t: TFunction,
  fmt: FormatContext,
  language: string,
): View[] {
  const col = (key: string, numeric = false): { label: string; numeric: boolean } => ({ label: t(key), numeric });
  switch (data.kind) {
    case 'sales': {
      const r = data.value as SalesReport;
      const withProfit = r.totals.profitCentimes !== null;
      const columns = [col('reports.day'), col('reports.invoices', true), col('reports.gross', true), col('reports.returns', true), col('reports.net', true), col('reports.tax', true), ...(withProfit ? [col('reports.profit', true)] : [])];
      const row = (label: ExportCell, d: { invoices: number; grossCentimes: number; returnsCentimes: number; netCentimes: number; taxCentimes: number; profitCentimes: number | null }): ExportCell[] => [label, int(d.invoices, fmt), money(d.grossCentimes, fmt), money(d.returnsCentimes, fmt), money(d.netCentimes, fmt), money(d.taxCentimes, fmt), ...(withProfit ? [money(d.profitCentimes, fmt)] : [])];
      const sales: View = { title: t('reports.sales'), columns, rows: r.days.map((d) => row({ v: d.day, d: formatDate(d.day, fmt) }, d)), footer: r.days.length === 0 ? null : row(text(t('reports.total')), r.totals) };
      const pay: View = {
        title: t('reports.byMethod'),
        columns: [col('reports.method'), col('reports.amount', true)],
        rows: r.payments.map((p) => [text(t(`reports.methods.${p.method}`, { defaultValue: p.method })), money(p.amountCentimes, fmt)]),
        footer: null,
      };
      return [sales, pay];
    }
    case 'products': {
      const r = data.value as ProductsReport;
      const withProfit = r.rows.some((x) => x.profitCentimes !== null);
      return [{
        title: t('reports.products'),
        columns: [col('reports.product'), col('reports.qty', true), col('reports.revenue', true), ...(withProfit ? [col('reports.profit', true)] : [])],
        rows: r.rows.map((x) => [text(x.name), { v: x.qtyThousandths / 1000, d: formatQty(x.qtyThousandths, x.unit as never, fmt) }, money(x.revenueCentimes, fmt), ...(withProfit ? [money(x.profitCentimes, fmt)] : [])]),
        footer: null,
      }];
    }
    case 'stock': {
      const r = data.value as StockReport;
      const withCost = r.totalCostValueCentimes !== null;
      const row = (label: ExportCell, products: number | null, qty: number | null, cost: number | null, retail: number): ExportCell[] => [label, products === null ? text('') : int(products, fmt), qty === null ? text('') : { v: qty / 1000, d: formatInteger(Math.round(qty / 1000), fmt) }, ...(withCost ? [money(cost, fmt)] : []), money(retail, fmt)];
      return [{
        title: t('reports.stock'),
        columns: [col('reports.category'), col('reports.products', true), col('reports.qty', true), ...(withCost ? [col('reports.costValue', true)] : []), col('reports.retailValue', true)],
        rows: r.rows.map((x) => row(text(x.categoryName ?? t('reports.uncategorised')), x.products, x.qtyThousandths, x.costValueCentimes, x.retailValueCentimes)),
        footer: r.rows.length === 0 ? null : row(text(t('reports.total')), null, null, r.totalCostValueCentimes, r.totalRetailValueCentimes),
      }];
    }
    case 'cash': {
      const r = data.value as CashReport;
      return [{
        title: t('reports.cash'),
        columns: [col('reports.cashier'), col('reports.opened'), col('reports.closed'), col('reports.opening', true), col('reports.expected', true), col('reports.counted', true), col('reports.difference', true)],
        rows: r.shifts.map((s) => [text(s.userName), text(formatDateTime(s.openedAt, fmt)), text(s.closedAt === null ? t('reports.stillOpen') : formatDateTime(s.closedAt, fmt)), money(s.openingCentimes, fmt), money(s.expectedCentimes, fmt), money(s.countedCentimes, fmt), money(s.differenceCentimes, fmt)]),
        footer: r.shifts.length === 0 ? null : [text(t('reports.total')), text(''), text(''), text(''), text(''), text(''), money(r.totalDifferenceCentimes, fmt)],
      }];
    }
    default: {
      const r = data.value as DebtsReport;
      const mk = (title: string, rows: DebtsReport['customers'], total: number): View => ({
        title,
        columns: [col('reports.name'), col('reports.phone'), col('reports.amount', true)],
        rows: rows.map((x) => [text(x.name), text(x.phone), money(x.balanceCentimes, fmt)]),
        footer: rows.length === 0 ? null : [text(t('reports.total')), text(''), money(total, fmt)],
      });
      void language;
      return [mk(t('reports.customerDebts'), r.customers, r.customersTotalCentimes), mk(t('reports.supplierDebts'), r.suppliers, r.suppliersTotalCentimes)];
    }
  }
}
