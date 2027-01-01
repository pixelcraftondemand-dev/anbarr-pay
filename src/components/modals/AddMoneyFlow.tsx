import React, { useEffect, useRef, useState } from 'react';
import { api, formatSLE, ussdCodeIn, type MobileMoneyMovement } from '../../lib/api';
import { cannotDialCodes, dialHref } from '../../lib/nativeApp';
import { cardTitle } from '../../lib/bankCards';
import type { BankCard, BankCardPayment, BankCardsInfo, UserProfile, WorkspaceSnapshot } from '../../types';
import { SecurityChallengeModal, type SecurityChallengeContext } from '../SecurityChallengeModal';

type Step = 'choose' | 'amount' | 'code' | 'card' | 'done';
/** Where the money comes from: a phone, a card that is kept here, or a card not seen before. */
type Source = 'mobile' | 'new-card' | BankCard;

interface AddMoneyFlowProps {
  user?: UserProfile;
  availableBalance: number;
  /** Opens straight on the amount, filled in: used when a checkout needs exactly this much more. */
  initialAmount?: number;
  /** Opens on the amount for this card: used from Cards. */
  initialCard?: 'new-card' | BankCard;
  onClose: () => void;
  onUpdated: (snapshot: WorkspaceSnapshot, message: string) => void;
}

/**
 * Add money: choose where from, type the amount, then dial one code from any Orange Money or
 * Afrimoney phone. The code counts down; the balance updates by itself once the phone approves.
 * With a bank card, the card is typed on the payment company's page and this waits for the answer.
 */
export const AddMoneyFlow: React.FC<AddMoneyFlowProps> = ({ user, availableBalance, initialAmount, initialCard, onClose, onUpdated }) => {
  const straightToAmount = Boolean(initialAmount || initialCard);
  const [step, setStep] = useState<Step>(straightToAmount ? 'amount' : 'choose');
  const [source, setSource] = useState<Source>(initialCard ?? 'mobile');
  const [cards, setCards] = useState<BankCardsInfo | null>(null);
  const [payment, setPayment] = useState<BankCardPayment | null>(null);
  const [added, setAdded] = useState<{ amount: number; note: string } | null>(null);
  const [amount, setAmount] = useState(initialAmount ? (Math.ceil(initialAmount * 100) / 100).toFixed(2) : '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [movement, setMovement] = useState<MobileMoneyMovement | null>(null);
  const attemptKey = useRef<string | null>(null);
  const [sca, setSca] = useState<SecurityChallengeContext | null>(null);
  // A card the card company keeps: charged after the PIN, with no card page.
  const fromSaved = typeof source === 'object' && Boolean(source.saved) && Boolean(cards?.canSave);
  // Monime's card page, where the card is typed each time. Off when only saved cards are on.
  const payOnPage = cards ? cards.payOnPage ?? cards.available : false;

  const numeric = Number(amount.replace(/,/g, '').trim());
  const amountOk = Number.isFinite(numeric) && numeric > 0;

  useEffect(() => {
    api.bankCards().then(setCards).catch(() => setCards(null));
  }, []);

  const pick = (from: Source) => {
    setSource(from);
    setError(null);
    attemptKey.current = null;
    // A card payment has a smallest amount; a checkout may be short by less.
    if (from !== 'mobile' && cards && amountOk && numeric < cards.min) setAmount(cards.min.toFixed(2));
    setStep('amount');
  };

  const startCard = async () => {
    if (!amountOk || busy) return;
    setError(null);
    setBusy(true);
    attemptKey.current ??= crypto.randomUUID();
    try {
      const { payment: started } = await api.payByCard({ amount: numeric, idempotencyKey: attemptKey.current });
      attemptKey.current = null;
      if (started.status === 'failed') {
        setError(started.failureReason || 'The card page could not open. Try again.');
        return;
      }
      setPayment(started);
      setStep('card');
    } catch (err) {
      // The next try is a new payment: this one never opened a page.
      attemptKey.current = null;
      setError(err instanceof Error ? err.message : 'The card page could not open. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const startSaved = () => {
    if (!amountOk || busy || typeof source !== 'object') return;
    setError(null);
    const card = source;
    const amountNow = numeric;
    setSca({
      mode: 'action-sca',
      identifier: user?.handle ?? '',
      displayName: user?.name ?? '',
      biometricsEnrolled: Boolean(user?.biometricsEnabled),
      action: 'transfer',
      target: `card:${card.id.toLowerCase()}:topup`,
      amount: amountNow,
      title: `Add ${formatSLE(amountNow)}`,
      subtitle: `From ${cardTitle(card)}`,
      onAuthorized: async (scaToken) => {
        setSca(null);
        setBusy(true);
        attemptKey.current ??= crypto.randomUUID();
        try {
          const res = await api.payBySavedCard(card.id, { amount: amountNow, scaToken, idempotencyKey: attemptKey.current });
          attemptKey.current = null;
          if (res.payment.status === 'completed' && res.snapshot) {
            onUpdated(res.snapshot, `Added ${formatSLE(res.payment.amount)} to your wallet`);
            setAdded({ amount: res.payment.amount, note: `It's in your wallet now, from ${cardTitle(card)}.` });
            setStep('done');
          } else if (res.payment.status === 'failed') {
            setError(res.payment.failureReason || 'The card payment did not go through. Nothing was added.');
          } else {
            // The bank wants its own check first; this waits for it like a card page.
            setPayment(res.payment);
            setStep('card');
          }
        } catch (err) {
          attemptKey.current = null;
          setError(err instanceof Error ? err.message : 'The card payment did not go through. Try again.');
        } finally {
          setBusy(false);
        }
      },
    });
  };

  // Kept in a ref so a redraw of the screen behind never restarts the waiting below.
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;

  // While the card page is open in the other tab, ask whether it was paid.
  const paymentId = step === 'card' ? payment?.id : undefined;
  useEffect(() => {
    if (!paymentId) return;
    let stopped = false;
    let asking = false;
    const ask = async () => {
      if (asking || stopped) return;
      asking = true;
      try {
        const res = await api.cardPayment(paymentId);
        if (stopped) return;
        if (res.payment.status === 'completed' && res.snapshot) {
          stopped = true;
          const saved = res.cards?.[0];
          onUpdatedRef.current(res.snapshot, `Added ${formatSLE(res.payment.amount)} to your wallet`);
          setAdded({ amount: res.payment.amount, note: saved ? `It's in your wallet now. ${cardTitle(saved)} is in Cards for next time.` : "It's in your wallet now." });
          setStep('done');
        } else if (res.payment.status === 'failed') {
          stopped = true;
          setError(res.payment.failureReason || 'The card payment was not finished. Nothing was added.');
          setStep('amount');
        }
      } catch {
        // Mobile data drops often: keep asking.
      } finally {
        asking = false;
      }
    };
    const timer = window.setInterval(ask, 4000);
    window.addEventListener('focus', ask);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', ask);
    };
  }, [paymentId]);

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
          setAdded({ amount: latest.amount, note: "It's in your wallet now." });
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
              onClick={() => pick('mobile')}
            />
            {cards?.available && cards.cards.map((c) => (
              <SourceOption key={c.id} icon="credit_card" title={cardTitle(c)} detail={c.saved && cards.canSave ? 'Saved card, confirm with your PIN' : 'Your bank card'} onClick={() => pick(c)} />
            ))}
            {payOnPage && cards ? (
              <SourceOption
                icon="add_card"
                title={cards.cards.length ? 'Use another card' : 'Add from a bank card'}
                detail="Visa or Mastercard"
                onClick={() => pick('new-card')}
              />
            ) : (
              <SourceOption icon="credit_card" title="Add from a bank card" detail="Coming soon" disabled />
            )}
            <SourceOption icon="account_balance" title="Add from a bank account" detail="Coming soon" disabled />
          </ul>
        </div>
      </div>
    );
  }

  const byCard = source !== 'mobile';
  const code = ussdCodeIn(movement?.payerInstruction);

  return (
    <div className="fixed inset-0 z-50 bg-surface-card sm:bg-black/50 sm:flex sm:items-center sm:justify-center" role="dialog" aria-modal="true" aria-labelledby="add-money-heading">
      <div className="h-full w-full sm:h-auto sm:max-h-[92vh] sm:max-w-md sm:rounded-3xl bg-surface-card flex flex-col px-5 pt-4 pb-6 sm:shadow-2xl overflow-y-auto">
        <div className="flex items-center h-12">
          <button
            type="button"
            aria-label={step === 'card' || (step === 'amount' && !straightToAmount) ? 'Back' : 'Close'}
            onClick={() => (step === 'card' ? setStep('amount') : step === 'amount' && !straightToAmount ? setStep('choose') : onClose())}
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
              void (fromSaved ? startSaved() : byCard ? startCard() : startCode());
            }}
          >
            <h1 id="add-money-heading" className="font-display text-[1.75rem] leading-tight font-bold text-ink mt-2">
              {source === 'mobile' ? 'Add from mobile money' : source === 'new-card' ? 'Add money from your card' : `Add from ${cardTitle(source)}`}
            </h1>
            {byCard && (
              <p className="mt-2 text-sm text-ink-muted">
                {fromSaved
                  ? 'We take it from your saved card once you confirm with your PIN or fingerprint.'
                  : source === 'new-card' ? 'You type your Visa or Mastercard on the next page. Once it is paid, the card is kept in Cards.' : 'You type your card on the next page. Your phone can fill it in for you.'}
              </p>
            )}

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
              {byCard && cards && (
                <p className="mt-2 text-sm text-ink-muted tabular-nums">From {formatSLE(cards.min)} to {formatSLE(Math.max(cards.min, Math.min(cards.perTime, cards.leftToday)))}</p>
              )}
            </div>

            {error && (
              <p role="alert" className="mt-3 text-sm font-medium text-danger">
                {error}
              </p>
            )}

            {initialAmount && cards?.available && (payOnPage || cards.cards.length > 0) && (
              <button type="button" onClick={() => pick(byCard ? 'mobile' : cards.cards[0] ?? 'new-card')} className="mt-4 self-start min-h-[44px] text-sm font-semibold text-primary hover:underline cursor-pointer">
                {byCard ? 'Use mobile money instead' : 'Use a bank card instead'}
              </button>
            )}

            <div className="flex-1 min-h-8" />
            <button
              type="submit"
              disabled={!amountOk || busy}
              className="w-full h-14 rounded-full bg-primary hover:bg-primary-hover disabled:opacity-40 text-on-primary text-base font-semibold cursor-pointer disabled:cursor-not-allowed"
            >
              {busy ? (byCard ? 'One moment…' : 'Getting your code…') : 'Continue'}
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

        {step === 'card' && payment?.url && (
          <div className="flex-1 flex flex-col pt-2">
            <h1 id="add-money-heading" className="font-display text-[1.75rem] leading-tight font-bold text-ink">
              {fromSaved ? 'Your bank wants to check it is you' : `Pay ${formatSLE(payment.amount)} with your card`}
            </h1>
            <p className="mt-2 text-base text-ink-muted">
              {fromSaved ? `Your bank's page opens in a new window. Confirm the ${formatSLE(payment.amount)} there, then come back here.` : 'The card page opens in a new window. Pay there, then come back here.'}
            </p>
            <a
              href={payment.url}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-6 w-full h-14 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-base font-semibold inline-flex items-center justify-center"
            >
              {fromSaved ? "Open your bank's page" : 'Open the card page'}
            </a>
            <p className="mt-5 flex items-center gap-2.5 text-sm text-ink-muted" role="status">
              <span className="w-2.5 h-2.5 rounded-full bg-primary animate-pulse motion-reduce:animate-none" aria-hidden="true" />
              Waiting for your payment. This changes by itself.
            </p>
          </div>
        )}

        {step === 'done' && added && (
          <div className="flex-1 flex flex-col items-center text-center pt-10" role="status">
            <span className="w-16 h-16 rounded-full bg-success-soft text-success flex items-center justify-center">
              <span className="material-symbols-outlined text-[36px]" aria-hidden="true">check</span>
            </span>
            <h1 id="add-money-heading" className="font-display text-2xl font-bold text-ink mt-5">
              {formatSLE(added.amount)} added
            </h1>
            <p className="text-sm text-ink-muted mt-1 max-w-xs">{added.note}</p>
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
      <SecurityChallengeModal open={Boolean(sca)} context={sca} onClose={() => setSca(null)} />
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
