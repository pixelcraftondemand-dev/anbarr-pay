import { osusuDueOn } from './osusu.ts';

/** Microfinance: interest-free loans paid back in parts. Shared by the server and the screens. */
export type LoanEvery = 'week' | 'month';

export const LOAN_EVERY: Record<LoanEvery, { each: string; one: string; most: number }> = {
  week: { each: 'every week', one: 'week', most: 26 },
  month: { each: 'every month', one: 'month', most: 12 },
};

export const LOAN_MIN = 100;
export const LOAN_MAX = 10_000;
export const LOAN_MIN_PARTS = 2;

const cents = (n: number) => Math.round(n * 100);

export interface LoanTerms {
  amount: number;
  every: LoanEvery;
  parts: number;
}

/** What must have been paid back once part `n` (from 1) is due. The last part takes the odd cents. */
export function loanDueAfter(l: LoanTerms, n: number): number {
  if (n <= 0) return 0;
  return n >= l.parts ? cents(l.amount) / 100 : (Math.floor(cents(l.amount) / l.parts) * n) / 100;
}

/** One ordinary part. */
export const loanPart = (l: LoanTerms) => loanDueAfter(l, 1);

/** The day part `n` is due. The first is one week or month after the money arrived. */
export const loanDueOn = (startsOn: string, every: LoanEvery, n: number) => osusuDueOn(startsOn, every, n);

export interface LoanStanding {
  left: number;
  /** Should have been paid by today. */
  dueNow: number;
  /** Should have been paid before today. */
  late: number;
  /** The next part still to pay, and its day. Null once everything is paid. */
  next: { n: number; amount: number; dueOn: string } | null;
}

export function loanStanding(l: LoanTerms & { startsOn: string | null; paid: number }, today: string): LoanStanding {
  const paid = cents(l.paid);
  const left = Math.max(0, cents(l.amount) - paid) / 100;
  if (!l.startsOn) return { left, dueNow: 0, late: 0, next: null };
  let due = 0;
  let before = 0;
  let next: LoanStanding['next'] = null;
  for (let n = 1; n <= l.parts; n += 1) {
    const dueOn = loanDueOn(l.startsOn, l.every, n);
    const upTo = cents(loanDueAfter(l, n));
    if (dueOn <= today) due = upTo;
    if (dueOn < today) before = upTo;
    if (!next && upTo > paid) next = { n, amount: (upTo - paid) / 100, dueOn };
  }
  // A part paid halfway shows what is left of it; everything earlier is already in `next` or paid.
  return { left, dueNow: Math.max(0, due - paid) / 100, late: Math.max(0, before - paid) / 100, next };
}
