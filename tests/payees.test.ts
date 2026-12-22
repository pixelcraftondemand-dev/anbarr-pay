import assert from 'node:assert/strict';
import test from 'node:test';
import { accountNumberFrom, isMistypedAccountNumber, showAccountNumber, withCheckDigit } from '../src/lib/accountNumber';
import { newAccountNumber } from '../server/payees';
import { startPracticeApp } from './helpers/practiceApp';

test('account numbers have 10 digits, never start with 0, and a wrong digit is caught', () => {
  for (let i = 0; i < 300; i += 1) {
    const number = newAccountNumber();
    assert.match(number, /^[1-9]\d{9}$/);
    assert.equal(accountNumberFrom(number), number);
    assert.equal(accountNumberFrom(showAccountNumber(number)), number, 'read back with its spaces');
    const at = i % 10;
    const wrong = number.slice(0, at) + String((Number(number[at]) + 1 + (i % 8)) % 10) + number.slice(at + 1);
    assert.equal(accountNumberFrom(wrong), null, `${wrong} is not ${number}`);
  }
  assert.equal(withCheckDigit('7992739871'), '79927398713', 'the textbook example');
  assert.equal(showAccountNumber('4821903776'), '482 190 3776');
  // Sierra Leone phone numbers are never read as account numbers.
  for (const phone of ['076123456', '76123456', '23276123456', '+23276123456', '076 123 456']) {
    assert.equal(accountNumberFrom(phone), null);
    assert.equal(isMistypedAccountNumber(phone), false);
  }
  assert.equal(isMistypedAccountNumber('482 190 3776'), accountNumberFrom('4821903776') === null);
});

test('people are paid by Anbarr ID or account number, and nobody can browse the customer list', async () => {
  const app = await startPracticeApp();
  try {
    const aminata = await app.person('aminata_sesay', { name: 'Aminata Sesay', balance: 100 });
    const mo = await app.person('mo_kamara', { name: 'Mohamed Kamara' });
    assert.ok(accountNumberFrom(aminata.accountNumber), 'a new account gets its number at once');
    assert.notEqual(aminata.accountNumber, mo.accountNumber);
    assert.equal((await app.get('/api/me', aminata)).body.user.accountNumber, aminata.accountNumber, 'and keeps it');

    const find = async (q: string) => (await app.get(`/api/directory?q=${encodeURIComponent(q)}`, aminata)).body.users;
    const expected = [{ id: mo.id, name: 'Mohamed Kamara', handle: '@mo_kamara', role: 'buyer' }];
    assert.deepEqual(await find('@mo_kamara'), expected);
    assert.deepEqual(await find('MO_Kamara'), expected);
    assert.deepEqual(await find(showAccountNumber(mo.accountNumber)), expected);
    for (const guess of ['', 'mo', 'kamara', 'Mohamed', aminata.accountNumber, '@aminata_sesay']) {
      assert.deepEqual(await find(guess), [], `"${guess}" must find nobody`);
    }

    const pay = async (recipient: string, amount: number) =>
      app.post('/api/transfers', aminata, { amount, recipient, scaToken: await app.confirm(aminata, 'transfer', recipient, amount) });
    assert.equal((await pay('@mo_kamara', 10)).status, 201);
    assert.equal((await pay('mo_kamara', 5)).status, 201);
    const byNumber = await pay(showAccountNumber(mo.accountNumber), 2.5);
    assert.equal(byNumber.status, 201, JSON.stringify(byNumber.body));
    assert.equal(byNumber.body.transaction.counterpartyName, 'Mohamed Kamara');
    assert.equal(await app.balance(mo), 17.5);
    assert.equal(await app.balance(aminata), 82.5);

    const nobody = await pay('@nobody_here', 1);
    assert.equal(nobody.status, 404);
    assert.match(nobody.body.error, /No Anbarr Pay account has that ID or account number/);
    assert.match((await pay(aminata.accountNumber, 1)).body.error, /your own Anbarr ID/);
    assert.equal(await app.balance(aminata), 82.5);
  } finally {
    await app.stop();
  }
});

test('an Anbarr ID cannot be made to look like an account number', async () => {
  const app = await startPracticeApp();
  try {
    const mo = await app.person('mo_kamara', { name: 'Mohamed Kamara' });
    const payer = await app.person('isatu', { balance: 50 });
    const body = { name: 'Copy Cat', email: 'cat@example.com', role: 'buyer', password: 'GoodPassword1!' };
    const refused = await app.post('/api/auth/register', null, { ...body, handle: mo.accountNumber });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /at least one letter/);
    const check = await app.get(`/api/auth/handle-available?handle=${mo.accountNumber}`);
    assert.equal(check.body.available, false);

    // Even if an old account had such an ID, the money follows the account number.
    await app.db.insertUser({
      ...(await app.db.getUserById(payer.id))!, id: 'USR-CAT', uid: undefined, handle: mo.accountNumber, email: 'cat@example.com', balance: 0, accountNumber: undefined,
    });
    const scaToken = await app.confirm(payer, 'transfer', mo.accountNumber, 20);
    assert.equal((await app.post('/api/transfers', payer, { amount: 20, recipient: mo.accountNumber, scaToken })).status, 201);
    assert.equal(await app.balance(mo), 20);
    assert.equal(await app.balance({ id: 'USR-CAT' }), 0);
  } finally {
    await app.stop();
  }
});

test('a deleted account gives up its number', async () => {
  const app = await startPracticeApp();
  try {
    const gone = await app.person('gone_soon');
    const payer = await app.person('isatu', { balance: 50 });
    assert.equal((await app.post('/api/me/deletion', gone, { pin: '492716' })).status, 200);
    assert.equal((await app.db.getUserById(gone.id))!.accountNumber, undefined);
    const scaToken = await app.confirm(payer, 'transfer', gone.accountNumber, 5);
    assert.equal((await app.post('/api/transfers', payer, { amount: 5, recipient: gone.accountNumber, scaToken })).status, 404);
    assert.equal(await app.balance(payer), 50);
  } finally {
    await app.stop();
  }
});
