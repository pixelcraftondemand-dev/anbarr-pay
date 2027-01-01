import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { hashSha256 } from '../server/security';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';
import { createMonitorStore, userRow } from './helpers/monitorStore';

/**
 * Two settings a shop such as ABU needs, done in the app instead of in Vercel or the database:
 * the shop edits its key's allowed sites, and an admin turns payouts on for the shop.
 */

const PIN = '2846';
const SECRET = 'sk_anbarr_' + 's'.repeat(48);

async function start() {
  const store = createMonitorStore();
  const memDb = new MemoryAnbarrDatabase();
  const { app, close } = await createServerApp({
    db: memDb.asAnbarrDatabase(), monitorStore: store, attachVite: false, disableWorker: true,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const call = async (method: string, path: string, body?: unknown, token?: string, pass?: string) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(pass ? { 'X-Console-Pass': pass } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const signUp = async (handle: string, phone: string, role: 'buyer' | 'merchant') => {
    const res = await call('POST', '/api/auth/register', {
      name: `Test ${handle}`, handle, email: `${handle}@example.com`, phone, role, password: 'GoodPassword1',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const id = res.body.snapshot.user.id as string;
    store.insert('users', userRow(id, { handle, email: `${handle}@example.com`, role }));
    assert.equal((await call('POST', '/api/auth/pin', { pin: PIN }, res.body.token)).status, 200);
    return { id, token: res.body.token as string, handle };
  };
  return {
    memDb, store, call, signUp,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      close();
    },
  };
}

test('a shop edits its key\'s allowed sites, and its exact address then lets checkout show inside its page', async () => {
  const app = await start();
  try {
    const shop = await app.signUp('sites_shop', '076300001', 'merchant');
    const stranger = await app.signUp('sites_other', '076300002', 'buyer');
    await app.memDb.insertMerchantKey({
      id: 'KEY-SITES', ownerId: shop.id, label: 'Shop', publicKey: 'pk_anbarr_sites',
      secretKeyHash: hashSha256(SECRET), secretKeyPrefix: SECRET.slice(0, 16), webhookSecret: 'whsec_test',
      allowedOrigins: ['*'], webhookUrl: 'sandbox://inbox', active: true, createdAt: new Date().toISOString(),
    });
    const sca = async (token: string) =>
      (await app.call('POST', '/api/auth/sca-authorize', { action: 'key_manage', target: 'key-sites', amount: 0, method: 'pin', pin: PIN }, token))
        .body.scaToken as string;
    const embed = () => app.call('POST', '/api/v1/checkout/sessions', {
      amount: 25, title: 'Order 1', embedOrigin: 'https://www.shop.example',
    }, SECRET);

    // "*" alone is not enough to show checkout in a frame.
    assert.equal((await embed()).status, 400);

    // Someone else cannot change the key.
    const other = await app.call('PATCH', '/api/integrations/keys/KEY-SITES', { allowedOrigins: 'https://evil.example', scaToken: await sca(stranger.token) }, stranger.token);
    assert.equal(other.status, 404);

    // A typo is refused, with nothing changed.
    const bad = await app.call('PATCH', '/api/integrations/keys/KEY-SITES', { allowedOrigins: 'https://www.shop.example, http://shop.example', scaToken: await sca(shop.token) }, shop.token);
    assert.equal(bad.status, 400);
    assert.match(String(bad.body.error), /http:\/\/shop\.example/);

    // A trailing slash or path is reduced to the site's address.
    const saved = await app.call('PATCH', '/api/integrations/keys/KEY-SITES', { allowedOrigins: 'https://www.shop.example/checkout, *', scaToken: await sca(shop.token) }, shop.token);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.key.allowedOrigins, ['https://www.shop.example', '*']);

    // Without a fresh PIN check, no change.
    const noSca = await app.call('PATCH', '/api/integrations/keys/KEY-SITES', { allowedOrigins: 'https://x.example' }, shop.token);
    assert.equal(noSca.status, 403);

    const framed = await embed();
    assert.equal(framed.status, 201, JSON.stringify(framed.body));
    assert.match(String(framed.body.embedUrl), /\/embed\/checkout\//);
  } finally {
    await app.stop();
  }
});

test('an admin turns payouts on and off for a merchant in the console', async () => {
  const app = await start();
  const saved = { admins: process.env.ADMIN_ACCOUNT_IDS, allowed: process.env.MERCHANT_PAYOUTS_ALLOWED };
  try {
    const owner = await app.signUp('payout_owner', '076300011', 'buyer');
    const shop = await app.signUp('payout_shop', '076300012', 'merchant');
    process.env.ADMIN_ACCOUNT_IDS = owner.id;
    process.env.MERCHANT_PAYOUTS_ALLOWED = 'someone-else@example.com';
    await app.memDb.insertMerchantKey({
      id: 'KEY-PAYOUT', ownerId: shop.id, label: 'Shop', publicKey: 'pk_anbarr_payout',
      secretKeyHash: hashSha256(SECRET), secretKeyPrefix: SECRET.slice(0, 16), webhookSecret: 'whsec_test',
      allowedOrigins: [], webhookUrl: 'sandbox://inbox', active: true, createdAt: new Date().toISOString(),
    });
    const askLink = () => app.call('POST', '/api/v1/wallet-links', { account: '+23277700099' }, SECRET);

    assert.equal((await askLink()).status, 403, 'payouts are off until an admin turns them on');

    // The shop itself cannot reach the console.
    assert.equal((await app.call('POST', '/api/admin/payout-merchants', { account: '@payout_shop' }, shop.token)).status, 404);

    const pass = (await app.call('POST', '/api/admin/unlock', { pin: PIN }, owner.token)).body.pass as string;
    const admin = (method: string, path: string, body?: unknown) => app.call(method, `/api/admin${path}`, body, owner.token, pass);

    assert.equal((await admin('POST', '/payout-merchants', { account: '@nobody_here' })).status, 404);
    const added = await admin('POST', '/payout-merchants', { account: '@Payout_Shop' });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    assert.equal(added.body.id, shop.id);
    // Adding twice changes nothing.
    assert.equal((await admin('POST', '/payout-merchants', { account: 'payout_shop@example.com' })).status, 200);

    const list = await admin('GET', '/payout-merchants');
    assert.deepEqual(list.body.merchants.map((m: { handle: string }) => m.handle), ['payout_shop']);
    assert.deepEqual(list.body.fromSettings, ['someone-else@example.com']);

    assert.notEqual((await askLink()).status, 403, 'payouts are on');

    assert.equal((await admin('DELETE', `/payout-merchants/${shop.id}`)).body.removed, true);
    assert.equal((await askLink()).status, 403, 'payouts are off again');

    const log = (await admin('GET', '/log')).body.entries.map((e: { action: string }) => e.action);
    assert.ok(log.includes('payouts_turned_on') && log.includes('payouts_turned_off'));
  } finally {
    for (const [k, v] of [['ADMIN_ACCOUNT_IDS', saved.admins], ['MERCHANT_PAYOUTS_ALLOWED', saved.allowed]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await app.stop();
  }
});
