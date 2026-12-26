import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatSLE, networkForPhone, ussdCodeIn, type MobileMoneyMovement } from '../../lib/api';
import { cannotDialCodes, dialHref } from '../../lib/nativeApp';
import type { FundraiserCampaign, FundraiserContribution, FundraiserUpdate, LedgerTransaction, WorkspaceSnapshot } from '../../types';
import { SecurityChallengeContext, SecurityChallengeModal } from '../SecurityChallengeModal';
import {
  CoverImage,
  daysLeft,
  fieldClass,
  Icon,
  percentRaised,
  preparePhoto,
  ProgressBar,
  ShareButtons,
  StatusChip,
  timeAgo,
  wholeSLE,
} from './shared';

interface FundraiserPageProps {
  fundraiserId: string;
  snapshot: WorkspaceSnapshot | null;
  onSnapshotUpdate?: (snapshot: WorkspaceSnapshot, toast?: string) => void;
  /** In the app: back to the list. */
  onBack?: () => void;
  /** Signed out: sign in to give from a wallet. */
  onSignIn?: () => void;
  onSelectTransaction?: (tx: LedgerTransaction) => void;
  /** Opened right after the organiser started it: say so and offer sharing. */
  justCreated?: boolean;
}

interface Detail {
  campaign: FundraiserCampaign;
  contributions: FundraiserContribution[];
  updates: FundraiserUpdate[];
  mobileMoney: boolean;
  /** Organiser only: the money can go straight to their phone with no fee. */
  freeCashout?: boolean;
}

const newKey = (prefix: string) =>
  `${prefix}-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;

export const FundraiserPage: React.FC<FundraiserPageProps> = ({
  fundraiserId,
  snapshot,
  onSnapshotUpdate,
  onBack,
  onSignIn,
  onSelectTransaction,
  justCreated,
}) => {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [donateOpen, setDonateOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [showAllGifts, setShowAllGifts] = useState(false);
  const [scaContext, setScaContext] = useState<SecurityChallengeContext | null>(null);
  const [notice, setNotice] = useState<string | null>(justCreated ? 'Your fundraiser is live. Share the link so people can give.' : null);

  const load = useCallback(async () => {
    try {
      const res = await api.getFundraiser(fundraiserId);
      setDetail(res);
      setNotFound(false);
      setLoadError(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/not found/i.test(msg)) setNotFound(true);
      else setLoadError(msg || 'This page could not load. Check your connection and try again.');
    }
  }, [fundraiserId]);

  useEffect(() => {
    void load();
  }, [load]);

  // The tab title follows the fundraiser while it is open.
  useEffect(() => {
    if (!detail) return;
    const before = document.title;
    document.title = `${detail.campaign.title} | Fundraiser on Anbarr Pay`;
    return () => {
      document.title = before;
    };
  }, [detail]);

  if (notFound) {
    return (
      <div className="mx-auto max-w-lg px-4 py-14 text-center space-y-4">
        <span className="mx-auto w-14 h-14 rounded-full bg-surface-muted text-ink-subtle flex items-center justify-center">
          <Icon name="search_off" size={28} />
        </span>
        <h1 className="font-display text-xl font-bold text-ink">This fundraiser is not available</h1>
        <p className="text-sm text-ink-muted">It may have been paused or closed by its organiser, or the link is not complete.</p>
        {onBack ? (
          <button type="button" onClick={onBack} className="h-12 px-6 rounded-full bg-primary text-on-primary font-semibold cursor-pointer">
            See other fundraisers
          </button>
        ) : (
          <a href="/" className="inline-flex items-center h-12 px-6 rounded-full bg-primary text-on-primary font-semibold">
            Go to Anbarr Pay
          </a>
        )}
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="mx-auto max-w-5xl px-4 sm:px-6 py-6 space-y-4" aria-busy="true">
        {loadError ? (
          <div className="p-4 rounded-2xl bg-danger-soft text-danger text-sm flex items-center justify-between gap-3" role="alert">
            <span>{loadError}</span>
            <button type="button" onClick={() => void load()} className="h-10 px-4 rounded-full bg-surface-card text-ink text-sm font-semibold cursor-pointer">
              Try again
            </button>
          </div>
        ) : (
          <>
            <div className="h-8 w-2/3 rounded-lg bg-surface-muted animate-pulse" />
            <div className="aspect-[16/9] max-h-[420px] rounded-3xl bg-surface-muted animate-pulse" />
            <div className="h-28 rounded-2xl bg-surface-muted animate-pulse" />
          </>
        )}
      </div>
    );
  }

  const { campaign, contributions, updates } = detail;
  const isOwner = Boolean(campaign.isOwner);
  const gifts = showAllGifts ? contributions : contributions.slice(0, 5);
  const days = daysLeft(campaign.deadlineAt);

  const progressCard = (
    <section className="bg-surface-card border border-border rounded-3xl p-5 space-y-4" aria-label="Progress">
      <div>
        <div className="flex items-baseline gap-2 flex-wrap">
          <span className="font-display text-2xl sm:text-3xl font-bold text-ink tabular-nums">{wholeSLE(campaign.raisedAmount)}</span>
          <span className="text-sm text-ink-muted tabular-nums">raised of {wholeSLE(campaign.goalAmount)}</span>
        </div>
        <div className="mt-3">
          <ProgressBar campaign={campaign} thick />
        </div>
        <div className="mt-2.5 flex items-center justify-between gap-3 text-sm text-ink-muted">
          <span>
            <strong className="text-ink tabular-nums">{campaign.contributorCount}</strong>{' '}
            {campaign.contributorCount === 1 ? 'donation' : 'donations'}
          </span>
          <span className="tabular-nums">
            {campaign.acceptingDonations
              ? days === null
                ? `${percentRaised(campaign)}% of goal`
                : days === 0
                  ? 'Last day'
                  : `${days} ${days === 1 ? 'day' : 'days'} left`
              : <StatusChip campaign={campaign} />}
          </span>
        </div>
      </div>

      {!isOwner && campaign.acceptingDonations && (
        <button
          type="button"
          onClick={() => setDonateOpen(true)}
          className="w-full h-13 min-h-[52px] rounded-full bg-coral text-on-coral text-base font-bold font-display hover:brightness-105 cursor-pointer"
        >
          Donate now
        </button>
      )}
      {!isOwner && !campaign.acceptingDonations && (
        <p className="text-sm text-ink-muted bg-surface-muted rounded-2xl p-3">
          {campaign.status === 'completed'
            ? 'The organiser has closed this fundraiser. Thank you to everyone who gave.'
            : 'This fundraiser is not taking donations right now.'}
        </p>
      )}

      <div>
        <div className="text-xs font-semibold text-ink-muted mb-2">Share this fundraiser</div>
        <ShareButtons campaign={campaign} />
      </div>

      {contributions.length > 0 && (
        <ul className="pt-1 space-y-3 border-t border-border">
          {contributions.slice(0, 3).map((c) => (
            <li key={c.id} className="pt-3 flex items-center gap-3">
              <span className="w-9 h-9 shrink-0 rounded-full bg-primary-soft text-primary flex items-center justify-center">
                <Icon name="favorite" size={18} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-ink truncate">{c.donorName}</span>
                <span className="block text-xs text-ink-muted">
                  <span className="tabular-nums">{formatSLE(c.amount)}</span> · {timeAgo(c.createdAt)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );

  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-6 py-5 sm:py-8 pb-28 lg:pb-8">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="mb-4 inline-flex items-center gap-1.5 h-10 pr-3 text-sm font-semibold text-ink-muted hover:text-ink cursor-pointer"
        >
          <Icon name="arrow_back" />
          Fundraisers
        </button>
      )}

      {notice && (
        <div className="mb-4 p-3.5 rounded-2xl bg-success-soft text-success text-sm font-semibold flex items-start justify-between gap-3" role="status">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="shrink-0 cursor-pointer">
            <Icon name="close" size={18} />
          </button>
        </div>
      )}

      {isOwner && campaign.status === 'taken_down' && (
        <div className="mb-4 p-4 rounded-2xl bg-danger-soft text-danger text-sm" role="alert">
          <div className="font-semibold">Anbarr Pay has taken this fundraiser down</div>
          {campaign.takedownReason && <p className="mt-1 text-ink">{campaign.takedownReason}</p>}
          <p className="mt-1 text-ink-muted">The page is hidden and the money it holds stays here while we talk to you. Contact Anbarr Pay support.</p>
        </div>
      )}

      <h1 className="font-display text-2xl sm:text-3xl font-bold text-ink leading-tight tracking-tight">{campaign.title}</h1>

      <div className="mt-5 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-6 lg:gap-8 items-start">
        <div className="space-y-6 min-w-0">
          <div className="aspect-[16/9] rounded-3xl overflow-hidden bg-surface-muted">
            <CoverImage campaign={campaign} eager />
          </div>

          <div className="flex items-start gap-3 pb-5 border-b border-border">
            <span className="w-11 h-11 shrink-0 rounded-full bg-primary-soft text-primary flex items-center justify-center">
              <Icon name="person" />
            </span>
            <div className="min-w-0 text-sm">
              <div className="text-ink">
                <strong>{campaign.creatorName}</strong> is organising this fundraiser
                {campaign.beneficiaryName && campaign.beneficiaryName !== campaign.creatorName ? (
                  <>
                    {' '}for <strong>{campaign.beneficiaryName}</strong>
                  </>
                ) : null}
                .
              </div>
              <div className="mt-0.5 text-ink-muted flex flex-wrap gap-x-3 gap-y-0.5">
                <span>{campaign.creatorHandle}</span>
                {campaign.location && (
                  <span className="inline-flex items-center gap-1">
                    <Icon name="location_on" size={16} />
                    {campaign.location}
                  </span>
                )}
                <span>{campaign.category}</span>
                <span>Started {timeAgo(campaign.createdAt)}</span>
              </div>
            </div>
          </div>

          <div className="lg:hidden">{progressCard}</div>

          {isOwner && (
            <OrganiserTools
              campaign={campaign}
              snapshot={snapshot}
              freeCashout={Boolean(detail.freeCashout)}
              onChanged={(c) => setDetail((d) => (d ? { ...d, campaign: c } : d))}
              onSnapshotUpdate={onSnapshotUpdate}
              onPosted={(u) => setDetail((d) => (d ? { ...d, updates: [u, ...d.updates] } : d))}
              requestSca={setScaContext}
            />
          )}

          <section aria-labelledby="story-title">
            <h2 id="story-title" className="font-display text-lg font-bold text-ink mb-2">
              Story
            </h2>
            <div className="text-base text-ink leading-relaxed whitespace-pre-line break-words">{campaign.story}</div>
          </section>

          {updates.length > 0 && (
            <section aria-labelledby="updates-title" className="pt-5 border-t border-border">
              <h2 id="updates-title" className="font-display text-lg font-bold text-ink mb-3">
                Updates <span className="text-ink-muted font-normal">({updates.length})</span>
              </h2>
              <ol className="space-y-4">
                {updates.map((u) => (
                  <li key={u.id} className="relative pl-5 border-l-2 border-primary/30">
                    <div className="text-xs font-semibold text-ink-muted">{timeAgo(u.createdAt)} · {campaign.creatorName}</div>
                    <p className="mt-1 text-sm text-ink whitespace-pre-line break-words">{u.body}</p>
                  </li>
                ))}
              </ol>
            </section>
          )}

          <section aria-labelledby="gifts-title" className="pt-5 border-t border-border">
            <h2 id="gifts-title" className="font-display text-lg font-bold text-ink mb-3">
              Donations <span className="text-ink-muted font-normal">({campaign.contributorCount})</span>
            </h2>
            {contributions.length === 0 ? (
              <p className="text-sm text-ink-muted">
                {campaign.acceptingDonations && !isOwner ? 'Be the first to give.' : 'No donations yet.'}
              </p>
            ) : (
              <>
                <ul className="divide-y divide-border">
                  {gifts.map((c) => (
                    <li key={c.id} className="py-3 flex items-start gap-3">
                      <span className="w-10 h-10 shrink-0 rounded-full bg-surface-muted text-ink-muted flex items-center justify-center">
                        <Icon name={c.isAnonymous ? 'visibility_off' : 'favorite'} size={18} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-3">
                          <span className="text-sm font-semibold text-ink truncate">{c.donorName}</span>
                          <span className="text-sm font-semibold text-ink tabular-nums shrink-0">{formatSLE(c.amount)}</span>
                        </div>
                        <div className="text-xs text-ink-muted">{timeAgo(c.createdAt)}</div>
                        {c.message && <p className="mt-1 text-sm text-ink break-words">“{c.message}”</p>}
                      </div>
                    </li>
                  ))}
                </ul>
                {contributions.length > 5 && (
                  <button
                    type="button"
                    onClick={() => setShowAllGifts((v) => !v)}
                    className="mt-2 h-10 px-4 rounded-full border border-border text-sm font-semibold text-ink hover:bg-surface-muted cursor-pointer"
                  >
                    {showAllGifts ? 'Show fewer' : 'See more'}
                  </button>
                )}
              </>
            )}
          </section>

          {!isOwner && (
            <div className="pt-5 border-t border-border">
              <button
                type="button"
                onClick={() => setReportOpen(true)}
                className="inline-flex items-center gap-1.5 h-10 text-sm text-ink-muted hover:text-danger cursor-pointer"
              >
                <Icon name="flag" size={18} />
                Report this fundraiser
              </button>
            </div>
          )}
        </div>

        <aside className="hidden lg:block lg:sticky lg:top-24">{progressCard}</aside>
      </div>

      {/* On phones the donate button stays in reach while reading the story. */}
      {!isOwner && campaign.acceptingDonations && !donateOpen && (
        <div className={`lg:hidden fixed inset-x-0 z-30 px-4 pb-3 pt-2 bg-gradient-to-t from-surface via-surface/95 to-transparent ${onBack ? 'bottom-[76px]' : 'bottom-0'}`}>
          <button
            type="button"
            onClick={() => setDonateOpen(true)}
            className="w-full min-h-[52px] rounded-full bg-coral text-on-coral text-base font-bold font-display shadow-lg cursor-pointer"
          >
            Donate now
          </button>
        </div>
      )}

      {donateOpen && (
        <DonateSheet
          campaign={campaign}
          snapshot={snapshot}
          phoneGiving={detail.mobileMoney}
          onClose={() => setDonateOpen(false)}
          onSignIn={onSignIn}
          requestSca={setScaContext}
          onGiven={(snap, tx) => {
            if (snap) onSnapshotUpdate?.(snap);
            if (tx) onSelectTransaction?.(tx);
            void load();
          }}
        />
      )}

      {reportOpen && <ReportDialog campaignId={campaign.id} onClose={() => setReportOpen(false)} />}

      <SecurityChallengeModal open={Boolean(scaContext)} context={scaContext} onClose={() => setScaContext(null)} />
    </div>
  );
};

// ---------------------------------------------------------------- donate

const PRESETS = [50, 100, 250, 500, 1000];

const Sheet: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-black/55 cursor-default" />
      <div className="relative w-full sm:max-w-md max-h-[92svh] overflow-y-auto bg-surface-card rounded-t-3xl sm:rounded-3xl p-5 sm:p-6 shadow-2xl">
        <div className="flex items-center justify-between gap-3 mb-4">
          <h2 className="font-display text-lg font-bold text-ink">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-10 h-10 rounded-full hover:bg-surface-muted flex items-center justify-center text-ink-muted cursor-pointer"
          >
            <Icon name="close" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
};

const DonateSheet: React.FC<{
  campaign: FundraiserCampaign;
  snapshot: WorkspaceSnapshot | null;
  phoneGiving: boolean;
  onClose: () => void;
  onSignIn?: () => void;
  requestSca: (ctx: SecurityChallengeContext) => void;
  onGiven: (snapshot?: WorkspaceSnapshot, tx?: LedgerTransaction) => void;
}> = ({ campaign, snapshot, phoneGiving, onClose, onSignIn, requestSca, onGiven }) => {
  const [amount, setAmount] = useState('100');
  const [method, setMethod] = useState<'wallet' | 'phone'>(snapshot ? 'wallet' : 'phone');
  const [phone, setPhone] = useState(() => (snapshot?.user.phone && networkForPhone(snapshot.user.phone) ? snapshot.user.phone : ''));
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [anonymous, setAnonymous] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState<MobileMoneyMovement | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const keyRef = useRef<string | null>(null);
  const onGivenRef = useRef(onGiven);
  onGivenRef.current = onGiven;

  const numeric = Number(amount);
  const valid = Number.isFinite(numeric) && numeric >= 1;
  const network = networkForPhone(phone);

  // Ask about the phone payment until it lands or fails (codes last about 30 minutes).
  useEffect(() => {
    if (!waiting || waiting.status === 'completed' || waiting.status === 'failed') return;
    let stopped = false;
    const startedAt = Date.now();
    const timer = window.setInterval(async () => {
      if (stopped || Date.now() - startedAt > 35 * 60_000) return window.clearInterval(timer);
      try {
        const { movement } = await api.getFundraiserDonation(campaign.id, waiting.id);
        if (stopped) return;
        if (movement.status === 'completed') {
          stopped = true;
          window.clearInterval(timer);
          setDone(movement.amount);
          setWaiting(null);
          onGivenRef.current();
        } else if (movement.status !== waiting.status) {
          setWaiting(movement);
        }
      } catch {
        // A dropped connection is common on mobile data: keep asking.
      }
    }, 4000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [waiting, campaign.id]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!valid) return setError('Enter an amount of at least SLE 1.');
    const cleanMessage = message.trim() || undefined;

    if (method === 'wallet') {
      if (!snapshot) return;
      if (numeric > snapshot.user.balance) {
        return setError(`That is more than your wallet holds (${formatSLE(snapshot.user.balance)}).`);
      }
      requestSca({
        mode: 'action-sca',
        identifier: snapshot.user.handle,
        displayName: snapshot.user.name,
        biometricsEnrolled: snapshot.user.biometricsEnabled,
        action: 'transfer',
        target: campaign.id.toLowerCase(),
        amount: numeric,
        title: `Give ${formatSLE(numeric)}`,
        subtitle: campaign.title,
        onAuthorized: async (scaToken) => {
          setBusy(true);
          try {
            keyRef.current ??= newKey('fnd');
            const res = await api.contributeToFundraiser(campaign.id, {
              amount: numeric,
              message: cleanMessage,
              isAnonymous: anonymous,
              scaToken,
              idempotencyKey: keyRef.current,
            });
            keyRef.current = null;
            setDone(numeric);
            onGiven(res.snapshot);
          } catch (err) {
            setError(err instanceof Error ? err.message : 'The donation did not go through.');
          } finally {
            setBusy(false);
          }
        },
      });
      return;
    }

    if (!network) return setError('Enter an Orange Money or Afrimoney number, e.g. 076 123456.');
    setBusy(true);
    try {
      keyRef.current ??= newKey('don');
      const res = await api.donateWithMobileMoney(campaign.id, {
        amount: numeric,
        phone: phone.trim(),
        channel: network,
        donorName: anonymous ? undefined : name.trim() || undefined,
        message: cleanMessage,
        isAnonymous: anonymous,
        idempotencyKey: keyRef.current,
      });
      keyRef.current = null;
      if (res.movement.status === 'failed') {
        setError(res.movement.failureReason || 'The payment could not be started. Try again.');
      } else {
        setWaiting(res.movement);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The payment could not be started. Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (done !== null) {
    return (
      <Sheet title="Thank you" onClose={onClose}>
        <div className="text-center space-y-3">
          <span className="mx-auto w-14 h-14 rounded-full bg-success-soft text-success flex items-center justify-center">
            <Icon name="volunteer_activism" size={28} />
          </span>
          <p className="text-base text-ink">
            You gave <strong className="tabular-nums">{formatSLE(done)}</strong> to {campaign.title}.
          </p>
          <p className="text-sm text-ink-muted">A share from you can bring in more help than a gift.</p>
          <div className="flex justify-center pt-1">
            <ShareButtons campaign={campaign} compact />
          </div>
          <button type="button" onClick={onClose} className="mt-2 w-full h-12 rounded-full border border-border text-base font-semibold text-ink hover:bg-surface-muted cursor-pointer">
            Done
          </button>
        </div>
      </Sheet>
    );
  }

  if (waiting) {
    const code = ussdCodeIn(waiting.payerInstruction);
    const networkName = waiting.network === 'orange' ? 'Orange Money' : 'Afrimoney';
    if (waiting.status === 'failed') {
      return (
        <Sheet title="Donate" onClose={onClose}>
          <div className="space-y-4" role="alert">
            <div className="p-4 rounded-xl bg-danger-soft">
              <div className="text-sm font-semibold text-danger">The payment did not go through</div>
              <p className="text-xs text-ink-muted mt-1">{waiting.failureReason || 'No money left your phone. You can try again.'}</p>
            </div>
            <button type="button" onClick={() => setWaiting(null)} className="w-full h-12 rounded-full bg-primary text-on-primary font-semibold cursor-pointer">
              Try again
            </button>
          </div>
        </Sheet>
      );
    }
    return (
      <Sheet title="Approve on your phone" onClose={onClose}>
        <div className="space-y-4">
          <div className="text-center">
            <div className="font-display text-2xl font-bold text-ink tabular-nums">{formatSLE(waiting.amount)}</div>
            <div className="text-xs text-ink-muted mt-0.5">
              from {networkName} {waiting.phone}
            </div>
          </div>
          {code ? (
            <div className="p-4 rounded-xl bg-primary-soft text-center">
              <div className="text-xs font-semibold text-ink">On that phone, dial</div>
              <div className="font-mono text-2xl font-bold text-primary tracking-wide mt-1 select-all">{code}</div>
              <p className="text-xs text-ink-muted mt-1.5">then approve the payment with your {networkName} PIN.{cannotDialCodes() ? ' Dial now copies the code, ready to paste in your Phone app.' : ''}</p>
              <a
                href={dialHref(code)}
                onClick={() => cannotDialCodes() && void navigator.clipboard?.writeText(code).catch(() => {})}
                className="mt-3 inline-flex h-12 items-center justify-center px-5 rounded-full bg-primary text-on-primary text-sm font-semibold"
              >
                Dial now
              </a>
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-surface-muted text-sm text-ink">
              {waiting.payerInstruction || `Approve the payment request on your ${networkName} phone.`}
            </div>
          )}
          <div className="flex items-center justify-center gap-2 text-xs text-ink-muted" role="status" aria-live="polite">
            <span className="inline-block w-2 h-2 rounded-full bg-primary animate-pulse" aria-hidden="true" />
            Waiting for your approval. This page updates by itself.
          </div>
        </div>
      </Sheet>
    );
  }

  const canWallet = Boolean(snapshot);
  const noWay = !canWallet && !phoneGiving;

  return (
    <Sheet title="Donate" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <p className="text-sm text-ink-muted -mt-2 line-clamp-2">{campaign.title}</p>

        <fieldset>
          <legend className="text-sm font-semibold text-ink mb-2">Amount (SLE)</legend>
          <div className="grid grid-cols-5 gap-2">
            {PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setAmount(String(p))}
                aria-pressed={Number(amount) === p}
                className={`h-11 rounded-xl text-sm font-semibold tabular-nums cursor-pointer border ${
                  Number(amount) === p ? 'bg-primary text-on-primary border-primary' : 'bg-surface-card text-ink border-border hover:bg-surface-muted'
                }`}
              >
                {p.toLocaleString('en-US')}
              </button>
            ))}
          </div>
          <label className="sr-only" htmlFor="donate-amount">
            Other amount in SLE
          </label>
          <input
            id="donate-amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))}
            className={`${fieldClass} mt-2 font-display text-xl font-bold tabular-nums`}
            placeholder="Other amount"
          />
        </fieldset>

        {noWay ? (
          <div className="p-4 rounded-2xl bg-surface-muted text-sm text-ink space-y-3">
            <p>Sign in to give from your Anbarr Pay wallet.</p>
            {onSignIn && (
              <button type="button" onClick={onSignIn} className="w-full h-12 rounded-full bg-primary text-on-primary font-semibold cursor-pointer">
                Sign in to give
              </button>
            )}
          </div>
        ) : (
          <fieldset>
            <legend className="text-sm font-semibold text-ink mb-2">Pay with</legend>
            <div className="grid gap-2">
              {canWallet && (
                <label className={`flex items-center gap-3 p-3 rounded-xl border cursor-pointer ${method === 'wallet' ? 'border-primary bg-primary-soft' : 'border-border'}`}>
                  <input type="radio" name="method" checked={method === 'wallet'} onChange={() => setMethod('wallet')} className="accent-[var(--color-primary)] w-4 h-4" />
                  <Icon name="account_balance_wallet" size={20} className="text-primary" />
                  <span className="flex-1 text-sm font-semibold text-ink">My Anbarr Pay wallet</span>
                  <span className="text-xs text-ink-muted tabular-nums">{formatSLE(snapshot!.user.balance)}</span>
                </label>
              )}
              {phoneGiving && (
                <label className={`flex items-center gap-3 p-3 rounded-xl border cursor-pointer ${method === 'phone' ? 'border-primary bg-primary-soft' : 'border-border'}`}>
                  <input type="radio" name="method" checked={method === 'phone'} onChange={() => setMethod('phone')} className="accent-[var(--color-primary)] w-4 h-4" />
                  <Icon name="smartphone" size={20} className="text-primary" />
                  <span className="flex-1 text-sm font-semibold text-ink">Orange Money or Afrimoney</span>
                </label>
              )}
              {!canWallet && onSignIn && (
                <button type="button" onClick={onSignIn} className="text-left text-sm text-primary font-semibold h-10 cursor-pointer">
                  Have Anbarr Pay? Sign in to give from your wallet
                </button>
              )}
            </div>
          </fieldset>
        )}

        {!noWay && method === 'phone' && (
          <div>
            <label htmlFor="donate-phone" className="block text-sm font-semibold text-ink mb-1.5">
              Mobile money number
            </label>
            <input
              id="donate-phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="076 123456"
              className={fieldClass}
            />
            <p className="mt-1 text-xs text-ink-muted" aria-live="polite">
              {network ? `${network === 'orange' ? 'Orange Money' : 'Afrimoney'}: you will get a code to dial and approve.` : 'You will get a code to dial and approve on that phone.'}
            </p>
          </div>
        )}

        {!noWay && (
          <>
            {!snapshot && method === 'phone' && !anonymous && (
              <div>
                <label htmlFor="donate-name" className="block text-sm font-semibold text-ink mb-1.5">
                  Your name <span className="font-normal text-ink-muted">(optional)</span>
                </label>
                <input id="donate-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="name" className={fieldClass} />
              </div>
            )}
            <div>
              <label htmlFor="donate-message" className="block text-sm font-semibold text-ink mb-1.5">
                Message <span className="font-normal text-ink-muted">(optional)</span>
              </label>
              <input
                id="donate-message"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                maxLength={140}
                placeholder="Words of support"
                className={fieldClass}
              />
            </div>
            <label className="flex items-center gap-3 min-h-[44px] cursor-pointer">
              <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} className="w-5 h-5 accent-[var(--color-primary)]" />
              <span className="text-sm text-ink">Don’t show my name on the page</span>
            </label>
          </>
        )}

        {error && (
          <div className="p-3 rounded-xl bg-danger-soft text-danger text-sm" role="alert">
            {error}
          </div>
        )}

        {!noWay && (
          <button
            type="submit"
            disabled={busy || !valid}
            className="w-full min-h-[52px] rounded-full bg-coral text-on-coral text-base font-bold font-display disabled:opacity-60 cursor-pointer"
          >
            {busy ? 'One moment…' : `Give ${valid ? formatSLE(numeric) : ''}`}
          </button>
        )}
        <p className="text-xs text-ink-muted text-center">Anbarr Pay takes no fee on donations. The full amount you give goes to this fundraiser.</p>
      </form>
    </Sheet>
  );
};

// ---------------------------------------------------------------- organiser

const OrganiserTools: React.FC<{
  campaign: FundraiserCampaign;
  snapshot: WorkspaceSnapshot | null;
  /** The server lets this organiser send fundraiser money straight to their phone with no fee. */
  freeCashout: boolean;
  onChanged: (c: FundraiserCampaign) => void;
  onSnapshotUpdate?: (snapshot: WorkspaceSnapshot, toast?: string) => void;
  onPosted: (u: FundraiserUpdate) => void;
  requestSca: (ctx: SecurityChallengeContext) => void;
}> = ({ campaign, snapshot, freeCashout, onChanged, onSnapshotUpdate, onPosted, requestSca }) => {
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [cashTo, setCashTo] = useState<'wallet' | 'phone'>(freeCashout ? 'phone' : 'wallet');
  const [cashPhone, setCashPhone] = useState(() =>
    snapshot?.user.phone && networkForPhone(snapshot.user.phone) ? snapshot.user.phone : '',
  );
  const toPhone = freeCashout && cashTo === 'phone';
  const cashNetwork = networkForPhone(cashPhone);
  const cashNetworkName = cashNetwork === 'orange' ? 'Orange Money' : cashNetwork === 'africell' ? 'Afrimoney' : 'mobile money';
  const [updateText, setUpdateText] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const keyRef = useRef<string | null>(null);
  const available = campaign.availableBalance ?? 0;
  const frozen = campaign.status === 'taken_down';
  const standard = snapshot?.user.kycTier !== 'verified';
  // What one withdrawal may take: all of it, or the account's single-payment limit.
  const suggested = Math.min(available, snapshot?.user.limits.perTransactionMax ?? available);
  const report = (c: FundraiserCampaign, message: string) => {
    onChanged(c);
    setDone(message);
  };

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    setDone(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const setStatus = (status: 'active' | 'paused' | 'completed') =>
    run(status, async () => {
      const res = await api.updateFundraiser(campaign.id, { status });
      report(res.campaign, status === 'paused' ? 'Paused. The page is hidden and nobody can give until you resume.' : status === 'active' ? 'Resumed. People can give again.' : 'Closed. You can still withdraw what it holds.');
      onSnapshotUpdate?.(res.snapshot);
      setConfirmClose(false);
    });

  const withdraw = () => {
    const amount = Number(withdrawAmount || suggested);
    setError(null);
    if (!snapshot) return;
    if (!Number.isFinite(amount) || amount <= 0) return setError('Enter an amount to withdraw.');
    if (amount > available) return setError(`You can withdraw up to ${formatSLE(available)}.`);
    if (toPhone && !cashNetwork) return setError('Enter an Orange Money or Afrimoney number.');
    requestSca({
      mode: 'action-sca',
      identifier: snapshot.user.handle,
      displayName: snapshot.user.name,
      biometricsEnrolled: snapshot.user.biometricsEnabled,
      action: 'withdraw',
      target: `fundraiser:${campaign.id.toLowerCase()}`,
      amount,
      title: `Withdraw ${formatSLE(amount)}`,
      subtitle: toPhone ? `To ${cashNetworkName} ${cashPhone}, no fee` : 'To your Anbarr Pay wallet',
      onAuthorized: (scaToken) =>
        run('withdraw', async () => {
          keyRef.current ??= newKey('fwd');
          const res = await api.withdrawFromFundraiser(campaign.id, {
            amount,
            scaToken,
            idempotencyKey: keyRef.current,
            ...(toPhone ? { to: 'phone' as const, phone: cashPhone } : {}),
          });
          keyRef.current = null;
          setWithdrawAmount('');
          if (!toPhone) {
            report(res.campaign, `${formatSLE(amount)} is now in your wallet.`);
          } else if (res.cashOutError) {
            onChanged(res.campaign);
            setError(`${formatSLE(amount)} is in your wallet. It could not go on to your phone: ${res.cashOutError}`);
          } else {
            report(res.campaign, `${formatSLE(amount)} is on its way to your ${cashNetworkName}, with no fee.`);
          }
          onSnapshotUpdate?.(res.snapshot);
        }),
    });
  };

  const pickPhoto = (file: File | undefined) =>
    file &&
    run('photo', async () => {
      const blob = await preparePhoto(file);
      const res = await api.uploadFundraiserPhoto(campaign.id, blob);
      report(res.campaign, 'Photo updated.');
    });

  const postUpdate = (e: React.FormEvent) => {
    e.preventDefault();
    const body = updateText.trim();
    if (body.length < 5) return setError('Write a few words for your update.');
    void run('update', async () => {
      const res = await api.postFundraiserUpdate(campaign.id, body);
      setUpdateText('');
      onPosted(res.update);
      setDone('Update posted. Supporters see it on the page.');
    });
  };

  return (
    <section className="bg-surface-muted rounded-3xl p-4 sm:p-5 space-y-4" aria-labelledby="org-title">
      <div className="flex items-center justify-between gap-3">
        <h2 id="org-title" className="font-display text-base font-bold text-ink">
          Your fundraiser
        </h2>
        <StatusChip campaign={campaign} />
      </div>

      <div className="bg-surface-card rounded-2xl p-4 space-y-3">
        <div className="flex items-end justify-between gap-3">
          <div>
            <div className="text-xs text-ink-muted">Ready to withdraw</div>
            <div className="font-display text-2xl font-bold text-ink tabular-nums">{formatSLE(available)}</div>
          </div>
          {(campaign.withdrawnAmount ?? 0) > 0 && (
            <div className="text-right text-xs text-ink-muted">
              Withdrawn
              <div className="text-sm font-semibold text-ink tabular-nums">{formatSLE(campaign.withdrawnAmount ?? 0)}</div>
            </div>
          )}
        </div>
        {!frozen && available > 0 && freeCashout && (
          <div className="space-y-2">
            <div className="flex gap-2" role="radiogroup" aria-label="Where the money goes">
              {(['phone', 'wallet'] as const).map((to) => (
                <button
                  key={to}
                  type="button"
                  role="radio"
                  aria-checked={cashTo === to}
                  onClick={() => setCashTo(to)}
                  className={`flex-1 min-h-[44px] px-3 rounded-full border text-sm font-semibold cursor-pointer ${cashTo === to ? 'border-primary bg-primary-soft text-ink' : 'border-border text-ink-muted'}`}
                >
                  {to === 'phone' ? 'My mobile money' : 'My wallet'}
                </button>
              ))}
            </div>
            {cashTo === 'phone' && (
              <div>
                <label htmlFor="cashout-phone" className="block text-sm font-semibold text-ink mb-1.5">
                  Orange Money or Afrimoney number
                </label>
                <input
                  id="cashout-phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  value={cashPhone}
                  onChange={(e) => setCashPhone(e.target.value)}
                  placeholder="076 123456"
                  className={fieldClass}
                />
              </div>
            )}
          </div>
        )}
        {!frozen && available > 0 && (
          <div className="flex gap-2">
            <label htmlFor="withdraw-amount" className="sr-only">
              Amount to withdraw in SLE
            </label>
            <input
              id="withdraw-amount"
              inputMode="decimal"
              value={withdrawAmount}
              onChange={(e) => setWithdrawAmount(e.target.value.replace(/[^\d.]/g, ''))}
              placeholder={suggested.toFixed(2)}
              className={`${fieldClass} flex-1 min-w-0 tabular-nums`}
            />
            <button
              type="button"
              onClick={withdraw}
              disabled={busy !== null}
              className="shrink-0 min-h-[48px] px-4 rounded-full bg-primary text-on-primary text-sm font-semibold disabled:opacity-60 cursor-pointer"
            >
              {busy === 'withdraw' ? 'Moving…' : toPhone ? 'Send to my phone' : 'Withdraw to wallet'}
            </button>
          </div>
        )}
        {!frozen && (
          <p className="text-xs text-ink-muted">
            {freeCashout
              ? 'No fee either way: Anbarr Pay covers the mobile-money charge when you send to your phone.'
              : 'Moving money to your wallet is free. Cashing out from your wallet to Orange Money or Afrimoney costs 1%.'}
          </p>
        )}
        {standard && snapshot && !frozen && (
          <p className="text-xs text-ink-muted">
            You can withdraw up to {formatSLE(snapshot.user.limits.perTransactionMax)} at a time and {formatSLE(snapshot.user.limits.dailyOutflowMax)} a day. Get your ID approved in Bank &amp; ID to withdraw more.
          </p>
        )}
      </div>

      {!frozen && (
        <div className="flex flex-wrap gap-2">
          {campaign.status === 'active' && (
            <button type="button" onClick={() => void setStatus('paused')} disabled={busy !== null} className="h-11 px-4 rounded-full bg-surface-card border border-border text-sm font-semibold text-ink hover:bg-surface cursor-pointer inline-flex items-center gap-1.5">
              <Icon name="pause" size={18} /> Pause
            </button>
          )}
          {campaign.status === 'paused' && (
            <button type="button" onClick={() => void setStatus('active')} disabled={busy !== null} className="h-11 px-4 rounded-full bg-primary text-on-primary text-sm font-semibold cursor-pointer inline-flex items-center gap-1.5">
              <Icon name="play_arrow" size={18} /> Resume
            </button>
          )}
          <button type="button" onClick={() => fileRef.current?.click()} disabled={busy !== null} className="h-11 px-4 rounded-full bg-surface-card border border-border text-sm font-semibold text-ink hover:bg-surface cursor-pointer inline-flex items-center gap-1.5">
            <Icon name="add_a_photo" size={18} /> {busy === 'photo' ? 'Uploading…' : campaign.photoUrl ? 'Change photo' : 'Add a photo'}
          </button>
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => void pickPhoto(e.target.files?.[0])} />
          {campaign.status !== 'completed' && (
            <button type="button" onClick={() => setConfirmClose(true)} disabled={busy !== null} className="h-11 px-4 rounded-full bg-surface-card border border-border text-sm font-semibold text-danger hover:bg-surface cursor-pointer inline-flex items-center gap-1.5">
              <Icon name="stop_circle" size={18} /> Close
            </button>
          )}
        </div>
      )}

      {confirmClose && (
        <div className="bg-surface-card rounded-2xl p-4 space-y-3" role="alertdialog" aria-labelledby="close-title">
          <div id="close-title" className="text-sm font-semibold text-ink">Close this fundraiser?</div>
          <p className="text-sm text-ink-muted">People can no longer give, and you cannot open it again. You can still withdraw the money it holds.</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => setConfirmClose(false)} className="flex-1 h-11 rounded-full border border-border text-sm font-semibold text-ink cursor-pointer">
              Keep it open
            </button>
            <button type="button" onClick={() => void setStatus('completed')} disabled={busy !== null} className="flex-1 h-11 rounded-full bg-danger text-white text-sm font-semibold cursor-pointer">
              Close it
            </button>
          </div>
        </div>
      )}

      {!frozen && campaign.status !== 'completed' && (
        <form onSubmit={postUpdate} className="space-y-2">
          <label htmlFor="post-update" className="block text-sm font-semibold text-ink">
            Post an update
          </label>
          <textarea
            id="post-update"
            value={updateText}
            onChange={(e) => setUpdateText(e.target.value)}
            maxLength={1500}
            rows={3}
            placeholder="Tell your supporters how things are going"
            className={`${fieldClass} py-3 min-h-[96px]`}
          />
          <button type="submit" disabled={busy !== null || updateText.trim().length < 5} className="h-11 px-5 rounded-full bg-primary text-on-primary text-sm font-semibold disabled:opacity-60 cursor-pointer">
            {busy === 'update' ? 'Posting…' : 'Post update'}
          </button>
        </form>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-danger-soft text-danger text-sm" role="alert">
          {error}
        </div>
      )}
      {done && (
        <div className="p-3 rounded-xl bg-success-soft text-success text-sm font-semibold" role="status">
          {done}
        </div>
      )}
    </section>
  );
};

// ---------------------------------------------------------------- report

const REASONS: Array<[string, string]> = [
  ['scam', 'It looks like a scam'],
  ['misleading', 'The story is not true or is misleading'],
  ['offensive', 'It is offensive or hateful'],
  ['not_allowed', 'It raises money for something not allowed'],
  ['other', 'Something else'],
];

const ReportDialog: React.FC<{ campaignId: string; onClose: () => void }> = ({ campaignId, onClose }) => {
  const [reason, setReason] = useState('');
  const [details, setDetails] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason) return setError('Choose what is wrong.');
    setBusy(true);
    setError(null);
    try {
      await api.reportFundraiser(campaignId, { reason, details: details.trim() || undefined });
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Your report could not be sent. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title="Report this fundraiser" onClose={onClose}>
      {sent ? (
        <div className="space-y-4">
          <p className="text-sm text-ink">Thank you. Anbarr Pay will look at this fundraiser.</p>
          <button type="button" onClick={onClose} className="w-full h-12 rounded-full bg-primary text-on-primary font-semibold cursor-pointer">
            Done
          </button>
        </div>
      ) : (
        <form onSubmit={send} className="space-y-3">
          <fieldset className="space-y-1">
            <legend className="text-sm text-ink-muted mb-1">What is wrong?</legend>
            {REASONS.map(([id, label]) => (
              <label key={id} className="flex items-center gap-3 min-h-[44px] cursor-pointer">
                <input type="radio" name="reason" value={id} checked={reason === id} onChange={() => setReason(id)} className="w-4 h-4 accent-[var(--color-primary)]" />
                <span className="text-sm text-ink">{label}</span>
              </label>
            ))}
          </fieldset>
          <label htmlFor="report-details" className="block text-sm font-semibold text-ink">
            Anything else we should know? <span className="font-normal text-ink-muted">(optional)</span>
          </label>
          <textarea id="report-details" value={details} onChange={(e) => setDetails(e.target.value)} maxLength={600} rows={3} className={`${fieldClass} py-3`} />
          {error && (
            <div className="p-3 rounded-xl bg-danger-soft text-danger text-sm" role="alert">
              {error}
            </div>
          )}
          <button type="submit" disabled={busy} className="w-full h-12 rounded-full bg-primary text-on-primary font-semibold disabled:opacity-60 cursor-pointer">
            {busy ? 'Sending…' : 'Send report'}
          </button>
        </form>
      )}
    </Sheet>
  );
};
