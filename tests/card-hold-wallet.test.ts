import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { startPracticeApp, type Person, type PracticeApp } from './helpers/practiceApp';

/** Money from a Visa or Mastercard that arrived a moment ago. */
async function addedFromCard(app: PracticeApp, who: Person, amount: number) {
  const at = new Date().toISOString();
  await app.change(who, { balance: (await app.balance(who)) + amount });
  await app.db.insertRailMovement({
    id: `DEP-CARD-${who.id}`, kind: 'deposit', userId: who.id, network: 'card', phone: '', amount, fee: 0, status: 'completed',
    idempotencyKey: `card:test:${who.id}`, attempt: 1, providerRef: `cos-${who.id}`, createdAt: at, updatedAt: at,
  });
}

test('money from a bank card waits in the wallet', async (t) => {
  const app = await startPracticeApp();
  after(() => app.stop());
  const aminata = await app.person('aminata', { balance: 80, phone: '076111222' });
  const mohamed = await app.person('mohamed');
  const wallet = async (who: Person) => (await app.get('/api/me', who)).body;
  const send = async (amount: number) =>
    app.post('/api/transfers', aminata, {
      amount, channel: 'anbarr', recipient: '@mohamed', note: '', useEscrow: false,
      scaToken: await app.confirm(aminata, 'transfer', '@mohamed', amount),
    });

  await t.test('the wallet says how much waits, and until when', async () => {
    assert.equal((await wallet(aminata)).cardHold, null);
    await addedFromCard(app, aminata, 500);
    const { cardHold, user } = await wallet(aminata);
    assert.deepEqual([user.balance, cardHold.amount], [580, 500]);
    const days = (Date.parse(cardHold.until) - Date.now()) / 86_400_000;
    assert.ok(days > 2.9 && days <= 3, `${days} days`);
  });

  await t.test('the rest of the money can still be sent', async () => {
    const tooMuch = await send(81);
    assert.equal(tooMuch.status, 400);
    assert.match(tooMuch.body.error, /you added from a card/);
    assert.equal(await app.balance(aminata), 580, 'nothing moved');
    assert.equal((await send(80)).status, 201);
    assert.deepEqual([await app.balance(aminata), await app.balance(mohamed)], [500, 80]);
  });

  await t.test('it does not stop fundraiser money on its way to a phone', async () => {
    const made = await app.post('/api/fundraisers', aminata, {
      title: 'Roof for the school', story: 'The rain took the roof of our school in Kenema.', goalAmount: 900, category: 'Education',
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const { id } = made.body.campaign;
    await app.db.updateFundraiser({ ...(await app.db.getFundraiserById(id))!, balance: 200, raisedAmount: 200 });
    const scaToken = await app.confirm(aminata, 'withdraw', `fundraiser:${id.toLowerCase()}:076111222`, 200);
    const taken = await app.post(`/api/fundraisers/${id}/withdraw`, aminata, { amount: 200, phone: '076111222', channel: 'orange', scaToken });
    assert.equal(taken.status, 201, JSON.stringify(taken.body));
    assert.deepEqual([taken.body.phoneError, taken.body.movement.amount], [undefined, 198.02]);
    assert.equal(await app.balance(aminata), 500, 'the card money is still there');
  });
});
