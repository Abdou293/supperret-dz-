import type { ReactNode } from 'react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore, type Route } from './store/app.store.js';
import { Badge, Banner, Button, LanguageSwitch, Spinner, ToastHost } from './components/ui.jsx';
import { FirstRunWizard } from './screens/FirstRunWizard.jsx';
import { LoginScreen } from './screens/LoginScreen.jsx';
import { HomeScreen } from './screens/HomeScreen.jsx';
import { UsersScreen } from './screens/UsersScreen.jsx';
import { AuditScreen } from './screens/AuditScreen.jsx';
import { SettingsScreen } from './screens/SettingsScreen.jsx';
import { ProductsScreen } from './screens/ProductsScreen.jsx';
import { PosScreen } from './screens/PosScreen.jsx';
import { DemoBar } from './screens/DemoParts.jsx';
import { ReportsScreen } from './screens/ReportsScreen.jsx';
import { PurchasesScreen } from './screens/PurchasesScreen.jsx';
import { CustomersScreen } from './screens/CustomersScreen.jsx';
import { SuppliersScreen } from './screens/SuppliersScreen.jsx';
import { StockScreen } from './screens/StockScreen.jsx';

/**
 * The application shell and the three gates every launch passes through:
 *   1. bootstrap   — read the store, settings and licence from the main process
 *   2. first run   — no store yet? run the wizard
 *   3. login       — no session yet? show the PIN screen
 * Only then is the shell rendered.
 */

interface NavEntry {
  route: Route;
  icon: string;
  labelKey: string;
  /** Permission needed to see the entry; `null` means everyone. */
  permission: string | null;
  /** Milestone that implements it; `null` means it is live now. */
  milestone: string | null;
}

const NAV: NavEntry[] = [
  { route: 'home', icon: '🏠', labelKey: 'nav.home', permission: null, milestone: null },
  { route: 'pos', icon: '🧾', labelKey: 'nav.pos', permission: 'pos.sell', milestone: null },
  { route: 'products', icon: '📦', labelKey: 'nav.products', permission: 'product.view', milestone: null },
  { route: 'stock', icon: '📊', labelKey: 'nav.stock', permission: 'stock.view', milestone: null },
  { route: 'purchases', icon: '🚚', labelKey: 'nav.purchases', permission: 'stock.receive', milestone: null },
  { route: 'customers', icon: '👥', labelKey: 'nav.customers', permission: 'customer.view', milestone: null },
  { route: 'suppliers', icon: '🏭', labelKey: 'nav.suppliers', permission: 'supplier.view', milestone: null },
  { route: 'reports', icon: '📈', labelKey: 'nav.reports', permission: 'report.sales', milestone: null },
  { route: 'users', icon: '🔑', labelKey: 'nav.users', permission: 'user.view', milestone: null },
  { route: 'audit', icon: '🛡️', labelKey: 'nav.audit', permission: 'report.audit', milestone: null },
  { route: 'settings', icon: '⚙️', labelKey: 'nav.settings', permission: null, milestone: null },
];

export function App(): ReactNode {
  const { t } = useTranslation();
  const booting = useAppStore((s) => s.booting);
  const bootError = useAppStore((s) => s.bootError);
  const bootstrap = useAppStore((s) => s.bootstrap);
  const listen = useAppStore((s) => s.listen);
  const store = useAppStore((s) => s.store);
  const session = useAppStore((s) => s.session);

  useEffect(() => {
    void bootstrap();
    return listen();
  }, [bootstrap, listen]);

  if (booting) {
    return (
      <div className="screen-center">
        <Spinner label={t('app.loading')} />
      </div>
    );
  }

  if (bootError !== null) {
    return (
      <div className="screen-center">
        <div className="panel stack">
          <h1>{t('errors.unknown')}</h1>
          <Banner tone="danger">{t(bootError)}</Banner>
          <Button variant="primary" onClick={() => void bootstrap()}>
            {t('app.retry')}
          </Button>
        </div>
        <ToastHost />
      </div>
    );
  }

  if (store === null) {
    return (
      <>
        <FirstRunWizard />
        <ToastHost />
      </>
    );
  }

  if (session === null) {
    return (
      <>
        <LoginScreen />
        <ToastHost />
      </>
    );
  }

  return (
    <>
      <Shell />
      <ToastHost />
    </>
  );
}

function Shell(): ReactNode {
  const { t } = useTranslation();
  const route = useAppStore((s) => s.route);
  const navigate = useAppStore((s) => s.navigate);
  const session = useAppStore((s) => s.session);
  const store = useAppStore((s) => s.store);
  const license = useAppStore((s) => s.license);
  const sync = useAppStore((s) => s.sync);
  const logout = useAppStore((s) => s.logout);
  const demo = useAppStore((s) => s.demo);

  const allowed = (permission: string | null): boolean =>
    permission === null || session?.permissions.includes(permission as never) === true;

  return (
    <>
    {demo && <DemoBar />}
    <div className="shell">
      <nav className="shell-sidebar" aria-label={t('app.name')}>
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            ب
          </span>
          <span className="brand-text">{t('app.shortName')}</span>
        </div>

        {NAV.filter((entry) => allowed(entry.permission)).map((entry) => (
          <button
            key={entry.route}
            type="button"
            className="nav-item"
            aria-current={route === entry.route ? 'page' : undefined}
            onClick={() => navigate(entry.route)}
          >
            <span className="nav-icon" aria-hidden="true">
              {entry.icon}
            </span>
            <span className="nav-label grow">{t(entry.labelKey)}</span>
            {entry.milestone !== null && <span className="xs faint nav-label">{entry.milestone}</span>}
          </button>
        ))}

        <div className="grow" />

        <button type="button" className="nav-item" onClick={() => void logout()}>
          <span className="nav-icon" aria-hidden="true">
            ⏏
          </span>
          <span className="nav-label">{t('nav.logout')}</span>
        </button>
      </nav>

      <header className="shell-header">
        <div className="row">
          <strong>{store?.name}</strong>
          {license.state === 'trial' && license.trialDaysLeft !== null && (
            <Badge tone="warn">{t('license.trialDaysLeft', { count: license.trialDaysLeft })}</Badge>
          )}
          {license.readOnly && <Badge tone="danger">{t('license.expired')}</Badge>}
        </div>

        <div className="row">
          <Badge tone={sync.enabled ? 'ok' : 'default'}>
            {sync.enabled ? t('sync.pending', { count: sync.pendingCount }) : t('sync.disabled')}
          </Badge>
          <LanguageSwitch />
          <span className="row small">
            <span className="muted">{session?.userName}</span>
            <Badge tone="primary">{t(`users.role_${session?.role ?? 'cashier'}`)}</Badge>
          </span>
        </div>
      </header>

      <main className="shell-main">
        <ScreenFor route={route} />
      </main>
    </div>
    </>
  );
}

function ScreenFor({ route }: { route: Route }): ReactNode {
  switch (route) {
    case 'home':
      return <HomeScreen />;
    case 'users':
      return <UsersScreen />;
    case 'audit':
      return <AuditScreen />;
    case 'settings':
      return <SettingsScreen />;
    case 'pos':
      return <PosScreen />;
    case 'products':
      return <ProductsScreen />;
    case 'stock':
      return <StockScreen />;
    case 'purchases':
      return <PurchasesScreen />;
    case 'customers':
      return <CustomersScreen />;
    case 'suppliers':
      return <SuppliersScreen />;
    case 'reports':
      return <ReportsScreen />;
    default:
      return <HomeScreen />;
  }
}
