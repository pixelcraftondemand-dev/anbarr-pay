import { ArrowLeft, ChevronRight, CircleAlert, Info, ShieldCheck, Siren, TriangleAlert, type LucideIcon } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { formatSLE, getAuthToken } from '../../lib/api';

/** The owner's console. It only draws what the server sends; the server decides who may see it. */

type Severity = 'critical' | 'high' | 'medium' | 'low';

interface Alert {
  id: string;
  unit: string;
  severity: Severity;
  title: string;
  detail: string;
  advice: string;
  userId: string | null;
  handle: string | null;
  ip: string | null;
  status: string;
  resolution: string | null;
  note: string | null;
  hits: number;
  firstAt: number;
  lastAt: number;
}

interface Account {
  id: string;
  name: string;
  handle: string;
  email: string;
  phone: string;
  role: string;
  tier: string;
  idReference: string | null;
  balance: number;
  reserved: number;
  createdAt: string;
  hold: { reason: string; at: number } | null;
  alerts?: number;
}

interface Payment {
  id: string;
  userId: string;
  handle: string | null;
  type: string;
  status: string;
  direction: 'credit' | 'debit';
  channel: string;
  amount: number;
  fee: number;
  counterparty: string;
  createdAt: string;
}

interface Day {
  day: string;
  signups: number;
  payments: number;
  paid: number;
  toppedUp: number;
  cashedOut: number;
  fees: number;
}

interface Overview {
  accounts: { total: number; today: number; merchants: number; onHold: number };
  customerMoney: number;
  pendingMovements: number;
  alerts: Record<Severity, number>;
  days: Day[];
  team: Array<{ id: string; name: string; watches: string; open: number }>;
  lastMoneyCheck: number | null;
  idChecksWaiting?: number;
}

interface AdminLoan {
  id: string;
  status: 'waiting' | 'running' | 'finished' | 'declined' | 'cancelled';
  amount: number;
  paid: number;
  late: number;
  business: string;
  lenderName: string | null;
  borrowerId: string;
  borrowerName: string;
  createdAt: string;
}

interface AccountDetail {
  /** May approve loans from their wallet. */
  lender: boolean;
  account: Account;
  idCheck?: { status: 'pending' | 'verified' | 'rejected'; note: string | null; submittedAt: number } | null;
  payments: Payment[];
  events: Array<{ type: string; outcome: string; detail: string; createdAt: string }>;
  alerts: Alert[];
}

interface LogEntry {
  id: string;
  admin: string;
  action: string;
  target: string | null;
  detail: string;
  at: number;
}

type Call = <T>(path: string, init?: { method: string; body?: unknown }) => Promise<T>;

const TABS = ['Overview', 'Alerts', 'Accounts', 'Payments', 'Fundraisers', 'Loans', 'Log'] as const;
type Tab = (typeof TABS)[number];

const SEVERITY: Record<Severity, { label: string; icon: LucideIcon; tone: string }> = {
  critical: { label: 'Urgent', icon: Siren, tone: 'bg-danger text-surface-card' },
  high: { label: 'High', icon: TriangleAlert, tone: 'bg-danger-soft text-danger' },
  medium: { label: 'Medium', icon: CircleAlert, tone: 'bg-warning-soft text-warning' },
  low: { label: 'Low', icon: Info, tone: 'bg-surface-muted text-ink-muted' },
};

const when = (value: string | number) =>
  new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const words = (value: string) => value.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

const card = 'rounded-2xl border border-border bg-surface-card';
const quietButton =
  'h-10 px-4 rounded-xl border border-border-strong text-sm font-semibold text-ink hover:bg-surface-muted cursor-pointer disabled:opacity-50';
const primaryButton =
  'h-10 px-4 rounded-xl bg-primary text-on-primary text-sm font-semibold hover:bg-primary-hover cursor-pointer disabled:opacity-50';
const dangerButton =
  'h-10 px-4 rounded-xl bg-danger text-surface-card text-sm font-semibold hover:opacity-90 cursor-pointer disabled:opacity-50';

const Empty: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="px-5 py-12 text-center text-sm text-ink-muted">{children}</p>
);

/** Loads one server path, and again whenever it changes or `reload` is called. */
function useLoaded<T>(call: Call, path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let current = true;
    call<T>(path)
      .then((next) => {
        if (!current) return;
        setData(next);
        setError('');
      })
      .catch((err: Error) => current && setError(err.message));
    return () => {
      current = false;
    };
  }, [call, path, turn]);
  return { data, error, reload: useCallback(() => setTurn((t) => t + 1), []) };
}

// ---------------- charts ----------------

const DailyBars: React.FC<{
  title: string;
  days: Day[];
  value: (d: Day) => number;
  format: (n: number) => string;
}> = ({ title, days, value, format }) => {
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(1, ...days.map(value));
  const shown = active === null ? null : days[active];
  const dayLabel = (d: Day) => new Date(`${d.day}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const total = days.reduce((sum, d) => sum + value(d), 0);
  return (
    <figure className={`${card} p-5`}>
      <figcaption className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-semibold text-ink">{title}</span>
        <span className="text-sm text-ink-muted tabular-nums" aria-live="polite">
          {shown ? `${dayLabel(shown)}: ${format(value(shown))}` : `${format(total)} in 14 days`}
        </span>
      </figcaption>
      <div className="mt-4 flex h-28 items-stretch border-b border-border-strong" onMouseLeave={() => setActive(null)}>
        {days.map((d, i) => (
          <button
            key={d.day}
            type="button"
            aria-label={`${dayLabel(d)}: ${format(value(d))}`}
            onMouseEnter={() => setActive(i)}
            onFocus={() => setActive(i)}
            onBlur={() => setActive(null)}
            onClick={() => setActive(i)}
            className="flex flex-1 items-end justify-center px-px focus-visible:outline-2 focus-visible:outline-primary"
          >
            <span
              className={`w-full max-w-5 rounded-t bg-primary transition-opacity ${active !== null && active !== i ? 'opacity-40' : ''}`}
              style={{ height: value(d) === 0 ? 0 : `max(3px, ${(value(d) / max) * 100}%)` }}
            />
          </button>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-xs text-ink-subtle">
        <span>{dayLabel(days[0])}</span>
        <span>Today</span>
      </div>
    </figure>
  );
};

// ---------------- alerts ----------------

const AlertRow: React.FC<{
  alert: Alert;
  call: Call;
  onChanged: () => void;
  onOpenAccount?: (id: string) => void;
}> = ({ alert, call, onChanged, onOpenAccount }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const look = SEVERITY[alert.severity] ?? SEVERITY.low;
  const close = async (resolution: 'harmless' | 'confirmed') => {
    setBusy(true);
    try {
      await call(`/alerts/${alert.id}/close`, { method: 'POST', body: { resolution } });
      onChanged();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <li className="p-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${look.tone}`}>
          <look.icon aria-hidden size={14} />
          {look.label}
        </span>
        <span className="text-xs text-ink-subtle">
          {alert.unit} · {when(alert.lastAt)}
          {alert.hits > 1 ? ` · seen ${alert.hits} times` : ''}
        </span>
      </div>
      <h3 className="mt-2.5 font-display text-base font-semibold text-ink">{alert.title}</h3>
      <p className="mt-1 max-w-[68ch] text-sm text-ink-muted">{alert.detail}</p>
      {alert.status === 'closed' ? (
        <p className="mt-2 text-sm text-ink-muted">
          Closed as {alert.resolution === 'confirmed' ? 'a real problem' : 'harmless'}.
        </p>
      ) : (
        <p className="mt-2 max-w-[68ch] text-sm text-ink">{alert.advice}</p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {alert.userId && onOpenAccount && (
          <button type="button" className={quietButton} onClick={() => onOpenAccount(alert.userId!)}>
            Open {alert.handle ?? 'account'}
          </button>
        )}
        {alert.status !== 'closed' && (
          <>
            <button type="button" disabled={busy} className={quietButton} onClick={() => close('harmless')}>
              Harmless
            </button>
            <button type="button" disabled={busy} className={quietButton} onClick={() => close('confirmed')}>
              Real, dealt with
            </button>
          </>
        )}
        {alert.ip && <span className="ml-auto font-mono text-xs text-ink-subtle">{alert.ip}</span>}
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
    </li>
  );
};

const Alerts: React.FC<{ call: Call; onOpenAccount: (id: string) => void }> = ({ call, onOpenAccount }) => {
  const [closed, setClosed] = useState(false);
  const { data, error, reload } = useLoaded<{ alerts: Alert[]; more: boolean }>(
    call, `/alerts?status=${closed ? 'closed' : 'open'}`,
  );
  return (
    <section className={card}>
      <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
        <h2 className="font-display text-lg font-semibold text-ink">{closed ? 'Closed alerts' : 'Open alerts'}</h2>
        <button type="button" className={quietButton} onClick={() => setClosed((c) => !c)}>
          {closed ? 'Show open' : 'Show closed'}
        </button>
      </div>
      {error && <Empty>{error}</Empty>}
      {data && data.alerts.length === 0 && <Empty>{closed ? 'Nothing has been closed yet.' : 'Nothing needs your attention.'}</Empty>}
      <ul className="divide-y divide-border">
        {data?.alerts.map((a) => (
          <AlertRow key={a.id} alert={a} call={call} onChanged={reload} onOpenAccount={onOpenAccount} />
        ))}
      </ul>
    </section>
  );
};

// ---------------- fundraisers ----------------

interface AdminFundraiser {
  id: string;
  organiserId: string;
  creatorName: string;
  creatorHandle: string;
  title: string;
  story: string;
  status: 'active' | 'paused' | 'completed' | 'taken_down';
  goalAmount: number;
  raisedAmount: number;
  availableBalance: number;
  contributorCount: number;
  reportCount: number;
  takedownReason: string | null;
  sharePath: string;
  createdAt: string;
}

interface FundraiserReport {
  id: string;
  reason: string;
  details: string;
  status: 'open' | 'closed';
  createdAt: string;
}

const FundraiserRow: React.FC<{ f: AdminFundraiser; call: Call; onChanged: () => void; onOpenAccount: (id: string) => void }> = ({
  f,
  call,
  onChanged,
  onOpenAccount,
}) => {
  const [open, setOpen] = useState(false);
  const [reports, setReports] = useState<FundraiserReport[] | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const act = async (action: 'pause' | 'take-down' | 'restore') => {
    setBusy(true);
    setError('');
    try {
      await call(`/fundraisers/${f.id}/${action}`, { method: 'POST', body: { reason } });
      setReason('');
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };
  const toggle = async () => {
    setOpen((o) => !o);
    if (!reports) {
      try {
        setReports((await call<{ reports: FundraiserReport[] }>(`/fundraisers/${f.id}/reports`)).reports);
      } catch {
        setReports([]);
      }
    }
  };
  const tone =
    f.status === 'taken_down' ? 'bg-danger-soft text-danger' : f.status === 'paused' ? 'bg-warning-soft text-warning' : f.status === 'active' ? 'bg-success-soft text-success' : 'bg-surface-muted text-ink-muted';
  return (
    <li className="px-5 py-4">
      <button type="button" onClick={() => void toggle()} className="w-full text-left flex items-start justify-between gap-3 cursor-pointer">
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-ink truncate">{f.title}</span>
          <span className="block mt-0.5 text-xs text-ink-subtle">
            {f.creatorHandle} · {formatSLE(f.raisedAmount)} of {formatSLE(f.goalAmount)} · holds {formatSLE(f.availableBalance)} · {f.contributorCount} donations · {when(f.createdAt)}
          </span>
        </span>
        <span className="flex items-center gap-2 shrink-0">
          {f.reportCount > 0 && <span className="rounded-full bg-danger-soft px-2 py-0.5 text-xs font-semibold text-danger">{f.reportCount} reports</span>}
          <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${tone}`}>{words(f.status)}</span>
          <ChevronRight className={`h-4 w-4 text-ink-subtle transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
        </span>
      </button>
      {open && (
        <div className="mt-3 space-y-3">
          <p className="text-sm text-ink whitespace-pre-line line-clamp-6">{f.story}</p>
          <div className="flex flex-wrap gap-2 text-xs">
            <a href={f.sharePath} target="_blank" rel="noopener noreferrer" className="text-primary font-semibold">Open public page</a>
            <button type="button" className="text-primary font-semibold cursor-pointer" onClick={() => onOpenAccount(f.organiserId)}>Organiser's account</button>
          </div>
          {f.takedownReason && <p className="text-xs text-danger">Taken down: {f.takedownReason}</p>}
          <div>
            <p className="text-xs font-semibold text-ink-muted mb-1">Reports</p>
            {!reports ? (
              <p className="text-xs text-ink-subtle">Loading…</p>
            ) : reports.length === 0 ? (
              <p className="text-xs text-ink-subtle">No reports.</p>
            ) : (
              <ul className="space-y-1.5">
                {reports.map((r) => (
                  <li key={r.id} className="text-xs text-ink">
                    <strong>{words(r.reason)}</strong> · {when(r.createdAt)}{r.status === 'closed' ? ' · closed' : ''}
                    {r.details && <span className="block text-ink-muted">{r.details}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input aria-label="Why (the organiser sees this when taken down)"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={200}
              placeholder="Why (the organiser sees this when taken down)"
              className="h-10 min-w-0 flex-1 rounded-xl border border-border-strong bg-surface-card px-3 text-sm text-ink"
            />
            {f.status === 'active' && (
              <button type="button" className={quietButton} disabled={busy} onClick={() => void act('pause')}>Pause</button>
            )}
            {f.status !== 'taken_down' ? (
              <button type="button" className={dangerButton} disabled={busy || reason.trim().length < 4} onClick={() => void act('take-down')}>Take down</button>
            ) : (
              <button type="button" className={primaryButton} disabled={busy} onClick={() => void act('restore')}>Restore (paused)</button>
            )}
          </div>
          {error && <p className="text-xs text-danger">{error}</p>}
        </div>
      )}
    </li>
  );
};

const Fundraisers: React.FC<{ call: Call; onOpenAccount: (id: string) => void }> = ({ call, onOpenAccount }) => {
  const [filter, setFilter] = useState<'reported' | 'all' | 'taken_down'>('reported');
  const { data, error, reload } = useLoaded<{ fundraisers: AdminFundraiser[] }>(call, `/fundraisers?filter=${filter}`);
  return (
    <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
        <h2 className="font-display text-lg font-semibold text-ink">Fundraisers</h2>
        <div className="flex gap-2">
          {(['reported', 'all', 'taken_down'] as const).map((f) => (
            <button key={f} type="button" className={filter === f ? primaryButton : quietButton} onClick={() => setFilter(f)}>
              {f === 'reported' ? 'Reported' : f === 'all' ? 'All' : 'Taken down'}
            </button>
          ))}
        </div>
      </div>
      {error && <Empty>{error}</Empty>}
      {data && data.fundraisers.length === 0 && (
        <Empty>{filter === 'reported' ? 'Nobody has reported a fundraiser.' : 'No fundraisers here.'}</Empty>
      )}
      <ul className="divide-y divide-border">
        {data?.fundraisers.map((f) => (
          <FundraiserRow key={f.id} f={f} call={call} onChanged={reload} onOpenAccount={onOpenAccount} />
        ))}
      </ul>
    </section>
  );
};

// ---------------- loans ----------------

const LOAN_WORDS: Record<AdminLoan['status'], string> = { waiting: 'Waiting for a lender', running: 'Being paid back', finished: 'Paid back', declined: 'Not approved', cancelled: 'Cancelled' };

const Loans: React.FC<{ call: Call; onOpenAccount: (id: string) => void }> = ({ call, onOpenAccount }) => {
  const { data, error } = useLoaded<{ lenders: number; loans: AdminLoan[] }>(call, '/loans');
  return (
    <section className={card}>
      <div className="border-b border-border px-5 py-4">
        <h2 className="font-display text-lg font-semibold text-ink">Loans</h2>
        {data && (
          <p className="mt-0.5 text-sm text-ink-muted">
            {data.lenders === 0 ? 'No lender yet, so nobody can answer requests. Open a verified account and choose Make a lender.' : `${data.lenders} lender${data.lenders === 1 ? '' : 's'} can answer requests.`}
          </p>
        )}
      </div>
      {error && <Empty>{error}</Empty>}
      {data?.loans.length === 0 && <Empty>Nobody has asked for a loan yet.</Empty>}
      <ul className="divide-y divide-border">
        {data?.loans.map((l) => (
          <li key={l.id} className="flex items-center justify-between gap-4 px-5 py-3.5">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-ink">
                <button type="button" onClick={() => onOpenAccount(l.borrowerId)} className="text-primary hover:underline cursor-pointer">{l.borrowerName}</button>
                {l.business && <span className="font-medium"> · {l.business}</span>}
              </p>
              <p className={`mt-0.5 truncate text-xs ${l.late > 0 ? 'text-danger' : 'text-ink-subtle'}`}>
                {when(l.createdAt)} · {LOAN_WORDS[l.status]}{l.lenderName ? ` · ${l.lenderName}` : ''}{l.late > 0 ? ` · ${formatSLE(l.late)} late` : ''}
              </p>
            </div>
            <p className="shrink-0 text-right text-sm font-semibold tabular-nums text-ink">
              {formatSLE(l.amount)}
              {l.status === 'running' && <span className="block text-xs font-medium text-ink-subtle">{formatSLE(l.paid)} back</span>}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
};

// ---------------- payments ----------------

const PaymentList: React.FC<{ payments: Payment[]; showOwner?: boolean; onOpenAccount?: (id: string) => void }> = ({
  payments, showOwner, onOpenAccount,
}) => (
  <ul className="divide-y divide-border">
    {payments.map((p) => (
      <li key={p.id} className="flex items-center justify-between gap-4 px-5 py-3.5">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-ink">
            {words(p.type)} · <span className="font-medium">{p.counterparty}</span>
          </p>
          <p className="mt-0.5 truncate text-xs text-ink-subtle">
            {showOwner && p.handle && onOpenAccount && (
              <button type="button" onClick={() => onOpenAccount(p.userId)} className="mr-1.5 font-semibold text-primary hover:underline cursor-pointer">
                {p.handle}
              </button>
            )}
            {when(p.createdAt)} · {words(p.channel)}
            {p.status !== 'completed' ? ` · ${words(p.status)}` : ''}
          </p>
        </div>
        <p className={`shrink-0 text-sm font-semibold tabular-nums ${p.direction === 'credit' ? 'text-success' : 'text-ink'}`}>
          {p.direction === 'credit' ? '+' : '−'}{formatSLE(p.amount)}
        </p>
      </li>
    ))}
  </ul>
);

const Pager: React.FC<{ offset: number; more: boolean; onMove: (offset: number) => void }> = ({ offset, more, onMove }) =>
  offset === 0 && !more ? null : (
    <div className="flex justify-end gap-2 border-t border-border px-5 py-3">
      <button type="button" className={quietButton} disabled={offset === 0} onClick={() => onMove(Math.max(0, offset - 25))}>Newer</button>
      <button type="button" className={quietButton} disabled={!more} onClick={() => onMove(offset + 25)}>Older</button>
    </div>
  );

const Payments: React.FC<{ call: Call; onOpenAccount: (id: string) => void }> = ({ call, onOpenAccount }) => {
  const [offset, setOffset] = useState(0);
  const { data, error } = useLoaded<{ payments: Payment[]; more: boolean }>(call, `/payments?offset=${offset}`);
  return (
    <section className={card}>
      <h2 className="border-b border-border px-5 py-4 font-display text-lg font-semibold text-ink">All payments</h2>
      {error && <Empty>{error}</Empty>}
      {data?.payments.length === 0 && <Empty>No payments yet.</Empty>}
      {data && <PaymentList payments={data.payments} showOwner onOpenAccount={onOpenAccount} />}
      {data && <Pager offset={offset} more={data.more} onMove={setOffset} />}
    </section>
  );
};

// ---------------- accounts ----------------

const Accounts: React.FC<{ call: Call; onOpenAccount: (id: string) => void }> = ({ call, onOpenAccount }) => {
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setQuery(typed.trim());
      setOffset(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [typed]);
  const { data, error } = useLoaded<{ accounts: Account[]; more: boolean }>(
    call, `/accounts?q=${encodeURIComponent(query)}&offset=${offset}`,
  );
  return (
    <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
        <h2 className="font-display text-lg font-semibold text-ink">Accounts</h2>
        <input
          type="search"
          aria-label="Search accounts"
          placeholder="Name, @name, phone or email"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          className="h-10 w-full rounded-xl border border-border-strong bg-surface px-3.5 text-sm text-ink placeholder:text-ink-subtle focus:outline-2 focus:outline-primary sm:w-72"
        />
      </div>
      {error && <Empty>{error}</Empty>}
      {data?.accounts.length === 0 && <Empty>No account matches.</Empty>}
      <ul className="divide-y divide-border">
        {data?.accounts.map((a) => (
          <li key={a.id}>
            <button
              type="button"
              onClick={() => onOpenAccount(a.id)}
              className="flex w-full items-center justify-between gap-4 px-5 py-3.5 text-left hover:bg-surface-muted cursor-pointer focus-visible:outline-2 focus-visible:outline-primary"
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold text-ink">
                  {a.name} <span className="font-normal text-ink-muted">{a.handle}</span>
                </span>
                <span className="mt-0.5 block truncate text-xs text-ink-subtle">
                  {a.role === 'merchant' ? 'Merchant' : 'Customer'} · joined {when(a.createdAt)}
                </span>
              </span>
              <span className="shrink-0 text-right">
                <span className="block text-sm font-semibold tabular-nums text-ink">{formatSLE(a.balance)}</span>
                {a.hold ? (
                  <span className="text-xs font-semibold text-danger">On hold</span>
                ) : a.alerts ? (
                  <span className="text-xs font-semibold text-warning">{a.alerts} open alert{a.alerts === 1 ? '' : 's'}</span>
                ) : null}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {data && <Pager offset={offset} more={data.more} onMove={setOffset} />}
    </section>
  );
};

const AccountView: React.FC<{ call: Call; id: string; onBack: () => void }> = ({ call, id, onBack }) => {
  const { data, error, reload } = useLoaded<AccountDetail>(call, `/accounts/${encodeURIComponent(id)}`);
  const [asking, setAsking] = useState<'hold' | 'limits' | 'lender' | null>(null);
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const act = async (path: string, method: string, body?: unknown) => {
    setBusy(true);
    setProblem('');
    try {
      await call(`/accounts/${encodeURIComponent(id)}${path}`, { method, body });
      setAsking(null);
      setReason('');
      reload();
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const back = (
    <button type="button" onClick={onBack} className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline cursor-pointer">
      <ArrowLeft aria-hidden size={18} /> All accounts
    </button>
  );
  if (!data) return <div className="space-y-4">{back}<section className={card}><Empty>{error || 'Loading…'}</Empty></section></div>;
  const a = data.account;
  const facts: Array<[string, string]> = [
    ['Phone', a.phone || 'None'],
    ['Email', a.email],
    ['Limits', a.tier === 'verified' ? 'Verified' : 'Standard'],
    ['Lender', data.lender ? 'Yes' : 'No'],
    ['ID number given', a.idReference ?? 'None'],
    ['ID check', !data.idCheck ? 'None sent' : data.idCheck.status === 'pending' ? 'Waiting for you'
      : data.idCheck.status === 'verified' ? 'Approved' : `Declined${data.idCheck.note ? `: ${data.idCheck.note}` : ''}`],
    ['Set aside', formatSLE(a.reserved)],
    ['Joined', when(a.createdAt)],
    ['Account ID', a.id],
  ];
  return (
    <div className="space-y-5">
      {back}
      <section className={`${card} p-5 sm:p-6`}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl font-semibold text-ink">{a.name}</h2>
            <p className="text-sm text-ink-muted">{a.handle} · {a.role === 'merchant' ? 'Merchant' : 'Customer'}</p>
          </div>
          <p className="font-display text-2xl font-semibold tabular-nums text-ink">{formatSLE(a.balance)}</p>
        </div>
        {a.hold && (
          <p className="mt-4 rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
            <strong>On hold since {when(a.hold.at)}.</strong> {a.hold.reason}
          </p>
        )}
        <dl className="mt-5 grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
          {facts.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-4 border-b border-border pb-2.5">
              <dt className="text-ink-muted">{label}</dt>
              <dd className="break-all text-right font-medium text-ink">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-5 flex flex-wrap gap-2">
          {a.hold ? (
            <button type="button" disabled={busy} className={quietButton} onClick={() => act('/hold', 'DELETE')}>Remove hold</button>
          ) : (
            <button type="button" className={dangerButton} onClick={() => setAsking('hold')}>Put on hold</button>
          )}
          {a.tier === 'verified' && (
            <button type="button" className={quietButton} onClick={() => setAsking('limits')}>Return to standard limits</button>
          )}
          {(data.lender || a.tier === 'verified') && (
            <button type="button" className={quietButton} onClick={() => setAsking('lender')}>{data.lender ? 'Stop as lender' : 'Make a lender'}</button>
          )}
        </div>
        {asking === 'hold' && (
          <form
            className="mt-4 space-y-3 rounded-xl bg-surface-muted p-4"
            onSubmit={(e) => {
              e.preventDefault();
              void act('/hold', 'POST', { reason });
            }}
          >
            <label className="block text-sm font-semibold text-ink" htmlFor="hold-reason">
              Why are you holding {a.handle}? They will be signed out and cannot sign in or pay.
            </label>
            <input
              id="hold-reason"
              required
              minLength={4}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="h-11 w-full rounded-xl border border-border-strong bg-surface-card px-3.5 text-sm text-ink focus:outline-2 focus:outline-primary"
            />
            <div className="flex gap-2">
              <button type="submit" disabled={busy} className={dangerButton}>Put on hold</button>
              <button type="button" className={quietButton} onClick={() => setAsking(null)}>Cancel</button>
            </div>
          </form>
        )}
        {asking === 'lender' && (
          <div className="mt-4 space-y-3 rounded-xl bg-surface-muted p-4">
            <p className="text-sm text-ink">
              {data.lender
                ? `${a.handle} will not see loan requests any more. Loans they already gave are still paid back to them.`
                : `${a.handle} will see the name, phone number and request of everyone asking for a loan, and can lend from their own wallet. Only do this for a lender the Bank of Sierra Leone has licensed.`}
            </p>
            <div className="flex gap-2">
              <button type="button" disabled={busy} className={data.lender ? dangerButton : primaryButton} onClick={() => act('/lender', data.lender ? 'DELETE' : 'POST')}>{data.lender ? 'Stop as lender' : 'Make a lender'}</button>
              <button type="button" className={quietButton} onClick={() => setAsking(null)}>Cancel</button>
            </div>
          </div>
        )}
        {asking === 'limits' && (
          <div className="mt-4 space-y-3 rounded-xl bg-surface-muted p-4">
            <p className="text-sm text-ink">{a.handle} will go back to the lower payment limits. Their money is not touched.</p>
            <div className="flex gap-2">
              <button type="button" disabled={busy} className={dangerButton} onClick={() => act('/standard-limits', 'POST')}>Lower limits</button>
              <button type="button" className={quietButton} onClick={() => setAsking(null)}>Cancel</button>
            </div>
          </div>
        )}
        {problem && <p role="alert" className="mt-3 text-sm text-danger">{problem}</p>}
      </section>

      {data.alerts.length > 0 && (
        <section className={card}>
          <h3 className="border-b border-border px-5 py-4 font-display text-base font-semibold text-ink">Alerts</h3>
          <ul className="divide-y divide-border">
            {data.alerts.map((al) => <AlertRow key={al.id} alert={al} call={call} onChanged={reload} />)}
          </ul>
        </section>
      )}
      <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
        <section className={card}>
          <h3 className="border-b border-border px-5 py-4 font-display text-base font-semibold text-ink">Latest payments</h3>
          {data.payments.length ? <PaymentList payments={data.payments} /> : <Empty>No payments yet.</Empty>}
        </section>
        <section className={card}>
          <h3 className="border-b border-border px-5 py-4 font-display text-base font-semibold text-ink">Account activity</h3>
          {data.events.length === 0 && <Empty>No activity yet.</Empty>}
          <ul className="divide-y divide-border">
            {data.events.map((e, i) => (
              <li key={`${e.createdAt}-${i}`} className="px-5 py-3.5">
                <p className={`text-sm font-semibold ${e.outcome === 'success' ? 'text-ink' : 'text-danger'}`}>{words(e.type)}</p>
                <p className="mt-0.5 text-xs text-ink-subtle">{when(e.createdAt)} · {e.detail}</p>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
};

// ---------------- overview ----------------

const OverviewTab: React.FC<{ call: Call; loadPhoto: LoadPhoto; onTab: (tab: Tab) => void }> = ({ call, loadPhoto, onTab }) => {
  const { data, error, reload } = useLoaded<Overview>(call, '/overview');
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    const timer = window.setInterval(reload, 60_000);
    return () => window.clearInterval(timer);
  }, [reload]);
  if (!data) return <section className={card}><Empty>{error || 'Loading…'}</Empty></section>;
  const serious = data.alerts.critical + data.alerts.high;
  const open = serious + data.alerts.medium + data.alerts.low;
  const check = async () => {
    setChecking(true);
    setProblem('');
    try {
      await call('/check-now', { method: 'POST' });
      reload();
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setChecking(false);
    }
  };
  const tiles: Array<[string, string, string]> = [
    ['Accounts', data.accounts.total.toLocaleString(), `${data.accounts.today} opened in 24 hours`],
    ['Customer money', formatSLE(data.customerMoney), 'Held across all wallets'],
    ['Merchants', data.accounts.merchants.toLocaleString(), `${data.accounts.onHold} account${data.accounts.onHold === 1 ? '' : 's'} on hold`],
    ['Waiting on networks', data.pendingMovements.toLocaleString(), 'Top-ups and cash-outs in progress'],
  ];
  return (
    <div className="space-y-5">
      <button
        type="button"
        onClick={() => onTab('Alerts')}
        className={`flex w-full items-center gap-4 rounded-2xl border p-5 text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-primary ${
          serious ? 'border-danger/40 bg-danger-soft' : 'border-border bg-surface-card hover:bg-surface-muted'
        }`}
      >
        {serious ? <TriangleAlert aria-hidden size={28} className="text-danger" /> : <ShieldCheck aria-hidden size={28} className="text-success" />}
        <span className="flex-1">
          <span className="block font-display text-lg font-semibold text-ink">
            {serious
              ? `${serious} alert${serious === 1 ? ' needs' : 's need'} you now`
              : open
                ? `${open} alert${open === 1 ? '' : 's'} to look at when you can`
                : 'Nothing needs your attention'}
          </span>
          {serious > 0 && open > serious && <span className="text-sm text-ink-muted">{open - serious} less urgent</span>}
        </span>
        <ChevronRight aria-hidden size={20} className="text-ink-subtle" />
      </button>

      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-border lg:grid-cols-4">
        {tiles.map(([label, value, note]) => (
          <div key={label} className="bg-surface-card p-4 sm:p-5">
            <dt className="text-sm text-ink-muted">{label}</dt>
            <dd className="mt-1 font-display text-xl font-semibold text-ink sm:text-2xl">{value}</dd>
            <dd className="mt-1 text-xs text-ink-subtle">{note}</dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-5 lg:grid-cols-2">
        <DailyBars title="Money sent" days={data.days} value={(d) => d.paid} format={formatSLE} />
        <DailyBars title="New accounts" days={data.days} value={(d) => d.signups} format={(v) => v.toLocaleString()} />
      </div>
      <details className={card}>
        <summary className="cursor-pointer px-5 py-4 text-sm font-semibold text-ink">Day by day figures</summary>
        <div className="overflow-x-auto border-t border-border">
          <table className="w-full min-w-[560px] text-right text-sm tabular-nums">
            <thead className="text-xs text-ink-muted">
              <tr>
                {['Day', 'New accounts', 'Payments', 'Sent', 'Topped up', 'Cashed out', 'Fees'].map((h) => (
                  <th key={h} scope="col" className="px-4 py-2.5 font-medium first:text-left">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...data.days].reverse().map((d) => (
                <tr key={d.day} className="border-t border-border text-ink">
                  <th scope="row" className="px-4 py-2.5 text-left font-medium">{d.day}</th>
                  <td className="px-4">{d.signups}</td>
                  <td className="px-4">{d.payments}</td>
                  {[d.paid, d.toppedUp, d.cashedOut, d.fees].map((v, i) => <td key={i} className="px-4">{formatSLE(v)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-ink">On watch around the clock</h2>
            <p className="text-sm text-ink-muted">
              {data.lastMoneyCheck ? `Wallets last checked ${when(data.lastMoneyCheck)}` : 'Wallets not checked yet'}
            </p>
          </div>
          <button type="button" disabled={checking} className={quietButton} onClick={check}>
            {checking ? 'Checking…' : 'Check wallets now'}
          </button>
        </div>
        {problem && <p role="alert" className="px-5 pt-3 text-sm text-danger">{problem}</p>}
        <ul className="divide-y divide-border">
          {data.team.map((u) => (
            <li key={u.id} className="flex items-center justify-between gap-4 px-5 py-3.5">
              <div>
                <p className="text-sm font-semibold text-ink">{u.name}</p>
                <p className="text-sm text-ink-muted">{u.watches}</p>
              </div>
              <span className={`shrink-0 text-sm font-semibold ${u.open ? 'text-warning' : 'text-ink-subtle'}`}>
                {u.open ? `${u.open} open` : 'Clear'}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <IdChecks call={call} loadPhoto={loadPhoto} onChange={reload} />

      <ShutOut call={call} />
    </div>
  );
};

interface IdCheck {
  userId: string;
  handle: string | null;
  email: string | null;
  fullLegalName: string;
  documentType: string;
  idReference: string;
  dateOfBirth: string;
  nationality: string;
  address: string;
  phone: string;
  submittedAt: number;
  photos?: Array<{ id: string; kind: string; takenAt: number }>;
  selfieSteps?: string[];
  provider?: {
    name: string;
    status: string;
    verdict: string | null;
    summary: {
      idDocument: string | null;
      liveness: string | null;
      faceMatch: string | null;
      faceMatchScore: number | null;
      idNumberMatches: boolean | null;
      nameMatches: boolean | null;
      birthDateMatches: boolean | null;
      notes: string[];
    } | null;
  } | null;
}

/** Fetches one ID photo with the admin's sign-in and console pass, as an object URL. */
type LoadPhoto = (path: string) => Promise<string>;
/** Fetches a file from the console with the admin's pass and saves it on this device. */
type Download = (path: string, fallbackName: string) => Promise<void>;

const PHOTO_LABELS: Record<string, string> = {
  id_front: 'ID front',
  id_back: 'ID back',
  selfie: 'Selfie, facing camera',
  selfie_left: 'Selfie, asked to turn left',
  selfie_right: 'Selfie, asked to turn right',
};

const PHOTO_ORDER = ['id_front', 'id_back', 'selfie', 'selfie_left', 'selfie_right'];

const STEP_NAMES: Record<string, string> = { center: 'face the camera', left: 'turn left', right: 'turn right' };

const yesNo = (v: boolean | null) => (v === null ? 'Not checked' : v ? 'Matches' : 'Does not match');

/** One stored photo. It is only fetched when the admin opens it, and the object URL is freed on close. */
const IdPhoto: React.FC<{ loadPhoto: LoadPhoto; userId: string; photo: { id: string; kind: string } }> = ({ loadPhoto, userId, photo }) => {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    let made = '';
    loadPhoto(`/id-checks/${encodeURIComponent(userId)}/photos/${encodeURIComponent(photo.id)}`)
      .then((u) => {
        made = u;
        if (alive) setUrl(u);
        else URL.revokeObjectURL(u);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [loadPhoto, userId, photo.id]);

  const label = PHOTO_LABELS[photo.kind] ?? photo.kind;
  return (
    <figure className="space-y-1">
      <div className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded-xl border border-border bg-surface-muted">
        {url ? (
          <a href={url} target="_blank" rel="noreferrer" className="block h-full w-full">
            <img src={url} alt={label} className="h-full w-full object-contain" />
          </a>
        ) : (
          <span className="text-xs text-ink-muted">{failed ? 'Could not load' : 'Loading'}</span>
        )}
      </div>
      <figcaption className="text-xs text-ink-muted">{label}</figcaption>
    </figure>
  );
};

/** Photos and any provider result for one check, shown on request so images are not fetched for every row. */
const IdEvidence: React.FC<{ check: IdCheck; loadPhoto: LoadPhoto }> = ({ check, loadPhoto }) => {
  const [open, setOpen] = useState(false);
  const photos = [...(check.photos ?? [])].sort((a, b) => PHOTO_ORDER.indexOf(a.kind) - PHOTO_ORDER.indexOf(b.kind));
  const provider = check.provider;
  const summary = provider?.summary;

  if (!photos.length && !provider) {
    return <p className="text-sm text-ink-muted">No photos sent with this check. Judge it from the details above.</p>;
  }

  return (
    <div className="space-y-3">
      {provider && (
        <div className="rounded-xl border border-border px-4 py-3 text-sm">
          <p className="font-semibold text-ink">
            {provider.name}: {provider.status}
            {provider.verdict === 'review' ? ', needs your review' : ''}
          </p>
          {summary && (
            <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
              {([
                ['ID document', summary.idDocument ?? 'Not checked'],
                ['Liveness', summary.liveness ?? 'Not checked'],
                ['Face match', summary.faceMatch ? `${summary.faceMatch}${summary.faceMatchScore !== null ? ` (${summary.faceMatchScore})` : ''}` : 'Not checked'],
                ['ID number', yesNo(summary.idNumberMatches)],
                ['Name', yesNo(summary.nameMatches)],
                ['Date of birth', yesNo(summary.birthDateMatches)],
              ] as Array<[string, string]>).map(([label, value]) => (
                <div key={label} className="flex justify-between gap-3 sm:block">
                  <dt className="text-ink-muted">{label}</dt>
                  <dd className="font-medium text-ink sm:mt-0.5">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {summary?.notes.length ? (
            <ul className="mt-2 list-disc space-y-0.5 pl-5 text-ink-muted">
              {summary.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
      {photos.length > 0 &&
        (open ? (
          <div className="space-y-2">
            {check.selfieSteps?.length ? (
              <p className="text-sm text-ink-muted">
                The customer was asked to {check.selfieSteps.map((s) => STEP_NAMES[s] ?? s).join(', then ')}. Check the
                selfies follow that order, show the same live person, and match the face on the ID.
              </p>
            ) : null}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {photos.map((p) => (
                <IdPhoto key={p.id} loadPhoto={loadPhoto} userId={check.userId} photo={p} />
              ))}
            </div>
            <button type="button" className={quietButton} onClick={() => setOpen(false)}>
              Hide photos
            </button>
          </div>
        ) : (
          <button type="button" className={quietButton} onClick={() => setOpen(true)}>
            Show {photos.length} photos
          </button>
        ))}
    </div>
  );
};

const DOCUMENT_NAMES: Record<string, string> = {
  nin: 'National ID (NIN)',
  passport: 'Passport',
  drivers_license: "Driver's licence",
  business_reg: 'Business registration',
};

/** IDs customers sent for higher limits. Nothing goes up until an admin approves here. */
const IdChecks: React.FC<{ call: Call; loadPhoto: LoadPhoto; onChange: () => void }> = ({ call, loadPhoto, onChange }) => {
  const { data, error, reload } = useLoaded<{ checks: IdCheck[] }>(call, '/id-checks');
  const [declining, setDeclining] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');

  const decide = async (userId: string, action: 'approve' | 'decline') => {
    setBusy(userId);
    setProblem('');
    try {
      await call(`/id-checks/${encodeURIComponent(userId)}/${action}`, {
        method: 'POST',
        body: action === 'decline' ? { reason: reason.trim() } : undefined,
      });
      setDeclining('');
      setReason('');
      reload();
      onChange();
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setBusy('');
    }
  };

  return (
    <section className={card}>
      <div className="border-b border-border px-5 py-4">
        <h2 className="font-display text-lg font-semibold text-ink">ID checks</h2>
        <p className="text-sm text-ink-muted">Customers keep standard limits until you approve their ID.</p>
      </div>
      {(problem || error) && <p role="alert" className="px-5 pt-3 text-sm text-danger">{problem || error}</p>}
      {data && data.checks.length === 0 && <p className="px-5 py-4 text-sm text-ink-muted">No IDs waiting.</p>}
      <ul className="divide-y divide-border">
        {data?.checks.map((c) => (
          <li key={c.userId} className="space-y-3 px-5 py-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink">{c.fullLegalName}</p>
                <p className="text-sm text-ink-muted break-all">{[c.handle, c.email].filter(Boolean).join(' · ')}</p>
              </div>
              <p className="text-sm text-ink-subtle">Sent {when(c.submittedAt)}</p>
            </div>
            <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
              {([
                [DOCUMENT_NAMES[c.documentType] ?? 'ID', c.idReference || 'None given'],
                ['Date of birth', c.dateOfBirth || 'Not given'],
                ['Phone', c.phone || 'Not given'],
                ['Nationality', c.nationality || 'Not given'],
                ['Address', c.address || 'Not given'],
              ] as Array<[string, string]>).map(([label, value]) => (
                <div key={label} className="flex justify-between gap-3 sm:block">
                  <dt className="text-ink-muted">{label}</dt>
                  <dd className="font-medium text-ink break-all sm:mt-0.5">{value}</dd>
                </div>
              ))}
            </dl>
            <IdEvidence check={c} loadPhoto={loadPhoto} />
            {declining === c.userId ? (
              <form
                className="flex flex-col gap-2 sm:flex-row"
                onSubmit={(event) => {
                  event.preventDefault();
                  void decide(c.userId, 'decline');
                }}
              >
                <input
                  className="h-10 w-full min-w-0 flex-1 rounded-xl border border-border-strong bg-surface-card px-3 text-sm text-ink"
                  value={reason}
                  maxLength={200}
                  aria-label="Why the ID is declined"
                  placeholder="Why? The customer will see this"
                  onChange={(e) => setReason(e.target.value)}
                />
                <button type="submit" className={dangerButton} disabled={busy === c.userId || reason.trim().length < 4}>
                  Decline ID
                </button>
                <button type="button" className={quietButton} onClick={() => setDeclining('')}>
                  Cancel
                </button>
              </form>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button type="button" className={primaryButton} disabled={busy === c.userId} onClick={() => void decide(c.userId, 'approve')}>
                  Approve ID
                </button>
                <button
                  type="button"
                  className={quietButton}
                  disabled={busy === c.userId}
                  onClick={() => {
                    setDeclining(c.userId);
                    setReason('');
                  }}
                >
                  Decline
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
};

interface Block {
  ip: string;
  reason: string;
  until: number;
  by: string;
  at: number;
}

/** Connections the watch (or an admin) shut out, with a way to let them back in. */
const ShutOut: React.FC<{ call: Call }> = ({ call }) => {
  const { data, error, reload } = useLoaded<{ blocks: Block[] }>(call, '/blocks');
  const [form, setForm] = useState({ ip: '', hours: 24, reason: '' });
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const field = 'h-10 w-full min-w-0 rounded-xl border border-border-strong bg-surface-card px-3 text-sm text-ink';

  const run = async (key: string, path: string, init: { method: string; body?: unknown }) => {
    setBusy(key);
    setProblem('');
    try {
      await call(path, init);
      reload();
      return true;
    } catch (err) {
      setProblem((err as Error).message);
      return false;
    } finally {
      setBusy('');
    }
  };

  return (
    <section className={card}>
      <div className="border-b border-border px-5 py-4">
        <h2 className="font-display text-lg font-semibold text-ink">Shut-out connections</h2>
      </div>
      {(problem || error) && <p role="alert" className="px-5 pt-3 text-sm text-danger">{problem || error}</p>}
      {data && data.blocks.length === 0 && <p className="px-5 py-4 text-sm text-ink-muted">None right now.</p>}
      <ul className="divide-y divide-border">
        {data?.blocks.map((b) => (
          <li key={b.ip} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
            <div className="min-w-0">
              <p className="font-mono text-sm font-semibold text-ink">{b.ip}</p>
              <p className="text-sm text-ink-muted">
                {b.reason} · until {when(b.until)} · {b.by === 'automatic' ? 'automatic' : 'by an admin'}
              </p>
            </div>
            <button
              type="button"
              className={quietButton}
              disabled={busy === b.ip}
              onClick={() => void run(b.ip, `/blocks/${encodeURIComponent(b.ip)}`, { method: 'DELETE' })}
            >
              Let back in
            </button>
          </li>
        ))}
      </ul>
      <form
        className="grid grid-cols-1 gap-2 border-t border-border px-5 py-4 sm:grid-cols-[1fr_auto_1fr_auto]"
        onSubmit={async (event) => {
          event.preventDefault();
          const ok = await run('new', '/blocks', { method: 'POST', body: { ...form, ip: form.ip.trim(), reason: form.reason.trim() } });
          if (ok) setForm({ ip: '', hours: 24, reason: '' });
        }}
      >
        <input
          className={`${field} font-mono`}
          value={form.ip}
          maxLength={45}
          aria-label="Connection address"
          placeholder="Address, e.g. 203.0.113.7"
          onChange={(e) => setForm({ ...form, ip: e.target.value })}
        />
        <select
          className={field}
          value={form.hours}
          aria-label="For how long"
          onChange={(e) => setForm({ ...form, hours: Number(e.target.value) })}
        >
          <option value={1}>1 hour</option>
          <option value={24}>1 day</option>
          <option value={168}>1 week</option>
        </select>
        <input
          className={field}
          value={form.reason}
          maxLength={200}
          aria-label="Reason"
          placeholder="Reason"
          onChange={(e) => setForm({ ...form, reason: e.target.value })}
        />
        <button type="submit" className={dangerButton} disabled={busy === 'new' || !form.ip.trim()}>
          Shut out
        </button>
      </form>
    </section>
  );
};

interface PayoutMerchant {
  id: string;
  name: string | null;
  handle: string | null;
  email: string | null;
  role: string | null;
  addedAt: number;
  addedBy: string | null;
}

/** Merchants that may pay out through the payouts API, such as a marketplace paying its sellers. */
const PayoutMerchants: React.FC<{ call: Call }> = ({ call }) => {
  const { data, error, reload } = useLoaded<{ merchants: PayoutMerchant[]; fromSettings: string[] }>(call, '/payout-merchants');
  const [account, setAccount] = useState('');
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const field = 'h-10 w-full min-w-0 rounded-xl border border-border-strong bg-surface-card px-3 text-sm text-ink';

  const run = async (key: string, path: string, init: { method: string; body?: unknown }) => {
    setBusy(key);
    setProblem('');
    try {
      await call(path, init);
      reload();
      return true;
    } catch (err) {
      setProblem((err as Error).message);
      return false;
    } finally {
      setBusy('');
    }
  };

  const none = data && data.merchants.length === 0 && data.fromSettings.length === 0;
  return (
    <section className={card}>
      <div className="border-b border-border px-5 py-4">
        <h2 className="font-display text-lg font-semibold text-ink">Merchant payouts</h2>
        <p className="mt-1 text-sm text-ink-muted">
          Merchants listed here may send money from their balance to wallets and mobile money numbers.
        </p>
      </div>
      {(problem || error) && <p role="alert" className="px-5 pt-3 text-sm text-danger">{problem || error}</p>}
      {none && <p className="px-5 py-4 text-sm text-ink-muted">No merchant can pay out yet.</p>}
      <ul className="divide-y divide-border">
        {data?.merchants.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-ink">{m.name ?? m.id}{m.handle ? ` · @${m.handle}` : ''}</p>
              <p className="text-sm text-ink-muted">
                {m.email ?? m.id} · added {when(m.addedAt)}{m.addedBy ? ` by ${m.addedBy}` : ''}
              </p>
            </div>
            <button
              type="button"
              className={quietButton}
              disabled={busy === m.id}
              onClick={() => void run(m.id, `/payout-merchants/${encodeURIComponent(m.id)}`, { method: 'DELETE' })}
            >
              Remove
            </button>
          </li>
        ))}
        {data?.fromSettings.map((name) => (
          <li key={`setting-${name}`} className="px-5 py-3.5">
            <p className="text-sm font-semibold text-ink">{name}</p>
            <p className="text-sm text-ink-muted">Set in Vercel (MERCHANT_PAYOUTS_ALLOWED), changed only there</p>
          </li>
        ))}
      </ul>
      <form
        className="grid grid-cols-1 gap-2 border-t border-border px-5 py-4 sm:grid-cols-[1fr_auto]"
        onSubmit={async (event) => {
          event.preventDefault();
          const ok = await run('new', '/payout-merchants', { method: 'POST', body: { account: account.trim() } });
          if (ok) setAccount('');
        }}
      >
        <input
          className={field}
          value={account}
          maxLength={120}
          aria-label="Merchant @handle, email or account id"
          placeholder="Merchant @handle, email or account id"
          onChange={(e) => setAccount(e.target.value)}
        />
        <button type="submit" className={primaryButton} disabled={busy === 'new' || account.trim().length < 2}>
          Allow payouts
        </button>
      </form>
    </section>
  );
};

const EXPORT_TYPES = [
  'deposit', 'withdrawal', 'transfer_out', 'transfer_in', 'escrow_hold', 'escrow_release', 'reserve_release',
  'escrow_refund', 'card_load', 'card_unload', 'bill_payment', 'fundraiser_contribution', 'fundraiser_payout',
  'osusu_payment', 'osusu_payout', 'osusu_return', 'loan_given', 'loan_received', 'loan_payment', 'loan_repaid', 'gateway_checkout',
] as const;

/** Every transaction as a spreadsheet file (CSV) for Excel or Google Sheets. */
const ExportTransactions: React.FC<{ download: Download }> = ({ download }) => {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [type, setType] = useState('all');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const today = new Date().toISOString().slice(0, 10);
  const field = 'h-10 w-full min-w-0 rounded-xl border border-border-strong bg-surface-card px-3 text-sm text-ink';
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem('');
    const query = new URLSearchParams();
    if (from) query.set('from', from);
    if (to) query.set('to', to);
    if (type !== 'all') query.set('type', type);
    try {
      await download(`/transactions/export?${query}`, `anbarr-pay-transactions-${today}.csv`);
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={card}>
      <div className="border-b border-border px-5 py-4">
        <h2 className="font-display text-lg font-semibold text-ink">Download transactions</h2>
        <p className="mt-1 text-sm text-ink-muted">
          A spreadsheet of every transaction, oldest first, that opens in Excel or Google Sheets. Leave the dates empty
          for everything. Each download is noted in the admin log.
        </p>
      </div>
      {problem && <p role="alert" className="px-5 pt-3 text-sm text-danger">{problem}</p>}
      <form className="grid grid-cols-1 gap-2 px-5 py-4 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end" onSubmit={save}>
        <label className="text-xs font-semibold text-ink-muted">
          From
          <input type="date" className={`${field} mt-1`} value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="text-xs font-semibold text-ink-muted">
          To
          <input type="date" className={`${field} mt-1`} value={to} min={from || undefined} max={today} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label className="text-xs font-semibold text-ink-muted">
          Type
          <select className={`${field} mt-1`} value={type} onChange={(e) => setType(e.target.value)}>
            <option value="all">All types</option>
            {EXPORT_TYPES.map((t) => <option key={t} value={t}>{words(t)}</option>)}
          </select>
        </label>
        <button type="submit" className={primaryButton} disabled={busy}>
          {busy ? 'Preparing…' : 'Download spreadsheet'}
        </button>
      </form>
    </section>
  );
};

const Log: React.FC<{ call: Call }> = ({ call }) => {
  const { data, error } = useLoaded<{ entries: LogEntry[] }>(call, '/log');
  return (
    <section className={card}>
      <h2 className="border-b border-border px-5 py-4 font-display text-lg font-semibold text-ink">What admins did</h2>
      {error && <Empty>{error}</Empty>}
      <ul className="divide-y divide-border">
        {data?.entries.map((e) => (
          <li key={e.id} className="px-5 py-3.5">
            <p className="text-sm font-semibold text-ink">{words(e.action)}{e.target ? ` · ${e.target}` : ''}</p>
            <p className="mt-0.5 text-xs text-ink-subtle">{e.admin} · {when(e.at)} · {e.detail}</p>
          </li>
        ))}
      </ul>
    </section>
  );
};

// ---------------- shell ----------------

export const AdminConsole: React.FC<{ onExit: () => void }> = ({ onExit }) => {
  const [pass, setPass] = useState('');
  const [pin, setPin] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>('Overview');
  const [accountId, setAccountId] = useState<string | null>(null);

  const call = useCallback<Call>(
    async (path, init) => {
      const res = await fetch(`/api/admin${path}`, {
        method: init?.method ?? 'GET',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${getAuthToken() ?? ''}`,
          ...(pass ? { 'X-Console-Pass': pass } : {}),
        },
        body: init?.body ? JSON.stringify(init.body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.locked) setPass('');
        throw new Error(data.error || 'That did not work. Please try again.');
      }
      return data;
    },
    [pass],
  );

  const loadPhoto = useCallback<LoadPhoto>(
    async (path) => {
      const res = await fetch(`/api/admin${path}`, {
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${getAuthToken() ?? ''}`,
          ...(pass ? { 'X-Console-Pass': pass } : {}),
        },
      });
      if (!res.ok) throw new Error('Could not load the photo.');
      return URL.createObjectURL(await res.blob());
    },
    [pass],
  );

  const download = useCallback<Download>(
    async (path, fallbackName) => {
      const res = await fetch(`/api/admin${path}`, {
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${getAuthToken() ?? ''}`,
          ...(pass ? { 'X-Console-Pass': pass } : {}),
        },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data.locked) setPass('');
        throw new Error(data.error || 'The download did not work. Please try again.');
      }
      let blob: Blob;
      try {
        blob = await res.blob();
      } catch {
        throw new Error('The download stopped before it finished. Please try again.');
      }
      const named = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1];
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = named || fallbackName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    [pass],
  );

  const unlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem('');
    try {
      setPass((await call<{ pass: string }>('/unlock', { method: 'POST', body: { pin } })).pass);
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setPin('');
      setBusy(false);
    }
  };

  const openAccount = (id: string) => {
    setAccountId(id);
    setTab('Accounts');
    window.scrollTo({ top: 0 });
  };

  const header = (
    <header className="border-b border-border bg-surface-card">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <span className="inline-flex items-center gap-2.5 font-display text-lg font-bold text-ink">
          <img src="/icon.svg" alt="" className="h-7 w-7 rounded-lg" /> Admin
        </span>
        <button type="button" className={quietButton} onClick={onExit}>Back to wallet</button>
      </div>
    </header>
  );

  if (!pass) {
    return (
      <div className="min-h-screen bg-surface">
        {header}
        <main className="mx-auto max-w-sm px-4 pt-20">
          <form onSubmit={unlock} className="space-y-4">
            <h1 className="font-display text-2xl font-semibold text-ink">Enter your PIN</h1>
            <p className="text-sm text-ink-muted">The console locks itself after 30 minutes.</p>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              autoFocus
              aria-label="Your PIN"
              maxLength={6}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
              className="h-14 w-full rounded-xl border border-border-strong bg-surface-card px-4 text-center text-2xl tracking-[0.5em] text-ink focus:outline-2 focus:outline-primary"
            />
            {problem && <p role="alert" className="text-sm text-danger">{problem}</p>}
            <button
              type="submit"
              disabled={busy || pin.length < 4}
              className="h-12 w-full rounded-xl bg-primary text-sm font-semibold text-on-primary hover:bg-primary-hover cursor-pointer disabled:opacity-50"
            >
              {busy ? 'Checking…' : 'Open console'}
            </button>
          </form>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-surface">
      {header}
      <nav aria-label="Admin sections" className="sticky top-0 z-30 border-b border-border bg-surface-card">
        <div className="mx-auto flex max-w-6xl gap-5 overflow-x-auto px-4 sm:px-6 lg:px-8">
          {TABS.map((t) => (
            <button
              key={t}
              type="button"
              aria-current={tab === t ? 'page' : undefined}
              onClick={() => {
                setTab(t);
                setAccountId(null);
              }}
              className={`shrink-0 border-b-2 py-3.5 text-sm font-semibold cursor-pointer ${
                tab === t ? 'border-primary text-ink' : 'border-transparent text-ink-muted hover:text-ink'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </nav>
      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8">
        {tab === 'Overview' && <OverviewTab call={call} loadPhoto={loadPhoto} onTab={setTab} />}
        {tab === 'Alerts' && <Alerts call={call} onOpenAccount={openAccount} />}
        {tab === 'Accounts' && (accountId
          ? <AccountView key={accountId} call={call} id={accountId} onBack={() => setAccountId(null)} />
          : <Accounts call={call} onOpenAccount={openAccount} />)}
        {tab === 'Payments' && (
          <div className="space-y-6">
            <ExportTransactions download={download} />
            <PayoutMerchants call={call} />
            <Payments call={call} onOpenAccount={openAccount} />
          </div>
        )}
        {tab === 'Fundraisers' && <Fundraisers call={call} onOpenAccount={openAccount} />}
        {tab === 'Loans' && <Loans call={call} onOpenAccount={openAccount} />}
        {tab === 'Log' && <Log call={call} />}
      </main>
    </div>
  );
};
