import type { ReactNode } from 'react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore, type Route } from './store/app.store.js';
import { Badge, Banner, Button, Spinner, ToastHost } from './components/ui.jsx';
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
}

/** Grouped the way a shop works: selling, goods, people and money, running the shop. */
const NAV: NavEntry[][] = [
  [
    { route: 'home', icon: '🏠', labelKey: 'nav.home', permission: null },
    { route: 'pos', icon: '🧾', labelKey: 'nav.pos', permission: 'pos.sell' },
  ],
  [
    { route: 'products', icon: '📦', labelKey: 'nav.products', permission: 'product.view' },
    { route: 'stock', icon: '📊', labelKey: 'nav.stock', permission: 'stock.view' },
    { route: 'purchases', icon: '🚚', labelKey: 'nav.purchases', permission: 'stock.receive' },
  ],
  [
    { route: 'customers', icon: '👥', labelKey: 'nav.customers', permission: 'customer.view' },
    { route: 'suppliers', icon: '🏭', labelKey: 'nav.suppliers', permission: 'supplier.view' },
    { route: 'reports', icon: '📈', labelKey: 'nav.reports', permission: 'report.sales' },
  ],
  [
    { route: 'users', icon: '🔑', labelKey: 'nav.users', permission: 'user.view' },
    { route: 'audit', icon: '🛡️', labelKey: 'nav.audit', permission: 'report.audit' },
    { route: 'settings', icon: '⚙️', labelKey: 'nav.settings', permission: null },
  ],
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

  /** At the till the menu shrinks to icons so the cart gets the room. */
  const compact = route === 'pos';
  const setLanguage = useAppStore((s) => s.setLanguage);
  const language = useAppStore((s) => s.settings.language);

  const allowed = (permission: string | null): boolean =>
    permission === null || session?.permissions.includes(permission as never) === true;

  return (
    <div className="app-frame">
    {demo && <DemoBar />}
    <div className={compact ? 'shell shell-compact' : 'shell'}>
      <nav className="shell-sidebar" aria-label={t('app.name')}>
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            ب
          </span>
          <span className="brand-text">{t('app.shortName')}</span>
        </div>

        {NAV.map((group) => group.filter((entry) => allowed(entry.permission))).filter((group) => group.length > 0).map((group) => (
          <div key={group[0]?.route} className="nav-group">
            {group.map((entry) => (
              <button
                key={entry.route}
                type="button"
                className="nav-item"
                aria-label={t(entry.labelKey)}
                title={compact ? t(entry.labelKey) : undefined}
                aria-current={route === entry.route ? 'page' : undefined}
                onClick={() => navigate(entry.route)}
              >
                <span className="nav-icon" aria-hidden="true">
                  {entry.icon}
                </span>
                <span className="nav-label grow">{t(entry.labelKey)}</span>
              </button>
            ))}
          </div>
        ))}

        <div className="grow" />

        <button type="button" className="nav-item" aria-label={t('nav.logout')} title={compact ? t('nav.logout') : undefined} onClick={() => void logout()}>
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
          {sync.enabled && <Badge tone="ok">{t('sync.pending', { count: sync.pendingCount })}</Badge>}
          <Button size="sm" variant="ghost" onClick={() => void setLanguage(language === 'ar' ? 'fr' : 'ar')}>
            {language === 'ar' ? 'Français' : 'العربية'}
          </Button>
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
    </div>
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
