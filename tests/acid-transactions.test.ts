import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import type { StoredUser } from '../server/db';
import { MemoryAnbarrDatabase, testPhone } from './helpers/memoryStore';

async function startTestApp() {
  const memDb = new MemoryAnbarrDatabase();
  const { app, close } = await createServerApp({
    db: memDb.asAnbarrDatabase(),
    isProd: false,
    attachVite: false,
    disableWorker: true,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    memDb,
    db: memDb.asAnbarrDatabase(),
    baseUrl,
    stop: async () => {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
      close();
    },
  };
}

async function registerVerifiedUser(
  baseUrl: string,
  handle: string,
  email: string,
  pin: string,
  seedDeposit: number,
) {
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: `User ${handle}`,
      handle,
      email,
      phone: testPhone(handle),
      role: 'buyer',
      password: 'StrongPassword123!',
    }),
  });
  assert.equal(regRes.status, 201);
  const regBody = (await regRes.json()) as { token: string; snapshot: { user: { id: string } } };
  const token = regBody.token;
  const userId = regBody.snapshot.user.id;

  const pinRes = await fetch(`${baseUrl}/api/auth/pin`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ pin }),
  });
  assert.equal(pinRes.status, 200);

  const kycRes = await fetch(`${baseUrl}/api/me/kyc`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      phone: testPhone(handle),
      idReference: `NIN-${handle.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8)}-001`,
    }),
  });
  assert.equal(kycRes.status, 200);

  if (seedDeposit > 0) {
    const depRes = await fetch(`${baseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ amount: seedDeposit, channel: 'bank', note: 'Seed balance' }),
    });
    assert.equal(depRes.status, 201);
  }

  return { token, userId, handle, pin };
}

async function authorizeTransferSca(
  baseUrl: string,
  token: string,
  pin: string,
  targetHandle: string,
  amount: number,
): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/sca-authorize`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      action: 'transfer',
      target: targetHandle,
      amount,
      method: 'pin',
      pin,
    }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { scaToken: string };
  return body.scaToken;
}

test('ACID rollback & guards: failed runInTransaction rolls back balance and ledger writes, and direct balance update outside transaction rejects', async () => {
  const memDb = new MemoryAnbarrDatabase();
  const db = memDb.asAnbarrDatabase();

  const user: StoredUser = {
    id: 'USR_ACID_1',
    name: 'Mariama Kamara',
    handle: 'mariama',
    email: 'mariama@example.com',
    phone: '+23276123456',
    role: 'buyer',
    kycTier: 'verified',
    idReference: 'NIN-SL-1000',
    passwordHash: 'hash',
    passwordSalt: 'salt',
    failedPinAttempts: 0,
    totalFailedPinAttempts: 0,
    pinLockoutTier: 0,
    biometricPreviewEnabled: false,
    biometricCredentials: [],
    balance: 1_000,
    reservedBalance: 0,
    createdAt: new Date().toISOString(),
  };
  await db.insertUser(user);

  // Calling financial balance update outside runInTransaction must throw
  await assert.rejects(
    () => db.updateUser({ ...user, balance: 9_999 }),
    /active database transaction/i,
  );
  assert.equal((await db.getUserById(user.id))?.balance, 1_000);

  // Negative balance inside transaction must throw
  await assert.rejects(
    () =>
      db.runInTransaction(async () => {
        await db.updateUser({ ...user, balance: -1 });
      }),
    /cannot be negative/i,
  );
  assert.equal((await db.getUserById(user.id))?.balance, 1_000);

  // Throwing mid-transaction after balance debit & transaction insert must roll back both
  await assert.rejects(
    () =>
      db.runInTransaction(async () => {
        const locked = (await db.getUserById(user.id, { forUpdate: true }))!;
        locked.balance = 400;
        await db.updateUser(locked);
        await db.insertTransaction({
          id: 'TXN_ABORTED',
          userId: user.id,
          type: 'transfer_out',
          status: 'completed',
          amount: 600,
          fee: 0,
          direction: 'debit',
          channel: 'anbarr',
          counterpartyName: 'Test Receiver',
          note: 'Should roll back',
          createdAt: new Date().toISOString(),
          balanceAfter: 400,
        });
        throw new Error('Simulated mid-transaction constraint failure');
      }),
    /Simulated mid-transaction constraint failure/,
  );

  const persisted = await db.getUserById(user.id);
  assert.equal(persisted?.balance, 1_000);
  const txPage = await db.getUserTransactions(user.id, { limit: 10, offset: 0 });
  assert.equal(txPage.total, 0);
});

test('ACID isolation: concurrent transfers exceeding total balance allow strictly one success without negative balance', async () => {
  const { db, baseUrl, stop } = await startTestApp();
  try {
    const sender = await registerVerifiedUser(baseUrl, 'race_sender', 'race_sender@example.com', '4829', 1_000);
    const receiver = await registerVerifiedUser(baseUrl, 'race_recv', 'race_recv@example.com', '5931', 0);

    const sca1 = await authorizeTransferSca(baseUrl, sender.token, sender.pin, '@race_recv', 800);
    const sca2 = await authorizeTransferSca(baseUrl, sender.token, sender.pin, '@race_recv', 800);

    const sendTransfer = (scaToken: string) =>
      fetch(`${baseUrl}/api/transfers`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sender.token}`,
        },
        body: JSON.stringify({
          amount: 800,
          channel: 'anbarr',
          recipient: '@race_recv',
          note: 'Concurrent spend attempt',
          useEscrow: false,
          scaToken,
        }),
      });

    const [res1, res2] = await Promise.all([sendTransfer(sca1), sendTransfer(sca2)]);
    const statuses = [res1.status, res2.status].sort();
    assert.deepEqual(statuses, [201, 400]);

    const finalSender = await db.getUserById(sender.userId);
    const finalReceiver = await db.getUserById(receiver.userId);
    assert.equal(finalSender?.balance, 200);
    assert.equal(finalReceiver?.balance, 800);
  } finally {
    await stop();
  }
});

test('ACID deadlock-free locking: concurrent bidirectional transfers conserve exact total balances', async () => {
  const { db, baseUrl, stop } = await startTestApp();
  try {
    const alice = await registerVerifiedUser(baseUrl, 'alice_acid', 'alice_acid@example.com', '2749', 5_000);
    const bob = await registerVerifiedUser(baseUrl, 'bob_acid', 'bob_acid@example.com', '8391', 5_000);

    const scaAliceToBob = await authorizeTransferSca(baseUrl, alice.token, alice.pin, '@bob_acid', 1_250);
    const scaBobToAlice = await authorizeTransferSca(baseUrl, bob.token, bob.pin, '@alice_acid', 750);

    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/api/transfers`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${alice.token}`,
        },
        body: JSON.stringify({
          amount: 1_250,
          channel: 'anbarr',
          recipient: '@bob_acid',
          note: 'Alice -> Bob',
          useEscrow: false,
          scaToken: scaAliceToBob,
        }),
      }),
      fetch(`${baseUrl}/api/transfers`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bob.token}`,
        },
        body: JSON.stringify({
          amount: 750,
          channel: 'anbarr',
          recipient: '@alice_acid',
          note: 'Bob -> Alice',
          useEscrow: false,
          scaToken: scaBobToAlice,
        }),
      }),
    ]);

    assert.equal(resA.status, 201);
    assert.equal(resB.status, 201);

    const finalAlice = await db.getUserById(alice.userId);
    const finalBob = await db.getUserById(bob.userId);
    assert.equal(finalAlice?.balance, 4_500);
    assert.equal(finalBob?.balance, 5_500);
    assert.equal((finalAlice?.balance ?? 0) + (finalBob?.balance ?? 0), 10_000);
  } finally {
    await stop();
  }
});

test('Security state updates do not clobber concurrent wallet balance credits', async () => {
  const memDb = new MemoryAnbarrDatabase();
  const db = memDb.asAnbarrDatabase();

  const user: StoredUser = {
    id: 'USR_SEC_ISO',
    name: 'Fatu Koroma',
    handle: 'fatu_k',
    email: 'fatu@example.com',
    phone: '+23276999888',
    role: 'buyer',
    kycTier: 'standard',
    passwordHash: 'hash',
    passwordSalt: 'salt',
    failedPinAttempts: 0,
    totalFailedPinAttempts: 0,
    pinLockoutTier: 0,
    biometricPreviewEnabled: false,
    biometricCredentials: [],
    balance: 500,
    reservedBalance: 0,
    createdAt: new Date().toISOString(),
  };
  await db.insertUser(user);

  // Simulate stale snapshot before an inbound credit occurs
  const staleUserSnapshot = (await db.getUserById(user.id))!;

  await db.runInTransaction(async () => {
    const locked = (await db.getUserById(user.id, { forUpdate: true }))!;
    locked.balance = 2_500;
    await db.updateUser(locked);
  });

  // Security/KYC update using stale balance snapshot must preserve the 2,500 balance
  staleUserSnapshot.kycTier = 'verified';
  staleUserSnapshot.idReference = 'NIN-SL-776655';
  await db.updateUserSecurityState(staleUserSnapshot);

  const finalUser = await db.getUserById(user.id);
  assert.equal(finalUser?.balance, 2_500);
  assert.equal(finalUser?.kycTier, 'verified');
  assert.equal(finalUser?.idReference, 'NIN-SL-776655');
});
