import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { deleteAccount, findDeletionBlockers } from '../server/accountDeletion';
import type { StoredCheckoutSession, StoredFundraiser, StoredRailMovement, StoredUser } from '../server/db';
import { getIdCheck, saveIdCheck } from '../server/idChecks';
import type { Queryable } from '../server/guard';
import { INFO_PAGE_META, infoPageFor } from '../src/lib/infoPages';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';
import { createMonitorStore } from './helpers/monitorStore';

const PIN = '492716';
const at = new Date('2026-12-16T10:00:00.000Z').toISOString();

async function startTestApp(monitorStore: Queryable | null = null) {
  const store = new MemoryAnbarrDatabase();
  const db = store.asAnbarrDatabase();
  const { app, close } = await createServerApp({
    db, isProd: false, attachVite: false, disableWorker: true, mobileMoneyRail: null, monitorStore,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, data: (await res.json().catch(() => ({}))) as any };
  };
  const signUp = async (handle: string, phone: string, name = `Person ${handle}`) => {
    const reg = await call('POST', '/api/auth/register', undefined, {
      name, handle, email: `${handle}@example.com`, phone, role: 'buyer', password: 'StrongPassword123!',
    });
    assert.equal(reg.status, 201, JSON.stringify(reg.data));
    const token = reg.data.token as string;
    assert.equal((await call('POST', '/api/auth/pin', token, { pin: PIN })).status, 200);
    return { id: reg.data.snapshot.user.id as string, token };
  };
  const change = (id: string, patch: Partial<StoredUser>) =>
    db.runInTransaction(async () => db.updateUser({ ...(await db.getUserById(id))!, ...patch }));
  const stop = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    close();
  };
  return { store, db, call, signUp, change, stop };
}

const fundraiser = (organiserId: string, over: Partial<StoredFundraiser> = {}): StoredFundraiser => ({
  id: 'FND-ONE', organiserId, organiserName: 'Person aminata', organiserHandle: '@aminata', title: 'School roof',
  story: 'The roof of our school fell in.', beneficiaryName: 'Aunty Mariama', location: 'Bo', category: 'education',
  goalAmount: 1000, raisedAmount: 100, balance: 0, withdrawnAmount: 100, donationCount: 1, photoVersion: 1,
  status: 'completed', reportCount: 0, listed: true, createdAt: at, updatedAt: at, ...over,
});

const movement = (userId: string, over: Partial<StoredRailMovement> = {}): StoredRailMovement => ({
  id: 'DEP-ONE', kind: 'deposit', userId, network: 'orange', phone: '+23276111111', amount: 50, fee: 0,
  status: 'completed', idempotencyKey: 'key-one', attempt: 1, createdAt: at, updatedAt: at, ...over,
});

const checkout = (merchantId: string, over: Partial<StoredCheckoutSession> = {}): StoredCheckoutSession => ({
  id: 'CHK-ONE', merchantId, merchantName: 'Shop', merchantHandle: '@shop', publicKey: 'pk', amount: 40,
  refundedAmount: 0, reservedAmount: 0, title: 'Shoes', allowedOrigins: [], status: 'paid', createdAt: at, expiresAt: at, ...over,
});

test('Deleting an account needs the PIN, ends every session and removes the person, keeping payments', async () => {
  const monitor = createMonitorStore();
  const { store, db, call, signUp, change, stop } = await startTestApp(monitor);
  try {
    const a = await signUp('aminata', '+23276111111', 'Aminata Kargbo');
    const b = await signUp('brima', '+23276222222');
    const second = await call('POST', '/api/auth/login', undefined, { identifier: 'aminata', password: 'StrongPassword123!' });
    assert.equal(second.status, 200);

    // A payment each way, so both sides have history and the balance ends at zero.
    await change(a.id, { balance: 30, uid: 'google-uid', idReference: 'NIN-778899', biometricPreviewEnabled: true,
      biometricCredentials: [{ id: 'passkey-aminata', publicKeySpki: 'x', algorithm: -7, counter: 0, deviceLabel: 'Tecno', createdAt: at }] });
    const sca = await call('POST', '/api/auth/sca-authorize', a.token, { action: 'transfer', target: '@brima', amount: 30, method: 'pin', pin: PIN });
    assert.equal((await call('POST', '/api/transfers', a.token, { amount: 30, channel: 'anbarr', recipient: '@brima', scaToken: sca.data.scaToken })).status, 201);
    await call('POST', '/api/recipients', a.token, { name: 'Landlord', handleOrAccount: '@landlord' });
    const listing = await call('POST', '/api/marketplace/listings', a.token, { title: 'Palm oil', description: 'Five litres of palm oil', category: 'Goods', price: 20 });
    assert.equal(listing.status, 201, JSON.stringify(listing.data));
    const link = await call('POST', '/api/payment-requests', a.token, { title: 'Lunch', amount: 10 });
    assert.equal(link.status, 201);
    await db.insertFundraiser(fundraiser(a.id));
    await db.saveFundraiserPhoto('FND-ONE', 'image/png', 'AAAA');
    await db.insertRailMovement(movement(a.id));
    await saveIdCheck(monitor, a.id, { documentType: 'nin', idReference: 'NIN-778899', fullLegalName: 'Aminata Kargbo',
      dateOfBirth: '1990-01-01', nationality: 'Sierra Leone', addressLine: '1 Main Rd', city: 'Bo', phone: '+23276111111' }, Date.now());

    assert.equal((await call('POST', '/api/me/deletion', undefined, { pin: PIN })).status, 401);
    assert.equal((await call('POST', '/api/me/deletion', a.token, {})).status, 400);
    const wrong = await call('POST', '/api/me/deletion', a.token, { pin: '111222' });
    assert.equal(wrong.status, 401);
    assert.match(wrong.data.error, /PIN is wrong/);
    assert.equal((await call('GET', '/api/me', a.token)).status, 200, 'a wrong PIN deletes nothing');

    assert.deepEqual((await call('GET', '/api/me/deletion', a.token)).data.blockers, []);
    const done = await call('POST', '/api/me/deletion', a.token, { pin: PIN });
    assert.equal(done.status, 200, JSON.stringify(done.data));

    // Every way in is closed, on every phone.
    assert.equal((await call('GET', '/api/me', a.token)).status, 401);
    assert.equal((await call('GET', '/api/me', second.data.token)).status, 401);
    assert.equal((await call('POST', '/api/auth/login', undefined, { identifier: 'aminata', password: 'StrongPassword123!' })).status, 401);
    assert.equal((await call('POST', '/api/auth/login-pin', undefined, { identifier: 'aminata', pin: PIN })).status, 401);
    assert.equal(await db.getUserByUid('google-uid'), null);

    // The account row is an empty shell.
    const shell = (await db.getUserById(a.id))!;
    assert.deepEqual(
      [shell.name, shell.phone, shell.pinHash, shell.uid, shell.idReference, shell.passwordHash, shell.biometricCredentials.length],
      ['Closed account', '', undefined, undefined, undefined, '', 0],
    );
    assert.doesNotMatch(shell.email + shell.handle, /aminata/);

    // The kept record, and nothing about the person outside it and the payment rows.
    const kept = store.closedAccount(a.id)!;
    assert.deepEqual([kept.name, kept.handle, kept.phone], ['Aminata Kargbo', 'aminata', '+23276111111']);
    assert.equal(Number(kept.keepUntil.slice(0, 4)) - Number(kept.deletedAt.slice(0, 4)), 5);
    const rest = store.dump({ except: ['closedAccounts', 'transactions', 'railMovements', 'users'] });
    for (const gone of ['aminata@example.com', 'passkey-aminata', 'Aminata Kargbo', 'Landlord', 'Palm oil', 'Lunch', 'roof of our school', 'Aunty Mariama', 'AAAA']) {
      assert.ok(!rest.includes(gone), `still stored: ${gone}`);
    }
    assert.ok(!store.dump().includes('aminata@example.com'));

    const mine = await db.getUserTransactions(a.id, { limit: 15, offset: 0 });
    assert.equal(mine.total, 1);
    assert.equal(mine.transactions[0].amount, 30);
    assert.equal(store.allRailMovements().length, 1);
    const theirs = await call('GET', '/api/me', b.token);
    assert.equal(theirs.data.transactions[0].counterpartyName, 'Aminata Kargbo', 'the other side keeps its history');

    // The ID record is kept, but no longer waits for a check.
    const idCheck = (await getIdCheck(monitor, a.id))!;
    assert.deepEqual([idCheck.fullLegalName, idCheck.status], ['Aminata Kargbo', 'rejected']);

    // Public leftovers are gone.
    assert.equal((await call('GET', '/api/fundraisers/FND-ONE')).status, 404);
    assert.equal((await call('GET', '/api/fundraisers/FND-ONE/photo')).status, 404);
    assert.equal((await call('GET', `/api/payment-requests/${link.data.paymentRequest?.code ?? 'X'}`)).status, 404);
    const directory = await call('GET', `/api/directory?q=${(await db.getUserById(a.id))!.handle}`, b.token);
    assert.equal(directory.data.users.length, 0);
  } finally {
    await stop();
  }
});

test('A deleted account cannot be paid, its @handle is never reissued, and its owner can start again', async () => {
  const { db, call, signUp, change, stop } = await startTestApp();
  try {
    const a = await signUp('aminata', '+23276111111');
    const b = await signUp('brima', '+23276222222');
    await change(b.id, { balance: 100 });
    assert.equal((await call('POST', '/api/me/deletion', a.token, { pin: PIN })).status, 200);
    const shell = (await db.getUserById(a.id))!;

    for (const target of ['@aminata', `@${shell.handle}`, shell.email]) {
      const sca = await call('POST', '/api/auth/sca-authorize', b.token, { action: 'transfer', target, amount: 10, method: 'pin', pin: PIN });
      const paid = await call('POST', '/api/transfers', b.token, { amount: 10, channel: 'anbarr', recipient: target, scaToken: sca.data.scaToken });
      assert.equal(paid.status, 404);
      assert.match(paid.data.error, /No Anbarr Pay account/);
    }
    assert.equal((await db.getUserById(b.id))!.balance, 100);
    await assert.rejects(change(a.id, { balance: 5 }), /was deleted/);
    assert.equal((await db.getUsersByIdsForUpdate([a.id, b.id])).size, 1);

    assert.equal((await call('GET', '/api/auth/handle-available?handle=aminata')).data.available, false);
    const body = { name: 'Aminata Again', email: 'aminata@example.com', phone: '+23276111111', role: 'buyer', password: 'StrongPassword123!' };
    const reused = await call('POST', '/api/auth/register', undefined, { ...body, handle: 'aminata' });
    assert.equal(reused.status, 409);
    assert.equal((await call('POST', '/api/auth/register', undefined, { ...body, handle: 'aminata2' })).status, 201);
  } finally {
    await stop();
  }
});

test('Each unfinished thing refuses the deletion and says what to do first', async () => {
  type App = Awaited<ReturnType<typeof startTestApp>>;
  const order = (buyerId: string, sellerId: string) => ({
    id: 'ORD-ONE', title: 'Rice', buyerId, buyerName: 'B', buyerHandle: '@b', sellerId, sellerName: 'S', sellerHandle: '@s',
    quantity: 1, totalAmount: 20, note: '', status: 'in_escrow' as const, createdAt: at, updatedAt: at,
  });
  const cases: Array<{ name: string; code: string; says: RegExp; set: (app: App, me: string) => Promise<unknown> }> = [
    { name: 'a balance', code: 'BALANCE', says: /SLE 1,250\.50 in your wallet.*Cash it out or send it/, set: (app, me) => app.change(me, { balance: 1250.5 }) },
    { name: 'money on a card', code: 'CARD_BALANCE', says: /on a card.*back to your wallet/, set: (app, me) =>
      app.db.insertCard({ id: 'CRD-1', userId: me, label: 'Card', last4: '1111', maskedNumber: '•••• 1111', fullNumber: '1', expiry: '01/30', cvv: '1', balance: 5, monthlyLimit: 10, frozen: false, createdAt: at } as any) },
    { name: 'a top-up in progress', code: 'PAYMENT_IN_PROGRESS', says: /still in progress.*Wait/, set: (app, me) => app.db.insertRailMovement(movement(me, { status: 'processing' })) },
    { name: 'a cash-out in progress', code: 'PAYMENT_IN_PROGRESS', says: /^A payment is still in progress/, set: async (app, me) => {
      await app.db.insertRailMovement(movement(me, { kind: 'withdrawal', status: 'processing', transactionId: 'TXN-W' }));
      await app.db.insertTransaction({ id: 'TXN-W', userId: me, type: 'withdrawal', status: 'pending', amount: 50, fee: 0, direction: 'debit', channel: 'orange', counterpartyName: '076', note: '', createdAt: at, balanceAfter: 0 } as any);
    } },
    { name: 'an order they are buying', code: 'PROTECTED_ORDER', says: /safe payment that is not finished.*say you got what you paid for/, set: (app, me) => app.db.insertOrder(order(me, 'USR-X')) },
    { name: 'an order they are selling', code: 'PROTECTED_ORDER', says: /safe payment that is not finished.*Wait until/, set: (app, me) => app.db.insertOrder(order('USR-X', me)) },
    { name: 'a shop checkout they paid', code: 'PROTECTED_ORDER', says: /safe payment that is not finished/, set: (app, me) => app.db.insertCheckoutSession(checkout('USR-X', { payerId: me, escrow: true, escrowStatus: 'held' })) },
    { name: 'an active fundraiser', code: 'ACTIVE_FUNDRAISER', says: /fundraiser that is not closed.*close it/, set: (app, me) => app.db.insertFundraiser(fundraiser(me, { status: 'active' })) },
    { name: 'a paused fundraiser', code: 'ACTIVE_FUNDRAISER', says: /not closed/, set: (app, me) => app.db.insertFundraiser(fundraiser(me, { status: 'paused' })) },
    { name: 'money in a closed fundraiser', code: 'FUNDRAISER_BALANCE', says: /still has money.*withdraw/, set: (app, me) => app.db.insertFundraiser(fundraiser(me, { balance: 10 })) },
    { name: 'a fundraiser under review', code: 'FUNDRAISER_REVIEW', says: /reviewing.*Contact us/, set: (app, me) => app.db.insertFundraiser(fundraiser(me, { status: 'taken_down', balance: 10 })) },
    { name: 'a shop reserve', code: 'SHOP_RESERVE', says: /held for refunds.*3 days after each sale/, set: (app, me) => app.change(me, { reservedBalance: 15 }) },
  ];
  for (const c of cases) {
    const app = await startTestApp();
    try {
      const me = await app.signUp('aminata', '+23276111111');
      await c.set(app, me.id);
      const check = await app.call('GET', '/api/me/deletion', me.token);
      assert.deepEqual(check.data.blockers.map((b: { code: string }) => b.code), [c.code], c.name);
      const res = await app.call('POST', '/api/me/deletion', me.token, { pin: PIN });
      assert.equal(res.status, 409, c.name);
      assert.match(res.data.error, c.says, c.name);
      const after = await app.call('GET', '/api/me', me.token);
      assert.equal(after.status, 200, `${c.name}: still signed in`);
      assert.equal(after.data.user.handle, '@aminata');
      assert.equal(app.store.closedAccount(me.id), undefined);
    } finally {
      await app.stop();
    }
  }
});

test('Finished business does not stand in the way, and an admin account is refused', async () => {
  const { db, signUp, stop } = await startTestApp();
  const before = process.env.ADMIN_ACCOUNT_IDS;
  try {
    const a = await signUp('aminata', '+23276111111');
    await db.insertRailMovement(movement(a.id, { status: 'failed' }));
    await db.insertFundraiser(fundraiser(a.id));
    await db.insertCheckoutSession(checkout(a.id, { escrow: true, escrowStatus: 'released' }));
    await db.insertCheckoutSession(checkout(a.id, { id: 'CHK-OPEN', status: 'open' }));
    assert.deepEqual(await findDeletionBlockers(db, (await db.getUserById(a.id))!), []);

    process.env.ADMIN_ACCOUNT_IDS = a.id;
    const refused = await deleteAccount(db, a.id);
    assert.ok(!refused.ok && refused.blockers[0].code === 'ADMIN_ACCOUNT');
    delete process.env.ADMIN_ACCOUNT_IDS;

    assert.ok((await deleteAccount(db, a.id)).ok);
    assert.equal(await db.getCheckoutSessionById('CHK-OPEN'), null, 'an unpaid checkout can no longer be paid');
    assert.ok(await db.getCheckoutSessionById('CHK-ONE'), 'a paid one is a payment record');
  } finally {
    if (before === undefined) delete process.env.ADMIN_ACCOUNT_IDS;
    else process.env.ADMIN_ACCOUNT_IDS = before;
    await stop();
  }
});

test('The public page has its own address, and the phone app can step back out of the dialog', () => {
  assert.equal(infoPageFor('/delete-account'), 'delete-account');
  assert.equal(infoPageFor('/delete-account/'), 'delete-account');
  const { rewrites } = JSON.parse(fs.readFileSync('vercel.json', 'utf8')) as { rewrites: Array<{ source: string; destination: string }> };
  for (const [id, page] of Object.entries(INFO_PAGE_META)) {
    assert.equal(rewrites.find((r) => r.source === page.path)?.destination, `/${id}.html`);
  }
  const dialog = fs.readFileSync('src/components/modals/DeleteAccountFlow.tsx', 'utf8');
  // Closing the PIN page goes one step back, and never while the account is being deleted.
  assert.match(dialog, /<Sheet title="Enter your PIN" onClose=\{\(\) => !busy && setStep\('explain'\)\}>/);
});
