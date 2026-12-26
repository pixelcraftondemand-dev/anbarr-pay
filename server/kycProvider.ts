import crypto from 'node:crypto';
import type { Queryable } from './guard.ts';

/**
 * Automatic ID checks through Didit (https://didit.me). The customer opens Didit's page, which
 * photographs the ID card, runs a passive liveness check on a selfie and matches the selfie to
 * the photo on the card. Didit then calls /api/webhooks/kyc/didit with the result.
 *
 * Off unless KYC_PROVIDER=didit with DIDIT_API_KEY, DIDIT_WORKFLOW_ID and DIDIT_WEBHOOK_SECRET.
 * Anbarr Pay keeps only the verdict and a short summary; the photos stay with Didit under the
 * retention set in its console.
 *
 * With KYC_AUTO_DECIDE on, a clear result decides the check at once: approved when Didit approves
 * and the ID number, name and date of birth match what the customer typed; declined when Didit
 * declines. Anything else, and every result while KYC_AUTO_DECIDE is off, waits in the admin
 * console with Didit's verdict beside it.
 */

export const DIDIT_API = 'https://verification.didit.me';
const SIGNATURE_MAX_AGE_S = 300;

export const KYC_PROVIDER_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS kyc_provider_sessions (
     session_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, provider TEXT NOT NULL, status TEXT NOT NULL,
     submitted_at BIGINT NOT NULL, verdict TEXT, summary TEXT, last_event_id TEXT,
     created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_kyc_provider_user ON kyc_provider_sessions (user_id, created_at)`,
];

const on = (value: string | undefined) => /^(1|true|on|yes)$/i.test((value || '').trim());

export interface DiditConfig {
  apiKey: string;
  workflowId: string;
  webhookSecret: string;
  autoDecide: boolean;
}

export function diditConfig(env: NodeJS.ProcessEnv = process.env): DiditConfig | null {
  if ((env.KYC_PROVIDER || '').trim().toLowerCase() !== 'didit') return null;
  const apiKey = (env.DIDIT_API_KEY || '').trim();
  const workflowId = (env.DIDIT_WORKFLOW_ID || '').trim();
  const webhookSecret = (env.DIDIT_WEBHOOK_SECRET || '').trim();
  if (!apiKey || !workflowId || !webhookSecret) return null;
  return { apiKey, workflowId, webhookSecret, autoDecide: on(env.KYC_AUTO_DECIDE) };
}

// ---------------------------------------------------------------- sessions

export interface CreatedSession {
  sessionId: string;
  url: string;
}

/** Starts a Didit session for one customer. Only the account id goes to Didit as vendor_data. */
export async function createDiditSession(
  config: DiditConfig,
  userId: string,
  callbackUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CreatedSession> {
  const res = await fetchImpl(`${DIDIT_API}/v3/session/`, {
    method: 'POST',
    headers: { 'x-api-key': config.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ workflow_id: config.workflowId, vendor_data: userId, callback: callbackUrl }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Didit session failed with ${res.status}`);
  const body = (await res.json()) as { session_id?: unknown; url?: unknown };
  const sessionId = typeof body.session_id === 'string' ? body.session_id : '';
  const url = typeof body.url === 'string' ? body.url : '';
  // Only ever send the customer to Didit's own site.
  if (!sessionId || !/^https:\/\/([a-z0-9-]+\.)*didit\.me\//i.test(url)) throw new Error('Didit returned no session');
  return { sessionId, url };
}

export async function saveProviderSession(store: Queryable, s: { sessionId: string; userId: string; submittedAt: number }, at: number) {
  await store.query(
    `INSERT INTO kyc_provider_sessions (session_id, user_id, provider, status, submitted_at, created_at, updated_at)
     VALUES ($1, $2, 'didit', 'Not Started', $3, $4, $4)`,
    [s.sessionId, s.userId, s.submittedAt, at],
  );
}

export interface ProviderSessionRow {
  sessionId: string;
  userId: string;
  status: string;
  submittedAt: number;
  verdict: Verdict | null;
  summary: DecisionSummary | null;
  lastEventId: string | null;
  updatedAt: number;
}

const toSession = (r: Record<string, any>): ProviderSessionRow => ({
  sessionId: r.session_id,
  userId: r.user_id,
  status: r.status,
  submittedAt: Number(r.submitted_at),
  verdict: r.verdict ?? null,
  summary: r.summary ? (JSON.parse(r.summary) as DecisionSummary) : null,
  lastEventId: r.last_event_id ?? null,
  updatedAt: Number(r.updated_at),
});

export async function getProviderSession(store: Queryable, sessionId: string): Promise<ProviderSessionRow | null> {
  const { rows } = await store.query(`SELECT * FROM kyc_provider_sessions WHERE session_id = $1`, [sessionId]);
  return rows[0] ? toSession(rows[0]) : null;
}

/** The newest session for the check submitted at `submittedAt`. */
export async function latestProviderSession(store: Queryable, userId: string, submittedAt: number): Promise<ProviderSessionRow | null> {
  const { rows } = await store.query(
    `SELECT * FROM kyc_provider_sessions WHERE user_id = $1 AND submitted_at = $2 ORDER BY created_at DESC LIMIT 1`,
    [userId, submittedAt],
  );
  return rows[0] ? toSession(rows[0]) : null;
}

export async function recordProviderResult(
  store: Queryable,
  sessionId: string,
  update: { status: string; verdict: Verdict | null; summary: DecisionSummary | null; eventId: string },
  at: number,
) {
  await store.query(
    `UPDATE kyc_provider_sessions SET status = $1, verdict = COALESCE($2, verdict), summary = COALESCE($3, summary),
            last_event_id = $4, updated_at = $5 WHERE session_id = $6`,
    [update.status, update.verdict, update.summary ? JSON.stringify(update.summary) : null, update.eventId, at, sessionId],
  );
}

// ---------------------------------------------------------------- webhook signature

/** Didit signs whole-valued floats as integers; JSON.parse already gives one number type. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** The text Didit signs: the parsed body with keys sorted at every level, compact, Unicode kept. */
export function canonicalBody(body: unknown): string {
  return canonical(body);
}

export function signDiditBody(secret: string, body: unknown): string {
  return crypto.createHmac('sha256', secret).update(canonicalBody(body), 'utf8').digest('hex');
}

export function verifyDiditSignature(
  secret: string,
  body: unknown,
  headers: { signature?: string; timestamp?: string },
  nowSeconds: number,
): boolean {
  const ts = Number(headers.timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > SIGNATURE_MAX_AGE_S) return false;
  const given = Buffer.from(String(headers.signature || ''), 'hex');
  const expected = Buffer.from(signDiditBody(secret, body), 'hex');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// ---------------------------------------------------------------- reading a decision

export type Verdict = 'approve' | 'decline' | 'review';

export interface DecisionSummary {
  providerStatus: string;
  idDocument: string | null;
  liveness: string | null;
  faceMatch: string | null;
  faceMatchScore: number | null;
  idNumberMatches: boolean | null;
  nameMatches: boolean | null;
  birthDateMatches: boolean | null;
  /** Short reasons for the admin. Never shown to the customer. */
  notes: string[];
}

export interface Expected {
  idReference: string;
  fullLegalName: string;
  dateOfBirth: string;
}

const alnum = (s: unknown) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const words = (s: unknown) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter((w) => w.length > 1);

/** The number on the card against the typed one: equal, or one holds the other (prefixes like SL-). */
export function idNumbersMatch(typed: string, read: unknown): boolean | null {
  const a = alnum(typed);
  const b = alnum(read);
  if (!a || !b) return null;
  return a === b || (b.length >= 6 && a.includes(b)) || (a.length >= 6 && b.includes(a));
}

/** Every name the card shows in the typed name, or at least two names shared. */
export function namesMatch(typed: string, read: unknown): boolean | null {
  const a = new Set(words(typed));
  const b = words(read);
  if (!a.size || !b.length) return null;
  const shared = b.filter((w) => a.has(w)).length;
  return shared === b.length || shared >= 2;
}

export function birthDatesMatch(typed: string, read: unknown): boolean | null {
  if (!typed || !read) return null;
  return String(read).slice(0, 10) === typed;
}

type Item = Record<string, unknown>;
const first = (list: unknown): Item | null => (Array.isArray(list) && list[0] && typeof list[0] === 'object' ? (list[0] as Item) : null);
const str = (v: unknown) => (typeof v === 'string' ? v : null);

/** Turns Didit's status and decision into our verdict. */
export function evaluateDecision(status: string, decision: unknown, expected: Expected): { verdict: Verdict | null; summary: DecisionSummary } {
  const d = (decision && typeof decision === 'object' ? decision : {}) as Item;
  const id = first(d.id_verifications);
  const live = first(d.liveness_checks);
  const face = first(d.face_matches);
  const readName = id ? str(id.full_name) || [str(id.first_name), str(id.last_name)].filter(Boolean).join(' ') : '';
  const summary: DecisionSummary = {
    providerStatus: status,
    idDocument: id ? str(id.status) : null,
    liveness: live ? str(live.status) : null,
    faceMatch: face ? str(face.status) : null,
    faceMatchScore: face && typeof face.score === 'number' ? face.score : null,
    idNumberMatches: id ? idNumbersMatch(expected.idReference, id.document_number) : null,
    nameMatches: id ? namesMatch(expected.fullLegalName, readName) : null,
    birthDateMatches: id ? birthDatesMatch(expected.dateOfBirth, id.date_of_birth) : null,
    notes: [],
  };

  if (status === 'Approved') {
    if (summary.idNumberMatches === false) summary.notes.push('The ID number on the card differs from the one typed.');
    if (summary.idNumberMatches === null) summary.notes.push('Didit did not return an ID number to compare.');
    if (summary.nameMatches === false) summary.notes.push('The name on the card differs from the one typed.');
    if (summary.birthDateMatches === false) summary.notes.push('The date of birth on the card differs from the one typed.');
    const clean = summary.idNumberMatches === true && summary.nameMatches !== false && summary.birthDateMatches !== false;
    return { verdict: clean ? 'approve' : 'review', summary };
  }
  if (status === 'Declined') {
    summary.notes.push('Didit declined this check.');
    return { verdict: 'decline', summary };
  }
  if (status === 'In Review') {
    summary.notes.push('Didit wants a person to look at this check.');
    return { verdict: 'review', summary };
  }
  return { verdict: null, summary };
}

/** What the customer reads when Didit declines: what to fix, never the internal scores. */
export function customerDeclineReason(summary: DecisionSummary): string {
  const failed = (s: string | null) => !!s && /declin|fail|reject/i.test(s);
  if (failed(summary.liveness)) return 'The selfie did not pass the live check. Take it again in good light, facing the camera yourself, not a photo or a screen.';
  if (failed(summary.faceMatch)) return 'The selfie did not match the photo on your ID. Take it again with your face fully in view.';
  if (failed(summary.idDocument)) return 'We could not confirm your ID card. Take clear photos of the real card, with all four corners in view.';
  return 'We could not confirm your ID. Please try again with clear photos of your card and your face.';
}
