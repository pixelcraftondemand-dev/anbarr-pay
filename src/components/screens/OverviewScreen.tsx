import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  APP_LOCK_CONFIG,
  BACKGROUND_LOCK_LABELS,
  BackgroundLockOption,
} from '../../config/appLockConfig';
import { AuthGate } from '../AuthGate';
import { LockScreen } from '../lock/LockScreen';
import { PinPad } from '../PinPad';
import { PWAInstallButton } from '../PWAInstallButton';
import type { WalletModalType } from '../modals/WalletActionModal';
import {
  api,
  channelLabel,
  formatShortDate,
  formatSLE,
  txTypeLabel,
} from '../../lib/api';
import { registerBiometricCredential } from '../../lib/biometrics';
import { isPlatformBiometricsSupported } from '../../lib/webauthn';
import { LedgerTransaction, ScreenId, SecurityAuditEvent, WorkspaceSnapshot } from '../../types';

const WalletActionModal = lazy(() =>
  import('../modals/WalletActionModal').then((m) => ({ default: m.WalletActionModal })),
);

interface OverviewScreenProps {
  snapshot: WorkspaceSnapshot | null;
  theme: 'light' | 'dark';
  backgroundLockOption: BackgroundLockOption;
  isAppSwitcherHidden?: boolean;
  onChangeBackgroundLockOption: (option: BackgroundLockOption) => void;
  onToggleTheme: () => void;
  onAuthSuccess: (snapshot: WorkspaceSnapshot) => void;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, toast?: string) => void;
  onLockWallet: () => void;
  onLogout: () => void;
  onOpenAdmin: () => void;
  onNavigate: (screen: ScreenId) => void;
  onSelectTransaction: (tx: LedgerTransaction) => void;
}

type TxFilter = 'all' | 'credit' | 'debit' | 'escrow';

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'AP';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function txIconName(tx: LedgerTransaction): string {
  switch (tx.type) {
    case 'deposit':
      return 'add_card';
    case 'withdrawal':
      return 'account_balance';
    case 'bill_payment':
      return 'bolt';
    case 'card_load':
    case 'card_unload':
      return 'credit_card';
    case 'escrow_hold':
    case 'escrow_release':
    case 'escrow_refund':
      return 'verified_user';
    case 'transfer_in':
      return 'south_west';
    case 'transfer_out':
      return 'arrow_outward';
    case 'gateway_checkout':
      return 'storefront';
  }
}

export const OverviewScreen: React.FC<OverviewScreenProps> = ({
  snapshot,
  theme,
  backgroundLockOption,
  isAppSwitcherHidden = false,
  onChangeBackgroundLockOption,
  onToggleTheme,
  onAuthSuccess,
  onSnapshotUpdate,
  onLockWallet,
  onLogout,
  onOpenAdmin,
  onNavigate,
  onSelectTransaction,
}) => {
  const [balanceHidden, setBalanceHidden] = useState(false);
  const [heroSlide, setHeroSlide] = useState<0 | 1 | 2>(0);
  const [touchStartX, setTouchStartX] = useState<number | null>(null);

  const [modalType, setModalType] = useState<WalletModalType>(null);
  const [showAccountSheet, setShowAccountSheet] = useState(false);
  const [showActivitySheet, setShowActivitySheet] = useState(false);
  const [showAllControls, setShowAllControls] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [txFilter, setTxFilter] = useState<TxFilter>('all');
  const [releasingId, setReleasingId] = useState<string | null>(null);
  const ledgerSectionRef = useRef<HTMLElement | null>(null);

  // Paginated lazy-loaded transactions
  const [pagedTxs, setPagedTxs] = useState<LedgerTransaction[]>([]);
  const [txTotal, setTxTotal] = useState(0);
  const [txHasMore, setTxHasMore] = useState(false);
  const [loadingMoreTx, setLoadingMoreTx] = useState(false);
  const loadMoreTriggerRef = useRef<HTMLDivElement | null>(null);

  // KYC upgrade modal
  const [showKycModal, setShowKycModal] = useState(false);
  const [kycPhone, setKycPhone] = useState('');
  const [kycIdRef, setKycIdRef] = useState('');
  const [savingKyc, setSavingKyc] = useState(false);
  const [kycError, setKycError] = useState<string | null>(null);

  // App security (PIN, fingerprint toggle, and auto-lock settings)
  const [biometricsSupported, setBiometricsSupported] = useState(false);
  const [enrollingBio, setEnrollingBio] = useState(false);
  const [removingBioId, setRemovingBioId] = useState<string | null>(null);
  const [bioError, setBioError] = useState<string | null>(null);
  const [showChangePinFlow, setShowChangePinFlow] = useState(false);
  const [showBioPinGate, setShowBioPinGate] = useState(false);
  const [bioGatePin, setBioGatePin] = useState('');
  const [bioGateError, setBioGateError] = useState<string | null>(null);
  const [savingPin, setSavingPin] = useState(false);
  const [securityEvents, setSecurityEvents] = useState<SecurityAuditEvent[]>([]);

  useEffect(() => {
    isPlatformBiometricsSupported().then(setBiometricsSupported);
  }, []);

  useEffect(() => {
    if (!snapshot || !showAccountSheet) return;
    api
      .getSecurityEvents()
      .then((res) => setSecurityEvents(res.events))
      .catch(() => setSecurityEvents([]));
  }, [snapshot, showAccountSheet]);

  const fetchTransactionsPage = useCallback(
    async (offset: number, append: boolean) => {
      if (!snapshot) return;
      setLoadingMoreTx(true);
      try {
        const res = await api.getTransactions({
          limit: 10,
          offset,
          q: searchQuery.trim() || undefined,
          filter: txFilter === 'all' ? undefined : txFilter,
        });
        setPagedTxs((prev) => (append ? [...prev, ...res.transactions] : res.transactions));
        setTxTotal(res.total);
        setTxHasMore(res.hasMore);
      } catch {
        if (!append) setPagedTxs(snapshot.transactions);
      } finally {
        setLoadingMoreTx(false);
      }
    },
    [snapshot, searchQuery, txFilter],
  );

  useEffect(() => {
    if (!snapshot) {
      setPagedTxs([]);
      setTxTotal(0);
      setTxHasMore(false);
      return;
    }
    const timer = setTimeout(() => {
      fetchTransactionsPage(0, false);
    }, 120);
    return () => clearTimeout(timer);
  }, [snapshot, searchQuery, txFilter, fetchTransactionsPage]);

  useEffect(() => {
    const el = loadMoreTriggerRef.current;
    if (!el || !txHasMore || loadingMoreTx) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && txHasMore && !loadingMoreTx) {
          fetchTransactionsPage(pagedTxs.length, true);
        }
      },
      { rootMargin: '120px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [txHasMore, loadingMoreTx, pagedTxs.length, fetchTransactionsPage]);

  const activeEscrowOrders = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.orders.filter((o) => o.status === 'in_escrow');
  }, [snapshot]);

  const openPaymentLinks = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.paymentRequests.filter((p) => p.status === 'open');
  }, [snapshot]);

  const cardsTotal = useMemo(() => {
    if (!snapshot) return 0;
    return snapshot.cards.reduce((sum, c) => sum + c.balance, 0);
  }, [snapshot]);

  const totals = useMemo(() => {
    if (!snapshot) return { inflow: 0, outflow: 0, deposited: 0 };
    return snapshot.transactions.reduce(
      (acc, tx) => {
        if (tx.direction === 'credit') acc.inflow += tx.amount;
        else acc.outflow += tx.amount;
        if (tx.type === 'deposit') acc.deposited += tx.amount;
        return acc;
      },
      { inflow: 0, outflow: 0, deposited: 0 },
    );
  }, [snapshot]);

  const handleReleaseEscrow = async (orderId: string) => {
    if (!snapshot) return;
    setReleasingId(orderId);
    try {
      const res = await api.releaseOrder(orderId);
      onSnapshotUpdate(res.snapshot, `Released escrow for ${res.order.title}`);
    } catch (err) {
      onSnapshotUpdate(
        snapshot,
        err instanceof Error ? err.message : 'Unable to release escrow.',
      );
    } finally {
      setReleasingId(null);
    }
  };

  const handleKycSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setKycError(null);
    setSavingKyc(true);
    try {
      const res = await api.submitKyc({ phone: kycPhone.trim(), idReference: kycIdRef.trim() });
      setShowKycModal(false);
      onSnapshotUpdate(res.snapshot, 'Account verified for higher limits');
    } catch (err) {
      setKycError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setSavingKyc(false);
    }
  };

  const handleToggleFingerprint = async () => {
    if (!snapshot) return;
    setBioError(null);
    if (snapshot.user.biometricsEnabled) {
      setEnrollingBio(true);
      try {
        const res = await api.setPreviewBiometricEnabled({ enabled: false });
        onSnapshotUpdate(res.snapshot, 'Fingerprint unlock disabled');
      } catch (err) {
        setBioError(err instanceof Error ? err.message : 'Unable to disable fingerprint unlock.');
      } finally {
        setEnrollingBio(false);
      }
      return;
    }

    // Require current PIN before enabling fingerprint unlock
    setBioGatePin('');
    setBioGateError(null);
    setShowBioPinGate(true);
  };

  const handleConfirmBioEnableWithPin = async (pin: string) => {
    if (!snapshot) return;
    setBioGateError(null);
    setSavingPin(true);
    try {
      await api.verifyPin(pin);
      setShowBioPinGate(false);
      setEnrollingBio(true);
      const reg = await registerBiometricCredential();
      if (reg.snapshot) {
        onSnapshotUpdate(reg.snapshot, 'Unlock with fingerprint enabled');
      } else {
        const previewRes = await api.setPreviewBiometricEnabled({ enabled: true, pin });
        onSnapshotUpdate(previewRes.snapshot, 'Unlock with fingerprint enabled (Preview Mode)');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to enable fingerprint unlock.';
      if (showBioPinGate) {
        setBioGatePin('');
        setBioGateError(msg);
      } else {
        setBioError(msg);
      }
    } finally {
      setSavingPin(false);
      setEnrollingBio(false);
    }
  };

  const handleRemoveBiometric = async (credId: string) => {
    if (!snapshot) return;
    setBioError(null);
    setRemovingBioId(credId);
    try {
      const res = await api.removeBiometric(credId);
      onSnapshotUpdate(res.snapshot, 'Removed biometric passkey');
    } catch (err) {
      setBioError(err instanceof Error ? err.message : 'Unable to remove passkey.');
    } finally {
      setRemovingBioId(null);
    }
  };

  const openChangePinModal = () => {
    setShowAccountSheet(false);
    setShowChangePinFlow(true);
  };

  if (!snapshot) {
    return (
      <div className="mx-auto max-w-lg px-4 sm:px-6 py-8 sm:py-12 space-y-6">
        <div className="flex items-center justify-between">
          <div className="inline-flex items-center gap-2.5">
            <img src="/icon.svg" alt="" className="w-8 h-8 rounded-xl" />
            <span className="font-display text-lg font-bold text-ink">Anbarr Pay</span>
          </div>
          <div className="flex items-center gap-2">
            <PWAInstallButton />
            <button
              type="button"
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={onToggleTheme}
              className="w-9 h-9 rounded-full border border-border bg-surface-card hover:bg-surface-muted text-ink-muted flex items-center justify-center cursor-pointer"
            >
              <span className="material-symbols-outlined text-[18px]">
                {theme === 'dark' ? 'light_mode' : 'dark_mode'}
              </span>
            </button>
          </div>
        </div>

        <AuthGate
          onSuccess={onAuthSuccess}
          title="Your SLE wallet"
          subtitle="Add funds, send money, collect payment links, and manage virtual cards."
        />
      </div>
    );
  }

  const { user } = snapshot;
  const firstName = user.name.trim().split(/\s+/)[0] || user.name;
  const alertCount =
    activeEscrowOrders.length + openPaymentLinks.length + (user.kycTier === 'standard' ? 1 : 0);

  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-4 sm:py-7 space-y-5 sm:space-y-6">
      {/* Top App Greeting Bar */}
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setShowAccountSheet(true)}
          className="flex items-center gap-3 min-w-0 text-left cursor-pointer"
        >
          <span className="w-10 h-10 rounded-full bg-gradient-to-br from-[#1C2A6E] to-[#2B3FE0] text-white font-display text-sm font-bold flex items-center justify-center shrink-0">
            {getInitials(user.name)}
          </span>
          <div className="min-w-0">
            <h1 className="font-display text-lg font-bold text-ink truncate">
              Hello, {firstName}
            </h1>
            <div className="text-xs text-ink-muted font-mono truncate">{user.handle}</div>
          </div>
        </button>

        <div className="flex items-center gap-2 shrink-0">
          <div className="md:hidden flex items-center gap-2">
            <PWAInstallButton />
            <button
              type="button"
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={onToggleTheme}
              className="w-10 h-10 rounded-full border border-border bg-surface-card hover:bg-surface-muted text-ink-muted flex items-center justify-center cursor-pointer"
            >
              <span className="material-symbols-outlined text-[19px]">
                {theme === 'dark' ? 'light_mode' : 'dark_mode'}
              </span>
            </button>
          </div>

          <button
            type="button"
            aria-label="Lock wallet"
            title="Lock wallet"
            onClick={onLockWallet}
            className="w-10 h-10 rounded-full border border-border bg-surface-card hover:bg-surface-muted text-ink-muted hover:text-ink flex items-center justify-center transition-colors cursor-pointer"
          >
            <span className="material-symbols-outlined text-[19px]">lock</span>
          </button>

          <button
            type="button"
            aria-label="Account activity alerts"
            onClick={() => setShowActivitySheet(true)}
            className="relative w-10 h-10 rounded-full border border-border bg-surface-card hover:bg-surface-muted text-ink flex items-center justify-center transition-colors cursor-pointer"
          >
            <span className="material-symbols-outlined text-[20px]">notifications</span>
            {alertCount > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-primary text-on-primary text-[10px] font-bold flex items-center justify-center tabular-nums">
                {alertCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Main Responsive Cash-Flow Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN */}
        <div className="lg:col-span-7 space-y-5">
          {/* Hero Balance Carousel Card */}
          <div className="space-y-2.5">
            <div
              onTouchStart={(e) => setTouchStartX(e.changedTouches[0]?.clientX ?? null)}
              onTouchEnd={(e) => {
                if (touchStartX === null) return;
                const endX = e.changedTouches[0]?.clientX ?? touchStartX;
                const delta = endX - touchStartX;
                if (delta < -40) setHeroSlide((s) => (s < 2 ? ((s + 1) as 0 | 1 | 2) : 2));
                if (delta > 40) setHeroSlide((s) => (s > 0 ? ((s - 1) as 0 | 1 | 2) : 0));
                setTouchStartX(null);
              }}
              className="rounded-3xl bg-gradient-to-br from-[#0E1538] via-[#1C2A6E] to-[#2B3FE0] text-white p-6 shadow-lg relative overflow-hidden"
            >
              <div
                aria-hidden="true"
                className="absolute -right-14 -top-14 w-52 h-52 rounded-full bg-white/10 pointer-events-none"
              />
              <div
                aria-hidden="true"
                className="absolute right-8 -bottom-20 w-44 h-44 rounded-full bg-amber-400/15 pointer-events-none"
              />

              <div className="relative space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setBalanceHidden((h) => !h)}
                    className="inline-flex items-center gap-2 text-xs font-medium text-white/85 hover:text-white cursor-pointer"
                  >
                    <span>
                      {heroSlide === 0
                        ? 'See current balance'
                        : heroSlide === 1
                          ? 'Escrow balance'
                          : 'Virtual cards balance'}
                    </span>
                    <span className="material-symbols-outlined text-[17px]">
                      {balanceHidden ? 'visibility_off' : 'visibility'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (heroSlide === 0) setShowAccountSheet(true);
                      else if (heroSlide === 1) onNavigate('services');
                      else onNavigate('cards');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/15 hover:bg-white/25 text-[11px] font-medium text-white cursor-pointer"
                  >
                    <span>
                      {heroSlide === 0
                        ? 'SLE Account'
                        : heroSlide === 1
                          ? 'Escrow'
                          : 'Cards'}
                    </span>
                    <span className="material-symbols-outlined text-[14px]">chevron_right</span>
                  </button>
                </div>

                <div
                  className={`font-display text-3xl sm:text-4xl font-bold tracking-tight tabular-nums transition-all ${
                    isAppSwitcherHidden ? 'blur-md select-none' : ''
                  }`}
                >
                  {balanceHidden || isAppSwitcherHidden
                    ? 'SLE ••••••'
                    : heroSlide === 0
                      ? formatSLE(user.balance)
                      : heroSlide === 1
                        ? formatSLE(user.escrowHeldBalance)
                        : formatSLE(cardsTotal)}
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => setModalType('deposit')}
                    className="h-10 px-4 rounded-full bg-white/20 hover:bg-white/28 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <span className="w-6 h-6 rounded-full bg-amber-400 text-[#0E1538] flex items-center justify-center">
                      <span className="material-symbols-outlined text-[16px]">add</span>
                    </span>
                    <span>Add Money To Wallet</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowAccountSheet(true)}
                    className="h-10 px-3 rounded-full text-xs sm:text-sm font-medium text-white/90 hover:text-white hover:bg-white/10 inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <span className="material-symbols-outlined text-[17px]">info</span>
                    <span>Details</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Carousel Dots */}
            <div className="flex items-center justify-center gap-1.5" role="tablist" aria-label="Account summary slides">
              {([0, 1, 2] as const).map((idx) => (
                <button
                  key={idx}
                  type="button"
                  role="tab"
                  aria-selected={heroSlide === idx}
                  aria-label={
                    idx === 0
                      ? 'Available wallet balance'
                      : idx === 1
                        ? 'Escrow balance'
                        : 'Virtual cards balance'
                  }
                  onClick={() => setHeroSlide(idx)}
                  className={`h-2 rounded-full transition-all cursor-pointer ${
                    heroSlide === idx ? 'w-6 bg-primary' : 'w-2 bg-border-strong hover:bg-ink-subtle'
                  }`}
                />
              ))}
            </div>
          </div>

          {/* Cash-Flow Quick Actions */}
          <div className="grid grid-cols-4 gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => onNavigate('send')}
              className="flex flex-col items-center justify-center gap-1.5 py-2.5 rounded-2xl bg-surface-card border border-border hover:bg-surface-muted transition-colors cursor-pointer min-h-[72px]"
            >
              <span className="w-10 h-10 rounded-full bg-primary-soft text-primary flex items-center justify-center">
                <span className="material-symbols-outlined text-[20px]">arrow_outward</span>
              </span>
              <span className="text-xs font-semibold text-ink whitespace-nowrap">Send</span>
            </button>

            <button
              type="button"
              onClick={() => setModalType('payment-link')}
              className="flex flex-col items-center justify-center gap-1.5 py-2.5 rounded-2xl bg-surface-card border border-border hover:bg-surface-muted transition-colors cursor-pointer min-h-[72px]"
            >
              <span className="w-10 h-10 rounded-full bg-primary-soft text-primary flex items-center justify-center">
                <span className="material-symbols-outlined text-[20px]">south_west</span>
              </span>
              <span className="text-xs font-semibold text-ink whitespace-nowrap">Request</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('services')}
              className="flex flex-col items-center justify-center gap-1.5 py-2.5 rounded-2xl bg-surface-card border border-border hover:bg-surface-muted transition-colors cursor-pointer min-h-[72px]"
            >
              <span className="w-10 h-10 rounded-full bg-primary-soft text-primary flex items-center justify-center">
                <span className="material-symbols-outlined text-[20px]">qr_code_2</span>
              </span>
              <span className="text-xs font-semibold text-ink whitespace-nowrap">Pay</span>
            </button>

            <button
              type="button"
              onClick={() => setModalType('withdraw')}
              className="flex flex-col items-center justify-center gap-1.5 py-2.5 rounded-2xl bg-surface-card border border-border hover:bg-surface-muted transition-colors cursor-pointer min-h-[72px]"
            >
              <span className="w-10 h-10 rounded-full bg-primary-soft text-primary flex items-center justify-center">
                <span className="material-symbols-outlined text-[20px]">account_balance</span>
              </span>
              <span className="text-xs font-semibold text-ink whitespace-nowrap">Withdraw</span>
            </button>
          </div>

          {/* Dedicated "Add money to account" Card */}
          <button
            type="button"
            onClick={() => setModalType('deposit')}
            className="w-full text-left rounded-2xl bg-surface-card border border-border hover:border-primary/40 p-4 flex items-center justify-between gap-4 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <span className="w-11 h-11 rounded-2xl bg-primary-soft text-primary flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-[22px]">payments</span>
              </span>
              <div className="min-w-0">
                <div className="font-display text-sm sm:text-base font-bold text-ink">
                  Add money to account
                </div>
                <p className="text-xs text-ink-muted mt-0.5">
                  Instantly, from Card, Bank or Mobile Money
                </p>
              </div>
            </div>
            <span className="material-symbols-outlined text-[20px] text-ink-subtle shrink-0">
              chevron_right
            </span>
          </button>

          {/* Insight Card on Mobile */}
          <div className="lg:hidden">
            <InsightCard
              inflow={totals.inflow}
              outflow={totals.outflow}
              deposited={totals.deposited}
              escrow={user.escrowHeldBalance}
              cardsTotal={cardsTotal}
              onLoadCard={() => onNavigate('cards')}
              onAddMoney={() => setModalType('deposit')}
              onEscrow={() => onNavigate('services')}
              onViewAll={() => {
                setShowAllControls(true);
                ledgerSectionRef.current?.scrollIntoView({ behavior: 'smooth' });
              }}
            />
          </div>

          {/* Recent Transactions */}
          <section
            ref={ledgerSectionRef}
            className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-display text-lg font-bold text-ink">
                Transactions {txTotal > 0 ? `(${txTotal})` : ''}
              </h2>

              <button
                type="button"
                onClick={() => setShowAllControls((prev) => !prev)}
                className="text-xs font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap"
              >
                {showAllControls ? 'Hide filters' : 'View all >'}
              </button>
            </div>

            {showAllControls && (
              <div className="space-y-3 pt-1">
                <div className="relative">
                  <span className="material-symbols-outlined text-[18px] text-ink-subtle absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none">
                    search
                  </span>
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search recipient, ID, or note..."
                    className="h-10 w-full pl-9 pr-3 rounded-xl border border-border bg-surface text-xs sm:text-sm text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
                  />
                </div>

                <div className="flex items-center gap-1 p-1 bg-surface-muted rounded-xl w-fit">
                  {(
                    [
                      ['all', 'All'],
                      ['credit', 'In'],
                      ['debit', 'Out'],
                      ['escrow', 'Escrow'],
                    ] as Array<[TxFilter, string]>
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setTxFilter(val)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                        txFilter === val
                          ? 'bg-surface-card text-ink shadow-xs'
                          : 'text-ink-muted hover:text-ink'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {pagedTxs.length === 0 && !loadingMoreTx ? (
              <div className="py-8 text-center space-y-3">
                <p className="text-sm font-semibold text-ink">
                  {snapshot.totalTransactions === 0
                    ? 'No transactions yet'
                    : 'No matching transactions'}
                </p>
                <p className="text-xs text-ink-muted max-w-xs mx-auto">
                  {snapshot.totalTransactions === 0
                    ? 'Add money, send a payment, or pay a link to start recording activity.'
                    : 'Try clearing your search or filter.'}
                </p>
              </div>
            ) : (
              <>
                <div className="divide-y divide-border">
                  {pagedTxs.map((tx) => (
                    <button
                      key={tx.id}
                      type="button"
                      onClick={() => {
                        onSelectTransaction(tx);
                        onNavigate('receipt');
                      }}
                      className="w-full py-3.5 px-2 -mx-2 rounded-2xl hover:bg-surface-muted/70 transition-colors flex items-center justify-between gap-3 text-left cursor-pointer min-h-[60px]"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <span
                          className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                            tx.direction === 'credit'
                              ? 'bg-success-soft text-success'
                              : 'bg-surface-muted text-ink-muted'
                          }`}
                        >
                          <span className="material-symbols-outlined text-[18px]">
                            {txIconName(tx)}
                          </span>
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-semibold text-ink truncate">
                            {tx.counterpartyName}
                          </div>
                          <div className="text-xs text-ink-muted mt-0.5 flex items-center gap-1.5 flex-wrap">
                            <span>{txTypeLabel(tx.type)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{formatShortDate(tx.createdAt)}</span>
                          </div>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div
                          className={`font-mono text-sm font-bold tabular-nums ${
                            tx.direction === 'credit' ? 'text-success' : 'text-ink'
                          }`}
                        >
                          {tx.direction === 'credit' ? '+' : '-'}
                          {formatSLE(tx.amount)}
                        </div>
                        <div className="text-[11px] font-medium mt-0.5">
                          {tx.status === 'in_escrow' ? (
                            <span className="text-warning">In Escrow</span>
                          ) : tx.status === 'refunded' ? (
                            <span className="text-ink-muted">Refunded</span>
                          ) : (
                            <span className="text-ink-subtle">{channelLabel(tx.channel)}</span>
                          )}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>

                {txHasMore && (
                  <div ref={loadMoreTriggerRef} className="pt-2 flex justify-center">
                    <button
                      type="button"
                      disabled={loadingMoreTx}
                      onClick={() => fetchTransactionsPage(pagedTxs.length, true)}
                      className="h-10 px-4 rounded-xl border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer"
                    >
                      {loadingMoreTx ? 'Loading...' : 'Load older transactions'}
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        </div>

        {/* RIGHT COLUMN (Desktop Insights + Pending Escrow Confirmation if any) */}
        <div className="lg:col-span-5 space-y-5">
          <div className="hidden lg:block">
            <InsightCard
              inflow={totals.inflow}
              outflow={totals.outflow}
              deposited={totals.deposited}
              escrow={user.escrowHeldBalance}
              cardsTotal={cardsTotal}
              onLoadCard={() => onNavigate('cards')}
              onAddMoney={() => setModalType('deposit')}
              onEscrow={() => onNavigate('services')}
              onViewAll={() => {
                setShowAllControls(true);
                ledgerSectionRef.current?.scrollIntoView({ behavior: 'smooth' });
              }}
            />
          </div>

          {activeEscrowOrders.length > 0 && (
            <section className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-base font-bold text-ink">
                  Escrow Holds ({activeEscrowOrders.length})
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigate('services')}
                  className="text-xs font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap"
                >
                  View all &gt;
                </button>
              </div>
              <div className="divide-y divide-border">
                {activeEscrowOrders.map((order) => {
                  const isBuyer = order.buyerId === user.id;
                  return (
                    <div key={order.id} className="py-3 space-y-2">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-ink truncate">
                            {order.title}
                          </div>
                          <div className="text-xs text-ink-muted">
                            {isBuyer ? order.sellerHandle : order.buyerHandle}
                          </div>
                        </div>
                        <span className="font-mono text-sm font-bold text-ink tabular-nums shrink-0">
                          {formatSLE(order.totalAmount)}
                        </span>
                      </div>
                      {isBuyer && (
                        <button
                          type="button"
                          disabled={releasingId === order.id}
                          onClick={() => handleReleaseEscrow(order.id)}
                          className="w-full h-9 rounded-xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-xs font-semibold cursor-pointer"
                        >
                          {releasingId === order.id ? 'Releasing...' : 'Confirm & Release'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </div>

      {/* Sheet: Account Details, App Security & Sign Out */}
      {showAccountSheet && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-border">
              <div className="flex items-center gap-3">
                <span className="w-11 h-11 rounded-full bg-gradient-to-br from-[#1C2A6E] to-[#2B3FE0] text-white font-display text-sm font-bold flex items-center justify-center">
                  {getInitials(user.name)}
                </span>
                <div>
                  <h2 className="font-display text-base font-bold text-ink">{user.name}</h2>
                  <p className="text-xs font-mono text-ink-muted">{user.handle}</p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setShowAccountSheet(false)}
                className="w-9 h-9 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>

            <dl className="divide-y divide-border text-sm">
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-ink-muted">Account Type</dt>
                <dd className="font-semibold text-ink capitalize">{user.role}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-ink-muted">Verification</dt>
                <dd className={user.kycTier === 'verified' ? 'text-success font-semibold' : 'text-ink font-medium'}>
                  {user.kycTier === 'verified' ? 'Verified ID' : 'Standard Tier'}
                </dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-ink-muted">Available Wallet</dt>
                <dd className="font-mono font-bold text-ink tabular-nums">{formatSLE(user.balance)}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-ink-muted">Held in Escrow</dt>
                <dd className="font-mono font-semibold text-ink tabular-nums">
                  {formatSLE(user.escrowHeldBalance)}
                </dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-ink-muted">Account ID</dt>
                <dd className="font-mono text-ink select-all break-all text-right">{user.id}</dd>
              </div>
            </dl>

            {user.admin && (
              <button
                type="button"
                onClick={onOpenAdmin}
                className="w-full h-11 rounded-xl border border-border-strong text-sm font-semibold text-ink hover:bg-surface-muted cursor-pointer"
              >
                Open admin console
              </button>
            )}

            {/* App Security Section */}
            <div className="pt-4 border-t border-border space-y-4">
              <h3 className="text-xs font-semibold text-ink-subtle">
                App Security
              </h3>

              {bioError && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-danger-soft text-danger text-xs font-medium flex items-center gap-2"
                >
                  <span className="material-symbols-outlined text-[16px] shrink-0">error</span>
                  <span>{bioError}</span>
                </div>
              )}

              <div className="flex items-center justify-between gap-3 py-1">
                <div>
                  <div className="text-sm font-semibold text-ink">{APP_LOCK_CONFIG.pinLength}-Digit Vault PIN</div>
                  <div className="text-xs text-ink-muted">
                    {user.hasPin ? 'Active for app unlock and sign-in' : 'Not configured yet'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={openChangePinModal}
                  className="h-9 px-3.5 rounded-xl border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer whitespace-nowrap"
                >
                  {user.hasPin ? 'Change PIN' : 'Set PIN'}
                </button>
              </div>

              <div className="space-y-2.5 pt-1">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-ink">Unlock with fingerprint</div>
                    <div className="text-xs text-ink-muted">
                      {!biometricsSupported
                        ? 'Platform biometrics unavailable on this device'
                        : user.biometricsEnabled
                          ? 'Requires PIN verification before turning on'
                          : 'Enter your PIN to enable fingerprint unlock'}
                    </div>
                  </div>
                  {biometricsSupported && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={user.biometricsEnabled}
                      aria-label="Unlock with fingerprint"
                      disabled={enrollingBio}
                      onClick={handleToggleFingerprint}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                        user.biometricsEnabled ? 'bg-primary' : 'bg-border-strong'
                      }`}
                    >
                      <span
                        className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                          user.biometricsEnabled ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <div>
                    <div className="text-sm font-semibold text-ink">Lock in background</div>
                    <div className="text-xs text-ink-muted">Auto-lock delay when app is hidden</div>
                  </div>
                  <select
                    aria-label="Lock in background"
                    value={backgroundLockOption}
                    onChange={(e) => onChangeBackgroundLockOption(e.target.value as BackgroundLockOption)}
                    className="h-9 px-3 rounded-xl border border-border bg-surface text-xs font-semibold text-ink focus:outline-none focus:border-primary cursor-pointer"
                  >
                    {(Object.keys(BACKGROUND_LOCK_LABELS) as BackgroundLockOption[]).map((opt) => (
                      <option key={opt} value={opt}>
                        {BACKGROUND_LOCK_LABELS[opt]}
                      </option>
                    ))}
                  </select>
                </div>

                {user.biometricDevices.length > 0 && (
                  <div className="divide-y divide-border border-t border-border">
                    {user.biometricDevices.map((dev) => (
                      <div key={dev.id} className="py-2.5 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="material-symbols-outlined text-[18px] text-primary shrink-0">
                            fingerprint
                          </span>
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-ink truncate">
                              {dev.deviceLabel}
                            </div>
                            <div className="text-[11px] text-ink-subtle">
                              Added {formatShortDate(dev.createdAt)}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={removingBioId === dev.id}
                          onClick={() => handleRemoveBiometric(dev.id)}
                          className="text-xs font-semibold text-danger hover:underline cursor-pointer shrink-0 disabled:opacity-50"
                        >
                          {removingBioId === dev.id ? 'Removing...' : 'Remove'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {securityEvents.length > 0 && (
                  <div className="pt-2 space-y-1.5">
                    <div className="text-xs font-semibold text-ink-muted">
                      Recent Security Events
                    </div>
                    <div className="max-h-36 overflow-y-auto divide-y divide-border border-t border-border">
                      {securityEvents.slice(0, 8).map((ev) => (
                        <div key={ev.id} className="py-2 flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[11px] font-semibold text-ink truncate">
                              {ev.detail}
                            </div>
                            <div className="text-[10px] text-ink-subtle">
                              {ev.method} · {formatShortDate(ev.createdAt)}
                            </div>
                          </div>
                          <span
                            className={`text-[10px] font-semibold shrink-0 ${
                              ev.outcome === 'success'
                                ? 'text-success'
                                : ev.outcome === 'blocked'
                                  ? 'text-danger'
                                  : 'text-warning'
                            }`}
                          >
                            {ev.outcome}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-2.5 pt-1">
              {user.kycTier === 'standard' && (
                <button
                  type="button"
                  onClick={() => {
                    setShowAccountSheet(false);
                    setKycPhone(user.phone || '');
                    setKycError(null);
                    setShowKycModal(true);
                  }}
                  className="w-full h-11 rounded-2xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold cursor-pointer"
                >
                  Verify NIN / Business ID
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setShowAccountSheet(false);
                  onLockWallet();
                }}
                className="w-full h-11 rounded-2xl border border-border hover:bg-surface-muted text-sm font-semibold text-ink inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">lock</span>
                <span>Lock Wallet Now</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (navigator.clipboard) navigator.clipboard.writeText(user.handle);
                  setShowAccountSheet(false);
                  onSnapshotUpdate(snapshot, `Copied ${user.handle}`);
                }}
                className="w-full h-11 rounded-2xl border border-border hover:bg-surface-muted text-sm font-semibold text-ink cursor-pointer"
              >
                Copy {user.handle}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAccountSheet(false);
                  onLogout();
                }}
                className="w-full h-11 rounded-2xl bg-danger-soft text-danger hover:opacity-90 text-sm font-semibold cursor-pointer"
              >
                Sign Out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full-screen Change PIN Flow */}
      {showChangePinFlow && (
        <LockScreen
          user={user}
          initialMode={user.hasPin ? 'change-current' : 'setup-create'}
          onUnlockSuccess={() => setShowChangePinFlow(false)}
          onSetupSuccess={(nextSnap) => {
            setShowChangePinFlow(false);
            onSnapshotUpdate(nextSnap, 'PIN updated');
          }}
          onRequireFullLogin={() => {
            setShowChangePinFlow(false);
            onLogout();
          }}
          onCancelChange={() => setShowChangePinFlow(false)}
        />
      )}

      {/* Modal: Verify PIN before turning on Unlock with fingerprint */}
      {showBioPinGate && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-border">
              <h2 className="font-display text-lg font-bold text-ink">
                Confirm PIN for Fingerprint
              </h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setShowBioPinGate(false)}
                className="w-9 h-9 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>

            {bioGateError && (
              <div className="p-3 rounded-xl bg-danger-soft text-danger text-xs font-medium">
                {bioGateError}
              </div>
            )}

            <PinPad
              value={bioGatePin}
              onChange={setBioGatePin}
              onComplete={handleConfirmBioEnableWithPin}
              length={APP_LOCK_CONFIG.pinLength}
              disabled={savingPin}
              error={Boolean(bioGateError)}
              label={
                savingPin
                  ? 'Verifying...'
                  : `Enter your ${APP_LOCK_CONFIG.pinLength}-digit PIN to enable fingerprint unlock`
              }
            />
          </div>
        </div>
      )}

      {/* Sheet: Account Alerts */}
      {showActivitySheet && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-border">
              <h2 className="font-display text-base font-bold text-ink">Alerts</h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setShowActivitySheet(false)}
                className="w-9 h-9 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>

            {alertCount === 0 ? (
              <div className="py-6 text-center text-sm text-ink-muted">
                No pending escrow holds, open payment links, or verification tasks.
              </div>
            ) : (
              <div className="space-y-3">
                {user.kycTier === 'standard' && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowActivitySheet(false);
                      setKycPhone(user.phone || '');
                      setKycError(null);
                      setShowKycModal(true);
                    }}
                    className="w-full text-left p-3.5 rounded-2xl bg-primary-soft/70 border border-primary/20 space-y-1 cursor-pointer"
                  >
                    <div className="text-xs font-bold text-primary">Verify NIN or Business ID</div>
                    <div className="text-xs text-ink-muted">
                      Remove standard tier limits on settlements.
                    </div>
                  </button>
                )}

                {activeEscrowOrders.map((order) => (
                  <button
                    key={order.id}
                    type="button"
                    onClick={() => {
                      setShowActivitySheet(false);
                      onNavigate('services');
                    }}
                    className="w-full text-left p-3.5 rounded-2xl bg-warning-soft border border-warning/20 flex items-center justify-between gap-3 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-ink truncate">
                        Escrow · {order.title}
                      </div>
                      <div className="text-xs text-ink-muted">
                        {order.buyerId === user.id ? 'Confirm delivery' : `Buyer: ${order.buyerHandle}`}
                      </div>
                    </div>
                    <span className="font-mono text-xs font-bold text-ink tabular-nums shrink-0">
                      {formatSLE(order.totalAmount)}
                    </span>
                  </button>
                ))}

                {openPaymentLinks.map((pr) => (
                  <button
                    key={pr.code}
                    type="button"
                    onClick={() => {
                      setShowActivitySheet(false);
                      onNavigate('services');
                    }}
                    className="w-full text-left p-3.5 rounded-2xl bg-surface-muted border border-border flex items-center justify-between gap-3 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-ink truncate">
                        Open Link · {pr.title}
                      </div>
                      <div className="text-xs font-mono text-ink-muted">{pr.code}</div>
                    </div>
                    <span className="font-mono text-xs font-bold text-ink tabular-nums shrink-0">
                      {formatSLE(pr.amount)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal: Verify KYC Tier */}
      {showKycModal && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-border">
              <h2 className="font-display text-lg font-bold text-ink">Upgrade to Verified ID</h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setShowKycModal(false)}
                className="w-9 h-9 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>
            <p className="text-xs text-ink-muted leading-relaxed">
              Submit your active phone number and Sierra Leone National ID (NIN) or Business Registration reference to remove standard tier caps.
            </p>
            {kycError && (
              <div className="p-3 rounded-xl bg-danger-soft text-danger text-xs font-medium">
                {kycError}
              </div>
            )}
            <form onSubmit={handleKycSubmit} className="space-y-4">
              <div>
                <label htmlFor="kyc-phone" className="block text-xs font-semibold text-ink mb-1.5">
                  Phone Number
                </label>
                <input
                  id="kyc-phone"
                  type="tel"
                  required
                  value={kycPhone}
                  onChange={(e) => setKycPhone(e.target.value)}
                  placeholder="+232 76 000 000"
                  className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink"
                />
              </div>
              <div>
                <label htmlFor="kyc-ref" className="block text-xs font-semibold text-ink mb-1.5">
                  NIN or Business Registration Number
                </label>
                <input
                  id="kyc-ref"
                  type="text"
                  required
                  value={kycIdRef}
                  onChange={(e) => setKycIdRef(e.target.value)}
                  placeholder="SL-NIN or OARG Reg #"
                  className="w-full h-11 px-3 rounded-xl border border-border bg-surface font-mono text-sm text-ink"
                />
              </div>
              <button
                type="submit"
                disabled={savingKyc}
                className="w-full h-11 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
              >
                {savingKyc ? 'Verifying...' : 'Complete Verification'}
              </button>
            </form>
          </div>
        </div>
      )}

      {modalType && (
        <Suspense fallback={null}>
          <WalletActionModal
            type={modalType}
            availableBalance={user.balance}
            user={user}
            onClose={() => setModalType(null)}
            onUpdated={(next, msg) => onSnapshotUpdate(next, msg)}
          />
        </Suspense>
      )}
    </div>
  );
};

interface InsightCardProps {
  inflow: number;
  outflow: number;
  deposited: number;
  escrow: number;
  cardsTotal: number;
  onLoadCard: () => void;
  onAddMoney: () => void;
  onEscrow: () => void;
  onViewAll: () => void;
}

const InsightCard: React.FC<InsightCardProps> = ({
  inflow,
  outflow,
  deposited,
  escrow,
  cardsTotal,
  onLoadCard,
  onAddMoney,
  onEscrow,
  onViewAll,
}) => {
  return (
    <section className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-lg font-bold text-ink">Insight</h2>
        <button
          type="button"
          onClick={onViewAll}
          className="text-xs font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap"
        >
          View all &gt;
        </button>
      </div>

      {/* Incomes vs Spending */}
      <div className="grid grid-cols-2 gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <span className="w-10 h-10 rounded-full bg-success-soft text-success flex items-center justify-center shrink-0">
            <span className="material-symbols-outlined text-[18px]">south</span>
          </span>
          <div className="min-w-0">
            <div className="text-xs text-ink-muted">Incomes</div>
            <div className="font-mono text-sm sm:text-base font-bold text-ink tabular-nums truncate">
              +{formatSLE(inflow)}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3 min-w-0">
          <span className="w-10 h-10 rounded-full bg-primary-soft text-primary flex items-center justify-center shrink-0">
            <span className="material-symbols-outlined text-[18px]">north</span>
          </span>
          <div className="min-w-0">
            <div className="text-xs text-ink-muted">Spending</div>
            <div className="font-mono text-sm sm:text-base font-bold text-ink tabular-nums truncate">
              -{formatSLE(outflow)}
            </div>
          </div>
        </div>
      </div>

      {/* Midnight Indigo Cash-Flow Summary Strip */}
      <div className="rounded-2xl bg-gradient-to-r from-[#121836] via-[#1B2659] to-[#263580] text-white p-4 grid grid-cols-3 gap-2">
        <button
          type="button"
          onClick={onAddMoney}
          className="text-left cursor-pointer hover:opacity-90 min-w-0"
        >
          <div className="font-mono text-xs sm:text-sm font-bold tabular-nums truncate">
            {formatSLE(deposited)}
          </div>
          <div className="text-[11px] text-amber-300/90 mt-0.5">Add Money</div>
        </button>

        <button
          type="button"
          onClick={onEscrow}
          className="text-left cursor-pointer hover:opacity-90 min-w-0"
        >
          <div className="font-mono text-xs sm:text-sm font-bold tabular-nums truncate">
            {formatSLE(escrow)}
          </div>
          <div className="text-[11px] text-amber-300/90 mt-0.5">In Escrow</div>
        </button>

        <button
          type="button"
          onClick={onLoadCard}
          className="text-left cursor-pointer hover:opacity-90 min-w-0"
        >
          <div className="font-mono text-xs sm:text-sm font-bold tabular-nums truncate">
            {formatSLE(cardsTotal)}
          </div>
          <div className="text-[11px] text-amber-300/90 mt-0.5">Load Card</div>
        </button>
      </div>
    </section>
  );
};
