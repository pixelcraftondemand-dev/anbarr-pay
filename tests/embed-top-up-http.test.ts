import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test, { mock } from 'node:test';
import { createServerApp } from '../server';
import { MonimeRail, signMonimeBody } from '../server/monime';
import { hashSha256 } from '../server/security';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

/**
 * A buyer whose balance is short pays inside a shop's page: they add the difference from mobile
 * money right there, then confirm with their PIN. Runs the real routes, the real top-up and the real
 * settlement against the in-memory database and a stand-in Monime.
 */

const WEBHOOK_SECRET = 'embed-topup-webhook-secret-0123456789abcdef';
process.env.MONIME_WEBHOOK_SECRET = WEBHOOK_SECRET;
const KEY_SECRET = 'sk_anbarr_' + 'e'.repeat(48);
const SHOP = 'https://www.shop.example';
const PIN = '2846';

test('embedded checkout: add the difference from mobile money, then pay once with the PIN', async () => {
  // Every embedded checkout code is 123456, so the test can type it. Other random numbers stay random.
  const realRandomInt = crypto.randomInt.bind(crypto) as (...args: unknown[]) => number;
  mock.method(crypto, 'randomInt', (...args: unknown[]) => (args[0] === 100_000 && args[1] === 1_000_000 ? 123456 : realRandomInt(...args)));

  const asked: Record<string, any>[] = [];
  /** Codes a phone has paid without Monime telling us. It says so only when it is asked. */
  const paidQuietly = new Map<string, number>();
  const monime = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET') {
        const id = String(req.url).split('/').at(-1)!.split('?')[0];
        const value = paidQuietly.get(id);
        const paid = value === undefined
          ? { status: 'pending' }
          : { status: 'completed', processedPaymentData: { amount: { currency: 'SLE', value }, channelData: { providerId: 'm17', accountId: '+23276400002' } } };
        res.end(JSON.stringify({ success: true, messages: [], result: { id, ...paid } }));
        return;
      }
      asked.push(JSON.parse(body || '{}'));
      res.end(JSON.stringify({ success: true, messages: [], result: { id: `pmc-embed-${asked.length}`, ussdCode: `*715*${7000 + asked.length}#`, status: 'pending' } }));
    });
  });
  await new Promise<void>((r) => monime.listen(0, '127.0.0.1', () => r()));
  const rail = new MonimeRail({
    baseUrl: `http://127.0.0.1:${(monime.address() as { port: number }).port}`, apiVersion: 'caph.2025-08-23',
    accessToken: 'mon_test_embed', spaceId: 'spc-embed', webhookSecret: WEBHOOK_SECRET, codeDuration: '10m',
    timeoutMs: 5000, providerIds: { orange: 'm17', africell: 'm18' },
  });
  const memDb = new MemoryAnbarrDatabase();
  const { app, close } = await createServerApp({
    db: memDb.asAnbarrDatabase(), isProd: false, attachVite: false, disableWorker: true, mobileMoneyRail: rail,
  });
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let ip = 1;
  const call = async (path: string, body?: unknown, token?: string) => {
    const res = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `198.51.100.${ip++}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  let event = 0;
  const monimeSays = async (name: string, objectId: string, valueMinor: number) => {
    const payload = JSON.stringify({
      apiVersion: 'caph.2025-08-23',
      event: { id: `wke-embed-${++event}`, name, timestamp: String(Math.floor(Date.now() / 1000)) },
      object: { id: objectId, type: 'payment_code' },
      data: { id: objectId, status: name.split('.')[1], amount: { currency: 'SLE', value: valueMinor } },
    });
    const t = String(Math.floor(Date.now() / 1000));
    const res = await fetch(`${base}/api/webhooks/monime`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'monime-signature': `t=${t},v1=${signMonimeBody(WEBHOOK_SECRET, t, payload)}` },
      body: payload,
    });
    return (await res.json()) as Record<string, any>;
  };
  const signUp = async (handle: string, phone: string, role: 'buyer' | 'merchant') => {
    const reg = await call('/api/auth/register', { name: `Test ${handle}`, handle, email: `${handle}@example.com`, phone, role, password: 'GoodPassword1' });
    assert.equal(reg.status, 201, JSON.stringify(reg.body));
    assert.equal((await call('/api/auth/pin', { pin: PIN }, reg.body.token)).status, 200);
    return { id: reg.body.snapshot.user.id as string, token: reg.body.token as string };
  };
  const checkoutFor = async (amount: number) => {
    const res = await call('/api/v1/checkout/sessions', { amount, title: `Order ${amount}`, embedOrigin: SHOP, escrow: true }, KEY_SECRET);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return String(res.body.id ?? res.body.session?.id);
  };
  const verify = async (sessionId: string, phone: string) => {
    const started = await call(`/api/embed/sessions/${sessionId}/identify`, { identifier: phone });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const verified = await call(`/api/embed/sessions/${sessionId}/verify`, { challengeId: started.body.challengeId, code: '123456' });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    return { challengeId: started.body.challengeId as string, token: verified.body.token as string, payer: verified.body.payer };
  };

  try {
    const shop = await signUp('embed_shop', '076400001', 'merchant');
    const buyer = await signUp('embed_buyer', '076400002', 'buyer');
    await memDb.insertMerchantKey({
      id: 'KEY-EMBED', ownerId: shop.id, label: 'Shop', publicKey: 'pk_anbarr_embed',
      secretKeyHash: hashSha256(KEY_SECRET), secretKeyPrefix: KEY_SECRET.slice(0, 16), webhookSecret: 'whsec_test',
      allowedOrigins: [SHOP], webhookUrl: 'sandbox://inbox', active: true, createdAt: new Date().toISOString(),
    });

    const sessionId = await checkoutFor(40);
    const { challengeId, token, payer } = await verify(sessionId, '076400002');
    assert.equal(payer.enoughBalance, false);
    assert.equal(payer.shortBy, 40);
    assert.equal(payer.canTopUp, true);

    // The page asks for a top-up; the amount is the server's own (40), whatever the page might send.
    const first = await call(`/api/embed/sessions/${sessionId}/top-up`, { challengeId, token, amount: 1 });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.topUp.status, 'processing');
    assert.equal(first.body.topUp.amount, 40);
    assert.match(String(first.body.topUp.payerInstruction), /\*715\*7001#/);
    assert.deepEqual(asked[0].amount, { currency: 'SLE', value: 4000 });

    // A double tap gets the same code back.
    const again = await call(`/api/embed/sessions/${sessionId}/top-up`, { challengeId, token });
    assert.equal(again.body.topUp.id, first.body.topUp.id);
    assert.equal(asked.length, 1);

    // Before the phone approves, the PIN pays nothing.
    const early = await call(`/api/embed/sessions/${sessionId}/pay`, { challengeId, token, method: 'pin', pin: PIN });
    assert.equal(early.status, 400);
    assert.match(String(early.body.error), /do not have enough money/);

    // The phone approves: the money lands in the wallet and the page sees it.
    assert.equal((await monimeSays('payment_code.completed', 'pmc-embed-1', 4000)).resolution, 'succeeded');
    const status = await call(`/api/embed/sessions/${sessionId}/top-up/status`, { challengeId, token, topUpId: first.body.topUp.id });
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.body.topUp.status, 'completed');
    assert.equal(status.body.payer.enoughBalance, true);

    // Two confirmations at once (a double tap, or two tabs): the order is paid exactly once.
    const both = await Promise.all([
      call(`/api/embed/sessions/${sessionId}/pay`, { challengeId, token, method: 'pin', pin: PIN }),
      call(`/api/embed/sessions/${sessionId}/pay`, { challengeId, token, method: 'pin', pin: PIN }),
    ]);
    assert.deepEqual(both.map((r) => r.status === 200).filter(Boolean).length, 1, JSON.stringify(both.map((r) => r.body)));
    const me = await call('/api/me', undefined, buyer.token);
    assert.equal(me.body.user.balance, 0, 'paid once: the 40 added is spent once');
    assert.equal(me.body.transactions.filter((t: any) => t.type === 'gateway_checkout').length, 1);

    // The checkout is paid now: no more top-ups for it.
    const late = await call(`/api/embed/sessions/${sessionId}/top-up`, { challengeId, token });
    assert.equal(late.status, 409);

    // An order over the standard per-payment limit: no code, and the page says why.
    const big = await checkoutFor(3000);
    const over = await verify(big, '076400002');
    assert.equal(over.payer.canTopUp, false);
    assert.match(String(over.payer.topUpBlocked), /limit is SLE 2,500 at one time/);
    const refused = await call(`/api/embed/sessions/${big}/top-up`, { challengeId: over.challengeId, token: over.token });
    assert.equal(refused.status, 403);
    assert.equal(asked.length, 1, 'no second code was asked for');

    // Monime sends nothing at all this time. The page's own question finds out, and the order goes on.
    const second = await signUp('embed_second', '076400003', 'buyer');
    const quiet = await checkoutFor(25);
    const fourth = await verify(quiet, '076400003');
    const code = await call(`/api/embed/sessions/${quiet}/top-up`, { challengeId: fourth.challengeId, token: fourth.token });
    assert.equal(code.body.topUp.status, 'processing');
    const look = () => call(`/api/embed/sessions/${quiet}/top-up/status`, { challengeId: fourth.challengeId, token: fourth.token, topUpId: code.body.topUp.id });
    const aMomentAgo = () => memDb.touchRailMovement(code.body.topUp.id, new Date(Date.now() - 10_000).toISOString());
    await aMomentAgo();
    assert.equal((await look()).body.topUp.status, 'processing', 'nobody approved it yet');
    paidQuietly.set('pmc-embed-2', 2500);
    await aMomentAgo();
    const seen = await look();
    assert.equal(seen.body.topUp.status, 'completed', JSON.stringify(seen.body));
    assert.equal(seen.body.payer.enoughBalance, true);
    assert.equal((await look()).body.payer.shortBy, 0, 'asking again adds nothing');
    const paid = await call(`/api/embed/sessions/${quiet}/pay`, { challengeId: fourth.challengeId, token: fourth.token, method: 'pin', pin: PIN });
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    assert.equal((await call('/api/me', undefined, second.token)).body.user.balance, 0, 'credited once, spent once');

    // Another checkout's payment cannot read this top-up.
    const other = await checkoutFor(10);
    const third = await verify(other, '076400002');
    const foreign = await call(`/api/embed/sessions/${other}/top-up/status`, { challengeId: third.challengeId, token: third.token, topUpId: first.body.topUp.id });
    assert.equal(foreign.status, 404);
  } finally {
    mock.restoreAll();
    await new Promise<void>((r) => server.close(() => r()));
    await new Promise<void>((r) => monime.close(() => r()));
    close();
  }
});
