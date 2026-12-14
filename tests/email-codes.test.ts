import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatchPinResetOtp, otpChannels } from '../server/rails';

test('email codes go through Resend, and a refusal is logged with Resend\'s reason', async () => {
  const saved = { key: process.env.RESEND_API_KEY, from: process.env.OTP_FROM_EMAIL, hook: process.env.OTP_DELIVERY_WEBHOOK_URL };
  const realFetch = globalThis.fetch;
  const realError = console.error;
  const logged: string[] = [];
  const sent: Array<{ url: string; body: any }> = [];
  try {
    delete process.env.OTP_DELIVERY_WEBHOOK_URL;
    delete process.env.RESEND_API_KEY;
    delete process.env.OTP_FROM_EMAIL;
    assert.deepEqual(otpChannels(true), { email: false, phone: false }, 'off on a live app until both settings exist');
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.OTP_FROM_EMAIL = 'Anbarr Pay <login@anbarrpay.com>';
    assert.deepEqual(otpChannels(true), { email: true, phone: false });

    let answer = new Response(JSON.stringify({ id: 'email_1' }), { status: 200 });
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return answer;
    }) as typeof fetch;
    console.error = (...args: unknown[]) => void logged.push(args.join(' '));

    const ok = await dispatchPinResetOtp({ channel: 'email', destination: 'a@example.com', code: '482913', userName: 'A', isProd: true });
    assert.deepEqual(ok, { ok: true, deliveredVia: 'provider' });
    assert.equal(sent[0].url, 'https://api.resend.com/emails');
    assert.equal(sent[0].body.from, 'Anbarr Pay <login@anbarrpay.com>');
    assert.deepEqual(sent[0].body.to, ['a@example.com']);
    assert.match(sent[0].body.subject, /^482913 is your Anbarr Pay code$/);

    answer = new Response(JSON.stringify({ statusCode: 403, message: 'The anbarrpay.com domain is not verified.' }), { status: 403 });
    const refused = await dispatchPinResetOtp({ channel: 'email', destination: 'a@example.com', code: '111111', userName: 'A', isProd: true });
    assert.equal(refused.ok, false);
    assert.equal((refused as { error: string }).error, 'We could not send the email. Try again in a minute.', 'customers see a plain message');
    assert.match(logged.join('\n'), /HTTP 403: The anbarrpay\.com domain is not verified\./);
    assert.doesNotMatch(logged.join('\n'), /re_test_key/, 'the key never reaches the log');
  } finally {
    globalThis.fetch = realFetch;
    console.error = realError;
    for (const [k, v] of [['RESEND_API_KEY', saved.key], ['OTP_FROM_EMAIL', saved.from], ['OTP_DELIVERY_WEBHOOK_URL', saved.hook]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
