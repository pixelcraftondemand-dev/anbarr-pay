import React, { useCallback, useEffect, useState } from 'react';

/** What every part of the owner's console is made of. */

export type Call = <T>(path: string, init?: { method: string; body?: unknown }) => Promise<T>;
/** A photo or a spreadsheet, with the name the server gives it. */
export type GetFile = (path: string) => Promise<{ file: Blob; name: string | null }>;

export const when = (value: string | number) =>
  new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export const card = 'rounded-2xl border border-border bg-surface-card';
export const quietButton =
  'min-h-10 px-4 rounded-xl border border-border-strong text-sm font-semibold text-ink hover:bg-surface-muted cursor-pointer disabled:opacity-50';
export const primaryButton =
  'min-h-10 px-4 rounded-xl bg-primary text-on-primary text-sm font-semibold hover:bg-primary-hover cursor-pointer disabled:opacity-50';
export const dangerButton =
  'min-h-10 px-4 rounded-xl bg-danger text-surface-card text-sm font-semibold hover:opacity-90 cursor-pointer disabled:opacity-50';
export const field =
  'h-11 w-full min-w-0 rounded-xl border border-border-strong bg-surface-card px-3.5 text-base text-ink placeholder:text-ink-subtle focus:outline-2 focus:outline-primary';

export const Empty: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="px-5 py-12 text-center text-sm text-ink-muted">{children}</p>
);

/** Loads one server path, and again whenever it changes or `reload` is called. */
export function useLoaded<T>(call: Call, path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let current = true;
    call<T>(path)
      .then((next) => {
        if (!current) return;
        setData(next);
        setError('');
      })
      .catch((err: Error) => current && setError(err.message));
    return () => {
      current = false;
    };
  }, [call, path, turn]);
  return { data, error, reload: useCallback(() => setTurn((t) => t + 1), []) };
}

export const words = (value: string) => value.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** A white panel with a heading and, on its right, one of a few lists to look at. */
export const Panel: React.FC<{
  title: string;
  note?: string;
  views?: ReadonlyArray<readonly [string, string]>;
  view?: string;
  onView?: (view: string) => void;
  children: React.ReactNode;
}> = ({ title, note, views, view, onView, children }) => (
  <section className={card}>
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
      <div>
        <h2 className="font-display text-lg font-semibold text-ink">{title}</h2>
        {note && <p className="max-w-[68ch] text-sm text-ink-muted">{note}</p>}
      </div>
      {views && (
        <div className="flex flex-wrap gap-2">
          {views.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={view === id} className={view === id ? primaryButton : quietButton} onClick={() => onView?.(id)}>
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
    {children}
  </section>
);
