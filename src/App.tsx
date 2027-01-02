import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Navbar } from './components/Navbar';
import { BottomNav } from './components/BottomNav';
import { Footer } from './components/Footer';
import { OfflineIndicator } from './components/OfflineIndicator';
import { ScreenErrorBoundary } from './components/ScreenErrorBoundary';
import { LockScreen } from './components/lock/LockScreen';
import { ShopApprovalSheet, shopRequestId } from './components/ShopApprovalSheet';
import { WalletLinkSheet } from './components/WalletLinkSheet';
import { AuthEntryScreen } from './components/screens/AuthEntryScreen';
import {
  APP_LOCK_CONFIG,
  BACKGROUND_LOCK_MS,
  BackgroundLockOption,
} from './config/appLockConfig';
import { checkPinWithServer } from './hooks/useAppLock';
import { useLiveWallet } from './hooks/useLiveWallet';
import { api, ApiError, setAuthToken } from './lib/api';
import { onBackButton, useBackSteps } from './lib/backButton';
import { fingerprintWindowOpen } from './lib/deviceFingerprint';
import {
  clearLockoutState,
  clearRememberedProfile,
  forgetPin,
  loadBackgroundLockSetting,
  loadRememberedProfile,
  RememberedUserProfile,
  saveBackgroundLockSetting,
  saveRememberedProfile,
} from './lib/pinCrypto';
import { linkIn, placeFor, tabsFor, type Place } from './lib/places';
import type { OpenScreen, ScreenId, ScreenProps, WorkspaceSnapshot } from './types';
import { infoPageFor, infoPagePath, type InfoPageId } from './lib/infoPages';
import { closeTopmost, isNativeApp, tellAppTheme } from './lib/nativeApp';

const loadHome = () => import('./components/screens/HomeScreen');
const HomeScreen = lazy(() => loadHome().then((m) => ({ default: m.HomeScreen })));
const ServicesScreen = lazy(() => import('./components/screens/ServicesScreen').then((m) => ({ default: m.ServicesScreen })));
const AccountScreen = lazy(() => import('./components/screens/AccountScreen').then((m) => ({ default: m.AccountScreen })));
const CardsScreen = lazy(() => import('./components/screens/CardsScreen').then((m) => ({ default: m.CardsScreen })));
const SendScreen = lazy(() => import('./components/screens/SendScreen').then((m) => ({ default: m.SendScreen })));
const ReceiveScreen = lazy(() => import('./components/screens/ReceiveScreen').then((m) => ({ default: m.ReceiveScreen })));
const CashOutScreen = lazy(() => import('./components/screens/CashOutScreen').then((m) => ({ default: m.CashOutScreen })));
const PayRequestScreen = lazy(() => import('./components/screens/PayRequestScreen').then((m) => ({ default: m.PayRequestScreen })));
const PaySafelyScreen = lazy(() => import('./components/screens/PaySafelyScreen').then((m) => ({ default: m.PaySafelyScreen })));
const BillScreen = lazy(() => import('./components/screens/BillScreen').then((m) => ({ default: m.BillScreen })));
const AgentsScreen = lazy(() => import('./components/screens/AgentsScreen').then((m) => ({ default: m.AgentsScreen })));
const FundraisersScreen = lazy(() => import('./components/screens/FundraisersScreen').then((m) => ({ default: m.FundraisersScreen })));
const OsusuHome = lazy(() => import('./components/osusu/OsusuHome').then((m) => ({ default: m.OsusuHome })));
const LoansHome = lazy(() => import('./components/loans/LoansHome').then((m) => ({ default: m.LoansHome })));
const BusinessScreen = lazy(() => import('./components/screens/BusinessScreen').then((m) => ({ default: m.BusinessScreen })));
const ActivityScreen = lazy(() => import('./components/screens/ActivityScreen').then((m) => ({ default: m.ActivityScreen })));
const ReceiptScreen = lazy(() => import('./components/screens/ReceiptScreen').then((m) => ({ default: m.ReceiptScreen })));
const AddMoneyFlow = lazy(() => import('./components/modals/AddMoneyFlow').then((m) => ({ default: m.AddMoneyFlow })));
const AdminConsole = lazy(() => import('./components/screens/AdminConsole').then((m) => ({ default: m.AdminConsole })));
const InfoPage = lazy(() => import('./components/screens/InfoPages').then((m) => ({ default: m.InfoPage })));
const GatewayCheckoutScreen = lazy(() =>
  import('./components/screens/GatewayCheckoutScreen').then((m) => ({
    default: m.GatewayCheckoutScreen,
  })),
);

const PublicFundraiser = lazy(() =>
  import('./components/fundraisers/PublicFundraiser').then((m) => ({ default: m.PublicFundraiser })),
);
const FundraiserDirectory = lazy(() =>
  import('./components/fundraisers/FundraiserDirectory').then((m) => ({ default: m.FundraiserDirectory })),
);

/** anbarrpay.com/fundraisers: the list anybody can search, signed in or not. */
const isFundraiserList = () => window.location.pathname.replace(/\/+$/, '') === '/fundraisers';

/** anbarrpay.com/f/FND-1A2B3C4D → "FND-1A2B3C4D". */
function fundraiserIdInPath(): string | null {
  const match = window.location.pathname.match(/^\/f\/([A-Za-z0-9-]{4,32})\/?$/);
  return match ? match[1].toUpperCase() : null;
}

const HOME = placeFor('overview');

const ScreenFallback: React.FC = () => (
  <div className="mx-auto w-full max-w-lg space-y-5 px-5 pt-8" aria-hidden="true">
    <div className="h-8 w-40 rounded-xl bg-surface-muted motion-safe:animate-pulse" />
    <div className="h-44 rounded-3xl bg-surface-muted motion-safe:animate-pulse" />
    <div className="h-52 rounded-3xl bg-surface-muted motion-safe:animate-pulse" />
  </div>
);

interface ToastState {
  id: number;
  message: string;
}

export default function App() {
  const [link] = useState(() => linkIn(window.location.search));
  /** Home first, then every screen opened from it. The last one is on the screen. */
  const [trail, setTrail] = useState<Place[]>(() => (link.place ? [HOME, link.place] : [HOME]));
  const [addedId, setAddedId] = useState<string | null>(link.added ?? null);
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [rememberedProfile, setRememberedProfile] = useState<RememberedUserProfile | null>(() =>
    loadRememberedProfile(),
  );
  const [isLocked, setIsLocked] = useState(false);
  const [lockNotice, setLockNotice] = useState<string | null>(null);
  const [securityOnboardingActive, setSecurityOnboardingActive] = useState(false);
  const [backgroundLockOption, setBackgroundLockOption] = useState<BackgroundLockOption>(() =>
    loadBackgroundLockSetting(),
  );
  const [isBackgroundHidden, setIsBackgroundHidden] = useState(false);
  const [publicFundraiserId] = useState<string | null>(() => fundraiserIdInPath());
  const [onFundraiserList] = useState(isFundraiserList);
  const [isGatewayMode] = useState(() => new URLSearchParams(window.location.search).get('mode') === 'gateway');
  const [isAdminOpen, setIsAdminOpen] = useState(() => window.location.pathname.replace(/\/+$/, '') === '/admin');
  const [infoPage, setInfoPage] = useState<InfoPageId | null>(() => infoPageFor(window.location.pathname));
  /** Help, Terms or Privacy was opened from inside the app, so Back returns to it. */
  const [infoFromApp, setInfoFromApp] = useState(false);
  /** What somebody wants help with, filled in for them on the Help page. */
  const [helpAbout, setHelpAbout] = useState('');
  const [toast, setToast] = useState<ToastState | null>(null);
  const hiddenAtRef = useRef<number | null>(null);
  const here = trail[trail.length - 1];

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
      metaTheme.setAttribute('content', theme === 'dark' ? '#0B1A1B' : '#0E6E6B');
    }
    tellAppTheme(theme);
  }, [theme]);
  const toggleTheme = () => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));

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

  const hasPin = snapshot?.user.hasPin === true;
  const settingUp = snapshot !== null && (!hasPin || securityOnboardingActive);
  /** The wallet itself is on the screen, not the sign-in or the PIN. */
  const isOpen = snapshot !== null && !isLocked && !settingUp;

  // The home screen is fetched while the PIN is being typed, so it is there when the PIN is right.
  useEffect(() => {
    if (isLocked || (!snapshot && rememberedProfile)) void loadHome().catch(() => {});
  }, [isLocked, snapshot, rememberedProfile]);

  // A link has done its work once the wallet is open: a reload should not open it again.
  useEffect(() => {
    if (isOpen && (link.place || link.added)) window.history.replaceState(window.history.state, '', window.location.pathname);
  }, [isOpen, link]);

  // Locks after 5 minutes without a touch, or some time in the background; hides the balance at once.
  useEffect(() => {
    if (isLocked || securityOnboardingActive || !hasPin) {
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
        hiddenAtRef.current = Date.now();
        // The phone's own fingerprint window is on top: nobody left the app.
        if (fingerprintWindowOpen()) return;
        setIsBackgroundHidden(true);
        if (bgDelayMs === 0) setIsLocked(true);
      } else if (document.visibilityState === 'visible') {
        setIsBackgroundHidden(false);
        const hiddenAt = hiddenAtRef.current;
        hiddenAtRef.current = null;
        const allowed = fingerprintWindowOpen() ? Math.max(bgDelayMs, 60_000) : bgDelayMs;
        if (hiddenAt && Date.now() - hiddenAt >= allowed) setIsLocked(true);
        resetIdleTimer();
      }
    };

    const handleWindowBlur = () => {
      if (!fingerprintWindowOpen()) setIsBackgroundHidden(true);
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
  }, [hasPin, isLocked, securityOnboardingActive, backgroundLockOption]);

  const showToast = (message: string) => {
    const id = Date.now();
    setToast({ id, message });
    // Long enough to read twice: names and amounts take longer than "PIN saved".
    setTimeout(() => {
      setToast((prev) => (prev?.id === id ? null : prev));
    }, Math.max(3000, message.length * 100));
  };

  const move = (next: (trail: Place[]) => Place[]) => {
    window.scrollTo({ top: 0, behavior: 'instant' });
    setTrail(next);
  };
  const openScreen: OpenScreen = (screen, openWith, instead) =>
    move((prev) => (screen === 'overview' ? [HOME] : [...(instead ? prev.slice(0, -1) : prev), placeFor(screen, openWith)]));
  /** From the bar at the bottom: a new start, with only Home before it. */
  const openTab = (screen: ScreenId) => move(() => (screen === 'overview' ? [HOME] : [HOME, placeFor(screen)]));
  const stepBack = () => move((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
  const goHome = () => move(() => [HOME]);

  const handleAuthSuccess = (nextSnapshot: WorkspaceSnapshot) => {
    // Full sign-in proves the owner, so old wrong-PIN counts must not lock them out again.
    clearLockoutState(nextSnapshot.user.id);
    setSnapshot(nextSnapshot);
    setIsLocked(false);
    if (!nextSnapshot.user.hasPin) {
      setSecurityOnboardingActive(true);
    } else {
      syncRememberedUser(nextSnapshot);
      setSecurityOnboardingActive(false);
    }
  };

  const openWallet = () => {
    setIsLocked(false);
    setLockNotice(null);
    setIsBackgroundHidden(false);
  };

  const handleUnlockSuccess = (nextSnapshot: WorkspaceSnapshot) => {
    setSnapshot(nextSnapshot);
    syncRememberedUser(nextSnapshot);
    openWallet();
  };

  /** This phone recognised the PIN, so the wallet opens at once; the server confirms it meanwhile. */
  const handleQuickUnlock = (pin: string) => {
    if (!snapshot) return;
    const { id, handle } = snapshot.user;
    openWallet();
    checkPinWithServer({ handle, pin, hasActiveSession: true }).then(
      (next) => handleSnapshotUpdate(next),
      (err) => {
        // Without internet the last known wallet stays readable; paying needs the server anyway.
        if (!(err instanceof ApiError) || !err.code) return;
        forgetPin(id);
        setLockNotice(err.code === 'wrong_pin' ? 'Your PIN was changed. Enter your new PIN.' : err.message);
        setIsLocked(true);
      },
    );
  };

  const handleSecurityComplete = (nextSnapshot: WorkspaceSnapshot) => {
    setSnapshot(nextSnapshot);
    syncRememberedUser(nextSnapshot);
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

  /** Shops asking for a payment that were answered, or closed to answer later. */
  const [shopsClosed, setShopsClosed] = useState<Record<string, 'later' | 'answered'>>({});
  const live = useLiveWallet({
    snapshot,
    active: !isLocked && !securityOnboardingActive && hasPin,
    expecting: here.screen === 'receive',
    onChange: handleSnapshotUpdate,
    onSignedOut: handleLockWallet,
  });

  const shopAsking = live.approvals.find((shop) => !shopsClosed[shopRequestId(shop)]);
  const shopsForLater = live.approvals.filter((shop) => shopsClosed[shopRequestId(shop)] === 'later');
  /** Shops that want to pay this person, once for each time they ask. */
  const [linksClosed, setLinksClosed] = useState<string[]>([]);
  const linkAsking = live.links.find((one) => !linksClosed.includes(one.id));

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore logout error
    }
    setAuthToken(null);
    clearRememberedProfile();
    setRememberedProfile(null);
    setSnapshot(null);
    setIsLocked(false);
    setLockNotice(null);
    setSecurityOnboardingActive(false);
    goHome();
  };

  // Help, Terms and Privacy have their own address, signed in or not.
  const openInfoPage = (page: InfoPageId, about = '') => {
    const steps = Number((window.history.state as { steps?: number } | null)?.steps ?? 0);
    if (infoPage) {
      window.history.replaceState(window.history.state, '', infoPagePath(page));
    } else {
      window.history.pushState({ steps: steps + 1 }, '', infoPagePath(page));
      setInfoFromApp(true);
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
    setInfoPage(page);
    setHelpAbout(about);
    // The answers are on that page, so the reminder has done its work.
    if (page === 'help') setSnapshot((now) => now?.helpAnswered ? { ...now, helpAnswered: false } : now);
  };
  const closeInfoPage = () => {
    if (window.location.pathname !== '/') window.history.replaceState(window.history.state, '', '/');
    setInfoFromApp(false);
    setInfoPage(null);
  };

  const showAdmin = (open: boolean) => {
    window.history.replaceState(window.history.state, '', open ? '/admin' : '/');
    window.scrollTo({ top: 0, behavior: 'instant' });
    setIsAdminOpen(open);
  };

  /** Closes the last thing that was opened. False when there is nothing left to close. */
  const goBack = (): boolean => {
    if (infoPage) {
      closeInfoPage();
      return true;
    }
    if (closeTopmost()) return true;
    if (publicFundraiserId || onFundraiserList) {
      window.location.assign('/');
      return true;
    }
    if (!isOpen) return false;
    if (isAdminOpen) {
      showAdmin(false);
      return true;
    }
    if (trail.length === 1) return false;
    stepBack();
    return true;
  };
  const latestGoBack = useRef(goBack);
  latestGoBack.current = goBack;

  // The screens under a Help page still count: Back returns to the one it was opened from.
  useBackSteps((isOpen ? trail.length - 1 : 0) + (infoFromApp ? 1 : 0));
  // The Back button of the browser, and the one of the phone app.
  useEffect(() => {
    if (!isNativeApp()) return onBackButton(() => void latestGoBack.current());
    window.anbarrBack = () => latestGoBack.current();
    return () => {
      delete window.anbarrBack;
    };
  }, []);

  if (infoPage) {
    return (
      <Suspense fallback={<ScreenFallback />}>
        <InfoPage page={infoPage} helpAbout={helpAbout} onClose={() => (infoFromApp ? window.history.back() : closeInfoPage())} onOpen={openInfoPage} />
      </Suspense>
    );
  }

  if (publicFundraiserId) {
    return (
      <Suspense fallback={<ScreenFallback />}>
        <PublicFundraiser
          fundraiserId={publicFundraiserId}
          snapshot={snapshot && !isLocked ? snapshot : null}
          onSnapshotUpdate={handleSnapshotUpdate}
        />
      </Suspense>
    );
  }

  if (onFundraiserList) {
    return (
      <Suspense fallback={<ScreenFallback />}>
        <FundraiserDirectory />
      </Suspense>
    );
  }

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
        notice={lockNotice}
        onUnlockSuccess={handleUnlockSuccess}
        onQuickUnlock={handleQuickUnlock}
        onSetupSuccess={handleSecurityComplete}
        onRequireFullLogin={handleLogout}
      />
    );
  }

  if (!snapshot && rememberedProfile) {
    return (
      <LockScreen
        user={rememberedProfile}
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
      <div className="min-h-screen pt-phone pb-phone flex flex-col bg-surface text-ink antialiased transition-colors">
        <OfflineIndicator />
        <AuthEntryScreen
          reason={link.reason}
          onAuthSuccess={handleAuthSuccess}
        />
      </div>
    );
  }

  if (isAdminOpen && snapshot.user.admin) {
    return (
      <Suspense fallback={<ScreenFallback />}>
        <AdminConsole onExit={() => showAdmin(false)} />
      </Suspense>
    );
  }

  const screen: ScreenProps & { key: number } = {
    key: here.id,
    snapshot,
    openWith: here.openWith,
    onOpen: openScreen,
    onBack: stepBack,
    onDone: goHome,
    onAskForHelp: (about) => openInfoPage('help', about),
    onSnapshotUpdate: handleSnapshotUpdate,
  };
  const tabs = tabsFor(snapshot);
  const onTab = tabs.some((tab) => tab.id === here.screen);
  const tab = trail.findLast((place) => tabs.some((one) => one.id === place.screen))?.screen ?? 'overview';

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

      <div className={`min-h-screen pt-phone flex flex-col ${onTab ? 'pb-tabs' : 'pb-safe'} md:pb-phone`}>
        <Navbar tabs={tabs} current={tab} onOpen={openTab} />

        <main className="flex-1">
          <ScreenErrorBoundary key={here.id}>
            <Suspense fallback={<ScreenFallback />}>
              {here.screen === 'overview' && (
                <HomeScreen
                  snapshot={snapshot}
                  covered={isBackgroundHidden}
                  topUpsOnTheWay={live.topUpsOnTheWay}
                  shopsAsking={shopsForLater}
                  onOpenShop={(shop) => setShopsClosed(({ [shopRequestId(shop)]: _, ...others }) => others)}
                  onOpen={openScreen}
                  onOpenHelp={() => openInfoPage('help')}
                  onSnapshotUpdate={handleSnapshotUpdate}
                />
              )}
              {here.screen === 'services' && <ServicesScreen {...screen} />}
              {here.screen === 'cards' && <CardsScreen {...screen} onTab={onTab} />}
              {here.screen === 'account' && (
                <AccountScreen
                  {...screen}
                  theme={theme}
                  onToggleTheme={toggleTheme}
                  lockAfter={backgroundLockOption}
                  onChangeLockAfter={handleChangeBackgroundLockOption}
                  onLock={handleLockWallet}
                  onSignOut={() => void handleLogout()}
                  onOpenPage={openInfoPage}
                  onOpenAdmin={() => showAdmin(true)}
                />
              )}
              {here.screen === 'send' && <SendScreen {...screen} />}
              {here.screen === 'receive' && <ReceiveScreen {...screen} />}
              {here.screen === 'cash-out' && <CashOutScreen {...screen} />}
              {here.screen === 'pay-request' && <PayRequestScreen {...screen} />}
              {here.screen === 'pay-safely' && <PaySafelyScreen {...screen} />}
              {(here.screen === 'airtime' || here.screen === 'electricity') && <BillScreen {...screen} kind={here.screen} />}
              {here.screen === 'agents' && <AgentsScreen {...screen} />}
              {here.screen === 'fundraisers' && <FundraisersScreen {...screen} />}
              {here.screen === 'osusu' && <OsusuHome {...screen} />}
              {here.screen === 'loans' && <LoansHome {...screen} />}
              {here.screen === 'business' && <BusinessScreen {...screen} />}
              {here.screen === 'activity' && <ActivityScreen {...screen} />}
              {here.screen === 'receipt' && <ReceiptScreen {...screen} />}
            </Suspense>
          </ScreenErrorBoundary>
        </main>

        {onTab && <Footer onOpenInfo={openInfoPage} />}
        {onTab && <BottomNav tabs={tabs} current={tab} onOpen={openTab} />}
      </div>

      {addedId && (
        <Suspense fallback={null}>
          <AddMoneyFlow
            snapshot={snapshot}
            movementId={addedId}
            onClose={() => setAddedId(null)}
            onUpdated={handleSnapshotUpdate}
          />
        </Suspense>
      )}

      {shopAsking && (
        <ShopApprovalSheet
          key={shopRequestId(shopAsking)}
          shop={shopAsking}
          snapshot={snapshot}
          onClose={(answered) => setShopsClosed((all) => ({ ...all, [shopRequestId(shopAsking)]: answered ? 'answered' : 'later' }))}
          onSnapshotUpdate={handleSnapshotUpdate}
        />
      )}

      {linkAsking && !shopAsking && (
        <WalletLinkSheet key={linkAsking.id} link={linkAsking} onClose={() => setLinksClosed((all) => [...all, linkAsking.id])} onDone={showToast} />
      )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="no-print fixed below-clock md:top-auto md:bottom-6 left-1/2 -translate-x-1/2 z-50 w-max max-w-[calc(100vw-2rem)] px-5 py-3 rounded-2xl bg-ink text-surface text-base font-semibold text-center shadow-xl"
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
