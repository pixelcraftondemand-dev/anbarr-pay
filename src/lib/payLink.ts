import type { UserProfile } from '../types';

const site = () => (typeof window === 'undefined' ? 'https://anbarrpay.com' : window.location.origin);

/** What a person's QR code holds. Any phone camera opens it, with who to pay already filled in. */
export function payMeLink(user: Pick<UserProfile, 'handle' | 'accountNumber'>): string {
  return `${site()}/?to=${user.accountNumber ?? user.handle.replace(/^@/, '')}`;
}

/** The link and QR code of a request for an exact amount. */
export const requestLink = (code: string): string => `${site()}/?pay=${encodeURIComponent(code)}`;

/** A shop's checkout, for the phone of somebody who is buying on a computer. */
export const checkoutLink = (id: string): string => `${site()}/?mode=gateway&session=${encodeURIComponent(id)}&scan=1`;

export type PayLink = { to: string } | { payCode: string } | { checkout: string };

/** Reads what a QR code or link says: who to pay, or which request. Null for anything that is not ours. */
export function readPayLink(raw: string): PayLink | null {
  const text = raw.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const ours = url.origin === site() || /^(www\.)?anbarrpay\.com$/.test(url.hostname);
  if (!ours) return null;
  const checkout = url.searchParams.get('mode') === 'gateway' && url.searchParams.get('session');
  if (checkout) return /^[A-Za-z0-9-]{4,48}$/.test(checkout) ? { checkout: checkoutLink(checkout) } : null;
  const payCode = url.searchParams.get('pay');
  if (payCode && /^[A-Za-z0-9-]{4,32}$/.test(payCode)) return { payCode: payCode.toUpperCase() };
  const to = url.searchParams.get('to');
  return to && /^@?[A-Za-z0-9_.-]{3,24}$/.test(to) ? { to } : null;
}
