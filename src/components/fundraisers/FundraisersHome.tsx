import React, { useCallback, useEffect, useState } from 'react';
import { api, formatSLE } from '../../lib/api';
import type { FundraiserCampaign, FundraiserCategory, LedgerTransaction, WorkspaceSnapshot } from '../../types';
import { FundraiserPage } from './FundraiserPage';
import { CATEGORIES, fieldClass, FundraiserCard, Icon, preparePhoto } from './shared';

interface FundraisersHomeProps {
  snapshot: WorkspaceSnapshot | null;
  /** Open this fundraiser first (from a shared link the person signed in to give to). */
  initialFundraiserId?: string | null;
  /** That fundraiser is the person's own and they came to take money out. */
  initialWithdraw?: boolean;
  onInitialOpened?: () => void;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, toast?: string) => void;
  onSelectTransaction?: (tx: LedgerTransaction) => void;
  onSignIn: () => void;
}

/** Services → Fundraisers: start one, see your own, and find others to support. */
export const FundraisersHome: React.FC<FundraisersHomeProps> = ({
  snapshot,
  initialFundraiserId,
  initialWithdraw,
  onInitialOpened,
  onSnapshotUpdate,
  onSelectTransaction,
  onSignIn,
}) => {
  const [campaigns, setCampaigns] = useState<FundraiserCampaign[]>([]);
  const [mine, setMine] = useState<FundraiserCampaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [filter, setFilter] = useState<'All' | FundraiserCategory>('All');
  const [openId, setOpenId] = useState<string | null>(initialFundraiserId ?? null);
  const [justCreated, setJustCreated] = useState(false);
  const [withdrawing, setWithdrawing] = useState(Boolean(initialFundraiserId && initialWithdraw));
  const [starting, setStarting] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.listFundraisers();
      setCampaigns(res.campaigns);
      setMine(res.myCampaigns);
      setLoadError(false);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (initialFundraiserId) {
      setOpenId(initialFundraiserId);
      setWithdrawing(Boolean(initialWithdraw));
      onInitialOpened?.();
    }
  }, [initialFundraiserId, initialWithdraw, onInitialOpened]);

  const open = (id: string, { created = false, withdraw = false } = {}) => {
    setJustCreated(created);
    setWithdrawing(withdraw);
    setOpenId(id);
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  if (openId) {
    return (
      <div className="-mx-4 sm:-mx-6 lg:-mx-8">
        <FundraiserPage
          key={openId}
          fundraiserId={openId}
          snapshot={snapshot}
          justCreated={justCreated}
          startWithdraw={withdrawing}
          onSnapshotUpdate={onSnapshotUpdate}
          onSelectTransaction={onSelectTransaction}
          onSignIn={onSignIn}
          onBack={() => {
            setOpenId(null);
            setJustCreated(false);
            void load();
          }}
        />
      </div>
    );
  }

  if (starting) {
    return (
      <StartFundraiserForm
        snapshot={snapshot}
        onCancel={() => setStarting(false)}
        onCreated={(c, snap) => {
          setStarting(false);
          onSnapshotUpdate(snap);
          void load();
          open(c.id, { created: true });
        }}
      />
    );
  }

  const shown = filter === 'All' ? campaigns : campaigns.filter((c) => c.category === filter);

  return (
    <div className="space-y-6">
      <section className="rounded-3xl bg-hero text-on-hero p-6 sm:p-7 flex flex-col sm:flex-row sm:items-center justify-between gap-5">
        <div className="space-y-1.5 max-w-xl">
          <h2 className="font-display text-xl sm:text-2xl font-bold tracking-tight">Raise money for what matters</h2>
          <p className="text-sm text-white/85">
            Medical bills, school fees, a funeral, a community project. Share your page on WhatsApp; friends and family give from Anbarr Pay, Orange Money or Afrimoney.
          </p>
        </div>
        <button
          type="button"
          onClick={() => (snapshot ? setStarting(true) : onSignIn())}
          className="min-h-[48px] px-6 rounded-full bg-coral text-on-coral text-base font-bold font-display hover:brightness-105 cursor-pointer whitespace-nowrap shrink-0"
        >
          Start a fundraiser
        </button>
      </section>

      {mine.length > 0 && (
        <section aria-labelledby="mine-title" className="space-y-3">
          <h2 id="mine-title" className="font-display text-lg font-bold text-ink">
            Your fundraisers
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {mine.map((c) => (
              <div key={c.id} className="flex flex-col gap-2">
                <FundraiserCard campaign={c} onOpen={() => open(c.id)} showStatus />
                {c.status !== 'taken_down' && (c.availableBalance ?? 0) > 0 && (
                  <button
                    type="button"
                    onClick={() => open(c.id, { withdraw: true })}
                    className="min-h-[48px] px-4 rounded-full bg-primary text-on-primary text-sm font-semibold hover:bg-primary-hover cursor-pointer tabular-nums"
                  >
                    Withdraw {formatSLE(c.availableBalance ?? 0)}
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      <section aria-labelledby="discover-title" className="space-y-3">
        <div className="flex items-end justify-between gap-3">
          <h2 id="discover-title" className="font-display text-lg font-bold text-ink">
            Fundraisers near you
          </h2>
          <a href="/fundraisers" className="shrink-0 text-sm font-semibold text-primary hover:underline inline-flex items-center gap-1">
            Search all <Icon name="arrow_forward" size={16} />
          </a>
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1" role="group" aria-label="Filter by category">
          {(['All', ...CATEGORIES.map((c) => c.id)] as const).map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setFilter(c)}
              aria-pressed={filter === c}
              className={`shrink-0 h-10 px-4 rounded-full text-sm font-semibold cursor-pointer border ${
                filter === c ? 'bg-ink text-surface border-ink' : 'bg-surface-card text-ink border-border hover:bg-surface-muted'
              }`}
            >
              {c}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4" aria-busy="true">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-72 rounded-2xl bg-surface-muted animate-pulse" />
            ))}
          </div>
        ) : loadError ? (
          <div className="p-4 rounded-2xl bg-surface-card border border-border text-sm text-ink flex items-center justify-between gap-3">
            Fundraisers could not load.
            <button type="button" onClick={() => void load()} className="h-10 px-4 rounded-full bg-primary text-on-primary text-sm font-semibold cursor-pointer">
              Try again
            </button>
          </div>
        ) : shown.length === 0 ? (
          <div className="p-6 rounded-3xl bg-surface-card border border-border text-center space-y-2">
            <span className="mx-auto w-12 h-12 rounded-full bg-primary-soft text-primary flex items-center justify-center">
              <Icon name="volunteer_activism" size={24} />
            </span>
            <p className="text-sm font-semibold text-ink">{filter === 'All' ? 'No fundraisers yet' : `No ${filter.toLowerCase()} fundraisers right now`}</p>
            <p className="text-sm text-ink-muted">Start one and share it with the people who care.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {shown.map((c) => (
              <FundraiserCard key={c.id} campaign={c} onOpen={() => open(c.id)} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

// ---------------------------------------------------------------- start

const StartFundraiserForm: React.FC<{
  snapshot: WorkspaceSnapshot | null;
  onCancel: () => void;
  onCreated: (campaign: FundraiserCampaign, snapshot: WorkspaceSnapshot) => void;
}> = ({ snapshot, onCancel, onCreated }) => {
  const [title, setTitle] = useState('');
  const [story, setStory] = useState('');
  const [goal, setGoal] = useState('');
  const [category, setCategory] = useState<FundraiserCategory>('Medical');
  const [forSomeoneElse, setForSomeoneElse] = useState(false);
  const [beneficiary, setBeneficiary] = useState('');
  const [location, setLocation] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [listed, setListed] = useState(true);
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => () => {
    if (photoPreview) URL.revokeObjectURL(photoPreview);
  }, [photoPreview]);

  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const inAYear = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);

  const choosePhoto = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const blob = await preparePhoto(file);
      setPhoto(blob);
      setPhotoPreview(URL.createObjectURL(blob));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That photo could not be used.');
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const goalNum = Number(goal);
    if (title.trim().length < 6) return setError('Give your fundraiser a title of at least 6 characters.');
    if (!Number.isFinite(goalNum) || goalNum < 10) return setError('Set a goal of at least SLE 10.');
    if (story.trim().length < 20) return setError('Tell people why you are raising money (at least 20 characters).');
    setBusy(true);
    try {
      const res = await api.createFundraiser({
        title: title.trim(),
        story: story.trim(),
        goalAmount: goalNum,
        category,
        beneficiaryName: forSomeoneElse ? beneficiary.trim() || undefined : undefined,
        location: location.trim() || undefined,
        endsAt: endsAt || undefined,
        listed,
      });
      let campaign = res.campaign;
      if (photo) {
        try {
          campaign = (await api.uploadFundraiserPhoto(campaign.id, photo)).campaign;
        } catch {
          // The fundraiser exists; the photo can be added again from its page.
        }
      }
      onCreated(campaign, res.snapshot);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Your fundraiser could not be started. Try again.');
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="max-w-2xl mx-auto bg-surface-card border border-border rounded-3xl p-5 sm:p-7 space-y-5" noValidate>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold text-ink">Start a fundraiser</h2>
          <p className="text-sm text-ink-muted mt-0.5">It takes two minutes. You can add updates later.</p>
        </div>
        <button type="button" onClick={onCancel} aria-label="Cancel" className="w-10 h-10 rounded-full hover:bg-surface-muted flex items-center justify-center text-ink-muted cursor-pointer">
          <Icon name="close" />
        </button>
      </div>

      <div>
        <label htmlFor="fnd-title" className="block text-sm font-semibold text-ink mb-1.5">
          Title
        </label>
        <input
          id="fnd-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={90}
          placeholder="e.g. Help Mama Adama get her surgery"
          className={fieldClass}
          required
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="fnd-goal" className="block text-sm font-semibold text-ink mb-1.5">
            Goal (SLE)
          </label>
          <input
            id="fnd-goal"
            inputMode="decimal"
            value={goal}
            onChange={(e) => setGoal(e.target.value.replace(/[^\d.]/g, ''))}
            placeholder="5,000"
            className={`${fieldClass} tabular-nums`}
            required
          />
        </div>
        <div>
          <label htmlFor="fnd-category" className="block text-sm font-semibold text-ink mb-1.5">
            Category
          </label>
          <select id="fnd-category" value={category} onChange={(e) => setCategory(e.target.value as FundraiserCategory)} className={fieldClass}>
            {CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.id}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label htmlFor="fnd-story" className="block text-sm font-semibold text-ink mb-1.5">
          Your story
        </label>
        <textarea
          id="fnd-story"
          value={story}
          onChange={(e) => setStory(e.target.value)}
          maxLength={5000}
          rows={6}
          placeholder="Who is this for, what happened, and how will the money be used?"
          className={`${fieldClass} py-3 min-h-[160px]`}
          required
        />
        <div className="mt-1 text-xs text-ink-muted text-right tabular-nums">{story.length} / 5000</div>
      </div>

      <div>
        <span className="block text-sm font-semibold text-ink mb-1.5">
          Photo <span className="font-normal text-ink-muted">(optional, shows when you share the link)</span>
        </span>
        <label className="block cursor-pointer">
          <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={(e) => void choosePhoto(e.target.files?.[0])} />
          {photoPreview ? (
            <span className="block relative aspect-[16/9] rounded-2xl overflow-hidden bg-surface-muted">
              <img src={photoPreview} alt="Your chosen photo" className="w-full h-full object-cover" />
              <span className="absolute bottom-2 right-2 h-9 px-3 rounded-full bg-ink/70 text-white text-xs font-semibold inline-flex items-center gap-1">
                <Icon name="edit" size={16} /> Change
              </span>
            </span>
          ) : (
            <span className="flex flex-col items-center justify-center gap-1.5 aspect-[16/7] rounded-2xl border-2 border-dashed border-border-strong bg-surface-muted text-ink-muted">
              <Icon name="add_a_photo" size={28} />
              <span className="text-sm font-semibold">Add a photo</span>
            </span>
          )}
        </label>
      </div>

      <label className="flex items-center gap-3 min-h-[44px] cursor-pointer">
        <input type="checkbox" checked={forSomeoneElse} onChange={(e) => setForSomeoneElse(e.target.checked)} className="w-5 h-5 accent-[var(--color-primary)]" />
        <span className="text-sm text-ink">I am raising money for someone else</span>
      </label>
      {forSomeoneElse && (
        <div>
          <label htmlFor="fnd-beneficiary" className="block text-sm font-semibold text-ink mb-1.5">
            Who is it for?
          </label>
          <input id="fnd-beneficiary" value={beneficiary} onChange={(e) => setBeneficiary(e.target.value)} maxLength={80} placeholder="Their name" className={fieldClass} />
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="fnd-location" className="block text-sm font-semibold text-ink mb-1.5">
            Town <span className="font-normal text-ink-muted">(optional)</span>
          </label>
          <input id="fnd-location" value={location} onChange={(e) => setLocation(e.target.value)} maxLength={80} placeholder="e.g. Kenema" className={fieldClass} />
        </div>
        <div>
          <label htmlFor="fnd-ends" className="block text-sm font-semibold text-ink mb-1.5">
            End date <span className="font-normal text-ink-muted">(optional)</span>
          </label>
          <input id="fnd-ends" type="date" min={tomorrow} max={inAYear} value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className={fieldClass} />
        </div>
      </div>

      <label className="flex items-start gap-3 min-h-[44px] cursor-pointer">
        <input type="checkbox" checked={listed} onChange={(e) => setListed(e.target.checked)} className="mt-0.5 w-5 h-5 shrink-0 accent-[var(--color-primary)]" />
        <span className="text-sm text-ink">
          Show it in the public fundraiser list
          <span className="block text-xs text-ink-muted">Untick to keep it to people you send the link to. You can change this later.</span>
        </span>
      </label>

      {error && (
        <div className="p-3 rounded-xl bg-danger-soft text-danger text-sm" role="alert">
          {error}
        </div>
      )}

      <div className="flex flex-col-reverse sm:flex-row gap-3">
        <button type="button" onClick={onCancel} className="h-12 px-6 rounded-full border border-border text-base font-semibold text-ink hover:bg-surface-muted cursor-pointer">
          Cancel
        </button>
        <button type="submit" disabled={busy || !snapshot} className="flex-1 min-h-[48px] rounded-full bg-primary text-on-primary text-base font-semibold font-display disabled:opacity-60 cursor-pointer">
          {busy ? 'Starting…' : 'Start fundraiser'}
        </button>
      </div>
      <p className="text-xs text-ink-muted">
        Donations are held on your fundraiser until you withdraw them. You can send them to Orange Money or Afrimoney for a 1% fee, or to your wallet for free.
      </p>
    </form>
  );
};
