import { APP_LOCK_CONFIG, BackgroundLockOption } from '../config/appLockConfig';
import { forgetFingerprint } from './deviceFingerprint';

export interface StoredPinDigest {
  saltB64: string;
  hashB64: string;
  iterations: number;
  pinLength: number;
  updatedAt: string;
}

export interface PersistedLockoutState {
  failedAttempts: number;
  totalFailures: number;
  lockoutTier: number;
  lockoutUntil: number | null;
}

const PIN_DIGEST_KEY_PREFIX = 'anbarr_pin_digest_v1:';
const LOCKOUT_KEY_PREFIX = 'anbarr_pin_lockout_v1:';
const BACKGROUND_TIMEOUT_KEY = 'anbarr_bg_lock_timeout_v1';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Constant-time byte comparison avoids leaking matching prefix length through timing. */
function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    const x = i < a.length ? a[i] : 0;
    const y = i < b.length ? b[i] : 0;
    diff |= x ^ y;
  }
  return diff === 0;
}

async function derivePbkdf2Bits(
  pin: string,
  saltBytes: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const encoded = new TextEncoder().encode(pin);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoded,
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  );
  return new Uint8Array(bits);
}

export async function hashPinDigest(pin: string): Promise<StoredPinDigest> {
  const saltBuffer = new ArrayBuffer(16);
  const salt = new Uint8Array(saltBuffer);
  crypto.getRandomValues(salt);

  const iterations = Math.max(100_000, APP_LOCK_CONFIG.pbkdf2Iterations);
  const hash = await derivePbkdf2Bits(pin, salt, iterations);

  return {
    saltB64: toBase64(salt),
    hashB64: toBase64(hash),
    iterations,
    pinLength: pin.length,
    updatedAt: new Date().toISOString(),
  };
}

export async function verifyPinDigest(pin: string, digest: StoredPinDigest): Promise<boolean> {
  try {
    const salt = fromBase64(digest.saltB64);
    const expected = fromBase64(digest.hashB64);
    const derived = await derivePbkdf2Bits(pin, salt, digest.iterations);
    return constantTimeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function saveUserPinDigest(userId: string, digest: StoredPinDigest): void {
  try {
    localStorage.setItem(`${PIN_DIGEST_KEY_PREFIX}${userId}`, JSON.stringify(digest));
  } catch {
    // Ignore quota failures
  }
}

export function loadUserPinDigest(userId: string): StoredPinDigest | null {
  try {
    const raw = localStorage.getItem(`${PIN_DIGEST_KEY_PREFIX}${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredPinDigest>;
    if (
      typeof parsed.saltB64 !== 'string' ||
      typeof parsed.hashB64 !== 'string' ||
      typeof parsed.iterations !== 'number' ||
      parsed.iterations < 100_000
    ) {
      return null;
    }
    return parsed as StoredPinDigest;
  } catch {
    return null;
  }
}

export function validatePinStrength(pin: string, expectedLength = APP_LOCK_CONFIG.pinLength): string | null {
  if (!/^\d+$/.test(pin) || pin.length !== expectedLength) {
    return `PIN must be ${expectedLength} numeric digits.`;
  }
  if (/^(\d)\1+$/.test(pin)) {
    return `${pin} is too easy to guess. Choose another PIN.`;
  }
  const digits = pin.split('').map(Number);
  const ascending = digits.every((d, i) => i === 0 || d === (digits[i - 1] + 1) % 10);
  const descending = digits.every((d, i) => i === 0 || (d + 1) % 10 === digits[i - 1]);
  if (ascending || descending) {
    return `${pin} is too easy to guess. Choose another PIN.`;
  }
  if (
    pin.length === 4 &&
    (/^(\d{2})\1$/.test(pin) || /^(\d)\1(\d)\2$/.test(pin) || pin === '2580' || pin === '0852')
  ) {
    return 'That PIN is too easy to guess. Choose another one.';
  }
  if (
    pin.length === 6 &&
    (/^(\d{2})\1\1$/.test(pin) || /^(\d)\1(\d)\2(\d)\3$/.test(pin) || /^(\d{3})\1$/.test(pin))
  ) {
    return 'That PIN is too easy to guess. Choose another one.';
  }
  return null;
}

export function loadLockoutState(userId: string): PersistedLockoutState {
  try {
    const raw = localStorage.getItem(`${LOCKOUT_KEY_PREFIX}${userId}`);
    if (!raw) {
      return { failedAttempts: 0, totalFailures: 0, lockoutTier: 0, lockoutUntil: null };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedLockoutState>;
    return {
      failedAttempts: typeof parsed.failedAttempts === 'number' ? Math.max(0, parsed.failedAttempts) : 0,
      totalFailures: typeof parsed.totalFailures === 'number' ? Math.max(0, parsed.totalFailures) : 0,
      lockoutTier: typeof parsed.lockoutTier === 'number' ? Math.max(0, parsed.lockoutTier) : 0,
      lockoutUntil:
        typeof parsed.lockoutUntil === 'number' && parsed.lockoutUntil > Date.now()
          ? parsed.lockoutUntil
          : null,
    };
  } catch {
    return { failedAttempts: 0, totalFailures: 0, lockoutTier: 0, lockoutUntil: null };
  }
}

export function saveLockoutState(userId: string, state: PersistedLockoutState): void {
  try {
    localStorage.setItem(`${LOCKOUT_KEY_PREFIX}${userId}`, JSON.stringify(state));
  } catch {
    // Ignore storage failures
  }
}

export function clearLockoutState(userId: string): void {
  try {
    localStorage.removeItem(`${LOCKOUT_KEY_PREFIX}${userId}`);
  } catch {
    // Ignore storage failures
  }
}

export function loadBackgroundLockSetting(): BackgroundLockOption {
  try {
    const val = localStorage.getItem(BACKGROUND_TIMEOUT_KEY);
    if (val === 'immediate' || val === '30s' || val === '1m' || val === '5m') {
      return val;
    }
  } catch {
    // Ignore storage failures
  }
  return APP_LOCK_CONFIG.defaultBackgroundLock;
}

export function saveBackgroundLockSetting(option: BackgroundLockOption): void {
  try {
    localStorage.setItem(BACKGROUND_TIMEOUT_KEY, option);
  } catch {
    // Ignore storage failures
  }
}

export interface RememberedUserProfile {
  id: string;
  name: string;
  handle: string;
  phone?: string;
  biometricsEnabled: boolean;
}

const REMEMBERED_PROFILE_KEY = 'anbarr_remembered_profile_v1';

export function saveRememberedProfile(profile: RememberedUserProfile): void {
  try {
    localStorage.setItem(REMEMBERED_PROFILE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage failures
  }
}

export function loadRememberedProfile(): RememberedUserProfile | null {
  try {
    const raw = localStorage.getItem(REMEMBERED_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RememberedUserProfile>;
    if (
      typeof parsed.id !== 'string' ||
      typeof parsed.name !== 'string' ||
      typeof parsed.handle !== 'string'
    ) {
      return null;
    }
    return {
      id: parsed.id,
      name: parsed.name,
      handle: parsed.handle,
      phone: typeof parsed.phone === 'string' ? parsed.phone : undefined,
      biometricsEnabled: Boolean(parsed.biometricsEnabled),
    };
  } catch {
    return null;
  }
}

export function clearRememberedProfile(): void {
  try {
    localStorage.removeItem(REMEMBERED_PROFILE_KEY);
  } catch {
    // Ignore storage failures
  }
}

/** Where the sign-in page keeps who was here last, to fill in their ID. */
export const LAST_SIGN_IN_KEY = 'anbarr_last_identifier';

/** Somebody else wants to use this phone: they start on the first page, not with another person's ID filled in. */
export function forgetLastSignIn(): void {
  try {
    localStorage.removeItem(LAST_SIGN_IN_KEY);
  } catch {
    // Storage may be unavailable.
  }
}

/** The PIN changed on another phone: this one must ask the server again. */
export function forgetPin(userId: string): void {
  try {
    localStorage.removeItem(`${PIN_DIGEST_KEY_PREFIX}${userId}`);
  } catch {
    // Storage may be unavailable.
  }
}

/** After an account is deleted, this phone must not offer to unlock it again. */
export function forgetAccountOnDevice(userId: string, handle: string): void {
  clearRememberedProfile();
  clearLockoutState(userId);
  forgetPin(userId);
  forgetFingerprint(handle);
  forgetLastSignIn();
}
