import React, { useEffect, useState } from 'react';
import { APP_LOCK_CONFIG } from '../../config/appLockConfig';
import {
  formatLockoutCountdown,
  LockFlowMode,
  useAppLock,
} from '../../hooks/useAppLock';
import { api, setAuthToken } from '../../lib/api';
import { useBackSteps } from '../../lib/backButton';
import { forgetLastSignIn, RememberedUserProfile } from '../../lib/pinCrypto';
import { UserProfile, WorkspaceSnapshot } from '../../types';
import { Choices, Field, inputLook, MainButton, Notice, QuietButton, Sheet, TextButton } from '../ui';
import { Keypad } from './Keypad';
import { PinDots } from './PinDots';

export type LockScreenUser = UserProfile | RememberedUserProfile;

interface LockScreenProps {
  user: LockScreenUser;
  initialMode: LockFlowMode;
  hasActiveSession?: boolean;
  /** Why the wallet is locked, when that needs saying (the PIN was changed on another phone). */
  notice?: string | null;
  onUnlockSuccess: (snapshot: WorkspaceSnapshot) => void;
  /** Opens at once with a PIN this phone knows; the caller confirms it with the server. */
  onQuickUnlock?: (pin: string) => void;
  onSetupSuccess: (snapshot: WorkspaceSnapshot) => void;
  onRequireFullLogin: () => void;
  onCancelChange?: () => void;
}

export const LockScreen: React.FC<LockScreenProps> = ({
  user,
  initialMode,
  hasActiveSession = true,
  notice = null,
  onUnlockSuccess,
  onQuickUnlock = () => {},
  onSetupSuccess,
  onRequireFullLogin,
  onCancelChange,
}) => {
  const [resetToken, setResetToken] = useState<string | null>(null);
  const [accountPassword, setAccountPassword] = useState('');
  const [codeChannels, setCodeChannels] = useState<{ email: boolean; phone: boolean; phoneVia?: 'whatsapp' }>({ email: false, phone: false });
  const [flowModeOverride, setFlowModeOverride] = useState<LockFlowMode | null>(null);

  // Forgot PIN identity re-verification state
  const [forgotOpen, setForgotOpen] = useState(false);
  /** Families share phones: somebody else wants to use this one. */
  const [notMe, setNotMe] = useState(false);
  const [otpChannel, setOtpChannel] = useState<'email' | 'phone'>('email');
  const [otpSent, setOtpSent] = useState(false);
  const [otpDestination, setOtpDestination] = useState('');
  const [sandboxOtpNotice, setSandboxOtpNotice] = useState<string | null>(null);
  const [otpInput, setOtpInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [forgotError, setForgotError] = useState<string | null>(null);
  const [forgotBusy, setForgotBusy] = useState(false);

  // While the PIN is being typed, the server wakes up, so checking the PIN does not wait for it.
  useEffect(() => api.wake(), []);
  useBackSteps(onCancelChange ? 1 : 0);

  const effectiveMode = flowModeOverride ?? initialMode;

  const lock = useAppLock({
    userId: user.id,
    userHandle: user.handle,
    biometricsEnabled: user.biometricsEnabled,
    hasActiveSession,
    initialMode: effectiveMode,
    pinLength: APP_LOCK_CONFIG.pinLength,
    resetToken,
    onUnlockSuccess,
    onQuickUnlock,
    onSetupSuccess,
    onRequireFullLogin,
    accountPassword,
  });

  useEffect(() => {
    if (!forgotOpen) return;
    api
      .authOptions()
      .then((res) => {
        setCodeChannels(res.codes);
        if (!res.codes.email && res.codes.phone) setOtpChannel('phone');
      })
      .catch(() => {
        // Without an answer the password form still works.
      });
  }, [forgotOpen]);

  // Physical keyboard support (not while a sheet is open)
  const sheetOpen = forgotOpen || notMe;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (sheetOpen) return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') {
        return;
      }
      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        lock.appendDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        lock.backspace();
      } else if (e.key === 'Escape' && lock.digits.length > 0) {
        e.preventDefault();
        lock.clearDigits();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sheetOpen, lock]);

  const firstName = user.name.trim().split(/\s+/)[0] || user.name;

  let headingText = `Welcome back, ${firstName}`;
  let helperText = lock.busy ? 'Opening your wallet…' : (notice ?? 'Enter your PIN');

  if (lock.mode === 'setup-create') {
    headingText = 'Make a PIN';
    helperText = `${lock.pinLength} numbers only you know. You need them to open the app and to pay.`;
  } else if (lock.mode === 'setup-confirm' || lock.mode === 'change-confirm') {
    headingText = 'Type it again';
    helperText = 'So we know it is right';
  } else if (lock.mode === 'change-current') {
    headingText = 'Change your PIN';
    helperText = 'First, the PIN you use now';
  } else if (lock.mode === 'change-new') {
    headingText = 'Your new PIN';
    helperText = `${lock.pinLength} numbers only you know`;
  } else if (lock.requiresFullLogin) {
    headingText = 'Sign in with your password';
    helperText = 'The PIN was wrong too many times.';
  }

  const handleRequestOtp = async () => {
    setForgotError(null);
    setForgotBusy(true);
    try {
      const res = await api.requestPinResetOtp({
        channel: otpChannel,
        identifier: user.handle,
      });
      setOtpSent(true);
      setOtpDestination(
        res.sentVia === 'whatsapp'
          ? `${res.destinationMasked} on WhatsApp.`
          : res.sentVia === 'email'
            ? `${res.destinationMasked}, because WhatsApp could not reach your phone.`
            : `${res.destinationMasked}.`,
      );
      setSandboxOtpNotice(res.sandboxCode ? `Test mode, nothing was sent. Code: ${res.sandboxCode}` : null);
    } catch (err) {
      setForgotError(err instanceof Error ? err.message : 'We could not send the code. Please try again.');
    } finally {
      setForgotBusy(false);
    }
  };

  // No code can be sent here: the account password alone proves the owner.
  const handlePasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setForgotError(null);
    setForgotBusy(true);
    try {
      const res = await api.login({ identifier: user.handle, password: passwordInput });
      setAuthToken(res.token);
      setAccountPassword(passwordInput);
      setFlowModeOverride('setup-create');
      setForgotOpen(false);
      setPasswordInput('');
    } catch (err) {
      setForgotError(err instanceof Error ? err.message : 'That password did not work.');
    } finally {
      setForgotBusy(false);
    }
  };

  const handleVerifyReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setForgotError(null);
    setForgotBusy(true);
    try {
      const res = await api.verifyPinReset({
        otp: otpInput.trim(),
        password: passwordInput,
        identifier: user.handle,
      });
      if (res.token) {
        setAuthToken(res.token);
      }
      setResetToken(res.resetToken);
      setFlowModeOverride('setup-create');
      setForgotOpen(false);
      setOtpSent(false);
      setOtpInput('');
      setPasswordInput('');
      setSandboxOtpNotice(null);
    } catch (err) {
      setForgotError(err instanceof Error ? err.message : 'That did not work. Please try again.');
    } finally {
      setForgotBusy(false);
    }
  };

  return (
    <div
      {...(onCancelChange && { role: 'dialog', 'aria-modal': true, 'aria-label': headingText })}
      className="fixed inset-0 z-50 h-[100dvh] w-full pt-phone overflow-y-auto bg-surface text-ink"
    >
      {onCancelChange && (
        <button
          type="button"
          aria-label="Back"
          onClick={onCancelChange}
          className="absolute top-[calc(var(--clock)+0.5rem)] left-2 flex h-12 w-12 items-center justify-center rounded-full text-ink hover:bg-surface-muted cursor-pointer"
        >
          <span className="material-symbols-outlined text-[26px]" aria-hidden="true">
            arrow_back
          </span>
        </button>
      )}
      <div className="mx-auto min-h-full w-full max-w-[430px] min-w-[320px] px-6 pb-safe flex flex-col justify-between">
        <div className="pt-[clamp(20px,6dvh,56px)] flex flex-col items-center justify-start text-center">
          <img src="/icon.svg" alt="" width="48" height="48" className="w-12 h-12 shrink-0" />

          <h1 className="mt-5 short:mt-3 font-display text-2xl font-semibold leading-tight text-ink">
            {headingText}
          </h1>

          <p className="mt-1.5 text-base text-ink-muted">
            {helperText}
          </p>

          <div className="mt-6 short:mt-3">
            <PinDots
              length={lock.pinLength}
              filledCount={lock.digits.length}
              status={lock.visualStatus}
              shakeTrigger={lock.shakeTrigger}
              errorMessage={lock.error}
              lockoutCountdown={
                lock.isLockedOut ? formatLockoutCountdown(lock.lockoutRemainingSeconds) : null
              }
              liveAnnouncement={lock.liveAnnouncement}
            />
          </div>
        </div>

        {/* Bottom section: 3x4 keypad + Forgot PIN? */}
        <div className="sm:pb-6 flex flex-col items-center">
          {lock.requiresFullLogin || lock.accountNotFound ? (
            <div className="w-full max-w-[300px] pb-8 space-y-3 text-center">
              <button
                type="button"
                onClick={onRequireFullLogin}
                className="w-full h-14 rounded-full bg-primary text-on-primary text-base font-semibold cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                {lock.accountNotFound ? 'Sign in or create an account' : 'Sign in'}
              </button>
            </div>
          ) : (
            <>
              <Keypad
                disabled={lock.isLockedOut || lock.busy}
                canBackspace={lock.digits.length > 0}
                biometricAvailable={lock.biometricAvailable}
                biometricPrompting={lock.biometricPrompting}
                onDigit={lock.appendDigit}
                onBackspace={lock.backspace}
                onClearAll={lock.clearDigits}
                onBiometric={() => void lock.triggerBiometrics()}
              />

              <div className="mt-5 min-h-[48px] flex items-center justify-center gap-4">
                {lock.mode === 'unlock' ? (
                  <>
                    <TextButton
                      className="!min-h-12 px-4"
                      onClick={() => {
                        setForgotError(null);
                        setOtpSent(false);
                        setForgotOpen(true);
                      }}
                    >
                      Forgot PIN?
                    </TextButton>
                    <TextButton className="!min-h-12 px-4" onClick={() => setNotMe(true)}>
                      Not you?
                    </TextButton>
                  </>
                ) : lock.mode === 'setup-confirm' || lock.mode === 'change-confirm' ? (
                  <button
                    type="button"
                    onClick={lock.restartSetupCreate}
                    className="min-h-[48px] px-4 text-base font-semibold text-primary hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    Choose another PIN
                  </button>
                ) : null}
              </div>
            </>
          )}
        </div>
      </div>

      {notMe && (
        <Sheet title={`Not ${firstName}?`} onClose={() => setNotMe(false)}>
          <p className="text-base text-ink-muted">
            Sign in with your own phone number or email. {firstName} will need their password to come back on this phone.
          </p>
          <div className="mt-6 space-y-3">
            <MainButton
              onClick={() => {
                forgetLastSignIn();
                onRequireFullLogin();
              }}
            >
              Use another account
            </MainButton>
            <QuietButton onClick={() => setNotMe(false)}>Stay</QuietButton>
          </div>
        </Sheet>
      )}

      {forgotOpen && (
        <Sheet title="Make a new PIN" onClose={() => setForgotOpen(false)}>
          {otpSent ? (
            <form onSubmit={handleVerifyReset} className="space-y-5">
              <Field id="reset-otp-code" label="Code" hint={sandboxOtpNotice ?? `We sent 6 digits to ${otpDestination}`}>
                <input
                  id="reset-otp-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  value={otpInput}
                  onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, ''))}
                  className={`${inputLook} tabular-nums`}
                />
              </Field>
              <Field id="reset-account-password" label="Your password">
                <input
                  id="reset-account-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  className={inputLook}
                />
              </Field>
              {forgotError && <Notice tone="bad">{forgotError}</Notice>}
              <MainButton type="submit" missing={otpInput.length < 6 ? 'Type all 6 digits of the code.' : !passwordInput && 'Type your password.'} busy={forgotBusy && 'Checking…'}>
                Continue
              </MainButton>
            </form>
          ) : codeChannels.email || (codeChannels.phone && user.phone) ? (
            <div className="space-y-5">
              {codeChannels.email && codeChannels.phone && user.phone ? (
                <Choices
                  label="Where do we send a code?"
                  value={otpChannel}
                  onChange={(value) => setOtpChannel(value as 'email' | 'phone')}
                  options={[
                    { value: 'email', title: 'My email' },
                    { value: 'phone', title: codeChannels.phoneVia === 'whatsapp' ? 'My phone, on WhatsApp' : 'My phone, by text message' },
                  ]}
                />
              ) : (
                <p className="text-base text-ink-muted">We send a code to your {codeChannels.email ? 'email' : 'phone'} first. You also need your password.</p>
              )}
              {forgotError && <Notice tone="bad">{forgotError}</Notice>}
              <MainButton busy={forgotBusy && 'Sending…'} onClick={() => void handleRequestOtp()}>
                Send me a code
              </MainButton>
              <TextButton className="block w-full" onClick={onRequireFullLogin}>
                I forgot my password too
              </TextButton>
            </div>
          ) : (
            <form onSubmit={handlePasswordReset} className="space-y-5">
              <Field id="forgot-pin-password" label="Your password">
                <input
                  id="forgot-pin-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  className={inputLook}
                />
              </Field>
              {forgotError && <Notice tone="bad">{forgotError}</Notice>}
              <MainButton type="submit" missing={!passwordInput && 'Type your password.'} busy={forgotBusy && 'Checking…'}>
                Continue
              </MainButton>
              <TextButton className="block w-full" onClick={onRequireFullLogin}>
                I forgot my password too
              </TextButton>
            </form>
          )}
        </Sheet>
      )}
    </div>
  );
};
