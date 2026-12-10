import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { accountPhone } from '../server/mobileMoney';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

async function startServer(isProd = false) {
  const { app, close } = await createServerApp({
    db: new MemoryAnbarrDatabase().asAnbarrDatabase(),
    isProd,
    attachVite: false,
    disableWorker: true,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  let caller = 1;
  return {
    async call(path: string, body?: unknown, token?: string) {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `203.0.113.${caller++}`,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, body: (await res.json()) as Record<string, any> };
    },
    async stop() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      close();
    },
  };
}

const account = (over: Record<string, string> = {}) => ({
  name: 'Mariama Kamara',
  handle: 'mariama_kamara',
  email: 'mariama@example.com',
  phone: '076 123 456',
  role: 'buyer',
  password: 'GoodPassword1',
  ...over,
});

test('account phone numbers: local spellings agree, foreign ones need a plus', () => {
  for (const raw of ['076 123 456', '76123456', '+232 76 123456', '23276123456']) {
    assert.equal(accountPhone(raw), '+23276123456');
  }
  assert.equal(accountPhone('+44 7700 900123'), '+447700900123');
  assert.equal(accountPhone('07700900123'), null);
  assert.equal(accountPhone('+232 76 12'), null);
});

test('one password signs in by phone, email or @name, and a phone belongs to one account', async () => {
  const srv = await startServer();
  try {
    assert.equal((await srv.call('/api/auth/register', account())).status, 201);

    for (const identifier of ['076123456', '+23276123456', 'Mariama@example.com', '@mariama_kamara']) {
      const res = await srv.call('/api/auth/login', { identifier, password: 'GoodPassword1' });
      assert.equal(res.status, 200, identifier);
      assert.equal(res.body.snapshot.user.handle, '@mariama_kamara');
    }
    assert.equal((await srv.call('/api/auth/login', { identifier: '076123456', password: 'wrong-one' })).status, 401);

    const samePhone = account({ handle: 'someone', email: 'other@example.com', phone: '+232 76 123456' });
    assert.equal((await srv.call('/api/auth/register', samePhone)).status, 409);
    const badPhone = account({ handle: 'someone', email: 'other@example.com', phone: '12' });
    assert.equal((await srv.call('/api/auth/register', badPhone)).status, 400);
  } finally {
    await srv.stop();
  }
});

test('a password reset by code replaces the password, PIN and every old session', async () => {
  const srv = await startServer();
  try {
    const first = await srv.call('/api/auth/register', account());
    const oldToken = first.body.token as string;
    assert.equal((await srv.call('/api/auth/pin', { pin: '2846' }, oldToken)).status, 200);

    const sent = await srv.call('/api/auth/otp/start', { contact: 'mariama@example.com' });
    const code = sent.body.sandboxCode as string;
    const wrong = code === '111111' ? '222222' : '111111';
    const contact = 'mariama@example.com';
    const password = 'BrandNewPass2';
    assert.equal((await srv.call('/api/auth/password-reset', { contact, code: wrong, password })).status, 401);
    assert.equal((await srv.call('/api/auth/password-reset', { contact, code, password: 'short' })).status, 400);

    const reset = await srv.call('/api/auth/password-reset', { contact, code, password });
    assert.equal(reset.status, 200);
    assert.equal(reset.body.snapshot.user.hasPin, false);
    assert.equal((await srv.call('/api/auth/password-reset', { contact, code, password })).status, 400, 'code is single use');

    assert.equal((await srv.call('/api/auth/verify-pin', { pin: '2846' }, oldToken)).status, 401);
    assert.equal((await srv.call('/api/auth/login', { identifier: contact, password: 'GoodPassword1' })).status, 401);
    assert.equal((await srv.call('/api/auth/login', { identifier: contact, password })).status, 200);
  } finally {
    await srv.stop();
  }
});

test('a live site offers only the codes it can send, and demands them once it can', async () => {
  const names = ['OTP_DELIVERY_WEBHOOK_URL', 'RESEND_API_KEY', 'OTP_FROM_EMAIL'] as const;
  const saved = names.map((n) => process.env[n]);
  names.forEach((n) => delete process.env[n]);
  const srv = await startServer(true);
  try {
    const before = await srv.call('/api/auth/options');
    assert.deepEqual(before.body.codes, { email: false, phone: false });
    assert.equal(before.body.google, false);
    assert.equal((await srv.call('/api/auth/register', account())).status, 201);

    process.env.RESEND_API_KEY = 'test-key';
    process.env.OTP_FROM_EMAIL = 'login@example.com';
    assert.deepEqual((await srv.call('/api/auth/options')).body.codes, { email: true, phone: false });
    const unproven = account({ handle: 'someone', email: 'other@example.com', phone: '077123456' });
    assert.equal((await srv.call('/api/auth/register', unproven)).status, 403);
  } finally {
    names.forEach((n, i) => (saved[i] === undefined ? delete process.env[n] : (process.env[n] = saved[i])));
    await srv.stop();
  }
});
