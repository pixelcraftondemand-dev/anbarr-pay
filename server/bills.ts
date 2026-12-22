import { Router } from 'express';
import type { AnbarrDatabase, StoredBill, StoredTransaction, StoredUser } from './db.ts';
import { amountFrom, cleanText, createWallets, money, Refusal, requireConfirmed, run, type FeatureDeps } from './features.ts';
import { sierraLeonePhone } from './mobileMoney.ts';
import { localNumber } from './monime.ts';
import { networkFromStart, NETWORK_NAMES, type MobileNetwork } from '../src/lib/networks.ts';

/**
 * Airtime and electricity, bought by a person at Anbarr Pay. The money leaves the wallet and
 * waits; somebody at the desk buys the airtime, or the units and types in the code for the meter.
 * If it cannot be bought, all of it goes back to the wallet.
 *
 * The owner opens and closes each desk in the admin console. A closed desk takes nobody's money.
 */

export type BillKind = StoredBill['kind'];

const DESKS: Record<BillKind, { name: string; min: number; max: number }> = {
  airtime: { name: 'Airtime', min: 5, max: 1_000 },
  electricity: { name: 'Electricity', min: 20, max: 5_000 },
};
const HOURS = 'desk.hours';
const switchOf = (kind: BillKind) => `desk.${kind}`;
const isKind = (raw: unknown): raw is BillKind => raw === 'airtime' || raw === 'electricity';

async function deskOptions(db: AnbarrDatabase) {
  const settings = await db.getSettings();
  const desk = (kind: BillKind) => ({ open: settings[switchOf(kind)] === 'open', min: DESKS[kind].min, max: DESKS[kind].max });
  return { airtime: desk('airtime'), electricity: desk('electricity'), hours: settings[HOURS] ?? '' };
}

/** What the customer sees about something they bought. */
const ownBill = (b: StoredBill) => ({
  id: b.id,
  kind: b.kind,
  account: b.account,
  network: b.network ?? null,
  amount: b.amount,
  status: b.status,
  token: b.token ?? null,
  failureReason: b.failureReason ?? null,
  /** Nobody has started buying it, so the customer can still take the money back. */
  canCancel: b.status === 'waiting' && !b.handledBy,
  createdAt: b.createdAt,
  updatedAt: b.updatedAt,
});

/** Meter codes have 20 digits; people read and type them in fours. */
function meterCode(raw: unknown): string {
  const digits = cleanText(raw, 40).replace(/\D/g, '');
  if (digits.length !== 20) throw new Refusal('The code for the meter has 20 digits. Check it and type it again.');
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ');
}

export function createBills(deps: FeatureDeps) {
  const { db } = deps;
  const wallets = createWallets(deps);
  const router = Router();
  const now = () => new Date().toISOString();

  /** Changes one order while it is locked, so it is never bought, cancelled or paid back twice. */
  const change = (id: string, allowed: (bill: StoredBill | null) => void, act: (bill: StoredBill) => void | Promise<void>) =>
    db.runInTransaction(async () => {
      const bill = await db.getBill(id, { forUpdate: true });
      allowed(bill);
      await act(bill!);
      bill!.updatedAt = now();
      await db.updateBill(bill!);
      return bill!;
    });

  async function giveBack(bill: StoredBill, reason: string): Promise<void> {
    const user = (await db.getUserById(bill.userId, { forUpdate: true }))!;
    bill.status = 'failed';
    bill.failureReason = reason;
    await db.updateTransactionStatus(bill.transactionId, 'failed');
    await wallets.give(user, bill.amount, { ...inTheLedger(bill), note: reason });
  }

  const inTheLedger = (bill: Pick<StoredBill, 'kind' | 'account'>): Pick<StoredTransaction, 'type' | 'counterpartyName' | 'counterpartyHandle'> =>
    bill.kind === 'airtime'
      ? { type: 'airtime', counterpartyName: localNumber(bill.account), counterpartyHandle: bill.account }
      : { type: 'bill_payment', counterpartyName: 'Electricity', counterpartyHandle: bill.account };

  const waiting = (bill: StoredBill | null) => {
    if (!bill) throw new Refusal('We could not find that order.', 404);
    if (bill.status !== 'waiting') throw new Refusal('This order is already finished.', 409);
  };

  router.use(deps.requireAuth);

  router.get('/options', run(async (_req, res) => {
    res.json(await deskOptions(db));
  }));

  router.get('/', run(async (_req, res) => {
    const user = res.locals.user as StoredUser;
    res.json({ bills: (await db.listBills({ userId: user.id, limit: 20 })).map(ownBill) });
  }));

  router.get('/:id', run(async (req, res) => {
    const bill = await db.getBill(cleanText(req.params.id, 40));
    if (bill?.userId !== (res.locals.user as StoredUser).id) throw new Refusal('We could not find that order.', 404);
    res.json({ bill: ownBill(bill) });
  }));

  router.post('/', deps.walletSensitiveLimiter, deps.idemp('bill:create', true), run(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const kind = req.body?.kind;
    if (!isKind(kind)) throw new Refusal('Choose airtime or electricity.');
    const { name, min, max } = DESKS[kind];
    if (!(await deskOptions(db))[kind].open) {
      throw new Refusal(`${name} is coming soon. Nothing was taken from your wallet.`, 403);
    }
    const amount = amountFrom(req.body?.amount);
    if (amount === null || amount < min || amount > max) throw new Refusal(`Enter an amount from ${money(min)} to ${money(max)}.`);

    let account: string;
    let network: MobileNetwork | undefined;
    if (kind === 'airtime') {
      account = sierraLeonePhone(req.body?.account);
      const chosen = cleanText(req.body?.network, 20);
      network = networkFromStart(account) ?? (chosen in NETWORK_NAMES ? (chosen as MobileNetwork) : undefined);
      if (!network) throw new Refusal('Choose the network of that number.');
    } else {
      account = cleanText(req.body?.account, 40).replace(/\D/g, '');
      if (account.length < 6 || account.length > 20) throw new Refusal('Check the meter number. It is on the front of the meter.');
    }
    await requireConfirmed(deps, req, user, `${kind}:${account}`, amount);

    const result = await db.runInTransaction(async () => {
      const payer = (await db.getUserById(user.id, { forUpdate: true }))!;
      const at = now();
      const transaction = await wallets.take(payer, amount, {
        ...inTheLedger({ kind, account }),
        status: 'pending',
        note: kind === 'airtime' ? `Airtime for ${localNumber(account)}` : `Electricity for meter ${account}`,
      });
      const bill: StoredBill = {
        id: deps.newId('BIL'), userId: payer.id, kind, account, network, amount, status: 'waiting',
        transactionId: transaction.id, createdAt: at, updatedAt: at,
      };
      await db.insertBill(bill);
      return { transaction, bill };
    });
    deps.tellOwner(`${name} to buy: ${money(amount)}`, `For ${account}. Open Airtime and electricity in the admin console.`);
    res.status(201).json({ transaction: result.transaction, bill: ownBill(result.bill), snapshot: await deps.buildSnapshot(user) });
  }));

  router.post('/:id/cancel', run(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const bill = await change(
      cleanText(req.params.id, 40),
      (b) => {
        waiting(b?.userId === user.id ? b : null);
        if (b!.handledBy) throw new Refusal('We are already buying this for you, so it can no longer be cancelled.', 409);
      },
      (b) => giveBack(b, 'You cancelled this.'),
    );
    res.json({ bill: ownBill(bill), snapshot: await deps.buildSnapshot(user) });
  }));

  return {
    router,
    /** For the desk in the admin console. */
    admin: {
      options: () => deskOptions(db),
      orders: (view: 'waiting' | 'finished') =>
        view === 'waiting'
          ? db.listBills({ status: 'waiting', limit: 100 })
          : db.listBills({ limit: 60 }).then((all) => all.filter((b) => b.status !== 'waiting')),
      openDesk: (kind: BillKind, open: boolean) => db.setSetting(switchOf(kind), open ? 'open' : 'closed'),
      setHours: (hours: string) => db.setSetting(HOURS, hours),
      /** "I am buying this": the customer can no longer cancel, and nobody else buys it too. */
      take: (id: string, by: string) =>
        change(
          id,
          (b) => {
            waiting(b);
            if (b!.handledBy && b!.handledBy !== by) throw new Refusal(`${b!.handledBy} is already buying this.`, 409);
          },
          (b) => {
            b.handledBy = by;
          },
        ),
      done: (id: string, by: string, rawCode: unknown) =>
        change(id, waiting, async (b) => {
          if (b.kind === 'electricity') {
            b.token = meterCode(rawCode);
            await db.setReceiptToken(b.transactionId, b.token);
          }
          b.status = 'done';
          b.handledBy = by;
          await db.updateTransactionStatus(b.transactionId, 'completed');
        }),
      giveBack: (id: string, by: string, reason: string) =>
        change(id, waiting, async (b) => {
          b.handledBy = by;
          await giveBack(b, reason);
        }),
    },
  };
}

export type BillsAdmin = ReturnType<typeof createBills>['admin'];
