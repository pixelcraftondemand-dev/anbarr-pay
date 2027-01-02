import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  AnbarrDatabase,
  IdempotencyAcquireResult,
  ScaAuthRecord,
  StoredAgent,
  StoredBill,
  StoredHelpMessage,
  StoredCard,
  StoredCheckoutSession,
  StoredFundraiser,
  StoredFundraiserDonation,
  StoredFundraiserReport,
  StoredFundraiserUpdate,
  StoredBankCard,
  StoredLoan,
  StoredOsusuGroup,
  StoredOsusuMember,
  StoredOsusuPayment,
  StoredListing,
  StoredMerchantKey,
  StoredMerchantPayout,
  StoredMeter,
  StoredOrder,
  StoredPaymentRequest,
  StoredRailMovement,
  RailMovementKind,
  StoredRecipient,
  StoredSandboxWebhookMessage,
  StoredSecurityEvent,
  StoredTransaction,
  StoredUser,
  StoredWalletLink,
  StoredEmbedChallenge,
  StoredWebhookDelivery,
  StoredWebhookEndpoint,
  WebAuthnChallengeRecord,
  WithOwner,
} from '../../server/db';
import { emptyAccountShell, isClosedAccount, toMinor, walletPulse, type ClosedAccount, type WalletPulse } from '../../server/db';
import { hashSha256 } from '../../server/security';
import { inDirectory, sortDirectory, type DirectoryQuery } from '../../server/fundraiserDirectory';

interface MemorySession {
  tokenHash: string;
  userId: string;
  expiresAt: number;
  createdAt: number;
}

interface MemoryPinResetOtp {
  user_id: string;
  otp_hash: string;
  otp_salt: string;
  attempts: number;
  expires_at: number;
}

interface MemoryPinResetToken {
  tokenHash: string;
  userId: string;
  expiresAt: number;
}

interface MemoryIdempotencyRow {
  cacheKey: string;
  requestHash: string;
  state: 'processing' | 'completed';
  status: number;
  bodyJson: string;
  lockedUntil: number;
  createdAt: number;
  expiresAt: number;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export class MemoryAnbarrDatabase {
  private users = new Map<string, StoredUser>();
  private transactions = new Map<string, StoredTransaction>();
  private orders = new Map<string, StoredOrder>();
  private listings = new Map<string, StoredListing>();
  private paymentRequests = new Map<string, StoredPaymentRequest>();
  private cards = new Map<string, StoredCard>();
  private recipients = new Map<string, StoredRecipient>();
  private meters = new Map<string, StoredMeter>();
  private merchantKeys = new Map<string, StoredMerchantKey>();
  private checkoutSessions = new Map<string, StoredCheckoutSession>();
  private webhookEndpoints = new Map<string, StoredWebhookEndpoint>();
  private webhookDeliveries = new Map<string, StoredWebhookDelivery>();
  private sandboxInbox: StoredSandboxWebhookMessage[] = [];
  private securityEvents: StoredSecurityEvent[] = [];
  private sessions = new Map<string, MemorySession>();
  private scaAuths = new Map<string, ScaAuthRecord>();
  private webauthnChallenges = new Map<string, WebAuthnChallengeRecord>();
  private pinResetOtps = new Map<string, MemoryPinResetOtp>();
  private pinResetTokens = new Map<string, MemoryPinResetToken>();
  private idempotency = new Map<string, MemoryIdempotencyRow>();
  private railMovements = new Map<string, StoredRailMovement>();
  private railEvents = new Set<string>();
  private merchantPayouts = new Map<string, StoredMerchantPayout>();
  private walletLinks = new Map<string, StoredWalletLink>();
  private embedChallenges = new Map<string, StoredEmbedChallenge>();
  private fundraisers = new Map<string, StoredFundraiser>();
  private fundraiserDonations = new Map<string, StoredFundraiserDonation>();
  private fundraiserUpdates: StoredFundraiserUpdate[] = [];
  private fundraiserReports: StoredFundraiserReport[] = [];
  private fundraiserPhotos = new Map<string, { mime: string; dataBase64: string }>();

  private lending = { loans: [] as StoredLoan[], lenders: [] as string[], cards: [] as StoredBankCard[] };
  private osusu = { groups: [] as StoredOsusuGroup[], members: [] as StoredOsusuMember[], payments: [] as StoredOsusuPayment[] };

  private closedAccounts = new Map<string, ClosedAccount>();
  private agents = new Map<string, StoredAgent>();
  private bills = new Map<string, StoredBill>();
  private helpMessages = new Map<string, StoredHelpMessage>();
  private settings = new Map<string, string>();

  private txQueue: Promise<void> = Promise.resolve();
  private txScope = new AsyncLocalStorage<true>();

  public asAnbarrDatabase(): AnbarrDatabase {
    return this as unknown as AnbarrDatabase;
  }

  private captureSnapshot() {
    return {
      users: clone(Array.from(this.users.entries())),
      transactions: clone(Array.from(this.transactions.entries())),
      orders: clone(Array.from(this.orders.entries())),
      listings: clone(Array.from(this.listings.entries())),
      paymentRequests: clone(Array.from(this.paymentRequests.entries())),
      cards: clone(Array.from(this.cards.entries())),
      checkoutSessions: clone(Array.from(this.checkoutSessions.entries())),
      railMovements: clone(Array.from(this.railMovements.entries())),
      merchantPayouts: clone(Array.from(this.merchantPayouts.entries())),
      walletLinks: clone(Array.from(this.walletLinks.entries())),
      fundraisers: clone(Array.from(this.fundraisers.entries())),
      fundraiserDonations: clone(Array.from(this.fundraiserDonations.entries())),
      osusu: clone(this.osusu),
      lending: clone(this.lending),
      scaAuths: clone(Array.from(this.scaAuths.entries())),
      pinResetOtps: clone(Array.from(this.pinResetOtps.entries())),
      pinResetTokens: clone(Array.from(this.pinResetTokens.entries())),
      securityEvents: clone(this.securityEvents),
      agents: clone(Array.from(this.agents.entries())),
      bills: clone(Array.from(this.bills.entries())),
      helpMessages: clone(Array.from(this.helpMessages.entries())),
      settings: clone(Array.from(this.settings.entries())),
    };
  }

  private restoreSnapshot(snap: ReturnType<MemoryAnbarrDatabase['captureSnapshot']>) {
    this.users = new Map(snap.users);
    this.transactions = new Map(snap.transactions);
    this.orders = new Map(snap.orders);
    this.listings = new Map(snap.listings);
    this.paymentRequests = new Map(snap.paymentRequests);
    this.cards = new Map(snap.cards);
    this.checkoutSessions = new Map(snap.checkoutSessions);
    this.railMovements = new Map(snap.railMovements);
    this.merchantPayouts = new Map(snap.merchantPayouts);
    this.walletLinks = new Map(snap.walletLinks);
    this.fundraisers = new Map(snap.fundraisers);
    this.fundraiserDonations = new Map(snap.fundraiserDonations);
    this.osusu = snap.osusu;
    this.lending = snap.lending;
    this.scaAuths = new Map(snap.scaAuths);
    this.pinResetOtps = new Map(snap.pinResetOtps);
    this.pinResetTokens = new Map(snap.pinResetTokens);
    this.securityEvents = snap.securityEvents;
    this.agents = new Map(snap.agents);
    this.bills = new Map(snap.bills);
    this.helpMessages = new Map(snap.helpMessages);
    this.settings = new Map(snap.settings);
  }

  public async updateTransactionStatus(id: string, status: StoredTransaction['status']): Promise<void> {
    const tx = this.transactions.get(id);
    if (tx) this.transactions.set(id, { ...tx, status });
  }

  public async setReceiptToken(id: string, receiptToken: string): Promise<void> {
    const tx = this.transactions.get(id);
    if (tx) this.transactions.set(id, { ...tx, receiptToken });
  }

  // ---------------- mobile-money rail movements ----------------

  public async insertRailMovement(m: StoredRailMovement): Promise<boolean> {
    for (const existing of this.railMovements.values()) {
      if (
        existing.kind === m.kind &&
        (existing.userId ?? null) === (m.userId ?? null) &&
        existing.idempotencyKey === m.idempotencyKey
      ) {
        return false;
      }
    }
    this.railMovements.set(m.id, clone(m));
    return true;
  }

  public async updateRailMovement(m: StoredRailMovement): Promise<void> {
    this.railMovements.set(m.id, clone(m));
  }

  public async setRailMovementProviderRef(id: string, providerRef: string, at: string): Promise<boolean> {
    const m = this.railMovements.get(id);
    if (!m || m.providerRef) return false;
    m.providerRef = providerRef;
    m.updatedAt = at;
    return true;
  }

  public async getRailMovement(id: string): Promise<StoredRailMovement | null> {
    const m = this.railMovements.get(id);
    return m ? clone(m) : null;
  }

  public async getRailMovementByProviderRef(providerRef: string): Promise<StoredRailMovement | null> {
    for (const m of this.railMovements.values()) {
      if (m.providerRef === providerRef) return clone(m);
    }
    return null;
  }

  public async getRailMovementByKey(
    kind: RailMovementKind,
    userId: string | null,
    idempotencyKey: string,
  ): Promise<StoredRailMovement | null> {
    for (const m of this.railMovements.values()) {
      if (m.kind === kind && (m.userId ?? null) === userId && m.idempotencyKey === idempotencyKey) return clone(m);
    }
    return null;
  }

  public async listRailMovementsForSession(sessionId: string): Promise<StoredRailMovement[]> {
    return Array.from(this.railMovements.values())
      .filter((m) => m.sessionId === sessionId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((m) => clone(m));
  }

  public async listUnsentPayouts(beforeIso: string, limit = 50, userId?: string): Promise<StoredRailMovement[]> {
    return Array.from(this.railMovements.values())
      .filter(
        (m) =>
          (!userId || m.userId === userId) &&
          (m.kind === 'withdrawal' || m.kind === 'refund_payout') &&
          m.status === 'processing' &&
          !m.providerRef &&
          m.updatedAt < beforeIso,
      )
      .slice(0, limit)
      .map((m) => clone(m));
  }

  public async listWaitingPayouts(limit = 50, userId?: string): Promise<StoredRailMovement[]> {
    return Array.from(this.railMovements.values())
      .filter((m) => (!userId || m.userId === userId) && (m.kind === 'withdrawal' || m.kind === 'refund_payout') && m.status === 'processing' && m.providerRef)
      .slice(0, limit)
      .map((m) => clone(m));
  }

  public async getWalletPulse(userId: string): Promise<WalletPulse | null> {
    const u = this.users.get(userId);
    if (!u) return null;
    const payments = Array.from(this.transactions.values()).filter((t) => t.userId === userId);
    const newest = [...payments].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    const latest = (stamps: string[]) => stamps.sort().at(-1);
    const moves = Array.from(this.railMovements.values()).filter((m) => m.userId === userId);
    const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    const waiting = moves.filter((m) => m.kind === 'deposit' && m.status === 'processing' && m.providerRef && m.createdAt >= since);
    return walletPulse({
      balanceMinor: toMinor(u.balance),
      waitingTopUps: waiting.length,
      newAnswers: Array.from(this.helpMessages.values()).filter((m) => m.userId === userId && m.status === 'answered' && !m.readAt).length,
      marks: [
        toMinor(u.reservedBalance), u.kycTier, u.name, newest?.id,
        payments.filter((t) => t.status === 'pending' || t.status === 'in_escrow').length,
        latest(Array.from(this.orders.values()).filter((o) => o.buyerId === userId || o.sellerId === userId).map((o) => o.updatedAt)),
        latest(moves.filter((m) => m.status !== 'processing').map((m) => m.updatedAt)), this.agents.get(userId)?.updatedAt,
      ],
    });
  }

  public async listWaitingCollections(beforeIso: string, limit = 50, where: { userId?: string; sessionId?: string; since?: string } = {}): Promise<StoredRailMovement[]> {
    return Array.from(this.railMovements.values())
      .filter(
        (m) =>
          (m.kind === 'deposit' || m.kind === 'checkout_collection' || m.kind === 'fundraiser_donation') &&
          m.status === 'processing' &&
          m.providerRef &&
          !m.failureReason &&
          m.network !== 'card' &&
          m.updatedAt < beforeIso &&
          (!where.since || m.createdAt >= where.since) &&
          (!where.userId || m.userId === where.userId) &&
          (!where.sessionId || m.sessionId === where.sessionId),
      )
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
      .slice(0, limit)
      .map((m) => clone(m));
  }

  public async touchRailMovement(id: string, at: string): Promise<void> {
    const m = this.railMovements.get(id);
    if (m) m.updatedAt = at;
  }

  public async claimRailWebhookEvent(provider: string, eventId: string): Promise<boolean> {
    const key = `${provider}:${eventId}`;
    if (this.railEvents.has(key)) return false;
    this.railEvents.add(key);
    return true;
  }

  public async releaseRailWebhookEvent(provider: string, eventId: string): Promise<void> {
    this.railEvents.delete(`${provider}:${eventId}`);
  }

  // ---------------- merchant wallet links ----------------

  public async insertWalletLink(l: StoredWalletLink): Promise<void> {
    this.walletLinks.set(l.id, clone(l));
  }

  public async updateWalletLink(l: StoredWalletLink): Promise<void> {
    const existing = this.walletLinks.get(l.id);
    if (existing) this.walletLinks.set(l.id, clone({ ...existing, userId: l.userId, status: l.status, decidedAt: l.decidedAt }));
  }

  public async getWalletLink(id: string): Promise<StoredWalletLink | null> {
    const l = this.walletLinks.get(id);
    return l ? clone(l) : null;
  }

  public async listWalletLinkRequests(userId: string, nowIso: string): Promise<StoredWalletLink[]> {
    return Array.from(this.walletLinks.values())
      .filter((l) => l.candidateUserId === userId && l.status === 'pending' && l.expiresAt > nowIso)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 5)
      .map((l) => clone(l));
  }

  // ---------------- embedded checkout codes ----------------

  public async insertEmbedChallenge(c: StoredEmbedChallenge): Promise<void> {
    this.embedChallenges.set(c.id, clone(c));
  }

  public async updateEmbedChallenge(c: StoredEmbedChallenge): Promise<void> {
    const existing = this.embedChallenges.get(c.id);
    if (existing) this.embedChallenges.set(c.id, clone({ ...existing, ...c }));
  }

  public async getEmbedChallenge(id: string): Promise<StoredEmbedChallenge | null> {
    const c = this.embedChallenges.get(id);
    return c ? clone(c) : null;
  }

  public async countEmbedChallengesForSession(sessionId: string): Promise<number> {
    return Array.from(this.embedChallenges.values()).filter((c) => c.sessionId === sessionId).length;
  }

  public async countEmbedChallengesForIdentifier(identifierHash: string, sinceIso: string): Promise<number> {
    return Array.from(this.embedChallenges.values()).filter(
      (c) => c.identifierHash === identifierHash && c.createdAt >= sinceIso,
    ).length;
  }

  // ---------------- merchant payouts ----------------

  public async insertMerchantPayout(p: StoredMerchantPayout): Promise<boolean> {
    for (const existing of this.merchantPayouts.values()) {
      if (existing.merchantId === p.merchantId && existing.idempotencyKey === p.idempotencyKey) return false;
    }
    this.merchantPayouts.set(p.id, clone(p));
    return true;
  }

  public async updateMerchantPayout(p: StoredMerchantPayout): Promise<void> {
    const existing = this.merchantPayouts.get(p.id);
    if (existing) this.merchantPayouts.set(p.id, clone({ ...existing, ...p }));
  }

  public async getMerchantPayout(id: string): Promise<StoredMerchantPayout | null> {
    const p = this.merchantPayouts.get(id);
    return p ? clone(p) : null;
  }

  public async getMerchantPayoutByKey(merchantId: string, idempotencyKey: string): Promise<StoredMerchantPayout | null> {
    for (const p of this.merchantPayouts.values()) {
      if (p.merchantId === merchantId && p.idempotencyKey === idempotencyKey) return clone(p);
    }
    return null;
  }

  public async listMerchantPayouts(
    merchantId: string,
    opts: { reference?: string; status?: string; limit?: number; offset?: number } = {},
  ): Promise<StoredMerchantPayout[]> {
    const offset = Math.max(0, opts.offset ?? 0);
    const limit = Math.min(100, Math.max(1, opts.limit ?? 25));
    return Array.from(this.merchantPayouts.values())
      .filter((p) => p.merchantId === merchantId)
      .filter((p) => !opts.reference || p.reference === opts.reference)
      .filter((p) => !opts.status || p.status === opts.status)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(offset, offset + limit)
      .map((p) => clone(p));
  }

  public async getMerchantPayoutTotalSince(merchantId: string, sinceIso: string): Promise<number> {
    let minor = 0;
    for (const p of this.merchantPayouts.values()) {
      if (p.merchantId === merchantId && p.status !== 'failed' && p.createdAt >= sinceIso) minor += Math.round(p.debit * 100);
    }
    return minor / 100;
  }

  /** Test helper: every rail movement. */
  public allRailMovements(): StoredRailMovement[] {
    return Array.from(this.railMovements.values()).map((m) => clone(m));
  }

  // ---------------- bank cards and loans ----------------

  public async listCardPayments(userId: string, sinceIso: string): Promise<StoredRailMovement[]> {
    return this.allRailMovements().filter((m) => m.userId === userId && m.kind === 'deposit' && m.network === 'card' && m.createdAt >= sinceIso);
  }

  public async listWaitingCardPayments(sinceIso: string): Promise<StoredRailMovement[]> {
    return this.allRailMovements().filter((m) => m.network === 'card' && m.status === 'processing' && m.providerRef && m.createdAt >= sinceIso);
  }

  public async listBankCards(userId: string): Promise<StoredBankCard[]> {
    return clone(this.lending.cards.filter((c) => c.userId === userId)).sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
  }

  public async saveBankCard(c: StoredBankCard): Promise<void> {
    const had = this.lending.cards.find((x) => x.userId === c.userId && x.scheme === c.scheme && x.last4 === c.last4);
    if (had) had.lastUsedAt = c.lastUsedAt;
    else this.lending.cards.push(clone(c));
  }

  public async deleteBankCard(userId: string, id: string): Promise<void> {
    this.lending.cards = this.lending.cards.filter((c) => c.userId !== userId || c.id !== id);
  }

  public async insertLoan(l: StoredLoan): Promise<void> {
    if (this.lending.loans.some((x) => x.borrowerId === l.borrowerId && (x.status === 'waiting' || x.status === 'running'))) throw new Error('duplicate open loan');
    this.lending.loans.unshift(clone(l));
  }

  public async updateLoan(l: StoredLoan): Promise<void> {
    this.lending.loans = this.lending.loans.map((x) => (x.id === l.id ? clone(l) : x));
  }

  public async getLoan(id: string): Promise<StoredLoan | null> {
    const l = this.lending.loans.find((x) => x.id === id);
    return l ? clone(l) : null;
  }

  public async listLoans(where: { borrowerId?: string; lenderId?: string; status?: StoredLoan['status'] }): Promise<StoredLoan[]> {
    return clone(this.lending.loans.filter((l) =>
      (!where.borrowerId || l.borrowerId === where.borrowerId) && (!where.lenderId || l.lenderId === where.lenderId) && (!where.status || l.status === where.status)));
  }

  public async countFinishedLoans(ids: string[]): Promise<Map<string, number>> {
    return new Map(ids.map((id) => [id, this.lending.loans.filter((l) => l.borrowerId === id && l.status === 'finished').length]));
  }

  public async isLender(userId: string): Promise<boolean> {
    return this.lending.lenders.includes(userId);
  }

  public async countLenders(): Promise<number> {
    return this.lending.lenders.length;
  }

  public async setLender(userId: string, on: boolean): Promise<void> {
    this.lending.lenders = this.lending.lenders.filter((id) => id !== userId);
    if (on) this.lending.lenders.push(userId);
  }

  // ---------------- osusu ----------------

  public async insertOsusuGroup(g: StoredOsusuGroup): Promise<void> {
    this.osusu.groups.unshift(clone(g));
  }

  public async updateOsusuGroup(g: StoredOsusuGroup): Promise<void> {
    this.osusu.groups = this.osusu.groups.map((x) => (x.id === g.id ? clone(g) : x));
  }

  public async getOsusuGroup(where: { id: string } | { code: string }): Promise<StoredOsusuGroup | null> {
    const g = this.osusu.groups.find((x) => ('id' in where ? x.id === where.id : x.code === where.code));
    return g ? clone(g) : null;
  }

  public async listOsusuGroupsFor(userId: string): Promise<StoredOsusuGroup[]> {
    return clone(this.osusu.groups.filter((g) => this.osusu.members.some((m) => m.groupId === g.id && m.userId === userId)));
  }

  public async insertOsusuMember(m: StoredOsusuMember): Promise<void> {
    if (this.osusu.members.some((x) => x.groupId === m.groupId && x.userId === m.userId)) throw new Error('duplicate member');
    this.osusu.members.push(clone(m));
  }

  public async updateOsusuMember(m: StoredOsusuMember): Promise<void> {
    this.osusu.members = this.osusu.members.map((x) => (x.groupId === m.groupId && x.userId === m.userId ? clone(m) : x));
  }

  public async deleteOsusuMember(groupId: string, userId: string): Promise<void> {
    this.osusu.members = this.osusu.members.filter((x) => x.groupId !== groupId || x.userId !== userId);
  }

  public async listOsusuMembers(groupId: string): Promise<StoredOsusuMember[]> {
    return clone(this.osusu.members.filter((m) => m.groupId === groupId));
  }

  public async insertOsusuPayment(p: StoredOsusuPayment): Promise<void> {
    if (this.osusu.payments.some((x) => x.groupId === p.groupId && x.round === p.round && x.userId === p.userId && x.status !== 'returned')) throw new Error('duplicate payment');
    this.osusu.payments.push(clone(p));
  }

  public async listOsusuPayments(groupId: string): Promise<StoredOsusuPayment[]> {
    return clone(this.osusu.payments.filter((p) => p.groupId === groupId));
  }

  public async settleOsusuPayments(groupId: string, round: number, status: 'paid_out' | 'returned'): Promise<void> {
    for (const p of this.osusu.payments) if (p.groupId === groupId && p.round === round && p.status === 'held') p.status = status;
  }

  public async clearOsusuDebt(id: string): Promise<void> {
    for (const p of this.osusu.payments) if (p.id === id && p.status === 'owed') p.status = 'paid_out';
  }

  public async getOsusuDebt(userId: string): Promise<number> {
    return this.osusu.payments.filter((p) => p.userId === userId && p.status === 'owed').reduce((sum, p) => sum + p.amount, 0);
  }

  public async listOsusuToSettle(): Promise<StoredOsusuGroup[]> {
    return clone(this.osusu.groups.filter((g) => g.status === 'running' || this.osusu.payments.some((p) => p.groupId === g.id && p.status === 'owed')));
  }

  // ---------------- fundraisers ----------------

  public async insertFundraiser(f: StoredFundraiser): Promise<void> {
    this.fundraisers.set(f.id, clone({ ...f, listed: f.listed !== false }));
  }

  public async updateFundraiser(f: StoredFundraiser): Promise<void> {
    if (this.fundraisers.has(f.id)) this.fundraisers.set(f.id, clone(f));
  }

  public async getFundraiserById(id: string): Promise<StoredFundraiser | null> {
    const f = this.fundraisers.get(id);
    return f ? clone(f) : null;
  }

  public async searchFundraisers(
    query: Pick<DirectoryQuery, 'words' | 'category' | 'includeFinished' | 'sort' | 'limit' | 'offset'>,
    nowIso: string,
  ): Promise<{ fundraisers: StoredFundraiser[]; total: number }> {
    const matched = sortDirectory(
      Array.from(this.fundraisers.values()).filter((f) => inDirectory(f, query, nowIso)),
      query.sort,
    );
    return {
      fundraisers: matched.slice(query.offset, query.offset + query.limit).map((f) => clone(f)),
      total: matched.length,
    };
  }

  public async listFundraisers(opts: { status?: StoredFundraiser['status']; organiserId?: string; limit?: number } = {}): Promise<StoredFundraiser[]> {
    return Array.from(this.fundraisers.values())
      .filter((f) => (!opts.status || f.status === opts.status) && (!opts.organiserId || f.organiserId === opts.organiserId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, Math.min(200, opts.limit ?? 50))
      .map((f) => clone(f));
  }

  public async insertFundraiserDonation(d: StoredFundraiserDonation): Promise<void> {
    this.fundraiserDonations.set(d.id, clone(d));
  }

  public async updateFundraiserDonation(d: StoredFundraiserDonation): Promise<void> {
    const existing = this.fundraiserDonations.get(d.id);
    if (existing) this.fundraiserDonations.set(d.id, { ...existing, status: d.status, transactionId: d.transactionId });
  }

  public async getFundraiserDonationByMovement(railMovementId: string): Promise<StoredFundraiserDonation | null> {
    const d = Array.from(this.fundraiserDonations.values()).find((x) => x.railMovementId === railMovementId);
    return d ? clone(d) : null;
  }

  public async listFundraiserDonations(fundraiserId: string, limit = 20): Promise<StoredFundraiserDonation[]> {
    return Array.from(this.fundraiserDonations.values())
      .filter((d) => d.fundraiserId === fundraiserId && d.status === 'completed')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((d) => clone(d));
  }

  public async insertFundraiserUpdate(u: StoredFundraiserUpdate): Promise<void> {
    this.fundraiserUpdates.push(clone(u));
  }

  public async listFundraiserUpdates(fundraiserId: string, limit = 20): Promise<StoredFundraiserUpdate[]> {
    return this.fundraiserUpdates
      .filter((u) => u.fundraiserId === fundraiserId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((u) => clone(u));
  }

  public async insertFundraiserReport(r: StoredFundraiserReport): Promise<void> {
    this.fundraiserReports.push(clone(r));
  }

  public async listFundraiserReports(fundraiserId?: string, limit = 50): Promise<StoredFundraiserReport[]> {
    return this.fundraiserReports
      .filter((r) => !fundraiserId || r.fundraiserId === fundraiserId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((r) => clone(r));
  }

  public async closeFundraiserReports(fundraiserId: string): Promise<void> {
    for (const r of this.fundraiserReports) if (r.fundraiserId === fundraiserId) r.status = 'closed';
  }

  public async saveFundraiserPhoto(fundraiserId: string, mime: string, dataBase64: string): Promise<void> {
    this.fundraiserPhotos.set(fundraiserId, { mime, dataBase64 });
  }

  public async getFundraiserPhoto(fundraiserId: string): Promise<{ mime: string; dataBase64: string } | null> {
    return this.fundraiserPhotos.get(fundraiserId) ?? null;
  }

  public async getFundraiserPayoutsSince(userId: string, sinceIso: string): Promise<number> {
    let minor = 0;
    for (const tx of this.transactions.values()) {
      if (tx.userId === userId && tx.type === 'fundraiser_payout' && tx.createdAt >= sinceIso) minor += Math.round(tx.amount * 100);
    }
    return minor / 100;
  }

  /** One after the other, like rows that are locked. Only what is called from inside joins in. */
  public async runInTransaction<T>(fn: () => Promise<T>): Promise<T> {
    if (this.txScope.getStore()) {
      return fn();
    }

    let releaseLock!: () => void;
    const prev = this.txQueue;
    this.txQueue = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    await prev;

    const snapshot = this.captureSnapshot();
    try {
      return await this.txScope.run(true, fn);
    } catch (err) {
      this.restoreSnapshot(snapshot);
      throw err;
    } finally {
      releaseLock();
    }
  }

  public async getUserById(id: string): Promise<StoredUser | null> {
    const u = this.users.get(id);
    return u ? clone(u) : null;
  }

  public async getUsersByIdsForUpdate(ids: string[]): Promise<Map<string, StoredUser>> {
    const uniqueSortedIds = Array.from(new Set(ids)).sort();
    const map = new Map<string, StoredUser>();
    for (const id of uniqueSortedIds) {
      const u = this.users.get(id);
      if (u && !isClosedAccount(u)) map.set(id, clone(u));
    }
    return map;
  }

  public async getUserByUid(uid: string): Promise<StoredUser | null> {
    for (const u of this.users.values()) {
      if (u.uid === uid) return clone(u);
    }
    return null;
  }

  public async getUserByEmailOrHandle(identifier: string): Promise<StoredUser | null> {
    const clean = identifier.trim().toLowerCase();
    const cleanHandle = clean.replace(/^@+/, '');
    for (const u of this.users.values()) {
      if (u.email === clean || u.handle === cleanHandle) return isClosedAccount(u) ? null : clone(u);
    }
    return null;
  }

  public async findUserByHandleOrEmailExact(handle: string, email: string): Promise<StoredUser | null> {
    for (const u of this.users.values()) {
      if (u.handle === handle || u.email === email) return clone(u);
    }
    return null;
  }

  public async getUserByEmailExact(email: string): Promise<StoredUser | null> {
    const clean = email.trim().toLowerCase();
    if (!clean) return null;
    for (const u of this.users.values()) {
      if (u.email === clean) return clone(u);
    }
    return null;
  }

  public async getUsersByPhone(phone: string, limit = 3): Promise<StoredUser[]> {
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 7) return [];
    return Array.from(this.users.values())
      .filter((u) => u.phone.replace(/\D/g, '') === digits)
      .slice(0, limit)
      .map((u) => clone(u));
  }

  public async getUserByPhone(phone: string): Promise<StoredUser | null> {
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 7) return null;
    for (const u of this.users.values()) {
      if (u.phone.replace(/\D/g, '') === digits) return clone(u);
    }
    return null;
  }

  public async getUserByAccountNumber(number: string): Promise<StoredUser | null> {
    for (const u of this.users.values()) if (u.accountNumber === number) return clone(u);
    return null;
  }

  public async giveAccountNumber(userId: string, number: string): Promise<string | null> {
    const user = this.users.get(userId);
    if (!user || user.accountNumber) return user?.accountNumber ?? null;
    if (await this.getUserByAccountNumber(number)) return null;
    user.accountNumber = number;
    return number;
  }

  public async insertUser(user: StoredUser): Promise<void> {
    this.users.set(user.id, clone(user));
  }

  public async updateUser(user: StoredUser): Promise<void> {
    if (!this.txScope.getStore()) {
      throw new Error('Financial user balance updates must execute inside an active database transaction.');
    }
    if (Math.round(user.balance * 100) < 0 || Math.round(user.reservedBalance * 100) < 0) {
      throw new Error('Wallet balance and reserve cannot be negative.');
    }
    if (user.balance + user.reservedBalance > 0 && isClosedAccount(user)) {
      throw new Error('This Anbarr Pay account was deleted, so it cannot receive money.');
    }
    this.users.set(user.id, clone(user));
  }

  public async updateUserSecurityState(user: StoredUser): Promise<void> {
    const current = this.users.get(user.id);
    if (!current) return;
    const updated = clone(user);
    updated.balance = current.balance;
    updated.reservedBalance = current.reservedBalance;
    this.users.set(user.id, updated);
  }

  public async resetUserCredentials(userId: string, passwordHash: string, passwordSalt: string): Promise<void> {
    const u = this.users.get(userId);
    if (!u) return;
    Object.assign(u, {
      passwordHash,
      passwordSalt,
      pinHash: undefined,
      pinSalt: undefined,
      failedPinAttempts: 0,
      totalFailedPinAttempts: 0,
      pinLockedUntil: undefined,
      pinLockoutTier: 0,
      biometricPreviewEnabled: false,
      biometricCredentials: [],
    });
  }

  public async countPaymentsInProgress(userId: string): Promise<number> {
    const moving = Array.from(this.railMovements.values()).filter(
      (m) => m.userId === userId && (m.status === 'pending' || m.status === 'processing'),
    );
    const counted = new Set(moving.map((m) => m.transactionId));
    const pending = Array.from(this.transactions.values()).filter(
      (t) => t.userId === userId && t.status === 'pending' && !counted.has(t.id),
    );
    return moving.length + pending.length;
  }

  public async listRefundHolds(merchantId: string | null, opts: { paidBefore?: string } = {}): Promise<StoredCheckoutSession[]> {
    return Array.from(this.checkoutSessions.values())
      .filter(
        (s) =>
          (merchantId === null || s.merchantId === merchantId) && s.status === 'paid' && !s.escrow &&
          s.reservedAmount > 0 && Boolean(s.paidAt) && (!opts.paidBefore || s.paidAt! <= opts.paidBefore),
      )
      .map((s) => clone(s));
  }

  public async listShopsWithDueRefundHolds(paidBefore: string): Promise<string[]> {
    return [...new Set((await this.listRefundHolds(null, { paidBefore })).map((s) => s.merchantId))];
  }

  public async countHeldCheckouts(userId: string): Promise<number> {
    return Array.from(this.checkoutSessions.values()).filter(
      (s) => (s.merchantId === userId || s.payerId === userId) && s.escrowStatus === 'held',
    ).length;
  }

  public async isHandleRetired(handle: string): Promise<boolean> {
    return Array.from(this.closedAccounts.values()).some((c) => c.handle === handle);
  }

  public async closeAccount(user: StoredUser, closed: ClosedAccount, shellHandle: string): Promise<void> {
    const id = user.id;
    const drop = <T>(map: Map<string, T>, mine: (value: T, key: string) => boolean) => {
      for (const [key, value] of map) if (mine(value, key)) map.delete(key);
    };
    this.closedAccounts.set(id, clone(closed));
    const shell = emptyAccountShell(user, shellHandle);
    this.users.set(id, shell);
    drop(this.sessions, (s) => s.userId === id);
    drop(this.scaAuths, (s) => s.userId === id);
    drop(this.webauthnChallenges, (c) => c.userId === id);
    drop(this.pinResetTokens, (t) => t.userId === id);
    drop(this.pinResetOtps, (_, key) => [id, `ONB:email:${user.email}`, `ONB:phone:${user.phone}`].includes(key));
    drop(this.merchantKeys, (k) => k.ownerId === id);
    drop(this.recipients, (r) => r.ownerId === id);
    drop(this.meters, (m) => m.ownerId === id);
    drop(this.cards, (c) => c.userId === id);
    this.lending.cards = this.lending.cards.filter((c) => c.userId !== id);
    await this.setLender(id, false);
    for (const l of this.lending.loans) {
      if (l.borrowerId === id) Object.assign(l, { borrowerName: shell.name, borrowerHandle: `@${shell.handle}`, business: '', purpose: '' });
      if (l.lenderId === id) l.lenderName = shell.name;
    }
    drop(this.listings, (l) => l.sellerId === id);
    drop(this.agents, (a) => a.userId === id);
    drop(this.helpMessages, (m) => m.userId === id);
    drop(this.paymentRequests, (p) => p.creatorId === id);
    drop(this.webhookEndpoints, (w) => w.ownerId === id);
    drop(this.webhookDeliveries, (d) => d.ownerId === id);
    drop(this.checkoutSessions, (s) => s.merchantId === id && (s.status === 'open' || s.status === 'expired'));
    drop(this.idempotency, (_, key) => key.includes(`:user:${id}:`) || key.includes(`:merchant:${id}:`));
    this.sandboxInbox = this.sandboxInbox.filter((m) => m.ownerId !== id);
    this.securityEvents = this.securityEvents.filter((e) => e.userId !== id);
    for (const f of this.fundraisers.values()) {
      if (f.organiserId !== id) continue;
      this.fundraiserPhotos.delete(f.id);
      this.fundraiserUpdates = this.fundraiserUpdates.filter((u) => u.fundraiserId !== f.id);
      Object.assign(f, {
        organiserName: shell.name,
        organiserHandle: `@${shell.handle}`,
        story: '',
        beneficiaryName: '',
        location: '',
        photoVersion: 0,
        status: 'taken_down',
        takedownReason: 'The organiser deleted their account.',
        updatedAt: closed.deletedAt,
      });
    }
    for (const d of this.fundraiserDonations.values()) {
      if (d.donorUserId !== id) continue;
      Object.assign(d, { donorName: 'A supporter', donorHandle: undefined, isAnonymous: true, message: undefined });
    }
  }

  /** Test helper: everything stored, as text, to look for details that should be gone. */
  public dump(opts: { except?: string[] } = {}): string {
    const all = Object.entries(this)
      .filter(([name]) => !['txQueue', 'txScope', ...(opts.except ?? [])].includes(name))
      .map(([name, value]) => [name, value instanceof Map ? Array.from(value.entries()) : value instanceof Set ? [...value] : value]);
    return JSON.stringify(Object.fromEntries(all));
  }

  /** Test helper: the kept record of a deleted account. */
  public closedAccount(userId: string): ClosedAccount | undefined {
    return this.closedAccounts.get(userId);
  }

  public async getUserDailyOutflow(userId: string): Promise<number> {
    const sinceIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    let total = 0;
    for (const tx of this.transactions.values()) {
      if (
        tx.userId === userId &&
        tx.direction === 'debit' &&
        tx.status !== 'refunded' &&
        tx.status !== 'failed' &&
        tx.createdAt >= sinceIso
      ) {
        total += tx.amount + tx.fee;
      }
    }
    return Math.round(total * 100) / 100;
  }

  public async insertTransaction(tx: StoredTransaction): Promise<void> {
    this.transactions.set(tx.id, clone(tx));
  }

  public async getUserTransactions(
    userId: string,
    opts: { limit?: number; offset?: number; q?: string; filter?: string } = {},
  ): Promise<{ transactions: StoredTransaction[]; total: number; hasMore: boolean }> {
    const limit = Math.min(50, Math.max(1, opts.limit ?? 15));
    const offset = Math.max(0, opts.offset ?? 0);
    const qLower = opts.q?.toLowerCase();

    const filtered = Array.from(this.transactions.values())
      .filter((tx) => {
        if (tx.userId !== userId) return false;
        if (opts.filter === 'credit' && tx.direction !== 'credit') return false;
        if (opts.filter === 'debit' && tx.direction !== 'debit') return false;
        if (
          opts.filter === 'escrow' &&
          tx.type !== 'escrow_hold' &&
          tx.type !== 'escrow_release' &&
          tx.type !== 'escrow_refund'
        ) {
          return false;
        }
        if (qLower) {
          const hay = [tx.counterpartyName, tx.counterpartyHandle ?? '', tx.note, tx.id]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(qLower)) return false;
        }
        return true;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const slice = filtered.slice(offset, offset + limit).map(clone);
    return {
      transactions: slice,
      total: filtered.length,
      hasMore: offset + slice.length < filtered.length,
    };
  }

  public async findTransactionForMerchant(
    txOrOrderId: string,
    merchantId: string,
  ): Promise<StoredTransaction | null> {
    for (const tx of this.transactions.values()) {
      if (tx.userId === merchantId && (tx.id === txOrOrderId || tx.orderId === txOrOrderId)) {
        return clone(tx);
      }
    }
    return null;
  }

  public async updateEscrowHoldTxStatus(
    orderId: string,
    buyerId: string,
    status: StoredTransaction['status'],
  ): Promise<void> {
    for (const tx of this.transactions.values()) {
      if (tx.orderId === orderId && tx.userId === buyerId && tx.type === 'escrow_hold') {
        tx.status = status;
      }
    }
  }

  public async insertOrder(order: StoredOrder): Promise<void> {
    this.orders.set(order.id, clone(order));
  }

  public async getOrderById(id: string): Promise<StoredOrder | null> {
    const o = this.orders.get(id);
    return o ? clone(o) : null;
  }

  public async getUserOrders(userId: string): Promise<StoredOrder[]> {
    return Array.from(this.orders.values())
      .filter((o) => o.buyerId === userId || o.sellerId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(clone);
  }

  public async getUserEscrowHeldBalance(buyerId: string): Promise<number> {
    let sum = 0;
    for (const o of this.orders.values()) {
      if (o.buyerId === buyerId && o.status === 'in_escrow') sum += o.totalAmount;
    }
    return Math.round(sum * 100) / 100;
  }

  public async updateOrder(order: StoredOrder): Promise<void> {
    this.orders.set(order.id, clone(order));
  }

  public async listProblemOrders(limit = 50): Promise<StoredOrder[]> {
    return Array.from(this.orders.values())
      .filter((o) => o.status === 'in_escrow' && o.problemAt)
      .sort((a, b) => a.problemAt!.localeCompare(b.problemAt!))
      .slice(0, limit)
      .map(clone);
  }

  private withOwner<T extends { userId: string }>(row: T): WithOwner<T> {
    const owner = this.users.get(row.userId)!;
    return { ...clone(row), ownerName: owner.name, ownerHandle: owner.handle };
  }

  public async getAgent(userId: string): Promise<StoredAgent | null> {
    const agent = this.agents.get(userId);
    return agent ? clone(agent) : null;
  }

  public async saveAgent(agent: StoredAgent): Promise<void> {
    this.agents.set(agent.userId, clone(agent));
  }

  public async listAgents(status: StoredAgent['status'], limit = 200): Promise<Array<WithOwner<StoredAgent>>> {
    return Array.from(this.agents.values())
      .filter((a) => a.status === status)
      .sort((a, b) => a.area.localeCompare(b.area) || a.shopName.localeCompare(b.shopName))
      .slice(0, limit)
      .map((a) => this.withOwner(a));
  }

  public async insertBill(bill: StoredBill): Promise<void> {
    this.bills.set(bill.id, clone(bill));
  }

  public async updateBill(bill: StoredBill): Promise<void> {
    this.bills.set(bill.id, clone(bill));
  }

  public async getBill(id: string): Promise<StoredBill | null> {
    const bill = this.bills.get(id);
    return bill ? clone(bill) : null;
  }

  public async listBills(opts: { status?: StoredBill['status']; userId?: string; limit?: number } = {}): Promise<Array<WithOwner<StoredBill>>> {
    const oldestFirst = opts.status === 'waiting' ? 1 : -1;
    return Array.from(this.bills.values())
      .filter((b) => (!opts.status || b.status === opts.status) && (!opts.userId || b.userId === opts.userId))
      .sort((a, b) => oldestFirst * a.createdAt.localeCompare(b.createdAt))
      .slice(0, opts.limit ?? 50)
      .map((b) => this.withOwner(b));
  }

  public async insertHelpMessage(message: StoredHelpMessage): Promise<void> {
    this.helpMessages.set(message.id, clone(message));
  }

  public async updateHelpMessage(message: StoredHelpMessage): Promise<void> {
    this.helpMessages.set(message.id, clone(message));
  }

  public async getHelpMessage(id: string): Promise<StoredHelpMessage | null> {
    const message = this.helpMessages.get(id);
    return message ? clone(message) : null;
  }

  public async listHelpMessages(
    opts: { status?: StoredHelpMessage['status']; userId?: string; limit?: number } = {},
  ): Promise<Array<StoredHelpMessage & { ownerName?: string; ownerHandle?: string }>> {
    const oldestFirst = opts.status === 'waiting' ? 1 : -1;
    return Array.from(this.helpMessages.values())
      .filter((m) => (!opts.status || m.status === opts.status) && (!opts.userId || m.userId === opts.userId))
      .sort((a, b) => oldestFirst * a.createdAt.localeCompare(b.createdAt))
      .slice(0, opts.limit ?? 50)
      .map((m) => {
        const owner = m.userId ? this.users.get(m.userId) : undefined;
        return { ...clone(m), ownerName: owner?.name, ownerHandle: owner?.handle };
      });
  }

  public async markHelpAnswersRead(userId: string, at: string): Promise<void> {
    for (const m of this.helpMessages.values()) {
      if (m.userId === userId && m.status === 'answered' && !m.readAt) m.readAt = at;
    }
  }

  public async getSettings(): Promise<Record<string, string>> {
    return Object.fromEntries(this.settings);
  }

  public async setSetting(name: string, value: string): Promise<void> {
    this.settings.set(name, value);
  }

  public async getActiveListings(opts: {
    limit: number;
    offset: number;
    q?: string;
    category?: string;
  }): Promise<{ listings: StoredListing[]; total: number; hasMore: boolean }> {
    const qLower = opts.q?.toLowerCase();
    const filtered = Array.from(this.listings.values())
      .filter((l) => {
        if (!l.active) return false;
        if (opts.category && opts.category !== 'All' && l.category !== opts.category) return false;
        if (qLower) {
          const hay = [l.title, l.description, l.sellerName, l.sellerHandle]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(qLower)) return false;
        }
        return true;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const slice = filtered.slice(opts.offset, opts.offset + opts.limit).map(clone);
    return {
      listings: slice,
      total: filtered.length,
      hasMore: opts.offset + slice.length < filtered.length,
    };
  }

  public async insertListing(listing: StoredListing): Promise<void> {
    this.listings.set(listing.id, clone(listing));
  }

  public async getListingById(id: string): Promise<StoredListing | null> {
    const l = this.listings.get(id);
    return l ? clone(l) : null;
  }

  public async deactivateListing(id: string): Promise<void> {
    const l = this.listings.get(id);
    if (l) l.active = false;
  }

  public async getUserPaymentRequests(userId: string): Promise<StoredPaymentRequest[]> {
    return Array.from(this.paymentRequests.values())
      .filter((pr) => pr.creatorId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(clone);
  }

  public async getPaymentRequestByCode(code: string): Promise<StoredPaymentRequest | null> {
    const pr = this.paymentRequests.get(code);
    return pr ? clone(pr) : null;
  }

  public async insertPaymentRequest(pr: StoredPaymentRequest): Promise<void> {
    this.paymentRequests.set(pr.code, clone(pr));
  }

  public async markPaymentRequestPaid(
    code: string,
    paidByHandle: string,
    paidAt: string,
  ): Promise<void> {
    const pr = this.paymentRequests.get(code);
    if (pr) {
      pr.status = 'paid';
      pr.paidByHandle = paidByHandle;
      pr.paidAt = paidAt;
    }
  }

  public async cancelPaymentRequest(code: string, creatorId: string): Promise<boolean> {
    const pr = this.paymentRequests.get(code);
    if (!pr || pr.creatorId !== creatorId || pr.status !== 'open') return false;
    pr.status = 'cancelled';
    return true;
  }

  public async getUserCards(userId: string): Promise<StoredCard[]> {
    return Array.from(this.cards.values())
      .filter((c) => c.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(clone);
  }

  public async getCardByIdForUser(cardId: string, userId: string): Promise<StoredCard | null> {
    const c = this.cards.get(cardId);
    return c && c.userId === userId ? clone(c) : null;
  }

  public async insertCard(card: StoredCard): Promise<void> {
    this.cards.set(card.id, clone(card));
  }

  public async updateCardSettings(
    cardId: string,
    userId: string,
    settings: { frozen?: boolean; monthlyLimit?: number },
  ): Promise<void> {
    const card = this.cards.get(cardId);
    if (!card || card.userId !== userId) return;
    if (settings.frozen !== undefined) card.frozen = Boolean(settings.frozen);
    if (settings.monthlyLimit !== undefined) card.monthlyLimit = settings.monthlyLimit;
  }

  public async updateCard(card: StoredCard): Promise<void> {
    this.cards.set(card.id, clone(card));
  }

  public async getUserRecipients(ownerId: string): Promise<StoredRecipient[]> {
    return Array.from(this.recipients.values())
      .filter((r) => r.ownerId === ownerId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(clone);
  }

  public async insertRecipient(rec: StoredRecipient): Promise<void> {
    this.recipients.set(rec.id, clone(rec));
  }

  public async deleteRecipient(id: string, ownerId: string): Promise<boolean> {
    const r = this.recipients.get(id);
    if (!r || r.ownerId !== ownerId) return false;
    return this.recipients.delete(id);
  }

  public async getUserMeters(ownerId: string): Promise<StoredMeter[]> {
    return Array.from(this.meters.values())
      .filter((m) => m.ownerId === ownerId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(clone);
  }

  public async getMeterByIdForUser(id: string, ownerId: string): Promise<StoredMeter | null> {
    const m = this.meters.get(id);
    return m && m.ownerId === ownerId ? clone(m) : null;
  }

  public async insertMeter(m: StoredMeter): Promise<void> {
    this.meters.set(m.id, clone(m));
  }

  public async deleteMeter(id: string, ownerId: string): Promise<boolean> {
    const m = this.meters.get(id);
    if (!m || m.ownerId !== ownerId) return false;
    return this.meters.delete(id);
  }

  public async getActiveKeysForUser(ownerId: string): Promise<StoredMerchantKey[]> {
    return Array.from(this.merchantKeys.values())
      .filter((k) => k.ownerId === ownerId && k.active)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(clone);
  }

  public async getAllActiveKeys(): Promise<StoredMerchantKey[]> {
    return Array.from(this.merchantKeys.values())
      .filter((k) => k.active)
      .map(clone);
  }

  public async getKeyByIdForUser(id: string, ownerId: string): Promise<StoredMerchantKey | null> {
    const k = this.merchantKeys.get(id);
    return k && k.ownerId === ownerId && k.active ? clone(k) : null;
  }

  public async getKeyByPublicKey(
    publicKey: string,
    requireActive = false,
  ): Promise<StoredMerchantKey | null> {
    for (const k of this.merchantKeys.values()) {
      if (k.publicKey === publicKey && (!requireActive || k.active)) return clone(k);
    }
    return null;
  }

  public async insertMerchantKey(k: StoredMerchantKey): Promise<void> {
    this.merchantKeys.set(k.id, clone(k));
  }

  public async updateMerchantKey(k: StoredMerchantKey): Promise<void> {
    this.merchantKeys.set(k.id, clone(k));
  }

  public async insertCheckoutSession(s: StoredCheckoutSession): Promise<void> {
    this.checkoutSessions.set(s.id, clone(s));
  }

  public async updateCheckoutApproval(
    id: string,
    fields: {
      approvalUserId?: string | null;
      approvalRequestedAt?: string | null;
      approvalRequests?: number;
      approvalDeclined?: boolean;
    },
  ): Promise<boolean> {
    const s = this.checkoutSessions.get(id);
    if (!s || s.status !== 'open') return false;
    if (fields.approvalUserId !== undefined) s.approvalUserId = fields.approvalUserId ?? undefined;
    if (fields.approvalRequestedAt !== undefined) s.approvalRequestedAt = fields.approvalRequestedAt ?? undefined;
    if (fields.approvalRequests !== undefined) s.approvalRequests = fields.approvalRequests;
    if (fields.approvalDeclined !== undefined) s.approvalDeclined = fields.approvalDeclined;
    return true;
  }

  public async updateCheckoutSession(s: StoredCheckoutSession): Promise<void> {
    this.checkoutSessions.set(s.id, clone(s));
  }

  public async listApprovalRequests(userId: string, nowIso: string): Promise<StoredCheckoutSession[]> {
    return Array.from(this.checkoutSessions.values())
      .filter((s) => s.approvalUserId === userId && s.status === 'open' && !s.approvalDeclined && s.expiresAt > nowIso)
      .sort((a, b) => (b.approvalRequestedAt ?? '').localeCompare(a.approvalRequestedAt ?? ''))
      .slice(0, 5)
      .map(clone);
  }

  public async getCheckoutSessionById(id: string): Promise<StoredCheckoutSession | null> {
    const s = this.checkoutSessions.get(id);
    return s ? clone(s) : null;
  }

  public async findCheckoutSessionForMerchant(opts: {
    merchantId: string;
    sessionId?: string;
    transactionId?: string;
  }): Promise<StoredCheckoutSession | null> {
    for (const s of this.checkoutSessions.values()) {
      if (s.merchantId !== opts.merchantId) continue;
      if (opts.sessionId && s.id === opts.sessionId) return clone(s);
      if (opts.transactionId && s.transactionId === opts.transactionId) return clone(s);
    }
    return null;
  }

  public async listMerchantSessions(
    merchantId: string,
    opts: { status?: string; reference?: string; limit?: number; offset?: number } = {},
  ) {
    const limit = Math.min(100, Math.max(1, opts.limit ?? 30));
    const offset = Math.max(0, opts.offset ?? 0);
    const filtered = Array.from(this.checkoutSessions.values())
      .filter((s) => {
        if (s.merchantId !== merchantId) return false;
        if (opts.status && s.status !== opts.status) return false;
        if (opts.reference && s.reference !== opts.reference) return false;
        return true;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const slice = filtered.slice(offset, offset + limit).map(clone);
    return {
      sessions: slice,
      total: filtered.length,
      hasMore: offset + slice.length < filtered.length,
    };
  }

  public async expireStaleMerchantSessions(merchantId: string): Promise<StoredCheckoutSession[]> {
    const nowIso = new Date().toISOString();
    const expired: StoredCheckoutSession[] = [];
    for (const s of this.checkoutSessions.values()) {
      if (s.merchantId === merchantId && s.status === 'open' && s.expiresAt < nowIso) {
        s.status = 'expired';
        expired.push(clone(s));
      }
    }
    return expired;
  }

  public async getWebhooksForUser(ownerId: string): Promise<StoredWebhookEndpoint[]> {
    return Array.from(this.webhookEndpoints.values())
      .filter((w) => w.ownerId === ownerId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(clone);
  }

  public async getWebhookById(id: string): Promise<StoredWebhookEndpoint | null> {
    const w = this.webhookEndpoints.get(id);
    return w ? clone(w) : null;
  }

  public async insertWebhookEndpoint(ep: StoredWebhookEndpoint): Promise<void> {
    this.webhookEndpoints.set(ep.id, clone(ep));
  }

  public async updateWebhookEndpoint(ep: StoredWebhookEndpoint): Promise<void> {
    this.webhookEndpoints.set(ep.id, clone(ep));
  }

  public async deleteWebhookEndpoint(
    id: string,
    ownerId: string,
  ): Promise<StoredWebhookEndpoint | null> {
    const w = this.webhookEndpoints.get(id);
    if (!w || w.ownerId !== ownerId) return null;
    this.webhookEndpoints.delete(id);
    return clone(w);
  }

  public async insertDelivery(d: StoredWebhookDelivery): Promise<void> {
    this.webhookDeliveries.set(d.id, clone(d));
  }

  public async updateDelivery(d: StoredWebhookDelivery): Promise<void> {
    this.webhookDeliveries.set(d.id, clone(d));
  }

  public async getDeliveriesForUser(ownerId: string, limit = 40): Promise<StoredWebhookDelivery[]> {
    return Array.from(this.webhookDeliveries.values())
      .filter((d) => d.ownerId === ownerId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map(clone);
  }

  public async getDeliveryByIdForUser(
    id: string,
    ownerId: string,
  ): Promise<StoredWebhookDelivery | null> {
    const d = this.webhookDeliveries.get(id);
    return d && d.ownerId === ownerId ? clone(d) : null;
  }

  public async claimDueWebhookDeliveries(limit = 10): Promise<StoredWebhookDelivery[]> {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const lockUntil = nowMs + 30_000;
    const due = Array.from(this.webhookDeliveries.values())
      .filter(
        (d) =>
          d.status === 'retrying' &&
          d.nextRetryAt &&
          d.nextRetryAt <= nowIso &&
          d.attemptCount < d.maxAttempts &&
          (!d.lockedUntil || d.lockedUntil < nowMs),
      )
      .sort((a, b) => (a.nextRetryAt || '').localeCompare(b.nextRetryAt || ''))
      .slice(0, limit);

    return due.map((d) => {
      d.lockedUntil = lockUntil;
      d.nextRetryAt = undefined;
      return clone(d);
    });
  }

  public async insertSandboxInboxMessage(msg: StoredSandboxWebhookMessage): Promise<void> {
    this.sandboxInbox.push(clone(msg));
  }

  public async getSandboxInboxForUser(
    ownerId: string,
    limit = 25,
  ): Promise<StoredSandboxWebhookMessage[]> {
    return this.sandboxInbox
      .filter((m) => m.ownerId === ownerId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map(clone);
  }

  public async insertSecurityEvent(ev: StoredSecurityEvent): Promise<void> {
    this.securityEvents.push(clone(ev));
  }

  public async getSecurityEventsForUser(
    userId: string,
    limit = 30,
  ): Promise<StoredSecurityEvent[]> {
    return this.securityEvents
      .filter((e) => e.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map(clone);
  }

  public async saveSession(tokenHash: string, userId: string, expiresAt: number): Promise<void> {
    const now = Date.now();
    for (const [k, s] of this.sessions.entries()) {
      if (s.expiresAt <= now) this.sessions.delete(k);
    }
    this.sessions.set(tokenHash, { tokenHash, userId, expiresAt, createdAt: now });
    const userSessions = Array.from(this.sessions.values())
      .filter((s) => s.userId === userId)
      .sort((a, b) => b.createdAt - a.createdAt);
    for (const extra of userSessions.slice(5)) {
      this.sessions.delete(extra.tokenHash);
    }
  }

  public async getSessionUserId(rawToken: string): Promise<string | null> {
    const tokenHash = hashSha256(rawToken);
    const s = this.sessions.get(tokenHash);
    if (!s) return null;
    if (Date.now() > s.expiresAt) {
      this.sessions.delete(tokenHash);
      return null;
    }
    return s.userId;
  }

  public async deleteSession(rawToken: string): Promise<void> {
    this.sessions.delete(hashSha256(rawToken));
  }

  public async revokeAllUserSessions(userId: string): Promise<void> {
    for (const [k, s] of this.sessions.entries()) {
      if (s.userId === userId) this.sessions.delete(k);
    }
  }

  public async saveScaAuthorization(tokenHash: string, record: ScaAuthRecord): Promise<void> {
    const now = Date.now();
    for (const [k, v] of this.scaAuths.entries()) {
      if (v.expiresAt <= now) this.scaAuths.delete(k);
    }
    this.scaAuths.set(tokenHash, clone(record));
  }

  public async consumeScaAuthorization(rawToken: string): Promise<ScaAuthRecord | null> {
    const tokenHash = hashSha256(rawToken);
    const rec = this.scaAuths.get(tokenHash);
    this.scaAuths.delete(tokenHash);
    if (!rec || Date.now() > rec.expiresAt) return null;
    return clone(rec);
  }

  public async saveWebAuthnChallenge(record: WebAuthnChallengeRecord): Promise<void> {
    const now = Date.now();
    for (const [k, v] of this.webauthnChallenges.entries()) {
      if (v.expiresAt <= now) this.webauthnChallenges.delete(k);
    }
    this.webauthnChallenges.set(record.challengeId, clone(record));
  }

  public async consumeWebAuthnChallenge(
    challengeId: string,
  ): Promise<WebAuthnChallengeRecord | null> {
    const rec = this.webauthnChallenges.get(challengeId);
    this.webauthnChallenges.delete(challengeId);
    if (!rec || Date.now() > rec.expiresAt) return null;
    return clone(rec);
  }

  public async savePinResetOtp(
    userId: string,
    otpHash: string,
    otpSalt: string,
    expiresAt: number,
  ): Promise<void> {
    this.pinResetOtps.set(userId, {
      user_id: userId,
      otp_hash: otpHash,
      otp_salt: otpSalt,
      attempts: 0,
      expires_at: expiresAt,
    });
  }

  public async getPinResetOtp(userId: string): Promise<MemoryPinResetOtp | undefined> {
    const otp = this.pinResetOtps.get(userId);
    return otp ? clone(otp) : undefined;
  }

  public async incrementPinResetOtpAttempts(userId: string): Promise<number> {
    const otp = this.pinResetOtps.get(userId);
    return otp ? (otp.attempts += 1) : Infinity;
  }

  public async deletePinResetOtp(userId: string): Promise<void> {
    this.pinResetOtps.delete(userId);
  }

  public async savePinResetToken(
    rawToken: string,
    userId: string,
    expiresAt: number,
  ): Promise<void> {
    const tokenHash = hashSha256(rawToken);
    this.pinResetTokens.set(tokenHash, { tokenHash, userId, expiresAt });
  }

  public async consumePinResetToken(rawToken: string): Promise<{ userId: string } | null> {
    const tokenHash = hashSha256(rawToken);
    const row = this.pinResetTokens.get(tokenHash);
    this.pinResetTokens.delete(tokenHash);
    if (!row || Date.now() > row.expiresAt) return null;
    return { userId: row.userId };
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

    for (const [k, row] of this.idempotency.entries()) {
      if (row.expiresAt <= now) this.idempotency.delete(k);
    }

    const existing = this.idempotency.get(params.cacheKey);
    if (!existing) {
      this.idempotency.set(params.cacheKey, {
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
        status: existing.status,
        body: existing.bodyJson ? JSON.parse(existing.bodyJson) : null,
      };
    }

    if (existing.lockedUntil > now) {
      return {
        outcome: 'in_progress',
        retryAfterSec: Math.max(1, Math.ceil((existing.lockedUntil - now) / 1000)),
      };
    }

    existing.state = 'processing';
    existing.status = 0;
    existing.bodyJson = '';
    existing.lockedUntil = now + lockTtlMs;
    existing.expiresAt = now + ttlMs;
    return { outcome: 'acquired' };
  }

  public async completeIdempotencyLock(
    cacheKey: string,
    status: number,
    body: unknown,
    ttlMs = 24 * 60 * 60 * 1000,
  ): Promise<void> {
    const existing = this.idempotency.get(cacheKey);
    if (!existing) return;
    existing.state = 'completed';
    existing.status = status;
    existing.bodyJson = JSON.stringify(body ?? null);
    existing.lockedUntil = 0;
    existing.expiresAt = Date.now() + ttlMs;
  }

  public async releaseIdempotencyLock(cacheKey: string): Promise<void> {
    const existing = this.idempotency.get(cacheKey);
    if (existing && existing.state === 'processing') {
      this.idempotency.delete(cacheKey);
    }
  }
}

/** A phone number of its own for each test user: one number belongs to one account. */
export function testPhone(handle: string): string {
  return `+23276${String(parseInt(hashSha256(handle).slice(0, 8), 16) % 1_000_000).padStart(6, '0')}`;
}
