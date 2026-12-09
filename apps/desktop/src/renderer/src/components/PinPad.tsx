import type { ReactNode } from 'react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { toArabicDigits } from '@grocerypos/shared';
import { useAppStore } from '../store/app.store.js';
import { Button } from './ui.jsx';

/**
 * The PIN pad.
 *
 * Works two ways at once, because shops differ: a touch screen taps the
 * buttons, a keyboard types the digits (including the numeric keypad) and
 * presses Enter. Both paths drive the same state, so there is no "touch mode".
 *
 * The PIN is never shown — only filled dots — so a customer leaning over the
 * counter learns nothing.
 */
export function PinPad({
  value,
  onChange,
  onSubmit,
  maxLength = 8,
  disabled = false,
  busy = false,
}: {
  value: string;
  onChange: (next: string) => void;
  onSubmit: () => void;
  maxLength?: number;
  disabled?: boolean;
  busy?: boolean;
}): ReactNode {
  const { t } = useTranslation();
  const digits = useAppStore((s) => s.settings.digits);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (disabled || busy) return;
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        if (value.length < maxLength) onChange(value + e.key);
        return;
      }
      if (e.key === 'Backspace') {
        e.preventDefault();
        onChange(value.slice(0, -1));
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        if (value.length >= 4) onSubmit();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        onChange('');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [value, maxLength, disabled, busy, onChange, onSubmit]);

  const label = (digit: string): string => (digits === 'arabic' ? toArabicDigits(digit) : digit);
  const press = (digit: string): void => {
    if (value.length < maxLength) onChange(value + digit);
  };

  return (
    <div>
      <div className="pin-display" aria-label={t('login.pin')} role="img">
        {Array.from({ length: Math.max(4, value.length) }, (_, i) => (
          <span key={i} className="pin-dot" data-filled={i < value.length} />
        ))}
      </div>

      <div className="pinpad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <Button key={d} onClick={() => press(d)} disabled={disabled || busy}>
            {label(d)}
          </Button>
        ))}
        <Button variant="ghost" onClick={() => onChange('')} disabled={disabled || busy}>
          {t('login.clear')}
        </Button>
        <Button onClick={() => press('0')} disabled={disabled || busy}>
          {label('0')}
        </Button>
        <Button
          variant="primary"
          onClick={onSubmit}
          disabled={disabled || busy || value.length < 4}
          title={t('login.enter')}
        >
          {busy ? '…' : '⏎'}
        </Button>
      </div>
    </div>
  );
}
