import crypto from 'node:crypto';
import type { Pool } from 'pg';

/**
 * Additive schema for mobile money, DealGuard (Monime collections, payouts, held checkouts), fundraisers and merchant payouts.
 * Every statement is idempotent (IF NOT EXISTS), so it is safe on every start and on a database
 * that `drizzle-kit push` already updated. It only adds; it never drops or rewrites anything.
 */
export const MOBILE_MONEY_SCHEMA = [
  `ALTER TABLE checkout_sessions ADD COLUMN IF NOT EXISTS escrow BOOLEAN NOT NULL DEFAULT FALSE`,
  `ALTER TABLE checkout_sessions ADD COLUMN IF NOT EXISTS escrow_status TEXT`,
  `ALTER TABLE checkout_sessions ADD COLUMN IF NOT EXISTS paid_via TEXT`,
  `ALTER TABLE checkout_sessions ADD COLUMN IF NOT EXISTS payer_phone TEXT`,
  `ALTER TABLE checkout_sessions ADD COLUMN IF NOT EXISTS payer_network TEXT`,
  `ALTER TABLE checkout_sessions ADD COLUMN IF NOT EXISTS approval_user_id TEXT`,
  `ALTER TABLE checkout_sessions ADD COLUMN IF NOT EXISTS approval_requested_at TEXT`,
  `ALTER TABLE checkout_sessions ADD COLUMN IF NOT EXISTS approval_requests INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE checkout_sessions ADD COLUMN IF NOT EXISTS approval_declined BOOLEAN NOT NULL DEFAULT FALSE`,
  `CREATE INDEX IF NOT EXISTS idx_checkout_approval_user ON checkout_sessions (approval_user_id) WHERE approval_user_id IS NOT NULL`,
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
  // Fundraisers (server/fundraisers.ts): donations are held on the fundraiser until withdrawn.
  `CREATE TABLE IF NOT EXISTS fundraisers (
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
   )`,
  `CREATE INDEX IF NOT EXISTS idx_fundraisers_status ON fundraisers (status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_fundraisers_organiser ON fundraisers (organiser_id)`,
  // The organiser's "Show in the public fundraiser list" switch. Existing fundraisers were already in the app's list, so they stay listed.
  `ALTER TABLE fundraisers ADD COLUMN IF NOT EXISTS listed BOOLEAN NOT NULL DEFAULT TRUE`,
  `CREATE TABLE IF NOT EXISTS fundraiser_donations (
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
   )`,
  `CREATE INDEX IF NOT EXISTS idx_fundraiser_donations ON fundraiser_donations (fundraiser_id, status, created_at)`,
  `CREATE TABLE IF NOT EXISTS fundraiser_updates (
     id            TEXT PRIMARY KEY,
     fundraiser_id TEXT NOT NULL,
     body          TEXT NOT NULL,
     created_at    TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_fundraiser_updates ON fundraiser_updates (fundraiser_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS fundraiser_reports (
     id            TEXT PRIMARY KEY,
     fundraiser_id TEXT NOT NULL,
     reason        TEXT NOT NULL,
     details       TEXT NOT NULL DEFAULT '',
     status        TEXT NOT NULL DEFAULT 'open',
     created_at    TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_fundraiser_reports ON fundraiser_reports (fundraiser_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS fundraiser_photos (
     fundraiser_id TEXT PRIMARY KEY,
     mime          TEXT NOT NULL,
     data_base64   TEXT NOT NULL,
     updated_at    TEXT NOT NULL
   )`,
  // Merchant payouts (server/merchantPayouts.ts): a merchant pays a wallet or a phone from its balance.
  `CREATE TABLE IF NOT EXISTS merchant_payouts (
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
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_merchant_payout_key ON merchant_payouts (merchant_id, idempotency_key)`,
  `CREATE INDEX IF NOT EXISTS idx_merchant_payout_reference ON merchant_payouts (merchant_id, reference)`,
  `CREATE INDEX IF NOT EXISTS idx_merchant_payout_status ON merchant_payouts (merchant_id, status, created_at)`,
  `ALTER TABLE merchant_payouts ENABLE ROW LEVEL SECURITY`,
  `CREATE TABLE IF NOT EXISTS merchant_wallet_links (
     id                TEXT PRIMARY KEY,
     merchant_id       TEXT NOT NULL,
     candidate_user_id TEXT,
     user_id           TEXT,
     reference         TEXT,
     status            TEXT NOT NULL,
     created_at        TEXT NOT NULL,
     expires_at        TEXT NOT NULL,
     decided_at        TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_link_candidate ON merchant_wallet_links (candidate_user_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_link_merchant ON merchant_wallet_links (merchant_id, reference)`,
  `ALTER TABLE merchant_wallet_links ENABLE ROW LEVEL SECURITY`,
  // Paying inside a shop's page (server/embeddedCheckout.ts): one-time codes, stored as hashes.
  `CREATE TABLE IF NOT EXISTS embedded_checkout_challenges (
     id              TEXT PRIMARY KEY,
     session_id      TEXT NOT NULL,
     user_id         TEXT,
     identifier_hash TEXT NOT NULL,
     channel         TEXT NOT NULL,
     code_hash       TEXT NOT NULL,
     code_salt       TEXT NOT NULL,
     attempts        INTEGER NOT NULL DEFAULT 0,
     pay_attempts    INTEGER NOT NULL DEFAULT 0,
     token_hash      TEXT,
     created_at      TEXT NOT NULL,
     expires_at      TEXT NOT NULL,
     verified_at     TEXT,
     used_at         TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_embed_challenge_session ON embedded_checkout_challenges (session_id)`,
  `CREATE INDEX IF NOT EXISTS idx_embed_challenge_identifier ON embedded_checkout_challenges (identifier_hash, created_at)`,
  `ALTER TABLE embedded_checkout_challenges ENABLE ROW LEVEL SECURITY`,
  // Deleted accounts (server/accountDeletion.ts): who the kept payment records belonged to.
  `CREATE TABLE IF NOT EXISTS closed_accounts (
     user_id    TEXT PRIMARY KEY,
     name       TEXT NOT NULL,
     handle     TEXT NOT NULL,
     phone      TEXT NOT NULL,
     deleted_at TEXT NOT NULL,
     keep_until TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_closed_accounts_handle ON closed_accounts (handle)`,
  `ALTER TABLE closed_accounts ENABLE ROW LEVEL SECURITY`,
  // Osusu savings groups (server/osusu.ts). One live payment per person per round.
  `CREATE TABLE IF NOT EXISTS osusu_groups (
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
   )`,
  `CREATE TABLE IF NOT EXISTS osusu_members (
     group_id    TEXT NOT NULL REFERENCES osusu_groups(id),
     user_id     TEXT NOT NULL REFERENCES users(id),
     name        TEXT NOT NULL,
     handle      TEXT NOT NULL,
     turn        INTEGER,
     joined_at   TEXT NOT NULL,
     received_at TEXT,
     kept_minor  BIGINT NOT NULL DEFAULT 0 CHECK (kept_minor >= 0),
     PRIMARY KEY (group_id, user_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_osusu_members_user ON osusu_members (user_id)`,
  `CREATE TABLE IF NOT EXISTS osusu_payments (
     id             TEXT PRIMARY KEY,
     group_id       TEXT NOT NULL REFERENCES osusu_groups(id),
     round          INTEGER NOT NULL,
     user_id        TEXT NOT NULL REFERENCES users(id),
     amount_minor   BIGINT NOT NULL CHECK (amount_minor > 0),
     status         TEXT NOT NULL,
     transaction_id TEXT NOT NULL,
     created_at     TEXT NOT NULL
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_osusu_payment_round ON osusu_payments (group_id, round, user_id) WHERE status <> 'returned'`,
  `ALTER TABLE osusu_groups ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE osusu_members ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE osusu_payments ENABLE ROW LEVEL SECURITY`,
  `CREATE TABLE IF NOT EXISTS bank_cards (
     id           TEXT PRIMARY KEY,
     user_id      TEXT NOT NULL REFERENCES users(id),
     scheme       TEXT NOT NULL,
     last4        TEXT NOT NULL CHECK (last4 ~ '^[0-9]{4}$'),
     created_at   TEXT NOT NULL,
     last_used_at TEXT NOT NULL
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_bank_card ON bank_cards (user_id, scheme, last4)`,
  `CREATE TABLE IF NOT EXISTS loan_lenders (
     user_id  TEXT PRIMARY KEY REFERENCES users(id),
     added_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS loans (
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
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_loan_open ON loans (borrower_id) WHERE status IN ('waiting', 'running')`,
  `CREATE INDEX IF NOT EXISTS idx_loans_status ON loans (status)`,
  `CREATE INDEX IF NOT EXISTS idx_loans_lender ON loans (lender_id)`,
  `ALTER TABLE bank_cards ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE loan_lenders ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE loans ENABLE ROW LEVEL SECURITY`,
  // The open app asks every few seconds whether anything changed (AnbarrDatabase.getWalletPulse).
  `CREATE INDEX IF NOT EXISTS idx_rail_movement_user ON rail_movements (user_id, updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_buyer ON orders (buyer_id, updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_seller ON orders (seller_id, updated_at)`,
  // Account numbers people can send to (server/payees.ts).
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS account_number TEXT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_users_account_number ON users (account_number)`,
  // Paying safely (server/safePay.ts): the seller agrees, delivers, and either side can report a problem.
  // Orders from before sellers were asked start with '', which counts as agreed from the start.
  `ALTER TABLE orders ADD COLUMN IF NOT EXISTS accepted_at TEXT DEFAULT ''`,
  `ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TEXT`,
  `ALTER TABLE orders ADD COLUMN IF NOT EXISTS problem TEXT`,
  `ALTER TABLE orders ADD COLUMN IF NOT EXISTS problem_by TEXT`,
  `ALTER TABLE orders ADD COLUMN IF NOT EXISTS problem_at TEXT`,
  // One card in Leones and one in dollars (server/cards.ts).
  `ALTER TABLE cards ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'SLE'`,
  // Cash-outs to a bank account (server/mobileMoney.ts).
  `ALTER TABLE rail_movements ADD COLUMN IF NOT EXISTS bank_id TEXT`,
  `ALTER TABLE rail_movements ADD COLUMN IF NOT EXISTS payee_name TEXT`,
  // Shops that take in and give out cash (server/agents.ts).
  `CREATE TABLE IF NOT EXISTS agents (
     user_id     TEXT PRIMARY KEY,
     status      TEXT NOT NULL,
     shop_name   TEXT NOT NULL,
     area        TEXT NOT NULL,
     address     TEXT NOT NULL,
     phone       TEXT NOT NULL,
     hours       TEXT NOT NULL DEFAULT '',
     is_open     BOOLEAN NOT NULL DEFAULT TRUE,
     reason      TEXT,
     applied_at  TEXT NOT NULL,
     reviewed_at TEXT,
     reviewed_by TEXT,
     updated_at  TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_agents_status ON agents (status)`,
  `ALTER TABLE agents ENABLE ROW LEVEL SECURITY`,
  // Airtime and electricity (server/bills.ts).
  `CREATE TABLE IF NOT EXISTS bill_orders (
     id             TEXT PRIMARY KEY,
     user_id        TEXT NOT NULL,
     kind           TEXT NOT NULL,
     account        TEXT NOT NULL,
     network        TEXT,
     amount_minor   BIGINT NOT NULL,
     status         TEXT NOT NULL,
     token          TEXT,
     transaction_id TEXT NOT NULL,
     failure_reason TEXT,
     handled_by     TEXT,
     created_at     TEXT NOT NULL,
     updated_at     TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_bill_orders_status ON bill_orders (status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_bill_orders_user ON bill_orders (user_id, created_at)`,
  `ALTER TABLE bill_orders ENABLE ROW LEVEL SECURITY`,
  // What the owner switches on and off in the admin console.
  `CREATE TABLE IF NOT EXISTS app_settings (
     name       TEXT PRIMARY KEY,
     value      TEXT NOT NULL,
     updated_at TEXT NOT NULL
   )`,
  `ALTER TABLE app_settings ENABLE ROW LEVEL SECURITY`,
  // What people write on the Help page, and the answers.
  `CREATE TABLE IF NOT EXISTS help_messages (
     id          TEXT PRIMARY KEY,
     user_id     TEXT,
     phone       TEXT NOT NULL,
     message     TEXT NOT NULL,
     status      TEXT NOT NULL,
     answer      TEXT,
     answered_by TEXT,
     created_at  TEXT NOT NULL,
     answered_at TEXT,
     read_at     TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_help_messages_status ON help_messages (status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_help_messages_user ON help_messages (user_id, created_at)`,
  `ALTER TABLE help_messages ENABLE ROW LEVEL SECURITY`,
  // Only this server reads the fundraiser tables, like every other table.
  `ALTER TABLE fundraisers ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE fundraiser_donations ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE fundraiser_updates ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE fundraiser_reports ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE fundraiser_photos ENABLE ROW LEVEL SECURITY`,
];

/**
 * The app starts often (a serverless host starts a fresh copy whenever it has been quiet), and the
 * first customer of each start waits for it. So once this exact list has been applied, a start
 * asks one question instead of running every statement again.
 */
const SCHEMA_MARK = crypto.createHash('sha256').update(MOBILE_MONEY_SCHEMA.join('\n')).digest('hex').slice(0, 32);

async function alreadyApplied(pool: Pool): Promise<boolean> {
  try {
    const { rows } = await pool.query(`SELECT mark FROM schema_marks WHERE name = 'app'`);
    return rows[0]?.mark === SCHEMA_MARK;
  } catch {
    return false; // the first start: there is no mark yet
  }
}

/** Applies {@link MOBILE_MONEY_SCHEMA}. Logs and continues if the database user may not alter tables. */
export async function ensureMobileMoneySchema(pool: Pool): Promise<boolean> {
  try {
    if (await alreadyApplied(pool)) return true;
    for (const statement of MOBILE_MONEY_SCHEMA) {
      await pool.query(statement);
    }
    await pool.query(
      `CREATE TABLE IF NOT EXISTS schema_marks (name TEXT PRIMARY KEY, mark TEXT NOT NULL, applied_at TEXT NOT NULL)`,
    );
    await pool.query(`ALTER TABLE schema_marks ENABLE ROW LEVEL SECURITY`);
    await pool.query(
      `INSERT INTO schema_marks (name, mark, applied_at) VALUES ('app', $1, $2)
       ON CONFLICT (name) DO UPDATE SET mark = excluded.mark, applied_at = excluded.applied_at`,
      [SCHEMA_MARK, new Date().toISOString()],
    );
    return true;
  } catch (err) {
    console.error(
      '[migrations] could not add the mobile-money tables; run `npx drizzle-kit push` with an admin user:',
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}
