import React, { useEffect, useState } from 'react';
import { APP_LOCK_CONFIG } from '../../config/appLockConfig';
import {
  formatLockoutCountdown,
  LockFlowMode,
  useAppLock,
} from '../../hooks/useAppLock';
import { api, setAuthToken } from '../../lib/api';
import { registerPreviewBiometricPrompt } from '../../lib/biometrics';
import { RememberedUserProfile } from '../../lib/pinCrypto';
import { UserProfile, WorkspaceSnapshot } from '../../types';
import { Keypad } from './Keypad';
import { PinDots } from './PinDots';

export type LockScreenUser = UserProfile | RememberedUserProfile;

interface LockScreenProps {
  user: LockScreenUser;
  initialMode: LockFlowMode;
  hasActiveSession?: boolean;
  onUnlockSuccess: (snapshot?: WorkspaceSnapshot) => void;
  onSetupSuccess: (snapshot: WorkspaceSnapshot) => void;
  onRequireFullLogin: () => void;
  onCancelChange?: () => void;
}

interface PreviewPromptRequest {
  reason: string;
  deviceLabel: string;
  resolve: (approved: boolean) => void;
}

export const LockScreen: React.FC<LockScreenProps> = ({
  user,
  initialMode,
  hasActiveSession = true,
  onUnlockSuccess,
  onSetupSuccess,
  onRequireFullLogin,
  onCancelChange,
}) => {
  const [fadingOut, setFadingOut] = useState(false);
  const [resetToken, setResetToken] = useState<string | null>(null);
  const [accountPassword, setAccountPassword] = useState('');
  const [codeChannels, setCodeChannels] = useState({ email: false, phone: false });
  const [flowModeOverride, setFlowModeOverride] = useState<LockFlowMode | null>(null);

  // Preview biometric confirmation overlay (used only if iframe policy blocks native WebAuthn)
  const [previewPrompt, setPreviewPrompt] = useState<PreviewPromptRequest | null>(null);

  // Forgot PIN identity re-verification state
  const [forgotOpen, setForgotOpen] = useState(false);
  const [otpChannel, setOtpChannel] = useState<'email' | 'phone'>('email');
  const [otpSent, setOtpSent] = useState(false);
  const [otpDestination, setOtpDestination] = useState('');
  const [sandboxOtpNotice, setSandboxOtpNotice] = useState<string | null>(null);
  const [otpInput, setOtpInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [forgotError, setForgotError] = useState<string | null>(null);
  const [forgotBusy, setForgotBusy] = useState(false);

  useEffect(() => {
    registerPreviewBiometricPrompt(
      (ctx) =>
        new Promise<boolean>((resolve) => {
          setPreviewPrompt({ ...ctx, resolve });
        }),
    );
    return () => {
      registerPreviewBiometricPrompt(null);
    };
  }, []);

  const effectiveMode = flowModeOverride ?? initialMode;

  const lock = useAppLock({
    userId: user.id,
    userHandle: user.handle,
    biometricsEnabled: user.biometricsEnabled,
    hasActiveSession,
    initialMode: effectiveMode,
    pinLength: APP_LOCK_CONFIG.pinLength,
    resetToken,
    onUnlockSuccess: (snap) => {
      setFadingOut(true);
      window.setTimeout(() => {
        onUnlockSuccess(snap);
      }, APP_LOCK_CONFIG.unlockFadeOutMs);
    },
    onSetupSuccess: (snap) => {
      setFadingOut(true);
      window.setTimeout(() => {
        onSetupSuccess(snap);
      }, APP_LOCK_CONFIG.unlockFadeOutMs);
    },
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

  // Physical keyboard support (disabled when Forgot PIN dialog or preview prompt is open)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (forgotOpen || previewPrompt) return;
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
  }, [forgotOpen, previewPrompt, lock]);

  const firstName = user.name.trim().split(/\s+/)[0] || user.name;

  let headingText = `Welcome back, ${firstName}`;
  let helperText = 'Enter your PIN to continue';

  if (lock.mode === 'setup-create') {
    headingText = 'Create your PIN';
    helperText = `Choose a ${lock.pinLength}-digit PIN to protect your account`;
  } else if (lock.mode === 'setup-confirm') {
    headingText = 'Confirm your PIN';
    helperText = 'Re-enter your new PIN';
  } else if (lock.mode === 'change-current') {
    headingText = 'Change your PIN';
    helperText = 'Enter your current PIN to continue';
  } else if (lock.mode === 'change-new') {
    headingText = 'Create your new PIN';
    helperText = `Choose a ${lock.pinLength}-digit PIN`;
  } else if (lock.mode === 'change-confirm') {
    headingText = 'Confirm your new PIN';
    helperText = 'Re-enter your new PIN';
  } else if (lock.requiresFullLogin) {
    headingText = 'Account verification required';
    helperText = 'Too many incorrect PIN attempts';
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
      setOtpDestination(res.destinationMasked);
      setSandboxOtpNotice(res.sandboxCode ? `Preview verification code: ${res.sandboxCode}` : null);
    } catch (err) {
      setForgotError(err instanceof Error ? err.message : 'Unable to send verification code.');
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
      setForgotError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setForgotBusy(false);
    }
  };

  return (
    <div
      className={`fixed inset-0 z-50 h-[100dvh] w-full overflow-hidden bg-[#FFFFFF] dark:bg-[#0B0F14] text-[#0B0F14] dark:text-[#F8FAFC] transition-opacity duration-[220ms] motion-reduce:transition-none ${
        fadingOut ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
      style={{ fontFamily: '"Inter Variable", "Inter", system-ui, -apple-system, BlinkMacSystemFont, sans-serif' }}
    >
      <div className="mx-auto h-full w-full max-w-[430px] min-w-[320px] px-6 pb-safe flex flex-col justify-between">
        {/* Top section (~35% height): 48px top space, 48px logo, greeting, helper, PIN dots */}
        <div className="pt-[48px] flex flex-col items-center justify-start text-center">
          <div className="w-12 h-12 rounded-2xl bg-[#2B3FE0] dark:bg-[#5E7BFF] flex items-center justify-center shrink-0">
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M5 17L12 5l7 12" />
              <path d="M8.5 13h7" />
            </svg>
          </div>

          <h1 className="mt-5 text-[22px] font-semibold leading-tight tracking-tight text-[#0B0F14] dark:text-[#F8FAFC]">
            {headingText}
          </h1>

          <p className="mt-1.5 text-[14px] font-normal text-[#525E70] dark:text-[#94A3B8]">
            {helperText}
          </p>

          <div className="mt-6">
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
        <div className="pb-4 sm:pb-6 flex flex-col items-center">
          {lock.requiresFullLogin || lock.accountNotFound ? (
            <div className="w-full max-w-[300px] pb-8 space-y-3 text-center">
              <button
                type="button"
                onClick={onRequireFullLogin}
                className="w-full h-12 rounded-full bg-[#2B3FE0] dark:bg-[#5E7BFF] text-white text-[14px] font-semibold cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2B3FE0]"
              >
                {lock.accountNotFound ? 'Sign in or create account' : 'Sign in with email and password'}
              </button>
            </div>
          ) : (
            <>
              <Keypad
                disabled={lock.isLockedOut || lock.busy || fadingOut}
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
                  <button
                    type="button"
                    onClick={() => {
                      setForgotError(null);
                      setOtpSent(false);
                      setForgotOpen(true);
                    }}
                    className="min-h-[48px] px-4 text-[14px] font-medium text-[#2B3FE0] dark:text-[#5E7BFF] hover:opacity-80 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2B3FE0] dark:focus-visible:outline-[#5E7BFF]"
                  >
                    Forgot PIN?
                  </button>
                ) : lock.mode === 'setup-confirm' || lock.mode === 'change-confirm' ? (
                  <button
                    type="button"
                    onClick={lock.restartSetupCreate}
                    className="min-h-[48px] px-4 text-[14px] font-medium text-[#2B3FE0] dark:text-[#5E7BFF] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2B3FE0]"
                  >
                    Choose a different PIN
                  </button>
                ) : onCancelChange ? (
                  <button
                    type="button"
                    onClick={onCancelChange}
                    className="min-h-[48px] px-4 text-[14px] font-medium text-[#525E70] dark:text-[#94A3B8] hover:text-[#0B0F14] dark:hover:text-[#F8FAFC] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2B3FE0]"
                  >
                    Cancel
                  </button>
                ) : null}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Identity Re-Verification Sheet for Forgot PIN? */}
      {forgotOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="forgot-pin-heading"
        >
          <div className="w-full max-w-[430px] bg-[#FFFFFF] dark:bg-[#161C24] text-[#0B0F14] dark:text-[#F8FAFC] rounded-t-3xl sm:rounded-3xl p-6 pb-safe space-y-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 id="forgot-pin-heading" className="text-[18px] font-semibold">
                  Verify your identity
                </h2>
                <p className="text-[13px] text-[#525E70] dark:text-[#94A3B8] mt-0.5">
                  {codeChannels.email || codeChannels.phone
                    ? 'Confirm a one-time code and your password to set a new PIN.'
                    : 'Enter your account password to set a new PIN.'}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setForgotOpen(false)}
                className="min-w-[48px] min-h-[48px] flex items-center justify-center text-[#525E70] dark:text-[#94A3B8] cursor-pointer"
              >
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </svg>
              </button>
            </div>

            {forgotError && (
              <p role="alert" className="text-[13px] font-medium text-[#DC2626] dark:text-[#F87171]">
                {forgotError}
              </p>
            )}

            {!codeChannels.email && !codeChannels.phone ? (
              <form onSubmit={handlePasswordReset} className="space-y-4">
                <div>
                  <label
                    htmlFor="forgot-pin-password"
                    className="block text-[13px] font-medium text-[#0B0F14] dark:text-[#F8FAFC] mb-1.5"
                  >
                    Account password
                  </label>
                  <input
                    id="forgot-pin-password"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    className="w-full min-h-[48px] px-4 rounded-xl bg-[#F2F4F7] dark:bg-[#0B0F14] text-[#0B0F14] dark:text-[#F8FAFC] text-[16px] focus:outline-2 focus:outline-[#2B3FE0]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={forgotBusy}
                  className="w-full min-h-[48px] rounded-full bg-[#2B3FE0] dark:bg-[#5E7BFF] text-white text-[14px] font-semibold cursor-pointer disabled:opacity-50"
                >
                  {forgotBusy ? 'Checking...' : 'Set a new PIN'}
                </button>
                <button
                  type="button"
                  onClick={onRequireFullLogin}
                  className="w-full min-h-[44px] text-[13px] font-medium text-[#525E70] dark:text-[#94A3B8] cursor-pointer"
                >
                  Sign out and use another account
                </button>
              </form>
            ) : !otpSent ? (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[#F2F4F7] dark:bg-[#0B0F14]">
                  <button
                    type="button"
                    onClick={() => setOtpChannel('email')}
                    className={`min-h-[44px] rounded-lg text-[13px] font-medium cursor-pointer ${
                      otpChannel === 'email'
                        ? 'bg-[#FFFFFF] dark:bg-[#161C24] text-[#0B0F14] dark:text-[#F8FAFC]'
                        : 'text-[#525E70] dark:text-[#94A3B8]'
                    }`}
                  >
                    Email code
                  </button>
                  <button
                    type="button"
                    disabled={!user.phone || !codeChannels.phone}
                    onClick={() => setOtpChannel('phone')}
                    className={`min-h-[44px] rounded-lg text-[13px] font-medium cursor-pointer disabled:opacity-40 ${
                      otpChannel === 'phone'
                        ? 'bg-[#FFFFFF] dark:bg-[#161C24] text-[#0B0F14] dark:text-[#F8FAFC]'
                        : 'text-[#525E70] dark:text-[#94A3B8]'
                    }`}
                  >
                    Phone SMS code
                  </button>
                </div>

                <button
                  type="button"
                  disabled={forgotBusy}
                  onClick={handleRequestOtp}
                  className="w-full min-h-[48px] rounded-full bg-[#2B3FE0] dark:bg-[#5E7BFF] text-white text-[14px] font-semibold cursor-pointer disabled:opacity-50"
                >
                  {forgotBusy
                    ? 'Sending code...'
                    : otpChannel === 'email'
                      ? 'Send code to email'
                      : 'Send code to phone'}
                </button>

                <button
                  type="button"
                  onClick={onRequireFullLogin}
                  className="w-full min-h-[44px] text-[13px] font-medium text-[#525E70] dark:text-[#94A3B8] cursor-pointer"
                >
                  Sign out and use another account
                </button>
              </div>
            ) : (
              <form onSubmit={handleVerifyReset} className="space-y-4">
                <p className="text-[13px] text-[#525E70] dark:text-[#94A3B8]">
                  Enter the 6-digit code sent to {otpDestination}.
                </p>

                {sandboxOtpNotice && (
                  <p className="text-[12px] font-medium text-[#2B3FE0] dark:text-[#5E7BFF] tabular-nums">
                    {sandboxOtpNotice}
                  </p>
                )}

                <div>
                  <label
                    htmlFor="reset-otp-code"
                    className="block text-[13px] font-medium text-[#0B0F14] dark:text-[#F8FAFC] mb-1.5"
                  >
                    One-time code
                  </label>
                  <input
                    id="reset-otp-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    required
                    value={otpInput}
                    onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, ''))}
                    placeholder="6-digit code"
                    className="w-full min-h-[48px] px-4 rounded-xl bg-[#F2F4F7] dark:bg-[#0B0F14] text-[#0B0F14] dark:text-[#F8FAFC] text-[15px] tabular-nums focus:outline-2 focus:outline-[#2B3FE0]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="reset-account-password"
                    className="block text-[13px] font-medium text-[#0B0F14] dark:text-[#F8FAFC] mb-1.5"
                  >
                    Account password
                  </label>
                  <input
                    id="reset-account-password"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full min-h-[48px] px-4 rounded-xl bg-[#F2F4F7] dark:bg-[#0B0F14] text-[#0B0F14] dark:text-[#F8FAFC] text-[15px] focus:outline-2 focus:outline-[#2B3FE0]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={forgotBusy}
                  className="w-full min-h-[48px] rounded-full bg-[#2B3FE0] dark:bg-[#5E7BFF] text-white text-[14px] font-semibold cursor-pointer disabled:opacity-50"
                >
                  {forgotBusy ? 'Verifying...' : 'Verify and reset PIN'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Clearly labeled Preview Biometric Dialog (active only when iframe WebAuthn is blocked) */}
      {previewPrompt && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="preview-bio-title"
        >
          <div className="w-full max-w-[400px] bg-[#FFFFFF] dark:bg-[#161C24] text-[#0B0F14] dark:text-[#F8FAFC] rounded-t-3xl sm:rounded-3xl p-6 pb-safe space-y-4">
            <h2 id="preview-bio-title" className="text-[17px] font-semibold">
              {previewPrompt.deviceLabel} (Preview Mode)
            </h2>
            <p className="text-[13px] text-[#525E70] dark:text-[#94A3B8]">
              {previewPrompt.reason}
            </p>
            <div className="flex gap-3 pt-1">
              <button
                type="button"
                onClick={() => {
                  const p = previewPrompt;
                  setPreviewPrompt(null);
                  p.resolve(false);
                }}
                className="flex-1 min-h-[48px] rounded-full bg-[#F2F4F7] dark:bg-[#0B0F14] text-[#0B0F14] dark:text-[#F8FAFC] text-[14px] font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const p = previewPrompt;
                  setPreviewPrompt(null);
                  p.resolve(true);
                }}
                className="flex-1 min-h-[48px] rounded-full bg-[#2B3FE0] dark:bg-[#5E7BFF] text-white text-[14px] font-semibold cursor-pointer"
              >
                Confirm fingerprint
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
