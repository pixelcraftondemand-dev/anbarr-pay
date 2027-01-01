import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatSLE, setAuthToken } from '../lib/api';
import {
  captureBiometricAssertion,
  isPlatformBiometricsSupported,
  signInWithDeviceBiometric,
} from '../lib/webauthn';
import { APP_LOCK_CONFIG } from '../config/appLockConfig';
import { WorkspaceSnapshot } from '../types';
import { PinPad } from './PinPad';

export type SecurityChallengeContext =
  | {
      mode: 'unlock';
      identifier: string;
      displayName: string;
      biometricsEnrolled: boolean;
      onVerified: (snapshot: WorkspaceSnapshot) => void;
      onFallbackPassword?: () => void;
    }
  | {
      mode: 'pin-signin';
      identifier: string;
      displayName?: string;
      onVerified: (snapshot: WorkspaceSnapshot) => void;
      onFallbackPassword?: () => void;
    }
  | {
      mode: 'gateway-pay';
      identifier: string;
      displayName: string;
      biometricsEnrolled: boolean;
      sessionId: string;
      merchantName: string;
      amount: number;
      onAuthorized: (scaToken: string) => Promise<void> | void;
    }
  | {
      mode: 'action-sca';
      identifier: string;
      displayName: string;
      biometricsEnrolled: boolean;
      action: 'transfer' | 'withdraw' | 'card_reveal' | 'key_manage';
      target?: string;
      amount?: number;
      title: string;
      subtitle: string;
      onAuthorized: (scaToken: string) => Promise<void> | void;
    };

interface SecurityChallengeModalProps {
  open: boolean;
  context: SecurityChallengeContext | null;
  onClose: () => void;
}

function getInitials(label: string): string {
  const clean = label.replace(/^@/, '').trim();
  if (!clean) return 'AP';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export const SecurityChallengeModal: React.FC<SecurityChallengeModalProps> = ({
  open,
  context,
  onClose,
}) => {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [bioListening, setBioListening] = useState(false);
  const [bioSupported, setBioSupported] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bioStatus, setBioStatus] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const resolvedRef = useRef(false);
  // Callers pass a new onClose each time they redraw. Reading it from here keeps a redraw behind
  // this box from wiping the digits already typed, or restarting the fingerprint check.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const stopBiometricListener = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setBioListening(false);
  }, []);

  const startBiometricListener = useCallback(async () => {
    if (!open || !context || resolvedRef.current) return;
    if (context.mode !== 'pin-signin' && !context.biometricsEnrolled) return;
    if (!context.identifier.trim()) return;

    const supported = await isPlatformBiometricsSupported();
    setBioSupported(supported);
    if (!supported || resolvedRef.current) return;

    stopBiometricListener();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setBioListening(true);
    setBioStatus(`Touch sensor to verify, or enter your ${APP_LOCK_CONFIG.pinLength}-digit PIN`);

    try {
      if (context.mode === 'gateway-pay') {
        const assertion = await captureBiometricAssertion(context.identifier, controller.signal);
        if (controller.signal.aborted || resolvedRef.current) return;
        setBusy(true);
        const sca = await api.authorizeGatewaySession(context.sessionId, {
          method: 'biometric',
          ...assertion,
        });
        resolvedRef.current = true;
        await context.onAuthorized(sca.scaToken);
        onCloseRef.current();
      } else if (context.mode === 'action-sca') {
        const assertion = await captureBiometricAssertion(context.identifier, controller.signal);
        if (controller.signal.aborted || resolvedRef.current) return;
        setBusy(true);
        const sca = await api.authorizeScaAction({
          action: context.action,
          target: context.target,
          amount: context.amount,
          method: 'biometric',
          ...assertion,
        });
        resolvedRef.current = true;
        await context.onAuthorized(sca.scaToken);
        onCloseRef.current();
      } else {
        const res = await signInWithDeviceBiometric(context.identifier, controller.signal);
        if (controller.signal.aborted || resolvedRef.current) return;
        resolvedRef.current = true;
        setAuthToken(res.token);
        context.onVerified(res.snapshot);
        onCloseRef.current();
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      const msg = err instanceof Error ? err.message : '';
      if (msg.toLowerCase().includes('no biometric passkey')) {
        setBioStatus(`No fingerprint passkey enrolled yet — use your ${APP_LOCK_CONFIG.pinLength}-digit PIN`);
      } else if (msg) {
        setBioStatus(`Fingerprint paused — enter your ${APP_LOCK_CONFIG.pinLength}-digit PIN or tap below to retry`);
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setBioListening(false);
      }
      setBusy(false);
    }
  }, [open, context, stopBiometricListener]);

  useEffect(() => {
    if (!open || !context) {
      stopBiometricListener();
      return;
    }
    resolvedRef.current = false;
    setPin('');
    setError(null);
    setBioStatus(null);
    setBusy(false);

    void startBiometricListener();

    return () => {
      stopBiometricListener();
    };
  }, [open, context, startBiometricListener, stopBiometricListener]);

  const handlePinChange = (next: string) => {
    setPin(next);
    if (error) setError(null);
    if (next.length > 0 && bioListening) {
      stopBiometricListener();
      setBioStatus(`Verifying with your ${APP_LOCK_CONFIG.pinLength}-digit PIN`);
    }
  };

  const handlePinComplete = async (completedPin: string) => {
    if (!context || resolvedRef.current) return;
    stopBiometricListener();
    setError(null);
    setBusy(true);
    try {
      if (context.mode === 'unlock') {
        const res = await api.verifyPin(completedPin);
        resolvedRef.current = true;
        context.onVerified(res.snapshot);
        onClose();
      } else if (context.mode === 'pin-signin') {
        const res = await api.loginWithPin({
          identifier: context.identifier,
          pin: completedPin,
        });
        resolvedRef.current = true;
        setAuthToken(res.token);
        context.onVerified(res.snapshot);
        onClose();
      } else if (context.mode === 'action-sca') {
        const sca = await api.authorizeScaAction({
          action: context.action,
          target: context.target,
          amount: context.amount,
          method: 'pin',
          pin: completedPin,
        });
        resolvedRef.current = true;
        await context.onAuthorized(sca.scaToken);
        onClose();
      } else {
        const sca = await api.authorizeGatewaySession(context.sessionId, {
          method: 'pin',
          pin: completedPin,
        });
        resolvedRef.current = true;
        await context.onAuthorized(sca.scaToken);
        onClose();
      }
    } catch (err) {
      setPin('');
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setBusy(false);
    }
  };

  if (!open || !context) return null;

  const showBioAction =
    bioSupported && (context.mode === 'pin-signin' || context.biometricsEnrolled);
  const avatarLabel = context.displayName || context.identifier;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Confirm with your PIN"
    >
      <div className="w-full max-w-md bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden">
        {/* Bottom-sheet grab handle on mobile */}
        <div className="sm:hidden pt-3 pb-1 flex justify-center">
          <div className="w-10 h-1 rounded-full bg-border-strong" aria-hidden="true" />
        </div>

        {/* Context & Anti-Phishing Identity Header */}
        <div className="px-6 pt-4 sm:pt-6 pb-4 border-b border-border flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-11 h-11 rounded-full bg-coral text-on-coral font-display text-sm font-bold flex items-center justify-center shrink-0">
              {getInitials(avatarLabel)}
            </span>
            <div className="min-w-0">
              {context.mode === 'gateway-pay' ? (
                <>
                  <h2 className="font-display text-base font-bold text-ink truncate">
                    Confirm {formatSLE(context.amount)}
                  </h2>
                  <p className="text-xs text-ink-muted truncate">
                    Pay {context.merchantName} · {context.displayName}
                  </p>
                </>
              ) : context.mode === 'action-sca' ? (
                <>
                  <h2 className="font-display text-base font-bold text-ink truncate">
                    {context.title}
                  </h2>
                  <p className="text-xs text-ink-muted truncate">
                    {context.subtitle}
                  </p>
                </>
              ) : (
                <>
                  <h2 className="font-display text-base font-bold text-ink truncate">
                    {context.displayName || 'Confirm your identity'}
                  </h2>
                  <p className="text-xs font-mono text-ink-muted truncate">
                    {context.identifier}
                  </p>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            aria-label="Close"
            onClick={() => {
              stopBiometricListener();
              onClose();
            }}
            className="w-10 h-10 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted cursor-pointer shrink-0"
          >
            <span className="material-symbols-outlined text-[19px]">close</span>
          </button>
        </div>

        <div className="p-6 space-y-5">
          {/* Biometric Sensor Status Row (Clean hairline separation, zero clutter) */}
          {showBioAction && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setError(null);
                void startBiometricListener();
              }}
              className={`w-full px-4 py-3 rounded-2xl border flex items-center justify-between gap-3 text-left transition-colors cursor-pointer disabled:opacity-50 ${
                bioListening
                  ? 'border-primary/40 bg-primary-soft/65'
                  : 'border-border bg-surface hover:bg-surface-muted'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span
                  className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                    bioListening
                      ? 'bg-primary text-on-primary'
                      : 'bg-primary-soft text-primary'
                  }`}
                >
                  <span className="material-symbols-outlined text-[21px]">fingerprint</span>
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-ink truncate">
                    {bioListening ? 'Listening for fingerprint...' : 'Scan fingerprint'}
                  </div>
                  <div className="text-[11px] text-ink-muted truncate">
                    {bioStatus || 'Faster than typing your PIN'}
                  </div>
                </div>
              </div>
              <span className="text-xs font-semibold text-primary shrink-0 whitespace-nowrap">
                {bioListening ? 'Active' : 'Retry'}
              </span>
            </button>
          )}

          {error && (
            <div
              role="alert"
              className="px-3.5 py-2.5 rounded-2xl bg-danger-soft border border-danger/25 text-xs text-danger font-medium flex items-center gap-2"
            >
              <span className="material-symbols-outlined text-[17px] shrink-0">error</span>
              <span>{error}</span>
            </div>
          )}

          <PinPad
            value={pin}
            onChange={handlePinChange}
            onComplete={handlePinComplete}
            length={APP_LOCK_CONFIG.pinLength}
            disabled={busy}
            error={Boolean(error)}
            label={busy ? 'Checking…' : `Enter your ${APP_LOCK_CONFIG.pinLength}-digit PIN`}
            showBiometricKey={showBioAction}
            onBiometricPress={() => {
              setError(null);
              void startBiometricListener();
            }}
            biometricLoading={bioListening}
          />

          {context.mode !== 'gateway-pay' && context.mode !== 'action-sca' && context.onFallbackPassword && (
          <div className="pt-2 border-t border-border flex items-center justify-end gap-3 text-[11px] text-ink-subtle">
            {(
              <button
                type="button"
                onClick={() => {
                  stopBiometricListener();
                  onClose();
                  context.onFallbackPassword?.();
                }}
                className="font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap"
              >
                Use password
              </button>
            )}
          </div>
          )}
        </div>
      </div>
    </div>
  );
};
