import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import type { StoredUser } from '../server/db';
import {
  KYC_TIER_LIMITS,
  validateKycAndEnforceDailyLimit,
  validateUserKycStatus,
} from '../server/kyc';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

function makeUser(overrides: Partial<StoredUser> = {}): StoredUser {
  return {
    id: 'USR_KYC_1',
    name: 'Kadiatu Sesay',
    handle: 'kadiatu',
    email: 'kadiatu@example.com',
    phone: '+23276123456',
    role: 'buyer',
    kycTier: 'standard',
    passwordHash: 'hash',
    passwordSalt: 'salt',
    failedPinAttempts: 0,
    totalFailedPinAttempts: 0,
    pinLockoutTier: 0,
    biometricPreviewEnabled: false,
    biometricCredentials: [],
    balance: 20_000,
    reservedBalance: 0,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

test('validateUserKycStatus rejects invalid tiers, incomplete verified records, and insufficient tiers', () => {
  const stdOk = validateUserKycStatus(makeUser({ kycTier: 'standard' }));
  assert.equal(stdOk.ok, true);
  if (stdOk.ok) {
    assert.equal(stdOk.tier, 'standard');
    assert.equal(stdOk.policy.dailyOutflowMax, KYC_TIER_LIMITS.standard.dailyOutflowMax);
  }

  const invalidTier = validateUserKycStatus(
    makeUser({ kycTier: 'vip_unknown' as StoredUser['kycTier'] }),
  );
  assert.equal(invalidTier.ok, false);
  if (!invalidTier.ok) {
    assert.equal(invalidTier.code, 'INVALID_KYC_TIER');
    assert.equal(invalidTier.status, 403);
  }

  const incompleteVerified = validateUserKycStatus(
    makeUser({ kycTier: 'verified', idReference: undefined }),
  );
  assert.equal(incompleteVerified.ok, false);
  if (!incompleteVerified.ok) {
    assert.equal(incompleteVerified.code, 'INCOMPLETE_KYC_RECORD');
    assert.equal(incompleteVerified.status, 403);
  }

  const standardOnVerifiedOnly = validateUserKycStatus(makeUser({ kycTier: 'standard' }), {
    minimumTier: 'verified',
  });
  assert.equal(standardOnVerifiedOnly.ok, false);
  if (!standardOnVerifiedOnly.ok) {
    assert.equal(standardOnVerifiedOnly.code, 'KYC_TIER_INSUFFICIENT');
  }

  const verifiedOk = validateUserKycStatus(
    makeUser({ kycTier: 'verified', idReference: 'NIN-SL-882910' }),
    { minimumTier: 'verified' },
  );
  assert.equal(verifiedOk.ok, true);
});

test('validateKycAndEnforceDailyLimit resolves user from database and enforces per-tx & rolling 24h limits', async () => {
  const memDb = new MemoryAnbarrDatabase();
  const db = memDb.asAnbarrDatabase();

  const stdUser = makeUser({ id: 'USR_STD', kycTier: 'standard' });
  await db.insertUser(stdUser);

  // Per-transaction cap on standard tier (SLE 2,500)
  const overSingle = await validateKycAndEnforceDailyLimit(db, 'USR_STD', 2_600);
  assert.equal(overSingle.ok, false);
  if (!overSingle.ok) {
    assert.equal(overSingle.code, 'PER_TX_LIMIT_EXCEEDED');
    assert.equal(overSingle.status, 403);
  }

  // Record a debit today of SLE 2,500 and another of SLE 2,000 (total 4,500)
  const nowIso = new Date().toISOString();
  await db.insertTransaction({
    id: 'TXN_DAY_1',
    userId: 'USR_STD',
    type: 'transfer_out',
    status: 'completed',
    amount: 2_500,
    fee: 0,
    direction: 'debit',
    channel: 'anbarr',
    counterpartyName: 'Merchant A',
    note: 'tx 1',
    createdAt: nowIso,
    balanceAfter: 17_500,
  });
  await db.insertTransaction({
    id: 'TXN_DAY_2',
    userId: 'USR_STD',
    type: 'transfer_out',
    status: 'completed',
    amount: 2_000,
    fee: 0,
    direction: 'debit',
    channel: 'anbarr',
    counterpartyName: 'Merchant B',
    note: 'tx 2',
    createdAt: nowIso,
    balanceAfter: 15_500,
  });

  // SLE 500 fits exact remaining daily allowance (SLE 5,000 - 4,500)
  const exactFit = await validateKycAndEnforceDailyLimit(db, 'USR_STD', 500);
  assert.equal(exactFit.ok, true);
  if (exactFit.ok) {
    assert.equal(exactFit.remainingDailyLimit, 0);
  }

  // SLE 500.01 exceeds daily cap
  const overDaily = await validateKycAndEnforceDailyLimit(db, 'USR_STD', 500.01);
  assert.equal(overDaily.ok, false);
  if (!overDaily.ok) {
    assert.equal(overDaily.code, 'DAILY_LIMIT_EXCEEDED');
    assert.equal(overDaily.remainingDailyLimit, 500);
  }

  // Upgrading the persisted user record to verified raises daily limit to SLE 1,000,000
  await db.updateUserSecurityState({
    ...stdUser,
    kycTier: 'verified',
    idReference: 'NIN-99887766',
  });
  const afterUpgrade = await validateKycAndEnforceDailyLimit(db, 'USR_STD', 50_000);
  assert.equal(afterUpgrade.ok, true);
  if (afterUpgrade.ok) {
    assert.equal(afterUpgrade.tier, 'verified');
    assert.equal(afterUpgrade.dailyOutflowUsed, 4_500);
  }
});

test('POST /api/transfers enforces standard daily limit and unlocks higher limits after PATCH /api/me/kyc', async () => {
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
    const regSender = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Kyc Sender',
        handle: 'kyc_sender',
        email: 'kyc_sender@example.com',
        phone: '+23276111000',
        role: 'merchant',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(regSender.status, 201);
    const sender = (await regSender.json()) as { token: string };

    await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Kyc Receiver',
        handle: 'kyc_receiver',
        email: 'kyc_receiver@example.com',
        phone: '+23276222000',
        role: 'buyer',
        password: 'StrongPassword123!',
      }),
    });

    await fetch(`${baseUrl}/api/auth/pin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sender.token}`,
      },
      body: JSON.stringify({ pin: '4829' }),
    });

    await fetch(`${baseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sender.token}`,
      },
      body: JSON.stringify({ amount: 15_000, channel: 'bank', note: 'Seed balance' }),
    });

    const authorizeAndSend = async (amount: number) => {
      const scaRes = await fetch(`${baseUrl}/api/auth/sca-authorize`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sender.token}`,
        },
        body: JSON.stringify({
          action: 'transfer',
          target: '@kyc_receiver',
          amount,
          method: 'pin',
          pin: '4829',
        }),
      });
      const { scaToken } = (await scaRes.json()) as { scaToken: string };
      return fetch(`${baseUrl}/api/transfers`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sender.token}`,
        },
        body: JSON.stringify({
          amount,
          channel: 'anbarr',
          recipient: '@kyc_receiver',
          note: 'Tier check',
          useEscrow: false,
          scaToken,
        }),
      });
    };

    // Two transfers of 2,500 succeed (= 5,000 daily max for standard tier)
    assert.equal((await authorizeAndSend(2_500)).status, 201);
    assert.equal((await authorizeAndSend(2_500)).status, 201);

    // Third transfer within 24h fails with daily limit exceeded
    const thirdRes = await authorizeAndSend(100);
    assert.equal(thirdRes.status, 400);
    const thirdBody = (await thirdRes.json()) as { error: string };
    assert.match(thirdBody.error, /Daily limit of SLE 5,000 exceeded/i);

    // Complete KYC verification upgrade
    const kycRes = await fetch(`${baseUrl}/api/me/kyc`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sender.token}`,
      },
      body: JSON.stringify({ phone: '+23276111000', idReference: 'NIN-SL-554433' }),
    });
    assert.equal(kycRes.status, 200);

    // Previously blocked transfer now succeeds under verified tier
    assert.equal((await authorizeAndSend(3_500)).status, 201);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    close();
  }
});
