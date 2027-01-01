import React, { useEffect, useRef, useState } from 'react';
import {
  api,
  computeTransferFee,
  formatSLE,
} from '../../lib/api';
import { FEATURES } from '../../lib/features';
import { SecurityChallengeContext, SecurityChallengeModal } from '../SecurityChallengeModal';
import { AddMoneyFlow } from './AddMoneyFlow';
import { LinkBankModal } from './LinkBankModal';
import { NetworkFromNumber } from '../NetworkFromNumber';
import { isCompleteNumber, networkFromStart, type MobileNetwork } from '../../lib/networks';
import {
  FundraiserCampaign,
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
  /** Cashing out: also point to money waiting in the person's own fundraisers. */
  onWithdrawFundraiser?: (id: string) => void;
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
  onWithdrawFundraiser,
}) => {
  const [amount, setAmount] = useState('');
  const [toBank, setToBank] = useState(initialChannel === 'bank');
  const [pickedNetwork, setPickedNetwork] = useState<MobileNetwork | null>(null);
  const [noteOrDest, setNoteOrDest] = useState('');
  const [selectedBankId, setSelectedBankId] = useState<string>('');
  const [useManualBank, setUseManualBank] = useState(false);
  const [showLinkBank, setShowLinkBank] = useState(false);
  const [pendingVerifyBank, setPendingVerifyBank] = useState<LinkedBankAccount | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdLink, setCreatedLink] = useState<PaymentRequest | null>(null);
  const [scaContext, setScaContext] = useState<SecurityChallengeContext | null>(null);
  const [raised, setRaised] = useState<FundraiserCampaign[]>([]);
  const showRaised = type === 'withdraw' && FEATURES.fundraisers && Boolean(onWithdrawFundraiser);
  useEffect(() => {
    if (!showRaised) return;
    let stopped = false;
    api
      .listFundraisers()
      .then((res) => !stopped && setRaised(res.myCampaigns.filter((c) => c.status !== 'taken_down' && (c.availableBalance ?? 0) > 0)))
      .catch(() => {
        // Only a shortcut: cashing out the wallet works without it.
      });
    return () => {
      stopped = true;
    };
  }, [showRaised]);
  useEffect(() => {
    if (!type) return;
    if (initialChannel) {
      setToBank(initialChannel === 'bank');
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

  // Adding money has its own screens: choose a source, type the amount, dial one code.
  if (type === 'deposit') {
    return (
      <AddMoneyFlow user={user} availableBalance={availableBalance} onClose={onClose} onUpdated={onUpdated} />
    );
  }

  // The number says which network it is on; the customer picks only when it does not.
  const network = networkFromStart(noteOrDest) ?? pickedNetwork;
  const channel: PaymentChannel = toBank ? 'bank' : network ?? 'mobile_money';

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

      if (channel !== 'bank') {
        if (!isCompleteNumber(dest)) {
          setError('Enter the full phone number, e.g. 076 123 456.');
          return;
        }
        if (channel !== 'orange' && channel !== 'africell') {
          setError(channel === 'qmoney' ? 'Enter an Orange Money or Afrimoney number.' : 'Choose the network for this number.');
          return;
        }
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
                ? res.movement.status === 'completed'
                  ? `${formatSLE(numeric)} sent to ${dest}`
                  : `Sending ${formatSLE(numeric)} to ${dest}. It has not arrived yet.`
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
      if (type === 'payment-link') {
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
            {type === 'withdraw' ? 'Withdraw Funds' : 'Create Payment Link'}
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


        {createdLink ? (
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
                <input aria-label="Shareable checkout link"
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
            {showRaised && raised.map((c) => (
              <div key={c.id} className="p-3 rounded-xl bg-primary-soft flex items-center justify-between gap-3">
                <div className="min-w-0 text-sm text-ink">
                  <span className="font-semibold tabular-nums">{formatSLE(c.availableBalance ?? 0)}</span> is waiting in your fundraiser
                  <span className="block truncate text-xs text-ink-muted">{c.title}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onWithdrawFundraiser?.(c.id);
                  }}
                  className="shrink-0 min-h-11 px-4 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold cursor-pointer"
                >
                  Withdraw it
                </button>
              </div>
            ))}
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
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="w-full h-14 px-4 rounded-xl border border-border-strong bg-surface-card font-mono text-xl font-semibold text-ink tabular-nums focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/25"
              />
            </div>

            {FEATURES.linkedBanks && type !== 'payment-link' && (
              <div>
                <span className="block text-sm font-semibold text-ink mb-1.5">Payout Destination</span>
                <div className="grid grid-cols-2 gap-2">
                  {([[false, 'Mobile money'], [true, 'Bank Transfer']] as Array<[boolean, string]>).map(([bank, label]) => (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={toBank === bank}
                      onClick={() => setToBank(bank)}
                      className={`h-12 px-3 rounded-xl border text-sm font-semibold transition-colors cursor-pointer ${
                        toBank === bank
                          ? 'border-primary bg-primary-soft text-primary'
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

            {(type === 'withdraw' ? !usingLinkedBank : type === 'payment-link' || channel === 'bank') && (
              <div>
                <label htmlFor="modal-note" className="block text-sm font-semibold text-ink mb-1.5">
                  {type === 'withdraw'
                      ? channel === 'bank'
                        ? 'Bank Name & Account Number'
                        : 'Destination Phone Number'
                      : 'Invoice or Item Description'}
                </label>
                <input
                  id="modal-note"
                  type={type === 'withdraw' && !toBank ? 'tel' : 'text'}
                  aria-describedby={type === 'withdraw' && !toBank ? 'modal-network' : undefined}
                  required={!usingLinkedBank}
                  value={noteOrDest}
                  onChange={(e) => {
                    setNoteOrDest(e.target.value);
                    setPickedNetwork(null);
                  }}
                  placeholder={
                    type === 'withdraw'
                        ? channel === 'bank'
                          ? 'e.g. Rokel Bank 0014829104'
                          : '076 123 456'
                        : 'e.g. Invoice #104 — Monthly Retainer'
                  }
                  className="w-full h-12 px-4 rounded-xl border border-border-strong bg-surface-card text-base text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/25"
                />
                {type === 'withdraw' && !toBank && (
                  <NetworkFromNumber
                    id="modal-network"
                    phone={noteOrDest}
                    networks={['orange', 'africell']}
                    picked={pickedNetwork}
                    onPick={setPickedNetwork}
                  />
                )}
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
