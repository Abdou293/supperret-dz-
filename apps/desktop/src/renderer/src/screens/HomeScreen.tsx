import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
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

      <Card title={t('home.quickActions')}>
        <div className="row wrap">
          <Button variant="primary" size="lg" disabled title={t('home.comingSoon')}>
            {t('nav.pos')}
          </Button>
          <Button size="lg" disabled title={t('home.comingSoon')}>
            {t('nav.products')}
          </Button>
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
