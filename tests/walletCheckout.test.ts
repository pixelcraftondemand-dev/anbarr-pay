import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { hashSha256 } from '../server/security';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

/**
 * A shop (ABU Marketplace) sends its buyer to Anbarr Pay's checkout page, and the buyer pays from
 * their wallet. DealGuard orders must be held in full until the shop releases them.
 */

const SECRET = 'sk_anbarr_' + 'b'.repeat(48);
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
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': `k-${Math.random().toString(36).slice(2, 14)}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };

  let n = 0;
  const register = async (role: 'buyer' | 'merchant') => {
    n += 1;
    const handle = `wc${role}${n}`;
    const phone = `+2327655500${n}`;
    const res = await call('POST', '/api/auth/register', '', {
      name: `User ${handle}`, handle, email: `${handle}@example.com`, phone, role, password: 'StrongPassword123!',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    await call('PATCH', '/api/me/kyc', res.body.token, { phone, idReference: `NIN-WC${n}-00${n}` });
    assert.equal((await call('POST', '/api/auth/pin', res.body.token, { pin: PIN })).status, 200);
    return { token: res.body.token as string, userId: res.body.snapshot.user.id as string };
  };

  const merchant = await register('merchant');
  const buyer = await register('buyer');
  await memDb.insertMerchantKey({
    id: 'KEY-ABU', ownerId: merchant.userId, label: 'ABU', publicKey: 'pk_anbarr_abu',
    secretKeyHash: hashSha256(SECRET), secretKeyPrefix: SECRET.slice(0, 16), webhookSecret: 'whsec_test',
    allowedOrigins: ['https://www.abumarketplace.shop'], active: true, createdAt: new Date().toISOString(),
  });
  await memDb.runInTransaction(async () => {
    const u = (await memDb.getUserById(buyer.userId))!;
    await memDb.updateUser({ ...u, balance: 1000 });
  });

  const shop = (path: string, body?: unknown) => call(body === undefined ? 'GET' : 'POST', path, SECRET, body);
  const newCheckout = async (amount: number, escrow = true) => {
    const res = await shop('/api/v1/checkout/sessions', {
      amount, title: 'ABU Marketplace order ABU-SL-1', reference: 'ord-1', escrow,
      successUrl: 'https://www.abumarketplace.shop/order/ord-1', expiresInMinutes: 60,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return { id: res.body.session.id as string, url: res.body.checkoutUrl as string };
  };
  const authorize = async (id: string) => {
    const res = await call('POST', `/api/gateway/sessions/${id}/authorize`, buyer.token, { method: 'pin', pin: PIN });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.scaToken as string;
  };
  const pay = (id: string, scaToken: string) => call('POST', `/api/gateway/sessions/${id}/pay`, buyer.token, { scaToken });
  const money = async (userId: string) => {
    const u = (await memDb.getUserById(userId))!;
    return { balance: u.balance, reserved: u.reservedBalance };
  };
  const sweep = async () => (await call('POST', '/api/internal/rail-sweep', 'cron-secret-for-tests-123')).body;
  return {
    memDb, merchant, buyer, shop, newCheckout, authorize, pay, money, sweep, shopless: call,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      close();
    },
  };
}

test('a wallet payment for a DealGuard order is held in full, refunded from the hold and released once', async () => {
  const app = await start();
  try {
    const checkout = await app.newCheckout(250);
    assert.match(checkout.url, new RegExp(`\\?mode=gateway&session=${checkout.id}$`));
    const paid = await app.pay(checkout.id, await app.authorize(checkout.id));
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    assert.equal(paid.body.session.returnUrl, 'https://www.abumarketplace.shop/order/ord-1');

    let view = (await app.shop(`/api/v1/checkout/sessions/${checkout.id}`)).body.session;
    assert.equal(view.status, 'paid');
    assert.equal(view.paidVia, 'wallet');
    assert.equal(view.escrowStatus, 'held');
    assert.deepEqual(await app.money(app.buyer.userId), { balance: 750, reserved: 0 });
    assert.deepEqual(await app.money(app.merchant.userId), { balance: 0, reserved: 250 }, 'the seller can spend none of it');

    // An item was missing: part goes back to the wallet that paid, out of the hold.
    assert.equal((await app.shop('/api/v1/refunds', { sessionId: checkout.id, amount: 50 })).status, 201);
    assert.deepEqual(await app.money(app.buyer.userId), { balance: 800, reserved: 0 });
    assert.deepEqual(await app.money(app.merchant.userId), { balance: 0, reserved: 200 });

    // Delivered: the rest is the seller's, once.
    assert.equal((await app.shop(`/api/v1/checkout/sessions/${checkout.id}/release`, {})).status, 200);
    assert.equal((await app.shop(`/api/v1/checkout/sessions/${checkout.id}/release`, {})).status, 200);
    assert.deepEqual(await app.money(app.merchant.userId), { balance: 200, reserved: 0 });
    view = (await app.shop(`/api/v1/checkout/sessions/${checkout.id}`)).body.session;
    assert.equal(view.escrowStatus, 'released');
  } finally {
    await app.stop();
  }
});

test('on a phone that knows the buyer, one PIN signs in and pays', async () => {
  const app = await start();
  try {
    const { id } = await app.newCheckout(250, false);
    const { handle } = (await app.memDb.getUserById(app.buyer.userId))!;
    const signIn = (body: Record<string, unknown>) => app.shopless('POST', `/api/gateway/sessions/${id}/sign-in`, '', { method: 'pin', ...body });

    const wrong = await signIn({ identifier: `@${handle}`, pin: '111222' });
    assert.equal(wrong.status, 401, JSON.stringify(wrong.body));
    assert.equal(wrong.body.token, undefined);
    assert.equal((await signIn({ identifier: '@nobody_here', pin: PIN })).body.code, 'no_account');

    const opened = await signIn({ identifier: `@${handle}`, pin: PIN });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.equal(opened.body.snapshot.user.balance, 1000);
    const paid = await app.shopless('POST', `/api/gateway/sessions/${id}/pay`, opened.body.token, { scaToken: opened.body.scaToken });
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    assert.deepEqual(await app.money(app.buyer.userId), { balance: 750, reserved: 0 });

    // The same agreement cannot pay a second time, or another order.
    const next = await app.newCheckout(100, false);
    assert.equal((await app.shopless('POST', `/api/gateway/sessions/${next.id}/pay`, opened.body.token, { scaToken: opened.body.scaToken })).status, 403);
    assert.equal((await signIn({ identifier: `@${handle}`, pin: PIN })).status, 400, 'a paid order asks for nothing more');
  } finally {
    await app.stop();
  }
});

test('a cancelled DealGuard order puts all the money back in the wallet that paid', async () => {
  const app = await start();
  try {
    const checkout = await app.newCheckout(120);
    assert.equal((await app.pay(checkout.id, await app.authorize(checkout.id))).status, 201);
    const refund = await app.shop('/api/v1/refunds', { sessionId: checkout.id });
    assert.equal(refund.status, 201);
    assert.equal(refund.body.session.status, 'refunded');
    assert.equal(refund.body.session.escrowStatus, 'refunded');
    assert.deepEqual(await app.money(app.buyer.userId), { balance: 1000, reserved: 0 });
    assert.deepEqual(await app.money(app.merchant.userId), { balance: 0, reserved: 0 });
    assert.equal((await app.shop(`/api/v1/checkout/sessions/${checkout.id}/release`, {})).status, 409, 'nothing left to release');
  } finally {
    await app.stop();
  }
});

test('an ordinary wallet checkout keeps 15% back, and the daily run pays it out after 3 days', async () => {
  const app = await start();
  process.env.CRON_SECRET = 'cron-secret-for-tests-123';
  try {
    const checkout = await app.newCheckout(100, false);
    assert.equal((await app.pay(checkout.id, await app.authorize(checkout.id))).status, 201);
    assert.deepEqual(await app.money(app.merchant.userId), { balance: 85, reserved: 15 });
    assert.deepEqual((await app.sweep()).refundHolds, { shops: 0, amount: 0 });

    const sold = (await app.memDb.getCheckoutSessionById(checkout.id))!;
    await app.memDb.updateCheckoutSession({ ...sold, paidAt: new Date(Date.now() - 3 * 86_400_000).toISOString() });
    assert.deepEqual((await app.sweep()).refundHolds, { shops: 1, amount: 15 });
    assert.deepEqual(await app.money(app.merchant.userId), { balance: 100, reserved: 0 });

    // The buyer can still be refunded, now from the shop's own balance.
    assert.equal((await app.shop('/api/v1/refunds', { sessionId: checkout.id })).status, 201);
    assert.deepEqual(await app.money(app.merchant.userId), { balance: 0, reserved: 0 });
    assert.deepEqual(await app.money(app.buyer.userId), { balance: 1000, reserved: 0 });
  } finally {
    delete process.env.CRON_SECRET;
    await app.stop();
  }
});

test('closing a checkout and paying it at the same moment ends one way only', async () => {
  const app = await start();
  try {
    const checkout = await app.newCheckout(200);
    const sca = await app.authorize(checkout.id);
    const [paid, closed] = await Promise.all([
      app.pay(checkout.id, sca),
      app.shop(`/api/v1/checkout/sessions/${checkout.id}/expire`, {}),
    ]);
    const { status } = (await app.shop(`/api/v1/checkout/sessions/${checkout.id}`)).body.session;
    const { balance } = await app.money(app.buyer.userId);
    if (paid.status === 201) {
      assert.deepEqual([closed.status, status, balance], [400, 'paid', 800]);
    } else {
      assert.deepEqual([closed.status, status, balance], [200, 'expired', 1000]);
    }

    // Closed first: nobody can pay it afterwards. Paid first: it can no longer be closed.
    const late = await app.newCheckout(10);
    const lateSca = await app.authorize(late.id);
    assert.equal((await app.shop(`/api/v1/checkout/sessions/${late.id}/expire`, {})).status, 200);
    assert.equal((await app.pay(late.id, lateSca)).status, 400);
    const early = await app.newCheckout(10);
    assert.equal((await app.pay(early.id, await app.authorize(early.id))).status, 201);
    assert.equal((await app.shop(`/api/v1/checkout/sessions/${early.id}/expire`, {})).status, 400);
    assert.equal((await app.shop(`/api/v1/checkout/sessions/${early.id}`)).body.session.status, 'paid');
  } finally {
    await app.stop();
  }
});

test('the shop is told about a wallet payment even when the server sleeps after answering', async () => {
  const contextKey = Symbol.for('@vercel/request-context');
  const background: Promise<unknown>[] = [];
  (globalThis as Record<symbol, unknown>)[contextKey] = { get: () => ({ waitUntil: (work: Promise<unknown>) => background.push(work) }) };
  const app = await start();
  try {
    await app.memDb.insertWebhookEndpoint({
      id: 'WHK-ABU', ownerId: app.merchant.userId, label: 'ABU', url: 'sandbox://inbox', mode: 'sandbox_inbox',
      secret: 'whsec_anbarr_test', secretPrefix: 'whsec', events: ['payment.succeeded'], active: true,
      createdAt: new Date().toISOString(),
    });
    const checkout = await app.newCheckout(75);
    background.length = 0;
    assert.equal((await app.pay(checkout.id, await app.authorize(checkout.id))).status, 201);
    assert.ok(background.length > 0, 'the host is asked to stay awake until the message is out');
    await Promise.all(background);

    const [delivery] = await app.memDb.getDeliveriesForUser(app.merchant.userId, 5);
    assert.equal(delivery.status, 'delivered');
    assert.equal(delivery.nextRetryAt, undefined);
    const event = JSON.parse(delivery.payloadJson);
    assert.deepEqual([event.type, event.data.sessionId, event.data.amount, event.data.reference], ['payment.succeeded', checkout.id, 75, 'ord-1']);

    // A message whose first try never ran is picked up by the daily run.
    process.env.CRON_SECRET = 'cron-secret-for-tests-123';
    await app.memDb.updateDelivery({
      ...delivery, status: 'retrying', attemptCount: 0, deliveredAt: undefined,
      nextRetryAt: new Date(Date.now() - 1000).toISOString(),
    });
    const swept = await app.sweep();
    assert.equal(swept.webhooks, 1);
    assert.equal((await app.memDb.getDeliveriesForUser(app.merchant.userId, 5))[0].status, 'delivered');
  } finally {
    delete process.env.CRON_SECRET;
    delete (globalThis as Record<symbol, unknown>)[contextKey];
    await app.stop();
  }
});
