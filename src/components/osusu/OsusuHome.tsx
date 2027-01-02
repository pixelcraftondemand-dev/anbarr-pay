import React, { useCallback, useEffect, useState } from 'react';
import { api, formatSLE, roundSLE } from '../../lib/api';
import { OSUSU_EVERY, OSUSU_MAX_AMOUNT, OSUSU_MAX_PEOPLE, OSUSU_MAX_POT, osusuKeptPayments, type OsusuEvery } from '../../lib/osusu';
import type { OsusuGroup, OsusuPerson, ScreenProps, WorkspaceSnapshot } from '../../types';
import { approval, dayName, messageOf } from '../moneyUi';
import { PayFlow } from '../PayFlow';
import { SecurityChallengeModal, type SecurityChallengeContext } from '../SecurityChallengeModal';
import { WhatsAppLink } from '../ShareLink';
import {
  amountFrom,
  AmountInput,
  BigCode,
  Choices,
  Field,
  Icon,
  inputLook,
  List,
  MainButton,
  Notice,
  Page,
  QuietButton,
  Row,
  Sheet,
  TextButton,
  Waiting,
} from '../ui';

type Answer = { group: OsusuGroup; snapshot: WorkspaceSnapshot };

const amountEvery = (g: Pick<OsusuGroup, 'amount' | 'every'>) => `${roundSLE(g.amount)} ${OSUSU_EVERY[g.every].each}`;

/** Services → Osusu: your groups, start one, or join one with a code. */
export const OsusuHome: React.FC<ScreenProps> = (props) => {
  const { snapshot, openWith, onBack, onSnapshotUpdate } = props;
  const [groups, setGroups] = useState<OsusuGroup[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [view, setView] = useState<'list' | 'start' | 'code' | 'join' | 'group'>(openWith.osusuCode ? 'code' : 'list');
  const [open, setOpen] = useState<OsusuGroup | null>(null);

  const load = useCallback(async () => {
    try {
      setGroups((await api.listOsusu()).groups);
      setProblem(null);
    } catch (err) {
      setProblem(messageOf(err));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const go = (next: typeof view, group: OsusuGroup | null = null) => {
    setOpen(group);
    setView(next);
    window.scrollTo({ top: 0, behavior: 'instant' });
  };
  const back = () => {
    go('list');
    void load();
  };

  if (view === 'start') {
    return (
      <StartOsusu
        onBack={back}
        onStarted={({ group, snapshot: next }) => {
          onSnapshotUpdate(next);
          go('group', group);
        }}
      />
    );
  }
  if (view === 'code') {
    return <FindByCode first={openWith.osusuCode} onBack={back} onFound={(group) => go(group.isMember ? 'group' : 'join', group)} />;
  }
  if (view === 'join' && open) {
    return (
      <JoinOsusu
        group={open}
        snapshot={snapshot}
        onBack={back}
        onJoined={({ group, snapshot: next }) => {
          onSnapshotUpdate(next, `You joined ${group.name}`);
          go('group', group);
        }}
      />
    );
  }
  if (view === 'group' && open) return <OsusuPage {...props} key={open.id} initial={open} onBack={back} />;

  return (
    <Page
      title="Osusu"
      hint="Everybody pays the same amount. Each time, one person takes all of it, until everybody has had a turn."
      onBack={onBack}
    >
      <div className="space-y-8">
        <MainButton onClick={() => go('start')}>Start an Osusu</MainButton>
        {problem ? (
          <div className="space-y-4">
            <Notice tone="bad">{problem}</Notice>
            <QuietButton onClick={() => void load()}>Try again</QuietButton>
          </div>
        ) : !groups ? (
          <Waiting>One moment…</Waiting>
        ) : (
          groups.length > 0 && (
            <List title="Your groups">
              {groups.map((g) => {
                const { words, look } = standing(g);
                return (
                  <Row
                    key={g.id}
                    icon="group"
                    title={g.name}
                    detail={amountEvery(g)}
                    end={<span className={`shrink-0 text-[15px] font-semibold ${look}`}>{words}</span>}
                    onClick={() => go('group', g)}
                  />
                );
              })}
            </List>
          )
        )}
        <List>
          <Row icon="pin" title="Join with a code" detail="Somebody sent you one" onClick={() => go('code')} />
        </List>
      </div>
    </Page>
  );
};

/** What a group is waiting for, seen by this person. */
function standing(g: OsusuGroup): { words: string; look: string } {
  const quiet = 'text-ink-muted';
  if (g.iOwe > 0) return { words: `You owe ${roundSLE(g.iOwe)}`, look: 'text-danger' };
  if (g.status === 'gathering') return { words: `${g.members.length} of ${g.size} joined`, look: quiet };
  if (g.status === 'finished') return { words: 'Finished', look: quiet };
  if (g.status === 'stopped') return { words: 'Cancelled', look: quiet };
  if (g.canCollect) return { words: 'Take your turn', look: 'text-primary' };
  if (g.iPaid) return { words: 'Paid', look: 'text-success' };
  return g.late ? { words: 'Late', look: 'text-danger' } : { words: 'Pay now', look: 'text-primary' };
}

const FindByCode: React.FC<{ first?: string; onBack: () => void; onFound: (group: OsusuGroup) => void }> = ({ first = '', onBack, onFound }) => {
  const [code, setCode] = useState(first);
  const [busy, setBusy] = useState(Boolean(first));
  const [error, setError] = useState<string | null>(null);

  const look = async (wanted: string) => {
    setBusy(true);
    setError(null);
    try {
      onFound((await api.findOsusu(wanted)).group);
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  };
  useEffect(() => {
    if (first) void look(first);
    // Only when it opens from a link.
  }, []);

  return (
    <Page title="Join with a code" onBack={onBack} inner>
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          void look(code);
        }}
      >
        <Field id="osusu-code" label="Code" error={error} hint="The person who started the Osusu can send it to you.">
          <input
            id="osusu-code"
            value={code}
            maxLength={12}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              setCode(e.target.value.toUpperCase());
              setError(null);
            }}
            className={`${inputLook} font-semibold tracking-[0.15em]`}
          />
        </Field>
        <MainButton type="submit" missing={!code.trim() && 'Type the code.'} busy={busy && 'Looking…'}>
          Continue
        </MainButton>
      </form>
    </Page>
  );
};

const today = () => new Date().toISOString().slice(0, 10);

const KEEP_BACK = [
  { value: '50', title: 'Half', detail: 'Half of what they still have to pay. Safest for the group.' },
  { value: '25', title: 'A quarter', detail: 'A quarter of what they still have to pay.' },
  { value: '0', title: 'Nothing', detail: 'Only when everybody trusts each other fully.' },
];

const StartOsusu: React.FC<{ onBack: () => void; onStarted: (answer: Answer) => void }> = ({ onBack, onStarted }) => {
  const [step, setStep] = useState<'what' | 'when'>('what');
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [people, setPeople] = useState('5');
  const [every, setEvery] = useState<OsusuEvery>('week');
  const [startsOn, setStartsOn] = useState(today);
  const [keepBack, setKeepBack] = useState('50');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amount = amountFrom(text) ?? 0;
  const size = Number(people);
  const pot = amount * size;
  const missing =
    name.trim().length < 3
      ? 'Give it a name.'
      : amount < 1
        ? 'Type how much each person pays.'
        : amount > OSUSU_MAX_AMOUNT
          ? `The most each person can pay is ${roundSLE(OSUSU_MAX_AMOUNT)}.`
          : size < 2
            ? 'You need at least 2 people.'
            : size > OSUSU_MAX_PEOPLE
              ? `The most is ${OSUSU_MAX_PEOPLE} people.`
              : pot > OSUSU_MAX_POT && `Together that is more than ${roundSLE(OSUSU_MAX_POT)}. Use a smaller amount or fewer people.`;

  if (step === 'what') {
    return (
      <Page title="Start an Osusu" onBack={onBack} inner>
        <form
          className="space-y-6"
          onSubmit={(e) => {
            e.preventDefault();
            setStep('when');
            window.scrollTo({ top: 0, behavior: 'instant' });
          }}
        >
          <Field id="osusu-name" label="Name of the group">
            <input id="osusu-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={50} placeholder="Lumley market women" className={inputLook} />
          </Field>
          <Field id="osusu-amount" label="How much does each person pay?">
            <AmountInput id="osusu-amount" value={text} onChange={setText} />
          </Field>
          <Field id="osusu-people" label="How many people?" hint={!missing && `Each time, one person takes ${roundSLE(pot)}.`}>
            <input
              id="osusu-people"
              inputMode="numeric"
              autoComplete="off"
              value={people}
              onChange={(e) => setPeople(e.target.value.replace(/\D/g, '').slice(0, 2))}
              className={`${inputLook} tabular-nums`}
            />
          </Field>
          <Choices
            label="How often?"
            value={every}
            onChange={(value) => setEvery(value as OsusuEvery)}
            options={[
              { value: 'day', title: 'Every day' },
              { value: 'week', title: 'Every week' },
              { value: 'month', title: 'Every month' },
            ]}
          />
          <MainButton type="submit" missing={missing}>
            Continue
          </MainButton>
        </form>
      </Page>
    );
  }

  const kept = osusuKeptPayments(Number(keepBack), size, 1) * amount;
  return (
    <Page title={name.trim()} hint={`${roundSLE(amount)} ${OSUSU_EVERY[every].each}, ${size} people`} onBack={() => setStep('what')} inner>
      <form
        className="space-y-6"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            onStarted(await api.startOsusu({ name: name.trim(), amount, size, every, startsOn, keepBack: Number(keepBack) }));
          } catch (err) {
            setError(messageOf(err));
            setBusy(false);
          }
        }}
      >
        <Field id="osusu-first" label="When is the first payment?">
          <input id="osusu-first" type="date" min={today()} value={startsOn} onChange={(e) => setStartsOn(e.target.value)} className={inputLook} />
        </Field>
        <div>
          <Choices label="Keep some of it back at each turn?" value={keepBack} onChange={setKeepBack} options={KEEP_BACK} />
          <p className="mt-3 text-[15px] text-ink-muted">
            So nobody takes the money and stops paying. It covers payments they miss, and they get the rest at the end.
          </p>
        </div>
        <Notice>
          {kept > 0 ? (
            <>
              The first person takes <strong className="tabular-nums">{roundSLE(pot - kept)}</strong> at once and{' '}
              <strong className="tabular-nums">{roundSLE(kept)}</strong> at the end. Less is kept back each time, and the last person takes it all.
            </>
          ) : (
            <>
              Each time, one person takes <strong className="tabular-nums">{roundSLE(pot)}</strong>.
            </>
          )}
        </Notice>
        {error && <Notice tone="bad">{error}</Notice>}
        <MainButton type="submit" missing={!startsOn && 'Choose the first day.'} busy={busy && 'One moment…'}>
          Create it
        </MainButton>
      </form>
    </Page>
  );
};

const JoinOsusu: React.FC<{
  group: OsusuGroup;
  snapshot: WorkspaceSnapshot;
  onBack: () => void;
  onJoined: (answer: Answer) => void;
}> = ({ group, snapshot, onBack, onJoined }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<SecurityChallengeContext | null>(null);
  const organiser = group.members.find((m) => m.isOrganiser);
  const started = group.status !== 'gathering';
  const full = group.members.length >= group.size;

  const join = async (scaToken: string) => {
    setBusy(true);
    setError(null);
    try {
      onJoined(await api.joinOsusu(group.code, scaToken));
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  };

  return (
    <Page title={group.name} hint={organiser && `Started by ${organiser.name} (${organiser.handle})`} onBack={onBack} inner>
      <div className="space-y-6">
        <List>
          <Row title={amountEvery(group)} detail="What each person pays" />
          <Row title={roundSLE(group.pot)} detail="What one person takes each time" />
          <Row title={dayName(group.startsOn)} detail="The first payment" />
          <Row title={`${group.members.length} of ${group.size} people`} detail={group.members.map((m) => m.name).join(', ')} />
        </List>
        {started || full ? (
          <Notice tone="careful">{started ? 'This Osusu has already started, so nobody new can join.' : 'This Osusu is full.'}</Notice>
        ) : (
          <>
            <div className="text-base text-ink">
              <p className="font-semibold">If you join, you agree that:</p>
              <ul className="mt-2 list-disc space-y-2 pl-5">
                <li>
                  We take {roundSLE(group.amount)} from your wallet each time, until everybody has had a turn. Also after you have had yours.
                </li>
                {group.keepBack > 0 && (
                  <li>
                    {group.keepBack === 50 ? 'Half' : 'A quarter'} of what you still have to pay is kept back from your turn. It covers payments you miss,
                    and you get the rest at the end.
                  </li>
                )}
                <li>If you miss a payment, you owe it to the person whose turn it was.</li>
              </ul>
              <p className="mt-4 text-ink-muted">Join only with people you know. Anbarr Pay does not pay for somebody who stops.</p>
            </div>
            {error && <Notice tone="bad">{error}</Notice>}
            <MainButton
              busy={busy && 'One moment…'}
              onClick={() =>
                setChallenge(approval(snapshot, `osusu:${group.id.toLowerCase()}:join`, group.amount, `Join ${group.name}`, amountEvery(group), join))
              }
            >
              Agree and join
            </MainButton>
          </>
        )}
      </div>
      <SecurityChallengeModal open={challenge !== null} context={challenge} onClose={() => setChallenge(null)} />
    </Page>
  );
};

const OsusuPage: React.FC<ScreenProps & { initial: OsusuGroup }> = ({ initial, snapshot, onBack, onOpen, onSnapshotUpdate }) => {
  const [g, setG] = useState(initial);
  const [step, setStep] = useState<'group' | 'pay' | 'begin'>('group');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<SecurityChallengeContext | null>(null);

  const look = useCallback(async () => setG((await api.getOsusu(g.id)).group), [g.id]);

  // Other people pay and join while this is open.
  const over = g.status === 'finished' || g.status === 'stopped';
  useEffect(() => {
    if (over) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') look().catch(() => {});
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [over, look]);

  const act = async (work: () => Promise<Answer>, said?: string) => {
    setBusy(true);
    setError(null);
    try {
      const answer = await work();
      setG(answer.group);
      setStep('group');
      onSnapshotUpdate(answer.snapshot, said);
    } catch (err) {
      setError(messageOf(err));
      look().catch(() => {});
    } finally {
      setAsking(false);
      setBusy(false);
    }
  };

  if (step === 'pay') {
    return (
      <PayFlow
        snapshot={snapshot}
        onSnapshotUpdate={onSnapshotUpdate}
        onOpen={onOpen}
        onBack={() => setStep('group')}
        onDone={() => setStep('group')}
        plan={{
          title: 'Pay your Osusu',
          to: { name: g.name, detail: `Turn ${g.round} of ${g.size}`, icon: 'group' },
          confirm: `Pay ${g.name}`,
          action: 'transfer',
          // One payment for each person and turn, so a second try can never take the money twice.
          target: `osusu:${g.id.toLowerCase()}:${g.round}`,
          amount: g.amount,
          fixed: true,
          atOnce: true,
          send: async ({ scaToken, key }) => {
            const answer = await api.payOsusu(g.id, { round: g.round, scaToken, idempotencyKey: key });
            setG(answer.group);
            return answer;
          },
          done: (amount) => ({ title: `${formatSLE(amount)} paid`, detail: `Into ${g.name}.` }),
        }}
      />
    );
  }

  const pin = (title: string, work: (scaToken: string) => Promise<void>) =>
    setChallenge(approval(snapshot, `osusu:${g.id.toLowerCase()}:join`, g.amount, title, amountEvery(g), work));

  if (step === 'begin') {
    return (
      <>
        <BeginOsusu
          group={g}
          busy={busy}
          error={error}
          onBack={() => {
            setError(null);
            setStep('group');
          }}
          onBegin={(order) => pin(`Start ${g.name}`, (scaToken) => act(() => api.beginOsusu(g.id, order, scaToken), 'The Osusu has started'))}
        />
        <SecurityChallengeModal open={challenge !== null} context={challenge} onClose={() => setChallenge(null)} />
      </>
    );
  }

  const whose = g.members.find((m) => m.turn === g.round);
  const waiting = g.members.filter((m) => !m.paid);
  const link = `${window.location.origin}/?osusu=${g.code}`;
  const full = g.members.length >= g.size;
  const canLeave = g.canCancel || (g.status === 'gathering' && !g.isOrganiser);

  return (
    <Page title={g.name} hint={`${amountEvery(g)}, ${g.size} people`} onBack={onBack} inner>
      <div className="space-y-6">
        {error && <Notice tone="bad">{error}</Notice>}

        {g.iOwe > 0 && (
          <section className="space-y-4 rounded-3xl bg-danger-soft px-5 py-5">
            <p className="text-base text-ink">
              <strong className="text-danger">You owe {roundSLE(g.iOwe)}.</strong> You missed a payment, so somebody got less at their turn. We take it
              from your wallet as soon as there is money in it.
            </p>
            <MainButton busy={busy && 'One moment…'} onClick={() => void act(() => api.settleOsusu(g.id), 'Paid. Thank you')}>
              Pay {roundSLE(g.iOwe)} now
            </MainButton>
          </section>
        )}

        {g.status === 'gathering' && (
          <>
            {g.isOrganiser && full && <MainButton onClick={() => setStep('begin')}>Everybody is in. Start</MainButton>}
            <BigCode label={full ? 'Everybody is in. Your code' : `${g.members.length} of ${g.size} are in. Code for the others`} code={g.code} what="code" />
            {!full && (
              <WhatsAppLink
                className="w-full"
                text={`Join my Osusu "${g.name}" on Anbarr Pay: ${amountEvery(g)}, ${g.size} people. Code ${g.code}. ${link}`}
              >
                Send it on WhatsApp
              </WhatsAppLink>
            )}
            {g.isOrganiser && !full && g.members.length > 1 && (
              <QuietButton onClick={() => setStep('begin')}>Start with {g.members.length} people</QuietButton>
            )}
            {!g.isOrganiser && (
              <Notice>It starts when {g.members.find((m) => m.isOrganiser)?.name ?? 'the person who made it'} says everybody is in.</Notice>
            )}
          </>
        )}

        {g.status === 'running' && whose && (
          <section className="space-y-4 rounded-3xl border border-border bg-surface-card px-5 py-5">
            <div>
              <p className="text-[15px] text-ink-muted">
                Turn {g.round} of {g.size}
              </p>
              <h2 className="font-display text-xl font-bold text-ink">
                {whose.isMe ? `You take ${roundSLE(g.pot)}` : `${whose.name} takes ${roundSLE(g.pot)}`}
              </h2>
              <p className={`mt-1 text-base ${g.late ? 'font-semibold text-danger' : 'text-ink-muted'}`}>
                {g.late ? 'Late. It was for' : 'Everybody pays by'} {g.dueOn && dayName(g.dueOn)}. {g.members.length - waiting.length} of {g.members.length}{' '}
                have paid.
              </p>
            </div>
            {g.keptThisRound > 0 && (
              <p className="text-base text-ink">
                {whose.isMe ? 'You get' : 'They get'} <strong className="tabular-nums">{roundSLE(g.pot - g.keptThisRound)}</strong> now and{' '}
                <strong className="tabular-nums">{roundSLE(g.keptThisRound)}</strong> when the Osusu ends.
              </p>
            )}
            {g.late && g.waitsUntil && waiting.length > 0 && (
              <p className="text-base text-ink">
                We wait until {dayName(g.waitsUntil)}. Then the money goes out without the people who did not pay, and they owe it to{' '}
                {whose.isMe ? 'you' : whose.name}.
              </p>
            )}
            {g.canCollect ? (
              <MainButton busy={busy && 'One moment…'} onClick={() => void act(() => api.settleOsusu(g.id), 'The money is in your wallet')}>
                Take the money
              </MainButton>
            ) : g.iPaid ? (
              <Notice tone="good">You have paid.</Notice>
            ) : (
              <>
                <MainButton onClick={() => setStep('pay')}>Pay {roundSLE(g.amount)}</MainButton>
                {!g.late && <p className="text-[15px] text-ink-muted">Or keep it in your wallet, and we take it on the day.</p>}
              </>
            )}
            {waiting.length > 0 && g.iPaid && (
              <WhatsAppLink
                className="w-full"
                text={`Osusu "${g.name}": we are waiting for ${waiting.map((m) => m.name).join(', ')}. Please pay ${roundSLE(g.amount)}. ${link}`}
              >
                Remind the others
              </WhatsAppLink>
            )}
          </section>
        )}

        {g.status === 'finished' && <Notice tone="good">Finished. Everybody has had a turn.</Notice>}
        {g.status === 'stopped' && <Notice>This Osusu was cancelled. Money that was waiting went back to the people who paid it.</Notice>}
        {g.myKept > 0 && (
          <Notice>
            {roundSLE(g.myKept)} of your turn is kept back. You get it when the Osusu ends, if you keep paying.
          </Notice>
        )}

        <List title={g.status === 'gathering' ? 'People' : 'Turns'}>
          {g.members.map((m) => (
            <Row
              key={m.handle}
              lead={m.turn && <TurnNumber n={m.turn} now={m.turn === g.round && g.status === 'running'} />}
              title={m.isMe ? `${m.name} (you)` : m.name}
              detail={
                <>
                  {m.turnOn ? (m.received ? 'Has had their turn' : dayName(m.turnOn)) : m.handle}
                  {m.owes > 0 && <span className="block font-semibold text-danger">Owes {roundSLE(m.owes)}</span>}
                </>
              }
              end={personEnd(m)}
            />
          ))}
        </List>

        {canLeave && (
          <p className="text-center">
            <TextButton className="!text-danger" disabled={busy} onClick={() => setAsking(true)}>
              {g.isOrganiser ? 'Cancel this Osusu' : 'Leave this Osusu'}
            </TextButton>
          </p>
        )}
      </div>

      {asking && (
        <Sheet title={g.isOrganiser ? 'Cancel it for everybody?' : 'Leave this Osusu?'} onClose={() => setAsking(false)}>
          {g.isOrganiser && <p className="text-base text-ink-muted">Money that people already paid goes back to them.</p>}
          <div className="mt-6 space-y-3">
            <MainButton
              busy={busy && 'One moment…'}
              onClick={async () => {
                if (g.isOrganiser) return act(() => api.cancelOsusu(g.id), 'The Osusu was cancelled');
                setBusy(true);
                try {
                  await api.leaveOsusu(g.id);
                  onBack();
                } catch (err) {
                  setError(messageOf(err));
                  setAsking(false);
                  setBusy(false);
                }
              }}
            >
              {g.isOrganiser ? 'Yes, cancel it' : 'Yes, leave'}
            </MainButton>
            <QuietButton disabled={busy} onClick={() => setAsking(false)}>
              No, keep it
            </QuietButton>
          </div>
        </Sheet>
      )}
    </Page>
  );

  function personEnd(m: OsusuPerson): React.ReactNode {
    if (g.status === 'running') {
      const look = m.paid ? 'text-success' : g.late ? 'text-danger' : 'text-ink-muted';
      return <span className={`shrink-0 text-[15px] font-semibold ${look}`}>{m.paid ? 'Paid' : g.late ? 'Late' : 'Not yet'}</span>;
    }
    if (g.status !== 'gathering' || !g.isOrganiser || m.isMe) return null;
    return (
      <TextButton
        disabled={busy}
        aria-label={`Take ${m.name} out`}
        onClick={() =>
          void act(async () => {
            await api.leaveOsusu(g.id, m.handle);
            return { ...(await api.getOsusu(g.id)), snapshot };
          })
        }
      >
        Remove
      </TextButton>
    );
  }
};

const TurnNumber: React.FC<{ n: number; now?: boolean }> = ({ n, now }) => (
  <span
    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base font-bold tabular-nums ${
      now ? 'bg-primary text-on-primary' : 'bg-surface-muted text-ink'
    }`}
  >
    {n}
  </span>
);

/** The last step before it starts: who takes the money first. */
const BeginOsusu: React.FC<{
  group: OsusuGroup;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onBegin: (order: 'draw' | string[]) => void;
}> = ({ group, busy, error, onBack, onBegin }) => {
  const [how, setHow] = useState('draw');
  const [order, setOrder] = useState(() => group.members.map((m) => m.handle));
  const nameOf = (handle: string) => group.members.find((m) => m.handle === handle)?.name ?? handle;

  // Somebody can still join or leave while this is open.
  const people = group.members.map((m) => m.handle).join();
  useEffect(() => setOrder(people.split(',')), [people]);

  return (
    <Page
      title={`Start with ${group.members.length} people?`}
      hint={`Nobody can join or leave after this. Each turn is ${roundSLE(group.amount * group.members.length)}.`}
      onBack={onBack}
      inner
    >
      <div className="space-y-6">
        <Choices
          label="Who goes first?"
          value={how}
          onChange={setHow}
          options={[
            { value: 'draw', title: 'Draw lots', detail: 'Chance decides the order' },
            { value: 'choose', title: 'I choose the order', detail: 'Put the people you trust most at the top' },
          ]}
        />
        {how === 'choose' && (
          <List>
            {order.map((handle, i) => (
              <Row
                key={handle}
                lead={<TurnNumber n={i + 1} />}
                title={nameOf(handle)}
                end={
                  i > 0 ? (
                    <button
                      type="button"
                      aria-label={`Move ${nameOf(handle)} up`}
                      onClick={() => setOrder((now) => [...now.slice(0, i - 1), now[i], now[i - 1], ...now.slice(i + 1)])}
                      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-primary hover:bg-primary-soft cursor-pointer"
                    >
                      <Icon name="arrow_upward" />
                    </button>
                  ) : (
                    <span />
                  )
                }
              />
            ))}
          </List>
        )}
        {error && <Notice tone="bad">{error}</Notice>}
        <MainButton busy={busy && 'One moment…'} onClick={() => onBegin(how === 'draw' ? 'draw' : order)}>
          Start the Osusu
        </MainButton>
      </div>
    </Page>
  );
};
