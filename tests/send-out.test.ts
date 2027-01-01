import assert from 'node:assert/strict';
import test from 'node:test';
import { startPracticeApp } from './helpers/practiceApp';

test('money goes to a bank account, with the name shown first and 1% taken', async () => {
  const app = await startPracticeApp();
  try {
    const aminata = await app.person('aminata_sesay', { name: 'Aminata Sesay', balance: 500 });
    assert.deepEqual((await app.get('/api/wallet/banks', aminata)).body.banks, [{ id: 'slb001', name: 'Sierra Leone Commercial Bank' }], 'only banks that can be paid');

    const name = (account: string, bankId = 'slb001') => app.post('/api/wallet/payee-name', aminata, { channel: 'bank', bankId, account });
    assert.equal((await name('0030 0123-4567')).body.name, 'MARIAMA CONTEH');
    assert.equal((await name('999999999')).body.name, null, 'no name is not a refusal');
    assert.equal((await name('12')).status, 400);
    assert.equal((await name('003001234567', 'slb099')).status, 409);

    const send = async (amount: number, account = '003001234567', bankId = 'slb001') =>
      app.post('/api/wallet/withdraw', aminata, {
        channel: 'bank', bankId, destination: account, amount, payeeName: 'MARIAMA CONTEH',
        scaToken: await app.confirm(aminata, 'withdraw', `bank:${bankId}:${account.replace(/\D/g, '')}`, amount),
      });
    const sent = await send(100, '0030 0123 4567');
    assert.equal(sent.status, 202, JSON.stringify(sent.body));
    assert.equal(await app.balance(aminata), 399, '100 and the 1% fee');
    const [payout] = [...app.monime.payouts.values()];
    assert.deepEqual(payout.destination, { type: 'bank', providerId: 'slb001', accountNumber: '003001234567' });
    assert.deepEqual(payout.amount, { currency: 'SLE', value: 10_000 });
    assert.equal(sent.body.movement.phone, '•••• 4567', 'the account number is shortened');
    const [tx] = (await app.get('/api/transactions?limit=1', aminata)).body.transactions;
    assert.equal(tx.counterpartyName, 'MARIAMA CONTEH');
    assert.match(tx.note, /Sierra Leone Commercial Bank · •••• 4567/);

    assert.equal((await send(50, '003001234567', 'slb099')).status, 409, 'a bank that cannot be paid');
    assert.equal(await app.balance(aminata), 399);
    app.monime.refusePayouts = true;
    const refused = await send(50);
    assert.equal(refused.body.movement.status, 'failed');
    assert.match(refused.body.movement.failureReason, /The bank did not accept this payment\. Your money is back/);
    assert.equal(await app.balance(aminata), 399, 'all of it came back');
    assert.equal(await app.db.getUserDailyOutflow(aminata.id), 101, 'and the failed one does not count as spent today');
  } finally {
    await app.stop();
  }
});

test('the PIN for one bank account does not pay another', async () => {
  const app = await startPracticeApp();
  try {
    const aminata = await app.person('aminata_sesay', { balance: 500 });
    const scaToken = await app.confirm(aminata, 'withdraw', 'bank:slb001:003001234567', 50);
    const other = await app.post('/api/wallet/withdraw', aminata, { channel: 'bank', bankId: 'slb001', destination: '003007654321', amount: 50, scaToken });
    assert.equal(other.status, 403);
    assert.equal(await app.balance(aminata), 500);
  } finally {
    await app.stop();
  }
});

test('a top-up remembers which network and number paid it', async () => {
  const app = await startPracticeApp();
  try {
    const aminata = await app.person('aminata_sesay');
    const asked = await app.post('/api/wallet/deposit', aminata, { amount: 40 });
    assert.equal(asked.status, 202, JSON.stringify(asked.body));
    const [code] = [...app.monime.codes.values()];
    Object.assign(code, { status: 'completed', processedPaymentData: { amount: code.amount, channelData: { providerId: 'm18', accountId: '+23277444555' } } });
    await app.db.touchRailMovement(asked.body.movement.id, new Date(Date.now() - 10_000).toISOString());
    const seen = await app.get(`/api/wallet/movements/${asked.body.movement.id}`, aminata);
    assert.equal(seen.body.movement.status, 'completed', JSON.stringify(seen.body));
    assert.equal(await app.balance(aminata), 40);
    const saved = await app.db.getRailMovement(asked.body.movement.id);
    assert.equal(saved!.network, 'africell');
    assert.equal(saved!.phone, '+23277444555');
  } finally {
    await app.stop();
  }
});
