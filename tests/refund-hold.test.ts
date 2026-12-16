import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { StoredCheckoutSession } from '../server/db';
import { payOutRefundHolds, refundHoldSummary } from '../server/refundHold';
import { refundHoldPayoutAt } from '../src/lib/refundHold';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

const NOW = new Date('2026-12-20T06:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

const sale = (id: string, over: Partial<StoredCheckoutSession> = {}): StoredCheckoutSession => ({
  id, merchantId: 'shop', merchantName: 'Shop', merchantHandle: 'shop', publicKey: 'pk', amount: 100,
  refundedAmount: 0, reservedAmount: 15, title: `Sale ${id}`, allowedOrigins: [], status: 'paid',
  createdAt: daysAgo(4), expiresAt: daysAgo(4), paidAt: daysAgo(4), ...over,
});

async function shopWith(sales: StoredCheckoutSession[], reserved: number, shopId = 'shop', mem = new MemoryAnbarrDatabase()) {
  await mem.runInTransaction(async () => {
    await mem.insertUser({
      id: shopId, name: 'Isatu Shop', handle: shopId, email: `${shopId}@example.com`, phone: '', role: 'merchant',
      passwordHash: 'x', passwordSalt: 'x', kycTier: 'standard', balance: 85, reservedBalance: reserved,
      biometricCredentials: [], createdAt: daysAgo(30),
    } as never);
  });
  for (const s of sales) await mem.insertCheckoutSession(s);
  const db = mem.asAnbarrDatabase();
  let n = 0;
  const run = (held: string[] = [], at = NOW) =>
    payOutRefundHolds(db, { newId: (p) => `${p}-${++n}-${shopId}`, isHeld: async (id) => held.includes(id) }, at);
  const money = async (id = shopId) => {
    const u = (await mem.getUserById(id))!;
    return [u.balance, u.reservedBalance];
  };
  const payouts = async () =>
    (await mem.getUserTransactions(shopId, { limit: 50, offset: 0 })).transactions.filter((t) => t.type === 'reserve_release');
  return { mem, db, run, money, payouts };
}

describe("a shop's 15%", () => {
  it('is paid 3 days after the sale, once', async () => {
    const shop = await shopWith([sale('A', { paidAt: daysAgo(3) })], 15);
    assert.deepEqual(await shop.run([], new Date(NOW.getTime() - 1)), { shops: 0, amount: 0 });
    assert.deepEqual(await shop.money(), [85, 15]);
    assert.deepEqual(await shop.run(), { shops: 1, amount: 15 });
    assert.deepEqual(await shop.run(), { shops: 0, amount: 0 });
    assert.deepEqual(await shop.money(), [100, 0]);
    const [tx] = await shop.payouts();
    assert.deepEqual([tx.amount, tx.direction, tx.status, tx.balanceAfter], [15, 'credit', 'completed', 100]);
  });

  it('comes as one payout and one receipt when several sales are due', async () => {
    const shop = await shopWith([sale('A'), sale('B', { reservedAmount: 4.35 }), sale('C', { paidAt: daysAgo(1) })], 34.35);
    assert.deepEqual(await shop.run(), { shops: 1, amount: 19.35 });
    assert.deepEqual(await shop.money(), [104.35, 15]);
    assert.equal((await shop.payouts()).length, 1);
  });

  it('leaves out what was refunded, and never touches a DealGuard payment', async () => {
    const shop = await shopWith([
      sale('PART', { refundedAmount: 10, reservedAmount: 5 }),
      sale('FULL', { status: 'refunded', refundedAmount: 100, reservedAmount: 0 }),
      sale('GUARD', { escrow: true, escrowStatus: 'held', reservedAmount: 100 }),
    ], 105);
    assert.deepEqual(await shop.run(), { shops: 1, amount: 5 });
    assert.deepEqual(await shop.money(), [90, 100]);
    assert.equal((await shop.mem.getCheckoutSessionById('GUARD'))!.reservedAmount, 100);
  });

  it('waits while the account is paused, then arrives', async () => {
    const shop = await shopWith([sale('A')], 15);
    assert.equal((await shop.run(['shop'])).shops, 0);
    assert.deepEqual(await shop.money(), [85, 15]);
    assert.equal((await shop.run()).shops, 1);
  });

  it('pays nothing to a shop whose figures disagree, and still pays the others', async (t) => {
    t.mock.method(console, 'error', () => {});
    const shop = await shopWith([sale('A')], 10);
    const other = await shopWith([sale('B', { merchantId: 'other' })], 15, 'other', shop.mem);
    assert.deepEqual(await other.run(), { shops: 1, amount: 15 });
    assert.deepEqual(await shop.money('shop'), [85, 10]);
    assert.equal((await shop.mem.getCheckoutSessionById('A'))!.reservedAmount, 15);
    assert.deepEqual(await other.money(), [100, 0]);
  });

  it('shows the shop what is held and the morning the next part arrives', async () => {
    assert.equal(refundHoldPayoutAt('2026-12-15T05:59:00.000Z'), '2026-12-18T06:00:00.000Z');
    assert.equal(refundHoldPayoutAt('2026-12-15T06:00:01.000Z'), '2026-12-19T06:00:00.000Z');
    const shop = await shopWith([
      sale('A', { paidAt: '2026-12-18T09:00:00.000Z' }),
      sale('B', { paidAt: '2026-12-19T09:00:00.000Z', reservedAmount: 30 }),
    ], 45);
    assert.deepEqual(await refundHoldSummary(shop.db, (await shop.mem.getUserById('shop'))!), {
      amount: 45, nextAmount: 15, nextPayoutAt: '2026-12-22T06:00:00.000Z', days: 3,
    });
  });
});
