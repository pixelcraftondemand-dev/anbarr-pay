import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { DlocalVault, VaultRefusedError, VaultUnavailableError, dlocalConfigFromEnv, dlocalSignature, paymentFrom, type CardVault, type SavedVaultCard, type VaultCharge, type VaultPayer, type VaultPayment } from '../server/dlocal';
import type { BankCard, BankCardPayment, BankCardsInfo } from '../src/types';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

/** Stands in for dLocal: keeps cards by ID and answers charges the way a test says. */
class FakeVault implements CardVault {
  readonly name = 'fake-vault';
  readonly live = false;
  saved: Array<{ token: string; holderName: string; payer: VaultPayer }> = [];
  deleted: string[] = [];
  charges: VaultCharge[] = [];
  card: Omit<SavedVaultCard, 'cardId'> = { scheme: 'visa', last4: '4242', expMonth: 12, expYear: 2031 };
  /** What a new charge answers. */
  answer: 'paid' | 'check' | 'declined' | 'refused' | 'silent' = 'paid';
  /** What the card company says when asked about a payment later. */
  later: Record<string, VaultPayment> = {};
  private n = 0;

  cardField() {
    return { key: 'fields-key', script: 'https://js-sandbox.dlocal.com' };
  }
  async saveCard(req: { token: string; holderName: string; payer: VaultPayer }) {
    this.saved.push(req);
    this.n += 1;
    return { cardId: `CID-${this.n}`, ...this.card };
  }
  async chargeCard(req: VaultCharge): Promise<VaultPayment> {
    this.charges.push(req);
    const paymentId = `D-${this.charges.length}`;
    const base = { paymentId, orderId: req.orderId, amountMinor: req.amountMinor, currency: 'SLE', card: { scheme: 'visa' as const, last4: '4242' } };
    if (this.answer === 'refused') throw new VaultRefusedError('HTTP 400', 'no');
    if (this.answer === 'silent') {
      this.later[paymentId] = { ...base, status: 'completed' };
      throw new VaultUnavailableError('timed out');
    }
    if (this.answer === 'declined') return { ...base, status: 'failed', failureReason: 'There is not enough money on this card.' };
    if (this.answer === 'check') return { ...base, status: 'processing', authUrl: 'https://sandbox.dlocal.com/three-ds/M-1' };
    return { ...base, status: 'completed' };
  }
  async paymentState(paymentId: string): Promise<VaultPayment> {
    return this.later[paymentId] ?? { paymentId, status: 'processing' };
  }
  async deleteCard(cardId: string) {
    this.deleted.push(cardId);
  }
  verifyNotification(rawBody: string, headers: { date?: string; authorization?: string }) {
    return headers.authorization === `ok:${headers.date}:${rawBody.length}`;
  }
}

type Reply = BankCardsInfo & {
  error?: string;
  card: BankCard;
  payment: BankCardPayment;
  resolution?: string;
  snapshot?: { transactions: Array<{ channel: string; counterpartyName: string }> };
};

async function setUp(vault: CardVault | null = new FakeVault()) {
  process.env.CRON_SECRET = 'saved-cards-test-cron-secret';
  const db = new MemoryAnbarrDatabase().asAnbarrDatabase();
  const { app, close } = await createServerApp({ db, isProd: false, attachVite: false, disableWorker: true, mobileMoneyRail: null, cardVault: vault });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = `http://127.0.0.1:${addr.port}`;
  const people: Record<string, { token: string; id: string }> = {};
  const call = async (who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(people[who] ? { Authorization: `Bearer ${people[who].token}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Reply };
  };
  for (const [i, handle] of ['amie', 'bockarie'].entries()) {
    const res = await call('', 'POST', '/api/auth/register', { name: `Person ${handle}`, handle, email: `${handle}@example.com`, phone: `+2327655503${i}`, role: 'buyer', password: 'StrongPassword123!' });
    people[handle] = { token: (res.body as unknown as { token: string }).token, id: (await db.getUserByEmailOrHandle(handle))!.id };
    assert.equal((await call(handle, 'POST', '/api/auth/pin', { pin: '4829' })).status, 200);
  }
  const balance = async (who: string) => (await db.getUserById(people[who].id))!.balance;
  const pin = async (who: string, cardId: string, amount: number) =>
    ((await call(who, 'POST', '/api/auth/sca-authorize', { action: 'transfer', target: `card:${cardId.toLowerCase()}:topup`, amount, method: 'pin', pin: '4829' })).body as unknown as { scaToken: string }).scaToken;
  const save = (who = 'amie', token = 'CV-test-token-1234') => call(who, 'POST', '/api/bank-cards/save', { token, holderName: 'Amie Kamara' });
  let n = 0;
  const topUp = async (who: string, cardId: string, amount: number, key = `attempt-number-${(n += 1)}`, scaToken?: string) =>
    call(who, 'POST', `/api/bank-cards/${cardId}/pay`, { amount, scaToken: scaToken ?? (await pin(who, cardId, amount)) }, { 'Idempotency-Key': key });
  const notice = (body: object, good = true) => {
    const raw = JSON.stringify(body);
    return fetch(`${base}/api/webhooks/dlocal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Date': '2027-01-01T20:00:00.000Z', Authorization: good ? `ok:2027-01-01T20:00:00.000Z:${raw.length}` : 'nope' },
      body: raw,
    }).then(async (r) => ({ status: r.status, body: (await r.json()) as Reply }));
  };
  const sweep = async () => (await fetch(`${base}/api/internal/frequent-sweep`, { method: 'POST', headers: { Authorization: 'Bearer saved-cards-test-cron-secret' } })).json() as Promise<{ cards: number }>;
  return {
    db, call, save, topUp, pin, notice, sweep, balance, people,
    done: async () => {
      await close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('saved cards stay off until a card company is connected', async () => {
  const t = await setUp(null);
  try {
    const info = (await t.call('amie', 'GET', '/api/bank-cards')).body;
    assert.equal(info.canSave, false);
    assert.equal(info.cardField, null);
    assert.equal((await t.save()).status, 503);
    assert.equal((await t.notice({ id: 'D-1' })).status, 404);
  } finally {
    await t.done();
  }
});

test('a card is saved once and keeps only its ID, brand, last four and expiry', async () => {
  const vault = new FakeVault();
  const t = await setUp(vault);
  try {
    const info = (await t.call('amie', 'GET', '/api/bank-cards')).body;
    assert.equal(info.canSave, true);
    assert.deepEqual(info.cardField, { key: 'fields-key', script: 'https://js-sandbox.dlocal.com' });

    const saved = await t.save();
    assert.equal(saved.status, 201, saved.body.error);
    assert.deepEqual(saved.body.card, { id: saved.body.card.id, scheme: 'visa', last4: '4242', lastUsedAt: saved.body.card.lastUsedAt, saved: true, expires: '12/31' });
    assert.equal(vault.saved[0].token, 'CV-test-token-1234');
    assert.equal(vault.saved[0].payer.email, 'amie@example.com');
    // The card company's ID stays on the server.
    assert.doesNotMatch(JSON.stringify((await t.call('amie', 'GET', '/api/bank-cards')).body), /CID-/);

    // Saving the same card again replaces the old copy at the card company: still one card.
    const again = await t.save('amie', 'CV-test-token-5678');
    assert.equal(again.body.cards.length, 1);
    assert.equal(again.body.card.id, saved.body.card.id);
    assert.deepEqual(vault.deleted, ['CID-1']);

    // Someone else neither sees it nor can remove it.
    assert.deepEqual((await t.call('bockarie', 'GET', '/api/bank-cards')).body.cards, []);
    await t.call('bockarie', 'DELETE', `/api/bank-cards/${saved.body.card.id}`);
    assert.equal(vault.deleted.length, 1);

    // Removing it asks the card company to forget it too.
    assert.deepEqual((await t.call('amie', 'DELETE', `/api/bank-cards/${saved.body.card.id}`)).body.cards, []);
    assert.deepEqual(vault.deleted, ['CID-1', 'CID-2']);
  } finally {
    await t.done();
  }
});

test('cards that are not Visa or Mastercard, or have expired, are not kept', async () => {
  const vault = new FakeVault();
  const t = await setUp(vault);
  try {
    vault.card = { scheme: null, last4: '0005', expMonth: 1, expYear: 2030 };
    const amex = await t.save();
    assert.equal(amex.status, 400);
    assert.match(amex.body.error!, /Visa and Mastercard/);
    vault.card = { scheme: 'mastercard', last4: '5454', expMonth: 1, expYear: 2020 };
    assert.match((await t.save()).body.error!, /expired/);
    assert.deepEqual(vault.deleted, ['CID-1', 'CID-2']);
    assert.deepEqual((await t.call('amie', 'GET', '/api/bank-cards')).body.cards, []);
    // A token that is clearly not one never reaches the card company.
    assert.equal((await t.save('amie', '4111 1111 1111 1111')).status, 400);
    assert.equal(vault.saved.length, 2);
  } finally {
    await t.done();
  }
});

test('a top-up from a saved card needs the PIN for that card and amount, and adds the money once', async () => {
  const vault = new FakeVault();
  const t = await setUp(vault);
  try {
    const card = (await t.save()).body.card;
    const before = await t.balance('amie');

    // No PIN check, or a PIN check for another amount: nothing is charged.
    assert.equal((await t.topUp('amie', card.id, 300, 'attempt-no-pin', 'not-a-token')).status, 403);
    const wrong = await t.pin('amie', card.id, 100);
    assert.equal((await t.topUp('amie', card.id, 300, 'attempt-wrong-pin', wrong)).status, 403);
    assert.equal(vault.charges.length, 0);

    const paid = await t.topUp('amie', card.id, 300, 'attempt-paid-once');
    assert.equal(paid.status, 201, paid.body.error);
    assert.equal(paid.body.payment.status, 'completed');
    assert.equal(await t.balance('amie'), before + 300);
    assert.equal(vault.charges[0].amountMinor, 30_000);
    assert.equal(vault.charges[0].cardId, 'CID-1');
    assert.match(vault.charges[0].notificationUrl, /\/api\/webhooks\/dlocal$/);
    assert.deepEqual(paid.body.snapshot!.transactions.filter((x) => x.channel === 'card').map((x) => x.counterpartyName), ['Visa •••• 4242']);

    // A retry with the same key (a double tap, a dropped connection) charges nothing more.
    const replay = await t.call('amie', 'POST', `/api/bank-cards/${card.id}/pay`, { amount: 300, scaToken: 'already-used' }, { 'Idempotency-Key': 'attempt-paid-once' });
    assert.equal(replay.body.payment.id, paid.body.payment.id);
    assert.equal(vault.charges.length, 1);
    assert.equal(await t.balance('amie'), before + 300);

    // A notification about it later changes nothing.
    assert.equal((await t.notice({ id: 'D-1', order_id: paid.body.payment.id })).body.resolution, 'no_change');
    assert.equal(await t.balance('amie'), before + 300);

    // Someone else cannot charge this card.
    assert.equal((await t.topUp('bockarie', card.id, 50)).status, 404);
  } finally {
    await t.done();
  }
});

test('the usual card limits hold for saved cards', async () => {
  const vault = new FakeVault();
  const t = await setUp(vault);
  try {
    const card = (await t.save()).body.card;
    assert.match((await t.topUp('amie', card.id, 5)).body.error!, /at least/);
    assert.match((await t.topUp('amie', card.id, 2_600)).body.error!, /up to SLE 2,500.00/);
    await t.topUp('amie', card.id, 2_500);
    await t.topUp('amie', card.id, 2_500);
    assert.match((await t.topUp('amie', card.id, 10)).body.error!, /limit for today/);
    assert.equal(vault.charges.length, 2);
  } finally {
    await t.done();
  }
});

test('when the bank wants to check it is you, the money comes once the card company says so', async () => {
  const vault = new FakeVault();
  const t = await setUp(vault);
  try {
    const card = (await t.save()).body.card;
    const before = await t.balance('amie');
    vault.answer = 'check';
    const started = await t.topUp('amie', card.id, 200);
    assert.equal(started.body.payment.status, 'processing');
    assert.equal(started.body.payment.url, 'https://sandbox.dlocal.com/three-ds/M-1');
    assert.equal(await t.balance('amie'), before);

    // A notification without a good signature is turned away.
    assert.equal((await t.notice({ id: 'D-1' }, false)).status, 401);
    // A good one only makes us ask: still waiting, so nothing yet.
    assert.equal((await t.notice({ id: 'D-1' })).body.resolution, 'no_change');

    vault.later['D-1'] = { paymentId: 'D-1', orderId: started.body.payment.id, status: 'completed', amountMinor: 20_000, currency: 'SLE', card: { scheme: 'visa', last4: '4242' } };
    assert.equal((await t.notice({ id: 'D-1' })).body.resolution, 'settled');
    assert.equal(await t.balance('amie'), before + 200);
    const seen = await t.call('amie', 'GET', `/api/bank-cards/payments/${started.body.payment.id}`);
    assert.equal(seen.body.payment.status, 'completed');
  } finally {
    await t.done();
  }
});

test('the timed job finishes a bank check the person left open', async () => {
  const vault = new FakeVault();
  const t = await setUp(vault);
  try {
    const card = (await t.save()).body.card;
    const before = await t.balance('amie');
    vault.answer = 'check';
    const started = await t.topUp('amie', card.id, 150);
    assert.equal((await t.sweep()).cards, 0);
    vault.later['D-1'] = { paymentId: 'D-1', status: 'failed', failureReason: 'Your bank check was not finished, so nothing was taken.' };
    assert.equal((await t.sweep()).cards, 1);
    assert.equal((await t.call('amie', 'GET', `/api/bank-cards/payments/${started.body.payment.id}`)).body.payment.status, 'failed');
    assert.equal(await t.balance('amie'), before);
  } finally {
    await t.done();
  }
});

test('a declined or refused charge adds nothing and says why', async () => {
  const vault = new FakeVault();
  const t = await setUp(vault);
  try {
    const card = (await t.save()).body.card;
    const before = await t.balance('amie');
    vault.answer = 'declined';
    const declined = await t.topUp('amie', card.id, 100);
    assert.equal(declined.body.payment.status, 'failed');
    assert.equal(declined.body.payment.failureReason, 'There is not enough money on this card.');
    vault.answer = 'refused';
    assert.equal((await t.topUp('amie', card.id, 100)).status, 502);
    assert.equal(await t.balance('amie'), before);
  } finally {
    await t.done();
  }
});

test('a charge whose answer was lost is settled by the card company notification', async () => {
  const vault = new FakeVault();
  const t = await setUp(vault);
  try {
    const card = (await t.save()).body.card;
    const before = await t.balance('amie');
    vault.answer = 'silent';
    const lost = await t.topUp('amie', card.id, 120, 'attempt-lost-answer');
    assert.equal(lost.status, 503);
    const mine = await t.db.getRailMovementByKey('deposit', t.people.amie.id, 'saved:attempt-lost-answer');
    assert.equal(mine!.status, 'processing');

    // A notification naming someone else's payment as ours is checked with the card company first.
    vault.later['D-9'] = { paymentId: 'D-9', orderId: 'DEP-SOMEONE-ELSE', status: 'completed', amountMinor: 12_000, currency: 'SLE' };
    assert.equal((await t.notice({ id: 'D-9', order_id: mine!.id })).body.resolution, 'unknown_reference');
    assert.equal(await t.balance('amie'), before);

    assert.equal((await t.notice({ id: 'D-1', order_id: mine!.id })).body.resolution, 'settled');
    assert.equal(await t.balance('amie'), before + 120);
  } finally {
    await t.done();
  }
});

test('dLocal requests are signed as its docs say, and its answers are read correctly', async () => {
  assert.equal(dlocalConfigFromEnv({}), null);
  assert.throws(() => dlocalConfigFromEnv({ SAVED_CARDS_ENABLED: 'true', DLOCAL_LOGIN: 'x' }), /DLOCAL_TRANS_KEY/);
  const config = dlocalConfigFromEnv({ SAVED_CARDS_ENABLED: 'true', DLOCAL_LOGIN: 'login', DLOCAL_TRANS_KEY: 'trans', DLOCAL_SECRET_KEY: 'secret', DLOCAL_SMART_FIELDS_KEY: 'fields' })!;
  assert.equal(config.live, false);

  const sent: Array<{ url: string; init: RequestInit }> = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return new Response(JSON.stringify({ id: 'D-77', status: 'PAID', status_code: '200', amount: 45.5, currency: 'SLE', order_id: 'DEP-1', card: { brand: 'MC', last4: '5454' } }), { status: 200 });
  }) as unknown as typeof fetch;
  const vault = new DlocalVault(config, fakeFetch);
  assert.deepEqual(vault.cardField(), { key: 'fields', script: 'https://js-sandbox.dlocal.com' });
  const paid = await vault.chargeCard({ cardId: 'CID-9', amountMinor: 4_550, currency: 'SLE', orderId: 'DEP-1', notificationUrl: 'https://anbarrpay.com/api/webhooks/dlocal', callbackUrl: 'https://anbarrpay.com/api/bank-cards/return', payer: { name: 'A', email: 'a@example.com', userReference: 'U1' } });
  assert.deepEqual(paid, { paymentId: 'D-77', orderId: 'DEP-1', status: 'completed', amountMinor: 4_550, currency: 'SLE', card: { scheme: 'mastercard', last4: '5454' } });

  const { url, init } = sent[0];
  assert.equal(url, 'https://sandbox.dlocal.com/payments');
  const headers = init.headers as Record<string, string>;
  const body = String(init.body);
  assert.equal(JSON.parse(body).card.card_id, 'CID-9');
  assert.equal(JSON.parse(body).amount, 45.5);
  assert.equal(JSON.parse(body).country, 'SL');
  assert.equal(headers['X-Login'], 'login');
  assert.equal(headers['X-Version'], '2.1');
  assert.equal(headers.Authorization, `V2-HMAC-SHA256, Signature: ${dlocalSignature('secret', 'login', headers['X-Date'], body)}`);

  const note = '{"id":"D-77","status":"PAID"}';
  const date = '2027-01-01T20:00:00.000Z';
  assert.equal(vault.verifyNotification(note, { date, authorization: `V2-HMAC-SHA256, Signature: ${dlocalSignature('secret', 'login', date, note)}` }), true);
  assert.equal(vault.verifyNotification(`${note} `, { date, authorization: `V2-HMAC-SHA256, Signature: ${dlocalSignature('secret', 'login', date, note)}` }), false);
  assert.equal(vault.verifyNotification(note, { date }), false);

  assert.equal(paymentFrom({ id: 'D-1', status: 'PENDING', status_code: '101', three_dsecure: { redirect_url: 'https://sandbox.dlocal.com/three-ds/M-1' } }).authUrl, 'https://sandbox.dlocal.com/three-ds/M-1');
  assert.equal(paymentFrom({ id: 'D-1', status: 'AUTHORIZED' }).status, 'processing');
  assert.equal(paymentFrom({ id: 'D-1', status: 'REJECTED', status_code: '309' }).failureReason, 'This card has expired. Remove it and save your new card.');
});
