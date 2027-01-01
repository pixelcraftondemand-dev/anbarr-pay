import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createServerApp } from '../server';
import { MemoryAnbarrDatabase } from './helpers/memoryStore';
import { renderFundraiserHtml } from '../server/fundraiserShare';

/** GET /api/fundraisers/browse (the public list at /fundraisers) and the organiser's list switch. */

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

async function register(baseUrl: string, name: string, handle: string, phone: string) {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, handle, email: `${handle}@example.com`, phone, role: 'buyer', password: 'StrongPassword123!' }),
  });
  assert.equal(res.status, 201);
  const { token } = (await res.json()) as { token: string };
  return token;
}

type Card = Record<string, unknown> & { id: string; title: string; story: string; status: string };
type Page = { campaigns: Card[]; total: number; page: number; pageSize: number; hasMore: boolean; categories: string[] };

test('anyone can search listed fundraisers; organisers can leave theirs out', async () => {
  const { baseUrl, stop } = await startTestApp();
  const call = (path: string, init: RequestInit = {}, token?: string) =>
    fetch(`${baseUrl}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
  const browse = async (query = '') => {
    const res = await call(`/api/fundraisers/browse${query}`);
    assert.equal(res.status, 200);
    return (await res.json()) as Page;
  };
  const create = async (token: string, body: Record<string, unknown>) => {
    const res = await call('/api/fundraisers', { method: 'POST', body: JSON.stringify({ goalAmount: 5000, ...body }) }, token);
    assert.equal(res.status, 201);
    return ((await res.json()) as { campaign: Card }).campaign;
  };

  try {
    const kadiatu = await register(baseUrl, 'Kadiatu Bangura', 'kadiatu_dir', '+23276111201');
    const musa = await register(baseUrl, 'Musa Kamara', 'musa_dir', '+23276111202');

    const surgery = await create(kadiatu, {
      title: 'Surgery for Mama Adama',
      beneficiaryName: 'Adama Bangura',
      location: 'Kenema',
      category: 'Medical',
      story: 'Mama Adama needs an operation at Kenema Government Hospital. '.repeat(10),
    });
    assert.equal(surgery.listed, true, 'listed unless the organiser unticks it');
    const school = await create(musa, {
      title: 'School fees for the Kamara twins',
      location: 'Bo',
      category: 'Education',
      story: 'Two bright girls need their fees paid for the new school year.',
    });
    const privateOne = await create(kadiatu, {
      title: 'Family roof repair after the storm',
      location: 'Makeni',
      category: 'Emergency',
      story: 'Our roof fell in during the storm and we only want to share this with family.',
      listed: false,
    });
    assert.equal(privateOne.listed, false);
    const paused = await create(musa, {
      title: 'Community well for Lumley',
      location: 'Freetown',
      category: 'Community',
      story: 'A clean water well for the families on our street in Lumley.',
    });
    assert.equal((await call(`/api/fundraisers/${paused.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'paused' }) }, musa)).status, 200);
    const closed = await create(musa, {
      title: 'Funeral costs for Pa Sorie',
      location: 'Bo',
      category: 'Funeral',
      story: 'Helping the family give Pa Sorie a proper burial in Bo.',
    });
    assert.equal((await call(`/api/fundraisers/${closed.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'completed' }) }, musa)).status, 200);

    // No sign-in needed. Open, listed fundraisers only, newest first.
    const all = await browse();
    assert.deepEqual(new Set(all.campaigns.map((c) => c.id)), new Set([school.id, surgery.id]));
    assert.equal(all.total, 2);
    assert.equal(all.page, 1);
    assert.equal(all.hasMore, false);
    assert.ok(all.categories.includes('Medical'));

    // Nothing beyond the fundraiser's own public page, and the story is cut short.
    const card = all.campaigns.find((c) => c.id === surgery.id)!;
    for (const field of ['isOwner', 'availableBalance', 'withdrawnAmount', 'takedownReason', 'listed', 'organiserId', 'balance']) {
      assert.equal(field in card, false, `${field} must not be in the public list`);
    }
    assert.ok(card.story.length <= 180);
    assert.equal(card.sharePath, `/f/${surgery.id}`);

    // Even the organiser, signed in, sees the same public card in the list.
    const signedIn = (await (await call('/api/fundraisers/browse', {}, kadiatu)).json()) as Page;
    assert.equal('availableBalance' in signedIn.campaigns.find((c) => c.id === surgery.id)!, false);

    // Search words, town, category.
    assert.deepEqual((await browse('?q=kenema%20adama')).campaigns.map((c) => c.id), [surgery.id]);
    assert.deepEqual((await browse('?q=BO')).campaigns.map((c) => c.id), [school.id]);
    assert.deepEqual((await browse('?q=kadiatu')).campaigns.map((c) => c.id), [surgery.id]);
    assert.deepEqual((await browse('?category=Education')).campaigns.map((c) => c.id), [school.id]);
    assert.equal((await browse('?q=roof')).total, 0, 'unlisted fundraisers are not searchable');
    assert.equal((await browse('?q=lumley')).total, 0, 'paused fundraisers are hidden');

    // Closed ones only when asked for; paused and unlisted never.
    const withClosed = await browse('?show=all');
    assert.deepEqual(new Set(withClosed.campaigns.map((c) => c.id)), new Set([school.id, surgery.id, closed.id]));

    // The app's own list follows the same switch.
    const inApp = (await (await call('/api/fundraisers', {}, musa)).json()) as { campaigns: Card[] };
    assert.ok(!inApp.campaigns.some((c) => c.id === privateOne.id));
    const ownList = (await (await call('/api/fundraisers', {}, kadiatu)).json()) as { myCampaigns: Card[] };
    assert.ok(ownList.myCampaigns.some((c) => c.id === privateOne.id), 'organisers still see their own');

    // An unlisted fundraiser keeps its link.
    assert.equal((await call(`/api/fundraisers/${privateOne.id}`)).status, 200);

    // Only the organiser flips the switch, and only with a yes or no.
    assert.equal((await call(`/api/fundraisers/${privateOne.id}`, { method: 'PATCH', body: JSON.stringify({ listed: true }) }, musa)).status, 403);
    assert.equal((await call(`/api/fundraisers/${privateOne.id}`, { method: 'PATCH', body: JSON.stringify({ listed: 'yes' }) }, kadiatu)).status, 400);
    const shown = await call(`/api/fundraisers/${privateOne.id}`, { method: 'PATCH', body: JSON.stringify({ listed: true }) }, kadiatu);
    assert.equal(shown.status, 200);
    assert.equal(((await shown.json()) as { campaign: Card }).campaign.listed, true);
    assert.deepEqual((await browse('?q=roof')).campaigns.map((c) => c.id), [privateOne.id]);

    const hidden = await call(`/api/fundraisers/${surgery.id}`, { method: 'PATCH', body: JSON.stringify({ listed: false }) }, kadiatu);
    assert.equal(hidden.status, 200);
    assert.equal((await browse('?q=kenema')).total, 0);

    // Odd input is ignored rather than failing.
    assert.equal((await browse('?sort=random&category=Crypto&page=-1')).page, 1);
    assert.equal((await browse('?q=%25')).total, 0);
  } finally {
    await stop();
  }
});

test('an unlisted fundraiser page tells search engines not to list it', () => {
  const template = '<html><head><title>Anbarr Pay</title></head><body><div id="root"></div></body></html>';
  const base = {
    id: 'FND-ABCD1234',
    organiserId: 'USR-1',
    organiserName: 'Kadiatu',
    organiserHandle: 'kadiatu',
    title: 'Roof repair',
    story: 'Our roof fell in during the storm.',
    beneficiaryName: 'Kadiatu',
    location: 'Makeni',
    category: 'Emergency',
    goalAmount: 1000,
    raisedAmount: 0,
    balance: 0,
    withdrawnAmount: 0,
    donationCount: 0,
    photoVersion: 0,
    status: 'active' as const,
    reportCount: 0,
    createdAt: '2026-12-29T10:00:00Z',
    updatedAt: '2026-12-29T10:00:00Z',
  };
  assert.doesNotMatch(renderFundraiserHtml(template, { ...base, listed: true }, 'https://anbarrpay.com'), /noindex/);
  assert.match(renderFundraiserHtml(template, { ...base, listed: false }, 'https://anbarrpay.com'), /<meta name="robots" content="noindex" \/>/);
});
