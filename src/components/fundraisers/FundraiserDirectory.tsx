import React, { useEffect, useState } from 'react';
import { MainLink } from '../ui';
import { type Filters, FundraiserSearch, ORDERS } from './FundraiserSearch';
import { PublicPage } from './PublicPage';
import { CATEGORIES } from './shared';

/** What people look for is in the address, so a search can be sent to somebody: /fundraisers?q=bo&category=Medical */
function filtersInAddress(): Filters {
  const params = new URLSearchParams(window.location.search);
  const kind = params.get('category')?.toLowerCase();
  return {
    q: (params.get('q') ?? '').slice(0, 80),
    kind: CATEGORIES.find(({ id }) => id.toLowerCase() === kind)?.id ?? null,
    order: ORDERS.find(({ id }) => id === params.get('sort'))?.id ?? 'newest',
    closed: params.get('show') === 'all',
  };
}

function putInAddress({ q, kind, order, closed }: Filters) {
  const params = new URLSearchParams();
  if (q.trim()) params.set('q', q.trim());
  if (kind) params.set('category', kind);
  if (order !== 'newest') params.set('sort', order);
  if (closed) params.set('show', 'all');
  const query = params.toString();
  window.history.replaceState(window.history.state, '', `/fundraisers${query ? `?${query}` : ''}`);
}

/** anbarrpay.com/fundraisers: anybody, signed in or not, can look for a fundraiser to give to. */
export const FundraiserDirectory: React.FC = () => {
  const [filters, setFilters] = useState(filtersInAddress);

  useEffect(() => {
    document.title = 'Fundraisers | Anbarr Pay';
  }, []);
  useEffect(() => putInAddress(filters), [filters]);

  return (
    <PublicPage signInHref="/">
      <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
        <h1 className="font-display text-[1.75rem] leading-tight font-bold text-ink">Fundraisers</h1>
        <p className="mt-2 max-w-xl text-base text-ink-muted">Help someone pay a hospital bill, school fees or a funeral. Give from Anbarr Pay, Orange Money or Afrimoney.</p>
        <div className="mt-5 sm:max-w-xs">
          <MainLink href="/?fundraisers=start">Start a fundraiser</MainLink>
        </div>
        <div className="mt-8">
          <FundraiserSearch filters={filters} onFilters={setFilters} />
        </div>
      </div>
    </PublicPage>
  );
};
