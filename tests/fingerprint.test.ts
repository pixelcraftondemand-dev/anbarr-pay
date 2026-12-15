import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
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
