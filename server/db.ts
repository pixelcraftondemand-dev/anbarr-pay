import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { decryptAtRest, encryptAtRest, hashSha256 } from './security';

export function toMinor(amount: number): number {
  return Math.round(amount * 100);
}

export function fromMinor(minor: number): number {
  return Math.round(minor) / 100;
}

export interface StoredBiometricCredential {
  id: string;
  publicKeySpki: string;
  algorithm: number;
  counter: number;
  deviceLabel: string;
  createdAt: string;
}

export interface StoredUser {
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
  failedPinAttempts: number;
  totalFailedPinAttempts: number;
  pinLockedUntil?: number;
  pinLockoutTier: number;
  biometricPreviewEnabled: boolean;
  biometricCredentials: StoredBiometricCredential[];
  balance: number;
  reservedBalance: number;
  createdAt: string;
}

export interface StoredTransaction {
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
    | 'bill_payment'
    | 'gateway_checkout';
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

export interface StoredListing {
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

export interface StoredOrder {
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

export interface StoredPaymentRequest {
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

export interface StoredCard {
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

export interface StoredRecipient {
  id: string;
  ownerId: string;
  name: string;
  handleOrAccount: string;
  channel: 'anbarr' | 'orange' | 'africell' | 'qmoney' | 'bank';
  createdAt: string;
}

export interface StoredMeter {
  id: string;
  ownerId: string;
  provider: 'EDSA' | 'NRA' | 'GUMA' | 'Airtime';
  accountNumber: string;
  label: string;
  createdAt: string;
}

export interface StoredMerchantKey {
  id: string;
  ownerId: string;
  label: string;
  publicKey: string;
  secretKeyHash: string;
  secretKeyPrefix: string;
  webhookSecret: string;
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

export interface StoredWebhookEndpoint {
  id: string;
  ownerId: string;
  label: string;
  url: string;
  mode: WebhookEndpointMode;
  secret: string;
  secretPrefix: string;
  events: WebhookEventType[];
  active: boolean;
  lastStatus?: number;
  lastDeliveryAt?: string;
  createdAt: string;
}

export interface StoredWebhookDelivery {
  id: string;
  ownerId: string;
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
  lockedUntil?: number;
  createdAt: string;
  deliveredAt?: string;
}

export interface StoredSandboxWebhookMessage {
  id: string;
  ownerId: string;
  eventId: string;
  eventType: WebhookEventType;
  signatureHeader: string;
  signatureValid: boolean;
  payloadJson: string;
  createdAt: string;
}

export interface StoredCheckoutSession {
  id: string;
  merchantId: string;
  merchantName: string;
  merchantHandle: string;
  publicKey: string;
  amount: number;
  refundedAmount: number;
  reservedAmount: number;
  title: string;
  reference?: string;
  customerEmail?: string;
  metadata?: Record<string, string>;
  returnUrl?: string;
  cancelUrl?: string;
  parentOrigin?: string;
  allowedOrigins: string[];
  status: 'open' | 'paid' | 'refunded' | 'expired';
  payerId?: string;
  payerHandle?: string;
  transactionId?: string;
  proofSignature?: string;
  createdAt: string;
  expiresAt: string;
  paidAt?: string;
  refundedAt?: string;
}

export interface StoredSecurityEvent {
  id: string;
  userId: string;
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

export interface ScaAuthRecord {
  userId: string;
  action: string;
  target: string;
  amountMinor: number;
  method: 'pin' | 'biometric';
  expiresAt: number;
}

export interface WebAuthnChallengeRecord {
  challenge: string;
  challengeId: string;
  userId?: string;
  rpId: string;
  type: 'register' | 'login';
  expiresAt: number;
}

export class AnbarrDatabase {
  public readonly sqlite: DatabaseSync;
  private txDepth = 0;

  constructor(dbFilePath?: string) {
    const dataDir = path.resolve(process.cwd(), '.data');
    let targetPath = dbFilePath;
    if (!targetPath) {
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      }
      targetPath = path.resolve(dataDir, 'anbarr.db');
      if (!targetPath.startsWith(dataDir + path.sep)) {
        throw new Error('Invalid SQLite path');
      }
    }

    this.sqlite = new DatabaseSync(targetPath);
    if (targetPath !== ':memory:') {
      this.sqlite.exec('PRAGMA journal_mode = WAL;');
      this.sqlite.exec('PRAGMA busy_timeout = 5000;');
    }
    this.sqlite.exec('PRAGMA foreign_keys = ON;');
    this.sqlite.exec('PRAGMA synchronous = NORMAL;');
    this.initSchema();
  }

  private initSchema(): void {
    this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        handle TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL UNIQUE,
        phone TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL CHECK(role IN ('buyer', 'merchant')),
        kyc_tier TEXT NOT NULL DEFAULT 'standard' CHECK(kyc_tier IN ('standard', 'verified')),
        id_reference TEXT,
        password_hash TEXT NOT NULL,
        password_salt TEXT NOT NULL,
        pin_hash TEXT,
        pin_salt TEXT,
        failed_pin_attempts INTEGER NOT NULL DEFAULT 0,
        total_failed_pin_attempts INTEGER NOT NULL DEFAULT 0,
        pin_locked_until INTEGER,
        pin_lockout_tier INTEGER NOT NULL DEFAULT 0,
        biometric_preview_enabled INTEGER NOT NULL DEFAULT 0,
        biometric_credentials_json TEXT NOT NULL DEFAULT '[]',
        balance_minor INTEGER NOT NULL DEFAULT 0,
        reserved_balance_minor INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        type TEXT NOT NULL,
        status TEXT NOT NULL,
        amount_minor INTEGER NOT NULL,
        fee_minor INTEGER NOT NULL DEFAULT 0,
        direction TEXT NOT NULL CHECK(direction IN ('credit', 'debit')),
        channel TEXT NOT NULL,
        counterparty_name TEXT NOT NULL,
        counterparty_handle TEXT,
        note TEXT NOT NULL,
        order_id TEXT,
        receipt_token TEXT,
        created_at TEXT NOT NULL,
        balance_after_minor INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_tx_user_created ON transactions(user_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS listings (
        id TEXT PRIMARY KEY,
        seller_id TEXT NOT NULL,
        seller_name TEXT NOT NULL,
        seller_handle TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        category TEXT NOT NULL,
        price_minor INTEGER NOT NULL,
        escrow_enabled INTEGER NOT NULL DEFAULT 1,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        listing_id TEXT,
        title TEXT NOT NULL,
        buyer_id TEXT NOT NULL,
        buyer_name TEXT NOT NULL,
        buyer_handle TEXT NOT NULL,
        seller_id TEXT NOT NULL,
        seller_name TEXT NOT NULL,
        seller_handle TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        total_amount_minor INTEGER NOT NULL,
        note TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS payment_requests (
        code TEXT PRIMARY KEY,
        creator_id TEXT NOT NULL,
        creator_name TEXT NOT NULL,
        creator_handle TEXT NOT NULL,
        title TEXT NOT NULL,
        amount_minor INTEGER NOT NULL,
        status TEXT NOT NULL,
        paid_by_handle TEXT,
        created_at TEXT NOT NULL,
        paid_at TEXT
      ) STRICT;

      CREATE TABLE IF NOT EXISTS cards (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        label TEXT NOT NULL,
        last4 TEXT NOT NULL,
        masked_number TEXT NOT NULL,
        full_number_enc TEXT NOT NULL,
        expiry TEXT NOT NULL,
        cvv_enc TEXT NOT NULL,
        balance_minor INTEGER NOT NULL DEFAULT 0,
        monthly_limit_minor INTEGER NOT NULL,
        frozen INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS recipients (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        name TEXT NOT NULL,
        handle_or_account TEXT NOT NULL,
        channel TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS meters (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        account_number TEXT NOT NULL,
        label TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS merchant_keys (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        label TEXT NOT NULL,
        public_key TEXT NOT NULL UNIQUE,
        secret_key_hash TEXT NOT NULL,
        secret_key_prefix TEXT NOT NULL,
        webhook_secret_enc TEXT NOT NULL,
        allowed_origins_json TEXT NOT NULL,
        webhook_url TEXT,
        active INTEGER NOT NULL DEFAULT 1,
        last_used_at TEXT,
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS checkout_sessions (
        id TEXT PRIMARY KEY,
        merchant_id TEXT NOT NULL,
        merchant_name TEXT NOT NULL,
        merchant_handle TEXT NOT NULL,
        public_key TEXT NOT NULL,
        amount_minor INTEGER NOT NULL,
        refunded_amount_minor INTEGER NOT NULL DEFAULT 0,
        reserved_amount_minor INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL,
        reference TEXT,
        customer_email TEXT,
        metadata_json TEXT,
        return_url TEXT,
        cancel_url TEXT,
        parent_origin TEXT,
        allowed_origins_json TEXT NOT NULL,
        status TEXT NOT NULL,
        payer_id TEXT,
        payer_handle TEXT,
        transaction_id TEXT,
        proof_signature TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        paid_at TEXT,
        refunded_at TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_chk_merchant ON checkout_sessions(merchant_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS webhook_endpoints (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        label TEXT NOT NULL,
        url TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'https',
        secret_enc TEXT NOT NULL,
        secret_prefix TEXT NOT NULL,
        events_json TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        last_status INTEGER,
        last_delivery_at TEXT,
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS webhook_deliveries (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        endpoint_id TEXT NOT NULL,
        endpoint_url TEXT NOT NULL,
        event_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        session_id TEXT,
        status TEXT NOT NULL,
        http_status INTEGER,
        response_snippet TEXT,
        error_message TEXT,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 4,
        latency_ms INTEGER,
        payload_json TEXT NOT NULL,
        next_retry_at TEXT,
        locked_until INTEGER,
        created_at TEXT NOT NULL,
        delivered_at TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_wh_dlv_retry ON webhook_deliveries(status, next_retry_at);

      CREATE TABLE IF NOT EXISTS sandbox_webhook_inbox (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        signature_header TEXT NOT NULL,
        signature_valid INTEGER NOT NULL DEFAULT 1,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS security_events (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        method TEXT NOT NULL,
        outcome TEXT NOT NULL,
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_sec_user ON security_events(user_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_sess_user ON sessions(user_id);

      CREATE TABLE IF NOT EXISTS sca_authorizations (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL,
        amount_minor INTEGER NOT NULL,
        method TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS webauthn_challenges (
        challenge_id TEXT PRIMARY KEY,
        challenge TEXT NOT NULL,
        user_id TEXT,
        rp_id TEXT NOT NULL,
        type TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS pin_reset_otps (
        user_id TEXT PRIMARY KEY,
        otp_hash TEXT NOT NULL,
        otp_salt TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS pin_reset_tokens (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS idempotency_keys (
        cache_key TEXT PRIMARY KEY,
        status INTEGER NOT NULL,
        body_json TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      ) STRICT;
    `);
  }

  public runInTransaction<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      return fn();
    }
    this.txDepth += 1;
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.sqlite.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.sqlite.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      this.txDepth -= 1;
    }
  }

  public migrateLegacyJsonIfEmpty(legacyFilePath: string): void {
    const countRow = this.sqlite.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    if (countRow.cnt > 0 || !fs.existsSync(legacyFilePath)) return;

    try {
      const raw = JSON.parse(fs.readFileSync(legacyFilePath, 'utf8')) as Record<string, unknown[]>;
      const users = Array.isArray(raw.users) ? raw.users : [];
      if (users.length === 0) return;

      this.runInTransaction(() => {
        for (const u of users as Array<Record<string, unknown>>) {
          this.insertUser({
            id: String(u.id),
            name: String(u.name),
            handle: String(u.handle),
            email: String(u.email),
            phone: String(u.phone ?? ''),
            role: u.role === 'merchant' ? 'merchant' : 'buyer',
            kycTier: u.kycTier === 'verified' ? 'verified' : 'standard',
            idReference: typeof u.idReference === 'string' ? u.idReference : undefined,
            passwordHash: String(u.passwordHash),
            passwordSalt: String(u.passwordSalt),
            pinHash: typeof u.pinHash === 'string' ? u.pinHash : undefined,
            pinSalt: typeof u.pinSalt === 'string' ? u.pinSalt : undefined,
            failedPinAttempts: Number(u.failedPinAttempts || 0),
            totalFailedPinAttempts: Number(u.totalFailedPinAttempts || 0),
            pinLockedUntil: typeof u.pinLockedUntil === 'number' ? u.pinLockedUntil : undefined,
            pinLockoutTier: Number(u.pinLockoutTier || 0),
            biometricPreviewEnabled: Boolean(u.biometricPreviewEnabled),
            biometricCredentials: Array.isArray(u.biometricCredentials)
              ? (u.biometricCredentials as StoredBiometricCredential[])
              : [],
            balance: Number(u.balance || 0),
            reservedBalance: Number(u.reservedBalance || 0),
            createdAt: String(u.createdAt || new Date().toISOString()),
          });
        }
        const cards = Array.isArray(raw.cards) ? raw.cards : [];
        for (const c of cards as Array<Record<string, unknown>>) {
          this.insertCard({
            id: String(c.id),
            userId: String(c.userId),
            label: String(c.label),
            last4: String(c.last4),
            maskedNumber: String(c.maskedNumber),
            fullNumber: String(c.fullNumber || ''),
            expiry: String(c.expiry),
            cvv: String(c.cvv || ''),
            balance: Number(c.balance || 0),
            monthlyLimit: Number(c.monthlyLimit || 1000),
            frozen: Boolean(c.frozen),
            createdAt: String(c.createdAt || new Date().toISOString()),
          });
        }
      });
    } catch {
      // ignore invalid legacy JSON
    }
  }

  private mapUserRow(row: Record<string, unknown> | undefined): StoredUser | null {
    if (!row) return null;
    return {
      id: String(row.id),
      name: String(row.name),
      handle: String(row.handle),
      email: String(row.email),
      phone: String(row.phone),
      role: row.role === 'merchant' ? 'merchant' : 'buyer',
      kycTier: row.kyc_tier === 'verified' ? 'verified' : 'standard',
      idReference: typeof row.id_reference === 'string' ? row.id_reference : undefined,
      passwordHash: String(row.password_hash),
      passwordSalt: String(row.password_salt),
      pinHash: typeof row.pin_hash === 'string' ? row.pin_hash : undefined,
      pinSalt: typeof row.pin_salt === 'string' ? row.pin_salt : undefined,
      failedPinAttempts: Number(row.failed_pin_attempts),
      totalFailedPinAttempts: Number(row.total_failed_pin_attempts),
      pinLockedUntil: typeof row.pin_locked_until === 'number' ? row.pin_locked_until : undefined,
      pinLockoutTier: Number(row.pin_lockout_tier),
      biometricPreviewEnabled: Number(row.biometric_preview_enabled) === 1,
      biometricCredentials: JSON.parse(String(row.biometric_credentials_json || '[]')),
      balance: fromMinor(Number(row.balance_minor)),
      reservedBalance: fromMinor(Number(row.reserved_balance_minor)),
      createdAt: String(row.created_at),
    };
  }

  public getUserById(id: string): StoredUser | null {
    const row = this.sqlite.prepare('SELECT * FROM users WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return this.mapUserRow(row);
  }

  public getUserByEmailOrHandle(identifier: string): StoredUser | null {
    const clean = identifier.trim().toLowerCase();
    const cleanHandle = clean.replace(/^@+/, '');
    const row = this.sqlite
      .prepare('SELECT * FROM users WHERE email = ? OR handle = ? LIMIT 1')
      .get(clean, cleanHandle) as Record<string, unknown> | undefined;
    return this.mapUserRow(row);
  }

  public findUserByHandleOrEmailExact(handle: string, email: string): StoredUser | null {
    const row = this.sqlite
      .prepare('SELECT * FROM users WHERE handle = ? OR email = ? LIMIT 1')
      .get(handle, email) as Record<string, unknown> | undefined;
    return this.mapUserRow(row);
  }

  public searchDirectoryUsers(excludeId: string, q: string): StoredUser[] {
    const pattern = `%${q}%`;
    const rows = q
      ? (this.sqlite
          .prepare(
            'SELECT * FROM users WHERE id != ? AND (handle LIKE ? OR LOWER(name) LIKE ?) ORDER BY created_at DESC LIMIT 20',
          )
          .all(excludeId, pattern, pattern) as Array<Record<string, unknown>>)
      : (this.sqlite
          .prepare('SELECT * FROM users WHERE id != ? ORDER BY created_at DESC LIMIT 20')
          .all(excludeId) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapUserRow(r)!);
  }

  public insertUser(user: StoredUser): void {
    this.sqlite
      .prepare(
        `INSERT INTO users (
          id, name, handle, email, phone, role, kyc_tier, id_reference,
          password_hash, password_salt, pin_hash, pin_salt,
          failed_pin_attempts, total_failed_pin_attempts, pin_locked_until, pin_lockout_tier,
          biometric_preview_enabled, biometric_credentials_json,
          balance_minor, reserved_balance_minor, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        user.id,
        user.name,
        user.handle,
        user.email,
        user.phone,
        user.role,
        user.kycTier,
        user.idReference ?? null,
        user.passwordHash,
        user.passwordSalt,
        user.pinHash ?? null,
        user.pinSalt ?? null,
        user.failedPinAttempts,
        user.totalFailedPinAttempts,
        user.pinLockedUntil ?? null,
        user.pinLockoutTier,
        user.biometricPreviewEnabled ? 1 : 0,
        JSON.stringify(user.biometricCredentials ?? []),
        toMinor(user.balance),
        toMinor(user.reservedBalance),
        user.createdAt,
      );
  }

  public updateUser(user: StoredUser): void {
    this.sqlite
      .prepare(
        `UPDATE users SET
          name = ?, phone = ?, kyc_tier = ?, id_reference = ?,
          pin_hash = ?, pin_salt = ?,
          failed_pin_attempts = ?, total_failed_pin_attempts = ?, pin_locked_until = ?, pin_lockout_tier = ?,
          biometric_preview_enabled = ?, biometric_credentials_json = ?,
          balance_minor = ?, reserved_balance_minor = ?
        WHERE id = ?`,
      )
      .run(
        user.name,
        user.phone,
        user.kycTier,
        user.idReference ?? null,
        user.pinHash ?? null,
        user.pinSalt ?? null,
        user.failedPinAttempts,
        user.totalFailedPinAttempts,
        user.pinLockedUntil ?? null,
        user.pinLockoutTier,
        user.biometricPreviewEnabled ? 1 : 0,
        JSON.stringify(user.biometricCredentials ?? []),
        toMinor(user.balance),
        toMinor(user.reservedBalance),
        user.id,
      );
  }

  public getUserDailyOutflow(userId: string): number {
    const sinceIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const row = this.sqlite
      .prepare(
        `SELECT COALESCE(SUM(amount_minor + fee_minor), 0) AS total_minor
         FROM transactions
         WHERE user_id = ? AND direction = 'debit' AND status != 'refunded' AND created_at >= ?`,
      )
      .get(userId, sinceIso) as { total_minor: number };
    return fromMinor(Number(row.total_minor || 0));
  }

  public insertTransaction(tx: StoredTransaction): void {
    this.sqlite
      .prepare(
        `INSERT INTO transactions (
          id, user_id, type, status, amount_minor, fee_minor, direction, channel,
          counterparty_name, counterparty_handle, note, order_id, receipt_token, created_at, balance_after_minor
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        tx.id,
        tx.userId,
        tx.type,
        tx.status,
        toMinor(tx.amount),
        toMinor(tx.fee),
        tx.direction,
        tx.channel,
        tx.counterpartyName,
        tx.counterpartyHandle ?? null,
        tx.note,
        tx.orderId ?? null,
        tx.receiptToken ?? null,
        tx.createdAt,
        toMinor(tx.balanceAfter),
      );
  }

  private mapTransactionRow(row: Record<string, unknown>): StoredTransaction {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      type: row.type as StoredTransaction['type'],
      status: row.status as StoredTransaction['status'],
      amount: fromMinor(Number(row.amount_minor)),
      fee: fromMinor(Number(row.fee_minor)),
      direction: row.direction as 'credit' | 'debit',
      channel: row.channel as StoredTransaction['channel'],
      counterpartyName: String(row.counterparty_name),
      counterpartyHandle: typeof row.counterparty_handle === 'string' ? row.counterparty_handle : undefined,
      note: String(row.note),
      orderId: typeof row.order_id === 'string' ? row.order_id : undefined,
      receiptToken: typeof row.receipt_token === 'string' ? row.receipt_token : undefined,
      createdAt: String(row.created_at),
      balanceAfter: fromMinor(Number(row.balance_after_minor)),
    };
  }

  public getUserTransactions(
    userId: string,
    opts: { limit?: number; offset?: number; q?: string; filter?: string } = {},
  ): { transactions: StoredTransaction[]; total: number; hasMore: boolean } {
    const limit = Math.min(50, Math.max(1, opts.limit ?? 15));
    const offset = Math.max(0, opts.offset ?? 0);
    const clauses = ['user_id = ?'];
    const args: Array<string | number> = [userId];

    if (opts.filter === 'credit') {
      clauses.push("direction = 'credit'");
    } else if (opts.filter === 'debit') {
      clauses.push("direction = 'debit'");
    } else if (opts.filter === 'escrow') {
      clauses.push("type IN ('escrow_hold', 'escrow_release', 'escrow_refund')");
    }

    if (opts.q) {
      const pat = `%${opts.q.toLowerCase()}%`;
      clauses.push(
        '(LOWER(counterparty_name) LIKE ? OR LOWER(COALESCE(counterparty_handle, \'\')) LIKE ? OR LOWER(note) LIKE ? OR LOWER(id) LIKE ?)',
      );
      args.push(pat, pat, pat, pat);
    }

    const where = clauses.join(' AND ');
    const countRow = this.sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM transactions WHERE ${where}`)
      .get(...args) as { cnt: number };
    const rows = this.sqlite
      .prepare(`SELECT * FROM transactions WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...args, limit, offset) as Array<Record<string, unknown>>;

    const total = Number(countRow.cnt || 0);
    return {
      transactions: rows.map((r) => this.mapTransactionRow(r)),
      total,
      hasMore: offset + rows.length < total,
    };
  }

  public findTransactionForMerchant(txOrOrderId: string, merchantId: string): StoredTransaction | null {
    const row = this.sqlite
      .prepare('SELECT * FROM transactions WHERE (id = ? OR order_id = ?) AND user_id = ? LIMIT 1')
      .get(txOrOrderId, txOrOrderId, merchantId) as Record<string, unknown> | undefined;
    return row ? this.mapTransactionRow(row) : null;
  }

  public updateEscrowHoldTxStatus(orderId: string, buyerId: string, status: StoredTransaction['status']): void {
    this.sqlite
      .prepare("UPDATE transactions SET status = ? WHERE order_id = ? AND user_id = ? AND type = 'escrow_hold'")
      .run(status, orderId, buyerId);
  }

  // --- Orders & Listings ---
  private mapOrderRow(row: Record<string, unknown>): StoredOrder {
    return {
      id: String(row.id),
      listingId: typeof row.listing_id === 'string' ? row.listing_id : undefined,
      title: String(row.title),
      buyerId: String(row.buyer_id),
      buyerName: String(row.buyer_name),
      buyerHandle: String(row.buyer_handle),
      sellerId: String(row.seller_id),
      sellerName: String(row.seller_name),
      sellerHandle: String(row.seller_handle),
      quantity: Number(row.quantity),
      totalAmount: fromMinor(Number(row.total_amount_minor)),
      note: String(row.note),
      status: row.status as StoredOrder['status'],
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public insertOrder(order: StoredOrder): void {
    this.sqlite
      .prepare(
        `INSERT INTO orders (
          id, listing_id, title, buyer_id, buyer_name, buyer_handle,
          seller_id, seller_name, seller_handle, quantity, total_amount_minor,
          note, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        order.id,
        order.listingId ?? null,
        order.title,
        order.buyerId,
        order.buyerName,
        order.buyerHandle,
        order.sellerId,
        order.sellerName,
        order.sellerHandle,
        order.quantity,
        toMinor(order.totalAmount),
        order.note,
        order.status,
        order.createdAt,
        order.updatedAt,
      );
  }

  public getOrderById(id: string): StoredOrder | null {
    const row = this.sqlite.prepare('SELECT * FROM orders WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapOrderRow(row) : null;
  }

  public getUserOrders(userId: string): StoredOrder[] {
    const rows = this.sqlite
      .prepare('SELECT * FROM orders WHERE buyer_id = ? OR seller_id = ? ORDER BY created_at DESC')
      .all(userId, userId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapOrderRow(r));
  }

  public getUserEscrowHeldBalance(buyerId: string): number {
    const row = this.sqlite
      .prepare("SELECT COALESCE(SUM(total_amount_minor), 0) AS total_minor FROM orders WHERE buyer_id = ? AND status = 'in_escrow'")
      .get(buyerId) as { total_minor: number };
    return fromMinor(Number(row.total_minor || 0));
  }

  public updateOrderStatus(id: string, status: StoredOrder['status'], updatedAt: string): void {
    this.sqlite
      .prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, updatedAt, id);
  }

  private mapListingRow(row: Record<string, unknown>): StoredListing {
    return {
      id: String(row.id),
      sellerId: String(row.seller_id),
      sellerName: String(row.seller_name),
      sellerHandle: String(row.seller_handle),
      title: String(row.title),
      description: String(row.description),
      category: row.category as StoredListing['category'],
      price: fromMinor(Number(row.price_minor)),
      escrowEnabled: Number(row.escrow_enabled) === 1,
      active: Number(row.active) === 1,
      createdAt: String(row.created_at),
    };
  }

  public getActiveListings(opts: { limit: number; offset: number; q?: string; category?: string }) {
    const clauses = ['active = 1'];
    const args: Array<string | number> = [];
    if (opts.category && opts.category !== 'All') {
      clauses.push('category = ?');
      args.push(opts.category);
    }
    if (opts.q) {
      const pat = `%${opts.q.toLowerCase()}%`;
      clauses.push(
        '(LOWER(title) LIKE ? OR LOWER(description) LIKE ? OR LOWER(seller_name) LIKE ? OR LOWER(seller_handle) LIKE ?)',
      );
      args.push(pat, pat, pat, pat);
    }
    const where = clauses.join(' AND ');
    const countRow = this.sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM listings WHERE ${where}`)
      .get(...args) as { cnt: number };
    const rows = this.sqlite
      .prepare(`SELECT * FROM listings WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...args, opts.limit, opts.offset) as Array<Record<string, unknown>>;
    const total = Number(countRow.cnt || 0);
    return {
      listings: rows.map((r) => this.mapListingRow(r)),
      total,
      hasMore: opts.offset + rows.length < total,
    };
  }

  public insertListing(listing: StoredListing): void {
    this.sqlite
      .prepare(
        `INSERT INTO listings (
          id, seller_id, seller_name, seller_handle, title, description,
          category, price_minor, escrow_enabled, active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        listing.id,
        listing.sellerId,
        listing.sellerName,
        listing.sellerHandle,
        listing.title,
        listing.description,
        listing.category,
        toMinor(listing.price),
        listing.escrowEnabled ? 1 : 0,
        listing.active ? 1 : 0,
        listing.createdAt,
      );
  }

  public getListingById(id: string): StoredListing | null {
    const row = this.sqlite.prepare('SELECT * FROM listings WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapListingRow(row) : null;
  }

  public deactivateListing(id: string): void {
    this.sqlite.prepare('UPDATE listings SET active = 0 WHERE id = ?').run(id);
  }

  // --- Payment Requests ---
  private mapPaymentRequestRow(row: Record<string, unknown>): StoredPaymentRequest {
    return {
      code: String(row.code),
      creatorId: String(row.creator_id),
      creatorName: String(row.creator_name),
      creatorHandle: String(row.creator_handle),
      title: String(row.title),
      amount: fromMinor(Number(row.amount_minor)),
      status: row.status as StoredPaymentRequest['status'],
      paidByHandle: typeof row.paid_by_handle === 'string' ? row.paid_by_handle : undefined,
      createdAt: String(row.created_at),
      paidAt: typeof row.paid_at === 'string' ? row.paid_at : undefined,
    };
  }

  public getUserPaymentRequests(userId: string): StoredPaymentRequest[] {
    const rows = this.sqlite
      .prepare('SELECT * FROM payment_requests WHERE creator_id = ? ORDER BY created_at DESC')
      .all(userId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapPaymentRequestRow(r));
  }

  public getPaymentRequestByCode(code: string): StoredPaymentRequest | null {
    const row = this.sqlite.prepare('SELECT * FROM payment_requests WHERE code = ?').get(code) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapPaymentRequestRow(row) : null;
  }

  public insertPaymentRequest(pr: StoredPaymentRequest): void {
    this.sqlite
      .prepare(
        `INSERT INTO payment_requests (
          code, creator_id, creator_name, creator_handle, title, amount_minor,
          status, paid_by_handle, created_at, paid_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        pr.code,
        pr.creatorId,
        pr.creatorName,
        pr.creatorHandle,
        pr.title,
        toMinor(pr.amount),
        pr.status,
        pr.paidByHandle ?? null,
        pr.createdAt,
        pr.paidAt ?? null,
      );
  }

  public markPaymentRequestPaid(code: string, paidByHandle: string, paidAt: string): void {
    this.sqlite
      .prepare("UPDATE payment_requests SET status = 'paid', paid_by_handle = ?, paid_at = ? WHERE code = ?")
      .run(paidByHandle, paidAt, code);
  }

  // --- Virtual Cards (encrypted PAN & CVV at rest) ---
  private mapCardRow(row: Record<string, unknown>): StoredCard {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      label: String(row.label),
      last4: String(row.last4),
      maskedNumber: String(row.masked_number),
      fullNumber: decryptAtRest(String(row.full_number_enc)),
      expiry: String(row.expiry),
      cvv: decryptAtRest(String(row.cvv_enc)),
      balance: fromMinor(Number(row.balance_minor)),
      monthlyLimit: fromMinor(Number(row.monthly_limit_minor)),
      frozen: Number(row.frozen) === 1,
      createdAt: String(row.created_at),
    };
  }

  public getUserCards(userId: string): StoredCard[] {
    const rows = this.sqlite
      .prepare('SELECT * FROM cards WHERE user_id = ? ORDER BY created_at DESC')
      .all(userId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCardRow(r));
  }

  public getCardByIdForUser(cardId: string, userId: string): StoredCard | null {
    const row = this.sqlite
      .prepare('SELECT * FROM cards WHERE id = ? AND user_id = ?')
      .get(cardId, userId) as Record<string, unknown> | undefined;
    return row ? this.mapCardRow(row) : null;
  }

  public insertCard(card: StoredCard): void {
    this.sqlite
      .prepare(
        `INSERT INTO cards (
          id, user_id, label, last4, masked_number, full_number_enc, expiry, cvv_enc,
          balance_minor, monthly_limit_minor, frozen, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        card.id,
        card.userId,
        card.label,
        card.last4,
        card.maskedNumber,
        encryptAtRest(card.fullNumber),
        card.expiry,
        encryptAtRest(card.cvv),
        toMinor(card.balance),
        toMinor(card.monthlyLimit),
        card.frozen ? 1 : 0,
        card.createdAt,
      );
  }

  public updateCard(card: StoredCard): void {
    this.sqlite
      .prepare('UPDATE cards SET balance_minor = ?, monthly_limit_minor = ?, frozen = ? WHERE id = ?')
      .run(toMinor(card.balance), toMinor(card.monthlyLimit), card.frozen ? 1 : 0, card.id);
  }

  // --- Recipients & Meters ---
  public getUserRecipients(ownerId: string): StoredRecipient[] {
    const rows = this.sqlite
      .prepare('SELECT * FROM recipients WHERE owner_id = ? ORDER BY created_at DESC')
      .all(ownerId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      ownerId: String(r.owner_id),
      name: String(r.name),
      handleOrAccount: String(r.handle_or_account),
      channel: r.channel as StoredRecipient['channel'],
      createdAt: String(r.created_at),
    }));
  }

  public insertRecipient(rec: StoredRecipient): void {
    this.sqlite
      .prepare('INSERT INTO recipients (id, owner_id, name, handle_or_account, channel, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(rec.id, rec.ownerId, rec.name, rec.handleOrAccount, rec.channel, rec.createdAt);
  }

  public deleteRecipient(id: string, ownerId: string): boolean {
    const info = this.sqlite
      .prepare('DELETE FROM recipients WHERE id = ? AND owner_id = ?')
      .run(id, ownerId);
    return Number(info.changes) > 0;
  }

  public getUserMeters(ownerId: string): StoredMeter[] {
    const rows = this.sqlite
      .prepare('SELECT * FROM meters WHERE owner_id = ? ORDER BY created_at DESC')
      .all(ownerId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      ownerId: String(r.owner_id),
      provider: r.provider as StoredMeter['provider'],
      accountNumber: String(r.account_number),
      label: String(r.label),
      createdAt: String(r.created_at),
    }));
  }

  public getMeterByIdForUser(id: string, ownerId: string): StoredMeter | null {
    const row = this.sqlite
      .prepare('SELECT * FROM meters WHERE id = ? AND owner_id = ?')
      .get(id, ownerId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      ownerId: String(row.owner_id),
      provider: row.provider as StoredMeter['provider'],
      accountNumber: String(row.account_number),
      label: String(row.label),
      createdAt: String(row.created_at),
    };
  }

  public insertMeter(m: StoredMeter): void {
    this.sqlite
      .prepare('INSERT INTO meters (id, owner_id, provider, account_number, label, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(m.id, m.ownerId, m.provider, m.accountNumber, m.label, m.createdAt);
  }

  public deleteMeter(id: string, ownerId: string): boolean {
    const info = this.sqlite
      .prepare('DELETE FROM meters WHERE id = ? AND owner_id = ?')
      .run(id, ownerId);
    return Number(info.changes) > 0;
  }

  // --- Merchant Keys ---
  private mapMerchantKeyRow(row: Record<string, unknown>): StoredMerchantKey {
    return {
      id: String(row.id),
      ownerId: String(row.owner_id),
      label: String(row.label),
      publicKey: String(row.public_key),
      secretKeyHash: String(row.secret_key_hash),
      secretKeyPrefix: String(row.secret_key_prefix),
      webhookSecret: decryptAtRest(String(row.webhook_secret_enc)),
      allowedOrigins: JSON.parse(String(row.allowed_origins_json || '[]')),
      webhookUrl: typeof row.webhook_url === 'string' ? row.webhook_url : undefined,
      active: Number(row.active) === 1,
      lastUsedAt: typeof row.last_used_at === 'string' ? row.last_used_at : undefined,
      createdAt: String(row.created_at),
    };
  }

  public getActiveKeysForUser(ownerId: string): StoredMerchantKey[] {
    const rows = this.sqlite
      .prepare('SELECT * FROM merchant_keys WHERE owner_id = ? AND active = 1 ORDER BY created_at DESC')
      .all(ownerId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapMerchantKeyRow(r));
  }

  public getAllActiveKeys(): StoredMerchantKey[] {
    const rows = this.sqlite
      .prepare('SELECT * FROM merchant_keys WHERE active = 1')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapMerchantKeyRow(r));
  }

  public getKeyByIdForUser(id: string, ownerId: string): StoredMerchantKey | null {
    const row = this.sqlite
      .prepare('SELECT * FROM merchant_keys WHERE id = ? AND owner_id = ? AND active = 1')
      .get(id, ownerId) as Record<string, unknown> | undefined;
    return row ? this.mapMerchantKeyRow(row) : null;
  }

  public getKeyByPublicKey(publicKey: string, requireActive = false): StoredMerchantKey | null {
    const sql = requireActive
      ? 'SELECT * FROM merchant_keys WHERE public_key = ? AND active = 1'
      : 'SELECT * FROM merchant_keys WHERE public_key = ?';
    const row = this.sqlite.prepare(sql).get(publicKey) as Record<string, unknown> | undefined;
    return row ? this.mapMerchantKeyRow(row) : null;
  }

  public insertMerchantKey(k: StoredMerchantKey): void {
    this.sqlite
      .prepare(
        `INSERT INTO merchant_keys (
          id, owner_id, label, public_key, secret_key_hash, secret_key_prefix,
          webhook_secret_enc, allowed_origins_json, webhook_url, active, last_used_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        k.id,
        k.ownerId,
        k.label,
        k.publicKey,
        k.secretKeyHash,
        k.secretKeyPrefix,
        encryptAtRest(k.webhookSecret),
        JSON.stringify(k.allowedOrigins),
        k.webhookUrl ?? null,
        k.active ? 1 : 0,
        k.lastUsedAt ?? null,
        k.createdAt,
      );
  }

  public updateMerchantKey(k: StoredMerchantKey): void {
    this.sqlite
      .prepare(
        `UPDATE merchant_keys SET
          label = ?, secret_key_hash = ?, secret_key_prefix = ?,
          allowed_origins_json = ?, active = ?, last_used_at = ?
        WHERE id = ?`,
      )
      .run(
        k.label,
        k.secretKeyHash,
        k.secretKeyPrefix,
        JSON.stringify(k.allowedOrigins),
        k.active ? 1 : 0,
        k.lastUsedAt ?? null,
        k.id,
      );
  }

  // --- Checkout Sessions ---
  private mapCheckoutSessionRow(row: Record<string, unknown>): StoredCheckoutSession {
    return {
      id: String(row.id),
      merchantId: String(row.merchant_id),
      merchantName: String(row.merchant_name),
      merchantHandle: String(row.merchant_handle),
      publicKey: String(row.public_key),
      amount: fromMinor(Number(row.amount_minor)),
      refundedAmount: fromMinor(Number(row.refunded_amount_minor || 0)),
      reservedAmount: fromMinor(Number(row.reserved_amount_minor || 0)),
      title: String(row.title),
      reference: typeof row.reference === 'string' ? row.reference : undefined,
      customerEmail: typeof row.customer_email === 'string' ? row.customer_email : undefined,
      metadata: typeof row.metadata_json === 'string' ? JSON.parse(row.metadata_json) : undefined,
      returnUrl: typeof row.return_url === 'string' ? row.return_url : undefined,
      cancelUrl: typeof row.cancel_url === 'string' ? row.cancel_url : undefined,
      parentOrigin: typeof row.parent_origin === 'string' ? row.parent_origin : undefined,
      allowedOrigins: JSON.parse(String(row.allowed_origins_json || '[]')),
      status: row.status as StoredCheckoutSession['status'],
      payerId: typeof row.payer_id === 'string' ? row.payer_id : undefined,
      payerHandle: typeof row.payer_handle === 'string' ? row.payer_handle : undefined,
      transactionId: typeof row.transaction_id === 'string' ? row.transaction_id : undefined,
      proofSignature: typeof row.proof_signature === 'string' ? row.proof_signature : undefined,
      createdAt: String(row.created_at),
      expiresAt: String(row.expires_at),
      paidAt: typeof row.paid_at === 'string' ? row.paid_at : undefined,
      refundedAt: typeof row.refunded_at === 'string' ? row.refunded_at : undefined,
    };
  }

  public insertCheckoutSession(s: StoredCheckoutSession): void {
    this.sqlite
      .prepare(
        `INSERT INTO checkout_sessions (
          id, merchant_id, merchant_name, merchant_handle, public_key,
          amount_minor, refunded_amount_minor, reserved_amount_minor,
          title, reference, customer_email, metadata_json,
          return_url, cancel_url, parent_origin, allowed_origins_json,
          status, payer_id, payer_handle, transaction_id, proof_signature,
          created_at, expires_at, paid_at, refunded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        s.id,
        s.merchantId,
        s.merchantName,
        s.merchantHandle,
        s.publicKey,
        toMinor(s.amount),
        toMinor(s.refundedAmount),
        toMinor(s.reservedAmount),
        s.title,
        s.reference ?? null,
        s.customerEmail ?? null,
        s.metadata ? JSON.stringify(s.metadata) : null,
        s.returnUrl ?? null,
        s.cancelUrl ?? null,
        s.parentOrigin ?? null,
        JSON.stringify(s.allowedOrigins),
        s.status,
        s.payerId ?? null,
        s.payerHandle ?? null,
        s.transactionId ?? null,
        s.proofSignature ?? null,
        s.createdAt,
        s.expiresAt,
        s.paidAt ?? null,
        s.refundedAt ?? null,
      );
  }

  public updateCheckoutSession(s: StoredCheckoutSession): void {
    this.sqlite
      .prepare(
        `UPDATE checkout_sessions SET
          refunded_amount_minor = ?, reserved_amount_minor = ?, status = ?,
          payer_id = ?, payer_handle = ?, transaction_id = ?, proof_signature = ?,
          paid_at = ?, refunded_at = ?
        WHERE id = ?`,
      )
      .run(
        toMinor(s.refundedAmount),
        toMinor(s.reservedAmount),
        s.status,
        s.payerId ?? null,
        s.payerHandle ?? null,
        s.transactionId ?? null,
        s.proofSignature ?? null,
        s.paidAt ?? null,
        s.refundedAt ?? null,
        s.id,
      );
  }

  public getCheckoutSessionById(id: string): StoredCheckoutSession | null {
    const row = this.sqlite.prepare('SELECT * FROM checkout_sessions WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapCheckoutSessionRow(row) : null;
  }

  public findCheckoutSessionForMerchant(opts: {
    merchantId: string;
    sessionId?: string;
    transactionId?: string;
  }): StoredCheckoutSession | null {
    if (opts.sessionId) {
      const row = this.sqlite
        .prepare('SELECT * FROM checkout_sessions WHERE id = ? AND merchant_id = ?')
        .get(opts.sessionId, opts.merchantId) as Record<string, unknown> | undefined;
      return row ? this.mapCheckoutSessionRow(row) : null;
    }
    if (opts.transactionId) {
      const row = this.sqlite
        .prepare('SELECT * FROM checkout_sessions WHERE transaction_id = ? AND merchant_id = ?')
        .get(opts.transactionId, opts.merchantId) as Record<string, unknown> | undefined;
      return row ? this.mapCheckoutSessionRow(row) : null;
    }
    return null;
  }

  public listMerchantSessions(
    merchantId: string,
    opts: { status?: string; reference?: string; limit?: number; offset?: number } = {},
  ) {
    const clauses = ['merchant_id = ?'];
    const args: Array<string | number> = [merchantId];
    if (opts.status) {
      clauses.push('status = ?');
      args.push(opts.status);
    }
    if (opts.reference) {
      clauses.push('reference = ?');
      args.push(opts.reference);
    }
    const where = clauses.join(' AND ');
    const limit = Math.min(100, Math.max(1, opts.limit ?? 30));
    const offset = Math.max(0, opts.offset ?? 0);
    const countRow = this.sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM checkout_sessions WHERE ${where}`)
      .get(...args) as { cnt: number };
    const rows = this.sqlite
      .prepare(`SELECT * FROM checkout_sessions WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...args, limit, offset) as Array<Record<string, unknown>>;
    const total = Number(countRow.cnt || 0);
    return {
      sessions: rows.map((r) => this.mapCheckoutSessionRow(r)),
      total,
      hasMore: offset + rows.length < total,
    };
  }

  public expireStaleMerchantSessions(merchantId: string): StoredCheckoutSession[] {
    const nowIso = new Date().toISOString();
    const staleRows = this.sqlite
      .prepare("SELECT * FROM checkout_sessions WHERE merchant_id = ? AND status = 'open' AND expires_at < ?")
      .all(merchantId, nowIso) as Array<Record<string, unknown>>;
    if (staleRows.length > 0) {
      this.sqlite
        .prepare("UPDATE checkout_sessions SET status = 'expired' WHERE merchant_id = ? AND status = 'open' AND expires_at < ?")
        .run(merchantId, nowIso);
    }
    return staleRows.map((r) => ({ ...this.mapCheckoutSessionRow(r), status: 'expired' }));
  }

  // --- Webhooks & Deliveries & Sandbox Inbox ---
  private mapWebhookRow(row: Record<string, unknown>): StoredWebhookEndpoint {
    return {
      id: String(row.id),
      ownerId: String(row.owner_id),
      label: String(row.label),
      url: String(row.url),
      mode: row.mode === 'sandbox_inbox' ? 'sandbox_inbox' : 'https',
      secret: decryptAtRest(String(row.secret_enc)),
      secretPrefix: String(row.secret_prefix),
      events: JSON.parse(String(row.events_json || '[]')),
      active: Number(row.active) === 1,
      lastStatus: typeof row.last_status === 'number' ? row.last_status : undefined,
      lastDeliveryAt: typeof row.last_delivery_at === 'string' ? row.last_delivery_at : undefined,
      createdAt: String(row.created_at),
    };
  }

  public getWebhooksForUser(ownerId: string): StoredWebhookEndpoint[] {
    const rows = this.sqlite
      .prepare('SELECT * FROM webhook_endpoints WHERE owner_id = ? ORDER BY created_at DESC')
      .all(ownerId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapWebhookRow(r));
  }

  public getWebhookById(id: string): StoredWebhookEndpoint | null {
    const row = this.sqlite.prepare('SELECT * FROM webhook_endpoints WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapWebhookRow(row) : null;
  }

  public insertWebhookEndpoint(ep: StoredWebhookEndpoint): void {
    this.sqlite
      .prepare(
        `INSERT INTO webhook_endpoints (
          id, owner_id, label, url, mode, secret_enc, secret_prefix, events_json, active, last_status, last_delivery_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ep.id,
        ep.ownerId,
        ep.label,
        ep.url,
        ep.mode,
        encryptAtRest(ep.secret),
        ep.secretPrefix,
        JSON.stringify(ep.events),
        ep.active ? 1 : 0,
        ep.lastStatus ?? null,
        ep.lastDeliveryAt ?? null,
        ep.createdAt,
      );
  }

  public updateWebhookEndpoint(ep: StoredWebhookEndpoint): void {
    this.sqlite
      .prepare(
        `UPDATE webhook_endpoints SET
          label = ?, url = ?, mode = ?, secret_enc = ?, secret_prefix = ?,
          events_json = ?, active = ?, last_status = ?, last_delivery_at = ?
        WHERE id = ?`,
      )
      .run(
        ep.label,
        ep.url,
        ep.mode,
        encryptAtRest(ep.secret),
        ep.secretPrefix,
        JSON.stringify(ep.events),
        ep.active ? 1 : 0,
        ep.lastStatus ?? null,
        ep.lastDeliveryAt ?? null,
        ep.id,
      );
  }

  public deleteWebhookEndpoint(id: string, ownerId: string): StoredWebhookEndpoint | null {
    const existing = this.getWebhookById(id);
    if (!existing || existing.ownerId !== ownerId) return null;
    this.sqlite.prepare('DELETE FROM webhook_endpoints WHERE id = ? AND owner_id = ?').run(id, ownerId);
    return existing;
  }

  private mapDeliveryRow(row: Record<string, unknown>): StoredWebhookDelivery {
    return {
      id: String(row.id),
      ownerId: String(row.owner_id),
      endpointId: String(row.endpoint_id),
      endpointUrl: String(row.endpoint_url),
      eventId: String(row.event_id),
      eventType: row.event_type as WebhookEventType,
      sessionId: typeof row.session_id === 'string' ? row.session_id : undefined,
      status: row.status as StoredWebhookDelivery['status'],
      httpStatus: typeof row.http_status === 'number' ? row.http_status : undefined,
      responseSnippet: typeof row.response_snippet === 'string' ? row.response_snippet : undefined,
      errorMessage: typeof row.error_message === 'string' ? row.error_message : undefined,
      attemptCount: Number(row.attempt_count),
      maxAttempts: Number(row.max_attempts),
      latencyMs: typeof row.latency_ms === 'number' ? row.latency_ms : undefined,
      payloadJson: String(row.payload_json),
      nextRetryAt: typeof row.next_retry_at === 'string' ? row.next_retry_at : undefined,
      lockedUntil: typeof row.locked_until === 'number' ? row.locked_until : undefined,
      createdAt: String(row.created_at),
      deliveredAt: typeof row.delivered_at === 'string' ? row.delivered_at : undefined,
    };
  }

  public insertDelivery(d: StoredWebhookDelivery): void {
    this.sqlite
      .prepare(
        `INSERT INTO webhook_deliveries (
          id, owner_id, endpoint_id, endpoint_url, event_id, event_type, session_id,
          status, http_status, response_snippet, error_message, attempt_count, max_attempts,
          latency_ms, payload_json, next_retry_at, locked_until, created_at, delivered_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        d.id,
        d.ownerId,
        d.endpointId,
        d.endpointUrl,
        d.eventId,
        d.eventType,
        d.sessionId ?? null,
        d.status,
        d.httpStatus ?? null,
        d.responseSnippet ?? null,
        d.errorMessage ?? null,
        d.attemptCount,
        d.maxAttempts,
        d.latencyMs ?? null,
        d.payloadJson,
        d.nextRetryAt ?? null,
        d.lockedUntil ?? null,
        d.createdAt,
        d.deliveredAt ?? null,
      );
  }

  public updateDelivery(d: StoredWebhookDelivery): void {
    this.sqlite
      .prepare(
        `UPDATE webhook_deliveries SET
          status = ?, http_status = ?, response_snippet = ?, error_message = ?,
          attempt_count = ?, max_attempts = ?, latency_ms = ?,
          next_retry_at = ?, locked_until = ?, delivered_at = ?
        WHERE id = ?`,
      )
      .run(
        d.status,
        d.httpStatus ?? null,
        d.responseSnippet ?? null,
        d.errorMessage ?? null,
        d.attemptCount,
        d.maxAttempts,
        d.latencyMs ?? null,
        d.nextRetryAt ?? null,
        d.lockedUntil ?? null,
        d.deliveredAt ?? null,
        d.id,
      );
  }

  public getDeliveriesForUser(ownerId: string, limit = 40): StoredWebhookDelivery[] {
    const rows = this.sqlite
      .prepare('SELECT * FROM webhook_deliveries WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(ownerId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapDeliveryRow(r));
  }

  public getDeliveryByIdForUser(id: string, ownerId: string): StoredWebhookDelivery | null {
    const row = this.sqlite
      .prepare('SELECT * FROM webhook_deliveries WHERE id = ? AND owner_id = ?')
      .get(id, ownerId) as Record<string, unknown> | undefined;
    return row ? this.mapDeliveryRow(row) : null;
  }

  public claimDueWebhookDeliveries(limit = 10): StoredWebhookDelivery[] {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const lockUntil = nowMs + 30_000;
    return this.runInTransaction(() => {
      const rows = this.sqlite
        .prepare(
          `SELECT * FROM webhook_deliveries
           WHERE status = 'retrying'
             AND next_retry_at IS NOT NULL
             AND next_retry_at <= ?
             AND attempt_count < max_attempts
             AND (locked_until IS NULL OR locked_until < ?)
           ORDER BY next_retry_at ASC
           LIMIT ?`,
        )
        .all(nowIso, nowMs, limit) as Array<Record<string, unknown>>;

      const claimed: StoredWebhookDelivery[] = [];
      for (const row of rows) {
        const d = this.mapDeliveryRow(row);
        d.lockedUntil = lockUntil;
        d.nextRetryAt = undefined;
        this.sqlite
          .prepare('UPDATE webhook_deliveries SET locked_until = ?, next_retry_at = NULL WHERE id = ?')
          .run(lockUntil, d.id);
        claimed.push(d);
      }
      return claimed;
    });
  }

  public insertSandboxInboxMessage(msg: StoredSandboxWebhookMessage): void {
    this.sqlite
      .prepare(
        `INSERT INTO sandbox_webhook_inbox (
          id, owner_id, event_id, event_type, signature_header, signature_valid, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        msg.id,
        msg.ownerId,
        msg.eventId,
        msg.eventType,
        msg.signatureHeader,
        msg.signatureValid ? 1 : 0,
        msg.payloadJson,
        msg.createdAt,
      );
  }

  public getSandboxInboxForUser(ownerId: string, limit = 25): StoredSandboxWebhookMessage[] {
    const rows = this.sqlite
      .prepare('SELECT * FROM sandbox_webhook_inbox WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(ownerId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      ownerId: String(r.owner_id),
      eventId: String(r.event_id),
      eventType: r.event_type as WebhookEventType,
      signatureHeader: String(r.signature_header),
      signatureValid: Number(r.signature_valid) === 1,
      payloadJson: String(r.payload_json),
      createdAt: String(r.created_at),
    }));
  }

  // --- Security Audit Events ---
  public insertSecurityEvent(ev: StoredSecurityEvent): void {
    this.sqlite
      .prepare(
        'INSERT INTO security_events (id, user_id, event_type, method, outcome, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(ev.id, ev.userId, ev.eventType, ev.method, ev.outcome, ev.detail, ev.createdAt);
  }

  public getSecurityEventsForUser(userId: string, limit = 30): StoredSecurityEvent[] {
    const rows = this.sqlite
      .prepare('SELECT * FROM security_events WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(userId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      eventType: r.event_type as StoredSecurityEvent['eventType'],
      method: r.method as StoredSecurityEvent['method'],
      outcome: r.outcome as StoredSecurityEvent['outcome'],
      detail: String(r.detail),
      createdAt: String(r.created_at),
    }));
  }

  // --- Durable Auth Sessions, SCA, WebAuthn Challenges, OTPs & Idempotency ---
  public saveSession(tokenHash: string, userId: string, expiresAt: number): void {
    this.runInTransaction(() => {
      this.sqlite.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
      this.sqlite
        .prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
        .run(tokenHash, userId, expiresAt, Date.now());
      // Cap active sessions per user at 5 (evict oldest)
      const old = this.sqlite
        .prepare('SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT -1 OFFSET 5')
        .all(userId) as Array<{ token_hash: string }>;
      for (const row of old) {
        this.sqlite.prepare('DELETE FROM sessions WHERE token_hash = ?').run(row.token_hash);
      }
    });
  }

  public getSessionUserId(rawToken: string): string | null {
    const tokenHash = hashSha256(rawToken);
    const row = this.sqlite
      .prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?')
      .get(tokenHash) as { user_id: string; expires_at: number } | undefined;
    if (!row) return null;
    if (Date.now() > Number(row.expires_at)) {
      this.sqlite.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    return row.user_id;
  }

  public deleteSession(rawToken: string): void {
    this.sqlite.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashSha256(rawToken));
  }

  public revokeAllUserSessions(userId: string): void {
    this.sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  public saveScaAuthorization(tokenHash: string, record: ScaAuthRecord): void {
    this.sqlite.prepare('DELETE FROM sca_authorizations WHERE expires_at <= ?').run(Date.now());
    this.sqlite
      .prepare(
        `INSERT INTO sca_authorizations (token_hash, user_id, action, target, amount_minor, method, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        tokenHash,
        record.userId,
        record.action,
        record.target,
        record.amountMinor,
        record.method,
        record.expiresAt,
      );
  }

  public consumeScaAuthorization(rawToken: string): ScaAuthRecord | null {
    const tokenHash = hashSha256(rawToken);
    return this.runInTransaction(() => {
      const row = this.sqlite
        .prepare('SELECT * FROM sca_authorizations WHERE token_hash = ?')
        .get(tokenHash) as Record<string, unknown> | undefined;
      if (!row) return null;
      this.sqlite.prepare('DELETE FROM sca_authorizations WHERE token_hash = ?').run(tokenHash);
      if (Date.now() > Number(row.expires_at)) return null;
      return {
        userId: String(row.user_id),
        action: String(row.action),
        target: String(row.target),
        amountMinor: Number(row.amount_minor),
        method: row.method === 'biometric' ? 'biometric' : 'pin',
        expiresAt: Number(row.expires_at),
      };
    });
  }

  public saveWebAuthnChallenge(record: WebAuthnChallengeRecord): void {
    this.sqlite.prepare('DELETE FROM webauthn_challenges WHERE expires_at <= ?').run(Date.now());
    this.sqlite
      .prepare(
        `INSERT INTO webauthn_challenges (challenge_id, challenge, user_id, rp_id, type, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.challengeId,
        record.challenge,
        record.userId ?? null,
        record.rpId,
        record.type,
        record.expiresAt,
      );
  }

  public consumeWebAuthnChallenge(challengeId: string): WebAuthnChallengeRecord | null {
    return this.runInTransaction(() => {
      const row = this.sqlite
        .prepare('SELECT * FROM webauthn_challenges WHERE challenge_id = ?')
        .get(challengeId) as Record<string, unknown> | undefined;
      if (!row) return null;
      this.sqlite.prepare('DELETE FROM webauthn_challenges WHERE challenge_id = ?').run(challengeId);
      if (Date.now() > Number(row.expires_at)) return null;
      return {
        challengeId: String(row.challenge_id),
        challenge: String(row.challenge),
        userId: typeof row.user_id === 'string' ? row.user_id : undefined,
        rpId: String(row.rp_id),
        type: row.type === 'register' ? 'register' : 'login',
        expiresAt: Number(row.expires_at),
      };
    });
  }

  public savePinResetOtp(userId: string, otpHash: string, otpSalt: string, expiresAt: number): void {
    this.sqlite
      .prepare(
        `INSERT OR REPLACE INTO pin_reset_otps (user_id, otp_hash, otp_salt, attempts, expires_at)
         VALUES (?, ?, ?, 0, ?)`,
      )
      .run(userId, otpHash, otpSalt, expiresAt);
  }

  public getPinResetOtp(userId: string) {
    return this.sqlite.prepare('SELECT * FROM pin_reset_otps WHERE user_id = ?').get(userId) as
      | { user_id: string; otp_hash: string; otp_salt: string; attempts: number; expires_at: number }
      | undefined;
  }

  public incrementPinResetOtpAttempts(userId: string): void {
    this.sqlite.prepare('UPDATE pin_reset_otps SET attempts = attempts + 1 WHERE user_id = ?').run(userId);
  }

  public deletePinResetOtp(userId: string): void {
    this.sqlite.prepare('DELETE FROM pin_reset_otps WHERE user_id = ?').run(userId);
  }

  public savePinResetToken(rawToken: string, userId: string, expiresAt: number): void {
    this.sqlite.prepare('DELETE FROM pin_reset_tokens WHERE expires_at <= ?').run(Date.now());
    this.sqlite
      .prepare('INSERT INTO pin_reset_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(hashSha256(rawToken), userId, expiresAt);
  }

  public consumePinResetToken(rawToken: string): { userId: string } | null {
    const tokenHash = hashSha256(rawToken);
    return this.runInTransaction(() => {
      const row = this.sqlite
        .prepare('SELECT user_id, expires_at FROM pin_reset_tokens WHERE token_hash = ?')
        .get(tokenHash) as { user_id: string; expires_at: number } | undefined;
      if (!row) return null;
      this.sqlite.prepare('DELETE FROM pin_reset_tokens WHERE token_hash = ?').run(tokenHash);
      if (Date.now() > Number(row.expires_at)) return null;
      return { userId: row.user_id };
    });
  }

  public getIdempotency(cacheKey: string): { status: number; body: unknown } | null {
    this.sqlite.prepare('DELETE FROM idempotency_keys WHERE expires_at <= ?').run(Date.now());
    const row = this.sqlite
      .prepare('SELECT status, body_json, expires_at FROM idempotency_keys WHERE cache_key = ?')
      .get(cacheKey) as { status: number; body_json: string; expires_at: number } | undefined;
    if (!row || Date.now() > Number(row.expires_at)) return null;
    return { status: Number(row.status), body: JSON.parse(row.body_json) };
  }

  public saveIdempotency(cacheKey: string, status: number, body: unknown, ttlMs = 24 * 60 * 60 * 1000): void {
    this.sqlite
      .prepare(
        'INSERT OR REPLACE INTO idempotency_keys (cache_key, status, body_json, expires_at) VALUES (?, ?, ?, ?)',
      )
      .run(cacheKey, status, JSON.stringify(body), Date.now() + ttlMs);
  }
}
