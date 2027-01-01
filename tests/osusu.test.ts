import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { osusuDueOn } from '../src/lib/osusu';
import type { OsusuGroup } from '../src/types';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

interface Reply {
  error?: string;
  group: OsusuGroup;
  groups: OsusuGroup[];
}

async function setUp(people: string[], balance = 500) {
  const db = new MemoryAnbarrDatabase().asAnbarrDatabase();
  const clock = { today: '2027-02-01' };
  process.env.CRON_SECRET = 'osusu-test-cron-secret';
  const { app, close } = await createServerApp({ db, isProd: false, attachVite: false, disableWorker: true, osusuToday: () => clock.today });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = `http://127.0.0.1:${addr.port}`;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};

  const call = async (who: string, method: string, path: string, body?: unknown, key?: string) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(tokens[who] ? { Authorization: `Bearer ${tokens[who]}` } : {}), ...(key ? { 'Idempotency-Key': key } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Reply };
  };
  const setBalance = async (who: string, amount: number) => {
    const u = (await db.getUserById(ids[who]))!;
    await db.runInTransaction(() => db.updateUser({ ...u, balance: amount }));
  };
  for (const [i, handle] of people.entries()) {
    const res = await call('', 'POST', '/api/auth/register', {
      name: `Person ${handle}`, handle, email: `${handle}@example.com`, phone: `+2327655500${i}`, role: 'buyer', password: 'StrongPassword123!',
    });
    const reg = res.body as unknown as { token: string };
    tokens[handle] = reg.token;
    ids[handle] = (await db.getUserByEmailOrHandle(handle))!.id;
    assert.equal((await call(handle, 'POST', '/api/auth/pin', { pin: '4829' })).status, 200);
    await setBalance(handle, balance);
  }
  const wallet = async (who: string) => (await db.getUserById(ids[who]))!.balance;
  const approve = async (who: string, id: string, round: number | 'join', amount: number) => {
    const res = await call(who, 'POST', '/api/auth/sca-authorize', { action: 'transfer', target: `osusu:${id.toLowerCase()}:${round}`, amount, method: 'pin', pin: '4829' });
    return (res.body as unknown as { scaToken: string }).scaToken;
  };
  const pay = async (who: string, id: string, round: number, amount = 100) =>
    call(who, 'POST', `/api/osusu/${id}/pay`, { round, scaToken: await approve(who, id, round, amount) });
  const start = async (size = people.length, keepBack = 0, every = 'week', amount = 100) => {
    const made = await call(people[0], 'POST', '/api/osusu', { name: 'Lumley women', amount, size, every, startsOn: '2027-02-05', keepBack });
    assert.equal(made.status, 201, made.body.error);
    return made.body.group;
  };
  const join = async (who: string, g: OsusuGroup) => call(who, 'POST', '/api/osusu/join', { code: g.code, scaToken: await approve(who, g.id, 'join', g.amount) });
  const begin = async (keepBack = 0, every = 'week', amount = 100) => {
    const group = await start(people.length, keepBack, every, amount);
    for (const p of people.slice(1)) assert.equal((await join(p, group)).status, 200);
    const begun = await call(people[0], 'POST', `/api/osusu/${group.id}/start`, { order: 'joined', scaToken: await approve(people[0], group.id, 'join', amount) });
    assert.equal(begun.status, 200, begun.body.error);
    return begun.body.group;
  };
  /** The timed job, as Vercel and the scheduler call it. */
  const sweep = async (day?: string) => {
    if (day) clock.today = day;
    const res = await fetch(`${base}/api/internal/frequent-sweep`, { method: 'POST', headers: { Authorization: 'Bearer osusu-test-cron-secret' } });
    assert.equal(res.status, 200);
  };
  /** Every cent: in wallets, waiting in the pot, and kept back. */
  const total = async () => {
    let cents = 0;
    for (const p of people) cents += Math.round((await wallet(p)) * 100);
    for (const g of await db.listOsusuGroupsFor(ids[people[0]])) {
      for (const p of await db.listOsusuPayments(g.id)) if (p.status === 'held') cents += Math.round(p.amount * 100);
      for (const m of await db.listOsusuMembers(g.id)) cents += Math.round(m.kept * 100);
    }
    return cents / 100;
  };
  return {
    db, clock, ids, call, pay, approve, join, start, begin, wallet, setBalance, total, sweep,
    see: async (who: string, id: string) => (await call(who, 'GET', `/api/osusu/${id}`)).body.group,
    stop: async () => {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
      close();
    },
  };
}

test('due days: daily, weekly, and monthly at the end of a month', () => {
  assert.deepEqual([1, 2, 3].map((r) => osusuDueOn('2027-02-27', 'day', r)), ['2027-02-27', '2027-02-28', '2027-03-01']);
  assert.equal(osusuDueOn('2027-02-05', 'week', 3), '2027-02-19');
  assert.deepEqual([1, 2, 3].map((r) => osusuDueOn('2027-01-31', 'month', r)), ['2027-01-31', '2027-02-28', '2027-03-31']);
});

test('everyone pays, one person takes the pot, and it goes round until all have had a turn', async () => {
  const people = ['ama', 'binta', 'cole'];
  const t = await setUp(people);
  try {
    const g = await t.begin();
    assert.equal(g.pot, 300);
    assert.deepEqual(g.members.map((m) => [m.handle, m.turn, m.turnOn]), [['@ama', 1, '2027-02-05'], ['@binta', 2, '2027-02-12'], ['@cole', 3, '2027-02-19']]);
    for (const [i, receiver] of people.entries()) {
      const before = await t.wallet(receiver);
      for (const p of people) {
        const paid = await t.pay(p, g.id, i + 1);
        assert.equal(paid.status, 201, paid.body.error);
      }
      assert.equal(await t.wallet(receiver), before + 200, 'paid 100, took 300');
    }
    const done = await t.see('ama', g.id);
    assert.equal(done.status, 'finished');
    assert.ok(done.members.every((m) => m.received && m.owes === 0));
    for (const p of people) assert.equal(await t.wallet(p), 500, 'everyone ends where they began');
    const types = (await t.db.getUserTransactions((await t.db.getUserByEmailOrHandle('ama'))!.id)).transactions.map((x) => x.type).sort();
    assert.deepEqual(types, ['osusu_payment', 'osusu_payment', 'osusu_payment', 'osusu_payout']);
  } finally {
    await t.stop();
  }
});

test('nobody can pay twice, pay the wrong round, or pay without their PIN', async () => {
  const t = await setUp(['ama', 'binta']);
  try {
    const g = await t.begin();
    assert.equal((await t.call('ama', 'POST', `/api/osusu/${g.id}/pay`, { round: 1 })).status, 403);
    assert.equal((await t.call('ama', 'POST', `/api/osusu/${g.id}/pay`, { round: 1, scaToken: await t.approve('ama', g.id, 1, 50) })).status, 403, 'approved another amount');
    assert.equal((await t.pay('ama', g.id, 2)).status, 409);
    const tokens = [await t.approve('ama', g.id, 1, 100), await t.approve('ama', g.id, 1, 100)];
    const both = await Promise.all(tokens.map((scaToken) => t.call('ama', 'POST', `/api/osusu/${g.id}/pay`, { round: 1, scaToken })));
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
    assert.equal(await t.wallet('ama'), 400);
    await t.setBalance('binta', 99);
    const poor = await t.pay('binta', g.id, 1);
    assert.equal(poor.status, 400);
    assert.match(poor.body.error!, /Not enough money/);
    assert.equal(await t.wallet('binta'), 99);
  } finally {
    await t.stop();
  }
});

test('the last two people paying at the same moment hand the pot over exactly once', async () => {
  const t = await setUp(['ama', 'binta', 'cole']);
  try {
    const g = await t.begin();
    await t.pay('ama', g.id, 1);
    const tokens = await Promise.all(['binta', 'cole'].map((p) => t.approve(p, g.id, 1, 100)));
    const both = await Promise.all(['binta', 'cole'].map((p, i) => t.call(p, 'POST', `/api/osusu/${g.id}/pay`, { round: 1, scaToken: tokens[i] })));
    assert.deepEqual(both.map((r) => r.status), [201, 201]);
    assert.equal(await t.wallet('ama'), 700);
    assert.equal(await t.total(), 1500);
    assert.equal((await t.see('ama', g.id)).round, 2);
  } finally {
    await t.stop();
  }
});

test('on the due day the payment is taken by itself, not before', async () => {
  const t = await setUp(['ama', 'binta']);
  try {
    const g = await t.begin();
    await t.sweep('2027-02-04');
    assert.equal(await t.wallet('ama'), 500);
    await t.sweep('2027-02-05');
    assert.equal((await t.see('ama', g.id)).round, 2);
    assert.deepEqual([await t.wallet('ama'), await t.wallet('binta')], [600, 400]);
    await t.sweep();
    assert.deepEqual([await t.wallet('ama'), await t.wallet('binta')], [600, 400], 'running it again takes nothing more');
    await t.sweep('2027-02-12');
    assert.equal((await t.see('ama', g.id)).status, 'finished');
    assert.deepEqual([await t.wallet('ama'), await t.wallet('binta')], [500, 500]);
  } finally {
    await t.stop();
  }
});

test('someone who takes the pot and empties their wallet: what was kept back pays for them', async () => {
  const t = await setUp(['ama', 'binta', 'cole']);
  try {
    // Half of ama's two remaining payments: one payment is kept back.
    const g = await t.begin(50);
    assert.equal(g.keptThisRound, 100);
    await t.sweep('2027-02-05');
    assert.equal(await t.wallet('ama'), 600, 'took 200 of the 300 now');
    assert.equal((await t.see('ama', g.id)).myKept, 100);
    await t.setBalance('ama', 0);
    await t.sweep('2027-02-12');
    assert.equal((await t.see('binta', g.id)).round, 2, 'the whole due day is given to find the money');
    await t.sweep('2027-02-13');
    assert.equal((await t.see('binta', g.id)).round, 3, 'then the kept-back money pays');
    assert.equal((await t.see('ama', g.id)).myKept, 0);
    // binta: 500 - 100 - 100 + 200 now, 100 kept back because one payment is left.
    assert.equal(await t.wallet('binta'), 500);

    // Nothing is left for the last round: cole's pot goes out short after three days, and ama owes it.
    await t.sweep('2027-02-22');
    assert.equal((await t.see('cole', g.id)).round, 3);
    await t.sweep('2027-02-23');
    const after = await t.see('ama', g.id);
    assert.equal(after.status, 'finished');
    assert.equal(after.iOwe, 100);
    assert.equal(await t.wallet('cole'), 400, 'one payment short');
    assert.equal((await t.see('cole', g.id)).members.find((m) => m.handle === '@ama')!.owes, 100, 'everyone sees who owes');
    assert.equal(await t.wallet('binta'), 500, 'binta paid all rounds, so the kept-back money came back');

    const { findDeletionBlockers } = await import('../server/accountDeletion');
    const blocked = (await findDeletionBlockers(t.db, (await t.db.getUserByEmailOrHandle('ama'))!)).map((x) => x.code);
    assert.ok(blocked.includes('OSUSU_DEBT'));
    const again = await t.call('ama', 'POST', '/api/osusu', { name: 'Another one', amount: 50, size: 2, every: 'week', startsOn: '2027-02-25', keepBack: 0 });
    assert.equal(again.status, 403);
    assert.match(again.body.error!, /You owe SLE 100.00/);
    assert.equal((await t.call('ama', 'POST', `/api/osusu/${g.id}/settle`)).status, 409, 'no money yet');

    await t.setBalance('ama', 130);
    await t.sweep();
    assert.equal(await t.wallet('ama'), 30);
    assert.equal(await t.wallet('cole'), 500, 'the debt reached the person it was owed to');
    assert.equal((await t.see('ama', g.id)).iOwe, 0);
  } finally {
    await t.stop();
  }
});

test('someone who misses a payment before their turn pays it out of their own pot', async () => {
  const t = await setUp(['ama', 'binta', 'cole']);
  try {
    const g = await t.begin();
    await t.setBalance('cole', 0);
    await t.sweep('2027-02-09');
    assert.equal(await t.wallet('ama'), 600, 'ama got two payments');
    assert.equal((await t.see('cole', g.id)).iOwe, 100);
    await t.sweep('2027-02-16');
    assert.equal((await t.see('cole', g.id)).iOwe, 200);
    await t.setBalance('cole', 100);
    // cole's 100 goes to ama first, so cole's own payment is missing from cole's own pot.
    await t.sweep('2027-02-23');
    assert.equal((await t.see('cole', g.id)).status, 'finished');
    assert.equal((await t.see('cole', g.id)).iOwe, 0);
    assert.deepEqual([await t.wallet('ama'), await t.wallet('binta')], [500, 500], 'nobody lost a cent');
    assert.equal(await t.wallet('cole'), 100);
  } finally {
    await t.stop();
  }
});

test('an Osusu nobody else ever paid into is closed, and nobody owes anything', async () => {
  const t = await setUp(['ama', 'binta', 'cole']);
  try {
    const g = await t.begin();
    await t.pay('ama', g.id, 1);
    for (const p of ['binta', 'cole']) await t.setBalance(p, 0);
    await t.sweep('2027-02-09');
    const after = await t.see('ama', g.id);
    assert.equal(after.status, 'stopped');
    assert.ok(after.members.every((m) => m.owes === 0));
    assert.equal(await t.wallet('ama'), 500);
  } finally {
    await t.stop();
  }
});

for (const keepBack of [0, 25, 50]) test(`whatever people do, no money appears or disappears (${keepBack}% kept back)`, async () => {
  const people = ['ama', 'binta', 'cole', 'dauda'];
  // The same "random" days every run, so a failure can be looked at again.
  let seed = 7 + keepBack;
  const chance = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
  const t = await setUp(people);
  try {
    const g = await t.begin(keepBack);
    let expected = await t.total();
    for (let day = 5; day < 60; day += 1) {
      t.clock.today = new Date(Date.UTC(2027, 1, day)).toISOString().slice(0, 10);
      const who = people[chance(people.length)];
      if (chance(3) === 0) {
        // Someone cashes everything out, or adds some money.
        const next = chance(2) ? 0 : 50 * chance(8);
        expected += next - (await t.wallet(who));
        await t.setBalance(who, next);
      }
      if (chance(3) === 0) await t.pay(who, g.id, (await t.see(who, g.id)).round);
      await t.sweep();
      assert.equal(await t.total(), expected, `${keepBack}% on ${t.clock.today}`);
      for (const p of people) assert.ok((await t.wallet(p)) >= 0);
    }
    assert.equal((await t.see('ama', g.id)).status, 'finished', 'it always gets to the end');
    for (const p of people) {
      expected += 1_000 - (await t.wallet(p));
      await t.setBalance(p, 1_000);
    }
    await t.sweep();
    assert.equal(await t.total(), expected);
    const end = await t.see('ama', g.id);
    assert.ok(end.members.every((m) => m.owes === 0 && m.received), 'with money in every wallet, every debt is paid');
    for (const m of await t.db.listOsusuMembers(g.id)) assert.equal(m.kept, 0);
  } finally {
    await t.stop();
  }
});

test('the organiser can cancel until the first pot is handed over, and the money goes back', async () => {
  const t = await setUp(['ama', 'binta']);
  try {
    const first = await t.begin();
    await t.pay('binta', first.id, 1);
    assert.equal((await t.call('binta', 'POST', `/api/osusu/${first.id}/cancel`)).status, 403);
    assert.equal((await t.call('ama', 'POST', `/api/osusu/${first.id}/cancel`)).status, 200);
    assert.equal(await t.wallet('binta'), 500);
    assert.equal((await t.see('ama', first.id)).status, 'stopped');
    assert.equal((await t.pay('ama', first.id, 1)).status, 409);

    const second = await t.begin();
    await t.pay('ama', second.id, 1);
    await t.pay('binta', second.id, 1);
    assert.equal((await t.see('ama', second.id)).canCancel, false);
    assert.equal((await t.call('ama', 'POST', `/api/osusu/${second.id}/cancel`)).status, 409);
  } finally {
    await t.stop();
  }
});

test('a pot that does not fit in the wallet waits until it does', async () => {
  const t = await setUp(['ama', 'binta']);
  try {
    const g = await t.begin();
    await t.pay('ama', g.id, 1);
    await t.setBalance('ama', 24_900);
    await t.pay('binta', g.id, 1);
    assert.equal(await t.wallet('ama'), 24_900);
    assert.equal((await t.see('ama', g.id)).canCollect, true);
    assert.equal((await t.see('binta', g.id)).canCollect, false);
    assert.equal((await t.call('ama', 'POST', `/api/osusu/${g.id}/settle`)).status, 409, 'still no room');
    await t.setBalance('ama', 1_000);
    assert.equal((await t.call('binta', 'POST', `/api/osusu/${g.id}/settle`)).status, 200, 'anyone in it can move it on');
    assert.equal(await t.wallet('ama'), 1_200);
    assert.equal((await t.see('ama', g.id)).round, 2);
  } finally {
    await t.stop();
  }
});

test('joining: code needed, no more than the size, nobody after it starts, strangers see nothing', async () => {
  const t = await setUp(['ama', 'binta', 'cole']);
  try {
    const g = await t.start(2);
    assert.equal((await t.call('', 'GET', '/api/osusu')).status, 401);
    assert.equal((await t.call('cole', 'GET', `/api/osusu/${g.id}`)).status, 404);
    assert.equal((await t.call('cole', 'GET', '/api/osusu/code/WRONGCOD')).status, 404);
    const look = (await t.call('binta', 'GET', `/api/osusu/code/${g.code.toLowerCase()}`)).body.group;
    assert.equal(look.isMember, false);
    assert.equal(look.pot, 200);
    assert.equal((await t.call('ama', 'POST', `/api/osusu/${g.id}/start`)).status, 400, 'one person is not an Osusu');
    assert.equal((await t.call('binta', 'POST', '/api/osusu/join', { code: g.code })).status, 403, 'joining needs the PIN');
    await t.join('binta', g);
    assert.equal((await t.call('binta', 'POST', '/api/osusu/join', { code: g.code })).body.group.members.length, 2, 'joining twice changes nothing');
    assert.equal((await t.call('cole', 'POST', '/api/osusu/join', { code: g.code })).status, 409);
    assert.equal((await t.call('binta', 'POST', `/api/osusu/${g.id}/start`)).status, 403);
    assert.equal((await t.call('binta', 'POST', `/api/osusu/${g.id}/leave`, { handle: '@ama' })).status, 403);
    assert.equal((await t.call('ama', 'POST', `/api/osusu/${g.id}/leave`, { handle: '@binta' })).status, 200);
    assert.equal((await t.join('cole', g)).status, 200);
    assert.equal((await t.call('ama', 'POST', `/api/osusu/${g.id}/start`)).status, 403, 'starting needs the PIN too');
    t.clock.today = '2027-02-20';
    const begin = async (order: unknown) => t.call('ama', 'POST', `/api/osusu/${g.id}/start`, { order, scaToken: await t.approve('ama', g.id, 'join', 100) });
    for (const bad of [['@cole'], ['@cole', '@cole'], ['@cole', '@binta']]) assert.equal((await begin(bad)).status, 409);
    const begun = (await begin(['@cole', '@ama'])).body.group;
    assert.deepEqual(begun.members.map((m) => [m.handle, m.turn]), [['@cole', 1], ['@ama', 2]]);
    assert.equal(begun.dueOn, '2027-02-20', 'the first day had passed, so it starts today');
    assert.equal((await t.call('cole', 'POST', `/api/osusu/${g.id}/leave`)).status, 409);
  } finally {
    await t.stop();
  }
});

test('bad groups are refused, and an open Osusu stops an account being deleted', async () => {
  const t = await setUp(['ama', 'binta']);
  try {
    const good = { name: 'Lumley women', amount: 100, size: 2, every: 'week', startsOn: '2027-02-05' };
    for (const bad of [{ amount: 0 }, { amount: 2501 }, { amount: 'x' }, { size: 1 }, { size: 31 }, { amount: 2500, size: 11 }, { every: 'year' }, { every: 'toString' }, { startsOn: '2027-01-31' }, { startsOn: '2027-02-30' }, { startsOn: '2028-02-05' }, { name: 'a' }, { keepBack: 10 }]) {
      assert.equal((await t.call('ama', 'POST', '/api/osusu', { ...good, ...bad })).status, 400, JSON.stringify(bad));
    }
    await t.begin();
    const { findDeletionBlockers } = await import('../server/accountDeletion');
    const codes = (await findDeletionBlockers(t.db, (await t.db.getUserByEmailOrHandle('binta'))!)).map((b) => b.code);
    assert.ok(codes.includes('OPEN_OSUSU'));
  } finally {
    await t.stop();
  }
});
