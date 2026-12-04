import 'dotenv/config';
if (!process.env.DISABLE_HMR) {
  process.env.DISABLE_HMR = 'true';
}
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';

const PORT = 3000;
const HOST = '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_FILE = path.resolve(DATA_DIR, 'anbarr-store.json');
if (!STORE_FILE.startsWith(DATA_DIR + path.sep)) {
  throw new Error('Invalid data store path');
}

interface StoredBiometricCredential {
  id: string;
  publicKeySpki: string;
  algorithm: number;
  counter: number;
  deviceLabel: string;
  createdAt: string;
}

interface StoredUser {
  id: string;
  name: string;
  handle: string;
  email: string;
  phone: string;
  role: 'buyer' | 'merchant';
  kycTier: 'standard' | 'verified';
  idReference?: string;
  passwordHash: string;
  passwordSalt: string;
  pinHash?: string;
  pinSalt?: string;
  failedPinAttempts?: number;
  pinLockedUntil?: number;
  biometricCredentials?: StoredBiometricCredential[];
  balance: number;
  createdAt: string;
}

interface StoredTransaction {
  id: string;
  userId: string;
  type:
    | 'deposit'
    | 'withdrawal'
    | 'transfer_out'
    | 'transfer_in'
    | 'escrow_hold'
    | 'escrow_release'
    | 'escrow_refund'
    | 'card_load'
    | 'card_unload'
    | 'bill_payment';
  status: 'completed' | 'in_escrow' | 'refunded';
  amount: number;
  fee: number;
  direction: 'credit' | 'debit';
  channel: 'anbarr' | 'orange' | 'africell' | 'qmoney' | 'bank';
  counterpartyName: string;
  counterpartyHandle?: string;
  note: string;
  orderId?: string;
  receiptToken?: string;
  createdAt: string;
  balanceAfter: number;
}

interface StoredListing {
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

interface StoredOrder {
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

interface StoredPaymentRequest {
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

interface StoredCard {
  id: string;
  userId: string;
  label: string;
  last4: string;
  maskedNumber: string;
  fullNumber: string;
  expiry: string;
  cvv: string;
  balance: number;
  monthlyLimit: number;
  frozen: boolean;
  createdAt: string;
}

interface StoredRecipient {
  id: string;
  ownerId: string;
  name: string;
  handleOrAccount: string;
  channel: 'anbarr' | 'orange' | 'africell' | 'qmoney' | 'bank';
  createdAt: string;
}

interface StoredMeter {
  id: string;
  ownerId: string;
  provider: 'EDSA' | 'NRA' | 'GUMA' | 'Airtime';
  accountNumber: string;
  label: string;
  createdAt: string;
}

interface StoreData {
  users: StoredUser[];
  transactions: StoredTransaction[];
  listings: StoredListing[];
  orders: StoredOrder[];
  paymentRequests: StoredPaymentRequest[];
  cards: StoredCard[];
  recipients: StoredRecipient[];
  meters: StoredMeter[];
}

interface SessionRecord {
  userId: string;
  expiresAt: number;
}

interface WebAuthnChallengeRecord {
  challenge: string;
  challengeId: string;
  userId?: string;
  rpId: string;
  type: 'register' | 'login';
  expiresAt: number;
}

const sessions = new Map<string, SessionRecord>();
const webauthnChallenges = new Map<string, WebAuthnChallengeRecord>();

function emptyStore(): StoreData {
  return {
    users: [],
    transactions: [],
    listings: [],
    orders: [],
    paymentRequests: [],
    cards: [],
    recipients: [],
    meters: [],
  };
}

function loadStore(): StoreData {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(STORE_FILE)) {
      const initial = emptyStore();
      fs.writeFileSync(STORE_FILE, JSON.stringify(initial, null, 2), 'utf8');
      return initial;
    }
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoreData>;
    return {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      transactions: Array.isArray(parsed.transactions) ? parsed.transactions : [],
      listings: Array.isArray(parsed.listings) ? parsed.listings : [],
      orders: Array.isArray(parsed.orders) ? parsed.orders : [],
      paymentRequests: Array.isArray(parsed.paymentRequests) ? parsed.paymentRequests : [],
      cards: Array.isArray(parsed.cards) ? parsed.cards : [],
      recipients: Array.isArray(parsed.recipients) ? parsed.recipients : [],
      meters: Array.isArray(parsed.meters) ? parsed.meters : [],
    };
  } catch {
    return emptyStore();
  }
}

const store: StoreData = loadStore();

function saveStore(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to persist store:', err);
  }
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function parsePositiveAmount(raw: unknown, max = 10_000_000): number | null {
  const num =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string'
        ? Number(raw.replace(/,/g, '').trim())
        : NaN;
  if (!Number.isFinite(num) || num <= 0 || num > max) {
    return null;
  }
  return roundMoney(num);
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

function normalizeHandle(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase().replace(/^@+/, '').replace(/[^a-z0-9_]/g, '');
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const computed = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

function createSession(userId: string): string {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, {
    userId,
    expiresAt: Date.now() + 24 * 60 * 60 * 1000,
  });
  return token;
}

function getSessionUser(req: Request): StoredUser | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  if (Date.now() > session.expiresAt) {
    sessions.delete(token);
    return null;
  }
  return store.users.find((u) => u.id === session.userId) ?? null;
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const user = getSessionUser(req);
  if (!user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  res.locals.user = user;
  next();
}

function isValidSixDigitPin(pin: unknown): pin is string {
  return typeof pin === 'string' && /^\d{6}$/.test(pin);
}

function verifyUserPinWithLockout(
  user: StoredUser,
  pin: string,
): { ok: true } | { ok: false; status: number; error: string } {
  const now = Date.now();
  if (user.pinLockedUntil && now < user.pinLockedUntil) {
    const secs = Math.max(1, Math.ceil((user.pinLockedUntil - now) / 1000));
    return {
      ok: false,
      status: 429,
      error: `Too many failed PIN attempts. Try again in ${secs}s or sign in with password.`,
    };
  }
  if (!user.pinHash || !user.pinSalt) {
    return { ok: false, status: 400, error: '6-digit PIN has not been set up for this account.' };
  }
  if (!verifyPassword(pin, user.pinSalt, user.pinHash)) {
    const nextAttempts = (user.failedPinAttempts || 0) + 1;
    user.failedPinAttempts = nextAttempts;
    if (nextAttempts >= 5) {
      user.pinLockedUntil = now + 5 * 60 * 1000;
      saveStore();
      return {
        ok: false,
        status: 429,
        error: 'Too many failed PIN attempts. PIN locked for 5 minutes.',
      };
    }
    saveStore();
    return {
      ok: false,
      status: 401,
      error: `Incorrect 6-digit PIN (${5 - nextAttempts} attempts remaining).`,
    };
  }
  user.failedPinAttempts = 0;
  user.pinLockedUntil = undefined;
  saveStore();
  return { ok: true };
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

function toPublicProfile(user: StoredUser) {
  const escrowHeldBalance = roundMoney(
    store.orders
      .filter((o) => o.buyerId === user.id && o.status === 'in_escrow')
      .reduce((acc, o) => acc + o.totalAmount, 0),
  );
  return {
    id: user.id,
    name: user.name,
    handle: '@' + user.handle,
    email: user.email,
    phone: user.phone,
    role: user.role,
    kycTier: user.kycTier || 'standard',
    idReference: user.idReference,
    hasPin: Boolean(user.pinHash && user.pinSalt),
    biometricsEnabled: (user.biometricCredentials?.length ?? 0) > 0,
    biometricDevices: (user.biometricCredentials ?? []).map((c) => ({
      id: c.id,
      deviceLabel: c.deviceLabel,
      createdAt: c.createdAt,
    })),
    balance: roundMoney(user.balance),
    escrowHeldBalance,
    createdAt: user.createdAt,
  };
}

function buildSnapshot(user: StoredUser) {
  const userTxs = store.transactions
    .filter((t) => t.userId === user.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return {
    user: toPublicProfile(user),
    transactions: userTxs.slice(0, 15),
    totalTransactions: userTxs.length,
    orders: store.orders
      .filter((o) => o.buyerId === user.id || o.sellerId === user.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    paymentRequests: store.paymentRequests
      .filter((p) => p.creatorId === user.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    cards: store.cards
      .filter((c) => c.userId === user.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    recipients: store.recipients
      .filter((r) => r.ownerId === user.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    meters: store.meters
      .filter((m) => m.ownerId === user.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  };
}

function newId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function generateCardDetails() {
  const digits = Array.from({ length: 12 }, () => crypto.randomInt(0, 10)).join('');
  const fullRaw = '4520' + digits;
  const fullNumber = fullRaw.replace(/(.{4})/g, '$1 ').trim();
  const last4 = fullRaw.slice(-4);
  const maskedNumber = `•••• •••• •••• ${last4}`;
  const now = new Date();
  const expMonth = String(now.getMonth() + 1).padStart(2, '0');
  const expYear = String((now.getFullYear() + 3) % 100).padStart(2, '0');
  const cvv = String(crypto.randomInt(100, 1000));
  return { fullNumber, last4, maskedNumber, expiry: `${expMonth}/${expYear}`, cvv };
}

function generateUtilityToken(): string {
  const groups = Array.from({ length: 5 }, () =>
    String(crypto.randomInt(1000, 10000)),
  );
  return groups.join('-');
}

function computeTransferFee(channel: string, amount: number): number {
  if (channel === 'anbarr') return 0;
  if (channel === 'bank') return 0;
  // Transparent 0.5% cap at SLE 25 for cross-network mobile money payouts
  return Math.min(25, roundMoney(amount * 0.005));
}

const VALID_CHANNELS = new Set(['anbarr', 'orange', 'africell', 'qmoney', 'bank']);
const VALID_CATEGORIES = new Set(['Goods', 'Services', 'Wholesale', 'Digital']);
const VALID_PROVIDERS = new Set(['EDSA', 'NRA', 'GUMA', 'Airtime']);

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/auth/register', (req, res) => {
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

    if (store.users.some((u) => u.handle === handle)) {
      res.status(409).json({ error: 'That @handle is already registered.' });
      return;
    }
    if (store.users.some((u) => u.email === email)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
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
      balance: 0,
      createdAt: new Date().toISOString(),
    };

    store.users.push(user);
    saveStore();
    const token = createSession(user.id);
    res.status(201).json({ token, snapshot: buildSnapshot(user) });
  });

  app.post('/api/auth/login', (req, res) => {
    const identifier = sanitizeText(req.body?.identifier, 120).toLowerCase();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!identifier || !password) {
      res.status(400).json({ error: 'Email or @handle and password are required.' });
      return;
    }

    const cleanHandle = identifier.replace(/^@+/, '');
    const user = store.users.find(
      (u) => u.email === identifier || u.handle === cleanHandle,
    );
    if (!user || !verifyPassword(password, user.passwordSalt, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid credentials.' });
      return;
    }

    user.failedPinAttempts = 0;
    user.pinLockedUntil = undefined;
    saveStore();
    const token = createSession(user.id);
    res.json({ token, snapshot: buildSnapshot(user) });
  });

  app.post('/api/auth/login-pin', (req, res) => {
    const identifier = sanitizeText(req.body?.identifier, 120).toLowerCase();
    const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    if (!identifier || !isValidSixDigitPin(pin)) {
      res.status(400).json({ error: 'Account @handle or email and 6-digit PIN are required.' });
      return;
    }

    const cleanHandle = identifier.replace(/^@+/, '');
    const user = store.users.find(
      (u) => u.email === identifier || u.handle === cleanHandle,
    );
    if (!user) {
      res.status(401).json({ error: 'Account not found.' });
      return;
    }

    const check = verifyUserPinWithLockout(user, pin);
    if (check.ok === false) {
      res.status(check.status).json({ error: check.error });
      return;
    }

    const token = createSession(user.id);
    res.json({ token, snapshot: buildSnapshot(user) });
  });

  app.post('/api/auth/pin', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    const currentPin = typeof req.body?.currentPin === 'string' ? req.body.currentPin.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!isValidSixDigitPin(pin)) {
      res.status(400).json({ error: 'PIN must be exactly 6 digits.' });
      return;
    }

    if (user.pinHash && user.pinSalt) {
      let authorized = false;
      if (password && verifyPassword(password, user.passwordSalt, user.passwordHash)) {
        authorized = true;
      } else if (isValidSixDigitPin(currentPin)) {
        const check = verifyUserPinWithLockout(user, currentPin);
        if (check.ok === false) {
          res.status(check.status).json({ error: check.error });
          return;
        }
        authorized = true;
      }
      if (!authorized) {
        res.status(401).json({ error: 'Enter your current 6-digit PIN or password to update PIN.' });
        return;
      }
    }

    const salt = crypto.randomBytes(16).toString('hex');
    user.pinSalt = salt;
    user.pinHash = hashPassword(pin, salt);
    user.failedPinAttempts = 0;
    user.pinLockedUntil = undefined;
    saveStore();
    res.json({ snapshot: buildSnapshot(user) });
  });

  app.post('/api/auth/verify-pin', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    if (!isValidSixDigitPin(pin)) {
      res.status(400).json({ error: 'Enter a valid 6-digit PIN.' });
      return;
    }
    const check = verifyUserPinWithLockout(user, pin);
    if (check.ok === false) {
      res.status(check.status).json({ error: check.error });
      return;
    }
    res.json({ ok: true, snapshot: buildSnapshot(user) });
  });

  app.post('/api/auth/biometric/register/options', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const { rpId } = resolveRpContext(req);
    const now = Date.now();
    for (const [key, entry] of webauthnChallenges.entries()) {
      if (now > entry.expiresAt) webauthnChallenges.delete(key);
    }
    const challenge = crypto.randomBytes(32).toString('base64url');
    const challengeId = newId('CHG');
    webauthnChallenges.set(challengeId, {
      challenge,
      challengeId,
      userId: user.id,
      rpId,
      type: 'register',
      expiresAt: now + 5 * 60 * 1000,
    });

    res.json({
      challengeId,
      options: {
        challenge,
        rp: { name: 'Anbarr Pay', id: rpId },
        user: {
          id: Buffer.from(user.id, 'utf8').toString('base64url'),
          name: '@' + user.handle,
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
        excludeCredentials: (user.biometricCredentials ?? []).map((c) => ({
          id: c.id,
          type: 'public-key',
        })),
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
    const algorithm = Number(req.body?.algorithm ?? -7);
    const deviceLabel = sanitizeText(req.body?.deviceLabel, 60) || 'Device Biometrics';

    const record = webauthnChallenges.get(challengeId);
    webauthnChallenges.delete(challengeId);
    if (!record || record.type !== 'register' || record.userId !== user.id || Date.now() > record.expiresAt) {
      res.status(400).json({ error: 'Biometric registration challenge expired. Try again.' });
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
        res.status(400).json({ error: 'Biometric client attestation failed validation.' });
        return;
      }

      const authData = Buffer.from(authenticatorData, 'base64url');
      if (authData.length < 37) {
        res.status(400).json({ error: 'Invalid authenticator data.' });
        return;
      }
      const expectedRpHash = crypto.createHash('sha256').update(record.rpId).digest();
      if (!crypto.timingSafeEqual(authData.subarray(0, 32), expectedRpHash)) {
        res.status(400).json({ error: 'Biometric RP ID mismatch.' });
        return;
      }
      if ((authData[32] & 0x01) === 0) {
        res.status(400).json({ error: 'User presence was not verified.' });
        return;
      }
      const counter = authData.readUInt32BE(33);

      // Validate SPKI public key parses cleanly
      crypto.createPublicKey({
        key: Buffer.from(publicKeySpki, 'base64url'),
        format: 'der',
        type: 'spki',
      });

      const list = user.biometricCredentials ?? [];
      if (!list.some((c) => c.id === credentialId)) {
        list.push({
          id: credentialId,
          publicKeySpki,
          algorithm: Number.isFinite(algorithm) ? algorithm : -7,
          counter,
          deviceLabel,
          createdAt: new Date().toISOString(),
        });
      }
      user.biometricCredentials = list;
      saveStore();
      res.json({ snapshot: buildSnapshot(user) });
    } catch {
      res.status(400).json({ error: 'Unable to verify device biometric credential.' });
    }
  });

  app.post('/api/auth/biometric/login/options', (req, res) => {
    const identifier = sanitizeText(req.body?.identifier, 120).toLowerCase();
    if (!identifier) {
      res.status(400).json({ error: 'Enter your @handle or email first to unlock with fingerprint.' });
      return;
    }
    const cleanHandle = identifier.replace(/^@+/, '');
    const user = store.users.find((u) => u.email === identifier || u.handle === cleanHandle);
    if (!user || !user.biometricCredentials || user.biometricCredentials.length === 0) {
      res.status(404).json({ error: 'No biometric passkey enrolled for this account yet.' });
      return;
    }

    const { rpId } = resolveRpContext(req);
    const challenge = crypto.randomBytes(32).toString('base64url');
    const challengeId = newId('CHG');
    webauthnChallenges.set(challengeId, {
      challenge,
      challengeId,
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
        allowCredentials: user.biometricCredentials.map((c) => ({
          id: c.id,
          type: 'public-key',
        })),
      },
    });
  });

  app.post('/api/auth/biometric/login/verify', (req, res) => {
    const challengeId = sanitizeText(req.body?.challengeId, 64);
    const credentialId = sanitizeText(req.body?.credentialId, 512);
    const clientDataJSON = typeof req.body?.clientDataJSON === 'string' ? req.body.clientDataJSON : '';
    const authenticatorData = typeof req.body?.authenticatorData === 'string' ? req.body.authenticatorData : '';
    const signature = typeof req.body?.signature === 'string' ? req.body.signature : '';

    const record = webauthnChallenges.get(challengeId);
    webauthnChallenges.delete(challengeId);
    if (!record || record.type !== 'login' || Date.now() > record.expiresAt) {
      res.status(400).json({ error: 'Biometric sign-in challenge expired. Try again.' });
      return;
    }

    const user = store.users.find((u) => u.id === record.userId);
    const cred = user?.biometricCredentials?.find((c) => c.id === credentialId);
    if (!user || !cred) {
      res.status(401).json({ error: 'Biometric credential not recognized for this account.' });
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
        res.status(401).json({ error: 'Biometric origin or challenge mismatch.' });
        return;
      }

      const authData = Buffer.from(authenticatorData, 'base64url');
      if (authData.length < 37) {
        res.status(401).json({ error: 'Invalid authenticator assertion.' });
        return;
      }
      const expectedRpHash = crypto.createHash('sha256').update(record.rpId).digest();
      if (!crypto.timingSafeEqual(authData.subarray(0, 32), expectedRpHash)) {
        res.status(401).json({ error: 'Biometric domain mismatch.' });
        return;
      }
      if ((authData[32] & 0x01) === 0) {
        res.status(401).json({ error: 'User presence check failed.' });
        return;
      }
      const nextCounter = authData.readUInt32BE(33);
      if (cred.counter > 0 && nextCounter > 0 && nextCounter <= cred.counter) {
        res.status(401).json({ error: 'Biometric replay counter rejected.' });
        return;
      }

      const validSig = verifyWebAuthnAssertionSignature(
        cred.publicKeySpki,
        authenticatorData,
        clientDataJSON,
        signature,
      );
      if (!validSig) {
        res.status(401).json({ error: 'Biometric cryptographic verification failed.' });
        return;
      }

      cred.counter = nextCounter;
      user.failedPinAttempts = 0;
      user.pinLockedUntil = undefined;
      saveStore();

      const token = createSession(user.id);
      res.json({ token, snapshot: buildSnapshot(user) });
    } catch {
      res.status(401).json({ error: 'Biometric verification failed.' });
    }
  });

  app.delete('/api/auth/biometric/:credId', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const credId = req.params.credId;
    const list = user.biometricCredentials ?? [];
    const next = list.filter((c) => c.id !== credId);
    if (next.length === list.length) {
      res.status(404).json({ error: 'Biometric credential not found.' });
      return;
    }
    user.biometricCredentials = next;
    saveStore();
    res.json({ snapshot: buildSnapshot(user) });
  });

  app.post('/api/auth/logout', (req, res) => {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      sessions.delete(authHeader.slice('Bearer '.length).trim());
    }
    res.json({ ok: true });
  });

  app.get('/api/me', requireAuth, (_req, res) => {
    const user = res.locals.user as StoredUser;
    res.json(buildSnapshot(user));
  });

  app.patch('/api/me/kyc', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const phone = sanitizeText(req.body?.phone, 32);
    const idReference = sanitizeText(req.body?.idReference, 48);

    if (phone.length < 6) {
      res.status(400).json({ error: 'Enter a valid Sierra Leone or international phone number.' });
      return;
    }
    if (idReference.length < 5) {
      res.status(400).json({ error: 'Enter a valid National ID (NIN) or Business Registration number.' });
      return;
    }

    user.phone = phone;
    user.idReference = idReference;
    user.kycTier = 'verified';
    saveStore();
    res.json({ snapshot: buildSnapshot(user) });
  });

  app.get('/api/transactions', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 15));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const q = sanitizeText(req.query.q, 80).toLowerCase();
    const filter = sanitizeText(req.query.filter, 20);

    const all = store.transactions
      .filter((t) => t.userId === user.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .filter((tx) => {
        if (filter === 'credit' && tx.direction !== 'credit') return false;
        if (filter === 'debit' && tx.direction !== 'debit') return false;
        if (
          filter === 'escrow' &&
          tx.type !== 'escrow_hold' &&
          tx.type !== 'escrow_release' &&
          tx.type !== 'escrow_refund'
        ) {
          return false;
        }
        if (!q) return true;
        return (
          tx.counterpartyName.toLowerCase().includes(q) ||
          (tx.counterpartyHandle?.toLowerCase().includes(q) ?? false) ||
          tx.note.toLowerCase().includes(q) ||
          tx.id.toLowerCase().includes(q)
        );
      });

    const items = all.slice(offset, offset + limit);
    res.json({
      transactions: items,
      total: all.length,
      hasMore: offset + items.length < all.length,
    });
  });

  app.get('/api/directory', requireAuth, (req, res) => {
    const me = res.locals.user as StoredUser;
    const query = sanitizeText(req.query.q, 60).toLowerCase().replace(/^@+/, '');
    const matches = store.users
      .filter((u) => u.id !== me.id)
      .filter(
        (u) =>
          !query ||
          u.handle.includes(query) ||
          u.name.toLowerCase().includes(query),
      )
      .slice(0, 20)
      .map((u) => ({
        id: u.id,
        name: u.name,
        handle: '@' + u.handle,
        role: u.role,
      }));
    res.json({ users: matches });
  });

  app.post('/api/wallet/deposit', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const amount = parsePositiveAmount(req.body?.amount);
    const channel = VALID_CHANNELS.has(req.body?.channel) ? req.body.channel : 'bank';
    const note = sanitizeText(req.body?.note, 140) || 'Wallet deposit';

    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid positive amount.' });
      return;
    }

    user.balance = roundMoney(user.balance + amount);
    const tx: StoredTransaction = {
      id: newId('TXN'),
      userId: user.id,
      type: 'deposit',
      status: 'completed',
      amount,
      fee: 0,
      direction: 'credit',
      channel,
      counterpartyName:
        channel === 'orange'
          ? 'Orange Money'
          : channel === 'africell'
            ? 'Afrimoney (Africell)'
            : channel === 'qmoney'
              ? 'QMoney'
              : 'Bank Transfer',
      note,
      createdAt: new Date().toISOString(),
      balanceAfter: user.balance,
    };
    store.transactions.push(tx);
    saveStore();
    res.status(201).json({ transaction: tx, snapshot: buildSnapshot(user) });
  });

  app.post('/api/wallet/withdraw', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const amount = parsePositiveAmount(req.body?.amount);
    const channel = VALID_CHANNELS.has(req.body?.channel) ? req.body.channel : 'bank';
    const destination = sanitizeText(req.body?.destination, 120);

    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid positive amount.' });
      return;
    }
    if (!destination) {
      res.status(400).json({ error: 'Destination account or phone number is required.' });
      return;
    }

    const fee = computeTransferFee(channel, amount);
    const totalDebit = roundMoney(amount + fee);
    if (user.balance < totalDebit) {
      res.status(400).json({
        error: `Insufficient wallet balance (requires ${totalDebit.toFixed(2)} including fee).`,
      });
      return;
    }

    user.balance = roundMoney(user.balance - totalDebit);
    const tx: StoredTransaction = {
      id: newId('TXN'),
      userId: user.id,
      type: 'withdrawal',
      status: 'completed',
      amount,
      fee,
      direction: 'debit',
      channel,
      counterpartyName: destination,
      note: `Payout to ${destination}`,
      createdAt: new Date().toISOString(),
      balanceAfter: user.balance,
    };
    store.transactions.push(tx);
    saveStore();
    res.status(201).json({ transaction: tx, snapshot: buildSnapshot(user) });
  });

  app.post('/api/transfers', requireAuth, (req, res) => {
    const sender = res.locals.user as StoredUser;
    const amount = parsePositiveAmount(req.body?.amount);
    const channel = VALID_CHANNELS.has(req.body?.channel) ? req.body.channel : 'anbarr';
    const recipientInput = sanitizeText(req.body?.recipient, 100);
    const recipientNameOverride = sanitizeText(req.body?.recipientName, 80);
    const note = sanitizeText(req.body?.note, 160) || 'Marketplace payment';
    const useEscrow = Boolean(req.body?.useEscrow);

    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid positive amount.' });
      return;
    }
    if (!recipientInput) {
      res.status(400).json({ error: 'Enter a recipient @handle, phone number, or account.' });
      return;
    }

    const fee = computeTransferFee(channel, amount);
    const totalDebit = roundMoney(amount + fee);
    if (sender.balance < totalDebit) {
      res.status(400).json({ error: 'Insufficient wallet balance.' });
      return;
    }

    const normalizedHandle = normalizeHandle(recipientInput);
    const matchedRecipient =
      channel === 'anbarr'
        ? store.users.find(
            (u) =>
              u.handle === normalizedHandle ||
              u.email.toLowerCase() === recipientInput.toLowerCase(),
          )
        : undefined;

    if (matchedRecipient && matchedRecipient.id === sender.id) {
      res.status(400).json({ error: 'You cannot send a transfer to your own account.' });
      return;
    }
    if (channel === 'anbarr' && !matchedRecipient) {
      res.status(404).json({ error: 'No registered Anbarr Pay user found with that @handle or email.' });
      return;
    }

    const now = new Date().toISOString();
    sender.balance = roundMoney(sender.balance - totalDebit);

    if (matchedRecipient && useEscrow) {
      const orderId = newId('ORD');
      const order: StoredOrder = {
        id: orderId,
        title: note,
        buyerId: sender.id,
        buyerName: sender.name,
        buyerHandle: '@' + sender.handle,
        sellerId: matchedRecipient.id,
        sellerName: matchedRecipient.name,
        sellerHandle: '@' + matchedRecipient.handle,
        quantity: 1,
        totalAmount: amount,
        note,
        status: 'in_escrow',
        createdAt: now,
        updatedAt: now,
      };
      store.orders.push(order);

      const senderTx: StoredTransaction = {
        id: newId('TXN'),
        userId: sender.id,
        type: 'escrow_hold',
        status: 'in_escrow',
        amount,
        fee: 0,
        direction: 'debit',
        channel: 'anbarr',
        counterpartyName: matchedRecipient.name,
        counterpartyHandle: '@' + matchedRecipient.handle,
        note,
        orderId,
        createdAt: now,
        balanceAfter: sender.balance,
      };
      store.transactions.push(senderTx);
      saveStore();
      res.status(201).json({ transaction: senderTx, order, snapshot: buildSnapshot(sender) });
      return;
    }

    const counterpartyName = matchedRecipient
      ? matchedRecipient.name
      : recipientNameOverride || recipientInput;
    const counterpartyHandle = matchedRecipient ? '@' + matchedRecipient.handle : recipientInput;

    const senderTx: StoredTransaction = {
      id: newId('TXN'),
      userId: sender.id,
      type: 'transfer_out',
      status: 'completed',
      amount,
      fee,
      direction: 'debit',
      channel,
      counterpartyName,
      counterpartyHandle,
      note,
      createdAt: now,
      balanceAfter: sender.balance,
    };
    store.transactions.push(senderTx);

    if (matchedRecipient) {
      matchedRecipient.balance = roundMoney(matchedRecipient.balance + amount);
      const receiverTx: StoredTransaction = {
        id: newId('TXN'),
        userId: matchedRecipient.id,
        type: 'transfer_in',
        status: 'completed',
        amount,
        fee: 0,
        direction: 'credit',
        channel: 'anbarr',
        counterpartyName: sender.name,
        counterpartyHandle: '@' + sender.handle,
        note,
        createdAt: now,
        balanceAfter: matchedRecipient.balance,
      };
      store.transactions.push(receiverTx);
    }

    saveStore();
    res.status(201).json({ transaction: senderTx, snapshot: buildSnapshot(sender) });
  });

  app.get('/api/marketplace/listings', (req, res) => {
    const limit = Math.min(48, Math.max(1, Number(req.query.limit) || 12));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const q = sanitizeText(req.query.q, 80).toLowerCase();
    const cat = sanitizeText(req.query.category, 24);

    const activeListings = store.listings
      .filter((l) => l.active)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .filter((l) => {
        if (cat && cat !== 'All' && l.category !== cat) return false;
        if (!q) return true;
        return (
          l.title.toLowerCase().includes(q) ||
          l.description.toLowerCase().includes(q) ||
          l.sellerName.toLowerCase().includes(q) ||
          l.sellerHandle.toLowerCase().includes(q)
        );
      });

    const page = activeListings.slice(offset, offset + limit);
    res.json({
      listings: page,
      total: activeListings.length,
      hasMore: offset + page.length < activeListings.length,
    });
  });

  app.post('/api/marketplace/listings', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const title = sanitizeText(req.body?.title, 90);
    const description = sanitizeText(req.body?.description, 280);
    const category = VALID_CATEGORIES.has(req.body?.category) ? req.body.category : 'Goods';
    const price = parsePositiveAmount(req.body?.price);
    const escrowEnabled = req.body?.escrowEnabled !== false;

    if (title.length < 3) {
      res.status(400).json({ error: 'Listing title must be at least 3 characters.' });
      return;
    }
    if (price === null) {
      res.status(400).json({ error: 'Enter a valid positive listing price.' });
      return;
    }

    const listing: StoredListing = {
      id: newId('LST'),
      sellerId: user.id,
      sellerName: user.name,
      sellerHandle: '@' + user.handle,
      title,
      description,
      category,
      price,
      escrowEnabled,
      active: true,
      createdAt: new Date().toISOString(),
    };
    store.listings.push(listing);
    saveStore();
    res.status(201).json({ listing });
  });

  app.delete('/api/marketplace/listings/:id', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const listing = store.listings.find((l) => l.id === req.params.id);
    if (!listing || !listing.active) {
      res.status(404).json({ error: 'Listing not found.' });
      return;
    }
    if (listing.sellerId !== user.id) {
      res.status(403).json({ error: 'Only the seller can remove this listing.' });
      return;
    }
    listing.active = false;
    saveStore();
    res.json({ ok: true });
  });

  app.post('/api/marketplace/checkout', requireAuth, (req, res) => {
    const buyer = res.locals.user as StoredUser;
    const listingId = sanitizeText(req.body?.listingId, 40);
    const rawQty = Number(req.body?.quantity ?? 1);
    const quantity = Number.isInteger(rawQty) && rawQty >= 1 && rawQty <= 100 ? rawQty : 0;
    const note = sanitizeText(req.body?.note, 160);

    if (!listingId || quantity === 0) {
      res.status(400).json({ error: 'Valid listing and integer quantity (1–100) are required.' });
      return;
    }

    const listing = store.listings.find((l) => l.id === listingId && l.active);
    if (!listing) {
      res.status(404).json({ error: 'Listing is no longer available.' });
      return;
    }
    if (listing.sellerId === buyer.id) {
      res.status(400).json({ error: 'You cannot purchase your own listing.' });
      return;
    }

    const seller = store.users.find((u) => u.id === listing.sellerId);
    if (!seller) {
      res.status(404).json({ error: 'Seller account not found.' });
      return;
    }

    const totalAmount = roundMoney(listing.price * quantity);
    if (buyer.balance < totalAmount) {
      res.status(400).json({ error: 'Insufficient wallet balance for checkout.' });
      return;
    }

    const now = new Date().toISOString();
    const orderId = newId('ORD');
    buyer.balance = roundMoney(buyer.balance - totalAmount);

    const order: StoredOrder = {
      id: orderId,
      listingId: listing.id,
      title: quantity > 1 ? `${listing.title} (×${quantity})` : listing.title,
      buyerId: buyer.id,
      buyerName: buyer.name,
      buyerHandle: '@' + buyer.handle,
      sellerId: seller.id,
      sellerName: seller.name,
      sellerHandle: '@' + seller.handle,
      quantity,
      totalAmount,
      note: note || `Order for ${listing.title}`,
      status: listing.escrowEnabled ? 'in_escrow' : 'completed',
      createdAt: now,
      updatedAt: now,
    };
    store.orders.push(order);

    const buyerTx: StoredTransaction = {
      id: newId('TXN'),
      userId: buyer.id,
      type: listing.escrowEnabled ? 'escrow_hold' : 'transfer_out',
      status: listing.escrowEnabled ? 'in_escrow' : 'completed',
      amount: totalAmount,
      fee: 0,
      direction: 'debit',
      channel: 'anbarr',
      counterpartyName: seller.name,
      counterpartyHandle: '@' + seller.handle,
      note: order.title,
      orderId,
      createdAt: now,
      balanceAfter: buyer.balance,
    };
    store.transactions.push(buyerTx);

    if (!listing.escrowEnabled) {
      seller.balance = roundMoney(seller.balance + totalAmount);
      const sellerTx: StoredTransaction = {
        id: newId('TXN'),
        userId: seller.id,
        type: 'transfer_in',
        status: 'completed',
        amount: totalAmount,
        fee: 0,
        direction: 'credit',
        channel: 'anbarr',
        counterpartyName: buyer.name,
        counterpartyHandle: '@' + buyer.handle,
        note: order.title,
        orderId,
        createdAt: now,
        balanceAfter: seller.balance,
      };
      store.transactions.push(sellerTx);
    }

    saveStore();
    res.status(201).json({ order, transaction: buyerTx, snapshot: buildSnapshot(buyer) });
  });

  app.post('/api/orders/:id/release', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const order = store.orders.find((o) => o.id === req.params.id);
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }
    if (order.buyerId !== user.id) {
      res.status(403).json({ error: 'Only the buyer can release escrow funds.' });
      return;
    }
    if (order.status !== 'in_escrow') {
      res.status(400).json({ error: 'Order is no longer in escrow.' });
      return;
    }

    const seller = store.users.find((u) => u.id === order.sellerId);
    if (!seller) {
      res.status(404).json({ error: 'Seller account not found.' });
      return;
    }

    const now = new Date().toISOString();
    order.status = 'completed';
    order.updatedAt = now;

    const holdTx = store.transactions.find(
      (t) => t.orderId === order.id && t.userId === order.buyerId && t.type === 'escrow_hold',
    );
    if (holdTx) {
      holdTx.status = 'completed';
    }

    seller.balance = roundMoney(seller.balance + order.totalAmount);
    const sellerTx: StoredTransaction = {
      id: newId('TXN'),
      userId: seller.id,
      type: 'escrow_release',
      status: 'completed',
      amount: order.totalAmount,
      fee: 0,
      direction: 'credit',
      channel: 'anbarr',
      counterpartyName: user.name,
      counterpartyHandle: '@' + user.handle,
      note: `Escrow released: ${order.title}`,
      orderId: order.id,
      createdAt: now,
      balanceAfter: seller.balance,
    };
    store.transactions.push(sellerTx);
    saveStore();
    res.json({ order, snapshot: buildSnapshot(user) });
  });

  app.post('/api/orders/:id/refund', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const order = store.orders.find((o) => o.id === req.params.id);
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }
    if (order.sellerId !== user.id) {
      res.status(403).json({ error: 'Only the seller can issue an escrow refund.' });
      return;
    }
    if (order.status !== 'in_escrow') {
      res.status(400).json({ error: 'Only escrowed orders can be refunded.' });
      return;
    }

    const buyer = store.users.find((u) => u.id === order.buyerId);
    if (!buyer) {
      res.status(404).json({ error: 'Buyer account not found.' });
      return;
    }

    const now = new Date().toISOString();
    order.status = 'refunded';
    order.updatedAt = now;

    const holdTx = store.transactions.find(
      (t) => t.orderId === order.id && t.userId === buyer.id && t.type === 'escrow_hold',
    );
    if (holdTx) {
      holdTx.status = 'refunded';
    }

    buyer.balance = roundMoney(buyer.balance + order.totalAmount);
    const refundTx: StoredTransaction = {
      id: newId('TXN'),
      userId: buyer.id,
      type: 'escrow_refund',
      status: 'completed',
      amount: order.totalAmount,
      fee: 0,
      direction: 'credit',
      channel: 'anbarr',
      counterpartyName: user.name,
      counterpartyHandle: '@' + user.handle,
      note: `Escrow refunded: ${order.title}`,
      orderId: order.id,
      createdAt: now,
      balanceAfter: buyer.balance,
    };
    store.transactions.push(refundTx);
    saveStore();
    res.json({ order, snapshot: buildSnapshot(user) });
  });

  app.get('/api/payment-requests/:code', (req, res) => {
    const cleanCode = sanitizeText(req.params.code, 32).toUpperCase();
    const pr = store.paymentRequests.find((p) => p.code === cleanCode);
    if (!pr) {
      res.status(404).json({ error: 'Payment request not found.' });
      return;
    }
    res.json({ paymentRequest: pr });
  });

  app.post('/api/payment-requests', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const title = sanitizeText(req.body?.title, 100);
    const amount = parsePositiveAmount(req.body?.amount);

    if (title.length < 2) {
      res.status(400).json({ error: 'Enter a description for this payment link.' });
      return;
    }
    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid positive amount.' });
      return;
    }

    const paymentRequest: StoredPaymentRequest = {
      code: 'PAY-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
      creatorId: user.id,
      creatorName: user.name,
      creatorHandle: '@' + user.handle,
      title,
      amount,
      status: 'open',
      createdAt: new Date().toISOString(),
    };
    store.paymentRequests.push(paymentRequest);
    saveStore();
    res.status(201).json({ paymentRequest, snapshot: buildSnapshot(user) });
  });

  app.post('/api/payment-requests/:code/pay', requireAuth, (req, res) => {
    const payer = res.locals.user as StoredUser;
    const cleanCode = sanitizeText(req.params.code, 32).toUpperCase();
    const pr = store.paymentRequests.find((p) => p.code === cleanCode);
    if (!pr) {
      res.status(404).json({ error: 'Payment request not found.' });
      return;
    }
    if (pr.status !== 'open') {
      res.status(400).json({ error: `Payment request is already ${pr.status}.` });
      return;
    }
    if (pr.creatorId === payer.id) {
      res.status(400).json({ error: 'You cannot pay your own payment request.' });
      return;
    }
    const creator = store.users.find((u) => u.id === pr.creatorId);
    if (!creator) {
      res.status(404).json({ error: 'Recipient account no longer exists.' });
      return;
    }
    if (payer.balance < pr.amount) {
      res.status(400).json({ error: 'Insufficient wallet balance.' });
      return;
    }

    const now = new Date().toISOString();
    payer.balance = roundMoney(payer.balance - pr.amount);
    creator.balance = roundMoney(creator.balance + pr.amount);
    pr.status = 'paid';
    pr.paidByHandle = '@' + payer.handle;
    pr.paidAt = now;

    const payerTx: StoredTransaction = {
      id: newId('TXN'),
      userId: payer.id,
      type: 'transfer_out',
      status: 'completed',
      amount: pr.amount,
      fee: 0,
      direction: 'debit',
      channel: 'anbarr',
      counterpartyName: creator.name,
      counterpartyHandle: '@' + creator.handle,
      note: `${pr.title} (${pr.code})`,
      createdAt: now,
      balanceAfter: payer.balance,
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
      counterpartyName: payer.name,
      counterpartyHandle: '@' + payer.handle,
      note: `${pr.title} (${pr.code})`,
      createdAt: now,
      balanceAfter: creator.balance,
    };

    store.transactions.push(payerTx, creatorTx);
    saveStore();
    res.status(201).json({ transaction: payerTx, paymentRequest: pr, snapshot: buildSnapshot(payer) });
  });

  app.post('/api/meters', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const provider = VALID_PROVIDERS.has(req.body?.provider) ? req.body.provider : 'EDSA';
    const accountNumber = sanitizeText(req.body?.accountNumber, 48);
    const label = sanitizeText(req.body?.label, 60);

    if (accountNumber.length < 4 || label.length < 2) {
      res.status(400).json({ error: 'Enter a meter/account number and label.' });
      return;
    }

    const meter: StoredMeter = {
      id: newId('MTR'),
      ownerId: user.id,
      provider,
      accountNumber,
      label,
      createdAt: new Date().toISOString(),
    };
    store.meters.push(meter);
    saveStore();
    res.status(201).json({ meter, snapshot: buildSnapshot(user) });
  });

  app.delete('/api/meters/:id', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const idx = store.meters.findIndex((m) => m.id === req.params.id && m.ownerId === user.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Saved biller not found.' });
      return;
    }
    store.meters.splice(idx, 1);
    saveStore();
    res.json({ snapshot: buildSnapshot(user) });
  });

  app.post('/api/meters/:id/pay', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const meter = store.meters.find((m) => m.id === req.params.id && m.ownerId === user.id);
    if (!meter) {
      res.status(404).json({ error: 'Saved biller not found.' });
      return;
    }
    const amount = parsePositiveAmount(req.body?.amount, 500_000);
    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid positive bill amount.' });
      return;
    }
    if (user.balance < amount) {
      res.status(400).json({ error: 'Insufficient wallet balance.' });
      return;
    }

    user.balance = roundMoney(user.balance - amount);
    const receiptToken =
      meter.provider === 'EDSA' ? generateUtilityToken() : newId('REF');
    const tx: StoredTransaction = {
      id: newId('TXN'),
      userId: user.id,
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
      balanceAfter: user.balance,
    };
    store.transactions.push(tx);
    saveStore();
    res.status(201).json({ transaction: tx, snapshot: buildSnapshot(user) });
  });

  app.post('/api/cards', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const label = sanitizeText(req.body?.label, 48);
    const monthlyLimit = parsePositiveAmount(req.body?.monthlyLimit, 1_000_000);
    const rawInitial = req.body?.initialBalance;
    const initialBalance =
      rawInitial === 0 || rawInitial === '0' || rawInitial === '' || rawInitial === undefined
        ? 0
        : parsePositiveAmount(rawInitial, 1_000_000);

    if (label.length < 2) {
      res.status(400).json({ error: 'Card label must be at least 2 characters.' });
      return;
    }
    if (monthlyLimit === null) {
      res.status(400).json({ error: 'Enter a valid monthly spend limit.' });
      return;
    }
    if (initialBalance === null) {
      res.status(400).json({ error: 'Initial card funding amount is invalid.' });
      return;
    }
    if (initialBalance > user.balance) {
      res.status(400).json({ error: 'Insufficient wallet balance to fund this card.' });
      return;
    }

    const details = generateCardDetails();
    const now = new Date().toISOString();
    const card: StoredCard = {
      id: newId('CRD'),
      userId: user.id,
      label,
      last4: details.last4,
      maskedNumber: details.maskedNumber,
      fullNumber: details.fullNumber,
      expiry: details.expiry,
      cvv: details.cvv,
      balance: initialBalance,
      monthlyLimit,
      frozen: false,
      createdAt: now,
    };
    store.cards.push(card);

    if (initialBalance > 0) {
      user.balance = roundMoney(user.balance - initialBalance);
      store.transactions.push({
        id: newId('TXN'),
        userId: user.id,
        type: 'card_load',
        status: 'completed',
        amount: initialBalance,
        fee: 0,
        direction: 'debit',
        channel: 'anbarr',
        counterpartyName: `${label} (•••• ${details.last4})`,
        note: 'Initial virtual card load',
        createdAt: now,
        balanceAfter: user.balance,
      });
    }

    saveStore();
    res.status(201).json({ card, snapshot: buildSnapshot(user) });
  });

  app.post('/api/cards/:id/fund', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const card = store.cards.find((c) => c.id === req.params.id && c.userId === user.id);
    if (!card) {
      res.status(404).json({ error: 'Card not found.' });
      return;
    }
    const amount = parsePositiveAmount(req.body?.amount, 1_000_000);
    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid positive amount.' });
      return;
    }
    if (user.balance < amount) {
      res.status(400).json({ error: 'Insufficient wallet balance.' });
      return;
    }

    user.balance = roundMoney(user.balance - amount);
    card.balance = roundMoney(card.balance + amount);
    store.transactions.push({
      id: newId('TXN'),
      userId: user.id,
      type: 'card_load',
      status: 'completed',
      amount,
      fee: 0,
      direction: 'debit',
      channel: 'anbarr',
      counterpartyName: `${card.label} (•••• ${card.last4})`,
      note: 'Card top-up from wallet',
      createdAt: new Date().toISOString(),
      balanceAfter: user.balance,
    });
    saveStore();
    res.json({ card, snapshot: buildSnapshot(user) });
  });

  app.post('/api/cards/:id/unload', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const card = store.cards.find((c) => c.id === req.params.id && c.userId === user.id);
    if (!card) {
      res.status(404).json({ error: 'Card not found.' });
      return;
    }
    const amount = parsePositiveAmount(req.body?.amount, 1_000_000);
    if (amount === null) {
      res.status(400).json({ error: 'Enter a valid positive amount.' });
      return;
    }
    if (card.balance < amount) {
      res.status(400).json({ error: 'Insufficient card balance.' });
      return;
    }

    card.balance = roundMoney(card.balance - amount);
    user.balance = roundMoney(user.balance + amount);
    store.transactions.push({
      id: newId('TXN'),
      userId: user.id,
      type: 'card_unload',
      status: 'completed',
      amount,
      fee: 0,
      direction: 'credit',
      channel: 'anbarr',
      counterpartyName: `${card.label} (•••• ${card.last4})`,
      note: 'Returned from virtual card to wallet',
      createdAt: new Date().toISOString(),
      balanceAfter: user.balance,
    });
    saveStore();
    res.json({ card, snapshot: buildSnapshot(user) });
  });

  app.patch('/api/cards/:id', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const card = store.cards.find((c) => c.id === req.params.id && c.userId === user.id);
    if (!card) {
      res.status(404).json({ error: 'Card not found.' });
      return;
    }

    if (typeof req.body?.frozen === 'boolean') {
      card.frozen = req.body.frozen;
    }
    if (req.body?.monthlyLimit !== undefined) {
      const limit = parsePositiveAmount(req.body.monthlyLimit, 1_000_000);
      if (limit === null) {
        res.status(400).json({ error: 'Invalid monthly limit.' });
        return;
      }
      card.monthlyLimit = limit;
    }
    saveStore();
    res.json({ card, snapshot: buildSnapshot(user) });
  });

  app.post('/api/recipients', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const name = sanitizeText(req.body?.name, 80);
    const handleOrAccount = sanitizeText(req.body?.handleOrAccount, 80);
    const channel = VALID_CHANNELS.has(req.body?.channel) ? req.body.channel : 'anbarr';

    if (name.length < 2 || handleOrAccount.length < 2) {
      res.status(400).json({ error: 'Recipient name and account/@handle are required.' });
      return;
    }

    const recipient: StoredRecipient = {
      id: newId('RCP'),
      ownerId: user.id,
      name,
      handleOrAccount,
      channel,
      createdAt: new Date().toISOString(),
    };
    store.recipients.push(recipient);
    saveStore();
    res.status(201).json({ recipient, snapshot: buildSnapshot(user) });
  });

  app.delete('/api/recipients/:id', requireAuth, (req, res) => {
    const user = res.locals.user as StoredUser;
    const idx = store.recipients.findIndex((r) => r.id === req.params.id && r.ownerId === user.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Recipient not found.' });
      return;
    }
    store.recipients.splice(idx, 1);
    saveStore();
    res.json({ snapshot: buildSnapshot(user) });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`Anbarr Pay running at http://${HOST}:${PORT}`);
  });
}

startServer();
