import { create } from 'zustand';
import type {
  AppSettings,
  AuthSession,
  Language,
  LicenseStatus,
  StoreProfile,
  SyncStatus,
} from '@grocerypos/shared';
import { call, onEvent, tryCall } from '../lib/api.js';
import i18n, { applyDocumentLanguage, changeLanguage } from '../i18n/index.js';
import type { FormatContext } from '../lib/format.js';

/**
 * One store for app-wide state: who is logged in, the shop profile, settings,
 * licence and sync status.
 *
 * Screen-local state (a form being typed, a cart) stays in the screen. This
 * keeps re-renders small on a low-end PC: changing a text field must not
 * re-render the sidebar.
 */

export type Route =
  | 'home'
  | 'pos'
  | 'products'
  | 'stock'
  | 'purchases'
  | 'customers'
  | 'suppliers'
  | 'reports'
  | 'users'
  | 'audit'
  | 'settings';

export interface Toast {
  id: number;
  tone: 'ok' | 'error' | 'warn' | 'info';
  /** Already-translated text. */
  text: string;
}

interface AppState {
  /** `true` until the first bootstrap call resolves. */
  booting: boolean;
  bootError: string | null;

  appVersion: string;
  deviceId: string;
  dbPath: string;
  dataDir: string;

  store: StoreProfile | null;
  settings: AppSettings;
  license: LicenseStatus;
  demo: boolean;
  sync: SyncStatus;
  session: AuthSession | null;
  userCount: number;

  route: Route;
  /** What the target screen should open on (a tab, a filter, 'new'); read once when it mounts. */
  routeFocus: string | null;
  toasts: Toast[];

  bootstrap: () => Promise<void>;
  refreshLicense: () => Promise<void>;
  refreshSync: () => Promise<void>;
  setSession: (session: AuthSession | null) => void;
  setStore: (store: StoreProfile) => void;
  setSettings: (settings: AppSettings) => void;
  setLanguage: (language: Language) => Promise<void>;
  navigate: (route: Route, focus?: string) => void;
  logout: () => Promise<void>;
  toast: (tone: Toast['tone'], text: string) => void;
  dismissToast: (id: number) => void;
  /** Subscribes to main-process events. Returns the unsubscribe function. */
  listen: () => () => void;
}

const EMPTY_SETTINGS: AppSettings = {
  language: 'ar',
  digits: 'western',
  theme: 'light',
  paperWidth: 80,
  printerName: null,
  openDrawerEnabled: false,
  autoPrintReceipt: false,
  dayStartHour: 0,
  cashRoundingCentimes: 0,
  weighedBarcodePrefix: '2',
  expiryWarningDays: 30,
  backupKeepCount: 30,
  firstRunCompleted: false,
  demoMode: false,
};

const EMPTY_LICENSE: LicenseStatus = {
  state: 'none',
  machineId: '',
  storeName: null,
  features: [],
  trialEndsOn: null,
  trialDaysLeft: null,
  syncExpiresOn: null,
  syncActive: false,
  invalidReason: null,
  licenseId: null,
  readOnly: false,
};

const EMPTY_SYNC: SyncStatus = {
  enabled: false,
  lastSyncAt: null,
  pendingCount: 0,
  failedCount: 0,
  lastError: null,
  syncing: false,
};

let toastSeq = 0;

/** Applies the theme to `<html>`; `system` follows the OS setting. */
function applyTheme(theme: AppSettings['theme']): void {
  const resolved =
    theme === 'system'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : theme;
  document.documentElement.setAttribute('data-theme', resolved);
}

export const useAppStore = create<AppState>((set, get) => ({
  booting: true,
  bootError: null,
  appVersion: '0.0.0',
  deviceId: '',
  dbPath: '',
  dataDir: '',
  store: null,
  settings: EMPTY_SETTINGS,
  license: EMPTY_LICENSE,
  demo: false,
  sync: EMPTY_SYNC,
  session: null,
  userCount: 0,
  route: 'home',
  routeFocus: null,
  toasts: [],

  bootstrap: async () => {
    set({ booting: true, bootError: null });
    const result = await tryCall('app:bootstrap');
    if (!result.ok) {
      set({ booting: false, bootError: result.error.messageKey });
      return;
    }
    const data = result.data;
    applyDocumentLanguage(data.settings.language);
    applyTheme(data.settings.theme);
    await changeLanguage(data.settings.language);

    const session = await tryCall('auth:session');
    const sync = await tryCall('sync:status');

    set({
      booting: false,
      appVersion: data.appVersion,
      deviceId: data.deviceId,
      dbPath: data.dbPath,
      dataDir: data.dataDir,
      store: data.store,
      settings: data.settings,
      license: data.license,
      demo: data.demo,
      userCount: data.userCount,
      session: session.ok ? session.data : null,
      sync: sync.ok ? sync.data : EMPTY_SYNC,
    });
  },

  refreshLicense: async () => {
    const result = await tryCall('license:status');
    if (result.ok) set({ license: result.data });
  },

  refreshSync: async () => {
    const result = await tryCall('sync:status');
    if (result.ok) set({ sync: result.data });
  },

  setSession: (session) => {
    // Someone who only sells (a cashier) starts at the till, not on a page of figures they may not see.
    if (session !== null && get().session === null) {
      const sellsOnly = session.permissions.includes('pos.sell') && !session.permissions.includes('report.sales');
      set({ route: sellsOnly ? 'pos' : 'home', routeFocus: null });
    }
    set({ session, route: session === null ? 'home' : get().route });
  },

  setStore: (store) => set({ store }),

  setSettings: (settings) => {
    applyTheme(settings.theme);
    applyDocumentLanguage(settings.language);
    // Settings can change the language from anywhere (the Settings screen, a
    // restore, the first-run wizard), so the i18n instance is synced HERE —
    // not only in the language switch — or the layout would flip while the
    // text stayed in the old language.
    if (i18n.language !== settings.language) void changeLanguage(settings.language);
    set({ settings });
  },

  setLanguage: async (language) => {
    await changeLanguage(language);
    const current = get().settings;
    set({ settings: { ...current, language } });
    // Persisting needs `settings.edit`; silently skip when not allowed, the UI
    // language still changes for this session.
    if (get().session !== null) {
      const result = await tryCall('settings:write', { language });
      if (result.ok) set({ settings: result.data });
    }
  },

  navigate: (route, focus) => set({ route, routeFocus: focus ?? null }),

  logout: async () => {
    await tryCall('auth:logout');
    set({ session: null, route: 'home' });
  },

  toast: (tone, text) => {
    toastSeq += 1;
    const id = toastSeq;
    set({ toasts: [...get().toasts, { id, tone, text }] });
    window.setTimeout(() => {
      get().dismissToast(id);
    }, tone === 'error' ? 6_000 : 3_000);
  },

  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),

  listen: () => {
    const offSession = onEvent('session:changed', (session) => {
      get().setSession(session as AuthSession | null);
    });
    const offSync = onEvent('sync:changed', (status) => set({ sync: status as SyncStatus }));
    const offLicense = onEvent('license:changed', (status) => set({ license: status as LicenseStatus }));
    return () => {
      offSession();
      offSync();
      offLicense();
    };
  },
}));

/** The formatting context derived from the current settings. */
export function useFormatContext(): FormatContext {
  const digits = useAppStore((s) => s.settings.digits);
  const language = useAppStore((s) => s.settings.language);
  const label = useAppStore((s) => s.store?.currencyLabel ?? 'DA');
  // The default label is Latin "DA"; an Arabic screen reads "دج". A label the owner typed is kept as is.
  const currencyLabel = language === 'ar' && label === 'DA' ? 'دج' : label;
  return { digits, currencyLabel };
}

/** What the caller of `navigate(route, focus)` asked this screen to open on. */
export function initialFocus(): string | null {
  return useAppStore.getState().routeFocus;
}

/** True when the logged-in user holds `permission`. */
export function usePermission(permission: string): boolean {
  return useAppStore((s) => s.session?.permissions.includes(permission as never) ?? false);
}

export { call };
