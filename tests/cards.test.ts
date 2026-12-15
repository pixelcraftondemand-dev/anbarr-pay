import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import type { CardCatalogResponse, VirtualCard } from '../src/types';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

async function registerAndDeposit(baseUrl: string, handle: string, depositAmount: number) {
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: `${handle} User`,
      handle,
      email: `${handle}@example.com`,
      phone: '+23276100100',
      role: 'buyer',
      password: 'StrongPassword123!',
    }),
  });
  assert.equal(regRes.status, 201);
  const { token } = (await regRes.json()) as { token: string };

  if (depositAmount > 0) {
    const depRes = await fetch(`${baseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        amount: depositAmount,
        channel: 'bank',
        note: 'Seed test funds',
      }),
    });
    assert.equal(depRes.status, 201);
  }
  return token;
}

test('Virtual cards enforce SLE 60 wallet balance, SLE 50 min load, and max 1 SLE + 1 USD card', { skip: 'Not built yet: virtual cards need a card company' }, async () => {
  const memDb = new MemoryAnbarrDatabase();
  const { app, close } = await createServerApp({
    db: memDb.asAnbarrDatabase(),
    isProd: false,
    attachVite: false,
    disableWorker: true,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // User with only SLE 55 cannot order even a free virtual card (needs SLE 60)
    const tokenLow = await registerAndDeposit(baseUrl, 'lowbal_card', 55);
    const lowRes = await fetch(`${baseUrl}/api/cards`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenLow}`,
      },
      body: JSON.stringify({
        requestType: 'virtual',
        currency: 'SLE',
        initialLoadSle: 50,
      }),
    });
    assert.equal(lowRes.status, 400);
    const lowBody = (await lowRes.json()) as { error: string };
    assert.match(lowBody.error, /SLE 60/);

    // User with SLE 200 cannot order with initial load < SLE 50
    const tokenOk = await registerAndDeposit(baseUrl, 'virt_user', 200);
    const smallLoadRes = await fetch(`${baseUrl}/api/cards`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenOk}`,
      },
      body: JSON.stringify({
        requestType: 'virtual',
        currency: 'SLE',
        initialLoadSle: 40,
      }),
    });
    assert.equal(smallLoadRes.status, 400);
    const smallLoadBody = (await smallLoadRes.json()) as { error: string };
    assert.match(smallLoadBody.error, /at least SLE 50/);

    // Order 1st virtual card: SLE (load SLE 60 -> card has SLE 60, issuance fee = 0)
    const sleRes = await fetch(`${baseUrl}/api/cards`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenOk}`,
      },
      body: JSON.stringify({
        requestType: 'virtual',
        currency: 'SLE',
        initialLoadSle: 60,
      }),
    });
    assert.equal(sleRes.status, 201);
    const sleBody = (await sleRes.json()) as { card: VirtualCard; snapshot: { user: { balance: number } } };
    assert.equal(sleBody.card.cardKind, 'virtual');
    assert.equal(sleBody.card.currency, 'SLE');
    assert.equal(sleBody.card.balance, 60);
    assert.equal(sleBody.snapshot.user.balance, 140);

    // Duplicate SLE virtual card rejected (max 1 per currency)
    const dupSleRes = await fetch(`${baseUrl}/api/cards`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenOk}`,
      },
      body: JSON.stringify({
        requestType: 'virtual',
        currency: 'SLE',
        initialLoadSle: 50,
      }),
    });
    assert.equal(dupSleRes.status, 400);

    // Order 2nd virtual card: USD (load SLE 90 -> $4.00 USD at 22.5 SLE/USD)
    const usdRes = await fetch(`${baseUrl}/api/cards`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenOk}`,
      },
      body: JSON.stringify({
        requestType: 'virtual',
        currency: 'USD',
        initialLoadSle: 90,
      }),
    });
    assert.equal(usdRes.status, 201);
    const usdBody = (await usdRes.json()) as { card: VirtualCard; snapshot: { user: { balance: number } } };
    assert.equal(usdBody.card.currency, 'USD');
    assert.equal(usdBody.card.balance, 4);
    assert.equal(usdBody.snapshot.user.balance, 50);

    // Catalog reflects both owned
    const catRes = await fetch(`${baseUrl}/api/cards/catalog`, {
      headers: { Authorization: `Bearer ${tokenOk}` },
    });
    assert.equal(catRes.status, 200);
    const cat = (await catRes.json()) as CardCatalogResponse;
    assert.equal(cat.virtual.ownedCount, 2);
    assert.equal(cat.virtual.hasSle, true);
    assert.equal(cat.virtual.hasUsd, true);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    close();
  }
});

test('Physical tiers charge SLE 90 / SLE 150, enforce Black Card invitation gate + $6,000 save cap, and allow bank card linking', { skip: 'Not built yet: physical cards need a card company' }, async () => {
  const memDb = new MemoryAnbarrDatabase();
  const { app, close } = await createServerApp({
    db: memDb.asAnbarrDatabase(),
    isProd: false,
    attachVite: false,
    disableWorker: true,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const token = await registerAndDeposit(baseUrl, 'phys_user', 500);

    // Basic physical card costs SLE 90 with $3,000 limit
    const basicRes = await fetch(`${baseUrl}/api/cards`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        requestType: 'physical_tier',
        tier: 'basic',
        deliveryMethod: 'delivery',
        deliveryAddress: '18 Siaka Stevens St, Freetown',
      }),
    });
    assert.equal(basicRes.status, 201);
    const basicBody = (await basicRes.json()) as {
      card: VirtualCard;
      snapshot: { user: { balance: number } };
    };
    assert.equal(basicBody.card.tier, 'basic');
    assert.equal(basicBody.card.monthlyLimit, 3_000);
    assert.equal(basicBody.card.deliveryStatus, 'ordered');
    assert.equal(basicBody.card.allowAtm, true);
    assert.equal(basicBody.card.allowPos, true);
    assert.equal(basicBody.snapshot.user.balance, 410);

    // Activate physical card
    const actRes = await fetch(`${baseUrl}/api/cards/${basicBody.card.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ activate: true }),
    });
    assert.equal(actRes.status, 200);
    const actBody = (await actRes.json()) as { card: VirtualCard };
    assert.equal(actBody.card.deliveryStatus, 'active');

    // Platinum physical card costs SLE 150 with $4,000 limit
    const platRes = await fetch(`${baseUrl}/api/cards`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        requestType: 'physical_tier',
        tier: 'platinum',
        deliveryMethod: 'branch_pickup',
        deliveryAddress: 'Freetown — Siaka Stevens Flagship Branch',
      }),
    });
    assert.equal(platRes.status, 201);
    const platBody = (await platRes.json()) as {
      card: VirtualCard;
      snapshot: { user: { balance: number } };
    };
    assert.equal(platBody.card.tier, 'platinum');
    assert.equal(platBody.card.monthlyLimit, 4_000);
    assert.equal(platBody.snapshot.user.balance, 260);

    // Black Card rejected before KYC + financial status met
    const blackBlocked = await fetch(`${baseUrl}/api/cards`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        requestType: 'physical_tier',
        tier: 'black',
        deliveryMethod: 'delivery',
        deliveryAddress: '18 Siaka Stevens St, Freetown',
      }),
    });
    assert.equal(blackBlocked.status, 403);

    // Complete KYC Verified + reach financial standing (>= SLE 5,000 balance)
    const kycRes = await fetch(`${baseUrl}/api/me/kyc`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ phone: '+23276100100', idReference: 'NIN-SL-774411' }),
    });
    assert.equal(kycRes.status, 200);

    const topDep = await fetch(`${baseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ amount: 150_000, channel: 'bank', note: 'VIP funding' }),
    });
    assert.equal(topDep.status, 201);

    const catAfter = (await (
      await fetch(`${baseUrl}/api/cards/catalog`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as CardCatalogResponse;
    assert.equal(catAfter.blackInvitation.invited, true);

    // Now Black Card application succeeds ($7,000 limit, $6,000 max save cap)
    const blackRes = await fetch(`${baseUrl}/api/cards`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        requestType: 'physical_tier',
        tier: 'black',
        deliveryMethod: 'delivery',
        deliveryAddress: '18 Siaka Stevens St, Freetown',
      }),
    });
    assert.equal(blackRes.status, 201);
    const blackBody = (await blackRes.json()) as { card: VirtualCard };
    assert.equal(blackBody.card.tier, 'black');
    assert.equal(blackBody.card.monthlyLimit, 7_000);
    assert.equal(blackBody.card.maxBalance, 6_000);

    // Attempting to load over $6,000 USD (e.g. SLE 140,000 ≈ $6,222) fails cleanly
    const overCapFund = await fetch(`${baseUrl}/api/cards/${blackBody.card.id}/fund`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ amount: 140_000 }),
    });
    assert.equal(overCapFund.status, 400);
    const overCapBody = (await overCapFund.json()) as { error: string };
    assert.match(overCapBody.error, /\$6,000/);

    // Valid load up to $5,000 (SLE 112,500) succeeds
    const okFund = await fetch(`${baseUrl}/api/cards/${blackBody.card.id}/fund`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ amount: 112_500 }),
    });
    assert.equal(okFund.status, 200);
    const okFundBody = (await okFund.json()) as { card: VirtualCard };
    assert.equal(okFundBody.card.balance, 5_000);

    // Linking an already bank-issued physical card (valid Luhn VISA 4111111111111111) succeeds
    const linkRes = await fetch(`${baseUrl}/api/cards`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        requestType: 'physical_linked',
        issuingBank: 'Rokel Commercial Bank',
        cardNumber: '4111111111111111',
        expiry: '12/29',
        cvv: '411',
        currency: 'SLE',
      }),
    });
    assert.equal(linkRes.status, 201);
    const linkBody = (await linkRes.json()) as { card: VirtualCard };
    assert.equal(linkBody.card.tier, 'linked_bank');
    assert.equal(linkBody.card.last4, '1111');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    close();
  }
});
