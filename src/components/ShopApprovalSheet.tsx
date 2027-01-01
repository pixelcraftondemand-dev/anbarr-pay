import React, { lazy, Suspense, useState } from 'react';
import { api, ApiError, formatSLE } from '../lib/api';
import { freeToUse } from '../lib/bankCards';
import type { ShopApproval, WorkspaceSnapshot } from '../types';
import { SecurityChallengeModal, type SecurityChallengeContext } from './SecurityChallengeModal';
import { MainButton, Notice, QuietButton, Sheet } from './ui';

const AddMoneyFlow = lazy(() => import('./modals/AddMoneyFlow').then((m) => ({ default: m.AddMoneyFlow })));

/** One order can be sent to the app again after a "no", so the time belongs to it. */
export const shopRequestId = (shop: ShopApproval) => `${shop.sessionId} ${shop.requestedAt ?? ''}`;

interface ShopApprovalSheetProps {
  /** A shop waiting for an answer, kept fresh by useLiveWallet. */
  shop: ShopApproval;
  snapshot: WorkspaceSnapshot;
  /** Answered, or closed to answer later: then it waits on the home screen. */
  onClose: (answered: boolean) => void;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, message?: string) => void;
}

/**
 * Somebody typed this person's number in a shop's checkout. It pops up here, like the message
 * mobile money sends: agree with the PIN or fingerprint, or say no.
 */
export const ShopApprovalSheet: React.FC<ShopApprovalSheetProps> = ({ shop, snapshot, onClose, onSnapshotUpdate }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<number | null>(null);
  const [challenge, setChallenge] = useState<SecurityChallengeContext | null>(null);

  const { user } = snapshot;
  const free = freeToUse(snapshot);
  const short = Math.max(0, Math.round((shop.amount - free) * 100) / 100);

  const sayNo = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.declineShopApproval(shop.sessionId);
      onClose(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
      setBusy(false);
    }
  };

  const pay = () => {
    setError(null);
    setChallenge({
      mode: 'gateway-pay',
      identifier: user.handle,
      displayName: user.name,
      biometricsEnrolled: user.biometricsEnabled,
      sessionId: shop.sessionId,
      merchantName: shop.merchantName,
      amount: shop.amount,
      onAuthorized: async (scaToken) => {
        try {
          const paid = await api.payGatewaySession(shop.sessionId, scaToken);
          onClose(true);
          onSnapshotUpdate(paid.snapshot, `${formatSLE(shop.amount)} paid to ${shop.merchantName}`);
        } catch (err) {
          setError(
            err instanceof ApiError && err.explained
              ? err.message
              : 'We lost the connection. If the payment went through, this closes by itself in a moment.',
          );
        }
      },
    });
  };

  return (
    <>
      <Sheet title={`Pay ${shop.merchantName}?`} onClose={() => onClose(false)}>
        <div className="text-center">
          <p className="font-display text-[2.5rem] leading-tight font-bold text-ink tabular-nums">{formatSLE(shop.amount)}</p>
          <p className="mt-1 text-base text-ink-muted">{shop.title}</p>
        </div>
        <div className="mt-6 space-y-3">
          {error && <Notice tone="bad">{error}</Notice>}
          {short > 0 && (
            <p className="text-center text-base text-ink">
              {free < user.balance ? 'You can use' : 'You have'} {formatSLE(free)}
              {free < user.balance ? ' now' : ''}.
            </p>
          )}
          <MainButton disabled={busy} onClick={() => (short > 0 ? setAdding(short) : pay())}>
            {short > 0 ? `Add ${formatSLE(short)} first` : 'Pay now'}
          </MainButton>
          <QuietButton busy={busy && 'One moment…'} onClick={() => void sayNo()}>
            No, do not pay
          </QuietButton>
          <p className="text-center text-[15px] text-ink-muted">You did not buy anything there? Press No.</p>
        </div>
      </Sheet>

      {adding !== null && (
        <Suspense fallback={null}>
          <AddMoneyFlow
            snapshot={snapshot}
            amount={adding}
            onClose={() => setAdding(null)}
            onUpdated={onSnapshotUpdate}
            onAdded={() => {
              setAdding(null);
              pay();
            }}
          />
        </Suspense>
      )}
      <SecurityChallengeModal open={challenge !== null} context={challenge} onClose={() => setChallenge(null)} />
    </>
  );
};
