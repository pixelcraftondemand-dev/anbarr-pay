export type ScreenId =
  | 'overview'
  | 'services'
  | 'send'
  | 'cards'
  | 'receipt';

export type AccountRole = 'buyer' | 'merchant';

/** 'mobile_money': a top-up paid from Orange Money or Afrimoney before Monime said which. */
export type PaymentChannel = 'anbarr' | 'orange' | 'africell' | 'qmoney' | 'bank' | 'mobile_money' | 'card';

export type KycTier = 'standard' | 'verified';

export type KycDocumentType = 'nin' | 'passport' | 'drivers_license' | 'business_reg';

export type BankAccountType = 'checking' | 'savings' | 'business';

export interface KycSubmissionSummary {
  id: string;
  tierRequested: KycTier;
  status: 'pending' | 'verified' | 'rejected';
  fullLegalName: string;
  dateOfBirth: string;
  nationality: string;
  addressLine: string;
  city: string;
  documentType: KycDocumentType;
  idNumberMasked: string;
  phone: string;
  reviewNotes?: string;
  submittedAt: string;
  reviewedAt?: string;
}

export type KycPhotoKind = 'id_front' | 'id_back' | 'selfie' | 'selfie_left' | 'selfie_right';
export type KycSelfieStep = 'center' | 'left' | 'right';

export interface KycSetup {
  /** Photos of the ID and a prompted selfie are taken inside the app. */
  photoCapture: boolean;
  /** A verification provider runs the ID photos, liveness and face match on its own page. */
  provider: 'didit' | null;
  /** Photos already sent for the next submission. */
  staged: KycPhotoKind[];
  /** The details are sent and waiting for the provider's check to be finished. */
  providerCheckOpen: boolean;
}

export interface LinkedBankAccount {
  id: string;
  bankCode: string;
  bankName: string;
  accountHolderName: string;
  last4: string;
  maskedAccountNumber: string;
  accountType: BankAccountType;
  currency: string;
  routingOrSwift?: string;
  status: 'pending_verification' | 'verified';
  isPrimary: boolean;
  createdAt: string;
  verifiedAt?: string;
}

export type TransactionType =
  | 'deposit'
  | 'withdrawal'
  | 'transfer_out'
  | 'transfer_in'
  | 'escrow_hold'
  | 'escrow_release'
  | 'reserve_release'
  | 'escrow_refund'
  | 'card_load'
  | 'card_unload'
  | 'bill_payment'
  | 'fundraiser_contribution'
  | 'fundraiser_payout'
  | 'osusu_payment'
  | 'osusu_payout'
  | 'osusu_return'
  | 'loan_given'
  | 'loan_received'
  | 'loan_payment'
  | 'loan_repaid'
  | 'gateway_checkout';

export type TransactionStatus = 'completed' | 'in_escrow' | 'refunded' | 'pending' | 'failed';

export interface MerchantGatewayKey {
  id: string;
  label: string;
  publicKey: string;
  secretKeyPrefix: string;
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
  | 'webhook.test';

export type WebhookEndpointMode = 'https' | 'sandbox_inbox';

export interface WebhookEndpoint {
  id: string;
  label: string;
  url: string;
  mode: WebhookEndpointMode;
  secretPrefix: string;
  events: WebhookEventType[];
  active: boolean;
  lastStatus?: number;
  lastDeliveryAt?: string;
  createdAt: string;
}

export interface SandboxWebhookMessage {
  id: string;
  eventId: string;
  eventType: WebhookEventType;
  signatureHeader: string;
  signatureValid: boolean;
  payloadJson: string;
  createdAt: string;
}

export interface WebhookDelivery {
  id: string;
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
  createdAt: string;
  deliveredAt?: string;
}

export interface GatewayCheckoutSession {
  id: string;
  merchantId: string;
  merchantName: string;
  merchantHandle: string;
  publicKey: string;
  amount: number;
  refundedAmount?: number;
  reservedAmount?: number;
  title: string;
  reference?: string;
  customerEmail?: string;
  metadata?: Record<string, string>;
  returnUrl?: string;
  cancelUrl?: string;
  parentOrigin?: string;
  allowedOrigins: string[];
  status: 'open' | 'paid' | 'refunded' | 'expired';
  payerHandle?: string;
  transactionId?: string;
  proofSignature?: string;
  createdAt: string;
  expiresAt: string;
  paidAt?: string;
  refundedAt?: string;
  /** The buyer declined this checkout in their Anbarr Pay app. */
  approvalDeclined?: boolean;
  /** DealGuard: the shop is paid only after the buyer receives the order. */
  escrow?: boolean;
}

/** A shop's checkout waiting for this person to approve it in the app. */
export interface ShopApproval {
  sessionId: string;
  merchantName: string;
  title: string;
  reference?: string;
  amount: number;
  requestedAt?: string;
  expiresAt: string;
  escrow?: boolean;
}

/** A shop asked to link this account so it can pay out to it (server/walletLinks.ts). */
export interface WalletLinkRequest {
  id: string;
  merchantName: string;
  merchantHandle: string | null;
  reference: string | null;
  requestedAt: string;
  expiresAt: string;
}

export interface IntegrationOverview {
  keys: MerchantGatewayKey[];
  webhooks: WebhookEndpoint[];
  deliveries: WebhookDelivery[];
  sessions: GatewayCheckoutSession[];
  sandboxInbox: SandboxWebhookMessage[];
}

export interface SecurityAuditEvent {
  id: string;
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
    | 'bank_linked'
    | 'bank_verified'
    | 'bank_removed'
    | 'fundraiser_created'
    | 'fundraiser_updated';
  method: 'pin' | 'biometric' | 'password' | 'gateway' | 'system';
  outcome: 'success' | 'blocked' | 'failure';
  detail: string;
  createdAt: string;
}

export interface BiometricDeviceSummary {
  id: string;
  deviceLabel: string;
  createdAt: string;
}

export interface KycTierLimits {
  tier: KycTier;
  perTransactionMax: number;
  dailyOutflowMax: number;
  dailyOutflowUsed: number;
  maxWalletBalance: number;
  maxVirtualCards: number;
}

export interface UserProfile {
  /** Present only for the owner's admin account. The server still checks every admin request. */
  admin?: boolean;
  id: string;
  name: string;
  handle: string;
  email: string;
  phone: string;
  role: AccountRole;
  kycTier: KycTier;
  idReference?: string;
  hasPin: boolean;
  biometricsEnabled: boolean;
  biometricDevices: BiometricDeviceSummary[];
  balance: number;
  reservedBalance: number;
  escrowHeldBalance: number;
  limits: KycTierLimits;
  sandboxDepositsAllowed: boolean;
  createdAt: string;
}

export interface DirectoryUser {
  id: string;
  name: string;
  handle: string;
  role: AccountRole;
}

export interface LedgerTransaction {
  id: string;
  userId: string;
  type: TransactionType;
  status: TransactionStatus;
  amount: number;
  fee: number;
  direction: 'credit' | 'debit';
  channel: PaymentChannel;
  counterpartyName: string;
  counterpartyHandle?: string;
  note: string;
  orderId?: string;
  receiptToken?: string;
  createdAt: string;
  balanceAfter: number;
}

export interface MarketplaceListing {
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

export interface MarketplaceOrder {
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
}

export interface PaymentRequest {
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

export type CardKind = 'virtual' | 'physical';
export type CardCurrency = 'SLE' | 'USD';
export type CardTier =
  | 'virtual_sle'
  | 'virtual_usd'
  | 'basic'
  | 'platinum'
  | 'black'
  | 'linked_bank';
export type CardNetwork = 'VISA' | 'MASTERCARD';
export type CardDeliveryStatus = 'active' | 'ordered' | 'shipped';
export type CardDeliveryMethod = 'delivery' | 'branch_pickup' | 'linked';

export interface VirtualCard {
  id: string;
  userId: string;
  label: string;
  cardKind: CardKind;
  currency: CardCurrency;
  tier: CardTier;
  network: CardNetwork;
  deliveryStatus: CardDeliveryStatus;
  deliveryMethod?: CardDeliveryMethod;
  deliveryAddress?: string;
  issuingBank?: string;
  last4: string;
  maskedNumber: string;
  fullNumber?: string;
  expiry: string;
  cvv?: string;
  balance: number;
  monthlyLimit: number;
  maxBalance?: number | null;
  allowOnline: boolean;
  allowAtm: boolean;
  allowPos: boolean;
  allowInternational: boolean;
  frozen: boolean;
  createdAt: string;
}

export interface PhysicalCardTierInfo {
  tier: 'basic' | 'platinum' | 'black';
  name: string;
  issuanceFeeSle: number;
  currency: 'USD';
  network: CardNetwork;
  monthlyLimitUsd: number;
  maxBalanceUsd: number | null;
  invitationOnly: boolean;
  perks: string[];
  badgeLabel: string;
  owned: boolean;
}

export interface BlackCardInvitationStatus {
  invited: boolean;
  kycVerified: boolean;
  currentBalanceSle: number;
  requiredBalanceSle: number;
  settledVolumeSle: number;
  requiredVolumeSle: number;
  financialStandingMet: boolean;
  summary: string;
}

export interface CardCatalogResponse {
  slePerUsd: number;
  virtual: {
    maxTotal: number;
    ownedCount: number;
    hasSle: boolean;
    hasUsd: boolean;
    issuanceFeeSle: number;
    minWalletBalanceSle: number;
    minInitialLoadSle: number;
  };
  physicalTiers: PhysicalCardTierInfo[];
  blackInvitation: BlackCardInvitationStatus;
}

export interface SavedRecipient {
  id: string;
  ownerId: string;
  name: string;
  handleOrAccount: string;
  channel: PaymentChannel;
  createdAt: string;
}

export type MobileTopUpCarrier = 'Orange' | 'Airtel' | 'Tigo' | 'Africell' | 'QCell';

export interface SavedMeter {
  id: string;
  ownerId: string;
  provider: 'EDSA' | 'NRA' | 'GUMA' | 'Airtime';
  accountNumber: string;
  label: string;
  createdAt: string;
}

export type FundraiserCategory =
  | 'Medical'
  | 'Education'
  | 'Emergency'
  | 'Community'
  | 'Business'
  | 'Faith'
  | 'Funeral'
  | 'Other';

/** completed: closed by the organiser. taken_down: stopped by Anbarr Pay after a report. */
/** Something to finish before an account can be deleted (server/accountDeletion.ts). */
export interface DeletionBlocker {
  code: string;
  title: string;
  fix: string;
}

export type FundraiserStatus = 'active' | 'paused' | 'completed' | 'taken_down';

export interface FundraiserCampaign {
  id: string;
  creatorName: string;
  creatorHandle: string;
  title: string;
  beneficiaryName: string;
  location: string;
  category: FundraiserCategory;
  story: string;
  goalAmount: number;
  raisedAmount: number;
  /** Completed donations. */
  contributorCount: number;
  status: FundraiserStatus;
  deadlineAt?: string;
  photoUrl: string | null;
  acceptingDonations: boolean;
  ended: boolean;
  sharePath: string;
  createdAt: string;
  updatedAt: string;
  /** Only for the organiser. */
  isOwner?: boolean;
  availableBalance?: number;
  withdrawnAmount?: number;
  takedownReason?: string | null;
  /** Only for the organiser: shown in the public fundraiser list. */
  listed?: boolean;
}

/** A Visa or Mastercard the person already has. */
export interface BankCard {
  id: string;
  scheme: 'visa' | 'mastercard';
  last4: string;
  lastUsedAt: string;
  /** Kept by the card company, so a top-up needs only the amount and the PIN. */
  saved?: boolean;
  /** MM/YY, for saved cards. */
  expires?: string;
}

export interface BankCardsInfo {
  available: boolean;
  /** Whether a card can be typed on the payment company's page for one top-up. */
  payOnPage?: boolean;
  /** Whether a card can be saved here once (typed into the card company's own field). */
  canSave?: boolean;
  /** What the browser needs to draw the card company's card field. */
  cardField?: { key: string; script: string } | null;
  cards: BankCard[];
  min: number;
  perTime: number;
  leftToday: number;
}

export interface BankCardPayment {
  id: string;
  status: 'processing' | 'completed' | 'failed';
  amount: number;
  /** The payment company's page, where the card is typed. */
  url: string | null;
  failureReason: string | null;
}

export interface Loan {
  id: string;
  status: 'waiting' | 'running' | 'finished' | 'declined' | 'cancelled';
  amount: number;
  every: 'week' | 'month';
  parts: number;
  part: number;
  business: string;
  purpose: string;
  paid: number;
  left: number;
  dueNow: number;
  late: number;
  next: { n: number; amount: number; dueOn: string } | null;
  lenderName: string | null;
  reason: string | null;
  createdAt: string;
}

export interface LoanToAnswer extends Loan {
  borrower: { name: string; handle: string; phone: string; finished: number };
}

export interface LoansInfo {
  loans: Loan[];
  hasLender: boolean;
  /** The person's ID is approved. */
  canAsk: boolean;
  /** Only for a lender account. */
  lending: { waiting: LoanToAnswer[]; given: LoanToAnswer[] } | null;
}

export interface OsusuPerson {
  name: string;
  handle: string;
  /** The round whose pot is theirs; null until the group starts. */
  turn: number | null;
  turnOn: string | null;
  isMe: boolean;
  isOrganiser: boolean;
  /** Has paid the round that is open now. */
  paid: boolean;
  received: boolean;
  /** Missed payments they still owe the people whose pots went out short. */
  owes: number;
}

/** An Osusu savings group, as one person sees it (server/osusu.ts). */
export interface OsusuGroup {
  id: string;
  name: string;
  code: string;
  amount: number;
  every: 'day' | 'week' | 'month';
  size: number;
  startsOn: string;
  status: 'gathering' | 'running' | 'finished' | 'stopped';
  round: number;
  pot: number;
  /** Percent of what the receiver still has to pay that is kept back from their pot. */
  keepBack: number;
  keptThisRound: number;
  waitsUntil: string | null;
  iOwe: number;
  myKept: number;
  dueOn: string | null;
  late: boolean;
  isOrganiser: boolean;
  isMember: boolean;
  myTurn: number | null;
  myTurnOn: string | null;
  iPaid: boolean;
  canCollect: boolean;
  canCancel: boolean;
  members: OsusuPerson[];
}

/** One page of the public fundraiser list (GET /api/fundraisers/browse). */
export interface FundraiserDirectoryPage {
  campaigns: FundraiserCampaign[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  categories: FundraiserCategory[];
}

export interface FundraiserContribution {
  id: string;
  campaignId: string;
  donorName: string;
  donorHandle?: string;
  isAnonymous: boolean;
  amount: number;
  message?: string;
  createdAt: string;
}

export interface FundraiserUpdate {
  id: string;
  body: string;
  createdAt: string;
}

export interface WorkspaceSnapshot {
  user: UserProfile;
  /** Shops only: the 15% of recent sales kept back for refunds, and when the next part is paid. */
  refundHold?: { amount: number; nextAmount: number; nextPayoutAt: string; days: number } | null;
  kycSubmission: KycSubmissionSummary | null;
  linkedBankAccounts: LinkedBankAccount[];
  transactions: LedgerTransaction[];
  totalTransactions: number;
  orders: MarketplaceOrder[];
  paymentRequests: PaymentRequest[];
  cards: VirtualCard[];
  recipients: SavedRecipient[];
  meters: SavedMeter[];
}
