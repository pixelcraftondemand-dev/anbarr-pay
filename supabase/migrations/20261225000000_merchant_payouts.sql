-- Merchant payouts (/api/v1/payouts). The app also adds this on start (server/migrations.ts), so
-- running this by hand is optional. Additive only: nothing is dropped or rewritten.
CREATE TABLE IF NOT EXISTS merchant_payouts (
  id                TEXT PRIMARY KEY,
  merchant_id       TEXT NOT NULL,
  destination       TEXT NOT NULL,
  recipient_user_id TEXT,
  recipient_handle  TEXT,
  wallet_link_id    TEXT,
  network           TEXT,
  phone             TEXT,
  amount_minor      BIGINT NOT NULL,
  fee_minor         BIGINT NOT NULL DEFAULT 0,
  fee_bearer        TEXT NOT NULL,
  debit_minor       BIGINT NOT NULL,
  status            TEXT NOT NULL,
  reference         TEXT,
  description       TEXT,
  metadata_json     TEXT,
  idempotency_key   TEXT NOT NULL,
  rail_movement_id  TEXT,
  transaction_id    TEXT,
  failure_reason    TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  completed_at      TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_merchant_payout_key ON merchant_payouts (merchant_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_merchant_payout_reference ON merchant_payouts (merchant_id, reference);

CREATE INDEX IF NOT EXISTS idx_merchant_payout_status ON merchant_payouts (merchant_id, status, created_at);

ALTER TABLE merchant_payouts ENABLE ROW LEVEL SECURITY;

-- A merchant's link to the one Anbarr Pay account it may pay out to, approved by the account
-- holder in the app with their PIN (server/walletLinks.ts).
CREATE TABLE IF NOT EXISTS merchant_wallet_links (
  id                TEXT PRIMARY KEY,
  merchant_id       TEXT NOT NULL,
  candidate_user_id TEXT,
  user_id           TEXT,
  reference         TEXT,
  status            TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  expires_at        TEXT NOT NULL,
  decided_at        TEXT
);
CREATE INDEX IF NOT EXISTS idx_wallet_link_candidate ON merchant_wallet_links (candidate_user_id, status);
CREATE INDEX IF NOT EXISTS idx_wallet_link_merchant ON merchant_wallet_links (merchant_id, reference);
ALTER TABLE merchant_wallet_links ENABLE ROW LEVEL SECURITY;
