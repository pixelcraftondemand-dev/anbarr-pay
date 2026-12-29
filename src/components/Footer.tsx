import React from 'react';
import { ScreenId } from '../types';
import { FEATURES } from '../lib/features';
import { FOOTER_PAGES, INFO_PAGE_TITLES, infoPagePath, type InfoPageId } from '../lib/infoPages';

interface FooterProps {
  onNavigate: (screen: ScreenId) => void;
  onOpenInfo?: (page: InfoPageId) => void;
}

const link = 'hover:text-ink transition-colors cursor-pointer whitespace-nowrap';

export const Footer: React.FC<FooterProps> = ({ onNavigate, onOpenInfo }) => {
  const infoLinks = FOOTER_PAGES.map((id) => (
    <a
      key={id}
      href={infoPagePath(id)}
      onClick={(event) => {
        if (!onOpenInfo) return;
        event.preventDefault();
        onOpenInfo(id);
      }}
      className={`${link} inline-flex min-h-[44px] items-center md:min-h-0`}
    >
      {INFO_PAGE_TITLES[id]}
    </a>
  ));
  // The public fundraiser list opens at its own address, signed in or not.
  const fundraisersLink = FEATURES.fundraisers ? (
    <a href="/fundraisers" className={`${link} inline-flex min-h-[44px] items-center md:min-h-0`}>
      Fundraisers
    </a>
  ) : null;

  return (
    <footer className="no-print border-t border-border bg-surface-card mt-14">
      {/* Phones: just the pages people look for when something goes wrong. */}
      <nav
        aria-label="Help and policies"
        className="md:hidden flex flex-wrap items-center justify-center gap-x-6 px-4 py-1 text-xs text-ink-subtle"
      >
        {fundraisersLink}
        {infoLinks}
      </nav>

      <div className="hidden mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-6 md:flex flex-row items-center justify-between gap-4 text-xs text-ink-subtle">
        <p>© {new Date().getFullYear()} Anbarr Pay. Digital wallet, transfers, and virtual cards.</p>
        <div className="flex items-center gap-6">
          <button type="button" onClick={() => onNavigate('overview')} className={link}>
            Accounts
          </button>
          <button type="button" onClick={() => onNavigate('cards')} className={link}>
            Cards
          </button>
          <button type="button" onClick={() => onNavigate('services')} className={link}>
            Services
          </button>
          <button type="button" onClick={() => onNavigate('send')} className={link}>
            Send Money
          </button>
          <span aria-hidden className="h-4 w-px bg-border" />
          {fundraisersLink}
          {infoLinks}
        </div>
      </div>
    </footer>
  );
};
