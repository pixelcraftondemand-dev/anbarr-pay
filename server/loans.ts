import { Router, type NextFunction, type Request, type Response } from 'express';
import { fromMinor, toMinor, type AnbarrDatabase, type StoredLoan, type StoredTransaction, type StoredUser } from './db.ts';
import { sanitizeText } from './security.ts';
import { LOAN_EVERY, LOAN_MAX, LOAN_MIN, LOAN_MIN_PARTS, loanDueOn, loanPart, loanStanding, type LoanEvery } from '../src/lib/loans.ts';

/**
 * Microfinance: interest-free loans for small businesses.
 *
 * Anbarr Pay never lends and never makes money up. A lender is an account the owner switched on in
 * the console. The lender reads an application and approves it with their PIN, and the amount goes
 * from the lender's wallet to the borrower's. Nothing is added to it: no interest, no fee, no
 * penalty for paying late.
 *
 * The borrower agrees with their PIN, before a lender sees the application, that each part is taken
 * from their wallet on its day. A part that is missing stays owed and is taken once the wallet has
 * it. Until the loan is paid back they cannot ask for another or delete the account.
 *
 * Every money step locks both people (in id order), then the loan.
 */

type Limits = { ok: true } | { ok: false; error: string };

export interface LoanDeps {
  db: AnbarrDatabase;
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  idemp: (scope: string, required?: boolean) => (req: Request, res: Response, next: NextFunction) => void;
  walletSensitiveLimiter: (req: Request, res: Response, next: NextFunction) => void;
  consumeAndVerifySca: (userId: string, rawToken: string, action: string, target: string, amountMinor: number) => Promise<Limits>;
  checkOutflowLimits: (user: StoredUser, amount: number) => Promise<Limits>;
  checkBalanceCap: (user: StoredUser, amount: number) => Limits;
  buildSnapshot: (user: StoredUser) => Promise<unknown>;
  newId: (prefix: string) => string;
  /** An account on hold: nothing is taken from it automatically, and it gets no loan. */
  isHeld?: (userId: string) => Promise<boolean>;
  /** For tests: what day it is, as YYYY-MM-DD. */
  today?: () => string;
}

class LoanError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

type LoanMove = 'loan_given' | 'loan_received' | 'loan_payment' | 'loan_repaid';

const money = (n: number) => `SLE ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const now = () => new Date().toISOString();

/** What the borrower sees. */
function view(l: StoredLoan, today: string) {
  return {
    id: l.id,
    status: l.status,
    amount: l.amount,
    every: l.every,
    parts: l.parts,
    part: loanPart(l),
    business: l.business,
    purpose: l.purpose,
    paid: l.paid,
    lenderName: l.lenderName,
    reason: l.reason,
    createdAt: l.createdAt,
    ...(l.status === 'running' ? loanStanding(l, today) : { left: 0, dueNow: 0, late: 0, next: null }),
  };
}

export function createLoans(deps: LoanDeps) {
  const { db } = deps;
  const router = Router();
  const today = deps.today ?? (() => new Date().toISOString().slice(0, 10));
  router.use(deps.requireAuth);

  const run = (fn: (req: Request, res: Response, user: StoredUser) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, res.locals.user as StoredUser).catch((err) => {
      if (err instanceof LoanError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      next(err);
    });
  };

  const loanId = (req: Request) => sanitizeText(req.params.id, 48).toUpperCase();
  const notFound = () => new LoanError('This loan was not found.', 404);

  async function approved(req: Request, user: StoredUser, target: string, amount: number) {
    const sca = await deps.consumeAndVerifySca(user.id, sanitizeText(req.body?.scaToken, 128), 'transfer', target, toMinor(amount));
    if (sca.ok === false) throw new LoanError(sca.error, 403);
  }

  async function move(user: StoredUser, loan: StoredLoan, type: LoanMove, amount: number, other: string, note: string) {
    const credit = type === 'loan_received' || type === 'loan_repaid';
    user.balance = fromMinor(toMinor(user.balance) + (credit ? 1 : -1) * toMinor(amount));
    const tx: StoredTransaction = {
      id: deps.newId('TXN'),
      userId: user.id,
      type,
      status: 'completed',
      amount,
      fee: 0,
      direction: credit ? 'credit' : 'debit',
      channel: 'anbarr',
      counterpartyName: other,
      note,
      orderId: loan.id,
      createdAt: now(),
      balanceAfter: user.balance,
    };
    await db.updateUser(user);
    await db.insertTransaction(tx);
  }

  const save = (l: StoredLoan) => db.updateLoan(Object.assign(l, { updatedAt: now() }));

  /** Both people locked, then the loan, read again under the lock. */
  async function locked<T>(loan: StoredLoan, lenderId: string, fn: (l: StoredLoan, borrower: StoredUser, lender: StoredUser) => Promise<T>): Promise<T> {
    return db.runInTransaction(async () => {
      const people = await db.getUsersByIdsForUpdate([loan.borrowerId, lenderId]);
      const fresh = await db.getLoan(loan.id, { forUpdate: true });
      const borrower = people.get(loan.borrowerId);
      const lender = people.get(lenderId);
      if (!fresh || !borrower || !lender) throw notFound();
      return fn(fresh, borrower, lender);
    });
  }

  /** The lender gets their own money back, so their wallet limit does not stop it. */
  async function repay(l: StoredLoan, borrower: StoredUser, lender: StoredUser, amount: number) {
    await move(borrower, l, 'loan_payment', amount, l.lenderName ?? lender.name, 'Loan payment');
    await move(lender, l, 'loan_repaid', amount, l.borrowerName, 'Loan paid back');
    l.paid = fromMinor(toMinor(l.paid) + toMinor(amount));
    if (toMinor(l.paid) >= toMinor(l.amount)) l.status = 'finished';
    await save(l);
  }

  /** Takes what is due, one whole part at a time, as far as the wallet goes. */
  async function settle(loan: StoredLoan): Promise<boolean> {
    if (!loan.lenderId || (await deps.isHeld?.(loan.borrowerId))) return false;
    return locked(loan, loan.lenderId, async (l, borrower, lender) => {
      let moved = false;
      while (l.status === 'running') {
        const { dueNow, next } = loanStanding(l, today());
        if (dueNow <= 0 || !next || toMinor(borrower.balance) < toMinor(next.amount)) break;
        await repay(l, borrower, lender, next.amount);
        moved = true;
      }
      return moved;
    });
  }

  // ---------------- read ----------------

  async function forLender(lender: StoredUser) {
    const waiting = (await db.listLoans({ status: 'waiting' })).filter((l) => l.borrowerId !== lender.id);
    const given = await db.listLoans({ lenderId: lender.id });
    const people = await db.getUsersByIdsForUpdate([...waiting, ...given].map((l) => l.borrowerId));
    const done = await db.countFinishedLoans([...people.keys()]);
    const full = (l: StoredLoan) => {
      const u = people.get(l.borrowerId);
      return { ...view(l, today()), borrower: { name: l.borrowerName, handle: l.borrowerHandle, phone: u?.phone ?? '', finished: done.get(l.borrowerId) ?? 0 } };
    };
    return { waiting: waiting.map(full), given: given.filter((l) => l.status === 'running' || l.status === 'finished').map(full) };
  }

  router.get('/', run(async (_req, res, user) => {
    const lender = await db.isLender(user.id);
    res.json({
      loans: (await db.listLoans({ borrowerId: user.id })).map((l) => view(l, today())),
      hasLender: lender || (await db.countLenders()) > 0,
      canAsk: user.kycTier === 'verified',
      lending: lender ? await forLender(user) : null,
    });
  }));

  async function reply(res: Response, id: string, user: StoredUser, status = 200) {
    const me = (await db.getUserById(user.id))!;
    res.status(status).json({ loan: view((await db.getLoan(id))!, today()), snapshot: await deps.buildSnapshot(me) });
  }

  // ---------------- asking ----------------

  router.post('/', deps.walletSensitiveLimiter, run(async (req, res, user) => {
    const business = sanitizeText(req.body?.business, 80);
    const purpose = sanitizeText(req.body?.purpose, 300);
    const amount = Math.round(Number(req.body?.amount) * 100) / 100;
    const parts = Number(req.body?.parts);
    const every = String(req.body?.every ?? '') as LoanEvery;
    if (user.kycTier !== 'verified') throw new LoanError('Get your ID approved first, under Bank & ID. A lender must know who they are lending to.', 403);
    if (await db.isLender(user.id)) throw new LoanError('This is a lender account, so it cannot ask for a loan.', 403);
    if (business.length < 3) throw new LoanError('Write what your business is called or what you sell.');
    if (purpose.length < 10) throw new LoanError('Write what the money is for, in a sentence.');
    if (!Number.isFinite(amount) || amount < LOAN_MIN || amount > LOAN_MAX) throw new LoanError(`You can ask for between ${money(LOAN_MIN)} and ${money(LOAN_MAX)}.`);
    if (!Object.hasOwn(LOAN_EVERY, every)) throw new LoanError('Choose weekly or monthly.');
    if (!Number.isInteger(parts) || parts < LOAN_MIN_PARTS || parts > LOAN_EVERY[every].most) {
      throw new LoanError(`Pay back in ${LOAN_MIN_PARTS} to ${LOAN_EVERY[every].most} ${LOAN_EVERY[every].one}s.`);
    }
    const open = () => db.listLoans({ borrowerId: user.id }).then((all) => all.find((l) => l.status === 'waiting' || l.status === 'running'));
    const refuseOpen = (l: StoredLoan | undefined) => {
      if (l) throw new LoanError(l.status === 'waiting' ? 'You already have a loan request waiting. Cancel it to send a new one.' : 'Pay back the loan you have first.', 409);
    };
    refuseOpen(await open());
    const debt = await db.getOsusuDebt(user.id);
    if (debt > 0) throw new LoanError(`You owe ${money(debt)} in an Osusu. Pay it first.`, 403);
    // The PIN covers these exact terms and taking each part on its day.
    await approved(req, user, `loan:ask:${every}:${parts}`, amount);

    const at = now();
    const loan: StoredLoan = {
      id: deps.newId('LON'), borrowerId: user.id, borrowerName: user.name, borrowerHandle: '@' + user.handle, business, purpose, amount, every, parts,
      status: 'waiting', lenderId: null, lenderName: null, startsOn: null, paid: 0, reason: null, createdAt: at, updatedAt: at,
    };
    await db.runInTransaction(async () => {
      await db.getUserById(user.id, { forUpdate: true });
      refuseOpen(await open());
      await db.insertLoan(loan);
    });
    await reply(res, loan.id, user, 201);
  }));

  router.post('/:id/cancel', run(async (req, res, user) => {
    const id = loanId(req);
    await db.runInTransaction(async () => {
      const l = await db.getLoan(id, { forUpdate: true });
      if (!l || l.borrowerId !== user.id) throw notFound();
      if (l.status !== 'waiting') throw new LoanError('This request has already been answered.', 409);
      await save(Object.assign(l, { status: 'cancelled' }));
    });
    await reply(res, id, user);
  }));

  // ---------------- lending ----------------

  async function asLender(req: Request, user: StoredUser): Promise<StoredLoan> {
    const l = (await db.isLender(user.id)) ? await db.getLoan(loanId(req)) : null;
    if (!l || l.borrowerId === user.id) throw notFound();
    return l;
  }
  const stillWaiting = (l: StoredLoan) => {
    if (l.status !== 'waiting') throw new LoanError(l.status === 'cancelled' ? 'The person cancelled this request.' : 'This request has already been answered.', 409);
  };

  router.post('/:id/approve', deps.walletSensitiveLimiter, run(async (req, res, user) => {
    const before = await asLender(req, user);
    stillWaiting(before);
    if (toMinor(user.balance) < toMinor(before.amount)) throw new LoanError(`You need ${money(before.amount)} in your wallet to lend this. You have ${money(user.balance)}.`);
    if (await deps.isHeld?.(before.borrowerId)) throw new LoanError('This person’s account is being checked. Try again later.', 409);
    await approved(req, user, `loan:${before.id.toLowerCase()}:give`, before.amount);
    await locked(before, user.id, async (l, borrower, lender) => {
      stillWaiting(l);
      if (toMinor(lender.balance) < toMinor(l.amount)) throw new LoanError(`You need ${money(l.amount)} in your wallet to lend this.`);
      const limits = await deps.checkOutflowLimits(lender, l.amount);
      if (limits.ok === false) throw new LoanError(limits.error, 403);
      if (deps.checkBalanceCap(borrower, l.amount).ok === false) throw new LoanError('This person’s wallet has no room for the loan.', 409);
      Object.assign(l, { status: 'running', lenderId: lender.id, lenderName: lender.name, startsOn: loanDueOn(today(), l.every, 2) });
      await move(lender, l, 'loan_given', l.amount, l.borrowerName, `Loan for ${l.business}`);
      await move(borrower, l, 'loan_received', l.amount, lender.name, `Loan for ${l.business}`);
      await save(l);
    });
    await reply(res, before.id, user);
  }));

  router.post('/:id/decline', run(async (req, res, user) => {
    const before = await asLender(req, user);
    const reason = sanitizeText(req.body?.reason, 200);
    if (reason.length < 4) throw new LoanError('Write why. The person sees it.');
    await db.runInTransaction(async () => {
      const l = (await db.getLoan(before.id, { forUpdate: true }))!;
      stillWaiting(l);
      await save(Object.assign(l, { status: 'declined', lenderId: user.id, lenderName: user.name, reason }));
    });
    await reply(res, before.id, user);
  }));

  // ---------------- paying back ----------------

  /** Pay a part, or more, before its day. */
  router.post('/:id/pay', deps.walletSensitiveLimiter, deps.idemp('loan:pay'), run(async (req, res, user) => {
    const before = await db.getLoan(loanId(req));
    if (!before || before.borrowerId !== user.id || !before.lenderId) throw notFound();
    const amount = Math.round(Number(req.body?.amount) * 100) / 100;
    const check = (l: StoredLoan, payer: StoredUser) => {
      if (l.status !== 'running') throw new LoanError('This loan is already paid back.', 409);
      const { left } = loanStanding(l, today());
      if (!Number.isFinite(amount) || amount < Math.min(1, left)) throw new LoanError('Enter how much to pay.');
      if (amount > left) throw new LoanError(`You have ${money(left)} left to pay.`);
      if (toMinor(payer.balance) < toMinor(amount)) throw new LoanError(`Not enough money in your wallet. You have ${money(payer.balance)}.`);
    };
    check(before, user);
    await approved(req, user, `loan:${before.id.toLowerCase()}:pay`, amount);
    await locked(before, before.lenderId, async (l, borrower, lender) => {
      check(l, borrower);
      await repay(l, borrower, lender, amount);
    });
    await reply(res, before.id, user);
  }));

  /** The timed job: takes the parts that are due. */
  async function settleDue(): Promise<number> {
    let moved = 0;
    for (const l of await db.listLoans({ status: 'running', oldestFirst: true })) {
      if (loanStanding(l, today()).dueNow <= 0) continue;
      try {
        if (await settle(l)) moved += 1;
      } catch (err) {
        console.error(`[loans] ${l.id} could not be settled:`, err);
      }
    }
    return moved;
  }

  return { router, settleDue };
}

/** The owner's console: who may lend, and every loan. */
export function loanAdmin(db: AnbarrDatabase, today = () => new Date().toISOString().slice(0, 10)) {
  return {
    isLender: (userId: string) => db.isLender(userId),
    /** Returns why not, or null when it was done. */
    async setLender(userId: string, on: boolean): Promise<string | null> {
      const user = await db.getUserById(userId);
      if (!user) return 'This account was not found.';
      if (on && user.kycTier !== 'verified') return 'Approve this account’s ID first. A lender must be verified.';
      await db.setLender(userId, on, now());
      return null;
    },
    async list() {
      const loans = await db.listLoans({});
      return {
        lenders: await db.countLenders(),
        loans: loans.map((l) => ({ ...view(l, today()), borrowerId: l.borrowerId, borrowerName: l.borrowerName, borrowerHandle: l.borrowerHandle })),
      };
    },
  };
}
