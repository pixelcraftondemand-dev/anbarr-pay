import express, { Router, type NextFunction, type Request, type Response } from 'express';
import {
  fromMinor,
  toMinor,
  type AnbarrDatabase,
  type StoredFundraiser,
  type StoredFundraiserDonation,
  type StoredTransaction,
  type StoredUser,
} from './db.ts';
import { KYC_TIER_LIMITS } from './kyc.ts';
import { MobileMoneyError, publicMovement, type MobileMoney } from './mobileMoney.ts';
import { createRateLimiter, sanitizeText } from './security.ts';
import { parseDirectoryQuery, storySnippet } from './fundraiserDirectory.ts';
import { phonePayout } from '../src/lib/fundraiserPayout.ts';

/**
 * Fundraisers (GoFundMe-style). Anyone signed in starts one; it gets a public page at /f/:id.
 * Unless the organiser turns off "Show in the public fundraiser list", it is also in the list
 * anyone can search at /fundraisers (GET /api/fundraisers/browse, server/fundraiserDirectory.ts).
 *
 * Money: a donation from a wallet debits the donor and adds to the fundraiser's held balance in
 * one database transaction; a donation from a phone (Orange Money / Afrimoney through the rail)
 * is added once the rail confirms it (server/mobileMoney.ts). Only the organiser can move the
 * held balance: into their own wallet, or through it straight to an Orange Money or Afrimoney
 * phone. Both stay within their account limits; a phone costs the normal 1% cash-out fee.
 */

export const FUNDRAISER_CATEGORIES = ['Medical', 'Education', 'Emergency', 'Community', 'Business', 'Faith', 'Funeral', 'Other'] as const;
const MIN_DONATION = 1;
const MIN_GOAL = 10;
const MAX_GOAL = 10_000_000;
const MAX_OPEN_PER_PERSON = 5;
const PHOTO_MAX_BYTES = 700 * 1024;
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const REPORT_REASONS = new Set(['scam', 'misleading', 'offensive', 'not_allowed', 'other']);
const DAY_MS = 24 * 60 * 60 * 1000;

type Limits = { ok: true } | { ok: false; error: string };

export interface FundraiserDeps {
  db: AnbarrDatabase;
  mobileMoney: MobileMoney;
  /** Whether phones can give to this organiser's fundraisers (the rail is on for them). */
  phoneGivingFor: (organiser: StoredUser | null) => boolean;
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  getSessionUser: (req: Request) => Promise<StoredUser | null>;
  idemp: (scope: string, required?: boolean) => (req: Request, res: Response, next: NextFunction) => void;
  walletSensitiveLimiter: (req: Request, res: Response, next: NextFunction) => void;
  consumeAndVerifySca: (
    userId: string,
    rawToken: string,
    action: string,
    target: string,
    amountMinor: number,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  checkOutflowLimits: (user: StoredUser, amount: number) => Promise<Limits>;
  checkBalanceCap: (user: StoredUser, amount: number) => Limits;
  buildSnapshot: (user: StoredUser) => Promise<unknown>;
  newId: (prefix: string) => string;
  sendMobileMoneyError: (res: Response, err: unknown) => void;
}

class FundraiserError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

const money = (n: number) => `SLE ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const roundMoney = (n: number) => fromMinor(toMinor(n));

function parseAmount(raw: unknown, max: number): number | null {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > max) return null;
  const rounded = roundMoney(num);
  return rounded > 0 ? rounded : null;
}

/** Plain text: no control characters, no angle brackets, lines kept. */
function cleanText(raw: unknown, max: number, multiline = false): string {
  const text = typeof raw === 'string' ? raw : '';
  const stripped = text.replace(multiline ? /[\u0000-\u0009\u000b-\u001f<>]/g : /[\u0000-\u001f<>]/g, ' ');
  return (multiline ? stripped.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n') : stripped.replace(/\s+/g, ' ')).trim().slice(0, max);
}

export const fundraiserIdFrom = (raw: unknown) => sanitizeText(raw, 32).toUpperCase().replace(/[^A-Z0-9-]/g, '');

export function isEnded(f: StoredFundraiser, now = Date.now()): boolean {
  return Boolean(f.endsAt && Date.parse(f.endsAt) < now);
}

export function acceptsDonations(f: StoredFundraiser): boolean {
  return f.status === 'active' && !isEnded(f);
}

/** Whether people other than the organiser may see the page. */
export function isPublic(f: StoredFundraiser): boolean {
  return f.status === 'active' || f.status === 'completed';
}

export function photoPath(f: StoredFundraiser): string | null {
  return f.photoVersion > 0 ? `/api/fundraisers/${f.id}/photo?v=${f.photoVersion}` : null;
}

export function toPublicCampaign(f: StoredFundraiser, viewerId?: string | null) {
  const isOwner = Boolean(viewerId && viewerId === f.organiserId);
  return {
    id: f.id,
    creatorName: f.organiserName,
    creatorHandle: '@' + f.organiserHandle,
    title: f.title,
    beneficiaryName: f.beneficiaryName,
    location: f.location,
    category: f.category,
    story: f.story,
    goalAmount: f.goalAmount,
    raisedAmount: f.raisedAmount,
    contributorCount: f.donationCount,
    status: f.status,
    deadlineAt: f.endsAt,
    photoUrl: photoPath(f),
    acceptingDonations: acceptsDonations(f),
    ended: isEnded(f),
    sharePath: `/f/${f.id}`,
    createdAt: f.createdAt,
    updatedAt: f.updatedAt,
    ...(isOwner
      ? {
          isOwner: true,
          availableBalance: f.balance,
          withdrawnAmount: f.withdrawnAmount,
          listed: f.listed !== false,
          takedownReason: f.status === 'taken_down' ? f.takedownReason ?? null : null,
        }
      : {}),
  };
}

function toPublicContribution(d: StoredFundraiserDonation) {
  return {
    id: d.id,
    campaignId: d.fundraiserId,
    donorName: d.isAnonymous ? 'Anonymous' : d.donorName,
    donorHandle: d.isAnonymous ? undefined : d.donorHandle,
    isAnonymous: d.isAnonymous,
    amount: d.amount,
    message: d.message,
    createdAt: d.createdAt,
  };
}

function parseEndsAt(raw: unknown): string | undefined | null {
  const text = sanitizeText(raw, 40);
  if (!text) return undefined;
  const at = Date.parse(text.length === 10 ? `${text}T23:59:59Z` : text);
  if (!Number.isFinite(at) || at < Date.now() + 60 * 60 * 1000 || at > Date.now() + 366 * DAY_MS) return null;
  return new Date(at).toISOString();
}

export function createFundraiserRouter(deps: FundraiserDeps): Router {
  const { db, requireAuth } = deps;
  const router = Router();
  const run =
    (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
      fn(req, res).catch((err) => {
        if (err instanceof FundraiserError || err instanceof MobileMoneyError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        next(err);
      });
    };

  const createLimiter = createRateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 10,
    bucket: 'fundraisers:create',
    message: 'You have started several fundraisers in a short time. Try again later.',
  });
  const reportLimiter = createRateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 10,
    bucket: 'fundraisers:report',
    message: 'Thanks. We already have your reports. Try again later.',
  });
  const browseLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 120,
    bucket: 'fundraisers:browse',
    message: 'Too many searches. Wait a minute and try again.',
  });
  const donateLimiter = createRateLimiter({
    windowMs: 10 * 60 * 1000,
    max: 20,
    bucket: 'fundraisers:donate-phone',
    message: 'Too many payment requests. Wait a few minutes and try again.',
  });

  /** The fundraiser, or 404 for anyone but its organiser while it is not public. */
  async function visibleFundraiser(req: Request, viewer: StoredUser | null) {
    const f = await db.getFundraiserById(fundraiserIdFrom(req.params.id));
    if (!f || (!isPublic(f) && f.organiserId !== viewer?.id)) {
      throw new FundraiserError('This fundraiser was not found.', 404);
    }
    return f;
  }

  async function ownFundraiser(req: Request, res: Response) {
    const user = res.locals.user as StoredUser;
    const f = await db.getFundraiserById(fundraiserIdFrom(req.params.id));
    if (!f) throw new FundraiserError('This fundraiser was not found.', 404);
    if (f.organiserId !== user.id) throw new FundraiserError('Only the organiser can change this fundraiser.', 403);
    return { user, f };
  }

  // ---------------- read ----------------

  router.get('/', run(async (req, res) => {
    const viewer = await deps.getSessionUser(req);
    const category = cleanText(req.query.category, 20);
    const active = (await db.listFundraisers({ status: 'active', limit: 60 }))
      .filter((f) => f.listed !== false && !isEnded(f) && (!category || f.category === category))
      .slice(0, 30);
    const mine = viewer ? await db.listFundraisers({ organiserId: viewer.id, limit: 50 }) : [];
    res.json({
      campaigns: active.map((f) => toPublicCampaign(f, viewer?.id)),
      myCampaigns: mine.map((f) => toPublicCampaign(f, viewer?.id)),
    });
  }));

  /**
   * The public list: no sign-in. Listed fundraisers only, with what their own pages already show
   * (the story cut short). Never anything about donors, and nothing only the organiser sees.
   */
  router.get('/browse', browseLimiter, run(async (req, res) => {
    const query = parseDirectoryQuery(req.query as Record<string, unknown>, FUNDRAISER_CATEGORIES);
    const { fundraisers, total } = await db.searchFundraisers(query, new Date().toISOString());
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=30');
    res.json({
      campaigns: fundraisers.map((f) => ({ ...toPublicCampaign(f, null), story: storySnippet(f.story) })),
      total,
      page: query.page,
      pageSize: query.limit,
      hasMore: query.offset + fundraisers.length < total,
      categories: FUNDRAISER_CATEGORIES,
    });
  }));

  router.get('/:id', run(async (req, res) => {
    const viewer = await deps.getSessionUser(req);
    const f = await visibleFundraiser(req, viewer);
    const [contributions, updates, organiser] = await Promise.all([
      db.listFundraiserDonations(f.id, 20),
      db.listFundraiserUpdates(f.id, 20),
      db.getUserById(f.organiserId),
    ]);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      campaign: toPublicCampaign(f, viewer?.id),
      contributions: contributions.map(toPublicContribution),
      updates: updates.map((u) => ({ id: u.id, body: u.body, createdAt: u.createdAt })),
      mobileMoney: deps.phoneGivingFor(organiser),
    });
  }));

  router.get('/:id/photo', run(async (req, res) => {
    const f = await db.getFundraiserById(fundraiserIdFrom(req.params.id));
    const photo = f && isPublic(f) ? await db.getFundraiserPhoto(f.id) : null;
    if (!photo) {
      res.status(404).json({ error: 'No photo.' });
      return;
    }
    res.setHeader('Content-Type', photo.mime);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(Buffer.from(photo.dataBase64, 'base64'));
  }));

  // ---------------- organiser ----------------

  router.post('/', createLimiter, requireAuth, run(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const title = cleanText(req.body?.title, 90);
    const story = cleanText(req.body?.story, 5000, true);
    const goal = parseAmount(req.body?.goalAmount, MAX_GOAL);
    const categoryRaw = cleanText(req.body?.category, 20);
    const category = (FUNDRAISER_CATEGORIES as readonly string[]).includes(categoryRaw) ? categoryRaw : 'Other';
    const endsAt = parseEndsAt(req.body?.endsAt ?? req.body?.deadlineAt);

    if (title.length < 6) throw new FundraiserError('Give your fundraiser a title of at least 6 characters.');
    if (story.length < 20) throw new FundraiserError('Tell people a little more: write at least 20 characters about why you are raising money.');
    if (goal === null || goal < MIN_GOAL) throw new FundraiserError(`Set a goal between SLE ${MIN_GOAL} and ${money(MAX_GOAL)}.`);
    if (endsAt === null) throw new FundraiserError('Pick an end date between tomorrow and one year from now.');

    const open = (await db.listFundraisers({ organiserId: user.id, limit: 100 })).filter(
      (f) => f.status === 'active' || f.status === 'paused',
    );
    if (open.length >= MAX_OPEN_PER_PERSON) {
      throw new FundraiserError(`You can run up to ${MAX_OPEN_PER_PERSON} fundraisers at once. Close one to start another.`);
    }

    const at = new Date().toISOString();
    const f: StoredFundraiser = {
      id: deps.newId('FND'),
      organiserId: user.id,
      organiserName: user.name,
      organiserHandle: user.handle,
      title,
      story,
      beneficiaryName: cleanText(req.body?.beneficiaryName, 80) || user.name,
      location: cleanText(req.body?.location, 80),
      category,
      goalAmount: goal,
      raisedAmount: 0,
      balance: 0,
      withdrawnAmount: 0,
      donationCount: 0,
      photoVersion: 0,
      endsAt,
      status: 'active',
      reportCount: 0,
      // In the public list unless the organiser unticks it.
      listed: req.body?.listed !== false,
      createdAt: at,
      updatedAt: at,
    };
    await db.insertFundraiser(f);
    res.status(201).json({ campaign: toPublicCampaign(f, user.id), snapshot: await deps.buildSnapshot(user) });
  }));

  router.patch('/:id', requireAuth, run(async (req, res) => {
    const { user, f } = await ownFundraiser(req, res);
    if (f.status === 'taken_down') {
      throw new FundraiserError('This fundraiser was taken down by Anbarr Pay. Contact support to talk about it.', 409);
    }
    const next = req.body?.status;
    if (next !== undefined) {
      if (!['active', 'paused', 'completed'].includes(next)) throw new FundraiserError('Choose pause, resume or close.');
      if (f.status === 'completed' && next !== 'completed') {
        throw new FundraiserError('This fundraiser is closed. Start a new one to raise more.', 409);
      }
      f.status = next;
    }
    if (req.body?.title !== undefined) {
      const title = cleanText(req.body.title, 90);
      if (title.length < 6) throw new FundraiserError('Give your fundraiser a title of at least 6 characters.');
      f.title = title;
    }
    if (req.body?.story !== undefined) {
      const story = cleanText(req.body.story, 5000, true);
      if (story.length < 20) throw new FundraiserError('Write at least 20 characters about why you are raising money.');
      f.story = story;
    }
    if (req.body?.goalAmount !== undefined) {
      const goal = parseAmount(req.body.goalAmount, MAX_GOAL);
      if (goal === null || goal < MIN_GOAL) throw new FundraiserError(`Set a goal between SLE ${MIN_GOAL} and ${money(MAX_GOAL)}.`);
      f.goalAmount = goal;
    }
    if (req.body?.endsAt !== undefined) {
      const endsAt = req.body.endsAt ? parseEndsAt(req.body.endsAt) : undefined;
      if (endsAt === null) throw new FundraiserError('Pick an end date between tomorrow and one year from now.');
      f.endsAt = endsAt;
    }
    if (req.body?.listed !== undefined) {
      if (typeof req.body.listed !== 'boolean') throw new FundraiserError('Choose whether to show it in the public list.');
      f.listed = req.body.listed;
    }
    f.updatedAt = new Date().toISOString();
    // Only the fields above change; the money columns are re-read under lock so a donation landing
    // at the same moment is never overwritten.
    const saved = await db.runInTransaction(async () => {
      const fresh = (await db.getFundraiserById(f.id, { forUpdate: true }))!;
      Object.assign(fresh, {
        status: fresh.status === 'taken_down' ? fresh.status : f.status,
        title: f.title,
        story: f.story,
        goalAmount: f.goalAmount,
        endsAt: f.endsAt,
        listed: f.listed,
        updatedAt: f.updatedAt,
      });
      await db.updateFundraiser(fresh);
      return fresh;
    });
    res.json({ campaign: toPublicCampaign(saved, user.id), snapshot: await deps.buildSnapshot(user) });
  }));

  router.put(
    '/:id/photo',
    requireAuth,
    express.raw({ type: [...PHOTO_TYPES], limit: PHOTO_MAX_BYTES }),
    run(async (req, res) => {
      const { user, f } = await ownFundraiser(req, res);
      const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      const body = req.body;
      if (!PHOTO_TYPES.has(mime) || !Buffer.isBuffer(body) || body.length < 100) {
        throw new FundraiserError('Choose a JPG, PNG or WebP photo.');
      }
      const magicOk =
        (mime === 'image/jpeg' && body[0] === 0xff && body[1] === 0xd8) ||
        (mime === 'image/png' && body.subarray(0, 4).toString('hex') === '89504e47') ||
        (mime === 'image/webp' && body.subarray(8, 12).toString('ascii') === 'WEBP');
      if (!magicOk) throw new FundraiserError('That file is not a photo we can show. Choose a JPG, PNG or WebP.');
      await db.saveFundraiserPhoto(f.id, mime, body.toString('base64'));
      const saved = await db.runInTransaction(async () => {
        const fresh = (await db.getFundraiserById(f.id, { forUpdate: true }))!;
        fresh.photoVersion += 1;
        fresh.updatedAt = new Date().toISOString();
        await db.updateFundraiser(fresh);
        return fresh;
      });
      res.json({ campaign: toPublicCampaign(saved, user.id) });
    }),
  );

  router.post('/:id/updates', requireAuth, run(async (req, res) => {
    const { f } = await ownFundraiser(req, res);
    if (f.status === 'taken_down') throw new FundraiserError('This fundraiser was taken down by Anbarr Pay.', 409);
    const body = cleanText(req.body?.body, 1500, true);
    if (body.length < 5) throw new FundraiserError('Write a few words for your update.');
    const update = { id: deps.newId('FUP'), fundraiserId: f.id, body, createdAt: new Date().toISOString() };
    await db.insertFundraiserUpdate(update);
    res.status(201).json({ update: { id: update.id, body: update.body, createdAt: update.createdAt } });
  }));

  /**
   * Moves held donations to the organiser: into their wallet, or with `phone` on through the wallet
   * to that Orange Money or Afrimoney number. The phone step is the ordinary cash-out, so if it is
   * refused the money stays in the wallet.
   */
  router.post('/:id/withdraw', deps.walletSensitiveLimiter, requireAuth, deps.idemp('fundraiser:withdraw'), run(async (req, res) => {
    const { user, f } = await ownFundraiser(req, res);
    const amount = parseAmount(req.body?.amount, MAX_GOAL);
    if (amount === null) throw new FundraiserError('Enter an amount to withdraw.');
    if (f.status === 'taken_down') {
      throw new FundraiserError('Withdrawals are stopped while Anbarr Pay reviews this fundraiser. Contact support.', 409);
    }
    const phoneDigits = String(req.body?.phone ?? '').replace(/\D/g, '');
    const payPhone = phoneDigits
      ? {
          ...deps.mobileMoney.checkPayoutPhone(user, { channel: req.body?.channel, phone: req.body.phone }),
          ...phonePayout(amount),
          key: `fundraiser:${deps.mobileMoney.idempotencyKeyFrom(req.headers['idempotency-key'])}`,
        }
      : null;
    if (payPhone) {
      // Said before anything moves, rather than after the money is already in the wallet.
      const limits = await deps.checkOutflowLimits(user, amount);
      if (limits.ok === false) throw new FundraiserError(limits.error, 403);
    }
    // The PIN approves this fundraiser, this amount and, for a phone, this number.
    const sca = await deps.consumeAndVerifySca(
      user.id,
      sanitizeText(req.body?.scaToken, 128),
      'withdraw',
      `fundraiser:${f.id.toLowerCase()}${payPhone ? `:${phoneDigits}` : ''}`,
      toMinor(amount),
    );
    if (sca.ok === false) throw new FundraiserError(sca.error, 403);

    const result = await db.runInTransaction(async () => {
      const lockedUsers = await db.getUsersByIdsForUpdate([user.id]);
      const organiser = lockedUsers.get(user.id)!;
      const fresh = (await db.getFundraiserById(f.id, { forUpdate: true }))!;
      if (fresh.status === 'taken_down') {
        throw new FundraiserError('Withdrawals are stopped while Anbarr Pay reviews this fundraiser. Contact support.', 409);
      }
      if (toMinor(amount) > toMinor(fresh.balance)) {
        throw new FundraiserError(`You can withdraw up to ${money(fresh.balance)}.`);
      }
      const tier = organiser.kycTier === 'verified' ? 'verified' : 'standard';
      const limits = KYC_TIER_LIMITS[tier];
      const approveId = tier === 'standard' ? ' Get your ID approved in Services, Bank & ID, to withdraw more.' : '';
      if (amount > limits.perTransactionMax) {
        throw new FundraiserError(`You can withdraw up to ${money(limits.perTransactionMax)} at a time.${approveId}`, 403);
      }
      const today = await db.getFundraiserPayoutsSince(organiser.id, new Date(Date.now() - DAY_MS).toISOString());
      if (toMinor(today) + toMinor(amount) > toMinor(limits.dailyOutflowMax)) {
        const left = Math.max(0, fromMinor(toMinor(limits.dailyOutflowMax) - toMinor(today)));
        throw new FundraiserError(`You can withdraw ${money(left)} more today.${approveId}`, 403);
      }
      const cap = deps.checkBalanceCap(organiser, amount);
      if (cap.ok === false) throw new FundraiserError(cap.error);

      organiser.balance = fromMinor(toMinor(organiser.balance) + toMinor(amount));
      fresh.balance = fromMinor(toMinor(fresh.balance) - toMinor(amount));
      fresh.withdrawnAmount = fromMinor(toMinor(fresh.withdrawnAmount) + toMinor(amount));
      fresh.updatedAt = new Date().toISOString();
      const tx: StoredTransaction = {
        id: deps.newId('TXN'),
        userId: organiser.id,
        type: 'fundraiser_payout',
        status: 'completed',
        amount,
        fee: 0,
        direction: 'credit',
        channel: 'anbarr',
        counterpartyName: fresh.title.slice(0, 80),
        note: `Withdrawn from your fundraiser ${fresh.id}`,
        orderId: fresh.id,
        createdAt: fresh.updatedAt,
        balanceAfter: organiser.balance,
      };
      await db.updateUser(organiser);
      await db.updateFundraiser(fresh);
      await db.insertTransaction(tx);
      return { tx, fresh, organiser };
    });

    let movement: ReturnType<typeof publicMovement> | undefined;
    let phoneError: string | undefined;
    if (payPhone) {
      try {
        movement = publicMovement(await deps.mobileMoney.startWithdrawal(result.organiser, {
          channel: payPhone.network,
          phone: payPhone.phone,
          amount: payPhone.received,
          fee: payPhone.fee,
          idempotencyKey: payPhone.key,
        }));
      } catch (err) {
        // The first half is done and stays done, so this is not an error: say where the money is.
        if (!(err instanceof MobileMoneyError)) console.error('[fundraisers] payout to phone failed:', err);
        phoneError = err instanceof MobileMoneyError ? err.message : 'We could not confirm the payment to your phone. Check your transactions before you try again.';
      }
    }
    res.status(201).json({
      transaction: result.tx,
      campaign: toPublicCampaign(result.fresh, user.id),
      ...(payPhone ? { movement, phoneError } : {}),
      snapshot: await deps.buildSnapshot((await db.getUserById(user.id)) ?? result.organiser),
    });
  }));

  // ---------------- giving ----------------

  /** A donation from the donor's own wallet. */
  router.post('/:id/contribute', deps.walletSensitiveLimiter, requireAuth, deps.idemp('fundraiser:contribute'), run(async (req, res) => {
    const donor = res.locals.user as StoredUser;
    const id = fundraiserIdFrom(req.params.id);
    const amount = parseAmount(req.body?.amount, MAX_GOAL);
    const message = cleanText(req.body?.message, 140) || undefined;
    const isAnonymous = Boolean(req.body?.isAnonymous);
    if (amount === null || amount < MIN_DONATION) throw new FundraiserError(`Give at least SLE ${MIN_DONATION}.`);

    const found = await db.getFundraiserById(id);
    if (!found || (!isPublic(found) && found.status !== 'paused')) throw new FundraiserError('This fundraiser was not found.', 404);
    if (found.organiserId === donor.id) throw new FundraiserError('You cannot give to your own fundraiser.');
    if (!acceptsDonations(found)) throw new FundraiserError('This fundraiser is not taking donations right now.');

    const sca = await deps.consumeAndVerifySca(donor.id, sanitizeText(req.body?.scaToken, 128), 'transfer', id.toLowerCase(), toMinor(amount));
    if (sca.ok === false) throw new FundraiserError(sca.error, 403);

    const result = await db.runInTransaction(async () => {
      const lockedUsers = await db.getUsersByIdsForUpdate([donor.id]);
      const fresh = lockedUsers.get(donor.id)!;
      const f = (await db.getFundraiserById(id, { forUpdate: true }))!;
      if (!acceptsDonations(f)) throw new FundraiserError('This fundraiser is not taking donations right now.');
      const limits = await deps.checkOutflowLimits(fresh, amount);
      if (limits.ok === false) throw new FundraiserError(limits.error);
      if (toMinor(fresh.balance) < toMinor(amount)) {
        throw new FundraiserError(`Not enough money in your wallet. You have ${money(fresh.balance)}.`);
      }
      const at = new Date().toISOString();
      fresh.balance = fromMinor(toMinor(fresh.balance) - toMinor(amount));
      f.raisedAmount = fromMinor(toMinor(f.raisedAmount) + toMinor(amount));
      f.balance = fromMinor(toMinor(f.balance) + toMinor(amount));
      f.donationCount += 1;
      f.updatedAt = at;
      const tx: StoredTransaction = {
        id: deps.newId('TXN'),
        userId: fresh.id,
        type: 'fundraiser_contribution',
        status: 'completed',
        amount,
        fee: 0,
        direction: 'debit',
        channel: 'anbarr',
        counterpartyName: f.title.slice(0, 80),
        counterpartyHandle: '@' + f.organiserHandle,
        note: message ? `Donation · ${message}` : 'Donation to a fundraiser',
        orderId: f.id,
        createdAt: at,
        balanceAfter: fresh.balance,
      };
      const donation: StoredFundraiserDonation = {
        id: deps.newId('DON'),
        fundraiserId: f.id,
        donorUserId: fresh.id,
        donorName: fresh.name,
        donorHandle: '@' + fresh.handle,
        isAnonymous,
        message,
        amount,
        channel: 'anbarr',
        status: 'completed',
        transactionId: tx.id,
        createdAt: at,
      };
      await db.updateUser(fresh);
      await db.updateFundraiser(f);
      await db.insertTransaction(tx);
      await db.insertFundraiserDonation(donation);
      return { tx, f, donation, fresh };
    });
    res.status(201).json({
      transaction: result.tx,
      campaign: toPublicCampaign(result.f, donor.id),
      contribution: { ...toPublicContribution(result.donation), donorName: result.donation.donorName, donorHandle: result.donation.donorHandle },
      snapshot: await deps.buildSnapshot(result.fresh),
    });
  }));

  /** A donation from an Orange Money or Afrimoney phone. No Anbarr Pay account needed. */
  router.post('/:id/donate', donateLimiter, run(async (req, res) => {
    const viewer = await deps.getSessionUser(req);
    const f = await visibleFundraiser(req, viewer);
    const organiser = await db.getUserById(f.organiserId);
    if (!organiser) throw new FundraiserError('This fundraiser was not found.', 404);
    if (!deps.phoneGivingFor(organiser)) {
      throw new FundraiserError('Giving with Orange Money or Afrimoney is not available right now.', 503);
    }
    if (viewer?.id === f.organiserId) throw new FundraiserError('You cannot give to your own fundraiser.');
    if (!acceptsDonations(f)) throw new FundraiserError('This fundraiser is not taking donations right now.');
    // A phone has no account limits of its own, so a single gift follows the standard limit.
    const max = KYC_TIER_LIMITS.standard.perTransactionMax;
    const amount = parseAmount(req.body?.amount, max);
    if (amount === null || amount < MIN_DONATION) {
      throw new FundraiserError(`Give between SLE ${MIN_DONATION} and ${money(max)} at a time.`);
    }
    const isAnonymous = Boolean(req.body?.isAnonymous);
    const typedName = cleanText(req.body?.donorName, 60);
    try {
      const key = deps.mobileMoney.idempotencyKeyFrom(req.headers['idempotency-key']);
      const movement = await deps.mobileMoney.startFundraiserDonation(f, organiser, {
        channel: req.body?.channel,
        phone: req.body?.phone,
        amount,
        idempotencyKey: key,
        donor: {
          donorUserId: viewer?.id,
          donorName: viewer?.name ?? (typedName || 'A supporter'),
          donorHandle: viewer ? '@' + viewer.handle : undefined,
          isAnonymous,
          message: cleanText(req.body?.message, 140) || undefined,
        },
      });
      res.status(movement.status === 'failed' ? 502 : 202).json({ movement: publicMovement(movement) });
    } catch (err) {
      deps.sendMobileMoneyError(res, err);
    }
  }));

  /** Where a phone donation stands, for the page that waits for the donor to approve it. */
  router.get('/:id/donations/:movementId', run(async (req, res) => {
    let m = await db.getRailMovement(sanitizeText(req.params.movementId, 48).toUpperCase());
    if (!m || m.kind !== 'fundraiser_donation' || m.sessionId !== fundraiserIdFrom(req.params.id)) {
      throw new FundraiserError('Not found.', 404);
    }
    // The donor's phone may have paid while Monime's webhook never came: ask, at most every 15 seconds.
    if (m.status === 'processing' && (await deps.mobileMoney.checkWaitingCollections({ only: m, budgetMs: 5_000 })) > 0) {
      m = (await db.getRailMovement(m.id)) ?? m;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ movement: publicMovement(m) });
  }));

  // ---------------- reports ----------------

  router.post('/:id/report', reportLimiter, run(async (req, res) => {
    const f = await db.getFundraiserById(fundraiserIdFrom(req.params.id));
    if (!f || f.status === 'taken_down') throw new FundraiserError('This fundraiser was not found.', 404);
    const reason = cleanText(req.body?.reason, 20);
    if (!REPORT_REASONS.has(reason)) throw new FundraiserError('Choose what is wrong with this fundraiser.');
    await db.insertFundraiserReport({
      id: deps.newId('FRP'),
      fundraiserId: f.id,
      reason,
      details: cleanText(req.body?.details, 600, true),
      status: 'open',
      createdAt: new Date().toISOString(),
    });
    await db.runInTransaction(async () => {
      const fresh = (await db.getFundraiserById(f.id, { forUpdate: true }))!;
      fresh.reportCount += 1;
      await db.updateFundraiser(fresh);
    });
    res.status(201).json({ ok: true });
  }));

  return router;
}

// ---------------- admin ----------------

/** What the admin console may do with fundraisers (server/admin.ts). */
export function fundraiserAdmin(db: AnbarrDatabase) {
  return {
    async list(filter: 'all' | 'reported' | 'taken_down') {
      const all = await db.listFundraisers({ limit: 200 });
      const shown = filter === 'reported' ? all.filter((f) => f.reportCount > 0) : filter === 'taken_down' ? all.filter((f) => f.status === 'taken_down') : all;
      return shown.map((f) => ({
        ...toPublicCampaign(f, f.organiserId),
        organiserId: f.organiserId,
        reportCount: f.reportCount,
      }));
    },
    async reports(fundraiserId: string) {
      return db.listFundraiserReports(fundraiserId, 50);
    },
    /** pause | take_down | restore. Returns false when there is no such fundraiser. */
    async setStatus(id: string, action: 'pause' | 'take_down' | 'restore', reason: string) {
      return db.runInTransaction(async () => {
        const f = await db.getFundraiserById(id, { forUpdate: true });
        if (!f) return false;
        if (action === 'pause') f.status = 'paused';
        if (action === 'take_down') {
          f.status = 'taken_down';
          f.takedownReason = reason;
        }
        if (action === 'restore') {
          f.status = 'paused';
          f.takedownReason = undefined;
        }
        f.updatedAt = new Date().toISOString();
        await db.updateFundraiser(f);
        if (action !== 'pause') await db.closeFundraiserReports(f.id);
        return true;
      });
    },
  };
}
