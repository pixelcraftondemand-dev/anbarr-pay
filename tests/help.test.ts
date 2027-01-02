import assert from 'node:assert/strict';
import test from 'node:test';
import { startPracticeApp } from './helpers/practiceApp';

async function start(t: { after: (fn: () => Promise<void>) => void }) {
  const app = await startPracticeApp({ withConsole: true });
  t.after(() => app.stop());
  const aminata = await app.person('aminata_sesay', { name: 'Aminata Sesay', phone: '076111222' });
  const desk = await app.console(await app.person('the_owner', { name: 'Fatu' }));
  return { app, aminata, desk };
}

test('somebody who is signed in writes, the owner answers, and the answer waits on their home screen until it is read', async (t) => {
  const { app, aminata, desk } = await start(t);
  const pulse = async () => (await app.get('/api/me/pulse', aminata)).body.version;
  const reminded = async () => (await app.get('/api/me', aminata)).body.helpAnswered;

  assert.equal((await app.post('/api/help', aminata, { text: 'Hi' })).status, 400, 'too short to help with');
  const wrote = await app.post('/api/help', aminata, { text: 'I sent SLE 50 to the wrong person.\nPayment TXN-1' });
  assert.equal(wrote.status, 201, JSON.stringify(wrote.body));
  assert.equal(await reminded(), false, 'nothing to read yet');

  const waiting = (await desk('GET', '/messages')).body.messages;
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].ownerName, 'Aminata Sesay');
  assert.equal(waiting[0].text, 'I sent SLE 50 to the wrong person.\nPayment TXN-1', 'the lines are kept');
  assert.equal((await desk('GET', '/overview')).body.messagesWaiting, 1);

  const id = waiting[0].id;
  assert.equal((await desk('POST', `/messages/${id}/answer`, { answer: ' ' })).status, 400, 'an empty answer helps nobody');
  const before = await pulse();
  assert.equal((await desk('POST', `/messages/${id}/answer`, { answer: 'We asked them to send it back.' })).status, 200);
  assert.equal((await desk('POST', `/messages/${id}/answer`, { answer: 'Again' })).status, 409, 'answered once');
  assert.notEqual(await pulse(), before, 'the open app notices by itself');
  assert.equal(await reminded(), true);

  const mine = (await app.get('/api/help', aminata)).body.messages;
  assert.equal(mine[0].answer, 'We asked them to send it back.');
  assert.equal(mine[0].answeredBy, undefined, 'the customer does not see who at Anbarr Pay answered');
  assert.equal(await reminded(), false, 'read, so no reminder');
  assert.equal((await desk('GET', '/messages?view=answered')).body.messages.length, 1);
  assert.equal((await desk('GET', '/messages')).body.messages.length, 0);
});

test('somebody who cannot sign in leaves a number to be called on, and nobody reads another person’s messages', async (t) => {
  const { app, aminata, desk } = await start(t);
  const text = 'My phone was stolen. Please stop my account.';
  const noNumber = await app.post('/api/help', null, { text });
  assert.equal(noNumber.status, 400);
  assert.match(noNumber.body.error, /mobile number/);
  assert.equal((await app.post('/api/help', null, { text, phone: '077 333 444' })).status, 201);

  assert.equal((await app.get('/api/help')).status, 401);
  assert.deepEqual((await app.get('/api/help', aminata)).body.messages, []);

  const [message] = (await desk('GET', '/messages')).body.messages;
  assert.equal(message.phone, '+23277333444');
  assert.equal(message.userId, undefined);
  assert.equal((await desk('POST', `/messages/${message.id}/answer`)).status, 200, 'called, so no words are needed');
  assert.match((await desk('GET', '/log')).body.entries[0].detail, /Called \+23277333444/);
  assert.equal((await app.get('/api/admin/messages', aminata)).status, 404, 'a customer never sees the console');
});

test('many messages from one place are stopped, and the owner gets one email, not one for each', async (t) => {
  const saved = { key: process.env.RESEND_API_KEY, from: process.env.OTP_FROM_EMAIL, to: process.env.SECURITY_ALERT_EMAIL };
  const realFetch = globalThis.fetch;
  const emails: string[] = [];
  Object.assign(process.env, { RESEND_API_KEY: 're_test_key', OTP_FROM_EMAIL: 'Anbarr Pay <login@anbarrpay.com>', SECURITY_ALERT_EMAIL: 'owner@example.com' });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url) !== 'https://api.resend.com/emails') return realFetch(url, init);
    emails.push(JSON.parse(String(init!.body)).subject);
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    for (const [k, v] of [['RESEND_API_KEY', saved.key], ['OTP_FROM_EMAIL', saved.from], ['SECURITY_ALERT_EMAIL', saved.to]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const { app } = await start(t);
  const answers: number[] = [];
  for (let i = 0; i < 70; i += 1) {
    // A made-up sign-in on every message must not count as another phone.
    const res = await app.post('/api/help', null, { text: 'Please call me', phone: '077 333 444' }, { 'X-Forwarded-For': '198.51.100.7', Authorization: `Bearer made-up-${i}` });
    answers.push(res.status);
  }
  assert.equal(answers.filter((s) => s === 201).length, 60);
  assert.equal(answers.at(-1), 429);
  assert.deepEqual(emails, ['Somebody needs help']);
});
