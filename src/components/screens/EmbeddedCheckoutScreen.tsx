import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, formatSLE, NoConnectionError, type EmbedPayer, type MobileMoneyMovement } from '../../lib/api';
import { answerWithFinger, FingerprintError, phoneHasFingerprint } from '../../lib/webauthn';
import type { GatewayCheckoutSession } from '../../types';
import { CheckoutHead, CheckoutState, OrderAmount, whoHasIt } from '../checkoutParts';
import { DialCode, howToApprove, useSecondsLeft } from '../modals/AddMoneyFlow';
import { PinPad } from '../PinPad';
import { Face, Field, inputLook, MainButton, Notice, TextButton, Waiting } from '../ui';

/**
 * The checkout a shop shows inside its own page (anbarrpay.com/embed/checkout/:sessionId).
 *
 * The buyer types the phone or email of their Anbarr Pay account, types the code we send them, then
 * confirms with their PIN or fingerprint. If their balance is short, they can add exactly the
 * difference from Orange Money or Afrimoney right here (one code to dial), then confirm as usual,
 * without leaving the shop. Everything they type goes to Anbarr Pay only: the shop's page around
 * this frame cannot read it. The frame never signs in to the account and keeps nothing.
 *
 * Messages to the shop go only to the origin the shop named when it created the checkout, and the
 * shop must still check the payment on its own server (its webhook), never trust a message alone.
 *
 * The shop makes the frame as tall as this page says it is, so nothing here may stick to the screen
 * or take its size from it.
 */

type Step = 'loading' | 'error' | 'identify' | 'code' | 'confirm' | 'paid';
type HostMessage = 'anbarr:embed.ready' | 'anbarr:embed.resize' | 'anbarr:payment.success' | 'anbarr:payment.close';

/** Before another code can be asked for, so nobody uses up the few they get. */
const WAIT_FOR_CODE = 30;

const wrong = (err: unknown) => (err instanceof Error && err.message ? err.message : 'That did not work. Please try again.');

export function EmbeddedCheckoutScreen({ sessionId }: { sessionId: string }) {
  const [step, setStep] = useState<Step>('loading');
  const [session, setSession] = useState<GatewayCheckoutSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [identifier, setIdentifier] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [sentMessage, setSentMessage] = useState('');
  const [resendIn, setResendIn] = useState(0);
  const [code, setCode] = useState('');
  const [token, setToken] = useState('');
  const [payer, setPayer] = useState<EmbedPayer | null>(null);
  const [pin, setPin] = useState('');
  const [hasFinger, setHasFinger] = useState(false);
  const [topUp, setTopUp] = useState<MobileMoneyMovement | null>(null);
  const [added, setAdded] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const tellShop = useCallback(
    (type: HostMessage, data?: unknown) => {
      const target = session?.parentOrigin;
      if (!target || window.parent === window) return;
      window.parent.postMessage({ type, sessionId, data }, target);
    },
    [session, sessionId],
  );

  useEffect(() => {
    let gone = false;
    void phoneHasFingerprint().then((can) => !gone && setHasFinger(can));
    api.getGatewaySession(sessionId).then(
      ({ session: found }) => {
        if (gone) return;
        setSession(found);
        if (found.status === 'paid') setStep('paid');
        else if (found.status === 'open') setStep('identify');
        else {
          setError('This payment is no longer open.');
          setStep('error');
        }
      },
      (err: unknown) => {
        if (gone) return;
        setError(wrong(err));
        setStep('error');
      },
    );
    return () => {
      gone = true;
    };
  }, [sessionId]);

  // Tell the shop we are ready, and keep the frame as tall as its content.
  useEffect(() => {
    if (!session) return;
    tellShop('anbarr:embed.ready');
    const node = rootRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => tellShop('anbarr:embed.resize', { height: Math.ceil(node.scrollHeight) }));
    observer.observe(node);
    return () => observer.disconnect();
  }, [session, tellShop]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = window.setTimeout(() => setResendIn((left) => left - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendIn]);

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setPin('');
      // Closing the phone's fingerprint window is a choice: the PIN is right here.
      if (!(err instanceof FingerprintError && err.problem === 'cancelled')) setError(wrong(err));
    } finally {
      setBusy(false);
    }
  };

  const sendCode = () =>
    run(async () => {
      const res = await api.embedIdentify(sessionId, identifier.trim());
      setChallengeId(res.challengeId);
      setSentMessage(res.message);
      setResendIn(WAIT_FOR_CODE);
      setCode('');
      setStep('code');
    });

  const checkCode = (typed: string) =>
    run(async () => {
      const res = await api.embedVerify(sessionId, challengeId, typed);
      setToken(res.token);
      setPayer(res.payer);
      setStep('confirm');
    });

  const finish = (reference: string | null, transactionId: string | null) => {
    setPin('');
    setToken('');
    setStep('paid');
    tellShop('anbarr:payment.success', { sessionId, reference, transactionId });
  };

  const pay = (proof: () => Promise<Parameters<typeof api.embedPay>[1]>) =>
    run(async () => {
      const agreed = await proof();
      try {
        const res = await api.embedPay(sessionId, agreed);
        finish(res.reference, res.transactionId);
      } catch (err) {
        // The answer can get lost on the way back, and the order itself knows whether it is paid.
        const now = await api.getGatewaySession(sessionId).catch(() => null);
        if (now?.session.status !== 'paid') throw err;
        finish(now.session.reference ?? null, now.session.transactionId ?? null);
      }
    });

  const payWithPin = (typed: string) => pay(async () => ({ challengeId, token, method: 'pin', pin: typed }));

  const payWithFinger = () =>
    pay(async () => {
      const { challengeId: fingerId, options } = await api.embedPasskeyOptions(sessionId, challengeId, token);
      return { challengeId, token, method: 'passkey', passkey: await answerWithFinger(fingerId, options) };
    });

  const startTopUp = () =>
    run(async () => {
      const res = await api.embedTopUp(sessionId, challengeId, token);
      setPayer(res.payer);
      setTopUp(res.topUp);
    });

  // While the code is out, ask every few seconds whether the phone approved it.
  useEffect(() => {
    if (step !== 'confirm' || !topUp || topUp.status !== 'processing') return;
    let stopped = false;
    const timer = window.setInterval(async () => {
      try {
        const res = await api.embedTopUpStatus(sessionId, challengeId, token, topUp.id);
        if (stopped) return;
        if (res.topUp.status === 'completed') {
          setPayer(res.payer);
          setAdded(res.topUp.amount);
          setTopUp(null);
        } else if (res.topUp.status !== topUp.status) {
          setTopUp(res.topUp);
        }
      } catch (err) {
        // Mobile data drops often: keep asking. A clear no (the checkout closed, the time ran out)
        // stops here and says why.
        if (stopped || err instanceof NoConnectionError || (err instanceof ApiError && !err.explained)) return;
        setTopUp(null);
        setError(wrong(err));
      }
    }, 4000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [step, topUp, sessionId, challengeId, token]);

  const startOver = () => {
    setTopUp(null);
    setAdded(null);
    setStep('identify');
    setChallengeId('');
    setCode('');
    setToken('');
    setPayer(null);
    setPin('');
    setError(null);
  };

  const bad = error && <Notice tone="bad">{error}</Notice>;

  const todo = (order: GatewayCheckoutSession) => {
    if (step === 'identify') {
      return (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void sendCode();
          }}
        >
          <Field id="buyer" label="Your phone number or email" hint="The one on your Anbarr Pay account">
            <input
              id="buyer"
              className={inputLook}
              value={identifier}
              onChange={(e) => {
                setIdentifier(e.target.value);
                setError(null);
              }}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              inputMode="email"
              placeholder="076 123456"
              maxLength={120}
            />
          </Field>
          {bad}
          <MainButton type="submit" missing={identifier.trim().length < 5 && 'Type your phone number or email.'} busy={busy && 'One moment…'}>
            Continue
          </MainButton>
        </form>
      );
    }

    if (step === 'code') {
      return (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void checkCode(code);
          }}
        >
          <Field id="buyer-code" label="Type the code we sent you" hint={sentMessage}>
            <input
              id="buyer-code"
              className={`${inputLook} tabular-nums`}
              value={code}
              onChange={(e) => {
                const typed = e.target.value.replace(/\D/g, '').slice(0, 6);
                setCode(typed);
                setError(null);
                if (typed.length === 6 && typed !== code) void checkCode(typed);
              }}
              autoComplete="one-time-code"
              inputMode="numeric"
              autoFocus
            />
          </Field>
          {bad}
          <MainButton type="submit" missing={code.length < 6 && 'Type all 6 digits.'} busy={busy && 'Checking…'}>
            Continue
          </MainButton>
          <p className="text-center">
            <TextButton className="tabular-nums" disabled={busy || resendIn > 0} onClick={() => void sendCode()}>
              {resendIn > 0 ? `Send it again in ${resendIn} s` : 'Send it again'}
            </TextButton>
            <TextButton disabled={busy} onClick={startOver}>
              Change the number
            </TextButton>
          </p>
        </form>
      );
    }

    if (!payer) return null;
    return (
      <div className="space-y-5">
        <div className="flex items-center gap-3">
          <Face name={payer.firstName} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[17px] leading-snug font-semibold text-ink">{payer.firstName}</p>
            <p className="truncate text-[15px] text-ink-muted">{payer.handle}</p>
          </div>
          <TextButton disabled={busy} onClick={startOver}>
            Not you?
          </TextButton>
        </div>

        {!payer.enoughBalance && topUp ? (
          <AddWhatIsMissing movement={topUp} busy={busy} problem={error} onAgain={() => void startTopUp()} />
        ) : !payer.enoughBalance && payer.canTopUp ? (
          <>
            <p className="text-center text-lg text-balance text-ink">Add {formatSLE(payer.shortBy)} from Orange Money or Afrimoney and you can pay.</p>
            {bad}
            <MainButton busy={busy && 'One moment…'} onClick={() => void startTopUp()}>
              Add {formatSLE(payer.shortBy)}
            </MainButton>
          </>
        ) : !payer.enoughBalance ? (
          <Notice tone="careful">
            {payer.topUpBlocked || `You need ${formatSLE(payer.shortBy)} more. Add it in your Anbarr Pay app, then start again here.`}
          </Notice>
        ) : !payer.hasPin && !payer.hasPasskey ? (
          <Notice tone="careful">You have no PIN yet. Open your Anbarr Pay app and choose one, then start again here.</Notice>
        ) : (
          <>
            {payer.hasPin ? (
              <PinPad
                value={pin}
                onChange={(next) => {
                  setPin(next);
                  setError(null);
                }}
                onComplete={(typed) => void payWithPin(typed)}
                disabled={busy}
                error={error}
                label={
                  busy ? (
                    'One moment…'
                  ) : added !== null ? (
                    <>
                      <span className="font-semibold text-ink">{formatSLE(added)} added.</span> Enter your PIN to pay.
                    </>
                  ) : (
                    'Enter your PIN to pay. No fee.'
                  )
                }
                onFingerprint={payer.hasPasskey && hasFinger ? () => void payWithFinger() : undefined}
              />
            ) : (
              <>
                {bad}
                <MainButton busy={busy && 'One moment…'} onClick={() => void payWithFinger()}>
                  Pay with your fingerprint
                </MainButton>
              </>
            )}
          </>
        )}
        <p className="text-center text-[15px] text-ink-muted">{order.merchantName} never sees your PIN.</p>
      </div>
    );
  };

  return (
    // The PIN keys take their size from the room there is, and here the frame grows with them.
    <div ref={rootRef} style={{ '--frame-room': '680px' } as React.CSSProperties} className="bg-surface-card pb-6 text-ink">
      <div className="mx-auto w-full max-w-md">
        <CheckoutHead onClose={session && step !== 'paid' ? () => tellShop('anbarr:payment.close') : undefined} />
        <div className="px-5">
          {step === 'loading' && (
            <div className="py-16">
              <Waiting>One moment…</Waiting>
            </div>
          )}
          {step === 'error' && (
            <CheckoutState icon="error" tone="bad" title="We could not open this payment" detail={`${error} No money was taken. Go back to the shop and try again.`} />
          )}
          {step === 'paid' && session && (
            <CheckoutState icon="check" tone="good" title={`${formatSLE(session.amount)} paid`} detail={whoHasIt(session)} />
          )}
          {session && (step === 'identify' || step === 'code' || step === 'confirm') && (
            <>
              <OrderAmount order={session} />
              <div className="mt-4 border-t border-border pt-4">{todo(session)}</div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

interface AddWhatIsMissingProps {
  movement: MobileMoneyMovement;
  busy: boolean;
  problem: string | null;
  onAgain: () => void;
}

/** The code to dial. The page goes on to the PIN by itself when the money is there. */
const AddWhatIsMissing: React.FC<AddWhatIsMissingProps> = ({ movement, busy, problem, onAgain }) => {
  const left = useSecondsLeft(movement);
  if (movement.status === 'failed' || left === 0) {
    return (
      <div className="space-y-4">
        <Notice tone="careful">
          {movement.status === 'failed'
            ? 'That did not go through. No money was taken.'
            : 'This code no longer works. If you already approved it, this page goes on by itself in a moment.'}
        </Notice>
        {problem && <Notice tone="bad">{problem}</Notice>}
        <MainButton busy={busy && 'One moment…'} onClick={onAgain}>
          Get a new code
        </MainButton>
      </div>
    );
  }
  const { title, hint } = howToApprove(movement);
  return (
    <div className="space-y-4">
      <div className="text-center">
        <h2 className="font-display text-xl font-bold text-ink">{title}</h2>
        <p className="mt-1 text-base text-ink-muted">{hint}</p>
      </div>
      <DialCode movement={movement} left={left} />
      {/* Some shops do not let what is in their page open the phone's dialler. */}
      <p className="text-center text-[15px] text-ink-muted md:hidden">Nothing opens? Copy the code and dial it yourself.</p>
    </div>
  );
};
