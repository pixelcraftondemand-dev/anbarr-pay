import React, { useState } from 'react';
import { api, formatSLE } from '../../lib/api';
import { PaymentChannel, PaymentRequest, WorkspaceSnapshot } from '../../types';

export type WalletModalType = 'deposit' | 'withdraw' | 'payment-link' | null;

interface WalletActionModalProps {
  type: WalletModalType;
  availableBalance: number;
  onClose: () => void;
  onUpdated: (snapshot: WorkspaceSnapshot, message: string) => void;
  onPaymentLinkCreated?: (pr: PaymentRequest) => void;
}

export const WalletActionModal: React.FC<WalletActionModalProps> = ({
  type,
  availableBalance,
  onClose,
  onUpdated,
  onPaymentLinkCreated,
}) => {
  const [amount, setAmount] = useState('');
  const [channel, setChannel] = useState<PaymentChannel>('orange');
  const [noteOrDest, setNoteOrDest] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdLink, setCreatedLink] = useState<PaymentRequest | null>(null);

  if (!type) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const numeric = Number(amount.replace(/,/g, '').trim());
    if (!Number.isFinite(numeric) || numeric <= 0) {
      setError('Enter a valid amount greater than zero.');
      return;
    }

    setSubmitting(true);
    try {
      if (type === 'deposit') {
        const res = await api.deposit({
          amount: numeric,
          channel,
          note: noteOrDest.trim() || 'Wallet deposit',
        });
        onUpdated(res.snapshot, `Added ${formatSLE(numeric)} to your wallet`);
        onClose();
      } else if (type === 'withdraw') {
        if (numeric > availableBalance) {
          setError(`Amount exceeds available balance (${formatSLE(availableBalance)}).`);
          setSubmitting(false);
          return;
        }
        if (!noteOrDest.trim()) {
          setError('Enter a destination phone number or bank account.');
          setSubmitting(false);
          return;
        }
        const res = await api.withdraw({
          amount: numeric,
          channel,
          destination: noteOrDest.trim(),
        });
        onUpdated(res.snapshot, `Withdrew ${formatSLE(numeric)}`);
        onClose();
      } else if (type === 'payment-link') {
        if (noteOrDest.trim().length < 2) {
          setError('Enter an invoice or order description.');
          setSubmitting(false);
          return;
        }
        const res = await api.createPaymentRequest({
          title: noteOrDest.trim(),
          amount: numeric,
        });
        setCreatedLink(res.paymentRequest);
        onUpdated(res.snapshot, `Payment link ${res.paymentRequest.code} created`);
        onPaymentLinkCreated?.(res.paymentRequest);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const shareUrl = createdLink
    ? `${window.location.origin}/?pay=${encodeURIComponent(createdLink.code)}`
    : '';

  const copyLink = () => {
    if (shareUrl && navigator.clipboard) {
      navigator.clipboard.writeText(shareUrl);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl">
        <div className="flex items-center justify-between pb-4 border-b border-border mb-5">
          <h2 className="font-display text-lg font-bold text-ink">
            {type === 'deposit'
              ? 'Add Funds to Wallet'
              : type === 'withdraw'
                ? 'Withdraw Funds'
                : 'Create Payment Link'}
          </h2>
          <button
            type="button"
            aria-label="Close modal"
            onClick={onClose}
            className="w-9 h-9 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted hover:text-ink cursor-pointer"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        {createdLink ? (
          <div className="space-y-4">
            <div className="p-4 rounded-lg bg-primary-soft border border-primary/20">
              <div className="text-xs font-semibold text-primary">Payment Link Ready</div>
              <div className="font-display text-xl font-bold text-ink mt-1 tabular-nums">
                {formatSLE(createdLink.amount)}
              </div>
              <div className="text-xs text-ink-muted mt-0.5">{createdLink.title}</div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-ink mb-1.5">
                Shareable Checkout URL
              </label>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={shareUrl}
                  className="flex-1 h-10 px-3 rounded-lg border border-border bg-surface-muted font-mono text-xs text-ink"
                />
                <button
                  type="button"
                  onClick={copyLink}
                  className="h-10 px-3.5 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer whitespace-nowrap"
                >
                  Copy Link
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="w-full h-10 rounded-lg border border-border hover:bg-surface-muted text-sm font-semibold text-ink cursor-pointer"
            >
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div
                role="alert"
                className="p-3 rounded-lg bg-danger-soft border border-danger/20 text-danger text-xs font-medium"
              >
                {error}
              </div>
            )}

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label htmlFor="modal-amount" className="text-xs font-semibold text-ink">
                  Amount (SLE)
                </label>
                {type === 'withdraw' && (
                  <span className="text-xs text-ink-subtle font-mono tabular-nums">
                    Available: {formatSLE(availableBalance)}
                  </span>
                )}
              </div>
              <input
                id="modal-amount"
                type="number"
                step="0.01"
                min="0.01"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="w-full h-11 px-3 rounded-lg border border-border bg-surface-card font-mono text-base font-semibold text-ink tabular-nums focus:outline-none focus:border-primary"
              />
            </div>

            {type !== 'payment-link' && (
              <div>
                <span className="block text-xs font-semibold text-ink mb-1.5">
                  {type === 'deposit' ? 'Funding Source' : 'Payout Destination'}
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ['orange', 'Orange Money'],
                      ['africell', 'Africell Money'],
                      ['qmoney', 'QMoney'],
                      ['bank', 'Bank Transfer'],
                    ] as Array<[PaymentChannel, string]>
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setChannel(val)}
                      className={`h-9 px-3 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                        channel === val
                          ? 'border-primary bg-primary-soft text-primary font-semibold'
                          : 'border-border bg-surface-card text-ink-muted hover:text-ink'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label htmlFor="modal-note" className="block text-xs font-semibold text-ink mb-1.5">
                {type === 'deposit'
                  ? 'Reference Note (Optional)'
                  : type === 'withdraw'
                    ? 'Destination Phone or Account Number'
                    : 'Invoice or Item Description'}
              </label>
              <input
                id="modal-note"
                type="text"
                required={type !== 'deposit'}
                value={noteOrDest}
                onChange={(e) => setNoteOrDest(e.target.value)}
                placeholder={
                  type === 'deposit'
                    ? 'e.g. Opening float'
                    : type === 'withdraw'
                      ? 'e.g. +232 76 123 456 or Bank Account'
                      : 'e.g. Invoice #104 — Monthly Retainer'
                }
                className="w-full h-10 px-3 rounded-lg border border-border bg-surface-card text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
              />
            </div>

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 h-11 rounded-2xl border border-border hover:bg-surface-muted text-sm font-semibold text-ink cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="flex-1 h-11 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
              >
                {submitting
                  ? 'Processing...'
                  : type === 'deposit'
                    ? 'Add Funds'
                    : type === 'withdraw'
                      ? 'Withdraw'
                      : 'Create Link'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
