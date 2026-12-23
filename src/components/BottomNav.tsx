import React from 'react';
import type { Tab } from '../lib/places';
import type { ScreenId } from '../types';
import { Icon } from './ui';

interface BottomNavProps {
  tabs: Tab[];
  current: ScreenId;
  onOpen: (screen: ScreenId) => void;
}

export const BottomNav: React.FC<BottomNavProps> = ({ tabs, current, onOpen }) => (
  <nav aria-label="Main" className="no-print md:hidden fixed bottom-0 inset-x-0 z-40 bg-surface-card border-t border-border pb-safe">
    <div className="mx-auto flex h-18 max-w-md px-2">
      {tabs.map((tab) => {
        const active = tab.id === current;
        return (
          <button
            key={tab.id}
            type="button"
            aria-current={active ? 'page' : undefined}
            onClick={() => onOpen(tab.id)}
            className={`flex min-w-0 flex-1 flex-col items-center justify-center gap-1 cursor-pointer ${active ? 'text-primary' : 'text-ink-muted'}`}
          >
            <span className={`flex h-8 w-14 items-center justify-center rounded-full ${active ? 'bg-primary-soft' : ''}`}>
              <Icon name={tab.icon} className="text-[26px]" />
            </span>
            <span className="text-sm leading-none font-semibold">{tab.label}</span>
          </button>
        );
      })}
    </div>
  </nav>
);
