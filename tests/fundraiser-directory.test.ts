import assert from 'node:assert/strict';
import test from 'node:test';
import type { StoredFundraiser } from '../server/db.ts';
import {
  DIRECTORY_PAGE_SIZE,
  inDirectory,
  likePattern,
  parseDirectoryQuery,
  sortDirectory,
  storySnippet,
} from '../server/fundraiserDirectory.ts';

const CATEGORIES = ['Medical', 'Education', 'Emergency', 'Community', 'Business', 'Faith', 'Funeral', 'Other'];
const NOW = '2026-12-29T12:00:00.000Z';

const fundraiser = (over: Partial<StoredFundraiser> = {}): StoredFundraiser => ({
  id: 'FND-AAAA1111',
  organiserId: 'USR-1',
  organiserName: 'Kadiatu Bangura',
  organiserHandle: 'kadiatu',
  title: 'Surgery for Mama Adama',
  story: 'Mama Adama needs an operation at Kenema Government Hospital.',
  beneficiaryName: 'Adama Bangura',
  location: 'Kenema',
  category: 'Medical',
  goalAmount: 5000,
  raisedAmount: 1200,
  balance: 1200,
  withdrawnAmount: 0,
  donationCount: 3,
  photoVersion: 0,
  status: 'active',
  reportCount: 0,
  listed: true,
  createdAt: '2026-12-20T10:00:00.000Z',
  updatedAt: '2026-12-20T10:00:00.000Z',
  ...over,
});

test('the list query: defaults, words, category, sort, show and page', () => {
  const empty = parseDirectoryQuery({}, CATEGORIES);
  assert.deepEqual(empty, {
    words: [],
    category: null,
    sort: 'newest',
    includeFinished: false,
    page: 1,
    limit: DIRECTORY_PAGE_SIZE,
    offset: 0,
  });

  const q = parseDirectoryQuery(
    { q: '  School  FEES school <b>Bo ', category: 'education', sort: 'ENDING', show: 'all', page: '3' },
    CATEGORIES,
  );
  assert.deepEqual(q.words, ['school', 'fees', 'b', 'bo']);
  assert.equal(q.category, 'Education');
  assert.equal(q.sort, 'ending');
  assert.equal(q.includeFinished, true);
  assert.equal(q.page, 3);
  assert.equal(q.offset, 2 * DIRECTORY_PAGE_SIZE);

  // Anything odd falls back instead of failing.
  const odd = parseDirectoryQuery({ category: 'Crypto', sort: 'random', show: 'yes', page: '-4', q: ['a', 'b'] }, CATEGORIES);
  assert.equal(odd.category, null);
  assert.equal(odd.sort, 'newest');
  assert.equal(odd.includeFinished, false);
  assert.equal(odd.page, 1);
  assert.deepEqual(odd.words, ['a']);
  assert.equal(parseDirectoryQuery({ page: '9999' }, CATEGORIES).page, 50);
  assert.equal(parseDirectoryQuery({ page: 'abc' }, CATEGORIES).page, 1);
  assert.equal(parseDirectoryQuery({ q: 'a b c d e f g h' }, CATEGORIES).words.length, 6);
});

test('search wildcards are escaped for SQL LIKE', () => {
  assert.equal(likePattern('bo'), '%bo%');
  assert.equal(likePattern('100%'), '%100\\%%');
  assert.equal(likePattern('a_b'), '%a\\_b%');
  assert.equal(likePattern('c:\\x'), '%c:\\\\x%');
});

test('only listed fundraisers that are open (or closed, when asked) are in the list', () => {
  const open = { words: [], category: null, includeFinished: false };
  const all = { ...open, includeFinished: true };

  assert.equal(inDirectory(fundraiser(), open, NOW), true);
  assert.equal(inDirectory(fundraiser({ listed: false }), open, NOW), false, 'organiser hid it');
  assert.equal(inDirectory(fundraiser({ listed: false }), all, NOW), false);
  assert.equal(inDirectory(fundraiser({ status: 'paused' }), all, NOW), false);
  assert.equal(inDirectory(fundraiser({ status: 'taken_down' }), all, NOW), false);
  assert.equal(inDirectory(fundraiser({ status: 'completed' }), open, NOW), false);
  assert.equal(inDirectory(fundraiser({ status: 'completed' }), all, NOW), true);

  const ended = fundraiser({ endsAt: '2026-12-28T23:59:59.000Z' });
  assert.equal(inDirectory(ended, open, NOW), false, 'its end date has passed');
  assert.equal(inDirectory(ended, all, NOW), true);
  assert.equal(inDirectory(fundraiser({ endsAt: '2027-01-31T23:59:59.000Z' }), open, NOW), true);
});

test('every search word must appear in the public text; category must match', () => {
  const f = fundraiser();
  const has = (words: string[], category: string | null = null) => inDirectory(f, { words, category, includeFinished: false }, NOW);
  assert.equal(has(['kenema']), true, 'town');
  assert.equal(has(['adama', 'surgery']), true, 'beneficiary and title');
  assert.equal(has(['kadiatu']), true, 'organiser name shown on the page');
  assert.equal(has(['hospital']), true, 'story');
  assert.equal(has(['kenema', 'school']), false);
  assert.equal(has([], 'Medical'), true);
  assert.equal(has([], 'Education'), false);
});

test('sorting: newest, ending soon (no end date last), most raised', () => {
  const a = fundraiser({ id: 'A', createdAt: '2026-12-01T00:00:00Z', raisedAmount: 50, endsAt: '2027-02-01T00:00:00Z' });
  const b = fundraiser({ id: 'B', createdAt: '2026-12-10T00:00:00Z', raisedAmount: 900 });
  const c = fundraiser({ id: 'C', createdAt: '2026-12-05T00:00:00Z', raisedAmount: 300, endsAt: '2027-01-05T00:00:00Z' });
  const ids = (list: StoredFundraiser[]) => list.map((f) => f.id).join('');
  assert.equal(ids(sortDirectory([a, b, c], 'newest')), 'BCA');
  assert.equal(ids(sortDirectory([a, b, c], 'ending')), 'CAB');
  assert.equal(ids(sortDirectory([a, b, c], 'raised')), 'BCA');
});

test('a list card carries a short story', () => {
  assert.equal(storySnippet('Short\n\nstory'), 'Short story');
  const long = storySnippet('word '.repeat(100));
  assert.ok(long.length <= 180);
  assert.ok(long.endsWith('…'));
});
