import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Navbar } from './components/Navbar';
import { BottomNav } from './components/BottomNav';
import { Footer } from './components/Footer';
import { OfflineIndicator } from './components/OfflineIndicator';
import { AuthEntryScreen } from './components/screens/AuthEntryScreen';
import { api, setAuthToken } from './lib/api';
import { LedgerTransaction, ScreenId, WorkspaceSnapshot } from './types';

const OverviewScreen = lazy(() =>
  import('./components/screens/OverviewScreen').then((m) => ({ default: m.OverviewScreen })),
);
const ServicesScreen = lazy(() =>
  import('./components/screens/ServicesScreen').then((m) => ({ default: m.ServicesScreen })),
);
const SendPaymentScreen = lazy(() =>
  import('./components/screens/SendPaymentScreen').then((m) => ({ default: m.SendPaymentScreen })),
);
const CardsScreen = lazy(() =>
  import('./components/screens/CardsScreen').then((m) => ({ default: m.CardsScreen })),
);
const ReceiptScreen = lazy(() =>
  import('./components/screens/ReceiptScreen').then((m) => ({ default: m.ReceiptScreen })),
);

const ScreenFallback: React.FC = () => (
  <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-6 space-y-5">
    <div className="h-44 rounded-3xl bg-surface-muted animate-pulse" />
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <div className="lg:col-span-7 h-52 rounded-2xl bg-surface-card border border-border animate-pulse" />
      <div className="lg:col-span-5 h-52 rounded-2xl bg-surface-card border border-border animate-pulse" />
    </div>
  </div>
);

interface ToastState {
  id: number;
  message: string;
}

const IDLE_LOCK_MS = 5 * 60 * 1000;
const HIDDEN_LOCK_MS = 2 * 60 * 1000;

export default function App() {
  const [currentScreen, setCurrentScreen] = useState<ScreenId>('overview');
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [isLocked, setIsLocked] = useState(false);
  const [securityOnboardingActive, setSecurityOnboardingActive] = useState(false);
  const [selectedTx, setSelectedTx] = useState<LedgerTransaction | null>(null);
  const [pendingPayCode, setPendingPayCode] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const hiddenAtRef = useRef<number | null>(null);

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
    return 'light';
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#0A0D18' : '#1C2A6E');
    }
  }, [theme]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const payCode = params.get('pay');
    if (payCode) {
      setPendingPayCode(payCode);
      setCurrentScreen('services');
    }
  }, []);

  // Auto-lock after 5 minutes of inactivity or 2 minutes backgrounded while authenticated
  useEffect(() => {
    if (!snapshot || isLocked || securityOnboardingActive || !snapshot.user.hasPin) {
      return;
    }

    let idleTimer = window.setTimeout(() => {
      setIsLocked(true);
    }, IDLE_LOCK_MS);

    const resetIdleTimer = () => {
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => {
        setIsLocked(true);
      }, IDLE_LOCK_MS);
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
      } else if (document.visibilityState === 'visible') {
        if (hiddenAtRef.current && Date.now() - hiddenAtRef.current >= HIDDEN_LOCK_MS) {
          setIsLocked(true);
        }
        hiddenAtRef.current = null;
        resetIdleTimer();
      }
    };

    const events: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'scroll'];
    events.forEach((ev) => window.addEventListener(ev, resetIdleTimer, { passive: true }));
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearTimeout(idleTimer);
      events.forEach((ev) => window.removeEventListener(ev, resetIdleTimer));
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [snapshot, isLocked, securityOnboardingActive]);

  const showToast = (message: string) => {
    const id = Date.now();
    setToast({ id, message });
    setTimeout(() => {
      setToast((prev) => (prev?.id === id ? null : prev));
    }, 3000);
  };

  const handleNavigate = (screen: ScreenId) => {
    window.scrollTo({ top: 0, behavior: 'instant' });
    setCurrentScreen(screen);
  };

  const handleAuthSuccess = (nextSnapshot: WorkspaceSnapshot) => {
    setSnapshot(nextSnapshot);
    setIsLocked(false);
    if (!nextSnapshot.user.hasPin) {
      setSecurityOnboardingActive(true);
    } else {
      setSecurityOnboardingActive(false);
      showToast(`Signed in as ${nextSnapshot.user.handle}`);
    }
  };

  const handleUnlockSuccess = (nextSnapshot: WorkspaceSnapshot) => {
    setSnapshot(nextSnapshot);
    setIsLocked(false);
    showToast('Wallet unlocked');
  };

  const handleSecurityComplete = (nextSnapshot: WorkspaceSnapshot) => {
    setSnapshot(nextSnapshot);
    setSecurityOnboardingActive(false);
    setIsLocked(false);
    showToast('Wallet secured & unlocked');
  };

  const handleSnapshotUpdate = (nextSnapshot: WorkspaceSnapshot, msg?: string) => {
    setSnapshot(nextSnapshot);
    if (msg) showToast(msg);
  };

  const handleLockWallet = () => {
    setIsLocked(true);
    showToast('Wallet locked');
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore logout error
    }
    setAuthToken(null);
    setSnapshot(null);
    setIsLocked(false);
    setSecurityOnboardingActive(false);
    setSelectedTx(null);
    handleNavigate('overview');
    showToast('Signed out');
  };

  const clearPayCode = () => {
    setPendingPayCode(null);
    const url = new URL(window.location.href);
    url.searchParams.delete('pay');
    window.history.replaceState({}, '', url.toString());
  };

  const showPrecedingAuth =
    !snapshot || isLocked || !snapshot.user.hasPin || securityOnboardingActive;

  return (
    <div className="min-h-screen flex flex-col bg-surface text-ink antialiased transition-colors">
      <OfflineIndicator />

      {showPrecedingAuth ? (
        <AuthEntryScreen
          theme={theme}
          onToggleTheme={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
          pendingPayCode={pendingPayCode}
          lockedUser={snapshot && isLocked && snapshot.user.hasPin ? snapshot.user : null}
          onboardingUser={
            snapshot && (!snapshot.user.hasPin || securityOnboardingActive) ? snapshot.user : null
          }
          onAuthSuccess={handleAuthSuccess}
          onUnlockSuccess={handleUnlockSuccess}
          onSecurityComplete={handleSecurityComplete}
          onSwitchAccount={handleLogout}
        />
      ) : (
        <div className="min-h-screen flex flex-col pb-20 md:pb-0">
          <Navbar
            currentScreen={currentScreen}
            isAuthenticated={Boolean(snapshot)}
            theme={theme}
            onToggleTheme={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
            onNavigate={handleNavigate}
            onPrimaryCta={() => handleNavigate('send')}
          />

          <main className="flex-1">
            <Suspense fallback={<ScreenFallback />}>
              {currentScreen === 'overview' && (
                <OverviewScreen
                  snapshot={snapshot}
                  theme={theme}
                  onToggleTheme={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
                  onAuthSuccess={handleAuthSuccess}
                  onSnapshotUpdate={handleSnapshotUpdate}
                  onLockWallet={handleLockWallet}
                  onLogout={handleLogout}
                  onNavigate={handleNavigate}
                  onSelectTransaction={(tx) => setSelectedTx(tx)}
                />
              )}

              {currentScreen === 'services' && (
                <ServicesScreen
                  snapshot={snapshot}
                  pendingPayCode={pendingPayCode}
                  onClearPayCode={clearPayCode}
                  onAuthSuccess={handleAuthSuccess}
                  onSnapshotUpdate={handleSnapshotUpdate}
                  onNavigate={handleNavigate}
                  onSelectTransaction={(tx) => setSelectedTx(tx)}
                />
              )}

              {currentScreen === 'send' && (
                <SendPaymentScreen
                  snapshot={snapshot}
                  onAuthSuccess={handleAuthSuccess}
                  onSnapshotUpdate={handleSnapshotUpdate}
                  onNavigate={handleNavigate}
                  onSelectTransaction={(tx) => setSelectedTx(tx)}
                />
              )}

              {currentScreen === 'cards' && (
                <CardsScreen
                  snapshot={snapshot}
                  onAuthSuccess={handleAuthSuccess}
                  onSnapshotUpdate={handleSnapshotUpdate}
                />
              )}

              {currentScreen === 'receipt' && (
                <ReceiptScreen
                  transaction={selectedTx}
                  accountName={snapshot.user.name}
                  accountHandle={snapshot.user.handle}
                  onNavigate={handleNavigate}
                />
              )}
            </Suspense>
          </main>

          <Footer onNavigate={handleNavigate} />
          <BottomNav currentScreen={currentScreen} onNavigate={handleNavigate} />
        </div>
      )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="no-print fixed bottom-22 md:bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-full bg-ink text-surface text-xs font-semibold shadow-xl whitespace-nowrap"
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
