import React from 'react';
import { ScreenId } from '../types';

interface BottomNavProps {
  currentScreen: ScreenId;
  onNavigate: (screen: ScreenId) => void;
}

export const BottomNav: React.FC<BottomNavProps> = ({ currentScreen, onNavigate }) => {
  const tabs: Array<{ id: ScreenId; label: string; icon: string }> = [
    { id: 'overview', label: 'Accounts', icon: 'account_balance_wallet' },
    { id: 'cards', label: 'Cards', icon: 'credit_card' },
    { id: 'services', label: 'Services', icon: 'grid_view' },
  ];

  return (
    <nav
      aria-label="App Navigation"
      className="no-print md:hidden fixed bottom-0 inset-x-0 z-40 bg-surface-card/95 backdrop-blur-md border-t border-border pb-safe"
    >
      <div className="grid grid-cols-3 h-16 max-w-md mx-auto px-2">
        {tabs.map((tab) => {
          const active =
            currentScreen === tab.id ||
            (tab.id === 'overview' && (currentScreen === 'receipt' || currentScreen === 'send'));
          return (
            <button
              key={tab.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => onNavigate(tab.id)}
              className="flex flex-col items-center justify-center gap-1 min-h-[44px] cursor-pointer transition-colors"
            >
              <span
                className={`w-11 h-7 rounded-full flex items-center justify-center transition-colors ${
                  active ? 'bg-primary-soft text-primary' : 'text-ink-muted'
                }`}
              >
                <span className="material-symbols-outlined text-[21px]">{tab.icon}</span>
              </span>
              <span
                className={`text-[11px] leading-none whitespace-nowrap ${
                  active ? 'text-primary font-semibold' : 'text-ink-muted font-medium'
                }`}
              >
                {tab.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
