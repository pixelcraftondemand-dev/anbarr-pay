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
  EMBED_TOKEN_TTL_MS,
  EMBED_TOP_UP_WINDOW_MS,
  EMBED_TOP_UPS_PER_CODE,
  readIdentifier,
  shortfall,
  type EmbedDeps,
  type EmbedTopUpDeps,
} from '../server/embeddedCheckout.ts';
import type { StoredCheckoutSession, StoredEmbedChallenge, StoredRailMovement, StoredUser } from '../server/db.ts';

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

function harness(
  opts: {
    users?: StoredUser[];
    session?: StoredCheckoutSession;
    phoneCodes?: boolean;
    phoneLabel?: string;
    topUp?: Partial<EmbedTopUpDeps>;
    freeBalance?: EmbedDeps['freeBalance'];
    now?: () => number;
  } = {},
) {
  const users = opts.users ?? [user()];
  const checkout = opts.session ?? session();
  const challenges = new Map<string, StoredEmbedChallenge>();
  const movements = new Map<string, StoredRailMovement>();
  const started: { userId: string; amount: number; key: string }[] = [];
  const topUp: EmbedTopUpDeps = {
    available: () => true,
    checkOutflowLimits: async () => ({ ok: true }),
    checkBalanceCap: () => ({ ok: true }),
    start: async (u, { amount, idempotencyKey }) => {
      const same = [...movements.values()].find((m) => m.userId === u.id && m.idempotencyKey === idempotencyKey);
      if (same) return { ...same };
      started.push({ userId: u.id, amount, key: idempotencyKey });
      const m: StoredRailMovement = {
        id: `DEP-${movements.size + 1}`,
        kind: 'deposit',
        userId: u.id,
        network: 'open',
        phone: '',
        amount,
        fee: 0,
        status: 'processing',
        idempotencyKey,
        attempt: 1,
        payerInstruction: 'Dial *715*1*0123456# and approve',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      movements.set(m.id, m);
      return { ...m };
    },
    findByKey: async (userId, key) => {
      const m = [...movements.values()].find((x) => x.userId === userId && x.idempotencyKey === key);
      return m ? { ...m } : null;
    },
    get: async (id) => (movements.has(id) ? { ...movements.get(id)! } : null),
    view: (m) => ({ id: m.id, status: m.status, amount: m.amount, payerInstruction: m.payerInstruction ?? null }),
    ...opts.topUp,
  };
  /** What the mobile-money webhook does when the phone approves: the money lands in the wallet. */
  const land = (id: string) => {
    const m = movements.get(id)!;
    m.status = 'completed';
    const owner = users.find((u) => u.id === m.userId)!;
    owner.balance = Math.round((owner.balance + m.amount) * 100) / 100;
  };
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
      runInTransaction: <T>(fn: () => Promise<T>) => fn(),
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
    topUp,
    freeBalance: opts.freeBalance,
    newId: (prefix) => `${prefix}-${++n}`,
    randomCode: () => '123456',
    now: opts.now,
  };
  return {
    checkout: createEmbeddedCheckout(deps),
    sent,
    settled,
    challenges,
    movements,
    started,
    land,
    users,
    session: checkout,
    setPin: (ok: boolean) => (pinOk = ok),
  };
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

describe('embedded checkout: adding the difference from mobile money', () => {
  async function verified(h: ReturnType<typeof harness>) {
    const started = await h.checkout.identify('CHK-0001', '076123456');
    const v = await h.checkout.verifyCode('CHK-0001', started.challengeId, '123456');
    return { challengeId: started.challengeId, token: v.token, payer: v.payer };
  }

  it('works out the shortfall to the cent, rounded up', () => {
    assert.equal(shortfall({ balance: 80 }, { amount: 120 }), 40);
    assert.equal(shortfall({ balance: 80.005 }, { amount: 120 }), 40);
    assert.equal(shortfall({ balance: 119.99 }, { amount: 120 }), 0.01);
    assert.equal(shortfall({ balance: 500 }, { amount: 120 }), 0);
  });

  it('offers a top-up for a short balance, adds exactly the difference, then pays once with the PIN', async () => {
    const h = harness({ users: [user({ balance: 80 })] });
    const { challengeId, token, payer } = await verified(h);
    assert.equal(payer.enoughBalance, false);
    assert.equal(payer.shortBy, 40);
    assert.equal(payer.canTopUp, true);
    assert.equal(payer.topUpBlocked, null);

    const first = await h.checkout.startTopUp('CHK-0001', challengeId, token);
    assert.equal(first.topUp.amount, 40, 'the amount comes from the server, never from the page');
    assert.match(String(first.topUp.payerInstruction), /\*715\*/);

    // A double tap gets the same code back, and no second code is made.
    const again = await h.checkout.startTopUp('CHK-0001', challengeId, token);
    assert.equal(again.topUp.id, first.topUp.id);
    assert.equal(h.started.length, 1);

    // Paying before the money lands takes nothing.
    const waiting = await h.checkout.topUpStatus('CHK-0001', challengeId, token, first.topUp.id);
    assert.equal(waiting.payer.enoughBalance, false);
    assert.equal(h.settled.length, 0);

    h.land(String(first.topUp.id));
    const landed = await h.checkout.topUpStatus('CHK-0001', challengeId, token, first.topUp.id);
    assert.equal(landed.topUp.status, 'completed');
    assert.equal(landed.payer.enoughBalance, true);

    const paid = await h.checkout.pay('CHK-0001', challengeId, token, { method: 'pin', pin: '1234' });
    assert.equal(paid.paid, true);
    assert.equal(h.settled.length, 1);
    await assert.rejects(h.checkout.startTopUp('CHK-0001', challengeId, token), (e: EmbedError) => e.status === 409);
  });

  it('counts only the money that can be spent now, so money that has to wait is topped up instead', async () => {
    const asked: number[] = [];
    const h = harness({
      users: [user({ balance: 500 })],
      freeBalance: async (u) => u.balance - 450,
      topUp: {
        checkOutflowLimits: async (u) => {
          asked.push(u.balance);
          return { ok: true };
        },
      },
    });
    const { challengeId, token, payer } = await verified(h);
    assert.deepEqual([payer.enoughBalance, payer.shortBy, payer.canTopUp], [false, 70, true]);
    assert.equal(asked.at(-1), 570, 'the limits are checked as if the top-up were already there');
    const made = await h.checkout.startTopUp('CHK-0001', challengeId, token);
    assert.equal(made.topUp.amount, 70);
    h.land(String(made.topUp.id));
    const landed = await h.checkout.topUpStatus('CHK-0001', challengeId, token, made.topUp.id);
    assert.equal(landed.payer.enoughBalance, true);
  });

  it('does not offer a top-up when the order is over the account limit, and makes no code', async () => {
    const h = harness({
      users: [user({ balance: 80 })],
      topUp: {
        checkOutflowLimits: async () => ({ ok: false, error: 'Standard tier limit is SLE 2,500 per transaction. Verify NIN/ID to raise limits.' }),
      },
    });
    const { challengeId, token, payer } = await verified(h);
    assert.equal(payer.canTopUp, false);
    assert.match(String(payer.topUpBlocked), /cannot pay this order yet.*2,500 per transaction/);
    await assert.rejects(
      h.checkout.startTopUp('CHK-0001', challengeId, token),
      (e: EmbedError) => e.status === 403 && /2,500 per transaction/.test(e.message),
    );
    assert.equal(h.started.length, 0);
  });

  it('does not offer a top-up that would break the wallet balance cap', async () => {
    const h = harness({
      users: [user({ balance: 80 })],
      topUp: { checkBalanceCap: () => ({ ok: false, error: 'Wallet balance cap for standard accounts is SLE 25,000.' }) },
    });
    const { challengeId, token, payer } = await verified(h);
    assert.equal(payer.canTopUp, false);
    assert.match(String(payer.topUpBlocked), /Adding SLE 40\.00 would take your wallet over its limit/);
    await assert.rejects(h.checkout.startTopUp('CHK-0001', challengeId, token), (e: EmbedError) => e.status === 403);
    assert.equal(h.started.length, 0);
  });

  it('falls back to the app when mobile money is not available for the account', async () => {
    const h = harness({ users: [user({ balance: 80 })], topUp: { available: () => false } });
    const { challengeId, token, payer } = await verified(h);
    assert.equal(payer.canTopUp, false);
    assert.match(String(payer.topUpBlocked), /Add money in your Anbarr Pay app/);
    await assert.rejects(h.checkout.startTopUp('CHK-0001', challengeId, token), (e: EmbedError) => e.status === 403);
  });

  it('makes a new code only after the last one failed, and at most a few per payment', async () => {
    const h = harness({ users: [user({ balance: 80 })] });
    const { challengeId, token } = await verified(h);
    const ids = new Set<string>();
    for (let i = 0; i < EMBED_TOP_UPS_PER_CODE; i++) {
      const res = await h.checkout.startTopUp('CHK-0001', challengeId, token);
      ids.add(String(res.topUp.id));
      h.movements.get(String(res.topUp.id))!.status = 'failed';
    }
    assert.equal(ids.size, EMBED_TOP_UPS_PER_CODE);
    await assert.rejects(h.checkout.startTopUp('CHK-0001', challengeId, token), (e: EmbedError) => e.status === 429);
  });

  it('will not show a top-up from another checkout or another payment', async () => {
    const h = harness({ users: [user({ balance: 80 })] });
    const a = await verified(h);
    const { topUp } = await h.checkout.startTopUp('CHK-0001', a.challengeId, a.token);
    const b = await verified(h);
    await assert.rejects(h.checkout.topUpStatus('CHK-0001', b.challengeId, b.token, topUp.id), (e: EmbedError) => e.status === 404);
    // The buyer's own top-up from the app is not readable here either.
    h.movements.set('DEP-APP', { ...h.movements.get(String(topUp.id))!, id: 'DEP-APP', idempotencyKey: 'dep-from-the-app' });
    await assert.rejects(h.checkout.topUpStatus('CHK-0001', a.challengeId, a.token, 'DEP-APP'), (e: EmbedError) => e.status === 404);
    await assert.rejects(h.checkout.topUpStatus('CHK-0001', a.challengeId, 'f'.repeat(64), topUp.id), (e: EmbedError) => e.status === 401);
  });

  it('keeps the payment token alive while the buyer tops up, but not for ever', async () => {
    let clock = Date.now();
    const h = harness({ users: [user({ balance: 80 })], session: session({ expiresAt: new Date(clock + 24 * 3600_000).toISOString() }), now: () => clock });
    const { challengeId, token } = await verified(h);
    const verifiedAt = clock;
    const { topUp } = await h.checkout.startTopUp('CHK-0001', challengeId, token);

    clock += EMBED_TOKEN_TTL_MS + 60_000; // past the usual 10 minutes, still dialling
    h.land(String(topUp.id));
    const landed = await h.checkout.topUpStatus('CHK-0001', challengeId, token, topUp.id);
    assert.equal(landed.payer.enoughBalance, true);
    assert.ok(Date.parse(h.challenges.get(challengeId)!.expiresAt) <= verifiedAt + EMBED_TOP_UP_WINDOW_MS);

    clock = verifiedAt + EMBED_TOP_UP_WINDOW_MS + 1;
    await assert.rejects(h.checkout.pay('CHK-0001', challengeId, token, { method: 'pin', pin: '1234' }), (e: EmbedError) => e.status === 410);
    assert.equal(h.settled.length, 0);
  });

  it('refuses a top-up when the checkout is about to close', async () => {
    const h = harness({ users: [user({ balance: 80 })], session: session({ expiresAt: new Date(Date.now() + 60_000).toISOString() }) });
    const { challengeId, token, payer } = await verified(h);
    assert.equal(payer.canTopUp, false);
    await assert.rejects(h.checkout.startTopUp('CHK-0001', challengeId, token), (e: EmbedError) => e.status === 403);
    assert.equal(h.started.length, 0);
  });

  it('pays the order once when two confirmations race after a top-up', async () => {
    const h = harness({ users: [user({ balance: 80 })] });
    const { challengeId, token } = await verified(h);
    const { topUp } = await h.checkout.startTopUp('CHK-0001', challengeId, token);
    h.land(String(topUp.id));
    // Stand in for the real settlement, which locks the checkout row: the first one wins.
    let paidOnce = false;
    const settle = h.settled;
    const original = settle.push.bind(settle);
    settle.push = (...items) => {
      if (paidOnce) throw Object.assign(new Error('already paid'), { status: 400 });
      paidOnce = true;
      return original(...items);
    };
    const results = await Promise.allSettled([
      h.checkout.pay('CHK-0001', challengeId, token, { method: 'pin', pin: '1234' }),
      h.checkout.pay('CHK-0001', challengeId, token, { method: 'pin', pin: '1234' }),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(h.settled.length, 1);
  });

  it('stops the top-up once the order was paid some other way, and the money stays in the wallet', async () => {
    const h = harness({ users: [user({ balance: 80 })] });
    const { challengeId, token } = await verified(h);
    const { topUp } = await h.checkout.startTopUp('CHK-0001', challengeId, token);
    h.session.status = 'paid';
    h.land(String(topUp.id));
    await assert.rejects(h.checkout.topUpStatus('CHK-0001', challengeId, token, topUp.id), (e: EmbedError) => e.status === 409);
    await assert.rejects(h.checkout.pay('CHK-0001', challengeId, token, { method: 'pin', pin: '1234' }), (e: EmbedError) => e.status === 409);
    assert.equal(h.settled.length, 0);
    assert.equal(h.users[0].balance, 120);
  });
});
