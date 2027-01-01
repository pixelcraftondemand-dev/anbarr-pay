import React, { useEffect, useRef, useState } from 'react';
import { useBackSteps } from '../lib/backButton';
import { copyText } from '../lib/copyText';

/**
 * The pieces every money screen is made of, so all of them look and work the same way:
 * a title, one question, and one main button.
 */

export const Icon: React.FC<{ name: string; className?: string }> = ({ name, className = 'text-[24px]' }) => (
  <span className={`material-symbols-outlined ${className}`} aria-hidden="true">
    {name}
  </span>
);

const roundButton =
  'w-12 h-12 shrink-0 rounded-full flex items-center justify-center text-ink hover:bg-surface-muted cursor-pointer disabled:opacity-40';

interface PageProps {
  title: string;
  /** One line under the title, only when the title does not already say it. */
  hint?: React.ReactNode;
  onBack?: () => void;
  /** Something small in the top right corner. */
  action?: React.ReactNode;
  /** A step inside a screen: the phone's Back button returns to the step before it. */
  inner?: boolean;
  children: React.ReactNode;
}

export const Page: React.FC<PageProps> = ({ title, hint, onBack, action, inner, children }) => {
  useBackSteps(inner ? 1 : 0);
  return (
    <div className={`mx-auto w-full max-w-lg px-5 pb-10 md:pt-8 ${onBack || action ? 'pt-3' : 'pt-6'}`}>
      {(onBack || action) && (
        <div className="-ml-3 mb-1 flex h-12 items-center justify-between">
          {onBack ? (
            <button type="button" aria-label="Back" onClick={onBack} className={roundButton}>
              <Icon name="arrow_back" className="text-[26px]" />
            </button>
          ) : (
            <span />
          )}
          {action}
        </div>
      )}
      <h1 className="font-display text-[1.75rem] leading-tight font-bold text-ink">{title}</h1>
      {hint && <p className="mt-2 text-base text-ink-muted">{hint}</p>}
      <div className="mt-6">{children}</div>
    </div>
  );
};

/** A whole page on top of the one somebody was on, for something they finish and then come back from. */
export const Cover: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => {
  useBackSteps(1);
  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-50 pt-phone pb-phone overflow-y-auto bg-surface">
      {children}
    </div>
  );
};

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  /** Words to show while it works; also switches the button off. */
  busy?: string | false;
};

const bigButton =
  'w-full min-h-14 px-5 rounded-full text-base font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-not-allowed';

type MainButtonProps = ButtonProps & {
  /** What still has to be done first. A press then says so: a button that does nothing leaves people stuck. */
  missing?: string | false | null;
};

export const MainButton: React.FC<MainButtonProps> = ({ busy, missing, disabled, onClick, className = '', children, ...rest }) => {
  const [asked, setAsked] = useState(false);
  return (
    <>
      {asked && missing && (
        <p role="alert" className="!mb-3 text-center text-base font-semibold text-danger">
          {missing}
        </p>
      )}
      <button
        type="button"
        {...rest}
        disabled={disabled || Boolean(busy)}
        onClick={
          missing
            ? (e) => {
                e.preventDefault();
                setAsked(true);
              }
            : onClick
        }
        className={`${bigButton} bg-primary hover:bg-primary-hover text-on-primary disabled:opacity-40 ${className}`}
      >
        {busy || children}
      </button>
    </>
  );
};

/** Looks like the main button, but goes somewhere outside the page: the dialler, a bank's page. */
export const MainLink: React.FC<React.AnchorHTMLAttributes<HTMLAnchorElement>> = ({ className = '', ...rest }) => (
  <a {...rest} className={`${bigButton} bg-primary hover:bg-primary-hover text-on-primary ${className}`} />
);

export const QuietButton: React.FC<ButtonProps> = ({ busy, disabled, className = '', children, ...rest }) => (
  <button
    type="button"
    {...rest}
    disabled={disabled || Boolean(busy)}
    className={`${bigButton} border border-border-strong bg-surface-card hover:bg-surface-muted text-ink disabled:opacity-50 ${className}`}
  >
    {busy || children}
  </button>
);

export const TextButton: React.FC<ButtonProps> = ({ busy, disabled, className = '', children, ...rest }) => (
  <button
    type="button"
    {...rest}
    disabled={disabled || Boolean(busy)}
    className={`min-h-11 px-2 text-base font-semibold text-primary hover:underline cursor-pointer disabled:opacity-50 ${className}`}
  >
    {busy || children}
  </button>
);

const NOTICE = {
  info: ['bg-primary-soft text-ink', 'info', 'text-primary'],
  good: ['bg-success-soft text-ink', 'check_circle', 'text-success'],
  careful: ['bg-warning-soft text-ink', 'error', 'text-warning'],
  bad: ['bg-danger-soft text-ink', 'error', 'text-danger'],
} as const;

export const Notice: React.FC<{ tone?: keyof typeof NOTICE; children: React.ReactNode; className?: string }> = ({
  tone = 'info',
  children,
  className = '',
}) => {
  const [box, icon, colour] = NOTICE[tone];
  return (
    <div
      role={tone === 'bad' ? 'alert' : 'status'}
      className={`flex items-start gap-3 rounded-2xl px-4 py-3.5 text-[15px] leading-snug ${box} ${className}`}
    >
      <Icon name={icon} className={`text-[22px] shrink-0 ${colour}`} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
};

/** White panel with rows in it, split by thin lines. */
export const List: React.FC<{ title?: string; action?: React.ReactNode; children: React.ReactNode; className?: string }> = ({
  title,
  action,
  children,
  className = '',
}) => (
  <section className={className}>
    {(title || action) && (
      <div className="mb-2 flex min-h-8 items-center justify-between gap-3">
        <h2 className="font-display text-base font-semibold text-ink">{title}</h2>
        {action}
      </div>
    )}
    <ul className="divide-y divide-border overflow-hidden rounded-3xl border border-border bg-surface-card">{children}</ul>
  </section>
);

interface RowProps {
  icon?: string;
  /** Drawn instead of the icon: a person's initials, a logo. */
  lead?: React.ReactNode;
  title: React.ReactNode;
  detail?: React.ReactNode;
  /** On the right: an amount, a switch. Rows that open something get an arrow by themselves. */
  end?: React.ReactNode;
  onClick?: () => void;
  href?: string;
  /** Not ready yet: drawn quietly, with this word on the right. */
  later?: string;
  danger?: boolean;
}

export const Row: React.FC<RowProps> = ({ icon, lead, title, detail, end, onClick, href, later, danger }) => {
  const inside = (
    <>
      {lead ?? (icon && <Icon name={icon} className={`text-[26px] shrink-0 ${danger ? 'text-danger' : later ? 'text-ink-subtle' : 'text-primary'}`} />)}
      <span className="min-w-0 flex-1">
        <span className={`block text-[17px] leading-snug font-semibold ${danger ? 'text-danger' : later ? 'text-ink-muted' : 'text-ink'}`}>
          {title}
        </span>
        {detail && <span className="mt-0.5 block text-[15px] leading-snug text-ink-muted">{detail}</span>}
      </span>
      {later ? <span className="shrink-0 text-sm font-semibold text-ink-subtle">{later}</span> : end}
      {!end && !later && (onClick || href) && <Icon name="chevron_right" className="text-[22px] shrink-0 text-ink-subtle" />}
    </>
  );
  const look = 'flex w-full min-h-16 items-center gap-4 px-4 py-3 text-left';
  return (
    <li>
      {href ? (
        <a href={href} className={`${look} hover:bg-surface-muted`} onClick={onClick && ((e) => { e.preventDefault(); onClick(); })}>
          {inside}
        </a>
      ) : onClick ? (
        <button type="button" onClick={onClick} className={`${look} hover:bg-surface-muted cursor-pointer`}>
          {inside}
        </button>
      ) : (
        <div className={look}>{inside}</div>
      )}
    </li>
  );
};

export const inputLook =
  'w-full h-14 px-4 rounded-2xl border border-border-strong bg-surface-card text-lg text-ink placeholder:text-ink-subtle focus:border-primary focus:outline-2 focus:outline-primary/40';

interface FieldProps {
  id: string;
  label: string;
  hint?: React.ReactNode;
  error?: string | null;
  children: React.ReactNode;
}

export const Field: React.FC<FieldProps> = ({ id, label, hint, error, children }) => (
  <div>
    <label htmlFor={id} className="mb-2 block text-base font-semibold text-ink">
      {label}
    </label>
    {children}
    {error ? (
      <p role="alert" className="mt-2 text-[15px] font-semibold text-danger">
        {error}
      </p>
    ) : (
      hint && <div className="mt-2 text-[15px] text-ink-muted">{hint}</div>
    )}
  </div>
);

/** "1,250.5" → 1250.5; null until it is an amount somebody could pay. */
export function amountFrom(text: string): number | null {
  const clean = text.replace(/[,\s]/g, '');
  if (!/^\d*\.?\d{0,2}$/.test(clean)) return null;
  const amount = Number(clean);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

interface AmountInputProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  currency?: string;
  autoFocus?: boolean;
  disabled?: boolean;
}

export const AmountInput: React.FC<AmountInputProps> = ({ id, value, onChange, currency = 'SLE', autoFocus, disabled }) => (
  <div className="flex h-20 items-center gap-3 rounded-3xl border border-border-strong bg-surface-card px-5 focus-within:border-primary focus-within:outline-2 focus-within:outline-primary/40">
    <span className="font-display text-xl font-semibold text-ink-muted" aria-hidden="true">
      {currency}
    </span>
    <input
      id={id}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      autoFocus={autoFocus}
      disabled={disabled}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/[^0-9.,]/g, ''))}
      placeholder="0.00"
      className="h-full w-full min-w-0 bg-transparent font-display text-[2.25rem] font-bold text-ink tabular-nums placeholder:text-border-strong focus:outline-none"
    />
  </div>
);

const chosenLook = 'border-primary bg-primary-soft';

/** Amounts people often use: one tap instead of typing. */
export const QuickAmounts: React.FC<{ amounts: number[]; value: number | null; onPick: (amount: number) => void }> = ({
  amounts,
  value,
  onPick,
}) => (
  <div className="flex flex-wrap gap-2" role="group" aria-label="Quick amounts">
    {amounts.map((amount) => (
      <button
        key={amount}
        type="button"
        aria-pressed={value === amount}
        onClick={() => onPick(amount)}
        className={`min-h-12 rounded-full border px-5 text-base font-semibold tabular-nums cursor-pointer ${
          value === amount ? `${chosenLook} text-primary` : 'border-border-strong bg-surface-card text-ink'
        }`}
      >
        {amount}
      </button>
    ))}
  </div>
);

export interface Option {
  value: string;
  title: string;
  detail?: string;
}

/** Pick one of a few. All of them stay in view, so nobody has to open a list to see them. */
export const Choices: React.FC<{ label: string; options: Option[]; value: string | null; onChange: (value: string) => void }> = ({
  label,
  options,
  value,
  onChange,
}) => (
  <div role="radiogroup" aria-label={label}>
    <p className="mb-2 text-base font-semibold text-ink">{label}</p>
    <div className="space-y-2">
      {options.map((option) => {
        const chosen = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={chosen}
            onClick={() => onChange(option.value)}
            className={`flex min-h-14 w-full items-center gap-3 rounded-2xl border px-4 py-2.5 text-left cursor-pointer ${
              chosen ? chosenLook : 'border-border-strong bg-surface-card'
            }`}
          >
            <Icon
              name={chosen ? 'radio_button_checked' : 'radio_button_unchecked'}
              className={`text-[24px] shrink-0 ${chosen ? 'text-primary' : 'text-ink-subtle'}`}
            />
            <span className="min-w-0 flex-1">
              <span className="block text-[17px] leading-snug font-semibold text-ink">{option.title}</span>
              {option.detail && <span className="block text-[15px] leading-snug text-ink-muted">{option.detail}</span>}
            </span>
          </button>
        );
      })}
    </div>
  </div>
);

/** One line that says something is still going on, and that nobody has to press anything. */
export const Waiting: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p role="status" className="flex items-center justify-center gap-2.5 text-base text-ink-muted">
    <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-primary motion-safe:animate-pulse" aria-hidden="true" />
    {children}
  </p>
);

/** Digits people read out, type somewhere else or show to somebody. */
export const BigCode: React.FC<{ label: string; code: string; what?: string }> = ({ label, code, what }) => (
  <div className="rounded-3xl border border-border bg-surface-card px-4 py-5 text-center">
    {label && <p className="text-base text-ink-muted">{label}</p>}
    <p className="mt-1 font-display text-[2rem] leading-tight font-bold break-words text-ink tabular-nums select-all">{code}</p>
    {what && (
      <div className="mt-2">
        <CopyButton text={code} what={what} />
      </div>
    )}
  </div>
);

/** One tap copies. The button itself says so, so nothing else has to. */
export const CopyButton: React.FC<{ text: string; what: string; light?: boolean; className?: string }> = ({
  text,
  what,
  light,
  className = '',
}) => {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      aria-label={copied ? `${what} copied` : `Copy ${what}`}
      onClick={async () => {
        if (!(await copyText(text))) return;
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 2000);
      }}
      className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-[15px] font-semibold cursor-pointer ${
        light ? 'text-white hover:bg-white/15' : 'text-primary hover:bg-primary-soft'
      } ${className}`}
    >
      <Icon name={copied ? 'check' : 'content_copy'} className="text-[20px]" />
      <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
    </button>
  );
};

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'AP';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export const Face: React.FC<{ name: string; big?: boolean }> = ({ name, big }) => (
  <span
    aria-hidden="true"
    className={`shrink-0 rounded-full bg-coral font-display font-semibold text-on-coral flex items-center justify-center ${
      big ? 'w-16 h-16 text-xl' : 'w-11 h-11 text-[15px]'
    }`}
  >
    {initials(name)}
  </span>
);

interface SheetProps {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}

/** Slides over the bottom of the screen on phones, and sits in the middle on wide screens. */
export const Sheet: React.FC<SheetProps> = ({ title, onClose, children }) => {
  useBackSteps(1);
  return (
  <div
    role="dialog"
    aria-modal="true"
    aria-label={title}
    onClick={(e) => e.target === e.currentTarget && onClose()}
    className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-4"
  >
    <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-surface-card px-5 pt-3 pb-safe sm:rounded-3xl sm:pb-5">
      <div className="mb-2 flex min-h-12 items-center justify-between gap-3">
        <h2 className="font-display text-xl leading-snug font-bold text-ink">{title}</h2>
        <button type="button" aria-label="Close" onClick={onClose} className={`${roundButton} -mr-3`}>
          <Icon name="close" />
        </button>
      </div>
      <div className="pb-4">{children}</div>
    </div>
  </div>
  );
};

export const Switch: React.FC<{ on: boolean; label: string; disabled?: boolean; onChange: () => void }> = ({
  on,
  label,
  disabled,
  onChange,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={on}
    aria-label={label}
    disabled={disabled}
    onClick={onChange}
    className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
      on ? 'bg-primary' : 'bg-border-strong'
    }`}
  >
    <span className={`inline-block h-6 w-6 rounded-full bg-white transition-transform ${on ? 'translate-x-7' : 'translate-x-1'}`} />
  </button>
);

const RESULT = {
  good: ['check', 'bg-success-soft text-success'],
  waiting: ['schedule', 'bg-warning-soft text-warning'],
  bad: ['close', 'bg-danger-soft text-danger'],
} as const;

interface ResultProps {
  tone: keyof typeof RESULT;
  title: string;
  detail?: React.ReactNode;
  /** A code to show or type, between the words and the buttons. */
  extra?: React.ReactNode;
  children?: React.ReactNode;
}

/** The last page of anything that moves money: what happened, in one line. */
export const Result: React.FC<ResultProps> = ({ tone, title, detail, extra, children }) => {
  const [icon, look] = RESULT[tone];
  return (
    <div className="mx-auto flex min-h-[70dvh] w-full max-w-lg flex-col px-5 pt-16 pb-8 text-center">
      <div role={tone === 'bad' ? 'alert' : 'status'}>
        <span className={`mx-auto flex h-20 w-20 items-center justify-center rounded-full ${look}`}>
          <Icon name={icon} className="text-[44px]" />
        </span>
        <h1 className="mt-6 font-display text-[1.75rem] leading-tight font-bold text-ink">{title}</h1>
        {detail && <p className="mx-auto mt-2 max-w-sm text-base text-ink-muted">{detail}</p>}
      </div>
      {extra && <div className="mt-6">{extra}</div>}
      <div className="mt-auto space-y-3 pt-10">{children}</div>
    </div>
  );
};

/** What an empty list says: what will be here, not just that nothing is. */
export const Empty: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="rounded-3xl border border-dashed border-border-strong px-5 py-8 text-center text-base text-ink-muted">{children}</p>
);
