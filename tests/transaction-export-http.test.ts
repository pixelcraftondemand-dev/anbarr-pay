import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';
import { createMonitorStore, paymentRow, userRow } from './helpers/monitorStore';

test('only an admin with the console open can download the transactions spreadsheet, and it is logged', async () => {
  const store = createMonitorStore();
  const { app, close } = await createServerApp({
    db: new MemoryAnbarrDatabase().asAnbarrDatabase(), monitorStore: store, attachVite: false, disableWorker: true,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const call = async (method: string, path: string, body?: unknown, token?: string, pass?: string) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(pass ? { 'X-Console-Pass': pass } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, headers: res.headers, text: await res.text() };
  };
  const signUp = async (handle: string, phone: string) => {
    const res = JSON.parse((await call('POST', '/api/auth/register', {
      name: 'Test Person', handle, email: `${handle}@example.com`, phone, role: 'buyer', password: 'GoodPassword1',
    })).text);
    const id = res.snapshot.user.id as string;
    store.insert('users', userRow(id, { handle }));
    await call('POST', '/api/auth/pin', { pin: '2846' }, res.token);
    return { id, token: res.token as string };
  };
  const saved = process.env.ADMIN_ACCOUNT_IDS;
  try {
    const owner = await signUp('export_owner', '076223466');
    const customer = await signUp('export_customer', '076223467');
    process.env.ADMIN_ACCOUNT_IDS = owner.id;
    store.insert('transactions', paymentRow(customer.id, { id: 'TXN-EXPORT-1', type: 'deposit', direction: 'credit', amount_minor: 12_345 }));
    store.insert('transactions', paymentRow(customer.id, { id: 'TXN-EXPORT-2', counterparty_name: '=2+2' }));

    const path = '/api/admin/transactions/export';
    assert.equal((await call('GET', path)).status, 404, 'signed out: looks like any missing page');
    const asCustomer = await call('GET', path, undefined, customer.token);
    assert.equal(asCustomer.status, 404, 'a customer gets nothing');
    assert.doesNotMatch(asCustomer.text, /TXN-EXPORT/);
    const noPin = await call('GET', path, undefined, owner.token);
    assert.equal(noPin.status, 403, 'an admin must enter their PIN first');
    assert.doesNotMatch(noPin.text, /TXN-EXPORT/);

    const pass = JSON.parse((await call('POST', '/api/admin/unlock', { pin: '2846' }, owner.token)).text).pass as string;
    assert.equal((await call('GET', `${path}?from=yesterday`, undefined, owner.token, pass)).status, 400);

    const file = await call('GET', path, undefined, owner.token, pass);
    assert.equal(file.status, 200);
    assert.match(file.headers.get('content-type') ?? '', /^text\/csv/);
    assert.match(file.headers.get('content-disposition') ?? '', /attachment; filename="anbarr-pay-transactions-all-to-\d{4}-\d{2}-\d{2}\.csv"/);
    assert.match(file.text, /TXN-EXPORT-1,deposit,credit,completed,123\.45,0\.00,SLE/);
    assert.match(file.text, /'=2\+2/, 'formulas typed by customers stay text');

    const only = await call('GET', `${path}?type=deposit`, undefined, owner.token, pass);
    assert.match(only.text, /TXN-EXPORT-1/);
    assert.doesNotMatch(only.text, /TXN-EXPORT-2/);

    const log = JSON.parse((await call('GET', '/api/admin/log', undefined, owner.token, pass)).text).entries;
    const exports = log.filter((e: any) => e.action === 'transactions_exported');
    assert.equal(exports.length, 2, 'each download is in the admin log');
    assert.equal(exports[0].admin, '@export_owner');
  } finally {
    if (saved === undefined) delete process.env.ADMIN_ACCOUNT_IDS;
    else process.env.ADMIN_ACCOUNT_IDS = saved;
    server.close();
    await close();
  }
});
