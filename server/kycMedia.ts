import crypto from 'node:crypto';
import type { Queryable } from './guard.ts';

/**
 * Photos for an ID check: the ID card (front and back) and three selfie frames taken while the
 * app asks the person to look straight, then turn left and right in a random order.
 *
 * The photos are encrypted (AES-256-GCM, key in KYC_MEDIA_KEY) before they reach the database and
 * are only ever read back by the admin console, one photo per request, with no-store headers.
 * There is never a public URL. Each photo is bound to its owner and kind, so a stored photo cannot
 * be moved to another account or another slot without failing to decrypt.
 *
 * This check is weaker than a liveness provider: the frames prove a live camera session only as
 * far as a person reviewing them can see that the head turned the way the app asked, within a few
 * seconds. Face match here is also done by eye. With a provider (see kycProvider.ts) both are
 * automatic.
 *
 * SQL is kept to the subset Postgres and SQLite share, so tests run it for real.
 */

export type KycMediaKind = 'id_front' | 'id_back' | 'selfie' | 'selfie_left' | 'selfie_right';
export type ChallengeStep = 'center' | 'left' | 'right';

export const KYC_MEDIA_KINDS: readonly KycMediaKind[] = ['id_front', 'id_back', 'selfie', 'selfie_left', 'selfie_right'];
export const SELFIE_KIND: Record<ChallengeStep, KycMediaKind> = { center: 'selfie', left: 'selfie_left', right: 'selfie_right' };

/** Largest photo the server keeps (after metadata is stripped). The app sends about 200-500 KB. */
export const MAX_IMAGE_BYTES = 1_500_000;
/** Selfie frames must all arrive within this long of the challenge being issued. */
export const CHALLENGE_WINDOW_MS = 3 * 60_000;
/** Photos sent but never submitted are removed after a day. */
export const STAGED_TTL_MS = 24 * 60 * 60_000;
/** Photos of a declined or replaced check are removed this long after the decision. */
export const REJECTED_TTL_MS = 30 * 24 * 60 * 60_000;

export const KYC_MEDIA_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS kyc_media (
     id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, mime TEXT NOT NULL,
     width INTEGER NOT NULL, height INTEGER NOT NULL, bytes INTEGER NOT NULL,
     iv TEXT NOT NULL, tag TEXT NOT NULL, data TEXT NOT NULL,
     challenge TEXT, created_at BIGINT NOT NULL, submitted_at BIGINT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_kyc_media_user ON kyc_media (user_id, submitted_at)`,
];

// ---------------------------------------------------------------- settings

const on = (value: string | undefined) => /^(1|true|on|yes)$/i.test((value || '').trim());

/** The 32-byte key, or null when photo capture cannot run. */
export function mediaKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  const raw = (env.KYC_MEDIA_KEY || '').trim();
  if (!raw) return null;
  const key = Buffer.from(raw, 'base64');
  return key.length === 32 ? key : null;
}

/** Photo capture is off unless KYC_PHOTO_CAPTURE is on and a valid KYC_MEDIA_KEY is set. */
export function photoCaptureEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return on(env.KYC_PHOTO_CAPTURE) && mediaKey(env) !== null;
}

// ---------------------------------------------------------------- photos

export type ImageCheck =
  | { ok: true; jpeg: Buffer; width: number; height: number }
  | { ok: false; error: string };

const SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/**
 * Accepts only a JPEG, reads its size, and drops every APPn segment except JFIF (APP0) and Adobe
 * colour (APP14), so EXIF data such as GPS position and phone model is never stored.
 */
export function readJpeg(input: Buffer): ImageCheck {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) {
    return { ok: false, error: 'Send the photo as a JPEG image.' };
  }
  const parts: Buffer[] = [input.subarray(0, 2)];
  let i = 2;
  let width = 0;
  let height = 0;
  while (i < input.length) {
    if (input[i] !== 0xff) return { ok: false, error: 'That photo could not be read. Please take it again.' };
    const marker = input[i + 1];
    if (marker === 0xff) { i += 1; continue; }
    if (marker === 0xd9) { parts.push(input.subarray(i, i + 2)); break; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { parts.push(input.subarray(i, i + 2)); i += 2; continue; }
    if (i + 4 > input.length) return { ok: false, error: 'That photo could not be read. Please take it again.' };
    const length = input.readUInt16BE(i + 2);
    if (length < 2 || i + 2 + length > input.length) {
      return { ok: false, error: 'That photo could not be read. Please take it again.' };
    }
    const segment = input.subarray(i, i + 2 + length);
    if (SOF_MARKERS.has(marker) && length >= 7) {
      height = input.readUInt16BE(i + 5);
      width = input.readUInt16BE(i + 7);
    }
    if (marker === 0xda) {
      // Start of scan: the compressed picture follows up to the end marker. Keep the rest as is.
      parts.push(input.subarray(i));
      break;
    }
    const isApp = marker >= 0xe0 && marker <= 0xef;
    if (!isApp || marker === 0xe0 || marker === 0xee) parts.push(segment);
    i += 2 + length;
  }
  if (!width || !height) return { ok: false, error: 'That photo could not be read. Please take it again.' };
  const jpeg = Buffer.concat(parts);
  if (jpeg.length > MAX_IMAGE_BYTES) return { ok: false, error: 'That photo is too large. Please take it again.' };
  return { ok: true, jpeg, width, height };
}

/** Minimum sizes: an ID must be readable, a selfie must show the face clearly. */
export function checkImageSize(kind: KycMediaKind, width: number, height: number): string | null {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  if (kind === 'id_front' || kind === 'id_back') {
    if (long < 640 || short < 400) return 'The ID photo is too small to read. Move closer and take it again.';
    if (long / short < 1.3 || long / short > 1.9) return 'Fit the whole card inside the frame and take it again.';
    return null;
  }
  if (long < 480 || short < 360) return 'The selfie is too small. Hold the phone closer and take it again.';
  return null;
}

/** Decodes a `data:image/jpeg;base64,...` string from the app. */
export function decodeDataUrl(value: unknown): Buffer | null {
  if (typeof value !== 'string') return null;
  const match = /^data:image\/jpe?g;base64,([A-Za-z0-9+/=]+)$/.exec(value.trim());
  if (!match) return null;
  // Base64 length check before decoding keeps a huge string from being decoded at all.
  if (match[1].length > Math.ceil((MAX_IMAGE_BYTES * 1.2 * 4) / 3)) return null;
  return Buffer.from(match[1], 'base64');
}

function aad(userId: string, kind: KycMediaKind) {
  return Buffer.from(`anbarr-kyc:${userId}:${kind}`);
}

export function encryptImage(key: Buffer, userId: string, kind: KycMediaKind, plain: Buffer) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(userId, kind));
  const data = Buffer.concat([cipher.update(plain), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export function decryptImage(
  key: Buffer,
  userId: string,
  kind: KycMediaKind,
  sealed: { iv: string; tag: string; data: string },
): Buffer {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
  decipher.setAAD(aad(userId, kind));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]);
}

// ---------------------------------------------------------------- selfie challenge

export interface Challenge {
  userId: string;
  steps: ChallengeStep[];
  issuedAt: number;
}

function challengeKey(key: Buffer) {
  return crypto.createHmac('sha256', key).update('anbarr-kyc-challenge-v1').digest();
}

/** Center first, then left and right in a random order, signed so the app cannot pick its own. */
export function issueChallenge(key: Buffer, userId: string, at: number, random = Math.random): { token: string; steps: ChallengeStep[] } {
  const steps: ChallengeStep[] = random() < 0.5 ? ['center', 'left', 'right'] : ['center', 'right', 'left'];
  const body = Buffer.from(JSON.stringify({ u: userId, s: steps, t: at, n: crypto.randomBytes(8).toString('hex') })).toString('base64url');
  const sig = crypto.createHmac('sha256', challengeKey(key)).update(body).digest('base64url');
  return { token: `${body}.${sig}`, steps };
}

export function readChallenge(key: Buffer, token: unknown, userId: string, now: number): Challenge | null {
  if (typeof token !== 'string' || token.length > 600) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = crypto.createHmac('sha256', challengeKey(key)).update(body).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { u: string; s: ChallengeStep[]; t: number };
    if (parsed.u !== userId || !Array.isArray(parsed.s) || typeof parsed.t !== 'number') return null;
    if (now < parsed.t || now - parsed.t > CHALLENGE_WINDOW_MS) return null;
    return { userId: parsed.u, steps: parsed.s, issuedAt: parsed.t };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- storage

export interface StoredMedia {
  id: string;
  userId: string;
  kind: KycMediaKind;
  width: number;
  height: number;
  bytes: number;
  challenge: string | null;
  createdAt: number;
  submittedAt: number | null;
}

const toMedia = (r: Record<string, any>): StoredMedia => ({
  id: r.id,
  userId: r.user_id,
  kind: r.kind,
  width: Number(r.width),
  height: Number(r.height),
  bytes: Number(r.bytes),
  challenge: r.challenge ?? null,
  createdAt: Number(r.created_at),
  submittedAt: r.submitted_at == null ? null : Number(r.submitted_at),
});

/** Saves a photo that is not yet part of a submitted check, replacing an earlier one of the same kind. */
export async function stageImage(
  store: Queryable,
  key: Buffer,
  input: { userId: string; kind: KycMediaKind; jpeg: Buffer; width: number; height: number; challenge?: string | null },
  at: number,
): Promise<StoredMedia> {
  const sealed = encryptImage(key, input.userId, input.kind, input.jpeg);
  const id = `KYM-${crypto.randomBytes(9).toString('hex').toUpperCase()}`;
  await store.query(`DELETE FROM kyc_media WHERE user_id = $1 AND kind = $2 AND submitted_at IS NULL`, [input.userId, input.kind]);
  await store.query(
    `INSERT INTO kyc_media (id, user_id, kind, mime, width, height, bytes, iv, tag, data, challenge, created_at, submitted_at)
     VALUES ($1, $2, $3, 'image/jpeg', $4, $5, $6, $7, $8, $9, $10, $11, NULL)`,
    [id, input.userId, input.kind, input.width, input.height, input.jpeg.length, sealed.iv, sealed.tag, sealed.data, input.challenge ?? null, at],
  );
  return { id, userId: input.userId, kind: input.kind, width: input.width, height: input.height, bytes: input.jpeg.length, challenge: input.challenge ?? null, createdAt: at, submittedAt: null };
}

export async function listStagedMedia(store: Queryable, userId: string): Promise<StoredMedia[]> {
  const { rows } = await store.query(
    `SELECT id, user_id, kind, width, height, bytes, challenge, created_at, submitted_at
       FROM kyc_media WHERE user_id = $1 AND submitted_at IS NULL ORDER BY created_at ASC`,
    [userId],
  );
  return rows.map(toMedia);
}

/** The photos of the check submitted at `submittedAt` (what the admin console shows). */
export async function listSubmittedMedia(store: Queryable, userId: string, submittedAt: number): Promise<StoredMedia[]> {
  const { rows } = await store.query(
    `SELECT id, user_id, kind, width, height, bytes, challenge, created_at, submitted_at
       FROM kyc_media WHERE user_id = $1 AND submitted_at = $2 ORDER BY created_at ASC`,
    [userId, submittedAt],
  );
  return rows.map(toMedia);
}

export type ReadinessResult = { ok: true; steps: ChallengeStep[] } | { ok: false; error: string };

/**
 * Checks the staged photos make a complete set: ID front, back (not for a passport's photo page)
 * and all three selfie frames from one challenge, taken in its order within the time window.
 */
export function checkStagedSet(media: StoredMedia[], documentType: string): ReadinessResult {
  const byKind = new Map(media.map((m) => [m.kind, m]));
  if (!byKind.has('id_front')) return { ok: false, error: 'Take a photo of the front of your ID.' };
  if (documentType !== 'passport' && !byKind.has('id_back')) return { ok: false, error: 'Take a photo of the back of your ID.' };
  const frames = (['selfie', 'selfie_left', 'selfie_right'] as KycMediaKind[]).map((k) => byKind.get(k));
  if (frames.some((f) => !f)) return { ok: false, error: 'Take the selfie, following the prompts on screen.' };
  const challenge = frames[0]!.challenge;
  if (!challenge || frames.some((f) => f!.challenge !== challenge)) {
    return { ok: false, error: 'The selfie was interrupted. Please take it again.' };
  }
  const steps = challenge.split('|')[0].split(',') as ChallengeStep[];
  const times = steps.map((s) => byKind.get(SELFIE_KIND[s])!.createdAt);
  for (let i = 1; i < times.length; i += 1) {
    if (times[i] < times[i - 1]) return { ok: false, error: 'The selfie steps came out of order. Please take it again.' };
  }
  return { ok: true, steps };
}

/** Ties the staged photos to the check that was just submitted. */
export async function attachStagedMedia(store: Queryable, userId: string, submittedAt: number): Promise<void> {
  await store.query(`UPDATE kyc_media SET submitted_at = $1 WHERE user_id = $2 AND submitted_at IS NULL`, [submittedAt, userId]);
}

export async function readMedia(
  store: Queryable,
  key: Buffer,
  userId: string,
  mediaId: string,
): Promise<{ media: StoredMedia; jpeg: Buffer } | null> {
  const { rows } = await store.query(`SELECT * FROM kyc_media WHERE id = $1 AND user_id = $2`, [mediaId, userId]);
  if (!rows[0]) return null;
  const media = toMedia(rows[0]);
  try {
    return { media, jpeg: decryptImage(key, userId, media.kind, rows[0]) };
  } catch {
    return null;
  }
}

/**
 * Data minimisation: removes photos nobody needs any more. Kept: the photos of an approved check
 * (the record of how the account was verified) and of a check still waiting.
 *  - photos sent but never submitted, after a day;
 *  - photos of an older submission that was replaced by a newer one, or of a declined check,
 *    30 days after the decision (time enough to answer a complaint);
 *  - every photo of a user whose ID check row is gone.
 */
export async function purgeKycMedia(store: Queryable, now: number): Promise<void> {
  await store.query(`DELETE FROM kyc_media WHERE submitted_at IS NULL AND created_at < $1`, [now - STAGED_TTL_MS]);
  await store.query(
    `DELETE FROM kyc_media WHERE submitted_at IS NOT NULL AND EXISTS (
       SELECT 1 FROM id_checks c WHERE c.user_id = kyc_media.user_id
          AND (c.submitted_at <> kyc_media.submitted_at OR c.status = 'rejected')
          AND COALESCE(c.reviewed_at, c.submitted_at) < $1)`,
    [now - REJECTED_TTL_MS],
  );
  await store.query(
    `DELETE FROM kyc_media WHERE submitted_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM id_checks c WHERE c.user_id = kyc_media.user_id)`,
  );
}
