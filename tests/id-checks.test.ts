import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { holdUncheckedIds } from '../server/idChecks';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';
import { createMonitorStore, userRow } from './helpers/monitorStore';

test('accounts that got higher limits on an unchecked ID go back to standard, with the ID waiting', async () => {
  const store = createMonitorStore();
  store.insert('users', userRow('USR-OLD', { kyc_tier: 'verified', id_reference: 'NIN-123456' }));
  store.insert('users', userRow('USR-OK', { kyc_tier: 'verified', id_reference: 'NIN-654321' }));
  store.insert('users', userRow('USR-STD'));
  store.insert('id_checks', {
    user_id: 'USR-OK', status: 'verified', document_type: 'nin', id_reference: 'NIN-654321', full_name: 'Approved Person',
    date_of_birth: '', nationality: '', address: '', city: '', phone: '', submitted_at: 1, reviewed_at: 2, reviewed_by: 'ADMIN',
  });
  await holdUncheckedIds(store, 5);
  await holdUncheckedIds(store, 6); // running again changes nothing
  const tiers = Object.fromEntries((await store.query(`SELECT id, kyc_tier FROM users`)).rows.map((r) => [r.id, r.kyc_tier]));
  assert.deepEqual(tiers, { 'USR-OLD': 'standard', 'USR-OK': 'verified', 'USR-STD': 'standard' });
  const checks = (await store.query(`SELECT user_id, status, id_reference, submitted_at FROM id_checks ORDER BY user_id`)).rows.map((r) => ({ ...r }));
  assert.deepEqual(checks, [
    { user_id: 'USR-OK', status: 'verified', id_reference: 'NIN-654321', submitted_at: 1 },
    { user_id: 'USR-OLD', status: 'pending', id_reference: 'NIN-123456', submitted_at: 5 },
  ]);
});

test('a typed ID keeps standard limits until an admin approves it, and a declined one can be sent again', async () => {
  const store = createMonitorStore();
  const { app, close } = await createServerApp({
    db: new MemoryAnbarrDatabase().asAnbarrDatabase(), monitorStore: store, attachVite: false, disableWorker: true,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const call = async (method: string, path: string, body?: unknown, token?: string, pass?: string) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(pass ? { 'X-Console-Pass': pass } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const signUp = async (handle: string, phone: string) => {
    const res = await call('POST', '/api/auth/register', {
      name: 'Test Person', handle, email: `${handle}@example.com`, phone, role: 'buyer', password: 'GoodPassword1',
    });
    const id = res.body.snapshot.user.id as string;
    store.insert('users', userRow(id, { handle }));
    await call('POST', '/api/auth/pin', { pin: '2846' }, res.body.token);
    return { id, token: res.body.token as string };
  };
  const saved = process.env.ADMIN_ACCOUNT_IDS;
  try {
    const owner = await signUp('id_owner', '076223456');
    const customer = await signUp('id_customer', '076223457');
    process.env.ADMIN_ACCOUNT_IDS = owner.id;

    const sent = await call('PATCH', '/api/me/kyc', {
      phone: '076223457', idReference: 'NIN-SL-882910', fullLegalName: 'Aminata Kamara', dateOfBirth: '1995-04-02',
      nationality: 'Sierra Leone', addressLine: '12 Siaka Stevens Street', city: 'Freetown', documentType: 'nin',
    }, customer.token);
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.snapshot.user.kycTier, 'standard', 'typing an ID alone does not raise limits');
    assert.equal(sent.body.snapshot.user.limits.perTransactionMax, 2500);
    assert.equal(sent.body.kycSubmission.status, 'pending');
    assert.equal(sent.body.kycSubmission.idNumberMasked.startsWith('NIN-'), true);
    assert.doesNotMatch(sent.body.kycSubmission.idNumberMasked, /882910/, 'the full ID number is not sent back');

    const pass = (await call('POST', '/api/admin/unlock', { pin: '2846' }, owner.token)).body.pass as string;
    const admin = (method: string, path: string, body?: unknown) => call(method, `/api/admin${path}`, body, owner.token, pass);
    assert.equal((await admin('GET', '/overview')).body.idChecksWaiting, 1);
    const waiting = (await admin('GET', '/id-checks')).body.checks;
    assert.equal(waiting.length, 1);
    assert.equal(waiting[0].fullLegalName, 'Aminata Kamara');
    assert.equal(waiting[0].idReference, 'NIN-SL-882910', 'the admin sees the full number to compare');
    assert.equal((await call('POST', `/api/admin/id-checks/${customer.id}/approve`, undefined, customer.token)).status, 404);

    // Declined: the customer sees why, stays on standard limits and can send it again.
    assert.equal((await admin('POST', `/id-checks/${customer.id}/decline`, { reason: 'no' })).status, 400);
    assert.equal((await admin('POST', `/id-checks/${customer.id}/decline`, { reason: 'The name does not match the ID' })).status, 200);
    let me = (await call('GET', '/api/me', undefined, customer.token)).body;
    assert.equal(me.user.kycTier, 'standard');
    assert.equal(me.kycSubmission.status, 'rejected');
    assert.equal(me.kycSubmission.reviewNotes, 'The name does not match the ID');
    assert.equal((await admin('POST', `/id-checks/${customer.id}/approve`)).status, 409, 'a declined ID is not approved by mistake');

    assert.equal((await call('PATCH', '/api/me/kyc', { phone: '076223457', idReference: 'NIN-SL-882911' }, customer.token)).status, 200);
    assert.equal((await admin('POST', `/id-checks/${customer.id}/approve`)).status, 200);
    me = (await call('GET', '/api/me', undefined, customer.token)).body;
    assert.equal(me.user.kycTier, 'verified');
    assert.equal(me.user.limits.perTransactionMax, 250_000);
    assert.equal(me.kycSubmission.status, 'verified');
    assert.equal((await admin('GET', '/id-checks')).body.checks.length, 0);

    const again = await call('PATCH', '/api/me/kyc', { phone: '076223457', idReference: 'NIN-OTHER-1' }, customer.token);
    assert.equal(again.status, 409, 'an approved ID cannot be swapped for another without support');

    const actions = (await admin('GET', '/log')).body.entries.map((e: any) => e.action);
    assert.ok(actions.includes('id_declined') && actions.includes('id_approved'));
  } finally {
    if (saved === undefined) delete process.env.ADMIN_ACCOUNT_IDS;
    else process.env.ADMIN_ACCOUNT_IDS = saved;
    server.close();
    await close();
  }
});
