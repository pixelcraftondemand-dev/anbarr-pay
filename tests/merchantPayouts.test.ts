import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { hashSha256 } from '../server/security';
import { payoutFee, parsePayoutRequest } from '../server/merchantPayouts';
import {
  RailUnavailableError,
  signMonimeBody,
  type CollectionRequest,
  type MobileMoneyRail,
  type Network,
  type PayoutRequest,
  type PayoutResult,
} from '../server/monime';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

/**
 * ABU Marketplace pays its sellers from its own Anbarr Pay balance: to a seller's Anbarr Pay
 * wallet, or to an Orange Money / Afrimoney number through the rail. Never twice for one key or
 * one reference, never past the limits, and the shop hears the outcome by webhook.
 */

const SECRET = 'sk_anbarr_' + 'p'.repeat(48);
const OTHER_SECRET = 'sk_anbarr_' + 'q'.repeat(48);
const MONIME_SECRET = 'monime-webhook-secret-for-tests-0123456789';
process.env.MONIME_WEBHOOK_SECRET = MONIME_SECRET;

class FakeRail implements MobileMoneyRail {
  readonly name = 'fake';
  readonly live = false;
  payouts: PayoutRequest[] = [];
  payoutAnswer: 'processing' | 'unreachable' = 'processing';
  private n = 0;
  networks(): Network[] {
    return ['orange', 'africell'];
  }
  async collect(_req: CollectionRequest) {
    return { providerRef: `pmc-${++this.n}`, instruction: 'Dial' };
  }
  async payout(req: PayoutRequest): Promise<PayoutResult> {
    this.payouts.push(req);
    if (this.payoutAnswer === 'unreachable') throw new RailUnavailableError('timeout');
    return { providerRef: `pyt-${++this.n}`, status: 'processing' };
  }
  async payoutStatus(providerRef: string): Promise<PayoutResult> {
    return { providerRef, status: 'processing' };
  }
}

async function start(env: Record<string, string> = {}) {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  const memDb = new MemoryAnbarrDatabase();
  const rail = new FakeRail();
  const { app, close } = await createServerApp({
    db: memDb.asAnbarrDatabase(),
    isProd: false,
    attachVite: false,
    disableWorker: true,
    mobileMoneyRail: rail,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const call = async (method: string, path: string, token: string, body?: unknown, key?: string) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    if (key) headers['Idempotency-Key'] = key;
    const res = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };

  let n = 0;
  const register = async (role: 'buyer' | 'merchant', phone: string) => {
    n += 1;
    const handle = `po${role}${n}`;
    const res = await call('POST', '/api/auth/register', '', {
      name: `User ${handle}`, handle, email: `${handle}@example.com`, phone, role, password: 'StrongPassword123!',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    await call('PATCH', '/api/me/kyc', res.body.token, { phone, idReference: `NIN-PO${n}-00${n}` });
    return { token: res.body.token as string, userId: res.body.snapshot.user.id as string, handle };
  };

  const abu = await register('merchant', '+23276700001');
  const seller = await register('buyer', '+23277700002');
  const otherShop = await register('merchant', '+23276700003');
  await memDb.insertMerchantKey({
    id: 'KEY-ABU', ownerId: abu.userId, label: 'ABU', publicKey: 'pk_anbarr_abu',
    secretKeyHash: hashSha256(SECRET), secretKeyPrefix: SECRET.slice(0, 16), webhookSecret: 'whsec_test',
    allowedOrigins: [], webhookUrl: 'sandbox://inbox', active: true, createdAt: new Date().toISOString(),
  });
  await memDb.insertMerchantKey({
    id: 'KEY-OTHER', ownerId: otherShop.userId, label: 'Other', publicKey: 'pk_anbarr_other',
    secretKeyHash: hashSha256(OTHER_SECRET), secretKeyPrefix: OTHER_SECRET.slice(0, 16), webhookSecret: 'whsec_other',
    allowedOrigins: [], active: true, createdAt: new Date().toISOString(),
  });
  // An endpoint made before payout events existed: it still hears them, being the key's own webhook.
  await memDb.insertWebhookEndpoint({
    id: 'WHK-ABU', ownerId: abu.userId, label: 'ABU', url: 'sandbox://inbox', mode: 'sandbox_inbox',
    secret: 'whsec_anbarr_test', secretPrefix: 'whsec', events: ['payment.succeeded'], active: true,
    createdAt: new Date().toISOString(),
  });
  const setMoney = async (userId: string, balance: number, kycTier: 'standard' | 'verified' = 'verified') => {
    await memDb.runInTransaction(async () => {
      const u = (await memDb.getUserById(userId))!;
      await memDb.updateUser({ ...u, balance, kycTier });
    });
  };
  await setMoney(abu.userId, 1000);
  await setMoney(otherShop.userId, 1000);

  const balance = async (userId: string) => (await memDb.getUserById(userId))!.balance;
  let keys = 0;
  const pay = (body: unknown, key = `payout-key-${++keys}`, token = SECRET) => call('POST', '/api/v1/payouts', token, body, key);
  const payoutEvents = async () =>
    (await memDb.getDeliveriesForUser(abu.userId, 40))
      .map((d) => JSON.parse(d.payloadJson))
      .filter((e) => String(e.type).startsWith('payout.'));
  const monime = async (name: string, objectId: string, data: Record<string, unknown> = {}) => {
    const t = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({
      apiVersion: 'caph.2025-08-23',
      event: { id: `wke-${Math.random().toString(36).slice(2)}`, name, timestamp: t },
      object: { id: objectId, type: 'payout' },
      data: { id: objectId, ...data },
    });
    return fetch(`${baseUrl}/api/webhooks/monime`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'monime-signature': `t=${t},v1=${signMonimeBody(MONIME_SECRET, t, body)}` },
      body,
    });
  };
  const providerRefOf = (payoutId: string) =>
    memDb.allRailMovements().find((m) => m.idempotencyKey === `merchant-payout:${payoutId}`)?.providerRef;

  return {
    memDb, rail, abu, seller, otherShop, call, pay, balance, setMoney, payoutEvents, monime, providerRefOf,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      close();
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    },
  };
}

const ALLOW = { MERCHANT_PAYOUTS_ALLOWED: 'poMerchant1@example.com' };

test('fees: wallet payouts are free; mobile money costs 1%, on top or out of the amount', () => {
  const onePercent = (a: number) => Math.round(a) / 100;
  assert.deepEqual(payoutFee('anbarr_wallet', 200, 'merchant', onePercent), { amount: 200, fee: 0, debit: 200 });
  assert.deepEqual(payoutFee('mobile_money', 100, 'merchant', onePercent), { amount: 100, fee: 1, debit: 101 });
  assert.deepEqual(payoutFee('mobile_money', 100, 'recipient', onePercent), { amount: 99, fee: 1, debit: 100 });
  assert.throws(() => parsePayoutRequest({ amount: 10, destination: { type: 'bank' } }), /destination.type/);
  assert.throws(() => parsePayoutRequest({ amount: -5, destination: { type: 'anbarr_wallet', account: 'x' } }), /positive/);
  assert.throws(() => parsePayoutRequest({ amount: 5, feeBearer: 'abu', destination: { type: 'anbarr_wallet', account: 'x' } }), /feeBearer/);
});

test('only merchants turned on for payouts may pay out', async () => {
  const app = await start({ MERCHANT_PAYOUTS_ALLOWED: '' });
  try {
    const res = await app.pay({ amount: 50, destination: { type: 'anbarr_wallet', account: '+23277700002' } });
    assert.equal(res.status, 403);
    assert.match(res.body.error, /not enabled/);
    assert.equal(await app.balance(app.abu.userId), 1000);
    assert.equal(await app.balance(app.seller.userId), 0);
    // No key, no payout.
    assert.equal((await app.call('POST', '/api/v1/payouts', SECRET, { amount: 5 })).status, 400);
  } finally {
    await app.stop();
  }
});

test('to a seller\'s wallet: paid at once, once per key and once per reference, and the shop is told', async () => {
  const app = await start(ALLOW);
  try {
    const body = {
      amount: 200,
      destination: { type: 'anbarr_wallet', account: '077 700002' },
      reference: 'abu-wd-1',
      description: 'ABU Marketplace earnings',
      metadata: { withdrawal_id: 'wd-1' },
    };
    const first = await app.pay(body, 'abu-withdrawal-wd-1');
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const payout = first.body.payout;
    assert.equal(payout.status, 'completed');
    assert.equal(payout.amount, 200);
    assert.equal(payout.fee, 0);
    assert.equal(payout.destination.type, 'anbarr_wallet');
    assert.equal(payout.destination.handle, '@' + app.seller.handle);
    assert.equal(await app.balance(app.abu.userId), 800);
    assert.equal(await app.balance(app.seller.userId), 200);

    // A retry after a lost answer is the same payout.
    const again = await app.pay(body, 'abu-withdrawal-wd-1');
    assert.equal(again.status, 200);
    assert.equal(again.body.payout.id, payout.id);
    assert.equal(await app.balance(app.abu.userId), 800);
    // The same key for something else is a client bug.
    assert.equal((await app.pay({ ...body, amount: 300 }, 'abu-withdrawal-wd-1')).status, 409);
    // The same withdrawal under a new key is still paid only once.
    assert.equal((await app.pay(body, 'abu-withdrawal-wd-1-retry')).status, 409);
    assert.equal(await app.balance(app.seller.userId), 200);

    const events = await app.payoutEvents();
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'payout.completed');
    assert.equal(events[0].data.id, payout.id);
    assert.equal(events[0].data.reference, 'abu-wd-1');

    // Status lookup, list by reference, and nobody else's payouts.
    assert.equal((await app.call('GET', `/api/v1/payouts/${payout.id}`, SECRET)).body.payout.status, 'completed');
    assert.equal((await app.call('GET', '/api/v1/payouts?reference=abu-wd-1', SECRET)).body.payouts.length, 1);
    assert.equal((await app.call('GET', `/api/v1/payouts/${payout.id}`, OTHER_SECRET)).status, 404);

    // Unknown wallet, and the merchant's own.
    assert.equal((await app.pay({ amount: 5, destination: { type: 'anbarr_wallet', account: '+23279999999' } })).status, 404);
    assert.equal((await app.pay({ amount: 5, destination: { type: 'anbarr_wallet', account: '+23276700001' } })).status, 400);
  } finally {
    await app.stop();
  }
});

test('to Orange Money: merchant pays the 1% fee by default; a failed payout gives everything back', async () => {
  const app = await start(ALLOW);
  try {
    const sent = await app.pay({ amount: 100, destination: { type: 'mobile_money', phone: '076555444' }, reference: 'abu-wd-2' });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    assert.equal(sent.body.payout.status, 'processing');
    assert.deepEqual([sent.body.payout.amount, sent.body.payout.fee, sent.body.payout.debit], [100, 1, 101]);
    assert.equal(sent.body.payout.destination.network, 'orange');
    assert.equal(app.rail.payouts.at(-1)!.amountMinor, 10_000, 'the phone gets the whole amount');
    assert.equal(await app.balance(app.abu.userId), 899);

    // Monime confirms: the payout completes and the shop is told once.
    const ref = app.providerRefOf(sent.body.payout.id)!;
    assert.equal((await app.monime('payout.completed', ref)).status, 200);
    let view = (await app.call('GET', `/api/v1/payouts/${sent.body.payout.id}`, SECRET)).body.payout;
    assert.equal(view.status, 'completed');
    assert.ok(view.completedAt);
    await app.monime('payout.completed', ref);
    assert.deepEqual((await app.payoutEvents()).map((e) => e.type), ['payout.completed']);

    // The seller pays the fee: the phone gets 99, ABU is debited 100.
    const net = await app.pay({ amount: 100, feeBearer: 'recipient', destination: { type: 'mobile_money', phone: '+23230123456', network: 'africell' }, reference: 'abu-wd-3' });
    assert.equal(net.status, 201, JSON.stringify(net.body));
    assert.deepEqual([net.body.payout.amount, net.body.payout.fee, net.body.payout.debit], [99, 1, 100]);
    assert.equal(app.rail.payouts.at(-1)!.amountMinor, 9_900);
    assert.equal(await app.balance(app.abu.userId), 799);

    // The network refuses: ABU gets the amount and the fee back, the shop hears payout.failed,
    // and the same withdrawal may be tried again.
    await app.monime('payout.failed', app.providerRefOf(net.body.payout.id)!, { failureDetail: { code: 'provider_account_blocked' } });
    view = (await app.call('GET', `/api/v1/payouts/${net.body.payout.id}`, SECRET)).body.payout;
    assert.equal(view.status, 'failed');
    assert.match(view.failureReason, /provider_account_blocked/);
    assert.equal(await app.balance(app.abu.userId), 899);
    assert.deepEqual((await app.payoutEvents()).map((e) => e.type).sort(), ['payout.completed', 'payout.failed']);
    const retry = await app.pay({ amount: 100, feeBearer: 'recipient', destination: { type: 'mobile_money', phone: '+23230123456' }, reference: 'abu-wd-3' });
    assert.equal(retry.status, 201, 'a failed reference can be paid again');

    // QMoney is not supported.
    assert.equal((await app.pay({ amount: 10, destination: { type: 'mobile_money', phone: '+23231123456' } })).status, 400);
  } finally {
    await app.stop();
  }
});

test('limits: per payout, per day, the merchant\'s balance and KYC tier, and the recipient\'s cap', async () => {
  const app = await start({ ...ALLOW, MERCHANT_PAYOUT_MAX_SLE: '500', MERCHANT_PAYOUT_DAILY_MAX_SLE: '700' });
  try {
    const wallet = { type: 'anbarr_wallet', account: app.seller.handle };
    assert.equal((await app.pay({ amount: 501, destination: wallet })).status, 400);
    assert.equal((await app.pay({ amount: 400, destination: wallet })).status, 201);
    const overDay = await app.pay({ amount: 400, destination: wallet });
    assert.equal(overDay.status, 403);
    assert.match(overDay.body.error, /24 hours/);

    await app.setMoney(app.abu.userId, 50);
    const short = await app.pay({ amount: 100, destination: wallet });
    assert.equal(short.status, 402);

    // A standard-tier merchant keeps the standard limit of SLE 2,500 per transaction.
    await app.setMoney(app.abu.userId, 5000, 'standard');
    process.env.MERCHANT_PAYOUT_MAX_SLE = '10000';
    process.env.MERCHANT_PAYOUT_DAILY_MAX_SLE = '100000';
    const tier = await app.pay({ amount: 3000, destination: wallet });
    assert.equal(tier.status, 403, JSON.stringify(tier.body));

    // A standard-tier seller can hold at most SLE 25,000.
    await app.setMoney(app.abu.userId, 5000, 'verified');
    await app.setMoney(app.seller.userId, 24_900, 'standard');
    const cap = await app.pay({ amount: 200, destination: wallet });
    assert.equal(cap.status, 409, JSON.stringify(cap.body));
    assert.equal(await app.balance(app.abu.userId), 5000, 'nothing moved on any refusal');
  } finally {
    await app.stop();
  }
});

test('quote shows the fee before paying', async () => {
  const app = await start(ALLOW);
  try {
    const q = await app.call('GET', '/api/v1/payouts/quote?amount=250&destination=mobile_money&feeBearer=recipient', SECRET);
    assert.equal(q.status, 200);
    assert.deepEqual([q.body.quote.amount, q.body.quote.fee, q.body.quote.debit], [247.5, 2.5, 250]);
    const w = await app.call('GET', '/api/v1/payouts/quote?amount=250&destination=anbarr_wallet', SECRET);
    assert.deepEqual([w.body.quote.amount, w.body.quote.fee, w.body.quote.debit], [250, 0, 250]);
  } finally {
    await app.stop();
  }
});

// ---------------- wallet links ----------------

const PIN = '482916';

test('wallet link: the seller approves in the app with their PIN, then payouts go to that account only', async () => {
  const app = await start(ALLOW);
  try {
    assert.equal((await app.call('POST', '/api/auth/pin', app.seller.token, { pin: PIN })).status, 200);

    const asked = await app.call('POST', '/api/v1/wallet-links', SECRET, { account: '077 700002', reference: 'abu-seller-9' });
    assert.equal(asked.status, 201, JSON.stringify(asked.body));
    const link = asked.body.walletLink;
    assert.equal(link.status, 'pending');
    assert.equal(link.account, null);
    assert.equal(link.reference, 'abu-seller-9');

    // A number with no account gets the same answer, so the endpoint cannot check numbers.
    const unknown = await app.call('POST', '/api/v1/wallet-links', SECRET, { account: '079 999999' });
    assert.equal(unknown.status, 201);
    assert.deepEqual(Object.keys(unknown.body.walletLink).sort(), Object.keys(link).sort());
    assert.equal(unknown.body.walletLink.status, 'pending');

    // The request shows in the seller's app, and nowhere else.
    const inbox = await app.call('GET', '/api/wallet-links', app.seller.token);
    assert.equal(inbox.body.requests.length, 1);
    assert.equal(inbox.body.requests[0].id, link.id);
    assert.equal(inbox.body.requests[0].merchantName, `User ${app.abu.handle}`);
    assert.equal((await app.call('GET', '/api/wallet-links', app.otherShop.token)).body.requests.length, 0);

    // Not approved yet: nothing is paid.
    const early = await app.pay({ amount: 50, destination: { type: 'anbarr_wallet', linkId: link.id } });
    assert.equal(early.status, 409);
    assert.equal(await app.balance(app.seller.userId), 0);

    // Someone else cannot answer it, and a wrong PIN does not approve it.
    assert.equal((await app.call('POST', `/api/wallet-links/${link.id}/approve`, app.otherShop.token, { pin: PIN })).status, 400);
    assert.notEqual((await app.call('POST', `/api/wallet-links/${link.id}/approve`, app.seller.token, { pin: '135790' })).status, 200);
    assert.equal((await app.call('GET', `/api/v1/wallet-links/${link.id}`, SECRET)).body.walletLink.status, 'pending');

    const ok = await app.call('POST', `/api/wallet-links/${link.id}/approve`, app.seller.token, { pin: PIN });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await app.call('POST', `/api/wallet-links/${link.id}/approve`, app.seller.token, { pin: PIN })).status, 409);

    const seen = await app.call('GET', `/api/v1/wallet-links/${link.id}`, SECRET);
    assert.equal(seen.body.walletLink.status, 'approved');
    assert.equal(seen.body.walletLink.account.handle, '@' + app.seller.handle);
    // Another merchant cannot see or use it.
    assert.equal((await app.call('GET', `/api/v1/wallet-links/${link.id}`, OTHER_SECRET)).status, 404);

    const paid = await app.pay({ amount: 120, destination: { type: 'anbarr_wallet', linkId: link.id }, reference: 'abu-wd-link-1' }, 'link-key-1');
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    assert.equal(paid.body.payout.destination.linkId, link.id);
    assert.equal(paid.body.payout.destination.handle, '@' + app.seller.handle);
    assert.equal(await app.balance(app.seller.userId), 120);
    assert.equal(await app.balance(app.abu.userId), 880);

    // The same key through another link is a different payout.
    const replay = await app.pay({ amount: 120, destination: { type: 'anbarr_wallet', linkId: 'WL-OTHER' }, reference: 'abu-wd-link-1' }, 'link-key-1');
    assert.equal(replay.status, 409);

    // Once the shop revokes the link, it pays nobody.
    assert.equal((await app.call('DELETE', `/api/v1/wallet-links/${link.id}`, SECRET)).body.walletLink.status, 'revoked');
    const after = await app.pay({ amount: 10, destination: { type: 'anbarr_wallet', linkId: link.id } });
    assert.equal(after.status, 409);
    assert.equal(await app.balance(app.seller.userId), 120);
  } finally {
    await app.stop();
  }
});

test('wallet link: a declined, foreign or unknown link pays nobody, and only payout merchants may ask', async () => {
  const app = await start(ALLOW);
  try {
    const asked = await app.call('POST', '/api/v1/wallet-links', SECRET, { account: '@' + app.seller.handle });
    const id = asked.body.walletLink.id;
    assert.equal((await app.call('POST', `/api/wallet-links/${id}/decline`, app.seller.token)).status, 200);
    assert.equal((await app.call('GET', `/api/v1/wallet-links/${id}`, SECRET)).body.walletLink.status, 'declined');
    assert.equal((await app.pay({ amount: 10, destination: { type: 'anbarr_wallet', linkId: id } })).status, 409);
    assert.equal((await app.pay({ amount: 10, destination: { type: 'anbarr_wallet', linkId: 'WL-NOPE' } })).status, 404);
    assert.equal(await app.balance(app.seller.userId), 0);

    // The other shop is not turned on for payouts, so it cannot send requests to people's apps.
    const refused = await app.call('POST', '/api/v1/wallet-links', OTHER_SECRET, { account: '077 700002' });
    assert.equal(refused.status, 403);
    assert.equal((await app.call('GET', '/api/wallet-links', app.seller.token)).body.requests.length, 0);
  } finally {
    await app.stop();
  }
});

test('a phone number two accounts share pays nobody and asks nobody', async () => {
  const app = await start(ALLOW);
  try {
    // A second account holds the same number, stored in another spelling.
    await app.memDb.runInTransaction(async () => {
      const other = (await app.memDb.getUserById(app.otherShop.userId))!;
      await app.memDb.updateUser({ ...other, phone: '077700002' });
    });

    const byPhone = await app.pay({ amount: 50, destination: { type: 'anbarr_wallet', account: '+23277700002' } });
    assert.equal(byPhone.status, 404, JSON.stringify(byPhone.body));
    assert.match(byPhone.body.error, /linkId/);
    assert.equal(await app.balance(app.seller.userId), 0);
    assert.equal(await app.balance(app.otherShop.userId), 1000);

    const asked = await app.call('POST', '/api/v1/wallet-links', SECRET, { account: '077 700002' });
    assert.equal(asked.status, 201);
    assert.equal((await app.call('GET', '/api/wallet-links', app.seller.token)).body.requests.length, 0);
    assert.equal((await app.call('GET', '/api/wallet-links', app.otherShop.token)).body.requests.length, 0);

    // An @handle still names exactly one account.
    const byHandle = await app.pay({ amount: 50, destination: { type: 'anbarr_wallet', account: '@' + app.seller.handle } });
    assert.equal(byHandle.status, 201, JSON.stringify(byHandle.body));
    assert.equal(await app.balance(app.seller.userId), 50);
  } finally {
    await app.stop();
  }
});
