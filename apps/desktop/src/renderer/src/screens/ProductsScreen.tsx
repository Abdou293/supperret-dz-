import type { ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Category, ProductFilter, ProductListItem, ProductPage, ProductSort } from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { displayName, otherName } from '../lib/catalog.js';
import { formatInteger, formatMoney, formatQty } from '../lib/format.js';
import { useAppStore, useFormatContext, usePermission } from '../store/app.store.js';
import { ActionMenu, Badge, Banner, Button, ConfirmModal, Select, Spinner } from '../components/ui.jsx';
import { ProductEditor } from './ProductEditor.jsx';
import { CategoriesModal } from './CategoriesModal.jsx';
import { ImportWizard } from './ImportWizard.jsx';
import { LabelModal } from './PrintModals.jsx';
import { StockCardModal, StockOpModal, type StockOp } from './StockModals.jsx';

const PAGE_SIZE = 50;

type StockFilter = NonNullable<ProductFilter['stock']>;
type StatusFilter = NonNullable<ProductFilter['status']>;

/**
 * The product catalogue (§4.4).
 *
 * The search box queries the main process on every pause in typing (150 ms
 * debounce); at 20 000 products the indexed search answers in about 10 ms, so
 * the list feels live. Stale answers are dropped, never shown.
 */
export function ProductsScreen(): ReactNode {
  const { t } = useTranslation();
  const fmt = useFormatContext();
  const language = useAppStore((s) => s.settings.language);
  const toast = useAppStore((s) => s.toast);
  const canCreate = usePermission('product.create');
  const canEdit = usePermission('product.edit');
  const canDelete = usePermission('product.delete');
  const canImport = usePermission('product.import');
  const canViewCost = usePermission('product.view_cost');
  const canStockView = usePermission('stock.view');
  const canReceive = usePermission('stock.receive');
  const canAdjust = usePermission('stock.adjust');
  const canWaste = usePermission('stock.waste');

  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [categoryId, setCategoryId] = useState<string>('all');
  const [status, setStatus] = useState<StatusFilter>('active');
  const [stock, setStock] = useState<StockFilter>('all');
  const [sort, setSort] = useState<ProductSort>('name');
  const [offset, setOffset] = useState(0);

  const [categories, setCategories] = useState<Category[]>([]);
  const [page, setPage] = useState<ProductPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [editing, setEditing] = useState<string | null | undefined>(undefined); // undefined = closed, null = new
  const [cardFor, setCardFor] = useState<string | null>(null);
  const [stockOp, setStockOp] = useState<{ op: StockOp; product: ProductListItem } | null>(null);
  const [showCategories, setShowCategories] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [deleting, setDeleting] = useState<ProductListItem | null>(null);
  const [labelFor, setLabelFor] = useState<ProductListItem | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const reload = useCallback(() => setReloadToken((n) => n + 1), []);

  useEffect(() => {
    const id = window.setTimeout(() => {
      setDebounced(query);
      setOffset(0);
    }, 150);
    return () => window.clearTimeout(id);
  }, [query]);

  const [categoryToken, setCategoryToken] = useState(0);
  const loadCategories = useCallback(() => setCategoryToken((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await tryCall('categories:list');
      if (!cancelled && result.ok) setCategories(result.data);
    })();
    return () => {
      cancelled = true;
    };
  }, [categoryToken]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const filter: ProductFilter = {
        query: debounced,
        status,
        stock,
        sort,
        limit: PAGE_SIZE,
        offset,
        ...(categoryId === 'all' ? {} : { categoryId: categoryId === 'none' ? null : categoryId }),
      };
      const result = await tryCall('products:list', filter);
      if (cancelled) return; // a newer request is already in flight
      if (result.ok) {
        setPage(result.data);
        setError(null);
      } else {
        setError(t(result.error.messageKey));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [debounced, status, stock, sort, offset, categoryId, reloadToken, t]);

  const categoryName = (id: string | null): string => {
    if (id === null) return t('products.uncategorised');
    const c = categories.find((x) => x.id === id);
    if (c === undefined) return '—';
    return language === 'fr' && c.nameFr !== null ? c.nameFr : c.nameAr;
  };

  const setActive = async (p: ProductListItem, active: boolean): Promise<void> => {
    const result = await tryCall('products:update', { id: p.id, patch: { active } });
    if (result.ok) {
      toast('ok', t('app.saved'));
      reload();
    } else {
      toast('error', t(result.error.messageKey));
    }
  };

  const remove = async (): Promise<void> => {
    if (deleting === null) return;
    const result = await tryCall('products:delete', { id: deleting.id });
    setDeleting(null);
    if (result.ok) {
      toast('ok', t('products.deleted'));
      reload();
    } else {
      toast('error', t(result.error.messageKey));
    }
  };

  const items = page?.items ?? [];
  const total = page?.total ?? 0;
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(offset + PAGE_SIZE, total);
  const filtered = debounced !== '' || categoryId !== 'all' || stock !== 'all' || status !== 'active';

  return (
    <div className="stack">
      <div className="row-between wrap">
        <div>
          <h1>{t('products.title')}</h1>
          <p className="muted small">{t('products.count', { count: total })}</p>
        </div>
        <div className="row wrap">
          <Button onClick={() => setShowCategories(true)}>{t('products.categories')}</Button>
          {canImport && <Button onClick={() => setShowImport(true)}>{t('products.import')}</Button>}
          {canCreate && (
            <Button variant="primary" onClick={() => setEditing(null)}>
              + {t('products.add')}
            </Button>
          )}
        </div>
      </div>

      <div className="filters">
        <input
          ref={searchRef}
          className="input"
          type="search"
          value={query}
          placeholder={t('products.search')}
          aria-label={t('app.search')}
          autoFocus
          onChange={(e) => setQuery(e.target.value)}
        />
        <Select<string>
          value={categoryId}
          onChange={(v) => {
            setCategoryId(v);
            setOffset(0);
          }}
          options={[
            { value: 'all', label: t('products.allCategories') },
            { value: 'none', label: t('products.uncategorised') },
            ...categories.map((c) => ({ value: c.id, label: language === 'fr' && c.nameFr !== null ? c.nameFr : c.nameAr })),
          ]}
        />
        <Select<StockFilter>
          value={stock}
          onChange={(v) => {
            setStock(v);
            setOffset(0);
          }}
          options={[
            { value: 'all', label: t('products.stockAll') },
            { value: 'in_stock', label: t('products.stockIn') },
            { value: 'low', label: t('products.stockLow') },
            { value: 'out', label: t('products.stockOut') },
            { value: 'negative', label: t('products.stockNegative') },
          ]}
        />
        <Select<StatusFilter>
          value={status}
          onChange={(v) => {
            setStatus(v);
            setOffset(0);
          }}
          options={[
            { value: 'active', label: t('products.statusActive') },
            { value: 'inactive', label: t('products.statusInactive') },
            { value: 'all', label: t('products.statusAll') },
          ]}
        />
        <Select<ProductSort>
          value={sort}
          onChange={(v) => {
            setSort(v);
            setOffset(0);
          }}
          options={[
            { value: 'name', label: t('products.sortName') },
            { value: 'price', label: t('products.sortPrice') },
            { value: 'stock', label: t('products.sortStock') },
            { value: 'category', label: t('products.sortCategory') },
            { value: 'updated', label: t('products.sortUpdated') },
          ]}
        />
      </div>

      {error !== null && <Banner tone="danger">{error}</Banner>}

      {page === null ? (
        <Spinner label={t('app.loading')} />
      ) : items.length === 0 ? (
        <div className="card center" style={{ padding: 'var(--s-10)' }}>
          <p className="muted">{filtered ? t('products.emptySearch') : t('products.empty')}</p>
          {!filtered && canCreate && (
            <div className="row" style={{ justifyContent: 'center', marginBlockStart: 'var(--s-4)' }}>
              <Button variant="primary" onClick={() => setEditing(null)}>
                + {t('products.add')}
              </Button>
              {canImport && <Button onClick={() => setShowImport(true)}>{t('products.import')}</Button>}
            </div>
          )}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t('products.colName')}</th>
                <th>{t('products.colBarcode')}</th>
                <th>{t('products.colCategory')}</th>
                <th className="num">{t('products.colPrice')}</th>
                {canViewCost && <th className="num">{t('products.colCost')}</th>}
                <th className="num">{t('products.colStock')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((p) => {
                const second = otherName(p, language);
                const low = p.trackStock && p.stockThousandths <= p.minStockThousandths;
                return (
                  <tr key={p.id} style={p.active ? undefined : { opacity: 0.6 }}>
                    <td>
                      <strong>{displayName(p, language)}</strong>
                      {!p.active && (
                        <>
                          {' '}
                          <Badge tone="danger">{t('products.inactive')}</Badge>
                        </>
                      )}
                      {second !== null && <div className="small muted">{second}</div>}
                    </td>
                    <td className="mono small" dir="ltr">
                      {p.primaryBarcode ?? '—'}
                    </td>
                    <td className="small">{categoryName(p.categoryId)}</td>
                    <td className="num">
                      {formatMoney(p.priceCentimes, fmt)}
                      {p.unit !== 'piece' && <span className="xs muted"> / {t(`units.${p.unit}`)}</span>}
                    </td>
                    {canViewCost && <td className="num muted">{p.costCentimes === null ? '—' : formatMoney(p.costCentimes, fmt)}</td>}
                    <td className="num">
                      {p.trackStock ? (
                        <span className={p.stockThousandths < 0 ? 'neg' : low ? 'neg' : undefined}>
                          {formatQty(p.stockThousandths, p.unit, fmt)}
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      <div className="row">
                        {canEdit && (
                          <Button size="sm" onClick={() => setEditing(p.id)}>
                            {t('app.edit')}
                          </Button>
                        )}
                        {canStockView && p.trackStock && (
                          <Button size="sm" variant="ghost" onClick={() => setCardFor(p.id)}>
                            {t('products.stockCard')}
                          </Button>
                        )}
                        <ActionMenu
                          label={t('products.more')}
                          items={[
                            ...(canReceive && p.trackStock ? [{ label: t('products.receive'), onSelect: () => setStockOp({ op: 'receive', product: p }) }] : []),
                            ...(canAdjust && p.trackStock ? [{ label: t('products.adjust'), onSelect: () => setStockOp({ op: 'adjust', product: p }) }] : []),
                            ...(canWaste && p.trackStock ? [{ label: t('products.waste'), onSelect: () => setStockOp({ op: 'waste', product: p }) }] : []),
                            { label: t('print.labels'), onSelect: () => setLabelFor(p) },
                            ...(canEdit ? [{ label: p.active ? t('products.deactivate') : t('products.activate'), onSelect: () => void setActive(p, !p.active) }] : []),
                            ...(canDelete ? [{ label: t('app.delete'), danger: true, onSelect: () => setDeleting(p) }] : []),
                          ]}
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {labelFor !== null && <LabelModal product={labelFor} onClose={() => setLabelFor(null)} />}

      {total > PAGE_SIZE && (
        <div className="row-between">
          <span className="small muted">
            {t('products.page', { from: formatInteger(from, fmt), to: formatInteger(to, fmt), total: formatInteger(total, fmt) })}
          </span>
          <div className="row">
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
              {t('products.prev')}
            </Button>
            <Button size="sm" disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>
              {t('products.next')}
            </Button>
          </div>
        </div>
      )}

      {editing !== undefined && (
        <ProductEditor
          productId={editing}
          categories={categories}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            reload();
          }}
        />
      )}
      {cardFor !== null && <StockCardModal productId={cardFor} onClose={() => setCardFor(null)} />}
      {stockOp !== null && (
        <StockOpModal
          op={stockOp.op}
          product={stockOp.product}
          onClose={() => setStockOp(null)}
          onDone={() => {
            setStockOp(null);
            reload();
          }}
        />
      )}
      {showCategories && (
        <CategoriesModal
          onClose={() => setShowCategories(false)}
          onChanged={() => {
            loadCategories();
            reload();
          }}
        />
      )}
      {showImport && (
        <ImportWizard
          onClose={() => {
            setShowImport(false);
            loadCategories();
            reload();
          }}
        />
      )}
      {deleting !== null && (
        <ConfirmModal
          title={t('app.delete')}
          message={t('products.deleteConfirm', { name: displayName(deleting, language) })}
          confirmLabel={t('app.delete')}
          danger
          onConfirm={() => void remove()}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
}
