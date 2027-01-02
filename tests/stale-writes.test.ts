import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { hashSha256 } from '../server/security';
import type { StoredCard, StoredCheckoutSession } from '../server/db';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

/**
 * A request that reads a row, waits, then writes the whole row back can undo what another request
 * did in between: put back a card balance after an unload, or reopen a checkout that was just paid.
 * These tests hand the route an old copy of the row, as a slow request would have, and check that
 * the newer state survives.
 */

const SECRET = 'sk_anbarr_' + 'd'.repeat(48);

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
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;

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
    const handle = `stale${role}${n}`;
    const phone = `+2327655510${n}`;
    const res = await call('POST', '/api/auth/register', '', {
      name: `User ${handle}`, handle, email: `${handle}@example.com`, phone, role, password: 'StrongPassword123!',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return { token: res.body.token as string, userId: res.body.snapshot.user.id as string, phone };
  };

  return {
    memDb,
    call,
    register,
    stop: async () => {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
      close();
    },
  };
}

test('freezing a card does not put back a balance that changed since it was read', async () => {
  const app = await start();
  try {
    const user = await app.register('buyer');
    const card: StoredCard = {
      id: 'CARD-STALE', userId: user.userId, label: 'Shopping', currency: 'SLE', last4: '4242',
      maskedNumber: '•••• 4242', fullNumber: '4000000000004242', expiry: '12/29', cvv: '123',
      balance: 100, monthlyLimit: 500, frozen: false, createdAt: new Date().toISOString(),
    };
    await app.memDb.insertCard(card);
    const stale = { ...card };
    // An unload of 60 lands after the freeze request read the card.
    await app.memDb.updateCard({ ...card, balance: 40 });
    const realGet = app.memDb.getCardByIdForUser.bind(app.memDb);
    let first = true;
    app.memDb.getCardByIdForUser = async (id: string, userId: string) => {
      if (first) {
        first = false;
        return { ...stale };
      }
      return realGet(id, userId);
    };

    const res = await app.call('PATCH', `/api/cards/${card.id}`, user.token, { frozen: true });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const after = (await realGet(card.id, user.userId))!;
    assert.equal(after.frozen, true);
    assert.equal(after.balance, 40, 'the old balance of 100 was not written back');
  } finally {
    await app.stop();
  }
});

test('sending a checkout to the app does not reopen it once it is paid', async () => {
  const app = await start();
  try {
    const merchant = await app.register('merchant');
    const buyer = await app.register('buyer');
    await app.memDb.insertMerchantKey({
      id: 'KEY-STALE', ownerId: merchant.userId, label: 'Shop', publicKey: 'pk_anbarr_stale',
      secretKeyHash: hashSha256(SECRET), secretKeyPrefix: SECRET.slice(0, 16), webhookSecret: 'whsec_test',
      allowedOrigins: ['https://shop.example'], active: true, createdAt: new Date().toISOString(),
    });
    const created = await app.call('POST', '/api/v1/checkout/sessions', SECRET, {
      amount: 25, title: 'Order 9', reference: 'ord-9', successUrl: 'https://shop.example/ord-9', expiresInMinutes: 60,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.session.id as string;

    const open = (await app.memDb.getCheckoutSessionById(id))!;
    // The buyer pays while the approval request is on its way.
    const paid: StoredCheckoutSession = {
      ...open, status: 'paid', payerId: buyer.userId, paidAt: new Date().toISOString(), transactionId: 'TXN-PAID',
    };
    await app.memDb.updateCheckoutSession(paid);
    const realGet = app.memDb.getCheckoutSessionById.bind(app.memDb);
    let first = true;
    app.memDb.getCheckoutSessionById = async (sid: string) => {
      if (first) {
        first = false;
        return { ...open };
      }
      return realGet(sid);
    };

    const res = await app.call('POST', `/api/gateway/sessions/${id}/request-approval`, '', { phone: buyer.phone });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    const after = (await realGet(id))!;
    assert.equal(after.status, 'paid');
    assert.equal(after.payerId, buyer.userId);
    assert.equal(after.transactionId, 'TXN-PAID');
  } finally {
    await app.stop();
  }
});
