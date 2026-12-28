import { fromMinor, toMinor, type AnbarrDatabase, type StoredUser } from './db.ts';
import { REFUND_HOLD_DAYS, refundHoldCutoff, refundHoldPayoutAt } from '../src/lib/refundHold.ts';

/**
 * The 15% kept back from an ordinary shop sale goes to the shop REFUND_HOLD_DAYS after the sale,
 * less anything already refunded from it. DealGuard payments are not touched: the shop releases those.
 */
export async function payOutRefundHolds(
  db: AnbarrDatabase,
  deps: { newId: (prefix: string) => string; isHeld: (userId: string) => Promise<boolean> },
  at = new Date(),
): Promise<{ shops: number; amount: number }> {
  const cutoff = refundHoldCutoff(at);
  let shops = 0;
  let totalMinor = 0;
  for (const shopId of await db.listShopsWithDueRefundHolds(cutoff)) {
    try {
      // A paused account keeps its hold until the pause is lifted.
      if (await deps.isHeld(shopId)) continue;
      const paidMinor = await payShop(db, deps.newId, shopId, cutoff, at);
      if (paidMinor > 0) {
        shops += 1;
        totalMinor += paidMinor;
      }
    } catch (err) {
      // One shop's problem must not keep the others waiting; it is tried again on the next run.
      console.error(`[refund-hold] payout for ${shopId} failed:`, err);
    }
  }
  return { shops, amount: fromMinor(totalMinor) };
}

/** One payout and one receipt a shop, however many sales came due. */
async function payShop(
  db: AnbarrDatabase,
  newId: (prefix: string) => string,
  shopId: string,
  cutoff: string,
  at: Date,
): Promise<number> {
  return db.runInTransaction(async () => {
    // Sales first, then the wallet: the same order a refund locks them in.
    const sales = await db.listRefundHolds(shopId, { paidBefore: cutoff, forUpdate: true });
    const shop = await db.getUserById(shopId, { forUpdate: true });
    if (!shop || sales.length === 0) return 0;
    const dueMinor = sales.reduce((sum, s) => sum + toMinor(s.reservedAmount), 0);
    const reservedMinor = toMinor(shop.reservedBalance);
    if (dueMinor > reservedMinor) {
      throw new Error(`sales hold ${dueMinor} but the wallet has only ${reservedMinor} set aside`);
    }
    shop.reservedBalance = fromMinor(reservedMinor - dueMinor);
    shop.balance = fromMinor(toMinor(shop.balance) + dueMinor);
    await db.updateUser(shop);
    for (const sale of sales) await db.updateCheckoutSession({ ...sale, reservedAmount: 0 });
    await db.insertTransaction({
      id: newId('TXN'),
      userId: shop.id,
      type: 'reserve_release',
      status: 'completed',
      amount: fromMinor(dueMinor),
      fee: 0,
      direction: 'credit',
      channel: 'anbarr',
      counterpartyName: 'Anbarr Pay',
      note:
        sales.length === 1
          ? `Money held for refunds, now yours · ${sales[0].title}`
          : `Money held for refunds, now yours · ${sales.length} sales`,
      createdAt: at.toISOString(),
      balanceAfter: shop.balance,
    });
    return dueMinor;
  });
}

/** What a shop sees under its balance: how much is held for refunds, and the next payout. */
export async function refundHoldSummary(db: AnbarrDatabase, user: StoredUser) {
  if (toMinor(user.reservedBalance) <= 0) return null;
  const sales = await db.listRefundHolds(user.id);
  if (sales.length === 0) return null;
  const payouts = sales.map((s) => ({ minor: toMinor(s.reservedAmount), on: refundHoldPayoutAt(s.paidAt!) }));
  const nextPayoutAt = payouts.reduce((first, p) => (p.on < first ? p.on : first), payouts[0].on);
  return {
    amount: fromMinor(payouts.reduce((sum, p) => sum + p.minor, 0)),
    nextAmount: fromMinor(payouts.filter((p) => p.on === nextPayoutAt).reduce((sum, p) => sum + p.minor, 0)),
    nextPayoutAt,
    days: REFUND_HOLD_DAYS,
  };
}
