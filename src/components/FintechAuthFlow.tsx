import React, { useEffect, useRef, useState } from 'react';
import { loadAuthOptions, useAuthOptions } from '../hooks/useAuthOptions';
import { api, setAuthToken } from '../lib/api';
import { useBackSteps } from '../lib/backButton';
import { infoPagePath } from '../lib/infoPages';
import type { WorkspaceSnapshot } from '../types';
import { Field, Icon, inputLook, List, MainButton, MainLink, Notice, QuietButton, Row, Switch, TextButton } from './ui';

/** Opening an account is three short pages: name, how to reach you, password. Then the PIN. */
type Step = 'start' | 'signin' | 'name' | 'reach' | 'password' | 'code' | 'forgot' | 'new-password';

/** Where Back goes from each page. */
const BEFORE: Partial<Record<Step, Step>> = {
  signin: 'start',
  name: 'start',
  reach: 'name',
  password: 'reach',
  code: 'password',
  forgot: 'signin',
  'new-password': 'forgot',
};

const stepsIn = (step: Step, root: Step): number => {
  const before = step === root ? undefined : BEFORE[step];
  return before ? 1 + stepsIn(before, root) : 0;
};

interface FintechAuthFlowProps {
  defaultIdentifier?: string;
  /** On a shop's payment page: open here, with `onBack` going back to the payment. */
  first?: 'signin' | 'name';
  onBack?: () => void;
  onSuccess: (snapshot: WorkspaceSnapshot) => void;
  onRememberIdentifier?: (handle: string) => void;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function handleFromName(name: string): string {
  const clean = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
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

const said = (err: unknown) => (err instanceof Error && err.message ? err.message : 'Something went wrong. Please try again in a minute.');

export const FintechAuthFlow: React.FC<FintechAuthFlowProps> = ({
  defaultIdentifier = '',
  first,
  onBack,
  onSuccess,
  onRememberIdentifier,
}) => {
  const options = useAuthOptions();
  const root = first ?? 'start';
  const [step, setStep] = useState<Step>(first ?? (defaultIdentifier ? 'signin' : 'start'));
  const [identifier, setIdentifier] = useState(defaultIdentifier);
  const [name, setName] = useState('');
  const [business, setBusiness] = useState(false);
  const [handle, setHandle] = useState('');
  const [choosing, setChoosing] = useState(false);
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [code, setCode] = useState('');
  const [codeTo, setCodeTo] = useState('');
  const [onWhatsApp, setOnWhatsApp] = useState(false);
  const [testCode, setTestCode] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  // Kept so that fixing a taken Anbarr ID does not need a second code.
  const [proved, setProved] = useState<{ email: string; signupToken: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wrong, setWrong] = useState<{ field: string; text: string } | null>(null);
  const page = useRef<HTMLDivElement>(null);
  useBackSteps(stepsIn(step, root));

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = window.setTimeout(() => setResendIn((left) => left - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendIn]);

  const go = (next: Step) => {
    setStep(next);
    setError(null);
    setWrong(null);
    setCode('');
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  /** Says what to change, under the field itself, and puts the cursor there. */
  const point = (field: string, text: string) => {
    setError(null);
    setWrong({ field, text });
    window.setTimeout(() => page.current?.querySelector<HTMLElement>(`#auth-${field}`)?.focus(), 0);
  };
  const problem = (field: string) => (wrong?.field === field ? wrong.text : null);

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setError(null);
    setWrong(null);
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setError(said(err));
    } finally {
      setBusy(false);
    }
  };

  const finish = (res: { token: string; snapshot: WorkspaceSnapshot }) => {
    setAuthToken(res.token);
    onRememberIdentifier?.(res.snapshot.user.handle);
    onSuccess(res.snapshot);
  };

  const sendCode = async (contact: string) => {
    const res = await api.startAuthOtp(contact);
    if (!res.ok) throw new Error(res.message || 'We could not send the code. Please try again in a minute.');
    setCodeTo(res.contact);
    setOnWhatsApp(res.sentVia === 'whatsapp');
    setTestCode(res.sandboxCode || null);
    setCode('');
    setResendIn(30);
  };

  // ---------------- opening an account ----------------

  /** A free Anbarr ID made from the name, unless they typed one themselves. */
  const suggestId = async () => {
    if (choosing || !name.trim()) return;
    const wanted = handleFromName(name);
    setHandle(wanted);
    if (wanted.length < 3) return;
    const res = await api.checkHandleAvailable(wanted).catch(() => null);
    if (res && !res.available && res.suggestions[0]) setHandle(res.suggestions[0]);
  };

  const submitName = (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 2) return point('name', 'Type your name.');
    const id = handle || handleFromName(name);
    if (id.length < 3 || !/[a-z]/.test(id)) {
      setChoosing(true);
      return point('handle', 'Use at least 3 letters or numbers, with one letter in it.');
    }
    void run(async () => {
      // Without an answer it is checked again when the account is made.
      const res = await api.checkHandleAvailable(id).catch(() => null);
      if (res && !res.available) {
        setChoosing(true);
        setHandle(res.suggestions[0] ?? id);
        return point('handle', res.suggestions[0] ? `@${id} is taken. @${res.suggestions[0]} is free.` : `@${id} is taken. Choose another one.`);
      }
      setHandle(id);
      go('reach');
    });
  };

  const submitReach = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isPhone(phone)) return point('phone', 'Type the whole number, like 076 123456.');
    if (!EMAIL.test(email.trim())) return point('email', 'Type the whole email, like you@gmail.com.');
    go('password');
  };

  const details = () => ({ name: name.trim(), handle, phone: phone.trim(), role: business ? ('merchant' as const) : ('buyer' as const), password });

  /** Opens the page that holds what the server did not accept. */
  const backTo = (err: unknown) => {
    const text = said(err);
    if (/Anbarr ID/.test(text)) {
      go('name');
      setChoosing(true);
    } else if (/phone|email/i.test(text)) {
      go('reach');
    } else if (step === 'code') {
      go('password');
    }
    throw err;
  };

  const submitPassword = (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 8) return point('password', 'Use at least 8 letters or numbers.');
    const address = email.trim().toLowerCase();
    void run(async () => {
      const { codes } = await loadAuthOptions();
      try {
        if (!codes.email) finish(await api.register({ ...details(), email: address }));
        else if (proved?.email === address) finish(await api.completeOnboarding({ signupToken: proved.signupToken, ...details() }));
        else {
          await sendCode(address);
          go('code');
        }
      } catch (err) {
        backTo(err);
      }
    });
  };

  const tryCode = (typed: string) =>
    void run(async () => {
      const res = await api.verifyAuthOtp({ contact: codeTo, code: typed });
      if (res.status === 'existing_user') {
        // This email already has a wallet, and the code proved it is theirs.
        finish(res);
        return;
      }
      setProved({ email: codeTo, signupToken: res.signupToken });
      try {
        finish(await api.completeOnboarding({ signupToken: res.signupToken, ...details() }));
      } catch (err) {
        backTo(err);
      }
    });

  const submitCode = (e: React.FormEvent) => {
    e.preventDefault();
    tryCode(code);
  };

  // ---------------- signing in ----------------

  const submitSignIn = (e: React.FormEvent) => {
    e.preventDefault();
    if (!identifier.trim()) return point('identifier', 'Type your phone number, email or Anbarr ID.');
    if (!password) return point('password', 'Type your password.');
    void run(async () => finish(await api.login({ identifier: identifier.trim(), password })));
  };

  const submitForgot = (e: React.FormEvent) => {
    e.preventDefault();
    const target = email.trim();
    const byPhone = !target.includes('@') && isPhone(target);
    if (byPhone ? !options?.codes.phone : !EMAIL.test(target)) {
      return point('email', options?.codes.phone ? 'Type the email or phone number on your account.' : 'Type the email on your account.');
    }
    void run(async () => {
      await sendCode(target);
      setPassword('');
      go('new-password');
    });
  };

  const submitNewPassword = (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 8) return point('password', 'Use at least 8 letters or numbers.');
    void run(async () => finish(await api.resetPassword({ contact: codeTo, code, password })));
  };

  // ---------------- pieces ----------------

  const input = (field: string) => ({
    id: `auth-${field}`,
    'aria-invalid': wrong?.field === field,
    className: `${inputLook} ${wrong?.field === field ? '!border-danger' : ''}`,
  });

  const passwordField = (label: string, autoComplete: string, hint?: string) => (
    <Field id="auth-password" label={label} hint={hint} error={problem('password')}>
      <div className="relative">
        <input
          {...input('password')}
          type={shown ? 'text' : 'password'}
          autoComplete={autoComplete}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={`${input('password').className} pr-20`}
        />
        <button
          type="button"
          aria-label={shown ? 'Hide password' : 'Show password'}
          onClick={() => setShown(!shown)}
          className="absolute top-1/2 right-2 h-11 -translate-y-1/2 px-3 text-base font-semibold text-primary cursor-pointer"
        >
          {shown ? 'Hide' : 'Show'}
        </button>
      </div>
    </Field>
  );

  const codeField = (
    <div>
      <Field id="auth-code" label="Code" hint={testCode ? `Test mode, nothing was sent. Code: ${testCode}` : '6 digits. Look in spam if it is not there.'}>
        <input
          {...input('code')}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          maxLength={6}
          value={code}
          onChange={(e) => {
            const typed = e.target.value.replace(/\D/g, '').slice(0, 6);
            setCode(typed);
            // The last digit is enough. A new password still has to be typed below its code.
            if (step === 'code' && typed.length === 6 && typed !== code) tryCode(typed);
          }}
          className={`${inputLook} tabular-nums`}
        />
      </Field>
      <TextButton className="-ml-2 mt-1 tabular-nums" disabled={busy || resendIn > 0} onClick={() => void run(() => sendCode(codeTo))}>
        {resendIn > 0 ? `Send it again in ${resendIn} s` : 'Send it again'}
      </TextButton>
    </div>
  );

  const before = step === root ? undefined : BEFORE[step];
  const back = before ? () => go(before) : onBack;
  // A payment page already has its heading: the amount.
  const Title = first ? 'h2' : 'h1';
  const head = (title: string, text?: React.ReactNode) => (
    <div className="mb-6">
      {back && (
        <button
          type="button"
          aria-label="Back"
          onClick={back}
          className="-ml-3 mb-1 flex h-12 w-12 items-center justify-center rounded-full text-ink hover:bg-surface-muted cursor-pointer"
        >
          <Icon name="arrow_back" className="text-[26px]" />
        </button>
      )}
      <Title className={`font-display leading-tight font-bold text-ink ${first ? 'text-xl' : 'text-[1.75rem]'}`}>{title}</Title>
      {text && <p className="mt-2 text-base break-words text-ink-muted">{text}</p>}
    </div>
  );
  const notice = error && <Notice tone="bad">{error}</Notice>;

  return (
    <div ref={page}>
      {step === 'start' && (
        <>
          {head('Your money, on your phone', 'Send, receive and pay with Leones. Cash out when you need to.')}
          <div className="space-y-3">
            <MainButton onClick={() => go('name')}>Open an account</MainButton>
            <QuietButton onClick={() => go('signin')}>I have an account</QuietButton>
          </div>
          <p className="mt-5 text-center text-[15px] text-ink-muted">It is free to open.</p>
        </>
      )}

      {step === 'signin' && (
        <form onSubmit={submitSignIn} noValidate>
          {head('Sign in')}
          <div className="space-y-6">
            <Field id="auth-identifier" label="Phone number, email or Anbarr ID" error={problem('identifier')}>
              <input
                {...input('identifier')}
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
              />
            </Field>
            <div>
              {passwordField('Password', 'current-password')}
              <TextButton
                className="-ml-2 mt-1"
                onClick={() => {
                  if (EMAIL.test(identifier.trim())) setEmail(identifier.trim());
                  go('forgot');
                }}
              >
                I forgot my password
              </TextButton>
            </div>
            {notice}
            <MainButton type="submit" busy={busy && 'Signing in…'}>
              Sign in
            </MainButton>
          </div>
        </form>
      )}

      {step === 'name' && (
        <form onSubmit={submitName} noValidate>
          {head('What is your name?')}
          <div className="space-y-6">
            <Field id="auth-name" label={business ? 'Name of the business' : 'Full name'} error={problem('name')}>
              <input
                {...input('name')}
                type="text"
                autoComplete={business ? 'organization' : 'name'}
                value={name}
                onChange={(e) => setName(e.target.value)}
                onBlur={() => void suggestId()}
              />
            </Field>
            {!first && (
              <List>
                <Row
                  title="This is for a business"
                  detail="Get paid on a website, and see your sales"
                  end={<Switch on={business} label="This is for a business" onChange={() => setBusiness(!business)} />}
                />
              </List>
            )}
            {choosing ? (
              <Field
                id="auth-handle"
                label="Your Anbarr ID"
                hint="People type this to send you money. Small letters, numbers and _ only."
                error={problem('handle')}
              >
                <input
                  {...input('handle')}
                  type="text"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  value={handle}
                  onChange={(e) => setHandle(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24))}
                />
              </Field>
            ) : (
              handle && (
                <p className="flex flex-wrap items-center gap-x-3 text-base text-ink-muted">
                  <span>
                    People will send you money at <strong className="break-all text-ink">@{handle}</strong>
                  </span>
                  <TextButton className="-ml-2" onClick={() => setChoosing(true)}>
                    Change
                  </TextButton>
                </p>
              )
            )}
            {notice}
            <MainButton type="submit" busy={busy && 'One moment…'}>
              Continue
            </MainButton>
          </div>
        </form>
      )}

      {step === 'reach' && (
        <form onSubmit={submitReach} noValidate>
          {head('How do we reach you?')}
          <div className="space-y-6">
            <Field id="auth-phone" label="Phone number" error={problem('phone')}>
              <input
                {...input('phone')}
                type="tel"
                autoComplete="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="076 123456"
              />
            </Field>
            <Field id="auth-email" label="Email" hint="It gets you back in if you forget your password." error={problem('email')}>
              <input {...input('email')} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            {notice}
            <MainButton type="submit">Continue</MainButton>
          </div>
        </form>
      )}

      {step === 'password' && (
        <form onSubmit={submitPassword} noValidate>
          {head('Make a password', 'You need it when you get a new phone. After this you choose a short PIN for every day.')}
          <div className="space-y-6">
            {passwordField('Password', 'new-password', 'At least 8 letters or numbers.')}
            <div className="flex items-center gap-4">
              <Switch on={agreed} label="I agree to the Terms and the Privacy Policy" onChange={() => setAgreed(!agreed)} />
              <p className="text-base text-ink">
                I agree to the{' '}
                <a href="/terms" target="_blank" rel="noreferrer" className="font-semibold text-primary underline">
                  Terms
                </a>{' '}
                and the{' '}
                <a href="/privacy" target="_blank" rel="noreferrer" className="font-semibold text-primary underline">
                  Privacy Policy
                </a>
              </p>
            </div>
            {notice}
            <MainButton type="submit" missing={!agreed && 'Press the switch to agree first.'} busy={busy && 'One moment…'}>
              Open my account
            </MainButton>
          </div>
        </form>
      )}

      {step === 'code' && (
        <form onSubmit={submitCode} noValidate>
          {head('Check your email', <>We sent a code to {codeTo}.</>)}
          <div className="space-y-6">
            {codeField}
            {notice}
            <MainButton type="submit" missing={code.length < 6 && 'Type all 6 digits.'} busy={busy && 'Checking…'}>
              Continue
            </MainButton>
          </div>
        </form>
      )}

      {step === 'forgot' &&
        (options && !options.codes.email && !options.codes.phone ? (
          <>
            {head('We will help you', 'Write that you forgot your password and leave your phone number. A person answers you. Your money stays where it is.')}
            {/* In a shop's checkout the order stays open behind it. */}
            <MainLink href={infoPagePath('help')} target={window.location.search.includes('mode=gateway') ? '_blank' : undefined} rel="noreferrer">
              Write to us
            </MainLink>
          </>
        ) : (
          <form onSubmit={submitForgot} noValidate>
            {head('Make a new password', options?.codes.phone ? 'We send you a code first.' : 'We send a code to your email first.')}
            <div className="space-y-6">
              <Field id="auth-email" label={options?.codes.phone ? 'Your email or phone number' : 'Your email'} error={problem('email')}>
                <input
                  {...input('email')}
                  type="text"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </Field>
              {notice}
              <MainButton type="submit" busy={busy && 'Sending…'}>
                Send me a code
              </MainButton>
            </div>
          </form>
        ))}

      {step === 'new-password' && (
        <form onSubmit={submitNewPassword} noValidate>
          {head('Make a new password', <>If {codeTo} has an account, a code is on its way{onWhatsApp && ' on WhatsApp'}.</>)}
          <div className="space-y-6">
            {codeField}
            {passwordField('New password', 'new-password', 'At least 8 letters or numbers. You choose a new PIN next.')}
            {notice}
            <MainButton type="submit" missing={code.length < 6 && 'Type all 6 digits of the code.'} busy={busy && 'Saving…'}>
              Save and sign in
            </MainButton>
          </div>
        </form>
      )}
    </div>
  );
};
