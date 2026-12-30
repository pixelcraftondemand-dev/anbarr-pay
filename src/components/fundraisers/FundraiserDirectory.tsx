import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { FEATURES } from '../../lib/features';
import type { FundraiserCampaign, FundraiserCategory, WorkspaceSnapshot } from '../../types';
import { CATEGORIES, FundraiserCard, Icon, fieldClass } from './shared';

type Sort = 'newest' | 'ending' | 'raised';

const SORTS: Array<{ id: Sort; label: string }> = [
  { id: 'newest', label: 'Newest' },
  { id: 'ending', label: 'Ending soon' },
  { id: 'raised', label: 'Most raised' },
];

interface Filters {
  q: string;
  category: FundraiserCategory | null;
  sort: Sort;
  includeFinished: boolean;
}

/** The filters live in the address so a search can be shared: /fundraisers?q=bo&category=Medical */
function filtersFromUrl(): Filters {
  const params = new URLSearchParams(window.location.search);
  const categoryRaw = params.get('category') ?? '';
  const sortRaw = params.get('sort') ?? '';
  return {
    q: (params.get('q') ?? '').slice(0, 80),
    category: CATEGORIES.find((c) => c.id.toLowerCase() === categoryRaw.toLowerCase())?.id ?? null,
    sort: SORTS.some((s) => s.id === sortRaw) ? (sortRaw as Sort) : 'newest',
    includeFinished: params.get('show') === 'all',
  };
}

function writeFiltersToUrl(f: Filters) {
  const params = new URLSearchParams();
  if (f.q.trim()) params.set('q', f.q.trim());
  if (f.category) params.set('category', f.category);
  if (f.sort !== 'newest') params.set('sort', f.sort);
  if (f.includeFinished) params.set('show', 'all');
  const query = params.toString();
  window.history.replaceState({}, '', `/fundraisers${query ? `?${query}` : ''}`);
}

/**
 * anbarrpay.com/fundraisers: anyone, signed in or not, can search the fundraisers whose organisers
 * chose to show them in the public list. Each card opens the fundraiser's own page (/f/:id), where
 * people give.
 */
export const FundraiserDirectory: React.FC<{ snapshot: WorkspaceSnapshot | null }> = ({ snapshot }) => {
  const [filters, setFilters] = useState<Filters>(() => filtersFromUrl());
  const [typed, setTyped] = useState(filters.q);
  const [campaigns, setCampaigns] = useState<FundraiserCampaign[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);
  const requestRef = useRef(0);

  useEffect(() => {
    document.title = 'Fundraisers | Anbarr Pay';
  }, []);

  const load = useCallback(async (f: Filters, nextPage: number) => {
    const requestId = ++requestRef.current;
    if (nextPage === 1) setLoading(true);
    else setLoadingMore(true);
    try {
      const res = await api.browseFundraisers({
        q: f.q,
        category: f.category,
        sort: f.sort,
        show: f.includeFinished ? 'all' : 'open',
        page: nextPage,
      });
      if (requestId !== requestRef.current) return;
      setCampaigns((prev) => (nextPage === 1 ? res.campaigns : [...prev, ...res.campaigns.filter((c) => !prev.some((p) => p.id === c.id))]));
      setTotal(res.total);
      setPage(res.page);
      setHasMore(res.hasMore);
      setError(false);
    } catch {
      if (requestId === requestRef.current) setError(true);
    } finally {
      if (requestId === requestRef.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!FEATURES.fundraisers) return;
    writeFiltersToUrl(filters);
    void load(filters, 1);
  }, [filters, load]);

  // Search as people type, once they pause.
  useEffect(() => {
    if (typed === filters.q) return;
    const timer = window.setTimeout(() => setFilters((f) => ({ ...f, q: typed })), 350);
    return () => window.clearTimeout(timer);
  }, [typed, filters.q]);

  const searching = filters.q.trim() !== '' || filters.category !== null;
  const clearAll = () => {
    setTyped('');
    setFilters({ q: '', category: null, sort: 'newest', includeFinished: false });
  };

  return (
    <div className="min-h-screen flex flex-col bg-surface text-ink antialiased">
      <header className="sticky top-0 z-40 bg-surface/90 backdrop-blur border-b border-border">
        <div className="mx-auto max-w-6xl h-16 px-4 sm:px-6 flex items-center justify-between gap-3">
          <a href="/" className="inline-flex items-center gap-2.5 font-display text-lg font-bold tracking-tight text-ink">
            <img src="/icon.svg" alt="" className="w-7 h-7 rounded-lg" />
            Anbarr Pay
          </a>
          <a href="/" className="h-10 px-4 rounded-full border border-border text-sm font-semibold text-ink hover:bg-surface-muted inline-flex items-center">
            {snapshot ? 'Open your wallet' : 'Sign in'}
          </a>
        </div>
      </header>

      <main className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-6 py-6 space-y-6">
        <section className="rounded-3xl bg-hero text-on-hero p-6 sm:p-7 flex flex-col sm:flex-row sm:items-center justify-between gap-5">
          <div className="space-y-1.5 max-w-xl">
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight">Fundraisers on Anbarr Pay</h1>
            <p className="text-sm text-white/85">
              Find a cause to support: medical bills, school fees, funerals, community projects. Give from Anbarr Pay, Orange Money or Afrimoney.
            </p>
          </div>
          <a
            href="/?fundraisers=start"
            className="min-h-[48px] px-6 rounded-full bg-coral text-on-coral text-base font-bold font-display hover:brightness-105 whitespace-nowrap shrink-0 inline-flex items-center justify-center"
          >
            Start a fundraiser
          </a>
        </section>

        {!FEATURES.fundraisers ? (
          <p className="p-6 rounded-3xl bg-surface-card border border-border text-center text-sm text-ink">Fundraisers are not open yet.</p>
        ) : (
          <>
            <section aria-label="Search fundraisers" className="space-y-3">
              <form
                role="search"
                onSubmit={(e) => {
                  e.preventDefault();
                  setFilters((f) => ({ ...f, q: typed }));
                }}
                className="flex flex-col sm:flex-row gap-3"
              >
                <div className="relative flex-1">
                  <label htmlFor="fnd-search" className="sr-only">
                    Search fundraisers
                  </label>
                  <Icon name="search" size={20} className="absolute left-4 top-1/2 -translate-y-1/2 text-ink-muted pointer-events-none" />
                  <input
                    id="fnd-search"
                    type="search"
                    value={typed}
                    onChange={(e) => setTyped(e.target.value.slice(0, 80))}
                    placeholder="Search by name, town or cause"
                    className={`${fieldClass} pl-11`}
                    autoComplete="off"
                  />
                </div>
                <div className="flex gap-3">
                  <label htmlFor="fnd-sort" className="sr-only">
                    Sort
                  </label>
                  <select
                    id="fnd-sort"
                    value={filters.sort}
                    onChange={(e) => setFilters((f) => ({ ...f, sort: e.target.value as Sort }))}
                    className={`${fieldClass} sm:w-44`}
                  >
                    {SORTS.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
              </form>

              <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1" role="group" aria-label="Filter by category">
                {([null, ...CATEGORIES.map((c) => c.id)] as const).map((c) => (
                  <button
                    key={c ?? 'all'}
                    type="button"
                    onClick={() => setFilters((f) => ({ ...f, category: c }))}
                    aria-pressed={filters.category === c}
                    className={`shrink-0 h-10 px-4 rounded-full text-sm font-semibold cursor-pointer border ${
                      filters.category === c ? 'bg-ink text-surface border-ink' : 'bg-surface-card text-ink border-border hover:bg-surface-muted'
                    }`}
                  >
                    {c ?? 'All'}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-ink-muted" aria-live="polite">
                  {loading ? 'Looking…' : error ? '' : `${total.toLocaleString('en-US')} ${total === 1 ? 'fundraiser' : 'fundraisers'}`}
                </p>
                <label className="inline-flex items-center gap-2 min-h-[44px] text-sm text-ink cursor-pointer">
                  <input
                    type="checkbox"
                    checked={filters.includeFinished}
                    onChange={(e) => setFilters((f) => ({ ...f, includeFinished: e.target.checked }))}
                    className="w-5 h-5 accent-[var(--color-primary)]"
                  />
                  Include closed fundraisers
                </label>
              </div>
            </section>

            {loading ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4" aria-busy="true">
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="h-72 rounded-2xl bg-surface-muted animate-pulse" />
                ))}
              </div>
            ) : error && campaigns.length === 0 ? (
              <div className="p-4 rounded-2xl bg-surface-card border border-border text-sm text-ink flex items-center justify-between gap-3">
                Fundraisers could not load.
                <button type="button" onClick={() => void load(filters, 1)} className="h-10 px-4 rounded-full bg-primary text-on-primary text-sm font-semibold cursor-pointer">
                  Try again
                </button>
              </div>
            ) : campaigns.length === 0 ? (
              <div className="p-6 rounded-3xl bg-surface-card border border-border text-center space-y-2">
                <span className="mx-auto w-12 h-12 rounded-full bg-primary-soft text-primary flex items-center justify-center">
                  <Icon name="volunteer_activism" size={24} />
                </span>
                <p className="text-sm font-semibold text-ink">{searching ? 'No fundraisers match your search' : 'No fundraisers yet'}</p>
                {searching ? (
                  <button type="button" onClick={clearAll} className="h-10 px-4 rounded-full border border-border text-sm font-semibold text-ink hover:bg-surface-muted cursor-pointer">
                    Clear search
                  </button>
                ) : (
                  <p className="text-sm text-ink-muted">Start one and share it with the people who care.</p>
                )}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {campaigns.map((c) => (
                    <FundraiserCard key={c.id} campaign={c} href={c.sharePath} showStatus={filters.includeFinished} />
                  ))}
                </div>
                {hasMore && (
                  <div className="flex justify-center">
                    <button
                      type="button"
                      onClick={() => void load(filters, page + 1)}
                      disabled={loadingMore}
                      className="h-12 px-6 rounded-full border border-border text-base font-semibold text-ink hover:bg-surface-muted disabled:opacity-60 cursor-pointer"
                    >
                      {loadingMore ? 'Loading…' : 'Show more'}
                    </button>
                  </div>
                )}
                {error && <p className="text-sm text-danger text-center">More fundraisers could not load. Try again.</p>}
              </>
            )}
          </>
        )}
      </main>

      <footer className="border-t border-border pb-24 lg:pb-0">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-6 flex flex-wrap items-center justify-between gap-3 text-sm text-ink-muted">
          <span>Organisers choose whether their fundraiser shows here.</span>
          <nav className="flex gap-4" aria-label="About Anbarr Pay">
            <a href="/help" className="hover:text-ink">Help</a>
            <a href="/terms" className="hover:text-ink">Terms</a>
            <a href="/privacy" className="hover:text-ink">Privacy</a>
          </nav>
        </div>
      </footer>
    </div>
  );
};
