import { fromMinor, toMinor, type AnbarrDatabase, type StoredUser } from './db.ts';

export type KycTier = 'standard' | 'verified';

export interface KycTierPolicy {
  tier: KycTier;
  label: string;
  perTransactionMax: number;
  dailyOutflowMax: number;
  maxWalletBalance: number;
  maxVirtualCards: number;
  requiresIdVerification: boolean;
}

export const KYC_TIER_LIMITS: Readonly<Record<KycTier, KycTierPolicy>> = {
  standard: {
    tier: 'standard',
    label: 'Standard Tier',
    perTransactionMax: 2_500,
    dailyOutflowMax: 5_000,
    maxWalletBalance: 25_000,
    maxVirtualCards: 2,
    requiresIdVerification: false,
  },
  verified: {
    tier: 'verified',
    label: 'Verified Tier',
    perTransactionMax: 250_000,
    dailyOutflowMax: 1_000_000,
    maxWalletBalance: 5_000_000,
    maxVirtualCards: 2,
    requiresIdVerification: true,
  },
};

export type KycDocumentType = 'nin' | 'passport' | 'drivers_license' | 'business_reg';

const VALID_ID_REFERENCE_RE = /^[A-Z0-9-]{6,32}$/;
const VALID_DOC_TYPES = new Set<KycDocumentType>([
  'nin',
  'passport',
  'drivers_license',
  'business_reg',
]);

export function maskIdReference(idReference: string): string {
  const clean = idReference.trim().toUpperCase();
  if (clean.length <= 4) return '••••';
  if (clean.length <= 7) {
    return `••••${clean.slice(-3)}`;
  }
  return `${clean.slice(0, 3)}••••${clean.slice(-3)}`;
}

export type KycStatusValidationResult =
  | {
      ok: true;
      tier: KycTier;
      policy: KycTierPolicy;
    }
  | {
      ok: false;
      status: number;
      code:
        | 'USER_NOT_FOUND'
        | 'INVALID_KYC_TIER'
        | 'INCOMPLETE_KYC_RECORD'
        | 'KYC_TIER_INSUFFICIENT';
      error: string;
    };

export type DailyLimitEnforcementResult =
  | {
      ok: true;
      tier: KycTier;
      policy: KycTierPolicy;
      dailyOutflowUsed: number;
      remainingDailyLimit: number;
    }
  | {
      ok: false;
      status: number;
      code:
        | 'USER_NOT_FOUND'
        | 'INVALID_AMOUNT'
        | 'INVALID_KYC_TIER'
        | 'INCOMPLETE_KYC_RECORD'
        | 'KYC_TIER_INSUFFICIENT'
        | 'PER_TX_LIMIT_EXCEEDED'
        | 'DAILY_LIMIT_EXCEEDED';
      error: string;
      remainingDailyLimit?: number;
    };

/**
 * Validates a user's stored KYC tier and verification metadata against the defined tier matrix.
 */
export function validateUserKycStatus(
  user: Pick<StoredUser, 'kycTier' | 'idReference'> | null | undefined,
  opts: { minimumTier?: KycTier } = {},
): KycStatusValidationResult {
  if (!user) {
    return {
      ok: false,
      status: 404,
      code: 'USER_NOT_FOUND',
      error: 'User account not found.',
    };
  }

  const rawTier = user.kycTier as string | undefined;
  if (rawTier !== 'standard' && rawTier !== 'verified') {
    return {
      ok: false,
      status: 403,
      code: 'INVALID_KYC_TIER',
      error: 'Account KYC verification tier is invalid. Contact support.',
    };
  }

  const policy = KYC_TIER_LIMITS[rawTier];

  if (policy.requiresIdVerification) {
    const cleanRef = typeof user.idReference === 'string' ? user.idReference.trim().toUpperCase() : '';
    if (!VALID_ID_REFERENCE_RE.test(cleanRef)) {
      return {
        ok: false,
        status: 403,
        code: 'INCOMPLETE_KYC_RECORD',
        error: 'Verified KYC status is missing a valid NIN or Business Registration reference.',
      };
    }
  }

  if (opts.minimumTier === 'verified' && rawTier !== 'verified') {
    return {
      ok: false,
      status: 403,
      code: 'KYC_TIER_INSUFFICIENT',
      error: 'Verified KYC status is required for this operation. Verify your NIN/ID to continue.',
    };
  }

  return {
    ok: true,
    tier: rawTier,
    policy,
  };
}

/**
 * Validates user-submitted phone & identity document reference prior to upgrading to verified KYC.
 */
export function validateKycUpgradeSubmission(input: {
  phone: string;
  idReference: string;
}): { ok: true; phone: string; idReference: string } | { ok: false; error: string } {
  const phone = input.phone.trim();
  const idReference = input.idReference.trim().toUpperCase();
  const digitsOnly = phone.replace(/[^\d]/g, '');

  if (digitsOnly.length < 8 || digitsOnly.length > 15) {
    return {
      ok: false,
      error: 'Enter a valid active phone number (8–15 digits).',
    };
  }
  if (!VALID_ID_REFERENCE_RE.test(idReference)) {
    return {
      ok: false,
      error: 'Enter a valid NIN or Business Registration reference (6–32 alphanumeric characters).',
    };
  }

  return { ok: true, phone, idReference };
}

/**
 * Validates a full structured KYC dossier (legal name, 18+ date of birth, residential address,
 * document type, phone, and ID reference) prior to verification.
 */
export function validateStructuredKycSubmission(input: {
  fullLegalName: string;
  dateOfBirth: string;
  nationality?: string;
  addressLine: string;
  city: string;
  documentType: string;
  phone: string;
  idReference: string;
}):
  | {
      ok: true;
      fullLegalName: string;
      dateOfBirth: string;
      nationality: string;
      addressLine: string;
      city: string;
      documentType: KycDocumentType;
      phone: string;
      idReference: string;
      idNumberMasked: string;
    }
  | { ok: false; error: string } {
  const base = validateKycUpgradeSubmission({
    phone: input.phone,
    idReference: input.idReference,
  });
  if (base.ok === false) return base;

  const fullLegalName = input.fullLegalName.trim();
  if (fullLegalName.length < 2 || fullLegalName.length > 100) {
    return { ok: false, error: 'Enter your full legal name (2–100 characters).' };
  }

  const dob = input.dateOfBirth.trim();
  const dobMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob);
  if (!dobMatch) {
    return { ok: false, error: 'Enter your date of birth in YYYY-MM-DD format.' };
  }
  const year = Number(dobMatch[1]);
  const month = Number(dobMatch[2]);
  const day = Number(dobMatch[3]);
  const parsedDob = new Date(Date.UTC(year, month - 1, day));
  if (
    parsedDob.getUTCFullYear() !== year ||
    parsedDob.getUTCMonth() !== month - 1 ||
    parsedDob.getUTCDate() !== day
  ) {
    return { ok: false, error: 'Enter a valid calendar date of birth.' };
  }
  const now = new Date();
  let age = now.getUTCFullYear() - year;
  const monthDiff = now.getUTCMonth() + 1 - month;
  if (monthDiff < 0 || (monthDiff === 0 && now.getUTCDate() < day)) {
    age -= 1;
  }
  if (age < 18) {
    return { ok: false, error: 'You must be at least 18 years old to verify your account.' };
  }
  if (age > 115) {
    return { ok: false, error: 'Enter a valid date of birth.' };
  }

  const addressLine = input.addressLine.trim();
  if (addressLine.length < 4 || addressLine.length > 160) {
    return { ok: false, error: 'Enter your residential or business street address.' };
  }

  const city = input.city.trim();
  if (city.length < 2 || city.length > 80) {
    return { ok: false, error: 'Enter your city or district (e.g. Freetown, Bo, Kenema).' };
  }

  const rawDocType = input.documentType.trim() as KycDocumentType;
  if (!VALID_DOC_TYPES.has(rawDocType)) {
    return { ok: false, error: 'Select a valid government ID or registration document type.' };
  }

  const nationality = (input.nationality || 'Sierra Leone').trim().slice(0, 60) || 'Sierra Leone';

  return {
    ok: true,
    fullLegalName,
    dateOfBirth: dob,
    nationality,
    addressLine,
    city,
    documentType: rawDocType,
    phone: base.phone,
    idReference: base.idReference,
    idNumberMasked: maskIdReference(base.idReference),
  };
}

/**
 * Service-layer validator that checks the user's KYC verification level stored in Postgres
 * (`users.kyc_tier` / `users.id_reference`) and enforces per-transaction and rolling 24h daily limits.
 */
export async function validateKycAndEnforceDailyLimit(
  db: Pick<AnbarrDatabase, 'getUserById' | 'getUserDailyOutflow'>,
  userOrId: StoredUser | string,
  transactionAmount: number,
  opts: { minimumTier?: KycTier; forUpdate?: boolean } = {},
): Promise<DailyLimitEnforcementResult> {
  const amountMinor = toMinor(transactionAmount);
  if (!Number.isFinite(transactionAmount) || amountMinor <= 0) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_AMOUNT',
      error: 'Transaction amount must be greater than zero.',
    };
  }

  const user =
    typeof userOrId === 'string'
      ? await db.getUserById(userOrId, { forUpdate: opts.forUpdate })
      : userOrId;

  const kycCheck = validateUserKycStatus(user, { minimumTier: opts.minimumTier });
  if (kycCheck.ok === false) {
    return kycCheck;
  }

  const verifiedUser = user!;
  const { tier, policy } = kycCheck;

  if (amountMinor > toMinor(policy.perTransactionMax)) {
    return {
      ok: false,
      status: 403,
      code: 'PER_TX_LIMIT_EXCEEDED',
      error: `${tier === 'standard' ? 'Standard tier' : 'Account'} limit is SLE ${policy.perTransactionMax.toLocaleString()} per transaction. Verify NIN/ID to raise limits.`,
    };
  }

  const dailyOutflowUsed = await db.getUserDailyOutflow(verifiedUser.id);
  const usedMinor = toMinor(dailyOutflowUsed);
  const maxDailyMinor = toMinor(policy.dailyOutflowMax);
  const remainingMinor = Math.max(0, maxDailyMinor - usedMinor);
  const remainingDailyLimit = fromMinor(remainingMinor);

  if (usedMinor + amountMinor > maxDailyMinor) {
    return {
      ok: false,
      status: 403,
      code: 'DAILY_LIMIT_EXCEEDED',
      remainingDailyLimit,
      error: `Daily limit of SLE ${policy.dailyOutflowMax.toLocaleString()} exceeded (SLE ${remainingDailyLimit.toFixed(2)} left today). Verify NIN/ID for higher limits.`,
    };
  }

  return {
    ok: true,
    tier,
    policy,
    dailyOutflowUsed,
    remainingDailyLimit: fromMinor(maxDailyMinor - (usedMinor + amountMinor)),
  };
}

/**
 * Validates KYC tier status and ensures an incoming credit will not exceed the tier's max wallet balance.
 */
export function checkWalletBalanceCap(
  user: StoredUser,
  incomingAmount: number,
): { ok: true; tier: KycTier; policy: KycTierPolicy } | { ok: false; error: string } {
  const kycCheck = validateUserKycStatus(user);
  if (kycCheck.ok === false) {
    return { ok: false, error: kycCheck.error };
  }

  const { tier, policy } = kycCheck;
  if (toMinor(user.balance) + toMinor(incomingAmount) > toMinor(policy.maxWalletBalance)) {
    return {
      ok: false,
      error: `Wallet balance cap for ${tier} accounts is SLE ${policy.maxWalletBalance.toLocaleString()}. Verify NIN/ID to raise limits.`,
    };
  }

  return { ok: true, tier, policy };
}
