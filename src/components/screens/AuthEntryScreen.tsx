import React, { useEffect, useState } from 'react';
import { api, setAuthToken } from '../../lib/api';
import {
  detectDeviceLabel,
  enrollDeviceBiometric,
  isPlatformBiometricsSupported,
  signInWithDeviceBiometric,
} from '../../lib/webauthn';
import { AccountRole, UserProfile, WorkspaceSnapshot } from '../../types';
import { PinPad } from '../PinPad';
import { PWAInstallButton } from '../PWAInstallButton';
import {
  SecurityChallengeContext,
  SecurityChallengeModal,
} from '../SecurityChallengeModal';
import { APP_LOCK_CONFIG } from '../../config/appLockConfig';
import { getDailyWisdom, getLocalDateKey } from '../../lib/dailyWisdom';
import { validatePinStrength } from '../../lib/pinCrypto';

const LAST_HANDLE_STORAGE_KEY = 'anbarr_last_identifier';

interface AuthEntryScreenProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  pendingPayCode: string | null;
  lockedUser: UserProfile | null;
  onboardingUser: UserProfile | null;
  onAuthSuccess: (snapshot: WorkspaceSnapshot) => void;
  onUnlockSuccess: (snapshot: WorkspaceSnapshot) => void;
  onSecurityComplete: (snapshot: WorkspaceSnapshot) => void;
  onSwitchAccount: () => void;
  onStartPinUnlock?: (profile: {
    id: string;
    name: string;
    handle: string;
    phone?: string;
    biometricsEnabled: boolean;
  }) => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'AP';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function checkPinStrengthClient(pin: string): string | null {
  return validatePinStrength(pin, APP_LOCK_CONFIG.pinLength);
}

export const AuthEntryScreen: React.FC<AuthEntryScreenProps> = ({
  theme,
  onToggleTheme,
  pendingPayCode,
  lockedUser,
  onboardingUser,
  onAuthSuccess,
  onUnlockSuccess,
  onSecurityComplete,
  onSwitchAccount,
  onStartPinUnlock,
}) => {
  const [savedHandle, setSavedHandle] = useState(() => {
    try {
      return localStorage.getItem(LAST_HANDLE_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [authTab, setAuthTab] = useState<'login' | 'register'>(() =>
    savedHandle ? 'login' : 'register',
  );
  const [usePasswordLogin, setUsePasswordLogin] = useState(false);
  const [identifier, setIdentifier] = useState(savedHandle);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Registration fields
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<AccountRole>('merchant');

  // Onboarding PIN setup states
  const [setupStage, setSetupStage] = useState<'choose' | 'confirm' | 'biometric'>('choose');
  const [firstPin, setFirstPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [setupSnapshot, setSetupSnapshot] = useState<WorkspaceSnapshot | null>(null);

  const [biometricsAvailable, setBiometricsAvailable] = useState(false);
  const [deviceLabel] = useState(() => detectDeviceLabel());
  const [busy, setBusy] = useState(false);
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [dateKey, setDateKey] = useState(() => getLocalDateKey());
  const [challengeOpen, setChallengeOpen] = useState(false);
  const [challengeContext, setChallengeContext] = useState<SecurityChallengeContext | null>(null);

  useEffect(() => {
    isPlatformBiometricsSupported().then(setBiometricsAvailable);
    const interval = window.setInterval(() => {
      const nextKey = getLocalDateKey();
      setDateKey((prev) => (prev === nextKey ? prev : nextKey));
    }, 60_000);
    return () => window.clearInterval(interval);
  }, []);

  const dailyWisdom = getDailyWisdom(new Date(`${dateKey}T12:00:00`));
  const isRecognizedDevice = Boolean(savedHandle && identifier.trim() === savedHandle);

  const rememberIdentifier = (val: string) => {
    const clean = val.trim();
    setSavedHandle(clean);
    try {
      if (clean) {
        localStorage.setItem(LAST_HANDLE_STORAGE_KEY, clean);
      }
    } catch {
      // ignore storage failure
    }
  };

  const openLockedChallenge = () => {
    if (!lockedUser) return;
    setError(null);
    setChallengeContext({
      mode: 'unlock',
      identifier: lockedUser.handle,
      displayName: lockedUser.name,
      biometricsEnrolled: lockedUser.biometricsEnabled,
      onVerified: (snap) => {
        onUnlockSuccess(snap);
      },
      onFallbackPassword: () => {
        setAuthTab('login');
        setUsePasswordLogin(true);
        onSwitchAccount();
      },
    });
    setChallengeOpen(true);
  };

  const openSignInChallenge = async () => {
    const cleanId = identifier.trim();
    if (!cleanId) {
      setError('Enter your @handle or email address first.');
      return;
    }
    setError(null);
    if (onStartPinUnlock) {
      setBusy(true);
      try {
        const res = await api.getUnlockProfile(cleanId);
        if (!res.found || !res.profile) {
          setError(
            `No account found for ${cleanId}. Switch to Register to create your wallet and ${APP_LOCK_CONFIG.pinLength}-digit PIN.`,
          );
          return;
        }
        rememberIdentifier(res.profile.handle);
        onStartPinUnlock(res.profile);
        return;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to look up account.');
        return;
      } finally {
        setBusy(false);
      }
    }
    setChallengeContext({
      mode: 'pin-signin',
      identifier: cleanId,
      onVerified: (snap) => {
        rememberIdentifier(snap.user.handle);
        onAuthSuccess(snap);
      },
      onFallbackPassword: () => {
        setUsePasswordLogin(true);
      },
    });
    setChallengeOpen(true);
  };

  // --- ONBOARDING SECURITY SETUP HANDLERS ---
  const handleFirstPinComplete = (pin: string) => {
    const strengthErr = checkPinStrengthClient(pin);
    if (strengthErr) {
      setFirstPin('');
      setError(strengthErr);
      return;
    }
    setError(null);
    setFirstPin(pin);
    setConfirmPin('');
    setSetupStage('confirm');
  };

  const handleConfirmPinComplete = async (pin: string) => {
    if (pin !== firstPin) {
      setConfirmPin('');
      setError(`PINs did not match. Re-enter your ${APP_LOCK_CONFIG.pinLength}-digit PIN.`);
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await api.setPin({ pin });
      setSetupSnapshot(res.snapshot);
      if (biometricsAvailable) {
        setSetupStage('biometric');
      } else {
        onSecurityComplete(res.snapshot);
      }
    } catch (err) {
      setConfirmPin('');
      setError(
        err instanceof Error ? err.message : `Unable to save ${APP_LOCK_CONFIG.pinLength}-digit PIN.`,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleEnrollBiometricDuringSetup = async () => {
    setError(null);
    setInfoMsg(null);
    setBiometricBusy(true);
    try {
      const nextSnapshot = await enrollDeviceBiometric();
      setSetupSnapshot(nextSnapshot);
      setInfoMsg('Fingerprint passkey linked to your device.');
      setTimeout(() => {
        onSecurityComplete(nextSnapshot);
      }, 650);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to enable biometrics.');
    } finally {
      setBiometricBusy(false);
    }
  };

  const handleBiometricSignIn = async () => {
    const cleanId = identifier.trim();
    if (!cleanId) {
      setError('Enter your @handle or email first to verify your passkey.');
      return;
    }
    setError(null);
    setBiometricBusy(true);
    try {
      const res = await signInWithDeviceBiometric(cleanId);
      setAuthToken(res.token);
      rememberIdentifier(res.snapshot.user.handle);
      onAuthSuccess(res.snapshot);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fingerprint sign-in failed.');
    } finally {
      setBiometricBusy(false);
    }
  };

  const handlePasswordOrRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (authTab === 'register') {
        const res = await api.register({ name, handle, email, phone, role, password });
        setAuthToken(res.token);
        rememberIdentifier(res.snapshot.user.handle);
        setSetupStage('choose');
        setFirstPin('');
        setConfirmPin('');
        onAuthSuccess(res.snapshot);
      } else {
        const res = await api.login({ identifier, password });
        setAuthToken(res.token);
        rememberIdentifier(res.snapshot.user.handle);
        onAuthSuccess(res.snapshot);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-surface text-ink antialiased transition-colors">
      {/* Clean Three-Zone-Compatible Entry Header */}
      <header className="w-full px-4 sm:px-8 py-4">
        <div className="mx-auto max-w-6xl flex items-center justify-between gap-4">
          <div className="inline-flex items-center gap-2.5 shrink-0">
            <img src="/icon.svg" alt="" className="w-8 h-8 rounded-xl" />
            <span className="font-display text-lg font-bold tracking-tight text-ink whitespace-nowrap">
              Anbarr Pay
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={onToggleTheme}
              className="w-10 h-10 rounded-full border border-border bg-surface-card hover:bg-surface-muted text-ink-muted flex items-center justify-center transition-colors cursor-pointer"
            >
              <span className="material-symbols-outlined text-[19px]">
                {theme === 'dark' ? 'light_mode' : 'dark_mode'}
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Fintech Two-Column Security & Identity Architecture */}
      <main className="flex-1 flex items-center justify-center px-4 sm:px-8 py-4 sm:py-8">
        <div className="w-full max-w-6xl grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-stretch">
          {/* Left Trust Anchor Column (desktop only so mobile focuses immediately on auth/PIN action) */}
          <section className="hidden lg:flex lg:col-span-5 rounded-3xl bg-gradient-to-br from-[#0B102D] via-[#1C2A6E] to-[#2B3FE0] text-white p-7 sm:p-9 flex-col justify-between relative overflow-hidden min-h-[580px]">
            <div
              aria-hidden="true"
              className="absolute -right-14 -top-14 w-56 h-56 rounded-full bg-white/10 pointer-events-none"
            />
            <div
              aria-hidden="true"
              className="absolute right-6 top-12 w-40 h-40 rounded-full bg-amber-400/20 pointer-events-none"
            />
            <div
              aria-hidden="true"
              className="absolute left-10 -bottom-20 w-48 h-48 rounded-full bg-amber-400/15 pointer-events-none"
            />
            <img
              src="/assets/extracted_dune_silhouette.png"
              alt=""
              aria-hidden="true"
              referrerPolicy="no-referrer"
              className="pointer-events-none select-none absolute right-28 sm:right-36 lg:right-44 bottom-3 lg:bottom-44 w-24 sm:w-28 lg:w-28 h-auto opacity-85"
            />
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-gradient-to-r from-[#0B102D]/80 via-[#0E1538]/35 to-transparent pointer-events-none"
            />

            <div className="relative z-10 space-y-4 pr-4 sm:pr-8 lg:pr-4">
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-amber-300 tracking-wide">
                <span className="material-symbols-outlined text-[16px]">verified_user</span>
                <span>Protected SLE Wallet</span>
              </div>

              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight leading-tight text-balance">
                {lockedUser
                  ? 'Your vault is locked.'
                  : onboardingUser
                    ? 'Set your vault credentials.'
                    : 'Your SLE cash-flow vault, protected from the first tap.'}
              </h1>

              {lockedUser ? (
                <p className="text-sm text-white/80 leading-relaxed max-w-sm">
                  Confirm your identity to reveal balances, issue virtual cards, and approve outgoing transfers.
                </p>
              ) : onboardingUser ? (
                <p className="text-sm text-white/80 leading-relaxed max-w-sm">
                  Protect every sign-in and embedded checkout payment with a {APP_LOCK_CONFIG.pinLength}-digit PIN and optional device passkey.
                </p>
              ) : (
                <blockquote className="space-y-1.5 pt-1 max-w-md">
                  <p className="text-sm text-white/90 leading-relaxed">
                    “{dailyWisdom.quote}”
                  </p>
                  <footer className="text-xs font-semibold text-amber-300/95 text-right">
                    — {dailyWisdom.author}
                  </footer>
                </blockquote>
              )}
            </div>

            {/* Unboxed Architectural Security Perimeter (Zero Pill / Card-in-Card Clutter) */}
            <dl className="relative z-10 hidden lg:block divide-y divide-white/12 pt-6 mt-8 border-t border-white/15 text-xs">
              <div className="py-3 flex items-center justify-between gap-4">
                <dt className="font-semibold text-white">ISO 9564-1 Vault PIN</dt>
                <dd className="text-white/75 text-right">Scrypt-hashed · Exponential lockout</dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-4">
                <dt className="font-semibold text-white">FIDO2 Passkeys</dt>
                <dd className="text-white/75 text-right">Biometrics stay inside device enclave</dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-4">
                <dt className="font-semibold text-white">Dynamic-Linked SCA</dt>
                <dd className="text-white/75 text-right">120s cryptographic proof per payout</dd>
              </div>
            </dl>
          </section>

          {/* Right Action Zone */}
          <section className="lg:col-span-7 bg-surface-card border border-border rounded-3xl p-6 sm:p-10 flex flex-col justify-between">
            <div className="space-y-6">
              {pendingPayCode && !lockedUser && !onboardingUser && (
                <div className="p-3.5 rounded-2xl bg-primary-soft border border-primary/20 flex items-center gap-3 text-xs">
                  <span className="material-symbols-outlined text-primary text-[18px] shrink-0">
                    qr_code_2
                  </span>
                  <div>
                    <span className="font-semibold text-ink">Payment code {pendingPayCode} ready.</span>{' '}
                    <span className="text-ink-muted">Verify to review and pay.</span>
                  </div>
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="p-3.5 rounded-2xl bg-danger-soft border border-danger/25 text-danger text-xs font-medium flex items-center gap-2.5"
                >
                  <span className="material-symbols-outlined text-[17px] shrink-0">error</span>
                  <span>{error}</span>
                </div>
              )}

              {infoMsg && (
                <div
                  role="status"
                  className="p-3.5 rounded-2xl bg-success-soft border border-success/25 text-success text-xs font-medium flex items-center gap-2.5"
                >
                  <span className="material-symbols-outlined text-[17px] shrink-0">check_circle</span>
                  <span>{infoMsg}</span>
                </div>
              )}

              {/* CASE 1: SESSION LOCKED — RECOGNIZED IDENTITY + TEMPORARY MODAL LAUNCH */}
              {lockedUser ? (
                <div className="space-y-7 py-2">
                  <div className="flex items-center justify-between gap-4 pb-5 border-b border-border">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <span className="w-12 h-12 rounded-full bg-gradient-to-br from-[#0E1538] to-[#2B3FE0] text-white font-display text-sm font-bold flex items-center justify-center shrink-0">
                        {getInitials(lockedUser.name)}
                      </span>
                      <div className="min-w-0">
                        <h2 className="font-display text-lg font-bold text-ink truncate">
                          {lockedUser.name}
                        </h2>
                        <div className="text-xs text-ink-muted flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-ink">{lockedUser.handle}</span>
                          <span aria-hidden="true">·</span>
                          <span>Recognized on {deviceLabel}</span>
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setChallengeOpen(false);
                        onSwitchAccount();
                      }}
                      className="text-xs font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Switch account
                    </button>
                  </div>

                  <div className="space-y-4">
                    <div className="space-y-1.5">
                      <div className="font-display text-xl font-bold text-ink">
                        Ready to continue
                      </div>
                      <p className="text-sm text-ink-muted leading-relaxed">
                        Verify with your {biometricsAvailable && lockedUser.biometricsEnabled ? `fingerprint sensor or ${APP_LOCK_CONFIG.pinLength}-digit PIN` : `${APP_LOCK_CONFIG.pinLength}-digit PIN`}. Biometric data stays safely on your device.
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={openLockedChallenge}
                      className="w-full h-13 rounded-2xl bg-primary hover:bg-primary-hover active:scale-[0.99] text-on-primary text-sm font-semibold inline-flex items-center justify-center gap-2.5 transition-all cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[20px]">
                        {biometricsAvailable && lockedUser.biometricsEnabled ? 'fingerprint' : 'dialpad'}
                      </span>
                      <span>
                        {biometricsAvailable && lockedUser.biometricsEnabled
                          ? 'Unlock with PIN or Fingerprint'
                          : `Enter ${APP_LOCK_CONFIG.pinLength}-Digit PIN`}
                      </span>
                    </button>

                    <div className="flex items-center justify-between pt-2 text-xs text-ink-muted">
                      <span>Balances stay hidden until verified</span>
                      <button
                        type="button"
                        onClick={() => {
                          setAuthTab('login');
                          setUsePasswordLogin(true);
                          onSwitchAccount();
                        }}
                        className="font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap"
                      >
                        Forgot PIN?
                      </button>
                    </div>
                  </div>
                </div>
              ) : onboardingUser ? (
                /* CASE 2: REQUIRED PIN & OPTIONAL BIOMETRICS SETUP BEFORE HOMEPAGE */
                <div className="space-y-6">
                  <div className="pb-4 border-b border-border flex items-center justify-between gap-3">
                    <div>
                      <h2 className="font-display text-xl font-bold text-ink">
                        {setupStage === 'choose'
                          ? `Create your ${APP_LOCK_CONFIG.pinLength}-digit PIN`
                          : setupStage === 'confirm'
                            ? `Confirm your ${APP_LOCK_CONFIG.pinLength}-digit PIN`
                            : 'Add Fingerprint / Passkey'}
                      </h2>
                      <p className="text-xs text-ink-muted mt-1">
                        {setupStage === 'choose'
                          ? 'Avoid identical or sequential numbers.'
                          : setupStage === 'confirm'
                            ? `Verifying PIN for ${onboardingUser.handle}`
                            : 'Optional 1-tap unlock for faster sign-ins and checkout approvals'}
                      </p>
                    </div>
                    <span className="text-xs font-semibold text-ink-subtle tabular-nums whitespace-nowrap">
                      {setupStage === 'biometric' ? 'Step 2 of 2' : 'Step 1 of 2'}
                    </span>
                  </div>

                  {setupStage === 'choose' && (
                    <PinPad
                      value={firstPin}
                      onChange={(val) => {
                        setFirstPin(val);
                        if (error) setError(null);
                      }}
                      onComplete={handleFirstPinComplete}
                      disabled={busy}
                      error={Boolean(error)}
                      label={`Choose ${APP_LOCK_CONFIG.pinLength} digits for your Anbarr vault`}
                    />
                  )}

                  {setupStage === 'confirm' && (
                    <div className="space-y-4">
                      <PinPad
                        value={confirmPin}
                        onChange={(val) => {
                          setConfirmPin(val);
                          if (error) setError(null);
                        }}
                        onComplete={handleConfirmPinComplete}
                        disabled={busy}
                        error={Boolean(error)}
                        label={busy ? 'Securing vault PIN...' : `Re-enter your ${APP_LOCK_CONFIG.pinLength}-digit PIN to confirm`}
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setFirstPin('');
                          setConfirmPin('');
                          setError(null);
                          setSetupStage('choose');
                        }}
                        className="w-full text-center text-xs font-semibold text-primary hover:underline cursor-pointer"
                      >
                        Choose a different PIN
                      </button>
                    </div>
                  )}

                  {setupStage === 'biometric' && (
                    <div className="space-y-5">
                      <div className="py-4 text-center space-y-3">
                        <div className="w-16 h-16 mx-auto rounded-full bg-primary-soft text-primary flex items-center justify-center">
                          <span className="material-symbols-outlined text-[32px]">fingerprint</span>
                        </div>
                        <div className="space-y-1.5">
                          <div className="font-display text-lg font-bold text-ink">
                            Unlock with {deviceLabel}
                          </div>
                          <p className="text-xs text-ink-muted max-w-sm mx-auto leading-relaxed">
                            Your fingerprint or face data stays encrypted on your device. Anbarr Pay only receives a cryptographic proof.
                          </p>
                        </div>
                      </div>

                      <div className="space-y-2.5">
                        <button
                          type="button"
                          disabled={biometricBusy}
                          onClick={handleEnrollBiometricDuringSetup}
                          className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-[20px]">fingerprint</span>
                          <span>{biometricBusy ? 'Confirm on your device...' : 'Enable Biometric Unlock'}</span>
                        </button>

                        <button
                          type="button"
                          disabled={biometricBusy}
                          onClick={() => {
                            if (setupSnapshot) onSecurityComplete(setupSnapshot);
                          }}
                          className="w-full h-11 rounded-2xl border border-border hover:bg-surface-muted text-sm font-semibold text-ink transition-colors cursor-pointer"
                        >
                          Skip for now · Continue with PIN
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                /* CASE 3: STREAMLINED SIGN IN / CREATE ACCOUNT */
                <div className="space-y-6">
                  <div className="flex items-center justify-between gap-4 pb-4 border-b border-border">
                    <div>
                      <h2 className="font-display text-xl font-bold text-ink">
                        {authTab === 'login' ? 'Sign in to Anbarr Pay' : 'Open your SLE wallet'}
                      </h2>
                      <p className="text-xs text-ink-muted mt-0.5">
                        {authTab === 'login'
                          ? `Use your ${APP_LOCK_CONFIG.pinLength}-digit PIN, device fingerprint, or password`
                          : 'Set up your personal or merchant wallet in under a minute'}
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-1 p-1 bg-surface-muted rounded-xl shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setAuthTab('login');
                          setError(null);
                        }}
                        className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                          authTab === 'login'
                            ? 'bg-surface-card text-ink shadow-xs'
                            : 'text-ink-muted hover:text-ink'
                        }`}
                      >
                        Sign In
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAuthTab('register');
                          setError(null);
                        }}
                        className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                          authTab === 'register'
                            ? 'bg-surface-card text-ink shadow-xs'
                            : 'text-ink-muted hover:text-ink'
                        }`}
                      >
                        Register
                      </button>
                    </div>
                  </div>

                  {authTab === 'login' ? (
                    <div className="space-y-5">
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <label htmlFor="entry-id" className="text-xs font-semibold text-ink">
                            Account @handle or email
                          </label>
                          {isRecognizedDevice && (
                            <span className="text-[11px] font-medium text-success">
                              Recognized on {deviceLabel}
                            </span>
                          )}
                        </div>
                        <input
                          id="entry-id"
                          type="text"
                          required
                          value={identifier}
                          onChange={(e) => {
                            setIdentifier(e.target.value);
                            if (error) setError(null);
                          }}
                          placeholder="@handle or email@example.com"
                          className="w-full h-12 px-4 rounded-2xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
                        />
                      </div>

                      {!usePasswordLogin ? (
                        <div className="space-y-4">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void openSignInChallenge()}
                            className="w-full h-13 rounded-2xl bg-primary hover:bg-primary-hover active:scale-[0.99] disabled:opacity-60 text-on-primary text-sm font-semibold inline-flex items-center justify-center gap-2.5 transition-all cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-[20px]">
                              {biometricsAvailable ? 'fingerprint' : 'dialpad'}
                            </span>
                            <span>
                              {busy
                                ? 'Checking account...'
                                : biometricsAvailable
                                  ? 'Continue with PIN or Fingerprint'
                                  : `Continue with ${APP_LOCK_CONFIG.pinLength}-Digit PIN`}
                            </span>
                          </button>

                          <div className="pt-2 flex items-center justify-between gap-3 text-xs">
                            <span className="text-ink-muted">
                              Verifies PIN while listening for biometrics
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setUsePasswordLogin(true);
                                setError(null);
                              }}
                              className="font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap shrink-0"
                            >
                              Use password
                            </button>
                          </div>
                        </div>
                      ) : (
                        <form onSubmit={handlePasswordOrRegisterSubmit} className="space-y-4">
                          <div>
                            <div className="flex items-center justify-between gap-2 mb-1.5">
                              <label
                                htmlFor="entry-password"
                                className="text-xs font-semibold text-ink"
                              >
                                Password
                              </label>
                              <button
                                type="button"
                                onClick={() => {
                                  setUsePasswordLogin(false);
                                  setError(null);
                                }}
                                className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                              >
                                Use PIN or Fingerprint instead
                              </button>
                            </div>
                            <div className="relative">
                              <input
                                id="entry-password"
                                type={showPassword ? 'text' : 'password'}
                                required
                                minLength={8}
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                placeholder="Enter your password"
                                className="w-full h-12 pl-4 pr-11 rounded-2xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
                              />
                              <button
                                type="button"
                                aria-label={showPassword ? 'Hide password' : 'Show password'}
                                onClick={() => setShowPassword(!showPassword)}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 w-9 h-9 flex items-center justify-center text-ink-subtle hover:text-ink cursor-pointer"
                              >
                                <span className="material-symbols-outlined text-[18px]">
                                  {showPassword ? 'visibility_off' : 'visibility'}
                                </span>
                              </button>
                            </div>
                          </div>

                          <div className="flex flex-col sm:flex-row gap-2.5">
                            <button
                              type="submit"
                              disabled={busy}
                              className="flex-1 h-12 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold transition-colors cursor-pointer"
                            >
                              {busy ? 'Signing in...' : 'Sign In'}
                            </button>

                            {biometricsAvailable && (
                              <button
                                type="button"
                                disabled={busy || biometricBusy}
                                onClick={handleBiometricSignIn}
                                className="h-12 px-4 rounded-2xl border border-border hover:bg-surface-muted text-xs sm:text-sm font-semibold text-ink inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                              >
                                <span className="material-symbols-outlined text-[19px] text-primary">
                                  fingerprint
                                </span>
                                <span>Fingerprint</span>
                              </button>
                            )}
                          </div>
                        </form>
                      )}
                    </div>
                  ) : (
                    <form onSubmit={handlePasswordOrRegisterSubmit} className="space-y-4">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                        <div>
                          <label htmlFor="reg-name" className="block text-xs font-semibold text-ink mb-1.5">
                            Full or Business Name
                          </label>
                          <input
                            id="reg-name"
                            type="text"
                            required
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder="e.g. Salone Roasters"
                            className="w-full h-11 px-3.5 rounded-xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
                          />
                        </div>

                        <div>
                          <label htmlFor="reg-handle" className="block text-xs font-semibold text-ink mb-1.5">
                            Anbarr @handle
                          </label>
                          <div className="flex items-center h-11 px-3.5 rounded-xl border border-border bg-surface focus-within:border-primary">
                            <span className="text-sm text-ink-subtle font-mono mr-1">@</span>
                            <input
                              id="reg-handle"
                              type="text"
                              required
                              value={handle}
                              onChange={(e) =>
                                setHandle(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))
                              }
                              placeholder="yourname"
                              className="w-full bg-transparent text-sm text-ink font-mono placeholder:text-ink-subtle focus:outline-none"
                            />
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                        <div>
                          <label htmlFor="reg-email" className="block text-xs font-semibold text-ink mb-1.5">
                            Email Address
                          </label>
                          <input
                            id="reg-email"
                            type="email"
                            required
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            placeholder="you@business.sl"
                            className="w-full h-11 px-3.5 rounded-xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
                          />
                        </div>

                        <div>
                          <label htmlFor="reg-phone" className="block text-xs font-semibold text-ink mb-1.5">
                            Phone Number (Optional)
                          </label>
                          <input
                            id="reg-phone"
                            type="tel"
                            value={phone}
                            onChange={(e) => setPhone(e.target.value)}
                            placeholder="+232 76 000 000"
                            className="w-full h-11 px-3.5 rounded-xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
                          />
                        </div>
                      </div>

                      <div>
                        <span className="block text-xs font-semibold text-ink mb-1.5">Account Role</span>
                        <div className="grid grid-cols-2 gap-3">
                          <button
                            type="button"
                            onClick={() => setRole('merchant')}
                            className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                              role === 'merchant'
                                ? 'border-primary bg-primary-soft/60 text-ink'
                                : 'border-border bg-surface text-ink-muted hover:border-border-strong'
                            }`}
                          >
                            <div className="text-xs font-semibold text-ink">Business / Merchant</div>
                            <div className="text-[11px] text-ink-muted mt-0.5">
                              Gateway checkout, payouts, cards
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => setRole('buyer')}
                            className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                              role === 'buyer'
                                ? 'border-primary bg-primary-soft/60 text-ink'
                                : 'border-border bg-surface text-ink-muted hover:border-border-strong'
                            }`}
                          >
                            <div className="text-xs font-semibold text-ink">Personal Wallet</div>
                            <div className="text-[11px] text-ink-muted mt-0.5">
                              Send money, pay bills, cards
                            </div>
                          </button>
                        </div>
                      </div>

                      <div>
                        <label htmlFor="reg-password" className="block text-xs font-semibold text-ink mb-1.5">
                          Password
                        </label>
                        <div className="relative">
                          <input
                            id="reg-password"
                            type={showPassword ? 'text' : 'password'}
                            required
                            minLength={8}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder="Minimum 8 characters"
                            className="w-full h-11 pl-3.5 pr-11 rounded-xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
                          />
                          <button
                            type="button"
                            aria-label={showPassword ? 'Hide password' : 'Show password'}
                            onClick={() => setShowPassword(!showPassword)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center text-ink-subtle hover:text-ink cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-[18px]">
                              {showPassword ? 'visibility_off' : 'visibility'}
                            </span>
                          </button>
                        </div>
                      </div>

                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold transition-colors cursor-pointer"
                      >
                        {busy ? 'Creating account...' : 'Continue to PIN & Biometrics'}
                      </button>
                    </form>
                  )}
                </div>
              )}
            </div>

            {/* Minimal Copyright Footer */}
            <div className="pt-5 mt-6 border-t border-border flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-subtle">
              <span>© {new Date().getFullYear()} Anbarr Pay. All rights reserved.</span>
              <span>Privacy · Terms</span>
            </div>
          </section>
        </div>
      </main>

      <SecurityChallengeModal
        open={challengeOpen}
        context={challengeContext}
        onClose={() => setChallengeOpen(false)}
      />
    </div>
  );
};
