import assert from 'node:assert/strict';
import test from 'node:test';
import { startPracticeApp } from './helpers/practiceApp';

const METER = '04123456789';

async function start(t: { after: (fn: () => Promise<void>) => void }, options: Parameters<typeof startPracticeApp>[0] = {}) {
  const app = await startPracticeApp({ withConsole: true, ...options });
  t.after(() => app.stop());
  const aminata = await app.person('aminata_sesay', { name: 'Aminata Sesay', balance: 300 });
  const buy = async (kind: 'airtime' | 'electricity', account: string, amount: number, target: string, more: object = {}) =>
    app.post('/api/bills', aminata, { kind, account, amount, scaToken: await app.confirm(aminata, 'transfer', `${kind}:${target}`, amount), ...more });
  /** The owner opens the desks in the admin console, and serves people from there. */
  const openDesk = async (...kinds: string[]) => {
    const desk = await app.console(await app.person('the_owner', { name: 'Fatu' }));
    const opened = await desk('POST', '/bills/desk', { ...Object.fromEntries(kinds.map((k) => [k, true])), hours: 'Every day, 8 to 8' });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    return desk;
  };
  const last = async () => (await app.get('/api/transactions?limit=5', aminata)).body.transactions[0];
  return { app, aminata, buy, openDesk, last };
}

test('a closed desk takes nobody’s money, and account replies are never cached', async (t) => {
  const { app, aminata, buy } = await start(t, { isProd: true });
  const options = (await app.get('/api/bills/options', aminata)).body;
  assert.equal(options.airtime.open, false, 'both desks start closed');
  assert.equal(options.electricity.open, false);
  const refused = await buy('electricity', METER, 50, METER);
  assert.equal(refused.status, 403);
  assert.match(refused.body.error, /coming soon\. Nothing was taken/);
  assert.equal(await app.balance(aminata), 300);
  assert.equal((await app.post('/api/bills', null, { kind: 'airtime' })).status, 401);

  const me = await fetch(`${app.base}/api/me`);
  assert.equal(me.status, 401);
  assert.equal(me.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await app.get('/api/auth/unlock-profile?identifier=nobody@example.com')).body, { found: false });
});

test('electricity: the money waits, the desk types in the meter code, and the customer sees it', async (t) => {
  const { app, aminata, buy, openDesk, last } = await start(t);
  const desk = await openDesk('electricity');
  assert.deepEqual((await app.get('/api/bills/options', aminata)).body, {
    airtime: { open: false, min: 5, max: 1000 }, electricity: { open: true, min: 20, max: 5000 }, hours: 'Every day, 8 to 8',
  });
  const bought = await buy('electricity', '0412 345 6789', 100, METER);
  assert.equal(bought.status, 201, JSON.stringify(bought.body));
  assert.equal(bought.body.bill.status, 'waiting');
  assert.equal(bought.body.bill.canCancel, true);
  assert.equal(await app.balance(aminata), 200);
  assert.equal((await last()).status, 'pending');

  const id = bought.body.bill.id as string;
  const waiting = (await desk('GET', '/bills')).body.orders;
  assert.deepEqual(waiting.map((b: any) => [b.id, b.ownerName, b.account]), [[id, 'Aminata Sesay', METER]]);
  assert.equal((await desk('GET', '/overview')).body.toBuy, 1);
  assert.equal((await desk('POST', `/bills/${id}/take`)).status, 200);
  assert.equal((await app.post(`/api/bills/${id}/cancel`, aminata)).status, 409, 'too late to cancel');
  assert.match((await desk('POST', `/bills/${id}/done`, { code: '1234' })).body.error, /20 digits/);
  assert.equal((await desk('POST', `/bills/${id}/done`, { code: '1234-5678-9012-3456-7890' })).status, 200);
  const seen = (await app.get(`/api/bills/${id}`, aminata)).body.bill;
  assert.equal(seen.status, 'done');
  assert.equal(seen.token, '1234 5678 9012 3456 7890');
  assert.equal((await last()).receiptToken, seen.token, 'the code is on the receipt too');
  assert.equal((await last()).status, 'completed');
  assert.match((await desk('POST', `/bills/${id}/give-back`, { reason: 'Mistake' })).body.error, /already finished/);
  assert.equal(await app.balance(aminata), 200);
  assert.deepEqual((await desk('GET', '/bills?view=finished')).body.orders.map((b: any) => b.id), [id]);
  assert.ok((await desk('GET', '/log')).body.entries.some((e: any) => e.action === 'bill_done'));
});

test('money goes back when the customer cancels or the desk cannot buy it, and does not use up the daily limit', async (t) => {
  const { app, aminata, buy, openDesk } = await start(t);
  const desk = await openDesk('airtime', 'electricity');
  const airtime = await buy('airtime', '076 111 222', 20, '+23276111222');
  assert.equal(airtime.status, 201, JSON.stringify(airtime.body));
  assert.equal(airtime.body.bill.network, 'orange');
  const cancelled = await app.post(`/api/bills/${airtime.body.bill.id}/cancel`, aminata);
  assert.equal(cancelled.body.bill.status, 'failed');
  assert.equal(await app.balance(aminata), 300);
  assert.equal((await app.post(`/api/bills/${airtime.body.bill.id}/cancel`, aminata)).status, 409);
  assert.equal(await app.balance(aminata), 300, 'given back once');

  const power = await buy('electricity', METER, 200, METER);
  assert.equal((await desk('POST', `/bills/${power.body.bill.id}/give-back`, {})).status, 400, 'the customer is told why');
  assert.equal((await desk('POST', `/bills/${power.body.bill.id}/give-back`, { reason: 'The meter number was not found.' })).status, 200);
  assert.equal(await app.balance(aminata), 300);
  assert.equal((await app.get(`/api/bills/${power.body.bill.id}`, aminata)).body.bill.failureReason, 'The meter number was not found.');
  assert.equal(await app.db.getUserDailyOutflow(aminata.id), 0);
});

test('amounts, numbers and other people’s orders are checked', async (t) => {
  const { app, aminata, buy, openDesk } = await start(t);
  await openDesk('airtime', 'electricity');
  const other = await app.person('isatu', { balance: 10 });
  assert.match((await buy('airtime', '076111222', 2, '+23276111222')).body.error, /from SLE 5\.00 to SLE 1,000\.00/);
  assert.match((await buy('electricity', '12', 50, '12')).body.error, /meter number/);
  assert.match((await buy('airtime', '12345', 20, '12345')).body.error, /phone|number/i);
  assert.equal((await app.post('/api/bills', aminata, { kind: 'water', account: METER, amount: 50 })).status, 400);
  const mine = await buy('electricity', METER, 50, METER);
  assert.equal((await app.get(`/api/bills/${mine.body.bill.id}`, other)).status, 404);
  assert.equal((await app.post(`/api/bills/${mine.body.bill.id}/cancel`, other)).status, 404);
  assert.equal((await app.get('/api/bills', other)).body.bills.length, 0);
  assert.equal(await app.balance(aminata), 250);
});
