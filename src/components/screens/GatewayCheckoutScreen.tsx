import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatShortDate, formatSLE, setAuthToken } from '../../lib/api';
import { GatewayCheckoutSession, LedgerTransaction, WorkspaceSnapshot } from '../../types';
import { AuthGate } from '../AuthGate';
import { AddMoneyFlow } from '../modals/AddMoneyFlow';
import {
  SecurityChallengeContext,
  SecurityChallengeModal,
} from '../SecurityChallengeModal';

export const GatewayCheckoutScreen: React.FC = () => {
  const [session, setSession] = useState<GatewayCheckoutSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [paidTx, setPaidTx] = useState<LedgerTransaction | null>(null);
  const [proofSig, setProofSig] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);

  const [topUpOpen, setTopUpOpen] = useState(false);

  // Pay from the app: the buyer types their number, approves in the Anbarr Pay app, and this page
  // finds out by asking every few seconds. No sign-in here.
  const [signInHere, setSignInHere] = useState(false);
  const [phone, setPhone] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [waitingForApp, setWaitingForApp] = useState(false);
  const [declinedInApp, setDeclinedInApp] = useState(false);
  const [paidInApp, setPaidInApp] = useState(false);
  const returnTimer = useRef<number | null>(null);
  const [challengeOpen, setChallengeOpen] = useState(false);
  const [challengeContext, setChallengeContext] = useState<SecurityChallengeContext | null>(null);

  const params = new URLSearchParams(window.location.search);
  const sessionParam = params.get('session');
  const pkParam = params.get('pk');
  const amountParam = params.get('amount');
  const titleParam = params.get('title');
  const referenceParam = params.get('reference') || undefined;
  const customerEmailParam = params.get('customerEmail') || undefined;
  const returnUrlParam = params.get('returnUrl') || undefined;
  const cancelUrlParam = params.get('cancelUrl') || undefined;
  const parentOriginParam = params.get('parentOrigin') || undefined;

  const postToHost = useCallback(
    (type: 'anbarr:payment.success' | 'anbarr:payment.close' | 'anbarr:payment.error', data?: unknown, s?: GatewayCheckoutSession | null) => {
      if (window.parent === window) return;
      const targetSession = s ?? session;
      const allowed = targetSession?.allowedOrigins ?? [];
      let targetOrigin: string | null = null;
      if (targetSession?.parentOrigin) {
        targetOrigin = targetSession.parentOrigin;
      } else if (parentOriginParam && (allowed.includes('*') || allowed.includes(parentOriginParam))) {
        targetOrigin = parentOriginParam;
      } else if (allowed.includes('*')) {
        targetOrigin = '*';
      }
      if (!targetOrigin) return;
      window.parent.postMessage({ type, data }, targetOrigin);
    },
    [session, parentOriginParam],
  );

  useEffect(() => {
    let active = true;
    const init = async () => {
      setLoading(true);
      setLoadError(null);
      try {
        if (sessionParam) {
          const res = await api.getGatewaySession(sessionParam);
          if (active) setSession(res.session);
        } else if (pkParam && amountParam && titleParam) {
          const parsedAmount = Number(amountParam);
          if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
            throw new Error('Checkout amount must be a positive SLE figure.');
          }
          const res = await api.createGatewaySession({
            publicKey: pkParam,
            amount: parsedAmount,
            title: titleParam,
            reference: referenceParam,
            customerEmail: customerEmailParam,
            returnUrl: returnUrlParam,
            cancelUrl: cancelUrlParam,
            parentOrigin: parentOriginParam,
          });
          if (active) setSession(res.session);
        } else {
          throw new Error('Missing checkout session ID or merchant publishable key.');
        }
      } catch (err) {
        if (active) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load Anbarr Pay checkout.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void init();
    return () => {
      active = false;
    };
  }, [sessionParam, pkParam, amountParam, titleParam, referenceParam, customerEmailParam, returnUrlParam, cancelUrlParam, parentOriginParam]);

  useEffect(() => {
    if (!waitingForApp || !session) return;
    let active = true;
    const sessionId = session.id;
    const tick = async () => {
      try {
        const res = await api.getGatewaySession(sessionId);
        if (!active) return;
        const next = res.session;
        if (next.status === 'paid') {
          setWaitingForApp(false);
          setPaidInApp(true);
          setSession(next);
          postToHost('anbarr:payment.success', {
            sessionId: next.id,
            amount: next.amount,
            currency: 'SLE',
            merchantHandle: next.merchantHandle,
            reference: next.reference,
          }, next);
          if (next.returnUrl && window.parent === window) {
            const url = next.returnUrl;
            returnTimer.current = window.setTimeout(() => window.location.assign(url), 3000);
          }
        } else if (next.status !== 'open') {
          setWaitingForApp(false);
          setSession(next);
        } else if (next.approvalDeclined) {
          setWaitingForApp(false);
          setDeclinedInApp(true);
        }
      } catch {
        // A weak connection: the next tick tries again.
      }
    };
    const timer = window.setInterval(() => void tick(), 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [waitingForApp, session, postToHost]);

  useEffect(() => () => {
    if (returnTimer.current) window.clearTimeout(returnTimer.current);
  }, []);

  const sendToApp = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!session) return;
    setSending(true);
    setSendError(null);
    setDeclinedInApp(false);
    try {
      await api.requestGatewayApproval(session.id, phone);
      setWaitingForApp(true);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Could not send it to your app. Try again.');
    } finally {
      setSending(false);
    }
  };

  const handleOpenSecurityChallenge = () => {
    if (!session || !snapshot) return;
    setPayError(null);
    setChallengeContext({
      mode: 'gateway-pay',
      identifier: snapshot.user.handle,
      displayName: snapshot.user.name,
      biometricsEnrolled: snapshot.user.biometricsEnabled,
      sessionId: session.id,
      merchantName: session.merchantName,
      amount: session.amount,
      onAuthorized: async (scaToken) => {
        setPaying(true);
        setPayError(null);
        try {
          const res = await api.payGatewaySession(session.id, scaToken);
          setSession(res.session);
          setPaidTx(res.transaction);
          setProofSig(res.proofSignature);
          setSnapshot(res.snapshot);
          postToHost(
            'anbarr:payment.success',
            {
              sessionId: res.session.id,
              transactionId: res.transaction.id,
              amount: res.session.amount,
              currency: 'SLE',
              merchantHandle: res.session.merchantHandle,
              payerHandle: res.session.payerHandle,
              reference: res.session.reference,
              proofSignature: res.proofSignature,
            },
            res.session,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Payment settlement failed.';
          setPayError(msg);
          postToHost('anbarr:payment.error', { message: msg }, session);
        } finally {
          setPaying(false);
        }
      },
    });
    setChallengeOpen(true);
  };

  return (
    <div className="min-h-screen bg-surface text-ink flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-surface-card border border-border rounded-3xl shadow-xl overflow-hidden">
        {/* Compact Branded Merchant Header */}
        <div className="bg-hero text-on-hero p-5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <img src="/icon.svg" alt="" className="w-8 h-8 rounded-xl shrink-0" />
            <div className="min-w-0">
              <div className="font-display text-sm font-bold tracking-tight truncate">
                Anbarr Pay
              </div>
              <div className="text-[11px] text-white/70 font-medium truncate">
                {session ? `Checkout for ${session.merchantName}` : 'Checkout'}
              </div>
            </div>
          </div>

          <button
            type="button"
            aria-label="Cancel and close checkout"
            onClick={() => {
              if (window.parent === window && session?.cancelUrl) {
                window.location.assign(session.cancelUrl);
              } else {
                postToHost('anbarr:payment.close');
              }
            }}
            className="w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        <div className="p-5 sm:p-6 space-y-5">
          {loading ? (
            <div className="py-12 text-center space-y-2">
              <div className="text-sm font-semibold text-ink">Opening your checkout…</div>
              <div className="text-xs text-ink-muted">This takes a few seconds.</div>
            </div>
          ) : loadError || !session ? (
            <div className="py-8 text-center space-y-4">
              <div className="w-12 h-12 mx-auto rounded-2xl bg-danger-soft text-danger flex items-center justify-center">
                <span className="material-symbols-outlined text-[24px]">error</span>
              </div>
              <div className="space-y-1">
                <h1 className="font-display text-lg font-bold text-ink">We couldn’t open this checkout</h1>
                <p className="text-xs text-ink-muted">{loadError || 'This payment link is not valid.'}</p>
                <p className="text-xs text-ink-muted">No money has left your wallet. Go back to the shop and try again.</p>
              </div>
            </div>
          ) : (
            <>
              {/* Merchant Order Summary */}
              <div className="p-4 rounded-2xl bg-surface-muted border border-border space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-ink-muted truncate">
                      Pay {session.merchantName}
                    </div>
                    <h1 className="font-display text-base font-bold text-ink truncate mt-0.5">
                      {session.title}
                    </h1>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-display text-xl font-bold text-ink tabular-nums">
                      {formatSLE(session.amount)}
                    </div>
                  </div>
                </div>
                {session.reference && (
                  <div className="text-[11px] font-mono text-ink-subtle pt-1 border-t border-border/70">
                    Order ref: {session.reference}
                  </div>
                )}
              </div>

              {session.escrow && session.status === 'open' && (
                <div className="p-3.5 rounded-2xl bg-success-soft border border-success/20 flex items-start gap-2.5">
                  <span className="material-symbols-outlined text-success text-[20px] shrink-0" aria-hidden="true">verified_user</span>
                  <p className="text-xs text-ink leading-relaxed">
                    <span className="font-semibold">Protected by DealGuard.</span> {session.merchantName} gets this money
                    only after you receive your order. If it doesn’t come, you get your money back.
                  </p>
                </div>
              )}

              {session.status === 'paid' && (paidTx || paidInApp) ? (
                <div className="space-y-4 py-2">
                  <div className="p-4 rounded-2xl bg-success-soft border border-success/20 text-center space-y-2">
                    <span className="material-symbols-outlined text-success text-[30px]">
                      check_circle
                    </span>
                    <div className="font-display text-base font-bold text-ink">Payment sent</div>
                    <p className="text-xs text-ink-muted">
                      Paid {formatSLE(session.amount)} to {session.merchantName}
                      {paidTx ? ` on ${formatShortDate(paidTx.createdAt)}` : ' from your Anbarr Pay app'}.
                    </p>
                    {paidInApp && session.returnUrl && window.parent === window && (
                      <p className="text-xs text-ink-muted">Taking you back to {session.merchantName}…</p>
                    )}
                  </div>

                  {paidTx && (
                    <dl className="divide-y divide-border text-xs">
                      <div className="py-2 flex justify-between gap-3">
                        <dt className="text-ink-muted">Receipt number</dt>
                        <dd className="font-mono font-semibold text-ink">{paidTx.id}</dd>
                      </div>
                    </dl>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      if (session.returnUrl) {
                        window.location.assign(session.returnUrl);
                      } else {
                        postToHost('anbarr:payment.close');
                      }
                    }}
                    className="w-full h-11 rounded-2xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold cursor-pointer"
                  >
                    {session.returnUrl ? `Back to ${session.merchantName}` : 'Done'}
                  </button>
                </div>
              ) : session.status !== 'open' ? (
                <div className="space-y-4">
                  <div className="p-4 rounded-2xl bg-surface-muted text-xs text-ink-muted text-center">
                    {session.status === 'expired'
                      ? `This checkout has expired. Go back to ${session.merchantName} to pay again.`
                      : session.status === 'refunded'
                        ? 'This order was paid and then refunded.'
                        : 'This order has already been paid.'}
                  </div>
                  {session.returnUrl && (
                    <button
                      type="button"
                      onClick={() => window.location.assign(session.returnUrl!)}
                      className="w-full h-11 rounded-2xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold cursor-pointer"
                    >
                      Back to {session.merchantName}
                    </button>
                  )}
                </div>
              ) : !snapshot && signInHere ? (
                <div className="space-y-3">
                  <AuthGate
                    title="Sign in to pay"
                    subtitle={`Use your Anbarr Pay wallet to pay ${session.merchantName}. You’ll see the amount again before you confirm.`}
                    onSuccess={(snap) => setSnapshot(snap)}
                  />
                  <button
                    type="button"
                    onClick={() => setSignInHere(false)}
                    className="w-full text-xs font-semibold text-primary hover:underline cursor-pointer"
                  >
                    Approve in my Anbarr Pay app instead
                  </button>
                </div>
              ) : !snapshot && waitingForApp ? (
                <div className="space-y-4" aria-live="polite">
                  <div className="p-4 rounded-2xl bg-primary-soft border border-primary/20 text-center space-y-2">
                    <span className="material-symbols-outlined text-primary text-[32px] animate-pulse" aria-hidden="true">
                      phone_iphone
                    </span>
                    <h2 className="font-display text-base font-bold text-ink">Check your Anbarr Pay app</h2>
                    <p className="text-xs text-ink-muted leading-relaxed">
                      Open Anbarr Pay and approve {formatSLE(session.amount)} to {session.merchantName} with your PIN.
                      This page moves on by itself once you do.
                    </p>
                  </div>
                  <a
                    href="/"
                    target="_blank"
                    rel="noopener"
                    className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                  >
                    <span className="material-symbols-outlined text-[20px]" aria-hidden="true">open_in_new</span>
                    Open Anbarr Pay
                  </a>
                  <div className="text-[11px] text-ink-muted text-center leading-relaxed space-y-1">
                    <p>Nothing showing in the app? Check that {phone.trim() || 'the number'} is the number on your Anbarr Pay account.</p>
                    <p>
                      <button
                        type="button"
                        onClick={() => setWaitingForApp(false)}
                        className="font-semibold text-primary hover:underline cursor-pointer"
                      >
                        Change number or send again
                      </button>
                      {' · '}
                      <button
                        type="button"
                        onClick={() => {
                          setWaitingForApp(false);
                          setSignInHere(true);
                        }}
                        className="font-semibold text-primary hover:underline cursor-pointer"
                      >
                        Sign in here instead
                      </button>
                    </p>
                  </div>
                </div>
              ) : !snapshot ? (
                <form className="space-y-4" onSubmit={(e) => void sendToApp(e)}>
                  <div className="space-y-1">
                    <h2 className="font-display text-base font-bold text-ink">Pay with your Anbarr Pay app</h2>
                    <p className="text-xs text-ink-muted leading-relaxed">
                      Type the phone number on your Anbarr Pay account. The payment pops up in your app, and you
                      approve it there with your PIN. No need to sign in here.
                    </p>
                  </div>

                  {declinedInApp && (
                    <div role="status" className="p-3 rounded-xl bg-warning-soft text-xs font-medium text-ink">
                      You declined this in your app. Nothing was taken. Send it again to pay.
                    </div>
                  )}

                  <input
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    aria-label="Phone number on your Anbarr Pay account"
                    placeholder="076 123456"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full h-12 px-4 rounded-2xl border border-border-strong bg-surface text-base text-ink placeholder:text-ink-subtle focus:outline-2 focus:outline-primary"
                  />

                  {sendError && (
                    <div role="alert" className="p-3 rounded-xl bg-danger-soft border border-danger/20 text-xs font-medium text-danger">
                      {sendError}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={sending || phone.replace(/\D/g, '').length < 8}
                    className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[20px]" aria-hidden="true">send_to_mobile</span>
                    {sending ? 'Sending…' : 'Send to my app'}
                  </button>

                  <button
                    type="button"
                    onClick={() => setSignInHere(true)}
                    className="w-full text-xs font-semibold text-primary hover:underline cursor-pointer"
                  >
                    Sign in on this page instead
                  </button>
                </form>
              ) : (
                <div className="space-y-4">
                  <div className="p-4 rounded-2xl border border-border bg-surface flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs text-ink-muted">Paying from</div>
                      <div className="text-xs font-semibold text-ink truncate mt-0.5">
                        {snapshot.user.name} · <span className="font-mono">{formatSLE(snapshot.user.balance)}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setAuthToken(null);
                        setSnapshot(null);
                      }}
                      className="text-xs font-semibold text-primary hover:underline cursor-pointer shrink-0"
                    >
                      Switch
                    </button>
                  </div>

                  {payError && (
                    <div
                      role="alert"
                      className="p-3 rounded-xl bg-danger-soft border border-danger/20 text-xs font-medium text-danger"
                    >
                      {payError}
                    </div>
                  )}

                  {snapshot.user.id === session.merchantId ? (
                    <div className="p-3.5 rounded-xl bg-warning-soft text-xs font-medium text-ink">
                      This is your own checkout. Switch to a different account to pay it.
                    </div>
                  ) : snapshot.user.balance < session.amount ? (
                    <div className="space-y-3">
                      <div role="status" className="p-3.5 rounded-xl bg-warning-soft text-xs font-medium text-ink leading-relaxed">
                        You need {formatSLE(session.amount - snapshot.user.balance)} more to pay this order. Add it from
                        Orange Money or Afrimoney here: you dial one code, approve with your PIN, and come straight back.
                      </div>
                      <button
                        type="button"
                        onClick={() => setTopUpOpen(true)}
                        className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[20px]" aria-hidden="true">add</span>
                        <span>Add {formatSLE(session.amount - snapshot.user.balance)} from mobile money</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={paying}
                      onClick={handleOpenSecurityChallenge}
                      className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                    >
                      <span>{paying ? 'Paying…' : `Pay ${formatSLE(session.amount)}`}</span>
                    </button>
                  )}

                  <p className="text-[11px] text-center text-ink-muted">
                    No fee for you. Next, enter your PIN to confirm.
                  </p>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {topUpOpen && snapshot && session && (
        <AddMoneyFlow
          user={snapshot.user}
          availableBalance={snapshot.user.balance}
          initialAmount={Math.max(session.amount - snapshot.user.balance, 0)}
          onClose={() => setTopUpOpen(false)}
          onUpdated={(next) => setSnapshot(next)}
        />
      )}

      <SecurityChallengeModal
        open={challengeOpen}
        context={challengeContext}
        onClose={() => setChallengeOpen(false)}
      />
    </div>
  );
};
