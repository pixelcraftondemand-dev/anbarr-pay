import React, { useState } from 'react';
import { AuthGate } from '../AuthGate';
import { SecurityChallengeContext, SecurityChallengeModal } from '../SecurityChallengeModal';
import { api, formatSLE } from '../../lib/api';
import { VirtualCard, WorkspaceSnapshot } from '../../types';

interface CardsScreenProps {
  snapshot: WorkspaceSnapshot | null;
  onAuthSuccess: (snapshot: WorkspaceSnapshot) => void;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, toast?: string) => void;
}

export const CardsScreen: React.FC<CardsScreenProps> = ({
  snapshot,
  onAuthSuccess,
  onSnapshotUpdate,
}) => {
  const [showCreate, setShowCreate] = useState(false);
  const [label, setLabel] = useState('');
  const [monthlyLimit, setMonthlyLimit] = useState('5000');
  const [initialBalance, setInitialBalance] = useState('0');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [revealedDetails, setRevealedDetails] = useState<
    Record<string, { fullNumber: string; cvv: string }>
  >({});
  const [scaContext, setScaContext] = useState<SecurityChallengeContext | null>(null);
  const [fundTarget, setFundTarget] = useState<{
    card: VirtualCard;
    mode: 'fund' | 'unload' | 'limit';
  } | null>(null);
  const [actionAmount, setActionAmount] = useState('');
  const [busyAction, setBusyAction] = useState(false);

  if (!snapshot) {
    return (
      <div className="mx-auto max-w-2xl px-4 sm:px-6 py-12">
        <AuthGate
          onSuccess={onAuthSuccess}
          title="Sign in to manage virtual cards"
          subtitle="Create budgeted virtual cards funded directly from your Anbarr Pay wallet."
        />
      </div>
    );
  }

  const handleCreateCard = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const limitNum = Number(monthlyLimit);
    const initNum = Number(initialBalance || 0);
    if (!Number.isFinite(limitNum) || limitNum <= 0) {
      setError('Enter a valid monthly limit.');
      return;
    }
    if (!Number.isFinite(initNum) || initNum < 0) {
      setError('Initial balance cannot be negative.');
      return;
    }
    if (initNum > snapshot.user.balance) {
      setError('Initial funding exceeds your available wallet balance.');
      return;
    }

    setCreating(true);
    try {
      const res = await api.createCard({
        label: label.trim(),
        monthlyLimit: limitNum,
        initialBalance: initNum,
      });
      setLabel('');
      setMonthlyLimit('5000');
      setInitialBalance('0');
      setShowCreate(false);
      onSnapshotUpdate(res.snapshot, `Issued virtual card "${res.card.label}"`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to issue card.');
    } finally {
      setCreating(false);
    }
  };

  const requestCardReveal = (card: VirtualCard, copyAfter = false) => {
    setError(null);
    setScaContext({
      mode: 'action-sca',
      identifier: snapshot.user.handle,
      displayName: snapshot.user.name,
      biometricsEnrolled: snapshot.user.biometricsEnabled,
      action: 'card_reveal',
      target: card.id.toLowerCase(),
      amount: 0,
      title: `Reveal ${card.label}`,
      subtitle: `Verify identity to access card ending ••${card.last4}`,
      onAuthorized: async (scaToken) => {
        const res = await api.revealCardDetails(card.id, scaToken);
        setRevealedDetails((prev) => ({
          ...prev,
          [card.id]: { fullNumber: res.fullNumber, cvv: res.cvv },
        }));
        if (copyAfter && navigator.clipboard) {
          navigator.clipboard.writeText(res.fullNumber);
          onSnapshotUpdate(snapshot, `Copied card number ending ${card.last4}`);
        }
      },
    });
  };

  const handleToggleFreeze = async (card: VirtualCard) => {
    try {
      const res = await api.updateCard(card.id, { frozen: !card.frozen });
      onSnapshotUpdate(
        res.snapshot,
        res.card.frozen ? `${card.label} frozen` : `${card.label} unfrozen`,
      );
    } catch (err) {
      onSnapshotUpdate(
        snapshot,
        err instanceof Error ? err.message : 'Could not update card.',
      );
    }
  };

  const handleCardAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fundTarget) return;
    setError(null);
    const num = Number(actionAmount);
    if (!Number.isFinite(num) || num <= 0) {
      setError('Enter a valid positive amount.');
      return;
    }

    setBusyAction(true);
    try {
      if (fundTarget.mode === 'fund') {
        const res = await api.fundCard(fundTarget.card.id, num);
        onSnapshotUpdate(res.snapshot, `Loaded ${formatSLE(num)} onto ${fundTarget.card.label}`);
      } else if (fundTarget.mode === 'unload') {
        const res = await api.unloadCard(fundTarget.card.id, num);
        onSnapshotUpdate(
          res.snapshot,
          `Returned ${formatSLE(num)} from ${fundTarget.card.label}`,
        );
      } else {
        const res = await api.updateCard(fundTarget.card.id, { monthlyLimit: num });
        onSnapshotUpdate(
          res.snapshot,
          `Updated monthly limit for ${fundTarget.card.label}`,
        );
      }
      setFundTarget(null);
      setActionAmount('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-border">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-ink tracking-tight">
            Virtual Cards
          </h1>
          <p className="text-sm text-ink-muted mt-1">
            Issue dedicated cards for suppliers, subscriptions, and team spend. Available wallet:{' '}
            <span className="font-mono font-semibold text-ink tabular-nums">
              {formatSLE(snapshot.user.balance)}
            </span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setError(null);
            setShowCreate(true);
          }}
          className="h-11 px-5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-auto"
        >
          Issue Virtual Card
        </button>
      </div>

      {snapshot.cards.length === 0 ? (
        <div className="bg-surface-card border border-border rounded-3xl p-10 sm:p-12 text-center space-y-3">
          <h2 className="font-display text-lg font-bold text-ink">No virtual cards issued yet</h2>
          <p className="text-sm text-ink-muted max-w-md mx-auto">
            Create a virtual card with a custom monthly spend limit and fund it directly from your wallet balance.
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="h-11 px-5 rounded-2xl bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer"
            >
              Issue Your First Card
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {snapshot.cards.map((card) => {
            const secret = revealedDetails[card.id];
            const revealed = Boolean(secret);
            return (
              <article
                key={card.id}
                className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-5"
              >
                {/* Visual Card Surface */}
                <div
                  className={`rounded-2xl p-6 text-white transition-opacity relative overflow-hidden ${
                    card.frozen
                      ? 'bg-slate-600 opacity-85'
                      : 'bg-gradient-to-br from-[#0E1538] via-[#1C2A6E] to-[#2B3FE0]'
                  }`}
                >
                  <div
                    aria-hidden="true"
                    className="absolute -right-10 -top-10 w-36 h-36 rounded-full bg-amber-400/15 pointer-events-none"
                  />
                  <div className="relative flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2">
                      <span className="w-6 h-4 rounded-sm bg-amber-400/90 inline-block" />
                      <span className="font-display font-bold tracking-tight text-sm">
                        {card.label}
                      </span>
                    </div>
                    <span className="font-mono text-amber-300 font-semibold">
                      {card.frozen ? 'FROZEN' : 'ACTIVE'}
                    </span>
                  </div>

                  <div className="mt-6 font-mono text-lg tracking-wider tabular-nums">
                    {secret ? secret.fullNumber : card.maskedNumber}
                  </div>

                  <div className="mt-6 flex items-end justify-between text-xs">
                    <div>
                      <div className="text-white/70">Balance</div>
                      <div className="font-mono text-lg font-bold tabular-nums mt-0.5">
                        {formatSLE(card.balance)}
                      </div>
                    </div>
                    <div className="flex items-center gap-4 font-mono">
                      <div>
                        <div className="text-white/70 text-[10px]">EXP</div>
                        <div>{card.expiry}</div>
                      </div>
                      <div>
                        <div className="text-white/70 text-[10px]">CVV</div>
                        <div>{secret ? secret.cvv : '•••'}</div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Metadata & Limit */}
                <div className="flex items-center justify-between text-xs text-ink-muted">
                  <span>
                    Monthly limit:{' '}
                    <strong className="font-mono text-ink tabular-nums">
                      {formatSLE(card.monthlyLimit)}
                    </strong>
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        if (revealed) {
                          setRevealedDetails((prev) => {
                            const next = { ...prev };
                            delete next[card.id];
                            return next;
                          });
                        } else {
                          requestCardReveal(card, false);
                        }
                      }}
                      className="font-semibold text-primary hover:underline cursor-pointer"
                    >
                      {revealed ? 'Hide details' : 'Reveal details'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (secret?.fullNumber) {
                          if (navigator.clipboard) navigator.clipboard.writeText(secret.fullNumber);
                          onSnapshotUpdate(snapshot, `Copied card number ending ${card.last4}`);
                        } else {
                          requestCardReveal(card, true);
                        }
                      }}
                      className="font-semibold text-ink hover:underline cursor-pointer"
                    >
                      Copy
                    </button>
                  </div>
                </div>

                {/* Controls */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-3 border-t border-border">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setActionAmount('');
                      setFundTarget({ card, mode: 'fund' });
                    }}
                    className="h-9 rounded-lg border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer"
                  >
                    Load Funds
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setActionAmount('');
                      setFundTarget({ card, mode: 'unload' });
                    }}
                    className="h-9 rounded-lg border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer"
                  >
                    Unload
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setActionAmount(String(card.monthlyLimit));
                      setFundTarget({ card, mode: 'limit' });
                    }}
                    className="h-9 rounded-lg border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer"
                  >
                    Set Limit
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleFreeze(card)}
                    className={`h-9 rounded-lg border text-xs font-semibold cursor-pointer ${
                      card.frozen
                        ? 'border-primary bg-primary-soft text-primary'
                        : 'border-border hover:bg-surface-muted text-ink'
                    }`}
                  >
                    {card.frozen ? 'Unfreeze' : 'Freeze'}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Modal: Create Virtual Card */}
      {showCreate && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl">
            <div className="flex items-center justify-between pb-4 border-b border-border mb-5">
              <h2 className="font-display text-lg font-bold text-ink">Issue Virtual Card</h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setShowCreate(false)}
                className="w-9 h-9 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>

            <form onSubmit={handleCreateCard} className="space-y-4">
              {error && (
                <div className="p-3 rounded-lg bg-danger-soft text-danger text-xs font-medium">
                  {error}
                </div>
              )}

              <div>
                <label htmlFor="crd-label" className="block text-xs font-semibold text-ink mb-1.5">
                  Card Label
                </label>
                <input
                  id="crd-label"
                  type="text"
                  required
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="e.g. Supplier Spend or Cloud Billing"
                  className="w-full h-10 px-3 rounded-lg border border-border bg-surface-card text-sm text-ink focus:outline-none focus:border-primary"
                />
              </div>

              <div>
                <label htmlFor="crd-limit" className="block text-xs font-semibold text-ink mb-1.5">
                  Monthly Spend Limit (SLE)
                </label>
                <input
                  id="crd-limit"
                  type="number"
                  step="0.01"
                  min="1"
                  required
                  value={monthlyLimit}
                  onChange={(e) => setMonthlyLimit(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-border bg-surface-card font-mono text-sm font-semibold text-ink tabular-nums focus:outline-none focus:border-primary"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="crd-init" className="text-xs font-semibold text-ink">
                    Initial Load from Wallet (Optional)
                  </label>
                  <span className="text-xs text-ink-subtle font-mono tabular-nums">
                    Max: {formatSLE(snapshot.user.balance)}
                  </span>
                </div>
                <input
                  id="crd-init"
                  type="number"
                  step="0.01"
                  min="0"
                  value={initialBalance}
                  onChange={(e) => setInitialBalance(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-border bg-surface-card font-mono text-sm font-semibold text-ink tabular-nums focus:outline-none focus:border-primary"
                />
              </div>

              <div className="flex items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="flex-1 h-10 rounded-lg border border-border hover:bg-surface-muted text-sm font-semibold text-ink cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="flex-1 h-10 rounded-lg bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
                >
                  {creating ? 'Issuing...' : 'Issue Card'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Fund / Unload / Limit */}
      {fundTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl">
            <div className="flex items-center justify-between pb-4 border-b border-border mb-4">
              <h2 className="font-display text-base font-bold text-ink">
                {fundTarget.mode === 'fund'
                  ? `Load ${fundTarget.card.label}`
                  : fundTarget.mode === 'unload'
                    ? `Unload ${fundTarget.card.label}`
                    : `Monthly Limit — ${fundTarget.card.label}`}
              </h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setFundTarget(null)}
                className="w-9 h-9 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>

            <form onSubmit={handleCardAction} className="space-y-4">
              {error && (
                <div className="p-3 rounded-lg bg-danger-soft text-danger text-xs font-medium">
                  {error}
                </div>
              )}

              <div>
                <label htmlFor="crd-act-amt" className="block text-xs font-semibold text-ink mb-1.5">
                  Amount (SLE)
                </label>
                <input
                  id="crd-act-amt"
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={actionAmount}
                  onChange={(e) => setActionAmount(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-border bg-surface-card font-mono text-base font-semibold text-ink tabular-nums focus:outline-none focus:border-primary"
                />
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setFundTarget(null)}
                  className="flex-1 h-10 rounded-lg border border-border hover:bg-surface-muted text-sm font-semibold text-ink cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction}
                  className="flex-1 h-10 rounded-lg bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
                >
                  {busyAction ? 'Saving...' : 'Confirm'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <SecurityChallengeModal
        open={Boolean(scaContext)}
        context={scaContext}
        onClose={() => setScaContext(null)}
      />
    </div>
  );
};
