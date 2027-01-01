import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  fromMinor,
  toMinor,
  type AnbarrDatabase,
  type StoredOsusuGroup,
  type StoredOsusuMember,
  type StoredOsusuPayment,
  type StoredTransaction,
  type StoredUser,
} from './db.ts';
import { createRateLimiter, sanitizeText } from './security.ts';
import {
  OSUSU_EVERY,
  OSUSU_GRACE_DAYS,
  OSUSU_KEEP_BACK,
  OSUSU_MAX_AMOUNT,
  OSUSU_MAX_PEOPLE,
  OSUSU_MAX_POT,
  osusuAddDays,
  osusuDueOn,
  osusuKeptPayments,
  type OsusuEvery,
} from '../src/lib/osusu.ts';

/**
 * Osusu: a group agrees one amount and how often. Each round everyone pays it, the whole pot goes
 * to one person, and it repeats until everybody has had a turn.
 *
 * Money: a payment leaves the member's wallet and is held by the group, never by the organiser.
 * The last payment of a round hands the pot to that round's person in the same transaction.
 *
 * What stops someone taking the pot and leaving:
 *  1. Joining is approved with the PIN, and from each due day the payment is taken from the wallet.
 *  2. Part of the pot can be kept back (`keepBack`). It pays the rounds that person misses; what is
 *     left is theirs when the Osusu finishes.
 *  3. A few days after the due day the pot goes out without a missing payment, which is then owed
 *     to that round's person. It is taken as soon as the wallet has the money, and out of the
 *     debtor's own pot if their turn is still to come.
 *  4. Someone who owes cannot join or start another Osusu, or delete their account.
 *
 * Every money step locks all the members (in id order), then the group, so two people paying at
 * once cannot block or double each other.
 */

type Limits = { ok: true } | { ok: false; error: string };

export interface OsusuDeps {
  db: AnbarrDatabase;
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  idemp: (scope: string, required?: boolean) => (req: Request, res: Response, next: NextFunction) => void;
  walletSensitiveLimiter: (req: Request, res: Response, next: NextFunction) => void;
  consumeAndVerifySca: (userId: string, rawToken: string, action: string, target: string, amountMinor: number) => Promise<Limits>;
  checkOutflowLimits: (user: StoredUser, amount: number) => Promise<Limits>;
  checkBalanceCap: (user: StoredUser, amount: number) => Limits;
  buildSnapshot: (user: StoredUser) => Promise<unknown>;
  newId: (prefix: string) => string;
  /** An account on hold: nothing is taken from it automatically. */
  isHeld?: (userId: string) => Promise<boolean>;
  /** For tests: what day it is, as YYYY-MM-DD. */
  today?: () => string;
}

class OsusuError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

const MAX_GROUPS = 10;
// No 0/O or 1/I: people read these out loud.
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 8 }, () => CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)]).join('');
const cleanCode = (raw: unknown) => sanitizeText(raw, 16).toUpperCase().replace(/[^A-Z0-9]/g, '');
const money = (n: number) => `SLE ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const times = (amount: number, n: number) => fromMinor(toMinor(amount) * n);
const inTurn = (members: StoredOsusuMember[], round: number) => members.find((m) => m.turn === round);

interface Loaded {
  group: StoredOsusuGroup;
  members: StoredOsusuMember[];
  payments: StoredOsusuPayment[];
}

function held(l: Loaded): StoredOsusuPayment[] {
  return l.payments.filter((p) => p.round === l.group.round && p.status === 'held');
}

function view(l: Loaded, viewerId: string, today: string) {
  const { group, members, payments } = l;
  const now = held(l);
  const running = group.status === 'running';
  const me = members.find((m) => m.userId === viewerId);
  const dueOn = running ? osusuDueOn(group.startsOn, group.every, group.round) : null;
  const iPaid = now.some((p) => p.userId === viewerId);
  const full = running && now.length === members.length;
  const owed = (userId: string) => fromMinor(payments.filter((p) => p.userId === userId && p.status === 'owed').reduce((sum, p) => sum + toMinor(p.amount), 0));
  const people = running || group.status === 'finished' ? members.length : group.size;
  const keptFrom = (round: number) => times(group.amount, osusuKeptPayments(group.keepBack, people, round));
  return {
    id: group.id,
    name: group.name,
    code: group.code,
    amount: group.amount,
    every: group.every,
    size: group.size,
    startsOn: group.startsOn,
    status: group.status,
    round: group.round,
    pot: times(group.amount, people),
    keepBack: group.keepBack,
    /** Kept back from the pot of this round (of the first round, before it starts). */
    keptThisRound: keptFrom(Math.max(1, group.round)),
    /** From the day after this one the pot goes out without anyone who has not paid. */
    waitsUntil: dueOn && osusuAddDays(dueOn, OSUSU_GRACE_DAYS[group.every]),
    iOwe: owed(viewerId),
    myKept: me?.kept ?? 0,
    dueOn,
    late: Boolean(dueOn && dueOn < today && !full),
    isOrganiser: group.organiserId === viewerId,
    isMember: Boolean(me),
    myTurn: me?.turn ?? null,
    myTurnOn: me?.turn ? osusuDueOn(group.startsOn, group.every, me.turn) : null,
    iPaid,
    /** The round is full but the pot could not go in by itself (the wallet was too full). */
    canCollect: inTurn(members, group.round)?.userId === viewerId && (full || Boolean(running && now.length > 0 && dueOn && osusuAddDays(dueOn, OSUSU_GRACE_DAYS[group.every]) < today)),
    canCancel: group.organiserId === viewerId && (group.status === 'gathering' || (running && group.round === 1)),
    members: members
      .slice()
      .sort((a, b) => (a.turn ?? 0) - (b.turn ?? 0) || a.joinedAt.localeCompare(b.joinedAt))
      .map((m) => ({
        name: m.name,
        handle: m.handle,
        turn: m.turn,
        turnOn: m.turn ? osusuDueOn(group.startsOn, group.every, m.turn) : null,
        isMe: m.userId === viewerId,
        isOrganiser: m.userId === group.organiserId,
        paid: now.some((p) => p.userId === m.userId),
        received: Boolean(m.receivedAt),
        owes: owed(m.userId),
      })),
  };
}

export function createOsusu(deps: OsusuDeps): { router: Router; settleDue: () => Promise<number> } {
  const { db, requireAuth } = deps;
  const today = deps.today ?? (() => new Date().toISOString().slice(0, 10));
  const router = Router();
  router.use(requireAuth);

  const run = (fn: (req: Request, res: Response, user: StoredUser) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, res.locals.user as StoredUser).catch((err) => {
      if (err instanceof OsusuError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      next(err);
    });
  };
  const createLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 20, bucket: 'osusu:create', message: 'You have started several groups in a short time. Try again later.' });
  const codeLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 30, bucket: 'osusu:code', message: 'Too many tries. Wait a few minutes and try again.' });

  async function load(where: { id: string } | { code: string }, forUpdate = false): Promise<Loaded | null> {
    const group = await db.getOsusuGroup(where, { forUpdate });
    if (!group) return null;
    return { group, members: await db.listOsusuMembers(group.id), payments: await db.listOsusuPayments(group.id) };
  }

  const groupId = (req: Request) => sanitizeText(req.params.id, 32).toUpperCase();

  async function mine(req: Request, user: StoredUser, forUpdate = false): Promise<Loaded> {
    const l = await load({ id: groupId(req) }, forUpdate);
    if (!l || !l.members.some((m) => m.userId === user.id)) throw new OsusuError('This Osusu was not found.', 404);
    return l;
  }

  function onlyOrganiser(l: Loaded, user: StoredUser) {
    if (l.group.organiserId !== user.id) throw new OsusuError('Only the person who started this Osusu can do that.', 403);
  }

  function notStarted(l: Loaded) {
    if (l.group.status !== 'gathering') throw new OsusuError('This Osusu has already started.', 409);
  }

  async function save(group: StoredOsusuGroup) {
    group.updatedAt = new Date().toISOString();
    await db.updateOsusuGroup(group);
  }

  async function reply(res: Response, id: string, user: StoredUser, status = 200) {
    const l = (await load({ id }))!;
    res.status(status).json({ group: view(l, user.id, today()), snapshot: await deps.buildSnapshot((await db.getUserById(user.id)) ?? user) });
  }

  /** Moves money into or out of a wallet that is already locked, and writes it in the history. */
  async function move(user: StoredUser, group: StoredOsusuGroup, type: 'osusu_payment' | 'osusu_payout' | 'osusu_return', amount: number, note: string) {
    const credit = type !== 'osusu_payment';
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
      counterpartyName: group.name,
      note,
      orderId: group.id,
      createdAt: new Date().toISOString(),
      balanceAfter: user.balance,
    };
    await db.updateUser(user);
    await db.insertTransaction(tx);
    return tx;
  }

  type People = Map<string, StoredUser>;

  const addPayment = async (l: Loaded, userId: string, status: 'held' | 'owed', transactionId: string) => {
    const payment: StoredOsusuPayment = { id: deps.newId('OSP'), groupId: l.group.id, round: l.group.round, userId, amount: l.group.amount, status, transactionId, createdAt: new Date().toISOString() };
    await db.insertOsusuPayment(payment);
    l.payments.push(payment);
  };

  const setKept = async (m: StoredOsusuMember, kept: number) => {
    m.kept = fromMinor(toMinor(kept));
    await db.updateOsusuMember(m);
  };

  /** Whether this payment can be taken from the wallet without asking again. */
  async function canTake(user: StoredUser | undefined, amount: number): Promise<boolean> {
    if (!user || toMinor(user.balance) < toMinor(amount)) return false;
    if (await deps.isHeld?.(user.id)) return false;
    return (await deps.checkOutflowLimits(user, amount)).ok;
  }

  /** Owed payments go to the person whose pot went out short, as soon as there is money for them. */
  async function collectDebts(l: Loaded, people: People): Promise<boolean> {
    const { group, members } = l;
    let moved = false;
    for (const p of l.payments) {
      if (p.status !== 'owed') continue;
      const debtor = members.find((m) => m.userId === p.userId)!;
      const owedTo = inTurn(members, p.round)!;
      const clear = async (x: StoredOsusuPayment) => {
        x.status = 'paid_out';
        await db.clearOsusuDebt(x.id);
        moved = true;
      };
      // Two people who owe each other the same are even.
      const back = l.payments.find((x) => x.status === 'owed' && x.userId === owedTo.userId && x.round === debtor.turn);
      if (back) {
        await clear(p);
        await clear(back);
        continue;
      }
      const receiver = people.get(owedTo.userId);
      if (!receiver || deps.checkBalanceCap(receiver, p.amount).ok === false) continue;
      const payer = people.get(p.userId);
      if (await canTake(payer, p.amount)) {
        await move(payer!, group, 'osusu_payment', p.amount, `Late payment for round ${p.round}, to ${owedTo.name}`);
      } else if (toMinor(debtor.kept) >= toMinor(p.amount)) {
        await setKept(debtor, debtor.kept - p.amount);
      } else {
        continue;
      }
      await move(receiver, group, 'osusu_payout', p.amount, `Late payment from ${debtor.name} for round ${p.round}`);
      await clear(p);
    }
    return moved;
  }

  /** Gives this round's person the pot and moves on. False when their wallet has no room for it. */
  async function handOver(l: Loaded, people: People): Promise<boolean> {
    const { group, members } = l;
    const receiver = inTurn(members, group.round)!;
    const wallet = people.get(receiver.userId);
    const paid = held(l);
    const keep = Math.min(osusuKeptPayments(group.keepBack, members.length, group.round), paid.length);
    const now = times(group.amount, paid.length - keep);
    if (!wallet || (now > 0 && deps.checkBalanceCap(wallet, now).ok === false)) return false;
    if (now > 0) await move(wallet, group, 'osusu_payout', now, `Your Osusu turn, round ${group.round} of ${members.length}`);
    for (const m of members) {
      // Their own missing payment is simply not in their pot; anyone else's is now owed to them.
      if (m !== receiver && !paid.some((p) => p.userId === m.userId)) await addPayment(l, m.userId, 'owed', '');
    }
    for (const p of paid) p.status = 'paid_out';
    await db.settleOsusuPayments(group.id, group.round, 'paid_out');
    receiver.receivedAt = new Date().toISOString();
    await setKept(receiver, times(group.amount, keep));
    if (group.round >= members.length) group.status = 'finished';
    else group.round += 1;
    await save(group);
    return true;
  }

  /** Does everything that is due in one group. Everybody in it is already locked. */
  async function progress(l: Loaded, people: People): Promise<boolean> {
    const { group, members } = l;
    let moved = await collectDebts(l, people);
    while (group.status === 'running') {
      const due = osusuDueOn(group.startsOn, group.every, group.round);
      const missing = () => members.filter((m) => !held(l).some((p) => p.userId === m.userId));
      if (due <= today()) {
        for (const m of missing()) {
          const wallet = people.get(m.userId);
          if (await canTake(wallet, group.amount)) {
            const tx = await move(wallet!, group, 'osusu_payment', group.amount, `${group.name}, round ${group.round} of ${members.length}, taken on the due day`);
            await addPayment(l, m.userId, 'held', tx.id);
          } else if (due < today() && toMinor(m.kept) >= toMinor(group.amount)) {
            await setKept(m, m.kept - group.amount);
            await addPayment(l, m.userId, 'held', 'kept-back');
          } else {
            continue;
          }
          moved = true;
        }
      }
      if (missing().length > 0) {
        if (today() <= osusuAddDays(due, OSUSU_GRACE_DAYS[group.every])) break;
        const first = inTurn(members, 1)!;
        if (group.round === 1 && held(l).every((p) => p.userId === first.userId)) {
          // Nobody else ever paid: it never really began, so nobody owes anything.
          for (const p of held(l)) await move(people.get(p.userId)!, group, 'osusu_return', p.amount, 'The Osusu did not begin');
          await db.settleOsusuPayments(group.id, 1, 'returned');
          group.status = 'stopped';
          await save(group);
          return true;
        }
      }
      if (!(await handOver(l, people))) break;
      moved = true;
      await collectDebts(l, people);
    }
    if (group.status === 'finished') {
      for (const m of members) {
        const wallet = people.get(m.userId);
        if (toMinor(m.kept) === 0 || !wallet || l.payments.some((p) => p.userId === m.userId && p.status === 'owed')) continue;
        await move(wallet, group, 'osusu_return', m.kept, 'Kept back from your pot, returned');
        await setKept(m, 0);
        moved = true;
      }
    }
    return moved;
  }

  /** Locks everyone in a group, then the group, and runs `fn` on what is there. */
  async function withEveryone<T>(id: string, fn: (l: Loaded, people: People) => Promise<T>): Promise<T> {
    const members = await db.listOsusuMembers(id);
    return db.runInTransaction(async () => {
      const people = await db.getUsersByIdsForUpdate(members.map((m) => m.userId));
      const l = await load({ id }, true);
      if (!l) throw new OsusuError('This Osusu was not found.', 404);
      return fn(l, people);
    });
  }

  const settle = (id: string) => withEveryone(id, progress);
  const owesAnything = async (id: string) => (await db.listOsusuPayments(id)).some((p) => p.status === 'owed');

  // ---------------- read ----------------

  router.get('/', run(async (_req, res, user) => {
    const groups = await db.listOsusuGroupsFor(user.id);
    const loaded = await Promise.all(groups.map((g) => load({ id: g.id })));
    res.json({ groups: loaded.filter((l) => l !== null).map((l) => view(l, user.id, today())) });
  }));

  /** What someone is asked to join, before they agree. */
  router.get('/code/:code', codeLimiter, run(async (req, res, user) => {
    const l = await load({ code: cleanCode(req.params.code) });
    if (!l || l.group.status === 'stopped') throw new OsusuError('No Osusu has that code. Check it with the person who sent it.', 404);
    res.json({ group: view(l, user.id, today()) });
  }));

  router.get('/:id', run(async (req, res, user) => {
    res.json({ group: view(await mine(req, user), user.id, today()) });
  }));

  // ---------------- before it starts ----------------

  async function tooManyGroups(userId: string) {
    const open = (await db.listOsusuGroupsFor(userId)).filter((g) => g.status === 'gathering' || g.status === 'running');
    const debt = await db.getOsusuDebt(userId);
    if (debt > 0) throw new OsusuError(`You owe ${money(debt)} in another Osusu. Pay it first.`, 403);
    if (open.length >= MAX_GROUPS) throw new OsusuError(`You can be in up to ${MAX_GROUPS} Osusu groups at once.`);
  }

  router.post('/', createLimiter, run(async (req, res, user) => {
    const name = sanitizeText(req.body?.name, 50);
    const amount = fromMinor(toMinor(Number(req.body?.amount)));
    const size = Number(req.body?.size);
    const every = String(req.body?.every ?? '') as OsusuEvery;
    const startsOn = sanitizeText(req.body?.startsOn, 10);
    const keepBack = Number(req.body?.keepBack ?? 0);
    if (!(OSUSU_KEEP_BACK as readonly number[]).includes(keepBack)) throw new OsusuError('Choose how much of each pot is kept back.');
    if (name.length < 3) throw new OsusuError('Give your Osusu a name of at least 3 letters.');
    if (!Number.isFinite(amount) || amount < 1 || amount > OSUSU_MAX_AMOUNT) throw new OsusuError(`Each person can pay between SLE 1 and ${money(OSUSU_MAX_AMOUNT)}.`);
    if (!Object.hasOwn(OSUSU_EVERY, every)) throw new OsusuError('Choose daily, weekly or monthly.');
    if (!Number.isInteger(size) || size < 2 || size > OSUSU_MAX_PEOPLE) throw new OsusuError(`An Osusu has 2 to ${OSUSU_MAX_PEOPLE} people.`);
    if (times(amount, size) > OSUSU_MAX_POT) throw new OsusuError(`The pot can be up to ${money(OSUSU_MAX_POT)}. Lower the amount or the number of people.`);
    const latest = new Date(Date.parse(today()) + 90 * 86_400_000).toISOString().slice(0, 10);
    const real = /^\d{4}-\d{2}-\d{2}$/.test(startsOn) && Number.isFinite(Date.parse(startsOn)) && new Date(startsOn).toISOString().startsWith(startsOn);
    if (!real || startsOn < today() || startsOn > latest) throw new OsusuError('Pick a first day between today and 90 days from now.');
    await tooManyGroups(user.id);

    const at = new Date().toISOString();
    const group: StoredOsusuGroup = { id: deps.newId('OSU'), code: newCode(), organiserId: user.id, name, amount, every, size, startsOn, keepBack, status: 'gathering', round: 0, createdAt: at, updatedAt: at };
    await db.runInTransaction(async () => {
      await db.insertOsusuGroup(group);
      await db.insertOsusuMember({ groupId: group.id, userId: user.id, name: user.name, handle: '@' + user.handle, turn: null, joinedAt: at, kept: 0 });
    });
    await reply(res, group.id, user, 201);
  }));

  /** The PIN that lets Anbarr Pay take each payment on its due day, until everyone has had a turn. */
  async function agreeToPay(req: Request, user: StoredUser, group: StoredOsusuGroup) {
    const sca = await deps.consumeAndVerifySca(user.id, sanitizeText(req.body?.scaToken, 128), 'transfer', `osusu:${group.id.toLowerCase()}:join`, toMinor(group.amount));
    if (sca.ok === false) throw new OsusuError(sca.error, 403);
  }

  router.post('/join', codeLimiter, run(async (req, res, user) => {
    await tooManyGroups(user.id);
    const asked = await load({ code: cleanCode(req.body?.code) });
    if (asked?.group.status === 'gathering' && asked.members.length < asked.group.size && !asked.members.some((m) => m.userId === user.id)) await agreeToPay(req, user, asked.group);
    const id = await db.runInTransaction(async () => {
      const l = await load({ code: cleanCode(req.body?.code) }, true);
      if (!l || l.group.status === 'stopped') throw new OsusuError('No Osusu has that code. Check it with the person who sent it.', 404);
      if (l.members.some((m) => m.userId === user.id)) return l.group.id;
      notStarted(l);
      if (l.members.length >= l.group.size) throw new OsusuError('This Osusu is full.', 409);
      await db.insertOsusuMember({ groupId: l.group.id, userId: user.id, name: user.name, handle: '@' + user.handle, turn: null, joinedAt: new Date().toISOString(), kept: 0 });
      return l.group.id;
    });
    await reply(res, id, user);
  }));

  /** Leave, or as the organiser take someone out, before it starts. */
  router.post('/:id/leave', run(async (req, res, user) => {
    const handle = sanitizeText(req.body?.handle, 40);
    await db.runInTransaction(async () => {
      const l = await mine(req, user, true);
      notStarted(l);
      const who = handle ? l.members.find((m) => m.handle === handle) : l.members.find((m) => m.userId === user.id);
      if (!who) throw new OsusuError('That person is not in this Osusu.', 404);
      if (who.userId !== user.id) onlyOrganiser(l, user);
      if (who.userId === l.group.organiserId) throw new OsusuError('You started this Osusu. Cancel it instead.', 409);
      await db.deleteOsusuMember(l.group.id, who.userId);
    });
    res.json({ ok: true });
  }));

  router.post('/:id/start', run(async (req, res, user) => {
    const asked = req.body?.order;
    const ready = (l: Loaded) => {
      onlyOrganiser(l, user);
      notStarted(l);
      if (l.members.length < 2) throw new OsusuError('You need at least 2 people to start.');
    };
    const before = await mine(req, user);
    ready(before);
    await agreeToPay(req, user, before.group);
    await db.runInTransaction(async () => {
      const l = await mine(req, user, true);
      ready(l);
      let order = l.members.slice().sort((a, b) => a.joinedAt.localeCompare(b.joinedAt));
      if (Array.isArray(asked)) {
        // The organiser's own order: the people they trust most first.
        const chosen = asked.map((h) => order.find((m) => m.handle === h));
        if (chosen.length !== order.length || new Set(chosen).size !== order.length || chosen.includes(undefined)) {
          throw new OsusuError('The people in this Osusu have changed. Check the order again.', 409);
        }
        order = chosen as StoredOsusuMember[];
      } else if (asked !== 'joined') {
        for (let i = order.length - 1; i > 0; i -= 1) {
          const j = crypto.randomInt(i + 1);
          [order[i], order[j]] = [order[j], order[i]];
        }
      }
      for (const [i, m] of order.entries()) await db.updateOsusuMember({ ...m, turn: i + 1 });
      // A day that has passed while people were joining would make everyone late at once.
      if (l.group.startsOn < today()) l.group.startsOn = today();
      await save(Object.assign(l.group, { status: 'running', round: 1, size: order.length }));
    });
    await reply(res, groupId(req), user);
  }));

  // ---------------- money ----------------

  router.post('/:id/pay', deps.walletSensitiveLimiter, deps.idemp('osusu:pay'), run(async (req, res, user) => {
    const before = await mine(req, user);
    const { id, amount, name } = before.group;
    const round = Number(req.body?.round);
    const check = (l: Loaded) => {
      if (l.group.status !== 'running') throw new OsusuError('This Osusu is not taking payments.', 409);
      if (held(l).some((p) => p.userId === user.id)) throw new OsusuError('You have already paid this round.', 409);
      if (round !== l.group.round) throw new OsusuError('This Osusu has moved to another round. Look again before you pay.', 409);
    };
    check(before);
    if (toMinor(user.balance) < toMinor(amount)) {
      throw new OsusuError(`Not enough money in your wallet. You have ${money(user.balance)} and need ${money(amount)}.`);
    }
    const sca = await deps.consumeAndVerifySca(user.id, sanitizeText(req.body?.scaToken, 128), 'transfer', `osusu:${id.toLowerCase()}:${round}`, toMinor(amount));
    if (sca.ok === false) throw new OsusuError(sca.error, 403);

    await withEveryone(id, async (l, people) => {
      check(l);
      const payer = people.get(user.id)!;
      const limits = await deps.checkOutflowLimits(payer, amount);
      if (limits.ok === false) throw new OsusuError(limits.error, 403);
      if (toMinor(payer.balance) < toMinor(amount)) throw new OsusuError(`Not enough money in your wallet. You have ${money(payer.balance)}.`);
      const tx = await move(payer, l.group, 'osusu_payment', amount, `${name}, round ${round} of ${l.members.length}`);
      await addPayment(l, user.id, 'held', tx.id);
      await progress(l, people);
    });
    await reply(res, id, user, 201);
  }));

  /** Collect a pot that had no room in the wallet, or pay what is owed, without waiting for the timed job. */
  router.post('/:id/settle', deps.walletSensitiveLimiter, run(async (req, res, user) => {
    const { group } = await mine(req, user);
    await settle(group.id);
    const after = view((await load({ id: group.id }))!, user.id, today());
    if (after.canCollect) throw new OsusuError('Your wallet has no room for the pot. Cash some out, or get your ID approved, then collect it.', 409);
    if (after.iOwe > 0) throw new OsusuError(`You still owe ${money(after.iOwe)}. Add money to your wallet first.`, 409);
    await reply(res, group.id, user);
  }));

  /** Only until the first pot is handed over; after that, people are owed their turn. */
  router.post('/:id/cancel', deps.walletSensitiveLimiter, run(async (req, res, user) => {
    const { group } = await mine(req, user);
    await withEveryone(group.id, async (l, people) => {
      onlyOrganiser(l, user);
      if (!view(l, user.id, today()).canCancel) throw new OsusuError('Someone has already had their turn, so this Osusu must finish.', 409);
      for (const p of held(l)) await move(people.get(p.userId)!, l.group, 'osusu_return', p.amount, 'The Osusu was cancelled');
      await db.settleOsusuPayments(l.group.id, l.group.round, 'returned');
      await save(Object.assign(l.group, { status: 'stopped' }));
    });
    await reply(res, groupId(req), user);
  }));

  /** The timed job: takes what is due, hands over pots, and collects what people owe. */
  async function settleDue(): Promise<number> {
    let moved = 0;
    for (const g of await db.listOsusuToSettle()) {
      if (g.status === 'running' && osusuDueOn(g.startsOn, g.every, g.round) > today() && !(await owesAnything(g.id))) continue;
      try {
        if (await settle(g.id)) moved += 1;
      } catch (err) {
        console.error(`[osusu] ${g.id} could not be settled:`, err);
      }
    }
    return moved;
  }

  return { router, settleDue };
}
