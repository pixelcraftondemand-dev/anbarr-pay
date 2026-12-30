import React, { useState } from 'react';
import { WorkspaceSnapshot } from '../../types';
import { FintechAuthFlow } from '../FintechAuthFlow';
import { FEATURES } from '../../lib/features';

const LAST_HANDLE_STORAGE_KEY = 'anbarr_last_identifier';

interface AuthEntryScreenProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  pendingPayCode: string | null;
  onAuthSuccess: (snapshot: WorkspaceSnapshot) => void;
}

const LockIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    className={className}
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect x="4" y="11" width="16" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);

/** The logo and name. On phones it is the page's heading, since the wide-screen headline is hidden there. */
const Brand: React.FC<{ light?: boolean; heading?: boolean }> = ({ light, heading }) => {
  const Name = heading ? 'h1' : 'span';
  return (
    <div className="flex items-center gap-2.5">
      <img src="/icon.svg" alt="" width="40" height="40" className={`w-10 h-10 rounded-[11px] ${light ? 'ring-2 ring-white/40' : ''}`} />
      <Name className={`font-display text-xl font-semibold ${light ? 'text-white' : 'text-ink'}`}>Anbarr Pay</Name>
    </div>
  );
};

/** Standard fintech sign-in: brand panel on wide screens, one card for Sign in and Create account. */
export const AuthEntryScreen: React.FC<AuthEntryScreenProps> = ({ pendingPayCode, onAuthSuccess }) => {
  const [lastHandle] = useState(() => {
    try {
      return localStorage.getItem(LAST_HANDLE_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });

  const rememberHandle = (handle: string) => {
    try {
      localStorage.setItem(LAST_HANDLE_STORAGE_KEY, handle);
    } catch {
      // ignore storage failure
    }
  };

  const year = new Date().getFullYear();

  return (
    <div className="flex-1 flex flex-col lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <aside className="hidden lg:flex flex-col justify-between bg-hero text-on-hero px-14 py-12 xl:px-20">
        <Brand light />
        <div className="max-w-md">
          <h1 className="font-display text-4xl xl:text-5xl leading-[1.1] font-semibold">
            Your Leones, ready to send and cash out.
          </h1>
          <p className="mt-5 text-lg text-white/85 leading-relaxed">
            Pay anyone on Anbarr Pay for free, and move money to Orange Money or Afrimoney when you need cash.
          </p>
        </div>
        <p className="flex items-center gap-2 text-sm text-white/80">
          <LockIcon />
          Every payment is confirmed with your PIN.
        </p>
      </aside>

      <div className="flex-1 flex flex-col bg-surface">
        <main className="flex-1 w-full max-w-md mx-auto px-4 sm:px-6 pt-8 pb-6 sm:pt-14 lg:pt-0 flex flex-col justify-center">
          <div className="lg:hidden mb-6 px-1">
            <Brand heading />
          </div>

          {pendingPayCode && (
            <p className="mb-4 px-4 py-3 rounded-xl bg-primary-soft text-ink text-sm leading-relaxed">
              Sign in to pay request <span className="font-semibold">{pendingPayCode}</span>. You will see the
              amount before you pay.
            </p>
          )}

          <div className="bg-surface-card border border-border rounded-3xl p-5 sm:p-8">
            <FintechAuthFlow
              defaultIdentifier={lastHandle}
              onRememberIdentifier={rememberHandle}
              onSuccess={onAuthSuccess}
            />
          </div>

          <p className="mt-5 px-1 flex items-start gap-2 text-xs text-ink-subtle leading-relaxed">
            <LockIcon className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            Anbarr Pay staff will never ask for your PIN, password or a sign-in code by phone, SMS or WhatsApp.
          </p>

          {FEATURES.fundraisers && (
            <a
              href="/fundraisers"
              className="mt-4 flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface-card px-4 py-3 text-sm text-ink hover:bg-surface-muted"
            >
              <span>
                <span className="block font-semibold">Looking for a fundraiser?</span>
                <span className="block text-xs text-ink-muted">Search causes people are raising money for. No account needed.</span>
              </span>
              <span className="material-symbols-outlined text-[20px] text-ink-muted" aria-hidden="true">
                arrow_forward
              </span>
            </a>
          )}
        </main>

        <footer className="py-6 px-4 text-center text-xs text-ink-subtle">
          &copy; {year} Anbarr Pay. All rights reserved.
        </footer>
      </div>
    </div>
  );
};
