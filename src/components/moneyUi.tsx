import type { WorkspaceSnapshot } from '../types';
import type { SecurityChallengeContext } from './SecurityChallengeModal';

/** Pieces shared by the money screens. */
export const dayName = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** "Tuesday 13 January", from a full date and time. */
export const longDay = (at: string) =>
  new Date(at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

export const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'That did not work. Please try again.');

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
