import { ArrowLeft, ChevronRight, CircleAlert, Info, ShieldCheck, Siren, TriangleAlert, type LucideIcon } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { formatSLE, getAuthToken } from '../../lib/api';
import { AgentsTab, BillsTab, HeldTab, MessagesTab, SwitchesTab } from '../admin/Desks';
import { type Evidence, IdEvidence } from '../admin/IdEvidence';
import { type Call, card, dangerButton, Empty, field, type GetFile, primaryButton, quietButton, useLoaded, when, words } from '../admin/kit';
import { ExportPayments, LoansTab, PayoutMerchants } from '../admin/Money';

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
  /** Airtime and electricity customers paid for, that somebody has to buy. */
  toBuy?: number;
  agentsWaiting?: number;
  safePaymentsWaiting?: number;
  messagesWaiting?: number;
  fundraisersReported?: number;
}

interface AccountDetail {
  /** May give loans from their wallet. */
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

const TABS = [
  'Overview', 'Messages', 'Airtime and electricity', 'Agents', 'Held money', 'On and off', 'Alerts', 'Accounts', 'Payments', 'Fundraisers', 'Loans', 'Log',
] as const;
type Tab = (typeof TABS)[number];

const SEVERITY: Record<Severity, { label: string; icon: LucideIcon; tone: string }> = {
  critical: { label: 'Urgent', icon: Siren, tone: 'bg-danger text-surface-card' },
  high: { label: 'High', icon: TriangleAlert, tone: 'bg-danger-soft text-danger' },
  medium: { label: 'Medium', icon: CircleAlert, tone: 'bg-warning-soft text-warning' },
  low: { label: 'Low', icon: Info, tone: 'bg-surface-muted text-ink-muted' },
};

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
      {data && data.alerts.length === 0 && <Empty>{closed ? 'Nothing has been closed yet.' : 'No alerts.'}</Empty>}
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
  const act = async (action: 'pause' | 'take-down' | 'restore' | 'keep') => {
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
      <button type="button" aria-expanded={open} onClick={() => void toggle()} className="flex w-full items-center gap-3 text-left cursor-pointer">
        <span className="min-w-0 flex-1">
          <span className="block text-base font-semibold text-ink">{f.title}</span>
          <span className="mt-1.5 flex flex-wrap gap-2">
            {f.reportCount > 0 && <span className="rounded-full bg-danger-soft px-2.5 py-0.5 text-sm font-semibold text-danger">{f.reportCount} {f.reportCount === 1 ? 'report' : 'reports'}</span>}
            <span className={`rounded-full px-2.5 py-0.5 text-sm font-semibold ${tone}`}>{words(f.status)}</span>
          </span>
          <span className="mt-1.5 block text-sm text-ink-muted">
            {formatSLE(f.raisedAmount)} of {formatSLE(f.goalAmount)}, from {f.contributorCount} {f.contributorCount === 1 ? 'gift' : 'gifts'}. {formatSLE(f.availableBalance)} not taken out yet.
          </span>
          <span className="mt-0.5 block text-sm text-ink-subtle">{f.creatorHandle} · {when(f.createdAt)}</span>
        </span>
        <ChevronRight className={`h-5 w-5 shrink-0 text-ink-subtle transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div className="mt-3 space-y-3">
          <p className="text-sm text-ink whitespace-pre-line line-clamp-6">{f.story}</p>
          <div className="flex flex-wrap gap-2">
            <a href={f.sharePath} target="_blank" rel="noopener noreferrer" className={`${quietButton} inline-flex items-center`}>See the page</a>
            <button type="button" className={quietButton} onClick={() => onOpenAccount(f.organiserId)}>Who started it</button>
          </div>
          {f.takedownReason && <p className="text-sm text-danger">Taken down: {f.takedownReason}</p>}
          <div>
            <p className="text-sm font-semibold text-ink-muted mb-1">Reports</p>
            {!reports ? (
              <p className="text-sm text-ink-subtle">Loading…</p>
            ) : reports.length === 0 ? (
              <p className="text-sm text-ink-subtle">No reports.</p>
            ) : (
              <ul className="space-y-1.5">
                {reports.map((r) => (
                  <li key={r.id} className="text-sm text-ink">
                    <strong>{words(r.reason)}</strong> · {when(r.createdAt)}{r.status === 'closed' ? ' · closed' : ''}
                    {r.details && <span className="block text-ink-muted">{r.details}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <label className="block text-sm font-semibold text-ink">
            Why? Needed to take it down. They see it.
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} className={`${field} mt-1.5 font-normal`} />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            {f.reportCount > 0 && (
              <button type="button" className={quietButton} disabled={busy} onClick={() => void act('keep')}>Nothing is wrong</button>
            )}
            {f.status === 'active' && (
              <button type="button" className={quietButton} disabled={busy} onClick={() => void act('pause')}>Pause</button>
            )}
            {f.status !== 'taken_down' ? (
              <button type="button" className={dangerButton} disabled={busy || reason.trim().length < 4} onClick={() => void act('take-down')}>Take down</button>
            ) : (
              <button type="button" className={primaryButton} disabled={busy} onClick={() => void act('restore')}>Restore (paused)</button>
            )}
          </div>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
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
        <Empty>{filter === 'reported' ? 'No reports are waiting.' : 'No fundraisers here.'}</Empty>
      )}
      <ul className="divide-y divide-border">
        {data?.fundraisers.map((f) => (
          <FundraiserRow key={f.id} f={f} call={call} onChanged={reload} onOpenAccount={onOpenAccount} />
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
                : `${a.handle} will see the name, phone number and request of everyone who asks for a loan, and can lend from their own wallet. Only do this for a lender the Bank of Sierra Leone has licensed.`}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                className={data.lender ? dangerButton : primaryButton}
                onClick={() => act('/lender', data.lender ? 'DELETE' : 'POST')}
              >
                {data.lender ? 'Stop as lender' : 'Make a lender'}
              </button>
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

const OverviewTab: React.FC<{ call: Call; getFile: GetFile; onTab: (tab: Tab) => void }> = ({ call, getFile, onTab }) => {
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
      <ForYou data={data} onTab={onTab} />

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
                : 'No alerts'}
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

      <IdChecks call={call} getFile={getFile} onChange={reload} />

      <ShutOut call={call} />
    </div>
  );
};

/** Customers and shops waiting for the owner. Nothing here means nobody waits. */
const ForYou: React.FC<{ data: Overview; onTab: (tab: Tab) => void }> = ({ data, onTab }) => {
  const some = (count = 0, one: string, more: string) => [count, count === 1 ? one : more] as const;
  const waiting: Array<[...ReturnType<typeof some>, () => void]> = [
    [...some(data.messagesWaiting, 'message to answer', 'messages to answer'), () => onTab('Messages')],
    [...some(data.toBuy, 'airtime or electricity to buy', 'airtime or electricity to buy'), () => onTab('Airtime and electricity')],
    [...some(data.safePaymentsWaiting, 'problem with held money', 'problems with held money'), () => onTab('Held money')],
    [...some(data.idChecksWaiting, 'ID to check', 'IDs to check'), () => document.getElementById('id-checks')?.scrollIntoView({ behavior: 'smooth' })],
    [...some(data.agentsWaiting, 'shop that wants to be an agent', 'shops that want to be agents'), () => onTab('Agents')],
    [...some(data.fundraisersReported, 'fundraiser somebody reported', 'fundraisers somebody reported'), () => onTab('Fundraisers')],
  ];
  const now = waiting.filter(([count]) => count > 0);
  if (now.length === 0) return null;
  return (
    <section className={card}>
      <h2 className="border-b border-border px-5 py-4 font-display text-lg font-semibold text-ink">People are waiting for you</h2>
      <ul className="divide-y divide-border">
        {now.map(([count, what, open]) => (
          <li key={what}>
            <button type="button" onClick={open} className="flex w-full items-center gap-4 px-5 py-4 text-left hover:bg-surface-muted cursor-pointer">
              <span className="min-w-8 font-display text-xl font-semibold tabular-nums text-ink">{count}</span>
              <span className="flex-1 text-base text-ink">{what}</span>
              <ChevronRight aria-hidden size={20} className="text-ink-subtle" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
};

interface IdCheck extends Evidence {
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
}

const DOCUMENT_NAMES: Record<string, string> = {
  nin: 'National ID (NIN)',
  passport: 'Passport',
  drivers_license: "Driver's licence",
  business_reg: 'Business registration',
};

/** IDs customers sent for higher limits. Nothing goes up until an admin approves here. */
const IdChecks: React.FC<{ call: Call; getFile: GetFile; onChange: () => void }> = ({ call, getFile, onChange }) => {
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
    <section id="id-checks" className={card}>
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
            <IdEvidence userId={c.userId} evidence={c} getFile={getFile} />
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

  const getFile = useCallback<GetFile>(
    async (path) => {
      const res = await fetch(`/api/admin${path}`, {
        cache: 'no-store',
        headers: { Authorization: `Bearer ${getAuthToken() ?? ''}`, ...(pass ? { 'X-Console-Pass': pass } : {}) },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data.locked) setPass('');
        throw new Error(data.error || 'That did not work. Please try again.');
      }
      const file = await res.blob().catch(() => {
        throw new Error('It stopped before it finished. Please try again.');
      });
      return { file, name: /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? null };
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
      <div className="min-h-screen pt-phone pb-phone bg-surface">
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
    <div className="min-h-screen pt-phone pb-phone bg-surface">
      {header}
      <nav aria-label="Admin sections" className="sticky top-phone z-30 border-b border-border bg-surface-card">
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
        {tab === 'Overview' && <OverviewTab call={call} getFile={getFile} onTab={setTab} />}
        {tab === 'Messages' && <MessagesTab call={call} onOpenAccount={openAccount} />}
        {tab === 'Airtime and electricity' && <BillsTab call={call} onOpenAccount={openAccount} />}
        {tab === 'Agents' && <AgentsTab call={call} onOpenAccount={openAccount} />}
        {tab === 'Held money' && <HeldTab call={call} onOpenAccount={openAccount} />}
        {tab === 'On and off' && <SwitchesTab call={call} />}
        {tab === 'Alerts' && <Alerts call={call} onOpenAccount={openAccount} />}
        {tab === 'Accounts' && (accountId
          ? <AccountView key={accountId} call={call} id={accountId} onBack={() => setAccountId(null)} />
          : <Accounts call={call} onOpenAccount={openAccount} />)}
        {tab === 'Payments' && (
          <div className="space-y-5">
            <Payments call={call} onOpenAccount={openAccount} />
            <ExportPayments getFile={getFile} />
            <PayoutMerchants call={call} />
          </div>
        )}
        {tab === 'Fundraisers' && <Fundraisers call={call} onOpenAccount={openAccount} />}
        {tab === 'Loans' && <LoansTab call={call} onOpenAccount={openAccount} />}
        {tab === 'Log' && <Log call={call} />}
      </main>
    </div>
  );
};
