import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { loanDueAfter, loanStanding } from '../src/lib/loans';
import type { Loan, LoansInfo } from '../src/types';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';
import { createMonitorStore, userRow } from './helpers/monitorStore';

type Reply = LoansInfo & { error?: string; loan: Loan; blockers: Array<{ code: string }> };

async function setUp() {
  process.env.CRON_SECRET = 'loans-test-cron-secret';
  const db = new MemoryAnbarrDatabase().asAnbarrDatabase();
  const clock = { today: '2027-03-01' };
  const { app, close } = await createServerApp({ db, isProd: false, attachVite: false, disableWorker: true, osusuToday: () => clock.today });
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
  const user = async (who: string) => (await db.getUserById(people[who].id))!;
  const change = async (who: string, to: object) => {
    const u = await user(who);
    await db.runInTransaction(() => db.updateUser({ ...u, ...to }));
  };
  for (const [i, handle] of ['mariama', 'sorie', 'lender', 'lendertwo'].entries()) {
    const res = await call('', 'POST', '/api/auth/register', { name: `Person ${handle}`, handle, email: `${handle}@example.com`, phone: `+2327655502${i}`, role: 'buyer', password: 'StrongPassword123!' });
    people[handle] = { token: (res.body as unknown as { token: string }).token, id: (await db.getUserByEmailOrHandle(handle))!.id };
    assert.equal((await call(handle, 'POST', '/api/auth/pin', { pin: '4829' })).status, 200);
    const lends = handle.startsWith('lender');
    await change(handle, { kycTier: 'verified', idReference: 'NIN-123456', balance: lends ? 5_000 : 0 });
    if (lends) await db.setLender(people[handle].id, true, new Date().toISOString());
  }
  const pin = async (who: string, target: string, amount: number) =>
    ((await call(who, 'POST', '/api/auth/sca-authorize', { action: 'transfer', target, amount, method: 'pin', pin: '4829' })).body as unknown as { scaToken: string }).scaToken;
  const ask = async (who = 'mariama', over: Partial<{ amount: number; every: string; parts: number; business: string; purpose: string }> = {}) => {
    const body = { business: 'Rice stall, Lumley', purpose: 'Ten bags of rice to sell', amount: 1_000, every: 'week', parts: 3, ...over };
    return call(who, 'POST', '/api/loans', { ...body, scaToken: await pin(who, `loan:ask:${body.every}:${body.parts}`, body.amount) });
  };
  const give = async (who: string, l: Loan) => call(who, 'POST', `/api/loans/${l.id}/approve`, { scaToken: await pin(who, `loan:${l.id.toLowerCase()}:give`, l.amount) });
  let n = 0;
  const pay = async (who: string, l: Loan, amount: number, key = `loan-pay-key-${(n += 1)}`) =>
    call(who, 'POST', `/api/loans/${l.id}/pay`, { amount, scaToken: await pin(who, `loan:${l.id.toLowerCase()}:pay`, amount) }, key);
  const sweep = async (day: string) => {
    clock.today = day;
    const res = await fetch(`${base}/api/internal/frequent-sweep`, { method: 'POST', headers: { Authorization: 'Bearer loans-test-cron-secret' } });
    return ((await res.json()) as { loans: number }).loans;
  };
  const wallet = async (who: string) => (await user(who)).balance;
  const mine = async (who = 'mariama') => (await call(who, 'GET', '/api/loans')).body;
  const running = async () => {
    const l = (await ask()).body.loan;
    assert.equal((await give('lender', l)).status, 200);
    return l;
  };
  return {
    db, call, ask, give, pay, pin, sweep, wallet, mine, change, running, people,
    done: async () => {
      await close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('parts add up to exactly the loan, and dates run from the first part', () => {
  const l = { amount: 1_000, every: 'week' as const, parts: 3, startsOn: '2027-03-08', paid: 0 };
  assert.deepEqual([1, 2, 3].map((n) => loanDueAfter(l, n)), [333.33, 666.66, 1_000]);
  assert.deepEqual(loanStanding(l, '2027-03-07'), { left: 1_000, dueNow: 0, late: 0, next: { n: 1, amount: 333.33, dueOn: '2027-03-08' } });
  assert.deepEqual(loanStanding(l, '2027-03-15'), { left: 1_000, dueNow: 666.66, late: 333.33, next: { n: 1, amount: 333.33, dueOn: '2027-03-08' } });
  assert.deepEqual(loanStanding({ ...l, paid: 666.66 }, '2027-03-08').next, { n: 3, amount: 333.34, dueOn: '2027-03-22' });
  assert.equal(loanStanding({ ...l, paid: 1_000 }, '2027-04-01').next, null);
});

test('ask, lend, pay back on each day: nobody gains or loses a cent', async () => {
  const t = await setUp();
  try {
    const asked = await t.ask();
    assert.equal(asked.status, 201, asked.body.error);
    assert.equal(asked.body.loan.status, 'waiting');
    assert.equal(await t.wallet('mariama'), 0);

    const seen = (await t.mine('lender')).lending!.waiting;
    assert.deepEqual(seen.map((l) => [l.borrower.name, l.borrower.phone, l.amount, l.borrower.finished]), [['Person mariama', '+23276555020', 1_000, 0]]);
    assert.equal((await t.mine('sorie')).lending, null);

    const given = await t.give('lender', asked.body.loan);
    assert.equal(given.status, 200, given.body.error);
    assert.equal(await t.wallet('mariama'), 1_000);
    assert.equal(await t.wallet('lender'), 4_000);
    assert.deepEqual((await t.mine()).loans[0].next, { n: 1, amount: 333.33, dueOn: '2027-03-08' });

    assert.equal(await t.sweep('2027-03-07'), 0);
    assert.equal(await t.sweep('2027-03-08'), 1);
    assert.equal(await t.sweep('2027-03-08'), 0);
    assert.equal(await t.wallet('mariama'), 666.67);
    assert.equal(await t.sweep('2027-03-15'), 1);
    assert.equal(await t.sweep('2027-03-22'), 1);
    assert.equal(await t.wallet('mariama'), 0);
    assert.equal(await t.wallet('lender'), 5_000);
    assert.equal((await t.mine()).loans[0].status, 'finished');
    assert.equal(await t.sweep('2027-04-22'), 0);

    // Paid back, so they can ask again and the lender sees their record.
    assert.equal((await t.ask()).status, 201);
    assert.equal((await t.mine('lender')).lending!.waiting[0].borrower.finished, 1);
  } finally {
    await t.done();
  }
});

test('a late part is taken when money comes, with nothing added', async () => {
  const t = await setUp();
  try {
    await t.running();
    await t.change('mariama', { balance: 100 });
    assert.equal(await t.sweep('2027-03-16'), 0);
    let l = (await t.mine()).loans[0];
    assert.deepEqual([l.late, l.dueNow, l.left], [666.66, 666.66, 1_000]);
    // Enough for one part: that one is taken, and the rest stays owed.
    await t.change('mariama', { balance: 400 });
    assert.equal(await t.sweep('2027-03-16'), 1);
    assert.equal(await t.wallet('mariama'), 66.67);
    l = (await t.mine()).loans[0];
    assert.deepEqual([l.late, l.left], [333.33, 666.67]);
    await t.change('mariama', { balance: 5_000 });
    await t.sweep('2027-06-01');
    assert.equal(await t.wallet('mariama'), 4_333.33);
    assert.equal((await t.mine()).loans[0].status, 'finished');
  } finally {
    await t.done();
  }
});

test('paying early: any amount up to what is left, once per tap', async () => {
  const t = await setUp();
  try {
    const l = await t.running();
    assert.equal((await t.pay('mariama', l, 1_000.01)).status, 400);
    assert.equal((await t.pay('mariama', l, 0)).status, 400);
    assert.equal((await t.pay('sorie', l, 100)).status, 404);
    assert.equal((await t.pay('mariama', l, 400, 'the-same-tap-key')).status, 200);
    await t.pay('mariama', l, 400, 'the-same-tap-key');
    assert.equal(await t.wallet('mariama'), 600);
    // The first part is covered, and 66.67 of the second.
    assert.equal(await t.sweep('2027-03-08'), 0);
    assert.deepEqual((await t.mine()).loans[0].next, { n: 2, amount: 266.66, dueOn: '2027-03-15' });
    assert.equal((await t.pay('mariama', l, 600)).body.loan.status, 'finished');
    assert.equal(await t.wallet('lender'), 5_000);
    assert.equal((await t.pay('mariama', l, 1)).status, 409);
  } finally {
    await t.done();
  }
});

test('two lenders answering at once: one loan, one payment', async () => {
  const t = await setUp();
  try {
    const l = (await t.ask()).body.loan;
    const answers = await Promise.all([t.give('lender', l), t.give('lendertwo', l), t.call('mariama', 'POST', `/api/loans/${l.id}/cancel`)]);
    assert.equal(answers.filter((a) => a.status === 200).length, 1);
    const total = (await t.wallet('lender')) + (await t.wallet('lendertwo')) + (await t.wallet('mariama'));
    assert.equal(total, 10_000);
    const status = (await t.mine()).loans[0].status;
    assert.equal(await t.wallet('mariama'), status === 'running' ? 1_000 : 0);
  } finally {
    await t.done();
  }
});

test('who may ask, and for what', async () => {
  const t = await setUp();
  try {
    await t.change('sorie', { kycTier: 'standard' });
    assert.equal((await t.mine('sorie')).canAsk, false);
    assert.equal((await t.ask('sorie')).status, 403);
    assert.equal((await t.ask('lender')).status, 403);
    for (const bad of [{ amount: 99 }, { amount: 10_001 }, { parts: 1 }, { parts: 27 }, { parts: 13, every: 'month' }, { every: 'day' }, { business: 'x' }, { purpose: 'stock' }]) {
      assert.equal((await t.ask('mariama', bad)).status, 400, JSON.stringify(bad));
    }
    // The PIN was for other terms.
    const scaToken = await t.pin('mariama', 'loan:ask:week:20', 1_000);
    assert.equal((await t.call('mariama', 'POST', '/api/loans', { business: 'Rice stall', purpose: 'Ten bags of rice', amount: 1_000, every: 'week', parts: 3, scaToken })).status, 403);
    assert.equal((await t.ask()).status, 201);
    assert.equal((await t.ask()).status, 409);
  } finally {
    await t.done();
  }
});

test('only a lender can answer, with a reason for no, and only with enough money', async () => {
  const t = await setUp();
  try {
    const l = (await t.ask()).body.loan;
    assert.equal((await t.give('sorie', l)).status, 404);
    assert.equal((await t.call('sorie', 'POST', `/api/loans/${l.id}/decline`, { reason: 'Not now' })).status, 404);
    await t.change('lendertwo', { balance: 999.99 });
    assert.equal((await t.give('lendertwo', l)).status, 400);
    assert.equal((await t.call('lender', 'POST', `/api/loans/${l.id}/decline`, { reason: '' })).status, 400);
    assert.equal((await t.call('lender', 'POST', `/api/loans/${l.id}/decline`, { reason: 'Please ask for less' })).status, 200);
    const mine = (await t.mine()).loans[0];
    assert.deepEqual([mine.status, mine.reason, mine.lenderName], ['declined', 'Please ask for less', 'Person lender']);
    assert.equal((await t.give('lender', l)).status, 409);
    assert.equal((await t.ask()).status, 201);

    // A lender who was switched off sees and does nothing more.
    await t.db.setLender(t.people.lender.id, false, '');
    assert.equal((await t.mine('lender')).lending, null);
  } finally {
    await t.done();
  }
});

test('neither side can delete their account while money is owed', async () => {
  const t = await setUp();
  try {
    await t.running();
    const codes = async (who: string) => (await t.call(who, 'GET', '/api/me/deletion')).body.blockers.map((b) => b.code);
    assert.ok((await codes('mariama')).includes('OPEN_LOAN'));
    assert.ok((await codes('lender')).includes('LOANS_GIVEN'));
    await t.sweep('2027-06-01');
    assert.ok(!(await codes('mariama')).includes('OPEN_LOAN'));
    assert.ok(!(await codes('lender')).includes('LOANS_GIVEN'));
  } finally {
    await t.done();
  }
});

test('the owner makes a verified account a lender, sees every loan, and can stop them', async () => {
  const store = createMonitorStore();
  const db = new MemoryAnbarrDatabase().asAnbarrDatabase();
  const { app, close } = await createServerApp({ db, monitorStore: store, attachVite: false, disableWorker: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const call = async (method: string, path: string, body: unknown, token?: string, pass?: string) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(pass ? { 'X-Console-Pass': pass } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const signUp = async (handle: string, phone: string) => {
    const res = await call('POST', '/api/auth/register', { name: `Person ${handle}`, handle, email: `${handle}@example.com`, phone, role: 'buyer', password: 'GoodPassword1' });
    const id = res.body.snapshot.user.id as string;
    store.insert('users', userRow(id, { handle }));
    await call('POST', '/api/auth/pin', { pin: '2846' }, res.body.token);
    return { id, token: res.body.token as string };
  };
  const saved = process.env.ADMIN_ACCOUNT_IDS;
  try {
    const owner = await signUp('loan_owner', '076223466');
    const fund = await signUp('loan_fund', '076223467');
    process.env.ADMIN_ACCOUNT_IDS = owner.id;
    const pass = (await call('POST', '/api/admin/unlock', { pin: '2846' }, owner.token)).body.pass as string;
    const admin = (method: string, path: string) => call(method, `/api/admin${path}`, undefined, owner.token, pass);

    // Not the lender themself, and not before their ID is approved.
    assert.equal((await call('POST', `/api/admin/accounts/${fund.id}/lender`, {}, fund.token)).status, 404);
    assert.equal((await admin('POST', `/accounts/${fund.id}/lender`)).status, 400);
    await db.runInTransaction(async () => db.updateUser({ ...(await db.getUserById(fund.id))!, kycTier: 'verified', idReference: 'NIN-123456' }));
    await db.updateUserSecurityState({ ...(await db.getUserById(fund.id))!, kycTier: 'verified', idReference: 'NIN-123456' });
    assert.equal((await admin('POST', `/accounts/${fund.id}/lender`)).status, 200);
    assert.equal((await admin('GET', `/accounts/${fund.id}`)).body.lender, true);
    assert.ok((await call('GET', '/api/loans', undefined, fund.token)).body.lending);

    const at = new Date().toISOString();
    await db.insertLoan({ id: 'LON-1', borrowerId: owner.id, borrowerName: 'Person loan_owner', borrowerHandle: '@loan_owner', business: 'Tailor shop', purpose: 'A new machine', amount: 500, every: 'month', parts: 5, status: 'waiting', lenderId: null, lenderName: null, startsOn: null, paid: 0, reason: null, createdAt: at, updatedAt: at });
    const list = (await admin('GET', '/loans')).body;
    assert.equal(list.lenders, 1);
    assert.deepEqual(list.loans.map((l: any) => [l.borrowerName, l.amount, l.status]), [['Person loan_owner', 500, 'waiting']]);

    assert.equal((await admin('DELETE', `/accounts/${fund.id}/lender`)).status, 200);
    assert.equal((await call('GET', '/api/loans', undefined, fund.token)).body.lending, null);
    const log = (await admin('GET', '/log')).body;
    assert.match(JSON.stringify(log), /lender_added/);
    assert.match(JSON.stringify(log), /lender_removed/);
  } finally {
    if (saved === undefined) delete process.env.ADMIN_ACCOUNT_IDS;
    else process.env.ADMIN_ACCOUNT_IDS = saved;
    await close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
