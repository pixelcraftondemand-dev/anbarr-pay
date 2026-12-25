import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'path';
import {defineConfig, type Plugin} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';
import {INFO_PAGE_META, pageUrl, type PageMeta} from './src/lib/infoPages.ts';

/**
 * Preloads the font files the sign-in screen draws with (Latin text, every weight), so the
 * words do not wait for the stylesheet to be parsed before their font starts downloading.
 */
function preloadFonts(): Plugin {
  const wanted = [/atkinson-hyperlegible-next-latin-wght-normal.*\.woff2$/, /lexend-latin-wght-normal.*\.woff2$/];
  return {
    name: 'anbarr-preload-fonts',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const files = Object.keys(ctx.bundle ?? {});
        return wanted
          .map((pattern) => files.find((name) => pattern.test(name)))
          .filter((name): name is string => Boolean(name))
          .map((name) => ({
            tag: 'link',
            attrs: { rel: 'preload', href: `/${name}`, as: 'font', type: 'font/woff2', crossorigin: '' },
            injectTo: 'head' as const,
          }));
      },
    },
  };
}

const escapeAttr = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** index.html with one page's title, description and address in place of the sign-in page's. */
export function withPageMeta(html: string, page: PageMeta): string {
  const title = escapeAttr(page.title);
  const description = escapeAttr(page.description);
  const url = escapeAttr(pageUrl(page.path));
  const tags: Array<[RegExp, string]> = [
    [/<title>[\s\S]*?<\/title>/i, `<title>${title}</title>`],
    [/<meta\s+name="description"[^>]*>/i, `<meta name="description" content="${description}" />`],
    [/<meta\s+property="og:title"[^>]*>/i, `<meta property="og:title" content="${title}" />`],
    [/<meta\s+property="og:description"[^>]*>/i, `<meta property="og:description" content="${description}" />`],
    [/<meta\s+property="og:url"[^>]*>/i, `<meta property="og:url" content="${url}" />`],
    [/<meta\s+name="twitter:title"[^>]*>/i, `<meta name="twitter:title" content="${title}" />`],
    [/<meta\s+name="twitter:description"[^>]*>/i, `<meta name="twitter:description" content="${description}" />`],
    [/<link\s+rel="canonical"[^>]*>/i, `<link rel="canonical" href="${url}" />`],
  ];
  return tags.reduce((out, [pattern, tag]) => {
    if (!pattern.test(out)) throw new Error(`index.html has no tag matching ${pattern}`);
    return out.replace(pattern, tag);
  }, html);
}

/**
 * Writes help.html, terms.html, privacy.html and delete-account.html next to index.html, each the same app with
 * that page's title, description and canonical address, so search engines and link previews
 * read the right page without running JavaScript. vercel.json serves each at its address.
 */
function infoPageCopies(): Plugin {
  let outDir = 'dist';
  return {
    name: 'anbarr-info-page-copies',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    writeBundle() {
      const indexFile = path.join(outDir, 'index.html');
      if (!fs.existsSync(indexFile)) return;
      const html = fs.readFileSync(indexFile, 'utf8');
      for (const [name, page] of Object.entries(INFO_PAGE_META)) {
        fs.writeFileSync(path.join(outDir, `${name}.html`), withPageMeta(html, page));
      }
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      preloadFonts(),
      infoPageCopies(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['icon.svg', 'apple-touch-icon.png', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png'],
        manifest: {
          id: '/',
          name: 'Anbarr Pay',
          short_name: 'Anbarr Pay',
          description: 'Pay anyone on Anbarr Pay for free, and move money to Orange Money or Afrimoney.',
          theme_color: '#0E6E6B',
          background_color: '#0B1A1B',
          display: 'standalone',
          orientation: 'portrait-primary',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          skipWaiting: true,
          clientsClaim: true,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          // Customers' phones should not download the admin screen, the share picture, or the
          // font files for letters the app rarely shows (they still load if a page needs one).
          globIgnores: [
            '**/AdminConsole-*.js',
            'og-image.png',
            '**/*-{cyrillic,cyrillic-ext,greek,greek-ext,vietnamese,latin-ext}-wght-*.woff2',
          ],
          navigateFallbackDenylist: [/^\/api\//, /^\/__\//, /^\/embed\//],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
      ...(process.env.DISABLE_HMR === 'true'
        ? [
            {
              name: 'disable-hmr-websocket',
              enforce: 'post' as const,
              transform(code: string, id: string) {
                if (id.includes('vite/dist/client/')) {
                  const startMarker = 'const transport = normalizeModuleRunnerTransport(';
                  const endMarker = 'let willUnload = false;';
                  const startIdx = code.indexOf(startMarker);
                  const endIdx = code.indexOf(endMarker);
                  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
                    const noopTransport =
                      'const transport = normalizeModuleRunnerTransport({ connect() {}, disconnect() {}, send() {} });\n';
                    return (
                      code.slice(0, startIdx) +
                      noopTransport +
                      code
                        .slice(endIdx)
                        .replace(
                          'setupForwardConsoleHandler(transport, forwardConsole);',
                          '/* Forward console disabled */',
                        )
                    );
                  }
                }
              },
            },
          ]
        : []),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      ws: process.env.DISABLE_HMR === 'true' ? (false as const) : undefined,
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});

