import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { validateStructuredKycSubmission } from '../server/kyc';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

async function startTestApp() {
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

  const stop = async () => {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    close();
  };

  return { baseUrl, stop };
}

test('validateStructuredKycSubmission enforces 18+ age, address, and document types', () => {
  const underage = validateStructuredKycSubmission({
    fullLegalName: 'Junior Koroma',
    dateOfBirth: '2012-05-14',
    addressLine: '12 Siaka Stevens Street',
    city: 'Freetown',
    documentType: 'nin',
    phone: '+23276123456',
    idReference: 'SL-NIN-123456',
  });
  assert.equal(underage.ok, false);
  if (!underage.ok) {
    assert.match(underage.error, /at least 18/i);
  }

  const valid = validateStructuredKycSubmission({
    fullLegalName: 'Aminata Bangura',
    dateOfBirth: '1994-03-21',
    nationality: 'Sierra Leone',
    addressLine: '24 Wilkinson Road',
    city: 'Freetown',
    documentType: 'passport',
    phone: '+23276889900',
    idReference: 'sl-pp-992014',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.documentType, 'passport');
    assert.equal(valid.idReference, 'SL-PP-992014');
    assert.equal(valid.idNumberMasked, 'SL-••••014');
  }
});

test('Structured KYC submission persists dossier, masks ID, and unlocks Verified Tier', { skip: 'Not built yet: ID checks now go through admin approval (see id-checks.test.ts)' }, async () => {
  const { baseUrl, stop } = await startTestApp();
  try {
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Aminata Bangura',
        handle: 'aminata_kyc',
        email: 'aminata_kyc@example.com',
        phone: '+23276889900',
        role: 'buyer',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(reg.status, 201);
    const { token } = (await reg.json()) as { token: string };

    // Reject underage KYC attempt
    const badKyc = await fetch(`${baseUrl}/api/me/kyc`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        fullLegalName: 'Aminata Bangura',
        dateOfBirth: '2015-01-01',
        addressLine: '24 Wilkinson Road',
        city: 'Freetown',
        documentType: 'nin',
        phone: '+23276889900',
        idReference: 'SL-NIN-445566',
      }),
    });
    assert.equal(badKyc.status, 400);

    // Valid structured KYC submission
    const okKyc = await fetch(`${baseUrl}/api/me/kyc`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        fullLegalName: 'Aminata Bangura',
        dateOfBirth: '1994-03-21',
        nationality: 'Sierra Leone',
        addressLine: '24 Wilkinson Road',
        city: 'Freetown',
        documentType: 'nin',
        phone: '+23276889900',
        idReference: 'SL-NIN-445566',
      }),
    });
    assert.equal(okKyc.status, 200);
    const okData = (await okKyc.json()) as {
      kycSubmission: { documentType: string; idNumberMasked: string; status: string };
      snapshot: { user: { kycTier: string; limits: { perTransactionMax: number } }; kycSubmission: { city: string } };
    };
    assert.equal(okData.kycSubmission.status, 'verified');
    assert.equal(okData.kycSubmission.documentType, 'nin');
    assert.equal(okData.kycSubmission.idNumberMasked, 'SL-••••566');
    assert.equal(okData.snapshot.user.kycTier, 'verified');
    assert.equal(okData.snapshot.user.limits.perTransactionMax, 250_000);
    assert.equal(okData.snapshot.kycSubmission.city, 'Freetown');

    const getKyc = await fetch(`${baseUrl}/api/me/kyc`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(getKyc.status, 200);
    const getBody = (await getKyc.json()) as { kycSubmission: { idNumberMasked: string } };
    assert.equal(getBody.kycSubmission.idNumberMasked, 'SL-••••566');
  } finally {
    await stop();
  }
});

test('Linked Bank Account lifecycle: link, micro-deposit verify, primary switch, deposit/withdraw rails, ownership isolation, and unlink', { skip: 'Not built yet: bank links need a bank partner' }, async () => {
  const { baseUrl, stop } = await startTestApp();
  try {
    const regA = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Ibrahim Koroma',
        handle: 'ibrahim_bank',
        email: 'ibrahim_bank@example.com',
        phone: '+23276100200',
        role: 'merchant',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(regA.status, 201);
    const userA = (await regA.json()) as { token: string };

    const regB = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Other User',
        handle: 'other_bank_user',
        email: 'other_bank@example.com',
        phone: '+23276999888',
        role: 'buyer',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(regB.status, 201);
    const userB = (await regB.json()) as { token: string };

    await fetch(`${baseUrl}/api/auth/pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({ pin: '4829' }),
    });

    // 1. Link bank #1 via micro_deposit (starts pending_verification)
    const link1 = await fetch(`${baseUrl}/api/bank-accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({
        bankCode: 'RCBL',
        bankName: 'Rokel Commercial Bank',
        accountHolderName: 'Ibrahim Koroma',
        accountNumber: '001482910421',
        accountType: 'checking',
        routingOrSwift: 'RCBKSLLF',
        verificationMode: 'micro_deposit',
      }),
    });
    assert.equal(link1.status, 201);
    const link1Body = (await link1.json()) as {
      bankAccount: { id: string; status: string; isPrimary: boolean; maskedAccountNumber: string };
      sandboxVerificationCode: string;
    };
    assert.equal(link1Body.bankAccount.status, 'pending_verification');
    assert.equal(link1Body.bankAccount.isPrimary, true);
    assert.equal(link1Body.bankAccount.maskedAccountNumber, '•••• 0421');
    assert.match(link1Body.sandboxVerificationCode, /^\d{6}$/);

    // Duplicate link rejected with 409
    const dupLink = await fetch(`${baseUrl}/api/bank-accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({
        bankCode: 'RCBL',
        bankName: 'Rokel Commercial Bank',
        accountHolderName: 'Ibrahim Koroma',
        accountNumber: '0014 8291 0421',
        accountType: 'checking',
      }),
    });
    assert.equal(dupLink.status, 409);

    // Deposit using unverified bank must fail
    const unverifiedDep = await fetch(`${baseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({
        amount: 500,
        channel: 'bank',
        linkedBankAccountId: link1Body.bankAccount.id,
        note: 'Should fail until verified',
      }),
    });
    assert.equal(unverifiedDep.status, 400);

    // Wrong code fails, valid code verifies
    const badVerify = await fetch(`${baseUrl}/api/bank-accounts/${link1Body.bankAccount.id}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({ code: '000000' }),
    });
    assert.equal(badVerify.status, 400);

    const goodVerify = await fetch(`${baseUrl}/api/bank-accounts/${link1Body.bankAccount.id}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({ code: link1Body.sandboxVerificationCode }),
    });
    assert.equal(goodVerify.status, 200);
    const verifiedBody = (await goodVerify.json()) as { bankAccount: { status: string } };
    assert.equal(verifiedBody.bankAccount.status, 'verified');

    // Cross-user isolation: User B cannot verify/primary/delete User A's bank account
    const crossDelete = await fetch(`${baseUrl}/api/bank-accounts/${link1Body.bankAccount.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userB.token}` },
    });
    assert.equal(crossDelete.status, 404);

    // 2. Deposit & withdraw via verified linked bank account
    const depOk = await fetch(`${baseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({
        amount: 2_000,
        channel: 'bank',
        linkedBankAccountId: link1Body.bankAccount.id,
        note: 'Rokel funding',
      }),
    });
    assert.equal(depOk.status, 201);
    const depBody = (await depOk.json()) as {
      transaction: { counterpartyName: string };
      snapshot: { user: { balance: number } };
    };
    assert.equal(depBody.transaction.counterpartyName, 'Rokel Commercial Bank (•••• 0421)');
    assert.equal(depBody.snapshot.user.balance, 2_000);

    const bankDest = 'Rokel Commercial Bank (•••• 0421)';
    const scaRes = await fetch(`${baseUrl}/api/auth/sca-authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({
        action: 'withdraw',
        target: bankDest.toLowerCase(),
        amount: 750,
        method: 'pin',
        pin: '4829',
      }),
    });
    const { scaToken } = (await scaRes.json()) as { scaToken: string };

    const withdrawOk = await fetch(`${baseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({
        amount: 750,
        channel: 'bank',
        destination: bankDest,
        linkedBankAccountId: link1Body.bankAccount.id,
        scaToken,
      }),
    });
    assert.equal(withdrawOk.status, 201);
    const withdrawBody = (await withdrawOk.json()) as {
      transaction: { counterpartyName: string };
      snapshot: { user: { balance: number } };
    };
    assert.equal(withdrawBody.transaction.counterpartyName, bankDest);
    assert.equal(withdrawBody.snapshot.user.balance, 1_250);

    // 3. Link second bank (instant), set as primary, unlink first
    const link2 = await fetch(`${baseUrl}/api/bank-accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({
        bankCode: 'ECOB',
        bankName: 'Ecobank Sierra Leone',
        accountHolderName: 'Ibrahim Koroma',
        accountNumber: '220099118833',
        accountType: 'business',
        verificationMode: 'instant',
      }),
    });
    assert.equal(link2.status, 201);
    const link2Body = (await link2.json()) as {
      bankAccount: { id: string; status: string; isPrimary: boolean };
    };
    assert.equal(link2Body.bankAccount.status, 'verified');
    assert.equal(link2Body.bankAccount.isPrimary, false);

    // Unlink primary bank #1 -> bank #2 is promoted to primary automatically
    const del1 = await fetch(`${baseUrl}/api/bank-accounts/${link1Body.bankAccount.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.equal(del1.status, 200);
    const del1Body = (await del1.json()) as {
      snapshot: { linkedBankAccounts: Array<{ id: string; isPrimary: boolean }> };
    };
    assert.equal(del1Body.snapshot.linkedBankAccounts.length, 1);
    assert.equal(del1Body.snapshot.linkedBankAccounts[0].id, link2Body.bankAccount.id);
    assert.equal(del1Body.snapshot.linkedBankAccounts[0].isPrimary, true);
  } finally {
    await stop();
  }
});

test('Mobile Top-Up debits wallet atomically for Orange, Airtel, and Tigo and generates recharge token', { skip: 'Not built yet: airtime needs a vendor partner' }, async () => {
  const { baseUrl, stop } = await startTestApp();
  try {
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Kadiatu Sesay',
        handle: 'kadiatu_topup',
        email: 'kadiatu_topup@example.com',
        phone: '+23276112233',
        role: 'buyer',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(reg.status, 201);
    const { token } = (await reg.json()) as { token: string };

    // Fund wallet first
    const dep = await fetch(`${baseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        amount: 500,
        channel: 'orange',
        note: 'Top-up float',
      }),
    });
    assert.equal(dep.status, 201);

    // Reject invalid carrier
    const badCarrier = await fetch(`${baseUrl}/api/topup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        carrier: 'UnknownTel',
        phoneNumber: '+23276112233',
        amount: 50,
      }),
    });
    assert.equal(badCarrier.status, 400);

    // Orange Airtime Top-Up
    const orangeRes = await fetch(`${baseUrl}/api/topup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        carrier: 'Orange',
        phoneNumber: '+23276112233',
        amount: 75,
        topupType: 'airtime',
      }),
    });
    assert.equal(orangeRes.status, 201);
    const orangeBody = (await orangeRes.json()) as {
      transaction: { counterpartyName: string; receiptToken?: string; balanceAfter: number };
      snapshot: { user: { balance: number } };
    };
    assert.equal(orangeBody.transaction.counterpartyName, 'Orange Airtime Top-Up');
    assert.ok(orangeBody.transaction.receiptToken);
    assert.equal(orangeBody.snapshot.user.balance, 425);

    // Airtel & Tigo Data/Airtime Top-Up
    const airtelRes = await fetch(`${baseUrl}/api/topup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        carrier: 'Airtel',
        phoneNumber: '+23278445566',
        amount: 100,
        topupType: 'data',
      }),
    });
    assert.equal(airtelRes.status, 201);
    const tigoRes = await fetch(`${baseUrl}/api/topup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        carrier: 'Tigo',
        phoneNumber: '+23277990011',
        amount: 25,
        topupType: 'airtime',
      }),
    });
    assert.equal(tigoRes.status, 201);
    const tigoBody = (await tigoRes.json()) as { snapshot: { user: { balance: number } } };
    assert.equal(tigoBody.snapshot.user.balance, 300);

    // Reject insufficient balance
    const overRes = await fetch(`${baseUrl}/api/topup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        carrier: 'Orange',
        phoneNumber: '+23276112233',
        amount: 999,
      }),
    });
    assert.equal(overRes.status, 400);
  } finally {
    await stop();
  }
});
