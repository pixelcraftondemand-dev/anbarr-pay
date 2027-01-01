import { WorkspaceSnapshot } from '../types';
import { api, ApiError, NoConnectionError } from './api';
import { forgetFingerprint, rememberFingerprint, savedFingerprint, withFingerprintWindow } from './deviceFingerprint';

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

/** Whether this phone can check a fingerprint (or face) for a website or our app. */
export async function phoneHasFingerprint(): Promise<boolean> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential || !navigator.credentials) return false;
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

/** A name people recognise in their list of phones. */
export function detectDeviceLabel(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent): string {
  if (/iPhone/i.test(userAgent)) return 'iPhone';
  if (/iPad/i.test(userAgent)) return 'iPad';
  if (/Android/i.test(userAgent)) {
    // "…; Android 13; TECNO KI5q Build/…" → "TECNO KI5q". Newer browsers only say "K".
    const model = /Android[^;)]*;\s*([^;)]+?)(?:\s+Build\/[^;)]*)?[;)]/i.exec(userAgent)?.[1]?.trim();
    return model && model.length > 1 && !/^(wv|mobile)$/i.test(model) ? model.slice(0, 40) : 'Android phone';
  }
  if (/Windows/i.test(userAgent)) return 'Windows computer';
  if (/Mac/i.test(userAgent)) return 'Mac';
  return 'This device';
}

/**
 * cancelled: the person closed the window, or this phone had no matching fingerprint (the phone
 * does not say which). off: fingerprint is not turned on for this phone.
 */
export type FingerprintProblem = 'cancelled' | 'off' | 'unsupported' | 'failed';

export class FingerprintError extends Error {
  constructor(readonly problem: FingerprintProblem, message: string) {
    super(message);
    this.name = 'FingerprintError';
  }
}

const USE_PIN = 'We could not confirm your fingerprint. Use your PIN instead.';

function explain(err: unknown): Error {
  if (err instanceof FingerprintError || err instanceof ApiError || err instanceof NoConnectionError) return err;
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'AbortError') return new FingerprintError('cancelled', '');
  if (name === 'SecurityError' || name === 'NotSupportedError') {
    return new FingerprintError('unsupported', 'This phone cannot use fingerprint here. Use your PIN instead.');
  }
  return new FingerprintError('failed', USE_PIN);
}

/** Turns fingerprint on for this phone. The person must be signed in. */
export async function turnOnFingerprint(handle: string): Promise<WorkspaceSnapshot> {
  if (!(await phoneHasFingerprint())) {
    throw new FingerprintError('unsupported', 'Set up a fingerprint or face in your phone’s own settings first, then try again.');
  }
  try {
    const { challengeId, options } = await api.biometricRegisterOptions();
    const credential = (await withFingerprintWindow(() =>
      navigator.credentials.create({
        publicKey: {
          challenge: base64UrlToUint8Array(options.challenge),
          rp: options.rp,
          user: { ...options.user, id: base64UrlToUint8Array(options.user.id) },
          pubKeyCredParams: options.pubKeyCredParams,
          timeout: options.timeout,
          authenticatorSelection: options.authenticatorSelection,
          excludeCredentials: options.excludeCredentials.map((c) => ({
            id: base64UrlToUint8Array(c.id),
            type: 'public-key' as const,
            transports: c.transports,
          })),
        },
      }),
    )) as PublicKeyCredential | null;
    if (!credential) throw new FingerprintError('cancelled', '');

    const response = credential.response as AuthenticatorAttestationResponse;
    const publicKey = response.getPublicKey?.();
    const authData = response.getAuthenticatorData?.();
    if (!publicKey || !authData) {
      throw new FingerprintError('unsupported', 'This browser is too old for fingerprint. Update it, or use your PIN.');
    }
    const { snapshot } = await api.biometricRegisterVerify({
      challengeId,
      credentialId: credential.id,
      clientDataJSON: bufferToBase64Url(response.clientDataJSON),
      authenticatorData: bufferToBase64Url(authData),
      publicKeySpki: bufferToBase64Url(publicKey),
      algorithm: response.getPublicKeyAlgorithm?.() ?? -7,
      deviceLabel: detectDeviceLabel(),
    });
    rememberFingerprint(handle, credential.id);
    return snapshot;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'InvalidStateError') {
      // It is already on for this phone, from before phones remembered it: one touch finds out which.
      await askFingerprint(handle);
      return api.me();
    }
    throw explain(err);
  }
}

export interface FingerprintAnswer {
  challengeId: string;
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

interface FingerprintOptions {
  challenge: string;
  rpId: string;
  timeout: number;
  userVerification: UserVerificationRequirement;
  allowCredentials: Array<{ id: string; transports?: AuthenticatorTransport[] }>;
}

/** Opens the phone's own fingerprint window. */
async function readFinger(challengeId: string, options: FingerprintOptions, signal?: AbortSignal): Promise<FingerprintAnswer> {
  const answer = (await withFingerprintWindow(() =>
    navigator.credentials.get({
      signal,
      publicKey: {
        challenge: base64UrlToUint8Array(options.challenge),
        rpId: options.rpId,
        timeout: options.timeout,
        userVerification: options.userVerification,
        allowCredentials: options.allowCredentials.map((c) => ({
          id: base64UrlToUint8Array(c.id),
          type: 'public-key' as const,
          transports: c.transports,
        })),
      },
    }),
  )) as PublicKeyCredential | null;
  if (!answer) throw new FingerprintError('cancelled', '');
  const response = answer.response as AuthenticatorAssertionResponse;
  return {
    challengeId,
    credentialId: answer.id,
    clientDataJSON: bufferToBase64Url(response.clientDataJSON),
    authenticatorData: bufferToBase64Url(response.authenticatorData),
    signature: bufferToBase64Url(response.signature),
  };
}

/** Asks for the finger. Only this phone's own fingerprint is offered when we know it. */
export async function askFingerprint(handle: string, signal?: AbortSignal): Promise<FingerprintAnswer> {
  try {
    const { challengeId, options } = await api.biometricLoginOptions(handle);
    if (signal?.aborted) throw new FingerprintError('cancelled', '');

    const mine = savedFingerprint(handle);
    const known = options.allowCredentials.filter((c) => c.id === mine);
    if (mine && known.length === 0) {
      // It was turned off from another phone, or by a new password.
      forgetFingerprint(handle);
      throw new FingerprintError('off', 'Fingerprint is not turned on for this phone any more. Use your PIN.');
    }

    const answer = await readFinger(challengeId, { ...options, allowCredentials: known.length > 0 ? known : options.allowCredentials }, signal);
    rememberFingerprint(handle, answer.credentialId);
    return answer;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      forgetFingerprint(handle);
      throw new FingerprintError('off', err.message);
    }
    throw explain(err);
  }
}

/** The same inside a shop's page, where the server already knows who is paying. */
export async function answerWithFinger(challengeId: string, options: FingerprintOptions): Promise<FingerprintAnswer> {
  if (!(await phoneHasFingerprint())) {
    throw new FingerprintError('unsupported', 'This phone cannot use fingerprint here. Use your PIN instead.');
  }
  try {
    return await readFinger(challengeId, options);
  } catch (err) {
    throw explain(err);
  }
}

export async function signInWithFingerprint(
  handle: string,
  signal?: AbortSignal,
): Promise<{ token: string; snapshot: WorkspaceSnapshot }> {
  return api.biometricLoginVerify(await askFingerprint(handle, signal));
}
