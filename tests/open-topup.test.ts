import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { MonimeRail, durationMs, signMonimeBody } from '../server/monime';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

const SECRET = 'open-topup-webhook-secret-0123456789abcdef';
process.env.MONIME_WEBHOOK_SECRET = SECRET;

test('code durations read like Monime writes them', () => {
  assert.equal(durationMs('10m'), 600_000);
  assert.equal(durationMs('1h30m'), 5_400_000);
  assert.equal(durationMs('nonsense'), 600_000);
});

test('Add Money: a code any Orange Money or Afrimoney number can pay, credited once, labelled by who paid', async () => {
  // A stand-in Monime that records what it is asked for.
  const asked: Record<string, any>[] = [];
  const monime = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.method === 'GET') {
        // Asked where a code stands: still waiting. (This test drives everything by webhook.)
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ success: true, messages: [], result: { status: 'pending' } }));
        return;
      }
      const b = JSON.parse(body || '{}');
      asked.push(b);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ success: true, messages: [], result: { id: `pmc-open-${asked.length}`, ussdCode: `*715*${4000 + asked.length}#`, status: 'pending' } }));
    });
  });
  await new Promise<void>((r) => monime.listen(0, '127.0.0.1', () => r()));
  const monimePort = (monime.address() as { port: number }).port;

  const rail = new MonimeRail({
    baseUrl: `http://127.0.0.1:${monimePort}`, apiVersion: 'caph.2025-08-23', accessToken: 'mon_test_open',
    spaceId: 'spc-open', webhookSecret: SECRET, codeDuration: '10m', timeoutMs: 5000,
    providerIds: { orange: 'm17', africell: 'm18' },
  });
  const { app, close } = await createServerApp({
    db: new MemoryAnbarrDatabase().asAnbarrDatabase(), isProd: false, attachVite: false, disableWorker: true, mobileMoneyRail: rail,
  });
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let ip = 1;
  const call = async (path: string, body?: unknown, token?: string, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `192.0.2.${ip++}`, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  let event = 0;
  const webhook = async (name: string, data: Record<string, unknown>, objectId: string) => {
    const payload = JSON.stringify({ apiVersion: 'caph.2025-08-23', event: { id: `wke-${++event}`, name, timestamp: String(Math.floor(Date.now() / 1000)) }, object: { id: objectId, type: 'payment_code' }, data });
    const t = String(Math.floor(Date.now() / 1000));
    const res = await fetch(`${base}/api/webhooks/monime`, { method: 'POST', headers: { 'content-type': 'application/json', 'monime-signature': `t=${t},v1=${signMonimeBody(SECRET, t, payload)}` }, body: payload });
    return (await res.json()) as Record<string, any>;
  };

  try {
    const reg = await call('/api/auth/register', { name: 'Isatu Bangura', handle: 'isatu_b', email: 'isatu@example.com', phone: '076 222 333', role: 'buyer', password: 'GoodPassword1' });
    const token = reg.body.token as string;

    // No phone number: the screen only asks for the amount.
    const dep = await call('/api/wallet/deposit', { amount: 25, channel: 'mobile_money', note: 'Mobile money top-up' }, token, { 'Idempotency-Key': 'dep-open-test-0001' });
    assert.equal(dep.status, 202, JSON.stringify(dep.body));
    const m = dep.body.movement;
    assert.equal(m.status, 'processing');
    assert.match(m.payerInstruction, /\*715\*4001#/);
    const left = Date.parse(m.codeExpiresAt) - Date.parse(m.createdAt);
    assert.equal(left, 600_000, 'the countdown starts at 10 minutes');
    assert.equal(asked[0].authorizedPhoneNumber, undefined, 'any number may pay');
    assert.deepEqual(asked[0].authorizedProviders, ['m17', 'm18'], 'either network may pay');
    assert.deepEqual(asked[0].amount, { currency: 'SLE', value: 2500 });

    // Monime says who paid, then that the code is done.
    const noted = await webhook('payment_code.processed', { id: 'pmc-open-1', status: 'processing', amount: { currency: 'SLE', value: 2500 }, processedPaymentData: { amount: { currency: 'SLE', value: 2500 }, channelData: { providerId: 'm18', accountId: '23277123456' } } }, 'pmc-open-1');
    assert.equal(noted.resolution, 'payer_noted');
    const done = await webhook('payment_code.completed', { id: 'pmc-open-1', status: 'completed', amount: { currency: 'SLE', value: 2500 } }, 'pmc-open-1');
    assert.equal(done.resolution, 'succeeded');
    assert.equal((await webhook('payment_code.completed', { id: 'pmc-open-1', status: 'completed', amount: { currency: 'SLE', value: 2500 } }, 'pmc-open-1')).resolution, 'already_final');

    const me = await call('/api/me', undefined, token);
    assert.equal(me.body.user.balance, 25);
    const tx = me.body.transactions.find((t: any) => t.type === 'deposit');
    assert.equal(tx.channel, 'africell');
    assert.equal(tx.counterpartyName, 'Afrimoney');
    assert.equal((await call(`/api/wallet/movements/${m.id}`, undefined, token)).body.movement.status, 'completed');

    // Without the "who paid" event the money still lands, labelled "Mobile money".
    const dep2 = await call('/api/wallet/deposit', { amount: 5, channel: 'mobile_money', note: 'x' }, token, { 'Idempotency-Key': 'dep-open-test-0002' });
    assert.equal((await webhook('payment_code.completed', { id: 'pmc-open-2', status: 'completed', amount: { currency: 'SLE', value: 500 } }, 'pmc-open-2')).resolution, 'succeeded');
    const me2 = await call('/api/me', undefined, token);
    assert.equal(me2.body.user.balance, 30);
    const tx2 = me2.body.transactions.find((t: any) => t.type === 'deposit' && t.amount === 5);
    assert.equal(tx2.channel, 'mobile_money');
    assert.equal(tx2.counterpartyName, 'Mobile money');
    assert.equal(dep2.body.movement.status, 'processing');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await new Promise<void>((r) => monime.close(() => r()));
    close();
  }
});
