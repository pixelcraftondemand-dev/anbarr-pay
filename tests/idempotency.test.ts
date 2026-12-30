import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { createServerApp } from '../server';
import { createIdempotencyMiddleware } from '../server/idempotency';
import { MemoryAnbarrDatabase, testPhone } from './helpers/memoryStore';

async function startTestServer(memDb = new MemoryAnbarrDatabase()) {
  const { app, close } = await createServerApp({
    db: memDb.asAnbarrDatabase(),
    isProd: false,
    attachVite: false,
    disableWorker: true,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral test port');
  }

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    stop: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      close();
    },
  };
}

async function registerUserWithFunds(
  baseUrl: string,
  handle: string,
  initialDeposit = 500,
  pin = '4829',
) {
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: `User ${handle}`,
      handle,
      email: `${handle}@example.com`,
      phone: testPhone(handle),
      role: 'merchant',
      password: 'StrongPassword123!',
    }),
  });
  assert.equal(regRes.status, 201);
  const regData = (await regRes.json()) as {
    token: string;
    snapshot: { user: { id: string; balance: number } };
  };

  const pinRes = await fetch(`${baseUrl}/api/auth/pin`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${regData.token}`,
    },
    body: JSON.stringify({ pin }),
  });
  assert.equal(pinRes.status, 200);

  if (initialDeposit > 0) {
    const depRes = await fetch(`${baseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${regData.token}`,
      },
      body: JSON.stringify({ amount: initialDeposit, channel: 'orange', note: 'Test funding' }),
    });
    assert.equal(depRes.status, 201);
  }

  return {
    token: regData.token,
    userId: regData.snapshot.user.id,
    pin,
  };
}

async function getScaToken(
  baseUrl: string,
  token: string,
  pin: string,
  action: 'transfer' | 'withdraw',
  target: string,
  amount: number,
) {
  const res = await fetch(`${baseUrl}/api/auth/sca-authorize`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ action, target, amount, method: 'pin', pin }),
  });
  assert.equal(res.status, 200);
  const data = (await res.json()) as { scaToken: string };
  return data.scaToken;
}

test('AnbarrDatabase enforces atomic async idempotency lock lifecycle', async () => {
  const db = new MemoryAnbarrDatabase();

  // Atomic lock acquisition & concurrent conflict
  const first = await db.acquireIdempotencyLock({
    cacheKey: 'scope:u1:POST:k1',
    requestHash: 'hashA',
    lockTtlMs: 30_000,
  });
  assert.equal(first.outcome, 'acquired');

  const dupInFlight = await db.acquireIdempotencyLock({
    cacheKey: 'scope:u1:POST:k1',
    requestHash: 'hashA',
  });
  assert.equal(dupInFlight.outcome, 'in_progress');

  const mismatchInFlight = await db.acquireIdempotencyLock({
    cacheKey: 'scope:u1:POST:k1',
    requestHash: 'hashB',
  });
  assert.equal(mismatchInFlight.outcome, 'mismatch');

  // Completing stores response and blocks releaseIdempotencyLock from deleting completed row
  await db.completeIdempotencyLock('scope:u1:POST:k1', 201, { txId: 'TXN_1' });
  await db.releaseIdempotencyLock('scope:u1:POST:k1');
  const replay = await db.acquireIdempotencyLock({
    cacheKey: 'scope:u1:POST:k1',
    requestHash: 'hashA',
  });
  assert.equal(replay.outcome, 'replay');
  if (replay.outcome === 'replay') {
    assert.equal(replay.status, 201);
    assert.deepEqual(replay.body, { txId: 'TXN_1' });
  }

  // Stale lock recovery when lockTtlMs <= 0
  const staleAcquire = await db.acquireIdempotencyLock({
    cacheKey: 'scope:u1:POST:stale',
    requestHash: 'hashS',
    lockTtlMs: -1,
  });
  assert.equal(staleAcquire.outcome, 'acquired');
  const recovered = await db.acquireIdempotencyLock({
    cacheKey: 'scope:u1:POST:stale',
    requestHash: 'hashS',
    lockTtlMs: 10_000,
  });
  assert.equal(recovered.outcome, 'acquired');
});

test('POST /api/transfers replays identical responses across retries and key-reordered JSON without double-debiting', async () => {
  const srv = await startTestServer();
  try {
    const alice = await registerUserWithFunds(srv.baseUrl, 'alice_idem', 500);
    await registerUserWithFunds(srv.baseUrl, 'bob_idem', 0);
    const scaToken = await getScaToken(srv.baseUrl, alice.token, alice.pin, 'transfer', '@bob_idem', 120);

    const idemKey = 'tr-key-0001';
    const res1 = await fetch(`${srv.baseUrl}/api/transfers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alice.token}`,
        'Idempotency-Key': idemKey,
      },
      body: JSON.stringify({
        amount: 120,
        channel: 'anbarr',
        recipient: '@bob_idem',
        note: 'Invoice #42',
        useEscrow: false,
        scaToken,
      }),
    });
    assert.equal(res1.status, 201);
    assert.equal(res1.headers.get('idempotency-key'), idemKey);
    assert.equal(res1.headers.get('idempotency-replayed'), 'false');
    const body1 = (await res1.json()) as {
      transaction: { id: string };
      snapshot: { user: { balance: number } };
    };
    assert.equal(body1.snapshot.user.balance, 380);

    // Retry with same key & semantically identical payload (different JSON key ordering)
    const res2 = await fetch(`${srv.baseUrl}/api/transfers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alice.token}`,
        'Idempotency-Key': idemKey,
      },
      body: JSON.stringify({
        scaToken,
        useEscrow: false,
        note: 'Invoice #42',
        recipient: '@bob_idem',
        channel: 'anbarr',
        amount: 120,
      }),
    });
    assert.equal(res2.status, 201);
    assert.equal(res2.headers.get('idempotency-key'), idemKey);
    assert.equal(res2.headers.get('idempotency-replayed'), 'true');
    const body2 = (await res2.json()) as {
      transaction: { id: string };
      snapshot: { user: { balance: number } };
    };
    assert.equal(body2.transaction.id, body1.transaction.id);
    assert.equal(body2.snapshot.user.balance, 380);

    // Confirm server balance is really 380 (not 260)
    const snapRes = await fetch(`${srv.baseUrl}/api/me`, {
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    const snap = (await snapRes.json()) as { user: { balance: number } };
    assert.equal(snap.user.balance, 380);
  } finally {
    await srv.stop();
  }
});

test('Idempotency state persists across server restarts on shared database store', async () => {
  const sharedDb = new MemoryAnbarrDatabase();
  let token = '';
  let firstTxId = '';
  const idemKey = 'deposit-persist-99';

  const srv1 = await startTestServer(sharedDb);
  try {
    const user = await registerUserWithFunds(srv1.baseUrl, 'persist_user', 0);
    token = user.token;

    const dep1 = await fetch(`${srv1.baseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': idemKey,
      },
      body: JSON.stringify({ amount: 250, channel: 'orange', note: 'Initial cash-in' }),
    });
    assert.equal(dep1.status, 201);
    assert.equal(dep1.headers.get('idempotency-replayed'), 'false');
    const data1 = (await dep1.json()) as {
      transaction: { id: string };
      snapshot: { user: { balance: number } };
    };
    firstTxId = data1.transaction.id;
    assert.equal(data1.snapshot.user.balance, 250);
  } finally {
    await srv1.stop();
  }

  // Boot a brand-new server instance against the shared persisted database store
  const srv2 = await startTestServer(sharedDb);
  try {
    const dep2 = await fetch(`${srv2.baseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': idemKey,
      },
      body: JSON.stringify({ amount: 250, channel: 'orange', note: 'Initial cash-in' }),
    });
    assert.equal(dep2.status, 201);
    assert.equal(dep2.headers.get('idempotency-replayed'), 'true');
    const data2 = (await dep2.json()) as {
      transaction: { id: string };
      snapshot: { user: { balance: number } };
    };
    assert.equal(data2.transaction.id, firstTxId);
    assert.equal(data2.snapshot.user.balance, 250);
  } finally {
    await srv2.stop();
  }
});

test('Middleware rejects concurrent in-flight duplicates with 409 Conflict and Retry-After', async () => {
  const db = new MemoryAnbarrDatabase();
  const app = express();
  app.use(express.json());
  let executions = 0;

  app.post(
    '/pay',
    (_req, res, next) => {
      res.locals.user = { id: 'USR_CONC' };
      next();
    },
    createIdempotencyMiddleware(db.asAnbarrDatabase(), { scope: 'test:pay' }),
    async (_req, res) => {
      executions += 1;
      await new Promise((resolve) => setTimeout(resolve, 60));
      res.status(201).json({ ok: true, executions });
    },
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = `http://127.0.0.1:${addr.port}/pay`;

  try {
    const [r1, r2] = await Promise.all([
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'conc-key-1' },
        body: JSON.stringify({ amount: 50 }),
      }),
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'conc-key-1' },
        body: JSON.stringify({ amount: 50 }),
      }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);
    assert.equal(executions, 1);
    const conflict = r1.status === 409 ? r1 : r2;
    assert.ok(Number(conflict.headers.get('retry-after')) >= 1);

    // Retry after completion replays cached 201 without re-executing handler
    const r3 = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'conc-key-1' },
      body: JSON.stringify({ amount: 50 }),
    });
    assert.equal(r3.status, 201);
    assert.equal(r3.headers.get('idempotency-replayed'), 'true');
    assert.equal(executions, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
});

test('Rejects mismatched payload with 422, isolates keys per user, and releases lock on 4xx failure', async () => {
  const srv = await startTestServer();
  try {
    const userA = await registerUserWithFunds(srv.baseUrl, 'scope_a', 500);
    const userB = await registerUserWithFunds(srv.baseUrl, 'scope_b', 500);

    // User A creates payment link with key K1
    const prA1 = await fetch(`${srv.baseUrl}/api/payment-requests`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.token}`,
        'Idempotency-Key': 'shared-key-K1',
      },
      body: JSON.stringify({ title: 'Order A', amount: 75 }),
    });
    assert.equal(prA1.status, 201);
    assert.equal(prA1.headers.get('idempotency-replayed'), 'false');

    // User A reuses K1 with a DIFFERENT amount -> 422
    const mismatchRes = await fetch(`${srv.baseUrl}/api/payment-requests`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.token}`,
        'Idempotency-Key': 'shared-key-K1',
      },
      body: JSON.stringify({ title: 'Order A', amount: 99 }),
    });
    assert.equal(mismatchRes.status, 422);

    // User B uses the exact same key K1 -> scoped separately, executes cleanly
    const prB = await fetch(`${srv.baseUrl}/api/payment-requests`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userB.token}`,
        'Idempotency-Key': 'shared-key-K1',
      },
      body: JSON.stringify({ title: 'Order B', amount: 150 }),
    });
    assert.equal(prB.status, 201);
    assert.equal(prB.headers.get('idempotency-replayed'), 'false');

    // Failed request (403 invalid SCA) releases lock so retrying with valid SCA and same key succeeds
    const failTransfer = await fetch(`${srv.baseUrl}/api/transfers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.token}`,
        'Idempotency-Key': 'retry-after-fail',
      },
      body: JSON.stringify({
        amount: 50,
        channel: 'anbarr',
        recipient: '@scope_b',
        note: 'Retryable transfer',
        useEscrow: false,
        scaToken: 'sca_invalid_token',
      }),
    });
    assert.equal(failTransfer.status, 403);

    const validSca = await getScaToken(srv.baseUrl, userA.token, userA.pin, 'transfer', '@scope_b', 50);
    const okTransfer = await fetch(`${srv.baseUrl}/api/transfers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.token}`,
        'Idempotency-Key': 'retry-after-fail',
      },
      body: JSON.stringify({
        amount: 50,
        channel: 'anbarr',
        recipient: '@scope_b',
        note: 'Retryable transfer',
        useEscrow: false,
        scaToken: validSca,
      }),
    });
    assert.equal(okTransfer.status, 201);
    assert.equal(okTransfer.headers.get('idempotency-replayed'), 'false');
  } finally {
    await srv.stop();
  }
});

test('Inbound funding webhook requires valid Idempotency-Key and prevents duplicate credits', async () => {
  const prevSecret = process.env.PAYOUT_RAIL_SECRET;
  process.env.PAYOUT_RAIL_SECRET = 'test-rail-secret-for-idempotency';
  const srv = await startTestServer();
  try {
    const merchant = await registerUserWithFunds(srv.baseUrl, 'rail_target', 0);
    const payload = {
      handle: 'rail_target',
      amount: 300,
      channel: 'orange',
      providerRef: 'OM-998877',
    };
    const sig = crypto
      .createHmac('sha256', process.env.PAYOUT_RAIL_SECRET)
      .update(JSON.stringify(payload), 'utf8')
      .digest('hex');

    // Missing Idempotency-Key -> 400
    const missingRes = await fetch(`${srv.baseUrl}/api/webhooks/inbound/funding`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-anbarr-rail-signature': sig,
      },
      body: JSON.stringify(payload),
    });
    assert.equal(missingRes.status, 400);

    // Invalid key with spaces/commas -> 400
    const badRes = await fetch(`${srv.baseUrl}/api/webhooks/inbound/funding`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-anbarr-rail-signature': sig,
        'Idempotency-Key': 'bad key, with comma',
      },
      body: JSON.stringify(payload),
    });
    assert.equal(badRes.status, 400);

    // First valid call -> 201
    const ok1 = await fetch(`${srv.baseUrl}/api/webhooks/inbound/funding`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-anbarr-rail-signature': sig,
        'Idempotency-Key': 'om-settle-998877',
      },
      body: JSON.stringify(payload),
    });
    assert.equal(ok1.status, 201);
    assert.equal(ok1.headers.get('idempotency-replayed'), 'false');
    const b1 = (await ok1.json()) as { ok: boolean; transactionId: string };

    // Replay -> 201 cached, single wallet credit
    const ok2 = await fetch(`${srv.baseUrl}/api/webhooks/inbound/funding`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-anbarr-rail-signature': sig,
        'Idempotency-Key': 'om-settle-998877',
      },
      body: JSON.stringify(payload),
    });
    assert.equal(ok2.status, 201);
    assert.equal(ok2.headers.get('idempotency-replayed'), 'true');
    const b2 = (await ok2.json()) as { ok: boolean; transactionId: string };
    assert.equal(b2.transactionId, b1.transactionId);

    const snapRes = await fetch(`${srv.baseUrl}/api/me`, {
      headers: { Authorization: `Bearer ${merchant.token}` },
    });
    const snap = (await snapRes.json()) as { user: { balance: number } };
    assert.equal(snap.user.balance, 300);

    // A copy of the same signed request with a new Idempotency-Key is the same payment.
    const copied = await fetch(`${srv.baseUrl}/api/webhooks/inbound/funding`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-anbarr-rail-signature': sig,
        'Idempotency-Key': 'attacker-new-key-1',
      },
      body: JSON.stringify(payload),
    });
    assert.equal(copied.status, 200);
    assert.equal(((await copied.json()) as { duplicate?: boolean }).duplicate, true);
    const after = (await (await fetch(`${srv.baseUrl}/api/me`, {
      headers: { Authorization: `Bearer ${merchant.token}` },
    })).json()) as { user: { balance: number } };
    assert.equal(after.user.balance, 300);

    // Without the provider's reference there is nothing to tell payments apart, so it is refused.
    const { providerRef: _omit, ...noRef } = payload;
    const noRefSig = crypto
      .createHmac('sha256', process.env.PAYOUT_RAIL_SECRET)
      .update(JSON.stringify(noRef), 'utf8')
      .digest('hex');
    const noRefRes = await fetch(`${srv.baseUrl}/api/webhooks/inbound/funding`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-anbarr-rail-signature': noRefSig,
        'Idempotency-Key': 'om-settle-no-ref',
      },
      body: JSON.stringify(noRef),
    });
    assert.equal(noRefRes.status, 400);
  } finally {
    await srv.stop();
    if (prevSecret === undefined) {
      delete process.env.PAYOUT_RAIL_SECRET;
    } else {
      process.env.PAYOUT_RAIL_SECRET = prevSecret;
    }
  }
});
