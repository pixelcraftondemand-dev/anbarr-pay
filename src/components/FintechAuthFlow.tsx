import React, { useEffect, useRef, useState } from 'react';
import { loadAuthOptions, useAuthOptions } from '../hooks/useAuthOptions';
import { api, setAuthToken } from '../lib/api';
import { AccountRole, WorkspaceSnapshot } from '../types';

type Tab = 'signin' | 'signup';
type Step = 'form' | 'confirm-email' | 'forgot' | 'new-password';
type FieldName = 'identifier' | 'name' | 'handle' | 'phone' | 'email' | 'password' | 'code';
type FieldErrors = Partial<Record<FieldName, string>>;

interface FintechAuthFlowProps {
  initialTab?: Tab;
  defaultIdentifier?: string;
  onSuccess: (snapshot: WorkspaceSnapshot) => void;
  onRememberIdentifier?: (handle: string) => void;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const inputClass = (invalid: boolean) =>
  `w-full h-13 px-4 rounded-xl border bg-surface-card text-base text-ink placeholder:text-ink-subtle focus:outline-2 focus:outline-offset-0 focus:outline-primary ${
    invalid ? 'border-danger' : 'border-border-strong'
  }`;

const primaryButton =
  'w-full h-13 rounded-xl bg-[#2b3fe0] hover:bg-[#1f30b8] disabled:opacity-60 text-white text-base font-semibold transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';

const linkButton =
  'min-h-11 text-sm font-semibold text-primary hover:underline cursor-pointer disabled:opacity-60 disabled:no-underline';

function handleFromName(name: string): string {
  const clean = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);
  if (clean.length >= 3) return clean;
  return clean ? `${clean}_sl` : '';
}

/** Same numbers the server accepts: a local one in any spelling, or a foreign one starting with "+". */
function isPhone(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (digits.startsWith('232')) return digits.length === 11;
  if (raw.trim().startsWith('+')) return digits.length >= 8 && digits.length <= 15;
  return (digits.startsWith('0') && digits.length === 9) || digits.length === 8;
}

function friendlyError(err: unknown): string {
  if (err instanceof TypeError) {
    return 'We could not reach Anbarr Pay. Check your data or Wi-Fi, then try again.';
  }
  const message = err instanceof Error ? err.message : '';
  if (!message || message.startsWith('Request failed')) {
    return 'Something went wrong on our side. Please try again in a minute.';
  }
  return message;
}

const Field: React.FC<{
  id: string;
  label: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}> = ({ id, label, hint, error, children }) => (
  <div>
    <label htmlFor={id} className="block text-sm font-semibold text-ink mb-1.5">
      {label}
    </label>
    {children}
    {error ? (
      <p id={`${id}-note`} className="mt-1.5 text-sm text-danger">
        {error}
      </p>
    ) : hint ? (
      <p id={`${id}-note`} className="mt-1.5 text-sm text-ink-muted">
        {hint}
      </p>
    ) : null}
  </div>
);

export const FintechAuthFlow: React.FC<FintechAuthFlowProps> = ({
  initialTab = 'signin',
  defaultIdentifier = '',
  onSuccess,
  onRememberIdentifier,
}) => {
  const options = useAuthOptions();
  const [tab, setTab] = useState<Tab>(initialTab);
  const [step, setStep] = useState<Step>('form');

  const [identifier, setIdentifier] = useState(defaultIdentifier);
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [editingHandle, setEditingHandle] = useState(false);
  const [handleNote, setHandleNote] = useState<string | null>(null);
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<AccountRole>('buyer');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [code, setCode] = useState('');
  const [codeSentTo, setCodeSentTo] = useState('');
  const [testCode, setTestCode] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  // Kept so that fixing a taken @name does not need a second code.
  const [confirmed, setConfirmed] = useState<{ email: string; signupToken: string } | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const formRef = useRef<HTMLDivElement>(null);

  // Google's library is heavy, so it only loads where Google sign-in really works, and early
  // enough that the pop-up opens straight from the tap.
  const googleRef = useRef<(() => Promise<string>) | null>(null);
  useEffect(() => {
    if (!options?.google || googleRef.current) return;
    Promise.all([import('firebase/auth'), import('../lib/firebase')])
      .then(([{ signInWithPopup }, { auth, googleAuthProvider }]) => {
        googleRef.current = async () => {
          const cred = await signInWithPopup(auth, googleAuthProvider);
          return cred.user.getIdToken();
        };
      })
      .catch(() => {
        // The button reports the missing connection when it is tapped.
      });
  }, [options?.google]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = window.setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendIn]);

  const finish = (res: { token: string; snapshot: WorkspaceSnapshot }) => {
    setAuthToken(res.token);
    onRememberIdentifier?.(res.snapshot.user.handle);
    onSuccess(res.snapshot);
  };

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  /** Shows the messages and puts the cursor in the first field that needs fixing. */
  const reject = (errors: FieldErrors): boolean => {
    setError(null);
    setFieldErrors(errors);
    const first = (Object.keys(errors) as FieldName[])[0];
    if (!first) return false;
    window.setTimeout(() => formRef.current?.querySelector<HTMLElement>(`#auth-${first}`)?.focus(), 0);
    return true;
  };

  const edit =
    (field: FieldName, set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
      set(e.target.value);
      if (fieldErrors[field]) setFieldErrors((prev) => ({ ...prev, [field]: undefined }));
    };

  const goTo = (nextStep: Step, nextTab: Tab = tab) => {
    setTab(nextTab);
    setStep(nextStep);
    setError(null);
    setFieldErrors({});
    setCode('');
    setTestCode(null);
  };

  const noteProps = (field: FieldName, hasHint = false) => ({
    id: `auth-${field}`,
    'aria-invalid': Boolean(fieldErrors[field]),
    'aria-describedby': fieldErrors[field] || hasHint ? `auth-${field}-note` : undefined,
  });

  const settleHandle = async (wanted: string, chosenByUser: boolean) => {
    if (wanted.length < 3) return;
    try {
      const res = await api.checkHandleAvailable(wanted);
      if (res.available) {
        setHandleNote(null);
      } else if (!chosenByUser && res.suggestions[0]) {
        setHandle(res.suggestions[0]);
      } else {
        setHandleNote(
          res.suggestions.length
            ? `@${wanted} is taken. @${res.suggestions[0]} is free.`
            : res.reason || `@${wanted} is taken.`,
        );
      }
    } catch {
      // The server checks again when the account is created.
    }
  };

  const handleNameBlur = () => {
    if (editingHandle) return;
    const suggested = handleFromName(name);
    setHandle(suggested);
    if (suggested) void settleHandle(suggested, false);
  };

  const sendCode = async (contact: string) => {
    const res = await api.startAuthOtp(contact);
    if (!res.ok) throw new Error(res.message || 'We could not send the code. Try again in a minute.');
    setCodeSentTo(res.contact);
    setTestCode(res.sandboxCode || null);
    setCode('');
    setResendIn(30);
  };

  const accountDetails = () => ({
    name: name.trim(),
    handle: handle || handleFromName(name),
    phone: phone.trim(),
    role,
    password,
  });

  const openHandleEditorFor = (err: unknown) => {
    if (err instanceof Error && err.message.includes('@handle')) setEditingHandle(true);
  };

  const completeSignup = async (signupToken: string) => {
    try {
      finish(await api.completeOnboarding({ signupToken, ...accountDetails() }));
    } catch (err) {
      goTo('form', 'signup');
      openHandleEditorFor(err);
      throw err;
    }
  };

  const submitSignIn = (e: React.FormEvent) => {
    e.preventDefault();
    const errors: FieldErrors = {};
    if (!identifier.trim()) errors.identifier = 'Enter your phone number, email or @name.';
    if (!password) errors.password = 'Enter your password.';
    if (reject(errors)) return;
    void run(async () => finish(await api.login({ identifier: identifier.trim(), password })));
  };

  const submitSignUp = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    const errors: FieldErrors = {};
    if (name.trim().length < 2) {
      errors.name = 'Enter your name.';
    } else if ((handle || handleFromName(name)).length < 3) {
      setEditingHandle(true);
      errors.handle = 'Choose a name of at least 3 letters or numbers.';
    }
    if (!isPhone(phone)) errors.phone = 'Enter a full number, like 076 123 456.';
    if (!EMAIL.test(cleanEmail)) errors.email = 'Enter a full email address, like you@gmail.com.';
    if (password.length < 8) errors.password = 'Use at least 8 characters.';
    if (reject(errors)) return;

    void run(async () => {
      const { codes } = await loadAuthOptions();
      if (codes.email) {
        if (confirmed?.email === cleanEmail) {
          await completeSignup(confirmed.signupToken);
          return;
        }
        await sendCode(cleanEmail);
        setStep('confirm-email');
        return;
      }
      try {
        finish(await api.register({ ...accountDetails(), email: cleanEmail }));
      } catch (err) {
        openHandleEditorFor(err);
        throw err;
      }
    });
  };

  const submitEmailCode = (e: React.FormEvent) => {
    e.preventDefault();
    if (reject(code.length === 6 ? {} : { code: 'Enter all 6 digits.' })) return;
    void run(async () => {
      const res = await api.verifyAuthOtp({ contact: codeSentTo, code });
      if (res.status === 'existing_user') {
        // This email already has a wallet, and the code proved it is theirs.
        finish(res);
        return;
      }
      setConfirmed({ email: codeSentTo, signupToken: res.signupToken });
      await completeSignup(res.signupToken);
    });
  };

  const submitForgot = (e: React.FormEvent) => {
    e.preventDefault();
    const target = identifier.trim();
    const byPhone = !target.includes('@') && isPhone(target);
    if (byPhone && !options?.codes.phone) {
      reject({ identifier: 'Use your email address. Codes by text message are not on yet.' });
      return;
    }
    if (!byPhone && !EMAIL.test(target)) {
      reject({ identifier: 'Enter the email address on your account.' });
      return;
    }
    reject({});
    void run(async () => {
      await sendCode(target);
      setPassword('');
      setStep('new-password');
    });
  };

  const submitNewPassword = (e: React.FormEvent) => {
    e.preventDefault();
    const errors: FieldErrors = {};
    if (code.length !== 6) errors.code = 'Enter all 6 digits.';
    if (password.length < 8) errors.password = 'Use at least 8 characters.';
    if (reject(errors)) return;
    void run(async () => finish(await api.resetPassword({ contact: codeSentTo, code, password })));
  };

  const signInWithGoogle = () =>
    run(async () => {
      try {
        if (!googleRef.current) throw new TypeError('Google library has not loaded');
        finish(await api.firebaseLogin(await googleRef.current()));
      } catch (err) {
        const reason = err instanceof Error ? err.message : '';
        if (reason.includes('popup-closed-by-user') || reason.includes('cancelled-popup')) return;
        if (reason.includes('popup-blocked')) {
          throw new Error(
            'Your browser blocked the Google window. Allow pop-ups for this site, or use your password.',
          );
        }
        if (reason.includes('network-request-failed')) throw new TypeError(reason);
        if (reason.includes('auth/')) {
          throw new Error('Google sign-in did not work. Use your password instead.');
        }
        throw err;
      }
    });

  const passwordField = (label: string, autoComplete: string, hint?: string) => (
    <Field id="auth-password" label={label} hint={hint} error={fieldErrors.password}>
      <div className="relative">
        <input
          {...noteProps('password', Boolean(hint))}
          type={showPassword ? 'text' : 'password'}
          autoComplete={autoComplete}
          value={password}
          onChange={edit('password', setPassword)}
          className={`${inputClass(Boolean(fieldErrors.password))} pr-18`}
        />
        <button
          type="button"
          aria-label={showPassword ? 'Hide password' : 'Show password'}
          onClick={() => setShowPassword((v) => !v)}
          className="absolute right-1 top-1/2 -translate-y-1/2 h-11 px-3 text-sm font-semibold text-ink-muted hover:text-ink cursor-pointer"
        >
          {showPassword ? 'Hide' : 'Show'}
        </button>
      </div>
    </Field>
  );

  const codeField = (
    <div className="space-y-2">
      <Field id="auth-code" label="6-digit code" error={fieldErrors.code}>
        <input
          {...noteProps('code')}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          maxLength={6}
          value={code}
          onChange={(e) => {
            setCode(e.target.value.replace(/\D/g, ''));
            if (fieldErrors.code) setFieldErrors((prev) => ({ ...prev, code: undefined }));
          }}
          className={`${inputClass(Boolean(fieldErrors.code))} tabular-nums tracking-[0.4em] font-semibold`}
        />
      </Field>
      {testCode && (
        <p className="text-sm text-ink-muted">
          Test mode, no email sent. Code:{' '}
          <span className="font-semibold text-ink tabular-nums">{testCode}</span>
        </p>
      )}
      <button
        type="button"
        disabled={busy || resendIn > 0}
        onClick={() => void run(() => sendCode(codeSentTo))}
        className={`${linkButton} tabular-nums`}
      >
        {resendIn > 0 ? `Send a new code in ${resendIn}s` : 'Send a new code'}
      </button>
    </div>
  );

  const heading = (title: string, text?: React.ReactNode) => (
    <div className="space-y-1.5">
      <h2 className="font-display text-2xl font-semibold text-ink">{title}</h2>
      {text && <p className="text-base text-ink-muted leading-relaxed">{text}</p>}
    </div>
  );

  return (
    <div ref={formRef} className="space-y-6">
      {step === 'form' && (
        <div role="tablist" aria-label="Sign in or create an account" className="flex border-b border-border">
          {(
            [
              ['signin', 'Sign in'],
              ['signup', 'Create account'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`auth-tab-${id}`}
              aria-selected={tab === id}
              aria-controls="auth-panel"
              onClick={() => goTo('form', id)}
              className={`flex-1 h-13 -mb-px border-b-2 font-display text-lg font-semibold transition-colors cursor-pointer ${
                tab === id
                  ? 'border-primary text-ink'
                  : 'border-transparent text-ink-muted hover:text-ink'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {error && (
        <p
          role="alert"
          className="px-4 py-3 rounded-xl bg-danger-soft text-danger text-sm font-medium leading-relaxed"
        >
          {error}
        </p>
      )}

      <div
        id="auth-panel"
        role={step === 'form' ? 'tabpanel' : undefined}
        aria-labelledby={step === 'form' ? `auth-tab-${tab}` : undefined}
      >
        {step === 'form' && tab === 'signin' && (
          <form onSubmit={submitSignIn} noValidate className="space-y-5">
            <Field id="auth-identifier" label="Phone, email or @name" error={fieldErrors.identifier}>
              <input
                {...noteProps('identifier')}
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={identifier}
                onChange={edit('identifier', setIdentifier)}
                placeholder="076 123 456"
                className={inputClass(Boolean(fieldErrors.identifier))}
              />
            </Field>
            <div>
              {passwordField('Password', 'current-password')}
              <button type="button" onClick={() => goTo('forgot')} className={linkButton}>
                Forgot password?
              </button>
            </div>
            <button type="submit" disabled={busy} className={primaryButton}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
        )}

        {step === 'form' && tab === 'signup' && (
          <form onSubmit={submitSignUp} noValidate className="space-y-5">
            <fieldset>
              <legend className="text-sm font-semibold text-ink mb-1.5">Who is this wallet for?</legend>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ['buyer', 'Myself'],
                    ['merchant', 'My business'],
                  ] as const
                ).map(([value, label]) => (
                  <label
                    key={value}
                    className="h-12 px-4 rounded-xl border border-border-strong bg-surface-card flex items-center gap-2.5 text-base text-ink cursor-pointer has-checked:border-primary has-checked:bg-primary-soft has-checked:font-semibold has-focus-visible:outline-2 has-focus-visible:outline-primary"
                  >
                    <input
                      type="radio"
                      name="auth-role"
                      value={value}
                      checked={role === value}
                      onChange={() => setRole(value)}
                      className="w-4 h-4 accent-primary"
                    />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>

            <div>
              <Field
                id="auth-name"
                label={role === 'merchant' ? 'Business name' : 'Full name'}
                error={fieldErrors.name}
              >
                <input
                  {...noteProps('name')}
                  type="text"
                  autoComplete={role === 'merchant' ? 'organization' : 'name'}
                  value={name}
                  onChange={edit('name', setName)}
                  onBlur={handleNameBlur}
                  className={inputClass(Boolean(fieldErrors.name))}
                />
              </Field>
              {handle && !editingHandle && (
                <p className="mt-1 text-sm text-ink-muted flex items-center flex-wrap gap-x-2">
                  <span>
                    People will pay you at{' '}
                    <span className="font-semibold text-ink break-all">@{handle}</span>
                  </span>
                  <button type="button" onClick={() => setEditingHandle(true)} className={linkButton}>
                    Change
                  </button>
                </p>
              )}
            </div>

            {editingHandle && (
              <Field
                id="auth-handle"
                label="Your @name"
                hint={handleNote || 'Small letters, numbers and _ only.'}
                error={fieldErrors.handle}
              >
                <input
                  {...noteProps('handle', true)}
                  type="text"
                  autoFocus
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  value={handle}
                  onChange={(e) => {
                    setHandle(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24));
                    setHandleNote(null);
                    if (fieldErrors.handle) setFieldErrors((prev) => ({ ...prev, handle: undefined }));
                  }}
                  onBlur={() => void settleHandle(handle, true)}
                  className={inputClass(Boolean(fieldErrors.handle))}
                />
              </Field>
            )}

            <Field id="auth-phone" label="Mobile number" error={fieldErrors.phone}>
              <input
                {...noteProps('phone')}
                type="tel"
                autoComplete="tel"
                value={phone}
                onChange={edit('phone', setPhone)}
                placeholder="076 123 456"
                className={inputClass(Boolean(fieldErrors.phone))}
              />
            </Field>

            <Field id="auth-email" label="Email" error={fieldErrors.email}>
              <input
                {...noteProps('email')}
                type="email"
                autoComplete="email"
                value={email}
                onChange={edit('email', setEmail)}
                className={inputClass(Boolean(fieldErrors.email))}
              />
            </Field>

            {passwordField('Password', 'new-password', 'At least 8 characters. You will choose a PIN next.')}

            <button type="submit" disabled={busy} className={primaryButton}>
              {busy ? 'One moment…' : 'Create account'}
            </button>
          </form>
        )}

        {step === 'form' && options?.google && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void signInWithGoogle()}
            className="mt-3 w-full h-13 rounded-xl border border-border-strong bg-surface-card hover:bg-surface-muted disabled:opacity-60 text-base font-semibold text-ink inline-flex items-center justify-center gap-3 transition-colors cursor-pointer"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" className="w-5 h-5 shrink-0">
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
            Continue with Google
          </button>
        )}

        {step === 'confirm-email' && (
          <form onSubmit={submitEmailCode} noValidate className="space-y-5">
            {heading(
              'Check your email',
              <>
                We sent a code to <span className="font-semibold text-ink break-all">{codeSentTo}</span>.
                Look in spam if it is not there.
              </>,
            )}
            {codeField}
            <button type="submit" disabled={busy} className={primaryButton}>
              {busy ? 'Checking…' : 'Confirm and create account'}
            </button>
            <button type="button" onClick={() => goTo('form', 'signup')} className={linkButton}>
              Back to my details
            </button>
          </form>
        )}

        {step === 'forgot' &&
          (options && !options.codes.email && !options.codes.phone ? (
            <div className="space-y-5">
              {heading(
                'We cannot reset passwords yet',
                'A reset needs a code sent to your email, and those emails are not switched on yet. Your account and money are not affected.',
              )}
              <button type="button" onClick={() => goTo('form', 'signin')} className={primaryButton}>
                Back to sign in
              </button>
            </div>
          ) : (
            <form onSubmit={submitForgot} noValidate className="space-y-5">
              {heading('Reset your password', 'We will send a code to the email on your account.')}
              <Field id="auth-identifier" label="Email" error={fieldErrors.identifier}>
                <input
                  {...noteProps('identifier')}
                  type="text"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  autoFocus
                  value={identifier}
                  onChange={edit('identifier', setIdentifier)}
                  className={inputClass(Boolean(fieldErrors.identifier))}
                />
              </Field>
              <button type="submit" disabled={busy} className={primaryButton}>
                {busy ? 'Sending…' : 'Send code'}
              </button>
              <button type="button" onClick={() => goTo('form', 'signin')} className={linkButton}>
                Back to sign in
              </button>
            </form>
          ))}

        {step === 'new-password' && (
          <form onSubmit={submitNewPassword} noValidate className="space-y-5">
            {heading(
              'Choose a new password',
              <>
                If <span className="font-semibold text-ink break-all">{codeSentTo}</span> has an account, a
                code is on its way.
              </>,
            )}
            {codeField}
            {passwordField('New password', 'new-password', 'At least 8 characters. You will choose a new PIN next.')}
            <button type="submit" disabled={busy} className={primaryButton}>
              {busy ? 'Saving…' : 'Save and sign in'}
            </button>
            <button type="button" onClick={() => goTo('form', 'signin')} className={linkButton}>
              Back to sign in
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
