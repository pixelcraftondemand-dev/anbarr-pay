import { WorkspaceSnapshot } from '../types';
import { api } from './api';

function bufferToBase64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToUint8Array(b64u: string): Uint8Array<ArrayBuffer> {
  const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const binary = atob(b64 + pad);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function isPlatformBiometricsSupported(): Promise<boolean> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential) {
    return false;
  }
  try {
    if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
      return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    }
    return true;
  } catch {
    return false;
  }
}

export function detectDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'This Device';
  const ua = navigator.userAgent;
  if (/iPhone|iPad/i.test(ua)) return 'Face ID / Touch ID';
  if (/Android/i.test(ua)) return 'Android Fingerprint';
  if (/Mac/i.test(ua)) return 'Mac Touch ID';
  if (/Windows/i.test(ua)) return 'Windows Hello';
  return 'Device Biometrics';
}

function mapBiometricError(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === 'NotAllowedError') {
      return 'Biometric prompt was cancelled or blocked in this window. Use your PIN or open Anbarr Pay directly in your browser.';
    }
    if (err.name === 'SecurityError') {
      return 'Device biometrics require a top-level HTTPS browser window or installed PWA. Use your PIN here.';
    }
    if (err.name === 'NotSupportedError') {
      return 'This browser or device does not support fingerprint passkeys. Use your PIN instead.';
    }
    if (err.name === 'InvalidStateError') {
      return 'This device fingerprint is already registered to your wallet.';
    }
  }
  return err instanceof Error ? err.message : 'Unable to complete biometric verification.';
}

export async function enrollDeviceBiometric(): Promise<WorkspaceSnapshot> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential || !navigator.credentials) {
    throw new Error('Biometric passkeys are not supported in this browser.');
  }

  try {
    const { challengeId, options } = await api.biometricRegisterOptions();

    const credential = (await navigator.credentials.create({
      publicKey: {
        challenge: base64UrlToUint8Array(options.challenge),
        rp: options.rp,
        user: {
          id: base64UrlToUint8Array(options.user.id),
          name: options.user.name,
          displayName: options.user.displayName,
        },
        pubKeyCredParams: options.pubKeyCredParams,
        timeout: options.timeout,
        authenticatorSelection: options.authenticatorSelection,
        excludeCredentials: options.excludeCredentials.map((c) => ({
          id: base64UrlToUint8Array(c.id),
          type: 'public-key',
        })),
      },
    })) as PublicKeyCredential | null;

    if (!credential) {
      throw new Error('No biometric credential returned.');
    }

    const response = credential.response as AuthenticatorAttestationResponse;
    const publicKeyBuf =
      typeof response.getPublicKey === 'function' ? response.getPublicKey() : null;
    const authDataBuf =
      typeof response.getAuthenticatorData === 'function' ? response.getAuthenticatorData() : null;
    const alg =
      typeof response.getPublicKeyAlgorithm === 'function' ? response.getPublicKeyAlgorithm() : -7;

    if (!publicKeyBuf || !authDataBuf) {
      throw new Error('Your browser does not expose standard WebAuthn public keys.');
    }

    const verified = await api.biometricRegisterVerify({
      challengeId,
      credentialId: credential.id,
      clientDataJSON: bufferToBase64Url(response.clientDataJSON),
      authenticatorData: bufferToBase64Url(authDataBuf),
      publicKeySpki: bufferToBase64Url(publicKeyBuf),
      algorithm: alg,
      deviceLabel: detectDeviceLabel(),
    });

    return verified.snapshot;
  } catch (err) {
    throw new Error(mapBiometricError(err));
  }
}

export interface BiometricAssertionPayload {
  challengeId: string;
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

export async function captureBiometricAssertion(
  identifier: string,
  signal?: AbortSignal,
): Promise<BiometricAssertionPayload> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential || !navigator.credentials) {
    throw new Error('Biometric passkeys are not supported in this browser.');
  }
  if (signal?.aborted) {
    throw new DOMException('Biometric listener aborted.', 'AbortError');
  }

  try {
    const { challengeId, options } = await api.biometricLoginOptions(identifier);
    if (signal?.aborted) {
      throw new DOMException('Biometric listener aborted.', 'AbortError');
    }

    const assertion = (await navigator.credentials.get({
      signal,
      publicKey: {
        challenge: base64UrlToUint8Array(options.challenge),
        rpId: options.rpId,
        timeout: options.timeout,
        userVerification: options.userVerification,
        allowCredentials: options.allowCredentials.map((c) => ({
          id: base64UrlToUint8Array(c.id),
          type: 'public-key',
        })),
      },
    })) as PublicKeyCredential | null;

    if (!assertion) {
      throw new Error('Biometric verification cancelled.');
    }

    const response = assertion.response as AuthenticatorAssertionResponse;
    return {
      challengeId,
      credentialId: assertion.id,
      clientDataJSON: bufferToBase64Url(response.clientDataJSON),
      authenticatorData: bufferToBase64Url(response.authenticatorData),
      signature: bufferToBase64Url(response.signature),
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new Error(mapBiometricError(err));
  }
}

/** Asks the device for a passkey with options the server already issued (embedded checkout). */
export async function captureAssertionFromOptions(
  challengeId: string,
  options: {
    challenge: string;
    rpId: string;
    timeout: number;
    userVerification: UserVerificationRequirement;
    allowCredentials: { id: string; type: 'public-key' }[];
  },
): Promise<BiometricAssertionPayload> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential || !navigator.credentials) {
    throw new Error('Passkeys are not supported in this browser. Use your PIN.');
  }
  try {
    const assertion = (await navigator.credentials.get({
      publicKey: {
        challenge: base64UrlToUint8Array(options.challenge),
        rpId: options.rpId,
        timeout: options.timeout,
        userVerification: options.userVerification,
        allowCredentials: options.allowCredentials.map((c) => ({
          id: base64UrlToUint8Array(c.id),
          type: 'public-key',
        })),
      },
    })) as PublicKeyCredential | null;
    if (!assertion) throw new Error('Passkey check cancelled.');
    const response = assertion.response as AuthenticatorAssertionResponse;
    return {
      challengeId,
      credentialId: assertion.id,
      clientDataJSON: bufferToBase64Url(response.clientDataJSON),
      authenticatorData: bufferToBase64Url(response.authenticatorData),
      signature: bufferToBase64Url(response.signature),
    };
  } catch (err) {
    throw new Error(mapBiometricError(err));
  }
}

export async function signInWithDeviceBiometric(
  identifier: string,
  signal?: AbortSignal,
): Promise<{ token: string; snapshot: WorkspaceSnapshot }> {
  const assertion = await captureBiometricAssertion(identifier, signal);
  return await api.biometricLoginVerify(assertion);
}
