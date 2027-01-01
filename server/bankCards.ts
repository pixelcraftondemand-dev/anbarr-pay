import { Router, type NextFunction, type Request, type Response } from 'express';
import { fromMinor, toMinor, type AnbarrDatabase, type StoredBankCard, type StoredRailMovement, type StoredUser } from './db.ts';
import { CARD_NETWORK, type MobileMoney } from './mobileMoney.ts';
import { RailRefusedError, RailUnavailableError, type MobileMoneyRail } from './monime.ts';
import { createRateLimiter, sanitizeText } from './security.ts';
import { CARD_LIMITS, CARD_MIN } from '../src/lib/bankCards.ts';

/**
 * The Visa or Mastercard someone already has, used to add money to their wallet.
 *
 * The person types the card on the rail's own page (a Monime checkout session), so its number never
 * reaches us. Money is credited only after the rail itself says the session was paid: we ask it
 * when the person comes back, when its webhook arrives, and in the timed job. The first payment
 * that goes through is what adds the card here, as its brand and last four digits.
 */

export interface BankCardDeps {
  db: AnbarrDatabase;
  rail: MobileMoneyRail | null;
  mobileMoney: MobileMoney;
  mayUse: (user: StoredUser) => boolean;
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  walletSensitiveLimiter: (req: Request, res: Response, next: NextFunction) => void;
  checkBalanceCap: (user: StoredUser, amount: number) => { ok: true } | { ok: false; error: string };
  buildSnapshot: (user: StoredUser) => Promise<unknown>;
  recordSecurityEvent: (userId: string, eventType: 'mobile_money_deposit', method: 'system', outcome: 'success' | 'blocked', detail: string) => Promise<void>;
  /** The address people use, for the way back from the card page. */
  origin: (req: Request) => string;
  newId: (prefix: string) => string;
}

class CardError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

const DAY = 86_400_000;
const money = (n: number) => `SLE ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const publicCard = (c: StoredBankCard) => ({ id: c.id, scheme: c.scheme, last4: c.last4, lastUsedAt: c.lastUsedAt });
const publicPayment = (m: StoredRailMovement) => ({
  id: m.id,
  status: m.status === 'pending' ? 'processing' : m.status,
  amount: m.amount,
  url: m.status === 'processing' ? m.payerInstruction ?? null : null,
  failureReason: m.status === 'failed' ? m.failureReason ?? null : null,
});

const backPage = (title: string, text: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head><body><main><h1>${title}</h1><p>${text}</p></main></body></html>`;

export function createBankCards(deps: BankCardDeps) {
  const { db, rail } = deps;
  const router = Router();

  // The card page sends people here, in its own tab. It proves nothing, so it only says where to look.
  router.all('/return', (_req, res) => {
    res.type('html').send(backPage('Go back to Anbarr Pay', 'You can close this page. When your payment has gone through, the money shows in your wallet by itself.'));
  });
  router.all('/cancelled', (_req, res) => {
    res.type('html').send(backPage('Payment stopped', 'No money was added. Close this page and go back to Anbarr Pay to try again.'));
  });

  router.use(deps.requireAuth);
  const run = (fn: (req: Request, res: Response, user: StoredUser) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, res.locals.user as StoredUser).catch((err) => {
      if (err instanceof CardError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      next(err);
    });
  };
  const startLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 12, bucket: 'cards:start', message: 'Too many card payments in a short time. Try again in an hour.' });

  const usable = (user: StoredUser) => Boolean(rail?.startCardPayment && rail.cardPaymentState) && deps.mayUse(user);
  const limitsFor = (user: StoredUser) => CARD_LIMITS[user.kycTier === 'verified' ? 'verified' : 'standard'];

  /** Added in the last day, with payments still open so several at once cannot pass the limit. */
  async function usedToday(user: StoredUser): Promise<number> {
    const list = await db.listCardPayments(user.id, new Date(Date.now() - DAY).toISOString());
    const recent = Date.now() - 30 * 60_000;
    return fromMinor(list
      .filter((m) => m.status === 'completed' || (m.status === 'processing' && Date.parse(m.createdAt) > recent))
      .reduce((sum, m) => sum + toMinor(m.amount), 0));
  }

  /** Asks the rail about one payment and applies the answer. Safe to call any number of times. */
  async function check(m: StoredRailMovement): Promise<boolean> {
    if (m.status !== 'processing' || m.network !== CARD_NETWORK || !m.providerRef || !rail?.cardPaymentState) return false;
    const state = await rail.cardPaymentState(m.providerRef);
    if (state.status === 'processing') return false;
    const result = await deps.mobileMoney.resolveCollection(m.providerRef, state.status, state.amountMinor ?? toMinor(m.amount), state.currency ?? 'SLE', state.card);
    if (result === 'succeeded' && state.card && m.userId) {
      const at = new Date().toISOString();
      await db.saveBankCard({ id: deps.newId('BCD'), userId: m.userId, scheme: state.card.scheme, last4: state.card.last4, createdAt: at, lastUsedAt: at });
    }
    return result === 'succeeded' || result === 'failed';
  }

  router.get('/', run(async (_req, res, user) => {
    const limits = limitsFor(user);
    res.json({
      available: usable(user),
      cards: (await db.listBankCards(user.id)).map(publicCard),
      min: CARD_MIN,
      perTime: limits.perTime,
      leftToday: Math.max(0, fromMinor(toMinor(limits.perDay) - toMinor(await usedToday(user)))),
    });
  }));

  router.post('/pay', deps.walletSensitiveLimiter, startLimiter, run(async (req, res, user) => {
    if (!usable(user)) throw new CardError('Card payments are not connected yet. Use mobile money for now.', 503);
    const key = `card:${String(req.get('idempotency-key') ?? '').trim()}`;
    if (key.length < 13 || key.length > 128) throw new CardError('Please try again.');
    const replay = await db.getRailMovementByKey('deposit', user.id, key);
    if (replay) return void res.json({ payment: publicPayment(replay) });

    const amount = Math.round(Number(req.body?.amount) * 100) / 100;
    const limits = limitsFor(user);
    if (!Number.isFinite(amount) || amount < CARD_MIN) throw new CardError(`Add at least ${money(CARD_MIN)}.`);
    if (amount > limits.perTime) throw new CardError(`You can add up to ${money(limits.perTime)} from a card at a time.`);
    const left = limits.perDay - (await usedToday(user));
    if (amount > left) throw new CardError(left < CARD_MIN ? 'You have reached the card limit for today. Try again tomorrow.' : `You can add ${money(left)} more from a card today.`);
    const cap = deps.checkBalanceCap(user, amount);
    if (cap.ok === false) throw new CardError(cap.error);

    const at = new Date().toISOString();
    const m: StoredRailMovement = { id: deps.newId('DEP'), kind: 'deposit', userId: user.id, network: CARD_NETWORK, phone: '', amount, fee: 0, status: 'pending', attempt: 1, idempotencyKey: key, createdAt: at, updatedAt: at };
    if (!(await db.insertRailMovement(m))) {
      return void res.json({ payment: publicPayment((await db.getRailMovementByKey('deposit', user.id, key))!) });
    }
    try {
      const origin = deps.origin(req);
      const page = await rail!.startCardPayment!({
        reference: m.id, amountMinor: toMinor(amount), currency: 'SLE', idempotencyKey: `card-${m.id}`, label: 'Add money to Anbarr Pay',
        returnUrl: `${origin}/api/bank-cards/return`, cancelUrl: `${origin}/api/bank-cards/cancelled`,
      });
      Object.assign(m, { status: 'processing', providerRef: page.providerRef, payerInstruction: page.url, updatedAt: new Date().toISOString() });
      await db.updateRailMovement(m);
    } catch (err) {
      if (!(err instanceof RailUnavailableError)) throw err;
      Object.assign(m, { status: 'failed', failureReason: 'The card page could not open.', updatedAt: new Date().toISOString() });
      await db.updateRailMovement(m);
      // The rail's real reason stays with the account for the owner's console.
      await deps.recordSecurityEvent(user.id, 'mobile_money_deposit', 'system', 'blocked', `Card page refused ${m.id}: ${err.message}`.slice(0, 500)).catch(() => {});
      throw new CardError(err instanceof RailRefusedError ? 'Our payment company has not switched cards on for us yet. Use mobile money for now.' : 'The card page could not open. Try again in a moment.', 503);
    }
    res.status(201).json({ payment: publicPayment(m) });
  }));

  router.get('/payments/:id', run(async (req, res, user) => {
    const id = sanitizeText(req.params.id, 48).toUpperCase();
    const find = async () => {
      const m = await db.getRailMovement(id);
      if (!m || m.userId !== user.id || m.network !== CARD_NETWORK) throw new CardError('This payment was not found.', 404);
      return m;
    };
    const m = await find();
    await check(m).catch((err) => {
      if (!(err instanceof RailUnavailableError)) throw err;
    });
    const now = await find();
    res.json({
      payment: publicPayment(now),
      ...(now.status === 'completed' ? { cards: (await db.listBankCards(user.id)).map(publicCard), snapshot: await deps.buildSnapshot((await db.getUserById(user.id)) ?? user) } : {}),
    });
  }));

  router.delete('/:id', run(async (req, res, user) => {
    await db.deleteBankCard(user.id, sanitizeText(req.params.id, 48).toUpperCase());
    res.json({ cards: (await db.listBankCards(user.id)).map(publicCard) });
  }));

  /** The rail's webhook: it only says "look", so a forged or old one can change nothing. */
  async function onWebhook(providerRef: string): Promise<string> {
    const m = await db.getRailMovementByProviderRef(providerRef);
    if (!m || m.network !== CARD_NETWORK) return 'unknown_reference';
    return (await check(m)) ? 'settled' : 'no_change';
  }

  /** The timed job: people who paid and never came back to the app. */
  async function settleWaiting(): Promise<number> {
    if (!rail?.cardPaymentState) return 0;
    let settled = 0;
    const waiting = await db.listWaitingCardPayments(new Date(Date.now() - 3 * DAY).toISOString());
    // A few at a time, so pages people left open do not hold up the other jobs.
    for (let i = 0; i < waiting.length; i += 6) {
      await Promise.all(waiting.slice(i, i + 6).map(async (m) => {
        try {
          if (await check(m)) settled += 1;
        } catch (err) {
          console.warn(`[cards] could not check ${m.id}:`, err instanceof Error ? err.message : err);
        }
      }));
    }
    return settled;
  }

  return { router, onWebhook, settleWaiting, check, usable };
}
