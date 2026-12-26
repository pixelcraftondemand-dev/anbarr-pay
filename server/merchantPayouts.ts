import {
  fromMinor,
  isClosedAccount,
  toMinor,
  type AnbarrDatabase,
  type MerchantPayoutFeeBearer,
  type StoredMerchantPayout,
  type StoredRailMovement,
  type StoredTransaction,
  type StoredUser,
  type WebhookEventType,
} from './db.ts';
import { MobileMoneyError, maskPhone, networkFor, sierraLeonePhone, type MobileMoney } from './mobileMoney.ts';
import { WalletLinkError, type WalletLinks } from './walletLinks.ts';

/**
 * Merchant payouts: a merchant (ABU Marketplace, for its sellers) pays someone out of its own
 * Anbarr Pay balance, through `POST /api/v1/payouts` with its secret key.
 *
 * To an Anbarr Pay wallet: one ledger transaction moves the money from the merchant to the
 * recipient (both rows locked), free, like any wallet-to-wallet transfer. The wallet is named by
 * an approved wallet link (`linkId`, server/walletLinks.ts), which its holder confirmed in the
 * app, or by an email or @handle. A phone number pays only when exactly one account has it.
 *
 * To an Orange Money or Afrimoney number: the payout rides on the same withdrawal path as a
 * customer's cash-out (server/mobileMoney.ts). The merchant is debited first; if the network
 * refuses, the money and the fee come back to the merchant. The cash-out fee (1%) applies, and
 * `feeBearer` says who pays it: `merchant` (default) adds it on top, so the recipient gets the
 * whole amount; `recipient` takes it out of the amount.
 *
 * Every payout needs an Idempotency-Key, so a retry after a lost answer is replayed, never paid
 * twice. A `reference` (for example ABU's withdrawal id) may be paid once: a second payout with
 * the same reference is refused unless the earlier one failed.
 *
 * Only merchants named in MERCHANT_PAYOUTS_ALLOWED may pay out. The merchant's KYC tier limits
 * (per transaction and per day) apply, plus MERCHANT_PAYOUT_MAX_SLE per payout and
 * MERCHANT_PAYOUT_DAILY_MAX_SLE per 24 hours. A wallet recipient's balance cap applies, and
 * mobile money keeps its allow-list (MONIME_ALLOWED_USERS) until it is opened to everyone.
 */

export const MERCHANT_PAYOUT_KEY_PREFIX = 'merchant-payout:';
export const DEFAULT_MAX_PER_PAYOUT_SLE = 50_000;
export const DEFAULT_DAILY_MAX_SLE = 500_000;
export const MIN_PAYOUT_SLE = 1;

export interface MerchantPayoutDeps {
  db: AnbarrDatabase;
  mobileMoney: Pick<MobileMoney, 'startWithdrawal'>;
  newId: (prefix: string) => string;
  /** The cash-out fee for an amount sent to a phone. */
  cashOutFee: (amount: number) => number;
  checkOutflowLimits: (user: StoredUser, amount: number) => Promise<{ ok: true } | { ok: false; error: string }>;
  checkBalanceCap: (user: StoredUser, amount: number) => { ok: true } | { ok: false; error: string };
  walletLinks: Pick<WalletLinks, 'accountForPayout' | 'soleAccount'>;
  isHeld: (userId: string) => Promise<boolean>;
  /** Merchants an admin turned on for payouts in the console (payout_merchants). */
  isPayoutMerchant?: (userId: string) => Promise<boolean>;
  recordSecurityEvent: (
    userId: string,
    eventType: 'merchant_payout',
    method: 'gateway',
    outcome: 'success' | 'blocked' | 'failure',
    detail: string,
  ) => Promise<void>;
  dispatchMerchantWebhookEvent: (
    merchantId: string,
    eventType: WebhookEventType,
    payload: Record<string, unknown>,
  ) => Promise<unknown>;
  env?: Record<string, string | undefined>;
}

export class PayoutError extends Error {
  constructor(message: string, public readonly status: number, public readonly payout?: StoredMerchantPayout) {
    super(message);
  }
}

export interface PayoutRequest {
  amount: number;
  destination:
    | { type: 'anbarr_wallet'; linkId?: string; account?: string }
    | { type: 'mobile_money'; phone: string; network?: string };
  feeBearer: MerchantPayoutFeeBearer;
  reference?: string;
  description?: string;
  recipientName?: string;
  metadata?: Record<string, string>;
}

const roundMoney = (n: number) => fromMinor(toMinor(n));

function clean(raw: unknown, max: number): string {
  return String(raw ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max);
}

function cleanMetadata(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 12)) {
    const key = clean(k, 40);
    if (key && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) out[key] = clean(String(v), 160);
  }
  return Object.keys(out).length ? out : undefined;
}

/** Reads a payout request body. Throws a PayoutError with words a developer can act on. */
export function parsePayoutRequest(body: unknown): PayoutRequest {
  const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const rawAmount = typeof input.amount === 'number' ? input.amount : Number(input.amount);
  if (!Number.isFinite(rawAmount) || rawAmount <= 0) throw new PayoutError('Enter a valid positive amount (SLE).', 400);
  const amount = roundMoney(rawAmount);
  if (amount < MIN_PAYOUT_SLE) throw new PayoutError(`The smallest payout is SLE ${MIN_PAYOUT_SLE}.`, 400);

  const dest = (input.destination && typeof input.destination === 'object' ? input.destination : {}) as Record<string, unknown>;
  const type = clean(dest.type, 20);
  let destination: PayoutRequest['destination'];
  if (type === 'anbarr_wallet') {
    const linkId = clean(dest.linkId, 48).toUpperCase();
    const account = clean(dest.account, 120);
    if (linkId) destination = { type, linkId };
    else if (account) destination = { type, account };
    else throw new PayoutError('destination.linkId (an approved wallet link) or destination.account is required.', 400);
  } else if (type === 'mobile_money') {
    const phone = clean(dest.phone, 20);
    if (!phone) throw new PayoutError('destination.phone is required for a mobile-money payout.', 400);
    destination = { type, phone, network: clean(dest.network, 20) || undefined };
  } else {
    throw new PayoutError('destination.type must be "anbarr_wallet" or "mobile_money".', 400);
  }

  const bearer = input.feeBearer === undefined || input.feeBearer === null ? 'merchant' : clean(input.feeBearer, 20);
  if (bearer !== 'merchant' && bearer !== 'recipient') {
    throw new PayoutError('feeBearer must be "merchant" or "recipient".', 400);
  }
  return {
    amount,
    destination,
    feeBearer: bearer,
    reference: clean(input.reference, 64) || undefined,
    description: clean(input.description, 120) || undefined,
    recipientName: clean(input.recipientName, 80) || undefined,
    metadata: cleanMetadata(input.metadata),
  };
}

/** What a payout costs: the recipient gets `amount`, the merchant is debited `debit`. */
export function payoutFee(
  type: PayoutRequest['destination']['type'],
  requested: number,
  feeBearer: MerchantPayoutFeeBearer,
  cashOutFee: (amount: number) => number,
): { amount: number; fee: number; debit: number } {
  if (type === 'anbarr_wallet') return { amount: requested, fee: 0, debit: requested };
  const fee = roundMoney(cashOutFee(requested));
  if (feeBearer === 'recipient') {
    const amount = fromMinor(toMinor(requested) - toMinor(fee));
    if (amount <= 0) throw new PayoutError('The amount is too small to cover the cash-out fee.', 400);
    return { amount, fee, debit: requested };
  }
  return { amount: requested, fee, debit: fromMinor(toMinor(requested) + toMinor(fee)) };
}

export function publicPayout(p: StoredMerchantPayout) {
  return {
    id: p.id,
    object: 'payout' as const,
    status: p.status,
    amount: p.amount,
    fee: p.fee,
    feeBearer: p.feeBearer,
    debit: p.debit,
    currency: 'SLE',
    destination: p.destination === 'anbarr_wallet'
      ? { type: p.destination, handle: p.recipientHandle ? '@' + p.recipientHandle : null, linkId: p.walletLinkId ?? null }
      : { type: p.destination, network: p.network ?? null, phone: p.phone ? maskPhone(p.phone) : null },
    reference: p.reference ?? null,
    description: p.description ?? null,
    metadata: p.metadata ?? null,
    failureReason: p.status === 'failed' ? p.failureReason ?? null : null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    completedAt: p.completedAt ?? null,
  };
}

function numberFromEnv(raw: string | undefined, fallback: number): number {
  const n = Number(String(raw ?? '').trim());
  return raw !== undefined && String(raw).trim() !== '' && Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Holds a sentinel through a rolled-back transaction: the key was already used. */
class KeyAlreadyUsed extends Error {}

export function createMerchantPayouts(deps: MerchantPayoutDeps) {
  const { db } = deps;
  const env = () => deps.env ?? process.env;
  const now = () => new Date().toISOString();

  function allowedMerchants(): Set<string> {
    return new Set(
      String(env().MERCHANT_PAYOUTS_ALLOWED || '')
        .split(',')
        .map((s) => s.trim().toLowerCase().replace(/^@+/, ''))
        .filter(Boolean),
    );
  }

  /**
   * Only merchants named in MERCHANT_PAYOUTS_ALLOWED (by account id, email or handle), or turned on
   * by an admin in the console, may pay out.
   */
  async function isAllowed(merchant: StoredUser): Promise<boolean> {
    const allowed = allowedMerchants();
    if ([merchant.id, merchant.email, merchant.handle].some((v) => v && allowed.has(v.toLowerCase()))) return true;
    if (!deps.isPayoutMerchant) return false;
    try {
      return await deps.isPayoutMerchant(merchant.id);
    } catch (err) {
      console.error('[payouts] could not read the payout list:', err instanceof Error ? err.message : err);
      return false;
    }
  }

  const limits = () => ({
    maxPerPayout: numberFromEnv(env().MERCHANT_PAYOUT_MAX_SLE, DEFAULT_MAX_PER_PAYOUT_SLE),
    dailyMax: numberFromEnv(env().MERCHANT_PAYOUT_DAILY_MAX_SLE, DEFAULT_DAILY_MAX_SLE),
  });

  /** Checks shared by both destinations, inside the transaction that holds the merchant's row. */
  async function checkMerchant(merchant: StoredUser, request: PayoutRequest, debit: number) {
    const { maxPerPayout, dailyMax } = limits();
    if (debit > maxPerPayout) {
      throw new PayoutError(`A single payout can be at most SLE ${maxPerPayout.toLocaleString('en-US')}.`, 400);
    }
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const used = await db.getMerchantPayoutTotalSince(merchant.id, since);
    if (toMinor(used) + toMinor(debit) > toMinor(dailyMax)) {
      throw new PayoutError(
        `This would pass the payout limit of SLE ${dailyMax.toLocaleString('en-US')} per 24 hours.`,
        403,
      );
    }
    if (request.reference) {
      const earlier = await db.listMerchantPayouts(merchant.id, { reference: request.reference, limit: 100 });
      if (earlier.some((p) => p.status !== 'failed')) {
        throw new PayoutError(`A payout with reference "${request.reference}" already exists.`, 409);
      }
    }
    const kyc = await deps.checkOutflowLimits(merchant, debit);
    if (kyc.ok === false) throw new PayoutError(kyc.error, 403);
    if (toMinor(merchant.balance) < toMinor(debit)) {
      throw new PayoutError(`Insufficient merchant balance. Need SLE ${debit.toFixed(2)}.`, 402);
    }
  }

  /** A replay must ask for the same payout; anything else is a client bug worth stopping. */
  function assertSameRequest(existing: StoredMerchantPayout, request: PayoutRequest) {
    const sameType = existing.destination === request.destination.type;
    const sameBearer = existing.feeBearer === request.feeBearer;
    const requested = existing.feeBearer === 'recipient' ? existing.debit : existing.amount;
    const linkId = request.destination.type === 'anbarr_wallet' ? request.destination.linkId : undefined;
    const sameLink = !linkId || existing.walletLinkId === linkId;
    if (!sameType || !sameBearer || !sameLink || toMinor(requested) !== toMinor(request.amount)) {
      throw new PayoutError('This Idempotency-Key was already used for a different payout.', 409);
    }
  }

  async function notify(p: StoredMerchantPayout) {
    const outcome = p.status === 'completed' ? 'success' : 'failure';
    await deps.recordSecurityEvent(p.merchantId, 'merchant_payout', 'gateway', outcome,
      `Payout ${p.id} of SLE ${p.amount.toFixed(2)} ${p.status}${p.reference ? ` (ref ${p.reference})` : ''}${p.failureReason ? `: ${p.failureReason}` : ''}`.slice(0, 500),
    ).catch(() => {});
    await deps.dispatchMerchantWebhookEvent(
      p.merchantId,
      p.status === 'completed' ? 'payout.completed' : 'payout.failed',
      publicPayout(p),
    ).catch(() => {});
  }

  // ---------------- to an Anbarr Pay wallet ----------------

  async function payWallet(merchant: StoredUser, request: PayoutRequest & { destination: { type: 'anbarr_wallet' } }, key: string) {
    const { linkId, account } = request.destination;
    let found: StoredUser | null;
    if (linkId) {
      try {
        found = (await deps.walletLinks.accountForPayout(merchant, linkId)).account;
      } catch (err) {
        if (err instanceof WalletLinkError) throw new PayoutError(err.message, err.status);
        throw err;
      }
    } else {
      // Several accounts can share a phone number; then nobody is paid.
      found = await deps.walletLinks.soleAccount(account!);
      if (!found || isClosedAccount(found)) {
        throw new PayoutError(
          'No single Anbarr Pay wallet matches that phone, email or handle. Pay through an approved wallet link (destination.linkId).',
          404,
        );
      }
    }
    if (found.id === merchant.id) throw new PayoutError('A merchant cannot pay out to its own wallet.', 400);
    if (await deps.isHeld(found.id)) throw new PayoutError('That wallet cannot receive payouts right now.', 409);

    const { amount, fee, debit } = payoutFee('anbarr_wallet', request.amount, request.feeBearer, deps.cashOutFee);
    try {
      return await db.runInTransaction(async () => {
        const locked = await db.getUsersByIdsForUpdate([merchant.id, found.id]);
        const payer = locked.get(merchant.id)!;
        const receiver = locked.get(found.id);
        if (!receiver) throw new PayoutError('No Anbarr Pay wallet matches that phone, email or handle.', 404);
        await checkMerchant(payer, request, debit);
        const cap = deps.checkBalanceCap(receiver, amount);
        if (cap.ok === false) throw new PayoutError(`The recipient's wallet cannot take this payout: ${cap.error}`, 409);

        const at = now();
        const payout: StoredMerchantPayout = {
          id: deps.newId('PO'),
          merchantId: payer.id,
          destination: 'anbarr_wallet',
          recipientUserId: receiver.id,
          recipientHandle: receiver.handle,
          walletLinkId: linkId,
          amount,
          fee,
          feeBearer: request.feeBearer,
          debit,
          status: 'completed',
          reference: request.reference,
          description: request.description,
          metadata: request.metadata,
          idempotencyKey: key,
          createdAt: at,
          updatedAt: at,
          completedAt: at,
        };
        if (!(await db.insertMerchantPayout(payout))) throw new KeyAlreadyUsed();
        const note = request.description || `Payout from ${payer.name}`;
        payer.balance = fromMinor(toMinor(payer.balance) - toMinor(debit));
        receiver.balance = fromMinor(toMinor(receiver.balance) + toMinor(amount));
        const payerTx: StoredTransaction = {
          id: deps.newId('TXN'),
          userId: payer.id,
          type: 'transfer_out',
          status: 'completed',
          amount,
          fee: 0,
          direction: 'debit',
          channel: 'anbarr',
          counterpartyName: request.recipientName || receiver.name,
          counterpartyHandle: '@' + receiver.handle,
          note: `Payout ${payout.id}${request.reference ? ` · ${request.reference}` : ''}`.slice(0, 200),
          createdAt: at,
          balanceAfter: payer.balance,
        };
        const receiverTx: StoredTransaction = {
          id: deps.newId('TXN'),
          userId: receiver.id,
          type: 'transfer_in',
          status: 'completed',
          amount,
          fee: 0,
          direction: 'credit',
          channel: 'anbarr',
          counterpartyName: payer.name,
          counterpartyHandle: '@' + payer.handle,
          note: note.slice(0, 200),
          createdAt: at,
          balanceAfter: receiver.balance,
        };
        payout.transactionId = payerTx.id;
        await db.updateUser(payer);
        await db.updateUser(receiver);
        await db.insertTransaction(payerTx);
        await db.insertTransaction(receiverTx);
        await db.updateMerchantPayout(payout);
        return { payout, created: true };
      });
    } catch (err) {
      if (err instanceof KeyAlreadyUsed) return { payout: (await db.getMerchantPayoutByKey(merchant.id, key))!, created: false };
      throw err;
    }
  }

  // ---------------- to an Orange Money or Afrimoney number ----------------

  async function payPhone(merchant: StoredUser, request: PayoutRequest & { destination: { type: 'mobile_money' } }, key: string) {
    let phone: string;
    let network: string;
    try {
      phone = sierraLeonePhone(request.destination.phone);
      network = networkFor(request.destination.network, phone);
    } catch (err) {
      if (err instanceof MobileMoneyError) throw new PayoutError(err.message, err.status);
      throw err;
    }
    const { amount, fee, debit } = payoutFee('mobile_money', request.amount, request.feeBearer, deps.cashOutFee);

    // Claim the key (and the reference) first, under the merchant's row lock.
    let payout: StoredMerchantPayout;
    try {
      payout = await db.runInTransaction(async () => {
        const payer = (await db.getUserById(merchant.id, { forUpdate: true }))!;
        await checkMerchant(payer, request, debit);
        const at = now();
        const record: StoredMerchantPayout = {
          id: deps.newId('PO'),
          merchantId: payer.id,
          destination: 'mobile_money',
          network,
          phone,
          amount,
          fee,
          feeBearer: request.feeBearer,
          debit,
          status: 'pending',
          reference: request.reference,
          description: request.description,
          metadata: request.metadata,
          idempotencyKey: key,
          createdAt: at,
          updatedAt: at,
        };
        if (!(await db.insertMerchantPayout(record))) throw new KeyAlreadyUsed();
        return record;
      });
    } catch (err) {
      if (err instanceof KeyAlreadyUsed) return { payout: (await db.getMerchantPayoutByKey(merchant.id, key))!, created: false };
      throw err;
    }

    try {
      const movement = await deps.mobileMoney.startWithdrawal(merchant, {
        channel: network,
        phone,
        amount,
        fee,
        idempotencyKey: MERCHANT_PAYOUT_KEY_PREFIX + payout.id,
        payment: {
          name: request.recipientName || maskPhone(phone),
          note: (request.description || `Payout ${payout.id}${request.reference ? ` · ${request.reference}` : ''}`).slice(0, 120),
        },
      });
      return { payout: (await applyMovement(payout.id, movement)) ?? payout, created: true };
    } catch (err) {
      // Nothing left the merchant's balance (startWithdrawal checks before it debits).
      const reason = err instanceof MobileMoneyError ? err.message : 'Mobile money is temporarily unavailable.';
      const failed = await markFailedIfNoMovement(payout, reason);
      if (err instanceof MobileMoneyError) throw new PayoutError(err.message, err.status, failed ?? undefined);
      throw err;
    }
  }

  /**
   * A payout whose withdrawal never started is marked failed. If a withdrawal does exist (the
   * merchant may have been debited before something else went wrong), it decides instead.
   */
  async function markFailedIfNoMovement(payout: StoredMerchantPayout, reason: string) {
    const movement = await db.getRailMovementByKey('withdrawal', payout.merchantId, MERCHANT_PAYOUT_KEY_PREFIX + payout.id);
    if (movement) return applyMovement(payout.id, movement);
    const res = await db.runInTransaction(async () => {
      const p = await db.getMerchantPayout(payout.id, { forUpdate: true });
      if (!p || p.status !== 'pending' || p.railMovementId) return { p, changed: false };
      p.status = 'failed';
      p.failureReason = reason;
      p.updatedAt = now();
      await db.updateMerchantPayout(p);
      return { p, changed: true };
    });
    if (res.changed && res.p) await notify(res.p);
    return res.p;
  }

  /**
   * Brings a mobile-money payout in line with its withdrawal movement. Called when the payout is
   * sent and again whenever the rail settles the movement; the webhook goes out once, on the
   * change to a final status.
   */
  async function applyMovement(payoutId: string, m: StoredRailMovement): Promise<StoredMerchantPayout | null> {
    const res = await db.runInTransaction(async () => {
      const p = await db.getMerchantPayout(payoutId, { forUpdate: true });
      if (!p) return { p: null, changed: false };
      p.railMovementId = m.id;
      p.transactionId = m.transactionId ?? p.transactionId;
      let changed = false;
      if (p.status === 'pending' || p.status === 'processing') {
        const at = now();
        if (m.status === 'completed') {
          p.status = 'completed';
          p.completedAt = at;
          changed = true;
        } else if (m.status === 'failed') {
          p.status = 'failed';
          p.failureReason = m.failureReason || 'The mobile-money network refused the payout.';
          changed = true;
        } else {
          p.status = 'processing';
        }
        p.updatedAt = at;
      }
      await db.updateMerchantPayout(p);
      return { p, changed };
    });
    if (res.changed && res.p) await notify(res.p);
    return res.p;
  }

  /** Hook for server/mobileMoney.ts: a withdrawal settled; if it carries a payout, update it. */
  async function onWithdrawalSettled(m: StoredRailMovement): Promise<void> {
    if (m.kind !== 'withdrawal' || !m.idempotencyKey.startsWith(MERCHANT_PAYOUT_KEY_PREFIX)) return;
    const payoutId = m.idempotencyKey.slice(MERCHANT_PAYOUT_KEY_PREFIX.length);
    const p = await db.getMerchantPayout(payoutId);
    if (!p || p.merchantId !== m.userId) return;
    await applyMovement(payoutId, m);
  }

  // ---------------- entry points ----------------

  async function createPayout(merchant: StoredUser, body: unknown, idempotencyKey: string) {
    if (!(await isAllowed(merchant))) {
      await deps.recordSecurityEvent(merchant.id, 'merchant_payout', 'gateway', 'blocked',
        'Payout refused: merchant not enabled for payouts').catch(() => {});
      throw new PayoutError('Payouts are not enabled for this merchant account. Contact Anbarr Pay to turn them on.', 403);
    }
    const request = parsePayoutRequest(body);
    const existing = await db.getMerchantPayoutByKey(merchant.id, idempotencyKey);
    if (existing) {
      assertSameRequest(existing, request);
      return { payout: existing, created: false };
    }
    const result = request.destination.type === 'anbarr_wallet'
      ? await payWallet(merchant, request as PayoutRequest & { destination: { type: 'anbarr_wallet' } }, idempotencyKey)
      : await payPhone(merchant, request as PayoutRequest & { destination: { type: 'mobile_money' } }, idempotencyKey);
    if (!result.created) {
      assertSameRequest(result.payout, request);
      return result;
    }
    if (result.payout.destination === 'anbarr_wallet') await notify(result.payout);
    return result;
  }

  /** A payout left pending for over two minutes (its request stopped half way) is settled now. */
  async function reconcile(p: StoredMerchantPayout): Promise<StoredMerchantPayout> {
    if (p.status !== 'pending' || Date.now() - Date.parse(p.createdAt) < 2 * 60_000) return p;
    return (await markFailedIfNoMovement(p, 'The payout was not sent. Nothing was taken from the balance.')) ?? p;
  }

  async function getPayout(merchant: StoredUser, id: string) {
    const p = await db.getMerchantPayout(id);
    return p && p.merchantId === merchant.id ? reconcile(p) : null;
  }

  async function listPayouts(merchant: StoredUser, opts: { reference?: string; status?: string; limit?: number; offset?: number }) {
    const list = await db.listMerchantPayouts(merchant.id, opts);
    return Promise.all(list.map(reconcile));
  }

  function quote(body: { amount?: unknown; destination?: unknown; feeBearer?: unknown }) {
    const type = body.destination === 'anbarr_wallet' ? 'anbarr_wallet' : body.destination === 'mobile_money' ? 'mobile_money' : null;
    if (!type) throw new PayoutError('destination must be "anbarr_wallet" or "mobile_money".', 400);
    const request = parsePayoutRequest({
      amount: body.amount,
      feeBearer: body.feeBearer,
      destination: type === 'anbarr_wallet' ? { type, account: 'quote' } : { type, phone: 'quote' },
    });
    return { ...payoutFee(type, request.amount, request.feeBearer, deps.cashOutFee), feeBearer: request.feeBearer, currency: 'SLE' };
  }

  return { createPayout, getPayout, listPayouts, quote, onWithdrawalSettled, isAllowed, limits };
}

export type MerchantPayouts = ReturnType<typeof createMerchantPayouts>;
