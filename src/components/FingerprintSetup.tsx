import React, { useState } from 'react';
import { APP_LOCK_CONFIG } from '../config/appLockConfig';
import { api } from '../lib/api';
import { FingerprintError, turnOnFingerprint } from '../lib/webauthn';
import type { UserProfile, WorkspaceSnapshot } from '../types';
import { PinPad } from './PinPad';
import { Notice, QuietButton, Sheet } from './ui';

interface FingerprintSetupProps {
  user: UserProfile;
  onDone: (snapshot: WorkspaceSnapshot, message: string) => void;
  onClose: () => void;
}

/** Turns fingerprint on for this phone: the PIN first, then the phone's own fingerprint window. */
export const FingerprintSetup: React.FC<FingerprintSetupProps> = ({ user, onDone, onClose }) => {
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [step, setStep] = useState<'pin' | 'checking' | 'finger'>('pin');

  const turnOn = async (typed: string) => {
    setPinError(null);
    setStep('checking');
    try {
      await api.verifyPin(typed);
    } catch (err) {
      setPin('');
      setStep('pin');
      setPinError(err instanceof Error ? err.message : 'That did not work. Please try again.');
      return;
    }
    setStep('finger');
    try {
      onDone(await turnOnFingerprint(user.handle), 'Fingerprint is on for this phone');
      onClose();
    } catch (err) {
      if (err instanceof FingerprintError && err.problem === 'cancelled') return onClose();
      setProblem(err instanceof Error ? err.message : 'Fingerprint was not turned on. Please try again.');
    }
  };

  return (
    <Sheet title="Open with your fingerprint" onClose={onClose}>
      {step === 'finger' ? (
        problem ? (
          <div className="space-y-4">
            <Notice tone="bad">{problem}</Notice>
            <QuietButton onClick={onClose}>Close</QuietButton>
          </div>
        ) : (
          <p role="status" className="py-10 text-center text-lg text-ink">
            Touch your phone&apos;s fingerprint reader
          </p>
        )
      ) : (
        <PinPad
          value={pin}
          onChange={(next) => {
            setPin(next);
            setPinError(null);
          }}
          onComplete={(typed) => void turnOn(typed)}
          length={APP_LOCK_CONFIG.pinLength}
          disabled={step === 'checking'}
          error={pinError}
          label={step === 'checking' ? 'One moment…' : 'Enter your PIN first'}
        />
      )}
    </Sheet>
  );
};
