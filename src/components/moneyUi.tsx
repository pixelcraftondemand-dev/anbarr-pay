import React, { useEffect, useRef } from 'react';
import type { WorkspaceSnapshot } from '../types';
import { Icon } from './fundraisers/shared';
import type { SecurityChallengeContext } from './SecurityChallengeModal';

/** Pieces shared by the money services (Osusu and Microfinance). */
export const dayName = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
export const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'That did not work. Try again.');

export const mainButton = 'w-full min-h-[52px] px-5 rounded-full bg-primary text-on-primary text-base font-bold font-display hover:bg-primary-hover disabled:opacity-60 cursor-pointer';
export const quietButton = 'min-h-[44px] px-4 rounded-full border border-border text-sm font-semibold text-ink hover:bg-surface-muted disabled:opacity-60 cursor-pointer';
export const card = 'bg-surface-card border border-border rounded-3xl p-5';

/** Asks for the PIN or fingerprint for exactly this target and amount. */
export const approval = (
  snapshot: WorkspaceSnapshot,
  target: string,
  amount: number,
  title: string,
  subtitle: string,
  onAuthorized: (scaToken: string) => void | Promise<void>,
): SecurityChallengeContext => ({
  mode: 'action-sca',
  identifier: snapshot.user.handle,
  displayName: snapshot.user.name,
  biometricsEnrolled: snapshot.user.biometricsEnabled,
  action: 'transfer',
  target,
  amount,
  title,
  subtitle,
  onAuthorized,
});

export const ErrorNote: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="p-3 rounded-xl bg-danger-soft text-danger text-sm" role="alert">{children}</div>
);

/** Opens each page at its top: on a phone it starts below the service icons. */
export const BackButton: React.FC<{ to: string; onClick: () => void }> = ({ to, onClick }) => {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, []);
  return (
    <button ref={ref} type="button" onClick={onClick} className="scroll-mt-20 inline-flex items-center gap-1.5 h-11 pr-3 text-sm font-semibold text-ink-muted hover:text-ink cursor-pointer">
      <Icon name="arrow_back" /> {to}
    </button>
  );
};
