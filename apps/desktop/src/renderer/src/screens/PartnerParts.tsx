import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { LedgerEntryView } from '@grocerypos/shared';
import { formatDateTime, formatMoney } from '../lib/format.js';
import { useFormatContext } from '../store/app.store.js';
import { parseMoney } from '@grocerypos/shared';

/** Money typed by the user -> centimes (positive), or null. */
export function typedMoney(text: string): number | null {
  const v = parseMoney(text);
  return v === null || v <= 0 ? null : v;
}

/** The statement table shared by customers and suppliers: every entry with the running balance. */
export function LedgerTable({ entries }: { entries: LedgerEntryView[] }): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  if (entries.length === 0) return <p className="muted">{t('partners.noEntries')}</p>;
  return (
    <div className="table-wrap" style={{ maxHeight: 280, overflow: 'auto' }}>
      <table className="table">
        <thead>
          <tr>
            <th>{t('partners.date')}</th>
            <th>{t('partners.type')}</th>
            <th className="num">{t('partners.amount')}</th>
            <th className="num">{t('partners.balance')}</th>
          </tr>
        </thead>
        <tbody>
          {[...entries].reverse().map((e) => (
            <tr key={e.id}>
              <td className="small">{formatDateTime(e.occurredAt, fmt)}</td>
              <td>
                {t(`partners.entry.${e.type}`, { defaultValue: e.type })}
                {e.note !== null && <div className="xs muted">{e.note}</div>}
              </td>
              <td className="num">{formatMoney(e.amountCentimes, fmt)}</td>
              <td className="num">{formatMoney(e.balanceAfterCentimes, fmt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
