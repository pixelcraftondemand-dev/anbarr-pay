import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

/**
 * No EDSA, NRA or GUMA company is connected. A live app must not take money for a bill it
 * cannot pay, and account replies must never be cached.
 */
test('a live app refuses bill payments and keeps account replies out of caches', async () => {
  const { app, close } = await createServerApp({
    db: new MemoryAnbarrDatabase().asAnbarrDatabase(), isProd: true, attachVite: false, disableWorker: true,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  try {
    const pay = await fetch(`http://127.0.0.1:${port}/api/meters/MTR-1/pay`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"amount":10}',
    });
    assert.equal(pay.status, 403);
    assert.match(((await pay.json()) as { error: string }).error, /coming soon/);

    const me = await fetch(`http://127.0.0.1:${port}/api/me`);
    assert.equal(me.status, 401);
    assert.equal(me.headers.get('cache-control'), 'no-store');

    const unlock = await fetch(`http://127.0.0.1:${port}/api/auth/unlock-profile?identifier=nobody@example.com`);
    assert.deepEqual(await unlock.json(), { found: false });
  } finally {
    server.close();
    await close();
  }
});
