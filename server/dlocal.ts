import crypto from 'node:crypto';

/**
 * dLocal: keeps the Visa or Mastercard someone saves in Anbarr Pay, and charges it when they top up.
 *
 * The card is typed into dLocal's own card field (Smart Fields), which runs on dLocal's page inside
 * ours and hands back a short-lived token. We send that token to dLocal to save the card and get a
 * card ID back. Anbarr Pay keeps only that ID, the brand, the last four digits and the expiry date:
 * never the card number or the security code.
 *
 * Docs: https://docs.dlocal.com/docs/set-up-smart-fields, https://docs.dlocal.com/docs/saving-cards,
 * https://docs.dlocal.com/reference/payins-security.md, https://docs.dlocal.com/reference/payment-status-codes.md
 */

export type CardScheme = 'visa' | 'mastercard';

export interface SavedVaultCard {
  cardId: string;
  scheme: CardScheme | null;
  last4: string;
  expMonth: number;
  expYear: number;
}

export interface VaultPayer {
  name: string;
  email: string;
  userReference: string;
  ip?: string;
}

export interface VaultCharge {
  cardId: string;
  amountMinor: number;
  currency: 'SLE';
  /** Our own payment ID. dLocal refuses a second payment with the same one. */
  orderId: string;
  notificationUrl: string;
  /** Where the bank's "is this you?" page sends the person when it is done. */
  callbackUrl: string;
  payer: VaultPayer;
}

export interface VaultPayment {
  /** dLocal's payment ID. */
  paymentId: string;
  /** Our own payment ID, as dLocal has it. */
  orderId?: string;
  status: 'processing' | 'completed' | 'failed';
  /** The bank's own check (3D Secure), when it wants one before paying. */
  authUrl?: string;
  amountMinor?: number;
  currency?: string;
  card?: { scheme: CardScheme; last4: string };
  /** Words we can show the person when the bank said no. */
  failureReason?: string;
}

/** The card company behind saved cards. Tests use a fake; production uses dLocal. */
export interface CardVault {
  readonly name: string;
  readonly live: boolean;
  /** What the browser needs to draw dLocal's card field. */
  cardField(): { key: string; script: string };
  saveCard(req: { token: string; holderName: string; payer: VaultPayer }): Promise<SavedVaultCard>;
  chargeCard(req: VaultCharge): Promise<VaultPayment>;
  paymentState(paymentId: string): Promise<VaultPayment>;
  deleteCard(cardId: string): Promise<void>;
  /** True when a notification really came from the card company. */
  verifyNotification(rawBody: string, headers: { date?: string; authorization?: string }): boolean;
}

/** The card company could not be reached or gave an answer we cannot use. Nothing was charged. */
export class VaultUnavailableError extends Error {}
/** The card company answered and said no to this request (bad card, not switched on…). */
export class VaultRefusedError extends VaultUnavailableError {
  constructor(message: string, public readonly customerMessage: string) {
    super(message);
  }
}

export interface DlocalConfig {
  login: string;
  transKey: string;
  secretKey: string;
  /** The key dLocal gives for Smart Fields in the browser. */
  fieldsKey: string;
  live: boolean;
  timeoutMs?: number;
}

const SANDBOX = { api: 'https://sandbox.dlocal.com', script: 'https://js-sandbox.dlocal.com' };
const LIVE = { api: 'https://api.dlocal.com', script: 'https://js.dlocal.com' };

/** Reads DLOCAL_* from the environment. Null when saved cards are not set up or not switched on. */
export function dlocalConfigFromEnv(env: NodeJS.ProcessEnv = process.env): DlocalConfig | null {
  if (env.SAVED_CARDS_ENABLED?.trim() !== 'true') return null;
  const login = env.DLOCAL_LOGIN?.trim() ?? '';
  const transKey = env.DLOCAL_TRANS_KEY?.trim() ?? '';
  const secretKey = env.DLOCAL_SECRET_KEY?.trim() ?? '';
  const fieldsKey = env.DLOCAL_SMART_FIELDS_KEY?.trim() ?? '';
  const missing = Object.entries({ DLOCAL_LOGIN: login, DLOCAL_TRANS_KEY: transKey, DLOCAL_SECRET_KEY: secretKey, DLOCAL_SMART_FIELDS_KEY: fieldsKey })
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length) throw new Error(`Saved cards are switched on but ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} missing.`);
  return { login, transKey, secretKey, fieldsKey, live: env.DLOCAL_LIVE?.trim() === 'true' };
}

/** dLocal's brand codes. Anything but Visa or Mastercard is not taken. */
export function schemeOf(brand: unknown): CardScheme | null {
  const b = String(brand ?? '').trim().toUpperCase();
  if (b === 'VI' || b === 'VISA' || b === 'VD') return 'visa';
  if (b === 'MC' || b === 'MASTERCARD' || b === 'MD') return 'mastercard';
  return null;
}

/** Reasons from https://docs.dlocal.com/reference/payment-status-codes.md, in plain words. */
const DECLINE_WORDS: Record<string, string> = {
  '301': 'Your bank said no to this payment.',
  '302': 'There is not enough money on this card.',
  '305': 'Too many tries on this card. Try again later.',
  '306': 'Your bank wants you to call them before this card can be used.',
  '308': 'This card is switched off. Ask your bank.',
  '309': 'This card has expired. Remove it and save your new card.',
  '310': 'This card was reported lost. Remove it and save another.',
  '313': 'This card was reported stolen. Remove it and save another.',
  '316': 'This card cannot be used for this payment.',
  '319': 'This amount is over the limit your bank allows on this card.',
  '325': 'Too many payments on this card in a short time. Try again later.',
  '331': 'The payment was stopped before it finished.',
  '340': 'The payment took too long and was stopped.',
  '341': 'Your bank check was not finished, so nothing was taken.',
  '344': 'This is over the spending limit on your card.',
};

export function declineWords(code: unknown): string {
  return DECLINE_WORDS[String(code ?? '')] ?? 'The card payment did not go through. Nothing was added.';
}

const toMinorUnits = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : undefined;
};

/** Reads a dLocal payment object into what we need. */
export function paymentFrom(body: Record<string, unknown>): VaultPayment {
  const paymentId = String(body.id ?? '');
  const status = String(body.status ?? '').toUpperCase();
  const card = (body.card ?? {}) as Record<string, unknown>;
  const scheme = schemeOf(card.brand);
  const last4 = String(card.last4 ?? '');
  const three = (body.three_dsecure ?? {}) as Record<string, unknown>;
  const redirect = String(three.redirect_url ?? body.redirect_url ?? '');
  const out: VaultPayment = {
    paymentId,
    orderId: typeof body.order_id === 'string' ? body.order_id : undefined,
    // AUTHORIZED is not money yet: it is only paid once it is captured, which we never leave open.
    status: status === 'PAID' ? 'completed' : status === 'REJECTED' || status === 'CANCELLED' ? 'failed' : 'processing',
    amountMinor: toMinorUnits(body.amount),
    currency: typeof body.currency === 'string' ? body.currency : undefined,
  };
  if (scheme && /^\d{4}$/.test(last4)) out.card = { scheme, last4 };
  if (out.status === 'processing' && redirect.startsWith('https://')) out.authUrl = redirect;
  if (out.status === 'failed') out.failureReason = declineWords(body.status_code);
  return out;
}

export function dlocalSignature(secretKey: string, login: string, date: string, body: string): string {
  return crypto.createHmac('sha256', secretKey).update(`${login}${date}${body}`, 'utf8').digest('hex');
}

export class DlocalVault implements CardVault {
  readonly name = 'dlocal';
  readonly live: boolean;
  private readonly base: typeof LIVE;

  constructor(private readonly config: DlocalConfig, private readonly fetchImpl: typeof fetch = fetch) {
    this.live = config.live;
    this.base = config.live ? LIVE : SANDBOX;
  }

  cardField() {
    return { key: this.config.fieldsKey, script: this.base.script };
  }

  private async send(method: 'GET' | 'POST' | 'DELETE', path: string, payload?: unknown): Promise<Record<string, unknown>> {
    const body = payload === undefined ? '' : JSON.stringify(payload);
    const date = new Date().toISOString();
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base.api}${path}`, {
        method,
        headers: {
          'X-Date': date,
          'X-Login': this.config.login,
          'X-Trans-Key': this.config.transKey,
          'X-Version': '2.1',
          'Content-Type': 'application/json',
          Authorization: `V2-HMAC-SHA256, Signature: ${dlocalSignature(this.config.secretKey, this.config.login, date, body)}`,
        },
        body: body || undefined,
        signal: AbortSignal.timeout(this.config.timeoutMs ?? 20_000),
      });
    } catch {
      throw new VaultUnavailableError('dLocal could not be reached.');
    }
    const answer = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return answer;
    const detail = [answer.code, answer.message].filter(Boolean).join(': ');
    if (res.status >= 400 && res.status < 500) {
      throw new VaultRefusedError(`dLocal refused ${method} ${path} (HTTP ${res.status}${detail ? `, ${detail}` : ''}).`, 'The card company did not accept this card. Check the details and try again.');
    }
    throw new VaultUnavailableError(`dLocal could not answer (HTTP ${res.status}).`);
  }

  async saveCard(req: { token: string; holderName: string; payer: VaultPayer }): Promise<SavedVaultCard> {
    const answer = await this.send('POST', '/secure_cards', {
      country: 'SL',
      card: { token: req.token, holder_name: req.holderName },
      payer: { name: req.payer.name, email: req.payer.email, user_reference: req.payer.userReference, ...(req.payer.ip ? { ip: req.payer.ip } : {}) },
    });
    const cardId = String(answer.card_id ?? '');
    const last4 = String(answer.last4 ?? '');
    const expMonth = Number(answer.expiration_month);
    const expYear = Number(answer.expiration_year);
    if (!cardId || !/^\d{4}$/.test(last4) || !Number.isInteger(expMonth) || !Number.isInteger(expYear)) {
      throw new VaultUnavailableError('dLocal saved the card but did not say which card it was.');
    }
    return { cardId, scheme: schemeOf(answer.brand), last4, expMonth, expYear };
  }

  async chargeCard(req: VaultCharge): Promise<VaultPayment> {
    const answer = await this.send('POST', '/payments', {
      amount: req.amountMinor / 100,
      currency: req.currency,
      country: 'SL',
      payment_method_id: 'CARD',
      payment_method_flow: 'DIRECT',
      payer: { name: req.payer.name, email: req.payer.email, user_reference: req.payer.userReference, ...(req.payer.ip ? { ip: req.payer.ip } : {}) },
      card: { card_id: req.cardId, capture: true },
      order_id: req.orderId,
      description: 'Add money to Anbarr Pay',
      notification_url: req.notificationUrl,
      callback_url: req.callbackUrl,
    });
    const payment = paymentFrom(answer);
    if (!payment.paymentId) throw new VaultUnavailableError('dLocal took the payment but gave no payment ID.');
    return payment;
  }

  async paymentState(paymentId: string): Promise<VaultPayment> {
    return paymentFrom(await this.send('GET', `/payments/${encodeURIComponent(paymentId)}`));
  }

  async deleteCard(cardId: string): Promise<void> {
    await this.send('DELETE', `/secure_cards/${encodeURIComponent(cardId)}`);
  }

  verifyNotification(rawBody: string, headers: { date?: string; authorization?: string }): boolean {
    const date = headers.date?.trim() ?? '';
    const given = /Signature:\s*([0-9a-f]{64})\s*$/i.exec(headers.authorization ?? '')?.[1]?.toLowerCase();
    if (!date || !given) return false;
    const expected = dlocalSignature(this.config.secretKey, this.config.login, date, rawBody);
    return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(given, 'hex'));
  }
}
