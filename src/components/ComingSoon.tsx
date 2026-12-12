import React from 'react';

interface ComingSoonProps {
  title: string;
  children: React.ReactNode;
  className?: string;
}

export const ComingSoon: React.FC<ComingSoonProps> = ({ title, children, className = '' }) => (
  <section className={`bg-surface-card border border-border rounded-3xl p-5 sm:p-6 ${className}`}>
    <div className="flex items-start justify-between gap-3">
      <h2 className="font-display text-base font-bold text-ink">{title}</h2>
      <span className="shrink-0 text-xs font-semibold text-ink-muted">Coming soon</span>
    </div>
    <p className="mt-1.5 max-w-prose text-sm text-ink-muted">{children}</p>
  </section>
);
