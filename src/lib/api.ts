import type {
  AccountRole,
  AgentListing,
  Bill,
  BillKind,
  BillOptions,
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
  HelpMessage,
  WalletLinkRequest,
  IntegrationOverview,
  KycDocumentType,
  KycSubmissionSummary,
  KycTierLimits,
  LedgerTransaction,
  MerchantGatewayKey,
  PaymentChannel,
  PaymentRequest,
  SafeOrder,
  SavedMeter,
  SecurityAuditEvent,
  ShopApproval,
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

/** Everything the PIN or fingerprint can agree to. Each confirmation is good for that one thing. */
export type ScaAction = 'transfer' | 'withdraw' | 'card_reveal' | 'key_manage';

/** Anbarr Pay answered, and the answer was no. `code` says which kind of no it was. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    /** False when the server fell over instead of saying no, so nobody knows what it did. */
    readonly explained = true,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** No answer at all: no internet, or it dropped on the way. */
export class NoConnectionError extends Error {
  constructor() {
    super('We could not reach Anbarr Pay. Check your internet and try again.');
    this.name = 'NoConnectionError';
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }

  let res: Response;
  try {
    res = await fetch(path, { ...init, headers });
  } catch {
    throw new NoConnectionError();
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string } & T;
  if (!res.ok) {
    const fallback = res.status >= 500 ? 'Anbarr Pay is not answering right now. Please try again in a moment.' : 'That did not work. Please try again.';
    throw new ApiError(data.error || fallback, res.status, data.code, Boolean(data.error));
  }
  return data;
}

/** Sends something once: every try of it carries the same key, so a weak connection cannot pay twice. */
const post = <T>(path: string, body: unknown = {}, key?: string) =>
  request<T>(path, {
    method: 'POST',
    headers: key ? { 'Idempotency-Key': key } : undefined,
    body: JSON.stringify(body),
  });

/** What every payment needs: the PIN or fingerprint it was agreed with, and its own key. */
export interface Confirmed {
  scaToken: string;
  idempotencyKey: string;
}

/** How somebody agrees: their PIN, or the fingerprint their phone checked. */
export type Proof =
  | { method: 'pin'; pin: string }
  | {
      method: 'biometric';
      challengeId: string;
      credentialId: string;
      clientDataJSON: string;
      authenticatorData: string;
      signature: string;
    };

type Moved = { transaction: LedgerTransaction; snapshot: WorkspaceSnapshot };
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
        excludeCredentials: Array<{ id: string; type: 'public-key'; transports?: AuthenticatorTransport[] }>;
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
        allowCredentials: Array<{ id: string; type: 'public-key'; transports?: AuthenticatorTransport[] }>;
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

  /** The small question the open app asks every few seconds: has anything changed? */
  pulse() {
    return request<{ version: string; balance: number; waitingTopUps: number; approvals: ShopApproval[]; links: WalletLinkRequest[] }>('/api/me/pulse');
  },

  /** Wakes the server while the PIN is still being typed. The answer does not matter. */
  wake() {
    void fetch('/api/health').catch(() => {});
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
    action: ScaAction;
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
   * Adds money to the wallet. The answer is a `movement` to follow with getMovement: mobile money
   * has a code to dial, a bank account has the address of the page to pay on. Without
   * a mobile-money company (local development) the money is there at once.
   */
  deposit({ idempotencyKey, ...body }: {
    amount: number;
    channel: 'mobile_money' | 'bank';
    /** The phone app opens the payment page in the phone's browser, so people must be sent back. */
    inApp?: boolean;
    idempotencyKey: string;
  }) {
    return post<{ transaction?: LedgerTransaction; snapshot?: WorkspaceSnapshot; movement?: MobileMoneyMovement }>(
      '/api/wallet/deposit',
      body,
      idempotencyKey,
    );
  },

  getMovement(id: string) {
    return request<{ movement: MobileMoneyMovement }>(`/api/wallet/movements/${encodeURIComponent(id)}`);
  },

  /** The banks money can be sent to. */
  getBanks() {
    return request<{ banks: Bank[] }>('/api/wallet/banks');
  },

  /** Whose phone or bank account it is, to check before sending. Null when their network does not say. */
  getPayeeName(payload: { channel: 'orange' | 'africell' | 'bank'; account: string; bankId?: string }) {
    return post<{ name: string | null }>('/api/wallet/payee-name', payload);
  },

  /** Sends money out: to a mobile-money number, or to a bank account. It arrives a little later. */
  withdraw({
    idempotencyKey,
    ...body
  }: Confirmed & {
    amount: number;
    channel: 'orange' | 'africell' | 'bank';
    destination: string;
    bankId?: string;
    payeeName?: string;
  }) {
    return post<{ transaction?: LedgerTransaction; snapshot: WorkspaceSnapshot; movement?: MobileMoneyMovement }>(
      '/api/wallet/withdraw',
      body,
      idempotencyKey,
    );
  },

  /** Pays another Anbarr Pay account. */
  sendTransfer({ idempotencyKey, ...body }: Confirmed & { amount: number; recipient: string; recipientName?: string; note: string }) {
    return post<Moved>('/api/transfers', { channel: 'anbarr', ...body }, idempotencyKey);
  },

  /** Pay safely: the money is held until the buyer says they got it. */
  holdMoney({ idempotencyKey, ...body }: Confirmed & { to: string; what: string; amount: number }) {
    return post<Moved & { order: SafeOrder }>('/api/orders', body, idempotencyKey);
  },

  moveOrder(id: string, step: 'accept' | 'delivered' | 'cancel' | 'refund') {
    return post<{ order: SafeOrder; snapshot: WorkspaceSnapshot }>(`/api/orders/${encodeURIComponent(id)}/${step}`);
  },

  reportOrder(id: string, problem: string) {
    return post<{ order: SafeOrder; snapshot: WorkspaceSnapshot }>(`/api/orders/${encodeURIComponent(id)}/problem`, { problem });
  },

  releaseOrder(id: string, { idempotencyKey, scaToken }: Confirmed) {
    return post<{ order: SafeOrder; snapshot: WorkspaceSnapshot }>(
      `/api/orders/${encodeURIComponent(id)}/release`,
      { scaToken },
      idempotencyKey,
    );
  },

  getPaymentRequest(code: string) {
    return request<{ paymentRequest: PaymentRequest }>(
      `/api/payment-requests/${encodeURIComponent(code)}`,
    );
  },

  createPaymentRequest(payload: { title: string; amount: number }) {
    return post<{ paymentRequest: PaymentRequest; snapshot: WorkspaceSnapshot }>('/api/payment-requests', payload);
  },

  payPaymentRequest(code: string, { idempotencyKey, scaToken }: Confirmed) {
    return post<Moved & { paymentRequest: PaymentRequest }>(
      `/api/payment-requests/${encodeURIComponent(code)}/pay`,
      { scaToken },
      idempotencyKey,
    );
  },

  deletePaymentRequest(code: string) {
    return request<{ snapshot: WorkspaceSnapshot }>(`/api/payment-requests/${encodeURIComponent(code)}`, { method: 'DELETE' });
  },

  listAgents() {
    return request<{ agents: AgentListing[] }>('/api/agents');
  },

  applyAsAgent(details: AgentDetails) {
    return post<{ snapshot: WorkspaceSnapshot }>('/api/agents/apply', details);
  },

  updateAgentDesk(change: { isOpen: boolean } | AgentDetails) {
    return request<{ snapshot: WorkspaceSnapshot }>('/api/agents/me', { method: 'PATCH', body: JSON.stringify(change) });
  },

  /** An agent takes a customer's cash and sends the same amount to their wallet. */
  agentCashIn({ idempotencyKey, ...body }: Confirmed & { to: string; amount: number }) {
    return post<Moved>('/api/agents/cash-in', body, idempotencyKey);
  },

  /** A customer pays an agent, who hands over the cash. */
  agentCashOut({ idempotencyKey, ...body }: Confirmed & { agent: string; amount: number }) {
    return post<Moved>('/api/agents/cash-out', body, idempotencyKey);
  },

  /** Writes to Anbarr Pay. Somebody who is not signed in leaves a phone number to be called on. */
  askForHelp(body: { text: string; phone?: string }) {
    return post<{ message: HelpMessage }>('/api/help', body);
  },

  helpMessages() {
    return request<{ messages: HelpMessage[] }>('/api/help');
  },

  getBillOptions() {
    return request<BillOptions>('/api/bills/options');
  },

  getBills() {
    return request<{ bills: Bill[] }>('/api/bills');
  },

  getBill(id: string) {
    return request<{ bill: Bill }>(`/api/bills/${encodeURIComponent(id)}`);
  },

  buyBill({ idempotencyKey, ...body }: Confirmed & { kind: BillKind; account: string; network?: string; amount: number }) {
    return post<Moved & { bill: Bill }>('/api/bills', body, idempotencyKey);
  },

  cancelBill(id: string) {
    return post<{ bill: Bill; snapshot: WorkspaceSnapshot }>(`/api/bills/${encodeURIComponent(id)}/cancel`);
  },

  addMeter(payload: { provider: SavedMeter['provider']; accountNumber: string; label: string }) {
    return post<{ meter: SavedMeter; snapshot: WorkspaceSnapshot }>('/api/meters', payload);
  },

  deleteMeter(id: string) {
    return request<{ snapshot: WorkspaceSnapshot }>(
      `/api/meters/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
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

  createCard(currency: CardCurrency, key: string) {
    return post<{ card: VirtualCard; snapshot: WorkspaceSnapshot }>('/api/cards', { currency }, key);
  },

  /** `amount` is in Leones, from the wallet. */
  loadCard(id: string, { idempotencyKey, ...body }: Confirmed & { amount: number }) {
    return post<Moved & { card: VirtualCard }>(`/api/cards/${encodeURIComponent(id)}/fund`, body, idempotencyKey);
  },

  /** `amount` is in the card's own money. It goes back to the owner's wallet. */
  unloadCard(id: string, amount: number, key: string) {
    return post<Moved & { card: VirtualCard }>(`/api/cards/${encodeURIComponent(id)}/unload`, { amount }, key);
  },

  revealCardDetails(id: string, scaToken: string) {
    return post<{ cardId: string; fullNumber: string; cvv: string; expiry: string }>(
      `/api/cards/${encodeURIComponent(id)}/reveal`,
      { scaToken },
    );
  },

  pauseCard(id: string, frozen: boolean) {
    return request<{ card: VirtualCard; snapshot: WorkspaceSnapshot }>(`/api/cards/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ frozen }),
    });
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

  authorizeGatewaySession(sessionId: string, proof: Proof) {
    return post<{ scaToken: string }>(`/api/gateway/sessions/${encodeURIComponent(sessionId)}/authorize`, proof);
  },

  /** The same for somebody who is not signed in on this page yet: one PIN or one touch does both. */
  signInToPay(sessionId: string, identifier: string, proof: Proof) {
    return post<{ scaToken: string; token: string; snapshot: WorkspaceSnapshot }>(
      `/api/gateway/sessions/${encodeURIComponent(sessionId)}/sign-in`,
      { identifier, ...proof },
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

export interface Bank {
  id: string;
  name: string;
}

export interface AgentDetails {
  shopName: string;
  area: string;
  address: string;
  phone: string;
  hours: string;
}

/** Money on its way in from mobile money, or out to mobile money or a bank, as the server reports it. */
export interface MobileMoneyMovement {
  id: string;
  kind: 'deposit' | 'withdrawal' | string;
  status: 'pending' | 'processing' | 'completed' | 'failed' | string;
  amount: number;
  fee: number;
  currency: 'SLE';
  network: 'orange' | 'africell' | string;
  phone: string;
  payeeName?: string | null;
  payerInstruction: string | null;
  /** Where a bank card or bank account pays, while that is still waiting. */
  payUrl?: string | null;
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

export function formatSLE(amount: number): string {
  return `SLE ${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** For limits, which are round: SLE 2,500. */
export const roundSLE = (amount: number): string => formatSLE(amount).replace(/\.00$/, '');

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
      return 'Bank account';
    case 'card':
      return 'Bank card';
    case 'mobile_money':
      return 'Mobile money';
    case 'card':
      return 'Bank card';
  }
}
