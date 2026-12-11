import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

import type { VerifiedSupabaseIdentity } from '../src/lib/supabase-admin';

async function startTestServer(options?: {
  isProd?: boolean;
  verifySupabaseToken?: (accessToken: string) => Promise<VerifiedSupabaseIdentity | null>;
}) {
  const memDb = new MemoryAnbarrDatabase();
  const { app, close } = await createServerApp({
    db: memDb.asAnbarrDatabase(),
    isProd: options?.isProd ?? false,
    attachVite: false,
    disableWorker: true,
    verifySupabaseToken: options?.verifySupabaseToken,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral test port');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    stop: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      close();
    },
  };
}

test('Cash App email OTP onboarding: live handle check, 409 token rollback, and single-use OTP', async () => {
  const srv = await startTestServer();
  try {
    // Pre-create an existing user so we can test handle collisions
    const seedRes = await fetch(`${srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.10' },
      body: JSON.stringify({
        name: 'Existing Merchant',
        handle: 'salone_coffee',
        email: 'existing@salonecoffee.sl',
        phone: '+23276111222',
        role: 'merchant',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(seedRes.status, 201);

    // 1. Start OTP onboarding for a new email
    const startRes = await fetch(`${srv.baseUrl}/api/auth/otp/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.11' },
      body: JSON.stringify({ contact: 'Mariama@Example.com' }),
    });
    assert.equal(startRes.status, 200);
    const startBody = (await startRes.json()) as {
      ok: boolean;
      otpAvailable: boolean;
      channel: string;
      contact: string;
      sandboxCode?: string;
    };
    assert.equal(startBody.ok, true);
    assert.equal(startBody.otpAvailable, true);
    assert.equal(startBody.channel, 'email');
    assert.equal(startBody.contact, 'mariama@example.com');
    assert.match(startBody.sandboxCode ?? '', /^\d{6}$/);
    // Anti-enumeration: response must not expose whether account already exists
    assert.equal('existingUser' in startBody, false);

    // 2. Verify OTP -> returns new_user + signupToken
    const verifyRes = await fetch(`${srv.baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.11' },
      body: JSON.stringify({
        contact: 'mariama@example.com',
        code: startBody.sandboxCode,
      }),
    });
    assert.equal(verifyRes.status, 200);
    const verifyBody = (await verifyRes.json()) as {
      status: string;
      signupToken: string;
      channel: string;
      contact: string;
    };
    assert.equal(verifyBody.status, 'new_user');
    assert.equal(verifyBody.channel, 'email');
    assert.ok(verifyBody.signupToken.startsWith('onb_'));

    // Same OTP code must be single-use
    const replayOtp = await fetch(`${srv.baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.11' },
      body: JSON.stringify({
        contact: 'mariama@example.com',
        code: startBody.sandboxCode,
      }),
    });
    assert.equal(replayOtp.status, 400);

    // 3. Live @handle availability endpoint
    const takenCheck = await fetch(
      `${srv.baseUrl}/api/auth/handle-available?handle=@salone_coffee`,
      { headers: { 'X-Forwarded-For': '203.0.113.11' } },
    );
    assert.equal(takenCheck.status, 200);
    const takenBody = (await takenCheck.json()) as {
      available: boolean;
      suggestions: string[];
    };
    assert.equal(takenBody.available, false);
    assert.ok(takenBody.suggestions.length >= 1);

    const freeCheck = await fetch(
      `${srv.baseUrl}/api/auth/handle-available?handle=mariama_k`,
      { headers: { 'X-Forwarded-For': '203.0.113.11' } },
    );
    assert.equal(freeCheck.status, 200);
    const freeBody = (await freeCheck.json()) as { available: boolean };
    assert.equal(freeBody.available, true);

    // 4. Attempting onboarding completion with taken handle returns 409 AND preserves signupToken
    const conflictRes = await fetch(`${srv.baseUrl}/api/auth/onboarding/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.11' },
      body: JSON.stringify({
        signupToken: verifyBody.signupToken,
        name: 'Mariama Kamara',
        handle: 'salone_coffee',
        role: 'buyer',
      }),
    });
    assert.equal(conflictRes.status, 409);

    // Immediately retry with available handle using the SAME signupToken -> succeeds 201
    const completeRes = await fetch(`${srv.baseUrl}/api/auth/onboarding/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.11' },
      body: JSON.stringify({
        signupToken: verifyBody.signupToken,
        name: 'Mariama Kamara',
        handle: 'mariama_k',
        role: 'buyer',
      }),
    });
    assert.equal(completeRes.status, 201);
    const completeBody = (await completeRes.json()) as {
      token: string;
      snapshot: { user: { handle: string; email: string; hasPin: boolean; role: string } };
    };
    assert.ok(completeBody.token);
    assert.equal(completeBody.snapshot.user.handle, '@mariama_k');
    assert.equal(completeBody.snapshot.user.email, 'mariama@example.com');
    assert.equal(completeBody.snapshot.user.hasPin, false);
    assert.equal(completeBody.snapshot.user.role, 'buyer');
  } finally {
    await srv.stop();
  }
});

test('Phone OTP onboarding requires recovery email and signs returning phone users straight in', async () => {
  const srv = await startTestServer();
  try {
    // 1. Start OTP with formatted phone
    const start1 = await fetch(`${srv.baseUrl}/api/auth/otp/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.21' },
      body: JSON.stringify({ contact: '+232 76 555 888' }),
    });
    assert.equal(start1.status, 200);
    const body1 = (await start1.json()) as {
      channel: string;
      contact: string;
      sandboxCode: string;
    };
    assert.equal(body1.channel, 'phone');
    assert.equal(body1.contact, '+23276555888');

    const verify1 = await fetch(`${srv.baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.21' },
      body: JSON.stringify({ contact: body1.contact, code: body1.sandboxCode }),
    });
    assert.equal(verify1.status, 200);
    const vBody1 = (await verify1.json()) as { status: string; signupToken: string };
    assert.equal(vBody1.status, 'new_user');

    // Missing recovery email on phone onboarding returns 400 and rolls back signupToken
    const missingEmailRes = await fetch(`${srv.baseUrl}/api/auth/onboarding/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.21' },
      body: JSON.stringify({
        signupToken: vBody1.signupToken,
        name: 'Freetown Fresh',
        handle: 'freetown_fresh',
        role: 'merchant',
      }),
    });
    assert.equal(missingEmailRes.status, 400);

    // Retry with recovery email -> 201 created
    const completeRes = await fetch(`${srv.baseUrl}/api/auth/onboarding/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.21' },
      body: JSON.stringify({
        signupToken: vBody1.signupToken,
        name: 'Freetown Fresh',
        handle: 'freetown_fresh',
        role: 'merchant',
        email: 'hello@freetownfresh.sl',
      }),
    });
    assert.equal(completeRes.status, 201);
    const completeBody = (await completeRes.json()) as { token: string };

    // Set a 4-digit PIN, then verify phone-based unlock-profile and login-pin (used on Shared App URL when OTP webhook is inactive)
    const setPinRes = await fetch(`${srv.baseUrl}/api/auth/pin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${completeBody.token}`,
        'X-Forwarded-For': '203.0.113.21',
      },
      body: JSON.stringify({ pin: '4829' }),
    });
    assert.equal(setPinRes.status, 200);

    const unlockByPhone = await fetch(
      `${srv.baseUrl}/api/auth/unlock-profile?identifier=${encodeURIComponent('+232 76 555 888')}`,
      { headers: { 'X-Forwarded-For': '203.0.113.21' } },
    );
    assert.equal(unlockByPhone.status, 200);
    const unlockBody = (await unlockByPhone.json()) as {
      found: boolean;
      profile?: { handle: string };
    };
    assert.equal(unlockBody.found, true);
    assert.equal(unlockBody.profile?.handle, '@freetown_fresh');

    const pinLoginByPhone = await fetch(`${srv.baseUrl}/api/auth/login-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.21' },
      body: JSON.stringify({ identifier: '+232 76 555 888', pin: '4829' }),
    });
    assert.equal(pinLoginByPhone.status, 200);
    const pinLoginBody = (await pinLoginByPhone.json()) as {
      token: string;
      snapshot: { user: { handle: string } };
    };
    assert.ok(pinLoginBody.token);
    assert.equal(pinLoginBody.snapshot.user.handle, '@freetown_fresh');

    // 2. Returning phone user signs back in directly via OTP verify
    const start2 = await fetch(`${srv.baseUrl}/api/auth/otp/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.22' },
      body: JSON.stringify({ contact: '+232-76-555-888' }),
    });
    assert.equal(start2.status, 200);
    const body2 = (await start2.json()) as { contact: string; sandboxCode: string };

    const verify2 = await fetch(`${srv.baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.22' },
      body: JSON.stringify({ contact: body2.contact, code: body2.sandboxCode }),
    });
    assert.equal(verify2.status, 200);
    const vBody2 = (await verify2.json()) as {
      status: string;
      token: string;
      snapshot: { user: { handle: string; phone: string } };
    };
    assert.equal(vBody2.status, 'existing_user');
    assert.ok(vBody2.token);
    assert.equal(vBody2.snapshot.user.handle, '@freetown_fresh');
    assert.equal(vBody2.snapshot.user.phone, '+23276555888');
  } finally {
    await srv.stop();
  }
});

test('OTP verify locks out after 5 wrong guesses and production fallback never exposes sandbox codes', async () => {
  const devSrv = await startTestServer({ isProd: false });
  try {
    const startRes = await fetch(`${devSrv.baseUrl}/api/auth/otp/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.31' },
      body: JSON.stringify({ contact: 'bruteforce@example.com' }),
    });
    const { sandboxCode } = (await startRes.json()) as { sandboxCode: string };
    const wrongCode = sandboxCode === '000000' ? '111111' : '000000';

    for (let i = 0; i < 5; i += 1) {
      const bad = await fetch(`${devSrv.baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.31' },
        body: JSON.stringify({ contact: 'bruteforce@example.com', code: wrongCode }),
      });
      assert.equal(bad.status, 401);
    }

    // 6th attempt even with the real code must be rejected (429) and invalidate the OTP
    const locked = await fetch(`${devSrv.baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.31' },
      body: JSON.stringify({ contact: 'bruteforce@example.com', code: sandboxCode }),
    });
    assert.equal(locked.status, 429);
  } finally {
    await devSrv.stop();
  }

  const prevWebhook = process.env.OTP_DELIVERY_WEBHOOK_URL;
  delete process.env.OTP_DELIVERY_WEBHOOK_URL;
  const prodSrv = await startTestServer({ isProd: true });
  try {
    const prodRes = await fetch(`${prodSrv.baseUrl}/api/auth/otp/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.32' },
      body: JSON.stringify({ contact: 'produser@example.com' }),
    });
    assert.equal(prodRes.status, 200);
    const prodBody = (await prodRes.json()) as {
      ok: boolean;
      otpAvailable: boolean;
      fallbackToPassword: boolean;
      sandboxCode?: string;
    };
    assert.equal(prodBody.ok, false);
    assert.equal(prodBody.otpAvailable, false);
    assert.equal(prodBody.fallbackToPassword, true);
    assert.equal(prodBody.sandboxCode, undefined);
  } finally {
    await prodSrv.stop();
    if (prevWebhook !== undefined) {
      process.env.OTP_DELIVERY_WEBHOOK_URL = prevWebhook;
    }
  }
});

test('Supabase auth verifies access token, creates/links wallet user, and rejects invalid tokens', async () => {
  const unconfiguredSrv = await startTestServer();
  try {
    const cfgRes = await fetch(`${unconfiguredSrv.baseUrl}/api/auth/supabase-config`);
    assert.equal(cfgRes.status, 200);
    const cfgBody = (await cfgRes.json()) as { enabled: boolean; url: string; anonKey: string };
    assert.equal(cfgBody.enabled, false);

    const noCfgLogin = await fetch(`${unconfiguredSrv.baseUrl}/api/auth/supabase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.40' },
      body: JSON.stringify({ accessToken: 'fake-token' }),
    });
    assert.equal(noCfgLogin.status, 503);
  } finally {
    await unconfiguredSrv.stop();
  }

  const srv = await startTestServer({
    verifySupabaseToken: async (token) => {
      if (token === 'valid-supa-token-1') {
        return {
          uid: 'supa-uuid-1234',
          email: 'aminata@example.com',
          name: 'Aminata Sesay',
        };
      }
      return null;
    },
  });

  try {
    const missing = await fetch(`${srv.baseUrl}/api/auth/supabase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.41' },
      body: JSON.stringify({}),
    });
    assert.equal(missing.status, 401);

    const bad = await fetch(`${srv.baseUrl}/api/auth/supabase`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer invalid-token',
        'X-Forwarded-For': '203.0.113.41',
      },
      body: JSON.stringify({}),
    });
    assert.equal(bad.status, 401);

    const first = await fetch(`${srv.baseUrl}/api/auth/supabase`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-supa-token-1',
        'X-Forwarded-For': '203.0.113.41',
      },
      body: JSON.stringify({}),
    });
    assert.equal(first.status, 200);
    const firstBody = (await first.json()) as {
      token: string;
      snapshot: { user: { id: string; email: string; name: string } };
    };
    assert.ok(firstBody.token);
    assert.equal(firstBody.snapshot.user.email, 'aminata@example.com');
    assert.equal(firstBody.snapshot.user.name, 'Aminata Sesay');

    // Subsequent sign-in with the same Supabase user reuses the exact same wallet ID
    const second = await fetch(`${srv.baseUrl}/api/auth/supabase`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-supa-token-1',
        'X-Forwarded-For': '203.0.113.41',
      },
      body: JSON.stringify({}),
    });
    assert.equal(second.status, 200);
    const secondBody = (await second.json()) as {
      snapshot: { user: { id: string } };
    };
    assert.equal(secondBody.snapshot.user.id, firstBody.snapshot.user.id);
  } finally {
    await srv.stop();
  }
});
