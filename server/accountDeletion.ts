import crypto from 'node:crypto';
import { isAdminAccount } from './admin.ts';
import { fromCard } from './cards.ts';
import { fromMinor, toMinor, type AnbarrDatabase, type ClosedAccount, type StoredUser } from './db.ts';
import { RECORDS_KEPT_YEARS } from '../src/config/company.ts';
import { REFUND_HOLD_DAYS } from '../src/lib/refundHold.ts';

/**
 * Deleting an account. Payment rows must outlive the customer, so the users row stays as an empty
 * shell (no name, contact, password, PIN or passkeys) and everything that is not a payment record
 * goes. Who the customer was is kept apart in closed_accounts until `keepUntil`.
 */

export interface DeletionBlocker {
  code:
    | 'BALANCE'
    | 'CARD_BALANCE'
    | 'PAYMENT_IN_PROGRESS'
    | 'PROTECTED_ORDER'
    | 'ACTIVE_FUNDRAISER'
    | 'FUNDRAISER_BALANCE'
    | 'FUNDRAISER_REVIEW'
    | 'OPEN_OSUSU'
    | 'OSUSU_DEBT'
    | 'OPEN_LOAN'
    | 'LOANS_GIVEN'
    | 'SHOP_RESERVE'
    | 'ADMIN_ACCOUNT';
  title: string;
  /** What to do first, in plain words. */
  fix: string;
}

const money = (n: number) => `SLE ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Everything that has to be finished before this account can be deleted. Empty means go ahead. */
export async function findDeletionBlockers(db: AnbarrDatabase, user: StoredUser): Promise<DeletionBlocker[]> {
  // One after another: inside a transaction they all share a single connection.
  const orders = await db.getUserOrders(user.id);
  const heldCheckouts = await db.countHeldCheckouts(user.id);
  const payments = await db.countPaymentsInProgress(user.id);
  const cards = await db.getUserCards(user.id);
  const fundraisers = await db.listFundraisers({ organiserId: user.id, limit: 200 });
  const osusu = await db.listOsusuGroupsFor(user.id);

  const blockers: DeletionBlocker[] = [];
  if (isAdminAccount(user)) {
    blockers.push({
      code: 'ADMIN_ACCOUNT',
      title: 'This account runs Anbarr Pay',
      fix: 'An admin account cannot be deleted from the app. Take away its admin access first.',
    });
  }
  if (toMinor(user.balance) > 0) {
    blockers.push({
      code: 'BALANCE',
      title: `You still have ${money(user.balance)} in your wallet`,
      fix: 'Cash it out or send it to someone first.',
    });
  }
  const onCards = fromMinor(cards.reduce((sum, c) => sum + toMinor(fromCard(c.balance, c.currency)), 0));
  if (toMinor(onCards) > 0) {
    blockers.push({
      code: 'CARD_BALANCE',
      title: `You still have ${money(onCards)} on a card`,
      fix: 'Open Cards and move it back to your wallet, then cash it out or send it.',
    });
  }
  if (payments > 0) {
    blockers.push({
      code: 'PAYMENT_IN_PROGRESS',
      title: payments === 1 ? 'A payment is still in progress' : `${payments} payments are still in progress`,
      fix: 'Wait for it to finish, then try again. If it is still here tomorrow, contact us from the Help page.',
    });
  }
  const openOrders = orders.filter((o) => o.status === 'in_escrow');
  if (openOrders.length + heldCheckouts > 0) {
    blockers.push({
      code: 'PROTECTED_ORDER',
      title: 'You have a safe payment that is not finished',
      fix: openOrders.some((o) => o.buyerId === user.id)
        ? 'Open Pay safely, say you got what you paid for, or take your money back. Then try again.'
        : 'Wait until it is paid or given back, then try again.',
    });
  }
  if (fundraisers.some((f) => f.status === 'active' || f.status === 'paused')) {
    blockers.push({
      code: 'ACTIVE_FUNDRAISER',
      title: 'You have a fundraiser that is not closed',
      fix: 'Open it in Services, close it, and move the money to your wallet.',
    });
  }
  if (fundraisers.some((f) => f.status === 'completed' && toMinor(f.balance) > 0)) {
    blockers.push({
      code: 'FUNDRAISER_BALANCE',
      title: 'A closed fundraiser still has money in it',
      fix: 'Open it in Services and withdraw the money.',
    });
  }
  if (fundraisers.some((f) => f.status === 'taken_down' && toMinor(f.balance) > 0)) {
    blockers.push({
      code: 'FUNDRAISER_REVIEW',
      title: 'We are still reviewing one of your fundraisers',
      fix: 'It has money in it that must be settled first. Contact us from the Help page.',
    });
  }
  const osusuDebt = await db.getOsusuDebt(user.id);
  if (osusuDebt > 0) {
    blockers.push({
      code: 'OSUSU_DEBT',
      title: `You owe ${money(osusuDebt)} to people in your Osusu`,
      fix: 'Add money to your wallet and pay it in Services, under Osusu.',
    });
  }
  const openOsusu = osusu.find((g) => g.status === 'running') ?? osusu.find((g) => g.status === 'gathering');
  if (openOsusu) {
    blockers.push({
      code: 'OPEN_OSUSU',
      title: `You are in an Osusu: ${openOsusu.name}`,
      fix: openOsusu.status === 'running' ? 'Other people are counting on your payments. Finish it first.' : 'Open it in Services and leave it or cancel it first.',
    });
  }
  const loan = (await db.listLoans({ borrowerId: user.id })).find((l) => l.status === 'running' || l.status === 'waiting');
  if (loan) {
    blockers.push({
      code: 'OPEN_LOAN',
      title: loan.status === 'running' ? `You still owe ${money(fromMinor(toMinor(loan.amount) - toMinor(loan.paid)))} on a loan` : 'You have a loan request waiting',
      fix: loan.status === 'running' ? 'Pay it back in Services, under Microfinance.' : 'Cancel it in Services, under Microfinance.',
    });
  }
  if ((await db.listLoans({ lenderId: user.id, status: 'running' })).length > 0) {
    blockers.push({
      code: 'LOANS_GIVEN',
      title: 'People are still paying you back',
      fix: 'Their payments come to this wallet. Wait until the loans you gave are paid back.',
    });
  }
  // With a safe payment open, the one above already explains the held money.
  if (toMinor(user.reservedBalance) > 0 && heldCheckouts === 0) {
    blockers.push({
      code: 'SHOP_RESERVE',
      title: `${money(user.reservedBalance)} from your shop sales is held for refunds`,
      fix: `It goes into your wallet about ${REFUND_HOLD_DAYS} days after each sale. Cash it out then, and try again.`,
    });
  }
  return blockers;
}

export function keepRecordsUntil(deletedAt: Date): string {
  const until = new Date(deletedAt);
  until.setUTCFullYear(until.getUTCFullYear() + RECORDS_KEPT_YEARS);
  return until.toISOString();
}

/**
 * Deletes the account, or returns what still has to be done first. The account row is locked, so
 * money arriving at the same moment is either counted here or refused afterwards.
 */
export async function deleteAccount(
  db: AnbarrDatabase,
  userId: string,
  at = new Date(),
): Promise<{ ok: true; closed: ClosedAccount } | { ok: false; blockers: DeletionBlocker[] }> {
  return db.runInTransaction(async () => {
    const user = await db.getUserById(userId, { forUpdate: true });
    if (!user) throw new Error('Account not found.');
    const blockers = await findDeletionBlockers(db, user);
    if (blockers.length > 0) return { ok: false as const, blockers };
    const closed: ClosedAccount = {
      userId: user.id,
      name: user.name,
      handle: user.handle,
      phone: user.phone,
      deletedAt: at.toISOString(),
      keepUntil: keepRecordsUntil(at),
    };
    await db.closeAccount(user, closed, `closed_${crypto.randomBytes(8).toString('hex')}`);
    return { ok: true as const, closed };
  });
}
