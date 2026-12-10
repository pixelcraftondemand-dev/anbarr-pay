import { useCallback, useEffect, useRef, useState } from 'react';
import { APP_LOCK_CONFIG, PinLength } from '../config/appLockConfig';
import { api, setAuthToken } from '../lib/api';
import {
  authenticateWithBiometrics,
  checkBiometricAvailability,
} from '../lib/biometrics';
import {
  clearLockoutState,
  hashPinDigest,
  loadLockoutState,
  loadUserPinDigest,
  saveLockoutState,
  saveUserPinDigest,
  validatePinStrength,
  verifyPinDigest,
} from '../lib/pinCrypto';
import { WorkspaceSnapshot } from '../types';

export type LockFlowMode =
  | 'unlock'
  | 'setup-create'
  | 'setup-confirm'
  | 'change-current'
  | 'change-new'
  | 'change-confirm';

export type LockVisualStatus = 'idle' | 'error' | 'success';

interface UseAppLockOptions {
  userId: string;
  userHandle: string;
  biometricsEnabled: boolean;
  hasActiveSession?: boolean;
  initialMode: LockFlowMode;
  pinLength?: PinLength;
  resetToken?: string | null;
  /** Account password, already checked, that authorises replacing a forgotten PIN. */
  accountPassword?: string;
  onUnlockSuccess: (snapshot?: WorkspaceSnapshot) => void;
  onSetupSuccess: (snapshot: WorkspaceSnapshot) => void;
  onRequireFullLogin: () => void;
}

function triggerVibration(pattern: number | number[]): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(pattern);
    } catch {
      // Ignore on unsupported browsers
    }
  }
}

export function formatLockoutCountdown(secondsRemaining: number): string {
  const safe = Math.max(0, Math.ceil(secondsRemaining));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function useAppLock({
  userId,
  userHandle,
  biometricsEnabled,
  hasActiveSession = true,
  initialMode,
  pinLength = APP_LOCK_CONFIG.pinLength,
  resetToken = null,
  accountPassword = '',
  onUnlockSuccess,
  onSetupSuccess,
  onRequireFullLogin,
}: UseAppLockOptions) {
  const [mode, setMode] = useState<LockFlowMode>(initialMode);
  const [digits, setDigits] = useState('');
  const [firstPinDraft, setFirstPinDraft] = useState('');
  const [verifiedCurrentPin, setVerifiedCurrentPin] = useState('');

  const [persistedLockout, setPersistedLockout] = useState(() => loadLockoutState(userId));
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [visualStatus, setVisualStatus] = useState<LockVisualStatus>('idle');
  const [shakeTrigger, setShakeTrigger] = useState(0);
  const [busy, setBusy] = useState(false);

  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometricPrompting, setBiometricPrompting] = useState(false);
  const [biometricFailures, setBiometricFailures] = useState(0);
  const [accountNotFound, setAccountNotFound] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  const verifyingRef = useRef(false);
  const biometricAbortRef = useRef<AbortController | null>(null);
  const autoPromptedRef = useRef(false);

  const lockoutRemainingSeconds =
    persistedLockout.lockoutUntil && persistedLockout.lockoutUntil > nowMs
      ? Math.ceil((persistedLockout.lockoutUntil - nowMs) / 1000)
      : 0;
  // Wrong-PIN limits guard the old PIN; they must not block choosing a new one after a reset.
  const checksExistingPin = mode === 'unlock' || mode === 'change-current';
  const isLockedOut = checksExistingPin && lockoutRemainingSeconds > 0;
  const requiresFullLogin =
    checksExistingPin && persistedLockout.totalFailures >= APP_LOCK_CONFIG.maxTotalFailures;

  // Sync initialMode when parent switches between unlock and setup-create (e.g., after OTP reset)
  useEffect(() => {
    setMode(initialMode);
    setDigits('');
    setFirstPinDraft('');
    setVerifiedCurrentPin('');
    setError(null);
    setVisualStatus('idle');
  }, [initialMode]);

  useEffect(() => {
    setPersistedLockout(loadLockoutState(userId));
    autoPromptedRef.current = false;
    setBiometricFailures(0);
    setAccountNotFound(false);
  }, [userId]);

  useEffect(() => {
    let active = true;
    checkBiometricAvailability().then((supported) => {
      if (active) setBiometricAvailable(supported);
    });
    return () => {
      active = false;
    };
  }, []);

  // Countdown tick while locked out
  useEffect(() => {
    if (!persistedLockout.lockoutUntil) return;
    const id = window.setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (persistedLockout.lockoutUntil && current >= persistedLockout.lockoutUntil) {
        const nextState = { ...persistedLockout, lockoutUntil: null, failedAttempts: 0 };
        setPersistedLockout(nextState);
        saveLockoutState(userId, nextState);
        setError(null);
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [persistedLockout, userId]);

  const cancelBiometrics = useCallback(() => {
    if (biometricAbortRef.current) {
      biometricAbortRef.current.abort();
      biometricAbortRef.current = null;
    }
    setBiometricPrompting(false);
  }, []);

  const triggerBiometrics = useCallback(async () => {
    if (
      mode !== 'unlock' ||
      !biometricsEnabled ||
      !biometricAvailable ||
      isLockedOut ||
      requiresFullLogin ||
      busy ||
      verifyingRef.current
    ) {
      return;
    }

    cancelBiometrics();
    const controller = new AbortController();
    biometricAbortRef.current = controller;
    setBiometricPrompting(true);
    setError(null);

    try {
      const result = await authenticateWithBiometrics({
        identifier: userHandle,
        hasServerCredential: true,
        hasActiveSession,
        signal: controller.signal,
      });

      if (controller.signal.aborted) return;

      if (result.status === 'verified') {
        clearLockoutState(userId);
        setPersistedLockout({ failedAttempts: 0, totalFailures: 0, lockoutTier: 0, lockoutUntil: null });
        setVisualStatus('success');
        setLiveAnnouncement('Unlocked');
        window.setTimeout(() => {
          onUnlockSuccess(result.snapshot);
        }, APP_LOCK_CONFIG.unlockFadeOutMs);
        return;
      }

      if (result.status === 'cancelled' || result.status === 'failed') {
        setBiometricFailures((prev) => prev + 1);
        setError(result.reason);
        setLiveAnnouncement(result.reason);
      }
    } finally {
      if (biometricAbortRef.current === controller) {
        biometricAbortRef.current = null;
        setBiometricPrompting(false);
      }
    }
  }, [
    mode,
    biometricsEnabled,
    biometricAvailable,
    isLockedOut,
    requiresFullLogin,
    busy,
    cancelBiometrics,
    userHandle,
    hasActiveSession,
    userId,
    onUnlockSuccess,
  ]);

  // Auto-trigger biometrics once on load after 400ms when enabled & under 3 failures
  useEffect(() => {
    if (
      mode !== 'unlock' ||
      !biometricsEnabled ||
      !biometricAvailable ||
      isLockedOut ||
      requiresFullLogin ||
      autoPromptedRef.current ||
      biometricFailures >= APP_LOCK_CONFIG.maxBiometricAutoFailures
    ) {
      return;
    }

    autoPromptedRef.current = true;
    const timer = window.setTimeout(() => {
      void triggerBiometrics();
    }, APP_LOCK_CONFIG.biometricAutoPromptDelayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    mode,
    biometricsEnabled,
    biometricAvailable,
    isLockedOut,
    requiresFullLogin,
    biometricFailures,
    triggerBiometrics,
  ]);

  useEffect(() => () => cancelBiometrics(), [cancelBiometrics]);

  const recordFailure = useCallback(
    (serverMessage?: string) => {
      const nextInTier = persistedLockout.failedAttempts + 1;
      const nextTotal = persistedLockout.totalFailures + 1;
      let nextTier = persistedLockout.lockoutTier;
      let lockoutUntil: number | null = null;
      let nextInTierReset = nextInTier;

      if (nextTotal >= APP_LOCK_CONFIG.maxTotalFailures) {
        const nextState: PersistedLockoutStateShape = {
          failedAttempts: 0,
          totalFailures: nextTotal,
          lockoutTier: nextTier,
          lockoutUntil: null,
        };
        setPersistedLockout(nextState);
        saveLockoutState(userId, nextState);
        const msg = 'Too many failed attempts. Sign in with email and password.';
        setError(msg);
        setLiveAnnouncement(msg);
        setVisualStatus('error');
        setShakeTrigger((c) => c + 1);
        triggerVibration(APP_LOCK_CONFIG.hapticErrorPattern);
        window.setTimeout(() => {
          setDigits('');
          setVisualStatus('idle');
          onRequireFullLogin();
        }, APP_LOCK_CONFIG.wrongPinShakeMs);
        return;
      }

      if (nextInTier >= APP_LOCK_CONFIG.attemptsPerLockout) {
        const tierIndex = Math.min(nextTier, APP_LOCK_CONFIG.lockoutDurationsSeconds.length - 1);
        const lockSecs = APP_LOCK_CONFIG.lockoutDurationsSeconds[tierIndex];
        lockoutUntil = Date.now() + lockSecs * 1000;
        nextTier += 1;
        nextInTierReset = 0;
        setNowMs(Date.now());
      }

      const nextState = {
        failedAttempts: nextInTierReset,
        totalFailures: nextTotal,
        lockoutTier: nextTier,
        lockoutUntil,
      };
      setPersistedLockout(nextState);
      saveLockoutState(userId, nextState);

      const remainingInTier = APP_LOCK_CONFIG.attemptsPerLockout - nextInTier;
      const errText = lockoutUntil
        ? `Too many incorrect attempts. Try again in ${formatLockoutCountdown(Math.ceil((lockoutUntil - Date.now()) / 1000))}.`
        : serverMessage ||
          `Incorrect PIN. ${remainingInTier} ${remainingInTier === 1 ? 'attempt' : 'attempts'} left.`;

      setError(errText);
      setLiveAnnouncement(errText);
      setVisualStatus('error');
      setShakeTrigger((c) => c + 1);
      triggerVibration(APP_LOCK_CONFIG.hapticErrorPattern);

      window.setTimeout(() => {
        setDigits('');
        setVisualStatus('idle');
      }, APP_LOCK_CONFIG.wrongPinShakeMs);
    },
    [persistedLockout, userId, onRequireFullLogin],
  );

  const verifyOrSubmitPin = useCallback(
    async (completedPin: string) => {
      if (verifyingRef.current) return;
      verifyingRef.current = true;
      cancelBiometrics();
      setBusy(true);
      setError(null);

      try {
        if (mode === 'setup-create' || mode === 'change-new') {
          const weakError = validatePinStrength(completedPin, pinLength);
          if (weakError) {
            setError(weakError);
            setLiveAnnouncement(weakError);
            setVisualStatus('error');
            setShakeTrigger((c) => c + 1);
            triggerVibration(APP_LOCK_CONFIG.hapticErrorPattern);
            window.setTimeout(() => {
              setDigits('');
              setVisualStatus('idle');
            }, APP_LOCK_CONFIG.wrongPinShakeMs);
            return;
          }
          setFirstPinDraft(completedPin);
          setDigits('');
          setMode(mode === 'setup-create' ? 'setup-confirm' : 'change-confirm');
          setLiveAnnouncement('Confirm your PIN');
          return;
        }

        if (mode === 'setup-confirm' || mode === 'change-confirm') {
          if (completedPin !== firstPinDraft) {
            const mismatch = 'PINs do not match. Try again.';
            setError(mismatch);
            setLiveAnnouncement(mismatch);
            setVisualStatus('error');
            setShakeTrigger((c) => c + 1);
            triggerVibration(APP_LOCK_CONFIG.hapticErrorPattern);
            window.setTimeout(() => {
              setDigits('');
              setVisualStatus('idle');
            }, APP_LOCK_CONFIG.wrongPinShakeMs);
            return;
          }

          const res = await api.setPin({
            pin: completedPin,
            currentPin: mode === 'change-confirm' ? verifiedCurrentPin : undefined,
            resetToken: resetToken || undefined,
            password: accountPassword || undefined,
          });
          // A code-based reset ends the old session and answers with a new one.
          if (res.token) setAuthToken(res.token);
          const digest = await hashPinDigest(completedPin);
          saveUserPinDigest(userId, digest);
          clearLockoutState(userId);
          setPersistedLockout({ failedAttempts: 0, totalFailures: 0, lockoutTier: 0, lockoutUntil: null });
          setVisualStatus('success');
          setLiveAnnouncement('PIN saved');
          window.setTimeout(() => {
            onSetupSuccess(res.snapshot);
          }, APP_LOCK_CONFIG.unlockFadeOutMs);
          return;
        }

        if (mode === 'change-current' || mode === 'unlock') {
          const localDigest = loadUserPinDigest(userId);
          let localMatched = false;

          if (localDigest && localDigest.pinLength === completedPin.length) {
            localMatched = await verifyPinDigest(completedPin, localDigest);
          }

          // Always verify with server session when available, or authenticate a fresh session via loginWithPin.
          try {
            let unlockedSnapshot: WorkspaceSnapshot;
            if (hasActiveSession) {
              const res = await api.verifyPin(completedPin);
              unlockedSnapshot = res.snapshot;
            } else {
              const res = await api.loginWithPin({
                identifier: userHandle,
                pin: completedPin,
              });
              setAuthToken(res.token);
              unlockedSnapshot = res.snapshot;
            }
            if (!localDigest || !localMatched) {
              const digest = await hashPinDigest(completedPin);
              saveUserPinDigest(userId, digest);
            }
            clearLockoutState(userId);
            setPersistedLockout({ failedAttempts: 0, totalFailures: 0, lockoutTier: 0, lockoutUntil: null });

            if (mode === 'change-current') {
              setVerifiedCurrentPin(completedPin);
              setDigits('');
              setMode('change-new');
              setLiveAnnouncement('Enter your new PIN');
            } else {
              setVisualStatus('success');
              setLiveAnnouncement('Unlocked');
              window.setTimeout(() => {
                onUnlockSuccess(unlockedSnapshot);
              }, APP_LOCK_CONFIG.unlockFadeOutMs);
            }
          } catch (err) {
            const rawMsg = err instanceof Error ? err.message : '';
            if (rawMsg.toLowerCase().includes('account not found')) {
              const notFoundMsg = 'Account not found. Check your handle or register first.';
              setAccountNotFound(true);
              setError(notFoundMsg);
              setLiveAnnouncement(notFoundMsg);
              setVisualStatus('error');
              setShakeTrigger((c) => c + 1);
              triggerVibration(APP_LOCK_CONFIG.hapticErrorPattern);
              window.setTimeout(() => {
                setDigits('');
                setVisualStatus('idle');
              }, APP_LOCK_CONFIG.wrongPinShakeMs);
              return;
            }
            // If offline and PBKDF2 local digest verified cleanly, allow unlock in offline PWA mode
            if (localMatched && typeof navigator !== 'undefined' && !navigator.onLine) {
              clearLockoutState(userId);
              setPersistedLockout({ failedAttempts: 0, totalFailures: 0, lockoutTier: 0, lockoutUntil: null });
              if (mode === 'change-current') {
                setError('Reconnect to change your PIN.');
              } else {
                setVisualStatus('success');
                setLiveAnnouncement('Unlocked');
                window.setTimeout(() => {
                  onUnlockSuccess();
                }, APP_LOCK_CONFIG.unlockFadeOutMs);
              }
              return;
            }
            recordFailure();
          }
        }
      } finally {
        setBusy(false);
        verifyingRef.current = false;
      }
    },
    [
      mode,
      pinLength,
      firstPinDraft,
      verifiedCurrentPin,
      resetToken,
      accountPassword,
      userId,
      userHandle,
      hasActiveSession,
      cancelBiometrics,
      onSetupSuccess,
      onUnlockSuccess,
      onRequireFullLogin,
      recordFailure,
    ],
  );

  const appendDigit = useCallback(
    (digit: string) => {
      if (isLockedOut || requiresFullLogin || busy || visualStatus !== 'idle') return;
      if (!/^\d$/.test(digit) || digits.length >= pinLength) return;

      triggerVibration(APP_LOCK_CONFIG.hapticTapMs);
      setError(null);
      const next = digits + digit;
      setDigits(next);
      setLiveAnnouncement(`${next.length} of ${pinLength} digits entered`);

      if (next.length === pinLength) {
        void verifyOrSubmitPin(next);
      }
    },
    [isLockedOut, requiresFullLogin, busy, visualStatus, digits, pinLength, verifyOrSubmitPin],
  );

  const backspace = useCallback(() => {
    if (isLockedOut || requiresFullLogin || busy || visualStatus !== 'idle' || digits.length === 0) {
      return;
    }
    triggerVibration(APP_LOCK_CONFIG.hapticTapMs);
    const next = digits.slice(0, -1);
    setDigits(next);
    setLiveAnnouncement(`${next.length} of ${pinLength} digits entered`);
  }, [isLockedOut, requiresFullLogin, busy, visualStatus, digits, pinLength]);

  const clearDigits = useCallback(() => {
    if (isLockedOut || requiresFullLogin || busy || digits.length === 0) return;
    triggerVibration(APP_LOCK_CONFIG.hapticTapMs);
    setDigits('');
    setLiveAnnouncement(`0 of ${pinLength} digits entered`);
  }, [isLockedOut, requiresFullLogin, busy, digits.length, pinLength]);

  const restartSetupCreate = useCallback(() => {
    setDigits('');
    setFirstPinDraft('');
    setError(null);
    setVisualStatus('idle');
    setMode(mode === 'change-confirm' ? 'change-new' : 'setup-create');
  }, [mode]);

  return {
    mode,
    digits,
    pinLength,
    visualStatus,
    shakeTrigger,
    error,
    busy,
    isLockedOut,
    lockoutRemainingSeconds,
    requiresFullLogin,
    failedAttempts: persistedLockout.failedAttempts,
    totalFailures: persistedLockout.totalFailures,
    biometricAvailable: mode === 'unlock' && biometricsEnabled && biometricAvailable,
    biometricPrompting,
    accountNotFound,
    liveAnnouncement,
    appendDigit,
    backspace,
    clearDigits,
    triggerBiometrics,
    restartSetupCreate,
  };
}

type PersistedLockoutStateShape = {
  failedAttempts: number;
  totalFailures: number;
  lockoutTier: number;
  lockoutUntil: number | null;
};
