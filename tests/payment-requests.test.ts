import assert from 'node:assert/strict';
import test from 'node:test';
import { startPracticeApp } from './helpers/practiceApp';

test('a payment request is paid once, with the PIN, and can be taken back before that', async () => {
  const app = await startPracticeApp();
  try {
    const mo = await app.person('mo_kamara', { name: 'Mohamed Kamara' });
    const aminata = await app.person('aminata_sesay', { name: 'Aminata Sesay', balance: 100 });
    const ask = async (amount: number, title: string) =>
      (await app.post('/api/payment-requests', mo, { title, amount })).body.paymentRequest.code as string;
    const pay = async (code: string, amount: number) =>
      app.post(`/api/payment-requests/${code}/pay`, aminata, { scaToken: await app.confirm(aminata, 'transfer', `request:${code.toLowerCase()}`, amount) });

    const code = await ask(30, 'Two loaves');
    assert.equal((await app.post(`/api/payment-requests/${code}/pay`, aminata)).status, 403, 'needs the PIN');
    assert.equal((await pay(code, 20)).status, 403, 'and for the amount that is asked');
    assert.equal(await app.balance(aminata), 100);
    const paid = await pay(code, 30);
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    assert.equal(await app.balance(aminata), 70);
    assert.equal(await app.balance(mo), 30);
    assert.match((await pay(code, 30)).body.error, /already been paid/);
    assert.equal(await app.balance(aminata), 70, 'once');

    const second = await ask(15, 'Transport');
    assert.equal((await app.call('DELETE', `/api/payment-requests/${second}`, aminata)).status, 409, 'only the person who asked');
    assert.equal((await app.call('DELETE', `/api/payment-requests/${second}`, mo)).status, 200);
    const gone = await pay(second, 15);
    assert.match(gone.body.error, /took this request back/);
    assert.equal(await app.balance(aminata), 70);
    assert.equal((await app.call('DELETE', `/api/payment-requests/${code}`, mo)).status, 409, 'a paid one stays');
  } finally {
    await app.stop();
  }
});
