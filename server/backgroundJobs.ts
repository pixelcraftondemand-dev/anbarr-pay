import type { Queryable } from './guard.ts';

/**
 * The money jobs that should not wait for the daily cron: settling and resending cash-outs,
 * paying out the 15% refund holds that came due, and retrying "paid" messages shops never got.
 * Vercel freezes the function between requests, so a scheduler calls
 * /api/internal/frequent-sweep every few minutes and this runs them (see docs/BACKGROUND_JOBS.md).
 *
 * Only one run at a time does the work, across every server instance: a run that starts while
 * another is still going does nothing and says so. Each job is also safe on its own if two ever
 * met (payouts are resent with the same idempotency key, webhook deliveries and refund holds are
 * claimed with row locks), so the lease is a second layer, not the only one.
 */

export const QUICK_JOBS_LEASE_KEY = 'jobs:quick';
/** Longer than a run can take; a run that crashed frees the lease after this. */
export const QUICK_JOBS_LEASE_MS = 4 * 60_000;
export const WEBHOOK_BATCH = 50;

export interface QuickJobsResult {
  skipped: boolean;
  settled: number;
  /** Phone payments the network confirmed without telling us. */
  topUps?: number;
  resent: number;
  refundHolds: { shops: number; amount: number } | null;
  webhooks: number;
  /** Osusu groups where money moved. */
  osusu?: number;
  /** Loans where a part was taken. */
  loans?: number;
  /** Card payments that finished or ended. */
  cards?: number;
}

export interface QuickJobsDeps<D> {
  /** Shared store with the guard_state table. Null runs the lease in this process only (tests, local dev). */
  lockStore: Queryable | null;
  checkWaitingPayouts: () => Promise<number>;
  /** Top-ups, shop payments and gifts from a phone whose answer never reached us. */
  checkWaitingTopUps?: () => Promise<number>;
  sweepUnsentPayouts: () => Promise<number>;
  payOutRefundHolds: () => Promise<{ shops: number; amount: number }>;
  claimDueWebhookDeliveries: (limit: number) => Promise<D[]>;
  deliverWebhook: (delivery: D) => Promise<unknown>;
  /** Osusu payments and pots that are due, and what people owe each other. */
  settleOsusu?: () => Promise<number>;
  /** Loan parts that are due. */
  settleLoans?: () => Promise<number>;
  /** Card payments whose owner never came back to the app. */
  settleCards?: () => Promise<number>;
  /** The guard's money check, run only when its own 15-minute turn has come. */
  guardSweepIfDue?: () => Promise<unknown>;
  now?: () => number;
}

const heldHere = new Set<string>();

/**
 * Takes the named lease for one run. Returns a release function, or null when another run holds it.
 * The lease lives in guard_state (key, at): `at` is when the holder started, 0 when free.
 */
export async function claimJobLease(
  store: Queryable | null,
  key: string,
  leaseMs: number,
  now: () => number = Date.now,
): Promise<(() => Promise<void>) | null> {
  if (!store) {
    if (heldHere.has(key)) return null;
    heldHere.add(key);
    return async () => {
      heldHere.delete(key);
    };
  }
  const startedAt = now();
  const { rows } = await store.query(
    `INSERT INTO guard_state (key, at) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET at = excluded.at WHERE guard_state.at <= $3 RETURNING key`,
    [key, startedAt, startedAt - leaseMs],
  );
  if (!rows[0]?.key) return null;
  return async () => {
    // Only the holder frees it: if this run outlived its lease and another took over, leave theirs.
    await store.query(`UPDATE guard_state SET at = 0 WHERE key = $1 AND at = $2`, [key, startedAt]);
  };
}

/** Runs the quick jobs once, unless another run is still going. One failing job never stops the rest. */
export async function runQuickJobs<D>(deps: QuickJobsDeps<D>): Promise<QuickJobsResult> {
  const result: QuickJobsResult = { skipped: false, settled: 0, resent: 0, refundHolds: null, webhooks: 0 };
  const release = await claimJobLease(deps.lockStore, QUICK_JOBS_LEASE_KEY, QUICK_JOBS_LEASE_MS, deps.now);
  if (!release) return { ...result, skipped: true };
  try {
    // Ask about waiting payouts before resending, so one that went through is settled, not resent.
    result.settled = await deps.checkWaitingPayouts().catch((err) => {
      console.error('[jobs] waiting payouts could not be checked:', err);
      return 0;
    });
    if (deps.checkWaitingTopUps) {
      result.topUps = await deps.checkWaitingTopUps().catch((err) => {
        console.error('[jobs] waiting phone payments could not be checked:', err);
        return 0;
      });
    }
    result.resent = await deps.sweepUnsentPayouts().catch((err) => {
      console.error('[jobs] unsent payouts could not be resent:', err);
      return 0;
    });
    result.refundHolds = await deps.payOutRefundHolds().catch((err) => {
      console.error('[refund-hold] payouts could not run:', err);
      return null;
    });
    if (deps.settleOsusu) {
      result.osusu = await deps.settleOsusu().catch((err) => {
        console.error('[osusu] due payments could not run:', err);
        return 0;
      });
    }
    // Card money first: it can pay a part that is due.
    if (deps.settleCards) {
      result.cards = await deps.settleCards().catch((err) => {
        console.error('[cards] waiting payments could not be checked:', err);
        return 0;
      });
    }
    if (deps.settleLoans) {
      result.loans = await deps.settleLoans().catch((err) => {
        console.error('[loans] due parts could not be taken:', err);
        return 0;
      });
    }
    const due = await deps.claimDueWebhookDeliveries(WEBHOOK_BATCH).catch((err) => {
      console.error('[jobs] webhook retries could not be claimed:', err);
      return [] as D[];
    });
    await Promise.all(
      due.map((d) => deps.deliverWebhook(d).catch((err) => console.error('Webhook retry delivery error:', err))),
    );
    result.webhooks = due.length;
    await deps.guardSweepIfDue?.().catch((err) => console.error('[guard] money check failed:', err));
    return result;
  } finally {
    await release().catch((err) => console.error('[jobs] lease could not be freed:', err));
  }
}
