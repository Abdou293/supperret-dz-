import type { ChangeEvent, ReactNode } from 'react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../store/app.store.js';

/**
 * The small set of UI primitives the whole app is built from.
 *
 * Deliberately plain: no component library, no runtime CSS-in-JS. On a 4 GB
 * shop PC the till must paint in one frame, and a 700-line stylesheet plus
 * these primitives does the job with no measurable cost.
 */

export function Spinner({ label }: { label?: string }): ReactNode {
  return (
    <span className="row" role="status" aria-live="polite">
      <span className="spinner" />
      {label !== undefined && <span className="muted">{label}</span>}
    </span>
  );
}

export function Card({
  title,
  action,
  children,
  tight = false,
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  tight?: boolean;
}): ReactNode {
  return (
    <section className={tight ? 'card card-tight' : 'card'}>
      {(title !== undefined || action !== undefined) && (
        <header className="card-header">
          {title !== undefined ? <h3>{title}</h3> : <span />}
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export interface FieldProps {
  label: string;
  hint?: string;
  error?: string | null;
  required?: boolean;
  children: ReactNode;
  id?: string;
}

export function Field({ label, hint, error, required = false, children, id }: FieldProps): ReactNode {
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
        {required && <span style={{ color: 'var(--c-danger)' }}> *</span>}
      </label>
      {children}
      {error !== null && error !== undefined && error !== '' ? (
        <span className="field-error" role="alert">
          {error}
        </span>
      ) : (
        hint !== undefined && <span className="field-hint">{hint}</span>
      )}
    </div>
  );
}

export function TextInput({
  id,
  value,
  onChange,
  placeholder,
  invalid = false,
  autoFocus = false,
  maxLength,
  type = 'text',
  inputMode,
  disabled = false,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  invalid?: boolean;
  autoFocus?: boolean;
  maxLength?: number;
  type?: 'text' | 'password' | 'tel' | 'number';
  inputMode?: 'text' | 'numeric' | 'tel' | 'decimal';
  disabled?: boolean;
}): ReactNode {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);

  return (
    <input
      ref={ref}
      id={id}
      className="input"
      type={type}
      inputMode={inputMode}
      value={value}
      placeholder={placeholder}
      maxLength={maxLength}
      disabled={disabled}
      aria-invalid={invalid}
      onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
    />
  );
}

export function Select<T extends string | number>({
  id,
  value,
  options,
  onChange,
  disabled = false,
}: {
  id?: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}): ReactNode {
  return (
    <select
      id={id}
      className="select"
      value={String(value)}
      disabled={disabled}
      onChange={(e) => {
        const picked = options.find((o) => String(o.value) === e.target.value);
        if (picked !== undefined) onChange(picked.value);
      }}
    >
      {options.map((o) => (
        <option key={String(o.value)} value={String(o.value)}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Button({
  children,
  onClick,
  variant = 'default',
  size = 'md',
  disabled = false,
  block = false,
  type = 'button',
  title,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: 'default' | 'primary' | 'danger' | 'ghost';
  size?: 'sm' | 'md' | 'lg';
  disabled?: boolean;
  block?: boolean;
  type?: 'button' | 'submit';
  title?: string;
}): ReactNode {
  const classes = ['btn'];
  if (variant === 'primary') classes.push('btn-primary');
  if (variant === 'danger') classes.push('btn-danger');
  if (variant === 'ghost') classes.push('btn-ghost');
  if (size === 'lg') classes.push('btn-lg');
  if (size === 'sm') classes.push('btn-sm');
  if (block) classes.push('btn-block');

  return (
    <button type={type} className={classes.join(' ')} onClick={onClick} disabled={disabled} title={title}>
      {children}
    </button>
  );
}

export function Banner({
  tone = 'info',
  children,
  action,
}: {
  tone?: 'info' | 'warn' | 'danger' | 'ok';
  children: ReactNode;
  action?: ReactNode;
}): ReactNode {
  const cls = tone === 'info' ? 'banner' : `banner banner-${tone}`;
  return (
    <div className={cls} role={tone === 'danger' ? 'alert' : 'status'}>
      <span className="grow">{children}</span>
      {action}
    </div>
  );
}

export function Badge({
  children,
  tone = 'default',
}: {
  children: ReactNode;
  tone?: 'default' | 'ok' | 'warn' | 'danger' | 'primary';
}): ReactNode {
  const cls = tone === 'default' ? 'badge' : `badge badge-${tone}`;
  return <span className={cls}>{children}</span>;
}

export function Modal({
  title,
  children,
  onClose,
  footer,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
}): ReactNode {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="card-header">
          <h3>{title}</h3>
        </div>
        {children}
        {footer !== undefined && <div className="row" style={{ marginBlockStart: 'var(--s-5)', justifyContent: 'flex-end' }}>{footer}</div>}
      </div>
    </div>
  );
}

/** The toast host. Mounted once, near the root. */
export function ToastHost(): ReactNode {
  const toasts = useAppStore((s) => s.toasts);
  const dismiss = useAppStore((s) => s.dismissToast);

  return (
    <div className="toast-host">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={t.tone === 'info' ? 'toast' : `toast toast-${t.tone}`}
          role={t.tone === 'error' ? 'alert' : 'status'}
          onClick={() => dismiss(t.id)}
        >
          {t.text}
        </div>
      ))}
    </div>
  );
}

/** Arabic / French switch. Available even before login. */
export function LanguageSwitch(): ReactNode {
  const { t } = useTranslation();
  const language = useAppStore((s) => s.settings.language);
  const setLanguage = useAppStore((s) => s.setLanguage);

  return (
    <div className="row" role="group" aria-label={t('app.language')}>
      <Button
        size="sm"
        variant={language === 'ar' ? 'primary' : 'ghost'}
        onClick={() => void setLanguage('ar')}
      >
        {t('app.arabic')}
      </Button>
      <Button
        size="sm"
        variant={language === 'fr' ? 'primary' : 'ghost'}
        onClick={() => void setLanguage('fr')}
      >
        {t('app.french')}
      </Button>
    </div>
  );
}

/** First letter of a name, for the login tiles. */
export function Avatar({ name }: { name: string }): ReactNode {
  const initial = Array.from(name.trim())[0] ?? '؟';
  return <span className="avatar" aria-hidden="true">{initial}</span>;
}
