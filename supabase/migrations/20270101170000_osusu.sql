-- Osusu savings groups. The app also adds these on start (server/migrations.ts), so running this by hand is optional.
CREATE TABLE IF NOT EXISTS osusu_groups (
  id           TEXT PRIMARY KEY,
  code         TEXT NOT NULL UNIQUE,
  organiser_id TEXT NOT NULL REFERENCES users(id),
  name         TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  every        TEXT NOT NULL,
  size         INTEGER NOT NULL,
  starts_on    TEXT NOT NULL,
  keep_back    INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL,
  round        INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS osusu_members (
  group_id    TEXT NOT NULL REFERENCES osusu_groups(id),
  user_id     TEXT NOT NULL REFERENCES users(id),
  name        TEXT NOT NULL,
  handle      TEXT NOT NULL,
  turn        INTEGER,
  joined_at   TEXT NOT NULL,
  received_at TEXT,
  kept_minor  BIGINT NOT NULL DEFAULT 0 CHECK (kept_minor >= 0),
  PRIMARY KEY (group_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_osusu_members_user ON osusu_members (user_id);

CREATE TABLE IF NOT EXISTS osusu_payments (
  id             TEXT PRIMARY KEY,
  group_id       TEXT NOT NULL REFERENCES osusu_groups(id),
  round          INTEGER NOT NULL,
  user_id        TEXT NOT NULL REFERENCES users(id),
  amount_minor   BIGINT NOT NULL CHECK (amount_minor > 0),
  status         TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  created_at     TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_osusu_payment_round ON osusu_payments (group_id, round, user_id) WHERE status <> 'returned';

ALTER TABLE osusu_groups ENABLE ROW LEVEL SECURITY;

ALTER TABLE osusu_members ENABLE ROW LEVEL SECURITY;

ALTER TABLE osusu_payments ENABLE ROW LEVEL SECURITY;
