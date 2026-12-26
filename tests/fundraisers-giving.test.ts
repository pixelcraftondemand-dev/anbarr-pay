import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import type { StoredFundraiser } from '../server/db';
import { fundraiserAdmin } from '../server/fundraisers';
import { renderFundraiserHtml } from '../server/fundraiserShare';
import { signMonimeBody, type CollectionRequest, type MobileMoneyRail, type Network, type PayoutRequest, type PayoutResult } from '../server/monime';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

const WEBHOOK_SECRET = 'monime-webhook-secret-for-tests-0123456789';
process.env.MONIME_WEBHOOK_SECRET = WEBHOOK_SECRET;

class FakeRail implements MobileMoneyRail {
  readonly name = 'fake';
  readonly live = false;
  collections: CollectionRequest[] = [];
  private n = 0;
  networks(): Network[] {
    return ['orange', 'africell'];
  }
  async collect(req: CollectionRequest) {
    this.collections.push(req);
    return { providerRef: `pmc-${++this.n}`, instruction: 'Dial *715*1*123# and approve' };
  }
  async payout(_req: PayoutRequest): Promise<PayoutResult> {
    return { providerRef: `pyt-${++this.n}`, status: 'processing' };
  }
}

async function start() {
  const memDb = new MemoryAnbarrDatabase();
  const rail = new FakeRail();
  const { app, close } = await createServerApp({
    db: memDb.asAnbarrDatabase(),
    isProd: false,
    attachVite: false,
    disableWorker: true,
    mobileMoneyRail: rail,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return {
    memDb,
    rail,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    stop: async () => {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
      close();
    },
  };
}

async function register(baseUrl: string, handle: string, pin: string) {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: `Person ${handle}`,
      handle,
      email: `${handle}@example.com`,
      phone: '+23276555666',
      role: 'buyer',
      password: 'StrongPassword123!',
    }),
  });
  assert.equal(res.status, 201);
  const { token } = (await res.json()) as { token: string };
  const pinRes = await fetch(`${baseUrl}/api/auth/pin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ pin }),
  });
  assert.equal(pinRes.status, 200);
  return token;
}

async function sca(baseUrl: string, token: string, pin: string, action: string, target: string, amount: number) {
  const res = await fetch(`${baseUrl}/api/auth/sca-authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, target, amount, method: 'pin', pin }),
  });
  assert.equal(res.status, 200);
  return ((await res.json()) as { scaToken: string }).scaToken;
}

async function monimeCompleted(baseUrl: string, providerRef: string, amountMinor: number) {
  const t = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({
    apiVersion: 'caph.2025-08-23',
    event: { id: `wke-${Math.random().toString(36).slice(2)}`, name: 'payment_code.completed', timestamp: t },
    object: { id: providerRef, type: 'payment_code' },
    data: { id: providerRef, amount: { value: amountMinor, currency: 'SLE' } },
  });
  return fetch(`${baseUrl}/api/webhooks/monime`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'monime-signature': `t=${t},v1=${signMonimeBody(WEBHOOK_SECRET, t, body)}` },
    body,
  });
}

const json = (token?: string, extra: Record<string, string> = {}) => ({
  'Content-Type': 'application/json',
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  ...extra,
});

test('phone donations land once Monime confirms; withdrawals follow account limits; take-down freezes', async () => {
  const { memDb, rail, baseUrl, stop } = await start();
  try {
    const organiser = await register(baseUrl, 'organiser_fg', '4829');
    const created = await fetch(`${baseUrl}/api/fundraisers`, {
      method: 'POST',
      headers: json(organiser),
      body: JSON.stringify({ title: 'School fees for Aminata', story: 'Aminata needs help with her school fees this year in Bo.', goalAmount: 6000 }),
    });
    assert.equal(created.status, 201);
    const { campaign } = (await created.json()) as { campaign: { id: string; acceptingDonations: boolean } };
    assert.equal(campaign.acceptingDonations, true);

    // A signed-out visitor gives SLE 2,000 from an Orange Money phone.
    const donate = (key: string, body: Record<string, unknown>) =>
      fetch(`${baseUrl}/api/fundraisers/${campaign.id}/donate`, {
        method: 'POST',
        headers: json(undefined, { 'Idempotency-Key': key }),
        body: JSON.stringify(body),
      });
    const first = await donate('don-key-0001', { amount: 2000, phone: '076123456', donorName: 'Fatmata', message: 'Keep going!' });
    assert.equal(first.status, 202);
    const { movement } = (await first.json()) as { movement: { id: string; status: string; payerInstruction: string } };
    assert.equal(movement.status, 'processing');
    assert.match(movement.payerInstruction, /\*715\*/);

    // A retry with the same key does not ask the phone twice.
    const again = await donate('don-key-0001', { amount: 2000, phone: '076123456' });
    assert.equal(((await again.json()) as { movement: { id: string } }).movement.id, movement.id);
    assert.equal(rail.collections.length, 1);
    assert.equal(rail.collections[0].amountMinor, 200_000);

    // More than the standard single-payment limit from a phone is refused.
    assert.equal((await donate('don-key-0002', { amount: 3000, phone: '076123456' })).status, 400);

    // Nothing counts until Monime confirms.
    let detail = (await (await fetch(`${baseUrl}/api/fundraisers/${campaign.id}`)).json()) as {
      campaign: { raisedAmount: number; contributorCount: number };
      contributions: Array<{ donorName: string; message?: string }>;
    };
    assert.equal(detail.campaign.raisedAmount, 0);

    assert.equal((await monimeCompleted(baseUrl, 'pmc-1', 200_000)).status, 200);
    const status = (await (await fetch(`${baseUrl}/api/fundraisers/${campaign.id}/donations/${movement.id}`)).json()) as {
      movement: { status: string };
    };
    assert.equal(status.movement.status, 'completed');
    detail = (await (await fetch(`${baseUrl}/api/fundraisers/${campaign.id}`)).json()) as typeof detail;
    assert.equal(detail.campaign.raisedAmount, 2000);
    assert.equal(detail.campaign.contributorCount, 1);
    assert.equal(detail.contributions[0].donorName, 'Fatmata');
    assert.equal(detail.contributions[0].message, 'Keep going!');

    // The same webhook again changes nothing.
    await monimeCompleted(baseUrl, 'pmc-1', 200_000);
    const second = await donate('don-key-0003', { amount: 2000, phone: '030123456', isAnonymous: true, donorName: 'Hidden' });
    assert.equal(second.status, 202);
    await monimeCompleted(baseUrl, 'pmc-2', 200_000);
    detail = (await (await fetch(`${baseUrl}/api/fundraisers/${campaign.id}`)).json()) as typeof detail;
    assert.equal(detail.campaign.raisedAmount, 4000);
    assert.equal(detail.contributions.find((c) => c.donorName === 'Hidden'), undefined);

    // Withdraw to the organiser's wallet: standard limits apply until their ID is approved.
    const withdraw = async (amount: number, key: string) =>
      fetch(`${baseUrl}/api/fundraisers/${campaign.id}/withdraw`, {
        method: 'POST',
        headers: json(organiser, { 'Idempotency-Key': key }),
        body: JSON.stringify({
          amount,
          scaToken: await sca(baseUrl, organiser, '4829', 'withdraw', `fundraiser:${campaign.id.toLowerCase()}`, amount),
        }),
      });
    const tooMuch = await withdraw(3000, 'fnd-w-1');
    assert.equal(tooMuch.status, 403);
    assert.match(((await tooMuch.json()) as { error: string }).error, /ID approved/);
    assert.equal((await withdraw(2500, 'fnd-w-2')).status, 201);
    const rest = await withdraw(1500, 'fnd-w-3');
    assert.equal(rest.status, 201);
    const restJson = (await rest.json()) as { snapshot: { user: { balance: number } }; campaign: { availableBalance: number } };
    assert.equal(restJson.snapshot.user.balance, 4000);
    assert.equal(restJson.campaign.availableBalance, 0);
    // More than what is held is refused.
    assert.equal((await withdraw(1, 'fnd-w-4')).status, 400);

    // Someone reports it; the admin takes it down.
    const report = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}/report`, {
      method: 'POST',
      headers: json(),
      body: JSON.stringify({ reason: 'scam', details: 'I know this family, it is not real.' }),
    });
    assert.equal(report.status, 201);
    const admin = fundraiserAdmin(memDb.asAnbarrDatabase());
    const reported = await admin.list('reported');
    assert.equal(reported.length, 1);
    assert.equal(reported[0].reportCount, 1);
    assert.equal(await admin.setStatus(campaign.id, 'take_down', 'Reported and could not be confirmed'), true);

    assert.equal((await fetch(`${baseUrl}/api/fundraisers/${campaign.id}`)).status, 404);
    const own = (await (await fetch(`${baseUrl}/api/fundraisers/${campaign.id}`, { headers: json(organiser) })).json()) as {
      campaign: { status: string; takedownReason: string };
    };
    assert.equal(own.campaign.status, 'taken_down');
    assert.equal(own.campaign.takedownReason, 'Reported and could not be confirmed');
    assert.equal((await donate('don-key-0004', { amount: 10, phone: '076123456' })).status, 404);
    const resume = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}`, {
      method: 'PATCH',
      headers: json(organiser),
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(resume.status, 409);
  } finally {
    await stop();
  }
});

test('organiser photo, updates, and checks on what can be created', async () => {
  const { baseUrl, stop } = await start();
  try {
    const organiser = await register(baseUrl, 'photo_org', '4829');
    const bad = await fetch(`${baseUrl}/api/fundraisers`, {
      method: 'POST',
      headers: json(organiser),
      body: JSON.stringify({ title: 'Hi', story: 'short', goalAmount: 5 }),
    });
    assert.equal(bad.status, 400);
    const past = await fetch(`${baseUrl}/api/fundraisers`, {
      method: 'POST',
      headers: json(organiser),
      body: JSON.stringify({ title: 'Roof for the mosque', story: 'The rains took our roof; we need zinc and timber.', goalAmount: 900, endsAt: '2020-01-01' }),
    });
    assert.equal(past.status, 400);

    const created = await fetch(`${baseUrl}/api/fundraisers`, {
      method: 'POST',
      headers: json(organiser),
      body: JSON.stringify({ title: 'Roof for the mosque', story: 'The rains took our roof; we need zinc and timber.', goalAmount: 900, category: 'Faith' }),
    });
    const { campaign } = (await created.json()) as { campaign: { id: string; photoUrl: string | null; category: string } };
    assert.equal(campaign.photoUrl, null);
    assert.equal(campaign.category, 'Faith');

    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]);
    const notPhoto = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}/photo`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${organiser}` },
      body: Buffer.alloc(300, 65),
    });
    assert.equal(notPhoto.status, 400);
    const put = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}/photo`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${organiser}` },
      body: jpeg,
    });
    assert.equal(put.status, 200);
    const withPhoto = (await put.json()) as { campaign: { photoUrl: string } };
    assert.match(withPhoto.campaign.photoUrl, /\/photo\?v=1$/);
    const photo = await fetch(`${baseUrl}${withPhoto.campaign.photoUrl}`);
    assert.equal(photo.status, 200);
    assert.equal(photo.headers.get('content-type'), 'image/jpeg');
    assert.equal(Buffer.from(await photo.arrayBuffer()).length, jpeg.length);

    const update = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}/updates`, {
      method: 'POST',
      headers: json(organiser),
      body: JSON.stringify({ body: 'We bought the first 20 sheets of zinc. Thank you!' }),
    });
    assert.equal(update.status, 201);
    const detail = (await (await fetch(`${baseUrl}/api/fundraisers/${campaign.id}`)).json()) as {
      updates: Array<{ body: string }>;
      mobileMoney: boolean;
    };
    assert.equal(detail.updates[0].body, 'We bought the first 20 sheets of zinc. Thank you!');
    assert.equal(detail.mobileMoney, true);

    // Closing is final.
    const close = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}`, {
      method: 'PATCH',
      headers: json(organiser),
      body: JSON.stringify({ status: 'completed' }),
    });
    assert.equal(close.status, 200);
    const reopen = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}`, {
      method: 'PATCH',
      headers: json(organiser),
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(reopen.status, 409);
  } finally {
    await stop();
  }
});

test('share page head carries the fundraiser title, story and photo, escaped', () => {
  const template = fs.readFileSync('index.html', 'utf8');
  const f: StoredFundraiser = {
    id: 'FND-ABCD1234',
    organiserId: 'U-1',
    organiserName: 'Isatu',
    organiserHandle: 'isatu',
    title: 'Help "Mariama" <get> surgery',
    story: 'Mariama needs an operation at Connaught Hospital. Every Leone helps.',
    beneficiaryName: 'Mariama',
    location: 'Freetown',
    category: 'Medical',
    goalAmount: 10000,
    raisedAmount: 2500,
    balance: 2500,
    withdrawnAmount: 0,
    donationCount: 4,
    photoVersion: 2,
    status: 'active',
    reportCount: 0,
    createdAt: '2026-12-15T10:00:00Z',
    updatedAt: '2026-12-15T10:00:00Z',
  };
  const html = renderFundraiserHtml(template, f, 'https://anbarrpay.com');
  assert.match(html, /<title>Help &quot;Mariama&quot; &lt;get&gt; surgery \| Fundraiser on Anbarr Pay<\/title>/);
  assert.match(html, /<meta property="og:url" content="https:\/\/anbarrpay.com\/f\/FND-ABCD1234" \/>/);
  assert.match(html, /<meta property="og:image" content="https:\/\/anbarrpay.com\/api\/fundraisers\/FND-ABCD1234\/photo\?v=2" \/>/);
  assert.match(html, /<meta name="description" content="SLE 2,500 raised of SLE 10,000\. Mariama needs/);
  assert.match(html, /<link rel="canonical" href="https:\/\/anbarrpay.com\/f\/FND-ABCD1234" \/>/);
  assert.doesNotMatch(html, /<get>/);
  assert.doesNotMatch(html, /application\/ld\+json/);
  assert.doesNotMatch(html, /og:image:width/);

  const hidden = renderFundraiserHtml(template, { ...f, status: 'paused' }, 'https://anbarrpay.com');
  assert.match(hidden, /<meta name="robots" content="noindex" \/>/);
  assert.doesNotMatch(hidden, /Mariama/);
});

test('free fundraiser cash-out: off by default, and when on the organiser gets the full amount on their phone', async () => {
  const withdrawToPhone = async (baseUrl: string, token: string, id: string, amount: number, key: string) =>
    fetch(`${baseUrl}/api/fundraisers/${id}/withdraw`, {
      method: 'POST',
      headers: json(token, { 'Idempotency-Key': key }),
      body: JSON.stringify({
        amount,
        to: 'phone',
        phone: '076123456',
        scaToken: await sca(baseUrl, token, '4829', 'withdraw', `fundraiser:${id.toLowerCase()}`, amount),
      }),
    });
  const raise = async (baseUrl: string, handle: string, providerRef: string) => {
    const organiser = await register(baseUrl, handle, '4829');
    const created = await fetch(`${baseUrl}/api/fundraisers`, {
      method: 'POST',
      headers: json(organiser),
      body: JSON.stringify({ title: 'Clinic bills for Musa', story: 'Musa needs help paying the clinic in Makeni this month.', goalAmount: 5000 }),
    });
    const { campaign } = (await created.json()) as { campaign: { id: string } };
    const given = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}/donate`, {
      method: 'POST',
      headers: json(undefined, { 'Idempotency-Key': `don-${handle}` }),
      body: JSON.stringify({ amount: 2000, phone: '030123456' }),
    });
    assert.equal(given.status, 202);
    assert.equal((await monimeCompleted(baseUrl, providerRef, 200_000)).status, 200);
    return { organiser, id: campaign.id };
  };

  // Off by default: the page does not offer it and the server refuses it.
  delete process.env.FUNDRAISER_FREE_CASHOUT;
  const off = await start();
  try {
    const { organiser, id } = await raise(off.baseUrl, 'organiser_off', 'pmc-1');
    const page = (await (await fetch(`${off.baseUrl}/api/fundraisers/${id}`, { headers: json(organiser) })).json()) as { freeCashout: boolean };
    assert.equal(page.freeCashout, false);
    assert.equal((await withdrawToPhone(off.baseUrl, organiser, id, 1500, 'fco-off-1')).status, 409);
  } finally {
    await off.stop();
  }

  process.env.FUNDRAISER_FREE_CASHOUT = 'true';
  const on = await start();
  const payouts: PayoutRequest[] = [];
  const payout = on.rail.payout.bind(on.rail);
  on.rail.payout = async (req) => {
    payouts.push(req);
    return payout(req);
  };
  try {
    const { organiser, id } = await raise(on.baseUrl, 'organiser_on', 'pmc-1');
    const page = (await (await fetch(`${on.baseUrl}/api/fundraisers/${id}`, { headers: json(organiser) })).json()) as { freeCashout: boolean };
    assert.equal(page.freeCashout, true);
    // Visitors are not told about it.
    const visitor = (await (await fetch(`${on.baseUrl}/api/fundraisers/${id}`)).json()) as { freeCashout: boolean };
    assert.equal(visitor.freeCashout, false);

    const res = await withdrawToPhone(on.baseUrl, organiser, id, 1500, 'fco-on-1');
    assert.equal(res.status, 201);
    const body = (await res.json()) as {
      movement: { status: string; amount: number; fee: number };
      cashOutError: string | null;
      campaign: { availableBalance: number };
      snapshot: { user: { balance: number } };
    };
    assert.equal(body.cashOutError, null);
    assert.equal(body.movement.amount, 1500);
    assert.equal(body.movement.fee, 0);
    assert.equal(body.campaign.availableBalance, 500);
    // The wallet is back where it started: nothing was taken for a fee.
    assert.equal(body.snapshot.user.balance, 0);
    assert.equal(payouts.length, 1);
    assert.equal(payouts[0].amountMinor, 150_000);

    // A bad number is refused before any money moves.
    const bad = await fetch(`${on.baseUrl}/api/fundraisers/${id}/withdraw`, {
      method: 'POST',
      headers: json(organiser, { 'Idempotency-Key': 'fco-on-2' }),
      body: JSON.stringify({
        amount: 100,
        to: 'phone',
        phone: '12',
        scaToken: await sca(on.baseUrl, organiser, '4829', 'withdraw', `fundraiser:${id.toLowerCase()}`, 100),
      }),
    });
    assert.equal(bad.status, 400);
    const after = (await (await fetch(`${on.baseUrl}/api/fundraisers/${id}`, { headers: json(organiser) })).json()) as {
      campaign: { availableBalance: number };
    };
    assert.equal(after.campaign.availableBalance, 500);
  } finally {
    delete process.env.FUNDRAISER_FREE_CASHOUT;
    await on.stop();
  }
});
