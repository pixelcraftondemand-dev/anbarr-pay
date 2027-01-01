import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { MonimeRail, RailRefusedError, RailUnavailableError, type CardPaymentRequest, type CardPaymentState, type CollectionRequest, type MobileMoneyRail, type Network, type PayoutRequest, type PayoutResult } from '../server/monime';
import type { BankCardPayment, BankCardsInfo } from '../src/types';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

class CardRail implements MobileMoneyRail {
  readonly name = 'fake';
  readonly live = false;
  started: CardPaymentRequest[] = [];
  state: CardPaymentState = { status: 'processing' };
  fail: Error | null = null;
  networks(): Network[] {
    return ['orange'];
  }
  async collect(_req: CollectionRequest) {
    return { providerRef: 'pmc-1', instruction: 'Dial *715*1#' };
  }
  async payout(_req: PayoutRequest): Promise<PayoutResult> {
    return { providerRef: 'pyt-1', status: 'processing' };
  }
  async startCardPayment(req: CardPaymentRequest) {
    if (this.fail) throw this.fail;
    this.started.push(req);
    return { providerRef: `cos-${this.started.length}`, url: `https://checkout.example/${this.started.length}` };
  }
  async cardPaymentState() {
    return this.state;
  }
}

type Reply = BankCardsInfo & { error?: string; payment: BankCardPayment; snapshot: { user: { balance: number }; transactions: Array<{ type: string; channel: string; counterpartyName: string }> } };

async function setUp(rail: MobileMoneyRail | null = new CardRail()) {
  process.env.CRON_SECRET = 'cards-test-cron-secret';
  const db = new MemoryAnbarrDatabase().asAnbarrDatabase();
  const { app, close } = await createServerApp({ db, isProd: false, attachVite: false, disableWorker: true, mobileMoneyRail: rail });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = `http://127.0.0.1:${addr.port}`;
  const people: Record<string, { token: string; id: string }> = {};
  const call = async (who: string, method: string, path: string, body?: unknown, key?: string) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(people[who] ? { Authorization: `Bearer ${people[who].token}` } : {}), ...(key ? { 'Idempotency-Key': key } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Reply };
  };
  for (const [i, handle] of ['amie', 'bockarie'].entries()) {
    const res = await call('', 'POST', '/api/auth/register', { name: `Person ${handle}`, handle, email: `${handle}@example.com`, phone: `+2327655501${i}`, role: 'buyer', password: 'StrongPassword123!' });
    people[handle] = { token: (res.body as unknown as { token: string }).token, id: (await db.getUserByEmailOrHandle(handle))!.id };
  }
  const user = async (who: string) => (await db.getUserById(people[who].id))!;
  const change = async (who: string, to: object) => {
    const u = await user(who);
    await db.runInTransaction(() => db.updateUser({ ...u, ...to }));
  };
  const sweep = async () => (await fetch(`${base}/api/internal/frequent-sweep`, { method: 'POST', headers: { Authorization: 'Bearer cards-test-cron-secret' } })).json() as Promise<{ cards: number }>;
  let n = 0;
  const pay = (who: string, amount: number, key = `attempt-number-${(n += 1)}`) => call(who, 'POST', '/api/bank-cards/pay', { amount }, key);
  return {
    db, base, call, pay, user, change, sweep, people,
    done: async () => {
      await close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('the first card payment adds the money and the card, once', async () => {
  const rail = new CardRail();
  const t = await setUp(rail);
  try {
    const before = (await t.user('amie')).balance;
    const empty = await t.call('amie', 'GET', '/api/bank-cards');
    assert.equal(empty.body.available, true);
    assert.deepEqual(empty.body.cards, []);

    const started = await t.pay('amie', 250);
    assert.equal(started.status, 201, started.body.error);
    assert.equal(started.body.payment.url, 'https://checkout.example/1');
    assert.equal(rail.started[0].amountMinor, 25_000);
    assert.match(rail.started[0].returnUrl, /\/api\/bank-cards\/return$/);

    const path = `/api/bank-cards/payments/${started.body.payment.id}`;
    assert.equal((await t.call('amie', 'GET', path)).body.payment.status, 'processing');
    assert.equal((await t.user('amie')).balance, before);

    rail.state = { status: 'completed', amountMinor: 25_000, currency: 'SLE', card: { scheme: 'visa', last4: '4242' } };
    // The app asks twice at the same moment, and the timed job looks too.
    const [one, two] = await Promise.all([t.call('amie', 'GET', path), t.call('amie', 'GET', path), t.sweep()]);
    assert.equal(one.body.payment.status, 'completed');
    assert.equal(two.body.payment.status, 'completed');
    assert.equal((await t.user('amie')).balance, before + 250);
    assert.equal(one.body.payment.url, null);
    const tx = one.body.snapshot.transactions.filter((x) => x.channel === 'card');
    assert.deepEqual(tx.map((x) => [x.type, x.counterpartyName]), [['deposit', 'Visa •••• 4242']]);

    const info = (await t.call('amie', 'GET', '/api/bank-cards')).body;
    assert.deepEqual(info.cards.map((c) => [c.scheme, c.last4]), [['visa', '4242']]);
    assert.equal(info.leftToday, 5_000 - 250);

    // The same card again is still one card.
    const again = await t.pay('amie', 250);
    await t.call('amie', 'GET', `/api/bank-cards/payments/${again.body.payment.id}`);
    const cards = (await t.call('amie', 'GET', '/api/bank-cards')).body.cards;
    assert.equal(cards.length, 1);
    assert.equal((await t.user('amie')).balance, before + 500);

    // Someone else sees neither the payment nor the card, and cannot remove it.
    assert.equal((await t.call('bockarie', 'GET', path)).status, 404);
    assert.deepEqual((await t.call('bockarie', 'GET', '/api/bank-cards')).body.cards, []);
    await t.call('bockarie', 'DELETE', `/api/bank-cards/${cards[0].id}`);
    assert.equal((await t.call('amie', 'GET', '/api/bank-cards')).body.cards.length, 1);
    assert.deepEqual((await t.call('amie', 'DELETE', `/api/bank-cards/${cards[0].id}`)).body.cards, []);
  } finally {
    await t.done();
  }
});

test('someone who pays and never comes back still gets the money', async () => {
  const rail = new CardRail();
  const t = await setUp(rail);
  try {
    const before = (await t.user('amie')).balance;
    await t.pay('amie', 100);
    assert.equal((await t.sweep()).cards, 0);
    rail.state = { status: 'completed', amountMinor: 10_000, currency: 'SLE' };
    assert.equal((await t.sweep()).cards, 1);
    assert.equal((await t.sweep()).cards, 0);
    assert.equal((await t.user('amie')).balance, before + 100);
    // The payment company did not say which card, so none is listed.
    assert.deepEqual((await t.call('amie', 'GET', '/api/bank-cards')).body.cards, []);
  } finally {
    await t.done();
  }
});

test('an unfinished payment or a different amount adds nothing', async () => {
  const rail = new CardRail();
  const t = await setUp(rail);
  try {
    const before = (await t.user('amie')).balance;
    const left = await t.pay('amie', 100);
    rail.state = { status: 'failed' };
    const ended = await t.call('amie', 'GET', `/api/bank-cards/payments/${left.body.payment.id}`);
    assert.equal(ended.body.payment.status, 'failed');
    assert.match(ended.body.payment.failureReason!, /Nothing was added/);

    const wrong = await t.pay('amie', 100);
    rail.state = { status: 'completed', amountMinor: 1_000_000, currency: 'SLE', card: { scheme: 'visa', last4: '4242' } };
    assert.equal((await t.call('amie', 'GET', `/api/bank-cards/payments/${wrong.body.payment.id}`)).body.payment.status, 'processing');
    rail.state = { status: 'completed', amountMinor: 10_000, currency: 'USD' };
    await t.sweep();
    assert.equal((await t.user('amie')).balance, before);
    assert.deepEqual((await t.call('amie', 'GET', '/api/bank-cards')).body.cards, []);
  } finally {
    await t.done();
  }
});

test('limits: amount, day, wallet, and payments still open', async () => {
  const rail = new CardRail();
  const t = await setUp(rail);
  try {
    for (const amount of [0, 9.99, -50, Number.NaN, 2_500.01]) assert.equal((await t.pay('amie', amount)).status, 400, String(amount));
    assert.equal((await t.pay('amie', 2_500)).status, 201);
    assert.equal((await t.pay('amie', 2_500)).status, 201);
    const third = await t.pay('amie', 10);
    assert.equal(third.status, 400);
    assert.match(third.body.error!, /limit for today/);
    // An approved ID raises it.
    await t.change('amie', { kycTier: 'verified', idReference: 'NIN-123456' });
    assert.equal((await t.pay('amie', 10_000)).status, 201);

    await t.change('bockarie', { balance: 24_950 });
    assert.equal((await t.pay('bockarie', 100)).status, 400);
    assert.equal(rail.started.length, 3);
  } finally {
    await t.done();
  }
});

test('a double tap opens one payment', async () => {
  const rail = new CardRail();
  const t = await setUp(rail);
  try {
    const [a, b] = await Promise.all([t.pay('amie', 50, 'same-attempt-key'), t.pay('amie', 50, 'same-attempt-key')]);
    assert.equal(a.body.payment.id, b.body.payment.id);
    assert.equal(rail.started.length, 1);
  } finally {
    await t.done();
  }
});

test('when the payment company refuses, it says so and nothing stays open', async () => {
  const rail = new CardRail();
  const t = await setUp(rail);
  try {
    rail.fail = new RailRefusedError('Monime refused the request (HTTP 403): card is disabled');
    const refused = await t.pay('amie', 50);
    assert.equal(refused.status, 503);
    assert.match(refused.body.error!, /not switched cards on/);
    assert.doesNotMatch(refused.body.error!, /403/);
    rail.fail = new RailUnavailableError('down');
    assert.match((await t.pay('amie', 50)).body.error!, /Try again in a moment/);
    assert.equal(await t.db.countPaymentsInProgress(t.people.amie.id), 0);
  } finally {
    await t.done();
  }
});

test('without a payment company, cards are off; the return page needs no sign-in', async () => {
  const t = await setUp(null);
  try {
    assert.equal((await t.call('amie', 'GET', '/api/bank-cards')).body.available, false);
    assert.equal((await t.pay('amie', 50)).status, 503);
    assert.equal((await fetch(`${t.base}/api/bank-cards`)).status, 401);
    // The card page sends people back with a form, not a link.
    for (const method of ['GET', 'POST']) {
      const res = await fetch(`${t.base}/api/bank-cards/return?status=completed`, { method, headers: { Origin: 'https://checkout.example' } });
      assert.equal(res.status, 200);
      assert.match(await res.text(), /You can close this page/);
    }
  } finally {
    await t.done();
  }
});

test('Monime: a card-only page, and the payment read back from Monime itself', async () => {
  const seen: Array<{ url: string; init: RequestInit }> = [];
  const answers: Record<string, unknown> = {
    'POST /v1/checkout-sessions': { id: 'cos-9', status: 'pending', redirectUrl: 'https://checkout.monime.io/cos-9' },
    'GET /v1/checkout-sessions/cos-9': { id: 'cos-9', status: 'completed', orderNumber: '8811', lineItems: { data: [{ quantity: 1, price: { currency: 'SLE', value: 12_550 } }] } },
    'GET /v1/payments?orderNumber=8811&limit=10': [{ status: 'completed', channel: { type: 'card', scheme: 'mastercard', last4: '5100' } }],
  };
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    seen.push({ url, init });
    const result = answers[`${init.method ?? 'GET'} ${url.replace('https://api.example', '')}`];
    return new Response(JSON.stringify({ success: true, result }), { status: 200 });
  }) as unknown as typeof fetch;
  const rail = new MonimeRail({ baseUrl: 'https://api.example', accessToken: 'token', spaceId: 'spc', apiVersion: 'caph.2025-08-23', timeoutMs: 1000, codeDuration: 'PT30M' } as ConstructorParameters<typeof MonimeRail>[0], fetchImpl);
  const page = await rail.startCardPayment({ reference: 'DEP-1', amountMinor: 12_550, currency: 'SLE', idempotencyKey: 'k-1', label: 'Add money', returnUrl: 'https://a.example/r', cancelUrl: 'https://a.example/c' });
  assert.deepEqual(page, { providerRef: 'cos-9', url: 'https://checkout.monime.io/cos-9' });
  const sent = JSON.parse(String(seen[0].init.body));
  assert.deepEqual(sent.paymentOptions, { card: { disable: false }, bank: { disable: true }, momo: { disable: true }, wallet: { disable: true } });
  assert.equal(sent.lineItems[0].price.value, 12_550);
  assert.deepEqual(await rail.cardPaymentState('cos-9'), { status: 'completed', amountMinor: 12_550, currency: 'SLE', card: { scheme: 'mastercard', last4: '5100' } });
  answers['GET /v1/checkout-sessions/cos-9'] = { status: 'expired' };
  assert.deepEqual(await rail.cardPaymentState('cos-9'), { status: 'failed' });
  answers['GET /v1/checkout-sessions/cos-9'] = { status: 'pending' };
  assert.deepEqual(await rail.cardPaymentState('cos-9'), { status: 'processing' });
});

test('card money waits three days before it can leave the wallet', async () => {
  const rail = new CardRail();
  const t = await setUp(rail);
  try {
    const before = (await t.user('amie')).balance;
    const theirs = (await t.user('bockarie')).balance;
    const started = await t.pay('amie', 250);
    rail.state = { status: 'completed', amountMinor: 25_000, currency: 'SLE', card: { scheme: 'visa', last4: '4242' } };
    await t.call('amie', 'GET', `/api/bank-cards/payments/${started.body.payment.id}`);
    assert.equal((await t.user('amie')).balance, before + 250);

    assert.equal((await t.call('amie', 'POST', '/api/auth/pin', { pin: '4829' })).status, 200);
    let n = 0;
    const send = async (amount: number) => {
      const sca = await t.call('amie', 'POST', '/api/auth/sca-authorize', { action: 'transfer', target: '@bockarie', amount, method: 'pin', pin: '4829' });
      assert.equal(sca.status, 200, sca.body.error);
      const token = (sca.body as unknown as { scaToken: string }).scaToken;
      return t.call('amie', 'POST', '/api/transfers', { amount, channel: 'anbarr', recipient: '@bockarie', note: 'Card money', useEscrow: false, scaToken: token }, `card-hold-send-${(n += 1)}`);
    };

    // Straight after the top-up, the card money stays put and nothing moves.
    const early = await send(250);
    assert.equal(early.status, 400);
    assert.match(early.body.error ?? '', /you added from a card/);
    assert.equal((await t.user('amie')).balance, before + 250);
    assert.equal((await t.user('bockarie')).balance, theirs);

    // Three days after it arrived, it can go.
    const m = (await t.db.getRailMovement(started.body.payment.id))!;
    const past = new Date(Date.now() - 3 * 86_400_000 - 60_000).toISOString();
    await t.db.updateRailMovement({ ...m, createdAt: past, updatedAt: past });
    const later = await send(250);
    assert.equal(later.status, 201, later.body.error);
    assert.equal((await t.user('bockarie')).balance, theirs + 250);
  } finally {
    await t.done();
  }
});
