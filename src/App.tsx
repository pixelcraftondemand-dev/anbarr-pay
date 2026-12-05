import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Navbar } from './components/Navbar';
import { BottomNav } from './components/BottomNav';
import { Footer } from './components/Footer';
import { OfflineIndicator } from './components/OfflineIndicator';
import { LockScreen, LockScreenUser } from './components/lock/LockScreen';
import { AuthEntryScreen } from './components/screens/AuthEntryScreen';
import {
  APP_LOCK_CONFIG,
  BACKGROUND_LOCK_MS,
  BackgroundLockOption,
} from './config/appLockConfig';
import { api, setAuthToken } from './lib/api';
import {
  clearRememberedProfile,
  loadBackgroundLockSetting,
  loadRememberedProfile,
  RememberedUserProfile,
  saveBackgroundLockSetting,
  saveRememberedProfile,
} from './lib/pinCrypto';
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
const GatewayCheckoutScreen = lazy(() =>
  import('./components/screens/GatewayCheckoutScreen').then((m) => ({
    default: m.GatewayCheckoutScreen,
  })),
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

export default function App() {
  const [currentScreen, setCurrentScreen] = useState<ScreenId>('overview');
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [rememberedProfile, setRememberedProfile] = useState<RememberedUserProfile | null>(() =>
    loadRememberedProfile(),
  );
  const [pendingPinUser, setPendingPinUser] = useState<LockScreenUser | null>(null);
  const [isLocked, setIsLocked] = useState(false);
  const [securityOnboardingActive, setSecurityOnboardingActive] = useState(false);
  const [backgroundLockOption, setBackgroundLockOption] = useState<BackgroundLockOption>(() =>
    loadBackgroundLockSetting(),
  );
  const [isBackgroundHidden, setIsBackgroundHidden] = useState(false);
  const [selectedTx, setSelectedTx] = useState<LedgerTransaction | null>(null);
  const [pendingPayCode, setPendingPayCode] = useState<string | null>(null);
  const [isGatewayMode, setIsGatewayMode] = useState(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('mode') === 'gateway';
  });
  const [toast, setToast] = useState<ToastState | null>(null);
  const hiddenAtRef = useRef<number | null>(null);

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window === 'undefined') return 'light';
    try {
      const saved = localStorage.getItem('anbarr_theme_v1');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // ignore storage errors
    }
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('anbarr_theme_v1', theme);
    } catch {
      // ignore storage errors
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#0B0F14' : '#1C2A6E');
    }
  }, [theme]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setIsGatewayMode(params.get('mode') === 'gateway');
    const payCode = params.get('pay');
    if (payCode) {
      setPendingPayCode(payCode);
      setCurrentScreen('services');
    }
  }, []);

  useEffect(() => {
    if (snapshot || rememberedProfile) return;
    try {
      const legacyId = localStorage.getItem('anbarr_last_identifier')?.trim();
      if (!legacyId) return;
      api
        .getUnlockProfile(legacyId)
        .then((res) => {
          if (res.found && res.profile) {
            setRememberedProfile(res.profile);
            saveRememberedProfile(res.profile);
          }
        })
        .catch(() => {
          // ignore network errors on boot
        });
    } catch {
      // ignore storage errors
    }
  }, [snapshot, rememberedProfile]);

  const syncRememberedUser = (snap: WorkspaceSnapshot) => {
    if (!snap.user.hasPin) return;
    const profile: RememberedUserProfile = {
      id: snap.user.id,
      name: snap.user.name,
      handle: snap.user.handle,
      phone: snap.user.phone || undefined,
      biometricsEnabled: snap.user.biometricsEnabled,
    };
    setRememberedProfile(profile);
    saveRememberedProfile(profile);
  };

  const handleChangeBackgroundLockOption = (next: BackgroundLockOption) => {
    setBackgroundLockOption(next);
    saveBackgroundLockSetting(next);
  };

  // Auto-lock on background visibility timeout or 5-minute inactivity; mask balances immediately when hidden
  useEffect(() => {
    if (!snapshot || isLocked || securityOnboardingActive || !snapshot.user.hasPin) {
      setIsBackgroundHidden(false);
      return;
    }

    const bgDelayMs = BACKGROUND_LOCK_MS[backgroundLockOption];

    let idleTimer = window.setTimeout(() => {
      setIsLocked(true);
    }, APP_LOCK_CONFIG.inactivityTimeoutMs);

    const resetIdleTimer = () => {
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => {
        setIsLocked(true);
      }, APP_LOCK_CONFIG.inactivityTimeoutMs);
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        setIsBackgroundHidden(true);
        if (bgDelayMs === 0) {
          setIsLocked(true);
        } else {
          hiddenAtRef.current = Date.now();
        }
      } else if (document.visibilityState === 'visible') {
        setIsBackgroundHidden(false);
        if (hiddenAtRef.current && Date.now() - hiddenAtRef.current >= bgDelayMs) {
          setIsLocked(true);
        }
        hiddenAtRef.current = null;
        resetIdleTimer();
      }
    };

    const handleWindowBlur = () => {
      setIsBackgroundHidden(true);
    };

    const handleWindowFocus = () => {
      if (document.visibilityState === 'visible') {
        setIsBackgroundHidden(false);
      }
    };

    const events: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'scroll'];
    events.forEach((ev) => window.addEventListener(ev, resetIdleTimer, { passive: true }));
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('focus', handleWindowFocus);

    return () => {
      window.clearTimeout(idleTimer);
      events.forEach((ev) => window.removeEventListener(ev, resetIdleTimer));
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('focus', handleWindowFocus);
    };
  }, [snapshot, isLocked, securityOnboardingActive, backgroundLockOption]);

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
    setPendingPinUser(null);
    setIsLocked(false);
    if (!nextSnapshot.user.hasPin) {
      setSecurityOnboardingActive(true);
    } else {
      syncRememberedUser(nextSnapshot);
      setSecurityOnboardingActive(false);
      showToast(`Signed in as ${nextSnapshot.user.handle}`);
    }
  };

  const handleUnlockSuccess = (nextSnapshot?: WorkspaceSnapshot) => {
    if (nextSnapshot) {
      setSnapshot(nextSnapshot);
      syncRememberedUser(nextSnapshot);
    }
    setPendingPinUser(null);
    setIsLocked(false);
    setIsBackgroundHidden(false);
  };

  const handleSecurityComplete = (nextSnapshot: WorkspaceSnapshot) => {
    setSnapshot(nextSnapshot);
    syncRememberedUser(nextSnapshot);
    setPendingPinUser(null);
    setSecurityOnboardingActive(false);
    setIsLocked(false);
    showToast('PIN saved');
  };

  const handleSnapshotUpdate = (nextSnapshot: WorkspaceSnapshot, msg?: string) => {
    setSnapshot(nextSnapshot);
    syncRememberedUser(nextSnapshot);
    if (msg) showToast(msg);
  };

  const handleLockWallet = () => {
    setIsLocked(true);
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore logout error
    }
    setAuthToken(null);
    clearRememberedProfile();
    setRememberedProfile(null);
    setPendingPinUser(null);
    setSnapshot(null);
    setIsLocked(false);
    setSecurityOnboardingActive(false);
    setSelectedTx(null);
    handleNavigate('overview');
  };

  const clearPayCode = () => {
    setPendingPayCode(null);
    const url = new URL(window.location.href);
    url.searchParams.delete('pay');
    window.history.replaceState({}, '', url.toString());
  };

  if (isGatewayMode) {
    return (
      <Suspense fallback={<ScreenFallback />}>
        <GatewayCheckoutScreen />
      </Suspense>
    );
  }

  // First-time PIN setup, returning-user cold open, or locked session: dashboard is not mounted in DOM.
  if (snapshot && (isLocked || !snapshot.user.hasPin || securityOnboardingActive)) {
    const mode =
      !snapshot.user.hasPin || securityOnboardingActive ? 'setup-create' : 'unlock';

    return (
      <LockScreen
        user={snapshot.user}
        initialMode={mode}
        hasActiveSession
        onUnlockSuccess={handleUnlockSuccess}
        onSetupSuccess={handleSecurityComplete}
        onRequireFullLogin={handleLogout}
      />
    );
  }

  if (!snapshot && (rememberedProfile || pendingPinUser)) {
    const lockTarget = rememberedProfile ?? pendingPinUser!;
    return (
      <LockScreen
        user={lockTarget}
        initialMode="unlock"
        hasActiveSession={false}
        onUnlockSuccess={handleUnlockSuccess}
        onSetupSuccess={handleSecurityComplete}
        onRequireFullLogin={handleLogout}
      />
    );
  }

  if (!snapshot) {
    return (
      <div className="min-h-screen flex flex-col bg-surface text-ink antialiased transition-colors">
        <OfflineIndicator />
        <AuthEntryScreen
          theme={theme}
          onToggleTheme={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
          pendingPayCode={pendingPayCode}
          lockedUser={null}
          onboardingUser={null}
          onAuthSuccess={handleAuthSuccess}
          onUnlockSuccess={handleUnlockSuccess}
          onSecurityComplete={handleSecurityComplete}
          onSwitchAccount={handleLogout}
          onStartPinUnlock={(profile) => {
            setRememberedProfile(profile);
            saveRememberedProfile(profile);
            setPendingPinUser(profile);
          }}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-surface text-ink antialiased transition-colors">
      <OfflineIndicator />

      {/* App switcher privacy shield when window loses focus or tab hides */}
      {isBackgroundHidden && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-50 bg-surface/95 backdrop-blur-xl flex items-center justify-center"
        >
          <div className="w-12 h-12 rounded-2xl bg-primary flex items-center justify-center">
            <img src="/icon.svg" alt="" className="w-7 h-7" />
          </div>
        </div>
      )}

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
                backgroundLockOption={backgroundLockOption}
                isAppSwitcherHidden={isBackgroundHidden}
                onChangeBackgroundLockOption={handleChangeBackgroundLockOption}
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
