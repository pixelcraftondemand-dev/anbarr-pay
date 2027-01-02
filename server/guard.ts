import crypto from 'node:crypto';
import { holdUncheckedIds, ID_CHECK_SCHEMA } from './idChecks.ts';
import { KYC_MEDIA_SCHEMA } from './kycMedia.ts';
import { KYC_PROVIDER_SCHEMA } from './kycProvider.ts';

/**
 * Anbarr Pay's automated security team. Watchers look at every API request as it finishes, and a
 * money check runs on a timer (at most every 15 minutes, triggered by traffic, plus the daily
 * cron). Account decisions are left to a person; a connection that is plainly attacking (trying
 * many accounts, sending attack code, scanning, flooding, guessing merchant keys) is shut out
 * for a while, longer each time it comes back. Customers' accounts are never locked by this.
 *
 * Thresholds live only on the server. Never send rule ids or numbers to a non-admin client.
 * SQL is kept to the subset Postgres and SQLite share, so tests run it for real.
 */

export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

export type Unit = 'signin' | 'accounts' | 'fraud' | 'perimeter' | 'money';
export type Severity = 'low' | 'medium' | 'high' | 'critical';

export const UNITS: Record<Unit, { name: string; watches: string }> = {
  signin: { name: 'Sign-in Guard', watches: 'Password guessing, locked PINs and bulk sign-ups' },
  accounts: { name: 'Account Protector', watches: 'Signs that someone else is using a customer account' },
  fraud: { name: 'Fraud Watch', watches: 'Unusual payments, mule accounts and shared cash-out phones' },
  perimeter: { name: 'Perimeter Patrol', watches: 'Scanning, forged requests and guessed API keys' },
  money: { name: 'Money Controller', watches: 'Wallet balances, stuck payouts and failed payments' },
};

export const GUARD_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS guard_signals (
     id TEXT PRIMARY KEY, kind TEXT NOT NULL, ip TEXT NOT NULL, user_id TEXT,
     subject TEXT, path TEXT NOT NULL, at BIGINT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_guard_signals_ip ON guard_signals (ip, kind, at)`,
  `CREATE INDEX IF NOT EXISTS idx_guard_signals_user ON guard_signals (user_id, kind, at)`,
  `CREATE INDEX IF NOT EXISTS idx_guard_signals_at ON guard_signals (at)`,
  `CREATE TABLE IF NOT EXISTS guard_alerts (
     id TEXT PRIMARY KEY, unit TEXT NOT NULL, rule TEXT NOT NULL, severity TEXT NOT NULL,
     title TEXT NOT NULL, detail TEXT NOT NULL, advice TEXT NOT NULL, subject TEXT NOT NULL,
     user_id TEXT, ip TEXT, status TEXT NOT NULL DEFAULT 'open', resolution TEXT, note TEXT,
     hits INTEGER NOT NULL DEFAULT 1, first_at BIGINT NOT NULL, last_at BIGINT NOT NULL,
     closed_at BIGINT, closed_by TEXT
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_guard_alert_open ON guard_alerts (rule, subject) WHERE status <> 'closed'`,
  `CREATE INDEX IF NOT EXISTS idx_guard_alerts_last ON guard_alerts (status, last_at)`,
  `CREATE TABLE IF NOT EXISTS guard_state (key TEXT PRIMARY KEY, at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS account_holds (
     user_id TEXT PRIMARY KEY, reason TEXT NOT NULL, held_by TEXT NOT NULL, at BIGINT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS guard_blocks (
     ip TEXT PRIMARY KEY, reason TEXT NOT NULL, until BIGINT NOT NULL, blocked_by TEXT NOT NULL, at BIGINT NOT NULL
   )`,
  // Merchants an admin turned on for payouts (/api/v1/payouts), on top of MERCHANT_PAYOUTS_ALLOWED.
  `CREATE TABLE IF NOT EXISTS payout_merchants (
     user_id TEXT PRIMARY KEY, added_by TEXT NOT NULL, at BIGINT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS admin_log (
     id TEXT PRIMARY KEY, admin_id TEXT NOT NULL, action TEXT NOT NULL, target TEXT,
     detail TEXT NOT NULL, ip TEXT NOT NULL, at BIGINT NOT NULL
   )`,
  ...ID_CHECK_SCHEMA,
  ...KYC_MEDIA_SCHEMA,
  ...KYC_PROVIDER_SCHEMA,
];

const GUARD_TABLES = ['guard_signals', 'guard_alerts', 'guard_state', 'account_holds', 'guard_blocks', 'payout_merchants', 'admin_log', 'id_checks'];

/** Adds the monitoring tables and keeps them out of Supabase's public REST roles. */
export async function ensureGuardSchema(pool: Queryable): Promise<boolean> {
  try {
    for (const statement of GUARD_SCHEMA) await pool.query(statement);
    const open = await pool.query(
      `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace
         AND relkind = 'r' AND NOT relrowsecurity AND relname = ANY($1)`,
      [GUARD_TABLES],
    );
    for (const row of open.rows) await pool.query(`ALTER TABLE public."${row.relname}" ENABLE ROW LEVEL SECURITY`);
    // Accounts that got higher limits on a typed ID before checks existed wait for a check too.
    await holdUncheckedIds(pool, Date.now()).catch((err) =>
      console.error('[guard] unchecked IDs could not be held:', err instanceof Error ? err.message : err),
    );
    return true;
  } catch (err) {
    console.error('[guard] monitoring tables are not ready:', err instanceof Error ? err.message : err);
    return false;
  }
}

/** What one finished request looked like. */
export interface Observed {
  ip: string;
  method: string;
  path: string;
  status: number;
  userId?: string;
  /** Security events the request recorded, e.g. login_failed. */
  events: Array<{ userId: string; type: string; outcome: string; detail: string }>;
  /** Sign-in name that was tried; hashed before it is stored. */
  identifier?: string;
  secretKey: boolean;
  hostileInput: boolean;
}

interface Finding {
  unit: Unit;
  rule: string;
  severity: Severity;
  title: string;
  detail: string;
  advice: string;
  subject: string;
  userId?: string;
  ip?: string;
  /** How long to stay quiet about the same subject after a person closes the alert. */
  quietMs?: number;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const SWEEP_EVERY = 15 * MIN;
const SIGNAL_KEEP = 30 * DAY;
const sle = (minor: number) =>
  `SLE ${(minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const guardId = (prefix: string) => `${prefix}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Connections behind these alerts are shut out for this long the first time; each repeat
 * within a day lasts four times longer, up to a week. Attack code is shut out from its
 * second hit, so one odd-looking request never locks anyone out.
 */
const SHUT_OUT_MIN: Record<string, number> = {
  password_spray: 60,
  hostile_input: 24 * 60,
  scanning: 60,
  flooding: 30,
  bad_api_key: 60,
};
const MAX_SHUT_OUT_MIN = 7 * 24 * 60;

const PROBE_PATH = /\.(env|git|php|aspx?|sql|bak)\b|wp-(admin|login|content)|phpmyadmin|cgi-bin|actuator|\/etc\/passwd/i;
const HOSTILE =
  /<script\b|\bunion\s+(all\s+)?select\b|['"]\s*or\s+['"]?\d+['"]?\s*=\s*['"]?\d|;\s*(drop|alter|truncate)\s+table\b|\$\{jndi:|(\.\.[\\/]){2,}|\bxp_cmdshell\b/i;
const MONEY_PATH =
  /^\/api\/(wallet\/withdraw|transfers|orders|bills|agents\/cash-(in|out)|payment-requests\/[^/]+\/pay|gateway\/sessions\/[^/]+\/pay)$/;

/** True when a request carries a known attack pattern. Secrets in the body are not inspected. */
export function looksHostile(url: string, body: unknown): boolean {
  let text = url;
  try {
    text = decodeURIComponent(url);
  } catch {
    // A malformed escape is checked as it came.
  }
  if (body && typeof body === 'object') {
    for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
      if (/password|pin|token|code|secret/i.test(key)) continue;
      if (typeof value === 'string') text += `\n${value.slice(0, 500)}`;
    }
  }
  return HOSTILE.test(text);
}

// ---------------- payment rules (pure, so each one is easy to test) ----------------

export interface MoneyFacts {
  now: number;
  accountAgeMs: number;
  perPaymentMaxMinor: number;
  /** Money that left the wallet in the last 24 hours. */
  out: Array<{ amountMinor: number; at: number }>;
  receivedLast2hMinor: number;
  /** Latest password reset or PIN change (not the first PIN), if within 24 hours. */
  credentialChangedAt?: number;
}

type MoneyFinding = Omit<Finding, 'subject' | 'userId'>;

export function moneyFindings(f: MoneyFacts): MoneyFinding[] {
  const found: MoneyFinding[] = [];
  const within = (ms: number) => f.out.filter((t) => f.now - t.at <= ms);
  const total = (list: MoneyFacts['out']) => list.reduce((sum, t) => sum + t.amountMinor, 0);

  const burst = within(10 * MIN);
  if (burst.length >= 8) {
    found.push({
      unit: 'fraud',
      rule: 'payment_burst',
      severity: 'medium',
      title: 'Many payments in a few minutes',
      detail: `${burst.length} payments totalling ${sle(total(burst))} left this wallet in 10 minutes.`,
      advice: 'Check whether the owner is doing this. If not, put the account on hold and call them.',
    });
  }

  const out2h = total(within(2 * HOUR));
  if (f.receivedLast2hMinor >= 100_000 && out2h >= f.receivedLast2hMinor * 0.8) {
    found.push({
      unit: 'fraud',
      rule: 'pass_through',
      severity: 'high',
      title: 'Money passing straight through',
      detail: `${sle(f.receivedLast2hMinor)} came in and ${sle(out2h)} went out within 2 hours.`,
      advice: 'Mule accounts behave like this. Ask where the money came from before more leaves.',
    });
  }

  const out24h = total(f.out);
  if (f.accountAgeMs < DAY && out24h >= 100_000) {
    found.push({
      unit: 'fraud',
      rule: 'new_account_payout',
      severity: 'high',
      title: 'Brand-new account moving large sums',
      detail: `The account is under a day old and has already sent ${sle(out24h)}.`,
      advice: 'Confirm who the owner is. Hold the account if you cannot reach them.',
    });
  }

  const nearLimit = f.out.filter((t) => t.amountMinor >= f.perPaymentMaxMinor * 0.9);
  if (nearLimit.length >= 3) {
    found.push({
      unit: 'fraud',
      rule: 'limit_splitting',
      severity: 'medium',
      title: 'Payments kept just under the limit',
      detail: `${nearLimit.length} payments in 24 hours were within 10% of this account's limit.`,
      advice: 'A large sum split this way can be an attempt to avoid checks. Ask what it is for.',
    });
  }

  const changedAt = f.credentialChangedAt;
  if (changedAt !== undefined) {
    const after = total(f.out.filter((t) => t.at > changedAt));
    if (after >= 50_000) {
      found.push({
        unit: 'accounts',
        rule: 'reset_then_payout',
        severity: 'high',
        title: 'Money left soon after a PIN or password change',
        detail: `${sle(after)} was sent within a day of the change.`,
        advice: 'Common when an account is stolen. Call the customer on the number you already hold.',
      });
    }
  }
  return found;
}

export interface GuardOptions {
  db: Queryable;
  /** Largest single payment for a limit tier, in SLE. */
  perPaymentMax: (tier: string) => number;
  /** Told about each new high or critical alert, once. */
  notify?: (alert: { rule: string; title: string; detail: string; advice: string; severity: Severity }) => Promise<void>;
  /** Whether money can go out to phones and banks, and why not. With `askNow`, Monime is asked again first. */
  moneyOut?: (askNow: boolean) => Promise<{ open: boolean; said: string }>;
  now?: () => number;
}

/** The owner has to change this at Monime, Fixie or Vercel; nothing in the app can. */
const sendingClosed = (said: string): Finding => ({
  unit: 'money',
  rule: 'sending_closed',
  severity: 'high',
  subject: 'payouts',
  title: 'Money cannot go out to phones and banks',
  detail: `Cash-outs are closed in the app until this is fixed. Nobody loses money. ${said.slice(0, 300)}`,
  advice:
    'Monime only sends money out for a key that lists the fixed addresses we send from. On usefixie.com make a free HTTP proxy. It gives one proxy address, which goes into Vercel as FIXIE_URL, and two IP addresses. In Monime, open Access Tokens and create a live token for payouts (read and write) with those two under Whitelist IP Address. Save it in Vercel as MONIME_PAYOUT_TOKEN and leave MONIME_ACCESS_TOKEN as it is. Redeploy, then press Check wallets now under Overview. If the reason above names Fixie, look at your plan there first.',
  quietMs: DAY,
});

export function createGuard({ db, perPaymentMax, notify, moneyOut, now = Date.now }: GuardOptions) {
  const n = (value: unknown) => Number(value ?? 0);
  const one = async (sql: string, params: unknown[] = []): Promise<any> => (await db.query(sql, params)).rows[0] ?? {};

  // A flood of bad requests must not become a flood of writes.
  const written = new Map<string, { minute: number; count: number }>();
  function mayWrite(key: string): boolean {
    const minute = Math.floor(now() / MIN);
    const slot = written.get(key);
    if (!slot || slot.minute !== minute) {
      if (written.size > 5000) written.clear();
      written.set(key, { minute, count: 1 });
      return true;
    }
    slot.count += 1;
    return slot.count <= 30;
  }

  async function signal(kind: string, o: Observed, userId?: string, subject?: string): Promise<boolean> {
    if (!mayWrite(`${kind}|${o.ip}`)) return false;
    await db.query(
      `INSERT INTO guard_signals (id, kind, ip, user_id, subject, path, at) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [guardId('SIG'), kind, o.ip, userId ?? null, subject ?? null, o.path.slice(0, 160), now()],
    );
    return true;
  }

  let blockCache: { at: number; until: Map<string, number> } | null = null;

  /** When this connection may come back, or 0. Read from the database at most every 30 seconds. */
  async function blockedUntil(ip: string): Promise<number> {
    const at = now();
    if (!blockCache || at - blockCache.at > 30_000) {
      const { rows } = await db.query(`SELECT ip, until FROM guard_blocks WHERE until > $1`, [at]);
      blockCache = { at, until: new Map(rows.map((r) => [String(r.ip), n(r.until)])) };
    }
    return blockCache.until.get(ip) ?? 0;
  }

  async function shutOut(ip: string, minutes: number, reason: string, by: string): Promise<number> {
    const at = now();
    const until = at + Math.min(minutes, MAX_SHUT_OUT_MIN) * MIN;
    await db.query(
      `INSERT INTO guard_blocks (ip, reason, until, blocked_by, at) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (ip) DO UPDATE SET reason = excluded.reason, until = excluded.until,
                                     blocked_by = excluded.blocked_by, at = excluded.at`,
      [ip, reason, until, by, at],
    );
    blockCache?.until.set(ip, until);
    return until;
  }

  async function autoShutOut(f: Finding, hits: number): Promise<void> {
    const base = SHUT_OUT_MIN[f.rule];
    if (!base || !f.ip || f.ip === 'unknown') return;
    if (f.rule === 'hostile_input' && hits < 2) return;
    if ((await blockedUntil(f.ip)) > now()) return;
    const repeats = n((await one(
      `SELECT COUNT(*) AS n FROM guard_signals WHERE ip = $1 AND kind = 'shut_out' AND at >= $2`,
      [f.ip, now() - DAY],
    )).n);
    await shutOut(f.ip, base * 4 ** repeats, f.title, 'automatic');
    await db.query(
      `INSERT INTO guard_signals (id, kind, ip, user_id, subject, path, at) VALUES ($1, 'shut_out', $2, NULL, $3, '', $4)`,
      [guardId('SIG'), f.ip, f.rule, now()],
    );
  }

  async function raise(f: Finding): Promise<void> {
    const at = now();
    const quiet = await one(
      `SELECT id FROM guard_alerts WHERE rule = $1 AND subject = $2 AND status = 'closed' AND closed_at > $3
          AND COALESCE(closed_by, '') <> 'automatic' LIMIT 1`,
      [f.rule, f.subject, at - (f.quietMs ?? HOUR)],
    );
    if (quiet.id) return;
    const row = await one(
      `INSERT INTO guard_alerts (id, unit, rule, severity, title, detail, advice, subject, user_id, ip, first_at, last_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (rule, subject) WHERE status <> 'closed'
       DO UPDATE SET hits = guard_alerts.hits + 1, last_at = excluded.last_at, title = excluded.title,
                     detail = excluded.detail, advice = excluded.advice, severity = excluded.severity
       RETURNING hits`,
      [
        guardId('ALT'), f.unit, f.rule, f.severity, f.title, f.detail, f.advice, f.subject,
        f.userId ?? null, f.ip ?? null, at, at,
      ],
    );
    if (n(row.hits) === 1 && (f.severity === 'high' || f.severity === 'critical')) {
      await notify?.(f).catch((err) => console.error('[guard] alert could not be sent:', err));
    }
    await autoShutOut(f, n(row.hits));
  }

  async function countByIp(kind: string, ip: string, windowMs: number) {
    const row = await one(
      `SELECT COUNT(*) AS n, COUNT(DISTINCT subject) AS subjects FROM guard_signals WHERE ip = $1 AND kind = $2 AND at >= $3`,
      [ip, kind, now() - windowMs],
    );
    return { n: n(row.n), subjects: n(row.subjects) };
  }

  async function countByUser(kind: string, userId: string, windowMs: number) {
    const row = await one(
      `SELECT COUNT(*) AS n, COUNT(DISTINCT ip) AS ips FROM guard_signals WHERE user_id = $1 AND kind = $2 AND at >= $3`,
      [userId, kind, now() - windowMs],
    );
    return { n: n(row.n), ips: n(row.ips) };
  }

  // ---------------- Sign-in Guard ----------------

  async function signinGuard(o: Observed): Promise<void> {
    const failed = o.events.find((e) => e.type === 'login_failed');
    const locked = o.events.find((e) => e.type === 'pin_locked');
    const loginPath = o.path === '/api/auth/login' || o.path === '/api/auth/login-pin';
    if (failed || locked || (loginPath && o.status === 401)) {
      const userId = (failed ?? locked)?.userId;
      const tried = o.identifier
        ? crypto.createHash('sha256').update(o.identifier).digest('hex').slice(0, 24)
        : undefined;
      if (!(await signal('login_failed', o, userId, userId ?? tried))) return;

      const fromIp = await countByIp('login_failed', o.ip, HOUR);
      if (fromIp.subjects >= 5) {
        await raise({
          unit: 'signin',
          rule: 'password_spray',
          severity: 'high',
          subject: o.ip,
          ip: o.ip,
          title: 'One connection is trying many accounts',
          detail: `${fromIp.n} failed sign-ins against ${fromIp.subjects} different accounts in an hour.`,
          advice: 'Likely a stolen-password list. Check whether any of those accounts signed in afterwards.',
        });
      }
      if (userId) {
        const onUser = await countByUser('login_failed', userId, 15 * MIN);
        if (locked || onUser.n >= 5) {
          await raise({
            unit: 'signin',
            rule: 'password_guessing',
            severity: onUser.n >= 10 ? 'high' : 'medium',
            subject: userId,
            userId,
            ip: o.ip,
            title: 'Repeated wrong PINs or passwords on one account',
            detail: `${onUser.n} failed tries in 15 minutes, from ${onUser.ips} connection${onUser.ips === 1 ? '' : 's'}.`,
            advice: 'Often a forgotten PIN. If the customer says it was not them, ask them to change their password.',
          });
        }
      }
    }

    if (o.status === 201 && (o.path === '/api/auth/register' || o.path === '/api/auth/onboarding/complete')) {
      await signal('signup', o, o.events[0]?.userId ?? o.userId);
      const signups = await countByIp('signup', o.ip, DAY);
      // Mobile networks share addresses between customers, so this bar is deliberately high.
      if (signups.n >= 10) {
        await raise({
          unit: 'signin',
          rule: 'bulk_signup',
          severity: 'medium',
          subject: o.ip,
          ip: o.ip,
          title: 'Many new accounts from one connection',
          detail: `${signups.n} accounts were opened from the same connection in 24 hours.`,
          advice: 'Could be an agent helping customers, or fake accounts. Look at the names and phones.',
        });
      }
    }
  }

  // ---------------- Account Protector ----------------

  async function accountProtector(o: Observed): Promise<void> {
    const ok = o.events.find((e) => e.type === 'login_success' || e.type === 'biometric_verified');
    if (!ok) return;
    const userId = ok.userId;
    const failures = await countByUser('login_failed', userId, HOUR);
    await signal('login_ok', o, userId);
    if (failures.n >= 5) {
      await raise({
        unit: 'accounts',
        rule: 'guessed_in',
        severity: 'high',
        subject: userId,
        userId,
        ip: o.ip,
        title: 'Signed in after many wrong tries',
        detail: `${failures.n} failed tries in the past hour, then a successful sign-in.`,
        advice: 'Call the customer. If it was not them, hold the account until they reset their password.',
      });
    }
    const places = await countByUser('login_ok', userId, HOUR);
    if (places.ips >= 5) {
      await raise({
        unit: 'accounts',
        rule: 'many_places',
        severity: 'medium',
        subject: userId,
        userId,
        ip: o.ip,
        title: 'One account used from many connections',
        detail: `Signed in from ${places.ips} different connections within an hour.`,
        advice: 'A phone changing networks can do this. Together with payments, treat it as a stolen account.',
      });
    }
    // The connection that just failed on other people's accounts is now inside this one.
    const spray = await countByIp('login_failed', o.ip, HOUR);
    if (spray.subjects >= 5) {
      await raise({
        unit: 'accounts',
        rule: 'attacker_signed_in',
        severity: 'critical',
        subject: userId,
        userId,
        ip: o.ip,
        title: 'An attacking connection got into this account',
        detail: `This connection failed on ${spray.subjects} accounts in the past hour, then signed in here.`,
        advice: 'Put the account on hold now, then call the customer.',
      });
    }
  }

  // ---------------- Fraud Watch ----------------

  async function fraudWatch(userId: string): Promise<void> {
    const at = now();
    const user = await one(`SELECT id, kyc_tier, created_at FROM users WHERE id = $1`, [userId]);
    if (!user.id) return;
    // The customer's side of an agent payment counts. An approved agent passing cash on all day is just their work.
    const [out, incoming, changes] = await Promise.all([
      db.query(
        `SELECT amount_minor, created_at FROM transactions
          WHERE user_id = $1 AND direction = 'debit' AND status NOT IN ('failed', 'refunded')
            AND type IN ('withdrawal', 'transfer_out', 'gateway_checkout', 'escrow_hold', 'airtime', 'bill_payment', 'agent_cash_out')
            AND created_at >= $2
          ORDER BY created_at DESC LIMIT 300`,
        [userId, iso(at - DAY)],
      ),
      one(
        `SELECT COALESCE(SUM(amount_minor), 0) AS total FROM transactions
          WHERE user_id = $1 AND direction = 'credit' AND type IN ('deposit', 'transfer_in', 'agent_cash_in')
            AND status = 'completed' AND created_at >= $2`,
        [userId, iso(at - 2 * HOUR)],
      ),
      one(
        `SELECT MAX(created_at) AS last, COUNT(*) AS n,
                SUM(CASE WHEN event_type = 'login_success' THEN 1 ELSE 0 END) AS resets
           FROM security_events WHERE user_id = $1
            AND (event_type = 'pin_changed' OR detail LIKE 'Password reset%')`,
        [userId],
      ),
    ]);
    const changedAt = changes.last ? Date.parse(changes.last) : 0;
    const notFirstPin = n(changes.n) >= 2 || n(changes.resets) >= 1;
    const findings = moneyFindings({
      now: at,
      accountAgeMs: at - Date.parse(user.created_at),
      perPaymentMaxMinor: perPaymentMax(user.kyc_tier) * 100,
      out: out.rows.map((r) => ({ amountMinor: n(r.amount_minor), at: Date.parse(r.created_at) })),
      receivedLast2hMinor: n(incoming.total),
      credentialChangedAt: notFirstPin && at - changedAt < DAY ? changedAt : undefined,
    });
    for (const f of findings) await raise({ ...f, subject: userId, userId, quietMs: 12 * HOUR });
  }

  async function idUpgrade(o: Observed): Promise<void> {
    const e = o.events.find((ev) => ev.type === 'kyc_submitted');
    if (!e) return;
    await raise({
      unit: 'fraud',
      rule: 'id_waiting',
      severity: 'medium',
      subject: e.userId,
      userId: e.userId,
      title: 'An ID is waiting for a check',
      detail: 'The customer sent an ID for higher limits. They keep standard limits until an admin approves it.',
      advice: 'Under ID checks on the overview, compare the details with the ID itself, then approve or decline.',
      quietMs: 60_000,
    });
  }

  // ---------------- Perimeter Patrol ----------------

  async function perimeterPatrol(o: Observed): Promise<void> {
    const where = { unit: 'perimeter' as const, subject: o.ip, ip: o.ip, userId: o.userId };

    if (o.hostileInput && (await signal('hostile_input', o, o.userId))) {
      await raise({
        ...where,
        rule: 'hostile_input',
        severity: 'high',
        title: 'Attack code sent to the app',
        detail: `A request to ${o.path.slice(0, 80)} carried a known attack pattern.`,
        advice: 'A second attempt shuts the connection out automatically. Hold any account behind it.',
      });
    }

    if (o.path.startsWith('/api/webhooks/') && o.status === 401 && (await signal('forged_callback', o))) {
      const tries = (await countByIp('forged_callback', o.ip, HOUR)).n;
      if (tries >= 3) {
        await raise({
          ...where,
          rule: 'forged_callback',
          severity: 'high',
          title: 'Rejected payment messages',
          detail: `${tries} payment messages failed their check in an hour. None were accepted.`,
          advice: 'If real top-ups are also missing, the saved webhook secret is wrong. Otherwise someone is faking payments.',
        });
      }
    }

    if (o.secretKey && o.status === 401 && (await signal('bad_api_key', o))) {
      const tries = (await countByIp('bad_api_key', o.ip, 10 * MIN)).n;
      if (tries >= 5) {
        await raise({
          ...where,
          rule: 'bad_api_key',
          severity: 'medium',
          title: 'Wrong merchant key used repeatedly',
          detail: `${tries} requests with an invalid key in 10 minutes.`,
          advice: 'Usually a merchant using an old key. If no merchant recognises it, someone is guessing.',
        });
      }
    }

    if (o.path.startsWith('/api/admin') && o.status === 404) {
      if (await signal('admin_probe', o, o.userId)) {
        const tries = (await countByIp('admin_probe', o.ip, DAY)).n;
        if (tries >= 3) {
          await raise({
            ...where,
            rule: 'admin_probe',
            severity: 'high',
            title: 'Someone is trying to open the admin area',
            detail: `${tries} refused attempts in 24 hours.`,
            advice: 'If it was not you or your team, look at the account behind it.',
          });
        }
      }
    } else if (o.status === 404 && !o.userId && (await signal('probe', o))) {
      const known = PROBE_PATH.test(o.path);
      const tries = (await countByIp('probe', o.ip, HOUR)).n;
      if (known || tries >= 15) {
        await raise({
          ...where,
          rule: 'scanning',
          severity: 'low',
          title: 'Scanner looking for weak spots',
          detail: known
            ? 'It asked for files that attackers commonly look for.'
            : `${tries} requests for pages that do not exist, in an hour.`,
          advice: 'It was shut out for a while automatically. Act only if other alerts name the same connection.',
        });
      }
    }

    if (o.status === 429 && (await signal('rate_limited', o, o.userId))) {
      const tries = (await countByIp('rate_limited', o.ip, HOUR)).n;
      if (tries >= 10) {
        await raise({
          ...where,
          rule: 'flooding',
          severity: 'medium',
          title: 'One connection is flooding the app',
          detail: `It was slowed down ${tries} times in an hour.`,
          advice: 'It is shut out for a while automatically. Let it back in from Shut-out connections if it is a busy shared network.',
        });
      }
    }
  }

  // ---------------- Money Controller ----------------

  async function checkMoneyOut(askNow: boolean): Promise<void> {
    const out = await moneyOut?.(askNow).catch(() => null);
    if (out && !out.open && out.said) await raise(sendingClosed(out.said));
    if (out?.open) {
      await db.query(
        `UPDATE guard_alerts SET status = 'closed', resolution = 'confirmed', note = 'Monime lets us send again.', closed_at = $1, closed_by = 'automatic'
          WHERE rule = 'sending_closed' AND status <> 'closed'`,
        [now()],
      );
    }
  }

  async function moneyController(askNow: boolean): Promise<void> {
    await checkMoneyOut(askNow);
    const at = now();
    const [negative, mismatch, stuck, failed, phones, stuckIn, unpaidRefunds] = await Promise.all([
      db.query(`SELECT id FROM users WHERE balance_minor < 0 OR reserved_balance_minor < 0 LIMIT 20`),
      // Every balance change also writes a transaction carrying the balance it left behind.
      db.query(
        `SELECT u.id FROM users u
          WHERE (u.balance_minor <> 0 OR EXISTS (SELECT 1 FROM transactions x WHERE x.user_id = u.id))
            AND NOT EXISTS (
              SELECT 1 FROM transactions t WHERE t.user_id = u.id AND t.balance_after_minor = u.balance_minor
                 AND t.id IN (SELECT l.id FROM transactions l WHERE l.user_id = u.id ORDER BY l.created_at DESC LIMIT 3))
          LIMIT 20`,
      ),
      one(
        `SELECT COUNT(*) AS n, COALESCE(SUM(amount_minor), 0) AS total FROM rail_movements
          WHERE status IN ('pending', 'processing') AND kind IN ('withdrawal', 'refund_payout') AND created_at < $1`,
        [iso(at - 2 * HOUR)],
      ),
      one(
        `SELECT COUNT(*) AS n FROM rail_movements
          WHERE status = 'failed' AND kind IN ('withdrawal', 'refund_payout') AND updated_at >= $1`,
        [iso(at - DAY)],
      ),
      db.query(
        `SELECT phone, COUNT(DISTINCT user_id) AS owners FROM rail_movements
          WHERE kind = 'withdrawal' AND status <> 'failed' AND created_at >= $1
          GROUP BY phone HAVING COUNT(DISTINCT user_id) >= 3 LIMIT 20`,
        [iso(at - 7 * DAY)],
      ),
      // Phone payments in: a payment code lives 10 minutes, so one still open after 30 means
      // nobody has told us how it ended (no webhook, and the check could not reach Monime).
      one(
        `SELECT COUNT(*) AS n, COALESCE(SUM(amount_minor), 0) AS total FROM rail_movements
          WHERE status = 'processing' AND kind IN ('deposit', 'checkout_collection', 'fundraiser_donation')
            AND created_at < $1 AND created_at >= $2`,
        [iso(at - 30 * 60_000), iso(at - 7 * DAY)],
      ),
      // Refunds that never reached the customer's phone, and second payments from a phone we
      // could not identify. Each one is a customer owed money, so each gets its own alert.
      db.query(
        `SELECT id, kind, amount_minor FROM rail_movements
          WHERE ((kind = 'refund_payout' AND status = 'failed')
             OR (kind = 'checkout_collection' AND failure_reason = 'duplicate_payment_needs_refund'))
            AND updated_at >= $1
          ORDER BY updated_at DESC LIMIT 20`,
        [iso(at - 7 * DAY)],
      ),
    ]);

    for (const row of negative.rows) {
      await raise({
        unit: 'money',
        rule: 'negative_balance',
        severity: 'critical',
        subject: row.id,
        userId: row.id,
        title: 'Wallet below zero',
        detail: 'A wallet can never be negative, so something went wrong.',
        advice: 'Hold the account and review its latest transactions before anything else is paid out.',
      });
    }
    for (const row of mismatch.rows) {
      await raise({
        unit: 'money',
        rule: 'balance_mismatch',
        severity: 'critical',
        subject: row.id,
        userId: row.id,
        title: 'Balance does not match its history',
        detail: 'The wallet balance differs from what its recorded transactions say it should be.',
        advice: 'Hold the account. The balance may have been changed outside the app.',
      });
    }
    if (n(stuck.n) > 0) {
      await raise({
        unit: 'money',
        rule: 'stuck_payouts',
        // High, so it is emailed: someone's money has left their wallet and not reached their phone.
        severity: 'high',
        subject: 'payouts',
        title: 'Payouts waiting too long',
        detail: `${n(stuck.n)} payout${n(stuck.n) === 1 ? '' : 's'} worth ${sle(n(stuck.total))} unconfirmed for over 2 hours.`,
        advice: 'Look them up in Monime. Do not pay by hand until Monime shows the payout failed.',
      });
    }
    if (n(stuckIn.n) > 0) {
      await raise({
        unit: 'money',
        rule: 'stuck_collections',
        severity: 'high',
        subject: 'collections',
        title: 'Phone payments in are not finishing',
        detail: `${n(stuckIn.n)} top-up, checkout or donation payment${n(stuckIn.n) === 1 ? '' : 's'} worth ${sle(n(stuckIn.total))} still waiting after 30 minutes.`,
        advice: 'Look each one up in Monime. If the phone paid, the customer is waiting for the money: check that the background jobs run and that Monime webhooks are on.',
      });
    }
    for (const row of unpaidRefunds.rows) {
      const refund = row.kind === 'refund_payout';
      await raise({
        unit: 'money',
        rule: 'refund_not_paid',
        severity: 'high',
        subject: String(row.id),
        title: refund ? 'A refund did not reach the customer' : 'A checkout was paid twice from an unknown phone',
        detail: refund
          ? `Refund payout ${row.id} of ${sle(n(row.amount_minor))} failed. The money is held again on the checkout.`
          : `Payment ${row.id} of ${sle(n(row.amount_minor))} paid a checkout that was already paid, and the phone is not known.`,
        advice: refund
          ? 'Ask the shop to refund again, or pay the customer by hand and record it.'
          : 'Find the payer in Monime and pay the money back by hand.',
        quietMs: 30 * DAY,
      });
    }
    if (n(failed.n) >= 5) {
      await raise({
        unit: 'money',
        rule: 'payout_failures',
        severity: 'high',
        subject: 'payouts',
        title: 'Many payouts are failing',
        detail: `${n(failed.n)} payouts failed in 24 hours. Failed withdrawals return to the wallet.`,
        advice: 'Check that the Monime account has enough money and that the networks are up.',
      });
    }
    for (const row of phones.rows) {
      await raise({
        unit: 'fraud',
        rule: 'shared_phone',
        severity: 'high',
        subject: `phone:${row.phone}`,
        title: 'Several accounts cash out to one phone',
        detail: `${n(row.owners)} accounts withdrew to the number ending ${String(row.phone).slice(-4)} in 7 days.`,
        advice: 'Compare the accounts. Family members may share a phone; strangers should not.',
        quietMs: 7 * DAY,
      });
    }
    await db.query(`DELETE FROM guard_signals WHERE at < $1`, [at - SIGNAL_KEEP]);
  }

  /** True for the one caller that should run the sweep now, across all server instances. */
  async function claimSweep(everyMs: number): Promise<boolean> {
    const at = now();
    const row = await one(
      `INSERT INTO guard_state (key, at) VALUES ('sweep', $1)
       ON CONFLICT (key) DO UPDATE SET at = excluded.at WHERE guard_state.at <= $2 RETURNING key`,
      [at, at - everyMs],
    );
    return Boolean(row.key);
  }

  let nextSweepTry = 0;

  return {
    /** Runs the watchers that matter for one finished request. Never throws. */
    async review(o: Observed): Promise<void> {
      const jobs: Array<Promise<void>> = [];
      if (o.events.length > 0 || o.path.startsWith('/api/auth/')) {
        jobs.push(signinGuard(o), accountProtector(o), idUpgrade(o));
      }
      if (o.hostileInput || o.status === 401 || o.status === 404 || o.status === 429) jobs.push(perimeterPatrol(o));
      if (o.userId && o.method === 'POST' && o.status < 300 && MONEY_PATH.test(o.path)) jobs.push(fraudWatch(o.userId));
      if (now() >= nextSweepTry) {
        nextSweepTry = now() + SWEEP_EVERY;
        jobs.push(
          (async () => {
            if (await claimSweep(SWEEP_EVERY)) await moneyController(false);
          })(),
        );
      }
      for (const result of await Promise.allSettled(jobs)) {
        if (result.status === 'rejected') console.error('[guard] a check failed:', result.reason);
      }
    },

    blockedUntil,

    /** Connections that are shut out right now, newest first. */
    async listBlocks() {
      const { rows } = await db.query(`SELECT * FROM guard_blocks WHERE until > $1 ORDER BY at DESC LIMIT 200`, [now()]);
      return rows.map((r) => ({ ip: String(r.ip), reason: String(r.reason), until: n(r.until), by: String(r.blocked_by), at: n(r.at) }));
    },

    /** An admin shuts a connection out by hand. */
    shutOut: (ip: string, hours: number, reason: string, by: string) => shutOut(ip, Math.max(15, Math.round(hours * 60)), reason, by),

    /** Lets a connection back in. True when it was shut out. */
    async letIn(ip: string): Promise<boolean> {
      const { rows } = await db.query(`UPDATE guard_blocks SET until = $1 WHERE ip = $2 AND until > $1 RETURNING ip`, [now(), ip]);
      blockCache?.until.delete(ip);
      return rows.length > 0;
    },

    /** One payment could not be sent out. The real reason is kept here, where only staff read it. */
    async payoutRefused(said: string, notAllowed: boolean): Promise<void> {
      await raise(
        notAllowed
          ? sendingClosed(said)
          : {
              unit: 'money',
              rule: 'payout_refused',
              severity: 'medium',
              subject: 'payouts',
              title: 'A payment did not go out',
              detail: `The money went back to the wallet it came from. ${said.slice(0, 300)}`,
              advice: 'Often the number or account cannot be paid. If it keeps happening, look at the payment in Monime, or at Fixie when the reason names it.',
            },
      );
    },

    /** The full money check, for the daily cron and the admin's "Check now". */
    async sweep(): Promise<void> {
      await claimSweep(0);
      await moneyController(true);
    },

    /** The money check for the frequent jobs: only when its 15-minute turn has come. True when it ran. */
    async sweepIfDue(): Promise<boolean> {
      if (!(await claimSweep(SWEEP_EVERY))) return false;
      await moneyController(false);
      return true;
    },
  };
}

export type Guard = ReturnType<typeof createGuard>;
