import type { StoredFundraiser } from './db.ts';

/**
 * The public fundraiser list at anbarrpay.com/fundraisers (and Services → Fundraisers in the app).
 *
 * Only fundraisers whose organiser left "Show in the public list" on (`listed`) appear, and only
 * while their page is public (active, or completed when finished ones are asked for). An unlisted
 * fundraiser keeps its own link at /f/:id; it is just not in any list or search.
 *
 * This file has no runtime imports so its rules can be checked on their own.
 */

export const DIRECTORY_SORTS = ['newest', 'ending', 'raised'] as const;
export type DirectorySort = (typeof DIRECTORY_SORTS)[number];

export const DIRECTORY_PAGE_SIZE = 24;
const MAX_PAGE = 50;
const MAX_QUERY_WORDS = 6;

export interface DirectoryQuery {
  /** Lower-case words; every word must appear somewhere in the fundraiser's public text. */
  words: string[];
  category: string | null;
  sort: DirectorySort;
  /** false: only fundraisers taking donations now. true: also closed and ended ones. */
  includeFinished: boolean;
  page: number;
  limit: number;
  offset: number;
}

const firstString = (raw: unknown): string => {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === 'string' ? v : '';
};

/** Reads ?q=&category=&sort=&show=&page= from a request. Anything odd falls back to the default. */
export function parseDirectoryQuery(raw: Record<string, unknown>, categories: readonly string[]): DirectoryQuery {
  const q = firstString(raw.q)
    .replace(/[\u0000-\u001f<>]/g, ' ')
    .slice(0, 80)
    .toLowerCase();
  const words = Array.from(new Set(q.split(/\s+/).map((w) => w.trim()).filter((w) => w.length > 0))).slice(0, MAX_QUERY_WORDS);
  const categoryRaw = firstString(raw.category).trim();
  const category = categories.find((c) => c.toLowerCase() === categoryRaw.toLowerCase()) ?? null;
  const sortRaw = firstString(raw.sort).trim().toLowerCase();
  const sort = (DIRECTORY_SORTS as readonly string[]).includes(sortRaw) ? (sortRaw as DirectorySort) : 'newest';
  const includeFinished = firstString(raw.show).trim().toLowerCase() === 'all';
  const pageNum = Math.floor(Number(firstString(raw.page) || '1'));
  const page = Number.isFinite(pageNum) ? Math.min(MAX_PAGE, Math.max(1, pageNum)) : 1;
  return {
    words,
    category,
    sort,
    includeFinished,
    page,
    limit: DIRECTORY_PAGE_SIZE,
    offset: (page - 1) * DIRECTORY_PAGE_SIZE,
  };
}

/** Escapes a word for SQL LIKE (backslash is Postgres's default escape character). */
export function likePattern(word: string): string {
  return `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** The text a search looks through: only what the fundraiser's own public page shows. */
export function searchableText(f: Pick<StoredFundraiser, 'title' | 'beneficiaryName' | 'location' | 'category' | 'organiserName' | 'organiserHandle' | 'story'>): string {
  return [f.title, f.beneficiaryName, f.location, f.category, f.organiserName, f.organiserHandle, f.story].join(' ').toLowerCase();
}

const ended = (f: Pick<StoredFundraiser, 'endsAt'>, nowIso: string) => Boolean(f.endsAt && f.endsAt < nowIso);

/** Whether a fundraiser belongs in the list for this query. The SQL in server/db.ts follows the same rules. */
export function inDirectory(f: StoredFundraiser, query: Pick<DirectoryQuery, 'words' | 'category' | 'includeFinished'>, nowIso: string): boolean {
  if (f.listed === false) return false;
  if (query.includeFinished) {
    if (f.status !== 'active' && f.status !== 'completed') return false;
  } else if (f.status !== 'active' || ended(f, nowIso)) {
    return false;
  }
  if (query.category && f.category !== query.category) return false;
  if (query.words.length) {
    const text = searchableText(f);
    if (!query.words.every((w) => text.includes(w))) return false;
  }
  return true;
}

/** Sorts in place: newest first, soonest end date first (no end date last), or most raised first. */
export function sortDirectory(list: StoredFundraiser[], sort: DirectorySort): StoredFundraiser[] {
  const newest = (a: StoredFundraiser, b: StoredFundraiser) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);
  if (sort === 'ending') {
    return list.sort((a, b) => {
      if (a.endsAt && b.endsAt) return a.endsAt.localeCompare(b.endsAt) || newest(a, b);
      if (a.endsAt) return -1;
      if (b.endsAt) return 1;
      return newest(a, b);
    });
  }
  if (sort === 'raised') return list.sort((a, b) => b.raisedAmount - a.raisedAmount || newest(a, b));
  return list.sort(newest);
}

/** A list card is the public page's card with the story cut short. */
export function storySnippet(story: string, max = 180): string {
  const flat = story.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}
