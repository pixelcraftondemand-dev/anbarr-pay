/**
 * Whether fingerprint is turned on for THIS phone.
 *
 * The account only knows that some phone has it on. Asking a phone that does not opens a
 * confusing system window about other devices, so each phone remembers its own.
 */
const KEY = 'anbarr_fingerprint_v1:';
const keyFor = (handle: string) => KEY + handle.trim().toLowerCase().replace(/^@+/, '');

export function savedFingerprint(handle: string): string | null {
  try {
    return localStorage.getItem(keyFor(handle));
  } catch {
    return null;
  }
}

export function rememberFingerprint(handle: string, credentialId: string): void {
  try {
    localStorage.setItem(keyFor(handle), credentialId);
  } catch {
    // Private browsing: the fingerprint button still works, it just does not open by itself.
  }
}

export function forgetFingerprint(handle: string): void {
  try {
    localStorage.removeItem(keyFor(handle));
  } catch {
    // nothing was stored
  }
}

/**
 * The phone's own fingerprint window takes the focus away from the app. While it is open, that is
 * not somebody leaving the app, so the screen must not be covered or locked. Never for longer than
 * the window can stay open.
 */
let openUntil = 0;

export function fingerprintWindowOpen(): boolean {
  return Date.now() < openUntil;
}

export async function withFingerprintWindow<T>(work: () => Promise<T>): Promise<T> {
  openUntil = Date.now() + 60_000;
  try {
    return await work();
  } finally {
    // The app gets the focus back a moment after the answer.
    openUntil = Date.now() + 1_000;
  }
}
