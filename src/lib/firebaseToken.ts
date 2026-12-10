import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

/**
 * Verifies Firebase (Google sign-in) ID tokens against Google's published keys, following
 * https://firebase.google.com/docs/auth/admin/verify-id-tokens. This replaces firebase-admin,
 * whose jwks-rsa dependency require()s an ES module and crashes Vercel functions on load.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const { projectId: PROJECT_ID } = JSON.parse(
  fs.readFileSync(path.resolve(here, '../../firebase-applet-config.json'), 'utf8'),
) as { projectId: string };

const googleKeys = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'),
);

export interface FirebaseIdentity {
  uid: string;
  email?: string;
  emailVerified: boolean;
  name?: string;
}

/** Throws when the token is not a current, correctly signed ID token for this Firebase project. */
export async function verifyFirebaseIdToken(
  token: string,
  { keys = googleKeys, projectId = PROJECT_ID }: { keys?: JWTVerifyGetKey; projectId?: string } = {},
): Promise<FirebaseIdentity> {
  const { payload } = await jwtVerify(token, keys, {
    algorithms: ['RS256'],
    issuer: `https://securetoken.google.com/${projectId}`,
    audience: projectId,
    requiredClaims: ['sub', 'iat', 'exp', 'auth_time'],
  });
  const now = Math.floor(Date.now() / 1000);
  if (!payload.sub || payload.sub.length > 128) throw new Error('Invalid token subject.');
  if (typeof payload.auth_time !== 'number' || payload.auth_time > now + 5) throw new Error('Invalid auth_time.');
  if ((payload.iat ?? 0) > now + 5) throw new Error('Token issued in the future.');
  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    emailVerified: payload.email_verified === true,
    name: typeof payload.name === 'string' ? payload.name : undefined,
  };
}
