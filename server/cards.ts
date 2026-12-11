import { fromMinor, toMinor, type StoredTransaction, type StoredUser } from './db.ts';

export const SLE_PER_USD = 22.5;
export const MIN_VIRTUAL_CARD_WALLET_BALANCE_SLE = 60;
export const MIN_VIRTUAL_CARD_INITIAL_LOAD_SLE = 50;
export const MAX_VIRTUAL_CARDS_PER_USER = 2;

export const BLACK_CARD_INVITE_MIN_BALANCE_SLE = 5_000;
export const BLACK_CARD_INVITE_MIN_VOLUME_SLE = 10_000;

export type CardKind = 'virtual' | 'physical';
export type CardCurrency = 'SLE' | 'USD';
export type CardTier =
  | 'virtual_sle'
  | 'virtual_usd'
  | 'basic'
  | 'platinum'
  | 'black'
  | 'linked_bank';
export type CardNetwork = 'VISA' | 'MASTERCARD';
export type CardDeliveryStatus = 'active' | 'ordered' | 'shipped';
export type CardDeliveryMethod = 'delivery' | 'branch_pickup' | 'linked';

export interface PhysicalCardTierSpec {
  tier: 'basic' | 'platinum' | 'black';
  name: string;
  issuanceFeeSle: number;
  currency: 'USD';
  network: CardNetwork;
  monthlyLimitUsd: number;
  maxBalanceUsd: number | null;
  invitationOnly: boolean;
  perks: string[];
  badgeLabel: string;
}

export const PHYSICAL_CARD_TIERS: Readonly<Record<'basic' | 'platinum' | 'black', PhysicalCardTierSpec>> = {
  basic: {
    tier: 'basic',
    name: 'Basic Card',
    issuanceFeeSle: 90,
    currency: 'USD',
    network: 'VISA',
    monthlyLimitUsd: 3_000,
    maxBalanceUsd: null,
    invitationOnly: false,
    perks: [
      'Online purchases',
      'Local & international ATM withdrawals',
      'Local & international POS purchases',
    ],
    badgeLabel: 'Standard Physical',
  },
  platinum: {
    tier: 'platinum',
    name: 'Platinum Card',
    issuanceFeeSle: 150,
    currency: 'USD',
    network: 'MASTERCARD',
    monthlyLimitUsd: 4_000,
    maxBalanceUsd: null,
    invitationOnly: false,
    perks: [
      'Online purchases',
      'Local & international ATM withdrawals',
      'Local & international POS purchases',
    ],
    badgeLabel: 'Premium Physical',
  },
  black: {
    tier: 'black',
    name: 'Black Card',
    issuanceFeeSle: 0,
    currency: 'USD',
    network: 'MASTERCARD',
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
  },
};

export interface BlackCardInvitationStatus {
  invited: boolean;
  kycVerified: boolean;
  currentBalanceSle: number;
  requiredBalanceSle: number;
  settledVolumeSle: number;
  requiredVolumeSle: number;
  financialStandingMet: boolean;
  summary: string;
}

export function evaluateBlackCardInvitation(
  user: Pick<StoredUser, 'kycTier' | 'balance'>,
  transactions: ReadonlyArray<Pick<StoredTransaction, 'amount' | 'status'>>,
): BlackCardInvitationStatus {
  const kycVerified = user.kycTier === 'verified';
  const currentBalanceSle = fromMinor(toMinor(user.balance));
  const settledVolumeMinor = transactions.reduce((sum, tx) => {
    if (tx.status === 'refunded') return sum;
    return sum + toMinor(tx.amount);
  }, 0);
  const settledVolumeSle = fromMinor(settledVolumeMinor);

  const financialStandingMet =
    toMinor(currentBalanceSle) >= toMinor(BLACK_CARD_INVITE_MIN_BALANCE_SLE) ||
    settledVolumeMinor >= toMinor(BLACK_CARD_INVITE_MIN_VOLUME_SLE);

  const invited = kycVerified && financialStandingMet;

  let summary = 'Invitation unlocked — your account meets private Black Card financial status.';
  if (!kycVerified && !financialStandingMet) {
    summary = `Complete Verified KYC and hold SLE ${BLACK_CARD_INVITE_MIN_BALANCE_SLE.toLocaleString()} balance or SLE ${BLACK_CARD_INVITE_MIN_VOLUME_SLE.toLocaleString()} settled volume.`;
  } else if (!kycVerified) {
    summary = 'Complete Verified KYC (NIN/ID) to unlock your Black Card invitation.';
  } else if (!financialStandingMet) {
    summary = `Maintain at least SLE ${BLACK_CARD_INVITE_MIN_BALANCE_SLE.toLocaleString()} wallet balance or SLE ${BLACK_CARD_INVITE_MIN_VOLUME_SLE.toLocaleString()} settled transaction volume to qualify.`;
  }

  return {
    invited,
    kycVerified,
    currentBalanceSle,
    requiredBalanceSle: BLACK_CARD_INVITE_MIN_BALANCE_SLE,
    settledVolumeSle,
    requiredVolumeSle: BLACK_CARD_INVITE_MIN_VOLUME_SLE,
    financialStandingMet,
    summary,
  };
}

export function sleToCardCurrency(amountSle: number, currency: CardCurrency): number {
  if (currency === 'SLE') return fromMinor(toMinor(amountSle));
  const usdMinor = Math.floor(toMinor(amountSle) / SLE_PER_USD);
  return fromMinor(usdMinor);
}

export function cardCurrencyToSle(amountCard: number, currency: CardCurrency): number {
  if (currency === 'SLE') return fromMinor(toMinor(amountCard));
  const sleMinor = Math.floor(toMinor(amountCard) * SLE_PER_USD);
  return fromMinor(sleMinor);
}

export function luhnCheck(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = Number(digits[i]);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

export function parseCardExpiry(expiry: string): { ok: true; normalized: string } | { ok: false; error: string } {
  const clean = expiry.trim();
  const m = /^(0[1-9]|1[0-2])\/(\d{2})$/.exec(clean);
  if (!m) {
    return { ok: false, error: 'Enter expiry in MM/YY format.' };
  }
  const month = Number(m[1]);
  const year = 2000 + Number(m[2]);
  const now = new Date();
  const currentYear = now.getUTCFullYear();
  const currentMonth = now.getUTCMonth() + 1;
  if (year < currentYear || (year === currentYear && month < currentMonth)) {
    return { ok: false, error: 'Card has expired. Use an active bank-issued card.' };
  }
  return { ok: true, normalized: clean };
}
