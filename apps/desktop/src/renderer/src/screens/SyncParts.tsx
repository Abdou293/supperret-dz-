import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { tryCall } from '../lib/api.js';
import { useAppStore, usePermission } from '../store/app.store.js';
import { Badge, Banner, Button, Card, Field, TextInput } from '../components/ui.jsx';

/** Settings → cloud sync: link this PC with a code from the vendor, see the queue, sync now, disconnect. */
export function SyncPanel(): ReactNode {
  const { t } = useTranslation();
  const sync = useAppStore((s) => s.sync);
  const refreshSync = useAppStore((s) => s.refreshSync);
  const toast = useAppStore((s) => s.toast);
  const canEdit = usePermission('settings.edit');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const link = async (): Promise<void> => {
    setBusy(true); setError(null);
    const r = await tryCall('sync:enroll', { code });
    if (!r.ok) { setError(t(r.error.messageKey)); setBusy(false); return; }
    setCode('');
    await tryCall('sync:run');
    await refreshSync();
    setBusy(false);
    toast('ok', t('sync.linked'));
  };
  const runNow = async (): Promise<void> => {
    setBusy(true);
    const r = await tryCall('sync:run');
    await refreshSync();
    setBusy(false);
    if (r.ok && r.data.error !== null) toast('warn', t('sync.error.offline'));
    else toast('ok', t('sync.done'));
  };
  const unlink = async (): Promise<void> => {
    if (!window.confirm(t('sync.confirmDisconnect'))) return;
    await tryCall('sync:disconnect');
    await refreshSync();
  };

  return (
    <Card title={t('sync.title')}>
      <p className="muted">{t('sync.intro')}</p>
      {sync.enabled ? (
        <>
          <div className="row wrap" style={{ marginBlockEnd: 'var(--s-3)' }}>
            <Badge tone="ok">{t('sync.on')}</Badge>
            <Badge tone={sync.pendingCount > 0 ? 'warn' : 'ok'}>{t('sync.pending', { count: sync.pendingCount })}</Badge>
            {sync.failedCount > 0 && <Badge tone="danger">{t('sync.parked', { count: sync.failedCount })}</Badge>}
            {sync.lastSyncAt !== null && <span className="muted">{t('sync.lastOk', { at: new Date(sync.lastSyncAt).toLocaleString() })}</span>}
          </div>
          {sync.lastError !== null && <Banner tone="warn">{t('sync.error.offline')}</Banner>}
          {canEdit && (
            <div className="row wrap">
              <Button variant="primary" onClick={() => void runNow()} disabled={busy || sync.syncing}>{t('sync.now')}</Button>
              <Button variant="danger" onClick={() => void unlink()}>{t('sync.disconnect')}</Button>
            </div>
          )}
        </>
      ) : canEdit ? (
        <>
          <Field label={t('sync.codeLabel')} hint={t('sync.codeHint')} error={error}>
            <TextInput value={code} onChange={setCode} placeholder="XXXX-XXXX-XXXX" />
          </Field>
          <Button variant="primary" onClick={() => void link()} disabled={busy || code.trim().length < 6}>{t('sync.link')}</Button>
        </>
      ) : null}
    </Card>
  );
}

/** First-run alternative: this PC is an EXTRA till of a shop that already exists (data comes from the cloud). */
export function JoinStore({ onBack }: { onBack: () => void }): ReactNode {
  const { t } = useTranslation();
  const bootstrap = useAppStore((s) => s.bootstrap);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [users, setUsers] = useState<{ id: string; name: string; role: string }[] | null>(null);
  const [pins, setPins] = useState<Record<string, string>>({});

  useEffect(() => { void (async () => { if (users !== null) await bootstrap(); })(); }, [users, bootstrap]);

  const join = async (): Promise<void> => {
    setBusy(true); setError(null);
    const e = await tryCall('sync:enroll', { code });
    if (!e.ok) { setError(t(e.error.messageKey)); setBusy(false); return; }
    const r = await tryCall('sync:run');
    if (!r.ok || r.data.error !== null) { setError(t('sync.error.offline')); setBusy(false); return; }
    const list = await tryCall('sync:pendingUsers');
    setBusy(false);
    if (list.ok) setUsers(list.data);
  };
  const savePin = async (id: string): Promise<void> => {
    const r = await tryCall('sync:setPin', { userId: id, pin: pins[id] ?? '' });
    if (!r.ok) { setError(t(r.error.messageKey)); return; }
    setError(null);
    setUsers((u) => (u ?? []).filter((x) => x.id !== id));
  };

  return (
    <div className="screen-center">
      <div className="panel panel-wide">
        <h1>{t('sync.join.title')}</h1>
        {users === null ? (
          <>
            <p className="muted">{t('sync.join.intro')}</p>
            <Field label={t('sync.codeLabel')} error={error}>
              <TextInput value={code} onChange={setCode} placeholder="XXXX-XXXX-XXXX" />
            </Field>
            <div className="row wrap">
              <Button variant="primary" onClick={() => void join()} disabled={busy || code.trim().length < 6}>{t('sync.join.go')}</Button>
              <Button variant="ghost" onClick={onBack}>{t('sync.join.back')}</Button>
            </div>
          </>
        ) : (
          <>
            <p className="muted">{t('sync.join.pins')}</p>
            {error !== null && <Banner tone="danger">{error}</Banner>}
            {users.map((u) => (
              <div key={u.id} className="row wrap" style={{ marginBlockEnd: 'var(--s-2)' }}>
                <b>{u.name}</b>
                <TextInput value={pins[u.id] ?? ''} onChange={(v) => setPins((p) => ({ ...p, [u.id]: v }))} placeholder="PIN" />
                <Button variant="primary" onClick={() => void savePin(u.id)} disabled={(pins[u.id] ?? '').length < 4}>{t('sync.join.setPin')}</Button>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
