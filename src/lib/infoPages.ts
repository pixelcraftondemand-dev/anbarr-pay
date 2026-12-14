/** The public information pages: anbarrpay.com/help, /terms and /privacy. */
export type InfoPageId = 'help' | 'terms' | 'privacy';

const PATHS: Record<InfoPageId, string> = { help: '/help', terms: '/terms', privacy: '/privacy' };

export const INFO_PAGE_TITLES: Record<InfoPageId, string> = {
  help: 'Help',
  terms: 'Terms of Service',
  privacy: 'Privacy Policy',
};

export const INFO_PAGES = Object.keys(PATHS) as InfoPageId[];

export const SITE_ORIGIN = 'https://anbarrpay.com';

/** What search engines and link previews show for each public page. */
export interface PageMeta {
  path: string;
  title: string;
  description: string;
}

export const HOME_META: PageMeta = {
  path: '/',
  title: 'Anbarr Pay | Send Leones and cash out to mobile money',
  description:
    'Pay anyone on Anbarr Pay for free, and move money to Orange Money or Afrimoney when you need cash. Sign in or create your account.',
};

export const INFO_PAGE_META: Record<InfoPageId, PageMeta> = {
  help: {
    path: PATHS.help,
    title: 'Help | Anbarr Pay',
    description: 'Answers to common questions about Anbarr Pay, and how to reach us.',
  },
  terms: {
    path: PATHS.terms,
    title: 'Terms of Service | Anbarr Pay',
    description:
      'The agreement between you and Anbarr Pay: your account, limits and ID checks, adding and cashing out money, and complaints. Short and clear.',
  },
  privacy: {
    path: PATHS.privacy,
    title: 'Privacy Policy | Anbarr Pay',
    description:
      'What Anbarr Pay collects when you use it, why, who it is shared with and the choices you have. We do not sell your information.',
  },
};

export const pageUrl = (path: string) => `${SITE_ORIGIN}${path}`;

/** Which page an address shows, if any. */
export function infoPageFor(pathname: string): InfoPageId | null {
  const path = pathname.replace(/\/+$/, '').toLowerCase();
  return INFO_PAGES.find((id) => PATHS[id] === path) ?? null;
}

export const infoPagePath = (id: InfoPageId) => PATHS[id];
