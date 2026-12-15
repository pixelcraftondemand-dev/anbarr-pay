import React, { useEffect, useRef, useState } from 'react';
import {
  api,
  computeTransferFee,
  formatSLE,
  networkForPhone,
  ussdCodeIn,
  type MobileMoneyMovement,
} from '../../lib/api';
import { FEATURES } from '../../lib/features';
import { SecurityChallengeContext, SecurityChallengeModal } from '../SecurityChallengeModal';
import { LinkBankModal } from './LinkBankModal';
import {
  LinkedBankAccount,
  PaymentChannel,
  PaymentRequest,
  UserProfile,
  WorkspaceSnapshot,
} from '../../types';

export type WalletModalType = 'deposit' | 'withdraw' | 'payment-link' | null;

interface WalletActionModalProps {
  type: WalletModalType;
  availableBalance: number;
  user?: UserProfile;
  linkedBankAccounts?: LinkedBankAccount[];
  initialChannel?: PaymentChannel;
  onClose: () => void;
  onUpdated: (snapshot: WorkspaceSnapshot, message: string) => void;
  onPaymentLinkCreated?: (pr: PaymentRequest) => void;
}

export const WalletActionModal: React.FC<WalletActionModalProps> = ({
  type,
  availableBalance,
  user,
  linkedBankAccounts = [],
  initialChannel,
  onClose,
  onUpdated,
  onPaymentLinkCreated,
}) => {
  const [amount, setAmount] = useState('');
  const [channel, setChannel] = useState<PaymentChannel>(initialChannel || 'orange');
  const [noteOrDest, setNoteOrDest] = useState('');
  const [selectedBankId, setSelectedBankId] = useState<string>('');
  const [useManualBank, setUseManualBank] = useState(false);
  const [showLinkBank, setShowLinkBank] = useState(false);
  const [pendingVerifyBank, setPendingVerifyBank] = useState<LinkedBankAccount | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdLink, setCreatedLink] = useState<PaymentRequest | null>(null);
  const [scaContext, setScaContext] = useState<SecurityChallengeContext | null>(null);
  // Mobile-money top-up: the number that pays, and the payment waiting for the customer to dial.
  const [payPhone, setPayPhone] = useState(() => (networkForPhone(user?.phone ?? '') ? user!.phone : ''));
  const [pendingDeposit, setPendingDeposit] = useState<MobileMoneyMovement | null>(null);
  const depositKey = useRef<string | null>(null);

  // Ask the server about the waiting top-up until it lands or fails (codes last 30 minutes).
  useEffect(() => {
    if (!pendingDeposit || pendingDeposit.status === 'completed' || pendingDeposit.status === 'failed') return;
    let stopped = false;
    const startedAt = Date.now();
    const timer = window.setInterval(async () => {
      if (stopped) return;
      if (Date.now() - startedAt > 35 * 60_000) {
        window.clearInterval(timer);
        return;
      }
      try {
        const { movement } = await api.getMovement(pendingDeposit.id);
        if (stopped) return;
        if (movement.status === 'completed') {
          stopped = true;
          window.clearInterval(timer);
          const snapshot = await api.me();
          onUpdated(snapshot, `Added ${formatSLE(movement.amount)} to your wallet`);
          onClose();
        } else if (movement.status !== pendingDeposit.status) {
          setPendingDeposit(movement);
        }
      } catch {
        // A dropped connection is common on mobile data: keep asking.
      }
    }, 4000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [pendingDeposit, onUpdated, onClose]);

  useEffect(() => {
    if (!type) return;
    if (initialChannel) {
      setChannel(initialChannel);
    }
    const primaryVerified =
      linkedBankAccounts.find((b) => b.isPrimary && b.status === 'verified') ||
      linkedBankAccounts.find((b) => b.status === 'verified');
    if (primaryVerified) {
      setSelectedBankId(primaryVerified.id);
      setUseManualBank(false);
    } else if (linkedBankAccounts.length === 0) {
      setSelectedBankId('');
    }
  }, [type, initialChannel, linkedBankAccounts]);

  if (!type) return null;

  const parsedWithdrawAmount = Number(amount.replace(/,/g, '').trim());
  const validWithdrawAmount = Number.isFinite(parsedWithdrawAmount) && parsedWithdrawAmount > 0;
  const withdrawFee =
    type === 'withdraw' && validWithdrawAmount
      ? computeTransferFee(channel, parsedWithdrawAmount)
      : 0;

  const selectedBank = linkedBankAccounts.find((b) => b.id === selectedBankId) || null;
  const usingLinkedBank =
    type !== 'payment-link' &&
    channel === 'bank' &&
    !useManualBank &&
    Boolean(selectedBank);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const numeric = Number(amount.replace(/,/g, '').trim());
    if (!Number.isFinite(numeric) || numeric <= 0) {
      setError('Enter a valid amount greater than zero.');
      return;
    }

    if (type === 'withdraw') {
      const totalRequired = Math.round((numeric + withdrawFee) * 100) / 100;
      if (totalRequired > availableBalance) {
        setError(
          withdrawFee > 0
            ? `Total with fee (${formatSLE(totalRequired)}) exceeds available balance (${formatSLE(availableBalance)}).`
            : `Amount exceeds available balance (${formatSLE(availableBalance)}).`,
        );
        return;
      }

      if (channel === 'bank' && !useManualBank && selectedBank && selectedBank.status !== 'verified') {
        setError('Verify your linked bank account before withdrawing to it.');
        return;
      }

      const dest = usingLinkedBank && selectedBank
        ? `${selectedBank.bankName} (${selectedBank.maskedAccountNumber})`
        : noteOrDest.trim();

      if (!dest) {
        setError(
          channel === 'bank'
            ? 'Select a linked bank account or enter an account number.'
            : 'Enter a destination phone number.',
        );
        return;
      }

      let activeUser = user;
      if (!activeUser) {
        setSubmitting(true);
        try {
          activeUser = (await api.me()).user;
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Unable to load account security profile.');
          setSubmitting(false);
          return;
        }
        setSubmitting(false);
      }

      const bankIdForWithdraw = usingLinkedBank && selectedBank ? selectedBank.id : undefined;

      setScaContext({
        mode: 'action-sca',
        identifier: activeUser.handle,
        displayName: activeUser.name,
        biometricsEnrolled: activeUser.biometricsEnabled,
        action: 'withdraw',
        target: dest.toLowerCase(),
        amount: numeric,
        title: `Withdraw ${formatSLE(numeric)}`,
        subtitle: `Confirm payout to ${dest}`,
        onAuthorized: async (scaToken) => {
          setSubmitting(true);
          try {
            const res = await api.withdraw({
              amount: numeric,
              channel,
              destination: dest,
              linkedBankAccountId: bankIdForWithdraw,
              scaToken,
            });
            if (res.movement?.status === 'failed') {
              setError(res.movement.failureReason || 'The cash-out did not go through. Your money is back in your wallet.');
              onUpdated(res.snapshot, 'Cash-out did not go through');
              return;
            }
            onUpdated(
              res.snapshot,
              res.movement
                ? `${formatSLE(numeric)} is on its way to ${dest}`
                : `Withdrew ${formatSLE(numeric)} to ${dest}`,
            );
            onClose();
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Withdrawal failed.');
          } finally {
            setSubmitting(false);
          }
        },
      });
      return;
    }

    setSubmitting(true);
    try {
      if (type === 'deposit') {
        if (channel === 'bank' && !useManualBank && selectedBank && selectedBank.status !== 'verified') {
          setError('Verify your linked bank account before funding from it.');
          setSubmitting(false);
          return;
        }
        const isMobileMoney = channel === 'orange' || channel === 'africell';
        if (isMobileMoney && !networkForPhone(payPhone)) {
          setError('Enter the Orange Money or Afrimoney number that will pay, e.g. 076 123456.');
          setSubmitting(false);
          return;
        }
        // One key per attempt, so a double tap or a retry on a bad connection never charges twice.
        depositKey.current ??= `dep-${crypto.randomUUID()}`;
        const res = await api.deposit({
          amount: numeric,
          channel,
          phone: isMobileMoney ? payPhone.trim() : undefined,
          idempotencyKey: depositKey.current,
          linkedBankAccountId: usingLinkedBank && selectedBank ? selectedBank.id : undefined,
          note:
            noteOrDest.trim() ||
            (usingLinkedBank && selectedBank
              ? `Funded from ${selectedBank.bankName}`
              : 'Wallet deposit'),
        });
        if (res.movement) {
          depositKey.current = null;
          if (res.movement.status === 'failed') {
            setError(res.movement.failureReason || 'The payment could not be started. Try again.');
          } else {
            setPendingDeposit(res.movement);
          }
          return;
        }
        if (res.snapshot) onUpdated(res.snapshot, `Added ${formatSLE(numeric)} to your wallet`);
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
      <div className="w-full max-w-md max-h-[92vh] overflow-y-auto bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl">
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
            className="w-11 h-11 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted hover:text-ink cursor-pointer"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        {pendingDeposit ? (
          <DepositWaiting
            movement={pendingDeposit}
            onRetry={() => {
              setPendingDeposit(null);
              setError(null);
            }}
            onClose={onClose}
          />
        ) : createdLink ? (
          <div className="space-y-4">
            <div className="p-4 rounded-2xl bg-primary-soft border border-primary/20">
              <div className="text-xs font-semibold text-primary">Payment Link Ready</div>
              <div className="font-display text-xl font-bold text-ink mt-1 tabular-nums">
                {formatSLE(createdLink.amount)}
              </div>
              <div className="text-xs text-ink-muted mt-0.5">{createdLink.title}</div>
            </div>

            <div>
              <label className="block text-sm font-semibold text-ink mb-1.5">
                Shareable Checkout URL
              </label>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={shareUrl}
                  className="flex-1 h-12 px-3 rounded-xl border border-border bg-surface-muted font-mono text-sm text-ink"
                />
                <button
                  type="button"
                  onClick={copyLink}
                  className="h-12 px-4 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold cursor-pointer whitespace-nowrap"
                >
                  Copy Link
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="w-full h-12 rounded-full border border-border hover:bg-surface-muted text-base font-semibold text-ink cursor-pointer"
            >
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div
                role="alert"
                className="p-3 rounded-xl bg-danger-soft border border-danger/20 text-danger text-sm font-medium"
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
                onChange={(e) => {
                  setAmount(e.target.value);
                  depositKey.current = null;
                }}
                placeholder="0.00"
                className="w-full h-14 px-4 rounded-xl border border-border-strong bg-surface-card font-mono text-xl font-semibold text-ink tabular-nums focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/25"
              />
            </div>

            {type !== 'payment-link' && (
              <div>
                <span className="block text-sm font-semibold text-ink mb-1.5">
                  {type === 'deposit' ? 'Funding Source' : 'Payout Destination'}
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ['orange', 'Orange Money'],
                      ['africell', 'Afrimoney'],
                      ...(FEATURES.linkedBanks ? [['bank', 'Bank Transfer']] : []),
                    ] as Array<[PaymentChannel, string]>
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      aria-pressed={channel === val}
                      onClick={() => setChannel(val)}
                      className={`h-12 px-3 rounded-xl border text-sm font-semibold transition-colors cursor-pointer ${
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

            {FEATURES.linkedBanks && type !== 'payment-link' && channel === 'bank' && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-ink">
                    Linked Bank Accounts
                  </span>
                  {user && (
                    <button
                      type="button"
                      onClick={() => {
                        setPendingVerifyBank(null);
                        setShowLinkBank(true);
                      }}
                      className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                    >
                      + Link bank account
                    </button>
                  )}
                </div>

                {linkedBankAccounts.length > 0 ? (
                  <div className="space-y-2">
                    {linkedBankAccounts.map((bank) => {
                      const selected = !useManualBank && selectedBankId === bank.id;
                      const verified = bank.status === 'verified';
                      return (
                        <div
                          key={bank.id}
                          className={`rounded-xl border p-3 transition-colors ${
                            selected
                              ? 'border-primary bg-primary-soft/50'
                              : 'border-border bg-surface'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setUseManualBank(false);
                                setSelectedBankId(bank.id);
                              }}
                              className="flex-1 text-left cursor-pointer min-w-0"
                            >
                              <div className="text-xs font-bold text-ink truncate">
                                {bank.bankName}
                              </div>
                              <div className="text-[11px] font-mono text-ink-muted tabular-nums mt-0.5">
                                {bank.maskedAccountNumber} · {bank.accountType}
                                {bank.isPrimary ? ' · Primary' : ''}
                              </div>
                            </button>
                            {verified ? (
                              <span className="text-[11px] font-semibold text-success shrink-0">
                                Verified
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setPendingVerifyBank(bank);
                                  setShowLinkBank(true);
                                }}
                                className="h-10 px-3 rounded-full bg-warning-soft text-warning text-xs font-semibold cursor-pointer shrink-0"
                              >
                                Verify
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}

                    {type === 'withdraw' && (
                      <button
                        type="button"
                        onClick={() => setUseManualBank((m) => !m)}
                        className="text-xs font-semibold text-ink-muted hover:text-ink cursor-pointer"
                      >
                        {useManualBank
                          ? 'Use a linked bank account instead'
                          : 'Or enter another bank account manually'}
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="rounded-xl border border-dashed border-border p-3.5 flex items-center justify-between gap-3">
                    <span className="text-xs text-ink-muted">
                      No linked bank account yet.
                    </span>
                    {user && (
                      <button
                        type="button"
                        onClick={() => {
                          setPendingVerifyBank(null);
                          setShowLinkBank(true);
                        }}
                        className="h-11 px-4 rounded-full bg-primary text-on-primary text-sm font-semibold cursor-pointer shrink-0"
                      >
                        Link Bank
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {type === 'deposit' && (channel === 'orange' || channel === 'africell') && (
              <div>
                <label htmlFor="modal-pay-phone" className="block text-sm font-semibold text-ink mb-1.5">
                  Number that pays
                </label>
                <input
                  id="modal-pay-phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  required
                  value={payPhone}
                  onChange={(e) => {
                    const next = e.target.value;
                    setPayPhone(next);
                    depositKey.current = null;
                    const network = networkForPhone(next);
                    if (network) setChannel(network);
                  }}
                  placeholder="e.g. 076 123456"
                  className="w-full h-12 px-4 rounded-xl border border-border-strong bg-surface-card text-base text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/25"
                />
                <p className="mt-1.5 text-xs text-ink-muted">
                  You'll get a code to dial on this phone to approve the payment.
                </p>
              </div>
            )}

            {(type === 'withdraw' ? !usingLinkedBank : type === 'payment-link' || channel === 'bank') && (
              <div>
                <label htmlFor="modal-note" className="block text-sm font-semibold text-ink mb-1.5">
                  {type === 'deposit'
                    ? 'Reference Note (Optional)'
                    : type === 'withdraw'
                      ? channel === 'bank'
                        ? 'Bank Name & Account Number'
                        : 'Destination Phone Number'
                      : 'Invoice or Item Description'}
                </label>
                <input
                  id="modal-note"
                  type="text"
                  required={type !== 'deposit' && !usingLinkedBank}
                  value={noteOrDest}
                  onChange={(e) => setNoteOrDest(e.target.value)}
                  placeholder={
                    type === 'deposit'
                      ? 'e.g. Opening float'
                      : type === 'withdraw'
                        ? channel === 'bank'
                          ? 'e.g. Rokel Bank 0014829104'
                          : 'e.g. +232 76 123 456'
                        : 'e.g. Invoice #104 — Monthly Retainer'
                  }
                  className="w-full h-12 px-4 rounded-xl border border-border-strong bg-surface-card text-base text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/25"
                />
              </div>
            )}

            {type === 'withdraw' && (
              <div className="p-3 rounded-xl bg-surface-muted text-xs flex items-center justify-between gap-2">
                <span className="text-ink-muted">
                  {channel === 'bank'
                    ? 'Bank transfer fee'
                    : 'Mobile money fee (1%)'}
                </span>
                <span className="font-mono font-semibold tabular-nums text-ink">
                  {withdrawFee === 0 ? 'SLE 0.00' : formatSLE(withdrawFee)}
                </span>
              </div>
            )}

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 h-12 rounded-full border border-border hover:bg-surface-muted text-base font-semibold text-ink cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="flex-1 h-12 rounded-full bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-base font-semibold font-display cursor-pointer"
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

      <SecurityChallengeModal
        open={Boolean(scaContext)}
        context={scaContext}
        onClose={() => setScaContext(null)}
      />

      {user && (
        <LinkBankModal
          open={showLinkBank}
          user={user}
          pendingAccount={pendingVerifyBank}
          onClose={() => {
            setShowLinkBank(false);
            setPendingVerifyBank(null);
          }}
          onLinked={(nextSnap, msg, linkedAcct) => {
            onUpdated(nextSnap, msg);
            setSelectedBankId(linkedAcct.id);
            setUseManualBank(false);
          }}
        />
      )}
    </div>
  );
};

/** After "Add funds": the code to dial, then the outcome. The parent polls and closes on success. */
const DepositWaiting: React.FC<{
  movement: MobileMoneyMovement;
  onRetry: () => void;
  onClose: () => void;
}> = ({ movement, onRetry, onClose }) => {
  const network = movement.network === 'orange' ? 'Orange Money' : 'Afrimoney';
  const code = ussdCodeIn(movement.payerInstruction);

  if (movement.status === 'failed') {
    return (
      <div className="space-y-4" role="alert">
        <div className="p-4 rounded-xl bg-danger-soft border border-danger/20">
          <div className="text-sm font-semibold text-danger">The payment did not go through</div>
          <p className="text-xs text-ink-muted mt-1">
            {movement.failureReason || 'No money left your phone. You can try again.'}
          </p>
        </div>
        <div className="flex gap-3">
          <button type="button" onClick={onClose} className="flex-1 h-12 rounded-full border border-border hover:bg-surface-muted text-base font-semibold text-ink cursor-pointer">
            Close
          </button>
          <button type="button" onClick={onRetry} className="flex-1 h-12 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-base font-semibold font-display cursor-pointer">
            Try again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="text-center">
        <div className="text-xs text-ink-muted">Add to your wallet</div>
        <div className="font-display text-2xl font-bold text-ink tabular-nums mt-0.5">{formatSLE(movement.amount)}</div>
        <div className="text-xs text-ink-muted mt-0.5">from {network} {movement.phone}</div>
      </div>

      {code ? (
        <div className="p-4 rounded-xl bg-primary-soft border border-primary/20 text-center">
          <div className="text-xs font-semibold text-ink">On that phone, dial</div>
          <div className="font-mono text-2xl font-bold text-primary tracking-wide mt-1 select-all">{code}</div>
          <p className="text-xs text-ink-muted mt-1.5">then approve the payment with your {network} PIN.</p>
          <a
            href={`tel:${code.replace(/#/g, '%23')}`}
            className="mt-3 inline-flex h-12 items-center justify-center px-5 rounded-full bg-primary text-on-primary text-sm font-semibold"
          >
            Dial now
          </a>
        </div>
      ) : (
        <div className="p-4 rounded-xl bg-surface-muted text-xs text-ink">
          {movement.payerInstruction || `Approve the payment request on your ${network} phone.`}
        </div>
      )}

      <div className="flex items-center justify-center gap-2 text-xs text-ink-muted" role="status" aria-live="polite">
        <span className="inline-block w-2 h-2 rounded-full bg-primary animate-pulse" aria-hidden="true" />
        Waiting for your approval. Your balance updates by itself.
      </div>

      <button type="button" onClick={onClose} className="w-full h-12 rounded-full border border-border hover:bg-surface-muted text-base font-semibold text-ink cursor-pointer">
        Close. I'll approve later
      </button>
    </div>
  );
};
