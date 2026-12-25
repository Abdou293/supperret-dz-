import { createPortal } from 'react-dom';
import type { ChangeEvent, ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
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
  type?: 'text' | 'password' | 'tel' | 'number' | 'date';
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

/** Open dialogs, oldest first. */
const openModals: symbol[] = [];

export function Modal({
  title,
  children,
  onClose,
  footer,
  size = 'md',
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  size?: 'md' | 'lg' | 'xl';
}): ReactNode {
  const { t } = useTranslation();
  // Only the dialog on top reacts to Escape: closing a preview must not close the form underneath.
  const [self] = useState(() => Symbol('modal'));
  useEffect(() => {
    openModals.push(self);
    return () => {
      openModals.splice(openModals.indexOf(self), 1);
    };
  }, [self]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && openModals[openModals.length - 1] === self) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, self]);

  // A click outside does NOT close: one stray touch must never throw away a half-typed invoice.
  return (
    <div className="modal-backdrop">
      <div className={size === 'md' ? 'modal' : `modal modal-${size}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="card-header modal-header">
          <h3>{title}</h3>
          <button type="button" className="modal-x" title={t('app.close')} onClick={onClose}>
            ✕
          </button>
        </div>
        {children}
        {footer !== undefined && <div className="modal-footer">{footer}</div>}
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

/** A row of tabs. Keyboard: arrows move, the panel is whatever the caller renders. */
export function Tabs<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string; badge?: number }[];
  onChange: (value: T) => void;
}): ReactNode {
  return (
    <div className="tabs" role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          className="tab"
          aria-selected={o.value === value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
          {o.badge !== undefined && o.badge > 0 && <span className="tab-badge">{o.badge}</span>}
        </button>
      ))}
    </div>
  );
}

/** "Are you sure?" — used before anything that cannot be undone. */
export function ConfirmModal({
  title,
  message,
  confirmLabel,
  danger = false,
  busy = false,
  onConfirm,
  onClose,
}: {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}): ReactNode {
  const { t } = useTranslation();
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('app.cancel')}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} disabled={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p>{message}</p>
    </Modal>
  );
}

/**
 * A "More ▾" menu for the less common actions of a table row. The panel is rendered in a
 * portal with fixed positioning, so it is never clipped by or overlapped with the scrolling
 * table; it opens upwards when there is no room below. Closes on outside click, scroll, resize and Escape.
 */
export function ActionMenu({
  label,
  items,
}: {
  label: string;
  items: { label: string; onSelect: () => void; danger?: boolean }[];
}): ReactNode {
  const [pos, setPos] = useState<{ top?: number; bottom?: number; inline: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const open = pos !== null;

  useEffect(() => {
    if (!open) return;
    const close = (): void => setPos(null);
    const onDown = (e: MouseEvent): void => {
      const n = e.target as Node;
      if (ref.current?.contains(n) !== true && panelRef.current?.contains(n) !== true) close();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    // Listen for scrolling only after the opening click has settled (the browser may still be scrolling the row into view).
    const timer = window.setTimeout(() => window.addEventListener('scroll', close, true), 250);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);

  const toggle = (): void => {
    if (open) { setPos(null); return; }
    const r = ref.current?.getBoundingClientRect();
    if (r === undefined) return;
    const rtl = document.documentElement.getAttribute('dir') === 'rtl';
    const inline = rtl ? r.left : window.innerWidth - r.right;
    const estimated = items.length * 40 + 16;
    const below = window.innerHeight - r.bottom;
    setPos(below >= estimated + 8 || r.top < estimated ? { top: r.bottom + 4, inline } : { bottom: window.innerHeight - r.top + 4, inline });
  };

  if (items.length === 0) return null;
  return (
    <div className="menu" ref={ref}>
      <Button size="sm" variant="ghost" onClick={toggle}>
        {label} ▾
      </Button>
      {pos !== null &&
        createPortal(
          <div className="menu-panel" role="menu" ref={panelRef} style={{ position: 'fixed', top: pos.top, bottom: pos.bottom, insetInlineEnd: pos.inline, insetBlockStart: pos.top ?? 'auto', zIndex: 1000 }}>
            {items.map((item) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                className="menu-item"
                data-danger={item.danger === true}
                onClick={() => {
                  setPos(null);
                  item.onSelect();
                }}
              >
                {item.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}

/** A row of choices where exactly one is on: faster than a dropdown when there are only a few. */
export function Chips<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (value: T) => void }): ReactNode {
  return (
    <div className="chips" role="group">
      {options.map((o) => (
        <button key={o.value} type="button" className="chip" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
