import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BackupInfo } from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { formatDateTime } from '../lib/format.js';
import { useAppStore, useFormatContext, usePermission } from '../store/app.store.js';
import { Badge, Banner, Button, Card, ConfirmModal, Modal } from '../components/ui.jsx';

/** Backups: make one, keep a copy on a USB stick, and restore (owner only, applied after a restart). */
export function BackupPanel(): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const toast = useAppStore((s) => s.toast);
  const canRestore = usePermission('backup.restore');
  const [list, setList] = useState<BackupInfo[] | null>(null);
  const [token, setToken] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ fileName: string | null } | null>(null);
  const [restart, setRestart] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('backup:list');
      if (!cancelled && r.ok) setList(r.data);
    })();
    return () => { cancelled = true; };
  }, [token]);

  const make = async (): Promise<void> => {
    setBusy(true);
    const r = await tryCall('backup:create');
    setBusy(false);
    if (r.ok) { toast('ok', t('backup.created')); setToken((n) => n + 1); } else toast('error', t(r.error.messageKey));
  };
  const copyOut = async (fileName: string): Promise<void> => {
    const r = await tryCall('backup:export', { fileName });
    if (!r.ok) toast('error', t(r.error.messageKey));
    else if (r.data.saved) toast('ok', t('backup.copied', { name: r.data.fileName ?? '' }));
  };
  const doRestore = async (): Promise<void> => {
    if (confirm === null) return;
    setBusy(true);
    const r = await tryCall('backup:restore', { fileName: confirm.fileName });
    setBusy(false);
    setConfirm(null);
    if (!r.ok) toast('error', t(r.error.messageKey));
    else if (r.data.staged) setRestart(r.data.storeName ?? '');
  };

  return (
    <Card title={t('backup.title')}>
      <p className="muted small">{t('backup.help')}</p>
      <div className="row wrap" style={{ marginBlock: 'var(--s-3)' }}>
        <Button variant="primary" disabled={busy} onClick={() => void make()}>{t('backup.now')}</Button>
        {canRestore && <Button disabled={busy} onClick={() => setConfirm({ fileName: null })}>{t('backup.restoreFromFile')}</Button>}
      </div>
      {list !== null && list.length === 0 && <Banner tone="warn">{t('backup.none')}</Banner>}
      {list !== null && list.length > 0 && (
        <div className="table-wrap" style={{ maxHeight: 260, overflow: 'auto' }}>
          <table className="table" data-testid="backup-list">
            <tbody>
              {list.map((b) => (
                <tr key={b.fileName}>
                  <td className="small">{formatDateTime(b.createdAt, fmt)}</td>
                  <td><Badge tone={b.kind === 'manual' ? 'ok' : 'default'}>{t(`backup.kind.${b.kind}`)}</Badge></td>
                  <td className="small muted">{(b.sizeBytes / 1_048_576).toFixed(1)} MB</td>
                  <td className="num">
                    <div className="row">
                      <Button size="sm" onClick={() => void copyOut(b.fileName)}>{t('backup.copyOut')}</Button>
                      {canRestore && <Button size="sm" variant="danger" onClick={() => setConfirm({ fileName: b.fileName })}>{t('backup.restore')}</Button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {confirm !== null && (
        <ConfirmModal title={t('backup.restore')} message={t('backup.restoreWarning')} confirmLabel={t('backup.restore')} danger busy={busy} onConfirm={() => void doRestore()} onClose={() => setConfirm(null)} />
      )}
      {restart !== null && (
        <Modal title={t('backup.stagedTitle')} onClose={() => setRestart(null)} footer={<Button variant="primary" onClick={() => void tryCall('backup:restart')}>{t('backup.restartNow')}</Button>}>
          <p>{t('backup.stagedBody', { store: restart })}</p>
        </Modal>
      )}
    </Card>
  );
}
