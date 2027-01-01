import assert from 'node:assert/strict';
import test from 'node:test';
import { MonimeRail } from '../server/monime';

const config = {
  baseUrl: 'https://monime.example',
  apiVersion: 'caph.2025-08-23',
  accessToken: 'mon_live_test_only_token',
  spaceId: 'spc-test',
  webhookSecret: 'x'.repeat(40),
  codeDuration: '10m',
  timeoutMs: 1000,
  providerIds: { orange: 'm17', africell: 'm18' },
};

test('the rail check lists which banks Monime can take a payment from', async () => {
  const asked: string[] = [];
  const fetchImpl = (async (url: string) => {
    asked.push(url);
    if (url.includes('/v1/banks')) {
      return new Response(JSON.stringify({ result: [
        { providerId: 'slb004', name: 'Guaranty Trust Bank', status: { active: true }, featureSet: { payment: { canPayFrom: true }, payout: { canPayTo: true } } },
        { providerId: 'slb009', name: 'Some Bank', status: { active: true }, featureSet: { payment: { canPayFrom: false }, payout: { canPayTo: true } } },
      ] }), { status: 200 });
    }
    return new Response(JSON.stringify({ result: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  const out = (await new MonimeRail(config, fetchImpl).diagnose()) as { banks: unknown[]; httpStatus: { banks: number } };
  assert.ok(asked.some((u) => u.endsWith('/v1/banks?country=SL')));
  assert.equal(out.httpStatus.banks, 200);
  assert.deepEqual(out.banks, [
    { id: 'slb004', name: 'Guaranty Trust Bank', active: true, canPayFrom: true, canPayTo: true },
    { id: 'slb009', name: 'Some Bank', active: true, canPayFrom: false, canPayTo: true },
  ]);
});

test('the rail check still answers when Monime will not list banks', async () => {
  const fetchImpl = (async (url: string) =>
    new Response(JSON.stringify(url.includes('/v1/banks') ? { error: 'forbidden' } : { result: [] }), { status: url.includes('/v1/banks') ? 403 : 200 })) as unknown as typeof fetch;
  const out = (await new MonimeRail(config, fetchImpl).diagnose()) as { banks: unknown[]; httpStatus: { banks: number } };
  assert.deepEqual(out.banks, []);
  assert.equal(out.httpStatus.banks, 403);
});
