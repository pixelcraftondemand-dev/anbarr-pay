import assert from 'node:assert/strict';
import test from 'node:test';
import {
  codeMessageBody,
  createNumberLimiter,
  sendWhatsAppCode,
  whatsAppCodeConfig,
  whatsAppNumber,
  type WhatsAppCodeConfig,
} from '../server/whatsapp.ts';
import { dispatchPinResetOtp, otpChannels } from '../server/rails.ts';

// No real messages: every call to Meta or Resend goes to a fake fetch.

const FULL = {
  WHATSAPP_CODES: 'on',
  WHATSAPP_TOKEN: 'EAAG-secret-token',
  WHATSAPP_PHONE_NUMBER_ID: '1234567890',
  WHATSAPP_CODE_TEMPLATE: 'anbarr_pay_code',
};

const config: WhatsAppCodeConfig = {
  token: 'EAAG-secret-token',
  phoneNumberId: '1234567890',
  template: 'anbarr_pay_code',
  language: 'en',
  version: 'v26.0',
  perNumberPerHour: 5,
};

function quietErrors() {
  const logged: string[] = [];
  const realError = console.error;
  const realWarn = console.warn;
  console.error = (...args: unknown[]) => void logged.push(args.join(' '));
  console.warn = (...args: unknown[]) => void logged.push(args.join(' '));
  return { logged, restore: () => ((console.error = realError), (console.warn = realWarn)) };
}

test('WhatsApp codes stay off until switched on with every setting', () => {
  const log = quietErrors();
  try {
    assert.equal(whatsAppCodeConfig({}), null, 'off by default');
    assert.equal(whatsAppCodeConfig({ ...FULL, WHATSAPP_CODES: 'off' }), null);
    assert.equal(whatsAppCodeConfig({ ...FULL, WHATSAPP_CODE_TEMPLATE: '' }), null, 'no template, no WhatsApp');
    assert.equal(whatsAppCodeConfig({ ...FULL, WHATSAPP_TOKEN: ' ' }), null);
    assert.deepEqual(whatsAppCodeConfig(FULL), config);
    assert.equal(whatsAppCodeConfig({ ...FULL, WHATSAPP_CODES_PER_NUMBER_HOUR: '3' })?.perNumberPerHour, 3);
    assert.doesNotMatch(log.logged.join('\n'), /EAAG/, 'the token never reaches the log');
  } finally {
    log.restore();
  }
});

test('numbers are written the way WhatsApp wants them', () => {
  assert.equal(whatsAppNumber('076 123 456'), '23276123456');
  assert.equal(whatsAppNumber('76123456'), '23276123456');
  assert.equal(whatsAppNumber('+232 76 123 456'), '23276123456');
  assert.equal(whatsAppNumber('23276123456'), '23276123456');
  assert.equal(whatsAppNumber('+44 7700 900123'), '447700900123');
  assert.equal(whatsAppNumber('0044 7700 900123'), '447700900123');
  assert.equal(whatsAppNumber('+232 76 123'), null, 'too short for Sierra Leone');
  assert.equal(whatsAppNumber('hello'), null);
  assert.equal(whatsAppNumber(''), null);
});

test('the message is a copy-code authentication template with the code in the body and the button', () => {
  assert.deepEqual(codeMessageBody('23276123456', '482913', config), {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: '23276123456',
    type: 'template',
    template: {
      name: 'anbarr_pay_code',
      language: { code: 'en' },
      components: [
        { type: 'body', parameters: [{ type: 'text', text: '482913' }] },
        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: '482913' }] },
      ],
    },
  });
});

test('sending posts to the Cloud API, and a refusal is logged without the token or the code', async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  let answer = new Response(JSON.stringify({ messages: [{ id: 'wamid.ABC' }] }), { status: 200 });
  const fetcher = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return answer;
  };
  const log = quietErrors();
  try {
    const ok = await sendWhatsAppCode('076123456', '482913', config, { fetcher, limiter: createNumberLimiter() });
    assert.deepEqual(ok, { ok: true, messageId: 'wamid.ABC' });
    assert.equal(calls[0].url, 'https://graph.facebook.com/v26.0/1234567890/messages');
    assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer EAAG-secret-token');
    assert.equal(JSON.parse(String(calls[0].init.body)).to, '23276123456');

    answer = new Response(JSON.stringify({ error: { code: 132001, message: 'Template name does not exist in the translation' } }), { status: 404 });
    const refused = await sendWhatsAppCode('076123456', '111222', config, { fetcher, limiter: createNumberLimiter() });
    assert.deepEqual(refused, { ok: false, reason: 'refused' });
    const text = log.logged.join('\n');
    assert.match(text, /HTTP 404: 132001 Template name does not exist/);
    assert.doesNotMatch(text, /EAAG|111222/);

    const bad = await sendWhatsAppCode('12', '111222', config, { fetcher });
    assert.deepEqual(bad, { ok: false, reason: 'bad_number' });

    const down = await sendWhatsAppCode('076123456', '111222', config, {
      fetcher: async () => {
        throw new Error('getaddrinfo ENOTFOUND');
      },
      limiter: createNumberLimiter(),
    });
    assert.deepEqual(down, { ok: false, reason: 'unreachable' });
  } finally {
    log.restore();
  }
});

test('one number gets at most the hourly number of code messages', async () => {
  let clock = 1_000_000;
  const limiter = createNumberLimiter(() => clock);
  let posted = 0;
  const fetcher = async () => {
    posted += 1;
    return new Response('{}', { status: 200 });
  };
  const log = quietErrors();
  try {
    const small = { ...config, perNumberPerHour: 2 };
    assert.equal((await sendWhatsAppCode('076123456', '1', small, { fetcher, limiter })).ok, true);
    assert.equal((await sendWhatsAppCode('+23276123456', '2', small, { fetcher, limiter })).ok, true, 'same number, other spelling');
    assert.deepEqual(await sendWhatsAppCode('076123456', '3', small, { fetcher, limiter }), { ok: false, reason: 'too_many' });
    assert.equal((await sendWhatsAppCode('077999888', '4', small, { fetcher, limiter })).ok, true, 'other numbers are not held up');
    clock += 60 * 60 * 1000 + 1;
    assert.equal((await sendWhatsAppCode('076123456', '5', small, { fetcher, limiter })).ok, true, 'free again after an hour');
    assert.equal(posted, 4);
  } finally {
    log.restore();
  }
});

test('phone codes go by WhatsApp, and fall back to the account email when WhatsApp refuses', async () => {
  const keys = ['WHATSAPP_CODES', 'WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_CODE_TEMPLATE', 'RESEND_API_KEY', 'OTP_FROM_EMAIL', 'OTP_DELIVERY_WEBHOOK_URL'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const realFetch = globalThis.fetch;
  const log = quietErrors();
  const calls: Array<{ url: string; body: any }> = [];
  let metaStatus = 200;
  try {
    for (const k of keys) delete process.env[k];
    assert.deepEqual(otpChannels(true), { email: false, phone: false }, 'nothing on a live app without settings');
    Object.assign(process.env, FULL, { RESEND_API_KEY: 're_test', OTP_FROM_EMAIL: 'Anbarr Pay <login@anbarrpay.com>' });
    assert.deepEqual(otpChannels(true), { email: true, phone: true, phoneVia: 'whatsapp' });

    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
      if (String(url).startsWith('https://graph.facebook.com/')) {
        return new Response(JSON.stringify(metaStatus === 200 ? { messages: [{ id: 'wamid.1' }] } : { error: { code: 131000 } }), { status: metaStatus });
      }
      return new Response(JSON.stringify({ id: 'email_1' }), { status: 200 });
    }) as typeof fetch;

    const viaWhatsApp = await dispatchPinResetOtp({
      channel: 'phone', destination: '+23276123456', code: '482913', userName: 'A', isProd: true, fallbackEmail: 'a@example.com',
    });
    assert.deepEqual(viaWhatsApp, { ok: true, deliveredVia: 'provider', sentVia: 'whatsapp' });
    assert.equal(calls.length, 1, 'no email when WhatsApp took it');

    metaStatus = 500;
    const viaEmail = await dispatchPinResetOtp({
      channel: 'phone', destination: '+23276123457', code: '482914', userName: 'A', isProd: true, fallbackEmail: 'a@example.com',
    });
    assert.deepEqual(viaEmail, { ok: true, deliveredVia: 'provider', sentVia: 'email' });
    assert.equal(calls[2].url, 'https://api.resend.com/emails');
    assert.deepEqual(calls[2].body.to, ['a@example.com']);
    assert.match(calls[2].body.subject, /^482914 is your Anbarr Pay code$/);

    const noFallback = await dispatchPinResetOtp({
      channel: 'phone', destination: '+23276123458', code: '482915', userName: 'A', isProd: true,
    });
    assert.equal(noFallback.ok, false);
    assert.match((noFallback as { error: string }).error, /could not send the WhatsApp message/);

    const email = await dispatchPinResetOtp({ channel: 'email', destination: 'b@example.com', code: '482916', userName: 'B', isProd: true });
    assert.deepEqual(email, { ok: true, deliveredVia: 'provider' }, 'email codes are unchanged');
    assert.doesNotMatch(log.logged.join('\n'), /EAAG|re_test|48291/);
  } finally {
    globalThis.fetch = realFetch;
    log.restore();
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});
