-- Deleted accounts. The app also adds this on start (server/migrations.ts), so running this by hand is optional.
CREATE TABLE IF NOT EXISTS closed_accounts (
  user_id    TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  handle     TEXT NOT NULL,
  phone      TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  keep_until TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_closed_accounts_handle ON closed_accounts (handle);

ALTER TABLE closed_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE closed_accounts FROM anon, authenticated;
