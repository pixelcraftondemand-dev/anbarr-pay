import React from 'react';

interface ComingSoonProps {
  title: string;
  children: React.ReactNode;
  className?: string;
  /** A Material Symbols name. Drawn muted, so the service reads as not ready yet. */
  icon?: string;
}

export const ComingSoon: React.FC<ComingSoonProps> = ({ title, children, className = '', icon }) => (
  <section className={`bg-surface-card border border-border rounded-3xl p-5 sm:p-6 ${className}`}>
    <div className="flex items-start gap-3">
      {icon && (
        <span className="w-11 h-11 rounded-full bg-surface-muted text-ink-subtle flex items-center justify-center shrink-0">
          <span className="material-symbols-outlined text-[22px]" aria-hidden="true">
            {icon}
          </span>
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-3">
          <h2 className="font-display text-base font-bold text-ink-muted">{title}</h2>
          <span className="shrink-0 text-xs font-semibold text-ink-subtle">Coming soon</span>
        </div>
        <p className="mt-1.5 max-w-prose text-sm text-ink-muted">{children}</p>
      </div>
    </div>
  </section>
);
