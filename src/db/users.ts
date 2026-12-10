import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from './index.ts';
import { sessions, users } from './schema.ts';

function deriveHandleCandidate(email: string, name?: string): string {
  const baseSource = (email.split('@')[0] || name || 'anbarr_user').toLowerCase();
  const clean = baseSource.replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '').slice(0, 16);
  const suffix = crypto.randomBytes(2).toString('hex');
  const prefix = clean.length >= 3 ? clean : `user_${clean}`;
  return `${prefix}_${suffix}`.slice(0, 24);
}

export async function getOrCreateFirebaseUser(params: {
  uid: string;
  email: string;
  name?: string;
}) {
  const cleanEmail = params.email.trim().toLowerCase();
  const displayName = (params.name || cleanEmail.split('@')[0] || 'Anbarr User').trim().slice(0, 80);

  try {
    // Check if an existing wallet registered with the same verified email can be linked to this UID
    const [existingByEmail] = await db
      .select()
      .from(users)
      .where(eq(users.email, cleanEmail))
      .limit(1);

    if (existingByEmail && !existingByEmail.uid) {
      // Sign-up does not prove the email, so whoever opened this account may not be its owner.
      // Google has just proved it: drop every credential and session set before that.
      const linkSalt = crypto.randomBytes(16).toString('hex');
      await db.delete(sessions).where(eq(sessions.userId, existingByEmail.id));
      const [linked] = await db
        .update(users)
        .set({
          uid: params.uid,
          passwordHash: crypto.scryptSync(crypto.randomBytes(32).toString('hex'), linkSalt, 64).toString('hex'),
          passwordSalt: linkSalt,
          pinHash: null,
          pinSalt: null,
          biometricPreviewEnabled: false,
          biometricCredentialsJson: '[]',
        })
        .where(eq(users.id, existingByEmail.id))
        .returning();
      return linked;
    }

    const existingByUid = await db
      .select()
      .from(users)
      .where(eq(users.uid, params.uid))
      .limit(1);

    if (existingByUid[0]) {
      const [updated] = await db
        .update(users)
        .set({ email: cleanEmail })
        .where(eq(users.uid, params.uid))
        .returning();
      return updated;
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const dummySecretHash = crypto.scryptSync(crypto.randomBytes(32).toString('hex'), salt, 64).toString('hex');
    const id = `USR_${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
    const handle = deriveHandleCandidate(cleanEmail, displayName);

    const [upserted] = await db
      .insert(users)
      .values({
        id,
        uid: params.uid,
        name: displayName,
        handle,
        email: cleanEmail,
        phone: '',
        role: 'buyer',
        kycTier: 'standard',
        passwordHash: dummySecretHash,
        passwordSalt: salt,
        failedPinAttempts: 0,
        totalFailedPinAttempts: 0,
        pinLockoutTier: 0,
        biometricPreviewEnabled: false,
        biometricCredentialsJson: '[]',
        balanceMinor: 0,
        reservedBalanceMinor: 0,
        createdAt: new Date().toISOString(),
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email: cleanEmail },
      })
      .returning();

    return upserted;
  } catch (error) {
    console.error('Database query failed during Firebase user sync:', error);
    throw new Error('Unable to synchronize user profile. Please try again later.', { cause: error });
  }
}
