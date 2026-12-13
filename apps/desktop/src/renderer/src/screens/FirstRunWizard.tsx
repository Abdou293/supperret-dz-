import type { ReactNode } from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PaperWidth } from '@grocerypos/shared';
import { validatePinClientSide } from '../lib/pin-policy.js';
import { tryCall } from '../lib/api.js';
import { useAppStore } from '../store/app.store.js';
import { JoinStore } from './SyncParts.jsx';
import { Banner, Button, Field, LanguageSwitch, Select, TextInput } from '../components/ui.jsx';

/**
 * The first-run wizard (§4.3.1).
 *
 * Three short steps, because this is filled in once — probably by me on a USB
 * install visit, or by a shopkeeper reading the Arabic README. Everything
 * except the store name and the owner PIN is optional, so nobody is blocked by
 * a field they do not understand.
 */

type StepIndex = 0 | 1 | 2;
const TOTAL_STEPS = 3;

export function FirstRunWizard(): ReactNode {
  const { t } = useTranslation();
  const setStore = useAppStore((s) => s.setStore);
  const setSettings = useAppStore((s) => s.setSettings);
  const refreshLicense = useAppStore((s) => s.refreshLicense);
  const toast = useAppStore((s) => s.toast);
  const language = useAppStore((s) => s.settings.language);

  const [joining, setJoining] = useState(false);
  const [step, setStep] = useState<StepIndex>(0);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const [storeName, setStoreName] = useState('');
  const [addressLine, setAddressLine] = useState('');
  const [phone, setPhone] = useState('');
  const [taxId, setTaxId] = useState('');
  const [receiptFooter, setReceiptFooter] = useState('');

  const [ownerName, setOwnerName] = useState('');
  const [pin, setPin] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');

  const [paperWidth, setPaperWidth] = useState<PaperWidth>(80);
  const [digits, setDigits] = useState<'western' | 'arabic'>('western');
  const [currencyLabel, setCurrencyLabel] = useState('DA');

  const storeNameError = storeName.trim().length > 0 && storeName.trim().length < 2 ? t('firstRun.error.storeName') : null;
  const pinPolicyKey = pin === '' ? null : validatePinClientSide(pin);
  const pinError = pinPolicyKey === null ? null : t(pinPolicyKey);
  const pinMismatch = pinConfirm !== '' && pin !== pinConfirm ? t('firstRun.step2.pinMismatch') : null;

  const step1Ready = storeName.trim().length >= 2;
  const step2Ready =
    ownerName.trim().length >= 2 && pinPolicyKey === null && pin !== '' && pin === pinConfirm;

  const submit = async (): Promise<void> => {
    setBusy(true);
    setServerError(null);
    const result = await tryCall('firstRun:complete', {
      storeName: storeName.trim(),
      addressLine: addressLine.trim() === '' ? null : addressLine.trim(),
      phone: phone.trim() === '' ? null : phone.trim(),
      taxId: taxId.trim() === '' ? null : taxId.trim(),
      receiptFooter: receiptFooter.trim() === '' ? null : receiptFooter.trim(),
      currencyLabel: currencyLabel.trim() === '' ? 'DA' : currencyLabel.trim(),
      ownerName: ownerName.trim(),
      ownerPin: pin,
      settings: { paperWidth, digits, language },
    });
    setBusy(false);

    if (!result.ok) {
      setServerError(t(result.error.messageKey));
      return;
    }
    setStore(result.data.store);
    setSettings(result.data.settings);
    await refreshLicense();
    toast('ok', t('app.saved'));
  };

  if (joining) return <JoinStore onBack={() => setJoining(false)} />;

  return (
    <div className="screen-center">
      <div className="panel panel-wide">
        <div className="row-between" style={{ marginBlockEnd: 'var(--s-5)' }}>
          <div>
            <h1>{t('firstRun.title')}</h1>
            <p className="muted">{t('firstRun.subtitle')}</p>
          </div>
          <LanguageSwitch />
        </div>
        <p><Button variant="ghost" size="sm" onClick={() => setJoining(true)}>{t('sync.join.title')}</Button></p>

        <div className="stepper" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              className="step-dot"
              data-state={i < step ? 'done' : i === step ? 'current' : 'todo'}
            />
          ))}
        </div>
        <p className="small muted" style={{ marginBlockEnd: 'var(--s-4)' }}>
          {t('firstRun.step', { current: step + 1, total: TOTAL_STEPS })}
        </p>

        {step === 0 && (
          <div className="stack">
            <h2>{t('firstRun.step1.title')}</h2>
            <Field label={t('firstRun.step1.storeName')} required error={storeNameError} id="storeName">
              <TextInput
                id="storeName"
                value={storeName}
                onChange={setStoreName}
                placeholder={t('firstRun.step1.storeNamePlaceholder')}
                maxLength={60}
                autoFocus
                invalid={storeNameError !== null}
              />
            </Field>
            <Field label={t('firstRun.step1.address')} hint={t('app.optional')} id="address">
              <TextInput
                id="address"
                value={addressLine}
                onChange={setAddressLine}
                placeholder={t('firstRun.step1.addressPlaceholder')}
                maxLength={120}
              />
            </Field>
            <div className="row wrap">
              <div className="grow">
                <Field label={t('firstRun.step1.phone')} hint={t('app.optional')} id="phone">
                  <TextInput
                    id="phone"
                    value={phone}
                    onChange={setPhone}
                    placeholder={t('firstRun.step1.phonePlaceholder')}
                    inputMode="tel"
                    maxLength={20}
                  />
                </Field>
              </div>
              <div className="grow">
                <Field label={t('firstRun.step1.taxId')} hint={t('app.optional')} id="taxId">
                  <TextInput id="taxId" value={taxId} onChange={setTaxId} maxLength={30} />
                </Field>
              </div>
            </div>
            <Field label={t('firstRun.step1.receiptFooter')} hint={t('app.optional')} id="footer">
              <TextInput
                id="footer"
                value={receiptFooter}
                onChange={setReceiptFooter}
                placeholder={t('firstRun.step1.receiptFooterPlaceholder')}
                maxLength={80}
              />
            </Field>
          </div>
        )}

        {step === 1 && (
          <div className="stack">
            <h2>{t('firstRun.step2.title')}</h2>
            <Banner tone="warn">{t('firstRun.step2.hint')}</Banner>
            <Field label={t('firstRun.step2.ownerName')} required id="ownerName">
              <TextInput
                id="ownerName"
                value={ownerName}
                onChange={setOwnerName}
                placeholder={t('firstRun.step2.ownerNamePlaceholder')}
                maxLength={40}
                autoFocus
              />
            </Field>
            <Field label={t('firstRun.step2.pin')} required error={pinError} id="pin">
              <TextInput
                id="pin"
                type="password"
                inputMode="numeric"
                value={pin}
                onChange={(v) => setPin(v.replace(/\D/g, '').slice(0, 8))}
                invalid={pinError !== null}
              />
            </Field>
            <Field label={t('firstRun.step2.pinConfirm')} required error={pinMismatch} id="pin2">
              <TextInput
                id="pin2"
                type="password"
                inputMode="numeric"
                value={pinConfirm}
                onChange={(v) => setPinConfirm(v.replace(/\D/g, '').slice(0, 8))}
                invalid={pinMismatch !== null}
              />
            </Field>
          </div>
        )}

        {step === 2 && (
          <div className="stack">
            <h2>{t('firstRun.step3.title')}</h2>
            <div className="row wrap">
              <div className="grow">
                <Field label={t('firstRun.step3.paperWidth')} id="paper">
                  <Select<PaperWidth>
                    id="paper"
                    value={paperWidth}
                    onChange={setPaperWidth}
                    options={[
                      { value: 80, label: t('firstRun.step3.paper80') },
                      { value: 58, label: t('firstRun.step3.paper58') },
                    ]}
                  />
                </Field>
              </div>
              <div className="grow">
                <Field label={t('firstRun.step3.digits')} id="digits">
                  <Select<'western' | 'arabic'>
                    id="digits"
                    value={digits}
                    onChange={setDigits}
                    options={[
                      { value: 'western', label: t('firstRun.step3.digitsWestern') },
                      { value: 'arabic', label: t('firstRun.step3.digitsArabic') },
                    ]}
                  />
                </Field>
              </div>
              <div style={{ width: 140 }}>
                <Field label={t('firstRun.step3.currency')} id="currency">
                  <TextInput id="currency" value={currencyLabel} onChange={setCurrencyLabel} maxLength={6} />
                </Field>
              </div>
            </div>

            <div className="card card-tight">
              <strong>{t('firstRun.step3.summary')}</strong>
              <table className="table" style={{ marginBlockStart: 'var(--s-3)' }}>
                <tbody>
                  <tr>
                    <td>{t('firstRun.step1.storeName')}</td>
                    <td><strong>{storeName}</strong></td>
                  </tr>
                  <tr>
                    <td>{t('firstRun.step2.ownerName')}</td>
                    <td><strong>{ownerName}</strong></td>
                  </tr>
                  <tr>
                    <td>{t('firstRun.step3.paperWidth')}</td>
                    <td><strong>{paperWidth} mm</strong></td>
                  </tr>
                </tbody>
              </table>
            </div>

            {serverError !== null && <Banner tone="danger">{serverError}</Banner>}
          </div>
        )}

        <div className="row-between" style={{ marginBlockStart: 'var(--s-6)' }}>
          <Button
            variant="ghost"
            disabled={step === 0 || busy}
            onClick={() => setStep((s) => (s === 0 ? 0 : ((s - 1) as StepIndex)))}
          >
            {t('app.back')}
          </Button>

          {step < 2 ? (
            <Button
              variant="primary"
              size="lg"
              disabled={(step === 0 && !step1Ready) || (step === 1 && !step2Ready)}
              onClick={() => setStep((s) => ((s + 1) as StepIndex))}
            >
              {t('app.next')}
            </Button>
          ) : (
            <Button variant="primary" size="lg" disabled={busy || !step1Ready || !step2Ready} onClick={() => void submit()}>
              {busy ? t('app.saving') : t('firstRun.submit')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
