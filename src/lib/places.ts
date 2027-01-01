import type { OpenWith, ScreenId, WorkspaceSnapshot } from '../types';

/** One screen somebody opened, with what it opened with. The last one in the trail is on the screen. */
export interface Place {
  id: number;
  screen: ScreenId;
  openWith: OpenWith;
}

let made = 0;
export const placeFor = (screen: ScreenId, openWith: OpenWith = {}): Place => ({ id: ++made, screen, openWith });

export interface Tab {
  id: ScreenId;
  label: string;
  icon: string;
}

/** Somebody can have a card here, or add money from the bank card they already have. */
export const hasCards = ({ open, cards }: WorkspaceSnapshot) => open.cards || open.fromCard || cards.length > 0;

/** The bar at the bottom. Cards get a place there only once there is something to do with them. */
export function tabsFor(snapshot: WorkspaceSnapshot): Tab[] {
  return [
    { id: 'overview', label: 'Home', icon: 'home' },
    { id: 'services', label: 'Services', icon: 'grid_view' },
    ...(hasCards(snapshot) ? [{ id: 'cards' as const, label: 'Cards', icon: 'credit_card' }] : []),
    { id: 'account', label: 'Account', icon: 'person' },
  ];
}

export interface OpenedLink {
  place?: Place;
  /** Back from the payment page of a bank card or bank account: the top-up that was started. */
  added?: string;
  /** What the sign-in page says about it. */
  reason?: string;
}

/**
 * Links that open one thing: somebody's QR code (?to=), a payment request (?pay=), a fundraiser,
 * an Osusu to join, or a top-up that was just paid. They wait until the person has signed in.
 */
export function linkIn(search: string): OpenedLink {
  const params = new URLSearchParams(search);
  const added = params.get('added');
  if (added && /^[A-Za-z0-9-]{4,48}$/.test(added)) return { added };

  const payCode = params.get('pay');
  if (payCode && /^[A-Za-z0-9-]{4,32}$/.test(payCode)) {
    return { place: placeFor('pay-request', { payCode: payCode.toUpperCase() }), reason: 'Sign in to see this payment. Nothing is paid until you agree.' };
  }

  const to = params.get('to');
  if (to && /^@?[A-Za-z0-9_.-]{3,24}$/.test(to)) {
    const amount = Number(params.get('amount'));
    const note = params.get('for')?.slice(0, 90);
    return {
      place: placeFor('send', { to, note: note || undefined, amount: Number.isFinite(amount) && amount > 0 ? amount : undefined }),
      reason: 'Sign in to pay this person. Nothing is paid until you agree.',
    };
  }

  const fundraiserId = params.get('fundraiser');
  if (fundraiserId && /^[A-Za-z0-9-]{4,32}$/.test(fundraiserId)) {
    return { place: placeFor('fundraisers', { fundraiserId: fundraiserId.toUpperCase() }), reason: 'Sign in to give to this fundraiser.' };
  }
  // From the public list of fundraisers.
  if (params.has('fundraisers')) return { place: placeFor('fundraisers'), reason: 'Sign in to start a fundraiser.' };

  const osusuCode = params.get('osusu');
  if (osusuCode && /^[A-Za-z0-9]{6,12}$/.test(osusuCode)) {
    return { place: placeFor('osusu', { osusuCode: osusuCode.toUpperCase() }), reason: 'Sign in to see this Osusu. You join only if you agree.' };
  }
  return {};
}
