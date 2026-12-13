import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';

test('a live app refuses to create or load cards while no card company is connected', async () => {
  const { app, close } = await createServerApp({
    db: new MemoryAnbarrDatabase().asAnbarrDatabase(), isProd: true, attachVite: false, disableWorker: true,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  try {
    for (const path of ['/api/cards', '/api/cards/CARD-1/fund']) {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      assert.equal(res.status, 403, path);
      assert.deepEqual(await res.json(), { error: 'Cards are coming soon.' });
    }
  } finally {
    server.close();
    await close();
  }
});
