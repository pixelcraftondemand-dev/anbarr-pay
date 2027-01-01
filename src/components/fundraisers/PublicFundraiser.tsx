import React from 'react';
import type { WorkspaceSnapshot } from '../../types';
import { FundraiserPage } from './FundraiserPage';

/** anbarrpay.com/f/:id for anyone with the link, signed in or not. */
export const PublicFundraiser: React.FC<{
  fundraiserId: string;
  snapshot: WorkspaceSnapshot | null;
  onSnapshotUpdate?: (snapshot: WorkspaceSnapshot, toast?: string) => void;
}> = ({ fundraiserId, snapshot, onSnapshotUpdate }) => {
  // Signing in happens in the app, which then opens this fundraiser again.
  const signIn = () => {
    window.location.href = `/?fundraiser=${encodeURIComponent(fundraiserId)}`;
  };
  return (
    <div className="min-h-screen pt-phone pb-phone flex flex-col bg-surface text-ink antialiased">
      <header className="sticky top-phone z-40 bg-surface/90 backdrop-blur border-b border-border">
        <div className="mx-auto max-w-5xl h-16 px-4 sm:px-6 flex items-center justify-between gap-3">
          <a href="/" className="inline-flex items-center gap-2.5 font-display text-lg font-bold tracking-tight text-ink">
            <img src="/icon.svg" alt="" className="w-7 h-7 rounded-lg" />
            Anbarr Pay
          </a>
          {!snapshot && (
            <button type="button" onClick={signIn} className="h-11 px-4 rounded-full border border-border-strong text-base font-semibold text-ink hover:bg-surface-muted cursor-pointer">
              Sign in
            </button>
          )}
        </div>
      </header>
      <main className="flex-1">
        <FundraiserPage fundraiserId={fundraiserId} snapshot={snapshot} onSnapshotUpdate={onSnapshotUpdate} onSignIn={signIn} />
      </main>
      <footer className="border-t border-border pb-24 lg:pb-0">
        <div className="mx-auto max-w-5xl px-4 sm:px-6 py-6 flex flex-wrap items-center justify-between gap-3 text-sm text-ink-muted">
          <span>Raise money with Anbarr Pay. No fee.</span>
          <nav className="flex gap-4" aria-label="About Anbarr Pay">
            <a href="/help" className="hover:text-ink">Help</a>
            <a href="/terms" className="hover:text-ink">Terms</a>
            <a href="/privacy" className="hover:text-ink">Privacy</a>
          </nav>
        </div>
      </footer>
    </div>
  );
};
