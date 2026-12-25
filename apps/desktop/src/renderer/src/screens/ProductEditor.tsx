import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  UNIT_CODES,
  bpToPercent,
  isFractionalUnit,
  isStorableBarcode,
  parseMoney,
  parseQty,
  percentToBp,
  type Category,
  type ProductDetail,
  type ProductInput,
  type ProductPatch,
  type UnitCode,
} from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import {
  centimesToInput,
  generateInternalBarcode,
  inputToIso,
  qtyToInput,
} from '../lib/catalog.js';
import { useAppStore, useFormatContext, usePermission } from '../store/app.store.js';
import { formatMoney } from '../lib/format.js';
import { Badge, Banner, Button, ConfirmModal, Field, Modal, Select, Spinner, TextInput } from '../components/ui.jsx';

interface BarcodeRow {
  barcode: string;
  pack: string;
}

interface FormState {
  nameAr: string;
  nameFr: string;
  sku: string;
  categoryId: string;
  unit: UnitCode;
  unitsPerPack: string;
  price: string;
  wholesale: string;
  cost: string;
  tax: string;
  minStock: string;
  trackStock: boolean;
  quickPick: boolean;
  note: string;
  barcodes: BarcodeRow[];
  openingQty: string;
  openingExpiry: string;
  openingBatch: string;
}

const EMPTY: FormState = {
  nameAr: '',
  nameFr: '',
  sku: '',
  categoryId: '',
  unit: 'piece',
  unitsPerPack: '1',
  price: '',
  wholesale: '',
  cost: '',
  tax: '0',
  minStock: '',
  trackStock: true,
  quickPick: false,
  note: '',
  barcodes: [],
  openingQty: '',
  openingExpiry: '',
  openingBatch: '',
};

function fromDetail(p: ProductDetail): FormState {
  return {
    nameAr: p.nameAr,
    nameFr: p.nameFr ?? '',
    sku: p.sku ?? '',
    categoryId: p.categoryId ?? '',
    unit: p.unit,
    unitsPerPack: String(p.unitsPerPack),
    price: centimesToInput(p.priceCentimes),
    wholesale: centimesToInput(p.wholesalePriceCentimes),
    cost: centimesToInput(p.costCentimes),
    tax: String(bpToPercent(p.taxBp)).replace('.', ','),
    minStock: p.minStockThousandths === 0 ? '' : qtyToInput(p.minStockThousandths),
    trackStock: p.trackStock,
    quickPick: p.isQuickPick,
    note: p.note ?? '',
    barcodes: p.barcodes.map((b) => ({ barcode: b.barcode, pack: qtyToInput(b.packQtyThousandths) })),
    openingQty: '',
    openingExpiry: '',
    openingBatch: '',
  };
}

type Errors = Partial<Record<'nameAr' | 'price' | 'wholesale' | 'cost' | 'tax' | 'unitsPerPack' | 'minStock' | 'openingQty' | 'openingExpiry' | 'barcodes', string>>;

/**
 * Create / edit a product.
 *
 * What the form shows depends on what the signed-in user may do: without
 * `product.view_cost` there is no cost field at all, without
 * `product.edit_price` the price fields are read-only. The main process
 * enforces the same rules — this just avoids offering a button that would fail.
 */
export function ProductEditor({
  productId,
  initialBarcode = '',
  noOpening = false,
  categories,
  onClose,
  onSaved,
  onSavedMore,
}: {
  productId: string | null;
  /** The code that was scanned and not found: the form opens with it filled in. */
  initialBarcode?: string;
  /** Created from a purchase invoice: the invoice itself brings the stock in, so do not ask for it twice. */
  noOpening?: boolean;
  categories: Category[];
  onClose: () => void;
  onSaved: (product: ProductDetail) => void;
  /** Given: a "save and add another" button is offered, and the form stays open. */
  onSavedMore?: () => void;
}): ReactNode {
  const { t } = useTranslation();
  const language = useAppStore((s) => s.settings.language);
  const toast = useAppStore((s) => s.toast);
  const canViewCost = usePermission('product.view_cost');
  const canEditPrice = usePermission('product.edit_price');
  const canReceive = usePermission('stock.receive');

  const isNew = productId === null;
  const [loaded, setLoaded] = useState<ProductDetail | null>(null);
  const [form, setForm] = useState<FormState>(isNew ? { ...EMPTY, barcodes: [{ barcode: initialBarcode, pack: '1' }] } : EMPTY);
  const [touched, setTouched] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [round, setRound] = useState(0);
  const [exists, setExists] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const fmt = useFormatContext();
  const [errors, setErrors] = useState<Errors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(isNew);
  // New products start in a short form (name, price, cost, barcode, opening stock); editing shows everything.
  const [adv, setAdv] = useState(!isNew);

  useEffect(() => {
    if (productId === null) return;
    let cancelled = false;
    void (async () => {
      const result = await tryCall('products:get', { id: productId });
      if (cancelled) return;
      if (result.ok) {
        setLoaded(result.data);
        setForm(fromDetail(result.data));
        setReady(true);
      } else {
        setServerError(t(result.error.messageKey));
        setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [productId, t]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]): void => {
    setForm((f) => ({ ...f, [key]: value }));
    setTouched(true);
    setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const fractional = isFractionalUnit(form.unit);
  const priceLocked = !isNew && !canEditPrice;
  const unitLocked = loaded !== null && loaded.stockThousandths !== 0;

  const unitOptions = useMemo(
    () => UNIT_CODES.map((u) => ({ value: u, label: t(`units.${u}`) })),
    [t],
  );
  const categoryOptions = useMemo(
    () => [
      { value: '', label: t('products.uncategorised') },
      ...categories.map((c) => ({ value: c.id, label: language === 'fr' && c.nameFr !== null ? c.nameFr : c.nameAr })),
    ],
    [categories, language, t],
  );

  /** Validates, and returns the request pieces when everything is fine. */
  const build = (): { input: ProductInput; opening: { qtyThousandths: number; expiryDate: string | null; batchCode: string | null } | null } | null => {
    const e: Errors = {};
    const invalid = t('products.invalidNumber');

    if (form.nameAr.trim() === '' && form.nameFr.trim() === '') e.nameAr = t('products.nameRequired');

    const price = parseMoney(form.price);
    if (form.price.trim() === '') e.price = t('products.priceRequired');
    else if (price === null || price < 0) e.price = invalid;

    let wholesale: number | null = null;
    if (form.wholesale.trim() !== '') {
      const w = parseMoney(form.wholesale);
      if (w === null || w < 0) e.wholesale = invalid;
      else wholesale = w;
    }

    let cost = 0;
    if (form.cost.trim() !== '') {
      const c = parseMoney(form.cost);
      if (c === null || c < 0) e.cost = invalid;
      else cost = c;
    }

    const taxText = form.tax.trim() === '' ? '0' : form.tax.replace(',', '.');
    const taxNumber = Number(taxText);
    if (!Number.isFinite(taxNumber) || taxNumber < 0 || taxNumber > 100) e.tax = invalid;

    const perPack = Number(form.unitsPerPack.trim() === '' ? '1' : form.unitsPerPack);
    if (!Number.isInteger(perPack) || perPack < 1 || perPack > 100_000) e.unitsPerPack = invalid;

    let minStock = 0;
    if (form.minStock.trim() !== '') {
      const m = parseQty(form.minStock);
      if (m === null || m < 0) e.minStock = invalid;
      else minStock = m;
    }

    const seen = new Set<string>();
    const barcodes: { barcode: string; packQtyThousandths: number }[] = [];
    for (const row of form.barcodes) {
      const code = row.barcode.trim();
      if (code === '') continue;
      const pack = row.pack.trim() === '' ? 1000 : parseQty(row.pack);
      if (!isStorableBarcode(code)) e.barcodes = t('products.error.bad_barcode');
      else if (seen.has(code)) e.barcodes = t('products.error.duplicate_barcode_in_form');
      else if (pack === null || pack < 1) e.barcodes = t('products.error.bad_pack_qty');
      else barcodes.push({ barcode: code, packQtyThousandths: pack });
      seen.add(code);
    }

    let opening: { qtyThousandths: number; expiryDate: string | null; batchCode: string | null } | null = null;
    if (isNew && canReceive && form.trackStock && form.openingQty.trim() !== '') {
      const q = parseQty(form.openingQty);
      const expiry = inputToIso(form.openingExpiry);
      if (q === null || q < 0) e.openingQty = invalid;
      else if (!fractional && q % 1000 !== 0) e.openingQty = t('stock.error.whole_units_only');
      if (expiry === undefined) e.openingExpiry = t('stock.error.bad_date');
      if (q !== null && q > 0 && expiry !== undefined) {
        opening = { qtyThousandths: q, expiryDate: expiry, batchCode: form.openingBatch.trim() === '' ? null : form.openingBatch.trim() };
      }
    }

    setErrors(e);
    if (Object.values(e).some((v) => v !== undefined) || price === null) return null;

    const input: ProductInput = {
      nameAr: form.nameAr.trim(),
      nameFr: form.nameFr.trim() === '' ? null : form.nameFr.trim(),
      sku: form.sku.trim() === '' ? null : form.sku.trim(),
      categoryId: form.categoryId === '' ? null : form.categoryId,
      unit: form.unit,
      unitsPerPack: perPack,
      priceCentimes: price,
      wholesalePriceCentimes: wholesale,
      costCentimes: cost,
      taxBp: percentToBp(taxNumber),
      minStockThousandths: minStock,
      trackStock: form.trackStock,
      isQuickPick: form.quickPick,
      note: form.note.trim() === '' ? null : form.note.trim(),
      barcodes,
    };
    // A nameless-in-Arabic product still needs a primary name for the till.
    if (input.nameAr === '') input.nameAr = input.nameFr ?? '';
    return { input, opening };
  };

  const save = async (another = false): Promise<void> => {
    setServerError(null);
    const built = build();
    if (built === null) return;
    setBusy(true);
    try {
      let result;
      if (isNew) {
        result = await tryCall('products:create', { product: built.input, opening: built.opening });
      } else {
        const patch: ProductPatch = { ...built.input };
        // Never send what this user may not change or see: it would be refused, or would blank a hidden cost.
        if (!canEditPrice) {
          delete patch.priceCentimes;
          delete patch.wholesalePriceCentimes;
          delete patch.costCentimes;
        }
        if (!canViewCost) delete patch.costCentimes;
        if (unitLocked) delete patch.unit;
        result = await tryCall('products:update', { id: productId, patch });
      }
      if (result.ok) {
        toast('ok', isNew ? t('products.created') : t('app.saved'));
        if (another && onSavedMore !== undefined) {
          // The next product on the shelf is usually from the same family: keep category, unit and tax.
          setForm((f) => ({ ...EMPTY, categoryId: f.categoryId, unit: f.unit, tax: f.tax, barcodes: [{ barcode: '', pack: '1' }] }));
          setTouched(false);
          setExists(null);
          setRound((n) => n + 1);
          onSavedMore();
        } else {
          onSaved(result.data);
        }
      } else {
        setServerError(t(result.error.messageKey));
      }
    } finally {
      setBusy(false);
    }
  };

  const requestClose = (): void => {
    if (touched) setLeaving(true);
    else onClose();
  };

  /** Told straight away — before filling the whole form — that this barcode is already in the shop. */
  const checkBarcode = async (code: string): Promise<void> => {
    if (!isNew || code.trim().length < 4) return;
    const r = await tryCall('products:search', { query: code.trim(), limit: 3 });
    const same = r.ok ? r.data.find((p) => p.primaryBarcode === code.trim()) : undefined;
    setExists(same === undefined ? null : language === 'fr' && same.nameFr !== null ? same.nameFr : same.nameAr);
  };

  /** Enter walks through the fields like a scanner-friendly form; on the last one it saves. */
  const onKeyDown = (e: ReactKeyboardEvent): void => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement) || e.target.type === 'checkbox') return;
    e.preventDefault();
    const fields = [...(bodyRef.current?.querySelectorAll<HTMLInputElement>('input:not([type=checkbox]):not(:disabled)') ?? [])];
    const next = fields[fields.indexOf(e.target) + 1];
    if (next === undefined) void save(onSavedMore !== undefined);
    else { next.focus(); next.select(); }
  };

  const priceNow = parseMoney(form.price);
  const costNow = parseMoney(form.cost);
  const margin = priceNow !== null && costNow !== null && form.cost.trim() !== '' && costNow > 0 ? priceNow - costNow : null;

  const updateBarcode = (index: number, patch: Partial<BarcodeRow>): void => {
    setForm((f) => ({ ...f, barcodes: f.barcodes.map((b, i) => (i === index ? { ...b, ...patch } : b)) }));
    setErrors((e) => ({ ...e, barcodes: undefined }));
    setTouched(true);
    setExists(null);
  };

  const addGenerated = (): void => {
    const existing = new Set(form.barcodes.map((b) => b.barcode));
    setForm((f) => ({ ...f, barcodes: [...f.barcodes.filter((b) => b.barcode.trim() !== ''), { barcode: generateInternalBarcode(existing), pack: '1' }] }));
  };

  const barcodeBlock = (
    <div className="field" key={`codes-${round}`}>
      <span className="field-label">{t('products.barcodes')}</span>
      {form.barcodes.map((row, i) => (
        <div className="barcode-row" data-short={!adv} key={i}>
          <input
            className="input mono"
            dir="ltr"
            autoFocus={isNew && i === 0 && initialBarcode === ''}
            value={row.barcode}
            placeholder={t('products.scanHere')}
            onChange={(e) => updateBarcode(i, { barcode: e.target.value })}
            onBlur={() => void checkBarcode(row.barcode)}
            aria-label={t('products.barcodes')}
          />
          {adv && (
            <input
              className="input"
              dir="ltr"
              value={row.pack}
              title={t('products.barcodePackHint')}
              aria-label={t('products.barcodePack')}
              inputMode="decimal"
              onChange={(e) => updateBarcode(i, { pack: e.target.value })}
            />
          )}
          {adv && <span className="xs muted nowrap">{i === 0 ? t('products.primary') : ''}</span>}
          {adv ? (
            <Button size="sm" variant="ghost" onClick={() => setForm((f) => ({ ...f, barcodes: f.barcodes.filter((_, j) => j !== i) }))} title={t('products.removeBarcode')}>
              ✕
            </Button>
          ) : (
            <Button variant="ghost" onClick={addGenerated} title={t('products.generateHint')}>
              {t('products.noBarcode')}
            </Button>
          )}
        </div>
      ))}
      {errors.barcodes !== undefined && (
        <span className="field-error" role="alert">
          {errors.barcodes}
        </span>
      )}
      {exists !== null && <span className="field-error" role="alert">{t('products.alreadyThere', { name: exists })}</span>}
      {adv && (
        <div className="row wrap">
          <Button size="sm" onClick={() => setForm((f) => ({ ...f, barcodes: [...f.barcodes, { barcode: '', pack: '1' }] }))}>
            + {t('products.addBarcode')}
          </Button>
          <Button size="sm" variant="ghost" onClick={addGenerated}>
            {t('products.generateBarcode')}
          </Button>
          <span className="xs muted">{t('products.barcodePackHint')}</span>
        </div>
      )}
    </div>
  );

  const nameField = (
    <Field label={adv ? t('products.nameAr') : t('products.name')} error={errors.nameAr} required id="p-name-ar">
      <TextInput id="p-name-ar" value={form.nameAr} onChange={(v) => set('nameAr', v)} autoFocus={!isNew || initialBarcode !== ''} maxLength={120} invalid={errors.nameAr !== undefined} />
    </Field>
  );
  const categoryField = (
    <Field label={t('products.category')} id="p-cat">
      <Select id="p-cat" value={form.categoryId} options={categoryOptions} onChange={(v) => set('categoryId', v)} />
    </Field>
  );
  const unitField = (
    <Field label={t('products.unit')} id="p-unit" hint={unitLocked ? t('products.unitLocked') : undefined}>
      <Select id="p-unit" value={form.unit} options={unitOptions} onChange={(v) => set('unit', v)} disabled={unitLocked} />
    </Field>
  );
  const priceField = (
    <Field label={t('products.price')} error={errors.price} required id="p-price" hint={priceLocked ? t('products.priceNeedsRight') : undefined}>
      <TextInput id="p-price" value={form.price} onChange={(v) => set('price', v)} inputMode="decimal" disabled={priceLocked} invalid={errors.price !== undefined} />
    </Field>
  );
  const costField = (canViewCost || isNew) && (
    <Field label={t('products.cost')} error={errors.cost} id="p-cost">
      <TextInput id="p-cost" value={form.cost} onChange={(v) => set('cost', v)} inputMode="decimal" disabled={priceLocked} />
    </Field>
  );
  const marginNote = margin !== null && (
    <div>
      <Badge tone={margin > 0 ? 'ok' : 'danger'}>
        {margin > 0 ? t('products.marginOk', { amount: formatMoney(margin, fmt) }) : t('products.marginBad')}
      </Badge>
    </div>
  );
  const openingFields = isNew && !noOpening && canReceive && form.trackStock && (
    <>
      <Field label={t('products.openingQty')} error={errors.openingQty} id="p-open">
        <TextInput id="p-open" value={form.openingQty} onChange={(v) => set('openingQty', v)} inputMode={fractional ? 'decimal' : 'numeric'} />
      </Field>
      <Field label={t('products.openingExpiry')} error={errors.openingExpiry} id="p-open-exp">
        <TextInput id="p-open-exp" value={form.openingExpiry} onChange={(v) => set('openingExpiry', v)} placeholder={t('app.datePlaceholder')} />
      </Field>
    </>
  );

  return (
    <>
    <Modal
      size="lg"
      title={isNew ? t('products.titleNew') : t('products.titleEdit')}
      onClose={requestClose}
      footer={
        <>
          <Button variant="ghost" onClick={requestClose} disabled={busy}>
            {t('app.cancel')}
          </Button>
          {isNew && onSavedMore !== undefined && (
            <Button onClick={() => void save(true)} disabled={busy}>
              {t('products.andAnother')}
            </Button>
          )}
          <Button variant="primary" onClick={() => void save()} disabled={busy || !ready}>
            {busy ? t('app.saving') : t('app.save')}
          </Button>
        </>
      }
    >
      {!ready ? (
        <Spinner label={t('app.loading')} />
      ) : (
        <div className="stack" ref={bodyRef} onKeyDown={onKeyDown}>
          {serverError !== null && <Banner tone="danger">{serverError}</Banner>}

          {!adv ? (
            <>
              {barcodeBlock}
              {nameField}
              <div className="form-grid">
                {priceField}
                {costField}
              </div>
              {marginNote}
              <div className="form-grid">
                {openingFields}
                {categoryField}
                {unitField}
              </div>
            </>
          ) : (
            <>
              {isNew && barcodeBlock}
              <div className="form-grid">
                {nameField}
                <Field label={t('products.nameFr')} id="p-name-fr">
                  <TextInput id="p-name-fr" value={form.nameFr} onChange={(v) => set('nameFr', v)} maxLength={120} />
                </Field>
                {categoryField}
                <Field label={t('products.sku')} id="p-sku">
                  <TextInput id="p-sku" value={form.sku} onChange={(v) => set('sku', v)} maxLength={40} />
                </Field>
              </div>

              <h4 className="section-title">{t('products.colPrice')}</h4>
              <div className="form-grid">
                {priceField}
                {costField}
                <Field label={t('products.wholesale')} error={errors.wholesale} id="p-wholesale">
                  <TextInput id="p-wholesale" value={form.wholesale} onChange={(v) => set('wholesale', v)} inputMode="decimal" disabled={priceLocked} />
                </Field>
                <Field label={t('products.tax')} error={errors.tax} id="p-tax">
                  <TextInput id="p-tax" value={form.tax} onChange={(v) => set('tax', v)} inputMode="decimal" />
                </Field>
              </div>
              {marginNote}

              <h4 className="section-title">{t('products.colStock')}</h4>
              <div className="form-grid form-grid-3">
                {unitField}
                <Field label={t('products.unitsPerPack')} error={errors.unitsPerPack} hint={t('products.unitsPerPackHint')} id="p-pack">
                  <TextInput id="p-pack" value={form.unitsPerPack} onChange={(v) => set('unitsPerPack', v)} inputMode="numeric" />
                </Field>
                <Field label={t('products.minStock')} error={errors.minStock} hint={t('products.minStockHint')} id="p-min">
                  <TextInput id="p-min" value={form.minStock} onChange={(v) => set('minStock', v)} inputMode="decimal" />
                </Field>
                {openingFields}
                {isNew && !noOpening && canReceive && form.trackStock && (
                  <Field label={t('products.openingBatch')} id="p-open-batch">
                    <TextInput id="p-open-batch" value={form.openingBatch} onChange={(v) => set('openingBatch', v)} maxLength={40} />
                  </Field>
                )}
              </div>
              <div className="row wrap">
                <label className="row">
                  <input type="checkbox" checked={form.trackStock} onChange={(e) => set('trackStock', e.target.checked)} />
                  {t('products.trackStock')}
                </label>
                <label className="row">
                  <input type="checkbox" checked={form.quickPick} onChange={(e) => set('quickPick', e.target.checked)} />
                  {t('products.quickPick')}
                </label>
              </div>

              {!isNew && barcodeBlock}

              <Field label={t('products.note')} id="p-note">
                <TextInput id="p-note" value={form.note} onChange={(v) => set('note', v)} maxLength={200} />
              </Field>
            </>
          )}
          {isNew && (
            <div>
              <Button variant="ghost" size="sm" onClick={() => setAdv((a) => !a)}>
                {adv ? t('products.fewerOptions') : t('products.moreOptions')} {adv ? '▴' : '▾'}
              </Button>
            </div>
          )}
        </div>
      )}
    </Modal>
    {leaving && (
      <ConfirmModal title={t('app.leaveTitle')} message={t('app.leaveMessage')} confirmLabel={t('app.leave')} danger onConfirm={onClose} onClose={() => setLeaving(false)} />
    )}
    </>
  );
}
