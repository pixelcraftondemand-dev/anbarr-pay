-- Fundraisers. The app also adds these on start (server/migrations.ts), so running this by hand is optional.
CREATE TABLE IF NOT EXISTS fundraisers (
  id               TEXT PRIMARY KEY,
  organiser_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organiser_name   TEXT NOT NULL,
  organiser_handle TEXT NOT NULL,
  title            TEXT NOT NULL,
  story            TEXT NOT NULL,
  beneficiary_name TEXT NOT NULL DEFAULT '',
  location         TEXT NOT NULL DEFAULT '',
  category         TEXT NOT NULL,
  goal_minor       BIGINT NOT NULL,
  raised_minor     BIGINT NOT NULL DEFAULT 0,
  balance_minor    BIGINT NOT NULL DEFAULT 0,
  withdrawn_minor  BIGINT NOT NULL DEFAULT 0,
  donation_count   INTEGER NOT NULL DEFAULT 0,
  photo_version    INTEGER NOT NULL DEFAULT 0,
  ends_at          TEXT,
  status           TEXT NOT NULL,
  takedown_reason  TEXT,
  report_count     INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fundraisers_status ON fundraisers (status, created_at);

CREATE INDEX IF NOT EXISTS idx_fundraisers_organiser ON fundraisers (organiser_id);

CREATE TABLE IF NOT EXISTS fundraiser_donations (
  id               TEXT PRIMARY KEY,
  fundraiser_id    TEXT NOT NULL,
  donor_user_id    TEXT,
  donor_name       TEXT NOT NULL,
  donor_handle     TEXT,
  is_anonymous     BOOLEAN NOT NULL DEFAULT FALSE,
  message          TEXT,
  amount_minor     BIGINT NOT NULL,
  channel          TEXT NOT NULL,
  status           TEXT NOT NULL,
  rail_movement_id TEXT UNIQUE,
  transaction_id   TEXT,
  created_at       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fundraiser_donations ON fundraiser_donations (fundraiser_id, status, created_at);

CREATE TABLE IF NOT EXISTS fundraiser_updates (
  id            TEXT PRIMARY KEY,
  fundraiser_id TEXT NOT NULL,
  body          TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fundraiser_updates ON fundraiser_updates (fundraiser_id, created_at);

CREATE TABLE IF NOT EXISTS fundraiser_reports (
  id            TEXT PRIMARY KEY,
  fundraiser_id TEXT NOT NULL,
  reason        TEXT NOT NULL,
  details       TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'open',
  created_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fundraiser_reports ON fundraiser_reports (fundraiser_id, created_at);

CREATE TABLE IF NOT EXISTS fundraiser_photos (
  fundraiser_id TEXT PRIMARY KEY,
  mime          TEXT NOT NULL,
  data_base64   TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
