import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { api, ApiError, formatSLE, NoConnectionError, roundSLE, type MobileMoneyMovement } from '../lib/api';
import { freeToUse } from '../lib/bankCards';
import type { LedgerTransaction, OpenScreen, WorkspaceSnapshot } from '../types';
import { SecurityChallengeModal, type SecurityChallengeContext } from './SecurityChallengeModal';
import {
  amountFrom,
  AmountInput,
  Choices,
  Face,
  Field,
  Icon,
  inputLook,
  MainButton,
  Notice,
  Page,
  QuickAmounts,
  QuietButton,
  Result,
  TextButton,
} from './ui';

const AddMoneyFlow = lazy(() => import('./modals/AddMoneyFlow').then((m) => ({ default: m.AddMoneyFlow })));

export interface Payment {
  amount: number;
  note: string;
  scaToken: string;
  /** The same for every try of one payment, so it can never be taken twice. */
  key: string;
}

export interface PaymentOutcome {
  snapshot: WorkspaceSnapshot;
  transaction?: LedgerTransaction;
  /** Money leaving for mobile money or a bank arrives a little later: this is how it is doing. */
  movement?: MobileMoneyMovement;
}

interface LastWords {
  title: string;
  detail?: React.ReactNode;
  /** Something people need after paying: a code to show to the agent. */
  extra?: React.ReactNode;
}

/** One payment, described once. Every screen that moves money hands one of these to PayFlow. */
export interface PayPlan<R extends PaymentOutcome = PaymentOutcome> {
  title: string;
  hint?: React.ReactNode;
  /** Who or what is paid. Left out when the page asks for that itself, in `top`. */
  to?: { name: string; detail: string; icon?: string };
  /** The screen's own questions, above the amount. */
  top?: React.ReactNode;
  /** What is still to be answered there. */
  missing?: string | false | null;
  /** A choice that goes with this payment, under the note. */
  choice?: React.ReactNode;
  /** Under the button. */
  bottom?: React.ReactNode;
  /** The heading over the PIN: "Send to Aminata Sesay". */
  confirm: string;
  /** The line under that heading, when `to` does not say it. */
  detail?: string;
  action: 'transfer' | 'withdraw';
  /** What the PIN agrees to, exactly as the server checks it. */
  target: string;
  feeFor?: (amount: number) => number;
  /** What arrives, when that is not simply the amount: dollars on a dollar card. */
  gives?: (amount: number) => string;
  /** The amount to start with; `fixed` when it cannot be changed. */
  amount?: number;
  fixed?: boolean;
  /** The page before this one already said it all, so the PIN is asked for at once. */
  atOnce?: boolean;
  min?: number;
  max?: number;
  quickAmounts?: number[];
  /** `needed` is what to say when it is left empty; without it the note may stay empty. */
  note?: { label: string; placeholder?: string; initial?: string; needed?: string };
  /** Lets people pay from Orange Money or Afrimoney too, without adding money first. */
  chooseWallet?: boolean;
  send: (payment: Payment) => Promise<R>;
  done: (amount: number, outcome: R) => LastWords;
  /** For money that arrives later. */
  onItsWay?: (amount: number) => LastWords;
  /** The screen shows what happened by itself, instead of the last page here. */
  onPaid?: (outcome: R) => void;
}

interface PayFlowProps<R extends PaymentOutcome> {
  plan: PayPlan<R>;
  snapshot: WorkspaceSnapshot;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, message?: string) => void;
  onBack: () => void;
  onDone: () => void;
  onOpen: OpenScreen;
}

type Wallet = 'anbarr' | 'orange' | 'africell';

const sum = (...parts: number[]) => Math.round(parts.reduce((a, b) => a + b, 0) * 100) / 100;
const BACK_IN_WALLET = 'Your money is back in your wallet.';

/** Nobody knows whether it went through: the answer got lost, or the server fell over after it. */
const isUnsure = (err: unknown) =>
  err instanceof NoConnectionError || (err instanceof ApiError && (err.status === 500 || err.status === 504 || !err.explained));

export function PayFlow<R extends PaymentOutcome>({ plan, snapshot, onSnapshotUpdate, onBack, onDone, onOpen }: PayFlowProps<R>) {
  const { user } = snapshot;
  const [text, setText] = useState(plan.amount ? plan.amount.toFixed(2) : '');
  const [note, setNote] = useState(plan.note?.initial ?? '');
  const [noteMissing, setNoteMissing] = useState(false);
  const [wallet, setWallet] = useState<Wallet>('anbarr');
  const [error, setError] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<SecurityChallengeContext | null>(null);
  /** How much has to come into the wallet first. */
  const [adding, setAdding] = useState<number | null>(null);
  const [outcome, setOutcome] = useState<{ amount: number; result: R } | null>(null);
  const [unsure, setUnsure] = useState<{ payment: Payment; checked: boolean } | null>(null);
  const [checking, setChecking] = useState(false);
  const key = useRef(crypto.randomUUID());

  const amount = amountFrom(text);
  const fee = amount ? (plan.feeFor?.(amount) ?? 0) : 0;
  const total = amount ? sum(amount, fee) : 0;
  const free = freeToUse(snapshot);
  const have = free < user.balance ? `You can use ${formatSLE(free)} now` : `You have ${formatSLE(user.balance)}`;
  const short = amount ? sum(total, -free) : 0;
  const leftToday = Math.max(0, sum(user.limits.dailyOutflowMax, -user.limits.dailyOutflowUsed));
  const most = Math.min(user.limits.perTransactionMax, leftToday);
  const overLimit = amount !== null && total > most;
  const tooLittle = amount !== null && plan.min !== undefined && amount < plan.min;
  const tooMuch = amount !== null && plan.max !== undefined && amount > plan.max;
  const detail = plan.detail ?? plan.to?.detail ?? '';

  // Another person or another number is another payment.
  useEffect(() => {
    key.current = crypto.randomUUID();
    setError(null);
  }, [plan.target]);

  const change = (set: (value: string) => void) => (value: string) => {
    set(value);
    setError(null);
    setNoteMissing(false);
    key.current = crypto.randomUUID();
  };

  const deliver = async (payment: Payment) => {
    try {
      const result = await plan.send(payment);
      onSnapshotUpdate(result.snapshot);
      setUnsure(null);
      if (plan.onPaid) plan.onPaid(result);
      else setOutcome({ amount: payment.amount, result });
    } catch (err) {
      if (isUnsure(err)) {
        setUnsure((before) => ({ payment, checked: before !== null }));
        return;
      }
      // A plain "no": nothing was taken, so the next try is a new payment.
      key.current = crypto.randomUUID();
      setUnsure(null);
      setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
    }
  };

  const confirm = () => {
    if (!amount) return;
    setError(null);
    setChallenge({
      mode: 'action-sca',
      identifier: user.handle,
      displayName: user.name,
      biometricsEnrolled: user.biometricsEnabled,
      action: plan.action,
      target: plan.target,
      amount,
      title: plan.confirm,
      subtitle: [detail, fee > 0 ? `Fee ${formatSLE(fee)}. ${formatSLE(total)} in total.` : 'No fee'].filter(Boolean).join('\n'),
      onAuthorized: (scaToken) => deliver({ amount, note: note.trim(), scaToken, key: key.current }),
    });
  };

  const asked = useRef(false);
  useEffect(() => {
    if (!plan.atOnce || asked.current || !amount || short > 0 || overLimit) return;
    asked.current = true;
    confirm();
  });

  const movement = outcome?.result.movement;
  const moving = movement?.status === 'processing' || movement?.status === 'pending';
  const movementId = movement?.id;
  useEffect(() => {
    if (!moving || !movementId) return;
    const timer = window.setInterval(async () => {
      try {
        const { movement: latest } = await api.getMovement(movementId);
        if (latest.status !== 'processing' && latest.status !== 'pending') {
          setOutcome((before) => before && { ...before, result: { ...before.result, movement: latest } });
        }
      } catch {
        // Mobile data drops often: ask again in a moment.
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [moving, movementId]);

  if (unsure) {
    return (
      <Result
        tone="waiting"
        title="We lost the connection"
        detail={
          unsure.checked
            ? 'We still could not find out if this payment went through. Look at your last payments before you pay again.'
            : `We do not know yet if ${formatSLE(unsure.payment.amount)} went through. Check before you pay again.`
        }
      >
        <MainButton
          busy={checking && 'Checking…'}
          onClick={async () => {
            setChecking(true);
            await deliver(unsure.payment);
            setChecking(false);
          }}
        >
          Check now
        </MainButton>
        <QuietButton onClick={() => onOpen('activity', undefined, true)}>See my last payments</QuietButton>
      </Result>
    );
  }

  if (outcome) {
    const failed = movement?.status === 'failed';
    const words: LastWords = failed
      ? { title: 'It did not go through', detail: movement.failureReason?.includes(BACK_IN_WALLET) ? movement.failureReason : BACK_IN_WALLET }
      : moving && plan.onItsWay
        ? plan.onItsWay(outcome.amount)
        : plan.done(outcome.amount, outcome.result);
    const { result } = outcome;
    const transaction = result.transaction ?? result.snapshot.transactions.find((tx) => tx.id === movement?.transactionId);
    return (
      <Result tone={failed ? 'bad' : moving ? 'waiting' : 'good'} title={words.title} detail={words.detail} extra={words.extra}>
        <MainButton onClick={onDone}>Done</MainButton>
        {transaction && !failed && (
          <QuietButton onClick={() => onOpen('receipt', { transaction }, true)}>See receipt</QuietButton>
        )}
      </Result>
    );
  }

  const feeWords = !plan.feeFor || (amount && fee === 0)
    ? 'No fee'
    : amount
      ? `Fee ${formatSLE(fee)}. You pay ${formatSLE(total)}`
      : `Fee ${feeInWords(plan.feeFor)}`;

  return (
    <Page title={plan.title} hint={plan.hint} onBack={onBack} inner>
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (plan.note?.needed && note.trim().length < 3) setNoteMissing(true);
          else if (wallet !== 'anbarr') setAdding(total);
          else if (short > 0) setAdding(short);
          else confirm();
        }}
      >
        {plan.to && (
          <div className="flex items-center gap-4">
            {plan.to.icon ? (
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary">
                <Icon name={plan.to.icon} />
              </span>
            ) : (
              <Face name={plan.to.name} />
            )}
            <div className="min-w-0">
              <div className="truncate text-lg font-semibold text-ink">{plan.to.name}</div>
              <div className="truncate text-[15px] text-ink-muted">{plan.to.detail}</div>
            </div>
          </div>
        )}
        {plan.top}

        {plan.fixed && amount ? (
          <div>
            <p className="font-display text-[2.4rem] leading-tight font-bold tabular-nums text-ink">{formatSLE(amount)}</p>
            <p className="mt-1 flex flex-wrap justify-between gap-x-4 gap-y-1 text-[15px] text-ink-muted">
              <span>{have}</span>
              <span>{feeWords}</span>
            </p>
          </div>
        ) : (
          <Field
            id="pay-amount"
            label="How much?"
            error={
              tooLittle
                ? `The least you can pay here is ${roundSLE(plan.min!)}.`
                : tooMuch
                  ? `The most you can pay here is ${roundSLE(plan.max!)}.`
                  : null
            }
            hint={
              <span className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                {!plan.chooseWallet && <span>{have}</span>}
                <span>{feeWords}</span>
                {amount && plan.gives && <span className="w-full font-semibold text-ink">{plan.gives(amount)}</span>}
              </span>
            }
          >
            <AmountInput
              id="pay-amount"
              value={text}
              onChange={change(setText)}
              autoFocus={!plan.top}
            />
          </Field>
        )}

        {plan.quickAmounts && <QuickAmounts amounts={plan.quickAmounts} value={amount} onPick={(quick) => change(setText)(String(quick))} />}

        {plan.note && (
          <Field id="pay-note" label={plan.note.label} error={noteMissing ? plan.note.needed : null}>
            <input
              id="pay-note"
              type="text"
              maxLength={90}
              value={note}
              onChange={(e) => change(setNote)(e.target.value)}
              placeholder={plan.note.placeholder}
              className={inputLook}
            />
          </Field>
        )}
        {plan.choice}

        {plan.chooseWallet && (
          <Choices
            label="Pay from"
            value={wallet}
            onChange={(chosen) => setWallet(chosen as Wallet)}
            options={[
              { value: 'anbarr', title: 'Anbarr Pay', detail: have },
              { value: 'orange', title: 'Orange Money' },
              { value: 'africell', title: 'Afrimoney' },
            ]}
          />
        )}

        {overLimit && !tooMuch && (
          <Notice tone="careful">
            {leftToday < user.limits.perTransactionMax
              ? `You can send ${formatSLE(leftToday)} more today.`
              : `The most you can send at one time is ${roundSLE(user.limits.perTransactionMax)}.`}
            {user.kycTier === 'standard' && (
              <TextButton className="-ml-2 block" onClick={() => onOpen('account', { showId: true })}>
                Show my ID to send more
              </TextButton>
            )}
          </Notice>
        )}
        {error && <Notice tone="bad">{error}</Notice>}

        <MainButton
          type="submit"
          missing={plan.missing || (!amount ? 'Type how much.' : tooLittle ? 'Type a bigger amount.' : (tooMuch || overLimit) && 'Type a smaller amount.')}
        >
          {wallet === 'anbarr' && short > 0 ? `Add ${formatSLE(short)} first` : plan.fixed ? `Pay ${formatSLE(total)}` : 'Continue'}
        </MainButton>
      </form>
      {plan.bottom && <div className="mt-10">{plan.bottom}</div>}

      {adding !== null && (
        <Suspense fallback={null}>
          <AddMoneyFlow
            snapshot={snapshot}
            amount={adding}
            from={wallet === 'anbarr' ? undefined : wallet}
            onClose={() => setAdding(null)}
            onUpdated={onSnapshotUpdate}
            onAdded={() => {
              // The money is here: straight on to the PIN.
              setAdding(null);
              setWallet('anbarr');
              confirm();
            }}
          />
        </Suspense>
      )}
      <SecurityChallengeModal open={challenge !== null} context={challenge} onClose={() => setChallenge(null)} />
    </Page>
  );
}

/** "1%" for a share of the amount, "SLE 2.00" for a flat fee. */
function feeInWords(feeFor: (amount: number) => number): string {
  const small = feeFor(100);
  return feeFor(200) === small ? formatSLE(small) : `${small}%`;
}
