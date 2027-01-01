/**
 * What a phone receives when `amount` leaves a fundraiser. The 1% cash-out fee (computeTransferFee)
 * comes out of the amount, so the two parts always add up to it and nothing is left in the wallet.
 */
export function phonePayout(amount: number): { received: number; fee: number } {
  const cents = Math.round(amount * 100);
  const receivedCents = Math.round((cents * 100) / 101);
  return { received: receivedCents / 100, fee: (cents - receivedCents) / 100 };
}
