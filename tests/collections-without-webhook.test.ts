import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import {
  signMonimeBody,
  type CollectionRequest,
  type CollectionState,
  type MobileMoneyRail,
  type Network,
  type PayoutRequest,
  type PayoutResult,
} from '../server/monime';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

/**
 * Monime switched off this account's payment webhooks on Dec 22. A customer who dials the code and
 * approves on the phone must still get their money: Anbarr Pay asks Monime how the code ended.
 */

const WEBHOOK_SECRET = 'monime-webhook-secret-for-tests-0123456789';
process.env.MONIME_WEBHOOK_SECRET = WEBHOOK_SECRET;
const CRON = 'cron-secret-for-tests-0123456789';
process.env.CRON_SECRET = CRON;

class FakeRail implements MobileMoneyRail {
  readonly name = 'fake';
  readonly live = false;
  codes = new Map<string, CollectionState>();
  asked: string[] = [];
  private n = 0;
  networks(): Network[] {
    return ['orange', 'africell'];
  }
  async collect(req: CollectionRequest) {
    const ref = `pmc-${++this.n}`;
    this.codes.set(ref, { status: 'pending', amountMinor: req.amountMinor, currency: 'SLE' });
    return { providerRef: ref, instruction: 'Dial *715*1*123# and approve' };
  }
  async payout(req: PayoutRequest): Promise<PayoutResult> {
    return { providerRef: `pyt-${req.reference}`, status: 'processing' };
  }
  async payoutStatus(providerRef: string): Promise<PayoutResult> {
    return { providerRef, status: 'processing' };
  }
  async collectionStatus(providerRef: string): Promise<CollectionState> {
    this.asked.push(providerRef);
    return this.codes.get(providerRef) ?? { status: 'pending' };
  }
}

async function start() {
  const memDb = new MemoryAnbarrDatabase();
  const rail = new FakeRail();
  const { app, close } = await createServerApp({
    db: memDb.asAnbarrDatabase(), isProd: false, attachVite: false, disableWorker: true, mobileMoneyRail: rail,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  return {
    memDb,
    rail,
    baseUrl: `http://127.0.0.1:${port}`,
    stop: async () => {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
      close();
    },
  };
}

let counter = 0;
async function register(baseUrl: string) {
  counter += 1;
  const handle = `nowebhook${counter}${Date.now() % 10000}`;
  const phone = `+23277${String(counter).padStart(6, '0')}`;
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: `User ${handle}`, handle, email: `${handle}@example.com`, phone, role: 'buyer', password: 'StrongPassword123!' }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as { token: string; snapshot: { user: { id: string } } };
  return { token: body.token, userId: body.snapshot.user.id };
}

async function topUp(baseUrl: string, token: string, amount: number, key: string) {
  const res = await fetch(`${baseUrl}/api/wallet/deposit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': key },
    body: JSON.stringify({ amount, channel: 'orange', phone: '076123456' }),
  });
  assert.equal(res.status, 202, await res.clone().text());
  return ((await res.json()) as { movement: { id: string } }).movement.id;
}

/** The movement was last looked at a minute ago, so the next look asks Monime. */
async function age(memDb: MemoryAnbarrDatabase, id: string) {
  await memDb.touchRailMovement(id, new Date(Date.now() - 60_000).toISOString());
}

const balance = async (memDb: MemoryAnbarrDatabase, userId: string) => (await memDb.getUserById(userId))!.balance;

test('a top-up the phone paid is credited once when the app asks, with no webhook', async () => {
  const app = await start();
  try {
    const user = await register(app.baseUrl);
    const id = await topUp(app.baseUrl, user.token, 50, 'nowebhook-key-0001');
    const poll = async () => {
      const r = await fetch(`${app.baseUrl}/api/wallet/movements/${id}`, { headers: { Authorization: `Bearer ${user.token}` } });
      return ((await r.json()) as { movement: { status: string } }).movement.status;
    };

    await age(app.memDb, id);
    assert.equal(await poll(), 'processing', 'not paid yet');
    assert.equal(await balance(app.memDb, user.userId), 0);
    const askedBefore = app.rail.asked.length;
    assert.equal(await poll(), 'processing');
    assert.equal(app.rail.asked.length, askedBefore, 'Monime is not asked again within 15 seconds');

    app.rail.codes.set('pmc-1', { status: 'completed', amountMinor: 5000, currency: 'SLE', providerId: 'm17', accountId: '+23276123456' });
    await age(app.memDb, id);
    assert.equal(await poll(), 'completed');
    assert.equal(await balance(app.memDb, user.userId), 50);

    // Asking again, or the webhook arriving late after all, credits nothing more.
    await age(app.memDb, id);
    await poll();
    const t = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({
      event: { id: 'wke-late', name: 'payment_code.completed', timestamp: t },
      object: { id: 'pmc-1', type: 'payment_code' },
      data: { id: 'pmc-1', amount: { currency: 'SLE', value: 5000 } },
    });
    await fetch(`${app.baseUrl}/api/webhooks/monime`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'monime-signature': `t=${t},v1=${signMonimeBody(WEBHOOK_SECRET, t, body)}` },
      body,
    });
    assert.equal(await balance(app.memDb, user.userId), 50);
  } finally {
    await app.stop();
  }
});

test('the background job finishes paid codes, ends expired ones, and never credits a wrong amount', async () => {
  const app = await start();
  try {
    const user = await register(app.baseUrl);
    const paid = await topUp(app.baseUrl, user.token, 20, 'nowebhook-key-0002');
    const expired = await topUp(app.baseUrl, user.token, 30, 'nowebhook-key-0003');
    const short = await topUp(app.baseUrl, user.token, 40, 'nowebhook-key-0004');
    app.rail.codes.set('pmc-1', { status: 'completed', amountMinor: 2000, currency: 'SLE' });
    app.rail.codes.set('pmc-2', { status: 'expired', amountMinor: 3000, currency: 'SLE' });
    app.rail.codes.set('pmc-3', { status: 'completed', amountMinor: 100, currency: 'SLE' });
    for (const id of [paid, expired, short]) await age(app.memDb, id);

    const res = await fetch(`${app.baseUrl}/api/internal/frequent-sweep`, { method: 'POST', headers: { Authorization: `Bearer ${CRON}` } });
    assert.equal(res.status, 200);
    const result = (await res.json()) as { collections: number };
    assert.equal(result.collections, 2);
    assert.equal(await balance(app.memDb, user.userId), 20);
    assert.equal((await app.memDb.getRailMovement(paid))!.status, 'completed');
    assert.equal((await app.memDb.getRailMovement(expired))!.status, 'failed');
    const held = (await app.memDb.getRailMovement(short))!;
    assert.equal(held.status, 'processing', 'a wrong amount waits for a person');
    assert.match(held.failureReason ?? '', /rail_amount_mismatch/);
  } finally {
    await app.stop();
  }
});
