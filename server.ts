import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  AnbarrDatabase,
  fromMinor,
  toMinor,
  type StoredCard,
  type StoredCheckoutSession,
  type StoredListing,
  type StoredMerchantKey,
  type StoredMeter,
  type StoredOrder,
  type StoredPaymentRequest,
  type StoredRecipient,
  type StoredSecurityEvent,
  type StoredTransaction,
  type StoredUser,
  type StoredWebhookDelivery,
  type StoredWebhookEndpoint,
  type WebhookEndpointMode,
  type WebhookEventType,
} from './server/db';
import {
  dispatchExternalPayoutRail,
  dispatchPinResetOtp,
  generateUtilityToken,
  generateVirtualCardPanDetails,
} from './server/rails';
import {
  createRateLimiter,
  hashPassword,
  hashSha256,
  isValidPin,
  normalizeHandle,
  sanitizeText,
  sendPinnedHttpsWebhook,
  signGatewayPayload,
  signWebhookHeader,
  validateHttpsWebhookUrl,
  validateIsoPinStrength,
  verifyPassword,
  verifySha256TimingSafe,
  verifyWebhookSignatureHeader,
} from './server/security';

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const SCA_TTL_MS = 120 * 1000;
const RESERVE_BPS = 1500; // 15% of settled gateway checkouts held in merchant refund reserve

const PIN_LOCKOUT_STEPS_MS = [30 * 1000, 5 * 60 * 1000, 30 * 60 * 1000] as const;
const MAX_PIN_ATTEMPTS_PER_ROUND = 5;
const MAX_TOTAL_PIN_ATTEMPTS = 10;

const VALID_CHANNELS = new Set(['anbarr', 'orange', 'africell', 'qmoney', 'bank']);
const VALID_CATEGORIES = new Set(['Goods', 'Services', 'Wholesale', 'Digital']);
const VALID_PROVIDERS = new Set(['EDSA', 'NRA', 'GUMA', 'Airtime']);
const VALID_WEBHOOK_EVENTS: Set<WebhookEventType> = new Set([
  'checkout.session.created',
  'payment.succeeded',
  'payment.refunded',
  'checkout.session.expired',
  'webhook.test',
]);
const WEBHOOK_RETRY_DELAYS_MS = [5_000, 30_000, 120_000] as const;

const KYC_LIMITS = {
  standard: {
    perTransactionMax: 2_500,
    dailyOutflowMax: 5_000,
    maxWalletBalance: 25_000,
    maxVirtualCards: 2,
  },
  verified: {
    perTransactionMax: 250_000,
    dailyOutflowMax: 1_000_000,
    maxWalletBalance: 5_000_000,
    maxVirtualCards: 10,
  },
} as const;

export interface AppServerOptions {
  dbPath?: string;
  isProd?: boolean;
  attachVite?: boolean;
  disableWorker?: boolean;
}

function roundMoney(n: number): number {
  return fromMinor(toMinor(n));
}

function parsePositiveAmount(raw: unknown, max = 100_000_000): number | null {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > max) return null;
  const rounded = roundMoney(num);
  return rounded > 0 ? rounded : null;
}

function newId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function computeTransferFee(channel: string, amount: number): number {
  if (channel === 'anbarr' || channel === 'bank') return 0;
  return Math.min(25, roundMoney(amount * 0.005));
}

function sanitizeMetadata(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 12) break;
    const cleanKey = sanitizeText(k, 40);
    if (!cleanKey) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[cleanKey] = String(v).slice(0, 160);
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function sanitizeRedirectUrl(raw: unknown): string | undefined {
  const clean = sanitizeText(raw, 240);
  if (!clean) return undefined;
  try {
    const parsed = new URL(clean);
    if (
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'))
    ) {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return undefined;
}

function parseWebhookEvents(raw: unknown): WebhookEventType[] {
  if (!Array.isArray(raw)) {
    return ['checkout.session.created', 'payment.succeeded', 'payment.refunded', 'checkout.session.expired'];
  }
  const filtered = raw.filter(
    (ev): ev is WebhookEventType => typeof ev === 'string' && VALID_WEBHOOK_EVENTS.has(ev as WebhookEventType),
  );
  return filtered.length > 0 ? Array.from(new Set(filtered)) : ['payment.succeeded', 'payment.refunded'];
}

function isOriginAllowed(originHeader: string | undefined, allowedOrigins: string[]): boolean {
  if (allowedOrigins.includes('*')) return true;
  if (!originHeader) return false;
  try {
    const origin = new URL(originHeader).origin;
    return allowedOrigins.includes(origin);
  } catch {
    return false;
  }
}

function resolveRpContext(req: Request): { rpId: string } {
  const rawHost = (req.get('x-forwarded-host') || req.get('host') || 'localhost:3000')
    .split(',')[0]
    .trim();
  const rpId = rawHost.split(':')[0].toLowerCase();
  return { rpId };
}

function isAllowedWebAuthnOrigin(origin: string, rpId: string): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.hostname.toLowerCase() !== rpId) return false;
    if (parsed.protocol === 'https:') return true;
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

function verifyWebAuthnAssertionSignature(
  publicKeySpkiBase64Url: string,
  authDataB64u: string,
  clientDataB64u: string,
  signatureB64u: string,
): boolean {
  try {
    const authData = Buffer.from(authDataB64u, 'base64url');
    const clientData = Buffer.from(clientDataB64u, 'base64url');
    const signature = Buffer.from(signatureB64u, 'base64url');
    const clientDataHash = crypto.createHash('sha256').update(clientData).digest();
    const signedData = Buffer.concat([authData, clientDataHash]);
    const keyObj = crypto.createPublicKey({
      key: Buffer.from(publicKeySpkiBase64Url, 'base64url'),
      format: 'der',
      type: 'spki',
    });
    return crypto.verify('sha256', signedData, keyObj, signature);
  } catch {
    return false;
  }
}

function toPublicCard(card: StoredCard) {
  return {
    id: card.id,
    userId: card.userId,
    label: card.label,
    last4: card.last4,
    maskedNumber: card.maskedNumber,
    expiry: card.expiry,
    balance: roundMoney(card.balance),
    monthlyLimit: roundMoney(card.monthlyLimit),
    frozen: card.frozen,
    createdAt: card.createdAt,
  };
}

function toPublicGatewayKey(k: StoredMerchantKey) {
  return {
    id: k.id,
    label: k.label,
    publicKey: k.publicKey,
    secretKeyPrefix: k.secretKeyPrefix,
    allowedOrigins: k.allowedOrigins,
    webhookUrl: k.webhookUrl,
    active: k.active,
    lastUsedAt: k.lastUsedAt,
    createdAt: k.createdAt,
  };
}

function toPublicWebhookEndpoint(w: StoredWebhookEndpoint) {
  return {
    id: w.id,
    label: w.label,
    url: w.url,
    mode: w.mode,
    secretPrefix: w.secretPrefix,
    events: w.events,
    active: w.active,
    lastStatus: w.lastStatus,
    lastDeliveryAt: w.lastDeliveryAt,
    createdAt: w.createdAt,
  };
}

function toPublicWebhookDelivery(d: StoredWebhookDelivery) {
  return {
    id: d.id,
    endpointId: d.endpointId,
    endpointUrl: d.endpointUrl,
    eventId: d.eventId,
    eventType: d.eventType,
    sessionId: d.sessionId,
    status: d.status,
    httpStatus: d.httpStatus,
    responseSnippet: d.responseSnippet,
    errorMessage: d.errorMessage,
    attemptCount: d.attemptCount,
    maxAttempts: d.maxAttempts,
    latencyMs: d.latencyMs,
    payloadJson: d.payloadJson,
    nextRetryAt: d.nextRetryAt,
    createdAt: d.createdAt,
    deliveredAt: d.deliveredAt,
  };
}

function toPublicGatewayCheckoutView(s: StoredCheckoutSession) {
  return {
    id: s.id,
    merchantId: s.merchantId,
    merchantName: s.merchantName,
    merchantHandle: s.merchantHandle,
    publicKey: s.publicKey,
    amount: s.amount,
    refundedAmount: s.refundedAmount || 0,
    reservedAmount: s.reservedAmount || 0,
    title: s.title,
    reference: s.reference,
    returnUrl: s.returnUrl,
    cancelUrl: s.cancelUrl,
    parentOrigin: s.parentOrigin,
    allowedOrigins: s.allowedOrigins,
    status: s.status,
    createdAt: s.createdAt,
    expiresAt: s.expiresAt,
    paidAt: s.paidAt,
    refundedAt: s.refundedAt,
  };
}

function toPublicSession(s: StoredCheckoutSession) {
  return {
    ...toPublicGatewayCheckoutView(s),
    customerEmail: s.customerEmail,
    metadata: s.metadata,
    payerHandle: s.payerHandle,
    transactionId: s.transactionId,
    proofSignature: s.proofSignature,
  };
}

export async function createServerApp(options: AppServerOptions = {}) {
  const IS_PROD = options.isProd ?? process.env.NODE_ENV === 'production';
  const SANDBOX_DEPOSITS_ALLOWED = !IS_PROD || process.env.ALLOW_SANDBOX_DEPOSITS === 'true';

  const db = new AnbarrDatabase(options.dbPath);
  if (!options.dbPath) {
    db.migrateLegacyJsonIfEmpty(path.resolve(process.cwd(), '.data', 'anbarr-store.json'));
  }

  const app = express();
  app.use(express.json({ limit: '100kb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Scoped CORS for third-party gateway session creation & status lookup only (never on /authorize or /pay)
  app.use('/api/gateway/sessions', (req, res, next) => {
    const reqOrigin = req.get('origin');
    const subPath = req.path;
    const isCorsCapable =
      subPath === '/' || subPath === '' || /^\/[^/]+$/.test(subPath);

    if (reqOrigin && isCorsCapable) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const authLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    message: 'Too many authentication attempts from this IP. Wait a few minutes and try again.',
  });
  const otpLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 8,
    message: 'Too many verification code requests. Please wait before trying again.',
  });
  const apiV1Limiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 120,
    message: 'API rate limit exceeded. Slow down requests and retry with Idempotency-Key.',
  });

  function recordSecurityEvent(
    userId: string,
    eventType: StoredSecurityEvent['eventType'],
    method: StoredSecurityEvent['method'],
    outcome: StoredSecurityEvent['outcome'],
    detail: string,
  ): void {
    db.insertSecurityEvent({
      id: newId('SEC'),
      userId,
      eventType,
      method,
      outcome,
      detail,
      createdAt: new Date().toISOString(),
    });
  }

  function createSession(userId: string): string {
    const rawToken = crypto.randomBytes(32).toString('hex');
    db.saveSession(hashSha256(rawToken), userId, Date.now() + SESSION_TTL_MS);
    return rawToken;
  }

  function getSessionUser(req: Request): StoredUser | null {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token || token.startsWith('sk_anbarr_')) return null;
    const userId = db.getSessionUserId(token);
    if (!userId) return null;
    return db.getUserById(userId);
  }

  function requireAuth(req: Request, res: Response, next: NextFunction): void {
    const user = getSessionUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }
    res.locals.user = user;
    next();
  }

  function requireSecretApiKey(req: Request, res: Response, next: NextFunction): void {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
    if (!token || !token.startsWith('sk_anbarr_')) {
      res.status(401).json({ error: 'Valid secret API key (Authorization: Bearer sk_anbarr_...) required.' });
      return;
    }
    const activeKeys = db.getAllActiveKeys();
    const key = activeKeys.find((k) => verifySha256TimingSafe(token, k.secretKeyHash));
    if (!key) {
      res.status(401).json({ error: 'Invalid or revoked secret API key.' });
      return;
    }
    const merchant = db.getUserById(key.ownerId);
    if (!merchant) {
      res.status(401).json({ error: 'Merchant account unavailable.' });
      return;
    }
    key.lastUsedAt = new Date().toISOString();
    db.updateMerchantKey(key);
    res.locals.merchantKey = key;
    res.locals.merchantUser = merchant;
    next();
  }

  function toPublicProfile(user: StoredUser) {
    const escrowHeldBalance = db.getUserEscrowHeldBalance(user.id);
    const tier = user.kycTier || 'standard';
    const baseLimits = KYC_LIMITS[tier];
    const dailyOutflowUsed = db.getUserDailyOutflow(user.id);
    return {
      id: user.id,
      name: user.name,
      handle: '@' + user.handle,
      email: user.email,
      phone: user.phone,
      role: user.role,
      kycTier: tier,
      idReference: user.idReference,
      hasPin: Boolean(user.pinHash && user.pinSalt),
      biometricsEnabled:
        (user.biometricCredentials?.length ?? 0) > 0 || Boolean(user.biometricPreviewEnabled),
      biometricDevices: (user.biometricCredentials ?? []).map((c) => ({
        id: c.id,
        deviceLabel: c.deviceLabel,
        createdAt: c.createdAt,
      })),
      balance: roundMoney(user.balance),
      reservedBalance: roundMoney(user.reservedBalance),
      escrowHeldBalance,
      limits: {
        tier,
        perTransactionMax: baseLimits.perTransactionMax,
        dailyOutflowMax: baseLimits.dailyOutflowMax,
        dailyOutflowUsed,
        maxWalletBalance: baseLimits.maxWalletBalance,
        maxVirtualCards: baseLimits.maxVirtualCards,
      },
      sandboxDepositsAllowed: SANDBOX_DEPOSITS_ALLOWED,
      createdAt: user.createdAt,
    };
  }

  function buildSnapshot(user: StoredUser) {
    const freshUser = db.getUserById(user.id) ?? user;
    const txPage = db.getUserTransactions(freshUser.id, { limit: 15, offset: 0 });
    return {
      user: toPublicProfile(freshUser),
      transactions: txPage.transactions,
      totalTransactions: txPage.total,
      orders: db.getUserOrders(freshUser.id),
      paymentRequests: db.getUserPaymentRequests(freshUser.id),
      cards: db.getUserCards(freshUser.id).map(toPublicCard),
      recipients: db.getUserRecipients(freshUser.id),
      meters: db.getUserMeters(freshUser.id),
    };
  }

  function checkOutflowLimits(
    user: StoredUser,
    totalOutflowAmount: number,
  ): { ok: true } | { ok: false; error: string } {
    const tier = user.kycTier || 'standard';
    const limits = KYC_LIMITS[tier];
    if (toMinor(totalOutflowAmount) > toMinor(limits.perTransactionMax)) {
      return {
        ok: false,
        error: `${tier === 'standard' ? 'Standard tier' : 'Account'} limit is SLE ${limits.perTransactionMax.toLocaleString()} per transaction. Verify NIN/ID to raise limits.`,
      };
    }
    const usedToday = db.getUserDailyOutflow(user.id);
    if (toMinor(usedToday + totalOutflowAmount) > toMinor(limits.dailyOutflowMax)) {
      const remaining = Math.max(0, fromMinor(toMinor(limits.dailyOutflowMax) - toMinor(usedToday)));
      return {
        ok: false,
        error: `Daily limit of SLE ${limits.dailyOutflowMax.toLocaleString()} exceeded (SLE ${remaining.toFixed(2)} left today). Verify NIN/ID for higher limits.`,
      };
    }
    return { ok: true };
  }

  function checkBalanceCap(
    user: StoredUser,
    incomingAmount: number,
  ): { ok: true } | { ok: false; error: string } {
    const tier = user.kycTier || 'standard';
    const limits = KYC_LIMITS[tier];
    if (toMinor(user.balance + incomingAmount) > toMinor(limits.maxWalletBalance)) {
      return {
        ok: false,
        error: `Wallet balance cap for ${tier} accounts is SLE ${limits.maxWalletBalance.toLocaleString()}. Verify NIN/ID to raise limits.`,
      };
    }
    return { ok: true };
  }

  function verifyUserPinWithLockout(
    user: StoredUser,
    pin: string,
  ): { ok: true } | { ok: false; status: number; error: string } {
    if (!user.pinHash || !user.pinSalt) {
      return { ok: false, status: 400, error: 'PIN is not set on this account.' };
    }

    const now = Date.now();
    if (user.totalFailedPinAttempts >= MAX_TOTAL_PIN_ATTEMPTS) {
      return {
        ok: false,
        status: 423,
        error: 'Too many failed PIN attempts. Sign in with your email and password to unlock.',
      };
    }
    if (user.pinLockedUntil && now < user.pinLockedUntil) {
      const secs = Math.max(1, Math.ceil((user.pinLockedUntil - now) / 1000));
      return {
        ok: false,
        status: 423,
        error: `Too many failed attempts. Try again in ${secs}s.`,
      };
    }

    if (user.pinLockedUntil && now >= user.pinLockedUntil) {
      user.pinLockedUntil = undefined;
      user.failedPinAttempts = 0;
    }

    if (verifyPassword(pin, user.pinSalt, user.pinHash)) {
      user.failedPinAttempts = 0;
      user.totalFailedPinAttempts = 0;
      user.pinLockedUntil = undefined;
      user.pinLockoutTier = 0;
      db.updateUser(user);
      return { ok: true };
    }

    user.failedPinAttempts += 1;
    user.totalFailedPinAttempts += 1;

    if (user.totalFailedPinAttempts >= MAX_TOTAL_PIN_ATTEMPTS) {
      user.pinLockedUntil = undefined;
      recordSecurityEvent(user.id, 'pin_locked', 'pin', 'blocked', 'Account locked after 10 wrong PIN attempts');
      db.updateUser(user);
      return {
        ok: false,
        status: 423,
        error: 'Too many failed PIN attempts. Sign in with your email and password.',
      };
    }

    if (user.failedPinAttempts >= MAX_PIN_ATTEMPTS_PER_ROUND) {
      const tier = Math.min(user.pinLockoutTier, PIN_LOCKOUT_STEPS_MS.length - 1);
      const lockMs = PIN_LOCKOUT_STEPS_MS[tier];
      user.pinLockedUntil = now + lockMs;
      user.pinLockoutTier = tier + 1;
      user.failedPinAttempts = 0;
      recordSecurityEvent(
        user.id,
        'pin_locked',
        'pin',
        'blocked',
        `PIN temporarily locked for ${Math.round(lockMs / 1000)}s after repeated failures`,
      );
      db.updateUser(user);
      const secs = Math.ceil(lockMs / 1000);
      return { ok: false, status: 423, error: `Too many failed attempts. Try again in ${secs}s.` };
    }

    const attemptsLeft = MAX_PIN_ATTEMPTS_PER_ROUND - user.failedPinAttempts;
    recordSecurityEvent(user.id, 'login_failed', 'pin', 'failure', `Incorrect PIN entered (${attemptsLeft} attempts left)`);
    db.updateUser(user);
    return {
      ok: false,
      status: 401,
      error: `Incorrect PIN. ${attemptsLeft} ${attemptsLeft === 1 ? 'attempt' : 'attempts'} left.`,
    };
  }

  function verifyBiometricAssertionForUser(
    user: StoredUser,
    payload: {
      challengeId: string;
      credentialId: string;
      clientDataJSON: string;
      authenticatorData: string;
      signature: string;
    },
  ): { ok: true } | { ok: false; error: string } {
    const record = db.consumeWebAuthnChallenge(payload.challengeId);
    if (!record || record.type !== 'login' || record.userId !== user.id) {
      return { ok: false, error: 'Biometric challenge expired or mismatched. Try again.' };
    }
    const cred = user.biometricCredentials.find((c) => c.id === payload.credentialId);
    if (!cred) {
      return { ok: false, error: 'Biometric credential not linked to your wallet.' };
    }
    try {
      const clientData = JSON.parse(
        Buffer.from(payload.clientDataJSON, 'base64url').toString('utf8'),
      ) as { type?: string; challenge?: string; origin?: string };
      if (
        clientData.type !== 'webauthn.get' ||
        clientData.challenge !== record.challenge ||
        !clientData.origin ||
        !isAllowedWebAuthnOrigin(clientData.origin, record.rpId)
      ) {
        return { ok: false, error: 'Biometric origin or challenge mismatch.' };
      }

      const authData = Buffer.from(payload.authenticatorData, 'base64url');
      if (authData.length < 37) {
        return { ok: false, error: 'Invalid authenticator assertion.' };
      }
      const expectedRpHash = crypto.createHash('sha256').update(record.rpId).digest();
      if (!crypto.timingSafeEqual(authData.subarray(0, 32), expectedRpHash)) {
        return { ok: false, error: 'Biometric RP ID hash mismatch.' };
      }
      if ((authData[32] & 0x01) === 0 || (authData[32] & 0x04) === 0) {
        return { ok: false, error: 'Biometric user verification (UP+UV) is required.' };
      }
      const nextCounter = authData.readUInt32BE(33);
      if (cred.counter > 0 && nextCounter > 0 && nextCounter <= cred.counter) {
        return { ok: false, error: 'Biometric replay counter rejected.' };
      }

      const validSig = verifyWebAuthnAssertionSignature(
        cred.publicKeySpki,
        payload.authenticatorData,
        payload.clientDataJSON,
        payload.signature,
      );
      if (!validSig) {
        return { ok: false, error: 'Biometric cryptographic signature failed.' };
      }

      cred.counter = nextCounter;
      db.updateUser(user);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Unable to parse biometric assertion.' };
    }
  }

  function consumeAndVerifySca(
    userId: string,
    rawToken: string,
    expectedAction: string,
    expectedTarget: string,
    expectedAmountMinor: number,
  ): { ok: true; method: 'pin' | 'biometric' } | { ok: false; error: string } {
    if (!rawToken) {
      return { ok: false, error: 'Strong Customer Authentication (PIN or fingerprint) is required.' };
    }
    const rec = db.consumeScaAuthorization(rawToken);
    if (
      !rec ||
      rec.userId !== userId ||
      rec.action !== expectedAction ||
      rec.target !== expectedTarget ||
      rec.amountMinor !== expectedAmountMinor
    ) {
      recordSecurityEvent(
        userId,
        'login_failed',
        'system',
        'blocked',
        `Rejected ${expectedAction} (${expectedTarget}): invalid or mismatched SCA token`,
      );
      return { ok: false, error: 'Security verification expired or did not match this action. Please re-verify.' };
    }
    return { ok: true, method: rec.method };
  }

  async function executeWebhookDeliveryAttempt(delivery: StoredWebhookDelivery): Promise<void> {
    const endpoint = delivery.endpointId === 'KEY-WEBHOOK' ? null : db.getWebhookById(delivery.endpointId);
    if (delivery.endpointId !== 'KEY-WEBHOOK' && !endpoint) {
      delivery.status = 'failed';
      delivery.errorMessage = 'Webhook endpoint was deleted.';
      delivery.nextRetryAt = undefined;
      delivery.lockedUntil = undefined;
      db.updateDelivery(delivery);
      return;
    }

    const secret =
      endpoint?.secret ||
      db.getActiveKeysForUser(delivery.ownerId).find((k) => k.webhookUrl === delivery.endpointUrl)?.webhookSecret ||
      '';

    if (!secret) {
      delivery.status = 'failed';
      delivery.errorMessage = 'Webhook signing secret unavailable.';
      delivery.nextRetryAt = undefined;
      delivery.lockedUntil = undefined;
      db.updateDelivery(delivery);
      return;
    }

    const timestampSec = Math.floor(Date.now() / 1000);
    const signatureHeader = signWebhookHeader(timestampSec, delivery.payloadJson, secret);
    const startedAt = Date.now();
    delivery.attemptCount += 1;

    if (endpoint?.mode === 'sandbox_inbox' || delivery.endpointUrl === 'sandbox://inbox') {
      const sigValid = verifyWebhookSignatureHeader(delivery.payloadJson, signatureHeader, secret);
      db.insertSandboxInboxMessage({
        id: newId('INB'),
        ownerId: delivery.ownerId,
        eventId: delivery.eventId,
        eventType: delivery.eventType,
        signatureHeader,
        signatureValid: sigValid,
        payloadJson: delivery.payloadJson,
        createdAt: new Date().toISOString(),
      });
      delivery.latencyMs = Math.max(1, Date.now() - startedAt);
      delivery.httpStatus = 200;
      delivery.responseSnippet = 'Delivered to built-in Sandbox Webhook Inbox';
      delivery.status = 'delivered';
      delivery.errorMessage = undefined;
      delivery.nextRetryAt = undefined;
      delivery.lockedUntil = undefined;
      delivery.deliveredAt = new Date().toISOString();
      if (endpoint) {
        endpoint.lastStatus = 200;
        endpoint.lastDeliveryAt = delivery.deliveredAt;
        db.updateWebhookEndpoint(endpoint);
      }
      db.updateDelivery(delivery);
      return;
    }

    try {
      const response = await sendPinnedHttpsWebhook(
        delivery.endpointUrl,
        {
          'Content-Type': 'application/json',
          'User-Agent': 'AnbarrPay-Webhooks/1.0',
          'X-Anbarr-Event': delivery.eventType,
          'X-Anbarr-Delivery': delivery.id,
          'X-Anbarr-Signature': signatureHeader,
        },
        delivery.payloadJson,
        5000,
      );

      delivery.latencyMs = Date.now() - startedAt;
      delivery.httpStatus = response.status;
      delivery.responseSnippet = response.bodyText.slice(0, 200);
      delivery.lockedUntil = undefined;

      if (endpoint) {
        endpoint.lastStatus = response.status;
        endpoint.lastDeliveryAt = new Date().toISOString();
        db.updateWebhookEndpoint(endpoint);
      }

      if (response.status >= 200 && response.status < 300) {
        delivery.status = 'delivered';
        delivery.errorMessage = undefined;
        delivery.nextRetryAt = undefined;
        delivery.deliveredAt = new Date().toISOString();
        db.updateDelivery(delivery);
        return;
      }

      delivery.errorMessage = `HTTP ${response.status}`;
    } catch (err) {
      delivery.latencyMs = Date.now() - startedAt;
      delivery.lockedUntil = undefined;
      delivery.errorMessage = err instanceof Error ? err.message.slice(0, 140) : 'Network error';
    }

    if (delivery.attemptCount < delivery.maxAttempts) {
      const delayMs =
        WEBHOOK_RETRY_DELAYS_MS[Math.min(delivery.attemptCount - 1, WEBHOOK_RETRY_DELAYS_MS.length - 1)];
      delivery.status = 'retrying';
      delivery.nextRetryAt = new Date(Date.now() + delayMs).toISOString();
    } else {
      delivery.status = 'failed';
      delivery.nextRetryAt = undefined;
    }
    db.updateDelivery(delivery);
  }

  function dispatchMerchantWebhookEvent(
    ownerId: string,
    eventType: WebhookEventType,
    data: Record<string, unknown>,
    sessionId?: string,
    specificEndpointId?: string,
  ): StoredWebhookDelivery[] {
    const createdAt = new Date().toISOString();
    const eventId = newId('EVT');
    const payloadJson = JSON.stringify({
      id: eventId,
      type: eventType,
      createdAt,
      data,
    });

    const endpoints = db.getWebhooksForUser(ownerId).filter(
      (ep) => ep.active && (!specificEndpointId ? ep.events.includes(eventType) : ep.id === specificEndpointId),
    );

    const extraUrls = new Set<string>();
    if (!specificEndpointId) {
      for (const k of db.getActiveKeysForUser(ownerId)) {
        if (k.webhookUrl && !endpoints.some((ep) => ep.url === k.webhookUrl)) {
          extraUrls.add(k.webhookUrl);
        }
      }
    }

    const deliveries: StoredWebhookDelivery[] = [];
    for (const ep of endpoints) {
      const d: StoredWebhookDelivery = {
        id: newId('DLV'),
        ownerId,
        endpointId: ep.id,
        endpointUrl: ep.url,
        eventId,
        eventType,
        sessionId,
        status: 'retrying',
        attemptCount: 0,
        maxAttempts: 4,
        payloadJson,
        createdAt,
      };
      db.insertDelivery(d);
      deliveries.push(d);
    }

    for (const legacyUrl of extraUrls) {
      const d: StoredWebhookDelivery = {
        id: newId('DLV'),
        ownerId,
        endpointId: 'KEY-WEBHOOK',
        endpointUrl: legacyUrl,
        eventId,
        eventType,
        sessionId,
        status: 'retrying',
        attemptCount: 0,
        maxAttempts: 4,
        payloadJson,
        createdAt,
      };
      db.insertDelivery(d);
      deliveries.push(d);
    }

    for (const d of deliveries) {
      void executeWebhookDeliveryAttempt(d);
    }
    return deliveries;
  }

  function createCheckoutSessionRecord(params: {
    merchant: StoredUser;
    key: StoredMerchantKey;
    amount: number;
    title: string;
    reference?: string;
    customerEmail?: string;
    metadata?: Record<string, string>;
    returnUrl?: string;
    cancelUrl?: string;
    parentOrigin?: string;
    expiresInMinutes?: number;
  }): StoredCheckoutSession {
    const now = Date.now();
    const ttlMinutes = Math.min(Math.max(params.expiresInMinutes ?? 15, 5), 1440);
    const sessionRecord: StoredCheckoutSession = {
      id: newId('CHK'),
      merchantId: params.merchant.id,
      merchantName: params.merchant.name,
      merchantHandle: '@' + params.merchant.handle,
      publicKey: params.key.publicKey,
      amount: params.amount,
      refundedAmount: 0,
      reservedAmount: 0,
      title: params.title,
      reference: params.reference,
      customerEmail: params.customerEmail,
      metadata: params.metadata,
      returnUrl: params.returnUrl,
      cancelUrl: params.cancelUrl,
      parentOrigin: params.parentOrigin,
      allowedOrigins: params.key.allowedOrigins,
      status: 'open',
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMinutes * 60 * 1000).toISOString(),
    };
    db.insertCheckoutSession(sessionRecord);
    dispatchMerchantWebhookEvent(
      params.merchant.id,
      'checkout.session.created',
      {
        sessionId: sessionRecord.id,
        amount: sessionRecord.amount,
        currency: 'SLE',
        title: sessionRecord.title,
        reference: sessionRecord.reference || null,
        customerEmail: sessionRecord.customerEmail || null,
        metadata: sessionRecord.metadata || null,
        status: sessionRecord.status,
        expiresAt: sessionRecord.expiresAt,
      },
      sessionRecord.id,
    );
    return sessionRecord;
  }

  function executeGatewayRefund(
    sessionId: string,
    merchantId: string,
    requestedAmount?: number | null,
    reason?: string,
  ):
    | { ok: true; refundAmount: number; merchantTx: StoredTransaction; session: StoredCheckoutSession; merchant: StoredUser }
    | { ok: false; status: number; error: string } {
    const res = db.runInTransaction(() => {
      const sessionRecord = db.getCheckoutSessionById(sessionId);
      if (!sessionRecord || sessionRecord.merchantId !== merchantId) {
        return { ok: false as const, status: 404, error: 'Checkout session not found.' };
      }
      if (sessionRecord.status !== 'paid') {
        return { ok: false as const, status: 400, error: `Cannot refund a session with status "${sessionRecord.status}".` };
      }
      const alreadyRefundedMinor = toMinor(sessionRecord.refundedAmount || 0);
      const totalMinor = toMinor(sessionRecord.amount);
      const remainingMinor = totalMinor - alreadyRefundedMinor;
      if (remainingMinor <= 0) {
        return { ok: false as const, status: 400, error: 'Checkout session is already fully refunded.' };
      }
      const refundMinor =
        requestedAmount !== undefined && requestedAmount !== null ? toMinor(requestedAmount) : remainingMinor;
      if (refundMinor <= 0 || refundMinor > remainingMinor) {
        return {
          ok: false as const,
          status: 400,
          error: `Refund amount must be between SLE 0.01 and SLE ${fromMinor(remainingMinor).toFixed(2)}.`,
        };
      }

      const merchant = db.getUserById(merchantId);
      const payer = sessionRecord.payerId ? db.getUserById(sessionRecord.payerId) : null;
      if (!merchant || !payer) {
        return { ok: false as const, status: 404, error: 'Merchant or original payer wallet unavailable.' };
      }

      const sessionReserveMinor = toMinor(sessionRecord.reservedAmount || 0);
      const merchantReserveMinor = toMinor(merchant.reservedBalance);
      const merchantAvailableMinor = toMinor(merchant.balance);

      const fromReserveMinor = Math.min(refundMinor, sessionReserveMinor, merchantReserveMinor);
      const fromAvailableMinor = refundMinor - fromReserveMinor;
      if (merchantAvailableMinor < fromAvailableMinor) {
        return {
          ok: false as const,
          status: 400,
          error: `Insufficient merchant available balance after ${fromMinor(fromReserveMinor).toFixed(2)} refund reserve.`,
        };
      }

      const refundAmount = fromMinor(refundMinor);
      const nowIso = new Date().toISOString();
      merchant.reservedBalance = fromMinor(merchantReserveMinor - fromReserveMinor);
      merchant.balance = fromMinor(merchantAvailableMinor - fromAvailableMinor);
      payer.balance = fromMinor(toMinor(payer.balance) + refundMinor);

      const cleanReason = sanitizeText(reason, 80) || 'Merchant refund';

      const merchantTx: StoredTransaction = {
        id: newId('TXN'),
        userId: merchant.id,
        type: 'gateway_checkout',
        status: 'refunded',
        amount: refundAmount,
        fee: 0,
        direction: 'debit',
        channel: 'anbarr',
        counterpartyName: payer.name,
        counterpartyHandle: '@' + payer.handle,
        note: `Refund · ${sessionRecord.title} (${cleanReason})`,
        orderId: sessionRecord.id,
        createdAt: nowIso,
        balanceAfter: merchant.balance,
      };

      const payerTx: StoredTransaction = {
        id: newId('TXN'),
        userId: payer.id,
        type: 'gateway_checkout',
        status: 'refunded',
        amount: refundAmount,
        fee: 0,
        direction: 'credit',
        channel: 'anbarr',
        counterpartyName: merchant.name,
        counterpartyHandle: '@' + merchant.handle,
        note: `Refund received · ${sessionRecord.title}`,
        orderId: sessionRecord.id,
        createdAt: nowIso,
        balanceAfter: payer.balance,
      };

      sessionRecord.reservedAmount = fromMinor(sessionReserveMinor - fromReserveMinor);
      sessionRecord.refundedAmount = fromMinor(alreadyRefundedMinor + refundMinor);
      if (toMinor(sessionRecord.refundedAmount) >= totalMinor) {
        sessionRecord.status = 'refunded';
      }
      sessionRecord.refundedAt = nowIso;

      db.updateUser(merchant);
      db.updateUser(payer);
      db.updateCheckoutSession(sessionRecord);
      db.insertTransaction(merchantTx);
      db.insertTransaction(payerTx);
      recordSecurityEvent(
        merchant.id,
        'gateway_refund',
        'gateway',
        'success',
        `Refunded SLE ${refundAmount} on ${sessionRecord.id} to @${payer.handle}`,
      );

      return {
        ok: true as const,
        refundAmount,
        merchantTx,
        session: sessionRecord,
        merchant,
        payerHandle: '@' + payer.handle,
        cleanReason,
        nowIso,
      };
    });

    if (res.ok === false) return res;

    dispatchMerchantWebhookEvent(
      merchantId,
      'payment.refunded',
      {
        sessionId: res.session.id,
        refundTransactionId: res.merchantTx.id,
        originalTransactionId: res.session.transactionId || null,
        refundAmount: res.refundAmount,
        totalRefunded: res.session.refundedAmount,
        currency: 'SLE',
        reason: res.cleanReason,
        payerHandle: res.payerHandle,
        reference: res.session.reference || null,
        refundedAt: res.nowIso,
      },
      res.session.id,
    );

    return {
      ok: true,
      refundAmount: res.refundAmount,
      merchantTx: res.merchantTx,
      session: res.session,
      merchant: res.merchant,
    };
  }

  // ==================== HEALTH & AUTH ====================
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/auth/register', authLimiter, (req, res) => {
    const name = sanitizeText(req.body?.name, 80);
    const handle = normalizeHandle(req.body?.handle);
    const email = sanitizeText(req.body?.email, 120).toLowerCase();
    const phone = sanitizeText(req.body?.phone, 32);
    const role = req.body?.role === 'merchant' ? 'merchant' : 'buyer';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (name.length < 2) {
      res.status(400).json({ error: 'Display or business name must be at least 2 characters.' });
      return;
    }
    if (handle.length < 3 || handle.length > 24) {
      res.status(400).json({ error: 'Handle must be 3–24 lowercase letters, numbers, or underscores.' });
      return;
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'Enter a valid email address.' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }

    const existing = db.findUserByHandleOrEmailExact(handle, email);
    if (existing) {
      res.status(409).json({
        error:
          existing.handle === handle
            ? 'That @handle is already registered.'
            : 'An account with this email already exists.',
      });
      return;
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const user: StoredUser = {
      id: newId('USR'),
      name,
      handle,
      email,
      phone,
      role,
      kycTier: 'standard',
      passwordHash: hashPassword(password, salt),
      passwordSalt: salt,
      failedPinAttempts: 0,
      totalFailedPinAttempts: 0,
      pinLockoutTier: 0,
      biometricPreviewEnabled: false,
      biometricCredentials: [],
      balance: 0,
      reservedBalance: 0,
      createdAt: new Date().toISOString(),
    };

    db.insertUser(user);
    recordSecurityEvent(user.id, 'login_success', 'password', 'success', 'Account created and initial session issued');
    const token = createSession(user.id);
    res.status(201).json({ token, snapshot: buildSnapshot(user) });
  });

  app.post('/api/auth/login', authLimiter, (req, res) => {
    const identifier = sanitizeText(req.body?.identifier, 120).toLowerCase();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!identifier || !password) {
      res.status(400).json({ error: 'Email or @handle and password are required.' });
      return;
    }

    const user = db.getUserByEmailOrHandle(identifier);
    if (!user || !verifyPassword(password, user.passwordSalt, user.passwordHash)) {
      if (user) {
        recordSecurityEvent(user.id, 'login_failed', 'password', 'failure', 'Invalid password sign-in attempt');
      }
      res.status(401).json({ error: 'Invalid credentials.' });
      return;
    }

    user.failedPinAttempts = 0;
    user.totalFailedPinAttempts = 0;
    user.pinLockedUntil = undefined;
    user.pinLockoutTier = 0;
    db.updateUser(user);
    recordSecurityEvent(user.id, 'login_success', 'password', 'success', 'Signed in with password');
    const token = createSession(user.id);
    res.json({ token, snapshot: buildSnapshot(user) });
  });

  app.get('/api/auth/unlock-profile', authLimiter, (req, res) => {
    const identifier = sanitizeText(req.query.identifier, 120).toLowerCase();
    if (!identifier) {
      res.json({ found: false });
      return;
    }
    const user = db.getUserByEmailOrHandle(identifier);
    if (!user || !user.pinHash || !user.pinSalt) {
      res.json({ found: false });
      return;
    }
    res.json({
      found: true,
      profile: {
        id: user.id,
        name: user.name,
        handle: '@' + user.handle,
        biometricsEnabled:
          (user.biometricCredentials?.length ?? 0) > 0 || Boolean(user.biometricPreviewEnabled),
      },
    });
  });

  app.post('/api/auth/login-pin', authLimiter, (req, res) => {
    const identifier = sanitizeText(req.body?.identifier, 120).toLowerCase();
    const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    if (!identifier || !isValidPin(pin)) {
      res.status(400).json({ error: 'Account @handle or email and PIN are required.' });
      return;
    }

    const user = db.getUserByEmailOrHandle(identifier);
    if (!user) {
      res.status(401).json({ error: 'Account not found.' });
      return;
    }

    const check = verifyUserPinWithLockout(user, pin);
    if (check.ok === false) {
      res.status(check.status).json({ error: check.error });
      return;
    }

    recordSecurityEvent(user.id, 'login_success', 'pin', 'success', 'Signed in via PIN');
    const token = createSession(user.id);
    res.json({ token, snapshot: buildSnapshot(user) });
  });

  app.post('/api/auth/pin', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    const currentPin = typeof req.body?.currentPin === 'string' ? req.body.currentPin.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const resetToken = typeof req.body?.resetToken === 'string' ? req.body.resetToken.trim() : '';

    const pinError = validateIsoPinStrength(pin);
    if (pinError) {
      res.status(400).json({ error: pinError });
      return;
    }

    let usedResetFlow = false;
    if (user.pinHash && user.pinSalt) {
      let authorized = false;
      if (resetToken) {
        const consumed = db.consumePinResetToken(resetToken);
        if (consumed && consumed.userId === user.id) {
          authorized = true;
          usedResetFlow = true;
        }
      }
      if (!authorized && password && verifyPassword(password, user.passwordSalt, user.passwordHash)) {
        authorized = true;
      } else if (!authorized && isValidPin(currentPin)) {
        const check = verifyUserPinWithLockout(user, currentPin);
        if (check.ok === false) {
          res.status(check.status).json({ error: check.error });
          return;
        }
        authorized = true;
      }
      if (!authorized) {
        res.status(401).json({ error: 'Verify your current PIN, password, or reset verification first.' });
        return;
      }
    }

    const salt = crypto.randomBytes(16).toString('hex');
    user.pinSalt = salt;
    user.pinHash = hashPassword(pin, salt);
    user.failedPinAttempts = 0;
    user.totalFailedPinAttempts = 0;
    user.pinLockedUntil = undefined;
    user.pinLockoutTier = 0;
    db.updateUser(user);
    recordSecurityEvent(user.id, 'pin_changed', 'pin', 'success', `${pin.length}-digit PIN configured`);

    let refreshedToken: string | undefined;
    if (usedResetFlow) {
      db.revokeAllUserSessions(user.id);
      refreshedToken = createSession(user.id);
    }

    res.json({ snapshot: buildSnapshot(user), ...(refreshedToken ? { token: refreshedToken } : {}) });
  });

  app.post('/api/auth/verify-pin', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    if (!isValidPin(pin)) {
      res.status(400).json({ error: 'Enter a valid numeric PIN.' });
      return;
    }
    const check = verifyUserPinWithLockout(user, pin);
    if (check.ok === false) {
      res.status(check.status).json({ error: check.error });
      return;
    }
    recordSecurityEvent(user.id, 'login_success', 'pin', 'success', 'Wallet unlocked with PIN');
    res.json({ ok: true, snapshot: buildSnapshot(user) });
  });

  app.post('/api/auth/pin-reset/request-otp', otpLimiter, async (req, res) => {
    const sessionUser = getSessionUser(req);
    const identifier = sanitizeText(req.body?.identifier, 120).toLowerCase();
    const user = sessionUser ?? (identifier ? db.getUserByEmailOrHandle(identifier) : null);

    if (!user) {
      res.status(401).json({ error: 'Account could not be identified. Sign in with email and password.' });
      return;
    }

    const channel = req.body?.channel === 'phone' ? 'phone' : 'email';
    const rawTarget = channel === 'phone' ? user.phone : user.email;
    if (!rawTarget) {
      res.status(400).json({ error: `No ${channel} registered on this account.` });
      return;
    }

    const code = String(crypto.randomInt(100_000, 999_999));
    const otpSalt = crypto.randomBytes(16).toString('hex');
    const otpHash = hashPassword(code, otpSalt);
    db.savePinResetOtp(user.id, otpHash, otpSalt, Date.now() + 10 * 60 * 1000);

    const dispatch = await dispatchPinResetOtp({
      channel,
      destination: rawTarget,
      code,
      userName: user.name,
      isProd: IS_PROD,
    });
    if (dispatch.ok === false) {
      res.status(503).json({ error: dispatch.error });
      return;
    }

    const destinationMasked =
      channel === 'email'
        ? rawTarget.replace(/(^.).+(@.+)$/, '$1***$2')
        : rawTarget.replace(/.(?=.{4})/g, '*');

    recordSecurityEvent(user.id, 'pin_changed', 'system', 'success', `PIN reset OTP dispatched via ${channel}`);
    res.json({
      ok: true,
      destinationMasked,
      ...(dispatch.sandboxCode && !IS_PROD ? { sandboxCode: dispatch.sandboxCode } : {}),
    });
  });

  app.post('/api/auth/pin-reset/verify', otpLimiter, (req, res) => {
    const sessionUser = getSessionUser(req);
    const identifier = sanitizeText(req.body?.identifier, 120).toLowerCase();
    const user = sessionUser ?? (identifier ? db.getUserByEmailOrHandle(identifier) : null);

    if (!user) {
      res.status(401).json({ error: 'Account could not be identified. Sign in with email and password.' });
      return;
    }

    const otp = sanitizeText(req.body?.otp, 12);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const record = db.getPinResetOtp(user.id);
    if (!record || Date.now() > Number(record.expires_at)) {
      db.deletePinResetOtp(user.id);
      res.status(400).json({ error: 'Verification code expired. Request a new code.' });
      return;
    }
    if (Number(record.attempts) >= 5) {
      db.deletePinResetOtp(user.id);
      res.status(429).json({ error: 'Too many invalid codes. Request a new code.' });
      return;
    }
    if (!otp || !verifyPassword(otp, record.otp_salt, record.otp_hash)) {
      db.incrementPinResetOtpAttempts(user.id);
      res.status(401).json({ error: 'Invalid verification code.' });
      return;
    }
    if (!password || !verifyPassword(password, user.passwordSalt, user.passwordHash)) {
      res.status(401).json({ error: 'Incorrect account password.' });
      return;
    }

    db.deletePinResetOtp(user.id);
    const resetToken = crypto.randomBytes(24).toString('hex');
    db.savePinResetToken(resetToken, user.id, Date.now() + 5 * 60 * 1000);

    // Revoke stale sessions on password+OTP reset
    db.revokeAllUserSessions(user.id);
    const token = createSession(user.id);
    res.json({ ok: true, resetToken, token });
  });

  // Dynamic-linked SCA challenge endpoint for high-risk in-app actions (transfers, withdrawals, PAN reveal, API keys)
  app.post('/api/auth/sca-authorize', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const action = sanitizeText(req.body?.action, 32);
    if (!['transfer', 'withdraw', 'card_reveal', 'key_manage'].includes(action)) {
      res.status(400).json({ error: 'Unsupported security action.' });
      return;
    }
    const target = sanitizeText(req.body?.target, 160).toLowerCase();
    const amountMinor = req.body?.amount !== undefined && req.body?.amount !== null ? toMinor(Number(req.body.amount)) : 0;
    if (!Number.isFinite(amountMinor) || amountMinor < 0) {
      res.status(400).json({ error: 'Invalid amount for SCA binding.' });
      return;
    }

    const method = req.body?.method === 'biometric' ? 'biometric' : 'pin';
    if (method === 'pin') {
      const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
      if (!isValidPin(pin)) {
        res.status(400).json({ error: 'Enter a valid numeric PIN.' });
        return;
      }
      const check = verifyUserPinWithLockout(user, pin);
      if (check.ok === false) {
        res.status(check.status).json({ error: check.error });
        return;
      }
    } else {
      const bioCheck = verifyBiometricAssertionForUser(user, {
        challengeId: sanitizeText(req.body?.challengeId, 64),
        credentialId: sanitizeText(req.body?.credentialId, 512),
        clientDataJSON: typeof req.body?.clientDataJSON === 'string' ? req.body.clientDataJSON : '',
        authenticatorData: typeof req.body?.authenticatorData === 'string' ? req.body.authenticatorData : '',
        signature: typeof req.body?.signature === 'string' ? req.body.signature : '',
      });
      if (bioCheck.ok === false) {
        recordSecurityEvent(user.id, 'login_failed', 'biometric', 'failure', `Action SCA rejected: ${bioCheck.error}`);
        res.status(401).json({ error: bioCheck.error });
        return;
      }
    }

    const scaToken = `sca_${crypto.randomBytes(24).toString('hex')}`;
    db.saveScaAuthorization(hashSha256(scaToken), {
      userId: user.id,
      action,
      target,
      amountMinor,
      method,
      expiresAt: Date.now() + SCA_TTL_MS,
    });
    recordSecurityEvent(user.id, 'sca_authorized', method, 'success', `Dynamic SCA approved for ${action}`);
    res.json({ scaToken, expiresInSeconds: 120 });
  });

  app.post('/api/auth/biometric/preview', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const enabled = Boolean(req.body?.enabled);

    if (enabled && IS_PROD) {
      res.status(403).json({
        error: 'Preview biometric simulator is disabled in production. Enroll a WebAuthn passkey on a top-level HTTPS origin.',
      });
      return;
    }

    if (enabled) {
      const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
      if (!isValidPin(pin)) {
        res.status(400).json({ error: 'Enter your current PIN before enabling fingerprint unlock.' });
        return;
      }
      const check = verifyUserPinWithLockout(user, pin);
      if (check.ok === false) {
        res.status(check.status).json({ error: check.error });
        return;
      }
      user.biometricPreviewEnabled = true;
      recordSecurityEvent(user.id, 'biometric_enrolled', 'biometric', 'success', 'Enabled preview biometric unlock after PIN verification');
    } else {
      user.biometricPreviewEnabled = false;
      user.biometricCredentials = [];
      recordSecurityEvent(user.id, 'biometric_removed', 'biometric', 'success', 'Disabled fingerprint unlock');
    }
    db.updateUser(user);
    res.json({ snapshot: buildSnapshot(user) });
  });

  app.post('/api/auth/biometric/register/options', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const { rpId } = resolveRpContext(req);
    const challenge = crypto.randomBytes(32).toString('base64url');
    const challengeId = newId('CHL');

    db.saveWebAuthnChallenge({
      challengeId,
      challenge,
      userId: user.id,
      rpId,
      type: 'register',
      expiresAt: Date.now() + 5 * 60 * 1000,
    });

    res.json({
      challengeId,
      options: {
        challenge,
        rp: { name: 'Anbarr Pay', id: rpId },
        user: {
          id: Buffer.from(user.id, 'utf8').toString('base64url'),
          name: `@${user.handle}`,
          displayName: user.name,
        },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        timeout: 60000,
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
          residentKey: 'preferred',
        },
        excludeCredentials: user.biometricCredentials.map((c) => ({ id: c.id, type: 'public-key' })),
      },
    });
  });

  app.post('/api/auth/biometric/register/verify', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const challengeId = sanitizeText(req.body?.challengeId, 64);
    const credentialId = sanitizeText(req.body?.credentialId, 512);
    const clientDataJSON = typeof req.body?.clientDataJSON === 'string' ? req.body.clientDataJSON : '';
    const authenticatorData = typeof req.body?.authenticatorData === 'string' ? req.body.authenticatorData : '';
    const publicKeySpki = typeof req.body?.publicKeySpki === 'string' ? req.body.publicKeySpki : '';
    const algorithm = typeof req.body?.algorithm === 'number' ? req.body.algorithm : -7;
    const deviceLabel = sanitizeText(req.body?.deviceLabel, 60) || 'Device Biometrics';

    const record = db.consumeWebAuthnChallenge(challengeId);
    if (!record || record.type !== 'register' || record.userId !== user.id) {
      res.status(400).json({ error: 'Biometric enrollment challenge expired. Try again.' });
      return;
    }

    try {
      const clientData = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8')) as {
        type?: string;
        challenge?: string;
        origin?: string;
      };
      if (
        clientData.type !== 'webauthn.create' ||
        clientData.challenge !== record.challenge ||
        !clientData.origin ||
        !isAllowedWebAuthnOrigin(clientData.origin, record.rpId)
      ) {
        res.status(400).json({ error: 'Invalid WebAuthn origin or challenge.' });
        return;
      }

      const authData = Buffer.from(authenticatorData, 'base64url');
      if (authData.length < 37) {
        res.status(400).json({ error: 'Malformed authenticator payload.' });
        return;
      }
      const expectedRpHash = crypto.createHash('sha256').update(record.rpId).digest();
      if (!crypto.timingSafeEqual(authData.subarray(0, 32), expectedRpHash)) {
        res.status(400).json({ error: 'RP ID verification failed.' });
        return;
      }
      if ((authData[32] & 0x01) === 0 || (authData[32] & 0x04) === 0) {
        res.status(400).json({ error: 'Device user verification (UP+UV) is required for ISO compliance.' });
        return;
      }
      crypto.createPublicKey({
        key: Buffer.from(publicKeySpki, 'base64url'),
        format: 'der',
        type: 'spki',
      });

      const counter = authData.readUInt32BE(33);
      if (!user.biometricCredentials.some((c) => c.id === credentialId)) {
        user.biometricCredentials.push({
          id: credentialId,
          publicKeySpki,
          algorithm,
          counter,
          deviceLabel,
          createdAt: new Date().toISOString(),
        });
      }
      user.biometricPreviewEnabled = true;
      db.updateUser(user);
      recordSecurityEvent(user.id, 'biometric_enrolled', 'biometric', 'success', `Enrolled ${deviceLabel} passkey`);
      res.json({ snapshot: buildSnapshot(user) });
    } catch {
      res.status(400).json({ error: 'Failed to verify device biometric credential.' });
    }
  });

  app.post('/api/auth/biometric/login/options', authLimiter, (req, res) => {
    const identifier = sanitizeText(req.body?.identifier, 120).toLowerCase();
    const user = identifier ? db.getUserByEmailOrHandle(identifier) : null;

    if (!user || user.biometricCredentials.length === 0) {
      res.status(404).json({ error: 'No biometric passkey enrolled for this account on this device.' });
      return;
    }

    const { rpId } = resolveRpContext(req);
    const challenge = crypto.randomBytes(32).toString('base64url');
    const challengeId = newId('CHL');

    db.saveWebAuthnChallenge({
      challengeId,
      challenge,
      userId: user.id,
      rpId,
      type: 'login',
      expiresAt: Date.now() + 5 * 60 * 1000,
    });

    res.json({
      challengeId,
      options: {
        challenge,
        rpId,
        timeout: 60000,
        userVerification: 'required',
        allowCredentials: user.biometricCredentials.map((c) => ({ id: c.id, type: 'public-key' })),
      },
    });
  });

  app.post('/api/auth/biometric/login/verify', authLimiter, (req, res) => {
    const challengeId = sanitizeText(req.body?.challengeId, 64);
    const credentialId = sanitizeText(req.body?.credentialId, 512);
    const clientDataJSON = typeof req.body?.clientDataJSON === 'string' ? req.body.clientDataJSON : '';
    const authenticatorData = typeof req.body?.authenticatorData === 'string' ? req.body.authenticatorData : '';
    const signature = typeof req.body?.signature === 'string' ? req.body.signature : '';

    const record = db.consumeWebAuthnChallenge(challengeId);
    if (!record || record.type !== 'login' || !record.userId) {
      res.status(400).json({ error: 'Biometric sign-in challenge expired. Try again.' });
      return;
    }

    const user = db.getUserById(record.userId);
    const cred = user?.biometricCredentials.find((c) => c.id === credentialId);
    if (!user || !cred) {
      res.status(401).json({ error: 'Biometric credential not recognized.' });
      return;
    }

    try {
      const clientData = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8')) as {
        type?: string;
        challenge?: string;
        origin?: string;
      };
      if (
        clientData.type !== 'webauthn.get' ||
        clientData.challenge !== record.challenge ||
        !clientData.origin ||
        !isAllowedWebAuthnOrigin(clientData.origin, record.rpId)
      ) {
        res.status(401).json({ error: 'Invalid biometric origin or challenge.' });
        return;
      }

      const authData = Buffer.from(authenticatorData, 'base64url');
      if (authData.length < 37) {
        res.status(401).json({ error: 'Malformed authenticator assertion.' });
        return;
      }
      const expectedRpHash = crypto.createHash('sha256').update(record.rpId).digest();
      if (!crypto.timingSafeEqual(authData.subarray(0, 32), expectedRpHash)) {
        res.status(401).json({ error: 'RP ID verification failed.' });
        return;
      }
      if ((authData[32] & 0x01) === 0 || (authData[32] & 0x04) === 0) {
        res.status(401).json({ error: 'User verification (UP+UV) required.' });
        return;
      }

      const nextCounter = authData.readUInt32BE(33);
      if (cred.counter > 0 && nextCounter > 0 && nextCounter <= cred.counter) {
        recordSecurityEvent(user.id, 'login_failed', 'biometric', 'blocked', 'Biometric assertion replay counter rejected');
        res.status(401).json({ error: 'Biometric replay attempt detected.' });
        return;
      }

      const validSig = verifyWebAuthnAssertionSignature(
        cred.publicKeySpki,
        authenticatorData,
        clientDataJSON,
        signature,
      );
      if (!validSig) {
        recordSecurityEvent(user.id, 'login_failed', 'biometric', 'failure', 'Biometric signature verification failed');
        res.status(401).json({ error: 'Biometric signature verification failed.' });
        return;
      }

      cred.counter = nextCounter;
      user.failedPinAttempts = 0;
      user.totalFailedPinAttempts = 0;
      user.pinLockedUntil = undefined;
      user.pinLockoutTier = 0;
      db.updateUser(user);
      recordSecurityEvent(user.id, 'biometric_verified', 'biometric', 'success', `Signed in via ${cred.deviceLabel}`);

      const token = createSession(user.id);
      res.json({ token, snapshot: buildSnapshot(user) });
    } catch {
      res.status(401).json({ error: 'Biometric authentication failed.' });
    }
  });

  app.delete('/api/auth/biometric/:credId', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const credId = sanitizeText(req.params.credId, 512);
    const before = user.biometricCredentials.length;
    user.biometricCredentials = user.biometricCredentials.filter((c) => c.id !== credId);
    if (user.biometricCredentials.length === before) {
      res.status(404).json({ error: 'Biometric device not found.' });
      return;
    }
    if (user.biometricCredentials.length === 0) {
      user.biometricPreviewEnabled = false;
    }
    db.updateUser(user);
    recordSecurityEvent(user.id, 'biometric_removed', 'biometric', 'success', 'Removed enrolled passkey');
    res.json({ snapshot: buildSnapshot(user) });
  });

  app.post('/api/auth/logout', (req, res) => {
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      db.deleteSession(authHeader.slice('Bearer '.length).trim());
    }
    res.json({ ok: true });
  });

  // ==================== PROFILE, KYC & TRANSACTIONS ====================
  app.get('/api/me', requireAuth, (_req, res) => {
    const user = res.locals.user as StoredUser;
    res.json(buildSnapshot(user));
  });

  app.get('/api/me/security-events', requireAuth, (_req, res) => {
    const user = res.locals.user as StoredUser;
    res.json({ events: db.getSecurityEventsForUser(user.id, 30) });
  });

  app.patch('/api/me/kyc', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const phone = sanitizeText(req.body?.phone, 32);
    const idReference = sanitizeText(req.body?.idReference, 48).toUpperCase();
    const digitsOnly = phone.replace(/[^\d]/g, '');
    if (digitsOnly.length < 8 || digitsOnly.length > 15) {
      res.status(400).json({ error: 'Enter a valid active phone number (8–15 digits).' });
      return;
    }
    if (!/^[A-Z0-9-]{6,32}$/.test(idReference)) {
      res.status(400).json({ error: 'Enter a valid NIN or Business Registration reference (6–32 alphanumeric characters).' });
      return;
    }
    user.phone = phone;
    user.idReference = idReference;
    user.kycTier = 'verified';
    db.updateUser(user);
    recordSecurityEvent(user.id, 'kyc_verified', 'system', 'success', `Verified KYC ID (${idReference.slice(0, 4)}••••)`);
    res.json({ snapshot: buildSnapshot(user) });
  });

  app.get('/api/transactions', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 15));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const q = sanitizeText(req.query.q, 80);
    const filter = sanitizeText(req.query.filter, 20);
    res.json(db.getUserTransactions(user.id, { limit, offset, q, filter }));
  });

  app.get('/api/directory', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const q = sanitizeText(req.query.q, 60).toLowerCase();
    const matches = db.searchDirectoryUsers(user.id, q).map((u) => ({
      id: u.id,
      name: u.name,
      handle: '@' + u.handle,
      role: u.role,
    }));
    res.json({ users: matches });
  });

  // ==================== WALLET DEPOSIT (SANDBOX + VERIFIED INBOUND WEBHOOK) ====================
  app.post('/api/wallet/deposit', requireAuth, (req, res) => {
    if (!SANDBOX_DEPOSITS_ALLOWED) {
      res.status(403).json({
        error: 'Self-service deposits are disabled in production. Fund via verified bank/mobile-money settlement.',
      });
      return;
    }
    const user = res.locals.user as StoredUser;
    const amount = parsePositiveAmount(req.body?.amount, 5_000_000);
    const channel = typeof req.body?.channel === 'string' ? req.body.channel : 'orange';
    const note = sanitizeText(req.body?.note, 80) || 'Sandbox wallet funding';

    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid deposit amount (SLE).' });
      return;
    }
    if (!VALID_CHANNELS.has(channel) || channel === 'anbarr') {
      res.status(400).json({ error: 'Select a valid funding source.' });
      return;
    }

    const tx = db.runInTransaction(() => {
      const freshUser = db.getUserById(user.id)!;
      const capCheck = checkBalanceCap(freshUser, amount);
      if (capCheck.ok === false) {
        throw new Error(capCheck.error);
      }
      freshUser.balance = fromMinor(toMinor(freshUser.balance) + toMinor(amount));
      const newTx: StoredTransaction = {
        id: newId('TXN'),
        userId: freshUser.id,
        type: 'deposit',
        status: 'completed',
        amount,
        fee: 0,
        direction: 'credit',
        channel: channel as StoredTransaction['channel'],
        counterpartyName:
          channel === 'bank'
            ? 'Bank Top-up'
            : channel === 'orange'
              ? 'Orange Money'
              : channel === 'africell'
                ? 'Afrimoney'
                : 'QMoney',
        note,
        createdAt: new Date().toISOString(),
        balanceAfter: freshUser.balance,
      };
      db.updateUser(freshUser);
      db.insertTransaction(newTx);
      recordSecurityEvent(freshUser.id, 'sandbox_deposit', 'system', 'success', `Sandbox funding SLE ${amount.toFixed(2)}`);
      return newTx;
    });

    res.status(201).json({ transaction: tx, snapshot: buildSnapshot(user) });
  });

  // Verified external funding webhook for bank/mobile-money aggregators
  app.post('/api/webhooks/inbound/funding', (req, res) => {
    const secret = process.env.PAYOUT_RAIL_SECRET?.trim();
    if (!secret) {
      res.status(503).json({ error: 'Inbound funding verification secret is not configured.' });
      return;
    }
    const sigHeader = sanitizeText(req.headers['x-anbarr-rail-signature'], 128);
    const rawBody = JSON.stringify(req.body ?? {});
    const expected = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
    const a = Buffer.from(sigHeader, 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length === 0 || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(401).json({ error: 'Invalid funding webhook signature.' });
      return;
    }

    const idemKey = sanitizeText(req.headers['idempotency-key'], 128);
    if (!idemKey) {
      res.status(400).json({ error: 'Idempotency-Key header is required.' });
      return;
    }
    const cacheKey = `inbound:funding:${idemKey}`;
    const cached = db.getIdempotency(cacheKey);
    if (cached) {
      res.status(cached.status).json(cached.body);
      return;
    }

    const identifier = sanitizeText(req.body?.handle || req.body?.email, 120).toLowerCase();
    const amount = parsePositiveAmount(req.body?.amount, 5_000_000);
    const channel = typeof req.body?.channel === 'string' ? req.body.channel : 'orange';
    const providerRef = sanitizeText(req.body?.providerRef, 80) || idemKey;

    if (!identifier || amount === null || !VALID_CHANNELS.has(channel) || channel === 'anbarr') {
      res.status(400).json({ error: 'Invalid inbound funding payload.' });
      return;
    }

    const target = db.getUserByEmailOrHandle(identifier);
    if (!target) {
      res.status(404).json({ error: 'Recipient wallet not found.' });
      return;
    }

    try {
      const tx = db.runInTransaction(() => {
        const fresh = db.getUserById(target.id)!;
        const capCheck = checkBalanceCap(fresh, amount);
        if (capCheck.ok === false) throw new Error(capCheck.error);
        fresh.balance = fromMinor(toMinor(fresh.balance) + toMinor(amount));
        const newTx: StoredTransaction = {
          id: newId('TXN'),
          userId: fresh.id,
          type: 'deposit',
          status: 'completed',
          amount,
          fee: 0,
          direction: 'credit',
          channel: channel as StoredTransaction['channel'],
          counterpartyName: `${channel.toUpperCase()} Settlement`,
          note: `Verified funding (${providerRef})`,
          createdAt: new Date().toISOString(),
          balanceAfter: fresh.balance,
        };
        db.updateUser(fresh);
        db.insertTransaction(newTx);
        return newTx;
      });
      const body = { ok: true, transactionId: tx.id };
      db.saveIdempotency(cacheKey, 201, body);
      res.status(201).json(body);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Funding rejected.' });
    }
  });

  // ==================== WITHDRAWALS & TRANSFERS (ATOMIC + SCA + KYC LIMITS) ====================
  app.post('/api/wallet/withdraw', requireAuth, async (req, res) => {
    const user = res.locals.user as StoredUser;
    const amount = parsePositiveAmount(req.body?.amount);
    const channel = typeof req.body?.channel === 'string' ? req.body.channel : 'orange';
    const destination = sanitizeText(req.body?.destination, 80);
    const scaToken = sanitizeText(req.body?.scaToken, 128);

    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid withdrawal amount.' });
      return;
    }
    if (!VALID_CHANNELS.has(channel) || channel === 'anbarr') {
      res.status(400).json({ error: 'Select a valid payout destination channel.' });
      return;
    }
    if (destination.length < 4) {
      res.status(400).json({ error: 'Enter a destination phone number or bank account.' });
      return;
    }

    const scaCheck = consumeAndVerifySca(user.id, scaToken, 'withdraw', destination.toLowerCase(), toMinor(amount));
    if (scaCheck.ok === false) {
      res.status(403).json({ error: scaCheck.error });
      return;
    }

    const fee = computeTransferFee(channel, amount);
    const totalDebit = fromMinor(toMinor(amount) + toMinor(fee));
    const txId = newId('TXN');

    try {
      await dispatchExternalPayoutRail({
        channel,
        destination,
        amount,
        fee,
        reference: txId,
      });

      const tx = db.runInTransaction(() => {
        const freshUser = db.getUserById(user.id)!;
        const limitCheck = checkOutflowLimits(freshUser, totalDebit);
        if (limitCheck.ok === false) throw new Error(limitCheck.error);
        if (toMinor(freshUser.balance) < toMinor(totalDebit)) {
          throw new Error(`Insufficient balance. Need SLE ${totalDebit.toFixed(2)} including SLE ${fee.toFixed(2)} fee.`);
        }
        freshUser.balance = fromMinor(toMinor(freshUser.balance) - toMinor(totalDebit));
        const record: StoredTransaction = {
          id: txId,
          userId: freshUser.id,
          type: 'withdrawal',
          status: 'completed',
          amount,
          fee,
          direction: 'debit',
          channel: channel as StoredTransaction['channel'],
          counterpartyName: destination,
          note: `Payout to ${destination}`,
          createdAt: new Date().toISOString(),
          balanceAfter: freshUser.balance,
        };
        db.updateUser(freshUser);
        db.insertTransaction(record);
        return record;
      });

      res.status(201).json({ transaction: tx, snapshot: buildSnapshot(user) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Withdrawal failed.' });
    }
  });

  app.post('/api/transfers', requireAuth, async (req, res) => {
    const sender = res.locals.user as StoredUser;
    const rawIdem = sanitizeText(req.headers['idempotency-key'], 128);
    const idemKey = rawIdem ? `transfer:${sender.id}:${rawIdem}` : '';
    if (idemKey) {
      const cached = db.getIdempotency(idemKey);
      if (cached) {
        res.status(cached.status).json(cached.body);
        return;
      }
    }

    const amount = parsePositiveAmount(req.body?.amount);
    const channel = typeof req.body?.channel === 'string' ? req.body.channel : 'anbarr';
    const recipientInput = sanitizeText(req.body?.recipient, 100);
    const recipientNameInput = sanitizeText(req.body?.recipientName, 80);
    const note = sanitizeText(req.body?.note, 120) || 'Wallet transfer';
    const useEscrow = Boolean(req.body?.useEscrow);
    const scaToken = sanitizeText(req.body?.scaToken, 128);

    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid amount greater than zero.' });
      return;
    }
    if (!VALID_CHANNELS.has(channel)) {
      res.status(400).json({ error: 'Invalid payment channel.' });
      return;
    }
    if (!recipientInput) {
      res.status(400).json({ error: 'Recipient @handle, phone number, or account is required.' });
      return;
    }

    const scaCheck = consumeAndVerifySca(
      sender.id,
      scaToken,
      'transfer',
      recipientInput.toLowerCase(),
      toMinor(amount),
    );
    if (scaCheck.ok === false) {
      res.status(403).json({ error: scaCheck.error });
      return;
    }

    const fee = computeTransferFee(channel, amount);
    const totalDebit = fromMinor(toMinor(amount) + toMinor(fee));
    const txId = newId('TXN');

    if (channel !== 'anbarr') {
      try {
        await dispatchExternalPayoutRail({
          channel,
          destination: recipientInput,
          amount,
          fee,
          reference: txId,
        });
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : 'External payout rail error.' });
        return;
      }
    }

    try {
      const result = db.runInTransaction(() => {
        const freshSender = db.getUserById(sender.id)!;
        const limitCheck = checkOutflowLimits(freshSender, totalDebit);
        if (limitCheck.ok === false) throw new Error(limitCheck.error);
        if (toMinor(freshSender.balance) < toMinor(totalDebit)) {
          throw new Error(`Insufficient balance. Need SLE ${totalDebit.toFixed(2)} including SLE ${fee.toFixed(2)} fee.`);
        }

        const nowIso = new Date().toISOString();
        if (channel === 'anbarr') {
          const receiver = db.getUserByEmailOrHandle(recipientInput);
          if (!receiver) {
            throw new Error(`No Anbarr Pay account found matching "${recipientInput}".`);
          }
          if (receiver.id === freshSender.id) {
            throw new Error('You cannot transfer funds to your own wallet.');
          }

          freshSender.balance = fromMinor(toMinor(freshSender.balance) - toMinor(amount));

          if (useEscrow) {
            const orderId = newId('ORD');
            const order: StoredOrder = {
              id: orderId,
              title: note,
              buyerId: freshSender.id,
              buyerName: freshSender.name,
              buyerHandle: '@' + freshSender.handle,
              sellerId: receiver.id,
              sellerName: receiver.name,
              sellerHandle: '@' + receiver.handle,
              quantity: 1,
              totalAmount: amount,
              note,
              status: 'in_escrow',
              createdAt: nowIso,
              updatedAt: nowIso,
            };
            const senderTx: StoredTransaction = {
              id: txId,
              userId: freshSender.id,
              type: 'escrow_hold',
              status: 'in_escrow',
              amount,
              fee: 0,
              direction: 'debit',
              channel: 'anbarr',
              counterpartyName: receiver.name,
              counterpartyHandle: '@' + receiver.handle,
              note: `Escrow hold · ${note}`,
              orderId,
              createdAt: nowIso,
              balanceAfter: freshSender.balance,
            };
            db.updateUser(freshSender);
            db.insertOrder(order);
            db.insertTransaction(senderTx);
            return { transaction: senderTx, order, snapshotUser: freshSender };
          }

          receiver.balance = fromMinor(toMinor(receiver.balance) + toMinor(amount));
          const senderTx: StoredTransaction = {
            id: txId,
            userId: freshSender.id,
            type: 'transfer_out',
            status: 'completed',
            amount,
            fee: 0,
            direction: 'debit',
            channel: 'anbarr',
            counterpartyName: receiver.name,
            counterpartyHandle: '@' + receiver.handle,
            note,
            createdAt: nowIso,
            balanceAfter: freshSender.balance,
          };
          const receiverTx: StoredTransaction = {
            id: newId('TXN'),
            userId: receiver.id,
            type: 'transfer_in',
            status: 'completed',
            amount,
            fee: 0,
            direction: 'credit',
            channel: 'anbarr',
            counterpartyName: freshSender.name,
            counterpartyHandle: '@' + freshSender.handle,
            note,
            createdAt: nowIso,
            balanceAfter: receiver.balance,
          };
          db.updateUser(freshSender);
          db.updateUser(receiver);
          db.insertTransaction(senderTx);
          db.insertTransaction(receiverTx);
          return { transaction: senderTx, snapshotUser: freshSender };
        }

        // Mobile money or Bank transfer
        freshSender.balance = fromMinor(toMinor(freshSender.balance) - toMinor(totalDebit));
        const senderTx: StoredTransaction = {
          id: txId,
          userId: freshSender.id,
          type: 'transfer_out',
          status: 'completed',
          amount,
          fee,
          direction: 'debit',
          channel: channel as StoredTransaction['channel'],
          counterpartyName: recipientNameInput || recipientInput,
          counterpartyHandle: recipientInput,
          note,
          createdAt: nowIso,
          balanceAfter: freshSender.balance,
        };
        db.updateUser(freshSender);
        db.insertTransaction(senderTx);
        return { transaction: senderTx, snapshotUser: freshSender };
      });

      const body = {
        transaction: result.transaction,
        ...(result.order ? { order: result.order } : {}),
        snapshot: buildSnapshot(result.snapshotUser),
      };
      if (idemKey) {
        db.saveIdempotency(idemKey, 201, body);
      }
      res.status(201).json(body);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Transfer failed.';
      res.status(msg.includes('No Anbarr Pay account') ? 404 : 400).json({ error: msg });
    }
  });

  // ==================== MARKETPLACE & ESCROW ====================
  app.get('/api/marketplace/listings', (req, res) => {
    const q = sanitizeText(req.query.q, 80);
    const category = sanitizeText(req.query.category, 30);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 12));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    res.json(db.getActiveListings({ limit, offset, q, category }));
  });

  app.post('/api/marketplace/listings', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const title = sanitizeText(req.body?.title, 80);
    const description = sanitizeText(req.body?.description, 280);
    const category = typeof req.body?.category === 'string' ? req.body.category : 'Goods';
    const price = parsePositiveAmount(req.body?.price, 5_000_000);
    const escrowEnabled = req.body?.escrowEnabled !== false;

    if (title.length < 3 || description.length < 5) {
      res.status(400).json({ error: 'Provide a clear title and description.' });
      return;
    }
    if (!VALID_CATEGORIES.has(category) || price === null) {
      res.status(400).json({ error: 'Provide a valid category and positive price.' });
      return;
    }

    const listing: StoredListing = {
      id: newId('LST'),
      sellerId: user.id,
      sellerName: user.name,
      sellerHandle: '@' + user.handle,
      title,
      description,
      category: category as StoredListing['category'],
      price,
      escrowEnabled,
      active: true,
      createdAt: new Date().toISOString(),
    };
    db.insertListing(listing);
    res.status(201).json({ listing });
  });

  app.delete('/api/marketplace/listings/:id', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const listing = db.getListingById(sanitizeText(req.params.id, 48));
    if (!listing || !listing.active) {
      res.status(404).json({ error: 'Listing not found.' });
      return;
    }
    if (listing.sellerId !== user.id) {
      res.status(403).json({ error: 'Only the listing owner can remove it.' });
      return;
    }
    db.deactivateListing(listing.id);
    res.json({ ok: true });
  });

  app.post('/api/marketplace/checkout', requireAuth, (req, res) => {
    const buyer = res.locals.user as StoredUser;
    const listingId = sanitizeText(req.body?.listingId, 48);
    const quantity = Math.min(100, Math.max(1, Math.floor(Number(req.body?.quantity) || 1)));
    const note = sanitizeText(req.body?.note, 120);

    try {
      const result = db.runInTransaction(() => {
        const listing = db.getListingById(listingId);
        if (!listing || !listing.active) throw new Error('Listing is no longer available.');
        if (listing.sellerId === buyer.id) throw new Error('You cannot buy your own listing.');
        const seller = db.getUserById(listing.sellerId);
        const freshBuyer = db.getUserById(buyer.id)!;
        if (!seller) throw new Error('Seller wallet not found.');

        const totalAmount = fromMinor(toMinor(listing.price) * quantity);
        const limitCheck = checkOutflowLimits(freshBuyer, totalAmount);
        if (limitCheck.ok === false) throw new Error(limitCheck.error);
        if (toMinor(freshBuyer.balance) < toMinor(totalAmount)) {
          throw new Error(`Insufficient balance. Need SLE ${totalAmount.toFixed(2)}.`);
        }

        const nowIso = new Date().toISOString();
        const orderId = newId('ORD');
        freshBuyer.balance = fromMinor(toMinor(freshBuyer.balance) - toMinor(totalAmount));

        const order: StoredOrder = {
          id: orderId,
          listingId: listing.id,
          title: listing.title,
          buyerId: freshBuyer.id,
          buyerName: freshBuyer.name,
          buyerHandle: '@' + freshBuyer.handle,
          sellerId: seller.id,
          sellerName: seller.name,
          sellerHandle: '@' + seller.handle,
          quantity,
          totalAmount,
          note: note || `${quantity}x ${listing.title}`,
          status: listing.escrowEnabled ? 'in_escrow' : 'completed',
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        const buyerTx: StoredTransaction = {
          id: newId('TXN'),
          userId: freshBuyer.id,
          type: listing.escrowEnabled ? 'escrow_hold' : 'transfer_out',
          status: listing.escrowEnabled ? 'in_escrow' : 'completed',
          amount: totalAmount,
          fee: 0,
          direction: 'debit',
          channel: 'anbarr',
          counterpartyName: seller.name,
          counterpartyHandle: '@' + seller.handle,
          note: `${quantity}x ${listing.title}`,
          orderId,
          createdAt: nowIso,
          balanceAfter: freshBuyer.balance,
        };

        db.updateUser(freshBuyer);
        db.insertOrder(order);
        db.insertTransaction(buyerTx);

        if (!listing.escrowEnabled) {
          seller.balance = fromMinor(toMinor(seller.balance) + toMinor(totalAmount));
          db.updateUser(seller);
          db.insertTransaction({
            id: newId('TXN'),
            userId: seller.id,
            type: 'transfer_in',
            status: 'completed',
            amount: totalAmount,
            fee: 0,
            direction: 'credit',
            channel: 'anbarr',
            counterpartyName: freshBuyer.name,
            counterpartyHandle: '@' + freshBuyer.handle,
            note: `Marketplace order · ${quantity}x ${listing.title}`,
            orderId,
            createdAt: nowIso,
            balanceAfter: seller.balance,
          });
        }

        return { order, buyerTx, freshBuyer };
      });

      res.status(201).json({
        order: result.order,
        transaction: result.buyerTx,
        snapshot: buildSnapshot(result.freshBuyer),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Checkout failed.' });
    }
  });

  app.post('/api/orders/:id/release', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const orderId = sanitizeText(req.params.id, 48);

    try {
      const order = db.runInTransaction(() => {
        const existing = db.getOrderById(orderId);
        if (!existing) throw new Error('Order not found.');
        if (existing.buyerId !== user.id) throw new Error('Only the buyer can confirm delivery and release escrow.');
        if (existing.status !== 'in_escrow') throw new Error('This order is no longer held in escrow.');
        const seller = db.getUserById(existing.sellerId);
        if (!seller) throw new Error('Seller account unavailable.');

        const nowIso = new Date().toISOString();
        seller.balance = fromMinor(toMinor(seller.balance) + toMinor(existing.totalAmount));
        db.updateUser(seller);
        db.updateOrderStatus(existing.id, 'completed', nowIso);
        db.updateEscrowHoldTxStatus(existing.id, existing.buyerId, 'completed');
        db.insertTransaction({
          id: newId('TXN'),
          userId: seller.id,
          type: 'escrow_release',
          status: 'completed',
          amount: existing.totalAmount,
          fee: 0,
          direction: 'credit',
          channel: 'anbarr',
          counterpartyName: existing.buyerName,
          counterpartyHandle: existing.buyerHandle,
          note: `Escrow released · ${existing.title}`,
          orderId: existing.id,
          createdAt: nowIso,
          balanceAfter: seller.balance,
        });
        return { ...existing, status: 'completed' as const, updatedAt: nowIso };
      });
      res.json({ order, snapshot: buildSnapshot(user) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Release failed.';
      res.status(msg.includes('Only the buyer') ? 403 : msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  app.post('/api/orders/:id/refund', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const orderId = sanitizeText(req.params.id, 48);

    try {
      const order = db.runInTransaction(() => {
        const existing = db.getOrderById(orderId);
        if (!existing) throw new Error('Order not found.');
        if (existing.sellerId !== user.id) throw new Error('Only the seller can issue an escrow refund.');
        if (existing.status !== 'in_escrow') throw new Error('Only in-escrow orders can be refunded.');
        const buyer = db.getUserById(existing.buyerId);
        if (!buyer) throw new Error('Buyer wallet not found.');

        const nowIso = new Date().toISOString();
        buyer.balance = fromMinor(toMinor(buyer.balance) + toMinor(existing.totalAmount));
        db.updateUser(buyer);
        db.updateOrderStatus(existing.id, 'refunded', nowIso);
        db.updateEscrowHoldTxStatus(existing.id, existing.buyerId, 'refunded');
        db.insertTransaction({
          id: newId('TXN'),
          userId: buyer.id,
          type: 'escrow_refund',
          status: 'refunded',
          amount: existing.totalAmount,
          fee: 0,
          direction: 'credit',
          channel: 'anbarr',
          counterpartyName: existing.sellerName,
          counterpartyHandle: existing.sellerHandle,
          note: `Escrow refunded · ${existing.title}`,
          orderId: existing.id,
          createdAt: nowIso,
          balanceAfter: buyer.balance,
        });
        return { ...existing, status: 'refunded' as const, updatedAt: nowIso };
      });
      res.json({ order, snapshot: buildSnapshot(user) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Refund failed.';
      res.status(msg.includes('Only the seller') ? 403 : msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  // ==================== PAYMENT REQUESTS & UTILITIES ====================
  app.get('/api/payment-requests/:code', (req, res) => {
    const code = sanitizeText(req.params.code, 32).toUpperCase();
    const pr = db.getPaymentRequestByCode(code);
    if (!pr) {
      res.status(404).json({ error: 'Payment request code not found.' });
      return;
    }
    res.json({ paymentRequest: pr });
  });

  app.post('/api/payment-requests', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const title = sanitizeText(req.body?.title, 90);
    const amount = parsePositiveAmount(req.body?.amount, 5_000_000);
    if (title.length < 2 || amount === null) {
      res.status(400).json({ error: 'Provide a description and valid amount.' });
      return;
    }

    const pr: StoredPaymentRequest = {
      code: `PAY-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      creatorId: user.id,
      creatorName: user.name,
      creatorHandle: '@' + user.handle,
      title,
      amount,
      status: 'open',
      createdAt: new Date().toISOString(),
    };
    db.insertPaymentRequest(pr);
    res.status(201).json({ paymentRequest: pr, snapshot: buildSnapshot(user) });
  });

  app.post('/api/payment-requests/:code/pay', requireAuth, (req, res) => {
    const payer = res.locals.user as StoredUser;
    const code = sanitizeText(req.params.code, 32).toUpperCase();

    try {
      const result = db.runInTransaction(() => {
        const pr = db.getPaymentRequestByCode(code);
        if (!pr) throw new Error('Payment link not found.');
        if (pr.status !== 'open') throw new Error('This payment request has already been paid.');
        if (pr.creatorId === payer.id) throw new Error('You cannot pay your own payment link.');

        const creator = db.getUserById(pr.creatorId);
        const freshPayer = db.getUserById(payer.id)!;
        if (!creator) throw new Error('Recipient wallet unavailable.');

        const limitCheck = checkOutflowLimits(freshPayer, pr.amount);
        if (limitCheck.ok === false) throw new Error(limitCheck.error);
        if (toMinor(freshPayer.balance) < toMinor(pr.amount)) {
          throw new Error(`Insufficient balance. Need SLE ${pr.amount.toFixed(2)}.`);
        }

        const nowIso = new Date().toISOString();
        freshPayer.balance = fromMinor(toMinor(freshPayer.balance) - toMinor(pr.amount));
        creator.balance = fromMinor(toMinor(creator.balance) + toMinor(pr.amount));

        const payerTx: StoredTransaction = {
          id: newId('TXN'),
          userId: freshPayer.id,
          type: 'transfer_out',
          status: 'completed',
          amount: pr.amount,
          fee: 0,
          direction: 'debit',
          channel: 'anbarr',
          counterpartyName: creator.name,
          counterpartyHandle: '@' + creator.handle,
          note: `Paid link ${pr.code} · ${pr.title}`,
          createdAt: nowIso,
          balanceAfter: freshPayer.balance,
        };
        const creatorTx: StoredTransaction = {
          id: newId('TXN'),
          userId: creator.id,
          type: 'transfer_in',
          status: 'completed',
          amount: pr.amount,
          fee: 0,
          direction: 'credit',
          channel: 'anbarr',
          counterpartyName: freshPayer.name,
          counterpartyHandle: '@' + freshPayer.handle,
          note: `Link ${pr.code} · ${pr.title}`,
          createdAt: nowIso,
          balanceAfter: creator.balance,
        };

        db.updateUser(freshPayer);
        db.updateUser(creator);
        db.markPaymentRequestPaid(pr.code, '@' + freshPayer.handle, nowIso);
        db.insertTransaction(payerTx);
        db.insertTransaction(creatorTx);

        return {
          payerTx,
          pr: { ...pr, status: 'paid' as const, paidByHandle: '@' + freshPayer.handle, paidAt: nowIso },
          freshPayer,
        };
      });

      res.status(201).json({
        transaction: result.payerTx,
        paymentRequest: result.pr,
        snapshot: buildSnapshot(result.freshPayer),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Payment failed.';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  app.post('/api/meters', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const provider = typeof req.body?.provider === 'string' ? req.body.provider : 'EDSA';
    const accountNumber = sanitizeText(req.body?.accountNumber, 40);
    const label = sanitizeText(req.body?.label, 60);
    if (!VALID_PROVIDERS.has(provider) || accountNumber.length < 4 || label.length < 2) {
      res.status(400).json({ error: 'Enter a valid biller, account/meter number, and label.' });
      return;
    }
    const meter: StoredMeter = {
      id: newId('MTR'),
      ownerId: user.id,
      provider: provider as StoredMeter['provider'],
      accountNumber,
      label,
      createdAt: new Date().toISOString(),
    };
    db.insertMeter(meter);
    res.status(201).json({ meter, snapshot: buildSnapshot(user) });
  });

  app.delete('/api/meters/:id', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const deleted = db.deleteMeter(sanitizeText(req.params.id, 48), user.id);
    if (!deleted) {
      res.status(404).json({ error: 'Saved biller not found.' });
      return;
    }
    res.json({ snapshot: buildSnapshot(user) });
  });

  app.post('/api/meters/:id/pay', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const meterId = sanitizeText(req.params.id, 48);
    const amount = parsePositiveAmount(req.body?.amount, 1_000_000);
    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid payment amount.' });
      return;
    }

    try {
      const result = db.runInTransaction(() => {
        const meter = db.getMeterByIdForUser(meterId, user.id);
        if (!meter) throw new Error('Saved biller not found.');
        const freshUser = db.getUserById(user.id)!;
        const limitCheck = checkOutflowLimits(freshUser, amount);
        if (limitCheck.ok === false) throw new Error(limitCheck.error);
        if (toMinor(freshUser.balance) < toMinor(amount)) {
          throw new Error('Insufficient wallet balance.');
        }

        freshUser.balance = fromMinor(toMinor(freshUser.balance) - toMinor(amount));
        const receiptToken =
          meter.provider === 'EDSA' || meter.provider === 'Airtime' ? generateUtilityToken() : undefined;

        const tx: StoredTransaction = {
          id: newId('TXN'),
          userId: freshUser.id,
          type: 'bill_payment',
          status: 'completed',
          amount,
          fee: 0,
          direction: 'debit',
          channel: 'anbarr',
          counterpartyName: `${meter.provider} · ${meter.label}`,
          counterpartyHandle: meter.accountNumber,
          note: `${meter.provider} payment for ${meter.accountNumber}`,
          receiptToken,
          createdAt: new Date().toISOString(),
          balanceAfter: freshUser.balance,
        };
        db.updateUser(freshUser);
        db.insertTransaction(tx);
        return { tx, freshUser };
      });
      res.status(201).json({ transaction: result.tx, snapshot: buildSnapshot(result.freshUser) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Bill payment failed.';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  // ==================== VIRTUAL CARDS (ENCRYPTED AT REST, REDACTED BY DEFAULT, SCA REVEAL) ====================
  app.post('/api/cards', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const label = sanitizeText(req.body?.label, 48);
    const monthlyLimit = parsePositiveAmount(req.body?.monthlyLimit, 1_000_000);
    const initialLoad =
      req.body?.initialBalance === undefined || req.body?.initialBalance === 0
        ? 0
        : parsePositiveAmount(req.body.initialBalance, 1_000_000);

    if (label.length < 2 || monthlyLimit === null || initialLoad === null) {
      res.status(400).json({ error: 'Enter a card label, monthly limit, and valid initial load.' });
      return;
    }

    try {
      const card = db.runInTransaction(() => {
        const freshUser = db.getUserById(user.id)!;
        const existingCards = db.getUserCards(freshUser.id);
        const tier = freshUser.kycTier || 'standard';
        const maxCards = KYC_LIMITS[tier].maxVirtualCards;
        if (existingCards.length >= maxCards) {
          throw new Error(`Maximum ${maxCards} virtual cards allowed on ${tier} tier.`);
        }
        if (toMinor(freshUser.balance) < toMinor(initialLoad)) {
          throw new Error('Initial card load exceeds available wallet balance.');
        }

        const details = generateVirtualCardPanDetails();
        const nowIso = new Date().toISOString();
        const newCard: StoredCard = {
          id: newId('CRD'),
          userId: freshUser.id,
          label,
          last4: details.last4,
          maskedNumber: details.maskedNumber,
          fullNumber: details.fullNumber,
          expiry: details.expiry,
          cvv: details.cvv,
          balance: initialLoad,
          monthlyLimit,
          frozen: false,
          createdAt: nowIso,
        };

        if (initialLoad > 0) {
          freshUser.balance = fromMinor(toMinor(freshUser.balance) - toMinor(initialLoad));
          db.updateUser(freshUser);
          db.insertTransaction({
            id: newId('TXN'),
            userId: freshUser.id,
            type: 'card_load',
            status: 'completed',
            amount: initialLoad,
            fee: 0,
            direction: 'debit',
            channel: 'anbarr',
            counterpartyName: `${label} (••${details.last4})`,
            note: 'Initial virtual card funding',
            createdAt: nowIso,
            balanceAfter: freshUser.balance,
          });
        }
        db.insertCard(newCard);
        return newCard;
      });
      res.status(201).json({ card: toPublicCard(card), snapshot: buildSnapshot(user) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to issue virtual card.' });
    }
  });

  app.post('/api/cards/:id/reveal', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const cardId = sanitizeText(req.params.id, 48);
    const scaToken = sanitizeText(req.body?.scaToken, 128);
    const card = db.getCardByIdForUser(cardId, user.id);
    if (!card) {
      res.status(404).json({ error: 'Card not found.' });
      return;
    }

    const scaCheck = consumeAndVerifySca(user.id, scaToken, 'card_reveal', card.id.toLowerCase(), 0);
    if (scaCheck.ok === false) {
      res.status(403).json({ error: scaCheck.error });
      return;
    }

    recordSecurityEvent(
      user.id,
      'card_revealed',
      scaCheck.method,
      'success',
      `Revealed virtual card details ending ${card.last4}`,
    );
    res.json({
      cardId: card.id,
      fullNumber: card.fullNumber,
      cvv: card.cvv,
      expiry: card.expiry,
    });
  });

  app.post('/api/cards/:id/fund', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const cardId = sanitizeText(req.params.id, 48);
    const amount = parsePositiveAmount(req.body?.amount, 1_000_000);
    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid amount.' });
      return;
    }

    try {
      const card = db.runInTransaction(() => {
        const existingCard = db.getCardByIdForUser(cardId, user.id);
        if (!existingCard) throw new Error('Card not found.');
        const freshUser = db.getUserById(user.id)!;
        if (toMinor(freshUser.balance) < toMinor(amount)) {
          throw new Error('Insufficient wallet balance.');
        }

        freshUser.balance = fromMinor(toMinor(freshUser.balance) - toMinor(amount));
        existingCard.balance = fromMinor(toMinor(existingCard.balance) + toMinor(amount));
        db.updateUser(freshUser);
        db.updateCard(existingCard);
        db.insertTransaction({
          id: newId('TXN'),
          userId: freshUser.id,
          type: 'card_load',
          status: 'completed',
          amount,
          fee: 0,
          direction: 'debit',
          channel: 'anbarr',
          counterpartyName: `${existingCard.label} (••${existingCard.last4})`,
          note: 'Virtual card top-up',
          createdAt: new Date().toISOString(),
          balanceAfter: freshUser.balance,
        });
        return existingCard;
      });
      res.json({ card: toPublicCard(card), snapshot: buildSnapshot(user) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load card.';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  app.post('/api/cards/:id/unload', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const cardId = sanitizeText(req.params.id, 48);
    const amount = parsePositiveAmount(req.body?.amount, 1_000_000);
    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid amount.' });
      return;
    }

    try {
      const card = db.runInTransaction(() => {
        const existingCard = db.getCardByIdForUser(cardId, user.id);
        if (!existingCard) throw new Error('Card not found.');
        if (toMinor(existingCard.balance) < toMinor(amount)) {
          throw new Error('Amount exceeds card balance.');
        }

        const freshUser = db.getUserById(user.id)!;
        existingCard.balance = fromMinor(toMinor(existingCard.balance) - toMinor(amount));
        freshUser.balance = fromMinor(toMinor(freshUser.balance) + toMinor(amount));
        db.updateCard(existingCard);
        db.updateUser(freshUser);
        db.insertTransaction({
          id: newId('TXN'),
          userId: freshUser.id,
          type: 'card_unload',
          status: 'completed',
          amount,
          fee: 0,
          direction: 'credit',
          channel: 'anbarr',
          counterpartyName: `${existingCard.label} (••${existingCard.last4})`,
          note: 'Returned from virtual card to wallet',
          createdAt: new Date().toISOString(),
          balanceAfter: freshUser.balance,
        });
        return existingCard;
      });
      res.json({ card: toPublicCard(card), snapshot: buildSnapshot(user) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to unload card.';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  app.patch('/api/cards/:id', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const card = db.getCardByIdForUser(sanitizeText(req.params.id, 48), user.id);
    if (!card) {
      res.status(404).json({ error: 'Card not found.' });
      return;
    }
    if (typeof req.body?.frozen === 'boolean') {
      card.frozen = req.body.frozen;
    }
    if (req.body?.monthlyLimit !== undefined) {
      const nextLimit = parsePositiveAmount(req.body.monthlyLimit, 1_000_000);
      if (nextLimit === null) {
        res.status(400).json({ error: 'Invalid monthly limit.' });
        return;
      }
      card.monthlyLimit = nextLimit;
    }
    db.updateCard(card);
    res.json({ card: toPublicCard(card), snapshot: buildSnapshot(user) });
  });

  app.post('/api/recipients', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const name = sanitizeText(req.body?.name, 60);
    const handleOrAccount = sanitizeText(req.body?.handleOrAccount, 80);
    const channel = typeof req.body?.channel === 'string' ? req.body.channel : 'anbarr';
    if (name.length < 2 || handleOrAccount.length < 3 || !VALID_CHANNELS.has(channel)) {
      res.status(400).json({ error: 'Enter a valid recipient name, account, and channel.' });
      return;
    }
    const recipient: StoredRecipient = {
      id: newId('REC'),
      ownerId: user.id,
      name,
      handleOrAccount,
      channel: channel as StoredRecipient['channel'],
      createdAt: new Date().toISOString(),
    };
    db.insertRecipient(recipient);
    res.status(201).json({ recipient, snapshot: buildSnapshot(user) });
  });

  app.delete('/api/recipients/:id', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const deleted = db.deleteRecipient(sanitizeText(req.params.id, 48), user.id);
    if (!deleted) {
      res.status(404).json({ error: 'Recipient not found.' });
      return;
    }
    res.json({ snapshot: buildSnapshot(user) });
  });

  // ==================== MERCHANT GATEWAY KEYS, WEBHOOKS & WORKBENCH ====================
  function parseAllowedOriginsInput(raw: unknown): string[] {
    const rawList: unknown[] = Array.isArray(raw)
      ? raw
      : typeof raw === 'string'
        ? raw.split(/[\s,]+/)
        : [];
    return rawList
      .map((o) => sanitizeText(o, 160))
      .filter((o) => {
        if (o === '*') return true;
        try {
          const parsed = new URL(o);
          return (
            parsed.protocol === 'https:' ||
            parsed.hostname === 'localhost' ||
            parsed.hostname === '127.0.0.1'
          );
        } catch {
          return false;
        }
      })
      .slice(0, 10);
  }

  app.get('/api/gateway/keys', requireAuth, (_req, res) => {
    const user = res.locals.user as StoredUser;
    res.json({ keys: db.getActiveKeysForUser(user.id).map(toPublicGatewayKey) });
  });

  app.post('/api/gateway/keys', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const scaToken = sanitizeText(req.body?.scaToken, 128);
    const scaCheck = consumeAndVerifySca(user.id, scaToken, 'key_manage', 'create', 0);
    if (scaCheck.ok === false) {
      res.status(403).json({ error: scaCheck.error });
      return;
    }

    const label = sanitizeText(req.body?.label, 60) || `${user.name} Checkout`;
    const allowedOrigins = parseAllowedOriginsInput(req.body?.allowedOrigins);
    if (allowedOrigins.length === 0) {
      res.status(400).json({ error: 'Provide at least one valid HTTPS origin URL (or * for sandbox testing).' });
      return;
    }

    const webhookValidation = validateHttpsWebhookUrl(req.body?.webhookUrl);
    if (webhookValidation.ok === false) {
      res.status(400).json({ error: webhookValidation.error });
      return;
    }

    const publicKey = `pk_anbarr_${crypto.randomBytes(12).toString('hex')}`;
    const secretKey = `sk_anbarr_${crypto.randomBytes(24).toString('hex')}`;
    const webhookSecret = `whsec_anbarr_${crypto.randomBytes(20).toString('hex')}`;
    const createdAt = new Date().toISOString();

    const record: StoredMerchantKey = {
      id: newId('KEY'),
      ownerId: user.id,
      label,
      publicKey,
      secretKeyHash: hashSha256(secretKey),
      secretKeyPrefix: secretKey.slice(0, 16) + '••••',
      webhookSecret,
      allowedOrigins,
      webhookUrl: webhookValidation.url,
      active: true,
      createdAt,
    };

    db.insertMerchantKey(record);

    if (
      webhookValidation.url &&
      !db.getWebhooksForUser(user.id).some((w) => w.url === webhookValidation.url)
    ) {
      db.insertWebhookEndpoint({
        id: newId('WHK'),
        ownerId: user.id,
        label: `${label} Webhook`,
        url: webhookValidation.url,
        mode: 'https',
        secret: webhookSecret,
        secretPrefix: webhookSecret.slice(0, 16) + '••••',
        events: ['checkout.session.created', 'payment.succeeded', 'payment.refunded', 'checkout.session.expired'],
        active: true,
        createdAt,
      });
    }

    recordSecurityEvent(user.id, 'gateway_key_created', scaCheck.method, 'success', `Created API key ${publicKey}`);
    res.status(201).json({
      key: toPublicGatewayKey(record),
      secretKey,
      webhookSecret,
    });
  });

  app.patch('/api/integrations/keys/:id', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const key = db.getKeyByIdForUser(sanitizeText(req.params.id, 48), user.id);
    if (!key) {
      res.status(404).json({ error: 'API key not found.' });
      return;
    }
    const scaToken = sanitizeText(req.body?.scaToken, 128);
    const scaCheck = consumeAndVerifySca(user.id, scaToken, 'key_manage', key.id.toLowerCase(), 0);
    if (scaCheck.ok === false) {
      res.status(403).json({ error: scaCheck.error });
      return;
    }

    if (typeof req.body?.label === 'string') {
      const cleanLabel = sanitizeText(req.body.label, 60);
      if (cleanLabel.length >= 2) key.label = cleanLabel;
    }
    if (req.body?.allowedOrigins !== undefined) {
      const parsed = parseAllowedOriginsInput(req.body.allowedOrigins);
      if (parsed.length === 0) {
        res.status(400).json({ error: 'Provide at least one valid HTTPS origin (or * for sandbox testing).' });
        return;
      }
      key.allowedOrigins = parsed;
    }
    db.updateMerchantKey(key);
    recordSecurityEvent(user.id, 'gateway_key_updated', scaCheck.method, 'success', `Updated origins/label on ${key.publicKey}`);
    res.json({ key: toPublicGatewayKey(key) });
  });

  app.post('/api/integrations/keys/:id/rotate', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const key = db.getKeyByIdForUser(sanitizeText(req.params.id, 48), user.id);
    if (!key) {
      res.status(404).json({ error: 'API key not found.' });
      return;
    }
    const scaToken = sanitizeText(req.body?.scaToken, 128);
    const scaCheck = consumeAndVerifySca(user.id, scaToken, 'key_manage', key.id.toLowerCase(), 0);
    if (scaCheck.ok === false) {
      res.status(403).json({ error: scaCheck.error });
      return;
    }

    const nextSecretKey = `sk_anbarr_${crypto.randomBytes(24).toString('hex')}`;
    key.secretKeyHash = hashSha256(nextSecretKey);
    key.secretKeyPrefix = nextSecretKey.slice(0, 16) + '••••';
    db.updateMerchantKey(key);
    recordSecurityEvent(user.id, 'gateway_key_rotated', scaCheck.method, 'success', `Rotated secret for ${key.publicKey}`);
    res.json({ key: toPublicGatewayKey(key), secretKey: nextSecretKey });
  });

  app.delete('/api/gateway/keys/:id', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const key = db.getKeyByIdForUser(sanitizeText(req.params.id, 48), user.id);
    if (!key) {
      res.status(404).json({ error: 'API key not found.' });
      return;
    }
    const scaToken = sanitizeText(req.body?.scaToken, 128);
    const scaCheck = consumeAndVerifySca(user.id, scaToken, 'key_manage', key.id.toLowerCase(), 0);
    if (scaCheck.ok === false) {
      res.status(403).json({ error: scaCheck.error });
      return;
    }

    key.active = false;
    db.updateMerchantKey(key);
    recordSecurityEvent(user.id, 'gateway_key_revoked', scaCheck.method, 'success', `Revoked API key ${key.publicKey}`);
    res.json({ ok: true });
  });

  app.get('/api/integrations/overview', requireAuth, (_req, res) => {
    const user = res.locals.user as StoredUser;
    db.expireStaleMerchantSessions(user.id);
    res.json({
      keys: db.getActiveKeysForUser(user.id).map(toPublicGatewayKey),
      webhooks: db.getWebhooksForUser(user.id).map(toPublicWebhookEndpoint),
      deliveries: db.getDeliveriesForUser(user.id, 40).map(toPublicWebhookDelivery),
      sessions: db.listMerchantSessions(user.id, { limit: 30 }).sessions.map(toPublicSession),
      sandboxInbox: db.getSandboxInboxForUser(user.id, 25).map((m) => ({
        id: m.id,
        eventId: m.eventId,
        eventType: m.eventType,
        signatureHeader: m.signatureHeader,
        signatureValid: m.signatureValid,
        payloadJson: m.payloadJson,
        createdAt: m.createdAt,
      })),
    });
  });

  app.post('/api/integrations/webhooks', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const mode: WebhookEndpointMode = req.body?.mode === 'sandbox_inbox' ? 'sandbox_inbox' : 'https';
    const label = sanitizeText(req.body?.label, 60) || (mode === 'sandbox_inbox' ? 'Built-in Sandbox Inbox' : 'Platform Webhook');

    let finalUrl = 'sandbox://inbox';
    if (mode === 'https') {
      const urlCheck = validateHttpsWebhookUrl(req.body?.url);
      if (urlCheck.ok === false || !urlCheck.url) {
        res.status(400).json({ error: urlCheck.ok === false ? urlCheck.error : 'Provide a valid HTTPS webhook URL.' });
        return;
      }
      finalUrl = urlCheck.url;
    }

    const events = parseWebhookEvents(req.body?.events);
    const secret = `whsec_anbarr_${crypto.randomBytes(20).toString('hex')}`;

    const endpoint: StoredWebhookEndpoint = {
      id: newId('WHK'),
      ownerId: user.id,
      label,
      url: finalUrl,
      mode,
      secret,
      secretPrefix: secret.slice(0, 16) + '••••',
      events,
      active: true,
      createdAt: new Date().toISOString(),
    };
    db.insertWebhookEndpoint(endpoint);
    recordSecurityEvent(user.id, 'webhook_created', 'gateway', 'success', `Added webhook ${endpoint.url}`);
    res.status(201).json({
      webhook: toPublicWebhookEndpoint(endpoint),
      signingSecret: secret,
    });
  });

  app.patch('/api/integrations/webhooks/:id', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const endpoint = db.getWebhookById(sanitizeText(req.params.id, 48));
    if (!endpoint || endpoint.ownerId !== user.id) {
      res.status(404).json({ error: 'Webhook endpoint not found.' });
      return;
    }

    if (typeof req.body?.active === 'boolean') {
      endpoint.active = req.body.active;
    }
    if (typeof req.body?.label === 'string') {
      const cleanLabel = sanitizeText(req.body.label, 60);
      if (cleanLabel.length >= 2) endpoint.label = cleanLabel;
    }
    if (req.body?.mode === 'sandbox_inbox') {
      endpoint.mode = 'sandbox_inbox';
      endpoint.url = 'sandbox://inbox';
    } else if (typeof req.body?.url === 'string' && req.body.url !== 'sandbox://inbox') {
      const urlCheck = validateHttpsWebhookUrl(req.body.url);
      if (urlCheck.ok === false || !urlCheck.url) {
        res.status(400).json({ error: urlCheck.ok === false ? urlCheck.error : 'Invalid HTTPS webhook URL.' });
        return;
      }
      endpoint.mode = 'https';
      endpoint.url = urlCheck.url;
    }
    if (Array.isArray(req.body?.events)) {
      endpoint.events = parseWebhookEvents(req.body.events);
    }

    let rotatedSecret: string | undefined;
    if (req.body?.rotateSecret === true) {
      rotatedSecret = `whsec_anbarr_${crypto.randomBytes(20).toString('hex')}`;
      endpoint.secret = rotatedSecret;
      endpoint.secretPrefix = rotatedSecret.slice(0, 16) + '••••';
    }

    db.updateWebhookEndpoint(endpoint);
    recordSecurityEvent(user.id, 'webhook_updated', 'gateway', 'success', `Updated webhook ${endpoint.id}`);
    res.json({ webhook: toPublicWebhookEndpoint(endpoint), signingSecret: rotatedSecret });
  });

  app.delete('/api/integrations/webhooks/:id', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const removed = db.deleteWebhookEndpoint(sanitizeText(req.params.id, 48), user.id);
    if (!removed) {
      res.status(404).json({ error: 'Webhook endpoint not found.' });
      return;
    }
    recordSecurityEvent(user.id, 'webhook_deleted', 'gateway', 'success', `Deleted webhook ${removed.url}`);
    res.json({ ok: true });
  });

  app.post('/api/integrations/webhooks/:id/test', requireAuth, async (req, res) => {
    const user = res.locals.user as StoredUser;
    const endpoint = db.getWebhookById(sanitizeText(req.params.id, 48));
    if (!endpoint || endpoint.ownerId !== user.id) {
      res.status(404).json({ error: 'Webhook endpoint not found.' });
      return;
    }

    const createdAt = new Date().toISOString();
    const eventId = newId('EVT');
    const payloadJson = JSON.stringify({
      id: eventId,
      type: 'webhook.test',
      createdAt,
      data: {
        message: 'Anbarr Pay webhook connectivity test',
        merchantHandle: '@' + user.handle,
        endpointId: endpoint.id,
        amount: 25,
        currency: 'SLE',
      },
    });

    const delivery: StoredWebhookDelivery = {
      id: newId('DLV'),
      ownerId: user.id,
      endpointId: endpoint.id,
      endpointUrl: endpoint.url,
      eventId,
      eventType: 'webhook.test',
      status: 'retrying',
      attemptCount: 0,
      maxAttempts: 1,
      payloadJson,
      createdAt,
    };

    db.insertDelivery(delivery);
    await executeWebhookDeliveryAttempt(delivery);
    const updated = db.getDeliveryByIdForUser(delivery.id, user.id) ?? delivery;
    res.json({ delivery: toPublicWebhookDelivery(updated) });
  });

  app.post('/api/integrations/webhooks/deliveries/:id/redeliver', requireAuth, async (req, res) => {
    const user = res.locals.user as StoredUser;
    const delivery = db.getDeliveryByIdForUser(sanitizeText(req.params.id, 48), user.id);
    if (!delivery) {
      res.status(404).json({ error: 'Webhook delivery record not found.' });
      return;
    }
    if (delivery.maxAttempts <= delivery.attemptCount) {
      delivery.maxAttempts = delivery.attemptCount + 1;
      db.updateDelivery(delivery);
    }
    await executeWebhookDeliveryAttempt(delivery);
    const updated = db.getDeliveryByIdForUser(delivery.id, user.id) ?? delivery;
    res.json({ delivery: toPublicWebhookDelivery(updated) });
  });

  app.post('/api/integrations/sessions/:sessionId/expire', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    const sessionRecord = db.getCheckoutSessionById(cleanId);
    if (!sessionRecord || sessionRecord.merchantId !== user.id) {
      res.status(404).json({ error: 'Checkout session not found.' });
      return;
    }
    if (sessionRecord.status !== 'open') {
      res.status(400).json({ error: `Cannot expire session with status "${sessionRecord.status}".` });
      return;
    }
    sessionRecord.status = 'expired';
    db.updateCheckoutSession(sessionRecord);
    dispatchMerchantWebhookEvent(
      user.id,
      'checkout.session.expired',
      { sessionId: sessionRecord.id, reference: sessionRecord.reference || null },
      sessionRecord.id,
    );
    res.json({ session: toPublicSession(sessionRecord) });
  });

  app.post('/api/integrations/sessions/:sessionId/refund', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    const existing = db.getCheckoutSessionById(cleanId);
    if (!existing || existing.merchantId !== user.id) {
      res.status(404).json({ error: 'Checkout session not found.' });
      return;
    }
    const parsedAmount =
      req.body?.amount !== undefined && req.body?.amount !== null
        ? parsePositiveAmount(req.body.amount, existing.amount)
        : null;
    if (req.body?.amount !== undefined && req.body?.amount !== null && parsedAmount === null) {
      res.status(400).json({ error: 'Enter a valid positive refund amount.' });
      return;
    }
    const result = executeGatewayRefund(cleanId, user.id, parsedAmount, req.body?.reason);
    if (result.ok === false) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({
      session: toPublicSession(result.session),
      refundAmount: result.refundAmount,
      snapshot: buildSnapshot(user),
    });
  });

  // ==================== SERVER-TO-SERVER PLATFORM REST API (/api/v1/*) ====================
  app.use('/api/v1', apiV1Limiter);

  app.post('/api/v1/checkout/sessions', requireSecretApiKey, (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const key = res.locals.merchantKey as StoredMerchantKey;
    const rawIdem = sanitizeText(req.headers['idempotency-key'], 128);
    const cacheKey = rawIdem ? `${merchant.id}:create_session:${rawIdem}` : '';
    if (cacheKey) {
      const cached = db.getIdempotency(cacheKey);
      if (cached) {
        res.status(cached.status).json(cached.body);
        return;
      }
    }

    const amount = parsePositiveAmount(req.body?.amount, 10_000_000);
    const title = sanitizeText(req.body?.title, 100);
    const reference = sanitizeText(req.body?.reference, 64) || undefined;
    const customerEmail = sanitizeText(req.body?.customerEmail, 120).toLowerCase() || undefined;
    const metadata = sanitizeMetadata(req.body?.metadata);
    const returnUrl = sanitizeRedirectUrl(req.body?.successUrl ?? req.body?.returnUrl);
    const cancelUrl = sanitizeRedirectUrl(req.body?.cancelUrl);
    const expiresInMinutes =
      typeof req.body?.expiresInMinutes === 'number' && Number.isFinite(req.body.expiresInMinutes)
        ? Math.round(req.body.expiresInMinutes)
        : 15;

    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid positive amount (SLE).' });
      return;
    }
    if (title.length < 2) {
      res.status(400).json({ error: 'Checkout title is required (min 2 characters).' });
      return;
    }

    const sessionRecord = createCheckoutSessionRecord({
      merchant,
      key,
      amount,
      title,
      reference,
      customerEmail,
      metadata,
      returnUrl,
      cancelUrl,
      expiresInMinutes,
    });

    const host = (req.get('x-forwarded-host') || req.get('host') || 'localhost:3000').split(',')[0].trim();
    const proto = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
    const checkoutUrl = `${proto}://${host}/?mode=gateway&session=${encodeURIComponent(sessionRecord.id)}`;

    const responseBody = { session: toPublicSession(sessionRecord), checkoutUrl };
    if (cacheKey) {
      db.saveIdempotency(cacheKey, 201, responseBody);
    }
    res.status(201).json(responseBody);
  });

  app.get('/api/v1/checkout/sessions', requireSecretApiKey, (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const status = sanitizeText(req.query.status, 20) || undefined;
    const reference = sanitizeText(req.query.reference, 64) || undefined;
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const result = db.listMerchantSessions(merchant.id, { status, reference, limit, offset });
    res.json({
      sessions: result.sessions.map(toPublicSession),
      total: result.total,
      hasMore: result.hasMore,
    });
  });

  app.get('/api/v1/checkout/sessions/:sessionId', requireSecretApiKey, (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    const sessionRecord = db.getCheckoutSessionById(cleanId);
    if (!sessionRecord || sessionRecord.merchantId !== merchant.id) {
      res.status(404).json({ error: 'Checkout session not found.' });
      return;
    }
    if (sessionRecord.status === 'open' && Date.now() > Date.parse(sessionRecord.expiresAt)) {
      sessionRecord.status = 'expired';
      db.updateCheckoutSession(sessionRecord);
      dispatchMerchantWebhookEvent(
        merchant.id,
        'checkout.session.expired',
        { sessionId: sessionRecord.id, reference: sessionRecord.reference || null },
        sessionRecord.id,
      );
    }
    res.json({ session: toPublicSession(sessionRecord) });
  });

  app.post('/api/v1/checkout/sessions/:sessionId/expire', requireSecretApiKey, (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    const sessionRecord = db.getCheckoutSessionById(cleanId);
    if (!sessionRecord || sessionRecord.merchantId !== merchant.id) {
      res.status(404).json({ error: 'Checkout session not found.' });
      return;
    }
    if (sessionRecord.status !== 'open') {
      res.status(400).json({ error: `Cannot expire session with status "${sessionRecord.status}".` });
      return;
    }
    sessionRecord.status = 'expired';
    db.updateCheckoutSession(sessionRecord);
    dispatchMerchantWebhookEvent(
      merchant.id,
      'checkout.session.expired',
      { sessionId: sessionRecord.id, reference: sessionRecord.reference || null },
      sessionRecord.id,
    );
    res.json({ session: toPublicSession(sessionRecord) });
  });

  app.get('/api/v1/payments/:transactionId', requireSecretApiKey, (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const cleanTxId = sanitizeText(req.params.transactionId, 48).toUpperCase();
    const sessionRecord = db.findCheckoutSessionForMerchant({
      merchantId: merchant.id,
      transactionId: cleanTxId,
    });
    const tx = db.findTransactionForMerchant(
      sessionRecord ? sessionRecord.id : cleanTxId,
      merchant.id,
    ) ?? db.findTransactionForMerchant(cleanTxId, merchant.id);

    if (!sessionRecord && !tx) {
      res.status(404).json({ error: 'Payment transaction not found.' });
      return;
    }
    res.json({
      payment: tx || null,
      session: sessionRecord ? toPublicSession(sessionRecord) : null,
    });
  });

  app.post('/api/v1/refunds', requireSecretApiKey, (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const rawIdem = sanitizeText(req.headers['idempotency-key'], 128);
    const cacheKey = rawIdem ? `${merchant.id}:create_refund:${rawIdem}` : '';
    if (cacheKey) {
      const cached = db.getIdempotency(cacheKey);
      if (cached) {
        res.status(cached.status).json(cached.body);
        return;
      }
    }

    const sessionId = sanitizeText(req.body?.sessionId, 48).toUpperCase();
    const transactionId = sanitizeText(req.body?.transactionId, 48).toUpperCase();
    const sessionRecord = db.findCheckoutSessionForMerchant({
      merchantId: merchant.id,
      sessionId: sessionId || undefined,
      transactionId: transactionId || undefined,
    });
    if (!sessionRecord) {
      res.status(404).json({ error: 'Paid checkout session not found for this merchant.' });
      return;
    }

    const parsedAmount =
      req.body?.amount !== undefined && req.body?.amount !== null
        ? parsePositiveAmount(req.body.amount, sessionRecord.amount)
        : null;
    if (req.body?.amount !== undefined && req.body?.amount !== null && parsedAmount === null) {
      res.status(400).json({ error: 'Enter a valid positive refund amount.' });
      return;
    }

    const result = executeGatewayRefund(sessionRecord.id, merchant.id, parsedAmount, req.body?.reason);
    if (result.ok === false) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    const responseBody = {
      refund: {
        transactionId: result.merchantTx.id,
        sessionId: result.session.id,
        amount: result.refundAmount,
        currency: 'SLE',
        status: 'refunded',
        createdAt: result.merchantTx.createdAt,
      },
      session: toPublicSession(result.session),
    };
    if (cacheKey) {
      db.saveIdempotency(cacheKey, 201, responseBody);
    }
    res.status(201).json(responseBody);
  });

  app.get('/api/v1/balance', requireSecretApiKey, (_req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const profile = toPublicProfile(merchant);
    res.json({
      currency: 'SLE',
      available: profile.balance,
      reserved: profile.reservedBalance,
      escrowHeld: profile.escrowHeldBalance,
      merchantHandle: profile.handle,
    });
  });

  app.get('/api/v1/webhooks/deliveries', requireSecretApiKey, (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
    res.json({
      deliveries: db.getDeliveriesForUser(merchant.id, limit).map(toPublicWebhookDelivery),
    });
  });

  // ==================== EMBEDDED GATEWAY CHECKOUT SESSIONS ====================
  app.post('/api/gateway/sessions', (req, res) => {
    const amount = parsePositiveAmount(req.body?.amount, 10_000_000);
    const title = sanitizeText(req.body?.title, 100);
    const reference = sanitizeText(req.body?.reference, 64) || undefined;
    const customerEmail = sanitizeText(req.body?.customerEmail, 120).toLowerCase() || undefined;
    const metadata = sanitizeMetadata(req.body?.metadata);
    const publicKeyInput = sanitizeText(req.body?.publicKey, 80);
    const rawParentOrigin = sanitizeText(req.body?.parentOrigin, 160);
    const safeReturnUrl = sanitizeRedirectUrl(req.body?.returnUrl);
    const safeCancelUrl = sanitizeRedirectUrl(req.body?.cancelUrl);

    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid positive checkout amount (SLE).' });
      return;
    }
    if (title.length < 2) {
      res.status(400).json({ error: 'Checkout title is required (min 2 characters).' });
      return;
    }

    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';

    let key: StoredMerchantKey | undefined;
    if (bearerToken.startsWith('sk_anbarr_')) {
      key = db.getAllActiveKeys().find((k) => verifySha256TimingSafe(bearerToken, k.secretKeyHash));
      if (!key) {
        res.status(401).json({ error: 'Invalid or revoked secret gateway key.' });
        return;
      }
      key.lastUsedAt = new Date().toISOString();
      db.updateMerchantKey(key);
    } else if (publicKeyInput) {
      const found = db.getKeyByPublicKey(publicKeyInput, true);
      if (!found) {
        res.status(404).json({ error: 'Merchant publishable key not found or revoked.' });
        return;
      }
      key = found;
      const sessionUser = getSessionUser(req);
      const isKeyOwner = sessionUser && sessionUser.id === key.ownerId;
      const reqOrigin = req.get('origin') || rawParentOrigin;
      if (!isKeyOwner && !isOriginAllowed(reqOrigin, key.allowedOrigins)) {
        res.status(403).json({ error: 'Origin is not permitted for this publishable gateway key.' });
        return;
      }
    } else {
      res.status(400).json({ error: 'Provide a publishable key or secret Bearer key.' });
      return;
    }

    const merchant = db.getUserById(key.ownerId);
    if (!merchant) {
      res.status(404).json({ error: 'Merchant account not found.' });
      return;
    }

    const verifiedParentOrigin =
      rawParentOrigin && isOriginAllowed(rawParentOrigin, key.allowedOrigins)
        ? rawParentOrigin
        : undefined;

    const sessionRecord = createCheckoutSessionRecord({
      merchant,
      key,
      amount,
      title,
      reference,
      customerEmail,
      metadata,
      returnUrl: safeReturnUrl,
      cancelUrl: safeCancelUrl,
      parentOrigin: verifiedParentOrigin,
    });
    res.status(201).json({ session: toPublicSession(sessionRecord) });
  });

  app.get('/api/gateway/sessions/:sessionId', (req, res) => {
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    const sessionRecord = db.getCheckoutSessionById(cleanId);
    if (!sessionRecord) {
      res.status(404).json({ error: 'Checkout session not found.' });
      return;
    }
    if (sessionRecord.status === 'open' && Date.now() > Date.parse(sessionRecord.expiresAt)) {
      sessionRecord.status = 'expired';
      db.updateCheckoutSession(sessionRecord);
      dispatchMerchantWebhookEvent(
        sessionRecord.merchantId,
        'checkout.session.expired',
        { sessionId: sessionRecord.id, reference: sessionRecord.reference || null },
        sessionRecord.id,
      );
    }
    res.json({ session: toPublicGatewayCheckoutView(sessionRecord) });
  });

  app.post('/api/gateway/sessions/:sessionId/authorize', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    const sessionRecord = db.getCheckoutSessionById(cleanId);
    if (!sessionRecord) {
      res.status(404).json({ error: 'Checkout session not found.' });
      return;
    }
    if (sessionRecord.status !== 'open') {
      res.status(400).json({ error: `Checkout session is already ${sessionRecord.status}.` });
      return;
    }
    if (Date.now() > Date.parse(sessionRecord.expiresAt)) {
      sessionRecord.status = 'expired';
      db.updateCheckoutSession(sessionRecord);
      res.status(400).json({ error: 'Checkout session expired.' });
      return;
    }

    const method = req.body?.method === 'biometric' ? 'biometric' : 'pin';
    if (method === 'pin') {
      const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
      if (!isValidPin(pin)) {
        res.status(400).json({ error: 'Enter a valid numeric PIN.' });
        return;
      }
      const pinCheck = verifyUserPinWithLockout(user, pin);
      if (pinCheck.ok === false) {
        res.status(pinCheck.status).json({ error: pinCheck.error });
        return;
      }
    } else {
      const bioCheck = verifyBiometricAssertionForUser(user, {
        challengeId: sanitizeText(req.body?.challengeId, 64),
        credentialId: sanitizeText(req.body?.credentialId, 512),
        clientDataJSON: typeof req.body?.clientDataJSON === 'string' ? req.body.clientDataJSON : '',
        authenticatorData: typeof req.body?.authenticatorData === 'string' ? req.body.authenticatorData : '',
        signature: typeof req.body?.signature === 'string' ? req.body.signature : '',
      });
      if (bioCheck.ok === false) {
        recordSecurityEvent(user.id, 'login_failed', 'biometric', 'failure', `Gateway SCA rejected: ${bioCheck.error}`);
        res.status(401).json({ error: bioCheck.error });
        return;
      }
    }

    const scaToken = `sca_${crypto.randomBytes(24).toString('hex')}`;
    db.saveScaAuthorization(hashSha256(scaToken), {
      userId: user.id,
      action: 'gateway_pay',
      target: sessionRecord.id,
      amountMinor: toMinor(sessionRecord.amount),
      method,
      expiresAt: Date.now() + SCA_TTL_MS,
    });
    recordSecurityEvent(
      user.id,
      'sca_authorized',
      method,
      'success',
      `Dynamic-linked SCA issued for ${sessionRecord.id} (SLE ${sessionRecord.amount})`,
    );
    res.json({ scaToken, expiresInSeconds: 120 });
  });

  app.post('/api/gateway/sessions/:sessionId/pay', requireAuth, (req, res) => {
    const payer = res.locals.user as StoredUser;
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    const scaToken = sanitizeText(req.body?.scaToken, 128);

    const scaRecord = db.consumeScaAuthorization(scaToken);

    try {
      const result = db.runInTransaction(() => {
        const sessionRecord = db.getCheckoutSessionById(cleanId);
        if (!sessionRecord) throw new Error('NOT_FOUND:Checkout session not found.');
        if (sessionRecord.status !== 'open') {
          throw new Error(`BAD_REQUEST:Checkout session is already ${sessionRecord.status}.`);
        }
        if (Date.now() > Date.parse(sessionRecord.expiresAt)) {
          sessionRecord.status = 'expired';
          db.updateCheckoutSession(sessionRecord);
          throw new Error('BAD_REQUEST:Checkout session expired.');
        }

        if (
          !scaRecord ||
          scaRecord.userId !== payer.id ||
          scaRecord.action !== 'gateway_pay' ||
          scaRecord.target !== sessionRecord.id ||
          scaRecord.amountMinor !== toMinor(sessionRecord.amount)
        ) {
          recordSecurityEvent(
            payer.id,
            'login_failed',
            'gateway',
            'blocked',
            `Rejected gateway settlement for ${sessionRecord.id}: invalid or mismatched SCA token`,
          );
          throw new Error('FORBIDDEN:Strong Customer Authentication (PIN or fingerprint) is required before payment.');
        }

        if (sessionRecord.merchantId === payer.id) {
          throw new Error('BAD_REQUEST:Switch to a buyer account to pay your own merchant checkout.');
        }

        const freshPayer = db.getUserById(payer.id)!;
        const limitCheck = checkOutflowLimits(freshPayer, sessionRecord.amount);
        if (limitCheck.ok === false) throw new Error(`BAD_REQUEST:${limitCheck.error}`);

        const amountMinor = toMinor(sessionRecord.amount);
        if (toMinor(freshPayer.balance) < amountMinor) {
          throw new Error('BAD_REQUEST:Insufficient Anbarr Pay wallet balance.');
        }

        const merchant = db.getUserById(sessionRecord.merchantId);
        if (!merchant) throw new Error('NOT_FOUND:Merchant wallet unavailable.');

        // Hold 15% in merchant refund reserve so partial/dispute refunds remain liquid
        const reserveMinor = Math.round((amountMinor * RESERVE_BPS) / 10_000);
        const merchantAvailableMinor = amountMinor - reserveMinor;

        const nowIso = new Date().toISOString();
        freshPayer.balance = fromMinor(toMinor(freshPayer.balance) - amountMinor);
        merchant.balance = fromMinor(toMinor(merchant.balance) + merchantAvailableMinor);
        merchant.reservedBalance = fromMinor(toMinor(merchant.reservedBalance) + reserveMinor);

        const payerTx: StoredTransaction = {
          id: newId('TXN'),
          userId: freshPayer.id,
          type: 'gateway_checkout',
          status: 'completed',
          amount: sessionRecord.amount,
          fee: 0,
          direction: 'debit',
          channel: 'anbarr',
          counterpartyName: merchant.name,
          counterpartyHandle: '@' + merchant.handle,
          note: `${sessionRecord.title}${sessionRecord.reference ? ` (${sessionRecord.reference})` : ''}`,
          orderId: sessionRecord.id,
          createdAt: nowIso,
          balanceAfter: freshPayer.balance,
        };

        const merchantTx: StoredTransaction = {
          id: newId('TXN'),
          userId: merchant.id,
          type: 'gateway_checkout',
          status: 'completed',
          amount: sessionRecord.amount,
          fee: 0,
          direction: 'credit',
          channel: 'anbarr',
          counterpartyName: freshPayer.name,
          counterpartyHandle: '@' + freshPayer.handle,
          note: `Gateway checkout · ${sessionRecord.title} (15% reserve SLE ${fromMinor(reserveMinor).toFixed(2)})`,
          orderId: sessionRecord.id,
          createdAt: nowIso,
          balanceAfter: merchant.balance,
        };

        const key = db.getKeyByPublicKey(sessionRecord.publicKey, false);
        const signingSecret = key?.webhookSecret || crypto.randomBytes(32).toString('hex');
        const proofPayload = {
          sessionId: sessionRecord.id,
          amount: sessionRecord.amount,
          currency: 'SLE',
          merchantHandle: sessionRecord.merchantHandle,
          payerHandle: '@' + freshPayer.handle,
          transactionId: payerTx.id,
          reference: sessionRecord.reference || null,
          customerEmail: sessionRecord.customerEmail || null,
          metadata: sessionRecord.metadata || null,
          paidAt: nowIso,
        };
        const proofSignature = signGatewayPayload(proofPayload, signingSecret);

        sessionRecord.status = 'paid';
        sessionRecord.reservedAmount = fromMinor(reserveMinor);
        sessionRecord.payerId = freshPayer.id;
        sessionRecord.payerHandle = '@' + freshPayer.handle;
        sessionRecord.transactionId = payerTx.id;
        sessionRecord.proofSignature = proofSignature;
        sessionRecord.paidAt = nowIso;

        db.updateUser(freshPayer);
        db.updateUser(merchant);
        db.updateCheckoutSession(sessionRecord);
        db.insertTransaction(payerTx);
        db.insertTransaction(merchantTx);
        recordSecurityEvent(
          freshPayer.id,
          'gateway_payment',
          scaRecord.method,
          'success',
          `Settled ${sessionRecord.id} (SLE ${sessionRecord.amount}) to ${sessionRecord.merchantHandle}`,
        );

        return { sessionRecord, payerTx, proofSignature, proofPayload, freshPayer, merchantId: merchant.id };
      });

      dispatchMerchantWebhookEvent(
        result.merchantId,
        'payment.succeeded',
        result.proofPayload,
        result.sessionRecord.id,
      );

      res.status(201).json({
        session: toPublicSession(result.sessionRecord),
        transaction: result.payerTx,
        proofSignature: result.proofSignature,
        snapshot: buildSnapshot(result.freshPayer),
      });
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'BAD_REQUEST:Payment failed.';
      const [code, ...rest] = rawMsg.split(':');
      const msg = rest.length > 0 ? rest.join(':') : rawMsg;
      const status = code === 'NOT_FOUND' ? 404 : code === 'FORBIDDEN' ? 403 : 400;
      res.status(status).json({ error: msg });
    }
  });

  // Persistent SQLite-backed webhook retry worker
  let retryTimer: NodeJS.Timeout | null = null;
  if (!options.disableWorker) {
    retryTimer = setInterval(() => {
      const due = db.claimDueWebhookDeliveries(10);
      for (const delivery of due) {
        void executeWebhookDeliveryAttempt(delivery);
      }
    }, 5000);
    retryTimer.unref();
  }

  if (options.attachVite !== false) {
    if (!IS_PROD) {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true, hmr: false, ws: false },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(process.cwd(), 'dist');
      if (fs.existsSync(distDir)) {
        app.use(express.static(distDir));
        app.get('*', (_req, res) => {
          res.sendFile(path.join(distDir, 'index.html'));
        });
      }
    }
  }

  return {
    app,
    db,
    close: () => {
      if (retryTimer) clearInterval(retryTimer);
      try {
        db.sqlite.close();
      } catch {
        // ignore double close
      }
    },
  };
}

const isMainEntry =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  createServerApp().then(({ app }) => {
    app.listen(PORT, HOST, () => {
      console.log(`Anbarr Pay running at http://${HOST}:${PORT}`);
    });
  });
}
