/** The public information pages: anbarrpay.com/help, /terms and /privacy. */
export type InfoPageId = 'help' | 'terms' | 'privacy';

const PATHS: Record<InfoPageId, string> = { help: '/help', terms: '/terms', privacy: '/privacy' };

export const INFO_PAGE_TITLES: Record<InfoPageId, string> = {
  help: 'Help',
  terms: 'Terms of Service',
  privacy: 'Privacy Policy',
};

export const INFO_PAGES = Object.keys(PATHS) as InfoPageId[];

/** Which page an address shows, if any. */
export function infoPageFor(pathname: string): InfoPageId | null {
  const path = pathname.replace(/\/+$/, '').toLowerCase();
  return INFO_PAGES.find((id) => PATHS[id] === path) ?? null;
}

export const infoPagePath = (id: InfoPageId) => PATHS[id];
