import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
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

async function registerUser(
  baseUrl: string,
  opts: { name: string; handle: string; email: string; phone: string; pin: string },
) {
  const reg = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: opts.name,
      handle: opts.handle,
      email: opts.email,
      phone: opts.phone,
      role: 'buyer',
      password: 'StrongPassword123!',
    }),
  });
  assert.equal(reg.status, 201);
  const { token, snapshot } = (await reg.json()) as {
    token: string;
    snapshot: { user: { id: string; balance: number } };
  };

  const pinRes = await fetch(`${baseUrl}/api/auth/pin`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ pin: opts.pin }),
  });
  assert.equal(pinRes.status, 200);

  return { token, userId: snapshot.user.id };
}

async function authorizeSca(
  baseUrl: string,
  token: string,
  pin: string,
  action: 'transfer' | 'withdraw',
  target: string,
  amount: number,
) {
  const res = await fetch(`${baseUrl}/api/auth/sca-authorize`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      action,
      target,
      amount,
      method: 'pin',
      pin,
    }),
  });
  assert.equal(res.status, 200);
  const data = (await res.json()) as { scaToken: string };
  return data.scaToken;
}

test('GoFundMe-style fundraiser creation, pause/resume, ACID contributions, anonymity, and standard payout fees', async () => {
  const { baseUrl, stop } = await startTestApp();
  try {
    // 1. Fundraisers are listed on GET /api/fundraisers (only ones taking donations; none are made up)
    const initialListRes = await fetch(`${baseUrl}/api/fundraisers`);
    assert.equal(initialListRes.status, 200);
    const initialList = (await initialListRes.json()) as {
      campaigns: Array<{ id: string; status: string; category: string }>;
    };
    assert.ok(initialList.campaigns.every((c) => c.status === 'active'));

    // Removed charity endpoint returns 404
    const removedCharityRes = await fetch(`${baseUrl}/api/charities`);
    assert.equal(removedCharityRes.status, 404);

    // 2. Register Campaign Organizer & Supporter
    const organizer = await registerUser(baseUrl, {
      name: 'Kadiatu Bangura',
      handle: 'kadiatu_org',
      email: 'kadiatu@example.com',
      phone: '+23276111222',
      pin: '4829',
    });
    const supporter = await registerUser(baseUrl, {
      name: 'Sulaiman Conteh',
      handle: 'sulaiman_backer',
      email: 'sulaiman@example.com',
      phone: '+23276333444',
      pin: '7391',
    });

    // Fund supporter wallet with SLE 1,000
    const depRes = await fetch(`${baseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${supporter.token}`,
      },
      body: JSON.stringify({
        amount: 1000,
        channel: 'orange',
        note: 'Wallet top up',
      }),
    });
    assert.equal(depRes.status, 201);

    // 3. Organizer launches a fundraiser
    const createRes = await fetch(`${baseUrl}/api/fundraisers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
      },
      body: JSON.stringify({
        title: 'Emergency Hospital & Recovery Fund for Mama Adama',
        beneficiaryName: 'Adama Bangura',
        location: 'Kenema, Eastern Province',
        category: 'Medical',
        goalAmount: 2500,
        story: 'Raising emergency surgery and medication costs for Mama Adama at Kenema Government Hospital.',
      }),
    });
    assert.equal(createRes.status, 201);
    const { campaign } = (await createRes.json()) as {
      campaign: {
        id: string;
        status: string;
        raisedAmount: number;
        contributorCount: number;
        goalAmount: number;
      };
    };
    assert.equal(campaign.status, 'active');
    assert.equal(campaign.raisedAmount, 0);
    assert.equal(campaign.contributorCount, 0);
    assert.equal(campaign.goalAmount, 2500);

    // Non-organizer cannot edit/pause the campaign
    const unauthorizedPatch = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${supporter.token}`,
      },
      body: JSON.stringify({ status: 'paused' }),
    });
    assert.equal(unauthorizedPatch.status, 403);

    // 4. Organizer pauses campaign -> hidden from public & blocks contributions
    const pauseRes = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
      },
      body: JSON.stringify({ status: 'paused' }),
    });
    assert.equal(pauseRes.status, 200);

    const hiddenDetail = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}`);
    assert.equal(hiddenDetail.status, 404);

    const pausedSca = await authorizeSca(
      baseUrl,
      supporter.token,
      '7391',
      'transfer',
      campaign.id.toLowerCase(),
      150,
    );
    const blockedContribute = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}/contribute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${supporter.token}`,
        'Idempotency-Key': 'fnd-paused-1',
      },
      body: JSON.stringify({ amount: 150, message: 'Stay strong', scaToken: pausedSca }),
    });
    assert.equal(blockedContribute.status, 400);

    // 5. Organizer resumes campaign -> Supporter contributes SLE 250 + idempotent replay check
    const resumeRes = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
      },
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(resumeRes.status, 200);

    const contributeSca = await authorizeSca(
      baseUrl,
      supporter.token,
      '7391',
      'transfer',
      campaign.id.toLowerCase(),
      250,
    );
    const contribRes = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}/contribute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${supporter.token}`,
        'Idempotency-Key': 'fnd-contrib-1',
      },
      body: JSON.stringify({
        amount: 250,
        message: 'Wishing Mama Adama a speedy recovery!',
        isAnonymous: false,
        scaToken: contributeSca,
      }),
    });
    assert.equal(contribRes.status, 201);
    const contribJson = (await contribRes.json()) as {
      transaction: { amount: number; fee: number; type: string; balanceAfter: number };
      campaign: { raisedAmount: number; contributorCount: number };
      contribution: { donorName: string; donorHandle?: string; isAnonymous: boolean; amount: number };
      snapshot: { user: { balance: number } };
    };
    assert.equal(contribJson.transaction.type, 'fundraiser_contribution');
    assert.equal(contribJson.transaction.fee, 0);
    assert.equal(contribJson.transaction.amount, 250);
    assert.equal(contribJson.snapshot.user.balance, 750);
    assert.equal(contribJson.campaign.raisedAmount, 250);
    assert.equal(contribJson.campaign.contributorCount, 1);
    assert.equal(contribJson.contribution.donorName, 'Sulaiman Conteh');
    assert.equal(contribJson.contribution.donorHandle, '@sulaiman_backer');

    // Replay same Idempotency-Key -> no double charge
    const replayContrib = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}/contribute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${supporter.token}`,
        'Idempotency-Key': 'fnd-contrib-1',
      },
      body: JSON.stringify({
        amount: 250,
        message: 'Wishing Mama Adama a speedy recovery!',
        isAnonymous: false,
        scaToken: contributeSca,
      }),
    });
    assert.equal(replayContrib.status, 201);
    assert.equal(replayContrib.headers.get('idempotency-replayed'), 'true');

    // 6. Anonymous contribution masks donor name/handle in supporter feed
    const anonSca = await authorizeSca(
      baseUrl,
      supporter.token,
      '7391',
      'transfer',
      campaign.id.toLowerCase(),
      100,
    );
    const anonRes = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}/contribute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${supporter.token}`,
        'Idempotency-Key': 'fnd-contrib-anon',
      },
      body: JSON.stringify({
        amount: 100,
        message: 'Anonymous blessing',
        isAnonymous: true,
        scaToken: anonSca,
      }),
    });
    assert.equal(anonRes.status, 201);

    const detailRes = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}`);
    assert.equal(detailRes.status, 200);
    const detailJson = (await detailRes.json()) as {
      campaign: { raisedAmount: number; contributorCount: number };
      contributions: Array<{ donorName: string; donorHandle?: string; isAnonymous: boolean; amount: number }>;
    };
    assert.equal(detailJson.campaign.raisedAmount, 350);
    assert.equal(detailJson.campaign.contributorCount, 2);
    const anonEntry = detailJson.contributions.find((c) => c.isAnonymous);
    assert.ok(anonEntry);
    assert.equal(anonEntry.donorName, 'Anonymous');
    assert.equal(anonEntry.donorHandle, undefined);

    // 7. Organizer cannot contribute to own campaign
    const selfSca = await authorizeSca(
      baseUrl,
      organizer.token,
      '4829',
      'transfer',
      campaign.id.toLowerCase(),
      50,
    );
    const selfContrib = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}/contribute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
        'Idempotency-Key': 'fnd-self-1',
      },
      body: JSON.stringify({ amount: 50, scaToken: selfSca }),
    });
    assert.equal(selfContrib.status, 400);

    // 8. Donations are held on the fundraiser; the organiser moves SLE 350 into their wallet,
    //    then cashes out SLE 200 to Orange Money at the standard 1% fee (SLE 2.00).
    const payoutSca = await authorizeSca(
      baseUrl,
      organizer.token,
      '4829',
      'withdraw',
      `fundraiser:${campaign.id.toLowerCase()}`,
      350,
    );
    const payoutRes = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}/withdraw`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
        'Idempotency-Key': 'fnd-payout-1',
      },
      body: JSON.stringify({ amount: 350, scaToken: payoutSca }),
    });
    assert.equal(payoutRes.status, 201);
    const payoutJson = (await payoutRes.json()) as {
      transaction: { type: string; amount: number; fee: number; balanceAfter: number };
      campaign: { raisedAmount: number; availableBalance: number; withdrawnAmount: number };
      snapshot: { user: { balance: number } };
    };
    assert.equal(payoutJson.transaction.type, 'fundraiser_payout');
    assert.equal(payoutJson.transaction.fee, 0);
    assert.equal(payoutJson.snapshot.user.balance, 350);
    assert.equal(payoutJson.campaign.raisedAmount, 350);
    assert.equal(payoutJson.campaign.availableBalance, 0);
    assert.equal(payoutJson.campaign.withdrawnAmount, 350);

    const withdrawSca = await authorizeSca(
      baseUrl,
      organizer.token,
      '4829',
      'withdraw',
      '+23276111222',
      200,
    );
    const withdrawRes = await fetch(`${baseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
        'Idempotency-Key': 'fnd-org-withdraw-1',
      },
      body: JSON.stringify({
        amount: 200,
        channel: 'orange',
        destination: '+23276111222',
        scaToken: withdrawSca,
      }),
    });
    assert.equal(withdrawRes.status, 201);
    const withdrawJson = (await withdrawRes.json()) as {
      transaction: { fee: number; balanceAfter: number };
      snapshot: { user: { balance: number } };
    };
    assert.equal(withdrawJson.transaction.fee, 2);
    assert.equal(withdrawJson.transaction.balanceAfter, 148);
    assert.equal(withdrawJson.snapshot.user.balance, 148);

    // 9. Completing a fundraiser stops further contributions
    const completeRes = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
      },
      body: JSON.stringify({ status: 'completed' }),
    });
    assert.equal(completeRes.status, 200);

    const postCompleteSca = await authorizeSca(
      baseUrl,
      supporter.token,
      '7391',
      'transfer',
      campaign.id.toLowerCase(),
      25,
    );
    const postCompleteRes = await fetch(`${baseUrl}/api/fundraisers/${campaign.id}/contribute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${supporter.token}`,
        'Idempotency-Key': 'fnd-after-complete',
      },
      body: JSON.stringify({ amount: 25, scaToken: postCompleteSca }),
    });
    assert.equal(postCompleteRes.status, 400);
  } finally {
    await stop();
  }
});
