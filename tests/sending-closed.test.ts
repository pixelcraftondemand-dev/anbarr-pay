import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createGuard } from '../server/guard';
import { MonimeRail } from '../server/monime';
import { createMonitorStore } from './helpers/monitorStore';
import { startPracticeApp, type Person } from './helpers/practiceApp';

/**
 * Monime gives "take money in" and "send money out" separately. Without the second, every cash-out
 * is refused: people must learn that before they type a PIN, and the owner must learn why.
 */

const NOT_OPEN = /Sending to phones and banks is not open yet/;
const MINUTE = 60_000;
type App = Awaited<ReturnType<typeof startPracticeApp>>;

async function start(t: TestContext, options: Parameters<typeof startPracticeApp>[0] = {}) {
  const app = await startPracticeApp(options);
  t.after(() => app.stop());
  return app;
}

const isOpen = async (app: App, who: Person) => (await app.get('/api/me', who)).body.open.sendOut;
const cashOut = async (app: App, who: Person, amount: number, phone = '076111222') =>
  app.post('/api/wallet/withdraw', who, {
    channel: 'orange', destination: phone, amount, scaToken: await app.confirm(who, 'withdraw', phone, amount),
  });

test('when Monime does not let us send, people hear it before they type an amount or a PIN', async (t) => {
  const app = await start(t);
  app.monime.sendingAnswer = 403;
  const aminata = await app.person('aminata_sesay', { balance: 500 });
  assert.equal(await isOpen(app, aminata), false);

  const name = await app.post('/api/wallet/payee-name', aminata, { channel: 'orange', account: '076111222' });
  assert.equal(name.status, 503, JSON.stringify(name.body));
  assert.match(name.body.error, NOT_OPEN);

  const out = await cashOut(app, aminata, 50);
  assert.equal(out.status, 503, JSON.stringify(out.body));
  assert.match(out.body.error, NOT_OPEN);
  const sent = await app.post('/api/transfers', aminata, {
    channel: 'orange', recipient: '076111222', amount: 50, scaToken: await app.confirm(aminata, 'transfer', '076111222', 50),
  });
  assert.equal(sent.status, 503, JSON.stringify(sent.body));
  assert.match(sent.body.error, NOT_OPEN);

  assert.equal(await app.balance(aminata), 500, 'nothing was taken');
  assert.equal(app.monime.sendsAsked, 0, 'and Monime was not asked to send');
  assert.equal((await app.get('/api/transactions?limit=5', aminata)).body.transactions.length, 0, 'no failed payment in their list');
});

test('a fundraiser keeps its money when it cannot reach the phone', async (t) => {
  const app = await start(t);
  app.monime.sendingAnswer = 403;
  const aminata = await app.person('aminata_sesay', { verified: true });
  const made = await app.post('/api/fundraisers', aminata, {
    title: 'School roof for Lumley', story: 'The rain comes in, so the children sit in water and lessons stop. We need new zinc.', category: 'Education', goalAmount: 1000,
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.campaign.id;
  await app.db.runInTransaction(async () => app.db.updateFundraiser({ ...(await app.db.getFundraiserById(id))!, raisedAmount: 100 }));
  const out = await app.post(`/api/fundraisers/${id}/withdraw`, aminata, {
    amount: 100, phone: '076111222', channel: 'orange', scaToken: await app.confirm(aminata, 'withdraw', `fundraiser:${id.toLowerCase()}:076111222`, 100),
  });
  assert.equal(out.status, 503, JSON.stringify(out.body));
  assert.match(out.body.error, NOT_OPEN);
  assert.equal((await app.db.getFundraiserById(id))!.withdrawnAmount, 0, 'still on the fundraiser');
  assert.equal(await app.balance(aminata), 0);
});

test('once Monime allows it, sending opens within two hours, or at once when the owner checks', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const app = await start(t, { withConsole: true });
  app.monime.sendingAnswer = 403;
  const aminata = await app.person('aminata_sesay', { balance: 500 });
  const owner = await app.person('the_owner', { name: 'Fatu' });
  assert.equal(await isOpen(app, aminata), false);

  app.monime.sendingAnswer = 200;
  t.mock.timers.tick(119 * MINUTE);
  assert.equal(await isOpen(app, aminata), false);
  t.mock.timers.tick(2 * MINUTE);
  assert.equal(await isOpen(app, aminata), true);
  const out = await cashOut(app, aminata, 50);
  assert.equal(out.status, 202, JSON.stringify(out.body));
  assert.equal(await app.balance(aminata), 449.5);

  const desk = await app.console(owner);
  app.monime.sendingAnswer = 403;
  assert.equal((await desk('POST', '/check-now')).status, 200);
  assert.equal(await isOpen(app, aminata), false);
  app.monime.sendingAnswer = 200;
  await desk('POST', '/check-now');
  assert.equal(await isOpen(app, aminata), true);
});

test('a refusal after the PIN gives the money back, closes sending, and tells the owner what Monime said', async (t) => {
  const app = await start(t, { withConsole: true });
  const aminata = await app.person('aminata_sesay', { balance: 500 });
  const desk = await app.console(await app.person('the_owner', { name: 'Fatu' }));
  assert.equal(await isOpen(app, aminata), true);

  app.monime.refusePayouts = true;
  const out = await cashOut(app, aminata, 50);
  assert.equal(out.body.movement.status, 'failed', JSON.stringify(out.body));
  assert.match(out.body.movement.failureReason, /Sending to phones and banks is not open yet\. Your money is back in your wallet\./);
  assert.equal(await app.balance(aminata), 500);
  assert.equal(await isOpen(app, aminata), false, 'the next person is told first');
  assert.equal((await cashOut(app, aminata, 50)).status, 503);
  assert.equal(app.monime.sendsAsked, 1);

  const alerts = (await desk('GET', '/alerts')).body.alerts as Array<{ title: string; detail: string; advice: string; severity: string }>;
  const alert = alerts.find((a) => /Money cannot go out/.test(a.title));
  assert.ok(alert, JSON.stringify(alerts));
  assert.equal(alert.severity, 'high', 'so it is emailed');
  assert.match(alert.detail, /Payouts are not allowed/, "Monime's own words");
  assert.match(alert.advice, /usefixie\.com.*FIXIE_URL.*Whitelist IP Address.*MONIME_PAYOUT_TOKEN/);
  const seen = JSON.stringify((await app.get('/api/me/security-events', aminata)).body);
  assert.doesNotMatch(seen, /Payouts are not allowed|403/, 'the customer is not shown it');
});

test('one number that cannot be paid, or a slow moment at Monime, does not close sending for everybody', async (t) => {
  const app = await start(t, { withConsole: true });
  const aminata = await app.person('aminata_sesay', { balance: 500 });
  const desk = await app.console(await app.person('the_owner', { name: 'Fatu' }));
  const out = await cashOut(app, aminata, 50, '076000999');
  assert.match(out.body.movement.failureReason, /The mobile-money network did not accept this payment\. Your money is back/);
  assert.equal(await isOpen(app, aminata), true);
  const alert = ((await desk('GET', '/alerts')).body.alerts as Array<{ detail: string; severity: string }>).find((a) => /has no wallet/.test(a.detail));
  assert.equal(alert?.severity, 'medium', 'kept for the owner, without an email');

  const other = await start(t);
  other.monime.sendingAnswer = 500;
  const sorie = await other.person('sorie_kamara', { balance: 500 });
  assert.equal(await isOpen(other, sorie), true);
  assert.equal((await cashOut(other, sorie, 50)).status, 202);
});

test('Monime is asked once a day, and every server shares the answer', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const app = await start(t);
  const asked = () => app.monime.calls.filter((c) => c.method === 'GET' && c.path === '/v1/payouts').length;
  const aminata = await app.person('aminata_sesay', { balance: 500 });
  await Promise.all(Array.from({ length: 12 }, () => isOpen(app, aminata)));
  assert.equal(asked(), 1, 'however many people open the app');

  const other = await start(t, { beside: app });
  assert.equal(await isOpen(other, aminata), true);
  t.mock.timers.tick(23 * 60 * MINUTE);
  await isOpen(app, aminata);
  await isOpen(other, aminata);
  assert.equal(asked(), 1, 'another server reads it from the database');
  t.mock.timers.tick(61 * MINUTE);
  await isOpen(app, aminata);
  await isOpen(other, aminata);
  assert.equal(asked(), 2);

  app.monime.refusePayouts = true;
  assert.equal((await cashOut(app, aminata, 50)).body.movement.status, 'failed');
  t.mock.timers.tick(61_000);
  assert.equal(await isOpen(other, aminata), false, 'a refusal on one server closes sending on all');
  assert.equal(asked(), 2);

  const withNewKey = await start(t, { beside: app, monimeSettings: { payoutToken: 'mon_test_a_new_key' } });
  assert.equal(await isOpen(withNewKey, aminata), true, 'a new key is tried at once');
  assert.equal(app.monime.calls.at(-1)!.key, 'mon_test_a_new_key');
});

test('a cash-out that stays unfinished is asked about less and less often', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const app = await start(t);
  app.monime.payoutStatus = 'processing';
  const aminata = await app.person('aminata_sesay', { balance: 500 });
  const sent = (await cashOut(app, aminata, 50)).body.movement;
  assert.equal(sent.status, 'processing', JSON.stringify(sent));
  const asked = () => app.monime.calls.filter((c) => c.path === '/v1/payouts/pot-1').length;
  const look = async () => (await app.get(`/api/wallet/movements/${sent.id}`, aminata)).body.movement.status;

  // The app asks every four seconds while somebody watches: ten minutes of that is five questions.
  const seen: number[] = [];
  for (let seconds = 0; seconds < 600; seconds += 4) {
    const before = asked();
    assert.equal(await look(), 'processing');
    if (asked() > before) seen.push(seconds);
    t.mock.timers.tick(4000);
  }
  assert.deepEqual(seen, [20, 40, 80, 160, 320]);

  app.monime.payouts.get('pot-1')!.status = 'completed';
  t.mock.timers.tick(60_000);
  assert.equal(await look(), 'completed');
});

const railAnswering = (status: number, body: unknown) =>
  new MonimeRail(
    {
      baseUrl: 'https://monime.example', apiVersion: 'caph.2025-08-23', accessToken: 'mon_live_test_only_token', spaceId: 'spc-test',
      webhookSecret: 'x'.repeat(40), codeDuration: '10m', timeoutMs: 1000, providerIds: { orange: 'm17', africell: 'm18' },
    },
    (async (url: string) =>
      url.includes('/v1/payouts')
        ? new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
        : new Response(JSON.stringify({ result: url.includes('/v1/financial-accounts')
            ? [{ id: 'fac-1', name: 'main', currency: 'SLE', balance: { available: { currency: 'SLE', value: 19_350 } } }]
            : [] }), { status: 200 })) as unknown as typeof fetch,
  );

test('reading what Monime says about sending', async () => {
  assert.deepEqual(await railAnswering(200, { result: [] }).maySend(), { ok: true, said: '' });
  const no = await railAnswering(403, { success: false, messages: ['payouts:read is missing'] }).maySend();
  assert.equal(no?.ok, false);
  assert.match(no!.said, /HTTP 403.*payouts:read is missing/);
  assert.equal((await railAnswering(401, 'nope').maySend())?.ok, false);
  assert.equal(await railAnswering(500, '<html>').maySend(), null, 'not a clear answer');
  assert.equal(await railAnswering(429, '').maySend(), null);

  const check = (await railAnswering(403, { messages: ['payouts:read is missing'] }).diagnose()) as { refused: Record<string, string>; accounts: unknown[] };
  assert.deepEqual(check.refused, { payouts: 'payouts:read is missing' });
  assert.deepEqual(check.accounts, [{ name: 'main', currency: 'SLE', availableMinor: 19_350 }]);
});

test('the owner is warned before any customer runs into it, once, and the warning closes itself', async () => {
  const store = createMonitorStore();
  const sent: string[] = [];
  let out: { open: boolean; said: string } = { open: false, said: 'HTTP 403: payouts:read is missing' };
  const guard = createGuard({
    db: store, perPaymentMax: () => 2500, notify: async (a) => void sent.push(a.rule), moneyOut: async () => out,
  });
  const open = async () => (await store.query(`SELECT rule, detail FROM guard_alerts WHERE status <> 'closed'`)).rows;
  await guard.sweep();
  await guard.sweep();
  assert.deepEqual((await open()).map((r) => r.rule), ['sending_closed']);
  assert.match(String((await open())[0].detail), /payouts:read is missing/);
  assert.deepEqual(sent, ['sending_closed'], 'one email');

  out = { open: true, said: '' };
  await guard.sweep();
  assert.deepEqual(await open(), []);
  const [closed] = (await store.query(`SELECT resolution, note, closed_by FROM guard_alerts`)).rows;
  assert.deepEqual({ ...closed }, { resolution: 'confirmed', note: 'Monime lets us send again.', closed_by: 'automatic' });

  out = { open: false, said: 'HTTP 403: again' };
  await guard.sweep();
  assert.equal((await open()).length, 1, 'if it happens again, it is said again at once');
  assert.equal(sent.length, 2);

  await store.query(`UPDATE guard_alerts SET status = 'closed', resolution = 'harmless', closed_at = $1, closed_by = 'USR-OWNER' WHERE status <> 'closed'`, [Date.now()]);
  await guard.sweep();
  assert.deepEqual(await open(), [], 'somebody who closed it is left in peace for a day');
  assert.equal(sent.length, 2);
});

test('a check that cannot run does not stop the other money checks', async () => {
  const store = createMonitorStore();
  const guard = createGuard({ db: store, perPaymentMax: () => 2500, moneyOut: async () => Promise.reject(new Error('down')) });
  store.insert('rail_movements', {
    id: 'WDR-1', kind: 'withdrawal', user_id: 'USR-A', network: 'orange', phone: '+23276111111', amount_minor: 10_000, status: 'processing',
    idempotency_key: 'WDR-1', provider_ref: 'pot-1', created_at: new Date(Date.now() - 5 * 3_600_000).toISOString(), updated_at: new Date().toISOString(),
  });
  await guard.sweep();
  assert.deepEqual((await store.query(`SELECT rule FROM guard_alerts`)).rows.map((r) => r.rule), ['stuck_payouts']);
});
