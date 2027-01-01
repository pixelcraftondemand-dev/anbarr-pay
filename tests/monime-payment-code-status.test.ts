import assert from 'node:assert/strict';
import test from 'node:test';
import { MonimeRail, RailUnavailableError, type MonimeConfig } from '../server/monime';

const config: MonimeConfig = {
  baseUrl: 'https://api.monime.test',
  apiVersion: 'caph.2025-08-23',
  accessToken: 'mon_test_token',
  spaceId: 'spc-test',
  webhookSecret: 'x'.repeat(32),
  codeDuration: '10m',
  timeoutMs: 1000,
  providerIds: { orange: 'm17', africell: 'm18' },
};

function railAnswering(status: number, body: unknown) {
  const calls: Array<{ url: string; method: string }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET' });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { rail: new MonimeRail(config, fetchImpl), calls };
}

test('reads a paid payment code: status, amount paid and who paid', async () => {
  const { rail, calls } = railAnswering(200, {
    success: true,
    result: {
      id: 'pmc-abc',
      status: 'completed',
      amount: { currency: 'SLE', value: 5000 },
      processedPaymentData: { amount: { currency: 'SLE', value: 5000 }, channelData: { providerId: 'm18', accountId: '+23277123456' } },
    },
  });
  assert.deepEqual(await rail.collectionStatus('pmc-abc'), {
    status: 'completed', amountMinor: 5000, currency: 'SLE', providerId: 'm18', accountId: '+23277123456',
  });
  assert.equal(calls[0].url, 'https://api.monime.test/v1/payment-codes/pmc-abc');
  assert.equal(calls[0].method, 'GET');
});

test("falls back to the code's own amount when Monime leaves out what was paid", async () => {
  const { rail } = railAnswering(200, { result: { id: 'pmc-abc', status: 'Expired', amount: { currency: 'SLE', value: 2500 } } });
  assert.deepEqual(await rail.collectionStatus('pmc-abc'), { status: 'expired', amountMinor: 2500, currency: 'SLE' });
});

test('an unreadable answer is "ask again later", never a result', async () => {
  await assert.rejects(railAnswering(500, {}).rail.collectionStatus('pmc-abc'), RailUnavailableError);
  await assert.rejects(railAnswering(404, {}).rail.collectionStatus('pmc-abc'), RailUnavailableError);
  await assert.rejects(railAnswering(200, { result: {} }).rail.collectionStatus('pmc-abc'), RailUnavailableError);
});
