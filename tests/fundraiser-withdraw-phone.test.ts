import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { RailRefusedError, type CollectionRequest, type MobileMoneyRail, type Network, type PayoutRequest, type PayoutResult } from '../server/monime';
import { phonePayout } from '../src/lib/fundraiserPayout';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

class FakeRail implements MobileMoneyRail {
  readonly name = 'fake';
  readonly live = false;
  payouts: PayoutRequest[] = [];
  refuse = false;
  networks(): Network[] {
    return ['orange'];
  }
  async collect(_req: CollectionRequest) {
    return { providerRef: 'pmc-1', instruction: 'Dial *715*1#' };
  }
  async payout(req: PayoutRequest): Promise<PayoutResult> {
    this.payouts.push(req);
    if (this.refuse) throw new RailRefusedError('refused');
    return { providerRef: `pyt-${this.payouts.length}`, status: 'processing' };
  }
}

const json = (token?: string, key?: string) => ({
  'Content-Type': 'application/json',
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  ...(key ? { 'Idempotency-Key': key } : {}),
});

interface Reply {
  error?: string;
  phoneError?: string;
  movement?: { status: string; amount: number; fee: number; failureReason: string | null };
  campaign: { id: string; availableBalance: number; withdrawnAmount: number };
  snapshot: { user: { balance: number } };
}

async function setUp(rail: FakeRail | null = new FakeRail()) {
  const db = new MemoryAnbarrDatabase().asAnbarrDatabase();
  const { app, close } = await createServerApp({ db, isProd: false, attachVite: false, disableWorker: true, mobileMoneyRail: rail });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = `http://127.0.0.1:${addr.port}`;

  const post = (path: string, body: unknown, token?: string, key?: string) =>
    fetch(`${base}${path}`, { method: 'POST', headers: json(token, key), body: JSON.stringify(body) });
  const register = async (handle: string, phone: string) => {
    const res = await post('/api/auth/register', {
      name: `Person ${handle}`, handle, email: `${handle}@example.com`, phone, role: 'buyer', password: 'StrongPassword123!',
    });
    const { token } = (await res.json()) as { token: string };
    assert.equal((await post('/api/auth/pin', { pin: '4829' }, token)).status, 200);
    return token;
  };
  const organiser = await register('fund_owner', '+23276555666');
  const created = await post('/api/fundraisers', { title: 'School fees for Aminata', story: 'Aminata needs help with her school fees this year in Bo.', goalAmount: 9000 }, organiser);
  const id = ((await created.json()) as { campaign: { id: string } }).campaign.id;
  const hold = async (amount: number) => {
    const f = (await db.getFundraiserById(id))!;
    Object.assign(f, { balance: amount, raisedAmount: amount });
    await db.updateFundraiser(f);
  };
  await hold(1000);

  const pin = async (token: string, target: string, amount: number) => {
    const res = await post('/api/auth/sca-authorize', { action: 'withdraw', target, amount, method: 'pin', pin: '4829' }, token);
    return ((await res.json()) as { scaToken: string }).scaToken;
  };
  let n = 0;
  const withdraw = async (amount: number, phone: string, opts: { approvedPhone?: string; token?: string; key?: string; scaToken?: string } = {}) => {
    const token = opts.token ?? organiser;
    const digits = (opts.approvedPhone ?? phone).replace(/\D/g, '');
    const scaToken = opts.scaToken ?? (await pin(token, `fundraiser:${id.toLowerCase()}:${digits}`, amount));
    const res = await post(`/api/fundraisers/${id}/withdraw`, { amount, phone, scaToken }, token, opts.key ?? `withdraw-key-${++n}`);
    return { status: res.status, body: (await res.json()) as Reply };
  };
  return {
    db, id, organiser, hold, pin, register, withdraw,
    held: async () => (await db.getFundraiserById(id))!.balance,
    wallet: async () => ((await (await fetch(`${base}/api/me`, { headers: json(organiser) })).json()) as Reply['snapshot']).user.balance,
    stop: async () => {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
      close();
    },
  };
}

test('the fee and what the phone receives always add up to what left the fundraiser', () => {
  assert.deepEqual(phonePayout(100), { received: 99.01, fee: 0.99 });
  assert.deepEqual(phonePayout(2500), { received: 2475.25, fee: 24.75 });
  for (let cents = 1; cents < 60_000; cents += 7) {
    const { received, fee } = phonePayout(cents / 100);
    assert.equal(Math.round(received * 100) + Math.round(fee * 100), cents);
    assert.ok(Math.abs(fee - received * 0.01) <= 0.0101, `fee for ${cents}`);
  }
});

test('the organiser sends fundraiser money straight to their phone, once', async () => {
  const rail = new FakeRail();
  const t = await setUp(rail);
  try {
    const { status, body } = await t.withdraw(100, '076 123 456', { key: 'same-key-0001' });
    assert.equal(status, 201);
    assert.equal(body.phoneError, undefined);
    assert.equal(body.movement?.status, 'processing');
    assert.equal(body.movement?.amount, 99.01);
    assert.equal(body.movement?.fee, 0.99);
    assert.equal(body.campaign.availableBalance, 900);
    assert.equal(body.campaign.withdrawnAmount, 100);
    assert.equal(body.snapshot.user.balance, 0);
    assert.equal(rail.payouts.length, 1);
    assert.equal(rail.payouts[0].amountMinor, 9901);
    assert.deepEqual(rail.payouts[0].to, { network: 'orange', phoneE164: '+23276123456' });
    // The same key never pays twice.
    const again = await t.withdraw(100, '076 123 456', { key: 'same-key-0001' });
    assert.equal(again.status, 422);
    assert.equal(rail.payouts.length, 1);
    assert.equal(await t.held(), 900);
  } finally {
    await t.stop();
  }
});

test('only the organiser can, and only to the number they approved', async () => {
  const rail = new FakeRail();
  const t = await setUp(rail);
  try {
    const stranger = await t.register('someone_else', '+23276555777');
    assert.equal((await t.withdraw(100, '076123456', { token: stranger })).status, 403);
    assert.equal((await t.withdraw(100, '076999999', { approvedPhone: '076123456' })).status, 403);
    // A PIN given for the wallet does not open the phone.
    const walletOnly = await t.pin(t.organiser, `fundraiser:${t.id.toLowerCase()}`, 100);
    assert.equal((await t.withdraw(100, '076123456', { scaToken: walletOnly })).status, 403);
    assert.equal(rail.payouts.length, 0);
    assert.equal(await t.held(), 1000);
  } finally {
    await t.stop();
  }
});

test('a number that cannot be paid, too much, or a rail that is off moves nothing', async () => {
  const rail = new FakeRail();
  const t = await setUp(rail);
  try {
    assert.equal((await t.withdraw(100, '12345')).status, 400);
    assert.equal((await t.withdraw(100, '030123456')).status, 409);
    assert.equal((await t.withdraw(1000.01, '076123456')).status, 400);
    await t.hold(9000);
    const overLimit = await t.withdraw(2600, '076123456');
    assert.equal(overLimit.status, 403);
    assert.equal(await t.held(), 9000);
    assert.equal(await t.wallet(), 0);
    assert.equal(rail.payouts.length, 0);
  } finally {
    await t.stop();
  }
  const off = await setUp(null);
  try {
    assert.equal((await off.withdraw(100, '076123456')).status, 503);
    assert.equal(await off.held(), 1000);
  } finally {
    await off.stop();
  }
});

test('if the network refuses, the whole amount is in the wallet, not lost', async () => {
  const rail = new FakeRail();
  rail.refuse = true;
  const t = await setUp(rail);
  try {
    const { status, body } = await t.withdraw(100, '076123456');
    assert.equal(status, 201);
    assert.equal(body.movement?.status, 'failed');
    assert.match(body.movement?.failureReason ?? '', /back in your wallet/);
    assert.equal(body.snapshot.user.balance, 100);
    assert.equal(await t.held(), 900);
  } finally {
    await t.stop();
  }
});

test('a fundraiser that was taken down pays nobody', async () => {
  const rail = new FakeRail();
  const t = await setUp(rail);
  try {
    const f = (await t.db.getFundraiserById(t.id))!;
    f.status = 'taken_down';
    await t.db.updateFundraiser(f);
    assert.equal((await t.withdraw(100, '076123456')).status, 409);
    assert.equal(rail.payouts.length, 0);
    assert.equal(await t.held(), 1000);
  } finally {
    await t.stop();
  }
});
