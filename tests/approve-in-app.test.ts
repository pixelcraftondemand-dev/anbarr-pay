import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { hashSha256 } from '../server/security';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

/**
 * A shop buyer pays without signing in on the checkout page: they type their phone number, the
 * payment shows up in their Anbarr Pay app, and they approve it there with their PIN.
 */

const SECRET = 'sk_anbarr_' + 'c'.repeat(48);
const PIN = '482916';

async function start() {
  const memDb = new MemoryAnbarrDatabase();
  const { app, close } = await createServerApp({
    db: memDb.asAnbarrDatabase(),
    isProd: false,
    attachVite: false,
    disableWorker: true,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const call = async (method: string, path: string, token: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'Idempotency-Key': `k-${Math.random().toString(36).slice(2, 14)}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };

  let n = 0;
  const register = async (role: 'buyer' | 'merchant') => {
    n += 1;
    const handle = `ap${role}${n}`;
    const phone = `+2327655500${n}`;
    const res = await call('POST', '/api/auth/register', '', {
      name: `User ${handle}`, handle, email: `${handle}@example.com`, phone, role, password: 'StrongPassword123!',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    await call('PATCH', '/api/me/kyc', res.body.token, { phone, idReference: `NIN-AP${n}-00${n}` });
    assert.equal((await call('POST', '/api/auth/pin', res.body.token, { pin: PIN })).status, 200);
    return { token: res.body.token as string, userId: res.body.snapshot.user.id as string, phone };
  };

  const merchant = await register('merchant');
  const buyer = await register('buyer');
  await memDb.insertMerchantKey({
    id: 'KEY-ABU', ownerId: merchant.userId, label: 'ABU', publicKey: 'pk_anbarr_abu2',
    secretKeyHash: hashSha256(SECRET), secretKeyPrefix: SECRET.slice(0, 16), webhookSecret: 'whsec_test',
    allowedOrigins: ['https://www.abumarketplace.shop'], active: true, createdAt: new Date().toISOString(),
  });
  await memDb.runInTransaction(async () => {
    const u = (await memDb.getUserById(buyer.userId))!;
    await memDb.updateUser({ ...u, balance: 1000 });
  });

  const newCheckout = async (amount: number) => {
    const res = await call('POST', '/api/v1/checkout/sessions', SECRET, {
      amount, title: 'ABU Marketplace order ABU-SL-7', reference: 'ord-7',
      successUrl: 'https://www.abumarketplace.shop/order/ord-7', expiresInMinutes: 60,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.session.id as string;
  };

  return {
    memDb, merchant, buyer, call, newCheckout,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      close();
    },
  };
}

test('a buyer sends the checkout to their app by phone number and approves it there with their PIN', async () => {
  const app = await start();
  try {
    const id = await app.newCheckout(150);
    // Typed the local way, "076…", while the account holds "+23276…".
    const local = '0' + app.buyer.phone.slice(4);
    const sent = await app.call('POST', `/api/gateway/sessions/${id}/request-approval`, '', { phone: local });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.sent, true);

    const inbox = await app.call('GET', '/api/shop-approvals', app.buyer.token);
    assert.equal(inbox.status, 200);
    assert.equal(inbox.body.requests.length, 1);
    assert.equal(inbox.body.requests[0].sessionId, id);
    assert.equal(inbox.body.requests[0].amount, 150);
    assert.equal(inbox.body.requests[0].escrow, false);
    assert.equal(inbox.body.requests[0].merchantName.length > 0, true);

    const sca = await app.call('POST', `/api/gateway/sessions/${id}/authorize`, app.buyer.token, { method: 'pin', pin: PIN });
    assert.equal(sca.status, 200, JSON.stringify(sca.body));
    const paid = await app.call('POST', `/api/gateway/sessions/${id}/pay`, app.buyer.token, { scaToken: sca.body.scaToken });
    assert.equal(paid.status, 201, JSON.stringify(paid.body));

    // The checkout page, which never signed in, sees it paid.
    const view = await app.call('GET', `/api/gateway/sessions/${id}`, '');
    assert.equal(view.body.session.status, 'paid');
    assert.equal(view.body.session.escrow, false);
    assert.equal((await app.call('GET', '/api/shop-approvals', app.buyer.token)).body.requests.length, 0);
  } finally {
    await app.stop();
  }
});

test('an unknown number gets the same answer, and nobody else sees the request', async () => {
  const app = await start();
  try {
    const id = await app.newCheckout(80);
    const unknown = await app.call('POST', `/api/gateway/sessions/${id}/request-approval`, '', { phone: '079 999999' });
    assert.equal(unknown.status, 200);
    assert.deepEqual(Object.keys(unknown.body).sort(), ['expiresAt', 'sent']);
    assert.equal((await app.call('GET', '/api/shop-approvals', app.buyer.token)).body.requests.length, 0);
    assert.equal((await app.call('GET', '/api/shop-approvals', app.merchant.token)).body.requests.length, 0);

    // The shop's own number never gets its own checkout.
    await app.call('POST', `/api/gateway/sessions/${id}/request-approval`, '', { phone: app.merchant.phone });
    assert.equal((await app.call('GET', '/api/shop-approvals', app.merchant.token)).body.requests.length, 0);

    // A third try is allowed, a fourth is not.
    assert.equal((await app.call('POST', `/api/gateway/sessions/${id}/request-approval`, '', { phone: app.buyer.phone })).status, 200);
    assert.equal((await app.call('POST', `/api/gateway/sessions/${id}/request-approval`, '', { phone: app.buyer.phone })).status, 429);

    // Not a phone number at all.
    const other = await app.newCheckout(80);
    assert.equal((await app.call('POST', `/api/gateway/sessions/${other}/request-approval`, '', { phone: 'hello' })).status, 400);
  } finally {
    await app.stop();
  }
});

test('declining in the app tells the checkout page, and only the named buyer can decline', async () => {
  const app = await start();
  try {
    const id = await app.newCheckout(60);
    await app.call('POST', `/api/gateway/sessions/${id}/request-approval`, '', { phone: app.buyer.phone });
    assert.equal((await app.call('POST', `/api/shop-approvals/${id}/decline`, app.merchant.token)).status, 404);
    assert.equal((await app.call('GET', `/api/gateway/sessions/${id}`, '')).body.session.approvalDeclined, false);

    assert.equal((await app.call('POST', `/api/shop-approvals/${id}/decline`, app.buyer.token)).status, 200);
    const view = await app.call('GET', `/api/gateway/sessions/${id}`, '');
    assert.equal(view.body.session.status, 'open');
    assert.equal(view.body.session.approvalDeclined, true);
    assert.equal((await app.call('GET', '/api/shop-approvals', app.buyer.token)).body.requests.length, 0);
    assert.deepEqual((await app.memDb.getUserById(app.buyer.userId))!.balance, 1000);
  } finally {
    await app.stop();
  }
});

test('a shop asks from its own server, so its buyers never open the checkout page', async () => {
  const app = await start();
  try {
    const id = await app.newCheckout(150);
    const ask = (token: string, phone: string, session = id) =>
      app.call('POST', `/api/v1/checkout/sessions/${session}/request-approval`, token, { phone });

    assert.equal((await ask('', app.buyer.phone)).status, 401);
    assert.equal((await ask(app.buyer.token, app.buyer.phone)).status, 401);
    assert.equal((await ask(SECRET, 'hello')).status, 400);
    assert.equal((await ask(SECRET, app.buyer.phone, 'CHK-NOBODY')).status, 404);

    // Another shop's key cannot reach this checkout.
    const otherSecret = 'sk_anbarr_' + 'd'.repeat(48);
    await app.memDb.insertMerchantKey({
      id: 'KEY-OTHER', ownerId: app.buyer.userId, label: 'Other', publicKey: 'pk_anbarr_other',
      secretKeyHash: hashSha256(otherSecret), secretKeyPrefix: otherSecret.slice(0, 16), webhookSecret: 'whsec_other',
      allowedOrigins: ['https://other.example'], active: true, createdAt: new Date().toISOString(),
    });
    assert.equal((await ask(otherSecret, app.buyer.phone)).status, 404);

    const sent = await ask(SECRET, app.buyer.phone);
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.deepEqual(Object.keys(sent.body).sort(), ['expiresAt', 'sent']);
    const inbox = await app.call('GET', '/api/shop-approvals', app.buyer.token);
    assert.equal(inbox.body.requests[0].sessionId, id);

    const sca = await app.call('POST', `/api/gateway/sessions/${id}/authorize`, app.buyer.token, { method: 'pin', pin: PIN });
    const paid = await app.call('POST', `/api/gateway/sessions/${id}/pay`, app.buyer.token, { scaToken: sca.body.scaToken });
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    assert.equal((await app.call('GET', `/api/v1/checkout/sessions/${id}`, SECRET)).body.session.status, 'paid');
    assert.equal((await ask(SECRET, app.buyer.phone)).status, 400, 'a paid checkout is closed');
  } finally {
    await app.stop();
  }
});

test('a new request replaces the one before, and both ways share the limit of three', async () => {
  const app = await start();
  try {
    const id = await app.newCheckout(70);
    const v1 = (phone: string) => app.call('POST', `/api/v1/checkout/sessions/${id}/request-approval`, SECRET, { phone });
    const inbox = async () => (await app.call('GET', '/api/shop-approvals', app.buyer.token)).body.requests.length;
    const declined = async () => (await app.call('GET', `/api/v1/checkout/sessions/${id}`, SECRET)).body.session.approvalDeclined;

    assert.equal((await v1(app.buyer.phone)).status, 200);
    assert.equal((await app.call('POST', `/api/shop-approvals/${id}/decline`, app.buyer.token)).status, 200);
    assert.equal(await declined(), true);

    // Sent to a number without an account: the old answer goes, and the first buyer is not asked again.
    assert.equal((await v1('079 999999')).status, 200);
    assert.equal(await declined(), false);
    assert.equal(await inbox(), 0);

    assert.equal((await app.call('POST', `/api/gateway/sessions/${id}/request-approval`, '', { phone: app.buyer.phone })).status, 200);
    assert.equal(await inbox(), 1);
    assert.equal((await v1(app.buyer.phone)).status, 429);
  } finally {
    await app.stop();
  }
});
