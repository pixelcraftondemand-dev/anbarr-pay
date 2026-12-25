import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatSLE, networkForPhone, ussdCodeIn, type MobileMoneyMovement } from '../../lib/api';
import { copyText } from '../../lib/copyText';
import { cannotDialCodes, dialHref } from '../../lib/nativeApp';
import type { FundraiserCampaign, FundraiserContribution, FundraiserUpdate, OpenScreen, WorkspaceSnapshot } from '../../types';
import { PayFlow } from '../PayFlow';
import { SecurityChallengeModal, type SecurityChallengeContext } from '../SecurityChallengeModal';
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
  MainLink,
  Notice,
  QuickAmounts,
  QuietButton,
  Row,
  Sheet,
  Switch,
  TextButton,
  Waiting,
} from '../ui';
import { CoverImage, daysLeft, preparePhoto, ProgressBar, ShareButtons, statusLabel, StatusChip, timeAgo, wholeSLE } from './shared';

interface FundraiserPageProps {
  fundraiserId: string;
  snapshot: WorkspaceSnapshot | null;
  onSnapshotUpdate?: (snapshot: WorkspaceSnapshot, toast?: string) => void;
  /** In the app: other screens, and back to the list. */
  onOpen?: OpenScreen;
  onBack?: () => void;
  /** Signed out: sign in to give from a wallet. */
  onSignIn?: () => void;
  /** Opened right after somebody started it: say so and offer sharing. */
  justCreated?: boolean;
}

interface Detail {
  campaign: FundraiserCampaign;
  contributions: FundraiserContribution[];
  updates: FundraiserUpdate[];
  mobileMoney: boolean;
}

const AMOUNTS = [50, 100, 200, 500];
const said = (err: unknown) => (err instanceof Error ? err.message : 'That did not work. Please try again.');

export const FundraiserPage: React.FC<FundraiserPageProps> = ({
  fundraiserId,
  snapshot,
  onSnapshotUpdate,
  onOpen,
  onBack,
  onSignIn,
  justCreated,
}) => {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notThere, setNotThere] = useState(false);
  const [giving, setGiving] = useState(false);
  const [hideName, setHideName] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [allGifts, setAllGifts] = useState(false);

  const load = useCallback(async () => {
    setProblem(null);
    try {
      setDetail(await api.getFundraiser(fundraiserId));
      setNotThere(false);
    } catch (err) {
      if (/not found/i.test(said(err))) setNotThere(true);
      else setProblem(said(err));
    }
  }, [fundraiserId]);

  useEffect(() => {
    void load();
  }, [load]);

  // New gifts show by themselves while the page is open.
  const askEvery = !detail ? 0 : detail.campaign.isOwner ? 10_000 : 30_000;
  useEffect(() => {
    if (!askEvery) return;
    let gone = false;
    const look = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const latest = await api.getFundraiser(fundraiserId);
        if (!gone) setDetail((before) => (JSON.stringify(before) === JSON.stringify(latest) ? before : latest));
      } catch {
        // Mobile data drops often: what is on the page stays, and it asks again in a moment.
      }
    };
    const timer = window.setInterval(() => void look(), askEvery);
    document.addEventListener('visibilitychange', look);
    return () => {
      gone = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [askEvery, fundraiserId]);

  // The tab title follows the fundraiser while it is open.
  const title = detail?.campaign.title;
  useEffect(() => {
    if (!title) return;
    const before = document.title;
    document.title = `${title} | Fundraiser on Anbarr Pay`;
    return () => {
      document.title = before;
    };
  }, [title]);

  const back = onBack && (
    <button
      type="button"
      aria-label="Back"
      onClick={onBack}
      className="-ml-3 mb-1 flex h-12 w-12 items-center justify-center rounded-full text-ink hover:bg-surface-muted cursor-pointer"
    >
      <Icon name="arrow_back" className="text-[26px]" />
    </button>
  );

  if (!detail) {
    return (
      <div className="mx-auto w-full max-w-lg px-5 pt-3 pb-10 md:pt-8">
        {back}
        {notThere ? (
          <div className="space-y-4 pt-10 text-center">
            <h1 className="font-display text-2xl font-bold text-ink">This fundraiser is not here</h1>
            <p className="text-base text-ink-muted">Maybe it is paused or closed, or part of the link is missing.</p>
            {!onBack && (
              <MainLink href="/">Go to Anbarr Pay</MainLink>
            )}
          </div>
        ) : problem ? (
          <div className="space-y-4 pt-6">
            <Notice tone="bad">{problem}</Notice>
            <QuietButton onClick={() => void load()}>Try again</QuietButton>
          </div>
        ) : (
          <div className="pt-16">
            <Waiting>Opening…</Waiting>
          </div>
        )}
      </div>
    );
  }

  const { campaign, contributions, updates } = detail;
  const isOwner = Boolean(campaign.isOwner);
  const canGive = !isOwner && campaign.acceptingDonations;
  const days = daysLeft(campaign.deadlineAt);
  const gifts = allGifts ? contributions : contributions.slice(0, 5);

  if (giving && snapshot) {
    return (
      <PayFlow
        snapshot={snapshot}
        onSnapshotUpdate={(next, toast) => onSnapshotUpdate?.(next, toast)}
        onOpen={onOpen ?? (() => window.location.assign('/'))}
        onBack={() => setGiving(false)}
        onDone={() => {
          setGiving(false);
          void load();
        }}
        plan={{
          title: 'Give',
          to: { name: campaign.title, detail: 'They get all of it', icon: 'volunteer_activism' },
          confirm: 'Give to this fundraiser',
          detail: campaign.title,
          action: 'transfer',
          target: campaign.id.toLowerCase(),
          quickAmounts: AMOUNTS,
          note: { label: 'Your message (optional)', placeholder: 'Get well soon' },
          chooseWallet: true,
          bottom: (
            <List>
              <Row
                title="Hide my name"
                detail="The page will say “Anonymous”"
                end={<Switch on={hideName} label="Hide my name" onChange={() => setHideName(!hideName)} />}
              />
            </List>
          ),
          send: ({ amount, note, scaToken, key }) =>
            api.contributeToFundraiser(campaign.id, {
              amount,
              message: note || undefined,
              isAnonymous: hideName,
              scaToken,
              idempotencyKey: key,
            }),
          done: (amount) => ({
            title: 'Thank you',
            detail: `You gave ${formatSLE(amount)}. Tell others, so they can help too.`,
            extra: <ShareButtons campaign={campaign} />,
          }),
        }}
      />
    );
  }

  const progress = (
    <section aria-label="How it is going" className="space-y-4 rounded-3xl border border-border bg-surface-card p-5">
      <div>
        <p className="text-base text-ink-muted tabular-nums">
          <span className="font-display text-[1.75rem] leading-tight font-bold text-ink">{wholeSLE(campaign.raisedAmount)}</span> of{' '}
          {wholeSLE(campaign.goalAmount)}
        </p>
        <div className="mt-3">
          <ProgressBar campaign={campaign} thick />
        </div>
        <p className="mt-2.5 text-[15px] text-ink-muted">
          {campaign.contributorCount === 1 ? '1 gift' : `${campaign.contributorCount} gifts`}
          {campaign.acceptingDonations && days !== null && ` · ${days === 0 ? 'last day' : days === 1 ? '1 day left' : `${days} days left`}`}
        </p>
      </div>
      {canGive && (
        <div className="hidden lg:block">
          <MainButton onClick={() => setGiving(true)}>Give</MainButton>
        </div>
      )}
      {!isOwner && !campaign.acceptingDonations && (
        <Notice>{campaign.status === 'completed' ? 'This fundraiser is closed. Thank you to everyone who gave.' : 'Nobody can give to this right now.'}</Notice>
      )}
      <ShareButtons campaign={campaign} />
    </section>
  );

  return (
    <div className={`mx-auto w-full max-w-lg px-5 pt-3 lg:max-w-5xl lg:pt-8 ${canGive ? 'pb-32' : 'pb-10'} lg:pb-10`}>
      {back}
      {justCreated && (
        <Notice tone="good" className="mb-4">
          Your fundraiser is open. Send it to people who can help.
        </Notice>
      )}
      {isOwner && campaign.status === 'taken_down' && (
        <Notice tone="bad" className="mb-4">
          <strong>We took this fundraiser down.</strong> {campaign.takedownReason} The money it holds is still here. Contact us from the Help page.
        </Notice>
      )}

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-8">
        <div className="min-w-0 space-y-6">
          <div className="aspect-[16/9] overflow-hidden rounded-3xl bg-surface-muted">
            <CoverImage campaign={campaign} eager />
          </div>
          <div>
            <h1 className="font-display text-[1.75rem] leading-tight font-bold text-ink">{campaign.title}</h1>
            <p className="mt-2 text-base text-ink-muted">
              By {campaign.creatorName}
              {campaign.beneficiaryName && campaign.beneficiaryName !== campaign.creatorName && ` for ${campaign.beneficiaryName}`}
              {campaign.location && `, ${campaign.location}`}
            </p>
          </div>

          <div className="lg:hidden">{progress}</div>

          {isOwner && (
            <OwnerTools
              campaign={campaign}
              snapshot={snapshot}
              onChanged={(next) => setDetail({ ...detail, campaign: next })}
              onSnapshotUpdate={onSnapshotUpdate}
              onPosted={(update) => setDetail({ ...detail, updates: [update, ...updates] })}
            />
          )}

          <p className="text-[17px] leading-relaxed break-words whitespace-pre-line text-ink">{campaign.story}</p>

          {updates.length > 0 && (
            <section>
              <h2 className="mb-3 font-display text-lg font-semibold text-ink">News</h2>
              <ol className="space-y-4">
                {updates.map((update) => (
                  <li key={update.id}>
                    <p className="text-[15px] text-ink-muted">{timeAgo(update.createdAt)}</p>
                    <p className="mt-0.5 text-base break-words whitespace-pre-line text-ink">{update.body}</p>
                  </li>
                ))}
              </ol>
            </section>
          )}

          {contributions.length > 0 && (
            <List title="Who gave">
              {gifts.map((gift) => (
                <Row
                  key={gift.id}
                  title={gift.donorName}
                  detail={
                    <>
                      {timeAgo(gift.createdAt)}
                      {gift.message && <span className="block text-ink">“{gift.message}”</span>}
                    </>
                  }
                  end={<span className="shrink-0 font-display text-[17px] font-semibold text-ink tabular-nums">{formatSLE(gift.amount)}</span>}
                />
              ))}
            </List>
          )}
          {contributions.length > 5 && !allGifts && (
            <TextButton className="-ml-2" onClick={() => setAllGifts(true)}>
              See more
            </TextButton>
          )}
          {!isOwner && (
            <TextButton className="-ml-2 text-ink-muted" onClick={() => setReporting(true)}>
              Something is wrong with this fundraiser
            </TextButton>
          )}
        </div>
        <aside className="hidden lg:sticky lg:top-24 lg:block">{progress}</aside>
      </div>

      {/* On phones the button stays in reach while reading. */}
      {canGive && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface px-5 pt-3 pb-safe lg:hidden">
          <div className="mx-auto max-w-lg pb-3">
            <MainButton onClick={() => setGiving(true)}>Give</MainButton>
          </div>
        </div>
      )}

      {giving && !snapshot && (
        <GiveByPhone
          campaign={campaign}
          open={detail.mobileMoney}
          onClose={() => {
            setGiving(false);
            void load();
          }}
          onSignIn={onSignIn}
        />
      )}
      {reporting && <Report campaignId={campaign.id} onClose={() => setReporting(false)} />}
    </div>
  );
};

/** Somebody without an account gives from Orange Money or Afrimoney: they dial a code and approve. */
const GiveByPhone: React.FC<{ campaign: FundraiserCampaign; open: boolean; onClose: () => void; onSignIn?: () => void }> = ({
  campaign,
  open,
  onClose,
  onSignIn,
}) => {
  const [text, setText] = useState('');
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [gift, setGift] = useState<MobileMoneyMovement | null>(null);
  const key = useRef(crypto.randomUUID());
  const amount = amountFrom(text);
  const network = networkForPhone(phone);
  const waiting = gift?.status === 'pending' || gift?.status === 'processing';
  const giftId = gift?.id;

  useEffect(() => {
    if (!waiting || !giftId) return;
    const timer = window.setInterval(async () => {
      try {
        const { movement } = await api.getFundraiserDonation(campaign.id, giftId);
        setGift((before) => (before && movement.status !== before.status ? { ...before, ...movement } : before));
      } catch {
        // Mobile data drops often: ask again in a moment.
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [waiting, giftId, campaign.id]);

  if (gift?.status === 'completed') {
    return (
      <Sheet title="Thank you" onClose={onClose}>
        <div className="space-y-5">
          <p className="text-base text-ink">You gave {formatSLE(gift.amount)}. Tell others, so they can help too.</p>
          <ShareButtons campaign={campaign} />
          <QuietButton onClick={onClose}>Done</QuietButton>
        </div>
      </Sheet>
    );
  }

  if (gift && waiting) {
    const code = ussdCodeIn(gift.payerInstruction);
    const wallet = gift.network === 'orange' ? 'Orange Money' : 'Afrimoney';
    return (
      <Sheet title={code ? 'Dial this code' : 'Approve it on your phone'} onClose={onClose}>
        <div className="space-y-5">
          <p className="text-base text-ink-muted">
            On {phone}. Then approve {formatSLE(gift.amount)} with your {wallet} PIN.
          </p>
          {code && (
            <>
              <BigCode label="" code={code} what="the code" />
              <MainLink href={dialHref(code)} onClick={() => cannotDialCodes() && void copyText(code)}>
                {cannotDialCodes() ? 'Copy it and open Phone' : 'Dial it now'}
              </MainLink>
            </>
          )}
          <Waiting>Waiting for you to approve it</Waiting>
        </div>
      </Sheet>
    );
  }

  if (!open) {
    return (
      <Sheet title="Give" onClose={onClose}>
        <div className="space-y-5">
          <p className="text-base text-ink">You need an Anbarr Pay wallet to give to this fundraiser.</p>
          {onSignIn && <MainButton onClick={onSignIn}>Sign in or create an account</MainButton>}
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet title="Give" onClose={onClose}>
      <form
        className="space-y-5"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!amount || !network) return;
          setBusy(true);
          setError(null);
          try {
            const { movement } = await api.donateWithMobileMoney(campaign.id, {
              amount,
              phone: phone.trim(),
              channel: network,
              donorName: name.trim() || undefined,
              isAnonymous: !name.trim(),
              idempotencyKey: key.current,
            });
            key.current = crypto.randomUUID();
            if (movement.status === 'failed') setError(movement.failureReason || 'The payment did not start. Please try again.');
            else setGift(movement);
          } catch (err) {
            setError(said(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {gift?.status === 'failed' && <Notice tone="bad">{gift.failureReason || 'It did not go through. No money left your phone.'}</Notice>}
        <Field id="give-amount" label="How much?" hint="No fee. They get all of it.">
          <AmountInput id="give-amount" value={text} onChange={setText} />
        </Field>
        <QuickAmounts amounts={AMOUNTS} value={amount} onPick={(quick) => setText(String(quick))} />
        <Field id="give-phone" label="Your Orange Money or Afrimoney number">
          <input
            id="give-phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="076 123456"
            className={`${inputLook} tabular-nums`}
          />
        </Field>
        <Field id="give-name" label="Your name (optional)">
          <input id="give-name" maxLength={60} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} className={inputLook} />
        </Field>
        {error && <Notice tone="bad">{error}</Notice>}
        <MainButton type="submit" missing={!amount ? 'Type how much.' : !network && 'Type your Orange Money or Afrimoney number.'} busy={busy && 'One moment…'}>
          {amount ? `Give ${formatSLE(amount)}` : 'Give'}
        </MainButton>
        {onSignIn && (
          <TextButton className="block w-full" onClick={onSignIn}>
            Give from my Anbarr Pay wallet
          </TextButton>
        )}
      </form>
    </Sheet>
  );
};

/** What the person who started it can do: take the money out, and look after the page. */
const OwnerTools: React.FC<{
  campaign: FundraiserCampaign;
  snapshot: WorkspaceSnapshot | null;
  onChanged: (campaign: FundraiserCampaign) => void;
  onSnapshotUpdate?: (snapshot: WorkspaceSnapshot, toast?: string) => void;
  onPosted: (update: FundraiserUpdate) => void;
}> = ({ campaign, snapshot, onChanged, onSnapshotUpdate, onPosted }) => {
  const [open, setOpen] = useState<'money' | 'news' | 'close' | null>(null);
  const [text, setText] = useState('');
  const [news, setNews] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<SecurityChallengeContext | null>(null);
  const photo = useRef<HTMLInputElement>(null);
  const key = useRef(crypto.randomUUID());
  const available = campaign.availableBalance ?? 0;
  const frozen = campaign.status === 'taken_down';
  const closed = campaign.status === 'completed';
  const most = Math.min(available, snapshot?.user.limits.perTransactionMax ?? available);
  const amount = amountFrom(text);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setOpen(null);
    } catch (err) {
      setError(said(err));
    } finally {
      setBusy(false);
    }
  };
  const change = (status: 'active' | 'paused' | 'completed') =>
    run(async () => {
      const res = await api.updateFundraiser(campaign.id, { status });
      onChanged(res.campaign);
      onSnapshotUpdate?.(res.snapshot);
    });

  const takeOut = () => {
    if (!snapshot || !amount) return;
    setChallenge({
      mode: 'action-sca',
      identifier: snapshot.user.handle,
      displayName: snapshot.user.name,
      biometricsEnrolled: snapshot.user.biometricsEnabled,
      action: 'withdraw',
      target: `fundraiser:${campaign.id.toLowerCase()}`,
      amount,
      title: 'Move to my wallet',
      subtitle: campaign.title,
      onAuthorized: (scaToken) =>
        run(async () => {
          const res = await api.withdrawFromFundraiser(campaign.id, { amount, scaToken, idempotencyKey: key.current });
          key.current = crypto.randomUUID();
          onChanged(res.campaign);
          onSnapshotUpdate?.(res.snapshot, `${formatSLE(amount)} is in your wallet`);
        }),
    });
  };

  return (
    <section className="space-y-4">
      <div className="rounded-3xl border border-border bg-surface-card p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-base text-ink-muted">Money you can take</p>
            <p className="font-display text-[1.75rem] leading-tight font-bold text-ink tabular-nums">{formatSLE(available)}</p>
          </div>
          {statusLabel(campaign).tone !== 'success' && <StatusChip campaign={campaign} />}
        </div>
        {(campaign.withdrawnAmount ?? 0) > 0 && (
          <p className="mt-1 text-[15px] text-ink-muted">You already took {formatSLE(campaign.withdrawnAmount ?? 0)}.</p>
        )}
        {!frozen && available > 0 && (
          <MainButton
            className="mt-4"
            onClick={() => {
              setText(most.toFixed(2));
              setError(null);
              setOpen('money');
            }}
          >
            Move it to my wallet
          </MainButton>
        )}
      </div>

      {!frozen && !closed && (
        <List>
          <Row
            icon="volunteer_activism"
            title="People can give"
            detail={campaign.status === 'paused' ? 'Off. Nobody sees this page.' : 'On'}
            end={
              <Switch
                on={campaign.status === 'active'}
                label="People can give"
                disabled={busy}
                onChange={() => void change(campaign.status === 'active' ? 'paused' : 'active')}
              />
            }
          />
          <Row icon="campaign" title="Write some news" detail="Everyone who opens the page reads it" onClick={() => setOpen('news')} />
          <Row icon="add_a_photo" title={busy ? 'One moment…' : campaign.photoUrl ? 'Change the photo' : 'Add a photo'} onClick={() => !busy && photo.current?.click()} />
          <Row icon="block" title="Close this fundraiser" danger onClick={() => setOpen('close')} />
        </List>
      )}
      <input
        ref={photo}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void run(async () => onChanged((await api.uploadFundraiserPhoto(campaign.id, await preparePhoto(file))).campaign));
        }}
      />
      {error && !open && <Notice tone="bad">{error}</Notice>}

      {open === 'money' && (
        <Sheet title="Move to my wallet" onClose={() => setOpen(null)}>
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              takeOut();
            }}
          >
            <Field
              id="take-amount"
              label="How much?"
              error={amount && amount > most ? `The most you can move at one time is ${formatSLE(most)}.` : null}
              hint={`${formatSLE(available)} is here. No fee.`}
            >
              <AmountInput id="take-amount" value={text} onChange={setText} />
            </Field>
            {most < available && (
              <Notice>Show your ID in My account to move more at one time.</Notice>
            )}
            {error && <Notice tone="bad">{error}</Notice>}
            <MainButton type="submit" missing={!amount ? 'Type how much.' : amount > most && 'Type a smaller amount.'} busy={busy && 'Moving…'}>
              Continue
            </MainButton>
          </form>
        </Sheet>
      )}
      {open === 'news' && (
        <Sheet title="Write some news" onClose={() => setOpen(null)}>
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                onPosted((await api.postFundraiserUpdate(campaign.id, news.trim())).update);
                setNews('');
              });
            }}
          >
            <Field id="news-text" label="How is it going?">
              <textarea
                id="news-text"
                rows={4}
                maxLength={1500}
                value={news}
                onChange={(e) => setNews(e.target.value)}
                placeholder="The surgery is on Friday. Thank you all."
                className={`${inputLook} h-auto py-3.5`}
              />
            </Field>
            {error && <Notice tone="bad">{error}</Notice>}
            <MainButton type="submit" missing={news.trim().length < 5 && 'Write a few words first.'} busy={busy && 'One moment…'}>
              Put it on the page
            </MainButton>
          </form>
        </Sheet>
      )}
      {open === 'close' && (
        <Sheet title="Close this fundraiser?" onClose={() => setOpen(null)}>
          <div className="space-y-5">
            <p className="text-base text-ink">Nobody can give any more, and you cannot open it again. You can still take the money it holds.</p>
            {error && <Notice tone="bad">{error}</Notice>}
            <QuietButton className="text-danger" busy={busy && 'Closing…'} onClick={() => void change('completed')}>
              Yes, close it
            </QuietButton>
            <MainButton onClick={() => setOpen(null)}>Keep it open</MainButton>
          </div>
        </Sheet>
      )}
      <SecurityChallengeModal open={challenge !== null} context={challenge} onClose={() => setChallenge(null)} />
    </section>
  );
};

const REASONS = [
  { value: 'scam', title: 'It looks like a scam' },
  { value: 'misleading', title: 'The story is not true' },
  { value: 'offensive', title: 'It is rude or hateful' },
  { value: 'not_allowed', title: 'It is for something not allowed' },
  { value: 'other', title: 'Something else' },
];

const Report: React.FC<{ campaignId: string; onClose: () => void }> = ({ campaignId, onClose }) => {
  const [reason, setReason] = useState<string | null>(null);
  const [details, setDetails] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (sent) {
    return (
      <Sheet title="Thank you" onClose={onClose}>
        <div className="space-y-5">
          <p className="text-base text-ink">We will look at this fundraiser.</p>
          <MainButton onClick={onClose}>Done</MainButton>
        </div>
      </Sheet>
    );
  }
  return (
    <Sheet title="Tell us about it" onClose={onClose}>
      <form
        className="space-y-5"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!reason) return;
          setBusy(true);
          setError(null);
          try {
            await api.reportFundraiser(campaignId, { reason, details: details.trim() || undefined });
            setSent(true);
          } catch (err) {
            setError(said(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Choices label="What is wrong?" options={REASONS} value={reason} onChange={setReason} />
        <Field id="report-details" label="Tell us more (optional)">
          <textarea
            id="report-details"
            rows={3}
            maxLength={600}
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            className={`${inputLook} h-auto py-3.5`}
          />
        </Field>
        {error && <Notice tone="bad">{error}</Notice>}
        <MainButton type="submit" missing={!reason && 'Choose what is wrong.'} busy={busy && 'Sending…'}>
          Send
        </MainButton>
      </form>
    </Sheet>
  );
};
