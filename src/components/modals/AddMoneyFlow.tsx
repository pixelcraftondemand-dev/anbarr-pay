import React, { useEffect, useRef, useState } from 'react';
import { api, ApiError, formatSLE, roundSLE, ussdCodeIn, type MobileMoneyMovement } from '../../lib/api';
import { CARD_HOLD_DAYS, CARD_MIN, cardTitle } from '../../lib/bankCards';
import { cannotDialCodes, dialHref, isNativeApp } from '../../lib/nativeApp';
import { NETWORK_NAMES } from '../../lib/networks';
import type { BankCard, BankCardPayment, BankCardsInfo, WorkspaceSnapshot } from '../../types';
import { longDay } from '../moneyUi';
import {
  amountFrom,
  AmountInput,
  BigCode,
  Cover,
  Field,
  List,
  MainButton,
  MainLink,
  Notice,
  Page,
  QuickAmounts,
  QuietButton,
  Result,
  Row,
  TextButton,
  Waiting,
} from '../ui';

type Way = 'mobile_money' | 'card' | 'bank';

/** A card payment is followed the same way as any other top-up. */
const asMovement = (payment: BankCardPayment): MobileMoneyMovement => {
  const at = new Date().toISOString();
  return {
    id: payment.id,
    kind: 'deposit',
    status: payment.status,
    amount: payment.amount,
    fee: 0,
    currency: 'SLE',
    network: 'card',
    phone: '',
    payerInstruction: null,
    payUrl: payment.url,
    failureReason: payment.failureReason,
    transactionId: null,
    createdAt: at,
    updatedAt: at,
  };
};

interface AddMoneyFlowProps {
  snapshot: WorkspaceSnapshot;
  /** A payment needs exactly this much: nobody has to type it. */
  amount?: number;
  /** The phone wallet picked for that payment. */
  from?: 'orange' | 'africell';
  /** Opened from Cards: this card, or one that was not used here before. */
  card?: 'new' | BankCard;
  /** A top-up that was started before, to see how it is doing (back from the bank's page). */
  movementId?: string;
  onClose: () => void;
  onUpdated: (snapshot: WorkspaceSnapshot, message?: string) => void;
  /** A payment waits for this money: called when it is there, instead of showing the last page. */
  onAdded?: () => void;
}

/**
 * Add money: how much, then approve it. From Orange Money or Afrimoney that is one code to dial,
 * and the balance changes by itself. Bank cards and bank accounts pay on the payment company's page.
 */
export const AddMoneyFlow: React.FC<AddMoneyFlowProps> = ({
  snapshot,
  amount: needed,
  from,
  card,
  movementId,
  onClose,
  onUpdated,
  onAdded,
}) => {
  const { user, open } = snapshot;
  // Money from a card has to wait a few days, so it is no help to a payment that needs it now.
  const takesCards = open.fromCard && !needed;
  const oneWay = Boolean(from) || Boolean(card) || (!takesCards && !open.fromBank);
  const [way, setWay] = useState<Way | null>(card ? 'card' : oneWay ? 'mobile_money' : null);
  /** A card that was used here before. Its number is typed again, so this is only to call it by name. */
  const [known, setKnown] = useState<BankCard | null>(card && card !== 'new' ? card : null);
  const [cards, setCards] = useState<BankCardsInfo | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(Boolean(movementId) || Boolean(needed && oneWay));
  const [error, setError] = useState<string | null>(null);
  const [movement, setMovement] = useState<MobileMoneyMovement | null>(null);
  const [added, setAdded] = useState<{ amount: number; balance: number; waitsUntil?: string } | null>(null);
  /** One key for each try, so a double tap or a weak connection gets the same code again. */
  const key = useRef<string | null>(null);
  const begun = useRef(false);
  const calls = useRef({ onUpdated, onAdded });
  calls.current = { onUpdated, onAdded };

  const finish = (next: WorkspaceSnapshot, amount: number) => {
    calls.current.onUpdated(next);
    if (calls.current.onAdded) calls.current.onAdded();
    else setAdded({ amount, balance: next.user.balance, waitsUntil: movement?.network === 'card' ? next.cardHold?.until : undefined });
  };

  const start = async (chosen: Way, amount: number) => {
    setWay(chosen);
    setBusy(true);
    setError(null);
    key.current ??= `dep-${crypto.randomUUID()}`;
    try {
      if (chosen === 'card') {
        const { payment } = await api.payByCard({ amount, idempotencyKey: key.current });
        key.current = null;
        setMovement(asMovement(payment));
        return;
      }
      const made = await api.deposit({
        amount,
        channel: chosen,
        inApp: chosen === 'bank' && isNativeApp(),
        idempotencyKey: key.current,
      });
      key.current = null;
      if (made.movement) {
        setMovement(made.movement);
        if (made.movement.payUrl) window.location.assign(made.movement.payUrl);
      } else if (made.snapshot) {
        // A practice copy without a mobile-money company: the money is there at once.
        finish(made.snapshot, amount);
      }
    } catch (err) {
      // A card page that was refused stays refused, so the next try is a new payment.
      if (chosen === 'card' && err instanceof ApiError) key.current = null;
      setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const offersCards = takesCards && !from && !movementId;
  useEffect(() => {
    if (offersCards) api.bankCards().then(setCards, () => {});
  }, [offersCards]);

  useEffect(() => {
    if (begun.current) return;
    begun.current = true;
    if (movementId) {
      api
        .getMovement(movementId)
        .then((found) => setMovement(found.movement))
        .catch((err: Error) => setError(err.message))
        .finally(() => setBusy(false));
    } else if (needed && oneWay) {
      void start('mobile_money', needed);
    }
    // Only when it opens.
  }, []);

  const id = movement?.id;
  const status = movement?.status;
  useEffect(() => {
    if (!id || status === 'failed') return;
    let gone = false;
    let timer = 0;
    const look = async () => {
      try {
        const latest = status === 'completed' ? null : (await api.getMovement(id)).movement;
        if (latest?.status === 'completed' || status === 'completed') {
          const next = await api.me();
          if (!gone) finish(next, latest?.amount ?? movement!.amount);
          return;
        }
        if (!gone && latest?.status === 'failed') return setMovement(latest);
      } catch {
        // Mobile data drops often: keep asking.
      }
      if (!gone) timer = window.setTimeout(() => void look(), 3500);
    };
    timer = window.setTimeout(() => void look(), status === 'completed' ? 0 : 3500);
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [id, status]);

  const again = () => {
    key.current = null;
    setMovement(null);
    if (needed && oneWay) void start('mobile_money', needed);
    else if (!oneWay) setWay(null);
  };

  const page = () => {
    if (added) {
      return (
        <Result
          tone="good"
          title={`${formatSLE(added.amount)} added`}
          detail={added.waitsUntil ? `You can use it from ${longDay(added.waitsUntil)}.` : `You have ${formatSLE(added.balance)} now.`}
        >
          <MainButton onClick={onClose}>Done</MainButton>
        </Result>
      );
    }
    if (movement?.status === 'failed') {
      const onPage = movement.network === 'card' || movement.network === 'bank';
      return <NotAdded title={onPage ? 'The payment was not finished' : 'That did not go through'} onAgain={again} onClose={onClose} />;
    }
    if (movement?.payUrl) {
      const byCard = movement.network === 'card';
      return (
        <Page
          title={byCard ? 'Type your card on the next page' : 'Finish paying on the next page'}
          onBack={onClose}
          hint={`${formatSLE(movement.amount)} comes into your wallet as soon as it is paid.${byCard ? ' Then come back here.' : ''}`}
        >
          <div className="space-y-6">
            <MainLink href={movement.payUrl} {...(byCard && { target: '_blank', rel: 'noopener noreferrer' })}>
              {byCard ? 'Open the card page' : 'Open the payment page'}
            </MainLink>
            <Waiting>Your balance changes by itself</Waiting>
          </div>
        </Page>
      );
    }
    if (movement && movement.status !== 'completed') return <CodePage movement={movement} from={from} onAgain={again} onClose={onClose} />;

    const title = needed ? `Add ${formatSLE(needed)}` : 'Add money';
    if (busy || movement) {
      return (
        <Page title={title} onBack={onClose}>
          <div className="pt-10">
            <Waiting>{movementId ? 'Looking at your payment…' : 'One moment…'}</Waiting>
          </div>
        </Page>
      );
    }
    if (!way) {
      const pick = (chosen: Way, one: BankCard | null = null) => {
        setKnown(one);
        if (needed) void start(chosen, needed);
        else setWay(chosen);
      };
      return (
        <Page title={title} hint="Where is the money now?" onBack={onClose}>
          <List>
            <Row icon="smartphone" title="Orange Money or Afrimoney" detail="Approve it on your phone" onClick={() => pick('mobile_money')} />
            {takesCards &&
              cards?.cards.map((one) => (
                <Row key={one.id} icon="credit_card" title={cardTitle(one)} detail="Your bank card" onClick={() => pick('card', one)} />
              ))}
            {takesCards && (
              <Row
                icon="add_card"
                title={cards?.cards.length ? 'Another bank card' : 'Bank card'}
                detail="Visa or Mastercard"
                onClick={() => pick('card')}
              />
            )}
            {open.fromBank && <Row icon="account_balance" title="Bank account" detail="At a bank in Sierra Leone" onClick={() => pick('bank')} />}
          </List>
        </Page>
      );
    }

    const byCard = way === 'card';
    const amount = needed ?? amountFrom(text);
    const most = byCard && cards ? Math.max(cards.min, Math.min(cards.perTime, cards.leftToday)) : null;
    return (
      <Page
        title={title}
        hint={
          needed
            ? undefined
            : byCard
              ? known
                ? `From ${cardTitle(known)}`
                : 'From a Visa or Mastercard'
              : way === 'bank'
                ? 'From a bank account'
                : 'From Orange Money or Afrimoney'
        }
        onBack={
          oneWay
            ? onClose
            : () => {
                setError(null);
                key.current = null;
                setWay(null);
              }
        }
      >
        <form
          className="space-y-6"
          onSubmit={(e) => {
            e.preventDefault();
            if (amount) void start(way, amount);
          }}
        >
          {!needed && (
            <>
              <Field
                id="add-amount"
                label="How much?"
                hint={
                  <span className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                    <span>You have {formatSLE(user.balance)}</span>
                    <span>{byCard ? most !== null && `${roundSLE(CARD_MIN)} to ${roundSLE(most)}` : 'No fee'}</span>
                  </span>
                }
              >
                <AmountInput
                  id="add-amount"
                  value={text}
                  onChange={(value) => {
                    setText(value);
                    setError(null);
                    key.current = null;
                  }}
                  autoFocus
                />
              </Field>
              <QuickAmounts
                amounts={[50, 100, 200, 500]}
                value={amount}
                onPick={(quick) => {
                  setText(String(quick));
                  setError(null);
                  key.current = null;
                }}
              />
            </>
          )}
          {byCard && <Notice>You can use money from a card {CARD_HOLD_DAYS} days after it arrives.</Notice>}
          {error && <Notice tone="bad">{error}</Notice>}
          <MainButton
            type="submit"
            missing={
              !amount
                ? 'Type how much.'
                : byCard && amount < CARD_MIN
                  ? `The least from a card is ${roundSLE(CARD_MIN)}.`
                  : most !== null && amount > most && `The most from a card now is ${roundSLE(most)}.`
            }
          >
            {error ? 'Try again' : 'Continue'}
          </MainButton>
        </form>
      </Page>
    );
  };

  return <Cover title="Add money">{page()}</Cover>;
};

const NotAdded: React.FC<{ title: string; detail?: string; onAgain: () => void; onClose: () => void }> = ({
  title,
  detail = 'No money was taken.',
  onAgain,
  onClose,
}) => (
  <Result tone="bad" title={title} detail={detail}>
    <MainButton onClick={onAgain}>Try again</MainButton>
    <QuietButton onClick={onClose}>Close</QuietButton>
  </Result>
);

const walletName = (from?: 'orange' | 'africell') => (from ? NETWORK_NAMES[from] : 'Orange Money or Afrimoney');

/** Seconds the code to dial still works, counted down. */
export function useSecondsLeft(movement: MobileMoneyMovement): number {
  const until = movement.codeExpiresAt ? Date.parse(movement.codeExpiresAt) : Date.parse(movement.createdAt) + 10 * 60_000;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return Math.max(0, Math.floor((until - now) / 1000));
}

/** The code, and the button that dials it. Also in the checkout that a shop shows inside its own page. */
export const DialCode: React.FC<{ movement: MobileMoneyMovement; left: number }> = ({ movement, left }) => {
  const code = ussdCodeIn(movement.payerInstruction);
  return (
    <div className="space-y-5">
      {code ? (
        <BigCode label={`Works for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} more`} code={code} what="the code" />
      ) : (
        <Notice>{movement.payerInstruction || 'Look at your phone and approve the payment.'}</Notice>
      )}
      {code &&
        (cannotDialCodes() ? (
          <p className="text-center text-base text-ink-muted">Copy it, open your Phone app, paste it there and call.</p>
        ) : (
          <MainLink href={dialHref(code)} className="md:hidden">
            Dial it now
          </MainLink>
        ))}
      <Waiting>Waiting for you to approve it</Waiting>
    </div>
  );
};

export const howToApprove = (movement: MobileMoneyMovement, from?: 'orange' | 'africell') => ({
  title: ussdCodeIn(movement.payerInstruction) ? 'Dial this code' : 'Approve it on your phone',
  hint: `On your ${walletName(from)} phone. Then approve ${formatSLE(movement.amount)} with your mobile money PIN.`,
});

const CodePage: React.FC<{
  movement: MobileMoneyMovement;
  from?: 'orange' | 'africell';
  onAgain: () => void;
  onClose: () => void;
}> = ({ movement, from, onAgain, onClose }) => {
  const left = useSecondsLeft(movement);
  if (left === 0) {
    return (
      <NotAdded
        title="This code no longer works"
        detail="If you already approved it, your balance changes by itself in a moment. If not, no money was taken."
        onAgain={onAgain}
        onClose={onClose}
      />
    );
  }
  return (
    <Page {...howToApprove(movement, from)} onBack={onClose}>
      <DialCode movement={movement} left={left} />
      <p className="mt-5 text-center">
        <TextButton onClick={onClose}>Do this later</TextButton>
      </p>
    </Page>
  );
};
