import React from 'react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="no-print fixed top-[calc(env(safe-area-inset-top,0px)+0.5rem)] md:top-20 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-full bg-warning text-surface px-4 py-2 text-[15px] font-semibold shadow-lg whitespace-nowrap"
    >
      <span className="material-symbols-outlined text-[20px]" aria-hidden="true">wifi_off</span>
      <span>No internet</span>
    </div>
  );
};
