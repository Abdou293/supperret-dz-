import type { ReactNode } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DEFAULT_ROLE_LIMITS, ROLES, type AppUser, type Role } from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { validatePinClientSide } from '../lib/pin-policy.js';
import { useAppStore, useFormatContext } from '../store/app.store.js';
import { formatDateTime } from '../lib/format.js';
import { Badge, Banner, Button, Card, ConfirmModal, Field, Modal, Select, Spinner, TextInput } from '../components/ui.jsx';

/**
 * Users and roles (§4.3.2).
 *
 * The role hints are spelled out in Arabic next to each choice, because the
 * owner picking "كاشير" needs to know, in that moment, that it means no voids
 * and no profit figures.
 */
export function UsersScreen(): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const toast = useAppStore((s) => s.toast);
  const session = useAppStore((s) => s.session);

  const [users, setUsers] = useState<AppUser[] | null>(null);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [pinTarget, setPinTarget] = useState<AppUser | null>(null);
  const [stopping, setStopping] = useState<AppUser | null>(null);
  const [locked, setLocked] = useState<ReadonlySet<string>>(new Set());
  const [reloadToken, setReloadToken] = useState(0);

  /** Asks for a fresh list; the effect below does the actual fetching. */
  const reload = useCallback(() => setReloadToken((n) => n + 1), []);

  useEffect(() => {
    // `cancelled` drops a response that arrives after the user already changed
    // the filter, so a slow call can never overwrite newer data.
    let cancelled = false;
    void (async () => {
      const [result, candidates] = await Promise.all([tryCall('users:list', { includeInactive }), tryCall('auth:candidates')]);
      if (cancelled) return;
      if (candidates.ok) setLocked(new Set(candidates.data.filter((c) => c.locked).map((c) => c.id)));
      if (result.ok) {
        setUsers(result.data);
        setError(null);
      } else {
        setUsers([]);
        setError(t(result.error.messageKey));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [includeInactive, reloadToken, t]);

  const toggleActive = async (user: AppUser): Promise<void> => {
    const result = await tryCall('users:update', { id: user.id, active: !user.active });
    if (result.ok) {
      toast('ok', t('app.saved'));
      reload();
    } else {
      toast('error', t(result.error.messageKey));
    }
  };

  const changeRole = async (user: AppUser, role: Role): Promise<void> => {
    const result = await tryCall('users:update', { id: user.id, role });
    if (result.ok) {
      toast('ok', t('app.saved'));
      reload();
    } else {
      toast('error', t(result.error.messageKey));
    }
  };

  if (users === null) return <Spinner label={t('app.loading')} />;

  return (
    <div className="stack">
      <div className="row-between wrap">
        <h1>{t('users.title')}</h1>
        <div className="row">
          <label className="row small muted">
            <input
              type="checkbox"
              checked={includeInactive}
              onChange={(e) => setIncludeInactive(e.target.checked)}
            />
            {t('users.showInactive')}
          </label>
          <Button variant="primary" onClick={() => setAdding(true)}>
            {t('users.add')}
          </Button>
        </div>
      </div>

      {error !== null && <Banner tone="danger">{error}</Banner>}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('users.name')}</th>
              <th>{t('users.role')}</th>
              <th>{t('users.status')}</th>
              <th>{t('users.lastLogin')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>
                  <strong>{u.name}</strong>
                  {u.id === session?.userId && (
                    <span className="xs muted"> ({t('users.you')})</span>
                  )}
                </td>
                <td style={{ minWidth: 160 }}>
                  <Select<Role>
                    value={u.role}
                    onChange={(role) => void changeRole(u, role)}
                    options={ROLES.map((r) => ({ value: r, label: t(`users.role_${r}`) }))}
                  />
                </td>
                <td>
                  {u.active ? <Badge tone="ok">{t('users.active')}</Badge> : <Badge tone="danger">{t('users.inactive')}</Badge>}
                </td>
                <td className="small muted">{formatDateTime(u.lastLoginAt, fmt)}</td>
                <td>
                  <div className="row">
                    <Button size="sm" onClick={() => setPinTarget(u)}>
                      {t('users.changePin')}
                    </Button>
                    {u.id !== session?.userId && (
                      <Button size="sm" variant="ghost" onClick={() => (u.active ? setStopping(u) : void toggleActive(u))}>
                        {u.active ? t('users.deactivate') : t('users.activate')}
                      </Button>
                    )}
                    {locked.has(u.id) && <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        const result = await tryCall('auth:unlock', { userId: u.id });
                        toast(result.ok ? 'ok' : 'error', t(result.ok ? 'app.saved' : result.error.messageKey));
                        reload();
                      }}
                    >
                      {t('users.unlock')}
                    </Button>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Card title={t('users.role')}>
        <div className="stack-sm">
          {ROLES.map((r) => (
            <div key={r} className="row" style={{ alignItems: 'flex-start' }}>
              <Badge tone={r === 'owner' ? 'primary' : r === 'manager' ? 'default' : 'default'}>
                {t(`users.role_${r}`)}
              </Badge>
              <span className="small muted grow">{t(`users.roleHint.${r}`)}</span>
              <span className="xs faint nowrap">
                {t('users.maxDiscount', { percent: DEFAULT_ROLE_LIMITS[r].maxDiscountBp / 100 })}
              </span>
            </div>
          ))}
        </div>
      </Card>

      {adding && (
        <AddUserModal
          onClose={() => setAdding(false)}
          onCreated={() => {
            setAdding(false);
            reload();
          }}
        />
      )}

      {stopping !== null && (
        <ConfirmModal title={t('users.deactivate')} message={t('users.stopConfirm', { name: stopping.name })} confirmLabel={t('users.deactivate')} danger onConfirm={() => { void toggleActive(stopping); setStopping(null); }} onClose={() => setStopping(null)} />
      )}

      {pinTarget !== null && (
        <ChangePinModal user={pinTarget} onClose={() => setPinTarget(null)} />
      )}
    </div>
  );
}

function AddUserModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }): ReactNode {
  const { t } = useTranslation();
  const toast = useAppStore((s) => s.toast);
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('cashier');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pinKey = pin === '' ? null : validatePinClientSide(pin);
  const ready = name.trim().length >= 2 && pin !== '' && pinKey === null;

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const result = await tryCall('users:create', { name: name.trim(), role, pin });
    setBusy(false);
    if (result.ok) {
      toast('ok', t('app.saved'));
      onCreated();
    } else {
      setError(t(result.error.messageKey));
    }
  };

  return (
    <Modal
      title={t('users.add')}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t('app.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!ready || busy}>
            {busy ? t('app.saving') : t('app.save')}
          </Button>
        </>
      }
    >
      <div className="stack">
        <Field label={t('users.name')} required id="newName">
          <TextInput id="newName" value={name} onChange={setName} maxLength={40} autoFocus />
        </Field>
        <Field label={t('users.role')} hint={t(`users.roleHint.${role}`)} id="newRole">
          <Select<Role>
            id="newRole"
            value={role}
            onChange={setRole}
            options={ROLES.map((r) => ({ value: r, label: t(`users.role_${r}`) }))}
          />
        </Field>
        <Field label={t('login.pin')} required error={pinKey === null ? null : t(pinKey)} id="newPin">
          <TextInput
            id="newPin"
            type="password"
            inputMode="numeric"
            value={pin}
            onChange={(v) => setPin(v.replace(/\D/g, '').slice(0, 8))}
            invalid={pinKey !== null}
          />
        </Field>
        {error !== null && <Banner tone="danger">{error}</Banner>}
      </div>
    </Modal>
  );
}

function ChangePinModal({ user, onClose }: { user: AppUser; onClose: () => void }): ReactNode {
  const { t } = useTranslation();
  const toast = useAppStore((s) => s.toast);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pinKey = pin === '' ? null : validatePinClientSide(pin);

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const result = await tryCall('users:changePin', { userId: user.id, newPin: pin });
    setBusy(false);
    if (result.ok) {
      toast('ok', t('app.saved'));
      onClose();
    } else {
      setError(t(result.error.messageKey));
    }
  };

  return (
    <Modal
      title={`${t('users.changePin')} — ${user.name}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t('app.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={pin === '' || pinKey !== null || busy}>
            {busy ? t('app.saving') : t('app.save')}
          </Button>
        </>
      }
    >
      <div className="stack">
        <Field label={t('users.newPin')} required error={pinKey === null ? null : t(pinKey)} id="pinNew">
          <TextInput
            id="pinNew"
            type="password"
            inputMode="numeric"
            value={pin}
            onChange={(v) => setPin(v.replace(/\D/g, '').slice(0, 8))}
            invalid={pinKey !== null}
            autoFocus
          />
        </Field>
        {error !== null && <Banner tone="danger">{error}</Banner>}
      </div>
    </Modal>
  );
}
