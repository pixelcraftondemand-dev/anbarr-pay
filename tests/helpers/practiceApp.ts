import assert from 'node:assert/strict';
import http from 'node:http';
import { createServerApp, type AppServerOptions } from '../../server';
import type { AnbarrDatabase, StoredUser } from '../../server/db';
import { MonimeRail, signMonimeBody, type MonimeConfig } from '../../server/monime';
import { MemoryAnbarrDatabase } from './memoryStore';
import { createMonitorStore } from './monitorStore';

const PIN = '492716';
const SECRET = 'practice-app-webhook-secret-0123456789abcdef';

type Json = Record<string, any>;
export interface Person { id: string; handle: string; token: string; accountNumber: string }

/** A stand-in Monime: payment codes to dial, pages to pay on, payouts to phones and banks, and the bank list. */
async function standInMonime() {
  const codes = new Map<string, Json>();
  const pages = new Map<string, Json>();
  const payouts = new Map<string, Json>();
  const state = {
    codes,
    pages,
    payouts,
    /** What happens to the next payouts. */
    payoutStatus: 'completed' as 'completed' | 'processing' | 'failed',
    /** True when this key may not send, or the status of another refusal. */
    refusePayouts: false as boolean | number,
    /** What it answers when asked whether money may be sent out: 200 yes, 403 no, anything else unclear. */
    sendingAnswer: 200,
    /** How often it was asked to send money, refused or not. */
    sendsAsked: 0,
    /** When true it pays out as asked, and the answer gets lost on the way back. */
    loseAnswers: false,
    /** Everything it was asked: with which key, and from which port the request came. */
    calls: [] as Array<{ method: string; path: string; key: string; from: number }>,
    banks: [
      { providerId: 'slb001', name: 'Sierra Leone Commercial Bank', country: 'SL', status: { active: true }, featureSet: { payout: { canPayTo: true }, providerKycVerification: true } },
      { providerId: 'slb099', name: 'A bank that only takes money in', country: 'SL', status: { active: true }, featureSet: { payout: { canPayTo: false } } },
    ] as Json[],
    holders: { '003001234567': 'MARIAMA CONTEH' } as Record<string, string>,
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(String(req.url), 'http://monime');
      const send = (status: number, result: unknown, messages: string[] = []) => {
        res.statusCode = status;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ success: status < 300, messages, result }));
      };
      const last = decodeURIComponent(url.pathname.split('/').at(-1)!);
      state.calls.push({
        method: req.method!, path: url.pathname, key: String(req.headers.authorization).replace('Bearer ', ''), from: req.socket.remotePort!,
      });
      if (req.method === 'GET') {
        if (url.pathname === '/v1/banks') return send(200, state.banks);
        if (url.pathname === '/v1/payouts') return send(state.sendingAnswer, [], state.sendingAnswer === 200 ? [] : ['payouts:read is missing']);
        if (url.pathname.startsWith('/v1/provider-kyc/')) {
          const holderName = state.holders[url.searchParams.get('accountId') ?? ''];
          return holderName ? send(200, { account: { id: url.searchParams.get('accountId'), holderName } }) : send(404, null, ['not found']);
        }
        const found = codes.get(last) ?? pages.get(last) ?? payouts.get(last);
        return send(found ? 200 : 404, found ?? null);
      }
      const asked = JSON.parse(body || '{}');
      if (url.pathname === '/v1/payouts') {
        state.sendsAsked += 1;
        if (state.refusePayouts) return send(state.refusePayouts === true ? 403 : state.refusePayouts, null, ['Payouts are not allowed']);
        if (asked.destination?.phoneNumber === '+23276000999') return send(422, null, ['That number has no wallet']);
        // The same key twice is the same payout, as at Monime.
        const key = String(req.headers['idempotency-key']);
        const id = [...payouts.values()].find((p) => p.key === key)?.id ?? `pot-${payouts.size + 1}`;
        if (!payouts.has(id)) payouts.set(id, { id, key, status: state.payoutStatus, amount: asked.amount, destination: asked.destination, metadata: asked.metadata });
        if (state.loseAnswers) return req.socket.destroy();
        return send(200, payouts.get(id));
      }
      if (url.pathname === '/v1/checkout-sessions') {
        const page = `cos-${pages.size + 1}`;
        pages.set(page, { ...asked, id: page, status: 'pending', redirectUrl: `https://pay.example.com/${page}`, lineItems: { data: asked.lineItems } });
        return send(200, pages.get(page));
      }
      const id = `pmc-${codes.size + 1}`;
      codes.set(id, { id, status: 'pending', amount: asked.amount, ussdCode: '*715*1*77#' });
      return send(200, codes.get(id));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as { port: number };
  const railWith = (more: Partial<MonimeConfig> = {}) => new MonimeRail({
    baseUrl: `http://127.0.0.1:${port}`, apiVersion: 'caph.2025-08-23', accessToken: 'mon_test_practice', spaceId: 'spc-practice',
    webhookSecret: SECRET, codeDuration: '10m', timeoutMs: 5000, providerIds: { orange: 'm17', africell: 'm18' }, ...more,
  });
  return Object.assign(state, { rail: railWith(), railWith, stop: () => new Promise<void>((r) => server.close(() => r())) });
}

/**
 * The tests run on the in-memory store. To run them on a real Postgres engine instead, point
 * PRACTICE_DB at a module that exports `makeDb(): Promise<AnbarrDatabase>`.
 */
async function makeDb(): Promise<AnbarrDatabase> {
  if (!process.env.PRACTICE_DB) return new MemoryAnbarrDatabase().asAnbarrDatabase();
  return ((await import(process.env.PRACTICE_DB)) as { makeDb: () => Promise<AnbarrDatabase> }).makeDb();
}

interface PracticeOptions extends Omit<AppServerOptions, 'db' | 'mobileMoneyRail'> {
  noRail?: boolean;
  withConsole?: boolean;
  /** How this server talks to the stand-in Monime, where that differs from the usual. */
  monimeSettings?: Partial<MonimeConfig>;
  /** Another running app to share people, money and the stand-in Monime with, as two live servers do. */
  beside?: { db: AnbarrDatabase; monime: Awaited<ReturnType<typeof standInMonime>> };
}

/** A running Anbarr Pay for tests: made-up people, a stand-in mobile-money company, no real money. */
export async function startPracticeApp(options: PracticeOptions = {}) {
  process.env.MONIME_WEBHOOK_SECRET = SECRET;
  const { noRail, withConsole, monimeSettings, beside, ...serverOptions } = options;
  const monime = beside?.monime ?? (await standInMonime());
  const db = beside?.db ?? (await makeDb());
  const { app, close } = await createServerApp({
    isProd: false, attachVite: false, disableWorker: true, ...serverOptions, db,
    mobileMoneyRail: noRail ? null : monimeSettings ? monime.railWith(monimeSettings) : monime.rail,
    ...(withConsole ? { monitorStore: createMonitorStore() } : {}),
  });
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  let nth = 0;
  const call = async (method: string, path: string, who?: Pick<Person, 'token'> | null, body?: unknown, headers: Record<string, string> = {}) => {
    nth += 1;
    const res = await fetch(base + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': `192.0.2.${nth % 250}`,
        ...(method === 'GET' ? {} : { 'Idempotency-Key': `practice-key-${nth}` }),
        ...(who ? { Authorization: `Bearer ${who.token}` } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Json };
  };
  const get = (path: string, who?: Pick<Person, 'token'> | null) => call('GET', path, who);
  const post = (path: string, who: Pick<Person, 'token'> | null, body: unknown = {}, headers?: Record<string, string>) => call('POST', path, who, body, headers);

  const change = (who: Pick<Person, 'id'>, patch: Partial<StoredUser>) =>
    db.runInTransaction(async () => db.updateUser({ ...(await db.getUserById(who.id))!, ...patch }));

  const person = async (handle: string, more: { name?: string; phone?: string; balance?: number; role?: 'buyer' | 'merchant'; verified?: boolean } = {}): Promise<Person> => {
    const reg = await post('/api/auth/register', null, {
      name: more.name ?? `Person ${handle}`, handle, email: `${handle}@example.com`, phone: more.phone ?? '', role: more.role ?? 'buyer', password: 'GoodPassword1!',
    });
    assert.equal(reg.status, 201, JSON.stringify(reg.body));
    const who = { id: reg.body.snapshot.user.id, handle: `@${handle}`, token: reg.body.token, accountNumber: reg.body.snapshot.user.accountNumber } as Person;
    assert.equal((await post('/api/auth/pin', who, { pin: PIN })).status, 200);
    if (more.balance) await change(who, { balance: more.balance });
    if (more.verified) await change(who, { kycTier: 'verified', idReference: 'NIN-123456' });
    return who;
  };

  return {
    db, monime, call, get, post, person, change, base,
    /** The PIN step before money moves: a one-time confirmation for exactly this action. */
    confirm: async (who: Person, action: string, target: string, amount = 0): Promise<string> => {
      const res = await post('/api/auth/sca-authorize', who, { action, target, amount, method: 'pin', pin: PIN });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body.scaToken as string;
    },
    /** Makes this person the owner and opens the admin console with their PIN (start with `withConsole`). */
    console: async (who: Person) => {
      process.env.ADMIN_ACCOUNT_IDS = who.id;
      const opened = await post('/api/admin/unlock', who, { pin: PIN });
      assert.equal(opened.status, 200, JSON.stringify(opened.body));
      return (method: string, path: string, body?: unknown) => call(method, `/api/admin${path}`, who, body, { 'X-Console-Pass': opened.body.pass });
    },
    balance: async (who: Pick<Person, 'id'>) => (await db.getUserById(who.id))!.balance,
    /** A message from Monime. Payment pages say nothing about money in theirs. */
    webhook: async (name: string, objectId: string, amountMinor?: number) => {
      const t = String(Math.floor(Date.now() / 1000));
      const payload = JSON.stringify({
        apiVersion: 'caph.2025-08-23', event: { id: `wke-${(nth += 1)}`, name, timestamp: t },
        object: { id: objectId, type: name.split('.')[0] },
        data: { id: objectId, ...(amountMinor === undefined ? {} : { amount: { currency: 'SLE', value: amountMinor } }) },
      });
      const res = await fetch(`${base}/api/webhooks/monime`, {
        method: 'POST', body: payload,
        headers: { 'content-type': 'application/json', 'monime-signature': `t=${t},v1=${signMonimeBody(SECRET, t, payload)}` },
      });
      return (await res.json()) as Json;
    },
    stop: async () => {
      if (withConsole) delete process.env.ADMIN_ACCOUNT_IDS;
      await new Promise<void>((r) => server.close(() => r()));
      await monime.stop();
      close();
    },
  };
}

export type PracticeApp = Awaited<ReturnType<typeof startPracticeApp>>;
