import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatSLE } from '../../lib/api';
import { LOAN_EVERY, LOAN_MAX, LOAN_MIN, LOAN_MIN_PARTS, loanPart, type LoanEvery } from '../../lib/loans';
import type { Loan, LoansInfo, LoanToAnswer, WorkspaceSnapshot } from '../../types';
import { fieldClass } from '../fundraisers/shared';
import { approval, BackButton, card, dayName, ErrorNote, mainButton, messageOf, quietButton } from '../moneyUi';
import { SecurityChallengeContext, SecurityChallengeModal } from '../SecurityChallengeModal';

interface LoansHomeProps {
  snapshot: WorkspaceSnapshot | null;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, toast?: string) => void;
  onSignIn: () => void;
  onOpenId: () => void;
}

const Money: React.FC<{ n: number }> = ({ n }) => <strong className="tabular-nums">{formatSLE(n)}</strong>;
const onDay = (iso: string) => dayName(iso.slice(0, 10));
const isOpen = (l: Loan) => l.status === 'waiting' || l.status === 'running';

const Progress: React.FC<{ loan: Loan }> = ({ loan }) => (
  <div>
    <div
      className="h-2.5 rounded-full bg-surface-muted overflow-hidden"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={loan.amount}
      aria-valuenow={loan.paid}
      aria-label="Paid back"
    >
      <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, (loan.paid / loan.amount) * 100)}%` }} />
    </div>
    <p className="mt-1.5 text-sm text-ink-muted tabular-nums">{formatSLE(loan.paid)} paid back of {formatSLE(loan.amount)}</p>
  </div>
);

/** When the next part is due, or how much is late. */
const Due: React.FC<{ loan: Loan }> = ({ loan }) =>
  loan.late > 0 ? (
    <p className="text-sm font-semibold text-danger">{formatSLE(loan.late)} is late.</p>
  ) : loan.next ? (
    <p className="text-sm text-ink">Next: <Money n={loan.next.amount} /> on {onDay(loan.next.dueOn)}</p>
  ) : null;

/** Services → Microfinance: ask for a loan, pay it back, and for a lender, answer requests. */
export const LoansHome: React.FC<LoansHomeProps> = ({ snapshot, onSnapshotUpdate, onSignIn, onOpenId }) => {
  const [info, setInfo] = useState<LoansInfo | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sca, setSca] = useState<SecurityChallengeContext | null>(null);
  const signedIn = Boolean(snapshot);

  const load = useCallback(async () => {
    try {
      setInfo(await api.loans());
      setError(null);
    } catch (err) {
      setError(messageOf(err));
    }
  }, []);

  // A lender can send the money, or a part can be taken, while the app is open: the wallet shown must follow.
  const updateRef = useRef(onSnapshotUpdate);
  updateRef.current = onSnapshotUpdate;
  const seen = useRef('');
  useEffect(() => {
    if (!signedIn) return;
    const look = async () => {
      const next = await api.loans();
      const money = JSON.stringify([next.loans, next.lending?.given].flat().map((l) => l && [l.id, l.status, l.paid]));
      if (money !== seen.current) {
        seen.current = money;
        updateRef.current(await api.me());
      }
      setInfo(next);
      setError(null);
    };
    look().catch((err) => setError(messageOf(err)));
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') look().catch(() => {});
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [signedIn]);

  const act = async (fn: () => Promise<{ snapshot: WorkspaceSnapshot }>, toast: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      onSnapshotUpdate(res.snapshot, toast);
      setAsking(false);
      await load();
    } catch (err) {
      await load();
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  if (!snapshot) {
    return (
      <section className={`${card} text-center space-y-4`}>
        <h2 className="font-display text-lg font-bold text-ink">A loan for your business, with no interest</h2>
        <p className="text-sm text-ink-muted">Buy stock or tools now and pay back the same amount in small parts.</p>
        <button type="button" onClick={onSignIn} className={mainButton}>Sign in to ask for a loan</button>
      </section>
    );
  }

  const challenge = <SecurityChallengeModal open={Boolean(sca)} context={sca} onClose={() => setSca(null)} />;
  const open = info?.loans.find(isOpen);
  const past = info?.loans.filter((l) => !isOpen(l)) ?? [];

  if (asking) {
    return (
      <>
        <AskForLoan
          busy={busy}
          error={error}
          hasLender={info?.hasLender ?? false}
          onBack={() => {
            setAsking(false);
            setError(null);
          }}
          onAsk={(body) =>
            setSca(
              approval(snapshot, `loan:ask:${body.every}:${body.parts}`, body.amount, `Ask for ${formatSLE(body.amount)}`, `You agree to pay back ${formatSLE(loanPart(body))} ${LOAN_EVERY[body.every].each}, ${body.parts} times`, (scaToken) =>
                act(() => api.askForLoan({ ...body, scaToken }), 'Your request was sent'),
              ),
            )
          }
        />
        {challenge}
      </>
    );
  }

  const pay = (loan: Loan, amount: number) =>
    setSca(
      approval(snapshot, `loan:${loan.id.toLowerCase()}:pay`, amount, `Pay ${formatSLE(amount)}`, `Your loan from ${loan.lenderName}`, (scaToken) =>
        act(() => api.payLoan(loan.id, { amount, scaToken, idempotencyKey: `loan-${Date.now()}-${Math.random().toString(36).slice(2)}` }), `You paid back ${formatSLE(amount)}`),
      ),
    );
  const give = (loan: LoanToAnswer) =>
    setSca(
      approval(snapshot, `loan:${loan.id.toLowerCase()}:give`, loan.amount, `Lend ${formatSLE(loan.amount)}`, `To ${loan.borrower.name}, from your wallet`, (scaToken) =>
        act(() => api.giveLoan(loan.id, scaToken), `${loan.borrower.name} has the money`),
      ),
    );

  return (
    <div className="space-y-5">
      <section className="rounded-3xl bg-hero text-on-hero p-6 space-y-4">
        <div className="space-y-1.5 max-w-xl">
          <h2 className="font-display text-xl sm:text-2xl font-bold tracking-tight">Microfinance</h2>
          <p className="text-sm text-white/85">
            {info?.lending ? 'Read each request, then lend from your wallet. The same amount comes back to you in parts.' : 'Borrow for your business and pay back the same amount in small parts. No interest and no fees.'}
          </p>
        </div>
        {info && !info.lending && !open && info.canAsk && (
          <button type="button" onClick={() => { setError(null); setAsking(true); }} className="min-h-[48px] px-6 rounded-full bg-coral text-on-coral text-base font-bold font-display hover:brightness-105 cursor-pointer">
            Ask for a loan
          </button>
        )}
      </section>

      {error && <ErrorNote>{error}</ErrorNote>}
      {!info && !error && <div className="h-40 rounded-3xl bg-surface-muted animate-pulse" />}

      {info && !info.lending && !open && !info.canAsk && (
        <section className={`${card} space-y-3`}>
          <h3 className="font-display text-lg font-bold text-ink">First, get your ID approved</h3>
          <p className="text-sm text-ink-muted">A lender must know who they are lending to. Send your ID once, and you can ask for a loan when it is approved.</p>
          <button type="button" onClick={onOpenId} className={mainButton}>Send my ID</button>
        </section>
      )}

      {open && <MyLoan key={open.id} loan={open} balance={snapshot.user.balance} hasLender={info!.hasLender} busy={busy} onPay={(n) => pay(open, n)} onCancel={() => void act(() => api.cancelLoan(open.id), 'Your request was cancelled')} />}

      {info?.lending && (
        <>
          <section className="space-y-3" aria-labelledby="loan-requests">
            <h3 id="loan-requests" className="font-display text-lg font-bold text-ink">People asking</h3>
            {info.lending.waiting.length === 0 && <p className={`${card} text-sm text-ink-muted`}>Nobody is asking right now.</p>}
            {info.lending.waiting.map((l) => (
              <LoanRequest key={l.id} loan={l} balance={snapshot.user.balance} busy={busy} onGive={() => give(l)} onDecline={(reason) => void act(() => api.declineLoan(l.id, reason), 'They can see your answer')} />
            ))}
          </section>
          {info.lending.given.length > 0 && (
            <section className="space-y-3" aria-labelledby="loans-given">
              <h3 id="loans-given" className="font-display text-lg font-bold text-ink">Loans you gave</h3>
              <ul className="grid sm:grid-cols-2 gap-3">
                {info.lending.given.map((l) => (
                  <li key={l.id} className={`${card} space-y-3`}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold text-ink truncate">{l.borrower.name}</p>
                        <p className="text-sm text-ink-muted truncate">{l.business}</p>
                      </div>
                      {l.status === 'finished' ? <span className="shrink-0 text-sm font-semibold text-success">Paid back</span> : l.borrower.phone && <a href={`tel:${l.borrower.phone}`} className="shrink-0 min-h-[44px] inline-flex items-center text-sm font-semibold text-primary hover:underline">Call</a>}
                    </div>
                    <Progress loan={l} />
                    {l.status === 'running' && <Due loan={l} />}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      {past.length > 0 && (
        <section className="space-y-3" aria-labelledby="past-loans">
          <h3 id="past-loans" className="font-display text-lg font-bold text-ink">Before</h3>
          <ul className={`${card} divide-y divide-border py-1`}>
            {past.map((l) => (
              <li key={l.id} className="py-3.5">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-sm font-semibold text-ink"><span className="tabular-nums">{formatSLE(l.amount)}</span>, {onDay(l.createdAt)}</span>
                  <span className={`shrink-0 text-sm font-semibold ${l.status === 'finished' ? 'text-success' : l.status === 'declined' ? 'text-danger' : 'text-ink-muted'}`}>{l.status === 'finished' ? 'Paid back' : l.status === 'declined' ? 'Not approved' : 'Cancelled'}</span>
                </div>
                {l.reason && <p className="mt-1 text-sm text-ink-muted">{l.lenderName}: {l.reason}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {challenge}
    </div>
  );
};

const MyLoan: React.FC<{ loan: Loan; balance: number; hasLender: boolean; busy: boolean; onPay: (amount: number) => void; onCancel: () => void }> = ({ loan, balance, hasLender, busy, onPay, onCancel }) => {
  const [other, setOther] = useState<string | null>(null);
  const part = loan.dueNow > 0 ? loan.dueNow : loan.next?.amount ?? loan.left;
  const amount = other === null ? part : Number(other);
  const ok = amount > 0 && amount <= loan.left;
  const short = ok && balance < amount;

  if (loan.status === 'waiting') {
    return (
      <section className={`${card} space-y-3`}>
        <div className="flex items-start justify-between gap-3">
          <h3 className="font-display text-lg font-bold text-ink">Waiting for an answer</h3>
          <span className="font-display text-xl font-bold text-ink tabular-nums whitespace-nowrap">{formatSLE(loan.amount)}</span>
        </div>
        <p className="text-sm text-ink">{loan.business}: {loan.purpose}</p>
        <p className="text-sm text-ink-muted">
          {hasLender ? 'A lender reads your request and may call you. The answer shows here, and the money goes straight into your wallet.' : 'No lender has joined Anbarr Pay yet. Your request stays here, and a lender sees it when they join.'}
        </p>
        <button type="button" disabled={busy} onClick={onCancel} className={quietButton}>Cancel request</button>
      </section>
    );
  }
  return (
    <section className={`${card} space-y-4`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm text-ink-muted">Loan from {loan.lenderName}</p>
          <h3 className="font-display text-lg font-bold text-ink">You have <span className="tabular-nums">{formatSLE(loan.left)}</span> left to pay</h3>
        </div>
      </div>
      <Progress loan={loan} />
      <Due loan={loan} />
      <p className="text-sm text-ink-muted">
        {loan.late > 0 ? 'It is taken from your wallet as soon as there is money in it. Nothing extra is added for being late.' : 'Keep it in your wallet and we take it on the day, or pay now.'}
      </p>
      {other !== null && (
        <div>
          <label htmlFor="loan-pay" className="block text-sm font-semibold text-ink mb-1.5">How much (SLE)</label>
          <input id="loan-pay" inputMode="decimal" autoFocus value={other} onChange={(e) => setOther(e.target.value.replace(/[^\d.]/g, ''))} className={`${fieldClass} tabular-nums`} />
        </div>
      )}
      <button type="button" disabled={busy || !ok || short} onClick={() => onPay(amount)} className={mainButton}>{busy ? 'One moment…' : ok ? `Pay ${formatSLE(amount)}` : 'Pay'}</button>
      {short && <p className="text-sm text-ink">Your wallet has {formatSLE(balance)}. Add money in Accounts first.</p>}
      {other !== null && amount > loan.left && <p className="text-sm text-danger">You have {formatSLE(loan.left)} left to pay.</p>}
      <div className="flex flex-wrap gap-2">
        {other === null ? <button type="button" onClick={() => setOther('')} className={quietButton}>Pay another amount</button> : <button type="button" onClick={() => setOther(null)} className={quietButton}>Pay the next part</button>}
        {amount !== loan.left && <button type="button" onClick={() => setOther(String(loan.left))} className={quietButton}>Pay it all</button>}
      </div>
    </section>
  );
};

const LoanRequest: React.FC<{ loan: LoanToAnswer; balance: number; busy: boolean; onGive: () => void; onDecline: (reason: string) => void }> = ({ loan, balance, busy, onGive, onDecline }) => {
  const [reason, setReason] = useState<string | null>(null);
  const { borrower } = loan;
  return (
    <article className={`${card} space-y-4`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h4 className="font-display text-lg font-bold text-ink">{borrower.name}</h4>
          <p className="text-sm text-ink-muted">{borrower.handle}, asked {onDay(loan.createdAt)}</p>
        </div>
        <span className="font-display text-xl font-bold text-ink tabular-nums whitespace-nowrap">{formatSLE(loan.amount)}</span>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
        <div className="col-span-2"><dt className="text-ink-muted">Business</dt><dd className="font-semibold text-ink">{loan.business}</dd></div>
        <div className="col-span-2"><dt className="text-ink-muted">What it is for</dt><dd className="text-ink">{loan.purpose}</dd></div>
        <div><dt className="text-ink-muted">Pays back</dt><dd className="font-semibold text-ink tabular-nums">{formatSLE(loan.part)} {LOAN_EVERY[loan.every].each}, {loan.parts} times</dd></div>
        <div><dt className="text-ink-muted">Loans paid back before</dt><dd className="font-semibold text-ink tabular-nums">{borrower.finished}</dd></div>
      </dl>
      {reason === null ? (
        <>
          <button type="button" disabled={busy || balance < loan.amount} onClick={onGive} className={mainButton}>Lend {formatSLE(loan.amount)}</button>
          {balance < loan.amount && <p className="text-sm text-ink">Your wallet has {formatSLE(balance)}. Add money in Accounts first.</p>}
          <div className="flex flex-wrap gap-2">
            {borrower.phone && <a href={`tel:${borrower.phone}`} className={`${quietButton} inline-flex items-center`}>Call {borrower.phone}</a>}
            <button type="button" onClick={() => setReason('')} className={quietButton}>Say no</button>
          </div>
        </>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            onDecline(reason.trim());
          }}
        >
          <label htmlFor={`no-${loan.id}`} className="block text-sm font-semibold text-ink">Tell {borrower.name} why</label>
          <input id={`no-${loan.id}`} autoFocus maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} className={fieldClass} />
          <div className="flex gap-2">
            <button type="submit" disabled={busy || reason.trim().length < 4} className="min-h-[44px] px-5 rounded-full bg-primary text-on-primary text-sm font-semibold disabled:opacity-60 cursor-pointer">Send answer</button>
            <button type="button" onClick={() => setReason(null)} className={quietButton}>Back</button>
          </div>
        </form>
      )}
    </article>
  );
};

type Ask = { business: string; purpose: string; amount: number; every: LoanEvery; parts: number };

const AskForLoan: React.FC<{ busy: boolean; error: string | null; hasLender: boolean; onBack: () => void; onAsk: (body: Ask) => void }> = ({ busy, error, hasLender, onBack, onAsk }) => {
  const [business, setBusiness] = useState('');
  const [purpose, setPurpose] = useState('');
  const [amount, setAmount] = useState('');
  const [every, setEvery] = useState<LoanEvery>('week');
  const [parts, setParts] = useState('10');
  const [problem, setProblem] = useState<string | null>(null);
  const most = LOAN_EVERY[every].most;
  const body: Ask = { business: business.trim(), purpose: purpose.trim(), amount: Math.round(Number(amount) * 100) / 100, every, parts: Number(parts) };
  const amountOk = body.amount >= LOAN_MIN && body.amount <= LOAN_MAX;
  const partsOk = Number.isInteger(body.parts) && body.parts >= LOAN_MIN_PARTS && body.parts <= most;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setProblem(
      body.business.length < 3 ? 'Write what your business is called or what you sell.'
        : body.purpose.length < 10 ? 'Write what the money is for, in a sentence.'
          : !amountOk ? `You can ask for between ${formatSLE(LOAN_MIN)} and ${formatSLE(LOAN_MAX)}.`
            : !partsOk ? `Pay back in ${LOAN_MIN_PARTS} to ${most} ${LOAN_EVERY[every].one}s.`
              : null,
    );
    if (body.business.length >= 3 && body.purpose.length >= 10 && amountOk && partsOk) onAsk(body);
  };

  return (
    <div className="max-w-xl mx-auto space-y-4">
      <BackButton to="Microfinance" onClick={onBack} />
      <form onSubmit={submit} onChange={() => setProblem(null)} className={`${card} space-y-5`} noValidate>
        <h2 className="font-display text-xl font-bold text-ink">Ask for a loan</h2>
        <div>
          <label htmlFor="loan-business" className="block text-sm font-semibold text-ink mb-1.5">Your business</label>
          <input id="loan-business" value={business} onChange={(e) => setBusiness(e.target.value)} maxLength={80} placeholder="Rice stall, Lumley market" className={fieldClass} />
        </div>
        <div>
          <label htmlFor="loan-purpose" className="block text-sm font-semibold text-ink mb-1.5">What the money is for</label>
          <textarea id="loan-purpose" rows={3} value={purpose} onChange={(e) => setPurpose(e.target.value)} maxLength={300} placeholder="Ten bags of rice to sell before the holidays" className={`${fieldClass} py-3`} />
        </div>
        <div>
          <label htmlFor="loan-amount" className="block text-sm font-semibold text-ink mb-1.5">How much (SLE)</label>
          <input id="loan-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} placeholder="1000" className={`${fieldClass} tabular-nums`} />
        </div>
        <fieldset>
          <legend className="text-sm font-semibold text-ink mb-2">Pay back</legend>
          <div className="grid grid-cols-2 gap-2">
            {(Object.keys(LOAN_EVERY) as LoanEvery[]).map((k) => (
              <button key={k} type="button" aria-pressed={every === k} onClick={() => setEvery(k)} className={`min-h-[48px] rounded-xl border text-sm font-semibold cursor-pointer ${every === k ? 'border-primary bg-primary-soft text-primary' : 'border-border text-ink'}`}>
                {k === 'week' ? 'Every week' : 'Every month'}
              </button>
            ))}
          </div>
        </fieldset>
        <div>
          <label htmlFor="loan-parts" className="block text-sm font-semibold text-ink mb-1.5">How many {LOAN_EVERY[every].one}s</label>
          <input id="loan-parts" inputMode="numeric" value={parts} onChange={(e) => setParts(e.target.value.replace(/\D/g, '').slice(0, 2))} className={`${fieldClass} tabular-nums`} />
        </div>
        {amountOk && partsOk && (
          <div className="p-4 rounded-2xl bg-primary-soft text-sm text-ink space-y-2">
            <p>You get <Money n={body.amount} /> and pay back <Money n={loanPart(body)} /> {LOAN_EVERY[every].each}, {body.parts} times. In all you pay <Money n={body.amount} />, the same as you got.</p>
            <p>The first part is due one {LOAN_EVERY[every].one} after the money arrives. Each part is taken from your wallet on its day.</p>
          </div>
        )}
        <p className="text-sm text-ink-muted">
          The lender sees your name, your phone number and what you write here.{hasLender ? '' : ' No lender has joined Anbarr Pay yet, so your request waits until one does.'}
        </p>
        {(problem || error) && <ErrorNote>{problem ?? error}</ErrorNote>}
        <button type="submit" disabled={busy} className={mainButton}>{busy ? 'One moment…' : 'Send request'}</button>
      </form>
    </div>
  );
};
