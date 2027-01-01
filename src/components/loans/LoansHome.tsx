import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatSLE, roundSLE } from '../../lib/api';
import { freeToUse } from '../../lib/bankCards';
import { LOAN_EVERY, LOAN_MAX, LOAN_MIN, LOAN_MIN_PARTS, loanPart, type LoanEvery } from '../../lib/loans';
import type { Loan, LoansInfo, LoanToAnswer, ScreenProps, WorkspaceSnapshot } from '../../types';
import { showPhone } from '../FindPerson';
import { approval, dayName, messageOf } from '../moneyUi';
import { PayFlow } from '../PayFlow';
import { SecurityChallengeModal, type SecurityChallengeContext } from '../SecurityChallengeModal';
import { amountFrom, AmountInput, Choices, Empty, Field, inputLook, List, MainButton, Notice, Page, QuietButton, Row, Sheet, Waiting } from '../ui';

const onDay = (iso: string) => dayName(iso.slice(0, 10));
const isOpen = (loan: Loan) => loan.status === 'waiting' || loan.status === 'running';

const ENDED = {
  finished: ['Paid back', 'text-success'],
  declined: ['Not approved', 'text-danger'],
  cancelled: ['Cancelled', 'text-ink-muted'],
} as const;

/** Services → Microfinance: ask for a loan, pay it back, and for a lender, answer requests. */
export const LoansHome: React.FC<ScreenProps> = ({ snapshot, onOpen, onBack, onSnapshotUpdate }) => {
  const [info, setInfo] = useState<LoansInfo | null>(null);
  const [step, setStep] = useState<'start' | 'ask' | 'pay' | 'request'>('start');
  const [readId, setReadId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<SecurityChallengeContext | null>(null);

  // A lender can send the money, or a part can be taken, while this is open: the wallet must follow.
  const update = useRef(onSnapshotUpdate);
  update.current = onSnapshotUpdate;
  const seen = useRef('');
  const load = useCallback(async () => {
    const next = await api.loans();
    const money = JSON.stringify([next.loans, next.lending?.given].flat().map((loan) => loan && [loan.id, loan.status, loan.paid]));
    if (money !== seen.current) {
      seen.current = money;
      update.current(await api.me());
    }
    setInfo(next);
  }, []);
  useEffect(() => {
    load().catch((err) => setError(messageOf(err)));
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') load().catch(() => {});
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const go = (next: typeof step) => {
    setError(null);
    setStep(next);
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  const act = async (work: () => Promise<{ snapshot: WorkspaceSnapshot }>, said: string) => {
    setBusy(true);
    setError(null);
    try {
      const answer = await work();
      onSnapshotUpdate(answer.snapshot, said);
      await load().catch(() => {});
      go('start');
    } catch (err) {
      setError(messageOf(err));
      load().catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const pin = <SecurityChallengeModal open={challenge !== null} context={challenge} onClose={() => setChallenge(null)} />;
  const loan = info?.loans.find(isOpen);
  const before = info?.loans.filter((one) => !isOpen(one)) ?? [];
  const problem = error && <Notice tone="bad">{error}</Notice>;

  if (step === 'pay' && loan?.status === 'running') {
    return (
      <PayFlow
        snapshot={snapshot}
        onSnapshotUpdate={onSnapshotUpdate}
        onOpen={onOpen}
        onBack={() => go('start')}
        onDone={() => go('start')}
        plan={{
          title: 'Pay your loan',
          to: { name: loan.lenderName ?? 'Your lender', detail: `${roundSLE(loan.left)} left to pay`, icon: 'storefront' },
          confirm: `Pay ${loan.lenderName ?? 'your lender'}`,
          detail: 'Your loan',
          action: 'transfer',
          target: `loan:${loan.id.toLowerCase()}:pay`,
          amount: nextPayment(loan),
          max: loan.left,
          quickAmounts: [...new Set([nextPayment(loan), loan.left])],
          send: async ({ amount, scaToken, key }) => {
            const answer = await api.payLoan(loan.id, { amount, scaToken, idempotencyKey: key });
            load().catch(() => {});
            return answer;
          },
          done: (amount) => ({ title: `${formatSLE(amount)} paid back`, detail: `To ${loan.lenderName ?? 'your lender'}.` }),
        }}
      />
    );
  }

  if (step === 'ask' && info) {
    return (
      <>
        <AskForLoan
          busy={busy}
          problem={problem}
          hasLender={info.hasLender}
          onBack={() => go('start')}
          onAsk={(body) =>
            setChallenge(
              approval(
                snapshot,
                `loan:ask:${body.every}:${body.parts}`,
                body.amount,
                `Ask for ${formatSLE(body.amount)}`,
                `You agree to pay back ${formatSLE(loanPart(body))} ${LOAN_EVERY[body.every].each}, ${body.parts} times`,
                (scaToken) => act(() => api.askForLoan({ ...body, scaToken }), 'Your request was sent'),
              ),
            )
          }
        />
        {pin}
      </>
    );
  }

  const request = info?.lending?.waiting.find((one) => one.id === readId);
  if (step === 'request' && request) {
    return (
      <>
        <LoanRequest
          loan={request}
          short={freeToUse(snapshot) < request.amount ? freeToUse(snapshot) : null}
          busy={busy}
          problem={problem}
          onBack={() => go('start')}
          onGive={() =>
            setChallenge(
              approval(
                snapshot,
                `loan:${request.id.toLowerCase()}:give`,
                request.amount,
                `Lend ${formatSLE(request.amount)}`,
                `To ${request.borrower.name}, from your wallet`,
                (scaToken) => act(() => api.giveLoan(request.id, scaToken), `${request.borrower.name} has the money`),
              ),
            )
          }
          onDecline={(reason) => act(() => api.declineLoan(request.id, reason), 'They can see your answer')}
        />
        {pin}
      </>
    );
  }

  return (
    <Page
      title="Microfinance"
      hint={
        info?.lending
          ? 'Lend from your wallet to small businesses. The same amount comes back to you in parts.'
          : 'Borrow for your business, and pay back the same amount in small parts. No interest and no fee.'
      }
      onBack={onBack}
    >
      <div className="space-y-8">
        {problem}
        {!info && !error && <Waiting>One moment…</Waiting>}

        {loan && (
          <MyLoan
            loan={loan}
            hasLender={info!.hasLender}
            busy={busy}
            onPay={() => go('pay')}
            onCancel={() => void act(() => api.cancelLoan(loan.id), 'Your request was cancelled')}
          />
        )}

        {info && !info.lending && !loan && (
          info.canAsk ? (
            <MainButton onClick={() => go('ask')}>Ask for a loan</MainButton>
          ) : (
            <div className="space-y-4">
              <Notice>First show us your ID. A lender must know who they lend to.</Notice>
              <MainButton onClick={() => onOpen('account', { showId: true })}>Show my ID</MainButton>
            </div>
          )
        )}

        {info?.lending && (
          <>
            {info.lending.waiting.length === 0 ? (
              <Empty>Nobody is asking for a loan right now.</Empty>
            ) : (
              <List title="People asking">
                {info.lending.waiting.map((one) => (
                  <Row
                    key={one.id}
                    icon="person"
                    title={one.borrower.name}
                    detail={one.business}
                    end={<Amount>{roundSLE(one.amount)}</Amount>}
                    onClick={() => {
                      setReadId(one.id);
                      go('request');
                    }}
                  />
                ))}
              </List>
            )}
            {info.lending.given.length > 0 && (
              <List title="Loans you gave">
                {info.lending.given.map((one) => (
                  <Row
                    key={one.id}
                    icon={one.status === 'finished' ? 'check_circle' : 'storefront'}
                    title={one.borrower.name}
                    detail={<Given loan={one} />}
                    end={
                      one.status === 'running' && one.borrower.phone ? (
                        <a href={`tel:${one.borrower.phone}`} className="inline-flex min-h-11 shrink-0 items-center px-2 text-base font-semibold text-primary">
                          Call
                        </a>
                      ) : undefined
                    }
                  />
                ))}
              </List>
            )}
          </>
        )}

        {before.length > 0 && (
          <List title="Before">
            {before.map((one) => {
              const [words, look] = ENDED[one.status as keyof typeof ENDED];
              return (
                <Row
                  key={one.id}
                  title={roundSLE(one.amount)}
                  detail={one.reason ? `${one.lenderName}: ${one.reason}` : onDay(one.createdAt)}
                  end={<span className={`shrink-0 text-[15px] font-semibold ${look}`}>{words}</span>}
                />
              );
            })}
          </List>
        )}
      </div>
      {pin}
    </Page>
  );
};

/** What is due now, or else the next part. */
const nextPayment = (loan: Loan) => (loan.dueNow > 0 ? loan.dueNow : (loan.next?.amount ?? loan.left));

const Amount: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="shrink-0 font-display text-[17px] font-semibold text-ink tabular-nums">{children}</span>
);

const Given: React.FC<{ loan: LoanToAnswer }> = ({ loan }) => (
  <>
    {loan.status === 'finished' ? `${roundSLE(loan.amount)}, all paid back` : `${roundSLE(loan.paid)} of ${roundSLE(loan.amount)} paid back`}
    {loan.late > 0 ? (
      <span className="block font-semibold text-danger">{roundSLE(loan.late)} is late</span>
    ) : (
      loan.next && <span className="block">Next: {roundSLE(loan.next.amount)} on {onDay(loan.next.dueOn)}</span>
    )}
  </>
);

const MyLoan: React.FC<{ loan: Loan; hasLender: boolean; busy: boolean; onPay: () => void; onCancel: () => void }> = ({
  loan,
  hasLender,
  busy,
  onPay,
  onCancel,
}) => {
  const look = 'space-y-4 rounded-3xl border border-border bg-surface-card px-5 py-5';
  if (loan.status === 'waiting') {
    return (
      <section className={look}>
        <div>
          <h2 className="font-display text-xl font-bold text-ink">You asked for {roundSLE(loan.amount)}</h2>
          <p className="mt-1 text-base text-ink-muted">{loan.purpose}</p>
        </div>
        <p className="text-base text-ink">
          {hasLender
            ? 'A lender reads it and may call you. The answer shows here, and the money goes straight into your wallet.'
            : 'No lender has joined Anbarr Pay yet. Your request stays here, and a lender sees it when they join.'}
        </p>
        <QuietButton busy={busy && 'One moment…'} onClick={onCancel}>
          Cancel my request
        </QuietButton>
      </section>
    );
  }
  return (
    <section className={look}>
      <div>
        <p className="text-[15px] text-ink-muted">Loan from {loan.lenderName}</p>
        <h2 className="font-display text-xl font-bold text-ink">{roundSLE(loan.left)} left to pay</h2>
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={loan.amount}
        aria-valuenow={loan.paid}
        aria-label={`${roundSLE(loan.paid)} of ${roundSLE(loan.amount)} paid back`}
        className="h-3 overflow-hidden rounded-full bg-surface-muted"
      >
        <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, (loan.paid / loan.amount) * 100)}%` }} />
      </div>
      {loan.late > 0 ? (
        <p className="text-base text-ink">
          <strong className="text-danger">{roundSLE(loan.late)} is late.</strong> We take it from your wallet as soon as there is money in it. Nothing is
          added for being late.
        </p>
      ) : (
        loan.next && (
          <p className="text-base text-ink">
            Next: <strong className="tabular-nums">{roundSLE(loan.next.amount)}</strong> on {onDay(loan.next.dueOn)}. Keep it in your wallet and we take
            it on the day, or pay now.
          </p>
        )
      )}
      <MainButton onClick={onPay}>Pay now</MainButton>
    </section>
  );
};

const LoanRequest: React.FC<{
  loan: LoanToAnswer;
  /** What the lender has, when that is not enough. */
  short: number | null;
  busy: boolean;
  problem: React.ReactNode;
  onBack: () => void;
  onGive: () => void;
  onDecline: (reason: string) => Promise<void>;
}> = ({ loan, short, busy, problem, onBack, onGive, onDecline }) => {
  const [refusing, setRefusing] = useState(false);
  const [reason, setReason] = useState('');
  const { borrower } = loan;
  return (
    <Page title={`${borrower.name} asks for ${roundSLE(loan.amount)}`} hint={`${borrower.handle}, ${onDay(loan.createdAt)}`} onBack={onBack} inner>
      <div className="space-y-6">
        <List>
          <Row title={loan.business} detail="Their business" />
          <Row title={loan.purpose} detail="What the money is for" />
          <Row title={`${roundSLE(loan.part)} ${LOAN_EVERY[loan.every].each}, ${loan.parts} times`} detail="How they pay it back" />
          <Row title={String(borrower.finished)} detail="Loans they paid back before" />
          {borrower.phone && <Row icon="call" title={showPhone(borrower.phone)} detail="Call them first" href={`tel:${borrower.phone}`} />}
        </List>
        {problem}
        <MainButton
          missing={short !== null && `You have ${roundSLE(short)} in your wallet. Add money first.`}
          busy={busy && 'One moment…'}
          onClick={onGive}
        >
          Lend {roundSLE(loan.amount)}
        </MainButton>
        <QuietButton disabled={busy} onClick={() => setRefusing(true)}>
          Say no
        </QuietButton>
      </div>
      {refusing && (
        <Sheet title={`Tell ${borrower.name} why`} onClose={() => setRefusing(false)}>
          <form
            className="space-y-5"
            onSubmit={async (e) => {
              e.preventDefault();
              await onDecline(reason.trim());
              setRefusing(false);
            }}
          >
            <Field id="loan-no" label="Your answer" hint="They see this.">
              <input id="loan-no" autoFocus maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} className={inputLook} />
            </Field>
            <MainButton type="submit" missing={reason.trim().length < 4 && 'Write a few words.'} busy={busy && 'Sending…'}>
              Send it
            </MainButton>
          </form>
        </Sheet>
      )}
    </Page>
  );
};

interface Ask {
  business: string;
  purpose: string;
  amount: number;
  every: LoanEvery;
  parts: number;
}

/** First what it is for, then how it is paid back. */
const AskForLoan: React.FC<{ busy: boolean; problem: React.ReactNode; hasLender: boolean; onBack: () => void; onAsk: (body: Ask) => void }> = ({
  busy,
  problem,
  hasLender,
  onBack,
  onAsk,
}) => {
  const [step, setStep] = useState<'what' | 'back'>('what');
  const [text, setText] = useState('');
  const [business, setBusiness] = useState('');
  const [purpose, setPurpose] = useState('');
  const [every, setEvery] = useState<LoanEvery>('week');
  const [parts, setParts] = useState('10');
  const body: Ask = { business: business.trim(), purpose: purpose.trim(), amount: amountFrom(text) ?? 0, every, parts: Number(parts) };
  const { most, one, each } = LOAN_EVERY[every];

  if (step === 'what') {
    return (
      <Page title="Ask for a loan" onBack={onBack} inner>
        <form
          className="space-y-6"
          onSubmit={(e) => {
            e.preventDefault();
            setStep('back');
            window.scrollTo({ top: 0, behavior: 'instant' });
          }}
        >
          <Field id="loan-amount" label="How much do you need?" hint={`From ${roundSLE(LOAN_MIN)} to ${roundSLE(LOAN_MAX)}`}>
            <AmountInput id="loan-amount" value={text} onChange={setText} />
          </Field>
          <Field id="loan-business" label="What is your business?">
            <input id="loan-business" value={business} onChange={(e) => setBusiness(e.target.value)} maxLength={80} placeholder="Rice stall, Lumley market" className={inputLook} />
          </Field>
          <Field id="loan-purpose" label="What is the money for?">
            <textarea
              id="loan-purpose"
              rows={3}
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              maxLength={300}
              placeholder="Ten bags of rice to sell before the holidays"
              className={`${inputLook} h-auto py-3.5`}
            />
          </Field>
          <MainButton
            type="submit"
            missing={
              !body.amount
                ? 'Type how much you need.'
                : body.amount < LOAN_MIN || body.amount > LOAN_MAX
                  ? `You can ask for ${roundSLE(LOAN_MIN)} to ${roundSLE(LOAN_MAX)}.`
                  : body.business.length < 3
                    ? 'Write what your business is called, or what you sell.'
                    : body.purpose.length < 10 && 'Write what the money is for, in a sentence.'
            }
          >
            Continue
          </MainButton>
        </form>
      </Page>
    );
  }

  const partsOk = Number.isInteger(body.parts) && body.parts >= LOAN_MIN_PARTS && body.parts <= most;
  return (
    <Page title="How will you pay it back?" hint={`You get ${roundSLE(body.amount)}, and pay back ${roundSLE(body.amount)}.`} onBack={() => setStep('what')} inner>
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          onAsk(body);
        }}
      >
        <Choices
          label="How often?"
          value={every}
          onChange={(value) => setEvery(value as LoanEvery)}
          options={[
            { value: 'week', title: 'Every week' },
            { value: 'month', title: 'Every month' },
          ]}
        />
        <Field id="loan-parts" label="How many times?" hint={`From ${LOAN_MIN_PARTS} to ${most}`}>
          <input
            id="loan-parts"
            inputMode="numeric"
            autoComplete="off"
            value={parts}
            onChange={(e) => setParts(e.target.value.replace(/\D/g, '').slice(0, 2))}
            className={`${inputLook} tabular-nums`}
          />
        </Field>
        {partsOk && (
          <Notice>
            You pay <strong className="tabular-nums">{roundSLE(loanPart(body))}</strong> {each}, {body.parts} times. The first is one {one} after the money
            arrives. We take each one from your wallet on its day.
          </Notice>
        )}
        {problem}
        <MainButton type="submit" missing={!partsOk && `Choose ${LOAN_MIN_PARTS} to ${most} times.`} busy={busy && 'One moment…'}>
          Ask for it
        </MainButton>
        <p className="text-[15px] text-ink-muted">
          The lender sees your name, your phone number and what you wrote.{!hasLender && ' No lender has joined Anbarr Pay yet, so your request waits until one does.'}
        </p>
      </form>
    </Page>
  );
};
