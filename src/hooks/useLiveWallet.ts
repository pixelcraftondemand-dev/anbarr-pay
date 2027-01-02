import { useEffect, useRef, useState } from 'react';
import { api, ApiError, formatSLE } from '../lib/api';
import type { ShopApproval, WalletLinkRequest, WorkspaceSnapshot } from '../types';

const NORMALLY = 8_000;
const MONEY_ON_THE_WAY = 4_000;
const NOBODY_LOOKING = 20_000;
const NO_INTERNET = 15_000;
/** Without a touch for this long, the phone is probably lying on a table. */
const QUIET_AFTER = 60_000;
/** Money that did not come by then is asked about at the normal pace. */
const FAST_FOR = 5 * 60_000;

/** What to tell the person about money that arrived between two looks at the wallet. */
export function moneyThatArrived(before: WorkspaceSnapshot, after: WorkspaceSnapshot): string | undefined {
  const known = new Map(before.transactions.map((tx) => [tx.id, tx.status]));
  const arrived = after.transactions.filter(
    (tx) => tx.direction === 'credit' && tx.status === 'completed' && known.get(tx.id) !== 'completed',
  );
  if (arrived.length === 0) return undefined;
  if (arrived.length > 1) return `${arrived.length} payments arrived. You have ${formatSLE(after.user.balance)}.`;
  const [tx] = arrived;
  if (tx.type === 'deposit') return `${formatSLE(tx.amount)} added to your wallet`;
  if (tx.type === 'transfer_in') return `You received ${formatSLE(tx.amount)} from ${tx.counterpartyName}`;
  // Something that could not be done: it left the wallet before, so it is not new money.
  if (['withdrawal', 'escrow_refund', 'airtime', 'bill_payment', 'osusu_return'].includes(tx.type)) return `${formatSLE(tx.amount)} is back in your wallet`;
  return `You received ${formatSLE(tx.amount)}`;
}

interface LiveWalletOptions {
  snapshot: WorkspaceSnapshot | null;
  /** False while the wallet is locked or not open yet. */
  active: boolean;
  /** Their QR code is on the screen, so somebody may be paying them right now. */
  expecting: boolean;
  onChange: (snapshot: WorkspaceSnapshot, message?: string) => void;
  /** The sign-in has ended (after a week, or a new PIN on another phone). */
  onSignedOut: () => void;
}

/**
 * Keeps the open wallet up to date by itself: top-ups, money from other people, and shops that ask
 * to be paid or want to pay. It asks one small question every few seconds, and loads the wallet again only
 * when something changed. Nothing is asked while the app is in the background.
 */
export function useLiveWallet({ snapshot, active, expecting, onChange, onSignedOut }: LiveWalletOptions) {
  const [approvals, setApprovals] = useState<ShopApproval[]>([]);
  const [links, setLinks] = useState<WalletLinkRequest[]>([]);
  const [topUpsOnTheWay, setTopUpsOnTheWay] = useState(0);
  const latest = useRef({ snapshot, expecting, onChange, onSignedOut });
  latest.current = { snapshot, expecting, onChange, onSignedOut };
  const userId = snapshot?.user.id;

  useEffect(() => {
    if (!active || !userId) {
      setApprovals([]);
      setLinks([]);
      setTopUpsOnTheWay(0);
      return;
    }
    let stopped = false;
    let asking = false;
    let timer = 0;
    let touchedAt = Date.now();
    let waitingSince = 0;

    const askIn = (ms: number) => {
      window.clearTimeout(timer);
      if (!stopped) timer = window.setTimeout(() => void ask(), ms);
    };

    const ask = async () => {
      // Coming back to the app asks at once, so nothing runs while it is in the background.
      if (stopped || asking || document.visibilityState !== 'visible') return;
      asking = true;
      let wait = NORMALLY;
      try {
        const before = latest.current.snapshot;
        const pulse = await api.pulse();
        if (stopped) return;
        setTopUpsOnTheWay(pulse.waitingTopUps);
        setApprovals((prev) => (JSON.stringify(prev) === JSON.stringify(pulse.approvals) ? prev : pulse.approvals));
        setLinks((prev) => (JSON.stringify(prev) === JSON.stringify(pulse.links) ? prev : pulse.links));
        if (before && before === latest.current.snapshot && pulse.version !== before.version) {
          const after = await api.me();
          if (stopped) return;
          // A payment made meanwhile already brought a newer wallet: keep that one.
          if (before === latest.current.snapshot) latest.current.onChange(after, moneyThatArrived(before, after));
        }
        waitingSince = pulse.waitingTopUps > 0 || latest.current.expecting ? waitingSince || Date.now() : 0;
        if (waitingSince && Date.now() - waitingSince < FAST_FOR) wait = MONEY_ON_THE_WAY;
        else if (Date.now() - touchedAt > QUIET_AFTER) wait = NOBODY_LOOKING;
      } catch (err) {
        wait = NO_INTERNET;
        if (!stopped && err instanceof ApiError && err.code === 'signed_out') latest.current.onSignedOut();
      } finally {
        asking = false;
        askIn(wait);
      }
    };

    const onReturn = () => {
      if (document.visibilityState !== 'visible') return;
      touchedAt = Date.now();
      waitingSince = 0;
      askIn(150);
    };
    const onTouch = () => {
      const wasQuiet = Date.now() - touchedAt > QUIET_AFTER;
      touchedAt = Date.now();
      if (wasQuiet) askIn(150);
    };

    askIn(600);
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    window.addEventListener('online', onReturn);
    window.addEventListener('pointerdown', onTouch, { passive: true });
    window.addEventListener('keydown', onTouch);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('online', onReturn);
      window.removeEventListener('pointerdown', onTouch);
      window.removeEventListener('keydown', onTouch);
    };
  }, [active, userId]);

  return { approvals, links, topUpsOnTheWay };
}
