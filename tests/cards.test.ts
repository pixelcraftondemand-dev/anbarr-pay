import assert from 'node:assert/strict';
import test from 'node:test';
import { fromCard, SLE_PER_USD, toCard } from '../server/cards';
import { startPracticeApp } from './helpers/practiceApp';

async function start(t: { after: (fn: () => Promise<void>) => void }) {
  const app = await startPracticeApp();
  t.after(() => app.stop());
  const aminata = await app.person('aminata_sesay', { name: 'Aminata Sesay', balance: 1000 });
  const create = (currency: string) => app.post('/api/cards', aminata, { currency });
  const load = async (id: string, amount: number) =>
    app.post(`/api/cards/${id}/fund`, aminata, { amount, scaToken: await app.confirm(aminata, 'transfer', `card:${id}:load`, amount) });
  const unload = (id: string, amount: number) => app.post(`/api/cards/${id}/unload`, aminata, { amount });
  return { app, aminata, create, load, unload };
}

test('an account can have one Leone card and one dollar card, and never a third', async (t) => {
  const { app, aminata, create } = await start(t);
  const both = await Promise.all([create('SLE'), create('SLE')]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], 'two taps at once make one card');
  assert.equal((await create('USD')).status, 201);
  for (const currency of ['SLE', 'USD', 'EUR', '']) assert.notEqual((await create(currency)).status, 201, currency);
  const { cards } = (await app.get('/api/me', aminata)).body;
  assert.deepEqual(cards.map((c: any) => c.currency).sort(), ['SLE', 'USD']);
  assert.equal(await app.balance(aminata), 1000, 'making a card costs nothing');
  assert.equal(JSON.stringify(cards).includes('cvv'), false, 'secret details are not in the everyday answer');
});

test('money goes to a card and back, in its own currency, and moving it round never makes money', async (t) => {
  const { app, aminata, create, load, unload } = await start(t);
  const leone = (await create('SLE')).body.card.id as string;
  const dollar = (await create('USD')).body.card.id as string;

  assert.equal((await app.post(`/api/cards/${leone}/fund`, aminata, { amount: 50 })).status, 403, 'loading needs the PIN');
  assert.equal((await load(leone, 200)).body.card.balance, 200);
  const usd = await load(dollar, 100);
  assert.equal(usd.status, 201, JSON.stringify(usd.body));
  assert.equal(usd.body.card.balance, toCard(100, 'USD'));
  assert.equal(usd.body.card.balance, 4.44);
  assert.equal(await app.balance(aminata), 700);

  assert.equal((await unload(leone, 250)).status, 400, 'not more than is on it');
  assert.equal((await unload(leone, 200)).body.card.balance, 0);
  assert.equal(await app.balance(aminata), 900);
  assert.equal((await unload(dollar, 4.44)).body.card.balance, 0);
  assert.equal(await app.balance(aminata), 900 + fromCard(4.44, 'USD'));
  for (let sle = 0.5; sle < 200; sle += 7.31) {
    assert.ok(fromCard(toCard(sle, 'USD'), 'USD') <= sle + 0.001, `SLE ${sle} came back as more at ${SLE_PER_USD}`);
  }
});

test('a paused card takes no money, still gives it back, and only its owner can use or see it', async (t) => {
  const { app, aminata, create, load, unload } = await start(t);
  const other = await app.person('isatu', { balance: 100 });
  const id = (await create('SLE')).body.card.id as string;
  await load(id, 60);
  assert.equal((await app.call('PATCH', `/api/cards/${id}`, aminata, { frozen: true })).body.card.frozen, true);
  assert.equal((await load(id, 10)).status, 409);
  assert.equal(await app.balance(aminata), 940);
  assert.equal((await unload(id, 60)).status, 201);
  assert.equal(await app.balance(aminata), 1000);

  assert.equal((await app.post(`/api/cards/${id}/unload`, other, { amount: 1 })).status, 404);
  assert.equal((await app.post(`/api/cards/${id}/reveal`, other, { scaToken: await app.confirm(other, 'card_reveal', id) })).status, 404);
  assert.equal((await app.post(`/api/cards/${id}/reveal`, aminata, {})).status, 403);
  const shown = await app.post(`/api/cards/${id}/reveal`, aminata, { scaToken: await app.confirm(aminata, 'card_reveal', id) });
  assert.match(shown.body.fullNumber.replace(/\D/g, ''), /^\d{16}$/);
  assert.match(shown.body.cvv, /^\d{3}$/);
});
