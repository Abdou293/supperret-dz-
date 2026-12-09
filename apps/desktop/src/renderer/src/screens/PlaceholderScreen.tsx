import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '../components/ui.jsx';

/** A screen that exists in the navigation but lands in a later milestone. */
export function PlaceholderScreen({ titleKey, milestone }: { titleKey: string; milestone: string }): ReactNode {
  const { t } = useTranslation();
  return (
    <div className="stack">
      <h1>{t(titleKey)}</h1>
      <Card>
        <p className="muted">{t('home.comingSoon')}</p>
        <p className="small faint mono" style={{ marginBlockStart: 'var(--s-2)' }}>
          {milestone}
        </p>
      </Card>
    </div>
  );
}
