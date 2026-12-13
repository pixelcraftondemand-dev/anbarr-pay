import React from 'react';
import { ScreenId } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

interface NavbarProps {
  currentScreen: ScreenId;
  isAuthenticated: boolean;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onNavigate: (screen: ScreenId) => void;
  onPrimaryCta: () => void;
  onOpenHelp?: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  currentScreen,
  isAuthenticated,
  theme,
  onToggleTheme,
  onNavigate,
  onPrimaryCta,
  onOpenHelp,
}) => {
  const navItems: Array<{ id: ScreenId; label: string; icon: string }> = [
    { id: 'overview', label: 'Accounts', icon: 'account_balance_wallet' },
    { id: 'cards', label: 'Cards', icon: 'credit_card' },
    { id: 'services', label: 'Services', icon: 'grid_view' },
  ];

  return (
    <header className="no-print hidden md:block sticky top-0 z-40 w-full bg-surface-card/90 backdrop-blur-md border-b border-border">
      <div className="mx-auto flex h-15 max-w-6xl items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
        {/* Zone 1: Brand Wordmark */}
        <button
          type="button"
          onClick={() => onNavigate('overview')}
          className="inline-flex items-center gap-2.5 font-display text-lg font-bold tracking-tight text-ink whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-primary rounded-lg"
        >
          <img
            src="/icon.svg"
            alt=""
            className="w-7 h-7 rounded-lg shrink-0"
          />
          <span>Anbarr Pay</span>
        </button>

        {/* Zone 2: Clean 3-Tab Desktop Navigation (Accounts, Cards, Services) */}
        <nav className="flex items-center gap-7" aria-label="Primary">
          {navItems.map((item) => {
            const active =
              currentScreen === item.id ||
              (item.id === 'overview' && (currentScreen === 'receipt' || currentScreen === 'send'));
            return (
              <a
                key={item.id}
                href={`#${item.id}`}
                aria-current={active ? 'page' : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate(item.id);
                }}
                className={`relative py-4 inline-flex items-center gap-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active ? 'text-ink font-semibold' : 'text-ink-muted hover:text-ink'
                }`}
              >
                <span className="material-symbols-outlined text-[18px]">{item.icon}</span>
                <span>{item.label}</span>
                {active && <span className="absolute inset-x-0 bottom-0 h-0.5 bg-primary" />}
              </a>
            );
          })}
        </nav>

        {/* Zone 3: Install, Theme Toggle, Primary Action */}
        <div className="flex items-center gap-2.5 shrink-0">
          <PWAInstallButton />

          {onOpenHelp && (
            <a
              href="/help"
              aria-label="Help"
              title="Help"
              onClick={(event) => {
                event.preventDefault();
                onOpenHelp();
              }}
              className="w-9 h-9 rounded-full border border-border bg-surface-card hover:bg-surface-muted text-ink-muted hover:text-ink flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              <span className="material-symbols-outlined text-[18px]">help</span>
            </a>
          )}

          <button
            type="button"
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
            onClick={onToggleTheme}
            className="w-9 h-9 rounded-full border border-border bg-surface-card hover:bg-surface-muted text-ink-muted hover:text-ink flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <span className="material-symbols-outlined text-[18px]">
              {theme === 'dark' ? 'light_mode' : 'dark_mode'}
            </span>
          </button>

          <button
            type="button"
            onClick={onPrimaryCta}
            className="h-9 px-4 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            {isAuthenticated ? 'Send Money' : 'Sign In'}
          </button>
        </div>
      </div>
    </header>
  );
};
