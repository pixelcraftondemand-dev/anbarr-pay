import React, { useState } from 'react';
import { api, setAuthToken } from '../lib/api';
import { AccountRole, WorkspaceSnapshot } from '../types';

interface AuthGateProps {
  onSuccess: (snapshot: WorkspaceSnapshot) => void;
  title?: string;
  subtitle?: string;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  onSuccess,
  title = 'Access your Anbarr Pay wallet',
  subtitle = 'Open a personal or business wallet to hold SLE, send instant transfers, issue virtual cards, and pay bills.',
}) => {
  const [mode, setMode] = useState<'register' | 'login'>('register');
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<AccountRole>('merchant');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (mode === 'register') {
        const res = await api.register({ name, handle, email, phone, role, password });
        setAuthToken(res.token);
        onSuccess(res.snapshot);
      } else {
        const res = await api.login({ identifier, password });
        setAuthToken(res.token);
        onSuccess(res.snapshot);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to authenticate.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-lg mx-auto bg-surface-card border border-border rounded-3xl p-6 sm:p-8 shadow-xs">
      <div className="mb-6">
        <h1 className="font-display text-2xl font-bold text-ink tracking-tight">{title}</h1>
        <p className="text-sm text-ink-muted mt-1.5 leading-relaxed">{subtitle}</p>
      </div>

      {/* Mode Segmented Control */}
      <div className="grid grid-cols-2 gap-1 p-1 bg-surface-muted rounded-2xl mb-6">
        <button
          type="button"
          onClick={() => {
            setMode('register');
            setError(null);
          }}
          className={`h-10 text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap ${
            mode === 'register'
              ? 'bg-surface-card text-ink shadow-xs'
              : 'text-ink-muted hover:text-ink'
          }`}
        >
          Create Account
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('login');
            setError(null);
          }}
          className={`h-10 text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap ${
            mode === 'login'
              ? 'bg-surface-card text-ink shadow-xs'
              : 'text-ink-muted hover:text-ink'
          }`}
        >
          Sign In
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-5 p-3 rounded-lg bg-danger-soft border border-danger/20 text-danger text-xs font-medium flex items-center gap-2"
        >
          <span className="material-symbols-outlined text-[16px] shrink-0">error</span>
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        {mode === 'register' ? (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
                  className="w-full h-10 px-3 rounded-lg border border-border bg-surface-card text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
                />
              </div>

              <div>
                <label htmlFor="reg-handle" className="block text-xs font-semibold text-ink mb-1.5">
                  Anbarr @handle
                </label>
                <div className="flex items-center h-10 px-3 rounded-lg border border-border bg-surface-card focus-within:border-primary">
                  <span className="text-sm text-ink-subtle font-mono mr-1">@</span>
                  <input
                    id="reg-handle"
                    type="text"
                    required
                    value={handle}
                    onChange={(e) => setHandle(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                    placeholder="yourname"
                    className="w-full bg-transparent text-sm text-ink font-mono placeholder:text-ink-subtle focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
                  className="w-full h-10 px-3 rounded-lg border border-border bg-surface-card text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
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
                  className="w-full h-10 px-3 rounded-lg border border-border bg-surface-card text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
                />
              </div>
            </div>

            <div>
              <span className="block text-xs font-semibold text-ink mb-1.5">Account Role</span>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setRole('merchant')}
                  className={`p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                    role === 'merchant'
                      ? 'border-primary bg-primary-soft/60 text-ink'
                      : 'border-border bg-surface-card text-ink-muted hover:border-border-strong'
                  }`}
                >
                  <div className="text-xs font-semibold text-ink">Business / Merchant</div>
                  <div className="text-[11px] text-ink-muted mt-0.5">
                    Create payment links, collect payouts, manage team cards
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setRole('buyer')}
                  className={`p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                    role === 'buyer'
                      ? 'border-primary bg-primary-soft/60 text-ink'
                      : 'border-border bg-surface-card text-ink-muted hover:border-border-strong'
                  }`}
                >
                  <div className="text-xs font-semibold text-ink">Personal Wallet</div>
                  <div className="text-[11px] text-ink-muted mt-0.5">
                    Send money, pay bills, hold protected transfers
                  </div>
                </button>
              </div>
            </div>
          </>
        ) : (
          <div>
            <label htmlFor="login-id" className="block text-xs font-semibold text-ink mb-1.5">
              Email or @handle
            </label>
            <input
              id="login-id"
              type="text"
              required
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="@handle or email@example.com"
              className="w-full h-10 px-3 rounded-lg border border-border bg-surface-card text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
            />
          </div>
        )}

        <div>
          <label htmlFor="auth-password" className="block text-xs font-semibold text-ink mb-1.5">
            Password
          </label>
          <div className="relative">
            <input
              id="auth-password"
              type={showPassword ? 'text' : 'password'}
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 8 characters"
              className="w-full h-10 pl-3 pr-10 rounded-lg border border-border bg-surface-card text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
            />
            <button
              type="button"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-subtle hover:text-ink cursor-pointer"
            >
              <span className="material-symbols-outlined text-[18px]">
                {showPassword ? 'visibility_off' : 'visibility'}
              </span>
            </button>
          </div>
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="w-full h-12 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold transition-colors cursor-pointer"
        >
          {submitting
            ? 'Please wait...'
            : mode === 'register'
              ? 'Create Account'
              : 'Sign In'}
        </button>
      </form>
    </div>
  );
};
