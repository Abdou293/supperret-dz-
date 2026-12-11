import type { ReactNode } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Role } from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { useAppStore } from '../store/app.store.js';
import type { LoginCandidate } from '../../../preload/api.js';
import { Avatar, Badge, Banner, Button, LanguageSwitch, Spinner } from '../components/ui.jsx';
import { PinPad } from '../components/PinPad.jsx';

/**
 * The login screen: pick a user, type a PIN.
 *
 * Two steps on purpose. Shops have 2–5 staff; picking a face is faster than
 * typing a name, and it means the PIN is the only secret the cashier handles.
 */
export function LoginScreen(): ReactNode {
  const { t } = useTranslation();
  const store = useAppStore((s) => s.store);
  const license = useAppStore((s) => s.license);
  const demo = useAppStore((s) => s.demo);
  const setSession = useAppStore((s) => s.setSession);

  const [candidates, setCandidates] = useState<LoginCandidate[] | null>(null);
  const [selected, setSelected] = useState<LoginCandidate | null>(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attemptsLeft, setAttemptsLeft] = useState<number | null>(null);

  useEffect(() => {
    void (async () => {
      const result = await tryCall('auth:candidates');
      setCandidates(result.ok ? result.data : []);
      if (result.ok && result.data.length === 1) setSelected(result.data[0] ?? null);
    })();
  }, []);

  const roleLabel = (role: string): string => t(`users.role_${role as Role}`);

  const submit = useCallback(async () => {
    if (selected === null || pin.length < 4 || busy) return;
    setBusy(true);
    setError(null);

    const result = await tryCall('auth:login', { userId: selected.id, pin });
    setBusy(false);
    setPin('');

    if (!result.ok) {
      setError(t(result.error.messageKey));
      return;
    }
    if (result.data.ok) {
      setSession(result.data.session);
      return;
    }

    setAttemptsLeft(result.data.attemptsLeft);
    if (result.data.reason === 'locked') {
      const until = result.data.lockedUntil;
      const minutes =
        until === null ? 5 : Math.max(1, Math.ceil((Date.parse(until) - Date.now()) / 60_000));
      setError(`${t('login.locked')} — ${t('login.lockedUntil', { minutes })}`);
      // Refresh the lock badges.
      const refreshed = await tryCall('auth:candidates');
      if (refreshed.ok) setCandidates(refreshed.data);
    } else if (result.data.reason === 'inactive') {
      setError(t('login.inactive'));
    } else if (result.data.reason === 'not_found') {
      setError(t('login.notFound'));
    } else {
      setError(t('login.wrongPin'));
    }
  }, [selected, pin, busy, t, setSession]);

  if (candidates === null) {
    return (
      <div className="screen-center">
        <Spinner label={t('app.loading')} />
      </div>
    );
  }

  return (
    <div className="screen-center">
      <div className="panel">
        <div className="row-between" style={{ marginBlockEnd: 'var(--s-6)' }}>
          <div>
            <h1>{store?.name ?? t('app.name')}</h1>
            <p className="muted">{selected === null ? t('login.title') : t('login.subtitle')}</p>
          </div>
          <LanguageSwitch />
        </div>

        {demo && <Banner tone="warn">{t('demo.loginHint')}</Banner>}
        {license.readOnly && (
          <div style={{ marginBlockEnd: 'var(--s-5)' }}>
            <Banner tone="danger">{t('license.readOnlyBanner')}</Banner>
          </div>
        )}
        {license.state === 'trial' && license.trialDaysLeft !== null && (
          <div style={{ marginBlockEnd: 'var(--s-5)' }}>
            <Banner tone="warn">{t('license.trialDaysLeft', { count: license.trialDaysLeft })}</Banner>
          </div>
        )}

        {candidates.length === 0 ? (
          <Banner tone="warn">{t('login.noUsers')}</Banner>
        ) : selected === null ? (
          <div className="user-grid">
            {candidates.map((u) => (
              <button
                key={u.id}
                type="button"
                className="user-tile"
                disabled={u.locked}
                onClick={() => {
                  setSelected(u);
                  setError(null);
                  setPin('');
                }}
              >
                <Avatar name={u.name} />
                <strong>{u.name}</strong>
                <span className="xs muted">{roleLabel(u.role)}</span>
                {u.locked && <Badge tone="danger">{t('login.locked')}</Badge>}
              </button>
            ))}
          </div>
        ) : (
          <div className="stack">
            <div className="row" style={{ justifyContent: 'center', gap: 'var(--s-3)' }}>
              <Avatar name={selected.name} />
              <div>
                <strong className="big">{selected.name}</strong>
                <div className="xs muted">{roleLabel(selected.role)}</div>
              </div>
            </div>

            <PinPad value={pin} onChange={setPin} onSubmit={() => void submit()} busy={busy} />

            {error !== null && <Banner tone="danger">{error}</Banner>}
            {error === null && attemptsLeft !== null && attemptsLeft > 0 && (
              <p className="small muted" style={{ textAlign: 'center' }}>
                {t('login.attemptsLeft', { count: attemptsLeft })}
              </p>
            )}

            {candidates.length > 1 && (
              <Button
                variant="ghost"
                block
                onClick={() => {
                  setSelected(null);
                  setPin('');
                  setError(null);
                  setAttemptsLeft(null);
                }}
              >
                {t('login.changeUser')}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
