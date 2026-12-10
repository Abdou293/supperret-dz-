import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ProductListItem } from '@grocerypos/shared';
import { tryCall } from '../lib/api.js';
import { receiptLabels } from '../lib/print.js';
import { displayName } from '../lib/catalog.js';
import { useAppStore } from '../store/app.store.js';
import { Banner, Button, Field, Modal, Select, Spinner, TextInput } from '../components/ui.jsx';

/** Shows a generated document exactly as it will print (sandboxed: no scripts, no network). */
function Preview({ html, widthMm }: { html: string; widthMm: number }): ReactNode {
  return (
    <div style={{ background: '#e8e8e8', padding: 12, borderRadius: 8, maxHeight: '55vh', overflow: 'auto', display: 'flex', justifyContent: 'center' }}>
      <iframe title="preview" sandbox="" srcDoc={html} data-testid="print-preview" style={{ width: `${Math.max(widthMm, 40) * 3.78 + 16}px`, height: 520, border: 0, background: '#fff' }} />
    </div>
  );
}

export function ReceiptPreviewModal({ saleId, onClose }: { saleId: string; onClose: () => void }): ReactNode {
  const { t } = useTranslation();
  const paper = useAppStore((s) => s.settings.paperWidth);
  const toast = useAppStore((s) => s.toast);
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('print:receipt', { saleId, preview: true, duplicate: true, labels: receiptLabels(t) });
      if (cancelled) return;
      if (r.ok) setHtml(r.data.html);
      else setError(t(r.error.messageKey));
    })();
    return () => { cancelled = true; };
  }, [saleId, t]);

  const print = async (): Promise<void> => {
    const r = await tryCall('print:receipt', { saleId, duplicate: true, labels: receiptLabels(t) });
    if (r.ok) toast('ok', t('print.sent'));
    else setError(t(r.error.messageKey));
  };

  return (
    <Modal title={t('print.preview')} onClose={onClose} footer={<><Button onClick={onClose}>{t('app.close')}</Button><Button variant="primary" onClick={() => void print()}>{t('print.print')}</Button></>}>
      {error !== null && <Banner tone="danger">{error}</Banner>}
      {html === null ? error === null && <Spinner /> : <Preview html={html} widthMm={paper} />}
    </Modal>
  );
}

const SIZES = [
  { value: '50x30', w: 50, h: 30 },
  { value: '40x25', w: 40, h: 25 },
  { value: '58x40', w: 58, h: 40 },
  { value: '60x40', w: 60, h: 40 },
];

export function LabelModal({ product, onClose }: { product: ProductListItem; onClose: () => void }): ReactNode {
  const { t } = useTranslation();
  const language = useAppStore((s) => s.settings.language);
  const toast = useAppStore((s) => s.toast);
  const [copies, setCopies] = useState('1');
  const [size, setSize] = useState('50x30');
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dims = SIZES.find((s) => s.value === size) ?? SIZES[0];
  const n = Math.min(Math.max(Number.parseInt(copies, 10) || 1, 1), 100);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await tryCall('print:labels', { items: [{ productId: product.id, copies: 1 }], widthMm: dims?.w ?? 50, heightMm: dims?.h ?? 30, preview: true });
      if (!cancelled && r.ok) setHtml(r.data.html);
    })();
    return () => { cancelled = true; };
  }, [product.id, dims]);

  const print = async (): Promise<void> => {
    setError(null);
    const r = await tryCall('print:labels', { items: [{ productId: product.id, copies: n }], widthMm: dims?.w ?? 50, heightMm: dims?.h ?? 30 });
    if (r.ok) { toast('ok', t('print.sent')); onClose(); } else setError(t(r.error.messageKey));
  };

  return (
    <Modal title={`${t('print.labels')} — ${displayName(product, language)}`} onClose={onClose} footer={<><Button onClick={onClose}>{t('app.cancel')}</Button><Button variant="primary" onClick={() => void print()}>{t('print.print')}</Button></>}>
      <div className="stack">
        <div className="row wrap">
          <Field label={t('print.copies')}><TextInput value={copies} onChange={setCopies} inputMode="numeric" maxLength={3} /></Field>
          <Field label={t('print.labelSize')}>
            <Select value={size} onChange={setSize} options={SIZES.map((s) => ({ value: s.value, label: `${s.w} × ${s.h} mm` }))} />
          </Field>
        </div>
        {html !== null && (
          <div style={{ background: '#e8e8e8', padding: 12, borderRadius: 8, display: 'flex', justifyContent: 'center' }}>
            <iframe title="label" sandbox="" srcDoc={html} data-testid="label-preview" style={{ width: `${(dims?.w ?? 50) * 3.78 + 4}px`, height: `${(dims?.h ?? 30) * 3.78 + 4}px`, border: 0, background: '#fff' }} />
          </div>
        )}
        {error !== null && <Banner tone="danger">{error}</Banner>}
      </div>
    </Modal>
  );
}
