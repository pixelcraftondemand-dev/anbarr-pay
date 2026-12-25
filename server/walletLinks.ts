import { isClosedAccount, type AnbarrDatabase, type StoredUser, type StoredWalletLink } from './db.ts';

/**
 * Wallet links: how a merchant learns, for certain, which Anbarr Pay account belongs to one of its
 * own users (ABU Marketplace, for a seller) before it pays that account.
 *
 * The merchant asks with the phone number, email or @handle its user gave (`POST
 * /api/v1/wallet-links`). If exactly one open account matches, the request shows up in that
 * account's app, where its holder approves it with their PIN or declines it. Only an approved link
 * names an account, and a payout to `{ type: "anbarr_wallet", linkId }` goes to that account and no
 * other. The merchant gets the same answer whether or not an account matched, and whether one or
 * several did, so the endpoint cannot be used to check who has an account. A phone number that
 * several accounts share asks nobody; the link simply expires.
 *
 * A link belongs to the merchant that asked for it. The merchant can revoke it, and a new link
 * for the same person is a new request they approve again.
 */

export const WALLET_LINK_TTL_MS = 30 * 60 * 1000;

export class WalletLinkError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

export interface WalletLinkDeps {
  db: AnbarrDatabase;
  newId: (prefix: string) => string;
  /** Every open account on this phone number, in its usual spellings (at most a few). */
  findAccountsByPhone: (raw: unknown) => Promise<StoredUser[]>;
  isPhone: (raw: string) => boolean;
  now?: () => number;
}

function clean(raw: unknown, max: number): string {
  return String(raw ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max);
}

/** What the merchant sees. The account is named only once its holder approved the link. */
export function publicWalletLink(l: StoredWalletLink, account: StoredUser | null, nowMs = Date.now()) {
  const expired = l.status === 'pending' && Date.parse(l.expiresAt) <= nowMs;
  return {
    id: l.id,
    object: 'wallet_link' as const,
    status: expired ? 'expired' : l.status,
    reference: l.reference ?? null,
    account: l.status === 'approved' && account ? { handle: '@' + account.handle, name: account.name } : null,
    createdAt: l.createdAt,
    expiresAt: l.expiresAt,
    decidedAt: l.decidedAt ?? null,
  };
}

/** What the account holder sees in the app. */
export function walletLinkRequest(l: StoredWalletLink, merchant: StoredUser | null) {
  return {
    id: l.id,
    merchantName: merchant?.name || 'A shop',
    merchantHandle: merchant ? '@' + merchant.handle : null,
    reference: l.reference ?? null,
    requestedAt: l.createdAt,
    expiresAt: l.expiresAt,
  };
}

export function createWalletLinks(deps: WalletLinkDeps) {
  const { db } = deps;
  const nowMs = () => (deps.now ? deps.now() : Date.now());
  const iso = (ms: number) => new Date(ms).toISOString();

  /** The one open account the identifier names, or null when none or several match. */
  async function soleAccount(identifier: string): Promise<StoredUser | null> {
    if (deps.isPhone(identifier)) {
      const open = (await deps.findAccountsByPhone(identifier)).filter((u) => !isClosedAccount(u));
      return open.length === 1 ? open[0] : null;
    }
    const found = await db.getUserByEmailOrHandle(identifier);
    return found && !isClosedAccount(found) ? found : null;
  }

  async function requestLink(merchant: StoredUser, body: unknown) {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const account = clean(input.account, 120);
    if (!account) throw new WalletLinkError('account (the phone number, email or @handle on the Anbarr Pay account) is required.', 400);
    const reference = clean(input.reference, 64) || undefined;

    const candidate = await soleAccount(account);
    const at = nowMs();
    const link: StoredWalletLink = {
      id: deps.newId('WL'),
      merchantId: merchant.id,
      candidateUserId: candidate && candidate.id !== merchant.id ? candidate.id : undefined,
      reference,
      status: 'pending',
      createdAt: iso(at),
      expiresAt: iso(at + WALLET_LINK_TTL_MS),
    };
    await db.insertWalletLink(link);
    return publicWalletLink(link, null, at);
  }

  async function ownLink(merchant: StoredUser, id: string) {
    const link = await db.getWalletLink(id);
    return link && link.merchantId === merchant.id ? link : null;
  }

  async function getLink(merchant: StoredUser, id: string) {
    const link = await ownLink(merchant, id);
    if (!link) return null;
    const account = link.status === 'approved' && link.userId ? await db.getUserById(link.userId) : null;
    return publicWalletLink(link, account, nowMs());
  }

  async function revokeLink(merchant: StoredUser, id: string) {
    const link = await ownLink(merchant, id);
    if (!link) return null;
    if (link.status === 'pending' || link.status === 'approved') {
      link.status = 'revoked';
      link.decidedAt = iso(nowMs());
      await db.updateWalletLink(link);
    }
    return publicWalletLink(link, null, nowMs());
  }

  async function listRequests(user: StoredUser) {
    const open = await db.listWalletLinkRequests(user.id, iso(nowMs()));
    const out: ReturnType<typeof walletLinkRequest>[] = [];
    for (const l of open) out.push(walletLinkRequest(l, await db.getUserById(l.merchantId)));
    return out;
  }

  /** The holder's answer. The PIN is checked by the route before this is called. */
  async function decide(user: StoredUser, id: string, approve: boolean) {
    return db.runInTransaction(async () => {
      const link = await db.getWalletLink(id, { forUpdate: true });
      if (!link || link.candidateUserId !== user.id) throw new WalletLinkError('Link request not found.', 404);
      if (link.status !== 'pending') throw new WalletLinkError('This request was already answered.', 409);
      if (Date.parse(link.expiresAt) <= nowMs()) {
        throw new WalletLinkError('This request has expired. Ask the shop to send it again.', 410);
      }
      link.status = approve ? 'approved' : 'declined';
      link.userId = approve ? user.id : undefined;
      link.decidedAt = iso(nowMs());
      await db.updateWalletLink(link);
      return link;
    });
  }

  /**
   * The account a payout through this link goes to. Throws when the link is not this merchant's,
   * was never approved, or the account is gone.
   */
  async function accountForPayout(merchant: StoredUser, id: string): Promise<{ link: StoredWalletLink; account: StoredUser }> {
    const link = await ownLink(merchant, id);
    if (!link) throw new WalletLinkError('Wallet link not found.', 404);
    if (link.status !== 'approved' || !link.userId) {
      throw new WalletLinkError('This wallet link has not been approved by the account holder, so nothing was paid.', 409);
    }
    const account = await db.getUserById(link.userId);
    if (!account || isClosedAccount(account)) throw new WalletLinkError('The linked Anbarr Pay account is closed.', 410);
    return { link, account };
  }

  return { requestLink, getLink, revokeLink, listRequests, decide, accountForPayout, soleAccount };
}

export type WalletLinks = ReturnType<typeof createWalletLinks>;
