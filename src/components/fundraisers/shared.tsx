import React, { useEffect } from 'react';
import { formatSLE } from '../../lib/api';
import { shareSheet } from '../../lib/nativeApp';
import type { FundraiserCampaign, FundraiserCategory } from '../../types';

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
  return <span className={`inline-flex items-center h-6 px-2.5 rounded-full text-xs font-semibold ${TONES[s.tone]}`}>{s.text}</span>;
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

const cardClass =
  'group text-left bg-surface-card border border-border rounded-2xl overflow-hidden hover:border-border-strong focus-visible:outline-2 focus-visible:outline-primary cursor-pointer flex flex-col';

/** A fundraiser in a list: photo, title, progress. With `href` it is a real link (the public list). */
export const FundraiserCard: React.FC<{ campaign: FundraiserCampaign; onOpen?: () => void; href?: string; showStatus?: boolean }> = ({
  campaign,
  onOpen,
  href,
  showStatus,
}) =>
  href ? (
    <a href={href} className={cardClass}>
      <FundraiserCardBody campaign={campaign} showStatus={showStatus} />
    </a>
  ) : (
    <button type="button" onClick={onOpen} className={cardClass}>
      <FundraiserCardBody campaign={campaign} showStatus={showStatus} />
    </button>
  );

const FundraiserCardBody: React.FC<{ campaign: FundraiserCampaign; showStatus?: boolean }> = ({ campaign, showStatus }) => (
  <>
    <div className="aspect-[16/9] bg-surface-muted overflow-hidden">
      <CoverImage campaign={campaign} className="group-hover:scale-[1.02] transition-transform duration-300" />
    </div>
    <div className="p-4 flex-1 flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2 text-xs text-ink-muted">
        <span className="inline-flex items-center gap-1 min-w-0">
          <Icon name={categoryIcon(campaign.category)} size={16} />
          <span className="truncate">{campaign.location || campaign.category}</span>
        </span>
        {showStatus && <StatusChip campaign={campaign} />}
      </div>
      <h3 className="font-display text-base font-bold text-ink leading-snug line-clamp-2">{campaign.title}</h3>
      <div className="mt-auto space-y-1.5">
        <ProgressBar campaign={campaign} />
        <div className="flex items-baseline justify-between gap-2 text-sm">
          <span className="font-semibold text-ink tabular-nums">{wholeSLE(campaign.raisedAmount)} raised</span>
          <span className="text-xs text-ink-muted tabular-nums">of {wholeSLE(campaign.goalAmount)}</span>
        </div>
      </div>
    </div>
  </>
);

export function shareUrlFor(c: Pick<FundraiserCampaign, 'sharePath'>): string {
  return `${window.location.origin}${c.sharePath}`;
}

export function shareText(c: FundraiserCampaign): string {
  return `Please support "${c.title}" on Anbarr Pay. Every Leone helps.`;
}

/** Share buttons: WhatsApp first, then the phone's own share sheet, Facebook, X and copy. */
export const ShareButtons: React.FC<{ campaign: FundraiserCampaign; onCopied?: () => void; compact?: boolean }> = ({
  campaign,
  onCopied,
  compact,
}) => {
  const url = shareUrlFor(campaign);
  const text = shareText(campaign);
  const [copied, setCopied] = React.useState(false);
  const share = shareSheet();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      window.prompt('Copy this link', url);
    }
    setCopied(true);
    onCopied?.();
    window.setTimeout(() => setCopied(false), 2000);
  };
  const small = 'h-11 w-11 rounded-full border border-border bg-surface-card hover:bg-surface-muted flex items-center justify-center text-ink cursor-pointer';
  return (
    <div className="flex flex-wrap items-center gap-2">
      <a
        href={`https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`}
        target="_blank"
        rel="noopener noreferrer"
        className={`inline-flex items-center justify-center gap-2 h-11 px-4 rounded-full bg-[#1f8f4e] hover:bg-[#1a7a42] text-white text-sm font-semibold ${compact ? '' : 'flex-1 sm:flex-none'}`}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="currentColor">
          <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3a.5.5 0 0 0 0-.4l-.8-1.9c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.1 5.1 0 0 0 1.1 2.7 11.6 11.6 0 0 0 4.4 3.9c1.6.7 2.3.8 3.1.6a2.7 2.7 0 0 0 1.8-1.2 2.2 2.2 0 0 0 .1-1.3c0-.1-.2-.2-.5-.3Z" />
        </svg>
        WhatsApp
      </a>
      {share && (
        <button
          type="button"
          onClick={() => void share({ title: campaign.title, text, url }).catch(() => {})}
          className={small}
          aria-label="Share"
        >
          <Icon name="ios_share" />
        </button>
      )}
      <a
        href={`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`}
        target="_blank"
        rel="noopener noreferrer"
        className={small}
        aria-label="Share on Facebook"
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="currentColor">
          <path d="M14 8V6.5c0-.7.2-1.2 1.2-1.2H17V2.2A23 23 0 0 0 14.4 2C11.9 2 10.3 3.5 10.3 6.2V8H7.5v3.3h2.8V22H14V11.3h2.8l.4-3.3H14Z" />
        </svg>
      </a>
      <a
        href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`}
        target="_blank"
        rel="noopener noreferrer"
        className={small}
        aria-label="Share on X"
      >
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="currentColor">
          <path d="M17.8 2.5h3.1l-6.8 7.7 8 10.6h-6.2l-4.9-6.4-5.6 6.4H2.3l7.2-8.3L1.8 2.5h6.4l4.4 5.8 5.2-5.8Zm-1.1 16.4h1.7L7.4 4.3H5.6l11.1 14.6Z" />
        </svg>
      </a>
      <button type="button" onClick={() => void copy()} className={`${small} ${copied ? 'text-success' : ''}`} aria-label="Copy link">
        <Icon name={copied ? 'check' : 'link'} />
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {copied ? 'Link copied' : ''}
      </span>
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

export const fieldClass =
  'w-full min-h-[48px] px-4 rounded-xl border border-border-strong bg-surface-card text-base text-ink placeholder:text-ink-subtle focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary';

export { formatSLE };

export const newKey = (prefix: string) =>
  `${prefix}-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;

/** A window that slides up on phones and sits in the middle on wider screens. */
export const Sheet: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => {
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
