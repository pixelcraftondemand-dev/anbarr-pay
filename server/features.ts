import type { NextFunction, Request, Response } from 'express';
import { fromMinor, toMinor, type AnbarrDatabase, type StoredTransaction, type StoredUser } from './db.ts';
import { sanitizeText } from './security.ts';

/** What every money feature (safe payments, agents, bills, cards) needs, handed over by server.ts. */
type Handler = (req: Request, res: Response, next: NextFunction) => void;
type Answer = { ok: true } | { ok: false; error: string };

export interface FeatureDeps {
  db: AnbarrDatabase;
  requireAuth: Handler;
  idemp: (scope: string, required?: boolean) => Handler;
  walletSensitiveLimiter: Handler;
  consumeAndVerifySca: (userId: string, rawToken: string, action: string, target: string, amountMinor: number) => Promise<Answer>;
  checkOutflowLimits: (user: StoredUser, amount: number) => Promise<Answer>;
  checkBalanceCap: (user: StoredUser, amount: number) => Answer;
  buildSnapshot: (user: StoredUser) => Promise<unknown>;
  newId: (prefix: string) => string;
  /** Emails the owner that something waits for them. Never slows down or fails the request. */
  tellOwner: (title: string, detail: string) => void;
}

/** A "no" in words the customer reads. */
export class Refusal extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

export const run =
  (fn: (req: Request, res: Response) => Promise<unknown>): Handler =>
  (req, res, next) => {
    fn(req, res).catch((err) => {
      if (err instanceof Refusal) res.status(err.status).json({ error: err.message });
      else next(err);
    });
  };

export const money = (n: number) => `SLE ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function amountFrom(raw: unknown, max = 5_000_000): number | null {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > max) return null;
  const rounded = fromMinor(toMinor(num));
  return rounded > 0 ? rounded : null;
}

/** Plain text: no control characters, no angle brackets, lines kept only when asked for. */
export function cleanText(raw: unknown, max: number, multiline = false): string {
  const text = typeof raw === 'string' ? raw : '';
  const stripped = text.replace(multiline ? /[\u0000-\u0009\u000b-\u001f<>]/g : /[\u0000-\u001f<>]/g, ' ');
  return (multiline ? stripped.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n') : stripped.replace(/\s+/g, ' ')).trim().slice(0, max);
}

/** Refuses unless the customer just agreed to exactly this payment with their PIN or fingerprint. */
export async function requireConfirmed(deps: FeatureDeps, req: Request, user: StoredUser, target: string, amount: number): Promise<void> {
  const token = sanitizeText(req.body?.scaToken, 128);
  const answer = await deps.consumeAndVerifySca(user.id, token, 'transfer', target.toLowerCase(), toMinor(amount));
  if (answer.ok === false) throw new Refusal(answer.error, 403);
}

type Entry = Pick<StoredTransaction, 'type' | 'counterpartyName' | 'note'> &
  Partial<Pick<StoredTransaction, 'status' | 'channel' | 'counterpartyHandle' | 'orderId' | 'receiptToken'>>;

/** Moves money in and out of a wallet together with its record. The account must be locked by the caller. */
export function createWallets(deps: Pick<FeatureDeps, 'db' | 'newId' | 'checkOutflowLimits'>) {
  const write = async (user: StoredUser, amount: number, direction: 'credit' | 'debit', entry: Entry): Promise<StoredTransaction> => {
    const change = direction === 'credit' ? toMinor(amount) : -toMinor(amount);
    user.balance = fromMinor(toMinor(user.balance) + change);
    const tx: StoredTransaction = {
      id: deps.newId('TXN'),
      userId: user.id,
      status: 'completed',
      amount,
      fee: 0,
      direction,
      channel: 'anbarr',
      createdAt: new Date().toISOString(),
      balanceAfter: user.balance,
      ...entry,
    };
    await deps.db.updateUser(user);
    await deps.db.insertTransaction(tx);
    return tx;
  };
  return {
    async take(user: StoredUser, amount: number, entry: Entry): Promise<StoredTransaction> {
      const limits = await deps.checkOutflowLimits(user, amount);
      if (limits.ok === false) throw new Refusal(limits.error);
      const short = toMinor(amount) - toMinor(user.balance);
      if (short > 0) throw new Refusal(`You need ${money(fromMinor(short))} more in your wallet for this.`);
      return write(user, amount, 'debit', entry);
    },
    give: (user: StoredUser, amount: number, entry: Entry) => write(user, amount, 'credit', entry),
  };
}
