import React, { useState } from 'react';
import type { WorkspaceSnapshot } from '../../types';
import { FintechAuthFlow } from '../FintechAuthFlow';
import { Notice } from '../ui';

const LAST_HANDLE_STORAGE_KEY = 'anbarr_last_identifier';

interface AuthEntryScreenProps {
  /** Why somebody is here, when they followed a link to pay. */
  reason?: string;
  onAuthSuccess: (snapshot: WorkspaceSnapshot) => void;
}

const Brand: React.FC<{ light?: boolean }> = ({ light }) => (
  <div className="flex items-center gap-2.5">
    <img src="/icon.svg" alt="" width="40" height="40" className={`w-10 h-10 rounded-[11px] ${light ? 'ring-2 ring-white/40' : ''}`} />
    <span className={`font-display text-xl font-semibold ${light ? 'text-white' : 'text-ink'}`}>Anbarr Pay</span>
  </div>
);

/** Sign in or open an account. Wide screens also say, on the left, what Anbarr Pay is for. */
export const AuthEntryScreen: React.FC<AuthEntryScreenProps> = ({ reason, onAuthSuccess }) => {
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
      // Private windows cannot store it.
    }
  };

  return (
    <div className="flex-1 flex flex-col lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <aside className="hidden lg:flex flex-col gap-24 bg-hero text-on-hero px-14 py-12 xl:px-20">
        <Brand light />
        <div className="max-w-md">
          <p className="font-display text-4xl xl:text-5xl leading-[1.1] font-semibold">Your Leones, ready to send and cash out.</p>
          <p className="mt-5 text-lg text-white/85 leading-relaxed">
            Pay anyone on Anbarr Pay for free, and move money to Orange Money or Afrimoney when you need cash.
          </p>
        </div>
      </aside>

      <main className="flex-1 w-full max-w-lg mx-auto px-5 pt-6 pb-8 lg:pt-24 flex flex-col bg-surface">
        <div className="lg:hidden mb-8">
          <Brand />
        </div>
        {reason && <Notice className="mb-6">{reason}</Notice>}
        <FintechAuthFlow defaultIdentifier={lastHandle} onRememberIdentifier={rememberHandle} onSuccess={onAuthSuccess} />
        <p className="mt-auto pt-12 text-[15px] text-ink-muted">We never ask for your PIN, password or code by phone, SMS or WhatsApp.</p>
      </main>
    </div>
  );
};
