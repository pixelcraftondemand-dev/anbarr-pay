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
}

export const Navbar: React.FC<NavbarProps> = ({
  currentScreen,
  isAuthenticated,
  theme,
  onToggleTheme,
  onNavigate,
  onPrimaryCta,
}) => {
  const navItems: Array<{ id: ScreenId; label: string }> = [
    { id: 'overview', label: 'Wallet' },
    { id: 'cards', label: 'Cards' },
    { id: 'services', label: 'Services' },
    { id: 'send', label: 'Send' },
  ];

  return (
    <header className="no-print hidden md:block sticky top-0 z-40 w-full bg-surface-card/90 backdrop-blur-md border-b border-border">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        {/* Zone 1: App Icon + Brand Wordmark */}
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

        {/* Zone 2: Desktop Single-Line Navigation */}
        <nav className="hidden md:flex items-center gap-6" aria-label="Primary">
          {navItems.map((item) => {
            const active =
              currentScreen === item.id ||
              (item.id === 'overview' && currentScreen === 'receipt');
            return (
              <a
                key={item.id}
                href={`#${item.id}`}
                aria-current={active ? 'page' : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate(item.id);
                }}
                className={`relative py-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active ? 'text-ink font-semibold' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {item.label}
                {active && <span className="absolute inset-x-0 bottom-0 h-0.5 bg-primary" />}
              </a>
            );
          })}
        </nav>

        {/* Zone 3: Install App, Light/Dark App Theme, Primary Action */}
        <div className="flex items-center gap-2 shrink-0">
          <PWAInstallButton />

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
