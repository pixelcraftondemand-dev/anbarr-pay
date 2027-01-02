import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { normalizeClientIp } from '../server/security';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

async function startTestServer() {
  const memDb = new MemoryAnbarrDatabase();
  const { app, close } = await createServerApp({
    db: memDb.asAnbarrDatabase(),
    isProd: false,
    attachVite: false,
    disableWorker: true,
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

test('normalizeClientIp normalizes IPv4-mapped IPv6, zones, and IPv6 /64 prefixes', () => {
  assert.equal(normalizeClientIp('::ffff:203.0.113.5'), '203.0.113.5');
  assert.equal(normalizeClientIp('203.0.113.5'), '203.0.113.5');
  assert.equal(normalizeClientIp('::1'), '::1');
  assert.equal(normalizeClientIp('[fe80::1%eth0]'), 'fe80:0000:0000:0000::/64');
  assert.equal(
    normalizeClientIp('2001:db8:abcd:0012::1'),
    normalizeClientIp('2001:db8:abcd:12:ffff:ffff:ffff:9999'),
  );
  assert.notEqual(
    normalizeClientIp('2001:db8:abcd:0012::1'),
    normalizeClientIp('2001:db8:abcd:0013::1'),
  );
});

test('IP rate limiter blocks enumeration on /api/auth/unlock-profile and resists spoofed leftmost XFF & trailing slashes', async () => {
  const srv = await startTestServer();
  try {
    const ipA = '203.0.113.10';
    for (let i = 0; i < 15; i += 1) {
      // Vary leftmost spoofed XFF hop + trailing slash; trusted proxy resolution must still pick ipA
      const path = i % 2 === 0 ? '/api/auth/unlock-profile' : '/api/auth/unlock-profile/';
      const res = await fetch(`${srv.baseUrl}${path}?identifier=probe${i}@example.com`, {
        headers: { 'X-Forwarded-For': `198.51.100.${i + 1}, ${ipA}` },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('ratelimit-limit'), '15');
      assert.equal(res.headers.get('ratelimit-remaining'), String(14 - i));
    }

    // 16th attempt from ipA must be throttled with 429 + Retry-After
    const blocked = await fetch(`${srv.baseUrl}/api/auth/unlock-profile?identifier=probe16@example.com`, {
      headers: { 'X-Forwarded-For': `198.51.100.99, ${ipA}` },
    });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get('ratelimit-remaining'), '0');
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
    const body = (await blocked.json()) as { error?: string };
    assert.match(body.error ?? '', /too many/i);

    // Distinct IP (even IPv4-mapped) has its own quota
    const otherIpRes = await fetch(`${srv.baseUrl}/api/auth/unlock-profile?identifier=other@example.com`, {
      headers: { 'X-Forwarded-For': '198.51.100.200' },
    });
    assert.equal(otherIpRes.status, 200);
    assert.equal(otherIpRes.headers.get('ratelimit-remaining'), '14');
  } finally {
    await srv.stop();
  }
});

test('IP rate limiter groups IPv6 /64 SLAAC rotations into one bucket', async () => {
  const srv = await startTestServer();
  try {
    for (let i = 1; i <= 15; i += 1) {
      const res = await fetch(`${srv.baseUrl}/api/auth/unlock-profile?identifier=v6_${i}@example.com`, {
        headers: { 'X-Forwarded-For': `2001:db8:cafe:0001::${i.toString(16)}` },
      });
      assert.equal(res.status, 200);
    }

    const blocked = await fetch(`${srv.baseUrl}/api/auth/unlock-profile?identifier=v6_16@example.com`, {
      headers: { 'X-Forwarded-For': '2001:db8:cafe:0001:dead:beef::42' },
    });
    assert.equal(blocked.status, 429);
  } finally {
    await srv.stop();
  }
});

test('IP rate limiter protects /api/auth/register from rapid creation & enumeration', async () => {
  const srv = await startTestServer();
  try {
    const clientIp = '203.0.113.44';
    for (let i = 0; i < 10; i += 1) {
      const res = await fetch(`${srv.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': clientIp,
        },
        body: JSON.stringify({
          name: `Test User ${i}`,
          handle: `user_${i}_test`,
          email: `user_${i}_test@example.com`,
          phone: `+2327600000${i}`,
          role: 'buyer',
          password: 'StrongPassword123!',
        }),
      });
      assert.equal(res.status, 201);
      assert.equal(res.headers.get('ratelimit-limit'), '10');
    }

    const blocked = await fetch(`${srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': clientIp,
      },
      body: JSON.stringify({
        name: 'Blocked User',
        handle: 'blocked_user_11',
        email: 'blocked11@example.com',
        phone: '+23276000000',
        role: 'buyer',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(blocked.status, 429);
  } finally {
    await srv.stop();
  }
});

test('IP rate limiter shares one bucket across parameterized lookup paths (/api/payment-requests/:code)', async () => {
  const srv = await startTestServer();
  try {
    const clientIp = '203.0.113.55';
    for (let i = 0; i < 30; i += 1) {
      const code = `PAY-${String(i).padStart(6, '0')}`;
      const res = await fetch(`${srv.baseUrl}/api/payment-requests/${code}`, {
        headers: { 'X-Forwarded-For': clientIp },
      });
      assert.equal(res.status, 404);
      assert.equal(res.headers.get('ratelimit-limit'), '30');
    }

    const blocked = await fetch(`${srv.baseUrl}/api/payment-requests/PAY-999999`, {
      headers: { 'X-Forwarded-For': clientIp },
    });
    assert.equal(blocked.status, 429);
  } finally {
    await srv.stop();
  }
});

test('IP rate limiter protects login, PIN login, OTP reset, and keeps /api/health accessible', async () => {
  const srv = await startTestServer();
  try {
    const otpIp = '203.0.113.71';
    for (let i = 0; i < 6; i += 1) {
      const res = await fetch(`${srv.baseUrl}/api/auth/pin-reset/request-otp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': otpIp,
        },
        body: JSON.stringify({ identifier: 'unknown@example.com', channel: 'email' }),
      });
      assert.equal(res.status, 401);
    }
    const otpBlocked = await fetch(`${srv.baseUrl}/api/auth/pin-reset/request-otp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': otpIp,
      },
      body: JSON.stringify({ identifier: 'unknown@example.com', channel: 'email' }),
    });
    assert.equal(otpBlocked.status, 429);

    const pinIp = '203.0.113.72';
    for (let i = 0; i < 20; i += 1) {
      const res = await fetch(`${srv.baseUrl}/api/auth/login-pin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': pinIp,
        },
        body: JSON.stringify({ identifier: '@nobody', pin: '1357' }),
      });
      assert.equal(res.status, 401);
    }
    const pinBlocked = await fetch(`${srv.baseUrl}/api/auth/login-pin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': pinIp,
      },
      body: JSON.stringify({ identifier: '@nobody', pin: '1357' }),
    });
    assert.equal(pinBlocked.status, 429);

    const loginIp = '203.0.113.73';
    for (let i = 0; i < 20; i += 1) {
      const res = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': loginIp,
        },
        body: JSON.stringify({ identifier: 'nobody@example.com', password: 'WrongPassword123!' }),
      });
      assert.equal(res.status, 401);
      assert.equal(res.headers.get('ratelimit-limit'), '20');
    }
    const loginBlocked = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': loginIp,
      },
      body: JSON.stringify({ identifier: 'nobody@example.com', password: 'WrongPassword123!' }),
    });
    assert.equal(loginBlocked.status, 429);

    const health = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('ratelimit-limit'), null);
  } finally {
    await srv.stop();
  }
});

test('one address cannot go through many accounts with a PIN or a fingerprint', async () => {
  const srv = await startTestServer();
  try {
    let n = 0;
    const ask = (path: string, body: unknown) =>
      fetch(`${srv.baseUrl}${path}`, {
        method: 'POST',
        // A made-up sign-in on every request must not count as another phone.
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.77', Authorization: `Bearer made-up-${(n += 1)}` },
        body: JSON.stringify(body),
      }).then((res) => res.status);
    for (let i = 0; i < 300; i += 1) {
      const status = i % 2 === 0
        ? await ask('/api/auth/biometric/login/options', { identifier: `person${i}@example.com` })
        : await ask('/api/auth/login-pin', { identifier: `person${i}@example.com`, pin: '4927' });
      assert.ok(status === 404 || status === 401, String(status));
    }
    assert.equal(await ask('/api/auth/biometric/login/options', { identifier: 'one.more@example.com' }), 429);
    assert.equal(await ask('/api/auth/login-pin', { identifier: 'one.more@example.com', pin: '4927' }), 429);
  } finally {
    await srv.stop();
  }
});
