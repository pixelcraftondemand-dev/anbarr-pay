import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { verifyFirebaseIdToken } from '../src/lib/firebaseToken';

test('Firebase ID tokens are accepted only when signed, current and for this project', async () => {
  const projectId = 'demo-project';
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const other = await generateKeyPair('RS256');
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }] });
  const now = Math.floor(Date.now() / 1000);
  const make = (over: Record<string, unknown> = {}, key = privateKey) =>
    new SignJWT({
      iss: `https://securetoken.google.com/${projectId}`,
      aud: projectId,
      sub: 'user-1',
      iat: now - 10,
      exp: now + 3600,
      auth_time: now - 10,
      email: 'a@example.com',
      email_verified: true,
      ...over,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .sign(key);

  const ok = await verifyFirebaseIdToken(await make(), { keys, projectId });
  assert.deepEqual(ok, { uid: 'user-1', email: 'a@example.com', emailVerified: true, name: undefined });
  const unverified = await verifyFirebaseIdToken(await make({ email_verified: false }), { keys, projectId });
  assert.equal(unverified.emailVerified, false);

  for (const bad of [
    make({ aud: 'another-project' }),
    make({ iss: 'https://securetoken.google.com/another-project' }),
    make({ exp: now - 60 }),
    make({ iat: now + 600 }),
    make({ auth_time: now + 600 }),
    make({ sub: '' }),
    make({}, other.privateKey),
  ]) {
    await assert.rejects(verifyFirebaseIdToken(await bad, { keys, projectId }));
  }
});
