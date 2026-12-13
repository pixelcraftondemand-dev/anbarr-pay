import type { Queryable } from './guard.ts';

/**
 * Higher limits wait for a person to look at the ID. A customer's typed ID is stored here as
 * "pending" and the account keeps standard limits until an admin approves it in the console.
 * Statuses use the app's own words: pending, verified (approved), rejected (declined).
 */

export type IdCheckStatus = 'pending' | 'verified' | 'rejected';
export type IdDocumentType = 'nin' | 'passport' | 'drivers_license' | 'business_reg';

const DOCUMENT_TYPES: readonly IdDocumentType[] = ['nin', 'passport', 'drivers_license', 'business_reg'];

export interface IdCheckDetails {
  documentType: IdDocumentType;
  idReference: string;
  fullLegalName: string;
  dateOfBirth: string;
  nationality: string;
  addressLine: string;
  city: string;
  phone: string;
}

export interface IdCheckRow extends IdCheckDetails {
  userId: string;
  status: IdCheckStatus;
  note: string | null;
  submittedAt: number;
  reviewedAt: number | null;
  reviewedBy: string | null;
}

export const ID_CHECK_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS id_checks (
     user_id TEXT PRIMARY KEY, status TEXT NOT NULL, document_type TEXT NOT NULL, id_reference TEXT NOT NULL,
     full_name TEXT NOT NULL, date_of_birth TEXT NOT NULL, nationality TEXT NOT NULL, address TEXT NOT NULL,
     city TEXT NOT NULL, phone TEXT NOT NULL, note TEXT, submitted_at BIGINT NOT NULL,
     reviewed_at BIGINT, reviewed_by TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_id_checks_status ON id_checks (status, submitted_at)`,
];

/** Cleans the optional details the app sends with an ID; anything odd falls back to a safe value. */
export function readIdCheckDetails(
  body: Record<string, unknown> | undefined,
  clean: (value: unknown, max: number) => string,
  fallback: { name: string; phone: string; idReference: string },
): IdCheckDetails {
  const type = clean(body?.documentType, 24) as IdDocumentType;
  const dob = clean(body?.dateOfBirth, 10);
  return {
    documentType: DOCUMENT_TYPES.includes(type) ? type : 'nin',
    idReference: fallback.idReference,
    fullLegalName: clean(body?.fullLegalName, 120) || fallback.name,
    dateOfBirth: /^\d{4}-\d{2}-\d{2}$/.test(dob) ? dob : '',
    nationality: clean(body?.nationality, 60),
    addressLine: clean(body?.addressLine, 160),
    city: clean(body?.city, 80),
    phone: fallback.phone,
  };
}

const toRow = (r: Record<string, any>): IdCheckRow => ({
  userId: r.user_id,
  status: r.status,
  documentType: r.document_type,
  idReference: r.id_reference,
  fullLegalName: r.full_name,
  dateOfBirth: r.date_of_birth,
  nationality: r.nationality,
  addressLine: r.address,
  city: r.city,
  phone: r.phone,
  note: r.note ?? null,
  submittedAt: Number(r.submitted_at),
  reviewedAt: r.reviewed_at == null ? null : Number(r.reviewed_at),
  reviewedBy: r.reviewed_by ?? null,
});

export async function getIdCheck(store: Queryable, userId: string): Promise<IdCheckRow | null> {
  const { rows } = await store.query(`SELECT * FROM id_checks WHERE user_id = $1`, [userId]);
  return rows[0] ? toRow(rows[0]) : null;
}

export async function listIdChecks(store: Queryable, status: IdCheckStatus): Promise<Array<IdCheckRow & { handle: string | null; email: string | null }>> {
  const { rows } = await store.query(
    `SELECT c.*, u.handle, u.email FROM id_checks c LEFT JOIN users u ON u.id = c.user_id
      WHERE c.status = $1 ORDER BY c.submitted_at ASC LIMIT 100`,
    [status],
  );
  return rows.map((r) => ({ ...toRow(r), handle: r.handle ? `@${r.handle}` : null, email: r.email ?? null }));
}

/** Stores (or replaces) a customer's ID as waiting for a check. */
export async function saveIdCheck(store: Queryable, userId: string, d: IdCheckDetails, at: number): Promise<void> {
  await store.query(
    `INSERT INTO id_checks (user_id, status, document_type, id_reference, full_name, date_of_birth, nationality,
                            address, city, phone, note, submitted_at, reviewed_at, reviewed_by)
     VALUES ($1, 'pending', $2, $3, $4, $5, $6, $7, $8, $9, NULL, $10, NULL, NULL)
     ON CONFLICT (user_id) DO UPDATE SET status = 'pending', document_type = excluded.document_type,
       id_reference = excluded.id_reference, full_name = excluded.full_name, date_of_birth = excluded.date_of_birth,
       nationality = excluded.nationality, address = excluded.address, city = excluded.city, phone = excluded.phone,
       note = NULL, submitted_at = excluded.submitted_at, reviewed_at = NULL, reviewed_by = NULL`,
    [userId, d.documentType, d.idReference, d.fullLegalName, d.dateOfBirth, d.nationality, d.addressLine, d.city, d.phone, at],
  );
}

/** Records an admin's decision. Returns false when there was nothing in that state to decide. */
export async function decideIdCheck(
  store: Queryable,
  userId: string,
  decision: 'verified' | 'rejected',
  by: string,
  note: string | null,
  at: number,
): Promise<boolean> {
  const from = decision === 'verified' ? `('pending')` : `('pending', 'verified')`;
  const { rows } = await store.query(
    `UPDATE id_checks SET status = $1, note = $2, reviewed_at = $3, reviewed_by = $4
      WHERE user_id = $5 AND status IN ${from} RETURNING user_id`,
    [decision, note, at, by, userId],
  );
  return rows.length > 0;
}

/**
 * Accounts that got higher limits before checks existed go back to standard limits, with their ID
 * waiting in the console. Safe to run on every start: only an approved check keeps an account verified.
 */
export async function holdUncheckedIds(store: Queryable, at: number): Promise<void> {
  await store.query(
    `INSERT INTO id_checks (user_id, status, document_type, id_reference, full_name, date_of_birth, nationality,
                            address, city, phone, submitted_at)
     SELECT u.id, 'pending', 'nin', COALESCE(u.id_reference, ''), u.name, '', '', '', '', u.phone, $1
       FROM users u
      WHERE u.kyc_tier = 'verified' AND NOT EXISTS (SELECT 1 FROM id_checks c WHERE c.user_id = u.id)`,
    [at],
  );
  await store.query(
    `UPDATE users SET kyc_tier = 'standard'
      WHERE kyc_tier = 'verified'
        AND NOT EXISTS (SELECT 1 FROM id_checks c WHERE c.user_id = users.id AND c.status = 'verified')`,
  );
}

const mask = (ref: string) => (ref.length <= 4 ? '••••' : `${ref.slice(0, 4)}${'•'.repeat(Math.min(8, ref.length - 4))}`);

/** What the customer's own app sees about their ID (the `kycSubmission` the screens already read). */
export function toSubmissionSummary(row: IdCheckRow | null) {
  if (!row) return null;
  return {
    id: `IDC-${row.userId}`,
    tierRequested: 'verified' as const,
    status: row.status,
    fullLegalName: row.fullLegalName,
    dateOfBirth: row.dateOfBirth,
    nationality: row.nationality,
    addressLine: row.addressLine,
    city: row.city,
    documentType: row.documentType,
    idNumberMasked: mask(row.idReference),
    phone: row.phone,
    ...(row.status === 'rejected' && row.note ? { reviewNotes: row.note } : {}),
    submittedAt: new Date(row.submittedAt).toISOString(),
    ...(row.reviewedAt ? { reviewedAt: new Date(row.reviewedAt).toISOString() } : {}),
  };
}
