import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatSLE } from '../../lib/api';
import { shareSheet } from '../../lib/nativeApp';
import { OSUSU_EVERY, OSUSU_MAX_AMOUNT, OSUSU_MAX_PEOPLE, OSUSU_MAX_POT, osusuKeptPayments, type OsusuEvery } from '../../lib/osusu';
import type { OsusuGroup, WorkspaceSnapshot } from '../../types';
import { fieldClass, Icon } from '../fundraisers/shared';
import { SecurityChallengeContext, SecurityChallengeModal } from '../SecurityChallengeModal';

interface OsusuHomeProps {
  snapshot: WorkspaceSnapshot | null;
  /** From an invite link: show that group and ask to join. */
  initialCode?: string | null;
  onInitialOpened?: () => void;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, toast?: string) => void;
  onSignIn: () => void;
}

const dayName = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const todayIso = () => new Date().toISOString().slice(0, 10);
const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'That did not work. Try again.');

const mainButton = 'w-full min-h-[52px] px-5 rounded-full bg-primary text-on-primary text-base font-bold font-display hover:bg-primary-hover disabled:opacity-60 cursor-pointer';
const quietButton = 'min-h-[44px] px-4 rounded-full border border-border text-sm font-semibold text-ink hover:bg-surface-muted disabled:opacity-60 cursor-pointer';
const card = 'bg-surface-card border border-border rounded-3xl p-5';

/** Asks for the PIN or fingerprint. Joining and starting both agree to the payments on each due day. */
const approval = (
  snapshot: WorkspaceSnapshot,
  target: string,
  amount: number,
  title: string,
  subtitle: string,
  onAuthorized: (scaToken: string) => void | Promise<void>,
): SecurityChallengeContext => ({
  mode: 'action-sca',
  identifier: snapshot.user.handle,
  displayName: snapshot.user.name,
  biometricsEnrolled: snapshot.user.biometricsEnabled,
  action: 'transfer',
  target,
  amount,
  title,
  subtitle,
  onAuthorized,
});

const KEEP_BACK: Array<{ id: number; label: string; hint: string }> = [
  { id: 50, label: 'Half', hint: 'Half of what they still have to pay is kept back. Safest for the group.' },
  { id: 25, label: 'A quarter', hint: 'A quarter of what they still have to pay is kept back.' },
  { id: 0, label: 'Nothing', hint: 'They take the whole pot. Only for people who trust each other fully.' },
];

const ErrorNote: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="p-3 rounded-xl bg-danger-soft text-danger text-sm" role="alert">{children}</div>
);

/** Opens each Osusu page at its top: on a phone it starts below the service icons. */
const BackButton: React.FC<{ onClick: () => void }> = ({ onClick }) => {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, []);
  return (
    <button ref={ref} type="button" onClick={onClick} className="scroll-mt-20 inline-flex items-center gap-1.5 h-11 pr-3 text-sm font-semibold text-ink-muted hover:text-ink cursor-pointer">
      <Icon name="arrow_back" /> Osusu
    </button>
  );
};

/** Services → Osusu: your groups, start one, or join one with a code. */
export const OsusuHome: React.FC<OsusuHomeProps> = ({ snapshot, initialCode, onInitialOpened, onSnapshotUpdate, onSignIn }) => {
  const [groups, setGroups] = useState<OsusuGroup[] | null>(null);
  const [view, setView] = useState<'list' | 'start' | 'group' | 'join'>('list');
  const [open, setOpen] = useState<OsusuGroup | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signedIn = Boolean(snapshot);

  const load = useCallback(async () => {
    try {
      setGroups((await api.listOsusu()).groups);
      setError(null);
    } catch (err) {
      setError(messageOf(err));
    }
  }, []);

  const lookUp = useCallback(async (raw: string) => {
    setBusy(true);
    setError(null);
    try {
      const { group } = await api.findOsusu(raw);
      setOpen(group);
      setView(group.isMember ? 'group' : 'join');
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (signedIn) void load();
  }, [signedIn, load]);

  useEffect(() => {
    if (!signedIn || !initialCode) return;
    void lookUp(initialCode);
    onInitialOpened?.();
  }, [signedIn, initialCode, lookUp, onInitialOpened]);

  const show = (group: OsusuGroup) => {
    setOpen(group);
    setView('group');
  };
  const back = () => {
    setView('list');
    setOpen(null);
    setError(null);
    void load();
  };

  if (!snapshot) {
    return (
      <section className={`${card} text-center space-y-4`}>
        <h2 className="font-display text-lg font-bold text-ink">Save together with an Osusu</h2>
        <p className="text-sm text-ink-muted">Everyone pays the same amount, and each time one person takes the whole pot.</p>
        <button type="button" onClick={onSignIn} className={mainButton}>Sign in to start or join</button>
      </section>
    );
  }
  if (view === 'start') {
    return (
      <StartOsusu
        onBack={back}
        onStarted={(group, snap) => {
          onSnapshotUpdate(snap);
          show(group);
        }}
      />
    );
  }
  if (view === 'join' && open) {
    return (
      <JoinOsusu
        group={open}
        snapshot={snapshot}
        onBack={back}
        onJoined={(group, snap) => {
          onSnapshotUpdate(snap, `You joined ${group.name}`);
          show(group);
        }}
      />
    );
  }
  if (view === 'group' && open) {
    return <OsusuPage key={open.id} initial={open} snapshot={snapshot} onBack={back} onSnapshotUpdate={onSnapshotUpdate} />;
  }

  return (
    <div className="space-y-5">
      <section className="rounded-3xl bg-hero text-on-hero p-6 space-y-4">
        <div className="space-y-1.5 max-w-xl">
          <h2 className="font-display text-xl sm:text-2xl font-bold tracking-tight">Osusu</h2>
          <p className="text-sm text-white/85">Everyone pays the same amount. Each time, one person takes the whole pot, until everybody has had a turn.</p>
        </div>
        <button type="button" onClick={() => setView('start')} className="min-h-[48px] px-6 rounded-full bg-coral text-on-coral text-base font-bold font-display hover:brightness-105 cursor-pointer">
          Start an Osusu
        </button>
      </section>

      {error && <ErrorNote>{error}</ErrorNote>}

      {groups && groups.length > 0 && (
        <section aria-labelledby="my-osusu" className="space-y-3">
          <h2 id="my-osusu" className="font-display text-lg font-bold text-ink">Your groups</h2>
          <ul className="grid sm:grid-cols-2 gap-3">
            {groups.map((g) => (
              <li key={g.id}>
                <button type="button" onClick={() => show(g)} className="w-full text-left bg-surface-card border border-border hover:border-border-strong rounded-2xl p-4 flex items-center justify-between gap-3 cursor-pointer">
                  <span className="min-w-0">
                    <span className="block font-semibold text-ink truncate">{g.name}</span>
                    <span className="block text-sm text-ink-muted">{formatSLE(g.amount)} {OSUSU_EVERY[g.every].each}</span>
                  </span>
                  <span className={`shrink-0 text-sm font-semibold ${g.iOwe > 0 ? 'text-danger' : g.status !== 'running' || (g.iPaid && !g.canCollect) ? 'text-ink-muted' : g.late && !g.iPaid ? 'text-danger' : 'text-primary'}`}>{shortStatus(g)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <form
        className={`${card} space-y-3`}
        onSubmit={(e) => {
          e.preventDefault();
          if (code.trim()) void lookUp(code);
        }}
      >
        <label htmlFor="osusu-code" className="block text-sm font-semibold text-ink">Someone sent you a code?</label>
        <div className="flex gap-2">
          <input id="osusu-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={12} autoCapitalize="characters" autoComplete="off" className={`${fieldClass} flex-1 min-w-0 font-semibold tracking-widest`} />
          <button type="submit" disabled={busy || !code.trim()} className="shrink-0 min-h-[48px] px-5 rounded-full bg-primary text-on-primary text-sm font-semibold disabled:opacity-60 cursor-pointer">Look</button>
        </div>
      </form>
    </div>
  );
};

function shortStatus(g: OsusuGroup): string {
  if (g.status === 'gathering') return `${g.members.length} of ${g.size} joined`;
  if (g.status === 'finished' && !g.iOwe) return 'Finished';
  if (g.status === 'stopped') return 'Cancelled';
  if (g.iOwe > 0) return `You owe ${formatSLE(g.iOwe)}`;
  if (g.canCollect) return 'Collect your pot';
  return g.iPaid ? 'Paid' : g.late ? 'Late' : 'Pay now';
}

const Terms: React.FC<{ group: Pick<OsusuGroup, 'amount' | 'every' | 'size' | 'pot'>; startsOn?: string }> = ({ group, startsOn }) => (
  <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
    {[
      ['Each person pays', formatSLE(group.amount)],
      ['How often', OSUSU_EVERY[group.every].label],
      ['People', String(group.size)],
      ['The pot', formatSLE(group.pot)],
      ...(startsOn ? [['First payment', dayName(startsOn)]] : []),
    ].map(([k, v]) => (
      <div key={k}>
        <dt className="text-ink-muted">{k}</dt>
        <dd className="font-semibold text-ink tabular-nums">{v}</dd>
      </div>
    ))}
  </dl>
);

const StartOsusu: React.FC<{ onBack: () => void; onStarted: (g: OsusuGroup, snap: WorkspaceSnapshot) => void }> = ({ onBack, onStarted }) => {
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [size, setSize] = useState('5');
  const [every, setEvery] = useState<OsusuEvery>('week');
  const [startsOn, setStartsOn] = useState(todayIso);
  const [keepBack, setKeepBack] = useState(50);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pot = Number(amount) * Number(size);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (name.trim().length < 3) return setError('Give your Osusu a name of at least 3 letters.');
    if (!(Number(amount) >= 1)) return setError('Enter how much each person pays.');
    setBusy(true);
    try {
      const res = await api.startOsusu({ name: name.trim(), amount: Number(amount), size: Number(size), every, startsOn, keepBack });
      onStarted(res.group, res.snapshot);
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  };

  return (
    <div className="max-w-xl mx-auto space-y-4">
      <BackButton onClick={onBack} />
      <form onSubmit={submit} className={`${card} space-y-5`} noValidate>
        <h2 className="font-display text-xl font-bold text-ink">Start an Osusu</h2>
        <div>
          <label htmlFor="osusu-name" className="block text-sm font-semibold text-ink mb-1.5">Name</label>
          <input id="osusu-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={50} placeholder="Lumley market women" className={fieldClass} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="osusu-amount" className="block text-sm font-semibold text-ink mb-1.5">Each pays (SLE)</label>
            <input id="osusu-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} placeholder="100" className={`${fieldClass} tabular-nums`} />
          </div>
          <div>
            <label htmlFor="osusu-size" className="block text-sm font-semibold text-ink mb-1.5">People</label>
            <input id="osusu-size" inputMode="numeric" value={size} onChange={(e) => setSize(e.target.value.replace(/\D/g, '').slice(0, 2))} className={`${fieldClass} tabular-nums`} />
          </div>
        </div>
        <fieldset>
          <legend className="text-sm font-semibold text-ink mb-2">How often</legend>
          <div className="grid grid-cols-3 gap-2">
            {(Object.keys(OSUSU_EVERY) as OsusuEvery[]).map((k) => (
              <button key={k} type="button" aria-pressed={every === k} onClick={() => setEvery(k)} className={`min-h-[48px] rounded-xl border text-sm font-semibold cursor-pointer ${every === k ? 'border-primary bg-primary-soft text-primary' : 'border-border text-ink'}`}>
                {OSUSU_EVERY[k].label}
              </button>
            ))}
          </div>
        </fieldset>
        <div>
          <label htmlFor="osusu-start" className="block text-sm font-semibold text-ink mb-1.5">First payment</label>
          <input id="osusu-start" type="date" min={todayIso()} value={startsOn} onChange={(e) => setStartsOn(e.target.value)} className={fieldClass} />
        </div>
        <fieldset>
          <legend className="text-sm font-semibold text-ink">Keep back from each pot</legend>
          <p className="text-sm text-ink-muted mt-0.5 mb-2">So nobody takes the pot and stops paying. It covers payments they miss, and they get the rest at the end.</p>
          <div className="grid grid-cols-3 gap-2">
            {KEEP_BACK.map((k) => (
              <button key={k.id} type="button" aria-pressed={keepBack === k.id} onClick={() => setKeepBack(k.id)} className={`min-h-[48px] rounded-xl border text-sm font-semibold cursor-pointer ${keepBack === k.id ? 'border-primary bg-primary-soft text-primary' : 'border-border text-ink'}`}>
                {k.label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-sm text-ink-muted">{KEEP_BACK.find((k) => k.id === keepBack)?.hint}</p>
        </fieldset>
        {pot > 0 && (
          <p className="p-3 rounded-xl bg-primary-soft text-sm text-ink">
            {pot > OSUSU_MAX_POT || Number(amount) > OSUSU_MAX_AMOUNT || Number(size) > OSUSU_MAX_PEOPLE
              ? `The most is ${formatSLE(OSUSU_MAX_AMOUNT)} each, ${OSUSU_MAX_PEOPLE} people and a pot of ${formatSLE(OSUSU_MAX_POT)}.`
              : <PotSplit amount={Number(amount)} people={Number(size)} keepBack={keepBack} />}
          </p>
        )}
        {error && <ErrorNote>{error}</ErrorNote>}
        <button type="submit" disabled={busy} className={mainButton}>{busy ? 'One moment…' : 'Create and invite people'}</button>
      </form>
    </div>
  );
};

/** The first pot in numbers: what arrives now and what comes at the end. */
const PotSplit: React.FC<{ amount: number; people: number; keepBack: number }> = ({ amount, people, keepBack }) => {
  const kept = osusuKeptPayments(keepBack, people, 1) * amount;
  const pot = amount * people;
  if (kept === 0) return <>Each time, one person takes <strong className="tabular-nums">{formatSLE(pot)}</strong>.</>;
  return (
    <>
      The pot is <strong className="tabular-nums">{formatSLE(pot)}</strong>. The first person takes <strong className="tabular-nums">{formatSLE(pot - kept)}</strong> at once and{' '}
      <strong className="tabular-nums">{formatSLE(kept)}</strong> when it finishes. Less is kept back each round, and the last person takes it all.
    </>
  );
};

const JoinOsusu: React.FC<{ snapshot: WorkspaceSnapshot; group: OsusuGroup; onBack: () => void; onJoined: (g: OsusuGroup, snap: WorkspaceSnapshot) => void }> = ({ snapshot, group, onBack, onJoined }) => {
  const [busy, setBusy] = useState(false);
  const [sca, setSca] = useState<SecurityChallengeContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const organiser = group.members.find((m) => m.isOrganiser);
  const full = group.members.length >= group.size;
  const closed = group.status !== 'gathering' || full;
  const join = async (scaToken: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.joinOsusu(group.code, scaToken);
      onJoined(res.group, res.snapshot);
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  };
  return (
    <div className="max-w-xl mx-auto space-y-4">
      <BackButton onClick={onBack} />
      <section className={`${card} space-y-5`}>
        <div>
          <h2 className="font-display text-xl font-bold text-ink">{group.name}</h2>
          {organiser && <p className="text-sm text-ink-muted">Started by {organiser.name} ({organiser.handle})</p>}
        </div>
        <Terms group={group} startsOn={group.startsOn} />
        <div>
          <h3 className="text-sm font-semibold text-ink">In it so far</h3>
          <p className="text-sm text-ink-muted">{group.members.map((m) => m.name).join(', ')}</p>
        </div>
        <div className="p-4 rounded-2xl bg-surface-muted text-sm text-ink space-y-2">
          <p className="font-semibold">When you join, you agree that:</p>
          <ul className="list-disc pl-5 space-y-1.5">
            <li>{formatSLE(group.amount)} is taken from your wallet on each due day, until everyone has had a turn. That includes the rounds after yours.</li>
            {group.keepBack > 0 && <li>{group.keepBack === 50 ? 'Half' : 'A quarter'} of what you still have to pay is kept back from your pot. It covers payments you miss, and you get the rest at the end.</li>}
            <li>A payment you miss is a debt to the person whose turn it was. You cannot join another Osusu until it is paid.</li>
          </ul>
          <p>Join only with people you know. Anbarr Pay does not pay for anyone who stops.</p>
        </div>
        {error && <ErrorNote>{error}</ErrorNote>}
        {closed ? (
          <p className="text-sm font-semibold text-ink">{full && group.status === 'gathering' ? 'This Osusu is full.' : 'This Osusu has already started, so nobody new can join.'}</p>
        ) : (
          <button type="button" onClick={() => setSca(approval(snapshot, `osusu:${group.id.toLowerCase()}:join`, group.amount, `Join ${group.name}`, `${formatSLE(group.amount)} ${OSUSU_EVERY[group.every].each}`, join))} disabled={busy} className={mainButton}>
            {busy ? 'One moment…' : 'Agree and join'}
          </button>
        )}
      </section>
      <SecurityChallengeModal open={Boolean(sca)} context={sca} onClose={() => setSca(null)} />
    </div>
  );
};

const OsusuPage: React.FC<{
  initial: OsusuGroup;
  snapshot: WorkspaceSnapshot;
  onBack: () => void;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, toast?: string) => void;
}> = ({ initial, snapshot, onBack, onSnapshotUpdate }) => {
  const [g, setG] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<'start' | 'cancel' | 'leave' | null>(null);
  const [sca, setSca] = useState<SecurityChallengeContext | null>(null);
  const [copied, setCopied] = useState(false);
  const [order, setOrder] = useState<string[] | null>(null);

  // Other people pay and join while this is open.
  useEffect(() => {
    if (g.status === 'finished' || g.status === 'stopped') return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') api.getOsusu(g.id).then((r) => setG(r.group)).catch(() => {});
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [g.id, g.status]);

  const act = async (fn: () => Promise<{ group: OsusuGroup; snapshot: WorkspaceSnapshot }>, toast?: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      setG(res.group);
      setAsking(null);
      onSnapshotUpdate(res.snapshot, toast);
    } catch (err) {
      setError(messageOf(err));
      api.getOsusu(g.id).then((r) => setG(r.group)).catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const receiver = g.members.find((m) => m.turn === g.round);
  const waiting = g.members.filter((m) => !m.paid);
  const short = snapshot.user.balance < g.amount;
  const link = `${window.location.origin}/?osusu=${g.code}`;
  const invite = `Join my Osusu "${g.name}" on Anbarr Pay: ${formatSLE(g.amount)} ${OSUSU_EVERY[g.every].each}, ${g.size} people. Code ${g.code}`;
  const whatsApp = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`;
  const share = shareSheet();

  const begin = (how: 'draw' | 'joined' | string[]) =>
    setSca(
      approval(snapshot, `osusu:${g.id.toLowerCase()}:join`, g.amount, `Start ${g.name}`, `${formatSLE(g.amount)} ${OSUSU_EVERY[g.every].each}`, (scaToken) =>
        act(() => api.beginOsusu(g.id, how, scaToken), 'The Osusu has started'),
      ),
    );

  const pay = () =>
    setSca(
      approval(snapshot, `osusu:${g.id.toLowerCase()}:${g.round}`, g.amount, `Pay ${formatSLE(g.amount)}`, `${g.name}, round ${g.round} of ${g.size}`, (scaToken) =>
        act(async () => {
          // One payment per person per round, so a repeat can never take the money twice.
          const idempotencyKey = `osu-${Date.now()}-${Math.random().toString(36).slice(2)}`;
          return api.payOsusu(g.id, { round: g.round, scaToken, idempotencyKey });
        }, `You paid ${formatSLE(g.amount)} into ${g.name}`),
      ),
    );

  const moveUp = (i: number) =>
    setOrder((o) => {
      const next = (o ?? []).slice();
      [next[i - 1], next[i]] = [next[i], next[i - 1]];
      return next;
    });

  return (
    <div className="max-w-2xl mx-auto space-y-4">
      <BackButton onClick={onBack} />

      <header>
        <h2 className="font-display text-2xl font-bold text-ink leading-tight">{g.name}</h2>
        <p className="text-sm text-ink-muted">{formatSLE(g.amount)} {OSUSU_EVERY[g.every].each}, {g.size} people</p>
      </header>

      {error && <ErrorNote>{error}</ErrorNote>}

      {g.iOwe > 0 && (
        <section className="rounded-3xl bg-danger-soft p-5 space-y-3">
          <p className="text-sm text-ink">
            <strong className="text-danger">You owe {formatSLE(g.iOwe)}.</strong> You missed a payment, so someone’s pot went out short. It is taken from your wallet as soon as there is money in it.
          </p>
          <button type="button" disabled={busy} onClick={() => void act(() => api.settleOsusu(g.id), 'Paid. Thank you')} className={mainButton}>Pay {formatSLE(g.iOwe)} now</button>
        </section>
      )}

      {g.status === 'gathering' && (
        <section className={`${card} space-y-4`}>
          <div>
            <h3 className="font-display text-lg font-bold text-ink">{g.members.length} of {g.size} people are in</h3>
            <p className="text-sm text-ink-muted">Send the code to people you know.</p>
          </div>
          <div className="rounded-2xl bg-surface-muted p-4 text-center font-display text-2xl font-bold tracking-[0.18em] text-ink select-all">{g.code}</div>
          <div className="flex flex-wrap gap-2">
            <a href={whatsApp(`${invite}\n${link}`)} target="_blank" rel="noopener noreferrer" className="flex-1 min-h-[48px] px-4 rounded-full bg-[#1f8f4e] hover:bg-[#1a7a42] text-white text-sm font-semibold inline-flex items-center justify-center">
              Invite on WhatsApp
            </a>
            <button
              type="button"
              className={`${quietButton} min-h-[48px]`}
              onClick={() => {
                if (share) return void share({ title: g.name, text: invite, url: link }).catch(() => {});
                void navigator.clipboard?.writeText(link).then(() => setCopied(true)).catch(() => {});
              }}
            >
              {share ? 'Share' : copied ? 'Copied' : 'Copy link'}
            </button>
          </div>
          {g.isOrganiser && g.members.length >= 2 && asking !== 'start' && (
            <button type="button" onClick={() => setAsking('start')} className={mainButton}>Start the Osusu</button>
          )}
          {asking === 'start' && (
            <div className="rounded-2xl bg-surface-muted p-4 space-y-3">
              <p className="text-sm text-ink">
                <strong>Start with {g.members.length} people?</strong> Nobody can join or leave after this. Each pot will be <strong className="tabular-nums">{formatSLE(g.amount * g.members.length)}</strong>. Who takes it first?
              </p>
              {order ? (
                <>
                  <p className="text-sm text-ink-muted">Put the people you trust most at the top. They take the pot first and must keep paying the longest.</p>
                  <ol className="rounded-2xl bg-surface-card divide-y divide-border">
                    {order.map((handle, i) => (
                      <li key={handle} className="flex items-center gap-3 pl-3 min-h-[48px]">
                        <span className="w-5 text-sm font-bold text-ink-muted tabular-nums">{i + 1}</span>
                        <span className="flex-1 min-w-0 truncate text-sm font-semibold text-ink">{g.members.find((m) => m.handle === handle)?.name ?? handle}</span>
                        {i > 0 && (
                          <button type="button" onClick={() => moveUp(i)} className="w-12 h-12 flex items-center justify-center text-primary cursor-pointer" aria-label={`Move ${g.members.find((m) => m.handle === handle)?.name ?? handle} up`}>
                            <Icon name="arrow_upward" />
                          </button>
                        )}
                      </li>
                    ))}
                  </ol>
                  <button type="button" disabled={busy} onClick={() => begin(order)} className={mainButton}>Start with this order</button>
                </>
              ) : (
                <div className="grid sm:grid-cols-2 gap-2">
                  <button type="button" disabled={busy} onClick={() => setOrder(g.members.map((m) => m.handle))} className="min-h-[48px] px-4 rounded-full bg-primary text-on-primary text-sm font-semibold disabled:opacity-60 cursor-pointer">I choose the order</button>
                  <button type="button" disabled={busy} onClick={() => begin('draw')} className={`${quietButton} min-h-[48px]`}>Draw lots</button>
                </div>
              )}
              <button type="button" onClick={() => { setAsking(null); setOrder(null); }} className="h-11 text-sm font-semibold text-ink-muted cursor-pointer">Not yet</button>
            </div>
          )}
          {!g.isOrganiser && <p className="text-sm text-ink-muted">It starts when {g.members.find((m) => m.isOrganiser)?.name ?? 'the organiser'} says everyone is in.</p>}
        </section>
      )}

      {g.status === 'running' && receiver && (
        <section className={`${card} space-y-4`}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm text-ink-muted">Round {g.round} of {g.size}</p>
              <h3 className="font-display text-lg font-bold text-ink">{receiver.isMe ? 'This pot is yours' : `${receiver.name} takes this pot`}</h3>
            </div>
            <span className="font-display text-xl font-bold text-ink tabular-nums whitespace-nowrap">{formatSLE(g.pot)}</span>
          </div>
          <p className={`text-sm font-semibold ${g.late ? 'text-danger' : 'text-ink-muted'}`}>
            {g.late ? 'Late. It was due' : 'Due'} {g.dueOn && dayName(g.dueOn)}. {g.members.length - waiting.length} of {g.members.length} have paid.
          </p>
          {g.keptThisRound > 0 && (
            <p className="text-sm text-ink">
              {receiver.isMe ? 'You take' : `${receiver.name} takes`} <strong className="tabular-nums">{formatSLE(g.pot - g.keptThisRound)}</strong> now and <strong className="tabular-nums">{formatSLE(g.keptThisRound)}</strong> when the Osusu finishes.
            </p>
          )}
          {g.late && g.waitsUntil && waiting.length > 0 && (
            <p className="text-sm text-ink">The pot waits until {dayName(g.waitsUntil)}. After that it goes out without anyone who has not paid, and they owe it to {receiver.isMe ? 'you' : receiver.name}.</p>
          )}
          {g.canCollect ? (
            <button type="button" disabled={busy} onClick={() => void act(() => api.settleOsusu(g.id), 'Your pot is in your wallet')} className={mainButton}>Collect your pot</button>
          ) : g.iPaid ? (
            <p className="p-3 rounded-xl bg-success-soft text-success text-sm font-semibold">You have paid this round.</p>
          ) : (
            <>
              <button type="button" disabled={busy || short} onClick={pay} className={mainButton}>{busy ? 'One moment…' : `Pay ${formatSLE(g.amount)}`}</button>
              {short && <p className="text-sm text-ink">Your wallet has {formatSLE(snapshot.user.balance)}. Add money on Home first.</p>}
              {!g.late && <p className="text-sm text-ink-muted">Or keep {formatSLE(g.amount)} in your wallet and we take it on the due day.</p>}
            </>
          )}
          {waiting.length > 0 && g.iPaid && (
            <a href={whatsApp(`Osusu "${g.name}": round ${g.round} is waiting for ${waiting.map((m) => m.name).join(', ')}. Please pay ${formatSLE(g.amount)}. ${window.location.origin}/?osusu=${g.code}`)} target="_blank" rel="noopener noreferrer" className={`${quietButton} inline-flex items-center`}>
              Remind them on WhatsApp
            </a>
          )}
        </section>
      )}

      {g.status === 'finished' && <p className="p-4 rounded-2xl bg-success-soft text-success text-sm font-semibold">Finished. Everybody has had their turn.</p>}
      {g.status === 'stopped' && <p className="p-4 rounded-2xl bg-surface-muted text-sm font-semibold text-ink">This Osusu was cancelled. Money that was waiting went back to the people who paid it.</p>}

      {g.myKept > 0 && (
        <p className="p-4 rounded-2xl bg-surface-muted text-sm text-ink">
          <strong className="tabular-nums">{formatSLE(g.myKept)}</strong> of your pot is kept back. It comes to your wallet when the Osusu finishes, as long as you keep paying.
        </p>
      )}

      <section className={card} aria-labelledby="osusu-people">
        <h3 id="osusu-people" className="font-display text-lg font-bold text-ink mb-1">{g.status === 'gathering' ? 'People' : 'Turns'}</h3>
        <ol className="divide-y divide-border">
          {g.members.map((m) => (
            <li key={m.handle} className="py-3 flex items-center gap-3">
              {m.turn && (
                <span className={`w-9 h-9 shrink-0 rounded-full flex items-center justify-center text-sm font-bold tabular-nums ${m.turn === g.round && g.status === 'running' ? 'bg-primary text-on-primary' : 'bg-surface-muted text-ink'}`}>{m.turn}</span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-ink truncate">{m.name}{m.isMe && ' (you)'}</span>
                <span className="block text-xs text-ink-muted">
                  {m.turnOn ? (m.received ? 'Has had the pot' : `Takes the pot ${dayName(m.turnOn)}`) : m.handle}
                </span>
                {m.owes > 0 && <span className="block text-xs font-semibold text-danger">Owes {formatSLE(m.owes)}</span>}
              </span>
              {g.status === 'running' && (
                <span className={`shrink-0 text-sm font-semibold ${m.paid ? 'text-success' : g.late ? 'text-danger' : 'text-ink-muted'}`}>{m.paid ? 'Paid' : g.late ? 'Late' : 'Not yet'}</span>
              )}
              {g.status === 'gathering' && g.isOrganiser && !m.isMe && (
                <button type="button" disabled={busy} onClick={() => void act(async () => { await api.leaveOsusu(g.id, m.handle); return { ...(await api.getOsusu(g.id)), snapshot }; })} className="h-11 px-2 text-sm font-semibold text-ink-muted hover:text-danger cursor-pointer" aria-label={`Take ${m.name} out`}>Remove</button>
              )}
            </li>
          ))}
        </ol>
      </section>

      {(g.canCancel || (g.status === 'gathering' && !g.isOrganiser)) && (
        asking === 'cancel' || asking === 'leave' ? (
          <div className={`${card} space-y-3`}>
            <p className="text-sm font-semibold text-ink">{asking === 'cancel' ? 'Cancel this Osusu for everyone? Money already paid goes back.' : 'Leave this Osusu?'}</p>
            <div className="flex gap-2">
              <button type="button" onClick={() => setAsking(null)} className={`${quietButton} flex-1`}>Keep it</button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (asking === 'cancel') return void act(() => api.cancelOsusu(g.id), 'The Osusu was cancelled');
                  setBusy(true);
                  api.leaveOsusu(g.id).then(onBack).catch((err) => { setError(messageOf(err)); setBusy(false); });
                }}
                className="flex-1 min-h-[44px] rounded-full bg-danger text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
              >
                {asking === 'cancel' ? 'Cancel it' : 'Leave'}
              </button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => setAsking(g.isOrganiser ? 'cancel' : 'leave')} className="h-11 text-sm font-semibold text-danger cursor-pointer">{g.isOrganiser ? 'Cancel this Osusu' : 'Leave this Osusu'}</button>
        )
      )}

      <SecurityChallengeModal open={Boolean(sca)} context={sca} onClose={() => setSca(null)} />
    </div>
  );
};
