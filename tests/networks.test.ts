import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { networkFor } from '../server/mobileMoney';
import { isCompleteNumber, networkFromStart } from '../src/lib/networks';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

test('the first digits name the network, in every spelling and while still typing', () => {
  for (const n of ['075', '075 123 456', '75', '+232 75 123456', '23275', '+2320751']) assert.equal(networkFromStart(n), 'orange', n);
  for (const n of ['033', '+23233123456', '077', '088 1', '099', '030']) assert.equal(networkFromStart(n), 'africell', n);
  for (const n of ['031', '034123456']) assert.equal(networkFromStart(n), 'qmoney', n);
  for (const n of ['', '0', '07', '+232', '+2327', '025', '@aminata']) assert.equal(networkFromStart(n), null, n);
  assert.equal(isCompleteNumber('+232 76 123 456'), true);
  assert.equal(isCompleteNumber('076 123 45'), false);
});

test('money follows the number, not a wrong network sent with it', () => {
  assert.equal(networkFor('africell', '+23276123456'), 'orange');
  assert.equal(networkFor('orange', '+23233123456'), 'africell');
  assert.equal(networkFor(undefined, '+23275123456'), 'orange');
  assert.equal(networkFor('orange', '+23225123456'), 'orange', 'unknown prefix: the choice counts');
  assert.throws(() => networkFor(undefined, '+23225123456'), /Choose the network/);
  assert.throws(() => networkFor('orange', '+23234123456'), /QMoney/);
});

test('Send refuses mobile money and banks on the live app while nothing would pay them', async () => {
  const before = process.env.PAYOUT_RAIL_WEBHOOK_URL;
  delete process.env.PAYOUT_RAIL_WEBHOOK_URL;
  const { app, close } = await createServerApp({
    db: new MemoryAnbarrDatabase().asAnbarrDatabase(), isProd: true, attachVite: false, disableWorker: true,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const post = (path: string, body: unknown, token = '') =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': `send-key-${Math.random()}` },
      body: JSON.stringify(body),
    });
  try {
    const reg = await post('/api/auth/register', {
      name: 'Mariama Kamara', handle: 'mariama_k', email: 'mk@example.com', phone: '076 123 456', role: 'buyer', password: 'GoodPassword1',
    });
    const { token } = (await reg.json()) as { token: string };
    for (const channel of ['orange', 'bank']) {
      const res = await post('/api/transfers', { amount: 10, channel, recipient: '076555444', scaToken: 'x' }, token);
      assert.equal(res.status, 503, channel);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    close();
    if (before !== undefined) process.env.PAYOUT_RAIL_WEBHOOK_URL = before;
  }
});
