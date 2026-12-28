import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  createEmbeddedCheckout,
  embedAncestors,
  embedFrameHeaders,
  EmbedError,
  EMBED_CODE_ATTEMPTS,
  EMBED_CODES_PER_IDENTIFIER,
  readIdentifier,
  type EmbedDeps,
} from '../server/embeddedCheckout.ts';
import type { StoredCheckoutSession, StoredEmbedChallenge, StoredUser } from '../server/db.ts';

// Pure tests: no database, no network. They run with `node --experimental-strip-types --test`
// as well as with the repo's own `npm test`.

const SHOP = 'https://abumarketplace.shop';

function user(over: Partial<StoredUser> = {}): StoredUser {
  return {
    id: 'USR-BUYER',
    name: 'Aminata Kamara',
    handle: 'aminata',
    email: 'aminata@example.com',
    phone: '+23276123456',
    balance: 500,
    pinHash: 'h',
    pinSalt: 's',
    biometricCredentials: [],
    ...over,
  } as StoredUser;
}

function session(over: Partial<StoredCheckoutSession> = {}): StoredCheckoutSession {
  return {
    id: 'CHK-0001',
    merchantId: 'USR-SHOP',
    merchantName: 'ABU Marketplace',
    merchantHandle: '@abu',
    publicKey: 'pk',
    amount: 120,
    refundedAmount: 0,
    reservedAmount: 0,
    title: 'Order 42',
    parentOrigin: SHOP,
    allowedOrigins: [SHOP],
    status: 'open',
    escrow: true,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    ...over,
  } as StoredCheckoutSession;
}

function harness(opts: { users?: StoredUser[]; session?: StoredCheckoutSession; phoneCodes?: boolean; phoneLabel?: string } = {}) {
  const users = opts.users ?? [user()];
  const checkout = opts.session ?? session();
  const challenges = new Map<string, StoredEmbedChallenge>();
  const sent: { channel: string; destination: string; code: string; fallbackEmail?: string }[] = [];
  const settled: { payer: string; sessionId: string; method: string }[] = [];
  let pinOk = true;
  let n = 0;
  const hash = (code: string, salt: string) => crypto.createHash('sha256').update(salt + code).digest('hex');

  const deps: EmbedDeps = {
    db: {
      getCheckoutSessionById: async (id: string) => (id === checkout.id ? checkout : null),
      insertEmbedChallenge: async (c: StoredEmbedChallenge) => void challenges.set(c.id, { ...c }),
      updateEmbedChallenge: async (c: StoredEmbedChallenge) => void challenges.set(c.id, { ...c }),
      getEmbedChallenge: async (id: string) => {
        const c = challenges.get(id);
        return c ? { ...c } : null;
      },
      countEmbedChallengesForSession: async (id: string) => [...challenges.values()].filter((c) => c.sessionId === id).length,
      countEmbedChallengesForIdentifier: async (h: string, since: string) =>
        [...challenges.values()].filter((c) => c.identifierHash === h && c.createdAt >= since).length,
      getUserById: async (id: string) => users.find((u) => u.id === id) ?? null,
      getUserByEmailExact: async (email: string) => users.find((u) => u.email === email) ?? null,
      saveWebAuthnChallenge: async () => {},
    } as unknown as EmbedDeps['db'],
    findAccountsByPhone: async (raw) => users.filter((u) => u.phone === raw),
    normalizePhone: (raw) => {
      const digits = String(raw).replace(/\D/g, '');
      if (digits.length === 9 && digits.startsWith('0')) return '+232' + digits.slice(1);
      if (digits.length === 11 && digits.startsWith('232')) return '+' + digits;
      return null;
    },
    isClosed: () => false,
    phoneCodesAvailable: () => opts.phoneCodes ?? false,
    ...(opts.phoneLabel ? { phoneCodeLabel: () => opts.phoneLabel! } : {}),
    sendCode: async (p) => void sent.push(p),
    background: (work) => void work,
    hashCode: hash,
    checkCode: (code, salt, h) => hash(code, salt) === h,
    verifyPin: async () => (pinOk ? { ok: true } : { ok: false, status: 401, error: 'Incorrect PIN.' }),
    isValidPin: (pin) => /^\d{4}$|^\d{6}$/.test(pin),
    verifyPasskey: async () => ({ ok: false, error: 'no' }),
    settle: async (payer, sessionId, method) => {
      settled.push({ payer: payer.id, sessionId, method });
      return { status: 201, body: { session: { id: sessionId, reference: 'ORD-42' }, transaction: { id: 'TX-1' } } };
    },
    recordSecurityEvent: async () => {},
    newId: (prefix) => `${prefix}-${++n}`,
    randomCode: () => '123456',
  };
  return { checkout: createEmbeddedCheckout(deps), sent, settled, challenges, setPin: (ok: boolean) => (pinOk = ok) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('embedded checkout: who may frame it', () => {
  it('allows only the exact shop origin listed on the key', () => {
    assert.deepEqual(embedAncestors(session()), [SHOP]);
    assert.deepEqual(embedAncestors(session({ allowedOrigins: ['*'] })), []);
    assert.deepEqual(embedAncestors(session({ parentOrigin: 'http://abumarketplace.shop' })), []);
    assert.deepEqual(embedAncestors(session({ parentOrigin: undefined })), []);
    assert.deepEqual(embedAncestors(null), []);
  });

  it('sends frame-ancestors with the shop, or none at all', () => {
    const html = '<html><script>var a=1;</script><script type="module" src="/assets/x.js"></script></html>';
    const open = embedFrameHeaders(html, [SHOP], { strict: true })['Content-Security-Policy'];
    assert.match(open, new RegExp(`frame-ancestors ${SHOP}(;|$)`));
    const hashOfInline = crypto.createHash('sha256').update('var a=1;').digest('base64');
    assert.ok(open.includes(`'sha256-${hashOfInline}'`));
    const closed = embedFrameHeaders(html, [], { strict: false })['Content-Security-Policy'];
    assert.match(closed, /frame-ancestors 'none'/);
  });
});

describe('embedded checkout: paying', () => {
  it('reads phone numbers and emails, and refuses other text', () => {
    const norm = (raw: unknown) => (String(raw).replace(/\D/g, '') === '076123456' ? '+23276123456' : null);
    assert.deepEqual(readIdentifier(' 076 123 456 ', norm), { kind: 'phone', value: '+23276123456' });
    assert.deepEqual(readIdentifier('Aminata@Example.com', norm), { kind: 'email', value: 'aminata@example.com' });
    assert.equal(readIdentifier('hello', norm), null);
  });

  it('code, then PIN, then settles once through the normal payment code', async () => {
    const h = harness();
    const started = await h.checkout.identify('CHK-0001', '076 123 456');
    await flush();
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0].channel, 'email', 'without an SMS provider the code goes to the account email');
    assert.equal(h.sent[0].destination, 'aminata@example.com');

    const verified = await h.checkout.verifyCode('CHK-0001', started.challengeId, '123456');
    assert.equal(verified.payer.firstName, 'Aminata');
    assert.equal(verified.payer.enoughBalance, true);

    const paid = await h.checkout.pay('CHK-0001', started.challengeId, verified.token, { method: 'pin', pin: '1234' });
    assert.equal(paid.paid, true);
    assert.deepEqual(h.settled, [{ payer: 'USR-BUYER', sessionId: 'CHK-0001', method: 'pin' }]);

    await assert.rejects(
      h.checkout.pay('CHK-0001', started.challengeId, verified.token, { method: 'pin', pin: '1234' }),
      (err: EmbedError) => err.status === 409,
    );
  });

  it('texts the code to the number typed when texts can be sent', async () => {
    const h = harness({ phoneCodes: true });
    await h.checkout.identify('CHK-0001', '076123456');
    await flush();
    assert.equal(h.sent[0].channel, 'phone');
    assert.equal(h.sent[0].destination, '+23276123456');
  });

  it('says WhatsApp when phone codes go by WhatsApp, and gives the account email as the fallback', async () => {
    const h = harness({ phoneCodes: true, phoneLabel: 'a WhatsApp message' });
    const started = await h.checkout.identify('CHK-0001', '076123456');
    await flush();
    assert.equal(h.sent[0].channel, 'phone');
    assert.equal(h.sent[0].fallbackEmail, 'aminata@example.com');
    assert.match(started.message, /we sent a WhatsApp message to/);
    assert.match(started.message, /look in your email/);
  });

  it('gives no email fallback for an email code', async () => {
    const h = harness({ phoneCodes: true, phoneLabel: 'a WhatsApp message' });
    await h.checkout.identify('CHK-0001', 'aminata@example.com');
    await flush();
    assert.equal(h.sent[0].channel, 'email');
    assert.equal(h.sent[0].fallbackEmail, undefined);
  });

  it('answers the same for an unknown number and sends nothing', async () => {
    const h = harness();
    const known = await h.checkout.identify('CHK-0001', '076123456');
    const unknown = await h.checkout.identify('CHK-0001', '077999888');
    await flush();
    assert.equal(h.sent.length, 1);
    assert.equal(known.channel, unknown.channel);
    assert.equal(known.message.replace(/^.*?code\./, ''), unknown.message.replace(/^.*?code\./, ''));
    await assert.rejects(h.checkout.verifyCode('CHK-0001', unknown.challengeId, '123456'), (e: EmbedError) => e.status === 401);
  });

  it('sends nothing when a number belongs to two accounts', async () => {
    const h = harness({ users: [user(), user({ id: 'USR-OTHER', email: 'b@example.com' })] });
    await h.checkout.identify('CHK-0001', '076123456');
    await flush();
    assert.equal(h.sent.length, 0);
  });

  it('locks a code after too many wrong tries', async () => {
    const h = harness();
    const started = await h.checkout.identify('CHK-0001', '076123456');
    for (let i = 0; i < EMBED_CODE_ATTEMPTS - 1; i++) {
      await assert.rejects(h.checkout.verifyCode('CHK-0001', started.challengeId, '000000'), (e: EmbedError) => e.status === 401);
    }
    await assert.rejects(h.checkout.verifyCode('CHK-0001', started.challengeId, '000000'), (e: EmbedError) => e.status === 429);
    await assert.rejects(h.checkout.verifyCode('CHK-0001', started.challengeId, '123456'), (e: EmbedError) => e.status === 429);
  });

  it('limits codes per phone or email', async () => {
    const h = harness();
    for (let i = 0; i < EMBED_CODES_PER_IDENTIFIER; i++) await h.checkout.identify('CHK-0001', '076123456');
    await assert.rejects(h.checkout.identify('CHK-0001', '076123456'), (e: EmbedError) => e.status === 429);
  });

  it('refuses a token from another checkout and a checkout without a framing shop', async () => {
    const h = harness();
    const started = await h.checkout.identify('CHK-0001', '076123456');
    const { token } = await h.checkout.verifyCode('CHK-0001', started.challengeId, '123456');
    await assert.rejects(h.checkout.pay('CHK-0002', started.challengeId, token, { method: 'pin', pin: '1234' }), (e: EmbedError) => e.status === 404);
    await assert.rejects(h.checkout.pay('CHK-0001', started.challengeId, 'f'.repeat(64), { method: 'pin', pin: '1234' }), (e: EmbedError) => e.status === 401);

    const noShop = harness({ session: session({ parentOrigin: undefined }) });
    await assert.rejects(noShop.checkout.identify('CHK-0001', '076123456'), (e: EmbedError) => e.status === 404);
  });

  it('does not settle when the PIN is wrong', async () => {
    const h = harness();
    const started = await h.checkout.identify('CHK-0001', '076123456');
    const { token } = await h.checkout.verifyCode('CHK-0001', started.challengeId, '123456');
    h.setPin(false);
    await assert.rejects(h.checkout.pay('CHK-0001', started.challengeId, token, { method: 'pin', pin: '9999' }), (e: EmbedError) => e.status === 401);
    assert.equal(h.settled.length, 0);
  });
});
