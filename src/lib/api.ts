import type {
  AccountRole,
  BankAccountType,
  CardCatalogResponse,
  CardCurrency,
  DeletionBlocker,
  DirectoryUser,
  FundraiserCampaign,
  FundraiserCategory,
  FundraiserContribution,
  FundraiserDirectoryPage,
  FundraiserStatus,
  FundraiserUpdate,
  BankCard,
  BankCardPayment,
  BankCardsInfo,
  Loan,
  LoansInfo,
  OsusuGroup,
  GatewayCheckoutSession,
  ShopApproval,
  WalletLinkRequest,
  IntegrationOverview,
  KycDocumentType,
  KycSubmissionSummary,
  KycTierLimits,
  LedgerTransaction,
  LinkedBankAccount,
  MarketplaceListing,
  MarketplaceOrder,
  MerchantGatewayKey,
  MobileTopUpCarrier,
  PaymentChannel,
  PaymentRequest,
  SavedMeter,
  SecurityAuditEvent,
  TransactionType,
  VirtualCard,
  WebhookDelivery,
  WebhookEndpoint,
  WebhookEndpointMode,
  WebhookEventType,
  WorkspaceSnapshot,
  KycPhotoKind,
  KycSelfieStep,
  KycSetup,
} from '../types';

import { isCompleteNumber, networkFromStart } from './networks';

/** What the embedded checkout shows about the buyer once their code is checked. */
export interface EmbedPayer {
  firstName: string;
  handle: string;
  enoughBalance: boolean;
  shortBy: number;
  hasPin: boolean;
  hasPasskey: boolean;
  /** Short balance: whether the difference can be added from mobile money right here. */
  canTopUp?: boolean;
  /** Short balance: why it cannot (a KYC limit, or mobile money not available). */
  topUpBlocked?: string | null;
}

let authToken: string | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }

  const res = await fetch(path, { ...init, headers });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function osusuPost(path: string, body: object = {}, headers: Record<string, string> = {}) {
  return request<{ group: OsusuGroup; snapshot: WorkspaceSnapshot }>(`/api/osusu${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
}

function loanPost(path: string, body: object = {}, headers: Record<string, string> = {}) {
  return request<{ loan: Loan; snapshot: WorkspaceSnapshot }>(`/api/loans${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
}

export const api = {
  register(payload: {
    name: string;
    handle: string;
    email: string;
    phone: string;
    role: AccountRole;
    password: string;
  }) {
    return request<{ token: string; snapshot: WorkspaceSnapshot }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  authOptions() {
    return request<{
      codes: { email: boolean; phone: boolean; phoneVia?: 'whatsapp' };
      google: boolean;
      mobileMoney: boolean;
    }>('/api/auth/options');
  },

  resetPassword(payload: { contact: string; code: string; password: string }) {
    return request<{ token: string; snapshot: WorkspaceSnapshot }>('/api/auth/password-reset', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  startAuthOtp(contact: string) {
    return request<{
      ok: boolean;
      otpAvailable: boolean;
      fallbackToPassword?: boolean;
      channel: 'email' | 'phone';
      contact: string;
      destinationMasked: string;
      sentVia?: 'whatsapp' | 'email';
      sandboxCode?: string;
      message?: string;
    }>('/api/auth/otp/start', {
      method: 'POST',
      body: JSON.stringify({ contact }),
    });
  },

  verifyAuthOtp(payload: { contact: string; code: string }) {
    return request<
      | {
          status: 'existing_user';
          token: string;
          snapshot: WorkspaceSnapshot;
        }
      | {
          status: 'new_user';
          signupToken: string;
          channel: 'email' | 'phone';
          contact: string;
        }
    >('/api/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  checkHandleAvailable(handle: string) {
    return request<{
      available: boolean;
      handle: string;
      reason?: string;
      suggestions: string[];
    }>(`/api/auth/handle-available?handle=${encodeURIComponent(handle)}`);
  },

  completeOnboarding(payload: {
    signupToken: string;
    name: string;
    handle: string;
    role: AccountRole;
    email?: string;
    phone?: string;
    password?: string;
  }) {
    return request<{ token: string; snapshot: WorkspaceSnapshot }>('/api/auth/onboarding/complete', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  login(payload: { identifier: string; password: string }) {
    return request<{ token: string; snapshot: WorkspaceSnapshot }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getUnlockProfile(identifier: string) {
    return request<{
      found: boolean;
      profile?: {
        handle: string;
        biometricsEnabled: boolean;
      };
    }>(`/api/auth/unlock-profile?identifier=${encodeURIComponent(identifier)}`);
  },

  loginWithPin(payload: { identifier: string; pin: string }) {
    return request<{ token: string; snapshot: WorkspaceSnapshot }>('/api/auth/login-pin', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  setPin(payload: { pin: string; currentPin?: string; password?: string; resetToken?: string }) {
    return request<{ snapshot: WorkspaceSnapshot; token?: string }>('/api/auth/pin', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  verifyPin(pin: string) {
    return request<{ ok: boolean; snapshot: WorkspaceSnapshot }>('/api/auth/verify-pin', {
      method: 'POST',
      body: JSON.stringify({ pin }),
    });
  },

  requestPinResetOtp(payload: { channel: 'email' | 'phone'; identifier?: string }) {
    return request<{
      ok: boolean;
      destinationMasked: string;
      sentVia?: 'whatsapp' | 'email';
      sandboxCode?: string;
    }>('/api/auth/pin-reset/request-otp', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  verifyPinReset(payload: { otp: string; password: string; identifier?: string }) {
    return request<{ ok: boolean; resetToken: string; token?: string }>('/api/auth/pin-reset/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  setPreviewBiometricEnabled(payload: { enabled: boolean; pin?: string; deviceLabel?: string }) {
    return request<{ snapshot: WorkspaceSnapshot }>('/api/auth/biometric/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  biometricRegisterOptions() {
    return request<{
      challengeId: string;
      options: {
        challenge: string;
        rp: { name: string; id: string };
        user: { id: string; name: string; displayName: string };
        pubKeyCredParams: Array<{ type: 'public-key'; alg: number }>;
        timeout: number;
        authenticatorSelection: AuthenticatorSelectionCriteria;
        excludeCredentials: Array<{ id: string; type: 'public-key' }>;
      };
    }>('/api/auth/biometric/register/options', { method: 'POST' });
  },

  biometricRegisterVerify(payload: {
    challengeId: string;
    credentialId: string;
    clientDataJSON: string;
    authenticatorData: string;
    publicKeySpki: string;
    algorithm: number;
    deviceLabel: string;
  }) {
    return request<{ snapshot: WorkspaceSnapshot }>('/api/auth/biometric/register/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  biometricLoginOptions(identifier: string) {
    return request<{
      challengeId: string;
      options: {
        challenge: string;
        rpId: string;
        timeout: number;
        userVerification: UserVerificationRequirement;
        allowCredentials: Array<{ id: string; type: 'public-key' }>;
      };
    }>('/api/auth/biometric/login/options', {
      method: 'POST',
      body: JSON.stringify({ identifier }),
    });
  },

  biometricLoginVerify(payload: {
    challengeId: string;
    credentialId: string;
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
  }) {
    return request<{ token: string; snapshot: WorkspaceSnapshot }>('/api/auth/biometric/login/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  removeBiometric(credId: string) {
    return request<{ snapshot: WorkspaceSnapshot }>(
      `/api/auth/biometric/${encodeURIComponent(credId)}`,
      { method: 'DELETE' },
    );
  },

  /** What still has to be finished before this account can be deleted. */
  deletionBlockers() {
    return request<{ blockers: DeletionBlocker[] }>('/api/me/deletion');
  },

  deleteAccount(pin: string) {
    return request<{ ok: boolean; recordsKeptUntil: string }>('/api/me/deletion', {
      method: 'POST',
      body: JSON.stringify({ pin }),
    });
  },

  logout() {
    return request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  },

  me() {
    return request<WorkspaceSnapshot>('/api/me');
  },

  getKycStatus() {
    return request<{
      limits: KycTierLimits;
      kycSubmission: KycSubmissionSummary | null;
    }>('/api/me/kyc');
  },

  submitKyc(payload: {
    phone: string;
    idReference: string;
    fullLegalName?: string;
    dateOfBirth?: string;
    nationality?: string;
    addressLine?: string;
    city?: string;
    documentType?: KycDocumentType;
  }) {
    return request<{ kycSubmission: KycSubmissionSummary; snapshot: WorkspaceSnapshot; verificationUrl?: string }>(
      '/api/me/kyc',
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
  },

  /** Which ID check this site runs: photos taken in the app, a provider's page, or typed details only. */
  getKycSetup() {
    return request<KycSetup>('/api/me/kyc/setup');
  },

  /** The selfie prompts, in the order the server picked. */
  startKycSelfie() {
    return request<{ token: string; steps: KycSelfieStep[] }>('/api/me/kyc/challenge', { method: 'POST' });
  },

  uploadKycPhoto(payload: { kind: KycPhotoKind; image: string; challengeToken?: string }) {
    return request<{ staged: KycPhotoKind[] }>('/api/me/kyc/photos', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /** Opens (or reopens) the provider's ID check for the details already sent. */
  startKycProviderCheck() {
    return request<{ verificationUrl: string }>('/api/me/kyc/provider-session', { method: 'POST' });
  },

  getLinkedBankAccounts() {
    return request<{ bankAccounts: LinkedBankAccount[] }>('/api/bank-accounts');
  },

  linkBankAccount(payload: {
    bankCode: string;
    bankName: string;
    accountHolderName: string;
    accountNumber: string;
    accountType: BankAccountType;
    routingOrSwift?: string;
    verificationMode?: 'instant' | 'micro_deposit';
  }) {
    return request<{
      bankAccount: LinkedBankAccount;
      sandboxVerificationCode?: string;
      snapshot: WorkspaceSnapshot;
    }>('/api/bank-accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  verifyLinkedBankAccount(id: string, code: string) {
    return request<{ bankAccount: LinkedBankAccount; snapshot: WorkspaceSnapshot }>(
      `/api/bank-accounts/${encodeURIComponent(id)}/verify`,
      {
        method: 'POST',
        body: JSON.stringify({ code }),
      },
    );
  },

  setPrimaryBankAccount(id: string) {
    return request<{ bankAccount: LinkedBankAccount | null; snapshot: WorkspaceSnapshot }>(
      `/api/bank-accounts/${encodeURIComponent(id)}/primary`,
      { method: 'PATCH' },
    );
  },

  unlinkBankAccount(id: string) {
    return request<{ snapshot: WorkspaceSnapshot }>(
      `/api/bank-accounts/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    );
  },

  getTransactions(params: { limit?: number; offset?: number; q?: string; filter?: string } = {}) {
    const qs = new URLSearchParams();
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset) qs.set('offset', String(params.offset));
    if (params.q) qs.set('q', params.q);
    if (params.filter) qs.set('filter', params.filter);
    return request<{ transactions: LedgerTransaction[]; total: number; hasMore: boolean }>(
      `/api/transactions?${qs.toString()}`,
    );
  },

  searchDirectory(q: string) {
    return request<{ users: DirectoryUser[] }>(`/api/directory?q=${encodeURIComponent(q)}`);
  },

  authorizeScaAction(payload: {
    action: 'transfer' | 'withdraw' | 'card_reveal' | 'key_manage';
    target?: string;
    amount?: number;
    method: 'pin' | 'biometric';
    pin?: string;
    challengeId?: string;
    credentialId?: string;
    clientDataJSON?: string;
    authenticatorData?: string;
    signature?: string;
  }) {
    return request<{ scaToken: string; expiresInSeconds: number }>('/api/auth/sca-authorize', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * With mobile money connected the answer is a `movement`: the customer dials its code and the
   * money lands once Monime confirms (poll getMovement). Without it (local development) the
   * deposit completes at once and the answer carries the transaction and snapshot.
   */
  deposit(payload: {
    amount: number;
    channel: PaymentChannel;
    note: string;
    phone?: string;
    linkedBankAccountId?: string;
    idempotencyKey?: string;
  }) {
    const { idempotencyKey, ...body } = payload;
    return request<{ transaction?: LedgerTransaction; snapshot?: WorkspaceSnapshot; movement?: MobileMoneyMovement }>(
      '/api/wallet/deposit',
      {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
        body: JSON.stringify(body),
      },
    );
  },

  getMovement(id: string) {
    return request<{ movement: MobileMoneyMovement }>(`/api/wallet/movements/${encodeURIComponent(id)}`);
  },

  withdraw(payload: {
    amount: number;
    channel: PaymentChannel;
    destination: string;
    linkedBankAccountId?: string;
    scaToken: string;
    idempotencyKey?: string;
  }) {
    const { idempotencyKey, ...body } = payload;
    return request<{ transaction?: LedgerTransaction; snapshot: WorkspaceSnapshot; movement?: MobileMoneyMovement }>(
      '/api/wallet/withdraw',
      {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
        body: JSON.stringify(body),
      },
    );
  },

  sendTransfer(payload: {
    amount: number;
    channel: PaymentChannel;
    recipient: string;
    recipientName?: string;
    note: string;
    useEscrow: boolean;
    scaToken: string;
    idempotencyKey?: string;
  }) {
    const { idempotencyKey, ...body } = payload;
    return request<{
      transaction: LedgerTransaction;
      order?: MarketplaceOrder;
      snapshot: WorkspaceSnapshot;
    }>('/api/transfers', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(body),
    });
  },

  getListings(params: { limit?: number; offset?: number; q?: string; category?: string } = {}) {
    const qs = new URLSearchParams();
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset) qs.set('offset', String(params.offset));
    if (params.q) qs.set('q', params.q);
    if (params.category) qs.set('category', params.category);
    return request<{ listings: MarketplaceListing[]; total: number; hasMore: boolean }>(
      `/api/marketplace/listings?${qs.toString()}`,
    );
  },

  createListing(payload: {
    title: string;
    description: string;
    category: MarketplaceListing['category'];
    price: number;
    escrowEnabled: boolean;
  }) {
    return request<{ listing: MarketplaceListing }>('/api/marketplace/listings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteListing(id: string) {
    return request<{ ok: boolean }>(`/api/marketplace/listings/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  checkoutListing(payload: { listingId: string; quantity: number; note?: string }) {
    return request<{
      order: MarketplaceOrder;
      transaction: LedgerTransaction;
      snapshot: WorkspaceSnapshot;
    }>('/api/marketplace/checkout', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  releaseOrder(orderId: string) {
    return request<{ order: MarketplaceOrder; snapshot: WorkspaceSnapshot }>(
      `/api/orders/${encodeURIComponent(orderId)}/release`,
      { method: 'POST' },
    );
  },

  refundOrder(orderId: string) {
    return request<{ order: MarketplaceOrder; snapshot: WorkspaceSnapshot }>(
      `/api/orders/${encodeURIComponent(orderId)}/refund`,
      { method: 'POST' },
    );
  },

  getPaymentRequest(code: string) {
    return request<{ paymentRequest: PaymentRequest }>(
      `/api/payment-requests/${encodeURIComponent(code)}`,
    );
  },

  createPaymentRequest(payload: { title: string; amount: number }) {
    return request<{ paymentRequest: PaymentRequest; snapshot: WorkspaceSnapshot }>(
      '/api/payment-requests',
      { method: 'POST', body: JSON.stringify(payload) },
    );
  },

  payPaymentRequest(code: string) {
    return request<{
      transaction: LedgerTransaction;
      paymentRequest: PaymentRequest;
      snapshot: WorkspaceSnapshot;
    }>(`/api/payment-requests/${encodeURIComponent(code)}/pay`, { method: 'POST' });
  },

  addMeter(payload: { provider: SavedMeter['provider']; accountNumber: string; label: string }) {
    return request<{ meter: SavedMeter; snapshot: WorkspaceSnapshot }>('/api/meters', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteMeter(id: string) {
    return request<{ snapshot: WorkspaceSnapshot }>(
      `/api/meters/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    );
  },

  payMeter(id: string, amount: number) {
    return request<{ transaction: LedgerTransaction; snapshot: WorkspaceSnapshot }>(
      `/api/meters/${encodeURIComponent(id)}/pay`,
      { method: 'POST', body: JSON.stringify({ amount }) },
    );
  },

  buyTopUp(payload: {
    carrier: MobileTopUpCarrier;
    phoneNumber: string;
    amount: number;
    topupType?: 'airtime' | 'data';
  }) {
    return request<{ transaction: LedgerTransaction; snapshot: WorkspaceSnapshot }>(
      '/api/topup',
      { method: 'POST', body: JSON.stringify(payload) },
    );
  },

  listFundraisers() {
    return request<{
      campaigns: FundraiserCampaign[];
      myCampaigns: FundraiserCampaign[];
    }>('/api/fundraisers');
  },

  /** The public fundraiser list: no sign-in needed. */
  browseFundraisers(params: { q?: string; category?: FundraiserCategory | null; sort?: 'newest' | 'ending' | 'raised'; show?: 'open' | 'all'; page?: number }) {
    const qs = new URLSearchParams();
    if (params.q?.trim()) qs.set('q', params.q.trim());
    if (params.category) qs.set('category', params.category);
    if (params.sort && params.sort !== 'newest') qs.set('sort', params.sort);
    if (params.show === 'all') qs.set('show', 'all');
    if (params.page && params.page > 1) qs.set('page', String(params.page));
    const query = qs.toString();
    return request<FundraiserDirectoryPage>(`/api/fundraisers/browse${query ? `?${query}` : ''}`);
  },

  getFundraiser(id: string) {
    return request<{
      campaign: FundraiserCampaign;
      contributions: FundraiserContribution[];
      updates: FundraiserUpdate[];
      /** Whether visitors can give from an Orange Money or Afrimoney phone. */
      mobileMoney: boolean;
    }>(`/api/fundraisers/${encodeURIComponent(id)}`);
  },

  createFundraiser(payload: {
    title: string;
    beneficiaryName?: string;
    location?: string;
    category: FundraiserCategory;
    goalAmount: number;
    story: string;
    endsAt?: string;
    /** Show in the public fundraiser list. Defaults to yes. */
    listed?: boolean;
  }) {
    return request<{ campaign: FundraiserCampaign; snapshot: WorkspaceSnapshot }>(
      '/api/fundraisers',
      { method: 'POST', body: JSON.stringify(payload) },
    );
  },

  updateFundraiser(
    id: string,
    payload: {
      status?: Exclude<FundraiserStatus, 'taken_down'>;
      goalAmount?: number;
      title?: string;
      story?: string;
      endsAt?: string | null;
      listed?: boolean;
    },
  ) {
    return request<{ campaign: FundraiserCampaign; snapshot: WorkspaceSnapshot }>(
      `/api/fundraisers/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    );
  },

  uploadFundraiserPhoto(id: string, photo: Blob) {
    return request<{ campaign: FundraiserCampaign }>(`/api/fundraisers/${encodeURIComponent(id)}/photo`, {
      method: 'PUT',
      headers: { 'Content-Type': photo.type || 'image/jpeg' },
      body: photo,
    });
  },

  postFundraiserUpdate(id: string, body: string) {
    return request<{ update: FundraiserUpdate }>(`/api/fundraisers/${encodeURIComponent(id)}/updates`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    });
  },

  // ---------------- bank cards the person already has ----------------

  bankCards() {
    return request<BankCardsInfo>('/api/bank-cards');
  },

  /** Starts a card payment; the answer carries the page where the card is typed. */
  payByCard(payload: { amount: number; idempotencyKey: string }) {
    return request<{ payment: BankCardPayment }>('/api/bank-cards/pay', {
      method: 'POST',
      headers: { 'Idempotency-Key': payload.idempotencyKey },
      body: JSON.stringify({ amount: payload.amount }),
    });
  },

  cardPayment(id: string) {
    return request<{ payment: BankCardPayment; cards?: BankCard[]; snapshot?: WorkspaceSnapshot }>(`/api/bank-cards/payments/${encodeURIComponent(id)}`);
  },

  /** Saves a card from the one-time token the card company's field gave. The number never comes here. */
  saveBankCard(payload: { token: string; holderName: string }) {
    return request<{ card: BankCard; cards: BankCard[] }>('/api/bank-cards/save', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /** Tops up from a saved card, after the PIN or fingerprint check for this card and amount. */
  payBySavedCard(id: string, payload: { amount: number; scaToken: string; idempotencyKey: string }) {
    return request<{ payment: BankCardPayment; cards?: BankCard[]; snapshot?: WorkspaceSnapshot }>(`/api/bank-cards/${encodeURIComponent(id)}/pay`, {
      method: 'POST',
      headers: { 'Idempotency-Key': payload.idempotencyKey },
      body: JSON.stringify({ amount: payload.amount, scaToken: payload.scaToken }),
    });
  },

  removeBankCard(id: string) {
    return request<{ cards: BankCard[] }>(`/api/bank-cards/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  // ---------------- microfinance ----------------

  loans() {
    return request<LoansInfo>('/api/loans');
  },

  askForLoan(body: { business: string; purpose: string; amount: number; every: Loan['every']; parts: number; scaToken: string }) {
    return loanPost('', body);
  },

  cancelLoan(id: string) {
    return loanPost(`/${encodeURIComponent(id)}/cancel`);
  },

  giveLoan(id: string, scaToken: string) {
    return loanPost(`/${encodeURIComponent(id)}/approve`, { scaToken });
  },

  declineLoan(id: string, reason: string) {
    return loanPost(`/${encodeURIComponent(id)}/decline`, { reason });
  },

  payLoan(id: string, payload: { amount: number; scaToken: string; idempotencyKey: string }) {
    const { idempotencyKey, ...body } = payload;
    return loanPost(`/${encodeURIComponent(id)}/pay`, body, { 'Idempotency-Key': idempotencyKey });
  },

  // ---------------- osusu ----------------

  listOsusu() {
    return request<{ groups: OsusuGroup[] }>('/api/osusu');
  },

  getOsusu(id: string) {
    return request<{ group: OsusuGroup }>(`/api/osusu/${encodeURIComponent(id)}`);
  },

  /** The group behind an invite code, to read before joining. */
  findOsusu(code: string) {
    return request<{ group: OsusuGroup }>(`/api/osusu/code/${encodeURIComponent(code.trim())}`);
  },

  startOsusu(body: { name: string; amount: number; size: number; every: OsusuGroup['every']; startsOn: string; keepBack: number }) {
    return osusuPost('', body);
  },

  joinOsusu(code: string, scaToken: string) {
    return osusuPost('/join', { code, scaToken });
  },

  /** `order`: draw lots, as they joined, or the handles in the organiser's own order. */
  beginOsusu(id: string, order: 'draw' | 'joined' | string[], scaToken: string) {
    return osusuPost(`/${encodeURIComponent(id)}/start`, { order, scaToken });
  },

  payOsusu(id: string, payload: { round: number; scaToken: string; idempotencyKey: string }) {
    const { idempotencyKey, ...body } = payload;
    return osusuPost(`/${encodeURIComponent(id)}/pay`, body, { 'Idempotency-Key': idempotencyKey });
  },

  /** Collects a waiting pot, or pays what this person owes. */
  settleOsusu(id: string) {
    return osusuPost(`/${encodeURIComponent(id)}/settle`);
  },

  cancelOsusu(id: string) {
    return osusuPost(`/${encodeURIComponent(id)}/cancel`);
  },

  /** Leave, or as the organiser take someone out. Only before it starts. */
  leaveOsusu(id: string, handle?: string) {
    return request<{ ok: true }>(`/api/osusu/${encodeURIComponent(id)}/leave`, { method: 'POST', body: JSON.stringify({ handle }) });
  },

  /** Takes out money the fundraiser holds: to the organiser's wallet, or with `phone` on to that number. */
  withdrawFromFundraiser(
    id: string,
    payload: { amount: number; scaToken: string; idempotencyKey: string; phone?: string; channel?: PaymentChannel },
  ) {
    const { idempotencyKey, ...body } = payload;
    return request<{
      transaction: LedgerTransaction;
      campaign: FundraiserCampaign;
      snapshot: WorkspaceSnapshot;
      movement?: MobileMoneyMovement;
      phoneError?: string;
    }>(
      `/api/fundraisers/${encodeURIComponent(id)}/withdraw`,
      { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(body) },
    );
  },

  contributeToFundraiser(
    id: string,
    payload: {
      amount: number;
      message?: string;
      isAnonymous?: boolean;
      scaToken: string;
      idempotencyKey?: string;
    },
  ) {
    const { idempotencyKey, ...body } = payload;
    return request<{
      transaction: LedgerTransaction;
      campaign: FundraiserCampaign;
      contribution: FundraiserContribution;
      snapshot: WorkspaceSnapshot;
    }>(`/api/fundraisers/${encodeURIComponent(id)}/contribute`, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(body),
    });
  },

  /** A gift from an Orange Money or Afrimoney phone: the answer is the code to dial. */
  donateWithMobileMoney(
    id: string,
    payload: {
      amount: number;
      phone: string;
      channel?: 'orange' | 'africell';
      donorName?: string;
      message?: string;
      isAnonymous?: boolean;
      idempotencyKey: string;
    },
  ) {
    const { idempotencyKey, ...body } = payload;
    return request<{ movement: MobileMoneyMovement }>(`/api/fundraisers/${encodeURIComponent(id)}/donate`, {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(body),
    });
  },

  getFundraiserDonation(id: string, movementId: string) {
    return request<{ movement: MobileMoneyMovement }>(
      `/api/fundraisers/${encodeURIComponent(id)}/donations/${encodeURIComponent(movementId)}`,
    );
  },

  reportFundraiser(id: string, payload: { reason: string; details?: string }) {
    return request<{ ok: true }>(`/api/fundraisers/${encodeURIComponent(id)}/report`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getCardCatalog() {
    return request<CardCatalogResponse>('/api/cards/catalog');
  },

  createCard(
    payload:
      | {
          requestType: 'virtual';
          currency: CardCurrency;
          initialLoadSle: number;
        }
      | {
          requestType: 'physical_tier';
          tier: 'basic' | 'platinum' | 'black';
          deliveryMethod: 'delivery' | 'branch_pickup';
          deliveryAddress: string;
          initialLoadSle?: number;
        }
      | {
          requestType: 'physical_linked';
          issuingBank: string;
          cardNumber: string;
          expiry: string;
          cvv: string;
          currency: CardCurrency;
        },
  ) {
    return request<{ card: VirtualCard; snapshot: WorkspaceSnapshot }>('/api/cards', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  revealCardDetails(id: string, scaToken: string) {
    return request<{ cardId: string; fullNumber: string; cvv: string; expiry: string }>(
      `/api/cards/${encodeURIComponent(id)}/reveal`,
      { method: 'POST', body: JSON.stringify({ scaToken }) },
    );
  },

  fundCard(id: string, amount: number) {
    return request<{ card: VirtualCard; snapshot: WorkspaceSnapshot }>(
      `/api/cards/${encodeURIComponent(id)}/fund`,
      { method: 'POST', body: JSON.stringify({ amount }) },
    );
  },

  unloadCard(id: string, amount: number) {
    return request<{ card: VirtualCard; snapshot: WorkspaceSnapshot }>(
      `/api/cards/${encodeURIComponent(id)}/unload`,
      { method: 'POST', body: JSON.stringify({ amount }) },
    );
  },

  updateCard(
    id: string,
    payload: {
      frozen?: boolean;
      monthlyLimit?: number;
      activate?: boolean;
      allowOnline?: boolean;
      allowAtm?: boolean;
      allowPos?: boolean;
      allowInternational?: boolean;
    },
  ) {
    return request<{ card: VirtualCard; snapshot: WorkspaceSnapshot }>(
      `/api/cards/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    );
  },

  addRecipient(payload: { name: string; handleOrAccount: string; channel: PaymentChannel }) {
    return request<{ snapshot: WorkspaceSnapshot }>('/api/recipients', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteRecipient(id: string) {
    return request<{ snapshot: WorkspaceSnapshot }>(
      `/api/recipients/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    );
  },

  getSecurityEvents() {
    return request<{ events: SecurityAuditEvent[] }>('/api/me/security-events');
  },

  getGatewayKeys() {
    return request<{ keys: MerchantGatewayKey[] }>('/api/gateway/keys');
  },

  createGatewayKey(payload: {
    label: string;
    allowedOrigins: string[];
    webhookUrl?: string;
    scaToken: string;
  }) {
    return request<{
      key: MerchantGatewayKey;
      secretKey: string;
      webhookSecret: string;
    }>('/api/gateway/keys', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateGatewayKey(
    id: string,
    payload: { label?: string; allowedOrigins?: string[]; scaToken: string },
  ) {
    return request<{ key: MerchantGatewayKey }>(`/api/integrations/keys/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  revokeGatewayKey(id: string, scaToken: string) {
    return request<{ ok: boolean }>(`/api/gateway/keys/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      body: JSON.stringify({ scaToken }),
    });
  },

  getIntegrationOverview() {
    return request<IntegrationOverview>('/api/integrations/overview');
  },

  rotateGatewayKey(id: string, scaToken: string) {
    return request<{ key: MerchantGatewayKey; secretKey: string }>(
      `/api/integrations/keys/${encodeURIComponent(id)}/rotate`,
      { method: 'POST', body: JSON.stringify({ scaToken }) },
    );
  },

  createWebhookEndpoint(payload: {
    label: string;
    url?: string;
    mode?: WebhookEndpointMode;
    events: WebhookEventType[];
  }) {
    return request<{ webhook: WebhookEndpoint; signingSecret: string }>(
      '/api/integrations/webhooks',
      { method: 'POST', body: JSON.stringify(payload) },
    );
  },

  updateWebhookEndpoint(
    id: string,
    payload: {
      active?: boolean;
      label?: string;
      url?: string;
      mode?: WebhookEndpointMode;
      events?: WebhookEventType[];
      rotateSecret?: boolean;
    },
  ) {
    return request<{ webhook: WebhookEndpoint; signingSecret?: string }>(
      `/api/integrations/webhooks/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    );
  },

  deleteWebhookEndpoint(id: string) {
    return request<{ ok: boolean }>(`/api/integrations/webhooks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  testWebhookEndpoint(id: string) {
    return request<{ delivery: WebhookDelivery }>(
      `/api/integrations/webhooks/${encodeURIComponent(id)}/test`,
      { method: 'POST' },
    );
  },

  redeliverWebhook(deliveryId: string) {
    return request<{ delivery: WebhookDelivery }>(
      `/api/integrations/webhooks/deliveries/${encodeURIComponent(deliveryId)}/redeliver`,
      { method: 'POST' },
    );
  },

  expireGatewaySession(sessionId: string) {
    return request<{ session: GatewayCheckoutSession }>(
      `/api/integrations/sessions/${encodeURIComponent(sessionId)}/expire`,
      { method: 'POST' },
    );
  },

  refundGatewaySession(sessionId: string, payload: { amount?: number; reason?: string } = {}) {
    return request<{
      session: GatewayCheckoutSession;
      refundAmount: number;
      snapshot: WorkspaceSnapshot;
    }>(`/api/integrations/sessions/${encodeURIComponent(sessionId)}/refund`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  createGatewaySession(payload: {
    publicKey: string;
    amount: number;
    title: string;
    reference?: string;
    customerEmail?: string;
    returnUrl?: string;
    cancelUrl?: string;
    parentOrigin?: string;
  }) {
    return request<{ session: GatewayCheckoutSession }>('/api/gateway/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getGatewaySession(sessionId: string) {
    return request<{ session: GatewayCheckoutSession }>(
      `/api/gateway/sessions/${encodeURIComponent(sessionId)}`,
    );
  },

  authorizeGatewaySession(
    sessionId: string,
    payload:
      | { method: 'pin'; pin: string }
      | {
          method: 'biometric';
          challengeId: string;
          credentialId: string;
          clientDataJSON: string;
          authenticatorData: string;
          signature: string;
        },
  ) {
    return request<{ scaToken: string; expiresInSeconds: number }>(
      `/api/gateway/sessions/${encodeURIComponent(sessionId)}/authorize`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  /** Embedded checkout (inside a shop's page): send a one-time code to the buyer's account. */
  embedIdentify(sessionId: string, identifier: string) {
    return request<{ challengeId: string; channel: 'email' | 'phone'; message: string; expiresAt: string }>(
      `/api/embed/sessions/${encodeURIComponent(sessionId)}/identify`,
      { method: 'POST', body: JSON.stringify({ identifier }) },
    );
  },

  embedVerify(sessionId: string, challengeId: string, code: string) {
    return request<{ token: string; payer: EmbedPayer }>(
      `/api/embed/sessions/${encodeURIComponent(sessionId)}/verify`,
      { method: 'POST', body: JSON.stringify({ challengeId, code }) },
    );
  },

  embedPasskeyOptions(sessionId: string, challengeId: string, token: string) {
    return request<{
      challengeId: string;
      options: {
        challenge: string;
        rpId: string;
        timeout: number;
        userVerification: UserVerificationRequirement;
        allowCredentials: { id: string; type: 'public-key' }[];
      };
    }>(`/api/embed/sessions/${encodeURIComponent(sessionId)}/passkey-options`, {
      method: 'POST',
      body: JSON.stringify({ challengeId, token }),
    });
  },

  embedPay(
    sessionId: string,
    payload: {
      challengeId: string;
      token: string;
      method: 'pin' | 'passkey';
      pin?: string;
      passkey?: {
        challengeId: string;
        credentialId: string;
        clientDataJSON: string;
        authenticatorData: string;
        signature: string;
      };
    },
  ) {
    return request<{
      paid: boolean;
      sessionId: string;
      reference: string | null;
      transactionId: string | null;
      amount: number;
      merchantName: string;
    }>(`/api/embed/sessions/${encodeURIComponent(sessionId)}/pay`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /** Embedded checkout, short balance: get a mobile-money code for exactly the difference. */
  embedTopUp(sessionId: string, challengeId: string, token: string) {
    return request<{ topUp: MobileMoneyMovement; payer: EmbedPayer }>(
      `/api/embed/sessions/${encodeURIComponent(sessionId)}/top-up`,
      { method: 'POST', body: JSON.stringify({ challengeId, token }) },
    );
  },

  embedTopUpStatus(sessionId: string, challengeId: string, token: string, topUpId: string) {
    return request<{ topUp: MobileMoneyMovement; payer: EmbedPayer }>(
      `/api/embed/sessions/${encodeURIComponent(sessionId)}/top-up/status`,
      { method: 'POST', body: JSON.stringify({ challengeId, token, topUpId }) },
    );
  },

  /** Checkout page: send this payment to the Anbarr Pay app on the account with this phone number. */
  requestGatewayApproval(sessionId: string, phone: string) {
    return request<{ sent: boolean; expiresAt: string }>(
      `/api/gateway/sessions/${encodeURIComponent(sessionId)}/request-approval`,
      { method: 'POST', body: JSON.stringify({ phone }) },
    );
  },

  listShopApprovals() {
    return request<{ requests: ShopApproval[] }>('/api/shop-approvals');
  },

  listWalletLinks() {
    return request<{ requests: WalletLinkRequest[] }>('/api/wallet-links');
  },

  approveWalletLink(linkId: string, pin: string) {
    return request<{ approved: boolean }>(
      `/api/wallet-links/${encodeURIComponent(linkId)}/approve`,
      { method: 'POST', body: JSON.stringify({ pin }) },
    );
  },

  declineWalletLink(linkId: string) {
    return request<{ declined: boolean }>(
      `/api/wallet-links/${encodeURIComponent(linkId)}/decline`,
      { method: 'POST' },
    );
  },

  declineShopApproval(sessionId: string) {
    return request<{ declined: boolean }>(
      `/api/shop-approvals/${encodeURIComponent(sessionId)}/decline`,
      { method: 'POST' },
    );
  },

  payGatewaySession(sessionId: string, scaToken: string, idempotencyKey?: string) {
    return request<{
      session: GatewayCheckoutSession;
      transaction: LedgerTransaction;
      proofSignature: string;
      snapshot: WorkspaceSnapshot;
    }>(`/api/gateway/sessions/${encodeURIComponent(sessionId)}/pay`, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify({ scaToken }),
    });
  },
};

/** A mobile-money top-up or cash-out as the server reports it. */
export interface MobileMoneyMovement {
  id: string;
  kind: 'deposit' | 'withdrawal' | string;
  status: 'pending' | 'processing' | 'completed' | 'failed' | string;
  amount: number;
  fee: number;
  currency: 'SLE';
  network: 'orange' | 'africell' | string;
  phone: string;
  payerInstruction: string | null;
  /** When the code to dial stops working (while it is waiting on the phone). */
  codeExpiresAt?: string | null;
  failureReason: string | null;
  transactionId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** "Dial *715*123456# on 076123456 and approve…" → "*715*123456#". */
export function ussdCodeIn(instruction: string | null | undefined): string | null {
  const match = String(instruction ?? '').match(/\*[0-9*]+#/);
  return match ? match[0] : null;
}

/** The network a Sierra Leone number belongs to, or null when the prefix is not known. */
export function networkForPhone(raw: string): 'orange' | 'africell' | null {
  if (!isCompleteNumber(raw)) return null;
  const network = networkFromStart(raw);
  return network === 'orange' || network === 'africell' ? network : null;
}

export function computeTransferFee(channel: PaymentChannel, amount: number): number {
  if (channel === 'anbarr' || channel === 'bank') return 0;
  // Must match computeTransferFee() in server.ts: 1%, matching Orange Money's cash-out tariff.
  return Math.round(amount * 0.01 * 100) / 100;
}

export function formatSLE(amount: number): string {
  return `SLE ${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatCardMoney(amount: number, currency: CardCurrency): string {
  if (currency === 'USD') {
    return `$${amount.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
  return formatSLE(amount);
}

export function formatShortDate(iso: string): string {
  const date = new Date(iso);
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function channelLabel(channel: PaymentChannel): string {
  switch (channel) {
    case 'anbarr':
      return 'Anbarr Wallet';
    case 'orange':
      return 'Orange Money';
    case 'africell':
      return 'Afrimoney';
    case 'qmoney':
      return 'QMoney';
    case 'bank':
      return 'Bank Transfer';
    case 'mobile_money':
      return 'Mobile money';
    case 'card':
      return 'Bank card';
  }
}

export function txTypeLabel(type: TransactionType): string {
  switch (type) {
    case 'deposit':
      return 'Deposit';
    case 'withdrawal':
      return 'Withdrawal';
    case 'transfer_out':
      return 'Payment Sent';
    case 'transfer_in':
      return 'Payment Received';
    case 'escrow_hold':
      return 'Escrow Hold';
    case 'escrow_release':
      return 'Escrow Released';
    case 'escrow_refund':
      return 'Escrow Refunded';
    case 'reserve_release':
      return 'Held money paid';
    case 'card_load':
      return 'Card Funded';
    case 'card_unload':
      return 'Card Returned';
    case 'bill_payment':
      return 'Bills & Top-Up';
    case 'fundraiser_contribution':
      return 'Fundraiser';
    case 'fundraiser_payout':
      return 'Fundraiser payout';
    case 'loan_given':
      return 'Loan given';
    case 'loan_received':
      return 'Loan received';
    case 'loan_payment':
      return 'Loan payment';
    case 'loan_repaid':
      return 'Loan paid back';
    case 'osusu_payment':
      return 'Osusu payment';
    case 'osusu_payout':
      return 'Osusu pot';
    case 'osusu_return':
      return 'Osusu returned';
    case 'gateway_checkout':
      return 'Gateway Checkout';
  }
}
