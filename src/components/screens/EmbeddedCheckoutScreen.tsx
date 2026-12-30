import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatSLE, ussdCodeIn, type EmbedPayer, type MobileMoneyMovement } from '../../lib/api';
import { captureAssertionFromOptions } from '../../lib/webauthn';
import { CodeStep } from '../modals/AddMoneyFlow';
import type { GatewayCheckoutSession } from '../../types';

/**
 * The checkout a shop shows inside its own page (anbarrpay.com/embed/checkout/:sessionId).
 *
 * The buyer types the phone or email of their Anbarr Pay account, types the code we send them, then
 * confirms with their PIN or passkey. If their balance is short, they can add exactly the difference
 * from Orange Money or Afrimoney right here (one code to dial), then confirm as usual, without
 * leaving the shop. Everything they type goes to Anbarr Pay only: the shop's page
 * around this frame cannot read it. The frame never signs in to the account and keeps nothing.
 *
 * Messages to the shop go only to the origin the shop named when it created the checkout, and the
 * shop must still check the payment on its own server (its webhook), never trust a message alone.
 */

type Step = 'loading' | 'error' | 'identify' | 'code' | 'confirm' | 'paid';
type HostMessage =
  | 'anbarr:embed.ready'
  | 'anbarr:embed.resize'
  | 'anbarr:payment.success'
  | 'anbarr:payment.close'
  | 'anbarr:payment.error';

export function EmbeddedCheckoutScreen({ sessionId }: { sessionId: string }) {
  const [step, setStep] = useState<Step>('loading');
  const [session, setSession] = useState<GatewayCheckoutSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [identifier, setIdentifier] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [sentMessage, setSentMessage] = useState('');
  const [code, setCode] = useState('');
  const [token, setToken] = useState('');
  const [payer, setPayer] = useState<EmbedPayer | null>(null);
  const [pin, setPin] = useState('');
  const [reference, setReference] = useState<string | null>(null);
  const [topUp, setTopUp] = useState<MobileMoneyMovement | null>(null);
  const [topUpAdded, setTopUpAdded] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const post = useCallback(
    (type: HostMessage, data?: unknown) => {
      const target = session?.parentOrigin;
      if (!target || window.parent === window) return;
      window.parent.postMessage({ type, sessionId, data }, target);
    },
    [session, sessionId],
  );

  useEffect(() => {
    let active = true;
    api
      .getGatewaySession(sessionId)
      .then(({ session: s }) => {
        if (!active) return;
        setSession(s);
        if (s.status === 'paid') setStep('paid');
        else if (s.status !== 'open') {
          setError('This checkout is no longer open. Go back to the shop and start again.');
          setStep('error');
        } else setStep('identify');
      })
      .catch((err: Error) => {
        if (!active) return;
        setError(err.message || 'We could not open this checkout.');
        setStep('error');
      });
    return () => {
      active = false;
    };
  }, [sessionId]);

  // Tell the shop we are ready, and keep the frame as tall as its content.
  useEffect(() => {
    if (!session) return;
    post('anbarr:embed.ready');
    const node = rootRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => post('anbarr:embed.resize', { height: Math.ceil(node.scrollHeight) }));
    observer.observe(node);
    return () => observer.disconnect();
  }, [session, post]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const sendCode = () =>
    run(async () => {
      const res = await api.embedIdentify(sessionId, identifier.trim());
      setChallengeId(res.challengeId);
      setSentMessage(res.message);
      setCode('');
      setStep('code');
    });

  const checkCode = () =>
    run(async () => {
      const res = await api.embedVerify(sessionId, challengeId, code.trim());
      setToken(res.token);
      setPayer(res.payer);
      setStep('confirm');
    });

  const finish = (res: { reference: string | null; transactionId: string | null }) => {
    setReference(res.reference);
    setPin('');
    setToken('');
    setStep('paid');
    post('anbarr:payment.success', { sessionId, reference: res.reference, transactionId: res.transactionId });
  };

  const payWithPin = () =>
    run(async () => {
      finish(await api.embedPay(sessionId, { challengeId, token, method: 'pin', pin: pin.trim() }));
    });

  const payWithPasskey = () =>
    run(async () => {
      const { challengeId: webauthnId, options } = await api.embedPasskeyOptions(sessionId, challengeId, token);
      const passkey = await captureAssertionFromOptions(webauthnId, options);
      finish(await api.embedPay(sessionId, { challengeId, token, method: 'passkey', passkey }));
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
          stopped = true;
          window.clearInterval(timer);
          setPayer(res.payer);
          setTopUpAdded(res.topUp.amount);
          setTopUp(null);
        } else if (res.topUp.status !== topUp.status) {
          setTopUp(res.topUp);
        }
      } catch (err) {
        // Mobile data drops often: keep asking. Anything else (the checkout closed, the token ran
        // out) stops here and says why.
        if (err instanceof TypeError) return;
        stopped = true;
        window.clearInterval(timer);
        setTopUp(null);
        setError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
      }
    }, 4000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [step, topUp, sessionId, challengeId, token]);

  const startOver = () => {
    setTopUp(null);
    setTopUpAdded(null);
    setStep('identify');
    setChallengeId('');
    setCode('');
    setToken('');
    setPayer(null);
    setPin('');
    setError(null);
  };

  const input =
    'w-full rounded-2xl border border-border bg-surface px-4 py-3 text-base text-ink placeholder:text-ink-subtle focus:outline-none focus:ring-2 focus:ring-primary/40';
  const primary =
    'w-full rounded-2xl bg-primary hover:bg-primary-hover text-on-primary font-semibold py-3 text-sm disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed';
  const quiet = 'text-xs font-semibold text-primary cursor-pointer disabled:opacity-50';

  return (
    <div ref={rootRef} className="bg-surface text-ink p-3">
      <div className="w-full max-w-md mx-auto bg-surface-card border border-border rounded-3xl overflow-hidden">
        <div className="bg-hero text-on-hero px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <img src="/icon.svg" alt="" className="w-7 h-7 rounded-lg shrink-0" />
            <div className="font-display text-sm font-bold truncate">Pay with Anbarr Pay</div>
          </div>
          {step !== 'paid' && (
            <button
              type="button"
              onClick={() => post('anbarr:payment.close')}
              className="text-xs font-semibold text-white/80 hover:text-white cursor-pointer"
            >
              Cancel
            </button>
          )}
        </div>

        <div className="p-4 space-y-4">
          {session && (
            <div className="flex items-start justify-between gap-3 p-3 rounded-2xl bg-surface-muted border border-border">
              <div className="min-w-0">
                <div className="text-xs text-ink-muted truncate">Pay {session.merchantName}</div>
                <div className="text-sm font-semibold truncate">{session.title}</div>
                {session.escrow && (
                  <div className="text-[11px] text-ink-muted mt-1">
                    Held by Anbarr Pay until you receive your order.
                  </div>
                )}
              </div>
              <div className="font-display text-lg font-bold tabular-nums shrink-0">{formatSLE(session.amount)}</div>
            </div>
          )}

          {step === 'loading' && <p className="text-sm text-ink-muted py-6 text-center">Opening your checkout…</p>}

          {step === 'error' && (
            <div className="py-4 text-center space-y-2">
              <p className="text-sm font-semibold">We could not open this checkout</p>
              <p className="text-xs text-ink-muted">{error}</p>
              <p className="text-xs text-ink-muted">No money has left your wallet.</p>
            </div>
          )}

          {step === 'identify' && (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void sendCode();
              }}
            >
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-ink-muted">Phone number or email of your Anbarr Pay account</span>
                <input
                  className={input}
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  autoComplete="username"
                  inputMode="email"
                  placeholder="076 123 456 or you@example.com"
                  maxLength={120}
                  required
                />
              </label>
              <button type="submit" className={primary} disabled={busy || identifier.trim().length < 5}>
                {busy ? 'Sending…' : 'Send me a code'}
              </button>
            </form>
          )}

          {step === 'code' && (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void checkCode();
              }}
            >
              <p className="text-xs text-ink-muted">{sentMessage}</p>
              <input
                className={`${input} tracking-[0.4em] text-center font-mono`}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                autoComplete="one-time-code"
                inputMode="numeric"
                placeholder="000000"
                aria-label="6-digit code"
                required
              />
              <button type="submit" className={primary} disabled={busy || code.length !== 6}>
                {busy ? 'Checking…' : 'Continue'}
              </button>
              <div className="flex justify-between">
                <button type="button" className={quiet} onClick={startOver} disabled={busy}>
                  Use another number or email
                </button>
                <button type="button" className={quiet} onClick={() => void sendCode()} disabled={busy}>
                  Send a new code
                </button>
              </div>
            </form>
          )}

          {step === 'confirm' && payer && session && (
            <div className="space-y-3">
              <p className="text-sm">
                Hi {payer.firstName} <span className="text-ink-muted">({payer.handle})</span>
              </p>
              {topUpAdded !== null && payer.enoughBalance && (
                <p role="status" className="p-3 rounded-xl bg-success-soft text-xs font-medium text-ink">
                  {formatSLE(topUpAdded)} added to your wallet. Now confirm the payment.
                </p>
              )}
              {!payer.enoughBalance && topUp ? (
                <CodeStep
                  movement={topUp}
                  code={ussdCodeIn(topUp.payerInstruction)}
                  onNewCode={() => void startTopUp()}
                  onClose={() => setTopUp(null)}
                  closeLabel="Back"
                />
              ) : !payer.enoughBalance && payer.canTopUp ? (
                <div className="space-y-3">
                  <p role="status" className="p-3 rounded-xl bg-warning-soft text-xs font-medium text-ink leading-relaxed">
                    You need {formatSLE(payer.shortBy)} more to pay this order. Add it from Orange Money or Afrimoney here:
                    you dial one code, approve with your mobile money PIN, and come straight back to pay.
                  </p>
                  <button type="button" className={primary} onClick={() => void startTopUp()} disabled={busy}>
                    {busy ? 'Getting your code…' : `Add ${formatSLE(payer.shortBy)} from mobile money`}
                  </button>
                </div>
              ) : !payer.enoughBalance ? (
                <div className="space-y-2">
                  <p className="text-xs text-danger">
                    {payer.topUpBlocked ||
                      `Your balance is ${formatSLE(payer.shortBy)} short for this order. Add money in your Anbarr Pay app, then try again here.`}
                  </p>
                  <button type="button" className={quiet} onClick={startOver}>
                    Start again
                  </button>
                </div>
              ) : !payer.hasPin && !payer.hasPasskey ? (
                <p className="text-xs text-danger">
                  Set a PIN in your Anbarr Pay app first, then come back to pay.
                </p>
              ) : (
                <form
                  className="space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void payWithPin();
                  }}
                >
                  {payer.hasPin && (
                    <>
                      <label className="block space-y-1.5">
                        <span className="text-xs font-semibold text-ink-muted">
                          Enter your Anbarr Pay PIN to pay {formatSLE(session.amount)}
                        </span>
                        <input
                          className={`${input} tracking-[0.4em] text-center`}
                          type="password"
                          value={pin}
                          onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          autoComplete="off"
                          inputMode="numeric"
                          aria-label="PIN"
                        />
                      </label>
                      <button type="submit" className={primary} disabled={busy || pin.length < 4}>
                        {busy ? 'Paying…' : `Pay ${formatSLE(session.amount)}`}
                      </button>
                    </>
                  )}
                  {payer.hasPasskey && (
                    <button
                      type="button"
                      className={payer.hasPin ? `${quiet} w-full text-center` : primary}
                      onClick={() => void payWithPasskey()}
                      disabled={busy}
                    >
                      Pay with fingerprint or passkey
                    </button>
                  )}
                </form>
              )}
            </div>
          )}

          {step === 'paid' && (
            <div className="py-4 text-center space-y-2">
              <p className="font-display text-base font-bold">Payment sent</p>
              {session?.escrow ? (
                <p className="text-xs text-ink-muted">
                  Anbarr Pay holds it until you confirm you received your order.
                </p>
              ) : null}
              {reference && <p className="text-[11px] font-mono text-ink-subtle">Order ref: {reference}</p>}
            </div>
          )}

          {error && step !== 'error' && <p className="text-xs text-danger" role="alert">{error}</p>}

          <p className="text-[11px] text-ink-subtle text-center">
            You are typing into Anbarr Pay. {session?.merchantName || 'The shop'} cannot see your code or PIN.
          </p>
        </div>
      </div>
    </div>
  );
}
