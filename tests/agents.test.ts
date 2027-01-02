import assert from 'node:assert/strict';
import test from 'node:test';
import { startPracticeApp, type Person } from './helpers/practiceApp';

const DESK = { shopName: 'Kamara Phones', area: 'Lumley', address: '12 Wilkinson Road, by the junction', phone: '077 333 444', hours: '8 to 6' };

async function start(t: { after: (fn: () => Promise<void>) => void }) {
  const app = await startPracticeApp({ withConsole: true });
  t.after(() => app.stop());
  const owner = await app.console(await app.person('the_owner'));
  const shop = await app.person('mo_kamara', { name: 'Mohamed Kamara', balance: 1000, verified: true });
  const customer = await app.person('aminata_sesay', { name: 'Aminata Sesay', balance: 200 });
  const cash = async (who: Person, way: 'in' | 'out', other: string, amount: number) =>
    app.post(`/api/agents/cash-${way}`, who, {
      [way === 'in' ? 'to' : 'agent']: other, amount, scaToken: await app.confirm(who, 'transfer', `agent-${way}:${other}`, amount),
    });
  const approve = async () => assert.equal((await owner('POST', `/agents/${shop.id}/approve`)).status, 200);
  return { app, shop, customer, cash, approve, owner };
}

test('a shop applies, is looked at, and only then can serve people', async (t) => {
  const { app, shop, customer, cash, approve, owner } = await start(t);
  const refused = await app.post('/api/agents/apply', customer, DESK);
  assert.equal(refused.status, 403);
  assert.match(refused.body.error, /show us your ID/);
  assert.equal((await app.post('/api/agents/apply', shop, { ...DESK, address: '' })).status, 400);
  assert.equal((await app.post('/api/agents/apply', shop, { ...DESK, phone: '12' })).status, 400);

  const applied = await app.post('/api/agents/apply', shop, DESK);
  assert.equal(applied.status, 201, JSON.stringify(applied.body));
  assert.equal(applied.body.snapshot.agent.status, 'waiting');
  assert.deepEqual((await app.get('/api/agents', customer)).body.agents, [], 'not listed yet');
  assert.equal((await cash(shop, 'in', '@aminata_sesay', 50)).status, 403);
  assert.equal((await cash(customer, 'out', '@mo_kamara', 50)).status, 403);
  assert.equal(await app.balance(customer), 200);

  assert.deepEqual((await owner('GET', '/agents')).body.agents.map((a: any) => [a.userId, a.ownerName, a.shopName]), [[shop.id, 'Mohamed Kamara', 'Kamara Phones']]);
  assert.equal((await owner('GET', '/overview')).body.agentsWaiting, 1);
  assert.equal((await owner('POST', `/agents/${shop.id}/decline`)).status, 400, 'the shop is told why');
  await approve();
  const [listed] = (await app.get('/api/agents', customer)).body.agents;
  assert.equal(listed.shopName, 'Kamara Phones');
  assert.equal(listed.handle, '@mo_kamara');
  assert.equal(listed.phone, '+23277333444');
  assert.equal((await app.post('/api/agents/apply', shop, DESK)).status, 409);

  const closed = await app.call('PATCH', '/api/agents/me', shop, { isOpen: false });
  assert.equal(closed.body.snapshot.agent.isOpen, false);
  assert.equal((await app.get('/api/agents', customer)).body.agents[0].isOpen, false);
});

test('cash in and cash out move the exact amount and show both people the same code', async (t) => {
  const { app, shop, customer, cash, approve } = await start(t);
  await app.post('/api/agents/apply', shop, DESK);
  await approve();

  const put = await cash(shop, 'in', customer.accountNumber, 150);
  assert.equal(put.status, 201, JSON.stringify(put.body));
  assert.equal(await app.balance(shop), 850);
  assert.equal(await app.balance(customer), 350);

  const took = await cash(customer, 'out', '@mo_kamara', 300);
  assert.equal(took.status, 201, JSON.stringify(took.body));
  assert.equal(await app.balance(shop), 1150);
  assert.equal(await app.balance(customer), 50);

  const last = async (who: Person) => (await app.get('/api/transactions?limit=5', who)).body.transactions[0];
  const [mine, theirs] = [await last(customer), await last(shop)];
  assert.match(mine.receiptToken, /^\d{4}$/);
  assert.equal(mine.receiptToken, theirs.receiptToken, 'the same code on both phones');
  assert.equal(mine.type, 'agent_cash_out');
  assert.equal(mine.counterpartyName, 'Kamara Phones');
  assert.equal(theirs.counterpartyName, 'Aminata Sesay');
  assert.deepEqual([mine.direction, theirs.direction, mine.fee], ['debit', 'credit', 0]);

  assert.match((await cash(customer, 'out', '@mo_kamara', 60)).body.error, /You need SLE 10\.00 more/);
  assert.match((await cash(shop, 'in', '@mo_kamara', 5)).body.error, /your own account/);
  assert.equal((await app.post('/api/agents/cash-in', shop, { to: '@aminata_sesay', amount: 10 })).status, 403, 'needs the PIN');
  assert.equal(await app.balance(shop), 1150);
});

test('a customer cannot be given more than their wallet may hold, and a paused shop stops', async (t) => {
  const { app, shop, customer, cash, approve, owner } = await start(t);
  await app.post('/api/agents/apply', shop, DESK);
  await approve();
  await app.change(shop, { balance: 40_000 });
  await app.change(customer, { balance: 24_990 });
  const tooMuch = await cash(shop, 'in', '@aminata_sesay', 50);
  assert.equal(tooMuch.status, 400);
  assert.match(tooMuch.body.error, /more than this customer’s wallet can hold/);
  assert.equal(await app.balance(shop), 40_000);

  assert.equal((await owner('POST', `/agents/${shop.id}/pause`, { reason: 'Complaints from customers' })).status, 200);
  assert.equal((await app.get('/api/me', shop)).body.agent.reason, 'Complaints from customers');
  assert.equal((await cash(customer, 'out', '@mo_kamara', 10)).status, 403);
  assert.equal((await app.post('/api/agents/apply', shop, DESK)).status, 409, 'a paused shop cannot just apply again');
  assert.deepEqual((await app.get('/api/agents', customer)).body.agents, []);
});
