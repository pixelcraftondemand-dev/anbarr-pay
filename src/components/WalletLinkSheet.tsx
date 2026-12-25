import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { WalletLinkRequest } from '../types';

const CHECK_EVERY_MS = 10000;

/**
 * A shop (ABU Marketplace, for a seller) asked to link this account so it can pay the person's
 * earnings into it. They approve with their PIN or decline. Nothing is paid by approving.
 */
export const WalletLinkSheet: React.FC<{ onDone?: (message: string) => void }> = ({ onDone }) => {
  const [requests, setRequests] = useState<WalletLinkRequest[]>([]);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const checking = useRef(false);

  const check = useCallback(async () => {
    if (checking.current || document.visibilityState !== 'visible') return;
    checking.current = true;
    try {
      const res = await api.listWalletLinks();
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

  const current = requests.find((r) => !hidden.has(r.id));
  if (!current) return null;

  const done = (id: string) => {
    setPin('');
    setError(null);
    setHidden((prev) => new Set(prev).add(id));
    setRequests((prev) => prev.filter((r) => r.id !== id));
  };

  const approve = async () => {
    if (!/^(?:\d{4}|\d{6})$/.test(pin)) {
      setError('Enter your PIN.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.approveWalletLink(current.id, pin);
      done(current.id);
      onDone?.(`${current.merchantName} can now pay into this account`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not approve. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const decline = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.declineWalletLink(current.id);
      done(current.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not decline. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4" role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="wallet-link-title"
        className="w-full sm:max-w-md bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl shadow-xl p-5 space-y-4"
      >
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-2xl bg-primary-soft text-primary flex items-center justify-center shrink-0">
            <span className="material-symbols-outlined text-[24px]" aria-hidden="true">link</span>
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="wallet-link-title" className="font-display text-base font-bold text-ink">
              {current.merchantName} wants to pay you here
            </h2>
            {current.merchantHandle && <p className="text-xs text-ink-muted truncate">{current.merchantHandle}</p>}
          </div>
          <button
            type="button"
            aria-label="Not now"
            onClick={() => setHidden((prev) => new Set(prev).add(current.id))}
            className="w-9 h-9 rounded-full hover:bg-surface-muted text-ink-muted flex items-center justify-center cursor-pointer shrink-0"
          >
            <span className="material-symbols-outlined text-[20px]" aria-hidden="true">close</span>
          </button>
        </div>

        <p className="text-xs text-ink-muted leading-relaxed">
          Approving lets {current.merchantName} send your payouts to this Anbarr Pay account. It cannot take money
          from you. Only approve if you just connected your wallet on {current.merchantName}.
        </p>

        <label className="block space-y-1.5">
          <span className="text-xs font-semibold text-ink">Your PIN</span>
          <input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            className="w-full h-12 rounded-2xl border border-border bg-surface-muted px-4 text-center text-lg tracking-[0.5em] text-ink"
          />
        </label>

        {error && (
          <div role="alert" className="p-3 rounded-xl bg-danger-soft border border-danger/20 text-xs font-medium text-danger">
            {error}
          </div>
        )}

        <button
          type="button"
          disabled={busy}
          onClick={() => void approve()}
          className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
        >
          {busy ? 'Checking…' : 'Approve'}
        </button>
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
  );
};
