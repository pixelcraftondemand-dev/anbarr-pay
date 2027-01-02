import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test, { mock } from 'node:test';
import { hashSha256 } from '../server/security';
import { startPracticeApp, type PracticeApp } from './helpers/practiceApp';

/** PINs and codes: every try counts, one after the other, also when many arrive in the same moment. */

const PIN = '492716';
const SHOP = 'https://www.shop.example';
const KEY_SECRET = 'sk_anbarr_' + 'f'.repeat(48);

const start = async (t: { after: (fn: () => Promise<void>) => void }): Promise<PracticeApp> => {
  const app = await startPracticeApp();
  t.after(() => app.stop());
  return app;
};
/** Reading takes a moment, as it does over a real connection: what arrives together is then read together. */
const readSlowly = (app: PracticeApp, ...names: Array<'getUserByEmailOrHandle' | 'getPinResetOtp' | 'getEmbedChallenge'>) => {
  for (const name of names) {
    const read = (app.db[name] as (...args: unknown[]) => Promise<unknown>).bind(app.db);
    (app.db as unknown as Record<string, unknown>)[name] = async (...args: unknown[]) => {
      const found = await read(...args);
      await new Promise((r) => setTimeout(r, 30));
      return found;
    };
  }
};
const allAtOnce = <T,>(n: number, fn: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));

test('wrong PINs that arrive together are counted one by one', async (t) => {
  const app = await start(t);
  const isatu = await app.person('isatu_k');
  readSlowly(app, 'getUserByEmailOrHandle');
  const signIn = (pin: string) => app.post('/api/auth/login-pin', null, { identifier: '@isatu_k', pin });

  const answers = (await allAtOnce(18, (i) => signIn(String(600_000 + i)))).map((a) => a.body.code);
  assert.equal(answers.filter((c) => c === 'wrong_pin').length, 4, 'four are wrong, and the fifth starts a wait');
  assert.equal(answers.filter((c) => c === 'pin_wait').length, 14, 'nothing after that is looked at');
  assert.equal((await signIn(PIN)).body.code, 'pin_wait', 'the right PIN waits too');

  await app.change(isatu, { pinLockedUntil: Date.now() - 1 });
  assert.equal((await signIn(PIN)).status, 200);
  const after = (await app.db.getUserById(isatu.id))!;
  assert.equal(after.totalFailedPinAttempts, 0, 'the right PIN clears the count');
  assert.equal(after.pinLockoutTier, 0);
});

test('the right PIN works when several parts of the app ask at the same moment', async (t) => {
  const app = await start(t);
  const isatu = await app.person('isatu_k');
  const answers = await allAtOnce(6, () => app.post('/api/auth/verify-pin', isatu, { pin: PIN }));
  assert.deepEqual(answers.map((a) => a.status), [200, 200, 200, 200, 200, 200]);
});

test('a code sent to an email can be tried five times, however fast', async (t) => {
  const app = await start(t);
  readSlowly(app, 'getPinResetOtp');
  const contact = 'mariama@example.com';
  const sent = (await app.post('/api/auth/otp/start', null, { contact })).body.sandboxCode as string;
  const tryCode = (code: string) => app.post('/api/auth/otp/verify', null, { contact, code });
  const wrong = (i: number) => String(((Number(sent) - 100_000 + i + 1) % 900_000) + 100_000);

  const answers = (await allAtOnce(18, (i) => tryCode(wrong(i)))).map((a) => a.status);
  assert.equal(answers.filter((s) => s === 401).length, 5);
  assert.notEqual((await tryCode(sent)).status, 200, 'the code is used up');

  const second = (await app.post('/api/auth/otp/start', null, { contact })).body.sandboxCode as string;
  assert.equal((await tryCode(second)).status, 200, 'a new code works');
});

test('a code sent to a new PIN’s owner can be tried five times, however fast', async (t) => {
  const app = await start(t);
  await app.person('isatu_k');
  readSlowly(app, 'getPinResetOtp');
  const identifier = '@isatu_k';
  const sent = (await app.post('/api/auth/pin-reset/request-otp', null, { identifier })).body.sandboxCode as string;
  assert.match(sent, /^\d{6}$/);
  const tryCode = (otp: string) => app.post('/api/auth/pin-reset/verify', null, { identifier, otp, password: 'GoodPassword1!' });
  const answers = (await allAtOnce(18, (i) => tryCode(String(((Number(sent) - 100_000 + i + 1) % 900_000) + 100_000)))).map((a) => a.status);
  assert.equal(answers.filter((s) => s === 401).length, 5);
  assert.notEqual((await tryCode(sent)).status, 200);
});

test('a code inside a shop’s page can be tried five times, however fast', async (t) => {
  // Every code is 123456, so the test can type it. Other random numbers stay random.
  const realRandomInt = crypto.randomInt.bind(crypto) as (...args: unknown[]) => number;
  mock.method(crypto, 'randomInt', (...args: unknown[]) => (args[0] === 100_000 && args[1] === 1_000_000 ? 123456 : realRandomInt(...args)));
  t.after(async () => mock.restoreAll());
  const app = await start(t);
  const shop = await app.person('abu_shop', { role: 'merchant' });
  await app.person('isatu_k', { balance: 100 });
  await app.db.insertMerchantKey({
    id: 'KEY-TRIES', ownerId: shop.id, label: 'Shop', publicKey: 'pk_anbarr_tries',
    secretKeyHash: hashSha256(KEY_SECRET), secretKeyPrefix: KEY_SECRET.slice(0, 16), webhookSecret: 'whsec_test',
    allowedOrigins: [SHOP], webhookUrl: 'sandbox://inbox', active: true, createdAt: new Date().toISOString(),
  });
  const made = await app.post('/api/v1/checkout/sessions', null, { amount: 20, title: 'Order 7', embedOrigin: SHOP }, { Authorization: `Bearer ${KEY_SECRET}` });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const page = `/api/embed/sessions/${made.body.id ?? made.body.session.id}`;
  const asked = await app.post(`${page}/identify`, null, { identifier: 'isatu_k@example.com' });
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  readSlowly(app, 'getEmbedChallenge');
  const tryCode = (code: string) => app.post(`${page}/verify`, null, { challengeId: asked.body.challengeId, code });

  const answers = (await allAtOnce(18, (i) => tryCode(String(200_000 + i)))).map((a) => a.body.error as string);
  assert.equal(answers.filter((e) => /is not right/.test(e)).length, 4);
  assert.equal(answers.filter((e) => /Too many wrong codes/.test(e)).length, 14);
  assert.equal((await tryCode('123456')).status, 429);
});
