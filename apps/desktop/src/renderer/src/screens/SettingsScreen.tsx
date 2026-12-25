import { DemoPanel } from './DemoParts.jsx';
import { LicensePanel } from './LicensePanel.jsx';
import { MaintenancePanel, SyncPanel } from './SyncParts.jsx';
import { BackupPanel } from './BackupPanel.jsx';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AppSettings, Language, PaperWidth, ThemeMode } from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { initialFocus, useAppStore, usePermission } from '../store/app.store.js';
import { Badge, Banner, Button, Card, Field, Select, TextInput } from '../components/ui.jsx';

const TABS = ['shop', 'printing', 'backup', 'license', 'advanced'] as const;
type Tab = (typeof TABS)[number];

/**
 * Settings.
 *
 * Every change goes through `settings:write`, which validates the value in the
 * main process and writes an audit entry — so "who turned off the cash drawer"
 * is always answerable.
 */
export function SettingsScreen(): ReactNode {
  const canBackup = usePermission('backup.create');
  const { t } = useTranslation();
  const settings = useAppStore((s) => s.settings);
  const setSettings = useAppStore((s) => s.setSettings);
  const store = useAppStore((s) => s.store);
  const license = useAppStore((s) => s.license);
  const dataDir = useAppStore((s) => s.dataDir);
  const dbPath = useAppStore((s) => s.dbPath);
  const appVersion = useAppStore((s) => s.appVersion);
  const toast = useAppStore((s) => s.toast);
  const session = useAppStore((s) => s.session);

  const canEdit = session?.permissions.includes('settings.edit') === true;
  const [tab, setTab] = useState<Tab>(() => TABS.find((x) => x === initialFocus()) ?? 'shop');
  const [integrity, setIntegrity] = useState<string | null>(null);

  const patch = async (change: Partial<AppSettings>): Promise<void> => {
    const result = await tryCall('settings:write', change);
    if (result.ok) {
      setSettings(result.data);
      toast('ok', t('app.saved'));
    } else {
      toast('error', t(result.error.messageKey));
    }
  };

  return (
    <div className="stack">
      <h1>{t('settings.title')}</h1>

      {!canEdit && <Banner tone="warn">{t('errors.permission_denied')}</Banner>}

      <div className="tabs" role="tablist">
        {TABS.filter((x) => x !== 'backup' || canBackup).map((x) => (
          <button key={x} type="button" role="tab" className="tab" aria-selected={tab === x} onClick={() => setTab(x)}>
            {t(`settings.tab.${x}`)}
          </button>
        ))}
      </div>

      {tab === 'shop' && (
        <>
      <Card title={t('settings.display')}>
        <div className="row wrap" style={{ alignItems: 'flex-start', gap: 'var(--s-5)' }}>
          <div style={{ minWidth: 200 }}>
            <Field label={t('app.language')} id="lang">
              <Select<Language>
                id="lang"
                value={settings.language}
                disabled={!canEdit}
                onChange={(language) => void patch({ language })}
                options={[
                  { value: 'ar', label: t('app.arabic') },
                  { value: 'fr', label: t('app.french') },
                ]}
              />
            </Field>
          </div>
          <div style={{ minWidth: 200 }}>
            <Field label={t('firstRun.step3.digits')} id="digits">
              <Select<'western' | 'arabic'>
                id="digits"
                value={settings.digits}
                disabled={!canEdit}
                onChange={(digits) => void patch({ digits })}
                options={[
                  { value: 'western', label: t('firstRun.step3.digitsWestern') },
                  { value: 'arabic', label: t('firstRun.step3.digitsArabic') },
                ]}
              />
            </Field>
          </div>
          <div style={{ minWidth: 200 }}>
            <Field label={t('settings.theme')} id="theme">
              <Select<ThemeMode>
                id="theme"
                value={settings.theme}
                disabled={!canEdit}
                onChange={(theme) => void patch({ theme })}
                options={[
                  { value: 'light', label: t('settings.themeLight') },
                  { value: 'dark', label: t('settings.themeDark') },
                  { value: 'system', label: t('settings.themeSystem') },
                ]}
              />
            </Field>
          </div>
        </div>
      </Card>
      <StoreCard key={store?.name} canEdit={canEdit} />
      <Card title={t('settings.general')}>
        <div className="row wrap" style={{ alignItems: 'flex-start', gap: 'var(--s-5)' }}>
          <div style={{ width: 210 }}>
            <NumberSetting id="expiry" label={t('settings.expiryWarningDays')} hint={t('settings.expiryWarningDaysHint')} min={1} max={365} value={settings.expiryWarningDays} disabled={!canEdit} onSave={(n) => void patch({ expiryWarningDays: n })} />
          </div>
          <div style={{ width: 210 }}>
            <NumberSetting id="dayStart" label={t('settings.dayStartHour')} hint={t('settings.dayStartHourHint')} min={0} max={23} value={settings.dayStartHour} disabled={!canEdit} onSave={(n) => void patch({ dayStartHour: n })} />
          </div>
          <div style={{ minWidth: 240 }}>
            <Field label={t('settings.cashRounding')} id="rounding">
              <Select<number>
                id="rounding"
                value={settings.cashRoundingCentimes}
                disabled={!canEdit}
                onChange={(cashRoundingCentimes) => void patch({ cashRoundingCentimes })}
                options={[
                  { value: 0, label: t('settings.noRounding') },
                  { value: 500, label: t('settings.roundTo5') },
                ]}
              />
            </Field>
          </div>
        </div>
      </Card>
        </>
      )}

      {tab === 'printing' && (
      <Card title={t('settings.printing')}>
        <div className="row wrap" style={{ alignItems: 'flex-start', gap: 'var(--s-5)' }}>
          <div style={{ minWidth: 200 }}>
            <Field label={t('firstRun.step3.paperWidth')} id="paper">
              <Select<PaperWidth>
                id="paper"
                value={settings.paperWidth}
                disabled={!canEdit}
                onChange={(paperWidth) => void patch({ paperWidth })}
                options={[
                  { value: 80, label: t('firstRun.step3.paper80') },
                  { value: 58, label: t('firstRun.step3.paper58') },
                ]}
              />
            </Field>
          </div>
        </div>
        <PrinterSettings canEdit={canEdit} />
      </Card>
      )}

      {tab === 'backup' && canBackup && (
        <>
          <BackupPanel />
          <Card>
          <div style={{ width: 210 }}>
            <NumberSetting id="backups" label={t('settings.backupKeepCount')} hint={t('settings.backupKeepCountHint')} min={1} max={365} value={settings.backupKeepCount} disabled={!canEdit} onSave={(n) => void patch({ backupKeepCount: n })} />
          </div>
          </Card>
        </>
      )}

      {tab === 'license' && <LicensePanel />}

      {tab === 'advanced' && (
        <>
          <DemoPanel />
          <SyncPanel />
          <MaintenancePanel />
      <Card title={t('settings.data')}>
        <table className="table">
          <tbody>
            <tr>
              <td>{t('app.version')}</td>
              <td className="mono">{appVersion}</td>
            </tr>
            <tr>
              <td>{t('settings.machineId')}</td>
              <td className="mono" style={{ userSelect: 'text' }}>{license.machineId || '—'}</td>
            </tr>
            <tr>
              <td>{t('settings.dataFolder')}</td>
              <td className="small mono" style={{ wordBreak: 'break-all' }}>{dataDir}</td>
            </tr>
            <tr>
              <td>{t('settings.dbPath')}</td>
              <td className="small mono" style={{ wordBreak: 'break-all' }}>{dbPath}</td>
            </tr>
          </tbody>
        </table>

        <div className="row wrap" style={{ marginBlockStart: 'var(--s-4)' }}>
          <Button
            onClick={async () => {
              const result = await tryCall('app:openDataFolder');
              if (!result.ok) toast('error', t(result.error.messageKey));
            }}
          >
            {t('settings.openDataFolder')}
          </Button>
          <Button
            onClick={async () => {
              setIntegrity(null);
              const result = await tryCall('app:integrityCheck', { quick: false });
              if (!result.ok) {
                toast('error', t(result.error.messageKey));
                return;
              }
              const problems =
                result.data.problems.length +
                result.data.stockMismatchCount +
                result.data.balanceMismatchCount +
                result.data.foreignKeyViolationCount;
              setIntegrity(
                result.data.ok
                  ? t('settings.integrityOk')
                  : t('settings.integrityProblem', { count: problems }),
              );
              toast(result.data.ok ? 'ok' : 'warn', result.data.ok ? t('settings.integrityOk') : t('settings.integrityProblem', { count: problems }));
            }}
          >
            {t('settings.integrityCheck')}
          </Button>
          {integrity !== null && <Badge tone={integrity === t('settings.integrityOk') ? 'ok' : 'danger'}>{integrity}</Badge>}
        </div>
      </Card>
        </>
      )}
    </div>
  );
}

function PrinterSettings({ canEdit }: { canEdit: boolean }): ReactNode {
  const { t } = useTranslation();
  const settings = useAppStore((s) => s.settings);
  const setSettings = useAppStore((s) => s.setSettings);
  const toast = useAppStore((s) => s.toast);
  const [printers, setPrinters] = useState<string[]>([]);
  const canPrinter = usePermission('settings.printer');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('print:printers');
      if (!cancelled && r.ok) setPrinters(r.data);
    })();
    return () => { cancelled = true; };
  }, []);

  const patch = async (p: Partial<AppSettings>): Promise<void> => {
    const r = await tryCall('settings:write', p);
    if (r.ok) setSettings(r.data);
    else toast('error', t(r.error.messageKey));
  };
  const test = async (): Promise<void> => {
    const r = await tryCall('print:test');
    toast(r.ok ? 'ok' : 'error', r.ok ? t('print.sent') : t(r.error.messageKey));
  };

  return (
    <div className="stack" style={{ marginBlockStart: 'var(--s-4)' }}>
      <div className="row wrap" style={{ alignItems: 'flex-end' }}>
        <div style={{ minWidth: 260 }}>
          <Field label={t('print.printer')} id="printer" hint={t('print.printerHint')}>
            <Select<string>
              id="printer"
              value={settings.printerName ?? ''}
              disabled={!canPrinter}
              onChange={(v) => void patch({ printerName: v === '' ? null : v })}
              options={[{ value: '', label: t('print.defaultPrinter') }, ...printers.map((p) => ({ value: p, label: p }))]}
            />
          </Field>
        </div>
        <Button disabled={!canPrinter} onClick={() => void test()}>{t('print.testPage')}</Button>
      </div>
      <label className="row">
        <input type="checkbox" checked={settings.autoPrintReceipt} disabled={!canEdit} onChange={(e) => void patch({ autoPrintReceipt: e.target.checked })} />
        <span>{t('print.autoPrint')}</span>
      </label>
      <label className="row">
        <input type="checkbox" checked={settings.openDrawerEnabled} disabled={!canEdit} onChange={(e) => void patch({ openDrawerEnabled: e.target.checked })} />
        <span>{t('print.drawer')}</span>
      </label>
      <p className="small muted">{t('print.drawerHelp')}</p>
    </div>
  );
}

/** A number that is saved when the owner leaves the box or presses Enter — not at every digit typed. */
function NumberSetting({ id, label, hint, value, min, max, disabled, onSave }: { id: string; label: string; hint: string; value: number; min: number; max: number; disabled: boolean; onSave: (n: number) => void }): ReactNode {
  const [text, setText] = useState(String(value));
  const commit = (): void => {
    const n = Number(text);
    if (!Number.isInteger(n) || text.trim() === '' || n < min || n > max) setText(String(value));
    else if (n !== value) onSave(n);
  };
  return (
    <Field label={label} id={id} hint={hint}>
      <form onSubmit={(e) => { e.preventDefault(); commit(); }} onBlur={commit}>
        <TextInput id={id} type="number" inputMode="numeric" value={text} disabled={disabled} onChange={setText} />
      </form>
    </Field>
  );
}

/** The shop's identity, as printed on every receipt. */
function StoreCard({ canEdit }: { canEdit: boolean }): ReactNode {
  const { t } = useTranslation();
  const store = useAppStore((s) => s.store);
  const toast = useAppStore((s) => s.toast);
  const [form, setForm] = useState({
    name: store?.name ?? '',
    phone: store?.phone ?? '',
    addressLine: store?.addressLine ?? '',
    taxId: store?.taxId ?? '',
    receiptFooter: store?.receiptFooter ?? '',
  });
  const [dirty, setDirty] = useState(false);
  const set = (key: keyof typeof form) => (v: string): void => {
    setForm((f) => ({ ...f, [key]: v }));
    setDirty(true);
  };
  const save = async (): Promise<void> => {
    const r = await tryCall('store:update', form);
    if (r.ok) {
      useAppStore.setState({ store: r.data });
      setDirty(false);
      toast('ok', t('app.saved'));
    } else toast('error', t(r.error.messageKey));
  };
  return (
    <Card title={t('settings.store')}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <p className="small muted">{t('settings.storeHint')}</p>
        <div className="form-grid">
          <Field label={t('firstRun.step1.storeName')} id="s-name"><TextInput id="s-name" value={form.name} onChange={set('name')} disabled={!canEdit} maxLength={60} /></Field>
          <Field label={t('firstRun.step1.phone')} id="s-phone"><TextInput id="s-phone" value={form.phone} onChange={set('phone')} disabled={!canEdit} maxLength={30} /></Field>
          <Field label={t('firstRun.step1.address')} id="s-address"><TextInput id="s-address" value={form.addressLine} onChange={set('addressLine')} disabled={!canEdit} maxLength={120} /></Field>
          <Field label={t('firstRun.step1.taxId')} id="s-tax"><TextInput id="s-tax" value={form.taxId} onChange={set('taxId')} disabled={!canEdit} maxLength={40} /></Field>
          <Field label={t('firstRun.step1.receiptFooter')} id="s-footer"><TextInput id="s-footer" value={form.receiptFooter} onChange={set('receiptFooter')} disabled={!canEdit} maxLength={120} placeholder={t('firstRun.step1.receiptFooterPlaceholder')} /></Field>
        </div>
        {canEdit && <div><Button type="submit" variant="primary" disabled={!dirty}>{t('app.save')}</Button></div>}
      </form>
    </Card>
  );
}
