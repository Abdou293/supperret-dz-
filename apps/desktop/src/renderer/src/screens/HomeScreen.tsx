import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { StockAlertSummary } from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { useAppStore, useFormatContext } from '../store/app.store.js';
import { formatMoney } from '../lib/format.js';
import { Badge, Banner, Button, Card } from '../components/ui.jsx';

/**
 * The home dashboard.
 *
 * P1-M1 shows the shell with real figures wired to zero: the sales, profit and
 * cash numbers arrive with the till (P1-M3) and the reports (P1-M6). Shipping
 * the layout now means every later milestone only fills in a query.
 */
export function HomeScreen(): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const session = useAppStore((s) => s.session);
  const license = useAppStore((s) => s.license);
  const store = useAppStore((s) => s.store);
  const navigate = useAppStore((s) => s.navigate);
  const canSeeStock = session?.permissions.includes('stock.view') === true;
  const [alerts, setAlerts] = useState<StockAlertSummary | null>(null);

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

  const alertTotal = alerts === null ? 0 : Object.values(alerts.counts).reduce((a, b) => a + b, 0);

  return (
    <div className="stack">
      <div className="row-between wrap">
        <div>
          <h1>{t('home.greeting', { name: session?.userName ?? '' })}</h1>
          <p className="muted">{store?.name}</p>
        </div>
        <div className="row">
          {license.state === 'trial' && license.trialDaysLeft !== null && (
            <Badge tone="warn">{t('license.trialDaysLeft', { count: license.trialDaysLeft })}</Badge>
          )}
          {license.state === 'licensed' && <Badge tone="ok">{t('license.licensed')}</Badge>}
        </div>
      </div>

      {license.readOnly && <Banner tone="danger">{t('license.readOnlyBanner')}</Banner>}

      <div className="stat-grid">
        <Card tight>
          <div className="stat-label">{t('home.todaySales')}</div>
          <div className="stat-value">{formatMoney(0, fmt)}</div>
        </Card>
        <Card tight>
          <div className="stat-label">{t('home.invoices')}</div>
          <div className="stat-value">0</div>
        </Card>
        {session?.permissions.includes('report.profit') === true && (
          <Card tight>
            <div className="stat-label">{t('home.profit')}</div>
            <div className="stat-value">{formatMoney(0, fmt)}</div>
          </Card>
        )}
        <Card tight>
          <div className="stat-label">{t('home.cash')}</div>
          <div className="stat-value">{formatMoney(0, fmt)}</div>
        </Card>
      </div>

      {canSeeStock && alerts !== null && (
        <Card
          title={t('home.stockAlerts')}
          action={
            <Button size="sm" onClick={() => navigate('stock')}>
              {t('nav.stock')}
            </Button>
          }
        >
          {alertTotal === 0 ? (
            <Banner tone="ok">{t('home.stockAlertsNone')}</Banner>
          ) : (
            <div className="row wrap">
              {(['expired', 'expiring', 'negative', 'out', 'low'] as const)
                .filter((k) => alerts.counts[k] > 0)
                .map((k) => (
                  <Badge key={k} tone={k === 'expiring' || k === 'low' ? 'warn' : 'danger'}>
                    {t(`stock.kind.${k}`)}: {alerts.counts[k]}
                  </Badge>
                ))}
            </div>
          )}
        </Card>
      )}

      <Card title={t('home.quickActions')}>
        <div className="row wrap">
          <Button variant="primary" size="lg" disabled title={t('home.comingSoon')}>
            {t('nav.pos')}
          </Button>
          {session?.permissions.includes('product.view') === true && (
            <Button size="lg" onClick={() => navigate('products')}>
              {t('nav.products')}
            </Button>
          )}
          {session?.permissions.includes('user.manage') === true && (
            <Button size="lg" onClick={() => navigate('users')}>
              {t('nav.users')}
            </Button>
          )}
          {session?.permissions.includes('report.audit') === true && (
            <Button size="lg" onClick={() => navigate('audit')}>
              {t('nav.audit')}
            </Button>
          )}
          <Button size="lg" onClick={() => navigate('settings')}>
            {t('nav.settings')}
          </Button>
        </div>
        <p className="small muted" style={{ marginBlockStart: 'var(--s-4)' }}>
          {t('home.comingSoon')}
        </p>
      </Card>
    </div>
  );
}
