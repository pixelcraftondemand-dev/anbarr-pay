import React, { useEffect, useMemo, useState } from 'react';
import { AuthGate } from '../AuthGate';
import { ComingSoon } from '../ComingSoon';
import { FEATURES } from '../../lib/features';
import { SecurityChallengeContext, SecurityChallengeModal } from '../SecurityChallengeModal';
import {
  api,
  formatCardMoney,
  formatShortDate,
  formatSLE,
  txTypeLabel,
} from '../../lib/api';
import {
  CardCatalogResponse,
  CardCurrency,
  LedgerTransaction,
  ScreenId,
  VirtualCard,
  WorkspaceSnapshot,
} from '../../types';

interface CardsScreenProps {
  snapshot: WorkspaceSnapshot | null;
  onAuthSuccess: (snapshot: WorkspaceSnapshot) => void;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, toast?: string) => void;
  onNavigate?: (screen: ScreenId) => void;
  onSelectTransaction?: (tx: LedgerTransaction) => void;
}

const BRANCH_LOCATIONS = [
  'Freetown — Siaka Stevens Flagship Branch',
  'Freetown — Lumley Beach Road Center',
  'Bo — Bojon Street Service Branch',
  'Kenema — Hangha Road Branch',
  'Makeni — Azzolini Highway Branch',
];

const ISSUING_BANKS = [
  'Rokel Commercial Bank',
  'Sierra Leone Commercial Bank (SLCB)',
  'Ecobank Sierra Leone',
  'UBA Sierra Leone',
  'Zenith Bank Sierra Leone',
  'Guaranty Trust Bank (GTBank)',
  'Access Bank Sierra Leone',
  'Polaris Bank / Vulte',
];

const DEFAULT_FX_SLE_PER_USD = 22.5;

function cardSurfaceClass(card: VirtualCard): string {
  if (card.frozen) {
    return 'bg-gradient-to-br from-slate-700 via-slate-600 to-slate-500';
  }
  switch (card.tier) {
    case 'black':
      return 'bg-gradient-to-br from-zinc-950 via-zinc-900 to-neutral-800 border border-amber-400/30';
    case 'platinum':
      return 'bg-gradient-to-br from-slate-700 via-slate-600 to-slate-500';
    case 'basic':
      return 'bg-gradient-to-br from-[#0F4C5C] via-[#1B6B7D] to-[#2B8A9E]';
    case 'linked_bank':
      return 'bg-gradient-to-br from-[#0F172A] via-[#1E3A5F] to-[#1D4ED8]';
    case 'virtual_usd':
      return 'bg-gradient-to-br from-[#1E298B] via-[#3730A3] to-[#4F46E5]';
    case 'virtual_sle':
    default:
      return 'bg-gradient-to-br from-[#37199B] via-[#5E17EB] to-[#7B2FF7]';
  }
}

function tierDisplayName(card: VirtualCard): string {
  switch (card.tier) {
    case 'virtual_sle':
      return 'Virtual · SLE';
    case 'virtual_usd':
      return 'Virtual · USD';
    case 'basic':
      return 'Physical · Basic';
    case 'platinum':
      return 'Physical · Platinum';
    case 'black':
      return 'Physical · Black';
    case 'linked_bank':
      return 'Bank Card';
  }
}

export const CardsScreen: React.FC<CardsScreenProps> = ({
  snapshot,
  onAuthSuccess,
  onSnapshotUpdate,
  onNavigate,
  onSelectTransaction,
}) => {
  const [view, setView] = useState<'wallet' | 'get_cards'>('wallet');
  const [activeIndex, setActiveIndex] = useState(0);
  const [balanceHidden, setBalanceHidden] = useState(false);
  const [touchStartX, setTouchStartX] = useState<number | null>(null);
  const [showInsightDetail, setShowInsightDetail] = useState(false);

  // Get Cards Catalog & Form State
  const [catalog, setCatalog] = useState<CardCatalogResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [cardModeTab, setCardModeTab] = useState<'virtual' | 'physical'>('virtual');
  const [virtualCurrency, setVirtualCurrency] = useState<CardCurrency>('SLE');
  const [virtualInitialLoad, setVirtualInitialLoad] = useState('50');

  const [physicalFlow, setPhysicalFlow] = useState<'apply' | 'link_bank'>('apply');
  const [selectedTier, setSelectedTier] = useState<'basic' | 'platinum' | 'black'>('basic');
  const [deliveryMethod, setDeliveryMethod] = useState<'delivery' | 'branch_pickup'>('delivery');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [selectedBranch, setSelectedBranch] = useState(BRANCH_LOCATIONS[0]);
  const [physicalInitialLoad, setPhysicalInitialLoad] = useState('0');

  // Link already-issued bank physical card form state
  const [issuingBank, setIssuingBank] = useState(ISSUING_BANKS[0]);
  const [linkedCurrency, setLinkedCurrency] = useState<CardCurrency>('SLE');
  const [linkedCardNumber, setLinkedCardNumber] = useState('');
  const [linkedExpiry, setLinkedExpiry] = useState('');
  const [linkedCvv, setLinkedCvv] = useState('');

  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Active card controls & modals
  const [revealedDetails, setRevealedDetails] = useState<
    Record<string, { fullNumber: string; cvv: string }>
  >({});
  const [scaContext, setScaContext] = useState<SecurityChallengeContext | null>(null);
  const [settingsCardId, setSettingsCardId] = useState<string | null>(null);
  const [fundTarget, setFundTarget] = useState<{
    card: VirtualCard;
    mode: 'fund' | 'unload' | 'limit';
  } | null>(null);
  const [actionAmount, setActionAmount] = useState('');
  const [busyAction, setBusyAction] = useState(false);
  const [updatingSettings, setUpdatingSettings] = useState(false);

  const cards = snapshot?.cards ?? [];
  const safeIndex = cards.length === 0 ? 0 : Math.min(activeIndex, cards.length - 1);
  const activeCard = cards[safeIndex] ?? null;

  const slePerUsd = catalog?.slePerUsd ?? DEFAULT_FX_SLE_PER_USD;

  useEffect(() => {
    if (!snapshot || view !== 'get_cards' || !FEATURES.newCards) return;
    let cancelled = false;
    setCatalogLoading(true);
    api
      .getCardCatalog()
      .then((res) => {
        if (cancelled) return;
        setCatalog(res);
        if (res.virtual.hasSle && !res.virtual.hasUsd) {
          setVirtualCurrency('USD');
        } else if (!res.virtual.hasSle) {
          setVirtualCurrency('SLE');
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load card catalog.');
        }
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [snapshot, view]);

  const cardTransactions = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.transactions.filter(
      (tx) => tx.type === 'card_load' || tx.type === 'card_unload',
    );
  }, [snapshot]);

  const cardTotals = useMemo(() => {
    return cardTransactions.reduce(
      (acc, tx) => {
        if (tx.type === 'card_load') acc.incomes += tx.amount;
        if (tx.type === 'card_unload') acc.spending += tx.amount;
        return acc;
      },
      { incomes: 0, spending: 0 },
    );
  }, [cardTransactions]);

  const sleCardsTotal = useMemo(
    () => cards.filter((c) => c.currency === 'SLE').reduce((sum, c) => sum + c.balance, 0),
    [cards],
  );

  const usdCardsTotal = useMemo(
    () => cards.filter((c) => c.currency === 'USD').reduce((sum, c) => sum + c.balance, 0),
    [cards],
  );

  const virtualOwnedCount = useMemo(
    () => cards.filter((c) => c.cardKind === 'virtual').length,
    [cards],
  );

  const physicalOwnedCount = useMemo(
    () => cards.filter((c) => c.cardKind === 'physical').length,
    [cards],
  );

  if (!snapshot) {
    return (
      <div className="mx-auto max-w-2xl px-4 sm:px-6 py-12">
        <AuthGate
          onSuccess={onAuthSuccess}
          title="Sign in to manage your cards"
          subtitle="Request SLE or USD virtual cards, apply for physical bank cards, or link an existing physical card."
        />
      </div>
    );
  }

  const openGetCards = (initialTab: 'virtual' | 'physical' = 'virtual') => {
    setError(null);
    setCardModeTab(initialTab);
    setView('get_cards');
  };

  const handleRequestVirtualCard = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const loadNum = Number(virtualInitialLoad);
    if (snapshot.user.balance < 60) {
      setError('You need at least SLE 60.00 in your wallet to order a free virtual card.');
      return;
    }
    if (!Number.isFinite(loadNum) || loadNum < 50) {
      setError('Initial card load must be at least SLE 50.00.');
      return;
    }
    if (loadNum > snapshot.user.balance) {
      setError('Initial card load exceeds your available wallet balance.');
      return;
    }

    setCreating(true);
    try {
      const res = await api.createCard({
        requestType: 'virtual',
        currency: virtualCurrency,
        initialLoadSle: loadNum,
      });
      setView('wallet');
      setActiveIndex(0);
      onSnapshotUpdate(
        res.snapshot,
        `Issued free ${virtualCurrency} virtual card (••${res.card.last4})`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to issue virtual card.');
    } finally {
      setCreating(false);
    }
  };

  const handleApplyPhysicalTier = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const tierSpec = catalog?.physicalTiers.find((t) => t.tier === selectedTier);
    const feeSle = tierSpec?.issuanceFeeSle ?? (selectedTier === 'basic' ? 90 : selectedTier === 'platinum' ? 150 : 0);
    const initLoad = Number(physicalInitialLoad || 0);
    if (!Number.isFinite(initLoad) || initLoad < 0) {
      setError('Initial load cannot be negative.');
      return;
    }
    if (feeSle + initLoad > snapshot.user.balance) {
      setError(`Insufficient wallet balance. Required total: ${formatSLE(feeSle + initLoad)}.`);
      return;
    }

    const address =
      deliveryMethod === 'delivery' ? deliveryAddress.trim() : selectedBranch;
    if (address.length < 4) {
      setError('Enter your delivery street address.');
      return;
    }

    setCreating(true);
    try {
      const res = await api.createCard({
        requestType: 'physical_tier',
        tier: selectedTier,
        deliveryMethod,
        deliveryAddress: address,
        initialLoadSle: initLoad,
      });
      setDeliveryAddress('');
      setPhysicalInitialLoad('0');
      setView('wallet');
      setActiveIndex(0);
      onSnapshotUpdate(
        res.snapshot,
        `Ordered ${res.card.label} (••${res.card.last4})`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit physical card application.');
    } finally {
      setCreating(false);
    }
  };

  const handleLinkBankCard = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanDigits = linkedCardNumber.replace(/[\s-]/g, '');
    if (!/^\d{13,19}$/.test(cleanDigits)) {
      setError('Enter a valid 13–19 digit card number.');
      return;
    }
    if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(linkedExpiry.trim())) {
      setError('Enter card expiry in MM/YY format.');
      return;
    }
    if (!/^\d{3,4}$/.test(linkedCvv.trim())) {
      setError('Enter the 3- or 4-digit security code (CVV).');
      return;
    }

    setCreating(true);
    try {
      const res = await api.createCard({
        requestType: 'physical_linked',
        issuingBank: issuingBank.trim(),
        cardNumber: cleanDigits,
        expiry: linkedExpiry.trim(),
        cvv: linkedCvv.trim(),
        currency: linkedCurrency,
      });
      setLinkedCardNumber('');
      setLinkedExpiry('');
      setLinkedCvv('');
      setView('wallet');
      setActiveIndex(0);
      onSnapshotUpdate(res.snapshot, `Linked ${res.card.label} (••${res.card.last4})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to link bank-issued card.');
    } finally {
      setCreating(false);
    }
  };

  const requestCardReveal = (card: VirtualCard, copyAfter = false) => {
    setError(null);
    setScaContext({
      mode: 'action-sca',
      identifier: snapshot.user.handle,
      displayName: snapshot.user.name,
      biometricsEnrolled: snapshot.user.biometricsEnabled,
      action: 'card_reveal',
      target: card.id.toLowerCase(),
      amount: 0,
      title: `Reveal ${card.label}`,
      subtitle: `Verify identity to access card ending ••${card.last4}`,
      onAuthorized: async (scaToken) => {
        const res = await api.revealCardDetails(card.id, scaToken);
        setRevealedDetails((prev) => ({
          ...prev,
          [card.id]: { fullNumber: res.fullNumber, cvv: res.cvv },
        }));
        if (copyAfter && navigator.clipboard) {
          navigator.clipboard.writeText(res.fullNumber);
          onSnapshotUpdate(snapshot, `Copied card number ending ${card.last4}`);
        }
      },
    });
  };

  const handlePatchCard = async (
    card: VirtualCard,
    patch: Parameters<typeof api.updateCard>[1],
    toast: string,
  ) => {
    setUpdatingSettings(true);
    try {
      const res = await api.updateCard(card.id, patch);
      onSnapshotUpdate(res.snapshot, toast);
    } catch (err) {
      onSnapshotUpdate(
        snapshot,
        err instanceof Error ? err.message : 'Could not update card.',
      );
    } finally {
      setUpdatingSettings(false);
    }
  };

  const handleCardAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fundTarget) return;
    setError(null);
    const num = Number(actionAmount);
    if (!Number.isFinite(num) || num <= 0) {
      setError('Enter a valid positive amount.');
      return;
    }

    setBusyAction(true);
    try {
      if (fundTarget.mode === 'fund') {
        const res = await api.fundCard(fundTarget.card.id, num);
        onSnapshotUpdate(
          res.snapshot,
          `Loaded ${formatSLE(num)} onto ${fundTarget.card.label}`,
        );
      } else if (fundTarget.mode === 'unload') {
        const res = await api.unloadCard(fundTarget.card.id, num);
        onSnapshotUpdate(
          res.snapshot,
          `Transferred ${formatCardMoney(num, fundTarget.card.currency)} from ${fundTarget.card.label} to wallet`,
        );
      } else {
        const res = await api.updateCard(fundTarget.card.id, { monthlyLimit: num });
        onSnapshotUpdate(
          res.snapshot,
          `Updated monthly limit for ${fundTarget.card.label}`,
        );
      }
      setFundTarget(null);
      setActionAmount('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const settingsCard = settingsCardId ? cards.find((c) => c.id === settingsCardId) ?? null : null;
  const activeSecret = activeCard ? revealedDetails[activeCard.id] : undefined;

  // ==================== DEDICATED "GET CARDS" SCREEN ====================
  if (view === 'get_cards' && !FEATURES.newCards) {
    return (
      <div className="mx-auto max-w-2xl px-4 sm:px-6 py-6 space-y-4">
        <button
          type="button"
          onClick={() => setView('wallet')}
          className="min-h-[44px] inline-flex items-center gap-2 text-sm font-semibold text-ink cursor-pointer"
        >
          <span className="material-symbols-outlined text-[20px]">arrow_back</span>
          Back to cards
        </button>
        <ComingSoon title="New cards">
          Virtual cards in Leones and dollars, and physical cards you can carry.
        </ComingSoon>
      </div>
    );
  }

  if (view === 'get_cards') {
    const virtualHasSle =
      catalog?.virtual.hasSle ??
      cards.some((c) => c.cardKind === 'virtual' && c.currency === 'SLE');
    const virtualHasUsd =
      catalog?.virtual.hasUsd ??
      cards.some((c) => c.cardKind === 'virtual' && c.currency === 'USD');
    const virtualFull = virtualHasSle && virtualHasUsd;
    const meetsVirtualBalance = snapshot.user.balance >= 60;
    const parsedVirtualLoad = Number(virtualInitialLoad || 0);
    const convertedUsdPreview =
      Number.isFinite(parsedVirtualLoad) && parsedVirtualLoad > 0
        ? Math.floor((parsedVirtualLoad * 100) / slePerUsd) / 100
        : 0;

    const physicalTiers = catalog?.physicalTiers ?? [
      {
        tier: 'basic' as const,
        name: 'Basic Card',
        issuanceFeeSle: 90,
        currency: 'USD' as const,
        network: 'VISA' as const,
        monthlyLimitUsd: 3_000,
        maxBalanceUsd: null,
        invitationOnly: false,
        perks: [
          'Online purchases',
          'Local & international ATM withdrawals',
          'Local & international POS purchases',
        ],
        badgeLabel: 'Standard Physical',
        owned: cards.some((c) => c.cardKind === 'physical' && c.tier === 'basic'),
      },
      {
        tier: 'platinum' as const,
        name: 'Platinum Card',
        issuanceFeeSle: 150,
        currency: 'USD' as const,
        network: 'MASTERCARD' as const,
        monthlyLimitUsd: 4_000,
        maxBalanceUsd: null,
        invitationOnly: false,
        perks: [
          'Online purchases',
          'Local & international ATM withdrawals',
          'Local & international POS purchases',
        ],
        badgeLabel: 'Premium Physical',
        owned: cards.some((c) => c.cardKind === 'physical' && c.tier === 'platinum'),
      },
      {
        tier: 'black' as const,
        name: 'Black Card',
        issuanceFeeSle: 0,
        currency: 'USD' as const,
        network: 'MASTERCARD' as const,
        monthlyLimitUsd: 7_000,
        maxBalanceUsd: 6_000,
        invitationOnly: true,
        perks: [
          'Online purchases',
          'Local & international ATM withdrawals',
          'Local & international POS purchases',
          'Save up to $6,000.00 USD on card',
        ],
        badgeLabel: 'Invitation Only',
        owned: cards.some((c) => c.cardKind === 'physical' && c.tier === 'black'),
      },
    ];

    const blackInvite = catalog?.blackInvitation;
    const selectedTierInfo = physicalTiers.find((t) => t.tier === selectedTier)!;
    const selectedTierBlockedByInvite =
      selectedTierInfo.invitationOnly && !(blackInvite?.invited ?? false);
    const parsedPhysicalInit = Number(physicalInitialLoad || 0);
    const physicalTotalSle =
      selectedTierInfo.issuanceFeeSle +
      (Number.isFinite(parsedPhysicalInit) && parsedPhysicalInit > 0 ? parsedPhysicalInit : 0);

    return (
      <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 py-5 sm:py-8 space-y-6">
        {/* Top Bar: Back + "Get Cards" Title + Wallet Balance */}
        <div className="flex items-center justify-between gap-4 pb-4 border-b border-border">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => {
                setError(null);
                setView('wallet');
              }}
              className="min-h-[44px] min-w-[44px] rounded-2xl border border-border bg-surface-card hover:bg-surface-muted flex items-center justify-center text-ink cursor-pointer shrink-0"
              aria-label="Back to Cards"
            >
              <span className="material-symbols-outlined text-[20px]">arrow_back</span>
            </button>
            <div className="min-w-0">
              <h1 className="font-display text-xl sm:text-2xl font-bold text-ink truncate">
                Get Cards
              </h1>
              <p className="text-xs text-ink-muted">
                Choose a free virtual currency card or a tiered physical bank card
              </p>
            </div>
          </div>

          <div className="text-right shrink-0">
            <div className="text-[11px] text-ink-subtle">Wallet Balance</div>
            <div className="font-mono text-sm sm:text-base font-bold text-ink tabular-nums">
              {formatSLE(snapshot.user.balance)}
            </div>
          </div>
        </div>

        {/* Mode Switcher: Virtual Card | Physical Card */}
        <div className="grid grid-cols-2 gap-2 p-1.5 rounded-2xl bg-surface-muted border border-border max-w-md">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setCardModeTab('virtual');
            }}
            className={`min-h-[44px] px-4 rounded-xl text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              cardModeTab === 'virtual'
                ? 'bg-surface-card text-ink shadow-xs'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            Virtual Cards
          </button>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setCardModeTab('physical');
            }}
            className={`min-h-[44px] px-4 rounded-xl text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              cardModeTab === 'physical'
                ? 'bg-surface-card text-ink shadow-xs'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            Physical Cards
          </button>
        </div>

        {error && (
          <div className="p-3.5 rounded-2xl bg-danger-soft text-danger text-xs sm:text-sm font-medium">
            {error}
          </div>
        )}

        {cardModeTab === 'virtual' ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left: Virtual Card Rules & Currency Picker */}
            <div className="lg:col-span-7 space-y-5">
              <div className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="font-display text-lg font-bold text-ink">
                      Request a Virtual Card
                    </h2>
                    <p className="text-xs text-ink-muted mt-1">
                      Up to 2 virtual cards per account · 1 in Leones (SLE) and 1 in US Dollars (USD)
                    </p>
                  </div>
                  <span className="font-mono text-xs font-semibold text-success shrink-0">
                    Card Fee: Free
                  </span>
                </div>

                {/* Balance Eligibility Banner */}
                <div
                  className={`rounded-2xl border p-4 flex items-center justify-between gap-3 ${
                    meetsVirtualBalance
                      ? 'border-success/30 bg-success-soft/40'
                      : 'border-amber-500/35 bg-amber-500/10'
                  }`}
                >
                  <div className="space-y-0.5 text-xs">
                    <div className="font-bold text-ink">
                      {meetsVirtualBalance
                        ? 'Eligible to order a virtual card'
                        : 'Minimum SLE 60.00 wallet balance required'}
                    </div>
                    <div className="text-ink-muted">
                      Issuance is free (SLE 0.00), with a minimum SLE 50.00 initial card load from your wallet.
                    </div>
                  </div>
                  {!meetsVirtualBalance && onNavigate && (
                    <button
                      type="button"
                      onClick={() => onNavigate('overview')}
                      className="min-h-[40px] px-3.5 rounded-xl bg-primary text-on-primary text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Add Money
                    </button>
                  )}
                </div>

                {/* Currency Choice Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    disabled={virtualHasSle}
                    onClick={() => setVirtualCurrency('SLE')}
                    className={`text-left p-4 rounded-2xl border transition-all min-h-[112px] flex flex-col justify-between ${
                      virtualHasSle
                        ? 'border-border bg-surface-muted/50 opacity-60 cursor-not-allowed'
                        : virtualCurrency === 'SLE'
                          ? 'border-primary bg-primary-soft/35 ring-1 ring-primary cursor-pointer'
                          : 'border-border bg-surface hover:bg-surface-muted cursor-pointer'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-base font-bold text-ink">
                        SLE Virtual Card
                      </span>
                      <span className="font-mono text-xs font-bold text-ink-muted">VISA</span>
                    </div>
                    <div className="text-xs text-ink-muted space-y-1 pt-2">
                      <div>Sierra Leonean Leones · Local &amp; online spend</div>
                      <div className="font-semibold text-ink">
                        {virtualHasSle ? 'Already issued on your profile' : 'Free · Min SLE 50 load'}
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={virtualHasUsd}
                    onClick={() => setVirtualCurrency('USD')}
                    className={`text-left p-4 rounded-2xl border transition-all min-h-[112px] flex flex-col justify-between ${
                      virtualHasUsd
                        ? 'border-border bg-surface-muted/50 opacity-60 cursor-not-allowed'
                        : virtualCurrency === 'USD'
                          ? 'border-primary bg-primary-soft/35 ring-1 ring-primary cursor-pointer'
                          : 'border-border bg-surface hover:bg-surface-muted cursor-pointer'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-base font-bold text-ink">
                        USD Virtual Card
                      </span>
                      <span className="font-mono text-xs font-bold text-ink-muted">MASTERCARD</span>
                    </div>
                    <div className="text-xs text-ink-muted space-y-1 pt-2">
                      <div>US Dollars · Global subscriptions &amp; checkout</div>
                      <div className="font-semibold text-ink">
                        {virtualHasUsd
                          ? 'Already issued on your profile'
                          : `Free · 1 USD = SLE ${slePerUsd.toFixed(2)}`}
                      </div>
                    </div>
                  </button>
                </div>
              </div>
            </div>

            {/* Right: Initial Load & Confirm Virtual Card Order */}
            <form
              onSubmit={handleRequestVirtualCard}
              className="lg:col-span-5 bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4"
            >
              <h3 className="font-display text-base font-bold text-ink">
                {virtualFull ? 'Virtual Card Limit Reached' : `Order ${virtualCurrency} Virtual Card`}
              </h3>

              {virtualFull ? (
                <p className="text-xs text-ink-muted">
                  You already hold both your SLE and USD virtual cards. Switch to Physical Cards to
                  apply for a Basic, Platinum, or Black debit card.
                </p>
              ) : (
                <>
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label htmlFor="virt-load" className="text-xs font-semibold text-ink">
                        Initial Card Load (SLE)
                      </label>
                      <span className="text-xs text-ink-subtle font-mono tabular-nums">
                        Min SLE 50.00
                      </span>
                    </div>
                    <input
                      id="virt-load"
                      type="number"
                      step="0.01"
                      min="50"
                      required
                      value={virtualInitialLoad}
                      onChange={(e) => setVirtualInitialLoad(e.target.value)}
                      className="w-full h-11 px-3 rounded-xl border border-border bg-surface font-mono text-sm font-semibold text-ink tabular-nums focus:outline-none focus:border-primary"
                    />
                    <div className="grid grid-cols-4 gap-2 mt-2.5">
                      {[50, 100, 250, 500].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setVirtualInitialLoad(String(preset))}
                          className="min-h-[38px] rounded-xl border border-border bg-surface hover:bg-surface-muted font-mono text-xs font-semibold text-ink cursor-pointer"
                        >
                          SLE {preset}
                        </button>
                      ))}
                    </div>
                  </div>

                  <dl className="divide-y divide-border text-xs border-t border-b border-border">
                    <div className="py-2.5 flex items-center justify-between">
                      <dt className="text-ink-muted">Card Issuance Fee</dt>
                      <dd className="font-mono font-semibold text-success">SLE 0.00 (Free)</dd>
                    </div>
                    <div className="py-2.5 flex items-center justify-between">
                      <dt className="text-ink-muted">Initial Card Balance</dt>
                      <dd className="font-mono font-semibold text-ink tabular-nums">
                        {virtualCurrency === 'USD'
                          ? `$${convertedUsdPreview.toFixed(2)} USD`
                          : formatSLE(Number.isFinite(parsedVirtualLoad) ? parsedVirtualLoad : 0)}
                      </dd>
                    </div>
                    <div className="py-2.5 flex items-center justify-between">
                      <dt className="text-ink-muted">Monthly Limit</dt>
                      <dd className="font-mono font-semibold text-ink tabular-nums">
                        {virtualCurrency === 'USD' ? '$2,500.00' : 'SLE 25,000.00'}
                      </dd>
                    </div>
                  </dl>

                  <button
                    type="submit"
                    disabled={creating || !meetsVirtualBalance || (virtualCurrency === 'SLE' ? virtualHasSle : virtualHasUsd)}
                    className="w-full min-h-[48px] rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-50 text-on-primary text-sm font-semibold cursor-pointer"
                  >
                    {creating
                      ? 'Issuing Virtual Card...'
                      : `Get Free ${virtualCurrency} Virtual Card`}
                  </button>
                </>
              )}
            </form>
          </div>
        ) : (
          /* PHYSICAL CARDS TAB */
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setPhysicalFlow('apply');
                }}
                className={`min-h-[42px] px-4 rounded-xl border text-xs font-semibold cursor-pointer transition-colors ${
                  physicalFlow === 'apply'
                    ? 'border-primary bg-primary text-on-primary'
                    : 'border-border bg-surface-card text-ink hover:bg-surface-muted'
                }`}
              >
                Apply for Anbarr Card Tiers
              </button>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setPhysicalFlow('link_bank');
                }}
                className={`min-h-[42px] px-4 rounded-xl border text-xs font-semibold cursor-pointer transition-colors ${
                  physicalFlow === 'link_bank'
                    ? 'border-primary bg-primary text-on-primary'
                    : 'border-border bg-surface-card text-ink hover:bg-surface-muted'
                }`}
              >
                Link Bank-Issued Physical Card
              </button>
            </div>

            {physicalFlow === 'apply' ? (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                {/* Left: 3 Physical Card Tiers */}
                <div className="lg:col-span-7 space-y-4">
                  {catalogLoading && !catalog && (
                    <div className="text-xs text-ink-muted">Checking card eligibility...</div>
                  )}

                  {physicalTiers.map((tier) => {
                    const isSelected = selectedTier === tier.tier;
                    const isBlackLocked = tier.invitationOnly && !(blackInvite?.invited ?? false);
                    return (
                      <button
                        key={tier.tier}
                        type="button"
                        onClick={() => {
                          setError(null);
                          setSelectedTier(tier.tier);
                        }}
                        className={`w-full text-left rounded-3xl border p-5 transition-all cursor-pointer space-y-3 ${
                          isSelected
                            ? 'border-primary bg-surface-card ring-1 ring-primary shadow-sm'
                            : 'border-border bg-surface-card hover:bg-surface-muted/40'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-2">
                              <span
                                className={`w-3.5 h-3.5 rounded-full inline-block shrink-0 ${
                                  tier.tier === 'black'
                                    ? 'bg-zinc-900 border border-amber-400'
                                    : tier.tier === 'platinum'
                                      ? 'bg-slate-500'
                                      : 'bg-[#1B6B7D]'
                                }`}
                              />
                              <h3 className="font-display text-base sm:text-lg font-bold text-ink">
                                {tier.name}
                              </h3>
                            </div>
                            <div className="text-xs text-ink-muted mt-0.5">
                              {tier.badgeLabel} · {tier.network} · Spend limit up to $
                              {tier.monthlyLimitUsd.toLocaleString()}
                              {tier.maxBalanceUsd
                                ? ` · Save up to $${tier.maxBalanceUsd.toLocaleString()}`
                                : ''}
                            </div>
                          </div>

                          <div className="text-right shrink-0">
                            <div className="font-mono text-sm sm:text-base font-bold text-ink tabular-nums">
                              {tier.invitationOnly
                                ? isBlackLocked
                                  ? 'Invitation Only'
                                  : 'Invited · Free'
                                : formatSLE(tier.issuanceFeeSle)}
                            </div>
                            <div className="text-[11px] text-ink-subtle">
                              {tier.owned
                                ? 'Already requested'
                                : tier.invitationOnly
                                  ? isBlackLocked
                                    ? 'Locked'
                                    : 'Eligible now'
                                  : 'One-time card fee'}
                            </div>
                          </div>
                        </div>

                        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs text-ink-muted pt-1">
                          {tier.perks.map((perk) => (
                            <li key={perk} className="flex items-center gap-1.5">
                              <span className="material-symbols-outlined text-[15px] text-success shrink-0">
                                check_circle
                              </span>
                              <span>{perk}</span>
                            </li>
                          ))}
                        </ul>

                        {tier.invitationOnly && (
                          <div className="pt-2 border-t border-border text-xs space-y-1.5">
                            <div className="font-semibold text-ink">
                              Invitation Requirements (Financial Status)
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-ink-muted">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`material-symbols-outlined text-[15px] ${
                                    blackInvite?.kycVerified ? 'text-success' : 'text-ink-subtle'
                                  }`}
                                >
                                  {blackInvite?.kycVerified ? 'check_circle' : 'radio_button_unchecked'}
                                </span>
                                <span>Verified KYC (NIN/ID)</span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`material-symbols-outlined text-[15px] ${
                                    blackInvite?.financialStandingMet
                                      ? 'text-success'
                                      : 'text-ink-subtle'
                                  }`}
                                >
                                  {blackInvite?.financialStandingMet
                                    ? 'check_circle'
                                    : 'radio_button_unchecked'}
                                </span>
                                <span>
                                  SLE 5,000 balance or SLE 10,000 settled volume
                                </span>
                              </div>
                            </div>
                            {blackInvite && (
                              <div className="text-[11px] text-ink-subtle font-mono tabular-nums">
                                Current: {formatSLE(blackInvite.currentBalanceSle)} balance ·{' '}
                                {formatSLE(blackInvite.settledVolumeSle)} settled volume
                              </div>
                            )}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Right: Delivery Options & Application Summary */}
                <form
                  onSubmit={handleApplyPhysicalTier}
                  className="lg:col-span-5 bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4"
                >
                  <div className="pb-3 border-b border-border">
                    <h3 className="font-display text-base font-bold text-ink">
                      Apply for {selectedTierInfo.name}
                    </h3>
                    <p className="text-xs text-ink-muted mt-0.5">
                      Doorstep courier delivery or instant branch pickup · Activate on arrival
                    </p>
                  </div>

                  {/* Delivery Mode Toggle */}
                  <div>
                    <div className="text-xs font-semibold text-ink mb-2">Delivery Preference</div>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setDeliveryMethod('delivery')}
                        className={`min-h-[42px] px-3 rounded-xl border text-xs font-semibold cursor-pointer ${
                          deliveryMethod === 'delivery'
                            ? 'border-primary bg-primary-soft/35 text-ink'
                            : 'border-border bg-surface text-ink-muted hover:text-ink'
                        }`}
                      >
                        Doorstep Delivery
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeliveryMethod('branch_pickup')}
                        className={`min-h-[42px] px-3 rounded-xl border text-xs font-semibold cursor-pointer ${
                          deliveryMethod === 'branch_pickup'
                            ? 'border-primary bg-primary-soft/35 text-ink'
                            : 'border-border bg-surface text-ink-muted hover:text-ink'
                        }`}
                      >
                        Branch Pickup
                      </button>
                    </div>
                  </div>

                  {deliveryMethod === 'delivery' ? (
                    <div>
                      <label htmlFor="phys-addr" className="block text-xs font-semibold text-ink mb-1.5">
                        Delivery Street Address
                      </label>
                      <input
                        id="phys-addr"
                        type="text"
                        required
                        value={deliveryAddress}
                        onChange={(e) => setDeliveryAddress(e.target.value)}
                        placeholder="e.g. 24 Wilkinson Road, Freetown"
                        className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                      />
                    </div>
                  ) : (
                    <div>
                      <label htmlFor="phys-branch" className="block text-xs font-semibold text-ink mb-1.5">
                        Partner Branch Location
                      </label>
                      <select
                        id="phys-branch"
                        value={selectedBranch}
                        onChange={(e) => setSelectedBranch(e.target.value)}
                        className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                      >
                        {BRANCH_LOCATIONS.map((branch) => (
                          <option key={branch} value={branch}>
                            {branch}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label htmlFor="phys-init" className="text-xs font-semibold text-ink">
                        Optional Initial Load (SLE)
                      </label>
                      <span className="text-[11px] font-mono text-ink-subtle tabular-nums">
                        1 USD = SLE {slePerUsd.toFixed(2)}
                      </span>
                    </div>
                    <input
                      id="phys-init"
                      type="number"
                      step="0.01"
                      min="0"
                      value={physicalInitialLoad}
                      onChange={(e) => setPhysicalInitialLoad(e.target.value)}
                      className="w-full h-11 px-3 rounded-xl border border-border bg-surface font-mono text-sm font-semibold text-ink tabular-nums focus:outline-none focus:border-primary"
                    />
                  </div>

                  <dl className="divide-y divide-border text-xs border-t border-b border-border">
                    <div className="py-2 flex items-center justify-between">
                      <dt className="text-ink-muted">Physical Card Price</dt>
                      <dd className="font-mono font-semibold text-ink tabular-nums">
                        {selectedTierInfo.issuanceFeeSle > 0
                          ? formatSLE(selectedTierInfo.issuanceFeeSle)
                          : 'SLE 0.00 (Invited)'}
                      </dd>
                    </div>
                    <div className="py-2 flex items-center justify-between">
                      <dt className="text-ink-muted">Card Spend Limit</dt>
                      <dd className="font-mono font-semibold text-ink tabular-nums">
                        ${selectedTierInfo.monthlyLimitUsd.toLocaleString()} USD
                      </dd>
                    </div>
                    {selectedTierInfo.maxBalanceUsd && (
                      <div className="py-2 flex items-center justify-between">
                        <dt className="text-ink-muted">Max Card Savings</dt>
                        <dd className="font-mono font-semibold text-ink tabular-nums">
                          ${selectedTierInfo.maxBalanceUsd.toLocaleString()} USD
                        </dd>
                      </div>
                    )}
                    <div className="py-2 flex items-center justify-between">
                      <dt className="font-semibold text-ink">Total Wallet Debit</dt>
                      <dd className="font-mono font-bold text-ink tabular-nums">
                        {formatSLE(physicalTotalSle)}
                      </dd>
                    </div>
                  </dl>

                  {selectedTierBlockedByInvite && (
                    <div className="rounded-2xl bg-surface-muted p-3 text-xs text-ink-muted">
                      {blackInvite?.summary ||
                        'Black Card requires Verified KYC and SLE 5,000 wallet balance or SLE 10,000 settled volume.'}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={
                      creating ||
                      selectedTierInfo.owned ||
                      selectedTierBlockedByInvite ||
                      physicalTotalSle > snapshot.user.balance
                    }
                    className="w-full min-h-[48px] rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-50 text-on-primary text-sm font-semibold cursor-pointer"
                  >
                    {creating
                      ? 'Submitting Request...'
                      : selectedTierInfo.owned
                        ? `${selectedTierInfo.name} Already Requested`
                        : selectedTierBlockedByInvite
                          ? 'Invitation Required'
                          : selectedTier === 'black'
                            ? 'Claim Invited Black Card'
                            : `Order ${selectedTierInfo.name} (${formatSLE(selectedTierInfo.issuanceFeeSle)})`}
                  </button>
                </form>
              </div>
            ) : (
              /* LINK ALREADY-ISSUED BANK PHYSICAL CARD */
              <form
                onSubmit={handleLinkBankCard}
                className="max-w-xl bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4"
              >
                <div>
                  <h2 className="font-display text-lg font-bold text-ink">
                    Link Bank-Issued Physical Card
                  </h2>
                  <p className="text-xs text-ink-muted mt-1">
                    Already have a physical debit or prepaid card issued by your bank? Connect it
                    to view masked details and manage controls in one place.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="lnk-bank" className="block text-xs font-semibold text-ink mb-1.5">
                      Issuing Bank
                    </label>
                    <select
                      id="lnk-bank"
                      value={issuingBank}
                      onChange={(e) => setIssuingBank(e.target.value)}
                      className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                    >
                      {ISSUING_BANKS.map((bank) => (
                        <option key={bank} value={bank}>
                          {bank}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="lnk-curr" className="block text-xs font-semibold text-ink mb-1.5">
                      Card Currency
                    </label>
                    <select
                      id="lnk-curr"
                      value={linkedCurrency}
                      onChange={(e) => setLinkedCurrency(e.target.value as CardCurrency)}
                      className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                    >
                      <option value="SLE">SLE (Leones)</option>
                      <option value="USD">USD (US Dollars)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label htmlFor="lnk-pan" className="block text-xs font-semibold text-ink mb-1.5">
                    Physical Card Number
                  </label>
                  <input
                    id="lnk-pan"
                    type="text"
                    inputMode="numeric"
                    required
                    value={linkedCardNumber}
                    onChange={(e) => setLinkedCardNumber(e.target.value)}
                    placeholder="4532 0192 8374 5501"
                    className="w-full h-11 px-3 rounded-xl border border-border bg-surface font-mono text-sm text-ink tabular-nums focus:outline-none focus:border-primary"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="lnk-exp" className="block text-xs font-semibold text-ink mb-1.5">
                      Expiry (MM/YY)
                    </label>
                    <input
                      id="lnk-exp"
                      type="text"
                      required
                      maxLength={5}
                      value={linkedExpiry}
                      onChange={(e) => setLinkedExpiry(e.target.value)}
                      placeholder="08/28"
                      className="w-full h-11 px-3 rounded-xl border border-border bg-surface font-mono text-sm text-ink tabular-nums focus:outline-none focus:border-primary"
                    />
                  </div>
                  <div>
                    <label htmlFor="lnk-cvv" className="block text-xs font-semibold text-ink mb-1.5">
                      CVV
                    </label>
                    <input
                      id="lnk-cvv"
                      type="password"
                      inputMode="numeric"
                      required
                      maxLength={4}
                      value={linkedCvv}
                      onChange={(e) => setLinkedCvv(e.target.value)}
                      placeholder="•••"
                      className="w-full h-11 px-3 rounded-xl border border-border bg-surface font-mono text-sm text-ink tabular-nums focus:outline-none focus:border-primary"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={creating}
                  className="w-full min-h-[48px] rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-50 text-on-primary text-sm font-semibold cursor-pointer"
                >
                  {creating ? 'Linking Physical Card...' : 'Link Bank-Issued Card'}
                </button>
              </form>
            )}
          </div>
        )}
      </div>
    );
  }

  // ==================== MAIN CARDS SCREEN (EMPTY STATE OR CAROUSEL) ====================
  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-5 sm:py-8">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
        {/* LEFT COLUMN: Empty "+" State OR Focused Card Carousel + Actions */}
        <div className="lg:col-span-5 space-y-5">
          {!activeCard && !FEATURES.newCards ? (
            /* Cards are not on sale yet: say so here, instead of a button that opens an empty page. */
            <ComingSoon title="Anbarr Pay cards">
              Virtual cards in Leones and dollars, and physical cards you can carry. Until then, send money
              and pay bills straight from your wallet.
            </ComingSoon>
          ) : !activeCard ? (
            /* Empty State: Plus Sign + "Get a card" underneath */
            <button
              type="button"
              onClick={() => openGetCards('virtual')}
              className="w-full min-h-[224px] rounded-3xl border-2 border-dashed border-border-strong bg-surface-card hover:bg-surface-muted/60 transition-colors p-6 flex flex-col items-center justify-center gap-3 text-center cursor-pointer group"
            >
              <span className="w-14 h-14 rounded-full bg-primary-soft text-primary group-hover:scale-105 transition-transform flex items-center justify-center">
                <span className="material-symbols-outlined text-[28px]">add</span>
              </span>
              <span className="text-sm font-semibold text-ink">Get a card</span>
            </button>
          ) : (
            <>
              {/* Stacked Card Carousel */}
              <div className="space-y-3">
                <div className="relative pr-2.5">
                  {cards.length > 1 && (
                    <div
                      aria-hidden="true"
                      className="absolute inset-y-3 right-0 left-4 rounded-3xl bg-[#7B2FF7]/20 dark:bg-[#7B2FF7]/30 pointer-events-none"
                    />
                  )}

                  <div
                    onTouchStart={(e) => setTouchStartX(e.changedTouches[0]?.clientX ?? null)}
                    onTouchEnd={(e) => {
                      if (touchStartX === null || cards.length < 2) return;
                      const endX = e.changedTouches[0]?.clientX ?? touchStartX;
                      const delta = endX - touchStartX;
                      if (delta < -40) setActiveIndex((i) => Math.min(cards.length - 1, i + 1));
                      if (delta > 40) setActiveIndex((i) => Math.max(0, i - 1));
                      setTouchStartX(null);
                    }}
                    className={`relative rounded-3xl p-6 text-white shadow-lg overflow-hidden min-h-[212px] flex flex-col justify-between transition-colors ${cardSurfaceClass(
                      activeCard,
                    )}`}
                  >
                    <div
                      aria-hidden="true"
                      className="absolute -right-10 -bottom-14 w-44 h-44 rounded-full bg-white/10 pointer-events-none"
                    />

                    {/* Top Row: Chip + See Current Balance + Card Tier Label */}
                    <div className="relative flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <span
                          aria-hidden="true"
                          className="w-10 h-7 rounded-md bg-white/25 border border-white/25 inline-flex items-center justify-center shrink-0 mt-0.5"
                        >
                          <span className="w-6 h-4 border border-white/40 rounded-[2px]" />
                        </span>

                        <div className="min-w-0">
                          {activeCard.tier === 'linked_bank' ? (
                            <div className="text-xs text-white/85">
                              {activeCard.issuingBank || 'Bank-Issued Card'}
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setBalanceHidden((h) => !h)}
                              className="inline-flex items-center gap-1.5 text-xs text-white/85 hover:text-white cursor-pointer"
                            >
                              <span>See current balance</span>
                            </button>
                          )}

                          {activeCard.tier === 'linked_bank' ? (
                            <div className="mt-1 text-sm font-semibold text-white">
                              External {activeCard.currency} Physical Card
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setBalanceHidden((h) => !h)}
                              className="mt-1 flex items-center gap-2 font-mono text-lg sm:text-xl font-bold tracking-tight tabular-nums cursor-pointer"
                            >
                              <span className="material-symbols-outlined text-[17px] text-white/85">
                                {balanceHidden ? 'visibility_off' : 'visibility'}
                              </span>
                              <span>
                                {balanceHidden
                                  ? `${activeCard.currency} •••••`
                                  : formatCardMoney(activeCard.balance, activeCard.currency)}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="text-xs font-medium text-white/90">
                          {activeCard.frozen
                            ? 'Frozen'
                            : activeCard.deliveryStatus === 'ordered'
                              ? 'Pending Delivery'
                              : tierDisplayName(activeCard)}
                        </div>
                        <div className="text-[11px] text-white/75 truncate max-w-[120px] mt-0.5">
                          {activeCard.label}
                        </div>
                      </div>
                    </div>

                    {/* Bottom Row: Masked Number + Cardholder Name + Network Mark */}
                    <div className="relative flex items-end justify-between gap-3 pt-6">
                      <div className="min-w-0 space-y-1">
                        <div className="font-mono text-base sm:text-lg font-semibold tracking-wider tabular-nums">
                          {activeSecret ? activeSecret.fullNumber : `•••• ${activeCard.last4}`}
                        </div>
                        <div className="text-xs sm:text-sm font-semibold tracking-wide text-white/95 truncate uppercase">
                          {snapshot.user.name}
                        </div>
                        {activeSecret && (
                          <div className="font-mono text-[11px] text-white/80 tabular-nums">
                            EXP {activeCard.expiry} · CVV {activeSecret.cvv}
                          </div>
                        )}
                      </div>

                      <div className="text-right shrink-0 select-none">
                        <span className="font-display text-xl sm:text-2xl font-extrabold italic tracking-tight text-white/95">
                          {activeCard.network}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Carousel Dots + Add New Card (+) -> Opens Get Cards screen */}
                <div className="flex items-center justify-center gap-2" role="tablist" aria-label="Select card">
                  {cards.map((card, idx) => (
                    <button
                      key={card.id}
                      type="button"
                      role="tab"
                      aria-selected={safeIndex === idx}
                      aria-label={`Select ${card.label} ending ${card.last4}`}
                      onClick={() => setActiveIndex(idx)}
                      className={`h-2.5 rounded-full transition-all cursor-pointer ${
                        safeIndex === idx
                          ? 'w-5 bg-ink'
                          : 'w-2.5 border border-border-strong bg-transparent hover:bg-surface-muted'
                      }`}
                    />
                  ))}
                  <button
                    type="button"
                    aria-label="Get a new card"
                    onClick={() => openGetCards('virtual')}
                    className="w-7 h-7 rounded-full border border-border-strong text-ink-muted hover:text-ink hover:border-ink flex items-center justify-center cursor-pointer transition-colors"
                  >
                    <span className="material-symbols-outlined text-[16px]">add</span>
                  </button>
                </div>
              </div>

              {/* 3 Clean Action Buttons: Load Card, Transfer, Settings */}
              <div className="grid grid-cols-3 gap-2.5">
                <button
                  type="button"
                  disabled={activeCard.tier === 'linked_bank'}
                  onClick={() => {
                    setError(null);
                    setActionAmount('');
                    setFundTarget({ card: activeCard, mode: 'fund' });
                  }}
                  className="min-h-[44px] px-3 rounded-2xl bg-surface-muted hover:bg-border/50 disabled:opacity-45 text-ink text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
                >
                  <span className="material-symbols-outlined text-[17px] text-ink-muted">
                    add_card
                  </span>
                  <span>Load Card</span>
                </button>

                <button
                  type="button"
                  disabled={activeCard.tier === 'linked_bank'}
                  onClick={() => {
                    setError(null);
                    setActionAmount('');
                    setFundTarget({ card: activeCard, mode: 'unload' });
                  }}
                  className="min-h-[44px] px-3 rounded-2xl bg-surface-muted hover:bg-border/50 disabled:opacity-45 text-ink text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
                >
                  <span className="material-symbols-outlined text-[17px] text-ink-muted">
                    send
                  </span>
                  <span>Transfer</span>
                </button>

                <button
                  type="button"
                  onClick={() => setSettingsCardId(activeCard.id)}
                  className="min-h-[44px] px-3 rounded-2xl bg-surface-muted hover:bg-border/50 text-ink text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <span className="material-symbols-outlined text-[17px] text-ink-muted">
                    settings
                  </span>
                  <span>Settings</span>
                </button>
              </div>
            </>
          )}
        </div>

        {/* RIGHT COLUMN: Calm Insight Section + Transactions List. Hidden until there is a card
            or a card payment, so a new customer is not shown two panels of zeros. */}
        {(cards.length > 0 || cardTransactions.length > 0) && (
        <div className="lg:col-span-7 space-y-6">
          {/* Insight Block */}
          <section className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold text-ink">Insight</h2>
              <button
                type="button"
                onClick={() => {
                  if (onNavigate) onNavigate('overview');
                  else setShowInsightDetail((d) => !d);
                }}
                className="min-h-[36px] px-2 text-xs font-semibold text-ink hover:text-primary inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
              >
                <span>View all &gt;</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-10 h-10 rounded-full bg-success-soft text-success flex items-center justify-center shrink-0">
                  <span className="material-symbols-outlined text-[18px]">south</span>
                </span>
                <div className="min-w-0">
                  <div className="text-xs text-ink-muted">Card Loads</div>
                  <div className="font-mono text-sm sm:text-base font-bold text-ink tabular-nums truncate">
                    +{formatSLE(cardTotals.incomes)}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-3 min-w-0">
                <span className="w-10 h-10 rounded-full bg-primary-soft text-primary flex items-center justify-center shrink-0">
                  <span className="material-symbols-outlined text-[18px]">north</span>
                </span>
                <div className="min-w-0">
                  <div className="text-xs text-ink-muted">Returned</div>
                  <div className="font-mono text-sm sm:text-base font-bold text-ink tabular-nums truncate">
                    -{formatSLE(cardTotals.spending)}
                  </div>
                </div>
              </div>
            </div>

            {/* Clean Card Budget & Limits Strip */}
            <div className="relative rounded-2xl bg-gradient-to-r from-[#2D7F9D] via-[#4C98B2] to-[#74B6CB] text-white px-4 py-4">
              <div className="grid grid-cols-3 gap-2 pr-8">
                <div className="min-w-0">
                  <div className="font-mono text-xs sm:text-sm font-bold tabular-nums truncate">
                    {activeCard
                      ? activeCard.tier === 'linked_bank'
                        ? 'Bank Managed'
                        : formatCardMoney(activeCard.balance, activeCard.currency)
                      : formatSLE(0)}
                  </div>
                  <div className="text-[11px] text-white/85 mt-0.5">Card Balance</div>
                </div>

                <div className="min-w-0">
                  <div className="font-mono text-xs sm:text-sm font-bold tabular-nums truncate">
                    {activeCard
                      ? formatCardMoney(activeCard.monthlyLimit, activeCard.currency)
                      : 'SLE 0.00'}
                  </div>
                  <div className="text-[11px] text-white/85 mt-0.5">Monthly Cap</div>
                </div>

                <div className="min-w-0">
                  <div className="font-mono text-xs sm:text-sm font-bold tabular-nums truncate">
                    {virtualOwnedCount}/2 V · {physicalOwnedCount} P
                  </div>
                  <div className="text-[11px] text-white/85 mt-0.5">Active Cards</div>
                </div>
              </div>

              <button
                type="button"
                aria-label="Toggle card breakdown"
                onClick={() => setShowInsightDetail((d) => !d)}
                className="absolute right-2 bottom-2 w-8 h-8 rounded-full bg-white text-[#2D7F9D] flex items-center justify-center shadow-xs cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">
                  {showInsightDetail ? 'expand_less' : 'expand_more'}
                </span>
              </button>
            </div>

            {showInsightDetail && (
              <div className="pt-2 border-t border-border flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                <span>
                  {virtualOwnedCount} virtual (max 1 SLE + 1 USD) · {physicalOwnedCount} physical
                </span>
                <span className="font-mono font-semibold text-ink tabular-nums">
                  {formatSLE(sleCardsTotal)} · ${usdCardsTotal.toFixed(2)} USD
                </span>
              </div>
            )}
          </section>

          {/* Transactions Block */}
          <section className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold text-ink">Transactions</h2>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('overview')}
                  className="min-h-[36px] px-2 text-xs font-semibold text-ink hover:text-primary cursor-pointer whitespace-nowrap"
                >
                  View all &gt;
                </button>
              )}
            </div>

            {cardTransactions.length === 0 ? (
              <div className="rounded-2xl bg-surface-muted px-4 py-4 flex items-center gap-3 text-xs text-ink-muted">
                <span className="material-symbols-outlined text-[20px] text-ink-subtle">
                  credit_card
                </span>
                <span>No transactions yet</span>
              </div>
            ) : (
              <div className="divide-y divide-border">
                {cardTransactions.slice(0, 6).map((tx) => (
                  <button
                    key={tx.id}
                    type="button"
                    onClick={() => {
                      if (onSelectTransaction && onNavigate) {
                        onSelectTransaction(tx);
                        onNavigate('receipt');
                      }
                    }}
                    className="w-full py-3 px-2 -mx-2 rounded-2xl hover:bg-surface-muted/70 transition-colors flex items-center justify-between gap-3 text-left cursor-pointer min-h-[56px]"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                          tx.type === 'card_unload'
                            ? 'bg-success-soft text-success'
                            : 'bg-primary-soft text-primary'
                        }`}
                      >
                        <span className="material-symbols-outlined text-[18px]">
                          credit_card
                        </span>
                      </span>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-ink truncate">
                          {tx.counterpartyName}
                        </div>
                        <div className="text-xs text-ink-muted">
                          {txTypeLabel(tx.type)} · {formatShortDate(tx.createdAt)}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`font-mono text-sm font-bold tabular-nums shrink-0 ${
                        tx.type === 'card_unload' ? 'text-success' : 'text-ink'
                      }`}
                    >
                      {tx.type === 'card_unload' ? '+' : '-'}
                      {formatSLE(tx.amount)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
        )}
      </div>

      {/* Modal: Card Settings (Reveal/Copy PAN, Activate Physical, Channels, Limit, Freeze) */}
      {settingsCard && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-border">
              <div>
                <h2 className="font-display text-lg font-bold text-ink">
                  {settingsCard.label}
                </h2>
                <p className="text-xs font-mono text-ink-muted mt-0.5">
                  •••• {settingsCard.last4} · EXP {settingsCard.expiry} ·{' '}
                  {settingsCard.frozen
                    ? 'Frozen'
                    : settingsCard.deliveryStatus === 'ordered'
                      ? 'Pending Delivery'
                      : 'Active'}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setSettingsCardId(null)}
                className="w-9 h-9 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>

            {settingsCard.cardKind === 'physical' && settingsCard.deliveryStatus !== 'active' && (
              <div className="rounded-2xl border border-primary/30 bg-primary-soft/30 p-3.5 flex items-center justify-between gap-3">
                <div className="text-xs space-y-0.5">
                  <div className="font-bold text-ink">Card Awaiting Activation</div>
                  <div className="text-ink-muted">
                    {settingsCard.deliveryMethod === 'branch_pickup'
                      ? `Pickup: ${settingsCard.deliveryAddress}`
                      : `Delivering to: ${settingsCard.deliveryAddress}`}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={updatingSettings}
                  onClick={() =>
                    void handlePatchCard(
                      settingsCard,
                      { activate: true },
                      `${settingsCard.label} activated for ATM, POS & online spend`,
                    )
                  }
                  className="min-h-[38px] px-3 rounded-xl bg-primary text-on-primary text-xs font-semibold cursor-pointer shrink-0"
                >
                  Activate Card
                </button>
              </div>
            )}

            <div className="divide-y divide-border text-sm">
              {/* Reveal / Hide Details */}
              <div className="py-3 flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-ink">Card Number &amp; CVV</div>
                  <div className="text-xs text-ink-muted">
                    {revealedDetails[settingsCard.id]
                      ? `${revealedDetails[settingsCard.id].fullNumber} · CVV ${revealedDetails[settingsCard.id].cvv}`
                      : 'Protected by PIN or biometric check'}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      if (revealedDetails[settingsCard.id]) {
                        setRevealedDetails((prev) => {
                          const next = { ...prev };
                          delete next[settingsCard.id];
                          return next;
                        });
                      } else {
                        requestCardReveal(settingsCard, false);
                      }
                    }}
                    className="min-h-[38px] px-3 rounded-xl border border-border hover:bg-surface-muted text-xs font-semibold text-primary cursor-pointer"
                  >
                    {revealedDetails[settingsCard.id] ? 'Hide' : 'Reveal'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const sec = revealedDetails[settingsCard.id];
                      if (sec?.fullNumber) {
                        if (navigator.clipboard) navigator.clipboard.writeText(sec.fullNumber);
                        onSnapshotUpdate(snapshot, `Copied card number ending ${settingsCard.last4}`);
                      } else {
                        requestCardReveal(settingsCard, true);
                      }
                    }}
                    className="min-h-[38px] px-3 rounded-xl border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer"
                  >
                    Copy
                  </button>
                </div>
              </div>

              {/* Channel Permissions (Online, ATM, POS, International) */}
              <div className="py-3 space-y-2.5">
                <div className="font-semibold text-ink">Spending Channels</div>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <button
                    type="button"
                    disabled={updatingSettings}
                    onClick={() =>
                      void handlePatchCard(
                        settingsCard,
                        { allowOnline: !settingsCard.allowOnline },
                        `Online purchases ${!settingsCard.allowOnline ? 'enabled' : 'disabled'}`,
                      )
                    }
                    className={`min-h-[38px] px-3 rounded-xl border font-semibold cursor-pointer flex items-center justify-between ${
                      settingsCard.allowOnline
                        ? 'border-primary bg-primary-soft/30 text-ink'
                        : 'border-border bg-surface text-ink-muted'
                    }`}
                  >
                    <span>Online</span>
                    <span>{settingsCard.allowOnline ? 'On' : 'Off'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={updatingSettings}
                    onClick={() =>
                      void handlePatchCard(
                        settingsCard,
                        { allowInternational: !settingsCard.allowInternational },
                        `International spend ${!settingsCard.allowInternational ? 'enabled' : 'disabled'}`,
                      )
                    }
                    className={`min-h-[38px] px-3 rounded-xl border font-semibold cursor-pointer flex items-center justify-between ${
                      settingsCard.allowInternational
                        ? 'border-primary bg-primary-soft/30 text-ink'
                        : 'border-border bg-surface text-ink-muted'
                    }`}
                  >
                    <span>International</span>
                    <span>{settingsCard.allowInternational ? 'On' : 'Off'}</span>
                  </button>

                  {settingsCard.cardKind === 'physical' && (
                    <>
                      <button
                        type="button"
                        disabled={updatingSettings}
                        onClick={() =>
                          void handlePatchCard(
                            settingsCard,
                            { allowAtm: !settingsCard.allowAtm },
                            `ATM withdrawals ${!settingsCard.allowAtm ? 'enabled' : 'disabled'}`,
                          )
                        }
                        className={`min-h-[38px] px-3 rounded-xl border font-semibold cursor-pointer flex items-center justify-between ${
                          settingsCard.allowAtm
                            ? 'border-primary bg-primary-soft/30 text-ink'
                            : 'border-border bg-surface text-ink-muted'
                        }`}
                      >
                        <span>ATM Cash</span>
                        <span>{settingsCard.allowAtm ? 'On' : 'Off'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={updatingSettings}
                        onClick={() =>
                          void handlePatchCard(
                            settingsCard,
                            { allowPos: !settingsCard.allowPos },
                            `POS terminals ${!settingsCard.allowPos ? 'enabled' : 'disabled'}`,
                          )
                        }
                        className={`min-h-[38px] px-3 rounded-xl border font-semibold cursor-pointer flex items-center justify-between ${
                          settingsCard.allowPos
                            ? 'border-primary bg-primary-soft/30 text-ink'
                            : 'border-border bg-surface text-ink-muted'
                        }`}
                      >
                        <span>POS Swipe</span>
                        <span>{settingsCard.allowPos ? 'On' : 'Off'}</span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Monthly Spend Limit */}
              <div className="py-3 flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-ink">Monthly Spend Limit</div>
                  <div className="font-mono text-xs text-ink-muted tabular-nums">
                    {formatCardMoney(settingsCard.monthlyLimit, settingsCard.currency)}
                    {settingsCard.maxBalance
                      ? ` · Max Save $${settingsCard.maxBalance.toLocaleString()}`
                      : ''}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsCardId(null);
                    setError(null);
                    setActionAmount(String(settingsCard.monthlyLimit));
                    setFundTarget({ card: settingsCard, mode: 'limit' });
                  }}
                  className="min-h-[38px] px-3 rounded-xl border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer"
                >
                  Edit Limit
                </button>
              </div>

              {/* Freeze / Unfreeze */}
              <div className="py-3 flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-ink">
                    {settingsCard.frozen ? 'Unfreeze Card' : 'Freeze Card'}
                  </div>
                  <div className="text-xs text-ink-muted">
                    {settingsCard.frozen
                      ? 'Resume card payments immediately'
                      : 'Temporarily block new charges'}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={updatingSettings}
                  onClick={() =>
                    void handlePatchCard(
                      settingsCard,
                      { frozen: !settingsCard.frozen },
                      settingsCard.frozen ? `${settingsCard.label} unfrozen` : `${settingsCard.label} frozen`,
                    )
                  }
                  className={`min-h-[38px] px-3.5 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-50 ${
                    settingsCard.frozen
                      ? 'bg-primary text-on-primary'
                      : 'border border-border text-danger hover:bg-danger-soft'
                  }`}
                >
                  {updatingSettings
                    ? 'Saving...'
                    : settingsCard.frozen
                      ? 'Unfreeze'
                      : 'Freeze'}
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setSettingsCardId(null)}
              className="w-full min-h-[44px] rounded-2xl border border-border hover:bg-surface-muted text-sm font-semibold text-ink cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      )}

      {/* Modal: Load Card (SLE) / Transfer to Wallet / Monthly Limit */}
      {fundTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl">
            <div className="flex items-center justify-between pb-4 border-b border-border mb-4">
              <h2 className="font-display text-base font-bold text-ink">
                {fundTarget.mode === 'fund'
                  ? `Load ${fundTarget.card.label}`
                  : fundTarget.mode === 'unload'
                    ? `Transfer to Wallet — ${fundTarget.card.label}`
                    : `Monthly Limit — ${fundTarget.card.label}`}
              </h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setFundTarget(null)}
                className="w-9 h-9 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>

            <form onSubmit={handleCardAction} className="space-y-4">
              {error && (
                <div className="p-3 rounded-lg bg-danger-soft text-danger text-xs font-medium">
                  {error}
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="crd-act-amt" className="text-xs font-semibold text-ink">
                    {fundTarget.mode === 'fund'
                      ? 'Amount (SLE)'
                      : `Amount (${fundTarget.card.currency})`}
                  </label>
                  <span className="text-xs font-mono text-ink-subtle tabular-nums">
                    {fundTarget.mode === 'fund'
                      ? `Wallet: ${formatSLE(snapshot.user.balance)}`
                      : fundTarget.mode === 'unload'
                        ? `On card: ${formatCardMoney(fundTarget.card.balance, fundTarget.card.currency)}`
                        : null}
                  </span>
                </div>
                <input
                  id="crd-act-amt"
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={actionAmount}
                  onChange={(e) => setActionAmount(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl border border-border bg-surface font-mono text-base font-semibold text-ink tabular-nums focus:outline-none focus:border-primary"
                />
                {fundTarget.mode === 'fund' &&
                  fundTarget.card.currency === 'USD' &&
                  Number(actionAmount) > 0 && (
                    <div className="text-[11px] font-mono text-ink-muted mt-1.5 tabular-nums">
                      Credits ≈ ${(Math.floor((Number(actionAmount) * 100) / slePerUsd) / 100).toFixed(2)} USD (1 USD = SLE {slePerUsd.toFixed(2)})
                    </div>
                  )}
                {fundTarget.mode === 'unload' &&
                  fundTarget.card.currency === 'USD' &&
                  Number(actionAmount) > 0 && (
                    <div className="text-[11px] font-mono text-ink-muted mt-1.5 tabular-nums">
                      Credits ≈ {formatSLE(Math.floor(Number(actionAmount) * 100 * slePerUsd) / 100)} to wallet
                    </div>
                  )}
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setFundTarget(null)}
                  className="flex-1 min-h-[44px] rounded-2xl border border-border hover:bg-surface-muted text-sm font-semibold text-ink cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction}
                  className="flex-1 min-h-[44px] rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
                >
                  {busyAction ? 'Saving...' : 'Confirm'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <SecurityChallengeModal
        open={Boolean(scaContext)}
        context={scaContext}
        onClose={() => setScaContext(null)}
      />
    </div>
  );
};
