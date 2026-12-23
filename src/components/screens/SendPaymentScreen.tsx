import React, { useEffect, useState } from 'react';
import { AuthGate } from '../AuthGate';
import { SecurityChallengeContext, SecurityChallengeModal } from '../SecurityChallengeModal';
import { NetworkFromNumber } from '../NetworkFromNumber';
import { isCompleteNumber, networkFromStart, type MobileNetwork } from '../../lib/networks';
import { api, channelLabel, computeTransferFee, formatSLE } from '../../lib/api';
import {
  DirectoryUser,
  LedgerTransaction,
  PaymentChannel,
  ScreenId,
  WorkspaceSnapshot,
} from '../../types';

type SendTo = 'anbarr' | 'mobile' | 'bank';

const SEND_NETWORKS: MobileNetwork[] = ['orange', 'africell', 'qmoney'];

/** A phone's network comes from its digits; the customer's pick counts only when those are unknown. */
const channelFor = (to: SendTo, phone: string, picked: MobileNetwork | null): PaymentChannel =>
  to === 'mobile' ? networkFromStart(phone) ?? picked ?? 'mobile_money' : to;

const mobileProblem = (phone: string, channel: PaymentChannel): string | null =>
  !isCompleteNumber(phone)
    ? 'Enter the full phone number, e.g. 076 123 456.'
    : channel === 'mobile_money'
      ? 'Choose the network for this number.'
      : null;

interface SendPaymentScreenProps {
  snapshot: WorkspaceSnapshot | null;
  onAuthSuccess: (snapshot: WorkspaceSnapshot) => void;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, toast?: string) => void;
  onNavigate: (screen: ScreenId) => void;
  onSelectTransaction: (tx: LedgerTransaction) => void;
}

export const SendPaymentScreen: React.FC<SendPaymentScreenProps> = ({
  snapshot,
  onAuthSuccess,
  onSnapshotUpdate,
  onNavigate,
  onSelectTransaction,
}) => {
  const [sendTo, setSendTo] = useState<SendTo>('anbarr');
  const [pickedNetwork, setPickedNetwork] = useState<MobileNetwork | null>(null);
  const [recipientInput, setRecipientInput] = useState('');
  const channel = channelFor(sendTo, recipientInput, pickedNetwork);
  const [recipientName, setRecipientName] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [note, setNote] = useState('');
  const [useEscrow, setUseEscrow] = useState(false);

  const [reviewing, setReviewing] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scaContext, setScaContext] = useState<SecurityChallengeContext | null>(null);

  const [directoryMatches, setDirectoryMatches] = useState<DirectoryUser[]>([]);

  const [showAddRecipient, setShowAddRecipient] = useState(false);
  const [newRecName, setNewRecName] = useState('');
  const [newRecAccount, setNewRecAccount] = useState('');
  const [newRecTo, setNewRecTo] = useState<SendTo>('anbarr');
  const [newRecPicked, setNewRecPicked] = useState<MobileNetwork | null>(null);
  const newRecChannel = channelFor(newRecTo, newRecAccount, newRecPicked);

  useEffect(() => {
    if (!snapshot || channel !== 'anbarr') {
      setDirectoryMatches([]);
      return;
    }
    const q = recipientInput.trim();
    const timer = setTimeout(() => {
      api
        .searchDirectory(q)
        .then((res) => setDirectoryMatches(res.users))
        .catch(() => setDirectoryMatches([]));
    }, 180);
    return () => clearTimeout(timer);
  }, [recipientInput, channel, snapshot]);

  if (!snapshot) {
    return (
      <div className="mx-auto max-w-2xl px-4 sm:px-6 py-12">
        <AuthGate
          onSuccess={onAuthSuccess}
          title="Sign in to send money"
          subtitle="Create or sign in to an Anbarr Pay account to send wallet, mobile money, or bank transfers."
        />
      </div>
    );
  }

  const parsedAmount = Number(amountInput.replace(/,/g, '').trim());
  const isAmountValid = Number.isFinite(parsedAmount) && parsedAmount > 0;
  const fee = isAmountValid ? computeTransferFee(channel, parsedAmount) : 0;
  const totalDebit = isAmountValid ? Math.round((parsedAmount + fee) * 100) / 100 : 0;
  const exceedsBalance = isAmountValid && totalDebit > snapshot.user.balance;

  const handleReview = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!recipientInput.trim()) {
      setError('Enter a recipient @handle, phone number, or bank account.');
      return;
    }
    const numberProblem = sendTo === 'mobile' ? mobileProblem(recipientInput, channel) : null;
    if (numberProblem) {
      setError(numberProblem);
      return;
    }
    if (!isAmountValid) {
      setError('Enter a valid amount greater than zero.');
      return;
    }
    if (exceedsBalance) {
      setError(
        `Total with fee (${formatSLE(totalDebit)}) exceeds available balance (${formatSLE(snapshot.user.balance)}).`,
      );
      return;
    }
    setReviewing(true);
  };

  const handleConfirmSend = () => {
    setError(null);
    const cleanRecipient = recipientInput.trim();
    setScaContext({
      mode: 'action-sca',
      identifier: snapshot.user.handle,
      displayName: snapshot.user.name,
      biometricsEnrolled: snapshot.user.biometricsEnabled,
      action: 'transfer',
      target: cleanRecipient.toLowerCase(),
      amount: parsedAmount,
      title: `Send ${formatSLE(parsedAmount)}`,
      subtitle: `To ${recipientName ? `${recipientName} (${cleanRecipient})` : cleanRecipient}`,
      onAuthorized: async (scaToken) => {
        setSending(true);
        try {
          const res = await api.sendTransfer({
            amount: parsedAmount,
            channel,
            recipient: cleanRecipient,
            recipientName: recipientName.trim() || undefined,
            note: note.trim() || 'Payment',
            useEscrow: channel === 'anbarr' && useEscrow,
            scaToken,
          });
          setReviewing(false);
          onSnapshotUpdate(
            res.snapshot,
            res.order
              ? `${formatSLE(parsedAmount)} on hold until you confirm delivery`
              : res.transaction.status === 'pending'
                ? `Sending ${formatSLE(parsedAmount)}`
                : `Sent ${formatSLE(parsedAmount)}`,
          );
          onSelectTransaction(res.transaction);
          onNavigate('receipt');
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Transfer failed.');
          setReviewing(false);
        } finally {
          setSending(false);
        }
      },
    });
  };

  const handleSaveRecipient = async (e: React.FormEvent) => {
    e.preventDefault();
    const numberProblem = newRecTo === 'mobile' ? mobileProblem(newRecAccount, newRecChannel) : null;
    if (numberProblem) {
      setError(numberProblem);
      return;
    }
    setError(null);
    try {
      const res = await api.addRecipient({
        name: newRecName.trim(),
        handleOrAccount: newRecAccount.trim(),
        channel: newRecChannel,
      });
      onSnapshotUpdate(res.snapshot, `Saved ${newRecName.trim()}`);
      setNewRecName('');
      setNewRecAccount('');
      setNewRecPicked(null);
      setShowAddRecipient(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save recipient.');
    }
  };

  const handleDeleteRecipient = async (id: string) => {
    try {
      const res = await api.deleteRecipient(id);
      onSnapshotUpdate(res.snapshot, 'Recipient removed');
    } catch {
      // ignore
    }
  };

  const handleQuickAdd = (delta: number) => {
    const base = Number.isFinite(parsedAmount) && parsedAmount > 0 ? parsedAmount : 0;
    const next = Math.min(snapshot.user.balance, Math.round((base + delta) * 100) / 100);
    setAmountInput(next > 0 ? String(next) : '');
  };

  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-border">
        <div className="space-y-1.5">
          <button
            type="button"
            onClick={() => onNavigate('overview')}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline cursor-pointer"
          >
            <span className="material-symbols-outlined text-[16px]">arrow_back</span>
            <span>Back to Wallet</span>
          </button>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-ink tracking-tight">
            {reviewing ? 'Check and send' : 'Send money'}
          </h1>
          <p className="text-sm text-ink-muted">
            Send to an Anbarr Pay @name, a mobile money number or a bank account. You see the fee before you send.
          </p>
        </div>

        <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-2xl bg-surface-card border border-border text-xs sm:text-sm text-ink-muted tabular-nums self-start sm:self-auto">
          <span>Balance:</span>
          <strong className="font-mono text-ink font-semibold">
            {formatSLE(snapshot.user.balance)}
          </strong>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-lg bg-danger-soft border border-danger/20 text-danger text-xs font-medium flex items-center gap-2"
        >
          <span className="material-symbols-outlined text-[18px]">error</span>
          <span>{error}</span>
        </div>
      )}

      {reviewing ? (
        <div className="max-w-xl mx-auto bg-surface-card border border-border rounded-3xl p-6 sm:p-8 space-y-6">
          <div className="pb-5 border-b border-border text-center">
            <div className="text-xs font-semibold uppercase tracking-wider text-ink-subtle">
              You pay
            </div>
            <div className="font-display text-4xl font-bold text-ink mt-2 tabular-nums">
              {formatSLE(totalDebit)}
            </div>
            <p className="text-xs text-ink-muted mt-1">
              {channel === 'anbarr' && useEscrow
                ? 'We hold it until you confirm the item arrived'
                : 'Sent by Anbarr Pay'}
            </p>
          </div>

          <dl className="divide-y divide-border text-sm">
            <div className="py-3 flex justify-between gap-4">
              <dt className="text-ink-muted">To</dt>
              <dd className="font-semibold text-ink text-right">
                {recipientName ? `${recipientName} (${recipientInput})` : recipientInput}
              </dd>
            </div>
            <div className="py-3 flex justify-between gap-4">
              <dt className="text-ink-muted">Sent by</dt>
              <dd className="text-ink font-medium">Anbarr Pay</dd>
            </div>
            {channel !== 'anbarr' && (
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-ink-muted">Goes to their</dt>
                <dd className="text-ink font-medium">
                  {channel === 'bank' ? 'Bank account' : `${channelLabel(channel)} account`}
                </dd>
              </div>
            )}
            <div className="py-3 flex justify-between gap-4">
              <dt className="text-ink-muted">They get</dt>
              <dd className="font-mono font-semibold text-ink tabular-nums">
                {formatSLE(parsedAmount)}
              </dd>
            </div>
            <div className="py-3 flex justify-between gap-4">
              <dt className="text-ink-muted">Fee</dt>
              <dd className="font-mono tabular-nums text-ink">
                {fee === 0 ? 'Free' : formatSLE(fee)}
              </dd>
            </div>
            {channel === 'anbarr' && useEscrow && (
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-ink-muted">When they get it</dt>
                <dd className="text-ink font-medium text-right">After you confirm delivery</dd>
              </div>
            )}
            <div className="py-3 flex justify-between gap-4">
              <dt className="text-ink-muted">Note</dt>
              <dd className="text-ink text-right">{note.trim() || 'Wallet transfer'}</dd>
            </div>
            <div className="py-3 flex justify-between gap-4">
              <dt className="text-ink-muted">Balance after</dt>
              <dd className="font-mono font-semibold text-ink tabular-nums">
                {formatSLE(snapshot.user.balance - totalDebit)}
              </dd>
            </div>
          </dl>

          <div className="flex items-center gap-3 pt-2">
            <button
              type="button"
              disabled={sending}
              onClick={() => setReviewing(false)}
              className="flex-1 h-12 rounded-2xl border border-border hover:bg-surface-muted text-sm font-semibold text-ink cursor-pointer"
            >
              Change
            </button>
            <button
              type="button"
              disabled={sending}
              onClick={handleConfirmSend}
              className="flex-1 h-12 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
            >
              {sending ? 'Sending…' : `Send ${formatSLE(totalDebit)}`}
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Form */}
          <form
            onSubmit={handleReview}
            className="lg:col-span-7 bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-5"
          >
            <div>
              <span className="block text-xs font-semibold text-ink mb-2">Send to</span>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    ['anbarr', 'Anbarr Pay'],
                    ['mobile', 'Mobile money'],
                    ['bank', 'Bank account'],
                  ] as Array<[SendTo, string]>
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    aria-pressed={sendTo === val}
                    onClick={() => setSendTo(val)}
                    className={`min-h-12 px-1.5 rounded-xl border text-sm leading-tight font-semibold transition-colors cursor-pointer ${
                      sendTo === val
                        ? 'border-primary bg-primary-soft text-primary'
                        : 'border-border bg-surface-card text-ink-muted hover:text-ink'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="send-recipient" className="block text-xs font-semibold text-ink mb-1.5">
                {channel === 'anbarr'
                  ? 'Their @name or email'
                  : channel === 'bank'
                    ? 'Their bank account'
                    : 'Their mobile money number'}
              </label>
              <input
                id="send-recipient"
                type={sendTo === 'mobile' ? 'tel' : 'text'}
                aria-describedby={sendTo === 'mobile' ? 'send-network' : undefined}
                required
                value={recipientInput}
                onChange={(e) => {
                  setRecipientInput(e.target.value);
                  setRecipientName('');
                  setPickedNetwork(null);
                }}
                placeholder={
                  channel === 'anbarr'
                    ? '@name or email'
                    : channel === 'bank'
                      ? 'Account number and bank name'
                      : '076 123 456'
                }
                className="w-full h-10 px-3 rounded-lg border border-border bg-surface-card text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
              />

              {sendTo === 'mobile' && (
                <NetworkFromNumber
                  id="send-network"
                  phone={recipientInput}
                  networks={SEND_NETWORKS}
                  picked={pickedNetwork}
                  onPick={setPickedNetwork}
                />
              )}

              {channel === 'anbarr' && directoryMatches.length > 0 && (
                <div className="mt-2 border border-border rounded-lg divide-y divide-border bg-surface">
                  {directoryMatches.slice(0, 4).map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => {
                        setRecipientInput(u.handle);
                        setRecipientName(u.name);
                      }}
                      className="w-full px-3 py-2 flex items-center justify-between text-left hover:bg-surface-muted text-xs cursor-pointer"
                    >
                      <div>
                        <span className="font-semibold text-ink">{u.name}</span>{' '}
                        <span className="font-mono text-ink-subtle">{u.handle}</span>
                      </div>
                      <span className="capitalize text-ink-subtle">{u.role}</span>
                    </button>
                  ))}
                </div>
              )}

              {channel === 'bank' && snapshot.linkedBankAccounts.filter((b) => b.status === 'verified').length > 0 && (
                <div className="mt-2.5 space-y-1.5">
                  <div className="text-[11px] font-semibold text-ink-subtle">
                    Your Verified Linked Banks
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {snapshot.linkedBankAccounts
                      .filter((b) => b.status === 'verified')
                      .map((bank) => (
                        <button
                          key={bank.id}
                          type="button"
                          onClick={() => {
                            setRecipientInput(`${bank.bankName} ${bank.maskedAccountNumber}`);
                            setRecipientName(bank.accountHolderName);
                          }}
                          className="h-9 px-3 rounded-xl border border-border bg-surface hover:bg-surface-muted text-xs font-medium text-ink cursor-pointer"
                        >
                          {bank.bankName} · <span className="font-mono">{bank.maskedAccountNumber}</span>
                        </button>
                      ))}
                  </div>
                </div>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label htmlFor="send-amount" className="text-xs font-semibold text-ink">
                  Amount (SLE)
                </label>
                {snapshot.user.balance > 0 && (
                  <button
                    type="button"
                    onClick={() => setAmountInput(String(snapshot.user.balance))}
                    className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                  >
                    Use Max
                  </button>
                )}
              </div>
              <input
                id="send-amount"
                type="number"
                step="0.01"
                min="0.01"
                required
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="0.00"
                className="w-full h-12 px-3 rounded-lg border border-border bg-surface-card font-mono text-xl font-bold text-ink tabular-nums focus:outline-none focus:border-primary"
              />
              <div className="grid grid-cols-3 gap-2 mt-2">
                {[100, 500, 1000].map((inc) => (
                  <button
                    key={inc}
                    type="button"
                    onClick={() => handleQuickAdd(inc)}
                    className="h-8 rounded-lg border border-border hover:bg-surface-muted font-mono text-xs font-medium text-ink cursor-pointer"
                  >
                    +{inc.toLocaleString()}
                  </button>
                ))}
              </div>
            </div>

            {/* Transparent Fee Preview */}
            <div className="p-3.5 rounded-lg bg-surface-muted text-xs flex items-center justify-between">
              <span className="text-ink-muted">
                {channel === 'anbarr' || channel === 'bank'
                  ? 'No fee'
                  : 'Fee to another network (1%)'}
              </span>
              <span className="font-mono font-semibold tabular-nums text-ink">
                {fee === 0 ? 'SLE 0.00' : formatSLE(fee)}
              </span>
            </div>

            <div>
              <label htmlFor="send-note" className="block text-xs font-semibold text-ink mb-1.5">
                Note (optional)
              </label>
              <input
                id="send-note"
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. Order #204 payment"
                className="w-full h-10 px-3 rounded-lg border border-border bg-surface-card text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
              />
            </div>

            {channel === 'anbarr' && (
              <label className="flex items-start gap-3 p-3.5 rounded-lg bg-surface-muted cursor-pointer">
                <input
                  type="checkbox"
                  checked={useEscrow}
                  onChange={(e) => setUseEscrow(e.target.checked)}
                  className="mt-0.5 accent-primary"
                />
                <div className="text-xs">
                  <div className="font-semibold text-ink">Paying for an order? Hold the money</div>
                  <div className="text-ink-muted mt-0.5">
                    The seller gets paid only after you confirm the item arrived.
                  </div>
                </div>
              </label>
            )}

            <button
              type="submit"
              className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold transition-colors cursor-pointer"
            >
              Review
            </button>
          </form>

          {/* Right Column: Saved Recipients */}
          <aside className="lg:col-span-5 bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-base font-bold text-ink">Saved people</h2>
                <p className="text-xs text-ink-muted mt-0.5">
                  Tap a name to fill in their details
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddRecipient(!showAddRecipient)}
                className="text-xs font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap"
              >
                {showAddRecipient ? 'Cancel' : '+ Add someone'}
              </button>
            </div>

            {showAddRecipient && (
              <form
                onSubmit={handleSaveRecipient}
                className="p-4 rounded-lg bg-surface-muted space-y-3"
              >
                <input aria-label="Contact or business name"
                  type="text"
                  required
                  value={newRecName}
                  onChange={(e) => setNewRecName(e.target.value)}
                  placeholder="Contact or business name"
                  className="w-full h-9 px-3 rounded-lg border border-border bg-surface-card text-xs text-ink"
                />
                <input aria-label="@handle, phone, or account"
                  type="text"
                  required
                  value={newRecAccount}
                  onChange={(e) => setNewRecAccount(e.target.value)}
                  placeholder="@handle, phone, or account"
                  className="w-full h-9 px-3 rounded-lg border border-border bg-surface-card text-xs text-ink"
                />
                <select
                  aria-label="Where to send"
                  value={newRecTo}
                  onChange={(e) => setNewRecTo(e.target.value as SendTo)}
                  className="w-full h-9 px-3 rounded-lg border border-border bg-surface-card text-xs text-ink"
                >
                  <option value="anbarr">Anbarr Pay</option>
                  <option value="mobile">Mobile money</option>
                  <option value="bank">Bank Transfer</option>
                </select>
                {newRecTo === 'mobile' && (
                  <NetworkFromNumber
                    phone={newRecAccount}
                    networks={SEND_NETWORKS}
                    picked={newRecPicked}
                    onPick={setNewRecPicked}
                  />
                )}
                <button
                  type="submit"
                  className="w-full h-9 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer"
                >
                  Save Recipient
                </button>
              </form>
            )}

            {snapshot.recipients.length === 0 ? (
              <div className="py-8 text-center border-t border-border">
                <p className="text-xs font-semibold text-ink">No saved contacts yet</p>
                <p className="text-xs text-ink-muted mt-1">
                  Save frequent recipients for one-tap transfers.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-border border-t border-border">
                {snapshot.recipients.map((rec) => (
                  <div
                    key={rec.id}
                    className="py-3 flex items-center justify-between gap-3"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        const mobile = rec.channel !== 'anbarr' && rec.channel !== 'bank';
                        setSendTo(mobile ? 'mobile' : (rec.channel as SendTo));
                        setPickedNetwork(mobile ? (rec.channel as MobileNetwork) : null);
                        setRecipientInput(rec.handleOrAccount);
                        setRecipientName(rec.name);
                      }}
                      className="min-w-0 flex-1 text-left cursor-pointer hover:text-primary"
                    >
                      <div className="text-sm font-semibold text-ink truncate">{rec.name}</div>
                      <div className="text-xs text-ink-muted font-mono truncate">
                        {rec.handleOrAccount} · {channelLabel(rec.channel)}
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${rec.name}`}
                      onClick={() => handleDeleteRecipient(rec.id)}
                      className="text-ink-subtle hover:text-danger p-1 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[16px]">delete</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </aside>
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
