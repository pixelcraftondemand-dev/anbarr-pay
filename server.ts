import crypto from 'node:crypto';
import { MonimeRail, monimeConfigFromEnv, verifyMonimeSignature, type MobileMoneyRail } from './server/monime.ts';
import { accountPhone, createMobileMoney, MobileMoneyError, publicMovement } from './server/mobileMoney.ts';
import { createMerchantPayouts, PayoutError, publicPayout, type MerchantPayouts } from './server/merchantPayouts.ts';
import { createWalletLinks, WalletLinkError } from './server/walletLinks.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  AnbarrDatabase,
  fromMinor,
  isClosedAccount,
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
} from './server/db.ts';
import { ACCOUNT_HELD_MESSAGE, accountIsHeld, createAdminRouter, isAdminAccount } from './server/admin.ts';
import { payOutRefundHolds, refundHoldSummary } from './server/refundHold.ts';
import { runQuickJobs } from './server/backgroundJobs.ts';
import { REFUND_HOLD_DAYS } from './src/lib/refundHold.ts';
import { createFundraiserRouter, fundraiserAdmin, fundraiserIdFrom } from './server/fundraisers.ts';
import { createBankCards } from './server/bankCards.ts';
import { checkCardHold } from './server/cardHold.ts';
import { createLoans, loanAdmin } from './server/loans.ts';
import { createOsusu } from './server/osusu.ts';
import { loadIndexTemplate, renderFundraiserHtml } from './server/fundraiserShare.ts';
import { createEmbeddedCheckout, embedAncestors, embedFrameHeaders, EmbedError } from './server/embeddedCheckout.ts';
import { decideIdCheck, getIdCheck, readIdCheckDetails, saveIdCheck, toSubmissionSummary } from './server/idChecks.ts';
import { createGuard, looksHostile, type Observed, type Queryable } from './server/guard.ts';
import {
  attachStagedMedia,
  checkImageSize,
  checkStagedSet,
  decodeDataUrl,
  issueChallenge,
  KYC_MEDIA_KINDS,
  listStagedMedia,
  mediaKey,
  photoCaptureEnabled,
  purgeKycMedia,
  readChallenge,
  readJpeg,
  SELFIE_KIND,
  stageImage,
  type KycMediaKind,
} from './server/kycMedia.ts';
import {
  createDiditSession,
  customerDeclineReason,
  diditConfig,
  evaluateDecision,
  getProviderSession,
  latestProviderSession,
  recordProviderResult,
  saveProviderSession,
  verifyDiditSignature,
} from './server/kycProvider.ts';
import { deleteAccount, findDeletionBlockers } from './server/accountDeletion.ts';
import { createIdempotencyMiddleware } from './server/idempotency.ts';
import {
  KYC_TIER_LIMITS,
  checkWalletBalanceCap,
  validateKycAndEnforceDailyLimit,
  validateKycUpgradeSubmission,
} from './server/kyc.ts';
import {
  dispatchExternalPayoutRail,
  dispatchPinResetOtp,
  generateUtilityToken,
  generateVirtualCardPanDetails,
  otpChannels,
  sendSecurityAlert,
} from './server/rails.ts';
import {
  createRateLimiter,
  extractClientIp,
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
} from './server/security.ts';
import { getOrCreateFirebaseUser } from './src/db/users.ts';
import { googleSignInAllowedOn, verifyFirebaseIdToken } from './src/lib/firebaseToken.ts';

const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<void> | void) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const SCA_TTL_MS = 120 * 1000;
const RESERVE_BPS = 1500; // 15% of settled gateway checkouts held for refunds; see server/refundHold.ts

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
  'payout.completed',
  'payout.failed',
  'webhook.test',
]);
/** Sent to a key's own webhook even if its endpoint was set up before these events existed. */
const KEY_WEBHOOK_EVENTS: Set<WebhookEventType> = new Set(['payout.completed', 'payout.failed']);
const WEBHOOK_RETRY_DELAYS_MS = [5_000, 30_000, 120_000] as const;

export interface AppServerOptions {
  db?: AnbarrDatabase;
  /** Mobile-money rail. Omitted: Monime from MONIME_* env vars, or none. Null: none. */
  mobileMoneyRail?: MobileMoneyRail | null;
  /** Where monitoring and the admin console keep their data. Omitted with a custom db: both are off. */
  monitorStore?: Queryable | null;
  isProd?: boolean;
  attachVite?: boolean;
  disableWorker?: boolean;
  /** For tests: the day an Osusu or a loan thinks it is (YYYY-MM-DD). */
  osusuToday?: () => string;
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
  // 1% with no cap, matching Orange Money Sierra Leone's cash-out tariff (and below Afrimoney's).
  return roundMoney(amount * 0.01);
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

/**
 * Inside the Android app the phone names the app's signing key as the origin, not the website.
 * One entry per certificate in public/.well-known/assetlinks.json, as unpadded base64url SHA-256.
 */
const APP_RP_ID = 'anbarrpay.com';
const APP_ORIGINS = new Set(['android:apk-key-hash:_a-nB3yNNT3d2Ft73rl2rVN5NkBTLXBkSGPJHX8Ry24']);

export function isAllowedWebAuthnOrigin(origin: string, rpId: string): boolean {
  if (APP_ORIGINS.has(origin)) return rpId === APP_RP_ID;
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
    // Every card issued so far is a virtual Leone card for online use.
    cardKind: 'virtual',
    currency: 'SLE',
    tier: 'virtual_sle',
    network: 'VISA',
    deliveryStatus: 'active',
    allowOnline: true,
    allowAtm: false,
    allowPos: false,
    allowInternational: true,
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
    approvalDeclined: s.status === 'open' && Boolean(s.approvalDeclined),
    // DealGuard: the shop is paid only after the buyer receives the order.
    escrow: Boolean(s.escrow),
  };
}

/** What the buyer's app shows for a shop's "approve this payment" request. */
function toShopApproval(s: StoredCheckoutSession) {
  return {
    sessionId: s.id,
    merchantName: s.merchantName,
    title: s.title,
    reference: s.reference,
    amount: s.amount,
    requestedAt: s.approvalRequestedAt,
    expiresAt: s.expiresAt,
    escrow: Boolean(s.escrow),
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
    paidVia: s.paidVia ?? null,
    escrow: Boolean(s.escrow),
    escrowStatus: s.escrowStatus ?? null,
    refundedAmount: s.refundedAmount || 0,
  };
}

class AccountHeldError extends Error {}

/** Keeps a Vercel instance awake until background work is done; elsewhere the process stays up anyway. */
function keepAlive(work: Promise<unknown>): void {
  const context = (globalThis as Record<symbol, any>)[Symbol.for('@vercel/request-context')]?.get?.();
  context?.waitUntil?.(work);
}

export async function createServerApp(options: AppServerOptions = {}) {
  const IS_PROD = options.isProd ?? process.env.NODE_ENV === 'production';
  // Free practice top-ups must never exist next to a live rail: they could be cashed out as real money.
  const sandboxDepositsAllowed = () =>
    !mobileMoneyRail?.live && (!IS_PROD || process.env.ALLOW_SANDBOX_DEPOSITS === 'true');

  const db = options.db ?? new AnbarrDatabase();
  let monitorStore: Queryable | null = options.monitorStore ?? null;
  // The real database gets the additive mobile-money / DealGuard schema before traffic.
  if (!options.db) {
    const { pool } = await import('./src/db/index.ts');
    const { ensureMobileMoneySchema } = await import('./server/migrations.ts');
    await ensureMobileMoneySchema(pool);
    const { ensureGuardSchema } = await import('./server/guard.ts');
    if (options.monitorStore === undefined && (await ensureGuardSchema(pool))) monitorStore = pool;
  }
  const guard = monitorStore
    ? createGuard({
        db: monitorStore,
        perPaymentMax: (tier) => KYC_TIER_LIMITS[tier === 'verified' ? 'verified' : 'standard'].perTransactionMax,
        notify: sendSecurityAlert,
      })
    : null;
  const assertNotHeld = async (userId: string) => {
    if (monitorStore && (await accountIsHeld(monitorStore, userId))) throw new AccountHeldError(ACCOUNT_HELD_MESSAGE);
  };

  const app = express();
  // Trust loopback & private reverse-proxy hops (Cloud Run / Nginx) so req.ip uses the rightmost untrusted client IP and cannot be trivially spoofed
  app.set('trust proxy', ['loopback', 'linklocal', 'uniquelocal']);
  // ID photos and the ID provider's results are larger than other requests; only these two paths
  // take more than 100 KB. (A body read here is not read again by the parser below.)
  app.use('/api/me/kyc/photos', express.json({ limit: '2mb' }));
  app.use('/api/webhooks/kyc', express.json({ limit: '1mb' }));
  // Signed webhooks are verified over the exact bytes received, so keep them.
  app.use(express.json({
    limit: '100kb',
    verify: (req, _res, buf) => {
      (req as unknown as { rawBody?: string }).rawBody = buf.toString('utf8');
    },
  }));

  // A connection the guard shut out gets a plain refusal. Payment-provider callbacks and the
  // admin console are never refused, so money keeps arriving and an admin can always let it back in.
  if (guard) {
    app.use('/api', (req, res, next) => {
      if (/^\/(webhooks|admin)(\/|$)/.test(req.path)) return next();
      guard
        .blockedUntil(extractClientIp(req))
        .then((until) => (until > Date.now() ? void res.status(403).json({ error: 'Please try again later.' }) : next()))
        .catch(() => next());
    });
  }

  // Every API request is looked at once it has been answered, so customers never wait for it.
  const requestEvents = new AsyncLocalStorage<Observed['events']>();
  if (guard) {
    app.use('/api', (req, res, next) => {
      const events: Observed['events'] = [];
      const path = req.originalUrl.split('?')[0];
      const identifier = req.body?.identifier;
      const hostileInput = looksHostile(req.originalUrl, req.body);
      keepAlive(
        new Promise<void>((resolve) => {
          let seen = false;
          const reviewOnce = () => {
            if (seen) return;
            seen = true;
            // An admin opening a record that is gone is not an intruder.
            if (res.locals.consoleOpen) return resolve();
            guard
              .review({
                ip: extractClientIp(req),
                method: req.method,
                path,
                status: res.statusCode,
                userId: (res.locals.user as StoredUser | undefined)?.id,
                events,
                identifier: typeof identifier === 'string' ? identifier.trim().toLowerCase() : undefined,
                secretKey: String(req.headers.authorization || '').startsWith('Bearer sk_anbarr_'),
                hostileInput,
              })
              .then(resolve, resolve);
          };
          res.once('finish', reviewOnce);
          res.once('close', reviewOnce);
        }),
      );
      requestEvents.run(events, next);
    });
  }

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    // Account and money replies must never be kept by a browser or a shared cache.
    // A public route that is safe to cache sets its own Cache-Control after this.
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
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
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key');
      res.setHeader('Access-Control-Expose-Headers', 'Idempotency-Key, Idempotency-Replayed, Retry-After');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const globalApiLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 300,
    bucket: 'api:global',
    skip: (req) => req.path === '/health',
    message: 'Too many API requests. Please slow down and try again shortly.',
  });
  app.use('/api', globalApiLimiter);

  const registerLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    bucket: 'auth:register',
    message: 'Too many account registration attempts. Please wait before trying again.',
  });
  const unlockProfileLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 15,
    bucket: 'auth:unlock-profile',
    message: 'Too many profile lookup attempts. Wait a few minutes and try again.',
  });
  const loginLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 20,
    bucket: 'auth:login',
    message: 'Too many sign-in attempts. Wait a few minutes and try again.',
  });
  const pinLoginLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 20,
    bucket: 'auth:login-pin',
    message: 'Too many PIN sign-in attempts. Wait a few minutes and try again.',
  });
  const pinVerifyLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 25,
    bucket: 'auth:pin-verify',
    message: 'Too many PIN verification attempts. Wait a few minutes and try again.',
  });
  const kycPhotoLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 40,
    bucket: 'kyc:photos',
    message: 'Too many photos sent. Wait a few minutes and try again.',
  });
  const scaLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    bucket: 'auth:sca',
    message: 'Too many security verification attempts. Wait a few minutes and try again.',
  });
  const biometricAuthLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 25,
    bucket: 'auth:biometric-login',
    message: 'Too many biometric sign-in attempts. Try your PIN or wait a few minutes.',
  });
  const biometricEnrollLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 25,
    bucket: 'auth:biometric-enroll',
    message: 'Too many biometric enrollment attempts. Wait a few minutes and try again.',
  });
  const otpRequestLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 6,
    bucket: 'auth:otp-request',
    message: 'Too many verification code requests. Please wait before trying again.',
  });
  const otpVerifyLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    bucket: 'auth:otp-verify',
    message: 'Too many verification code attempts. Please wait before trying again.',
  });
  // Embedded checkout (server/embeddedCheckout.ts). These are per server instance; the hard caps
  // on codes per checkout and per phone or email live in the database.
  const embedIdentifyLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    bucket: 'embed:identify',
    message: 'Too many code requests from this device. Wait a few minutes and try again.',
  });
  const embedVerifyLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 20,
    bucket: 'embed:verify',
    message: 'Too many tries from this device. Wait a few minutes and try again.',
  });
  const embedPayLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 20,
    bucket: 'embed:pay',
    message: 'Too many tries from this device. Wait a few minutes and try again.',
  });
  // Starting a top-up makes a mobile-money code, so it gets its own, tighter limit. Checking on one
  // (every few seconds while the buyer dials) goes through embedTopUpStatusLimiter.
  const embedTopUpLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 8,
    bucket: 'embed:top-up',
    message: 'Too many top-up requests from this device. Wait a few minutes and try again.',
  });
  const embedTopUpStatusLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 400,
    bucket: 'embed:top-up-status',
    message: 'Too many checks from this device. Wait a few minutes and try again.',
  });
  const publicLookupLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    bucket: 'public:lookup',
    message: 'Too many lookup requests. Wait a moment and try again.',
  });
  // The checkout page asks every few seconds whether the buyer approved in the app.
  const checkoutPollLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 400,
    bucket: 'gateway:poll',
    message: 'Too many checks. Wait a moment and try again.',
  });
  const approvalRequestLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    bucket: 'gateway:approval-request',
    message: 'Too many requests. Wait a few minutes and try again.',
  });
  const directoryLimiter = createRateLimiter({
    windowMs: 5 * 60 * 1000,
    max: 60,
    bucket: 'api:directory',
    message: 'Too many directory searches. Slow down and try again.',
  });
  const gatewaySessionCreateLimiter = createRateLimiter({
    windowMs: 5 * 60 * 1000,
    max: 60,
    bucket: 'gateway:session-create',
    message: 'Too many checkout session requests. Please retry shortly.',
  });
  const walletSensitiveLimiter = createRateLimiter({
    windowMs: 5 * 60 * 1000,
    max: 40,
    bucket: 'wallet:sensitive',
    message: 'Too many high-risk wallet requests. Please wait a moment.',
  });
  const inboundWebhookLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 120,
    bucket: 'webhooks:inbound',
    message: 'Inbound webhook rate limit exceeded.',
  });
  const apiV1Limiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 120,
    bucket: 'api:v1',
    message: 'API rate limit exceeded. Slow down requests and retry with Idempotency-Key.',
  });

  const idemp = (scope: string, required = false) =>
    createIdempotencyMiddleware(db, { scope, required });

  function requireInboundRailSignature(req: Request, res: Response, next: NextFunction): void {
    const secret = process.env.PAYOUT_RAIL_SECRET?.trim();
    if (!secret) {
      res.status(503).json({ error: 'Service unavailable.' });
      return;
    }
    const sigHeader = sanitizeText(req.headers['x-anbarr-rail-signature'], 128);
    const rawBody = JSON.stringify(req.body ?? {});
    const expected = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
    const a = Buffer.from(sigHeader, 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length === 0 || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(401).json({ error: 'Not authorised.' });
      return;
    }
    next();
  }

  const inboundFundingIdempotency = createIdempotencyMiddleware(db, {
    scope: 'inbound:funding',
    required: true,
    resolveActor: () => 'rail',
  });

  const gatewayCreateIdempotency = createIdempotencyMiddleware(db, {
    scope: 'gateway:session:create',
    resolveActor: async (req) => {
      const authHeader = req.headers.authorization;
      const bearerToken = authHeader?.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : '';
      if (bearerToken.startsWith('sk_anbarr_')) {
        const allKeys = await db.getAllActiveKeys();
        const key = allKeys.find((k) => verifySha256TimingSafe(bearerToken, k.secretKeyHash));
        return key ? `merchant:${key.ownerId}` : null;
      }
      const publicKeyInput = sanitizeText(req.body?.publicKey, 80);
      if (publicKeyInput) {
        const found = await db.getKeyByPublicKey(publicKeyInput, true);
        if (!found) return null;
        const sessionUser = await getSessionUser(req);
        const isKeyOwner = Boolean(sessionUser && sessionUser.id === found.ownerId);
        const rawParentOrigin = sanitizeText(req.body?.parentOrigin, 160);
        const reqOrigin = req.get('origin') || rawParentOrigin;
        if (!isKeyOwner && !isOriginAllowed(reqOrigin, found.allowedOrigins)) {
          return null;
        }
        return `pub:${found.ownerId}:${found.id}`;
      }
      return null;
    },
  });

  async function recordSecurityEvent(
    userId: string,
    eventType: StoredSecurityEvent['eventType'],
    method: StoredSecurityEvent['method'],
    outcome: StoredSecurityEvent['outcome'],
    detail: string,
  ): Promise<void> {
    requestEvents.getStore()?.push({ userId, type: eventType, outcome, detail });
    await db.insertSecurityEvent({
      id: newId('SEC'),
      userId,
      eventType,
      method,
      outcome,
      detail,
      createdAt: new Date().toISOString(),
    });
  }

  async function createSession(userId: string): Promise<string> {
    await assertNotHeld(userId);
    const rawToken = crypto.randomBytes(32).toString('hex');
    await db.saveSession(hashSha256(rawToken), userId, Date.now() + SESSION_TTL_MS);
    return rawToken;
  }

  async function getSessionUser(req: Request): Promise<StoredUser | null> {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token || token.startsWith('sk_anbarr_')) return null;

    const userId = await db.getSessionUserId(token);
    if (userId) {
      return await db.getUserById(userId);
    }

    // Fallback: verify Firebase ID token JWT if provided directly
    if (token.split('.').length === 3) {
      try {
        const decoded = await verifyFirebaseIdToken(token);
        if (decoded?.uid) {
          const found = await db.getUserByUid(decoded.uid);
          if (found) await assertNotHeld(found.id);
          return found;
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  const requireAuth = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const user = await getSessionUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }
    res.locals.user = user;
    next();
  });

  const requireSecretApiKey = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
    if (!token || !token.startsWith('sk_anbarr_')) {
      res.status(401).json({ error: 'Valid secret API key (Authorization: Bearer sk_anbarr_...) required.' });
      return;
    }
    const activeKeys = await db.getAllActiveKeys();
    const key = activeKeys.find((k) => verifySha256TimingSafe(token, k.secretKeyHash));
    if (!key) {
      res.status(401).json({ error: 'Invalid or revoked secret API key.' });
      return;
    }
    const merchant = await db.getUserById(key.ownerId);
    if (!merchant) {
      res.status(401).json({ error: 'Merchant account unavailable.' });
      return;
    }
    await assertNotHeld(merchant.id);
    key.lastUsedAt = new Date().toISOString();
    await db.updateMerchantKey(key);
    res.locals.merchantKey = key;
    res.locals.merchantUser = merchant;
    next();
  });

  async function toPublicProfile(user: StoredUser) {
    const [escrowHeldBalance, dailyOutflowUsed] = await Promise.all([
      db.getUserEscrowHeldBalance(user.id),
      db.getUserDailyOutflow(user.id),
    ]);
    const tier = user.kycTier || 'standard';
    const baseLimits = KYC_TIER_LIMITS[tier];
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
      sandboxDepositsAllowed: sandboxDepositsAllowed(),
      createdAt: user.createdAt,
      ...(guard && isAdminAccount(user) ? { admin: true } : {}),
    };
  }

  /** The customer's own ID check, for the screens that show "being checked" / approved / declined. */
  async function idCheckSummary(userId: string) {
    if (!monitorStore) return null;
    try {
      return toSubmissionSummary(await getIdCheck(monitorStore, userId));
    } catch (err) {
      console.error('[kyc] ID check could not be read:', err instanceof Error ? err.message : err);
      return null;
    }
  }

  async function buildSnapshot(user: StoredUser) {
    const freshUser = (await db.getUserById(user.id)) ?? user;
    const [
      publicUser,
      txPage,
      ordersList,
      paymentRequestsList,
      cardsList,
      recipientsList,
      metersList,
    ] = await Promise.all([
      toPublicProfile(freshUser),
      db.getUserTransactions(freshUser.id, { limit: 15, offset: 0 }),
      db.getUserOrders(freshUser.id),
      db.getUserPaymentRequests(freshUser.id),
      db.getUserCards(freshUser.id),
      db.getUserRecipients(freshUser.id),
      db.getUserMeters(freshUser.id),
    ]);
    return {
      user: publicUser,
      refundHold: await refundHoldSummary(db, freshUser),
      kycSubmission: await idCheckSummary(freshUser.id),
      // The app reads this on several screens; it stays empty until linked banks are built.
      linkedBankAccounts: [],
      transactions: txPage.transactions,
      totalTransactions: txPage.total,
      orders: ordersList,
      paymentRequests: paymentRequestsList,
      cards: cardsList.map(toPublicCard),
      recipients: recipientsList,
      meters: metersList,
    };
  }

  async function checkOutflowLimits(
    user: StoredUser,
    totalOutflowAmount: number,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const res = await validateKycAndEnforceDailyLimit(db, user, totalOutflowAmount);
    if (res.ok === false) {
      return { ok: false, error: res.error };
    }
    // Money added from a card waits a few days before it can leave the wallet (server/cardHold.ts).
    const hold = await checkCardHold(db, user, totalOutflowAmount);
    if (hold.ok === false) return hold;
    return { ok: true };
  }

  function checkBalanceCap(
    user: StoredUser,
    incomingAmount: number,
  ): { ok: true } | { ok: false; error: string } {
    const res = checkWalletBalanceCap(user, incomingAmount);
    if (res.ok === false) {
      return { ok: false, error: res.error };
    }
    return { ok: true };
  }

  async function verifyUserPinWithLockout(
    user: StoredUser,
    pin: string,
  ): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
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
      await db.updateUserSecurityState(user);
      return { ok: true };
    }

    user.failedPinAttempts += 1;
    user.totalFailedPinAttempts += 1;

    if (user.totalFailedPinAttempts >= MAX_TOTAL_PIN_ATTEMPTS) {
      user.pinLockedUntil = undefined;
      await recordSecurityEvent(user.id, 'pin_locked', 'pin', 'blocked', 'Account locked after 10 wrong PIN attempts');
      await db.updateUserSecurityState(user);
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
      await recordSecurityEvent(
        user.id,
        'pin_locked',
        'pin',
        'blocked',
        `PIN temporarily locked for ${Math.round(lockMs / 1000)}s after repeated failures`,
      );
      await db.updateUserSecurityState(user);
      const secs = Math.ceil(lockMs / 1000);
      return { ok: false, status: 423, error: `Too many failed attempts. Try again in ${secs}s.` };
    }

    const attemptsLeft = MAX_PIN_ATTEMPTS_PER_ROUND - user.failedPinAttempts;
    await recordSecurityEvent(user.id, 'login_failed', 'pin', 'failure', `Incorrect PIN entered (${attemptsLeft} attempts left)`);
    await db.updateUserSecurityState(user);
    return {
      ok: false,
      status: 401,
      error: `Incorrect PIN. ${attemptsLeft} ${attemptsLeft === 1 ? 'attempt' : 'attempts'} left.`,
    };
  }

  async function verifyBiometricAssertionForUser(
    user: StoredUser,
    payload: {
      challengeId: string;
      credentialId: string;
      clientDataJSON: string;
      authenticatorData: string;
      signature: string;
    },
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const record = await db.consumeWebAuthnChallenge(payload.challengeId);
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
        return { ok: false, error: 'We could not confirm your fingerprint. Use your PIN instead.' };
      }

      const validSig = verifyWebAuthnAssertionSignature(
        cred.publicKeySpki,
        payload.authenticatorData,
        payload.clientDataJSON,
        payload.signature,
      );
      if (!validSig) {
        return { ok: false, error: 'We could not confirm your fingerprint. Use your PIN instead.' };
      }

      cred.counter = nextCounter;
      await db.updateUserSecurityState(user);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Unable to parse biometric assertion.' };
    }
  }

  async function consumeAndVerifySca(
    userId: string,
    rawToken: string,
    expectedAction: string,
    expectedTarget: string,
    expectedAmountMinor: number,
  ): Promise<{ ok: true; method: 'pin' | 'biometric' } | { ok: false; error: string }> {
    if (!rawToken) {
      return { ok: false, error: 'Strong Customer Authentication (PIN or fingerprint) is required.' };
    }
    const rec = await db.consumeScaAuthorization(rawToken);
    if (
      !rec ||
      rec.userId !== userId ||
      rec.action !== expectedAction ||
      rec.target !== expectedTarget ||
      rec.amountMinor !== expectedAmountMinor
    ) {
      await recordSecurityEvent(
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
    const endpoint = delivery.endpointId === 'KEY-WEBHOOK' ? null : await db.getWebhookById(delivery.endpointId);
    if (delivery.endpointId !== 'KEY-WEBHOOK' && !endpoint) {
      delivery.status = 'failed';
      delivery.errorMessage = 'Webhook endpoint was deleted.';
      delivery.nextRetryAt = undefined;
      delivery.lockedUntil = undefined;
      await db.updateDelivery(delivery);
      return;
    }

    const activeKeys = endpoint ? [] : await db.getActiveKeysForUser(delivery.ownerId);
    const secret =
      endpoint?.secret ||
      activeKeys.find((k) => k.webhookUrl === delivery.endpointUrl)?.webhookSecret ||
      '';

    if (!secret) {
      delivery.status = 'failed';
      delivery.errorMessage = 'Webhook signing secret unavailable.';
      delivery.nextRetryAt = undefined;
      delivery.lockedUntil = undefined;
      await db.updateDelivery(delivery);
      return;
    }

    const timestampSec = Math.floor(Date.now() / 1000);
    const signatureHeader = signWebhookHeader(timestampSec, delivery.payloadJson, secret);
    const startedAt = Date.now();
    delivery.attemptCount += 1;

    if (endpoint?.mode === 'sandbox_inbox' || delivery.endpointUrl === 'sandbox://inbox') {
      const sigValid = verifyWebhookSignatureHeader(delivery.payloadJson, signatureHeader, secret);
      await db.insertSandboxInboxMessage({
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
        await db.updateWebhookEndpoint(endpoint);
      }
      await db.updateDelivery(delivery);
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
        await db.updateWebhookEndpoint(endpoint);
      }

      if (response.status >= 200 && response.status < 300) {
        delivery.status = 'delivered';
        delivery.errorMessage = undefined;
        delivery.nextRetryAt = undefined;
        delivery.deliveredAt = new Date().toISOString();
        await db.updateDelivery(delivery);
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
    await db.updateDelivery(delivery);
  }

  async function dispatchMerchantWebhookEvent(
    ownerId: string,
    eventType: WebhookEventType,
    data: Record<string, unknown>,
    sessionId?: string,
    specificEndpointId?: string,
  ): Promise<StoredWebhookDelivery[]> {
    const createdAt = new Date().toISOString();
    const eventId = newId('EVT');
    const payloadJson = JSON.stringify({
      id: eventId,
      type: eventType,
      createdAt,
      data,
    });

    const allEndpoints = await db.getWebhooksForUser(ownerId);
    const activeKeys = specificEndpointId ? [] : await db.getActiveKeysForUser(ownerId);
    const keyUrls = new Set(activeKeys.map((k) => k.webhookUrl).filter(Boolean));
    const endpoints = allEndpoints.filter(
      (ep) => ep.active && (specificEndpointId
        ? ep.id === specificEndpointId
        : ep.events.includes(eventType) || (KEY_WEBHOOK_EVENTS.has(eventType) && keyUrls.has(ep.url))),
    );

    const extraUrls = new Set<string>();
    if (!specificEndpointId) {
      for (const k of activeKeys) {
        if (k.webhookUrl && !endpoints.some((ep) => ep.url === k.webhookUrl)) {
          extraUrls.add(k.webhookUrl);
        }
      }
    }

    // The first try follows at once; this time only counts if the server stops before it is made.
    const ifFirstTryIsLost = new Date(Date.now() + 60_000).toISOString();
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
        nextRetryAt: ifFirstTryIsLost,
        payloadJson,
        createdAt,
      };
      await db.insertDelivery(d);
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
        nextRetryAt: ifFirstTryIsLost,
        payloadJson,
        createdAt,
      };
      await db.insertDelivery(d);
      deliveries.push(d);
    }

    // A shop hears about a payment only through these, so the instance stays up until they are out.
    keepAlive(
      Promise.all(
        deliveries.map((d) =>
          executeWebhookDeliveryAttempt(d).catch((e) => console.error('Webhook delivery attempt error:', e)),
        ),
      ),
    );
    return deliveries;
  }

  async function createCheckoutSessionRecord(params: {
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
    escrow?: boolean;
  }): Promise<StoredCheckoutSession> {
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
      escrow: Boolean(params.escrow),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMinutes * 60 * 1000).toISOString(),
    };
    await db.insertCheckoutSession(sessionRecord);
    await dispatchMerchantWebhookEvent(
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

  /**
   * Closes an unpaid checkout under the same row lock a payment takes, so closing can never
   * overwrite a payment that lands at the same moment. Returns the session as it now stands:
   * the caller sees `paid` when the payment won. With `onlyIfLate` a checkout that still has
   * time left is returned untouched.
   */
  async function closeOpenSession(sessionId: string, onlyIfLate = false): Promise<{ session: StoredCheckoutSession | null; closed: boolean }> {
    const result = await db.runInTransaction(async () => {
      const current = await db.getCheckoutSessionById(sessionId, { forUpdate: true });
      if (!current || current.status !== 'open' || (onlyIfLate && Date.now() <= Date.parse(current.expiresAt))) {
        return { session: current, closed: false };
      }
      current.status = 'expired';
      await db.updateCheckoutSession(current);
      return { session: current, closed: true };
    });
    if (result.closed && result.session) {
      await dispatchMerchantWebhookEvent(
        result.session.merchantId,
        'checkout.session.expired',
        { sessionId: result.session.id, reference: result.session.reference || null },
        result.session.id,
      );
    }
    return result;
  }

  async function executeGatewayRefund(
    sessionId: string,
    merchantId: string,
    requestedAmount?: number | null,
    reason?: string,
  ): Promise<
    | { ok: true; refundAmount: number; merchantTx: StoredTransaction; session: StoredCheckoutSession; merchant: StoredUser }
    | { ok: false; status: number; error: string }
  > {
    const res = await db.runInTransaction(async () => {
      const sessionRecord = await db.getCheckoutSessionById(sessionId, { forUpdate: true });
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

      const paidByPhone = sessionRecord.paidVia === 'mobile_money';
      const lockIds = sessionRecord.payerId && !paidByPhone ? [merchantId, sessionRecord.payerId] : [merchantId];
      const lockedUsers = await db.getUsersByIdsForUpdate(lockIds);
      const merchant = lockedUsers.get(merchantId);
      const payer = sessionRecord.payerId && !paidByPhone ? lockedUsers.get(sessionRecord.payerId) : null;
      if (!merchant || (!payer && !paidByPhone)) {
        return { ok: false as const, status: 404, error: 'Merchant or original payer wallet unavailable.' };
      }
      if (paidByPhone && !mobileMoney.available()) {
        return { ok: false as const, status: 503, error: 'Mobile money is not connected, so this refund cannot be paid out yet.' };
      }
      if (paidByPhone && (!sessionRecord.payerPhone || !sessionRecord.payerNetwork)) {
        return { ok: false as const, status: 409, error: 'The phone that paid is not on record, so this refund cannot be paid out. Contact Anbarr Pay support.' };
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
      if (payer) payer.balance = fromMinor(toMinor(payer.balance) + refundMinor);
      const payerName = payer ? payer.name : 'Mobile-money payer';
      const payerHandleText = payer ? '@' + payer.handle : (sessionRecord.payerPhone ?? 'mobile money');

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
        counterpartyName: payerName,
        counterpartyHandle: payer ? '@' + payer.handle : undefined,
        note: `Refund · ${sessionRecord.title} (${cleanReason})`,
        orderId: sessionRecord.id,
        createdAt: nowIso,
        balanceAfter: merchant.balance,
      };

      const payerTx: StoredTransaction | null = payer ? {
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
      } : null;

      sessionRecord.reservedAmount = fromMinor(sessionReserveMinor - fromReserveMinor);
      sessionRecord.refundedAmount = fromMinor(alreadyRefundedMinor + refundMinor);
      if (toMinor(sessionRecord.refundedAmount) >= totalMinor) {
        sessionRecord.status = 'refunded';
        if (sessionRecord.escrow && sessionRecord.escrowStatus === 'held') sessionRecord.escrowStatus = 'refunded';
      }
      sessionRecord.refundedAt = nowIso;

      await db.updateUser(merchant);
      if (payer) await db.updateUser(payer);
      await db.updateCheckoutSession(sessionRecord);
      await db.insertTransaction(merchantTx);
      if (payerTx) await db.insertTransaction(payerTx);
      // A phone payment is paid back by a Monime payout. It is written here, with the refund, so
      // the money cannot leave the shop without a payout on record; it is sent after the commit.
      const refundPayout = paidByPhone
        ? await mobileMoney.queueRefundPayout({
          merchantId: merchant.id,
          sessionId: sessionRecord.id,
          phone: sessionRecord.payerPhone!,
          network: sessionRecord.payerNetwork!,
          amount: refundAmount,
          refundRef: merchantTx.id,
        })
        : null;
      await recordSecurityEvent(
        merchant.id,
        'gateway_refund',
        'gateway',
        'success',
        `Refunded SLE ${refundAmount} on ${sessionRecord.id} to ${payerHandleText}`,
      );

      return {
        ok: true as const,
        refundAmount,
        merchantTx,
        session: sessionRecord,
        merchant,
        payerHandle: payerHandleText,
        cleanReason,
        nowIso,
        refundPayout,
      };
    });

    if (res.ok === false) return res;

    // The refund is committed from here on, so nothing below may turn it into an error: an error
    // would free the request's idempotency key and let a retry refund a second time.
    if (res.refundPayout) await mobileMoney.sendRefundPayout(res.refundPayout);

    await dispatchMerchantWebhookEvent(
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
    ).catch((err) => console.error(`[refund] ${res.session.id} refunded, but its webhook could not be queued:`, err));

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

  // What the login page may offer here, so it never shows a button that cannot work.
  app.get('/api/auth/options', asyncHandler(async (req, res) => {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    res.json({
      codes: otpChannels(IS_PROD),
      google: await googleSignInAllowedOn(host.replace(/:\d+$/, '')),
      mobileMoney: mobileMoneyOpenToAll(),
    });
  }));

  app.post('/api/auth/register', registerLimiter, asyncHandler(async (req, res) => {
    // Once email codes can be delivered, a live account needs a proven email address.
    if (IS_PROD && otpChannels(IS_PROD).email) {
      res.status(403).json({ error: 'Confirm your email with a code to create an account. Refresh the page and try again.' });
      return;
    }
    const name = sanitizeText(req.body?.name, 80);
    const handle = normalizeHandle(req.body?.handle);
    const email = sanitizeText(req.body?.email, 120).toLowerCase();
    const rawPhone = sanitizeText(req.body?.phone, 32);
    const phone = rawPhone ? accountPhone(rawPhone) : '';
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
    if (phone === null) {
      res.status(400).json({ error: 'Enter a valid phone number, e.g. 076 123456.' });
      return;
    }
    if (phone && (await db.getUserByPhone(phone))) {
      res.status(409).json({ error: 'An account with this phone number already exists. Sign in instead.' });
      return;
    }

    if (await db.isHandleRetired(handle)) {
      res.status(409).json({ error: 'That @handle is already registered.' });
      return;
    }
    const existing = await db.findUserByHandleOrEmailExact(handle, email);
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

    await db.insertUser(user);
    await recordSecurityEvent(user.id, 'login_success', 'password', 'success', 'Account created and initial session issued');
    const token = await createSession(user.id);
    res.status(201).json({ token, snapshot: await buildSnapshot(user) });
  }));

  function parseAuthContact(raw: unknown): {
    channel: 'email' | 'phone';
    normalized: string;
    masked: string;
  } | null {
    const clean = sanitizeText(raw, 120);
    if (!clean) return null;
    if (clean.includes('@')) {
      const email = clean.toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
      return {
        channel: 'email',
        normalized: email,
        masked: email.replace(/(^.).+(@.+)$/, '$1***$2'),
      };
    }
    if (!/^[+\d\s().-]{7,24}$/.test(clean)) return null;
    const normalized = accountPhone(clean);
    if (!normalized) return null;
    return {
      channel: 'phone',
      normalized,
      masked: normalized.replace(/.(?=.{4})/g, '*'),
    };
  }

  app.post('/api/auth/otp/start', otpRequestLimiter, asyncHandler(async (req, res) => {
    const contact = parseAuthContact(req.body?.contact);
    if (!contact) {
      res.status(400).json({ error: 'Enter a valid mobile phone number or email address.' });
      return;
    }

    const existingUser =
      contact.channel === 'email'
        ? await db.getUserByEmailExact(contact.normalized)
        : await db.getUserByPhone(contact.normalized);

    const code = String(crypto.randomInt(100_000, 999_999));
    const otpSalt = crypto.randomBytes(16).toString('hex');
    const otpHash = hashPassword(code, otpSalt);
    const otpKey = `ONB:${contact.channel}:${contact.normalized}`;
    await db.savePinResetOtp(otpKey, otpHash, otpSalt, Date.now() + 10 * 60 * 1000);

    const dispatch = await dispatchPinResetOtp({
      channel: contact.channel,
      destination: contact.normalized,
      code,
      userName: existingUser?.name || 'Anbarr Pay Customer',
      isProd: IS_PROD,
    });

    if (dispatch.ok === false) {
      await db.deletePinResetOtp(otpKey);
      res.json({
        ok: false,
        otpAvailable: false,
        fallbackToPassword: true,
        channel: contact.channel,
        contact: contact.normalized,
        destinationMasked: contact.masked,
        message: dispatch.error,
      });
      return;
    }

    res.json({
      ok: true,
      otpAvailable: true,
      channel: contact.channel,
      contact: contact.normalized,
      destinationMasked: contact.masked,
      ...(dispatch.sentVia ? { sentVia: dispatch.sentVia } : {}),
      ...(dispatch.sandboxCode && !IS_PROD ? { sandboxCode: dispatch.sandboxCode } : {}),
    });
  }));

  /** Checks the emailed or texted code and uses it up. Answers the request itself when it is wrong. */
  async function consumeContactCode(req: Request, res: Response) {
    const contact = parseAuthContact(req.body?.contact);
    const code = sanitizeText(req.body?.code, 12);
    if (!contact || !/^\d{6}$/.test(code)) {
      res.status(400).json({ error: 'Enter the 6-digit verification code.' });
      return null;
    }

    const otpKey = `ONB:${contact.channel}:${contact.normalized}`;
    const record = await db.getPinResetOtp(otpKey);
    if (!record || Date.now() > Number(record.expires_at)) {
      await db.deletePinResetOtp(otpKey);
      res.status(400).json({ error: 'Verification code expired. Request a new code.' });
      return null;
    }
    if (Number(record.attempts) >= 5) {
      await db.deletePinResetOtp(otpKey);
      res.status(429).json({ error: 'Too many invalid codes. Request a new code.' });
      return null;
    }
    if (!verifyPassword(code, record.otp_salt, record.otp_hash)) {
      await db.incrementPinResetOtpAttempts(otpKey);
      res.status(401).json({ error: 'Incorrect verification code. Try again.' });
      return null;
    }
    await db.deletePinResetOtp(otpKey);
    return contact;
  }

  app.post('/api/auth/password-reset', otpVerifyLimiter, asyncHandler(async (req, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }
    const contact = await consumeContactCode(req, res);
    if (!contact) return;

    const found =
      contact.channel === 'email'
        ? await db.getUserByEmailExact(contact.normalized)
        : await db.getUserByPhone(contact.normalized);
    if (!found) {
      res.status(404).json({ error: `No Anbarr Pay account uses that ${contact.channel}. Create one instead.` });
      return;
    }

    const salt = crypto.randomBytes(16).toString('hex');
    await db.resetUserCredentials(found.id, hashPassword(password, salt), salt);
    await db.revokeAllUserSessions(found.id);
    await recordSecurityEvent(found.id, 'login_success', 'password', 'success', 'Password reset with a one-time code');
    const token = await createSession(found.id);
    res.json({ token, snapshot: await buildSnapshot((await db.getUserById(found.id))!) });
  }));

  app.post('/api/auth/otp/verify', otpVerifyLimiter, asyncHandler(async (req, res) => {
    const contact = await consumeContactCode(req, res);
    if (!contact) return;

    const existingUser =
      contact.channel === 'email'
        ? await db.getUserByEmailExact(contact.normalized)
        : await db.getUserByPhone(contact.normalized);

    if (existingUser) {
      existingUser.failedPinAttempts = 0;
      existingUser.totalFailedPinAttempts = 0;
      existingUser.pinLockedUntil = undefined;
      existingUser.pinLockoutTier = 0;
      await db.updateUserSecurityState(existingUser);
      await recordSecurityEvent(
        existingUser.id,
        'login_success',
        contact.channel === 'email' ? 'password' : 'system',
        'success',
        `Signed in via verified ${contact.channel} code`,
      );
      const token = await createSession(existingUser.id);
      res.json({
        status: 'existing_user',
        token,
        snapshot: await buildSnapshot(existingUser),
      });
      return;
    }

    const signupToken = `onb_${crypto.randomBytes(24).toString('hex')}`;
    await db.savePinResetToken(
      signupToken,
      JSON.stringify({ channel: contact.channel, contact: contact.normalized }),
      Date.now() + 15 * 60 * 1000,
    );
    res.json({
      status: 'new_user',
      signupToken,
      channel: contact.channel,
      contact: contact.normalized,
    });
  }));

  app.get('/api/auth/handle-available', publicLookupLimiter, asyncHandler(async (req, res) => {
    const rawHandle = sanitizeText(req.query.handle, 40);
    const handle = normalizeHandle(rawHandle);
    if (handle.length < 3 || handle.length > 24) {
      res.json({
        available: false,
        handle,
        reason: 'Use 3–24 lowercase letters, numbers, or underscores.',
        suggestions: [],
      });
      return;
    }

    const isTaken = async (h: string) =>
      Boolean(await db.findUserByHandleOrEmailExact(h, '')) || (await db.isHandleRetired(h));
    if (!(await isTaken(handle))) {
      res.json({ available: true, handle, suggestions: [] });
      return;
    }

    const candidates = [
      `${handle.slice(0, 22)}2`,
      `${handle.slice(0, 21)}_sl`,
      `${handle.slice(0, 20)}_${crypto.randomInt(10, 99)}`,
    ];
    const suggestions: string[] = [];
    for (const cand of candidates) {
      if (cand.length >= 3 && !(await isTaken(cand))) {
        suggestions.push(cand);
      }
    }
    res.json({
      available: false,
      handle,
      reason: `@${handle} is already claimed.`,
      suggestions,
    });
  }));

  app.post('/api/auth/onboarding/complete', registerLimiter, asyncHandler(async (req, res) => {
    const signupToken = sanitizeText(req.body?.signupToken, 128);
    const name = sanitizeText(req.body?.name, 80);
    const handle = normalizeHandle(req.body?.handle);
    const role = req.body?.role === 'merchant' ? 'merchant' : 'buyer';
    const optionalPassword = typeof req.body?.password === 'string' ? req.body.password : '';
    const rawEmail = sanitizeText(req.body?.email, 120).toLowerCase();
    const suppliedPhone = sanitizeText(req.body?.phone, 32);
    const rawPhone = suppliedPhone ? accountPhone(suppliedPhone) : '';

    if (rawPhone === null) {
      res.status(400).json({ error: 'Enter a valid phone number, e.g. 076 123456.' });
      return;
    }
    if (!signupToken) {
      res.status(401).json({ error: 'Verify your phone or email code before creating your wallet.' });
      return;
    }
    if (name.length < 2) {
      res.status(400).json({ error: 'Full or business name must be at least 2 characters.' });
      return;
    }
    if (handle.length < 3 || handle.length > 24) {
      res.status(400).json({ error: 'Handle must be 3–24 lowercase letters, numbers, or underscores.' });
      return;
    }
    if (optionalPassword && optionalPassword.length < 8) {
      res.status(400).json({ error: 'Optional recovery password must be at least 8 characters.' });
      return;
    }

    try {
      const createdUser = await db.runInTransaction(async () => {
        const consumed = await db.consumePinResetToken(signupToken);
        if (!consumed) {
          throw new Error('UNAUTHORIZED:Verification session expired. Request a new 6-digit code.');
        }

        let verified: { channel: 'email' | 'phone'; contact: string };
        try {
          verified = JSON.parse(consumed.userId) as { channel: 'email' | 'phone'; contact: string };
        } catch {
          throw new Error('UNAUTHORIZED:Invalid verification session. Request a new 6-digit code.');
        }

        const finalEmail = verified.channel === 'email' ? verified.contact : rawEmail;
        const finalPhone = verified.channel === 'phone' ? verified.contact : rawPhone;

        if (!finalEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(finalEmail)) {
          throw new Error('BAD_REQUEST:Enter a valid email address for receipts and account recovery.');
        }

        if (await db.isHandleRetired(handle)) {
          throw new Error('CONFLICT:That @handle is already taken. Choose another one.');
        }
        const existing = await db.findUserByHandleOrEmailExact(handle, finalEmail);
        if (existing) {
          throw new Error(
            existing.handle === handle
              ? 'CONFLICT:That @handle is already taken. Choose another one.'
              : 'CONFLICT:An account with this email already exists.',
          );
        }

        if (finalPhone) {
          const existingPhone = await db.getUserByPhone(finalPhone);
          if (existingPhone) {
            throw new Error('CONFLICT:An account with this phone number already exists.');
          }
        }

        const salt = crypto.randomBytes(16).toString('hex');
        const secretSource = optionalPassword || crypto.randomBytes(32).toString('hex');
        const user: StoredUser = {
          id: newId('USR'),
          name,
          handle,
          email: finalEmail,
          phone: finalPhone,
          role,
          kycTier: 'standard',
          passwordHash: hashPassword(secretSource, salt),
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

        await db.insertUser(user);
        await recordSecurityEvent(
          user.id,
          'login_success',
          verified.channel === 'email' ? 'password' : 'system',
          'success',
          `Account created via ${verified.channel} verification`,
        );
        return user;
      });

      const token = await createSession(createdUser.id);
      res.status(201).json({ token, snapshot: await buildSnapshot(createdUser) });
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'BAD_REQUEST:Unable to create account.';
      const [code, ...rest] = rawMsg.split(':');
      const msg = rest.length > 0 ? rest.join(':') : rawMsg;
      const status = code === 'UNAUTHORIZED' ? 401 : code === 'CONFLICT' ? 409 : 400;
      res.status(status).json({ error: msg });
    }
  }));

  app.post('/api/auth/login', loginLimiter, asyncHandler(async (req, res) => {
    const identifier = sanitizeText(req.body?.identifier, 120).toLowerCase();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!identifier || !password) {
      res.status(400).json({ error: 'Enter your phone, email or @handle, and your password.' });
      return;
    }

    const loginPhone = /[a-z@]/.test(identifier) ? null : accountPhone(identifier);
    const user =
      (await db.getUserByEmailOrHandle(identifier)) ?? (loginPhone ? await db.getUserByPhone(loginPhone) : null);
    if (!user || !verifyPassword(password, user.passwordSalt, user.passwordHash)) {
      if (user) {
        await recordSecurityEvent(user.id, 'login_failed', 'password', 'failure', 'Invalid password sign-in attempt');
      }
      res.status(401).json({ error: 'Those details do not match an account. Check them and try again.' });
      return;
    }

    user.failedPinAttempts = 0;
    user.totalFailedPinAttempts = 0;
    user.pinLockedUntil = undefined;
    user.pinLockoutTier = 0;
    await db.updateUserSecurityState(user);
    await recordSecurityEvent(user.id, 'login_success', 'password', 'success', 'Signed in with password');
    const token = await createSession(user.id);
    res.json({ token, snapshot: await buildSnapshot(user) });
  }));

  app.post('/api/auth/firebase', loginLimiter, asyncHandler(async (req, res) => {
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : '';
    const rawIdToken = bearerToken || (typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '');
    if (!rawIdToken) {
      res.status(401).json({ error: 'Google sign-in did not finish. Please try again.' });
      return;
    }

    let decoded;
    try {
      decoded = await verifyFirebaseIdToken(rawIdToken);
    } catch {
      res.status(401).json({ error: 'Invalid or expired Google sign-in token. Please try again.' });
      return;
    }

    // An unverified email must never link to the wallet registered under that address.
    if (!decoded.email || !decoded.emailVerified) {
      res.status(400).json({ error: 'Google account must include a verified email address.' });
      return;
    }

    const syncedRow = await getOrCreateFirebaseUser({
      uid: decoded.uid,
      email: decoded.email,
      name: decoded.name,
    });
    const user = await db.getUserById(syncedRow.id);
    if (!user) {
      res.status(500).json({ error: 'Unable to load synchronized wallet profile.' });
      return;
    }

    user.failedPinAttempts = 0;
    user.totalFailedPinAttempts = 0;
    user.pinLockedUntil = undefined;
    user.pinLockoutTier = 0;
    await db.updateUserSecurityState(user);
    await recordSecurityEvent(user.id, 'login_success', 'password', 'success', 'Signed in via Google Firebase Auth');
    const token = await createSession(user.id);
    res.json({ token, snapshot: await buildSnapshot(user) });
  }));

  app.get('/api/auth/unlock-profile', unlockProfileLimiter, asyncHandler(async (req, res) => {
    const identifier = sanitizeText(req.query.identifier, 120).toLowerCase();
    if (!identifier) {
      res.json({ found: false });
      return;
    }
    const user = await db.getUserByEmailOrHandle(identifier);
    if (!user || !user.pinHash || !user.pinSalt) {
      res.json({ found: false });
      return;
    }
    res.json({
      found: true,
      // No name or id: anyone can ask this about any email or number.
      profile: {
        handle: '@' + user.handle,
        biometricsEnabled:
          (user.biometricCredentials?.length ?? 0) > 0 || Boolean(user.biometricPreviewEnabled),
      },
    });
  }));

  app.post('/api/auth/login-pin', pinLoginLimiter, asyncHandler(async (req, res) => {
    const identifier = sanitizeText(req.body?.identifier, 120).toLowerCase();
    const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    if (!identifier || !isValidPin(pin)) {
      res.status(400).json({ error: 'Account @handle or email and PIN are required.' });
      return;
    }

    const user = await db.getUserByEmailOrHandle(identifier);
    if (!user) {
      res.status(401).json({ error: 'Those details do not match an account. Check them and try again.' });
      return;
    }

    const check = await verifyUserPinWithLockout(user, pin);
    if (check.ok === false) {
      res.status(check.status).json({ error: check.error });
      return;
    }

    await recordSecurityEvent(user.id, 'login_success', 'pin', 'success', 'Signed in via PIN');
    const token = await createSession(user.id);
    res.json({ token, snapshot: await buildSnapshot(user) });
  }));

  app.post('/api/auth/pin', pinVerifyLimiter, requireAuth, asyncHandler(async (req, res) => {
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
        const consumed = await db.consumePinResetToken(resetToken);
        if (consumed && consumed.userId === user.id) {
          authorized = true;
          usedResetFlow = true;
        }
      }
      if (!authorized && password && verifyPassword(password, user.passwordSalt, user.passwordHash)) {
        authorized = true;
      } else if (!authorized && isValidPin(currentPin)) {
        const check = await verifyUserPinWithLockout(user, currentPin);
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
    await db.updateUserSecurityState(user);
    await recordSecurityEvent(user.id, 'pin_changed', 'pin', 'success', `${pin.length}-digit PIN configured`);

    let refreshedToken: string | undefined;
    if (usedResetFlow) {
      await db.revokeAllUserSessions(user.id);
      refreshedToken = await createSession(user.id);
    }

    res.json({ snapshot: await buildSnapshot(user), ...(refreshedToken ? { token: refreshedToken } : {}) });
  }));

  app.post('/api/auth/verify-pin', pinVerifyLimiter, requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    if (!isValidPin(pin)) {
      res.status(400).json({ error: 'Enter a valid numeric PIN.' });
      return;
    }
    const check = await verifyUserPinWithLockout(user, pin);
    if (check.ok === false) {
      res.status(check.status).json({ error: check.error });
      return;
    }
    await recordSecurityEvent(user.id, 'login_success', 'pin', 'success', 'Wallet unlocked with PIN');
    res.json({ ok: true, snapshot: await buildSnapshot(user) });
  }));

  app.post('/api/auth/pin-reset/request-otp', otpRequestLimiter, asyncHandler(async (req, res) => {
    const sessionUser = await getSessionUser(req);
    const identifier = sanitizeText(req.body?.identifier, 120).toLowerCase();
    const user = sessionUser ?? (identifier ? await db.getUserByEmailOrHandle(identifier) : null);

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
    await db.savePinResetOtp(user.id, otpHash, otpSalt, Date.now() + 10 * 60 * 1000);

    const dispatch = await dispatchPinResetOtp({
      channel,
      destination: rawTarget,
      code,
      userName: user.name,
      isProd: IS_PROD,
      // The account is already known here, so a WhatsApp failure can fall back to its email.
      fallbackEmail: channel === 'phone' ? user.email || undefined : undefined,
    });
    if (dispatch.ok === false) {
      res.status(503).json({ error: dispatch.error });
      return;
    }

    const usedEmail = channel === 'email' || dispatch.sentVia === 'email';
    const destinationMasked = usedEmail
      ? user.email.replace(/(^.).+(@.+)$/, '$1***$2')
      : rawTarget.replace(/.(?=.{4})/g, '*');
    const via = dispatch.sentVia ?? channel;

    await recordSecurityEvent(user.id, 'pin_changed', 'system', 'success', `PIN reset OTP dispatched via ${via}`);
    res.json({
      ok: true,
      destinationMasked,
      ...(dispatch.sentVia ? { sentVia: dispatch.sentVia } : {}),
      ...(dispatch.sandboxCode && !IS_PROD ? { sandboxCode: dispatch.sandboxCode } : {}),
    });
  }));

  app.post('/api/auth/pin-reset/verify', otpVerifyLimiter, asyncHandler(async (req, res) => {
    const sessionUser = await getSessionUser(req);
    const identifier = sanitizeText(req.body?.identifier, 120).toLowerCase();
    const user = sessionUser ?? (identifier ? await db.getUserByEmailOrHandle(identifier) : null);

    if (!user) {
      res.status(401).json({ error: 'Account could not be identified. Sign in with email and password.' });
      return;
    }

    const otp = sanitizeText(req.body?.otp, 12);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const record = await db.getPinResetOtp(user.id);
    if (!record || Date.now() > Number(record.expires_at)) {
      await db.deletePinResetOtp(user.id);
      res.status(400).json({ error: 'Verification code expired. Request a new code.' });
      return;
    }
    if (Number(record.attempts) >= 5) {
      await db.deletePinResetOtp(user.id);
      res.status(429).json({ error: 'Too many invalid codes. Request a new code.' });
      return;
    }
    if (!otp || !verifyPassword(otp, record.otp_salt, record.otp_hash)) {
      await db.incrementPinResetOtpAttempts(user.id);
      res.status(401).json({ error: 'Invalid verification code.' });
      return;
    }
    if (!password || !verifyPassword(password, user.passwordSalt, user.passwordHash)) {
      res.status(401).json({ error: 'Incorrect account password.' });
      return;
    }

    await db.deletePinResetOtp(user.id);
    const resetToken = crypto.randomBytes(24).toString('hex');
    await db.savePinResetToken(resetToken, user.id, Date.now() + 5 * 60 * 1000);

    // Revoke stale sessions on password+OTP reset
    await db.revokeAllUserSessions(user.id);
    const token = await createSession(user.id);
    res.json({ ok: true, resetToken, token });
  }));

  // Dynamic-linked SCA challenge endpoint for high-risk in-app actions (transfers, withdrawals, PAN reveal, API keys)
  app.post('/api/auth/sca-authorize', scaLimiter, requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const action = sanitizeText(req.body?.action, 32);
    if (!['transfer', 'withdraw', 'card_reveal', 'key_manage'].includes(action)) {
      res.status(400).json({ error: 'Unsupported security action.' });
      return;
    }
    const target = sanitizeText(req.body?.target, 160).toLowerCase();
    const amountMinor = req.body?.amount !== undefined && req.body?.amount !== null ? toMinor(Number(req.body.amount)) : 0;
    if (!Number.isFinite(amountMinor) || amountMinor < 0) {
      res.status(400).json({ error: 'Enter a valid amount.' });
      return;
    }

    const method = req.body?.method === 'biometric' ? 'biometric' : 'pin';
    if (method === 'pin') {
      const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
      if (!isValidPin(pin)) {
        res.status(400).json({ error: 'Enter a valid numeric PIN.' });
        return;
      }
      const check = await verifyUserPinWithLockout(user, pin);
      if (check.ok === false) {
        res.status(check.status).json({ error: check.error });
        return;
      }
    } else {
      const bioCheck = await verifyBiometricAssertionForUser(user, {
        challengeId: sanitizeText(req.body?.challengeId, 64),
        credentialId: sanitizeText(req.body?.credentialId, 512),
        clientDataJSON: typeof req.body?.clientDataJSON === 'string' ? req.body.clientDataJSON : '',
        authenticatorData: typeof req.body?.authenticatorData === 'string' ? req.body.authenticatorData : '',
        signature: typeof req.body?.signature === 'string' ? req.body.signature : '',
      });
      if (bioCheck.ok === false) {
        await recordSecurityEvent(user.id, 'login_failed', 'biometric', 'failure', `Action SCA rejected: ${bioCheck.error}`);
        res.status(401).json({ error: bioCheck.error });
        return;
      }
    }

    const scaToken = `sca_${crypto.randomBytes(24).toString('hex')}`;
    await db.saveScaAuthorization(hashSha256(scaToken), {
      userId: user.id,
      action,
      target,
      amountMinor,
      method,
      expiresAt: Date.now() + SCA_TTL_MS,
    });
    await recordSecurityEvent(user.id, 'sca_authorized', method, 'success', `Dynamic SCA approved for ${action}`);
    res.json({ scaToken, expiresInSeconds: 120 });
  }));

  app.post('/api/auth/biometric/preview', biometricEnrollLimiter, requireAuth, asyncHandler(async (req, res) => {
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
      const check = await verifyUserPinWithLockout(user, pin);
      if (check.ok === false) {
        res.status(check.status).json({ error: check.error });
        return;
      }
      user.biometricPreviewEnabled = true;
      await recordSecurityEvent(user.id, 'biometric_enrolled', 'biometric', 'success', 'Enabled preview biometric unlock after PIN verification');
    } else {
      user.biometricPreviewEnabled = false;
      user.biometricCredentials = [];
      await recordSecurityEvent(user.id, 'biometric_removed', 'biometric', 'success', 'Disabled fingerprint unlock');
    }
    await db.updateUserSecurityState(user);
    res.json({ snapshot: await buildSnapshot(user) });
  }));

  app.post('/api/auth/biometric/register/options', biometricEnrollLimiter, requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const { rpId } = resolveRpContext(req);
    const challenge = crypto.randomBytes(32).toString('base64url');
    const challengeId = newId('CHL');

    await db.saveWebAuthnChallenge({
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
  }));

  app.post('/api/auth/biometric/register/verify', biometricEnrollLimiter, requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const challengeId = sanitizeText(req.body?.challengeId, 64);
    const credentialId = sanitizeText(req.body?.credentialId, 512);
    const clientDataJSON = typeof req.body?.clientDataJSON === 'string' ? req.body.clientDataJSON : '';
    const authenticatorData = typeof req.body?.authenticatorData === 'string' ? req.body.authenticatorData : '';
    const publicKeySpki = typeof req.body?.publicKeySpki === 'string' ? req.body.publicKeySpki : '';
    const algorithm = typeof req.body?.algorithm === 'number' ? req.body.algorithm : -7;
    const deviceLabel = sanitizeText(req.body?.deviceLabel, 60) || 'Device Biometrics';

    const record = await db.consumeWebAuthnChallenge(challengeId);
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
      await db.updateUserSecurityState(user);
      await recordSecurityEvent(user.id, 'biometric_enrolled', 'biometric', 'success', `Enrolled ${deviceLabel} passkey`);
      res.json({ snapshot: await buildSnapshot(user) });
    } catch {
      res.status(400).json({ error: 'Failed to verify device biometric credential.' });
    }
  }));

  app.post('/api/auth/biometric/login/options', biometricAuthLimiter, asyncHandler(async (req, res) => {
    const identifier = sanitizeText(req.body?.identifier, 120).toLowerCase();
    const user = identifier ? await db.getUserByEmailOrHandle(identifier) : null;

    if (!user || user.biometricCredentials.length === 0) {
      res.status(404).json({ error: 'No biometric passkey enrolled for this account on this device.' });
      return;
    }

    const { rpId } = resolveRpContext(req);
    const challenge = crypto.randomBytes(32).toString('base64url');
    const challengeId = newId('CHL');

    await db.saveWebAuthnChallenge({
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
  }));

  app.post('/api/auth/biometric/login/verify', biometricAuthLimiter, asyncHandler(async (req, res) => {
    const challengeId = sanitizeText(req.body?.challengeId, 64);
    const credentialId = sanitizeText(req.body?.credentialId, 512);
    const clientDataJSON = typeof req.body?.clientDataJSON === 'string' ? req.body.clientDataJSON : '';
    const authenticatorData = typeof req.body?.authenticatorData === 'string' ? req.body.authenticatorData : '';
    const signature = typeof req.body?.signature === 'string' ? req.body.signature : '';

    const record = await db.consumeWebAuthnChallenge(challengeId);
    if (!record || record.type !== 'login' || !record.userId) {
      res.status(400).json({ error: 'Biometric sign-in challenge expired. Try again.' });
      return;
    }

    const user = await db.getUserById(record.userId);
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
        await recordSecurityEvent(user.id, 'login_failed', 'biometric', 'blocked', 'Biometric assertion replay counter rejected');
        res.status(401).json({ error: 'We could not confirm your fingerprint. Use your PIN instead.' });
        return;
      }

      const validSig = verifyWebAuthnAssertionSignature(
        cred.publicKeySpki,
        authenticatorData,
        clientDataJSON,
        signature,
      );
      if (!validSig) {
        await recordSecurityEvent(user.id, 'login_failed', 'biometric', 'failure', 'Biometric signature verification failed');
        res.status(401).json({ error: 'We could not confirm your fingerprint. Use your PIN instead.' });
        return;
      }

      cred.counter = nextCounter;
      user.failedPinAttempts = 0;
      user.totalFailedPinAttempts = 0;
      user.pinLockedUntil = undefined;
      user.pinLockoutTier = 0;
      await db.updateUserSecurityState(user);
      await recordSecurityEvent(user.id, 'biometric_verified', 'biometric', 'success', `Signed in via ${cred.deviceLabel}`);

      const token = await createSession(user.id);
      res.json({ token, snapshot: await buildSnapshot(user) });
    } catch {
      res.status(401).json({ error: 'Biometric authentication failed.' });
    }
  }));

  app.delete('/api/auth/biometric/:credId', requireAuth, asyncHandler(async (req, res) => {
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
    await db.updateUserSecurityState(user);
    await recordSecurityEvent(user.id, 'biometric_removed', 'biometric', 'success', 'Removed enrolled passkey');
    res.json({ snapshot: await buildSnapshot(user) });
  }));

  app.post('/api/auth/logout', asyncHandler(async (req, res) => {
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      await db.deleteSession(authHeader.slice('Bearer '.length).trim());
    }
    res.json({ ok: true });
  }));

  // ==================== PROFILE, KYC & TRANSACTIONS ====================
  // Opening the app also nudges this customer's unfinished cash-outs (at most every 2 minutes,
  // and never holding the screen up for more than 4 seconds). The daily sweep still covers everyone.
  const payoutNudgedAt = new Map<string, number>();
  app.get('/api/me', requireAuth, asyncHandler(async (_req, res) => {
    let user = res.locals.user as StoredUser;
    const last = payoutNudgedAt.get(user.id) ?? 0;
    if (mobileMoney.available() && Date.now() - last > 120_000) {
      payoutNudgedAt.set(user.id, Date.now());
      if (payoutNudgedAt.size > 5000) payoutNudgedAt.clear();
      await Promise.race([
        mobileMoney.refreshPayoutsFor(user.id).catch((err) => console.warn('[mobile-money] payout nudge failed:', err)),
        new Promise((resolve) => setTimeout(resolve, 4000)),
      ]);
      user = (await db.getUserById(user.id)) ?? user;
    }
    res.json(await buildSnapshot(user));
  }));

  /** What still has to be finished before this account can be deleted. */
  app.get('/api/me/deletion', requireAuth, asyncHandler(async (_req, res) => {
    const user = res.locals.user as StoredUser;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ blockers: await findDeletionBlockers(db, user) });
  }));

  app.post('/api/me/deletion', pinVerifyLimiter, requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    await assertNotHeld(user.id);
    const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    if (!isValidPin(pin)) {
      res.status(400).json({ error: 'Enter your PIN to delete your account.' });
      return;
    }
    const check = await verifyUserPinWithLockout(user, pin);
    if (check.ok === false) {
      res.status(check.status).json({ error: check.error });
      return;
    }

    const result = await deleteAccount(db, user.id);
    if (result.ok === false) {
      const [first] = result.blockers;
      res.status(409).json({ error: `${first.title}. ${first.fix}`, blockers: result.blockers });
      return;
    }
    // An ID still waiting for a check has nobody left to check it for. The record itself is kept.
    if (monitorStore) {
      const store = monitorStore;
      await getIdCheck(store, user.id)
        .then((idCheck) =>
          idCheck?.status === 'pending'
            ? decideIdCheck(store, user.id, 'rejected', 'system', 'The customer deleted their account.', Date.now())
            : false,
        )
        .catch((err) => console.error('[account] ID check could not be closed:', err instanceof Error ? err.message : err));
    }
    res.json({ ok: true, recordsKeptUntil: result.closed.keepUntil });
  }));

  app.get('/api/me/security-events', requireAuth, asyncHandler(async (_req, res) => {
    const user = res.locals.user as StoredUser;
    res.json({ events: await db.getSecurityEventsForUser(user.id, 30) });
  }));

  app.patch('/api/me/kyc', requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const validation = validateKycUpgradeSubmission({
      phone: sanitizeText(req.body?.phone, 32),
      idReference: sanitizeText(req.body?.idReference, 48),
    });
    if (validation.ok === false) {
      res.status(400).json({ error: validation.error });
      return;
    }
    const phoneOwner = await db.getUserByPhone(validation.phone);
    if (phoneOwner && phoneOwner.id !== user.id) {
      res.status(409).json({ error: 'That phone number is already on another Anbarr Pay account.' });
      return;
    }
    // Local practice without the monitoring tables keeps the old instant upgrade; a live app never
    // does. Everywhere else the ID waits for an admin to look at it, and limits stay standard.
    if (!monitorStore) {
      if (IS_PROD) {
        res.status(503).json({ error: 'We cannot take ID details right now. Please try again later.' });
        return;
      }
      user.phone = validation.phone;
      user.idReference = validation.idReference;
      user.kycTier = 'verified';
      await db.updateUserSecurityState(user);
      await recordSecurityEvent(
        user.id,
        'kyc_verified',
        'system',
        'success',
        `Verified KYC ID (${validation.idReference.slice(0, 4)}••••)`,
      );
      res.json({ snapshot: await buildSnapshot(user) });
      return;
    }
    const current = await getIdCheck(monitorStore, user.id);
    if (user.kycTier === 'verified' || current?.status === 'verified') {
      res.status(409).json({ error: 'Your ID is already approved. To change it, contact Anbarr Pay support.' });
      return;
    }
    const details = readIdCheckDetails(req.body, sanitizeText, {
      name: user.name,
      phone: validation.phone,
      idReference: validation.idReference,
    });
    const setup = kycSetup();
    if (setup.photoCapture) {
      // In-app photos: the ID and the prompted selfie must all be here before the check is sent.
      const ready = checkStagedSet(await listStagedMedia(monitorStore, user.id), details.documentType);
      if (ready.ok === false) {
        res.status(400).json({ error: ready.error });
        return;
      }
    }
    const submittedAt = Date.now();
    user.phone = validation.phone;
    user.idReference = validation.idReference;
    await db.updateUserSecurityState(user);
    await saveIdCheck(monitorStore, user.id, details, submittedAt);
    if (setup.photoCapture) await attachStagedMedia(monitorStore, user.id, submittedAt);
    await recordSecurityEvent(
      user.id,
      'kyc_submitted',
      'system',
      'success',
      `ID sent for a check (${validation.idReference.slice(0, 4)}••••)`,
    );
    let verificationUrl: string | undefined;
    if (setup.provider) {
      // A failure here leaves the details waiting; the app offers "Continue the ID check" to retry.
      verificationUrl = await startProviderCheck(req, user.id, submittedAt).catch((err) => {
        console.error('[kyc] provider check could not start:', err instanceof Error ? err.message : err);
        return undefined;
      });
    }
    const snapshot = await buildSnapshot(user);
    res.json({ snapshot, kycSubmission: snapshot.kycSubmission, ...(verificationUrl ? { verificationUrl } : {}) });
  }));

  // ---------------- ID photos, selfie prompts and the ID provider ----------------
  // All of this is off by default: KYC_PROVIDER=didit (with its keys) or KYC_PHOTO_CAPTURE=on
  // (with KYC_MEDIA_KEY). A provider, when set, does the photos itself, so in-app capture stays off.

  function kycSetup() {
    const provider = monitorStore ? diditConfig() : null;
    return {
      provider,
      photoCapture: !provider && !!monitorStore && photoCaptureEnabled(),
    };
  }

  const siteOrigin = (req: Request) =>
    IS_PROD ? (process.env.PUBLIC_SITE_URL?.trim() || 'https://anbarrpay.com') : `${req.protocol}://${req.get('host')}`;

  async function startProviderCheck(req: Request, userId: string, submittedAt: number): Promise<string> {
    const config = diditConfig();
    if (!config || !monitorStore) throw new Error('No ID provider is set up');
    const session = await createDiditSession(config, userId, `${siteOrigin(req)}/?kyc=done`);
    await saveProviderSession(monitorStore, { sessionId: session.sessionId, userId, submittedAt }, Date.now());
    return session.url;
  }

  app.get('/api/me/kyc/setup', requireAuth, asyncHandler(async (_req, res) => {
    const user = res.locals.user as StoredUser;
    const setup = kycSetup();
    let staged: KycMediaKind[] = [];
    let providerCheckOpen = false;
    if (monitorStore && setup.photoCapture) {
      staged = (await listStagedMedia(monitorStore, user.id)).map((m) => m.kind);
    }
    if (monitorStore && setup.provider && user.kycTier !== 'verified') {
      const check = await getIdCheck(monitorStore, user.id);
      if (check?.status === 'pending') {
        const session = await latestProviderSession(monitorStore, user.id, check.submittedAt);
        providerCheckOpen = !session || !['Approved', 'Declined', 'In Review'].includes(session.status);
      }
    }
    res.json({ photoCapture: setup.photoCapture, provider: setup.provider ? 'didit' : null, staged, providerCheckOpen });
  }));

  app.post('/api/me/kyc/challenge', requireAuth, kycPhotoLimiter, asyncHandler(async (_req, res) => {
    const user = res.locals.user as StoredUser;
    const key = mediaKey();
    if (!kycSetup().photoCapture || !key) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    res.json(issueChallenge(key, user.id, Date.now()));
  }));

  app.post('/api/me/kyc/photos', requireAuth, kycPhotoLimiter, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const key = mediaKey();
    if (!monitorStore || !kycSetup().photoCapture || !key) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    if (user.kycTier === 'verified') {
      res.status(409).json({ error: 'Your ID is already approved.' });
      return;
    }
    const kind = String(req.body?.kind ?? '') as KycMediaKind;
    if (!KYC_MEDIA_KINDS.includes(kind)) {
      res.status(400).json({ error: 'Unknown photo.' });
      return;
    }
    let challenge: string | null = null;
    if (kind.startsWith('selfie')) {
      // A selfie frame counts only inside a challenge the server issued, for a step it asked for.
      const now = Date.now();
      const read = readChallenge(key, req.body?.challengeToken, user.id, now);
      if (!read || !read.steps.some((step) => SELFIE_KIND[step] === kind)) {
        res.status(400).json({ error: 'The selfie took too long. Please start it again.' });
        return;
      }
      challenge = `${read.steps.join(',')}|${read.issuedAt}`;
    }
    const raw = decodeDataUrl(req.body?.image);
    if (!raw) {
      res.status(400).json({ error: 'Send the photo as a JPEG image.' });
      return;
    }
    const jpeg = readJpeg(raw);
    if (jpeg.ok === false) {
      res.status(400).json({ error: jpeg.error });
      return;
    }
    const sizeProblem = checkImageSize(kind, jpeg.width, jpeg.height);
    if (sizeProblem) {
      res.status(400).json({ error: sizeProblem });
      return;
    }
    await stageImage(monitorStore, key, { userId: user.id, kind, jpeg: jpeg.jpeg, width: jpeg.width, height: jpeg.height, challenge }, Date.now());
    res.json({ staged: (await listStagedMedia(monitorStore, user.id)).map((m) => m.kind) });
  }));

  app.post('/api/me/kyc/provider-session', requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    if (!monitorStore || !kycSetup().provider) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    const check = await getIdCheck(monitorStore, user.id);
    if (user.kycTier === 'verified' || check?.status !== 'pending') {
      res.status(409).json({ error: 'There is no ID check waiting to be finished.' });
      return;
    }
    try {
      res.json({ verificationUrl: await startProviderCheck(req, user.id, check.submittedAt) });
    } catch (err) {
      console.error('[kyc] provider check could not start:', err instanceof Error ? err.message : err);
      res.status(503).json({ error: 'The ID check could not start. Please try again in a few minutes.' });
    }
  }));

  // Didit results. Signed with HMAC-SHA256 over the sorted JSON body; each event applied once.
  app.post('/api/webhooks/kyc/didit', asyncHandler(async (req, res) => {
    const config = diditConfig();
    if (!config || !monitorStore) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const signed = verifyDiditSignature(
      config.webhookSecret,
      body,
      { signature: req.get('x-signature-v2'), timestamp: req.get('x-timestamp') },
      Math.floor(Date.now() / 1000),
    );
    if (!signed) {
      res.status(401).json({ error: 'invalid_signature' });
      return;
    }
    const sessionId = String(body.session_id ?? '');
    const status = String(body.status ?? '');
    const eventId = String(body.event_id ?? '');
    const session = sessionId ? await getProviderSession(monitorStore, sessionId) : null;
    // Sessions from another copy of the app (or already handled events) are acknowledged and ignored.
    if (!session || (eventId && session.lastEventId === eventId)) {
      res.json({ ok: true });
      return;
    }
    if (body.vendor_data !== undefined && String(body.vendor_data) !== session.userId) {
      console.error('[kyc] Didit session account does not match', sessionId);
      res.json({ ok: true });
      return;
    }
    const check = await getIdCheck(monitorStore, session.userId);
    const current = !!check && check.status === 'pending' && check.submittedAt === session.submittedAt;
    const { verdict, summary } = current
      ? evaluateDecision(status, body.decision, {
          idReference: check!.idReference,
          fullLegalName: check!.fullLegalName,
          dateOfBirth: check!.dateOfBirth,
        })
      : { verdict: null, summary: null };
    const at = Date.now();
    await recordProviderResult(monitorStore, sessionId, { status, verdict, summary, eventId }, at);
    if (!current || !config.autoDecide || !summary) {
      res.json({ ok: true });
      return;
    }
    const closeIdAlert = (resolution: 'confirmed' | 'harmless') =>
      monitorStore!.query(
        `UPDATE guard_alerts SET status = 'closed', resolution = $1, closed_at = $2, closed_by = 'didit'
          WHERE rule = 'id_waiting' AND subject = $3 AND status <> 'closed'`,
        [resolution, at, session.userId],
      );
    if (verdict === 'approve' && (await decideIdCheck(monitorStore, session.userId, 'verified', 'didit', null, at))) {
      const target = await db.getUserById(session.userId);
      if (target) {
        target.kycTier = 'verified';
        await db.updateUserSecurityState(target);
        await recordSecurityEvent(target.id, 'kyc_verified', 'system', 'success', 'ID and selfie checked; higher limits on');
      }
      await closeIdAlert('harmless');
    } else if (verdict === 'decline' && (await decideIdCheck(monitorStore, session.userId, 'rejected', 'didit', customerDeclineReason(summary), at))) {
      await recordSecurityEvent(session.userId, 'kyc_declined', 'system', 'failure', 'ID check declined');
      await closeIdAlert('confirmed');
    }
    res.json({ ok: true });
  }));

  app.get('/api/transactions', requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 15));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const q = sanitizeText(req.query.q, 80);
    const filter = sanitizeText(req.query.filter, 20);
    res.json(await db.getUserTransactions(user.id, { limit, offset, q, filter }));
  }));

  app.get('/api/directory', directoryLimiter, requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const q = sanitizeText(req.query.q, 60).toLowerCase();
    const usersList = await db.searchDirectoryUsers(user.id, q);
    const matches = usersList.map((u) => ({
      id: u.id,
      name: u.name,
      handle: '@' + u.handle,
      role: u.role,
    }));
    res.json({ users: matches });
  }));

  // ==================== WALLET DEPOSIT (SANDBOX + VERIFIED INBOUND WEBHOOK) ====================
  // ==================== MOBILE MONEY (Monime: Orange Money & Afrimoney) ====================
  let railConfigError: string | null = null;
  const railFromEnv = (): MobileMoneyRail | null => {
    try {
      const config = monimeConfigFromEnv();
      return config ? new MonimeRail(config) : null;
    } catch (err) {
      // A half-finished Monime setup turns mobile money off; it must not take down the whole API.
      railConfigError = err instanceof Error ? err.message : 'Monime is misconfigured.';
      console.error('[monime] mobile money is off:', railConfigError);
      return null;
    }
  };
  const mobileMoneyRail = options.mobileMoneyRail === undefined ? railFromEnv() : options.mobileMoneyRail;
  const monimeWebhookSecret = process.env.MONIME_WEBHOOK_SECRET?.trim() || '';
  // In production only these accounts (customers or merchants) may move mobile money until it is
  // opened to everyone, which needs both a live token and MONIME_OPEN_TO_ALL=true.
  const monimeAllowedUsers = () => new Set(
    `${process.env.MONIME_ALLOWED_USERS || ''},${process.env.MONIME_TEST_USERS || ''}`
      .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
  );
  const mobileMoneyOpenToAll = () =>
    Boolean(mobileMoneyRail?.live) && process.env.MONIME_OPEN_TO_ALL?.trim() === 'true';
  const mayUseMobileMoney = (user: StoredUser | null | undefined) =>
    !IS_PROD || mobileMoneyOpenToAll() || (Boolean(user?.email) && monimeAllowedUsers().has(user!.email.toLowerCase()));
  const mobileMoney = createMobileMoney({
    db,
    rail: mobileMoneyRail,
    reserveBps: RESERVE_BPS,
    mayUse: mayUseMobileMoney,
    newId,
    recordSecurityEvent,
    checkOutflowLimits,
    checkBalanceCap,
    dispatchMerchantWebhookEvent: (merchantId, eventType, payload, sessionId) =>
      dispatchMerchantWebhookEvent(merchantId, eventType, payload, sessionId),
    onWithdrawalSettled: (m) => merchantPayouts.onWithdrawalSettled(m),
  });

  /** Every account on this phone number, in each spelling it may be stored in (at most a few). */
  const findAccountsByPhone = async (raw: unknown): Promise<StoredUser[]> => {
    const e164 = accountPhone(raw);
    if (!e164) return [];
    const spellings = e164.startsWith('+232') ? [e164, '0' + e164.slice(4), e164.slice(4)] : [e164];
    const found = new Map<string, StoredUser>();
    for (const spelling of spellings) {
      for (const u of await db.getUsersByPhone(spelling)) found.set(u.id, u);
    }
    return Array.from(found.values());
  };

  // Wallet links (/api/v1/wallet-links): the account holder confirms in the app which account a
  // merchant may pay, so payouts never go to whoever happens to have a phone number first.
  const walletLinks = createWalletLinks({
    db,
    newId,
    findAccountsByPhone,
    isPhone: (raw) => /^[+\d][\d\s().-]{6,}$/.test(raw),
  });

  // Merchant payouts (/api/v1/payouts): a merchant such as ABU pays its sellers from its balance.
  const merchantPayouts: MerchantPayouts = createMerchantPayouts({
    db,
    mobileMoney,
    newId,
    cashOutFee: (amount) => computeTransferFee('orange', amount),
    checkOutflowLimits,
    checkBalanceCap,
    walletLinks,
    isHeld: async (userId) => {
      try {
        await assertNotHeld(userId);
        return false;
      } catch (err) {
        if (err instanceof AccountHeldError) return true;
        throw err;
      }
    },
    isPayoutMerchant: async (userId) =>
      monitorStore
        ? (await monitorStore.query(`SELECT user_id FROM payout_merchants WHERE user_id = $1`, [userId])).rows.length > 0
        : false,
    recordSecurityEvent,
    dispatchMerchantWebhookEvent: (merchantId, eventType, payload) =>
      dispatchMerchantWebhookEvent(merchantId, eventType, payload),
  });

  function sendPayoutError(res: Response, err: unknown) {
    if (err instanceof PayoutError) {
      res.status(err.status).json({ error: err.message, payout: err.payout ? publicPayout(err.payout) : undefined });
      return;
    }
    if (err instanceof MobileMoneyError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('[payouts]', err);
    res.status(503).json({ error: 'Payouts are temporarily unavailable. Retry with the same Idempotency-Key.' });
  }

  function sendMobileMoneyError(res: Response, err: unknown) {
    if (err instanceof MobileMoneyError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('[mobile-money]', err);
    res.status(503).json({ error: 'Mobile money is temporarily unavailable. Please try again shortly.' });
  }

  // The user's own top-ups and withdrawals (status polling after "Dial *715*…").
  app.get('/api/wallet/movements/:id', requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const id = sanitizeText(req.params.id, 48).toUpperCase();
    let m = await db.getRailMovement(id);
    if (!m || m.userId !== user.id || (m.kind !== 'deposit' && m.kind !== 'withdrawal')) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    if (m.kind === 'withdrawal' && m.status === 'processing' && (await mobileMoney.checkWaitingPayouts(m)) > 0) {
      m = (await db.getRailMovement(id))!;
    }
    // A top-up the phone already approved finishes here even when Monime's webhook never comes.
    if (m.kind === 'deposit' && m.status === 'processing' && (await mobileMoney.checkWaitingCollections({ only: m, budgetMs: 5_000 })) > 0) {
      m = (await db.getRailMovement(id))!;
    }
    res.json({ movement: publicMovement(m) });
  }));

  // Monime webhooks: signature over the raw bytes, each event applied once, 503 to ask for a retry.
  app.post('/api/webhooks/monime', asyncHandler(async (req, res) => {
    const rawBody = (req as unknown as { rawBody?: string }).rawBody ?? '';
    if (!monimeWebhookSecret || !mobileMoney.available()) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    if (!verifyMonimeSignature(req.get('monime-signature'), rawBody, monimeWebhookSecret)) {
      res.status(401).json({ error: 'invalid_signature' });
      return;
    }
    const event = req.body?.event ?? {};
    const eventId = String(event.id ?? '');
    const name = String(event.name ?? '');
    const data = req.body?.data ?? {};
    const objectId = String(req.body?.object?.id ?? data.id ?? '');
    if (!eventId || !name) {
      res.status(400).json({ error: 'missing_event' });
      return;
    }
    if (!(await db.claimRailWebhookEvent('monime', eventId))) {
      res.json({ status: 'accepted', resolution: 'duplicate' });
      return;
    }
    try {
      let resolution = 'ignored';
      if (name === 'payment_code.processed') {
        // Who paid: an open top-up code learns its network and number here.
        const channelData = data.processedPaymentData?.channelData ?? {};
        resolution = await mobileMoney.notePayer(objectId, String(channelData.providerId ?? ''), String(channelData.accountId ?? ''));
      } else if (name === 'payment_code.completed' || name === 'payment_code.expired' || name === 'payment_code.cancelled') {
        const amount = data.processedPaymentData?.amount ?? data.amount ?? {};
        resolution = await mobileMoney.resolveCollection(
          objectId,
          name.split('.')[1],
          Number(amount.value ?? -1),
          String(amount.currency ?? ''),
        );
      } else if (name === 'payout.completed' || name === 'payout.failed') {
        const ours = await mobileMoney.settlePayout(
          objectId,
          name === 'payout.completed' ? 'completed' : 'failed',
          name === 'payout.failed'
            ? [data.failureDetail?.code, data.failureDetail?.message].filter(Boolean).join(': ') || undefined
            : undefined,
        );
        resolution = ours ? name.split('.')[1] : 'unknown_reference';
      } else if (name.startsWith('checkout_session.')) {
        resolution = await bankCards.onWebhook(objectId);
      }
      // The event can overtake our own save of the reference. Ask for a retry while it is fresh;
      // after that it belongs to something else in the Space (a payment made outside Anbarr Pay).
      const eventAge = Date.now() / 1000 - Number(event.timestamp);
      if (resolution === 'unknown_reference' && eventAge < 15 * 60) {
        await db.releaseRailWebhookEvent('monime', eventId);
        res.status(503).json({ error: 'not_ready' });
        return;
      }
      res.json({ status: 'accepted', resolution });
    } catch (err) {
      await db.releaseRailWebhookEvent('monime', eventId).catch(() => {});
      console.error('[monime] webhook could not be applied:', err);
      res.status(503).json({ error: 'temporarily_unavailable' });
    }
  }));

  // Resends payouts the rail never answered and messages shops never got. Hosts without a long-running process call this
  // on a schedule with Authorization: Bearer $CRON_SECRET.
  const requireCronSecret = (req: Request, res: Response, next: NextFunction) => {
    const secret = process.env.CRON_SECRET?.trim() || '';
    const given = Buffer.from(String(req.get('authorization') || ''));
    const expected = Buffer.from(`Bearer ${secret}`);
    if (secret.length < 16 || given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    next();
  };
  // The money jobs that should not wait a day (payout checks and resends, refund-hold payouts,
  // webhook retries). One run at a time across all instances; see server/backgroundJobs.ts.
  const quickJobs = (withGuard: boolean) =>
    runQuickJobs({
      lockStore: monitorStore,
      checkWaitingCollections: () => mobileMoney.checkWaitingCollections(),
      checkWaitingPayouts: () => mobileMoney.checkWaitingPayouts(),
      sweepUnsentPayouts: () => mobileMoney.sweepUnsentPayouts(),
      payOutRefundHolds: () =>
        payOutRefundHolds(db, {
          newId,
          isHeld: async (userId) => (monitorStore ? accountIsHeld(monitorStore, userId) : false),
        }),
      settleOsusu: () => osusu.settleDue(),
      settleLoans: () => loans.settleDue(),
      settleCards: () => bankCards.settleWaiting(),
      claimDueWebhookDeliveries: (limit) => db.claimDueWebhookDeliveries(limit),
      deliverWebhook: (d) => executeWebhookDeliveryAttempt(d),
      guardSweepIfDue: withGuard && guard ? () => guard.sweepIfDue() : undefined,
    });
  // Every few minutes from a scheduler (docs/BACKGROUND_JOBS.md), with Authorization: Bearer $CRON_SECRET.
  // A run where any job threw answers 500, so the scheduler shows it failed and emails about it.
  app.all('/api/internal/frequent-sweep', requireCronSecret, asyncHandler(async (_req, res) => {
    const quick = await quickJobs(true);
    res.status(quick.failed?.length ? 500 : 200).json(quick);
  }));
  // Once a day from Vercel Cron: the same jobs, plus the full money check and removing old ID photos.
  app.all('/api/internal/rail-sweep', requireCronSecret, asyncHandler(async (_req, res) => {
    const quick = await quickJobs(false);
    await guard?.sweep().catch((err) => {
      console.error('[guard] daily check failed:', err);
      quick.failed = [...(quick.failed ?? []), 'guard_daily'];
    });
    if (monitorStore) {
      await purgeKycMedia(monitorStore, Date.now()).catch((err) => console.error('[kyc] old ID photos could not be removed:', err));
    }
    res.status(quick.failed?.length ? 500 : 200).json(quick);
  }));
  // Operator check of the Monime connection. Never returns the token, Space id or secret.
  app.get('/api/internal/rail-status', requireCronSecret, asyncHandler(async (_req, res) => {
    res.json({
      connected: mobileMoney.available(),
      configError: railConfigError,
      webhookSecretSet: Boolean(monimeWebhookSecret),
      openToAll: mobileMoneyOpenToAll(),
      allowedUsers: monimeAllowedUsers().size,
      rail: (await mobileMoneyRail?.diagnose?.()) ?? null,
    });
  }));

  app.post('/api/wallet/deposit', walletSensitiveLimiter, requireAuth, idemp('wallet:deposit'), asyncHandler(async (req, res) => {
    // Real top-up from Orange Money / Afrimoney when the rail is connected.
    if (mobileMoney.available() && req.body?.channel !== 'bank') {
      const user = res.locals.user as StoredUser;
      const amount = parsePositiveAmount(req.body?.amount, 5_000_000);
      if (amount === null) {
        res.status(400).json({ error: 'Enter a valid deposit amount (SLE).' });
        return;
      }
      try {
        const key = mobileMoney.idempotencyKeyFrom(req.headers['idempotency-key'] ?? `${user.id}:${Date.now()}`);
        const movement = await mobileMoney.startDeposit(user, {
          channel: req.body?.channel,
          // No phone: an open code that any Orange Money or Afrimoney number can pay.
          phone: req.body?.phone,
          amount,
          idempotencyKey: key,
        });
        res.status(movement.status === 'failed' ? 502 : 202).json({ movement: publicMovement(movement) });
      } catch (err) {
        sendMobileMoneyError(res, err);
      }
      return;
    }
    if (!sandboxDepositsAllowed()) {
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

    const tx = await db.runInTransaction(async () => {
      const freshUser = (await db.getUserById(user.id, { forUpdate: true }))!;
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
      await db.updateUser(freshUser);
      await db.insertTransaction(newTx);
      await recordSecurityEvent(freshUser.id, 'sandbox_deposit', 'system', 'success', `Sandbox funding SLE ${amount.toFixed(2)}`);
      return newTx;
    });

    res.status(201).json({ transaction: tx, snapshot: await buildSnapshot(user) });
  }));

  // Verified external funding webhook for bank/mobile-money aggregators
  app.post(
    '/api/webhooks/inbound/funding',
    inboundWebhookLimiter,
    requireInboundRailSignature,
    inboundFundingIdempotency,
    asyncHandler(async (req, res) => {
      const idemKey = sanitizeText(req.headers['idempotency-key'], 128);
      const identifier = sanitizeText(req.body?.handle || req.body?.email, 120).toLowerCase();
      const amount = parsePositiveAmount(req.body?.amount, 5_000_000);
      const channel = typeof req.body?.channel === 'string' ? req.body.channel : 'orange';
      const providerRef = sanitizeText(req.body?.providerRef, 80) || idemKey;

      if (!identifier || amount === null || !VALID_CHANNELS.has(channel) || channel === 'anbarr') {
        res.status(400).json({ error: 'Invalid inbound funding payload.' });
        return;
      }

      const target = await db.getUserByEmailOrHandle(identifier);
      if (!target) {
        res.status(404).json({ error: 'Recipient wallet not found.' });
        return;
      }

      try {
        const tx = await db.runInTransaction(async () => {
          const fresh = (await db.getUserById(target.id, { forUpdate: true }))!;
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
          await db.updateUser(fresh);
          await db.insertTransaction(newTx);
          return newTx;
        });
        res.status(201).json({ ok: true, transactionId: tx.id });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Funding rejected.' });
      }
    }),
  );

  // ==================== WITHDRAWALS & TRANSFERS (ATOMIC + SCA + KYC LIMITS) ====================
  app.post('/api/wallet/withdraw', walletSensitiveLimiter, requireAuth, idemp('wallet:withdraw'), asyncHandler(async (req, res) => {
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

    const scaCheck = await consumeAndVerifySca(user.id, scaToken, 'withdraw', destination.toLowerCase(), toMinor(amount));
    if (scaCheck.ok === false) {
      res.status(403).json({ error: scaCheck.error });
      return;
    }

    const fee = computeTransferFee(channel, amount);
    const totalDebit = fromMinor(toMinor(amount) + toMinor(fee));
    const txId = newId('TXN');

    if (mobileMoney.available() && (channel === 'orange' || channel === 'africell')) {
      try {
        const key = mobileMoney.idempotencyKeyFrom(req.headers['idempotency-key'] ?? `${user.id}:${txId}`);
        const movement = await mobileMoney.startWithdrawal(user, { channel, phone: destination, amount, fee, idempotencyKey: key });
        const fresh = (await db.getUserById(user.id))!;
        res.status(movement.status === 'failed' ? 200 : 202).json({
          movement: publicMovement(movement),
          snapshot: await buildSnapshot(fresh),
        });
      } catch (err) {
        sendMobileMoneyError(res, err);
      }
      return;
    }
    // Without a payout rail nobody would actually be paid: production refuses instead of
    // reporting a withdrawal that never happened.
    if (IS_PROD && !process.env.PAYOUT_RAIL_WEBHOOK_URL?.trim()) {
      res.status(503).json({ error: 'Withdrawals to mobile money are not available yet.' });
      return;
    }
    // Check the balance BEFORE asking any rail to pay out.
    const preCheck = (await db.getUserById(user.id))!;
    if (toMinor(preCheck.balance) < toMinor(totalDebit)) {
      res.status(400).json({ error: `Insufficient balance. Need SLE ${totalDebit.toFixed(2)} including SLE ${fee.toFixed(2)} fee.` });
      return;
    }
    const preLimits = await checkOutflowLimits(preCheck, totalDebit);
    if (preLimits.ok === false) {
      res.status(400).json({ error: preLimits.error });
      return;
    }

    try {
      await dispatchExternalPayoutRail({
        channel,
        destination,
        amount,
        fee,
        reference: txId,
      });

      const tx = await db.runInTransaction(async () => {
        const freshUser = (await db.getUserById(user.id, { forUpdate: true }))!;
        const limitCheck = await checkOutflowLimits(freshUser, totalDebit);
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
        await db.updateUser(freshUser);
        await db.insertTransaction(record);
        return record;
      });

      res.status(201).json({ transaction: tx, snapshot: await buildSnapshot(user) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Withdrawal failed.' });
    }
  }));

  app.post('/api/transfers', walletSensitiveLimiter, requireAuth, idemp('wallet:transfer'), asyncHandler(async (req, res) => {
    const sender = res.locals.user as StoredUser;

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
    // Without a payout rail nobody would actually be paid, so production refuses, as cash-out does.
    const toMobileMoney = mobileMoney.available() && (channel === 'orange' || channel === 'africell');
    if (channel !== 'anbarr' && !toMobileMoney && IS_PROD && !process.env.PAYOUT_RAIL_WEBHOOK_URL?.trim()) {
      res.status(503).json({
        error: channel === 'orange' || channel === 'africell'
          ? 'Sending to mobile money is not available here yet. Use Cash out to send to this number.'
          : 'Sending there is not available yet.',
      });
      return;
    }

    const scaCheck = await consumeAndVerifySca(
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

    // The same payout as a cash-out: money leaves the wallet first and returns if the network says no.
    if (toMobileMoney) {
      try {
        const movement = await mobileMoney.startWithdrawal(sender, {
          channel,
          phone: recipientInput,
          amount,
          fee,
          idempotencyKey: mobileMoney.idempotencyKeyFrom(req.headers['idempotency-key'] ?? `${sender.id}:${txId}`),
          payment: { name: recipientNameInput, note },
        });
        if (movement.status === 'failed') {
          res.status(502).json({ error: movement.failureReason || 'The payment did not go through. Your money is back in your wallet.' });
          return;
        }
        const snapshot = await buildSnapshot((await db.getUserById(sender.id))!);
        res.status(202).json({
          transaction: snapshot.transactions.find((t) => t.id === movement.transactionId),
          snapshot,
        });
      } catch (err) {
        sendMobileMoneyError(res, err);
      }
      return;
    }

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
      const result = await db.runInTransaction(async () => {
        const nowIso = new Date().toISOString();
        if (channel === 'anbarr') {
          const receiverFound = await db.getUserByEmailOrHandle(recipientInput);
          if (!receiverFound) {
            throw new Error(`No Anbarr Pay account found matching "${recipientInput}".`);
          }
          if (receiverFound.id === sender.id) {
            throw new Error('You cannot transfer funds to your own wallet.');
          }
          const lockedUsers = await db.getUsersByIdsForUpdate([sender.id, receiverFound.id]);
          const freshSender = lockedUsers.get(sender.id)!;
          const receiver = lockedUsers.get(receiverFound.id);
          if (!receiver) throw new Error(`No Anbarr Pay account found matching "${recipientInput}".`);

          const limitCheck = await checkOutflowLimits(freshSender, totalDebit);
          if (limitCheck.ok === false) throw new Error(limitCheck.error);
          if (toMinor(freshSender.balance) < toMinor(totalDebit)) {
            throw new Error(`Insufficient balance. Need SLE ${totalDebit.toFixed(2)} including SLE ${fee.toFixed(2)} fee.`);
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
            await db.updateUser(freshSender);
            await db.insertOrder(order);
            await db.insertTransaction(senderTx);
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
          await db.updateUser(freshSender);
          await db.updateUser(receiver);
          await db.insertTransaction(senderTx);
          await db.insertTransaction(receiverTx);
          return { transaction: senderTx, snapshotUser: freshSender };
        }

        // Mobile money or Bank transfer
        const freshSender = (await db.getUserById(sender.id, { forUpdate: true }))!;
        const limitCheck = await checkOutflowLimits(freshSender, totalDebit);
        if (limitCheck.ok === false) throw new Error(limitCheck.error);
        if (toMinor(freshSender.balance) < toMinor(totalDebit)) {
          throw new Error(`Insufficient balance. Need SLE ${totalDebit.toFixed(2)} including SLE ${fee.toFixed(2)} fee.`);
        }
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
        await db.updateUser(freshSender);
        await db.insertTransaction(senderTx);
        return { transaction: senderTx, snapshotUser: freshSender };
      });

      const body = {
        transaction: result.transaction,
        ...(result.order ? { order: result.order } : {}),
        snapshot: await buildSnapshot(result.snapshotUser),
      };
      res.status(201).json(body);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Transfer failed.';
      res.status(msg.includes('No Anbarr Pay account') ? 404 : 400).json({ error: msg });
    }
  }));

  // ==================== FUNDRAISERS ====================
  app.use('/api/fundraisers', createFundraiserRouter({
    db,
    mobileMoney,
    phoneGivingFor: (organiser) => mobileMoney.available() && mayUseMobileMoney(organiser),
    requireAuth,
    getSessionUser,
    idemp,
    walletSensitiveLimiter,
    consumeAndVerifySca,
    checkOutflowLimits,
    checkBalanceCap,
    buildSnapshot,
    newId,
    sendMobileMoneyError,
  }));

  // ==================== OSUSU ====================
  const osusu = createOsusu({
    db,
    requireAuth,
    idemp,
    walletSensitiveLimiter,
    consumeAndVerifySca,
    checkOutflowLimits,
    checkBalanceCap,
    buildSnapshot,
    newId,
    isHeld: async (userId) => (monitorStore ? accountIsHeld(monitorStore, userId) : false),
    today: options.osusuToday,
  });
  app.use('/api/osusu', osusu.router);

  // ==================== MICROFINANCE ====================
  const loans = createLoans({
    db,
    requireAuth,
    idemp,
    walletSensitiveLimiter,
    consumeAndVerifySca,
    checkOutflowLimits,
    checkBalanceCap,
    buildSnapshot,
    newId,
    isHeld: async (userId) => (monitorStore ? accountIsHeld(monitorStore, userId) : false),
    today: options.osusuToday,
  });
  app.use('/api/loans', loans.router);

  // ==================== BANK CARDS PEOPLE ALREADY HAVE ====================
  const bankCards = createBankCards({
    db,
    rail: mobileMoneyRail,
    mobileMoney,
    mayUse: mayUseMobileMoney,
    requireAuth,
    walletSensitiveLimiter,
    checkBalanceCap,
    buildSnapshot,
    recordSecurityEvent,
    origin: siteOrigin,
    newId,
  });
  app.use('/api/bank-cards', bankCards.router);

  // ==================== MARKETPLACE & ESCROW ====================
  app.get('/api/marketplace/listings', asyncHandler(async (req, res) => {
    const q = sanitizeText(req.query.q, 80);
    const category = sanitizeText(req.query.category, 30);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 12));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    res.json(await db.getActiveListings({ limit, offset, q, category }));
  }));

  app.post('/api/marketplace/listings', requireAuth, asyncHandler(async (req, res) => {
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
    await db.insertListing(listing);
    res.status(201).json({ listing });
  }));

  app.delete('/api/marketplace/listings/:id', requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const listing = await db.getListingById(sanitizeText(req.params.id, 48));
    if (!listing || !listing.active) {
      res.status(404).json({ error: 'Listing not found.' });
      return;
    }
    if (listing.sellerId !== user.id) {
      res.status(403).json({ error: 'Only the listing owner can remove it.' });
      return;
    }
    await db.deactivateListing(listing.id);
    res.json({ ok: true });
  }));

  app.post('/api/marketplace/checkout', walletSensitiveLimiter, requireAuth, idemp('marketplace:checkout'), asyncHandler(async (req, res) => {
    const buyer = res.locals.user as StoredUser;
    const listingId = sanitizeText(req.body?.listingId, 48);
    const quantity = Math.min(100, Math.max(1, Math.floor(Number(req.body?.quantity) || 1)));
    const note = sanitizeText(req.body?.note, 120);

    try {
      const result = await db.runInTransaction(async () => {
        const listing = await db.getListingById(listingId);
        if (!listing || !listing.active) throw new Error('Listing is no longer available.');
        if (listing.sellerId === buyer.id) throw new Error('You cannot buy your own listing.');
        const lockedUsers = await db.getUsersByIdsForUpdate([buyer.id, listing.sellerId]);
        const seller = lockedUsers.get(listing.sellerId);
        const freshBuyer = lockedUsers.get(buyer.id)!;
        if (!seller) throw new Error('Seller wallet not found.');

        const totalAmount = fromMinor(toMinor(listing.price) * quantity);
        const limitCheck = await checkOutflowLimits(freshBuyer, totalAmount);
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

        await db.updateUser(freshBuyer);
        await db.insertOrder(order);
        await db.insertTransaction(buyerTx);

        if (!listing.escrowEnabled) {
          seller.balance = fromMinor(toMinor(seller.balance) + toMinor(totalAmount));
          await db.updateUser(seller);
          await db.insertTransaction({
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
        snapshot: await buildSnapshot(result.freshBuyer),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Checkout failed.' });
    }
  }));

  app.post('/api/orders/:id/release', walletSensitiveLimiter, requireAuth, idemp('order:release'), asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const orderId = sanitizeText(req.params.id, 48);

    try {
      const order = await db.runInTransaction(async () => {
        const existing = await db.getOrderById(orderId, { forUpdate: true });
        if (!existing) throw new Error('Order not found.');
        if (existing.buyerId !== user.id) throw new Error('Only the buyer can confirm delivery and release escrow.');
        if (existing.status !== 'in_escrow') throw new Error('This order is no longer held in escrow.');
        const seller = await db.getUserById(existing.sellerId, { forUpdate: true });
        if (!seller) throw new Error('Seller account unavailable.');

        const nowIso = new Date().toISOString();
        seller.balance = fromMinor(toMinor(seller.balance) + toMinor(existing.totalAmount));
        await db.updateUser(seller);
        await db.updateOrderStatus(existing.id, 'completed', nowIso);
        await db.updateEscrowHoldTxStatus(existing.id, existing.buyerId, 'completed');
        await db.insertTransaction({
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
      res.json({ order, snapshot: await buildSnapshot(user) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Release failed.';
      res.status(msg.includes('Only the buyer') ? 403 : msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  }));

  app.post('/api/orders/:id/refund', walletSensitiveLimiter, requireAuth, idemp('order:refund'), asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const orderId = sanitizeText(req.params.id, 48);

    try {
      const order = await db.runInTransaction(async () => {
        const existing = await db.getOrderById(orderId, { forUpdate: true });
        if (!existing) throw new Error('Order not found.');
        if (existing.sellerId !== user.id) throw new Error('Only the seller can issue an escrow refund.');
        if (existing.status !== 'in_escrow') throw new Error('Only in-escrow orders can be refunded.');
        const buyer = await db.getUserById(existing.buyerId, { forUpdate: true });
        if (!buyer) throw new Error('Buyer wallet not found.');

        const nowIso = new Date().toISOString();
        buyer.balance = fromMinor(toMinor(buyer.balance) + toMinor(existing.totalAmount));
        await db.updateUser(buyer);
        await db.updateOrderStatus(existing.id, 'refunded', nowIso);
        await db.updateEscrowHoldTxStatus(existing.id, existing.buyerId, 'refunded');
        await db.insertTransaction({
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
      res.json({ order, snapshot: await buildSnapshot(user) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Refund failed.';
      res.status(msg.includes('Only the seller') ? 403 : msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  }));

  // ==================== PAYMENT REQUESTS & UTILITIES ====================
  app.get('/api/payment-requests/:code', publicLookupLimiter, asyncHandler(async (req, res) => {
    const code = sanitizeText(req.params.code, 32).toUpperCase();
    const pr = await db.getPaymentRequestByCode(code);
    if (!pr) {
      res.status(404).json({ error: 'Payment request code not found.' });
      return;
    }
    res.json({ paymentRequest: pr });
  }));

  app.post('/api/payment-requests', requireAuth, idemp('payment_request:create'), asyncHandler(async (req, res) => {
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
    await db.insertPaymentRequest(pr);
    res.status(201).json({ paymentRequest: pr, snapshot: await buildSnapshot(user) });
  }));

  app.post('/api/payment-requests/:code/pay', walletSensitiveLimiter, requireAuth, idemp('payment_request:pay'), asyncHandler(async (req, res) => {
    const payer = res.locals.user as StoredUser;
    const code = sanitizeText(req.params.code, 32).toUpperCase();

    try {
      const result = await db.runInTransaction(async () => {
        const pr = await db.getPaymentRequestByCode(code, { forUpdate: true });
        if (!pr) throw new Error('Payment link not found.');
        if (pr.status !== 'open') throw new Error('This payment request has already been paid.');
        if (pr.creatorId === payer.id) throw new Error('You cannot pay your own payment link.');

        const lockedUsers = await db.getUsersByIdsForUpdate([payer.id, pr.creatorId]);
        const creator = lockedUsers.get(pr.creatorId);
        const freshPayer = lockedUsers.get(payer.id)!;
        if (!creator) throw new Error('Recipient wallet unavailable.');

        const limitCheck = await checkOutflowLimits(freshPayer, pr.amount);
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

        await db.updateUser(freshPayer);
        await db.updateUser(creator);
        await db.markPaymentRequestPaid(pr.code, '@' + freshPayer.handle, nowIso);
        await db.insertTransaction(payerTx);
        await db.insertTransaction(creatorTx);

        return {
          payerTx,
          pr: { ...pr, status: 'paid' as const, paidByHandle: '@' + freshPayer.handle, paidAt: nowIso },
          freshPayer,
        };
      });

      res.status(201).json({
        transaction: result.payerTx,
        paymentRequest: result.pr,
        snapshot: await buildSnapshot(result.freshPayer),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Payment failed.';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  }));

  app.post('/api/meters', requireAuth, asyncHandler(async (req, res) => {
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
    await db.insertMeter(meter);
    res.status(201).json({ meter, snapshot: await buildSnapshot(user) });
  }));

  app.delete('/api/meters/:id', requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const deleted = await db.deleteMeter(sanitizeText(req.params.id, 48), user.id);
    if (!deleted) {
      res.status(404).json({ error: 'Saved biller not found.' });
      return;
    }
    res.json({ snapshot: await buildSnapshot(user) });
  }));

  // No biller is connected yet: in production a bill payment would take the money and pay nobody.
  const billsNotLive = (_req: Request, res: Response, next: NextFunction) =>
    IS_PROD && process.env.BILL_PAYMENTS_LIVE !== 'true'
      ? void res.status(403).json({ error: 'Bill payments are coming soon. Nothing was taken from your wallet.' })
      : next();

  app.post('/api/meters/:id/pay', billsNotLive, walletSensitiveLimiter, requireAuth, idemp('meter:pay'), asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const meterId = sanitizeText(req.params.id, 48);
    const amount = parsePositiveAmount(req.body?.amount, 1_000_000);
    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid payment amount.' });
      return;
    }

    try {
      const result = await db.runInTransaction(async () => {
        const meter = await db.getMeterByIdForUser(meterId, user.id);
        if (!meter) throw new Error('Saved biller not found.');
        const freshUser = (await db.getUserById(user.id, { forUpdate: true }))!;
        const limitCheck = await checkOutflowLimits(freshUser, amount);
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
        await db.updateUser(freshUser);
        await db.insertTransaction(tx);
        return { tx, freshUser };
      });
      res.status(201).json({ transaction: result.tx, snapshot: await buildSnapshot(result.freshUser) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Bill payment failed.';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  }));

  // ==================== VIRTUAL CARDS (ENCRYPTED AT REST, REDACTED BY DEFAULT, SCA REVEAL) ====================
  // No card company is connected yet, so a live app must not create cards or move money onto them.
  // Unloading stays open, so any balance already on a card can always come back to the wallet.
  const cardsNotLive = (_req: Request, res: Response, next: NextFunction) =>
    IS_PROD ? void res.status(403).json({ error: 'Cards are coming soon.' }) : next();

  app.post('/api/cards', cardsNotLive, walletSensitiveLimiter, requireAuth, idemp('card:create'), asyncHandler(async (req, res) => {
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
      const card = await db.runInTransaction(async () => {
        const freshUser = (await db.getUserById(user.id, { forUpdate: true }))!;
        const existingCards = await db.getUserCards(freshUser.id);
        const tier = freshUser.kycTier || 'standard';
        const maxCards = KYC_TIER_LIMITS[tier].maxVirtualCards;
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
          await db.updateUser(freshUser);
          await db.insertTransaction({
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
        await db.insertCard(newCard);
        return newCard;
      });
      res.status(201).json({ card: toPublicCard(card), snapshot: await buildSnapshot(user) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to issue virtual card.' });
    }
  }));

  app.post('/api/cards/:id/reveal', walletSensitiveLimiter, requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const cardId = sanitizeText(req.params.id, 48);
    const scaToken = sanitizeText(req.body?.scaToken, 128);
    const card = await db.getCardByIdForUser(cardId, user.id);
    if (!card) {
      res.status(404).json({ error: 'Card not found.' });
      return;
    }

    const scaCheck = await consumeAndVerifySca(user.id, scaToken, 'card_reveal', card.id.toLowerCase(), 0);
    if (scaCheck.ok === false) {
      res.status(403).json({ error: scaCheck.error });
      return;
    }

    await recordSecurityEvent(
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
  }));

  app.post('/api/cards/:id/fund', cardsNotLive, walletSensitiveLimiter, requireAuth, idemp('card:fund'), asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const cardId = sanitizeText(req.params.id, 48);
    const amount = parsePositiveAmount(req.body?.amount, 1_000_000);
    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid amount.' });
      return;
    }

    try {
      const card = await db.runInTransaction(async () => {
        const existingCard = await db.getCardByIdForUser(cardId, user.id, { forUpdate: true });
        if (!existingCard) throw new Error('Card not found.');
        const freshUser = (await db.getUserById(user.id, { forUpdate: true }))!;
        if (toMinor(freshUser.balance) < toMinor(amount)) {
          throw new Error('Insufficient wallet balance.');
        }

        freshUser.balance = fromMinor(toMinor(freshUser.balance) - toMinor(amount));
        existingCard.balance = fromMinor(toMinor(existingCard.balance) + toMinor(amount));
        await db.updateUser(freshUser);
        await db.updateCard(existingCard);
        await db.insertTransaction({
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
      res.json({ card: toPublicCard(card), snapshot: await buildSnapshot(user) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load card.';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  }));

  app.post('/api/cards/:id/unload', walletSensitiveLimiter, requireAuth, idemp('card:unload'), asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const cardId = sanitizeText(req.params.id, 48);
    const amount = parsePositiveAmount(req.body?.amount, 1_000_000);
    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid amount.' });
      return;
    }

    try {
      const card = await db.runInTransaction(async () => {
        const existingCard = await db.getCardByIdForUser(cardId, user.id, { forUpdate: true });
        if (!existingCard) throw new Error('Card not found.');
        if (toMinor(existingCard.balance) < toMinor(amount)) {
          throw new Error('Amount exceeds card balance.');
        }

        const freshUser = (await db.getUserById(user.id, { forUpdate: true }))!;
        existingCard.balance = fromMinor(toMinor(existingCard.balance) - toMinor(amount));
        freshUser.balance = fromMinor(toMinor(freshUser.balance) + toMinor(amount));
        await db.updateCard(existingCard);
        await db.updateUser(freshUser);
        await db.insertTransaction({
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
      res.json({ card: toPublicCard(card), snapshot: await buildSnapshot(user) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to unload card.';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  }));

  app.patch('/api/cards/:id', requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const card = await db.getCardByIdForUser(sanitizeText(req.params.id, 48), user.id);
    if (!card) {
      res.status(404).json({ error: 'Card not found.' });
      return;
    }
    const settings: { frozen?: boolean; monthlyLimit?: number } = {};
    if (typeof req.body?.frozen === 'boolean') {
      settings.frozen = req.body.frozen;
    }
    if (req.body?.monthlyLimit !== undefined) {
      const nextLimit = parsePositiveAmount(req.body.monthlyLimit, 1_000_000);
      if (nextLimit === null) {
        res.status(400).json({ error: 'Invalid monthly limit.' });
        return;
      }
      settings.monthlyLimit = nextLimit;
    }
    // Settings only: writing the whole card here could put back a balance that a load or unload
    // changed in the meantime, making or losing money.
    await db.updateCardSettings(card.id, user.id, settings);
    const updated = (await db.getCardByIdForUser(card.id, user.id)) ?? card;
    res.json({ card: toPublicCard(updated), snapshot: await buildSnapshot(user) });
  }));

  app.post('/api/recipients', requireAuth, asyncHandler(async (req, res) => {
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
    await db.insertRecipient(recipient);
    res.status(201).json({ recipient, snapshot: await buildSnapshot(user) });
  }));

  app.delete('/api/recipients/:id', requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const deleted = await db.deleteRecipient(sanitizeText(req.params.id, 48), user.id);
    if (!deleted) {
      res.status(404).json({ error: 'Recipient not found.' });
      return;
    }
    res.json({ snapshot: await buildSnapshot(user) });
  }));

  // ==================== MERCHANT GATEWAY KEYS, WEBHOOKS & WORKBENCH ====================
  /**
   * A key's allowed sites, as origins (https://shop.sl, no path), "*" for any site, or http://localhost
   * for testing. What is not one of these comes back in `invalid`.
   */
  function splitAllowedOrigins(raw: unknown): { valid: string[]; invalid: string[] } {
    const rawList: unknown[] = Array.isArray(raw)
      ? raw
      : typeof raw === 'string'
        ? raw.split(/[\s,]+/)
        : [];
    const valid: string[] = [];
    const invalid: string[] = [];
    for (const item of rawList) {
      const o = sanitizeText(item, 160);
      if (!o) continue;
      let origin: string | null = null;
      if (o === '*') origin = '*';
      else {
        try {
          const parsed = new URL(o);
          const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
          if (parsed.protocol === 'https:' || (local && parsed.protocol === 'http:')) origin = parsed.origin;
        } catch {
          origin = null;
        }
      }
      if (!origin) invalid.push(o);
      else if (!valid.includes(origin)) valid.push(origin);
    }
    return { valid: valid.slice(0, 10), invalid };
  }

  function parseAllowedOriginsInput(raw: unknown): string[] {
    return splitAllowedOrigins(raw).valid;
  }

  app.get('/api/gateway/keys', requireAuth, asyncHandler(async (_req, res) => {
    const user = res.locals.user as StoredUser;
    const keys = await db.getActiveKeysForUser(user.id);
    res.json({ keys: keys.map(toPublicGatewayKey) });
  }));

  app.post('/api/gateway/keys', walletSensitiveLimiter, requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const scaToken = sanitizeText(req.body?.scaToken, 128);
    const scaCheck = await consumeAndVerifySca(user.id, scaToken, 'key_manage', 'create', 0);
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

    await db.insertMerchantKey(record);

    if (webhookValidation.url) {
      const existingWebhooks = await db.getWebhooksForUser(user.id);
      if (!existingWebhooks.some((w) => w.url === webhookValidation.url)) {
        await db.insertWebhookEndpoint({
          id: newId('WHK'),
          ownerId: user.id,
          label: `${label} Webhook`,
          url: webhookValidation.url,
          mode: 'https',
          secret: webhookSecret,
          secretPrefix: webhookSecret.slice(0, 16) + '••••',
          events: [
            'checkout.session.created', 'payment.succeeded', 'payment.failed', 'payment.refunded',
            'payment.released', 'refund.payout.completed', 'refund.payout.failed', 'checkout.session.expired',
            'payout.completed', 'payout.failed',
          ],
          active: true,
          createdAt,
        });
      }
    }

    await recordSecurityEvent(user.id, 'gateway_key_created', scaCheck.method, 'success', `Created API key ${publicKey}`);
    res.status(201).json({
      key: toPublicGatewayKey(record),
      secretKey,
      webhookSecret,
    });
  }));

  app.patch('/api/integrations/keys/:id', walletSensitiveLimiter, requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const key = await db.getKeyByIdForUser(sanitizeText(req.params.id, 48), user.id);
    if (!key) {
      res.status(404).json({ error: 'API key not found.' });
      return;
    }
    const scaToken = sanitizeText(req.body?.scaToken, 128);
    const scaCheck = await consumeAndVerifySca(user.id, scaToken, 'key_manage', key.id.toLowerCase(), 0);
    if (scaCheck.ok === false) {
      res.status(403).json({ error: scaCheck.error });
      return;
    }

    if (typeof req.body?.label === 'string') {
      const cleanLabel = sanitizeText(req.body.label, 60);
      if (cleanLabel.length >= 2) key.label = cleanLabel;
    }
    if (req.body?.allowedOrigins !== undefined) {
      const { valid: parsed, invalid } = splitAllowedOrigins(req.body.allowedOrigins);
      if (invalid.length > 0) {
        res.status(400).json({ error: `Not a site address: ${invalid.slice(0, 3).join(', ')}. Use addresses like https://shop.sl.` });
        return;
      }
      if (parsed.length === 0) {
        res.status(400).json({ error: 'Provide at least one valid HTTPS origin (or * for sandbox testing).' });
        return;
      }
      key.allowedOrigins = parsed;
    }
    await db.updateMerchantKey(key);
    await recordSecurityEvent(user.id, 'gateway_key_updated', scaCheck.method, 'success', `Updated origins/label on ${key.publicKey}`);
    res.json({ key: toPublicGatewayKey(key) });
  }));

  app.post('/api/integrations/keys/:id/rotate', walletSensitiveLimiter, requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const key = await db.getKeyByIdForUser(sanitizeText(req.params.id, 48), user.id);
    if (!key) {
      res.status(404).json({ error: 'API key not found.' });
      return;
    }
    const scaToken = sanitizeText(req.body?.scaToken, 128);
    const scaCheck = await consumeAndVerifySca(user.id, scaToken, 'key_manage', key.id.toLowerCase(), 0);
    if (scaCheck.ok === false) {
      res.status(403).json({ error: scaCheck.error });
      return;
    }

    const nextSecretKey = `sk_anbarr_${crypto.randomBytes(24).toString('hex')}`;
    key.secretKeyHash = hashSha256(nextSecretKey);
    key.secretKeyPrefix = nextSecretKey.slice(0, 16) + '••••';
    await db.updateMerchantKey(key);
    await recordSecurityEvent(user.id, 'gateway_key_rotated', scaCheck.method, 'success', `Rotated secret for ${key.publicKey}`);
    res.json({ key: toPublicGatewayKey(key), secretKey: nextSecretKey });
  }));

  app.delete('/api/gateway/keys/:id', walletSensitiveLimiter, requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const key = await db.getKeyByIdForUser(sanitizeText(req.params.id, 48), user.id);
    if (!key) {
      res.status(404).json({ error: 'API key not found.' });
      return;
    }
    const scaToken = sanitizeText(req.body?.scaToken, 128);
    const scaCheck = await consumeAndVerifySca(user.id, scaToken, 'key_manage', key.id.toLowerCase(), 0);
    if (scaCheck.ok === false) {
      res.status(403).json({ error: scaCheck.error });
      return;
    }

    key.active = false;
    await db.updateMerchantKey(key);
    await recordSecurityEvent(user.id, 'gateway_key_revoked', scaCheck.method, 'success', `Revoked API key ${key.publicKey}`);
    res.json({ ok: true });
  }));

  app.get('/api/integrations/overview', requireAuth, asyncHandler(async (_req, res) => {
    const user = res.locals.user as StoredUser;
    await db.expireStaleMerchantSessions(user.id);
    const [keys, webhooks, deliveries, sessionsRes, sandboxInbox] = await Promise.all([
      db.getActiveKeysForUser(user.id),
      db.getWebhooksForUser(user.id),
      db.getDeliveriesForUser(user.id, 40),
      db.listMerchantSessions(user.id, { limit: 30 }),
      db.getSandboxInboxForUser(user.id, 25),
    ]);
    res.json({
      keys: keys.map(toPublicGatewayKey),
      webhooks: webhooks.map(toPublicWebhookEndpoint),
      deliveries: deliveries.map(toPublicWebhookDelivery),
      sessions: sessionsRes.sessions.map(toPublicSession),
      sandboxInbox: sandboxInbox.map((m) => ({
        id: m.id,
        eventId: m.eventId,
        eventType: m.eventType,
        signatureHeader: m.signatureHeader,
        signatureValid: m.signatureValid,
        payloadJson: m.payloadJson,
        createdAt: m.createdAt,
      })),
    });
  }));

  app.post('/api/integrations/webhooks', walletSensitiveLimiter, requireAuth, asyncHandler(async (req, res) => {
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
    await db.insertWebhookEndpoint(endpoint);
    await recordSecurityEvent(user.id, 'webhook_created', 'gateway', 'success', `Added webhook ${endpoint.url}`);
    res.status(201).json({
      webhook: toPublicWebhookEndpoint(endpoint),
      signingSecret: secret,
    });
  }));

  app.patch('/api/integrations/webhooks/:id', requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const endpoint = await db.getWebhookById(sanitizeText(req.params.id, 48));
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

    await db.updateWebhookEndpoint(endpoint);
    await recordSecurityEvent(user.id, 'webhook_updated', 'gateway', 'success', `Updated webhook ${endpoint.id}`);
    res.json({ webhook: toPublicWebhookEndpoint(endpoint), signingSecret: rotatedSecret });
  }));

  app.delete('/api/integrations/webhooks/:id', requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const removed = await db.deleteWebhookEndpoint(sanitizeText(req.params.id, 48), user.id);
    if (!removed) {
      res.status(404).json({ error: 'Webhook endpoint not found.' });
      return;
    }
    await recordSecurityEvent(user.id, 'webhook_deleted', 'gateway', 'success', `Deleted webhook ${removed.url}`);
    res.json({ ok: true });
  }));

  app.post('/api/integrations/webhooks/:id/test', walletSensitiveLimiter, requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const endpoint = await db.getWebhookById(sanitizeText(req.params.id, 48));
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

    await db.insertDelivery(delivery);
    await executeWebhookDeliveryAttempt(delivery);
    const updated = (await db.getDeliveryByIdForUser(delivery.id, user.id)) ?? delivery;
    res.json({ delivery: toPublicWebhookDelivery(updated) });
  }));

  app.post('/api/integrations/webhooks/deliveries/:id/redeliver', walletSensitiveLimiter, requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const delivery = await db.getDeliveryByIdForUser(sanitizeText(req.params.id, 48), user.id);
    if (!delivery) {
      res.status(404).json({ error: 'Webhook delivery record not found.' });
      return;
    }
    if (delivery.maxAttempts <= delivery.attemptCount) {
      delivery.maxAttempts = delivery.attemptCount + 1;
      await db.updateDelivery(delivery);
    }
    await executeWebhookDeliveryAttempt(delivery);
    const updated = (await db.getDeliveryByIdForUser(delivery.id, user.id)) ?? delivery;
    res.json({ delivery: toPublicWebhookDelivery(updated) });
  }));

  app.post('/api/integrations/sessions/:sessionId/expire', requireAuth, idemp('integrations:session:expire'), asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    const existing = await db.getCheckoutSessionById(cleanId);
    if (!existing || existing.merchantId !== user.id) {
      res.status(404).json({ error: 'Checkout session not found.' });
      return;
    }
    const { session, closed } = await closeOpenSession(cleanId);
    if (!closed || !session) {
      res.status(400).json({ error: `Cannot expire session with status "${session?.status}".` });
      return;
    }
    res.json({ session: toPublicSession(session) });
  }));

  app.post('/api/integrations/sessions/:sessionId/refund', walletSensitiveLimiter, requireAuth, idemp('integrations:session:refund'), asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    const existing = await db.getCheckoutSessionById(cleanId);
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
    const result = await executeGatewayRefund(cleanId, user.id, parsedAmount, req.body?.reason);
    if (result.ok === false) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({
      session: toPublicSession(result.session),
      refundAmount: result.refundAmount,
      snapshot: await buildSnapshot(user),
    });
  }));

  // ==================== SERVER-TO-SERVER PLATFORM REST API (/api/v1/*) ====================
  app.use('/api/v1', apiV1Limiter);

  app.post('/api/v1/checkout/sessions', requireSecretApiKey, idemp('v1:checkout:create'), asyncHandler(async (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const key = res.locals.merchantKey as StoredMerchantKey;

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
    // DealGuard: hold the whole payment until the merchant releases it.
    const escrow = req.body?.escrow === true;
    // The shop's own page that will show the checkout in a frame (embedded checkout). It must be
    // listed exactly on this key's allowed origins; "*" on the key is not enough.
    const rawEmbedOrigin = sanitizeText(req.body?.embedOrigin, 200);
    let embedOrigin: string | undefined;
    if (rawEmbedOrigin) {
      try {
        embedOrigin = new URL(rawEmbedOrigin).origin;
      } catch {
        embedOrigin = undefined;
      }
      if (!embedOrigin || embedAncestors({ parentOrigin: embedOrigin, allowedOrigins: key.allowedOrigins }).length === 0) {
        res.status(400).json({
          error: 'embedOrigin must be an https origin listed exactly in this API key\'s allowed origins.',
        });
        return;
      }
    }

    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid positive amount (SLE).' });
      return;
    }
    if (title.length < 2) {
      res.status(400).json({ error: 'Checkout title is required (min 2 characters).' });
      return;
    }

    const sessionRecord = await createCheckoutSessionRecord({
      merchant,
      key,
      amount,
      title,
      reference,
      customerEmail,
      metadata,
      returnUrl,
      cancelUrl,
      parentOrigin: embedOrigin,
      expiresInMinutes,
      escrow,
    });

    const host = (req.get('x-forwarded-host') || req.get('host') || 'localhost:3000').split(',')[0].trim();
    const proto = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
    const checkoutUrl = `${proto}://${host}/?mode=gateway&session=${encodeURIComponent(sessionRecord.id)}`;
    const embedUrl = embedOrigin ? `${proto}://${host}/embed/checkout/${encodeURIComponent(sessionRecord.id)}` : undefined;

    const responseBody = { session: toPublicSession(sessionRecord), checkoutUrl, ...(embedUrl ? { embedUrl } : {}) };
    res.status(201).json(responseBody);
  }));

  app.get('/api/v1/checkout/sessions', requireSecretApiKey, asyncHandler(async (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const status = sanitizeText(req.query.status, 20) || undefined;
    const reference = sanitizeText(req.query.reference, 64) || undefined;
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const result = await db.listMerchantSessions(merchant.id, { status, reference, limit, offset });
    res.json({
      sessions: result.sessions.map(toPublicSession),
      total: result.total,
      hasMore: result.hasMore,
    });
  }));

  /**
   * While the buyer or the shop waits on an open checkout, asks Monime whether its phone payment
   * finished, so it is marked paid even when the webhook never comes (and before it can expire).
   */
  async function finishWaitingPhonePayment(session: StoredCheckoutSession): Promise<StoredCheckoutSession> {
    if (session.status !== 'open' || !mobileMoney.available()) return session;
    const finished = await mobileMoney
      .checkWaitingCollections({ sessionId: session.id, limit: 3, budgetMs: 5_000 })
      .catch((err) => {
        console.warn('[mobile-money] checkout payment check failed:', err);
        return 0;
      });
    return finished > 0 ? ((await db.getCheckoutSessionById(session.id)) ?? session) : session;
  }

  app.get('/api/v1/checkout/sessions/:sessionId', requireSecretApiKey, asyncHandler(async (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    let sessionRecord = await db.getCheckoutSessionById(cleanId);
    if (!sessionRecord || sessionRecord.merchantId !== merchant.id) {
      res.status(404).json({ error: 'Checkout session not found.' });
      return;
    }
    sessionRecord = await finishWaitingPhonePayment(sessionRecord);
    if (sessionRecord.status === 'open' && Date.now() > Date.parse(sessionRecord.expiresAt)) {
      sessionRecord = (await closeOpenSession(cleanId, true)).session ?? sessionRecord;
    }
    const attempts = await db.listRailMovementsForSession(sessionRecord.id);
    const latest = attempts.filter((m) => m.kind === 'checkout_collection').pop();
    const refundPayouts = attempts.filter((m) => m.kind === 'refund_payout').map(publicMovement);
    res.json({
      session: toPublicSession(sessionRecord),
      mobileMoney: latest ? publicMovement(latest) : null,
      refundPayouts,
    });
  }));

  // Server-to-server: the merchant asks Anbarr Pay to collect this checkout from a phone.
  app.post('/api/v1/checkout/sessions/:sessionId/pay-mobile-money', requireSecretApiKey, asyncHandler(async (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    try {
      const key = mobileMoney.idempotencyKeyFrom(req.headers['idempotency-key']);
      const { movement, session } = await mobileMoney.startSessionCollection(merchant.id, cleanId, {
        channel: req.body?.network ?? req.body?.channel,
        phone: req.body?.phone,
        idempotencyKey: key,
      });
      const fresh = (await db.getCheckoutSessionById(session.id)) ?? session;
      res.status(movement.status === 'failed' ? 502 : 202).json({
        session: toPublicSession(fresh),
        mobileMoney: publicMovement(movement),
      });
    } catch (err) {
      sendMobileMoneyError(res, err);
    }
  }));

  // DealGuard: the merchant releases the held payment once the buyer has the goods.
  app.post('/api/v1/checkout/sessions/:sessionId/release', requireSecretApiKey, asyncHandler(async (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    try {
      const session = await mobileMoney.releaseEscrow(merchant.id, cleanId);
      res.json({ session: toPublicSession(session) });
    } catch (err) {
      sendMobileMoneyError(res, err);
    }
  }));

  app.post('/api/v1/checkout/sessions/:sessionId/expire', requireSecretApiKey, idemp('v1:checkout:expire'), asyncHandler(async (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    const existing = await db.getCheckoutSessionById(cleanId);
    if (!existing || existing.merchantId !== merchant.id) {
      res.status(404).json({ error: 'Checkout session not found.' });
      return;
    }
    const { session, closed } = await closeOpenSession(cleanId);
    if (!closed || !session) {
      res.status(400).json({ error: `Cannot expire session with status "${session?.status}".` });
      return;
    }
    res.json({ session: toPublicSession(session) });
  }));

  app.get('/api/v1/payments/:transactionId', requireSecretApiKey, asyncHandler(async (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const cleanTxId = sanitizeText(req.params.transactionId, 48).toUpperCase();
    const sessionRecord = await db.findCheckoutSessionForMerchant({
      merchantId: merchant.id,
      transactionId: cleanTxId,
    });
    const tx =
      (await db.findTransactionForMerchant(
        sessionRecord ? sessionRecord.id : cleanTxId,
        merchant.id,
      )) ?? (await db.findTransactionForMerchant(cleanTxId, merchant.id));

    if (!sessionRecord && !tx) {
      res.status(404).json({ error: 'Payment transaction not found.' });
      return;
    }
    res.json({
      payment: tx || null,
      session: sessionRecord ? toPublicSession(sessionRecord) : null,
    });
  }));

  app.post('/api/v1/refunds', requireSecretApiKey, idemp('v1:refund:create'), asyncHandler(async (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;

    const sessionId = sanitizeText(req.body?.sessionId, 48).toUpperCase();
    const transactionId = sanitizeText(req.body?.transactionId, 48).toUpperCase();
    const sessionRecord = await db.findCheckoutSessionForMerchant({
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

    const result = await executeGatewayRefund(sessionRecord.id, merchant.id, parsedAmount, req.body?.reason);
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
    res.status(201).json(responseBody);
  }));

  app.get('/api/v1/balance', requireSecretApiKey, asyncHandler(async (_req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const profile = await toPublicProfile(merchant);
    res.json({
      currency: 'SLE',
      available: profile.balance,
      reserved: profile.reservedBalance,
      escrowHeld: profile.escrowHeldBalance,
      merchantHandle: profile.handle,
    });
  }));

  // Pays an Anbarr Pay wallet or an Orange Money / Afrimoney number from the merchant's balance.
  app.post('/api/v1/payouts', requireSecretApiKey, asyncHandler(async (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    try {
      const key = mobileMoney.idempotencyKeyFrom(req.headers['idempotency-key']);
      const { payout, created } = await merchantPayouts.createPayout(merchant, req.body, key);
      res.status(created ? 201 : 200).json({ payout: publicPayout(payout) });
    } catch (err) {
      sendPayoutError(res, err);
    }
  }));

  // What a payout would cost, so the merchant can show the fee before asking.
  app.get('/api/v1/payouts/quote', requireSecretApiKey, asyncHandler(async (req, res) => {
    try {
      res.json({ quote: merchantPayouts.quote({
        amount: req.query.amount,
        destination: req.query.destination,
        feeBearer: req.query.feeBearer,
      }) });
    } catch (err) {
      sendPayoutError(res, err);
    }
  }));

  app.get('/api/v1/payouts', requireSecretApiKey, asyncHandler(async (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const payouts = await merchantPayouts.listPayouts(merchant, {
      reference: sanitizeText(req.query.reference, 64) || undefined,
      status: sanitizeText(req.query.status, 20) || undefined,
      limit: Number(req.query.limit) || 25,
      offset: Number(req.query.offset) || 0,
    });
    res.json({ payouts: payouts.map(publicPayout) });
  }));

  app.get('/api/v1/payouts/:payoutId', requireSecretApiKey, asyncHandler(async (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const payout = await merchantPayouts.getPayout(merchant, sanitizeText(req.params.payoutId, 48).toUpperCase());
    if (!payout) {
      res.status(404).json({ error: 'Payout not found.' });
      return;
    }
    res.json({ payout: publicPayout(payout) });
  }));

  // ---------------- wallet links ----------------

  function sendWalletLinkError(res: Response, err: unknown) {
    if (err instanceof WalletLinkError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }

  // Asks the account with this phone, email or @handle to approve, in their app, that this merchant
  // may pay it. The answer is the same whether or not an account matched. Only merchants enabled
  // for payouts may ask, so nobody else can send requests to people's apps.
  app.post('/api/v1/wallet-links', requireSecretApiKey, asyncHandler(async (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    if (!(await merchantPayouts.isAllowed(merchant))) {
      res.status(403).json({ error: 'Payouts are not enabled for this merchant account. Contact Anbarr Pay to turn them on.' });
      return;
    }
    try {
      res.status(201).json({ walletLink: await walletLinks.requestLink(merchant, req.body) });
    } catch (err) {
      sendWalletLinkError(res, err);
    }
  }));

  app.get('/api/v1/wallet-links/:linkId', requireSecretApiKey, asyncHandler(async (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const link = await walletLinks.getLink(merchant, sanitizeText(req.params.linkId, 48).toUpperCase());
    if (!link) {
      res.status(404).json({ error: 'Wallet link not found.' });
      return;
    }
    res.json({ walletLink: link });
  }));

  app.delete('/api/v1/wallet-links/:linkId', requireSecretApiKey, asyncHandler(async (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const link = await walletLinks.revokeLink(merchant, sanitizeText(req.params.linkId, 48).toUpperCase());
    if (!link) {
      res.status(404).json({ error: 'Wallet link not found.' });
      return;
    }
    res.json({ walletLink: link });
  }));

  app.get('/api/v1/webhooks/deliveries', requireSecretApiKey, asyncHandler(async (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
    const deliveries = await db.getDeliveriesForUser(merchant.id, limit);
    res.json({
      deliveries: deliveries.map(toPublicWebhookDelivery),
    });
  }));

  // ==================== EMBEDDED GATEWAY CHECKOUT SESSIONS ====================
  app.post('/api/gateway/sessions', gatewaySessionCreateLimiter, gatewayCreateIdempotency, asyncHandler(async (req, res) => {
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
      const allKeys = await db.getAllActiveKeys();
      key = allKeys.find((k) => verifySha256TimingSafe(bearerToken, k.secretKeyHash));
      if (!key) {
        res.status(401).json({ error: 'Invalid or revoked secret gateway key.' });
        return;
      }
      key.lastUsedAt = new Date().toISOString();
      await db.updateMerchantKey(key);
    } else if (publicKeyInput) {
      const found = await db.getKeyByPublicKey(publicKeyInput, true);
      if (!found) {
        res.status(404).json({ error: 'Merchant publishable key not found or revoked.' });
        return;
      }
      key = found;
      const sessionUser = await getSessionUser(req);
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

    const merchant = await db.getUserById(key.ownerId);
    if (!merchant) {
      res.status(404).json({ error: 'Merchant account not found.' });
      return;
    }

    const verifiedParentOrigin =
      rawParentOrigin && isOriginAllowed(rawParentOrigin, key.allowedOrigins)
        ? rawParentOrigin
        : undefined;

    const sessionRecord = await createCheckoutSessionRecord({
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
  }));

  app.get('/api/gateway/sessions/:sessionId', checkoutPollLimiter, asyncHandler(async (req, res) => {
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    let sessionRecord = await db.getCheckoutSessionById(cleanId);
    if (!sessionRecord) {
      res.status(404).json({ error: 'Checkout session not found.' });
      return;
    }
    sessionRecord = await finishWaitingPhonePayment(sessionRecord);
    if (sessionRecord.status === 'open' && Date.now() > Date.parse(sessionRecord.expiresAt)) {
      sessionRecord = (await closeOpenSession(cleanId, true)).session ?? sessionRecord;
    }
    res.json({ session: toPublicGatewayCheckoutView(sessionRecord) });
  }));

  // ==================== EMBEDDED CHECKOUT (pay inside the shop's page) ====================
  // The page itself is served by GET /embed/checkout/:sessionId further down. These calls come from
  // that page, on this site's own origin, so they need no CORS.
  const embeddedCheckout = createEmbeddedCheckout({
    db,
    findAccountsByPhone,
    normalizePhone: (raw) => accountPhone(raw) || null,
    isClosed: (u) => isClosedAccount(u),
    phoneCodesAvailable: () => otpChannels(IS_PROD).phone,
    phoneCodeLabel: () => (otpChannels(IS_PROD).phoneVia === 'whatsapp' ? 'a WhatsApp message' : 'a text'),
    sendCode: async ({ channel, destination, code, userName, fallbackEmail }) => {
      const sent = await dispatchPinResetOtp({ channel, destination, code, userName, isProd: IS_PROD, fallbackEmail });
      if (sent.ok === false) console.warn('[embed] checkout code not delivered:', sent.error);
      return sent;
    },
    background: keepAlive,
    hashCode: (code, salt) => hashPassword(code, salt),
    checkCode: (code, salt, hash) => verifyPassword(code, salt, hash),
    verifyPin: (user, pin) => verifyUserPinWithLockout(user, pin),
    isValidPin: (pin) => isValidPin(pin),
    verifyPasskey: (user, assertion) => verifyBiometricAssertionForUser(user, assertion),
    settle: async (payer, sessionId, method) => {
      // The buyer just passed a PIN or passkey check for this checkout, so issue the same one-use
      // authorization the checkout page gets from /authorize and settle through the same code.
      const sessionRecord = await db.getCheckoutSessionById(sessionId);
      if (!sessionRecord) return { status: 404, body: { error: 'Checkout session not found.' } };
      const scaToken = `sca_${crypto.randomBytes(24).toString('hex')}`;
      await db.saveScaAuthorization(hashSha256(scaToken), {
        userId: payer.id,
        action: 'gateway_pay',
        target: sessionRecord.id,
        amountMinor: toMinor(sessionRecord.amount),
        method,
        expiresAt: Date.now() + SCA_TTL_MS,
      });
      await recordSecurityEvent(payer.id, 'sca_authorized', method, 'success',
        `Embedded checkout confirmed for ${sessionRecord.id} (SLE ${sessionRecord.amount})`);
      return settleGatewayPayment(payer, sessionRecord.id, scaToken, { snapshot: false });
    },
    recordSecurityEvent: (userId, type, method, outcome, detail) => recordSecurityEvent(userId, type, method, outcome, detail),
    // Short balance: the same mobile-money top-up and KYC checks as the wallet's own "Add money".
    topUp: {
      available: (user) => mobileMoney.available() && mayUseMobileMoney(user),
      checkOutflowLimits: (user, amount) => checkOutflowLimits(user, amount),
      checkBalanceCap: (user, amount) => checkBalanceCap(user, amount),
      start: async (user, { amount, idempotencyKey }) => {
        try {
          // No phone: an open code that any Orange Money or Afrimoney number can pay.
          return await mobileMoney.startDeposit(user, { amount, idempotencyKey });
        } catch (err) {
          if (err instanceof MobileMoneyError) throw new EmbedError(err.message, err.status);
          throw err;
        }
      },
      findByKey: (userId, key) => db.getRailMovementByKey('deposit', userId, key),
      get: (id) => db.getRailMovement(id),
      view: (m) => publicMovement(m),
    },
    newId,
  });

  const embedRoute = (
    handler: (req: Request, sessionId: string) => Promise<unknown>,
  ) => asyncHandler(async (req, res) => {
    const sessionId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    try {
      res.json(await handler(req, sessionId));
    } catch (err) {
      if (err instanceof EmbedError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  app.post('/api/embed/sessions/:sessionId/identify', embedIdentifyLimiter, embedRoute((req, id) =>
    embeddedCheckout.identify(id, req.body?.identifier)));
  app.post('/api/embed/sessions/:sessionId/verify', embedVerifyLimiter, embedRoute((req, id) =>
    embeddedCheckout.verifyCode(id, sanitizeText(req.body?.challengeId, 48), req.body?.code)));
  app.post('/api/embed/sessions/:sessionId/passkey-options', embedVerifyLimiter, embedRoute((req, id) =>
    embeddedCheckout.passkeyOptions(id, sanitizeText(req.body?.challengeId, 48), req.body?.token, resolveRpContext(req).rpId)));
  app.post('/api/embed/sessions/:sessionId/pay', embedPayLimiter, embedRoute((req, id) =>
    embeddedCheckout.pay(id, sanitizeText(req.body?.challengeId, 48), req.body?.token, {
      method: req.body?.method,
      pin: req.body?.pin,
      passkey: typeof req.body?.passkey === 'object' && req.body.passkey ? req.body.passkey : undefined,
    })));
  // Short balance: add the difference from mobile money, then pay with the PIN as usual.
  app.post('/api/embed/sessions/:sessionId/top-up', embedTopUpLimiter, embedRoute((req, id) =>
    embeddedCheckout.startTopUp(id, sanitizeText(req.body?.challengeId, 48), req.body?.token)));
  app.post('/api/embed/sessions/:sessionId/top-up/status', embedTopUpStatusLimiter, embedRoute((req, id) =>
    embeddedCheckout.topUpStatus(id, sanitizeText(req.body?.challengeId, 48), req.body?.token, sanitizeText(req.body?.topUpId, 48))));

  app.post('/api/gateway/sessions/:sessionId/authorize', scaLimiter, requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    const sessionRecord = await db.getCheckoutSessionById(cleanId);
    if (!sessionRecord) {
      res.status(404).json({ error: 'Checkout session not found.' });
      return;
    }
    if (sessionRecord.status !== 'open') {
      res.status(400).json({ error: `Checkout session is already ${sessionRecord.status}.` });
      return;
    }
    if (Date.now() > Date.parse(sessionRecord.expiresAt)) {
      await closeOpenSession(cleanId, true);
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
      const pinCheck = await verifyUserPinWithLockout(user, pin);
      if (pinCheck.ok === false) {
        res.status(pinCheck.status).json({ error: pinCheck.error });
        return;
      }
    } else {
      const bioCheck = await verifyBiometricAssertionForUser(user, {
        challengeId: sanitizeText(req.body?.challengeId, 64),
        credentialId: sanitizeText(req.body?.credentialId, 512),
        clientDataJSON: typeof req.body?.clientDataJSON === 'string' ? req.body.clientDataJSON : '',
        authenticatorData: typeof req.body?.authenticatorData === 'string' ? req.body.authenticatorData : '',
        signature: typeof req.body?.signature === 'string' ? req.body.signature : '',
      });
      if (bioCheck.ok === false) {
        await recordSecurityEvent(user.id, 'login_failed', 'biometric', 'failure', `Gateway SCA rejected: ${bioCheck.error}`);
        res.status(401).json({ error: bioCheck.error });
        return;
      }
    }

    const scaToken = `sca_${crypto.randomBytes(24).toString('hex')}`;
    await db.saveScaAuthorization(hashSha256(scaToken), {
      userId: user.id,
      action: 'gateway_pay',
      target: sessionRecord.id,
      amountMinor: toMinor(sessionRecord.amount),
      method,
      expiresAt: Date.now() + SCA_TTL_MS,
    });
    await recordSecurityEvent(
      user.id,
      'sca_authorized',
      method,
      'success',
      `Dynamic-linked SCA issued for ${sessionRecord.id} (SLE ${sessionRecord.amount})`,
    );
    res.json({ scaToken, expiresInSeconds: 120 });
  }));

  app.post('/api/gateway/sessions/:sessionId/pay', walletSensitiveLimiter, requireAuth, idemp('gateway:session:pay'), asyncHandler(async (req, res) => {
    const payer = res.locals.user as StoredUser;
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    const scaToken = sanitizeText(req.body?.scaToken, 128);
    const { status, body } = await settleGatewayPayment(payer, cleanId, scaToken, { snapshot: true });
    res.status(status).json(body);
  }));

  /**
   * Pays an open checkout from the payer's wallet once they passed a PIN or fingerprint check for
   * exactly this checkout and amount (`scaToken`). The checkout page, the app's approval and the
   * embedded checkout (server/embeddedCheckout.ts) all settle here, so DealGuard and the refund
   * hold work the same whichever way the buyer paid.
   */
  async function settleGatewayPayment(
    payer: StoredUser,
    cleanId: string,
    scaToken: string,
    opts: { snapshot: boolean },
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    let auditFailureMessage: string | null = null;

    try {
      const result = await db.runInTransaction(async () => {
        const sessionRecord = await db.getCheckoutSessionById(cleanId, { forUpdate: true });
        if (!sessionRecord) throw new Error('NOT_FOUND:Checkout session not found.');
        if (sessionRecord.status !== 'open') {
          throw new Error(`BAD_REQUEST:Checkout session is already ${sessionRecord.status}.`);
        }
        if (Date.now() > Date.parse(sessionRecord.expiresAt)) {
          sessionRecord.status = 'expired';
          await db.updateCheckoutSession(sessionRecord);
          return { ok: false as const, status: 400, error: 'Checkout session expired.' };
        }

        const scaRecord = await db.consumeScaAuthorization(scaToken);
        if (
          !scaRecord ||
          scaRecord.userId !== payer.id ||
          scaRecord.action !== 'gateway_pay' ||
          scaRecord.target !== sessionRecord.id ||
          scaRecord.amountMinor !== toMinor(sessionRecord.amount)
        ) {
          auditFailureMessage = `Rejected gateway settlement for ${sessionRecord.id}: invalid or mismatched SCA token`;
          throw new Error('FORBIDDEN:Strong Customer Authentication (PIN or fingerprint) is required before payment.');
        }

        if (sessionRecord.merchantId === payer.id) {
          throw new Error('BAD_REQUEST:Switch to a buyer account to pay your own merchant checkout.');
        }

        const lockedUsers = await db.getUsersByIdsForUpdate([payer.id, sessionRecord.merchantId]);
        const freshPayer = lockedUsers.get(payer.id)!;
        const limitCheck = await checkOutflowLimits(freshPayer, sessionRecord.amount);
        if (limitCheck.ok === false) throw new Error(`BAD_REQUEST:${limitCheck.error}`);

        const amountMinor = toMinor(sessionRecord.amount);
        if (toMinor(freshPayer.balance) < amountMinor) {
          throw new Error('BAD_REQUEST:Insufficient Anbarr Pay wallet balance.');
        }

        const merchant = lockedUsers.get(sessionRecord.merchantId);
        if (!merchant) throw new Error('NOT_FOUND:Merchant wallet unavailable.');

        // DealGuard holds the whole payment until the merchant releases it. Otherwise hold 15%
        // in the merchant refund reserve so partial/dispute refunds remain liquid.
        const reserveMinor = sessionRecord.escrow ? amountMinor : Math.round((amountMinor * RESERVE_BPS) / 10_000);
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
          status: sessionRecord.escrow ? 'in_escrow' : 'completed',
          amount: sessionRecord.amount,
          fee: 0,
          direction: 'credit',
          channel: 'anbarr',
          counterpartyName: freshPayer.name,
          counterpartyHandle: '@' + freshPayer.handle,
          note: sessionRecord.escrow
            ? `Gateway checkout · ${sessionRecord.title} (on hold until the buyer receives it)`
            : `Gateway checkout · ${sessionRecord.title} (SLE ${fromMinor(reserveMinor).toFixed(2)} held ${REFUND_HOLD_DAYS} days for refunds)`,
          orderId: sessionRecord.id,
          createdAt: nowIso,
          balanceAfter: merchant.balance,
        };

        const key = await db.getKeyByPublicKey(sessionRecord.publicKey, false);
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
        sessionRecord.paidVia = 'wallet';
        if (sessionRecord.escrow) sessionRecord.escrowStatus = 'held';
        sessionRecord.reservedAmount = fromMinor(reserveMinor);
        sessionRecord.payerId = freshPayer.id;
        sessionRecord.payerHandle = '@' + freshPayer.handle;
        sessionRecord.transactionId = payerTx.id;
        sessionRecord.proofSignature = proofSignature;
        sessionRecord.paidAt = nowIso;

        await db.updateUser(freshPayer);
        await db.updateUser(merchant);
        await db.updateCheckoutSession(sessionRecord);
        await db.insertTransaction(payerTx);
        await db.insertTransaction(merchantTx);
        await recordSecurityEvent(
          freshPayer.id,
          'gateway_payment',
          scaRecord.method,
          'success',
          `Settled ${sessionRecord.id} (SLE ${sessionRecord.amount}) to ${sessionRecord.merchantHandle}`,
        );

        return { ok: true as const, sessionRecord, payerTx, proofSignature, proofPayload, freshPayer, merchantId: merchant.id };
      });

      if (result.ok === false) {
        return { status: result.status, body: { error: result.error } };
      }

      await dispatchMerchantWebhookEvent(
        result.merchantId,
        'payment.succeeded',
        result.proofPayload,
        result.sessionRecord.id,
      );

      return {
        status: 201,
        body: {
          session: toPublicSession(result.sessionRecord),
          transaction: result.payerTx,
          proofSignature: result.proofSignature,
          ...(opts.snapshot ? { snapshot: await buildSnapshot(result.freshPayer) } : {}),
        },
      };
    } catch (err) {
      if (auditFailureMessage) {
        await recordSecurityEvent(payer.id, 'login_failed', 'gateway', 'blocked', auditFailureMessage).catch(() => {});
      }
      const rawMsg = err instanceof Error ? err.message : 'BAD_REQUEST:Payment failed.';
      const [code, ...rest] = rawMsg.split(':');
      const msg = rest.length > 0 ? rest.join(':') : rawMsg;
      const status = code === 'NOT_FOUND' ? 404 : code === 'FORBIDDEN' ? 403 : 400;
      return { status, body: { error: msg } };
    }
  }

  // ==================== APPROVE IN THE APP (no sign-in on the checkout page) ====================
  // The buyer types their phone number on the checkout page; the payment shows up in their
  // Anbarr Pay app, where they approve it with their PIN (the same /authorize and /pay as above).
  const APPROVAL_REQUESTS_PER_SESSION = 3;

  // A number that more than one account uses names nobody: the request goes to no app.
  const findAccountByPhone = async (raw: unknown): Promise<StoredUser | null> => {
    const open = (await findAccountsByPhone(raw)).filter((u) => !isClosedAccount(u));
    return open.length === 1 ? open[0] : null;
  };

  /** Shows an open checkout in the app of the account with this phone number. */
  const sendToBuyersApp = async (
    sessionRecord: StoredCheckoutSession | null,
    phone: unknown,
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    if (!sessionRecord) return { status: 404, body: { error: 'Checkout session not found.' } };
    if (sessionRecord.status !== 'open' || Date.now() > Date.parse(sessionRecord.expiresAt)) {
      return { status: 400, body: { error: 'This checkout is no longer open. Go back to the shop and start again.' } };
    }
    if (!accountPhone(phone)) {
      return { status: 400, body: { error: 'Enter the phone number on your Anbarr Pay account, e.g. 076 123456.' } };
    }
    if ((sessionRecord.approvalRequests ?? 0) >= APPROVAL_REQUESTS_PER_SESSION) {
      return { status: 429, body: { error: 'This checkout has been sent to an app too many times. Sign in on this page instead.' } };
    }

    const payer = await findAccountByPhone(phone);
    // Each request replaces the one before, answer included. A number without an account clears
    // it just the same, so the checkout never shows whether a number has one.
    const known = Boolean(payer && payer.id !== sessionRecord.merchantId);
    // Only the approval fields, and only while the checkout is open: it may have been paid since it
    // was read, and writing the whole row back would reopen it.
    const stillOpen = await db.updateCheckoutApproval(sessionRecord.id, {
      approvalRequests: (sessionRecord.approvalRequests ?? 0) + 1,
      approvalUserId: known ? payer!.id : null,
      approvalRequestedAt: known ? new Date().toISOString() : null,
      approvalDeclined: false,
    });
    if (!stillOpen) {
      return { status: 400, body: { error: 'This checkout is no longer open. Go back to the shop and start again.' } };
    }
    return { status: 200, body: { sent: true, expiresAt: sessionRecord.expiresAt } };
  };

  app.post('/api/gateway/sessions/:sessionId/request-approval', approvalRequestLimiter, asyncHandler(async (req, res) => {
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    const { status, body } = await sendToBuyersApp(await db.getCheckoutSessionById(cleanId), req.body?.phone);
    res.status(status).json(body);
  }));

  // The same from the shop's own server: the buyer typed their number in the shop's checkout and
  // never has to open this one. All of a shop's buyers share its address, so this is limited per
  // checkout and by the /api/v1 limit instead of per address.
  app.post('/api/v1/checkout/sessions/:sessionId/request-approval', requireSecretApiKey, asyncHandler(async (req, res) => {
    const merchant = res.locals.merchantUser as StoredUser;
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    const sessionRecord = await db.getCheckoutSessionById(cleanId);
    const own = sessionRecord && sessionRecord.merchantId === merchant.id ? sessionRecord : null;
    const { status, body } = await sendToBuyersApp(own, req.body?.phone);
    res.status(status).json(body);
  }));

  app.get('/api/shop-approvals', requireAuth, asyncHandler(async (_req, res) => {
    const user = res.locals.user as StoredUser;
    const nowIso = new Date().toISOString();
    const open = await db.listApprovalRequests(user.id, nowIso);
    res.json({ requests: open.map(toShopApproval) });
  }));

  // A shop asked to link this account for payouts; the holder answers in the app.
  app.get('/api/wallet-links', requireAuth, asyncHandler(async (_req, res) => {
    const user = res.locals.user as StoredUser;
    res.json({ requests: await walletLinks.listRequests(user) });
  }));

  app.post('/api/wallet-links/:linkId/approve', pinVerifyLimiter, requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    if (!isValidPin(pin)) {
      res.status(400).json({ error: 'Enter your PIN to approve.' });
      return;
    }
    const check = await verifyUserPinWithLockout(user, pin);
    if (check.ok === false) {
      res.status(check.status).json({ error: check.error });
      return;
    }
    try {
      const link = await walletLinks.decide(user, sanitizeText(req.params.linkId, 48).toUpperCase(), true);
      const merchant = await db.getUserById(link.merchantId);
      await recordSecurityEvent(user.id, 'merchant_payout', 'pin', 'success',
        `Linked this account to ${merchant?.name ?? 'a shop'} for payouts (${link.id})`);
      res.json({ approved: true });
    } catch (err) {
      sendWalletLinkError(res, err);
    }
  }));

  app.post('/api/wallet-links/:linkId/decline', requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    try {
      await walletLinks.decide(user, sanitizeText(req.params.linkId, 48).toUpperCase(), false);
      res.json({ declined: true });
    } catch (err) {
      sendWalletLinkError(res, err);
    }
  }));

  app.post('/api/shop-approvals/:sessionId/decline', requireAuth, asyncHandler(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const cleanId = sanitizeText(req.params.sessionId, 48).toUpperCase();
    const sessionRecord = await db.getCheckoutSessionById(cleanId);
    if (!sessionRecord || sessionRecord.approvalUserId !== user.id) {
      res.status(404).json({ error: 'Payment request not found.' });
      return;
    }
    if (sessionRecord.status === 'open') {
      // A no-op if it was paid in the meantime, instead of reopening it.
      await db.updateCheckoutApproval(sessionRecord.id, { approvalDeclined: true });
    }
    res.json({ declined: true });
  }));

  if (guard && monitorStore) {
    app.use(
      '/api/admin',
      createAdminRouter({
        store: monitorStore,
        guard,
        requireAuth,
        unlockLimiter: pinVerifyLimiter,
        checkPin: verifyUserPinWithLockout,
        endSessions: (userId) => db.revokeAllUserSessions(userId),
        setKycTier: async (userId, tier) => {
          const target = await db.getUserById(userId);
          if (!target) return false;
          target.kycTier = tier;
          await db.updateUserSecurityState(target);
          return true;
        },
        clientIp: extractClientIp,
        fundraisers: fundraiserAdmin(db),
        loans: loanAdmin(db, options.osusuToday),
      }),
    );
  }

  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (err instanceof AccountHeldError) {
      res.status(403).json({ error: err.message });
      return;
    }
    const status = Number((err as { status?: unknown })?.status);
    if (status >= 400 && status < 500) {
      res.status(status).json({ error: 'That request could not be read. Please try again.' });
      return;
    }
    // The cause stays in the server log; people only learn that it failed.
    console.error('Unhandled API error:', err);
    res.status(503).json({ error: 'Service temporarily unavailable. Please try again shortly.' });
  });

  // Persistent PostgreSQL-backed webhook retry worker
  let retryTimer: NodeJS.Timeout | null = null;
  let railSweepTimer: NodeJS.Timeout | null = null;
  if (!options.disableWorker && mobileMoney.available()) {
    railSweepTimer = setInterval(() => {
      void mobileMoney.sweepUnsentPayouts().catch((err) => console.error('Rail sweep error:', err));
    }, 60_000);
  }
  if (!options.disableWorker) {
    retryTimer = setInterval(() => {
      void db
        .claimDueWebhookDeliveries(10)
        .then((due) => {
          for (const delivery of due) {
            void executeWebhookDeliveryAttempt(delivery).catch((err) =>
              console.error('Webhook retry delivery error:', err),
            );
          }
        })
        .catch((err) => {
          console.error('Webhook retry polling error:', err);
        });
    }, 5000);
    retryTimer.unref();
  }

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // A fundraiser's public page: the web app, with that fundraiser's title, story and photo in
  // the HTML head so shared links show a proper preview. (On Vercel, vercel.json sends /f/* here.)
  let devIndexHtml: ((url: string) => Promise<string>) | null = null;
  // The embedded checkout page. Served here rather than as a static file so it can say which one
  // site may show it in a frame: the shop origin this checkout was created for, and nobody else.
  app.get('/embed/checkout/:sessionId', asyncHandler(async (req, res, next) => {
    const host = (req.get('host') || 'anbarrpay.com').split(',')[0].trim();
    const proto = /^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? 'http' : 'https';
    const template = devIndexHtml ? await devIndexHtml(req.originalUrl) : await loadIndexTemplate(`${proto}://${host}`);
    if (!template) {
      next();
      return;
    }
    const sessionRecord = await db.getCheckoutSessionById(sanitizeText(req.params.sessionId, 48).toUpperCase());
    const ancestors = embedAncestors(sessionRecord);
    // An unknown checkout still gets the page (it shows its own error) but may not be framed at all.
    for (const [name, value] of Object.entries(embedFrameHeaders(template, ancestors, { strict: IS_PROD }))) {
      res.setHeader(name, value);
    }
    res.status(ancestors.length ? 200 : 404).send(template);
  }));

  app.get('/f/:id', asyncHandler(async (req, res, next) => {
    const host = (req.get('host') || 'anbarrpay.com').split(',')[0].trim();
    const proto = /^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? 'http' : 'https';
    // Link previews always name the real site, whatever Host header a request carries.
    const origin = IS_PROD ? (process.env.PUBLIC_SITE_URL?.trim() || 'https://anbarrpay.com') : `${proto}://${host}`;
    const template = devIndexHtml ? await devIndexHtml(req.originalUrl) : await loadIndexTemplate(`${proto}://${host}`);
    if (!template) {
      next();
      return;
    }
    const fundraiser = await db.getFundraiserById(fundraiserIdFrom(req.params.id));
    const found = Boolean(fundraiser && (fundraiser.status === 'active' || fundraiser.status === 'completed'));
    res.status(found ? 200 : 404);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60');
    res.send(renderFundraiserHtml(template, fundraiser, origin));
  }));

  if (options.attachVite !== false) {
    if (!IS_PROD) {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true, hmr: false, ws: false },
        appType: 'spa',
      });
      devIndexHtml = (url) => vite.transformIndexHtml(url, fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8'));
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
      if (railSweepTimer) clearInterval(railSweepTimer);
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
