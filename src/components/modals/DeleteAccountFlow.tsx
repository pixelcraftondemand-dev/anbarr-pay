import React, { useCallback, useEffect, useState } from 'react';
import { APP_LOCK_CONFIG } from '../../config/appLockConfig';
import { DELETION_KEEPS, DELETION_REMOVES, KEPT_FOR } from '../../lib/accountDeletion';
import { api } from '../../lib/api';
import { forgetAccountOnDevice } from '../../lib/pinCrypto';
import type { DeletionBlocker } from '../../types';
import { PinPad } from '../PinPad';
import { List, MainButton, Notice, QuietButton, Row, Sheet, Waiting } from '../ui';

interface DeleteAccountFlowProps {
  userId: string;
  handle: string;
  onClose: () => void;
  /** The account is gone: sign this phone out. */
  onDeleted: () => void;
}

type Step = 'checking' | 'blocked' | 'explain' | 'pin' | 'done';

const Points: React.FC<{ title: string; items: string[] }> = ({ title, items }) => (
  <div>
    <h3 className="text-base font-semibold text-ink">{title}</h3>
    <ul className="mt-1.5 list-disc space-y-1 pl-5 text-base text-ink-muted marker:text-ink-subtle">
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

  if (step === 'checking') {
    return (
      <Sheet title="Delete my account" onClose={onClose}>
        {error ? (
          <div className="space-y-5">
            <Notice tone="bad">{error}</Notice>
            <QuietButton onClick={() => void check()}>Try again</QuietButton>
          </div>
        ) : (
          <div className="py-6">
            <Waiting>Checking your account…</Waiting>
          </div>
        )}
      </Sheet>
    );
  }

  if (step === 'blocked') {
    return (
      <Sheet title="Finish these first" onClose={onClose}>
        <div className="space-y-5">
          <List>
            {blockers.map((one) => (
              <Row key={one.code} title={one.title} detail={one.fix} />
            ))}
          </List>
          <MainButton onClick={onClose}>OK</MainButton>
        </div>
      </Sheet>
    );
  }

  if (step === 'pin') {
    return (
      <Sheet title="Enter your PIN" onClose={() => !busy && setStep('explain')}>
        <PinPad
          value={pin}
          onChange={setPin}
          onComplete={(entered) => void confirm(entered)}
          length={APP_LOCK_CONFIG.pinLength}
          disabled={busy}
          error={error}
          label={busy ? 'Deleting your account…' : 'Your account is deleted when you enter it'}
        />
      </Sheet>
    );
  }

  if (step === 'done') {
    return (
      <Sheet title="Your account is deleted" onClose={onDeleted}>
        <div className="space-y-6">
          <p role="status" className="text-base text-ink-muted">
            You are signed out everywhere. You can open a new account any time.
          </p>
          <MainButton onClick={onDeleted}>OK</MainButton>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet title="Delete my account?" onClose={onClose}>
      <div className="space-y-5">
        <p className="text-base text-ink">
          This closes <strong>{handle}</strong> for good. You cannot undo it.
        </p>
        <Points title="We remove" items={DELETION_REMOVES} />
        <Points title={`We must keep, for ${KEPT_FOR}`} items={DELETION_KEEPS} />
        <div className="space-y-3 pt-1">
          <QuietButton
            className="text-danger"
            onClick={() => {
              setPin('');
              setError(null);
              setStep('pin');
            }}
          >
            Yes, delete it
          </QuietButton>
          <MainButton onClick={onClose}>Keep my account</MainButton>
        </div>
      </div>
    </Sheet>
  );
};
