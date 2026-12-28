import crypto from 'node:crypto';
import type {
  AnbarrDatabase,
  StoredCheckoutSession,
  StoredEmbedChallenge,
  StoredSecurityEvent,
  StoredUser,
} from './db.ts';

/**
 * Paying with Anbarr Pay inside a shop's own page (the embedded checkout).
 *
 * The shop (ABU Marketplace, for one) shows Anbarr Pay's checkout in a frame on its own page. The
 * frame is served from Anbarr Pay's site, so everything the buyer types there (their phone or
 * email, the one-time code, their PIN) goes to Anbarr Pay and never passes through the shop's page
 * or the shop's server. The shop only learns that the order was paid, through its signed webhook.
 *
 * The buyer's steps:
 *   1. They type the phone number or email of their Anbarr Pay account (`identify`).
 *   2. Anbarr Pay sends a 6-digit code to that account: by text to the number they typed when this
 *      deployment can send texts, otherwise to the account's email. They type it (`verifyCode`).
 *      That proves they hold the account's phone or email, and returns a token for this one payment.
 *   3. They see the shop, the amount and whether their balance covers it, and confirm with their PIN
 *      or a passkey (`pay`). The payment then settles exactly like any other gateway payment
 *      (`deps.settle`), so DealGuard holds and releases it the same way.
 *
 * What keeps it safe:
 *   - The frame may only be shown on the origin the shop named when it created the checkout, and
 *     only if that origin is on the shop key's allow list (`embedAncestors`, `embedFrameHeaders`).
 *   - The checkout answers the same whether or not a number or email has an account, and whether it
 *     matched one account or several, so it cannot be used to find out who has Anbarr Pay. A code is
 *     only sent when exactly one open account matched.
 *   - Codes: at most 5 per checkout, at most 3 per phone or email in 15 minutes (matched or not),
 *     5 wrong tries per code, 10 minutes to use it. Codes and tokens are kept only as hashes.
 *   - The token pays only this checkout, once, within 10 minutes, with at most 5 PIN tries, and the
 *     account's own PIN lockout still applies on top.
 *   - The frame never gets a sign-in session for the account: no balance list, no history, nothing
 *     the frame could keep. The buyer's app stays the place to manage the wallet.
 */

export const EMBED_CODE_TTL_MS = 10 * 60 * 1000;
export const EMBED_TOKEN_TTL_MS = 10 * 60 * 1000;
export const EMBED_CODES_PER_CHECKOUT = 5;
export const EMBED_CODES_PER_IDENTIFIER = 3;
export const EMBED_IDENTIFIER_WINDOW_MS = 15 * 60 * 1000;
export const EMBED_CODE_ATTEMPTS = 5;
export const EMBED_PAY_ATTEMPTS = 5;

export class EmbedError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

type SecurityEventType = StoredSecurityEvent['eventType'];
type SecurityMethod = StoredSecurityEvent['method'];

export interface PasskeyAssertion {
  challengeId: string;
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

export interface EmbedDeps {
  db: Pick<
    AnbarrDatabase,
    | 'getCheckoutSessionById'
    | 'insertEmbedChallenge'
    | 'updateEmbedChallenge'
    | 'getEmbedChallenge'
    | 'countEmbedChallengesForSession'
    | 'countEmbedChallengesForIdentifier'
    | 'getUserById'
    | 'getUserByEmailExact'
    | 'saveWebAuthnChallenge'
  >;
  /** Every account on this phone number, in its usual spellings. */
  findAccountsByPhone: (raw: unknown) => Promise<StoredUser[]>;
  /** The number in +232 form, or null when it is not a phone number. */
  normalizePhone: (raw: unknown) => string | null;
  isClosed: (user: StoredUser) => boolean;
  /** Whether this deployment can really send a text message. */
  phoneCodesAvailable: () => boolean;
  /** How a phone code reaches the buyer, for "We sent a code in ...": "a WhatsApp message" or "a text". */
  phoneCodeLabel?: () => string;
  sendCode: (params: {
    channel: 'email' | 'phone';
    destination: string;
    code: string;
    userName: string;
    /** The account's email, for when a phone code cannot be delivered. */
    fallbackEmail?: string;
  }) => Promise<unknown>;
  /** Keeps work going after the reply is sent (Vercel's waitUntil). */
  background: (work: Promise<unknown>) => void;
  hashCode: (code: string, salt: string) => string;
  checkCode: (code: string, salt: string, hash: string) => boolean;
  verifyPin: (user: StoredUser, pin: string) => Promise<{ ok: true } | { ok: false; status: number; error: string }>;
  isValidPin: (pin: string) => boolean;
  verifyPasskey: (user: StoredUser, assertion: PasskeyAssertion) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Settles the checkout from this payer's wallet, the same way as every gateway payment. */
  settle: (payer: StoredUser, sessionId: string, method: 'pin' | 'biometric') => Promise<{ status: number; body: Record<string, unknown> }>;
  recordSecurityEvent: (userId: string, type: SecurityEventType, method: SecurityMethod, outcome: 'success' | 'failure' | 'blocked', detail: string) => Promise<unknown>;
  newId: (prefix: string) => string;
  now?: () => number;
  randomCode?: () => string;
}

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/;

/** What the buyer typed, made comparable: an email in lower case, or a number in +232 form. */
export function readIdentifier(
  raw: unknown,
  normalizePhone: (raw: unknown) => string | null,
): { kind: 'email' | 'phone'; value: string } | null {
  const text = String(raw ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 120);
  if (!text) return null;
  if (text.includes('@')) {
    const email = text.toLowerCase();
    return EMAIL.test(email) ? { kind: 'email', value: email } : null;
  }
  const phone = normalizePhone(text);
  return phone ? { kind: 'phone', value: phone } : null;
}

export function maskEmail(email: string): string {
  const [name, domain] = email.split('@');
  if (!domain) return '***';
  return `${name.slice(0, 1)}${'*'.repeat(Math.max(2, Math.min(name.length - 1, 6)))}@${domain}`;
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return `•••• ${digits.slice(-3)}`;
}

/** The only origins allowed to show this checkout in a frame. */
export function embedAncestors(session: Pick<StoredCheckoutSession, 'parentOrigin' | 'allowedOrigins'> | null): string[] {
  if (!session?.parentOrigin) return [];
  let origin: string;
  try {
    const url = new URL(session.parentOrigin);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return [];
    origin = url.origin;
  } catch {
    return [];
  }
  // A key that allows any site ("*") is not enough: the frame needs the shop's own address.
  return (session.allowedOrigins ?? []).includes(origin) ? [origin] : [];
}

/**
 * Headers for the embedded checkout page. `frame-ancestors` names only the shop's own origin, so no
 * other site can put the checkout in a frame and trick a buyer into typing their PIN into it. With
 * `strict`, scripts are limited to this site and to the inline scripts already in the page,
 * allowed one by one by their hash.
 */
export function embedFrameHeaders(html: string, ancestors: string[], opts: { strict: boolean }): Record<string, string> {
  const frameAncestors = ancestors.length ? ancestors.join(' ') : "'none'";
  const directives = [`frame-ancestors ${frameAncestors}`, "base-uri 'none'", "object-src 'none'", "form-action 'self'"];
  if (opts.strict) {
    const hashes = new Set<string>();
    let handlers = false;
    for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      const attrs = match[1];
      if (/\bsrc\s*=/.test(attrs) || /type\s*=\s*["']application\/(ld\+)?json["']/i.test(attrs)) continue;
      hashes.add(`'sha256-${crypto.createHash('sha256').update(match[2]).digest('base64')}'`);
    }
    for (const match of html.matchAll(/\son[a-z]+\s*=\s*"([^"]*)"/gi)) {
      handlers = true;
      hashes.add(`'sha256-${crypto.createHash('sha256').update(match[1]).digest('base64')}'`);
    }
    directives.push(
      "default-src 'self'",
      `script-src 'self'${handlers ? " 'unsafe-hashes'" : ''}${[...hashes].map((h) => ` ${h}`).join('')}`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob:",
      "connect-src 'self'",
    );
  }
  return {
    'Content-Security-Policy': directives.join('; '),
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  };
}

/** What the frame shows about the payer once the code is checked: never the full balance. */
export function payerView(user: StoredUser, session: StoredCheckoutSession) {
  const short = Math.max(0, Math.round((session.amount - user.balance) * 100) / 100);
  return {
    firstName: (user.name || '').trim().split(/\s+/)[0] || 'there',
    handle: '@' + user.handle,
    enoughBalance: short === 0,
    shortBy: short,
    hasPin: Boolean(user.pinHash && user.pinSalt),
    hasPasskey: user.biometricCredentials.length > 0,
  };
}

export function createEmbeddedCheckout(deps: EmbedDeps) {
  const now = deps.now ?? (() => Date.now());
  const randomCode = deps.randomCode ?? (() => String(crypto.randomInt(100_000, 1_000_000)));

  async function openSession(sessionId: string): Promise<StoredCheckoutSession> {
    const session = await deps.db.getCheckoutSessionById(sessionId);
    if (!session || embedAncestors(session).length === 0) throw new EmbedError('Checkout session not found.', 404);
    if (session.status !== 'open') {
      throw new EmbedError(session.status === 'paid' ? 'This order has already been paid.' : 'This checkout is no longer open. Go back to the shop and start again.', 409);
    }
    if (now() > Date.parse(session.expiresAt)) throw new EmbedError('This checkout has expired. Go back to the shop and start again.', 409);
    return session;
  }

  /** Exactly one open account that is not the shop itself, or nobody. */
  async function accountFor(id: { kind: 'email' | 'phone'; value: string }, session: StoredCheckoutSession): Promise<StoredUser | null> {
    let candidates: StoredUser[];
    if (id.kind === 'email') {
      const found = await deps.db.getUserByEmailExact(id.value);
      candidates = found ? [found] : [];
    } else {
      candidates = await deps.findAccountsByPhone(id.value);
    }
    const open = candidates.filter((u) => !deps.isClosed(u));
    if (open.length !== 1 || open[0].id === session.merchantId) return null;
    return open[0];
  }

  /** Step 1: send a code to the account the buyer named. The answer never says whether it matched. */
  async function identify(sessionId: string, rawIdentifier: unknown) {
    const id = readIdentifier(rawIdentifier, deps.normalizePhone);
    if (!id) throw new EmbedError('Enter the phone number or email of your Anbarr Pay account.', 400);
    const session = await openSession(sessionId);

    if ((await deps.db.countEmbedChallengesForSession(session.id)) >= EMBED_CODES_PER_CHECKOUT) {
      throw new EmbedError('This checkout has asked for too many codes. Go back to the shop and start again.', 429);
    }
    const identifierHash = sha256(`embed:${id.value}`);
    const since = new Date(now() - EMBED_IDENTIFIER_WINDOW_MS).toISOString();
    if ((await deps.db.countEmbedChallengesForIdentifier(identifierHash, since)) >= EMBED_CODES_PER_IDENTIFIER) {
      throw new EmbedError('Too many codes were sent to that number or email. Wait 15 minutes and try again.', 429);
    }

    const account = await accountFor(id, session);
    // The channel follows what was typed, not who matched, so the answer is the same for everyone.
    const channel: 'email' | 'phone' = id.kind === 'phone' && deps.phoneCodesAvailable() ? 'phone' : 'email';
    const code = randomCode();
    const salt = crypto.randomBytes(16).toString('hex');
    const challenge: StoredEmbedChallenge = {
      id: deps.newId('EMC'),
      sessionId: session.id,
      userId: account?.id,
      identifierHash,
      channel,
      // Nobody matched: keep the hash of a code nobody was sent, so every guess is simply wrong.
      codeHash: deps.hashCode(account ? code : crypto.randomBytes(16).toString('hex'), salt),
      codeSalt: salt,
      attempts: 0,
      payAttempts: 0,
      createdAt: new Date(now()).toISOString(),
      expiresAt: new Date(now() + EMBED_CODE_TTL_MS).toISOString(),
    };
    await deps.db.insertEmbedChallenge(challenge);

    if (account) {
      const destination = channel === 'phone' ? id.value : account.email;
      // Sent after the reply, so a matched number does not answer more slowly than an unknown one.
      deps.background(
        Promise.resolve()
          .then(() =>
            deps.sendCode({
              channel,
              destination,
              code,
              userName: account.name || 'Anbarr Pay customer',
              // Sent after the reply, so falling back to the email tells the page nothing.
              ...(channel === 'phone' && account.email ? { fallbackEmail: account.email } : {}),
            }),
          )
          .catch((err) => console.warn('[embed] could not send a checkout code:', err instanceof Error ? err.message : err)),
      );
    }

    const phoneLabel = deps.phoneCodeLabel?.() ?? 'a text';
    const sentTo =
      channel === 'phone'
        ? `${phoneLabel} to ${maskPhone(id.value)}`
        : id.kind === 'email'
          ? `an email to ${maskEmail(id.value)}`
          : 'an email to the address on that Anbarr Pay account';
    return {
      challengeId: challenge.id,
      channel,
      message:
        `If that is an Anbarr Pay account, we sent ${sentTo} with a 6-digit code. It works for 10 minutes.` +
        (channel === 'phone' && phoneLabel === 'a WhatsApp message' ? ' If it does not come on WhatsApp, look in your email.' : ''),
      expiresAt: challenge.expiresAt,
    };
  }

  async function loadChallenge(sessionId: string, challengeId: string): Promise<StoredEmbedChallenge> {
    const challenge = await deps.db.getEmbedChallenge(String(challengeId ?? '').slice(0, 48));
    if (!challenge || challenge.sessionId !== sessionId) throw new EmbedError('That code is not for this checkout. Ask for a new one.', 404);
    return challenge;
  }

  /** Step 2: check the code. Returns a token for this one payment, and who is paying. */
  async function verifyCode(sessionId: string, challengeId: string, rawCode: unknown) {
    const code = String(rawCode ?? '').replace(/\s/g, '');
    if (!/^\d{6}$/.test(code)) throw new EmbedError('Enter the 6-digit code.', 400);
    const session = await openSession(sessionId);
    const challenge = await loadChallenge(session.id, challengeId);
    if (challenge.verifiedAt) throw new EmbedError('That code was already used. Ask for a new one.', 409);
    if (now() > Date.parse(challenge.expiresAt)) throw new EmbedError('That code has expired. Ask for a new one.', 410);
    if (challenge.attempts >= EMBED_CODE_ATTEMPTS) throw new EmbedError('Too many wrong codes. Ask for a new one.', 429);

    const user = challenge.userId ? await deps.db.getUserById(challenge.userId) : null;
    if (!user || deps.isClosed(user) || !deps.checkCode(code, challenge.codeSalt, challenge.codeHash)) {
      challenge.attempts += 1;
      await deps.db.updateEmbedChallenge(challenge);
      const left = EMBED_CODE_ATTEMPTS - challenge.attempts;
      if (left <= 0) throw new EmbedError('Too many wrong codes. Ask for a new one.', 429);
      throw new EmbedError(`That code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.`, 401);
    }

    const token = crypto.randomBytes(32).toString('hex');
    challenge.tokenHash = sha256(token);
    challenge.verifiedAt = new Date(now()).toISOString();
    challenge.expiresAt = new Date(now() + EMBED_TOKEN_TTL_MS).toISOString();
    await deps.db.updateEmbedChallenge(challenge);
    await deps.recordSecurityEvent(user.id, 'login_success', 'system', 'success',
      `Confirmed a one-time code to pay ${session.merchantName} (${session.id}) inside its page`);
    return { token, payer: payerView(user, session) };
  }

  /** The verified payer behind a token, if the token still pays this checkout. */
  async function payerFor(sessionId: string, challengeId: string, token: unknown) {
    const session = await openSession(sessionId);
    const challenge = await loadChallenge(session.id, challengeId);
    const raw = String(token ?? '');
    if (!challenge.verifiedAt || !challenge.tokenHash || !/^[0-9a-f]{64}$/.test(raw) || !sameHash(sha256(raw), challenge.tokenHash)) {
      throw new EmbedError('Confirm the code again to pay.', 401);
    }
    if (challenge.usedAt) throw new EmbedError('This payment was already made.', 409);
    if (now() > Date.parse(challenge.expiresAt)) throw new EmbedError('That took too long. Ask for a new code to pay.', 410);
    const user = challenge.userId ? await deps.db.getUserById(challenge.userId) : null;
    if (!user || deps.isClosed(user)) throw new EmbedError('Confirm the code again to pay.', 401);
    return { session, challenge, user };
  }

  /** Lets the buyer confirm with a passkey instead of their PIN, where their device has one. */
  async function passkeyOptions(sessionId: string, challengeId: string, token: unknown, rpId: string) {
    const { user } = await payerFor(sessionId, challengeId, token);
    if (user.biometricCredentials.length === 0) throw new EmbedError('No passkey is set up on this account. Use your PIN.', 400);
    const challenge = crypto.randomBytes(32).toString('base64url');
    const webauthnId = deps.newId('CHL');
    await deps.db.saveWebAuthnChallenge({
      challengeId: webauthnId,
      challenge,
      userId: user.id,
      rpId,
      type: 'login',
      expiresAt: now() + 5 * 60 * 1000,
    });
    return {
      challengeId: webauthnId,
      options: {
        challenge,
        rpId,
        timeout: 60000,
        userVerification: 'required',
        allowCredentials: user.biometricCredentials.map((c) => ({ id: c.id, type: 'public-key' })),
      },
    };
  }

  /** Step 3: the buyer confirms with their PIN or passkey, and the checkout is paid. */
  async function pay(
    sessionId: string,
    challengeId: string,
    token: unknown,
    auth: { method?: unknown; pin?: unknown; passkey?: Partial<PasskeyAssertion> },
  ) {
    const { session, challenge, user } = await payerFor(sessionId, challengeId, token);
    if (challenge.payAttempts >= EMBED_PAY_ATTEMPTS) throw new EmbedError('Too many tries. Ask for a new code to pay.', 429);
    challenge.payAttempts += 1;
    await deps.db.updateEmbedChallenge(challenge);

    let method: 'pin' | 'biometric';
    if (auth.method === 'passkey') {
      const p = auth.passkey ?? {};
      const check = await deps.verifyPasskey(user, {
        challengeId: String(p.challengeId ?? '').slice(0, 64),
        credentialId: String(p.credentialId ?? '').slice(0, 512),
        clientDataJSON: String(p.clientDataJSON ?? ''),
        authenticatorData: String(p.authenticatorData ?? ''),
        signature: String(p.signature ?? ''),
      });
      if (check.ok === false) {
        await deps.recordSecurityEvent(user.id, 'login_failed', 'biometric', 'failure', `Embedded checkout passkey refused for ${session.id}: ${check.error}`);
        throw new EmbedError(check.error, 401);
      }
      method = 'biometric';
    } else {
      const pin = String(auth.pin ?? '').trim();
      if (!deps.isValidPin(pin)) throw new EmbedError('Enter your Anbarr Pay PIN.', 400);
      const check = await deps.verifyPin(user, pin);
      if (check.ok === false) throw new EmbedError(check.error, check.status);
      method = 'pin';
    }

    const result = await deps.settle(user, session.id, method);
    if (result.status >= 300) {
      throw new EmbedError(String(result.body.error ?? 'The payment did not go through. Nothing was taken.'), result.status);
    }
    challenge.usedAt = new Date(now()).toISOString();
    await deps.db.updateEmbedChallenge(challenge);
    const paidSession = result.body.session as { id?: string; reference?: string } | undefined;
    const transaction = result.body.transaction as { id?: string } | undefined;
    return {
      paid: true,
      sessionId: paidSession?.id ?? session.id,
      reference: paidSession?.reference ?? session.reference ?? null,
      transactionId: transaction?.id ?? null,
      amount: session.amount,
      merchantName: session.merchantName,
    };
  }

  return { identify, verifyCode, passkeyOptions, pay };
}

export type EmbeddedCheckout = ReturnType<typeof createEmbeddedCheckout>;
