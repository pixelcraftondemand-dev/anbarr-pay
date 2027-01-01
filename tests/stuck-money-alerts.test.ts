import assert from 'node:assert/strict';
import test from 'node:test';
import { createGuard } from '../server/guard';
import { createMonitorStore } from './helpers/monitorStore';

/**
 * Money that is on its way and has stopped moving must reach a person: these alerts are high, so
 * they are emailed, and they count from when the money started, not from the last retry.
 */

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

function setup() {
  const store = createMonitorStore();
  const sent: string[] = [];
  const guard = createGuard({ db: store, perPaymentMax: () => 2500, notify: async (a) => void sent.push(a.rule), now: () => Date.now() });
  const rules = async () =>
    (await store.query(`SELECT rule, severity FROM guard_alerts WHERE status <> 'closed' ORDER BY rule`)).rows.map((r) => ({ rule: String(r.rule), severity: String(r.severity) }));
  const movement = (id: string, kind: string, status: string, createdMs: number, updatedMs = createdMs) =>
    store.insert('rail_movements', {
      id, kind, user_id: 'USR-A', network: 'orange', phone: '+23276111111', amount_minor: 10_000, status,
      idempotency_key: id, provider_ref: `pmc-${id}`, created_at: ago(createdMs), updated_at: ago(updatedMs),
    });
  return { store, guard, sent, rules, movement };
}

test('a phone top-up still waiting after 30 minutes is a high alert and is emailed', async () => {
  const { guard, rules, sent, movement } = setup();
  movement('DEP-NEW', 'deposit', 'processing', 5 * 60_000);
  await guard.sweep();
  assert.deepEqual(await rules(), [], 'a code still within its 10 minutes is not stuck');

  movement('DEP-OLD', 'deposit', 'processing', HOUR, 60_000);
  await guard.sweep();
  assert.deepEqual(await rules(), [{ rule: 'stuck_collections', severity: 'high' }]);
  assert.ok(sent.includes('stuck_collections'));
});

test('a cash-out retried a minute ago but started hours ago is still a stuck payout, emailed', async () => {
  const { guard, rules, sent, movement } = setup();
  // Each failed resend used to move updated_at, which hid the payout from this check for good.
  movement('WDL-1', 'withdrawal', 'processing', 5 * HOUR, 60_000);
  await guard.sweep();
  assert.deepEqual(await rules(), [{ rule: 'stuck_payouts', severity: 'high' }]);
  assert.ok(sent.includes('stuck_payouts'));
});

test('a refund that did not reach the phone, or a second payment from an unknown phone, is its own high alert', async () => {
  const { guard, rules, sent, store } = setup();
  const row = (id: string, kind: string, status: string, failureReason: string | null) =>
    store.insert('rail_movements', {
      id, kind, user_id: 'USR-A', session_id: 'CHK-1', network: 'orange', phone: '+23276111111', amount_minor: 5_000,
      status, idempotency_key: id, failure_reason: failureReason, created_at: ago(60_000), updated_at: ago(60_000),
    });
  row('RPO-OK', 'refund_payout', 'completed', null);
  row('CHK-DUP-OK', 'checkout_collection', 'completed', 'duplicate_payment_refunded');
  await guard.sweep();
  assert.deepEqual(await rules(), []);

  row('RPO-1', 'refund_payout', 'failed', 'The mobile-money network did not accept this refund.');
  row('CHK-DUP', 'checkout_collection', 'completed', 'duplicate_payment_needs_refund');
  await guard.sweep();
  assert.deepEqual(await rules(), [
    { rule: 'refund_not_paid', severity: 'high' },
    { rule: 'refund_not_paid', severity: 'high' },
  ]);
  assert.equal(sent.filter((r) => r === 'refund_not_paid').length, 2);
});
