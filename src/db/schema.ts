import { relations, sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  uid: text('uid').unique(),
  name: text('name').notNull(),
  handle: text('handle').notNull().unique(),
  email: text('email').notNull().unique(),
  phone: text('phone').notNull().default(''),
  role: text('role').notNull(),
  kycTier: text('kyc_tier').notNull().default('standard'),
  idReference: text('id_reference'),
  passwordHash: text('password_hash').notNull(),
  passwordSalt: text('password_salt').notNull(),
  pinHash: text('pin_hash'),
  pinSalt: text('pin_salt'),
  failedPinAttempts: integer('failed_pin_attempts').notNull().default(0),
  totalFailedPinAttempts: integer('total_failed_pin_attempts').notNull().default(0),
  pinLockedUntil: bigint('pin_locked_until', { mode: 'number' }),
  pinLockoutTier: integer('pin_lockout_tier').notNull().default(0),
  biometricPreviewEnabled: boolean('biometric_preview_enabled').notNull().default(false),
  biometricCredentialsJson: text('biometric_credentials_json').notNull().default('[]'),
  balanceMinor: bigint('balance_minor', { mode: 'number' }).notNull().default(0),
  reservedBalanceMinor: bigint('reserved_balance_minor', { mode: 'number' }).notNull().default(0),
  createdAt: text('created_at').notNull(),
  /** 10 digits people can pay (src/lib/accountNumber.ts). Empty until the account first needs it. */
  accountNumber: text('account_number').unique('uq_users_account_number'),
});

export const transactions = pgTable(
  'transactions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    status: text('status').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    feeMinor: bigint('fee_minor', { mode: 'number' }).notNull().default(0),
    direction: text('direction').notNull(),
    channel: text('channel').notNull(),
    counterpartyName: text('counterparty_name').notNull(),
    counterpartyHandle: text('counterparty_handle'),
    note: text('note').notNull(),
    orderId: text('order_id'),
    receiptToken: text('receipt_token'),
    createdAt: text('created_at').notNull(),
    balanceAfterMinor: bigint('balance_after_minor', { mode: 'number' }).notNull(),
  },
  (table) => [index('idx_tx_user_created').on(table.userId, table.createdAt)],
);

export const listings = pgTable('listings', {
  id: text('id').primaryKey(),
  sellerId: text('seller_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  sellerName: text('seller_name').notNull(),
  sellerHandle: text('seller_handle').notNull(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  category: text('category').notNull(),
  priceMinor: bigint('price_minor', { mode: 'number' }).notNull(),
  escrowEnabled: boolean('escrow_enabled').notNull().default(true),
  active: boolean('active').notNull().default(true),
  createdAt: text('created_at').notNull(),
});

export const orders = pgTable('orders', {
  id: text('id').primaryKey(),
  listingId: text('listing_id'),
  title: text('title').notNull(),
  buyerId: text('buyer_id').notNull(),
  buyerName: text('buyer_name').notNull(),
  buyerHandle: text('buyer_handle').notNull(),
  sellerId: text('seller_id').notNull(),
  sellerName: text('seller_name').notNull(),
  sellerHandle: text('seller_handle').notNull(),
  quantity: integer('quantity').notNull(),
  totalAmountMinor: bigint('total_amount_minor', { mode: 'number' }).notNull(),
  note: text('note').notNull(),
  status: text('status').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  acceptedAt: text('accepted_at').default(''),
  deliveredAt: text('delivered_at'),
  problem: text('problem'),
  problemBy: text('problem_by'),
  problemAt: text('problem_at'),
});

export const paymentRequests = pgTable('payment_requests', {
  code: text('code').primaryKey(),
  creatorId: text('creator_id').notNull(),
  creatorName: text('creator_name').notNull(),
  creatorHandle: text('creator_handle').notNull(),
  title: text('title').notNull(),
  amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
  status: text('status').notNull(),
  paidByHandle: text('paid_by_handle'),
  createdAt: text('created_at').notNull(),
  paidAt: text('paid_at'),
});

export const cards = pgTable('cards', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  last4: text('last4').notNull(),
  maskedNumber: text('masked_number').notNull(),
  fullNumberEnc: text('full_number_enc').notNull(),
  expiry: text('expiry').notNull(),
  cvvEnc: text('cvv_enc').notNull(),
  balanceMinor: bigint('balance_minor', { mode: 'number' }).notNull().default(0),
  monthlyLimitMinor: bigint('monthly_limit_minor', { mode: 'number' }).notNull(),
  frozen: boolean('frozen').notNull().default(false),
  createdAt: text('created_at').notNull(),
  currency: text('currency').notNull().default('SLE'),
});

export const recipients = pgTable('recipients', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  handleOrAccount: text('handle_or_account').notNull(),
  channel: text('channel').notNull(),
  createdAt: text('created_at').notNull(),
});

export const meters = pgTable('meters', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  accountNumber: text('account_number').notNull(),
  label: text('label').notNull(),
  createdAt: text('created_at').notNull(),
});

export const merchantKeys = pgTable('merchant_keys', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  publicKey: text('public_key').notNull().unique(),
  secretKeyHash: text('secret_key_hash').notNull(),
  secretKeyPrefix: text('secret_key_prefix').notNull(),
  webhookSecretEnc: text('webhook_secret_enc').notNull(),
  allowedOriginsJson: text('allowed_origins_json').notNull(),
  webhookUrl: text('webhook_url'),
  active: boolean('active').notNull().default(true),
  lastUsedAt: text('last_used_at'),
  createdAt: text('created_at').notNull(),
});

export const checkoutSessions = pgTable(
  'checkout_sessions',
  {
    id: text('id').primaryKey(),
    merchantId: text('merchant_id').notNull(),
    merchantName: text('merchant_name').notNull(),
    merchantHandle: text('merchant_handle').notNull(),
    publicKey: text('public_key').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    refundedAmountMinor: bigint('refunded_amount_minor', { mode: 'number' }).notNull().default(0),
    reservedAmountMinor: bigint('reserved_amount_minor', { mode: 'number' }).notNull().default(0),
    title: text('title').notNull(),
    reference: text('reference'),
    customerEmail: text('customer_email'),
    metadataJson: text('metadata_json'),
    returnUrl: text('return_url'),
    cancelUrl: text('cancel_url'),
    parentOrigin: text('parent_origin'),
    allowedOriginsJson: text('allowed_origins_json').notNull(),
    status: text('status').notNull(),
    payerId: text('payer_id'),
    payerHandle: text('payer_handle'),
    transactionId: text('transaction_id'),
    proofSignature: text('proof_signature'),
    // DealGuard: the payment is held in the merchant's reserve until the merchant releases it.
    escrow: boolean('escrow').notNull().default(false),
    escrowStatus: text('escrow_status'),
    // 'wallet' (an Anbarr Pay user paid) or 'mobile_money' (a phone paid through Monime).
    paidVia: text('paid_via'),
    payerPhone: text('payer_phone'),
    payerNetwork: text('payer_network'),
    // "Approve in your app": the account a buyer named by phone number on the checkout page.
    approvalUserId: text('approval_user_id'),
    approvalRequestedAt: text('approval_requested_at'),
    approvalRequests: integer('approval_requests').notNull().default(0),
    approvalDeclined: boolean('approval_declined').notNull().default(false),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    paidAt: text('paid_at'),
    refundedAt: text('refunded_at'),
  },
  (table) => [index('idx_chk_merchant').on(table.merchantId, table.createdAt)],
);

export const webhookEndpoints = pgTable('webhook_endpoints', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  url: text('url').notNull(),
  mode: text('mode').notNull().default('https'),
  secretEnc: text('secret_enc').notNull(),
  secretPrefix: text('secret_prefix').notNull(),
  eventsJson: text('events_json').notNull(),
  active: boolean('active').notNull().default(true),
  lastStatus: integer('last_status'),
  lastDeliveryAt: text('last_delivery_at'),
  createdAt: text('created_at').notNull(),
});

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    endpointId: text('endpoint_id').notNull(),
    endpointUrl: text('endpoint_url').notNull(),
    eventId: text('event_id').notNull(),
    eventType: text('event_type').notNull(),
    sessionId: text('session_id'),
    status: text('status').notNull(),
    httpStatus: integer('http_status'),
    responseSnippet: text('response_snippet'),
    errorMessage: text('error_message'),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(4),
    latencyMs: integer('latency_ms'),
    payloadJson: text('payload_json').notNull(),
    nextRetryAt: text('next_retry_at'),
    lockedUntil: bigint('locked_until', { mode: 'number' }),
    createdAt: text('created_at').notNull(),
    deliveredAt: text('delivered_at'),
  },
  (table) => [index('idx_wh_dlv_retry').on(table.status, table.nextRetryAt)],
);

export const sandboxWebhookInbox = pgTable('sandbox_webhook_inbox', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  eventId: text('event_id').notNull(),
  eventType: text('event_type').notNull(),
  signatureHeader: text('signature_header').notNull(),
  signatureValid: boolean('signature_valid').notNull().default(true),
  payloadJson: text('payload_json').notNull(),
  createdAt: text('created_at').notNull(),
});

export const securityEvents = pgTable(
  'security_events',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    eventType: text('event_type').notNull(),
    method: text('method').notNull(),
    outcome: text('outcome').notNull(),
    detail: text('detail').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_sec_user').on(table.userId, table.createdAt)],
);

export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: text('user_id').notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [index('idx_sess_user').on(table.userId)],
);

export const scaAuthorizations = pgTable('sca_authorizations', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id').notNull(),
  action: text('action').notNull(),
  target: text('target').notNull(),
  amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
  method: text('method').notNull(),
  expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
});

export const webauthnChallenges = pgTable('webauthn_challenges', {
  challengeId: text('challenge_id').primaryKey(),
  challenge: text('challenge').notNull(),
  userId: text('user_id'),
  rpId: text('rp_id').notNull(),
  type: text('type').notNull(),
  expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
});

export const pinResetOtps = pgTable('pin_reset_otps', {
  userId: text('user_id').primaryKey(),
  otpHash: text('otp_hash').notNull(),
  otpSalt: text('otp_salt').notNull(),
  attempts: integer('attempts').notNull().default(0),
  expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
});

export const pinResetTokens = pgTable('pin_reset_tokens', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id').notNull(),
  expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
});

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    cacheKey: text('cache_key').primaryKey(),
    requestHash: text('request_hash').notNull().default(''),
    state: text('state').notNull().default('completed'),
    status: integer('status').notNull().default(0),
    bodyJson: text('body_json').notNull().default(''),
    lockedUntil: bigint('locked_until', { mode: 'number' }).notNull().default(0),
    createdAt: bigint('created_at', { mode: 'number' }).notNull().default(0),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
  },
  (table) => [index('idx_idem_expires').on(table.expiresAt)],
);

export const usersRelations = relations(users, ({ many }) => ({
  transactions: many(transactions),
  listings: many(listings),
  cards: many(cards),
  recipients: many(recipients),
  meters: many(meters),
  merchantKeys: many(merchantKeys),
  webhookEndpoints: many(webhookEndpoints),
}));

export const transactionsRelations = relations(transactions, ({ one }) => ({
  user: one(users, { fields: [transactions.userId], references: [users.id] }),
}));

export const listingsRelations = relations(listings, ({ one }) => ({
  seller: one(users, { fields: [listings.sellerId], references: [users.id] }),
}));

export const cardsRelations = relations(cards, ({ one }) => ({
  owner: one(users, { fields: [cards.userId], references: [users.id] }),
}));

export const recipientsRelations = relations(recipients, ({ one }) => ({
  owner: one(users, { fields: [recipients.ownerId], references: [users.id] }),
}));

export const metersRelations = relations(meters, ({ one }) => ({
  owner: one(users, { fields: [meters.ownerId], references: [users.id] }),
}));

export const merchantKeysRelations = relations(merchantKeys, ({ one }) => ({
  owner: one(users, { fields: [merchantKeys.ownerId], references: [users.id] }),
}));

export const webhookEndpointsRelations = relations(webhookEndpoints, ({ one }) => ({
  owner: one(users, { fields: [webhookEndpoints.ownerId], references: [users.id] }),
}));

/**
 * Money moving between Anbarr Pay and a mobile-money phone through the rail (Monime):
 * deposit (phone → wallet), withdrawal (wallet → phone), checkout_collection (a phone pays a
 * merchant checkout session) and refund_payout (a refund paid back to the phone).
 */
export const railMovements = pgTable(
  'rail_movements',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    userId: text('user_id'),
    sessionId: text('session_id'),
    network: text('network').notNull(),
    phone: text('phone').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    feeMinor: bigint('fee_minor', { mode: 'number' }).notNull().default(0),
    status: text('status').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    attempt: integer('attempt').notNull().default(1),
    providerRef: text('provider_ref').unique(),
    payerInstruction: text('payer_instruction'),
    transactionId: text('transaction_id'),
    failureReason: text('failure_reason'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    bankId: text('bank_id'),
    payeeName: text('payee_name'),
  },
  (table) => [
    uniqueIndex('uq_rail_movement_key').on(table.kind, table.userId, table.idempotencyKey),
    index('idx_rail_movement_status').on(table.status, table.updatedAt),
    index('idx_rail_movement_session').on(table.sessionId),
  ],
);

/**
 * Merchant payouts (/api/v1/payouts): a merchant, such as ABU Marketplace, pays someone out of its
 * own Anbarr Pay balance, to an Anbarr Pay wallet or (through the rail) an Orange Money or Afrimoney
 * number. A mobile-money payout rides on a `withdrawal` rail movement of the merchant.
 */
export const merchantPayouts = pgTable(
  'merchant_payouts',
  {
    id: text('id').primaryKey(),
    merchantId: text('merchant_id').notNull(),
    destination: text('destination').notNull(),
    recipientUserId: text('recipient_user_id'),
    recipientHandle: text('recipient_handle'),
    walletLinkId: text('wallet_link_id'),
    network: text('network'),
    phone: text('phone'),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    feeMinor: bigint('fee_minor', { mode: 'number' }).notNull().default(0),
    feeBearer: text('fee_bearer').notNull(),
    debitMinor: bigint('debit_minor', { mode: 'number' }).notNull(),
    status: text('status').notNull(),
    reference: text('reference'),
    description: text('description'),
    metadataJson: text('metadata_json'),
    idempotencyKey: text('idempotency_key').notNull(),
    railMovementId: text('rail_movement_id'),
    transactionId: text('transaction_id'),
    failureReason: text('failure_reason'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    completedAt: text('completed_at'),
  },
  (table) => [
    uniqueIndex('uq_merchant_payout_key').on(table.merchantId, table.idempotencyKey),
    index('idx_merchant_payout_reference').on(table.merchantId, table.reference),
    index('idx_merchant_payout_status').on(table.merchantId, table.status, table.createdAt),
  ],
);

/**
 * A merchant's link to one Anbarr Pay account it may pay out to (server/walletLinks.ts). The
 * merchant asks by phone or email; the account holder approves it in the app with their PIN.
 * Only then is `user_id` set, and wallet payouts go to that account and no other.
 */
export const merchantWalletLinks = pgTable(
  'merchant_wallet_links',
  {
    id: text('id').primaryKey(),
    merchantId: text('merchant_id').notNull(),
    // Who was asked: set only when exactly one open account matched. Never shown to the merchant.
    candidateUserId: text('candidate_user_id'),
    userId: text('user_id'),
    reference: text('reference'),
    status: text('status').notNull(),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    decidedAt: text('decided_at'),
  },
  (table) => [
    index('idx_wallet_link_candidate').on(table.candidateUserId, table.status),
    index('idx_wallet_link_merchant').on(table.merchantId, table.reference),
  ],
);

/**
 * One-time codes for paying inside a shop's page (server/embeddedCheckout.ts). The buyer names
 * their account by phone or email on the embedded checkout; a code goes to that account, and once
 * it is checked the row carries a short-lived token that lets the buyer confirm this one payment
 * with their PIN or passkey. `user_id` is empty when nothing matched: the checkout answers the
 * same either way. Codes and tokens are stored only as hashes.
 */
export const embeddedCheckoutChallenges = pgTable(
  'embedded_checkout_challenges',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id').notNull(),
    userId: text('user_id'),
    identifierHash: text('identifier_hash').notNull(),
    channel: text('channel').notNull(),
    codeHash: text('code_hash').notNull(),
    codeSalt: text('code_salt').notNull(),
    attempts: integer('attempts').notNull().default(0),
    payAttempts: integer('pay_attempts').notNull().default(0),
    tokenHash: text('token_hash'),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    verifiedAt: text('verified_at'),
    usedAt: text('used_at'),
  },
  (table) => [
    index('idx_embed_challenge_session').on(table.sessionId),
    index('idx_embed_challenge_identifier').on(table.identifierHash, table.createdAt),
  ],
);

/** Rail webhook event ids already applied: the rail retries, so each event is applied once. */
export const railWebhookEvents = pgTable(
  'rail_webhook_events',
  {
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    receivedAt: text('received_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.provider, table.eventId] })],
);

/**
 * Fundraisers: a person raises money for a cause. Donations are held on the fundraiser
 * (balance_minor) until the organiser withdraws them to their own wallet.
 */
export const osusuGroups = pgTable('osusu_groups', {
  id: text('id').primaryKey(),
  code: text('code').notNull().unique(),
  organiserId: text('organiser_id').notNull().references(() => users.id),
  name: text('name').notNull(),
  amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
  every: text('every').notNull(),
  size: integer('size').notNull(),
  startsOn: text('starts_on').notNull(),
  keepBack: integer('keep_back').notNull().default(0),
  status: text('status').notNull(),
  round: integer('round').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const osusuMembers = pgTable(
  'osusu_members',
  {
    groupId: text('group_id').notNull().references(() => osusuGroups.id),
    userId: text('user_id').notNull().references(() => users.id),
    name: text('name').notNull(),
    handle: text('handle').notNull(),
    turn: integer('turn'),
    joinedAt: text('joined_at').notNull(),
    receivedAt: text('received_at'),
    keptMinor: bigint('kept_minor', { mode: 'number' }).notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.groupId, table.userId] }), index('idx_osusu_members_user').on(table.userId)],
);

export const osusuPayments = pgTable(
  'osusu_payments',
  {
    id: text('id').primaryKey(),
    groupId: text('group_id').notNull().references(() => osusuGroups.id),
    round: integer('round').notNull(),
    userId: text('user_id').notNull().references(() => users.id),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    status: text('status').notNull(),
    transactionId: text('transaction_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_osusu_payment_round').on(table.groupId, table.round, table.userId).where(sql`status <> 'returned'`),
  ],
);

export const bankCards = pgTable(
  'bank_cards',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id),
    scheme: text('scheme').notNull(),
    last4: text('last4').notNull(),
    createdAt: text('created_at').notNull(),
    lastUsedAt: text('last_used_at').notNull(),
  },
  (table) => [uniqueIndex('uq_bank_card').on(table.userId, table.scheme, table.last4)],
);

export const loanLenders = pgTable('loan_lenders', {
  userId: text('user_id').primaryKey().references(() => users.id),
  addedAt: text('added_at').notNull(),
});

export const loans = pgTable(
  'loans',
  {
    id: text('id').primaryKey(),
    borrowerId: text('borrower_id').notNull().references(() => users.id),
    borrowerName: text('borrower_name').notNull(),
    borrowerHandle: text('borrower_handle').notNull(),
    business: text('business').notNull(),
    purpose: text('purpose').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    every: text('every').notNull(),
    parts: integer('parts').notNull(),
    status: text('status').notNull(),
    lenderId: text('lender_id').references(() => users.id),
    lenderName: text('lender_name'),
    startsOn: text('starts_on'),
    paidMinor: bigint('paid_minor', { mode: 'number' }).notNull().default(0),
    reason: text('reason'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_loan_open').on(table.borrowerId).where(sql`status IN ('waiting', 'running')`),
    index('idx_loans_status').on(table.status),
    index('idx_loans_lender').on(table.lenderId),
  ],
);

export const fundraisers = pgTable(
  'fundraisers',
  {
    id: text('id').primaryKey(),
    organiserId: text('organiser_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organiserName: text('organiser_name').notNull(),
    organiserHandle: text('organiser_handle').notNull(),
    title: text('title').notNull(),
    story: text('story').notNull(),
    beneficiaryName: text('beneficiary_name').notNull().default(''),
    location: text('location').notNull().default(''),
    category: text('category').notNull(),
    goalMinor: bigint('goal_minor', { mode: 'number' }).notNull(),
    raisedMinor: bigint('raised_minor', { mode: 'number' }).notNull().default(0),
    balanceMinor: bigint('balance_minor', { mode: 'number' }).notNull().default(0),
    withdrawnMinor: bigint('withdrawn_minor', { mode: 'number' }).notNull().default(0),
    donationCount: integer('donation_count').notNull().default(0),
    photoVersion: integer('photo_version').notNull().default(0),
    endsAt: text('ends_at'),
    status: text('status').notNull(),
    takedownReason: text('takedown_reason'),
    reportCount: integer('report_count').notNull().default(0),
    /** Shown in the public fundraiser list (/fundraisers). The organiser can turn it off; the link still works. */
    listed: boolean('listed').notNull().default(true),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_fundraisers_status').on(table.status, table.createdAt),
    index('idx_fundraisers_organiser').on(table.organiserId),
  ],
);

export const fundraiserDonations = pgTable(
  'fundraiser_donations',
  {
    id: text('id').primaryKey(),
    fundraiserId: text('fundraiser_id').notNull(),
    donorUserId: text('donor_user_id'),
    donorName: text('donor_name').notNull(),
    donorHandle: text('donor_handle'),
    isAnonymous: boolean('is_anonymous').notNull().default(false),
    message: text('message'),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    channel: text('channel').notNull(),
    status: text('status').notNull(),
    railMovementId: text('rail_movement_id').unique(),
    transactionId: text('transaction_id'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_fundraiser_donations').on(table.fundraiserId, table.status, table.createdAt)],
);

/** Who a deleted account belonged to, kept with its payment records until keep_until. */
export const closedAccounts = pgTable(
  'closed_accounts',
  {
    userId: text('user_id').primaryKey(),
    name: text('name').notNull(),
    handle: text('handle').notNull(),
    phone: text('phone').notNull(),
    deletedAt: text('deleted_at').notNull(),
    keepUntil: text('keep_until').notNull(),
  },
  (table) => [index('idx_closed_accounts_handle').on(table.handle)],
);

export const fundraiserUpdates = pgTable(
  'fundraiser_updates',
  {
    id: text('id').primaryKey(),
    fundraiserId: text('fundraiser_id').notNull(),
    body: text('body').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_fundraiser_updates').on(table.fundraiserId, table.createdAt)],
);

export const fundraiserReports = pgTable(
  'fundraiser_reports',
  {
    id: text('id').primaryKey(),
    fundraiserId: text('fundraiser_id').notNull(),
    reason: text('reason').notNull(),
    details: text('details').notNull().default(''),
    status: text('status').notNull().default('open'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_fundraiser_reports').on(table.fundraiserId, table.createdAt)],
);

/** One cover photo per fundraiser, kept apart so lists never load the bytes. */
export const fundraiserPhotos = pgTable('fundraiser_photos', {
  fundraiserId: text('fundraiser_id').primaryKey(),
  mime: text('mime').notNull(),
  dataBase64: text('data_base64').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/** Shops that take in and give out cash for customers (server/agents.ts). */
export const agents = pgTable(
  'agents',
  {
    userId: text('user_id').primaryKey(),
    status: text('status').notNull(),
    shopName: text('shop_name').notNull(),
    area: text('area').notNull(),
    address: text('address').notNull(),
    phone: text('phone').notNull(),
    hours: text('hours').notNull().default(''),
    isOpen: boolean('is_open').notNull().default(true),
    reason: text('reason'),
    appliedAt: text('applied_at').notNull(),
    reviewedAt: text('reviewed_at'),
    reviewedBy: text('reviewed_by'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_agents_status').on(table.status)],
);

/** Airtime and electricity somebody paid for (server/bills.ts). */
export const billOrders = pgTable(
  'bill_orders',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    kind: text('kind').notNull(),
    account: text('account').notNull(),
    network: text('network'),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    status: text('status').notNull(),
    token: text('token'),
    transactionId: text('transaction_id').notNull(),
    failureReason: text('failure_reason'),
    handledBy: text('handled_by'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_bill_orders_status').on(table.status, table.createdAt),
    index('idx_bill_orders_user').on(table.userId, table.createdAt),
  ],
);

/** What people wrote on the Help page, and the answers (server/help.ts). */
export const helpMessages = pgTable(
  'help_messages',
  {
    id: text('id').primaryKey(),
    userId: text('user_id'),
    phone: text('phone').notNull(),
    message: text('message').notNull(),
    status: text('status').notNull(),
    answer: text('answer'),
    answeredBy: text('answered_by'),
    createdAt: text('created_at').notNull(),
    answeredAt: text('answered_at'),
    readAt: text('read_at'),
  },
  (table) => [
    index('idx_help_messages_status').on(table.status, table.createdAt),
    index('idx_help_messages_user').on(table.userId, table.createdAt),
  ],
);

/** What the owner switches on and off in the admin console. */
export const appSettings = pgTable('app_settings', {
  name: text('name').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
});
