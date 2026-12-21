import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatSLE } from '../lib/api';
import { ShopApproval, WorkspaceSnapshot } from '../types';
import { AddMoneyFlow } from './modals/AddMoneyFlow';
import { SecurityChallengeContext, SecurityChallengeModal } from './SecurityChallengeModal';

interface ShopApprovalSheetProps {
  snapshot: WorkspaceSnapshot;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, message?: string) => void;
}

const CHECK_EVERY_MS = 8000;

/**
 * A shop asked this person to approve a payment ("send to my app" on the checkout page). It pops
 * up here, like a mobile-money prompt: they approve with their PIN or fingerprint, or decline.
 */
export const ShopApprovalSheet: React.FC<ShopApprovalSheetProps> = ({ snapshot, onSnapshotUpdate }) => {
  const [requests, setRequests] = useState<ShopApproval[]>([]);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [topUpOpen, setTopUpOpen] = useState(false);
  const [challengeOpen, setChallengeOpen] = useState(false);
  const [challengeContext, setChallengeContext] = useState<SecurityChallengeContext | null>(null);
  const checking = useRef(false);

  const check = useCallback(async () => {
    if (checking.current || document.visibilityState !== 'visible') return;
    checking.current = true;
    try {
      const res = await api.listShopApprovals();
      setRequests(res.requests);
    } catch {
      // Offline or signed out: try again on the next tick.
    } finally {
      checking.current = false;
    }
  }, []);

  useEffect(() => {
    void check();
    const timer = window.setInterval(() => void check(), CHECK_EVERY_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [check]);

  const current = requests.find((r) => !hidden.has(r.sessionId));
  if (!current) return null;

  const balance = snapshot.user.balance;
  const short = Math.max(current.amount - balance, 0);

  const hide = (id: string) => {
    setError(null);
    setHidden((prev) => new Set(prev).add(id));
  };

  const decline = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.declineShopApproval(current.sessionId);
      hide(current.sessionId);
      setRequests((prev) => prev.filter((r) => r.sessionId !== current.sessionId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not decline. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const approve = () => {
    setError(null);
    const request = current;
    setChallengeContext({
      mode: 'gateway-pay',
      identifier: snapshot.user.handle,
      displayName: snapshot.user.name,
      biometricsEnrolled: snapshot.user.biometricsEnabled,
      sessionId: request.sessionId,
      merchantName: request.merchantName,
      amount: request.amount,
      onAuthorized: async (scaToken) => {
        setBusy(true);
        try {
          const res = await api.payGatewaySession(request.sessionId, scaToken);
          setRequests((prev) => prev.filter((r) => r.sessionId !== request.sessionId));
          onSnapshotUpdate(
            res.snapshot,
            `Paid ${formatSLE(request.amount)} to ${request.merchantName}`,
          );
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Payment did not go through. Nothing was taken.');
        } finally {
          setBusy(false);
        }
      },
    });
    setChallengeOpen(true);
  };

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4" role="presentation">
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="payment-request-title"
          className="w-full sm:max-w-md bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl shadow-xl p-5 space-y-4"
        >
          <div className="flex items-start gap-3">
            <div className="w-11 h-11 rounded-2xl bg-primary-soft text-primary flex items-center justify-center shrink-0">
              <span className="material-symbols-outlined text-[24px]" aria-hidden="true">storefront</span>
            </div>
            <div className="min-w-0 flex-1">
              <h2 id="payment-request-title" className="font-display text-base font-bold text-ink">
                {current.merchantName} is asking you to pay
              </h2>
              <p className="text-xs text-ink-muted truncate">{current.title}</p>
            </div>
            <button
              type="button"
              aria-label="Not now"
              onClick={() => hide(current.sessionId)}
              className="w-9 h-9 rounded-full hover:bg-surface-muted text-ink-muted flex items-center justify-center cursor-pointer shrink-0"
            >
              <span className="material-symbols-outlined text-[20px]" aria-hidden="true">close</span>
            </button>
          </div>

          <div className="p-4 rounded-2xl bg-surface-muted border border-border text-center space-y-1">
            <div className="font-display text-3xl font-bold text-ink tabular-nums">{formatSLE(current.amount)}</div>
            {current.reference && (
              <div className="text-[11px] font-mono text-ink-subtle">Order ref: {current.reference}</div>
            )}
          </div>

          {current.escrow && (
            <div className="p-3 rounded-2xl bg-success-soft border border-success/20 flex items-start gap-2.5">
              <span className="material-symbols-outlined text-success text-[20px] shrink-0" aria-hidden="true">verified_user</span>
              <p className="text-xs text-ink leading-relaxed">
                <span className="font-semibold">Protected by DealGuard.</span> {current.merchantName} is paid only after
                you receive your order.
              </p>
            </div>
          )}

          <p className="text-xs text-ink-muted leading-relaxed">
            Only approve if you just tried to pay {current.merchantName}. If you didn’t, decline it.
          </p>

          {error && (
            <div role="alert" className="p-3 rounded-xl bg-danger-soft border border-danger/20 text-xs font-medium text-danger">
              {error}
            </div>
          )}

          {short > 0 ? (
            <div className="space-y-3">
              <div role="status" className="p-3.5 rounded-xl bg-warning-soft text-xs font-medium text-ink leading-relaxed">
                You have {formatSLE(balance)}. Add {formatSLE(short)} from Orange Money or Afrimoney, then approve.
              </div>
              <button
                type="button"
                onClick={() => setTopUpOpen(true)}
                className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[20px]" aria-hidden="true">add</span>
                Add {formatSLE(short)}
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={approve}
              className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
            >
              {busy ? 'Paying…' : `Approve ${formatSLE(current.amount)}`}
            </button>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() => void decline()}
            className="w-full h-11 rounded-2xl border border-border text-sm font-semibold text-ink hover:bg-surface-muted disabled:opacity-60 cursor-pointer"
          >
            Decline
          </button>
        </div>
      </div>

      {topUpOpen && (
        <AddMoneyFlow
          user={snapshot.user}
          availableBalance={balance}
          initialAmount={short}
          onClose={() => setTopUpOpen(false)}
          onUpdated={(next) => onSnapshotUpdate(next)}
        />
      )}

      <SecurityChallengeModal open={challengeOpen} context={challengeContext} onClose={() => setChallengeOpen(false)} />
    </>
  );
};
