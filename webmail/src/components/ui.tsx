import { ChevronDown, CloudOff, RotateCw, X, type LucideIcon } from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { EmailAddress, MailError } from '../mail';
import { displayName } from '../state/format';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'quiet' | 'danger';
  icon?: LucideIcon;
};

export function Button({ variant = 'secondary', icon: Icon, children, className = '', type = 'button', ...rest }: ButtonProps) {
  return (
    <button type={type} className={`button button-${variant} ${className}`} {...rest}>
      {Icon && <Icon size={17} aria-hidden="true" />}
      {children}
    </button>
  );
}

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon: LucideIcon; shortcut?: string; filled?: boolean };

export function IconButton({ label, icon: Icon, shortcut, filled, className = '', ...rest }: IconButtonProps) {
  return (
    <button type="button" className={`icon-button ${className}`} aria-label={label} title={shortcut ? `${label} (${shortcut})` : label} {...rest}>
      <Icon size={18} aria-hidden="true" fill={filled ? 'currentColor' : 'none'} />
    </button>
  );
}

export function Avatar({ address, size = 36 }: { address: EmailAddress | undefined; size?: number }) {
  const name = displayName(address);
  const words = name.replace(/[^\p{L}\p{M}\p{N}\s]/gu, '').split(/\s+/).filter(Boolean);
  const first = (word: string | undefined) => (word ? ([...new Intl.Segmenter().segment(word)][0]?.segment ?? '') : '');
  const initials = `${first(words[0])}${words.length > 1 ? first(words.at(-1)) : ''}`.toUpperCase();
  const tone = [...(address?.email ?? name)].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 6;
  return (
    <span className="avatar" data-tone={tone} style={{ width: size, height: size, fontSize: size * 0.37 }} aria-hidden="true">
      {initials || '?'}
    </span>
  );
}

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}

/** Native modal dialog: the browser traps focus, handles Escape and restores focus. */
export function Dialog({ title, onClose, children, footer, className = '' }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return (
    // The click only catches the backdrop; the keyboard way out is Escape.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog
      ref={ref}
      className={`dialog ${className}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => event.target === ref.current && onClose()}
    >
      <div className="dialog-body">
        <header className="dialog-header">
          <h2 id={titleId}>{title}</h2>
          <IconButton label="Close" icon={X} onClick={onClose} />
        </header>
        <div className="dialog-content">{children}</div>
        {footer && <footer className="dialog-footer">{footer}</footer>}
      </div>
    </dialog>
  );
}

export function ConfirmDialog({ title, children, action, onConfirm, onClose }: { title: string; children: ReactNode; action: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <Dialog
      title={title}
      onClose={onClose}
      className="dialog-small"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="danger" onClick={() => { onClose(); onConfirm(); }}>{action}</Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}

export interface MenuItem {
  label: string;
  icon?: LucideIcon;
  onSelect: () => void;
  checked?: boolean;
  detail?: string;
  danger?: boolean;
}

interface MenuProps {
  label: string;
  items: MenuItem[];
  trigger?: ReactNode;
  icon?: LucideIcon;
  className?: string;
  align?: 'start' | 'end';
  side?: 'below' | 'above';
  disabled?: boolean;
}

export function Menu({ label, items, trigger, icon: Icon, className, align = 'start', side = 'below', disabled }: MenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const radio = items.some((item) => item.checked !== undefined);

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>('[aria-checked="true"], [role^="menuitem"]')?.focus();
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const options = [...(list.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const index = options.indexOf(document.activeElement as HTMLElement);
    const move: Record<string, number> = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: options.length - 1 };
    if (event.key in move) options.at((move[event.key] ?? 0) % options.length)?.focus();
    else if (event.key === 'Escape') close();
    else if (event.key === 'Tab') setOpen(false);
    else if (event.key !== 'Enter' && event.key !== ' ') return;
    if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Tab') event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div className="menu" ref={root}>
      <button
        type="button" ref={button} className={className ?? 'icon-button'} aria-haspopup="menu" aria-expanded={open} disabled={disabled}
        aria-label={label} title={label} onClick={() => setOpen(!open)}
      >
        {trigger ?? (Icon ? <Icon size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />)}
      </button>
      {open && (
        <div ref={list} role="menu" tabIndex={-1} aria-label={label} className="menu-list" data-align={align} data-side={side} onKeyDown={onKeyDown}>
          {items.map((item) => (
            <button
              key={item.label} type="button" tabIndex={-1} className="menu-item" data-danger={item.danger || undefined}
              role={radio ? 'menuitemradio' : 'menuitem'} aria-checked={radio ? Boolean(item.checked) : undefined}
              onClick={() => { close(); item.onSelect(); }}
            >
              {item.icon && <item.icon size={17} aria-hidden="true" />}
              <span className="menu-label">
                {item.label}
                {item.detail && <small>{item.detail}</small>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Switch({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void }) {
  const id = useId();
  return (
    <div className="switch-row">
      <div>
        <label htmlFor={id}>{label}</label>
        {hint && <p id={`${id}-hint`} className="hint">{hint}</p>}
      </div>
      <input id={id} type="checkbox" role="switch" aria-checked={checked} className="switch" checked={checked} aria-describedby={hint ? `${id}-hint` : undefined} onChange={(event) => onChange(event.target.checked)} />
    </div>
  );
}

export function Choice<T extends string | number>({ legend, value, options, onChange, hideLegend }: { legend: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void; hideLegend?: boolean }) {
  const name = useId();
  return (
    <fieldset className="choice">
      <legend className={hideLegend ? 'visually-hidden' : undefined}>{legend}</legend>
      <div className="choice-options">
        {options.map((option) => (
          <label key={option.value}>
            <input type="radio" name={name} checked={option.value === value} onChange={() => onChange(option.value)} />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function EmptyState({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <span className="empty-icon"><Icon size={24} strokeWidth={1.6} aria-hidden="true" /></span>
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ what, error, onRetry }: { what: string; error: MailError; onRetry: () => void }) {
  return (
    <div role="alert">
      <EmptyState icon={CloudOff} title={error.code === 'offline' ? 'Not available offline' : `Couldn’t load ${what}`} action={<Button icon={RotateCw} onClick={onRetry}>Try again</Button>}>
        {error.message}
      </EmptyState>
    </div>
  );
}

export function Notice({ tone = 'info', icon: Icon, title, children, actions }: { tone?: 'info' | 'warning' | 'danger'; icon: LucideIcon; title?: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="notice" data-tone={tone}>
      <Icon size={18} aria-hidden="true" />
      <div className="notice-text">
        {title && <strong>{title}</strong>}
        {children}
      </div>
      {actions && <div className="notice-actions">{actions}</div>}
    </div>
  );
}

export function Loading({ label, rows = 4 }: { label: string; rows?: number }) {
  return (
    <div className="loading" role="status">
      <span className="visually-hidden">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <span key={index} className="skeleton" style={{ width: `${92 - ((index * 23) % 45)}%` }} />
      ))}
    </div>
  );
}
