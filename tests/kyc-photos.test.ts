import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { Queryable } from '../server/guard.ts';
import { ID_CHECK_SCHEMA } from '../server/idChecks.ts';
import {
  KYC_MEDIA_SCHEMA,
  REJECTED_TTL_MS,
  STAGED_TTL_MS,
  attachStagedMedia,
  checkImageSize,
  checkStagedSet,
  decodeDataUrl,
  decryptImage,
  encryptImage,
  issueChallenge,
  listStagedMedia,
  mediaKey,
  photoCaptureEnabled,
  purgeKycMedia,
  readChallenge,
  readJpeg,
  readMedia,
  stageImage,
  type KycMediaKind,
  type StoredMedia,
} from '../server/kycMedia.ts';
import {
  canonicalBody,
  createDiditSession,
  customerDeclineReason,
  diditConfig,
  evaluateDecision,
  signDiditBody,
  verifyDiditSignature,
} from '../server/kycProvider.ts';
import { judgePhoto, measureFrame } from '../src/lib/kycQuality.ts';

const KEY = crypto.randomBytes(32);

/** A tiny but structurally valid JPEG: SOI, an optional APP1 (EXIF), SOF0 with the size, SOS, EOI. */
function fakeJpeg(width: number, height: number, withExif = false): Buffer {
  const seg = (marker: number, body: Buffer) => {
    const head = Buffer.from([0xff, marker, 0, 0]);
    head.writeUInt16BE(body.length + 2, 2);
    return Buffer.concat([head, body]);
  };
  const app0 = seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'binary'));
  const exif = seg(0xe1, Buffer.from('Exif\0\0GPS 8.4844N 13.2344W', 'binary'));
  const sof = Buffer.alloc(15);
  sof[0] = 8;
  sof.writeUInt16BE(height, 1);
  sof.writeUInt16BE(width, 3);
  sof[5] = 3;
  const sos = seg(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0]));
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    app0,
    ...(withExif ? [exif] : []),
    seg(0xc0, sof),
    sos,
    Buffer.from([0x12, 0x34, 0x56, 0xff, 0xd9]),
  ]);
}

function sqliteStore(): Queryable {
  const db = new DatabaseSync(':memory:');
  for (const sql of [...ID_CHECK_SCHEMA, ...KYC_MEDIA_SCHEMA]) db.exec(sql);
  return {
    async query(text, params = []) {
      return { rows: db.prepare(text.replace(/\$(\d+)/g, '?$1')).all(...(params as string[])) };
    },
  };
}

test('only a JPEG is accepted, its size is read and camera metadata is removed', () => {
  const read = readJpeg(fakeJpeg(1280, 806, true));
  assert.equal(read.ok, true);
  if (!read.ok) return;
  assert.equal(read.width, 1280);
  assert.equal(read.height, 806);
  assert.equal(read.jpeg.includes(Buffer.from('GPS')), false);
  assert.equal(read.jpeg.includes(Buffer.from('JFIF')), true);
  assert.equal(readJpeg(Buffer.from('\x89PNG\r\n\x1a\n', 'binary')).ok, false);
  assert.equal(readJpeg(fakeJpeg(1280, 806).subarray(0, 12)).ok, false);
});

test('photos must be big enough to read, and an ID must be card shaped', () => {
  assert.equal(checkImageSize('id_front', 1280, 806), null);
  assert.equal(checkImageSize('id_back', 960, 604), null);
  assert.match(checkImageSize('id_front', 600, 380) ?? '', /too small/);
  assert.match(checkImageSize('id_front', 1000, 1000) ?? '', /whole card/);
  assert.equal(checkImageSize('selfie', 720, 960), null);
  assert.match(checkImageSize('selfie_left', 320, 240) ?? '', /too small/);
});

test('data URLs: JPEG base64 only', () => {
  const jpeg = fakeJpeg(1280, 806);
  assert.deepEqual(decodeDataUrl(`data:image/jpeg;base64,${jpeg.toString('base64')}`), jpeg);
  assert.equal(decodeDataUrl(`data:image/png;base64,${jpeg.toString('base64')}`), null);
  assert.equal(decodeDataUrl('https://example.com/id.jpg'), null);
  assert.equal(decodeDataUrl(42), null);
});

test('photos are encrypted, and cannot be read as another user or another kind of photo', () => {
  const plain = fakeJpeg(1280, 806);
  const sealed = encryptImage(KEY, 'USR-1', 'id_front', plain);
  assert.equal(Buffer.from(sealed.data, 'base64').includes(Buffer.from('JFIF')), false);
  assert.deepEqual(decryptImage(KEY, 'USR-1', 'id_front', sealed), plain);
  assert.throws(() => decryptImage(KEY, 'USR-2', 'id_front', sealed));
  assert.throws(() => decryptImage(KEY, 'USR-1', 'selfie', sealed));
  assert.throws(() => decryptImage(crypto.randomBytes(32), 'USR-1', 'id_front', sealed));
});

test('photo capture stays off without the switch and a 32-byte key', () => {
  const key = KEY.toString('base64');
  assert.equal(photoCaptureEnabled({}), false);
  assert.equal(photoCaptureEnabled({ KYC_PHOTO_CAPTURE: 'true' }), false);
  assert.equal(photoCaptureEnabled({ KYC_PHOTO_CAPTURE: 'true', KYC_MEDIA_KEY: 'short' }), false);
  assert.equal(photoCaptureEnabled({ KYC_MEDIA_KEY: key }), false);
  assert.equal(photoCaptureEnabled({ KYC_PHOTO_CAPTURE: 'true', KYC_MEDIA_KEY: key }), true);
  assert.deepEqual(mediaKey({ KYC_MEDIA_KEY: key }), KEY);
});

test('the selfie challenge is signed, tied to one user and runs out', () => {
  const at = 1_000_000;
  const { token, steps } = issueChallenge(KEY, 'USR-1', at, () => 0.9);
  assert.deepEqual(steps, ['center', 'right', 'left']);
  assert.deepEqual(readChallenge(KEY, token, 'USR-1', at + 60_000)?.steps, steps);
  assert.equal(readChallenge(KEY, token, 'USR-2', at + 1), null);
  assert.equal(readChallenge(KEY, token, 'USR-1', at + 4 * 60_000), null);
  assert.equal(readChallenge(crypto.randomBytes(32), token, 'USR-1', at + 1), null);
  const sig = token.split('.')[1];
  const forged = Buffer.from(JSON.stringify({ u: 'USR-1', s: ['center', 'left', 'right'], t: at })).toString('base64url');
  assert.equal(readChallenge(KEY, `${forged}.${sig}`, 'USR-1', at + 1), null);
});

const media = (kind: KycMediaKind, createdAt: number, challenge: string | null): StoredMedia => ({
  id: `M-${kind}`, userId: 'USR-1', kind, width: 1280, height: 806, bytes: 100, challenge, createdAt, submittedAt: null,
});

test('a check needs the ID photos and all three selfie frames, from one challenge, in order', () => {
  const challenge = 'center,left,right|1000';
  const full = [
    media('id_front', 1, null),
    media('id_back', 2, null),
    media('selfie', 10, challenge),
    media('selfie_left', 11, challenge),
    media('selfie_right', 12, challenge),
  ];
  assert.deepEqual(checkStagedSet(full, 'nin'), { ok: true, steps: ['center', 'left', 'right'] });
  assert.equal(checkStagedSet(full.filter((m) => m.kind !== 'id_back'), 'passport').ok, true);
  assert.match((checkStagedSet(full.filter((m) => m.kind !== 'id_back'), 'nin') as { error: string }).error, /back/);
  assert.match((checkStagedSet(full.filter((m) => m.kind !== 'selfie_right'), 'nin') as { error: string }).error, /selfie/);
  const mixed = full.map((m) => (m.kind === 'selfie_left' ? { ...m, challenge: 'center,right,left|2000' } : m));
  assert.match((checkStagedSet(mixed, 'nin') as { error: string }).error, /interrupted/);
  const swapped = full.map((m) => (m.kind === 'selfie_left' ? { ...m, createdAt: 13 } : m));
  assert.match((checkStagedSet(swapped, 'nin') as { error: string }).error, /order/);
});

test('staged photos replace earlier ones, are read back decrypted, and old ones are purged', async () => {
  const store = sqliteStore();
  const jpeg = fakeJpeg(1280, 806);
  const now = 10 * 24 * 60 * 60_000 + 5 * REJECTED_TTL_MS;
  const first = await stageImage(store, KEY, { userId: 'USR-1', kind: 'id_front', jpeg, width: 1280, height: 806 }, now);
  const second = await stageImage(store, KEY, { userId: 'USR-1', kind: 'id_front', jpeg, width: 1280, height: 806 }, now + 1);
  assert.deepEqual((await listStagedMedia(store, 'USR-1')).map((m) => m.id), [second.id]);
  assert.equal(await readMedia(store, KEY, 'USR-1', first.id), null);
  assert.deepEqual((await readMedia(store, KEY, 'USR-1', second.id))?.jpeg, jpeg);
  assert.equal(await readMedia(store, KEY, 'USR-2', second.id), null);

  // An old staged photo nobody submitted goes after a day.
  await stageImage(store, KEY, { userId: 'USR-2', kind: 'id_front', jpeg, width: 1280, height: 806 }, now - STAGED_TTL_MS - 1);
  // A declined check's photos go 30 days after the decision; an approved check's stay.
  const check = (userId: string, status: string, reviewedAt: number) =>
    store.query(
      `INSERT INTO id_checks (user_id, status, document_type, id_reference, full_name, date_of_birth, nationality, address, city, phone, submitted_at, reviewed_at, reviewed_by)
       VALUES ($1, $2, 'nin', 'NIN', 'Name', '', '', '', '', '', 500, $3, 'ADMIN')`,
      [userId, status, reviewedAt],
    );
  for (const user of ['USR-OK', 'USR-NO', 'USR-NEW']) {
    await stageImage(store, KEY, { userId: user, kind: 'id_front', jpeg, width: 1280, height: 806 }, 400);
    await attachStagedMedia(store, user, 500);
  }
  await check('USR-OK', 'verified', 600);
  await check('USR-NO', 'rejected', 600);
  await check('USR-NEW', 'rejected', now - 1000);
  await stageImage(store, KEY, { userId: 'USR-GONE', kind: 'id_front', jpeg, width: 1280, height: 806 }, 400);
  await attachStagedMedia(store, 'USR-GONE', 500);

  await purgeKycMedia(store, now);
  const left = (await store.query(`SELECT user_id FROM kyc_media ORDER BY user_id`)).rows.map((r) => r.user_id);
  assert.deepEqual(left, ['USR-1', 'USR-NEW', 'USR-OK']);
});

test('Didit stays off until all its settings are present', () => {
  assert.equal(diditConfig({}), null);
  assert.equal(diditConfig({ KYC_PROVIDER: 'didit', DIDIT_API_KEY: 'k', DIDIT_WORKFLOW_ID: 'w' }), null);
  assert.deepEqual(diditConfig({ KYC_PROVIDER: 'didit', DIDIT_API_KEY: 'k', DIDIT_WORKFLOW_ID: 'w', DIDIT_WEBHOOK_SECRET: 's' }), {
    apiKey: 'k', workflowId: 'w', webhookSecret: 's', autoDecide: false,
  });
});

test('a Didit session sends only the account id and only redirects to Didit', async () => {
  const config = { apiKey: 'k', workflowId: 'w', webhookSecret: 's', autoDecide: false };
  let sent: Record<string, unknown> = {};
  const fake = (url: string) =>
    (async (_: unknown, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ session_id: 'S1', url }), { status: 201 });
    }) as typeof fetch;
  const made = await createDiditSession(config, 'USR-1', 'https://anbarrpay.com/?kyc=done', fake('https://verify.didit.me/session/abc'));
  assert.deepEqual(made, { sessionId: 'S1', url: 'https://verify.didit.me/session/abc' });
  assert.deepEqual(sent, { workflow_id: 'w', vendor_data: 'USR-1', callback: 'https://anbarrpay.com/?kyc=done' });
  await assert.rejects(createDiditSession(config, 'USR-1', 'x', fake('https://evil.example/didit.me/')));
});

test('Didit webhooks need a fresh, valid signature over the sorted body', () => {
  const body = { webhook_type: 'status.updated', status: 'Approved', session_id: 'S1', b: { z: 1, a: 'Ñ' } };
  assert.equal(canonicalBody(body), '{"b":{"a":"Ñ","z":1},"session_id":"S1","status":"Approved","webhook_type":"status.updated"}');
  const signature = signDiditBody('secret', body);
  const now = 1_800_000_000;
  assert.equal(verifyDiditSignature('secret', body, { signature, timestamp: String(now) }, now + 10), true);
  assert.equal(verifyDiditSignature('secret', body, { signature, timestamp: String(now) }, now + 400), false);
  assert.equal(verifyDiditSignature('other', body, { signature, timestamp: String(now) }, now), false);
  assert.equal(verifyDiditSignature('secret', { ...body, status: 'Declined' }, { signature, timestamp: String(now) }, now), false);
  assert.equal(verifyDiditSignature('secret', body, { timestamp: String(now) }, now), false);
});

test('a Didit approval decides alone only when the card matches what the customer typed', () => {
  const expected = { idReference: 'AB12-3456', fullLegalName: 'Aminata Kamara', dateOfBirth: '1994-03-02' };
  const decision = (over: Record<string, unknown> = {}) => ({
    id_verifications: [{ status: 'Approved', document_number: 'AB123456', first_name: 'AMINATA', last_name: 'KAMARA', date_of_birth: '1994-03-02', ...over }],
    liveness_checks: [{ status: 'Approved', score: 98 }],
    face_matches: [{ status: 'Approved', score: 91.5 }],
  });
  assert.equal(evaluateDecision('Approved', decision(), expected).verdict, 'approve');
  const wrongNumber = evaluateDecision('Approved', decision({ document_number: 'ZZ999999' }), expected);
  assert.equal(wrongNumber.verdict, 'review');
  assert.equal(wrongNumber.summary.idNumberMatches, false);
  assert.equal(evaluateDecision('Approved', decision({ date_of_birth: '1990-01-01' }), expected).verdict, 'review');
  assert.equal(evaluateDecision('In Review', decision(), expected).verdict, 'review');
  assert.equal(evaluateDecision('Not Started', {}, expected).verdict, null);
  const declined = evaluateDecision('Declined', { liveness_checks: [{ status: 'Declined' }] }, expected);
  assert.equal(declined.verdict, 'decline');
  assert.match(customerDeclineReason(declined.summary), /live check/);
  assert.doesNotMatch(customerDeclineReason(declined.summary), /score|Didit/i);
});

function frame(width: number, height: number, paint: (x: number, y: number) => number) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const v = paint(x, y);
      const i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  return { data, width, height };
}

test('photo checks catch dark, blurry and glaring shots before they are sent', () => {
  const sharp = frame(120, 80, (x, y) => ((Math.floor(x / 3) + Math.floor(y / 3)) % 2 ? 190 : 70));
  assert.equal(judgePhoto('id', measureFrame(sharp)).ok, true);
  assert.equal(judgePhoto('id', measureFrame(frame(120, 80, () => 20))).problem, 'dark');
  assert.equal(judgePhoto('id', measureFrame(frame(120, 80, () => 130))).problem, 'blur');
  const glare = frame(120, 80, (x, y) => (x > 90 && y > 50 ? 255 : (Math.floor(x / 3) + Math.floor(y / 3)) % 2 ? 180 : 60));
  assert.equal(judgePhoto('id', measureFrame(glare)).problem, 'glare');
  assert.equal(judgePhoto('selfie', measureFrame(glare)).problem, undefined);
});
