import assert from 'node:assert/strict';
import test from 'node:test';
import { MonimeRail, RailRefusedError, monimeReason } from '../server/monime';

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

function rail(answers: Array<{ status: number; body: unknown }>) {
  const sent: Array<{ body: Record<string, unknown>; key: string }> = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    sent.push({ body: JSON.parse(String(init.body)), key: String((init.headers as Record<string, string>)['Idempotency-Key']) });
    const next = answers.shift()!;
    return new Response(JSON.stringify(next.body), { status: next.status });
  }) as unknown as typeof fetch;
  return { rail: new MonimeRail(config, fetchImpl), sent };
}

const request = { reference: 'RM-1', network: 'orange' as const, phoneE164: '+23276123257', amountMinor: 4500, currency: 'SLE' as const, idempotencyKey: 'collect-RM-1', label: 'ABU order' };

test('a refused phone-locked code is asked again as an open code anyone can dial', async () => {
  const { rail: r, sent } = rail([
    { status: 400, body: { success: false, error: { code: 'validation_error', message: 'authorizedPhoneNumber is invalid' } } },
    { status: 200, body: { result: { id: 'pmc-1', ussdCode: '*715*1*1234#' } } },
  ]);
  const out = await r.collect(request);
  assert.equal(out.providerRef, 'pmc-1');
  assert.equal(sent.length, 2);
  assert.equal(sent[0].body.authorizedPhoneNumber, '+23276123257');
  assert.equal(sent[1].body.authorizedPhoneNumber, undefined);
  assert.deepEqual(sent[1].body.authorizedProviders, ['m17', 'm18']);
  assert.notEqual(sent[1].key, sent[0].key, 'a new request needs its own idempotency key');
  assert.match(String(out.instruction), /from your Orange Money or Afrimoney phone/);
});

test('an outage is not retried as an open code, and refusals keep Monime’s reason', async () => {
  const { rail: r, sent } = rail([{ status: 503, body: { message: 'busy' } }]);
  await assert.rejects(r.collect(request), (err: Error) => !(err instanceof RailRefusedError) && /HTTP 503\): busy/.test(err.message));
  assert.equal(sent.length, 1);
  assert.equal(monimeReason('{"error":{"code":"bad","message":"no"}}'), 'bad; no');
  assert.equal(monimeReason('plain text'), 'plain text');
});
