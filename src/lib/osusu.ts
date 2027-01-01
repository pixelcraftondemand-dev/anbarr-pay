/** Osusu dates and words, shared by the server and the screens. */
export type OsusuEvery = 'day' | 'week' | 'month';

export const OSUSU_EVERY: Record<OsusuEvery, { each: string; label: string }> = {
  day: { each: 'every day', label: 'Daily' },
  week: { each: 'every week', label: 'Weekly' },
  month: { each: 'every month', label: 'Monthly' },
};

/** Days after the due day that the pot still waits for someone. Then it goes out without them. */
export const OSUSU_GRACE_DAYS: Record<OsusuEvery, number> = { day: 1, week: 3, month: 3 };

/** How much of what someone still has to pay is kept back when they take the pot. */
export const OSUSU_KEEP_BACK = [0, 25, 50] as const;

/** Whole payments kept back from the pot of round `round`: a share of the rounds still to pay. */
export function osusuKeptPayments(percent: number, people: number, round: number): number {
  return Math.ceil((percent * (people - round)) / 100);
}

export function osusuAddDays(day: string, days: number): string {
  return new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);
}

export const OSUSU_MAX_PEOPLE = 30;
/** The most a standard wallet can hold, so whoever's turn it is can always be paid. */
export const OSUSU_MAX_POT = 25_000;
export const OSUSU_MAX_AMOUNT = 2_500;

/** The day round `round` (from 1) is due, as YYYY-MM-DD. Sierra Leone keeps UTC all year. */
export function osusuDueOn(startsOn: string, every: OsusuEvery, round: number): string {
  const [y, m, d] = startsOn.split('-').map(Number);
  const n = round - 1;
  if (every === 'month') {
    const lastDay = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
    return new Date(Date.UTC(y, m - 1 + n, Math.min(d, lastDay))).toISOString().slice(0, 10);
  }
  return new Date(Date.UTC(y, m - 1, d + n * (every === 'week' ? 7 : 1))).toISOString().slice(0, 10);
}
