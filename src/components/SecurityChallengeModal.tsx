import React, { useCallback, useEffect, useRef, useState } from 'react';
import { APP_LOCK_CONFIG } from '../config/appLockConfig';
import { api, formatSLE, type ScaAction } from '../lib/api';
import { savedFingerprint } from '../lib/deviceFingerprint';
import { askFingerprint, FingerprintError, phoneHasFingerprint, type FingerprintAnswer } from '../lib/webauthn';
import { PinPad } from './PinPad';

interface ChallengeBase {
  identifier: string;
  displayName: string;
  /** Fingerprint is on for this account on some phone (savedFingerprint says whether it is this one). */
  biometricsEnrolled: boolean;
  onAuthorized: (scaToken: string) => Promise<void> | void;
}

export type SecurityChallengeContext =
  | (ChallengeBase & {
      mode: 'gateway-pay';
      sessionId: string;
      merchantName: string;
      amount: number;
    })
  | (ChallengeBase & {
      mode: 'action-sca';
      action: ScaAction;
      target?: string;
      amount?: number;
      title: string;
      subtitle: string;
    });

interface SecurityChallengeModalProps {
  open: boolean;
  context: SecurityChallengeContext | null;
  onClose: () => void;
}

/** Asks for the PIN or fingerprint before money moves. It shows what is being agreed to, and nothing else. */
export const SecurityChallengeModal: React.FC<SecurityChallengeModalProps> = ({ open, context, onClose }) => {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [fingerOpen, setFingerOpen] = useState(false);
  const [phoneCan, setPhoneCan] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const finger = useRef<AbortController | null>(null);
  const done = useRef(false);
  const close = useRef(onClose);
  close.current = onClose;

  const stopFinger = useCallback(() => {
    finger.current?.abort();
    finger.current = null;
    setFingerOpen(false);
  }, []);

  const authorize = useCallback(
    async (proof: { method: 'pin'; pin: string } | ({ method: 'biometric' } & FingerprintAnswer)) => {
      if (!context) return;
      const { scaToken } =
        context.mode === 'gateway-pay'
          ? await api.authorizeGatewaySession(context.sessionId, proof)
          : await api.authorizeScaAction({
              action: context.action,
              target: context.target,
              amount: context.amount,
              ...proof,
            });
      done.current = true;
      await context.onAuthorized(scaToken);
      close.current();
    },
    [context],
  );

  const readFinger = useCallback(async () => {
    if (!context || done.current || finger.current) return;
    const controller = new AbortController();
    finger.current = controller;
    setFingerOpen(true);
    setError(null);
    try {
      const answer = await askFingerprint(context.identifier, controller.signal);
      if (controller.signal.aborted || done.current) return;
      setBusy(true);
      await authorize({ method: 'biometric', ...answer });
    } catch (err) {
      // Closing the phone's window is a choice: the PIN is right here.
      if (controller.signal.aborted || (err instanceof FingerprintError && err.problem === 'cancelled')) return;
      setError(err instanceof Error && err.message ? err.message : 'We could not confirm your fingerprint. Use your PIN.');
    } finally {
      if (finger.current === controller) {
        finger.current = null;
        setFingerOpen(false);
      }
      setBusy(false);
    }
  }, [authorize, context]);

  useEffect(() => {
    if (!open || !context) return;
    done.current = false;
    setPin('');
    setError(null);
    setBusy(false);
    let gone = false;
    void phoneHasFingerprint().then((can) => {
      if (gone) return;
      setPhoneCan(can);
      if (can && savedFingerprint(context.identifier)) void readFinger();
    });
    return () => {
      gone = true;
      stopFinger();
    };
  }, [open, context, readFinger, stopFinger]);

  if (!open || !context) return null;

  const confirmPin = async (typed: string) => {
    if (done.current) return;
    stopFinger();
    setError(null);
    setBusy(true);
    try {
      await authorize({ method: 'pin', pin: typed });
    } catch (err) {
      setPin('');
      setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const isShop = context.mode === 'gateway-pay';
  const title = isShop ? `Pay ${context.merchantName}` : context.title;
  const detail = isShop ? null : context.subtitle;
  const offerFinger = phoneCan && (savedFingerprint(context.identifier) !== null || context.biometricsEnrolled);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-title"
    >
      <div className="relative w-full max-w-md max-h-[100dvh] overflow-y-auto bg-surface-card rounded-t-3xl sm:rounded-3xl px-6 pt-6 pb-safe sm:pb-6 shadow-2xl">
        <button
          type="button"
          aria-label="Close"
          disabled={busy}
          onClick={() => {
            stopFinger();
            onClose();
          }}
          className="absolute right-3 top-3 w-11 h-11 rounded-full flex items-center justify-center text-ink-muted hover:bg-surface-muted cursor-pointer disabled:opacity-40"
        >
          <span className="material-symbols-outlined text-[22px]" aria-hidden="true">close</span>
        </button>

        <div className="text-center px-8">
          <h2 id="confirm-title" className="font-display text-lg font-semibold text-ink">
            {title}
          </h2>
          {context.amount !== undefined && context.amount > 0 && (
            <div className="mt-1 font-display text-3xl font-bold text-ink tabular-nums">{formatSLE(context.amount)}</div>
          )}
          {detail && <p className="mt-1 text-sm text-ink-muted">{detail}</p>}
        </div>

        <div className="mt-5 pb-4">
          <PinPad
            value={pin}
            onChange={(next) => {
              setPin(next);
              setError(null);
              if (next && fingerOpen) stopFinger();
            }}
            onComplete={(typed) => void confirmPin(typed)}
            length={APP_LOCK_CONFIG.pinLength}
            disabled={busy}
            error={error}
            label={busy ? 'One moment…' : offerFinger ? 'Enter your PIN or use your fingerprint' : 'Enter your PIN to confirm'}
            onFingerprint={offerFinger ? () => void readFinger() : undefined}
            fingerprintOpen={fingerOpen}
          />
        </div>
      </div>
    </div>
  );
};
