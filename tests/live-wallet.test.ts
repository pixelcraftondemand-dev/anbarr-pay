import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { MonimeRail, signMonimeBody } from '../server/monime';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

const SECRET = 'live-wallet-webhook-secret-0123456789abcdef';
process.env.MONIME_WEBHOOK_SECRET = SECRET;

/** A stand-in Monime: hands out payment codes and says where each one stands when asked. */
async function standInMonime() {
  const codes = new Map<string, Record<string, unknown>>();
  let asked = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET') {
        // Whether money may be sent out is asked once in a while whatever happens: only top-ups count here.
        if (!String(req.url).startsWith('/v1/payouts')) asked += 1;
        const code = codes.get(decodeURIComponent(String(req.url).split('/').at(-1)!));
        res.statusCode = code ? 200 : 404;
        res.end(JSON.stringify({ success: Boolean(code), messages: [], result: code ?? null }));
        return;
      }
      const asking = JSON.parse(body || '{}');
      const id = `pmc-live-${codes.size + 1}`;
      codes.set(id, { id, status: 'pending', amount: asking.amount, ussdCode: '*715*1*77#' });
      res.end(JSON.stringify({ success: true, messages: [], result: codes.get(id) }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as { port: number };
  return {
    codes,
    timesAsked: () => asked,
    rail: new MonimeRail({
      baseUrl: `http://127.0.0.1:${port}`, apiVersion: 'caph.2025-08-23', accessToken: 'mon_test_live',
      spaceId: 'spc-live', webhookSecret: SECRET, codeDuration: '10m', timeoutMs: 5000,
      providerIds: { orange: 'm17', africell: 'm18' },
    }),
    stop: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function start() {
  const monime = await standInMonime();
  const memDb = new MemoryAnbarrDatabase();
  const { app, close } = await createServerApp({
    db: memDb.asAnbarrDatabase(), isProd: false, attachVite: false, disableWorker: true, mobileMoneyRail: monime.rail,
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
  const webhook = async (name: string, objectId: string, value: number) => {
    const t = String(Math.floor(Date.now() / 1000));
    const payload = JSON.stringify({
      apiVersion: 'caph.2025-08-23', event: { id: `wke-${Math.random()}`, name, timestamp: t },
      object: { id: objectId, type: 'payment_code' }, data: { id: objectId, amount: { currency: 'SLE', value } },
    });
    const res = await fetch(`${base}/api/webhooks/monime`, {
      method: 'POST', body: payload,
      headers: { 'content-type': 'application/json', 'monime-signature': `t=${t},v1=${signMonimeBody(SECRET, t, payload)}` },
    });
    return (await res.json()) as Record<string, any>;
  };
  const register = async (name: string, handle: string, phone: string) => {
    const reg = await call('/api/auth/register', { name, handle, email: `${handle}@example.com`, phone, role: 'buyer', password: 'GoodPassword1' });
    assert.equal(reg.status, 201, JSON.stringify(reg.body));
    return reg.body as { token: string; snapshot: Record<string, any> };
  };
  return {
    monime, memDb, call, webhook, register,
    stop: async () => {
      await new Promise<void>((r) => server.close(() => r()));
      await monime.stop();
      close();
    },
  };
}

/** Lets the next look ask the network again, as a few seconds passing would. */
async function makeOlder(memDb: MemoryAnbarrDatabase, id: string, ms: number) {
  const m = memDb.allRailMovements().find((x) => x.id === id)!;
  const earlier = (at: string) => new Date(Date.parse(at) - ms).toISOString();
  await memDb.updateRailMovement({ ...m, createdAt: earlier(m.createdAt), updatedAt: earlier(m.updatedAt) });
}

test('a top-up shows up by itself, even when the network never sends its message', async () => {
  const app = await start();
  try {
    const { token, snapshot } = await app.register('Mariama Conteh', 'mariama_c', '076 101 202');
    const pulse = async () => (await app.call('/api/me/pulse', undefined, token)).body;

    const quiet = await pulse();
    assert.equal(quiet.version, snapshot.version, 'nothing changed since sign-up');
    assert.equal((await pulse()).version, quiet.version);
    assert.equal(app.monime.timesAsked(), 0, 'nothing waits, so the network is not asked');

    const dep = await app.call('/api/wallet/deposit', { amount: 40, channel: 'mobile_money' }, token, { 'Idempotency-Key': 'live-wallet-dep-1' });
    assert.equal(dep.status, 202, JSON.stringify(dep.body));
    const waiting = await pulse();
    assert.equal(waiting.waitingTopUps, 1);
    assert.equal(waiting.balance, 0);

    // The customer pays on their phone. No webhook arrives.
    app.monime.codes.set('pmc-live-1', {
      id: 'pmc-live-1', status: 'completed', amount: { currency: 'SLE', value: 4000 },
      processedPaymentData: { amount: { currency: 'SLE', value: 4000 }, channelData: { providerId: 'm17', accountId: '23276101202' } },
    });
    // Asked moments ago: not again yet, so a busy screen cannot flood the network.
    const askedBefore = app.monime.timesAsked();
    await pulse();
    assert.equal(app.monime.timesAsked(), askedBefore);

    await new Promise((r) => setTimeout(r, 3600));
    const paid = await pulse();
    assert.equal(paid.balance, 40);
    assert.equal(paid.waitingTopUps, 0);
    assert.notEqual(paid.version, waiting.version);

    const me = (await app.call('/api/me', undefined, token)).body;
    assert.equal(me.version, paid.version);
    assert.equal(me.user.balance, 40);
    assert.equal(me.transactions[0].counterpartyName, 'Orange Money', 'who paid is known too');

    // Its webhook turning up late adds nothing.
    assert.equal((await app.webhook('payment_code.completed', 'pmc-live-1', 4000)).resolution, 'already_final');
    assert.equal((await pulse()).balance, 40);
  } finally {
    await app.stop();
  }
});

test('an expired code ends the wait; money approved at the last second still lands, once; a wrong amount never does', async () => {
  const app = await start();
  try {
    const { token } = await app.register('Sorie Kargbo', 'sorie_k', '076 303 404');
    const topUp = async (amount: number, key: string) =>
      (await app.call('/api/wallet/deposit', { amount, channel: 'mobile_money' }, token, { 'Idempotency-Key': key })).body.movement as { id: string };
    const look = async (id: string) => (await app.call(`/api/wallet/movements/${id}`, undefined, token)).body.movement;
    const balance = async () => (await app.call('/api/me/pulse', undefined, token)).body.balance;

    const first = await topUp(15, 'live-wallet-exp-1');
    app.monime.codes.set('pmc-live-1', { id: 'pmc-live-1', status: 'expired', amount: { currency: 'SLE', value: 1500 } });
    await makeOlder(app.memDb, first.id, 5_000);
    assert.equal((await look(first.id)).status, 'failed');
    assert.equal(await balance(), 0);
    assert.equal((await app.webhook('payment_code.completed', 'pmc-live-1', 1500)).resolution, 'succeeded');
    assert.equal((await app.webhook('payment_code.completed', 'pmc-live-1', 1500)).resolution, 'already_final');
    assert.equal(await balance(), 15);
    assert.equal((await look(first.id)).status, 'completed');

    const second = await topUp(20, 'live-wallet-exp-2');
    app.monime.codes.set('pmc-live-2', { id: 'pmc-live-2', status: 'completed', amount: { currency: 'SLE', value: 200 } });
    await makeOlder(app.memDb, second.id, 5_000);
    assert.equal((await look(second.id)).status, 'processing', 'SLE 2 was paid for a SLE 20 code: held for a person to look at');
    assert.equal(await balance(), 15);
    const asked = app.monime.timesAsked();
    await makeOlder(app.memDb, second.id, 60_000);
    await look(second.id);
    assert.equal(app.monime.timesAsked(), asked, 'a mismatch is not asked about again and again');
  } finally {
    await app.stop();
  }
});

test('a gift from somebody without an account lands while they watch the page, with no message from the network', async () => {
  const app = await start();
  try {
    const { token } = await app.register('Hawa Bangura', 'hawa_b', '076 707 808');
    const made = await app.call('/api/fundraisers', {
      title: 'Roof for the school', story: 'The rain took the roof of our school in Kenema.', goalAmount: 900, category: 'Education',
    }, token);
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const page = `/api/fundraisers/${made.body.campaign.id}`;
    const gift = await app.call(`${page}/donate`, { amount: 30, phone: '076 999 888', channel: 'orange', donorName: 'Fatu' }, undefined, { 'Idempotency-Key': 'live-wallet-gift-1' });
    assert.equal(gift.status, 202, JSON.stringify(gift.body));
    const look = async () => (await app.call(`${page}/donations/${gift.body.movement.id}`)).body.movement;
    assert.equal((await look()).status, 'processing');

    app.monime.codes.set('pmc-live-1', { id: 'pmc-live-1', status: 'completed', amount: { currency: 'SLE', value: 3000 } });
    const asked = app.monime.timesAsked();
    assert.equal((await look()).status, 'processing');
    assert.equal(app.monime.timesAsked(), asked, 'a page left open cannot flood the network');
    await new Promise((r) => setTimeout(r, 3600));
    assert.equal((await look()).status, 'completed');
    assert.equal((await app.call(page)).body.campaign.raisedAmount, 30);
    assert.equal((await app.webhook('payment_code.completed', 'pmc-live-1', 3000)).resolution, 'already_final');
    assert.equal((await app.call(page)).body.campaign.raisedAmount, 30);
  } finally {
    await app.stop();
  }
});

test('the daily pass settles top-ups nobody came back to', async () => {
  const app = await start();
  process.env.CRON_SECRET = 'live-wallet-cron-secret-1';
  try {
    const { token } = await app.register('Kadija Jalloh', 'kadija_j', '077 505 606');
    const made = await app.call('/api/wallet/deposit', { amount: 12.5, channel: 'mobile_money' }, token, { 'Idempotency-Key': 'live-wallet-sweep-1' });
    await makeOlder(app.memDb, made.body.movement.id, 5_000);
    app.monime.codes.set('pmc-live-1', { id: 'pmc-live-1', status: 'completed', amount: { currency: 'SLE', value: 1250 } });
    const sweep = await app.call('/api/internal/rail-sweep', undefined, undefined, { Authorization: 'Bearer live-wallet-cron-secret-1' });
    assert.equal(sweep.body.collections, 1, JSON.stringify(sweep.body));
    assert.equal((await app.call('/api/me/pulse', undefined, token)).body.balance, 12.5);
  } finally {
    delete process.env.CRON_SECRET;
    await app.stop();
  }
});

test('the pulse needs a signed-in person and carries only their own shop payments', async () => {
  const app = await start();
  try {
    assert.equal((await app.call('/api/me/pulse')).status, 401);
    const { token } = await app.register('Alhaji Turay', 'alhaji_t', '077 707 808');
    const { status, body } = await app.call('/api/me/pulse', undefined, token);
    assert.equal(status, 200);
    assert.deepEqual(Object.keys(body).sort(), ['approvals', 'balance', 'links', 'version', 'waitingTopUps']);
    assert.deepEqual(body.approvals, []);
  } finally {
    await app.stop();
  }
});
