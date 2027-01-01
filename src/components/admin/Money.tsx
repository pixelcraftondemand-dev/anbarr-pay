import React, { useState } from 'react';
import { formatSLE } from '../../lib/api';
import type { TransactionType } from '../../types';
import { type Call, Empty, field, type GetFile, Panel, primaryButton, quietButton, useLoaded, when, words } from './kit';

/** Loans, shops that pay people, and the spreadsheet of every payment. */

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

const LOAN_WORDS: Record<AdminLoan['status'], string> = {
  waiting: 'Waiting for a lender',
  running: 'Being paid back',
  finished: 'Paid back',
  declined: 'Not approved',
  cancelled: 'Cancelled',
};

export const LoansTab: React.FC<{ call: Call; onOpenAccount: (id: string) => void }> = ({ call, onOpenAccount }) => {
  const { data, error } = useLoaded<{ lenders: number; loans: AdminLoan[] }>(call, '/loans');
  const note =
    data &&
    (data.lenders === 0
      ? 'No lender yet, so nobody can answer requests. Open an account with an approved ID and press Make a lender.'
      : `${data.lenders} ${data.lenders === 1 ? 'lender answers' : 'lenders answer'} requests.`);
  return (
    <Panel title="Loans" note={note ?? undefined}>
      {error && <Empty>{error}</Empty>}
      {data?.loans.length === 0 && <Empty>Nobody has asked for a loan yet.</Empty>}
      <ul className="divide-y divide-border">
        {data?.loans.map((loan) => (
          <li key={loan.id} className="flex items-center justify-between gap-4 px-5 py-3.5">
            <div className="min-w-0">
              <p className="text-sm font-semibold break-words text-ink">
                <button type="button" onClick={() => onOpenAccount(loan.borrowerId)} className="text-primary hover:underline cursor-pointer">
                  {loan.borrowerName}
                </button>
                {loan.business && <span className="font-medium"> · {loan.business}</span>}
              </p>
              <p className={`mt-0.5 text-xs ${loan.late > 0 ? 'text-danger' : 'text-ink-subtle'}`}>
                {when(loan.createdAt)} · {LOAN_WORDS[loan.status]}
                {loan.lenderName && ` · ${loan.lenderName}`}
                {loan.late > 0 && ` · ${formatSLE(loan.late)} late`}
              </p>
            </div>
            <p className="shrink-0 text-right text-sm font-semibold tabular-nums text-ink">
              {formatSLE(loan.amount)}
              {loan.status === 'running' && <span className="block text-xs font-medium text-ink-subtle">{formatSLE(loan.paid)} back</span>}
            </p>
          </li>
        ))}
      </ul>
    </Panel>
  );
};

interface PayoutMerchant {
  id: string;
  name: string | null;
  handle: string | null;
  email: string | null;
  addedAt: number;
  addedBy: string | null;
}

/** Shops that may pay people from their own balance, such as a marketplace paying its sellers. */
export const PayoutMerchants: React.FC<{ call: Call }> = ({ call }) => {
  const { data, error, reload } = useLoaded<{ merchants: PayoutMerchant[]; fromSettings: string[] }>(call, '/payout-merchants');
  const [account, setAccount] = useState('');
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');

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
    <Panel title="Shops that pay people" note="They may send money from their own balance to wallets and mobile money numbers.">
      {(problem || error) && (
        <p role="alert" className="px-5 pt-3 text-sm text-danger">
          {problem || error}
        </p>
      )}
      {data && data.merchants.length + data.fromSettings.length === 0 && <p className="px-5 py-4 text-sm text-ink-muted">No shop can do this yet.</p>}
      <ul className="divide-y divide-border">
        {data?.merchants.map((shop) => (
          <li key={shop.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
            <div className="min-w-0">
              <p className="text-sm font-semibold break-words text-ink">
                {shop.name ?? shop.id}
                {shop.handle && ` · @${shop.handle}`}
              </p>
              <p className="text-sm break-words text-ink-muted">
                {shop.email ?? shop.id} · added {when(shop.addedAt)}
                {shop.addedBy && ` by ${shop.addedBy}`}
              </p>
            </div>
            <button
              type="button"
              className={quietButton}
              disabled={busy === shop.id}
              onClick={() => void run(shop.id, `/payout-merchants/${encodeURIComponent(shop.id)}`, { method: 'DELETE' })}
            >
              Remove
            </button>
          </li>
        ))}
        {data?.fromSettings.map((name) => (
          <li key={`setting-${name}`} className="px-5 py-3.5">
            <p className="text-sm font-semibold break-words text-ink">{name}</p>
            <p className="text-sm text-ink-muted">Set in Vercel (MERCHANT_PAYOUTS_ALLOWED), changed only there</p>
          </li>
        ))}
      </ul>
      <form
        className="grid grid-cols-1 gap-2 border-t border-border px-5 py-4 sm:grid-cols-[1fr_auto]"
        onSubmit={async (event) => {
          event.preventDefault();
          if (await run('new', '/payout-merchants', { method: 'POST', body: { account: account.trim() } })) setAccount('');
        }}
      >
        <input
          className={field}
          value={account}
          maxLength={120}
          aria-label="The shop's @name, email or account ID"
          placeholder="@name, email or account ID"
          onChange={(e) => setAccount(e.target.value)}
        />
        <button type="submit" className={primaryButton} disabled={busy === 'new' || account.trim().length < 2}>
          Let it pay people
        </button>
      </form>
    </Panel>
  );
};

const EXPORT_TYPES: TransactionType[] = [
  'deposit', 'withdrawal', 'transfer_out', 'transfer_in', 'agent_cash_in', 'agent_cash_out', 'airtime', 'bill_payment', 'escrow_hold',
  'escrow_release', 'escrow_refund', 'reserve_release', 'card_load', 'card_unload', 'fundraiser_contribution', 'fundraiser_payout',
  'osusu_payment', 'osusu_payout', 'osusu_return', 'loan_given', 'loan_received', 'loan_payment', 'loan_repaid', 'gateway_checkout',
];

/** Every payment as a spreadsheet file (CSV) for Excel or Google Sheets. */
export const ExportPayments: React.FC<{ getFile: GetFile }> = ({ getFile }) => {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [type, setType] = useState('all');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const today = new Date().toISOString().slice(0, 10);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem('');
    const query = new URLSearchParams();
    if (from) query.set('from', from);
    if (to) query.set('to', to);
    if (type !== 'all') query.set('type', type);
    try {
      const { file, name } = await getFile(`/transactions/export?${query}`);
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = name ?? `anbarr-pay-transactions-${today}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const label = 'text-sm font-semibold text-ink-muted';
  return (
    <Panel
      title="Download payments"
      note="A spreadsheet of every payment, oldest first, that opens in Excel or Google Sheets. Leave the dates empty for everything. Each download is noted in the log."
    >
      {problem && (
        <p role="alert" className="px-5 pt-3 text-sm text-danger">
          {problem}
        </p>
      )}
      <form className="grid grid-cols-1 gap-3 px-5 py-4 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end" onSubmit={save}>
        <label className={label}>
          From
          <input type="date" className={`${field} mt-1`} value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className={label}>
          To
          <input type="date" className={`${field} mt-1`} value={to} min={from || undefined} max={today} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label className={label}>
          Kind
          <select className={`${field} mt-1`} value={type} onChange={(e) => setType(e.target.value)}>
            <option value="all">All of them</option>
            {EXPORT_TYPES.map((one) => (
              <option key={one} value={one}>
                {words(one)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={primaryButton} disabled={busy}>
          {busy ? 'One moment…' : 'Download'}
        </button>
      </form>
    </Panel>
  );
};
