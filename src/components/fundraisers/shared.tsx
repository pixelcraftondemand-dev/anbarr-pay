import React from 'react';
import { shareSheet } from '../../lib/nativeApp';
import type { FundraiserCampaign, FundraiserCategory } from '../../types';
import { CopyButton } from '../ui';

export const CATEGORIES: Array<{ id: FundraiserCategory; icon: string }> = [
  { id: 'Medical', icon: 'medical_services' },
  { id: 'Education', icon: 'school' },
  { id: 'Emergency', icon: 'emergency' },
  { id: 'Community', icon: 'groups' },
  { id: 'Business', icon: 'storefront' },
  { id: 'Faith', icon: 'spa' },
  { id: 'Funeral', icon: 'local_florist' },
  { id: 'Other', icon: 'volunteer_activism' },
];

export const categoryIcon = (c: string) => CATEGORIES.find((x) => x.id === c)?.icon ?? 'volunteer_activism';

/** `size` in px: the icon font's own stylesheet fixes 24px, which size classes cannot override. */
export const Icon: React.FC<{ name: string; className?: string; size?: number }> = ({ name, className = '', size }) => (
  <span className={`material-symbols-outlined ${className}`} style={size ? { fontSize: size } : undefined} aria-hidden="true">
    {name}
  </span>
);

/** Whole Leones read better on a progress line; amounts that are paid keep their cents. */
export const wholeSLE = (n: number) => `SLE ${Math.floor(n).toLocaleString('en-US')}`;

export function percentRaised(c: Pick<FundraiserCampaign, 'raisedAmount' | 'goalAmount'>): number {
  return c.goalAmount > 0 ? Math.min(100, Math.round((c.raisedAmount / c.goalAmount) * 100)) : 0;
}

export function daysLeft(deadline?: string): number | null {
  if (!deadline) return null;
  const ms = Date.parse(deadline) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, Math.ceil(ms / 86_400_000)) : null;
}

export function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86_400);
  if (d < 30) return `${d} ${d === 1 ? 'day' : 'days'} ago`;
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export const ProgressBar: React.FC<{ campaign: Pick<FundraiserCampaign, 'raisedAmount' | 'goalAmount' | 'title'>; thick?: boolean }> = ({
  campaign,
  thick,
}) => {
  const pct = percentRaised(campaign);
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-label={`${pct}% of the goal raised`}
      className={`w-full rounded-full bg-surface-muted overflow-hidden ${thick ? 'h-3' : 'h-2'}`}
    >
      <div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${Math.max(pct, campaign.raisedAmount > 0 ? 2 : 0)}%` }} />
    </div>
  );
};

export function statusLabel(c: FundraiserCampaign): { text: string; tone: 'success' | 'warning' | 'muted' | 'danger' } {
  if (c.status === 'taken_down') return { text: 'Taken down', tone: 'danger' };
  if (c.status === 'paused') return { text: 'Paused', tone: 'warning' };
  if (c.status === 'completed') return { text: 'Closed', tone: 'muted' };
  if (c.ended) return { text: 'Ended', tone: 'muted' };
  return { text: 'Live', tone: 'success' };
}

const TONES = {
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  muted: 'bg-surface-muted text-ink-muted',
  danger: 'bg-danger-soft text-danger',
};

export const StatusChip: React.FC<{ campaign: FundraiserCampaign }> = ({ campaign }) => {
  const s = statusLabel(campaign);
  return <span className={`inline-flex items-center h-6 px-2.5 rounded-full text-sm font-semibold ${TONES[s.tone]}`}>{s.text}</span>;
};

export const CoverImage: React.FC<{ campaign: FundraiserCampaign; className?: string; eager?: boolean }> = ({ campaign, className = '', eager }) =>
  campaign.photoUrl ? (
    <img
      src={campaign.photoUrl}
      alt=""
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      className={`w-full h-full object-cover ${className}`}
    />
  ) : (
    <div className={`w-full h-full bg-primary-soft text-primary flex items-center justify-center ${className}`}>
      <Icon name={categoryIcon(campaign.category)} size={48} className="opacity-80" />
    </div>
  );

/** A fundraiser in a list: photo, title, progress. */
export const FundraiserCard: React.FC<{ campaign: FundraiserCampaign; onOpen: () => void; showStatus?: boolean }> = ({
  campaign,
  onOpen,
  showStatus,
}) => (
  <button
    type="button"
    onClick={onOpen}
    className="group w-full text-left bg-surface-card border border-border rounded-3xl overflow-hidden hover:border-border-strong focus-visible:outline-2 focus-visible:outline-primary cursor-pointer flex flex-col"
  >
    <div className="aspect-[16/9] bg-surface-muted overflow-hidden">
      <CoverImage campaign={campaign} className="group-hover:scale-[1.02] transition-transform duration-300" />
    </div>
    <div className="p-4 flex-1 flex flex-col gap-2.5">
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-display text-lg font-semibold text-ink leading-snug line-clamp-2">{campaign.title}</h3>
        {showStatus && <StatusChip campaign={campaign} />}
      </div>
      <div className="mt-auto space-y-1.5">
        <ProgressBar campaign={campaign} />
        <p className="text-[15px] text-ink-muted tabular-nums">
          <span className="font-semibold text-ink">{wholeSLE(campaign.raisedAmount)}</span> of {wholeSLE(campaign.goalAmount)}
        </p>
      </div>
    </div>
  </button>
);

export function shareUrlFor(c: Pick<FundraiserCampaign, 'sharePath'>): string {
  return `${window.location.origin}${c.sharePath}`;
}

export function shareText(c: FundraiserCampaign): string {
  return `Please support "${c.title}" on Anbarr Pay. Every Leone helps.`;
}

/** WhatsApp first: that is where people here pass a page on. */
export const ShareButtons: React.FC<{ campaign: FundraiserCampaign }> = ({ campaign }) => {
  const url = shareUrlFor(campaign);
  const text = shareText(campaign);
  const share = shareSheet();
  return (
    <div className="flex items-center gap-2">
      <a
        href={`https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-full bg-[#1a7a42] px-4 text-base font-semibold text-white hover:bg-[#166638]"
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="currentColor">
          <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3a.5.5 0 0 0 0-.4l-.8-1.9c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.1 5.1 0 0 0 1.1 2.7 11.6 11.6 0 0 0 4.4 3.9c1.6.7 2.3.8 3.1.6a2.7 2.7 0 0 0 1.8-1.2 2.2 2.2 0 0 0 .1-1.3c0-.1-.2-.2-.5-.3Z" />
        </svg>
        WhatsApp
      </a>
      {share && (
        <button
          type="button"
          onClick={() => void share({ title: campaign.title, text, url }).catch(() => {})}
          className="min-h-12 rounded-full border border-border-strong bg-surface-card px-5 text-base font-semibold text-ink hover:bg-surface-muted cursor-pointer"
        >
          Share
        </button>
      )}
      <CopyButton text={url} what="link" />
    </div>
  );
};

/** Shrinks a chosen photo to at most 1200 px and about 600 KB of JPEG before it is sent. */
export async function preparePhoto(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error('Choose a photo (JPG, PNG or WebP).');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('That photo could not be opened. Try another one.'));
      el.src = url;
    });
    for (const [max, quality] of [[1200, 0.82], [1000, 0.72], [800, 0.65]] as const) {
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= 650 * 1024) return blob;
    }
    throw new Error('That photo is too large. Try a smaller one.');
  } finally {
    URL.revokeObjectURL(url);
  }
}
