import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { androidOriginFor, isAllowedPasskeyOrigin } from '../server/passkeyOrigin';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

// Plays the phone's fingerprint sensor: a real P-256 key, signing exactly what a browser's
// WebAuthn call would, so the server's checks run as they do for a customer.
const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

function authenticator(rpId: string) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const credentialId = b64u(crypto.randomBytes(16));
  const rpHash = crypto.createHash('sha256').update(rpId).digest();
  const authData = (flags: number, counter: number) => {
    const c = Buffer.alloc(4);
    c.writeUInt32BE(counter);
    return Buffer.concat([rpHash, Buffer.from([flags]), c]);
  };
  return {
    credentialId,
    publicKeySpki: b64u(publicKey.export({ format: 'der', type: 'spki' })),
    create(challenge: string, origin: string) {
      return {
        clientDataJSON: b64u(JSON.stringify({ type: 'webauthn.create', challenge, origin })),
        authenticatorData: b64u(authData(0x45, 0)),
      };
    },
    get(challenge: string, origin: string, counter: number, signer = privateKey) {
      const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin }));
      const data = authData(0x05, counter);
      const signature = crypto.sign('sha256', Buffer.concat([data, crypto.createHash('sha256').update(clientData).digest()]), signer);
      return { clientDataJSON: b64u(clientData), authenticatorData: b64u(data), signature: b64u(signature) };
    },
  };
}

test('fingerprint unlock: register this phone, then sign in with it; replays and other keys are refused', async () => {
  const { app, close } = await createServerApp({
    db: new MemoryAnbarrDatabase().asAnbarrDatabase(),
    isProd: false,
    attachVite: false,
    disableWorker: true,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const origin = `http://127.0.0.1:${port}`;
  let ip = 1;
  const call = async (path: string, body?: unknown, token?: string) => {
    const res = await fetch(origin + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': `198.51.100.${ip++}`,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  try {
    const reg = await call('/api/auth/register', {
      name: 'Fatmata Sesay', handle: 'fatmata_s', email: 'fatmata@example.com',
      phone: '076 555 123', role: 'buyer', password: 'GoodPassword1',
    });
    assert.equal(reg.status, 201, JSON.stringify(reg.body));
    const token = reg.body.token as string;
    const phone = authenticator('127.0.0.1');

    // Adding a fingerprint needs a signed-in account.
    assert.equal((await call('/api/auth/biometric/register/options', {})).status, 401);

    const regOpts = await call('/api/auth/biometric/register/options', {}, token);
    assert.equal(regOpts.status, 200);
    assert.equal(regOpts.body.options.authenticatorSelection.userVerification, 'required');
    const enrolled = await call('/api/auth/biometric/register/verify', {
      challengeId: regOpts.body.challengeId,
      credentialId: phone.credentialId,
      publicKeySpki: phone.publicKeySpki,
      algorithm: -7,
      deviceLabel: 'Android Fingerprint',
      ...phone.create(regOpts.body.challenge ?? regOpts.body.options.challenge, origin),
    }, token);
    assert.equal(enrolled.status, 200, JSON.stringify(enrolled.body));
    assert.equal(enrolled.body.snapshot.user.biometricsEnabled, true);
    assert.equal(enrolled.body.snapshot.user.biometricDevices.length, 1);

    // Unlock: the phone signs the server's fresh challenge.
    const loginOpts = await call('/api/auth/biometric/login/options', { identifier: 'fatmata@example.com' });
    assert.equal(loginOpts.status, 200);
    const assertion = { challengeId: loginOpts.body.challengeId, credentialId: phone.credentialId, ...phone.get(loginOpts.body.options.challenge, origin, 1) };
    const unlocked = await call('/api/auth/biometric/login/verify', assertion);
    assert.equal(unlocked.status, 200, JSON.stringify(unlocked.body));
    assert.equal((await call('/api/me', undefined, unlocked.body.token)).status, 200);

    // The same answer cannot be used twice.
    assert.equal((await call('/api/auth/biometric/login/verify', assertion)).status, 400);

    // A copied old signature (counter not moving forward) is refused.
    const again = await call('/api/auth/biometric/login/options', { identifier: 'fatmata@example.com' });
    const stale = await call('/api/auth/biometric/login/verify', { challengeId: again.body.challengeId, credentialId: phone.credentialId, ...phone.get(again.body.options.challenge, origin, 1) });
    assert.equal(stale.status, 401);

    // Another device's key, claiming this phone's credential, is refused.
    const other = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    const third = await call('/api/auth/biometric/login/options', { identifier: 'fatmata@example.com' });
    const forged = await call('/api/auth/biometric/login/verify', { challengeId: third.body.challengeId, credentialId: phone.credentialId, ...phone.get(third.body.options.challenge, origin, 5, other) });
    assert.equal(forged.status, 401);

    // A page on another site cannot use it.
    const fourth = await call('/api/auth/biometric/login/options', { identifier: 'fatmata@example.com' });
    const elsewhere = await call('/api/auth/biometric/login/verify', { challengeId: fourth.body.challengeId, credentialId: phone.credentialId, ...phone.get(fourth.body.options.challenge, 'https://anbarr-pay.example.net', 6) });
    assert.equal(elsewhere.status, 401);

    // Removing the phone turns fingerprint unlock off.
    const res = await fetch(`${origin}/api/auth/biometric/${encodeURIComponent(phone.credentialId)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    const removed = (await res.json()) as Record<string, any>;
    assert.equal(removed.snapshot.user.biometricsEnabled, false);
    assert.equal((await call('/api/auth/biometric/login/options', { identifier: 'fatmata@example.com' })).status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    close();
  }
});

test('fingerprint inside our Android app: Android names the app instead of a web address, and only ours counts', async () => {
  // Every certificate our website lists for Android has to be accepted.
  const links = JSON.parse(fs.readFileSync('public/.well-known/assetlinks.json', 'utf8')) as Array<{ target: { sha256_cert_fingerprints?: string[] } }>;
  const listed = links.flatMap((l) => l.target.sha256_cert_fingerprints ?? []).map(androidOriginFor);
  assert.ok(listed.length > 0);
  for (const origin of listed) {
    assert.match(origin, /^android:apk-key-hash:[A-Za-z0-9_-]{43}$/);
    assert.equal(isAllowedPasskeyOrigin(origin, 'anbarrpay.com'), true);
    assert.equal(isAllowedPasskeyOrigin(origin, 'other-site.example'), false);
  }
  const ours = listed[0];
  const someoneElse = androidOriginFor(crypto.randomBytes(32).toString('hex'));
  assert.equal(isAllowedPasskeyOrigin(someoneElse, 'anbarrpay.com'), false);
  assert.equal(isAllowedPasskeyOrigin('https://anbarrpay.com', 'anbarrpay.com'), true);

  const { app, close } = await createServerApp({
    db: new MemoryAnbarrDatabase().asAnbarrDatabase(), isProd: false, attachVite: false, disableWorker: true,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  let ip = 60;
  const call = async (path: string, body: unknown, token?: string) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', 'X-Forwarded-For': `198.51.100.${ip++}`, 'X-Forwarded-Host': 'anbarrpay.com',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  try {
    const reg = await call('/api/auth/register', {
      name: 'Ibrahim Koroma', handle: 'ibrahim_k', email: 'ibrahim@example.com', phone: '076 555 321', role: 'buyer', password: 'GoodPassword1',
    });
    const token = reg.body.token as string;
    const phone = authenticator('anbarrpay.com');
    const enrol = async (origin: string) => {
      const opts = await call('/api/auth/biometric/register/options', {}, token);
      assert.equal(opts.body.options.rp.id, 'anbarrpay.com');
      return call('/api/auth/biometric/register/verify', {
        challengeId: opts.body.challengeId, credentialId: phone.credentialId, publicKeySpki: phone.publicKeySpki,
        algorithm: -7, deviceLabel: 'Tecno Spark', ...phone.create(opts.body.options.challenge, origin),
      }, token);
    };
    const refused = await enrol(someoneElse);
    assert.equal(refused.status, 400);
    assert.doesNotMatch(refused.body.error, /webauthn|origin|passkey|challenge/i, 'people read plain words');
    assert.equal((await enrol(ours)).status, 200);

    const signIn = async (origin: string, counter: number) => {
      const opts = await call('/api/auth/biometric/login/options', { identifier: '@ibrahim_k' });
      assert.deepEqual(opts.body.options.allowCredentials[0].transports, ['internal']);
      return call('/api/auth/biometric/login/verify', {
        challengeId: opts.body.challengeId, credentialId: phone.credentialId, ...phone.get(opts.body.options.challenge, origin, counter),
      });
    };
    assert.equal((await signIn(someoneElse, 1)).status, 401);
    const unlocked = await signIn(ours, 2);
    assert.equal(unlocked.status, 200, JSON.stringify(unlocked.body));
    assert.equal(unlocked.body.snapshot.user.handle, '@ibrahim_k');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    close();
  }
});
