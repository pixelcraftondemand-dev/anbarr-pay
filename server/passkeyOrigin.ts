/**
 * Where a fingerprint sign-in may come from: our own site, or our own Android app.
 *
 * Inside the app, Android does not report a web address. It reports the certificate the app was
 * signed with ("android:apk-key-hash:<SHA-256, base64url>"). Only our certificates count, and only
 * for the site the app opens; any other app is refused.
 */

/** The site the phone app opens (mobile/capacitor.config.ts). */
const APP_SITE = 'anbarrpay.com';

/**
 * The same certificates as public/.well-known/assetlinks.json (a test checks they match).
 * Google Play re-signs apps with its own key: add that one to both once the app is on Play.
 */
const APP_CERTIFICATES = [
  'FD:AF:A7:07:7C:8D:35:3D:DD:D8:5B:7B:DE:B9:76:AD:53:79:36:40:53:2D:70:64:48:63:C9:1D:7F:11:CB:6E',
];

/** "FD:AF:…" as Google Play and keytool print it → the form Android puts in a passkey answer. */
export function androidOriginFor(certificateSha256: string): string {
  const hex = certificateSha256.replace(/[^0-9a-f]/gi, '');
  return `android:apk-key-hash:${Buffer.from(hex, 'hex').toString('base64url')}`;
}

const APP_ORIGINS = new Set(APP_CERTIFICATES.map(androidOriginFor));

export function isAllowedPasskeyOrigin(origin: string, rpId: string): boolean {
  if (origin.startsWith('android:')) return rpId === APP_SITE && APP_ORIGINS.has(origin);
  try {
    const parsed = new URL(origin);
    if (parsed.hostname.toLowerCase() !== rpId) return false;
    if (parsed.protocol === 'https:') return true;
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}
