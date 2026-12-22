import { useCallback, useEffect, useRef, useState } from 'react';
import { APP_LOCK_CONFIG, PinLength } from '../config/appLockConfig';
import { api, ApiError, NoConnectionError, setAuthToken } from '../lib/api';
import { savedFingerprint } from '../lib/deviceFingerprint';
import {
  clearLockoutState,
  hashPinDigest,
  loadLockoutState,
  loadUserPinDigest,
  PersistedLockoutState,
  saveLockoutState,
  saveUserPinDigest,
  validatePinStrength,
  verifyPinDigest,
} from '../lib/pinCrypto';
import { FingerprintError, phoneHasFingerprint, signInWithFingerprint } from '../lib/webauthn';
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
  onUnlockSuccess: (snapshot: WorkspaceSnapshot) => void;
  /**
   * The wallet is already loaded and this phone recognised the PIN, so it can open at once. The
   * caller confirms the PIN with the server behind the screen.
   */
  onQuickUnlock: (pin: string) => void;
  onSetupSuccess: (snapshot: WorkspaceSnapshot) => void;
  onRequireFullLogin: () => void;
}

const NO_FAILURES: PersistedLockoutState = { failedAttempts: 0, totalFailures: 0, lockoutTier: 0, lockoutUntil: null };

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

/** Remembers the PIN's check on this phone, so the next unlock does not wait for the internet. */
export async function rememberPin(userId: string, pin: string): Promise<void> {
  saveUserPinDigest(userId, await hashPinDigest(pin));
}

/**
 * Checks the PIN with the server: with the open session, or by signing in again when the session
 * has ended (it lasts a week, or until the PIN is changed on another phone).
 */
export async function checkPinWithServer(options: {
  handle: string;
  pin: string;
  hasActiveSession: boolean;
}): Promise<WorkspaceSnapshot> {
  if (options.hasActiveSession) {
    try {
      return (await api.verifyPin(options.pin)).snapshot;
    } catch (err) {
      if (!(err instanceof ApiError) || err.code !== 'signed_out') throw err;
    }
  }
  const res = await api.loginWithPin({ identifier: options.handle, pin: options.pin });
  setAuthToken(res.token);
  return res.snapshot;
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
  onQuickUnlock,
  onSetupSuccess,
  onRequireFullLogin,
}: UseAppLockOptions) {
  const [mode, setMode] = useState<LockFlowMode>(initialMode);
  const [digits, setDigitsState] = useState('');
  const [firstPinDraft, setFirstPinDraft] = useState('');
  const [verifiedCurrentPin, setVerifiedCurrentPin] = useState('');

  const [persistedLockout, setPersistedLockout] = useState(() => loadLockoutState(userId));
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [visualStatus, setVisualStatus] = useState<LockVisualStatus>('idle');
  const [shakeTrigger, setShakeTrigger] = useState(0);
  const [busy, setBusy] = useState(false);

  const [phoneCanCheckFinger, setPhoneCanCheckFinger] = useState(false);
  const [biometricPrompting, setBiometricPrompting] = useState(false);
  const [accountNotFound, setAccountNotFound] = useState(false);
  const [blockedByServer, setBlockedByServer] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  // What was typed so far, readable at once: a quick second tap can come before the screen redraws.
  const digitsRef = useRef('');
  const setDigits = useCallback((next: string) => {
    digitsRef.current = next;
    setDigitsState(next);
  }, []);
  const verifyingRef = useRef(false);
  const fingerAbortRef = useRef<AbortController | null>(null);
  // The screen passes new functions on every redraw; the latest ones are always read from here.
  const callbacks = useRef({ onUnlockSuccess, onQuickUnlock, onSetupSuccess, onRequireFullLogin });
  callbacks.current = { onUnlockSuccess, onQuickUnlock, onSetupSuccess, onRequireFullLogin };

  const lockoutRemainingSeconds =
    persistedLockout.lockoutUntil && persistedLockout.lockoutUntil > nowMs
      ? Math.ceil((persistedLockout.lockoutUntil - nowMs) / 1000)
      : 0;
  // Wrong-PIN limits guard the old PIN; they must not block choosing a new one after a reset.
  const checksExistingPin = mode === 'unlock' || mode === 'change-current';
  const isLockedOut = checksExistingPin && lockoutRemainingSeconds > 0;
  const requiresFullLogin =
    checksExistingPin && (blockedByServer || persistedLockout.totalFailures >= APP_LOCK_CONFIG.maxTotalFailures);

  // Sync initialMode when parent switches between unlock and setup-create (e.g., after OTP reset)
  useEffect(() => {
    setMode(initialMode);
    setDigits('');
    setFirstPinDraft('');
    setVerifiedCurrentPin('');
    setError(null);
    setVisualStatus('idle');
  }, [initialMode, setDigits]);

  useEffect(() => {
    setPersistedLockout(loadLockoutState(userId));
    setAccountNotFound(false);
    setBlockedByServer(false);
  }, [userId]);

  useEffect(() => {
    let active = true;
    void phoneHasFingerprint().then((supported) => {
      if (active) setPhoneCanCheckFinger(supported);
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

  const clearFailures = useCallback(() => {
    clearLockoutState(userId);
    setPersistedLockout(NO_FAILURES);
  }, [userId]);

  /** Red dots, a shake and a short buzz, then ready to type again. */
  const showProblem = useCallback(
    (message: string) => {
      setError(message);
      setLiveAnnouncement(message);
      setVisualStatus('error');
      setShakeTrigger((c) => c + 1);
      triggerVibration(APP_LOCK_CONFIG.hapticErrorPattern);
      window.setTimeout(() => {
        setDigits('');
        setVisualStatus('idle');
      }, APP_LOCK_CONFIG.wrongPinShakeMs);
    },
    [setDigits],
  );

  // ---------------- fingerprint ----------------

  // Shown when this phone has it on, or may have (it was turned on before phones remembered it).
  const turnedOnHere = savedFingerprint(userHandle) !== null;
  const canUseFinger = mode === 'unlock' && phoneCanCheckFinger && (turnedOnHere || biometricsEnabled) && !isLockedOut && !requiresFullLogin;

  const cancelBiometrics = useCallback(() => {
    fingerAbortRef.current?.abort();
    fingerAbortRef.current = null;
    setBiometricPrompting(false);
  }, []);

  const triggerBiometrics = useCallback(
    async (pressed = true) => {
      if (!canUseFinger || verifyingRef.current || fingerAbortRef.current) return;
      const controller = new AbortController();
      fingerAbortRef.current = controller;
      setBiometricPrompting(true);
      setError(null);
      try {
        const res = await signInWithFingerprint(userHandle, controller.signal);
        if (controller.signal.aborted) return;
        setAuthToken(res.token);
        clearFailures();
        setVisualStatus('success');
        setLiveAnnouncement('Unlocked');
        callbacks.current.onUnlockSuccess(res.snapshot);
      } catch (err) {
        if (controller.signal.aborted) return;
        const closed = err instanceof FingerprintError && err.problem === 'cancelled';
        // Closing the window is a choice, not a mistake. The PIN is right there.
        if (closed && (!pressed || turnedOnHere)) return;
        const message = closed
          ? 'If fingerprint is not turned on for this phone yet, use your PIN, then turn it on in your account.'
          : err instanceof Error && err.message
            ? err.message
            : 'We could not confirm your fingerprint. Use your PIN instead.';
        setError(message);
        setLiveAnnouncement(message);
      } finally {
        if (fingerAbortRef.current === controller) {
          fingerAbortRef.current = null;
          setBiometricPrompting(false);
        }
      }
    },
    [canUseFinger, clearFailures, turnedOnHere, userHandle],
  );

  // Ask for the finger once by itself, on a phone where it is turned on, as soon as the person is
  // really looking at this screen (it can also appear while the app is in the background).
  const latestTrigger = useRef(triggerBiometrics);
  latestTrigger.current = triggerBiometrics;
  const askedByItself = useRef(false);
  const askByItself = canUseFinger && turnedOnHere;
  useEffect(() => {
    if (!askByItself || askedByItself.current) return;
    let looks = 0;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      looks += 1;
      // Some phones never report the focus, so after a moment the screen being visible is enough.
      if (!document.hasFocus() && looks < 8) return;
      window.clearInterval(timer);
      if (digitsRef.current) return; // already typing the PIN
      askedByItself.current = true;
      void latestTrigger.current(false);
    }, APP_LOCK_CONFIG.biometricAutoPromptDelayMs);
    return () => window.clearInterval(timer);
  }, [askByItself]);

  useEffect(() => () => fingerAbortRef.current?.abort(), []);

  // ---------------- PIN ----------------

  /** Counts a really wrong PIN, and locks this phone for a while after several. */
  const recordFailure = useCallback(() => {
    const failedAttempts = persistedLockout.failedAttempts + 1;
    const totalFailures = persistedLockout.totalFailures + 1;
    const next: PersistedLockoutState = { ...persistedLockout, failedAttempts, totalFailures };
    let message: string;

    if (totalFailures >= APP_LOCK_CONFIG.maxTotalFailures) {
      next.failedAttempts = 0;
      message = 'Too many failed attempts. Sign in with email and password.';
      window.setTimeout(() => callbacks.current.onRequireFullLogin(), APP_LOCK_CONFIG.wrongPinShakeMs);
    } else if (failedAttempts >= APP_LOCK_CONFIG.attemptsPerLockout) {
      const steps = APP_LOCK_CONFIG.lockoutDurationsSeconds;
      const seconds = steps[Math.min(persistedLockout.lockoutTier, steps.length - 1)];
      next.failedAttempts = 0;
      next.lockoutTier += 1;
      next.lockoutUntil = Date.now() + seconds * 1000;
      setNowMs(Date.now());
      message = `Too many incorrect attempts. Try again in ${formatLockoutCountdown(seconds)}.`;
    } else {
      const left = APP_LOCK_CONFIG.attemptsPerLockout - failedAttempts;
      message = `Incorrect PIN. ${left} ${left === 1 ? 'attempt' : 'attempts'} left.`;
    }
    setPersistedLockout(next);
    saveLockoutState(userId, next);
    showProblem(message);
  }, [persistedLockout, showProblem, userId]);

  const checkExistingPin = useCallback(
    async (pin: string) => {
      const saved = loadUserPinDigest(userId);
      const knownHere = saved && saved.pinLength === pin.length ? verifyPinDigest(pin, saved) : Promise.resolve(false);

      if (mode === 'unlock' && hasActiveSession && (await knownHere)) {
        clearFailures();
        setVisualStatus('success');
        setLiveAnnouncement('Unlocked');
        callbacks.current.onQuickUnlock(pin);
        return;
      }

      let snapshot: WorkspaceSnapshot;
      try {
        // Both checks run at once: nobody waits for this phone's own check before asking the server.
        snapshot = await checkPinWithServer({ handle: userHandle, pin, hasActiveSession });
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.code === 'wrong_pin') recordFailure();
          else if (err.code === 'no_account') {
            setAccountNotFound(true);
            showProblem('We could not find this account. Sign in again or create one.');
          } else {
            if (err.code === 'pin_blocked') setBlockedByServer(true);
            showProblem(err.message);
          }
          return;
        }
        // No answer is not a wrong PIN, so it is never counted as one.
        showProblem(
          err instanceof NoConnectionError
            ? 'No internet. Your PIN was not checked. Connect and try again.'
            : 'We could not check your PIN. Please try again.',
        );
        return;
      }

      clearFailures();
      // Saved after opening, so nobody waits for it.
      void knownHere.then((known) => (known ? undefined : rememberPin(userId, pin))).catch(() => {});
      if (mode === 'change-current') {
        setVerifiedCurrentPin(pin);
        setDigits('');
        setMode('change-new');
        setLiveAnnouncement('Enter your new PIN');
        return;
      }
      setVisualStatus('success');
      setLiveAnnouncement('Unlocked');
      callbacks.current.onUnlockSuccess(snapshot);
    },
    [mode, userId, userHandle, hasActiveSession, clearFailures, recordFailure, setDigits, showProblem],
  );

  const submitPin = useCallback(
    async (pin: string) => {
      if (verifyingRef.current) return;
      verifyingRef.current = true;
      cancelBiometrics();
      setBusy(true);
      setError(null);
      try {
        if (mode === 'unlock' || mode === 'change-current') {
          await checkExistingPin(pin);
          return;
        }

        if (mode === 'setup-create' || mode === 'change-new') {
          const weak = validatePinStrength(pin, pinLength);
          if (weak) {
            showProblem(weak);
            return;
          }
          setFirstPinDraft(pin);
          setDigits('');
          setMode(mode === 'setup-create' ? 'setup-confirm' : 'change-confirm');
          setLiveAnnouncement('Confirm your PIN');
          return;
        }

        if (pin !== firstPinDraft) {
          showProblem('PINs do not match. Try again.');
          return;
        }
        try {
          const res = await api.setPin({
            pin,
            currentPin: mode === 'change-confirm' ? verifiedCurrentPin : undefined,
            resetToken: resetToken || undefined,
            password: accountPassword || undefined,
          });
          // A code-based reset ends the old session and answers with a new one.
          if (res.token) setAuthToken(res.token);
          await rememberPin(userId, pin);
          clearFailures();
          setVisualStatus('success');
          setLiveAnnouncement('PIN saved');
          callbacks.current.onSetupSuccess(res.snapshot);
        } catch (err) {
          showProblem(err instanceof Error ? err.message : 'Your PIN was not saved. Please try again.');
        }
      } finally {
        setBusy(false);
        verifyingRef.current = false;
      }
    },
    [
      mode, pinLength, firstPinDraft, verifiedCurrentPin, resetToken, accountPassword, userId,
      cancelBiometrics, checkExistingPin, clearFailures, setDigits, showProblem,
    ],
  );

  const typingBlocked = isLockedOut || requiresFullLogin || busy || visualStatus !== 'idle';

  const appendDigit = useCallback(
    (digit: string) => {
      if (typingBlocked || verifyingRef.current || !/^\d$/.test(digit) || digitsRef.current.length >= pinLength) return;
      triggerVibration(APP_LOCK_CONFIG.hapticTapMs);
      setError(null);
      const next = digitsRef.current + digit;
      setDigits(next);
      setLiveAnnouncement(`${next.length} of ${pinLength} digits entered`);
      if (next.length === pinLength) void submitPin(next);
    },
    [typingBlocked, pinLength, setDigits, submitPin],
  );

  const backspace = useCallback(() => {
    if (typingBlocked || digitsRef.current.length === 0) return;
    triggerVibration(APP_LOCK_CONFIG.hapticTapMs);
    setDigits(digitsRef.current.slice(0, -1));
    setLiveAnnouncement(`${digitsRef.current.length} of ${pinLength} digits entered`);
  }, [typingBlocked, pinLength, setDigits]);

  const clearDigits = useCallback(() => {
    if (typingBlocked || digitsRef.current.length === 0) return;
    triggerVibration(APP_LOCK_CONFIG.hapticTapMs);
    setDigits('');
    setLiveAnnouncement(`0 of ${pinLength} digits entered`);
  }, [typingBlocked, pinLength, setDigits]);

  const restartSetupCreate = useCallback(() => {
    setDigits('');
    setFirstPinDraft('');
    setError(null);
    setVisualStatus('idle');
    setMode(mode === 'change-confirm' ? 'change-new' : 'setup-create');
  }, [mode, setDigits]);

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
    biometricAvailable: canUseFinger,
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
