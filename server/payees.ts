import crypto from 'node:crypto';
import { accountNumberFrom, withCheckDigit } from '../src/lib/accountNumber.ts';
import type { AnbarrDatabase, StoredUser } from './db.ts';

/**
 * Finding who gets the money. People pay each other with an Anbarr ID (the @username) or an
 * account number; an email address still works for payments saved earlier. Only an exact match
 * counts, so nobody can browse the customer list.
 */
export async function findPayee(db: AnbarrDatabase, identifier: string): Promise<StoredUser | null> {
  const number = accountNumberFrom(identifier);
  if (number) {
    const owner = await db.getUserByAccountNumber(number);
    if (owner) return owner;
  }
  return db.getUserByEmailOrHandle(identifier);
}

export const newAccountNumber = (): string => withCheckDigit(String(crypto.randomInt(100_000_000, 1_000_000_000)));

/** What is wrong with a chosen Anbarr ID, or null. Digits only would look like an account or phone number. */
export function anbarrIdProblem(handle: string): string | null {
  if (handle.length < 3 || handle.length > 24) return 'Your Anbarr ID needs 3 to 24 letters, numbers or underscores.';
  return /[a-z]/.test(handle) ? null : 'Put at least one letter in your Anbarr ID.';
}

/** The account's number. Accounts opened before numbers existed get theirs the first time it is needed. */
export async function ensureAccountNumber(db: AnbarrDatabase, user: StoredUser): Promise<string | undefined> {
  for (let tries = 0; !user.accountNumber && tries < 5; tries += 1) {
    user.accountNumber = (await db.giveAccountNumber(user.id, newAccountNumber())) ?? undefined;
  }
  return user.accountNumber;
}
