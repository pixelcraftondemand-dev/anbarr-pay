import type { StoredRailMovement, StoredUser } from './db.ts';
import { CARD_HOLD_DAYS } from '../src/lib/bankCards.ts';

/**
 * Card money on hold.
 *
 * A top-up from a Visa or Mastercard lands in the wallet as soon as the card page says it was paid,
 * but the card's owner can still dispute it for weeks. Without a wait, someone with a stolen card
 * could add money and cash it out to Orange Money, or send it to another wallet that does, within
 * minutes, and the chargeback would come back to Anbarr Pay. So for CARD_HOLD_DAYS after it
 * arrives, card money may not leave the wallet at all. That includes paying a shop or a listing,
 * because anyone can open a shop or a listing here and be the other half of the same trick.
 * The check runs inside checkOutflowLimits in server.ts, which every way out of the wallet calls.
 */

const DAY = 86_400_000;
export const CARD_HOLD_MS = CARD_HOLD_DAYS * DAY;
/** A card payment can settle up to three days after it starts (the card job looks that far back). */
const LOOKBACK_MS = CARD_HOLD_MS + 3 * DAY;

export interface CardHoldDb {
  listCardPayments(userId: string, sinceIso: string): Promise<StoredRailMovement[]>;
}

const minor = (n: number) => Math.round(n * 100);
const sle = (m: number) => `SLE ${(m / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (ms: number) =>
  `${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' }).format(new Date(ms))} GMT`;

/** Card money that arrived too recently to leave the wallet, in minor units, and when the last of it frees up. */
export async function cardMoneyOnHold(db: CardHoldDb, userId: string, at = Date.now()): Promise<{ minor: number; until: number | null }> {
  const list = await db.listCardPayments(userId, new Date(at - LOOKBACK_MS).toISOString());
  let held = 0;
  let until: number | null = null;
  for (const m of list) {
    if (m.status !== 'completed') continue;
    // A finished card payment is not written again, so its last update is when the money arrived.
    const arrived = Date.parse(m.updatedAt);
    if (!Number.isFinite(arrived) || arrived + CARD_HOLD_MS <= at) continue;
    held += minor(m.amount);
    until = Math.max(until ?? 0, arrived + CARD_HOLD_MS);
  }
  return { minor: held, until };
}

/** What a customer sees under their balance: how much still waits, and when the last of it can be used. */
export async function cardHoldSummary(
  db: CardHoldDb,
  user: Pick<StoredUser, 'id' | 'balance'>,
  at = Date.now(),
): Promise<{ amount: number; until: string } | null> {
  const balance = minor(user.balance);
  if (balance <= 0) return null;
  const hold = await cardMoneyOnHold(db, user.id, at);
  return hold.minor > 0 ? { amount: Math.min(hold.minor, balance) / 100, until: new Date(hold.until!).toISOString() } : null;
}

/**
 * Whether `amount` can leave the wallet without touching card money on hold. When the balance is
 * short anyway, it says yes and leaves the caller's own balance check to give its usual answer.
 */
export async function checkCardHold(
  db: CardHoldDb,
  user: Pick<StoredUser, 'id' | 'balance'>,
  amount: number,
  at = Date.now(),
): Promise<{ ok: true } | { ok: false; error: string }> {
  const balance = minor(user.balance);
  const wanted = minor(amount);
  if (wanted <= 0 || wanted > balance) return { ok: true };
  const hold = await cardMoneyOnHold(db, user.id, at);
  if (hold.minor === 0) return { ok: true };
  const free = balance - Math.min(hold.minor, balance);
  if (wanted <= free) return { ok: true };
  const held = Math.min(hold.minor, balance);
  return {
    ok: false,
    error:
      `${sle(held)} you added from a card is in your wallet, but it can be spent, sent or cashed out only ${CARD_HOLD_DAYS} days after it arrived ` +
      `(the last of it on ${when(hold.until!)}). ` +
      (free > 0 ? `You can use up to ${sle(free)} now.` : 'Nothing else in your wallet can be used yet.'),
  };
}
