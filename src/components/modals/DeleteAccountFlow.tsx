import React, { useCallback, useEffect, useState } from 'react';
import { APP_LOCK_CONFIG } from '../../config/appLockConfig';
import { DELETION_KEEPS, DELETION_REMOVES, KEPT_FOR } from '../../lib/accountDeletion';
import { api } from '../../lib/api';
import { forgetAccountOnDevice } from '../../lib/pinCrypto';
import type { DeletionBlocker } from '../../types';
import { PinPad } from '../PinPad';

interface DeleteAccountFlowProps {
  userId: string;
  handle: string;
  onClose: () => void;
  /** The account is gone: sign this phone out. */
  onDeleted: () => void;
}

type Step = 'checking' | 'blocked' | 'explain' | 'pin' | 'done';

const TITLES: Record<Step, string> = {
  checking: 'Delete account',
  blocked: 'Finish these first',
  explain: 'Delete your account?',
  pin: 'Enter your PIN',
  done: 'Your account is deleted',
};

const BulletList: React.FC<{ title: string; items: string[] }> = ({ title, items }) => (
  <div className="space-y-1.5">
    <h3 className="text-sm font-semibold text-ink">{title}</h3>
    <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-ink-muted marker:text-ink-subtle">
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  </div>
);

export const DeleteAccountFlow: React.FC<DeleteAccountFlowProps> = ({ userId, handle, onClose, onDeleted }) => {
  const [step, setStep] = useState<Step>('checking');
  const [blockers, setBlockers] = useState<DeletionBlocker[]>([]);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    setStep('checking');
    setError(null);
    try {
      const res = await api.deletionBlockers();
      setBlockers(res.blockers);
      setStep(res.blockers.length > 0 ? 'blocked' : 'explain');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'We could not check your account. Please try again.');
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  const confirm = async (entered: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.deleteAccount(entered);
      forgetAccountOnDevice(userId, handle);
      setStep('done');
    } catch (err) {
      setPin('');
      setError(err instanceof Error ? err.message : 'We could not delete your account. Please try again.');
      // Money may have arrived since the first check: show what to do about it.
      const fresh = await api.deletionBlockers().catch(() => null);
      if (fresh && fresh.blockers.length > 0) {
        setBlockers(fresh.blockers);
        setError(null);
        setStep('blocked');
      }
    } finally {
      setBusy(false);
    }
  };

  const inPin = step === 'pin';
  const leave = step === 'done' ? onDeleted : inPin ? () => setStep('explain') : onClose;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-account-title"
    >
      <div className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl space-y-5">
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-border">
          <h2 id="delete-account-title" className="font-display text-lg font-bold text-ink">
            {TITLES[step]}
          </h2>
          <button
            type="button"
            aria-label={inPin ? 'Back' : 'Close'}
            disabled={busy}
            onClick={leave}
            className="w-11 h-11 -mr-2 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted cursor-pointer disabled:opacity-40"
          >
            <span className="material-symbols-outlined text-[20px]">{inPin ? 'arrow_back' : 'close'}</span>
          </button>
        </div>

        {error && !inPin && (
          <div role="alert" className="p-3 rounded-xl bg-danger-soft text-danger text-sm font-medium">
            {error}
          </div>
        )}

        {step === 'checking' &&
          (error ? (
            <button
              type="button"
              onClick={() => void check()}
              className="w-full h-12 rounded-2xl border border-border text-sm font-semibold text-ink hover:bg-surface-muted cursor-pointer"
            >
              Try again
            </button>
          ) : (
            <p role="status" className="py-6 text-center text-sm text-ink-muted">
              Checking your account...
            </p>
          ))}

        {step === 'blocked' && (
          <>
            <p className="text-sm leading-relaxed text-ink-muted">
              Your account cannot be deleted yet. Nothing has changed.
            </p>
            <ul className="divide-y divide-border border-y border-border">
              {blockers.map((b) => (
                <li key={b.code} className="py-3.5 space-y-1">
                  <div className="text-sm font-semibold text-ink">{b.title}</div>
                  <div className="text-sm leading-relaxed text-ink-muted">{b.fix}</div>
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={onClose}
              className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold cursor-pointer"
            >
              OK
            </button>
          </>
        )}

        {step === 'explain' && (
          <>
            <p className="text-sm leading-relaxed text-ink-muted">
              This closes <span className="font-semibold text-ink">{handle}</span> for good. It cannot be undone, and
              nobody can use that @name again.
            </p>
            <BulletList title="What is removed" items={DELETION_REMOVES} />
            <BulletList title={`What we must keep, for ${KEPT_FOR}`} items={DELETION_KEEPS} />
            <p className="text-sm leading-relaxed text-ink-muted">
              People you paid still see those payments in their own history. A shop can no longer send you a refund.
            </p>
            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => {
                  setPin('');
                  setError(null);
                  setStep('pin');
                }}
                className="w-full min-h-12 rounded-2xl bg-danger-soft text-danger hover:opacity-90 text-sm font-semibold cursor-pointer"
              >
                Continue to delete
              </button>
              <button
                type="button"
                onClick={onClose}
                className="w-full min-h-12 rounded-2xl border border-border text-sm font-semibold text-ink hover:bg-surface-muted cursor-pointer"
              >
                Keep my account
              </button>
            </div>
          </>
        )}

        {step === 'pin' && (
          <PinPad
            value={pin}
            onChange={setPin}
            onComplete={(entered) => void confirm(entered)}
            length={APP_LOCK_CONFIG.pinLength}
            disabled={busy}
            error={error}
            label={busy ? 'Deleting your account...' : `Your account is deleted when you enter your ${APP_LOCK_CONFIG.pinLength}-digit PIN`}
          />
        )}

        {step === 'done' && (
          <>
            <p role="status" className="text-sm leading-relaxed text-ink-muted">
              You are signed out everywhere. Thank you for using Anbarr Pay. You can open a new account any time.
            </p>
            <button
              type="button"
              onClick={onDeleted}
              className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold cursor-pointer"
            >
              Done
            </button>
          </>
        )}
      </div>
    </div>
  );
};
