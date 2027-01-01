import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  claimJobLease,
  QUICK_JOBS_LEASE_KEY,
  QUICK_JOBS_LEASE_MS,
  runQuickJobs,
  type QuickJobsDeps,
} from '../server/backgroundJobs.ts';
import { GUARD_SCHEMA, type Queryable } from '../server/guard.ts';

/** The guard's real tables in SQLite, standing in for the shared Postgres store across instances. */
function sharedStore(): Queryable {
  const sqlite = new DatabaseSync(':memory:');
  for (const sql of GUARD_SCHEMA) sqlite.exec(sql);
  return {
    async query(text, params = []) {
      return { rows: sqlite.prepare(text.replace(/\$(\d+)/g, '?$1')).all(...(params as number[])) };
    },
  };
}

function deferred() {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  return { gate, open };
}

/** Jobs that count their calls, with webhook deliveries handed out once each like the real claim. */
function fakeJobs(store: Queryable | null, over: Partial<QuickJobsDeps<string>> = {}) {
  const calls = { checked: 0, resent: 0, holds: 0, delivered: [] as string[], guard: 0 };
  let queue = ['WH-1', 'WH-2'];
  const deps: QuickJobsDeps<string> = {
    lockStore: store,
    checkWaitingPayouts: async () => ++calls.checked,
    sweepUnsentPayouts: async () => ++calls.resent,
    payOutRefundHolds: async () => {
      calls.holds += 1;
      return { shops: 1, amount: 15 };
    },
    claimDueWebhookDeliveries: async (limit) => {
      const taken = queue.slice(0, limit);
      queue = queue.slice(limit);
      return taken;
    },
    deliverWebhook: async (d) => calls.delivered.push(d),
    guardSweepIfDue: async () => ++calls.guard,
    ...over,
  };
  return { deps, calls };
}

for (const [label, makeStore] of [
  ['across instances (shared store)', sharedStore],
  ['in one process (no store)', () => null],
] as const) {
  describe(`frequent background jobs ${label}`, () => {
    it('do every job once and report what they did', async () => {
      const { deps, calls } = fakeJobs(makeStore());
      const result = await runQuickJobs(deps);
      assert.deepEqual(result, { skipped: false, settled: 1, resent: 1, refundHolds: { shops: 1, amount: 15 }, webhooks: 2 });
      assert.deepEqual(calls, { checked: 1, resent: 1, holds: 1, delivered: ['WH-1', 'WH-2'], guard: 1 });
    });

    it('skip a run that starts while another is still going, so nothing is paid or sent twice', async () => {
      const store = makeStore();
      const slow = deferred();
      const first = fakeJobs(store, {
        sweepUnsentPayouts: async () => {
          await slow.gate;
          return 3;
        },
      });
      const running = runQuickJobs(first.deps);
      const second = fakeJobs(store);
      const overlap = await runQuickJobs(second.deps);
      assert.equal(overlap.skipped, true);
      assert.deepEqual(second.calls, { checked: 0, resent: 0, holds: 0, delivered: [], guard: 0 });
      slow.open();
      assert.equal((await running).resent, 3);
      // Once the first run is done, the next one goes ahead.
      const third = fakeJobs(store);
      assert.equal((await runQuickJobs(third.deps)).skipped, false);
      assert.equal(third.calls.holds, 1);
    });

    it('free the lease even when a run throws', async () => {
      const store = makeStore();
      const broken = fakeJobs(store, {
        payOutRefundHolds: async () => {
          throw new Error('database hiccup');
        },
        deliverWebhook: async () => {
          throw new Error('shop is down');
        },
        guardSweepIfDue: async () => {
          throw new Error('check failed');
        },
      });
      const result = await runQuickJobs(broken.deps);
      // One job failing does not stop the others, and the run says which jobs failed.
      assert.deepEqual(result, {
        skipped: false, settled: 1, resent: 1, refundHolds: null, webhooks: 2, failed: ['refund_holds', 'guard'],
      });
      assert.equal((await runQuickJobs(fakeJobs(store).deps)).skipped, false);
    });
  });
}

describe('waiting phone payments', () => {
  it('are checked first, before payouts, and counted', async () => {
    const order: string[] = [];
    const { deps } = fakeJobs(null, {
      checkWaitingCollections: async () => {
        order.push('collections');
        return 3;
      },
      checkWaitingPayouts: async () => {
        order.push('payouts');
        return 0;
      },
    });
    const result = await runQuickJobs(deps);
    assert.equal(result.collections, 3);
    assert.deepEqual(order, ['collections', 'payouts']);
    assert.equal(result.failed, undefined);
  });

  it('that cannot be checked are reported as failed without stopping the other jobs', async () => {
    const { deps, calls } = fakeJobs(null, {
      checkWaitingCollections: async () => {
        throw new Error('Monime could not be reached.');
      },
    });
    const result = await runQuickJobs(deps);
    assert.equal(result.collections, 0);
    assert.deepEqual(result.failed, ['collections']);
    assert.equal(calls.checked, 1);
    assert.equal(calls.resent, 1);
  });
});

describe('the shared lease', () => {
  it('is taken over after the lease time if a run died without freeing it', async () => {
    const store = sharedStore();
    let clock = 1_000_000;
    const now = () => clock;
    const crashed = await claimJobLease(store, QUICK_JOBS_LEASE_KEY, QUICK_JOBS_LEASE_MS, now);
    assert.ok(crashed);
    clock += QUICK_JOBS_LEASE_MS - 1;
    assert.equal(await claimJobLease(store, QUICK_JOBS_LEASE_KEY, QUICK_JOBS_LEASE_MS, now), null);
    clock += 1;
    const next = await claimJobLease(store, QUICK_JOBS_LEASE_KEY, QUICK_JOBS_LEASE_MS, now);
    assert.ok(next);
    // The run that outlived its lease cannot free the lease the new run holds.
    await crashed();
    assert.equal(await claimJobLease(store, QUICK_JOBS_LEASE_KEY, QUICK_JOBS_LEASE_MS, now), null);
    await next();
    assert.ok(await claimJobLease(store, QUICK_JOBS_LEASE_KEY, QUICK_JOBS_LEASE_MS, now));
  });

  it("does not touch the guard's own 15-minute turn", async () => {
    const store = sharedStore();
    await store.query(`INSERT INTO guard_state (key, at) VALUES ('sweep', 5)`);
    const release = await claimJobLease(store, QUICK_JOBS_LEASE_KEY, QUICK_JOBS_LEASE_MS);
    await release!();
    const { rows } = await store.query(`SELECT at FROM guard_state WHERE key = 'sweep'`);
    assert.equal(Number(rows[0].at), 5);
  });
});
