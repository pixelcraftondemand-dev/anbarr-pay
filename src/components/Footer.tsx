import React from 'react';
import { FOOTER_PAGES, INFO_PAGE_TITLES, infoPagePath, type InfoPageId } from '../lib/infoPages';

/** Wide screens only: on phones these pages are under Account. */
export const Footer: React.FC<{ onOpenInfo: (page: InfoPageId) => void }> = ({ onOpenInfo }) => (
  <footer className="no-print hidden md:block border-t border-border mt-10">
    <div className="mx-auto flex max-w-5xl items-center justify-between gap-6 px-6 py-6 text-[15px] text-ink-muted">
      <p>© {new Date().getFullYear()} Anbarr Pay</p>
      <nav aria-label="Help and policies" className="flex gap-6">
        <a href="/fundraisers" className="hover:text-ink">
          Fundraisers
        </a>
        {FOOTER_PAGES.map((id) => (
          <a
            key={id}
            href={infoPagePath(id)}
            onClick={(event) => {
              event.preventDefault();
              onOpenInfo(id);
            }}
            className="hover:text-ink"
          >
            {INFO_PAGE_TITLES[id]}
          </a>
        ))}
      </nav>
    </div>
  </footer>
);
