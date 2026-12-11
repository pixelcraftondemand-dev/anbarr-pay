import React from 'react';
import { ScreenId } from '../types';

interface FooterProps {
  onNavigate: (screen: ScreenId) => void;
}

export const Footer: React.FC<FooterProps> = ({ onNavigate }) => {
  return (
    <footer className="no-print hidden md:block border-t border-border bg-surface-card mt-14">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-6 flex flex-row items-center justify-between gap-4 text-xs text-ink-subtle">
        <p>© {new Date().getFullYear()} Anbarr Pay. Digital wallet, transfers, and virtual cards.</p>
        <div className="flex items-center gap-6">
          <button
            type="button"
            onClick={() => onNavigate('overview')}
            className="hover:text-ink transition-colors cursor-pointer whitespace-nowrap"
          >
            Accounts
          </button>
          <button
            type="button"
            onClick={() => onNavigate('cards')}
            className="hover:text-ink transition-colors cursor-pointer whitespace-nowrap"
          >
            Cards
          </button>
          <button
            type="button"
            onClick={() => onNavigate('services')}
            className="hover:text-ink transition-colors cursor-pointer whitespace-nowrap"
          >
            Services
          </button>
          <button
            type="button"
            onClick={() => onNavigate('send')}
            className="hover:text-ink transition-colors cursor-pointer whitespace-nowrap"
          >
            Send Money
          </button>
        </div>
      </div>
    </footer>
  );
};
