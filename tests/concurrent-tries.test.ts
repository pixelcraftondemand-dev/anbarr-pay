import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { hashSha256 } from '../server/security';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

const PIN = '492716';
const WRONG_PIN = '135792';

/** Each request comes from its own address, as an attacker spreading guesses would send them. */
let nextIp = 1;
const freshIp = () => `198.51.100.${(nextIp++ % 250) + 1}`;

/**
 * The test store answers at once, which hides races a real database shows. Every call here
 * waits a moment first, as a round trip to Postgres would, so requests sent together overlap.
 */
function withRoundTrips<T extends object>(target: T): T {
  return new Proxy(target, {
    get(obj, prop) {
      const value = Reflect.get(obj, prop, obj);
      if (typeof value !== 'function') return value;
      return async (...args: unknown[]) => {
        await new Promise((resolve) => setTimeout(resolve, 2));
        return value.apply(obj, args);
      };
    },
  });
}

async function startTestApp() {
  const store = new MemoryAnbarrDatabase();
  const db = store.asAnbarrDatabase();
  const { app, close } = await createServerApp({
    db: withRoundTrips(db), isProd: false, attachVite: false, disableWorker: true, mobileMoneyRail: null,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const call = async (path: string, body: unknown, token?: string) => {
    const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': freshIp(),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: (await res.json().catch(() => ({}))) as any };
  };
  const stop = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    close();
  };
  return { store, db, call, stop };
}

const count = (statuses: number[], status: number) => statuses.filter((s) => s === status).length;

test('Wrong PINs sent all at once each count, so the lock still comes after five', async () => {
  const { db, call, stop } = await startTestApp();
  try {
    const reg = await call('/api/auth/register', {
      name: 'Aminata Kargbo', handle: 'aminata', email: 'aminata@example.com', phone: '+23276111111',
      role: 'buyer', password: 'StrongPassword123!',
    });
    assert.equal(reg.status, 201, JSON.stringify(reg.data));
    assert.equal((await call('/api/auth/pin', { pin: PIN }, reg.data.token)).status, 200);
    const id = reg.data.snapshot.user.id as string;

    const results = await Promise.all(
      Array.from({ length: 15 }, () => call('/api/auth/login-pin', { identifier: 'aminata', pin: WRONG_PIN })),
    );
    const statuses = results.map((r) => r.status);
    assert.equal(count(statuses, 401), 4, `statuses: ${statuses.join(',')}`);
    assert.equal(count(statuses, 423), 11, `statuses: ${statuses.join(',')}`);

    const user = (await db.getUserById(id))!;
    assert.equal(user.totalFailedPinAttempts, 5);
    assert.ok(user.pinLockedUntil && user.pinLockedUntil > Date.now());

    // While locked, even the right PIN does not sign in.
    assert.equal((await call('/api/auth/login-pin', { identifier: 'aminata', pin: PIN })).status, 423);
  } finally {
    await stop();
  }
});

test('A PIN check leaves passkeys and other account details as they are now', async () => {
  const { db, call, stop } = await startTestApp();
  try {
    const reg = await call('/api/auth/register', {
      name: 'Brima Sesay', handle: 'brima', email: 'brima@example.com', phone: '+23276222222',
      role: 'buyer', password: 'StrongPassword123!',
    });
    assert.equal(reg.status, 201, JSON.stringify(reg.data));
    assert.equal((await call('/api/auth/pin', { pin: PIN }, reg.data.token)).status, 200);
    const id = reg.data.snapshot.user.id as string;

    // An older copy of the account, read before the name changed.
    const stale = (await db.getUserById(id))!;
    await db.updateUserSecurityState({ ...stale, name: 'Brima Sesay Jr' });
    await db.updatePinLockoutState({ ...stale, failedPinAttempts: 2 });

    const now = (await db.getUserById(id))!;
    assert.equal(now.name, 'Brima Sesay Jr');
    assert.equal(now.failedPinAttempts, 2);
  } finally {
    await stop();
  }
});

test('Wrong codes sent all at once each count, and the code stops working after five', async () => {
  const { call, stop } = await startTestApp();
  try {
    const start = await call('/api/auth/otp/start', { contact: 'mariama@example.com' });
    assert.equal(start.status, 200, JSON.stringify(start.data));
    const code = start.data.sandboxCode as string;
    assert.match(code, /^\d{6}$/);
    const wrong = code === '111111' ? '222222' : '111111';

    const results = await Promise.all(
      Array.from({ length: 12 }, () => call('/api/auth/otp/verify', { contact: 'mariama@example.com', code: wrong })),
    );
    const statuses = results.map((r) => r.status);
    assert.equal(count(statuses, 401), 5, `statuses: ${statuses.join(',')}`);
    assert.equal(count(statuses, 200), 0);

    // The right code no longer works: the tries are used up.
    const late = await call('/api/auth/otp/verify', { contact: 'mariama@example.com', code });
    assert.notEqual(late.status, 200);
  } finally {
    await stop();
  }
});

test('The same right code sent four times at once works only once', async () => {
  const { call, stop } = await startTestApp();
  try {
    const start = await call('/api/auth/otp/start', { contact: 'fatmata@example.com' });
    assert.equal(start.status, 200, JSON.stringify(start.data));
    const code = start.data.sandboxCode as string;

    const results = await Promise.all(
      Array.from({ length: 4 }, () => call('/api/auth/otp/verify', { contact: 'fatmata@example.com', code })),
    );
    const statuses = results.map((r) => r.status);
    assert.equal(count(statuses, 200), 1, `statuses: ${statuses.join(',')}`);
  } finally {
    await stop();
  }
});

test('Wrong codes on a shop\'s embedded checkout sent all at once each count', async () => {
  const { store, db, call, stop } = await startTestApp();
  const KEY_SECRET = 'sk_anbarr_' + 'c'.repeat(48);
  const SHOP = 'https://www.shop.example';
  try {
    const shop = await call('/api/auth/register', {
      name: 'Test shop', handle: 'race_shop', email: 'race_shop@example.com', phone: '076400011',
      role: 'merchant', password: 'GoodPassword1',
    });
    assert.equal(shop.status, 201, JSON.stringify(shop.data));
    const buyer = await call('/api/auth/register', {
      name: 'Test buyer', handle: 'race_buyer', email: 'race_buyer@example.com', phone: '076400012',
      role: 'buyer', password: 'GoodPassword1',
    });
    assert.equal(buyer.status, 201, JSON.stringify(buyer.data));
    await store.insertMerchantKey({
      id: 'KEY-RACE', ownerId: shop.data.snapshot.user.id, label: 'Shop', publicKey: 'pk_anbarr_race',
      secretKeyHash: hashSha256(KEY_SECRET), secretKeyPrefix: KEY_SECRET.slice(0, 16), webhookSecret: 'whsec_test',
      allowedOrigins: [SHOP], webhookUrl: 'sandbox://inbox', active: true, createdAt: new Date().toISOString(),
    });
    const session = await call('/api/v1/checkout/sessions', { amount: 10, title: 'Order', embedOrigin: SHOP, escrow: true }, KEY_SECRET);
    assert.equal(session.status, 201, JSON.stringify(session.data));
    const sessionId = String(session.data.id ?? session.data.session?.id);
    const started = await call(`/api/embed/sessions/${sessionId}/identify`, { identifier: 'race_buyer@example.com' });
    assert.equal(started.status, 200, JSON.stringify(started.data));
    const challengeId = started.data.challengeId as string;

    const results = await Promise.all(
      Array.from({ length: 10 }, () => call(`/api/embed/sessions/${sessionId}/verify`, { challengeId, code: '000000' })),
    );
    const statuses = results.map((r) => r.status);
    assert.equal(count(statuses, 401), 4, `statuses: ${statuses.join(',')}`);
    assert.equal(count(statuses, 429), 6, `statuses: ${statuses.join(',')}`);
    assert.equal((await db.getEmbedChallenge(challengeId))!.attempts, 5);
  } finally {
    await stop();
  }
});
