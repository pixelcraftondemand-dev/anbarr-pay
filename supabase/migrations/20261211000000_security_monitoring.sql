-- Security monitoring, account holds and the admin log. The app also adds these on start
-- (server/guard.ts GUARD_SCHEMA), so running this by hand is optional.
CREATE TABLE IF NOT EXISTS guard_signals (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, ip TEXT NOT NULL, user_id TEXT,
  subject TEXT, path TEXT NOT NULL, at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_guard_signals_ip ON guard_signals (ip, kind, at);

CREATE INDEX IF NOT EXISTS idx_guard_signals_user ON guard_signals (user_id, kind, at);

CREATE INDEX IF NOT EXISTS idx_guard_signals_at ON guard_signals (at);

CREATE TABLE IF NOT EXISTS guard_alerts (
  id TEXT PRIMARY KEY, unit TEXT NOT NULL, rule TEXT NOT NULL, severity TEXT NOT NULL,
  title TEXT NOT NULL, detail TEXT NOT NULL, advice TEXT NOT NULL, subject TEXT NOT NULL,
  user_id TEXT, ip TEXT, status TEXT NOT NULL DEFAULT 'open', resolution TEXT, note TEXT,
  hits INTEGER NOT NULL DEFAULT 1, first_at BIGINT NOT NULL, last_at BIGINT NOT NULL,
  closed_at BIGINT, closed_by TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_guard_alert_open ON guard_alerts (rule, subject) WHERE status <> 'closed';

CREATE INDEX IF NOT EXISTS idx_guard_alerts_last ON guard_alerts (status, last_at);

CREATE TABLE IF NOT EXISTS guard_state (key TEXT PRIMARY KEY, at BIGINT NOT NULL);

CREATE TABLE IF NOT EXISTS account_holds (
  user_id TEXT PRIMARY KEY, reason TEXT NOT NULL, held_by TEXT NOT NULL, at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_log (
  id TEXT PRIMARY KEY, admin_id TEXT NOT NULL, action TEXT NOT NULL, target TEXT,
  detail TEXT NOT NULL, ip TEXT NOT NULL, at BIGINT NOT NULL
);

ALTER TABLE guard_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE guard_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE guard_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE guard_signals, guard_alerts, guard_state, account_holds, admin_log FROM anon, authenticated;
