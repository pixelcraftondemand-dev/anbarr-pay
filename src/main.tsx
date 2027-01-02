import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { fitPhoneApp } from './lib/nativeApp';
// Served from this site; vite.config.ts preloads the two the sign-in screen needs first.
import '@fontsource-variable/lexend/wght.css';
import '@fontsource-variable/atkinson-hyperlegible-next/wght.css';
import './index.css';

// A checkout shown inside a shop's page loads nothing else of the app and installs no offline
// worker, so it always comes fresh from the server with its own frame rules.
const embedMatch = typeof window === 'undefined' ? null : /^\/embed\/checkout\/([A-Za-z0-9_-]{4,48})\/?$/.exec(window.location.pathname);
const embedSessionId = embedMatch ? embedMatch[1].toUpperCase() : null;
const EmbeddedCheckoutScreen = lazy(() =>
  import('./components/screens/EmbeddedCheckoutScreen.tsx').then((m) => ({ default: m.EmbeddedCheckoutScreen })),
);

if (embedSessionId) {
  // The frame can be taller than what is in it for a moment: one colour all the way down.
  document.body.style.backgroundColor = 'var(--color-surface-card)';
} else if (import.meta.env.PROD) {
  registerSW({ immediate: true });
} else if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .getRegistrations()
    .then(async (registrations) => {
      if (registrations.length === 0) return;
      await Promise.all(registrations.map((registration) => registration.unregister()));
      if ('caches' in window) {
        const cacheKeys = await caches.keys();
        await Promise.all(cacheKeys.map((key) => caches.delete(key)));
      }
      if (!sessionStorage.getItem('anbarr_dev_sw_cleaned')) {
        sessionStorage.setItem('anbarr_dev_sw_cleaned', '1');
        window.location.reload();
      }
    })
    .catch(() => {
      // Ignore service worker cleanup errors in restricted preview frames
    });
}

fitPhoneApp();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {embedSessionId ? (
      <Suspense fallback={null}>
        <EmbeddedCheckoutScreen sessionId={embedSessionId} />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
);
