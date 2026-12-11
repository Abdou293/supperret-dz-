import type { ReactNode } from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { tryCall } from '../lib/api.js';
import { useAppStore, usePermission } from '../store/app.store.js';
import { Button, Card, ConfirmModal } from '../components/ui.jsx';

/** Permanent strip shown on every screen while the demo shop is open. */
export function DemoBar(): ReactNode {
  const { t } = useTranslation();
  const canLeave = usePermission('settings.edit');
  const [asking, setAsking] = useState(false);
  return (
    <div className="demo-bar" role="status" data-testid="demo-bar">
      <strong>DEMO</strong>
      <span>{t('demo.bar')}</span>
      {canLeave && <Button size="sm" onClick={() => setAsking(true)}>{t('demo.leave')}</Button>}
      {asking && <ConfirmModal title={t('demo.leave')} message={t('demo.leaveWarning')} confirmLabel={t('demo.leave')} onConfirm={() => void tryCall('demo:set', { on: false })} onClose={() => setAsking(false)} />}
    </div>
  );
}

/** Settings card: open the demo shop (fake data, separate database) for showing the product. */
export function DemoPanel(): ReactNode {
  const { t } = useTranslation();
  const demo = useAppStore((s) => s.demo);
  const canEdit = usePermission('settings.edit');
  const [asking, setAsking] = useState(false);
  if (demo || !canEdit) return null;
  return (
    <Card title={t('demo.title')}>
      <p className="muted small">{t('demo.help')}</p>
      <Button onClick={() => setAsking(true)}>{t('demo.enter')}</Button>
      {asking && <ConfirmModal title={t('demo.enter')} message={t('demo.enterWarning')} confirmLabel={t('demo.enter')} onConfirm={() => void tryCall('demo:set', { on: true })} onClose={() => setAsking(false)} />}
    </Card>
  );
}
