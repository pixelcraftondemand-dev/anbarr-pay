import React, { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import type { LedgerTransaction, ScreenProps } from '../../types';
import { PaymentRow } from '../PaymentRow';
import { Empty, Icon, inputLook, List, Notice, Page, QuietButton, Waiting } from '../ui';

const FILTERS = [
  { id: '', label: 'All' },
  { id: 'credit', label: 'Money in' },
  { id: 'debit', label: 'Money out' },
];
const A_PAGE = 20;

/** Every payment, newest first, with one box to search by name, number or note. */
export const ActivityScreen: React.FC<ScreenProps> = ({ snapshot, onOpen, onBack }) => {
  const [filter, setFilter] = useState('');
  const [q, setQ] = useState('');
  const [payments, setPayments] = useState<LedgerTransaction[] | null>(null);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const asked = useRef(0);

  const load = async (offset: number) => {
    const mine = ++asked.current;
    setLoading(true);
    setProblem(null);
    try {
      const page = await api.getTransactions({ limit: A_PAGE, offset, q: q.trim(), filter });
      if (mine !== asked.current) return;
      setPayments((before) => (offset ? [...(before ?? []), ...page.transactions] : page.transactions));
      setMore(page.hasMore);
    } catch (err) {
      if (mine === asked.current) setProblem(err instanceof Error ? err.message : 'That did not work. Please try again.');
    } finally {
      if (mine === asked.current) setLoading(false);
    }
  };

  // A new payment changes the wallet's version, so the list is never behind the balance.
  useEffect(() => {
    const timer = window.setTimeout(() => void load(0), q ? 350 : 0);
    return () => window.clearTimeout(timer);
  }, [q, filter, snapshot.version]);

  return (
    <Page title="Your payments" onBack={onBack}>
      <div className="space-y-5">
        <div className="relative">
          <Icon name="search" className="pointer-events-none absolute top-4 left-4 text-[24px] text-ink-subtle" />
          <input
            type="search"
            aria-label="Search your payments"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search a name or number"
            className={`${inputLook} pl-13`}
          />
        </div>
        <div className="flex gap-2" role="group" aria-label="Show">
          {FILTERS.map((one) => (
            <button
              key={one.id}
              type="button"
              aria-pressed={filter === one.id}
              onClick={() => setFilter(one.id)}
              className={`min-h-12 rounded-full border px-4 text-base font-semibold cursor-pointer ${
                filter === one.id ? 'border-primary bg-primary-soft text-primary' : 'border-border-strong bg-surface-card text-ink'
              }`}
            >
              {one.label}
            </button>
          ))}
        </div>

        {problem && (
          <>
            <Notice tone="bad">{problem}</Notice>
            <QuietButton onClick={() => void load(0)}>Try again</QuietButton>
          </>
        )}
        {!payments && !problem && <Waiting>One moment…</Waiting>}
        {payments?.length === 0 && (
          <Empty>{q.trim() ? `Nothing found for “${q.trim()}”.` : filter ? 'Nothing here yet.' : 'Your payments will show here.'}</Empty>
        )}
        {payments && payments.length > 0 && (
          <List>
            {payments.map((tx) => (
              <PaymentRow key={tx.id} tx={tx} onOpen={(transaction) => onOpen('receipt', { transaction })} />
            ))}
          </List>
        )}
        {more && (
          <QuietButton busy={loading && 'One moment…'} onClick={() => void load(payments?.length ?? 0)}>
            Show more
          </QuietButton>
        )}
      </div>
    </Page>
  );
};
