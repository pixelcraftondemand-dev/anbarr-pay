import React from 'react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="no-print fixed top-16 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-full bg-warning text-white px-3.5 py-1.5 text-xs font-semibold shadow-lg whitespace-nowrap"
    >
      <span className="material-symbols-outlined text-[15px]">wifi_off</span>
      <span>Offline Mode — Cached shell active</span>
    </div>
  );
};
