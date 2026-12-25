import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { api, formatSLE, ussdCodeIn, type MobileMoneyMovement } from '../../lib/api';
import { cannotDialCodes, dialHref, isNativeApp } from '../../lib/nativeApp';
import { NETWORK_NAMES } from '../../lib/networks';
import type { WorkspaceSnapshot } from '../../types';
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

const ShowIdFlow = lazy(() => import('./ShowIdFlow').then((m) => ({ default: m.ShowIdFlow })));

type Way = 'mobile_money' | 'card' | 'bank';

interface AddMoneyFlowProps {
  snapshot: WorkspaceSnapshot;
  /** A payment needs exactly this much: nobody has to type it. */
  amount?: number;
  /** The phone wallet picked for that payment. */
  from?: 'orange' | 'africell';
  /** A top-up that was started before, to see how it is doing (back from the page for cards). */
  movementId?: string;
  onClose: () => void;
  onUpdated: (snapshot: WorkspaceSnapshot, message?: string) => void;
  /** A payment waits for this money: called when it is there, instead of showing the last page. */
  onAdded?: () => void;
}

/**
 * Add money: how much, then approve it. From Orange Money or Afrimoney that is one code to dial,
 * and the balance changes by itself. Bank cards and bank accounts pay on Monime's own page.
 */
export const AddMoneyFlow: React.FC<AddMoneyFlowProps> = ({
  snapshot,
  amount: needed,
  from,
  movementId,
  onClose,
  onUpdated,
  onAdded,
}) => {
  const { user, open, kycSubmission } = snapshot;
  const needsId = user.kycTier !== 'verified';
  // Checking an ID takes longer than a payment can wait, so a payment only offers what works now.
  const card = open.fromCard && !(needsId && needed);
  const oneWay = Boolean(from) || (!card && !open.fromBank);
  const [way, setWay] = useState<Way | null>(oneWay ? 'mobile_money' : null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(Boolean(movementId) || Boolean(needed && oneWay));
  const [error, setError] = useState<string | null>(null);
  const [showingId, setShowingId] = useState(false);
  const [movement, setMovement] = useState<MobileMoneyMovement | null>(null);
  const [added, setAdded] = useState<{ amount: number; balance: number } | null>(null);
  /** One key for each try, so a double tap or a weak connection gets the same code again. */
  const key = useRef<string | null>(null);
  const begun = useRef(false);
  const calls = useRef({ onUpdated, onAdded });
  calls.current = { onUpdated, onAdded };

  const finish = (next: WorkspaceSnapshot, amount: number) => {
    calls.current.onUpdated(next);
    if (calls.current.onAdded) calls.current.onAdded();
    else setAdded({ amount, balance: next.user.balance });
  };

  const start = async (chosen: Way, amount: number) => {
    setWay(chosen);
    setBusy(true);
    setError(null);
    key.current ??= `dep-${crypto.randomUUID()}`;
    try {
      const made = await api.deposit({
        amount,
        channel: chosen,
        inApp: chosen !== 'mobile_money' && isNativeApp(),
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
      setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
    } finally {
      setBusy(false);
    }
  };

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
        <Result tone="good" title={`${formatSLE(added.amount)} added`} detail={`You have ${formatSLE(added.balance)} now.`}>
          <MainButton onClick={onClose}>Done</MainButton>
        </Result>
      );
    }
    if (movement?.status === 'failed') {
      const onPage = movement.network === 'card' || movement.network === 'bank';
      return <NotAdded title={onPage ? 'The payment was not finished' : 'That did not go through'} onAgain={again} onClose={onClose} />;
    }
    if (movement?.payUrl) {
      return (
        <Page title="Finish paying on the next page" onBack={onClose} hint={`${formatSLE(movement.amount)} comes into your wallet as soon as it is paid.`}>
          <div className="space-y-6">
            <MainLink href={movement.payUrl}>Open the payment page</MainLink>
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
      const pick = (chosen: Way) => (needed ? void start(chosen, needed) : setWay(chosen));
      return (
        <Page title={title} hint="Where is the money now?" onBack={onClose}>
          <List>
            <Row icon="smartphone" title="Orange Money or Afrimoney" detail="Approve it on your phone" onClick={() => pick('mobile_money')} />
            {card && (
              <Row
                icon="credit_card"
                title="Bank card"
                detail={!needsId ? 'Visa or Mastercard' : kycSubmission?.status === 'pending' ? 'We are checking your ID' : 'Show us your ID first'}
                onClick={() => (needsId ? setShowingId(true) : pick('card'))}
              />
            )}
            {open.fromBank && <Row icon="account_balance" title="Bank account" detail="At a bank in Sierra Leone" onClick={() => pick('bank')} />}
          </List>
        </Page>
      );
    }

    const amount = needed ?? amountFrom(text);
    return (
      <Page
        title={title}
        hint={needed ? undefined : way === 'mobile_money' ? 'From Orange Money or Afrimoney' : way === 'card' ? 'From a Visa or Mastercard' : 'From a bank account'}
        onBack={oneWay || needed ? onClose : () => setWay(null)}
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
                    <span>No fee</span>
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
          {error && <Notice tone="bad">{error}</Notice>}
          <MainButton type="submit" missing={!amount && 'Type how much.'}>
            {error ? 'Try again' : 'Continue'}
          </MainButton>
        </form>
      </Page>
    );
  };

  return (
    <>
      <Cover title="Add money">{page()}</Cover>
      {showingId && (
        <Suspense fallback={null}>
          <ShowIdFlow user={user} sent={kycSubmission} onClose={() => setShowingId(false)} onUpdated={onUpdated} />
        </Suspense>
      )}
    </>
  );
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

const CodePage: React.FC<{
  movement: MobileMoneyMovement;
  from?: 'orange' | 'africell';
  onAgain: () => void;
  onClose: () => void;
}> = ({ movement, from, onAgain, onClose }) => {
  const code = ussdCodeIn(movement.payerInstruction);
  const until = movement.codeExpiresAt ? Date.parse(movement.codeExpiresAt) : Date.parse(movement.createdAt) + 10 * 60_000;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const left = Math.max(0, Math.floor((until - now) / 1000));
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

  const wallet = from ? NETWORK_NAMES[from] : 'Orange Money or Afrimoney';
  return (
    <Page
      title={code ? 'Dial this code' : 'Approve it on your phone'}
      hint={`On your ${wallet} phone. Then approve ${formatSLE(movement.amount)} with your mobile money PIN.`}
      onBack={onClose}
    >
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
        <p className="text-center">
          <TextButton onClick={onClose}>Do this later</TextButton>
        </p>
      </div>
    </Page>
  );
};
