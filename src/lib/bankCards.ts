/** Adding money from a Visa or Mastercard: the smallest amount, and the most at a time and in a day (SLE). */
export const CARD_MIN = 10;
export const CARD_LIMITS = {
  standard: { perTime: 2_500, perDay: 5_000 },
  verified: { perTime: 10_000, perDay: 25_000 },
} as const;

/** "Visa •••• 4242", the same on the card list, the receipt and the staff screen. */
export const cardTitle = (c: { scheme: string; last4: string }) => `${c.scheme === 'visa' ? 'Visa' : 'Mastercard'} •••• ${c.last4}`;

/**
 * Money added from a card can leave the wallet (spent, sent or cashed out) only this many days after
 * it arrives, so a stolen card cannot be turned into Orange Money in minutes. See server/cardHold.ts.
 */
export const CARD_HOLD_DAYS = 3;
