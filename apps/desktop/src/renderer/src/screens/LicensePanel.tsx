import type { ReactNode } from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { tryCall } from '../lib/api.js';
import { formatDate } from '../lib/format.js';
import { useAppStore, useFormatContext, usePermission } from '../store/app.store.js';
import { Badge, Banner, Button, Card } from '../components/ui.jsx';

/** Licence: shows the state, the Machine ID to send us, and activates a licence from a file or pasted text. */
export function LicensePanel(): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const license = useAppStore((s) => s.license);
  const toast = useAppStore((s) => s.toast);
  const canEdit = usePermission('settings.edit');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const apply = async (fromFile: boolean): Promise<void> => {
    setError(null);
    const r = await tryCall('license:apply', { text: fromFile ? null : text });
    if (!r.ok) { setError(t(r.error.messageKey)); return; }
    if (r.data.applied) { setText(''); toast('ok', t('license.activated')); }
  };

  return (
    <Card title={t('license.title')}>
      <div className="row wrap" style={{ marginBlockEnd: 'var(--s-3)' }}>
        {license.state === 'licensed' && <Badge tone="ok">{t('license.licensed')}</Badge>}
        {license.state === 'trial' && <Badge tone="warn">{t('license.trialDaysLeft', { count: license.trialDaysLeft ?? 0 })}</Badge>}
        {license.state === 'expired' && <Badge tone="danger">{t('license.expired')}</Badge>}
        {license.state === 'invalid' && <Badge tone="danger">{t('license.invalid')}</Badge>}
        {license.storeName !== null && <span>{license.storeName}</span>}
      </div>
      {license.state === 'invalid' && license.invalidReason !== null && <Banner tone="danger">{t(`license.error.${license.invalidReason}`)}</Banner>}
      {license.state === 'licensed' && (
        <p className="small">
          {license.syncActive ? t('license.syncExpires', { date: formatDate(license.syncExpiresOn, fmt) }) : t('license.syncOff')}
        </p>
      )}
      <div className="stack-sm">
        <strong>{t('license.machineId')}</strong>
        <div className="row wrap">
          <code className="mono" data-testid="machine-id" style={{ userSelect: 'text', fontSize: '1.1rem' }}>{license.machineId || '—'}</code>
          <Button size="sm" onClick={() => { void navigator.clipboard?.writeText(license.machineId); toast('ok', t('license.copied')); }}>{t('license.copy')}</Button>
        </div>
        <p className="muted small">{t('license.machineIdHint')}</p>
      </div>
      {canEdit && (
        <div className="stack-sm" style={{ marginBlockStart: 'var(--s-4)' }}>
          <strong>{t('license.activate')}</strong>
          <textarea className="input mono" rows={4} dir="ltr" value={text} placeholder="GPOS1.…" onChange={(e) => setText(e.target.value)} data-testid="license-text" />
          {error !== null && <Banner tone="danger">{error}</Banner>}
          <div className="row">
            <Button variant="primary" disabled={text.trim() === ''} onClick={() => void apply(false)}>{t('license.activateButton')}</Button>
            <Button onClick={() => void apply(true)}>{t('license.chooseFile')}</Button>
          </div>
        </div>
      )}
    </Card>
  );
}
