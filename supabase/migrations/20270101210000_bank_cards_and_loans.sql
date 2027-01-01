-- Bank cards people add money with, and microfinance. The app also adds these on start (server/migrations.ts), so running this by hand is optional.
CREATE TABLE IF NOT EXISTS bank_cards (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id),
  scheme       TEXT NOT NULL,
  last4        TEXT NOT NULL CHECK (last4 ~ '^[0-9]{4}$'),
  created_at   TEXT NOT NULL,
  last_used_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_bank_card ON bank_cards (user_id, scheme, last4);

CREATE TABLE IF NOT EXISTS loan_lenders (
  user_id  TEXT PRIMARY KEY REFERENCES users(id),
  added_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loans (
  id              TEXT PRIMARY KEY,
  borrower_id     TEXT NOT NULL REFERENCES users(id),
  borrower_name   TEXT NOT NULL,
  borrower_handle TEXT NOT NULL,
  business        TEXT NOT NULL,
  purpose         TEXT NOT NULL,
  amount_minor    BIGINT NOT NULL CHECK (amount_minor > 0),
  every           TEXT NOT NULL,
  parts           INTEGER NOT NULL CHECK (parts > 0),
  status          TEXT NOT NULL,
  lender_id       TEXT REFERENCES users(id),
  lender_name     TEXT,
  starts_on       TEXT,
  paid_minor      BIGINT NOT NULL DEFAULT 0 CHECK (paid_minor >= 0 AND paid_minor <= amount_minor),
  reason          TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_loan_open ON loans (borrower_id) WHERE status IN ('waiting', 'running');

CREATE INDEX IF NOT EXISTS idx_loans_status ON loans (status);

CREATE INDEX IF NOT EXISTS idx_loans_lender ON loans (lender_id);

ALTER TABLE bank_cards ENABLE ROW LEVEL SECURITY;

ALTER TABLE loan_lenders ENABLE ROW LEVEL SECURITY;

ALTER TABLE loans ENABLE ROW LEVEL SECURITY;
