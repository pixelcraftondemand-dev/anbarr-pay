import assert from 'node:assert/strict';
import test from 'node:test';
import { startPracticeApp, type Person, type PracticeApp } from './helpers/practiceApp';

async function start(t: { after: (fn: () => Promise<void>) => void }, options: Parameters<typeof startPracticeApp>[0] = {}) {
  const app = await startPracticeApp(options);
  t.after(() => app.stop());
  const buyer = await app.person('aminata_sesay', { name: 'Aminata Sesay', balance: 500 });
  const seller = await app.person('mo_kamara', { name: 'Mohamed Kamara' });
  const payHeld = async (amount: number, to = '@mo_kamara', what = 'Two bags of rice') =>
    app.post('/api/orders', buyer, { to, what, amount, scaToken: await app.confirm(buyer, 'transfer', `safe:${to}`, amount) });
  const step = (who: Person, id: string, name: string, body: unknown = {}) => app.post(`/api/orders/${id}/${name}`, who, body);
  return { app, buyer, seller, payHeld, step };
}

const release = async (app: PracticeApp, buyer: Person, id: string, amount: number) =>
  app.post(`/api/orders/${id}/release`, buyer, { scaToken: await app.confirm(buyer, 'transfer', `release:${id}`, amount) });

test('money is held, the seller agrees and delivers, and is paid only when the buyer confirms', async (t) => {
  const { app, buyer, seller, payHeld, step } = await start(t);
  const made = await payHeld(120);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.order.id as string;
  assert.equal(await app.balance(buyer), 380, 'the money left the buyer');
  assert.equal(await app.balance(seller), 0, 'and has not reached the seller');
  assert.equal(made.body.snapshot.user.escrowHeldBalance, 120);

  assert.equal((await step(buyer, id, 'accept')).status, 403, 'the buyer cannot agree for the seller');
  assert.ok((await step(seller, id, 'accept')).body.order.acceptedAt);
  const late = await step(buyer, id, 'cancel');
  assert.equal(late.status, 409, 'once the seller agreed the buyer cannot simply take it back');
  assert.match(late.body.error, /Mohamed Kamara has already agreed/);
  assert.ok((await step(seller, id, 'delivered')).body.order.deliveredAt);
  assert.equal((await step(seller, id, 'release')).status, 403, 'the seller cannot pay themself');

  assert.equal((await step(buyer, id, 'release')).status, 403, 'paying needs the PIN');
  assert.equal(await app.balance(seller), 0);
  const paid = await release(app, buyer, id, 120);
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal(paid.body.order.status, 'completed');
  assert.equal(await app.balance(seller), 120);
  const again = await app.post(`/api/orders/${id}/release`, buyer, { scaToken: await app.confirm(buyer, 'transfer', `release:${id}`, 120) });
  assert.equal(again.status, 409, 'and only once');
  assert.equal(await app.balance(seller), 120);
  assert.equal(await app.balance(buyer), 380);
});

test('the buyer can take it back before the seller agrees, and the seller can give it back any time', async (t) => {
  const { app, buyer, seller, payHeld, step } = await start(t);
  const first = (await payHeld(100, seller.accountNumber)).body.order.id;
  const back = await step(buyer, first, 'cancel');
  assert.equal(back.body.order.status, 'refunded');
  assert.equal(await app.balance(buyer), 500);
  assert.equal((await step(seller, first, 'accept')).status, 409, 'nothing is left to agree to');

  const second = (await payHeld(80)).body.order.id;
  await step(seller, second, 'accept');
  assert.equal((await step(seller, second, 'refund')).status, 200);
  assert.equal(await app.balance(buyer), 500);
  assert.equal((await step(seller, second, 'refund')).status, 409);
  assert.equal(await app.balance(buyer), 500, 'not twice');
  assert.equal(await app.balance(seller), 0);
});

test('a problem waits for a person at Anbarr Pay, and nobody else can see or touch the payment', async (t) => {
  const { app, buyer, seller, payHeld, step } = await start(t);
  const stranger = await app.person('isatu', { name: 'Isatu Bangura', balance: 50 });
  const id = (await payHeld(60)).body.order.id;
  for (const name of ['accept', 'cancel', 'refund', 'problem']) assert.equal((await step(stranger, id, name, { problem: 'I want it' })).status, 404, name);

  assert.equal((await step(buyer, id, 'problem', { problem: 'no' })).status, 400, 'it has to say something');
  const told = await step(buyer, id, 'problem', { problem: 'The rice never came' });
  assert.equal(told.body.order.problem, 'The rice never came');
  assert.equal(told.body.order.problemBy, buyer.id);
  assert.equal((await step(seller, id, 'problem', { problem: 'It did come' })).status, 409, 'one is enough');
  assert.deepEqual((await app.db.listProblemOrders()).map((o) => o.id), [id]);
  // The seller can still settle it themself.
  assert.equal((await step(seller, id, 'refund')).status, 200);
  assert.equal(await app.balance(buyer), 500);
  assert.deepEqual(await app.db.listProblemOrders(), []);
});

test('the owner settles a disagreement in the admin console, once', async (t) => {
  const { app, buyer, seller, payHeld, step } = await start(t, { withConsole: true });
  const owner = await app.console(await app.person('the_owner'));
  const settle = (id: string, body: object) => owner('POST', `/safe-payments/${id}/settle`, body);
  const first = (await payHeld(60)).body.order.id;
  assert.equal((await settle(first, { to: 'buyer', reason: 'Not needed' })).status, 409, 'only when somebody reported a problem');
  await step(buyer, first, 'problem', { problem: 'The rice never came' });
  const [seen] = (await owner('GET', '/safe-payments')).body.orders;
  assert.deepEqual([seen.id, seen.problem, seen.totalAmount], [first, 'The rice never came', 60]);
  assert.equal((await settle(first, { to: 'me', reason: 'Because' })).status, 400);
  assert.equal((await settle(first, { to: 'seller' })).status, 400, 'a reason is kept');
  assert.equal((await settle(first, { to: 'buyer', reason: 'No proof it was sent' })).status, 200);
  assert.equal(await app.balance(buyer), 500);
  assert.equal((await settle(first, { to: 'seller', reason: 'Changed my mind' })).status, 409);

  const second = (await payHeld(40)).body.order.id;
  await step(seller, second, 'problem', { problem: 'I delivered it and they do not answer' });
  assert.equal((await settle(second, { to: 'seller', reason: 'Photo of the delivery' })).status, 200);
  assert.equal(await app.balance(seller), 40);
  assert.equal(await app.balance(buyer), 460);
});

test('a safe payment needs a real person, enough money, a reason and the PIN', async (t) => {
  const { app, buyer, seller, payHeld } = await start(t);
  const said = async (r: Promise<{ status: number; body: Record<string, any> }>) => (await r).body.error as string;
  assert.match(await said(payHeld(10, '@nobody_here')), /No Anbarr Pay account has that ID/);
  assert.match(await said(payHeld(10, '@aminata_sesay')), /your own Anbarr ID/);
  assert.match(await said(payHeld(600)), /You need SLE 100\.00 more/);
  assert.match(await said(app.post('/api/orders', buyer, { to: '@mo_kamara', what: 'Rice', amount: 0 })), /how much/);
  assert.match(await said(app.post('/api/orders', buyer, { to: '@mo_kamara', what: '', amount: 10 })), /what you are paying for/);
  const token = await app.confirm(buyer, 'transfer', 'safe:@mo_kamara', 10);
  assert.equal((await app.post('/api/orders', buyer, { to: '@mo_kamara', what: 'Rice', amount: 20, scaToken: token })).status, 403, 'the PIN was for another amount');
  assert.equal(await app.balance(buyer), 500);
  assert.equal(await app.balance(seller), 0);
});

test('two taps at once pay the seller once', async (t) => {
  const { app, buyer, seller, payHeld } = await start(t);
  const id = (await payHeld(90)).body.order.id;
  const tokens = [await app.confirm(buyer, 'transfer', `release:${id}`, 90), await app.confirm(buyer, 'transfer', `release:${id}`, 90)];
  const both = await Promise.all(tokens.map((scaToken) => app.post(`/api/orders/${id}/release`, buyer, { scaToken })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal(await app.balance(seller), 90);
});

test('a phone that still shows the old Send page never sends money it was asked to hold', async (t) => {
  const { app, buyer, seller } = await start(t);
  const sent = await app.post('/api/transfers', buyer, {
    amount: 40, channel: 'anbarr', recipient: '@mo_kamara', note: 'Rice', useEscrow: true,
    scaToken: await app.confirm(buyer, 'transfer', '@mo_kamara', 40),
  });
  assert.equal(sent.status, 409);
  assert.match(sent.body.error, /open it again.*Pay safely/);
  assert.equal(await app.balance(buyer), 500, 'nothing moved');
  assert.equal(await app.balance(seller), 0);
});
