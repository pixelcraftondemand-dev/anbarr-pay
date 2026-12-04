import React, { useEffect, useState } from 'react';
import { api, setAuthToken } from '../../lib/api';
import {
  enrollDeviceBiometric,
  isPlatformBiometricsSupported,
  signInWithDeviceBiometric,
} from '../../lib/webauthn';
import { AccountRole, UserProfile, WorkspaceSnapshot } from '../../types';
import { PinPad } from '../PinPad';
import { PWAInstallButton } from '../PWAInstallButton';
import { getDailyWisdom, getLocalDateKey } from '../../lib/dailyWisdom';

const LAST_HANDLE_STORAGE_KEY = 'anbarr_last_identifier';

interface AuthEntryScreenProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  pendingPayCode: string | null;
  /** When set, user already has an in-memory session that is locked behind PIN / Biometrics */
  lockedUser: UserProfile | null;
  /** When set, user just signed in/registered and must set their 6-digit PIN (and optional biometrics) before seeing homepage */
  onboardingUser: UserProfile | null;
  onAuthSuccess: (snapshot: WorkspaceSnapshot) => void;
  onUnlockSuccess: (snapshot: WorkspaceSnapshot) => void;
  onSecurityComplete: (snapshot: WorkspaceSnapshot) => void;
  onSwitchAccount: () => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'AP';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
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
}) => {
  const [authTab, setAuthTab] = useState<'login' | 'register'>('login');
  const [loginMethod, setLoginMethod] = useState<'pin' | 'password'>('pin');

  // Remember non-sensitive last handle for quick PIN/Fingerprint sign-in
  const [identifier, setIdentifier] = useState(() => {
    try {
      return localStorage.getItem(LAST_HANDLE_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Registration fields
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<AccountRole>('merchant');

  // PIN states
  const [loginPin, setLoginPin] = useState('');
  const [unlockPin, setUnlockPin] = useState('');
  const [setupStage, setSetupStage] = useState<'choose' | 'confirm' | 'biometric'>('choose');
  const [firstPin, setFirstPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [setupSnapshot, setSetupSnapshot] = useState<WorkspaceSnapshot | null>(null);

  const [biometricsAvailable, setBiometricsAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [dateKey, setDateKey] = useState(() => getLocalDateKey());

  useEffect(() => {
    isPlatformBiometricsSupported().then(setBiometricsAvailable);
    const interval = window.setInterval(() => {
      const nextKey = getLocalDateKey();
      setDateKey((prev) => (prev === nextKey ? prev : nextKey));
    }, 60_000);
    return () => window.clearInterval(interval);
  }, []);

  const dailyWisdom = getDailyWisdom(new Date(`${dateKey}T12:00:00`));

  const rememberIdentifier = (val: string) => {
    try {
      if (val.trim()) {
        localStorage.setItem(LAST_HANDLE_STORAGE_KEY, val.trim());
      }
    } catch {
      // ignore storage failure
    }
  };

  // --- LOCKED WALLET UNLOCK HANDLERS ---
  const handleUnlockPinComplete = async (pin: string) => {
    setError(null);
    setBusy(true);
    try {
      const res = await api.verifyPin(pin);
      setUnlockPin('');
      onUnlockSuccess(res.snapshot);
    } catch (err) {
      setUnlockPin('');
      setError(err instanceof Error ? err.message : 'Incorrect 6-digit PIN.');
    } finally {
      setBusy(false);
    }
  };

  const handleUnlockBiometric = async () => {
    if (!lockedUser) return;
    setError(null);
    setBiometricBusy(true);
    try {
      const res = await signInWithDeviceBiometric(lockedUser.handle);
      setAuthToken(res.token);
      onUnlockSuccess(res.snapshot);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fingerprint verification failed.');
    } finally {
      setBiometricBusy(false);
    }
  };

  // --- ONBOARDING SECURITY SETUP HANDLERS ---
  const handleFirstPinComplete = (pin: string) => {
    setError(null);
    setFirstPin(pin);
    setConfirmPin('');
    setSetupStage('confirm');
  };

  const handleConfirmPinComplete = async (pin: string) => {
    if (pin !== firstPin) {
      setConfirmPin('');
      setError('PINs did not match. Re-enter your 6-digit PIN.');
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
      setError(err instanceof Error ? err.message : 'Unable to save 6-digit PIN.');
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
      setInfoMsg('Fingerprint passkey linked to your wallet.');
      setTimeout(() => {
        onSecurityComplete(nextSnapshot);
      }, 650);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to enable biometrics.');
    } finally {
      setBiometricBusy(false);
    }
  };

  // --- UNAUTHENTICATED LOGIN / REGISTER HANDLERS ---
  const handlePinSignIn = async (pin: string) => {
    const cleanId = identifier.trim();
    if (!cleanId) {
      setLoginPin('');
      setError('Enter your @handle or email first.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await api.loginWithPin({ identifier: cleanId, pin });
      setAuthToken(res.token);
      rememberIdentifier(res.snapshot.user.handle);
      setLoginPin('');
      onAuthSuccess(res.snapshot);
    } catch (err) {
      setLoginPin('');
      setError(err instanceof Error ? err.message : 'Unable to sign in with PIN.');
    } finally {
      setBusy(false);
    }
  };

  const handleBiometricSignIn = async () => {
    const cleanId = identifier.trim();
    if (!cleanId) {
      setError('Enter your @handle or email first so we can verify your fingerprint passkey.');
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
      {/* Minimal Top Bar */}
      <header className="w-full px-4 sm:px-6 lg:px-8 py-4">
        <div className="mx-auto max-w-5xl flex items-center justify-between gap-4">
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

      {/* Main Preceding Authentication Canvas */}
      <main className="flex-1 flex items-center justify-center px-4 sm:px-6 lg:px-8 py-4 sm:py-8">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10 items-stretch">
          {/* Left Identity & Security Showcase */}
          <section className="lg:col-span-5 rounded-3xl bg-gradient-to-br from-[#0E1538] via-[#1C2A6E] to-[#2B3FE0] text-white p-6 sm:p-8 flex flex-col justify-between relative overflow-hidden">
            <div
              aria-hidden="true"
              className="absolute -right-14 -top-14 w-56 h-56 rounded-full bg-white/10 pointer-events-none"
            />
            <div
              aria-hidden="true"
              className="absolute left-10 -bottom-20 w-48 h-48 rounded-full bg-amber-400/15 pointer-events-none"
            />

            <div className="relative space-y-4">
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-amber-300 tracking-wide">
                <span className="material-symbols-outlined text-[16px]">verified_user</span>
                <span>Protected SLE Wallet</span>
              </div>

              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight leading-tight text-balance">
                {lockedUser
                  ? 'Wallet locked for your protection.'
                  : onboardingUser
                    ? 'Secure your wallet before entering.'
                    : 'Your SLE cash-flow vault, protected from the first tap.'}
              </h1>

              {lockedUser ? (
                <p className="text-sm text-white/80 leading-relaxed">
                  Verify your 6-digit PIN or device fingerprint to reveal your balances and resume transfers.
                </p>
              ) : onboardingUser ? (
                <p className="text-sm text-white/80 leading-relaxed">
                  Add a 6-digit PIN and optional device fingerprint so only you can unlock your funds.
                </p>
              ) : (
                <blockquote className="space-y-1.5 pt-1">
                  <p className="text-sm text-white/85 leading-relaxed">
                    “{dailyWisdom.quote}”
                  </p>
                  <footer className="text-xs font-semibold text-amber-300/95 text-right">
                    — {dailyWisdom.author}
                  </footer>
                </blockquote>
              )}
            </div>

            <div className="relative hidden lg:grid grid-cols-1 gap-3 pt-8 mt-8 border-t border-white/15">
              <div className="flex items-start gap-3">
                <span className="w-9 h-9 rounded-xl bg-amber-400/20 text-amber-300 flex items-center justify-center shrink-0">
                  <span className="material-symbols-outlined text-[18px]">dialpad</span>
                </span>
                <div>
                  <div className="text-sm font-semibold">6-Digit Vault PIN</div>
                  <div className="text-xs text-white/75">
                    Server-hashed PIN with automatic lockout protection
                  </div>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <span className="w-9 h-9 rounded-xl bg-white/15 text-white flex items-center justify-center shrink-0">
                  <span className="material-symbols-outlined text-[18px]">fingerprint</span>
                </span>
                <div>
                  <div className="text-sm font-semibold">Biometric Fingerprint Unlock</div>
                  <div className="text-xs text-white/75">
                    Hardware-backed WebAuthn passkeys on supported devices
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Right Interactive Security / Auth Card */}
          <section className="lg:col-span-7 bg-surface-card border border-border rounded-3xl p-6 sm:p-8 flex flex-col justify-center">
            {pendingPayCode && !lockedUser && !onboardingUser && (
              <div className="mb-5 p-3.5 rounded-2xl bg-primary-soft border border-primary/20 flex items-center gap-3 text-xs">
                <span className="material-symbols-outlined text-primary text-[18px] shrink-0">
                  qr_code_2
                </span>
                <div>
                  <span className="font-semibold text-ink">Payment code {pendingPayCode} ready.</span>{' '}
                  <span className="text-ink-muted">Authenticate to review and pay.</span>
                </div>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="mb-5 p-3.5 rounded-2xl bg-danger-soft border border-danger/20 text-danger text-xs font-medium flex items-center gap-2.5"
              >
                <span className="material-symbols-outlined text-[17px] shrink-0">error</span>
                <span>{error}</span>
              </div>
            )}

            {infoMsg && (
              <div
                role="status"
                className="mb-5 p-3.5 rounded-2xl bg-success-soft border border-success/20 text-success text-xs font-medium flex items-center gap-2.5"
              >
                <span className="material-symbols-outlined text-[17px] shrink-0">check_circle</span>
                <span>{infoMsg}</span>
              </div>
            )}

            {/* CASE 1: SESSION LOCKED SCREEN */}
            {lockedUser ? (
              <div className="space-y-6">
                <div className="flex items-center justify-between gap-3 pb-4 border-b border-border">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-11 h-11 rounded-full bg-gradient-to-br from-[#1C2A6E] to-[#2B3FE0] text-white font-display text-sm font-bold flex items-center justify-center shrink-0">
                      {getInitials(lockedUser.name)}
                    </span>
                    <div className="min-w-0">
                      <h2 className="font-display text-base font-bold text-ink truncate">
                        {lockedUser.name}
                      </h2>
                      <p className="text-xs font-mono text-ink-muted truncate">{lockedUser.handle}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setUnlockPin('');
                      setError(null);
                      onSwitchAccount();
                    }}
                    className="text-xs font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap"
                  >
                    Switch account
                  </button>
                </div>

                <PinPad
                  value={unlockPin}
                  onChange={setUnlockPin}
                  onComplete={handleUnlockPinComplete}
                  disabled={busy || biometricBusy}
                  error={Boolean(error)}
                  label={busy ? 'Verifying 6-digit PIN...' : 'Enter your 6-digit PIN to unlock'}
                  showBiometricKey={biometricsAvailable && lockedUser.biometricsEnabled}
                  onBiometricPress={handleUnlockBiometric}
                  biometricLoading={biometricBusy}
                />

                {biometricsAvailable && lockedUser.biometricsEnabled && (
                  <button
                    type="button"
                    disabled={busy || biometricBusy}
                    onClick={handleUnlockBiometric}
                    className="w-full h-12 rounded-2xl border border-primary/30 bg-primary-soft/60 hover:bg-primary-soft text-primary text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <span className="material-symbols-outlined text-[20px]">fingerprint</span>
                    <span>{biometricBusy ? 'Scanning fingerprint...' : 'Unlock with Fingerprint'}</span>
                  </button>
                )}
              </div>
            ) : onboardingUser ? (
              /* CASE 2: REQUIRED 6-DIGIT PIN & OPTIONAL BIOMETRICS SETUP BEFORE HOMEPAGE */
              <div className="space-y-6">
                <div className="pb-4 border-b border-border flex items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-xl font-bold text-ink">
                      {setupStage === 'choose'
                        ? 'Create your 6-digit PIN'
                        : setupStage === 'confirm'
                          ? 'Confirm your 6-digit PIN'
                          : 'Enable Fingerprint Unlock'}
                    </h2>
                    <p className="text-xs text-ink-muted mt-1">
                      Signed in as <span className="font-mono text-ink">{onboardingUser.handle}</span>
                    </p>
                  </div>
                  <span className="text-xs font-semibold text-ink-subtle tabular-nums">
                    {setupStage === 'biometric' ? 'Step 2 of 2' : 'Step 1 of 2'}
                  </span>
                </div>

                {setupStage === 'choose' && (
                  <PinPad
                    value={firstPin}
                    onChange={setFirstPin}
                    onComplete={handleFirstPinComplete}
                    disabled={busy}
                    label="Choose 6 digits for fast wallet access"
                  />
                )}

                {setupStage === 'confirm' && (
                  <div className="space-y-4">
                    <PinPad
                      value={confirmPin}
                      onChange={setConfirmPin}
                      onComplete={handleConfirmPinComplete}
                      disabled={busy}
                      error={Boolean(error)}
                      label={busy ? 'Securing PIN...' : 'Re-enter your 6-digit PIN to confirm'}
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
                      Start over with a different PIN
                    </button>
                  </div>
                )}

                {setupStage === 'biometric' && (
                  <div className="space-y-5">
                    <div className="p-5 rounded-2xl bg-surface-muted border border-border text-center space-y-3">
                      <div className="w-14 h-14 mx-auto rounded-2xl bg-primary-soft text-primary flex items-center justify-center">
                        <span className="material-symbols-outlined text-[30px]">fingerprint</span>
                      </div>
                      <div className="space-y-1">
                        <div className="font-display text-base font-bold text-ink">
                          Link Fingerprint / Biometrics
                        </div>
                        <p className="text-xs text-ink-muted max-w-sm mx-auto leading-relaxed">
                          Unlock Anbarr Pay with your device fingerprint or Face ID in addition to your 6-digit PIN.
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
                        <span>{biometricBusy ? 'Waiting for sensor...' : 'Enable Fingerprint'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={biometricBusy}
                        onClick={() => {
                          if (setupSnapshot) onSecurityComplete(setupSnapshot);
                        }}
                        className="w-full h-11 rounded-2xl border border-border hover:bg-surface-muted text-sm font-semibold text-ink transition-colors cursor-pointer"
                      >
                        Continue to Wallet with PIN Only
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* CASE 3: INITIAL AUTHENTICATION (SIGN IN WITH PIN / BIOMETRICS / PASSWORD OR REGISTER) */
              <div className="space-y-5">
                <div className="grid grid-cols-2 gap-1 p-1 bg-surface-muted rounded-2xl">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthTab('login');
                      setError(null);
                    }}
                    className={`h-10 text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap ${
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
                    className={`h-10 text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap ${
                      authTab === 'register'
                        ? 'bg-surface-card text-ink shadow-xs'
                        : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    Create Account
                  </button>
                </div>

                {authTab === 'login' ? (
                  <div className="space-y-4">
                    <div>
                      <label htmlFor="entry-id" className="block text-xs font-semibold text-ink mb-1.5">
                        Email or @handle
                      </label>
                      <input
                        id="entry-id"
                        type="text"
                        required
                        value={identifier}
                        onChange={(e) => setIdentifier(e.target.value)}
                        placeholder="@handle or email@example.com"
                        className="w-full h-11 px-3.5 rounded-xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-1 p-1 bg-surface-muted rounded-xl">
                      <button
                        type="button"
                        onClick={() => {
                          setLoginMethod('pin');
                          setError(null);
                        }}
                        className={`h-9 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                          loginMethod === 'pin'
                            ? 'bg-surface-card text-ink shadow-xs'
                            : 'text-ink-muted hover:text-ink'
                        }`}
                      >
                        6-Digit PIN
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setLoginMethod('password');
                          setError(null);
                        }}
                        className={`h-9 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                          loginMethod === 'password'
                            ? 'bg-surface-card text-ink shadow-xs'
                            : 'text-ink-muted hover:text-ink'
                        }`}
                      >
                        Password
                      </button>
                    </div>

                    {loginMethod === 'pin' ? (
                      <div className="space-y-4 pt-1">
                        <PinPad
                          value={loginPin}
                          onChange={setLoginPin}
                          onComplete={handlePinSignIn}
                          disabled={busy || biometricBusy}
                          error={Boolean(error)}
                          label={busy ? 'Signing in...' : 'Enter your 6-digit PIN'}
                          showBiometricKey={biometricsAvailable}
                          onBiometricPress={handleBiometricSignIn}
                          biometricLoading={biometricBusy}
                        />

                        {biometricsAvailable && (
                          <button
                            type="button"
                            disabled={busy || biometricBusy}
                            onClick={handleBiometricSignIn}
                            className="w-full h-11 rounded-2xl border border-primary/30 bg-primary-soft/60 hover:bg-primary-soft text-primary text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <span className="material-symbols-outlined text-[19px]">fingerprint</span>
                            <span>
                              {biometricBusy ? 'Verifying fingerprint...' : 'Sign In with Fingerprint'}
                            </span>
                          </button>
                        )}
                      </div>
                    ) : (
                      <form onSubmit={handlePasswordOrRegisterSubmit} className="space-y-4">
                        <div>
                          <label
                            htmlFor="entry-password"
                            className="block text-xs font-semibold text-ink mb-1.5"
                          >
                            Password
                          </label>
                          <div className="relative">
                            <input
                              id="entry-password"
                              type={showPassword ? 'text' : 'password'}
                              required
                              minLength={8}
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              placeholder="Enter your password"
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
                          {busy ? 'Signing in...' : 'Sign In'}
                        </button>

                        {biometricsAvailable && (
                          <button
                            type="button"
                            disabled={busy || biometricBusy}
                            onClick={handleBiometricSignIn}
                            className="w-full h-11 rounded-2xl border border-border hover:bg-surface-muted text-xs sm:text-sm font-semibold text-ink inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <span className="material-symbols-outlined text-[19px] text-primary">
                              fingerprint
                            </span>
                            <span>Sign In with Fingerprint</span>
                          </button>
                        )}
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
                          className="w-full h-10 px-3 rounded-xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
                        />
                      </div>

                      <div>
                        <label htmlFor="reg-handle" className="block text-xs font-semibold text-ink mb-1.5">
                          Anbarr @handle
                        </label>
                        <div className="flex items-center h-10 px-3 rounded-xl border border-border bg-surface focus-within:border-primary">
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
                          className="w-full h-10 px-3 rounded-xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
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
                          className="w-full h-10 px-3 rounded-xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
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
                            Payment links, payouts, team cards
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
                          className="w-full h-10 pl-3 pr-10 rounded-xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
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
                      {busy ? 'Creating account...' : 'Continue to PIN & Biometrics Setup'}
                    </button>
                  </form>
                )}
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
};
