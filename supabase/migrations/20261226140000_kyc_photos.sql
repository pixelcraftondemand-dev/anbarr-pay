-- ID check photos and provider results. The server also creates these tables on start
-- (server/guard.ts, ensureGuardSchema), so running this by hand is optional.
-- Both tables are read only by the server with its own database user; row level security is on
-- with no policies, so Supabase's public REST roles see nothing.

CREATE TABLE IF NOT EXISTS kyc_media (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,                -- id_front, id_back, selfie, selfie_left, selfie_right
  mime TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  iv TEXT NOT NULL,                  -- AES-256-GCM, key in KYC_MEDIA_KEY (never in the database)
  tag TEXT NOT NULL,
  data TEXT NOT NULL,                -- encrypted JPEG, base64
  challenge TEXT,                    -- selfie prompt order and when it was issued
  created_at BIGINT NOT NULL,
  submitted_at BIGINT                -- id_checks.submitted_at of the check it belongs to; NULL while staged
);
CREATE INDEX IF NOT EXISTS idx_kyc_media_user ON kyc_media (user_id, submitted_at);
ALTER TABLE kyc_media ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS kyc_provider_sessions (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL,
  submitted_at BIGINT NOT NULL,
  verdict TEXT,
  summary TEXT,                      -- short JSON summary of the provider's result, no photos
  last_event_id TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kyc_provider_user ON kyc_provider_sessions (user_id, created_at);
ALTER TABLE kyc_provider_sessions ENABLE ROW LEVEL SECURITY;
