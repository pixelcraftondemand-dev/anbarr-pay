import React from 'react';
import { shareSheet } from '../lib/nativeApp';
import { CopyButton } from './ui';

/** WhatsApp first: that is where people here pass a link on. */
export const ShareLink: React.FC<{ title: string; text: string; url: string }> = ({ title, text, url }) => {
  const share = shareSheet();
  return (
    <div className="flex items-center gap-2">
      <WhatsAppLink text={`${text} ${url}`} className="flex-1">
        WhatsApp
      </WhatsAppLink>
      {share && (
        <button
          type="button"
          onClick={() => void share({ title, text, url }).catch(() => {})}
          className="min-h-12 rounded-full border border-border-strong bg-surface-card px-5 text-base font-semibold text-ink hover:bg-surface-muted cursor-pointer"
        >
          Share
        </button>
      )}
      <CopyButton text={url} what="link" />
    </div>
  );
};

/** Opens WhatsApp with these words, to send to anybody. */
export const WhatsAppLink: React.FC<{ text: string; className?: string; children: React.ReactNode }> = ({ text, className = '', children }) => (
  <a
    href={`https://wa.me/?text=${encodeURIComponent(text)}`}
    target="_blank"
    rel="noopener noreferrer"
    className={`inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-[#1a7a42] px-4 text-base font-semibold text-white hover:bg-[#166638] ${className}`}
  >
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="currentColor">
      <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3a.5.5 0 0 0 0-.4l-.8-1.9c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.1 5.1 0 0 0 1.1 2.7 11.6 11.6 0 0 0 4.4 3.9c1.6.7 2.3.8 3.1.6a2.7 2.7 0 0 0 1.8-1.2 2.2 2.2 0 0 0 .1-1.3c0-.1-.2-.2-.5-.3Z" />
    </svg>
    {children}
  </a>
);
