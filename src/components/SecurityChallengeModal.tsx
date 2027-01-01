import React, { useCallback, useEffect, useRef, useState } from 'react';
import { APP_LOCK_CONFIG } from '../config/appLockConfig';
import { api, formatSLE, getAuthToken, setAuthToken, type Proof, type ScaAction } from '../lib/api';
import { useBackSteps } from '../lib/backButton';
import { savedFingerprint } from '../lib/deviceFingerprint';
import { askFingerprint, FingerprintError, phoneHasFingerprint } from '../lib/webauthn';
import type { WorkspaceSnapshot } from '../types';
import { PinPad } from './PinPad';
import { Icon } from './ui';

interface ChallengeBase {
  identifier: string;
  displayName: string;
  /** Fingerprint is on for this account on some phone (savedFingerprint says whether it is this one). */
  biometricsEnrolled: boolean;
  /** `wallet` comes along when the PIN also signed the person in. */
  onAuthorized: (scaToken: string, wallet?: WorkspaceSnapshot) => Promise<void> | void;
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

/** What the PIN or fingerprint was given for, told to the server. */
async function agree(context: SecurityChallengeContext, proof: Proof): Promise<{ scaToken: string; wallet?: WorkspaceSnapshot }> {
  if (context.mode === 'action-sca') {
    return api.authorizeScaAction({ action: context.action, target: context.target, amount: context.amount, ...proof });
  }
  if (getAuthToken()) return api.authorizeGatewaySession(context.sessionId, proof);
  // A shop's checkout on a phone that knows the person: the same PIN signs them in.
  const { scaToken, token, snapshot } = await api.signInToPay(context.sessionId, context.identifier, proof);
  setAuthToken(token);
  return { scaToken, wallet: snapshot };
}

interface ConfirmPadProps {
  context: SecurityChallengeContext;
  /** What the words above the dots say while nothing is happening. */
  label?: string;
  onBusy?: (busy: boolean) => void;
  /** After everything that waited for the PIN is done. */
  onDone?: () => void;
}

/** The PIN dots and number keys, and the phone's fingerprint window where that is turned on. */
export const ConfirmPad: React.FC<ConfirmPadProps> = ({ context, label, onBusy, onDone }) => {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [fingerOpen, setFingerOpen] = useState(false);
  const [phoneCan, setPhoneCan] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const finger = useRef<AbortController | null>(null);
  const done = useRef(false);
  const latest = useRef({ context, onBusy, onDone });
  latest.current = { context, onBusy, onDone };

  const work = useCallback((on: boolean) => {
    setBusy(on);
    latest.current.onBusy?.(on);
  }, []);

  const stopFinger = useCallback(() => {
    finger.current?.abort();
    finger.current = null;
    setFingerOpen(false);
  }, []);

  const confirm = useCallback(async (proof: Proof) => {
    const { scaToken, wallet } = await agree(latest.current.context, proof);
    done.current = true;
    await latest.current.context.onAuthorized(scaToken, wallet);
    latest.current.onDone?.();
    // Still here: whatever it was for did not work out, so it can be asked again.
    done.current = false;
    setPin('');
  }, []);

  const readFinger = useCallback(async () => {
    if (done.current || finger.current) return;
    const controller = new AbortController();
    finger.current = controller;
    setFingerOpen(true);
    setError(null);
    try {
      const answer = await askFingerprint(latest.current.context.identifier, controller.signal);
      if (controller.signal.aborted || done.current) return;
      work(true);
      await confirm({ method: 'biometric', ...answer });
    } catch (err) {
      // Closing the phone's window is a choice: the PIN is right here.
      if (controller.signal.aborted || (err instanceof FingerprintError && err.problem === 'cancelled')) return;
      setError(err instanceof Error && err.message ? err.message : 'We could not confirm your fingerprint. Use your PIN.');
    } finally {
      if (finger.current === controller) {
        finger.current = null;
        setFingerOpen(false);
      }
      work(false);
    }
  }, [confirm, work]);

  const { identifier } = context;
  useEffect(() => {
    let gone = false;
    // The server wakes up while the PIN is being typed.
    api.wake();
    void phoneHasFingerprint().then((can) => {
      if (gone) return;
      setPhoneCan(can);
      if (can && savedFingerprint(identifier)) void readFinger();
    });
    return () => {
      gone = true;
      stopFinger();
    };
  }, [identifier, readFinger, stopFinger]);

  const confirmPin = async (typed: string) => {
    if (done.current) return;
    stopFinger();
    setError(null);
    work(true);
    try {
      await confirm({ method: 'pin', pin: typed });
    } catch (err) {
      setPin('');
      setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
    } finally {
      work(false);
    }
  };

  const offerFinger = phoneCan && (savedFingerprint(identifier) !== null || context.biometricsEnrolled);
  return (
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
      label={busy ? 'One moment…' : (label ?? (offerFinger ? 'Enter your PIN or use your fingerprint' : 'Enter your PIN'))}
      onFingerprint={offerFinger ? () => void readFinger() : undefined}
      fingerprintOpen={fingerOpen}
    />
  );
};

interface SecurityChallengeModalProps {
  open: boolean;
  context: SecurityChallengeContext | null;
  onClose: () => void;
}

/** Asks for the PIN or fingerprint before money moves. It shows what is being agreed to, and nothing else. */
export const SecurityChallengeModal: React.FC<SecurityChallengeModalProps> = ({ open, context, onClose }) => {
  const [busy, setBusy] = useState(false);
  useBackSteps(open && context ? 1 : 0);
  if (!open || !context) return null;

  const isShop = context.mode === 'gateway-pay';
  const detail = isShop ? null : context.subtitle;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-title"
    >
      <div className="relative w-full max-w-md max-h-[calc(100dvh-env(safe-area-inset-top,0px))] overflow-y-auto bg-surface-card rounded-t-3xl sm:rounded-3xl px-6 pt-6 pb-safe sm:pb-6">
        <button
          type="button"
          aria-label="Close"
          disabled={busy}
          onClick={onClose}
          className="absolute right-3 top-3 w-12 h-12 rounded-full flex items-center justify-center text-ink-muted hover:bg-surface-muted cursor-pointer disabled:opacity-40"
        >
          <Icon name="close" />
        </button>

        <div className="text-center px-8">
          <h2 id="confirm-title" className="font-display text-lg font-semibold text-ink">
            {isShop ? `Pay ${context.merchantName}` : context.title}
          </h2>
          {context.amount !== undefined && context.amount > 0 && (
            <div className="mt-1 font-display text-3xl font-bold text-ink tabular-nums">{formatSLE(context.amount)}</div>
          )}
          {detail && <p className="mt-1 text-[15px] whitespace-pre-line text-ink-muted">{detail}</p>}
        </div>

        <div className="mt-5 pb-4">
          <ConfirmPad context={context} onBusy={setBusy} onDone={onClose} />
        </div>
      </div>
    </div>
  );
};
