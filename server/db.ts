import { AsyncLocalStorage } from 'node:async_hooks';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { db as defaultDrizzleDb, type AppDrizzleDb } from '../src/db/index.ts';
import {
  agents,
  appSettings,
  billOrders,
  helpMessages,
  cards,
  checkoutSessions,
  closedAccounts,
  idempotencyKeys,
  listings,
  merchantKeys,
  merchantPayouts,
  merchantWalletLinks,
  embeddedCheckoutChallenges,
  meters,
  orders,
  paymentRequests,
  pinResetOtps,
  railMovements,
  railWebhookEvents,
  pinResetTokens,
  fundraisers,
  fundraiserDonations,
  fundraiserPhotos,
  fundraiserReports,
  fundraiserUpdates,
  osusuGroups,
  osusuMembers,
  osusuPayments,
  bankCards,
  loanLenders,
  loans,
  recipients,
  sandboxWebhookInbox,
  scaAuthorizations,
  securityEvents,
  sessions,
  transactions,
  users,
  webauthnChallenges,
  webhookDeliveries,
  webhookEndpoints,
} from '../src/db/schema.ts';
import { decryptAtRest, encryptAtRest, hashSha256 } from './security.ts';
import { likePattern, type DirectoryQuery } from './fundraiserDirectory.ts';
import type { LoanEvery } from '../src/lib/loans.ts';
import type { OsusuEvery } from '../src/lib/osusu.ts';

export function toMinor(amount: number): number {
  return Math.round(amount * 100);
}

export function fromMinor(minor: number): number {
  return Math.round(minor) / 100;
}

/** Postgres said a value that must be unique is already there. */
function isDuplicate(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === '23505' || e?.cause?.code === '23505';
}

export interface StoredBiometricCredential {
  id: string;
  publicKeySpki: string;
  algorithm: number;
  counter: number;
  deviceLabel: string;
  createdAt: string;
}

export interface StoredUser {
  id: string;
  uid?: string;
  name: string;
  handle: string;
  email: string;
  phone: string;
  role: 'buyer' | 'merchant';
  kycTier: 'standard' | 'verified';
  idReference?: string;
  passwordHash: string;
  passwordSalt: string;
  pinHash?: string;
  pinSalt?: string;
  failedPinAttempts: number;
  totalFailedPinAttempts: number;
  pinLockedUntil?: number;
  pinLockoutTier: number;
  biometricPreviewEnabled: boolean;
  biometricCredentials: StoredBiometricCredential[];
  balance: number;
  reservedBalance: number;
  createdAt: string;
  accountNumber?: string;
}

/** Who a deleted account belonged to, kept with its payment records until `keepUntil`. */
export interface ClosedAccount {
  userId: string;
  name: string;
  handle: string;
  phone: string;
  deletedAt: string;
  keepUntil: string;
}

/** A deleted account's address. It holds the account's own id, so nobody can sign up with it. */
export const closedAccountEmail = (userId: string) => `${userId.toLowerCase()}@closed.invalid`;

export const isClosedAccount = (user: Pick<StoredUser, 'id' | 'email'>) => user.email === closedAccountEmail(user.id);

/** What is left of the account row: enough for old payments to point at, nothing about the person. */
export function emptyAccountShell(user: StoredUser, handle: string): StoredUser {
  return {
    id: user.id,
    name: 'Closed account',
    handle,
    email: closedAccountEmail(user.id),
    phone: '',
    role: user.role,
    kycTier: 'standard',
    // No password or PIN produces an empty hash, so nothing can ever sign in to it.
    passwordHash: '',
    passwordSalt: '',
    failedPinAttempts: 0,
    totalFailedPinAttempts: 0,
    pinLockoutTier: 0,
    biometricPreviewEnabled: false,
    biometricCredentials: [],
    balance: 0,
    reservedBalance: 0,
    createdAt: user.createdAt,
  };
}

export interface StoredTransaction {
  id: string;
  userId: string;
  type:
    | 'deposit'
    | 'withdrawal'
    | 'transfer_out'
    | 'transfer_in'
    | 'escrow_hold'
    | 'escrow_release'
    | 'escrow_refund'
    | 'card_load'
    | 'card_unload'
    | 'bill_payment'
    | 'airtime'
    | 'agent_cash_in'
    | 'agent_cash_out'
    | 'gateway_checkout'
    | 'reserve_release'
    | 'fundraiser_contribution'
    | 'fundraiser_payout'
    | 'osusu_payment'
    | 'osusu_payout'
    | 'osusu_return'
    | 'loan_given'
    | 'loan_received'
    | 'loan_payment'
    | 'loan_repaid';
  /** pending: a withdrawal sent to the rail and not yet confirmed; failed: it was reversed. */
  status: 'completed' | 'in_escrow' | 'refunded' | 'pending' | 'failed';
  amount: number;
  fee: number;
  direction: 'credit' | 'debit';
  channel: 'anbarr' | 'orange' | 'africell' | 'qmoney' | 'bank' | 'mobile_money' | 'card';
  counterpartyName: string;
  counterpartyHandle?: string;
  note: string;
  orderId?: string;
  receiptToken?: string;
  createdAt: string;
  balanceAfter: number;
}

export interface StoredListing {
  id: string;
  sellerId: string;
  sellerName: string;
  sellerHandle: string;
  title: string;
  description: string;
  category: 'Goods' | 'Services' | 'Wholesale' | 'Digital';
  price: number;
  escrowEnabled: boolean;
  active: boolean;
  createdAt: string;
}

export interface StoredOrder {
  id: string;
  listingId?: string;
  title: string;
  buyerId: string;
  buyerName: string;
  buyerHandle: string;
  sellerId: string;
  sellerName: string;
  sellerHandle: string;
  quantity: number;
  totalAmount: number;
  note: string;
  status: 'in_escrow' | 'completed' | 'refunded';
  createdAt: string;
  updatedAt: string;
  /** The seller said yes: from now on the buyer cannot simply take the money back. */
  acceptedAt?: string;
  deliveredAt?: string;
  /** Somebody reported a problem: the money stays held until it is settled. */
  problem?: string;
  problemBy?: string;
  problemAt?: string;
}

/** A shop that takes in and gives out cash for customers. */
export interface StoredAgent {
  userId: string;
  status: 'waiting' | 'approved' | 'declined' | 'paused';
  shopName: string;
  area: string;
  address: string;
  phone: string;
  hours: string;
  /** The agent's own switch: ready to serve people now. */
  isOpen: boolean;
  /** Why it was declined or paused, in words the agent reads. */
  reason?: string;
  appliedAt: string;
  reviewedAt?: string;
  reviewedBy?: string;
  updatedAt: string;
}

/** Airtime or electricity somebody paid for. The money has left the wallet; `failed` gave it back. */
export interface StoredBill {
  id: string;
  userId: string;
  kind: 'airtime' | 'electricity';
  /** The phone (+232…) or the meter it is for. */
  account: string;
  network?: string;
  amount: number;
  status: 'waiting' | 'done' | 'failed';
  /** The code to type into the meter. */
  token?: string;
  transactionId: string;
  failureReason?: string;
  /** The person at the desk who is buying it now. */
  handledBy?: string;
  createdAt: string;
  updatedAt: string;
}

/** Something a person wrote on the Help page, and the answer to it. */
export interface StoredHelpMessage {
  id: string;
  /** Missing when the person was not signed in. */
  userId?: string;
  phone: string;
  text: string;
  status: 'waiting' | 'answered';
  answer?: string;
  answeredBy?: string;
  createdAt: string;
  answeredAt?: string;
  /** When the person saw the answer. */
  readAt?: string;
}

/** Whose agent desk or bill it is, for the admin console and the list of agents. */
export type WithOwner<T> = T & { ownerName: string; ownerHandle: string };

export interface StoredPaymentRequest {
  code: string;
  creatorId: string;
  creatorName: string;
  creatorHandle: string;
  title: string;
  amount: number;
  status: 'open' | 'paid' | 'cancelled';
  paidByHandle?: string;
  createdAt: string;
  paidAt?: string;
}

export interface StoredCard {
  id: string;
  userId: string;
  label: string;
  last4: string;
  maskedNumber: string;
  fullNumber: string;
  expiry: string;
  cvv: string;
  balance: number;
  monthlyLimit: number;
  frozen: boolean;
  createdAt: string;
  /** What `balance` and `monthlyLimit` are counted in. */
  currency: 'SLE' | 'USD';
}

export interface StoredRecipient {
  id: string;
  ownerId: string;
  name: string;
  handleOrAccount: string;
  channel: 'anbarr' | 'orange' | 'africell' | 'qmoney' | 'bank';
  createdAt: string;
}

export interface StoredMeter {
  id: string;
  ownerId: string;
  provider: 'EDSA' | 'NRA' | 'GUMA' | 'Airtime';
  accountNumber: string;
  label: string;
  createdAt: string;
}

export interface StoredMerchantKey {
  id: string;
  ownerId: string;
  label: string;
  publicKey: string;
  secretKeyHash: string;
  secretKeyPrefix: string;
  webhookSecret: string;
  allowedOrigins: string[];
  webhookUrl?: string;
  active: boolean;
  lastUsedAt?: string;
  createdAt: string;
}

export type WebhookEventType =
  | 'checkout.session.created'
  | 'payment.succeeded'
  | 'payment.refunded'
  | 'checkout.session.expired'
  | 'payment.failed'
  | 'payment.released'
  | 'refund.payout.completed'
  | 'refund.payout.failed'
  | 'payout.completed'
  | 'payout.failed'
  | 'webhook.test';

export type WebhookEndpointMode = 'https' | 'sandbox_inbox';

export interface StoredWebhookEndpoint {
  id: string;
  ownerId: string;
  label: string;
  url: string;
  mode: WebhookEndpointMode;
  secret: string;
  secretPrefix: string;
  events: WebhookEventType[];
  active: boolean;
  lastStatus?: number;
  lastDeliveryAt?: string;
  createdAt: string;
}

export interface StoredWebhookDelivery {
  id: string;
  ownerId: string;
  endpointId: string;
  endpointUrl: string;
  eventId: string;
  eventType: WebhookEventType;
  sessionId?: string;
  status: 'delivered' | 'retrying' | 'failed';
  httpStatus?: number;
  responseSnippet?: string;
  errorMessage?: string;
  attemptCount: number;
  maxAttempts: number;
  latencyMs?: number;
  payloadJson: string;
  nextRetryAt?: string;
  lockedUntil?: number;
  createdAt: string;
  deliveredAt?: string;
}

export interface StoredSandboxWebhookMessage {
  id: string;
  ownerId: string;
  eventId: string;
  eventType: WebhookEventType;
  signatureHeader: string;
  signatureValid: boolean;
  payloadJson: string;
  createdAt: string;
}

export interface StoredCheckoutSession {
  id: string;
  merchantId: string;
  merchantName: string;
  merchantHandle: string;
  publicKey: string;
  amount: number;
  refundedAmount: number;
  reservedAmount: number;
  title: string;
  reference?: string;
  customerEmail?: string;
  metadata?: Record<string, string>;
  returnUrl?: string;
  cancelUrl?: string;
  parentOrigin?: string;
  allowedOrigins: string[];
  status: 'open' | 'paid' | 'refunded' | 'expired';
  payerId?: string;
  payerHandle?: string;
  transactionId?: string;
  proofSignature?: string;
  createdAt: string;
  expiresAt: string;
  paidAt?: string;
  refundedAt?: string;
  /** DealGuard: the payment is held in the merchant reserve until released. */
  escrow?: boolean;
  escrowStatus?: 'held' | 'released' | 'refunded';
  paidVia?: 'wallet' | 'mobile_money';
  payerPhone?: string;
  payerNetwork?: string;
  /** "Approve in your app": the account a buyer named by phone number on the checkout page. */
  approvalUserId?: string;
  approvalRequestedAt?: string;
  approvalRequests?: number;
  approvalDeclined?: boolean;
}

export type RailMovementKind = 'deposit' | 'withdrawal' | 'checkout_collection' | 'refund_payout' | 'fundraiser_donation';
export type RailMovementStatus = 'pending' | 'processing' | 'completed' | 'failed';

/** Money between Anbarr Pay and a mobile-money phone (see server/mobileMoney.ts). */
export interface StoredRailMovement {
  id: string;
  kind: RailMovementKind;
  /** Wallet owner for deposits/withdrawals; the merchant for collections and refund payouts. */
  userId?: string;
  sessionId?: string;
  network: string;
  phone: string;
  amount: number;
  fee: number;
  status: RailMovementStatus;
  idempotencyKey: string;
  attempt: number;
  providerRef?: string;
  payerInstruction?: string;
  transactionId?: string;
  failureReason?: string;
  createdAt: string;
  updatedAt: string;
  /** For `network` 'bank': the rail's id of the bank. `phone` then holds the account number. */
  bankId?: string;
  /** The name of the bank or person being paid, as shown to the customer. */
  payeeName?: string;
}

export type MerchantPayoutDestination = 'anbarr_wallet' | 'mobile_money';
export type MerchantPayoutStatus = 'pending' | 'processing' | 'completed' | 'failed';
/** Who pays a mobile-money payout's fee: the merchant on top, or the recipient out of the amount. */
export type MerchantPayoutFeeBearer = 'merchant' | 'recipient';

/** A merchant paying someone from its own balance (server/merchantPayouts.ts). */
export interface StoredMerchantPayout {
  id: string;
  merchantId: string;
  destination: MerchantPayoutDestination;
  recipientUserId?: string;
  recipientHandle?: string;
  /** The approved wallet link the payout went through, when it went through one. */
  walletLinkId?: string;
  network?: string;
  phone?: string;
  /** What the recipient receives. */
  amount: number;
  fee: number;
  feeBearer: MerchantPayoutFeeBearer;
  /** What leaves the merchant's balance: amount + fee. */
  debit: number;
  status: MerchantPayoutStatus;
  reference?: string;
  description?: string;
  metadata?: Record<string, string>;
  idempotencyKey: string;
  railMovementId?: string;
  transactionId?: string;
  failureReason?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export type WalletLinkStatus = 'pending' | 'approved' | 'declined' | 'revoked';

/**
 * A merchant's link to one Anbarr Pay account (server/walletLinks.ts). `candidateUserId` is who
 * was asked to approve; `userId` is set only once that person approved it in the app.
 */
export interface StoredWalletLink {
  id: string;
  merchantId: string;
  candidateUserId?: string;
  userId?: string;
  reference?: string;
  status: WalletLinkStatus;
  createdAt: string;
  expiresAt: string;
  decidedAt?: string;
}

/**
 * A one-time code for paying inside a shop's page (server/embeddedCheckout.ts). `userId` is empty
 * when the phone or email the buyer typed matched no single open account.
 */
export interface StoredEmbedChallenge {
  id: string;
  sessionId: string;
  userId?: string;
  identifierHash: string;
  channel: 'email' | 'phone';
  codeHash: string;
  codeSalt: string;
  attempts: number;
  payAttempts: number;
  tokenHash?: string;
  createdAt: string;
  expiresAt: string;
  verifiedAt?: string;
  usedAt?: string;
}

/** A Visa or Mastercard the person already has, known only by its brand and last four digits. */
export interface StoredBankCard {
  id: string;
  userId: string;
  scheme: 'visa' | 'mastercard';
  last4: string;
  createdAt: string;
  lastUsedAt: string;
}

/** An interest-free loan (server/loans.ts). `startsOn` is the day the first part is due. */
export interface StoredLoan {
  id: string;
  borrowerId: string;
  borrowerName: string;
  borrowerHandle: string;
  business: string;
  purpose: string;
  amount: number;
  every: LoanEvery;
  parts: number;
  status: 'waiting' | 'running' | 'finished' | 'declined' | 'cancelled';
  lenderId: string | null;
  lenderName: string | null;
  startsOn: string | null;
  paid: number;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
}

/** An Osusu savings group (server/osusu.ts). `round` is 0 until it starts. */
export interface StoredOsusuGroup {
  id: string;
  code: string;
  organiserId: string;
  name: string;
  /** What each person pays every round. */
  amount: number;
  every: OsusuEvery;
  size: number;
  /** The day round 1 is due, YYYY-MM-DD. */
  startsOn: string;
  /** Percent of what the receiver still has to pay that is kept back from their pot. */
  keepBack: number;
  status: 'gathering' | 'running' | 'finished' | 'stopped';
  round: number;
  createdAt: string;
  updatedAt: string;
}

export interface StoredOsusuMember {
  groupId: string;
  userId: string;
  name: string;
  handle: string;
  /** The round whose pot is theirs; set when the group starts. */
  turn: number | null;
  joinedAt: string;
  receivedAt?: string;
  /** Kept back from their pot: it pays the rounds they miss, and the rest is theirs at the end. */
  kept: number;
}

export interface StoredOsusuPayment {
  id: string;
  groupId: string;
  round: number;
  userId: string;
  amount: number;
  /** 'owed': the pot went out without this payment, so it is due to that round's receiver. */
  status: 'held' | 'paid_out' | 'returned' | 'owed';
  transactionId: string;
  createdAt: string;
}

export type FundraiserStatus = 'active' | 'paused' | 'completed' | 'taken_down';

/** A fundraiser. Donations are held in `balance` until the organiser withdraws them. */
export interface StoredFundraiser {
  id: string;
  organiserId: string;
  organiserName: string;
  organiserHandle: string;
  title: string;
  story: string;
  beneficiaryName: string;
  location: string;
  category: string;
  goalAmount: number;
  raisedAmount: number;
  balance: number;
  withdrawnAmount: number;
  donationCount: number;
  photoVersion: number;
  endsAt?: string;
  status: FundraiserStatus;
  takedownReason?: string;
  reportCount: number;
  /** Shown in the public fundraiser list. Off: only people with the link find it. */
  listed: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StoredFundraiserDonation {
  id: string;
  fundraiserId: string;
  donorUserId?: string;
  donorName: string;
  donorHandle?: string;
  isAnonymous: boolean;
  message?: string;
  amount: number;
  channel: 'anbarr' | 'orange' | 'africell';
  /** pending: waiting for the phone to approve (mobile money). */
  status: 'pending' | 'completed' | 'failed';
  railMovementId?: string;
  transactionId?: string;
  createdAt: string;
}

export interface StoredFundraiserUpdate {
  id: string;
  fundraiserId: string;
  body: string;
  createdAt: string;
}

export interface StoredFundraiserReport {
  id: string;
  fundraiserId: string;
  reason: string;
  details: string;
  status: 'open' | 'closed';
  createdAt: string;
}

export interface StoredSecurityEvent {
  id: string;
  userId: string;
  eventType:
    | 'login_success'
    | 'login_failed'
    | 'pin_changed'
    | 'pin_locked'
    | 'biometric_enrolled'
    | 'biometric_removed'
    | 'biometric_verified'
    | 'sca_authorized'
    | 'card_revealed'
    | 'kyc_verified'
    | 'kyc_submitted'
    | 'kyc_declined'
    | 'sandbox_deposit'
    | 'gateway_key_created'
    | 'gateway_key_updated'
    | 'gateway_key_rotated'
    | 'gateway_key_revoked'
    | 'gateway_payment'
    | 'gateway_refund'
    | 'webhook_created'
    | 'webhook_updated'
    | 'webhook_deleted'
    | 'mobile_money_deposit'
    | 'mobile_money_withdrawal'
    | 'merchant_payout'
    | 'escrow_released';
  method: 'pin' | 'biometric' | 'password' | 'gateway' | 'system';
  outcome: 'success' | 'blocked' | 'failure';
  detail: string;
  createdAt: string;
}

export interface ScaAuthRecord {
  userId: string;
  action: string;
  target: string;
  amountMinor: number;
  method: 'pin' | 'biometric';
  expiresAt: number;
}

export interface WebAuthnChallengeRecord {
  challenge: string;
  challengeId: string;
  userId?: string;
  rpId: string;
  type: 'register' | 'login';
  expiresAt: number;
}

/** What the open app compares to know whether to load the wallet again. */
export interface WalletPulse {
  version: string;
  balance: number;
  /** Top-ups from the last day that still wait for a phone. */
  waitingTopUps: number;
  /** Answers from the Help page that the person has not read yet. */
  newAnswers: number;
}

export function walletPulse(input: { balanceMinor: number; waitingTopUps: number; newAnswers: number; marks: unknown[] }): WalletPulse {
  const text = JSON.stringify([input.balanceMinor, input.newAnswers, ...input.marks.map((m) => (m === null || m === undefined ? '' : String(m)))]);
  return {
    version: hashSha256(text).slice(0, 16),
    balance: fromMinor(input.balanceMinor),
    waitingTopUps: input.waitingTopUps,
    newAnswers: input.newAnswers,
  };
}

export type IdempotencyAcquireResult =
  | { outcome: 'acquired' }
  | { outcome: 'replay'; status: number; body: unknown }
  | { outcome: 'in_progress'; retryAfterSec: number }
  | { outcome: 'mismatch' };

export class AnbarrDatabase {
  private readonly drizzleDb: AppDrizzleDb;
  private readonly txStorage = new AsyncLocalStorage<AppDrizzleDb>();

  constructor(drizzleInstance: AppDrizzleDb = defaultDrizzleDb) {
    this.drizzleDb = drizzleInstance;
  }

  private get conn(): AppDrizzleDb {
    return this.txStorage.getStore() ?? this.drizzleDb;
  }

  private wrapDbError(context: string, err: unknown): never {
    console.error(`PostgreSQL error (${context}):`, err);
    throw new Error('Database service temporarily unavailable. Please try again shortly.', {
      cause: err,
    });
  }

  // ---------------- mobile-money rail movements ----------------

  private mapRailMovementRow(row: typeof railMovements.$inferSelect): StoredRailMovement {
    return {
      id: row.id,
      kind: row.kind as RailMovementKind,
      userId: row.userId ?? undefined,
      sessionId: row.sessionId ?? undefined,
      network: row.network,
      phone: row.phone,
      amount: fromMinor(Number(row.amountMinor)),
      fee: fromMinor(Number(row.feeMinor || 0)),
      status: row.status as RailMovementStatus,
      idempotencyKey: row.idempotencyKey,
      attempt: Number(row.attempt || 1),
      providerRef: row.providerRef ?? undefined,
      payerInstruction: row.payerInstruction ?? undefined,
      transactionId: row.transactionId ?? undefined,
      failureReason: row.failureReason ?? undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      bankId: row.bankId ?? undefined,
      payeeName: row.payeeName ?? undefined,
    };
  }

  /** Inserts the movement; false when the same (kind, user, idempotency key) already exists. */
  public async insertRailMovement(m: StoredRailMovement): Promise<boolean> {
    try {
      const rows = await this.conn
        .insert(railMovements)
        .values({
          id: m.id,
          kind: m.kind,
          userId: m.userId ?? null,
          sessionId: m.sessionId ?? null,
          network: m.network,
          phone: m.phone,
          amountMinor: toMinor(m.amount),
          feeMinor: toMinor(m.fee),
          status: m.status,
          idempotencyKey: m.idempotencyKey,
          attempt: m.attempt,
          providerRef: m.providerRef ?? null,
          payerInstruction: m.payerInstruction ?? null,
          transactionId: m.transactionId ?? null,
          failureReason: m.failureReason ?? null,
          createdAt: m.createdAt,
          updatedAt: m.updatedAt,
          bankId: m.bankId ?? null,
          payeeName: m.payeeName ?? null,
        })
        .onConflictDoNothing()
        .returning({ id: railMovements.id });
      return rows.length === 1;
    } catch (err) {
      this.wrapDbError('insertRailMovement', err);
    }
  }

  public async updateRailMovement(m: StoredRailMovement): Promise<void> {
    try {
      await this.conn
        .update(railMovements)
        .set({
          status: m.status,
          attempt: m.attempt,
          providerRef: m.providerRef ?? null,
          payerInstruction: m.payerInstruction ?? null,
          transactionId: m.transactionId ?? null,
          failureReason: m.failureReason ?? null,
          updatedAt: m.updatedAt,
          // An open top-up code learns only later which network and phone paid it.
          network: m.network,
          phone: m.phone,
        })
        .where(eq(railMovements.id, m.id));
    } catch (err) {
      this.wrapDbError('updateRailMovement', err);
    }
  }

  public async getRailMovement(id: string, opts: { forUpdate?: boolean } = {}): Promise<StoredRailMovement | null> {
    try {
      const base = this.conn.select().from(railMovements).where(eq(railMovements.id, id));
      const rows = opts.forUpdate && this.txStorage.getStore() ? await base.for('update') : await base;
      return rows[0] ? this.mapRailMovementRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getRailMovement', err);
    }
  }

  public async getRailMovementByProviderRef(
    providerRef: string,
    opts: { forUpdate?: boolean } = {},
  ): Promise<StoredRailMovement | null> {
    try {
      const base = this.conn.select().from(railMovements).where(eq(railMovements.providerRef, providerRef));
      const rows = opts.forUpdate && this.txStorage.getStore() ? await base.for('update') : await base;
      return rows[0] ? this.mapRailMovementRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getRailMovementByProviderRef', err);
    }
  }

  public async getRailMovementByKey(
    kind: RailMovementKind,
    userId: string | null,
    idempotencyKey: string,
  ): Promise<StoredRailMovement | null> {
    try {
      const rows = await this.conn
        .select()
        .from(railMovements)
        .where(
          and(
            eq(railMovements.kind, kind),
            userId === null ? isNull(railMovements.userId) : eq(railMovements.userId, userId),
            eq(railMovements.idempotencyKey, idempotencyKey),
          ),
        );
      return rows[0] ? this.mapRailMovementRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getRailMovementByKey', err);
    }
  }

  public async listRailMovementsForSession(sessionId: string): Promise<StoredRailMovement[]> {
    try {
      const rows = await this.conn
        .select()
        .from(railMovements)
        .where(eq(railMovements.sessionId, sessionId))
        .orderBy(asc(railMovements.createdAt));
      return rows.map((r) => this.mapRailMovementRow(r));
    } catch (err) {
      this.wrapDbError('listRailMovementsForSession', err);
    }
  }

  /** Payouts (withdrawals and refund payouts) the rail never answered, older than {@code beforeIso}. */
  public async listUnsentPayouts(beforeIso: string, limit = 50, userId?: string): Promise<StoredRailMovement[]> {
    try {
      const rows = await this.conn
        .select()
        .from(railMovements)
        .where(
          and(
            inArray(railMovements.kind, ['withdrawal', 'refund_payout']),
            eq(railMovements.status, 'processing'),
            isNull(railMovements.providerRef),
            lt(railMovements.updatedAt, beforeIso),
            userId ? eq(railMovements.userId, userId) : undefined,
          ),
        )
        .orderBy(asc(railMovements.createdAt))
        .limit(limit);
      return rows.map((r) => this.mapRailMovementRow(r));
    } catch (err) {
      this.wrapDbError('listUnsentPayouts', err);
    }
  }

  /** Payouts the rail accepted but has not reported finished. */
  public async listWaitingPayouts(limit = 50, userId?: string): Promise<StoredRailMovement[]> {
    try {
      const rows = await this.conn
        .select()
        .from(railMovements)
        .where(
          and(
            inArray(railMovements.kind, ['withdrawal', 'refund_payout']),
            eq(railMovements.status, 'processing'),
            isNotNull(railMovements.providerRef),
            userId ? eq(railMovements.userId, userId) : undefined,
          ),
        )
        .orderBy(asc(railMovements.createdAt))
        .limit(limit);
      return rows.map((r) => this.mapRailMovementRow(r));
    } catch (err) {
      this.wrapDbError('listWaitingPayouts', err);
    }
  }

  /**
   * Payments a phone or a bank was asked for (top-ups, checkouts, gifts) that have no final answer
   * yet, least recently asked about first so one that cannot be read never blocks the rest. One
   * whose amount did not match waits for a person and is left out. Card payments have their own
   * check (bankCards.settleWaiting).
   */
  public async listWaitingCollections(
    beforeIso: string,
    limit = 50,
    where: { userId?: string; sessionId?: string; since?: string } = {},
  ): Promise<StoredRailMovement[]> {
    try {
      const rows = await this.conn
        .select()
        .from(railMovements)
        .where(
          and(
            inArray(railMovements.kind, ['deposit', 'checkout_collection', 'fundraiser_donation']),
            eq(railMovements.status, 'processing'),
            isNotNull(railMovements.providerRef),
            isNull(railMovements.failureReason),
            ne(railMovements.network, 'card'),
            lt(railMovements.updatedAt, beforeIso),
            where.since ? gte(railMovements.createdAt, where.since) : undefined,
            where.userId ? eq(railMovements.userId, where.userId) : undefined,
            where.sessionId ? eq(railMovements.sessionId, where.sessionId) : undefined,
          ),
        )
        .orderBy(asc(railMovements.updatedAt))
        .limit(limit);
      return rows.map((r) => this.mapRailMovementRow(r));
    } catch (err) {
      this.wrapDbError('listWaitingCollections', err);
    }
  }

  /**
   * One small question the open app asks every few seconds: has anything in this wallet changed?
   * `version` is different whenever the balance, payments, orders or phone payments are.
   */
  public async getWalletPulse(userId: string): Promise<WalletPulse | null> {
    try {
      const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
      const res = await this.conn.execute(sql`
        SELECT u.balance_minor AS balance, u.reserved_balance_minor AS reserved, u.kyc_tier AS tier, u.name AS name,
          (SELECT t.id FROM transactions t WHERE t.user_id = u.id ORDER BY t.created_at DESC LIMIT 1) AS last_payment,
          (SELECT COUNT(*) FROM transactions t WHERE t.user_id = u.id AND t.status IN ('pending', 'in_escrow')) AS open_payments,
          (SELECT MAX(o.updated_at) FROM orders o WHERE o.buyer_id = u.id OR o.seller_id = u.id) AS last_order,
          (SELECT MAX(m.updated_at) FROM rail_movements m WHERE m.user_id = u.id AND m.status <> 'processing') AS last_phone_payment,
          (SELECT a.updated_at FROM agents a WHERE a.user_id = u.id) AS agent_change,
          (SELECT COUNT(*) FROM help_messages h WHERE h.user_id = u.id AND h.status = 'answered' AND h.read_at IS NULL) AS answers,
          (SELECT COUNT(*) FROM rail_movements m WHERE m.user_id = u.id AND m.kind = 'deposit'
             AND m.status = 'processing' AND m.provider_ref IS NOT NULL AND m.created_at >= ${since}) AS waiting
        FROM users u WHERE u.id = ${userId}`);
      const row = res.rows[0] as Record<string, unknown> | undefined;
      if (!row) return null;
      return walletPulse({
        balanceMinor: Number(row.balance ?? 0),
        waitingTopUps: Number(row.waiting ?? 0),
        newAnswers: Number(row.answers ?? 0),
        marks: [row.reserved, row.tier, row.name, row.last_payment, row.open_payments, row.last_order, row.last_phone_payment, row.agent_change],
      });
    } catch (err) {
      this.wrapDbError('getWalletPulse', err);
    }
  }

  /** Marks a movement as just looked at, changing nothing else (so it cannot undo a status set meanwhile). */
  public async touchRailMovement(id: string, at: string): Promise<void> {
    try {
      await this.conn.update(railMovements).set({ updatedAt: at }).where(eq(railMovements.id, id));
    } catch (err) {
      this.wrapDbError('touchRailMovement', err);
    }
  }

  /**
   * Records the rail's reference for a payout that has none yet, changing nothing else. Returns false
   * when a reference was already there. A full-row write here could put back a status that the
   * webhook or a status check set while the rail call was in flight.
   */
  public async setRailMovementProviderRef(id: string, providerRef: string, at: string): Promise<boolean> {
    try {
      const rows = await this.conn
        .update(railMovements)
        .set({ providerRef, updatedAt: at })
        .where(and(eq(railMovements.id, id), isNull(railMovements.providerRef)))
        .returning({ id: railMovements.id });
      return rows.length > 0;
    } catch (err) {
      this.wrapDbError('setRailMovementProviderRef', err);
    }
  }

  // ---------------- merchant wallet links ----------------

  private mapWalletLinkRow(row: typeof merchantWalletLinks.$inferSelect): StoredWalletLink {
    return {
      id: row.id,
      merchantId: row.merchantId,
      candidateUserId: row.candidateUserId ?? undefined,
      userId: row.userId ?? undefined,
      reference: row.reference ?? undefined,
      status: row.status as WalletLinkStatus,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      decidedAt: row.decidedAt ?? undefined,
    };
  }

  public async insertWalletLink(l: StoredWalletLink): Promise<void> {
    try {
      await this.conn.insert(merchantWalletLinks).values({
        id: l.id,
        merchantId: l.merchantId,
        candidateUserId: l.candidateUserId ?? null,
        userId: l.userId ?? null,
        reference: l.reference ?? null,
        status: l.status,
        createdAt: l.createdAt,
        expiresAt: l.expiresAt,
        decidedAt: l.decidedAt ?? null,
      });
    } catch (err) {
      this.wrapDbError('insertWalletLink', err);
    }
  }

  public async updateWalletLink(l: StoredWalletLink): Promise<void> {
    try {
      await this.conn
        .update(merchantWalletLinks)
        .set({ userId: l.userId ?? null, status: l.status, decidedAt: l.decidedAt ?? null })
        .where(eq(merchantWalletLinks.id, l.id));
    } catch (err) {
      this.wrapDbError('updateWalletLink', err);
    }
  }

  public async getWalletLink(id: string, opts: { forUpdate?: boolean } = {}): Promise<StoredWalletLink | null> {
    try {
      const base = this.conn.select().from(merchantWalletLinks).where(eq(merchantWalletLinks.id, id));
      const rows = opts.forUpdate && this.txStorage.getStore() ? await base.for('update') : await base;
      return rows[0] ? this.mapWalletLinkRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getWalletLink', err);
    }
  }

  // ---------------- embedded checkout codes ----------------

  private mapEmbedChallengeRow(row: typeof embeddedCheckoutChallenges.$inferSelect): StoredEmbedChallenge {
    return {
      id: row.id,
      sessionId: row.sessionId,
      userId: row.userId ?? undefined,
      identifierHash: row.identifierHash,
      channel: row.channel === 'phone' ? 'phone' : 'email',
      codeHash: row.codeHash,
      codeSalt: row.codeSalt,
      attempts: Number(row.attempts),
      payAttempts: Number(row.payAttempts),
      tokenHash: row.tokenHash ?? undefined,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      verifiedAt: row.verifiedAt ?? undefined,
      usedAt: row.usedAt ?? undefined,
    };
  }

  public async insertEmbedChallenge(c: StoredEmbedChallenge): Promise<void> {
    try {
      await this.conn.insert(embeddedCheckoutChallenges).values({
        id: c.id,
        sessionId: c.sessionId,
        userId: c.userId ?? null,
        identifierHash: c.identifierHash,
        channel: c.channel,
        codeHash: c.codeHash,
        codeSalt: c.codeSalt,
        attempts: c.attempts,
        payAttempts: c.payAttempts,
        tokenHash: c.tokenHash ?? null,
        createdAt: c.createdAt,
        expiresAt: c.expiresAt,
        verifiedAt: c.verifiedAt ?? null,
        usedAt: c.usedAt ?? null,
      });
    } catch (err) {
      this.wrapDbError('insertEmbedChallenge', err);
    }
  }

  public async updateEmbedChallenge(c: StoredEmbedChallenge): Promise<void> {
    try {
      await this.conn
        .update(embeddedCheckoutChallenges)
        .set({
          attempts: c.attempts,
          payAttempts: c.payAttempts,
          tokenHash: c.tokenHash ?? null,
          expiresAt: c.expiresAt,
          verifiedAt: c.verifiedAt ?? null,
          usedAt: c.usedAt ?? null,
        })
        .where(eq(embeddedCheckoutChallenges.id, c.id));
    } catch (err) {
      this.wrapDbError('updateEmbedChallenge', err);
    }
  }

  public async getEmbedChallenge(id: string, opts: { forUpdate?: boolean } = {}): Promise<StoredEmbedChallenge | null> {
    try {
      const base = this.conn.select().from(embeddedCheckoutChallenges).where(eq(embeddedCheckoutChallenges.id, id));
      const rows = opts.forUpdate && this.txStorage.getStore() ? await base.for('update') : await base;
      return rows[0] ? this.mapEmbedChallengeRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getEmbedChallenge', err);
    }
  }

  /** How many codes this checkout has asked for, to cap them per checkout. */
  public async countEmbedChallengesForSession(sessionId: string): Promise<number> {
    try {
      const rows = await this.conn
        .select({ n: sql<number>`count(*)` })
        .from(embeddedCheckoutChallenges)
        .where(eq(embeddedCheckoutChallenges.sessionId, sessionId));
      return Number(rows[0]?.n ?? 0);
    } catch (err) {
      this.wrapDbError('countEmbedChallengesForSession', err);
    }
  }

  /** How many codes went to this phone or email since a moment, matched or not. */
  public async countEmbedChallengesForIdentifier(identifierHash: string, sinceIso: string): Promise<number> {
    try {
      const rows = await this.conn
        .select({ n: sql<number>`count(*)` })
        .from(embeddedCheckoutChallenges)
        .where(
          and(
            eq(embeddedCheckoutChallenges.identifierHash, identifierHash),
            gte(embeddedCheckoutChallenges.createdAt, sinceIso),
          ),
        );
      return Number(rows[0]?.n ?? 0);
    } catch (err) {
      this.wrapDbError('countEmbedChallengesForIdentifier', err);
    }
  }

  /** Links waiting for this person's answer in the app, newest first. */
  public async listWalletLinkRequests(userId: string, nowIso: string): Promise<StoredWalletLink[]> {
    try {
      const rows = await this.conn
        .select()
        .from(merchantWalletLinks)
        .where(
          and(
            eq(merchantWalletLinks.candidateUserId, userId),
            eq(merchantWalletLinks.status, 'pending'),
            gt(merchantWalletLinks.expiresAt, nowIso),
          ),
        )
        .orderBy(desc(merchantWalletLinks.createdAt))
        .limit(5);
      return rows.map((r) => this.mapWalletLinkRow(r));
    } catch (err) {
      this.wrapDbError('listWalletLinkRequests', err);
    }
  }

  // ---------------- merchant payouts ----------------

  private mapMerchantPayoutRow(row: typeof merchantPayouts.$inferSelect): StoredMerchantPayout {
    let metadata: Record<string, string> | undefined;
    try {
      metadata = row.metadataJson ? (JSON.parse(row.metadataJson) as Record<string, string>) : undefined;
    } catch {
      metadata = undefined;
    }
    return {
      id: row.id,
      merchantId: row.merchantId,
      destination: row.destination as MerchantPayoutDestination,
      recipientUserId: row.recipientUserId ?? undefined,
      recipientHandle: row.recipientHandle ?? undefined,
      walletLinkId: row.walletLinkId ?? undefined,
      network: row.network ?? undefined,
      phone: row.phone ?? undefined,
      amount: fromMinor(Number(row.amountMinor)),
      fee: fromMinor(Number(row.feeMinor || 0)),
      feeBearer: row.feeBearer as MerchantPayoutFeeBearer,
      debit: fromMinor(Number(row.debitMinor)),
      status: row.status as MerchantPayoutStatus,
      reference: row.reference ?? undefined,
      description: row.description ?? undefined,
      metadata,
      idempotencyKey: row.idempotencyKey,
      railMovementId: row.railMovementId ?? undefined,
      transactionId: row.transactionId ?? undefined,
      failureReason: row.failureReason ?? undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      completedAt: row.completedAt ?? undefined,
    };
  }

  /** Inserts the payout; false when the merchant already used this idempotency key. */
  public async insertMerchantPayout(p: StoredMerchantPayout): Promise<boolean> {
    try {
      const rows = await this.conn
        .insert(merchantPayouts)
        .values({
          id: p.id,
          merchantId: p.merchantId,
          destination: p.destination,
          recipientUserId: p.recipientUserId ?? null,
          recipientHandle: p.recipientHandle ?? null,
          walletLinkId: p.walletLinkId ?? null,
          network: p.network ?? null,
          phone: p.phone ?? null,
          amountMinor: toMinor(p.amount),
          feeMinor: toMinor(p.fee),
          feeBearer: p.feeBearer,
          debitMinor: toMinor(p.debit),
          status: p.status,
          reference: p.reference ?? null,
          description: p.description ?? null,
          metadataJson: p.metadata ? JSON.stringify(p.metadata) : null,
          idempotencyKey: p.idempotencyKey,
          railMovementId: p.railMovementId ?? null,
          transactionId: p.transactionId ?? null,
          failureReason: p.failureReason ?? null,
          createdAt: p.createdAt,
          updatedAt: p.updatedAt,
          completedAt: p.completedAt ?? null,
        })
        .onConflictDoNothing()
        .returning({ id: merchantPayouts.id });
      return rows.length === 1;
    } catch (err) {
      this.wrapDbError('insertMerchantPayout', err);
    }
  }

  public async updateMerchantPayout(p: StoredMerchantPayout): Promise<void> {
    try {
      await this.conn
        .update(merchantPayouts)
        .set({
          status: p.status,
          recipientUserId: p.recipientUserId ?? null,
          recipientHandle: p.recipientHandle ?? null,
          railMovementId: p.railMovementId ?? null,
          transactionId: p.transactionId ?? null,
          failureReason: p.failureReason ?? null,
          updatedAt: p.updatedAt,
          completedAt: p.completedAt ?? null,
        })
        .where(eq(merchantPayouts.id, p.id));
    } catch (err) {
      this.wrapDbError('updateMerchantPayout', err);
    }
  }

  public async getMerchantPayout(id: string, opts: { forUpdate?: boolean } = {}): Promise<StoredMerchantPayout | null> {
    try {
      const base = this.conn.select().from(merchantPayouts).where(eq(merchantPayouts.id, id));
      const rows = opts.forUpdate && this.txStorage.getStore() ? await base.for('update') : await base;
      return rows[0] ? this.mapMerchantPayoutRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getMerchantPayout', err);
    }
  }

  public async getMerchantPayoutByKey(merchantId: string, idempotencyKey: string): Promise<StoredMerchantPayout | null> {
    try {
      const rows = await this.conn
        .select()
        .from(merchantPayouts)
        .where(and(eq(merchantPayouts.merchantId, merchantId), eq(merchantPayouts.idempotencyKey, idempotencyKey)));
      return rows[0] ? this.mapMerchantPayoutRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getMerchantPayoutByKey', err);
    }
  }

  public async listMerchantPayouts(
    merchantId: string,
    opts: { reference?: string; status?: string; limit?: number; offset?: number } = {},
  ): Promise<StoredMerchantPayout[]> {
    try {
      const rows = await this.conn
        .select()
        .from(merchantPayouts)
        .where(
          and(
            eq(merchantPayouts.merchantId, merchantId),
            opts.reference ? eq(merchantPayouts.reference, opts.reference) : undefined,
            opts.status ? eq(merchantPayouts.status, opts.status) : undefined,
          ),
        )
        .orderBy(desc(merchantPayouts.createdAt))
        .limit(Math.min(100, Math.max(1, opts.limit ?? 25)))
        .offset(Math.max(0, opts.offset ?? 0));
      return rows.map((r) => this.mapMerchantPayoutRow(r));
    } catch (err) {
      this.wrapDbError('listMerchantPayouts', err);
    }
  }

  /** What a merchant has paid out (or is paying out) since {@code sinceIso}, failed payouts excluded. */
  public async getMerchantPayoutTotalSince(merchantId: string, sinceIso: string): Promise<number> {
    try {
      const rows = await this.conn
        .select({ totalMinor: sql<number>`COALESCE(SUM(${merchantPayouts.debitMinor}), 0)` })
        .from(merchantPayouts)
        .where(
          and(
            eq(merchantPayouts.merchantId, merchantId),
            ne(merchantPayouts.status, 'failed'),
            gte(merchantPayouts.createdAt, sinceIso),
          ),
        );
      return fromMinor(Number(rows[0]?.totalMinor || 0));
    } catch (err) {
      this.wrapDbError('getMerchantPayoutTotalSince', err);
    }
  }

  /** True the first time a rail webhook event id is seen. */
  public async claimRailWebhookEvent(provider: string, eventId: string): Promise<boolean> {
    try {
      const rows = await this.conn
        .insert(railWebhookEvents)
        .values({ provider, eventId, receivedAt: new Date().toISOString() })
        .onConflictDoNothing()
        .returning({ eventId: railWebhookEvents.eventId });
      return rows.length === 1;
    } catch (err) {
      this.wrapDbError('claimRailWebhookEvent', err);
    }
  }

  public async releaseRailWebhookEvent(provider: string, eventId: string): Promise<void> {
    try {
      await this.conn
        .delete(railWebhookEvents)
        .where(and(eq(railWebhookEvents.provider, provider), eq(railWebhookEvents.eventId, eventId)));
    } catch (err) {
      this.wrapDbError('releaseRailWebhookEvent', err);
    }
  }

  // ---------------- osusu ----------------

  private mapOsusuGroup({ amountMinor, ...row }: typeof osusuGroups.$inferSelect): StoredOsusuGroup {
    return { ...row, amount: fromMinor(amountMinor), every: row.every as OsusuEvery, status: row.status as StoredOsusuGroup['status'] };
  }

  public async insertOsusuGroup({ amount, ...g }: StoredOsusuGroup): Promise<void> {
    try {
      await this.conn.insert(osusuGroups).values({ ...g, amountMinor: toMinor(amount) });
    } catch (err) {
      this.wrapDbError('insertOsusuGroup', err);
    }
  }

  public async updateOsusuGroup(g: StoredOsusuGroup): Promise<void> {
    try {
      await this.conn
        .update(osusuGroups)
        .set({ status: g.status, round: g.round, size: g.size, startsOn: g.startsOn, updatedAt: g.updatedAt })
        .where(eq(osusuGroups.id, g.id));
    } catch (err) {
      this.wrapDbError('updateOsusuGroup', err);
    }
  }

  public async getOsusuGroup(where: { id: string } | { code: string }, opts: { forUpdate?: boolean } = {}): Promise<StoredOsusuGroup | null> {
    try {
      const base = this.conn.select().from(osusuGroups).where('id' in where ? eq(osusuGroups.id, where.id) : eq(osusuGroups.code, where.code));
      const rows = opts.forUpdate && this.txStorage.getStore() ? await base.for('update') : await base;
      return rows[0] ? this.mapOsusuGroup(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getOsusuGroup', err);
    }
  }

  /** The groups one person is in, newest first. */
  public async listOsusuGroupsFor(userId: string): Promise<StoredOsusuGroup[]> {
    try {
      const mine = this.conn.select({ id: osusuMembers.groupId }).from(osusuMembers).where(eq(osusuMembers.userId, userId));
      const rows = await this.conn.select().from(osusuGroups).where(inArray(osusuGroups.id, mine)).orderBy(desc(osusuGroups.createdAt)).limit(50);
      return rows.map((r) => this.mapOsusuGroup(r));
    } catch (err) {
      this.wrapDbError('listOsusuGroupsFor', err);
    }
  }

  public async insertOsusuMember({ kept, ...m }: StoredOsusuMember): Promise<void> {
    try {
      await this.conn.insert(osusuMembers).values({ ...m, keptMinor: toMinor(kept) });
    } catch (err) {
      this.wrapDbError('insertOsusuMember', err);
    }
  }

  public async updateOsusuMember(m: StoredOsusuMember): Promise<void> {
    try {
      await this.conn
        .update(osusuMembers)
        .set({ turn: m.turn, receivedAt: m.receivedAt ?? null, keptMinor: toMinor(m.kept) })
        .where(and(eq(osusuMembers.groupId, m.groupId), eq(osusuMembers.userId, m.userId)));
    } catch (err) {
      this.wrapDbError('updateOsusuMember', err);
    }
  }

  public async deleteOsusuMember(groupId: string, userId: string): Promise<void> {
    try {
      await this.conn.delete(osusuMembers).where(and(eq(osusuMembers.groupId, groupId), eq(osusuMembers.userId, userId)));
    } catch (err) {
      this.wrapDbError('deleteOsusuMember', err);
    }
  }

  public async listOsusuMembers(groupId: string): Promise<StoredOsusuMember[]> {
    try {
      const rows = await this.conn.select().from(osusuMembers).where(eq(osusuMembers.groupId, groupId)).orderBy(asc(osusuMembers.joinedAt));
      return rows.map(({ keptMinor, ...r }) => ({ ...r, receivedAt: r.receivedAt ?? undefined, kept: fromMinor(keptMinor) }));
    } catch (err) {
      this.wrapDbError('listOsusuMembers', err);
    }
  }

  public async insertOsusuPayment({ amount, ...p }: StoredOsusuPayment): Promise<void> {
    try {
      await this.conn.insert(osusuPayments).values({ ...p, amountMinor: toMinor(amount) });
    } catch (err) {
      this.wrapDbError('insertOsusuPayment', err);
    }
  }

  public async listOsusuPayments(groupId: string): Promise<StoredOsusuPayment[]> {
    try {
      const rows = await this.conn.select().from(osusuPayments).where(eq(osusuPayments.groupId, groupId)).orderBy(asc(osusuPayments.createdAt));
      return rows.map(({ amountMinor, ...r }) => ({ ...r, amount: fromMinor(amountMinor), status: r.status as StoredOsusuPayment['status'] }));
    } catch (err) {
      this.wrapDbError('listOsusuPayments', err);
    }
  }

  /** Marks a round's held payments as handed over or given back. */
  public async settleOsusuPayments(groupId: string, round: number, status: 'paid_out' | 'returned'): Promise<void> {
    try {
      await this.conn
        .update(osusuPayments)
        .set({ status })
        .where(and(eq(osusuPayments.groupId, groupId), eq(osusuPayments.round, round), eq(osusuPayments.status, 'held')));
    } catch (err) {
      this.wrapDbError('settleOsusuPayments', err);
    }
  }

  /** An owed payment reached the person it was owed to. */
  public async clearOsusuDebt(id: string): Promise<void> {
    try {
      await this.conn.update(osusuPayments).set({ status: 'paid_out' }).where(and(eq(osusuPayments.id, id), eq(osusuPayments.status, 'owed')));
    } catch (err) {
      this.wrapDbError('clearOsusuDebt', err);
    }
  }

  /** What one person owes other Osusu members, over all their groups. */
  public async getOsusuDebt(userId: string): Promise<number> {
    try {
      const rows = await this.conn
        .select({ total: sql<number>`coalesce(sum(${osusuPayments.amountMinor}), 0)` })
        .from(osusuPayments)
        .where(and(eq(osusuPayments.userId, userId), eq(osusuPayments.status, 'owed')));
      return fromMinor(Number(rows[0]?.total ?? 0));
    } catch (err) {
      this.wrapDbError('getOsusuDebt', err);
    }
  }

  /** Groups the timed job looks at: running ones, and any where someone still owes. */
  public async listOsusuToSettle(limit = 500): Promise<StoredOsusuGroup[]> {
    try {
      const owing = this.conn.select({ id: osusuPayments.groupId }).from(osusuPayments).where(eq(osusuPayments.status, 'owed'));
      const rows = await this.conn
        .select()
        .from(osusuGroups)
        .where(or(eq(osusuGroups.status, 'running'), inArray(osusuGroups.id, owing)))
        .orderBy(asc(osusuGroups.updatedAt))
        .limit(limit);
      return rows.map((r) => this.mapOsusuGroup(r));
    } catch (err) {
      this.wrapDbError('listOsusuToSettle', err);
    }
  }

  // ---------------- bank cards ----------------

  /** Card top-ups since a time, newest first. */
  public async listCardPayments(userId: string, sinceIso: string): Promise<StoredRailMovement[]> {
    try {
      const rows = await this.conn
        .select()
        .from(railMovements)
        .where(and(eq(railMovements.userId, userId), eq(railMovements.kind, 'deposit'), eq(railMovements.network, 'card'), gte(railMovements.createdAt, sinceIso)))
        .orderBy(desc(railMovements.createdAt));
      return rows.map((r) => this.mapRailMovementRow(r));
    } catch (err) {
      this.wrapDbError('listCardPayments', err);
    }
  }

  /** Card payments the rail has not finished or ended, for the timed job. */
  public async listWaitingCardPayments(sinceIso: string, limit = 60): Promise<StoredRailMovement[]> {
    try {
      const rows = await this.conn
        .select()
        .from(railMovements)
        .where(and(eq(railMovements.network, 'card'), eq(railMovements.status, 'processing'), isNotNull(railMovements.providerRef), gte(railMovements.createdAt, sinceIso)))
        .orderBy(desc(railMovements.createdAt))
        .limit(limit);
      return rows.map((r) => this.mapRailMovementRow(r));
    } catch (err) {
      this.wrapDbError('listWaitingCardPayments', err);
    }
  }

  public async listBankCards(userId: string): Promise<StoredBankCard[]> {
    try {
      const rows = await this.conn.select().from(bankCards).where(eq(bankCards.userId, userId)).orderBy(desc(bankCards.lastUsedAt));
      return rows.map((r) => ({ ...r, scheme: r.scheme as StoredBankCard['scheme'] }));
    } catch (err) {
      this.wrapDbError('listBankCards', err);
    }
  }

  /** Adds the card, or moves it to the top when it is already there. */
  public async saveBankCard(c: StoredBankCard): Promise<void> {
    try {
      await this.conn
        .insert(bankCards)
        .values(c)
        .onConflictDoUpdate({ target: [bankCards.userId, bankCards.scheme, bankCards.last4], set: { lastUsedAt: c.lastUsedAt } });
    } catch (err) {
      this.wrapDbError('saveBankCard', err);
    }
  }

  public async deleteBankCard(userId: string, id: string): Promise<void> {
    try {
      await this.conn.delete(bankCards).where(and(eq(bankCards.userId, userId), eq(bankCards.id, id)));
    } catch (err) {
      this.wrapDbError('deleteBankCard', err);
    }
  }

  // ---------------- loans ----------------

  private mapLoan({ amountMinor, paidMinor, ...r }: typeof loans.$inferSelect): StoredLoan {
    return { ...r, amount: fromMinor(amountMinor), paid: fromMinor(paidMinor), every: r.every as LoanEvery, status: r.status as StoredLoan['status'] };
  }

  public async insertLoan({ amount, paid, ...l }: StoredLoan): Promise<void> {
    try {
      await this.conn.insert(loans).values({ ...l, amountMinor: toMinor(amount), paidMinor: toMinor(paid) });
    } catch (err) {
      this.wrapDbError('insertLoan', err);
    }
  }

  /** What changes after a loan is asked for. */
  public async updateLoan(l: StoredLoan): Promise<void> {
    try {
      await this.conn
        .update(loans)
        .set({ status: l.status, lenderId: l.lenderId, lenderName: l.lenderName, startsOn: l.startsOn, paidMinor: toMinor(l.paid), reason: l.reason, updatedAt: l.updatedAt })
        .where(eq(loans.id, l.id));
    } catch (err) {
      this.wrapDbError('updateLoan', err);
    }
  }

  public async getLoan(id: string, opts: { forUpdate?: boolean } = {}): Promise<StoredLoan | null> {
    try {
      const base = this.conn.select().from(loans).where(eq(loans.id, id)).limit(1);
      const rows = opts.forUpdate && this.txStorage.getStore() ? await base.for('update') : await base;
      return rows[0] ? this.mapLoan(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getLoan', err);
    }
  }

  public async listLoans(where: { borrowerId?: string; lenderId?: string; status?: StoredLoan['status']; oldestFirst?: boolean }, limit = 300): Promise<StoredLoan[]> {
    try {
      const rows = await this.conn
        .select()
        .from(loans)
        .where(and(
          where.borrowerId ? eq(loans.borrowerId, where.borrowerId) : undefined,
          where.lenderId ? eq(loans.lenderId, where.lenderId) : undefined,
          where.status ? eq(loans.status, where.status) : undefined,
        ))
        .orderBy(where.oldestFirst ? asc(loans.updatedAt) : desc(loans.createdAt))
        .limit(limit);
      return rows.map((r) => this.mapLoan(r));
    } catch (err) {
      this.wrapDbError('listLoans', err);
    }
  }

  /** How many loans each of these people has paid back. */
  public async countFinishedLoans(borrowerIds: string[]): Promise<Map<string, number>> {
    if (borrowerIds.length === 0) return new Map();
    try {
      const rows = await this.conn
        .select({ id: loans.borrowerId, n: sql<number>`count(*)` })
        .from(loans)
        .where(and(inArray(loans.borrowerId, borrowerIds), eq(loans.status, 'finished')))
        .groupBy(loans.borrowerId);
      return new Map(rows.map((r) => [r.id, Number(r.n)]));
    } catch (err) {
      this.wrapDbError('countFinishedLoans', err);
    }
  }

  public async isLender(userId: string): Promise<boolean> {
    try {
      return (await this.conn.select({ id: loanLenders.userId }).from(loanLenders).where(eq(loanLenders.userId, userId))).length > 0;
    } catch (err) {
      this.wrapDbError('isLender', err);
    }
  }

  public async countLenders(): Promise<number> {
    try {
      return (await this.conn.select({ id: loanLenders.userId }).from(loanLenders)).length;
    } catch (err) {
      this.wrapDbError('countLenders', err);
    }
  }

  public async setLender(userId: string, on: boolean, at: string): Promise<void> {
    try {
      if (on) await this.conn.insert(loanLenders).values({ userId, addedAt: at }).onConflictDoNothing();
      else await this.conn.delete(loanLenders).where(eq(loanLenders.userId, userId));
    } catch (err) {
      this.wrapDbError('setLender', err);
    }
  }

  // ---------------- fundraisers ----------------

  private mapFundraiserRow(row: typeof fundraisers.$inferSelect): StoredFundraiser {
    return {
      id: row.id,
      organiserId: row.organiserId,
      organiserName: row.organiserName,
      organiserHandle: row.organiserHandle,
      title: row.title,
      story: row.story,
      beneficiaryName: row.beneficiaryName,
      location: row.location,
      category: row.category,
      goalAmount: fromMinor(Number(row.goalMinor)),
      raisedAmount: fromMinor(Number(row.raisedMinor)),
      balance: fromMinor(Number(row.balanceMinor)),
      withdrawnAmount: fromMinor(Number(row.withdrawnMinor)),
      donationCount: Number(row.donationCount),
      photoVersion: Number(row.photoVersion),
      endsAt: row.endsAt ?? undefined,
      status: row.status as FundraiserStatus,
      takedownReason: row.takedownReason ?? undefined,
      reportCount: Number(row.reportCount),
      listed: row.listed !== false,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private fundraiserValues(f: StoredFundraiser) {
    return {
      organiserName: f.organiserName,
      organiserHandle: f.organiserHandle,
      title: f.title,
      story: f.story,
      beneficiaryName: f.beneficiaryName,
      location: f.location,
      category: f.category,
      goalMinor: toMinor(f.goalAmount),
      raisedMinor: toMinor(f.raisedAmount),
      balanceMinor: toMinor(f.balance),
      withdrawnMinor: toMinor(f.withdrawnAmount),
      donationCount: f.donationCount,
      photoVersion: f.photoVersion,
      endsAt: f.endsAt ?? null,
      status: f.status,
      takedownReason: f.takedownReason ?? null,
      reportCount: f.reportCount,
      listed: f.listed !== false,
      updatedAt: f.updatedAt,
    };
  }

  public async insertFundraiser(f: StoredFundraiser): Promise<void> {
    try {
      await this.conn.insert(fundraisers).values({
        id: f.id,
        organiserId: f.organiserId,
        createdAt: f.createdAt,
        ...this.fundraiserValues(f),
      });
    } catch (err) {
      this.wrapDbError('insertFundraiser', err);
    }
  }

  public async updateFundraiser(f: StoredFundraiser): Promise<void> {
    try {
      await this.conn.update(fundraisers).set(this.fundraiserValues(f)).where(eq(fundraisers.id, f.id));
    } catch (err) {
      this.wrapDbError('updateFundraiser', err);
    }
  }

  public async getFundraiserById(id: string, opts: { forUpdate?: boolean } = {}): Promise<StoredFundraiser | null> {
    try {
      const base = this.conn.select().from(fundraisers).where(eq(fundraisers.id, id));
      const rows = opts.forUpdate && this.txStorage.getStore() ? await base.for('update') : await base;
      return rows[0] ? this.mapFundraiserRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getFundraiserById', err);
    }
  }

  /** Newest first. `status` filters; `organiserId` lists one person's fundraisers. */
  public async listFundraisers(opts: { status?: FundraiserStatus; organiserId?: string; limit?: number } = {}): Promise<StoredFundraiser[]> {
    try {
      const conditions = [
        opts.status ? eq(fundraisers.status, opts.status) : undefined,
        opts.organiserId ? eq(fundraisers.organiserId, opts.organiserId) : undefined,
      ].filter((c) => c !== undefined);
      const rows = await this.conn
        .select()
        .from(fundraisers)
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(fundraisers.createdAt))
        .limit(Math.min(200, opts.limit ?? 50));
      return rows.map((r) => this.mapFundraiserRow(r));
    } catch (err) {
      this.wrapDbError('listFundraisers', err);
    }
  }

  /**
   * The public fundraiser list (server/fundraiserDirectory.ts has the same rules in plain code):
   * listed only; open ones, or also closed and ended ones; every search word somewhere in the
   * fundraiser's public text.
   */
  public async searchFundraisers(
    query: Pick<DirectoryQuery, 'words' | 'category' | 'includeFinished' | 'sort' | 'limit' | 'offset'>,
    nowIso: string,
  ): Promise<{ fundraisers: StoredFundraiser[]; total: number }> {
    try {
      const text = sql`lower(concat_ws(' ', ${fundraisers.title}, ${fundraisers.beneficiaryName}, ${fundraisers.location}, ${fundraisers.category}, ${fundraisers.organiserName}, ${fundraisers.organiserHandle}, ${fundraisers.story}))`;
      const conditions = [
        eq(fundraisers.listed, true),
        query.includeFinished
          ? inArray(fundraisers.status, ['active', 'completed'])
          : and(eq(fundraisers.status, 'active'), or(isNull(fundraisers.endsAt), gte(fundraisers.endsAt, nowIso))),
        query.category ? eq(fundraisers.category, query.category) : undefined,
        ...query.words.map((w) => sql`${text} LIKE ${likePattern(w)}`),
      ].filter((c) => c !== undefined);
      const where = and(...conditions);
      const order =
        query.sort === 'ending'
          ? [sql`${fundraisers.endsAt} ASC NULLS LAST`, desc(fundraisers.createdAt), asc(fundraisers.id)]
          : query.sort === 'raised'
            ? [desc(fundraisers.raisedMinor), desc(fundraisers.createdAt), asc(fundraisers.id)]
            : [desc(fundraisers.createdAt), asc(fundraisers.id)];
      const [rows, counted] = await Promise.all([
        this.conn
          .select()
          .from(fundraisers)
          .where(where)
          .orderBy(...order)
          .limit(Math.min(100, query.limit))
          .offset(Math.max(0, query.offset)),
        this.conn.select({ n: sql<number>`count(*)` }).from(fundraisers).where(where),
      ]);
      return { fundraisers: rows.map((r) => this.mapFundraiserRow(r)), total: Number(counted[0]?.n ?? 0) };
    } catch (err) {
      this.wrapDbError('searchFundraisers', err);
    }
  }

  private mapDonationRow(row: typeof fundraiserDonations.$inferSelect): StoredFundraiserDonation {
    return {
      id: row.id,
      fundraiserId: row.fundraiserId,
      donorUserId: row.donorUserId ?? undefined,
      donorName: row.donorName,
      donorHandle: row.donorHandle ?? undefined,
      isAnonymous: row.isAnonymous,
      message: row.message ?? undefined,
      amount: fromMinor(Number(row.amountMinor)),
      channel: row.channel as StoredFundraiserDonation['channel'],
      status: row.status as StoredFundraiserDonation['status'],
      railMovementId: row.railMovementId ?? undefined,
      transactionId: row.transactionId ?? undefined,
      createdAt: row.createdAt,
    };
  }

  public async insertFundraiserDonation(d: StoredFundraiserDonation): Promise<void> {
    try {
      await this.conn.insert(fundraiserDonations).values({
        id: d.id,
        fundraiserId: d.fundraiserId,
        donorUserId: d.donorUserId ?? null,
        donorName: d.donorName,
        donorHandle: d.donorHandle ?? null,
        isAnonymous: d.isAnonymous,
        message: d.message ?? null,
        amountMinor: toMinor(d.amount),
        channel: d.channel,
        status: d.status,
        railMovementId: d.railMovementId ?? null,
        transactionId: d.transactionId ?? null,
        createdAt: d.createdAt,
      });
    } catch (err) {
      this.wrapDbError('insertFundraiserDonation', err);
    }
  }

  public async updateFundraiserDonation(d: StoredFundraiserDonation): Promise<void> {
    try {
      await this.conn
        .update(fundraiserDonations)
        .set({ status: d.status, transactionId: d.transactionId ?? null })
        .where(eq(fundraiserDonations.id, d.id));
    } catch (err) {
      this.wrapDbError('updateFundraiserDonation', err);
    }
  }

  public async getFundraiserDonationByMovement(railMovementId: string): Promise<StoredFundraiserDonation | null> {
    try {
      const rows = await this.conn
        .select()
        .from(fundraiserDonations)
        .where(eq(fundraiserDonations.railMovementId, railMovementId));
      return rows[0] ? this.mapDonationRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getFundraiserDonationByMovement', err);
    }
  }

  /** Completed donations, newest first. */
  public async listFundraiserDonations(fundraiserId: string, limit = 20): Promise<StoredFundraiserDonation[]> {
    try {
      const rows = await this.conn
        .select()
        .from(fundraiserDonations)
        .where(and(eq(fundraiserDonations.fundraiserId, fundraiserId), eq(fundraiserDonations.status, 'completed')))
        .orderBy(desc(fundraiserDonations.createdAt))
        .limit(Math.min(100, limit));
      return rows.map((r) => this.mapDonationRow(r));
    } catch (err) {
      this.wrapDbError('listFundraiserDonations', err);
    }
  }

  public async insertFundraiserUpdate(u: StoredFundraiserUpdate): Promise<void> {
    try {
      await this.conn.insert(fundraiserUpdates).values(u);
    } catch (err) {
      this.wrapDbError('insertFundraiserUpdate', err);
    }
  }

  public async listFundraiserUpdates(fundraiserId: string, limit = 20): Promise<StoredFundraiserUpdate[]> {
    try {
      return await this.conn
        .select()
        .from(fundraiserUpdates)
        .where(eq(fundraiserUpdates.fundraiserId, fundraiserId))
        .orderBy(desc(fundraiserUpdates.createdAt))
        .limit(Math.min(100, limit));
    } catch (err) {
      this.wrapDbError('listFundraiserUpdates', err);
    }
  }

  public async insertFundraiserReport(r: StoredFundraiserReport): Promise<void> {
    try {
      await this.conn.insert(fundraiserReports).values(r);
    } catch (err) {
      this.wrapDbError('insertFundraiserReport', err);
    }
  }

  public async listFundraiserReports(fundraiserId?: string, limit = 50): Promise<StoredFundraiserReport[]> {
    try {
      const rows = await this.conn
        .select()
        .from(fundraiserReports)
        .where(fundraiserId ? eq(fundraiserReports.fundraiserId, fundraiserId) : undefined)
        .orderBy(desc(fundraiserReports.createdAt))
        .limit(Math.min(200, limit));
      return rows.map((r) => ({ ...r, status: r.status as StoredFundraiserReport['status'] }));
    } catch (err) {
      this.wrapDbError('listFundraiserReports', err);
    }
  }

  public async closeFundraiserReports(fundraiserId: string): Promise<void> {
    try {
      await this.conn
        .update(fundraiserReports)
        .set({ status: 'closed' })
        .where(eq(fundraiserReports.fundraiserId, fundraiserId));
    } catch (err) {
      this.wrapDbError('closeFundraiserReports', err);
    }
  }

  public async saveFundraiserPhoto(fundraiserId: string, mime: string, dataBase64: string): Promise<void> {
    try {
      const updatedAt = new Date().toISOString();
      await this.conn
        .insert(fundraiserPhotos)
        .values({ fundraiserId, mime, dataBase64, updatedAt })
        .onConflictDoUpdate({ target: fundraiserPhotos.fundraiserId, set: { mime, dataBase64, updatedAt } });
    } catch (err) {
      this.wrapDbError('saveFundraiserPhoto', err);
    }
  }

  public async getFundraiserPhoto(fundraiserId: string): Promise<{ mime: string; dataBase64: string } | null> {
    try {
      const rows = await this.conn
        .select({ mime: fundraiserPhotos.mime, dataBase64: fundraiserPhotos.dataBase64 })
        .from(fundraiserPhotos)
        .where(eq(fundraiserPhotos.fundraiserId, fundraiserId));
      return rows[0] ?? null;
    } catch (err) {
      this.wrapDbError('getFundraiserPhoto', err);
    }
  }

  /** What one person moved from their fundraisers into their wallet since `sinceIso`. */
  public async getFundraiserPayoutsSince(userId: string, sinceIso: string): Promise<number> {
    try {
      const rows = await this.conn
        .select({ total: sql<string>`COALESCE(SUM(${transactions.amountMinor}), 0)` })
        .from(transactions)
        .where(
          and(
            eq(transactions.userId, userId),
            eq(transactions.type, 'fundraiser_payout'),
            gte(transactions.createdAt, sinceIso),
          ),
        );
      return fromMinor(Number(rows[0]?.total ?? 0));
    } catch (err) {
      this.wrapDbError('getFundraiserPayoutsSince', err);
    }
  }

  public async runInTransaction<T>(
    fn: () => Promise<T>,
    opts: { isolationLevel?: 'read committed' | 'repeatable read' | 'serializable' } = {},
  ): Promise<T> {
    if (this.txStorage.getStore()) {
      return fn();
    }
    return this.drizzleDb.transaction(
      async (tx) => {
        return this.txStorage.run(tx as unknown as AppDrizzleDb, fn);
      },
      opts.isolationLevel ? { isolationLevel: opts.isolationLevel } : undefined,
    );
  }

  private mapUserRow(row: typeof users.$inferSelect | undefined): StoredUser | null {
    if (!row) return null;
    return {
      id: row.id,
      uid: row.uid ?? undefined,
      name: row.name,
      handle: row.handle,
      email: row.email,
      phone: row.phone,
      role: row.role === 'merchant' ? 'merchant' : 'buyer',
      kycTier: row.kycTier === 'verified' ? 'verified' : 'standard',
      idReference: row.idReference ?? undefined,
      passwordHash: row.passwordHash,
      passwordSalt: row.passwordSalt,
      pinHash: row.pinHash ?? undefined,
      pinSalt: row.pinSalt ?? undefined,
      failedPinAttempts: Number(row.failedPinAttempts),
      totalFailedPinAttempts: Number(row.totalFailedPinAttempts),
      pinLockedUntil: row.pinLockedUntil !== null && row.pinLockedUntil !== undefined
        ? Number(row.pinLockedUntil)
        : undefined,
      pinLockoutTier: Number(row.pinLockoutTier),
      biometricPreviewEnabled: Boolean(row.biometricPreviewEnabled),
      biometricCredentials: JSON.parse(row.biometricCredentialsJson || '[]'),
      balance: fromMinor(Number(row.balanceMinor)),
      reservedBalance: fromMinor(Number(row.reservedBalanceMinor)),
      createdAt: row.createdAt,
      accountNumber: row.accountNumber ?? undefined,
    };
  }

  public async getUserById(id: string, opts: { forUpdate?: boolean } = {}): Promise<StoredUser | null> {
    try {
      const base = this.conn.select().from(users).where(eq(users.id, id));
      const rows = opts.forUpdate && this.txStorage.getStore()
        ? await base.for('update')
        : await base;
      return this.mapUserRow(rows[0]);
    } catch (err) {
      this.wrapDbError('getUserById', err);
    }
  }

  /**
   * Acquires row-level FOR UPDATE locks on multiple users in canonical ascending ID order
   * within an active PostgreSQL transaction to prevent deadlocks on two-party transfers.
   */
  public async getUsersByIdsForUpdate(ids: string[]): Promise<Map<string, StoredUser>> {
    const uniqueSortedIds = Array.from(new Set(ids)).sort();
    if (uniqueSortedIds.length === 0) return new Map();
    try {
      const base = this.conn
        .select()
        .from(users)
        .where(inArray(users.id, uniqueSortedIds))
        .orderBy(asc(users.id));
      const rows = this.txStorage.getStore() ? await base.for('update') : await base;
      const result = new Map<string, StoredUser>();
      for (const row of rows) {
        const mapped = this.mapUserRow(row);
        // A deleted account can no longer take part in a payment.
        if (mapped && !isClosedAccount(mapped)) result.set(mapped.id, mapped);
      }
      return result;
    } catch (err) {
      this.wrapDbError('getUsersByIdsForUpdate', err);
    }
  }

  public async getUserByUid(uid: string): Promise<StoredUser | null> {
    try {
      const rows = await this.conn.select().from(users).where(eq(users.uid, uid)).limit(1);
      return this.mapUserRow(rows[0]);
    } catch (err) {
      this.wrapDbError('getUserByUid', err);
    }
  }

  public async getUserByEmailOrHandle(identifier: string): Promise<StoredUser | null> {
    try {
      const clean = identifier.trim().toLowerCase();
      const cleanHandle = clean.replace(/^@+/, '');
      const rows = await this.conn
        .select()
        .from(users)
        .where(or(eq(users.email, clean), eq(users.handle, cleanHandle)))
        .limit(1);
      const found = this.mapUserRow(rows[0]);
      return found && isClosedAccount(found) ? null : found;
    } catch (err) {
      this.wrapDbError('getUserByEmailOrHandle', err);
    }
  }

  public async findUserByHandleOrEmailExact(handle: string, email: string): Promise<StoredUser | null> {
    try {
      const rows = await this.conn
        .select()
        .from(users)
        .where(or(eq(users.handle, handle), eq(users.email, email)))
        .limit(1);
      return this.mapUserRow(rows[0]);
    } catch (err) {
      this.wrapDbError('findUserByHandleOrEmailExact', err);
    }
  }

  public async getUserByEmailExact(email: string): Promise<StoredUser | null> {
    try {
      const clean = email.trim().toLowerCase();
      if (!clean) return null;
      const rows = await this.conn
        .select()
        .from(users)
        .where(eq(users.email, clean))
        .limit(1);
      return this.mapUserRow(rows[0]);
    } catch (err) {
      this.wrapDbError('getUserByEmailExact', err);
    }
  }

  /** Every account whose phone has these digits (at most {@code limit}), to tell one match from several. */
  public async getUsersByPhone(phone: string, limit = 3): Promise<StoredUser[]> {
    try {
      const digits = phone.replace(/\D/g, '');
      if (digits.length < 7) return [];
      const rows = await this.conn
        .select()
        .from(users)
        .where(sql`regexp_replace(${users.phone}, '[^0-9]', '', 'g') = ${digits}`)
        .limit(limit);
      return rows.map((r) => this.mapUserRow(r)).filter((u): u is StoredUser => Boolean(u));
    } catch (err) {
      this.wrapDbError('getUsersByPhone', err);
    }
  }

  public async getUserByPhone(phone: string): Promise<StoredUser | null> {
    try {
      const digits = phone.replace(/\D/g, '');
      if (digits.length < 7) return null;
      const rows = await this.conn
        .select()
        .from(users)
        .where(sql`regexp_replace(${users.phone}, '[^0-9]', '', 'g') = ${digits}`)
        .limit(1);
      return this.mapUserRow(rows[0]);
    } catch (err) {
      this.wrapDbError('getUserByPhone', err);
    }
  }

  public async getUserByAccountNumber(number: string): Promise<StoredUser | null> {
    try {
      const rows = await this.conn.select().from(users).where(eq(users.accountNumber, number)).limit(1);
      return this.mapUserRow(rows[0]);
    } catch (err) {
      this.wrapDbError('getUserByAccountNumber', err);
    }
  }

  /**
   * Gives an account its number if it has none yet. Answers with the number the account has now,
   * or null when somebody else already has this one. Not for use inside a transaction.
   */
  public async giveAccountNumber(userId: string, number: string): Promise<string | null> {
    try {
      const given = await this.conn
        .update(users)
        .set({ accountNumber: number })
        .where(and(eq(users.id, userId), isNull(users.accountNumber)))
        .returning({ id: users.id });
      if (given.length > 0) return number;
      const rows = await this.conn.select({ number: users.accountNumber }).from(users).where(eq(users.id, userId)).limit(1);
      return rows[0]?.number ?? null;
    } catch (err) {
      if (isDuplicate(err)) return null;
      this.wrapDbError('giveAccountNumber', err);
    }
  }

  public async insertUser(user: StoredUser): Promise<void> {
    try {
      await this.conn.insert(users).values({
        id: user.id,
        uid: user.uid ?? null,
        name: user.name,
        handle: user.handle,
        email: user.email,
        phone: user.phone,
        role: user.role,
        kycTier: user.kycTier,
        idReference: user.idReference ?? null,
        passwordHash: user.passwordHash,
        passwordSalt: user.passwordSalt,
        pinHash: user.pinHash ?? null,
        pinSalt: user.pinSalt ?? null,
        failedPinAttempts: user.failedPinAttempts,
        totalFailedPinAttempts: user.totalFailedPinAttempts,
        pinLockedUntil: user.pinLockedUntil ?? null,
        pinLockoutTier: user.pinLockoutTier,
        biometricPreviewEnabled: Boolean(user.biometricPreviewEnabled),
        biometricCredentialsJson: JSON.stringify(user.biometricCredentials ?? []),
        balanceMinor: toMinor(user.balance),
        reservedBalanceMinor: toMinor(user.reservedBalance),
        createdAt: user.createdAt,
        accountNumber: user.accountNumber ?? null,
      });
    } catch (err) {
      this.wrapDbError('insertUser', err);
    }
  }

  /**
   * Updates financial balance and user state; requires an active PostgreSQL transaction
   * (`BEGIN`/`COMMIT`/`ROLLBACK`) and enforces non-negative minor-unit balances.
   */
  public async updateUser(user: StoredUser): Promise<void> {
    if (!this.txStorage.getStore()) {
      throw new Error('Financial user balance updates must execute inside an active database transaction.');
    }
    const balanceMinor = toMinor(user.balance);
    const reservedBalanceMinor = toMinor(user.reservedBalance);
    if (balanceMinor < 0 || reservedBalanceMinor < 0) {
      throw new Error('Wallet balance and reserve cannot be negative.');
    }
    if (balanceMinor + reservedBalanceMinor > 0 && isClosedAccount(user)) {
      throw new Error('This Anbarr Pay account was deleted, so it cannot receive money.');
    }
    try {
      await this.conn
        .update(users)
        .set({
          uid: user.uid ?? null,
          name: user.name,
          phone: user.phone,
          kycTier: user.kycTier,
          idReference: user.idReference ?? null,
          pinHash: user.pinHash ?? null,
          pinSalt: user.pinSalt ?? null,
          failedPinAttempts: user.failedPinAttempts,
          totalFailedPinAttempts: user.totalFailedPinAttempts,
          pinLockedUntil: user.pinLockedUntil ?? null,
          pinLockoutTier: user.pinLockoutTier,
          biometricPreviewEnabled: Boolean(user.biometricPreviewEnabled),
          biometricCredentialsJson: JSON.stringify(user.biometricCredentials ?? []),
          balanceMinor,
          reservedBalanceMinor,
        })
        .where(eq(users.id, user.id));
    } catch (err) {
      this.wrapDbError('updateUser', err);
    }
  }

  /**
   * Updates non-financial auth, KYC, PIN, and biometric fields without modifying
   * wallet balances so concurrent credits/debits cannot be overwritten.
   */
  public async updateUserSecurityState(user: StoredUser): Promise<void> {
    try {
      await this.conn
        .update(users)
        .set({
          uid: user.uid ?? null,
          name: user.name,
          phone: user.phone,
          kycTier: user.kycTier,
          idReference: user.idReference ?? null,
          pinHash: user.pinHash ?? null,
          pinSalt: user.pinSalt ?? null,
          failedPinAttempts: user.failedPinAttempts,
          totalFailedPinAttempts: user.totalFailedPinAttempts,
          pinLockedUntil: user.pinLockedUntil ?? null,
          pinLockoutTier: user.pinLockoutTier,
          biometricPreviewEnabled: Boolean(user.biometricPreviewEnabled),
          biometricCredentialsJson: JSON.stringify(user.biometricCredentials ?? []),
        })
        // A request that was under way when the account was deleted must not write its details back.
        .where(and(eq(users.id, user.id), ne(users.email, closedAccountEmail(user.id))));
    } catch (err) {
      this.wrapDbError('updateUserSecurityState', err);
    }
  }

  /** A new password also clears the PIN and biometrics: whoever set them may not be the owner. */
  public async resetUserCredentials(userId: string, passwordHash: string, passwordSalt: string): Promise<void> {
    try {
      await this.conn
        .update(users)
        .set({
          passwordHash,
          passwordSalt,
          pinHash: null,
          pinSalt: null,
          failedPinAttempts: 0,
          totalFailedPinAttempts: 0,
          pinLockedUntil: null,
          pinLockoutTier: 0,
          biometricPreviewEnabled: false,
          biometricCredentialsJson: '[]',
        })
        .where(eq(users.id, userId));
    } catch (err) {
      this.wrapDbError('resetUserCredentials', err);
    }
  }

  // --- Deleting an account (server/accountDeletion.ts) ---

  /** Mobile-money movements and payouts of this account that have no final answer yet. */
  public async countPaymentsInProgress(userId: string): Promise<number> {
    try {
      const moving = await this.conn
        .select({ id: railMovements.id, transactionId: railMovements.transactionId })
        .from(railMovements)
        .where(and(eq(railMovements.userId, userId), inArray(railMovements.status, ['pending', 'processing'])));
      const pending = await this.conn
        .select({ id: transactions.id })
        .from(transactions)
        .where(and(eq(transactions.userId, userId), eq(transactions.status, 'pending')));
      const counted = new Set(moving.map((m) => m.transactionId));
      return moving.length + pending.filter((t) => !counted.has(t.id)).length;
    } catch (err) {
      this.wrapDbError('countPaymentsInProgress', err);
    }
  }

  /** Shop checkouts this account paid or sold whose money is still held. */
  /** The checkouts that still hold back a shop's 15%. DealGuard payments are not among them. */
  private refundHoldFilter(paidBefore?: string) {
    return and(
      eq(checkoutSessions.status, 'paid'),
      eq(checkoutSessions.escrow, false),
      gt(checkoutSessions.reservedAmountMinor, 0),
      isNotNull(checkoutSessions.paidAt),
      paidBefore ? lte(checkoutSessions.paidAt, paidBefore) : undefined,
    );
  }

  public async listShopsWithDueRefundHolds(paidBefore: string): Promise<string[]> {
    try {
      const rows = await this.conn
        .selectDistinct({ id: checkoutSessions.merchantId })
        .from(checkoutSessions)
        .where(this.refundHoldFilter(paidBefore));
      return rows.map((r) => r.id);
    } catch (err) {
      this.wrapDbError('listShopsWithDueRefundHolds', err);
    }
  }

  public async listRefundHolds(
    merchantId: string,
    opts: { paidBefore?: string; forUpdate?: boolean } = {},
  ): Promise<StoredCheckoutSession[]> {
    try {
      const base = this.conn
        .select()
        .from(checkoutSessions)
        .where(and(eq(checkoutSessions.merchantId, merchantId), this.refundHoldFilter(opts.paidBefore)))
        .orderBy(checkoutSessions.id);
      const rows = opts.forUpdate && this.txStorage.getStore() ? await base.for('update') : await base;
      return rows.map((r) => this.mapCheckoutSessionRow(r));
    } catch (err) {
      this.wrapDbError('listRefundHolds', err);
    }
  }

  public async countHeldCheckouts(userId: string): Promise<number> {
    try {
      const rows = await this.conn
        .select({ id: checkoutSessions.id })
        .from(checkoutSessions)
        .where(
          and(
            or(eq(checkoutSessions.merchantId, userId), eq(checkoutSessions.payerId, userId)),
            eq(checkoutSessions.escrowStatus, 'held'),
          ),
        );
      return rows.length;
    } catch (err) {
      this.wrapDbError('countHeldCheckouts', err);
    }
  }

  /** A deleted account's @handle is never given to someone else: old contacts still pay it. */
  public async isHandleRetired(handle: string): Promise<boolean> {
    try {
      const rows = await this.conn
        .select({ userId: closedAccounts.userId })
        .from(closedAccounts)
        .where(eq(closedAccounts.handle, handle))
        .limit(1);
      return rows.length > 0;
    } catch (err) {
      this.wrapDbError('isHandleRetired', err);
    }
  }

  /**
   * Empties a deleted account. Kept: transactions, orders, paid checkouts, mobile-money movements
   * and donations, plus `closed`. Needs a transaction in which the account row is already locked.
   */
  public async closeAccount(user: StoredUser, closed: ClosedAccount, shellHandle: string): Promise<void> {
    if (!this.txStorage.getStore()) {
      throw new Error('Deleting an account must run inside an active database transaction.');
    }
    const id = user.id;
    try {
      await this.conn.insert(closedAccounts).values(closed);
      const shell = emptyAccountShell(user, shellHandle);
      await this.conn
        .update(users)
        .set({
          uid: null,
          name: shell.name,
          handle: shell.handle,
          email: shell.email,
          phone: shell.phone,
          kycTier: shell.kycTier,
          idReference: null,
          passwordHash: shell.passwordHash,
          passwordSalt: shell.passwordSalt,
          pinHash: null,
          pinSalt: null,
          failedPinAttempts: 0,
          totalFailedPinAttempts: 0,
          pinLockedUntil: null,
          pinLockoutTier: 0,
          biometricPreviewEnabled: false,
          biometricCredentialsJson: '[]',
          accountNumber: null,
        })
        .where(eq(users.id, id));

      // Ways in.
      await this.conn.delete(sessions).where(eq(sessions.userId, id));
      await this.conn.delete(scaAuthorizations).where(eq(scaAuthorizations.userId, id));
      await this.conn.delete(webauthnChallenges).where(eq(webauthnChallenges.userId, id));
      await this.conn.delete(pinResetTokens).where(eq(pinResetTokens.userId, id));
      await this.conn
        .delete(pinResetOtps)
        .where(inArray(pinResetOtps.userId, [id, `ONB:email:${user.email}`, `ONB:phone:${user.phone}`]));
      await this.conn.delete(merchantKeys).where(eq(merchantKeys.ownerId, id));

      // Saved things that are not payment records.
      await this.conn.delete(recipients).where(eq(recipients.ownerId, id));
      await this.conn.delete(meters).where(eq(meters.ownerId, id));
      await this.conn.delete(cards).where(eq(cards.userId, id));
      await this.conn.delete(bankCards).where(eq(bankCards.userId, id));
      await this.conn.delete(loanLenders).where(eq(loanLenders.userId, id));
      await this.conn.delete(listings).where(eq(listings.sellerId, id));
      await this.conn.delete(agents).where(eq(agents.userId, id));
      await this.conn.delete(helpMessages).where(eq(helpMessages.userId, id));
      await this.conn.delete(paymentRequests).where(eq(paymentRequests.creatorId, id));
      await this.conn.delete(securityEvents).where(eq(securityEvents.userId, id));
      await this.conn.delete(webhookEndpoints).where(eq(webhookEndpoints.ownerId, id));
      await this.conn.delete(webhookDeliveries).where(eq(webhookDeliveries.ownerId, id));
      await this.conn.delete(sandboxWebhookInbox).where(eq(sandboxWebhookInbox.ownerId, id));
      await this.conn
        .delete(checkoutSessions)
        .where(and(eq(checkoutSessions.merchantId, id), inArray(checkoutSessions.status, ['open', 'expired'])));
      await this.conn
        .delete(idempotencyKeys)
        .where(
          or(
            sql`strpos(${idempotencyKeys.cacheKey}, ${`:user:${id}:`}) > 0`,
            sql`strpos(${idempotencyKeys.cacheKey}, ${`:merchant:${id}:`}) > 0`,
          ),
        );

      // Finished Osusu groups keep their payments; the person's name goes.
      await this.conn.update(osusuMembers).set({ name: shell.name, handle: `@${shell.handle}` }).where(eq(osusuMembers.userId, id));

      // Loans: the same. What the person wrote about themself goes too.
      await this.conn.update(loans).set({ borrowerName: shell.name, borrowerHandle: `@${shell.handle}`, business: '', purpose: '' }).where(eq(loans.borrowerId, id));
      await this.conn.update(loans).set({ lenderName: shell.name }).where(eq(loans.lenderId, id));

      // Fundraisers: the money trail stays, the public page and the story go.
      const mine = this.conn.select({ id: fundraisers.id }).from(fundraisers).where(eq(fundraisers.organiserId, id));
      await this.conn.delete(fundraiserPhotos).where(inArray(fundraiserPhotos.fundraiserId, mine));
      await this.conn.delete(fundraiserUpdates).where(inArray(fundraiserUpdates.fundraiserId, mine));
      await this.conn
        .update(fundraisers)
        .set({
          organiserName: shell.name,
          organiserHandle: `@${shell.handle}`,
          story: '',
          beneficiaryName: '',
          location: '',
          photoVersion: 0,
          status: 'taken_down',
          takedownReason: 'The organiser deleted their account.',
          updatedAt: closed.deletedAt,
        })
        .where(eq(fundraisers.organiserId, id));
      await this.conn
        .update(fundraiserDonations)
        .set({ donorName: 'A supporter', donorHandle: null, isAnonymous: true, message: null })
        .where(eq(fundraiserDonations.donorUserId, id));
    } catch (err) {
      this.wrapDbError('closeAccount', err);
    }
  }

  public async getUserDailyOutflow(userId: string): Promise<number> {
    try {
      const sinceIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const rows = await this.conn
        .select({
          totalMinor: sql<number>`COALESCE(SUM(${transactions.amountMinor} + ${transactions.feeMinor}), 0)`,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.userId, userId),
            eq(transactions.direction, 'debit'),
            // A payment that failed or was given back did not leave the wallet.
            notInArray(transactions.status, ['refunded', 'failed']),
            gte(transactions.createdAt, sinceIso),
          ),
        );
      return fromMinor(Number(rows[0]?.totalMinor || 0));
    } catch (err) {
      this.wrapDbError('getUserDailyOutflow', err);
    }
  }

  public async updateTransactionStatus(id: string, status: StoredTransaction['status']): Promise<void> {
    try {
      await this.conn.update(transactions).set({ status }).where(eq(transactions.id, id));
    } catch (err) {
      this.wrapDbError('updateTransactionStatus', err);
    }
  }

  /** The code a payment brought: electricity units, or what an agent and a customer both see. */
  public async setReceiptToken(id: string, receiptToken: string): Promise<void> {
    try {
      await this.conn.update(transactions).set({ receiptToken }).where(eq(transactions.id, id));
    } catch (err) {
      this.wrapDbError('setReceiptToken', err);
    }
  }

  public async insertTransaction(tx: StoredTransaction): Promise<void> {
    try {
      await this.conn.insert(transactions).values({
        id: tx.id,
        userId: tx.userId,
        type: tx.type,
        status: tx.status,
        amountMinor: toMinor(tx.amount),
        feeMinor: toMinor(tx.fee),
        direction: tx.direction,
        channel: tx.channel,
        counterpartyName: tx.counterpartyName,
        counterpartyHandle: tx.counterpartyHandle ?? null,
        note: tx.note,
        orderId: tx.orderId ?? null,
        receiptToken: tx.receiptToken ?? null,
        createdAt: tx.createdAt,
        balanceAfterMinor: toMinor(tx.balanceAfter),
      });
    } catch (err) {
      this.wrapDbError('insertTransaction', err);
    }
  }

  private mapTransactionRow(row: typeof transactions.$inferSelect): StoredTransaction {
    return {
      id: row.id,
      userId: row.userId,
      type: row.type as StoredTransaction['type'],
      status: row.status as StoredTransaction['status'],
      amount: fromMinor(Number(row.amountMinor)),
      fee: fromMinor(Number(row.feeMinor)),
      direction: row.direction as 'credit' | 'debit',
      channel: row.channel as StoredTransaction['channel'],
      counterpartyName: row.counterpartyName,
      counterpartyHandle: row.counterpartyHandle ?? undefined,
      note: row.note,
      orderId: row.orderId ?? undefined,
      receiptToken: row.receiptToken ?? undefined,
      createdAt: row.createdAt,
      balanceAfter: fromMinor(Number(row.balanceAfterMinor)),
    };
  }

  public async getUserTransactions(
    userId: string,
    opts: { limit?: number; offset?: number; q?: string; filter?: string } = {},
  ): Promise<{ transactions: StoredTransaction[]; total: number; hasMore: boolean }> {
    try {
      const limit = Math.min(50, Math.max(1, opts.limit ?? 15));
      const offset = Math.max(0, opts.offset ?? 0);
      const conditions = [eq(transactions.userId, userId)];

      if (opts.filter === 'credit') {
        conditions.push(eq(transactions.direction, 'credit'));
      } else if (opts.filter === 'debit') {
        conditions.push(eq(transactions.direction, 'debit'));
      } else if (opts.filter === 'escrow') {
        conditions.push(inArray(transactions.type, ['escrow_hold', 'escrow_release', 'escrow_refund']));
      }

      if (opts.q) {
        const pat = `%${opts.q}%`;
        conditions.push(
          or(
            ilike(transactions.counterpartyName, pat),
            ilike(sql`COALESCE(${transactions.counterpartyHandle}, '')`, pat),
            ilike(transactions.note, pat),
            ilike(transactions.id, pat),
          )!,
        );
      }

      const whereClause = and(...conditions);
      const countRows = await this.conn
        .select({ cnt: sql<number>`COUNT(*)` })
        .from(transactions)
        .where(whereClause);
      const rows = await this.conn
        .select()
        .from(transactions)
        .where(whereClause)
        .orderBy(desc(transactions.createdAt))
        .limit(limit)
        .offset(offset);

      const total = Number(countRows[0]?.cnt || 0);
      return {
        transactions: rows.map((r) => this.mapTransactionRow(r)),
        total,
        hasMore: offset + rows.length < total,
      };
    } catch (err) {
      this.wrapDbError('getUserTransactions', err);
    }
  }

  public async findTransactionForMerchant(
    txOrOrderId: string,
    merchantId: string,
  ): Promise<StoredTransaction | null> {
    try {
      const rows = await this.conn
        .select()
        .from(transactions)
        .where(
          and(
            eq(transactions.userId, merchantId),
            or(eq(transactions.id, txOrOrderId), eq(transactions.orderId, txOrOrderId)),
          ),
        )
        .limit(1);
      return rows[0] ? this.mapTransactionRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('findTransactionForMerchant', err);
    }
  }

  public async updateEscrowHoldTxStatus(
    orderId: string,
    buyerId: string,
    status: StoredTransaction['status'],
  ): Promise<void> {
    try {
      await this.conn
        .update(transactions)
        .set({ status })
        .where(
          and(
            eq(transactions.orderId, orderId),
            eq(transactions.userId, buyerId),
            eq(transactions.type, 'escrow_hold'),
          ),
        );
    } catch (err) {
      this.wrapDbError('updateEscrowHoldTxStatus', err);
    }
  }

  // --- Orders & Listings ---
  private mapOrderRow(row: typeof orders.$inferSelect): StoredOrder {
    return {
      id: row.id,
      listingId: row.listingId ?? undefined,
      title: row.title,
      buyerId: row.buyerId,
      buyerName: row.buyerName,
      buyerHandle: row.buyerHandle,
      sellerId: row.sellerId,
      sellerName: row.sellerName,
      sellerHandle: row.sellerHandle,
      quantity: Number(row.quantity),
      totalAmount: fromMinor(Number(row.totalAmountMinor)),
      note: row.note,
      status: row.status as StoredOrder['status'],
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      // Orders from before sellers were asked count as agreed from the start.
      acceptedAt: row.acceptedAt === '' ? row.createdAt : (row.acceptedAt ?? undefined),
      deliveredAt: row.deliveredAt ?? undefined,
      problem: row.problem ?? undefined,
      problemBy: row.problemBy ?? undefined,
      problemAt: row.problemAt ?? undefined,
    };
  }

  public async insertOrder(order: StoredOrder): Promise<void> {
    try {
      await this.conn.insert(orders).values({
        id: order.id,
        listingId: order.listingId ?? null,
        title: order.title,
        buyerId: order.buyerId,
        buyerName: order.buyerName,
        buyerHandle: order.buyerHandle,
        sellerId: order.sellerId,
        sellerName: order.sellerName,
        sellerHandle: order.sellerHandle,
        quantity: order.quantity,
        totalAmountMinor: toMinor(order.totalAmount),
        note: order.note,
        status: order.status,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        acceptedAt: order.acceptedAt ?? null,
      });
    } catch (err) {
      this.wrapDbError('insertOrder', err);
    }
  }

  public async getOrderById(id: string, opts: { forUpdate?: boolean } = {}): Promise<StoredOrder | null> {
    try {
      const base = this.conn.select().from(orders).where(eq(orders.id, id));
      const rows = opts.forUpdate && this.txStorage.getStore()
        ? await base.for('update')
        : await base;
      return rows[0] ? this.mapOrderRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getOrderById', err);
    }
  }

  public async getUserOrders(userId: string): Promise<StoredOrder[]> {
    try {
      const rows = await this.conn
        .select()
        .from(orders)
        .where(or(eq(orders.buyerId, userId), eq(orders.sellerId, userId)))
        .orderBy(desc(orders.createdAt));
      return rows.map((r) => this.mapOrderRow(r));
    } catch (err) {
      this.wrapDbError('getUserOrders', err);
    }
  }

  public async getUserEscrowHeldBalance(buyerId: string): Promise<number> {
    try {
      const rows = await this.conn
        .select({ totalMinor: sql<number>`COALESCE(SUM(${orders.totalAmountMinor}), 0)` })
        .from(orders)
        .where(and(eq(orders.buyerId, buyerId), eq(orders.status, 'in_escrow')));
      return fromMinor(Number(rows[0]?.totalMinor || 0));
    } catch (err) {
      this.wrapDbError('getUserEscrowHeldBalance', err);
    }
  }

  /** Saves where an order stands. Who, what and how much never change. */
  public async updateOrder(order: StoredOrder): Promise<void> {
    try {
      await this.conn
        .update(orders)
        .set({
          status: order.status,
          updatedAt: order.updatedAt,
          acceptedAt: order.acceptedAt ?? null,
          deliveredAt: order.deliveredAt ?? null,
          problem: order.problem ?? null,
          problemBy: order.problemBy ?? null,
          problemAt: order.problemAt ?? null,
        })
        .where(eq(orders.id, order.id));
    } catch (err) {
      this.wrapDbError('updateOrder', err);
    }
  }

  /** Orders somebody reported a problem with and whose money is still held, oldest first. */
  public async listProblemOrders(limit = 50): Promise<StoredOrder[]> {
    try {
      const rows = await this.conn
        .select()
        .from(orders)
        .where(and(eq(orders.status, 'in_escrow'), isNotNull(orders.problemAt)))
        .orderBy(asc(orders.problemAt))
        .limit(limit);
      return rows.map((r) => this.mapOrderRow(r));
    } catch (err) {
      this.wrapDbError('listProblemOrders', err);
    }
  }

  // --- Agents (server/agents.ts) ---
  private mapAgentRow(row: typeof agents.$inferSelect): StoredAgent {
    return {
      ...row,
      status: row.status as StoredAgent['status'],
      reason: row.reason ?? undefined,
      reviewedAt: row.reviewedAt ?? undefined,
      reviewedBy: row.reviewedBy ?? undefined,
    };
  }

  public async getAgent(userId: string): Promise<StoredAgent | null> {
    try {
      const rows = await this.conn.select().from(agents).where(eq(agents.userId, userId));
      return rows[0] ? this.mapAgentRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getAgent', err);
    }
  }

  public async saveAgent(agent: StoredAgent): Promise<void> {
    const values = { ...agent, reason: agent.reason ?? null, reviewedAt: agent.reviewedAt ?? null, reviewedBy: agent.reviewedBy ?? null };
    try {
      await this.conn.insert(agents).values(values).onConflictDoUpdate({ target: agents.userId, set: values });
    } catch (err) {
      this.wrapDbError('saveAgent', err);
    }
  }

  public async listAgents(status: StoredAgent['status'], limit = 200): Promise<Array<WithOwner<StoredAgent>>> {
    try {
      const rows = await this.conn
        .select({ agent: agents, ownerName: users.name, ownerHandle: users.handle })
        .from(agents)
        .innerJoin(users, eq(users.id, agents.userId))
        .where(eq(agents.status, status))
        .orderBy(asc(agents.area), asc(agents.shopName))
        .limit(limit);
      return rows.map((r) => ({ ...this.mapAgentRow(r.agent), ownerName: r.ownerName, ownerHandle: r.ownerHandle }));
    } catch (err) {
      this.wrapDbError('listAgents', err);
    }
  }

  // --- Airtime and electricity (server/bills.ts) ---
  private mapBillRow(row: typeof billOrders.$inferSelect): StoredBill {
    return {
      id: row.id,
      userId: row.userId,
      kind: row.kind as StoredBill['kind'],
      account: row.account,
      network: row.network ?? undefined,
      amount: fromMinor(Number(row.amountMinor)),
      status: row.status as StoredBill['status'],
      token: row.token ?? undefined,
      transactionId: row.transactionId,
      failureReason: row.failureReason ?? undefined,
      handledBy: row.handledBy ?? undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  public async insertBill(bill: StoredBill): Promise<void> {
    const { amount, ...rest } = bill;
    try {
      await this.conn.insert(billOrders).values({ ...rest, amountMinor: toMinor(amount) });
    } catch (err) {
      this.wrapDbError('insertBill', err);
    }
  }

  public async updateBill(bill: StoredBill): Promise<void> {
    try {
      await this.conn
        .update(billOrders)
        .set({
          status: bill.status,
          token: bill.token ?? null,
          failureReason: bill.failureReason ?? null,
          handledBy: bill.handledBy ?? null,
          updatedAt: bill.updatedAt,
        })
        .where(eq(billOrders.id, bill.id));
    } catch (err) {
      this.wrapDbError('updateBill', err);
    }
  }

  public async getBill(id: string, opts: { forUpdate?: boolean } = {}): Promise<StoredBill | null> {
    try {
      const base = this.conn.select().from(billOrders).where(eq(billOrders.id, id));
      const rows = opts.forUpdate && this.txStorage.getStore() ? await base.for('update') : await base;
      return rows[0] ? this.mapBillRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getBill', err);
    }
  }

  /** Oldest first for what is waiting, so nobody is served out of turn; newest first otherwise. */
  public async listBills(opts: { status?: StoredBill['status']; userId?: string; limit?: number } = {}): Promise<Array<WithOwner<StoredBill>>> {
    try {
      const rows = await this.conn
        .select({ bill: billOrders, ownerName: users.name, ownerHandle: users.handle })
        .from(billOrders)
        .innerJoin(users, eq(users.id, billOrders.userId))
        .where(
          and(
            opts.status ? eq(billOrders.status, opts.status) : undefined,
            opts.userId ? eq(billOrders.userId, opts.userId) : undefined,
          ),
        )
        .orderBy(opts.status === 'waiting' ? asc(billOrders.createdAt) : desc(billOrders.createdAt))
        .limit(opts.limit ?? 50);
      return rows.map((r) => ({ ...this.mapBillRow(r.bill), ownerName: r.ownerName, ownerHandle: r.ownerHandle }));
    } catch (err) {
      this.wrapDbError('listBills', err);
    }
  }

  // --- Messages from the Help page (server/help.ts) ---
  private mapHelpRow(row: typeof helpMessages.$inferSelect): StoredHelpMessage {
    return {
      id: row.id,
      userId: row.userId ?? undefined,
      phone: row.phone,
      text: row.message,
      status: row.status as StoredHelpMessage['status'],
      answer: row.answer ?? undefined,
      answeredBy: row.answeredBy ?? undefined,
      createdAt: row.createdAt,
      answeredAt: row.answeredAt ?? undefined,
      readAt: row.readAt ?? undefined,
    };
  }

  public async insertHelpMessage({ text, ...rest }: StoredHelpMessage): Promise<void> {
    try {
      await this.conn.insert(helpMessages).values({ ...rest, message: text });
    } catch (err) {
      this.wrapDbError('insertHelpMessage', err);
    }
  }

  public async updateHelpMessage(message: StoredHelpMessage): Promise<void> {
    try {
      await this.conn
        .update(helpMessages)
        .set({
          status: message.status,
          answer: message.answer ?? null,
          answeredBy: message.answeredBy ?? null,
          answeredAt: message.answeredAt ?? null,
          readAt: message.readAt ?? null,
        })
        .where(eq(helpMessages.id, message.id));
    } catch (err) {
      this.wrapDbError('updateHelpMessage', err);
    }
  }

  public async getHelpMessage(id: string, opts: { forUpdate?: boolean } = {}): Promise<StoredHelpMessage | null> {
    try {
      const base = this.conn.select().from(helpMessages).where(eq(helpMessages.id, id));
      const rows = opts.forUpdate && this.txStorage.getStore() ? await base.for('update') : await base;
      return rows[0] ? this.mapHelpRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getHelpMessage', err);
    }
  }

  /** Oldest first for what is waiting, so nobody is served out of turn; newest first otherwise. */
  public async listHelpMessages(
    opts: { status?: StoredHelpMessage['status']; userId?: string; limit?: number } = {},
  ): Promise<Array<StoredHelpMessage & { ownerName?: string; ownerHandle?: string }>> {
    try {
      const rows = await this.conn
        .select({ message: helpMessages, ownerName: users.name, ownerHandle: users.handle })
        .from(helpMessages)
        .leftJoin(users, eq(users.id, helpMessages.userId))
        .where(
          and(
            opts.status ? eq(helpMessages.status, opts.status) : undefined,
            opts.userId ? eq(helpMessages.userId, opts.userId) : undefined,
          ),
        )
        .orderBy(opts.status === 'waiting' ? asc(helpMessages.createdAt) : desc(helpMessages.createdAt))
        .limit(opts.limit ?? 50);
      return rows.map((r) => ({ ...this.mapHelpRow(r.message), ownerName: r.ownerName ?? undefined, ownerHandle: r.ownerHandle ?? undefined }));
    } catch (err) {
      this.wrapDbError('listHelpMessages', err);
    }
  }

  public async markHelpAnswersRead(userId: string, at: string): Promise<void> {
    try {
      await this.conn
        .update(helpMessages)
        .set({ readAt: at })
        .where(and(eq(helpMessages.userId, userId), eq(helpMessages.status, 'answered'), isNull(helpMessages.readAt)));
    } catch (err) {
      this.wrapDbError('markHelpAnswersRead', err);
    }
  }

  // --- What the owner switches on and off ---
  public async getSettings(): Promise<Record<string, string>> {
    try {
      const rows = await this.conn.select().from(appSettings);
      return Object.fromEntries(rows.map((r) => [r.name, r.value]));
    } catch (err) {
      this.wrapDbError('getSettings', err);
    }
  }

  public async setSetting(name: string, value: string): Promise<void> {
    const updatedAt = new Date().toISOString();
    try {
      await this.conn
        .insert(appSettings)
        .values({ name, value, updatedAt })
        .onConflictDoUpdate({ target: appSettings.name, set: { value, updatedAt } });
    } catch (err) {
      this.wrapDbError('setSetting', err);
    }
  }

  private mapListingRow(row: typeof listings.$inferSelect): StoredListing {
    return {
      id: row.id,
      sellerId: row.sellerId,
      sellerName: row.sellerName,
      sellerHandle: row.sellerHandle,
      title: row.title,
      description: row.description,
      category: row.category as StoredListing['category'],
      price: fromMinor(Number(row.priceMinor)),
      escrowEnabled: Boolean(row.escrowEnabled),
      active: Boolean(row.active),
      createdAt: row.createdAt,
    };
  }

  public async getActiveListings(opts: {
    limit: number;
    offset: number;
    q?: string;
    category?: string;
  }): Promise<{ listings: StoredListing[]; total: number; hasMore: boolean }> {
    try {
      const conditions = [eq(listings.active, true)];
      if (opts.category && opts.category !== 'All') {
        conditions.push(eq(listings.category, opts.category));
      }
      if (opts.q) {
        const pat = `%${opts.q}%`;
        conditions.push(
          or(
            ilike(listings.title, pat),
            ilike(listings.description, pat),
            ilike(listings.sellerName, pat),
            ilike(listings.sellerHandle, pat),
          )!,
        );
      }
      const whereClause = and(...conditions);
      const countRows = await this.conn
        .select({ cnt: sql<number>`COUNT(*)` })
        .from(listings)
        .where(whereClause);
      const rows = await this.conn
        .select()
        .from(listings)
        .where(whereClause)
        .orderBy(desc(listings.createdAt))
        .limit(opts.limit)
        .offset(opts.offset);
      const total = Number(countRows[0]?.cnt || 0);
      return {
        listings: rows.map((r) => this.mapListingRow(r)),
        total,
        hasMore: opts.offset + rows.length < total,
      };
    } catch (err) {
      this.wrapDbError('getActiveListings', err);
    }
  }

  public async insertListing(listing: StoredListing): Promise<void> {
    try {
      await this.conn.insert(listings).values({
        id: listing.id,
        sellerId: listing.sellerId,
        sellerName: listing.sellerName,
        sellerHandle: listing.sellerHandle,
        title: listing.title,
        description: listing.description,
        category: listing.category,
        priceMinor: toMinor(listing.price),
        escrowEnabled: Boolean(listing.escrowEnabled),
        active: Boolean(listing.active),
        createdAt: listing.createdAt,
      });
    } catch (err) {
      this.wrapDbError('insertListing', err);
    }
  }

  public async getListingById(id: string): Promise<StoredListing | null> {
    try {
      const rows = await this.conn.select().from(listings).where(eq(listings.id, id));
      return rows[0] ? this.mapListingRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getListingById', err);
    }
  }

  public async deactivateListing(id: string): Promise<void> {
    try {
      await this.conn.update(listings).set({ active: false }).where(eq(listings.id, id));
    } catch (err) {
      this.wrapDbError('deactivateListing', err);
    }
  }

  // --- Payment Requests ---
  private mapPaymentRequestRow(row: typeof paymentRequests.$inferSelect): StoredPaymentRequest {
    return {
      code: row.code,
      creatorId: row.creatorId,
      creatorName: row.creatorName,
      creatorHandle: row.creatorHandle,
      title: row.title,
      amount: fromMinor(Number(row.amountMinor)),
      status: row.status as StoredPaymentRequest['status'],
      paidByHandle: row.paidByHandle ?? undefined,
      createdAt: row.createdAt,
      paidAt: row.paidAt ?? undefined,
    };
  }

  public async getUserPaymentRequests(userId: string): Promise<StoredPaymentRequest[]> {
    try {
      const rows = await this.conn
        .select()
        .from(paymentRequests)
        .where(eq(paymentRequests.creatorId, userId))
        .orderBy(desc(paymentRequests.createdAt));
      return rows.map((r) => this.mapPaymentRequestRow(r));
    } catch (err) {
      this.wrapDbError('getUserPaymentRequests', err);
    }
  }

  public async getPaymentRequestByCode(
    code: string,
    opts: { forUpdate?: boolean } = {},
  ): Promise<StoredPaymentRequest | null> {
    try {
      const base = this.conn.select().from(paymentRequests).where(eq(paymentRequests.code, code));
      const rows = opts.forUpdate && this.txStorage.getStore()
        ? await base.for('update')
        : await base;
      return rows[0] ? this.mapPaymentRequestRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getPaymentRequestByCode', err);
    }
  }

  public async insertPaymentRequest(pr: StoredPaymentRequest): Promise<void> {
    try {
      await this.conn.insert(paymentRequests).values({
        code: pr.code,
        creatorId: pr.creatorId,
        creatorName: pr.creatorName,
        creatorHandle: pr.creatorHandle,
        title: pr.title,
        amountMinor: toMinor(pr.amount),
        status: pr.status,
        paidByHandle: pr.paidByHandle ?? null,
        createdAt: pr.createdAt,
        paidAt: pr.paidAt ?? null,
      });
    } catch (err) {
      this.wrapDbError('insertPaymentRequest', err);
    }
  }

  public async markPaymentRequestPaid(
    code: string,
    paidByHandle: string,
    paidAt: string,
  ): Promise<void> {
    try {
      await this.conn
        .update(paymentRequests)
        .set({ status: 'paid', paidByHandle, paidAt })
        .where(eq(paymentRequests.code, code));
    } catch (err) {
      this.wrapDbError('markPaymentRequestPaid', err);
    }
  }

  /** Its owner takes back a request nobody has paid. False when it is not theirs or already paid. */
  public async cancelPaymentRequest(code: string, creatorId: string): Promise<boolean> {
    try {
      const rows = await this.conn
        .update(paymentRequests)
        .set({ status: 'cancelled' })
        .where(and(eq(paymentRequests.code, code), eq(paymentRequests.creatorId, creatorId), eq(paymentRequests.status, 'open')))
        .returning({ code: paymentRequests.code });
      return rows.length === 1;
    } catch (err) {
      this.wrapDbError('cancelPaymentRequest', err);
    }
  }

  // --- Virtual Cards (encrypted PAN & CVV at rest) ---
  private mapCardRow(row: typeof cards.$inferSelect): StoredCard {
    return {
      id: row.id,
      userId: row.userId,
      label: row.label,
      last4: row.last4,
      maskedNumber: row.maskedNumber,
      fullNumber: decryptAtRest(row.fullNumberEnc),
      expiry: row.expiry,
      cvv: decryptAtRest(row.cvvEnc),
      balance: fromMinor(Number(row.balanceMinor)),
      monthlyLimit: fromMinor(Number(row.monthlyLimitMinor)),
      frozen: Boolean(row.frozen),
      createdAt: row.createdAt,
      currency: row.currency as StoredCard['currency'],
    };
  }

  public async getUserCards(userId: string): Promise<StoredCard[]> {
    try {
      const rows = await this.conn
        .select()
        .from(cards)
        .where(eq(cards.userId, userId))
        .orderBy(desc(cards.createdAt));
      return rows.map((r) => this.mapCardRow(r));
    } catch (err) {
      this.wrapDbError('getUserCards', err);
    }
  }

  public async getCardByIdForUser(
    cardId: string,
    userId: string,
    opts: { forUpdate?: boolean } = {},
  ): Promise<StoredCard | null> {
    try {
      const base = this.conn
        .select()
        .from(cards)
        .where(and(eq(cards.id, cardId), eq(cards.userId, userId)));
      const rows = opts.forUpdate && this.txStorage.getStore()
        ? await base.for('update')
        : await base;
      return rows[0] ? this.mapCardRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getCardByIdForUser', err);
    }
  }

  public async insertCard(card: StoredCard): Promise<void> {
    try {
      await this.conn.insert(cards).values({
        id: card.id,
        userId: card.userId,
        label: card.label,
        last4: card.last4,
        maskedNumber: card.maskedNumber,
        fullNumberEnc: encryptAtRest(card.fullNumber),
        expiry: card.expiry,
        cvvEnc: encryptAtRest(card.cvv),
        balanceMinor: toMinor(card.balance),
        monthlyLimitMinor: toMinor(card.monthlyLimit),
        frozen: Boolean(card.frozen),
        createdAt: card.createdAt,
        currency: card.currency,
      });
    } catch (err) {
      this.wrapDbError('insertCard', err);
    }
  }

  /**
   * Freeze or set the monthly limit of a card without writing its balance, so a settings change made
   * while the card is loaded or unloaded cannot put an old balance back.
   */
  public async updateCardSettings(
    cardId: string,
    userId: string,
    settings: { frozen?: boolean; monthlyLimit?: number },
  ): Promise<void> {
    const set: { frozen?: boolean; monthlyLimitMinor?: number } = {};
    if (settings.frozen !== undefined) set.frozen = Boolean(settings.frozen);
    if (settings.monthlyLimit !== undefined) set.monthlyLimitMinor = toMinor(settings.monthlyLimit);
    if (!Object.keys(set).length) return;
    try {
      await this.conn.update(cards).set(set).where(and(eq(cards.id, cardId), eq(cards.userId, userId)));
    } catch (err) {
      this.wrapDbError('updateCardSettings', err);
    }
  }

  public async updateCard(card: StoredCard): Promise<void> {
    const balanceMinor = toMinor(card.balance);
    if (balanceMinor < 0) {
      throw new Error('Virtual card balance cannot be negative.');
    }
    try {
      await this.conn
        .update(cards)
        .set({
          balanceMinor,
          monthlyLimitMinor: toMinor(card.monthlyLimit),
          frozen: Boolean(card.frozen),
        })
        .where(eq(cards.id, card.id));
    } catch (err) {
      this.wrapDbError('updateCard', err);
    }
  }

  // --- Recipients & Meters ---
  public async getUserRecipients(ownerId: string): Promise<StoredRecipient[]> {
    try {
      const rows = await this.conn
        .select()
        .from(recipients)
        .where(eq(recipients.ownerId, ownerId))
        .orderBy(desc(recipients.createdAt));
      return rows.map((r) => ({
        id: r.id,
        ownerId: r.ownerId,
        name: r.name,
        handleOrAccount: r.handleOrAccount,
        channel: r.channel as StoredRecipient['channel'],
        createdAt: r.createdAt,
      }));
    } catch (err) {
      this.wrapDbError('getUserRecipients', err);
    }
  }

  public async insertRecipient(rec: StoredRecipient): Promise<void> {
    try {
      await this.conn.insert(recipients).values({
        id: rec.id,
        ownerId: rec.ownerId,
        name: rec.name,
        handleOrAccount: rec.handleOrAccount,
        channel: rec.channel,
        createdAt: rec.createdAt,
      });
    } catch (err) {
      this.wrapDbError('insertRecipient', err);
    }
  }

  public async deleteRecipient(id: string, ownerId: string): Promise<boolean> {
    try {
      const deleted = await this.conn
        .delete(recipients)
        .where(and(eq(recipients.id, id), eq(recipients.ownerId, ownerId)))
        .returning({ id: recipients.id });
      return deleted.length > 0;
    } catch (err) {
      this.wrapDbError('deleteRecipient', err);
    }
  }

  public async getUserMeters(ownerId: string): Promise<StoredMeter[]> {
    try {
      const rows = await this.conn
        .select()
        .from(meters)
        .where(eq(meters.ownerId, ownerId))
        .orderBy(desc(meters.createdAt));
      return rows.map((r) => ({
        id: r.id,
        ownerId: r.ownerId,
        provider: r.provider as StoredMeter['provider'],
        accountNumber: r.accountNumber,
        label: r.label,
        createdAt: r.createdAt,
      }));
    } catch (err) {
      this.wrapDbError('getUserMeters', err);
    }
  }

  public async getMeterByIdForUser(id: string, ownerId: string): Promise<StoredMeter | null> {
    try {
      const rows = await this.conn
        .select()
        .from(meters)
        .where(and(eq(meters.id, id), eq(meters.ownerId, ownerId)));
      const r = rows[0];
      if (!r) return null;
      return {
        id: r.id,
        ownerId: r.ownerId,
        provider: r.provider as StoredMeter['provider'],
        accountNumber: r.accountNumber,
        label: r.label,
        createdAt: r.createdAt,
      };
    } catch (err) {
      this.wrapDbError('getMeterByIdForUser', err);
    }
  }

  public async insertMeter(m: StoredMeter): Promise<void> {
    try {
      await this.conn.insert(meters).values({
        id: m.id,
        ownerId: m.ownerId,
        provider: m.provider,
        accountNumber: m.accountNumber,
        label: m.label,
        createdAt: m.createdAt,
      });
    } catch (err) {
      this.wrapDbError('insertMeter', err);
    }
  }

  public async deleteMeter(id: string, ownerId: string): Promise<boolean> {
    try {
      const deleted = await this.conn
        .delete(meters)
        .where(and(eq(meters.id, id), eq(meters.ownerId, ownerId)))
        .returning({ id: meters.id });
      return deleted.length > 0;
    } catch (err) {
      this.wrapDbError('deleteMeter', err);
    }
  }

  // --- Merchant Keys ---
  private mapMerchantKeyRow(row: typeof merchantKeys.$inferSelect): StoredMerchantKey {
    return {
      id: row.id,
      ownerId: row.ownerId,
      label: row.label,
      publicKey: row.publicKey,
      secretKeyHash: row.secretKeyHash,
      secretKeyPrefix: row.secretKeyPrefix,
      webhookSecret: decryptAtRest(row.webhookSecretEnc),
      allowedOrigins: JSON.parse(row.allowedOriginsJson || '[]'),
      webhookUrl: row.webhookUrl ?? undefined,
      active: Boolean(row.active),
      lastUsedAt: row.lastUsedAt ?? undefined,
      createdAt: row.createdAt,
    };
  }

  public async getActiveKeysForUser(ownerId: string): Promise<StoredMerchantKey[]> {
    try {
      const rows = await this.conn
        .select()
        .from(merchantKeys)
        .where(and(eq(merchantKeys.ownerId, ownerId), eq(merchantKeys.active, true)))
        .orderBy(desc(merchantKeys.createdAt));
      return rows.map((r) => this.mapMerchantKeyRow(r));
    } catch (err) {
      this.wrapDbError('getActiveKeysForUser', err);
    }
  }

  public async getAllActiveKeys(): Promise<StoredMerchantKey[]> {
    try {
      const rows = await this.conn
        .select()
        .from(merchantKeys)
        .where(eq(merchantKeys.active, true));
      return rows.map((r) => this.mapMerchantKeyRow(r));
    } catch (err) {
      this.wrapDbError('getAllActiveKeys', err);
    }
  }

  public async getKeyByIdForUser(id: string, ownerId: string): Promise<StoredMerchantKey | null> {
    try {
      const rows = await this.conn
        .select()
        .from(merchantKeys)
        .where(
          and(
            eq(merchantKeys.id, id),
            eq(merchantKeys.ownerId, ownerId),
            eq(merchantKeys.active, true),
          ),
        );
      return rows[0] ? this.mapMerchantKeyRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getKeyByIdForUser', err);
    }
  }

  public async getKeyByPublicKey(
    publicKey: string,
    requireActive = false,
  ): Promise<StoredMerchantKey | null> {
    try {
      const whereClause = requireActive
        ? and(eq(merchantKeys.publicKey, publicKey), eq(merchantKeys.active, true))
        : eq(merchantKeys.publicKey, publicKey);
      const rows = await this.conn.select().from(merchantKeys).where(whereClause);
      return rows[0] ? this.mapMerchantKeyRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getKeyByPublicKey', err);
    }
  }

  public async insertMerchantKey(k: StoredMerchantKey): Promise<void> {
    try {
      await this.conn.insert(merchantKeys).values({
        id: k.id,
        ownerId: k.ownerId,
        label: k.label,
        publicKey: k.publicKey,
        secretKeyHash: k.secretKeyHash,
        secretKeyPrefix: k.secretKeyPrefix,
        webhookSecretEnc: encryptAtRest(k.webhookSecret),
        allowedOriginsJson: JSON.stringify(k.allowedOrigins),
        webhookUrl: k.webhookUrl ?? null,
        active: Boolean(k.active),
        lastUsedAt: k.lastUsedAt ?? null,
        createdAt: k.createdAt,
      });
    } catch (err) {
      this.wrapDbError('insertMerchantKey', err);
    }
  }

  public async updateMerchantKey(k: StoredMerchantKey): Promise<void> {
    try {
      await this.conn
        .update(merchantKeys)
        .set({
          label: k.label,
          secretKeyHash: k.secretKeyHash,
          secretKeyPrefix: k.secretKeyPrefix,
          allowedOriginsJson: JSON.stringify(k.allowedOrigins),
          active: Boolean(k.active),
          lastUsedAt: k.lastUsedAt ?? null,
        })
        .where(eq(merchantKeys.id, k.id));
    } catch (err) {
      this.wrapDbError('updateMerchantKey', err);
    }
  }

  // --- Checkout Sessions ---
  private mapCheckoutSessionRow(
    row: typeof checkoutSessions.$inferSelect,
  ): StoredCheckoutSession {
    return {
      id: row.id,
      merchantId: row.merchantId,
      merchantName: row.merchantName,
      merchantHandle: row.merchantHandle,
      publicKey: row.publicKey,
      amount: fromMinor(Number(row.amountMinor)),
      refundedAmount: fromMinor(Number(row.refundedAmountMinor || 0)),
      reservedAmount: fromMinor(Number(row.reservedAmountMinor || 0)),
      title: row.title,
      reference: row.reference ?? undefined,
      customerEmail: row.customerEmail ?? undefined,
      metadata: row.metadataJson ? JSON.parse(row.metadataJson) : undefined,
      returnUrl: row.returnUrl ?? undefined,
      cancelUrl: row.cancelUrl ?? undefined,
      parentOrigin: row.parentOrigin ?? undefined,
      allowedOrigins: JSON.parse(row.allowedOriginsJson || '[]'),
      status: row.status as StoredCheckoutSession['status'],
      payerId: row.payerId ?? undefined,
      payerHandle: row.payerHandle ?? undefined,
      transactionId: row.transactionId ?? undefined,
      proofSignature: row.proofSignature ?? undefined,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      paidAt: row.paidAt ?? undefined,
      refundedAt: row.refundedAt ?? undefined,
      escrow: Boolean(row.escrow),
      escrowStatus: (row.escrowStatus ?? undefined) as StoredCheckoutSession['escrowStatus'],
      paidVia: (row.paidVia ?? undefined) as StoredCheckoutSession['paidVia'],
      payerPhone: row.payerPhone ?? undefined,
      payerNetwork: row.payerNetwork ?? undefined,
      approvalUserId: row.approvalUserId ?? undefined,
      approvalRequestedAt: row.approvalRequestedAt ?? undefined,
      approvalRequests: Number(row.approvalRequests || 0),
      approvalDeclined: Boolean(row.approvalDeclined),
    };
  }

  public async insertCheckoutSession(s: StoredCheckoutSession): Promise<void> {
    try {
      await this.conn.insert(checkoutSessions).values({
        id: s.id,
        merchantId: s.merchantId,
        merchantName: s.merchantName,
        merchantHandle: s.merchantHandle,
        publicKey: s.publicKey,
        amountMinor: toMinor(s.amount),
        refundedAmountMinor: toMinor(s.refundedAmount),
        reservedAmountMinor: toMinor(s.reservedAmount),
        title: s.title,
        reference: s.reference ?? null,
        customerEmail: s.customerEmail ?? null,
        metadataJson: s.metadata ? JSON.stringify(s.metadata) : null,
        returnUrl: s.returnUrl ?? null,
        cancelUrl: s.cancelUrl ?? null,
        parentOrigin: s.parentOrigin ?? null,
        allowedOriginsJson: JSON.stringify(s.allowedOrigins),
        status: s.status,
        payerId: s.payerId ?? null,
        payerHandle: s.payerHandle ?? null,
        transactionId: s.transactionId ?? null,
        proofSignature: s.proofSignature ?? null,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        paidAt: s.paidAt ?? null,
        refundedAt: s.refundedAt ?? null,
        escrow: Boolean(s.escrow),
        escrowStatus: s.escrowStatus ?? null,
        paidVia: s.paidVia ?? null,
        payerPhone: s.payerPhone ?? null,
        payerNetwork: s.payerNetwork ?? null,
        approvalUserId: s.approvalUserId ?? null,
        approvalRequestedAt: s.approvalRequestedAt ?? null,
        approvalRequests: s.approvalRequests ?? 0,
        approvalDeclined: Boolean(s.approvalDeclined),
      });
    } catch (err) {
      this.wrapDbError('insertCheckoutSession', err);
    }
  }

  public async updateCheckoutSession(s: StoredCheckoutSession): Promise<void> {
    try {
      await this.conn
        .update(checkoutSessions)
        .set({
          refundedAmountMinor: toMinor(s.refundedAmount),
          reservedAmountMinor: toMinor(s.reservedAmount),
          status: s.status,
          payerId: s.payerId ?? null,
          payerHandle: s.payerHandle ?? null,
          transactionId: s.transactionId ?? null,
          proofSignature: s.proofSignature ?? null,
          paidAt: s.paidAt ?? null,
          refundedAt: s.refundedAt ?? null,
          escrowStatus: s.escrowStatus ?? null,
          paidVia: s.paidVia ?? null,
          payerPhone: s.payerPhone ?? null,
          payerNetwork: s.payerNetwork ?? null,
          approvalUserId: s.approvalUserId ?? null,
          approvalRequestedAt: s.approvalRequestedAt ?? null,
          approvalRequests: s.approvalRequests ?? 0,
          approvalDeclined: Boolean(s.approvalDeclined),
        })
        .where(eq(checkoutSessions.id, s.id));
    } catch (err) {
      this.wrapDbError('updateCheckoutSession', err);
    }
  }

  /**
   * Writes only the in-app approval fields of a checkout, and only while it is still open. A payment
   * can land between reading the session and this write; a full-row write would then reopen a paid
   * checkout and wipe its payer. Returns false when the checkout was no longer open.
   */
  public async updateCheckoutApproval(
    id: string,
    fields: {
      approvalUserId?: string | null;
      approvalRequestedAt?: string | null;
      approvalRequests?: number;
      approvalDeclined?: boolean;
    },
  ): Promise<boolean> {
    const set: Partial<typeof checkoutSessions.$inferInsert> = {};
    if (fields.approvalUserId !== undefined) set.approvalUserId = fields.approvalUserId;
    if (fields.approvalRequestedAt !== undefined) set.approvalRequestedAt = fields.approvalRequestedAt;
    if (fields.approvalRequests !== undefined) set.approvalRequests = fields.approvalRequests;
    if (fields.approvalDeclined !== undefined) set.approvalDeclined = fields.approvalDeclined;
    if (!Object.keys(set).length) return true;
    try {
      const rows = await this.conn
        .update(checkoutSessions)
        .set(set)
        .where(and(eq(checkoutSessions.id, id), eq(checkoutSessions.status, 'open')))
        .returning({ id: checkoutSessions.id });
      return rows.length > 0;
    } catch (err) {
      this.wrapDbError('updateCheckoutApproval', err);
    }
  }

  /** Open checkouts a buyer was asked to approve in the app, newest first. */
  public async listApprovalRequests(userId: string, nowIso: string): Promise<StoredCheckoutSession[]> {
    try {
      const rows = await this.conn
        .select()
        .from(checkoutSessions)
        .where(
          and(
            eq(checkoutSessions.approvalUserId, userId),
            eq(checkoutSessions.status, 'open'),
            eq(checkoutSessions.approvalDeclined, false),
            gt(checkoutSessions.expiresAt, nowIso),
          ),
        )
        .orderBy(desc(checkoutSessions.approvalRequestedAt))
        .limit(5);
      return rows.map((r) => this.mapCheckoutSessionRow(r));
    } catch (err) {
      this.wrapDbError('listApprovalRequests', err);
    }
  }

  public async getCheckoutSessionById(
    id: string,
    opts: { forUpdate?: boolean } = {},
  ): Promise<StoredCheckoutSession | null> {
    try {
      const base = this.conn.select().from(checkoutSessions).where(eq(checkoutSessions.id, id));
      const rows = opts.forUpdate && this.txStorage.getStore()
        ? await base.for('update')
        : await base;
      return rows[0] ? this.mapCheckoutSessionRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getCheckoutSessionById', err);
    }
  }

  public async findCheckoutSessionForMerchant(opts: {
    merchantId: string;
    sessionId?: string;
    transactionId?: string;
  }): Promise<StoredCheckoutSession | null> {
    try {
      if (opts.sessionId) {
        const rows = await this.conn
          .select()
          .from(checkoutSessions)
          .where(
            and(
              eq(checkoutSessions.id, opts.sessionId),
              eq(checkoutSessions.merchantId, opts.merchantId),
            ),
          );
        return rows[0] ? this.mapCheckoutSessionRow(rows[0]) : null;
      }
      if (opts.transactionId) {
        const rows = await this.conn
          .select()
          .from(checkoutSessions)
          .where(
            and(
              eq(checkoutSessions.transactionId, opts.transactionId),
              eq(checkoutSessions.merchantId, opts.merchantId),
            ),
          );
        return rows[0] ? this.mapCheckoutSessionRow(rows[0]) : null;
      }
      return null;
    } catch (err) {
      this.wrapDbError('findCheckoutSessionForMerchant', err);
    }
  }

  public async listMerchantSessions(
    merchantId: string,
    opts: { status?: string; reference?: string; limit?: number; offset?: number } = {},
  ) {
    try {
      const conditions = [eq(checkoutSessions.merchantId, merchantId)];
      if (opts.status) conditions.push(eq(checkoutSessions.status, opts.status));
      if (opts.reference) conditions.push(eq(checkoutSessions.reference, opts.reference));

      const whereClause = and(...conditions);
      const limit = Math.min(100, Math.max(1, opts.limit ?? 30));
      const offset = Math.max(0, opts.offset ?? 0);

      const countRows = await this.conn
        .select({ cnt: sql<number>`COUNT(*)` })
        .from(checkoutSessions)
        .where(whereClause);
      const rows = await this.conn
        .select()
        .from(checkoutSessions)
        .where(whereClause)
        .orderBy(desc(checkoutSessions.createdAt))
        .limit(limit)
        .offset(offset);

      const total = Number(countRows[0]?.cnt || 0);
      return {
        sessions: rows.map((r) => this.mapCheckoutSessionRow(r)),
        total,
        hasMore: offset + rows.length < total,
      };
    } catch (err) {
      this.wrapDbError('listMerchantSessions', err);
    }
  }

  public async expireStaleMerchantSessions(merchantId: string): Promise<StoredCheckoutSession[]> {
    try {
      const nowIso = new Date().toISOString();
      const updated = await this.conn
        .update(checkoutSessions)
        .set({ status: 'expired' })
        .where(
          and(
            eq(checkoutSessions.merchantId, merchantId),
            eq(checkoutSessions.status, 'open'),
            lt(checkoutSessions.expiresAt, nowIso),
          ),
        )
        .returning();
      return updated.map((r) => this.mapCheckoutSessionRow(r));
    } catch (err) {
      this.wrapDbError('expireStaleMerchantSessions', err);
    }
  }

  // --- Webhooks & Deliveries & Sandbox Inbox ---
  private mapWebhookRow(row: typeof webhookEndpoints.$inferSelect): StoredWebhookEndpoint {
    return {
      id: row.id,
      ownerId: row.ownerId,
      label: row.label,
      url: row.url,
      mode: row.mode === 'sandbox_inbox' ? 'sandbox_inbox' : 'https',
      secret: decryptAtRest(row.secretEnc),
      secretPrefix: row.secretPrefix,
      events: JSON.parse(row.eventsJson || '[]'),
      active: Boolean(row.active),
      lastStatus: row.lastStatus ?? undefined,
      lastDeliveryAt: row.lastDeliveryAt ?? undefined,
      createdAt: row.createdAt,
    };
  }

  public async getWebhooksForUser(ownerId: string): Promise<StoredWebhookEndpoint[]> {
    try {
      const rows = await this.conn
        .select()
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.ownerId, ownerId))
        .orderBy(desc(webhookEndpoints.createdAt));
      return rows.map((r) => this.mapWebhookRow(r));
    } catch (err) {
      this.wrapDbError('getWebhooksForUser', err);
    }
  }

  public async getWebhookById(id: string): Promise<StoredWebhookEndpoint | null> {
    try {
      const rows = await this.conn
        .select()
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.id, id));
      return rows[0] ? this.mapWebhookRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getWebhookById', err);
    }
  }

  public async insertWebhookEndpoint(ep: StoredWebhookEndpoint): Promise<void> {
    try {
      await this.conn.insert(webhookEndpoints).values({
        id: ep.id,
        ownerId: ep.ownerId,
        label: ep.label,
        url: ep.url,
        mode: ep.mode,
        secretEnc: encryptAtRest(ep.secret),
        secretPrefix: ep.secretPrefix,
        eventsJson: JSON.stringify(ep.events),
        active: Boolean(ep.active),
        lastStatus: ep.lastStatus ?? null,
        lastDeliveryAt: ep.lastDeliveryAt ?? null,
        createdAt: ep.createdAt,
      });
    } catch (err) {
      this.wrapDbError('insertWebhookEndpoint', err);
    }
  }

  public async updateWebhookEndpoint(ep: StoredWebhookEndpoint): Promise<void> {
    try {
      await this.conn
        .update(webhookEndpoints)
        .set({
          label: ep.label,
          url: ep.url,
          mode: ep.mode,
          secretEnc: encryptAtRest(ep.secret),
          secretPrefix: ep.secretPrefix,
          eventsJson: JSON.stringify(ep.events),
          active: Boolean(ep.active),
          lastStatus: ep.lastStatus ?? null,
          lastDeliveryAt: ep.lastDeliveryAt ?? null,
        })
        .where(eq(webhookEndpoints.id, ep.id));
    } catch (err) {
      this.wrapDbError('updateWebhookEndpoint', err);
    }
  }

  public async deleteWebhookEndpoint(
    id: string,
    ownerId: string,
  ): Promise<StoredWebhookEndpoint | null> {
    try {
      const deleted = await this.conn
        .delete(webhookEndpoints)
        .where(and(eq(webhookEndpoints.id, id), eq(webhookEndpoints.ownerId, ownerId)))
        .returning();
      return deleted[0] ? this.mapWebhookRow(deleted[0]) : null;
    } catch (err) {
      this.wrapDbError('deleteWebhookEndpoint', err);
    }
  }

  private mapDeliveryRow(row: typeof webhookDeliveries.$inferSelect): StoredWebhookDelivery {
    return {
      id: row.id,
      ownerId: row.ownerId,
      endpointId: row.endpointId,
      endpointUrl: row.endpointUrl,
      eventId: row.eventId,
      eventType: row.eventType as WebhookEventType,
      sessionId: row.sessionId ?? undefined,
      status: row.status as StoredWebhookDelivery['status'],
      httpStatus: row.httpStatus ?? undefined,
      responseSnippet: row.responseSnippet ?? undefined,
      errorMessage: row.errorMessage ?? undefined,
      attemptCount: Number(row.attemptCount),
      maxAttempts: Number(row.maxAttempts),
      latencyMs: row.latencyMs ?? undefined,
      payloadJson: row.payloadJson,
      nextRetryAt: row.nextRetryAt ?? undefined,
      lockedUntil: row.lockedUntil !== null && row.lockedUntil !== undefined
        ? Number(row.lockedUntil)
        : undefined,
      createdAt: row.createdAt,
      deliveredAt: row.deliveredAt ?? undefined,
    };
  }

  public async insertDelivery(d: StoredWebhookDelivery): Promise<void> {
    try {
      await this.conn.insert(webhookDeliveries).values({
        id: d.id,
        ownerId: d.ownerId,
        endpointId: d.endpointId,
        endpointUrl: d.endpointUrl,
        eventId: d.eventId,
        eventType: d.eventType,
        sessionId: d.sessionId ?? null,
        status: d.status,
        httpStatus: d.httpStatus ?? null,
        responseSnippet: d.responseSnippet ?? null,
        errorMessage: d.errorMessage ?? null,
        attemptCount: d.attemptCount,
        maxAttempts: d.maxAttempts,
        latencyMs: d.latencyMs ?? null,
        payloadJson: d.payloadJson,
        nextRetryAt: d.nextRetryAt ?? null,
        lockedUntil: d.lockedUntil ?? null,
        createdAt: d.createdAt,
        deliveredAt: d.deliveredAt ?? null,
      });
    } catch (err) {
      this.wrapDbError('insertDelivery', err);
    }
  }

  public async updateDelivery(d: StoredWebhookDelivery): Promise<void> {
    try {
      await this.conn
        .update(webhookDeliveries)
        .set({
          status: d.status,
          httpStatus: d.httpStatus ?? null,
          responseSnippet: d.responseSnippet ?? null,
          errorMessage: d.errorMessage ?? null,
          attemptCount: d.attemptCount,
          maxAttempts: d.maxAttempts,
          latencyMs: d.latencyMs ?? null,
          nextRetryAt: d.nextRetryAt ?? null,
          lockedUntil: d.lockedUntil ?? null,
          deliveredAt: d.deliveredAt ?? null,
        })
        .where(eq(webhookDeliveries.id, d.id));
    } catch (err) {
      this.wrapDbError('updateDelivery', err);
    }
  }

  public async getDeliveriesForUser(ownerId: string, limit = 40): Promise<StoredWebhookDelivery[]> {
    try {
      const rows = await this.conn
        .select()
        .from(webhookDeliveries)
        .where(eq(webhookDeliveries.ownerId, ownerId))
        .orderBy(desc(webhookDeliveries.createdAt))
        .limit(limit);
      return rows.map((r) => this.mapDeliveryRow(r));
    } catch (err) {
      this.wrapDbError('getDeliveriesForUser', err);
    }
  }

  public async getDeliveryByIdForUser(
    id: string,
    ownerId: string,
  ): Promise<StoredWebhookDelivery | null> {
    try {
      const rows = await this.conn
        .select()
        .from(webhookDeliveries)
        .where(and(eq(webhookDeliveries.id, id), eq(webhookDeliveries.ownerId, ownerId)));
      return rows[0] ? this.mapDeliveryRow(rows[0]) : null;
    } catch (err) {
      this.wrapDbError('getDeliveryByIdForUser', err);
    }
  }

  public async claimDueWebhookDeliveries(limit = 10): Promise<StoredWebhookDelivery[]> {
    try {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const lockUntil = nowMs + 30_000;
      return await this.runInTransaction(async () => {
        const rows = await this.conn
          .select()
          .from(webhookDeliveries)
          .where(
            and(
              eq(webhookDeliveries.status, 'retrying'),
              isNotNull(webhookDeliveries.nextRetryAt),
              lte(webhookDeliveries.nextRetryAt, nowIso),
              sql`${webhookDeliveries.attemptCount} < ${webhookDeliveries.maxAttempts}`,
              or(isNull(webhookDeliveries.lockedUntil), lt(webhookDeliveries.lockedUntil, nowMs)),
            ),
          )
          .orderBy(webhookDeliveries.nextRetryAt)
          .limit(limit)
          .for('update', { skipLocked: true });

        const claimed: StoredWebhookDelivery[] = [];
        for (const row of rows) {
          const d = this.mapDeliveryRow(row);
          d.lockedUntil = lockUntil;
          d.nextRetryAt = undefined;
          await this.conn
            .update(webhookDeliveries)
            .set({ lockedUntil: lockUntil, nextRetryAt: null })
            .where(eq(webhookDeliveries.id, d.id));
          claimed.push(d);
        }
        return claimed;
      });
    } catch (err) {
      this.wrapDbError('claimDueWebhookDeliveries', err);
    }
  }

  public async insertSandboxInboxMessage(msg: StoredSandboxWebhookMessage): Promise<void> {
    try {
      await this.conn.insert(sandboxWebhookInbox).values({
        id: msg.id,
        ownerId: msg.ownerId,
        eventId: msg.eventId,
        eventType: msg.eventType,
        signatureHeader: msg.signatureHeader,
        signatureValid: Boolean(msg.signatureValid),
        payloadJson: msg.payloadJson,
        createdAt: msg.createdAt,
      });
    } catch (err) {
      this.wrapDbError('insertSandboxInboxMessage', err);
    }
  }

  public async getSandboxInboxForUser(
    ownerId: string,
    limit = 25,
  ): Promise<StoredSandboxWebhookMessage[]> {
    try {
      const rows = await this.conn
        .select()
        .from(sandboxWebhookInbox)
        .where(eq(sandboxWebhookInbox.ownerId, ownerId))
        .orderBy(desc(sandboxWebhookInbox.createdAt))
        .limit(limit);
      return rows.map((r) => ({
        id: r.id,
        ownerId: r.ownerId,
        eventId: r.eventId,
        eventType: r.eventType as WebhookEventType,
        signatureHeader: r.signatureHeader,
        signatureValid: Boolean(r.signatureValid),
        payloadJson: r.payloadJson,
        createdAt: r.createdAt,
      }));
    } catch (err) {
      this.wrapDbError('getSandboxInboxForUser', err);
    }
  }

  // --- Security Audit Events ---
  public async insertSecurityEvent(ev: StoredSecurityEvent): Promise<void> {
    try {
      await this.conn.insert(securityEvents).values({
        id: ev.id,
        userId: ev.userId,
        eventType: ev.eventType,
        method: ev.method,
        outcome: ev.outcome,
        detail: ev.detail,
        createdAt: ev.createdAt,
      });
    } catch (err) {
      this.wrapDbError('insertSecurityEvent', err);
    }
  }

  public async getSecurityEventsForUser(
    userId: string,
    limit = 30,
  ): Promise<StoredSecurityEvent[]> {
    try {
      const rows = await this.conn
        .select()
        .from(securityEvents)
        .where(eq(securityEvents.userId, userId))
        .orderBy(desc(securityEvents.createdAt))
        .limit(limit);
      return rows.map((r) => ({
        id: r.id,
        userId: r.userId,
        eventType: r.eventType as StoredSecurityEvent['eventType'],
        method: r.method as StoredSecurityEvent['method'],
        outcome: r.outcome as StoredSecurityEvent['outcome'],
        detail: r.detail,
        createdAt: r.createdAt,
      }));
    } catch (err) {
      this.wrapDbError('getSecurityEventsForUser', err);
    }
  }

  // --- Durable Auth Sessions, SCA, WebAuthn Challenges, OTPs & Idempotency ---
  public async saveSession(tokenHash: string, userId: string, expiresAt: number): Promise<void> {
    try {
      const now = Date.now();
      await this.runInTransaction(async () => {
        await this.conn.delete(sessions).where(lte(sessions.expiresAt, now));
        await this.conn.insert(sessions).values({
          tokenHash,
          userId,
          expiresAt,
          createdAt: now,
        });
        // Cap active sessions per user at 5 (evict oldest)
        const old = await this.conn
          .select({ tokenHash: sessions.tokenHash })
          .from(sessions)
          .where(eq(sessions.userId, userId))
          .orderBy(desc(sessions.createdAt))
          .offset(5);
        if (old.length > 0) {
          await this.conn
            .delete(sessions)
            .where(inArray(sessions.tokenHash, old.map((o) => o.tokenHash)));
        }
      });
    } catch (err) {
      this.wrapDbError('saveSession', err);
    }
  }

  public async getSessionUserId(rawToken: string): Promise<string | null> {
    try {
      const tokenHash = hashSha256(rawToken);
      const rows = await this.conn
        .select({ userId: sessions.userId, expiresAt: sessions.expiresAt })
        .from(sessions)
        .where(eq(sessions.tokenHash, tokenHash))
        .limit(1);
      const row = rows[0];
      if (!row) return null;
      if (Date.now() > Number(row.expiresAt)) {
        await this.conn.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
        return null;
      }
      return row.userId;
    } catch (err) {
      this.wrapDbError('getSessionUserId', err);
    }
  }

  public async deleteSession(rawToken: string): Promise<void> {
    try {
      await this.conn.delete(sessions).where(eq(sessions.tokenHash, hashSha256(rawToken)));
    } catch (err) {
      this.wrapDbError('deleteSession', err);
    }
  }

  public async revokeAllUserSessions(userId: string): Promise<void> {
    try {
      await this.conn.delete(sessions).where(eq(sessions.userId, userId));
    } catch (err) {
      this.wrapDbError('revokeAllUserSessions', err);
    }
  }

  public async saveScaAuthorization(tokenHash: string, record: ScaAuthRecord): Promise<void> {
    try {
      await this.conn.delete(scaAuthorizations).where(lte(scaAuthorizations.expiresAt, Date.now()));
      await this.conn.insert(scaAuthorizations).values({
        tokenHash,
        userId: record.userId,
        action: record.action,
        target: record.target,
        amountMinor: record.amountMinor,
        method: record.method,
        expiresAt: record.expiresAt,
      });
    } catch (err) {
      this.wrapDbError('saveScaAuthorization', err);
    }
  }

  public async consumeScaAuthorization(rawToken: string): Promise<ScaAuthRecord | null> {
    try {
      const tokenHash = hashSha256(rawToken);
      const deleted = await this.conn
        .delete(scaAuthorizations)
        .where(eq(scaAuthorizations.tokenHash, tokenHash))
        .returning();
      const row = deleted[0];
      if (!row || Date.now() > Number(row.expiresAt)) return null;
      return {
        userId: row.userId,
        action: row.action,
        target: row.target,
        amountMinor: Number(row.amountMinor),
        method: row.method === 'biometric' ? 'biometric' : 'pin',
        expiresAt: Number(row.expiresAt),
      };
    } catch (err) {
      this.wrapDbError('consumeScaAuthorization', err);
    }
  }

  public async saveWebAuthnChallenge(record: WebAuthnChallengeRecord): Promise<void> {
    try {
      await this.conn
        .delete(webauthnChallenges)
        .where(lte(webauthnChallenges.expiresAt, Date.now()));
      await this.conn.insert(webauthnChallenges).values({
        challengeId: record.challengeId,
        challenge: record.challenge,
        userId: record.userId ?? null,
        rpId: record.rpId,
        type: record.type,
        expiresAt: record.expiresAt,
      });
    } catch (err) {
      this.wrapDbError('saveWebAuthnChallenge', err);
    }
  }

  public async consumeWebAuthnChallenge(
    challengeId: string,
  ): Promise<WebAuthnChallengeRecord | null> {
    try {
      const deleted = await this.conn
        .delete(webauthnChallenges)
        .where(eq(webauthnChallenges.challengeId, challengeId))
        .returning();
      const row = deleted[0];
      if (!row || Date.now() > Number(row.expiresAt)) return null;
      return {
        challengeId: row.challengeId,
        challenge: row.challenge,
        userId: row.userId ?? undefined,
        rpId: row.rpId,
        type: row.type === 'register' ? 'register' : 'login',
        expiresAt: Number(row.expiresAt),
      };
    } catch (err) {
      this.wrapDbError('consumeWebAuthnChallenge', err);
    }
  }

  public async savePinResetOtp(
    userId: string,
    otpHash: string,
    otpSalt: string,
    expiresAt: number,
  ): Promise<void> {
    try {
      await this.conn
        .insert(pinResetOtps)
        .values({
          userId,
          otpHash,
          otpSalt,
          attempts: 0,
          expiresAt,
        })
        .onConflictDoUpdate({
          target: pinResetOtps.userId,
          set: { otpHash, otpSalt, attempts: 0, expiresAt },
        });
    } catch (err) {
      this.wrapDbError('savePinResetOtp', err);
    }
  }

  public async getPinResetOtp(userId: string) {
    try {
      const rows = await this.conn
        .select()
        .from(pinResetOtps)
        .where(eq(pinResetOtps.userId, userId))
        .limit(1);
      const r = rows[0];
      if (!r) return undefined;
      return {
        user_id: r.userId,
        otp_hash: r.otpHash,
        otp_salt: r.otpSalt,
        attempts: Number(r.attempts),
        expires_at: Number(r.expiresAt),
      };
    } catch (err) {
      this.wrapDbError('getPinResetOtp', err);
    }
  }

  /** Counts one try at a code and answers with how many there are now: too many to go on when the code is gone. */
  public async incrementPinResetOtpAttempts(userId: string): Promise<number> {
    try {
      const rows = await this.conn
        .update(pinResetOtps)
        .set({ attempts: sql`${pinResetOtps.attempts} + 1` })
        .where(eq(pinResetOtps.userId, userId))
        .returning({ attempts: pinResetOtps.attempts });
      return rows[0] ? Number(rows[0].attempts) : Infinity;
    } catch (err) {
      this.wrapDbError('incrementPinResetOtpAttempts', err);
    }
  }

  public async deletePinResetOtp(userId: string): Promise<void> {
    try {
      await this.conn.delete(pinResetOtps).where(eq(pinResetOtps.userId, userId));
    } catch (err) {
      this.wrapDbError('deletePinResetOtp', err);
    }
  }

  public async savePinResetToken(
    rawToken: string,
    userId: string,
    expiresAt: number,
  ): Promise<void> {
    try {
      await this.conn.delete(pinResetTokens).where(lte(pinResetTokens.expiresAt, Date.now()));
      await this.conn.insert(pinResetTokens).values({
        tokenHash: hashSha256(rawToken),
        userId,
        expiresAt,
      });
    } catch (err) {
      this.wrapDbError('savePinResetToken', err);
    }
  }

  public async consumePinResetToken(rawToken: string): Promise<{ userId: string } | null> {
    try {
      const deleted = await this.conn
        .delete(pinResetTokens)
        .where(eq(pinResetTokens.tokenHash, hashSha256(rawToken)))
        .returning();
      const row = deleted[0];
      if (!row || Date.now() > Number(row.expiresAt)) return null;
      return { userId: row.userId };
    } catch (err) {
      this.wrapDbError('consumePinResetToken', err);
    }
  }

  public async acquireIdempotencyLock(params: {
    cacheKey: string;
    requestHash: string;
    lockTtlMs?: number;
    ttlMs?: number;
  }): Promise<IdempotencyAcquireResult> {
    const now = Date.now();
    const lockTtlMs = params.lockTtlMs ?? 60_000;
    const ttlMs = params.ttlMs ?? 24 * 60 * 60 * 1000;

    try {
      return await this.runInTransaction(async () => {
        await this.conn.delete(idempotencyKeys).where(lte(idempotencyKeys.expiresAt, now));

        // Atomic insert-if-absent avoids concurrent duplicate lock creation races in PostgreSQL
        const inserted = await this.conn
          .insert(idempotencyKeys)
          .values({
            cacheKey: params.cacheKey,
            requestHash: params.requestHash,
            state: 'processing',
            status: 0,
            bodyJson: '',
            lockedUntil: now + lockTtlMs,
            createdAt: now,
            expiresAt: now + ttlMs,
          })
          .onConflictDoNothing({ target: idempotencyKeys.cacheKey })
          .returning({ cacheKey: idempotencyKeys.cacheKey });

        if (inserted.length > 0) {
          return { outcome: 'acquired' };
        }

        const existingRows = await this.conn
          .select()
          .from(idempotencyKeys)
          .where(eq(idempotencyKeys.cacheKey, params.cacheKey))
          .for('update');
        const existing = existingRows[0];

        if (!existing) {
          await this.conn.insert(idempotencyKeys).values({
            cacheKey: params.cacheKey,
            requestHash: params.requestHash,
            state: 'processing',
            status: 0,
            bodyJson: '',
            lockedUntil: now + lockTtlMs,
            createdAt: now,
            expiresAt: now + ttlMs,
          });
          return { outcome: 'acquired' };
        }

        if (existing.requestHash && existing.requestHash !== params.requestHash) {
          return { outcome: 'mismatch' };
        }

        if (existing.state === 'completed') {
          return {
            outcome: 'replay',
            status: Number(existing.status),
            body: existing.bodyJson ? JSON.parse(existing.bodyJson) : null,
          };
        }

        if (Number(existing.lockedUntil) > now) {
          const retryAfterSec = Math.max(
            1,
            Math.ceil((Number(existing.lockedUntil) - now) / 1000),
          );
          return { outcome: 'in_progress', retryAfterSec };
        }

        // Stale lock recovery if a previous worker terminated mid-flight
        await this.conn
          .update(idempotencyKeys)
          .set({
            state: 'processing',
            status: 0,
            bodyJson: '',
            lockedUntil: now + lockTtlMs,
            expiresAt: now + ttlMs,
          })
          .where(eq(idempotencyKeys.cacheKey, params.cacheKey));
        return { outcome: 'acquired' };
      });
    } catch (err) {
      this.wrapDbError('acquireIdempotencyLock', err);
    }
  }

  public async completeIdempotencyLock(
    cacheKey: string,
    status: number,
    body: unknown,
    ttlMs = 24 * 60 * 60 * 1000,
  ): Promise<void> {
    try {
      const now = Date.now();
      await this.conn
        .update(idempotencyKeys)
        .set({
          state: 'completed',
          status,
          bodyJson: JSON.stringify(body ?? null),
          lockedUntil: 0,
          expiresAt: now + ttlMs,
        })
        .where(eq(idempotencyKeys.cacheKey, cacheKey));
    } catch (err) {
      this.wrapDbError('completeIdempotencyLock', err);
    }
  }

  public async releaseIdempotencyLock(cacheKey: string): Promise<void> {
    try {
      await this.conn
        .delete(idempotencyKeys)
        .where(
          and(
            eq(idempotencyKeys.cacheKey, cacheKey),
            eq(idempotencyKeys.state, 'processing'),
          ),
        );
    } catch (err) {
      this.wrapDbError('releaseIdempotencyLock', err);
    }
  }
}
