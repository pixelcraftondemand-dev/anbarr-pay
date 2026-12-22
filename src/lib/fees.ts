/**
 * What sending money out of Anbarr Pay costs: 1% to mobile money or a bank, with no cap, like
 * Orange Money's own cash-out price. Paying another Anbarr Pay user is free. The app shows this
 * fee and the server charges it, so both read it here.
 */
export const cashOutFee = (amount: number): number => Math.round(amount * 100 * 0.01) / 100;
