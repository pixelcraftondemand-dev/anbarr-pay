import React, { useEffect, useRef, useState } from 'react';
import { signInWithPopup } from 'firebase/auth';
import { APP_LOCK_CONFIG } from '../config/appLockConfig';
import { api, setAuthToken } from '../lib/api';
import { auth, googleAuthProvider } from '../lib/firebase';
import { AccountRole, WorkspaceSnapshot } from '../types';

type FlowStep = 'contact' | 'otp' | 'profile' | 'handle' | 'password';

interface FintechAuthFlowProps {
  compact?: boolean;
  initialStep?: 'contact' | 'password';
  defaultHandleHint?: string;
  onSuccess: (snapshot: WorkspaceSnapshot) => void;
  onRememberIdentifier?: (handleOrId: string) => void;
  onStartPinUnlock?: (identifier: string) => Promise<void> | void;
  showGoogleButton?: boolean;
}

function suggestHandleFromName(name: string): string {
  const clean = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);
  if (clean.length >= 3) return clean;
  if (clean.length > 0) return `${clean}_sl`;
  return '';
}

export const FintechAuthFlow: React.FC<FintechAuthFlowProps> = ({
  compact = false,
  initialStep = 'contact',
  defaultHandleHint = '',
  onSuccess,
  onRememberIdentifier,
  onStartPinUnlock,
  showGoogleButton = true,
}) => {
  const [step, setStep] = useState<FlowStep>(initialStep);

  // Step 1: Contact (Phone or Email)
  const [contactInput, setContactInput] = useState(defaultHandleHint);
  const [verifiedChannel, setVerifiedChannel] = useState<'email' | 'phone'>('email');
  const [verifiedContact, setVerifiedContact] = useState('');
  const [destinationMasked, setDestinationMasked] = useState('');
  const [sandboxCode, setSandboxCode] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);

  // Step 2: 6-digit OTP
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const otpRefs = useRef<Array<HTMLInputElement | null>>([]);
  const [signupToken, setSignupToken] = useState('');

  // Step 3: Profile
  const [role, setRole] = useState<AccountRole>('buyer');
  const [name, setName] = useState('');
  const [recoveryEmail, setRecoveryEmail] = useState('');

  // Step 4: @handle claim
  const [handle, setHandle] = useState('');
  const [handleStatus, setHandleStatus] = useState<
    'idle' | 'checking' | 'available' | 'taken' | 'invalid'
  >('idle');
  const [handleMessage, setHandleMessage] = useState<string | null>(null);
  const [handleSuggestions, setHandleSuggestions] = useState<string[]>([]);

  // Password fallback (Sign In / Password Create)
  const [passwordMode, setPasswordMode] = useState<'login' | 'register'>('login');
  const [identifier, setIdentifier] = useState(defaultHandleHint);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  // Debounced live @handle availability check (Cash App $Cashtag style)
  useEffect(() => {
    if (step !== 'handle') return;
    const clean = handle.trim().toLowerCase().replace(/^@+/, '');
    if (!clean) {
      setHandleStatus('idle');
      setHandleMessage(null);
      setHandleSuggestions([]);
      return;
    }
    if (clean.length < 3 || clean.length > 24) {
      setHandleStatus('invalid');
      setHandleMessage('Use 3–24 lowercase letters, numbers, or underscores.');
      setHandleSuggestions([]);
      return;
    }

    setHandleStatus('checking');
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .checkHandleAvailable(clean)
        .then((res) => {
          if (cancelled) return;
          if (res.available) {
            setHandleStatus('available');
            setHandleMessage(`@${res.handle} is available`);
            setHandleSuggestions([]);
          } else {
            setHandleStatus('taken');
            setHandleMessage(res.reason || `@${res.handle} is already taken.`);
            setHandleSuggestions(res.suggestions || []);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setHandleStatus('idle');
            setHandleMessage(null);
          }
        });
    }, 240);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [handle, step]);

  const sendOtpChallenge = async (rawContact: string) => {
    setError(null);
    setInfoMsg(null);
    setBusy(true);
    try {
      const res = await api.startAuthOtp(rawContact);
      if (!res.otpAvailable && res.fallbackToPassword) {
        setIdentifier(res.contact || rawContact.trim());
        setPasswordMode('register');
        if (res.channel === 'email') setRecoveryEmail(res.contact);
        setInfoMsg(
          res.message ||
            'Verification codes are offline right now. Continue with password or Google.',
        );
        setStep('password');
        return;
      }

      setVerifiedChannel(res.channel);
      setVerifiedContact(res.contact);
      setDestinationMasked(res.destinationMasked);
      setSandboxCode(res.sandboxCode || null);
      setOtpDigits(['', '', '', '', '', '']);
      setResendCooldown(30);
      setStep('otp');
      window.setTimeout(() => otpRefs.current[0]?.focus(), 50);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send confirmation code.');
    } finally {
      setBusy(false);
    }
  };

  const handleContactSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = contactInput.trim();
    if (!trimmed) {
      setError('Enter your phone number or email address.');
      return;
    }

    // If user typed a @handle directly, route to PIN unlock when handler is provided
    if (trimmed.startsWith('@') && onStartPinUnlock) {
      setError(null);
      setBusy(true);
      try {
        await onStartPinUnlock(trimmed);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to check account.');
      } finally {
        setBusy(false);
      }
      return;
    }

    await sendOtpChallenge(trimmed);
  };

  const submitOtpCode = async (code: string) => {
    if (busy || !/^\d{6}$/.test(code)) return;
    setError(null);
    setInfoMsg(null);
    setBusy(true);
    try {
      const res = await api.verifyAuthOtp({ contact: verifiedContact, code });
      if (res.status === 'existing_user') {
        setAuthToken(res.token);
        onRememberIdentifier?.(res.snapshot.user.handle);
        onSuccess(res.snapshot);
        return;
      }
      setSignupToken(res.signupToken);
      setVerifiedChannel(res.channel);
      setVerifiedContact(res.contact);
      setStep('profile');
    } catch (err) {
      setOtpDigits(['', '', '', '', '', '']);
      setError(err instanceof Error ? err.message : 'Incorrect verification code.');
      window.setTimeout(() => otpRefs.current[0]?.focus(), 50);
    } finally {
      setBusy(false);
    }
  };

  const handleOtpDigitChange = (index: number, raw: string) => {
    const cleaned = raw.replace(/\D/g, '');
    if (cleaned.length > 1) {
      const pasted = cleaned.slice(0, 6).split('');
      const next = ['', '', '', '', '', ''];
      pasted.forEach((d, idx) => {
        next[idx] = d;
      });
      setOtpDigits(next);
      if (error) setError(null);
      if (pasted.length === 6) {
        void submitOtpCode(next.join(''));
      } else {
        otpRefs.current[Math.min(pasted.length, 5)]?.focus();
      }
      return;
    }

    const next = [...otpDigits];
    next[index] = cleaned;
    setOtpDigits(next);
    if (error) setError(null);

    if (cleaned && index < 5) {
      otpRefs.current[index + 1]?.focus();
    }
    const combined = next.join('');
    if (combined.length === 6) {
      void submitOtpCode(combined);
    }
  };

  const handleOtpKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !otpDigits[index] && index > 0) {
      otpRefs.current[index - 1]?.focus();
    }
  };

  const handleProfileNext = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (name.trim().length < 2) {
      setError('Enter your full or business name.');
      return;
    }
    if (
      verifiedChannel === 'phone' &&
      (!recoveryEmail.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recoveryEmail.trim()))
    ) {
      setError('Enter a valid email address for receipts and recovery.');
      return;
    }
    if (!handle) {
      setHandle(suggestHandleFromName(name));
    }
    setStep('handle');
  };

  const handleCreateWallet = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanHandle = handle.trim().toLowerCase().replace(/^@+/, '');
    if (cleanHandle.length < 3 || cleanHandle.length > 24) {
      setError('Choose a @handle between 3 and 24 characters.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.completeOnboarding({
        signupToken,
        name: name.trim(),
        handle: cleanHandle,
        role,
        ...(verifiedChannel === 'phone' ? { email: recoveryEmail.trim().toLowerCase() } : {}),
      });
      setAuthToken(res.token);
      onRememberIdentifier?.(res.snapshot.user.handle);
      onSuccess(res.snapshot);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create wallet.');
    } finally {
      setBusy(false);
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (passwordMode === 'register') {
        const res = await api.register({
          name: name.trim(),
          handle: handle.trim().toLowerCase().replace(/^@+/, ''),
          email: (recoveryEmail || identifier).trim().toLowerCase(),
          phone: verifiedChannel === 'phone' ? verifiedContact : '',
          role,
          password,
        });
        setAuthToken(res.token);
        onRememberIdentifier?.(res.snapshot.user.handle);
        onSuccess(res.snapshot);
      } else {
        const res = await api.login({ identifier: identifier.trim(), password });
        setAuthToken(res.token);
        onRememberIdentifier?.(res.snapshot.user.handle);
        onSuccess(res.snapshot);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setInfoMsg(null);
    setGoogleBusy(true);
    try {
      const cred = await signInWithPopup(auth, googleAuthProvider);
      const idToken = await cred.user.getIdToken();
      const res = await api.firebaseLogin(idToken);
      setAuthToken(res.token);
      onRememberIdentifier?.(res.snapshot.user.handle);
      onSuccess(res.snapshot);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      if (msg.includes('popup-closed-by-user')) {
        setError('Google sign-in was cancelled.');
      } else if (msg.includes('popup-blocked')) {
        setError('Pop-up was blocked by your browser. Allow pop-ups to sign in with Google.');
      } else {
        setError(msg);
      }
    } finally {
      setGoogleBusy(false);
    }
  };

  const headingClass = compact
    ? 'font-display text-lg font-bold text-ink tracking-tight'
    : 'font-display text-xl sm:text-2xl font-bold text-ink tracking-tight';

  return (
    <div className="space-y-5">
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
          className="p-3.5 rounded-2xl bg-primary-soft border border-primary/20 text-ink text-xs font-medium flex items-center gap-2.5"
        >
          <span className="material-symbols-outlined text-primary text-[17px] shrink-0">info</span>
          <span>{infoMsg}</span>
        </div>
      )}

      {/* STEP 1: CASH APP UNIFIED PHONE OR EMAIL ENTRY */}
      {step === 'contact' && (
        <div className="space-y-5">
          <div className="pb-4 border-b border-border">
            <h2 className={headingClass}>Enter your phone or email</h2>
            <p className="text-xs text-ink-muted mt-1 leading-relaxed">
              Sign in or open a personal or business wallet with a one-time code.
            </p>
          </div>

          <form onSubmit={handleContactSubmit} className="space-y-4">
            <div>
              <label htmlFor="onb-contact" className="block text-xs font-semibold text-ink mb-1.5">
                Phone number or email address
              </label>
              <input
                id="onb-contact"
                type="text"
                autoComplete="username"
                required
                value={contactInput}
                onChange={(e) => {
                  setContactInput(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="+232 76 000 000 or you@example.com"
                className="w-full h-12 px-4 rounded-2xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
              />
            </div>

            <button
              type="submit"
              disabled={busy || googleBusy}
              className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover active:scale-[0.99] disabled:opacity-60 text-on-primary text-sm font-semibold transition-all cursor-pointer"
            >
              {busy ? 'Sending code...' : 'Continue'}
            </button>
          </form>

          <div className="flex items-center justify-between gap-3 text-xs pt-1">
            {onStartPinUnlock ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const id = contactInput.trim();
                  if (!id) {
                    setError('Enter your @handle or email first to unlock with your PIN.');
                    return;
                  }
                  void onStartPinUnlock(id);
                }}
                className="font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap"
              >
                Unlock with {APP_LOCK_CONFIG.pinLength}-digit PIN
              </button>
            ) : (
              <span className="text-ink-muted">Instant verification · No password required</span>
            )}

            <button
              type="button"
              onClick={() => {
                setError(null);
                setInfoMsg(null);
                setIdentifier(contactInput.trim());
                setPasswordMode('login');
                setStep('password');
              }}
              className="font-semibold text-ink-muted hover:text-ink hover:underline cursor-pointer whitespace-nowrap"
            >
              Use password
            </button>
          </div>

          {showGoogleButton && (
            <div className="space-y-3 pt-1">
              <div className="relative flex items-center">
                <div className="flex-1 border-t border-border" />
                <span className="px-3 text-[11px] font-medium text-ink-subtle uppercase tracking-wider">
                  Or
                </span>
                <div className="flex-1 border-t border-border" />
              </div>

              <button
                type="button"
                disabled={busy || googleBusy}
                onClick={() => void handleGoogleSignIn()}
                className="w-full h-12 rounded-2xl border border-border bg-surface hover:bg-surface-muted disabled:opacity-60 text-sm font-semibold text-ink inline-flex items-center justify-center gap-2.5 transition-colors cursor-pointer"
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" className="w-4 h-4 shrink-0">
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.3 0 6.08-1.09 8.11-2.96l-3.88-3.05c-1.09.73-2.49 1.16-4.23 1.16-3.25 0-6.01-2.19-7-5.14H1.01v3.14C3.05 21.2 7.25 24 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5 14.01c-.25-.73-.39-1.51-.39-2.31s.14-1.58.39-2.31V6.25H1.01A11.99 11.99 0 0 0 0 11.7c0 1.93.46 3.75 1.01 5.45l3.99-3.14Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.8 0 3.41.62 4.68 1.83l3.51-3.51C18.08 1.19 15.3 0 12 0 7.25 0 3.05 2.8 1.01 6.25L5 9.39c.99-2.95 3.75-4.64 7-4.64Z"
                  />
                </svg>
                <span>{googleBusy ? 'Connecting Google...' : 'Continue with Google'}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* STEP 2: 6-DIGIT CONFIRMATION CODE */}
      {step === 'otp' && (
        <div className="space-y-5">
          <div className="pb-4 border-b border-border flex items-start justify-between gap-3">
            <div>
              <h2 className={headingClass}>Enter confirmation code</h2>
              <p className="text-xs text-ink-muted mt-1">
                Sent to <span className="font-medium text-ink">{destinationMasked}</span>
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setError(null);
                setSandboxCode(null);
                setStep('contact');
              }}
              className="text-xs font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap shrink-0 min-h-[36px] inline-flex items-center"
            >
              Change
            </button>
          </div>

          {sandboxCode && (
            <div className="p-3.5 rounded-2xl bg-primary-soft border border-primary/20 flex items-center justify-between gap-3 text-xs">
              <div>
                <span className="text-ink-muted">Preview verification code: </span>
                <span className="font-mono font-bold text-ink tracking-wider tabular-nums">
                  {sandboxCode}
                </span>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const digits = sandboxCode.slice(0, 6).split('');
                  setOtpDigits(digits);
                  void submitOtpCode(sandboxCode);
                }}
                className="px-3 py-1.5 rounded-xl bg-surface-card border border-border text-xs font-semibold text-primary hover:bg-surface-muted transition-colors cursor-pointer whitespace-nowrap"
              >
                Fill &amp; verify
              </button>
            </div>
          )}

          <div className="space-y-3">
            <div className="grid grid-cols-6 gap-2 sm:gap-3">
              {otpDigits.map((digit, idx) => (
                <input
                  key={idx}
                  ref={(el) => {
                    otpRefs.current[idx] = el;
                  }}
                  type="text"
                  inputMode="numeric"
                  autoComplete={idx === 0 ? 'one-time-code' : 'off'}
                  maxLength={6}
                  aria-label={`Verification digit ${idx + 1}`}
                  disabled={busy}
                  value={digit}
                  onChange={(e) => handleOtpDigitChange(idx, e.target.value)}
                  onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                  className="h-13 sm:h-14 w-full text-center font-mono text-xl font-bold tabular-nums rounded-2xl border border-border bg-surface text-ink focus:outline-none focus:border-primary disabled:opacity-60"
                />
              ))}
            </div>
          </div>

          <button
            type="button"
            disabled={busy || otpDigits.join('').length !== 6}
            onClick={() => void submitOtpCode(otpDigits.join(''))}
            className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-50 text-on-primary text-sm font-semibold transition-colors cursor-pointer"
          >
            {busy ? 'Verifying code...' : 'Verify & Continue'}
          </button>

          <div className="flex items-center justify-between text-xs text-ink-muted pt-1">
            <span>Didn&apos;t receive a code?</span>
            <button
              type="button"
              disabled={busy || resendCooldown > 0}
              onClick={() => void sendOtpChallenge(verifiedContact)}
              className="font-semibold text-primary hover:underline disabled:text-ink-subtle disabled:no-underline cursor-pointer tabular-nums whitespace-nowrap"
            >
              {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend code'}
            </button>
          </div>
        </div>
      )}

      {/* STEP 3: ACCOUNT TYPE & LEGAL / BUSINESS NAME */}
      {step === 'profile' && (
        <form onSubmit={handleProfileNext} className="space-y-5">
          <div className="pb-4 border-b border-border flex items-start justify-between gap-3">
            <div>
              <h2 className={headingClass}>What&apos;s your name?</h2>
              <p className="text-xs text-ink-muted mt-1">
                Used on transfers, payment receipts, and your wallet profile.
              </p>
            </div>
            <span className="text-xs font-semibold text-ink-subtle tabular-nums whitespace-nowrap">
              Step 1 of 2
            </span>
          </div>

          <div>
            <span className="block text-xs font-semibold text-ink mb-1.5">Account type</span>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setRole('buyer')}
                className={`p-3.5 rounded-2xl border text-left transition-colors cursor-pointer ${
                  role === 'buyer'
                    ? 'border-primary bg-primary-soft/60 text-ink'
                    : 'border-border bg-surface text-ink-muted hover:border-border-strong'
                }`}
              >
                <div className="text-xs font-semibold text-ink">Personal Wallet</div>
                <div className="text-[11px] text-ink-muted mt-0.5">
                  Send money, pay bills, virtual cards
                </div>
              </button>
              <button
                type="button"
                onClick={() => setRole('merchant')}
                className={`p-3.5 rounded-2xl border text-left transition-colors cursor-pointer ${
                  role === 'merchant'
                    ? 'border-primary bg-primary-soft/60 text-ink'
                    : 'border-border bg-surface text-ink-muted hover:border-border-strong'
                }`}
              >
                <div className="text-xs font-semibold text-ink">Business / Merchant</div>
                <div className="text-[11px] text-ink-muted mt-0.5">
                  Checkout API, payouts, webhooks
                </div>
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="onb-name" className="block text-xs font-semibold text-ink mb-1.5">
              {role === 'merchant' ? 'Business or full name' : 'Full name'}
            </label>
            <input
              id="onb-name"
              type="text"
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={role === 'merchant' ? 'e.g. Salone Roasters' : 'e.g. Mariama Kamara'}
              className="w-full h-12 px-4 rounded-2xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
            />
          </div>

          {verifiedChannel === 'phone' && (
            <div>
              <label htmlFor="onb-rec-email" className="block text-xs font-semibold text-ink mb-1.5">
                Email address (for receipts &amp; recovery)
              </label>
              <input
                id="onb-rec-email"
                type="email"
                required
                value={recoveryEmail}
                onChange={(e) => setRecoveryEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full h-12 px-4 rounded-2xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
              />
            </div>
          )}

          <button
            type="submit"
            className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold transition-colors cursor-pointer"
          >
            Next
          </button>
        </form>
      )}

      {/* STEP 4: CLAIM YOUR @HANDLE (CASHTAG STYLE) */}
      {step === 'handle' && (
        <form onSubmit={handleCreateWallet} className="space-y-5">
          <div className="pb-4 border-b border-border flex items-start justify-between gap-3">
            <div>
              <h2 className={headingClass}>Choose your @handle</h2>
              <p className="text-xs text-ink-muted mt-1">
                Your unique tag for instant P2P transfers and payment links.
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setError(null);
                setStep('profile');
              }}
              className="text-xs font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap shrink-0"
            >
              Back
            </button>
          </div>

          <div className="space-y-2.5">
            <label htmlFor="onb-handle" className="block text-xs font-semibold text-ink">
              Anbarr @handle
            </label>
            <div className="flex items-center h-13 px-4 rounded-2xl border border-border bg-surface focus-within:border-primary">
              <span className="text-base text-ink-subtle font-mono font-semibold mr-1">@</span>
              <input
                id="onb-handle"
                type="text"
                required
                autoFocus
                value={handle}
                onChange={(e) =>
                  setHandle(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24))
                }
                placeholder="yourname"
                className="w-full bg-transparent text-base text-ink font-mono font-semibold placeholder:text-ink-subtle focus:outline-none"
              />
            </div>

            {handleMessage && (
              <div
                className={`text-xs font-medium flex items-center gap-1.5 ${
                  handleStatus === 'available'
                    ? 'text-success'
                    : handleStatus === 'taken' || handleStatus === 'invalid'
                      ? 'text-danger'
                      : 'text-ink-muted'
                }`}
              >
                <span className="material-symbols-outlined text-[15px]">
                  {handleStatus === 'available'
                    ? 'check_circle'
                    : handleStatus === 'checking'
                      ? 'hourglass_top'
                      : 'error'}
                </span>
                <span>{handleMessage}</span>
              </div>
            )}

            {handleSuggestions.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="text-[11px] text-ink-muted">Try:</span>
                {handleSuggestions.map((sug) => (
                  <button
                    key={sug}
                    type="button"
                    onClick={() => setHandle(sug)}
                    className="px-2.5 py-1 rounded-lg border border-border bg-surface-muted hover:bg-surface-card text-xs font-mono text-ink transition-colors cursor-pointer"
                  >
                    @{sug}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={busy || handleStatus === 'taken' || handleStatus === 'invalid'}
            className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold transition-colors cursor-pointer"
          >
            {busy ? 'Creating wallet...' : `Continue to ${APP_LOCK_CONFIG.pinLength}-digit PIN`}
          </button>
        </form>
      )}

      {/* PASSWORD FALLBACK (SIGN IN OR PASSWORD REGISTER) */}
      {step === 'password' && (
        <div className="space-y-5">
          <div className="pb-4 border-b border-border flex items-start justify-between gap-3">
            <div>
              <h2 className={headingClass}>
                {passwordMode === 'login' ? 'Sign in with password' : 'Create account with password'}
              </h2>
              <p className="text-xs text-ink-muted mt-1">
                {passwordMode === 'login'
                  ? 'Enter your email or @handle and account password.'
                  : 'Set up your wallet details and a strong password.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setInfoMsg(null);
                setStep('contact');
              }}
              className="text-xs font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap shrink-0"
            >
              Use code instead
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1 p-1 bg-surface-muted rounded-xl">
            <button
              type="button"
              onClick={() => {
                setPasswordMode('login');
                setError(null);
              }}
              className={`h-9 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                passwordMode === 'login'
                  ? 'bg-surface-card text-ink shadow-xs'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setPasswordMode('register');
                setError(null);
              }}
              className={`h-9 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                passwordMode === 'register'
                  ? 'bg-surface-card text-ink shadow-xs'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              Create Account
            </button>
          </div>

          <form onSubmit={handlePasswordSubmit} className="space-y-4">
            {passwordMode === 'login' ? (
              <div>
                <label htmlFor="pw-id" className="block text-xs font-semibold text-ink mb-1.5">
                  Email or @handle
                </label>
                <input
                  id="pw-id"
                  type="text"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="@handle or email@example.com"
                  className="w-full h-11 px-3.5 rounded-xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
                />
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="pw-name" className="block text-xs font-semibold text-ink mb-1.5">
                      Full or business name
                    </label>
                    <input
                      id="pw-name"
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g. Salone Roasters"
                      className="w-full h-11 px-3.5 rounded-xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
                    />
                  </div>
                  <div>
                    <label htmlFor="pw-handle" className="block text-xs font-semibold text-ink mb-1.5">
                      Anbarr @handle
                    </label>
                    <div className="flex items-center h-11 px-3.5 rounded-xl border border-border bg-surface focus-within:border-primary">
                      <span className="text-sm text-ink-subtle font-mono mr-1">@</span>
                      <input
                        id="pw-handle"
                        type="text"
                        required
                        value={handle}
                        onChange={(e) =>
                          setHandle(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24))
                        }
                        placeholder="yourname"
                        className="w-full bg-transparent text-sm text-ink font-mono placeholder:text-ink-subtle focus:outline-none"
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <label htmlFor="pw-email" className="block text-xs font-semibold text-ink mb-1.5">
                    Email address
                  </label>
                  <input
                    id="pw-email"
                    type="email"
                    required
                    value={recoveryEmail || identifier}
                    onChange={(e) => {
                      setRecoveryEmail(e.target.value);
                      setIdentifier(e.target.value);
                    }}
                    placeholder="you@example.com"
                    className="w-full h-11 px-3.5 rounded-xl border border-border bg-surface text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setRole('buyer')}
                    className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                      role === 'buyer'
                        ? 'border-primary bg-primary-soft/60 text-ink'
                        : 'border-border bg-surface text-ink-muted'
                    }`}
                  >
                    <div className="text-xs font-semibold text-ink">Personal Wallet</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRole('merchant')}
                    className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                      role === 'merchant'
                        ? 'border-primary bg-primary-soft/60 text-ink'
                        : 'border-border bg-surface text-ink-muted'
                    }`}
                  >
                    <div className="text-xs font-semibold text-ink">Business / Merchant</div>
                  </button>
                </div>
              </>
            )}

            <div>
              <label htmlFor="pw-secret" className="block text-xs font-semibold text-ink mb-1.5">
                Password
              </label>
              <div className="relative">
                <input
                  id="pw-secret"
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
              {busy
                ? 'Please wait...'
                : passwordMode === 'register'
                  ? 'Create Account'
                  : 'Sign In'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
