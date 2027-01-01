import React from 'react';
import type { Tab } from '../lib/places';
import type { ScreenId } from '../types';
import { Icon } from './ui';

interface NavbarProps {
  tabs: Tab[];
  current: ScreenId;
  onOpen: (screen: ScreenId) => void;
}

/** The same tabs as on phones, at the top of wide screens. */
export const Navbar: React.FC<NavbarProps> = ({ tabs, current, onOpen }) => (
  <header className="no-print hidden md:block sticky top-phone z-40 w-full bg-surface-card border-b border-border">
    <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-8 px-6">
      <button
        type="button"
        onClick={() => onOpen('overview')}
        className="inline-flex items-center gap-2.5 rounded-lg font-display text-lg font-bold text-ink cursor-pointer"
      >
        <img src="/icon.svg" alt="" className="h-8 w-8 rounded-lg" />
        Anbarr Pay
      </button>
      <nav className="flex items-center gap-2" aria-label="Main">
        {tabs.map((tab) => {
          const active = tab.id === current;
          return (
            <button
              key={tab.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => onOpen(tab.id)}
              className={`inline-flex h-11 items-center gap-2 rounded-full px-4 text-base font-semibold cursor-pointer ${
                active ? 'bg-primary-soft text-primary' : 'text-ink-muted hover:text-ink'
              }`}
            >
              <Icon name={tab.icon} className="text-[22px]" />
              {tab.label}
            </button>
          );
        })}
      </nav>
    </div>
  </header>
);
