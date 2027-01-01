import { Router, type NextFunction, type Request, type Response } from 'express';
import { fromMinor, toMinor, type AnbarrDatabase, type StoredBankCard, type StoredRailMovement, type StoredUser } from './db.ts';
import { CARD_NETWORK, type MobileMoney } from './mobileMoney.ts';
import { RailRefusedError, RailUnavailableError, type MobileMoneyRail } from './monime.ts';
import { createRateLimiter, sanitizeText } from './security.ts';
import { VaultRefusedError, VaultUnavailableError, type CardVault } from './dlocal.ts';
import { CARD_LIMITS, CARD_MIN } from '../src/lib/bankCards.ts';

/**
 * The Visa or Mastercard someone already has, used to add money to their wallet.
 *
 * The person types the card on the rail's own page (a Monime checkout session), so its number never
 * reaches us. Money is credited only after the rail itself says the session was paid: we ask it
 * when the person comes back, when its webhook arrives, and in the timed job. The first payment
 * that goes through is what adds the card here, as its brand and last four digits.
 *
 * Saved cards (when a card company that keeps cards is connected, see server/dlocal.ts): the person
 * types the card once into the card company's own field, which hands us a one-time token. The card
 * company keeps the card and gives us its card ID. After that a top-up from the card needs only the
 * amount and the person's PIN or fingerprint. We still never see the number or the security code.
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
  /** The card company that keeps saved cards. Null: saved cards are off. */
  vault?: CardVault | null;
  /** Who may save cards while they are being tried out. */
  mayUseVault?: (user: StoredUser) => boolean;
  consumeAndVerifySca?: (userId: string, rawToken: string, action: string, target: string, amountMinor: number) => Promise<{ ok: true } | { ok: false; error: string }>;
}

/** The PIN or fingerprint check a top-up from a saved card needs, tied to the card and the amount. */
export const savedCardTarget = (cardId: string) => `card:${cardId.toLowerCase()}:topup`;
const VAULT_PREFIX = 'dlocal:';
const MAX_SAVED = 5;

class CardError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

const DAY = 86_400_000;
const money = (n: number) => `SLE ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const publicCard = (c: StoredBankCard) => ({
  id: c.id,
  scheme: c.scheme,
  last4: c.last4,
  lastUsedAt: c.lastUsedAt,
  saved: Boolean(c.vaultCardId),
  ...(c.vaultCardId && c.expMonth && c.expYear ? { expires: `${String(c.expMonth).padStart(2, '0')}/${String(c.expYear % 100).padStart(2, '0')}` } : {}),
});
/** A card's last valid day is the end of its expiry month. */
const expired = (c: { expMonth?: number; expYear?: number }, now = new Date()) =>
  Boolean(c.expMonth && c.expYear) && (c.expYear! < now.getUTCFullYear() || (c.expYear === now.getUTCFullYear() && c.expMonth! < now.getUTCMonth() + 1));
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
  const vault = deps.vault ?? null;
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
  const canSave = (user: StoredUser) => Boolean(vault && deps.consumeAndVerifySca) && (deps.mayUseVault ?? deps.mayUse)(user);
  const saveLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 6, bucket: 'cards:save', message: 'Too many cards saved in a short time. Try again in an hour.' });
  const payer = (req: Request, user: StoredUser) => ({ name: user.name, email: user.email, userReference: user.id, ip: req.ip });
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
    if (m.status !== 'processing' || m.network !== CARD_NETWORK || !m.providerRef) return false;
    if (m.providerRef.startsWith(VAULT_PREFIX)) return checkSaved(m);
    if (!rail?.cardPaymentState) return false;
    const state = await rail.cardPaymentState(m.providerRef);
    if (state.status === 'processing') return false;
    const result = await deps.mobileMoney.resolveCollection(m.providerRef, state.status, state.amountMinor ?? toMinor(m.amount), state.currency ?? 'SLE', state.card);
    if (result === 'succeeded' && state.card && m.userId) {
      const at = new Date().toISOString();
      await db.saveBankCard({ id: deps.newId('BCD'), userId: m.userId, scheme: state.card.scheme, last4: state.card.last4, createdAt: at, lastUsedAt: at });
    }
    return result === 'succeeded' || result === 'failed';
  }

  /** The same for a top-up from a saved card: dLocal says how it went. */
  async function checkSaved(m: StoredRailMovement): Promise<boolean> {
    if (!vault) return false;
    const state = await vault.paymentState(m.providerRef!.slice(VAULT_PREFIX.length));
    return settleSaved(m, state);
  }

  async function settleSaved(m: StoredRailMovement, state: { status: string; amountMinor?: number; currency?: string; card?: { scheme: 'visa' | 'mastercard'; last4: string } }): Promise<boolean> {
    if (state.status === 'processing') return false;
    const result = await deps.mobileMoney.resolveCollection(m.providerRef!, state.status, state.amountMinor ?? toMinor(m.amount), state.currency ?? 'SLE', state.card);
    if (result === 'succeeded' && state.card && m.userId) {
      const at = new Date().toISOString();
      await db.saveBankCard({ id: deps.newId('BCD'), userId: m.userId, scheme: state.card.scheme, last4: state.card.last4, createdAt: at, lastUsedAt: at });
    }
    return result === 'succeeded' || result === 'failed';
  }

  router.get('/', run(async (_req, res, user) => {
    const limits = limitsFor(user);
    const saving = canSave(user);
    res.json({
      available: usable(user) || saving,
      // A card typed on the payment company's page each time (Monime).
      payOnPage: usable(user),
      canSave: saving,
      cardField: saving ? vault!.cardField() : null,
      cards: (await db.listBankCards(user.id)).filter((c) => usable(user) || c.vaultCardId).map(publicCard),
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

  /** Saves a card: the token comes from the card company's own field, so the number never reaches us. */
  router.post('/save', deps.walletSensitiveLimiter, saveLimiter, run(async (req, res, user) => {
    if (!canSave(user)) throw new CardError('Saving a card is not switched on yet.', 503);
    const token = String(req.body?.token ?? '').trim();
    if (!/^[A-Za-z0-9_-]{8,200}$/.test(token)) throw new CardError('Type your card again and save it.');
    const holderName = sanitizeText(req.body?.holderName, 60).trim();
    if (holderName.length < 2) throw new CardError('Type the name on the card.');
    const mine = await db.listBankCards(user.id);
    if (mine.filter((c) => c.vaultCardId).length >= MAX_SAVED) throw new CardError(`You can save up to ${MAX_SAVED} cards. Remove one first.`);

    let saved;
    try {
      saved = await vault!.saveCard({ token, holderName, payer: payer(req, user) });
    } catch (err) {
      if (err instanceof VaultRefusedError) throw new CardError(err.customerMessage);
      if (err instanceof VaultUnavailableError) throw new CardError('We could not reach our card company. Try again in a moment.', 503);
      throw err;
    }
    const drop = (why: string) => {
      // Not a card we take: do not leave it with the card company either.
      vault!.deleteCard(saved.cardId).catch((e) => console.warn('[cards] could not remove a refused card:', e instanceof Error ? e.message : e));
      return new CardError(why);
    };
    if (!saved.scheme) throw drop('Only Visa and Mastercard can be saved for now.');
    if (expired(saved)) throw drop('This card has expired.');

    const before = mine.find((c) => c.scheme === saved.scheme && c.last4 === saved.last4);
    const at = new Date().toISOString();
    await db.saveBankCard({ id: before?.id ?? deps.newId('BCD'), userId: user.id, scheme: saved.scheme, last4: saved.last4, createdAt: at, lastUsedAt: at, vault: 'dlocal', vaultCardId: saved.cardId, expMonth: saved.expMonth, expYear: saved.expYear });
    if (before?.vaultCardId && before.vaultCardId !== saved.cardId) {
      vault!.deleteCard(before.vaultCardId).catch((e) => console.warn('[cards] could not remove the older copy of a card:', e instanceof Error ? e.message : e));
    }
    const cards = await db.listBankCards(user.id);
    res.status(201).json({ card: publicCard(cards.find((c) => c.vaultCardId === saved.cardId)!), cards: cards.map(publicCard) });
  }));

  /** Tops up from a saved card. Needs the PIN or fingerprint for this card and this amount. */
  router.post('/:id/pay', deps.walletSensitiveLimiter, startLimiter, run(async (req, res, user) => {
    if (!canSave(user)) throw new CardError('Saved cards are not switched on yet.', 503);
    const cardId = sanitizeText(req.params.id, 48).toUpperCase();
    const key = `saved:${String(req.get('idempotency-key') ?? '').trim()}`;
    if (key.length < 14 || key.length > 128) throw new CardError('Please try again.');
    const replay = await db.getRailMovementByKey('deposit', user.id, key);
    if (replay) return void res.json({ payment: publicPayment(replay) });

    const card = (await db.listBankCards(user.id)).find((c) => c.id === cardId);
    if (!card) throw new CardError('This card was not found.', 404);
    if (!card.vaultCardId) throw new CardError('This card is not saved yet. Save it in Cards first.');
    if (expired(card)) throw new CardError('This card has expired. Remove it and save your new card.');

    const amount = Math.round(Number(req.body?.amount) * 100) / 100;
    const limits = limitsFor(user);
    if (!Number.isFinite(amount) || amount < CARD_MIN) throw new CardError(`Add at least ${money(CARD_MIN)}.`);
    if (amount > limits.perTime) throw new CardError(`You can add up to ${money(limits.perTime)} from a card at a time.`);
    const left = limits.perDay - (await usedToday(user));
    if (amount > left) throw new CardError(left < CARD_MIN ? 'You have reached the card limit for today. Try again tomorrow.' : `You can add ${money(left)} more from a card today.`);
    const cap = deps.checkBalanceCap(user, amount);
    if (cap.ok === false) throw new CardError(cap.error);

    const sca = await deps.consumeAndVerifySca!(user.id, sanitizeText(req.body?.scaToken, 128), 'transfer', savedCardTarget(card.id), toMinor(amount));
    if (sca.ok === false) throw new CardError(sca.error, 403);

    const at = new Date().toISOString();
    const m: StoredRailMovement = { id: deps.newId('DEP'), kind: 'deposit', userId: user.id, network: CARD_NETWORK, phone: '', amount, fee: 0, status: 'pending', attempt: 1, idempotencyKey: key, createdAt: at, updatedAt: at };
    if (!(await db.insertRailMovement(m))) {
      return void res.json({ payment: publicPayment((await db.getRailMovementByKey('deposit', user.id, key))!) });
    }
    const origin = deps.origin(req);
    let state;
    try {
      state = await vault!.chargeCard({
        cardId: card.vaultCardId, amountMinor: toMinor(amount), currency: 'SLE', orderId: m.id, payer: payer(req, user),
        notificationUrl: `${origin}/api/webhooks/dlocal`, callbackUrl: `${origin}/api/bank-cards/return`,
      });
    } catch (err) {
      if (!(err instanceof VaultUnavailableError)) throw err;
      if (err instanceof VaultRefusedError) {
        Object.assign(m, { status: 'failed', failureReason: 'The card company did not take this payment.', updatedAt: new Date().toISOString() });
        await db.updateRailMovement(m);
        await deps.recordSecurityEvent(user.id, 'mobile_money_deposit', 'system', 'blocked', `Saved card refused ${m.id}: ${err.message}`.slice(0, 500)).catch(() => {});
        throw new CardError('The card company did not take this payment. Try again, or use mobile money.', 502);
      }
      // No answer: the charge may or may not exist. It stays open under our own ID, and dLocal's
      // notification (which carries that ID as order_id) is what settles it, one way or the other.
      Object.assign(m, { status: 'processing', failureReason: 'no_answer_from_card_company', updatedAt: new Date().toISOString() });
      await db.updateRailMovement(m);
      console.error(`[cards] saved-card charge ${m.id} got no answer: ${err.message}`);
      throw new CardError('We could not reach our card company. Check your wallet before you try again.', 503);
    }
    Object.assign(m, { status: 'processing', providerRef: `${VAULT_PREFIX}${state.paymentId}`, payerInstruction: state.authUrl, updatedAt: new Date().toISOString() });
    if (state.status === 'failed') Object.assign(m, { status: 'failed', failureReason: state.failureReason ?? 'The card payment did not go through. Nothing was added.' });
    await db.updateRailMovement(m);
    if (state.status === 'completed') await settleSaved(m, state);
    const now = (await db.getRailMovement(m.id))!;
    res.status(201).json({
      payment: publicPayment(now),
      ...(now.status === 'completed' ? { cards: (await db.listBankCards(user.id)).map(publicCard), snapshot: await deps.buildSnapshot((await db.getUserById(user.id)) ?? user) } : {}),
    });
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
      if (!(err instanceof RailUnavailableError) && !(err instanceof VaultUnavailableError)) throw err;
    });
    const now = await find();
    res.json({
      payment: publicPayment(now),
      ...(now.status === 'completed' ? { cards: (await db.listBankCards(user.id)).map(publicCard), snapshot: await deps.buildSnapshot((await db.getUserById(user.id)) ?? user) } : {}),
    });
  }));

  router.delete('/:id', run(async (req, res, user) => {
    const id = sanitizeText(req.params.id, 48).toUpperCase();
    const card = (await db.listBankCards(user.id)).find((c) => c.id === id);
    if (card?.vaultCardId && vault) {
      // Ask the card company to forget it too. If it cannot now, the card still leaves this account.
      await vault.deleteCard(card.vaultCardId).catch((err) => console.warn(`[cards] could not remove ${card.id} at the card company:`, err instanceof Error ? err.message : err));
    }
    await db.deleteBankCard(user.id, id);
    res.json({ cards: (await db.listBankCards(user.id)).map(publicCard) });
  }));

  /** The rail's webhook: it only says "look", so a forged or old one can change nothing. */
  async function onWebhook(providerRef: string): Promise<string> {
    const m = await db.getRailMovementByProviderRef(providerRef);
    if (!m || m.network !== CARD_NETWORK) return 'unknown_reference';
    return (await check(m)) ? 'settled' : 'no_change';
  }

  /** The card company's notification: like the webhook above, it only says "look". */
  async function onVaultNotice(paymentId: string, orderId?: string): Promise<string> {
    if (!paymentId || !vault) return 'unknown_reference';
    const m = await db.getRailMovementByProviderRef(`${VAULT_PREFIX}${paymentId}`);
    if (m && m.network === CARD_NETWORK) return (await check(m)) ? 'settled' : 'no_change';
    // A charge whose answer never reached us: adopt it, but only once dLocal itself confirms that
    // this payment carries our ID. The notification's own words are not enough.
    const ours = orderId ? await db.getRailMovement(sanitizeText(orderId, 48).toUpperCase()) : null;
    if (!ours || ours.network !== CARD_NETWORK || ours.providerRef || ours.status !== 'processing') return 'unknown_reference';
    const state = await vault.paymentState(paymentId);
    if (state.orderId !== ours.id) return 'unknown_reference';
    Object.assign(ours, { providerRef: `${VAULT_PREFIX}${paymentId}`, failureReason: undefined, updatedAt: new Date().toISOString() });
    await db.updateRailMovement(ours);
    return (await settleSaved(ours, state)) ? 'settled' : 'no_change';
  }

  /** The timed job: people who paid and never came back to the app. */
  async function settleWaiting(): Promise<number> {
    if (!rail?.cardPaymentState && !vault) return 0;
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

  return { router, onWebhook, onVaultNotice, settleWaiting, vaultOn: Boolean(vault) };
}
