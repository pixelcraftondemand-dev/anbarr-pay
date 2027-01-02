import { Router } from 'express';
import { fromMinor, toMinor, type StoredCard, type StoredUser } from './db.ts';
import { amountFrom, cleanText, createWallets, Refusal, requireConfirmed, run, type FeatureDeps } from './features.ts';
import { generateVirtualCardPanDetails } from './rails.ts';
import { sanitizeText } from './security.ts';

/**
 * Virtual prepaid cards: at most one in Leones and one in dollars for each account. A card holds
 * only what its owner moved onto it from their wallet, and all of it can come back.
 *
 * Real cards are made by a card company. Until one is connected, the live app refuses to make or
 * load a card, so nobody's money goes onto a card no shop would take. Taking money off a card
 * always works, so nothing can get stuck on one.
 */

type Currency = StoredCard['currency'];

export const SLE_PER_USD = 22.5;
const NAMES: Record<Currency, string> = { SLE: 'Leone card', USD: 'Dollar card' };

/** Rounded so that moving money to a card and back can never make money. */
export const toCard = (sle: number, currency: Currency) =>
  currency === 'SLE' ? sle : fromMinor(Math.floor(toMinor(sle) / SLE_PER_USD));
export const fromCard = (amount: number, currency: Currency) =>
  currency === 'SLE' ? amount : fromMinor(Math.floor(toMinor(amount) * SLE_PER_USD));

export const publicCard = (card: StoredCard) => ({
  id: card.id,
  label: card.label,
  currency: card.currency,
  balance: card.balance,
  /** What the balance is worth in the wallet. */
  worth: fromCard(card.balance, card.currency),
  last4: card.last4,
  maskedNumber: card.maskedNumber,
  expiry: card.expiry,
  frozen: card.frozen,
  createdAt: card.createdAt,
});

interface CardDeps extends FeatureDeps {
  /** A company that really issues cards is connected, or this is a practice copy. */
  cardsOn: boolean;
  recordReveal: (userId: string, last4: string) => Promise<void>;
}

export function createCardsRouter(deps: CardDeps): Router {
  const { db } = deps;
  const wallets = createWallets(deps);
  const router = Router();

  const whenOn: ReturnType<typeof run> = (_req, res, next) =>
    deps.cardsOn ? next() : void res.status(403).json({ error: 'Cards are coming soon.' });

  const lockCard = async (id: string, userId: string): Promise<StoredCard> => {
    const card = await db.getCardByIdForUser(id, userId, { forUpdate: true });
    if (!card) throw new Refusal('We could not find that card.', 404);
    return card;
  };
  const lockOwner = async (userId: string) => (await db.getUserById(userId, { forUpdate: true }))!;
  const onLedger = (card: StoredCard) => ({ counterpartyName: `${card.label} ••${card.last4}` });

  router.post('/', whenOn, deps.requireAuth, deps.idemp('card:create', true), run(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const currency: unknown = req.body?.currency;
    if (currency !== 'SLE' && currency !== 'USD') throw new Refusal('Choose a Leone card or a dollar card.');
    const card = await db.runInTransaction(async () => {
      // Locking the owner keeps two taps from making two cards.
      await lockOwner(user.id);
      if ((await db.getUserCards(user.id)).some((c) => c.currency === currency)) {
        throw new Refusal(`You already have a ${NAMES[currency].toLowerCase()}. You can have one in Leones and one in dollars.`, 409);
      }
      const { fullNumber, last4, maskedNumber, expiry, cvv } = generateVirtualCardPanDetails();
      const made: StoredCard = {
        id: deps.newId('CRD'), userId: user.id, label: NAMES[currency], currency, fullNumber, last4, maskedNumber, expiry, cvv,
        balance: 0, monthlyLimit: 0, frozen: false, createdAt: new Date().toISOString(),
      };
      await db.insertCard(made);
      return made;
    });
    res.status(201).json({ card: publicCard(card), snapshot: await deps.buildSnapshot(user) });
  }));

  router.post('/:id/fund', whenOn, deps.walletSensitiveLimiter, deps.requireAuth, deps.idemp('card:fund', true), run(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const amount = amountFrom(req.body?.amount);
    if (amount === null) throw new Refusal('Enter how much to put on the card.');
    const id = cleanText(req.params.id, 48);
    await requireConfirmed(deps, req, user, `card:${id}:load`, amount);
    const { card, transaction } = await db.runInTransaction(async () => {
      const card = await lockCard(id, user.id);
      if (card.frozen) throw new Refusal('This card is paused. Switch it on first.', 409);
      const added = toCard(amount, card.currency);
      if (added <= 0) throw new Refusal('That is too little for a dollar card.');
      card.balance = fromMinor(toMinor(card.balance) + toMinor(added));
      const transaction = await wallets.take(await lockOwner(user.id), amount, { type: 'card_load', note: 'Put on your card', ...onLedger(card) });
      await db.updateCard(card);
      return { card, transaction };
    });
    res.status(201).json({ card: publicCard(card), transaction, snapshot: await deps.buildSnapshot(user) });
  }));

  /** `amount` is in the card's own money. It goes to the owner's wallet, so it needs no PIN. */
  router.post('/:id/unload', deps.walletSensitiveLimiter, deps.requireAuth, deps.idemp('card:unload', true), run(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const amount = amountFrom(req.body?.amount);
    if (amount === null) throw new Refusal('Enter how much to take off the card.');
    const { card, transaction } = await db.runInTransaction(async () => {
      const card = await lockCard(cleanText(req.params.id, 48), user.id);
      if (toMinor(card.balance) < toMinor(amount)) throw new Refusal('There is not that much on the card.');
      const worth = fromCard(amount, card.currency);
      card.balance = fromMinor(toMinor(card.balance) - toMinor(amount));
      const transaction = await wallets.give(await lockOwner(user.id), worth, { type: 'card_unload', note: 'Back from your card', ...onLedger(card) });
      await db.updateCard(card);
      return { card, transaction };
    });
    res.status(201).json({ card: publicCard(card), transaction, snapshot: await deps.buildSnapshot(user) });
  }));

  router.post('/:id/reveal', deps.walletSensitiveLimiter, deps.requireAuth, run(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const card = await db.getCardByIdForUser(cleanText(req.params.id, 48), user.id);
    if (!card) throw new Refusal('We could not find that card.', 404);
    const confirmed = await deps.consumeAndVerifySca(user.id, sanitizeText(req.body?.scaToken, 128), 'card_reveal', card.id.toLowerCase(), 0);
    if (confirmed.ok === false) throw new Refusal(confirmed.error, 403);
    await deps.recordReveal(user.id, card.last4);
    res.json({ cardId: card.id, fullNumber: card.fullNumber, cvv: card.cvv, expiry: card.expiry });
  }));

  router.patch('/:id', deps.requireAuth, run(async (req, res) => {
    const user = res.locals.user as StoredUser;
    if (typeof req.body?.frozen !== 'boolean') throw new Refusal('Choose whether the card is on or paused.');
    const id = cleanText(req.params.id, 48);
    // Only the switch is written, so money moving on or off the card at the same moment stays right.
    if (await db.getCardByIdForUser(id, user.id)) await db.updateCardSettings(id, user.id, { frozen: req.body.frozen });
    const card = await db.getCardByIdForUser(id, user.id);
    if (!card) throw new Refusal('We could not find that card.', 404);
    res.json({ card: publicCard(card), snapshot: await deps.buildSnapshot(user) });
  }));

  return router;
}
