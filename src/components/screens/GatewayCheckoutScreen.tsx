import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, formatSLE, setAuthToken } from '../../lib/api';
import { useBackSteps } from '../../lib/backButton';
import { isNativeApp } from '../../lib/nativeApp';
import { checkoutLink } from '../../lib/payLink';
import { loadRememberedProfile, saveRememberedProfile, type RememberedUserProfile } from '../../lib/pinCrypto';
import type { GatewayCheckoutSession, WorkspaceSnapshot } from '../../types';
import { FintechAuthFlow } from '../FintechAuthFlow';
import { LockScreen } from '../lock/LockScreen';
import { QrCode } from '../QrCode';
import { ConfirmPad } from '../SecurityChallengeModal';
import { Face, Field, Icon, inputLook, MainButton, MainLink, Notice, QuietButton, TextButton, Waiting } from '../ui';

const AddMoneyFlow = lazy(() => import('../modals/AddMoneyFlow').then((m) => ({ default: m.AddMoneyFlow })));

const NUMBER_KEY = 'anbarr_checkout_number';
const ASK_EVERY_MS = 3000;

/** Inside a shop's own page, opened by anbarr-pay-sdk.js. */
const embedded = typeof window !== 'undefined' && window.parent !== window;

const whoIs = ({ user }: WorkspaceSnapshot): RememberedUserProfile => ({
  id: user.id,
  name: user.name,
  handle: user.handle,
  phone: user.phone || undefined,
  biometricsEnabled: user.biometricsEnabled,
});

const wrong = (err: unknown) => (err instanceof Error ? err.message : 'That did not work. Please try again.');

function readLink() {
  const params = new URLSearchParams(window.location.search);
  const get = (name: string) => params.get(name) || undefined;
  return {
    sessionId: get('session'),
    publicKey: get('pk'),
    amount: get('amount'),
    title: get('title'),
    reference: get('reference'),
    customerEmail: get('customerEmail'),
    returnUrl: get('returnUrl'),
    cancelUrl: get('cancelUrl'),
    parentOrigin: get('parentOrigin'),
    /** Opened by scanning the code on a computer: the computer goes on by itself afterwards. */
    scanned: get('scan') === '1',
  };
}

type Step =
  /** This phone knows the buyer: only the PIN is left. */
  | 'pin'
  /** Their number, so the payment shows up in their app. */
  | 'number'
  | 'app'
  | 'sign-in'
  | 'new-account'
  | 'new-pin'
  /** The connection dropped while paying. */
  | 'unsure';

/** Where shops send people to pay. One page: who gets it, how much, and one thing to do. */
export const GatewayCheckoutScreen: React.FC = () => {
  const [link] = useState(readLink);
  const [session, setSession] = useState<GatewayCheckoutSession | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [buyer, setBuyer] = useState<RememberedUserProfile | null>(() => loadRememberedProfile());
  const [step, setStep] = useState<Step>(() => (loadRememberedProfile() ? 'pin' : 'number'));
  const [wallet, setWallet] = useState<WorkspaceSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [number, setNumber] = useState(() => {
    try {
      return localStorage.getItem(NUMBER_KEY) ?? '';
    } catch {
      return '';
    }
  });

  const tellShop = useCallback(
    (type: 'anbarr:payment.success' | 'anbarr:payment.close' | 'anbarr:payment.error', data?: unknown, about?: GatewayCheckoutSession | null) => {
      if (!embedded) return;
      const allowed = about?.allowedOrigins ?? [];
      const { parentOrigin } = link;
      const target =
        about?.parentOrigin ??
        (parentOrigin && (allowed.includes('*') || allowed.includes(parentOrigin)) ? parentOrigin : allowed.includes('*') ? '*' : null);
      if (target) window.parent.postMessage({ type, data }, target);
    },
    [link],
  );

  useEffect(() => {
    let gone = false;
    const open = async () => {
      const amount = Number(link.amount);
      if (link.sessionId) return api.getGatewaySession(link.sessionId);
      if (!link.publicKey || !link.title || !(amount > 0)) throw new Error('This payment link is not complete.');
      return api.createGatewaySession({
        publicKey: link.publicKey,
        amount,
        title: link.title,
        reference: link.reference,
        customerEmail: link.customerEmail,
        returnUrl: link.returnUrl,
        cancelUrl: link.cancelUrl,
        parentOrigin: link.parentOrigin,
      });
    };
    open().then(
      (found) => !gone && setSession(found.session),
      (err: unknown) => !gone && setProblem(wrong(err)),
    );
    return () => {
      gone = true;
    };
  }, [link]);

  const backToShop = session?.returnUrl && !link.scanned ? session.returnUrl : null;

  /** The shop hears about it, and the buyer goes back there. */
  const paid = useCallback(
    (next: GatewayCheckoutSession, more: Record<string, unknown> = {}) => {
      setSession(next);
      tellShop(
        'anbarr:payment.success',
        { sessionId: next.id, amount: next.amount, currency: 'SLE', merchantHandle: next.merchantHandle, reference: next.reference, ...more },
        next,
      );
    },
    [tellShop],
  );

  const open = session?.status === 'open';
  useEffect(() => {
    if (session?.status !== 'paid' || !backToShop || embedded) return;
    const timer = window.setTimeout(() => window.location.assign(backToShop), 3000);
    return () => window.clearTimeout(timer);
  }, [session?.status, backToShop]);

  // Agreed in the app, or by scanning the code: this page finds out by asking.
  const id = session?.id;
  const elsewhere = open && (step === 'app' || step === 'number');
  useEffect(() => {
    if (!elsewhere || !id) return;
    let gone = false;
    const look = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const { session: now } = await api.getGatewaySession(id);
        if (gone) return;
        if (now.status === 'paid') paid(now);
        else if (now.status !== 'open') setSession(now);
        else if (now.approvalDeclined && step === 'app') {
          setStep('number');
          setNote('You said no in the app. Nothing was taken.');
        }
      } catch {
        // A weak connection: it asks again in a moment.
      }
    };
    const timer = window.setInterval(() => void look(), ASK_EVERY_MS);
    document.addEventListener('visibilitychange', look);
    return () => {
      gone = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [elsewhere, id, step, paid]);

  const go = (next: Step) => {
    setError(null);
    setNote(null);
    setStep(next);
  };
  useBackSteps(open && (step === 'app' || step === 'sign-in' || step === 'new-account') ? 1 : 0);

  const leave = () => {
    if (embedded) tellShop('anbarr:payment.close', undefined, session);
    else if (session?.cancelUrl && !link.scanned) window.location.assign(session.cancelUrl);
    else window.location.assign(backToShop ?? '/');
  };

  const sendToApp = async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await api.requestGatewayApproval(session.id, number);
      try {
        localStorage.setItem(NUMBER_KEY, number.trim());
      } catch {
        // They type it again next time.
      }
      setStep('app');
    } catch (err) {
      setError(wrong(err));
    } finally {
      setBusy(false);
    }
  };

  const signedIn = (next: WorkspaceSnapshot) => {
    setWallet(next);
    setBuyer(whoIs(next));
    go(next.user.hasPin ? 'pin' : 'new-pin');
  };

  const pay = async (scaToken: string, opened?: WorkspaceSnapshot) => {
    if (!session) return;
    setError(null);
    setNote(null);
    const known = opened ?? wallet;
    if (opened) setWallet(opened);
    if (known && known.user.balance < session.amount) return;
    try {
      const done = await api.payGatewaySession(session.id, scaToken);
      setWallet(done.snapshot);
      // Next time this phone only needs the PIN.
      if (!embedded) saveRememberedProfile(whoIs(done.snapshot));
      paid(done.session, {
        transactionId: done.transaction.id,
        payerHandle: done.session.payerHandle,
        proofSignature: done.proofSignature,
      });
    } catch (err) {
      if (!(err instanceof ApiError) || !err.explained) return setStep('unsure');
      tellShop('anbarr:payment.error', { message: err.message }, session);
      // Paid somewhere else meanwhile, or the wallet has less than this page thought.
      const [now, mine] = await Promise.all([api.getGatewaySession(session.id).catch(() => null), api.me().catch(() => null)]);
      if (now) setSession(now.session);
      if (mine) setWallet(mine);
      if (!mine || mine.user.balance >= session.amount) setError(err.message);
    }
  };

  const findOut = async () => {
    if (!session) return;
    setBusy(true);
    try {
      const { session: now } = await api.getGatewaySession(session.id);
      if (now.status === 'paid') paid(now);
      else {
        setSession(now);
        go('pin');
        setNote('It did not go through, and nothing was taken. Enter your PIN to try again.');
      }
    } catch (err) {
      setError(wrong(err));
    } finally {
      setBusy(false);
    }
  };

  if (session && step === 'new-pin' && wallet) {
    return (
      <LockScreen
        user={wallet.user}
        initialMode="setup-create"
        onUnlockSuccess={signedIn}
        onSetupSuccess={signedIn}
        onRequireFullLogin={() => go('sign-in')}
      />
    );
  }

  const short = session && wallet ? Math.round((session.amount - wallet.user.balance) * 100) / 100 : 0;

  const page = () => {
    if (problem) {
      return (
        <State icon="error" tone="bad" title="We could not open this payment" detail={`${problem} No money was taken. Go back to the shop and try again.`}>
          <MainButton onClick={leave}>Go back</MainButton>
        </State>
      );
    }
    if (!session) {
      return (
        <div className="py-24">
          <Waiting>One moment…</Waiting>
        </div>
      );
    }
    const shop = session.merchantName;

    if (session.status === 'paid') {
      return (
        <State
          icon="check"
          tone="good"
          title={`${formatSLE(session.amount)} paid`}
          detail={
            link.scanned
              ? `${shop} has it. You can go back to your computer.`
              : backToShop && !embedded
                ? `${shop} has it. We are taking you back there.`
                : `${shop} has it.`
          }
        >
          {backToShop ? (
            <MainButton onClick={() => window.location.assign(backToShop)}>Back to {shop}</MainButton>
          ) : (
            <MainButton onClick={() => (embedded ? tellShop('anbarr:payment.close', undefined, session) : window.location.assign('/'))}>Done</MainButton>
          )}
          {backToShop && isNativeApp() && <QuietButton onClick={() => window.location.assign('/')}>Open my wallet</QuietButton>}
        </State>
      );
    }
    if (session.status !== 'open') {
      return (
        <State
          icon={session.status === 'refunded' ? 'undo' : 'schedule'}
          tone="waiting"
          title={session.status === 'refunded' ? 'This was paid back' : 'This payment ran out of time'}
          detail={session.status === 'refunded' ? `${shop} sent the money back.` : `Nothing was taken. Go back to ${shop} to start again.`}
        >
          <MainButton onClick={leave}>Go back</MainButton>
        </State>
      );
    }

    return (
      <>
        <div className="pt-2 short:pt-0 text-center">
          <p className="text-lg text-ink-muted">Pay {shop}</p>
          <h1 className="font-display text-[2.5rem] short:text-[2rem] leading-tight font-bold text-ink tabular-nums">{formatSLE(session.amount)}</h1>
          <p className="mt-0.5 text-base text-ink-muted">
            {session.title}
            {session.reference && !session.title.includes(session.reference) && ` · ${session.reference}`}
          </p>
        </div>
        <div className="mt-4 border-t border-border pt-4 sm:mt-5 sm:pt-5 short:mt-2.5 short:pt-2.5">{todo(session)}</div>
      </>
    );
  };

  const todo = (order: GatewayCheckoutSession) => {
    const bad = error && <Notice tone="bad">{error}</Notice>;
    const said = note && <Notice>{note}</Notice>;

    if (step === 'unsure') {
      return (
        <div className="space-y-4">
          <Notice tone="careful">We lost the connection, so we do not know yet if you paid. Check before you try again.</Notice>
          {bad}
          <MainButton busy={busy && 'Checking…'} onClick={() => void findOut()}>
            Check now
          </MainButton>
        </div>
      );
    }

    if (step === 'pin' && buyer) {
      const person = (
        <div className="flex items-center gap-3">
          <Face name={buyer.name} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[17px] leading-snug font-semibold text-ink">{buyer.name}</p>
            <p className="truncate text-[15px] text-ink-muted">{buyer.handle}</p>
          </div>
          <TextButton
            onClick={() => {
              setAuthToken(null);
              setWallet(null);
              go('number');
            }}
          >
            Not you?
          </TextButton>
        </div>
      );
      if (buyer.id === order.merchantId) {
        return (
          <div className="space-y-4">
            {person}
            <Notice tone="careful">This is your own shop. Somebody else has to pay it.</Notice>
          </div>
        );
      }
      if (short > 0 && wallet) {
        return (
          <div className="space-y-5">
            {person}
            <p className="text-center text-lg text-ink">
              You have {formatSLE(wallet.user.balance)}. Add {formatSLE(short)} and you can pay.
            </p>
            {bad}
            <MainButton onClick={() => setAdding(true)}>Add {formatSLE(short)}</MainButton>
          </div>
        );
      }
      return (
        <div className="space-y-5 short:space-y-2.5">
          {person}
          {said}
          {bad}
          <ConfirmPad
            key={buyer.id}
            label="Enter your PIN to pay. No fee."
            context={{
              mode: 'gateway-pay',
              identifier: buyer.handle,
              displayName: buyer.name,
              biometricsEnrolled: buyer.biometricsEnabled,
              sessionId: order.id,
              merchantName: order.merchantName,
              amount: order.amount,
              onAuthorized: pay,
            }}
          />
        </div>
      );
    }

    if (step === 'sign-in' || step === 'new-account') {
      return (
        <FintechAuthFlow key={step} first={step === 'sign-in' ? 'signin' : 'name'} onBack={() => go('number')} onSuccess={signedIn} />
      );
    }

    if (step === 'app') {
      return (
        <div className="space-y-5 text-center">
          <div>
            <h2 className="font-display text-xl font-bold text-ink">Now open Anbarr Pay on your phone</h2>
            <p className="mt-2 text-base text-ink-muted">Say yes to {order.merchantName} there with your PIN.</p>
          </div>
          <Waiting>This page goes on by itself</Waiting>
          <MainLink href="/" target="_blank" rel="noopener" className="md:hidden">
            Open Anbarr Pay
          </MainLink>
          <p className="text-base text-ink-muted">
            Nothing there? We sent it to <span className="font-semibold text-ink tabular-nums">{number.trim()}</span>.
          </p>
          <p className="-mt-3">
            <TextButton onClick={() => go('number')}>Change the number</TextButton>
            <TextButton onClick={() => go('sign-in')}>Sign in here</TextButton>
          </p>
        </div>
      );
    }

    return (
      <>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void sendToApp();
          }}
        >
          {said}
          <Field id="buyer-number" label="Your phone number" hint="The one on your Anbarr Pay account">
            <input
              id="buyer-number"
              type="tel"
              autoComplete="tel"
              placeholder="076 123456"
              value={number}
              onChange={(e) => {
                setNumber(e.target.value);
                setError(null);
              }}
              className={inputLook}
            />
          </Field>
          {bad}
          <MainButton type="submit" missing={number.replace(/\D/g, '').length < 8 && 'Type your whole phone number.'} busy={busy && 'One moment…'}>
            Continue
          </MainButton>
        </form>
        <p className="mt-2 text-center">
          <TextButton onClick={() => go('sign-in')}>Sign in here</TextButton>
          <TextButton onClick={() => go('new-account')}>I am new</TextButton>
        </p>
        {!link.scanned && (
          <div className="mt-4 hidden items-center gap-5 border-t border-border pt-5 md:flex">
            <QrCode text={checkoutLink(order.id)} label="QR code to pay on your phone" className="h-32 w-32 shrink-0 rounded-xl" />
            <p className="text-base text-ink">Or scan this with your phone and pay there.</p>
          </div>
        )}
      </>
    );
  };

  return (
    <div className="min-h-dvh pt-phone pb-phone bg-surface-card text-ink sm:bg-surface sm:py-10">
      <main className="mx-auto w-full max-w-md bg-surface-card sm:rounded-3xl sm:border sm:border-border">
        <header className="flex h-16 short:h-12 items-center justify-between pr-2 pl-5">
          <span className="inline-flex items-center gap-2.5 font-display text-base font-semibold text-ink">
            {open && step === 'app' ? (
              <button
                type="button"
                aria-label="Back"
                onClick={() => go('number')}
                className="-ml-3 flex h-12 w-12 items-center justify-center rounded-full hover:bg-surface-muted cursor-pointer"
              >
                <Icon name="arrow_back" className="text-[26px]" />
              </button>
            ) : (
              <img src="/icon.svg" alt="" className="h-8 w-8 rounded-lg" />
            )}
            Anbarr Pay
          </span>
          <button
            type="button"
            aria-label="Close and go back to the shop"
            onClick={leave}
            className="flex h-12 w-12 items-center justify-center rounded-full text-ink-muted hover:bg-surface-muted cursor-pointer"
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="px-5 pb-3 sm:pb-8">{page()}</div>
      </main>

      {adding && wallet && (
        <Suspense fallback={null}>
          <AddMoneyFlow
            snapshot={wallet}
            amount={short}
            onClose={() => setAdding(false)}
            onUpdated={setWallet}
            onAdded={() => {
              setAdding(false);
              setNote('The money is in your wallet.');
            }}
          />
        </Suspense>
      )}
    </div>
  );
};

const LOOK = {
  good: 'bg-success-soft text-success',
  waiting: 'bg-warning-soft text-warning',
  bad: 'bg-danger-soft text-danger',
} as const;

/** The whole page when there is nothing left to pay: what happened, and the way out. */
const State: React.FC<{ icon: string; tone: keyof typeof LOOK; title: string; detail: string; children: React.ReactNode }> = ({
  icon,
  tone,
  title,
  detail,
  children,
}) => (
  <div className="pt-6 text-center">
    <div role={tone === 'bad' ? 'alert' : 'status'}>
      <span className={`mx-auto flex h-20 w-20 items-center justify-center rounded-full ${LOOK[tone]}`}>
        <Icon name={icon} className="text-[44px]" />
      </span>
      <h1 className="mt-5 font-display text-[1.75rem] leading-tight font-bold text-ink">{title}</h1>
      <p className="mt-2 text-base text-ink-muted">{detail}</p>
    </div>
    <div className="mt-8 space-y-3">{children}</div>
  </div>
);
