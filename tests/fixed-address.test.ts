import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import test, { type TestContext } from 'node:test';
import { readProxy, sendThrough, TunnelError } from '../server/fixedAddress';
import { MonimeRail, monimeConfigFromEnv } from '../server/monime';
import { startPracticeApp, type Person } from './helpers/practiceApp';

/**
 * Monime only lets a key send money from the internet addresses listed on it. Payouts, and nothing
 * else, go out through a proxy with fixed addresses (Fixie), with a key of their own.
 */

const LOGIN = { user: 'fixie', password: 'a-secret-login' };
const OUT_KEY = 'mon_test_only_for_sending';
const MAIN_KEY = 'mon_test_practice';
type App = Awaited<ReturnType<typeof startPracticeApp>>;

/** A stand-in Fixie. `answer` is what it says to somebody who wants a tunnel. */
async function standInFixie(t: TestContext) {
  const state = { answer: 200, tunnels: [] as string[], ports: new Set<number>(), open: 0, passed: Buffer.alloc(0) };
  const server = http.createServer().on('connect', (req, client: net.Socket) => {
    const login = Buffer.from(String(req.headers['proxy-authorization']).replace('Basic ', ''), 'base64').toString();
    const status = login === `${LOGIN.user}:${LOGIN.password}` ? state.answer : 407;
    client.on('error', () => {});
    if (status !== 200) return client.end(`HTTP/1.1 ${status} No\r\n\r\n`);
    state.tunnels.push(String(req.url));
    state.open += 1;
    client.on('close', () => (state.open -= 1));
    client.on('data', (bytes) => (state.passed = Buffer.concat([state.passed, bytes])));
    // Names that do not exist go nowhere: the test looks at what was sent to them.
    const [host, port] = String(req.url).split(':');
    if (host !== '127.0.0.1') return client.write('HTTP/1.1 200 OK\r\n\r\n', () => setTimeout(() => client.destroy(), 200));
    const onward = net.connect(Number(port), host, () => {
      state.ports.add(onward.localPort!);
      client.write('HTTP/1.1 200 OK\r\n\r\n');
      client.pipe(onward).pipe(client);
    });
    onward.on('error', () => client.destroy());
    client.on('close', () => onward.destroy());
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const stop = () => new Promise<void>((done) => (server.close(() => done()), server.closeAllConnections()));
  t.after(stop);
  const url = (password = LOGIN.password) => readProxy(`http://${LOGIN.user}:${password}@127.0.0.1:${(server.address() as net.AddressInfo).port}`)!;
  return Object.assign(state, { url, stop, address: url() });
}

async function start(t: TestContext, options: Parameters<typeof startPracticeApp>[0] = {}) {
  const fixie = await standInFixie(t);
  const app = await startPracticeApp({ monimeSettings: { payoutToken: OUT_KEY, payoutProxy: fixie.address }, ...options });
  t.after(() => app.stop());
  return { app, fixie };
}

const isOpen = async (app: App, who: Person) => (await app.get('/api/me', who)).body.open.sendOut;
const cashOut = async (app: App, who: Person, amount: number, phone = '076111222') =>
  app.post('/api/wallet/withdraw', who, {
    channel: 'orange', destination: phone, amount, scaToken: await app.confirm(who, 'withdraw', phone, amount),
  });

test('money goes out by the fixed address with its own key, and nothing else does', async (t) => {
  const { app, fixie } = await start(t);
  app.monime.payoutStatus = 'processing';
  const aminata = await app.person('aminata_sesay', { balance: 500 });
  await app.post('/api/wallet/deposit', aminata, { amount: 20, channel: 'orange', phone: '076111222' });
  await app.get('/api/wallet/banks', aminata);
  await app.post('/api/wallet/payee-name', aminata, { channel: 'orange', account: '076111222' });
  const out = await cashOut(app, aminata, 50);
  assert.equal(out.status, 202, JSON.stringify(out.body));
  await app.db.touchRailMovement(out.body.movement.id, new Date(Date.now() - 30_000).toISOString());
  await app.get(`/api/wallet/movements/${out.body.movement.id}`, aminata);

  const went = app.monime.calls.map((c) => ({ what: `${c.method} ${c.path}`, key: c.key, fixed: fixie.ports.has(c.from) }));
  const payouts = went.filter((c) => c.what.includes('/v1/payouts'));
  assert.deepEqual([...new Set(payouts.map((c) => c.what))], ['GET /v1/payouts', 'POST /v1/payouts', 'GET /v1/payouts/pot-1']);
  assert.ok(payouts.every((c) => c.key === OUT_KEY && c.fixed), JSON.stringify(payouts));
  const rest = went.filter((c) => !payouts.includes(c));
  assert.ok(rest.length >= 3 && rest.every((c) => c.key === MAIN_KEY && !c.fixed), JSON.stringify(rest));
  assert.equal(fixie.tunnels.length, 3, 'one counted request each');

  assert.deepEqual(app.monime.payouts.get('pot-1')!.amount, { currency: 'SLE', value: 5000 });
  await new Promise((done) => setTimeout(done, 50));
  assert.equal(fixie.open, 0, 'no connection is left open');
});

test('when Fixie does not let us through, nobody loses money and the owner reads why', async (t) => {
  const { app, fixie } = await start(t, { withConsole: true });
  const aminata = await app.person('aminata_sesay', { balance: 500 });
  const desk = await app.console(await app.person('the_owner', { name: 'Fatu' }));
  assert.equal(await isOpen(app, aminata), true);

  fixie.answer = 402;
  const out = await cashOut(app, aminata, 50);
  assert.equal(out.body.movement.status, 'failed', JSON.stringify(out.body));
  assert.match(out.body.movement.failureReason, /not open yet\. Your money is back in your wallet\./);
  assert.equal(await app.balance(aminata), 500);
  assert.equal(app.monime.sendsAsked, 0);
  assert.equal(await isOpen(app, aminata), false, 'the next person hears it before their PIN');

  const alerts = (await desk('GET', '/alerts')).body.alerts as Array<{ detail: string; advice: string; severity: string }>;
  const alert = alerts.find((a) => /Fixie did not let us through \(HTTP 402\)/.test(a.detail));
  assert.equal(alert?.severity, 'high', JSON.stringify(alerts));
  assert.match(alert!.advice, /If the reason above names Fixie, look at your plan there first/);

  fixie.answer = 200;
  await desk('POST', '/check-now');
  assert.equal((await cashOut(app, aminata, 50)).status, 202);
});

test('when Fixie is not there at all, the money is back at once and sending stays open', async (t) => {
  const { app, fixie } = await start(t, { withConsole: true });
  const aminata = await app.person('aminata_sesay', { balance: 500 });
  const desk = await app.console(await app.person('the_owner', { name: 'Fatu' }));
  assert.equal(await isOpen(app, aminata), true);
  await fixie.stop();
  const out = await cashOut(app, aminata, 50);
  assert.equal(out.body.movement.status, 'failed', JSON.stringify(out.body));
  assert.equal(out.body.movement.failureReason, 'We could not reach the network just now. Your money is back in your wallet.');
  assert.equal(await app.balance(aminata), 500);
  assert.equal(app.monime.sendsAsked, 0);
  assert.equal(await isOpen(app, aminata), true, 'a short fault closes nothing');
  const [alert] = (await desk('GET', '/alerts')).body.alerts;
  assert.match(alert.detail, /back to the wallet it came from\. Monime could not be reached through Fixie\./);
  assert.equal(alert.severity, 'medium', 'kept for the owner, without an email');
});

test('an answer that gets lost after the money went out never gives it back, and never pays twice', async (t) => {
  const { app } = await start(t);
  const aminata = await app.person('aminata_sesay', { balance: 500 });
  app.monime.loseAnswers = true;
  const out = await cashOut(app, aminata, 50);
  assert.equal(out.body.movement.status, 'processing', JSON.stringify(out.body));
  assert.equal(await app.balance(aminata), 449.5, 'not given back: it may have arrived');

  app.monime.loseAnswers = false;
  process.env.CRON_SECRET = 'practice-cron-secret-0123456789';
  t.after(() => delete process.env.CRON_SECRET);
  await app.db.touchRailMovement(out.body.movement.id, new Date(Date.now() - 60_000).toISOString());
  const jobs = await app.call('POST', '/api/internal/frequent-sweep', null, {}, { Authorization: `Bearer ${process.env.CRON_SECRET}` });
  assert.equal(jobs.body.resent, 1, JSON.stringify(jobs.body));
  assert.equal((await app.db.getRailMovement(out.body.movement.id))!.status, 'completed');
  assert.equal(app.monime.sendsAsked, 2);
  assert.equal(app.monime.payouts.size, 1, 'paid once');
  assert.equal(await app.balance(aminata), 449.5);

  // The connection check says what is set up, and shows none of it.
  const check = await app.call('GET', '/api/internal/rail-status', null, undefined, { Authorization: `Bearer ${process.env.CRON_SECRET}` });
  assert.deepEqual(check.body.sending, { open: true, said: '' });
  assert.deepEqual(check.body.rail.moneyOut, { ownKey: true, fixedAddress: true });
  assert.doesNotMatch(JSON.stringify(check.body), new RegExp([OUT_KEY, MAIN_KEY, LOGIN.password].join('|')));
});

test('a refund that never got through waits for the next run instead of failing', async (t) => {
  const { app, fixie } = await start(t);
  const shop = await app.person('kadi_shop', { role: 'merchant' });
  const at = new Date(Date.now() - 60_000).toISOString();
  fixie.answer = 503;
  await app.db.insertRailMovement({
    id: 'RPO-1', kind: 'refund_payout', userId: shop.id, network: 'orange', phone: '+23276111222', amount: 30, fee: 0,
    status: 'processing', idempotencyKey: 'refund:1', attempt: 1, createdAt: at, updatedAt: at,
  });
  process.env.CRON_SECRET = 'practice-cron-secret-0123456789';
  t.after(() => delete process.env.CRON_SECRET);
  const run = () => app.call('POST', '/api/internal/frequent-sweep', null, {}, { Authorization: `Bearer ${process.env.CRON_SECRET}` });
  await run();
  assert.equal((await app.db.getRailMovement('RPO-1'))!.status, 'processing');
  fixie.answer = 200;
  await app.db.touchRailMovement('RPO-1', at);
  await run();
  assert.equal((await app.db.getRailMovement('RPO-1'))!.status, 'completed');
  assert.equal(app.monime.payouts.size, 1);
});

test('inside the tunnel everything is encrypted, and a tunnel that fails is always told apart', async (t) => {
  const fixie = await standInFixie(t);
  const ask = (url: string, proxy = fixie.address) =>
    sendThrough(proxy)(url, { method: 'POST', headers: { Authorization: `Bearer ${OUT_KEY}` }, body: '{"amount":5000}', signal: AbortSignal.timeout(2000) });

  await assert.rejects(ask('https://api.monime.example/v1/payouts'), TunnelError);
  assert.deepEqual(fixie.tunnels, ['api.monime.example:443']);
  assert.equal(fixie.passed[0], 22, 'the first thing sent is a TLS hello');
  assert.ok(fixie.passed.includes('api.monime.example'));
  assert.ok(!fixie.passed.includes(OUT_KEY) && !fixie.passed.includes('5000'), 'and never the key or the amount');

  const refused = (status: number) => (err: unknown) => err instanceof TunnelError && err.status === status;
  await assert.rejects(ask('https://api.monime.example/', fixie.url('wrong')), refused(407));
  fixie.answer = 503;
  await assert.rejects(ask('https://api.monime.example/'), refused(503));
  await fixie.stop();
  await assert.rejects(ask('https://api.monime.example/'), refused(0));
});

test('an encrypted proxy is greeted by its own name, so its certificate can be checked', async (t) => {
  let hello = Buffer.alloc(0);
  const proxy = net.createServer((client) => client.on('error', () => {}).once('data', (bytes) => ((hello = bytes), client.destroy())));
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
  t.after(() => proxy.close());
  const address = readProxy(`https://a:b@localhost:${(proxy.address() as net.AddressInfo).port}`)!;
  await assert.rejects(sendThrough(address)('https://api.monime.example/', { headers: {}, signal: AbortSignal.timeout(2000) }), TunnelError);
  assert.equal(hello[0], 22);
  assert.ok(hello.includes('localhost') && !hello.includes('api.monime.example'));
});

test('a proxy that never answers is given up on in time', async (t) => {
  const silent = net.createServer(() => {});
  await new Promise<void>((done) => silent.listen(0, '127.0.0.1', done));
  t.after(() => silent.close());
  const proxy = readProxy(`http://a:b@127.0.0.1:${(silent.address() as net.AddressInfo).port}`)!;
  const started = Date.now();
  await assert.rejects(sendThrough(proxy)('https://api.monime.example/', { headers: {}, signal: AbortSignal.timeout(150) }), TunnelError);
  assert.ok(Date.now() - started < 1500);
});

test('Fixie is always reached over its encrypted port', () => {
  assert.equal(readProxy('http://fixie:abc@velodrome.usefixie.com:80')!.href, 'https://fixie:abc@velodrome.usefixie.com/');
  assert.equal(readProxy('http://me:abc@proxy.example.com:3128')!.href, 'http://me:abc@proxy.example.com:3128/');
  assert.equal(readProxy('socks5://fixie:abc@velodrome.usefixie.com:1080'), null);
  assert.equal(readProxy('fixie'), null);
});

test('a mistake in the two settings stops money going out and nothing else', async () => {
  const env = { MONIME_ACCESS_TOKEN: 'mon_live_main', MONIME_SPACE_ID: 'spc-1', MONIME_WEBHOOK_SECRET: 'x'.repeat(40) };
  const rail = (more: Record<string, string>) => {
    const asked: string[] = [];
    const answers = (async (url: string) => (asked.push(new URL(url).pathname), new Response('{"result":[]}'))) as unknown as typeof fetch;
    return { asked, rail: new MonimeRail(monimeConfigFromEnv({ ...env, ...more })!, answers) };
  };
  for (const [more, reason] of [
    [{ MONIME_PAYOUT_TOKEN: 'paste-the-key-here' }, /MONIME_PAYOUT_TOKEN must be a Monime token/],
    [{ MONIME_PAYOUT_TOKEN: 'mon_test_pretend' }, /must both be live tokens/],
    [{ MONIME_PAYOUT_TOKEN: 'mon_live_out', FIXIE_URL: 'velodrome' }, /FIXIE_URL must be the address/],
  ] as const) {
    const { rail: r, asked } = rail(more);
    const answer = await r.maySend();
    assert.equal(answer?.ok, false);
    assert.match(answer!.said, reason);
    assert.deepEqual(asked, [], 'Monime is not asked');
    assert.deepEqual(await r.banks(), [], 'and the rest still works');
    assert.equal(r.live, true);
  }
  const right = rail({ MONIME_PAYOUT_TOKEN: ' mon_live_out ' });
  assert.equal((await right.rail.maySend())?.ok, true);
  assert.notEqual(right.rail.sendsBy, rail({}).rail.sendsBy);
  assert.equal(monimeConfigFromEnv({ MONIME_PAYOUT_TOKEN: 'mon_live_out', FIXIE_URL: 'http://a:b@c.usefixie.com:80' }), null, 'nothing without the main key');
});
