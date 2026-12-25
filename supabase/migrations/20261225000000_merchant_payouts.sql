-- Merchant payouts (/api/v1/payouts). The app also adds this on start (server/migrations.ts), so
-- running this by hand is optional. Additive only: nothing is dropped or rewritten.
CREATE TABLE IF NOT EXISTS merchant_payouts (
  id                TEXT PRIMARY KEY,
  merchant_id       TEXT NOT NULL,
  destination       TEXT NOT NULL,
  recipient_user_id TEXT,
  recipient_handle  TEXT,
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
