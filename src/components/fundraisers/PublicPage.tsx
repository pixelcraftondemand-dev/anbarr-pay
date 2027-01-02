import React from 'react';

/** Around the fundraiser pages that anybody can open, signed in or not. */
export const PublicPage: React.FC<{ signInHref?: string; children: React.ReactNode }> = ({ signInHref, children }) => (
  <div className="min-h-screen pt-phone pb-phone flex flex-col bg-surface text-ink antialiased">
    <header className="sticky top-phone z-40 bg-surface/90 backdrop-blur border-b border-border">
      <div className="mx-auto max-w-5xl h-16 px-4 sm:px-6 flex items-center justify-between gap-3">
        <a href="/" className="inline-flex items-center gap-2.5 font-display text-lg font-bold tracking-tight text-ink">
          <img src="/icon.svg" alt="" className="w-8 h-8 rounded-lg" />
          Anbarr Pay
        </a>
        {signInHref && (
          <a href={signInHref} className="inline-flex h-11 items-center rounded-full border border-border-strong px-4 text-base font-semibold text-ink hover:bg-surface-muted">
            Sign in
          </a>
        )}
      </div>
    </header>
    <main className="flex-1">{children}</main>
    {/* On phones the page for one fundraiser has a button over its bottom. */}
    <footer className="border-t border-border pb-24 lg:pb-0">
      <nav aria-label="About Anbarr Pay" className="mx-auto flex max-w-5xl flex-wrap gap-x-6 px-4 py-4 text-base text-ink-muted sm:px-6">
        {[
          ['/fundraisers', 'All fundraisers'],
          ['/help', 'Help'],
          ['/terms', 'Terms'],
          ['/privacy', 'Privacy'],
        ].map(([href, label]) => (
          <a key={href} href={href} className="inline-flex min-h-11 items-center hover:text-ink">
            {label}
          </a>
        ))}
      </nav>
    </footer>
  </div>
);
