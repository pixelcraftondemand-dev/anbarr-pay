import React, { useEffect, useRef, useState } from 'react';
import { api, formatSLE, ussdCodeIn, type MobileMoneyMovement } from '../../lib/api';
import { cannotDialCodes, dialHref } from '../../lib/nativeApp';
import type { UserProfile, WorkspaceSnapshot } from '../../types';

type Step = 'choose' | 'amount' | 'code' | 'done';

interface AddMoneyFlowProps {
  user?: UserProfile;
  availableBalance: number;
  /** Opens straight on the amount, filled in: used when a checkout needs exactly this much more. */
  initialAmount?: number;
  onClose: () => void;
  onUpdated: (snapshot: WorkspaceSnapshot, message: string) => void;
}

/**
 * Add money: choose where from, type the amount, then dial one code from any Orange Money or
 * Afrimoney phone. The code counts down; the balance updates by itself once the phone approves.
 */
export const AddMoneyFlow: React.FC<AddMoneyFlowProps> = ({ user, availableBalance, initialAmount, onClose, onUpdated }) => {
  const [step, setStep] = useState<Step>(initialAmount ? 'amount' : 'choose');
  const [amount, setAmount] = useState(initialAmount ? (Math.ceil(initialAmount * 100) / 100).toFixed(2) : '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [movement, setMovement] = useState<MobileMoneyMovement | null>(null);
  const attemptKey = useRef<string | null>(null);

  const numeric = Number(amount.replace(/,/g, '').trim());
  const amountOk = Number.isFinite(numeric) && numeric > 0;

  const startCode = async () => {
    if (!amountOk || busy) return;
    setError(null);
    setBusy(true);
    // One key per attempt: a double tap or a retry on a weak connection gets the same code.
    attemptKey.current ??= `dep-${crypto.randomUUID()}`;
    try {
      const res = await api.deposit({
        amount: numeric,
        channel: 'mobile_money',
        note: 'Mobile money top-up',
        idempotencyKey: attemptKey.current,
      });
      if (res.movement) {
        attemptKey.current = null;
        if (res.movement.status === 'failed') {
          setError(res.movement.failureReason || 'We could not get a code right now. Try again.');
          return;
        }
        setMovement(res.movement);
        setStep('code');
        return;
      }
      // Local development without mobile money: the deposit completes at once.
      if (res.snapshot) onUpdated(res.snapshot, `Added ${formatSLE(numeric)} to your wallet`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'We could not get a code right now. Try again.');
    } finally {
      setBusy(false);
    }
  };

  // While the code is out, ask the server every few seconds whether the phone approved it.
  useEffect(() => {
    if (step !== 'code' || !movement || movement.status !== 'processing') return;
    let stopped = false;
    const timer = window.setInterval(async () => {
      try {
        const { movement: latest } = await api.getMovement(movement.id);
        if (stopped) return;
        if (latest.status === 'completed') {
          stopped = true;
          window.clearInterval(timer);
          const snapshot = await api.me();
          onUpdated(snapshot, `Added ${formatSLE(latest.amount)} to your wallet`);
          setMovement(latest);
          setStep('done');
        } else if (latest.status !== movement.status) {
          setMovement(latest);
        }
      } catch {
        // Mobile data drops often: keep asking.
      }
    }, 4000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [step, movement, onUpdated]);

  if (step === 'choose') {
    return (
      <div
        className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-money-title"
        onClick={(e) => e.target === e.currentTarget && onClose()}
      >
        <div className="w-full max-w-md bg-surface-card rounded-t-3xl sm:rounded-3xl px-5 pt-3 pb-8 shadow-2xl">
          <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-border sm:hidden" aria-hidden="true" />
          <h2 id="add-money-title" className="sr-only">Add money</h2>
          <ul className="space-y-1">
            <SourceOption
              icon="smartphone"
              title="Add from mobile money"
              detail="Orange Money or Afrimoney"
              onClick={() => setStep('amount')}
            />
            <SourceOption icon="credit_card" title="Add money from card" detail="Coming soon" disabled />
            <SourceOption icon="account_balance" title="Add from a bank account" detail="Coming soon" disabled />
          </ul>
        </div>
      </div>
    );
  }

  const code = ussdCodeIn(movement?.payerInstruction);

  return (
    <div className="fixed inset-0 z-50 bg-surface-card sm:bg-black/50 sm:flex sm:items-center sm:justify-center" role="dialog" aria-modal="true" aria-labelledby="add-money-heading">
      <div className="h-full w-full sm:h-auto sm:max-h-[92vh] sm:max-w-md sm:rounded-3xl bg-surface-card flex flex-col px-5 pt-4 pb-6 sm:shadow-2xl overflow-y-auto">
        <div className="flex items-center h-12">
          <button
            type="button"
            aria-label={step === 'amount' && !initialAmount ? 'Back' : 'Close'}
            onClick={() => (step === 'amount' && !initialAmount ? setStep('choose') : onClose())}
            className="-ml-2 w-11 h-11 rounded-full flex items-center justify-center text-ink hover:bg-surface-muted cursor-pointer"
          >
            <span className="material-symbols-outlined text-[26px]" aria-hidden="true">arrow_back</span>
          </button>
        </div>

        {step === 'amount' && (
          <form
            className="flex-1 flex flex-col"
            onSubmit={(e) => {
              e.preventDefault();
              void startCode();
            }}
          >
            <h1 id="add-money-heading" className="font-display text-[1.75rem] leading-tight font-bold text-ink mt-2">
              Add from mobile money
            </h1>

            <div className="mt-6">
              <span className="block text-sm font-medium text-ink-muted mb-2">Wallet to</span>
              <div className="rounded-2xl bg-surface-muted px-4 py-3">
                <div className="text-base font-semibold text-ink">{user?.handle || 'Your Anbarr wallet'}</div>
                <div className="text-sm text-ink-muted tabular-nums">{formatSLE(availableBalance)}</div>
              </div>
            </div>

            <div className="mt-5">
              <label htmlFor="add-money-amount" className="block text-sm font-medium text-ink-muted mb-2">
                Amount to add (SLE)
              </label>
              <input
                id="add-money-amount"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                autoFocus
                value={amount}
                onChange={(e) => {
                  setAmount(e.target.value.replace(/[^0-9.,]/g, ''));
                  attemptKey.current = null;
                  setError(null);
                }}
                placeholder="0.00"
                className="w-full h-14 px-4 rounded-2xl bg-surface-muted border border-transparent focus:border-primary focus:outline-none font-display text-2xl font-semibold text-ink tabular-nums placeholder:text-ink-subtle"
              />
            </div>

            {error && (
              <p role="alert" className="mt-3 text-sm font-medium text-danger">
                {error}
              </p>
            )}

            <div className="flex-1 min-h-8" />
            <button
              type="submit"
              disabled={!amountOk || busy}
              className="w-full h-14 rounded-full bg-primary hover:bg-primary-hover disabled:opacity-40 text-on-primary text-base font-semibold cursor-pointer disabled:cursor-not-allowed"
            >
              {busy ? 'Getting your code…' : 'Continue'}
            </button>
          </form>
        )}

        {step === 'code' && movement && (
          <CodeStep
            movement={movement}
            code={code}
            onNewCode={() => {
              setMovement(null);
              setStep('amount');
            }}
            onClose={onClose}
          />
        )}

        {step === 'done' && movement && (
          <div className="flex-1 flex flex-col items-center text-center pt-10" role="status">
            <span className="w-16 h-16 rounded-full bg-success-soft text-success flex items-center justify-center">
              <span className="material-symbols-outlined text-[36px]" aria-hidden="true">check</span>
            </span>
            <h1 id="add-money-heading" className="font-display text-2xl font-bold text-ink mt-5">
              {formatSLE(movement.amount)} added
            </h1>
            <p className="text-sm text-ink-muted mt-1">It's in your wallet now.</p>
            <div className="flex-1 min-h-8" />
            <button
              type="button"
              onClick={onClose}
              className="w-full h-14 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-base font-semibold cursor-pointer"
            >
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

const SourceOption: React.FC<{
  icon: string;
  title: string;
  detail: string;
  disabled?: boolean;
  onClick?: () => void;
}> = ({ icon, title, detail, disabled, onClick }) => (
  <li>
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="w-full flex items-center gap-4 px-2 py-3 rounded-2xl text-left hover:bg-surface-muted disabled:hover:bg-transparent cursor-pointer disabled:cursor-default"
    >
      <span
        className={`w-12 h-12 shrink-0 rounded-full flex items-center justify-center ${
          disabled ? 'bg-surface-muted text-ink-subtle' : 'bg-primary text-on-primary'
        }`}
      >
        <span className="material-symbols-outlined text-[24px]" aria-hidden="true">{icon}</span>
      </span>
      <span className="min-w-0">
        <span className={`block text-base font-medium ${disabled ? 'text-ink-subtle' : 'text-ink'}`}>{title}</span>
        <span className="block text-sm text-ink-muted">{detail}</span>
      </span>
    </button>
  </li>
);

/**
 * The code to dial, with its countdown. Also used by the embedded checkout (inside a shop's page)
 * when a buyer adds the difference for an order.
 */
export const CodeStep: React.FC<{
  movement: MobileMoneyMovement;
  code: string | null;
  onNewCode: () => void;
  onClose: () => void;
  /** Words for the close button on the expired screen. */
  closeLabel?: string;
}> = ({ movement, code, onNewCode, onClose, closeLabel = 'Close' }) => {
  const expiresAt = movement.codeExpiresAt ? Date.parse(movement.codeExpiresAt) : Date.parse(movement.createdAt) + 10 * 60_000;
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const left = Math.max(0, Math.floor((expiresAt - now) / 1000));
  const expired = movement.status === 'failed' || left === 0;
  const clock = `${String(Math.floor(left / 3600)).padStart(2, '0')}:${String(Math.floor((left % 3600) / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;

  const copy = async () => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: the code stays selectable.
    }
  };

  if (expired) {
    return (
      <div className="flex-1 flex flex-col items-center text-center pt-10" role="alert">
        <span className="w-16 h-16 rounded-full bg-surface-muted text-ink-muted flex items-center justify-center">
          <span className="material-symbols-outlined text-[34px]" aria-hidden="true">timer_off</span>
        </span>
        <h1 id="add-money-heading" className="font-display text-2xl font-bold text-ink mt-5">This code has expired</h1>
        <p className="text-sm text-ink-muted mt-1 max-w-xs">
          {movement.status === 'failed' && movement.failureReason ? movement.failureReason : 'No money left your phone.'} Get a new code to try again.
        </p>
        <div className="flex-1 min-h-8" />
        <button
          type="button"
          onClick={onNewCode}
          className="w-full h-14 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-base font-semibold cursor-pointer"
        >
          Get a new code
        </button>
        <button type="button" onClick={onClose} className="mt-3 h-11 text-sm font-semibold text-ink-muted hover:text-ink cursor-pointer">
          {closeLabel}
        </button>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col items-center text-center pt-12">
      <h1 id="add-money-heading" className="sr-only">
        Dial this code to add {formatSLE(movement.amount)}
      </h1>
      <div className="text-sm text-ink-muted">Add {formatSLE(movement.amount)}</div>
      {code ? (
        <div className="mt-3 flex items-center justify-center gap-2">
          <span className="font-display text-[2rem] sm:text-4xl font-bold text-primary tracking-wide tabular-nums select-all break-all">
            {code}
          </span>
          <button
            type="button"
            onClick={() => void copy()}
            aria-label={copied ? 'Code copied' : 'Copy code'}
            className="w-11 h-11 shrink-0 rounded-full flex items-center justify-center text-primary hover:bg-primary-soft cursor-pointer"
          >
            <span className="material-symbols-outlined text-[26px]" aria-hidden="true">{copied ? 'check' : 'content_copy'}</span>
          </button>
        </div>
      ) : (
        <p className="mt-3 text-base text-ink">{movement.payerInstruction || 'Approve the payment on your phone.'}</p>
      )}
      <span className="sr-only" aria-live="polite">{copied ? 'Copied' : ''}</span>

      <div className="mt-6 text-base text-ink-muted">Code expires in</div>
      <div className="mt-1 font-display text-2xl font-semibold text-ink tabular-nums" aria-label={`${Math.ceil(left / 60)} minutes left`}>
        {clock}
      </div>

      {code && (
        <a
          href={dialHref(code)}
          onClick={() => cannotDialCodes() && void copy()}
          className="mt-10 w-full h-14 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-lg font-semibold flex items-center justify-center"
        >
          Pay
        </a>
      )}
      <p className="mt-4 text-sm text-ink-muted max-w-xs">
        {cannotDialCodes()
          ? 'Tap Pay to copy the code, paste it in your Phone app and call, then approve with your PIN.'
          : 'Tap Pay or dial the code on your Orange Money or Afrimoney phone, then approve with your PIN.'}
      </p>

      <div className="mt-6 flex items-center gap-2 text-sm text-ink-muted" role="status" aria-live="polite">
        <span className="inline-block w-2 h-2 rounded-full bg-primary animate-pulse" aria-hidden="true" />
        Waiting for your approval. Your balance updates by itself.
      </div>
    </div>
  );
};
