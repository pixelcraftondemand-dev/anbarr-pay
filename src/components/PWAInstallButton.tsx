import React, { useState } from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="inline-flex items-center gap-1.5 h-9 px-3 rounded-full bg-primary-soft text-primary hover:opacity-90 text-xs font-semibold transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
        </svg>
        <span>Install App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex items-center gap-1.5 h-9 px-3 rounded-full border border-border bg-surface-card text-xs font-semibold text-ink hover:bg-surface-muted transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <span className="material-symbols-outlined text-[16px]">ios_share</span>
          <span>Install App</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs p-4"
            role="dialog"
            aria-modal="true"
          >
            <div className="w-full max-w-sm rounded-3xl bg-surface-card border border-border p-6 shadow-2xl space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-lg font-bold text-ink">Install Anbarr Pay</h3>
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => setShowIOSGuide(false)}
                  className="w-9 h-9 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[18px]">close</span>
                </button>
              </div>
              <ol className="space-y-2.5 text-sm text-ink-muted">
                <li>
                  1. Tap the <strong className="text-ink">Share</strong> button in Safari&apos;s toolbar.
                </li>
                <li>
                  2. Scroll down and tap <strong className="text-ink">Add to Home Screen</strong>.
                </li>
                <li>
                  3. Open Anbarr Pay directly from your home screen like a native app.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full h-11 rounded-2xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold cursor-pointer"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
