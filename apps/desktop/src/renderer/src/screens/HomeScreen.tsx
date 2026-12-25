import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DashboardData, StockAlertSummary } from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { useAppStore, useFormatContext } from '../store/app.store.js';
import { formatDate, formatInteger, formatMoney } from '../lib/format.js';
import type { Route } from '../store/app.store.js';
import { Badge, Banner, Button, Card } from '../components/ui.jsx';

/**
 * The home screen answers four questions in this order, top to bottom:
 *   1. What do I do now?            -> one big "Start selling" button
 *   2. How is today going?          -> sales, tickets, profit, cash
 *   3. What needs my attention?     -> only things that are actually wrong or due (stock, debts, backup, trial)
 *   4. How are the last days?       -> a 7-day chart and today's best sellers
 * Everything is permission-aware: a cashier never sees profit, debts or backups.
 */
export function HomeScreen(): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const session = useAppStore((s) => s.session);
  const license = useAppStore((s) => s.license);
  const store = useAppStore((s) => s.store);
  const navigate = useAppStore((s) => s.navigate);
  const can = (perm: string): boolean => session?.permissions.includes(perm as never) === true;
  const canSeeStock = can('stock.view');
  const [alerts, setAlerts] = useState<StockAlertSummary | null>(null);
  const [dash, setDash] = useState<DashboardData | null>(null);
  const [noProducts, setNoProducts] = useState(false);
  const [now] = useState(() => Date.now());

  const canSeeFigures = can('report.sales');
  useEffect(() => {
    if (!canSeeFigures) return;
    let cancelled = false;
    void (async () => {
      const r = await tryCall('dashboard:get');
      if (!cancelled && r.ok) setDash(r.data);
    })();
    return () => {
      cancelled = true;
    };
  }, [canSeeFigures]);

  const canCreate = can('product.create');
  useEffect(() => {
    if (!canCreate) return;
    let cancelled = false;
    void (async () => {
      const r = await tryCall('products:list', { limit: 1, offset: 0 });
      if (!cancelled && r.ok) setNoProducts(r.data.total === 0);
    })();
    return () => {
      cancelled = true;
    };
  }, [canCreate]);

  useEffect(() => {
    if (!canSeeStock) return;
    let cancelled = false;
    void (async () => {
      const r = await tryCall('stock:alerts', { limit: 1 });
      if (!cancelled && r.ok) setAlerts(r.data);
    })();
    return () => {
      cancelled = true;
    };
  }, [canSeeStock]);

  const backupDays = dash?.lastBackupAt == null ? null : Math.floor((now - Date.parse(dash.lastBackupAt)) / 86_400_000);

  // "Needs your attention": only real problems. Each item has the button that fixes it.
  const attention: { key: string; tone: 'danger' | 'warn'; text: string; go: Route; focus?: string; label: string }[] = [];
  if (canSeeStock && alerts !== null) {
    for (const kind of ['expired', 'out', 'negative', 'expiring', 'low'] as const) {
      const count = alerts.counts[kind];
      if (count === 0) continue;
      const urgent = kind === 'expired' || kind === 'out' || kind === 'negative';
      attention.push({ key: kind, tone: urgent ? 'danger' : 'warn', text: t(`home.attn.${kind}`, { count }), go: 'stock', focus: kind, label: t('home.see') });
    }
  }
  if (dash !== null && dash.customersOweCentimes > 0 && can('customer.view')) {
    attention.push({ key: 'cust', tone: 'warn', text: t('home.attn.customersOwe', { amount: formatMoney(dash.customersOweCentimes, fmt) }), go: 'customers', focus: 'debts', label: t('home.see') });
  }
  if (dash !== null && dash.weOweCentimes > 0 && can('supplier.view')) {
    attention.push({ key: 'supp', tone: 'warn', text: t('home.attn.weOwe', { amount: formatMoney(dash.weOweCentimes, fmt) }), go: 'suppliers', label: t('home.see') });
  }
  if (dash !== null && can('backup.create')) {
    if (dash.lastBackupAt === null) attention.push({ key: 'bk', tone: 'danger', text: t('home.noBackupYet'), go: 'settings', focus: 'backup', label: t('home.backupNow') });
    else if (backupDays !== null && backupDays >= 3) attention.push({ key: 'bk', tone: 'warn', text: t('home.attn.oldBackup', { days: backupDays }), go: 'settings', focus: 'backup', label: t('home.backupNow') });
  }
  if (license.state === 'trial' && license.trialDaysLeft !== null && license.trialDaysLeft <= 7) {
    attention.push({ key: 'trial', tone: 'warn', text: t('home.attn.trial', { days: license.trialDaysLeft }), go: 'settings', focus: 'license', label: t('home.see') });
  }

  return (
    <div className="stack">
      <div className="row-between wrap">
        <div>
          <h1>{t('home.greeting', { name: session?.userName ?? '' })}</h1>
          <p className="muted">{store?.name}</p>
        </div>
        <div className="row">
          {license.state === 'licensed' && <Badge tone="ok">{t('license.licensed')}</Badge>}
        </div>
      </div>

      {license.readOnly && <Banner tone="danger">{t('license.readOnlyBanner')}</Banner>}

      {noProducts && (
        <Card title={t('home.start.title')}>
          <ol className="start-steps">
            <li>
              <span className="grow"><strong>{t('home.start.products')}</strong><span className="small muted">{t('home.start.productsHint')}</span></span>
              <Button variant="primary" onClick={() => navigate('products', 'new')}>+ {t('products.add')}</Button>
              {can('product.import') && <Button onClick={() => navigate('products', 'import')}>{t('products.import')}</Button>}
            </li>
            <li>
              <span className="grow"><strong>{t('home.start.printer')}</strong><span className="small muted">{t('home.start.printerHint')}</span></span>
              <Button onClick={() => navigate('settings', 'printing')}>{t('settings.printing')}</Button>
            </li>
            <li>
              <span className="grow"><strong>{t('home.start.sell')}</strong><span className="small muted">{t('home.start.sellHint')}</span></span>
              <Button onClick={() => navigate('pos')}>{t('home.startSelling')}</Button>
            </li>
          </ol>
        </Card>
      )}

      {/* 1 + 2: what to do now, and how today is going */}
      <div className="home-hero">
        {can('pos.sell') && (
          <div className="home-sell">
            <Button variant="primary" size="lg" onClick={() => navigate('pos')}>
              🧾 {t('home.startSelling')}
            </Button>
          </div>
        )}
        {canSeeFigures && <div className="stat-grid home-today">
          <Card tight>
            <div className="stat-label">{t('home.todaySales')}</div>
            <div className="stat-value" data-testid="dash-sales">{dash === null ? '…' : formatMoney(dash.today.salesCentimes, fmt)}</div>
          </Card>
          <Card tight>
            <div className="stat-label">{t('home.invoices')}</div>
            <div className="stat-value">{dash === null ? '…' : formatInteger(dash.today.invoices, fmt)}</div>
          </Card>
          {dash?.today.profitCentimes != null && (
            <Card tight>
              <div className="stat-label">{t('home.profit')}</div>
              <div className="stat-value">{formatMoney(dash.today.profitCentimes, fmt)}</div>
            </Card>
          )}
          <Card tight>
            <div className="stat-label">{t('home.cash')}</div>
            <div className="stat-value">{dash?.drawerCentimes == null ? '—' : formatMoney(dash.drawerCentimes, fmt)}</div>
          </Card>
        </div>}
      </div>

      {(can('stock.receive') || canCreate || can('customer.collect_debt')) && (
        <div className="row wrap">
          {can('stock.receive') && <Button onClick={() => navigate('purchases', 'new')}>🚚 {t('home.do.purchase')}</Button>}
          {canCreate && <Button onClick={() => navigate('products', 'new')}>📦 {t('home.do.product')}</Button>}
          {can('customer.collect_debt') && <Button onClick={() => navigate('customers', 'debts')}>💵 {t('home.do.debt')}</Button>}
          {can('report.sales') && <Button onClick={() => navigate('reports')}>📈 {t('nav.reports')}</Button>}
        </div>
      )}

      {/* 3: what needs attention */}
      <Card title={t('home.attention')}>
        {canSeeFigures && dash === null ? (
          <p className="muted">…</p>
        ) : attention.length === 0 ? (
          <Banner tone="ok">{t('home.allGood')}</Banner>
        ) : (
          <ul className="attention-list">
            {attention.map((a) => (
              <li key={a.key} className="row-between wrap">
                <span className="row"><Badge tone={a.tone}>{a.tone === 'danger' ? '!' : '•'}</Badge> {a.text}</span>
                <Button size="sm" onClick={() => navigate(a.go, a.focus)}>{a.label}</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {/* 4: the trend and the best sellers */}
      {dash !== null && (
        <div className="dash-grid">
          <Card title={t('home.last7Days')}>
            <WeekBars days={dash.last7Days} />
          </Card>
          <Card title={t('home.topToday')}>
            {dash.topProducts.length === 0 ? (
              <p className="muted">{t('home.noSalesToday')}</p>
            ) : (
              <ol className="stack-sm">
                {dash.topProducts.map((p) => (
                  <li key={p.name} className="row-between"><span>{p.name}</span><strong>{formatMoney(p.revenueCentimes, fmt)}</strong></li>
                ))}
              </ol>
            )}
          </Card>
          {(dash.stockCostValueCentimes !== null || can('customer.view')) && (
            <Card title={t('home.money')}>
              <dl className="money-list">
                <div className="row-between"><dt>{t('home.customersOwe')}</dt><dd>{formatMoney(dash.customersOweCentimes, fmt)}</dd></div>
                <div className="row-between"><dt>{t('home.weOwe')}</dt><dd>{formatMoney(dash.weOweCentimes, fmt)}</dd></div>
                {dash.stockCostValueCentimes !== null && <div className="row-between"><dt>{t('home.stockValue')}</dt><dd>{formatMoney(dash.stockCostValueCentimes, fmt)}</dd></div>}
              </dl>
              {dash.lastBackupAt !== null && can('backup.create') && <p className="xs muted">{t('home.lastBackup', { date: formatDate(dash.lastBackupAt, fmt) })}</p>}
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

/** Seven bars, scaled to the best day. Plain divs: no chart library, works offline and prints. */
function WeekBars({ days }: { days: DashboardData['last7Days'] }): ReactNode {
  const fmt = useFormatContext();
  const max = Math.max(...days.map((d) => d.netCentimes), 1);
  return (
    <div className="week-bars" role="img" aria-label="7 days">
      {days.map((d) => (
        <div key={d.day} className="week-bar" title={`${formatDate(d.day, fmt)}: ${formatMoney(d.netCentimes, fmt)}`}>
          <div className="week-bar-fill" style={{ height: `${Math.max((Math.max(d.netCentimes, 0) / max) * 100, 2)}%` }} />
          <span className="xs muted">{d.day.slice(8)}</span>
        </div>
      ))}
    </div>
  );
}
