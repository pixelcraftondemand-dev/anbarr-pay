export type PinLength = 4 | 6;

export type BackgroundLockOption = 'immediate' | '30s' | '1m' | '5m';

export const BACKGROUND_LOCK_MS: Record<BackgroundLockOption, number> = {
  immediate: 0,
  '30s': 30_000,
  '1m': 60_000,
  '5m': 300_000,
};

export const BACKGROUND_LOCK_LABELS: Record<BackgroundLockOption, string> = {
  immediate: 'Immediately',
  '30s': '30 seconds',
  '1m': '1 minute',
  '5m': '5 minutes',
};

export const APP_LOCK_CONFIG = {
  pinLength: 4 as PinLength,
  supportedPinLengths: [4, 6] as const,
  attemptsPerLockout: 5,
  maxTotalFailures: 10,
  lockoutDurationsSeconds: [30, 300, 1800] as const,
  inactivityTimeoutMs: 5 * 60 * 1000,
  defaultBackgroundLock: '30s' as BackgroundLockOption,
  biometricAutoPromptDelayMs: 400,
  maxBiometricAutoFailures: 3,
  pbkdf2Iterations: 120_000,
  dotScaleDurationMs: 100,
  keyPressFeedbackMs: 80,
  wrongPinShakeMs: 400,
  unlockFadeOutMs: 220,
  hapticTapMs: 10,
  hapticErrorPattern: [45, 35, 45] as number[],
} as const;
