import type { Pool } from 'pg';

/**
 * Additive schema for mobile money and DealGuard (Monime collections, payouts, held checkouts).
 * Every statement is idempotent (IF NOT EXISTS), so it is safe on every start and on a database
 * that `drizzle-kit push` already updated. It only adds; it never drops or rewrites anything.
 */
export const MOBILE_MONEY_SCHEMA = [
  `ALTER TABLE checkout_sessions ADD COLUMN IF NOT EXISTS escrow BOOLEAN NOT NULL DEFAULT FALSE`,
  `ALTER TABLE checkout_sessions ADD COLUMN IF NOT EXISTS escrow_status TEXT`,
  `ALTER TABLE checkout_sessions ADD COLUMN IF NOT EXISTS paid_via TEXT`,
  `ALTER TABLE checkout_sessions ADD COLUMN IF NOT EXISTS payer_phone TEXT`,
  `ALTER TABLE checkout_sessions ADD COLUMN IF NOT EXISTS payer_network TEXT`,
  `CREATE TABLE IF NOT EXISTS rail_movements (
     id                TEXT PRIMARY KEY,
     kind              TEXT NOT NULL,
     user_id           TEXT,
     session_id        TEXT,
     network           TEXT NOT NULL,
     phone             TEXT NOT NULL,
     amount_minor      BIGINT NOT NULL,
     fee_minor         BIGINT NOT NULL DEFAULT 0,
     status            TEXT NOT NULL,
     idempotency_key   TEXT NOT NULL,
     attempt           INTEGER NOT NULL DEFAULT 1,
     provider_ref      TEXT UNIQUE,
     payer_instruction TEXT,
     transaction_id    TEXT,
     failure_reason    TEXT,
     created_at        TEXT NOT NULL,
     updated_at        TEXT NOT NULL
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_rail_movement_key ON rail_movements (kind, user_id, idempotency_key)`,
  `CREATE INDEX IF NOT EXISTS idx_rail_movement_status ON rail_movements (status, updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_rail_movement_session ON rail_movements (session_id)`,
  `CREATE TABLE IF NOT EXISTS rail_webhook_events (
     provider    TEXT NOT NULL,
     event_id    TEXT NOT NULL,
     received_at TEXT NOT NULL,
     PRIMARY KEY (provider, event_id)
   )`,
];

/** Applies {@link MOBILE_MONEY_SCHEMA}. Logs and continues if the database user may not alter tables. */
export async function ensureMobileMoneySchema(pool: Pool): Promise<boolean> {
  try {
    for (const statement of MOBILE_MONEY_SCHEMA) {
      await pool.query(statement);
    }
    return true;
  } catch (err) {
    console.error(
      '[migrations] could not add the mobile-money tables; run `npx drizzle-kit push` with an admin user:',
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}
