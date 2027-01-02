import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import type { FundraiserCampaign, FundraiserCategory } from '../../types';
import { Empty, Icon, inputLook, Notice, QuietButton, Switch, Waiting } from '../ui';
import { CATEGORIES, FundraiserCard } from './shared';

export interface Filters {
  q: string;
  kind: FundraiserCategory | null;
  order: 'newest' | 'ending' | 'raised';
  /** The ones that are closed too. */
  closed: boolean;
}

export const NO_FILTERS: Filters = { q: '', kind: null, order: 'newest', closed: false };

export const ORDERS: Array<{ id: Filters['order']; label: string }> = [
  { id: 'newest', label: 'Newest first' },
  { id: 'ending', label: 'Ending soon' },
  { id: 'raised', label: 'Most raised' },
];

/** With this many or fewer, people simply look at all of them. */
const FEW = 8;

interface FundraiserSearchProps {
  filters: Filters;
  onFilters: (next: Filters) => void;
  /** In the wallet, one opens right there. Without this, each is a link to its own page. */
  onOpen?: (id: string) => void;
  /** Their own, which the page shows already. */
  without?: FundraiserCampaign[];
}

/** The fundraisers whose organisers let anybody find them. */
export const FundraiserSearch: React.FC<FundraiserSearchProps> = ({ filters, onFilters, onOpen, without = [] }) => {
  const [typed, setTyped] = useState(filters.q);
  const [found, setFound] = useState<{ campaigns: FundraiserCampaign[]; total: number; page: number; hasMore: boolean } | null>(null);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState(false);
  /** Only the answer to the last question counts. */
  const asked = useRef(0);

  const load = useCallback(async (by: Filters, page: number) => {
    const mine = ++asked.current;
    setBusy(true);
    setProblem(false);
    try {
      const res = await api.browseFundraisers({ q: by.q, category: by.kind, sort: by.order, show: by.closed ? 'all' : 'open', page });
      if (mine !== asked.current) return;
      setFound((before) => {
        const earlier = page > 1 ? (before?.campaigns ?? []) : [];
        const more = res.campaigns.filter((one) => !earlier.some((had) => had.id === one.id));
        return { campaigns: [...earlier, ...more], total: res.total, page: res.page, hasMore: res.hasMore };
      });
    } catch {
      if (mine === asked.current) setProblem(true);
    } finally {
      if (mine === asked.current) setBusy(false);
    }
  }, []);

  useEffect(() => void load(filters, 1), [filters, load]);

  // It looks while people type, once they pause.
  useEffect(() => {
    if (typed === filters.q) return;
    const timer = window.setTimeout(() => onFilters({ ...filters, q: typed }), 350);
    return () => window.clearTimeout(timer);
  }, [typed, filters, onFilters]);

  const narrowed = filters.q.trim() !== '' || filters.kind !== null || filters.closed;
  const shown = (found?.campaigns ?? []).filter((one) => !without.some((own) => own.id === one.id));
  const canSearch = !onOpen || narrowed || (found?.total ?? 0) > FEW;

  return (
    <div className="space-y-4">
      {canSearch && (
        <form
          role="search"
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            onFilters({ ...filters, q: typed });
          }}
        >
          <div className="relative">
            <Icon name="search" className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-[24px] text-ink-muted" />
            <input
              type="search"
              aria-label="Search fundraisers"
              value={typed}
              onChange={(e) => setTyped(e.target.value.slice(0, 80))}
              placeholder="A name, a town or a cause"
              autoComplete="off"
              className={`${inputLook} pl-13`}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <select
              aria-label="Kind"
              value={filters.kind ?? ''}
              onChange={(e) => onFilters({ ...filters, kind: (e.target.value || null) as FundraiserCategory | null })}
              className={inputLook}
            >
              <option value="">All kinds</option>
              {CATEGORIES.map(({ id }) => (
                <option key={id}>{id}</option>
              ))}
            </select>
            <select
              aria-label="Order"
              value={filters.order}
              onChange={(e) => onFilters({ ...filters, order: e.target.value as Filters['order'] })}
              className={inputLook}
            >
              {ORDERS.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center justify-between gap-3">
            <p className="text-base text-ink-muted" aria-live="polite">
              {found && !busy && `${found.total.toLocaleString('en-US')} ${found.total === 1 ? 'fundraiser' : 'fundraisers'}`}
            </p>
            <label className="flex items-center gap-3 text-base text-ink">
              Closed ones too
              <Switch on={filters.closed} label="Show closed ones too" onChange={() => onFilters({ ...filters, closed: !filters.closed })} />
            </label>
          </div>
        </form>
      )}

      {problem ? (
        <>
          <Notice tone="bad">Fundraisers could not load. Check your internet.</Notice>
          <QuietButton onClick={() => void load(filters, 1)}>Try again</QuietButton>
        </>
      ) : !found ? (
        <div className="py-8">
          <Waiting>Looking for fundraisers…</Waiting>
        </div>
      ) : shown.length === 0 && !busy ? (
        <>
          <Empty>{narrowed ? 'Nothing like that. Try another word.' : 'Nobody else is raising money right now.'}</Empty>
          {narrowed && (
            <QuietButton
              onClick={() => {
                setTyped('');
                onFilters(NO_FILTERS);
              }}
            >
              Show all of them
            </QuietButton>
          )}
        </>
      ) : (
        <>
          <div className={onOpen ? 'space-y-4' : 'grid gap-4 sm:grid-cols-2 lg:grid-cols-3'}>
            {shown.map((one) => (
              <FundraiserCard
                key={one.id}
                campaign={one}
                showStatus={filters.closed}
                {...(onOpen ? { onOpen: () => onOpen(one.id) } : { href: one.sharePath })}
              />
            ))}
          </div>
          {found.hasMore && (
            <QuietButton busy={busy && 'One moment…'} onClick={() => void load(filters, found.page + 1)}>
              Show more
            </QuietButton>
          )}
        </>
      )}
    </div>
  );
};
