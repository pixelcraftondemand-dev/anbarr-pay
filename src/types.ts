export type ScreenId =
  | 'overview'
  | 'services'
  | 'send'
  | 'cards'
  | 'receipt';

export type AccountRole = 'buyer' | 'merchant';

export type PaymentChannel = 'anbarr' | 'orange' | 'africell' | 'qmoney' | 'bank';

export type KycTier = 'standard' | 'verified';

export type TransactionType =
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
  | 'gateway_checkout';

export type TransactionStatus = 'completed' | 'in_escrow' | 'refunded';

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
    | 'sandbox_deposit'
    | 'gateway_key_created'
    | 'gateway_key_updated'
    | 'gateway_key_rotated'
    | 'gateway_key_revoked'
    | 'gateway_payment'
    | 'gateway_refund'
    | 'webhook_created'
    | 'webhook_updated'
    | 'webhook_deleted';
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

export interface VirtualCard {
  id: string;
  userId: string;
  label: string;
  last4: string;
  maskedNumber: string;
  fullNumber?: string;
  expiry: string;
  cvv?: string;
  balance: number;
  monthlyLimit: number;
  frozen: boolean;
  createdAt: string;
}

export interface SavedRecipient {
  id: string;
  ownerId: string;
  name: string;
  handleOrAccount: string;
  channel: PaymentChannel;
  createdAt: string;
}

export interface SavedMeter {
  id: string;
  ownerId: string;
  provider: 'EDSA' | 'NRA' | 'GUMA' | 'Airtime';
  accountNumber: string;
  label: string;
  createdAt: string;
}

export interface WorkspaceSnapshot {
  user: UserProfile;
  transactions: LedgerTransaction[];
  totalTransactions: number;
  orders: MarketplaceOrder[];
  paymentRequests: PaymentRequest[];
  cards: VirtualCard[];
  recipients: SavedRecipient[];
  meters: SavedMeter[];
}
