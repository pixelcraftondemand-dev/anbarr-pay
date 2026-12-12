import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { createGuard, looksHostile, moneyFindings, type MoneyFacts, type Observed } from '../server/guard';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';
import { createMonitorStore, paymentRow, userRow } from './helpers/monitorStore';

const HOUR = 3_600_000;

function setup() {
  const store = createMonitorStore();
  const clock = { now: Date.now() };
  const sent: string[] = [];
  const guard = createGuard({
    db: store,
    perPaymentMax: () => 2500,
    notify: async (a) => void sent.push(a.title),
    now: () => clock.now,
  });
  const rules = async () =>
    (await store.query(`SELECT rule, severity, hits FROM guard_alerts WHERE status <> 'closed' ORDER BY rule`)).rows;
  return { store, guard, clock, sent, rules };
}

const request = (over: Partial<Observed> = {}): Observed => ({
  ip: '203.0.113.9', method: 'POST', path: '/api/auth/login', status: 401, events: [],
  secretKey: false, hostileInput: false, ...over,
});
const event = (userId: string, type: string) => ({ userId, type, outcome: 'x', detail: '' });

test('trying many accounts raises one alert, then getting in raises a critical one', async () => {
  const { guard, rules, sent } = setup();
  for (let i = 0; i < 4; i += 1) await guard.review(request({ identifier: `person${i}` }));
  assert.deepEqual(await rules(), []);
  await guard.review(request({ events: [event('USR-1', 'login_failed')] }));
  await guard.review(request({ identifier: 'person9' }));
  const [spray] = await rules();
  assert.equal(spray.rule, 'password_spray');
  assert.equal(Number(spray.hits), 2, 'repeats add to the same alert');
  assert.equal(sent.length, 1, 'and are announced once');

  await guard.review(request({ status: 200, events: [event('USR-2', 'login_success')] }));
  assert.ok((await rules()).some((r) => r.rule === 'attacker_signed_in' && r.severity === 'critical'));
});

test('an ordinary wrong PIN and sign-in raises nothing', async () => {
  const { guard, rules } = setup();
  await guard.review(request({ events: [event('USR-1', 'login_failed')] }));
  await guard.review(request({ status: 200, events: [event('USR-1', 'login_success')] }));
  assert.deepEqual(await rules(), []);
});

test('a closed alert stays quiet for a while, then can come back', async () => {
  const { guard, rules, store, clock } = setup();
  const forged = () => guard.review(request({ path: '/api/webhooks/monime' }));
  for (let i = 0; i < 3; i += 1) await forged();
  assert.equal((await rules())[0].rule, 'forged_callback');
  await store.query(`UPDATE guard_alerts SET status = 'closed', closed_at = $1`, [clock.now]);
  await forged();
  assert.deepEqual(await rules(), []);
  clock.now += 2 * HOUR;
  for (let i = 0; i < 3; i += 1) await forged();
  assert.equal((await rules()).length, 1);
});

test('attack patterns are recognised and ordinary Sierra Leone text is not', () => {
  for (const bad of ["' OR 1=1 --", '<script>alert(1)</script>', 'x UNION SELECT password', '../../../etc/passwd']) {
    assert.equal(looksHostile('/api/transfers', { note: bad }), true, bad);
  }
  for (const fine of ["Mama's rice & cassava", 'select one or 2 bags', 'Order 1 = 2 pairs', 'School fees; term 1']) {
    assert.equal(looksHostile('/api/transfers', { note: fine }), false, fine);
  }
  assert.equal(looksHostile('/api/auth/login', { password: "' OR 1=1" }), false, 'passwords are not inspected');
});

test('payment rules fire on their pattern and stay silent on normal use', () => {
  const now = Date.now();
  const facts = (over: Partial<MoneyFacts> = {}): MoneyFacts => ({
    now, accountAgeMs: 90 * 24 * HOUR, perPaymentMaxMinor: 250_000, out: [], receivedLast2hMinor: 0, ...over,
  });
  const pay = (amountMinor: number, agoMs = 1000) => ({ amountMinor, at: now - agoMs });
  const rules = (f: MoneyFacts) => moneyFindings(f).map((x) => x.rule);

  assert.deepEqual(rules(facts({ out: [pay(50_000), pay(120_000, HOUR)] })), []);
  assert.deepEqual(rules(facts({ out: Array.from({ length: 8 }, () => pay(1_000)) })), ['payment_burst']);
  assert.deepEqual(rules(facts({ receivedLast2hMinor: 200_000, out: [pay(180_000)] })), ['pass_through']);
  assert.deepEqual(rules(facts({ accountAgeMs: HOUR, out: [pay(120_000)] })), ['new_account_payout']);
  assert.deepEqual(rules(facts({ out: [1, 2, 3].map((h) => pay(240_000, h * 4 * HOUR)) })), ['limit_splitting']);
  assert.deepEqual(rules(facts({ credentialChangedAt: now - HOUR, out: [pay(60_000)] })), ['reset_then_payout']);
  assert.deepEqual(rules(facts({ credentialChangedAt: now - HOUR, out: [pay(60_000, 2 * HOUR)] })), []);
});

test('the money check finds tampered balances, stuck payouts and shared cash-out phones', async () => {
  const { store, guard, rules } = setup();
  const old = (h: number) => new Date(Date.now() - h * HOUR).toISOString();
  store.insert('users', userRow('USR-OK', { balance_minor: 5_000 }));
  store.insert('transactions', paymentRow('USR-OK', { balance_after_minor: 9_000, created_at: old(2) }));
  store.insert('transactions', paymentRow('USR-OK', { balance_after_minor: 5_000, created_at: old(1) }));
  store.insert('users', userRow('USR-NEW'));
  await guard.sweep();
  assert.deepEqual(await rules(), [], 'healthy wallets raise nothing');

  store.insert('users', userRow('USR-BAD', { balance_minor: 900_000 }));
  store.insert('transactions', paymentRow('USR-BAD', { balance_after_minor: 1_000 }));
  for (const who of ['A', 'B', 'C']) {
    store.insert('rail_movements', {
      id: `MOV-${who}`, kind: 'withdrawal', user_id: `USR-${who}`, network: 'orange', phone: '+23276999999',
      amount_minor: 5_000, status: who === 'A' ? 'processing' : 'completed', idempotency_key: who,
      created_at: old(5), updated_at: old(5),
    });
  }
  await guard.sweep();
  assert.deepEqual((await rules()).map((r) => r.rule), ['balance_mismatch', 'shared_phone', 'stuck_payouts']);
});

test('the console opens only for a listed account with its PIN, and a hold locks a customer out', async () => {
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
    const owner = await signUp('the_owner', '076123456');
    const customer = await signUp('a_customer', '076123457');
    process.env.ADMIN_ACCOUNT_IDS = owner.id;

    assert.equal((await call('GET', '/api/admin/overview')).status, 404);
    assert.equal((await call('GET', '/api/admin/overview', undefined, customer.token)).status, 404);
    assert.equal((await call('POST', '/api/admin/unlock', { pin: '2846' }, customer.token)).status, 404);
    assert.equal((await call('GET', '/api/me', undefined, customer.token)).body.user.admin, undefined);
    assert.equal((await call('GET', '/api/admin/overview', undefined, owner.token)).status, 403);
    assert.equal((await call('POST', '/api/admin/unlock', { pin: '1111' }, owner.token)).status, 401);

    const opened = await call('POST', '/api/admin/unlock', { pin: '2846' }, owner.token);
    const pass = opened.body.pass as string;
    const forged = `${Date.now() + 9e9}.${pass.split('.')[1]}`;
    assert.equal((await call('GET', '/api/admin/overview', undefined, owner.token, forged)).status, 403);

    const admin = (method: string, path: string, body?: unknown) => call(method, `/api/admin${path}`, body, owner.token, pass);
    const overview = await admin('GET', '/overview');
    assert.equal(overview.body.accounts.total, 2);
    assert.equal(overview.body.team.length, 5);
    const listed = await admin('GET', '/accounts?q=customer');
    assert.deepEqual(listed.body.accounts.map((a: any) => a.handle), ['@a_customer']);
    assert.doesNotMatch(JSON.stringify(listed.body), /password|pin_/i);

    assert.equal((await admin('POST', `/accounts/${owner.id}/hold`, { reason: 'mistake' })).status, 400);
    assert.equal((await admin('POST', `/accounts/${customer.id}/hold`, { reason: 'Stolen phone' })).status, 200);
    assert.equal((await call('GET', '/api/me', undefined, customer.token)).status, 401);
    const login = { identifier: 'a_customer', password: 'GoodPassword1' };
    const refused = await call('POST', '/api/auth/login', login);
    assert.equal(refused.status, 403);
    assert.match(refused.body.error, /on hold/);
    assert.equal((await admin('DELETE', `/accounts/${customer.id}/hold`)).status, 200);
    assert.equal((await call('POST', '/api/auth/login', login)).status, 200);

    for (const path of [`/accounts/${customer.id}`, '/payments', '/alerts', '/alerts?status=closed']) {
      assert.equal((await admin('GET', path)).status, 200, path);
    }
    assert.equal((await admin('POST', '/check-now')).status, 200);
    const log = await admin('GET', '/log');
    assert.deepEqual(log.body.entries.map((e: any) => e.action).sort(), ['account_held', 'console_opened', 'hold_removed', 'money_check']);

    // Shutting a connection out refuses it everywhere except payment callbacks and the console.
    const from = (ip: string, path: string, method = 'GET') =>
      fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'X-Forwarded-For': ip, 'Content-Type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
    assert.equal((await admin('POST', '/blocks', { ip: 'nonsense!', hours: 1 })).status, 400);
    assert.equal((await admin('POST', '/blocks', { ip: '198.51.100.20', hours: 1, reason: 'Testing' })).status, 200);
    assert.deepEqual((await admin('GET', '/blocks')).body.blocks.map((b: any) => b.ip), ['198.51.100.20']);
    const shut = await from('198.51.100.20', '/api/me');
    assert.equal(shut.status, 403);
    assert.deepEqual(await shut.json(), { error: 'Please try again later.' }, 'the refusal says nothing about why');
    assert.notEqual((await from('198.51.100.21', '/api/me')).status, 403, 'a neighbour is not affected');
    assert.notEqual((await from('198.51.100.20', '/api/webhooks/monime', 'POST')).status, 403, 'payment callbacks still arrive');
    assert.equal((await admin('DELETE', '/blocks/198.51.100.20')).body.removed, true);
    assert.notEqual((await from('198.51.100.20', '/api/me')).status, 403);
    const actions = (await admin('GET', '/log')).body.entries.map((e: any) => e.action);
    assert.ok(actions.includes('connection_shut_out') && actions.includes('connection_let_in'));
  } finally {
    if (saved === undefined) delete process.env.ADMIN_ACCOUNT_IDS;
    else process.env.ADMIN_ACCOUNT_IDS = saved;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    close();
  }
});

test('an attacking connection is shut out automatically, longer when it comes back', async () => {
  const { guard, store, clock } = setup();
  const blocks = async () => (await store.query(`SELECT ip, until FROM guard_blocks WHERE until > $1`, [clock.now])).rows;
  for (let i = 0; i < 5; i += 1) await guard.review(request({ identifier: `victim${i}` }));
  const [first] = await blocks();
  assert.equal(first.ip, '203.0.113.9');
  assert.equal(Math.round((Number(first.until) - clock.now) / 60_000), 60, 'trying many accounts: an hour');
  assert.ok((await guard.blockedUntil('203.0.113.9')) > clock.now);
  assert.equal(await guard.blockedUntil('203.0.113.10'), 0);

  assert.equal(await guard.letIn('203.0.113.9'), true);
  await store.query(`UPDATE guard_alerts SET status = 'closed', closed_at = $1`, [clock.now - 2 * HOUR]);
  for (let i = 5; i < 10; i += 1) await guard.review(request({ identifier: `victim${i}` }));
  const [second] = await blocks();
  assert.equal(Math.round((Number(second.until) - clock.now) / 60_000), 240, 'back within a day: four hours');
});

test('one odd request is not shut out, a second attack is, and fake payment messages never are', async () => {
  const { guard, store, clock } = setup();
  const blocks = async () => (await store.query(`SELECT ip FROM guard_blocks WHERE until > $1`, [clock.now])).rows;
  const attack = () => guard.review(request({ path: '/api/transfer', status: 400, hostileInput: true, ip: '192.0.2.5' }));
  await attack();
  assert.deepEqual(await blocks(), []);
  await attack();
  assert.deepEqual((await blocks()).map((b) => b.ip), ['192.0.2.5']);

  for (let i = 0; i < 6; i += 1) await guard.review(request({ path: '/api/webhooks/monime', ip: '192.0.2.77' }));
  assert.ok(!(await blocks()).some((b) => b.ip === '192.0.2.77'), 'a wrong webhook secret must not stop real top-ups');
});
