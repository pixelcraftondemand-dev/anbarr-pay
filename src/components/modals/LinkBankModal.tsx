import React, { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { BANK_DIRECTORY } from '../../lib/banks';
import {
  BankAccountType,
  LinkedBankAccount,
  UserProfile,
  WorkspaceSnapshot,
} from '../../types';

interface LinkBankModalProps {
  open: boolean;
  user: UserProfile;
  pendingAccount?: LinkedBankAccount | null;
  onClose: () => void;
  onLinked: (
    snapshot: WorkspaceSnapshot,
    message: string,
    linkedAccount: LinkedBankAccount,
  ) => void;
}

export const LinkBankModal: React.FC<LinkBankModalProps> = ({
  open,
  user,
  pendingAccount = null,
  onClose,
  onLinked,
}) => {
  const [bankCode, setBankCode] = useState(BANK_DIRECTORY[0].code);
  const [customBankName, setCustomBankName] = useState('');
  const [accountHolderName, setAccountHolderName] = useState(user.name);
  const [accountNumber, setAccountNumber] = useState('');
  const [accountType, setAccountType] = useState<BankAccountType>('checking');
  const [routingOrSwift, setRoutingOrSwift] = useState(BANK_DIRECTORY[0].swift);
  const [verificationMode, setVerificationMode] = useState<'instant' | 'micro_deposit'>('instant');

  const [verifyingAccount, setVerifyingAccount] = useState<LinkedBankAccount | null>(null);
  const [sandboxCodeHint, setSandboxCodeHint] = useState<string | null>(null);
  const [verificationCode, setVerificationCode] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setVerificationCode('');
    if (pendingAccount) {
      setVerifyingAccount(pendingAccount);
      setSandboxCodeHint(null);
    } else {
      setVerifyingAccount(null);
      setSandboxCodeHint(null);
      setBankCode(BANK_DIRECTORY[0].code);
      setCustomBankName('');
      setAccountHolderName(user.name);
      setAccountNumber('');
      setAccountType('checking');
      setRoutingOrSwift(BANK_DIRECTORY[0].swift);
      setVerificationMode('instant');
    }
  }, [open, pendingAccount, user.name]);

  if (!open) return null;

  const selectedPreset = BANK_DIRECTORY.find((b) => b.code === bankCode) ?? BANK_DIRECTORY[0];

  const handleSelectBank = (code: string) => {
    setBankCode(code);
    const preset = BANK_DIRECTORY.find((b) => b.code === code);
    if (preset && preset.code !== 'CUSTOM') {
      setRoutingOrSwift(preset.swift);
    } else {
      setRoutingOrSwift('');
    }
  };

  const handleLinkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const resolvedBankName =
      bankCode === 'CUSTOM' ? customBankName.trim() : selectedPreset.name;

    if (resolvedBankName.length < 2) {
      setError('Select a bank or enter your bank name.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.linkBankAccount({
        bankCode,
        bankName: resolvedBankName,
        accountHolderName: accountHolderName.trim(),
        accountNumber: accountNumber.trim(),
        accountType,
        routingOrSwift: routingOrSwift.trim() || undefined,
        verificationMode,
      });

      if (res.bankAccount.status === 'verified') {
        onLinked(
          res.snapshot,
          `Linked & verified ${res.bankAccount.bankName} (${res.bankAccount.maskedAccountNumber})`,
          res.bankAccount,
        );
        onClose();
      } else {
        setVerifyingAccount(res.bankAccount);
        setSandboxCodeHint(res.sandboxVerificationCode ?? null);
        if (res.sandboxVerificationCode) {
          setVerificationCode(res.sandboxVerificationCode);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to link bank account.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyingAccount) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.verifyLinkedBankAccount(verifyingAccount.id, verificationCode.trim());
      onLinked(
        res.snapshot,
        `Verified ${res.bankAccount.bankName} (${res.bankAccount.maskedAccountNumber})`,
        res.bankAccount,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="link-bank-modal-title"
    >
      <div className="w-full max-w-lg max-h-[92vh] overflow-y-auto bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl space-y-5">
        <div className="flex items-center justify-between pb-3 border-b border-border">
          <div>
            <h2 id="link-bank-modal-title" className="font-display text-lg font-bold text-ink">
              {verifyingAccount ? 'Verify Bank Account' : 'Link Bank Account'}
            </h2>
            <p className="text-xs text-ink-muted mt-0.5">
              {verifyingAccount
                ? `${verifyingAccount.bankName} · ${verifyingAccount.maskedAccountNumber}`
                : 'Connect a bank account for instant wallet deposits and payouts'}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="w-10 h-10 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted hover:text-ink cursor-pointer"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-danger-soft border border-danger/20 text-danger text-xs font-medium flex items-center gap-2"
          >
            <span className="material-symbols-outlined text-[16px] shrink-0">error</span>
            <span>{error}</span>
          </div>
        )}

        {verifyingAccount ? (
          <form onSubmit={handleVerifySubmit} className="space-y-4">
            <div className="rounded-2xl border border-border bg-surface p-4 space-y-1.5">
              <div className="text-xs font-bold text-ink">
                Confirm 6-Digit Bank Statement Code
              </div>
              <p className="text-xs text-ink-muted leading-relaxed">
                Enter the 6-digit verification reference sent to your {verifyingAccount.bankName} account ending in{' '}
                <strong className="font-mono text-ink">{verifyingAccount.last4}</strong>.
              </p>
              {sandboxCodeHint && (
                <div className="pt-1.5 text-xs font-mono font-semibold text-primary">
                  Sandbox micro-deposit reference: {sandboxCodeHint}
                </div>
              )}
            </div>

            <div>
              <label htmlFor="bank-verify-code" className="block text-xs font-semibold text-ink mb-1.5">
                6-Digit Verification Code
              </label>
              <input
                id="bank-verify-code"
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                value={verificationCode}
                onChange={(e) => setVerificationCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                className="w-full h-12 px-4 rounded-xl border border-border bg-surface font-mono text-lg tracking-widest text-center font-bold text-ink focus:outline-none focus:border-primary"
              />
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 min-h-[44px] rounded-2xl border border-border hover:bg-surface-muted text-sm font-semibold text-ink cursor-pointer"
              >
                Verify Later
              </button>
              <button
                type="submit"
                disabled={submitting || verificationCode.length !== 6}
                className="flex-1 min-h-[44px] rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
              >
                {submitting ? 'Confirming...' : 'Verify Account'}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleLinkSubmit} className="space-y-4">
            <div>
              <label htmlFor="bank-institution" className="block text-xs font-semibold text-ink mb-1.5">
                Bank Institution
              </label>
              <select
                id="bank-institution"
                value={bankCode}
                onChange={(e) => handleSelectBank(e.target.value)}
                className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm font-medium text-ink focus:outline-none focus:border-primary cursor-pointer"
              >
                {BANK_DIRECTORY.map((bank) => (
                  <option key={bank.code} value={bank.code}>
                    {bank.name}
                  </option>
                ))}
              </select>
            </div>

            {bankCode === 'CUSTOM' && (
              <div>
                <label htmlFor="custom-bank-name" className="block text-xs font-semibold text-ink mb-1.5">
                  Bank Name
                </label>
                <input
                  id="custom-bank-name"
                  type="text"
                  required
                  value={customBankName}
                  onChange={(e) => setCustomBankName(e.target.value)}
                  placeholder="Enter commercial bank name"
                  className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="bank-holder-name" className="block text-xs font-semibold text-ink mb-1.5">
                  Account Holder Name
                </label>
                <input
                  id="bank-holder-name"
                  type="text"
                  required
                  value={accountHolderName}
                  onChange={(e) => setAccountHolderName(e.target.value)}
                  placeholder="Full name on account"
                  className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                />
              </div>
              <div>
                <span className="block text-xs font-semibold text-ink mb-1.5">Account Type</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      ['checking', 'Checking'],
                      ['savings', 'Savings'],
                      ['business', 'Business'],
                    ] as Array<[BankAccountType, string]>
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setAccountType(val)}
                      className={`h-11 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                        accountType === val
                          ? 'border-primary bg-primary-soft text-primary'
                          : 'border-border bg-surface text-ink-muted hover:text-ink'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label htmlFor="bank-account-number" className="block text-xs font-semibold text-ink mb-1.5">
                  Account Number / BBAN
                </label>
                <input
                  id="bank-account-number"
                  type="text"
                  required
                  value={accountNumber}
                  onChange={(e) => setAccountNumber(e.target.value)}
                  placeholder="e.g. 001482910421"
                  className="w-full h-11 px-3 rounded-xl border border-border bg-surface font-mono text-sm text-ink tabular-nums focus:outline-none focus:border-primary"
                />
              </div>
              <div>
                <label htmlFor="bank-swift" className="block text-xs font-semibold text-ink mb-1.5">
                  SWIFT / Branch
                </label>
                <input
                  id="bank-swift"
                  type="text"
                  value={routingOrSwift}
                  onChange={(e) => setRoutingOrSwift(e.target.value.toUpperCase())}
                  placeholder="Optional"
                  className="w-full h-11 px-3 rounded-xl border border-border bg-surface font-mono text-sm text-ink focus:outline-none focus:border-primary"
                />
              </div>
            </div>

            <div>
              <span className="block text-xs font-semibold text-ink mb-1.5">
                Verification Method
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setVerificationMode('instant')}
                  className={`min-h-[44px] px-3 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                    verificationMode === 'instant'
                      ? 'border-primary bg-primary-soft text-primary'
                      : 'border-border bg-surface text-ink hover:bg-surface-muted'
                  }`}
                >
                  <div className="text-xs font-bold">Instant Bank Link</div>
                  <div className="text-[11px] text-ink-muted">Verify immediately for use</div>
                </button>
                <button
                  type="button"
                  onClick={() => setVerificationMode('micro_deposit')}
                  className={`min-h-[44px] px-3 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                    verificationMode === 'micro_deposit'
                      ? 'border-primary bg-primary-soft text-primary'
                      : 'border-border bg-surface text-ink hover:bg-surface-muted'
                  }`}
                >
                  <div className="text-xs font-bold">Micro-Deposit Code</div>
                  <div className="text-[11px] text-ink-muted">Confirm with 6-digit reference</div>
                </button>
              </div>
            </div>

            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 min-h-[44px] rounded-2xl border border-border hover:bg-surface-muted text-sm font-semibold text-ink cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="flex-1 min-h-[44px] rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
              >
                {submitting ? 'Linking Account...' : 'Link Bank Account'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
