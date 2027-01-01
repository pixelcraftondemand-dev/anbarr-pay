import React, { useEffect, useRef, useState } from 'react';
import { api, formatSLE, NoConnectionError, type MobileMoneyMovement } from '../../lib/api';
import { phonePayout } from '../../lib/fundraiserPayout';
import { isCompleteNumber, networkFromStart, NETWORK_NAMES, type MobileNetwork } from '../../lib/networks';
import type { FundraiserCampaign, WorkspaceSnapshot } from '../../types';
import { NetworkFromNumber } from '../NetworkFromNumber';
import { SecurityChallengeModal, type SecurityChallengeContext } from '../SecurityChallengeModal';
import { amountFrom, AmountInput, Choices, Field, inputLook, MainButton, Notice, Sheet, Waiting } from '../ui';

const PAYABLE: MobileNetwork[] = ['orange', 'africell'];

interface Taken {
  amount: number;
  /** Set when it was sent on to a phone. */
  movement?: MobileMoneyMovement;
  /** It reached the wallet, and could not go on to the phone. */
  phoneError?: string;
}

interface WithdrawSheetProps {
  campaign: FundraiserCampaign;
  snapshot: WorkspaceSnapshot;
  /** Orange Money and Afrimoney can be paid right now. */
  phones: boolean;
  onClose: () => void;
  onTaken: (campaign: FundraiserCampaign, snapshot: WorkspaceSnapshot) => void;
  /** The answer got lost: ask what the fundraiser holds now. */
  onUnsure: () => void;
}

/** The organiser takes out what the fundraiser holds: to a phone, or to their own wallet. */
export const WithdrawSheet: React.FC<WithdrawSheetProps> = ({ campaign, snapshot, phones, onClose, onTaken, onUnsure }) => {
  const { user } = snapshot;
  const available = campaign.availableBalance ?? 0;
  const most = Math.min(available, user.limits.perTransactionMax);
  const [text, setText] = useState(() => most.toFixed(2));
  const [to, setTo] = useState<'phone' | 'wallet'>(phones ? 'phone' : 'wallet');
  const [phone, setPhone] = useState(() => (PAYABLE.includes(networkFromStart(user.phone) as MobileNetwork) ? user.phone : ''));
  const [picked, setPicked] = useState<MobileNetwork | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [taken, setTaken] = useState<Taken | null>(null);
  const [challenge, setChallenge] = useState<SecurityChallengeContext | null>(null);
  const key = useRef(crypto.randomUUID());

  const amount = amountFrom(text);
  const network = networkFromStart(phone) ?? picked;
  const parts = phonePayout(amount ?? 0);
  const missing = !amount
    ? 'Type how much.'
    : amount > most
      ? 'Type a smaller amount.'
      : to === 'phone' &&
        (!isCompleteNumber(phone)
          ? 'Type the whole phone number.'
          : !network
            ? 'Choose the network.'
            : !PAYABLE.includes(network) && 'Use an Orange Money or Afrimoney number.');

  // Follows the money until the network says it is there. It carries on if this is closed.
  const waitingFor = taken?.movement?.status === 'processing' ? taken.movement.id : null;
  useEffect(() => {
    if (!waitingFor) return;
    const timer = window.setInterval(async () => {
      try {
        const { movement } = await api.getMovement(waitingFor);
        if (movement.status !== 'processing') setTaken((before) => before && { ...before, movement });
      } catch {
        // Mobile data drops often: ask again in a moment.
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [waitingFor]);

  const takeOut = async (sum: number, scaToken: string) => {
    setBusy(true);
    try {
      const res = await api.withdrawFromFundraiser(campaign.id, {
        amount: sum,
        scaToken,
        idempotencyKey: key.current,
        ...(to === 'phone' ? { phone: phone.trim(), channel: network! } : {}),
      });
      key.current = crypto.randomUUID();
      setTaken({ amount: sum, movement: res.movement, phoneError: res.phoneError });
      onTaken(res.campaign, res.snapshot);
    } catch (err) {
      key.current = crypto.randomUUID();
      if (err instanceof NoConnectionError) {
        setError('We lost the connection. Look at what is left here before you try again.');
        onUnsure();
      } else {
        setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  const ask = () => {
    if (!amount) return;
    setError(null);
    setChallenge({
      mode: 'action-sca',
      identifier: user.handle,
      displayName: user.name,
      biometricsEnrolled: user.biometricsEnabled,
      action: 'withdraw',
      target: `fundraiser:${campaign.id.toLowerCase()}${to === 'phone' ? `:${phone.replace(/\D/g, '')}` : ''}`,
      amount,
      title: to === 'phone' ? `Send to ${NETWORK_NAMES[network!]}` : 'Move to my wallet',
      subtitle: to === 'phone' ? `${phone.trim()}\n${formatSLE(parts.received)} arrives. Fee ${formatSLE(parts.fee)}.` : 'No fee',
      onAuthorized: (scaToken) => takeOut(amount, scaToken),
    });
  };

  if (taken) {
    const { movement } = taken;
    const notSent = taken.phoneError ?? (movement?.status === 'failed' ? movement.failureReason || 'The network did not take it.' : null);
    const onItsWay = !notSent && movement && movement.status !== 'completed';
    const where = movement && `${NETWORK_NAMES[movement.network as MobileNetwork]}, ${movement.phone}`;
    return (
      <Sheet title={notSent ? 'It is in your wallet' : onItsWay ? 'On its way' : 'Done'} onClose={onClose}>
        <div className="space-y-5">
          <p role="status" className="text-base text-ink">
            {notSent
              ? `${formatSLE(taken.amount)} left your fundraiser and is in your wallet. It did not reach the phone. ${notSent}`
              : !movement
                ? `${formatSLE(taken.amount)} is in your wallet.`
                : onItsWay
                  ? `${formatSLE(movement.amount)} is going to ${where}. You can close this. If it does not arrive, it goes back to your wallet.`
                  : `${formatSLE(movement.amount)} is in ${where}.`}
          </p>
          {onItsWay && <Waiting>Waiting for the network</Waiting>}
          {notSent && <p className="text-base text-ink-muted">To try again, press Cash out on your home page.</p>}
          <MainButton onClick={onClose}>Done</MainButton>
        </div>
      </Sheet>
    );
  }

  return (
    <>
      <Sheet title="Take the money out" onClose={onClose}>
        <form
          className="space-y-6"
          onSubmit={(e) => {
            e.preventDefault();
            ask();
          }}
        >
          <Field
            id="take-amount"
            label="How much?"
            error={amount && amount > most ? `The most you can take at one time is ${formatSLE(most)}.` : null}
            hint={`${formatSLE(available)} is here.`}
          >
            <AmountInput id="take-amount" value={text} onChange={setText} />
          </Field>
          {phones && (
            <Choices
              label="Where to?"
              value={to}
              onChange={(value) => setTo(value as 'phone' | 'wallet')}
              options={[
                { value: 'phone', title: 'Orange Money or Afrimoney', detail: 'Costs 1%' },
                { value: 'wallet', title: 'My Anbarr Pay wallet', detail: 'Free' },
              ]}
            />
          )}
          {to === 'phone' && (
            <Field id="take-phone" label="Which number?">
              <input
                id="take-phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  setPicked(null);
                }}
                placeholder="076 123456"
                className={`${inputLook} tabular-nums`}
              />
              <NetworkFromNumber phone={phone} networks={PAYABLE} picked={picked} onPick={setPicked} />
            </Field>
          )}
          {to === 'phone' && amount && amount <= most && (
            <p className="text-base text-ink">
              <strong className="tabular-nums">{formatSLE(parts.received)}</strong> arrives on the phone. The fee is {formatSLE(parts.fee)}.
            </p>
          )}
          {most < available && user.kycTier !== 'verified' && <Notice>Show your ID in My account to take more at one time.</Notice>}
          {error && <Notice tone="bad">{error}</Notice>}
          <MainButton type="submit" missing={missing} busy={busy && 'One moment…'}>
            Continue
          </MainButton>
        </form>
      </Sheet>
      <SecurityChallengeModal open={challenge !== null} context={challenge} onClose={() => setChallenge(null)} />
    </>
  );
};
