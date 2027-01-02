import { Router, type Request } from 'express';
import type { StoredOrder, StoredUser } from './db.ts';
import { amountFrom, cleanText, createWallets, Refusal, requireConfirmed, run, type FeatureDeps } from './features.ts';
import { findPayee } from './payees.ts';

/**
 * Pay safely: the buyer's money is put aside, and the seller is paid when the buyer says they got
 * what they paid for.
 *
 *   asked       the money is held, and the buyer can still take it back
 *   agreed      the seller said yes: from here only the seller can give it back
 *   delivered   the seller says it is there, and the buyer checks
 *   paid        the buyer confirmed with their PIN
 *
 * Nothing is paid or given back by a timer. If the two disagree, either one reports a problem and
 * a person at Anbarr Pay decides in the admin console. Until then the buyer can still pay, and the
 * seller can still give the money back.
 */

type Side = 'buyer' | 'seller' | 'either';

const now = () => new Date().toISOString();

export function createSafePay(deps: FeatureDeps) {
  const { db } = deps;
  const wallets = createWallets(deps);
  const router = Router();

  const orderId = (req: Request) => cleanText(req.params.id, 48).toUpperCase();

  function mustBe(order: StoredOrder | null, userId: string, side: Side): asserts order is StoredOrder {
    if (!order || (order.buyerId !== userId && order.sellerId !== userId)) {
      throw new Refusal('We could not find that payment.', 404);
    }
    if (side === 'buyer' && order.buyerId !== userId) throw new Refusal('Only the person paying can do that.', 403);
    if (side === 'seller' && order.sellerId !== userId) throw new Refusal('Only the person being paid can do that.', 403);
    if (order.status === 'completed') throw new Refusal('This has already been paid.', 409);
    if (order.status === 'refunded') throw new Refusal('This money was already given back.', 409);
  }

  async function paySeller(order: StoredOrder): Promise<void> {
    const seller = await db.getUserById(order.sellerId, { forUpdate: true });
    if (!seller) throw new Refusal('The account being paid is closed. Report a problem and we will sort it out.', 409);
    await wallets.give(seller, order.totalAmount, {
      type: 'escrow_release',
      counterpartyName: order.buyerName,
      counterpartyHandle: order.buyerHandle,
      note: order.title,
      orderId: order.id,
    });
    await db.updateEscrowHoldTxStatus(order.id, order.buyerId, 'completed');
    order.status = 'completed';
  }

  async function giveBack(order: StoredOrder): Promise<void> {
    const buyer = await db.getUserById(order.buyerId, { forUpdate: true });
    if (!buyer) throw new Refusal('The account that paid is closed.', 409);
    await wallets.give(buyer, order.totalAmount, {
      type: 'escrow_refund',
      counterpartyName: order.sellerName,
      counterpartyHandle: order.sellerHandle,
      note: order.title,
      orderId: order.id,
    });
    await db.updateEscrowHoldTxStatus(order.id, order.buyerId, 'refunded');
    order.status = 'refunded';
  }

  /** Changes one order while it is locked, so two taps can never pay or give back twice. */
  const change = (id: string, allowed: (order: StoredOrder | null) => void, act: (order: StoredOrder) => void | Promise<void>) =>
    db.runInTransaction(async () => {
      const order = await db.getOrderById(id, { forUpdate: true });
      allowed(order);
      await act(order!);
      order!.updatedAt = now();
      await db.updateOrder(order!);
      return order!;
    });

  router.use(deps.requireAuth);

  router.post('/', deps.walletSensitiveLimiter, deps.idemp('order:create', true), run(async (req, res) => {
    const buyer = res.locals.user as StoredUser;
    const to = cleanText(req.body?.to, 100);
    const title = cleanText(req.body?.what, 90);
    const amount = amountFrom(req.body?.amount);
    if (!to) throw new Refusal('Who are you paying?');
    if (title.length < 3) throw new Refusal('Write what you are paying for, so you both remember.');
    if (amount === null) throw new Refusal('Enter how much you want to pay.');
    await requireConfirmed(deps, req, buyer, `safe:${to}`, amount);

    const seller = await findPayee(db, to);
    if (!seller) throw new Refusal('No Anbarr Pay account has that ID or account number. Check it and try again.', 404);
    if (seller.id === buyer.id) throw new Refusal('That is your own Anbarr ID.');

    const result = await db.runInTransaction(async () => {
      const payer = (await db.getUserById(buyer.id, { forUpdate: true }))!;
      const at = now();
      const order: StoredOrder = {
        id: deps.newId('ORD'),
        title,
        buyerId: payer.id,
        buyerName: payer.name,
        buyerHandle: '@' + payer.handle,
        sellerId: seller.id,
        sellerName: seller.name,
        sellerHandle: '@' + seller.handle,
        quantity: 1,
        totalAmount: amount,
        note: title,
        status: 'in_escrow',
        createdAt: at,
        updatedAt: at,
      };
      const transaction = await wallets.take(payer, amount, {
        type: 'escrow_hold',
        status: 'in_escrow',
        counterpartyName: seller.name,
        counterpartyHandle: order.sellerHandle,
        note: title,
        orderId: order.id,
      });
      await db.insertOrder(order);
      return { order, transaction };
    });
    res.status(201).json({ ...result, snapshot: await deps.buildSnapshot(buyer) });
  }));

  const step = (name: string, side: Side, act: (order: StoredOrder, req: Request, user: StoredUser) => void | Promise<void>) =>
    router.post(`/:id/${name}`, run(async (req, res) => {
      const user = res.locals.user as StoredUser;
      const order = await change(orderId(req), (o) => mustBe(o, user.id, side), (o) => act(o, req, user));
      res.json({ order, snapshot: await deps.buildSnapshot(user) });
    }));

  step('accept', 'seller', (order) => {
    order.acceptedAt ??= now();
  });

  step('delivered', 'seller', (order) => {
    order.acceptedAt ??= now();
    order.deliveredAt ??= now();
  });

  step('cancel', 'buyer', async (order) => {
    if (order.acceptedAt) {
      throw new Refusal(`${order.sellerName} has already agreed. Ask them to give the money back, or report a problem.`, 409);
    }
    await giveBack(order);
  });

  step('refund', 'seller', giveBack);

  step('problem', 'either', (order, req, user) => {
    if (order.problemAt) throw new Refusal('We already know about this and are looking into it.', 409);
    const problem = cleanText(req.body?.problem, 400, true);
    if (problem.length < 5) throw new Refusal('Tell us in a few words what went wrong.');
    order.problem = problem;
    order.problemBy = user.id;
    order.problemAt = now();
    deps.tellOwner('A safe payment needs a decision', `${order.id}: ${order.title}. Open Safe payments in the admin console.`);
  });

  router.post('/:id/release', deps.walletSensitiveLimiter, deps.idemp('order:release', true), run(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const seen = await db.getOrderById(orderId(req));
    mustBe(seen, user.id, 'buyer');
    await requireConfirmed(deps, req, user, `release:${seen.id}`, seen.totalAmount);
    const order = await change(seen.id, (o) => mustBe(o, user.id, 'buyer'), paySeller);
    res.json({ order, snapshot: await deps.buildSnapshot(user) });
  }));

  return {
    router,
    /** For the admin console: the two sides disagree, and a person decides who gets the money. */
    admin: {
      problems: () => db.listProblemOrders(),
      settle: (id: string, to: 'buyer' | 'seller') =>
        change(
          id,
          (order) => {
            if (!order || order.status !== 'in_escrow' || !order.problemAt) {
              throw new Refusal('This payment is not waiting for a decision.', 409);
            }
          },
          to === 'seller' ? paySeller : giveBack,
        ),
    },
  };
}

export type SafePayAdmin = ReturnType<typeof createSafePay>['admin'];
