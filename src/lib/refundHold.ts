/** Days a shop's 15% stays set aside after a sale. The payout runs every morning at 06:00 UTC. */
export const REFUND_HOLD_DAYS = 3;
const PAYOUT_HOUR_UTC = 6;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Sales paid at or before this moment are due. */
export function refundHoldCutoff(now: Date): string {
  return new Date(now.getTime() - REFUND_HOLD_DAYS * DAY_MS).toISOString();
}

/** The first morning payout once the hold on a sale is over. */
export function refundHoldPayoutAt(paidAt: string): string {
  const due = new Date(Date.parse(paidAt) + REFUND_HOLD_DAYS * DAY_MS);
  const payout = new Date(due);
  payout.setUTCHours(PAYOUT_HOUR_UTC, 0, 0, 0);
  if (payout < due) payout.setUTCDate(payout.getUTCDate() + 1);
  return payout.toISOString();
}
