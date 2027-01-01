import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { AgentsAdmin } from './agents.ts';
import type { BillsAdmin } from './bills.ts';
import type { HelpAdmin } from './help.ts';
import type { StoredAgent, StoredUser } from './db.ts';
import { run } from './features.ts';
import type { fundraiserAdmin } from './fundraisers.ts';
import type { loanAdmin } from './loans.ts';
import { guardId, UNITS, type Guard, type Queryable } from './guard.ts';
import { decideIdCheck, getIdCheck, listIdChecks } from './idChecks.ts';
import type { SafePayAdmin } from './safePay.ts';
import { SWITCHES, type Switch } from './switches.ts';
import { listSubmittedMedia, mediaKey, readMedia } from './kycMedia.ts';
import { latestProviderSession } from './kycProvider.ts';
import { exportFileName, readExportFilter, writeTransactionsCsv } from './transactionExport.ts';

/**
 * The owner's console. Who may enter is decided only here (isAdminAccount), and the person must
 * type their PIN, which opens the console for 30 minutes. Everyone else gets the same 404 as any
 * page that does not exist.
 */

const CONSOLE_TTL_MS = 30 * 60_000;
const PAGE = 25;
const DAY = 24 * 60 * 60_000;

export const ACCOUNT_HELD_MESSAGE = 'This account is on hold. Please contact Anbarr Pay support.';

export function adminAccountIds(): Set<string> {
  return new Set(
    (process.env.ADMIN_ACCOUNT_IDS || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
  );
}

/**
 * The owner's email, kept as a SHA-256 fingerprint because this repository is public. More
 * addresses can be added in Vercel as ADMIN_EMAILS (comma-separated).
 */
const OWNER_EMAIL_FINGERPRINTS = new Set(['5dbdec98307e9cff43deeeef644cdeb3ae1a4113a8b03c57f4f8154c75d0ed38']);

/**
 * Sign-up does not prove an email address until email codes are switched on, so an address
 * alone must not hand over the console: someone could register the owner's email first. An
 * admin email therefore counts only for an account that already held it when this rule went
 * live. Emails are unique and cannot be changed, so nobody else can hold it. (A Google link is
 * not enough: Google sign-in attaches to whichever account already carries the address.)
 * An admin with a newer account is added by id in ADMIN_ACCOUNT_IDS instead.
 */
const ADMIN_EMAIL_RULE_FROM = Date.parse('2026-12-12T18:57:22Z');

const fingerprint = (email: string) => crypto.createHash('sha256').update(email.trim().toLowerCase()).digest('hex');

function hasAdminEmail(email: string): boolean {
  const listed = (process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return OWNER_EMAIL_FINGERPRINTS.has(fingerprint(email)) || listed.includes(email.trim().toLowerCase());
}

/** Who may open the admin console: a listed account id, or a proven admin email. */
export function isAdminAccount(user: Pick<StoredUser, 'id' | 'email' | 'createdAt'>): boolean {
  if (adminAccountIds().has(user.id.toUpperCase())) return true;
  if (!user.email || !hasAdminEmail(user.email)) return false;
  const created = Date.parse(user.createdAt);
  return Number.isFinite(created) && created < ADMIN_EMAIL_RULE_FROM;
}

interface AdminDeps {
  store: Queryable;
  guard: Guard;
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  unlockLimiter: (req: Request, res: Response, next: NextFunction) => void;
  checkPin: (user: StoredUser, pin: string) => Promise<{ ok: true } | { ok: false; status: number; error: string }>;
  endSessions: (userId: string) => Promise<void>;
  /** Changes an account's limits through the app's own database layer. */
  setKycTier: (userId: string, tier: 'standard' | 'verified') => Promise<boolean>;
  clientIp: (req: Request) => string;
  /** Fundraisers: list, read reports, pause or take one down. */
  fundraisers?: ReturnType<typeof fundraiserAdmin>;
  /** Safe payments the two sides disagree about. */
  safePay: SafePayAdmin;
  /** Shops that give out and take in cash. */
  agents: AgentsAdmin;
  /** Airtime and electricity to buy for customers. */
  bills: BillsAdmin;
  /** What people wrote on the Help page. */
  help: HelpAdmin;
  /** What customers can use, and whether it is on. */
  switches: { all(): Promise<Record<Switch, boolean> & { hours: string }>; set(name: Switch, on: boolean): Promise<void> };
  /** Microfinance: who may lend, and every loan. */
  loans?: ReturnType<typeof loanAdmin>;
}

export async function accountIsHeld(store: Queryable, userId: string): Promise<boolean> {
  return (await store.query(`SELECT user_id FROM account_holds WHERE user_id = $1`, [userId])).rows.length > 0;
}

export function createAdminRouter(deps: AdminDeps): Router {
  const { store, guard } = deps;
  const router = Router();
  // Console passes are only valid on this deployment and die with the master key.
  const passKey = crypto
    .createHash('sha256')
    .update(`admin-console:${process.env.ANBARR_MASTER_KEY?.trim() || crypto.randomBytes(32).toString('hex')}`)
    .digest();

  const bearer = (req: Request) => String(req.headers.authorization || '');
  const signPass = (userId: string, expires: number, session: string) =>
    crypto.createHmac('sha256', passKey).update(`${userId}.${expires}.${session}`).digest('base64url');
  const passIsValid = (req: Request, userId: string) => {
    const [expires, mac] = String(req.get('x-console-pass') || '').split('.');
    if (!expires || !mac || !(Number(expires) > Date.now())) return false;
    const expected = Buffer.from(signPass(userId, Number(expires), bearer(req)));
    const given = Buffer.from(mac);
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  };

  const notFound = (res: Response) => res.status(404).json({ error: 'API endpoint not found.' });
  const text = (value: unknown, max: number) =>
    (typeof value === 'string' ? value : '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, max);
  const offsetOf = (req: Request) => Math.min(100_000, Math.max(0, Math.trunc(Number(req.query.offset) || 0)));
  const rows = async (sql: string, params: unknown[] = []) => (await store.query(sql, params)).rows;
  const num = (value: unknown) => Number(value ?? 0);
  const money = (minor: unknown) => num(minor) / 100;

  async function log(req: Request, res: Response, action: string, target: string | null, detail: string) {
    await store.query(
      `INSERT INTO admin_log (id, admin_id, action, target, detail, ip, at) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [guardId('ADM'), (res.locals.user as StoredUser).id, action, target, detail, deps.clientIp(req), Date.now()],
    );
  }

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // Signed-out visitors also see "not found", so the console's existence is not confirmed.
  router.use((req, res, next) => (bearer(req).startsWith('Bearer ') ? next() : void notFound(res)));
  router.use(deps.requireAuth);
  router.use((_req, res, next) => {
    const user = res.locals.user as StoredUser;
    if (!isAdminAccount(user)) return void notFound(res);
    next();
  });

  router.post('/unlock', deps.unlockLimiter, run(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const check = await deps.checkPin(user, text(req.body?.pin, 12));
    if (check.ok === false) return res.status(check.status).json({ error: check.error });
    const expires = Date.now() + CONSOLE_TTL_MS;
    await log(req, res, 'console_opened', null, 'Opened the admin console');
    return res.json({ pass: `${expires}.${signPass(user.id, expires, bearer(req))}`, expires });
  }));

  router.use((req, res, next) => {
    if (!passIsValid(req, (res.locals.user as StoredUser).id)) {
      res.status(403).json({ error: 'Enter your PIN to open the console.', locked: true });
      return;
    }
    res.locals.consoleOpen = true;
    next();
  });

  router.get('/overview', run(async (_req, res) => {
    const now = Date.now();
    const twoWeeks = new Date(now - 13 * DAY).toISOString().slice(0, 10);
    const dayAgo = new Date(now - DAY).toISOString();
    const [users, signups, flows, pending, held, alerts, sweep, units, idWaiting, toBuy, newAgents, disagreements, questions, reported] = await Promise.all([
      rows(
        `SELECT COUNT(*) AS total, SUM(CASE WHEN created_at >= $1 THEN 1 ELSE 0 END) AS today,
                SUM(CASE WHEN role = 'merchant' THEN 1 ELSE 0 END) AS merchants,
                COALESCE(SUM(balance_minor + reserved_balance_minor), 0) AS held_money FROM users`,
        [dayAgo],
      ),
      rows(
        `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM users WHERE created_at >= $1 GROUP BY substr(created_at, 1, 10)`,
        [twoWeeks],
      ),
      rows(
        `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n,
                SUM(CASE WHEN direction = 'debit' THEN amount_minor ELSE 0 END) AS paid,
                SUM(CASE WHEN type = 'deposit' THEN amount_minor ELSE 0 END) AS topped_up,
                SUM(CASE WHEN type = 'withdrawal' AND direction = 'debit' THEN amount_minor ELSE 0 END) AS cashed_out,
                SUM(fee_minor) AS fees
           FROM transactions WHERE created_at >= $1 AND status NOT IN ('failed', 'refunded')
          GROUP BY substr(created_at, 1, 10)`,
        [twoWeeks],
      ),
      rows(`SELECT COUNT(*) AS n FROM rail_movements WHERE status IN ('pending', 'processing')`),
      rows(`SELECT COUNT(*) AS n FROM account_holds`),
      rows(`SELECT severity, COUNT(*) AS n FROM guard_alerts WHERE status <> 'closed' GROUP BY severity`),
      rows(`SELECT at FROM guard_state WHERE key = 'sweep'`),
      rows(`SELECT unit, COUNT(*) AS n FROM guard_alerts WHERE status <> 'closed' GROUP BY unit`),
      rows(`SELECT COUNT(*) AS n FROM id_checks WHERE status = 'pending'`),
      deps.bills.orders('waiting'),
      deps.agents.list('waiting'),
      deps.safePay.problems(),
      deps.help.list('waiting'),
      deps.fundraisers?.reported() ?? 0,
    ]);
    const days = Array.from({ length: 14 }, (_, i) => new Date(now - (13 - i) * DAY).toISOString().slice(0, 10));
    const open = Object.fromEntries(alerts.map((a) => [a.severity, num(a.n)]));
    res.json({
      accounts: { total: num(users[0]?.total), today: num(users[0]?.today), merchants: num(users[0]?.merchants), onHold: num(held[0]?.n) },
      customerMoney: money(users[0]?.held_money),
      pendingMovements: num(pending[0]?.n),
      alerts: { critical: open.critical ?? 0, high: open.high ?? 0, medium: open.medium ?? 0, low: open.low ?? 0 },
      days: days.map((day) => {
        const f = flows.find((r) => r.day === day);
        return {
          day,
          signups: num(signups.find((r) => r.day === day)?.n),
          payments: num(f?.n),
          paid: money(f?.paid),
          toppedUp: money(f?.topped_up),
          cashedOut: money(f?.cashed_out),
          fees: money(f?.fees),
        };
      }),
      team: Object.entries(UNITS).map(([id, unit]) => ({
        id, ...unit, open: num(units.find((u) => u.unit === id)?.n),
      })),
      lastMoneyCheck: sweep[0] ? num(sweep[0].at) : null,
      idChecksWaiting: num(idWaiting[0]?.n),
      toBuy: toBuy.length,
      agentsWaiting: newAgents.length,
      safePaymentsWaiting: disagreements.length,
      messagesWaiting: questions.length,
      fundraisersReported: reported,
    });
  }));

  const ACCOUNT_COLUMNS = `u.id, u.name, u.handle, u.email, u.phone, u.role, u.kyc_tier, u.id_reference, u.balance_minor,
    u.reserved_balance_minor, u.created_at, h.reason AS hold_reason, h.at AS held_at`;
  const toAccount = (r: any) => ({
    id: r.id,
    name: r.name,
    handle: `@${r.handle}`,
    email: r.email,
    phone: r.phone,
    role: r.role,
    tier: r.kyc_tier,
    idReference: r.id_reference ?? null,
    balance: money(r.balance_minor),
    reserved: money(r.reserved_balance_minor),
    createdAt: r.created_at,
    hold: r.held_at ? { reason: r.hold_reason, at: num(r.held_at) } : null,
  });

  router.get('/accounts', run(async (req, res) => {
    const q = text(req.query.q, 60).toLowerCase().replace(/^@/, '').replace(/[%_\\]/g, '');
    const like = `%${q}%`;
    const list = await rows(
      `SELECT ${ACCOUNT_COLUMNS}, COALESCE(a.n, 0) AS alerts
         FROM users u LEFT JOIN account_holds h ON h.user_id = u.id
         LEFT JOIN (SELECT user_id, COUNT(*) AS n FROM guard_alerts WHERE status <> 'closed' GROUP BY user_id) a ON a.user_id = u.id
        WHERE lower(u.name) LIKE $1 OR lower(u.handle) LIKE $2 OR lower(u.email) LIKE $3 OR u.phone LIKE $4 OR lower(u.id) LIKE $5
        ORDER BY u.created_at DESC LIMIT ${PAGE + 1} OFFSET $6`,
      [like, like, like, like, like, offsetOf(req)],
    );
    res.json({
      accounts: list.slice(0, PAGE).map((r) => ({ ...toAccount(r), alerts: num(r.alerts) })),
      more: list.length > PAGE,
    });
  }));

  const toPayment = (r: any) => ({
    id: r.id,
    userId: r.user_id,
    handle: r.handle ? `@${r.handle}` : null,
    type: r.type,
    status: r.status,
    direction: r.direction,
    channel: r.channel,
    amount: money(r.amount_minor),
    fee: money(r.fee_minor),
    counterparty: r.counterparty_name,
    createdAt: r.created_at,
  });
  const toAlert = (r: any) => ({
    id: r.id,
    unit: UNITS[r.unit as keyof typeof UNITS]?.name ?? r.unit,
    severity: r.severity,
    title: r.title,
    detail: r.detail,
    advice: r.advice,
    userId: r.user_id ?? null,
    handle: r.handle ? `@${r.handle}` : null,
    ip: r.ip ?? null,
    status: r.status,
    resolution: r.resolution ?? null,
    note: r.note ?? null,
    hits: num(r.hits),
    firstAt: num(r.first_at),
    lastAt: num(r.last_at),
  });

  router.get('/accounts/:id', run(async (req, res) => {
    const id = text(req.params.id, 60);
    const found = await rows(
      `SELECT ${ACCOUNT_COLUMNS} FROM users u LEFT JOIN account_holds h ON h.user_id = u.id WHERE u.id = $1`, [id],
    );
    if (!found[0]) return notFound(res);
    const [payments, events, alerts] = await Promise.all([
      rows(`SELECT t.*, NULL AS handle FROM transactions t WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`, [id]),
      rows(`SELECT event_type, outcome, detail, created_at FROM security_events WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`, [id]),
      rows(`SELECT a.*, NULL AS handle FROM guard_alerts a WHERE user_id = $1 ORDER BY last_at DESC LIMIT 20`, [id]),
    ]);
    const idCheck = await getIdCheck(store, id);
    return res.json({
      account: toAccount(found[0]),
      lender: (await deps.loans?.isLender(id)) ?? false,
      idCheck: idCheck ? { status: idCheck.status, note: idCheck.note, submittedAt: idCheck.submittedAt } : null,
      payments: payments.map(toPayment),
      events: events.map((e) => ({ type: e.event_type, outcome: e.outcome, detail: e.detail, createdAt: e.created_at })),
      alerts: alerts.map(toAlert),
    });
  }));

  router.post('/accounts/:id/hold', run(async (req, res) => {
    const id = text(req.params.id, 60);
    const reason = text(req.body?.reason, 200);
    if (reason.length < 4) return res.status(400).json({ error: 'Write why you are holding this account.' });
    const target = (await rows(`SELECT id, email, created_at FROM users WHERE id = $1`, [id]))[0];
    if (!target) return notFound(res);
    if (isAdminAccount({ id: target.id, email: target.email, createdAt: String(target.created_at) })) {
      return res.status(400).json({ error: 'An admin account cannot be held from here.' });
    }
    await store.query(
      `INSERT INTO account_holds (user_id, reason, held_by, at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id) DO UPDATE SET reason = excluded.reason, held_by = excluded.held_by, at = excluded.at`,
      [id, reason, (res.locals.user as StoredUser).id, Date.now()],
    );
    await deps.endSessions(id);
    await log(req, res, 'account_held', id, reason);
    return res.json({ ok: true });
  }));

  router.delete('/accounts/:id/hold', run(async (req, res) => {
    const id = text(req.params.id, 60);
    await store.query(`DELETE FROM account_holds WHERE user_id = $1`, [id]);
    await log(req, res, 'hold_removed', id, 'Account can be used again');
    res.json({ ok: true });
  }));

  router.post('/accounts/:id/standard-limits', run(async (req, res) => {
    const id = text(req.params.id, 60);
    await store.query(`UPDATE users SET kyc_tier = 'standard' WHERE id = $1`, [id]);
    await deps.setKycTier(id, 'standard');
    await decideIdCheck(store, id, 'rejected', (res.locals.user as StoredUser).id, 'Returned to standard limits', Date.now());
    await log(req, res, 'limits_reduced', id, 'Returned to standard limits');
    res.json({ ok: true });
  }));

  // ---------------- microfinance: who may lend, and every loan ----------------

  router.post('/accounts/:id/lender', run(async (req, res) => {
    if (!deps.loans) return notFound(res);
    const id = text(req.params.id, 60);
    const problem = await deps.loans.setLender(id, true);
    if (problem) return res.status(400).json({ error: problem });
    await log(req, res, 'lender_added', id, 'Can approve loans from their wallet');
    return res.json({ ok: true });
  }));

  router.delete('/accounts/:id/lender', run(async (req, res) => {
    if (!deps.loans) return notFound(res);
    const id = text(req.params.id, 60);
    await deps.loans.setLender(id, false);
    await log(req, res, 'lender_removed', id, 'Can no longer approve loans');
    return res.json({ ok: true });
  }));

  router.get('/loans', run(async (_req, res) => res.json(deps.loans ? await deps.loans.list() : { lenders: 0, loans: [] })));

  // ---------------- ID checks: higher limits only after a person has looked at the ID ----------------

  const closeIdAlert = async (userId: string, by: string, resolution: 'confirmed' | 'harmless') =>
    store.query(
      `UPDATE guard_alerts SET status = 'closed', resolution = $1, closed_at = $2, closed_by = $3
        WHERE rule = 'id_waiting' AND subject = $4 AND status <> 'closed'`,
      [resolution, Date.now(), by, userId],
    );

  router.get('/id-checks', run(async (_req, res) => {
    const list = await listIdChecks(store, 'pending');
    // Photos are listed by id only; each one is fetched on its own below, when the admin opens it.
    const extras = await Promise.all(
      list.map(async (c) => {
        const [media, provider] = await Promise.all([
          listSubmittedMedia(store, c.userId, c.submittedAt),
          latestProviderSession(store, c.userId, c.submittedAt),
        ]);
        const challenge = media.find((m) => m.challenge)?.challenge ?? null;
        return {
          photos: media.map((m) => ({ id: m.id, kind: m.kind, takenAt: m.createdAt })),
          selfieSteps: challenge ? challenge.split('|')[0].split(',') : [],
          provider: provider
            ? { name: 'Didit', status: provider.status, verdict: provider.verdict, summary: provider.summary }
            : null,
        };
      }),
    );
    res.json({
      checks: list.map((c, i) => ({
        ...extras[i],
        userId: c.userId,
        handle: c.handle,
        email: c.email,
        fullLegalName: c.fullLegalName,
        documentType: c.documentType,
        idReference: c.idReference,
        dateOfBirth: c.dateOfBirth,
        nationality: c.nationality,
        address: [c.addressLine, c.city].filter(Boolean).join(', '),
        phone: c.phone,
        submittedAt: c.submittedAt,
      })),
    });
  }));

  // One ID photo, decrypted for this request only. Never cached, never a public link; each view is logged.
  router.get('/id-checks/:id/photos/:photoId', run(async (req, res) => {
    const key = mediaKey();
    const id = text(req.params.id, 60);
    const photoId = text(req.params.photoId, 40);
    const found = key ? await readMedia(store, key, id, photoId) : null;
    if (!found) return notFound(res);
    await log(req, res, 'id_photo_viewed', id, `Viewed ${found.media.kind.replace('_', ' ')} photo`);
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    return res.end(found.jpeg);
  }));

  router.post('/id-checks/:id/approve', run(async (req, res) => {
    const id = text(req.params.id, 60);
    const admin = (res.locals.user as StoredUser).id;
    if (!(await decideIdCheck(store, id, 'verified', admin, null, Date.now()))) {
      return res.status(409).json({ error: 'This ID is not waiting for a check.' });
    }
    if (!(await deps.setKycTier(id, 'verified'))) return notFound(res);
    await closeIdAlert(id, admin, 'harmless');
    await log(req, res, 'id_approved', id, 'ID checked; higher limits on');
    return res.json({ ok: true });
  }));

  router.post('/id-checks/:id/decline', run(async (req, res) => {
    const id = text(req.params.id, 60);
    const reason = text(req.body?.reason, 200);
    if (reason.length < 4) return res.status(400).json({ error: 'Write why, so the customer knows what to fix.' });
    const admin = (res.locals.user as StoredUser).id;
    if (!(await decideIdCheck(store, id, 'rejected', admin, reason, Date.now()))) {
      return res.status(409).json({ error: 'This ID is not waiting for a check.' });
    }
    await deps.setKycTier(id, 'standard');
    await closeIdAlert(id, admin, 'confirmed');
    await log(req, res, 'id_declined', id, reason);
    return res.json({ ok: true });
  }));

  router.get('/payments', run(async (req, res) => {
    const list = await rows(
      `SELECT t.*, u.handle FROM transactions t LEFT JOIN users u ON u.id = t.user_id
        ORDER BY t.created_at DESC LIMIT ${PAGE + 1} OFFSET $1`,
      [offsetOf(req)],
    );
    res.json({ payments: list.slice(0, PAGE).map(toPayment), more: list.length > PAGE });
  }));

  /**
   * Every transaction as a CSV file that opens in Excel or Google Sheets. Only an admin with the
   * console open (PIN entered) gets here; everyone else already got "not found" or "enter your
   * PIN" above. Each download is written to the admin log with its filters before any row is sent.
   */
  router.get('/transactions/export', run(async (req, res) => {
    const filter = readExportFilter(req.query as Record<string, unknown>);
    if ('error' in filter) return res.status(400).json({ error: filter.error });
    const scope = [
      filter.type ? `type ${filter.type}` : 'all types',
      filter.from || filter.to ? `${filter.from ?? 'start'} to ${filter.to ?? 'today'}` : 'all dates',
    ].join(', ');
    await log(req, res, 'transactions_exported', null, `Downloaded transactions (${scope})`);

    res.status(200);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${exportFileName(filter)}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Waits when the connection is full, and stops reading the ledger if the admin cancels.
    const write = (chunk: string) => {
      if (res.destroyed) throw new Error('The download was closed.');
      if (res.write(chunk)) return undefined;
      return new Promise<void>((resolve, reject) => {
        const drained = () => {
          res.off('close', closed);
          resolve();
        };
        const closed = () => {
          res.off('drain', drained);
          reject(new Error('The download was closed.'));
        };
        res.once('drain', drained);
        res.once('close', closed);
      });
    };
    try {
      await writeTransactionsCsv(store, filter, write);
      res.end();
    } catch (err) {
      // Headers are gone, so a half file must not look complete: cut the connection instead.
      console.error('[admin] transaction export failed', err);
      res.destroy(err as Error);
    }
  }));

  // ---------------- merchant payouts: which merchants may pay out through /api/v1/payouts ----------------

  const settingsPayoutMerchants = () =>
    String(process.env.MERCHANT_PAYOUTS_ALLOWED || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

  router.get('/payout-merchants', run(async (_req, res) => {
    const list = await rows(
      `SELECT p.user_id, p.at, u.name, u.handle, u.email, u.role, a.handle AS added_by_handle
         FROM payout_merchants p
         LEFT JOIN users u ON u.id = p.user_id
         LEFT JOIN users a ON a.id = p.added_by
        ORDER BY p.at DESC`,
    );
    res.json({
      merchants: list.map((r) => ({
        id: r.user_id, name: r.name ?? null, handle: r.handle ?? null, email: r.email ?? null, role: r.role ?? null,
        addedAt: num(r.at), addedBy: r.added_by_handle ? `@${r.added_by_handle}` : null,
      })),
      // Names listed in Vercel as MERCHANT_PAYOUTS_ALLOWED: also allowed, changed only there.
      fromSettings: settingsPayoutMerchants(),
    });
  }));

  router.post('/payout-merchants', run(async (req, res) => {
    const account = text(req.body?.account, 120).replace(/^@+/, '').toLowerCase();
    if (account.length < 2) return res.status(400).json({ error: 'Enter the merchant\'s @handle, email or account id.' });
    const target = (await rows(
      `SELECT id, handle FROM users WHERE lower(handle) = $1 OR lower(email) = $1 OR lower(id) = $1`,
      [account],
    ))[0];
    if (!target) return res.status(404).json({ error: 'No account matches that @handle, email or id.' });
    await store.query(
      `INSERT INTO payout_merchants (user_id, added_by, at) VALUES ($1, $2, $3) ON CONFLICT (user_id) DO NOTHING`,
      [target.id, (res.locals.user as StoredUser).id, Date.now()],
    );
    await log(req, res, 'payouts_turned_on', target.id, `@${target.handle} may pay out`);
    return res.json({ ok: true, id: target.id });
  }));

  router.delete('/payout-merchants/:id', run(async (req, res) => {
    const id = text(req.params.id, 60);
    const removed = (await rows(`SELECT user_id FROM payout_merchants WHERE user_id = $1`, [id])).length > 0;
    await store.query(`DELETE FROM payout_merchants WHERE user_id = $1`, [id]);
    if (removed) await log(req, res, 'payouts_turned_off', id, 'May no longer pay out');
    res.json({ ok: true, removed });
  }));

  router.get('/alerts', run(async (req, res) => {
    const closed = req.query.status === 'closed';
    const list = await rows(
      `SELECT a.*, u.handle FROM guard_alerts a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.status ${closed ? '=' : '<>'} 'closed'
        ORDER BY ${closed ? '' : `CASE a.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, `}a.last_at DESC
        LIMIT ${PAGE + 1} OFFSET $1`,
      [offsetOf(req)],
    );
    res.json({ alerts: list.slice(0, PAGE).map(toAlert), more: list.length > PAGE });
  }));

  router.post('/alerts/:id/close', run(async (req, res) => {
    const resolution = req.body?.resolution === 'confirmed' ? 'confirmed' : 'harmless';
    const changed = await rows(
      `UPDATE guard_alerts SET status = 'closed', resolution = $1, note = $2, closed_at = $3, closed_by = $4
        WHERE id = $5 AND status <> 'closed' RETURNING title`,
      [resolution, text(req.body?.note, 300) || null, Date.now(), (res.locals.user as StoredUser).id, text(req.params.id, 40)],
    );
    if (!changed[0]) return res.status(409).json({ error: 'That alert is already closed.' });
    await log(req, res, 'alert_closed', text(req.params.id, 40), `${changed[0].title}: ${resolution}`);
    return res.json({ ok: true });
  }));

  router.get('/blocks', run(async (_req, res) => {
    res.json({ blocks: await guard.listBlocks() });
  }));

  router.post('/blocks', run(async (req, res) => {
    const ip = text(req.body?.ip, 45);
    const hours = Number(req.body?.hours);
    if (!/^[0-9a-f.:]{3,45}$/i.test(ip)) return res.status(400).json({ error: 'Enter a valid address.' });
    if (ip === deps.clientIp(req)) return res.status(400).json({ error: 'That is the address you are using now.' });
    if (!(hours > 0)) return res.status(400).json({ error: 'Choose how long.' });
    const reason = text(req.body?.reason, 200) || 'Shut out by an admin';
    await guard.shutOut(ip, Math.min(hours, 168), reason, (res.locals.user as StoredUser).id);
    await log(req, res, 'connection_shut_out', ip, `${Math.min(hours, 168)} hour(s): ${reason}`);
    return res.json({ ok: true });
  }));

  router.delete('/blocks/:ip', run(async (req, res) => {
    const ip = text(req.params.ip, 45);
    const removed = await guard.letIn(ip);
    if (removed) await log(req, res, 'connection_let_in', ip, 'Can use the app again');
    res.json({ ok: true, removed });
  }));

  router.post('/check-now', run(async (req, res) => {
    await guard.sweep();
    await log(req, res, 'money_check', null, 'Ran the money check');
    res.json({ ok: true });
  }));

  // ---------------- fundraisers: pause or take down one that people reported ----------------

  router.get('/fundraisers', run(async (req, res) => {
    if (!deps.fundraisers) return res.json({ fundraisers: [] });
    const filter = req.query.filter === 'reported' || req.query.filter === 'taken_down' ? req.query.filter : 'all';
    return res.json({ fundraisers: await deps.fundraisers.list(filter) });
  }));

  router.get('/fundraisers/:id/reports', run(async (req, res) => {
    if (!deps.fundraisers) return notFound(res);
    return res.json({ reports: await deps.fundraisers.reports(text(req.params.id, 40).toUpperCase()) });
  }));

  router.post('/fundraisers/:id/:action', run(async (req, res) => {
    if (!deps.fundraisers) return notFound(res);
    const id = text(req.params.id, 40).toUpperCase();
    const action = req.params.action;
    if (action !== 'pause' && action !== 'take-down' && action !== 'restore' && action !== 'keep') return notFound(res);
    const reason = text(req.body?.reason, 200);
    if (action === 'take-down' && reason.length < 4) {
      return res.status(400).json({ error: 'Write why you are taking this fundraiser down. The organiser sees it.' });
    }
    const done = await deps.fundraisers.setStatus(id, action === 'take-down' ? 'take_down' : action, reason);
    if (!done) return notFound(res);
    await log(req, res, `fundraiser_${action.replace('-', '_')}`, id, reason || action);
    return res.json({ ok: true });
  }));

  // ---------------- airtime and electricity: buy it for the customer, or give the money back ----------------

  const adminOf = (res: Response) => (res.locals.user as StoredUser).name;

  router.get('/bills', run(async (req, res) => {
    const [desk, orders] = await Promise.all([
      deps.bills.options(),
      deps.bills.orders(req.query.view === 'finished' ? 'finished' : 'waiting'),
    ]);
    res.json({ desk, orders });
  }));

  router.get('/switches', run(async (_req, res) => {
    res.json(await deps.switches.all());
  }));

  router.post('/switches', run(async (req, res) => {
    for (const name of SWITCHES) {
      const on = req.body?.[name];
      if (typeof on !== 'boolean') continue;
      await deps.switches.set(name, on);
      await log(req, res, `switched_${on ? 'on' : 'off'}`, name, on ? 'Customers can use it' : 'Customers see that it is not open');
    }
    if (typeof req.body?.hours === 'string') {
      const hours = text(req.body.hours, 120);
      await deps.bills.setHours(hours);
      await log(req, res, 'desk_hours', null, hours || 'No hours shown');
    }
    res.json(await deps.switches.all());
  }));

  router.post('/bills/:id/take', run(async (req, res) => {
    await deps.bills.take(text(req.params.id, 40), adminOf(res));
    res.json({ ok: true });
  }));

  router.post('/bills/:id/done', run(async (req, res) => {
    const bill = await deps.bills.done(text(req.params.id, 40), adminOf(res), req.body?.code);
    await log(req, res, 'bill_done', bill.id, `${bill.kind} for ${bill.account}: SLE ${bill.amount.toFixed(2)}`);
    res.json({ ok: true });
  }));

  router.post('/bills/:id/give-back', run(async (req, res) => {
    const reason = text(req.body?.reason, 200);
    if (reason.length < 4) return res.status(400).json({ error: 'Write why. The customer sees it.' });
    const bill = await deps.bills.giveBack(text(req.params.id, 40), adminOf(res), reason);
    await log(req, res, 'bill_given_back', bill.id, `SLE ${bill.amount.toFixed(2)}: ${reason}`);
    return res.json({ ok: true });
  }));

  // ---------------- agents: who may take in and give out cash ----------------

  router.get('/agents', run(async (req, res) => {
    const wanted = String(req.query.status ?? '') as StoredAgent['status'];
    const status = ['approved', 'paused', 'declined'].includes(wanted) ? wanted : 'waiting';
    res.json({ agents: await deps.agents.list(status) });
  }));

  router.post('/agents/:id/:action', run(async (req, res) => {
    const action = req.params.action;
    const status = action === 'approve' ? 'approved' : action === 'decline' ? 'declined' : action === 'pause' ? 'paused' : null;
    if (!status) return notFound(res);
    const reason = text(req.body?.reason, 200);
    if (status !== 'approved' && reason.length < 4) return res.status(400).json({ error: 'Write why. The shop sees it.' });
    const id = text(req.params.id, 60);
    if (!(await deps.agents.decide(id, status, (res.locals.user as StoredUser).id, reason))) {
      return res.status(409).json({ error: `This shop is already ${status}, or it no longer exists.` });
    }
    await log(req, res, `agent_${status}`, id, reason || 'Can take in and give out cash');
    return res.json({ ok: true });
  }));

  // ---------------- safe payments the two sides disagree about ----------------

  router.get('/safe-payments', run(async (_req, res) => {
    res.json({ orders: await deps.safePay.problems() });
  }));

  router.post('/safe-payments/:id/settle', run(async (req, res) => {
    const to = req.body?.to;
    const reason = text(req.body?.reason, 200);
    if (to !== 'buyer' && to !== 'seller') return res.status(400).json({ error: 'Choose who gets the money.' });
    if (reason.length < 4) return res.status(400).json({ error: 'Write why, for our records.' });
    const order = await deps.safePay.settle(text(req.params.id, 40), to);
    await log(req, res, 'safe_payment_settled', order.id,
      `SLE ${order.totalAmount.toFixed(2)} to ${to === 'buyer' ? order.buyerHandle : order.sellerHandle}: ${reason}`);
    return res.json({ ok: true });
  }));

  // ---------------- what people wrote on the Help page ----------------

  router.get('/messages', run(async (req, res) => {
    res.json({ messages: await deps.help.list(req.query.view === 'answered' ? 'answered' : 'waiting') });
  }));

  router.post('/messages/:id/answer', run(async (req, res) => {
    const message = await deps.help.answer(text(req.params.id, 40), adminOf(res), req.body?.answer);
    await log(req, res, 'message_answered', message.id, message.userId ? 'Answered in the app' : `Called ${message.phone}`);
    res.json({ ok: true });
  }));

  router.get('/log', run(async (_req, res) => {
    const list = await rows(
      `SELECT l.*, u.handle FROM admin_log l LEFT JOIN users u ON u.id = l.admin_id ORDER BY l.at DESC LIMIT 50`,
    );
    res.json({
      entries: list.map((r) => ({
        id: r.id, admin: r.handle ? `@${r.handle}` : r.admin_id, action: r.action, target: r.target ?? null,
        detail: r.detail, at: num(r.at),
      })),
    });
  }));

  router.use((_req, res) => void notFound(res));
  return router;
}
