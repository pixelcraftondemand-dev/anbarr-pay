import React, { useEffect, useRef, useState } from 'react';
import { api, formatSLE, type MobileMoneyMovement } from '../../lib/api';
import { phonePayout } from '../../lib/fundraiserPayout';
import { isCompleteNumber, networkFromStart, NETWORK_NAMES, type MobileNetwork } from '../../lib/networks';
import type { FundraiserCampaign, WorkspaceSnapshot } from '../../types';
import { NetworkFromNumber } from '../NetworkFromNumber';
import type { SecurityChallengeContext } from '../SecurityChallengeModal';
import { fieldClass, Icon, newKey, Sheet } from './shared';

const PAYABLE: MobileNetwork[] = ['orange', 'africell'];

interface Result {
  amount: number;
  /** Set when it was sent on to a phone. */
  movement?: MobileMoneyMovement;
  /** It reached the wallet but could not go on to the phone. */
  phoneError?: string;
}

/** The organiser takes out what the fundraiser holds: to a phone, or to their wallet. */
export const WithdrawSheet: React.FC<{
  campaign: FundraiserCampaign;
  snapshot: WorkspaceSnapshot;
  /** Orange Money and Afrimoney can be paid right now. */
  phonePayouts: boolean;
  onClose: () => void;
  requestSca: (ctx: SecurityChallengeContext) => void;
  onWithdrawn: (campaign: FundraiserCampaign, snapshot: WorkspaceSnapshot) => void;
  /** The answer never came back: ask the server what the fundraiser holds now. */
  onUnsure: () => void;
}> = ({ campaign, snapshot, phonePayouts, onClose, requestSca, onWithdrawn, onUnsure }) => {
  const { user } = snapshot;
  const available = campaign.availableBalance ?? 0;
  const [amount, setAmount] = useState(() => String(Math.min(available, user.limits.perTransactionMax)));
  const [to, setTo] = useState<'phone' | 'wallet'>(phonePayouts ? 'phone' : 'wallet');
  const [phone, setPhone] = useState(() => (PAYABLE.includes(networkFromStart(user.phone) as MobileNetwork) ? user.phone : ''));
  const [picked, setPicked] = useState<MobileNetwork | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const keyRef = useRef<string | null>(null);

  const numeric = Number(amount);
  const valid = Number.isFinite(numeric) && numeric > 0;
  const network = networkFromStart(phone) ?? picked;
  const parts = phonePayout(valid ? numeric : 0);

  // Follow the payment until the network says it arrived. It carries on if this window is closed.
  const waitingId = result?.movement?.status === 'processing' ? result.movement.id : null;
  useEffect(() => {
    if (!waitingId) return;
    const startedAt = Date.now();
    const timer = window.setInterval(async () => {
      if (Date.now() - startedAt > 5 * 60_000) return window.clearInterval(timer);
      try {
        const { movement } = await api.getMovement(waitingId);
        if (movement.status !== 'processing') setResult((r) => (r ? { ...r, movement } : r));
      } catch {
        // A dropped connection is common on mobile data: keep asking.
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [waitingId]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!valid) return setError('Enter an amount to withdraw.');
    if (numeric > available) return setError(`You can withdraw up to ${formatSLE(available)}.`);
    const number = phone.trim();
    if (to === 'phone') {
      if (!isCompleteNumber(number)) return setError('Enter the full phone number, e.g. 076 123 456.');
      if (!network || !PAYABLE.includes(network)) return setError('Enter an Orange Money or Afrimoney number.');
    }
    requestSca({
      mode: 'action-sca',
      identifier: user.handle,
      displayName: user.name,
      biometricsEnrolled: user.biometricsEnabled,
      action: 'withdraw',
      target: `fundraiser:${campaign.id.toLowerCase()}${to === 'phone' ? `:${number.replace(/\D/g, '')}` : ''}`,
      amount: numeric,
      title: `Withdraw ${formatSLE(numeric)}`,
      subtitle: to === 'phone' ? `To ${NETWORK_NAMES[network!]} ${number}` : 'To your Anbarr Pay wallet',
      onAuthorized: async (scaToken) => {
        setBusy(true);
        try {
          keyRef.current ??= newKey('fwd');
          const res = await api.withdrawFromFundraiser(campaign.id, {
            amount: numeric,
            scaToken,
            idempotencyKey: keyRef.current,
            ...(to === 'phone' ? { phone: number, channel: network! } : {}),
          });
          keyRef.current = null;
          setResult({ amount: numeric, movement: res.movement, phoneError: res.phoneError });
          onWithdrawn(res.campaign, res.snapshot);
        } catch (err) {
          if (err instanceof TypeError) {
            // No answer came back, so it may have gone through.
            keyRef.current = null;
            setError('Your connection dropped. Check what is left to withdraw before you try again.');
            onUnsure();
          } else {
            setError(err instanceof Error ? err.message : 'That did not work. Try again.');
          }
        } finally {
          setBusy(false);
        }
      },
    });
  };

  if (result) {
    const m = result.movement;
    const networkName = m ? NETWORK_NAMES[m.network as MobileNetwork] : '';
    const notSent = result.phoneError ?? (m?.status === 'failed' ? m.failureReason || 'The network did not accept the payment.' : null);
    return (
      <Sheet title={notSent ? 'The money is in your wallet' : m && m.status !== 'completed' ? 'On its way' : 'Money withdrawn'} onClose={onClose}>
        <div className="text-center space-y-3" role="status" aria-live="polite">
          <span className={`mx-auto w-14 h-14 rounded-full flex items-center justify-center ${notSent ? 'bg-warning-soft text-warning' : 'bg-success-soft text-success'}`}>
            <Icon name={notSent ? 'account_balance_wallet' : m ? 'smartphone' : 'check'} size={28} />
          </span>
          {notSent ? (
            <>
              <p className="text-base text-ink">
                <strong className="tabular-nums">{formatSLE(result.amount)}</strong> left your fundraiser and is in your Anbarr Pay wallet. It did not reach the phone.
              </p>
              <p className="text-sm text-ink-muted">{notSent}</p>
              <p className="text-sm text-ink-muted">To try again, go to Home and choose Cash out.</p>
            </>
          ) : m ? (
            <>
              <p className="text-base text-ink">
                <strong className="tabular-nums">{formatSLE(m.amount)}</strong> {m.status === 'completed' ? 'has reached' : 'is going to'} {networkName} {m.phone}.
              </p>
              {m.status !== 'completed' && <p className="text-sm text-ink-muted">It has not arrived yet. You can close this. If it fails, the money goes back to your wallet.</p>}
            </>
          ) : (
            <p className="text-base text-ink">
              <strong className="tabular-nums">{formatSLE(result.amount)}</strong> is now in your Anbarr Pay wallet.
            </p>
          )}
          <button type="button" onClick={onClose} className="mt-2 w-full h-12 rounded-full bg-primary text-on-primary text-base font-semibold cursor-pointer">
            Done
          </button>
        </div>
      </Sheet>
    );
  }

  const choice = (value: 'phone' | 'wallet', icon: string, label: string, note: string) => (
    <label className={`flex items-center gap-3 p-3 min-h-[52px] rounded-xl border cursor-pointer ${to === value ? 'border-primary bg-primary-soft' : 'border-border'}`}>
      <input type="radio" name="withdraw-to" checked={to === value} onChange={() => setTo(value)} className="accent-[var(--color-primary)] w-4 h-4" />
      <Icon name={icon} size={20} className="text-primary" />
      <span className="flex-1 text-sm font-semibold text-ink">{label}</span>
      <span className="text-xs text-ink-muted">{note}</span>
    </label>
  );

  return (
    <Sheet title="Withdraw" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <p className="text-sm text-ink-muted -mt-2 line-clamp-2">{campaign.title}</p>

        <div>
          <div className="flex items-baseline justify-between gap-3 mb-1.5">
            <label htmlFor="withdraw-amount" className="text-sm font-semibold text-ink">
              Amount (SLE)
            </label>
            <span className="text-xs text-ink-muted tabular-nums">{formatSLE(available)} ready</span>
          </div>
          <input
            id="withdraw-amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))}
            className={`${fieldClass} font-display text-xl font-bold tabular-nums`}
          />
          {available > user.limits.perTransactionMax && (
            <p className="mt-1.5 text-xs text-ink-muted">
              You can withdraw up to {formatSLE(user.limits.perTransactionMax)} at a time and {formatSLE(user.limits.dailyOutflowMax)} a day.
              {user.kycTier !== 'verified' && <> Get your ID approved in Bank &amp; ID to withdraw more.</>}
            </p>
          )}
        </div>

        <fieldset>
          <legend className="text-sm font-semibold text-ink mb-2">Send it to</legend>
          <div className="grid gap-2">
            {phonePayouts && choice('phone', 'smartphone', 'Orange Money or Afrimoney', '1% fee')}
            {choice('wallet', 'account_balance_wallet', 'My Anbarr Pay wallet', 'Free')}
          </div>
        </fieldset>

        {to === 'phone' && (
          <>
            <div>
              <label htmlFor="withdraw-phone" className="block text-sm font-semibold text-ink mb-1.5">
                Mobile money number
              </label>
              <input
                id="withdraw-phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                aria-describedby="withdraw-network"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  setPicked(null);
                }}
                placeholder="076 123 456"
                className={fieldClass}
              />
              <NetworkFromNumber id="withdraw-network" phone={phone} networks={PAYABLE} picked={picked} onPick={setPicked} />
            </div>
            {valid && (
              <dl className="p-3 rounded-xl bg-surface-muted text-sm space-y-1 tabular-nums">
                <div className="flex justify-between gap-3 text-ink-muted">
                  <dt>Fee (1%)</dt>
                  <dd>{formatSLE(parts.fee)}</dd>
                </div>
                <div className="flex justify-between gap-3 font-semibold text-ink">
                  <dt>The phone receives</dt>
                  <dd>{formatSLE(parts.received)}</dd>
                </div>
              </dl>
            )}
          </>
        )}

        {error && (
          <div className="p-3 rounded-xl bg-danger-soft text-danger text-sm" role="alert">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={busy || !valid}
          className="w-full min-h-[52px] rounded-full bg-primary text-on-primary text-base font-bold font-display disabled:opacity-60 cursor-pointer"
        >
          {busy ? 'One moment…' : `Withdraw ${valid ? formatSLE(numeric) : ''}`}
        </button>
      </form>
    </Sheet>
  );
};
