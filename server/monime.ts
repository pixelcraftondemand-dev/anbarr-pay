import crypto from 'node:crypto';
import { readProxy, sendThrough, TunnelError, type Outgoing } from './fixedAddress.ts';

/**
 * Orange Money and Afrimoney through Monime (docs.monime.io, API release caph.2025-08-23), the
 * Sierra Leone aggregator that fronts both networks behind one API.
 *
 * - Collections use a one-time PAYMENT CODE for the exact amount. A wallet top-up's code can be
 *   paid from any Orange Money or Afrimoney number; checkouts and gifts lock it to the payer's
 *   phone. The payer dials the returned USSD code and approves in their own wallet. Monime says
 *   which network and number paid in `payment_code.processed`.
 * - A CHECKOUT SESSION is a page of Monime's own, where a bank card or a bank account pays the
 *   exact amount. Card numbers are typed there, never here.
 * - Payouts send money from the Monime account to a phone (`destination.type = momo`).
 * - Outcomes arrive as signed webhooks (`monime-signature: t=<unix>,v1=<base64 HMAC-SHA256 of
 *   "<t>_<raw body>">`). Nothing is ever marked paid from the request's own response.
 *
 * Test and live are chosen by the token Monime issues (`mon_test_…` vs `mon_…`).
 */

export type Network = 'orange' | 'africell';

/** Where money is sent: a mobile-money number, or an account at one of the rail's banks. */
export type PayoutTo = { network: Network; phoneE164: string } | { bankId: string; accountNumber: string };

export interface Bank {
  id: string;
  name: string;
}

export interface CollectionRequest {
  reference: string;
  /** Omitted for an open code: any configured network may pay it. */
  network?: Network;
  /** Omitted for an open code: any number may pay it. */
  phoneE164?: string;
  amountMinor: number;
  currency: 'SLE';
  idempotencyKey: string;
  label: string;
}

/** A page of Monime's own where a bank account pays. Cards have their own request below. */
export interface PageRequest {
  reference: string;
  amountMinor: number;
  currency: 'SLE';
  idempotencyKey: string;
  label: string;
  /** Where Monime sends the person afterwards, paid or not. */
  backUrl: string;
}

export interface PayoutRequest {
  reference: string;
  to: PayoutTo;
  amountMinor: number;
  currency: 'SLE';
  idempotencyKey: string;
}

export interface CardPaymentRequest {
  reference: string;
  amountMinor: number;
  currency: 'SLE';
  idempotencyKey: string;
  label: string;
  returnUrl: string;
  cancelUrl: string;
}

/** What the rail says about a card payment. The card is only its brand and last four digits. */
export interface CardPaymentState {
  status: 'processing' | 'completed' | 'failed';
  amountMinor?: number;
  currency?: string;
  card?: { scheme: 'visa' | 'mastercard'; last4: string };
}

/** What the rail says about a payment code, for when its webhook never came. */
export interface CollectionState {
  /** Monime's own word: pending, processing, completed, expired or cancelled. */
  status: string;
  /** What was paid (or, before payment, what the code asks for). */
  amountMinor?: number;
  currency?: string;
  /** Who paid, once someone has: the provider id (m17, m18) and their number. */
  providerId?: string;
  accountId?: string;
}

export interface PayoutResult {
  providerRef: string;
  status: 'processing' | 'completed' | 'failed';
  failureReason?: string;
}

/** Thrown when the rail did not accept (or could not be asked): nothing moved; safe to retry the same key. */
export class RailUnavailableError extends Error {}

/** We never got through to the rail, so nothing can have moved. */
export class RailNotReachedError extends RailUnavailableError {}

/** The rail answered and said no (bad request, no permission…): this request moved nothing. */
export class RailRefusedError extends RailUnavailableError {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

const REFUSED = new Set([400, 401, 403, 404, 422]);

export interface MobileMoneyRail {
  readonly name: string;
  /** True for real money (a live Monime token). */
  readonly live: boolean;
  networks(): Network[];
  collect(req: CollectionRequest): Promise<{ providerRef: string; instruction?: string }>;
  payout(req: PayoutRequest): Promise<PayoutResult>;
  /** Whether we may send money out at all, and why not. Null when there was no clear answer. */
  maySend?(): Promise<{ ok: boolean; said: string } | null>;
  /** A name for the key and address money goes out by. It tells nothing about either. */
  readonly sendsBy?: string;
  /** Where a payout stands now, for when its webhook never came. */
  payoutStatus?(providerRef: string): Promise<PayoutResult>;
  /** Where a payment code stands now, for when its webhook never came. */
  collectionStatus?(providerRef: string): Promise<CollectionState>;
  /** Makes a page where a bank account pays this amount. */
  openPage?(req: PageRequest): Promise<{ providerRef: string; url: string }>;
  /** The banks that can be paid right now. */
  banks?(): Promise<Bank[]>;
  /** The name on the account or number, or null when the network does not say. */
  holderName?(to: PayoutTo): Promise<string | null>;
  /** A page of the rail's own where the person types their card. We never see the number. */
  startCardPayment?(req: CardPaymentRequest): Promise<{ providerRef: string; url: string }>;
  cardPaymentState?(providerRef: string): Promise<CardPaymentState>;
  /** How long a payment code stays usable. */
  readonly codeTtlMs?: number;
  /** 'm17' → 'orange', for reading who paid an open code. */
  networkForProvider?(providerId: string): Network | null;
  diagnose?(): Promise<Record<string, unknown>>;
}

export interface MonimeConfig {
  baseUrl: string;
  apiVersion: string;
  accessToken: string;
  spaceId: string;
  webhookSecret: string;
  codeDuration: string;
  timeoutMs: number;
  providerIds: Record<Network, string>;
  payoutFinancialAccountId?: string;
  /** The key money goes out with. Monime only lets a key send from the internet addresses written on that key. */
  payoutToken?: string;
  /** The proxy that gives us those addresses. */
  payoutProxy?: URL;
  /** What is wrong with these two settings. Then no money goes out, and it still comes in. */
  payoutProblem?: string;
}

const isTest = (token: string) => token.startsWith('mon_test_');

/** Null when Monime is not configured; throws when it is half-configured. */
export function monimeConfigFromEnv(env: NodeJS.ProcessEnv = process.env): MonimeConfig | null {
  const accessToken = env.MONIME_ACCESS_TOKEN?.trim() || '';
  const spaceId = env.MONIME_SPACE_ID?.trim() || '';
  const webhookSecret = env.MONIME_WEBHOOK_SECRET?.trim() || '';
  if (!accessToken && !spaceId && !webhookSecret) return null;
  if (!accessToken.startsWith('mon_')) throw new Error('MONIME_ACCESS_TOKEN must be a Monime token (mon_…).');
  if (!/^spc[-_]/.test(spaceId)) throw new Error('MONIME_SPACE_ID must be a Monime space id (spc-…).');
  if (webhookSecret.length < 32) throw new Error('MONIME_WEBHOOK_SECRET must be at least 32 characters.');
  const baseUrl = (env.MONIME_BASE_URL?.trim() || 'https://api.monime.io').replace(/\/+$/, '');
  const local = /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(baseUrl);
  if (!baseUrl.startsWith('https://') && !local) throw new Error('MONIME_BASE_URL must be https.');
  const payoutToken = env.MONIME_PAYOUT_TOKEN?.trim() || undefined;
  const fixie = env.FIXIE_URL?.trim();
  const payoutProxy = (fixie && readProxy(fixie)) || undefined;
  let payoutProblem: string | undefined;
  if (payoutToken && !payoutToken.startsWith('mon_')) payoutProblem = 'MONIME_PAYOUT_TOKEN must be a Monime token (mon_…).';
  else if (payoutToken && isTest(payoutToken) !== isTest(accessToken)) payoutProblem = 'MONIME_PAYOUT_TOKEN and MONIME_ACCESS_TOKEN must both be live tokens, or both test tokens.';
  else if (fixie && !payoutProxy) payoutProblem = 'FIXIE_URL must be the address Fixie gave us.';
  return {
    baseUrl,
    apiVersion: env.MONIME_API_VERSION?.trim() || 'caph.2025-08-23',
    accessToken,
    spaceId,
    webhookSecret,
    codeDuration: env.MONIME_CODE_DURATION?.trim() || '10m',
    timeoutMs: 20_000,
    providerIds: {
      orange: env.MONIME_PROVIDER_ORANGE?.trim() || 'm17',
      africell: env.MONIME_PROVIDER_AFRICELL?.trim() || 'm18',
    },
    payoutFinancialAccountId: env.MONIME_PAYOUT_ACCOUNT_ID?.trim() || undefined,
    payoutToken,
    payoutProxy,
    payoutProblem,
  };
}

/** "+23276123456" → "076123456", for showing people their own number. The API takes E.164. */
export function localNumber(e164: string): string {
  const digits = e164.replace(/\D/g, '');
  return digits.startsWith('232') && digits.length === 11 ? '0' + digits.slice(3) : digits;
}

/** Monime wants 25–64 characters; a hash of our key is stable and fits. */
export function monimeIdempotencyKey(ours: string): string {
  return 'anbarr-' + crypto.createHash('sha256').update(ours).digest('hex').slice(0, 40);
}

export function signMonimeBody(secret: string, timestamp: string, rawBody: string): string {
  return crypto.createHmac('sha256', secret).update(`${timestamp}_${rawBody}`, 'utf8').digest('base64');
}

/** Checks `monime-signature` over the raw bytes: right secret, at most 5 minutes old. */
export function verifyMonimeSignature(
  header: string | undefined,
  rawBody: string,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!header || !rawBody) return false;
  let t: string | undefined;
  let v1: string | undefined;
  for (const part of header.split(',')) {
    const [k, ...rest] = part.trim().split('=');
    const value = rest.join('=');
    if (k === 't') t = value;
    if (k === 'v1') v1 = value;
  }
  if (!t || !v1 || !/^\d+$/.test(t)) return false;
  const age = nowSeconds - Number(t);
  if (age > 300 || age < -60) return false;
  const expected = Buffer.from(signMonimeBody(secret, t, rawBody), 'base64');
  let actual: Buffer;
  try {
    actual = Buffer.from(v1, 'base64');
  } catch {
    return false;
  }
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/** The readable part of a Monime error body, at most 200 characters. */
export function monimeReason(body: string): string {
  try {
    const parsed = JSON.parse(body) as { messages?: unknown[]; error?: { message?: string; code?: string }; message?: string };
    const parts = [parsed.error?.code, parsed.error?.message, parsed.message, ...(Array.isArray(parsed.messages) ? parsed.messages : [])]
      .filter((part) => typeof part === 'string' && part.trim());
    if (parts.length) return parts.join('; ').slice(0, 200);
  } catch {
    // not JSON
  }
  return body.trim().slice(0, 200) || 'no reason given';
}

export function failureText(detail: unknown): string {
  const d = (detail ?? {}) as { code?: string; message?: string };
  const text = [d.code, d.message].filter(Boolean).join(': ').trim();
  return text ? text.slice(0, 300) : 'Monime reported the payout failed.';
}

/** Monime durations: "10m", "1h30m", "45s" → milliseconds (10 minutes if unreadable). */
export function durationMs(text: string): number {
  let total = 0;
  for (const [, n, unit] of text.matchAll(/(\d+)\s*([hms])/g)) {
    total += Number(n) * (unit === 'h' ? 3_600_000 : unit === 'm' ? 60_000 : 1000);
  }
  return total > 0 ? total : 10 * 60_000;
}

function payoutResult(providerRef: string, result: Record<string, unknown>): PayoutResult {
  const status = result.status === 'completed' ? 'completed' : result.status === 'failed' ? 'failed' : 'processing';
  return { providerRef, status, failureReason: status === 'failed' ? failureText(result.failureDetail) : undefined };
}

/** Why there was no answer. Without a connection nothing was sent, which is certain; otherwise we cannot know. */
function noAnswer(err: unknown): RailUnavailableError {
  if (err instanceof RailUnavailableError) return err;
  if (!(err instanceof TunnelError)) return new RailUnavailableError('Monime could not be reached.');
  return err.status >= 400 && err.status < 500
    ? new RailRefusedError(`Fixie did not let us through (HTTP ${err.status}).`, 403)
    : new RailNotReachedError('Monime could not be reached through Fixie.');
}

export class MonimeRail implements MobileMoneyRail {
  readonly name = 'monime';
  readonly live: boolean;
  readonly codeTtlMs: number;
  readonly sendsBy: string;

  constructor(private readonly config: MonimeConfig, private readonly fetchImpl: typeof fetch = fetch) {
    this.live = !isTest(config.accessToken);
    this.codeTtlMs = durationMs(config.codeDuration);
    const by = [config.payoutToken ?? config.accessToken, config.payoutProxy?.href, config.payoutProblem].join(' ');
    this.sendsBy = crypto.createHash('sha256').update(by).digest('hex').slice(0, 12);
  }

  networkForProvider(providerId: string): Network | null {
    const hit = (Object.entries(this.config.providerIds) as [Network, string][]).find(([, id]) => id === providerId);
    return hit ? hit[0] : null;
  }

  networks(): Network[] {
    return Object.keys(this.config.providerIds) as Network[];
  }

  /** Money out has a key and an address of its own. Everything else goes straight to Monime with the main key. */
  private async ask(path: string, more: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Response> {
    const { accessToken, payoutToken, payoutProxy, payoutProblem } = this.config;
    const out = path.startsWith('/v1/payouts');
    if (out && payoutProblem) throw new RailRefusedError(payoutProblem, 403);
    const send: (url: string, init: Outgoing) => Promise<Response> = out && payoutProxy ? sendThrough(payoutProxy) : this.fetchImpl;
    return send(this.config.baseUrl + path, {
      ...more,
      headers: {
        Authorization: `Bearer ${(out && payoutToken) || accessToken}`,
        'Monime-Space-Id': this.config.spaceId,
        'Monime-Version': this.config.apiVersion,
        ...more.headers,
      },
      signal: AbortSignal.timeout(this.config.timeoutMs),
    });
  }

  /** Reads something. Moves nothing, so it needs no idempotency key. `said` is why not, when it was not given. */
  private async get(path: string): Promise<{ status: number; result: unknown; said: string }> {
    let res: Response;
    try {
      res = await this.ask(path);
    } catch (err) {
      throw noAnswer(err);
    }
    const text = await res.text().catch(() => '');
    let result: unknown;
    try {
      result = (JSON.parse(text) as { result?: unknown } | null)?.result;
    } catch {
      // not JSON: the status says enough
    }
    return { status: res.status, result, said: res.ok ? '' : monimeReason(text) };
  }

  private async post(path: string, body: unknown, idempotencyKey: string): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await this.ask(path, {
        method: 'POST',
        headers: { 'Idempotency-Key': monimeIdempotencyKey(idempotencyKey), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (err) {
      throw noAnswer(err);
    }
    const text = await res.text();
    if (!res.ok) {
      // Never log request headers: they carry the access token.
      console.error(`[monime] ${path} refused: HTTP ${res.status} ${text.slice(0, 300)}`);
      // Monime's own words, kept (without headers) so a refusal can be explained later.
      const message = `Monime did not accept the request (HTTP ${res.status}): ${monimeReason(text)}`;
      throw REFUSED.has(res.status) ? new RailRefusedError(message, res.status) : new RailUnavailableError(message);
    }
    try {
      const parsed = JSON.parse(text) as { result?: Record<string, unknown> };
      return parsed.result ?? {};
    } catch {
      throw new RailUnavailableError('Monime returned an unreadable response.');
    }
  }

  /** Read-only connection check: which providers the ids mean, and whether the token may use the Space. */
  async diagnose() {
    const get = (path: string) => this.get(path).catch((err: Error) => ({ status: 0, result: undefined as unknown, said: err.message }));
    const [momos, codes, payouts, cards, banks, accounts] = await Promise.all([
      get('/v1/momos?country=SL'),
      get('/v1/payment-codes?limit=1'),
      get(MonimeRail.SENDING),
      get('/v1/checkout-sessions?limit=1'),
      get('/v1/banks?country=SL'),
      get('/v1/financial-accounts?withBalance=true&limit=10'),
    ]);
    const list = Array.isArray(momos.result) ? (momos.result as Record<string, unknown>[]) : [];
    return {
      mode: this.live ? 'live' : 'test',
      moneyOut: { ownKey: Boolean(this.config.payoutToken), fixedAddress: Boolean(this.config.payoutProxy) },
      configuredProviders: this.config.providerIds,
      providers: list.map((m) => ({ id: m.providerId ?? m.id, name: m.name })),
      // Which banks Monime can take a payment from (canPayFrom) or pay out to.
      banks: (Array.isArray(banks.result) ? (banks.result as Record<string, unknown>[]) : []).map((b) => {
        const features = (b.featureSet ?? {}) as { payment?: { canPayFrom?: unknown }; payout?: { canPayTo?: unknown } };
        return {
          id: b.providerId ?? b.id,
          name: b.name,
          active: (b.status as { active?: unknown } | undefined)?.active === true,
          canPayFrom: features.payment?.canPayFrom === true,
          canPayTo: features.payout?.canPayTo === true,
        };
      }),
      // What there is to send from.
      accounts: (Array.isArray(accounts.result) ? (accounts.result as Record<string, unknown>[]) : []).map((a) => {
        const available = (a.balance as { available?: { currency?: unknown; value?: unknown } } | undefined)?.available;
        return { name: a.name, currency: available?.currency ?? a.currency, availableMinor: available?.value ?? null };
      }),
      httpStatus: {
        providers: momos.status, paymentCodes: codes.status, payouts: payouts.status,
        cardPayments: cards.status, banks: banks.status, accounts: accounts.status,
      },
      // Monime's own words for whatever it did not give.
      refused: Object.fromEntries(
        Object.entries({ providers: momos, paymentCodes: codes, payouts, cardPayments: cards, banks, accounts })
          .filter(([, answer]) => answer.said)
          .map(([name, answer]) => [name, answer.said]),
      ),
    };
  }

  private static readonly SENDING = '/v1/payouts?limit=1';

  /**
   * Monime gives "take money in" and "send money out" to a key separately, the second only together
   * with the addresses it may be used from. Listing payouts needs the same permission as making one,
   * and we read each payout later to see whether it arrived.
   */
  async maySend(): Promise<{ ok: boolean; said: string } | null> {
    try {
      const { status, said } = await this.get(MonimeRail.SENDING);
      if (status === 200) return { ok: true, said: '' };
      return status === 401 || status === 403 ? { ok: false, said: `Monime said no (HTTP ${status}): ${said}` } : null;
    } catch (err) {
      if (err instanceof RailRefusedError) return { ok: false, said: err.message };
      throw err;
    }
  }

  async collect(req: CollectionRequest): Promise<{ providerRef: string; instruction?: string }> {
    const body: Record<string, unknown> = {
      name: req.label.slice(0, 60),
      mode: 'one_time',
      amount: { currency: req.currency, value: req.amountMinor },
      duration: this.config.codeDuration,
      authorizedProviders: req.network
        ? [this.config.providerIds[req.network]]
        : Object.values(this.config.providerIds),
      reference: req.reference,
      metadata: { reference: req.reference },
    };
    if (req.phoneE164) body.authorizedPhoneNumber = req.phoneE164;
    let result: Record<string, unknown>;
    let lockedToPhone = Boolean(req.phoneE164);
    try {
      result = await this.post('/v1/payment-codes', body, req.idempotencyKey);
    } catch (err) {
      // Every live code tied to one phone and network was refused, while open codes were
      // paid. When Monime says no to the tied code, ask once for one any Orange Money or
      // Afrimoney phone can dial: the buyer still pays the same amount to the same order.
      if (!(err instanceof RailRefusedError) || !req.phoneE164) throw err;
      console.warn(`[monime] phone-locked code refused, trying an open one: ${err.message}`);
      delete body.authorizedPhoneNumber;
      body.authorizedProviders = Object.values(this.config.providerIds);
      lockedToPhone = false;
      result = await this.post('/v1/payment-codes', body, `${req.idempotencyKey}-open`);
    }
    const id = String(result.id ?? '');
    if (!id) throw new RailUnavailableError('Monime returned no payment code id.');
    const ussd = String(result.ussdCode ?? '');
    return {
      providerRef: id,
      instruction: !ussd
        ? undefined
        : lockedToPhone && req.phoneE164
          ? `Dial ${ussd} on ${localNumber(req.phoneE164)} and approve the payment.`
          : `Dial ${ussd} from your Orange Money or Afrimoney phone and approve the payment.`,
    };
  }

  async openPage(req: PageRequest): Promise<{ providerRef: string; url: string }> {
    const label = req.label.slice(0, 60);
    const result = await this.post('/v1/checkout-sessions', {
      name: label,
      lineItems: [{ type: 'custom', name: label, quantity: 1, price: { currency: req.currency, value: req.amountMinor } }],
      paymentOptions: {
        card: { disable: true },
        bank: { disable: false },
        momo: { disable: true },
        wallet: { disable: true },
      },
      successUrl: req.backUrl,
      cancelUrl: req.backUrl,
      brandingOptions: { primaryColor: '#0E6E6B' },
      reference: req.reference,
      metadata: { reference: req.reference },
    }, req.idempotencyKey);
    const id = String(result.id ?? '');
    const url = String(result.redirectUrl ?? '');
    if (!id || !/^https:\/\//.test(url)) throw new RailUnavailableError('Monime returned no payment page.');
    return { providerRef: id, url };
  }

  async payout(req: PayoutRequest): Promise<PayoutResult> {
    const body: Record<string, unknown> = {
      amount: { currency: req.currency, value: req.amountMinor },
      destination:
        'bankId' in req.to
          ? { type: 'bank', providerId: req.to.bankId, accountNumber: req.to.accountNumber }
          : { type: 'momo', providerId: this.config.providerIds[req.to.network], phoneNumber: req.to.phoneE164 },
      metadata: { reference: req.reference },
    };
    if (this.config.payoutFinancialAccountId) {
      body.source = { financialAccountId: this.config.payoutFinancialAccountId };
    }
    const result = await this.post('/v1/payouts', body, req.idempotencyKey);
    const id = String(result.id ?? '');
    if (!id) throw new RailUnavailableError('Monime returned no payout id.');
    return payoutResult(id, result);
  }

  async banks(): Promise<Bank[]> {
    const { status, result } = await this.get('/v1/banks?country=SL&limit=50');
    if (status !== 200) throw new RailUnavailableError(`Monime could not list the banks (HTTP ${status}).`);
    const list = (Array.isArray(result) ? result : []) as Array<{
      providerId?: string;
      name?: string;
      status?: { active?: boolean };
      featureSet?: { payout?: { canPayTo?: boolean } };
    }>;
    return list
      .filter((b) => b.providerId && b.name && b.status?.active !== false && b.featureSet?.payout?.canPayTo)
      .map((b) => ({ id: b.providerId!, name: b.name! }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async holderName(to: PayoutTo): Promise<string | null> {
    const [provider, account] =
      'bankId' in to ? [to.bankId, to.accountNumber] : [this.config.providerIds[to.network], to.phoneE164];
    const { status, result } = await this.get(`/v1/provider-kyc/${encodeURIComponent(provider)}?accountId=${encodeURIComponent(account)}`);
    if (status !== 200) return null;
    return (result as { account?: { holderName?: string } } | null)?.account?.holderName?.trim() || null;
  }

  /** The same as `get`, for answers that must be there. */
  private async read(path: string): Promise<unknown> {
    const { status, result } = await this.get(path);
    if (status < 200 || status > 299) throw new RailUnavailableError(`Monime could not answer (HTTP ${status}).`);
    return result;
  }

  /** A Monime checkout session that only takes cards. */
  async startCardPayment(req: CardPaymentRequest): Promise<{ providerRef: string; url: string }> {
    const off = { disable: true };
    const result = await this.post('/v1/checkout-sessions', {
      name: req.label.slice(0, 150),
      reference: req.reference,
      successUrl: req.returnUrl,
      cancelUrl: req.cancelUrl,
      lineItems: [{ type: 'custom', name: req.label.slice(0, 100), quantity: 1, price: { currency: req.currency, value: req.amountMinor } }],
      paymentOptions: { card: { disable: false }, bank: off, momo: off, wallet: off },
      metadata: { reference: req.reference },
    }, req.idempotencyKey);
    const id = String(result.id ?? '');
    const url = String(result.redirectUrl ?? '');
    if (!id || !url.startsWith('https://')) throw new RailUnavailableError('Monime returned no card page.');
    return { providerRef: id, url };
  }

  async cardPaymentState(providerRef: string): Promise<CardPaymentState> {
    const session = ((await this.read(`/v1/checkout-sessions/${encodeURIComponent(providerRef)}`)) ?? {}) as {
      status?: string;
      orderNumber?: string;
      lineItems?: { data?: Array<{ quantity?: number; price?: { currency?: string; value?: number } }> };
    };
    if (session.status === 'cancelled' || session.status === 'expired') return { status: 'failed' };
    if (session.status !== 'completed') return { status: 'processing' };
    const state: CardPaymentState = { status: 'completed' };
    const items = session.lineItems?.data;
    if (items?.length && items.every((i) => Number.isFinite(i.price?.value))) {
      state.amountMinor = items.reduce((sum, i) => sum + i.price!.value! * (i.quantity ?? 1), 0);
      state.currency = items[0].price!.currency;
    }
    if (session.orderNumber) {
      // Which card paid. Without it the money still arrives; the card is just not remembered.
      const payments = await this.read(`/v1/payments?orderNumber=${encodeURIComponent(session.orderNumber)}&limit=10`).catch(() => []);
      for (const p of (Array.isArray(payments) ? payments : []) as Array<{ status?: string; channel?: { scheme?: string; last4?: string } }>) {
        const scheme = p.channel?.scheme;
        const last4 = String(p.channel?.last4 ?? '');
        if (p.status === 'completed' && (scheme === 'visa' || scheme === 'mastercard') && /^\d{4}$/.test(last4)) state.card = { scheme, last4 };
      }
    }
    return state;
  }

  /**
   * GET /v1/payment-codes/{id}: the same payment code the webhooks describe, with its status and,
   * once paid, processedPaymentData (amount, provider and number). A one-time code is for one exact
   * amount, so the code's own amount stands in when Monime leaves processedPaymentData out.
   */
  async collectionStatus(providerRef: string): Promise<CollectionState> {
    const code = ((await this.read(`/v1/payment-codes/${encodeURIComponent(providerRef)}`)) ?? {}) as {
      status?: unknown;
      amount?: { currency?: unknown; value?: unknown };
      processedPaymentData?: {
        amount?: { currency?: unknown; value?: unknown };
        channelData?: { providerId?: unknown; accountId?: unknown };
      };
    };
    const status = typeof code.status === 'string' ? code.status.trim().toLowerCase() : '';
    if (!status) throw new RailUnavailableError('Monime returned a payment code with no status.');
    const paid = code.processedPaymentData ?? {};
    const amount = paid.amount && Number.isFinite(Number(paid.amount.value)) ? paid.amount : code.amount;
    const state: CollectionState = { status };
    if (amount && Number.isFinite(Number(amount.value))) {
      state.amountMinor = Number(amount.value);
      state.currency = String(amount.currency ?? '');
    }
    const channel = paid.channelData ?? {};
    if (typeof channel.providerId === 'string' && channel.providerId) state.providerId = channel.providerId;
    if (typeof channel.accountId === 'string' && channel.accountId) state.accountId = channel.accountId;
    return state;
  }

  async payoutStatus(providerRef: string): Promise<PayoutResult> {
    const { status, result } = await this.get(`/v1/payouts/${encodeURIComponent(providerRef)}`);
    if (status !== 200) throw new RailUnavailableError(`Monime could not report the payout (HTTP ${status}).`);
    return payoutResult(providerRef, (result ?? {}) as Record<string, unknown>);
  }
}
