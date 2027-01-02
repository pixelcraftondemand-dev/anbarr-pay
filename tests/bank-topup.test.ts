import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { startPracticeApp } from './helpers/practiceApp';

// Bank cards have their own tests, in bankCards.test.ts.
test('adding money from a bank account', async (t) => {
  const app = await startPracticeApp({ withConsole: true });
  after(() => app.stop());
  const aminata = await app.person('aminata', { balance: 10 });
  const mohamed = await app.person('mohamed');
  const owner = await app.console(await app.person('the_owner'));
  const add = (who: typeof aminata, amount: number, more: object = {}, headers = {}) =>
    app.post('/api/wallet/deposit', who, { channel: 'bank', amount, ...more }, headers);
  const open = async (who: typeof aminata) => (await app.get('/api/me', who)).body.open;

  await t.test('is off until the owner switches it on', async () => {
    assert.deepEqual(await open(aminata), { cards: true, airtime: false, electricity: false, fromCard: true, fromBank: false, sendOut: true });
    const refused = await add(aminata, 50);
    assert.equal(refused.status, 403);
    assert.match(refused.body.error, /not open yet/);
    assert.equal(app.monime.pages.size, 0);

    const on = await owner('POST', '/switches', { fromBank: true });
    assert.deepEqual([on.status, on.body.fromBank, on.body.airtime], [200, true, false]);
    assert.equal((await open(aminata)).fromBank, true);
    assert.equal((await app.post('/api/admin/switches', aminata, { airtime: true })).status, 404, 'only the owner has switches');
    assert.ok((await owner('GET', '/log')).body.entries.some((e: any) => e.action === 'switched_on' && e.target === 'fromBank'));
  });

  await t.test('people pay on a page of the payment company, and the wallet fills once', async () => {
    const started = await add(aminata, 75.5, {}, { 'Idempotency-Key': 'bank-top-up-1' });
    assert.equal(started.status, 202);
    const { movement } = started.body;
    assert.deepEqual([movement.payUrl, movement.payerInstruction, movement.codeExpiresAt, movement.phone], ['https://pay.example.com/cos-1', null, null, '']);
    const page = app.monime.pages.get('cos-1')!;
    assert.deepEqual(page.lineItems.data.map((i: any) => [i.type, i.quantity, i.price]), [['custom', 1, { currency: 'SLE', value: 7550 }]]);
    assert.deepEqual(page.paymentOptions, { card: { disable: true }, bank: { disable: false }, momo: { disable: true }, wallet: { disable: true } });
    assert.equal(page.successUrl, `${app.base}/api/wallet/paid?id=${movement.id}`);

    const again = await add(aminata, 75.5, {}, { 'Idempotency-Key': 'bank-top-up-1' });
    assert.equal(again.body.movement.id, movement.id, 'a second tap opens the same page');
    assert.equal(app.monime.pages.size, 1);

    // Saying "paid" is not enough: neither coming back to us, nor a message, counts until the company itself agrees.
    assert.equal((await app.webhook('checkout_session.completed', 'cos-1')).error, 'not_ready');
    assert.equal(await app.balance(aminata), 10);
    page.status = 'completed';
    assert.equal((await app.webhook('checkout_session.completed', 'cos-1')).resolution, 'settled');
    assert.equal(await app.balance(aminata), 85.5);
    await app.webhook('checkout_session.completed', 'cos-1');
    assert.equal(await app.balance(aminata), 85.5, 'never twice');

    const done = (await app.get(`/api/wallet/movements/${movement.id}`, aminata)).body.movement;
    assert.deepEqual([done.status, done.payUrl], ['completed', null]);
    const [tx] = (await app.get('/api/transactions?limit=1', aminata)).body.transactions;
    assert.deepEqual([tx.type, tx.channel, tx.amount], ['deposit', 'bank', 75.5]);
  });

  await t.test('an unfinished payment changes nothing', async () => {
    const { movement } = (await add(aminata, 20, { inApp: true })).body;
    const page = app.monime.pages.get('cos-2')!;
    assert.match(page.successUrl, /&app=1$/);
    page.status = 'cancelled';
    // No message ever came: the app asks how it is doing, and after a few seconds we ask the company.
    await app.db.touchRailMovement(movement.id, new Date(Date.now() - 10_000).toISOString());
    const now = (await app.get(`/api/wallet/movements/${movement.id}`, aminata)).body.movement;
    assert.deepEqual([now.status, now.failureReason], ['failed', 'The payment was not finished.']);
    assert.equal(await app.balance(aminata), 85.5);
    assert.equal((await app.get(`/api/wallet/movements/${movement.id}`, mohamed)).status, 404, 'nobody else can look');
  });

  await t.test('the wallet still has its limit', async () => {
    assert.equal((await add(mohamed, 20)).status, 202);
    assert.match((await add(mohamed, 900_000)).body.error, /limit|maximum|most/i);
  });

  await t.test('people come back to the right place', async () => {
    const back = await fetch(`${app.base}/api/wallet/paid?id=DEP-12AB`, { method: 'POST', redirect: 'manual' });
    assert.deepEqual([back.status, back.headers.get('location')], [303, '/?added=DEP-12AB']);
    const odd = await fetch(`${app.base}/api/wallet/paid?id=${encodeURIComponent('//evil.example/<b>')}`, { redirect: 'manual' });
    assert.equal(odd.headers.get('location'), '/?added=evilexampleb');
    const phone = await (await fetch(`${app.base}/api/wallet/paid?id=DEP-12AB&app=1`)).text();
    assert.match(phone, /Go back to the Anbarr Pay app/);
  });

  await t.test('switched off again, nobody can start one', async () => {
    await owner('POST', '/switches', { fromBank: false });
    assert.equal((await add(aminata, 20)).status, 403);
  });
});
