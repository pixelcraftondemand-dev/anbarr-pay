-- ============================================================================
-- Anbarr Pay Core Financial Ledger Schema (PostgreSQL)
-- Monetary values are stored as integer minor units (1 SLE = 100 minor units)
-- to eliminate floating-point rounding drift across ledger operations.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Users: Identity, KYC tier, authentication credentials & lockout state
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id                         TEXT PRIMARY KEY,
  uid                        TEXT UNIQUE,
  name                       TEXT NOT NULL,
  handle                     TEXT NOT NULL UNIQUE,
  email                      TEXT NOT NULL UNIQUE,
  phone                      TEXT NOT NULL DEFAULT '',
  role                       TEXT NOT NULL CHECK (role IN ('buyer', 'merchant')),
  kyc_tier                   TEXT NOT NULL DEFAULT 'standard' CHECK (kyc_tier IN ('standard', 'verified')),
  id_reference               TEXT,
  password_hash              TEXT NOT NULL,
  password_salt              TEXT NOT NULL,
  pin_hash                   TEXT,
  pin_salt                   TEXT,
  failed_pin_attempts        INTEGER NOT NULL DEFAULT 0 CHECK (failed_pin_attempts >= 0),
  total_failed_pin_attempts  INTEGER NOT NULL DEFAULT 0 CHECK (total_failed_pin_attempts >= 0),
  pin_locked_until           BIGINT CHECK (pin_locked_until IS NULL OR pin_locked_until >= 0),
  pin_lockout_tier           INTEGER NOT NULL DEFAULT 0 CHECK (pin_lockout_tier >= 0),
  biometric_preview_enabled  BOOLEAN NOT NULL DEFAULT FALSE,
  biometric_credentials_json TEXT NOT NULL DEFAULT '[]',
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_users_handle_nonempty CHECK (CHAR_LENGTH(TRIM(handle)) >= 3),
  CONSTRAINT chk_users_email_nonempty  CHECK (POSITION('@' IN email) > 1)
);

CREATE INDEX IF NOT EXISTS idx_users_role_kyc
  ON users (role, kyc_tier);

CREATE INDEX IF NOT EXISTS idx_users_handle_lower
  ON users (LOWER(handle));

CREATE INDEX IF NOT EXISTS idx_users_email_lower
  ON users (LOWER(email));

CREATE INDEX IF NOT EXISTS idx_users_created_at
  ON users (created_at DESC);

-- ----------------------------------------------------------------------------
-- 2. Wallets: Custodial SLE balances & merchant refund reserves (minor units)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wallets (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  currency               CHAR(3) NOT NULL DEFAULT 'SLE' CHECK (currency = 'SLE'),
  balance_minor          BIGINT NOT NULL DEFAULT 0 CHECK (balance_minor >= 0),
  reserved_balance_minor BIGINT NOT NULL DEFAULT 0 CHECK (reserved_balance_minor >= 0),
  status                 TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'closed')),
  version                INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT uq_wallets_user_currency UNIQUE (user_id, currency)
);

CREATE INDEX IF NOT EXISTS idx_wallets_user_id
  ON wallets (user_id);

CREATE INDEX IF NOT EXISTS idx_wallets_active
  ON wallets (status)
  WHERE status <> 'active';

-- ----------------------------------------------------------------------------
-- 3. Transactions: Immutable-style financial ledger entries & balance snapshots
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS transactions (
  id                   TEXT PRIMARY KEY,
  wallet_id            TEXT NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
  user_id              TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  type                 TEXT NOT NULL CHECK (
    type IN (
      'deposit',
      'withdrawal',
      'transfer_out',
      'transfer_in',
      'escrow_hold',
      'escrow_release',
      'escrow_refund',
      'card_load',
      'card_unload',
      'bill_payment',
      'gateway_checkout',
      'reserve_release',
      'fundraiser_contribution'
    )
  ),
  status               TEXT NOT NULL CHECK (status IN ('completed', 'in_escrow', 'refunded')),
  amount_minor         BIGINT NOT NULL CHECK (amount_minor > 0),
  fee_minor            BIGINT NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  direction            TEXT NOT NULL CHECK (direction IN ('credit', 'debit')),
  channel              TEXT NOT NULL CHECK (channel IN ('anbarr', 'orange', 'africell', 'qmoney', 'bank')),
  counterparty_name    TEXT NOT NULL,
  counterparty_handle  TEXT,
  note                 TEXT NOT NULL DEFAULT '',
  order_id             TEXT,
  receipt_token        TEXT,
  balance_after_minor  BIGINT NOT NULL CHECK (balance_after_minor >= 0),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Fast per-user & per-wallet statement pagination
CREATE INDEX IF NOT EXISTS idx_tx_user_created
  ON transactions (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tx_wallet_created
  ON transactions (wallet_id, created_at DESC);

-- Covers rolling 24-hour KYC daily outflow calculations
CREATE INDEX IF NOT EXISTS idx_tx_user_daily_outflow
  ON transactions (user_id, created_at DESC)
  WHERE direction = 'debit' AND status <> 'refunded';

-- Lookup for escrow orders, checkout sessions, and refund reconciliation
CREATE INDEX IF NOT EXISTS idx_tx_order_id
  ON transactions (order_id)
  WHERE order_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_tx_receipt_token
  ON transactions (receipt_token)
  WHERE receipt_token IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 4. Webhooks: Registered merchant endpoints & durable delivery retry queue
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS webhooks (
  id               TEXT PRIMARY KEY,
  owner_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label            TEXT NOT NULL,
  url              TEXT NOT NULL,
  mode             TEXT NOT NULL DEFAULT 'https' CHECK (mode IN ('https', 'sandbox_inbox')),
  secret_enc       TEXT NOT NULL,
  secret_prefix    TEXT NOT NULL,
  events_json      TEXT NOT NULL DEFAULT '[]',
  active           BOOLEAN NOT NULL DEFAULT TRUE,
  last_status      INTEGER,
  last_delivery_at TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_webhooks_url_nonempty CHECK (
    mode = 'sandbox_inbox' OR CHAR_LENGTH(TRIM(url)) > 0
  )
);

CREATE INDEX IF NOT EXISTS idx_webhooks_owner_active
  ON webhooks (owner_id, created_at DESC)
  WHERE active = TRUE;

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id               TEXT PRIMARY KEY,
  owner_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  webhook_id       TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  endpoint_url     TEXT NOT NULL,
  event_id         TEXT NOT NULL,
  event_type       TEXT NOT NULL CHECK (
    event_type IN (
      'checkout.session.created',
      'payment.succeeded',
      'payment.refunded',
      'checkout.session.expired',
      'webhook.test'
    )
  ),
  session_id       TEXT,
  status           TEXT NOT NULL CHECK (status IN ('delivered', 'retrying', 'failed')),
  http_status      INTEGER,
  response_snippet TEXT,
  error_message    TEXT,
  attempt_count    INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts     INTEGER NOT NULL DEFAULT 4 CHECK (max_attempts >= 1),
  latency_ms       INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
  payload_json     TEXT NOT NULL,
  next_retry_at    TIMESTAMPTZ,
  locked_until     BIGINT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  delivered_at     TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_owner_created
  ON webhook_deliveries (owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_webhook_id
  ON webhook_deliveries (webhook_id, created_at DESC);

-- Partial index optimized for worker polling with FOR UPDATE SKIP LOCKED
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_retry_queue
  ON webhook_deliveries (next_retry_at ASC, locked_until)
  WHERE status = 'retrying' AND next_retry_at IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 5. Idempotency-Key Store: Atomic request deduplication & response replay
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS idempotency_keys (
  cache_key    TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  state        TEXT NOT NULL DEFAULT 'processing' CHECK (state IN ('processing', 'completed')),
  status       INTEGER NOT NULL DEFAULT 0 CHECK (status >= 0 AND status <= 599),
  body_json    TEXT NOT NULL DEFAULT '',
  locked_until BIGINT NOT NULL DEFAULT 0 CHECK (locked_until >= 0),
  created_at   BIGINT NOT NULL DEFAULT 0 CHECK (created_at >= 0),
  expires_at   BIGINT NOT NULL CHECK (expires_at > 0),

  CONSTRAINT chk_idem_completed_status CHECK (
    state = 'processing' OR (status >= 100 AND status <= 599)
  )
);

-- Supports periodic TTL cleanup of expired idempotency entries
CREATE INDEX IF NOT EXISTS idx_idempotency_expires_at
  ON idempotency_keys (expires_at);

-- Supports fast lookup of in-flight/stale processing locks
CREATE INDEX IF NOT EXISTS idx_idempotency_processing_locks
  ON idempotency_keys (locked_until)
  WHERE state = 'processing';

-- ----------------------------------------------------------------------------
-- 6. KYC Submissions: Identity verification dossiers & review audit trail
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kyc_submissions (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tier_requested   TEXT NOT NULL DEFAULT 'verified' CHECK (tier_requested IN ('verified')),
  status           TEXT NOT NULL DEFAULT 'verified' CHECK (status IN ('pending', 'verified', 'rejected')),
  full_legal_name  TEXT NOT NULL,
  date_of_birth    TEXT NOT NULL,
  nationality      TEXT NOT NULL DEFAULT 'Sierra Leone',
  address_line     TEXT NOT NULL,
  city             TEXT NOT NULL,
  document_type    TEXT NOT NULL CHECK (document_type IN ('nin', 'passport', 'drivers_license', 'business_reg')),
  id_number_masked TEXT NOT NULL,
  id_number_hash   TEXT NOT NULL,
  phone            TEXT NOT NULL,
  review_notes     TEXT,
  submitted_at     TEXT NOT NULL,
  reviewed_at      TEXT
);

CREATE INDEX IF NOT EXISTS idx_kyc_user_submitted
  ON kyc_submissions (user_id, submitted_at DESC);

-- ----------------------------------------------------------------------------
-- 7. Linked Bank Accounts: Encrypted bank funding & payout rails
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS linked_bank_accounts (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bank_code              TEXT NOT NULL,
  bank_name              TEXT NOT NULL,
  account_holder_name    TEXT NOT NULL,
  account_number_enc     TEXT NOT NULL,
  account_hash           TEXT NOT NULL,
  last4                  TEXT NOT NULL,
  masked_account_number  TEXT NOT NULL,
  account_type           TEXT NOT NULL DEFAULT 'checking' CHECK (account_type IN ('checking', 'savings', 'business')),
  currency               CHAR(3) NOT NULL DEFAULT 'SLE',
  routing_or_swift       TEXT,
  status                 TEXT NOT NULL DEFAULT 'pending_verification' CHECK (status IN ('pending_verification', 'verified')),
  is_primary             BOOLEAN NOT NULL DEFAULT FALSE,
  verification_code_hash TEXT,
  verification_attempts  INTEGER NOT NULL DEFAULT 0 CHECK (verification_attempts >= 0),
  created_at             TEXT NOT NULL,
  verified_at            TEXT
);

CREATE INDEX IF NOT EXISTS idx_bank_user_created
  ON linked_bank_accounts (user_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 8. Fundraiser Campaigns & Contributions: Crowdfunding campaigns (GoFundMe-style)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fundraiser_campaigns (
  id                TEXT PRIMARY KEY,
  creator_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  creator_name      TEXT NOT NULL,
  creator_handle    TEXT NOT NULL,
  title             TEXT NOT NULL,
  beneficiary_name  TEXT NOT NULL,
  location          TEXT NOT NULL,
  category          TEXT NOT NULL CHECK (category IN ('Medical', 'Education', 'Emergency', 'Community', 'Business')),
  story             TEXT NOT NULL,
  goal_minor        BIGINT NOT NULL CHECK (goal_minor > 0),
  raised_minor      BIGINT NOT NULL DEFAULT 0 CHECK (raised_minor >= 0),
  contributor_count INTEGER NOT NULL DEFAULT 0 CHECK (contributor_count >= 0),
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed')),
  deadline_at       TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fundraiser_status_created
  ON fundraiser_campaigns (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_fundraiser_creator
  ON fundraiser_campaigns (creator_id, created_at DESC);

CREATE TABLE IF NOT EXISTS fundraiser_contributions (
  id              TEXT PRIMARY KEY,
  campaign_id     TEXT NOT NULL REFERENCES fundraiser_campaigns(id) ON DELETE CASCADE,
  donor_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  donor_name      TEXT NOT NULL,
  donor_handle    TEXT NOT NULL,
  is_anonymous    BOOLEAN NOT NULL DEFAULT FALSE,
  amount_minor    BIGINT NOT NULL CHECK (amount_minor > 0),
  message         TEXT NOT NULL DEFAULT '',
  transaction_id  TEXT NOT NULL,
  created_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fundraiser_contrib_campaign
  ON fundraiser_contributions (campaign_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 9. Cards: Virtual (SLE/USD) & Tiered Physical / Linked Bank Cards
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cards (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label               TEXT NOT NULL,
  card_kind           TEXT NOT NULL DEFAULT 'virtual' CHECK (card_kind IN ('virtual', 'physical')),
  currency            CHAR(3) NOT NULL DEFAULT 'SLE' CHECK (currency IN ('SLE', 'USD')),
  tier                TEXT NOT NULL DEFAULT 'virtual_sle' CHECK (tier IN ('virtual_sle', 'virtual_usd', 'basic', 'platinum', 'black', 'linked_bank')),
  network             TEXT NOT NULL DEFAULT 'VISA' CHECK (network IN ('VISA', 'MASTERCARD')),
  delivery_status     TEXT NOT NULL DEFAULT 'active' CHECK (delivery_status IN ('active', 'ordered', 'shipped')),
  delivery_method     TEXT,
  delivery_address    TEXT,
  issuing_bank        TEXT,
  last4               TEXT NOT NULL,
  masked_number       TEXT NOT NULL,
  full_number_enc     TEXT NOT NULL,
  expiry              TEXT NOT NULL,
  cvv_enc             TEXT NOT NULL,
  balance_minor       BIGINT NOT NULL DEFAULT 0 CHECK (balance_minor >= 0),
  monthly_limit_minor BIGINT NOT NULL CHECK (monthly_limit_minor > 0),
  max_balance_minor   BIGINT,
  allow_online        BOOLEAN NOT NULL DEFAULT TRUE,
  allow_atm           BOOLEAN NOT NULL DEFAULT FALSE,
  allow_pos           BOOLEAN NOT NULL DEFAULT FALSE,
  allow_international BOOLEAN NOT NULL DEFAULT TRUE,
  frozen              BOOLEAN NOT NULL DEFAULT FALSE,
  created_at          TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cards_user_created
  ON cards (user_id, created_at DESC);

