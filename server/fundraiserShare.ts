import fs from 'node:fs';
import path from 'node:path';
import type { StoredFundraiser } from './db.ts';
import { isPublic, photoPath } from './fundraisers.ts';

/**
 * The page at /f/:id is the web app, but link previews (WhatsApp, Facebook, X) and search
 * engines read only the HTML. So the app's index.html is sent with this fundraiser's title,
 * description and photo in its <head>.
 */

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const money = (n: number) => `SLE ${Math.round(n).toLocaleString('en-US')}`;

export function fundraiserMeta(f: StoredFundraiser, origin: string) {
  const story = f.story.replace(/\s+/g, ' ').trim();
  const progress = `${money(f.raisedAmount)} raised of ${money(f.goalAmount)}`;
  const snippet = story.length > 150 ? `${story.slice(0, 147).trimEnd()}…` : story;
  const photo = photoPath(f);
  return {
    title: `${f.title} | Fundraiser on Anbarr Pay`,
    description: `${progress}. ${snippet}`.slice(0, 300),
    url: `${origin}/f/${f.id}`,
    image: photo ? `${origin}${photo}` : `${origin}/og-image.png`,
    imageAlt: f.title,
    hasPhoto: Boolean(photo),
  };
}

function setTag(html: string, pattern: RegExp, replacement: string): string {
  return pattern.test(html) ? html.replace(pattern, replacement) : html.replace('</head>', `    ${replacement}\n  </head>`);
}

/** index.html with the fundraiser's head tags, or with noindex when it cannot be shown. */
export function renderFundraiserHtml(template: string, f: StoredFundraiser | null, origin: string): string {
  let html = template;
  if (!f || !isPublic(f)) {
    html = html.replace(/<title>[^<]*<\/title>/, '<title>Fundraiser not found | Anbarr Pay</title>');
    return setTag(html, /<meta name="robots"[^>]*>/, '<meta name="robots" content="noindex" />');
  }
  const meta = fundraiserMeta(f, origin);
  const t = escapeHtml(meta.title);
  const d = escapeHtml(meta.description);
  const u = escapeHtml(meta.url);
  const img = escapeHtml(meta.image);
  const alt = escapeHtml(meta.imageAlt);
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${t}</title>`);
  html = setTag(html, /<meta name="description"[^>]*>/, `<meta name="description" content="${d}" />`);
  html = setTag(html, /<link rel="canonical"[^>]*>/, `<link rel="canonical" href="${u}" />`);
  html = setTag(html, /<meta property="og:type"[^>]*>/, '<meta property="og:type" content="article" />');
  html = setTag(html, /<meta property="og:title"[^>]*>/, `<meta property="og:title" content="${t}" />`);
  html = setTag(html, /<meta property="og:description"[^>]*>/, `<meta property="og:description" content="${d}" />`);
  html = setTag(html, /<meta property="og:url"[^>]*>/, `<meta property="og:url" content="${u}" />`);
  html = setTag(html, /<meta property="og:image" [^>]*>/, `<meta property="og:image" content="${img}" />`);
  html = setTag(html, /<meta property="og:image:alt"[^>]*>/, `<meta property="og:image:alt" content="${alt}" />`);
  if (meta.hasPhoto) {
    // The photo's size is the organiser's, not the default card's.
    html = html.replace(/\s*<meta property="og:image:width"[^>]*>/, '').replace(/\s*<meta property="og:image:height"[^>]*>/, '');
  }
  html = setTag(html, /<meta name="twitter:title"[^>]*>/, `<meta name="twitter:title" content="${t}" />`);
  html = setTag(html, /<meta name="twitter:description"[^>]*>/, `<meta name="twitter:description" content="${d}" />`);
  html = setTag(html, /<meta name="twitter:image" [^>]*>/, `<meta name="twitter:image" content="${img}" />`);
  html = setTag(html, /<meta name="twitter:image:alt"[^>]*>/, `<meta name="twitter:image:alt" content="${alt}" />`);
  // Left out of the public list by its organiser: the link works, but search engines should not list it either.
  if (f.listed === false) html = setTag(html, /<meta name="robots"[^>]*>/, '<meta name="robots" content="noindex" />');
  // The home page's structured data describes the site, not this fundraiser.
  return html.replace(/\s*<script type="application\/ld\+json">[\s\S]*?<\/script>/, '');
}

let cachedTemplate: string | null = null;

/** The built index.html: from dist/ when the files are here, else from the site itself. */
export async function loadIndexTemplate(origin: string): Promise<string | null> {
  if (cachedTemplate) return cachedTemplate;
  try {
    cachedTemplate = fs.readFileSync(path.resolve(process.cwd(), 'dist', 'index.html'), 'utf8');
    return cachedTemplate;
  } catch {
    // not built here (a serverless bundle): ask the site for it
  }
  try {
    const res = await fetch(`${origin}/index.html`, { signal: AbortSignal.timeout(4000) });
    if (res.ok) {
      const html = await res.text();
      if (html.includes('<div id="root"')) cachedTemplate = html;
      return cachedTemplate;
    }
  } catch {
    // fall through
  }
  return null;
}
