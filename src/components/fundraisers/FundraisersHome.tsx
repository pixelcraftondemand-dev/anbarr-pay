import React, { useCallback, useEffect, useState } from 'react';
import { useBackSteps } from '../../lib/backButton';
import { api, formatSLE } from '../../lib/api';
import type { FundraiserCampaign, FundraiserCategory, OpenScreen, WorkspaceSnapshot } from '../../types';
import { amountFrom, AmountInput, Field, inputLook, List, MainButton, Notice, Page, QuietButton, Row, Switch, TextButton } from '../ui';
import { FundraiserPage } from './FundraiserPage';
import { FundraiserSearch, NO_FILTERS } from './FundraiserSearch';
import { CATEGORIES, FundraiserCard, Icon, preparePhoto } from './shared';

interface FundraisersHomeProps {
  snapshot: WorkspaceSnapshot;
  /** Open this fundraiser first: from a shared link the person signed in to give to. */
  first: string | null;
  /** They came to take money out of it. */
  takeOut?: boolean;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, toast?: string) => void;
  onOpen: OpenScreen;
  onBack: () => void;
}

/** Services → Fundraisers: start one, see your own, and find others to give to. */
export const FundraisersHome: React.FC<FundraisersHomeProps> = ({ snapshot, first, takeOut = false, onSnapshotUpdate, onOpen, onBack }) => {
  const [mine, setMine] = useState<FundraiserCampaign[]>([]);
  /** What they looked for is still there when they come back from one of them. */
  const [filters, setFilters] = useState(NO_FILTERS);
  const [openId, setOpenId] = useState<string | null>(first);
  const [justStarted, setJustStarted] = useState(false);
  const [taking, setTaking] = useState(takeOut);
  const [starting, setStarting] = useState(false);
  useBackSteps(openId ? 1 : 0);

  const load = useCallback(() => {
    // Without an answer, the list below says what is wrong.
    api.listFundraisers().then(({ myCampaigns }) => setMine(myCampaigns), () => {});
  }, []);
  useEffect(load, [load]);

  const open = (id: string, { started = false, take = false } = {}) => {
    setJustStarted(started);
    setTaking(take);
    setOpenId(id);
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  if (openId) {
    return (
      <FundraiserPage
        key={openId}
        fundraiserId={openId}
        snapshot={snapshot}
        justCreated={justStarted}
        takeOut={taking}
        onSnapshotUpdate={onSnapshotUpdate}
        onOpen={onOpen}
        onBack={() => {
          setOpenId(null);
          load();
        }}
      />
    );
  }

  if (starting) {
    return (
      <StartFundraiser
        onBack={() => setStarting(false)}
        onStarted={(campaign, next) => {
          setStarting(false);
          onSnapshotUpdate(next);
          open(campaign.id, { started: true });
        }}
      />
    );
  }

  return (
    <Page title="Fundraisers" hint="Ask people for help, or help someone." onBack={onBack}>
      <div className="space-y-8">
        <MainButton onClick={() => setStarting(true)}>Start a fundraiser</MainButton>

        {mine.length > 0 && (
          <section>
            <h2 className="mb-3 font-display text-base font-semibold text-ink">Yours</h2>
            <div className="space-y-4">
              {mine.map((one) => (
                <div key={one.id} className="space-y-3">
                  <FundraiserCard campaign={one} onOpen={() => open(one.id)} showStatus />
                  {one.status !== 'taken_down' && (one.availableBalance ?? 0) > 0 && (
                    <QuietButton onClick={() => open(one.id, { take: true })}>Take out {formatSLE(one.availableBalance ?? 0)}</QuietButton>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        <section>
          <h2 className="mb-3 font-display text-base font-semibold text-ink">Help someone</h2>
          <FundraiserSearch filters={filters} onFilters={setFilters} onOpen={open} without={mine} />
        </section>
      </div>
    </Page>
  );
};

const dayFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

const StartFundraiser: React.FC<{
  onBack: () => void;
  onStarted: (campaign: FundraiserCampaign, snapshot: WorkspaceSnapshot) => void;
}> = ({ onBack, onStarted }) => {
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [story, setStory] = useState('');
  const [photo, setPhoto] = useState<{ file: Blob; url: string } | null>(null);
  const [more, setMore] = useState(false);
  const [beneficiary, setBeneficiary] = useState('');
  const [category, setCategory] = useState<FundraiserCategory>('Other');
  const [location, setLocation] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [listed, setListed] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => () => {
    if (photo) URL.revokeObjectURL(photo.url);
  }, [photo]);

  const choosePhoto = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const small = await preparePhoto(file);
      setPhoto({ file: small, url: URL.createObjectURL(small) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That photo could not be used.');
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const goalAmount = amountFrom(goal);
    if (title.trim().length < 6) return setError('Say what it is for in a few words.');
    if (!goalAmount || goalAmount < 10) return setError('Ask for at least SLE 10.');
    if (story.trim().length < 20) return setError('Tell people a little more about why you need it.');
    setError(null);
    setBusy(true);
    try {
      const made = await api.createFundraiser({
        title: title.trim(),
        story: story.trim(),
        goalAmount,
        category,
        beneficiaryName: beneficiary.trim() || undefined,
        location: location.trim() || undefined,
        endsAt: endsAt || undefined,
        listed,
      });
      // The fundraiser exists now. If the photo does not arrive, it can be added from its page.
      const withPhoto = photo && (await api.uploadFundraiserPhoto(made.campaign.id, photo.file).catch(() => null));
      onStarted(withPhoto?.campaign ?? made.campaign, made.snapshot);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
      setBusy(false);
    }
  };

  return (
    <Page title="Start a fundraiser" onBack={onBack} inner>
      <form onSubmit={submit} className="space-y-6" noValidate>
        <Field id="fnd-title" label="What is it for?">
          <input
            id="fnd-title"
            maxLength={90}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Surgery for Mama Adama"
            className={inputLook}
          />
        </Field>
        <Field id="fnd-goal" label="How much do you need?">
          <AmountInput id="fnd-goal" value={goal} onChange={setGoal} />
        </Field>
        <Field id="fnd-story" label="Tell people why" hint="Who it is for, what happened, and what the money will pay for.">
          <textarea
            id="fnd-story"
            maxLength={5000}
            rows={5}
            value={story}
            onChange={(e) => setStory(e.target.value)}
            className={`${inputLook} h-auto py-3.5`}
          />
        </Field>

        <label className="block cursor-pointer">
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="peer sr-only"
            onChange={(e) => void choosePhoto(e.target.files?.[0])}
          />
          {photo && <img src={photo.url} alt="The photo you chose" className="mb-2 aspect-[16/9] w-full rounded-3xl object-cover" />}
          <span className="flex min-h-14 items-center justify-center gap-2 rounded-full border border-border-strong bg-surface-card text-base font-semibold text-ink peer-focus-visible:outline-2 peer-focus-visible:outline-primary">
            <Icon name="add_a_photo" />
            {photo ? 'Change the photo' : 'Add a photo'}
          </span>
        </label>

        {more ? (
          <>
            <Field id="fnd-beneficiary" label="Who is it for, if not for you?">
              <input id="fnd-beneficiary" maxLength={80} value={beneficiary} onChange={(e) => setBeneficiary(e.target.value)} placeholder="Their name" className={inputLook} />
            </Field>
            <Field id="fnd-category" label="What kind is it?">
              <select id="fnd-category" value={category} onChange={(e) => setCategory(e.target.value as FundraiserCategory)} className={inputLook}>
                {CATEGORIES.map(({ id }) => (
                  <option key={id}>{id}</option>
                ))}
              </select>
            </Field>
            <Field id="fnd-location" label="Town">
              <input id="fnd-location" maxLength={80} value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Kenema" className={inputLook} />
            </Field>
            <Field id="fnd-ends" label="Last day to give">
              <input id="fnd-ends" type="date" min={dayFromNow(1)} max={dayFromNow(365)} value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className={inputLook} />
            </Field>
          </>
        ) : (
          <TextButton className="-ml-2" onClick={() => setMore(true)}>
            Add a name, a town or a last day
          </TextButton>
        )}

        <List>
          <Row
            title="Anybody can find it"
            detail={listed ? 'It is in the public list.' : 'Only people you send the link to see it.'}
            end={<Switch on={listed} label="Anybody can find it" onChange={() => setListed(!listed)} />}
          />
        </List>

        {error && <Notice tone="bad">{error}</Notice>}
        <MainButton type="submit" busy={busy && 'Starting…'}>
          Start
        </MainButton>
        <p className="text-[15px] text-ink-muted">
          The money waits on your fundraiser until you take it out. To your wallet is free. To Orange Money or Afrimoney costs 1%.
        </p>
      </form>
    </Page>
  );
};
