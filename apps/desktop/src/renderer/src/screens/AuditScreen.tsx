import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuditEntry } from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { auditDetails } from '../lib/audit-details.js';
import { splitReason } from '../lib/catalog.js';
import { useFormatContext } from '../store/app.store.js';
import { formatDateTime } from '../lib/format.js';
import { Badge, Banner, Button, Spinner } from '../components/ui.jsx';

/**
 * The audit log viewer, for the owner.
 *
 * Entries cannot be edited or deleted anywhere in the system (database
 * triggers enforce it), so this screen is a true record of who did what.
 */

const FILTERS = [
  { key: 'all', prefix: undefined, labelKey: 'audit.filterAll' },
  { key: 'auth', prefix: 'auth.', labelKey: 'audit.filterAuth' },
  { key: 'sales', prefix: 'sale.', labelKey: 'audit.filterSales' },
  { key: 'stock', prefix: 'stock.', labelKey: 'audit.filterStock' },
  { key: 'system', prefix: 'system.', labelKey: 'audit.filterSystem' },
] as const;

const PAGE_SIZE = 50;

export function AuditScreen(): ReactNode {
  const { t, i18n } = useTranslation();
  const fmt = useFormatContext();
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [total, setTotal] = useState(0);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['key']>('all');
  const [page, setPage] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // `cancelled` drops a response for a filter/page the user has already left.
    let cancelled = false;
    void (async () => {
      const prefix = FILTERS.find((f) => f.key === filter)?.prefix;
      const query = {
        ...(prefix === undefined ? {} : { actionPrefix: prefix }),
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      };
      const [list, count] = await Promise.all([
        tryCall('audit:list', query),
        tryCall('audit:count', prefix === undefined ? {} : { actionPrefix: prefix }),
      ]);
      if (cancelled) return;
      if (list.ok) {
        setEntries(list.data);
        setError(null);
      } else {
        setEntries([]);
        setError(t(list.error.messageKey));
      }
      setTotal(count.ok ? count.data : 0);
    })();
    return () => {
      cancelled = true;
    };
  }, [filter, page, t]);

  const actionLabel = (action: string): string => {
    const key = `audit.actions.${action}`;
    const translated = t(key);
    return translated === key ? action : translated;
  };

  /** Stock reasons are stored as codes ("lost"); show them in words. */
  const reasonLabel = (reason: string): string => {
    const { code, note } = splitReason(reason);
    if (code === null) return '';
    const word = t(`stock.adjReason.${code}`, { defaultValue: t(`stock.wasteReason.${code}`, { defaultValue: t(`stock.systemReason.${code}`, { defaultValue: code }) }) });
    return note === null ? word : `${word}: ${note}`;
  };

  const tone = (action: string): 'default' | 'danger' | 'warn' | 'ok' => {
    if (action.includes('failed') || action.includes('locked') || action.includes('problem')) return 'danger';
    if (action.startsWith('sale.void') || action.startsWith('stock.waste') || action.includes('deleted')) return 'danger';
    if (action.startsWith('sale.discount') || action.includes('adjusted') || action.includes('override')) return 'warn';
    if (action === 'auth.login' || action.includes('created')) return 'ok';
    return 'default';
  };

  if (entries === null) return <Spinner label={t('app.loading')} />;

  const lastPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);

  return (
    <div className="stack screen-fill">
      <div>
        <h1>{t('audit.title')}</h1>
        <p className="muted">{t('audit.subtitle')}</p>
      </div>

      {error !== null && <Banner tone="danger">{error}</Banner>}

      <div className="row wrap">
        {FILTERS.map((f) => (
          <Button
            key={f.key}
            size="sm"
            variant={filter === f.key ? 'primary' : 'ghost'}
            onClick={() => {
              setFilter(f.key);
              setPage(0);
            }}
          >
            {t(f.labelKey)}
          </Button>
        ))}
      </div>

      {entries.length === 0 ? (
        <Banner>{t('audit.empty')}</Banner>
      ) : (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: 150 }}>{t('audit.time')}</th>
                  <th style={{ width: 140 }}>{t('audit.user')}</th>
                  <th style={{ width: 200 }}>{t('audit.action')}</th>
                  <th>{t('audit.details')}</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <tr key={e.id}>
                    <td className="small nowrap tabular">{formatDateTime(e.createdAt, fmt)}</td>
                    <td className="small">{e.userName ?? '—'}</td>
                    <td>
                      <Badge tone={tone(e.action)}>{actionLabel(e.action)}</Badge>
                    </td>
                    <td className="small muted">
                      {e.reason !== null && (
                        <div>
                          <strong>{t('audit.reason')}:</strong> {reasonLabel(e.reason)}
                        </div>
                      )}
                      {e.metadata !== null && (
                        <span>{auditDetails(e.metadata, t, fmt, i18n.dir() === 'rtl').join(' · ')}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {lastPage > 0 && (
            <div className="row" style={{ justifyContent: 'center' }}>
              <Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                {t('products.prev')}
              </Button>
              <span className="small muted tabular">
                {page + 1} / {lastPage + 1}
              </span>
              <Button size="sm" variant="ghost" disabled={page >= lastPage} onClick={() => setPage((p) => p + 1)}>
                {t('products.next')}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
