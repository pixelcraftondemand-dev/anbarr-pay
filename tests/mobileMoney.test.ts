import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { hashSha256 } from '../server/security';
import {
  RailRefusedError,
  RailUnavailableError,
  signMonimeBody,
  verifyMonimeSignature,
  type CollectionRequest,
  type MobileMoneyRail,
  type Network,
  type PayoutRequest,
  type PayoutResult,
} from '../server/monime';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

const WEBHOOK_SECRET = 'monime-webhook-secret-for-tests-0123456789';
process.env.MONIME_WEBHOOK_SECRET = WEBHOOK_SECRET;

/** A scripted rail: records requests, answers what the test says. */
class FakeRail implements MobileMoneyRail {
  readonly name = 'fake';
  constructor(readonly live = false) {}
  collections: CollectionRequest[] = [];
  payouts: PayoutRequest[] = [];
  payoutAnswer: 'processing' | 'completed' | 'unreachable' | 'refused' = 'processing';
  /** What the rail says when asked about a payout later. */
  laterStatus: PayoutResult['status'] = 'processing';
  private n = 0;
  networks(): Network[] {
    return ['orange', 'africell'];
  }
  async collect(req: CollectionRequest) {
    this.collections.push(req);
    return { providerRef: `pmc-${++this.n}`, instruction: 'Dial *715*1*123# and approve' };
  }
  async payout(req: PayoutRequest): Promise<PayoutResult> {
    this.payouts.push(req);
    if (this.payoutAnswer === 'unreachable') throw new RailUnavailableError('timeout');
    if (this.payoutAnswer === 'refused') throw new RailRefusedError('HTTP 403');
    return { providerRef: `pyt-${++this.n}`, status: this.payoutAnswer };
  }
  async payoutStatus(providerRef: string): Promise<PayoutResult> {
    return { providerRef, status: this.laterStatus };
  }
}

async function start(opts: { isProd?: boolean; live?: boolean } = {}) {
  const memDb = new MemoryAnbarrDatabase();
  const rail = new FakeRail(opts.live);
  const { app, close } = await createServerApp({
    db: memDb.asAnbarrDatabase(),
    isProd: opts.isProd ?? false,
    attachVite: false,
    disableWorker: true,
    mobileMoneyRail: rail,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    memDb,
    rail,
    baseUrl,
    stop: async () => {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
      close();
    },
  };
}

let counter = 0;
async function register(baseUrl: string, role: 'buyer' | 'merchant') {
  counter += 1;
  const handle = `mm${role}${counter}${Date.now() % 10000}`;
  const phone = `+23276${String(counter).padStart(6, '0')}`;
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: `User ${handle}`,
      handle,
      email: `${handle}@example.com`,
      phone,
      role,
      password: 'StrongPassword123!',
    }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as { token: string; snapshot: { user: { id: string } } };
  await fetch(`${baseUrl}/api/me/kyc`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${body.token}` },
    body: JSON.stringify({ phone, idReference: `NIN-${handle.toUpperCase().slice(0, 8)}-001` }),
  });
  return { token: body.token, userId: body.snapshot.user.id, handle };
}

async function balanceOf(memDb: MemoryAnbarrDatabase, userId: string) {
  const u = await memDb.getUserById(userId);
  return { balance: u!.balance, reserved: u!.reservedBalance };
}

/** A Monime webhook signed like Monime does. */
async function monime(baseUrl: string, name: string, objectId: string, data: Record<string, unknown>, opts: { secret?: string; eventId?: string } = {}) {
  const t = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({
    apiVersion: 'caph.2025-08-23',
    event: { id: opts.eventId ?? `wke-${Math.random().toString(36).slice(2)}`, name, timestamp: t },
    object: { id: objectId, type: name.split('.')[0] },
    data: { id: objectId, ...data },
  });
  return fetch(`${baseUrl}/api/webhooks/monime`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'monime-signature': `t=${t},v1=${signMonimeBody(opts.secret ?? WEBHOOK_SECRET, t, body)}`,
    },
    body,
  });
}

test('Monime signatures: right secret and fresh only', () => {
  const body = '{"event":{"id":"wke-1"}}';
  const now = 1_800_000_000;
  const good = `t=${now},v1=${signMonimeBody(WEBHOOK_SECRET, String(now), body)}`;
  assert.equal(verifyMonimeSignature(good, body, WEBHOOK_SECRET, now), true);
  assert.equal(verifyMonimeSignature(good, body + ' ', WEBHOOK_SECRET, now), false, 'changed body');
  assert.equal(verifyMonimeSignature(good, body, WEBHOOK_SECRET, now + 600), false, 'stale');
  const forged = `t=${now},v1=${signMonimeBody('another-secret-0123456789abcdefghijkl', String(now), body)}`;
  assert.equal(verifyMonimeSignature(forged, body, WEBHOOK_SECRET, now), false, 'wrong secret');
  assert.equal(verifyMonimeSignature(undefined, body, WEBHOOK_SECRET, now), false, 'unsigned');
});

test('top-up: credited once, only when Monime confirms the exact amount', async () => {
  const app = await start();
  try {
    const user = await register(app.baseUrl, 'buyer');
    const res = await fetch(`${app.baseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}`, 'Idempotency-Key': 'deposit-key-0001' },
      body: JSON.stringify({ amount: 50, channel: 'orange', phone: '076123456' }),
    });
    assert.equal(res.status, 202);
    const { movement } = (await res.json()) as { movement: { id: string; status: string; payerInstruction: string } };
    assert.equal(movement.status, 'processing');
    assert.match(movement.payerInstruction, /Dial/);
    assert.equal(app.rail.collections[0].amountMinor, 5000);
    assert.equal(app.rail.collections[0].phoneE164, '+23276123456');
    assert.equal((await balanceOf(app.memDb, user.userId)).balance, 0);

    // Forged and wrong-amount webhooks change nothing.
    assert.equal((await monime(app.baseUrl, 'payment_code.completed', 'pmc-1', { amount: { currency: 'SLE', value: 5000 } }, { secret: 'not-the-secret-0123456789abcdefghijklmn' })).status, 401);
    await monime(app.baseUrl, 'payment_code.completed', 'pmc-1', { amount: { currency: 'SLE', value: 500 } });
    assert.equal((await balanceOf(app.memDb, user.userId)).balance, 0);

    const eventId = 'wke-deposit-ok';
    await monime(app.baseUrl, 'payment_code.completed', 'pmc-1', { amount: { currency: 'SLE', value: 5000 } }, { eventId });
    await monime(app.baseUrl, 'payment_code.completed', 'pmc-1', { amount: { currency: 'SLE', value: 5000 } }, { eventId });
    assert.equal((await balanceOf(app.memDb, user.userId)).balance, 50);

    const poll = await fetch(`${app.baseUrl}/api/wallet/movements/${movement.id}`, { headers: { Authorization: `Bearer ${user.token}` } });
    assert.equal(((await poll.json()) as { movement: { status: string } }).movement.status, 'completed');
  } finally {
    await app.stop();
  }
});

test('withdraw: debited first, reversed only when the payout fails, resent with the same key when unanswered', async () => {
  const app = await start();
  try {
    const user = await register(app.baseUrl, 'buyer');
    // Fund through a confirmed top-up.
    await fetch(`${app.baseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}`, 'Idempotency-Key': 'deposit-key-0002' },
      body: JSON.stringify({ amount: 100, channel: 'orange', phone: '076123456' }),
    });
    await monime(app.baseUrl, 'payment_code.completed', 'pmc-1', { amount: { currency: 'SLE', value: 10000 } });
    assert.equal((await balanceOf(app.memDb, user.userId)).balance, 100);

    const scaFor = async (destination: string, amount: number) => {
      await fetch(`${app.baseUrl}/api/auth/pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` },
        body: JSON.stringify({ pin: '482916' }),
      });
      const r = await fetch(`${app.baseUrl}/api/auth/sca-authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` },
        body: JSON.stringify({ action: 'withdraw', target: destination, amount, method: 'pin', pin: '482916' }),
      });
      assert.equal(r.status, 200, await r.clone().text());
      return ((await r.json()) as { scaToken: string }).scaToken;
    };
    const withdraw = async (amount: number, key: string) => {
      const destination = '076555444';
      return fetch(`${app.baseUrl}/api/wallet/withdraw`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}`, 'Idempotency-Key': key },
        body: JSON.stringify({ amount, channel: 'orange', destination, scaToken: await scaFor(destination, amount) }),
      });
    };

    // Too much: refused, nothing sent, nothing moved.
    assert.equal((await withdraw(500, 'withdraw-key-big')).status, 400);
    assert.equal(app.rail.payouts.length, 0);

    // Payout fails at the rail: debited, then given back (fee included).
    const r1 = await withdraw(40, 'withdraw-key-0001');
    assert.equal(r1.status, 202);
    const before = (await balanceOf(app.memDb, user.userId)).balance;
    assert.ok(before < 60.01 && before >= 59.59, `debited 40 + 1% fee, got ${before}`);
    await monime(app.baseUrl, 'payout.failed', app.rail.payouts[0] ? 'pyt-2' : 'x', { failureDetail: { code: 'provider_account_blocked' } });
    assert.equal((await balanceOf(app.memDb, user.userId)).balance, 100);

    // Refused outright: nothing was sent, so the money is back at once and the customer is told.
    app.rail.payoutAnswer = 'refused';
    const refused = (await (await withdraw(20, 'withdraw-key-refused')).json()) as { movement: { status: string; failureReason: string } };
    assert.equal(refused.movement.status, 'failed');
    assert.match(refused.movement.failureReason, /back in your wallet/);
    assert.equal((await balanceOf(app.memDb, user.userId)).balance, 100);

    // Accepted, but its webhook never comes: asking about it finds the failure and returns the money once.
    app.rail.payoutAnswer = 'processing';
    const silent = (await (await withdraw(20, 'withdraw-key-silent')).json()) as { movement: { id: string; status: string } };
    const look = async () => {
      await app.memDb.touchRailMovement(silent.movement.id, new Date(Date.now() - 30_000).toISOString()); // half a minute since anybody asked
      return ((await (await fetch(`${app.baseUrl}/api/wallet/movements/${silent.movement.id}`, { headers: { Authorization: `Bearer ${user.token}` } })).json()) as { movement: { status: string } }).movement.status;
    };
    assert.equal(await look(), 'processing');
    app.rail.laterStatus = 'failed';
    assert.equal(await look(), 'failed');
    assert.equal(await look(), 'failed');
    assert.equal((await balanceOf(app.memDb, user.userId)).balance, 100);

    // The rail does not answer: stays debited, never refunded blind; the sweep resends with the same key.
    app.rail.payoutAnswer = 'unreachable';
    const r2 = await withdraw(30, 'withdraw-key-0002');
    assert.equal(r2.status, 202);
    const firstKey = app.rail.payouts.at(-1)!.idempotencyKey;
    const debited = (await balanceOf(app.memDb, user.userId)).balance;
    assert.ok(debited < 70.01);
    app.rail.payoutAnswer = 'completed';
    const movements = app.memDb.allRailMovements();
    const stuck = movements.find((m) => m.kind === 'withdrawal' && m.status === 'processing')!;
    await app.memDb.updateRailMovement({ ...stuck, updatedAt: new Date(Date.now() - 120_000).toISOString() });
    const sweep = await fetch(`${app.baseUrl}/api/internal/rail-sweep`, { method: 'POST', headers: { Authorization: 'Bearer nope' } });
    assert.equal(sweep.status, 404, 'sweep route hidden without CRON_SECRET');
    process.env.CRON_SECRET = 'cron-secret-for-tests-123';
    const swept = await fetch(`${app.baseUrl}/api/internal/rail-sweep`, { method: 'POST', headers: { Authorization: 'Bearer cron-secret-for-tests-123' } });
    assert.equal(((await swept.json()) as { resent: number }).resent, 1);
    assert.equal(app.rail.payouts.at(-1)!.idempotencyKey, firstKey);
    assert.equal((await balanceOf(app.memDb, user.userId)).balance, debited);
    assert.equal(app.memDb.allRailMovements().find((m) => m.id === stuck.id)!.status, 'completed');
  } finally {
    delete process.env.CRON_SECRET;
    await app.stop();
  }
});

test('DealGuard checkout: a phone pays, the whole amount is held, released once; a refund goes back to the phone', async () => {
  const app = await start();
  try {
    const merchant = await register(app.baseUrl, 'merchant');
    const secret = 'sk_anbarr_' + 'a'.repeat(48);
    await app.memDb.insertMerchantKey({
      id: 'KEY-TEST',
      ownerId: merchant.userId,
      label: 'ABU',
      publicKey: 'pk_anbarr_test',
      secretKeyHash: hashSha256(secret),
      secretKeyPrefix: secret.slice(0, 16),
      webhookSecret: 'whsec_test',
      allowedOrigins: ['*'],
      active: true,
      createdAt: new Date().toISOString(),
    });
    const api = (path: string, body?: unknown, key = `k-${Math.random().toString(36).slice(2, 12)}`) =>
      fetch(`${app.baseUrl}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}`, 'Idempotency-Key': key },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

    const created = await api('/api/v1/checkout/sessions', { amount: 250, title: 'ABU order ABU-SL-1', reference: 'ORD-1', escrow: true });
    assert.equal(created.status, 201);
    const sessionId = ((await created.json()) as { session: { id: string; escrow: boolean } }).session.id;

    const pay = await api(`/api/v1/checkout/sessions/${sessionId}/pay-mobile-money`, { network: 'africell', phone: '+23277123456' }, 'pay-attempt-0001');
    assert.equal(pay.status, 202);
    const payBody = (await pay.json()) as { mobileMoney: { status: string; payerInstruction: string } };
    assert.equal(payBody.mobileMoney.status, 'processing');
    // A different phone while the first prompt is open is refused (it could take the money twice).
    assert.equal((await api(`/api/v1/checkout/sessions/${sessionId}/pay-mobile-money`, { network: 'orange', phone: '076000111' })).status, 409);

    await monime(app.baseUrl, 'payment_code.completed', 'pmc-1', { amount: { currency: 'SLE', value: 25000 } });
    let view = (await (await api(`/api/v1/checkout/sessions/${sessionId}`)).json()) as {
      session: { status: string; escrowStatus: string; paidVia: string };
    };
    assert.equal(view.session.status, 'paid');
    assert.equal(view.session.paidVia, 'mobile_money');
    assert.equal(view.session.escrowStatus, 'held');
    assert.deepEqual(await balanceOf(app.memDb, merchant.userId), { balance: 0, reserved: 250 });

    // Partial refund while held comes out of the hold and is paid back to the phone.
    const refund = await api('/api/v1/refunds', { sessionId, amount: 50, reason: 'Item missing' });
    assert.equal(refund.status, 201, await refund.clone().text());
    assert.deepEqual(app.rail.payouts.at(-1)!.to, { network: 'africell', phoneE164: '+23277123456' });
    assert.equal(app.rail.payouts.at(-1)!.amountMinor, 5000);
    assert.deepEqual(await balanceOf(app.memDb, merchant.userId), { balance: 0, reserved: 200 });

    // Release: the rest becomes spendable, once.
    assert.equal((await api(`/api/v1/checkout/sessions/${sessionId}/release`, {})).status, 200);
    assert.equal((await api(`/api/v1/checkout/sessions/${sessionId}/release`, {})).status, 200);
    assert.deepEqual(await balanceOf(app.memDb, merchant.userId), { balance: 200, reserved: 0 });
    view = (await (await api(`/api/v1/checkout/sessions/${sessionId}`)).json()) as typeof view;
    assert.equal(view.session.escrowStatus, 'released');

    // An ordinary (non-escrow) checkout keeps only the usual 15% reserve.
    const plain = await api('/api/v1/checkout/sessions', { amount: 100, title: 'Plain order' });
    const plainId = ((await plain.json()) as { session: { id: string } }).session.id;
    await api(`/api/v1/checkout/sessions/${plainId}/pay-mobile-money`, { phone: '076123456' });
    await monime(app.baseUrl, 'payment_code.completed', app.rail.collections.length ? `pmc-${app.rail.collections.length + app.rail.payouts.length}` : 'x', {
      amount: { currency: 'SLE', value: 10000 },
    });
    assert.equal((await api(`/api/v1/checkout/sessions/${plainId}/release`, {})).status, 409);
  } finally {
    await app.stop();
  }
});

test('a payment notice that overtakes our own save is retried, not lost', async () => {
  const app = await start();
  try {
    const early = await monime(app.baseUrl, 'payment_code.completed', 'pmc-1', { amount: { currency: 'SLE', value: 5000 } }, { eventId: 'wke-early' });
    assert.equal(early.status, 503, 'Monime is asked to send it again');
    const user = await register(app.baseUrl, 'buyer');
    await fetch(`${app.baseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}`, 'Idempotency-Key': 'deposit-race-01' },
      body: JSON.stringify({ amount: 50, channel: 'orange', phone: '076123456' }),
    });
    const again = await monime(app.baseUrl, 'payment_code.completed', 'pmc-1', { amount: { currency: 'SLE', value: 5000 } }, { eventId: 'wke-early' });
    assert.equal(again.status, 200);
    assert.equal((await balanceOf(app.memDb, user.userId)).balance, 50);
  } finally {
    await app.stop();
  }
});

test('with a test rail on a production site, only named testers can move simulated money', async () => {
  const before = process.env.MONIME_TEST_USERS;
  delete process.env.MONIME_TEST_USERS;
  const app = await start({ isProd: true });
  const deposit = async (token: string, key: string) =>
    (await fetch(`${app.baseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': key },
      body: JSON.stringify({ amount: 50, channel: 'orange', phone: '076123456' }),
    })).status;
  try {
    const tester = await register(app.baseUrl, 'buyer');
    const stranger = await register(app.baseUrl, 'buyer');
    assert.equal(await deposit(tester.token, 'deposit-prod-01'), 503, 'nobody is named yet');
    process.env.MONIME_TEST_USERS = (await app.memDb.getUserById(tester.userId))!.email;
    assert.equal(await deposit(stranger.token, 'deposit-prod-02'), 503);
    assert.equal(await deposit(tester.token, 'deposit-prod-03'), 202);
    assert.equal(app.rail.collections.length, 1);
  } finally {
    await app.stop();
    if (before === undefined) delete process.env.MONIME_TEST_USERS;
    else process.env.MONIME_TEST_USERS = before;
  }
});

test('a live rail serves only the allowed accounts until it is opened, and never gives free top-ups', async () => {
  const names = ['MONIME_ALLOWED_USERS', 'MONIME_TEST_USERS', 'MONIME_OPEN_TO_ALL', 'ALLOW_SANDBOX_DEPOSITS'] as const;
  const before = names.map((n) => process.env[n]);
  for (const n of names) delete process.env[n];
  process.env.ALLOW_SANDBOX_DEPOSITS = 'true';
  const app = await start({ isProd: true, live: true });
  const post = async (path: string, token: string, key: string, body: unknown) =>
    (await fetch(`${app.baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': key },
      body: JSON.stringify(body),
    })).status;
  const orange = { amount: 5, channel: 'orange', phone: '076123456' };
  const advertised = async () =>
    ((await (await fetch(`${app.baseUrl}/api/auth/options`)).json()) as { mobileMoney: boolean }).mobileMoney;
  try {
    const owner = await register(app.baseUrl, 'buyer');
    const stranger = await register(app.baseUrl, 'buyer');
    assert.equal(await post('/api/wallet/deposit', owner.token, 'live-deposit-01', orange), 503, 'closed by default');
    process.env.MONIME_ALLOWED_USERS = (await app.memDb.getUserById(owner.userId))!.email;
    assert.equal(await post('/api/wallet/deposit', owner.token, 'live-deposit-02', orange), 202);
    assert.equal(await post('/api/wallet/deposit', stranger.token, 'live-deposit-03', orange), 503);
    assert.equal(await advertised(), false);
    assert.equal(
      await post('/api/wallet/deposit', owner.token, 'live-deposit-04', { amount: 5000, channel: 'bank' }), 403,
      'practice money is off next to a live rail',
    );
    assert.equal((await app.memDb.getUserById(owner.userId))!.balance, 0);
    process.env.MONIME_OPEN_TO_ALL = 'true';
    assert.equal(await post('/api/wallet/deposit', stranger.token, 'live-deposit-05', orange), 202);
    assert.equal(await advertised(), true);
  } finally {
    await app.stop();
    names.forEach((n, i) => {
      if (before[i] === undefined) delete process.env[n];
      else process.env[n] = before[i];
    });
  }
});

test('opening the app re-sends an unanswered cash-out with the same key, and asks about accepted ones', async () => {
  const app = await start();
  try {
    const user = await register(app.baseUrl, 'buyer');
    const old = new Date(Date.now() - 10 * 60_000).toISOString();
    const base = { kind: 'withdrawal' as const, userId: user.userId, network: 'africell', phone: '+23277123456', amount: 5, fee: 0.05, status: 'processing' as const, attempt: 1, createdAt: old, updatedAt: old };
    await app.memDb.insertRailMovement({ ...base, id: 'WDR-UNSENT', idempotencyKey: 'k-unsent' });
    await app.memDb.insertRailMovement({ ...base, id: 'WDR-WAITING', idempotencyKey: 'k-waiting', providerRef: 'pyt-old' });
    app.rail.payoutAnswer = 'completed';
    app.rail.laterStatus = 'completed';

    const me = await fetch(`${app.baseUrl}/api/me`, { headers: { Authorization: `Bearer ${user.token}` } });
    assert.equal(me.status, 200);
    assert.equal(app.rail.payouts.length, 1);
    assert.equal(app.rail.payouts[0].idempotencyKey, 'withdrawal-WDR-UNSENT-1');
    const byId = new Map(app.memDb.allRailMovements().map((m) => [m.id, m.status]));
    assert.equal(byId.get('WDR-UNSENT'), 'completed');
    assert.equal(byId.get('WDR-WAITING'), 'completed');

    // A second open within two minutes sends nothing more.
    await fetch(`${app.baseUrl}/api/me`, { headers: { Authorization: `Bearer ${user.token}` } });
    assert.equal(app.rail.payouts.length, 1);
  } finally {
    await app.stop();
  }
});

test('send to an Afrimoney number: paid through the rail, named as a payment, and returned if refused', async () => {
  const app = await start();
  try {
    const user = await register(app.baseUrl, 'buyer');
    await app.memDb.runInTransaction(async () => {
      await app.memDb.updateUser({ ...(await app.memDb.getUserById(user.userId))!, balance: 100 });
    });
    const post = (path: string, body: unknown) => fetch(app.baseUrl + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` },
      body: JSON.stringify(body),
    });
    await post('/api/auth/pin', { pin: '482916' });
    const send = async (amount: number) => {
      const recipient = '077555444';
      const sca = (await (await post('/api/auth/sca-authorize', { action: 'transfer', target: recipient, amount, method: 'pin', pin: '482916' })).json()) as { scaToken: string };
      return post('/api/transfers', { amount, channel: 'africell', recipient, recipientName: 'Mariama', note: 'School fees', scaToken: sca.scaToken });
    };

    const sent = await send(40);
    assert.equal(sent.status, 202, await sent.clone().text());
    const { transaction } = (await sent.json()) as { transaction: Record<string, unknown> };
    assert.deepEqual(
      [transaction.type, transaction.status, transaction.channel, transaction.counterpartyName, transaction.note],
      ['transfer_out', 'pending', 'africell', 'Mariama', 'School fees'],
    );
    assert.deepEqual([app.rail.payouts[0].to, app.rail.payouts[0].amountMinor], [{ network: 'africell', phoneE164: '+23277555444' }, 4000]);
    assert.equal((await balanceOf(app.memDb, user.userId)).balance, 59.6);
    await monime(app.baseUrl, 'payout.completed', 'pyt-1', {});
    const after = (await app.memDb.getUserTransactions(user.userId, { limit: 5, offset: 0 })).transactions;
    assert.equal(after.find((t) => t.id === transaction.id)!.status, 'completed');

    app.rail.payoutAnswer = 'refused';
    const refused = await send(20);
    assert.equal(refused.status, 502);
    assert.match(((await refused.json()) as { error: string }).error, /back in your wallet/);
    assert.equal((await balanceOf(app.memDb, user.userId)).balance, 59.6);
    assert.equal((await send(500)).status, 400);
    assert.equal(app.rail.payouts.length, 2);
  } finally {
    await app.stop();
  }
});

/** A shop with a secret key, and a caller for the /api/v1 gateway. */
async function shop(app: Awaited<ReturnType<typeof start>>) {
  const merchant = await register(app.baseUrl, 'merchant');
  const secret = 'sk_anbarr_' + 'r'.repeat(48);
  await app.memDb.insertMerchantKey({
    id: `KEY-${merchant.userId}`, ownerId: merchant.userId, label: 'Shop', publicKey: `pk_anbarr_${merchant.handle}`,
    secretKeyHash: hashSha256(secret), secretKeyPrefix: secret.slice(0, 16), webhookSecret: 'whsec_test',
    allowedOrigins: ['*'], active: true, createdAt: new Date().toISOString(),
  });
  const api = (path: string, body?: unknown, key = `k-${Math.random().toString(36).slice(2, 12)}`) =>
    fetch(`${app.baseUrl}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}`, 'Idempotency-Key': key },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { merchant, api };
}

test('a refund the network refuses is held again on the checkout, and the shop can refund again', async () => {
  const app = await start();
  try {
    const { merchant, api } = await shop(app);
    const created = await api('/api/v1/checkout/sessions', { amount: 250, title: 'Order R-1', escrow: true });
    const sessionId = ((await created.json()) as { session: { id: string } }).session.id;
    assert.equal((await api(`/api/v1/checkout/sessions/${sessionId}/pay-mobile-money`, { network: 'africell', phone: '+23277123456' })).status, 202);
    await monime(app.baseUrl, 'payment_code.completed', 'pmc-1', { amount: { currency: 'SLE', value: 25000 } });
    assert.deepEqual(await balanceOf(app.memDb, merchant.userId), { balance: 0, reserved: 250 });

    app.rail.payoutAnswer = 'refused';
    const refused = await api('/api/v1/refunds', { sessionId, amount: 50, reason: 'Item missing' });
    assert.equal(refused.status, 201, await refused.clone().text());
    assert.equal(app.rail.payouts.length, 1);
    // The customer got nothing, so the money is held for them again.
    assert.deepEqual(await balanceOf(app.memDb, merchant.userId), { balance: 0, reserved: 250 });
    const held = (await app.memDb.getCheckoutSessionById(sessionId))!;
    assert.equal(held.status, 'paid');
    assert.equal(held.escrowStatus, 'held');
    assert.equal(held.refundedAmount, 0);
    assert.equal(held.reservedAmount, 250);

    app.rail.payoutAnswer = 'processing';
    const again = await api('/api/v1/refunds', { sessionId, amount: 50, reason: 'Item missing' });
    assert.equal(again.status, 201, await again.clone().text());
    assert.equal(app.rail.payouts.length, 2);
    assert.deepEqual(app.rail.payouts[1].to, { network: 'africell', phoneE164: '+23277123456' });
    assert.deepEqual(await balanceOf(app.memDb, merchant.userId), { balance: 0, reserved: 200 });
  } finally {
    await app.stop();
  }
});

test('a checkout paid twice pays the second payment back to the phone that made it', async () => {
  const app = await start();
  try {
    const { api } = await shop(app);
    const created = await api('/api/v1/checkout/sessions', { amount: 80, title: 'Order R-2' });
    const sessionId = ((await created.json()) as { session: { id: string } }).session.id;
    assert.equal((await api(`/api/v1/checkout/sessions/${sessionId}/pay-mobile-money`, { network: 'orange', phone: '076555444' })).status, 202);

    // The buyer also paid from their wallet, and that landed first: the checkout has no payer phone.
    const open = (await app.memDb.getCheckoutSessionById(sessionId))!;
    await app.memDb.updateCheckoutSession({
      ...open, status: 'paid', paidVia: 'wallet', payerPhone: undefined, payerNetwork: undefined,
      paidAt: new Date().toISOString(), transactionId: 'TXN-WALLET',
    });

    await monime(app.baseUrl, 'payment_code.completed', 'pmc-1', { amount: { currency: 'SLE', value: 8000 } });
    assert.equal(app.rail.payouts.length, 1, 'the phone payment is paid back');
    assert.deepEqual(app.rail.payouts[0].to, { network: 'orange', phoneE164: '+23276555444' });
    assert.equal(app.rail.payouts[0].amountMinor, 8000);
    assert.equal((await app.memDb.getCheckoutSessionById(sessionId))!.status, 'paid');
  } finally {
    await app.stop();
  }
});
