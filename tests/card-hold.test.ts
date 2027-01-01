import assert from 'node:assert/strict';
import test from 'node:test';
import { CARD_HOLD_MS, cardMoneyOnHold, checkCardHold, type CardHoldDb } from '../server/cardHold';
import type { StoredRailMovement } from '../server/db';

const NOW = Date.parse('2027-01-10T12:00:00.000Z');
const HOUR = 3_600_000;

function card(amount: number, arrivedMsAgo: number, status: StoredRailMovement['status'] = 'completed'): StoredRailMovement {
  const at = new Date(NOW - arrivedMsAgo).toISOString();
  return { id: `DEP-${amount}-${arrivedMsAgo}`, kind: 'deposit', userId: 'U1', network: 'card', phone: '', amount, fee: 0, status, idempotencyKey: `card:${amount}:${arrivedMsAgo}`, attempt: 1, createdAt: at, updatedAt: at };
}

function store(list: StoredRailMovement[]): CardHoldDb & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async listCardPayments(userId, sinceIso) {
      asked.push(sinceIso);
      return list.filter((m) => m.userId === userId && m.createdAt >= sinceIso);
    },
  };
}

test('card money that just arrived is on hold, older card money and unfinished payments are not', async () => {
  const db = store([card(500, HOUR), card(200, CARD_HOLD_MS - HOUR), card(300, CARD_HOLD_MS + HOUR), card(900, HOUR, 'processing'), card(50, HOUR, 'failed')]);
  const hold = await cardMoneyOnHold(db, 'U1', NOW);
  assert.equal(hold.minor, 70_000);
  assert.equal(hold.until, NOW - HOUR + CARD_HOLD_MS);
  // It looks back far enough for a payment that started days before it settled.
  assert.ok(Date.parse(db.asked[0]) <= NOW - CARD_HOLD_MS - 3 * 24 * HOUR);
});

test('a payment that settled late is held from when the money arrived, not when it started', async () => {
  const late = { ...card(400, 0), createdAt: new Date(NOW - 5 * 24 * HOUR).toISOString(), updatedAt: new Date(NOW - 2 * HOUR).toISOString() };
  assert.equal((await cardMoneyOnHold(store([late]), 'U1', NOW)).minor, 40_000);
});

test('the rest of the wallet can still go out, card money on hold cannot', async () => {
  const db = store([card(500, HOUR)]);
  const user = { id: 'U1', balance: 800 };
  assert.deepEqual(await checkCardHold(db, user, 300, NOW), { ok: true });
  const no = await checkCardHold(db, user, 300.01, NOW);
  assert.equal(no.ok, false);
  assert.match((no as { error: string }).error, /SLE 500\.00 you added from a card/);
  assert.match((no as { error: string }).error, /only 3 days after it arrived/);
  assert.match((no as { error: string }).error, /on 13 Jan, 11:00 GMT/);
  assert.match((no as { error: string }).error, /You can use up to SLE 300\.00 now\./);
});

test('when everything is card money on hold, nothing can go out until it frees up', async () => {
  const db = store([card(500, HOUR)]);
  const no = await checkCardHold(db, { id: 'U1', balance: 500 }, 10, NOW);
  assert.equal(no.ok, false);
  assert.match((no as { error: string }).error, /Nothing else in your wallet can be used yet\./);
  assert.deepEqual(await checkCardHold(db, { id: 'U1', balance: 500 }, 500, NOW + CARD_HOLD_MS), { ok: true });
});

test('a short balance is left to the usual balance check, and no card money means no question asked', async () => {
  const db = store([card(500, HOUR)]);
  assert.deepEqual(await checkCardHold(db, { id: 'U1', balance: 500 }, 600, NOW), { ok: true });
  const empty = store([]);
  assert.deepEqual(await checkCardHold(empty, { id: 'U1', balance: 500 }, 400, NOW), { ok: true });
});
