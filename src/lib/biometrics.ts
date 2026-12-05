import { api, setAuthToken } from './api';
import {
  detectDeviceLabel,
  enrollDeviceBiometric,
  isPlatformBiometricsSupported,
  signInWithDeviceBiometric,
} from './webauthn';
import { WorkspaceSnapshot } from '../types';

export type BiometricAuthResult =
  | { status: 'verified'; snapshot: WorkspaceSnapshot; mode: 'webauthn' | 'preview-mock' }
  | { status: 'cancelled' | 'unavailable' | 'failed'; reason: string };

export type PreviewBiometricRequester = (context: {
  reason: string;
  deviceLabel: string;
}) => Promise<boolean>;

let previewPromptHandler: PreviewBiometricRequester | null = null;

function isPreviewSimulationAllowed(): boolean {
  return (
    Boolean(import.meta.env.DEV) &&
    typeof window !== 'undefined' &&
    window.self !== window.top
  );
}

/** Registers an explicit preview prompt UI when WebAuthn cannot execute inside a sandboxed dev iframe. */
export function registerPreviewBiometricPrompt(handler: PreviewBiometricRequester | null): void {
  previewPromptHandler = handler;
}

export async function checkBiometricAvailability(): Promise<boolean> {
  return isPlatformBiometricsSupported();
}

export async function registerBiometricCredential(): Promise<{
  snapshot?: WorkspaceSnapshot;
  enrolledMode: 'webauthn' | 'preview-mock';
}> {
  const supported = await checkBiometricAvailability();
  if (!supported) {
    throw new Error('Platform biometric authenticator is unavailable on this device.');
  }

  try {
    const snapshot = await enrollDeviceBiometric();
    return { snapshot, enrolledMode: 'webauthn' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    const blockedByFrame =
      msg.toLowerCase().includes('top-level') ||
      msg.toLowerCase().includes('blocked in this window') ||
      (typeof window !== 'undefined' && window.self !== window.top);

    if (blockedByFrame && isPreviewSimulationAllowed() && previewPromptHandler) {
      const confirmed = await previewPromptHandler({
        reason: 'Preview simulator: WebAuthn credential creation is restricted inside embedded frames.',
        deviceLabel: detectDeviceLabel(),
      });
      if (!confirmed) {
        throw new Error('Fingerprint enrollment was cancelled.');
      }
      return { enrolledMode: 'preview-mock' };
    }
    throw err;
  }
}

/**
 * Single swappable biometric authentication boundary.
 * Uses native WebAuthn (authenticatorAttachment: 'platform', userVerification: 'required')
 * and falls back to a clearly labeled confirmation modal only inside dev preview iframes.
 */
export async function authenticateWithBiometrics(options: {
  identifier: string;
  hasServerCredential: boolean;
  hasActiveSession?: boolean;
  signal?: AbortSignal;
}): Promise<BiometricAuthResult> {
  const supported = await checkBiometricAvailability();
  if (!supported) {
    return { status: 'unavailable', reason: 'Platform authenticator is not available.' };
  }

  if (options.hasServerCredential) {
    try {
      const res = await signInWithDeviceBiometric(options.identifier, options.signal);
      setAuthToken(res.token);
      return { status: 'verified', snapshot: res.snapshot, mode: 'webauthn' };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { status: 'cancelled', reason: 'Biometric prompt dismissed.' };
      }
      const msg = err instanceof Error ? err.message : 'Biometric verification failed.';
      const blockedByPreview =
        msg.toLowerCase().includes('top-level') ||
        msg.toLowerCase().includes('blocked in this window') ||
        (typeof window !== 'undefined' && window.self !== window.top);

      if (!blockedByPreview || !isPreviewSimulationAllowed()) {
        const lower = msg.toLowerCase();
        if (lower.includes('cancel') || lower.includes('notallowed')) {
          return { status: 'cancelled', reason: msg };
        }
        return { status: 'failed', reason: msg };
      }
    }
  }

  if (!options.hasActiveSession) {
    return {
      status: 'failed',
      reason: 'Enter your PIN to sign in to this session.',
    };
  }

  if (isPreviewSimulationAllowed() && previewPromptHandler) {
    const approved = await previewPromptHandler({
      reason: 'Preview biometric check (swap authenticateWithBiometrics() for production WebAuthn).',
      deviceLabel: detectDeviceLabel(),
    });
    if (!approved) {
      return { status: 'cancelled', reason: 'Biometric verification cancelled.' };
    }
    try {
      const snapshot = await api.me();
      return { status: 'verified', snapshot, mode: 'preview-mock' };
    } catch (err) {
      return {
        status: 'failed',
        reason: err instanceof Error ? err.message : 'Session expired. Enter your PIN or sign in again.',
      };
    }
  }

  return {
    status: 'failed',
    reason: 'Biometric verification is unavailable in this embedded window. Enter your PIN instead.',
  };
}
