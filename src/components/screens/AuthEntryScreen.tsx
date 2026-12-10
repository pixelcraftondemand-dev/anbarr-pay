import React, { useState } from 'react';
import { useAuthOptions } from '../../hooks/useAuthOptions';
import { WorkspaceSnapshot } from '../../types';
import { FintechAuthFlow } from '../FintechAuthFlow';
import { PWAInstallButton } from '../PWAInstallButton';

const LAST_HANDLE_STORAGE_KEY = 'anbarr_last_identifier';

interface AuthEntryScreenProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  pendingPayCode: string | null;
  onAuthSuccess: (snapshot: WorkspaceSnapshot) => void;
}

const leones = (amount: number) =>
  `Le ${amount.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;

// Must match computeTransferFee() in server.ts.
const cashOutFee = (amount: number) => Math.min(25, Math.round(amount * 0.5) / 100);
const SAMPLE_AMOUNTS = [100, 500, 2000, 10000];

/** The wallet's real prices, posted up front like the tariff board at a mobile-money agent. */
const TariffBoard: React.FC<{ className?: string; mobileMoneyOpen: boolean | undefined }> = ({
  className = '',
  mobileMoneyOpen,
}) => {
  const [amount, setAmount] = useState(500);
  const fee = cashOutFee(amount);

  return (
    <section aria-label="What it costs" className={`bg-[#131c4b] text-white ${className}`}>
      <dl className="text-base border-b border-white/20">
        {(
          [
            ['Send to anyone on Anbarr Pay', 'Free'],
            ['Cash out to Orange Money or Afrimoney', '0.5%'],
            ['The most you pay on one cash-out', 'Le 25'],
          ] as const
        ).map(([what, price]) => (
          <div key={what} className="flex items-baseline justify-between gap-6 py-4 border-t border-white/20">
            <dt>{what}</dt>
            <dd className="font-display text-xl font-semibold text-amber-400 tabular-nums whitespace-nowrap">
              {price}
            </dd>
          </div>
        ))}
      </dl>

      <div className="pt-6 space-y-3">
        <p className="text-sm text-white/75">Try an amount to cash out</p>
        <div role="group" aria-label="Amount to cash out, in Leones" className="grid grid-cols-4 gap-2">
          {SAMPLE_AMOUNTS.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={amount === value}
              onClick={() => setAmount(value)}
              className={`h-11 rounded-lg border text-sm font-semibold tabular-nums cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${
                amount === value
                  ? 'border-amber-400 bg-amber-400 text-[#131c4b]'
                  : 'border-white/30 text-white hover:border-white/70'
              }`}
            >
              {value.toLocaleString('en-US')}
            </button>
          ))}
        </div>
        <p aria-live="polite" className="text-base leading-relaxed tabular-nums">
          The phone gets {leones(amount)}. The fee is{' '}
          <span className="font-semibold text-amber-400">{leones(fee)}</span>, so {leones(amount + fee)} leaves
          your wallet.
        </p>
      </div>

      {mobileMoneyOpen === false && (
        <p className="mt-6 text-sm text-white/75 leading-relaxed">
          Orange Money and Afrimoney are still being connected. You can open your wallet now, and cash in or
          out once they are on.
        </p>
      )}
    </section>
  );
};

export const AuthEntryScreen: React.FC<AuthEntryScreenProps> = ({
  theme,
  onToggleTheme,
  pendingPayCode,
  onAuthSuccess,
}) => {
  const options = useAuthOptions();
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

  return (
    <div className="relative flex-1 flex flex-col lg:grid lg:grid-cols-2">
      <div className="absolute right-3 top-3 lg:right-6 lg:top-6 flex items-center gap-1">
        <PWAInstallButton />
        <button
          type="button"
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          onClick={onToggleTheme}
          className="w-11 h-11 rounded-full flex items-center justify-center text-white lg:text-ink-muted lg:hover:bg-surface-muted cursor-pointer"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className="w-5 h-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {theme === 'dark' ? (
              <>
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
              </>
            ) : (
              <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
            )}
          </svg>
        </button>
      </div>

      <div className="bg-[#131c4b] text-white px-5 pt-4 pb-6 sm:px-10 lg:px-14 lg:py-12 xl:px-20 lg:flex lg:flex-col lg:gap-14">
        <div className="flex items-center gap-2.5 h-9">
          <img src="/icon.svg" alt="" width="36" height="36" className="w-9 h-9" />
          <span className="font-display text-lg font-semibold">Anbarr Pay</span>
        </div>
        <div className="mt-5 lg:my-auto max-w-lg">
          <h1 className="font-display text-[1.75rem] leading-[1.15] sm:text-4xl lg:text-5xl lg:leading-[1.08] font-semibold">
            See the fee before you send your Leones.
          </h1>
          <TariffBoard className="hidden lg:block mt-10" mobileMoneyOpen={options?.mobileMoney} />
        </div>
      </div>

      <main className="flex-1 w-full max-w-lg mx-auto px-5 pt-4 pb-10 sm:px-10 lg:flex lg:flex-col lg:justify-center lg:py-20">
        {pendingPayCode && (
          <p className="mb-5 px-4 py-3 rounded-xl bg-primary-soft text-ink text-sm leading-relaxed">
            Sign in to pay request <span className="font-semibold">{pendingPayCode}</span>. You will see the
            amount before you pay.
          </p>
        )}
        <FintechAuthFlow
          defaultIdentifier={lastHandle}
          onRememberIdentifier={rememberHandle}
          onSuccess={onAuthSuccess}
        />
      </main>

      <TariffBoard className="lg:hidden px-5 pt-5 pb-10 sm:px-10" mobileMoneyOpen={options?.mobileMoney} />
    </div>
  );
};
