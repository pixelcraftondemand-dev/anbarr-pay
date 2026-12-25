import React, { useState } from 'react';
import { copyText } from '../../lib/copyText';
import { formatSLE } from '../../lib/api';
import { showPhone } from '../FindPerson';
import { Switch } from '../ui';
import { type Call, dangerButton, Empty, field, Panel, primaryButton, quietButton, useLoaded, when } from './kit';

interface TabProps {
  call: Call;
  onOpenAccount: (id: string) => void;
}

type Act = (path: string, body?: unknown) => Promise<void>;

/** One thing the owner decides about: runs it, says what went wrong, and reads the list again. */
const Item: React.FC<{ call: Call; onChanged: () => void; children: (act: Act, busy: boolean) => React.ReactNode }> = ({
  call,
  onChanged,
  children,
}) => {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const act: Act = async (path, body) => {
    setBusy(true);
    setProblem('');
    try {
      await call(path, { method: 'POST', body: body ?? {} });
      onChanged();
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="space-y-3 px-5 py-4">
      {children(act, busy)}
      {problem && (
        <p role="alert" className="text-sm font-semibold text-danger">
          {problem}
        </p>
      )}
    </li>
  );
};

/** Asks why before something that a customer or shop will read about. */
const WithReason: React.FC<{ label: string; hint: string; busy: boolean; danger?: boolean; onSend: (reason: string) => void }> = ({
  label,
  hint,
  busy,
  danger,
  onSend,
}) => {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  if (!open) {
    return (
      <button type="button" className={quietButton} disabled={busy} onClick={() => setOpen(true)}>
        {label}
      </button>
    );
  }
  return (
    <form
      className="flex w-full flex-wrap gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSend(reason.trim());
      }}
    >
      <input autoFocus aria-label={hint} placeholder={hint} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} className={`${field} basis-full sm:flex-1 sm:basis-0`} />
      <button type="submit" className={danger ? dangerButton : primaryButton} disabled={busy || reason.trim().length < 4}>
        {label}
      </button>
      <button type="button" className={quietButton} onClick={() => setOpen(false)}>
        Not now
      </button>
    </form>
  );
};

const Copy: React.FC<{ text: string }> = ({ text }) => {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={quietButton}
      onClick={() =>
        void copyText(text).then((ok) => {
          setDone(ok);
          window.setTimeout(() => setDone(false), 2000);
        })
      }
    >
      {done ? 'Copied' : 'Copy number'}
    </button>
  );
};

// ---------------- airtime and electricity ----------------

interface Bill {
  id: string;
  userId: string;
  ownerName?: string;
  ownerHandle?: string;
  kind: 'airtime' | 'electricity';
  account: string;
  network?: string;
  amount: number;
  status: 'waiting' | 'done' | 'failed';
  token?: string;
  failureReason?: string;
  handledBy?: string;
  createdAt: string;
  updatedAt: string;
}

const BillItem: React.FC<{ bill: Bill; act: Act; busy: boolean; onOpenAccount: (id: string) => void }> = ({ bill, act, busy, onOpenAccount }) => {
  const [code, setCode] = useState('');
  const power = bill.kind === 'electricity';
  const digits = code.replace(/\D/g, '');
  const number = power ? bill.account : showPhone(bill.account);
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <p className="text-base font-semibold text-ink">
            {power ? 'Electricity' : `${bill.network ?? ''} airtime`.trim()} for <span className="tabular-nums">{number}</span>
          </p>
          <p className="text-sm text-ink-muted">
            {when(bill.createdAt)} ·{' '}
            <button type="button" className="font-semibold text-primary hover:underline cursor-pointer" onClick={() => onOpenAccount(bill.userId)}>
              {bill.ownerName ?? 'Open account'}
            </button>
            {bill.handledBy && ` · ${bill.handledBy}`}
          </p>
        </div>
        <p className="font-display text-lg font-semibold tabular-nums text-ink">{formatSLE(bill.amount)}</p>
      </div>
      {bill.status !== 'waiting' ? (
        <p className="text-sm text-ink-muted">
          {bill.status === 'done' ? (bill.token ? `Meter code ${bill.token}` : 'Sent') : `Money given back: ${bill.failureReason ?? ''}`}
        </p>
      ) : !bill.handledBy ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primaryButton} disabled={busy} onClick={() => void act(`/bills/${bill.id}/take`)}>
            I am buying this now
          </button>
          <WithReason label="Give the money back" hint="Why? The customer reads this" busy={busy} danger onSend={(reason) => void act(`/bills/${bill.id}/give-back`, { reason })} />
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-ink">
            {power ? 'Buy the units for this meter, then type the 20 numbers of the code here.' : 'Send the airtime to this number, then press the button.'}
          </p>
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void act(`/bills/${bill.id}/done`, power ? { code: digits } : {});
            }}
          >
            {power && (
              <input
                aria-label="Meter code"
                inputMode="numeric"
                placeholder="1234 5678 9012 3456 7890"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/[^\d ]/g, ''))}
                className={`${field} basis-full tabular-nums sm:w-72 sm:basis-auto`}
              />
            )}
            <button type="submit" className={primaryButton} disabled={busy || (power && digits.length !== 20)}>
              {power ? 'Send the code to the customer' : 'The airtime is sent'}
            </button>
            <Copy text={bill.account} />
          </form>
          <WithReason label="Give the money back" hint="Why? The customer reads this" busy={busy} danger onSend={(reason) => void act(`/bills/${bill.id}/give-back`, { reason })} />
        </div>
      )}
    </>
  );
};

/** Orders customers have paid for. Somebody buys each one by hand until a supplier is connected. */
export const BillsTab: React.FC<TabProps> = ({ call, onOpenAccount }) => {
  const [view, setView] = useState('waiting');
  const { data, error, reload } = useLoaded<{ orders: Bill[] }>(call, `/bills?view=${view}`);
  return (
    <Panel
      title="Airtime and electricity"
      note="Customers have already paid for these. Buy each one, or give the money back."
      views={[
        ['waiting', 'To buy'],
        ['finished', 'Finished'],
      ]}
      view={view}
      onView={setView}
    >
      {error && <Empty>{error}</Empty>}
      {data?.orders.length === 0 && <Empty>{view === 'waiting' ? 'Nothing to buy.' : 'Nothing finished yet.'}</Empty>}
      <ul className="divide-y divide-border">
        {data?.orders.map((bill) => (
          <Item key={bill.id} call={call} onChanged={reload}>
            {(act, busy) => <BillItem bill={bill} act={act} busy={busy} onOpenAccount={onOpenAccount} />}
          </Item>
        ))}
      </ul>
    </Panel>
  );
};

// ---------------- agents ----------------

interface AgentShop {
  userId: string;
  ownerName?: string;
  ownerHandle?: string;
  shopName: string;
  area: string;
  address: string;
  phone: string;
  hours: string;
  reason?: string;
  appliedAt: string;
}

export const AgentsTab: React.FC<TabProps> = ({ call, onOpenAccount }) => {
  const [view, setView] = useState('waiting');
  const { data, error, reload } = useLoaded<{ agents: AgentShop[] }>(call, `/agents?status=${view}`);
  return (
    <Panel
      title="Agents"
      note="Shops that take in and give out cash. Visit or call a shop before you say yes."
      views={[
        ['waiting', 'New'],
        ['approved', 'Working'],
        ['paused', 'Paused'],
        ['declined', 'Refused'],
      ]}
      view={view}
      onView={setView}
    >
      {error && <Empty>{error}</Empty>}
      {data?.agents.length === 0 && <Empty>{view === 'waiting' ? 'No shop is waiting.' : 'None here.'}</Empty>}
      <ul className="divide-y divide-border">
        {data?.agents.map((shop) => (
          <Item key={shop.userId} call={call} onChanged={reload}>
            {(act, busy) => (
              <>
                <div>
                  <p className="text-base font-semibold text-ink">{shop.shopName}</p>
                  <p className="text-sm text-ink-muted">
                    {[shop.address, shop.area].filter(Boolean).join(', ')} · {showPhone(shop.phone)}
                    {shop.hours && ` · ${shop.hours}`}
                  </p>
                  <p className="text-sm text-ink-muted">
                    <button type="button" className="font-semibold text-primary hover:underline cursor-pointer" onClick={() => onOpenAccount(shop.userId)}>
                      {shop.ownerName ?? 'Open account'}
                    </button>{' '}
                    asked {when(shop.appliedAt)}
                  </p>
                  {shop.reason && <p className="mt-1 text-sm text-ink">{shop.reason}</p>}
                </div>
                <div className="flex flex-wrap gap-2">
                  {view !== 'approved' && (
                    <button type="button" className={primaryButton} disabled={busy} onClick={() => void act(`/agents/${shop.userId}/approve`)}>
                      {view === 'paused' ? 'Let it work again' : 'Say yes'}
                    </button>
                  )}
                  {view === 'approved' && (
                    <WithReason label="Pause" hint="Why? The shop reads this" busy={busy} danger onSend={(reason) => void act(`/agents/${shop.userId}/pause`, { reason })} />
                  )}
                  {view === 'waiting' && (
                    <WithReason label="Say no" hint="Why? The shop reads this" busy={busy} danger onSend={(reason) => void act(`/agents/${shop.userId}/decline`, { reason })} />
                  )}
                </div>
              </>
            )}
          </Item>
        ))}
      </ul>
    </Panel>
  );
};

// ---------------- what people wrote on the Help page ----------------

interface HelpNote {
  id: string;
  userId?: string;
  ownerName?: string;
  phone: string;
  text: string;
  status: 'waiting' | 'answered';
  answer?: string;
  answeredBy?: string;
  createdAt: string;
  answeredAt?: string;
}

const MessageItem: React.FC<{ note: HelpNote; act: Act; busy: boolean; onOpenAccount: (id: string) => void }> = ({ note, act, busy, onOpenAccount }) => {
  const [answer, setAnswer] = useState('');
  return (
    <>
      <p className="text-sm text-ink-muted">
        {note.userId ? (
          <button type="button" className="font-semibold text-primary hover:underline cursor-pointer" onClick={() => onOpenAccount(note.userId!)}>
            {note.ownerName ?? 'Open account'}
          </button>
        ) : (
          <span className="font-semibold text-ink">Not signed in</span>
        )}
        {note.phone && ` · ${showPhone(note.phone)}`} · {when(note.createdAt)}
      </p>
      <p className="max-w-[70ch] text-base whitespace-pre-line break-words text-ink">{note.text}</p>
      {note.status === 'answered' ? (
        <p className="max-w-[70ch] rounded-xl bg-surface-muted px-4 py-3 text-sm whitespace-pre-line break-words text-ink">
          <strong>
            {note.answeredBy} {note.answer ? 'answered' : 'called them'}
            {note.answeredAt && `, ${when(note.answeredAt)}`}
          </strong>
          {note.answer && `\n${note.answer}`}
        </p>
      ) : note.userId ? (
        <form
          className="max-w-[70ch] space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act(`/messages/${note.id}/answer`, { answer: answer.trim() });
          }}
        >
          <textarea
            aria-label="Your answer"
            placeholder="Your answer. They read it in the app."
            rows={3}
            maxLength={1000}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            className={`${field} h-auto py-2.5`}
          />
          <button type="submit" className={primaryButton} disabled={busy || answer.trim().length < 2}>
            Send answer
          </button>
        </form>
      ) : (
        <>
          <p className="max-w-[70ch] text-sm text-ink-muted">
            Call or text them. Anybody can write here, so ask things only the owner knows, like their last payments, before you change an account.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primaryButton} disabled={busy} onClick={() => void act(`/messages/${note.id}/answer`)}>
              I have called them
            </button>
            <Copy text={note.phone} />
          </div>
        </>
      )}
    </>
  );
};

export const MessagesTab: React.FC<TabProps> = ({ call, onOpenAccount }) => {
  const [view, setView] = useState('waiting');
  const { data, error, reload } = useLoaded<{ messages: HelpNote[] }>(call, `/messages?view=${view}`);
  return (
    <Panel
      title="Messages"
      note="People write these on the Help page."
      views={[
        ['waiting', 'To answer'],
        ['answered', 'Answered'],
      ]}
      view={view}
      onView={setView}
    >
      {error && <Empty>{error}</Empty>}
      {data?.messages.length === 0 && <Empty>{view === 'waiting' ? 'Nobody is waiting for an answer.' : 'Nothing answered yet.'}</Empty>}
      <ul className="divide-y divide-border">
        {data?.messages.map((note) => (
          <Item key={note.id} call={call} onChanged={reload}>
            {(act, busy) => <MessageItem note={note} act={act} busy={busy} onOpenAccount={onOpenAccount} />}
          </Item>
        ))}
      </ul>
    </Panel>
  );
};

// ---------------- money held between two people ----------------

interface HeldPayment {
  id: string;
  title: string;
  buyerId: string;
  buyerName: string;
  buyerHandle: string;
  sellerId: string;
  sellerName: string;
  sellerHandle: string;
  totalAmount: number;
  createdAt: string;
  deliveredAt?: string;
  problem?: string;
  problemBy?: string;
  problemAt?: string;
}

export const HeldTab: React.FC<TabProps> = ({ call, onOpenAccount }) => {
  const { data, error, reload } = useLoaded<{ orders: HeldPayment[] }>(call, '/safe-payments');
  const person = (id: string, name: string, handle: string) => (
    <button type="button" className="font-semibold text-primary hover:underline cursor-pointer" onClick={() => onOpenAccount(id)}>
      {name} ({handle})
    </button>
  );
  return (
    <Panel title="Problems with held money" note="Talk to both people first. The money stays held until you choose who gets it.">
      {error && <Empty>{error}</Empty>}
      {data?.orders.length === 0 && <Empty>Nobody has a problem.</Empty>}
      <ul className="divide-y divide-border">
        {data?.orders.map((order) => (
          <Item key={order.id} call={call} onChanged={reload}>
            {(act, busy) => (
              <>
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                  <div className="min-w-0">
                    <p className="text-base font-semibold text-ink">{order.title}</p>
                    <p className="text-sm text-ink-muted">
                      {person(order.buyerId, order.buyerName, order.buyerHandle)} pays {person(order.sellerId, order.sellerName, order.sellerHandle)}
                    </p>
                    <p className="text-sm text-ink-muted">
                      Paid {when(order.createdAt)}
                      {order.deliveredAt && ` · seller says it was handed over ${when(order.deliveredAt)}`}
                    </p>
                  </div>
                  <p className="font-display text-lg font-semibold tabular-nums text-ink">{formatSLE(order.totalAmount)}</p>
                </div>
                {order.problem && (
                  <p className="rounded-xl bg-warning-soft px-4 py-3 text-sm text-ink">
                    <strong>{order.problemBy === order.sellerId ? order.sellerName : order.buyerName}:</strong> {order.problem}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <WithReason label="Give it back to the buyer" hint="Why? For our own records" busy={busy} onSend={(reason) => void act(`/safe-payments/${order.id}/settle`, { to: 'buyer', reason })} />
                  <WithReason label="Pay the seller" hint="Why? For our own records" busy={busy} onSend={(reason) => void act(`/safe-payments/${order.id}/settle`, { to: 'seller', reason })} />
                </div>
              </>
            )}
          </Item>
        ))}
      </ul>
    </Panel>
  );
};

// ---------------- what customers can use ----------------

type Switches = Record<'airtime' | 'electricity' | 'fromCard' | 'fromBank', boolean> & { hours: string };

const SWITCH_WORDS: ReadonlyArray<readonly [keyof Omit<Switches, 'hours'>, string, string]> = [
  ['airtime', 'Buy airtime', 'Each order waits in “Airtime and electricity” until somebody here buys it.'],
  ['electricity', 'Buy electricity', 'Each order waits in “Airtime and electricity” until somebody here buys the units and types in the meter code.'],
  ['fromCard', 'Add money from a bank card', 'Ask Monime first if cards are on for your account, and what each payment costs you. Customers need an approved ID.'],
  ['fromBank', 'Add money from a bank account', 'Ask Monime first if bank payments are on for your account, and what each payment costs you.'],
];

export const SwitchesTab: React.FC<{ call: Call }> = ({ call }) => {
  const { data, error, reload } = useLoaded<Switches>(call, '/switches');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [hours, setHours] = useState<string | null>(null);
  const save = async (body: Partial<Switches>) => {
    setBusy(true);
    setProblem('');
    try {
      await call('/switches', { method: 'POST', body });
      setHours(null);
      reload();
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="What customers can use" note="Off means customers see that it is not open yet.">
      {(problem || error) && (
        <p role="alert" className="px-5 pt-3 text-sm font-semibold text-danger">
          {problem || error}
        </p>
      )}
      {!data && !error && <Empty>One moment…</Empty>}
      {data && (
        <>
          <ul className="divide-y divide-border">
            {SWITCH_WORDS.map(([name, title, note]) => (
              <li key={name} className="flex items-center justify-between gap-5 px-5 py-4">
                <div>
                  <p className="text-base font-semibold text-ink">{title}</p>
                  <p className="max-w-[60ch] text-sm text-ink-muted">{note}</p>
                </div>
                <Switch on={data[name]} label={title} disabled={busy} onChange={() => void save({ [name]: !data[name] })} />
              </li>
            ))}
          </ul>
          <form
            className="flex flex-wrap items-end gap-2 border-t border-border px-5 py-4"
            onSubmit={(e) => {
              e.preventDefault();
              void save({ hours: (hours ?? data.hours).trim() });
            }}
          >
            <label className="min-w-0 basis-full text-sm font-semibold text-ink sm:flex-1 sm:basis-0">
              When somebody is here to buy airtime and electricity
              <input
                value={hours ?? data.hours}
                maxLength={120}
                placeholder="Every day, 8am to 9pm"
                onChange={(e) => setHours(e.target.value)}
                className={`${field} mt-1.5 font-normal`}
              />
            </label>
            <button type="submit" className={primaryButton} disabled={busy || hours === null}>
              Save
            </button>
          </form>
        </>
      )}
    </Panel>
  );
};
