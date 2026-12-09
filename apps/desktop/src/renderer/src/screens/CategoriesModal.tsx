import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Category } from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { useAppStore, usePermission } from '../store/app.store.js';
import { Banner, Button, ConfirmModal, Field, Modal, Spinner, TextInput } from '../components/ui.jsx';

/** Create, rename and delete categories. Deleting never deletes products: they become uncategorised. */
export function CategoriesModal({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }): ReactNode {
  const { t } = useTranslation();
  const toast = useAppStore((s) => s.toast);
  const canEdit = usePermission('product.edit');

  const [items, setItems] = useState<Category[] | null>(null);
  const [editing, setEditing] = useState<{ id?: string; nameAr: string; nameFr: string } | null>(null);
  const [deleting, setDeleting] = useState<Category | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [token, setToken] = useState(0);
  const load = (): void => setToken((n) => n + 1);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await tryCall('categories:list');
      if (cancelled) return;
      if (result.ok) setItems(result.data);
      else setError(t(result.error.messageKey));
    })();
    return () => {
      cancelled = true;
    };
  }, [token, t]);

  const save = async (): Promise<void> => {
    if (editing === null) return;
    setError(null);
    setBusy(true);
    try {
      const result = await tryCall('categories:save', {
        ...(editing.id !== undefined ? { id: editing.id } : {}),
        nameAr: editing.nameAr.trim(),
        nameFr: editing.nameFr.trim() === '' ? null : editing.nameFr.trim(),
      });
      if (result.ok) {
        setEditing(null);
        toast('ok', t('app.saved'));
        load();
        onChanged();
      } else {
        setError(t(result.error.messageKey));
      }
    } finally {
      setBusy(false);
    }
  };

  const remove = async (): Promise<void> => {
    if (deleting === null) return;
    setBusy(true);
    try {
      const result = await tryCall('categories:delete', { id: deleting.id });
      if (result.ok) {
        toast('ok', t('categories.deleted'));
        setDeleting(null);
        load();
        onChanged();
      } else {
        setError(t(result.error.messageKey));
        setDeleting(null);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Modal
        title={t('categories.title')}
        onClose={onClose}
        footer={
          <>
            {canEdit && (
              <Button variant="primary" onClick={() => setEditing({ nameAr: '', nameFr: '' })}>
                + {t('categories.add')}
              </Button>
            )}
            <Button onClick={onClose}>{t('app.close')}</Button>
          </>
        }
      >
        <div className="stack">
          {error !== null && <Banner tone="danger">{error}</Banner>}
          {items === null ? (
            <Spinner label={t('app.loading')} />
          ) : items.length === 0 ? (
            <p className="muted">{t('categories.empty')}</p>
          ) : (
            <div className="table-wrap scroll-y">
              <table className="table">
                <tbody>
                  {items.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <strong>{c.nameAr}</strong>
                        {c.nameFr !== null && <div className="small muted">{c.nameFr}</div>}
                      </td>
                      <td className="small muted">{t('categories.products', { count: c.productCount })}</td>
                      <td>
                        {canEdit && (
                          <div className="row">
                            <Button size="sm" onClick={() => setEditing({ id: c.id, nameAr: c.nameAr, nameFr: c.nameFr ?? '' })}>
                              {t('app.edit')}
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setDeleting(c)}>
                              {t('app.delete')}
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Modal>

      {editing !== null && (
        <Modal
          title={editing.id === undefined ? t('categories.add') : t('app.edit')}
          onClose={() => setEditing(null)}
          footer={
            <>
              <Button onClick={() => setEditing(null)} disabled={busy}>
                {t('app.cancel')}
              </Button>
              <Button variant="primary" onClick={() => void save()} disabled={busy || editing.nameAr.trim() === ''}>
                {t('app.save')}
              </Button>
            </>
          }
        >
          <div className="stack">
            <Field label={t('categories.nameAr')} required id="c-ar">
              <TextInput id="c-ar" value={editing.nameAr} onChange={(v) => setEditing({ ...editing, nameAr: v })} autoFocus maxLength={60} />
            </Field>
            <Field label={t('categories.nameFr')} id="c-fr">
              <TextInput id="c-fr" value={editing.nameFr} onChange={(v) => setEditing({ ...editing, nameFr: v })} maxLength={60} />
            </Field>
          </div>
        </Modal>
      )}

      {deleting !== null && (
        <ConfirmModal
          title={t('app.delete')}
          message={t('categories.deleteConfirm', { name: deleting.nameAr })}
          confirmLabel={t('app.delete')}
          danger
          busy={busy}
          onConfirm={() => void remove()}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
}
