import crypto from 'node:crypto';
import {
  fromMinor,
  toMinor,
  type AnbarrDatabase,
  type StoredCheckoutSession,
  type StoredFundraiser,
  type StoredFundraiserDonation,
  type StoredRailMovement,
  type StoredTransaction,
  type StoredUser,
  type WebhookEventType,
} from './db.ts';
import { cardTitle } from '../src/lib/bankCards.ts';
import { REFUND_HOLD_DAYS } from '../src/lib/refundHold.ts';
import { RailRefusedError, RailUnavailableError, type MobileMoneyRail, type Network } from './monime.ts';
import { networkFromStart } from '../src/lib/networks.ts';

/**
 * Money between Anbarr Pay and a mobile-money phone, through the configured rail (Monime).
 *
 * Deposit (phone → wallet): the rail collects with a USSD payment code; the wallet is credited
 * only when a VERIFIED rail webhook confirms the exact amount.
 *
 * Withdrawal (wallet → phone): the wallet is debited FIRST (so nobody can withdraw money they do
 * not have), then the rail pays the phone. If the rail says the payout failed, the debit is
 * reversed. If the rail never answered, nothing is reversed (it may have paid): the sweep resends
 * with the SAME idempotency key, which the rail replays instead of paying twice.
 *
 * Checkout collection (a phone pays a merchant's checkout session, no Anbarr Pay account needed):
 * on confirmation the merchant is credited. With DealGuard (`escrow`) the whole amount is held in
 * the merchant's reserve until the merchant releases it; otherwise the usual 15% refund reserve.
 *
 * Refund payout: a refund of a mobile-money payment is paid back to the phone that paid.
 *
 * Fundraiser donation (anyone with a phone, no Anbarr Pay account needed): on confirmation the
 * amount is added to the fundraiser's held balance, which only its organiser can withdraw.
 */

export interface MobileMoneyDeps {
  db: AnbarrDatabase;
  rail: MobileMoneyRail | null;
  reserveBps: number;
  /** False while the rail only simulates money and this account is not a named tester. */
  mayUse?: (user: StoredUser | null | undefined) => boolean;
  newId: (prefix: string) => string;
  recordSecurityEvent: (
    userId: string,
    eventType: 'mobile_money_deposit' | 'mobile_money_withdrawal' | 'escrow_released' | 'gateway_payment',
    method: 'system',
    outcome: 'success' | 'blocked',
    detail: string,
  ) => Promise<void>;
  checkOutflowLimits: (user: StoredUser, amount: number) => Promise<{ ok: true } | { ok: false; error: string }>;
  checkBalanceCap: (user: StoredUser, amount: number) => { ok: true } | { ok: false; error: string };
  dispatchMerchantWebhookEvent: (
    merchantId: string,
    eventType: WebhookEventType,
    payload: Record<string, unknown>,
    sessionId?: string,
  ) => Promise<unknown>;
  /** Told once whenever a withdrawal reaches its final status (merchant payouts ride on these). */
  onWithdrawalSettled?: (m: StoredRailMovement) => Promise<void>;
}

export class MobileMoneyError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

const SUCCESS = new Set(['completed', 'success', 'succeeded', 'paid']);
const FAILURE = new Set(['failed', 'expired', 'cancelled', 'canceled', 'declined', 'rejected']);

/** "+23276123456", "076123456", "76123456" → "+23276123456". */
export function sierraLeonePhone(raw: unknown): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.startsWith('232') && digits.length === 11) return '+' + digits;
  if (digits.startsWith('0') && digits.length === 9) return '+232' + digits.slice(1);
  if (digits.length === 8) return '+232' + digits;
  throw new MobileMoneyError('Enter a Sierra Leone mobile number, e.g. 076 123456.', 400);
}

/** The phone number on an account: a local number in any spelling, or a foreign one written with "+". */
export function accountPhone(raw: unknown): string | null {
  try {
    return sierraLeonePhone(raw);
  } catch {
    const text = String(raw ?? '').trim();
    const digits = text.replace(/\D/g, '');
    return text.startsWith('+') && !digits.startsWith('232') && digits.length >= 8 && digits.length <= 15
      ? '+' + digits
      : null;
  }
}

/**
 * The network is read from the number; the caller's channel ('orange', 'africell') only counts for
 * a prefix we do not know. So money never goes to Afrimoney for an Orange number, or the reverse.
 */
export function networkFor(channel: unknown, phoneE164: string): Network {
  const known = networkFromStart(phoneE164);
  if (known === 'orange' || known === 'africell') return known;
  if (known) throw new MobileMoneyError('QMoney numbers are not supported yet. Use an Orange Money or Afrimoney number.', 400);
  const c = String(channel ?? '').trim().toLowerCase().replace('_money', '').replace('afrimoney', 'africell');
  if (c === 'orange' || c === 'africell') return c;
  throw new MobileMoneyError('That number is not on Orange Money or Afrimoney. Choose the network.', 400);
}

export function maskPhone(e164: string): string {
  return e164.length > 6 ? `${e164.slice(0, 6)}•••${e164.slice(-3)}` : e164;
}

/** A wallet top-up whose code any Orange Money or Afrimoney number may pay; set once Monime says who paid. */
export const OPEN_NETWORK = 'mobile_money';

/** A wallet top-up paid with a Visa or Mastercard on the rail's own page (server/bankCards.ts). */
export const CARD_NETWORK = 'card';

/** How long the rail's payment codes last, for the countdown on the code screen. */
let codeTtlMs = 10 * 60_000;

export function publicMovement(m: StoredRailMovement) {
  const waitingOnPhone = m.status === 'processing' && m.kind !== 'withdrawal' && m.kind !== 'refund_payout';
  return {
    id: m.id,
    kind: m.kind,
    status: m.status,
    amount: m.amount,
    fee: m.fee,
    currency: 'SLE',
    network: m.network,
    phone: maskPhone(m.phone),
    payerInstruction: m.status === 'processing' && m.kind !== 'withdrawal' ? m.payerInstruction ?? null : null,
    codeExpiresAt: waitingOnPhone ? new Date(Date.parse(m.createdAt) + codeTtlMs).toISOString() : null,
    failureReason: m.status === 'failed' ? m.failureReason ?? null : null,
    transactionId: m.transactionId ?? null,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
}

export function createMobileMoney(deps: MobileMoneyDeps) {
  const { db } = deps;
  if (deps.rail?.codeTtlMs) codeTtlMs = deps.rail.codeTtlMs;
  const now = () => new Date().toISOString();

  function requireRail(network: Network, user: StoredUser | null | undefined): MobileMoneyRail {
    if (!deps.rail || (deps.mayUse && !deps.mayUse(user))) {
      throw new MobileMoneyError('Mobile money is not connected yet. Please try again later.', 503);
    }
    if (!deps.rail.networks().includes(network)) {
      throw new MobileMoneyError(`${network === 'orange' ? 'Orange Money' : 'Afrimoney'} is not available right now.`, 409);
    }
    return deps.rail;
  }

  function movement(partial: Omit<StoredRailMovement, 'createdAt' | 'updatedAt' | 'attempt' | 'status'> & {
    status?: StoredRailMovement['status'];
  }): StoredRailMovement {
    const at = now();
    return { attempt: 1, status: 'pending', ...partial, createdAt: at, updatedAt: at };
  }

  // ---------------- deposit ----------------

  /**
   * With a phone, the code is locked to that number and its network. Without one (the Add Money
   * screen), any Orange Money or Afrimoney number may pay it, and the network is filled in from
   * Monime's `payment_code.processed`.
   */
  /** Keeps the network's real reason with the account (people see only the plain message). */
  async function noteRailRefusal(m: { id: string; userId?: string | null }, err: Error) {
    const owner = m.userId;
    if (!owner) return;
    await deps.recordSecurityEvent(owner, 'mobile_money_deposit', 'system', 'blocked',
      `Rail refused ${m.id}: ${err.message}`.slice(0, 500)).catch(() => {});
  }

  async function startDeposit(user: StoredUser, input: { channel?: unknown; phone?: unknown; amount: number; idempotencyKey: string }) {
    const open = input.phone === undefined || input.phone === null || String(input.phone).trim() === '';
    const phone = open ? '' : sierraLeonePhone(input.phone);
    const network = open ? null : networkFor(input.channel, phone);
    if (!deps.rail || (deps.mayUse && !deps.mayUse(user))) {
      throw new MobileMoneyError('Mobile money is not connected yet. Please try again later.', 503);
    }
    const rail = network ? requireRail(network, user) : deps.rail;
    const replay = await db.getRailMovementByKey('deposit', user.id, input.idempotencyKey);
    if (replay) return replay;
    const cap = deps.checkBalanceCap(user, input.amount);
    if (cap.ok === false) throw new MobileMoneyError(cap.error, 400);

    const m = movement({
      id: deps.newId('DEP'),
      kind: 'deposit',
      userId: user.id,
      network: network ?? OPEN_NETWORK,
      phone,
      amount: input.amount,
      fee: 0,
      idempotencyKey: input.idempotencyKey,
    });
    if (!(await db.insertRailMovement(m))) {
      return (await db.getRailMovementByKey('deposit', user.id, input.idempotencyKey))!;
    }
    try {
      const collection = await rail.collect({
        reference: m.id,
        network: network ?? undefined,
        phoneE164: phone || undefined,
        amountMinor: toMinor(input.amount),
        currency: 'SLE',
        idempotencyKey: `deposit-${m.id}`,
        label: `Anbarr Pay top-up ${m.id}`,
      });
      Object.assign(m, { status: 'processing', providerRef: collection.providerRef, payerInstruction: collection.instruction, updatedAt: now() });
    } catch (err) {
      if (!(err instanceof RailUnavailableError)) throw err;
      Object.assign(m, { status: 'failed', failureReason: 'The mobile-money network did not accept the request. Try again.', updatedAt: now() });
      await noteRailRefusal(m, err);
    }
    await db.updateRailMovement(m);
    return m;
  }

  // ---------------- withdrawal ----------------

  /** Whether this number can be paid right now; throws the reason if not. Moves nothing. */
  function checkPayoutPhone(user: StoredUser, input: { channel?: unknown; phone: unknown }): { phone: string; network: Network } {
    const phone = sierraLeonePhone(input.phone);
    const network = networkFor(input.channel, phone);
    requireRail(network, user);
    return { phone, network };
  }

  async function startWithdrawal(user: StoredUser, input: {
    channel?: unknown; phone: unknown; amount: number; fee: number; idempotencyKey: string;
    /** Set when it is a payment to someone else (Send) rather than the user's own cash-out. */
    payment?: { name?: string; note?: string };
  }) {
    const phone = sierraLeonePhone(input.phone);
    const network = networkFor(input.channel, phone);
    requireRail(network, user);
    const replay = await db.getRailMovementByKey('withdrawal', user.id, input.idempotencyKey);
    if (replay) return replay;

    const totalMinor = toMinor(input.amount) + toMinor(input.fee);
    const m = await db.runInTransaction(async () => {
      const fresh = (await db.getUserById(user.id, { forUpdate: true }))!;
      const limits = await deps.checkOutflowLimits(fresh, fromMinor(totalMinor));
      if (limits.ok === false) throw new MobileMoneyError(limits.error, 400);
      if (toMinor(fresh.balance) < totalMinor) {
        throw new MobileMoneyError(
          `Insufficient balance. Need SLE ${fromMinor(totalMinor).toFixed(2)} including SLE ${input.fee.toFixed(2)} fee.`,
          400,
        );
      }
      const record = movement({
        id: deps.newId('WDR'),
        kind: 'withdrawal',
        userId: fresh.id,
        network,
        phone,
        amount: input.amount,
        fee: input.fee,
        status: 'processing',
        idempotencyKey: input.idempotencyKey,
      });
      if (!(await db.insertRailMovement(record))) return null;
      fresh.balance = fromMinor(toMinor(fresh.balance) - totalMinor);
      const tx: StoredTransaction = {
        id: deps.newId('TXN'),
        userId: fresh.id,
        type: input.payment ? 'transfer_out' : 'withdrawal',
        status: 'pending',
        amount: input.amount,
        fee: input.fee,
        direction: 'debit',
        channel: network,
        counterpartyName: input.payment?.name || maskPhone(phone),
        counterpartyHandle: input.payment ? maskPhone(phone) : undefined,
        note: input.payment?.note || `Payout to ${maskPhone(phone)} (${network === 'orange' ? 'Orange Money' : 'Afrimoney'})`,
        createdAt: now(),
        balanceAfter: fresh.balance,
      };
      record.transactionId = tx.id;
      await db.updateUser(fresh);
      await db.insertTransaction(tx);
      await db.updateRailMovement(record);
      return record;
    });
    if (!m) return (await db.getRailMovementByKey('withdrawal', user.id, input.idempotencyKey))!;
    await deps.recordSecurityEvent(user.id, 'mobile_money_withdrawal', 'system', 'success',
      `Withdrawal ${m.id} of SLE ${input.amount.toFixed(2)} to ${maskPhone(phone)}`).catch(() => {});
    await sendPayout(m, true);
    return (await db.getRailMovement(m.id))!;
  }

  /**
   * Asks the rail to pay; on no answer the movement stays processing for the sweep. A withdrawal
   * refused on its very first try moved nothing, so its money goes straight back. A refusal on a
   * later try proves nothing about an earlier one that got no answer, so that one stays put.
   */
  async function sendPayout(m: StoredRailMovement, firstTry = false): Promise<void> {
    if (!deps.rail) return;
    try {
      const result = await deps.rail.payout({
        reference: m.id,
        network: m.network as Network,
        phoneE164: m.phone,
        amountMinor: toMinor(m.amount),
        currency: 'SLE',
        idempotencyKey: `${m.kind}-${m.id}-${m.attempt}`,
      });
      // Only the reference and the time: the webhook or a status check may have settled this payout
      // while the call was in flight, and a full-row write would put its old status back.
      await db.setRailMovementProviderRef(m.id, result.providerRef, now());
      if (result.status !== 'processing') {
        await settlePayout(result.providerRef, result.status, result.failureReason);
      }
    } catch (err) {
      if (!(err instanceof RailUnavailableError)) throw err;
      if (firstTry && (m.kind === 'withdrawal' || m.kind === 'refund_payout') && err instanceof RailRefusedError) {
        console.error(`[mobile-money] payout ${m.id} refused on its first try: ${err.message}`);
        await applyPayoutOutcome(
          () => db.getRailMovement(m.id, { forUpdate: true }),
          'failed',
          m.kind === 'withdrawal'
            ? 'The mobile-money network did not accept this payment. Your money is back in your wallet.'
            : 'The mobile-money network did not accept this refund.',
        );
        return;
      }
      await db.touchRailMovement(m.id, now());
      console.warn(`[mobile-money] payout ${m.id} not sent yet: ${err.message}`);
    }
  }

  /** Applies a payout outcome. Returns false when the reference is not one of ours. */
  async function settlePayout(providerRef: string, status: 'completed' | 'failed', failureReason?: string): Promise<boolean> {
    return applyPayoutOutcome(() => db.getRailMovementByProviderRef(providerRef, { forUpdate: true }), status, failureReason);
  }

  async function applyPayoutOutcome(
    load: () => Promise<StoredRailMovement | null>,
    status: 'completed' | 'failed',
    failureReason?: string,
  ): Promise<boolean> {
    const result = await db.runInTransaction(async () => {
      const m = await load();
      if (!m || (m.kind !== 'withdrawal' && m.kind !== 'refund_payout')) return { found: false as const };
      if (m.status !== 'processing') return { found: true as const, changed: false, m };
      m.updatedAt = now();
      if (status === 'completed') {
        m.status = 'completed';
        if (m.kind === 'withdrawal' && m.transactionId) await db.updateTransactionStatus(m.transactionId, 'completed');
      } else {
        m.status = 'failed';
        m.failureReason = failureReason || 'The mobile-money network refused the payout.';
        if (m.kind === 'withdrawal' && m.userId) {
          // The phone was not paid: the money (and the fee) goes back to the wallet.
          const user = (await db.getUserById(m.userId, { forUpdate: true }))!;
          const backMinor = toMinor(m.amount) + toMinor(m.fee);
          user.balance = fromMinor(toMinor(user.balance) + backMinor);
          await db.updateUser(user);
          if (m.transactionId) await db.updateTransactionStatus(m.transactionId, 'failed');
          await db.insertTransaction({
            id: deps.newId('TXN'),
            userId: user.id,
            type: 'withdrawal',
            status: 'completed',
            amount: fromMinor(backMinor),
            fee: 0,
            direction: 'credit',
            channel: m.network as StoredTransaction['channel'],
            counterpartyName: 'Withdrawal reversed',
            note: `Payout ${m.id} failed: ${m.failureReason}`.slice(0, 200),
            createdAt: now(),
            balanceAfter: user.balance,
          });
        }
        if (m.kind === 'refund_payout' && m.userId && m.sessionId && !m.idempotencyKey.includes(':dup-')) {
          await holdFailedRefund(m);
        }
      }
      await db.updateRailMovement(m);
      return { found: true as const, changed: true, m };
    });
    if (!result.found) return false;
    if (result.changed && result.m.kind === 'withdrawal' && deps.onWithdrawalSettled) {
      await deps.onWithdrawalSettled(result.m).catch((err) =>
        console.error(`[mobile-money] could not update what rides on ${result.m.id}:`, err instanceof Error ? err.message : err));
    }
    if (result.changed && result.m.kind === 'refund_payout' && result.m.sessionId && result.m.userId) {
      await deps.dispatchMerchantWebhookEvent(
        result.m.userId,
        status === 'completed' ? 'refund.payout.completed' : 'refund.payout.failed',
        {
          sessionId: result.m.sessionId,
          payoutId: result.m.id,
          amount: result.m.amount,
          currency: 'SLE',
          phone: maskPhone(result.m.phone),
          failureReason: result.m.failureReason ?? null,
        },
        result.m.sessionId,
      ).catch(() => {});
    }
    return true;
  }

  /**
   * A shop's refund that never reached the phone: the money left the shop's wallet but the customer
   * has nothing, so it is held again on the checkout (the shop's reserve), the checkout can be
   * refunded again, and the guard raises an alert. Runs inside applyPayoutOutcome's transaction,
   * after the movement's lock (the same order as a refund: checkout, then wallet).
   */
  async function holdFailedRefund(m: StoredRailMovement): Promise<void> {
    const session = await db.getCheckoutSessionById(m.sessionId!, { forUpdate: true });
    const merchant = await db.getUserById(m.userId!, { forUpdate: true });
    if (!session || !merchant) return;
    const amountMinor = toMinor(m.amount);
    merchant.reservedBalance = fromMinor(toMinor(merchant.reservedBalance) + amountMinor);
    session.reservedAmount = fromMinor(toMinor(session.reservedAmount || 0) + amountMinor);
    session.refundedAmount = fromMinor(Math.max(0, toMinor(session.refundedAmount || 0) - amountMinor));
    if (session.status === 'refunded') session.status = 'paid';
    if (session.escrow && session.escrowStatus === 'refunded') session.escrowStatus = 'held';
    await db.updateUser(merchant);
    await db.updateCheckoutSession(session);
    await db.insertTransaction({
      id: deps.newId('TXN'),
      userId: merchant.id,
      type: 'gateway_checkout',
      status: 'completed',
      amount: m.amount,
      fee: 0,
      direction: 'credit',
      channel: 'anbarr',
      counterpartyName: maskPhone(m.phone),
      note: `Refund to ${maskPhone(m.phone)} failed, held again · ${session.title}`.slice(0, 200),
      orderId: session.id,
      createdAt: now(),
      balanceAfter: merchant.balance,
    });
  }

  // ---------------- checkout session paid by mobile money ----------------

  async function startSessionCollection(merchantId: string, sessionId: string, input: {
    channel?: unknown; phone: unknown; idempotencyKey: string;
  }) {
    const phone = sierraLeonePhone(input.phone);
    const network = networkFor(input.channel, phone);
    const rail = requireRail(network, await db.getUserById(merchantId));
    const session = await db.getCheckoutSessionById(sessionId);
    if (!session || session.merchantId !== merchantId) throw new MobileMoneyError('Checkout session not found.', 404);
    const key = `${sessionId}:${input.idempotencyKey}`;
    const replay = await db.getRailMovementByKey('checkout_collection', merchantId, key);
    if (replay) return { movement: replay, session };
    if (session.status !== 'open') throw new MobileMoneyError(`Checkout session is already ${session.status}.`, 409);
    if (Date.now() > Date.parse(session.expiresAt)) throw new MobileMoneyError('Checkout session expired.', 409);
    const pending = (await db.listRailMovementsForSession(sessionId)).find(
      (m) => m.kind === 'checkout_collection' && m.status === 'processing',
    );
    if (pending && (pending.phone !== phone || pending.network !== network)) {
      throw new MobileMoneyError('A payment for this checkout is still waiting on a phone. Wait for it to finish or expire.', 409);
    }
    if (pending) return { movement: pending, session };

    const m = movement({
      id: deps.newId('COL'),
      kind: 'checkout_collection',
      userId: merchantId,
      sessionId,
      network,
      phone,
      amount: session.amount,
      fee: 0,
      idempotencyKey: key,
    });
    if (!(await db.insertRailMovement(m))) {
      return { movement: (await db.getRailMovementByKey('checkout_collection', merchantId, key))!, session };
    }
    try {
      const collection = await rail.collect({
        reference: m.id,
        network,
        phoneE164: phone,
        amountMinor: toMinor(session.amount),
        currency: 'SLE',
        idempotencyKey: `collect-${m.id}`,
        label: `${session.merchantName}: ${session.title}`,
      });
      Object.assign(m, { status: 'processing', providerRef: collection.providerRef, payerInstruction: collection.instruction, updatedAt: now() });
    } catch (err) {
      if (!(err instanceof RailUnavailableError)) throw err;
      Object.assign(m, { status: 'failed', failureReason: 'The mobile-money network did not accept the request. Try again.', updatedAt: now() });
      await noteRailRefusal(m, err);
    }
    await db.updateRailMovement(m);
    return { movement: m, session };
  }

  // ---------------- fundraiser donation from a phone ----------------

  async function startFundraiserDonation(fundraiser: StoredFundraiser, organiser: StoredUser, input: {
    channel?: unknown;
    phone: unknown;
    amount: number;
    idempotencyKey: string;
    donor: Pick<StoredFundraiserDonation, 'donorUserId' | 'donorName' | 'donorHandle' | 'isAnonymous' | 'message'>;
  }) {
    const phone = sierraLeonePhone(input.phone);
    const network = networkFor(input.channel, phone);
    const rail = requireRail(network, organiser);
    const key = `${fundraiser.id}:${input.idempotencyKey}`;
    const replay = await db.getRailMovementByKey('fundraiser_donation', organiser.id, key);
    if (replay) return replay;

    const m = movement({
      id: deps.newId('FDN'),
      kind: 'fundraiser_donation',
      userId: organiser.id,
      sessionId: fundraiser.id,
      network,
      phone,
      amount: input.amount,
      fee: 0,
      idempotencyKey: key,
    });
    const inserted = await db.runInTransaction(async () => {
      if (!(await db.insertRailMovement(m))) return false;
      await db.insertFundraiserDonation({
        id: deps.newId('DON'),
        fundraiserId: fundraiser.id,
        ...input.donor,
        amount: input.amount,
        channel: network,
        status: 'pending',
        railMovementId: m.id,
        createdAt: m.createdAt,
      });
      return true;
    });
    if (!inserted) return (await db.getRailMovementByKey('fundraiser_donation', organiser.id, key))!;
    try {
      const collection = await rail.collect({
        reference: m.id,
        network,
        phoneE164: phone,
        amountMinor: toMinor(input.amount),
        currency: 'SLE',
        idempotencyKey: `donate-${m.id}`,
        label: `Donation: ${fundraiser.title}`.slice(0, 60),
      });
      Object.assign(m, { status: 'processing', providerRef: collection.providerRef, payerInstruction: collection.instruction, updatedAt: now() });
    } catch (err) {
      if (!(err instanceof RailUnavailableError)) throw err;
      Object.assign(m, { status: 'failed', failureReason: 'The mobile-money network did not accept the request. Try again.', updatedAt: now() });
      await noteRailRefusal(m, err);
      const donation = await db.getFundraiserDonationByMovement(m.id);
      if (donation) await db.updateFundraiserDonation({ ...donation, status: 'failed' });
    }
    await db.updateRailMovement(m);
    return m;
  }

  /**
   * Applies a VERIFIED collection callback (deposit or checkout). Throws when the outcome could
   * not be recorded, so the webhook asks the rail to redeliver.
   */
  /** `payment_code.processed`: record which network and number paid an open top-up code. */
  async function notePayer(providerRef: string, providerId: string, accountId: string) {
    const network = deps.rail?.networkForProvider?.(providerId) ?? null;
    return db.runInTransaction(async () => {
      const m = await db.getRailMovementByProviderRef(providerRef, { forUpdate: true });
      if (!m) return 'unknown_reference';
      if (m.network !== OPEN_NETWORK) return 'already_known';
      if (network) m.network = network;
      const phone = accountPhone(accountId.startsWith('+') ? accountId : `+${accountId.replace(/\D/g, '')}`);
      if (phone) m.phone = phone;
      m.updatedAt = now();
      await db.updateRailMovement(m);
      return network ? 'payer_noted' : 'payer_network_unknown';
    });
  }

  async function resolveCollection(providerRef: string, reportedStatus: string, amountMinor: number, currency: string, card?: { scheme: string; last4: string }) {
    const status = reportedStatus.trim().toLowerCase();
    const outcome = await db.runInTransaction(async () => {
      const m = await db.getRailMovementByProviderRef(providerRef, { forUpdate: true });
      if (!m || (m.kind !== 'deposit' && m.kind !== 'checkout_collection' && m.kind !== 'fundraiser_donation')) {
        return { result: 'unknown_reference' as const };
      }
      if (m.status !== 'processing') return { result: 'already_final' as const };
      m.updatedAt = now();
      if (FAILURE.has(status)) {
        m.status = 'failed';
        m.failureReason = m.network === CARD_NETWORK ? 'The card payment was not finished. Nothing was added.' : `The payment was not approved on the phone (${status}).`;
        await db.updateRailMovement(m);
        if (m.kind === 'fundraiser_donation') {
          const donation = await db.getFundraiserDonationByMovement(m.id);
          if (donation) await db.updateFundraiserDonation({ ...donation, status: 'failed' });
        }
        return { result: 'failed' as const, m };
      }
      if (!SUCCESS.has(status)) return { result: 'pending' as const };
      if (amountMinor !== toMinor(m.amount) || currency.toUpperCase() !== 'SLE') {
        m.failureReason = `rail_amount_mismatch: reported ${amountMinor} ${currency}`;
        await db.updateRailMovement(m);
        console.error(`[mobile-money] ${m.id} reported ${amountMinor} ${currency} for ${toMinor(m.amount)} SLE; not credited`);
        return { result: 'amount_mismatch' as const };
      }

      if (m.kind === 'deposit') {
        const user = (await db.getUserById(m.userId!, { forUpdate: true }))!;
        user.balance = fromMinor(toMinor(user.balance) + toMinor(m.amount));
        const tx: StoredTransaction = {
          id: deps.newId('TXN'),
          userId: user.id,
          type: 'deposit',
          status: 'completed',
          amount: m.amount,
          fee: 0,
          direction: 'credit',
          channel: (m.network === 'orange' || m.network === 'africell' || m.network === CARD_NETWORK ? m.network : OPEN_NETWORK) as StoredTransaction['channel'],
          counterpartyName: m.network === CARD_NETWORK ? (card ? cardTitle(card) : 'Bank card') : m.network === 'orange' ? 'Orange Money' : m.network === 'africell' ? 'Afrimoney' : 'Mobile money',
          note: m.network === CARD_NETWORK ? 'Added from your card' : m.phone ? `Top-up from ${maskPhone(m.phone)}` : 'Mobile money top-up',
          createdAt: now(),
          balanceAfter: user.balance,
        };
        m.status = 'completed';
        m.transactionId = tx.id;
        await db.updateUser(user);
        await db.insertTransaction(tx);
        await db.updateRailMovement(m);
        return { result: 'succeeded' as const, m };
      }

      if (m.kind === 'fundraiser_donation') {
        // The phone has paid: the money belongs to the fundraiser whatever its status is now.
        const fundraiser = (await db.getFundraiserById(m.sessionId!, { forUpdate: true }))!;
        const donation = (await db.getFundraiserDonationByMovement(m.id))!;
        fundraiser.raisedAmount = fromMinor(toMinor(fundraiser.raisedAmount) + toMinor(m.amount));
        fundraiser.balance = fromMinor(toMinor(fundraiser.balance) + toMinor(m.amount));
        fundraiser.donationCount += 1;
        fundraiser.updatedAt = now();
        donation.status = 'completed';
        m.status = 'completed';
        await db.updateFundraiser(fundraiser);
        await db.updateFundraiserDonation(donation);
        await db.updateRailMovement(m);
        return { result: 'succeeded' as const };
      }

      // checkout_collection
      const session = (await db.getCheckoutSessionById(m.sessionId!, { forUpdate: true }))!;
      if (session.status === 'paid' || session.status === 'refunded') {
        // Paid twice (another attempt landed first): this money goes back to the phone that paid it,
        // which may not be the one on the checkout (that one may have paid by wallet, or from another
        // phone). The refund payout is written here, in the same transaction, so a crash after the
        // commit cannot leave the money with nobody: the sweep sends it.
        m.status = 'completed';
        const canPay = Boolean(m.phone) && (m.network === 'orange' || m.network === 'africell');
        m.failureReason = canPay ? 'duplicate_payment_refunded' : 'duplicate_payment_needs_refund';
        await db.updateRailMovement(m);
        const refund = canPay
          ? await queueRefundPayout({
            merchantId: session.merchantId,
            sessionId: session.id,
            phone: m.phone,
            network: m.network,
            amount: m.amount,
            refundRef: `dup-${m.id}`,
          })
          : null;
        if (!canPay) console.error(`[mobile-money] ${m.id} paid checkout ${session.id} twice from an unknown phone; refund it by hand.`);
        return { result: 'duplicate' as const, m, session, refund };
      }
      const merchant = (await db.getUserById(session.merchantId, { forUpdate: true }))!;
      const amount = toMinor(session.amount);
      const holdMinor = session.escrow ? amount : Math.round((amount * deps.reserveBps) / 10_000);
      merchant.balance = fromMinor(toMinor(merchant.balance) + amount - holdMinor);
      merchant.reservedBalance = fromMinor(toMinor(merchant.reservedBalance) + holdMinor);
      const at = now();
      const merchantTx: StoredTransaction = {
        id: deps.newId('TXN'),
        userId: merchant.id,
        type: 'gateway_checkout',
        status: session.escrow ? 'in_escrow' : 'completed',
        amount: session.amount,
        fee: 0,
        direction: 'credit',
        channel: m.network as StoredTransaction['channel'],
        counterpartyName: maskPhone(m.phone),
        note: session.escrow
          ? `Gateway checkout · ${session.title} (on hold until the buyer receives it)`
          : `Gateway checkout · ${session.title} (SLE ${fromMinor(holdMinor).toFixed(2)} held ${REFUND_HOLD_DAYS} days for refunds)`,
        orderId: session.id,
        createdAt: at,
        balanceAfter: merchant.balance,
      };
      session.status = 'paid';
      session.reservedAmount = fromMinor(holdMinor);
      session.paidVia = 'mobile_money';
      session.payerPhone = m.phone;
      session.payerNetwork = m.network;
      session.transactionId = merchantTx.id;
      session.paidAt = at;
      if (session.escrow) session.escrowStatus = 'held';
      m.status = 'completed';
      m.transactionId = merchantTx.id;
      await db.updateUser(merchant);
      await db.insertTransaction(merchantTx);
      await db.updateCheckoutSession(session);
      await db.updateRailMovement(m);
      return { result: 'succeeded' as const, m, session };
    });

    if ('m' in outcome && outcome.m) {
      const m = outcome.m;
      if (m.kind === 'checkout_collection' && 'session' in outcome && outcome.session) {
        const s = outcome.session;
        if (outcome.result === 'succeeded') {
          await deps.dispatchMerchantWebhookEvent(s.merchantId, 'payment.succeeded', {
            sessionId: s.id,
            amount: s.amount,
            currency: 'SLE',
            merchantHandle: s.merchantHandle,
            payerHandle: null,
            paidVia: 'mobile_money',
            network: m.network,
            payerPhone: maskPhone(m.phone),
            transactionId: s.transactionId,
            reference: s.reference || null,
            customerEmail: s.customerEmail || null,
            metadata: s.metadata || null,
            escrow: Boolean(s.escrow),
            escrowStatus: s.escrowStatus ?? null,
            paidAt: s.paidAt,
          }, s.id).catch(() => {});
        } else if (outcome.result === 'duplicate' && 'refund' in outcome && outcome.refund) {
          await sendRefundPayout(outcome.refund);
        }
      } else if (m.kind === 'checkout_collection' && outcome.result === 'failed') {
        const s = await db.getCheckoutSessionById(m.sessionId!);
        if (s) {
          await deps.dispatchMerchantWebhookEvent(s.merchantId, 'payment.failed', {
            sessionId: s.id,
            reference: s.reference || null,
            reason: m.failureReason,
          }, s.id).catch(() => {});
        }
      } else if (m.kind === 'deposit' && outcome.result === 'succeeded') {
        await deps.recordSecurityEvent(m.userId!, 'mobile_money_deposit', 'system', 'success',
          `Top-up ${m.id} of SLE ${m.amount.toFixed(2)} from ${m.network === CARD_NETWORK ? (card ? cardTitle(card) : 'a card') : maskPhone(m.phone)}`).catch(() => {});
      }
    }
    return outcome.result;
  }

  // ---------------- DealGuard release ----------------

  async function releaseEscrow(merchantId: string, sessionId: string) {
    const res = await db.runInTransaction(async () => {
      const session = await db.getCheckoutSessionById(sessionId, { forUpdate: true });
      if (!session || session.merchantId !== merchantId) throw new MobileMoneyError('Checkout session not found.', 404);
      if (!session.escrow) throw new MobileMoneyError('This checkout is not on hold.', 409);
      if (session.escrowStatus === 'released') return { session, changed: false, released: 0 };
      if (session.status !== 'paid' || session.escrowStatus !== 'held') {
        throw new MobileMoneyError(`Nothing is held for this checkout (status ${session.status}).`, 409);
      }
      const merchant = (await db.getUserById(merchantId, { forUpdate: true }))!;
      const heldMinor = Math.min(toMinor(session.reservedAmount || 0), toMinor(merchant.reservedBalance));
      merchant.reservedBalance = fromMinor(toMinor(merchant.reservedBalance) - heldMinor);
      merchant.balance = fromMinor(toMinor(merchant.balance) + heldMinor);
      session.reservedAmount = fromMinor(toMinor(session.reservedAmount || 0) - heldMinor);
      session.escrowStatus = 'released';
      await db.updateUser(merchant);
      await db.updateCheckoutSession(session);
      await db.insertTransaction({
        id: deps.newId('TXN'),
        userId: merchant.id,
        type: 'escrow_release',
        status: 'completed',
        amount: fromMinor(heldMinor),
        fee: 0,
        direction: 'credit',
        channel: 'anbarr',
        counterpartyName: session.title,
        note: `Released · ${session.title}`,
        orderId: session.id,
        createdAt: now(),
        balanceAfter: merchant.balance,
      });
      return { session, changed: true, released: fromMinor(heldMinor) };
    });
    if (res.changed) {
      await deps.recordSecurityEvent(merchantId, 'escrow_released', 'system', 'success',
        `Released SLE ${res.released.toFixed(2)} held for ${sessionId}`).catch(() => {});
      await deps.dispatchMerchantWebhookEvent(merchantId, 'payment.released', {
        sessionId: res.session.id,
        reference: res.session.reference || null,
        amount: res.released,
        currency: 'SLE',
      }, res.session.id).catch(() => {});
    }
    return res.session;
  }

  // ---------------- refund payout ----------------

  /** Pays a refund of a mobile-money checkout back to the phone that paid. */
  /**
   * Writes the payout that pays a refund back to a phone, without sending it. Call it inside the
   * transaction that takes the refund from the shop, so the money never leaves the shop without a
   * payout on record (the sweep sends any that were not sent). Null when this refund already has one.
   */
  async function queueRefundPayout(input: {
    merchantId: string;
    sessionId: string;
    phone: string;
    network: string;
    amount: number;
    refundRef: string;
  }): Promise<StoredRailMovement | null> {
    const m = movement({
      id: deps.newId('RPO'),
      kind: 'refund_payout',
      userId: input.merchantId,
      sessionId: input.sessionId,
      network: input.network,
      phone: input.phone,
      amount: input.amount,
      fee: 0,
      status: 'processing',
      idempotencyKey: `refund:${input.sessionId}:${input.refundRef}`,
    });
    return (await db.insertRailMovement(m)) ? m : null;
  }

  /** Sends a queued refund payout. Errors are logged, not thrown: the sweep resends it. */
  async function sendRefundPayout(m: StoredRailMovement): Promise<StoredRailMovement> {
    await sendPayout(m, true).catch((err) =>
      console.error(`[mobile-money] refund payout ${m.id} not sent yet:`, err instanceof Error ? err.message : err));
    return (await db.getRailMovement(m.id)) ?? m;
  }

  async function startRefundPayout(session: StoredCheckoutSession, amount: number, refundRef: string) {
    if (!session.payerPhone || !session.payerNetwork) return null;
    const m = await queueRefundPayout({
      merchantId: session.merchantId,
      sessionId: session.id,
      phone: session.payerPhone,
      network: session.payerNetwork,
      amount,
      refundRef,
    });
    return m ? sendRefundPayout(m) : null;
  }

  /** Resends payouts the rail never answered, with the same idempotency key. */
  async function sweepUnsentPayouts(olderThanMs = 30_000) {
    const stuck = await db.listUnsentPayouts(new Date(Date.now() - olderThanMs).toISOString());
    for (const m of stuck) {
      await sendPayout(m).catch((err) => console.warn(`[mobile-money] sweep could not resend ${m.id}:`, err));
    }
    return stuck.length;
  }

  /**
   * One customer's unfinished top-ups and cash-outs, checked when they open the app instead of waiting
   * for the next background run: asks Monime about waiting top-ups and accepted cash-outs, and re-sends unanswered ones with the same key
   * (so a payout that did go through is never paid twice).
   */
  async function refreshPayoutsFor(userId: string): Promise<void> {
    if (!deps.rail) return;
    // Top-ups first: they are what the customer is usually waiting to see.
    await checkWaitingCollections({ userId, limit: 5, budgetMs: 3_000 });
    for (const m of await db.listWaitingPayouts(10, userId)) await checkWaitingPayouts(m);
    const before = new Date(Date.now() - 5 * 60_000).toISOString();
    for (const m of await db.listUnsentPayouts(before, 10, userId)) {
      await sendPayout(m).catch((err) => console.warn(`[mobile-money] could not resend ${m.id}:`, err));
    }
  }

  /** Asks the rail about payouts still waiting, in case their webhook never arrived. Sends nothing. */
  async function checkWaitingPayouts(only?: StoredRailMovement): Promise<number> {
    if (!deps.rail?.payoutStatus) return 0;
    let settled = 0;
    for (const m of only ? [only] : await db.listWaitingPayouts()) {
      if (m.status !== 'processing' || !m.providerRef) continue;
      try {
        const r = await deps.rail.payoutStatus(m.providerRef);
        if (r.status !== 'processing' && (await settlePayout(m.providerRef, r.status, r.failureReason))) settled += 1;
      } catch (err) {
        console.warn(`[mobile-money] could not check payout ${m.id}:`, err instanceof Error ? err.message : err);
      }
    }
    return settled;
  }

  /**
   * Asks Monime about phone payments still waiting (top-ups, checkouts, donations), in case the
   * webhook never came, and finishes them exactly as the webhook would: resolveCollection locks the
   * movement and only acts while it is still processing, so a webhook and a check can never both
   * credit. Each movement is looked at no more than once every {@code olderThanMs}, and a run stops
   * after {@code budgetMs} so it cannot outlive the request or job that started it.
   */
  async function checkWaitingCollections(opts: {
    only?: StoredRailMovement;
    userId?: string;
    sessionId?: string;
    olderThanMs?: number;
    limit?: number;
    budgetMs?: number;
  } = {}): Promise<number> {
    const rail = deps.rail;
    if (!rail?.collectionStatus) return 0;
    const started = Date.now();
    const olderThanMs = opts.olderThanMs ?? 15_000;
    const before = new Date(Date.now() - olderThanMs).toISOString();
    const list = opts.only
      ? (opts.only.updatedAt < before ? [opts.only] : [])
      : await db.listWaitingCollections(before, opts.limit ?? 50, { userId: opts.userId, sessionId: opts.sessionId });
    let finished = 0;
    for (const m of list) {
      if (Date.now() - started > (opts.budgetMs ?? 90_000)) break;
      if (m.status !== 'processing' || !m.providerRef || m.network === CARD_NETWORK) continue;
      try {
        const state = await rail.collectionStatus(m.providerRef);
        if (state.providerId && state.accountId) {
          await notePayer(m.providerRef, state.providerId, state.accountId);
        }
        if (SUCCESS.has(state.status) || FAILURE.has(state.status)) {
          const result = await resolveCollection(m.providerRef, state.status, state.amountMinor ?? -1, state.currency ?? '');
          if (result === 'succeeded' || result === 'failed' || result === 'duplicate') finished += 1;
        } else {
          await db.touchRailMovement(m.id, now());
        }
      } catch (err) {
        console.warn(`[mobile-money] could not check payment ${m.id}:`, err instanceof Error ? err.message : err);
        await db.touchRailMovement(m.id, now()).catch(() => {});
      }
    }
    return finished;
  }

  return {
    available: () => Boolean(deps.rail),
    live: () => Boolean(deps.rail?.live),
    startDeposit,
    checkPayoutPhone,
    startWithdrawal,
    startSessionCollection,
    startFundraiserDonation,
    resolveCollection,
    notePayer,
    settlePayout,
    releaseEscrow,
    startRefundPayout,
    queueRefundPayout,
    sendRefundPayout,
    sweepUnsentPayouts,
    checkWaitingPayouts,
    checkWaitingCollections,
    refreshPayoutsFor,
    idempotencyKeyFrom: (raw: unknown) => {
      const key = String(raw ?? '').trim();
      if (key.length < 8 || key.length > 128) {
        throw new MobileMoneyError('An Idempotency-Key header (8–128 characters) is required.', 400);
      }
      return key;
    },
    hashKey: (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16),
  };
}

export type MobileMoney = ReturnType<typeof createMobileMoney>;
